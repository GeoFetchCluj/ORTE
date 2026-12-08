"""Read-only offline data store for the Zone 1 Internal API.

Station Owner: P3 (P3_Radu)

Serves committed `data/processed/` artifacts (Demo Day runs 100% offline), falling back
to the frozen `contracts/fixtures/` only when a processed artifact is absent. Every
record is validated against the frozen `contracts/schemas.py` models before serving.
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, datetime
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal, TypeVar

import geopandas as gpd
import pyarrow.parquet as pq
from pydantic import BaseModel, ValidationError

from backend.internal_api.settings import REPO_ROOT
from contracts.schemas import (
    GeoJsonLineString,
    HazardObservation,
    RailSegment,
    SegmentThermalObservation,
    TrainSchedule,
    TrainScheduleStop,
    TrainTripKey,
)

logger = logging.getLogger(__name__)

PROCESSED_DIR = REPO_ROOT / "data" / "processed"
FIXTURES_DIR = REPO_ROOT / "contracts" / "fixtures"

# D-46: deep 100 m corridors, in catalog order. Each corridor ships its own
# `segments_<id>.parquet`, `thermal_obs_<id>.parquet` and `hazards_<id>.parquet`.
CORRIDOR_IDS: tuple[str, ...] = ("M300", "M800", "M500")
FIXTURE_CORRIDOR = "M300"  # the only corridor with frozen demo fixtures
CorridorFilter = Literal["M300", "M800", "M500", "ALL"]


def corridor_artifact(prefix: str, corridor_id: str) -> Path:
    """`data/processed/<prefix>_<corridor>.parquet`, e.g. `segments_m800.parquet`."""
    return PROCESSED_DIR / f"{prefix}_{corridor_id.lower()}.parquet"


def corridor_matches(corridor_filter: str, corridor_id: str) -> bool:
    return corridor_filter == "ALL" or corridor_filter == corridor_id


SEGMENTS_PARQUET = corridor_artifact("segments", "M300")
SEGMENTS_FIXTURE = FIXTURES_DIR / "segments_demo.json"
THERMAL_PARQUET = corridor_artifact("thermal_obs", "M300")
THERMAL_FIXTURE = FIXTURES_DIR / "thermal_obs_demo.json"
THERMAL_RECENT_PARQUET = PROCESSED_DIR / "thermal_obs_recent.parquet"  # D-67 daily refresh
SCHEDULE_PARQUET = PROCESSED_DIR / "irn473_schedule.parquet"
ANCHOR_TRAINS_PARQUET = PROCESSED_DIR / "anchor_trains_schedule.parquet"
SCHEDULE_FIXTURE = FIXTURES_DIR / "irn473_schedule_demo.json"

# Passenger stops are always served; passing/technical points only where they
# link the train to a corridor segment (e.g. IRN 473 passing Brazi / Buftea).
PASSENGER_STOP_TYPES = frozenset({"ORIGIN", "COMMERCIAL", "DESTINATION"})
GEOJSON_DECIMALS = 6  # ~0.1 m at Romanian latitudes

ModelT = TypeVar("ModelT", bound=BaseModel)


def _parquet_records(parquet: Path, columns: Iterable[str]) -> list[dict[str, Any]]:
    """Read the requested columns that exist in `parquet`, converting NaN / NA to None."""
    available = set(pq.read_schema(parquet).names)
    frame = pq.read_table(parquet, columns=[c for c in columns if c in available]).to_pandas()
    return frame.astype(object).where(frame.notna(), None).to_dict(orient="records")


def _load_validated(parquet: Path, fixture: Path, model: type[ModelT]) -> tuple[ModelT, ...]:
    """Read contract columns from a processed Parquet or, if absent, the demo fixture."""
    if parquet.exists():
        records = _parquet_records(parquet, model.model_fields)
    else:
        logger.warning("%s missing; serving demo fixture %s", parquet, fixture)
        records = json.loads(fixture.read_text(encoding="utf-8"))
    return tuple(model.model_validate(record) for record in records)


def _segment_geometries_wgs84(parquet: Path) -> dict[str, GeoJsonLineString]:
    """Reproject the GeoParquet track LineStrings (EPSG:3844) to WGS84 [lon, lat] (D-25)."""
    frame = gpd.read_parquet(parquet, columns=["segment_id", "geometry"])
    if frame.crs is None:
        raise ValueError(f"{parquet} carries no CRS metadata; refusing to reproject")
    geometries: dict[str, GeoJsonLineString] = {}
    lines = frame.geometry.to_crs("EPSG:4326")
    for segment_id, line in zip(frame["segment_id"], lines, strict=True):
        if line is None or line.is_empty or line.geom_type != "LineString":
            logger.warning(
                "segment %s has no usable LineString; geometry_geojson omitted", segment_id
            )
            continue
        coordinates = [
            (round(x, GEOJSON_DECIMALS), round(y, GEOJSON_DECIMALS)) for x, y in line.coords
        ]
        geometries[segment_id] = GeoJsonLineString(coordinates=coordinates)
    return geometries


def _segments_from_parquet(parquet: Path, corridor_id: str) -> list[RailSegment]:
    geometries = _segment_geometries_wgs84(parquet)
    segments = [
        RailSegment.model_validate(
            {
                **record,
                "geometry_geojson": record.get("geometry_geojson")
                or geometries.get(record["segment_id"]),
            }
        )
        for record in _parquet_records(parquet, RailSegment.model_fields)
    ]
    foreign = {s.corridor_id for s in segments} - {corridor_id}
    if foreign:
        raise ValueError(f"{parquet.name} contains segments of other corridors: {sorted(foreign)}")
    return segments


@lru_cache(maxsize=1)
def load_rail_segments() -> tuple[RailSegment, ...]:
    """Load every available corridor's segments with WGS84 GeoJSON track geometry.

    Corridors appear in `CORRIDOR_IDS` order, each in stored chainage order. Only M300
    falls back to the demo fixture; a corridor without a Parquet is simply absent.
    OSM geometric distance (`geom_dist_*_m`) stays separate from official CFR km.
    """
    segments: list[RailSegment] = []
    for corridor_id in CORRIDOR_IDS:
        parquet = corridor_artifact("segments", corridor_id)
        if parquet.exists():
            segments += _segments_from_parquet(parquet, corridor_id)
        elif corridor_id == FIXTURE_CORRIDOR:
            segments += _load_validated(parquet, SEGMENTS_FIXTURE, RailSegment)
    ids = [s.segment_id for s in segments]
    if len(ids) != len(set(ids)):
        raise ValueError("segment_id values must be unique across corridors")
    return tuple(segments)


def available_corridor_ids() -> tuple[str, ...]:
    """Corridors that have segment data, in catalog order."""
    present = {s.corridor_id for s in load_rail_segments()}
    return tuple(c for c in CORRIDOR_IDS if c in present)


def list_rail_segments(corridor_id: str) -> list[RailSegment]:
    """Return one corridor's segments (or `ALL`) in chainage order as stored."""
    return [s for s in load_rail_segments() if corridor_matches(corridor_id, s.corridor_id)]


