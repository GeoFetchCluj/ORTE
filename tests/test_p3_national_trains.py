"""P3 D-76 tests: `GET /api/internal/national-trains` + all-Romania fleet ETL — zero network.

Owner: P3 (P3_Radu), submitted for P1 review (new file; `test_contracts_and_guards.py`
and `contracts/` are untouched). Covers viewer+ RBAC, audited 422s, MODELED timetable
interpolation (anchor fallback and a synthetic full-fleet build), live OBSERVED GPS and
HYPOTHETICAL Demo Replay bridge overrides, the 120 s GDPR TTL reversion, and the
`corridor_id` filter.
"""

from __future__ import annotations

import json
import statistics
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from functools import lru_cache
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from shapely.geometry import LineString, Point
from shapely.strtree import STRtree

from backend.internal_api import cfr_xml_etl, national_trains, rail_graph
from backend.internal_api import main as internal_main
from backend.internal_api.main import app
from backend.internal_api.telemetry_bridge import LatestTelemetryStore
from contracts.schemas import (
    AggregatedTrainTelemetry,
    NationalTrainPosition,
    NationalTrainsResponse,
)

ROUTE = "/api/internal/national-trains"
VIEWER = {"Authorization": "Bearer viewer-demo-token"}
DEMO_DAY = "2026-12-17"
# IRN 473 of 16 Dec (origin Lőkösháza 23:27) passes Brazi-Buftea on 17 Dec morning.
IRN_473_TRIP = date(2026, 12, 16)


class FakeClock:
    def __init__(self) -> None:
        self.now = 1_000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def bridge(monkeypatch: pytest.MonkeyPatch, clock: FakeClock) -> LatestTelemetryStore:
    """A fresh RAM-only bridge store on a controllable monotonic clock."""
    store = LatestTelemetryStore(clock=clock)
    monkeypatch.setattr(internal_main, "telemetry_store", store)
    return store


@pytest.fixture(autouse=True)
def anchor_mode(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, bridge: LatestTelemetryStore
) -> None:
    """Default every test to the offline ANCHOR_CORRIDORS_ONLY fallback."""
    monkeypatch.setattr(national_trains, "FLEET_PARQUET", tmp_path / "absent_fleet.parquet")


@pytest.fixture
def client() -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        yield test_client


def _get(client: TestClient, **params: str) -> NationalTrainsResponse:
    response = client.get(ROUTE, headers=VIEWER, params=params)
    assert response.status_code == 200, response.text
    return NationalTrainsResponse.model_validate(response.json())


@lru_cache(maxsize=1)
def _network_index() -> tuple[STRtree, tuple[LineString, ...]]:
    """Independent check geometry: the committed national OSM rail LineStrings, in km."""
    raw = json.loads(rail_graph.RAIL_NETWORK_GEOJSON.read_text(encoding="utf-8"))
    lines = tuple(
        LineString([rail_graph._to_km(lat, lon) for lon, lat, *_ in f["geometry"]["coordinates"]])
        for f in raw["features"]
    )
    return STRtree(lines), lines


def _rail_distance_km(lat: float, lon: float) -> float:
    tree, lines = _network_index()
    point = Point(rail_graph._to_km(lat, lon))
    return lines[int(tree.nearest(point))].distance(point)


def _train(resp: NationalTrainsResponse, number: str) -> NationalTrainPosition:
    matches = [t for t in resp.trains if t.train_number == number]
    assert len(matches) == 1, [t.train_number for t in resp.trains]
    return matches[0]


def _telemetry(
    *,
    source_type: str = "GPS_AGGREGATED",
    confidence_class: str = "HIGH_CONCORDANT",
    provenance: str = "OBSERVED",
    train_number: str = "IRN 473",
    service_date: date = IRN_473_TRIP,
    segment_id: str = "M300_SEG_117",
    progress_m: float = 420.0,
    age: int = 15,
    direction: str = "DOWN",
) -> AggregatedTrainTelemetry:
    end = datetime(2026, 12, 12, 8, 15, tzinfo=UTC)
    return AggregatedTrainTelemetry(
        trip_key={
            "operator": "CFR Călători",
            "train_number": train_number,
            "service_date": service_date,
            "direction": direction,
            "schedule_edition": "2025-2026_OGL_20251203",
        },
        segment_id=segment_id,
        progress_m=progress_m,
        window_start_utc=end - timedelta(seconds=60),
        window_end_utc=end,
        observation_age_sec=age,
        source_type=source_type,
        confidence_class=confidence_class,
        provenance=provenance,
    )


