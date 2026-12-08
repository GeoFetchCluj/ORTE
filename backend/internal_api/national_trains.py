"""All-Romania active train positions for the Ops Console live map (D-76).

Station Owner: P3 (P3_Radu)
Contract: `NationalTrainsResponse` / `GET /api/internal/national-trains`

Fleet catalog (graceful dual mode, chosen per request):
- `FULL_ROMANIA_CFR_XML`: `data/processed/romania_trains_fleet.parquet`, built by
  `cfr_xml_etl.py --build-national-fleet` from every train of the official data.gov.ro
  CFR Călători 2025-2026 XML (OGL-ROU-1.0) + P2's OSM station index (ODbL 1.0).
- `ANCHOR_CORRIDORS_ONLY`: until that Parquet exists (or if it fails to load), the 3
  committed anchor trains (`IRN 473`, `IR 1581`, `IR 1661`) from `irn473_schedule.parquet`
  + `anchor_trains_schedule.parquet`, positioned on their corridor-linked timing points.

Timetable positions (`TIMETABLE_INTERPOLATED` / `MODELED` / `SCHEDULE_ONLY`) are linear in
time between consecutive geo-positioned timing points (stops AND timed passes). A leg
whose two ends lie on the same deep corridor is interpolated along the OSM track
chainage (exact `segment_id` + `progress_m` metres into it); any other leg is a straight
line between the two stations. Times are seconds after the origin day's local midnight,
so an overnight trip is found on the next calendar day under its origin `service_date`
(IRN 473 of 11 Dec passes Brazi - Buftea on the morning of 12 Dec). DST jumps are ignored.

Live overrides come only from the RAM-only Zone 2 -> 1 bridge store (120 s GDPR TTL):
`GPS_AGGREGATED` + `HIGH_CONCORDANT` -> `GPS_AGGREGATED` / `OBSERVED`; `DEMO_REPLAY` ->
`DEMO_REPLAY` / `HYPOTHETICAL`; `LOW_SINGLE`, `DISCORDANT` GPS and every other source are
never shown. Once a record expires the train reverts to its timetable position.
"""

from __future__ import annotations

import json
import logging
import math
from bisect import bisect_right
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

import pyarrow.parquet as pq
from pydantic import ValidationError
from shapely.geometry import LineString

from backend.internal_api.cfr_xml_etl import (
    FLEET_OUTPUT,
    SECONDS_PER_DAY,
    hhmm_local,
    segment_point,
    station_chainage_m,
)
from backend.internal_api.store import (
    ANCHOR_TRAINS_PARQUET,
    CORRIDOR_IDS,
    SCHEDULE_PARQUET,
    ParsedCalendar,
    calendar_runs_on,
    get_rail_segment,
    load_rail_segments,
    parse_calendars,
    train_lookup_key,
)
from backend.internal_api.telemetry_bridge import TELEMETRY_EXPIRY_SEC, LatestTelemetryStore
from contracts.schemas import (
    AggregatedTrainTelemetry,
    NationalTrainPosition,
    NationalTrainsResponse,
    RailSegment,
)

logger = logging.getLogger(__name__)

FleetScope = Literal["FULL_ROMANIA_CFR_XML", "ANCHOR_CORRIDORS_ONLY"]
FLEET_PARQUET = FLEET_OUTPUT  # read at call time: building it later needs no restart
CORRIDOR_FILTERS: tuple[str, ...] = ("ALL", *CORRIDOR_IDS)
ANCHOR_TRAIN_KEYS = frozenset({"IRN473", "IR1581", "IR1661"})
TRIP_DAY_WINDOW = 3  # trips that left up to 2 days before the evaluated date
BEARING_PROBE_M = 25.0
UNKNOWN_TERMINUS = "Unknown (live bridge only)"
FLEET_COLUMNS = (
    "train_number",
    "train_category",
    "origin",
    "destination",
    "calendar_json",
    "seq",
    "station_name",
    "arrival_abs_sec",
    "departure_abs_sec",
    "lat",
    "lon",
    "corridor_id",
    "segment_id",
    "chainage_m",
)
ANCHOR_COLUMNS = (
    "train_number",
    "train_category",
    "origin",
    "destination",
    "calendar_json",
    "seq",
    "station_name",
    "arrival_abs_sec",
    "departure_abs_sec",
    "segment_id",
)


