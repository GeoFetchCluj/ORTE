"""Independent Multi-Hazard Corridor M300 ETL Pipeline (`data/processed/hazards_m300.parquet`).

Station Owner: P2 (P2_David)

Scientific Guardrails (AGENTS.md Guardrail 4 & D-03):
- NEVER average or fuse incompatible physical units (°C, mm/yr, mm, M_L, NDVI) into a
  single black-box "risk score".
- Each hazard layer is stored as independent `HazardObservation` rows with its own
  physical unit, UTC timestamp, source attribution, confidence level, and provenance tag
  (`OBSERVED` or `MODELED`), enabling transparent UI filters:
  `"At least 2 signals active"` and `"Missing observation"`.
- NEVER claim Sentinel-2 L2A detects fallen trees in real time.
- NEVER claim Copernicus EGMS InSAR retrospectively predicted the May 28, 2025
  Predeal–Timișu de Sus landslide; present it honestly as post-event corridor ground-motion
  monitoring context (and emit `confidence="INSUFFICIENT"` when local EU-Login EGMS L3 CSV
  tiles are absent rather than fabricating velocities).
"""

from __future__ import annotations

import json
import math
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path

import geopandas as gpd
import httpx
import numpy as np
import pandas as pd
import pyproj
import rasterio

from contracts.schemas import HazardObservation

TARGET_METRIC_CRS: str = "EPSG:3844"
OPEN_METEO_ELEVATION_URL: str = "https://api.open-meteo.com/v1/elevation"
PLANETARY_COMPUTER_DATA_URL: str = "https://planetarycomputer.microsoft.com/api/data/v1"
OPEN_METEO_ARCHIVE_URL: str = "https://archive-api.open-meteo.com/v1/archive"
EMSC_FDSN_QUERY_URL: str = "https://www.seismicportal.eu/fdsnws/event/1/query"

# Clear Sentinel-2 L2A passes covering 100% of Corridor M300 (cc < 0.1%):
# R093 (2025-08-30) covers Brașov–Ploiești; R050 T35TMK (2025-08-27) covers Brazi–București Nord
# east of the R093 swath boundary. Each segment records its observing tile's exact UTC timestamp.
DEFAULT_S2_ITEMS: tuple[str, ...] = (
    "S2B_MSIL2A_20250830T092029_R093_T35TLL_20250830T113855",
    "S2B_MSIL2A_20250830T092029_R093_T35TML_20250830T113855",
    "S2B_MSIL2A_20250830T092029_R093_T35TLK_20250830T113855",
    "S2B_MSIL2A_20250830T092029_R093_T35TMK_20250830T113855",
    "S2B_MSIL2A_20250827T090559_R050_T35TMK_20250827T101153",
)
# Sentinel-2 SCL classes masked out before computing corridor NDVI
S2_SCL_INVALID_CLASSES: tuple[int, ...] = (0, 1, 3, 6, 8, 9, 10, 11)
# Sentinel-2 L2A Processing Baseline >= 04.00 BOA radiometric scaling
S2_DEFAULT_BOA_OFFSET: float = -0.1
S2_DEFAULT_BOA_SCALE: float = 1e-4

# Historical meteorological hazard episodes anchored on Corridor M300 realities:
# 1) May 26–28, 2025 heavy rainfall episode culminating in the May 28, 2025 Predeal landslide
PRECIP_START_DATE: str = "2025-05-26"
PRECIP_END_DATE: str = "2025-05-28"
# 2) Feb 15–22, 2025 severe Carpathian winter freeze & snow episode
FROST_START_DATE: str = "2025-02-15"
FROST_END_DATE: str = "2025-02-22"

# Five elevation-aware ERA5-Land sampling anchors along Corridor M300
M300_CLIMATE_ANCHORS: tuple[tuple[str, float, float, frozenset[str]], ...] = (
    ("Brașov", 45.6612, 25.6136, frozenset({"Brașov"})),
    (
        "Predeal",
        45.5051,
        25.5749,
        frozenset({"Timișu de Sus", "Predeal", "Azuga", "Bușteni"}),
    ),
    ("Sinaia", 45.3526, 25.5528, frozenset({"Sinaia", "Posada"})),
    (
        "Câmpina",
        45.1322,
        25.7116,
        frozenset({"Breaza Nord", "Breaza", "Câmpina", "Florești Prahova", "Buda"}),
    ),
    (
        "Brazi–Buftea",
        44.7200,
        26.0100,
        frozenset({"Ploiești Vest", "Brazi", "Crivina", "Periș", "Buftea", "Chitila"}),
    ),
)

