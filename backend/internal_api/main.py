"""Zone 1 Internal Platform FastAPI Application (Authorized Staff Only — Port 8001).

Station Owner: P3 (P3_Radu)
Contract Spec: contracts/internal_api.yaml

Implemented:
- `/health` (public).
- Server-side JWT RBAC (`viewer` / `analyst` / `admin`) + structured audit log
  (`backend.internal_api.auth`, `backend.internal_api.audit`).
- `GET /api/internal/rail-segments` (viewer+) from `data/processed/segments_m300.parquet`.
- `GET /api/internal/heatmap` (viewer+) from `data/processed/thermal_obs_m300.parquet`.
- `GET /api/internal/trains/{train_number}` (viewer+) from the official CFR XML ETL
  output `data/processed/irn473_schedule.parquet` (`backend/internal_api/cfr_xml_etl.py`).
- `POST /api/internal/simulations/what-if` (analyst | admin), `HYPOTHETICAL` only.
- `POST /api/internal/simulations/des` (analyst | admin), schematic single-track DES,
  `HYPOTHETICAL` only (`backend/simulator/single_track_des.py`).
- `POST /api/internal/telemetry/aggregate`: one-way Zone 2 -> Zone 1 bridge protected by
  `X-Bridge-Service-Token`; latest anonymized telemetry is held in memory per trip and
  served as `latest_telemetry` on `/trains/{train_number}` (`telemetry_bridge.py`).
- `GET /api/internal/ground-motion` and `GET /api/internal/segments/{segment_id}/risk`
  (viewer+): independent hazard layers, never averaged (`risk.py`).
- `GET /api/internal/scoreboard` (viewer+): deterministic Jury Scoreboard KPIs with
  per-KPI status / source / methodology (`scoreboard.py`).

- D-46 multi-scale: `?corridor_id=M300|M800|M500|ALL` (default `M300`) on segment,
  heatmap and ground-motion routes; `GET /api/internal/corridors`, `/backdrop/s3`,
  `/backdrop/s3.png` and `/national-network` (`multiscale.py`; 503 until P2's artifacts).
- `GET /api/internal/live-conditions` (viewer+): live Open-Meteo weather + MODELED UIC 60
  rail stress + EMSC earthquakes, 300 s cache, OFFLINE (never 5xx) without network
  (`live_conditions.py`, D-61 / D-64).
- D-67/D-68 (D-72): `?snapshot=archive|recent` on the national backdrop/network routes,
  `?include_recent=true` on `/heatmap`, and `GET /api/internal/live-rail-stress`
  (hourly MODELED UIC 60 stress for all corridor segments, `live_rail_stress.py`).
- `GET /api/internal/thermal-sharpening` (viewer+): MODELED S3 1 km -> 100 m ML benchmark
  (`thermal_sharpening.py`, D-52); 503 until P2's artifacts exist and pass validation.
- D-76: `GET /api/internal/national-trains` (viewer+, audit-logged): every active CFR train
  at a local time (MODELED timetable interpolation) with live Zone 2 -> 1 bridge overrides
  (OBSERVED GPS / HYPOTHETICAL Demo Replay, 120 s TTL) (`national_trains.py`).
"""

from __future__ import annotations

import re
from datetime import date, datetime
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import Depends, FastAPI, HTTPException, Path, Query, Request, Response, status
from fastapi.responses import FileResponse, JSONResponse
from pydantic import ValidationError

