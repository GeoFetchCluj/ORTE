"""D-86 offline public radar regression tests using the committed CFR and OSM artifacts."""

from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import NoReturn

import httpx
import pytest
from fastapi.testclient import TestClient
from shapely.geometry import LineString, Point
from shapely.strtree import STRtree

from backend.public_api import main as public_api
from backend.public_api.gps_aggregator import InMemoryGpsAggregator
from contracts.schemas import PublicLiveRadarResponse, PublicLiveRadarTrain

RADAR = "/api/public/live-radar"
NETWORK = "/api/public/rail-network"
IRN_473 = "IRN 473"
DAY = date(2026, 12, 17)
PEAK = datetime(2026, 12, 17, 8, 15, tzinfo=UTC)
EXPRESS = {"IC", "IRN", "IR"}


@dataclass
class RadarClock:
    now: datetime = PEAK


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> RadarClock:
    clock = RadarClock()
    monkeypatch.setattr(public_api, "_utc_now", lambda: clock.now)
    return clock


@pytest.fixture
def offline_client(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, clock: RadarClock
) -> Iterator[TestClient]:
    def reject_network(*_args: object, **_kwargs: object) -> NoReturn:
        pytest.fail("Zone 2 live radar and rail geometry must work offline")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", reject_network)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", reject_network)
    monkeypatch.setenv("OFFLINE_DEMO_MODE", "true")
    monkeypatch.setenv("BRIDGE_TARGET_URL", "")
    monkeypatch.setenv("BRIDGE_SERVICE_TOKEN", "")
    monkeypatch.setattr(public_api, "INFOFER_SNAPSHOT_PARQUET", tmp_path / "absent.parquet")
    monkeypatch.setattr(public_api, "gps_aggregator", InMemoryGpsAggregator())
    monkeypatch.setattr(public_api, "_latest_demo_replay", None)
    with TestClient(public_api.app) as client:
        yield client


def _radar(client: TestClient, **params: str) -> PublicLiveRadarResponse:
    response = client.get(
        RADAR, params={"service_date": DAY.isoformat(), "at_local": "10:15", **params}
    )
    assert response.status_code == 200, response.text
    return PublicLiveRadarResponse.model_validate(response.json())


def _pin(radar: PublicLiveRadarResponse, train_number: str = IRN_473) -> PublicLiveRadarTrain:
    matching = [train for train in radar.trains if train.train_number == train_number]
    assert len(matching) == 1
    return matching[0]


def _consented_gps_ping(
    client: TestClient,
    trip_key: dict[str, str],
    now: datetime,
    segment_id: str,
    progress_m: float = 200.0,
) -> str:
    session = client.post(
        "/api/passenger/location-session",
        json={"action": "start", "train_number": IRN_473, "consent_granted": True},
    )
    assert session.status_code == 200
    token = session.json()["ephemeral_token"]
    observation = client.post(
        "/api/passenger/observations",
        json={
            "ephemeral_token": token,
            "trip_key": trip_key,
            "segment_id": segment_id,
            "progress_m": progress_m,
            "observed_at_utc": now.isoformat(),
        },
    )
    assert observation.status_code == 202
    return token


def test_d86_radar_uses_the_cfr_calendar_and_overnight_origin_date(
    offline_client: TestClient,
) -> None:
    result = _radar(offline_client, category="ALL")
    assert result.generated_at_utc == PEAK
    assert (result.service_date, result.at_local, result.category_filter) == (DAY, "10:15", "ALL")
    assert result.total_catalog_trains == 1_076
    assert result.active_train_count == len(result.trains) == 90
    assert result.live_gps_count == 0
    assert all(
        (train.position_source, train.provenance, train.confidence_class)
        == ("TIMETABLE_INTERPOLATED", "MODELED", "SCHEDULE_ONLY")
        and train.observation_age_sec is None
        and train.ttl_remaining_sec is None
        for train in result.trains
    )
    overnight = _pin(result)
    assert overnight.service_date == date(2026, 12, 16)
    assert overnight.is_anchor_train and overnight.supports_gps_crowdsourcing
    assert overnight.corridor_id == "M300"
    assert overnight.prev_station.casefold().startswith("peri")
    assert overnight.next_station.startswith("Buftea")
    assert 0 < overnight.leg_progress_pct < 100
    assert _pin(result, "IR 1581").service_date == DAY
    assert {"IC 531", "IR 1661"}.isdisjoint(train.train_number for train in result.trains)


