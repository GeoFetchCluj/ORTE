"""Day-0 Contract Validation, Scientific/GDPR Guardrails, CI Leak-Guard & Station Acceptance Tests.

Owner: P1 (P1_Vlad)
All Day-0 contract and guardrail tests MUST pass 100% green on every commit.
Station acceptance tests are marked xfail until P2, P3, and P5 complete Gates 1-3.
"""

from __future__ import annotations

import ast
import json
import subprocess
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import numpy as np
import pyarrow.parquet as pq
import pytest
import yaml
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError

from backend.internal_api.auth import issue_hs256_token
from backend.internal_api.main import app as internal_app
from backend.internal_api.settings import InternalApiSettings, get_settings
from backend.internal_api.telemetry_bridge import telemetry_store
from backend.public_api.gps_aggregator import InMemoryGpsAggregator
from backend.public_api.main import DEMO_REPLAY_STEPS
from backend.public_api.main import app as public_app
from backend.public_api.telemetry_bridge import TelemetryBridge
from backend.simulator.what_if import simulate_what_if_speed_cap
from contracts.schemas import (
    AggregatedTrainTelemetry,
    CorridorCatalogEntry,
    HazardObservation,
    InternalTrainDetail,
    JuryScoreboardMetrics,
    LiveConditionsResponse,
    LiveCorridorRailStressResponse,
    NationalTrainPosition,
    NationalTrainsResponse,
    PublicLiveRadarResponse,
    PublicLiveRadarTrain,
    PublicTrainSearchItem,
    PublicTrainSearchResponse,
    RailSegment,
    SegmentThermalObservation,
    Sentinel3BackdropMeta,
    ThermalSharpeningResponse,
    ThermalSharpeningSegmentRow,
    ThermalSharpeningSummary,
    TrainSchedule,
    TrainTripKey,
    WhatIfRequest,
    WhatIfSegmentRestriction,
)
from pipeline.eo_open import scale_landsat9_st_b10_to_celsius
from pipeline.rail_physics import estimate_rail_temp_and_stress

REPO_ROOT = Path(__file__).resolve().parent.parent
FIXTURES_DIR = REPO_ROOT / "contracts" / "fixtures"

RESTRICTED_AIM_SPACE_PATTERNS: tuple[str, ...] = (
    "kompsat",
    "k3a_",
    "pne04",
    "spot7",
    "aim-space",
    "parcul_grozavesti",
    ".tif",
    ".tiff",
    ".jp2",
    ".sip.zip",
)


# ==============================================================================
# 1. DAY-0 PASSING TESTS — FROZEN CONTRACTS & FIXTURES
# ==============================================================================


def test_fixtures_validate_against_frozen_pydantic_contracts() -> None:
    """Every JSON fixture in contracts/fixtures/ must validate cleanly against contracts/schemas."""
    segments_raw = json.loads((FIXTURES_DIR / "segments_demo.json").read_text(encoding="utf-8"))
    segments = [RailSegment.model_validate(item) for item in segments_raw]
    assert len(segments) == 3
    assert [s.segment_id for s in segments] == ["M300_SEG_001", "M300_SEG_002", "M300_SEG_003"]
    assert all(
        s.geometry_geojson is not None and len(s.geometry_geojson.coordinates) >= 2
        for s in segments
    )

    thermal_raw = json.loads((FIXTURES_DIR / "thermal_obs_demo.json").read_text(encoding="utf-8"))
    thermal_obs = [SegmentThermalObservation.model_validate(item) for item in thermal_raw]
    assert len(thermal_obs) == 3
    # Verify shared native pixel pair + cloud-occluded GRAY segment are present in fixtures
    assert thermal_obs[0].shared_pixel_group == thermal_obs[1].shared_pixel_group
    assert thermal_obs[2].valid_coverage_pct < 50.0
    assert thermal_obs[2].lst_median_c is None
    assert thermal_obs[2].lst_anomaly_c is None

    hazards_raw = json.loads((FIXTURES_DIR / "hazards_demo.json").read_text(encoding="utf-8"))
    hazards = [HazardObservation.model_validate(item) for item in hazards_raw]
    assert {h.hazard_type for h in hazards} == {
        "EGMS_GROUND_MOTION",
        "PRECIPITATION",
        "SEISMIC_EMSC",
    }

    schedule_raw = json.loads(
        (FIXTURES_DIR / "irn473_schedule_demo.json").read_text(encoding="utf-8")
    )
    schedule = TrainSchedule.model_validate(schedule_raw)
    assert schedule.trip_key.train_number == "IRN 473"
    assert schedule.trip_key.schedule_edition == "2025-2026_OGL_20251208"

    telemetry_raw = json.loads((FIXTURES_DIR / "telemetry_demo.json").read_text(encoding="utf-8"))
    telemetry = AggregatedTrainTelemetry.model_validate(telemetry_raw)
    assert telemetry.source_type == "DEMO_REPLAY"
    assert telemetry.provenance == "HYPOTHETICAL"

    backdrop_raw = json.loads((FIXTURES_DIR / "backdrop_s3_demo.json").read_text(encoding="utf-8"))
    backdrop = Sentinel3BackdropMeta.model_validate(backdrop_raw)
    assert backdrop.native_resolution_m == 1000
    assert backdrop.provenance == "OBSERVED"
    with pytest.raises(ValidationError):
        Sentinel3BackdropMeta.model_validate({**backdrop_raw, "native_resolution_m": 100})

    corridors_raw = json.loads((FIXTURES_DIR / "corridors_demo.json").read_text(encoding="utf-8"))
    corridors = [CorridorCatalogEntry.model_validate(item) for item in corridors_raw]
    assert [c.corridor_id for c in corridors] == ["M300", "M800", "M500"]

    sharp_raw = json.loads(
        (FIXTURES_DIR / "thermal_sharpening_demo.json").read_text(encoding="utf-8")
    )
    sharp = ThermalSharpeningResponse.model_validate(sharp_raw)
    assert sharp.summary.provenance == "MODELED"
    assert sharp.summary.aim_space_used is False
    # Guardrail 1 & 5: reject cloud fabrication and any AIM Space ML training claim
    with pytest.raises(ValidationError):
        ThermalSharpeningSegmentRow.model_validate(
            {**sharp_raw["segments"][1], "sharpened_100m_lst_c": 39.5}
        )
    with pytest.raises(ValidationError):
        ThermalSharpeningSummary.model_validate({**sharp_raw["summary"], "aim_space_used": True})

    live_raw = json.loads(
        (FIXTURES_DIR / "live_conditions_demo.json").read_text(encoding="utf-8")
    )
    live = LiveConditionsResponse.model_validate(live_raw)
    assert live.live_status == "LIVE"
    assert len(live.weather_stations) == 4
    assert all(w.meteo_provenance == "OBSERVED" for w in live.weather_stations)
    assert all(w.rail_model_provenance == "MODELED" for w in live.weather_stations)
    assert all(e.provenance == "OBSERVED" for e in live.seismic_events)
    # Offline mode must also validate cleanly with zero stations/events
    offline_live = LiveConditionsResponse.model_validate(
        {
            "fetched_at_utc": live_raw["fetched_at_utc"],
            "live_status": "OFFLINE",
            "weather_status": "OFFLINE",
            "seismic_status": "OFFLINE",
            "offline_note": "Airplane mode — live feeds paused",
        }
    )
    assert offline_live.live_status == "OFFLINE"

    stress_raw = json.loads(
        (FIXTURES_DIR / "live_rail_stress_demo.json").read_text(encoding="utf-8")
    )
    stress = LiveCorridorRailStressResponse.model_validate(stress_raw)
    assert stress.live_status == "LIVE"
    assert stress.provenance == "MODELED"
    assert len(stress.segments) == 1
    assert stress.segments[0].provenance == "MODELED"
    offline_stress = LiveCorridorRailStressResponse.model_validate(
        {
            "fetched_at_utc": stress_raw["fetched_at_utc"],
            "live_status": "OFFLINE",
            "corridor_id": "ALL",
            "sampled_anchor_count": 0,
            "offline_note": "Airplane mode — live rail stress paused",
        }
    )
    assert offline_stress.live_status == "OFFLINE"
    assert offline_stress.segments == []

    fixture_manifest = json.loads((FIXTURES_DIR / "manifest.json").read_text(encoding="utf-8"))
    assert fixture_manifest["status"] == "DEMO_FIXTURE_ONLY"
    assert fixture_manifest["aim_space_included"] is False

    processed_manifest = json.loads(
        (REPO_ROOT / "data" / "processed" / "manifest.json").read_text(encoding="utf-8")
    )
    assert processed_manifest["status"] in {
        "DEMO_FIXTURE_ONLY",
        "PARTIAL_REAL_ARTIFACTS",
        "COMPLETE_OFFLINE_BUNDLE",
    }
    assert processed_manifest["aim_space_included"] is False
    assert processed_manifest["offline_demo_ready"] is True


