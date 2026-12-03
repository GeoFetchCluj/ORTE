"""Multi-Scale National Romania Overview Assets (`D-46` — Step 2A).

Station Owner: P2 (P2_David)

Generates the three offline national-zoom (`zoom < 8.5`) artifacts consumed by
P3 (`backend/internal_api/multiscale.py`) and P4 (`frontend/internal/`):
1. `data/processed/s3_romania_backdrop.png`:
   Cloud-transparent RGBA PNG pre-rendered from our committed 1 km Sentinel-3A
   SLSTR L2 LST Parquet (`data/processed/s3_romania_backdrop.parquet`), warped
   via nearest-neighbor resampling into Web Mercator (`EPSG:3857`) matching the
   exact WGS84 bounding box so MapLibre GL JS `image` sources align cleanly.
   Cloud-masked land cells stay strictly transparent (alpha = 0, NEVER interpolated).
2. `data/processed/s3_romania_backdrop_meta.json`:
   Validated `contracts.schemas.Sentinel3BackdropMeta` JSON (`native_resolution_m == 1000`,
   exact `bounds_wgs84`, valid/cloud-masked cell counts, `OBSERVED` provenance).
3. `data/processed/romania_rail_network.geojson`:
   Compact simplified full-Romania OSM mainline + branch railway network
   (`ODbL-1.0`, `EPSG:4326`, simplified at 250 m in `EPSG:3844`) cached via
   gitignored `data/raw/osm_romania_rail.json`.
"""

from __future__ import annotations

import hashlib
import json
import math
import struct
import zlib
from collections import defaultdict
from pathlib import Path
from typing import Any

import geopandas as gpd
import httpx
import numpy as np
import pyarrow.parquet as pq
import pyproj
from rasterio.crs import CRS
from rasterio.transform import from_bounds
from rasterio.warp import Resampling, reproject
from shapely.geometry import LineString, MultiLineString, box
from shapely.ops import linemerge

from contracts.schemas import Sentinel3BackdropMeta

TARGET_METRIC_CRS: str = "EPSG:3844"
WEB_MERCATOR_CRS: str = "EPSG:3857"
WGS84_CRS: str = "EPSG:4326"
S3_CELL_SIZE_M: float = 1000.0
S3_CELL_HALF_M: float = 500.0
BOUNDS_DECIMALS: int = 4

# Perceptually clear thermal ramp across Romania's summer LST span (22°C -> 52°C)
THERMAL_COLOR_STOPS: tuple[tuple[float, tuple[int, int, int]], ...] = (
    (22.0, (37, 99, 235)),  # alpine cool blue
    (29.0, (20, 184, 166)),  # foothill cyan-teal
    (35.0, (250, 204, 21)),  # warm gold
    (41.0, (249, 115, 22)),  # heatwave orange
    (46.0, (220, 38, 38)),  # severe red
    (52.0, (127, 29, 29)),  # extreme crimson
)
VALID_PIXEL_ALPHA: int = 190

OVERPASS_ENDPOINTS: tuple[str, ...] = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
)

ROMANIA_RAIL_OVERPASS_QUERY: str = """
[out:json][timeout:120];
area["ISO3166-1"="RO"][admin_level=2]->.ro;
way["railway"="rail"]["usage"~"^(main|branch)$"][!"service"](area.ro);
out body;
>;
out skel qt;
""".strip()


def _outward_bounds(
    bounds: tuple[float, float, float, float],
    decimals: int = BOUNDS_DECIMALS,
) -> tuple[float, float, float, float]:
    """Round (west, south, east, north) outward to match P3 `multiscale.py`."""
    scale = 10**decimals
    west, south, east, north = bounds
    return (
        math.floor(west * scale) / scale,
        math.floor(south * scale) / scale,
        math.ceil(east * scale) / scale,
        math.ceil(north * scale) / scale,
    )


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    """Pack a single PNG chunk with big-endian length and CRC32."""
    body = chunk_type + data
    return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)


