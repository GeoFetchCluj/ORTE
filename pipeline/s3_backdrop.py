"""National 1 km Sentinel-3 SLSTR L2 LST Thermal Backdrop Pipeline for Romania.

Station Owner: P2 (P2_David)

Scientific Guardrails (AGENTS.md):
- Sentinel-3 SLSTR native thermal resolution is ALWAYS 1000 m (`native_resolution_m == 1000`).
- Satellite LST is OBSERVED radiometric land surface temperature — NEVER labeled as
  measured steel rail temperature.
- Applies strict ESA SLSTR Level-2 quality/cloud/water/exception masking BEFORE scaling:
  - Requires `land` (confidence_in bit 3) and matching `day` pass flag (never mixes DAY/NIGHT).
  - Masks `ocean` (bit 1), `inland_water` (bit 4), `unfilled` (bit 5), `snow` (bit 13),
    `summary_cloud` (bit 14), `summary_pointing` (bit 15), any `cloud_in != 0`, any
    `exception != 0`, and `_FillValue` (`-32768`).
  - Retains ESA `cosmetic` (bit 8) nearest-neighbor conical-scan grid fills per the official
    SLSTR L2 Product Notice (masking `cosmetic` punches ~34% artificial gaps through valid land),
    and removes overlapping `duplicate` scan pixels (bit 9) when binning onto the regular
    1000 m `EPSG:3844` national grid.
- Cloud-masked land cells retain `lst_c = NaN` / `lst_anomaly_c = NaN` (never interpolated).
- Raw NetCDF files live strictly inside gitignored `data/raw/sentinel3/`; only the compact
  processed Parquet artifact (`data/processed/s3_romania_backdrop.parquet`) is committed.
"""

from __future__ import annotations

import json
import os
import time
import warnings
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal
from urllib.parse import quote, urlparse

import httpx
import numpy as np
import pandas as pd
import pyproj
import rasterio
from rasterio.errors import NotGeoreferencedWarning

PLANETARY_COMPUTER_STAC_URL: str = "https://planetarycomputer.microsoft.com/api/stac/v1"
PLANETARY_COMPUTER_S3_COLLECTION: str = "sentinel-3-slstr-lst-l2-netcdf"
PLANETARY_COMPUTER_S3_SAS_URL: str = (
    f"https://planetarycomputer.microsoft.com/api/sas/v1/token/{PLANETARY_COMPUTER_S3_COLLECTION}"
)

# Daytime Sentinel-3A SLSTR L2 LST pass covering 100% of Romania on July 9, 2024 (08:26:13 UTC),
# just 36 minutes prior to our Landsat 9 C2 L2SP heatwave pass (09:02:30 UTC).
DEFAULT_S3_ROMANIA_SCENE_ID: str = (
    "S3A_SL_2_LST_20240709T082443_20240709T082743_0179_114_235_2160"
)

S3_NATIVE_RESOLUTION_M: int = 1000
KELVIN_TO_CELSIUS: float = 273.15
LST_FILL_VALUE: int = -32768
GEODETIC_FILL_VALUE: int = -2147483648
TARGET_METRIC_CRS: str = "EPSG:3844"
ROMANIA_BBOX_WGS84: tuple[float, float, float, float] = (20.20, 43.60, 29.75, 48.30)

# ESA SLSTR confidence_in bit positions
CONF_BIT_OCEAN: int = 1
CONF_BIT_LAND: int = 3
CONF_BIT_INLAND_WATER: int = 4
CONF_BIT_UNFILLED: int = 5
CONF_BIT_DUPLICATE: int = 9
CONF_BIT_DAY: int = 10
CONF_BIT_SNOW: int = 13
CONF_BIT_SUMMARY_CLOUD: int = 14
CONF_BIT_SUMMARY_POINTING: int = 15

CONF_INVALID_MASK: int = (
    (1 << CONF_BIT_OCEAN)
    | (1 << CONF_BIT_INLAND_WATER)
    | (1 << CONF_BIT_UNFILLED)
    | (1 << CONF_BIT_SNOW)
    | (1 << CONF_BIT_SUMMARY_CLOUD)
    | (1 << CONF_BIT_SUMMARY_POINTING)
)


