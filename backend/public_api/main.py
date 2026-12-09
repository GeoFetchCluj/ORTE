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
import json
import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from datetime import UTC, date, datetime, time, timedelta
from functools import cache
from itertools import groupby
from math import isfinite
from os import getenv
from pathlib import Path
from threading import Lock
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

import httpx
from fastapi import BackgroundTasks, FastAPI, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pyarrow.parquet import read_table
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictBool

from backend.public_api.gps_aggregator import STALENESS_EXPIRY_SEC, InMemoryGpsAggregator
from backend.public_api.infofer_worker import InfoferWorker, load_cached_infofer_snapshot
from backend.public_api.live_radar import RadarCategory, build_live_radar, load_radar_tracks
from backend.public_api.rail_graph import load_public_rail_network, load_rail_graph
from backend.public_api.telemetry_bridge import TelemetryBridge
from backend.public_api.train_catalog import (
    DEEP_CORRIDORS,
    FleetCatalog,
    FleetTrain,
    SearchCategory,
    load_fleet_catalog,
    normalize_search_text,
)
from contracts.schemas import (
    AggregatedTrainTelemetry,
    PublicLiveRadarResponse,
    PublicTrainSearchResponse,
    TrainSchedule,
    TrainScheduleStop,
    TrainTripKey,
)

PROCESSED_DIR = Path(__file__).resolve().parents[2] / "data" / "processed"
SCHEDULE_PARQUET = PROCESSED_DIR / "irn473_schedule.parquet"
ANCHOR_SCHEDULE_PARQUET = PROCESSED_DIR / "anchor_trains_schedule.parquet"
FLEET_PARQUET = PROCESSED_DIR / "romania_trains_fleet.parquet"
RAIL_NETWORK_GEOJSON = PROCESSED_DIR / "romania_rail_network.geojson"
SEGMENTS_PARQUET = PROCESSED_DIR / "segments_m300.parquet"
INFOFER_SNAPSHOT_PARQUET = PROCESSED_DIR / "infofer_snapshot.parquet"
DAYTIME_DEMO_SERVICE_DATE = date(2026, 12, 12)
# The Demo Day morning arrival belongs to the December 11 departure from Lokoshaza.
IRN473_SERVICE_DATE = date(2026, 12, 11)
DEMO_REPLAY_TRAIN = "IRN 473"
BUCHAREST_TIMEZONE = ZoneInfo("Europe/Bucharest")
SERVICE_DATE_STATUS_HEADER = "X-ORTE-Service-Date-Status"
POSITION_STOP_INDEX_HEADER = "X-ORTE-Position-Stop-Index"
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
_demo_replay_lock = Lock()
_latest_demo_replay: AggregatedTrainTelemetry | None = None


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _current_demo_replay(now: datetime) -> AggregatedTrainTelemetry | None:
    global _latest_demo_replay
    with _demo_replay_lock:
        if _latest_demo_replay is not None and (
            now - _latest_demo_replay.window_end_utc > timedelta(seconds=STALENESS_EXPIRY_SEC)
        ):
            _latest_demo_replay = None
        return _latest_demo_replay


async def _expire_ephemeral_telemetry() -> None:
    while True:
        await asyncio.sleep(1)
        now = _utc_now()
        gps_aggregator.expire(now)
        _current_demo_replay(now)


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    worker = InfoferWorker.from_env(snapshot_parquet_path=INFOFER_SNAPSHOT_PARQUET)
    async with httpx.AsyncClient(trust_env=False) as client:
        application.state.telemetry_bridge = TelemetryBridge.from_env(client)
        tasks = [asyncio.create_task(_expire_ephemeral_telemetry())]
        if worker is not None:
            tasks.append(asyncio.create_task(worker.run()))
        try:
            yield
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            application.state.telemetry_bridge = None


