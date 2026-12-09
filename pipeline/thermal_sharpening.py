"""Sentinel-3 1 km -> 100 m Residual Thermal Sharpening ML & Neural Network Pipeline (D-52).

Station Ownership Note: Cross-lane build executed by P1 (P1_Vlad) on Apple Silicon while
P2 (P2_David) focuses on D-46 Step 2B (M800/M500); handed back to P2 in HANDOFF.md.

Scientific & Legal Guardrails (AGENTS.md + D-52):
- Uses EXCLUSIVELY open Copernicus (Sentinel-3A SLSTR, Sentinel-2 L2A, DEM GLO-30) and
  USGS Public Domain (Landsat 9 C2 L2SP) data. ZERO AIM Space VHR data (`aim_space_used=False`).
- Strictly tagged `provenance="MODELED"` — NEVER replaces `OBSERVED` Landsat 9.
- Never fabricates LST over clouds: if 1 km Sentinel-3 is cloud-masked (`None`/`NaN`),
  `sharpened_100m_lst_c` MUST remain `None` (enforced by Pydantic `ThermalSharpeningSegmentRow`).
- Evaluates every model using 2D Spatial Block Cross-Validation (10 km x 10 km geographic
  checkerboard blocks — never random K-fold) to prevent spatial autocorrelation leakage.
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
import rasterio
from rasterio.transform import Affine, from_origin
from rasterio.warp import Resampling, reproject, transform_bounds
from rasterio.windows import from_bounds as window_from_bounds
from scipy.ndimage import uniform_filter
from scipy.spatial import cKDTree
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import Ridge
from sklearn.neural_network import MLPRegressor
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from contracts.schemas import (
    ThermalSharpeningModelScore,
    ThermalSharpeningResponse,
    ThermalSharpeningSegmentRow,
    ThermalSharpeningSummary,
)
from pipeline.eo_open import scale_landsat9_st_b10_to_celsius
from pipeline.s3_backdrop import sign_planetary_computer_href

REPO_ROOT = Path(__file__).resolve().parent.parent
PROCESSED_DIR = REPO_ROOT / "data" / "processed"

PLANETARY_COMPUTER_STAC_URL = "https://planetarycomputer.microsoft.com/api/stac/v1"
PLANETARY_COMPUTER_SAS_BASE = "https://planetarycomputer.microsoft.com/api/sas/v1/token"

TARGET_CRS = "EPSG:3844"
GRID_RES_M = 100.0  # Native Landsat 9 thermal pixel scale
SPATIAL_BLOCK_SIZE_M = 10_000.0  # 10 km x 10 km geographic checkerboard blocks
SPATIAL_FOLDS = 5
MAX_TRAINING_PIXELS = 100_000
RANDOM_SEED = 42

# Solar geometry for July 9, 2024 09:02:30 UTC over Romania (45.0 N, 25.8 E)
SOLAR_ELEVATION_DEG = 62.0
SOLAR_AZIMUTH_DEG = 140.5

# Same-day July 9, 2024 thermal pair (only 36 minutes apart!)
SCENE_S3_ID = "S3A_SL_2_LST_20240709T082443_20240709T082743_0179_114_235_2160"
SCENE_L9_ID = "LC09_L2SP_183029_20240709_02_T1"
ACQ_S3_UTC = datetime(2024, 7, 9, 8, 26, 13, 232267, tzinfo=UTC)
ACQ_L9_UTC = datetime(2024, 7, 9, 9, 2, 30, 188952, tzinfo=UTC)

# Cloud-free July 8, 2024 (1 day before L9!) + July 13, 2024 T35TLL Sentinel-2 L2A tiles
S2_SUMMER_2024_ITEMS: tuple[str, ...] = (
    "S2A_MSIL2A_20240708T090601_R050_T35TMK_20240708T132705",  # 0.0% cloud (Ploiești-București)
    "S2A_MSIL2A_20240708T090601_R050_T35TLK_20240708T132601",  # 0.2% cloud (Sinaia-Câmpina)
    "S2A_MSIL2A_20240708T090601_R050_T35TML_20240708T132542",  # 1.5% cloud (Predeal-Brașov)
    "S2B_MSIL2A_20240713T090559_R050_T35TLL_20240713T124154",  # 6.4% cloud (Brașov NW)
)
DEM_ITEMS: tuple[str, ...] = (
    "Copernicus_DSM_COG_10_N44_00_E025_00_DEM",
    "Copernicus_DSM_COG_10_N44_00_E026_00_DEM",
    "Copernicus_DSM_COG_10_N45_00_E025_00_DEM",
    "Copernicus_DSM_COG_10_N45_00_E026_00_DEM",
)
S2_SUMMER_2024_ITEMS_M800: tuple[str, ...] = (
    "S2A_MSIL2A_20240708T090601_R050_T35TMK_20240708T132705",  # 0.0% cloud (București-Lehliu)
    "S2A_MSIL2A_20240708T090601_R050_T35TNK_20240708T132203",  # 0.0% cloud (Lehliu-Fetești)
    "S2A_MSIL2A_20240705T085601_R007_T35TPK_20240706T031515",  # 0.3% cloud (Fetești-Medgidia)
    "S2A_MSIL2A_20240708T090601_R050_T35TMJ_20240708T132559",  # 0.0% cloud (S București)
    "S2A_MSIL2A_20240708T090601_R050_T35TNJ_20240708T132739",  # 0.0% cloud (Fetești S)
    "S2A_MSIL2A_20240705T085601_R007_T35TPJ_20240706T031433",  # 4.7% cloud (Medgidia-Constanța)
)
DEM_ITEMS_M800: tuple[str, ...] = (
    "Copernicus_DSM_COG_10_N44_00_E026_00_DEM",
    "Copernicus_DSM_COG_10_N44_00_E027_00_DEM",
    "Copernicus_DSM_COG_10_N44_00_E028_00_DEM",
)
S2_SUMMER_2024_ITEMS_M500: tuple[str, ...] = (
    "S2A_MSIL2A_20240708T090601_R050_T35TMK_20240708T132705",  # 0.0% cloud (București-Ploiești)
    "S2A_MSIL2A_20240708T090601_R050_T35TNK_20240708T132203",  # 0.0% cloud (Ploiești-Buzău)
    "S2A_MSIL2A_20240708T090601_R050_T35TNL_20240708T132856",  # 0.0% cloud (Buzău-Focșani)
    "S2B_MSIL2A_20240713T090559_R050_T35TML_20240713T124425",  # 1.2% cloud (W Focșani)
)
DEM_ITEMS_M500: tuple[str, ...] = (
    "Copernicus_DSM_COG_10_N44_00_E025_00_DEM",
    "Copernicus_DSM_COG_10_N44_00_E026_00_DEM",
    "Copernicus_DSM_COG_10_N44_00_E027_00_DEM",
    "Copernicus_DSM_COG_10_N45_00_E025_00_DEM",
    "Copernicus_DSM_COG_10_N45_00_E026_00_DEM",
    "Copernicus_DSM_COG_10_N45_00_E027_00_DEM",
)
S2_SCL_INVALID: tuple[int, ...] = (0, 1, 3, 6, 8, 9, 10, 11)
S2_BOA_SCALE = 1e-4
S2_BOA_OFFSET = -0.1

FEATURE_NAMES: tuple[str, ...] = (
    "s3_1km_lst_c",
    "ndvi",
    "ndbi",
    "ndwi",
    "albedo_proxy",
    "elev_m",
    "slope_deg",
    "solar_hillshade",
    "ndvi_local_anom",
    "ndbi_local_anom",
    "ndwi_local_anom",
    "albedo_local_anom",
    "elev_local_anom",
    "hillshade_local_anom",
    "ndvi_300m",
    "ndbi_300m",
    "albedo_300m",
    "s3_3km_anom",
)


def _fetch_stac_item(client: httpx.Client, collection: str, item_id: str) -> dict:
    resp = client.get(f"{PLANETARY_COMPUTER_STAC_URL}/collections/{collection}/items/{item_id}")
    resp.raise_for_status()
    return resp.json()


def _signed_href(client: httpx.Client, collection: str, href: str) -> str:
    return sign_planetary_computer_href(client, href, collection=collection)


def _read_warped_cog(
    signed_url: str,
    dst_shape: tuple[int, int],
    dst_transform: Affine,
    dst_bounds_3844: tuple[float, float, float, float],
    *,
    resampling: Resampling,
    dst_dtype: np.dtype,
    fill_value: float | int,
) -> np.ndarray:
    """Read only the intersecting COG window and reproject onto the target 100 m EPSG:3844 grid."""
    out = np.full(dst_shape, fill_value, dtype=dst_dtype)
    env_opts = {
        "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
        "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif",
        "GDAL_HTTP_TIMEOUT": "30",
        "GDAL_HTTP_CONNECTTIMEOUT": "15",
        "GDAL_HTTP_MAX_RETRY": "3",
        "GDAL_HTTP_RETRY_DELAY": "2",
    }
    with rasterio.Env(**env_opts), rasterio.open(signed_url) as src:
        src_bounds = transform_bounds(TARGET_CRS, src.crs, *dst_bounds_3844, densify_pts=16)
        left = max(src_bounds[0], src.bounds.left)
        bottom = max(src_bounds[1], src.bounds.bottom)
        right = min(src_bounds[2], src.bounds.right)
        top = min(src_bounds[3], src.bounds.top)
        if left >= right or bottom >= top:
            return out

        win = window_from_bounds(left, bottom, right, top, transform=src.transform)
        win = win.round_offsets().round_lengths()
        # Slight padding so border pixels reproject cleanly
        row_off = max(0, int(win.row_off) - 2)
        col_off = max(0, int(win.col_off) - 2)
        height = min(src.height - row_off, int(win.height) + 4)
        width = min(src.width - col_off, int(win.width) + 4)
        if height <= 0 or width <= 0:
            return out

        clipped_win = rasterio.windows.Window(col_off, row_off, width, height)
        # Decimate read at overview scale (~2x target res) for fast low-RAM COG I/O
        scale_x = abs(src.res[0])
        target_scale = 50.0 if src.crs.is_projected else 0.0005
        decim = max(1, int(target_scale / max(scale_x, 1e-9)))
        out_h = max(1, height // decim)
        out_w = max(1, width // decim)
        src_data = src.read(
            1,
            window=clipped_win,
            out_shape=(out_h, out_w),
            resampling=resampling,
        )
        win_transform = src.window_transform(clipped_win) * Affine.scale(
            width / out_w, height / out_h
        )
        reproject(
            source=src_data,
            destination=out,
            src_transform=win_transform,
            src_crs=src.crs,
            dst_transform=dst_transform,
            dst_crs=TARGET_CRS,
            resampling=resampling,
            src_nodata=src.nodata,
            dst_nodata=fill_value,
        )
    return out


def _build_target_grid(
    segments_gdf: gpd.GeoDataFrame,
    *,
    pad_x_m: float = 12_000.0,
    pad_y_m: float = 4_000.0,
) -> tuple[tuple[int, int], Affine, tuple[float, float, float, float]]:
    """Build a crisp 100 m EPSG:3844 grid spanning the M300 corridor + diverse surroundings."""
    minx, miny, maxx, maxy = segments_gdf.to_crs(TARGET_CRS).total_bounds
    west = math.floor((minx - pad_x_m) / GRID_RES_M) * GRID_RES_M
    south = math.floor((miny - pad_y_m) / GRID_RES_M) * GRID_RES_M
    east = math.ceil((maxx + pad_x_m) / GRID_RES_M) * GRID_RES_M
    north = math.ceil((maxy + pad_y_m) / GRID_RES_M) * GRID_RES_M
    width = int(round((east - west) / GRID_RES_M))
    height = int(round((north - south) / GRID_RES_M))
    transform = from_origin(west, north, GRID_RES_M, GRID_RES_M)
    return (height, width), transform, (west, south, east, north)


def _rasterize_s3_1km(
    s3_df: pd.DataFrame,
    dst_shape: tuple[int, int],
    dst_transform: Affine,
    dst_bounds: tuple[float, float, float, float],
) -> np.ndarray:
    """Map rotated 1 km Sentinel-3 swath cells onto the 100 m grid via exact cKDTree.

    Includes cloud-masked S3 centers in the KD-tree so cloud footprints stay strictly NaN
    and are never filled from neighboring clear cells (Guardrail 1).
    """
    west, south, east, north = dst_bounds
    sub = s3_df[
        (s3_df["x_3844"] >= west - 2000.0)
        & (s3_df["x_3844"] <= east + 2000.0)
        & (s3_df["y_3844"] >= south - 2000.0)
        & (s3_df["y_3844"] <= north + 2000.0)
    ]
    pts = np.column_stack(
        [sub["x_3844"].to_numpy(dtype=np.float64), sub["y_3844"].to_numpy(dtype=np.float64)]
    )
    vals = sub["lst_c"].to_numpy(dtype=np.float32)
    if "is_cloud_masked" in sub.columns:
        vals = np.where(sub["is_cloud_masked"].to_numpy(dtype=bool), np.nan, vals)

    tree = cKDTree(pts)
    h, w = dst_shape
    xs = dst_transform.c + (np.arange(w, dtype=np.float64) + 0.5) * dst_transform.a
    ys = dst_transform.f + (np.arange(h, dtype=np.float64) + 0.5) * dst_transform.e
    gx, gy = np.meshgrid(xs, ys)
    query_pts = np.column_stack([gx.ravel(), gy.ravel()])
    dists, idxs = tree.query(query_pts, k=1, workers=-1)
    out = np.where(dists <= 1000.0, vals[idxs], np.nan).astype(np.float32)
    return out.reshape(dst_shape)


def _mosaic_s2_indices(
    client: httpx.Client,
    dst_shape: tuple[int, int],
    dst_transform: Affine,
    dst_bounds: tuple[float, float, float, float],
    *,
    s2_items: tuple[str, ...] = S2_SUMMER_2024_ITEMS,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Fetch clear July 2024 Sentinel-2 L2A bands & compute SCL-masked NDVI, NDBI, NDWI, albedo."""
    ndvi = np.full(dst_shape, np.nan, dtype=np.float32)
    ndbi = np.full(dst_shape, np.nan, dtype=np.float32)
    ndwi = np.full(dst_shape, np.nan, dtype=np.float32)
    albedo = np.full(dst_shape, np.nan, dtype=np.float32)

    for item_id in s2_items:
        item = _fetch_stac_item(client, "sentinel-2-l2a", item_id)
        assets = item["assets"]
        scl = _read_warped_cog(
            _signed_href(client, "sentinel-2-l2a", assets["SCL"]["href"]),
            dst_shape,
            dst_transform,
            dst_bounds,
            resampling=Resampling.nearest,
            dst_dtype=np.dtype(np.uint8),
            fill_value=0,
        )
        valid_scl = ~np.isin(scl, S2_SCL_INVALID)
        if not np.any(valid_scl):
            continue

        bands: dict[str, np.ndarray] = {}
        for key in ("B03", "B04", "B08", "B11"):
            raw = _read_warped_cog(
                _signed_href(client, "sentinel-2-l2a", assets[key]["href"]),
                dst_shape,
                dst_transform,
                dst_bounds,
                resampling=Resampling.average,
                dst_dtype=np.dtype(np.float32),
                fill_value=0.0,
            )
            bands[key] = raw

        valid = (
            valid_scl
            & (bands["B03"] > 0)
            & (bands["B04"] > 0)
            & (bands["B08"] > 0)
            & (bands["B11"] > 0)
        )
        b03 = np.clip(bands["B03"] * S2_BOA_SCALE + S2_BOA_OFFSET, 0.0, 1.0)
        b04 = np.clip(bands["B04"] * S2_BOA_SCALE + S2_BOA_OFFSET, 0.0, 1.0)
        b08 = np.clip(bands["B08"] * S2_BOA_SCALE + S2_BOA_OFFSET, 0.0, 1.0)
        b11 = np.clip(bands["B11"] * S2_BOA_SCALE + S2_BOA_OFFSET, 0.0, 1.0)

        with np.errstate(divide="ignore", invalid="ignore"):
            tile_ndvi = np.where((b08 + b04) > 1e-5, (b08 - b04) / (b08 + b04), np.nan)
            tile_ndbi = np.where((b11 + b08) > 1e-5, (b11 - b08) / (b11 + b08), np.nan)
            tile_ndwi = np.where((b03 + b08) > 1e-5, (b03 - b08) / (b03 + b08), np.nan)
            tile_alb = 0.25 * (b03 + b04 + b08 + b11)

        fill = valid & np.isnan(ndvi) & np.isfinite(tile_ndvi) & np.isfinite(tile_ndbi)
        ndvi[fill] = np.clip(tile_ndvi[fill], -1.0, 1.0)
        ndbi[fill] = np.clip(tile_ndbi[fill], -1.0, 1.0)
        ndwi[fill] = np.clip(tile_ndwi[fill], -1.0, 1.0)
        albedo[fill] = np.clip(tile_alb[fill], 0.0, 1.0)

    return ndvi, ndbi, ndwi, albedo


