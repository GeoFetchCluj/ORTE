"""Official CFR Călători XML timetable ETL -> `data/processed/irn473_schedule.parquet`.

Station Owner: P3 (P3_Radu)

Source: data.gov.ro "Mers tren - SNTFC "CFR Calatori" S.A." 2025-2026
(`trenuri-2025-2026_sntfc.xml`, OGL-ROU-1.0) — the open-licensed local XML source kept
by D-24. The Infofer train pages gate timetable results behind reCAPTCHA + Cloudflare
Turnstile, so they are not scraped (see D-26). Place the XML under the gitignored
`data/raw/cfr/` and run:

    uv run python -m backend.internal_api.cfr_xml_etl data/raw/cfr/trenuri-2025-2026_sntfc.xml

D-46 anchor trains for the M800 / M500 deep corridors (one Parquet, several trains):

    uv run python -m backend.internal_api.cfr_xml_etl data/raw/cfr/trenuri-2025-2026_sntfc.xml \
        --train 1581:M800 --train 1661:M500 \
        --output data/processed/anchor_trains_schedule.parquet

While a corridor has no `segments_<id>.parquet` yet, its train is checked against the
corridor's named waypoints (in order) instead, stops stay unlinked
(`segment_link_status = "PENDING_CORRIDOR_SEGMENTS"`), and re-running the ETL after P2
lands the segments links them.

XML semantics (verified against all 1,256 trains of the 2025-2026 file):
- `<ElementTrasa>` is one timed section `DenStaOrigine -> DenStaDestinatie`.
  `OraP` = departure from the origin, `OraS` = arrival at the destination (seconds after
  local midnight, wrapping past 24 h); `Km` = section length in metres (sums to
  `Tren/@KmCum`); `StationareSecunde` / `TipOprire` = dwell and stop type at the ORIGIN.
- `TipOprire`: `C` commercial stop, `A` commercial stop with technical operations
  (5-33 min dwells at Brașov, Craiova, Cluj...; interpretation), `T` technical stop
  (no passenger service), `N` pass without stopping.
- `CalendarTren/@Zile` bits 0-6 = Monday..Sunday (interpretation; raw value kept).

`official_cfr_km` = CFR's published cumulative route distance from the train's origin
(sum of section `Km`), kept separate from OSM `geom_dist_*_m` corridor chainage.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import unicodedata
import xml.etree.ElementTree as ET
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path

import pandas as pd

from backend.internal_api.settings import REPO_ROOT
from backend.internal_api.store import load_rail_segments
from contracts.schemas import RailSegment

DEFAULT_OUTPUT = REPO_ROOT / "data" / "processed" / "irn473_schedule.parquet"
DEFAULT_CORRIDOR = "M300"

# Named corridor waypoints in catalog order (first-named terminus -> last), D-46. Used
# only while a corridor has no segments; travelling in this order is DOWN, matching
# M300 where chainage runs Brașov (0 m) -> București Nord.
CORRIDOR_WAYPOINTS: dict[str, tuple[str, ...]] = {
    "M300": ("Brașov", "Predeal", "Ploiești Vest", "Brazi", "Buftea", "București Nord"),
    "M800": ("București Nord", "Lehliu", "Fetești", "Medgidia", "Constanța"),
    "M500": ("București Nord", "Ploiești Sud", "Buzău", "Focșani"),
}
SOURCE_DATASET = 'data.gov.ro — Mers tren - SNTFC "CFR Calatori" S.A. 2025-2026'
SOURCE_LICENSE = "OGL-ROU-1.0"
OPERATOR_NAME = "CFR Călători"
SECONDS_PER_DAY = 86_400
STOP_TYPES = {"C": "COMMERCIAL", "A": "COMMERCIAL", "T": "TECHNICAL", "N": "PASS"}

_CEDILLA_TO_COMMA = str.maketrans({"ş": "ș", "Ş": "Ș", "ţ": "ț", "Ţ": "Ț"})
_STATION_SUFFIX = re.compile(r"\s+(?:hm|hc|h|gr\.?\s*[a-z])\.?$", re.IGNORECASE)


def normalize_station_name(name: str) -> str:
    """Match key for station names (cedilla -> comma-below, halt/group suffixes dropped)."""
    text = " ".join(unicodedata.normalize("NFC", name).translate(_CEDILLA_TO_COMMA).split())
    while (stripped := _STATION_SUFFIX.sub("", text)) != text:
        text = stripped
    return text.casefold()


@dataclass(frozen=True, slots=True)
class TimingPoint:
    """One timed point on the official train path (stop or pass)."""

    seq: int
    station_name: str
    station_code: str
    arrival_abs_sec: int | None
    departure_abs_sec: int | None
    dwell_sec: int
    stop_type: str
    stop_type_code: str | None
    route_distance_m: int


class _MonotonicClock:
    """Turn wrapping seconds-of-day into monotonic seconds since origin-day midnight."""

    def __init__(self) -> None:
        self._last: int | None = None

    def absolute(self, seconds_of_day: int) -> int:
        if not 0 <= seconds_of_day <= SECONDS_PER_DAY:
            raise ValueError(f"time {seconds_of_day}s is outside one day")
        value = seconds_of_day
        if self._last is not None:
            value += (self._last // SECONDS_PER_DAY) * SECONDS_PER_DAY
            while value < self._last:
                value += SECONDS_PER_DAY
        self._last = value
        return value


def _hhmm(abs_sec: int | None) -> str | None:
    if abs_sec is None:
        return None
    seconds = abs_sec % SECONDS_PER_DAY
    return f"{seconds // 3600:02d}:{seconds % 3600 // 60:02d}"


def _yyyymmdd(value: str) -> date:
    return datetime.strptime(value, "%Y%m%d").date()


def _check_no_dtd(path: Path) -> None:
    with path.open("rb") as handle:
        prolog = handle.read(65_536)
    if b"<!DOCTYPE" in prolog or b"<!ENTITY" in prolog:
        raise ValueError(f"{path} declares a DTD/entities; refusing to parse")


def _find_train(path: Path, numar: str) -> tuple[dict[str, str], ET.Element]:
    """Stream the XML and return (`<Mt>` attributes, the single matching `<Tren>`)."""
    mt_attrs: dict[str, str] = {}
    matches: list[ET.Element] = []
    for event, element in ET.iterparse(path, events=("start", "end")):
        if event == "start" and element.tag == "Mt":
            mt_attrs = dict(element.attrib)
        elif event == "end" and element.tag == "Tren":
            if element.get("Numar") == numar:
                matches.append(element)
            else:
                element.clear()
    if len(matches) != 1:
        raise ValueError(f"expected exactly one <Tren Numar={numar!r}>, found {len(matches)}")
    return mt_attrs, matches[0]


def _timing_points(elements: Iterable[ET.Element]) -> list[TimingPoint]:
    sections = sorted(elements, key=lambda e: int(e.get("Secventa", "0")))
    sections = [
        s
        for s in sections
        if not (s.get("CodStaOrigine") == s.get("CodStaDest") and int(s.get("Km", "0")) == 0)
    ]
    if not sections:
        raise ValueError("train path has no timed sections")
    for section in sections:
        code = section.get("TipOprire")
        if code not in STOP_TYPES:
            raise ValueError(f"unknown TipOprire {code!r} in section {section.get('Secventa')}")

    clock = _MonotonicClock()
    first = sections[0]
    points = [
        TimingPoint(
            seq=1,
            station_name=first.get("DenStaOrigine", ""),
            station_code=first.get("CodStaOrigine", ""),
            arrival_abs_sec=None,
            departure_abs_sec=clock.absolute(int(first.get("OraP", "0"))),
            dwell_sec=0,
            stop_type="ORIGIN",
            stop_type_code=first.get("TipOprire"),
            route_distance_m=0,
        )
    ]
    distance_m = 0
    for previous, current in zip(sections, sections[1:], strict=False):
        if previous.get("CodStaDest") != current.get("CodStaOrigine"):
            raise ValueError(f"discontinuous path at section {current.get('Secventa')}")
        distance_m += int(previous.get("Km", "0"))
        arrival = clock.absolute(int(previous.get("OraS", "0")))
        departure = clock.absolute(int(current.get("OraP", "0")))
        code = current.get("TipOprire", "")
        points.append(
            TimingPoint(
                seq=len(points) + 1,
                station_name=current.get("DenStaOrigine", ""),
                station_code=current.get("CodStaOrigine", ""),
                arrival_abs_sec=arrival,
                departure_abs_sec=departure,
                dwell_sec=int(current.get("StationareSecunde", "0")),
                stop_type=STOP_TYPES[code],
                stop_type_code=code,
                route_distance_m=distance_m,
            )
        )
    last = sections[-1]
    points.append(
        TimingPoint(
            seq=len(points) + 1,
            station_name=last.get("DenStaDestinatie", ""),
            station_code=last.get("CodStaDest", ""),
            arrival_abs_sec=clock.absolute(int(last.get("OraS", "0"))),
            departure_abs_sec=None,
            dwell_sec=0,
            stop_type="DESTINATION",
            stop_type_code=None,
            route_distance_m=distance_m + int(last.get("Km", "0")),
        )
    )
    return points


def _corridor_links(
    points: Sequence[TimingPoint], segments: Sequence[RailSegment]
) -> tuple[str, str, list[str | None]]:
    """Return (corridor_id, direction, per-point segment_id) from corridor station names."""
    starts: dict[str, RailSegment] = {}
    ends: dict[str, RailSegment] = {}
    for segment in segments:
        starts.setdefault(normalize_station_name(segment.from_station), segment)
        ends[normalize_station_name(segment.to_station)] = segment

    def chainage(key: str) -> float:
        return starts[key].geom_dist_start_m if key in starts else ends[key].geom_dist_end_m

    keys = [normalize_station_name(p.station_name) for p in points]
    on_corridor = [k for k in keys if k in starts or k in ends]
    if len(on_corridor) < 2:
        raise ValueError("train does not traverse the corridor (fewer than 2 corridor stations)")
    corridor_ids = {s.corridor_id for s in segments}
    if len(corridor_ids) != 1:
        raise ValueError(f"segments span several corridors: {sorted(corridor_ids)}")
    # M300 chainage runs Brașov (0 m) -> București Nord; travelling that way is DOWN.
    direction = "DOWN" if chainage(on_corridor[-1]) > chainage(on_corridor[0]) else "UP"

    links: list[str | None] = []
    for key in keys:
        ahead, behind = (starts, ends) if direction == "DOWN" else (ends, starts)
        segment = ahead.get(key) or behind.get(key)
        links.append(segment.segment_id if segment else None)
    return corridor_ids.pop(), direction, links


def _waypoint_links(
    points: Sequence[TimingPoint], corridor_id: str
) -> tuple[str, str, list[str | None]]:
    """Provisional (corridor_id, direction, all-unlinked) from named corridor waypoints."""
    if corridor_id not in CORRIDOR_WAYPOINTS:
        raise ValueError(f"no segments and no named waypoints for corridor {corridor_id!r}")
    order = {normalize_station_name(n): i for i, n in enumerate(CORRIDOR_WAYPOINTS[corridor_id])}
    hits = [order[k] for p in points if (k := normalize_station_name(p.station_name)) in order]
    if len(hits) < 2:
        raise ValueError(f"train does not traverse {corridor_id} (fewer than 2 waypoints)")
    if hits not in (sorted(hits), sorted(hits, reverse=True)):
        raise ValueError(f"train visits {corridor_id} waypoints out of corridor order")
    direction = "DOWN" if hits[-1] > hits[0] else "UP"
    return corridor_id, direction, [None] * len(points)


def _validate_calendars(calendars: Sequence[dict[str, str]]) -> None:
    for calendar in calendars:
        if calendar.get("Tip") != "Da":
            raise ValueError(f"unsupported CalendarTren Tip {calendar.get('Tip')!r}")
        int(calendar["Zile"])
        _yyyymmdd(calendar["DeLa"])
        _yyyymmdd(calendar["PinaLa"])


def build_schedule_frame(
    xml_path: Path,
    numar: str,
    segments: Sequence[RailSegment] | None = None,
    corridor_id: str = DEFAULT_CORRIDOR,
) -> pd.DataFrame:
    """Parse one train from the official XML into one row per timing point.

    Stops are linked to `corridor_id`'s segments; with no segments for that corridor
    yet, the train is validated against the corridor's named waypoints and left unlinked.
    """
    _check_no_dtd(xml_path)
    mt_attrs, train = _find_train(xml_path, numar)

    trase = train.findall("./Trase/Trasa")
    if len(trase) != 1:
        raise ValueError(f"expected exactly one <Trasa>, found {len(trase)}")
    points = _timing_points(trase[0].findall("ElementTrasa"))
    if points[-1].route_distance_m != round(float(train.get("KmCum", "0"))):
        raise ValueError("section distances do not sum to Tren/@KmCum")

    calendars = [dict(c.attrib) for c in train.iter("CalendarTren")]
    _validate_calendars(calendars)
    corridor_segments = [
        s for s in (segments or load_rail_segments()) if s.corridor_id == corridor_id
    ]
    if corridor_segments:
        corridor_id, direction, links = _corridor_links(points, corridor_segments)
        link_status = "LINKED"
    else:
        corridor_id, direction, links = _waypoint_links(points, corridor_id)
        link_status = "PENDING_CORRIDOR_SEGMENTS"

    valid_from = _yyyymmdd(mt_attrs["MtValabilDeLa"])
    valid_to = _yyyymmdd(mt_attrs["MtValabilPinaLa"])
    data_export = _yyyymmdd(mt_attrs["DataExport"])
    category = train.get("CategorieTren", "")
    header = {
        "train_number": f"{category.replace('-', '')} {numar}".strip(),
        "train_numar": numar,
        "train_category": category,
        "operator": OPERATOR_NAME,
        "operator_code": train.get("Operator"),
        "corridor_id": corridor_id,
        "direction": direction,
        "origin": points[0].station_name,
        "destination": points[-1].station_name,
        "schedule_edition": f"{valid_from.year}-{valid_to.year}_OGL_{data_export:%Y%m%d}",
        "timetable_valid_from": valid_from,
        "timetable_valid_to": valid_to,
        "data_export": data_export,
        "calendar_json": json.dumps(calendars, ensure_ascii=False),
        "en_route_modifications": len(train.findall("./Trase/Trasa/ModificariInParcurs/*")),
        "source_dataset": SOURCE_DATASET,
        "source_file": xml_path.name,
        "source_sha256": hashlib.sha256(xml_path.read_bytes()).hexdigest(),
        "source_license": SOURCE_LICENSE,
        "provenance": "OBSERVED",
        "segment_link_status": link_status,
    }
    rows = []
    for point, segment_id in zip(points, links, strict=True):
        dwell_from_times = (
            point.departure_abs_sec - point.arrival_abs_sec
            if point.arrival_abs_sec is not None and point.departure_abs_sec is not None
            else None
        )
        rows.append(
            {
                **header,
                "seq": point.seq,
                "station_name": point.station_name,
                "station_code": point.station_code,
                "stop_type": point.stop_type,
                "stop_type_code": point.stop_type_code,
                "arrival_local": _hhmm(point.arrival_abs_sec),
                "departure_local": _hhmm(point.departure_abs_sec),
                "arrival_day_offset": (
                    None if point.arrival_abs_sec is None else point.arrival_abs_sec // 86_400
                ),
                "departure_day_offset": (
                    None if point.departure_abs_sec is None else point.departure_abs_sec // 86_400
                ),
                "arrival_abs_sec": point.arrival_abs_sec,
                "departure_abs_sec": point.departure_abs_sec,
                "dwell_sec": point.dwell_sec,
                "dwell_matches_times": dwell_from_times is None
                or dwell_from_times == point.dwell_sec,
                "official_cfr_km": round(point.route_distance_m / 1000.0, 3),
                "segment_id": segment_id,
            }
        )
    frame = pd.DataFrame(rows)
    for column in (
        "arrival_day_offset",
        "departure_day_offset",
        "arrival_abs_sec",
        "departure_abs_sec",
    ):
        frame[column] = frame[column].astype("Int64")
    return frame


def _train_spec(value: str) -> tuple[str, str]:
    numar, _, corridor = value.partition(":")
    if not numar.strip():
        raise argparse.ArgumentTypeError("expected NUMAR or NUMAR:CORRIDOR, e.g. 1581:M800")
    return numar.strip(), (corridor.strip().upper() or DEFAULT_CORRIDOR)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="CFR Călători XML -> schedule Parquet")
    parser.add_argument("xml_path", type=Path, help="Official data.gov.ro CFR XML file")
    parser.add_argument(
        "--train",
        type=_train_spec,
        action="append",
        help="CFR train number, optionally with its corridor (NUMAR[:CORRIDOR], "
        "default 473:M300); repeat for several trains in one output",
    )
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args(argv)

    frames = [
        build_schedule_frame(args.xml_path, numar, corridor_id=corridor)
        for numar, corridor in (args.train or [("473", DEFAULT_CORRIDOR)])
    ]
    frame = pd.concat(frames, ignore_index=True)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    frame.to_parquet(args.output, index=False)
    for train in frames:
        first = train.iloc[0]
        print(
            f"{first['train_number']} {first['origin']} -> {first['destination']} "
            f"({first['direction']}, {first['corridor_id']}, {first['segment_link_status']}): "
            f"{len(train)} timing points, {int(train['segment_id'].notna().sum())} linked, "
            f"edition {first['schedule_edition']} -> {args.output}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