def test_d86_express_filter_accepts_an_active_regional_pin(offline_client: TestClient) -> None:
    express = _radar(offline_client)
    assert express.category_filter == "EXPRESS"
    assert express.active_train_count == len(express.trains) == 37
    assert {train.train_category for train in express.trains} == EXPRESS

    pinned = _radar(offline_client, train_number="2703")
    assert _pin(pinned, "R 2703").train_category == "R"
    assert pinned.active_train_count == len(pinned.trains) == 38

    inactive = _radar(offline_client, train_number="IR 1661")
    assert inactive.active_train_count == len(inactive.trains) == 37
    assert all(train.train_number != "IR 1661" for train in inactive.trains)


def test_d86_pins_advance_on_curved_osm_rail_between_timing_points(
    offline_client: TestClient,
) -> None:
    # IR 1833 traverses the pronounced curve between Mestecăniș (10:09) and Iacobeni (10:19).
    first = _pin(_radar(offline_client, at_local="10:12"), "IR 1833")
    second = _pin(_radar(offline_client, at_local="10:16"), "IR 1833")
    assert first.prev_station == second.prev_station
    assert first.next_station == second.next_station == "Iacobeni"
    assert 0 < first.leg_progress_pct < second.leg_progress_pct < 100

    network = offline_client.get(NETWORK).json()
    rails = [LineString(feature["geometry"]["coordinates"]) for feature in network["features"]]
    nearest = STRtree(rails)
    chord = LineString([(25.33951, 47.45069), (25.30892, 47.41894)])
    first_point, second_point = (Point(pin.lon, pin.lat) for pin in (first, second))
    assert first_point.distance(second_point) > 0.001
    for point in (first_point, second_point):
        assert point.distance(rails[nearest.nearest(point)]) < 0.001
        assert point.distance(chord) > 0.001


def test_d86_rail_network_exposes_only_public_track_geometry(offline_client: TestClient) -> None:
    response = offline_client.get(NETWORK)
    assert response.status_code == 200
    payload = response.json()
    assert payload["type"] == "FeatureCollection"
    assert set(payload) <= {"type", "features", "source", "license", "attribution"}

    source = json.loads(public_api.RAIL_NETWORK_GEOJSON.read_text(encoding="utf-8"))
    assert len(payload["features"]) == len(source["features"]) == 3_318
    for feature, raw in zip(payload["features"], source["features"], strict=True):
        assert set(feature) == {"type", "geometry", "properties"}
        assert feature["type"] == "Feature"
        assert feature["geometry"] == raw["geometry"]
        assert feature["geometry"]["type"] == "LineString"
        assert set(feature["properties"]) == {"line_class"}