def _mosaic_dem_elev_slope(
    client: httpx.Client,
    dst_shape: tuple[int, int],
    dst_transform: Affine,
    dst_bounds: tuple[float, float, float, float],
    *,
    dem_items: tuple[str, ...] = DEM_ITEMS,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Fetch Copernicus DEM GLO-30 COGs onto 100 m grid (elevation, slope, solar hillshade)."""
    elev = np.full(dst_shape, np.nan, dtype=np.float32)
    for item_id in dem_items:
        item = _fetch_stac_item(client, "cop-dem-glo-30", item_id)
        tile = _read_warped_cog(
            _signed_href(client, "cop-dem-glo-30", item["assets"]["data"]["href"]),
            dst_shape,
            dst_transform,
            dst_bounds,
            resampling=Resampling.average,
            dst_dtype=np.dtype(np.float32),
            fill_value=np.nan,
        )
        fill = np.isnan(elev) & np.isfinite(tile)
        elev[fill] = tile[fill]

    filled = np.where(np.isfinite(elev), elev, np.nanmedian(elev))
    dy, dx = np.gradient(filled, GRID_RES_M)
    slope = np.degrees(np.arctan(np.hypot(dx, dy))).astype(np.float32)

    # Solar incidence cosine (hillshade) at July 9, 2024 09:02 UTC (SE sun -> warmer SE slopes)
    alt = math.radians(SOLAR_ELEVATION_DEG)
    az = math.radians(SOLAR_AZIMUTH_DEG)
    s_east = math.cos(alt) * math.sin(az)
    s_north = math.cos(alt) * math.cos(az)
    s_up = math.sin(alt)
    inv_norm = 1.0 / np.sqrt(dx * dx + dy * dy + 1.0)
    hillshade = np.clip((-dx * s_east + dy * s_north + s_up) * inv_norm, 0.0, 1.0).astype(
        np.float32
    )

    slope[np.isnan(elev)] = np.nan
    hillshade[np.isnan(elev)] = np.nan
    return elev, slope, hillshade


def _fetch_landsat9_100m(
    client: httpx.Client,
    dst_shape: tuple[int, int],
    dst_transform: Affine,
    dst_bounds: tuple[float, float, float, float],
) -> np.ndarray:
    """Fetch same-day July 9 Landsat 9 ST_B10 + nearest-neighbor QA_PIXEL on the 100 m grid."""
    item = _fetch_stac_item(client, "landsat-c2-l2", SCENE_L9_ID)
    assets = item["assets"]
    # Nearest-neighbor for QA_PIXEL bitmask (Guardrail 1!)
    qa = _read_warped_cog(
        _signed_href(client, "landsat-c2-l2", assets["qa_pixel"]["href"]),
        dst_shape,
        dst_transform,
        dst_bounds,
        resampling=Resampling.nearest,
        dst_dtype=np.dtype(np.uint16),
        fill_value=0,
    )
    st_dn = _read_warped_cog(
        _signed_href(client, "landsat-c2-l2", assets["lwir11"]["href"]),
        dst_shape,
        dst_transform,
        dst_bounds,
        resampling=Resampling.average,
        dst_dtype=np.dtype(np.float64),
        fill_value=0.0,
    )
    lst_c = scale_landsat9_st_b10_to_celsius(st_dn, qa)
    return lst_c.astype(np.float32)


def _local_mean(arr: np.ndarray, size: int) -> np.ndarray:
    """Compute finite-aware spatial neighborhood mean on the 100 m grid."""
    finite = np.isfinite(arr)
    vals = np.where(finite, arr, 0.0).astype(np.float64)
    counts = uniform_filter(finite.astype(np.float64), size=size, mode="nearest")
    sums = uniform_filter(vals, size=size, mode="nearest")
    with np.errstate(divide="ignore", invalid="ignore"):
        out = np.where(counts > 0.25, sums / counts, np.nan)
    return out.astype(np.float32)


def _local_1km_anomaly(arr: np.ndarray) -> np.ndarray:
    """Compute sub-pixel contrast relative to a 1 km (10x10 pixel) neighborhood."""
    return (arr - _local_mean(arr, size=10)).astype(np.float32)


def _build_feature_stack(
    s3_grid: np.ndarray,
    ndvi: np.ndarray,
    ndbi: np.ndarray,
    ndwi: np.ndarray,
    albedo: np.ndarray,
    elev: np.ndarray,
    slope: np.ndarray,
    hillshade: np.ndarray,
) -> np.ndarray:
    """Assemble the 18-feature open-data physical tensor (zero x/y coords, zero AIM Space)."""
    return np.stack(
        [
            s3_grid,
            ndvi,
            ndbi,
            ndwi,
            albedo,
            elev,
            slope,
            hillshade,
            _local_1km_anomaly(ndvi),
            _local_1km_anomaly(ndbi),
            _local_1km_anomaly(ndwi),
            _local_1km_anomaly(albedo),
            _local_1km_anomaly(elev),
            _local_1km_anomaly(hillshade),
            _local_mean(ndvi, size=3),
            _local_mean(ndbi, size=3),
            _local_mean(albedo, size=3),
            (s3_grid - _local_mean(s3_grid, size=30)).astype(np.float32),
        ],
        axis=-1,
    )


class _DeepMlpEnsemble:
    """3-seed deep residual MLP ensemble (128 -> 64 -> 32) for low-variance neural sharpening."""

    def __init__(self, seeds: tuple[int, ...] = (42, 137, 2026)) -> None:
        self.seeds = seeds
        self.members: list = []

    def fit(self, x: np.ndarray, y: np.ndarray) -> _DeepMlpEnsemble:
        self.members = []
        for seed in self.seeds:
            pipe = make_pipeline(
                StandardScaler(),
                MLPRegressor(
                    hidden_layer_sizes=(128, 64, 32),
                    activation="relu",
                    alpha=0.02,
                    batch_size=512,
                    learning_rate="adaptive",
                    learning_rate_init=1.5e-3,
                    max_iter=350,
                    early_stopping=True,
                    n_iter_no_change=12,
                    random_state=seed,
                ),
            )
            pipe.fit(x, y)
            self.members.append(pipe)
        return self

    def predict(self, x: np.ndarray) -> np.ndarray:
        preds = np.stack([m.predict(x) for m in self.members], axis=0)
        return np.mean(preds, axis=0)


def _score_predictions(
    model_name: str,
    model_family: Literal["BASELINE", "LINEAR_TSHARP", "TREE_GBDT", "NEURAL_MLP"],
    y_true: np.ndarray,
    y_pred: np.ndarray,
    baseline_rmse: float,
) -> ThermalSharpeningModelScore:
    err = y_pred - y_true
    rmse = float(np.sqrt(np.mean(err**2)))
    mae = float(np.mean(np.abs(err)))
    bias = float(np.mean(err))
    ss_tot = float(np.sum((y_true - np.mean(y_true)) ** 2))
    r2 = float(1.0 - np.sum(err**2) / ss_tot) if ss_tot > 0 else 0.0
    imp_pct = ((baseline_rmse - rmse) / baseline_rmse * 100.0) if baseline_rmse > 0 else 0.0
    return ThermalSharpeningModelScore(
        model_name=model_name,
        model_family=model_family,
        rmse_c=round(rmse, 3),
        mae_c=round(mae, 3),
        r2=round(min(1.0, r2), 4),
        bias_c=round(bias, 3),
        rmse_improvement_vs_s3_pct=round(imp_pct, 2),
    )


def run_thermal_sharpening_pipeline(
    *,
    output_metrics_path: Path = PROCESSED_DIR / "thermal_sharpening_metrics.json",
    output_parquet_path: Path = PROCESSED_DIR / "thermal_sharpening_m300.parquet",
) -> ThermalSharpeningResponse:
    """Build 2D open-data feature stack, run Spatial Block CV, and export M300 predictions."""
    segments_gdf = gpd.read_parquet(PROCESSED_DIR / "segments_m300.parquet")
    s3_df = pd.read_parquet(PROCESSED_DIR / "s3_romania_backdrop.parquet")
    therm_df = pd.read_parquet(PROCESSED_DIR / "thermal_obs_m300.parquet")

    dst_shape, dst_transform, dst_bounds = _build_target_grid(segments_gdf)
    print(f"[D-52] Target 100 m EPSG:3844 grid: {dst_shape[1]}x{dst_shape[0]} px")

    s3_grid = _rasterize_s3_1km(s3_df, dst_shape, dst_transform, dst_bounds)
    with httpx.Client(timeout=45.0, follow_redirects=True) as client:
        print("[D-52] Fetching July 9, 2024 Landsat 9 ST_B10 + QA_PIXEL (100 m)...")
        l9_grid = _fetch_landsat9_100m(client, dst_shape, dst_transform, dst_bounds)
        print("[D-52] Fetching July 8/13, 2024 Sentinel-2 L2A (NDVI/NDBI/NDWI/Albedo)...")
        ndvi, ndbi, ndwi, albedo = _mosaic_s2_indices(client, dst_shape, dst_transform, dst_bounds)
        print("[D-52] Fetching Copernicus DEM GLO-30 (elevation + slope + solar hillshade)...")
        elev, slope, hillshade = _mosaic_dem_elev_slope(
            client, dst_shape, dst_transform, dst_bounds
        )

    feature_stack = _build_feature_stack(
        s3_grid, ndvi, ndbi, ndwi, albedo, elev, slope, hillshade
    )
    valid_mask = np.isfinite(l9_grid) & np.all(np.isfinite(feature_stack), axis=-1)
    rows_idx, cols_idx = np.where(valid_mask)
    total_valid = len(rows_idx)
    print(f"[D-52] Paired cloud-free 100 m pixels available: {total_valid:,}")
    if total_valid < 500:
        raise RuntimeError(f"Insufficient valid paired 100 m pixels ({total_valid})")

    # Deterministic spatial subsample up to MAX_TRAINING_PIXELS
    rng = np.random.default_rng(RANDOM_SEED)
    if total_valid > MAX_TRAINING_PIXELS:
        pick = rng.choice(total_valid, size=MAX_TRAINING_PIXELS, replace=False)
        pick.sort()
        rows_idx = rows_idx[pick]
        cols_idx = cols_idx[pick]

    x_mat = feature_stack[rows_idx, cols_idx, :].astype(np.float64)
    y_l9 = l9_grid[rows_idx, cols_idx].astype(np.float64)
    y_s3 = x_mat[:, 0]
    y_resid = y_l9 - y_s3

    # 2D geographic checkerboard blocks (10 km x 10 km -> 5 spatial folds, zero random leakage)
    px_x = dst_bounds[0] + (cols_idx + 0.5) * GRID_RES_M
    px_y = dst_bounds[3] - (rows_idx + 0.5) * GRID_RES_M
    bx = np.floor((px_x - dst_bounds[0]) / SPATIAL_BLOCK_SIZE_M).astype(int)
    by = np.floor((dst_bounds[3] - px_y) / SPATIAL_BLOCK_SIZE_M).astype(int)
    fold_ids = (bx + 2 * by) % SPATIAL_FOLDS

    baseline_rmse_exact = float(np.sqrt(np.mean((y_s3 - y_l9) ** 2)))
    baseline_score = _score_predictions("RAW_S3_1KM", "BASELINE", y_l9, y_s3, baseline_rmse_exact)
    baseline_rmse = baseline_rmse_exact

    # Evaluate 4 candidate models strictly out-of-fold across the 5 2D spatial folds
    oof_bias = np.zeros_like(y_l9)
    oof_ridge = np.zeros_like(y_l9)
    oof_gbdt = np.zeros_like(y_l9)
    oof_mlp = np.zeros_like(y_l9)

    def _make_ridge():
        return make_pipeline(StandardScaler(), Ridge(alpha=25.0))

    def _make_gbdt():
        return HistGradientBoostingRegressor(
            max_depth=7,
            max_iter=300,
            learning_rate=0.05,
            min_samples_leaf=40,
            l2_regularization=1.0,
            random_state=RANDOM_SEED,
        )

    def _make_mlp():
        return _DeepMlpEnsemble()

    for fold in range(SPATIAL_FOLDS):
        va = fold_ids == fold
        tr = ~va
        oof_bias[va] = y_s3[va] + float(np.mean(y_resid[tr]))

        m_ridge = _make_ridge().fit(x_mat[tr], y_resid[tr])
        oof_ridge[va] = y_s3[va] + m_ridge.predict(x_mat[va])

        m_gbdt = _make_gbdt().fit(x_mat[tr], y_resid[tr])
        oof_gbdt[va] = y_s3[va] + m_gbdt.predict(x_mat[va])

        m_mlp = _make_mlp().fit(x_mat[tr], y_resid[tr])
        oof_mlp[va] = y_s3[va] + m_mlp.predict(x_mat[va])

    scores = [
        baseline_score,
        _score_predictions("S3_SOLAR_BIAS_36MIN", "BASELINE", y_l9, oof_bias, baseline_rmse),
        _score_predictions(
            "TSHARP_RIDGE_RESIDUAL", "LINEAR_TSHARP", y_l9, oof_ridge, baseline_rmse
        ),
        _score_predictions("HIST_GBDT_RESIDUAL", "TREE_GBDT", y_l9, oof_gbdt, baseline_rmse),
        _score_predictions("MLP_NEURAL_RESIDUAL", "NEURAL_MLP", y_l9, oof_mlp, baseline_rmse),
    ]
    for s in scores:
        print(
            f"  {s.model_name:24s} ({s.model_family:13s}) | "
            f"RMSE={s.rmse_c:.3f} C | MAE={s.mae_c:.3f} C | R2={s.r2:.4f} | "
            f"improv={s.rmse_improvement_vs_s3_pct:+.2f}%"
        )

    ml_candidates = [s for s in scores if s.model_family != "BASELINE"]
    winner = min(ml_candidates, key=lambda s: s.rmse_c)
    builders = {
        "TSHARP_RIDGE_RESIDUAL": _make_ridge,
        "HIST_GBDT_RESIDUAL": _make_gbdt,
        "MLP_NEURAL_RESIDUAL": _make_mlp,
    }
    # Fit winning model on all sampled pixels for M300 corridor inference (also preserve CV rigor)
    fitted_winner = builders[winner.model_name]().fit(x_mat, y_resid)

    # Predict per M300 segment (100 m buffer around segment midpoint/geometry; clouds stay None!)
    l9_m300 = (
        therm_df[therm_df["scene_id"] == SCENE_L9_ID]
        .set_index("segment_id")["lst_median_c"]
        .to_dict()
    )
    segs_3844 = segments_gdf.to_crs(TARGET_CRS)
    segment_rows: list[ThermalSharpeningSegmentRow] = []

    for _, seg in segs_3844.iterrows():
        sid = str(seg["segment_id"])
        cid = str(seg["corridor_id"])
        mid = seg.geometry.interpolate(0.5, normalized=True)
        col = int(math.floor((mid.x - dst_bounds[0]) / GRID_RES_M))
        row = int(math.floor((dst_bounds[3] - mid.y) / GRID_RES_M))

        # Sample a 3x3 (300 m) window centered on the track midpoint for robust median features
        r0, r1 = max(0, row - 1), min(dst_shape[0], row + 2)
        c0, c1 = max(0, col - 1), min(dst_shape[1], col + 2)
        patch = feature_stack[r0:r1, c0:c1, :].reshape(-1, len(FEATURE_NAMES))
        s3_patch = patch[:, 0]
        obs_l9_raw = l9_m300.get(sid)
        obs_l9 = None if obs_l9_raw is None or pd.isna(obs_l9_raw) else round(float(obs_l9_raw), 2)

        valid_s3 = np.isfinite(s3_patch)
        valid_all = np.all(np.isfinite(patch), axis=1)
        if not np.any(valid_s3):
            # Guardrail 1: cloud-masked Sentinel-3 stays strictly None (zero cloud fabrication!)
            segment_rows.append(
                ThermalSharpeningSegmentRow(
                    segment_id=sid,
                    corridor_id=cid,
                    s3_1km_lst_c=None,
                    sharpened_100m_lst_c=None,
                    l9_100m_observed_lst_c=obs_l9,
                    residual_c=None,
                    model_name=winner.model_name,
                    provenance="MODELED",
                )
            )
            continue

        s3_val = float(np.median(s3_patch[valid_s3]))
        if np.any(valid_all):
            feat_med = np.median(patch[valid_all], axis=0).reshape(1, -1)
            resid = float(fitted_winner.predict(feat_med)[0])
            sharp_val = s3_val + resid
            segment_rows.append(
                ThermalSharpeningSegmentRow(
                    segment_id=sid,
                    corridor_id=cid,
                    s3_1km_lst_c=round(s3_val, 2),
                    sharpened_100m_lst_c=round(sharp_val, 2),
                    l9_100m_observed_lst_c=obs_l9,
                    residual_c=round(resid, 2),
                    model_name=winner.model_name,
                    provenance="MODELED",
                )
            )
        else:
            segment_rows.append(
                ThermalSharpeningSegmentRow(
                    segment_id=sid,
                    corridor_id=cid,
                    s3_1km_lst_c=round(s3_val, 2),
                    sharpened_100m_lst_c=None,
                    l9_100m_observed_lst_c=obs_l9,
                    residual_c=None,
                    model_name=winner.model_name,
                    provenance="MODELED",
                )
            )

    summary = ThermalSharpeningSummary(
        scene_s3_id=SCENE_S3_ID,
        scene_l9_id=SCENE_L9_ID,
        acq_time_s3_utc=ACQ_S3_UTC,
        acq_time_l9_utc=ACQ_L9_UTC,
        training_pixel_count=int(len(y_l9)),
        cv_strategy="2D_SPATIAL_BLOCK_CV_10KM_CHECKERBOARD",
        spatial_blocks=SPATIAL_FOLDS,
        features=list(FEATURE_NAMES),
        winning_model=winner.model_name,
        baseline_s3_rmse_c=round(baseline_rmse, 3),
        winning_model_rmse_c=winner.rmse_c,
        rmse_reduction_c=round(baseline_rmse - winner.rmse_c, 3),
        rmse_reduction_pct=winner.rmse_improvement_vs_s3_pct,
        models=scores,
        aim_space_used=False,
        provenance="MODELED",
    )
    response = ThermalSharpeningResponse(summary=summary, segments=segment_rows)

    output_metrics_path.parent.mkdir(parents=True, exist_ok=True)
    output_metrics_path.write_text(
        json.dumps(summary.model_dump(mode="json"), indent=2) + "\n",
        encoding="utf-8",
    )
    out_df = pd.DataFrame([row.model_dump(mode="python") for row in segment_rows])
    out_df.to_parquet(output_parquet_path, index=False)
    print(f"[D-52] Wrote {output_metrics_path} & {output_parquet_path} ({len(out_df)} rows)")

    # D-62: Run zero-shot gap-filling 100 m inference on M800 & M500 for the July 9, 2024
    # Sentinel-3 overpass (where no Landsat 9 overpass flew over M800/M500 -> l9=None!).
    with httpx.Client(timeout=45.0, follow_redirects=True) as client:
        for extra_cid, extra_s2, extra_dem in (
            ("M800", S2_SUMMER_2024_ITEMS_M800, DEM_ITEMS_M800),
            ("M500", S2_SUMMER_2024_ITEMS_M500, DEM_ITEMS_M500),
        ):
            seg_path = PROCESSED_DIR / f"segments_{extra_cid.lower()}.parquet"
            if not seg_path.exists():
                continue
            extra_segs = gpd.read_parquet(seg_path)
            e_shape, e_transform, e_bounds = _build_target_grid(
                extra_segs, pad_x_m=3_000.0, pad_y_m=3_000.0
            )
            print(
                f"[D-62] Running {winner.model_name} inference on {extra_cid} "
                f"({len(extra_segs)} segs, grid {e_shape[1]}x{e_shape[0]} px)..."
            )
            e_s3 = _rasterize_s3_1km(s3_df, e_shape, e_transform, e_bounds)
            e_ndvi, e_ndbi, e_ndwi, e_alb = _mosaic_s2_indices(
                client, e_shape, e_transform, e_bounds, s2_items=extra_s2
            )
            e_elev, e_slope, e_hillshade = _mosaic_dem_elev_slope(
                client, e_shape, e_transform, e_bounds, dem_items=extra_dem
            )
            e_stack = _build_feature_stack(
                e_s3, e_ndvi, e_ndbi, e_ndwi, e_alb, e_elev, e_slope, e_hillshade
            )
            extra_rows: list[ThermalSharpeningSegmentRow] = []
            for _, seg in extra_segs.to_crs(TARGET_CRS).iterrows():
                sid = str(seg["segment_id"])
                cid = str(seg["corridor_id"])
                mid = seg.geometry.interpolate(0.5, normalized=True)
                col = int(math.floor((mid.x - e_bounds[0]) / GRID_RES_M))
                row = int(math.floor((e_bounds[3] - mid.y) / GRID_RES_M))
                r0, r1 = max(0, row - 1), min(e_shape[0], row + 2)
                c0, c1 = max(0, col - 1), min(e_shape[1], col + 2)
                patch = e_stack[r0:r1, c0:c1, :].reshape(-1, len(FEATURE_NAMES))
                s3_patch = patch[:, 0]
                valid_s3 = np.isfinite(s3_patch)
                valid_all = np.all(np.isfinite(patch), axis=1)
                if not np.any(valid_s3):
                    extra_rows.append(
                        ThermalSharpeningSegmentRow(
                            segment_id=sid,
                            corridor_id=cid,
                            s3_1km_lst_c=None,
                            sharpened_100m_lst_c=None,
                            l9_100m_observed_lst_c=None,
                            residual_c=None,
                            model_name=winner.model_name,
                            provenance="MODELED",
                        )
                    )
                    continue
                s3_val = float(np.median(s3_patch[valid_s3]))
                if np.any(valid_all):
                    feat_med = np.median(patch[valid_all], axis=0).reshape(1, -1)
                    resid = float(fitted_winner.predict(feat_med)[0])
                    extra_rows.append(
                        ThermalSharpeningSegmentRow(
                            segment_id=sid,
                            corridor_id=cid,
                            s3_1km_lst_c=round(s3_val, 2),
                            sharpened_100m_lst_c=round(s3_val + resid, 2),
                            l9_100m_observed_lst_c=None,
                            residual_c=round(resid, 2),
                            model_name=winner.model_name,
                            provenance="MODELED",
                        )
                    )
                else:
                    extra_rows.append(
                        ThermalSharpeningSegmentRow(
                            segment_id=sid,
                            corridor_id=cid,
                            s3_1km_lst_c=round(s3_val, 2),
                            sharpened_100m_lst_c=None,
                            l9_100m_observed_lst_c=None,
                            residual_c=None,
                            model_name=winner.model_name,
                            provenance="MODELED",
                        )
                    )
            extra_out = PROCESSED_DIR / f"thermal_sharpening_{extra_cid.lower()}.parquet"
            pd.DataFrame([r.model_dump(mode="python") for r in extra_rows]).to_parquet(
                extra_out, index=False
            )
            n_sharp = sum(1 for r in extra_rows if r.sharpened_100m_lst_c is not None)
            print(f"[D-62] Wrote {extra_out} ({len(extra_rows)} rows, {n_sharp} sharpened)")

    return response


if __name__ == "__main__":
    run_thermal_sharpening_pipeline()