from backend.internal_api.audit import AuditOutcome, audit_event
from backend.internal_api.auth import (
    ANALYST_OR_ABOVE,
    VIEWER_OR_ABOVE,
    Principal,
    require_role,
)
from backend.internal_api.live_conditions import live_conditions_service
from backend.internal_api.live_rail_stress import live_rail_stress_service
from backend.internal_api.multiscale import (
    ArtifactPendingError,
    Snapshot,
    backdrop_png_path,
    list_corridors,
    load_snapshot_meta,
    national_network_path,
)
from backend.internal_api.national_trains import CORRIDOR_FILTERS, build_national_trains
from backend.internal_api.risk import SegmentRiskDetail, build_segment_risk
from backend.internal_api.scoreboard import (
    AimSpaceFirewallViolationError,
    JuryScoreboardResponse,
    build_scoreboard,
)
from backend.internal_api.settings import InternalApiSettings, get_settings
from backend.internal_api.store import (
    CorridorFilter,
    TrainNotFoundError,
    TrainNotRunningError,
    corridor_segment_ids,
    get_rail_segment,
    get_train_schedule,
    list_rail_segments,
    list_thermal_observations,
    load_hazard_observations,
)
from backend.internal_api.telemetry_bridge import (
    BRIDGE_SUBJECT,
    MAX_BRIDGE_BODY_BYTES,
    require_bridge_service_token,
    telemetry_store,
)
from backend.internal_api.thermal_sharpening import (
    SharpeningUnavailableError,
    build_thermal_sharpening,
)
from backend.simulator.single_track_des import DesInputError, run_single_track_des
from backend.simulator.what_if import simulate_what_if_speed_cap
from contracts.schemas import (
    AggregatedTrainTelemetry,
    CorridorCatalogEntry,
    DesSimulationRequest,
    DesSimulationResult,
    HazardObservation,
    InternalTrainDetail,
    LiveConditionsResponse,
    LiveCorridorRailStressResponse,
    NationalTrainsResponse,
    RailSegment,
    SegmentThermalObservation,
    Sentinel3BackdropMeta,
    ThermalSharpeningResponse,
    WhatIfRequest,
    WhatIfResult,
)

LOCAL_TZ = ZoneInfo("Europe/Bucharest")

app = FastAPI(
    title="ORTE Internal Platform API (Zone 1)",
    version="0.1.0",
    description="Authorized staff-only backend for Romanian railway thermal & multi-hazard review.",
)


@app.get("/health", tags=["system"])
async def health() -> dict[str, str | bool]:
    """Return Zone 1 service health and architectural isolation status."""
    return {
        "status": "ok",
        "service": "internal_api",
        "zone": "ZONE_1_INTERNAL_STAFF",
        "isolated_from_public_db": True,
    }


@app.get(
    "/api/internal/rail-segments",
    response_model=list[RailSegment],
    tags=["corridor"],
    summary="List Corridor M300 ~1 km station-bounded railway segments",
)
def get_rail_segments(
    corridor_id: CorridorFilter = Query(
        default="M300", description="Corridor filter (M300, M800, M500, or ALL)"
    ),
    _principal: Principal = Depends(require_role(*VIEWER_OR_ABOVE)),
) -> list[RailSegment]:
    """Return `OBSERVED` segments with OSM geometric distance kept separate from CFR km."""
    return list_rail_segments(corridor_id)


@app.get(
    "/api/internal/heatmap",
    response_model=list[SegmentThermalObservation],
    tags=["thermal"],
    summary="Corridor M300 Landsat 9 thermal observations (OBSERVED LST + MODELED railtemp)",
)
def get_heatmap(
    scene_id: str | None = Query(
        default=None,
        min_length=1,
        description="Restrict to one scene; when omitted every scene of `pass_type` is returned "
        "(group by `scene_id` / `acq_time_utc`, never aggregate across scenes).",
    ),
    pass_type: Literal["DAY", "NIGHT"] = Query(
        default="DAY", description="Exactly one pass type per response; DAY and NIGHT never mix."
    ),
    corridor_id: CorridorFilter = Query(
        default="M300", description="Corridor filter (M300, M800, M500, or ALL)"
    ),
    include_recent: bool = Query(
        default=False,
        description="Append the daily-pulled recent Landsat 9 scenes (D-67) to the frozen "
        "July 2024 archive, deduped by (segment_id, scene_id).",
    ),
    _principal: Principal = Depends(require_role(*VIEWER_OR_ABOVE)),
) -> list[SegmentThermalObservation]:
    """Return per-segment observations ordered by scene acquisition time, then chainage.

    Satellite LST is the mixed 100 m native-pixel surface temperature (delivered on a 30 m
    grid), not steel rail temperature; `< 50 %` coverage segments carry no LST (GRAY), and
    `shared_pixel_group` flags neighbours sharing one native pixel.
    """
    return list_thermal_observations(
        pass_type=pass_type,
        scene_id=scene_id,
        corridor_id=corridor_id,
        include_recent=include_recent,
    )


