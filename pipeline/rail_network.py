"""Corridor M300 OSM Railway Centerline Segmentation in EPSG:3844.

Station Owner: P2 (P2_David)

Produces ~1 km station-bounded segments along Corridor M300
(Brașov – Predeal – Ploiești – Brazi – Buftea – București Nord), keeping OSM geometric
chainage (`geom_dist_start_m` / `geom_dist_end_m`) strictly separate from official CFR km.
"""

from __future__ import annotations

from pathlib import Path

from contracts.schemas import RailSegment


def build_m300_segments(
    osm_input_path: Path,
    output_parquet_path: Path,
    *,
    target_segment_length_m: float = 1000.0,
    target_crs: str = "EPSG:3844",
) -> list[RailSegment]:
    """Slice OSM Corridor M300 geometry into ~1 km station-bounded segments.

    Pending P2 implementation (Gate 1).
    """
    raise NotImplementedError("Pending P2 implementation: OSM M300 rail segmentation")
