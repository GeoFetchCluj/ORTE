"""Offline rail geometry and route interpolation for the public train radar."""

from __future__ import annotations

import json
import math
from bisect import bisect_right
from dataclasses import dataclass
from functools import lru_cache, partial
from heapq import heappop, heappush
from itertools import accumulate, pairwise
from pathlib import Path
from typing import Any

from shapely.geometry import LineString, Point
from shapely.strtree import STRtree

_KM_PER_DEG_LON = 111.320 * math.cos(math.radians(45.9))
_KM_PER_DEG_LAT = 110.574
_JOIN_KM = 0.1
_SNAP_LIMIT_KM = 5.0
_DETOUR_RATIO = 2.5
_DETOUR_FLOOR_KM = 0.5

Coordinate = tuple[float, float]


@dataclass(frozen=True, slots=True)
class _Track:
    coordinates: tuple[Coordinate, ...]  # GeoJSON longitude, latitude
    line_class: str


def _coordinates(raw: object) -> tuple[Coordinate, ...]:
    if not isinstance(raw, list) or len(raw) < 2:
        return ()
    result: list[Coordinate] = []
    for pair in raw:
        if not isinstance(pair, list) or len(pair) < 2:
            return ()
        lon, lat = pair[:2]
        if type(lon) not in (int, float) or type(lat) not in (int, float):
            return ()
        if not (-180 <= lon <= 180 and -90 <= lat <= 90):
            return ()
        result.append((float(lon), float(lat)))
    return tuple(result) if any(point != result[0] for point in result) else ()


@lru_cache(maxsize=2)
def _load_tracks(path: Path) -> tuple[_Track, ...]:
    raw = json.loads(path.read_bytes())
    if not isinstance(raw, dict) or raw.get("type") != "FeatureCollection":
        raise ValueError("Rail geometry must be a GeoJSON FeatureCollection")
    features = raw.get("features")
    if not isinstance(features, list):
        raise ValueError("Rail GeoJSON must contain a feature list")

    tracks = []
    for feature in features:
        if not isinstance(feature, dict) or feature.get("type") != "Feature":
            continue
        geometry = feature.get("geometry")
        if not isinstance(geometry, dict) or geometry.get("type") != "LineString":
            continue
        coordinates = _coordinates(geometry.get("coordinates"))
        if coordinates:
            properties = feature.get("properties")
            usage = None
            if isinstance(properties, dict):
                usage = properties.get("line_class", properties.get("usage"))
            line_class = usage if usage in ("main", "branch") else "rail"
            tracks.append(_Track(coordinates, line_class))
    if not tracks:
        raise ValueError("Rail GeoJSON has no valid lines")
    return tuple(tracks)


def load_public_rail_network(path: Path) -> dict[str, Any]:
    """Return only public rail geometry and allowlisted line classifications."""
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {
                    "type": "LineString",
                    "coordinates": [list(point) for point in track.coordinates],
                },
                "properties": {"line_class": track.line_class},
            }
            for track in _load_tracks(path)
        ],
    }


def _project(lat: float, lon: float) -> Coordinate:
    return lon * _KM_PER_DEG_LON, lat * _KM_PER_DEG_LAT


@dataclass(frozen=True, slots=True)
class _Leg:
    points: tuple[Coordinate, ...]
    distances: tuple[float, ...]

    def at(self, fraction: float) -> tuple[float, float, float]:
        if len(self.points) == 1:
            x, y = self.points[0]
            return y / _KM_PER_DEG_LAT, x / _KM_PER_DEG_LON, 0.0
        target = fraction * self.distances[-1]
        index = min(bisect_right(self.distances, target), len(self.points) - 1)
        x, y = self.points[index - 1]
        next_x, next_y = self.points[index]
        east, north = next_x - x, next_y - y
        share = (target - self.distances[index - 1]) / math.hypot(east, north)
        bearing = math.degrees(math.atan2(east, north)) % 360.0
        return (y + share * north) / _KM_PER_DEG_LAT, (x + share * east) / _KM_PER_DEG_LON, bearing