@app.get(
    "/api/internal/trains/{train_number}",
    response_model=InternalTrainDetail,
    tags=["trains"],
    summary="Retrieve official CFR XML schedule (IRN 473) + latest anonymized telemetry",
)
def get_train(
    train_number: str = Path(..., min_length=1, max_length=32, examples=["IRN 473"]),
    service_date: date | None = Query(
        default=None,
        description=(
            "Train circulation date at origin (kept separate from satellite scene dates); "
            "defaults to today in Europe/Bucharest."
        ),
    ),
    _principal: Principal = Depends(require_role(*VIEWER_OR_ABOVE)),
) -> InternalTrainDetail:
    """Return the `OBSERVED` official timetable plus the latest bridged telemetry (<= 120 s)."""
    circulation_date = service_date or datetime.now(LOCAL_TZ).date()
    try:
        schedule = get_train_schedule(train_number, circulation_date)
    except TrainNotFoundError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Train not found") from exc
    except TrainNotRunningError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    latest = telemetry_store.latest(schedule.trip_key.train_number, circulation_date)
    return InternalTrainDetail(schedule=schedule, latest_telemetry=latest)


_AT_LOCAL = re.compile(r"([01]\d|2[0-3]):([0-5]\d)")


@app.get(
    "/api/internal/national-trains",
    response_model=NationalTrainsResponse,
    tags=["trains"],
    summary="Active Romanian CFR trains at a local time + live Zone 2->1 bridge overlays (D-76)",
    responses={422: {"description": "Invalid at_local format or unknown corridor_id"}},
)
def get_national_trains(
    request: Request,
    at_local: str | None = Query(
        default=None,
        max_length=16,
        description="Local Romania time HH:MM (default: current Europe/Bucharest clock)",
        examples=["10:15"],
    ),
    service_date: date | None = Query(
        default=None,
        description="Evaluated calendar date (default: today in Europe/Bucharest). Overnight "
        "trains that left on an earlier day keep their own origin `service_date`.",
    ),
    corridor_id: str = Query(
        default="ALL", max_length=16, description="Corridor filter (ALL, M300, M800, or M500)"
    ),
    principal: Principal = Depends(require_role(*VIEWER_OR_ABOVE)),
) -> NationalTrainsResponse:
    """MODELED timetable pins + OBSERVED GPS / HYPOTHETICAL Demo Replay bridge overrides."""
    identity = {
        "subject": principal.subject,
        "role": principal.role,
        "auth_method": principal.auth_method,
    }

    def reject(reason: str, detail: str) -> HTTPException:
        audit_event(
            "national_trains.read",
            outcome="DENY",
            request=request,
            status_code=422,
            reason=reason,
            **identity,
        )
        return HTTPException(422, detail=detail)

    if corridor_id not in CORRIDOR_FILTERS:
        raise reject("unknown_corridor_id", f"corridor_id must be one of {list(CORRIDOR_FILTERS)}")
    now_local = datetime.now(LOCAL_TZ)
    if at_local is None:
        at_seconds = now_local.hour * 3600 + now_local.minute * 60 + now_local.second
    elif match := _AT_LOCAL.fullmatch(at_local):
        at_seconds = int(match[1]) * 3600 + int(match[2]) * 60
    else:
        raise reject("invalid_at_local", "at_local must be HH:MM (00:00-23:59)")

    result = build_national_trains(
        service_date=service_date or now_local.date(),
        at_seconds=at_seconds,
        telemetry=telemetry_store,
        corridor_filter=corridor_id,
    )
    audit_event(
        "national_trains.read",
        outcome="ALLOW",
        request=request,
        status_code=200,
        **identity,
        corridor_id=corridor_id,
        fleet_scope=result.fleet_scope,
        active_train_count=result.active_train_count,
        live_bridge_count=result.live_bridge_count,
    )
    return result