def test_processed_m300_parquet_artifacts_validate_against_contracts() -> None:
    """Gate 1 CI Guard: Real M300 segments & Landsat 9 thermal Parquet must satisfy all schemas."""
    segments_path = REPO_ROOT / "data" / "processed" / "segments_m300.parquet"
    thermal_path = REPO_ROOT / "data" / "processed" / "thermal_obs_m300.parquet"
    assert segments_path.exists() and thermal_path.exists()

    seg_df = pq.read_table(segments_path).to_pandas()
    assert len(seg_df) == 166
    for rec in seg_df.to_dict(orient="records"):
        cleaned = {k: (None if v != v else v) for k, v in rec.items()}
        RailSegment.model_validate(cleaned)

    therm_df = pq.read_table(thermal_path).to_pandas()
    assert len(therm_df) == 332
    assert set(therm_df["native_resolution_m"].unique()) == {100}
    assert set(therm_df["pass_type"].unique()) == {"DAY"}
    assert (therm_df["valid_coverage_pct"] < 50.0).any()
    assert (therm_df["valid_coverage_pct"] >= 50.0).any()
    for rec in therm_df.to_dict(orient="records"):
        cleaned = {k: (None if v != v else v) for k, v in rec.items()}
        SegmentThermalObservation.model_validate(cleaned)


def test_openapi_contracts_are_valid_yaml() -> None:
    """Both OpenAPI 3.1 contract specs must parse cleanly and expose expected isolation paths."""
    internal_spec = yaml.safe_load(
        (REPO_ROOT / "contracts" / "internal_api.yaml").read_text(encoding="utf-8")
    )
    public_spec = yaml.safe_load(
        (REPO_ROOT / "contracts" / "public_api.yaml").read_text(encoding="utf-8")
    )

    assert internal_spec["openapi"] == "3.1.0"
    assert "/api/internal/telemetry/aggregate" in internal_spec["paths"]
    assert "/api/internal/simulations/what-if" in internal_spec["paths"]
    assert "/api/internal/simulations/des" in internal_spec["paths"]
    assert "/api/internal/scoreboard" in internal_spec["paths"]

    assert public_spec["openapi"] == "3.1.0"
    assert "/api/public/trains/{train_number}/position" in public_spec["paths"]
    assert "/api/passenger/observations" in public_spec["paths"]
    assert "/api/passenger/demo-replay" in public_spec["paths"]


# ==============================================================================
# 2. DAY-0 PASSING TESTS — SCIENTIFIC & GDPR GUARDRAILS
# ==============================================================================


def test_thermal_observation_rejects_low_coverage_with_non_null_lst() -> None:
    """Guardrail 1: valid_coverage_pct < 50.0 MUST reject any non-null LST or anomaly."""
    base = json.loads((FIXTURES_DIR / "thermal_obs_demo.json").read_text(encoding="utf-8"))[0]
    invalid_payload = {**base, "valid_coverage_pct": 40.0, "lst_median_c": 42.1}

    with pytest.raises(ValidationError, match="valid_coverage_pct < 50.0"):
        SegmentThermalObservation.model_validate(invalid_payload)


def test_thermal_observation_rejects_landsat9_fake_30m_resolution() -> None:
    """Guardrail 1: LANDSAT9_TIRS2 native thermal resolution MUST be 100 m (never 30 m)."""
    base = json.loads((FIXTURES_DIR / "thermal_obs_demo.json").read_text(encoding="utf-8"))[0]
    invalid_payload = {**base, "source_sensor": "LANDSAT9_TIRS2", "native_resolution_m": 30}

    with pytest.raises(ValidationError, match="100 m"):
        SegmentThermalObservation.model_validate(invalid_payload)


@pytest.mark.parametrize(
    ("pii_key", "pii_value"),
    [
        ("user_id", "usr-123"),
        ("raw_lat", 44.8425),
        ("raw_lon", 26.0165),
        ("device_id", "ios-device-xyz"),
        ("session_id", "sess-abc"),
    ],
)
def test_aggregated_telemetry_rejects_raw_pii_fields(pii_key: str, pii_value: object) -> None:
    """Guardrail 6: AggregatedTrainTelemetry (extra='forbid') MUST reject any PII fields."""
    base = json.loads((FIXTURES_DIR / "telemetry_demo.json").read_text(encoding="utf-8"))
    payload_with_pii = {**base, pii_key: pii_value}

    with pytest.raises(ValidationError):
        AggregatedTrainTelemetry.model_validate(payload_with_pii)


# ==============================================================================
# 3. DAY-0 PASSING TESTS — TWO-ZONE ISOLATION & FASTAPI HEALTH
# ==============================================================================


def test_both_fastapi_apps_health_endpoints_work() -> None:
    """Both Zone 1 (internal_api) and Zone 2 (public_api) must answer /health cleanly."""
    with TestClient(internal_app) as internal_client:
        resp_internal = internal_client.get("/health")
        assert resp_internal.status_code == 200
        assert resp_internal.json()["service"] == "internal_api"
        assert resp_internal.json()["isolated_from_public_db"] is True

    with TestClient(public_app) as public_client:
        resp_public = public_client.get("/health")
        assert resp_public.status_code == 200
        assert resp_public.json()["service"] == "public_api"
        assert resp_public.json()["isolated_from_internal_db"] is True


def test_public_api_never_imports_internal_api() -> None:
    """Guardrail 6: Static AST audit confirming backend/public_api has ZERO internal_api imports."""
    public_api_dir = REPO_ROOT / "backend" / "public_api"
    for py_file in public_api_dir.rglob("*.py"):
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    assert "internal_api" not in alias.name, (
                        f"Zone isolation violation in {py_file}: imports {alias.name}"
                    )
            elif isinstance(node, ast.ImportFrom):
                module_name = node.module or ""
                assert "internal_api" not in module_name, (
                    f"Zone isolation violation in {py_file}: imports from {module_name}"
                )


# ==============================================================================
# 4. DAY-0 PASSING TEST — CI AIM SPACE EDUCATIONAL FIREWALL LEAK-GUARD
# ==============================================================================