def scale_s3_slstr_lst_to_celsius(
    lst_dn: np.ndarray,
    confidence_in: np.ndarray,
    cloud_in: np.ndarray,
    exception_in: np.ndarray,
    *,
    scale_factor: float = 0.002,
    add_offset_k: float = 290.0,
    pass_type: Literal["DAY", "NIGHT"] = "DAY",
) -> tuple[np.ndarray, np.ndarray]:
    """Convert raw Sentinel-3 SLSTR L2 LST DN array to masked Celsius temperatures.

    Returns ``(lst_celsius, is_cloud_masked)`` arrays of identical shape:
    - Non-land, wrong pass (DAY vs NIGHT), exception, fill, water, snow, pointing,
      and cloud-flagged pixels become ``np.nan`` in ``lst_celsius``.
    - ``is_cloud_masked`` is True wherever ``summary_cloud`` (confidence_in bit 14) or
      ``cloud_in != 0`` fired on a land pixel.
    """
    if pass_type not in {"DAY", "NIGHT"}:
        raise ValueError(f"Invalid pass_type={pass_type!r}; must be 'DAY' or 'NIGHT'")

    lst_arr = np.asarray(lst_dn)
    conf_arr = np.asarray(confidence_in, dtype=np.uint64)
    cloud_arr = np.asarray(cloud_in, dtype=np.uint64)
    exc_arr = np.asarray(exception_in, dtype=np.int64)

    if not (lst_arr.shape == conf_arr.shape == cloud_arr.shape == exc_arr.shape):
        raise ValueError("All SLSTR input arrays must share the exact same 2-D shape")

    is_land = (conf_arr & np.uint64(1 << CONF_BIT_LAND)) != 0
    is_day = (conf_arr & np.uint64(1 << CONF_BIT_DAY)) != 0
    pass_match = is_day if pass_type == "DAY" else ~is_day

    is_cloud = ((conf_arr & np.uint64(1 << CONF_BIT_SUMMARY_CLOUD)) != 0) | (cloud_arr != 0)
    conf_invalid = (conf_arr & np.uint64(CONF_INVALID_MASK)) != 0
    fill_or_exc = (lst_arr == LST_FILL_VALUE) | (exc_arr != 0)

    valid_mask = is_land & pass_match & (~conf_invalid) & (~is_cloud) & (~fill_or_exc)

    celsius = (
        lst_arr.astype(np.float64) * float(scale_factor)
        + float(add_offset_k)
        - KELVIN_TO_CELSIUS
    )
    celsius[~valid_mask] = np.nan
    return celsius, (is_land & is_cloud)


RETRYABLE_HTTP_STATUS: frozenset[int] = frozenset({429, 500, 502, 503, 504})
PLANETARY_COMPUTER_SAS_BASE: str = "https://planetarycomputer.microsoft.com/api/sas/v1"
PC_USER_AGENT: str = "ORTE-ROSPIN-2026/1.0 (+https://github.com/GeoFetchCluj/ORTE)"
_SAS_TOKEN_CACHE: dict[str, tuple[float, str]] = {}
_SAS_CACHE_TTL_SEC: float = 1800.0


def _pc_auth_headers() -> dict[str, str]:
    """Return polite User-Agent plus optional Planetary Computer subscription key header."""
    headers = {"User-Agent": PC_USER_AGENT}
    sub_key = os.getenv("PC_SDK_SUBSCRIPTION_KEY", "").strip()
    if sub_key:
        headers["Ocp-Apim-Subscription-Key"] = sub_key
    return headers


def sign_planetary_computer_href(
    client: httpx.Client,
    href: str,
    *,
    collection: str | None = None,
) -> str:
    """Sign an Azure Blob href using Planetary Computer's official SAS endpoints with caching.

    Tries (1) cached container/collection token, (2) `/api/sas/v1/token/{account}/{container}`
    (the primary endpoint used by Microsoft's official `planetary-computer` SDK),
    (3) `/api/sas/v1/token/{collection}`, and (4) `/api/sas/v1/sign?href=...`.
    """
    parsed = urlparse(href)
    account = parsed.netloc.split(".")[0] if ".blob.core.windows.net" in parsed.netloc else ""
    container = parsed.path.strip("/").split("/")[0] if parsed.path.strip("/") else ""
    cache_key = f"{account}/{container}" if account and container else (collection or "")

    now = time.monotonic()
    if cache_key and cache_key in _SAS_TOKEN_CACHE:
        exp, token = _SAS_TOKEN_CACHE[cache_key]
        if now < exp:
            sep = "&" if "?" in href else "?"
            return f"{href}{sep}{token}"

    headers = _pc_auth_headers()
    token_urls: list[str] = []
    if account and container:
        token_urls.append(f"{PLANETARY_COMPUTER_SAS_BASE}/token/{account}/{container}")
    if collection:
        token_urls.append(f"{PLANETARY_COMPUTER_SAS_BASE}/token/{collection}")

    last_exc: Exception | None = None
    for tok_url in token_urls:
        try:
            resp = request_with_retry(
                client, "GET", tok_url, max_attempts=3, base_delay_sec=1.0, headers=headers
            )
            token = str(resp.json()["token"])
            if cache_key:
                _SAS_TOKEN_CACHE[cache_key] = (now + _SAS_CACHE_TTL_SEC, token)
            sep = "&" if "?" in href else "?"
            return f"{href}{sep}{token}"
        except (httpx.RequestError, httpx.HTTPStatusError) as exc:
            last_exc = exc

    sign_url = f"{PLANETARY_COMPUTER_SAS_BASE}/sign?href={quote(href, safe='')}"
    try:
        resp = request_with_retry(
            client, "GET", sign_url, max_attempts=3, base_delay_sec=1.0, headers=headers
        )
        return str(resp.json()["href"])
    except (httpx.RequestError, httpx.HTTPStatusError) as exc:
        raise exc from last_exc


