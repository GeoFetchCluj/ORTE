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

import json
import math
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

import geopandas as gpd
import httpx
import numpy as np
import pandas as pd
import pyproj
import rasterio
import shapely
from rasterio.transform import Affine
from rasterio.warp import Resampling, reproject, transform_bounds
from rasterio.windows import Window
from rasterio.windows import from_bounds as window_from_bounds
from shapely import transform as shapely_transform

from contracts.schemas import SegmentThermalObservation
from pipeline.rail_physics import estimate_rail_temp_and_stress

LANDSAT9_ST_SCALE: float = 0.00341802
LANDSAT9_ST_OFFSET_K: float = 149.0
KELVIN_TO_CELSIUS: float = 273.15
QA_PIXEL_INVALID_BITS: tuple[int, ...] = (1, 2, 3, 4, 5, 7)
MIN_VALID_COVERAGE_PCT: float = 50.0
LANDSAT9_NATIVE_RESOLUTION_M: int = 100
LANDSAT9_DELIVERED_GRID_M: int = 30
TARGET_METRIC_CRS: str = "EPSG:3844"
VALID_PASS_TYPES: frozenset[str] = frozenset({"DAY", "NIGHT"})
PLANETARY_COMPUTER_STAC_URL: str = "https://planetarycomputer.microsoft.com/api/stac/v1"
PLANETARY_COMPUTER_SAS_TOKEN_URL: str = (
    "https://planetarycomputer.microsoft.com/api/sas/v1/token/landsat-c2-l2"
)
OPEN_METEO_ARCHIVE_URL: str = "https://archive-api.open-meteo.com/v1/archive"
# Consecutive 16-day USGS Landsat 9 C2 L2SP Tier 1 summer pair (Path 183 / Row 029):
# 1) 2024-07-09: clear Romania heatwave pass (0.61% scene cloud, >98% Brazi-Buftea valid)
# 2) 2024-07-25: partially cloud-occluded pass (38.95% scene cloud, triggers <50% GRAY rule)
DEFAULT_M300_L9_SCENES: tuple[str, str] = (
    "LC09_L2SP_183029_20240709_02_T1",
    "LC09_L2SP_183029_20240725_02_T1",
)


def build_qa_pixel_invalid_mask(qa_pixel: np.ndarray) -> np.ndarray:
    """Return boolean mask where True marks invalid Landsat 9 QA_PIXEL flags.

    Masks bits 1 (dilated cloud), 2 (cirrus), 3 (cloud), 4 (cloud shadow),
    5 (snow), and 7 (water).
    """
    invalid_bitmask = 0
    for bit in QA_PIXEL_INVALID_BITS:
        invalid_bitmask |= 1 << bit
    qa_int = np.asarray(qa_pixel, dtype=np.uint64)
    return (qa_int & np.uint64(invalid_bitmask)) != 0


def scale_landsat9_st_b10_to_celsius(
    st_b10_dn: np.ndarray,
    qa_pixel: np.ndarray,
) -> np.ndarray:
    """Convert raw Landsat 9 C2 L2SP ST_B10 DN array to masked Celsius temperatures.

    Enforces Guardrail 1:
    - Masks QA_PIXEL bits 1, 2, 3, 4, 5, 7 first (caller must ensure nearest-neighbor
      resampling whenever QA_PIXEL is reprojected or resampled).
    - Converts fill pixels (DN == 0) and non-finite inputs to NaN.
    - Applies exact USGS Collection 2 Level-2 scaling:
      ``T[°C] = DN * 0.00341802 + 149.0 - 273.15``.
    """
    dn_arr = np.asarray(st_b10_dn)
    qa_arr = np.asarray(qa_pixel)
    if dn_arr.shape != qa_arr.shape:
        raise ValueError(
            f"st_b10_dn shape {dn_arr.shape} does not match qa_pixel shape {qa_arr.shape}"
        )

    qa_invalid = build_qa_pixel_invalid_mask(qa_arr)
    dn_float = dn_arr.astype(np.float64)
    invalid_mask = qa_invalid | (dn_float == 0.0) | (~np.isfinite(dn_float))

    celsius = dn_float * LANDSAT9_ST_SCALE + LANDSAT9_ST_OFFSET_K - KELVIN_TO_CELSIUS
    celsius[invalid_mask] = np.nan
    return celsius


