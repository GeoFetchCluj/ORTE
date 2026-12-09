"""Multi-Scale Deep Corridors M800 & M500 ETL Pipeline (`D-46` — Step 2B).

Station Owner: P2 (P2_David)

Generates all 6 offline Parquet artifacts for the two new deep 100 m corridors
alongside M300:
- Corridor M800 (București Nord – Lehliu – Fetești – Medgidia – Constanța,
  160 km/h Bărăgan plain & Dobrogea summer heatwave corridor; anchor train IR 1581):
    * `data/processed/segments_m800.parquet`
    * `data/processed/thermal_obs_m800.parquet`
    * `data/processed/hazards_m800.parquet`
- Corridor M500 (București Nord – Ploiești Sud – Buzău – Focșani,
  Vrancea seismic + eastern Wallachian plain corridor; anchor train IR 1661):
    * `data/processed/segments_m500.parquet`
    * `data/processed/thermal_obs_m500.parquet`
    * `data/processed/hazards_m500.parquet`

Enforces every AGENTS.md Guardrail (1–5) identically to M300 by reusing audited
functions from `pipeline/eo_open.py`, `pipeline/rail_physics.py`, and
`pipeline/hazards.py` without modifying any M300 artifact.
"""

from __future__ import annotations

import argparse
import heapq
import json
import math
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import geopandas as gpd
import httpx
import numpy as np
import pandas as pd
import pyproj
import rasterio
from rasterio.warp import transform_bounds
from rasterio.windows import Window
from rasterio.windows import from_bounds as window_from_bounds
from shapely.geometry import LineString, Point
from shapely.ops import substring

from contracts.schemas import HazardObservation, RailSegment, SegmentThermalObservation
from pipeline.eo_open import (
    LANDSAT9_DELIVERED_GRID_M,
    LANDSAT9_NATIVE_RESOLUTION_M,
    PLANETARY_COMPUTER_STAC_URL,
    TARGET_METRIC_CRS,
    aggregate_segment_thermal_observations,
    fetch_landsat9_corridor_scene,
    fetch_open_meteo_era5_hourly,
    write_thermal_observations_parquet,
)
from pipeline.hazards import (
    FROST_END_DATE,
    FROST_START_DATE,
    OPEN_METEO_ARCHIVE_URL,
    PRECIP_END_DATE,
    PRECIP_START_DATE,
    _fetch_s2_tile_crop,
    _haversine_km,
    compute_corridor_dem_slopes,
    compute_s2_ndvi,
    fetch_emsc_seismic_observations,
)
from pipeline.rail_network import (
    CorridorStation,
    _compute_segment_baseline_speed,
    _parse_maxspeed_kmh,
)
from pipeline.s3_backdrop import (
    PC_USER_AGENT,
    request_with_retry,
    sign_planetary_computer_href,
)

# ---------------------------------------------------------------------------
# Canonical OSM Station Lists (aligned with CFR IR 1581 on M800 & IR 1661 on M500)
# Coordinates sourced from official OSM railway=station|halt nodes (ODbL-1.0).
# ---------------------------------------------------------------------------

M800_STATIONS: tuple[CorridorStation, ...] = (
    CorridorStation("București Nord", 44.446739, 26.073843),
    CorridorStation("București Băneasa", 44.485098, 26.074074),
    CorridorStation("Pantelimon", 44.478064, 26.191860),
    CorridorStation("Brănești", 44.458076, 26.357892),
    CorridorStation("Fundulea", 44.451090, 26.511313),
    CorridorStation("Sărulești", 44.444866, 26.654708),
    CorridorStation("Lehliu", 44.438026, 26.857839),
    CorridorStation("Dor Mărunt", 44.434807, 26.957437),
    CorridorStation("Dragoș Vodă", 44.430916, 27.186609),
    CorridorStation("Ciulnița", 44.427445, 27.350920),
    CorridorStation("Perișoru", 44.424393, 27.505831),
    CorridorStation("Jegălia", 44.422659, 27.584176),
    CorridorStation("Bărăganu", 44.419980, 27.696888),
    CorridorStation("Fetești", 44.417109, 27.821776),
    CorridorStation("Cernavodă Pod", 44.337371, 28.025147),
    CorridorStation("Saligny", 44.289198, 28.077076),
    CorridorStation("Mircea Vodă", 44.266317, 28.143876),
    CorridorStation("Medgidia", 44.251881, 28.271778),
    CorridorStation("Basarabi", 44.171506, 28.418378),
    CorridorStation("Valu lui Traian", 44.163177, 28.507660),
    CorridorStation("Palas", 44.165259, 28.583897),
    CorridorStation("Constanța", 44.168735, 28.631571),
)