# ------------------------------------------------------------------------------
# RBAC, audit and 422 validation
# ------------------------------------------------------------------------------


def test_requires_staff_token(client: TestClient) -> None:
    assert client.get(ROUTE).status_code == 401
    bad = {"Authorization": "Bearer not-a-real-token"}
    assert client.get(ROUTE, headers=bad).status_code == 401


@pytest.mark.parametrize("role", ["viewer", "analyst", "admin"])
def test_every_staff_role_may_read(client: TestClient, role: str) -> None:
    headers = {"Authorization": f"Bearer {role}-demo-token"}
    response = client.get(ROUTE, headers=headers, params={"at_local": "10:15"})
    assert response.status_code == 200
    NationalTrainsResponse.model_validate(response.json())


@pytest.mark.parametrize(
    ("params", "reason"),
    [
        ({"at_local": "24:00"}, "invalid_at_local"),
        ({"at_local": "10:60"}, "invalid_at_local"),
        ({"at_local": "9:15"}, "invalid_at_local"),
        ({"at_local": "1015"}, "invalid_at_local"),
        ({"at_local": "10:15:00"}, "invalid_at_local"),
        ({"corridor_id": "M999"}, "unknown_corridor_id"),
        ({"corridor_id": "m300"}, "unknown_corridor_id"),
    ],
)
def test_bad_query_is_422_and_audited(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, params: dict, reason: str
) -> None:
    events: list[dict[str, Any]] = []
    monkeypatch.setattr(
        internal_main, "audit_event", lambda event, **kw: events.append({"event": event, **kw})
    )
    response = client.get(ROUTE, headers=VIEWER, params=params)
    assert response.status_code == 422
    assert events[-1]["event"] == "national_trains.read"
    assert events[-1]["outcome"] == "DENY" and events[-1]["reason"] == reason


def test_bad_service_date_is_422(client: TestClient) -> None:
    response = client.get(ROUTE, headers=VIEWER, params={"service_date": "2026-13-40"})
    assert response.status_code == 422