def _cors_origins(extra_origins: str) -> list[str]:
    origins = ["http://127.0.0.1:5174", "http://127.0.0.1:4174"]
    for candidate in extra_origins.split(","):
        candidate = candidate.strip()
        if "*" in candidate or any(char.isspace() for char in candidate):
            continue
        try:
            url = httpx.URL(candidate)
        except httpx.InvalidURL:
            continue
        if (
            url.scheme in {"http", "https"}
            and url.host
            and not url.userinfo
            and url.raw_path == b"/"
            and not url.fragment
        ):
            origins.append(f"{url.scheme}://{url.netloc.decode('ascii')}")
    return list(dict.fromkeys(origins))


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
    allow_origins=_cors_origins(getenv("PUBLIC_CORS_EXTRA_ORIGINS", "")),
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
    expose_headers=[SERVICE_DATE_STATUS_HEADER, POSITION_STOP_INDEX_HEADER],
)


@app.exception_handler(422)
@app.exception_handler(RequestValidationError)
async def invalid_request(_request: Request, _error: Exception) -> JSONResponse:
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


def _segment_path(corridor_id: str) -> Path:
    return {
        "M300": SEGMENTS_PARQUET,
        "M800": PROCESSED_DIR / "segments_m800.parquet",
        "M500": PROCESSED_DIR / "segments_m500.parquet",
    }[corridor_id]


@cache
def _segment_lengths(corridor_id: str) -> dict[str, float]:
    table = read_table(
        _segment_path(corridor_id),
        columns=["corridor_id", "segment_id", "geom_dist_start_m", "geom_dist_end_m"],
    ).sort_by([("geom_dist_start_m", "ascending")])
    lengths = {}
    for row in table.to_pylist():
        length = row["geom_dist_end_m"] - row["geom_dist_start_m"]
        if row["corridor_id"] != corridor_id or not isfinite(length) or length <= 0:
            raise ValueError("Invalid corridor segment lengths")
        lengths[row["segment_id"]] = length
    return lengths


@cache
def _segment_centroids(corridor_id: str) -> dict[str, tuple[float, float]]:
    rows = read_table(
        _segment_path(corridor_id), columns=["segment_id", "center_lat", "center_lon"]
    ).to_pylist()
    return {
        row["segment_id"]: (row["center_lat"], row["center_lon"])
        for row in rows
        if row["center_lat"] is not None and row["center_lon"] is not None
    }


def _available_segment_lengths(corridor_id: str) -> dict[str, float]:
    try:
        return _segment_lengths(corridor_id)
    except (OSError, ValueError, KeyError) as exc:
        raise HTTPException(status_code=503, detail="Corridor segments unavailable") from exc


def _read_schedules(path: Path) -> list[TrainSchedule]:
    rows = read_table(path).sort_by([("train_number", "ascending"), ("seq", "ascending")])
    schedules = []
    for train_number, train_rows in groupby(rows.to_pylist(), key=lambda row: row["train_number"]):
        stops_in_order = list(train_rows)
        head = stops_in_order[0]
        service_date = (
            IRN473_SERVICE_DATE if train_number == DEMO_REPLAY_TRAIN else DAYTIME_DEMO_SERVICE_DATE
        )
        stops = [
            TrainScheduleStop.model_validate(row)
            for row in stops_in_order
            if row["stop_type"] in PASSENGER_STOP_TYPES or row["segment_id"] is not None
        ]
        schedules.append(
            TrainSchedule.model_validate(
                {
                    **head,
                    "trip_key": {**head, "service_date": service_date},
                    "stops": stops,
                }
            )
        )
    return schedules


@cache
def _load_schedules() -> tuple[TrainSchedule, ...]:
    """Read both committed CFR artifacts, with IRN 473 first for existing PWA clients."""
    schedules = _read_schedules(SCHEDULE_PARQUET)
    if not schedules:
        raise ValueError("Empty official schedule")
    # Minimal isolated runs may only have the M300 schedule.
    with suppress(FileNotFoundError):
        schedules.extend(_read_schedules(ANCHOR_SCHEDULE_PARQUET))
    return tuple(schedules)


def _official_schedules() -> tuple[TrainSchedule, ...]:
    try:
        return _load_schedules()
    except (OSError, ValueError, KeyError) as exc:
        raise HTTPException(status_code=503, detail="Official timetable unavailable") from exc


def _train_lookup_key(train_number: str) -> str:
    return re.sub(r"[^0-9A-Z]", "", train_number.upper())


