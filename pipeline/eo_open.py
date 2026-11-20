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

import math
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

import geopandas as gpd
import numpy as np
import pandas as pd
import pyproj
import rasterio
from rasterio.transform import Affine
from rasterio.warp import Resampling, reproject, transform_bounds
from rasterio.windows import from_bounds as window_from_bounds
from shapely import transform as shapely_transform
from shapely.geometry import box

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


def compute_shared_pixel_groups(
    segment_native_cells: dict[str, set[tuple[int, int]]],
    corridor_id: str,
) -> dict[str, str]:
    """Group segments whose 100 m native thermal pixel footprints overlap.

    Adjacent segments sharing at least one native 100 m thermal pixel receive the
    same deterministic ``shared_pixel_group`` identifier so the UI and Jury Scoreboard
    transparently disclose shared native pixels.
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

    cell_owner: dict[tuple[int, int], str] = {}
    for seg_id in seg_ids:
        for cell in segment_native_cells[seg_id]:
            if cell in cell_owner:
                union(cell_owner[cell], seg_id)
            else:
                cell_owner[cell] = seg_id

    root_to_label: dict[str, str] = {}
    result: dict[str, str] = {}
    group_counter = 1
    for seg_id in seg_ids:
        root = find(seg_id)
        if root not in root_to_label:
            root_to_label[root] = f"{corridor_id}_PIXGRP_{group_counter:03d}"
            group_counter += 1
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
            inv_win_transform = ~win_transform
            is_projected_metric = bool(st_src.crs.is_projected)
        else:
            lst_celsius = np.empty((0, 0), dtype=np.float64)
            n_rows, n_cols = 0, 0
            win_transform = st_src.transform
            inv_win_transform = ~win_transform
            to_3844_tx = None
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
            footprint_native_cells: set[tuple[int, int]] = set()

            if has_raster_overlap and buf_area > 0.0 and to_3844_tx is not None:
                s_minx, s_miny, s_maxx, s_maxy = buf_3844.bounds
                sr_minx, sr_miny, sr_maxx, sr_maxy = transform_bounds(
                    TARGET_METRIC_CRS, st_src.crs, s_minx, s_miny, s_maxx, s_maxy
                )
                c0, r0 = inv_win_transform * (sr_minx, sr_maxy)
                c1, r1 = inv_win_transform * (sr_maxx, sr_miny)
                c_start = max(0, int(math.floor(min(c0, c1))) - 1)
                c_stop = min(n_cols, int(math.ceil(max(c0, c1))) + 1)
                r_start = max(0, int(math.floor(min(r0, r1))) - 1)
                r_stop = min(n_rows, int(math.ceil(max(r0, r1))) + 1)

                for r_i in range(r_start, r_stop):
                    for c_i in range(c_start, c_stop):
                        x0, y0 = win_transform * (c_i, r_i)
                        x1, y1 = win_transform * (c_i + 1, r_i + 1)
                        pix_box_src = box(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))
                        pix_poly_3844 = shapely_transform(
                            pix_box_src,
                            lambda coords, tx=to_3844_tx: np.column_stack(
                                tx.transform(coords[:, 0], coords[:, 1])
                            ),
                        )
                        if not pix_poly_3844.intersects(buf_3844):
                            continue
                        inter_area = float(pix_poly_3844.intersection(buf_3844).area)
                        if inter_area <= 0.0:
                            continue

                        if is_projected_metric:
                            cx = 0.5 * (x0 + x1)
                            cy = 0.5 * (y0 + y1)
                        else:
                            cent = pix_poly_3844.centroid
                            cx, cy = cent.x, cent.y

                        native_cell = (
                            int(math.floor(cx / LANDSAT9_NATIVE_RESOLUTION_M)),
                            int(math.floor(cy / LANDSAT9_NATIVE_RESOLUTION_M)),
                        )
                        footprint_native_cells.add(native_cell)

                        val = float(lst_celsius[r_i, c_i])
                        if math.isfinite(val):
                            valid_area += inter_area
                            valid_vals.append(val)
                            valid_weights.append(inter_area)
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

            segment_native_cells[seg_id] = footprint_native_cells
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

    shared_groups = compute_shared_pixel_groups(
        segment_native_cells, corridor_id=corridor_id_first
    )
    t_sun, t_shade, stress_mpa = _estimate_rail_physics_or_placeholder(
        air_temp_c=air_temp_c,
        solar_rad_wm2=solar_rad_wm2,
        wind_speed_ms=wind_speed_ms,
        t_neutral_assumed_c=t_neutral_assumed_c,
    )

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
            air_temp_c=air_temp_c,
            solar_rad_wm2=solar_rad_wm2,
            wind_speed_ms=wind_speed_ms,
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