def test_successful_read_is_audited(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    events: list[dict[str, Any]] = []
    monkeypatch.setattr(
        internal_main, "audit_event", lambda event, **kw: events.append({"event": event, **kw})
    )
    _get(client, at_local="10:15", service_date=DEMO_DAY)
    record = events[-1]
    assert record["event"] == "national_trains.read" and record["outcome"] == "ALLOW"
    assert record["fleet_scope"] == "ANCHOR_CORRIDORS_ONLY"
    assert record["active_train_count"] == 2 and record["live_bridge_count"] == 0


def test_defaults_to_now_in_bucharest(client: TestClient) -> None:
    resp = _get(client)
    assert resp.corridor_filter == "ALL"
    assert len(resp.at_local) == 5 and resp.at_local[2] == ":"


# ------------------------------------------------------------------------------
# MODELED timetable interpolation (ANCHOR_CORRIDORS_ONLY fallback)
# ------------------------------------------------------------------------------


def test_anchor_fallback_interpolates_overnight_irn_473(client: TestClient) -> None:
    resp = _get(client, at_local="10:15", service_date=DEMO_DAY)
    assert resp.fleet_scope == "ANCHOR_CORRIDORS_ONLY"
    assert resp.total_catalog_trains == 3
    assert resp.active_train_count == len(resp.trains) == 2
    assert resp.live_bridge_count == 0
    assert resp.service_date == date(2026, 12, 17) and resp.at_local == "10:15"

    irn = _train(resp, "IRN 473")
    assert irn.service_date == IRN_473_TRIP  # overnight trip keeps its origin date
    assert (irn.position_source, irn.provenance, irn.confidence_class) == (
        "TIMETABLE_INTERPOLATED",
        "MODELED",
        "SCHEDULE_ONLY",
    )
    assert irn.observation_age_sec is None and irn.ttl_remaining_sec is None
    assert (irn.prev_station, irn.next_station) == ("Periş", "Buftea Hm.")
    assert (irn.prev_departure_local, irn.next_arrival_local) == ("10:10", "10:16")
    assert irn.leg_progress_pct == pytest.approx(83.3, abs=0.1)  # 5 of 6 minutes
    assert irn.corridor_id == "M300" and irn.is_anchor_train
    assert 138 <= int(irn.segment_id.rsplit("_", 1)[1]) <= 151  # between Periș and Buftea
    assert 44.5 < irn.lat < 44.8 and 25.9 < irn.lon < 26.1
    assert 150 < irn.bearing_deg < 260  # heading south-west towards București Nord

    ir1581 = _train(resp, "IR 1581")
    assert ir1581.corridor_id == "M800" and ir1581.service_date == date(2026, 12, 17)


def test_dwell_and_pass_times_are_exact(client: TestClient) -> None:
    at_pass = _train(_get(client, at_local="10:05", service_date=DEMO_DAY), "IRN 473")
    assert at_pass.prev_station == "Crivina Hm." and at_pass.leg_progress_pct == 0.0
    # IR 1661 dwells at Ploiești Sud 13:43 - 13:45 in the 2026-2027 edition.
    dwell = _train(_get(client, at_local="13:44", service_date=DEMO_DAY), "IR 1661")
    assert dwell.prev_station == "Ploieşti Sud" and dwell.leg_progress_pct == 0.0
    assert dwell.prev_departure_local == "13:45"


def test_train_moves_along_track_over_time(client: TestClient) -> None:
    early = _train(_get(client, at_local="10:13", service_date=DEMO_DAY), "IRN 473")
    late = _train(_get(client, at_local="10:16", service_date=DEMO_DAY), "IRN 473")
    assert late.segment_id > early.segment_id  # chainage grows towards București Nord
    assert late.lat < early.lat


def test_no_trains_outside_timetable_or_calendar(client: TestClient) -> None:
    # 03:00: IRN 473 is still west of Brașov, off every anchor corridor.
    assert _get(client, at_local="03:00", service_date=DEMO_DAY).active_train_count == 0
    # After the 2026-2027 timetable expires (11 Dec 2027), nothing circulates.
    assert _get(client, at_local="10:15", service_date="2028-01-15").active_train_count == 0


# ------------------------------------------------------------------------------
# corridor_id filter
# ------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("at_local", "corridor", "expected"),
    [
        ("10:15", "ALL", {"IRN 473", "IR 1581"}),
        ("10:15", "M300", {"IRN 473"}),
        ("10:15", "M800", {"IR 1581"}),
        ("10:15", "M500", set()),
        ("13:46", "M500", {"IR 1661"}),
    ],
)
def test_corridor_filter(client: TestClient, at_local: str, corridor: str, expected: set) -> None:
    resp = _get(client, at_local=at_local, service_date=DEMO_DAY, corridor_id=corridor)
    assert {t.train_number for t in resp.trains} == expected
    assert resp.corridor_filter == corridor and resp.active_train_count == len(expected)
    if corridor != "ALL":
        assert all(t.corridor_id == corridor for t in resp.trains)


# ------------------------------------------------------------------------------
# Live Zone 2 -> Zone 1 bridge overrides + 120 s GDPR TTL
# ------------------------------------------------------------------------------


def test_gps_aggregated_override_is_observed_with_ttl(
    client: TestClient, bridge: LatestTelemetryStore
) -> None:
    assert bridge.ingest(_telemetry()) == "accepted"
    resp = _get(client, at_local="10:15", service_date=DEMO_DAY)
    irn = _train(resp, "IRN 473")
    assert (irn.position_source, irn.provenance, irn.confidence_class) == (
        "GPS_AGGREGATED",
        "OBSERVED",
        "HIGH_CONCORDANT",
    )
    assert irn.segment_id == "M300_SEG_117" and irn.progress_m == 420.0
    assert irn.corridor_id == "M300"
    assert (irn.observation_age_sec, irn.ttl_remaining_sec) == (15, 105)
    # Timetable context is kept; only the position and live fields are overridden.
    assert (irn.prev_station, irn.next_station) == ("Periş", "Buftea Hm.")
    assert resp.live_bridge_count == 1 and resp.trains[0].train_number == "IRN 473"