M500_STATIONS: tuple[CorridorStation, ...] = (
    CorridorStation("București Nord", 44.446739, 26.073843),
    CorridorStation("Chitila", 44.501989, 25.984589),
    CorridorStation("Buftea", 44.564102, 25.957278),
    CorridorStation("Periș", 44.678085, 25.997080),
    CorridorStation("Crivina", 44.759460, 26.026103),
    CorridorStation("Brazi", 44.862940, 26.027009),
    CorridorStation("Ploiești Sud", 44.924982, 26.029897),
    CorridorStation("Ploiești Est", 44.936408, 26.081353),
    CorridorStation("Valea Călugărească", 44.951643, 26.166075),
    CorridorStation("Cricov", 44.943933, 26.236301),
    CorridorStation("Inotești", 44.971521, 26.349256),
    CorridorStation("Mizil", 44.994050, 26.437657),
    CorridorStation("Săhăteni", 45.029624, 26.518182),
    CorridorStation("Ulmeni", 45.081341, 26.651618),
    CorridorStation("Buzău", 45.142692, 26.825931),
    CorridorStation("Boboc", 45.209500, 26.928751),
    CorridorStation("Zoița", 45.285401, 27.011755),
    CorridorStation("Râmnicu Sărat", 45.379439, 27.058149),
    CorridorStation("Sihlea", 45.503580, 27.113452),
    CorridorStation("Gugești", 45.567043, 27.131185),
    CorridorStation("Cotești", 45.631620, 27.149492),
    CorridorStation("Focșani", 45.701240, 27.169266),
)


@dataclass(frozen=True, slots=True)
class CorridorSpec:
    """Configuration for a deep 100 m corridor (`M800` or `M500`)."""

    corridor_id: str
    stations: tuple[CorridorStation, ...]
    l9_scenes: tuple[str, ...]
    s2_items: tuple[str, ...]
    climate_anchors: tuple[tuple[str, float, float, frozenset[str]], ...]
    default_speed_kmh: float
    egms_note_prefix: str


CORRIDOR_SPECS: dict[str, CorridorSpec] = {
    "M800": CorridorSpec(
        corridor_id="M800",
        stations=M800_STATIONS,
        # Summer 2024 clear heatwave pair covering 100% of Bucuresti Nord -> Constanta:
        # P182/R029 (2024-07-18, 1.39% cc) West/Central Baragan + P181/R029 (2024-07-11, 0.10% cc)
        # East Fetesti-Medgidia-Constanta. Each scene stays a separate row (never blended).
        l9_scenes=(
            "LC09_L2SP_182029_20240718_02_T1",
            "LC09_L2SP_181029_20240711_02_T1",
        ),
        s2_items=(
            "S2B_MSIL2A_20250827T090559_R050_T35TMK_20250827T101153",
            "S2C_MSIL2A_20250829T085611_R007_T35TNK_20250829T145614",
            "S2A_MSIL2A_20250821T085721_R007_T35TPJ_20250821T124615",
            "S2A_MSIL2A_20250821T085721_R007_T35TPK_20250821T124615",
        ),
        climate_anchors=(
            (
                "București–Fundulea",
                44.4511,
                26.5113,
                frozenset(
                    {
                        "București Nord",
                        "București Băneasa",
                        "Pantelimon",
                        "Brănești",
                        "Fundulea",
                        "Sărulești",
                    }
                ),
            ),
            (
                "Bărăgan (Lehliu–Fetești)",
                44.4274,
                27.3509,
                frozenset(
                    {
                        "Lehliu",
                        "Dor Mărunt",
                        "Dragoș Vodă",
                        "Ciulnița",
                        "Perișoru",
                        "Jegălia",
                        "Bărăganu",
                        "Fetești",
                    }
                ),
            ),
            (
                "Dobrogea (Medgidia–Constanța)",
                44.2100,
                28.4500,
                frozenset(
                    {
                        "Cernavodă Pod",
                        "Saligny",
                        "Mircea Vodă",
                        "Medgidia",
                        "Basarabi",
                        "Valu lui Traian",
                        "Palas",
                    }
                ),
            ),
        ),
        default_speed_kmh=140.0,
        egms_note_prefix=(
            "Corridor M800 Bărăgan–Danube–Dobrogea embankment & bridge-approach monitoring context "
            "(Danube/Borcea crossings at Fetești–Cernavodă)."
        ),
    ),
    "M500": CorridorSpec(
        corridor_id="M500",
        stations=M500_STATIONS,
        # Consecutive same-orbit clear August 2024 heatwave pair (24 s apart):
        # P182/R029 (0.01% cc) Bucuresti-Buzau-Cotesti + P182/R028 (0.17% cc) Ploiesti-Focsani.
        l9_scenes=(
            "LC09_L2SP_182029_20240819_02_T1",
            "LC09_L2SP_182028_20240819_02_T1",
        ),
        s2_items=(
            "S2B_MSIL2A_20250827T090559_R050_T35TMK_20250827T101153",
            "S2B_MSIL2A_20250827T090559_R050_T35TML_20250827T101153",
            "S2C_MSIL2A_20250829T085611_R007_T35TNK_20250829T145614",
            "S2A_MSIL2A_20250903T091041_R050_T35TNL_20250903T115813",
        ),
        climate_anchors=(
            (
                "București–Brazi",
                44.7200,
                26.0100,
                frozenset({"București Nord", "Chitila", "Buftea", "Periș", "Crivina", "Brazi"}),
            ),
            (
                "Ploiești–Mizil",
                44.9715,
                26.3493,
                frozenset(
                    {
                        "Ploiești Sud",
                        "Ploiești Est",
                        "Valea Călugărească",
                        "Cricov",
                        "Inotești",
                        "Mizil",
                        "Săhăteni",
                    }
                ),
            ),
            (
                "Buzău–Focșani (Vrancea Piedmont)",
                45.3794,
                27.0581,
                frozenset(
                    {
                        "Ulmeni",
                        "Buzău",
                        "Boboc",
                        "Zoița",
                        "Râmnicu Sărat",
                        "Sihlea",
                        "Gugești",
                        "Cotești",
                    }
                ),
            ),
        ),
        default_speed_kmh=120.0,
        egms_note_prefix=(
            "Corridor M500 Subcarpathian piedmont & Vrancea seismic margin ground-motion "
            "monitoring context."
        ),
    ),
}