def _weighted_median(values: np.ndarray, weights: np.ndarray) -> float:
    """Compute exact area-weighted median of 1-D finite values with positive weights."""
    order = np.argsort(values)
    sorted_vals = values[order]
    sorted_weights = weights[order]
    cum_weights = np.cumsum(sorted_weights)
    cutoff = 0.5 * float(cum_weights[-1])
    idx = int(np.searchsorted(cum_weights, cutoff))
    idx = min(idx, len(sorted_vals) - 1)
    return float(sorted_vals[idx])


def _slugify_station(name: str) -> str:
    """Convert a Romanian station name into an ASCII uppercase slug for group IDs."""
    replacements = str.maketrans(
        {
            "ă": "a",
            "â": "a",
            "î": "i",
            "ș": "s",
            "ş": "s",
            "ț": "t",
            "ţ": "t",
            "Ă": "A",
            "Â": "A",
            "Î": "I",
            "Ș": "S",
            "Ş": "S",
            "Ț": "T",
            "Ţ": "T",
        }
    )
    cleaned = name.translate(replacements).upper()
    slug = "".join(ch if ch.isalnum() else "_" for ch in cleaned)
    return "_".join(part for part in slug.split("_") if part) or "SEG"


def compute_shared_pixel_groups(
    segment_native_cells: dict[str, set[tuple[int, int]]],
    corridor_id: str,
    segment_blocks: dict[str, str] | None = None,
) -> dict[str, str]:
    """Group adjacent segments whose valid 100 m native thermal pixel footprints overlap.

    When ``segment_blocks`` (e.g., ``from_station``) is supplied, grouping is scoped within
    each inter-station block so transitive overlap along a 166 km contiguous centerline never
    collapses distant stations into one giant group, while preserving exact native 100 m
    pixel disclosure across adjacent segments (matching ``M300_PIXGRP_BRAZI_01`` format).
    """
    seg_ids = list(segment_native_cells.keys())
    parent: dict[str, str] = {seg_id: seg_id for seg_id in seg_ids}

    def find(node: str) -> str:
        while parent[node] != node:
            parent[node] = parent[parent[node]]
            node = parent[node]
        return node

    def union(a: str, b: str) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    cell_owner: dict[tuple[str, tuple[int, int]], str] = {}
    for seg_id in seg_ids:
        block_key = segment_blocks.get(seg_id, "") if segment_blocks else ""
        for cell in segment_native_cells[seg_id]:
            scoped_cell = (block_key, cell)
            if scoped_cell in cell_owner:
                union(cell_owner[scoped_cell], seg_id)
            else:
                cell_owner[scoped_cell] = seg_id

    root_to_label: dict[str, str] = {}
    block_counters: dict[str, int] = {}
    result: dict[str, str] = {}
    for seg_id in seg_ids:
        root = find(seg_id)
        if root not in root_to_label:
            block_raw = segment_blocks.get(seg_id) if segment_blocks else None
            if block_raw:
                block_slug = _slugify_station(block_raw)
                block_counters[block_slug] = block_counters.get(block_slug, 0) + 1
                root_to_label[root] = (
                    f"{corridor_id}_PIXGRP_{block_slug}_{block_counters[block_slug]:02d}"
                )
            else:
                block_counters[""] = block_counters.get("", 0) + 1
                root_to_label[root] = f"{corridor_id}_PIXGRP_{block_counters['']:03d}"
        result[seg_id] = root_to_label[root]
    return result


def _read_aligned_qa_window(
    qa_src: rasterio.DatasetReader,
    dst_shape: tuple[int, int],
    dst_transform: Affine,
    dst_crs: rasterio.CRS,
) -> np.ndarray:
    """Read QA_PIXEL aligned to the ST_B10 window using nearest-neighbor resampling."""
    if qa_src.crs == dst_crs and qa_src.transform == dst_transform and (
        qa_src.height,
        qa_src.width,
    ) == dst_shape:
        return qa_src.read(1)

    dst_qa = np.zeros(dst_shape, dtype=qa_src.dtypes[0])
    reproject(
        source=rasterio.band(qa_src, 1),
        destination=dst_qa,
        src_transform=qa_src.transform,
        src_crs=qa_src.crs,
        dst_transform=dst_transform,
        dst_crs=dst_crs,
        resampling=Resampling.nearest,
    )
    return dst_qa