def _make_leg(start: Coordinate, *tail: Coordinate) -> _Leg:
    points = (start, *(point for prev, point in pairwise((start, *tail)) if point != prev))
    distances = tuple(accumulate((math.dist(a, b) for a, b in pairwise(points)), initial=0.0))
    return _Leg(points, distances)


class RailGraph:
    """One fixed topology with bounded caches for station snaps and directed legs."""

    def __init__(
        self,
        nodes: tuple[Coordinate, ...],
        links: tuple[tuple[tuple[int, float], ...], ...],
        edges: tuple[tuple[int, int], ...],
        lines: tuple[LineString, ...],
    ) -> None:
        self.nodes = nodes
        self.links = links
        self.edges = edges
        self._snap_point = lru_cache(maxsize=4096)(partial(_snap, STRtree(lines), lines))
        self._route = lru_cache(maxsize=16384)(partial(_find_leg, self))

    def position_on_leg(
        self, lat1: float, lon1: float, lat2: float, lon2: float, fraction: float
    ) -> tuple[float, float, float] | None:
        """Return latitude, longitude and forward track bearing for a modeled train leg."""
        if not (
            -90 <= lat1 <= 90
            and -90 <= lat2 <= 90
            and -180 <= lon1 <= 180
            and -180 <= lon2 <= 180
            and math.isfinite(fraction)
        ):
            return None
        leg = self._route(_project(lat1, lon1), _project(lat2, lon2))
        return None if leg is None else leg.at(max(0.0, min(fraction, 1.0)))

    def route_coordinates(
        self, stops: tuple[tuple[float, float], ...] | list[tuple[float, float]]
    ) -> list[list[float]]:
        """Return curved GeoJSON [lon, lat] coordinates following the rail graph between stops."""
        coords: list[list[float]] = []

        def _append(lon: float, lat: float) -> None:
            pair = [round(lon, 5), round(lat, 5)]
            if not coords or coords[-1] != pair:
                coords.append(pair)

        for (lat1, lon1), (lat2, lon2) in pairwise(stops):
            leg = self._route(_project(lat1, lon1), _project(lat2, lon2))
            if leg is None:
                _append(lon1, lat1)
                _append(lon2, lat2)
                continue
            for x, y in leg.points:
                _append(x / _KM_PER_DEG_LON, y / _KM_PER_DEG_LAT)
        return coords


def _snap(
    index: STRtree, lines: tuple[LineString, ...], point: Coordinate
) -> tuple[int, Coordinate] | None:
    geometry = Point(point)
    edge = int(index.nearest(geometry))
    line = lines[edge]
    if line.distance(geometry) > _SNAP_LIMIT_KM:
        return None
    x, y = line.interpolate(line.project(geometry)).coords[0]
    return edge, (x, y)


def _find_leg(graph: RailGraph, start: Coordinate, end: Coordinate) -> _Leg | None:
    first, last = graph._snap_point(start), graph._snap_point(end)
    if first is None or last is None:
        return None

    start_edge, start_point = first
    end_edge, end_point = last
    budget = max(math.dist(start, end), _DETOUR_FLOOR_KM) * _DETOUR_RATIO
    if start_edge == end_edge:
        if math.dist(start_point, end_point) > budget:
            return None
        return _make_leg(start_point, end_point)

    targets = set(graph.edges[end_edge])
    distances = {}
    previous: dict[int, int | None] = {}
    queue = []
    for node in graph.edges[start_edge]:
        traveled = math.dist(start_point, graph.nodes[node])
        distances[node] = traveled
        previous[node] = None
        estimate = traveled + math.dist(graph.nodes[node], end_point)
        heappush(queue, (estimate, traveled, node))

    # A destination edge endpoint can reach the snapped point directly. Its
    # heuristic is that remaining piece, so the first reached target is optimal.
    while queue:
        estimate, traveled, node = heappop(queue)
        if estimate > budget:
            break
        if traveled > distances[node]:
            continue
        if node in targets:
            points = [end_point]
            current: int | None = node
            while current is not None:
                points.append(graph.nodes[current])
                current = previous[current]
            points.append(start_point)
            return _make_leg(*reversed(points))
        for neighbor, length in graph.links[node]:
            cost = traveled + length
            if cost < distances.get(neighbor, math.inf):
                remaining = math.dist(graph.nodes[neighbor], end_point)
                if cost + remaining <= budget:
                    distances[neighbor] = cost
                    previous[neighbor] = node
                    heappush(queue, (cost + remaining, cost, neighbor))
    return None