@app.post(
    "/api/internal/simulations/what-if",
    response_model=WhatIfResult,
    tags=["simulations"],
    summary="Run manual hypothetical speed cap travel-time delta simulation (analyst | admin)",
)
def run_what_if_simulation(
    body: WhatIfRequest,
    request: Request,
    principal: Principal = Depends(require_role(*ANALYST_OR_ABOVE)),
) -> WhatIfResult:
    """Return a `HYPOTHETICAL` scenario result with the mandatory disclaimer."""
    result = simulate_what_if_speed_cap(body)
    audit_event(
        "simulation.what_if",
        outcome="ALLOW",
        request=request,
        status_code=200,
        subject=principal.subject,
        role=principal.role,
        auth_method=principal.auth_method,
        train_number=body.train_number,
        restriction_count=len(body.restrictions),
        added_delay_min=result.added_delay_min,
    )
    return result


@app.post(
    "/api/internal/simulations/des",
    response_model=DesSimulationResult,
    tags=["simulations"],
    summary="Run schematic 3-station / 1-loop / 2-train single-track DES (analyst | admin)",
)
def run_des_simulation(
    body: DesSimulationRequest,
    request: Request,
    principal: Principal = Depends(require_role(*ANALYST_OR_ABOVE)),
) -> DesSimulationResult:
    """Return a didactic `HYPOTHETICAL` crossing-conflict / secondary-delay result."""
    identity = {
        "subject": principal.subject,
        "role": principal.role,
        "auth_method": principal.auth_method,
    }
    try:
        result = run_single_track_des(body)
    except DesInputError as exc:
        audit_event(
            "simulation.des",
            outcome="DENY",
            request=request,
            status_code=422,
            reason="invalid_des_parameters",
            **identity,
        )
        raise HTTPException(422, detail=str(exc)) from exc
    audit_event(
        "simulation.des",
        outcome="ALLOW",
        request=request,
        status_code=200,
        **identity,
        train_a_id=body.train_a_id,
        train_b_id=body.train_b_id,
        conflicts_detected=result.conflicts_detected,
        secondary_delay_min=result.secondary_delay_min,
    )
    return result


_BRIDGE_REQUEST_BODY = {
    "required": True,
    "content": {
        "application/json": {"schema": {"$ref": "#/components/schemas/AggregatedTrainTelemetry"}}
    },
}


def _bridge_audit(
    request: Request, outcome: AuditOutcome, status_code: int, **details: object
) -> None:
    audit_event(
        "bridge.telemetry_aggregate",
        outcome=outcome,
        request=request,
        status_code=status_code,
        subject=BRIDGE_SUBJECT,
        auth_method="service_token",
        **details,
    )


@app.post(
    "/api/internal/telemetry/aggregate",
    status_code=status.HTTP_202_ACCEPTED,
    tags=["bridge"],
    summary="One-way service-authenticated bridge receiving anonymized AggregatedTrainTelemetry",
    dependencies=[Depends(require_bridge_service_token)],
    openapi_extra={"requestBody": _BRIDGE_REQUEST_BODY},
    responses={
        401: {"description": "Invalid or missing bridge service token"},
        422: {"description": "Schema violation (e.g. forbidden raw PII field); values not echoed"},
    },
)
async def ingest_bridge_telemetry(request: Request) -> JSONResponse:
    """Validate strictly (`extra="forbid"`) AFTER token auth; store latest per trip in memory.

    The body is parsed manually so 422 responses and audit records carry only field
    locations and error types, never the submitted values (no PII echo).
    """
    raw = await request.body()
    if len(raw) > MAX_BRIDGE_BODY_BYTES:
        _bridge_audit(request, "DENY", 413, reason="body_too_large")
        raise HTTPException(413, detail="Body too large")
    try:
        telemetry = AggregatedTrainTelemetry.model_validate_json(raw)
    except ValidationError as exc:
        errors = [
            {"loc": [str(part) for part in err["loc"]], "type": err["type"]}
            for err in exc.errors(include_url=False, include_input=False, include_context=False)
        ]
        _bridge_audit(request, "DENY", 422, reason="schema_violation", errors=errors)
        return JSONResponse(status_code=422, content={"detail": errors})

    outcome = telemetry_store.ingest(telemetry)
    _bridge_audit(
        request,
        "ALLOW",
        202,
        reason=outcome,
        train_number=telemetry.trip_key.train_number,
        service_date=telemetry.trip_key.service_date,
        source_type=telemetry.source_type,
        confidence_class=telemetry.confidence_class,
    )
    return JSONResponse(
        status_code=status.HTTP_202_ACCEPTED,
        content={
            "status": outcome,
            "train_number": telemetry.trip_key.train_number,
            "service_date": telemetry.trip_key.service_date.isoformat(),
        },
    )


