"""Corridor M300 OSM Railway Centerline Segmentation in EPSG:3844.

Station Owner: P2 (P2_David)

Produces ~1 km station-bounded segments along Corridor M300
(Brașov – Predeal – Ploiești – Brazi – Buftea – București Nord), keeping OSM geometric
chainage (`geom_dist_start_m` / `geom_dist_end_m`) strictly separate from official CFR km.
"""

from __future__ import annotations

import heapq
import json
import math
import re
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

import geopandas as gpd
import httpx
import numpy as np
import pyproj
from shapely.geometry import LineString, Point
from shapely.ops import linemerge, substring

from contracts.schemas import RailSegment

OVERPASS_ENDPOINTS: tuple[str, ...] = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
)
OVERPASS_USER_AGENT: str = "rospin-rail-resilience/0.1 (GeoFetchCluj/ORTE; educational)"
M300_BBOX_SOUTH_WEST_NORTH_EAST: tuple[float, float, float, float] = (44.44, 25.52, 45.67, 26.09)


@dataclass(frozen=True)
class CorridorStation:
    """Ordered Corridor M300 anchor station (Brașov -> București Nord, DOWN direction)."""

    name: str
    lat: float
    lon: float


# Canonical ordered stations along Corridor M300 (Brașov -> București Nord, IRN 473 DOWN)
# Coordinates sourced from OpenStreetMap railway=station/halt nodes (ODbL-1.0).
M300_STATIONS: tuple[CorridorStation, ...] = (
    CorridorStation("Brașov", 45.6612146, 25.6135846),
    CorridorStation("Timișu de Sus", 45.5471974, 25.5882603),
    CorridorStation("Predeal", 45.5050589, 25.5749331),
    CorridorStation("Azuga", 45.4450333, 25.5524884),
    CorridorStation("Bușteni", 45.4158813, 25.5373641),
    CorridorStation("Sinaia", 45.3525638, 25.5528332),
    CorridorStation("Posada", 45.2801000, 25.6183300),
    CorridorStation("Breaza Nord", 45.2149600, 25.6482400),
    CorridorStation("Breaza", 45.1728691, 25.6855960),
    CorridorStation("Câmpina", 45.1321872, 25.7116461),
    CorridorStation("Florești Prahova", 45.0298603, 25.8101181),
    CorridorStation("Buda", 44.9635604, 25.9256180),
    CorridorStation("Ploiești Vest", 44.9245308, 25.9945840),
    CorridorStation("Brazi", 44.8629401, 26.0270088),
    CorridorStation("Crivina", 44.7594603, 26.0261025),
    CorridorStation("Periș", 44.6780851, 25.9970797),
    CorridorStation("Buftea", 44.5641025, 25.9572775),
    CorridorStation("Chitila", 44.5019885, 25.9845891),
    CorridorStation("București Nord", 44.4467388, 26.0738428),
)


def _parse_maxspeed_kmh(raw_value: str | None) -> float | None:
    """Parse an OSM maxspeed tag string (e.g. '140', '100 km/h') into km/h."""
    if not raw_value:
        return None
    match = re.search(r"(\d+(?:\.\d+)?)", str(raw_value))
    if not match:
        return None
    val = float(match.group(1))
    if 0.0 < val <= 200.0:
        return val
    return None