PREDEAL_CASE_STUDY_LEGS: frozenset[tuple[str, str]] = frozenset(
    {
        ("Timișu de Sus", "Predeal"),
        ("Brașov", "Timișu de Sus"),
        ("Predeal", "Azuga"),
    }
)


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Compute great-circle distance in km between two WGS84 points."""
    r_earth = 6371.0088
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * r_earth * math.asin(min(1.0, math.sqrt(a)))


def compute_s2_ndvi(
    red_b04: np.ndarray,
    nir_b08: np.ndarray,
    scl_aligned: np.ndarray,
    *,
    boa_scale: float = S2_DEFAULT_BOA_SCALE,
    boa_offset: float = S2_DEFAULT_BOA_OFFSET,
) -> np.ndarray:
    """Compute cloud/water-masked Sentinel-2 L2A NDVI with BOA scale/offset."""
    b04 = np.asarray(red_b04, dtype=np.float64)
    b08 = np.asarray(nir_b08, dtype=np.float64)
    scl = np.asarray(scl_aligned, dtype=np.int32)
    if not (b04.shape == b08.shape == scl.shape):
        raise ValueError("B04, B08, and aligned SCL arrays must have identical shapes")

    invalid = (b04 == 0.0) | (b08 == 0.0) | np.isin(scl, S2_SCL_INVALID_CLASSES)
    red_ref = np.clip(b04 * boa_scale + boa_offset, 0.0, 1.0)
    nir_ref = np.clip(b08 * boa_scale + boa_offset, 0.0, 1.0)
    denom = nir_ref + red_ref
    with np.errstate(divide="ignore", invalid="ignore"):
        ndvi = np.where(denom > 1e-6, (nir_ref - red_ref) / denom, np.nan)
    ndvi = np.clip(ndvi, -1.0, 1.0)
    ndvi[invalid] = np.nan
    return ndvi


def compute_corridor_dem_slopes(
    segments_gdf: gpd.GeoDataFrame,
    *,
    stencil_m: float = 90.0,
    timeout_sec: float = 30.0,
) -> dict[str, tuple[float, float]]:
    """Compute Copernicus DEM terrain slope (deg) & elevation (m) per M300 segment.

    Samples a 3-point finite-difference stencil (center, +90 m North, +90 m East in
    EPSG:3844) via Open-Meteo's Copernicus DEM elevation endpoint (CC BY 4.0) in compact
    batches of 99 coordinates. Returns ``{segment_id: (slope_deg, elevation_m)}``.
    """
    gdf_3844 = segments_gdf.to_crs(TARGET_METRIC_CRS)
    to_wgs = pyproj.Transformer.from_crs(TARGET_METRIC_CRS, "EPSG:4326", always_xy=True)

    seg_ids: list[str] = []
    lats: list[float] = []
    lons: list[float] = []
    for _, row in gdf_3844.iterrows():
        sid = str(row["segment_id"])
        mid = row.geometry.interpolate(0.5, normalized=True)
        seg_ids.append(sid)
        for dx, dy in ((0.0, 0.0), (0.0, stencil_m), (stencil_m, 0.0)):
            lon_p, lat_p = to_wgs.transform(mid.x + dx, mid.y + dy)
            lats.append(round(float(lat_p), 5))
            lons.append(round(float(lon_p), 5))

    elevations: list[float] = []
    batch_size = 99  # divisible by 3 (33 segments per HTTP call)
    with httpx.Client(timeout=timeout_sec) as client:
        for i in range(0, len(lats), batch_size):
            resp = client.get(
                OPEN_METEO_ELEVATION_URL,
                params={
                    "latitude": ",".join(str(v) for v in lats[i : i + batch_size]),
                    "longitude": ",".join(str(v) for v in lons[i : i + batch_size]),
                },
            )
            resp.raise_for_status()
            elevations.extend(float(v) for v in resp.json()["elevation"])

    result: dict[str, tuple[float, float]] = {}
    for idx, sid in enumerate(seg_ids):
        z0 = elevations[3 * idx]
        zn = elevations[3 * idx + 1]
        ze = elevations[3 * idx + 2]
        dz_dn = (zn - z0) / stencil_m
        dz_de = (ze - z0) / stencil_m
        slope_deg = math.degrees(math.atan(math.hypot(dz_dn, dz_de)))
        result[sid] = (round(slope_deg, 2), round(z0, 1))
    return result


def _fetch_s2_tile_crop(
    item_id: str,
    bbox_wgs84: tuple[float, float, float, float],
    cache_dir: Path,
    *,
    max_size: int = 512,
    timeout_sec: float = 90.0,
) -> Path:
    """Fetch a compact server-side Sentinel-2 L2A (B04, B08, SCL) crop via PC TiTiler."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    tif_path = cache_dir / f"{item_id}_b04_b08_scl.tif"
    if tif_path.exists() and tif_path.stat().st_size > 0:
        return tif_path

    minx, miny, maxx, maxy = bbox_wgs84
    url = f"{PLANETARY_COMPUTER_DATA_URL}/item/bbox/{minx:.4f},{miny:.4f},{maxx:.4f},{maxy:.4f}.tif"
    params = [
        ("collection", "sentinel-2-l2a"),
        ("item", item_id),
        ("assets", "B04"),
        ("assets", "B08"),
        ("assets", "SCL"),
        ("resampling", "nearest"),
        ("max_size", str(max_size)),
    ]
    resp = httpx.get(url, params=params, timeout=timeout_sec)
    resp.raise_for_status()
    tif_path.write_bytes(resp.content)
    return tif_path