# ------------------------------------------------------------------------------
# Satellite LST (OBSERVED) + railtemp physics (MODELED) per segment
# ------------------------------------------------------------------------------


@lru_cache(maxsize=1)
def load_thermal_observations() -> tuple[SegmentThermalObservation, ...]:
    """Load validated observations ordered by scene acquisition time, then chainage.

    Validation re-enforces Guardrail 1 at serve time: `< 50 %` coverage rows carry no
    LST (GRAY) and Landsat 9 is always reported at its 100 m native resolution.
    """
    observations: list[SegmentThermalObservation] = []
    for corridor_id in CORRIDOR_IDS:
        parquet = corridor_artifact("thermal_obs", corridor_id)
        if parquet.exists() or corridor_id == FIXTURE_CORRIDOR:
            observations += _load_validated(parquet, THERMAL_FIXTURE, SegmentThermalObservation)
    order = {c: i for i, c in enumerate(CORRIDOR_IDS)}
    return tuple(
        sorted(
            observations,
            key=lambda o: (o.acq_time_utc, order.get(o.corridor_id, 99), o.geom_dist_start_m),
        )
    )


@lru_cache(maxsize=2)
def _recent_thermal(mtime_ns: int, size: int) -> tuple[SegmentThermalObservation, ...]:
    """Daily-refresh Landsat 9 rows (D-67), validated once per file version.

    Each row is re-validated against the frozen contract (GRAY < 50 %, 100 m native);
    rows that fail, or that name a segment unknown to its corridor, are skipped and
    logged, never patched.
    """
    known = {(s.corridor_id, s.segment_id) for s in load_rail_segments()}
    rows: list[SegmentThermalObservation] = []
    rejected = 0
    for record in _parquet_records(THERMAL_RECENT_PARQUET, SegmentThermalObservation.model_fields):
        try:
            obs = SegmentThermalObservation.model_validate(record)
        except ValidationError:
            rejected += 1
            continue
        if (obs.corridor_id, obs.segment_id) not in known:
            rejected += 1
            continue
        rows.append(obs)
    if rejected:
        logger.warning("skipped %d thermal_obs_recent rows (contract / unknown segment)", rejected)
    return tuple(rows)