def request_with_retry(
    client: httpx.Client,
    method: str,
    url: str,
    *,
    max_attempts: int = 5,
    base_delay_sec: float = 1.0,
    **kwargs: object,
) -> httpx.Response:
    """Execute an HTTP request with exponential backoff on transient 429/5xx/network errors."""
    last_exc: Exception | None = None
    for attempt in range(max_attempts):
        try:
            resp = client.request(method, url, **kwargs)
            if resp.status_code in RETRYABLE_HTTP_STATUS and attempt + 1 < max_attempts:
                time.sleep(base_delay_sec * (2**attempt))
                continue
            resp.raise_for_status()
            return resp
        except (httpx.RequestError, httpx.HTTPStatusError) as exc:
            last_exc = exc
            is_retryable = isinstance(exc, httpx.RequestError) or (
                isinstance(exc, httpx.HTTPStatusError)
                and exc.response.status_code in RETRYABLE_HTTP_STATUS
            )
            if not is_retryable or attempt + 1 >= max_attempts:
                raise
            time.sleep(base_delay_sec * (2**attempt))
    assert last_exc is not None
    raise last_exc


def fetch_s3_slstr_scene(
    scene_id: str,
    output_root_dir: Path,
    *,
    timeout_sec: float = 90.0,
) -> tuple[Path, Path, Path, dict[str, object]]:
    """Fetch official Copernicus Sentinel-3 SLSTR L2 LST NetCDF assets via STAC.

    Writes ``LST_in.nc``, ``geodetic_in.nc``, ``flags_in.nc``, and ``metadata.json`` into
    ``output_root_dir / scene_id`` (must live inside gitignored ``data/raw/sentinel3/``).
    """
    scene_dir = output_root_dir / scene_id
    lst_path = scene_dir / "LST_in.nc"
    geo_path = scene_dir / "geodetic_in.nc"
    flg_path = scene_dir / "flags_in.nc"
    meta_path = scene_dir / "metadata.json"

    if lst_path.exists() and geo_path.exists() and flg_path.exists() and meta_path.exists():
        metadata = json.loads(meta_path.read_text(encoding="utf-8"))
        return lst_path, geo_path, flg_path, metadata

    scene_dir.mkdir(parents=True, exist_ok=True)
    with httpx.Client(timeout=timeout_sec, headers=_pc_auth_headers()) as client:
        item_resp = request_with_retry(
            client,
            "GET",
            f"{PLANETARY_COMPUTER_STAC_URL}/collections/"
            f"{PLANETARY_COMPUTER_S3_COLLECTION}/items/{scene_id}",
        )
        item = item_resp.json()

        asset_map = (
            ("lst-in", lst_path),
            ("slstr-geodetic-in", geo_path),
            ("slstr-flags-in", flg_path),
        )
        for asset_key, dest_path in asset_map:
            if not dest_path.exists():
                href = sign_planetary_computer_href(
                    client,
                    str(item["assets"][asset_key]["href"]),
                    collection=PLANETARY_COMPUTER_S3_COLLECTION,
                )
                resp = request_with_retry(client, "GET", href)
                dest_path.write_bytes(resp.content)

    props = item["properties"]
    metadata = {
        "scene_id": scene_id,
        "source_sensor": "SENTINEL3_SLSTR",
        "collection": "Copernicus Sentinel-3 SLSTR Level-2 Land Surface Temperature (SL_2_LST)",
        "stac_source": "Microsoft Planetary Computer STAC mirror (Copernicus Sentinel Data)",
        "license": "Copernicus Sentinel Data (Free & Open)",
        "acq_time_utc": props["datetime"],
        "orbit_state": props.get("sat:orbit_state"),
        "native_resolution_m": S3_NATIVE_RESOLUTION_M,
        "bbox": item.get("bbox"),
    }
    meta_path.write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    return lst_path, geo_path, flg_path, metadata


def _read_nc_var(nc_path: Path, var_name: str) -> tuple[np.ndarray, float, float]:
    """Read a named 2-D NetCDF variable plus its scale_factor and add_offset via rasterio."""
    uri = f'NETCDF:"{nc_path}":{var_name}'
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", NotGeoreferencedWarning)
        with rasterio.open(uri) as src:
            arr = src.read(1)
            scale = float(src.scales[0]) if src.scales else 1.0
            offset = float(src.offsets[0]) if src.offsets else 0.0
    return arr, scale, offset


