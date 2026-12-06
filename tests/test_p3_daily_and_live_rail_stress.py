"""P3 D-67 / D-68 regression tests (DECISIONS.md D-72) — zero network access.

Owner: P3 (P3_Radu), submitted for P1 review (new file; `test_contracts_and_guards.py`
is untouched). Covers the `?snapshot=archive|recent` national routes, `?include_recent`
on `/heatmap`, and `GET /api/internal/live-rail-stress` with a mocked Open-Meteo fetcher.
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.internal_api import live_rail_stress as lrs
from backend.internal_api import multiscale, store
from backend.internal_api.main import app
from backend.internal_api.settings import InternalApiSettings, get_settings
from contracts.schemas import (
    LiveCorridorRailStressResponse,
    SegmentThermalObservation,
    Sentinel3BackdropMeta,
)

VIEWER = {"Authorization": "Bearer viewer-demo-token"}
NATIONAL_ROUTES = (
    "/api/internal/backdrop/s3",
    "/api/internal/backdrop/s3.png",
    "/api/internal/national-network",
)
ARCHIVE_SCENE = "S3A_SL_2_LST_20240709T082443_20240709T082743_0179_114_235_2160"


@pytest.fixture
def client() -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def network(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Enable the (mocked) network path and give every test a cold live cache."""
    app.dependency_overrides[get_settings] = lambda: InternalApiSettings(
        live_conditions_disable_network=False, _env_file=None
    )
    lrs.live_rail_stress_service.clear()
    yield
    lrs.live_rail_stress_service.clear()
    app.dependency_overrides.pop(get_settings, None)


def _missing(tmp_path: Path, name: str) -> Path:
    return tmp_path / name  # never created


# ------------------------------------------------------------------------------
# D-68 national snapshot switcher
# ------------------------------------------------------------------------------


@pytest.mark.parametrize("params", [{}, {"snapshot": "archive"}])
def test_archive_snapshot_is_default_and_unchanged(client: TestClient, params: dict) -> None:
    meta = client.get(NATIONAL_ROUTES[0], headers=VIEWER, params=params)
    assert meta.status_code == 200
    assert Sentinel3BackdropMeta.model_validate(meta.json()).scene_id == ARCHIVE_SCENE
    assert meta.headers["x-orte-data-source"] == "P2_RENDER_META"
    png = client.get(NATIONAL_ROUTES[1], headers=VIEWER, params=params)
    assert png.status_code == 200 and png.content.startswith(b"\x89PNG")
    net = client.get(NATIONAL_ROUTES[2], headers=VIEWER, params=params)
    assert net.status_code == 200 and int(net.headers["x-orte-feature-count"]) == 3318


def test_recent_snapshot_serves_daily_refresh_files(client: TestClient) -> None:
    if not multiscale.S3_RECENT_META.exists():
        pytest.skip("daily-refresh recent snapshot not committed in this checkout")
    meta = client.get(NATIONAL_ROUTES[0], headers=VIEWER, params={"snapshot": "recent"})
    assert meta.status_code == 200
    recent = Sentinel3BackdropMeta.model_validate(meta.json())
    assert recent.scene_id != ARCHIVE_SCENE  # never relabels the July 2024 archive
    assert recent.native_resolution_m == 1000
    assert meta.headers["x-orte-data-source"] == "P2_DAILY_REFRESH_META"
    assert meta.headers["x-orte-snapshot"] == "recent"
    png = client.get(NATIONAL_ROUTES[1], headers=VIEWER, params={"snapshot": "recent"})
    assert png.status_code == 200 and png.content.startswith(b"\x89PNG")
    archive_png = client.get(NATIONAL_ROUTES[1], headers=VIEWER)
    assert png.content != archive_png.content
    net = client.get(NATIONAL_ROUTES[2], headers=VIEWER, params={"snapshot": "recent"})
    assert net.status_code == 200 and net.json()["type"] == "FeatureCollection"


