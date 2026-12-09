"""Zone 2 passenger train radar from public timetables, tracks, and RAM aggregates."""

from __future__ import annotations

from bisect import bisect_right
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from functools import cache
from math import atan2, cos, degrees, radians, sin
from typing import TYPE_CHECKING, Literal
from zoneinfo import ZoneInfo

import geopandas as gpd
from shapely.geometry import LineString

from backend.public_api.gps_aggregator import STALENESS_EXPIRY_SEC
from contracts.schemas import (
    AggregatedTrainTelemetry,
    PublicLiveRadarResponse,
    PublicLiveRadarTrain,
)

if TYPE_CHECKING:
    from pathlib import Path

    from backend.public_api.rail_graph import RailGraph
    from backend.public_api.train_catalog import FleetCatalog, FleetTrain

RadarCategory = Literal["EXPRESS", "ALL"]
EXPRESS_CATEGORIES = frozenset({"IC", "IRN", "IR"})
_LOCAL_ZONE = ZoneInfo("Europe/Bucharest")
_DAY_SEC = 86_400
_BEARING_PROBE_M = 25.0


def _bearing(start: tuple[float, float], end: tuple[float, float]) -> float:
    lat1, lat2 = radians(start[0]), radians(end[0])
    lon_delta = radians(end[1] - start[1])
    x = sin(lon_delta) * cos(lat2)
    y = cos(lat1) * sin(lat2) - sin(lat1) * cos(lat2) * cos(lon_delta)
    return degrees(atan2(x, y)) % 360.0


@dataclass(frozen=True, slots=True)
class _Segment:
    segment_id: str
    corridor_id: str
    start_m: float
    end_m: float
    from_station: str
    to_station: str
    center: tuple[float, float]
    line: LineString | None

    def point(self, progress_m: float) -> tuple[float, float]:
        if self.line is None:
            return self.center
        fraction = min(max(progress_m / (self.end_m - self.start_m), 0.0), 1.0)
        point = self.line.interpolate(fraction, normalized=True)
        return point.y, point.x


@dataclass(frozen=True, slots=True)
class _Corridor:
    segments: tuple[_Segment, ...]
    starts: tuple[float, ...]
    sections: dict[tuple[str, str], tuple[float, float]]

    def at(self, chainage_m: float) -> _Segment:
        return self.segments[max(0, bisect_right(self.starts, chainage_m) - 1)]

    def point(self, chainage_m: float) -> tuple[float, float]:
        segment = self.at(chainage_m)
        return segment.point(chainage_m - segment.start_m)

    def bearing(self, chainage_m: float, reverse: bool) -> float:
        low = self.point(chainage_m - _BEARING_PROBE_M)
        high = self.point(chainage_m + _BEARING_PROBE_M)
        return _bearing(high, low) if reverse else _bearing(low, high)


@dataclass(frozen=True, slots=True)
class RadarTracks:
    corridors: dict[str, _Corridor]
    segments: dict[str, _Segment]


@cache
def load_radar_tracks(corridor_paths: tuple[Path, ...]) -> RadarTracks:
    """Load only open track geometry, using GeoParquet CRS metadata to project to WGS84."""
    corridors: dict[str, list[_Segment]] = {}
    segments: dict[str, _Segment] = {}
    columns = [
        "segment_id",
        "corridor_id",
        "geom_dist_start_m",
        "geom_dist_end_m",
        "from_station",
        "to_station",
        "center_lat",
        "center_lon",
        "geometry",
    ]
    for path in corridor_paths:
        if not path.is_file():
            continue
        frame = gpd.read_parquet(path, columns=columns).to_crs("EPSG:4326")
        for row in frame.itertuples(index=False):
            if row.geom_dist_end_m <= row.geom_dist_start_m:
                continue
            geometry = row.geometry
            line = geometry if isinstance(geometry, LineString) and not geometry.is_empty else None
            segment = _Segment(
                row.segment_id,
                row.corridor_id,
                row.geom_dist_start_m,
                row.geom_dist_end_m,
                row.from_station,
                row.to_station,
                (row.center_lat, row.center_lon),
                line,
            )
            segments[segment.segment_id] = segment
            corridors.setdefault(segment.corridor_id, []).append(segment)
    tracks = {}
    for corridor_id, corridor in corridors.items():
        corridor.sort(key=lambda segment: segment.start_m)
        sections: dict[tuple[str, str], tuple[float, float]] = {}
        for segment in corridor:
            key = segment.from_station, segment.to_station
            start, _ = sections.get(key, (segment.start_m, segment.end_m))
            sections[key] = start, segment.end_m
        tracks[corridor_id] = _Corridor(
            tuple(corridor), tuple(s.start_m for s in corridor), sections
        )
    return RadarTracks(tracks, segments)