def test_ci_aim_space_educational_firewall_leak_guard() -> None:
    """Guardrail 5: Fail immediately if any restricted AIM Space file is tracked in Git."""
    git_dir = REPO_ROOT / ".git"
    if not git_dir.exists():
        pytest.skip("Not inside an initialized git repository")

    proc = subprocess.run(
        ["git", "ls-files"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    tracked_files = [line.strip() for line in proc.stdout.splitlines() if line.strip()]

    violations: list[str] = []
    for rel_path in tracked_files:
        norm = rel_path.lower()
        if norm.startswith("data/aim_space_private/") and norm != "data/aim_space_private/.gitkeep":
            violations.append(f"Tracked inside data/aim_space_private/: {rel_path}")
            continue
        for pattern in RESTRICTED_AIM_SPACE_PATTERNS:
            if pattern in norm:
                violations.append(
                    f"Matched restricted AIM Space/EO pattern '{pattern}': {rel_path}"
                )

    assert not violations, "AIM Space Educational Firewall VIOLATION:\n" + "\n".join(violations)


# ==============================================================================
# 5. PENDING STATION ACCEPTANCE TESTS (GATES 1-3)
# ==============================================================================


def test_p2_landsat_scale_and_cloud_mask() -> None:
    """P2 Gate 1/3 (PROMOTED): Verify L9 ST_B10 DN->°C scaling, DN==0->NaN, QA_PIXEL masking."""
    # Clear pixel DN=48000 -> 48000 * 0.00341802 + 149.0 - 273.15 = 39.91496 °C
    # Fill pixel DN=0 -> NaN
    # Cloud pixel QA_PIXEL bit 3 set (1 << 3 = 8) -> NaN
    # Cloud shadow pixel QA_PIXEL bit 4 set (1 << 4 = 16) -> NaN
    dn = np.array([[48000, 0], [48000, 48000]], dtype=np.uint16)
    qa = np.array([[0, 0], [1 << 3, 1 << 4]], dtype=np.uint16)

    celsius = scale_landsat9_st_b10_to_celsius(dn, qa)
    assert np.isclose(celsius[0, 0], 39.91496, atol=1e-3)
    assert np.isnan(celsius[0, 1])
    assert np.isnan(celsius[1, 0])
    assert np.isnan(celsius[1, 1])


def test_p3_what_if_10km_100_to_60_adds_4_minutes() -> None:
    """P3 Gate 3 (PROMOTED): 10 km capped 100 -> 60 km/h (6.0 -> 10.0 min) adds +4.0 min."""
    req = WhatIfRequest(
        train_number="IRN 473",
        restrictions=[
            WhatIfSegmentRestriction(
                segment_id="M300_SEG_001",
                length_km=10.0,
                baseline_speed_kmh=100.0,
                capped_speed_kmh=60.0,
            )
        ],
    )
    result = simulate_what_if_speed_cap(req)
    assert result.provenance == "HYPOTHETICAL"
    assert pytest.approx(result.baseline_travel_min, abs=1e-4) == 6.0
    assert pytest.approx(result.scenario_travel_min, abs=1e-4) == 10.0
    assert pytest.approx(result.added_delay_min, abs=1e-4) == 4.0


def test_p3_internal_rbac_blocks_unauthenticated_and_wrong_role() -> None:
    """P3 Gate 2 (PROMOTED): Internal API returns 401 without JWT and 403 for viewer on What-If."""
    with TestClient(internal_app) as client:
        unauth = client.get("/api/internal/rail-segments")
        assert unauth.status_code == 401

        viewer_post = client.post(
            "/api/internal/simulations/what-if",
            headers={"Authorization": "Bearer viewer-demo-token"},
            json={
                "train_number": "IRN 473",
                "restrictions": [
                    {
                        "segment_id": "M300_SEG_001",
                        "length_km": 10.0,
                        "baseline_speed_kmh": 100.0,
                        "capped_speed_kmh": 60.0,
                    }
                ],
            },
        )
        assert viewer_post.status_code == 403


def test_p3_internal_rbac_jwt_security_and_demo_mode_gate() -> None:
    """P3 Gate 2 Security Regression: HS256 JWT verification, role gates & demo-mode switch."""
    payload = {
        "train_number": "IRN 473",
        "restrictions": [
            {
                "segment_id": "M300_SEG_001",
                "length_km": 10.0,
                "baseline_speed_kmh": 100.0,
                "capped_speed_kmh": 60.0,
            }
        ],
    }

    with TestClient(internal_app) as client:
        segs = client.get(
            "/api/internal/rail-segments",
            headers={"Authorization": "Bearer viewer-demo-token"},
        )
        assert segs.status_code == 200
        assert len(segs.json()) == 166

        ok_what_if = client.post(
            "/api/internal/simulations/what-if",
            headers={"Authorization": "Bearer analyst-demo-token"},
            json=payload,
        )
        assert ok_what_if.status_code == 200
        assert ok_what_if.json()["added_delay_min"] == pytest.approx(4.0, abs=1e-4)

    # Verify non-demo mode rejects demo tokens, expired/wrong-secret JWTs, and accepts valid HS256
    secret = "test-p1-ci-secret"
    internal_app.dependency_overrides[get_settings] = lambda: InternalApiSettings(
        internal_jwt_secret=secret,
        offline_demo_mode=False,
    )
    try:
        with TestClient(internal_app) as client:
            demo_denied = client.get(
                "/api/internal/rail-segments",
                headers={"Authorization": "Bearer viewer-demo-token"},
            )
            assert demo_denied.status_code == 401

            wrong_secret_tok = issue_hs256_token(subject="u1", role="analyst", secret="other")
            assert (
                client.post(
                    "/api/internal/simulations/what-if",
                    headers={"Authorization": f"Bearer {wrong_secret_tok}"},
                    json=payload,
                ).status_code
                == 401
            )

            expired_tok = issue_hs256_token(
                subject="u1", role="analyst", secret=secret, ttl_sec=10, now=1_000_000.0
            )
            assert (
                client.post(
                    "/api/internal/simulations/what-if",
                    headers={"Authorization": f"Bearer {expired_tok}"},
                    json=payload,
                ).status_code
                == 401
            )

            valid_tok = issue_hs256_token(subject="p3-ci", role="analyst", secret=secret)
            valid_resp = client.post(
                "/api/internal/simulations/what-if",
                headers={"Authorization": f"Bearer {valid_tok}"},
                json=payload,
            )
            assert valid_resp.status_code == 200
            assert valid_resp.json()["provenance"] == "HYPOTHETICAL"
    finally:
        internal_app.dependency_overrides.pop(get_settings, None)


def test_p3_internal_trains_irn473_schedule_endpoint() -> None:
    """P3 Gate 1 Regression: Real OGL-ROU-1.0 IRN 473 Parquet served on /api/internal/trains."""
    schedule_parquet = REPO_ROOT / "data" / "processed" / "irn473_schedule.parquet"
    assert schedule_parquet.exists()
    assert len(pq.read_table(schedule_parquet)) == 74

    with TestClient(internal_app) as client:
        assert client.get("/api/internal/trains/IRN%20473").status_code == 401

        resp = client.get(
            "/api/internal/trains/IRN%20473",
            params={"service_date": "2026-12-11"},
            headers={"Authorization": "Bearer viewer-demo-token"},
        )
        assert resp.status_code == 200
        detail = InternalTrainDetail.model_validate(resp.json())
        schedule = detail.schedule
        assert detail.latest_telemetry is None
        assert schedule.source_license == "OGL-ROU-1.0"
        assert schedule.provenance == "OBSERVED"
        linked_segments = {s.segment_id for s in schedule.stops if s.segment_id is not None}
        assert {"M300_SEG_001", "M300_SEG_017", "M300_SEG_116", "M300_SEG_151"}.issubset(
            linked_segments
        )

        # Date outside 2025-12-14 .. 2026-12-12 validity window must return 404
        out_of_window = client.get(
            "/api/internal/trains/IRN%20473",
            params={"service_date": "2027-01-05"},
            headers={"Authorization": "Bearer viewer-demo-token"},
        )
        assert out_of_window.status_code == 404


def test_p2_rail_physics_and_s3_backdrop_guardrails() -> None:
    """P2 Gate 2 Regression: UIC 60 railtemp physics invariants & 1 km S3 SLSTR backdrop."""
    hot = estimate_rail_temp_and_stress(35.0, 850.0, 1.5, t_neutral_c=25.0)
    assert hot.provenance == "MODELED"
    assert hot.t_rail_est_sun_c > hot.t_rail_est_shade_c > 35.0
    assert hot.ideal_thermal_stress_mpa < 0.0  # compressive stress above T_n

    cold = estimate_rail_temp_and_stress(5.0, 100.0, 3.0, t_neutral_c=25.0)
    assert cold.ideal_thermal_stress_mpa > 0.0  # tensile stress below T_n

    with pytest.raises(ValueError):
        estimate_rail_temp_and_stress(30.0, -10.0, 1.0)

    s3_path = REPO_ROOT / "data" / "processed" / "s3_romania_backdrop.parquet"
    assert s3_path.exists()
    s3_df = pq.read_table(
        s3_path,
        columns=[
            "source_sensor",
            "native_resolution_m",
            "pass_type",
            "provenance",
            "lst_c",
            "is_cloud_masked",
        ],
    ).to_pandas()
    assert len(s3_df) == 233_566
    assert set(s3_df["source_sensor"].unique()) == {"SENTINEL3_SLSTR"}
    assert set(s3_df["native_resolution_m"].unique()) == {1000}
    assert set(s3_df["pass_type"].unique()) == {"DAY"}
    assert set(s3_df["provenance"].unique()) == {"OBSERVED"}
    assert s3_df[s3_df["is_cloud_masked"]]["lst_c"].isna().all()


def test_p3_internal_heatmap_geometry_and_stop_types() -> None:
    """P3 Gate 1/2 Regression: /heatmap, WGS84 geometry_geojson & stop_type/day offsets."""
    with TestClient(internal_app) as client:
        assert client.get("/api/internal/heatmap").status_code == 401

        hdr = {"Authorization": "Bearer viewer-demo-token"}
        heatmap = client.get("/api/internal/heatmap", headers=hdr)
        assert heatmap.status_code == 200
        rows = heatmap.json()
        assert len(rows) == 332
        assert {r["pass_type"] for r in rows} == {"DAY"}

        cloudy = client.get(
            "/api/internal/heatmap",
            params={"scene_id": "LC09_L2SP_183029_20240725_02_T1"},
            headers=hdr,
        )
        assert cloudy.status_code == 200
        cloudy_rows = cloudy.json()
        assert len(cloudy_rows) == 166
        assert any(
            r["valid_coverage_pct"] < 50.0 and r["lst_median_c"] is None for r in cloudy_rows
        )

        segs = client.get("/api/internal/rail-segments", headers=hdr).json()
        assert len(segs) == 166
        assert all(
            s["geometry_geojson"] is not None and len(s["geometry_geojson"]["coordinates"]) >= 2
            for s in segs
        )

        train = client.get(
            "/api/internal/trains/IRN%20473",
            params={"service_date": "2026-12-11"},
            headers=hdr,
        ).json()
        stops_by_seg = {s["segment_id"]: s for s in train["schedule"]["stops"] if s["segment_id"]}
        assert stops_by_seg["M300_SEG_116"]["stop_type"] == "PASS"
        assert stops_by_seg["M300_SEG_001"]["arrival_day_offset"] == 1


def test_p5_gps_expires_after_120s_and_rejects_discordant_pair() -> None:
    """P5 Gate 3 (PROMOTED): GPS pings >120 s expire to NONE; discordant 2-user -> DISCORDANT."""
    trip_key = TrainTripKey(
        operator="CFR Călători",
        train_number="IRN 473",
        service_date=datetime(2026, 12, 12, tzinfo=UTC).date(),
        direction="DOWN",
        schedule_edition="2025-2026_OGL_20251208",
    )
    t0 = datetime(2026, 12, 12, 9, 0, 0, tzinfo=UTC)
    agg = InMemoryGpsAggregator(window_sec=60, expiry_sec=120)

    # Two discordant contributors on different segments -> DISCORDANT
    agg.ingest_ping(
        ephemeral_token="ephem-a",
        trip_key=trip_key,
        segment_id="M300_SEG_001",
        progress_m=100.0,
        observed_at_utc=t0,
    )
    agg.ingest_ping(
        ephemeral_token="ephem-b",
        trip_key=trip_key,
        segment_id="M300_SEG_003",
        progress_m=900.0,
        observed_at_utc=t0 + timedelta(seconds=5),
    )
    discordant = agg.aggregate(trip_key=trip_key, now_utc=t0 + timedelta(seconds=20))
    assert discordant.confidence_class == "DISCORDANT"

    # After 125 seconds (>120 s staleness expiry), GPS observations must expire cleanly
    expired = agg.aggregate(trip_key=trip_key, now_utc=t0 + timedelta(seconds=125))
    assert expired.confidence_class == "NONE"
    assert expired.source_type in {"SCHEDULE", "INFOFER_OPERATOR_GPS", "INFOFER_IRIS_APPROX"}


def test_p5_public_api_schedule_first_and_gps_concordance() -> None:
    """P5 Gate 2/3 Regression: Zone 2 schedule-first routes (0 GPS) + >=3 concordant median."""
    with TestClient(public_app) as client:
        trains = client.get("/api/public/trains")
        assert trains.status_code == 200
        assert any(t["train_number"] == "IRN 473" for t in trains.json())

        sched_resp = client.get("/api/public/trains/IRN%20473")
        assert sched_resp.status_code == 200
        sched = TrainSchedule.model_validate(sched_resp.json())
        assert sched.source_license == "OGL-ROU-1.0"
        assert sched.provenance == "OBSERVED"

        pos_resp = client.get("/api/public/trains/IRN%20473/position")
        assert pos_resp.status_code == 200
        pos = AggregatedTrainTelemetry.model_validate(pos_resp.json())
        assert pos.source_type == "SCHEDULE"
        assert pos.confidence_class == "NONE"
        assert pos.provenance == "OBSERVED"

    t0 = datetime(2026, 12, 12, 8, 10, 0, tzinfo=UTC)
    agg = InMemoryGpsAggregator(window_sec=60, expiry_sec=120)
    agg.ingest_ping(
        ephemeral_token="tok-1",
        trip_key=sched.trip_key,
        segment_id="M300_SEG_116",
        progress_m=200.0,
        observed_at_utc=t0,
    )
    single = agg.aggregate(trip_key=sched.trip_key, now_utc=t0 + timedelta(seconds=5))
    assert single.confidence_class == "LOW_SINGLE"

    agg.ingest_ping(
        ephemeral_token="tok-2",
        trip_key=sched.trip_key,
        segment_id="M300_SEG_116",
        progress_m=450.0,
        observed_at_utc=t0 + timedelta(seconds=10),
    )
    agg.ingest_ping(
        ephemeral_token="tok-3",
        trip_key=sched.trip_key,
        segment_id="M300_SEG_116",
        progress_m=600.0,
        observed_at_utc=t0 + timedelta(seconds=15),
    )
    concordant = agg.aggregate(trip_key=sched.trip_key, now_utc=t0 + timedelta(seconds=25))
    assert concordant.confidence_class == "HIGH_CONCORDANT"
    assert concordant.source_type == "GPS_AGGREGATED"
    assert concordant.segment_id == "M300_SEG_116"
    assert concordant.progress_m == pytest.approx(450.0)


def test_p5_passenger_post_consent_observations_and_demo_replay() -> None:
    """P5 Gate 3 Regression: GDPR consent session, sanitized errors, withdrawal & Demo Replay."""
    with TestClient(public_app) as client:
        denied = client.post(
            "/api/passenger/location-session",
            json={"action": "start", "train_number": "IRN 473", "consent_granted": False},
        )
        assert denied.status_code == 403

        sched = client.get("/api/public/trains/IRN%20473").json()
        trip_key = sched["trip_key"]

        # Start 3 consented ephemeral sessions and verify HIGH_CONCORDANT + sanitized PII rejection
        tokens: list[str] = []
        for _ in range(3):
            s = client.post(
                "/api/passenger/location-session",
                json={"action": "start", "train_number": "IRN 473", "consent_granted": True},
            )
            assert s.status_code == 200
            tokens.append(s.json()["ephemeral_token"])

        now_iso = datetime.now(UTC).isoformat()
        pii_rejected = client.post(
            "/api/passenger/observations",
            json={
                "ephemeral_token": tokens[0],
                "trip_key": trip_key,
                "segment_id": "M300_SEG_116",
                "progress_m": 250.0,
                "observed_at_utc": now_iso,
                "raw_lat": 44.8425,
            },
        )
        assert pii_rejected.status_code == 422
        assert "44.8425" not in pii_rejected.text
        assert tokens[0] not in pii_rejected.text

        for tok, prog in zip(tokens, (200.0, 450.0, 700.0), strict=True):
            obs = client.post(
                "/api/passenger/observations",
                json={
                    "ephemeral_token": tok,
                    "trip_key": trip_key,
                    "segment_id": "M300_SEG_116",
                    "progress_m": prog,
                    "observed_at_utc": now_iso,
                },
            )
            assert obs.status_code == 202

        live_pos = client.get("/api/public/trains/IRN%20473/position").json()
        assert live_pos["source_type"] == "GPS_AGGREGATED"
        assert live_pos["confidence_class"] == "HIGH_CONCORDANT"
        assert live_pos["progress_m"] == pytest.approx(450.0)

        # Withdrawing consent removes that contributor's ping & reverts below 3 concordant users
        for tok in tokens:
            stop = client.post(
                "/api/passenger/location-session",
                json={
                    "action": "stop",
                    "train_number": "IRN 473",
                    "ephemeral_token": tok,
                    "consent_granted": False,
                },
            )
            assert stop.status_code == 200

        reverted = client.get("/api/public/trains/IRN%20473/position").json()
        assert reverted["source_type"] == "SCHEDULE"
        assert reverted["confidence_class"] == "NONE"

        replay = client.post(
            "/api/passenger/demo-replay",
            json={"train_number": "IRN 473", "step_index": 0},
        )
        assert replay.status_code == 200
        replay_dto = AggregatedTrainTelemetry.model_validate(replay.json())
        assert replay_dto.source_type == "DEMO_REPLAY"
        assert replay_dto.provenance == "HYPOTHETICAL"


def test_p3_bridge_rejects_bad_token_and_pii() -> None:
    """P3 Gate 3 Regression: Zone 1 bridge fails closed, sanitizes PII 422, wires /trains."""
    bridge_secret = "p1-ci-bridge-token"
    internal_app.dependency_overrides[get_settings] = lambda: InternalApiSettings(
        bridge_service_token=bridge_secret,
        offline_demo_mode=True,
    )
    now = datetime.now(UTC)
    valid_telemetry = {
        "trip_key": {
            "operator": "CFR Călători",
            "train_number": "IRN 473",
            "service_date": "2026-12-11",
            "direction": "DOWN",
            "schedule_edition": "2025-2026",
        },
        "segment_id": "M300_SEG_116",
        "progress_m": 420.0,
        "window_start_utc": (now - timedelta(seconds=60)).isoformat(),
        "window_end_utc": now.isoformat(),
        "observation_age_sec": 5,
        "source_type": "GPS_AGGREGATED",
        "confidence_class": "HIGH_CONCORDANT",
        "provenance": "OBSERVED",
    }
    try:
        with TestClient(internal_app) as client:
            assert (
                client.post("/api/internal/telemetry/aggregate", json=valid_telemetry).status_code
                == 401
            )
            assert (
                client.post(
                    "/api/internal/telemetry/aggregate",
                    headers={"X-Bridge-Service-Token": "wrong-token"},
                    json=valid_telemetry,
                ).status_code
                == 401
            )

            pii_resp = client.post(
                "/api/internal/telemetry/aggregate",
                headers={"X-Bridge-Service-Token": bridge_secret},
                json={**valid_telemetry, "raw_lat": 44.8425},
            )
            assert pii_resp.status_code == 422
            assert "44.8425" not in pii_resp.text

            low_single = client.post(
                "/api/internal/telemetry/aggregate",
                headers={"X-Bridge-Service-Token": bridge_secret},
                json={**valid_telemetry, "confidence_class": "LOW_SINGLE"},
            )
            assert low_single.status_code == 202
            assert low_single.json()["status"] == "suppressed_low_single"

            ok = client.post(
                "/api/internal/telemetry/aggregate",
                headers={"X-Bridge-Service-Token": bridge_secret},
                json=valid_telemetry,
            )
            assert ok.status_code == 202
            assert ok.json()["status"] == "accepted"

            train_detail = client.get(
                "/api/internal/trains/IRN%20473",
                params={"service_date": "2026-12-11"},
                headers={"Authorization": "Bearer viewer-demo-token"},
            )
            assert train_detail.status_code == 200
            parsed = InternalTrainDetail.model_validate(train_detail.json())
            assert parsed.latest_telemetry is not None
            assert parsed.latest_telemetry.segment_id == "M300_SEG_116"
    finally:
        internal_app.dependency_overrides.pop(get_settings, None)


def test_p3_des_default_and_secondary_delay() -> None:
    """P3 Gate 3 Regression: Single-track DES RBAC, topology label & secondary cascade delay."""
    with TestClient(internal_app) as client:
        assert client.post("/api/internal/simulations/des", json={}).status_code == 401
        assert (
            client.post(
                "/api/internal/simulations/des",
                headers={"Authorization": "Bearer viewer-demo-token"},
                json={},
            ).status_code
            == 403
        )

        hdr = {"Authorization": "Bearer analyst-demo-token"}
        default_resp = client.post("/api/internal/simulations/des", headers=hdr, json={})
        assert default_resp.status_code == 200
        d = default_resp.json()
        assert d["topology_label"] == "SCHEMATIC_SINGLE_TRACK_3STATIONS"
        assert d["provenance"] == "HYPOTHETICAL"
        assert d["secondary_delay_min"] == pytest.approx(0.0, abs=1e-4)

        cascade_resp = client.post(
            "/api/internal/simulations/des",
            headers=hdr,
            json={"train_a_initial_delay_min": 10.0},
        )
        assert cascade_resp.status_code == 200
        c = cascade_resp.json()
        assert c["conflicts_detected"] >= 1
        assert c["secondary_delay_min"] == pytest.approx(10.0, abs=1e-4)


def test_p3_risk_never_averages_hazards() -> None:
    """P3 Gate 3 Regression: /ground-motion & /segments/{id}/risk keep hazard units separate."""
    with TestClient(internal_app) as client:
        assert client.get("/api/internal/ground-motion").status_code == 401
        hdr = {"Authorization": "Bearer viewer-demo-token"}

        gm = client.get("/api/internal/ground-motion", headers=hdr)
        assert gm.status_code == 200
        assert all(item["hazard_type"] == "EGMS_GROUND_MOTION" for item in gm.json())

        risk = client.get("/api/internal/segments/M300_SEG_001/risk", headers=hdr)
        assert risk.status_code == 200
        body = risk.json()
        assert "risk_score" not in body
        assert "combined_score" not in body
        assert isinstance(body["at_least_2_signals_active"], bool)
        assert isinstance(body["missing_observation_types"], list)
        assert len(body["signals"]) >= 1


def test_p2_hazards_parquet_contract_and_p3_risk_integration() -> None:
    """P2+P3 Gate 3 Regression: 830-row hazards_m300.parquet validates & wires live into /risk."""
    hazards_path = REPO_ROOT / "data" / "processed" / "hazards_m300.parquet"
    assert hazards_path.exists(), "data/processed/hazards_m300.parquet missing"
    rows = pq.read_table(hazards_path).to_pylist()
    assert len(rows) == 830  # 166 M300 segments x 5 independent hazard layers

    units_by_type: dict[str, set[str]] = {}
    for row in rows:
        obs = HazardObservation.model_validate(row)
        units_by_type.setdefault(obs.hazard_type, set()).add(obs.unit)
        if obs.hazard_type == "EGMS_GROUND_MOTION":
            assert obs.confidence == "INSUFFICIENT"
            assert obs.unit == "mm/yr"

    assert units_by_type == {
        "EGMS_GROUND_MOTION": {"mm/yr"},
        "PRECIPITATION": {"mm"},
        "FROST_SNOW": {"°C"},
        "VEGETATION_NDVI": {"NDVI"},
        "SEISMIC_EMSC": {"M_L"},
    }

    with TestClient(internal_app) as client:
        hdr = {"Authorization": "Bearer viewer-demo-token"}
        gm = client.get("/api/internal/ground-motion", headers=hdr)
        assert gm.status_code == 200
        assert gm.headers.get("X-ORTE-Hazard-Source") == "PROCESSED_PARQUET"
        assert len(gm.json()) == 166

        resp = client.get("/api/internal/segments/M300_SEG_017/risk", headers=hdr)
        assert resp.status_code == 200
        body = resp.json()
        assert body["hazard_data_source"] == "PROCESSED_PARQUET"
        assert all(sig["status"] != "UNCLASSIFIED" for sig in body["signals"])
        assert "EGMS_GROUND_MOTION" in body["missing_observation_types"]


def test_p3_scoreboard_contract_pending_flags_and_replay_parity() -> None:
    """P3 Week 3 Regression: /scoreboard RBAC, schema, manifest hashes & P5 replay parity."""
    with TestClient(internal_app) as client:
        assert client.get("/api/internal/scoreboard").status_code == 401
        resp = client.get(
            "/api/internal/scoreboard",
            headers={"Authorization": "Bearer viewer-demo-token"},
        )
        assert resp.status_code == 200
        body = resp.json()
        parsed = JuryScoreboardMetrics.model_validate(body)
        assert parsed.corridor_km_processed == pytest.approx(166.374, abs=0.05)
        assert parsed.aim_space_committed_files == 0
        assert parsed.offline_reproducible is True
        assert parsed.shared_pixel_segments_count == 139

        for pending_key in body["pending_inputs"]:
            assert body["kpi_status"][pending_key] == "PENDING_INPUT"

    inputs_path = REPO_ROOT / "backend" / "internal_api" / "scoreboard_inputs.json"
    reported = json.loads(inputs_path.read_text(encoding="utf-8"))
    p3_replay_ids = set(reported["gps_synthetic_replay_segment_ids"]["value"])
    p5_replay_ids = {step[0] for step in DEMO_REPLAY_STEPS}
    assert p3_replay_ids == p5_replay_ids, (
        "P3 scoreboard_inputs.json replay segment IDs drifted from P5 DEMO_REPLAY_STEPS"
    )


async def test_gate3_end_to_end_zone2_to_zone1_bridge_and_gdpr_isolation() -> None:
    """P1 Gate 3 Verification: Live Zone 2 (:8002) -> Zone 1 (:8001) one-way bridge & GDPR."""
    bridge_secret = "gate3-e2e-bridge-token-verification"
    telemetry_store.clear()
    internal_app.dependency_overrides[get_settings] = lambda: InternalApiSettings(
        bridge_service_token=bridge_secret,
        offline_demo_mode=True,
    )
    prev_bridge = getattr(public_app.state, "telemetry_bridge", None)
    tokens: list[str] = []

    try:
        async with (
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=internal_app),
                base_url="http://zone1.test",
            ) as zone1_client,
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=public_app),
                base_url="http://zone2.test",
            ) as zone2_client,
        ):
            public_app.state.telemetry_bridge = TelemetryBridge(
                zone1_client,
                httpx.URL("http://zone1.test/api/internal/telemetry/aggregate"),
                SecretStr(bridge_secret),
                demo_enabled=False,
            )

            sched_resp = await zone2_client.get("/api/public/trains/IRN%20473")
            assert sched_resp.status_code == 200
            trip_key = sched_resp.json()["trip_key"]

            # 1 contributor -> LOW_SINGLE stays local to Zone 2 and is suppressed from Zone 1
            s1 = await zone2_client.post(
                "/api/passenger/location-session",
                json={"train_number": "IRN 473", "action": "start", "consent_granted": True},
            )
            assert s1.status_code == 200
            tokens.append(s1.json()["ephemeral_token"])
            now = datetime.now(UTC)
            obs1 = await zone2_client.post(
                "/api/passenger/observations",
                json={
                    "ephemeral_token": tokens[0],
                    "trip_key": trip_key,
                    "segment_id": "M300_SEG_116",
                    "progress_m": 200.0,
                    "observed_at_utc": now.isoformat(),
                },
            )
            assert obs1.status_code == 202
            z2_single = (await zone2_client.get("/api/public/trains/IRN%20473/position")).json()
            assert z2_single["source_type"] == "SCHEDULE"
            assert z2_single["confidence_class"] == "NONE"

            z1_hdr = {"Authorization": "Bearer viewer-demo-token"}
            before = await zone1_client.get(
                "/api/internal/trains/IRN%20473",
                params={"service_date": "2026-12-11"},
                headers=z1_hdr,
            )
            assert before.status_code == 200
            assert InternalTrainDetail.model_validate(before.json()).latest_telemetry is None

            # 2 more concordant contributors -> HIGH_CONCORDANT pushed across one-way bridge
            for progress_m in (450.0, 700.0):
                sess = await zone2_client.post(
                    "/api/passenger/location-session",
                    json={"train_number": "IRN 473", "action": "start", "consent_granted": True},
                )
                assert sess.status_code == 200
                tok = sess.json()["ephemeral_token"]
                tokens.append(tok)
                obs = await zone2_client.post(
                    "/api/passenger/observations",
                    json={
                        "ephemeral_token": tok,
                        "trip_key": trip_key,
                        "segment_id": "M300_SEG_116",
                        "progress_m": progress_m,
                        "observed_at_utc": datetime.now(UTC).isoformat(),
                    },
                )
                assert obs.status_code == 202

            after = await zone1_client.get(
                "/api/internal/trains/IRN%20473",
                params={"service_date": "2026-12-11"},
                headers=z1_hdr,
            )
            assert after.status_code == 200
            detail = InternalTrainDetail.model_validate(after.json())
            assert detail.latest_telemetry is not None
            assert detail.latest_telemetry.segment_id == "M300_SEG_116"
            assert detail.latest_telemetry.confidence_class == "HIGH_CONCORDANT"
            assert detail.latest_telemetry.source_type == "GPS_AGGREGATED"
            assert detail.latest_telemetry.provenance == "OBSERVED"
            assert detail.latest_telemetry.progress_m == pytest.approx(450.0, abs=1.0)

            # Immediate GDPR withdrawal clears every volunteer session from Zone 2 RAM
            for tok in tokens:
                stop = await zone2_client.post(
                    "/api/passenger/location-session",
                    json={
                        "train_number": "IRN 473",
                        "action": "stop",
                        "ephemeral_token": tok,
                        "consent_granted": False,
                    },
                )
                assert stop.status_code == 200
    finally:
        public_app.state.telemetry_bridge = prev_bridge
        telemetry_store.clear()
        internal_app.dependency_overrides.pop(get_settings, None)