# ------------------------------------------------------------------------------
# Fleet catalog
# ------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class FleetPoint:
    """One geo-positioned timing point; times in seconds after origin-day midnight."""

    station_name: str
    arrive: int
    depart: int
    lat: float
    lon: float
    corridor_id: str | None = None
    segment_id: str | None = None
    chainage_m: float | None = None


@dataclass(frozen=True, slots=True)
class FleetTrain:
    train_number: str
    train_category: str
    origin: str
    destination: str
    calendars: tuple[ParsedCalendar, ...]
    points: tuple[FleetPoint, ...]
    is_anchor: bool

    @property
    def lookup_key(self) -> str:
        return train_lookup_key(self.train_number)


@dataclass(frozen=True, slots=True, eq=False)  # identity hash: cheap lru_cache key
class FleetCatalog:
    scope: FleetScope
    trains: tuple[FleetTrain, ...]

    def find(self, train_number: str) -> FleetTrain | None:
        return _catalog_index(self).get(train_lookup_key(train_number))


@lru_cache(maxsize=4)
def _catalog_index(catalog: FleetCatalog) -> dict[str, FleetTrain]:
    index: dict[str, FleetTrain] = {}
    for train in catalog.trains:
        index.setdefault(train.lookup_key, train)
        index.setdefault(train.train_number.split()[-1], train)  # bare number, e.g. "473"
    return index


def _records(path: Path, columns: tuple[str, ...]) -> list[dict[str, Any]]:
    frame = pq.read_table(path, columns=list(columns)).to_pandas()
    frame = frame.sort_values(["train_number", "seq"], kind="stable")
    return frame.astype(object).where(frame.notna(), None).to_dict(orient="records")


