"""Automated Daily EO Refresh — Full-Country Sentinel-3 SLSTR & 3-Corridor Landsat 9 (D-67/D-68).

Station Owner: P2 (P2_David)

Invoked via ``uv run python -m pipeline.daily_refresh`` (locally and daily at 06:00 UTC
by ``.github/workflows/daily-refresh.yml``). Writes strictly additive recent snapshot
artifacts without ever modifying any frozen July 2024 archive file:

Part A — Full-Country Daily Sentinel-3 SLSTR 1 km (``D-68``):
  - Queries zero-auth Microsoft Planetary Computer STAC (``sentinel-3-slstr-lst-l2-netcdf``)
    over Romania ``[20.2, 43.6, 29.75, 48.3]`` across the last 14 days for daytime descending
    passes (07:00–11:59 UTC) and selects the pass with the highest clear-sky land coverage
    inside Romania's official border.
  - Reuses audited ESA SLSTR bitmasking from ``pipeline/s3_backdrop.py``
    (``native_resolution_m == 1000``, DAY only, cloud-masked cells strictly ``NaN`` — zero
    interpolation over clouds) and Romania-clipped RGBA PNG + 3,318-segment macro rail
    enrichment from ``pipeline/national_assets.py`` using an adaptive color ramp recorded in
    ``lst_min_c`` / ``lst_max_c`` so winter passes render crisply.
  - Outputs:
      * ``data/processed/s3_romania_recent.png``
      * ``data/processed/s3_romania_recent_meta.json`` (``Sentinel3BackdropMeta``)
      * ``data/processed/romania_rail_network_recent.geojson`` (3,318 stretches / 12,126 km)

Part B — 3-Corridor Recent Landsat 9 C2 L2SP 100 m (``D-67``):
  - Queries zero-auth Planetary Computer STAC (``landsat-c2-l2``, ``platform == "landsat-9"``,
    ``eo:cloud_cover < 70``, DAY L2SP passes) for the newest clear scenes per corridor:
    M300 (``183/029`` + newer ``182/029`` if available), M800 (``182/029`` + ``181/029``),
    and M500 (``182/029`` + ``182/028``).
  - Reuses audited ``pipeline/eo_open.py`` (``QA_PIXEL`` bits 1,2,3,4,5,7 nearest-neighbor mask,
    ``DN == 0 -> NaN``, ``< 50.0%`` coverage -> ``lst_median_c = None`` GRAY,
    ``native_resolution_m == 100``), pairs with matching Open-Meteo hourly weather at each
    scene's UTC timestamp, runs ``pipeline/rail_physics.py``, validates every row against
    ``SegmentThermalObservation``, and writes:
      * ``data/processed/thermal_obs_recent.parquet``
      * ``data/processed/daily_refresh_meta.json``

Scientific & Legal Guardrails:
  - ZERO AIM Space data touched or committed (``aim_space_used = false``).
  - Raw downloaded ``.nc`` / ``.tif`` files live strictly inside gitignored ``data/raw/``.
  - Frozen July 2024 archive artifacts are NEVER modified.
"""

from __future__ import annotations

import argparse
import json
import math
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import geopandas as gpd
import httpx
import numpy as np
import pandas as pd
import pyproj
import shapely
from rasterio.crs import CRS
from rasterio.features import geometry_mask
from rasterio.transform import from_bounds
from rasterio.warp import Resampling, reproject
from scipy.spatial import cKDTree
from shapely.geometry import LineString, box, mapping, shape

from contracts.schemas import SegmentThermalObservation, Sentinel3BackdropMeta
from pipeline.corridors_d46 import CORRIDOR_SPECS, _fetch_l9_scene_resilient
from pipeline.eo_open import (
    LANDSAT9_NATIVE_RESOLUTION_M,
    PLANETARY_COMPUTER_STAC_URL,
    TARGET_METRIC_CRS,
    aggregate_segment_thermal_observations,
    fetch_open_meteo_era5_hourly,
    write_thermal_observations_parquet,
)
from pipeline.national_assets import (
    MIN_VALID_COVERAGE_PCT,
    S3_CELL_HALF_M,
    S3_CELL_SIZE_M,
    SAMPLE_STEP_M,
    VALID_PIXEL_ALPHA,
    WEB_MERCATOR_CRS,
    WGS84_CRS,
    _outward_bounds,
    encode_rgba_png,
)
from pipeline.s3_backdrop import (
    CONF_BIT_DUPLICATE,
    CONF_BIT_INLAND_WATER,
    CONF_BIT_LAND,
    GEODETIC_FILL_VALUE,
    LST_FILL_VALUE,
    PLANETARY_COMPUTER_S3_COLLECTION,
    ROMANIA_BBOX_WGS84,
    S3_NATIVE_RESOLUTION_M,
    _read_nc_var,
    fetch_s3_slstr_scene,
    request_with_retry,
    scale_s3_slstr_lst_to_celsius,
)

# Output paths (strictly additive — frozen July 2024 archive files are NEVER written)
PROCESSED_DIR = Path("data/processed")
ARCHIVE_RAIL_GEOJSON = PROCESSED_DIR / "romania_rail_network.geojson"
ROMANIA_BORDER_GEOJSON = PROCESSED_DIR / "romania_border.geojson"

RECENT_S3_PNG = PROCESSED_DIR / "s3_romania_recent.png"
RECENT_S3_META = PROCESSED_DIR / "s3_romania_recent_meta.json"
RECENT_RAIL_GEOJSON = PROCESSED_DIR / "romania_rail_network_recent.geojson"
RECENT_L9_PARQUET = PROCESSED_DIR / "thermal_obs_recent.parquet"
DAILY_REFRESH_META = PROCESSED_DIR / "daily_refresh_meta.json"

RAW_S3_DIR = Path("data/raw/sentinel3")
RAW_L9_DIR = Path("data/raw/landsat9")

OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast"

S3_DAYTIME_UTC_HOURS = range(7, 12)  # 07:00–11:59 UTC descending daytime passes over Romania
S3_DEFAULT_LOOKBACK_DAYS = 14
S3_MAX_CANDIDATES_TO_EVALUATE = 4
L9_DEFAULT_LOOKBACK_DAYS = 120
L9_MAX_CLOUD_COVER_PCT = 70.0
L9_PREFERRED_CLOUD_COVER_PCT = 45.0

# M300 elevation-aware climate anchors (matching pipeline/eo_open.py)
M300_CLIMATE_ANCHORS: tuple[tuple[str, float, float, frozenset[str]], ...] = (
    (
        "Predeal (Mountain)",
        45.5051,
        25.5749,
        frozenset({"Brașov", "Timișu de Sus", "Predeal", "Azuga", "Bușteni", "Sinaia"}),
    ),
    (
        "Câmpina–Ploiești (Foothills)",
        45.0299,
        25.8101,
        frozenset({"Posada", "Breaza Nord", "Breaza", "Câmpina", "Florești Prahova", "Buda"}),
    ),
    (
        "Brazi–Buftea (Plain)",
        44.7200,
        26.0100,
        frozenset(
            {
                "Ploiești Vest",
                "Brazi",
                "Crivina",
                "Periș",
                "Scroviștea",
                "Buftea",
                "Chitila",
                "București Nord",
            }
        ),
    ),
)

# Per-corridor WRS-2 Path/Row tiles covering the full corridor footprint
# For M300, 183/029 covers 100% of the corridor; 182/029 is an optional eastern plain overlap
# included when it provides a strictly newer clear pass than 183/029.
CORRIDOR_WRS_TILES: dict[str, tuple[tuple[str, str, bool], ...]] = {
    # (wrs_path, wrs_row, only_if_newer_than_primary)
    "M300": (("183", "029", False), ("182", "029", True)),
    "M800": (("182", "029", False), ("181", "029", False)),
    "M500": (("182", "029", False), ("182", "028", False)),
}