def _first_time(arrival: int | None, departure: int | None) -> int:
    if arrival is not None:
        return arrival
    assert departure is not None
    return departure


def _trip_end(train: FleetTrain) -> int:
    return _first_time(train.arrival_seconds[-1], train.departure_seconds[-1])


def _active_run(train: FleetTrain, day: date, seconds: int) -> tuple[date, int] | None:
    first_departure = _first_time(train.departure_seconds[0], train.arrival_seconds[0])
    last_arrival = _trip_end(train)
    for day_offset in range(last_arrival // _DAY_SEC + 1):
        clock = seconds + day_offset * _DAY_SEC
        if not first_departure <= clock <= last_arrival or day_offset >= day.toordinal():
            continue
        origin_day = day - timedelta(days=day_offset)
        weekday = 1 << origin_day.weekday()
        if any(
            start <= origin_day <= end and days & weekday for start, end, days in train.calendars
        ):
            return origin_day, clock
    return None


def _leg(train: FleetTrain, clock: int) -> tuple[int, float]:
    for index in range(len(train.arrival_seconds) - 1):
        next_arrival = _first_time(
            train.arrival_seconds[index + 1], train.departure_seconds[index + 1]
        )
        if clock >= next_arrival:
            continue
        prev_departure = _first_time(train.departure_seconds[index], train.arrival_seconds[index])
        if clock <= prev_departure:
            return index, 0.0
        return index, (clock - prev_departure) / (next_arrival - prev_departure)
    return len(train.arrival_seconds) - 2, 1.0


def _timetable_pin(
    train: FleetTrain,
    run: tuple[date, int],
    graph: RailGraph | None,
    tracks: RadarTracks | None,
) -> PublicLiveRadarTrain:
    origin_day, clock = run
    index, fraction = _leg(train, clock)
    previous, following = train.schedule.stops[index : index + 2]
    assert previous.lat is not None and previous.lon is not None
    assert following.lat is not None and following.lon is not None
    start = previous.lat, previous.lon
    end = following.lat, following.lon
    fix = None
    corridor_id = segment_id = None
    if tracks is not None and previous.segment_id and following.segment_id:
        first = tracks.segments.get(previous.segment_id)
        last = tracks.segments.get(following.segment_id)
        a, b = train.stop_chainages[index : index + 2]
        if (
            first
            and last
            and first.corridor_id == last.corridor_id
            and a is not None
            and b is not None
        ):
            corridor = tracks.corridors[first.corridor_id]
            chainage = a + fraction * (b - a)
            segment = corridor.at(chainage)
            if segment.line is not None:
                lat, lon = corridor.point(chainage)
                fix = lat, lon, corridor.bearing(chainage, b < a)
                corridor_id, segment_id = segment.corridor_id, segment.segment_id
    if fix is None and graph is not None:
        fix = graph.position_on_leg(*start, *end, fraction)
    if fix is None:
        fix = (
            start[0] + fraction * (end[0] - start[0]),
            start[1] + fraction * (end[1] - start[1]),
            _bearing(start, end),
        )
    return _pin(
        train,
        origin_day,
        fix,
        previous.station_name,
        following.station_name,
        fraction,
        corridor_id,
        segment_id,
    )


def _pin(
    train: FleetTrain,
    origin_day: date,
    fix: tuple[float, float, float],
    prev_station: str,
    next_station: str,
    fraction: float,
    corridor_id: str | None,
    segment_id: str | None,
    *,
    source: Literal["TIMETABLE_INTERPOLATED", "GPS_AGGREGATED", "DEMO_REPLAY"] = (
        "TIMETABLE_INTERPOLATED"
    ),
    age: int | None = None,
) -> PublicLiveRadarTrain:
    provenance, confidence = {
        "TIMETABLE_INTERPOLATED": ("MODELED", "SCHEDULE_ONLY"),
        "GPS_AGGREGATED": ("OBSERVED", "HIGH_CONCORDANT"),
        "DEMO_REPLAY": ("HYPOTHETICAL", "DEMO_REPLAY"),
    }[source]
    train_item = train.search_item
    lat, lon, bearing = fix
    return PublicLiveRadarTrain(
        train_number=train_item.train_number,
        train_category=train_item.train_category,
        operator=train_item.operator,
        service_date=origin_day,
        origin=train_item.origin,
        destination=train_item.destination,
        lat=round(lat, 6),
        lon=round(lon, 6),
        bearing_deg=round(bearing, 1) % 360,
        prev_station=prev_station,
        next_station=next_station,
        leg_progress_pct=round(100 * fraction, 2),
        corridor_id=corridor_id,
        segment_id=segment_id,
        is_anchor_train=train_item.is_anchor_train,
        supports_gps_crowdsourcing=train_item.supports_gps_crowdsourcing,
        position_source=source,
        provenance=provenance,
        confidence_class=confidence,
        observation_age_sec=age,
        ttl_remaining_sec=None if age is None else STALENESS_EXPIRY_SEC - age,
    )


def _live_pin(
    catalog: FleetCatalog,
    telemetry: AggregatedTrainTelemetry,
    tracks: RadarTracks,
    now_utc: datetime,
    day: date | None,
    seconds: int,
) -> PublicLiveRadarTrain | None:
    source = telemetry.source_type
    if source == "GPS_AGGREGATED":
        if telemetry.provenance != "OBSERVED" or telemetry.confidence_class != "HIGH_CONCORDANT":
            return None
    elif (
        source != "DEMO_REPLAY"
        or telemetry.provenance != "HYPOTHETICAL"
        or (telemetry.confidence_class in {"LOW_SINGLE", "DISCORDANT"})
    ):
        return None

    if telemetry.window_end_utc.utcoffset() is None:
        return None
    elapsed = (now_utc - telemetry.window_end_utc).total_seconds()
    if not 0 <= elapsed <= STALENESS_EXPIRY_SEC:
        return None
    age = max(int(elapsed), telemetry.observation_age_sec)
    if age > STALENESS_EXPIRY_SEC:
        return None

    trip = telemetry.trip_key
    train = catalog.find(trip.train_number)
    segment = tracks.segments.get(telemetry.segment_id)
    if train is None or segment is None:
        return None
    if (
        trip.operator != train.schedule.trip_key.operator
        or trip.schedule_edition != train.schedule.trip_key.schedule_edition
        or segment.corridor_id != train.schedule.corridor_id
        or not train.search_item.supports_gps_crowdsourcing
        or (source == "DEMO_REPLAY" and not train.search_item.supports_demo_replay)
    ):
        return None
    if day is not None and trip.service_date != day:
        clock = seconds + (day - trip.service_date).days * _DAY_SEC
        if not _DAY_SEC <= clock <= _trip_end(train):
            return None

    length = segment.end_m - segment.start_m
    progress = telemetry.progress_m
    if not 0 <= progress <= length:
        return None
    reverse = trip.direction == "UP"
    start, end = segment.from_station, segment.to_station
    lat, lon = segment.point(progress)
    corridor = tracks.corridors[segment.corridor_id]
    chainage = segment.start_m + progress
    bearing = corridor.bearing(chainage, reverse)
    section_start, section_end = corridor.sections[start, end]
    fraction = (chainage - section_start) / (section_end - section_start)
    return _pin(
        train,
        trip.service_date,
        (lat, lon, bearing),
        end if reverse else start,
        start if reverse else end,
        1.0 - fraction if reverse else fraction,
        segment.corridor_id,
        segment.segment_id,
        source=source,
        age=age,
    )


def build_live_radar(
    catalog: FleetCatalog,
    *,
    now_utc: datetime,
    service_date: date | None = None,
    at_local: time | None = None,
    category: RadarCategory = "EXPRESS",
    train_number: str | None = None,
    overrides: Iterable[AggregatedTrainTelemetry] = (),
    graph: RailGraph | None = None,
    tracks: RadarTracks | None = None,
) -> PublicLiveRadarResponse:
    """Return independently labeled timetable, live GPS, and replay positions."""
    now_utc = now_utc.astimezone(UTC)
    local_now = now_utc.astimezone(_LOCAL_ZONE)
    day = service_date or local_now.date()
    clock = at_local or local_now.time()
    seconds = (clock.hour * 60 + clock.minute) * 60 + clock.second
    selected = catalog.find(train_number) if train_number else None

    pins: dict[str, PublicLiveRadarTrain] = {}
    for train in catalog.trains:
        item = train.search_item
        if (
            category == "EXPRESS"
            and train is not selected
            and not item.is_anchor_train
            and item.train_category not in EXPRESS_CATEGORIES
        ):
            continue
        if run := _active_run(train, day, seconds):
            pins[item.train_number] = _timetable_pin(train, run, graph, tracks)

    if tracks is not None:
        # Live GPS supersedes replay, and the newest fix wins within each source.
        for record in sorted(
            (row for row in overrides if row.window_end_utc.utcoffset() is not None),
            key=lambda row: (row.source_type == "GPS_AGGREGATED", row.window_end_utc),
        ):
            if pin := _live_pin(catalog, record, tracks, now_utc, service_date, seconds):
                pins[pin.train_number] = pin

    trains = list(pins.values())
    return PublicLiveRadarResponse(
        generated_at_utc=now_utc,
        service_date=day,
        at_local=clock.strftime("%H:%M"),
        category_filter=category,
        total_catalog_trains=len(catalog.trains),
        active_train_count=len(trains),
        live_gps_count=sum(pin.position_source == "GPS_AGGREGATED" for pin in trains),
        trains=trains,
    )