def _grouped(records: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    groups: list[list[dict[str, Any]]] = []
    for record in records:
        if groups and groups[-1][0]["train_number"] == record["train_number"]:
            groups[-1].append(record)
        else:
            groups.append([record])
    return groups


def _times(record: dict[str, Any]) -> tuple[int, int]:
    arrival, departure = record["arrival_abs_sec"], record["departure_abs_sec"]
    arrive = int(arrival if arrival is not None else departure)
    depart = int(departure if departure is not None else arrival)
    return arrive, depart


def _train(rows: list[dict[str, Any]], points: list[FleetPoint]) -> FleetTrain:
    head = rows[0]
    number = str(head["train_number"])
    return FleetTrain(
        train_number=number,
        train_category=str(head["train_category"] or "CFR").replace("-", "") or "CFR",
        origin=str(head["origin"]),
        destination=str(head["destination"]),
        calendars=parse_calendars(json.loads(head["calendar_json"])),
        points=tuple(points),
        is_anchor=train_lookup_key(number) in ANCHOR_TRAIN_KEYS,
    )


@lru_cache(maxsize=2)
def _full_catalog(path: str, _mtime_ns: int, _size: int) -> FleetCatalog:
    """The all-Romania fleet, parsed once per file version."""
    trains = []
    for rows in _grouped(_records(Path(path), FLEET_COLUMNS)):
        points = [
            FleetPoint(
                station_name=str(r["station_name"]),
                arrive=(times := _times(r))[0],
                depart=times[1],
                lat=float(r["lat"]),
                lon=float(r["lon"]),
                corridor_id=r["corridor_id"],
                segment_id=r["segment_id"],
                chainage_m=None if r["chainage_m"] is None else float(r["chainage_m"]),
            )
            for r in rows
        ]
        if len(points) >= 2:
            trains.append(_train(rows, points))
    if not trains:
        raise ValueError(f"{path} holds no positioned trains")
    return FleetCatalog("FULL_ROMANIA_CFR_XML", tuple(trains))


@lru_cache(maxsize=1)
def _anchor_catalog() -> FleetCatalog:
    """The committed anchor trains, positioned on their corridor-linked timing points."""
    segments = {s.segment_id: s for s in load_rail_segments()}
    trains: list[FleetTrain] = []
    seen: set[str] = set()
    for parquet in (SCHEDULE_PARQUET, ANCHOR_TRAINS_PARQUET):
        if not parquet.exists():
            continue
        for rows in _grouped(_records(parquet, ANCHOR_COLUMNS)):
            points = []
            for r in rows:
                segment = segments.get(r["segment_id"]) if r["segment_id"] else None
                if segment is None:
                    continue
                chainage = station_chainage_m(r["station_name"], segment)
                lat, lon = segment_point(segment, chainage)
                arrive, depart = _times(r)
                points.append(
                    FleetPoint(
                        str(r["station_name"]),
                        arrive,
                        depart,
                        lat,
                        lon,
                        segment.corridor_id,
                        segment.segment_id,
                        chainage,
                    )
                )
            train = _train(rows, points)
            if len(points) >= 2 and train.lookup_key not in seen:
                seen.add(train.lookup_key)
                trains.append(train)
    return FleetCatalog("ANCHOR_CORRIDORS_ONLY", tuple(trains))


def load_fleet_catalog(fleet_path: Path | None = None) -> FleetCatalog:
    """The full fleet when its Parquet is present and loads, else the anchor fallback."""
    fleet_path = fleet_path or FLEET_PARQUET
    if fleet_path.exists():
        stat = fleet_path.stat()
        try:
            return _full_catalog(str(fleet_path), stat.st_mtime_ns, stat.st_size)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            logger.warning("%s unusable (%s); serving ANCHOR_CORRIDORS_ONLY", fleet_path, exc)
    return _anchor_catalog()


# ------------------------------------------------------------------------------
# Corridor track geometry
# ------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class _Track:
    starts: tuple[float, ...]
    segments: tuple[RailSegment, ...]
    lines: tuple[LineString | None, ...]
    sections: dict[tuple[str, str], tuple[float, float]]


@dataclass(frozen=True, slots=True)
class TrackFix:
    lat: float
    lon: float
    bearing_deg: float
    segment: RailSegment
    progress_m: float


@lru_cache(maxsize=1)
def _tracks() -> dict[str, _Track]:
    by_corridor: dict[str, list[RailSegment]] = {}
    for segment in load_rail_segments():
        by_corridor.setdefault(segment.corridor_id, []).append(segment)
    tracks = {}
    for corridor_id, segments in by_corridor.items():
        segments.sort(key=lambda s: s.geom_dist_start_m)
        sections: dict[tuple[str, str], tuple[float, float]] = {}
        for s in segments:
            key = (s.from_station, s.to_station)
            start, end = sections.get(key, (s.geom_dist_start_m, s.geom_dist_end_m))
            sections[key] = (min(start, s.geom_dist_start_m), max(end, s.geom_dist_end_m))
        tracks[corridor_id] = _Track(
            starts=tuple(s.geom_dist_start_m for s in segments),
            segments=tuple(segments),
            lines=tuple(
                LineString(s.geometry_geojson.coordinates)
                if s.geometry_geojson and len(s.geometry_geojson.coordinates) >= 2
                else None
                for s in segments
            ),
            sections=sections,
        )
    return tracks


def _locate(track: _Track, chainage_m: float) -> tuple[float, float, RailSegment, float]:
    i = min(max(bisect_right(track.starts, chainage_m) - 1, 0), len(track.segments) - 1)
    segment, line = track.segments[i], track.lines[i]
    length = segment.geom_dist_end_m - segment.geom_dist_start_m
    offset = min(max(chainage_m - segment.geom_dist_start_m, 0.0), length)
    if line is None:
        return segment.center_lat, segment.center_lon, segment, offset
    point = line.interpolate(offset / length, normalized=True)
    return point.y, point.x, segment, offset


def initial_bearing(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle initial bearing in [0, 360) degrees; 0 for coincident points."""
    if (lat1, lon1) == (lat2, lon2):
        return 0.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    d_lon = math.radians(lon2 - lon1)
    x = math.sin(d_lon) * math.cos(phi2)
    y = math.cos(phi1) * math.sin(phi2) - math.sin(phi1) * math.cos(phi2) * math.cos(d_lon)
    return round(math.degrees(math.atan2(x, y)) % 360.0, 1) % 360.0


def track_fix(corridor_id: str, chainage_m: float, heading: int) -> TrackFix | None:
    """Point on the corridor track at `chainage_m`; `heading` +1 = increasing chainage."""
    track = _tracks().get(corridor_id)
    if track is None:
        return None
    lat, lon, segment, offset = _locate(track, chainage_m)
    lo, hi = chainage_m - BEARING_PROBE_M, chainage_m + BEARING_PROBE_M
    behind, ahead = (lo, hi) if heading >= 0 else (hi, lo)
    b_lat, b_lon, *_ = _locate(track, behind)
    a_lat, a_lon, *_ = _locate(track, ahead)
    return TrackFix(lat, lon, initial_bearing(b_lat, b_lon, a_lat, a_lon), segment, offset)


# ------------------------------------------------------------------------------
# Timetable interpolation (MODELED)
# ------------------------------------------------------------------------------


def timetable_position(
    train: FleetTrain, service_date: date, t_sec: int
) -> NationalTrainPosition | None:
    """Interpolated position `t_sec` after `service_date`'s local midnight, or None."""
    points = train.points
    if not points[0].depart <= t_sec <= points[-1].arrive:
        return None
    i = bisect_right(points, t_sec, key=lambda p: p.arrive) - 1
    if i >= len(points) - 1:  # standing at the destination
        i, fraction = len(points) - 2, 1.0
    else:
        i = max(i, 0)
        a, b = points[i], points[i + 1]
        span = b.arrive - a.depart
        if t_sec <= a.depart:  # dwelling at `a`
            fraction = 0.0
        else:
            fraction = 1.0 if span <= 0 else min(1.0, (t_sec - a.depart) / span)
    a, b = points[i], points[i + 1]

    fix = None
    if (
        a.corridor_id is not None
        and a.corridor_id == b.corridor_id
        and a.chainage_m is not None
        and b.chainage_m is not None
    ):
        chainage = a.chainage_m + fraction * (b.chainage_m - a.chainage_m)
        fix = track_fix(a.corridor_id, chainage, 1 if b.chainage_m >= a.chainage_m else -1)
    if fix is not None:
        geo: dict[str, Any] = {
            "lat": fix.lat,
            "lon": fix.lon,
            "bearing_deg": fix.bearing_deg,
            "corridor_id": fix.segment.corridor_id,
            "segment_id": fix.segment.segment_id,
            "progress_m": round(fix.progress_m, 1),
        }
    else:
        geo = {
            "lat": a.lat + fraction * (b.lat - a.lat),
            "lon": a.lon + fraction * (b.lon - a.lon),
            "bearing_deg": initial_bearing(a.lat, a.lon, b.lat, b.lon),
        }
    geo["lat"], geo["lon"] = round(geo["lat"], 5), round(geo["lon"], 5)
    try:
        return NationalTrainPosition(
            train_number=train.train_number,
            train_category=train.train_category,
            service_date=service_date,
            origin=train.origin,
            destination=train.destination,
            prev_station=a.station_name,
            next_station=b.station_name,
            prev_departure_local=hhmm_local(a.depart),
            next_arrival_local=hhmm_local(b.arrive),
            leg_progress_pct=round(100.0 * fraction, 1),
            is_anchor_train=train.is_anchor,
            position_source="TIMETABLE_INTERPOLATED",
            provenance="MODELED",
            confidence_class="SCHEDULE_ONLY",
            **geo,
        )
    except ValidationError:  # e.g. a leg outside the contract's Romania bounding box
        logger.debug("skipping %s: position outside the contract bounds", train.train_number)
        return None


# ------------------------------------------------------------------------------
# Live Zone 2 -> Zone 1 bridge overrides (OBSERVED / HYPOTHETICAL, 120 s TTL)
# ------------------------------------------------------------------------------

_BRIDGE_CLASSES: dict[str, tuple[str, str, str]] = {
    "GPS_AGGREGATED": ("GPS_AGGREGATED", "OBSERVED", "HIGH_CONCORDANT"),
    "DEMO_REPLAY": ("DEMO_REPLAY", "HYPOTHETICAL", "DEMO_REPLAY"),
}


def bridge_class(telemetry: AggregatedTrainTelemetry) -> tuple[str, str, str] | None:
    """(position_source, provenance, confidence_class), or None if never shown in Zone 1."""
    confidence, source = telemetry.confidence_class, telemetry.source_type
    if confidence == "LOW_SINGLE":
        return None
    if source == "GPS_AGGREGATED" and confidence != "HIGH_CONCORDANT":
        return None
    return _BRIDGE_CLASSES.get(source)


def bridged_position(
    telemetry: AggregatedTrainTelemetry,
    timetable: NationalTrainPosition | None,
    train: FleetTrain | None,
) -> NationalTrainPosition | None:
    """Override (or create) a pin from one live bridge record; None if not placeable."""
    classes = bridge_class(telemetry)
    segment = get_rail_segment(telemetry.segment_id)
    if classes is None or segment is None:
        return None
    position_source, provenance, confidence_class = classes
    length = segment.geom_dist_end_m - segment.geom_dist_start_m
    chainage = segment.geom_dist_start_m + min(telemetry.progress_m, length)
    up = telemetry.trip_key.direction == "UP"
    fix = track_fix(segment.corridor_id, chainage, -1 if up else 1)
    if fix is None:
        return None
    age = min(telemetry.observation_age_sec, TELEMETRY_EXPIRY_SEC)
    live = {
        "lat": round(fix.lat, 5),
        "lon": round(fix.lon, 5),
        "bearing_deg": fix.bearing_deg,
        "corridor_id": segment.corridor_id,
        "segment_id": segment.segment_id,
        "progress_m": round(fix.progress_m, 1),
        "position_source": position_source,
        "provenance": provenance,
        "confidence_class": confidence_class,
        "observation_age_sec": age,
        "ttl_remaining_sec": max(0, TELEMETRY_EXPIRY_SEC - age),
    }
    if timetable is not None:
        return NationalTrainPosition.model_validate({**timetable.model_dump(), **live})

    # Not timetable-active (e.g. running late): station-bounded section of the segment.
    sec_start, sec_end = _tracks()[segment.corridor_id].sections[
        (segment.from_station, segment.to_station)
    ]
    pct = 100.0 * (chainage - sec_start) / max(sec_end - sec_start, 1e-9)
    prev_station, next_station = segment.from_station, segment.to_station
    if up:
        pct, prev_station, next_station = 100.0 - pct, next_station, prev_station
    number = train.train_number if train else telemetry.trip_key.train_number
    category = train.train_category if train else (number.split()[0] if " " in number else "")
    return NationalTrainPosition(
        train_number=number,
        train_category=category or "CFR",
        operator=telemetry.trip_key.operator,
        service_date=telemetry.trip_key.service_date,
        origin=train.origin if train else UNKNOWN_TERMINUS,
        destination=train.destination if train else UNKNOWN_TERMINUS,
        prev_station=prev_station,
        next_station=next_station,
        leg_progress_pct=round(min(max(pct, 0.0), 100.0), 1),
        is_anchor_train=train_lookup_key(number) in ANCHOR_TRAIN_KEYS,
        **live,
    )


# ------------------------------------------------------------------------------
# Response
# ------------------------------------------------------------------------------


def build_national_trains(
    *,
    service_date: date,
    at_seconds: int,
    telemetry: LatestTelemetryStore,
    corridor_filter: str = "ALL",
    catalog: FleetCatalog | None = None,
    now_utc: datetime | None = None,
) -> NationalTrainsResponse:
    """Every train active at `at_seconds` after `service_date`'s local midnight.

    Bridge records override the timetable pin of their trip (train + origin date) when
    that trip started within the last `TRIP_DAY_WINDOW` days of `service_date`.
    """
    if corridor_filter not in CORRIDOR_FILTERS:
        raise ValueError(f"unknown corridor_id {corridor_filter!r}")
    if not 0 <= at_seconds < SECONDS_PER_DAY:
        raise ValueError("at_seconds must lie within one day")
    catalog = catalog or load_fleet_catalog()
    origin_dates = [service_date - timedelta(days=k) for k in range(TRIP_DAY_WINDOW)]

    positions: dict[tuple[str, date], NationalTrainPosition] = {}
    for train in catalog.trains:
        for days_back, origin_date in enumerate(origin_dates):
            t_sec = at_seconds + days_back * SECONDS_PER_DAY
            if not train.points[0].depart <= t_sec <= train.points[-1].arrive:
                continue
            if not calendar_runs_on(train.calendars, origin_date):
                continue
            if (position := timetable_position(train, origin_date, t_sec)) is not None:
                positions[(train.lookup_key, origin_date)] = position

    for record in telemetry.active():
        if record.trip_key.service_date not in origin_dates:
            continue
        train = catalog.find(record.trip_key.train_number)
        lookup = train.lookup_key if train else train_lookup_key(record.trip_key.train_number)
        key = (lookup, record.trip_key.service_date)
        if (bridged := bridged_position(record, positions.get(key), train)) is not None:
            positions[key] = bridged

    trains = sorted(
        (p for p in positions.values() if corridor_filter in ("ALL", p.corridor_id)),
        key=lambda p: (
            p.position_source == "TIMETABLE_INTERPOLATED",
            not p.is_anchor_train,
            p.train_number,
            p.service_date,
        ),
    )
    return NationalTrainsResponse(
        generated_at_utc=now_utc or datetime.now(UTC),
        service_date=service_date,
        at_local=f"{at_seconds // 3600:02d}:{at_seconds % 3600 // 60:02d}",
        fleet_scope=catalog.scope,
        total_catalog_trains=len(catalog.trains),
        active_train_count=len(trains),
        live_bridge_count=sum(p.position_source != "TIMETABLE_INTERPOLATED" for p in trains),
        corridor_filter=corridor_filter,
        trains=trains,
    )
