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

import asyncio
import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from functools import cache
from itertools import groupby
from pathlib import Path
from typing import Literal

import httpx
from fastapi import BackgroundTasks, FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pyarrow.parquet import read_table
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictBool

from backend.public_api.gps_aggregator import InMemoryGpsAggregator
from backend.public_api.infofer_worker import InfoferWorker, load_cached_infofer_snapshot
from backend.public_api.telemetry_bridge import TelemetryBridge
from contracts.schemas import (
    AggregatedTrainTelemetry,
    TrainSchedule,
    TrainScheduleStop,
    TrainTripKey,
)

PROCESSED_DIR = Path(__file__).resolve().parents[2] / "data" / "processed"
SCHEDULE_PARQUET = PROCESSED_DIR / "irn473_schedule.parquet"
SEGMENTS_PARQUET = PROCESSED_DIR / "segments_m300.parquet"
INFOFER_SNAPSHOT_PARQUET = PROCESSED_DIR / "infofer_snapshot.parquet"
# The Demo Day morning arrival belongs to the December 11 departure from Lokoshaza.
DEMO_SERVICE_DATE = date(2026, 12, 11)
PASSENGER_STOP_TYPES = {"ORIGIN", "COMMERCIAL", "DESTINATION"}
# Brazi, one segment en route to Crivina, Crivina, Periș, and Buftea.
DEMO_REPLAY_STEPS = (
    ("M300_SEG_116", 0.0),
    ("M300_SEG_123", 420.0),
    ("M300_SEG_128", 0.0),
    ("M300_SEG_138", 0.0),
    ("M300_SEG_151", 0.0),
)

gps_aggregator = InMemoryGpsAggregator()


async def _expire_idle_gps() -> None:
    while True:
        await asyncio.sleep(1)
        gps_aggregator.expire(datetime.now(UTC))


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    worker = InfoferWorker.from_env(snapshot_parquet_path=INFOFER_SNAPSHOT_PARQUET)
    async with httpx.AsyncClient(trust_env=False) as client:
        application.state.telemetry_bridge = TelemetryBridge.from_env(client)
        tasks = [asyncio.create_task(_expire_idle_gps())]
        if worker is not None:
            tasks.append(asyncio.create_task(worker.run()))
        try:
            yield
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            application.state.telemetry_bridge = None


