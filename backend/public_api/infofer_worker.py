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

from datetime import datetime
from pathlib import Path

import pyarrow.parquet as pq
from pyarrow import ArrowException
from pydantic import ValidationError

from contracts.schemas import InfoferTrainSnapshot, TrainTripKey

MIN_POLL_INTERVAL_SEC: int = 60


def load_cached_infofer_snapshot(
    trip_key: TrainTripKey,
    *,
    snapshot_parquet_path: Path,
    now_utc: datetime,
) -> InfoferTrainSnapshot | None:
    """Read the newest usable snapshot for this trip from an optional offline cache.

    Cache records follow InfoferTrainSnapshot.model_dump(), with trip_key stored
    as a struct and fetched_at_utc as a timezone-aware timestamp.
    """
    try:
        with pq.ParquetFile(snapshot_parquet_path) as cache:
            records = cache.read().to_pylist()
    except (ArrowException, OSError):
        return None

    latest = None
    for record in records:
        try:
            snapshot = InfoferTrainSnapshot.model_validate(record)
        except ValidationError:
            continue
        fetched_at = snapshot.fetched_at_utc
        if snapshot.trip_key != trip_key or fetched_at.utcoffset() is None or fetched_at > now_utc:
            continue
        if latest is None or fetched_at > latest.fetched_at_utc:
            latest = snapshot

    if latest is None:
        return None
    return latest.model_copy(update={"is_cached_fallback": True})


def fetch_or_load_infofer_snapshot(
    train_number: str,
    *,
    snapshot_parquet_path: Path,
    scraping_authorized: bool = False,
    poll_interval_sec: int = MIN_POLL_INTERVAL_SEC,
) -> InfoferTrainSnapshot:
    """Pending Gate 3 entry point for authorized polling and cache updates."""
    if poll_interval_sec < MIN_POLL_INTERVAL_SEC:
        raise ValueError(f"poll_interval_sec must be >= {MIN_POLL_INTERVAL_SEC} seconds")
    raise NotImplementedError("Pending P5 implementation: authorized Infofer polling")