def _fleet_catalog() -> FleetCatalog:
    try:
        return load_fleet_catalog(FLEET_PARQUET)
    except (OSError, ValueError, KeyError) as exc:
        raise HTTPException(status_code=503, detail="Official fleet timetable unavailable") from exc


def _find_schedule(train_number: str) -> tuple[TrainSchedule, FleetTrain | None]:
    key = _train_lookup_key(train_number)
    for schedule in _official_schedules():
        designation = schedule.trip_key.train_number
        if key in {_train_lookup_key(designation), designation.split()[-1]}:
            return schedule, None
    fleet_train = _fleet_catalog().find(train_number)
    if fleet_train is None:
        raise HTTPException(status_code=404, detail="Train not found")
    return fleet_train.schedule, fleet_train


def _anchor_with_coordinates(schedule: TrainSchedule) -> TrainSchedule:
    station_coords = {}
    centroids = {}
    # Preserve the committed anchor timetable even in a minimal installation without the fleet.
    with suppress(OSError, ValueError, KeyError):
        anchor = load_fleet_catalog(FLEET_PARQUET).find(schedule.trip_key.train_number)
        if anchor is not None:
            station_coords = {
                normalize_search_text(stop.station_name): (stop.lat, stop.lon)
                for stop in anchor.schedule.stops
                if stop.lat is not None and stop.lon is not None
            }
    with suppress(OSError, ValueError, KeyError):
        centroids = _segment_centroids(schedule.corridor_id)
    stops = []
    for stop in schedule.stops:
        coords = station_coords.get(normalize_search_text(stop.station_name))
        if coords is None and stop.segment_id is not None:
            coords = centroids.get(stop.segment_id)
        if coords is not None:
            stop = stop.model_copy(update={"lat": coords[0], "lon": coords[1]})
        stops.append(stop)
    return schedule.model_copy(update={"stops": stops})


def _active_stop_index(train: FleetTrain, now: datetime) -> int:
    """Find the latest reached timing point, or the first point for a reference timetable."""
    if not train.service_date_verified:
        return 0
    schedule = train.schedule
    local_now = now.astimezone(BUCHAREST_TIMEZONE)
    days_since_origin = (local_now.date() - schedule.trip_key.service_date).days
    elapsed_minutes = days_since_origin * 1440 + local_now.hour * 60 + local_now.minute
    active_index = 0
    for index, stop in enumerate(schedule.stops):
        if stop.arrival_local is not None:
            clock, day_offset = stop.arrival_local, stop.arrival_day_offset
        else:
            clock, day_offset = stop.departure_local, stop.departure_day_offset
        if clock is not None:
            hour, minute = map(int, clock.split(":"))
            scheduled_minutes = (day_offset or 0) * 1440 + hour * 60 + minute
            if scheduled_minutes <= elapsed_minutes:
                active_index = index
    return active_index


@app.get("/health", tags=["system"])
async def health(response: Response) -> dict[str, str | bool | int]:
    """Return Zone 2 service health and architectural isolation status."""
    response.headers["Cache-Control"] = "no-store"
    return {
        "status": "ok",
        "service": "public_api",
        "zone": "ZONE_2_PUBLIC_PASSENGER",
        "isolated_from_internal_db": True,
        "m300_volunteer_covered_segment_count": gps_aggregator.covered_segment_count("M300"),
    }