def _connect(nodes: list[Coordinate], links: list[dict[int, float]], a: int, b: int) -> None:
    if a != b:
        links[a][b] = links[b][a] = math.dist(nodes[a], nodes[b])


def _edge_ids(links: list[dict[int, float]]) -> tuple[tuple[int, int], ...]:
    return tuple((a, b) for a, neighbors in enumerate(links) for b in neighbors if a < b)


def _stitch_junctions(nodes: list[Coordinate], links: list[dict[int, float]]) -> None:
    """Split long edges where a branch endpoint meets a sparse mainline interior."""
    edges = _edge_ids(links)
    lines = tuple(LineString((nodes[a], nodes[b])) for a, b in edges)
    index = STRtree(lines)
    splits: dict[int, list[tuple[float, int]]] = {}
    for node, neighbors in enumerate(links):
        if len(neighbors) != 1:
            continue
        point = Point(nodes[node])
        hits = []
        for value in index.query(point, predicate="dwithin", distance=_JOIN_KM):
            edge = int(value)
            if node not in edges[edge]:
                along = lines[edge].project(point)
                if 0 < along < lines[edge].length:
                    hits.append((lines[edge].distance(point), edge, along))
        if hits:
            _, edge, along = min(hits)
            splits.setdefault(edge, []).append((along, node))

    for edge, branches in splits.items():
        a, b = edges[edge]
        del links[a][b], links[b][a]
        chain = [a]
        for along, node in sorted(branches):
            x, y = lines[edge].interpolate(along).coords[0]
            joint = chain[-1]
            if nodes[joint] != (x, y):
                joint = node
                if nodes[node] != (x, y):
                    joint = len(nodes)
                    nodes.append((x, y))
                    links.append({})
                chain.append(joint)
            _connect(nodes, links, joint, node)
        for prev, current in pairwise([*chain, b]):
            _connect(nodes, links, prev, current)


@lru_cache(maxsize=2)
def load_rail_graph(path: Path) -> RailGraph:
    """Build and cache the routed topology using the same allowlisted public lines."""
    nodes: list[Coordinate] = []
    links: list[dict[int, float]] = []
    grid: dict[tuple[int, int], list[int]] = {}

    def node_id(point: Coordinate) -> int:
        cx, cy = (math.floor(axis / _JOIN_KM) for axis in point)
        nearest = None
        closest = _JOIN_KM
        for x in range(cx - 1, cx + 2):
            for y in range(cy - 1, cy + 2):
                for node in grid.get((x, y), ()):
                    distance = math.dist(nodes[node], point)
                    if distance <= closest:
                        closest, nearest = distance, node
        if nearest is not None:
            return nearest
        node = len(nodes)
        nodes.append(point)
        links.append({})
        grid.setdefault((cx, cy), []).append(node)
        return node

    for track in _load_tracks(path):
        vertex_ids = (node_id(_project(lat, lon)) for lon, lat in track.coordinates)
        for a, b in pairwise(vertex_ids):
            _connect(nodes, links, a, b)
    if not any(links):
        raise ValueError("Rail geometry has no usable graph edges")

    _stitch_junctions(nodes, links)
    edges = _edge_ids(links)
    lines = tuple(LineString((nodes[a], nodes[b])) for a, b in edges)
    return RailGraph(
        nodes=tuple(nodes),
        links=tuple(tuple(row.items()) for row in links),
        edges=edges,
        lines=lines,
    )
