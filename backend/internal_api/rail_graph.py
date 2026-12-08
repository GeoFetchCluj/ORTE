"""Offline rail polyline graph that keeps national train pins on the tracks (D-79).

Station Owner: P3 (P3_Radu)

Built once, in memory, from the committed `data/processed/romania_rail_network.geojson`
(OSM ODbL 1.0, 3,318 LineStrings, ~12,126 km). It needs no network access.
- Nodes: every LineString vertex, merged with any vertex within `NODE_TOLERANCE_KM`
  (~100 m), so T-junctions and stretch ends connect. Edges: consecutive vertices,
  weighted by haversine km.
- Spatial lookup: a Shapely `STRtree` over the edges in a local equirectangular km
  projection snaps any station (or point) to the nearest point on a rail edge.
- A leg `(prev station -> next station)` is the A* shortest path between the two snapped
  points, cached per coordinate pair, so repeated polls cost a dictionary lookup.
  A leg is rejected when no path exists, or when the path is longer than
  `MAX_DETOUR_RATIO` times the straight line. It is also rejected when a station lies
  more than `MAX_STATION_SNAP_KM` from any rail. A rejected leg falls back to snapping
  the straight-line point onto the nearest rail, so no pin floats in open terrain.
"""

from __future__ import annotations

import heapq
import json
import logging
import math
from bisect import bisect_right
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from shapely.geometry import LineString, Point
from shapely.strtree import STRtree

from backend.internal_api.settings import REPO_ROOT

logger = logging.getLogger(__name__)

RAIL_NETWORK_GEOJSON = REPO_ROOT / "data" / "processed" / "romania_rail_network.geojson"
NODE_TOLERANCE_KM = 0.1
MAX_DETOUR_RATIO = 2.5
MIN_STRAIGHT_KM = 0.5  # detour ratio floor for stations a few hundred metres apart
MAX_STATION_SNAP_KM = 5.0
EARTH_RADIUS_KM = 6371.0088
_REF_LAT = 45.9  # Romania's centre; < 5 % scale error across the country
KM_PER_DEG_LON = 111.320 * math.cos(math.radians(_REF_LAT))
KM_PER_DEG_LAT = 110.574

LatLon = tuple[float, float]


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    d_phi, d_lambda = phi2 - phi1, math.radians(lon2 - lon1)
    a = math.sin(d_phi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(a)))