def encode_rgba_png(rgba: np.ndarray) -> bytes:
    """Encode an (H, W, 4) uint8 RGBA array into a valid zlib-compressed PNG byte string."""
    if rgba.ndim != 3 or rgba.shape[2] != 4 or rgba.dtype != np.uint8:
        raise ValueError(f"Expected (H, W, 4) uint8 array, got shape={rgba.shape} {rgba.dtype}")
    height, width, _ = rgba.shape
    # Prepend filter byte 0 (None) to each scanline
    raw_rows = np.concatenate(
        [np.zeros((height, 1), dtype=np.uint8), rgba.reshape(height, width * 4)],
        axis=1,
    )
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(raw_rows.tobytes(), level=9)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"IEND", b"")
    )


def _colorize_lst_to_rgba(
    lst_grid: np.ndarray,
    *,
    alpha_valid: int = VALID_PIXEL_ALPHA,
) -> np.ndarray:
    """Map float32 Celsius grid to (H, W, 4) uint8 RGBA with NaN -> transparent (alpha=0)."""
    height, width = lst_grid.shape
    rgba = np.zeros((height, width, 4), dtype=np.uint8)
    valid_mask = np.isfinite(lst_grid)
    if not np.any(valid_mask):
        return rgba

    vals = lst_grid[valid_mask].astype(np.float64)
    stop_t = np.array([s[0] for s in THERMAL_COLOR_STOPS], dtype=np.float64)
    stop_r = np.array([s[1][0] for s in THERMAL_COLOR_STOPS], dtype=np.float64)
    stop_g = np.array([s[1][1] for s in THERMAL_COLOR_STOPS], dtype=np.float64)
    stop_b = np.array([s[1][2] for s in THERMAL_COLOR_STOPS], dtype=np.float64)

    r_chan = np.clip(np.interp(vals, stop_t, stop_r), 0, 255).astype(np.uint8)
    g_chan = np.clip(np.interp(vals, stop_t, stop_g), 0, 255).astype(np.uint8)
    b_chan = np.clip(np.interp(vals, stop_t, stop_b), 0, 255).astype(np.uint8)

    rgba[valid_mask, 0] = r_chan
    rgba[valid_mask, 1] = g_chan
    rgba[valid_mask, 2] = b_chan
    rgba[valid_mask, 3] = np.uint8(alpha_valid)
    return rgba