def fetch_m300_osm_overpass(
    output_json_path: Path,
    *,
    timeout_sec: float = 120.0,
) -> Path:
    """Download OSM mainline railway ways and crossovers for Corridor M300 via Overpass API."""
    south, west, north, east = M300_BBOX_SOUTH_WEST_NORTH_EAST
    query = (
        f"[out:json][timeout:{int(timeout_sec)}];\n"
        "(\n"
        f'  way["railway"="rail"][!"service"]({south},{west},{north},{east});\n'
        f'  way["railway"="rail"]["service"="crossover"]({south},{west},{north},{east});\n'
        ");\n"
        "out body geom;\n"
    )
    headers = {"User-Agent": OVERPASS_USER_AGENT, "Accept": "application/json"}
    last_error: Exception | None = None

    for endpoint in OVERPASS_ENDPOINTS:
        try:
            response = httpx.post(
                endpoint,
                data={"data": query},
                headers=headers,
                timeout=timeout_sec,
            )
            response.raise_for_status()
            output_json_path.parent.mkdir(parents=True, exist_ok=True)
            output_json_path.write_bytes(response.content)
            return output_json_path
        except Exception as exc:  # noqa: BLE001
            last_error = exc

    raise RuntimeError(f"Failed to fetch Corridor M300 from Overpass API: {last_error}")


def _extract_centerline_from_overpass_json(
    osm_data: dict[str, object],
    stations: tuple[CorridorStation, ...],
    to_metric: pyproj.Transformer,
) -> tuple[LineString, list[tuple[float, float | None]]]:
    """Route a single continuous M300 centerline from origin to destination in metric CRS.

    Routing once from origin (Brașov) to destination (București Nord) avoids double-track
    crossover zigzags when intermediate stations sit between parallel UP/DOWN tracks.
    Returns ``(centerline_metric, edge_length_speed_pairs)``.
    """
    elements = osm_data.get("elements", [])
    if not isinstance(elements, list):
        raise ValueError("Invalid Overpass JSON: missing 'elements' list")

    # Graph adjacency: node_id -> list[(neighbor_id, weighted_cost, real_len_m, maxspeed_kmh)]
    adj: dict[int, list[tuple[int, float, float, float | None]]] = defaultdict(list)
    node_xy: dict[int, tuple[float, float]] = {}

    for elem in elements:
        if not isinstance(elem, dict) or elem.get("type") != "way":
            continue
        tags = elem.get("tags", {})
        if not isinstance(tags, dict) or tags.get("railway") != "rail":
            continue
        nodes = elem.get("nodes", [])
        geom = elem.get("geometry", [])
        if not isinstance(nodes, list) or not isinstance(geom, list):
            continue
        if len(nodes) < 2 or len(nodes) != len(geom):
            continue

        usage = tags.get("usage")
        service = tags.get("service")
        cost_mult = 1.0 if usage == "main" else (1.05 if not service else 1.2)
        speed_kmh = _parse_maxspeed_kmh(tags.get("maxspeed"))

        lons = np.array([float(p["lon"]) for p in geom], dtype=np.float64)
        lats = np.array([float(p["lat"]) for p in geom], dtype=np.float64)
        xs, ys = to_metric.transform(lons, lats)

        for nid, x, y in zip(nodes, xs, ys, strict=True):
            node_xy[int(nid)] = (float(x), float(y))

        for i in range(len(nodes) - 1):
            u = int(nodes[i])
            v = int(nodes[i + 1])
            seg_len = float(math.hypot(xs[i + 1] - xs[i], ys[i + 1] - ys[i]))
            if seg_len <= 0.0:
                continue
            adj[u].append((v, seg_len * cost_mult, seg_len, speed_kmh))
            adj[v].append((u, seg_len * cost_mult, seg_len, speed_kmh))

    if not node_xy:
        raise ValueError("No valid railway=rail ways found in Overpass JSON")

    # Snap origin and destination to the largest connected rail component
    visited: set[int] = set()
    largest_component: set[int] = set()
    for node_id in node_xy:
        if node_id in visited:
            continue
        comp: set[int] = set()
        stack = [node_id]
        visited.add(node_id)
        while stack:
            curr = stack.pop()
            comp.add(curr)
            for nbr, *_ in adj[curr]:
                if nbr not in visited:
                    visited.add(nbr)
                    stack.append(nbr)
        if len(comp) > len(largest_component):
            largest_component = comp

    comp_nodes = list(largest_component)
    comp_coords = np.array([node_xy[n] for n in comp_nodes], dtype=np.float64)

    def snap_station(st: CorridorStation) -> int:
        sx, sy = to_metric.transform(st.lon, st.lat)
        d2 = (comp_coords[:, 0] - sx) ** 2 + (comp_coords[:, 1] - sy) ** 2
        return comp_nodes[int(np.argmin(d2))]

    src = snap_station(stations[0])
    dst = snap_station(stations[-1])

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

    if dst not in dist:
        raise ValueError(f"Disconnected rail graph between origin {src} and destination {dst}")

    node_seq: list[int] = [dst]
    edge_speeds: list[tuple[float, float | None]] = []
    curr = dst
    while curr != src:
        parent, rlen, spd = prev[curr]
        node_seq.append(parent)
        edge_speeds.append((rlen, spd))
        curr = parent
    node_seq.reverse()
    edge_speeds.reverse()

    coords = [node_xy[n] for n in node_seq]
    return LineString(coords), edge_speeds