def load_recent_thermal_observations() -> tuple[SegmentThermalObservation, ...]:
    """Recent rows, or none when the daily refresh has not delivered its Parquet."""
    if not THERMAL_RECENT_PARQUET.exists():
        return ()
    stat = THERMAL_RECENT_PARQUET.stat()
    return _recent_thermal(stat.st_mtime_ns, stat.st_size)


def list_thermal_observations(
    *,
    pass_type: Literal["DAY", "NIGHT"],
    scene_id: str | None = None,
    corridor_id: str = "ALL",
    include_recent: bool = False,
) -> list[SegmentThermalObservation]:
    """Filter to ONE pass type (DAY and NIGHT are never mixed), one corridor or ALL,
    optionally one scene. Scenes stay separate rows (per-scene IDs and UTC timestamps).

    `include_recent` appends the D-67 daily-refresh rows, deduped by
    `(segment_id, scene_id)` with the frozen archive row winning; default off, so the
    archive, Jury Scoreboard and risk signals are unchanged.
    """
    observations = load_thermal_observations()
    if include_recent:
        seen = {(o.segment_id, o.scene_id) for o in observations}
        extra = []
        for obs in load_recent_thermal_observations():
            if (obs.segment_id, obs.scene_id) not in seen:
                seen.add((obs.segment_id, obs.scene_id))
                extra.append(obs)
        order = {c: i for i, c in enumerate(CORRIDOR_IDS)}
        observations = tuple(
            sorted(
                (*observations, *extra),
                key=lambda o: (o.acq_time_utc, order.get(o.corridor_id, 99), o.geom_dist_start_m),
            )
        )
    return [
        obs
        for obs in observations
        if obs.pass_type == pass_type
        and corridor_matches(corridor_id, obs.corridor_id)
        and (scene_id is None or obs.scene_id == scene_id)
    ]


# ------------------------------------------------------------------------------
# Official train timetables (CFR XML ETL output, see backend/internal_api/cfr_xml_etl.py)
# ------------------------------------------------------------------------------


class TrainNotFoundError(LookupError):
    """No timetable is stored for the requested train number."""


class TrainNotRunningError(LookupError):
    """The train exists but does not circulate on the requested service date."""


def train_lookup_key(train_number: str) -> str:
    """Normalize `IRN 473`, `IR-N 473`, `irn473` -> `IRN473` (bare `473` stays `473`)."""
    return re.sub(r"[^0-9A-Z]", "", train_number.upper())


@dataclass(frozen=True, slots=True)
class StoredTimetable:
    """One train's official timetable plus its circulation calendar."""

    lookup_keys: frozenset[str]
    schedule: TrainSchedule
    calendars: tuple[dict[str, str], ...]

    def runs_on(self, service_date: date) -> bool:
        """`CalendarTren` check: date in [DeLa, PinaLa] and weekday bit set (Mon = bit 0)."""
        if not self.calendars:  # demo fixture: no calendar information
            return True
        return calendar_runs_on(parse_calendars(self.calendars), service_date)


ParsedCalendar = tuple[date, date, int]


def parse_calendars(calendars: Iterable[dict[str, str]]) -> tuple[ParsedCalendar, ...]:
    """Keep the `Tip == "Da"` (runs) calendars as `(DeLa, PinaLa, Zile)` tuples."""
    return tuple(
        (
            datetime.strptime(calendar["DeLa"], "%Y%m%d").date(),
            datetime.strptime(calendar["PinaLa"], "%Y%m%d").date(),
            int(calendar["Zile"]),
        )
        for calendar in calendars
        if calendar.get("Tip") == "Da"
    )


def calendar_runs_on(calendars: Iterable[ParsedCalendar], service_date: date) -> bool:
    """True if `service_date` is in some `[DeLa, PinaLa]` with its weekday bit set."""
    weekday = service_date.weekday()
    return any(
        start <= service_date <= end and (days >> weekday) & 1 for start, end, days in calendars
    )


def _timetables_from_parquet(parquet: Path) -> list[StoredTimetable]:
    frame = pq.read_table(parquet).to_pandas()
    frame = frame.astype(object).where(frame.notna(), None).sort_values(["train_number", "seq"])
    timetables = []
    for train_number, rows in frame.groupby("train_number", sort=False):
        head = rows.iloc[0]
        served = rows[rows["stop_type"].isin(PASSENGER_STOP_TYPES) | rows["segment_id"].notna()]
        schedule = TrainSchedule(
            trip_key=TrainTripKey(
                operator=head["operator"],
                train_number=train_number,
                service_date=head["timetable_valid_from"],
                direction=head["direction"],
                schedule_edition=head["schedule_edition"],
            ),
            corridor_id=head["corridor_id"],
            origin=head["origin"],
            destination=head["destination"],
            source_license=head["source_license"],
            stops=[
                TrainScheduleStop(
                    station_name=row["station_name"],
                    arrival_local=row["arrival_local"],
                    departure_local=row["departure_local"],
                    official_cfr_km=row["official_cfr_km"],
                    segment_id=row["segment_id"],
                    stop_type=row["stop_type"],
                    arrival_day_offset=row["arrival_day_offset"],
                    departure_day_offset=row["departure_day_offset"],
                )
                for row in served.to_dict(orient="records")
            ],
        )
        timetables.append(
            StoredTimetable(
                lookup_keys=frozenset({train_lookup_key(train_number), str(head["train_numar"])}),
                schedule=schedule,
                calendars=tuple(json.loads(head["calendar_json"])),
            )
        )
    return timetables