def test_recent_snapshot_missing_is_503_pending_never_archive(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(multiscale, "S3_RECENT_META", _missing(tmp_path, "meta.json"))
    monkeypatch.setattr(multiscale, "S3_RECENT_PNG", _missing(tmp_path, "recent.png"))
    monkeypatch.setattr(
        multiscale, "NATIONAL_NETWORK_RECENT_GEOJSON", _missing(tmp_path, "net.geojson")
    )
    for route in NATIONAL_ROUTES:
        resp = client.get(route, headers=VIEWER, params={"snapshot": "recent"})
        assert resp.status_code == 503, route
        assert resp.headers["x-orte-artifact-status"] == "PENDING"
        assert resp.headers["retry-after"]
        # the archive is still served on its own snapshot
        assert client.get(route, headers=VIEWER).status_code == 200


def test_snapshot_rejects_unknown_value_and_requires_auth(client: TestClient) -> None:
    for route in NATIONAL_ROUTES:
        assert client.get(route, headers=VIEWER, params={"snapshot": "latest"}).status_code == 422
        assert client.get(route, params={"snapshot": "recent"}).status_code == 401


# ------------------------------------------------------------------------------
# D-67 include_recent on /heatmap
# ------------------------------------------------------------------------------


def test_heatmap_include_recent_false_is_the_frozen_archive(client: TestClient) -> None:
    base = client.get("/api/internal/heatmap", headers=VIEWER, params={"corridor_id": "ALL"})
    explicit = client.get(
        "/api/internal/heatmap",
        headers=VIEWER,
        params={"corridor_id": "ALL", "include_recent": "false"},
    )
    assert base.status_code == explicit.status_code == 200
    assert base.json() == explicit.json()
    assert len(base.json()) == 1178  # M300 332 + M800 446 + M500 400


def test_heatmap_include_recent_true_appends_deduped_valid_rows(client: TestClient) -> None:
    if not store.THERMAL_RECENT_PARQUET.exists():
        pytest.skip("thermal_obs_recent.parquet not committed in this checkout")
    for corridor in ("M300", "M800", "M500", "ALL"):
        params = {"corridor_id": corridor}
        base = client.get("/api/internal/heatmap", headers=VIEWER, params=params).json()
        both = client.get(
            "/api/internal/heatmap", headers=VIEWER, params={**params, "include_recent": "true"}
        ).json()
        assert len(both) > len(base)
        keys = [(r["segment_id"], r["scene_id"]) for r in both]
        assert len(keys) == len(set(keys))  # deduped by (segment_id, scene_id)
        assert {r["scene_id"] for r in base} < {r["scene_id"] for r in both}
        for row in both:
            obs = SegmentThermalObservation.model_validate(row)  # Guardrail 1 re-checked
            assert obs.pass_type == "DAY"
            assert corridor == "ALL" or obs.corridor_id == corridor


def test_heatmap_include_recent_without_parquet_returns_baseline(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(store, "THERMAL_RECENT_PARQUET", _missing(tmp_path, "recent.parquet"))
    params = {"corridor_id": "ALL"}
    base = client.get("/api/internal/heatmap", headers=VIEWER, params=params).json()
    both = client.get(
        "/api/internal/heatmap", headers=VIEWER, params={**params, "include_recent": "true"}
    ).json()
    assert both == base


# ------------------------------------------------------------------------------
# D-67 /live-rail-stress (mocked Open-Meteo, never the real network)
# ------------------------------------------------------------------------------


def _fake_open_meteo(air_by_anchor: list[float], solar: float = 0.0):
    async def fetch(url: str, params: dict) -> list[dict]:
        count = len(params["latitude"].split(","))
        assert count == len(air_by_anchor)
        return [
            {
                "current": {
                    "time": "2026-12-06T13:30",
                    "temperature_2m": air,
                    "wind_speed_10m": 2.0,
                    "shortwave_radiation": solar,
                    "precipitation": 0.0,
                }
            }
            for air in air_by_anchor
        ]

    return fetch


def test_live_rail_stress_online_models_all_589_segments(
    client: TestClient, network: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    anchors = lrs.corridor_anchors()
    assert len(anchors) == 12
    assert {a.corridor_id for a in anchors} == {"M300", "M800", "M500"}
    monkeypatch.setattr(
        lrs.live_rail_stress_service, "fetcher", _fake_open_meteo([-2.0] * len(anchors))
    )
    resp = client.get("/api/internal/live-rail-stress", headers=VIEWER)
    assert resp.status_code == 200
    body = LiveCorridorRailStressResponse.model_validate(resp.json())
    assert body.live_status == "LIVE" and body.provenance == "MODELED"
    assert body.corridor_id == "ALL" and body.sampled_anchor_count == 12
    assert len(body.segments) == 589
    assert {s.corridor_id for s in body.segments} == {"M300", "M800", "M500"}
    assert all(s.stress_regime == "TENSILE_WINTER" for s in body.segments)
    assert all(s.ideal_thermal_stress_mpa > 5.0 for s in body.segments)

    m800 = client.get(
        "/api/internal/live-rail-stress", headers=VIEWER, params={"corridor_id": "M800"}
    )
    m800_body = m800.json()
    assert m800_body["sampled_anchor_count"] == 4 and len(m800_body["segments"]) == 223


def test_live_rail_stress_interpolates_and_flags_summer_compression(
    network: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    anchors = lrs.corridor_anchors()
    # M300 anchors 10 -> 40 °C along chainage; others hot summer noon
    air = [10.0, 20.0, 30.0, 40.0] + [34.0] * (len(anchors) - 4)
    weather = lrs.parse_anchor_weather(
        [
            {
                "current": {
                    "time": "2026-07-09T11:00",
                    "temperature_2m": a,
                    "wind_speed_10m": 1.0,
                    "shortwave_radiation": 850.0,
                    "precipitation": 0.0,
                }
            }
            for a in air
        ],
        anchors,
    )
    rows = lrs.build_segments(weather)
    m300 = [r for r in rows if r.corridor_id == "M300"]
    temps = [r.air_temp_c for r in m300]
    assert min(temps) == pytest.approx(10.0) and max(temps) == pytest.approx(40.0)
    assert temps == sorted(temps)  # monotone along chainage: linear interpolation
    hot = [r for r in rows if r.air_temp_c >= 30.0]
    assert hot and all(r.stress_regime == "COMPRESSIVE_SUMMER" for r in hot)
    assert all(r.ideal_thermal_stress_mpa < -5.0 for r in hot)


@pytest.mark.parametrize("mode", ["disabled_setting", "connect_error"])
def test_live_rail_stress_offline_is_calm_200(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, mode: str
) -> None:
    lrs.live_rail_stress_service.clear()
    if mode == "disabled_setting":
        settings = InternalApiSettings(live_conditions_disable_network=True, _env_file=None)
    else:
        settings = InternalApiSettings(live_conditions_disable_network=False, _env_file=None)

        async def airplane(url: str, params: dict) -> None:
            raise httpx.ConnectError("airplane mode")

        monkeypatch.setattr(lrs.live_rail_stress_service, "fetcher", airplane)
    app.dependency_overrides[get_settings] = lambda: settings
    try:
        resp = client.get("/api/internal/live-rail-stress", headers=VIEWER)
    finally:
        app.dependency_overrides.pop(get_settings, None)
        lrs.live_rail_stress_service.clear()
    assert resp.status_code == 200
    body = LiveCorridorRailStressResponse.model_validate(resp.json())
    assert body.live_status == "OFFLINE"
    assert body.sampled_anchor_count == 0 and body.segments == []
    assert body.offline_note and "Offline" in body.offline_note


def test_live_rail_stress_rbac_and_corridor_validation(client: TestClient) -> None:
    assert client.get("/api/internal/live-rail-stress").status_code == 401
    bad = {"Authorization": "Bearer not-a-token"}
    assert client.get("/api/internal/live-rail-stress", headers=bad).status_code == 401
    resp = client.get(
        "/api/internal/live-rail-stress", headers=VIEWER, params={"corridor_id": "M999"}
    )
    assert resp.status_code == 422