def fetch_s2_ndvi_observations(
    segments_gdf: gpd.GeoDataFrame,
    dem_slopes: dict[str, tuple[float, float]],
    raw_s2_dir: Path | None = None,
    *,
    s2_items: tuple[str, ...] = DEFAULT_S2_ITEMS,
    timeout_sec: float = 90.0,
) -> list[HazardObservation]:
    """Extract real Copernicus Sentinel-2 L2A corridor NDVI per M300 segment via PC TiTiler."""
    gdf_wgs = segments_gdf.to_crs("EPSG:4326")
    minx, miny, maxx, maxy = gdf_wgs.total_bounds
    bbox = (float(minx) - 0.02, float(miny) - 0.02, float(maxx) + 0.02, float(maxy) + 0.02)
    cache_dir = raw_s2_dir or Path("data/raw/sentinel2")

    with ThreadPoolExecutor(max_workers=len(s2_items)) as pool:
        tile_paths = list(
            pool.map(
                lambda iid: _fetch_s2_tile_crop(iid, bbox, cache_dir, timeout_sec=timeout_sec),
                s2_items,
            )
        )

    seg_ndvi_vals: dict[str, list[float]] = {str(sid): [] for sid in gdf_wgs["segment_id"]}
    seg_valid_frac: dict[str, list[float]] = {str(sid): [] for sid in gdf_wgs["segment_id"]}
    seg_acq_times: dict[str, list[datetime]] = {str(sid): [] for sid in gdf_wgs["segment_id"]}
    default_acq_ts = datetime(2025, 8, 30, 9, 20, 29, tzinfo=UTC)

    def _parse_s2_acq_time(item_id: str) -> datetime:
        parts = item_id.split("_")
        if len(parts) >= 3 and len(parts[2]) == 15 and "T" in parts[2]:
            return datetime.strptime(parts[2], "%Y%m%dT%H%M%S").replace(tzinfo=UTC)
        return default_acq_ts

    for item_id, tif_path in zip(s2_items, tile_paths, strict=True):
        tile_acq_ts = _parse_s2_acq_time(item_id)
        with rasterio.open(tif_path) as src:
            b04_arr = src.read(1)
            b08_arr = src.read(2)
            scl_arr = src.read(3)
            alpha_arr = src.read(4) if src.count >= 4 else np.ones_like(b04_arr)
            ndvi_tile = compute_s2_ndvi(b04_arr, b08_arr, scl_arr)
            ndvi_tile[alpha_arr == 0] = np.nan
            inv_tx = ~src.transform

            for _, row in gdf_wgs.iterrows():
                sid = str(row["segment_id"])
                px0, py0, px1, py1 = row.geometry.bounds
                pad = 0.0015  # ~150 m corridor pad in WGS84
                sc0, sr0 = inv_tx * (px0 - pad, py1 + pad)
                sc1, sr1 = inv_tx * (px1 + pad, py0 - pad)
                ic0 = max(0, int(math.floor(min(sc0, sc1))))
                ic1 = min(ndvi_tile.shape[1], int(math.ceil(max(sc0, sc1))))
                ir0 = max(0, int(math.floor(min(sr0, sr1))))
                ir1 = min(ndvi_tile.shape[0], int(math.ceil(max(sr0, sr1))))
                if ic1 <= ic0 or ir1 <= ir0:
                    continue
                sub = ndvi_tile[ir0:ir1, ic0:ic1]
                sub_alpha = alpha_arr[ir0:ir1, ic0:ic1]
                tile_pixels = int((sub_alpha > 0).sum())
                if tile_pixels == 0:
                    continue
                finite_vals = sub[np.isfinite(sub)]
                valid_frac = float(finite_vals.size) / float(tile_pixels)
                if finite_vals.size > 0 and valid_frac >= 0.3:
                    seg_ndvi_vals[sid].append(float(np.median(finite_vals)))
                    seg_valid_frac[sid].append(valid_frac)
                    seg_acq_times[sid].append(tile_acq_ts)

    observations: list[HazardObservation] = []
    for _, row in gdf_wgs.iterrows():
        sid = str(row["segment_id"])
        slope_deg, elev_m = dem_slopes.get(sid, (0.0, 0.0))
        if seg_ndvi_vals[sid]:
            ndvi_med = round(float(np.median(seg_ndvi_vals[sid])), 3)
            vfrac = float(np.mean(seg_valid_frac[sid]))
            conf = "HIGH" if vfrac >= 0.8 else ("MEDIUM" if vfrac >= 0.5 else "LOW")
            acq_ts = max(seg_acq_times[sid])
        else:
            ndvi_med = 0.0
            conf = "INSUFFICIENT"
            acq_ts = default_acq_ts

        observations.append(
            HazardObservation(
                segment_id=sid,
                hazard_type="VEGETATION_NDVI",
                value=ndvi_med,
                unit="NDVI",
                acq_time_utc=acq_ts,
                source="Copernicus Sentinel-2 L2A (SCL-masked) + DEM GLO-30 (CC BY 4.0)",
                confidence=conf,
                provenance="OBSERVED",
                notes=(
                    f"Corridor vegetation density context (DEM slope={slope_deg:.1f} deg, "
                    f"elev={elev_m:.0f} m). Context only — Sentinel-2 L2A does NOT detect "
                    "fallen trees in real time."
                ),
            )
        )
    return observations