def _estimate_rail_physics_or_placeholder(
    air_temp_c: float,
    solar_rad_wm2: float,
    wind_speed_ms: float,
    t_neutral_assumed_c: float,
) -> tuple[float, float, float]:
    """Call Gate 2 rail_physics model if implemented; fallback cleanly during Gate 1."""
    try:
        est = estimate_rail_temp_and_stress(
            air_temp_c=air_temp_c,
            solar_rad_wm2=solar_rad_wm2,
            wind_speed_ms=wind_speed_ms,
            t_neutral_c=t_neutral_assumed_c,
        )
        return (
            round(est.t_rail_est_sun_c, 2),
            round(est.t_rail_est_shade_c, 2),
            round(est.ideal_thermal_stress_mpa, 2),
        )
    except NotImplementedError:
        return (round(air_temp_c, 2), round(air_temp_c, 2), 0.0)


def aggregate_segment_thermal_observations(
    st_b10_path: Path,
    qa_pixel_path: Path,
    segments_parquet_path: Path,
    *,
    scene_id: str,
    pass_type: Literal["DAY", "NIGHT"] = "DAY",
    acq_time_utc: datetime | None = None,
    buffer_radius_m: float = 100.0,
    corridor_baseline_c: float | None = None,
    meteo_source: str = "PENDING_METEO_P2_GATE2",
    meteo_issue_time_utc: datetime | None = None,
    air_temp_c: float = 25.0,
    solar_rad_wm2: float = 0.0,
    wind_speed_ms: float = 2.0,
    t_neutral_assumed_c: float = 25.0,
    segment_meteo: dict[str, tuple[float, float, float]] | None = None,
) -> list[SegmentThermalObservation]:
    """Aggregate masked Landsat 9 ST_B10 onto ~1 km M300 corridor segments in EPSG:3844.

    Enforces all Guardrail 1 rules:
    - Reports native_resolution_m == 100 (NEVER 30 m).
    - Aligns QA_PIXEL strictly via nearest-neighbor resampling and masks bits 1,2,3,4,5,7.
    - Performs area-weighted median aggregation in EPSG:3844 over a ``buffer_radius_m``
      corridor buffer (default 100 m; supports 250 m for sensitivity analysis).
    - Enforces valid_coverage_pct < 50.0 -> lst_median_c = None & lst_anomaly_c = None.
    - Rejects invalid pass types and computes anomalies strictly within one pass (no DAY/NIGHT mix).
    - Computes deterministic ``shared_pixel_group`` across segments sharing a 100 m native cell.
    """
    if pass_type not in VALID_PASS_TYPES:
        raise ValueError(
            f"Invalid pass_type={pass_type!r}; must be strictly 'DAY' or 'NIGHT' (no mixing)."
        )
    if buffer_radius_m <= 0.0:
        raise ValueError("buffer_radius_m must be strictly positive")

    acq_ts = acq_time_utc or datetime.now(UTC)
    meteo_ts = meteo_issue_time_utc or acq_ts

    gdf = gpd.read_parquet(segments_parquet_path)
    if gdf.empty:
        return []
    if gdf.crs is None:
        gdf = gdf.set_crs(TARGET_METRIC_CRS)
    elif gdf.crs.to_string() != TARGET_METRIC_CRS:
        gdf = gdf.to_crs(TARGET_METRIC_CRS)

    buffers_3844 = gdf.geometry.buffer(buffer_radius_m)
    minx, miny, maxx, maxy = buffers_3844.total_bounds

    with rasterio.open(st_b10_path) as st_src, rasterio.open(qa_pixel_path) as qa_src:
        if st_src.crs is None or qa_src.crs is None:
            raise ValueError("Both ST_B10 and QA_PIXEL rasters must define a valid CRS.")

        r_minx, r_miny, r_maxx, r_maxy = transform_bounds(
            TARGET_METRIC_CRS, st_src.crs, minx, miny, maxx, maxy
        )
        # Pad by 2 pixels to avoid boundary truncation
        pad_x = abs(st_src.transform.a) * 2.0
        pad_y = abs(st_src.transform.e) * 2.0
        full_window = window_from_bounds(
            r_minx - pad_x,
            r_miny - pad_y,
            r_maxx + pad_x,
            r_maxy + pad_y,
            transform=st_src.transform,
        )
        col_off = max(0, int(math.floor(full_window.col_off)))
        row_off = max(0, int(math.floor(full_window.row_off)))
        col_end = min(st_src.width, int(math.ceil(full_window.col_off + full_window.width)))
        row_end = min(st_src.height, int(math.ceil(full_window.row_off + full_window.height)))

        has_raster_overlap = col_end > col_off and row_end > row_off
        if has_raster_overlap:
            clipped_window = rasterio.windows.Window(
                col_off=col_off,
                row_off=row_off,
                width=col_end - col_off,
                height=row_end - row_off,
            )
            win_transform = st_src.window_transform(clipped_window)
            st_dn = st_src.read(1, window=clipped_window)
            qa_arr = _read_aligned_qa_window(
                qa_src=qa_src,
                dst_shape=st_dn.shape,
                dst_transform=win_transform,
                dst_crs=st_src.crs,
            )
            lst_celsius = scale_landsat9_st_b10_to_celsius(st_dn, qa_arr)
            n_rows, n_cols = lst_celsius.shape
            to_3844_tx = pyproj.Transformer.from_crs(
                st_src.crs, TARGET_METRIC_CRS, always_xy=True
            )
            from_3844_tx = pyproj.Transformer.from_crs(
                TARGET_METRIC_CRS, st_src.crs, always_xy=True
            )
            inv_win_transform = ~win_transform
            is_projected_metric = bool(st_src.crs.is_projected)
        else:
            lst_celsius = np.empty((0, 0), dtype=np.float64)
            n_rows, n_cols = 0, 0
            win_transform = st_src.transform
            inv_win_transform = ~win_transform
            to_3844_tx = None
            from_3844_tx = None
            is_projected_metric = False

        # First pass: compute per-segment coverage, area-weighted median, and native 100 m cells
        interim: list[dict[str, object]] = []
        segment_native_cells: dict[str, set[tuple[int, int]]] = {}
        corridor_id_first = str(gdf.iloc[0]["corridor_id"])

        for idx, row in gdf.iterrows():
            seg_id = str(row["segment_id"])
            buf_3844 = buffers_3844.loc[idx]
            buf_area = float(buf_3844.area)

            valid_vals: list[float] = []
            valid_weights: list[float] = []
            valid_area = 0.0
            valid_native_cells: set[tuple[int, int]] = set()

            if (
                has_raster_overlap
                and buf_area > 0.0
                and to_3844_tx is not None
                and from_3844_tx is not None
            ):
                buf_src = shapely_transform(
                    buf_3844,
                    lambda coords, tx=from_3844_tx: np.column_stack(
                        tx.transform(coords[:, 0], coords[:, 1])
                    ),
                )
                sr_minx, sr_miny, sr_maxx, sr_maxy = buf_src.bounds
                c0, r0 = inv_win_transform * (sr_minx, sr_maxy)
                c1, r1 = inv_win_transform * (sr_maxx, sr_miny)
                c_start = max(0, int(math.floor(min(c0, c1))) - 1)
                c_stop = min(n_cols, int(math.ceil(max(c0, c1))) + 1)
                r_start = max(0, int(math.floor(min(r0, r1))) - 1)
                r_stop = min(n_rows, int(math.ceil(max(r0, r1))) + 1)

                if r_stop > r_start and c_stop > c_start:
                    rr, cc = np.meshgrid(
                        np.arange(r_start, r_stop, dtype=np.int64),
                        np.arange(c_start, c_stop, dtype=np.int64),
                        indexing="ij",
                    )
                    r_flat = rr.ravel()
                    c_flat = cc.ravel()
                    x0 = win_transform.c + c_flat * win_transform.a + r_flat * win_transform.b
                    y0 = win_transform.f + c_flat * win_transform.d + r_flat * win_transform.e
                    x1 = (
                        win_transform.c
                        + (c_flat + 1) * win_transform.a
                        + (r_flat + 1) * win_transform.b
                    )
                    y1 = (
                        win_transform.f
                        + (c_flat + 1) * win_transform.d
                        + (r_flat + 1) * win_transform.e
                    )
                    pix_src = shapely.box(
                        np.minimum(x0, x1),
                        np.minimum(y0, y1),
                        np.maximum(x0, x1),
                        np.maximum(y0, y1),
                    )
                    hit_mask = shapely.intersects(pix_src, buf_src)
                    if np.any(hit_mask):
                        hit_r = r_flat[hit_mask]
                        hit_c = c_flat[hit_mask]
                        hit_x0 = x0[hit_mask]
                        hit_y0 = y0[hit_mask]
                        hit_x1 = x1[hit_mask]
                        hit_y1 = y1[hit_mask]
                        hit_boxes_3844 = shapely_transform(
                            pix_src[hit_mask],
                            lambda coords, tx=to_3844_tx: np.column_stack(
                                tx.transform(coords[:, 0], coords[:, 1])
                            ),
                        )
                        inter_areas = shapely.area(shapely.intersection(hit_boxes_3844, buf_3844))
                        vals_hit = lst_celsius[hit_r, hit_c]

                        if is_projected_metric:
                            cxs = 0.5 * (hit_x0 + hit_x1)
                            cys = 0.5 * (hit_y0 + hit_y1)
                        else:
                            cents = shapely.centroid(hit_boxes_3844)
                            cxs = shapely.get_x(cents)
                            cys = shapely.get_y(cents)

                        nxs = np.floor(cxs / LANDSAT9_NATIVE_RESOLUTION_M).astype(np.int64)
                        nys = np.floor(cys / LANDSAT9_NATIVE_RESOLUTION_M).astype(np.int64)

                        for area_w, val, nx, ny in zip(
                            inter_areas, vals_hit, nxs, nys, strict=True
                        ):
                            w = float(area_w)
                            if w <= 0.0:
                                continue
                            native_cell = (int(nx), int(ny))
                            v_f = float(val)
                            if math.isfinite(v_f):
                                valid_area += w
                                valid_vals.append(v_f)
                                valid_weights.append(w)
                                valid_native_cells.add(native_cell)

            valid_cov_pct = (
                round(min(100.0, max(0.0, 100.0 * valid_area / buf_area)), 2)
                if buf_area > 0.0
                else 0.0
            )
            if valid_cov_pct >= MIN_VALID_COVERAGE_PCT and valid_vals:
                lst_med: float | None = round(
                    _weighted_median(
                        np.asarray(valid_vals, dtype=np.float64),
                        np.asarray(valid_weights, dtype=np.float64),
                    ),
                    3,
                )
            else:
                lst_med = None

            segment_native_cells[seg_id] = valid_native_cells
            interim.append(
                {
                    "row": row,
                    "valid_coverage_pct": valid_cov_pct,
                    "lst_median_c": lst_med,
                    "native_pixel_count": len(valid_native_cells),
                }
            )

    # Compute single-pass corridor baseline (never mixes DAY and NIGHT passes)
    valid_medians = [
        float(item["lst_median_c"])
        for item in interim
        if item["lst_median_c"] is not None
    ]
    if corridor_baseline_c is not None:
        baseline_c: float | None = corridor_baseline_c
    elif valid_medians:
        baseline_c = float(np.median(np.asarray(valid_medians, dtype=np.float64)))
    else:
        baseline_c = None

    segment_blocks = {
        str(item["row"]["segment_id"]): str(item["row"]["from_station"])
        for item in interim
        if "from_station" in item["row"] and pd.notna(item["row"]["from_station"])
    }
    shared_groups = compute_shared_pixel_groups(
        segment_native_cells,
        corridor_id=corridor_id_first,
        segment_blocks=segment_blocks or None,
    )
    default_physics = _estimate_rail_physics_or_placeholder(
        air_temp_c=air_temp_c,
        solar_rad_wm2=solar_rad_wm2,
        wind_speed_ms=wind_speed_ms,
        t_neutral_assumed_c=t_neutral_assumed_c,
    )
    physics_cache: dict[tuple[float, float, float], tuple[float, float, float]] = {
        (air_temp_c, solar_rad_wm2, wind_speed_ms): default_physics
    }

    observations: list[SegmentThermalObservation] = []
    for item in interim:
        row = item["row"]
        seg_id = str(row["segment_id"])
        valid_cov_pct = float(item["valid_coverage_pct"])
        lst_med = item["lst_median_c"]
        if lst_med is not None and baseline_c is not None:
            lst_anom: float | None = round(float(lst_med) - baseline_c, 3)
        else:
            lst_anom = None

        official_km_raw = row.get("official_cfr_km")
        official_km = None if pd.isna(official_km_raw) else str(official_km_raw)

        seg_air, seg_rad, seg_wind = (
            segment_meteo[seg_id]
            if segment_meteo is not None and seg_id in segment_meteo
            else (air_temp_c, solar_rad_wm2, wind_speed_ms)
        )
        meteo_key = (seg_air, seg_rad, seg_wind)
        if meteo_key not in physics_cache:
            physics_cache[meteo_key] = _estimate_rail_physics_or_placeholder(
                air_temp_c=seg_air,
                solar_rad_wm2=seg_rad,
                wind_speed_ms=seg_wind,
                t_neutral_assumed_c=t_neutral_assumed_c,
            )
        t_sun, t_shade, stress_mpa = physics_cache[meteo_key]

        obs = SegmentThermalObservation(
            segment_id=seg_id,
            corridor_id=str(row["corridor_id"]),
            geom_dist_start_m=float(row["geom_dist_start_m"]),
            geom_dist_end_m=float(row["geom_dist_end_m"]),
            official_cfr_km=official_km,
            scene_id=scene_id,
            source_sensor="LANDSAT9_TIRS2",
            native_resolution_m=LANDSAT9_NATIVE_RESOLUTION_M,
            pass_type=pass_type,
            acq_time_utc=acq_ts,
            valid_coverage_pct=valid_cov_pct,
            lst_median_c=float(lst_med) if lst_med is not None else None,
            lst_anomaly_c=lst_anom,
            native_pixel_count=int(item["native_pixel_count"]),
            shared_pixel_group=shared_groups[seg_id],
            meteo_source=meteo_source,
            meteo_issue_time_utc=meteo_ts,
            air_temp_c=seg_air,
            solar_rad_wm2=seg_rad,
            wind_speed_ms=seg_wind,
            t_rail_est_sun_c=t_sun,
            t_rail_est_shade_c=t_shade,
            t_neutral_assumed_c=t_neutral_assumed_c,
            ideal_thermal_stress_mpa=stress_mpa,
            provenance_obs="OBSERVED",
            provenance_model="MODELED",
        )
        observations.append(obs)

    return observations


