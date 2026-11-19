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

from fastapi import FastAPI

app = FastAPI(
    title="ORTE Public Passenger PWA API (Zone 2)",
    version="0.1.0",
    description=(
        "Isolated public API for schedule-first train lookup, authorized server-side "
        "Infofer snapshots, in-memory foreground GPS crowdsourcing, and Demo Replay."
    ),
)


@app.get("/health", tags=["system"])
async def health() -> dict[str, str | bool]:
    """Return Zone 2 service health and architectural isolation status."""
    return {
        "status": "ok",
        "service": "public_api",
        "zone": "ZONE_2_PUBLIC_PASSENGER",
        "isolated_from_internal_db": True,
    }