def fetch_era5_precip_and_frost_observations(
    segments_gdf: gpd.GeoDataFrame,
    *,
    timeout_sec: float = 30.0,
) -> list[HazardObservation]:
    """Fetch real Open-Meteo / ECMWF ERA5-Land precipitation (May 2025) & frost (Feb 2025)."""
    zone_precip: dict[str, float] = {}
    zone_frost: dict[str, tuple[float, float]] = {}

    with httpx.Client(timeout=timeout_sec) as client:
        for zone_name, lat, lon, _ in M300_CLIMATE_ANCHORS:
            r_pr = client.get(
                OPEN_METEO_ARCHIVE_URL,
                params={
                    "latitude": lat,
                    "longitude": lon,
                    "start_date": PRECIP_START_DATE,
                    "end_date": PRECIP_END_DATE,
                    "daily": "precipitation_sum",
                    "timezone": "UTC",
                },
            )
            r_pr.raise_for_status()
            pr_vals = [float(v) for v in r_pr.json()["daily"]["precipitation_sum"] if v is not None]
            zone_precip[zone_name] = round(sum(pr_vals), 1)

            r_fr = client.get(
                OPEN_METEO_ARCHIVE_URL,
                params={
                    "latitude": lat,
                    "longitude": lon,
                    "start_date": FROST_START_DATE,
                    "end_date": FROST_END_DATE,
                    "daily": "temperature_2m_min,snowfall_sum",
                    "timezone": "UTC",
                },
            )
            r_fr.raise_for_status()
            daily_fr = r_fr.json()["daily"]
            tmin = min(float(v) for v in daily_fr["temperature_2m_min"] if v is not None)
            snow_cm = sum(float(v) for v in daily_fr["snowfall_sum"] if v is not None)
            zone_frost[zone_name] = (round(tmin, 1), round(snow_cm, 1))

    def _zone_for_station(from_st: str) -> str:
        for z_name, _, _, st_set in M300_CLIMATE_ANCHORS:
            if from_st in st_set:
                return z_name
        return "Brazi–Buftea"

    precip_ts = datetime(2025, 5, 28, 0, 0, 0, tzinfo=UTC)
    frost_ts = datetime(2025, 2, 21, 6, 0, 0, tzinfo=UTC)
    observations: list[HazardObservation] = []

    for _, row in segments_gdf.iterrows():
        sid = str(row["segment_id"])
        from_st = str(row["from_station"])
        zone = _zone_for_station(from_st)
        pr_72h = zone_precip[zone]
        tmin_c, snow_cm = zone_frost[zone]

        observations.append(
            HazardObservation(
                segment_id=sid,
                hazard_type="PRECIPITATION",
                value=pr_72h,
                unit="mm",
                acq_time_utc=precip_ts,
                source="ECMWF ERA5-Land / Open-Meteo Archive (CC BY 4.0)",
                confidence="HIGH",
                provenance="MODELED",
                notes=(
                    f"72-hour accumulated precipitation ({PRECIP_START_DATE} to {PRECIP_END_DATE}) "
                    f"at {zone} climate anchor; antecedent rainfall context for slope/drainage "
                    "inspection screening."
                ),
            )
        )
        observations.append(
            HazardObservation(
                segment_id=sid,
                hazard_type="FROST_SNOW",
                value=tmin_c,
                unit="°C",
                acq_time_utc=frost_ts,
                source="ECMWF ERA5-Land / Open-Meteo Archive (CC BY 4.0)",
                confidence="HIGH",
                provenance="MODELED",
                notes=(
                    f"Minimum 2 m air temperature during {FROST_START_DATE}–{FROST_END_DATE} cold "
                    f"snap at {zone} anchor (cumulative snowfall={snow_cm:.1f} cm); winter "
                    "freeze-thaw and tensile rail stress context."
                ),
            )
        )

    return observations


