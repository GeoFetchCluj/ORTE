"""Offline search and timetable lookup from the public CFR fleet artifact."""

from __future__ import annotations

import json
import re
from collections import Counter
from dataclasses import dataclass
from datetime import date, timedelta
from functools import cache
from itertools import groupby
from pathlib import Path
from typing import Any, Literal
from unicodedata import normalize

from pyarrow.parquet import read_table

from contracts.schemas import (
    PublicTrainSearchItem,
    PublicTrainSearchResponse,
    TrainSchedule,
    TrainScheduleStop,
    TrainTripKey,
)

SearchCategory = Literal["ALL", "IC", "IRN", "IR", "R", "RE"]
DEEP_CORRIDORS = frozenset({"M300", "M800", "M500"})

_FLAGSHIP_ORDER = {"IRN 473": 0, "IR 1581": 1, "IR 1661": 2}
_EDITION_START = date(2025, 12, 14)
_DEMO_DAY = date(2026, 12, 12)
_DAY_SEC = 24 * 60 * 60
_NON_WORD = re.compile(r"[^a-z0-9]+")


def normalize_search_text(value: str) -> str:
    """Fold Romanian diacritics, case and punctuation for station and train lookup."""
    folded = normalize("NFKD", value.casefold()).encode("ascii", errors="ignore").decode("ascii")
    return _NON_WORD.sub(" ", folded).strip()


@dataclass(frozen=True, slots=True)
class FleetTrain:
    schedule: TrainSchedule
    stop_sequences: tuple[int, ...]
    calendars: tuple[tuple[date, date, int], ...]
    arrival_seconds: tuple[int | None, ...]
    departure_seconds: tuple[int | None, ...]
    stop_chainages: tuple[float | None, ...]
    service_date_verified: bool
    search_item: PublicTrainSearchItem
    _number_key: str
    _numeric_alias: str
    _endpoints: tuple[str, str]
    _stations: tuple[str, ...]

    def _search_rank(self, query: str, compact_query: str) -> int | None:
        if not query or compact_query in (self._number_key, self._numeric_alias):
            return 0
        if self._number_key.startswith(compact_query) or self._numeric_alias.startswith(
            compact_query
        ):
            return 1
        if any(query in endpoint for endpoint in self._endpoints):
            return 2 if self.search_item.is_anchor_train else 3
        if any(query in station for station in self._stations):
            return 2 if self.search_item.is_anchor_train else 4
        return None


class FleetCatalog:
    """Indexed train identifiers and precomputed station search terms."""

    def __init__(self, trains: tuple[FleetTrain, ...]) -> None:
        self.trains = tuple(
            sorted(
                trains,
                key=lambda train: _FLAGSHIP_ORDER.get(
                    train.search_item.train_number, len(_FLAGSHIP_ORDER)
                ),
            )
        )
        self._by_number: dict[str, FleetTrain] = {}
        for train in self.trains:
            self._by_number[train._number_key] = train
            self._by_number.setdefault(train._numeric_alias, train)

    def find(self, train_number: str) -> FleetTrain | None:
        key = normalize_search_text(train_number).replace(" ", "")
        return self._by_number.get(key)

    def search(self, q: str, category: SearchCategory, limit: int) -> PublicTrainSearchResponse:
        query = normalize_search_text(q)
        compact_query = query.replace(" ", "")
        ranked: list[tuple[int, PublicTrainSearchItem]] = []
        for train in self.trains:
            if category != "ALL" and category != train.search_item.train_category:
                continue
            rank = train._search_rank(query, compact_query)
            if rank is not None:
                ranked.append((rank, train.search_item))

        # Stable sorting keeps flagship order and then the original designation order within ties.
        ranked.sort(key=lambda result: result[0])
        return PublicTrainSearchResponse(
            query=q,
            category=category,
            total_catalog_trains=len(self.trains),
            matched_count=len(ranked),
            items=[item for _, item in ranked[:limit]],
        )


def _service_calendars(calendar_json: str) -> tuple[tuple[date, date, int], ...]:
    return tuple(
        (
            max(date.fromisoformat(calendar["DeLa"]), _EDITION_START),
            date.fromisoformat(calendar["PinaLa"]),
            int(calendar["Zile"]),
        )
        for calendar in json.loads(calendar_json)
        if calendar["Tip"] == "Da"
    )


def _service_date(train_number: str, calendars: tuple[tuple[date, date, int], ...]) -> date | None:
    cutoff = _DEMO_DAY - timedelta(days=1) if train_number == "IRN 473" else _DEMO_DAY
    latest = None
    for start, calendar_end, weekdays in calendars:
        end = min(calendar_end, cutoff)
        for offset in range(7):
            candidate = end - timedelta(days=offset)
            if candidate < start:
                break
            if weekdays & (1 << candidate.weekday()):
                if latest is None or latest < candidate:
                    latest = candidate
                break
    return latest