def test_ttl_counts_down_and_reverts_to_timetable(
    client: TestClient, bridge: LatestTelemetryStore, clock: FakeClock
) -> None:
    bridge.ingest(_telemetry(age=15))
    clock.now += 30
    irn = _train(_get(client, at_local="10:15", service_date=DEMO_DAY), "IRN 473")
    assert (irn.observation_age_sec, irn.ttl_remaining_sec) == (45, 75)

    clock.now += 75  # age exactly 120 s: still live, zero TTL left
    irn = _train(_get(client, at_local="10:15", service_date=DEMO_DAY), "IRN 473")
    assert irn.position_source == "GPS_AGGREGATED" and irn.ttl_remaining_sec == 0

    clock.now += 1  # 121 s: purged from RAM, clean reversion
    resp = _get(client, at_local="10:15", service_date=DEMO_DAY)
    irn = _train(resp, "IRN 473")
    assert (irn.position_source, irn.provenance) == ("TIMETABLE_INTERPOLATED", "MODELED")
    assert irn.observation_age_sec is None and irn.ttl_remaining_sec is None
    assert resp.live_bridge_count == 0
    assert bridge.active() == []


def test_demo_replay_override_is_hypothetical(
    client: TestClient, bridge: LatestTelemetryStore
) -> None:
    bridge.ingest(_telemetry(source_type="DEMO_REPLAY", provenance="HYPOTHETICAL", age=5))
    irn = _train(_get(client, at_local="10:15", service_date=DEMO_DAY), "IRN 473")
    assert (irn.position_source, irn.provenance, irn.confidence_class) == (
        "DEMO_REPLAY",
        "HYPOTHETICAL",
        "DEMO_REPLAY",
    )
    assert (irn.observation_age_sec, irn.ttl_remaining_sec) == (5, 115)


@pytest.mark.parametrize(
    ("source_type", "confidence_class"),
    [
        ("GPS_AGGREGATED", "LOW_SINGLE"),
        ("GPS_AGGREGATED", "DISCORDANT"),
        ("GPS_AGGREGATED", "NONE"),
        ("DEMO_REPLAY", "LOW_SINGLE"),
        ("SCHEDULE", "NONE"),
        ("INFOFER_IRIS_APPROX", "HIGH_CONCORDANT"),
    ],
)
def test_sparse_or_unsupported_telemetry_never_overrides(
    client: TestClient, bridge: LatestTelemetryStore, source_type: str, confidence_class: str
) -> None:
    bridge.ingest(_telemetry(source_type=source_type, confidence_class=confidence_class))
    resp = _get(client, at_local="10:15", service_date=DEMO_DAY)
    assert _train(resp, "IRN 473").position_source == "TIMETABLE_INTERPOLATED"
    assert resp.live_bridge_count == 0


def test_bridge_only_pin_for_train_off_timetable(
    client: TestClient, bridge: LatestTelemetryStore
) -> None:
    # IR 1581 is not timetable-active at 03:00, but a Demo Replay record places it on M800.
    bridge.ingest(
        _telemetry(
            source_type="DEMO_REPLAY",
            provenance="HYPOTHETICAL",
            train_number="IR 1581",
            service_date=date(2026, 12, 17),
            segment_id="M800_SEG_050",
            progress_m=100.0,
        )
    )
    resp = _get(client, at_local="03:00", service_date=DEMO_DAY)
    assert resp.active_train_count == resp.live_bridge_count == 1
    pin = resp.trains[0]
    assert pin.train_number == "IR 1581" and pin.position_source == "DEMO_REPLAY"
    assert pin.origin.startswith("Bucure") and pin.destination.startswith("Constan")
    assert pin.segment_id == "M800_SEG_050" and pin.corridor_id == "M800"
    assert pin.prev_departure_local is None and pin.next_arrival_local is None
    assert 0.0 <= pin.leg_progress_pct <= 100.0 and pin.is_anchor_train


