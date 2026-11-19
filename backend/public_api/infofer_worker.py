"""Authorized Server-Side Infofer Polling Worker & Offline Parquet Cache.

Station Owner: P5 (P5_Cici)

SCRAPING HYGIENE & LEGAL GUARDRAILS (AGENTS.md):
- Poll Infofer STRICTLY server-side — NEVER directly from passenger browsers/phones.
- Enforce `>= 60 s` minimum polling interval + exponential backoff on errors/429s.
- Gate live polling behind `.env` (`INFOFER_SCRAPING_AUTHORIZED=true` + token).
- Explicitly distinguish `INFOFER_OPERATOR_GPS` vs `INFOFER_IRIS_APPROX`.
- Persist snapshots continuously to `data/processed/infofer_snapshot.parquet` so
  Demo Day runs 100% offline.
- Static timetables ALWAYS come from `data.gov.ro` CFR XML (`OGL-ROU-1.0`).
"""

from __future__ import annotations

from pathlib import Path

from contracts.schemas import InfoferTrainSnapshot

MIN_POLL_INTERVAL_SEC: int = 60


def fetch_or_load_infofer_snapshot(
    train_number: str,
    *,
    snapshot_parquet_path: Path,
    scraping_authorized: bool = False,
    poll_interval_sec: int = MIN_POLL_INTERVAL_SEC,
) -> InfoferTrainSnapshot:
    """Return latest Infofer snapshot (offline Parquet fallback when unauthorized/offline).

    Pending P5 implementation (Week 2).
    """
    if poll_interval_sec < MIN_POLL_INTERVAL_SEC:
        raise ValueError(f"poll_interval_sec must be >= {MIN_POLL_INTERVAL_SEC} seconds")
    raise NotImplementedError("Pending P5 implementation: authorized Infofer worker & cache")