def test_p3_d46_multiscale_corridors_backdrop_and_anchor_trains() -> None:
    """P3 D-46 Regression: /corridors, /backdrop/s3, ?corridor_id=ALL & M800/M500 anchor trains."""
    with TestClient(internal_app) as client:
        for path in (
            "/api/internal/corridors",
            "/api/internal/backdrop/s3",
            "/api/internal/backdrop/s3.png",
            "/api/internal/national-network",
        ):
            assert client.get(path).status_code == 401

        hdr = {"Authorization": "Bearer viewer-demo-token"}
        corridors_resp = client.get("/api/internal/corridors", headers=hdr)
        assert corridors_resp.status_code == 200
        corridors = [CorridorCatalogEntry.model_validate(c) for c in corridors_resp.json()]
        assert any(c.corridor_id == "M300" and c.segment_count == 166 for c in corridors)

        backdrop_resp = client.get("/api/internal/backdrop/s3", headers=hdr)
        assert backdrop_resp.status_code == 200
        assert backdrop_resp.headers.get("X-ORTE-Data-Source") == "P2_RENDER_META"
        assert backdrop_resp.headers.get("X-ORTE-Backdrop-PNG") == "AVAILABLE"
        backdrop = Sentinel3BackdropMeta.model_validate(backdrop_resp.json())
        assert backdrop.native_resolution_m == 1000
        assert backdrop.valid_cells == 223337

        png_resp = client.get("/api/internal/backdrop/s3.png", headers=hdr)
        assert png_resp.status_code == 200
        assert png_resp.headers.get("content-type") == "image/png"
        assert png_resp.content[:8] == b"\x89PNG\r\n\x1a\n"

        net_resp = client.get("/api/internal/national-network", headers=hdr)
        assert net_resp.status_code == 200
        net_gj = net_resp.json()
        assert net_gj["type"] == "FeatureCollection"
        assert len(net_gj["features"]) == 3318
        assert net_gj["s3_native_resolution_m"] == 1000
        assert net_gj["valid_segments"] == 3303
        assert net_gj["cloud_masked_segments"] == 15
        for feat in net_gj["features"]:
            p = feat["properties"]
            assert p["native_resolution_m"] == 1000
            assert p["provenance"] == "OBSERVED"
            assert p["nearest_hub"]
            if p["valid_coverage_pct"] < 50.0:
                assert p["s3_lst_c"] is None
                assert p["s3_lst_anomaly_c"] is None
                assert p["thermal_status"] == "INSUFFICIENT"
            else:
                assert p["s3_lst_c"] is not None
                assert p["thermal_status"] == "VALID"

        all_segs = client.get(
            "/api/internal/rail-segments", params={"corridor_id": "ALL"}, headers=hdr
        )
        assert all_segs.status_code == 200
        assert len(all_segs.json()) >= 166
        assert (
            client.get(
                "/api/internal/rail-segments", params={"corridor_id": "M999"}, headers=hdr
            ).status_code
            == 422
        )

        for train_num, expected_cid in (("IR 1581", "M800"), ("IR 1661", "M500")):
            t_resp = client.get(
                f"/api/internal/trains/{train_num}",
                params={"service_date": "2026-12-11"},
                headers=hdr,
            )
            assert t_resp.status_code == 200
            detail = InternalTrainDetail.model_validate(t_resp.json())
            assert detail.schedule.corridor_id == expected_cid
            assert detail.schedule.source_license == "OGL-ROU-1.0"