@dataclass(frozen=True, slots=True)
class S3Candidate:
    """Candidate daytime Sentinel-3 SLSTR pass returned by Planetary Computer STAC."""

    scene_id: str
    acq_time_utc: datetime
    stac_cloud_cover_pct: float
    bbox_overlap_frac: float
    orbit_state: str | None


@dataclass(frozen=True, slots=True)
class L9Candidate:
    """Candidate daytime Landsat 9 C2 L2SP scene returned by Planetary Computer STAC."""

    scene_id: str
    wrs_path: str
    wrs_row: str
    acq_time_utc: datetime
    cloud_cover_pct: float
    sun_elevation_deg: float
    tier: str


# ==============================================================================
# PART A — FULL-COUNTRY DAILY SENTINEL-3 SLSTR 1 KM (D-68)
# ==============================================================================


def _bbox_overlap_fraction(
    item_bbox: list[float] | tuple[float, ...],
    target_bbox: tuple[float, float, float, float],
) -> float:
    """Return fraction [0, 1] of target_bbox area covered by item_bbox."""
    if len(item_bbox) < 4:
        return 0.0
    ix0, iy0, ix1, iy1 = (
        float(item_bbox[0]),
        float(item_bbox[1]),
        float(item_bbox[2]),
        float(item_bbox[3]),
    )
    tx0, ty0, tx1, ty1 = target_bbox
    ox = max(0.0, min(ix1, tx1) - max(ix0, tx0))
    oy = max(0.0, min(iy1, ty1) - max(iy0, ty0))
    target_area = max(1e-9, (tx1 - tx0) * (ty1 - ty0))
    return float((ox * oy) / target_area)


def search_recent_s3_candidates(
    *,
    now_utc: datetime | None = None,
    lookback_days: int = S3_DEFAULT_LOOKBACK_DAYS,
    bbox_wgs84: tuple[float, float, float, float] = ROMANIA_BBOX_WGS84,
    timeout_sec: float = 45.0,
) -> list[S3Candidate]:
    """Search Planetary Computer STAC for recent daytime descending Sentinel-3 SLSTR passes."""
    now = (now_utc or datetime.now(UTC)).astimezone(UTC)
    start_dt = now - timedelta(days=lookback_days)
    datetime_range = (
        f"{start_dt.strftime('%Y-%m-%dT00:00:00Z')}/{now.strftime('%Y-%m-%dT23:59:59Z')}"
    )

    payload = {
        "collections": [PLANETARY_COMPUTER_S3_COLLECTION],
        "bbox": list(bbox_wgs84),
        "datetime": datetime_range,
        "limit": 100,
    }
    with httpx.Client(timeout=timeout_sec) as client:
        resp = request_with_retry(
            client, "POST", f"{PLANETARY_COMPUTER_STAC_URL}/search", json=payload
        )
        features = resp.json().get("features", [])

    candidates: list[S3Candidate] = []
    for feat in features:
        props = feat.get("properties") or {}
        dt_raw = props.get("datetime")
        if not dt_raw:
            continue
        acq_dt = datetime.fromisoformat(str(dt_raw).replace("Z", "+00:00")).astimezone(UTC)
        if acq_dt.hour not in S3_DAYTIME_UTC_HOURS:
            continue
        orbit_state = props.get("sat:orbit_state")
        if orbit_state is not None and str(orbit_state).lower() != "descending":
            continue
        overlap = _bbox_overlap_fraction(feat.get("bbox") or [], bbox_wgs84)
        if overlap < 0.70:
            # Skip grazing passes that miss >30% of Romania's footprint
            continue
        cc_raw = props.get("eo:cloud_cover")
        cc = float(cc_raw) if cc_raw is not None else 100.0
        candidates.append(
            S3Candidate(
                scene_id=str(feat["id"]),
                acq_time_utc=acq_dt,
                stac_cloud_cover_pct=round(cc, 2),
                bbox_overlap_frac=round(overlap, 4),
                orbit_state=str(orbit_state) if orbit_state is not None else None,
            )
        )

    # Rank by estimated clear-sky Romania coverage (full overlap + lowest swath cloud cover),
    # breaking ties by most recent acquisition.
    candidates.sort(
        key=lambda c: (
            c.bbox_overlap_frac * max(0.0, 1.0 - c.stac_cloud_cover_pct / 100.0),
            c.acq_time_utc.timestamp(),
        ),
        reverse=True,
    )
    return candidates


def _project_geom(geom: Any, transformer: pyproj.Transformer) -> Any:
    """Reproject a Shapely 2.x geometry without deprecated shapely.ops.transform."""
    return shapely.transform(
        geom,
        lambda coords: np.column_stack(transformer.transform(coords[:, 0], coords[:, 1])),
    )


def _load_romania_border_3844(border_geojson_path: Path = ROMANIA_BORDER_GEOJSON) -> Any | None:
    """Load Romania's official ADM0 border polygon(s) projected to EPSG:3844."""
    if not border_geojson_path.exists():
        return None
    border_gj = json.loads(border_geojson_path.read_text(encoding="utf-8"))
    to_3844 = pyproj.Transformer.from_crs(WGS84_CRS, TARGET_METRIC_CRS, always_xy=True)
    geoms = [
        _project_geom(shape(feat["geometry"]), to_3844)
        for feat in border_gj.get("features", [])
        if feat.get("geometry")
    ]
    if not geoms:
        return None
    if len(geoms) == 1:
        return geoms[0]
    return shapely.unary_union(geoms)