def _extract_centerline_from_vector_file(
    vector_path: Path,
    stations: tuple[CorridorStation, ...],
    target_crs: str,
    to_metric: pyproj.Transformer,
) -> tuple[LineString, list[tuple[float, float | None]]]:
    """Load and orient a Corridor M300 centerline from a GeoJSON/GeoPackage file."""
    gdf = gpd.read_file(vector_path)
    if gdf.empty:
        raise ValueError(f"No geometries found in {vector_path}")
    if gdf.crs is None:
        gdf = gdf.set_crs("EPSG:4326")
    gdf_metric = gdf.to_crs(target_crs)

    lines: list[LineString] = []
    for geom in gdf_metric.geometry:
        if geom is None or geom.is_empty:
            continue
        if geom.geom_type == "LineString":
            lines.append(geom)
        elif geom.geom_type == "MultiLineString":
            lines.extend(list(geom.geoms))

    merged = linemerge(lines)
    if merged.geom_type == "MultiLineString":
        centerline = max(merged.geoms, key=lambda g: g.length)
    elif merged.geom_type == "LineString":
        centerline = merged
    else:
        raise ValueError(f"Unsupported centerline geometry type: {merged.geom_type}")

    # Orient centerline Brașov (origin) -> București Nord (destination)
    start_pt = Point(centerline.coords[0])
    end_pt = Point(centerline.coords[-1])
    origin_pt = Point(*to_metric.transform(stations[0].lon, stations[0].lat))
    if origin_pt.distance(end_pt) < origin_pt.distance(start_pt):
        centerline = LineString(list(reversed(centerline.coords)))

    return centerline, [(float(centerline.length), None)]


def _compute_segment_baseline_speed(
    edge_speeds: list[tuple[float, float | None]],
    seg_start_m: float,
    seg_end_m: float,
    default_speed_kmh: float = 100.0,
) -> float:
    """Compute length-weighted median OSM maxspeed within a chainage window [start, end]."""
    vals: list[float] = []
    weights: list[float] = []
    cursor = 0.0
    for edge_len, spd in edge_speeds:
        e_start = cursor
        e_end = cursor + edge_len
        cursor = e_end
        overlap = min(seg_end_m, e_end) - max(seg_start_m, e_start)
        if overlap > 0.0 and spd is not None:
            vals.append(spd)
            weights.append(overlap)

    if not vals:
        return default_speed_kmh

    order = np.argsort(vals)
    sorted_vals = np.asarray(vals, dtype=np.float64)[order]
    sorted_w = np.asarray(weights, dtype=np.float64)[order]
    cum_w = np.cumsum(sorted_w)
    idx = int(np.searchsorted(cum_w, 0.5 * float(cum_w[-1])))
    idx = min(idx, len(sorted_vals) - 1)
    return round(float(sorted_vals[idx]), 1)