def render_s3_backdrop_png_and_meta(
    backdrop_parquet_path: Path = Path("data/processed/s3_romania_backdrop.parquet"),
    output_png_path: Path = Path("data/processed/s3_romania_backdrop.png"),
    output_meta_path: Path = Path("data/processed/s3_romania_backdrop_meta.json"),
    *,
    png_width: int = 960,
) -> Sentinel3BackdropMeta:
    """Render cloud-transparent RGBA PNG + matching `Sentinel3BackdropMeta` from 1 km S3 Parquet."""
    frame = pq.read_table(
        backdrop_parquet_path,
        columns=[
            "x_3844",
            "y_3844",
            "lst_c",
            "is_cloud_masked",
            "scene_id",
            "native_resolution_m",
            "pass_type",
            "acq_time_utc",
        ],
    ).to_pandas()

    for col in ("scene_id", "pass_type", "acq_time_utc", "native_resolution_m"):
        if frame[col].nunique() != 1:
            raise ValueError(f"Backdrop Parquet must hold a single {col}; refusing to mix scenes")

    valid = frame[~frame["is_cloud_masked"] & frame["lst_c"].notna()]
    if valid.empty:
        raise ValueError("Backdrop Parquet contains zero valid LST cells")

    x_min = float(frame["x_3844"].min())
    x_max = float(frame["x_3844"].max())
    y_min = float(frame["y_3844"].min())
    y_max = float(frame["y_3844"].max())

    # Build contiguous native 1 km EPSG:3844 float32 grid (NaN for cloud-masked & outside RO)
    src_width = int(round((x_max - x_min) / S3_CELL_SIZE_M)) + 1
    src_height = int(round((y_max - y_min) / S3_CELL_SIZE_M)) + 1
    src_grid = np.full((src_height, src_width), np.nan, dtype=np.float32)

    valid_cols = np.rint((valid["x_3844"].to_numpy(dtype=np.float64) - x_min) / S3_CELL_SIZE_M)
    valid_rows = np.rint((y_max - valid["y_3844"].to_numpy(dtype=np.float64)) / S3_CELL_SIZE_M)
    src_grid[valid_rows.astype(np.int64), valid_cols.astype(np.int64)] = valid["lst_c"].to_numpy(
        dtype=np.float32
    )

    src_transform = from_bounds(
        x_min - S3_CELL_HALF_M,
        y_min - S3_CELL_HALF_M,
        x_max + S3_CELL_HALF_M,
        y_max + S3_CELL_HALF_M,
        src_width,
        src_height,
    )

    # Compute outward-rounded WGS84 bounds matching P3 multiscale.py exactly
    extent_3844 = box(
        x_min - S3_CELL_HALF_M,
        y_min - S3_CELL_HALF_M,
        x_max + S3_CELL_HALF_M,
        y_max + S3_CELL_HALF_M,
    )
    wgs_series = gpd.GeoSeries([extent_3844], crs=TARGET_METRIC_CRS).segmentize(1000.0).to_crs(
        WGS84_CRS
    )
    west, south, east, north = _outward_bounds(tuple(float(v) for v in wgs_series.total_bounds))

    # Warp onto Web Mercator (EPSG:3857) bounded by the exact WGS84 corners so MapLibre GL JS
    # `image` sources stretch linearly in Mercator space with zero latitude distortion.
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

    rgba = _colorize_lst_to_rgba(dst_grid)
    png_bytes = encode_rgba_png(rgba)

    first = frame.iloc[0]
    meta = Sentinel3BackdropMeta(
        scene_id=str(first["scene_id"]),
        native_resolution_m=int(first["native_resolution_m"]),
        pass_type=str(first["pass_type"]),  # type: ignore[arg-type]
        acq_time_utc=first["acq_time_utc"].to_pydatetime(),
        bounds_wgs84=(west, south, east, north),
        lst_min_c=round(float(valid["lst_c"].min()), 2),
        lst_max_c=round(float(valid["lst_c"].max()), 2),
        valid_cells=int(len(valid)),
        cloud_masked_cells=int(len(frame) - len(valid)),
    )

    output_png_path.parent.mkdir(parents=True, exist_ok=True)
    output_png_path.write_bytes(png_bytes)
    output_meta_path.write_text(meta.model_dump_json(indent=2) + "\n", encoding="utf-8")
    return meta


def fetch_romania_rail_overpass(
    raw_cache_path: Path = Path("data/raw/osm_romania_rail.json"),
    *,
    timeout_sec: float = 150.0,
) -> dict[str, Any]:
    """Fetch full-Romania OSM mainline+branch railway ways via Overpass API (cached locally)."""
    if raw_cache_path.exists():
        return json.loads(raw_cache_path.read_text(encoding="utf-8"))

    last_err: Exception | None = None
    for endpoint in OVERPASS_ENDPOINTS:
        try:
            resp = httpx.post(
                endpoint,
                data={"data": ROMANIA_RAIL_OVERPASS_QUERY},
                headers={"User-Agent": "ORTE-ROSPIN-2026/1.0 (educational railway resilience)"},
                timeout=timeout_sec,
            )
            resp.raise_for_status()
            payload = resp.json()
            if payload.get("elements"):
                raw_cache_path.parent.mkdir(parents=True, exist_ok=True)
                raw_cache_path.write_text(json.dumps(payload), encoding="utf-8")
                return payload
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            continue
    raise RuntimeError(f"All Overpass endpoints failed for Romania rail query: {last_err}")


def _round_coords(coords: Any, decimals: int = 4) -> list[list[float]]:
    return [[round(float(x), decimals), round(float(y), decimals)] for x, y in coords]