def build_s3_romania_grid_frame(
    scene_id: str,
    raw_s3_dir: Path = RAW_S3_DIR,
    *,
    bbox_wgs84: tuple[float, float, float, float] = ROMANIA_BBOX_WGS84,
) -> pd.DataFrame:
    """Build in-memory 1 km EPSG:3844 DataFrame for one daytime Sentinel-3 SLSTR pass.

    Reuses the exact audited ESA SLSTR bitmasking & deduplication logic from
    ``pipeline/s3_backdrop.py`` (``native_resolution_m == 1000``, DAY only, cloud-masked
    cells strictly ``NaN`` — zero interpolation over clouds).
    """
    lst_path, geo_path, flg_path, meta = fetch_s3_slstr_scene(
        scene_id=scene_id,
        output_root_dir=raw_s3_dir,
    )
    acq_raw = str(meta["acq_time_utc"]).replace("Z", "+00:00")
    acq_ts = datetime.fromisoformat(acq_raw).astimezone(UTC)

    lst_dn, lst_scale, lst_offset = _read_nc_var(lst_path, "LST")
    unc_dn, unc_scale, unc_offset = _read_nc_var(lst_path, "LST_uncertainty")
    exc_arr, _, _ = _read_nc_var(lst_path, "exception")
    lat_dn, lat_scale, lat_offset = _read_nc_var(geo_path, "latitude_in")
    lon_dn, lon_scale, lon_offset = _read_nc_var(geo_path, "longitude_in")
    conf_arr, _, _ = _read_nc_var(flg_path, "confidence_in")
    cloud_arr, _, _ = _read_nc_var(flg_path, "cloud_in")

    lst_c, is_cloud_land = scale_s3_slstr_lst_to_celsius(
        lst_dn=lst_dn,
        confidence_in=conf_arr,
        cloud_in=cloud_arr,
        exception_in=exc_arr,
        scale_factor=lst_scale,
        add_offset_k=lst_offset,
        pass_type="DAY",
    )
    unc_k = np.where(
        unc_dn != LST_FILL_VALUE,
        unc_dn.astype(np.float64) * unc_scale + unc_offset,
        np.nan,
    )

    valid_geo = (lat_dn != GEODETIC_FILL_VALUE) & (lon_dn != GEODETIC_FILL_VALUE)
    lat = np.where(valid_geo, lat_dn.astype(np.float64) * lat_scale + lat_offset, np.nan)
    lon = np.where(valid_geo, lon_dn.astype(np.float64) * lon_scale + lon_offset, np.nan)

    min_lon, min_lat, max_lon, max_lat = bbox_wgs84
    conf_u64 = conf_arr.astype(np.uint64)
    is_land = (conf_u64 & np.uint64(1 << CONF_BIT_LAND)) != 0
    is_not_dup = (conf_u64 & np.uint64(1 << CONF_BIT_DUPLICATE)) == 0
    is_not_water = (conf_u64 & np.uint64(1 << CONF_BIT_INLAND_WATER)) == 0
    in_bbox = (
        valid_geo
        & is_land
        & is_not_dup
        & is_not_water
        & (lon >= min_lon)
        & (lon <= max_lon)
        & (lat >= min_lat)
        & (lat <= max_lat)
    )

    to_3844 = pyproj.Transformer.from_crs(WGS84_CRS, TARGET_METRIC_CRS, always_xy=True)
    x_raw, y_raw = to_3844.transform(lon[in_bbox], lat[in_bbox])
    x_grid = (np.floor(x_raw / S3_NATIVE_RESOLUTION_M) * S3_NATIVE_RESOLUTION_M + 500.0).astype(
        np.int32
    )
    y_grid = (np.floor(y_raw / S3_NATIVE_RESOLUTION_M) * S3_NATIVE_RESOLUTION_M + 500.0).astype(
        np.int32
    )

    raw_df = pd.DataFrame(
        {
            "x_3844": x_grid,
            "y_3844": y_grid,
            "lst_c": lst_c[in_bbox],
            "lst_uncertainty_k": np.where(np.isfinite(lst_c[in_bbox]), unc_k[in_bbox], np.nan),
            "is_cloud_masked": is_cloud_land[in_bbox],
        }
    )

    grouped = raw_df.groupby(["y_3844", "x_3844"], sort=True, as_index=False).agg(
        lst_c=("lst_c", "median"),
        lst_uncertainty_k=("lst_uncertainty_k", "median"),
        any_cloud=("is_cloud_masked", "any"),
    )
    grouped["is_cloud_masked"] = grouped["lst_c"].isna() & grouped["any_cloud"]
    grouped = grouped.drop(columns=["any_cloud"])
    grouped = grouped[grouped["lst_c"].notna() | grouped["is_cloud_masked"]].reset_index(drop=True)

    return pd.DataFrame(
        {
            "x_3844": grouped["x_3844"].astype(np.int32),
            "y_3844": grouped["y_3844"].astype(np.int32),
            "lst_c": np.round(grouped["lst_c"], 2).astype(np.float32),
            "is_cloud_masked": grouped["is_cloud_masked"].astype(bool),
            "scene_id": scene_id,
            "source_sensor": "SENTINEL3_SLSTR",
            "native_resolution_m": np.int16(S3_NATIVE_RESOLUTION_M),
            "pass_type": "DAY",
            "acq_time_utc": pd.Timestamp(acq_ts),
            "provenance": "OBSERVED",
        }
    )


def _count_romania_clear_cells(
    frame: pd.DataFrame,
    romania_poly_3844: Any | None,
) -> tuple[int, int]:
    """Return ``(valid_cells_inside_romania, cloud_cells_inside_romania)``."""
    if frame.empty:
        return 0, 0
    if romania_poly_3844 is None:
        valid = int((~frame["is_cloud_masked"] & frame["lst_c"].notna()).sum())
        return valid, int(len(frame) - valid)

    xs = frame["x_3844"].to_numpy(dtype=np.float64)
    ys = frame["y_3844"].to_numpy(dtype=np.float64)
    pts = shapely.points(xs, ys)
    inside = shapely.contains(romania_poly_3844, pts)
    sub = frame.loc[inside]
    valid = int((~sub["is_cloud_masked"] & sub["lst_c"].notna()).sum())
    return valid, int(len(sub) - valid)


def select_clearest_s3_pass(
    candidates: list[S3Candidate],
    raw_s3_dir: Path = RAW_S3_DIR,
    *,
    max_evaluate: int = S3_MAX_CANDIDATES_TO_EVALUATE,
    border_geojson_path: Path = ROMANIA_BORDER_GEOJSON,
) -> tuple[S3Candidate, pd.DataFrame, list[dict[str, Any]]]:
    """Evaluate top STAC candidates over Romania and pick the highest clear-sky land pass."""
    if not candidates:
        raise RuntimeError("No recent daytime Sentinel-3 SLSTR passes found over Romania")

    romania_poly = _load_romania_border_3844(border_geojson_path)
    evaluated: list[dict[str, Any]] = []
    best_pair: tuple[S3Candidate, pd.DataFrame, int] | None = None

    for cand in candidates[:max_evaluate]:
        frame = build_s3_romania_grid_frame(cand.scene_id, raw_s3_dir=raw_s3_dir)
        valid_ro, cloud_ro = _count_romania_clear_cells(frame, romania_poly)
        total_ro = valid_ro + cloud_ro
        clear_pct = round(100.0 * valid_ro / total_ro, 2) if total_ro > 0 else 0.0
        evaluated.append(
            {
                "scene_id": cand.scene_id,
                "acq_time_utc": cand.acq_time_utc.isoformat().replace("+00:00", "Z"),
                "stac_cloud_cover_pct": cand.stac_cloud_cover_pct,
                "bbox_overlap_frac": cand.bbox_overlap_frac,
                "romania_valid_cells": valid_ro,
                "romania_cloud_masked_cells": cloud_ro,
                "romania_clear_sky_pct": clear_pct,
            }
        )
        if best_pair is None or (
            valid_ro,
            cand.acq_time_utc.timestamp(),
        ) > (
            best_pair[2],
            best_pair[0].acq_time_utc.timestamp(),
        ):
            best_pair = (cand, frame, valid_ro)

    if best_pair is None or best_pair[2] == 0:
        raise RuntimeError("All evaluated recent Sentinel-3 SLSTR passes had 0 valid Romania cells")

    return best_pair[0], best_pair[1], evaluated


# Absolute physical temperature-anchored LST palette (meteorological / EO standard, D-73).
# Every °C value maps to its true physical hue across all seasons so winter passes (-5..+13 °C)
# render in crisp frost-navy / ice-blue / cool-cyan (NEVER heatwave red below 35 °C), spring
# transitions through teal/emerald, and summer heatwaves (35..52 °C) glow yellow -> orange -> red.
PHYSICAL_LST_STOPS: tuple[tuple[float, tuple[int, int, int]], ...] = (
    (-15.0, (49, 46, 129)),    # #312E81 deep arctic freeze
    (-5.0, (30, 64, 175)),     # #1E40AF frost navy blue
    (0.0, (37, 99, 235)),      # #2563EB freezing blue
    (6.0, (2, 132, 199)),      # #0284C7 cold sky blue
    (12.0, (6, 182, 212)),     # #06B6D4 crisp cool cyan
    (18.0, (20, 184, 166)),    # #14B8A6 mild cool teal
    (24.0, (16, 185, 129)),    # #10B981 temperate spring emerald
    (30.0, (132, 204, 22)),    # #84CC16 warm late-spring lime
    (35.0, (250, 204, 21)),    # #FACC15 warm summer yellow
    (41.0, (249, 115, 22)),    # #F97316 hot summer orange
    (46.0, (220, 38, 38)),     # #DC2626 heatwave red (AGIFER 46 °C reference)
    (52.0, (127, 29, 29)),     # #7F1D1D extreme crimson
)