app = FastAPI(
    title="ORTE Public Passenger PWA API (Zone 2)",
    version="0.1.0",
    description=(
        "Isolated public API for schedule-first train lookup, authorized server-side "
        "Infofer snapshots, in-memory foreground GPS crowdsourcing, and Demo Replay."
    ),
    lifespan=lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:5174", "http://127.0.0.1:4174"],
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


@app.exception_handler(RequestValidationError)
async def invalid_request(_request: Request, _error: RequestValidationError) -> JSONResponse:
    """Use a fixed error body so invalid submissions cannot echo tokens or coordinates."""
    return JSONResponse(
        status_code=422,
        content={"detail": "Invalid request"},
        headers={"Cache-Control": "no-store"},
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


class _PassengerRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class _PassengerTripKey(TrainTripKey):
    model_config = _PassengerRequest.model_config


class LocationSessionRequest(_PassengerRequest):
    action: Literal["start", "stop"]
    train_number: str = Field(min_length=1, max_length=64)
    ephemeral_token: str | None = Field(default=None, min_length=1, max_length=128, repr=False)
    consent_granted: StrictBool


class LocationSessionResponse(BaseModel):
    status: Literal["started", "stopped"]
    ephemeral_token: str = Field(repr=False)
    window_sec: int
    expiry_sec: int


class PassengerObservationRequest(_PassengerRequest):
    ephemeral_token: str = Field(min_length=1, max_length=128, repr=False)
    trip_key: _PassengerTripKey
    segment_id: str = Field(min_length=1, max_length=64)
    progress_m: float = Field(ge=0, allow_inf_nan=False)
    observed_at_utc: AwareDatetime


class DemoReplayRequest(_PassengerRequest):
    train_number: str = Field(min_length=1, max_length=64)
    step_index: int = Field(default=0, ge=0, strict=True)
    confidence_class: Literal["NONE", "LOW_SINGLE", "DISCORDANT", "HIGH_CONCORDANT"] = (
        "HIGH_CONCORDANT"
    )
    observation_age_sec: int = Field(default=0, ge=0, le=86_400, strict=True)


@cache
def _segment_lengths() -> dict[tuple[str, str], float]:
    table = read_table(
        SEGMENTS_PARQUET,
        columns=["corridor_id", "segment_id", "geom_dist_start_m", "geom_dist_end_m"],
    )
    return {
        (row["corridor_id"], row["segment_id"]): row["geom_dist_end_m"] - row["geom_dist_start_m"]
        for row in table.to_pylist()
    }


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
def train_position(train_number: str, response: Response) -> AggregatedTrainTelemetry:
    response.headers["Cache-Control"] = "no-store"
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


@app.post("/api/passenger/location-session", tags=["passenger"])
def location_session(body: LocationSessionRequest, response: Response) -> LocationSessionResponse:
    response.headers["Cache-Control"] = "no-store"
    if body.action == "start" and not body.consent_granted:
        raise HTTPException(status_code=403, detail="Explicit consent is required")

    trip_key = train_schedule(body.train_number).trip_key
    now = datetime.now(UTC)
    if body.action == "start":
        # Only server-generated tokens identify a session. Older PWA clients send a proposed token.
        token = gps_aggregator.start_session(trip_key=trip_key, now_utc=now)
        status = "started"
    else:
        if body.ephemeral_token is None:
            raise HTTPException(status_code=422, detail="A session token is required")
        gps_aggregator.stop_session(
            ephemeral_token=body.ephemeral_token, trip_key=trip_key, now_utc=now
        )
        token = ""
        status = "stopped"

    return LocationSessionResponse(
        status=status,
        ephemeral_token=token,
        window_sec=gps_aggregator.window_sec,
        expiry_sec=gps_aggregator.expiry_sec,
    )


async def _push_current_gps(bridge: TelemetryBridge, trip_key: TrainTripKey) -> None:
    # Recheck in the background in case consent was withdrawn after queuing the send.
    await bridge.push(gps_aggregator.aggregate(trip_key=trip_key, now_utc=datetime.now(UTC)))


@app.post("/api/passenger/observations", status_code=202, tags=["passenger"])
def passenger_observation(
    body: PassengerObservationRequest,
    request: Request,
    response: Response,
    background_tasks: BackgroundTasks,
) -> dict[str, bool]:
    response.headers["Cache-Control"] = "no-store"
    schedule = train_schedule(body.trip_key.train_number)
    if body.trip_key.model_dump() != schedule.trip_key.model_dump():
        raise HTTPException(status_code=422, detail="Trip does not match the official timetable")

    try:
        max_progress = _segment_lengths().get((schedule.corridor_id, body.segment_id))
    except (OSError, ValueError, KeyError) as exc:
        raise HTTPException(status_code=503, detail="Corridor segments unavailable") from exc
    if max_progress is None or body.progress_m > max_progress:
        raise HTTPException(status_code=422, detail="Invalid corridor segment or progress")

    try:
        result = gps_aggregator.ingest_session_ping(
            ephemeral_token=body.ephemeral_token,
            trip_key=schedule.trip_key,
            segment_id=body.segment_id,
            progress_m=body.progress_m,
            observed_at_utc=body.observed_at_utc,
            now_utc=datetime.now(UTC),
        )
    except ValueError:
        raise HTTPException(status_code=422, detail="Invalid observation time") from None
    if result is None:
        raise HTTPException(status_code=401, detail="Active consent session required")

    bridge = getattr(request.app.state, "telemetry_bridge", None)
    if bridge is not None and result.confidence_class == "HIGH_CONCORDANT":
        background_tasks.add_task(_push_current_gps, bridge, schedule.trip_key)
    return {"accepted": True}


@app.post("/api/passenger/demo-replay", tags=["passenger"])
def demo_replay(
    body: DemoReplayRequest, request: Request, response: Response, background_tasks: BackgroundTasks
) -> AggregatedTrainTelemetry:
    response.headers["Cache-Control"] = "no-store"
    trip_key = train_schedule(body.train_number).trip_key
    segment_id, progress_m = DEMO_REPLAY_STEPS[body.step_index % len(DEMO_REPLAY_STEPS)]
    observed_at = datetime.now(UTC) - timedelta(seconds=body.observation_age_sec)
    telemetry = AggregatedTrainTelemetry(
        trip_key=trip_key,
        segment_id=segment_id,
        progress_m=progress_m,
        window_start_utc=observed_at - timedelta(seconds=gps_aggregator.window_sec),
        window_end_utc=observed_at,
        observation_age_sec=body.observation_age_sec,
        source_type="DEMO_REPLAY",
        confidence_class=body.confidence_class,
        provenance="HYPOTHETICAL",
    )
    bridge = getattr(request.app.state, "telemetry_bridge", None)
    if bridge is not None:
        background_tasks.add_task(bridge.push, telemetry)
    return telemetry