def test_unknown_train_and_direction(client: TestClient, bridge: LatestTelemetryStore) -> None:
    bridge.ingest(_telemetry(train_number="R 99999", service_date=date(2026, 12, 17)))
    bridge.ingest(
        _telemetry(train_number="R 99998", service_date=date(2026, 12, 17), direction="UP")
    )
    resp = _get(client, at_local="03:00", service_date=DEMO_DAY)
    down, up = _train(resp, "R 99999"), _train(resp, "R 99998")
    assert down.origin == national_trains.UNKNOWN_TERMINUS and down.train_category == "R"
    assert (down.prev_station, down.next_station) == ("Brazi", "Crivina")
    assert (up.prev_station, up.next_station) == ("Crivina", "Brazi")
    assert abs(down.leg_progress_pct + up.leg_progress_pct - 100.0) < 0.2
    assert 170 < abs(down.bearing_deg - up.bearing_deg) < 190
    assert not down.is_anchor_train


def test_telemetry_of_other_dates_is_ignored(
    client: TestClient, bridge: LatestTelemetryStore
) -> None:
    bridge.ingest(_telemetry(service_date=date(2026, 12, 1)))
    resp = _get(client, at_local="10:15", service_date=DEMO_DAY)
    assert resp.live_bridge_count == 0


# ------------------------------------------------------------------------------
# FULL_ROMANIA_CFR_XML: synthetic XML -> --build-national-fleet -> route
# ------------------------------------------------------------------------------

_SECTION = (
    '<ElementTrasa Secventa="{seq}" CodStaOrigine="{o_code}" DenStaOrigine="{o}" '
    'CodStaDest="{d_code}" DenStaDestinatie="{d}" Km="{km}" OraP="{dep}" OraS="{arr}" '
    'StationareSecunde="{dwell}" TipOprire="{stop}" />'
)


def _tren(numar: str, category: str, sections: list[tuple]) -> str:
    body = "".join(
        _SECTION.format(
            seq=i + 1,
            o=o,
            o_code=f"{numar}{i}",
            d=d,
            d_code=f"{numar}{i + 1}",
            km=km,
            dep=dep,
            arr=arr,
            dwell=0,
            stop=stop,
        )
        for i, (o, d, km, dep, arr, stop) in enumerate(sections)
    )
    return (
        f'<Tren Numar="{numar}" CategorieTren="{category}" KmCum="0">'
        f'<Trase><Trasa Id="1">{body}</Trasa></Trase>'
        '<RestrictiiTren><CalendarTren DeLa="20251214" PinaLa="20261212" Tip="Da" Zile="127" />'
        "</RestrictiiTren></Tren>"
    )


@pytest.fixture
def fleet_inputs(tmp_path: Path) -> tuple[Path, Path]:
    trains = [
        # On M300: Brașov 10:00 -> Dârste (unlinked halt, placed by CFR km) -> Timișu -> Predeal
        _tren(
            "9001",
            "IR",
            [
                ("Braşov", "Dârste Hm.", 6164, 36000, 36600, "C"),
                ("Dârste Hm.", "Timişu de Sus Hm.", 10149, 36600, 37200, "N"),
                ("Timişu de Sus Hm.", "Predeal", 10001, 37200, 38100, "N"),
            ],
        ),
        # Off-corridor overnight: Cluj Napoca 23:55 -> Apahida 00:01 (OraS written unwrapped).
        _tren("9002", "R", [("Cluj Napoca", "Apahida", 15000, 86100, 86460, "C")]),
        # No positionable stations at all -> skipped.
        _tren("9003", "R", [("Nowhere Hm.", "Elsewhere", 5000, 40000, 40600, "C")]),
    ]
    xml = tmp_path / "trenuri.xml"
    xml.write_text(
        '<?xml version="1.0" encoding="utf-8"?><XmlIf><XmlMts>'
        '<Mt DataExport="20251203" MtValabilDeLa="20251214" MtValabilPinaLa="20261212">'
        f"<Trenuri>{''.join(trains)}</Trenuri></Mt></XmlMts></XmlIf>",
        encoding="utf-8",
    )
    stations = tmp_path / "romania_rail_stations.json"
    stations.write_text(
        json.dumps(
            {
                "license": "ODbL 1.0",
                "stations": {
                    "cluj napoca": {"name": "Cluj-Napoca", "lat": 46.78, "lon": 23.58},
                    "apahida": {"name": "Apahida", "lat": 46.80, "lon": 23.74},
                    "darste": {"name": "Dârste", "lat": 45.62, "lon": 25.63},
                },
            }
        ),
        encoding="utf-8",
    )
    return xml, stations


