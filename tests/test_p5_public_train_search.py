"""Zone 2 national train search against the committed, offline CFR artifacts."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, date, datetime, tzinfo
from pathlib import Path
from typing import NoReturn

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.public_api import main as public_api
from backend.public_api.gps_aggregator import InMemoryGpsAggregator
from contracts.schemas import AggregatedTrainTelemetry, PublicTrainSearchResponse, TrainSchedule

TRAINS = "/api/public/trains"
SEARCH = f"{TRAINS}/search"


@pytest.fixture
def offline_client(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[TestClient]:
    def reject_network(*_args: object, **_kwargs: object) -> NoReturn:
        pytest.fail("National train search and lookup must work without network access")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", reject_network)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", reject_network)
    monkeypatch.setenv("OFFLINE_DEMO_MODE", "true")
    monkeypatch.setenv("BRIDGE_TARGET_URL", "")
    monkeypatch.setenv("BRIDGE_SERVICE_TOKEN", "")
    monkeypatch.setattr(public_api, "INFOFER_SNAPSHOT_PARQUET", tmp_path / "absent.parquet")
    monkeypatch.setattr(public_api, "gps_aggregator", InMemoryGpsAggregator())
    with TestClient(public_api.app) as client:
        yield client


def _search(client: TestClient, **params: str | int) -> PublicTrainSearchResponse:
    response = client.get(SEARCH, params=params)
    assert response.status_code == 200, response.text
    return PublicTrainSearchResponse.model_validate(response.json())


def test_d81_keeps_the_ordered_flagship_train_list(offline_client: TestClient) -> None:
    response = offline_client.get(TRAINS)
    assert response.status_code == 200
    anchors = [
        (item["train_number"], item["corridor_id"], item["service_date"])
        for item in response.json()
    ]
    assert anchors == [
        ("IRN 473", "M300", "2026-12-16"),
        ("IR 1581", "M800", "2026-12-17"),
        ("IR 1661", "M500", "2026-12-17"),
    ]


@pytest.mark.parametrize(
    ("category", "total"),
    [("ALL", 1_076), ("IC", 19), ("IRN", 33), ("IR", 171), ("R", 732), ("RE", 72)],
)
def test_d81_filters_and_limits_the_official_fleet(
    offline_client: TestClient, category: str, total: int
) -> None:
    result = _search(offline_client, category=category, limit=3)
    assert result.category == category
    assert result.total_catalog_trains == 1_076
    assert result.matched_count == total
    assert result.provenance == "OBSERVED"
    assert len(result.items) == 3
    assert all(item.source_license == "OGL-ROU-1.0" for item in result.items)
    if category != "ALL":
        assert {item.train_category for item in result.items} == {category}


def test_d81_unfiltered_search_has_default_page_and_total(offline_client: TestClient) -> None:
    result = _search(offline_client)
    assert result.query == ""
    assert result.category == "ALL"
    assert result.matched_count == result.total_catalog_trains == 1_076
    assert len(result.items) == 25


def test_d81_searches_endpoint_and_intermediate_stations(offline_client: TestClient) -> None:
    cluj = _search(offline_client, q="cluj", category="IC")
    assert {item.train_number for item in cluj.items} == {"IC 531", "IC 532"}
    ic_531 = next(item for item in cluj.items if item.train_number == "IC 531")
    assert ic_531.corridor_id == "M300"
    assert ic_531.supports_gps_crowdsourcing
    assert not ic_531.is_anchor_train
    assert not ic_531.supports_demo_replay

    cluj_overnight = _search(offline_client, q="cluj", category="IRN")
    assert {item.train_number for item in cluj_overnight.items[:3]} == {
        "IRN 1643",
        "IRN 1644",
        "IRN 1948",
    }
    assert {item.train_number for item in cluj_overnight.items[3:]} == {"IRN 1763", "IRN 1765"}

    for query in ("timisoara", "Timișoara", "Timişoara"):
        result = _search(offline_client, q=query, category="RE")
        assert {item.train_number for item in result.items} == {"RE 18200", "RE 18201"}
        assert result.matched_count == 2
        assert all(
            "timi" not in f"{item.origin} {item.destination}".casefold() for item in result.items
        )


def test_d81_matches_train_numbers_and_support_flags(offline_client: TestClient) -> None:
    anchor = _search(offline_client, q="473", limit=1).items[0]
    assert anchor.train_number == "IRN 473"
    assert anchor.train_category == "IRN"
    assert (anchor.departure_local, anchor.arrival_local) == ("23:27", "10:30")
    assert anchor.corridor_id == "M300"
    assert anchor.is_anchor_train and anchor.supports_gps_crowdsourcing
    assert anchor.supports_demo_replay

    constanta = _search(offline_client, q="1581", limit=1).items[0]
    assert constanta.train_number == "IR 1581"
    assert constanta.corridor_id == "M800"
    assert constanta.is_anchor_train and constanta.supports_gps_crowdsourcing
    assert not constanta.supports_demo_replay

    regional = _search(offline_client, q="R 4205", limit=1).items[0]
    assert regional.train_number == "R 4205"
    assert regional.corridor_id is None
    assert not regional.is_anchor_train
    assert not regional.supports_gps_crowdsourcing
    assert not regional.supports_demo_replay


@pytest.mark.parametrize(
    "params",
    [
        {"category": "invalid-private-text"},
        {"limit": "0"},
        {"limit": "51"},
        {"limit": "invalid-private-text"},
    ],
)
def test_d81_rejects_bad_query_parameters_without_echoing_input(
    offline_client: TestClient, params: dict[str, str]
) -> None:
    response = offline_client.get(SEARCH, params=params)
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid request"}
    assert response.headers["Cache-Control"] == "no-store"


def test_d81_serves_a_national_train_schedule_and_no_gps_position(
    offline_client: TestClient,
) -> None:
    detail = offline_client.get(f"{TRAINS}/IC%20531")
    assert detail.status_code == 200
    schedule = TrainSchedule.model_validate(detail.json())
    assert schedule.trip_key.train_number == "IC 531"
    assert schedule.trip_key.service_date == date(2026, 12, 17)
    assert schedule.source_license == "OGL-ROU-1.0"
    assert schedule.stops[0].departure_local == "12:59"
    assert schedule.stops[-1].arrival_local == "20:52"
    assert (schedule.stops[-1].lat, schedule.stops[-1].lon) == pytest.approx((46.78462, 23.58617))

    position = offline_client.get(f"{TRAINS}/531/position")
    assert position.status_code == 200
    telemetry = AggregatedTrainTelemetry.model_validate(position.json())
    assert telemetry.trip_key == schedule.trip_key
    assert telemetry.source_type == "SCHEDULE"
    assert telemetry.confidence_class == "NONE"

    assert offline_client.get(f"{TRAINS}/IC%20999999").status_code == 404
    assert offline_client.get(f"{TRAINS}/IC%20999999/position").status_code == 404


def test_d81_enriches_anchor_coordinates_without_losing_linked_passes(
    offline_client: TestClient,
) -> None:
    detail = offline_client.get(f"{TRAINS}/IRN%20473")
    assert detail.status_code == 200
    schedule = TrainSchedule.model_validate(detail.json())
    assert schedule.trip_key.service_date == date(2026, 12, 16)
    assert schedule.stops[0].departure_local == "23:27"
    brazi = next(stop for stop in schedule.stops if stop.segment_id == "M300_SEG_116")
    assert (brazi.stop_type, brazi.arrival_local, brazi.arrival_day_offset) == ("PASS", "09:59", 1)
    assert (brazi.lat, brazi.lon) == pytest.approx((44.86289, 26.02668))


def test_d81_positions_use_parquet_sequences_and_label_timetable_references(
    offline_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    class DemoClock:
        @staticmethod
        def now(tz: tzinfo) -> datetime:
            return datetime(2026, 12, 17, 9, tzinfo=UTC).astimezone(tz)

    monkeypatch.setattr(public_api, "datetime", DemoClock)

    # At 11:00 Bucharest time the daily service has reached its last row,
    # whose CFR sequence is 39 even though the Parquet has only 38 rows.
    daily = offline_client.get(
        f"{TRAINS}/R%204205/position", headers={"Origin": "http://127.0.0.1:5174"}
    )
    assert daily.status_code == 200
    assert daily.json()["segment_id"] == "NATIONAL_STOP_39"
    assert daily.headers["X-ORTE-Position-Stop-Index"] == "37"
    assert "X-ORTE-Position-Stop-Index" in daily.headers["Access-Control-Expose-Headers"]
    assert "X-ORTE-Service-Date-Status" not in daily.headers

    # IR 16016 starts operating in Jan 2027 (reference-only on Dec 17) and begins at CFR sequence 5.
    detail = offline_client.get(f"{TRAINS}/IR%2016016")
    reference = offline_client.get(f"{TRAINS}/IR%2016016/position")
    assert detail.status_code == reference.status_code == 200
    assert detail.headers["X-ORTE-Service-Date-Status"] == "TIMETABLE_REFERENCE"
    assert reference.headers["X-ORTE-Service-Date-Status"] == "TIMETABLE_REFERENCE"
    assert reference.headers["X-ORTE-Position-Stop-Index"] == "0"
    assert reference.json()["segment_id"] == "NATIONAL_STOP_5"


def test_d81_keeps_crowdsourcing_and_replay_scoped(offline_client: TestClient) -> None:
    national = offline_client.get(f"{TRAINS}/R%204205/position")
    assert national.status_code == 200
    position = AggregatedTrainTelemetry.model_validate(national.json())
    assert position.segment_id.startswith("NATIONAL_STOP_")
    assert position.source_type == "SCHEDULE"

    session = offline_client.post(
        "/api/passenger/location-session",
        json={"action": "start", "train_number": "R 4205", "consent_granted": True},
    )
    assert session.status_code == 422

    replay = offline_client.post("/api/passenger/demo-replay", json={"train_number": "IC 531"})
    assert replay.status_code == 422
