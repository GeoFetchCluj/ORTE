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
from dataclasses import dataclass
from datetime import date, datetime
from functools import lru_cache

import pyarrow.parquet as pq

from backend.internal_api.settings import REPO_ROOT
from contracts.schemas import RailSegment, TrainSchedule, TrainScheduleStop, TrainTripKey

logger = logging.getLogger(__name__)

SEGMENTS_PARQUET = REPO_ROOT / "data" / "processed" / "segments_m300.parquet"
SEGMENTS_FIXTURE = REPO_ROOT / "contracts" / "fixtures" / "segments_demo.json"
SCHEDULE_PARQUET = REPO_ROOT / "data" / "processed" / "irn473_schedule.parquet"
SCHEDULE_FIXTURE = REPO_ROOT / "contracts" / "fixtures" / "irn473_schedule_demo.json"

# Passenger stops are always served; passing/technical points only where they
# link the train to a corridor segment (e.g. IRN 473 passing Brazi / Buftea).
PASSENGER_STOP_TYPES = frozenset({"ORIGIN", "COMMERCIAL", "DESTINATION"})


@lru_cache(maxsize=1)
def load_rail_segments() -> tuple[RailSegment, ...]:
    """Load and validate all corridor segments (OSM geometric distance + official CFR km)."""
    if SEGMENTS_PARQUET.exists():
        available = set(pq.read_schema(SEGMENTS_PARQUET).names)
        columns = [name for name in RailSegment.model_fields if name in available]
        frame = pq.read_table(SEGMENTS_PARQUET, columns=columns).to_pandas()
        frame = frame.astype(object).where(frame.notna(), None)
        records = frame.to_dict(orient="records")
    else:
        logger.warning("%s missing; serving demo fixture %s", SEGMENTS_PARQUET, SEGMENTS_FIXTURE)
        records = json.loads(SEGMENTS_FIXTURE.read_text(encoding="utf-8"))
    return tuple(RailSegment.model_validate(record) for record in records)


def list_rail_segments(corridor_id: str) -> list[RailSegment]:
    """Return the segments of one corridor in chainage order as stored."""
    return [segment for segment in load_rail_segments() if segment.corridor_id == corridor_id]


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
        for calendar in self.calendars:
            start = datetime.strptime(calendar["DeLa"], "%Y%m%d").date()
            end = datetime.strptime(calendar["PinaLa"], "%Y%m%d").date()
            weekday_bit = (int(calendar["Zile"]) >> service_date.weekday()) & 1
            if calendar.get("Tip") == "Da" and start <= service_date <= end and weekday_bit:
                return True
        return False


def _timetables_from_parquet() -> list[StoredTimetable]:
    frame = pq.read_table(SCHEDULE_PARQUET).to_pandas()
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
        return tuple(_timetables_from_parquet())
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