def _clock(absolute_seconds: int | None) -> tuple[str | None, int | None]:
    if absolute_seconds is None:
        return None, None
    days, seconds = divmod(absolute_seconds, _DAY_SEC)
    hours, seconds = divmod(seconds, 3600)
    return f"{hours:02}:{seconds // 60:02}", days


def _stop(row: dict[str, Any]) -> TrainScheduleStop:
    arrival = row["arrival_abs_sec"]
    departure = row["departure_abs_sec"]
    stop_type: Literal["ORIGIN", "DESTINATION", "PASS"] | None = None
    if arrival is None:
        stop_type = "ORIGIN"
    elif departure is None:
        stop_type = "DESTINATION"
    elif arrival == departure:
        stop_type = "PASS"
    # Fleet rows encode times but omit the CFR code separating commercial and technical stops.
    arrival_local, arrival_offset = _clock(arrival)
    departure_local, departure_offset = _clock(departure)
    return TrainScheduleStop(
        station_name=row["station_name"],
        stop_type=stop_type,
        arrival_local=arrival_local,
        departure_local=departure_local,
        arrival_day_offset=arrival_offset,
        departure_day_offset=departure_offset,
        segment_id=row["segment_id"],
        lat=row["lat"],
        lon=row["lon"],
    )


def _corridor_and_direction(rows: list[dict[str, Any]]) -> tuple[str, Literal["UP", "DOWN"]]:
    links = Counter(
        row["corridor_id"]
        for row in rows
        if row["corridor_id"] in DEEP_CORRIDORS and row["segment_id"] is not None
    )
    if not links:
        # The frozen trip key requires a direction even off the directional deep corridors.
        return "NATIONAL", "DOWN"
    corridor_id = min(links, key=lambda value: (-links[value], value))
    chainage = [
        row["chainage_m"]
        for row in rows
        if row["corridor_id"] == corridor_id and row["chainage_m"] is not None
    ]
    direction = "UP" if chainage and chainage[-1] < chainage[0] else "DOWN"
    return corridor_id, direction


def _fleet_train(rows: list[dict[str, Any]], metadata: dict[str, str]) -> FleetTrain:
    head = rows[0]
    number = head["train_number"]
    calendars = _service_calendars(head["calendar_json"])
    verified_date = _service_date(number, calendars)
    corridor_id, direction = _corridor_and_direction(rows)
    schedule = TrainSchedule(
        trip_key=TrainTripKey(
            operator=metadata["operator"],
            train_number=number,
            service_date=verified_date or _EDITION_START,
            direction=direction,
            schedule_edition=metadata["schedule_edition"],
        ),
        corridor_id=corridor_id,
        origin=head["origin"],
        destination=head["destination"],
        source_license=metadata["source_license"],
        stops=[_stop(row) for row in rows],
    )
    first, last = schedule.stops[0], schedule.stops[-1]
    return FleetTrain(
        schedule=schedule,
        stop_sequences=tuple(row["seq"] for row in rows),
        calendars=calendars,
        arrival_seconds=tuple(row["arrival_abs_sec"] for row in rows),
        departure_seconds=tuple(row["departure_abs_sec"] for row in rows),
        stop_chainages=tuple(row["chainage_m"] for row in rows),
        service_date_verified=verified_date is not None,
        search_item=PublicTrainSearchItem(
            train_number=number,
            train_category=head["train_category"],
            operator=schedule.trip_key.operator,
            origin=schedule.origin,
            destination=schedule.destination,
            departure_local=first.departure_local if first.stop_type == "ORIGIN" else None,
            arrival_local=last.arrival_local if last.stop_type == "DESTINATION" else None,
            stop_count=len(schedule.stops),
            corridor_id=None if corridor_id == "NATIONAL" else corridor_id,
            is_anchor_train=number in _FLAGSHIP_ORDER,
            supports_gps_crowdsourcing=corridor_id in DEEP_CORRIDORS,
            supports_demo_replay=number == "IRN 473",
            source_license=schedule.source_license,
        ),
        _number_key=normalize_search_text(number).replace(" ", ""),
        _numeric_alias=number.rsplit(maxsplit=1)[-1],
        _endpoints=(
            normalize_search_text(schedule.origin),
            normalize_search_text(schedule.destination),
        ),
        _stations=tuple(normalize_search_text(stop.station_name) for stop in schedule.stops),
    )


@cache
def load_fleet_catalog(path: Path) -> FleetCatalog:
    """Load the public Parquet once per path, grouping rows by train and original sequence."""
    table = read_table(path).sort_by([("train_number", "ascending"), ("seq", "ascending")])
    metadata = json.loads((table.schema.metadata or {})[b"orte_fleet"])
    trains = tuple(
        _fleet_train(list(rows), metadata)
        for _, rows in groupby(table.to_pylist(), key=lambda row: row["train_number"])
    )
    if not trains:
        raise ValueError("The fleet artifact contains no trains")
    return FleetCatalog(trains)