def _colorize_lst_adaptive_rgba(
    lst_grid: np.ndarray,
    *,
    ramp_min_c: float,
    ramp_max_c: float,
    alpha_valid: int = VALID_PIXEL_ALPHA,
) -> np.ndarray:
    """Map float32 Celsius grid to (H, W, 4) uint8 RGBA using physical temperature-anchored stops.

    ``ramp_min_c`` / ``ramp_max_c`` define the active display window (recorded in metadata so the
    UI legend zooms dynamically to the scene's actual temperature span), while colors remain
    physically anchored to ``PHYSICAL_LST_STOPS`` so winter temperatures never appear red.
    Cloud-masked and out-of-border ``NaN`` cells stay strictly transparent (``alpha = 0``).
    """
    del ramp_min_c, ramp_max_c  # window bounds are recorded in meta for UI legend slicing
    height, width = lst_grid.shape
    rgba = np.zeros((height, width, 4), dtype=np.uint8)
    valid_mask = np.isfinite(lst_grid)
    if not np.any(valid_mask):
        return rgba

    stop_t = np.array([s[0] for s in PHYSICAL_LST_STOPS], dtype=np.float64)
    stop_r = np.array([s[1][0] for s in PHYSICAL_LST_STOPS], dtype=np.float64)
    stop_g = np.array([s[1][1] for s in PHYSICAL_LST_STOPS], dtype=np.float64)
    stop_b = np.array([s[1][2] for s in PHYSICAL_LST_STOPS], dtype=np.float64)

    vals = lst_grid[valid_mask].astype(np.float64)
    rgba[valid_mask, 0] = np.clip(np.interp(vals, stop_t, stop_r), 0, 255).astype(np.uint8)
    rgba[valid_mask, 1] = np.clip(np.interp(vals, stop_t, stop_g), 0, 255).astype(np.uint8)
    rgba[valid_mask, 2] = np.clip(np.interp(vals, stop_t, stop_b), 0, 255).astype(np.uint8)
    rgba[valid_mask, 3] = np.uint8(alpha_valid)
    return rgba


def render_recent_s3_png_and_meta(
    frame: pd.DataFrame,
    output_png_path: Path = RECENT_S3_PNG,
    output_meta_path: Path = RECENT_S3_META,
    border_geojson_path: Path = ROMANIA_BORDER_GEOJSON,
    *,
    png_width: int = 960,
    image_url: str = "/api/internal/backdrop/s3.png?snapshot=recent",
) -> Sentinel3BackdropMeta:
    """Render cloud-transparent Romania-clipped RGBA PNG + validated ``Sentinel3BackdropMeta``.

    Uses an adaptive 2nd–98th percentile display ramp (snapped cleanly to 0.5 °C, minimum
    4.0 °C span) recorded in ``lst_min_c`` / ``lst_max_c`` so winter passes (e.g. -5 to +15 °C)
    render with full contrast while keeping clouds strictly transparent (``alpha = 0``).
    """
    for col in ("scene_id", "pass_type", "acq_time_utc", "native_resolution_m"):
        if frame[col].nunique() != 1:
            raise ValueError(f"Recent S3 frame must hold a single {col}; refusing to mix scenes")

    valid_bbox = frame[~frame["is_cloud_masked"] & frame["lst_c"].notna()]
    if valid_bbox.empty:
        raise ValueError("Recent S3 frame contains zero valid LST cells")

    x_min = float(frame["x_3844"].min())
    x_max = float(frame["x_3844"].max())
    y_min = float(frame["y_3844"].min())
    y_max = float(frame["y_3844"].max())

    src_width = int(round((x_max - x_min) / S3_CELL_SIZE_M)) + 1
    src_height = int(round((y_max - y_min) / S3_CELL_SIZE_M)) + 1

    all_xy = frame[["x_3844", "y_3844"]].to_numpy(dtype=np.float64)
    all_lst = np.where(
        frame["is_cloud_masked"].to_numpy(dtype=bool) | frame["lst_c"].isna().to_numpy(dtype=bool),
        np.nan,
        frame["lst_c"].to_numpy(dtype=np.float32),
    ).astype(np.float32)
    s3_tree = cKDTree(all_xy)

    gx = x_min + np.arange(src_width, dtype=np.float64) * S3_CELL_SIZE_M
    gy = y_max - np.arange(src_height, dtype=np.float64) * S3_CELL_SIZE_M
    grid_x, grid_y = np.meshgrid(gx, gy)
    dists, idxs = s3_tree.query(
        np.column_stack([grid_x.ravel(), grid_y.ravel()]),
        distance_upper_bound=1150.0,
    )
    in_swath = np.isfinite(dists) & (idxs < len(all_lst))
    src_flat = np.full(grid_x.size, np.nan, dtype=np.float32)
    src_flat[in_swath] = all_lst[idxs[in_swath]]
    src_grid = src_flat.reshape((src_height, src_width))

    src_transform = from_bounds(
        x_min - S3_CELL_HALF_M,
        y_min - S3_CELL_HALF_M,
        x_max + S3_CELL_HALF_M,
        y_max + S3_CELL_HALF_M,
        src_width,
        src_height,
    )

    extent_3844 = box(
        x_min - S3_CELL_HALF_M,
        y_min - S3_CELL_HALF_M,
        x_max + S3_CELL_HALF_M,
        y_max + S3_CELL_HALF_M,
    )
    wgs_series = (
        gpd.GeoSeries([extent_3844], crs=TARGET_METRIC_CRS).segmentize(1000.0).to_crs(WGS84_CRS)
    )
    west, south, east, north = _outward_bounds(tuple(float(v) for v in wgs_series.total_bounds))

    to_merc = pyproj.Transformer.from_crs(WGS84_CRS, WEB_MERCATOR_CRS, always_xy=True)
    wm_west, wm_south = to_merc.transform(west, south)
    wm_east, wm_north = to_merc.transform(east, north)

    aspect = (wm_north - wm_south) / (wm_east - wm_west)
    png_height = max(1, int(round(png_width * aspect)))
    dst_grid = np.full((png_height, png_width), np.nan, dtype=np.float32)
    dst_transform = from_bounds(wm_west, wm_south, wm_east, wm_north, png_width, png_height)

    reproject(
        source=src_grid,
        destination=dst_grid,
        src_transform=src_transform,
        src_crs=CRS.from_string(TARGET_METRIC_CRS),
        dst_transform=dst_transform,
        dst_crs=CRS.from_string(WEB_MERCATOR_CRS),
        src_nodata=np.nan,
        dst_nodata=np.nan,
        resampling=Resampling.nearest,
    )

    if border_geojson_path.exists():
        border_gj = json.loads(border_geojson_path.read_text(encoding="utf-8"))
        merc_geoms = [
            mapping(_project_geom(shape(f["geometry"]), to_merc))
            for f in border_gj.get("features", [])
        ]
        if merc_geoms:
            outside_ro = geometry_mask(
                merc_geoms,
                out_shape=(png_height, png_width),
                transform=dst_transform,
                invert=False,
                all_touched=True,
            )
            dst_grid[outside_ro] = np.nan

    # Adaptive color ramp computed strictly from valid Romania-clipped pixels so winter passes
    # render crisply and P4's legend matches the PNG ramp 1:1.
    valid_ro_px = dst_grid[np.isfinite(dst_grid)].astype(np.float64)
    if valid_ro_px.size == 0:
        raise ValueError("Romania-clipped recent S3 raster contains zero valid clear-sky pixels")

    p02, p98 = np.percentile(valid_ro_px, [2.0, 98.0])
    ramp_min_c = round(math.floor(float(p02) * 2.0) / 2.0, 2)
    ramp_max_c = round(math.ceil(float(p98) * 2.0) / 2.0, 2)
    if ramp_max_c - ramp_min_c < 4.0:
        mid = 0.5 * (ramp_min_c + ramp_max_c)
        ramp_min_c = round(mid - 2.0, 2)
        ramp_max_c = round(mid + 2.0, 2)

    rgba = _colorize_lst_adaptive_rgba(
        dst_grid,
        ramp_min_c=ramp_min_c,
        ramp_max_c=ramp_max_c,
    )
    png_bytes = encode_rgba_png(rgba)

    romania_poly = _load_romania_border_3844(border_geojson_path)
    valid_ro_cells, cloud_ro_cells = _count_romania_clear_cells(frame, romania_poly)

    first = frame.iloc[0]
    meta = Sentinel3BackdropMeta(
        scene_id=str(first["scene_id"]),
        native_resolution_m=int(first["native_resolution_m"]),
        pass_type=str(first["pass_type"]),  # type: ignore[arg-type]
        acq_time_utc=first["acq_time_utc"].to_pydatetime(),
        bounds_wgs84=(west, south, east, north),
        lst_min_c=ramp_min_c,
        lst_max_c=ramp_max_c,
        valid_cells=valid_ro_cells,
        cloud_masked_cells=cloud_ro_cells,
        image_url=image_url,
    )

    output_png_path.parent.mkdir(parents=True, exist_ok=True)
    output_png_path.write_bytes(png_bytes)
    output_meta_path.write_text(meta.model_dump_json(indent=2) + "\n", encoding="utf-8")
    return meta