# ---------------------------------------------------------------------------
# Stage 1: OSM Mainline Routing & ~1 km Station-Bounded GeoParquet Slicing
# ---------------------------------------------------------------------------


def _route_centerline_from_national_osm(
    osm_json_path: Path,
    stations: tuple[CorridorStation, ...],
    to_metric: pyproj.Transformer,
) -> tuple[LineString, list[tuple[float, float | None]]]:
    """Route a single continuous mainline path from origin to destination in EPSG:3844."""
    payload = json.loads(osm_json_path.read_text(encoding="utf-8"))
    elements = payload.get("elements", [])
    nodes: dict[int, tuple[float, float]] = {
        int(el["id"]): (float(el["lon"]), float(el["lat"]))
        for el in elements
        if el.get("type") == "node"
    }

    adj: dict[int, list[tuple[int, float, float, float | None]]] = defaultdict(list)
    node_xy: dict[int, tuple[float, float]] = {}

    for el in elements:
        if el.get("type") != "way":
            continue
        tags = el.get("tags", {})
        if tags.get("railway") != "rail" or "service" in tags:
            continue
        nds = [int(n) for n in el.get("nodes", []) if int(n) in nodes]
        if len(nds) < 2:
            continue
        # Strongly prefer usage=main so M500 stays on the electrified Ploiești–Buzău mainline
        cost_mult = 1.0 if tags.get("usage") == "main" else 3.0
        speed_kmh = _parse_maxspeed_kmh(tags.get("maxspeed"))
        lons = np.array([nodes[n][0] for n in nds], dtype=np.float64)
        lats = np.array([nodes[n][1] for n in nds], dtype=np.float64)
        xs, ys = to_metric.transform(lons, lats)
        for nid, x, y in zip(nds, xs, ys, strict=True):
            node_xy[nid] = (float(x), float(y))
        for i in range(len(nds) - 1):
            u, v = nds[i], nds[i + 1]
            seg_len = float(math.hypot(xs[i + 1] - xs[i], ys[i + 1] - ys[i]))
            if seg_len <= 0.0:
                continue
            adj[u].append((v, seg_len * cost_mult, seg_len, speed_kmh))
            adj[v].append((u, seg_len * cost_mult, seg_len, speed_kmh))

    if not node_xy:
        raise ValueError(f"No valid railway ways found in {osm_json_path}")

    nids = list(node_xy.keys())
    nxy = np.array([node_xy[n] for n in nids], dtype=np.float64)

    def snap(st: CorridorStation) -> int:
        sx, sy = to_metric.transform(st.lon, st.lat)
        d2 = (nxy[:, 0] - sx) ** 2 + (nxy[:, 1] - sy) ** 2
        return nids[int(np.argmin(d2))]

    src = snap(stations[0])
    dst = snap(stations[-1])

    dist: dict[int, float] = {src: 0.0}
    prev: dict[int, tuple[int, float, float | None]] = {}
    pq: list[tuple[float, int]] = [(0.0, src)]
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist.get(u, float("inf")):
            continue
        if u == dst:
            break
        for v, wcost, rlen, spd in adj[u]:
            nd = d + wcost
            if nd < dist.get(v, float("inf")):
                dist[v] = nd
                prev[v] = (u, rlen, spd)
                heapq.heappush(pq, (nd, v))

    if dst not in prev:
        raise RuntimeError(
            f"Disconnected rail graph between {stations[0].name} and {stations[-1].name}"
        )

    seq: list[int] = [dst]
    edge_speeds: list[tuple[float, float | None]] = []
    cur = dst
    while cur != src:
        parent, rlen, spd = prev[cur]
        seq.append(parent)
        edge_speeds.append((rlen, spd))
        cur = parent
    seq.reverse()
    edge_speeds.reverse()
    return LineString([node_xy[n] for n in seq]), edge_speeds


