"""Strictly In-Memory GDPR-Compliant Foreground GPS Aggregator & One-Way Bridge.

Station Owner: P5 (P5_Cici) — Security & GDPR audited with Claude Opus 5.5.

PRIVACY-BY-DESIGN RULES (AGENTS.md):
- NEVER persist, log, or back up raw GPS lat/lon, user_id, device_id, or session_id.
- 60 s sliding aggregation window.
- 120 s staleness expiry — reverts cleanly to Infofer or official Schedule.
- Confidence classes:
  - 0 contributors -> NONE
  - 1 contributor -> LOW_SINGLE (local-only; suppressed from cross-zone broadcast)
  - 2 discordant contributors -> DISCORDANT
  - >= 3 concordant contributors -> HIGH_CONCORDANT (median position)
- Emits ONLY `AggregatedTrainTelemetry` (`extra="forbid"`) over the one-way bridge.
"""

from __future__ import annotations

from datetime import datetime

from contracts.schemas import AggregatedTrainTelemetry, TrainTripKey

AGGREGATION_WINDOW_SEC: int = 60
STALENESS_EXPIRY_SEC: int = 120


class InMemoryGpsAggregator:
    """Ephemeral in-memory aggregator for voluntary foreground passenger GPS pings.

    Pending P5 implementation (Gate 3).
    """

    def __init__(
        self,
        *,
        window_sec: int = AGGREGATION_WINDOW_SEC,
        expiry_sec: int = STALENESS_EXPIRY_SEC,
    ) -> None:
        self.window_sec = window_sec
        self.expiry_sec = expiry_sec

    def ingest_ping(
        self,
        *,
        ephemeral_token: str,
        trip_key: TrainTripKey,
        segment_id: str,
        progress_m: float,
        observed_at_utc: datetime,
    ) -> None:
        """Accept one ephemeral foreground ping in memory (never log/persist PII)."""
        raise NotImplementedError("Pending P5 implementation: in-memory GPS ingestion")

    def aggregate(
        self,
        *,
        trip_key: TrainTripKey,
        now_utc: datetime,
    ) -> AggregatedTrainTelemetry:
        """Compute anonymized AggregatedTrainTelemetry, expiring observations > 120 s."""
        raise NotImplementedError("Pending P5 implementation: in-memory GPS aggregation & expiry")