def fetch_emsc_seismic_observations(
    segments_gdf: gpd.GeoDataFrame,
    raw_cache_path: Path | None = None,
    *,
    timeout_sec: float = 30.0,
) -> list[HazardObservation]:
    """Query live EMSC-CSEM FDSN for regional Romania earthquakes and map to M300 segments."""
    resp = httpx.get(
        EMSC_FDSN_QUERY_URL,
        params={
            "format": "json",
            "minlat": 44.0,
            "maxlat": 46.5,
            "minlon": 24.5,
            "maxlon": 27.5,
            "minmagnitude": 3.5,
            "starttime": "2024-01-01",
            "endtime": "2026-11-25",
            "limit": 20,
            "orderby": "magnitude",
        },
        timeout=timeout_sec,
    )
    resp.raise_for_status()
    payload = resp.json()
    if raw_cache_path is not None:
        raw_cache_path.parent.mkdir(parents=True, exist_ok=True)
        raw_cache_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    features = payload.get("features", [])
    if not features:
        raise RuntimeError("EMSC-CSEM FDSN returned zero events for Romania query window")

    # Prefer the strongest genuine local-magnitude (ML) event so unit == "M_L" matches
    # AGENTS.md Guardrail 4 and P3/P4 screening rules without ever relabeling M_w as M_L.
    ml_features = [
        f for f in features if str(f.get("properties", {}).get("magtype", "")).upper() == "ML"
    ]
    selected = ml_features[0] if ml_features else features[0]
    top_props = selected["properties"]
    mag = round(float(top_props["mag"]), 1)
    mag_type_raw = str(top_props.get("magtype", "ML")).upper()
    unit_str = "M_w" if mag_type_raw == "MW" else ("M_L" if mag_type_raw == "ML" else mag_type_raw)
    ev_lat = float(top_props["lat"])
    ev_lon = float(top_props["lon"])
    depth_km = round(float(top_props.get("depth", 0.0)), 1)
    ev_time = datetime.fromisoformat(
        str(top_props["time"]).replace("Z", "+00:00")
    ).astimezone(UTC)
    ev_id = str(top_props.get("source_id") or selected.get("id", "EMSC"))
    region = str(top_props.get("flynn_region", "ROMANIA"))

    observations: list[HazardObservation] = []
    for _, row in segments_gdf.iterrows():
        sid = str(row["segment_id"])
        dist_km = _haversine_km(
            float(row["center_lat"]),
            float(row["center_lon"]),
            ev_lat,
            ev_lon,
        )
        conf = "HIGH" if dist_km <= 120.0 else "MEDIUM"
        observations.append(
            HazardObservation(
                segment_id=sid,
                hazard_type="SEISMIC_EMSC",
                value=mag,
                unit=unit_str,
                acq_time_utc=ev_time,
                source="EMSC-CSEM FDSN Event Web Service (CC BY 4.0)",
                confidence=conf,
                provenance="OBSERVED",
                notes=(
                    f"Event {ev_id} ({region}, {ev_lat:.3f}N {ev_lon:.3f}E, depth {depth_km} km, "
                    f"epicentral distance {dist_km:.1f} km from segment); logged independently "
                    "for post-event corridor inspection screening."
                ),
            )
        )
    return observations