@app.get(
    "/api/internal/ground-motion",
    response_model=list[HazardObservation],
    tags=["hazards"],
    summary="Copernicus EGMS InSAR ground-motion observations (mm/yr), independent layer",
)
def get_ground_motion(
    response: Response,
    corridor_id: CorridorFilter = Query(
        default="M300", description="Corridor filter (M300, M800, M500, or ALL)"
    ),
    _principal: Principal = Depends(require_role(*VIEWER_OR_ABOVE)),
) -> list[HazardObservation]:
    """Return only `EGMS_GROUND_MOTION` rows of the corridor (never fused with other layers).

    `X-ORTE-Hazard-Source` reports `PROCESSED_PARQUET` or `DEMO_FIXTURE`.
    """
    store = load_hazard_observations()
    segment_ids = corridor_segment_ids(corridor_id)
    response.headers["X-ORTE-Hazard-Source"] = store.data_source
    return [
        o
        for o in store.observations
        if o.hazard_type == "EGMS_GROUND_MOTION" and o.segment_id in segment_ids
    ]


@app.get(
    "/api/internal/segments/{segment_id}/risk",
    response_model=SegmentRiskDetail,
    tags=["hazards"],
    summary="Independent multi-hazard detail (never averaged into one black-box scalar)",
)
def get_segment_risk(
    segment_id: str = Path(..., min_length=1, max_length=64),
    corridor_id: CorridorFilter | None = Query(
        default=None,
        description="Optional: 404 unless the segment belongs to this corridor (any if omitted)",
    ),
    _principal: Principal = Depends(require_role(*VIEWER_OR_ABOVE)),
) -> SegmentRiskDetail:
    """Thermal scenes + every hazard observation + per-layer ACTIVE / MISSING metadata."""
    segment = get_rail_segment(segment_id)
    if segment is None or (corridor_id not in (None, "ALL") and segment.corridor_id != corridor_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Segment not found")
    return build_segment_risk(segment)


@app.get(
    "/api/internal/scoreboard",
    response_model=JuryScoreboardResponse,
    tags=["scoreboard"],
    summary="Deterministic Jury Scoreboard metrics (JuryScoreboardMetrics + per-KPI status)",
)
def get_scoreboard(
    request: Request,
    principal: Principal = Depends(require_role(*VIEWER_OR_ABOVE)),
) -> JuryScoreboardResponse:
    """Return every KPI; `kpi_status == "PENDING_INPUT"` marks placeholders, not measurements."""
    try:
        return build_scoreboard()
    except AimSpaceFirewallViolationError as exc:
        audit_event(
            "scoreboard.aim_space_firewall",
            outcome="DENY",
            request=request,
            status_code=503,
            subject=principal.subject,
            role=principal.role,
            auth_method=principal.auth_method,
            reason="aim_space_files_tracked",
        )
        raise HTTPException(503, detail=f"AIM Space firewall violation: {exc}") from exc


# ------------------------------------------------------------------------------
# D-46 multi-scale national overview + deep corridor catalog
# ------------------------------------------------------------------------------

_ARTIFACT_CACHE = "private, max-age=3600"
_RECENT_CACHE = "private, max-age=300"  # daily-refresh files change every day (D-68)
_SNAPSHOT_QUERY = Query(
    default="archive",
    description="National Sentinel-3 snapshot: `archive` (frozen 9 Jul 2024 heatwave, default) "
    "or `recent` (daily-pulled latest pass, D-68). `recent` never falls back to the archive.",
)


def _pending(exc: ArtifactPendingError) -> HTTPException:
    return HTTPException(
        503,
        detail=str(exc),
        headers={"Retry-After": "3600", "X-ORTE-Artifact-Status": "PENDING"},
    )


def _invalid(exc: ValueError) -> HTTPException:
    return HTTPException(
        503,
        detail=f"artifact failed validation: {type(exc).__name__}",
        headers={"Retry-After": "3600", "X-ORTE-Artifact-Status": "INVALID"},
    )


def _artifact_cache(snapshot: Snapshot) -> str:
    return _ARTIFACT_CACHE if snapshot == "archive" else _RECENT_CACHE


@app.get(
    "/api/internal/corridors",
    response_model=list[CorridorCatalogEntry],
    tags=["corridor"],
    summary="List deep 100 m corridors (M300, M800, M500) that have real segment data",
)
def get_corridors(
    _principal: Principal = Depends(require_role(*VIEWER_OR_ABOVE)),
) -> list[CorridorCatalogEntry]:
    """Counts, length and WGS84 bounds are computed from each corridor's segments."""
    return list_corridors()


@app.get(
    "/api/internal/backdrop/s3",
    response_model=Sentinel3BackdropMeta,
    tags=["thermal"],
    summary="National 1 km Sentinel-3 SLSTR backdrop metadata and WGS84 bounds",
)
def get_backdrop_meta(
    response: Response,
    snapshot: Snapshot = _SNAPSHOT_QUERY,
    _principal: Principal = Depends(require_role(*VIEWER_OR_ABOVE)),
) -> Sentinel3BackdropMeta:
    """`X-ORTE-Data-Source`: `P2_RENDER_META` | `COMPUTED_FROM_PARQUET` | `DEMO_FIXTURE`
    (archive) or `P2_DAILY_REFRESH_META` (recent).

    `X-ORTE-Backdrop-PNG` says whether `image_url` is servable yet (`AVAILABLE` / `PENDING`).
    """
    try:
        meta, source = load_snapshot_meta(snapshot)
    except ArtifactPendingError as exc:
        raise _pending(exc) from exc
    except ValueError as exc:
        raise _invalid(exc) from exc
    response.headers["X-ORTE-Data-Source"] = source
    response.headers["X-ORTE-Snapshot"] = snapshot
    try:
        backdrop_png_path(snapshot)
        response.headers["X-ORTE-Backdrop-PNG"] = "AVAILABLE"
    except (ArtifactPendingError, ValueError):
        response.headers["X-ORTE-Backdrop-PNG"] = "PENDING"
    return meta


@app.get(
    "/api/internal/backdrop/s3.png",
    response_class=FileResponse,
    tags=["thermal"],
    summary="Pre-rendered national 1 km Sentinel-3 RGBA thermal overlay PNG (P2 artifact)",
    responses={503: {"description": "PNG not yet delivered by P2"}},
)
def get_backdrop_png(
    snapshot: Snapshot = _SNAPSHOT_QUERY,
    _principal: Principal = Depends(require_role(*VIEWER_OR_ABOVE)),
) -> FileResponse:
    try:
        path = backdrop_png_path(snapshot)
    except ArtifactPendingError as exc:
        raise _pending(exc) from exc
    except ValueError as exc:
        raise _invalid(exc) from exc
    return FileResponse(
        path,
        media_type="image/png",
        headers={"Cache-Control": _artifact_cache(snapshot), "X-ORTE-Snapshot": snapshot},
    )


@app.get(
    "/api/internal/national-network",
    response_class=FileResponse,
    tags=["corridor"],
    summary="Compact GeoJSON FeatureCollection of the Romanian railway network (OSM ODbL-1.0)",
    responses={503: {"description": "GeoJSON not yet delivered by P2"}},
)
def get_national_network(
    snapshot: Snapshot = _SNAPSHOT_QUERY,
    _principal: Principal = Depends(require_role(*VIEWER_OR_ABOVE)),
) -> FileResponse:
    try:
        path, feature_count = national_network_path(snapshot)
    except ArtifactPendingError as exc:
        raise _pending(exc) from exc
    except ValueError as exc:
        raise _invalid(exc) from exc
    return FileResponse(
        path,
        media_type="application/geo+json",
        headers={
            "Cache-Control": _artifact_cache(snapshot),
            "X-ORTE-Feature-Count": str(feature_count),
            "X-ORTE-Snapshot": snapshot,
        },
    )


@app.get(
    "/api/internal/thermal-sharpening",
    response_model=ThermalSharpeningResponse,
    tags=["thermal"],
    summary="MODELED Sentinel-3 1 km -> 100 m thermal sharpening benchmark (D-52)",
    responses={503: {"description": "Artifacts not yet delivered by P2, or failed validation"}},
)
def get_thermal_sharpening(
    corridor_id: CorridorFilter = Query(
        default="M300", description="Corridor filter (M300, M800, M500, or ALL)"
    ),
    _principal: Principal = Depends(require_role(*VIEWER_OR_ABOVE)),
) -> ThermalSharpeningResponse:
    """MODELED only: never replaces OBSERVED Landsat 9 and never fills cloudy pixels.

    503 carries `X-ORTE-Artifact-Status: PENDING` (not delivered) or `INVALID`.
    """
    try:
        return build_thermal_sharpening(corridor_id)
    except SharpeningUnavailableError as exc:
        raise HTTPException(
            503,
            detail=exc.reason,
            headers={"Retry-After": "3600", "X-ORTE-Artifact-Status": exc.status},
        ) from exc


@app.get(
    "/api/internal/live-conditions",
    response_model=LiveConditionsResponse,
    tags=["live"],
    summary="Live corridor weather (OBSERVED) + UIC 60 rail stress (MODELED) + EMSC quakes",
)
async def get_live_conditions(
    request: Request,
    principal: Principal = Depends(require_role(*VIEWER_OR_ABOVE)),
    settings: InternalApiSettings = Depends(get_settings),
) -> LiveConditionsResponse:
    """Always 200: LIVE, PARTIAL or OFFLINE (airplane mode), never 5xx. Cached 300 s."""
    result = await live_conditions_service.build(
        network_disabled=settings.live_conditions_disable_network
    )
    audit_event(
        "live_conditions.read",
        outcome="ALLOW",
        request=request,
        status_code=200,
        subject=principal.subject,
        role=principal.role,
        auth_method=principal.auth_method,
        live_status=result.live_status,
        weather_status=result.weather_status,
        seismic_status=result.seismic_status,
        weather_stations=len(result.weather_stations),
        seismic_events=len(result.seismic_events),
    )
    return result


@app.get(
    "/api/internal/live-rail-stress",
    response_model=LiveCorridorRailStressResponse,
    tags=["live"],
    summary="Hourly live MODELED UIC 60 rail temperature & axial stress for corridor segments",
)
async def get_live_rail_stress(
    request: Request,
    corridor_id: CorridorFilter = Query(
        default="ALL", description="Corridor filter (M300, M800, M500, or ALL)"
    ),
    principal: Principal = Depends(require_role(*VIEWER_OR_ABOVE)),
    settings: InternalApiSettings = Depends(get_settings),
) -> LiveCorridorRailStressResponse:
    """Always 200: LIVE (interpolated from 12 batched anchors) or OFFLINE, never 5xx."""
    result = await live_rail_stress_service.build_rail_stress(
        corridor_id, network_disabled=settings.live_conditions_disable_network
    )
    audit_event(
        "live_rail_stress.read",
        outcome="ALLOW",
        request=request,
        status_code=200,
        subject=principal.subject,
        role=principal.role,
        auth_method=principal.auth_method,
        corridor_id=corridor_id,
        live_status=result.live_status,
        sampled_anchor_count=result.sampled_anchor_count,
        segments=len(result.segments),
    )
    return result