@app.get("/api/public/live-radar", tags=["trains"])
def live_radar(
    response: Response,
    at_local: Annotated[str | None, Query(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")] = None,
    service_date: Annotated[
        str | None,
        Query(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$", json_schema_extra={"format": "date"}),
    ] = None,
    category: RadarCategory = "EXPRESS",
    train_number: str | None = None,
) -> PublicLiveRadarResponse:
    response.headers["Cache-Control"] = "no-store"
    try:
        evaluated_date = date.fromisoformat(service_date) if service_date is not None else None
    except ValueError:
        raise HTTPException(status_code=422) from None
    catalog = _fleet_catalog()
    graph = None
    with suppress(OSError, ValueError):
        graph = load_rail_graph(RAIL_NETWORK_GEOJSON)
    tracks = load_radar_tracks(
        tuple(_segment_path(corridor) for corridor in sorted(DEEP_CORRIDORS))
    )
    now = _utc_now()
    positions = gps_aggregator.recent_positions(now)
    replay = _current_demo_replay(now)
    if replay is not None:
        positions += (replay,)
    return build_live_radar(
        catalog,
        at_local=time.fromisoformat(at_local) if at_local is not None else None,
        service_date=evaluated_date,
        category=category,
        train_number=train_number,
        now_utc=now,
        overrides=positions,
        graph=graph,
        tracks=tracks,
    )


@cache
def _rail_network_payload(path: Path) -> bytes:
    return json.dumps(load_public_rail_network(path), separators=(",", ":")).encode("utf-8")


@app.get("/api/public/rail-network", tags=["trains"], response_class=Response)
def rail_network() -> Response:
    try:
        payload = _rail_network_payload(RAIL_NETWORK_GEOJSON)
    except (OSError, ValueError) as exc:
        raise HTTPException(status_code=503, detail="Railway network unavailable") from exc
    return Response(content=payload, media_type="application/geo+json")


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


@app.get("/api/public/trains/search", tags=["trains"])
def search_trains(
    q: str = "", category: SearchCategory = "ALL", limit: Annotated[int, Query(ge=1, le=50)] = 25
) -> PublicTrainSearchResponse:
    result = _fleet_catalog().search(q, category, limit)
    if not any(item.is_anchor_train for item in result.items):
        return result

    anchors = {}
    with suppress(OSError, ValueError, KeyError):
        anchors = {schedule.trip_key.train_number: schedule for schedule in _load_schedules()}
    for index, item in enumerate(result.items):
        schedule = anchors.get(item.train_number)
        if schedule is not None:
            result.items[index] = item.model_copy(
                update={
                    "departure_local": schedule.stops[0].departure_local,
                    "arrival_local": schedule.stops[-1].arrival_local,
                }
            )
    return result


@app.get("/api/public/trains/{train_number}", tags=["trains"])
def train_schedule(train_number: str, response: Response) -> TrainSchedule:
    schedule, fleet_train = _find_schedule(train_number)
    if fleet_train is None:
        return _anchor_with_coordinates(schedule)
    if not fleet_train.service_date_verified:
        response.headers[SERVICE_DATE_STATUS_HEADER] = "TIMETABLE_REFERENCE"
    return schedule


@app.get("/api/public/trains/{train_number}/route", tags=["trains"])
def train_route_geometry(train_number: str, response: Response) -> dict[str, object]:
    """Curved OSM railway GeoJSON LineString for any official CFR train (D-87, zero EO fields)."""
    response.headers["Cache-Control"] = "public, max-age=3600"
    schedule, fleet_train = _find_schedule(train_number)
    if fleet_train is None:
        schedule = _anchor_with_coordinates(schedule)
    geo_stops = [
        (stop.lat, stop.lon)
        for stop in schedule.stops
        if stop.lat is not None and stop.lon is not None
    ]
    if len(geo_stops) < 2:
        raise HTTPException(status_code=404, detail="Route geometry unavailable")
    graph = None
    with suppress(OSError, ValueError):
        graph = load_rail_graph(RAIL_NETWORK_GEOJSON)
    if graph is not None:
        coords = graph.route_coordinates(geo_stops)
    else:
        coords = [[round(lon, 5), round(lat, 5)] for lat, lon in geo_stops]
    return {
        "type": "Feature",
        "properties": {
            "train_number": schedule.trip_key.train_number,
            "corridor_id": schedule.corridor_id,
        },
        "geometry": {
            "type": "LineString",
            "coordinates": coords,
        },
    }


@app.get("/api/public/trains/{train_number}/position", tags=["trains"])
def train_position(train_number: str, response: Response) -> AggregatedTrainTelemetry:
    response.headers["Cache-Control"] = "no-store"
    schedule, fleet_train = _find_schedule(train_number)
    if fleet_train is not None and not fleet_train.service_date_verified:
        response.headers[SERVICE_DATE_STATUS_HEADER] = "TIMETABLE_REFERENCE"
    now = _utc_now()
    gps = gps_aggregator.aggregate(trip_key=schedule.trip_key, now_utc=now)
    if gps.confidence_class == "HIGH_CONCORDANT":
        return gps

    # An official stop gives a corridor anchor. The timetable alone supplies no live progress.
    station_segments = {
        stop.station_name.casefold(): stop.segment_id
        for stop in schedule.stops
        if stop.segment_id and stop.segment_id.startswith(f"{schedule.corridor_id}_SEG_")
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
    progress_m = 0.0
    if fleet_train is not None:
        active_index = _active_stop_index(fleet_train, now)
        # Original CFR sequences can have gaps where the fleet lacks a station coordinate.
        response.headers[POSITION_STOP_INDEX_HEADER] = str(active_index)
        active_segment = schedule.stops[active_index].segment_id
        if active_segment and active_segment.startswith(f"{schedule.corridor_id}_SEG_"):
            segment_id = active_segment
        else:
            segment_id = f"NATIONAL_STOP_{fleet_train.stop_sequences[active_index]}"
    elif segment_id is None:
        # Older daytime timetables may lack linked stops. Use the real corridor entry.
        lengths = _available_segment_lengths(schedule.corridor_id)
        if not lengths:
            raise HTTPException(status_code=503, detail="No scheduled corridor position available")
        if schedule.trip_key.direction == "UP":
            segment_id = next(reversed(lengths))
            progress_m = lengths[segment_id]
        else:
            segment_id = next(iter(lengths))
    return AggregatedTrainTelemetry(
        trip_key=schedule.trip_key,
        segment_id=segment_id,
        progress_m=progress_m,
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

    schedule, _ = _find_schedule(body.train_number)
    trip_key = schedule.trip_key
    now = _utc_now()
    if body.action == "start":
        if schedule.corridor_id not in DEEP_CORRIDORS:
            raise HTTPException(status_code=422)
        # Only server-generated tokens identify a session. Older PWA clients send a proposed token.
        token = gps_aggregator.start_session(trip_key=trip_key, now_utc=now)
        status = "started"
    else:
        if body.ephemeral_token is None:
            raise HTTPException(status_code=422)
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
    await bridge.push(gps_aggregator.aggregate(trip_key=trip_key, now_utc=_utc_now()))


@app.post("/api/passenger/observations", status_code=202, tags=["passenger"])
def passenger_observation(
    body: PassengerObservationRequest,
    request: Request,
    response: Response,
    background_tasks: BackgroundTasks,
) -> dict[str, bool]:
    response.headers["Cache-Control"] = "no-store"
    schedule, _ = _find_schedule(body.trip_key.train_number)
    if (
        schedule.corridor_id not in DEEP_CORRIDORS
        or body.trip_key.model_dump() != schedule.trip_key.model_dump()
    ):
        raise HTTPException(status_code=422)

    max_progress = _available_segment_lengths(schedule.corridor_id).get(body.segment_id)
    if max_progress is None or body.progress_m > max_progress:
        raise HTTPException(status_code=422)

    try:
        result = gps_aggregator.ingest_session_ping(
            ephemeral_token=body.ephemeral_token,
            trip_key=schedule.trip_key,
            corridor_id=schedule.corridor_id,
            segment_id=body.segment_id,
            progress_m=body.progress_m,
            observed_at_utc=body.observed_at_utc,
            now_utc=_utc_now(),
        )
    except ValueError:
        raise HTTPException(status_code=422) from None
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
    global _latest_demo_replay
    response.headers["Cache-Control"] = "no-store"
    schedule, _ = _find_schedule(body.train_number)
    trip_key = schedule.trip_key
    if trip_key.train_number != DEMO_REPLAY_TRAIN:
        raise HTTPException(status_code=422)
    segment_id, progress_m = DEMO_REPLAY_STEPS[body.step_index % len(DEMO_REPLAY_STEPS)]
    observed_at = _utc_now() - timedelta(seconds=body.observation_age_sec)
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
    with _demo_replay_lock:
        _latest_demo_replay = (
            telemetry if body.observation_age_sec <= STALENESS_EXPIRY_SEC else None
        )
    bridge = getattr(request.app.state, "telemetry_bridge", None)
    if bridge is not None:
        background_tasks.add_task(bridge.push, telemetry)
    return telemetry