def build_corridor_segments(
    corridor_id: str,
    osm_json_path: Path = Path("data/raw/osm_romania_rail.json"),
    output_parquet_path: Path | None = None,
    *,
    target_segment_length_m: float = 1000.0,
) -> list[RailSegment]:
    """Slice a D-46 corridor (`M800` or `M500`) into ~1 km station-bounded GeoParquet segments."""
    spec = CORRIDOR_SPECS[corridor_id]
    out_path = output_parquet_path or Path(f"data/processed/segments_{corridor_id.lower()}.parquet")

    to_metric = pyproj.Transformer.from_crs("EPSG:4326", TARGET_METRIC_CRS, always_xy=True)
    to_wgs84 = pyproj.Transformer.from_crs(TARGET_METRIC_CRS, "EPSG:4326", always_xy=True)

    centerline, edge_speeds = _route_centerline_from_national_osm(
        osm_json_path, spec.stations, to_metric
    )
    total_len = float(centerline.length)

    anchors: list[tuple[str, float]] = []
    for idx, st in enumerate(spec.stations):
        if idx == 0:
            proj_m = 0.0
        elif idx == len(spec.stations) - 1:
            proj_m = total_len
        else:
            st_pt = Point(*to_metric.transform(st.lon, st.lat))
            proj_m = float(centerline.project(st_pt))
        anchors.append((st.name, proj_m))
    anchors.sort(key=lambda item: item[1])

    segments: list[RailSegment] = []
    geometries: list[LineString] = []
    seg_counter = 1

    for i in range(len(anchors) - 1):
        from_station, leg_start_m = anchors[i]
        to_station, leg_end_m = anchors[i + 1]
        leg_len = leg_end_m - leg_start_m
        if leg_len <= 1.0:
            continue

        n_parts = max(1, int(round(leg_len / target_segment_length_m)))
        step_m = leg_len / n_parts
        for part_idx in range(n_parts):
            abs_start = leg_start_m + part_idx * step_m
            abs_end = (
                leg_end_m
                if part_idx == n_parts - 1
                else leg_start_m + (part_idx + 1) * step_m
            )
            sub_geom = substring(centerline, abs_start, abs_end)
            if sub_geom.geom_type != "LineString" or sub_geom.length <= 0.0:
                continue
            seg_start = round(abs_start, 2)
            seg_end = round(abs_end, 2)
            if seg_end <= seg_start:
                continue
            mid_pt = sub_geom.interpolate(0.5, normalized=True)
            mid_lon, mid_lat = to_wgs84.transform(mid_pt.x, mid_pt.y)
            baseline_speed = _compute_segment_baseline_speed(
                edge_speeds, abs_start, abs_end, default_speed_kmh=spec.default_speed_kmh
            )
            segment = RailSegment(
                segment_id=f"{corridor_id}_SEG_{seg_counter:03d}",
                corridor_id=corridor_id,
                from_station=from_station,
                to_station=to_station,
                geom_dist_start_m=seg_start,
                geom_dist_end_m=seg_end,
                official_cfr_km=None,
                crs=TARGET_METRIC_CRS,
                center_lat=round(float(mid_lat), 6),
                center_lon=round(float(mid_lon), 6),
                line_speed_baseline_kmh=baseline_speed,
                provenance="OBSERVED",
            )
            segments.append(segment)
            geometries.append(sub_geom)
            seg_counter += 1

    records = [seg.model_dump(mode="python") for seg in segments]
    gdf_out = gpd.GeoDataFrame(records, geometry=geometries, crs=TARGET_METRIC_CRS)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    gdf_out.to_parquet(out_path, index=False)
    return segments


# ---------------------------------------------------------------------------
# Stage 2: Landsat 9 Thermal + ERA5-Land + UIC 60 Rail Physics
# ---------------------------------------------------------------------------


