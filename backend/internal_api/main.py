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

Pending (see PLAN.md): Sentinel-3 national backdrop (awaiting P2 artifact), hazard routes,
DES endpoint, Jury Scoreboard, and the service-token one-way telemetry bridge.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import Depends, FastAPI, HTTPException, Path, Query, Request, status

from backend.internal_api.audit import audit_event
from backend.internal_api.auth import (
    ANALYST_OR_ABOVE,
    VIEWER_OR_ABOVE,
    Principal,
    require_role,
)
from backend.internal_api.models import InternalTrainDetail
from backend.internal_api.store import (
    TrainNotFoundError,
    TrainNotRunningError,
    get_train_schedule,
    list_rail_segments,
    list_thermal_observations,
)
from backend.simulator.what_if import simulate_what_if_speed_cap
from contracts.schemas import (
    RailSegment,
    SegmentThermalObservation,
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
    corridor_id: str = Query(default="M300", min_length=1),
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
    _principal: Principal = Depends(require_role(*VIEWER_OR_ABOVE)),
) -> list[SegmentThermalObservation]:
    """Return per-segment observations ordered by scene acquisition time, then chainage.

    Satellite LST is the mixed 100 m native-pixel surface temperature (delivered on a 30 m
    grid), not steel rail temperature; `< 50 %` coverage segments carry no LST (GRAY), and
    `shared_pixel_group` flags neighbours sharing one native pixel.
    """
    return list_thermal_observations(pass_type=pass_type, scene_id=scene_id)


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
    """Return the `OBSERVED` official timetable; telemetry stays null until the bridge lands."""
    circulation_date = service_date or datetime.now(LOCAL_TZ).date()
    try:
        schedule = get_train_schedule(train_number, circulation_date)
    except TrainNotFoundError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Train not found") from exc
    except TrainNotRunningError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    return InternalTrainDetail(schedule=schedule, latest_telemetry=None)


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