def build_m300_segments(
    osm_input_path: Path,
    output_parquet_path: Path,
    *,
    target_segment_length_m: float = 1000.0,
    target_crs: str = "EPSG:3844",
    corridor_id: str = "M300",
    stations: tuple[CorridorStation, ...] = M300_STATIONS,
) -> list[RailSegment]:
    """Slice OSM Corridor M300 geometry into ~1 km station-bounded segments in EPSG:3844.

    Accepts either an Overpass JSON file (``*.json``) or a vector file (GeoJSON/GeoPackage).
    Writes a GeoParquet artifact at ``output_parquet_path`` containing all validated
    ``RailSegment`` columns plus ``geometry`` in ``target_crs`` (``EPSG:3844``).
    Keeps ``official_cfr_km = None`` (strictly separate from OSM geometric chainage).
    """
    if target_segment_length_m <= 0.0:
        raise ValueError("target_segment_length_m must be strictly positive")

    to_metric = pyproj.Transformer.from_crs("EPSG:4326", target_crs, always_xy=True)
    to_wgs84 = pyproj.Transformer.from_crs(target_crs, "EPSG:4326", always_xy=True)

    if osm_input_path.suffix.lower() == ".json":
        osm_data = json.loads(osm_input_path.read_text(encoding="utf-8"))
        centerline, edge_speeds = _extract_centerline_from_overpass_json(
            osm_data, stations, to_metric
        )
    else:
        centerline, edge_speeds = _extract_centerline_from_vector_file(
            osm_input_path, stations, target_crs, to_metric
        )

    total_len = float(centerline.length)
    if total_len <= 0.0:
        raise ValueError("Extracted M300 centerline has zero length")

    # Project all corridor stations perpendicularly onto the single continuous centerline
    station_anchors: list[tuple[str, float]] = []
    for idx, st in enumerate(stations):
        if idx == 0:
            proj_m = 0.0
        elif idx == len(stations) - 1:
            proj_m = total_len
        else:
            st_pt = Point(*to_metric.transform(st.lon, st.lat))
            proj_m = float(centerline.project(st_pt))
        station_anchors.append((st.name, proj_m))
    station_anchors.sort(key=lambda item: item[1])

    segments: list[RailSegment] = []
    geometries: list[LineString] = []
    seg_counter = 1

    for i in range(len(station_anchors) - 1):
        from_station, leg_start_m = station_anchors[i]
        to_station, leg_end_m = station_anchors[i + 1]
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
            baseline_speed = _compute_segment_baseline_speed(edge_speeds, abs_start, abs_end)

            segment = RailSegment(
                segment_id=f"{corridor_id}_SEG_{seg_counter:03d}",
                corridor_id=corridor_id,
                from_station=from_station,
                to_station=to_station,
                geom_dist_start_m=seg_start,
                geom_dist_end_m=seg_end,
                official_cfr_km=None,
                crs=target_crs,
                center_lat=round(float(mid_lat), 6),
                center_lon=round(float(mid_lon), 6),
                line_speed_baseline_kmh=baseline_speed,
                provenance="OBSERVED",
            )
            segments.append(segment)
            geometries.append(sub_geom)
            seg_counter += 1

    records = [seg.model_dump(mode="python") for seg in segments]
    gdf_out = gpd.GeoDataFrame(records, geometry=geometries, crs=target_crs)
    output_parquet_path.parent.mkdir(parents=True, exist_ok=True)
    gdf_out.to_parquet(output_parquet_path, index=False)
    return segments


if __name__ == "__main__":
    raw_path = Path("data/raw/osm_m300_corridor_ways.json")
    if not raw_path.exists():
        fetch_m300_osm_overpass(raw_path)
    out_path = Path("data/processed/segments_m300.parquet")
    built = build_m300_segments(raw_path, out_path)
    total_km = built[-1].geom_dist_end_m / 1000.0 if built else 0.0
    print(f"Generated {len(built)} M300 segments ({total_km:.2f} km) -> {out_path}")