def initial_bearing(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle initial bearing in [0, 360) degrees; 0 for coincident points."""
    if (lat1, lon1) == (lat2, lon2):
        return 0.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    d_lon = math.radians(lon2 - lon1)
    x = math.sin(d_lon) * math.cos(phi2)
    y = math.cos(phi1) * math.sin(phi2) - math.sin(phi1) * math.cos(phi2) * math.cos(d_lon)
    return round(math.degrees(math.atan2(x, y)) % 360.0, 1) % 360.0


def _to_km(lat: float, lon: float) -> tuple[float, float]:
    return lon * KM_PER_DEG_LON, lat * KM_PER_DEG_LAT


def _from_km(x: float, y: float) -> LatLon:
    return y / KM_PER_DEG_LAT, x / KM_PER_DEG_LON


@dataclass(frozen=True, slots=True, eq=False)
class RailGraph:
    nodes: tuple[LatLon, ...]
    adjacency: tuple[tuple[tuple[int, float], ...], ...]
    edges: tuple[tuple[int, int], ...]
    tree: STRtree
    edge_lines: tuple[LineString, ...]  # projected km, u -> v


@dataclass(frozen=True, slots=True)
class Snap:
    edge: int
    point: LatLon
    distance_km: float


def build_rail_graph(geojson: Path) -> RailGraph:
    """Graph of every LineString vertex (merged within ~100 m) and consecutive edges."""
    features = json.loads(geojson.read_text(encoding="utf-8"))["features"]
    nodes: list[LatLon] = []
    grid: dict[tuple[int, int], list[int]] = {}
    adjacency: list[dict[int, float]] = []

    def node_id(lon: float, lat: float) -> int:
        x, y = _to_km(lat, lon)
        cx, cy = math.floor(x / NODE_TOLERANCE_KM), math.floor(y / NODE_TOLERANCE_KM)
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for i in grid.get((cx + dx, cy + dy), ()):
                    nx, ny = _to_km(*nodes[i])
                    if math.hypot(nx - x, ny - y) <= NODE_TOLERANCE_KM:
                        return i
        nodes.append((lat, lon))
        adjacency.append({})
        grid.setdefault((cx, cy), []).append(len(nodes) - 1)
        return len(nodes) - 1

    for feature in features:
        geometry = feature.get("geometry") or {}
        if geometry.get("type") != "LineString":
            continue
        ids = [node_id(float(lon), float(lat)) for lon, lat, *_ in geometry["coordinates"]]
        for u, v in zip(ids, ids[1:], strict=False):
            if u != v:
                km = haversine_km(*nodes[u], *nodes[v])
                adjacency[u][v] = adjacency[v][u] = min(km, adjacency[u].get(v, math.inf))
    if not any(adjacency):
        raise ValueError(f"{geojson} holds no rail LineStrings")
    _stitch_t_junctions(nodes, adjacency)
    edges = tuple((u, v) for u, links in enumerate(adjacency) for v in links if u < v)
    lines = tuple(LineString([_to_km(*nodes[u]), _to_km(*nodes[v])]) for u, v in edges)
    return RailGraph(
        nodes=tuple(nodes),
        adjacency=tuple(tuple(links.items()) for links in adjacency),
        edges=edges,
        tree=STRtree(lines),
        edge_lines=lines,
    )


def _stitch_t_junctions(nodes: list[LatLon], adjacency: list[dict[int, float]]) -> None:
    """Join each dead-end vertex lying within `NODE_TOLERANCE_KM` of another edge's interior
    (a branch meeting a mainline between two of its sparse vertices) by splitting that
    edge at the projection point."""
    edges = [(u, v) for u, links in enumerate(adjacency) for v in links if u < v]
    lines = [LineString([_to_km(*nodes[u]), _to_km(*nodes[v])]) for u, v in edges]
    tree = STRtree(lines)
    splits: dict[int, list[tuple[float, int]]] = {}
    for node in [n for n, links in enumerate(adjacency) if len(links) == 1]:
        point = Point(_to_km(*nodes[node]))
        candidates = [
            int(i)
            for i in tree.query(point.buffer(NODE_TOLERANCE_KM))
            if node not in edges[int(i)] and lines[int(i)].distance(point) <= NODE_TOLERANCE_KM
        ]
        if candidates:
            edge = min(candidates, key=lambda i: lines[i].distance(point))
            splits.setdefault(edge, []).append((lines[edge].project(point), node))
    for edge, hits in splits.items():
        u, v = edges[edge]
        del adjacency[u][v], adjacency[v][u]
        chain = [u]
        for along, node in sorted(hits):
            x, y = lines[edge].interpolate(along).coords[0]
            nodes.append(_from_km(x, y))
            adjacency.append({})
            joint = len(nodes) - 1
            km = haversine_km(*nodes[joint], *nodes[node])
            adjacency[joint][node] = adjacency[node][joint] = km
            chain.append(joint)
        chain.append(v)
        for a, b in zip(chain, chain[1:], strict=False):
            km = haversine_km(*nodes[a], *nodes[b])
            adjacency[a][b] = adjacency[b][a] = min(km, adjacency[a].get(b, math.inf))


@lru_cache(maxsize=2)
def _default_graph(path: str) -> RailGraph | None:
    try:
        return build_rail_graph(Path(path))
    except (OSError, ValueError, KeyError, TypeError) as exc:
        logger.warning("rail graph unavailable (%s); off-corridor pins use straight lines", exc)
        return None


def load_rail_graph(geojson: Path | None = None) -> RailGraph | None:
    """The committed national network graph (a frozen archive artifact, built once per
    process), or None if it is absent or unreadable."""
    return _default_graph(str(geojson or RAIL_NETWORK_GEOJSON))


def snap(graph: RailGraph, lat: float, lon: float) -> Snap:
    """Nearest point on any rail edge."""
    point = Point(_to_km(lat, lon))
    edge = int(graph.tree.nearest(point))
    line = graph.edge_lines[edge]
    nearest = line.interpolate(line.project(point))
    return Snap(edge, _from_km(nearest.x, nearest.y), line.distance(point))


@dataclass(frozen=True, slots=True)
class RailLeg:
    """A polyline along the rails with cumulative haversine km."""

    points: tuple[LatLon, ...]
    cumulative_km: tuple[float, ...]

    @property
    def length_km(self) -> float:
        return self.cumulative_km[-1]

    def at(self, fraction: float) -> tuple[float, float, float]:
        """(lat, lon, track-tangent bearing) `fraction` of the way along the leg."""
        if len(self.points) == 1 or self.length_km <= 0:
            return *self.points[0], 0.0
        target = min(max(fraction, 0.0), 1.0) * self.length_km
        i = min(bisect_right(self.cumulative_km, target), len(self.points) - 1)
        start, end = self.points[i - 1], self.points[i]
        piece = self.cumulative_km[i] - self.cumulative_km[i - 1]
        share = 0.0 if piece <= 0 else (target - self.cumulative_km[i - 1]) / piece
        lat = start[0] + share * (end[0] - start[0])
        lon = start[1] + share * (end[1] - start[1])
        return lat, lon, initial_bearing(*start, *end)


def _leg(points: list[LatLon]) -> RailLeg:
    deduped = [points[0]] + [p for prev, p in zip(points, points[1:], strict=False) if p != prev]
    cumulative = [0.0]
    for prev, point in zip(deduped, deduped[1:], strict=False):
        cumulative.append(cumulative[-1] + haversine_km(*prev, *point))
    return RailLeg(tuple(deduped), tuple(cumulative))


def shortest_rail_leg(graph: RailGraph, a: LatLon, b: LatLon) -> RailLeg | None:
    """A* path along the rails between the snaps of `a` and `b`, or None (see module doc)."""
    snap_a, snap_b = snap(graph, *a), snap(graph, *b)
    if max(snap_a.distance_km, snap_b.distance_km) > MAX_STATION_SNAP_KM:
        return None
    budget = MAX_DETOUR_RATIO * max(haversine_km(*a, *b), MIN_STRAIGHT_KM)
    if snap_a.edge == snap_b.edge:
        leg = _leg([snap_a.point, snap_b.point])
        return leg if leg.length_km <= budget else None

    target = snap_b.point
    tails = {n: haversine_km(*graph.nodes[n], *target) for n in graph.edges[snap_b.edge]}
    best: dict[int, float] = {}
    parent: dict[int, int] = {}
    heap: list[tuple[float, float, int]] = []
    for n in graph.edges[snap_a.edge]:
        g = haversine_km(*snap_a.point, *graph.nodes[n])
        best[n], parent[n] = g, -1
        heapq.heappush(heap, (g + tails.get(n, haversine_km(*graph.nodes[n], *target)), g, n))
    goal_cost, goal_node = math.inf, -1
    while heap:
        f, g, node = heapq.heappop(heap)
        if f >= goal_cost or f > budget:
            break
        if g > best.get(node, math.inf):
            continue
        if node in tails and g + tails[node] < goal_cost:
            goal_cost, goal_node = g + tails[node], node
        for nxt, km in graph.adjacency[node]:
            g_next = g + km
            if g_next < best.get(nxt, math.inf):
                best[nxt], parent[nxt] = g_next, node
                h = haversine_km(*graph.nodes[nxt], *target)
                heapq.heappush(heap, (g_next + h, g_next, nxt))
    if goal_node < 0 or goal_cost > budget:
        return None
    path = [goal_node]
    while parent[path[-1]] >= 0:
        path.append(parent[path[-1]])
    return _leg([snap_a.point, *(graph.nodes[n] for n in reversed(path)), snap_b.point])


@lru_cache(maxsize=16_384)
def _cached_leg(a: LatLon, b: LatLon, graph: RailGraph) -> RailLeg | None:
    return shortest_rail_leg(graph, a, b)


def rail_position(
    a: LatLon, b: LatLon, fraction: float, graph: RailGraph | None = None
) -> tuple[float, float, float]:
    """(lat, lon, bearing) `fraction` of the way from station `a` to station `b` on the rails.

    Falls back to the straight-line point snapped onto the nearest rail (bearing along
    that rail, oriented towards `b`), and to the plain straight line with no graph.
    """
    graph = graph or load_rail_graph()
    if graph is None:
        lat = a[0] + fraction * (b[0] - a[0])
        lon = a[1] + fraction * (b[1] - a[1])
        return lat, lon, initial_bearing(*a, *b)
    leg = _cached_leg(a, b, graph)
    if leg is not None:
        return leg.at(fraction)
    chord = (a[0] + fraction * (b[0] - a[0]), a[1] + fraction * (b[1] - a[1]))
    snapped = snap(graph, *chord)
    u, v = (graph.nodes[n] for n in graph.edges[snapped.edge])
    bearing = initial_bearing(*u, *v)
    heading = initial_bearing(*a, *b)
    if abs((bearing - heading + 180.0) % 360.0 - 180.0) > 90.0:  # run along the rail towards b
        bearing = initial_bearing(*v, *u)
    return *snapped.point, bearing
