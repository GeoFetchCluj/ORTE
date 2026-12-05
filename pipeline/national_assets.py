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
from rasterio.features import geometry_mask
from rasterio.transform import from_bounds
from rasterio.warp import Resampling, reproject
from scipy.spatial import cKDTree
from shapely.geometry import LineString, MultiLineString, box, mapping, shape
from shapely.ops import linemerge, substring
from shapely.ops import transform as shapely_transform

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
    border_geojson_path: Path = Path("data/processed/romania_border.geojson"),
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

    # Build contiguous native 1 km EPSG:3844 float32 grid using exact cKDTree nearest-neighbor
    # across ALL Sentinel-3 swath cells (valid AND cloud-masked). Cloud-masked cells carry NaN
    # inside the tree so clouds stay strictly transparent (NEVER interpolated across clouds),
    # while eliminating the Moire diagonal scanline gaps caused by the rotated S3 orbital swath.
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

    # Clip strictly to Romania's official national silhouette (CC-BY-3.0 geoBoundaries ROU ADM0)
    # so neighboring countries stay completely transparent (alpha=0) while clouds inside Romania
    # also stay strictly transparent.
    if border_geojson_path.exists():
        border_gj = json.loads(border_geojson_path.read_text(encoding="utf-8"))
        merc_geoms = [
            mapping(shapely_transform(to_merc.transform, shape(f["geometry"])))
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


# Major Romanian CFR railway junctions / cities for human-readable macro rail tooltips (WGS84)
ROMANIA_RAIL_HUBS: tuple[tuple[str, float, float], ...] = (
    ("București Nord", 26.0742, 44.4468),
    ("Buftea", 25.9488, 44.5681),
    ("Brazi", 26.0165, 44.8425),
    ("Ploiești", 26.0064, 44.9367),
    ("Câmpina", 25.7367, 45.1286),
    ("Sinaia", 25.5528, 45.3519),
    ("Predeal", 25.5764, 45.5050),
    ("Brașov", 25.6137, 45.6610),
    ("Lehliu", 26.8542, 44.4394),
    ("Fetești", 27.8261, 44.4150),
    ("Medgidia", 28.2614, 44.2503),
    ("Constanța", 28.6317, 44.1694),
    ("Mangalia", 28.5736, 43.8172),
    ("Tulcea", 28.8025, 45.1789),
    ("Buzău", 26.8267, 45.1419),
    ("Focșani", 27.1869, 45.6967),
    ("Tecuci", 27.4281, 45.8453),
    ("Galați", 28.0592, 45.4422),
    ("Brăila", 27.9575, 45.2719),
    ("Bacău", 26.8992, 46.5656),
    ("Roman", 26.9244, 46.9267),
    ("Pașcani", 26.7278, 47.2508),
    ("Iași", 27.5697, 47.1661),
    ("Bârlad", 27.6744, 46.2286),
    ("Vaslui", 27.7289, 46.6383),
    ("Suceava", 26.2692, 47.6694),
    ("Botoșani", 26.6639, 47.7486),
    ("Cluj-Napoca", 23.5861, 46.7844),
    ("Dej", 23.8806, 47.1456),
    ("Bistrița", 24.4961, 47.1292),
    ("Târgu Mureș", 24.5444, 46.5356),
    ("Sighișoara", 24.7917, 46.2244),
    ("Mediaș", 24.3508, 46.1667),
    ("Sibiu", 24.1608, 45.7994),
    ("Alba Iulia", 23.5825, 46.0628),
    ("Simeria", 23.0114, 45.8506),
    ("Deva", 22.9125, 45.8819),
    ("Petroșani", 23.3683, 45.4125),
    ("Arad", 21.3264, 46.1897),
    ("Timișoara Nord", 21.2078, 45.7508),
    ("Lugoj", 21.9039, 45.6897),
    ("Caransebeș", 22.2122, 45.4192),
    ("Drobeta-Turnu Severin", 22.6553, 44.6231),
    ("Filiași", 23.5194, 44.5533),
    ("Târgu Jiu", 23.2747, 45.0394),
    ("Craiova", 23.8106, 44.3278),
    ("Slatina", 24.3653, 44.4314),
    ("Pitești", 24.8781, 44.8489),
    ("Roșiori Nord", 24.9856, 44.1194),
    ("Alexandria", 25.3314, 43.9722),
    ("Giurgiu", 25.9694, 43.8969),
    ("Râmnicu Vâlcea", 24.3686, 45.0956),
    ("Sfântu Gheorghe", 25.7969, 45.8622),
    ("Miercurea Ciuc", 25.7950, 46.3600),
    ("Oradea", 21.9383, 47.0714),
    ("Satu Mare", 22.8858, 47.7986),
    ("Baia Mare", 23.5536, 47.6514),
)

MAX_MACRO_SEGMENT_M: float = 4000.0
SAMPLE_STEP_M: float = 500.0
MIN_VALID_COVERAGE_PCT: float = 50.0


def enrich_romania_rail_network_with_s3(
    geojson_path: Path = Path("data/processed/romania_rail_network.geojson"),
    backdrop_parquet_path: Path = Path("data/processed/s3_romania_backdrop.parquet"),
    m300_segments_path: Path = Path("data/processed/segments_m300.parquet"),
    *,
    max_segment_m: float = MAX_MACRO_SEGMENT_M,
) -> dict[str, Any]:
    """Chunk national OSM railways into ~4 km clickable macro segments with 1 km S3 LST (`D-56`).

    Strictly enforces Guardrail 1:
    - Native resolution is explicitly reported as ``1000`` m (Sentinel-3 SLSTR).
    - Every macro segment with ``valid_coverage_pct < 50.0`` sets ``s3_lst_c = None`` and
      ``thermal_status = "INSUFFICIENT"`` (renders GRAY; never fabricated over clouds).
    - Reports ``OBSERVED`` 1 km corridor surface LST only (never pretends LST is rail steel temp).
    """
    raw = json.loads(geojson_path.read_text(encoding="utf-8"))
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

    first = frame.iloc[0]
    s3_scene_id = str(first["scene_id"])
    s3_pass_type = str(first["pass_type"])
    s3_native_res_m = int(first["native_resolution_m"])
    s3_acq_iso = first["acq_time_utc"].to_pydatetime().isoformat().replace("+00:00", "Z")

    # Build cKDTree across ALL S3 cells (valid + cloud-masked) so cloud-masked cells stay NaN.
    s3_xy = frame[["x_3844", "y_3844"]].to_numpy(dtype=np.float64)
    s3_lst_arr = np.where(
        frame["is_cloud_masked"].to_numpy(dtype=bool) | frame["lst_c"].isna().to_numpy(dtype=bool),
        np.nan,
        frame["lst_c"].to_numpy(dtype=np.float32),
    ).astype(np.float32)
    s3_tree = cKDTree(s3_xy)

    to_3844 = pyproj.Transformer.from_crs(WGS84_CRS, TARGET_METRIC_CRS, always_xy=True).transform
    to_wgs = pyproj.Transformer.from_crs(TARGET_METRIC_CRS, WGS84_CRS, always_xy=True).transform

    # Build hub cKDTree in EPSG:3844 for instant nearest-city attribution
    hub_names = [h[0] for h in ROMANIA_RAIL_HUBS]
    hub_x, hub_y = to_3844([h[1] for h in ROMANIA_RAIL_HUBS], [h[2] for h in ROMANIA_RAIL_HUBS])
    hub_tree = cKDTree(np.column_stack([hub_x, hub_y]))

    # Build M300 segment midpoint tree (if present) to tag tracks overlapping deep 100 m corridors
    m300_tree: cKDTree | None = None
    if m300_segments_path.exists():
        m300_df = pq.read_table(
            m300_segments_path, columns=["center_lon", "center_lat"]
        ).to_pandas()
        m_x, m_y = to_3844(m300_df["center_lon"].to_numpy(), m300_df["center_lat"].to_numpy())
        m300_tree = cKDTree(np.column_stack([m_x, m_y]))

    out_features: list[dict[str, Any]] = []
    valid_lsts: list[float] = []
    total_km = 0.0
    seq = 0

    for feat in raw.get("features", []):
        geom = feat.get("geometry") or {}
        if geom.get("type") != "LineString":
            continue
        coords_raw = geom.get("coordinates") or []
        if len(coords_raw) < 2:
            continue
        props_in = feat.get("properties") or {}
        usage = str(props_in.get("usage", "branch"))
        electrified = bool(props_in.get("electrified", False))
        ref = str(props_in.get("ref", "")).strip()

        xs, ys = zip(*coords_raw, strict=True)
        mx, my = to_3844(xs, ys)
        line_3844 = LineString(zip(mx, my, strict=True))
        length_m = float(line_3844.length)
        if length_m < 250.0:
            continue

        n_parts = max(1, int(math.ceil(length_m / max_segment_m)))
        step_m = length_m / n_parts

        for part_idx in range(n_parts):
            d0 = part_idx * step_m
            d1 = length_m if part_idx == n_parts - 1 else (part_idx + 1) * step_m
            sub = substring(line_3844, d0, d1)
            if not isinstance(sub, LineString) or sub.length < 150.0:
                continue

            sub_len_m = float(sub.length)
            total_km += sub_len_m / 1000.0

            # Sample evenly every 500 m along the macro segment (minimum 3 points)
            n_samples = max(3, int(math.ceil(sub_len_m / SAMPLE_STEP_M)) + 1)
            sample_dists = np.linspace(0.0, sub_len_m, n_samples)
            sample_pts = np.array(
                [(p.x, p.y) for p in (sub.interpolate(float(d)) for d in sample_dists)],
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

            mid = sub.interpolate(0.5, normalized=True)
            hub_dist_m, hub_idx = hub_tree.query([mid.x, mid.y])
            hub_km = round(float(hub_dist_m) / 1000.0)
            hub_name = hub_names[int(hub_idx)]
            nearest_hub = hub_name if hub_km <= 2 else f"{hub_name} ({hub_km} km)"

            deep_corridor_id: str | None = None
            if m300_tree is not None:
                m_dist, _ = m300_tree.query([mid.x, mid.y])
                if float(m_dist) <= 1200.0:
                    deep_corridor_id = "M300"

            sx, sy = zip(*sub.coords, strict=True)
            wx, wy = to_wgs(sx, sy)
            out_coords = _round_coords(zip(wx, wy, strict=True), decimals=4)
            if len(out_coords) < 2:
                continue

            seq += 1
            seg_props: dict[str, Any] = {
                "macro_id": f"RO_RAIL_{seq:04d}",
                "usage": usage,
                "electrified": electrified,
                "length_km": round(sub_len_m / 1000.0, 2),
                "nearest_hub": nearest_hub,
                "s3_lst_c": s3_lst_c,
                "valid_coverage_pct": valid_cov_pct,
                "is_cloud_masked": is_cloud_masked,
                "thermal_status": thermal_status,
                "native_resolution_m": s3_native_res_m,
                "source_sensor": "SENTINEL3_SLSTR",
                "acq_time_utc": s3_acq_iso,
                "provenance": "OBSERVED",
            }
            if ref:
                seg_props["ref"] = ref
            if deep_corridor_id is not None:
                seg_props["deep_corridor_id"] = deep_corridor_id

            out_features.append(
                {
                    "type": "Feature",
                    "properties": seg_props,
                    "geometry": {"type": "LineString", "coordinates": out_coords},
                }
            )

    if not valid_lsts:
        raise RuntimeError("No valid Sentinel-3 LST samples matched Romania rail network")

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
        "name": "romania_rail_network_national_overview",
        "source": (
            "OpenStreetMap railway=rail usage=main|branch (!service), ~4 km macro segments "
            "enriched with Copernicus Sentinel-3A SLSTR 1 km native LST (D-56)"
        ),
        "license": "ODbL-1.0 / Copernicus Open",
        "provenance": "OBSERVED",
        "approx_network_km": round(total_km, 1),
        "s3_scene_id": s3_scene_id,
        "s3_pass_type": s3_pass_type,
        "s3_acq_time_utc": s3_acq_iso,
        "s3_native_resolution_m": s3_native_res_m,
        "national_rail_median_lst_c": national_median_lst_c,
        "lst_min_c": round(float(min(valid_lsts)), 2),
        "lst_max_c": round(float(max(valid_lsts)), 2),
        "valid_segments": valid_count,
        "cloud_masked_segments": cloud_count,
        "features": out_features,
    }

    geojson_path.parent.mkdir(parents=True, exist_ok=True)
    geojson_path.write_text(
        json.dumps(collection, separators=(",", ":"), ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return collection


if __name__ == "__main__":
    meta = render_s3_backdrop_png_and_meta()
    png_path = Path("data/processed/s3_romania_backdrop.png")
    meta_path = Path("data/processed/s3_romania_backdrop_meta.json")
    print(
        f"Rendered de-striped S3 RGBA PNG -> {png_path} ({png_path.stat().st_size} B, "
        f"sha256={hashlib.sha256(png_path.read_bytes()).hexdigest()[:12]}…) + "
        f"{meta_path} (valid_cells={meta.valid_cells}, bounds={meta.bounds_wgs84})"
    )

    raw_osm_cache = Path("data/raw/osm_romania_rail.json")
    gj_path = Path("data/processed/romania_rail_network.geojson")
    if raw_osm_cache.exists():
        export_romania_rail_network_geojson(
            raw_cache_path=raw_osm_cache, output_geojson_path=gj_path
        )
    geojson = enrich_romania_rail_network_with_s3(geojson_path=gj_path)
    print(
        f"Enriched Romania rail thermal GeoJSON -> {gj_path} ({gj_path.stat().st_size} B, "
        f"features={len(geojson['features'])}, valid={geojson['valid_segments']}, "
        f"gray={geojson['cloud_masked_segments']}, approx_km={geojson['approx_network_km']}, "
        f"median={geojson['national_rail_median_lst_c']}°C, "
        f"range={geojson['lst_min_c']}..{geojson['lst_max_c']}°C)"
    )