def test_p2_buffer_sensitivity_parquet_and_summary_integrity() -> None:
    """P2 Gate 4 Regression: 100 m vs. 250 m buffer sensitivity artifact & Guardrail 1 checks."""
    pq_path = REPO_ROOT / "data" / "processed" / "buffer_sensitivity_m300.parquet"
    summary_path = REPO_ROOT / "data" / "processed" / "buffer_sensitivity_summary.json"
    assert pq_path.exists() and summary_path.exists()

    rows = pq.read_table(pq_path).to_pylist()
    assert len(rows) == 332  # 166 M300 segments x 2 DAY Landsat 9 scenes
    assert all(r["native_resolution_m"] == 100 for r in rows)
    assert all(r["pass_type"] == "DAY" for r in rows)
    assert all(r["provenance"] == "OBSERVED" for r in rows)
    # Guardrail 1: < 50% coverage must remain null (never fabricated)
    for r in rows:
        if r["valid_coverage_100m_pct"] < 50.0:
            assert r["lst_100m_c"] is None
        if r["valid_coverage_250m_pct"] < 50.0:
            assert r["lst_250m_c"] is None

    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    assert summary["buffer_sensitivity_100m_vs_250m_delta_c"] == pytest.approx(0.523, abs=0.005)
    assert summary["matched_valid_pairs"] == 187