def test_ascii_station_key_matches_p2_index_keys() -> None:
    assert cfr_xml_etl.ascii_station_key("Bucureşti Nord Gr.A") == "bucuresti nord"
    assert cfr_xml_etl.ascii_station_key("Azuga Hm.") == "azuga"
    assert cfr_xml_etl.ascii_station_key("Tecuci Nord h.(600)") == "tecuci nord"
    assert cfr_xml_etl.ascii_station_key("Ploieşti Vest") == "ploiesti vest"
    assert cfr_xml_etl.ascii_station_key("Gara Albeni") == "albeni"


def test_fleet_cli_requires_station_index(tmp_path: Path, fleet_inputs: tuple[Path, Path]) -> None:
    xml, _ = fleet_inputs
    with pytest.raises(SystemExit):
        cfr_xml_etl.main(
            [str(xml), "--build-national-fleet", "--stations", str(tmp_path / "missing.json")]
        )


def test_full_fleet_build_and_route(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    fleet_inputs: tuple[Path, Path],
) -> None:
    xml, stations = fleet_inputs
    out = tmp_path / "romania_trains_fleet.parquet"
    args = [str(xml), "--build-national-fleet", "--stations", str(stations), "--output", str(out)]
    assert cfr_xml_etl.main(args) == 0
    assert 0 < out.stat().st_size <= cfr_xml_etl.MAX_FLEET_BYTES
    monkeypatch.setattr(national_trains, "FLEET_PARQUET", out)

    # 10:05 on M300: halfway Brașov -> Dârste, along the OSM track.
    resp = _get(client, at_local="10:05", service_date="2026-12-10")
    assert resp.fleet_scope == "FULL_ROMANIA_CFR_XML" and resp.total_catalog_trains == 2
    ir = _train(resp, "IR 9001")
    assert (ir.prev_station, ir.next_station, ir.leg_progress_pct) == ("Braşov", "Dârste Hm.", 50)
    assert ir.corridor_id == "M300" and ir.segment_id.startswith("M300_SEG_00")
    assert ir.provenance == "MODELED" and ir.progress_m is not None

    # 10:15 Dârste -> Timișu: still on M300 thanks to the CFR-km placement of the halt.
    ir = _train(_get(client, at_local="10:15", service_date="2026-12-10"), "IR 9001")
    assert ir.corridor_id == "M300" and ir.prev_station == "Dârste Hm."

    # 23:58 off-corridor: Cluj -> Apahida along the national rail graph (D-80), not a chord.
    r = _train(_get(client, at_local="23:58", service_date="2026-12-10"), "R 9002")
    assert r.corridor_id is None and r.segment_id is None and r.progress_m is None
    assert r.leg_progress_pct == 50.0 and r.next_arrival_local == "00:01"
    assert 23.58 < r.lon < 23.74 and _rail_distance_km(r.lat, r.lon) <= 0.05
    # 00:00 next day: same overnight trip, found under its origin service_date.
    r = _train(_get(client, at_local="00:00", service_date="2026-12-11"), "R 9002")
    assert r.service_date == date(2026, 12, 10)

    filtered = _get(client, at_local="10:05", service_date="2026-12-10", corridor_id="M800")
    assert filtered.trains == []