def _fetch_l9_scene_resilient(
    scene_id: str,
    segments_parquet_path: Path,
    raw_landsat_dir: Path,
    *,
    pad_m: float = 2000.0,
    timeout_sec: float = 120.0,
) -> tuple[Path, Path, dict[str, object]]:
    """Fetch clipped Landsat 9 ST_B10 & QA_PIXEL, falling back to full httpx download on GDAL err.

    Preserves native 30 m UTM pixels bit-for-bit (never resamples ST_B10 or QA_PIXEL).
    Note: raw scene cache is keyed by `<scene_id>_<corridor>` so two corridors sharing the
    same WRS-2 scene (e.g., 182029) never clip out each other's footprint.
    """
    corridor_tag = segments_parquet_path.stem.replace("segments_", "")
    cache_key = f"{scene_id}_{corridor_tag}"
    scene_dir = raw_landsat_dir / cache_key
    st_path = scene_dir / f"{scene_id}_ST_B10.TIF"
    qa_path = scene_dir / f"{scene_id}_QA_PIXEL.TIF"
    meta_path = scene_dir / f"{scene_id}_metadata.json"
    if st_path.exists() and qa_path.exists() and meta_path.exists():
        return st_path, qa_path, json.loads(meta_path.read_text(encoding="utf-8"))

    # Try fast windowed /vsicurl/ first via eo_open; fall back to pure httpx full-COG download
    # clipped locally if Windows GDAL /vsicurl/ truncates range requests.
    try:
        # Delegate into a corridor-scoped subfolder so clips never collide across M800/M500
        tmp_root = raw_landsat_dir / f"_clip_{corridor_tag}"
        p_st, p_qa, meta = fetch_landsat9_corridor_scene(
            scene_id=scene_id,
            segments_parquet_path=segments_parquet_path,
            output_root_dir=tmp_root,
            pad_m=pad_m,
            timeout_sec=timeout_sec,
        )
        scene_dir.mkdir(parents=True, exist_ok=True)
        st_path.write_bytes(p_st.read_bytes())
        qa_path.write_bytes(p_qa.read_bytes())
        meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
        return st_path, qa_path, meta
    except Exception:  # noqa: BLE001
        pass

    # Pure httpx fallback: stream full native ST_B10 & QA_PIXEL into shared temp cache & clip
    full_dir = raw_landsat_dir / "_full_cog_cache" / scene_id
    full_dir.mkdir(parents=True, exist_ok=True)
    full_st = full_dir / "ST_B10.TIF"
    full_qa = full_dir / "QA_PIXEL.TIF"
    full_meta = full_dir / "item.json"

    with httpx.Client(
        timeout=timeout_sec,
        follow_redirects=True,
        headers={"User-Agent": PC_USER_AGENT},
    ) as client:
        if full_meta.exists():
            item = json.loads(full_meta.read_text(encoding="utf-8"))
        else:
            r_item = request_with_retry(
                client,
                "GET",
                f"{PLANETARY_COMPUTER_STAC_URL}/collections/landsat-c2-l2/items/{scene_id}",
            )
            item = r_item.json()
            full_meta.write_text(json.dumps(item), encoding="utf-8")

        for asset_key, dst in (("lwir11", full_st), ("qa_pixel", full_qa)):
            if dst.exists() and dst.stat().st_size > 100_000:
                continue
            href = sign_planetary_computer_href(
                client,
                str(item["assets"][asset_key]["href"]),
                collection="landsat-c2-l2",
            )
            tmp_dst = dst.with_suffix(".part")
            with client.stream("GET", href) as r:
                r.raise_for_status()
                with tmp_dst.open("wb") as fh:
                    for chunk in r.iter_bytes(chunk_size=1 << 18):
                        fh.write(chunk)
            tmp_dst.replace(dst)

    gdf = gpd.read_parquet(segments_parquet_path)
    if gdf.crs is None or gdf.crs.to_string() != TARGET_METRIC_CRS:
        gdf = gdf.to_crs(TARGET_METRIC_CRS)
    minx, miny, maxx, maxy = gdf.geometry.buffer(pad_m).total_bounds

    scene_dir.mkdir(parents=True, exist_ok=True)
    with rasterio.open(full_st) as st_src, rasterio.open(full_qa) as qa_src:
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
            width=max(1, col_end - col_off),
            height=max(1, row_end - row_off),
        )
        win_tx = st_src.window_transform(clipped_win)
        st_data = st_src.read(1, window=clipped_win)
        qa_data = qa_src.read(1, window=clipped_win)
        profile = {
            "driver": "GTiff",
            "height": st_data.shape[0],
            "width": st_data.shape[1],
            "count": 1,
            "crs": st_src.crs,
            "transform": win_tx,
            "compress": "deflate",
        }
        with rasterio.open(st_path, "w", dtype=st_data.dtype, **profile) as dst_st:
            dst_st.write(st_data, 1)
        with rasterio.open(qa_path, "w", dtype=qa_data.dtype, **profile) as dst_qa:
            dst_qa.write(qa_data, 1)

        props = item["properties"]
        meta = {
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
        meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")

    return st_path, qa_path, meta


def build_corridor_thermal_parquet(
    corridor_id: str,
    segments_parquet_path: Path | None = None,
    raw_landsat_dir: Path = Path("data/raw/landsat9"),
    output_parquet_path: Path | None = None,
    *,
    buffer_radius_m: float = 100.0,
) -> list[SegmentThermalObservation]:
    """Generate Landsat 9 C2 L2SP + ERA5-Land + UIC 60 railtemp Parquet for M800 or M500."""
    spec = CORRIDOR_SPECS[corridor_id]
    seg_path = segments_parquet_path or Path(
        f"data/processed/segments_{corridor_id.lower()}.parquet"
    )
    out_path = output_parquet_path or Path(
        f"data/processed/thermal_obs_{corridor_id.lower()}.parquet"
    )
    gdf = gpd.read_parquet(seg_path)

    all_observations: list[SegmentThermalObservation] = []
    for scene_id in spec.l9_scenes:
        st_path, qa_path, meta = _fetch_l9_scene_resilient(
            scene_id=scene_id,
            segments_parquet_path=seg_path,
            raw_landsat_dir=raw_landsat_dir,
        )
        acq_ts = datetime.fromisoformat(str(meta["acq_time_utc"]).replace("Z", "+00:00"))
        zone_meteo: dict[str, tuple[float, float, float]] = {}
        meteo_ts = acq_ts
        meteo_src = "ERA5-Land / Open-Meteo Archive (CC BY 4.0)"

        for zone_name, z_lat, z_lon, _ in spec.climate_anchors:
            air_c, rad_wm2, wind_ms, z_ts, z_src = fetch_open_meteo_era5_hourly(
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
            for z_name, _, _, st_set in spec.climate_anchors:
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
            scene_id=scene_id,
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
        all_observations.extend(scene_obs)

    write_thermal_observations_parquet(all_observations, out_path)
    return all_observations


# ---------------------------------------------------------------------------
# Stage 3: Independent 5-Layer Multi-Hazard ETL (Zero Black-Box Averaging)
# ---------------------------------------------------------------------------


def _parse_s2_acq_time(item_id: str) -> datetime:
    parts = item_id.split("_")
    if len(parts) >= 3 and len(parts[2]) == 15 and "T" in parts[2]:
        return datetime.strptime(parts[2], "%Y%m%dT%H%M%S").replace(tzinfo=UTC)
    return datetime(2025, 8, 29, 8, 56, 11, tzinfo=UTC)


def _fetch_corridor_s2_ndvi(
    corridor_id: str,
    segments_gdf: gpd.GeoDataFrame,
    dem_slopes: dict[str, tuple[float, float]],
    cache_dir: Path,
    *,
    timeout_sec: float = 90.0,
) -> list[HazardObservation]:
    """Fetch SCL-masked Sentinel-2 L2A NDVI via Planetary Computer TiTiler per corridor."""
    spec = CORRIDOR_SPECS[corridor_id]
    gdf_wgs = segments_gdf.to_crs("EPSG:4326")
    minx, miny, maxx, maxy = gdf_wgs.total_bounds
    bbox = (
        round(float(minx) - 0.02, 4),
        round(float(miny) - 0.02, 4),
        round(float(maxx) + 0.02, 4),
        round(float(maxy) + 0.02, 4),
    )

    corridor_cache = cache_dir / corridor_id.lower()
    with ThreadPoolExecutor(max_workers=len(spec.s2_items)) as pool:
        tile_paths = list(
            pool.map(
                lambda iid: _fetch_s2_tile_crop(
                    iid, bbox, corridor_cache, timeout_sec=timeout_sec
                ),
                spec.s2_items,
            )
        )

    seg_vals: dict[str, list[float]] = {str(sid): [] for sid in gdf_wgs["segment_id"]}
    seg_fracs: dict[str, list[float]] = {str(sid): [] for sid in gdf_wgs["segment_id"]}
    seg_times: dict[str, list[datetime]] = {str(sid): [] for sid in gdf_wgs["segment_id"]}

    for item_id, tif_path in zip(spec.s2_items, tile_paths, strict=True):
        tile_ts = _parse_s2_acq_time(item_id)
        with rasterio.open(tif_path) as src:
            b04 = src.read(1)
            b08 = src.read(2)
            scl = src.read(3)
            alpha = src.read(4) if src.count >= 4 else np.ones_like(b04)
            ndvi_tile = compute_s2_ndvi(b04, b08, scl)
            ndvi_tile[alpha == 0] = np.nan
            inv_tx = ~src.transform

            for _, row in gdf_wgs.iterrows():
                sid = str(row["segment_id"])
                px0, py0, px1, py1 = row.geometry.bounds
                pad = 0.0025  # ~250 m corridor pad in WGS84
                sc0, sr0 = inv_tx * (px0 - pad, py1 + pad)
                sc1, sr1 = inv_tx * (px1 + pad, py0 - pad)
                ic0 = max(0, int(math.floor(min(sc0, sc1))))
                ic1 = min(ndvi_tile.shape[1], int(math.ceil(max(sc0, sc1))))
                ir0 = max(0, int(math.floor(min(sr0, sr1))))
                ir1 = min(ndvi_tile.shape[0], int(math.ceil(max(sr0, sr1))))
                if ic1 <= ic0 or ir1 <= ir0:
                    continue
                sub = ndvi_tile[ir0:ir1, ic0:ic1]
                sub_alpha = alpha[ir0:ir1, ic0:ic1]
                tile_pixels = int((sub_alpha > 0).sum())
                if tile_pixels == 0:
                    continue
                finite_vals = sub[np.isfinite(sub)]
                vfrac = float(finite_vals.size) / float(tile_pixels)
                if finite_vals.size > 0 and vfrac >= 0.3:
                    seg_vals[sid].append(float(np.median(finite_vals)))
                    seg_fracs[sid].append(vfrac)
                    seg_times[sid].append(tile_ts)

    default_ts = _parse_s2_acq_time(spec.s2_items[0])
    observations: list[HazardObservation] = []
    for _, row in gdf_wgs.iterrows():
        sid = str(row["segment_id"])
        slope_deg, elev_m = dem_slopes.get(sid, (0.0, 0.0))
        if seg_vals[sid]:
            ndvi_med = round(float(np.median(seg_vals[sid])), 3)
            vfrac = float(np.mean(seg_fracs[sid]))
            conf = "HIGH" if vfrac >= 0.8 else ("MEDIUM" if vfrac >= 0.5 else "LOW")
            acq_ts = max(seg_times[sid])
        else:
            ndvi_med = 0.0
            conf = "INSUFFICIENT"
            acq_ts = default_ts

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


def _fetch_corridor_era5_precip_frost(
    corridor_id: str,
    segments_gdf: gpd.GeoDataFrame,
    *,
    timeout_sec: float = 30.0,
) -> list[HazardObservation]:
    """Fetch Open-Meteo ERA5-Land May 2025 rainfall & Feb 2025 frost across corridor anchors."""
    spec = CORRIDOR_SPECS[corridor_id]
    zone_precip: dict[str, float] = {}
    zone_frost: dict[str, tuple[float, float]] = {}

    with httpx.Client(timeout=timeout_sec) as client:
        for z_name, lat, lon, _ in spec.climate_anchors:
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
            zone_precip[z_name] = round(sum(pr_vals), 1)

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
            zone_frost[z_name] = (round(tmin, 1), round(snow_cm, 1))

    fallback_zone = spec.climate_anchors[0][0]
    precip_ts = datetime(2025, 5, 28, 0, 0, 0, tzinfo=UTC)
    frost_ts = datetime(2025, 2, 21, 6, 0, 0, tzinfo=UTC)
    observations: list[HazardObservation] = []

    for _, row in segments_gdf.iterrows():
        sid = str(row["segment_id"])
        from_st = str(row["from_station"])
        zone = fallback_zone
        for z_name, _, _, st_set in spec.climate_anchors:
            if from_st in st_set:
                zone = z_name
                break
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
                    f"at {zone} climate anchor; antecedent rainfall context for drainage/ballast "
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


def _build_corridor_egms_honest_fallback(
    corridor_id: str,
    segments_gdf: gpd.GeoDataFrame,
    dem_slopes: dict[str, tuple[float, float]],
) -> list[HazardObservation]:
    """Emit honest INSUFFICIENT EGMS rows (0 fabricated velocities) with real DEM slope context."""
    spec = CORRIDOR_SPECS[corridor_id]
    ts = datetime(2025, 5, 28, 0, 0, 0, tzinfo=UTC)
    observations: list[HazardObservation] = []
    for _, row in segments_gdf.iterrows():
        sid = str(row["segment_id"])
        slope_deg, elev_m = dem_slopes.get(sid, (0.0, 0.0))
        observations.append(
            HazardObservation(
                segment_id=sid,
                hazard_type="EGMS_GROUND_MOTION",
                value=0.0,
                unit="mm/yr",
                acq_time_utc=ts,
                source="Copernicus EGMS InSAR (CC BY 4.0) + DEM GLO-30 Slope Context",
                confidence="INSUFFICIENT",
                provenance="OBSERVED",
                notes=(
                    f"{spec.egms_note_prefix} Awaiting local Copernicus EGMS L3 CSV in "
                    "data/raw/egms/ (requires EU Login); value=0.0 with confidence=INSUFFICIENT "
                    f"(no fabricated InSAR velocity). Real DEM GLO-30 slope={slope_deg:.1f} deg, "
                    f"elev={elev_m:.0f} m."
                ),
            )
        )
    return observations


def _fetch_emsc_with_cache(
    segments_gdf: gpd.GeoDataFrame,
    raw_cache_path: Path,
) -> list[HazardObservation]:
    """Fetch EMSC seismic events, falling back to freshly cached FDSN JSON on transient 5xx."""
    try:
        return fetch_emsc_seismic_observations(segments_gdf, raw_cache_path=raw_cache_path)
    except Exception:  # noqa: BLE001
        if not raw_cache_path.exists():
            raise
        payload = json.loads(raw_cache_path.read_text(encoding="utf-8"))
        features = payload.get("features", [])
        ml_features = [
            f
            for f in features
            if str(f.get("properties", {}).get("magtype", "")).upper() == "ML"
        ]
        selected = ml_features[0] if ml_features else features[0]
        props = selected["properties"]
        mag = round(float(props["mag"]), 1)
        mag_raw = str(props.get("magtype", "ML")).upper()
        unit_str = "M_w" if mag_raw == "MW" else ("M_L" if mag_raw == "ML" else mag_raw)
        ev_lat = float(props["lat"])
        ev_lon = float(props["lon"])
        depth_km = round(float(props.get("depth", 0.0)), 1)
        ev_time = datetime.fromisoformat(str(props["time"]).replace("Z", "+00:00")).astimezone(UTC)
        ev_id = str(props.get("source_id") or selected.get("id", "EMSC"))
        region = str(props.get("flynn_region", "ROMANIA"))
        out: list[HazardObservation] = []
        for _, row in segments_gdf.iterrows():
            dist_km = _haversine_km(
                float(row["center_lat"]), float(row["center_lon"]), ev_lat, ev_lon
            )
            out.append(
                HazardObservation(
                    segment_id=str(row["segment_id"]),
                    hazard_type="SEISMIC_EMSC",
                    value=mag,
                    unit=unit_str,
                    acq_time_utc=ev_time,
                    source="EMSC-CSEM FDSN Event Web Service (CC BY 4.0)",
                    confidence="HIGH" if dist_km <= 120.0 else "MEDIUM",
                    provenance="OBSERVED",
                    notes=(
                        f"Regional seismic event {ev_id} ({region}, depth={depth_km:.1f} km, "
                        f"epicentral distance={dist_km:.1f} km); post-event inspection context."
                    ),
                )
            )
        return out


def _compute_dem_slopes_polite(
    corridor_id: str,
    segments_gdf: gpd.GeoDataFrame,
    cache_dir: Path = Path("data/raw"),
) -> dict[str, tuple[float, float]]:
    """Compute Copernicus DEM GLO-30 corridor slopes with local cache & 429 retry backoff."""
    cache_path = cache_dir / f"dem_slopes_{corridor_id.lower()}.json"
    if cache_path.exists():
        raw = json.loads(cache_path.read_text(encoding="utf-8"))
        return {k: (float(v[0]), float(v[1])) for k, v in raw.items()}

    last_err: Exception | None = None
    for attempt in range(4):
        try:
            slopes = compute_corridor_dem_slopes(segments_gdf)
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            cache_path.write_text(
                json.dumps({k: [v[0], v[1]] for k, v in slopes.items()}),
                encoding="utf-8",
            )
            return slopes
        except httpx.HTTPStatusError as exc:
            last_err = exc
            if exc.response.status_code == 429 and attempt < 3:
                time.sleep(5.0 * (attempt + 1))
                continue
            raise
    raise RuntimeError(f"Open-Meteo Elevation API failed after retries: {last_err}")


def build_corridor_hazards_parquet(
    corridor_id: str,
    segments_parquet_path: Path | None = None,
    output_parquet_path: Path | None = None,
    *,
    raw_s2_dir: Path = Path("data/raw/sentinel2"),
    raw_emsc_path: Path = Path("data/raw/emsc_romania_events.json"),
) -> list[HazardObservation]:
    """Build 5 independent HazardObservation layers for M800 or M500 (Guardrail 4)."""
    seg_path = segments_parquet_path or Path(
        f"data/processed/segments_{corridor_id.lower()}.parquet"
    )
    out_path = output_parquet_path or Path(f"data/processed/hazards_{corridor_id.lower()}.parquet")
    segments_gdf = gpd.read_parquet(seg_path)
    if segments_gdf.crs is None or segments_gdf.crs.to_string() != TARGET_METRIC_CRS:
        segments_gdf = segments_gdf.to_crs(TARGET_METRIC_CRS)

    dem_slopes = _compute_dem_slopes_polite(corridor_id, segments_gdf)
    egms_obs = _build_corridor_egms_honest_fallback(corridor_id, segments_gdf, dem_slopes)
    era5_obs = _fetch_corridor_era5_precip_frost(corridor_id, segments_gdf)
    ndvi_obs = _fetch_corridor_s2_ndvi(corridor_id, segments_gdf, dem_slopes, raw_s2_dir)
    seismic_obs = _fetch_emsc_with_cache(segments_gdf, raw_cache_path=raw_emsc_path)

    all_obs = egms_obs + era5_obs + ndvi_obs + seismic_obs
    records = [HazardObservation.model_validate(o).model_dump(mode="python") for o in all_obs]
    out_path.parent.mkdir(parents=True, exist_ok=True)
    pd.DataFrame(records).to_parquet(out_path, index=False)
    return all_obs


def main() -> None:
    parser = argparse.ArgumentParser(description="Build D-46 M800 & M500 corridor Parquets.")
    parser.add_argument(
        "--corridors",
        nargs="+",
        choices=("M800", "M500"),
        default=["M800", "M500"],
    )
    parser.add_argument(
        "--stage",
        choices=("segments", "thermal", "hazards", "all"),
        default="all",
    )
    args = parser.parse_args()

    for cid in args.corridors:
        if args.stage in ("segments", "all"):
            segs = build_corridor_segments(cid)
            km = segs[-1].geom_dist_end_m / 1000.0 if segs else 0.0
            print(f"[{cid}] Segments: {len(segs)} rows ({km:.3f} km)")
        if args.stage in ("thermal", "all"):
            obs = build_corridor_thermal_parquet(cid)
            valid = sum(1 for o in obs if o.lst_median_c is not None)
            print(f"[{cid}] Thermal:  {len(obs)} rows ({valid} valid, {len(obs) - valid} GRAY)")
        if args.stage in ("hazards", "all"):
            haz = build_corridor_hazards_parquet(cid)
            print(f"[{cid}] Hazards:  {len(haz)} rows ({len(haz) // 5} segs x 5 layers)")


if __name__ == "__main__":
    main()