def test_p3_d48_thresholds_thermal_confidence_and_measured_buffer_kpi() -> None:
    """P3 D-48/D-49 Regression: 57/166 >=2 active, thermal confidence & MEASURED 0.523 C KPI."""
    from backend.internal_api.risk import build_segment_risk
    from backend.internal_api.store import list_rail_segments

    segments = list_rail_segments("M300")
    assert len(segments) == 166
    multi_active = 0
    thermal_tiers: set[str | None] = set()
    for seg in segments:
        detail = build_segment_risk(seg)
        if detail.at_least_2_signals_active:
            multi_active += 1
        t_sig = next(s for s in detail.signals if s.signal_type == "THERMAL_LST")
        thermal_tiers.add(t_sig.confidence)
        assert t_sig.confidence in {"HIGH", "MEDIUM", "LOW", "INSUFFICIENT"}
        assert t_sig.confidence_basis and "100 m" in t_sig.confidence_basis
    assert multi_active == 57
    assert thermal_tiers == {"HIGH", "MEDIUM", "LOW", "INSUFFICIENT"}

    with TestClient(internal_app) as client:
        hdr = {"Authorization": "Bearer viewer-demo-token"}
        sb = client.get("/api/internal/scoreboard", headers=hdr)
        assert sb.status_code == 200
        body = sb.json()
        kpi = "buffer_sensitivity_100m_vs_250m_delta_c"
        assert body[kpi] == pytest.approx(0.523, abs=0.005)
        assert body["kpi_status"][kpi] == "MEASURED"
        assert body["pwa_battery_drain_pct_per_hr"] == pytest.approx(4.0, abs=0.01)
        assert body["kpi_status"]["pwa_battery_drain_pct_per_hr"] == "STATION_REPORTED"
        assert set(body["pending_inputs"]) == {"gps_volunteer_coverage_pct"}


