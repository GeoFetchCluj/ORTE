"""Zone 2 Public Passenger PWA FastAPI Application (Isolated Public Zone — Port 8002).

Station Owner: P5 (P5_Cici)
Contract Spec: contracts/public_api.yaml

ISOLATION & GDPR LAW (AGENTS.md):
- MUST HAVE ZERO imports from `backend.internal_api` and ZERO DB access to Zone 1.
- NEVER persist or log raw passenger GPS coordinates, device_id, user_id, or session_id.
- Aggregates GPS strictly in memory (60s window, 120s staleness expiry) and pushes ONLY
  schema-enforced `AggregatedTrainTelemetry` over the one-way service-authenticated bridge.
"""

from __future__ import annotations

import re
from datetime import UTC, date, datetime
from functools import cache
from itertools import groupby
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pyarrow.parquet import read_table
from pydantic import BaseModel

from backend.public_api.gps_aggregator import InMemoryGpsAggregator
from backend.public_api.infofer_worker import load_cached_infofer_snapshot
from contracts.schemas import AggregatedTrainTelemetry, TrainSchedule, TrainScheduleStop

PROCESSED_DIR = Path(__file__).resolve().parents[2] / "data" / "processed"
SCHEDULE_PARQUET = PROCESSED_DIR / "irn473_schedule.parquet"
INFOFER_SNAPSHOT_PARQUET = PROCESSED_DIR / "infofer_snapshot.parquet"
# The Demo Day morning arrival belongs to the December 11 departure from Lokoshaza.
DEMO_SERVICE_DATE = date(2026, 12, 11)
PASSENGER_STOP_TYPES = {"ORIGIN", "COMMERCIAL", "DESTINATION"}

gps_aggregator = InMemoryGpsAggregator()

app = FastAPI(
    title="ORTE Public Passenger PWA API (Zone 2)",
    version="0.1.0",
    description=(
        "Isolated public API for schedule-first train lookup, authorized server-side "
        "Infofer snapshots, in-memory foreground GPS crowdsourcing, and Demo Replay."
    ),
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:5174", "http://127.0.0.1:4174"],
    allow_methods=["GET"],
)


class PublicTrainSummary(BaseModel):
    train_number: str
    operator: str
    corridor_id: str
    origin: str
    destination: str
    service_date: date
    schedule_edition: str
    source_license: str
    provenance: Literal["OBSERVED"]


@cache
def _load_schedules() -> tuple[TrainSchedule, ...]:
    """Read the committed CFR timetable without consulting the internal service."""
    rows = read_table(SCHEDULE_PARQUET).sort_by(
        [("train_number", "ascending"), ("seq", "ascending")]
    )
    schedules = []
    for _, train_rows in groupby(rows.to_pylist(), key=lambda row: row["train_number"]):
        stops_in_order = list(train_rows)
        head = stops_in_order[0]
        stops = [
            TrainScheduleStop.model_validate(row)
            for row in stops_in_order
            if row["stop_type"] in PASSENGER_STOP_TYPES or row["segment_id"] is not None
        ]
        schedules.append(
            TrainSchedule.model_validate(
                {
                    **head,
                    "trip_key": {**head, "service_date": DEMO_SERVICE_DATE},
                    "stops": stops,
                }
            )
        )
    if not schedules:
        raise ValueError("Empty official schedule")
    return tuple(schedules)


def _official_schedules() -> tuple[TrainSchedule, ...]:
    try:
        return _load_schedules()
    except (OSError, ValueError, KeyError) as exc:
        raise HTTPException(status_code=503, detail="Official timetable unavailable") from exc


def _train_lookup_key(train_number: str) -> str:
    return re.sub(r"[^0-9A-Z]", "", train_number.upper())


@app.get("/health", tags=["system"])
async def health() -> dict[str, str | bool]:
    """Return Zone 2 service health and architectural isolation status."""
    return {
        "status": "ok",
        "service": "public_api",
        "zone": "ZONE_2_PUBLIC_PASSENGER",
        "isolated_from_internal_db": True,
    }


@app.get("/api/public/trains", tags=["trains"])
def list_trains() -> list[PublicTrainSummary]:
    return [
        PublicTrainSummary.model_validate(
            {
                **schedule.model_dump(exclude={"trip_key", "stops"}),
                **schedule.trip_key.model_dump(exclude={"direction"}),
            }
        )
        for schedule in _official_schedules()
    ]


@app.get("/api/public/trains/{train_number}", tags=["trains"])
def train_schedule(train_number: str) -> TrainSchedule:
    key = _train_lookup_key(train_number)
    for schedule in _official_schedules():
        designation = schedule.trip_key.train_number
        if key in {_train_lookup_key(designation), designation.split()[-1]}:
            return schedule
    raise HTTPException(status_code=404, detail="Train not found")


@app.get("/api/public/trains/{train_number}/position", tags=["trains"])
def train_position(train_number: str) -> AggregatedTrainTelemetry:
    schedule = train_schedule(train_number)
    now = datetime.now(UTC)
    gps = gps_aggregator.aggregate(trip_key=schedule.trip_key, now_utc=now)
    if gps.confidence_class == "HIGH_CONCORDANT":
        return gps

    # An official stop gives a corridor anchor. The timetable alone supplies no live progress.
    station_segments = {
        stop.station_name.casefold(): stop.segment_id for stop in schedule.stops if stop.segment_id
    }
    snapshot = load_cached_infofer_snapshot(
        schedule.trip_key, snapshot_parquet_path=INFOFER_SNAPSHOT_PARQUET, now_utc=now
    )
    if snapshot and (segment_id := station_segments.get(snapshot.last_station.strip().casefold())):
        return AggregatedTrainTelemetry(
            trip_key=schedule.trip_key,
            segment_id=segment_id,
            progress_m=0,
            window_start_utc=snapshot.fetched_at_utc,
            window_end_utc=snapshot.fetched_at_utc,
            observation_age_sec=int((now - snapshot.fetched_at_utc).total_seconds()),
            source_type=snapshot.source_type,
            confidence_class="NONE",
            provenance=snapshot.provenance,
        )

    segment_id = next(iter(station_segments.values()), None)
    if segment_id is None:
        raise HTTPException(status_code=503, detail="No scheduled corridor position available")
    return AggregatedTrainTelemetry(
        trip_key=schedule.trip_key,
        segment_id=segment_id,
        progress_m=0,
        window_start_utc=now,
        window_end_utc=now,
        observation_age_sec=0,
        source_type="SCHEDULE",
        confidence_class="NONE",
        provenance=schedule.provenance,
    )