def write_thermal_observations_parquet(
    observations: list[SegmentThermalObservation],
    output_path: Path,
) -> Path:
    """Write validated SegmentThermalObservation records to a Parquet artifact."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    records = [obs.model_dump(mode="python") for obs in observations]
    df = pd.DataFrame(records)
    df.to_parquet(output_path, index=False)
    return output_path


def fetch_landsat9_corridor_scene(
    scene_id: str,
    segments_parquet_path: Path,
    output_root_dir: Path,
    *,
    pad_m: float = 2000.0,
    timeout_sec: float = 60.0,
) -> tuple[Path, Path, dict[str, object]]:
    """Fetch official USGS Landsat 9 C2 L2SP ST_B10 & QA_PIXEL corridor COGs via STAC.

    Writes native-grid, unresampled GeoTIFF clips (``EPSG:32635``) and scene metadata JSON
    into ``output_root_dir / scene_id`` (must live inside gitignored ``data/raw/``).
    """
    scene_dir = output_root_dir / scene_id
    st_path = scene_dir / f"{scene_id}_ST_B10.TIF"
    qa_path = scene_dir / f"{scene_id}_QA_PIXEL.TIF"
    meta_path = scene_dir / f"{scene_id}_metadata.json"

    if st_path.exists() and qa_path.exists() and meta_path.exists():
        metadata = json.loads(meta_path.read_text(encoding="utf-8"))
        return st_path, qa_path, metadata

    gdf = gpd.read_parquet(segments_parquet_path)
    if gdf.crs is None:
        gdf = gdf.set_crs(TARGET_METRIC_CRS)
    elif gdf.crs.to_string() != TARGET_METRIC_CRS:
        gdf = gdf.to_crs(TARGET_METRIC_CRS)
    minx, miny, maxx, maxy = gdf.geometry.buffer(pad_m).total_bounds

    with httpx.Client(timeout=timeout_sec) as client:
        item_resp = client.get(
            f"{PLANETARY_COMPUTER_STAC_URL}/collections/landsat-c2-l2/items/{scene_id}"
        )
        item_resp.raise_for_status()
        item = item_resp.json()

        tok_resp = client.get(PLANETARY_COMPUTER_SAS_TOKEN_URL)
        tok_resp.raise_for_status()
        sas_token = str(tok_resp.json()["token"])

    st_href = f"{item['assets']['lwir11']['href']}?{sas_token}"
    qa_href = f"{item['assets']['qa_pixel']['href']}?{sas_token}"
    props = item["properties"]

    scene_dir.mkdir(parents=True, exist_ok=True)
    env_opts = {
        "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
        "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".TIF,.tif",
        "GDAL_HTTP_TIMEOUT": str(int(timeout_sec)),
        "GDAL_HTTP_MAX_RETRY": "3",
    }

    with (
        rasterio.Env(**env_opts),
        rasterio.open(st_href) as st_src,
        rasterio.open(qa_href) as qa_src,
    ):
        rminx, rminy, rmaxx, rmaxy = transform_bounds(
            TARGET_METRIC_CRS, st_src.crs, minx, miny, maxx, maxy
        )
        raw_win = window_from_bounds(rminx, rminy, rmaxx, rmaxy, transform=st_src.transform)
        col_off = max(0, int(math.floor(raw_win.col_off)))
        row_off = max(0, int(math.floor(raw_win.row_off)))
        col_end = min(st_src.width, int(math.ceil(raw_win.col_off + raw_win.width)))
        row_end = min(st_src.height, int(math.ceil(raw_win.row_off + raw_win.height)))
        clipped_win = Window(
            col_off=col_off,
            row_off=row_off,
            width=col_end - col_off,
            height=row_end - row_off,
        )
        win_transform = st_src.window_transform(clipped_win)

        st_data = st_src.read(1, window=clipped_win)
        qa_data = qa_src.read(1, window=clipped_win)

        base_profile = {
            "driver": "GTiff",
            "height": st_data.shape[0],
            "width": st_data.shape[1],
            "count": 1,
            "crs": st_src.crs,
            "transform": win_transform,
            "compress": "deflate",
        }
        with rasterio.open(st_path, "w", dtype=st_data.dtype, **base_profile) as dst_st:
            dst_st.write(st_data, 1)
        with rasterio.open(qa_path, "w", dtype=qa_data.dtype, **base_profile) as dst_qa:
            dst_qa.write(qa_data, 1)

        metadata = {
            "scene_id": scene_id,
            "source_sensor": "LANDSAT9_TIRS2",
            "collection": "USGS Landsat 9 Collection 2 Level-2 (L2SP)",
            "stac_source": "Microsoft Planetary Computer STAC mirror (official USGS C2 L2SP COGs)",
            "license": "USGS Public Domain",
            "acq_time_utc": props["datetime"],
            "wrs_path": props.get("landsat:wrs_path"),
            "wrs_row": props.get("landsat:wrs_row"),
            "scene_cloud_cover_pct": props.get("eo:cloud_cover"),
            "native_resolution_m": LANDSAT9_NATIVE_RESOLUTION_M,
            "delivered_grid_m": LANDSAT9_DELIVERED_GRID_M,
            "crs": str(st_src.crs),
            "clipped_shape": [int(st_data.shape[0]), int(st_data.shape[1])],
        }
        meta_path.write_text(json.dumps(metadata, indent=2), encoding="utf-8")

    return st_path, qa_path, metadata


def fetch_open_meteo_era5_hourly(
    lat: float,
    lon: float,
    acq_time_utc: datetime,
    *,
    timeout_sec: float = 30.0,
) -> tuple[float, float, float, datetime, str]:
    """Fetch ERA5-Land hourly air temp (°C), shortwave radiation (W/m²), and wind (m/s)."""
    day_str = acq_time_utc.strftime("%Y-%m-%d")
    target_hour = acq_time_utc.replace(minute=0, second=0, microsecond=0)
    params = {
        "latitude": round(lat, 4),
        "longitude": round(lon, 4),
        "start_date": day_str,
        "end_date": day_str,
        "hourly": "temperature_2m,shortwave_radiation,wind_speed_10m",
        "wind_speed_unit": "ms",
        "timezone": "UTC",
    }
    resp = httpx.get(OPEN_METEO_ARCHIVE_URL, params=params, timeout=timeout_sec)
    resp.raise_for_status()
    hourly = resp.json()["hourly"]
    hour_iso = target_hour.strftime("%Y-%m-%dT%H:00")
    idx = hourly["time"].index(hour_iso)
    air_temp = float(hourly["temperature_2m"][idx])
    solar_rad = max(0.0, float(hourly["shortwave_radiation"][idx]))
    wind_ms = max(0.0, float(hourly["wind_speed_10m"][idx]))
    return (
        round(air_temp, 2),
        round(solar_rad, 1),
        round(wind_ms, 2),
        target_hour,
        "ERA5-Land / Open-Meteo Archive (CC BY 4.0)",
    )


def build_m300_thermal_parquet(
    segments_parquet_path: Path,
    raw_landsat_dir: Path,
    output_parquet_path: Path,
    *,
    scene_ids: tuple[str, ...] = DEFAULT_M300_L9_SCENES,
    buffer_radius_m: float = 100.0,
) -> list[SegmentThermalObservation]:
    """Download/load Landsat 9 scenes, aggregate onto M300 segments, and write Parquet."""
    gdf = gpd.read_parquet(segments_parquet_path)
    # Three elevation-aware ERA5-Land climate anchors along Corridor M300:
    # Mountain (Predeal ~1030 m), Foothills (Câmpina–Ploiești ~300 m), Plain (Brazi–Buftea ~110 m)
    zone_anchors: dict[str, tuple[float, float]] = {
        "mountain": (45.5051, 25.5749),
        "foothills": (45.0299, 25.8101),
        "plain": (44.7200, 26.0100),
    }
    mountain_stations = {"Brașov", "Timișu de Sus", "Predeal", "Azuga", "Bușteni", "Sinaia"}
    foothills_stations = {"Posada", "Breaza Nord", "Breaza", "Câmpina", "Florești Prahova", "Buda"}

    all_observations: list[SegmentThermalObservation] = []
    for scene_id in scene_ids:
        st_path, qa_path, meta = fetch_landsat9_corridor_scene(
            scene_id=scene_id,
            segments_parquet_path=segments_parquet_path,
            output_root_dir=raw_landsat_dir,
        )
        acq_ts = datetime.fromisoformat(str(meta["acq_time_utc"]).replace("Z", "+00:00"))
        zone_meteo: dict[str, tuple[float, float, float]] = {}
        meteo_ts = acq_ts
        meteo_src = "PENDING_METEO_P2_GATE2"
        for zone_name, (z_lat, z_lon) in zone_anchors.items():
            try:
                air_c, rad_wm2, wind_ms, z_ts, z_src = fetch_open_meteo_era5_hourly(
                    z_lat, z_lon, acq_ts
                )
                zone_meteo[zone_name] = (air_c, rad_wm2, wind_ms)
                meteo_ts = z_ts
                meteo_src = z_src
            except Exception:  # noqa: BLE001
                continue

        plain_default = zone_meteo.get("plain", (25.0, 0.0, 2.0))
        seg_meteo: dict[str, tuple[float, float, float]] = {}
        for _, row in gdf.iterrows():
            from_st = str(row.get("from_station", ""))
            if from_st in mountain_stations and "mountain" in zone_meteo:
                seg_meteo[str(row["segment_id"])] = zone_meteo["mountain"]
            elif from_st in foothills_stations and "foothills" in zone_meteo:
                seg_meteo[str(row["segment_id"])] = zone_meteo["foothills"]
            else:
                seg_meteo[str(row["segment_id"])] = plain_default

        scene_obs = aggregate_segment_thermal_observations(
            st_b10_path=st_path,
            qa_pixel_path=qa_path,
            segments_parquet_path=segments_parquet_path,
            scene_id=scene_id,
            pass_type="DAY",
            acq_time_utc=acq_ts,
            buffer_radius_m=buffer_radius_m,
            meteo_source=meteo_src,
            meteo_issue_time_utc=meteo_ts,
            air_temp_c=plain_default[0],
            solar_rad_wm2=plain_default[1],
            wind_speed_ms=plain_default[2],
            segment_meteo=seg_meteo or None,
        )
        all_observations.extend(scene_obs)

    write_thermal_observations_parquet(all_observations, output_parquet_path)
    return all_observations


if __name__ == "__main__":
    out_parquet = Path("data/processed/thermal_obs_m300.parquet")
    obs = build_m300_thermal_parquet(
        segments_parquet_path=Path("data/processed/segments_m300.parquet"),
        raw_landsat_dir=Path("data/raw/landsat9"),
        output_parquet_path=out_parquet,
    )
    print(f"Generated {len(obs)} M300 thermal observations -> {out_parquet}")