@lru_cache(maxsize=1)
def load_train_timetables() -> tuple[StoredTimetable, ...]:
    """Load committed timetables (falls back to the demo fixture if the Parquet is absent)."""
    if SCHEDULE_PARQUET.exists():
        timetables = _timetables_from_parquet(SCHEDULE_PARQUET)
        if ANCHOR_TRAINS_PARQUET.exists():  # D-46 M800 / M500 anchor trains
            known = {key for t in timetables for key in t.lookup_keys}
            timetables += [
                t
                for t in _timetables_from_parquet(ANCHOR_TRAINS_PARQUET)
                if not t.lookup_keys & known
            ]
        return tuple(timetables)
    logger.warning("%s missing; serving demo fixture %s", SCHEDULE_PARQUET, SCHEDULE_FIXTURE)
    schedule = TrainSchedule.model_validate_json(SCHEDULE_FIXTURE.read_text(encoding="utf-8"))
    number = schedule.trip_key.train_number
    keys = frozenset({train_lookup_key(number), number.split()[-1]})
    return (StoredTimetable(lookup_keys=keys, schedule=schedule, calendars=()),)


def get_train_schedule(train_number: str, service_date: date) -> TrainSchedule:
    """Return the official timetable for `service_date` (train circulation date at origin)."""
    key = train_lookup_key(train_number)
    for timetable in load_train_timetables():
        if key in timetable.lookup_keys:
            if not timetable.runs_on(service_date):
                raise TrainNotRunningError(
                    f"{timetable.schedule.trip_key.train_number} does not run on {service_date}"
                )
            trip_key = timetable.schedule.trip_key.model_copy(update={"service_date": service_date})
            return timetable.schedule.model_copy(update={"trip_key": trip_key})
    raise TrainNotFoundError(train_number)


# ------------------------------------------------------------------------------
# Independent multi-hazard observations (P2 `hazards_m300.parquet`, NEVER averaged)
# ------------------------------------------------------------------------------

HAZARDS_PARQUET = corridor_artifact("hazards", "M300")
HAZARDS_FIXTURE = FIXTURES_DIR / "hazards_demo.json"

HazardDataSource = Literal["PROCESSED_PARQUET", "DEMO_FIXTURE"]


@dataclass(frozen=True, slots=True)
class HazardStore:
    """Validated hazard observations plus where they came from."""

    observations: tuple[HazardObservation, ...]
    data_source: HazardDataSource
    rejected_rows: int


@lru_cache(maxsize=1)
def load_hazard_observations() -> HazardStore:
    """Load every corridor's hazard Parquet, falling back to the demo fixture only when
    no corridor has one.

    Rows failing contract validation (e.g. a NaN value encoding a missing observation)
    are skipped and logged, never patched: the layer then surfaces as missing.
    """
    parquets = [path for c in CORRIDOR_IDS if (path := corridor_artifact("hazards", c)).exists()]
    if parquets:
        records = [
            record
            for path in parquets
            for record in _parquet_records(path, HazardObservation.model_fields)
        ]
        source: HazardDataSource = "PROCESSED_PARQUET"
    else:
        logger.warning("%s missing; serving demo fixture %s", HAZARDS_PARQUET, HAZARDS_FIXTURE)
        records = json.loads(HAZARDS_FIXTURE.read_text(encoding="utf-8"))
        source = "DEMO_FIXTURE"
    observations: list[HazardObservation] = []
    rejected = 0
    for record in records:
        try:
            observations.append(HazardObservation.model_validate(record))
        except ValidationError:
            rejected += 1
    if rejected:
        logger.warning("skipped %d hazard rows failing contract validation", rejected)
    observations.sort(key=lambda o: (o.segment_id, o.hazard_type, o.acq_time_utc))
    return HazardStore(tuple(observations), source, rejected)


def corridor_segment_ids(corridor_id: str) -> frozenset[str]:
    return frozenset(s.segment_id for s in list_rail_segments(corridor_id))


def get_rail_segment(segment_id: str) -> RailSegment | None:
    return next((s for s in load_rail_segments() if s.segment_id == segment_id), None)