def ingest_egms_insar_observations(
    segments_gdf: gpd.GeoDataFrame,
    dem_slopes: dict[str, tuple[float, float]],
    egms_raw_dir: Path,
    *,
    buffer_radius_m: float = 150.0,
) -> list[HazardObservation]:
    """Ingest local Copernicus EGMS L2b/L3 CSV ground motion (`mm/yr`) or emit honest INSUFFICIENT.

    Scientific Guardrail 4:
    - If local Copernicus EGMS CSV files (downloaded via EU Login into gitignored
      ``data/raw/egms/``) are present, computes median vertical velocity (``mm/yr``) within
      ``buffer_radius_m`` of each M300 segment in ``EPSG:3844``.
    - If no local EGMS CSV is available, NEVER fabricates velocity measurements — emits
      ``value=0.0`` with ``confidence="INSUFFICIENT"`` (transparently triggering the UI's
      ``"Missing observation"`` filter) while attaching real Copernicus DEM GLO-30 slope
      context and honest Predeal–Timișu de Sus May 28, 2025 post-event monitoring notes.
    """
    gdf_3844 = segments_gdf.to_crs(TARGET_METRIC_CRS)
    csv_files = sorted(egms_raw_dir.glob("*.csv")) if egms_raw_dir.exists() else []
    seg_velocities: dict[str, list[float]] = {str(sid): [] for sid in gdf_3844["segment_id"]}

    if csv_files:
        buffers = gdf_3844.geometry.buffer(buffer_radius_m)
        minx, miny, maxx, maxy = buffers.total_bounds
        to_3844_from_3035 = pyproj.Transformer.from_crs(
            "EPSG:3035", TARGET_METRIC_CRS, always_xy=True
        )
        to_3844_from_4326 = pyproj.Transformer.from_crs(
            "EPSG:4326", TARGET_METRIC_CRS, always_xy=True
        )
        for csv_path in csv_files:
            df_egms = pd.read_csv(csv_path, low_memory=False)
            cols_lower = {c.lower(): c for c in df_egms.columns}
            vel_col = cols_lower.get("mean_velocity") or cols_lower.get("velocity")
            if vel_col is None:
                continue
            if "easting" in cols_lower and "northing" in cols_lower:
                xs, ys = to_3844_from_3035.transform(
                    df_egms[cols_lower["easting"]].to_numpy(dtype=np.float64),
                    df_egms[cols_lower["northing"]].to_numpy(dtype=np.float64),
                )
            elif "longitude" in cols_lower and "latitude" in cols_lower:
                xs, ys = to_3844_from_4326.transform(
                    df_egms[cols_lower["longitude"]].to_numpy(dtype=np.float64),
                    df_egms[cols_lower["latitude"]].to_numpy(dtype=np.float64),
                )
            else:
                continue

            vels = pd.to_numeric(df_egms[vel_col], errors="coerce").to_numpy(dtype=np.float64)
            in_box = (
                np.isfinite(vels)
                & (xs >= minx)
                & (xs <= maxx)
                & (ys >= miny)
                & (ys <= maxy)
            )
            if not np.any(in_box):
                continue
            pts_gdf = gpd.GeoDataFrame(
                {"vel": vels[in_box]},
                geometry=gpd.points_from_xy(xs[in_box], ys[in_box]),
                crs=TARGET_METRIC_CRS,
            )
            buf_gdf = gpd.GeoDataFrame(
                {"segment_id": gdf_3844["segment_id"].values},
                geometry=buffers.values,
                crs=TARGET_METRIC_CRS,
            )
            joined = gpd.sjoin(pts_gdf, buf_gdf, how="inner", predicate="within")
            for sid, grp in joined.groupby("segment_id"):
                seg_velocities[str(sid)].extend(grp["vel"].tolist())

    acq_ts = datetime(2025, 5, 28, 0, 0, 0, tzinfo=UTC)
    observations: list[HazardObservation] = []

    for _, row in gdf_3844.iterrows():
        sid = str(row["segment_id"])
        leg = (str(row["from_station"]), str(row["to_station"]))
        slope_deg, elev_m = dem_slopes.get(sid, (0.0, 0.0))
        is_predeal_zone = leg in PREDEAL_CASE_STUDY_LEGS
        vels = seg_velocities[sid]

        if len(vels) >= 3:
            vel_med = round(float(np.median(vels)), 2)
            conf = "HIGH" if len(vels) >= 10 else "MEDIUM"
            case_note = (
                "Predeal–Timișu de Sus May 28, 2025 landslide corridor post-event monitoring "
                "context (NEVER claimed as retrospective prediction). "
                if is_predeal_zone
                else ""
            )
            note = (
                f"{case_note}Median EGMS vertical velocity from {len(vels)} scatterers within "
                f"{int(buffer_radius_m)} m; DEM GLO-30 slope={slope_deg:.1f} deg, "
                f"elev={elev_m:.0f} m."
            )
        else:
            vel_med = 0.0
            conf = "INSUFFICIENT"
            case_prefix = (
                "Predeal–Timișu de Sus May 28, 2025 landslide corridor monitoring context "
                "(post-event case study ONLY — NEVER claimed as retrospective prediction). "
                if is_predeal_zone
                else ""
            )
            note = (
                f"{case_prefix}Awaiting local Copernicus EGMS L3 CSV in data/raw/egms/ "
                "(requires EU Login); value=0.0 with confidence=INSUFFICIENT (no fabricated "
                f"InSAR velocity). Real DEM GLO-30 slope={slope_deg:.1f} deg, elev={elev_m:.0f} m."
            )

        observations.append(
            HazardObservation(
                segment_id=sid,
                hazard_type="EGMS_GROUND_MOTION",
                value=vel_med,
                unit="mm/yr",
                acq_time_utc=acq_ts,
                source="Copernicus EGMS InSAR (CC BY 4.0) + DEM GLO-30 Slope Context",
                confidence=conf,
                provenance="OBSERVED",
                notes=note,
            )
        )

    return observations


