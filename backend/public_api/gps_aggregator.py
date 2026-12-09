"""In-memory aggregation of voluntary foreground passenger GPS pings."""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from math import isfinite
from secrets import token_urlsafe
from statistics import median
from threading import Lock
from typing import Literal

from contracts.schemas import AggregatedTrainTelemetry, TrainTripKey

AGGREGATION_WINDOW_SEC: int = 60
STALENESS_EXPIRY_SEC: int = 120

_Confidence = Literal["NONE", "LOW_SINGLE", "DISCORDANT", "HIGH_CONCORDANT"]


@dataclass(frozen=True, slots=True)
class _Ping:
    segment_id: str
    progress_m: float
    observed_at_utc: datetime
    coverage_corridor_id: str | None = None


@dataclass(frozen=True, slots=True)
class _Position:
    segment_id: str
    progress_m: float
    window_start_utc: datetime
    window_end_utc: datetime
    members: frozenset[bytes]


@dataclass(slots=True)
class _Session:
    trip_id: str
    started_at_utc: datetime
    active_at_utc: datetime
    last_observation_utc: datetime | None = None


def _as_utc(timestamp: datetime) -> datetime:
    if timestamp.utcoffset() is None:
        raise ValueError("GPS timestamps must include a timezone")
    return timestamp.astimezone(UTC)


def _token_digest(token: str) -> bytes:
    return sha256(token.encode("utf-8", errors="surrogatepass")).digest()


def _projected_ping(segment_id: str, progress_m: float, observed_at_utc: datetime) -> _Ping:
    if not segment_id:
        raise ValueError("GPS pings require a segment")
    if not isfinite(progress_m) or progress_m < 0:
        raise ValueError("GPS progress must be finite and non-negative")
    return _Ping(segment_id, progress_m, _as_utc(observed_at_utc))