def test_d52_thermal_sharpening_artifacts_and_guardrails() -> None:
    """D-52/D-53 Regression: Thermal sharpening ML/NN artifacts, Spatial CV & cloud honesty."""
    pq_path = REPO_ROOT / "data" / "processed" / "thermal_sharpening_m300.parquet"
    metrics_path = REPO_ROOT / "data" / "processed" / "thermal_sharpening_metrics.json"
    assert pq_path.exists() and metrics_path.exists()

    summary_raw = json.loads(metrics_path.read_text(encoding="utf-8"))
    rows_raw = pq.read_table(pq_path).to_pylist()
    assert len(rows_raw) == 166

    parsed = ThermalSharpeningResponse.model_validate(
        {"summary": summary_raw, "segments": rows_raw}
    )
    assert parsed.summary.provenance == "MODELED"
    assert parsed.summary.aim_space_used is False
    assert parsed.summary.winning_model == "MLP_NEURAL_RESIDUAL"
    assert parsed.summary.winning_model_rmse_c < parsed.summary.baseline_s3_rmse_c
    assert parsed.summary.rmse_reduction_pct >= 40.0
    assert parsed.summary.training_pixel_count >= 10_000
    assert parsed.summary.spatial_blocks == 5
    assert any(m.model_family == "NEURAL_MLP" for m in parsed.summary.models)
    assert all(seg.provenance == "MODELED" for seg in parsed.segments)
    for seg in parsed.segments:
        if seg.s3_1km_lst_c is None:
            assert seg.sharpened_100m_lst_c is None

    # Verify live integration with P3's 17 cross-checks on GET /api/internal/thermal-sharpening
    with TestClient(internal_app) as client:
        assert client.get("/api/internal/thermal-sharpening").status_code == 401
        hdr = {"Authorization": "Bearer viewer-demo-token"}
        live_resp = client.get("/api/internal/thermal-sharpening", headers=hdr)
        assert live_resp.status_code == 200
        live = ThermalSharpeningResponse.model_validate(live_resp.json())
        assert live.summary.winning_model == "MLP_NEURAL_RESIDUAL"
        assert len(live.segments) == 166

        # D-62: verify M800, M500 & ALL gap-filling inference pass all 17 P3 cross-checks
        for cid, expected_rows, min_sharp in (
            ("M800", 223, 220),
            ("M500", 200, 198),
            ("ALL", 589, 575),
        ):
            c_resp = client.get(
                "/api/internal/thermal-sharpening", params={"corridor_id": cid}, headers=hdr
            )
            assert c_resp.status_code == 200
            parsed_c = ThermalSharpeningResponse.model_validate(c_resp.json())
            assert len(parsed_c.segments) == expected_rows
            n_sharp = sum(1 for r in parsed_c.segments if r.sharpened_100m_lst_c is not None)
            assert n_sharp >= min_sharp
            for r in parsed_c.segments:
                assert r.provenance == "MODELED"
                if r.s3_1km_lst_c is None:
                    assert r.sharpened_100m_lst_c is None
                    assert r.residual_c is None
        assert (
            client.get(
                "/api/internal/thermal-sharpening",
                params={"corridor_id": "M999"},
                headers=hdr,
            ).status_code
            == 422
        )


def test_p2_d46_m800_and_m500_deep_corridors_and_live_api() -> None:
    """P2 D-46 Step 2B / D-58 Regression: M800 & M500 Parquets validate & wire live into Zone 1."""
    expected_units = {
        "EGMS_GROUND_MOTION": {"mm/yr"},
        "PRECIPITATION": {"mm"},
        "FROST_SNOW": {"°C"},
        "VEGETATION_NDVI": {"NDVI"},
        "SEISMIC_EMSC": {"M_L"},
    }
    for cid, seg_count, obs_count, haz_count in (
        ("M800", 223, 446, 1115),
        ("M500", 200, 400, 1000),
    ):
        low = cid.lower()
        seg_path = REPO_ROOT / "data" / "processed" / f"segments_{low}.parquet"
        seg_rows = pq.read_table(seg_path).to_pylist()
        assert len(seg_rows) == seg_count
        for row in seg_rows:
            seg = RailSegment.model_validate(row)
            assert seg.corridor_id == cid

        obs_path = REPO_ROOT / "data" / "processed" / f"thermal_obs_{low}.parquet"
        obs_rows = pq.read_table(obs_path).to_pylist()
        assert len(obs_rows) == obs_count
        for row in obs_rows:
            obs = SegmentThermalObservation.model_validate(row)
            assert obs.native_resolution_m == 100
            assert obs.pass_type == "DAY"
            if obs.valid_coverage_pct < 50.0:
                assert obs.lst_median_c is None
                assert obs.lst_anomaly_c is None

        haz_path = REPO_ROOT / "data" / "processed" / f"hazards_{low}.parquet"
        haz_rows = pq.read_table(haz_path).to_pylist()
        assert len(haz_rows) == haz_count
        units: dict[str, set[str]] = {}
        for row in haz_rows:
            hz = HazardObservation.model_validate(row)
            units.setdefault(hz.hazard_type, set()).add(hz.unit)
        assert units == expected_units

    with TestClient(internal_app) as client:
        hdr = {"Authorization": "Bearer viewer-demo-token"}
        corridors = [
            CorridorCatalogEntry.model_validate(c)
            for c in client.get("/api/internal/corridors", headers=hdr).json()
        ]
        assert [c.corridor_id for c in corridors] == ["M300", "M800", "M500"]
        assert sum(c.segment_count for c in corridors) == 589
        assert sum(c.length_km for c in corridors) == pytest.approx(592.171, abs=0.1)

        all_segs = client.get(
            "/api/internal/rail-segments", params={"corridor_id": "ALL"}, headers=hdr
        )
        assert all_segs.status_code == 200
        assert len(all_segs.json()) == 589

        for cid, obs_count, sample_seg in (
            ("M800", 446, "M800_SEG_100"),
            ("M500", 400, "M500_SEG_150"),
        ):
            hm = client.get(
                "/api/internal/heatmap",
                params={"pass_type": "DAY", "corridor_id": cid},
                headers=hdr,
            )
            assert hm.status_code == 200
            assert len(hm.json()) == obs_count
            rk = client.get(f"/api/internal/segments/{sample_seg}/risk", headers=hdr)
            assert rk.status_code == 200
            assert rk.json()["hazard_data_source"] == "PROCESSED_PARQUET"


def test_p3_d61_live_conditions_rbac_and_offline_mode() -> None:
    """P3 D-61/D-64 Regression: /live-conditions enforces RBAC & degrades cleanly offline."""
    prev_override = internal_app.dependency_overrides.get(get_settings)
    internal_app.dependency_overrides[get_settings] = lambda: InternalApiSettings(
        offline_demo_mode=True,
        live_conditions_disable_network=True,
    )
    try:
        with TestClient(internal_app) as client:
            assert client.get("/api/internal/live-conditions").status_code == 401
            resp = client.get(
                "/api/internal/live-conditions",
                headers={"Authorization": "Bearer viewer-demo-token"},
            )
            assert resp.status_code == 200
            parsed = LiveConditionsResponse.model_validate(resp.json())
            assert parsed.live_status == "OFFLINE"
            assert parsed.weather_status == "OFFLINE"
            assert parsed.seismic_status == "OFFLINE"
            assert parsed.weather_stations == []
            assert parsed.seismic_events == []
    finally:
        if prev_override is None:
            internal_app.dependency_overrides.pop(get_settings, None)
        else:
            internal_app.dependency_overrides[get_settings] = prev_override