def test_d86_missing_rail_network_returns_a_service_unavailable_response(
    offline_client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(public_api, "RAIL_NETWORK_GEOJSON", tmp_path / "missing.geojson")
    assert offline_client.get(NETWORK).status_code == 503


@pytest.mark.parametrize(
    "params",
    [
        {"at_local": "25:00"},
        {"at_local": "10:60"},
        {"at_local": "9:05"},
        {"service_date": "2026-02-30"},
        {"service_date": "0"},
        {"category": "invalid-private-text"},
    ],
)
def test_d86_invalid_queries_return_sanitized_422(
    offline_client: TestClient, params: dict[str, str]
) -> None:
    response = offline_client.get(RADAR, params=params)
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid request"}
    assert response.headers["Cache-Control"] == "no-store"


def test_d86_only_three_consenting_concordant_pings_can_replace_the_modeled_pin(
    offline_client: TestClient, clock: RadarClock
) -> None:
    trip_key = offline_client.get("/api/public/trains/IRN%20473").json()["trip_key"]
    for contributor, progress_m in enumerate((200.0, 450.0, 700.0), start=1):
        _consented_gps_ping(offline_client, trip_key, clock.now, "M300_SEG_116", progress_m)
        if contributor < 3:
            sparse = _radar(offline_client)
            assert _pin(sparse).position_source == "TIMETABLE_INTERPOLATED"
            assert sparse.live_gps_count == 0

    clock.now += timedelta(seconds=15)
    radar = _radar(offline_client)
    live = _pin(radar)
    assert radar.live_gps_count == 1
    assert (live.position_source, live.provenance, live.confidence_class) == (
        "GPS_AGGREGATED",
        "OBSERVED",
        "HIGH_CONCORDANT",
    )
    assert (live.segment_id, live.observation_age_sec, live.ttl_remaining_sec) == (
        "M300_SEG_116",
        15,
        105,
    )

    clock.now += timedelta(seconds=106)
    expired = _radar(offline_client)
    assert expired.live_gps_count == 0
    assert _pin(expired).position_source == "TIMETABLE_INTERPOLATED"


def test_d86_discordance_and_consent_withdrawal_leave_only_the_modeled_pin(
    offline_client: TestClient, clock: RadarClock
) -> None:
    trip_key = offline_client.get("/api/public/trains/IRN%20473").json()["trip_key"]
    for segment_id in ("M300_SEG_116", "M300_SEG_117", "M300_SEG_118"):
        _consented_gps_ping(offline_client, trip_key, clock.now, segment_id)
    discordant = _radar(offline_client)
    assert discordant.live_gps_count == 0
    assert _pin(discordant).position_source == "TIMETABLE_INTERPOLATED"

    _consented_gps_ping(offline_client, trip_key, clock.now, "M300_SEG_116")
    token = _consented_gps_ping(offline_client, trip_key, clock.now, "M300_SEG_116")
    assert _pin(_radar(offline_client)).position_source == "GPS_AGGREGATED"

    stop = offline_client.post(
        "/api/passenger/location-session",
        json={
            "action": "stop",
            "train_number": IRN_473,
            "ephemeral_token": token,
            "consent_granted": False,
        },
    )
    assert stop.status_code == 200
    withdrawn = _radar(offline_client)
    assert withdrawn.live_gps_count == 0
    assert _pin(withdrawn).position_source == "TIMETABLE_INTERPOLATED"


def test_d86_replay_expires_and_never_counts_as_observed_gps(
    offline_client: TestClient, clock: RadarClock
) -> None:
    response = offline_client.post(
        "/api/passenger/demo-replay",
        json={"train_number": IRN_473, "step_index": 1, "observation_age_sec": 114},
    )
    assert response.status_code == 200
    radar = _radar(offline_client)
    replay = _pin(radar)
    assert radar.live_gps_count == 0
    assert (replay.position_source, replay.provenance, replay.confidence_class) == (
        "DEMO_REPLAY",
        "HYPOTHETICAL",
        "DEMO_REPLAY",
    )
    assert (replay.segment_id, replay.observation_age_sec, replay.ttl_remaining_sec) == (
        "M300_SEG_123",
        114,
        6,
    )

    clock.now += timedelta(seconds=7)
    expired = _radar(offline_client)
    assert expired.live_gps_count == 0
    assert _pin(expired).position_source == "TIMETABLE_INTERPOLATED"


def test_d86_uses_bucharest_now_and_allows_default_date_replay_rehearsal(
    offline_client: TestClient, clock: RadarClock
) -> None:
    clock.now = datetime(2026, 12, 8, 22, 5, tzinfo=UTC)
    replay = offline_client.post("/api/passenger/demo-replay", json={"train_number": IRN_473})
    assert replay.status_code == 200

    response = offline_client.get(RADAR)
    assert response.status_code == 200
    radar = PublicLiveRadarResponse.model_validate(response.json())
    assert (radar.service_date, radar.at_local) == (date(2026, 12, 9), "00:05")
    anchor = _pin(radar)
    assert anchor.service_date == date(2026, 12, 16)
    assert anchor.position_source == "DEMO_REPLAY"


def test_d87_train_route_returns_curved_osm_rail_geometry_without_eo_fields(
    offline_client: TestClient,
) -> None:
    response = offline_client.get("/api/public/trains/IC%20531/route")
    assert response.status_code == 200
    payload = response.json()
    assert payload["type"] == "Feature"
    assert payload["geometry"]["type"] == "LineString"
    coords = payload["geometry"]["coordinates"]
    # Curved OSM path has far more vertices than the raw timetable stops
    sched = offline_client.get("/api/public/trains/IC%20531").json()
    assert len(coords) > len(sched["stops"]) * 2
    assert set(payload["properties"].keys()) == {"train_number", "corridor_id"}
    assert "s3_lst_c" not in json.dumps(payload)