class InMemoryGpsAggregator:
    """Keep the latest ping per contributor in the window and age out aggregate fixes."""

    def __init__(
        self,
        *,
        window_sec: int = AGGREGATION_WINDOW_SEC,
        expiry_sec: int = STALENESS_EXPIRY_SEC,
    ) -> None:
        if not 0 < window_sec <= expiry_sec:
            raise ValueError("GPS aggregation window must be positive and no longer than expiry")
        self.window_sec = window_sec
        self.expiry_sec = expiry_sec
        self._window = timedelta(seconds=window_sec)
        self._expiry = timedelta(seconds=expiry_sec)
        self._pings: dict[str, dict[bytes, _Ping]] = {}
        self._positions: dict[str, _Position] = {}
        self._sessions: dict[bytes, _Session] = {}
        self._covered_segments: dict[str, set[str]] = {}
        self._lock = Lock()

    def covered_segment_count(self, corridor_id: str) -> int:
        """Count distinct segments covered by qualifying volunteer fixes in this process."""
        with self._lock:
            return len(self._covered_segments.get(corridor_id, ()))

    def start_session(self, trip_key: TrainTripKey, now_utc: datetime) -> str:
        """Issue a trip-bound credential after the caller has obtained consent."""
        now_utc = _as_utc(now_utc)
        token = token_urlsafe(32)
        with self._lock:
            self._sessions[_token_digest(token)] = _Session(
                trip_key.model_dump_json(), now_utc, now_utc
            )
        return token

    def stop_session(self, ephemeral_token: str, trip_key: TrainTripKey, now_utc: datetime) -> bool:
        """Withdraw consent, delete the participant's ping and refresh affected fixes."""
        now_utc = _as_utc(now_utc)
        trip_id = trip_key.model_dump_json()
        digest = _token_digest(ephemeral_token)
        with self._lock:
            if self._active_session(digest, trip_id, now_utc) is None:
                return False

            del self._sessions[digest]
            self._expire_trip(trip_id, now_utc)
            pings = self._pings.get(trip_id)
            if pings is not None:
                pings.pop(digest, None)
                if not pings:
                    del self._pings[trip_id]
            position = self._positions.get(trip_id)
            if position is not None and digest in position.members:
                del self._positions[trip_id]
            self._resolve(trip_id, now_utc)
            return True

    def ingest_session_ping(
        self,
        *,
        ephemeral_token: str,
        trip_key: TrainTripKey,
        segment_id: str,
        progress_m: float,
        observed_at_utc: datetime,
        now_utc: datetime,
        corridor_id: str | None = None,
    ) -> AggregatedTrainTelemetry | None:
        """Accept consented GPS; supply a corridor ID only for catalog-validated segments."""
        now_utc = _as_utc(now_utc)
        trip_id = trip_key.model_dump_json()
        digest = _token_digest(ephemeral_token)
        with self._lock:
            session = self._active_session(digest, trip_id, now_utc)
            if session is None:
                return None

            ping = _projected_ping(segment_id, progress_m, observed_at_utc)
            age = now_utc - ping.observed_at_utc
            if (
                ping.observed_at_utc < session.started_at_utc
                or age > self._window
                or ping.observed_at_utc > now_utc
            ):
                raise ValueError("GPS observation is outside the active sharing window")

            self._expire_trip(trip_id, now_utc)
            is_new_observation = (
                session.last_observation_utc is None
                or ping.observed_at_utc > session.last_observation_utc
            )
            if is_new_observation:
                self._pings.setdefault(trip_id, {})[digest] = replace(
                    ping, coverage_corridor_id=corridor_id
                )
                session.last_observation_utc = ping.observed_at_utc
                session.active_at_utc = max(session.active_at_utc, now_utc)
            confidence, position = self._resolve(
                trip_id, now_utc, coverage_corridor_id=corridor_id if is_new_observation else None
            )

        return self._telemetry(trip_key, now_utc, confidence, position)

    def expire(self, now_utc: datetime) -> None:
        """Clean up idle sessions, observations and fixes, even with no new requests."""
        with self._lock:
            self._expire_all(_as_utc(now_utc))

    def ingest_ping(
        self,
        *,
        ephemeral_token: str,
        trip_key: TrainTripKey,
        segment_id: str,
        progress_m: float,
        observed_at_utc: datetime,
    ) -> None:
        """Record a trusted in-process observation without disk or log writes."""
        if not ephemeral_token:
            raise ValueError("GPS pings require a contribution token")

        ping = _projected_ping(segment_id, progress_m, observed_at_utc)
        observed_at_utc = ping.observed_at_utc
        trip_id = trip_key.model_dump_json()
        digest = _token_digest(ephemeral_token)
        with self._lock:
            pings = self._pings.get(trip_id, {})
            latest_utc = max(
                (ping.observed_at_utc for ping in pings.values()), default=observed_at_utc
            )
            now_utc = max(latest_utc, observed_at_utc)
            position = self._positions.get(trip_id)
            if position is not None:
                now_utc = max(now_utc, position.window_end_utc)

            # Observation time is specific to this trip. Only a read uses server time
            # to expire entries for every trip.
            self._expire_trip(trip_id, now_utc)
            if now_utc - observed_at_utc > self._window:
                return

            pings = self._pings.setdefault(trip_id, {})
            existing = pings.get(digest)
            if existing is not None and observed_at_utc < existing.observed_at_utc:
                return
            pings[digest] = ping
            self._resolve(trip_id, now_utc)

    def aggregate(
        self,
        *,
        trip_key: TrainTripKey,
        now_utc: datetime,
    ) -> AggregatedTrainTelemetry:
        """Return a qualifying GPS fix or signal that the caller should use its fallback."""
        now_utc = _as_utc(now_utc)
        trip_id = trip_key.model_dump_json()
        with self._lock:
            self._expire_all(now_utc)
            confidence, position = self._resolve(trip_id, now_utc)

        return self._telemetry(trip_key, now_utc, confidence, position)

    def recent_positions(self, now_utc: datetime) -> tuple[AggregatedTrainTelemetry, ...]:
        """Snapshot only anonymous high-concordance fixes for the public radar."""
        now_utc = _as_utc(now_utc)
        fixes = []
        with self._lock:
            self._expire_all(now_utc)
            for trip_id in self._positions.keys() | self._pings.keys():
                confidence, position = self._resolve(trip_id, now_utc)
                if confidence == "HIGH_CONCORDANT" and position is not None:
                    fixes.append(
                        self._telemetry(
                            TrainTripKey.model_validate_json(trip_id), now_utc, confidence, position
                        )
                    )
        return tuple(fixes)

    @staticmethod
    def _telemetry(
        trip_key: TrainTripKey,
        now_utc: datetime,
        confidence: _Confidence,
        position: _Position | None,
    ) -> AggregatedTrainTelemetry:
        if position is None:
            # The frozen DTO requires a segment and progress, even for a fallback signal.
            # The public route supplies its own source-backed position for this case.
            return AggregatedTrainTelemetry(
                trip_key=trip_key,
                segment_id="UNKNOWN",
                progress_m=0.0,
                window_start_utc=now_utc,
                window_end_utc=now_utc,
                observation_age_sec=0,
                source_type="SCHEDULE",
                confidence_class=confidence,
                provenance="OBSERVED",
            )

        return AggregatedTrainTelemetry(
            trip_key=trip_key,
            segment_id=position.segment_id,
            progress_m=position.progress_m,
            window_start_utc=position.window_start_utc,
            window_end_utc=position.window_end_utc,
            observation_age_sec=int((now_utc - position.window_end_utc).total_seconds()),
            source_type="GPS_AGGREGATED",
            confidence_class=confidence,
            provenance="OBSERVED",
        )

    def _active_session(self, digest: bytes, trip_id: str, now_utc: datetime) -> _Session | None:
        session = self._sessions.get(digest)
        if session is None or session.trip_id != trip_id:
            return None
        if now_utc - session.active_at_utc > self._expiry:
            self._expire_session(digest, session)
            self._expire_trip(trip_id, now_utc)
            return None
        return session

    def _expire_session(self, digest: bytes, session: _Session) -> None:
        del self._sessions[digest]
        # A naturally expired session's aggregate may still be fresh and anonymous.
        position = self._positions.get(session.trip_id)
        if position is not None and digest in position.members:
            self._positions[session.trip_id] = replace(
                position, members=position.members - {digest}
            )

    def _expire_all(self, now_utc: datetime) -> None:
        for recorded_trip in self._pings.keys() | self._positions.keys():
            self._expire_trip(recorded_trip, now_utc)
        for digest, session in list(self._sessions.items()):
            if now_utc - session.active_at_utc > self._expiry:
                self._expire_session(digest, session)

    def _expire_trip(self, trip_id: str, now_utc: datetime) -> None:
        """Drop contributor data after the window and fixes after the staleness limit."""
        pings = self._pings.get(trip_id)
        if pings is not None:
            active = {
                token: ping
                for token, ping in pings.items()
                if now_utc - ping.observed_at_utc <= self._window
            }
            if active:
                self._pings[trip_id] = active
            else:
                del self._pings[trip_id]

        position = self._positions.get(trip_id)
        if position is not None and now_utc - position.window_end_utc > self._expiry:
            del self._positions[trip_id]

    def _resolve(
        self, trip_id: str, now_utc: datetime, *, coverage_corridor_id: str | None = None
    ) -> tuple[_Confidence, _Position | None]:
        previous = self._positions.get(trip_id)
        pings = {
            digest: ping
            for digest, ping in self._pings.get(trip_id, {}).items()
            if ping.observed_at_utc <= now_utc
        }
        segment_counts = Counter(ping.segment_id for ping in pings.values()).most_common(2)
        if segment_counts:
            # Concordance uses agreement on the matched rail segment, then median progress.
            segment_id, count = segment_counts[0]
            tied = len(segment_counts) == 2 and count == segment_counts[1][1]
            if count >= 3 and not tied:
                concordant = {
                    digest: ping for digest, ping in pings.items() if ping.segment_id == segment_id
                }
                position = _Position(
                    segment_id=segment_id,
                    progress_m=median(ping.progress_m for ping in concordant.values()),
                    window_start_utc=min(ping.observed_at_utc for ping in concordant.values()),
                    window_end_utc=max(ping.observed_at_utc for ping in concordant.values()),
                    members=frozenset(concordant.keys() & self._sessions.keys()),
                )
                if previous is None or position.window_end_utc >= previous.window_end_utc:
                    self._positions[trip_id] = position
                    if coverage_corridor_id is not None and all(
                        ping.coverage_corridor_id == coverage_corridor_id
                        for ping in concordant.values()
                    ):
                        self._covered_segments.setdefault(coverage_corridor_id, set()).add(
                            segment_id
                        )
                elif previous.window_end_utc <= now_utc:
                    return "HIGH_CONCORDANT", previous
                return "HIGH_CONCORDANT", position

            if len(segment_counts) > 1:
                if previous is not None and previous.window_end_utc <= now_utc:
                    del self._positions[trip_id]
                return "DISCORDANT", None

        if previous is not None and previous.window_end_utc <= now_utc:
            return "HIGH_CONCORDANT", previous
        if len(pings) == 1:
            return "LOW_SINGLE", None
        # The frozen contract has no confidence class for a concordant pair.
        return "NONE", None