def test_unreadable_fleet_parquet_falls_back_to_anchors(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    broken = tmp_path / "romania_trains_fleet.parquet"
    broken.write_bytes(b"not a parquet file")
    monkeypatch.setattr(national_trains, "FLEET_PARQUET", broken)
    assert _get(client, at_local="10:15", service_date=DEMO_DAY).fleet_scope == (
        "ANCHOR_CORRIDORS_ONLY"
    )


def test_overnight_unwrapped_arrival_is_accepted() -> None:
    clock = cfr_xml_etl._MonotonicClock()
    assert clock.absolute(86_100) == 86_100
    assert clock.absolute(86_460) == 86_460  # 00:01 next day, written unwrapped
    assert clock.absolute(240) == 86_640  # following section, wrapped as usual


def test_committed_fleet_parquet_serves_full_romania(monkeypatch: pytest.MonkeyPatch) -> None:
    """The committed D-78 artifact loads as FULL_ROMANIA_CFR_XML with the anchor trains."""
    fleet = cfr_xml_etl.FLEET_OUTPUT
    if not fleet.exists():
        pytest.skip("romania_trains_fleet.parquet not committed in this checkout")
    assert fleet.stat().st_size <= cfr_xml_etl.MAX_FLEET_BYTES
    monkeypatch.setattr(national_trains, "FLEET_PARQUET", fleet)
    catalog = national_trains.load_fleet_catalog()
    assert catalog.scope == "FULL_ROMANIA_CFR_XML" and len(catalog.trains) >= 1_000
    assert all(catalog.find(n) is not None for n in ("IRN 473", "IR 1581", "IR 1661"))
    resp = national_trains.build_national_trains(
        service_date=date(2026, 12, 17),
        at_seconds=10 * 3600 + 15 * 60,
        telemetry=LatestTelemetryStore(),
    )
    irn = _train(resp, "IRN 473")
    assert irn.service_date == IRN_473_TRIP and irn.corridor_id == "M300"
    assert (irn.prev_station, irn.next_station) == ("Periş", "Buftea Hm.")
    assert resp.active_train_count > 50


# ------------------------------------------------------------------------------
# D-80: national pins stay on the rails (rail polyline graph, no straight chords)
# ------------------------------------------------------------------------------


@pytest.mark.parametrize("at_local", ["10:15", "17:30"])
def test_active_national_trains_stay_on_the_rails(
    monkeypatch: pytest.MonkeyPatch, at_local: str
) -> None:
    """Every active train of the committed fleet lies on `romania_rail_network.geojson`."""
    if not cfr_xml_etl.FLEET_OUTPUT.exists():
        pytest.skip("romania_trains_fleet.parquet not committed in this checkout")
    monkeypatch.setattr(national_trains, "FLEET_PARQUET", cfr_xml_etl.FLEET_OUTPUT)
    hours, minutes = map(int, at_local.split(":"))
    resp = national_trains.build_national_trains(
        service_date=date(2026, 12, 17),
        at_seconds=hours * 3600 + minutes * 60,
        telemetry=LatestTelemetryStore(),
    )
    assert resp.fleet_scope == "FULL_ROMANIA_CFR_XML" and resp.active_train_count > 50
    off_rail = {t.train_number: _rail_distance_km(t.lat, t.lon) for t in resp.trains}
    worst = max(off_rail, key=off_rail.get)
    assert off_rail[worst] <= 2.0, f"{worst} floats {off_rail[worst]:.2f} km off the rails"
    assert statistics.median(off_rail.values()) <= 0.3


def _network(tmp_path: Path, *lines: list[tuple[float, float]]) -> rail_graph.RailGraph:
    """Synthetic network from (lat, lon) polylines."""
    path = tmp_path / "network.geojson"
    features = [
        {
            "type": "Feature",
            "properties": {},
            "geometry": {"type": "LineString", "coordinates": [[lon, lat] for lat, lon in line]},
        }
        for line in lines
    ]
    path.write_text(json.dumps({"type": "FeatureCollection", "features": features}), "utf-8")
    return rail_graph.build_rail_graph(path)


def test_leg_follows_curved_rail_not_the_chord(tmp_path: Path) -> None:
    # An L-shaped line: north 11.1 km, then east 7.9 km. The chord midpoint is ~4 km off it.
    graph = _network(tmp_path, [(45.0, 25.0), (45.1, 25.0), (45.1, 25.1)])
    a, b = (45.0, 25.0), (45.1, 25.1)
    lat, lon, bearing = rail_graph.rail_position(a, b, 0.5, graph)
    assert lon == pytest.approx(25.0, abs=1e-6) and 45.08 < lat < 45.09  # still going north
    assert bearing == pytest.approx(0.0, abs=0.5)
    lat, lon, bearing = rail_graph.rail_position(a, b, 0.9, graph)
    assert lat == pytest.approx(45.1, abs=1e-6) and 25.0 < lon < 25.1
    assert bearing == pytest.approx(90.0, abs=1.0)  # track tangent, heading east
    leg = rail_graph.shortest_rail_leg(graph, a, b)
    assert leg is not None and leg.length_km == pytest.approx(11.12 + 7.86, abs=0.1)


def test_t_junction_between_sparse_vertices_is_stitched(tmp_path: Path) -> None:
    # A 2-vertex mainline and a branch starting ~30 m beside its interior (no shared vertex).
    graph = _network(tmp_path, [(45.0, 25.0), (45.0, 25.2)], [(45.0003, 25.1), (45.1, 25.1)])
    leg = rail_graph.shortest_rail_leg(graph, (45.0, 25.0), (45.1, 25.1))
    assert leg is not None
    assert any(abs(lat - 45.0) < 1e-3 and abs(lon - 25.1) < 1e-3 for lat, lon in leg.points)
    assert leg.length_km == pytest.approx(7.86 + 11.12, abs=0.2)


def test_disconnected_or_long_detour_snaps_to_nearest_rail(tmp_path: Path) -> None:
    disconnected = _network(tmp_path, [(45.0, 25.0), (45.0, 25.05)], [(45.0, 25.1), (45.0, 25.2)])
    a, b = (45.0, 25.0), (45.0, 25.2)
    assert rail_graph.shortest_rail_leg(disconnected, a, b) is None
    lat, lon, bearing = rail_graph.rail_position(a, b, 0.4, disconnected)
    assert lat == pytest.approx(45.0, abs=1e-6) and 25.05 <= lon <= 25.1  # snapped onto a rail
    assert bearing == pytest.approx(90.0, abs=1.0)  # along the rail, towards b

    # Stations 2 km apart across a valley; the rail loops ~25 km around (> 2.5x).
    loop = _network(tmp_path, [(45.0, 25.0), (45.1, 25.0), (45.1, 25.025), (45.0, 25.025)])
    a, b = (45.0, 25.0), (45.0, 25.025)
    assert rail_graph.shortest_rail_leg(loop, a, b) is None
    lat, lon, _ = rail_graph.rail_position(a, b, 0.5, loop)
    # The chord midpoint snaps onto the nearest rail: the foot of either arm of the loop.
    assert lat == pytest.approx(45.0, abs=1e-6)
    assert min(abs(lon - 25.0), abs(lon - 25.025)) < 1e-6


def test_legs_are_cached_per_station_pair(tmp_path: Path) -> None:
    graph = _network(tmp_path, [(45.0, 25.0), (45.1, 25.0), (45.1, 25.1)])
    before = rail_graph._cached_leg.cache_info()
    for fraction in (0.1, 0.5, 0.9):
        rail_graph.rail_position((45.0, 25.0), (45.1, 25.1), fraction, graph)
    after = rail_graph._cached_leg.cache_info()
    assert after.misses - before.misses == 1 and after.hits - before.hits == 2


def test_missing_network_falls_back_to_straight_line(tmp_path: Path) -> None:
    assert rail_graph.load_rail_graph(tmp_path / "absent.geojson") is None
    lat, lon, bearing = rail_graph.rail_position((45.0, 25.0), (45.0, 25.2), 0.5, graph=None)
    if rail_graph.load_rail_graph() is None:  # no committed network in this checkout
        assert (lat, lon) == (45.0, 25.1) and bearing == pytest.approx(90.0, abs=0.1)