def test_p5_d63_zone2_serves_all_three_anchor_trains() -> None:
    """P5 D-63 Regression: Zone 2 serves IRN 473, IR 1581 & IR 1661 offline with zero PII."""
    with TestClient(public_app) as client:
        listing = client.get("/api/public/trains")
        assert listing.status_code == 200
        trains = {item["train_number"]: item["corridor_id"] for item in listing.json()}
        assert trains == {"IRN 473": "M300", "IR 1581": "M800", "IR 1661": "M500"}
        for train_num, cid in trains.items():
            pos = client.get(f"/api/public/trains/{train_num}/position")
            assert pos.status_code == 200
            body = AggregatedTrainTelemetry.model_validate(pos.json())
            assert body.segment_id.startswith(f"{cid}_SEG_")
        health = client.get("/health")
        assert health.status_code == 200
        assert isinstance(health.json()["m300_volunteer_covered_segment_count"], int)


def test_gate4_complete_offline_bundle_and_airplane_mode() -> None:
    """Gate 4 Freeze Lock: manifest is COMPLETE_OFFLINE_BUNDLE and both zones run 100% offline."""
    manifest = json.loads((REPO_ROOT / "data" / "processed" / "manifest.json").read_text("utf-8"))
    assert manifest["status"] == "COMPLETE_OFFLINE_BUNDLE"
    assert manifest["offline_demo_ready"] is True
    assert manifest["aim_space_included"] is False

    prev_override = internal_app.dependency_overrides.get(get_settings)
    internal_app.dependency_overrides[get_settings] = lambda: InternalApiSettings(
        offline_demo_mode=True,
        live_conditions_disable_network=True,
    )
    try:
        h_view = {"Authorization": "Bearer viewer-demo-token"}
        with TestClient(internal_app) as c1, TestClient(public_app) as c2:
            segs = c1.get("/api/internal/rail-segments?corridor_id=ALL", headers=h_view).json()
            assert len(segs) == 589
            assert (
                len(
                    c1.get(
                        "/api/internal/national-network?snapshot=archive", headers=h_view
                    ).json()["features"]
                )
                == 3318
            )
            assert (
                len(
                    c1.get(
                        "/api/internal/national-network?snapshot=recent", headers=h_view
                    ).json()["features"]
                )
                == 3318
            )
            sb = c1.get("/api/internal/scoreboard", headers=h_view).json()
            assert sb["offline_reproducible"] is True
            assert sb["aim_space_committed_files"] == 0
            live_cond = c1.get("/api/internal/live-conditions", headers=h_view).json()
            assert live_cond["live_status"] == "OFFLINE"
            assert (
                c1.get("/api/internal/live-rail-stress?corridor_id=ALL", headers=h_view).json()[
                    "live_status"
                ]
                == "OFFLINE"
            )
            assert len(c2.get("/api/public/trains").json()) == 3
    finally:
        if prev_override is None:
            internal_app.dependency_overrides.pop(get_settings, None)
        else:
            internal_app.dependency_overrides[get_settings] = prev_override


def test_d76_national_trains_contract_and_provenance_invariants() -> None:
    """D-76: Validate NationalTrainsResponse fixture, OpenAPI path, provenance & GDPR guards."""
    raw = json.loads((FIXTURES_DIR / "national_trains_demo.json").read_text(encoding="utf-8"))
    resp = NationalTrainsResponse.model_validate(raw)
    assert resp.fleet_scope == "FULL_ROMANIA_CFR_XML"
    assert resp.active_train_count == len(resp.trains) == 5
    assert resp.live_bridge_count == 1
    assert any(
        t.train_number == "IRN 473" and t.position_source == "DEMO_REPLAY" for t in resp.trains
    )
    assert any(t.corridor_id is None and t.provenance == "MODELED" for t in resp.trains)

    openapi = yaml.safe_load(
        (REPO_ROOT / "contracts" / "internal_api.yaml").read_text(encoding="utf-8")
    )
    assert "/api/internal/national-trains" in openapi["paths"]

    base = raw["trains"][1]
    # 1. Reject forbidden raw PII fields (extra="forbid")
    for pii_field in ("user_id", "raw_lat", "raw_lon", "device_id", "session_id"):
        with pytest.raises(ValidationError):
            NationalTrainPosition.model_validate({**base, pii_field: "leak"})

    # 2. Timetable interpolation MUST be MODELED with no live TTL
    with pytest.raises(ValidationError):
        NationalTrainPosition.model_validate({**base, "provenance": "OBSERVED"})
    with pytest.raises(ValidationError):
        NationalTrainPosition.model_validate({**base, "ttl_remaining_sec": 60})

    # 3. GPS_AGGREGATED MUST be OBSERVED + HIGH_CONCORDANT + <=120s GDPR TTL
    gps_valid = {
        **base,
        "position_source": "GPS_AGGREGATED",
        "provenance": "OBSERVED",
        "confidence_class": "HIGH_CONCORDANT",
        "observation_age_sec": 15,
        "ttl_remaining_sec": 105,
    }
    assert NationalTrainPosition.model_validate(gps_valid).provenance == "OBSERVED"
    with pytest.raises(ValidationError):
        NationalTrainPosition.model_validate({**gps_valid, "confidence_class": "SCHEDULE_ONLY"})
    with pytest.raises(ValidationError):
        NationalTrainPosition.model_validate({**gps_valid, "ttl_remaining_sec": 121})

    # 4. DEMO_REPLAY MUST be HYPOTHETICAL
    with pytest.raises(ValidationError):
        NationalTrainPosition.model_validate(
            {
                **base,
                "position_source": "DEMO_REPLAY",
                "provenance": "OBSERVED",
                "confidence_class": "DEMO_REPLAY",
                "observation_age_sec": 5,
                "ttl_remaining_sec": 115,
            }
        )


def test_d81_public_train_search_contract_and_stop_coords() -> None:
    """D-81: Validate Zone 2 all-Romania train search schema, OpenAPI & zero-PII guard."""
    raw = json.loads((FIXTURES_DIR / "public_trains_search_demo.json").read_text(encoding="utf-8"))
    resp = PublicTrainSearchResponse.model_validate(raw)
    assert resp.total_catalog_trains == 1230
    assert resp.matched_count == len(resp.items) == 5
    assert any(it.train_number == "IRN 473" and it.supports_demo_replay for it in resp.items)
    assert any(it.corridor_id is None and not it.supports_gps_crowdsourcing for it in resp.items)

    openapi = yaml.safe_load(
        (REPO_ROOT / "contracts" / "public_api.yaml").read_text(encoding="utf-8")
    )
    assert "/api/public/trains/search" in openapi["paths"]

    # Reject forbidden PII fields via extra="forbid"
    with pytest.raises(ValidationError):
        PublicTrainSearchItem.model_validate({**raw["items"][0], "user_id": "leak"})


def test_d86_public_live_radar_contract_and_provenance_invariants() -> None:
    """D-86: Validate Zone 2 All-Romania Passenger Live Radar contract, OpenAPI & GDPR guards."""
    raw = json.loads((FIXTURES_DIR / "public_live_radar_demo.json").read_text(encoding="utf-8"))
    resp = PublicLiveRadarResponse.model_validate(raw)
    assert resp.total_catalog_trains == 1230
    assert resp.active_train_count == len(resp.trains) == 5
    assert resp.live_gps_count == 1
    assert any(
        t.train_number == "IRN 473"
        and t.position_source == "GPS_AGGREGATED"
        and t.provenance == "OBSERVED"
        and t.ttl_remaining_sec == 108
        for t in resp.trains
    )
    assert any(
        t.train_number == "IC 531"
        and t.position_source == "TIMETABLE_INTERPOLATED"
        and t.provenance == "MODELED"
        for t in resp.trains
    )

    openapi = yaml.safe_load(
        (REPO_ROOT / "contracts" / "public_api.yaml").read_text(encoding="utf-8")
    )
    assert "/api/public/live-radar" in openapi["paths"]
    assert "/api/public/rail-network" in openapi["paths"]

    # Enforce strict provenance, <=120s GDPR TTL, and zero PII via extra="forbid"
    base_tt = raw["trains"][1]
    with pytest.raises(ValidationError):
        PublicLiveRadarTrain.model_validate({**base_tt, "provenance": "OBSERVED"})
    with pytest.raises(ValidationError):
        PublicLiveRadarTrain.model_validate({**base_tt, "ttl_remaining_sec": 30})
    with pytest.raises(ValidationError):
        PublicLiveRadarTrain.model_validate({**base_tt, "raw_lat": 44.5})
    with pytest.raises(ValidationError):
        PublicLiveRadarTrain.model_validate({**base_tt, "ephemeral_token": "tok-leak"})

    base_gps = raw["trains"][0]
    with pytest.raises(ValidationError):
        PublicLiveRadarTrain.model_validate({**base_gps, "confidence_class": "LOW_SINGLE"})
    with pytest.raises(ValidationError):
        PublicLiveRadarTrain.model_validate({**base_gps, "ttl_remaining_sec": 121})
    with pytest.raises(ValidationError):
        PublicLiveRadarTrain.model_validate({**base_gps, "provenance": "MODELED"})