def build_s3_romania_backdrop_parquet(
    raw_s3_dir: Path,
    output_parquet_path: Path,
    *,
    scene_id: str = DEFAULT_S3_ROMANIA_SCENE_ID,
    pass_type: Literal["DAY", "NIGHT"] = "DAY",
    bbox_wgs84: tuple[float, float, float, float] = ROMANIA_BBOX_WGS84,
) -> pd.DataFrame:
    """Build the national 1 km Sentinel-3 SLSTR Romania thermal backdrop Parquet artifact.

    Bins native 1 km Sentinel-3 SLSTR land pixels (excluding duplicate scan overlaps) onto a
    regular 1000 m ``EPSG:3844`` grid inside Romania's bounding box, applies strict ESA
    cloud/water/exception masking (leaving cloud-masked cells ``NaN`` — never interpolated),
    computes single-pass Romania LST anomaly (°C), and writes a compact zstd Parquet artifact.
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
        pass_type=pass_type,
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

    to_3844 = pyproj.Transformer.from_crs("EPSG:4326", TARGET_METRIC_CRS, always_xy=True)
    to_wgs84 = pyproj.Transformer.from_crs(TARGET_METRIC_CRS, "EPSG:4326", always_xy=True)

    x_raw, y_raw = to_3844.transform(lon[in_bbox], lat[in_bbox])
    # Snap onto regular 1000 m EPSG:3844 cell centers for clean deduplication & zstd compression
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

    # Aggregate duplicates falling in the same 1 km cell (median LST; cloud if no valid obs)
    grouped = (
        raw_df.groupby(["y_3844", "x_3844"], sort=True, as_index=False)
        .agg(
            lst_c=("lst_c", "median"),
            lst_uncertainty_k=("lst_uncertainty_k", "median"),
            any_cloud=("is_cloud_masked", "any"),
        )
    )
    grouped["is_cloud_masked"] = grouped["lst_c"].isna() & grouped["any_cloud"]
    grouped = grouped.drop(columns=["any_cloud"])
    # Retain only valid clear cells OR explicitly cloud-masked cells (drop unfilled edge fill)
    grouped = grouped[grouped["lst_c"].notna() | grouped["is_cloud_masked"]].reset_index(drop=True)

    cell_lon, cell_lat = to_wgs84.transform(
        grouped["x_3844"].to_numpy(dtype=np.float64),
        grouped["y_3844"].to_numpy(dtype=np.float64),
    )
    valid_vals = grouped["lst_c"].dropna().to_numpy(dtype=np.float64)
    romania_median_c = float(np.median(valid_vals)) if valid_vals.size > 0 else float("nan")
    anomaly = np.where(
        grouped["lst_c"].notna(),
        grouped["lst_c"].to_numpy(dtype=np.float64) - romania_median_c,
        np.nan,
    )

    df = pd.DataFrame(
        {
            "x_3844": grouped["x_3844"].astype(np.int32),
            "y_3844": grouped["y_3844"].astype(np.int32),
            "lat": np.round(cell_lat, 4).astype(np.float32),
            "lon": np.round(cell_lon, 4).astype(np.float32),
            "lst_c": np.round(grouped["lst_c"], 2).astype(np.float32),
            "lst_anomaly_c": np.round(anomaly, 2).astype(np.float32),
            "lst_uncertainty_k": np.round(grouped["lst_uncertainty_k"], 2).astype(np.float32),
            "is_cloud_masked": grouped["is_cloud_masked"].astype(bool),
            "scene_id": scene_id,
            "source_sensor": "SENTINEL3_SLSTR",
            "native_resolution_m": np.int16(S3_NATIVE_RESOLUTION_M),
            "pass_type": pass_type,
            "acq_time_utc": pd.Timestamp(acq_ts),
            "provenance": "OBSERVED",
        }
    )

    output_parquet_path.parent.mkdir(parents=True, exist_ok=True)
    df.to_parquet(output_parquet_path, index=False, compression="zstd")
    return df


if __name__ == "__main__":
    out_path = Path("data/processed/s3_romania_backdrop.parquet")
    df_out = build_s3_romania_backdrop_parquet(
        raw_s3_dir=Path("data/raw/sentinel3"),
        output_parquet_path=out_path,
    )
    valid = df_out["lst_c"].notna()
    print(
        f"Generated {len(df_out):,} 1 km Romania land cells "
        f"({valid.sum():,} valid / {(~valid).sum():,} cloud-masked) -> {out_path} "
        f"({out_path.stat().st_size:,} bytes)"
    )
