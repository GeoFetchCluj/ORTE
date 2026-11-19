"""Open EO Processing Pipeline — Landsat 9 C2 L2SP, Sentinel-3 SLSTR & Multi-Hazard ETL.

Station Owner: P2 (P2_David)

Scientific Guardrails (AGENTS.md):
- Landsat 9 ST_B10 native thermal resolution is ALWAYS 100 m (delivered on 30 m grid).
- Mask invalid pixels first using nearest-neighbor QA_PIXEL bits:
  bit 1 (dilated cloud), bit 2 (cirrus), bit 3 (cloud),
  bit 4 (cloud shadow), bit 5 (snow), bit 7 (water).
- Convert DN == 0 -> NaN; apply T[°C] = DN * 0.00341802 + 149.0 - 273.15.
- Segments with valid_coverage_pct < 50.0 MUST set lst_median_c = None and
  lst_anomaly_c = None (render GRAY / Insufficient Data).
- Never mix DAY and NIGHT passes in a single ranking or anomaly calculation.
- Compute shared_pixel_group for adjacent segments sharing a native 100 m pixel.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

from contracts.schemas import SegmentThermalObservation

LANDSAT9_ST_SCALE: float = 0.00341802
LANDSAT9_ST_OFFSET_K: float = 149.0
KELVIN_TO_CELSIUS: float = 273.15
QA_PIXEL_INVALID_BITS: tuple[int, ...] = (1, 2, 3, 4, 5, 7)
MIN_VALID_COVERAGE_PCT: float = 50.0


def scale_landsat9_st_b10_to_celsius(
    st_b10_dn: np.ndarray,
    qa_pixel: np.ndarray,
) -> np.ndarray:
    """Convert raw Landsat 9 C2 L2SP ST_B10 DN array to masked Celsius temperatures.

    Pending P2 implementation (Gate 1 / Gate 3).
    """
    raise NotImplementedError("Pending P2 implementation: Landsat 9 ST_B10 scaling & QA_PIXEL mask")


def aggregate_segment_thermal_observations(
    st_b10_path: Path,
    qa_pixel_path: Path,
    segments_parquet_path: Path,
    *,
    scene_id: str,
    pass_type: str = "DAY",
) -> list[SegmentThermalObservation]:
    """Aggregate masked Landsat 9 ST_B10 onto ~1 km M300 corridor segments in EPSG:3844.

    Pending P2 implementation (Gate 1).
    """
    raise NotImplementedError("Pending P2 implementation: corridor thermal aggregation")
