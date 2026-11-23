"""In-memory aggregation of voluntary foreground passenger GPS pings."""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from math import isfinite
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


@dataclass(frozen=True, slots=True)
class _Position:
    segment_id: str
    progress_m: float
    window_start_utc: datetime
    window_end_utc: datetime


def _as_utc(timestamp: datetime) -> datetime:
    if timestamp.utcoffset() is None:
        raise ValueError("GPS timestamps must include a timezone")
    return timestamp.astimezone(UTC)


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
        self._pings: dict[str, dict[str, _Ping]] = {}
        self._positions: dict[str, _Position] = {}
        self._lock = Lock()

    def ingest_ping(
        self,
        *,
        ephemeral_token: str,
        trip_key: TrainTripKey,
        segment_id: str,
        progress_m: float,
        observed_at_utc: datetime,
    ) -> None:
        """Record segment progress for one ephemeral token without disk or log writes."""
        if not ephemeral_token or not segment_id:
            raise ValueError("GPS pings require a contribution token and a segment")
        if not isfinite(progress_m) or progress_m < 0:
            raise ValueError("GPS progress must be finite and non-negative")

        observed_at_utc = _as_utc(observed_at_utc)
        trip_id = trip_key.model_dump_json()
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
            existing = pings.get(ephemeral_token)
            if existing is not None and observed_at_utc < existing.observed_at_utc:
                return
            pings[ephemeral_token] = _Ping(segment_id, progress_m, observed_at_utc)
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
            for recorded_trip in self._pings.keys() | self._positions.keys():
                self._expire_trip(recorded_trip, now_utc)
            confidence, position = self._resolve(trip_id, now_utc)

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

    def _resolve(self, trip_id: str, now_utc: datetime) -> tuple[_Confidence, _Position | None]:
        previous = self._positions.get(trip_id)
        pings = [
            ping
            for ping in self._pings.get(trip_id, {}).values()
            if ping.observed_at_utc <= now_utc
        ]
        segment_counts = Counter(ping.segment_id for ping in pings).most_common(2)
        if segment_counts:
            # Concordance uses agreement on the matched rail segment, then median progress.
            segment_id, count = segment_counts[0]
            tied = len(segment_counts) == 2 and count == segment_counts[1][1]
            if count >= 3 and not tied:
                concordant = [ping for ping in pings if ping.segment_id == segment_id]
                position = _Position(
                    segment_id=segment_id,
                    progress_m=median(ping.progress_m for ping in concordant),
                    window_start_utc=min(ping.observed_at_utc for ping in concordant),
                    window_end_utc=max(ping.observed_at_utc for ping in concordant),
                )
                if previous is None or position.window_end_utc >= previous.window_end_utc:
                    self._positions[trip_id] = position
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
