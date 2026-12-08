"""One-way Zone 2 -> Zone 1 anonymized telemetry bridge (service-token protected).

Station Owner: P3 (P3_Radu)

- `X-Bridge-Service-Token` must match `BRIDGE_SERVICE_TOKEN` (constant-time compare).
  Unset/empty token configuration fails closed (every request -> 401).
- Bodies are validated strictly against the frozen `AggregatedTrainTelemetry`
  (`extra="forbid"`): any raw PII field (`raw_lat`, `user_id`, `device_id`, ...) is a 422.
  Validation errors are returned and audit-logged WITHOUT the offending input values.
- Only the latest record per trip (normalized train number + origin service date) is kept,
  strictly in memory (never persisted, never logged), bounded in size, and expires 120 s
  after its observation time (Guardrail 6), measured on Zone 1's monotonic clock.
- `LOW_SINGLE` (single contributor) records are suppressed: never stored in Zone 1.
"""

from __future__ import annotations

import hmac
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from typing import Literal

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import APIKeyHeader

from backend.internal_api.audit import audit_event
from backend.internal_api.settings import InternalApiSettings, get_settings
from backend.internal_api.store import train_lookup_key
from contracts.schemas import AggregatedTrainTelemetry

BRIDGE_HEADER = "X-Bridge-Service-Token"
BRIDGE_SUBJECT = "zone2-telemetry-bridge"
MAX_SERVICE_TOKEN_LENGTH = 1024
MAX_BRIDGE_BODY_BYTES = 16 * 1024
TELEMETRY_EXPIRY_SEC = 120
MAX_TRACKED_TRIPS = 512

IngestStatus = Literal["accepted", "ignored_stale", "suppressed_low_single"]

_bridge_header = APIKeyHeader(
    name=BRIDGE_HEADER,
    auto_error=False,
    scheme_name="BridgeServiceToken",
    description="Service token authenticating the one-way Zone 2 -> Zone 1 telemetry bridge",
)


def _deny(request: Request, reason: str) -> None:
    audit_event(
        "bridge.authenticate",
        outcome="DENY",
        request=request,
        status_code=status.HTTP_401_UNAUTHORIZED,
        subject=BRIDGE_SUBJECT,
        auth_method="service_token",
        reason=reason,
    )
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or missing bridge service token",
    )


async def require_bridge_service_token(
    request: Request,
    presented: str | None = Depends(_bridge_header),
    settings: InternalApiSettings = Depends(get_settings),
) -> None:
    """Reject with 401 unless the header matches `BRIDGE_SERVICE_TOKEN` (constant time)."""
    expected = settings.bridge_service_token or ""
    if not expected:
        _deny(request, "bridge_token_not_configured")
    if not presented:
        _deny(request, "missing_bridge_token")
    if len(presented) > MAX_SERVICE_TOKEN_LENGTH:
        _deny(request, "malformed_bridge_token")
    # Compare bytes: `hmac.compare_digest` raises on non-ASCII `str` inputs.
    if not hmac.compare_digest(presented.encode("utf-8"), expected.encode("utf-8")):
        _deny(request, "bad_bridge_token")


@dataclass(frozen=True, slots=True)
class _StoredTelemetry:
    telemetry: AggregatedTrainTelemetry
    received_monotonic: float


TripKey = tuple[str, date]


def trip_store_key(train_number: str, service_date: date) -> TripKey:
    """Key telemetry by normalized train number + origin circulation date."""
    return (train_lookup_key(train_number), service_date)


class LatestTelemetryStore:
    """Thread-safe, bounded, in-memory latest-telemetry-per-trip store with 120 s expiry."""

    def __init__(
        self,
        *,
        expiry_sec: int = TELEMETRY_EXPIRY_SEC,
        max_trips: int = MAX_TRACKED_TRIPS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._expiry_sec = expiry_sec
        self._max_trips = max_trips
        self._clock = clock
        self._lock = threading.Lock()
        self._records: OrderedDict[TripKey, _StoredTelemetry] = OrderedDict()

    def _age_sec(self, stored: _StoredTelemetry, now: float) -> float:
        return stored.telemetry.observation_age_sec + max(0.0, now - stored.received_monotonic)

    def ingest(self, telemetry: AggregatedTrainTelemetry) -> IngestStatus:
        """Store `telemetry` if it is not a single-contributor record and not older."""
        if telemetry.confidence_class == "LOW_SINGLE":
            return "suppressed_low_single"
        key = trip_store_key(telemetry.trip_key.train_number, telemetry.trip_key.service_date)
        now = self._clock()
        with self._lock:
            current = self._records.get(key)
            if (
                current is not None
                and self._age_sec(current, now) <= self._expiry_sec
                and telemetry.window_end_utc < current.telemetry.window_end_utc
            ):
                return "ignored_stale"
            self._records[key] = _StoredTelemetry(telemetry, now)
            self._records.move_to_end(key)
            while len(self._records) > self._max_trips:
                self._records.popitem(last=False)
        return "accepted"

    def latest(self, train_number: str, service_date: date) -> AggregatedTrainTelemetry | None:
        """Return the latest record with `observation_age_sec` advanced to now, or None."""
        key = trip_store_key(train_number, service_date)
        now = self._clock()
        with self._lock:
            stored = self._records.get(key)
            if stored is None:
                return None
            age = self._age_sec(stored, now)
            if age > self._expiry_sec:
                del self._records[key]
                return None
        return stored.telemetry.model_copy(update={"observation_age_sec": int(age)})

    def active(self) -> list[AggregatedTrainTelemetry]:
        """Every unexpired record (ages advanced to now); expired ones are purged (D-76)."""
        now = self._clock()
        live: list[AggregatedTrainTelemetry] = []
        with self._lock:
            for key, stored in list(self._records.items()):
                age = self._age_sec(stored, now)
                if age > self._expiry_sec:
                    del self._records[key]
                    continue
                live.append(stored.telemetry.model_copy(update={"observation_age_sec": int(age)}))
        return live

    def clear(self) -> None:
        with self._lock:
            self._records.clear()


telemetry_store = LatestTelemetryStore()
