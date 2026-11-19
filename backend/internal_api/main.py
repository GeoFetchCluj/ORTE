"""Zone 1 Internal Platform FastAPI Application (Authorized Staff Only — Port 8001).

Station Owner: P3 (P3_Radu)
Contract Spec: contracts/internal_api.yaml

Day-0 Runnable Skeleton exposing `/health`. Station P3 implements JWT RBAC
(`viewer` / `analyst` / `admin`), audit logging, CFR XML / Parquet query routes,
What-If & DES endpoints, Jury Scoreboard, and the service-authenticated one-way
telemetry bridge (`POST /api/internal/telemetry/aggregate`).
"""

from __future__ import annotations

from fastapi import FastAPI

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
