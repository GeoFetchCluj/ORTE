"""Zone 1 Internal API response envelopes composed from frozen `contracts/schemas.py` models.

Station Owner: P3 (P3_Radu)
"""

from __future__ import annotations

from pydantic import BaseModel

from contracts.schemas import AggregatedTrainTelemetry, TrainSchedule


class InternalTrainDetail(BaseModel):
    """`GET /api/internal/trains/{train_number}`: official schedule + latest telemetry."""

    schedule: TrainSchedule
    latest_telemetry: AggregatedTrainTelemetry | None = None
