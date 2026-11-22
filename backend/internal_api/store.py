"""Read-only offline data store for the Zone 1 Internal API.

Station Owner: P3 (P3_Radu)

Serves committed `data/processed/` artifacts (Demo Day runs 100% offline), falling back
to the frozen `contracts/fixtures/` only when a processed artifact is absent. Every
record is validated against the frozen `contracts/schemas.py` models before serving.
"""

from __future__ import annotations

import json
import logging
from functools import lru_cache

import pyarrow.parquet as pq

from backend.internal_api.settings import REPO_ROOT
from contracts.schemas import RailSegment

logger = logging.getLogger(__name__)

SEGMENTS_PARQUET = REPO_ROOT / "data" / "processed" / "segments_m300.parquet"
SEGMENTS_FIXTURE = REPO_ROOT / "contracts" / "fixtures" / "segments_demo.json"


@lru_cache(maxsize=1)
def load_rail_segments() -> tuple[RailSegment, ...]:
    """Load and validate all corridor segments (OSM geometric distance + official CFR km)."""
    if SEGMENTS_PARQUET.exists():
        available = set(pq.read_schema(SEGMENTS_PARQUET).names)
        columns = [name for name in RailSegment.model_fields if name in available]
        frame = pq.read_table(SEGMENTS_PARQUET, columns=columns).to_pandas()
        frame = frame.astype(object).where(frame.notna(), None)
        records = frame.to_dict(orient="records")
    else:
        logger.warning("%s missing; serving demo fixture %s", SEGMENTS_PARQUET, SEGMENTS_FIXTURE)
        records = json.loads(SEGMENTS_FIXTURE.read_text(encoding="utf-8"))
    return tuple(RailSegment.model_validate(record) for record in records)


def list_rail_segments(corridor_id: str) -> list[RailSegment]:
    """Return the segments of one corridor in chainage order as stored."""
    return [segment for segment in load_rail_segments() if segment.corridor_id == corridor_id]