def build_m300_hazards_parquet(
    segments_parquet_path: Path,
    raw_dir: Path,
    output_parquet_path: Path,
) -> list[HazardObservation]:
    """Build all 5 independent physical hazard layers for Corridor M300 and write Parquet."""
    segments_gdf = gpd.read_parquet(segments_parquet_path)
    if segments_gdf.crs is None:
        segments_gdf = segments_gdf.set_crs(TARGET_METRIC_CRS)

    dem_slopes = compute_corridor_dem_slopes(segments_gdf)
    egms_obs = ingest_egms_insar_observations(
        segments_gdf, dem_slopes, raw_dir / "egms"
    )
    meteo_obs = fetch_era5_precip_and_frost_observations(segments_gdf)
    ndvi_obs = fetch_s2_ndvi_observations(
        segments_gdf, dem_slopes, raw_s2_dir=raw_dir / "sentinel2"
    )
    seismic_obs = fetch_emsc_seismic_observations(
        segments_gdf, raw_cache_path=raw_dir / "emsc_romania_events.json"
    )

    all_obs: list[HazardObservation] = [*egms_obs, *meteo_obs, *ndvi_obs, *seismic_obs]
    # Validate every single record against frozen contracts.schemas.HazardObservation
    records = [HazardObservation.model_validate(o).model_dump(mode="python") for o in all_obs]
    df = pd.DataFrame(records)
    output_parquet_path.parent.mkdir(parents=True, exist_ok=True)
    df.to_parquet(output_parquet_path, index=False)
    return all_obs


if __name__ == "__main__":
    out_path = Path("data/processed/hazards_m300.parquet")
    obs = build_m300_hazards_parquet(
        segments_parquet_path=Path("data/processed/segments_m300.parquet"),
        raw_dir=Path("data/raw"),
        output_parquet_path=out_path,
    )
    print(f"Generated {len(obs)} independent HazardObservation rows -> {out_path}")