def enrich_recent_romania_rail_geojson(
    frame: pd.DataFrame,
    *,
    template_geojson_path: Path = ARCHIVE_RAIL_GEOJSON,
    output_geojson_path: Path = RECENT_RAIL_GEOJSON,
    ramp_min_c: float | None = None,
    ramp_max_c: float | None = None,
) -> dict[str, Any]:
    """Enrich all 3,318 national macro rail segments with fresh 1 km Sentinel-3 LST (D-68).

    Reads the frozen ``romania_rail_network.geojson`` strictly read-only to preserve the exact
    3,318 ``RO_RAIL_XXXX`` geometries, hubs, and ``12,125.6 km`` network without ever hitting
    Overpass API in daily GitHub Actions. Strictly enforces Guardrail 1:
      - ``native_resolution_m == 1000``, ``provenance == "OBSERVED"``.
      - Any stretch with ``valid_coverage_pct < 50.0`` sets ``s3_lst_c = None``,
        ``s3_lst_anomaly_c = None``, ``is_cloud_masked = True``,
        ``thermal_status = "INSUFFICIENT"`` (renders GRAY dashed).
    """
    template = json.loads(template_geojson_path.read_text(encoding="utf-8"))

    first = frame.iloc[0]
    s3_scene_id = str(first["scene_id"])
    s3_pass_type = str(first["pass_type"])
    s3_native_res_m = int(first["native_resolution_m"])
    s3_acq_iso = first["acq_time_utc"].to_pydatetime().isoformat().replace("+00:00", "Z")

    s3_xy = frame[["x_3844", "y_3844"]].to_numpy(dtype=np.float64)
    s3_lst_arr = np.where(
        frame["is_cloud_masked"].to_numpy(dtype=bool) | frame["lst_c"].isna().to_numpy(dtype=bool),
        np.nan,
        frame["lst_c"].to_numpy(dtype=np.float32),
    ).astype(np.float32)
    s3_tree = cKDTree(s3_xy)

    to_3844 = pyproj.Transformer.from_crs(WGS84_CRS, TARGET_METRIC_CRS, always_xy=True).transform

    out_features: list[dict[str, Any]] = []
    valid_lsts: list[float] = []

    for feat in template.get("features", []):
        geom = feat.get("geometry") or {}
        coords = geom.get("coordinates") or []
        props_in = feat.get("properties") or {}
        if geom.get("type") != "LineString" or len(coords) < 2:
            continue

        xs, ys = zip(*coords, strict=True)
        mx, my = to_3844(xs, ys)
        line_3844 = LineString(zip(mx, my, strict=True))
        seg_len_m = float(line_3844.length)

        n_samples = max(3, int(math.ceil(seg_len_m / SAMPLE_STEP_M)) + 1)
        sample_dists = np.linspace(0.0, seg_len_m, n_samples)
        sample_pts = np.array(
            [(p.x, p.y) for p in (line_3844.interpolate(float(d)) for d in sample_dists)],
            dtype=np.float64,
        )
        q_dists, q_idxs = s3_tree.query(sample_pts, distance_upper_bound=1250.0)
        in_bounds = np.isfinite(q_dists) & (q_idxs < len(s3_lst_arr))
        sampled_vals = np.full(n_samples, np.nan, dtype=np.float32)
        sampled_vals[in_bounds] = s3_lst_arr[q_idxs[in_bounds]]
        finite_vals = sampled_vals[np.isfinite(sampled_vals)]
        valid_cov_pct = round(100.0 * len(finite_vals) / n_samples, 1)

        if valid_cov_pct < MIN_VALID_COVERAGE_PCT or len(finite_vals) == 0:
            s3_lst_c: float | None = None
            is_cloud_masked = True
            thermal_status = "INSUFFICIENT"
        else:
            s3_lst_c = round(float(np.median(finite_vals)), 2)
            is_cloud_masked = False
            thermal_status = "VALID"
            valid_lsts.append(s3_lst_c)

        seg_props: dict[str, Any] = {
            "macro_id": props_in["macro_id"],
            "usage": props_in["usage"],
            "electrified": bool(props_in.get("electrified", False)),
            "length_km": props_in["length_km"],
            "nearest_hub": props_in["nearest_hub"],
            "s3_lst_c": s3_lst_c,
            "valid_coverage_pct": valid_cov_pct,
            "is_cloud_masked": is_cloud_masked,
            "thermal_status": thermal_status,
            "native_resolution_m": s3_native_res_m,
            "source_sensor": "SENTINEL3_SLSTR",
            "acq_time_utc": s3_acq_iso,
            "provenance": "OBSERVED",
            "recent_snapshot": True,
        }
        if "ref" in props_in:
            seg_props["ref"] = props_in["ref"]
        if "deep_corridor_id" in props_in:
            seg_props["deep_corridor_id"] = props_in["deep_corridor_id"]

        out_features.append(
            {
                "type": "Feature",
                "properties": seg_props,
                "geometry": geom,
            }
        )

    if not valid_lsts:
        raise RuntimeError("No valid recent Sentinel-3 LST samples matched Romania rail network")

    national_median_lst_c = round(float(np.median(valid_lsts)), 2)
    for feat in out_features:
        lst = feat["properties"]["s3_lst_c"]
        feat["properties"]["s3_lst_anomaly_c"] = (
            round(float(lst) - national_median_lst_c, 2) if lst is not None else None
        )

    valid_count = sum(1 for f in out_features if f["properties"]["thermal_status"] == "VALID")
    cloud_count = len(out_features) - valid_count

    collection: dict[str, Any] = {
        "type": "FeatureCollection",
        "name": "romania_rail_network_recent_snapshot",
        "source": (
            "OpenStreetMap railway=rail usage=main|branch (!service), ~4 km macro segments "
            "enriched with latest daily Copernicus Sentinel-3 SLSTR 1 km native LST (D-68)"
        ),
        "license": "ODbL-1.0 / Copernicus Open",
        "provenance": "OBSERVED",
        "recent_snapshot": True,
        "approx_network_km": template.get("approx_network_km"),
        "s3_scene_id": s3_scene_id,
        "s3_pass_type": s3_pass_type,
        "s3_acq_time_utc": s3_acq_iso,
        "s3_native_resolution_m": s3_native_res_m,
        "national_rail_median_lst_c": national_median_lst_c,
        "lst_min_c": (
            ramp_min_c if ramp_min_c is not None else round(float(min(valid_lsts)), 2)
        ),
        "lst_max_c": (
            ramp_max_c if ramp_max_c is not None else round(float(max(valid_lsts)), 2)
        ),
        "rail_lst_min_c": round(float(min(valid_lsts)), 2),
        "rail_lst_max_c": round(float(max(valid_lsts)), 2),
        "valid_segments": valid_count,
        "cloud_masked_segments": cloud_count,
        "features": out_features,
    }

    output_geojson_path.parent.mkdir(parents=True, exist_ok=True)
    output_geojson_path.write_text(
        json.dumps(collection, separators=(",", ":"), ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return collection


# ==============================================================================
# PART B — 3-CORRIDOR RECENT LANDSAT 9 C2 L2SP 100 M (D-67)
# ==============================================================================


def search_recent_l9_tile(
    wrs_path: str,
    wrs_row: str,
    *,
    now_utc: datetime | None = None,
    lookback_days: int = L9_DEFAULT_LOOKBACK_DAYS,
    max_cloud_cover_pct: float = L9_MAX_CLOUD_COVER_PCT,
    preferred_cloud_cover_pct: float = L9_PREFERRED_CLOUD_COVER_PCT,
    timeout_sec: float = 45.0,
) -> L9Candidate | None:
    """Find the newest clear daytime Landsat 9 C2 L2SP scene for one WRS-2 Path/Row tile."""
    now = (now_utc or datetime.now(UTC)).astimezone(UTC)
    start_dt = now - timedelta(days=lookback_days)
    datetime_range = (
        f"{start_dt.strftime('%Y-%m-%dT00:00:00Z')}/{now.strftime('%Y-%m-%dT23:59:59Z')}"
    )

    payload = {
        "collections": ["landsat-c2-l2"],
        "datetime": datetime_range,
        "query": {
            "platform": {"eq": "landsat-9"},
            "landsat:wrs_path": {"eq": wrs_path},
            "landsat:wrs_row": {"eq": wrs_row},
            "eo:cloud_cover": {"lt": max_cloud_cover_pct},
        },
        "limit": 50,
    }
    with httpx.Client(timeout=timeout_sec) as client:
        resp = request_with_retry(
            client, "POST", f"{PLANETARY_COMPUTER_STAC_URL}/search", json=payload
        )
        features = resp.json().get("features", [])

    candidates: list[L9Candidate] = []
    for feat in features:
        sid = str(feat.get("id", ""))
        if "_L2SP_" not in sid:
            continue
        assets = feat.get("assets") or {}
        if "lwir11" not in assets or "qa_pixel" not in assets:
            continue
        props = feat.get("properties") or {}
        dt_raw = props.get("datetime")
        if not dt_raw:
            continue
        acq_dt = datetime.fromisoformat(str(dt_raw).replace("Z", "+00:00")).astimezone(UTC)
        sun_el = float(props.get("view:sun_elevation") or 0.0)
        if sun_el <= 0.0 or acq_dt.hour not in S3_DAYTIME_UTC_HOURS:
            continue
        cc = float(props.get("eo:cloud_cover", 100.0))
        tier = "T1" if sid.endswith("_T1") else "T2"
        candidates.append(
            L9Candidate(
                scene_id=sid,
                wrs_path=wrs_path,
                wrs_row=wrs_row,
                acq_time_utc=acq_dt,
                cloud_cover_pct=round(cc, 2),
                sun_elevation_deg=round(sun_el, 2),
                tier=tier,
            )
        )

    if not candidates:
        return None

    # Sort newest-first, preferring Tier 1 over Tier 2 on identical dates
    candidates.sort(key=lambda c: (c.acq_time_utc.timestamp(), c.tier == "T1"), reverse=True)

    # Prefer newest reasonably clear scene (<= 45% cloud) so a single 65% cloudy pass
    # doesn't shadow a 0.05% crystal-clear pass 16 days earlier.
    preferred = [c for c in candidates if c.cloud_cover_pct <= preferred_cloud_cover_pct]
    return preferred[0] if preferred else candidates[0]


def select_recent_l9_scenes_for_corridors(
    *,
    now_utc: datetime | None = None,
    lookback_days: int = L9_DEFAULT_LOOKBACK_DAYS,
) -> dict[str, list[L9Candidate]]:
    """Discover newest clear daytime Landsat 9 scenes for M300, M800, and M500."""
    # Deduplicate STAC queries across shared WRS-2 tiles (e.g. 182/029 shared by M300/M800/M500)
    unique_tiles = {
        (path, row)
        for tiles in CORRIDOR_WRS_TILES.values()
        for path, row, _ in tiles
    }
    tile_winner: dict[tuple[str, str], L9Candidate | None] = {}
    for path, row in sorted(unique_tiles):
        tile_winner[(path, row)] = search_recent_l9_tile(
            path,
            row,
            now_utc=now_utc,
            lookback_days=lookback_days,
        )

    selected: dict[str, list[L9Candidate]] = {}
    for corridor_id, tiles in CORRIDOR_WRS_TILES.items():
        picks: list[L9Candidate] = []
        primary_dt: datetime | None = None
        for path, row, only_if_newer in tiles:
            cand = tile_winner.get((path, row))
            if cand is None:
                continue
            if only_if_newer and primary_dt is not None and cand.acq_time_utc <= primary_dt:
                continue
            if not only_if_newer and primary_dt is None:
                primary_dt = cand.acq_time_utc
            if all(existing.scene_id != cand.scene_id for existing in picks):
                picks.append(cand)
        selected[corridor_id] = picks
    return selected


def fetch_open_meteo_hourly_resilient(
    lat: float,
    lon: float,
    acq_time_utc: datetime,
    *,
    timeout_sec: float = 30.0,
) -> tuple[float, float, float, datetime, str]:
    """Fetch hourly air temp, solar radiation, and 10 m wind for a recent Landsat 9 overpass.

    Tries ERA5-Land Archive first (exact match to ``pipeline/eo_open.py``), falling back to
    Open-Meteo's recent-past Forecast API when the scene falls inside ERA5-Land's ~5-day lag.
    """
    try:
        air_c, rad_wm2, wind_ms, ts, src = fetch_open_meteo_era5_hourly(
            lat, lon, acq_time_utc, timeout_sec=timeout_sec
        )
        if all(math.isfinite(v) for v in (air_c, rad_wm2, wind_ms)):
            return air_c, rad_wm2, wind_ms, ts, src
    except Exception:  # noqa: BLE001
        pass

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
    with httpx.Client(timeout=timeout_sec) as client:
        resp = request_with_retry(client, "GET", OPEN_METEO_FORECAST_URL, params=params)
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
        "Open-Meteo Hourly Analysis / Forecast (CC BY 4.0)",
    )


def _corridor_climate_anchors(
    corridor_id: str,
) -> tuple[tuple[str, float, float, frozenset[str]], ...]:
    if corridor_id == "M300":
        return M300_CLIMATE_ANCHORS
    return CORRIDOR_SPECS[corridor_id].climate_anchors


def build_recent_l9_observations(
    corridor_scenes: dict[str, list[L9Candidate]],
    *,
    processed_dir: Path = PROCESSED_DIR,
    raw_landsat_dir: Path = RAW_L9_DIR,
    output_parquet_path: Path = RECENT_L9_PARQUET,
    buffer_radius_m: float = 100.0,
) -> tuple[list[SegmentThermalObservation], dict[str, list[dict[str, Any]]]]:
    """Process recent Landsat 9 scenes for M300, M800 & M500 into ``thermal_obs_recent.parquet``."""
    all_observations: list[SegmentThermalObservation] = []
    corridor_summaries: dict[str, list[dict[str, Any]]] = {}
    seen_keys: set[tuple[str, str, str]] = set()

    for corridor_id in ("M300", "M800", "M500"):
        seg_path = processed_dir / f"segments_{corridor_id.lower()}.parquet"
        if not seg_path.exists():
            continue
        gdf = gpd.read_parquet(seg_path)
        anchors = _corridor_climate_anchors(corridor_id)
        corridor_summaries[corridor_id] = []

        for cand in corridor_scenes.get(corridor_id, []):
            st_path, qa_path, meta = _fetch_l9_scene_resilient(
                scene_id=cand.scene_id,
                segments_parquet_path=seg_path,
                raw_landsat_dir=raw_landsat_dir,
            )
            acq_ts = datetime.fromisoformat(
                str(meta["acq_time_utc"]).replace("Z", "+00:00")
            ).astimezone(UTC)

            zone_meteo: dict[str, tuple[float, float, float]] = {}
            meteo_ts = acq_ts
            meteo_src = "ERA5-Land / Open-Meteo Archive (CC BY 4.0)"
            for zone_name, z_lat, z_lon, _ in anchors:
                air_c, rad_wm2, wind_ms, z_ts, z_src = fetch_open_meteo_hourly_resilient(
                    z_lat, z_lon, acq_ts
                )
                zone_meteo[zone_name] = (air_c, rad_wm2, wind_ms)
                meteo_ts = z_ts
                meteo_src = z_src

            default_meteo = next(iter(zone_meteo.values()))
            seg_meteo: dict[str, tuple[float, float, float]] = {}
            for _, row in gdf.iterrows():
                from_st = str(row.get("from_station", ""))
                matched_zone = None
                for z_name, _, _, st_set in anchors:
                    if from_st in st_set:
                        matched_zone = z_name
                        break
                seg_meteo[str(row["segment_id"])] = zone_meteo.get(
                    matched_zone or "", default_meteo
                )

            scene_obs = aggregate_segment_thermal_observations(
                st_b10_path=st_path,
                qa_pixel_path=qa_path,
                segments_parquet_path=seg_path,
                scene_id=cand.scene_id,
                pass_type="DAY",
                acq_time_utc=acq_ts,
                buffer_radius_m=buffer_radius_m,
                meteo_source=meteo_src,
                meteo_issue_time_utc=meteo_ts,
                air_temp_c=default_meteo[0],
                solar_rad_wm2=default_meteo[1],
                wind_speed_ms=default_meteo[2],
                segment_meteo=seg_meteo,
            )

            # Re-validate every row strictly against SegmentThermalObservation and guard duplicates
            validated_scene_obs: list[SegmentThermalObservation] = []
            for obs in scene_obs:
                validated = SegmentThermalObservation.model_validate(obs.model_dump(mode="python"))
                key = (validated.corridor_id, validated.segment_id, validated.scene_id)
                if key in seen_keys:
                    raise ValueError(f"Duplicate thermal observation key detected: {key}")
                seen_keys.add(key)
                validated_scene_obs.append(validated)

            all_observations.extend(validated_scene_obs)
            valid_lsts = [o.lst_median_c for o in validated_scene_obs if o.lst_median_c is not None]
            gray_count = len(validated_scene_obs) - len(valid_lsts)
            corridor_summaries[corridor_id].append(
                {
                    "scene_id": cand.scene_id,
                    "wrs_path": cand.wrs_path,
                    "wrs_row": cand.wrs_row,
                    "acq_time_utc": acq_ts.isoformat().replace("+00:00", "Z"),
                    "stac_cloud_cover_pct": cand.cloud_cover_pct,
                    "native_resolution_m": LANDSAT9_NATIVE_RESOLUTION_M,
                    "pass_type": "DAY",
                    "segments_total": len(validated_scene_obs),
                    "segments_valid": len(valid_lsts),
                    "segments_gray": gray_count,
                    "lst_median_c": round(float(np.median(valid_lsts)), 2) if valid_lsts else None,
                    "lst_min_c": round(float(min(valid_lsts)), 2) if valid_lsts else None,
                    "lst_max_c": round(float(max(valid_lsts)), 2) if valid_lsts else None,
                    "meteo_source": meteo_src,
                }
            )

    if not all_observations:
        raise RuntimeError("No recent Landsat 9 corridor observations generated")

    write_thermal_observations_parquet(all_observations, output_parquet_path)
    return all_observations, corridor_summaries


# ==============================================================================
# ORCHESTRATOR
# ==============================================================================


def _existing_snapshot_matches(
    s3_scene_id: str,
    l9_scenes: dict[str, list[L9Candidate]],
    meta_path: Path = DAILY_REFRESH_META,
) -> bool:
    """Return True if all 5 recent output artifacts exist and already match selected scene IDs."""
    required_files = (
        RECENT_S3_PNG,
        RECENT_S3_META,
        RECENT_RAIL_GEOJSON,
        RECENT_L9_PARQUET,
        meta_path,
    )
    if not all(p.exists() for p in required_files):
        return False
    try:
        prev = json.loads(meta_path.read_text(encoding="utf-8"))
        prev_s3 = prev.get("sentinel3_recent", {}).get("scene_id")
        if prev_s3 != s3_scene_id:
            return False
        prev_l9 = prev.get("landsat9_recent", {}).get("corridors", {})
        for cid, cands in l9_scenes.items():
            prev_ids = [item.get("scene_id") for item in prev_l9.get(cid, [])]
            curr_ids = [c.scene_id for c in cands]
            if prev_ids != curr_ids:
                return False
        return True
    except Exception:  # noqa: BLE001
        return False


def run_daily_refresh(
    *,
    force: bool = False,
    s3_lookback_days: int = S3_DEFAULT_LOOKBACK_DAYS,
    l9_lookback_days: int = L9_DEFAULT_LOOKBACK_DAYS,
) -> dict[str, Any]:
    """Execute Part A (national Sentinel-3 1 km) + Part B (3-corridor Landsat 9 100 m)."""
    run_ts = datetime.now(UTC)

    # 1. Discover recent Sentinel-3 SLSTR & Landsat 9 candidates via zero-auth STAC
    s3_candidates = search_recent_s3_candidates(now_utc=run_ts, lookback_days=s3_lookback_days)
    best_s3_cand, best_s3_frame, s3_evaluated = select_clearest_s3_pass(
        s3_candidates, raw_s3_dir=RAW_S3_DIR
    )
    l9_selected = select_recent_l9_scenes_for_corridors(
        now_utc=run_ts, lookback_days=l9_lookback_days
    )

    if not force and _existing_snapshot_matches(best_s3_cand.scene_id, l9_selected):
        return json.loads(DAILY_REFRESH_META.read_text(encoding="utf-8"))

    # 2. Part A — Render Romania-clipped recent S3 PNG, Sentinel3BackdropMeta & 3,318-segment rail
    s3_meta = render_recent_s3_png_and_meta(
        best_s3_frame,
        output_png_path=RECENT_S3_PNG,
        output_meta_path=RECENT_S3_META,
        border_geojson_path=ROMANIA_BORDER_GEOJSON,
        image_url="/api/internal/backdrop/s3.png?snapshot=recent",
    )
    rail_gj = enrich_recent_romania_rail_geojson(
        best_s3_frame,
        template_geojson_path=ARCHIVE_RAIL_GEOJSON,
        output_geojson_path=RECENT_RAIL_GEOJSON,
        ramp_min_c=s3_meta.lst_min_c,
        ramp_max_c=s3_meta.lst_max_c,
    )

    # 3. Part B — Process newest clear Landsat 9 DAY passes across M300, M800, and M500
    l9_obs, l9_corridor_summary = build_recent_l9_observations(
        l9_selected,
        processed_dir=PROCESSED_DIR,
        raw_landsat_dir=RAW_L9_DIR,
        output_parquet_path=RECENT_L9_PARQUET,
    )
    l9_valid_total = sum(1 for o in l9_obs if o.lst_median_c is not None)
    l9_gray_total = len(l9_obs) - l9_valid_total

    total_ro_cells = s3_meta.valid_cells + s3_meta.cloud_masked_cells
    ro_clear_pct = (
        round(100.0 * s3_meta.valid_cells / total_ro_cells, 2) if total_ro_cells > 0 else 0.0
    )

    summary: dict[str, Any] = {
        "schema_version": "1.0.0",
        "pipeline": "pipeline.daily_refresh",
        "decisions": ["D-67", "D-68"],
        "refreshed_at_utc": run_ts.isoformat().replace("+00:00", "Z"),
        "lookback_days_s3": s3_lookback_days,
        "lookback_days_l9": l9_lookback_days,
        "frozen_archive_untouched": True,
        "aim_space_used": False,
        "sentinel3_recent": {
            "scene_id": s3_meta.scene_id,
            "sensor": s3_meta.sensor,
            "native_resolution_m": s3_meta.native_resolution_m,
            "pass_type": s3_meta.pass_type,
            "acq_time_utc": s3_meta.acq_time_utc.isoformat().replace("+00:00", "Z"),
            "stac_cloud_cover_pct": best_s3_cand.stac_cloud_cover_pct,
            "bounds_wgs84": list(s3_meta.bounds_wgs84),
            "lst_min_c": s3_meta.lst_min_c,
            "lst_max_c": s3_meta.lst_max_c,
            "romania_valid_cells": s3_meta.valid_cells,
            "romania_cloud_masked_cells": s3_meta.cloud_masked_cells,
            "romania_clear_sky_pct": ro_clear_pct,
            "rail_segments_total": len(rail_gj["features"]),
            "rail_segments_valid": rail_gj["valid_segments"],
            "rail_segments_gray": rail_gj["cloud_masked_segments"],
            "national_rail_median_lst_c": rail_gj["national_rail_median_lst_c"],
            "rail_lst_min_c": rail_gj["rail_lst_min_c"],
            "rail_lst_max_c": rail_gj["rail_lst_max_c"],
            "candidates_evaluated": s3_evaluated,
            "artifacts": [
                str(RECENT_S3_PNG.as_posix()),
                str(RECENT_S3_META.as_posix()),
                str(RECENT_RAIL_GEOJSON.as_posix()),
            ],
            "source": (
                "Copernicus Sentinel-3 SLSTR Level-2 LST via zero-auth Microsoft Planetary "
                "Computer STAC (sentinel-3-slstr-lst-l2-netcdf) + OSM Romania Rail (ODbL-1.0)"
            ),
            "license": "Copernicus Sentinel Data (Free & Open) / ODbL-1.0",
            "provenance": "OBSERVED",
        },
        "landsat9_recent": {
            "sensor": "LANDSAT9_TIRS2",
            "native_resolution_m": LANDSAT9_NATIVE_RESOLUTION_M,
            "delivered_grid_m": 30,
            "pass_type": "DAY",
            "total_rows": len(l9_obs),
            "valid_rows": l9_valid_total,
            "gray_rows": l9_gray_total,
            "corridors": l9_corridor_summary,
            "artifacts": [
                str(RECENT_L9_PARQUET.as_posix()),
                str(DAILY_REFRESH_META.as_posix()),
            ],
            "source": (
                "USGS Landsat 9 Collection 2 Level-2 (L2SP) via zero-auth Microsoft Planetary "
                "Computer STAC (landsat-c2-l2) + Open-Meteo hourly weather (CC BY 4.0) + "
                "Piloto et al. UIC 60 railtemp"
            ),
            "license": "USGS Public Domain + CC BY 4.0 (Open-Meteo)",
            "provenance_obs": "OBSERVED",
            "provenance_model": "MODELED",
        },
    }

    DAILY_REFRESH_META.parent.mkdir(parents=True, exist_ok=True)
    DAILY_REFRESH_META.write_text(
        json.dumps(summary, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Automated Daily EO Refresh — S3 1 km Romania + L9 100 m Corridors"
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Regenerate recent artifacts even if selected STAC scene IDs are unchanged",
    )
    parser.add_argument(
        "--s3-lookback-days",
        type=int,
        default=S3_DEFAULT_LOOKBACK_DAYS,
        help="Sentinel-3 SLSTR STAC search lookback window in days (default: 14)",
    )
    parser.add_argument(
        "--l9-lookback-days",
        type=int,
        default=L9_DEFAULT_LOOKBACK_DAYS,
        help="Landsat 9 C2 L2SP STAC search lookback window in days (default: 120)",
    )
    args = parser.parse_args()

    result = run_daily_refresh(
        force=args.force,
        s3_lookback_days=args.s3_lookback_days,
        l9_lookback_days=args.l9_lookback_days,
    )
    s3 = result["sentinel3_recent"]
    l9 = result["landsat9_recent"]
    ro_total = s3["romania_valid_cells"] + s3["romania_cloud_masked_cells"]
    print(
        f"[Part A — S3 1 km] {s3['scene_id']} ({s3['acq_time_utc']}) | "
        f"Romania clear: {s3['romania_valid_cells']:,}/{ro_total:,} "
        f"({s3['romania_clear_sky_pct']}%) | ramp {s3['lst_min_c']}..{s3['lst_max_c']} °C | "
        f"Rail: {s3['rail_segments_valid']}/{s3['rail_segments_total']} valid, "
        f"{s3['rail_segments_gray']} GRAY (median {s3['national_rail_median_lst_c']} °C)"
    )
    print(
        f"[Part B — L9 100 m] {l9['total_rows']} rows "
        f"({l9['valid_rows']} valid / {l9['gray_rows']} GRAY) -> {RECENT_L9_PARQUET}"
    )
    for cid, scenes in l9["corridors"].items():
        for sc in scenes:
            acq_day = sc["acq_time_utc"][:10]
            print(
                f"  {cid} {sc['wrs_path']}/{sc['wrs_row']} {sc['scene_id']} ({acq_day}, "
                f"cc={sc['stac_cloud_cover_pct']}%): "
                f"{sc['segments_valid']}/{sc['segments_total']} valid, "
                f"{sc['segments_gray']} GRAY, med={sc['lst_median_c']} °C"
            )


if __name__ == "__main__":
    main()