def export_romania_rail_network_geojson(
    raw_cache_path: Path = Path("data/raw/osm_romania_rail.json"),
    output_geojson_path: Path = Path("data/processed/romania_rail_network.geojson"),
    *,
    simplify_tolerance_m: float = 250.0,
    min_line_length_m: float = 500.0,
) -> dict[str, Any]:
    """Build compact simplified full-Romania OSM rail GeoJSON (`ODbL-1.0`, `EPSG:4326`)."""
    payload = fetch_romania_rail_overpass(raw_cache_path=raw_cache_path)
    nodes: dict[int, tuple[float, float]] = {}
    grouped_lines: dict[tuple[str, str, str], list[LineString]] = defaultdict(list)

    for el in payload.get("elements", []):
        if el.get("type") == "node":
            nodes[int(el["id"])] = (float(el["lon"]), float(el["lat"]))

    for el in payload.get("elements", []):
        if el.get("type") != "way":
            continue
        tags = el.get("tags", {})
        if tags.get("railway") != "rail" or "service" in tags:
            continue
        usage = str(tags.get("usage", "branch"))
        if usage not in {"main", "branch"}:
            continue
        electrified = "yes" if tags.get("electrified") in {"contact_line", "yes", "rail"} else "no"
        ref = str(tags.get("ref", "")).strip()
        pts = [nodes[nid] for nid in el.get("nodes", []) if nid in nodes]
        if len(pts) >= 2:
            grouped_lines[(usage, electrified, ref)].append(LineString(pts))

    if not grouped_lines:
        raise RuntimeError("No valid Romania railway LineStrings parsed from Overpass payload")

    # Merge connected OSM ways per (usage, electrified, ref), simplify in EPSG:3844, return WGS84
    to_3844 = pyproj.Transformer.from_crs(WGS84_CRS, TARGET_METRIC_CRS, always_xy=True).transform
    to_wgs = pyproj.Transformer.from_crs(TARGET_METRIC_CRS, WGS84_CRS, always_xy=True).transform

    features: list[dict[str, Any]] = []
    total_km = 0.0

    for (usage, electrified, ref), lines in sorted(grouped_lines.items()):
        merged = linemerge(lines)
        parts: list[LineString]
        if isinstance(merged, LineString):
            parts = [merged]
        elif isinstance(merged, MultiLineString):
            parts = list(merged.geoms)
        else:
            parts = lines

        for line in parts:
            xs, ys = zip(*line.coords, strict=True)
            mx, my = to_3844(xs, ys)
            line_3844 = LineString(zip(mx, my, strict=True))
            if line_3844.length < min_line_length_m:
                continue
            total_km += line_3844.length / 1000.0
            simp_3844 = line_3844.simplify(simplify_tolerance_m, preserve_topology=True)
            sx, sy = zip(*simp_3844.coords, strict=True)
            wx, wy = to_wgs(sx, sy)
            coords = _round_coords(zip(wx, wy, strict=True), decimals=4)
            if len(coords) < 2:
                continue
            props: dict[str, Any] = {
                "usage": usage,
                "electrified": electrified == "yes",
                "license": "ODbL-1.0",
                "provenance": "OBSERVED",
            }
            if ref:
                props["ref"] = ref
            features.append(
                {
                    "type": "Feature",
                    "properties": props,
                    "geometry": {"type": "LineString", "coordinates": coords},
                }
            )

    collection: dict[str, Any] = {
        "type": "FeatureCollection",
        "name": "romania_rail_network_national_overview",
        "source": "OpenStreetMap railway=rail usage=main|branch (!service), simplified 250 m",
        "license": "ODbL-1.0",
        "provenance": "OBSERVED",
        "approx_network_km": round(total_km, 1),
        "features": features,
    }

    output_geojson_path.parent.mkdir(parents=True, exist_ok=True)
    output_geojson_path.write_text(
        json.dumps(collection, separators=(",", ":"), ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return collection


if __name__ == "__main__":
    meta = render_s3_backdrop_png_and_meta()
    png_path = Path("data/processed/s3_romania_backdrop.png")
    meta_path = Path("data/processed/s3_romania_backdrop_meta.json")
    print(
        f"Rendered S3 RGBA PNG -> {png_path} ({png_path.stat().st_size} B, "
        f"sha256={hashlib.sha256(png_path.read_bytes()).hexdigest()[:12]}…) + "
        f"{meta_path} (valid_cells={meta.valid_cells}, bounds={meta.bounds_wgs84})"
    )

    geojson = export_romania_rail_network_geojson()
    gj_path = Path("data/processed/romania_rail_network.geojson")
    print(
        f"Exported Romania rail GeoJSON -> {gj_path} ({gj_path.stat().st_size} B, "
        f"features={len(geojson['features'])}, approx_km={geojson['approx_network_km']}, "
        f"sha256={hashlib.sha256(gj_path.read_bytes()).hexdigest()[:12]}…)"
    )
