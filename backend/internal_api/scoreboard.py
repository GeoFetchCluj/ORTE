"""Deterministic Jury Scoreboard KPIs for `GET /api/internal/scoreboard`.

Station Owner: P3 (P3_Radu)

Every KPI is computed from committed artifacts (`data/processed/`, the canonical
`HYPOTHETICAL` simulator benchmarks) or taken from the station-reported register
`scoreboard_inputs.json`. Nothing is estimated or invented. A required contract field
whose input has not been delivered yet is served as a `0.0` placeholder, and its
`kpi_status` is `PENDING_INPUT` so the UI renders "Pending", never a measurement
(DECISIONS.md D-41).

The response is a superset of the frozen `JuryScoreboardMetrics` (adds `kpi_status`,
`kpi_sources`, `methodology`, `pending_inputs`, `scenario_breakdown`), so any client
parsing the contract model keeps working.
"""

from __future__ import annotations

import hashlib
import json
import math
import subprocess
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field

from backend.internal_api.settings import REPO_ROOT
from backend.internal_api.store import (
    PROCESSED_DIR,
    load_rail_segments,
    load_thermal_observations,
)
from backend.simulator.single_track_des import run_single_track_des
from backend.simulator.what_if import simulate_what_if_speed_cap
from contracts.schemas import (
    DesSimulationRequest,
    JuryScoreboardMetrics,
    WhatIfRequest,
    WhatIfSegmentRestriction,
)

CORRIDOR_ID = "M300"
VALID_COVERAGE_PCT = 50.0
INPUTS_FILE = Path(__file__).with_name("scoreboard_inputs.json")
MANIFEST_FILE = PROCESSED_DIR / "manifest.json"
BUFFER_SUMMARY_FILE = PROCESSED_DIR / "buffer_sensitivity_summary.json"
BUFFER_KPI = "buffer_sensitivity_100m_vs_250m_delta_c"

# Same patterns as the CI leak-guard in tests/test_contracts_and_guards.py (Guardrail 5).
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

KpiStatus = Literal[
    "MEASURED",  # computed from committed OBSERVED artifacts
    "HYPOTHETICAL",  # computed from canonical simulator benchmarks
    "VERIFIED_CHECK",  # integrity / firewall check that ran and passed
    "STATION_REPORTED",  # value reported by another station in scoreboard_inputs.json
    "PENDING_INPUT",  # placeholder: input not delivered yet, NOT a measurement
    "UNVERIFIED",  # check could not run in this environment
]


class AimSpaceFirewallViolationError(RuntimeError):
    """Restricted AIM Space / raw EO files are tracked in Git (Guardrail 5)."""


class ScenarioOutcome(BaseModel):
    """One canonical hypothetical benchmark behind the simulated-delay KPIs."""

    scenario_id: str
    engine: Literal["WHAT_IF", "DES_SCHEMATIC_SINGLE_TRACK_3STATIONS"]
    added_delay_min: float = Field(..., ge=0.0)
    conflicts_detected: int = Field(default=0, ge=0)
    provenance: Literal["HYPOTHETICAL"] = "HYPOTHETICAL"


class JuryScoreboardResponse(JuryScoreboardMetrics):
    """Frozen `JuryScoreboardMetrics` plus per-KPI provenance for honest rendering."""

    kpi_status: dict[str, KpiStatus]
    kpi_sources: dict[str, str]
    methodology: dict[str, str]
    pending_inputs: list[str]
    scenario_breakdown: list[ScenarioOutcome]


# ------------------------------------------------------------------------------
# Station-reported inputs
# ------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class _ReportedInput:
    value: Any
    owner: str
    source: str


@lru_cache(maxsize=1)
def _reported_inputs() -> dict[str, _ReportedInput]:
    raw = json.loads(INPUTS_FILE.read_text(encoding="utf-8"))
    return {
        key: _ReportedInput(entry.get("value"), entry["owner"], entry["source"])
        for key, entry in raw.items()
        if not key.startswith("_")
    }


def _reported_number(key: str) -> float | None:
    value = _reported_inputs()[key].value
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        raise ValueError(f"scoreboard input {key!r} must be a finite number or null")
    if value < 0:
        raise ValueError(f"scoreboard input {key!r} must be >= 0")
    return float(value)


# ------------------------------------------------------------------------------
# Artifact-derived KPIs
# ------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class _BufferSensitivity:
    delta_c: float
    matched_pairs: int
    threshold_flips: int


@lru_cache(maxsize=1)
def _buffer_sensitivity() -> _BufferSensitivity | None:
    """P2's committed 100 m vs 250 m summary (D-49) for this corridor, DAY only."""
    if not BUFFER_SUMMARY_FILE.exists():
        return None
    summary = json.loads(BUFFER_SUMMARY_FILE.read_text(encoding="utf-8"))
    if summary.get("corridor_id") != CORRIDOR_ID or summary.get("pass_type") != "DAY":
        raise ValueError("buffer_sensitivity_summary.json is not the M300 DAY analysis")
    if summary.get("narrow_buffer_m") != 100.0 or summary.get("wide_buffer_m") != 250.0:
        raise ValueError("buffer_sensitivity_summary.json must compare 100 m vs 250 m buffers")
    delta = summary[BUFFER_KPI]
    if isinstance(delta, bool) or not isinstance(delta, int | float) or not math.isfinite(delta):
        raise ValueError(f"{BUFFER_KPI} must be a finite number")
    if delta < 0:
        raise ValueError(f"{BUFFER_KPI} is a mean absolute delta and must be >= 0")
    return _BufferSensitivity(
        delta_c=float(delta),
        matched_pairs=int(summary["matched_valid_pairs"]),
        threshold_flips=int(summary["coverage_threshold_flips"]),
    )


def _nearest_rank(sorted_values: list[float], pct: float) -> float:
    """Nearest-rank percentile, so every reported age is a real observation's age."""
    rank = max(1, math.ceil(pct / 100.0 * len(sorted_values)))
    return sorted_values[rank - 1]


def _git_tracked_files() -> list[str] | None:
    if not (REPO_ROOT / ".git").exists():
        return None
    try:
        proc = subprocess.run(
            ["git", "ls-files"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=True,
            timeout=10,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return [line.strip() for line in proc.stdout.splitlines() if line.strip()]


def aim_space_violations(tracked: list[str]) -> list[str]:
    def _restricted(norm: str) -> bool:
        if norm.startswith("data/aim_space_private/"):
            return norm != "data/aim_space_private/.gitkeep"
        return any(pattern in norm for pattern in RESTRICTED_AIM_SPACE_PATTERNS)

    return [rel_path for rel_path in tracked if _restricted(rel_path.lower())]


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _offline_artifacts_verified() -> tuple[bool, str]:
    """Every manifest artifact with a sha256 must exist locally and match its hash."""
    if not MANIFEST_FILE.exists():
        return False, "data/processed/manifest.json missing"
    manifest = json.loads(MANIFEST_FILE.read_text(encoding="utf-8"))
    checked, problems = 0, []
    for artifact in manifest.get("artifacts", []):
        expected = artifact.get("sha256")
        if not expected:
            continue
        path = REPO_ROOT / artifact["path"]
        checked += 1
        if not path.exists():
            problems.append(f"{artifact['path']} missing")
        elif _sha256(path) != expected:
            problems.append(f"{artifact['path']} sha256 mismatch")
    if problems:
        return False, "; ".join(problems)
    return checked > 0, f"{checked} manifest artifacts present with matching sha256"


def canonical_scenarios() -> list[ScenarioOutcome]:
    """The fixed HYPOTHETICAL benchmark suite (D-37 documented cases + What-If canon)."""
    what_if = simulate_what_if_speed_cap(
        WhatIfRequest(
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
    )
    outcomes = [
        ScenarioOutcome(
            scenario_id="WHAT_IF_10KM_100_TO_60",
            engine="WHAT_IF",
            added_delay_min=what_if.added_delay_min,
        )
    ]
    for scenario_id, request in (
        ("DES_DEFAULT_CAP_60", DesSimulationRequest()),
        ("DES_CAP_60_A_LATE_10", DesSimulationRequest(train_a_initial_delay_min=10.0)),
    ):
        result = run_single_track_des(request)
        outcomes.append(
            ScenarioOutcome(
                scenario_id=scenario_id,
                engine="DES_SCHEMATIC_SINGLE_TRACK_3STATIONS",
                added_delay_min=math.fsum(t.total_delay_min for t in result.trains),
                conflicts_detected=result.conflicts_detected,
            )
        )
    return outcomes


@dataclass(frozen=True, slots=True)
class _StaticKpis:
    """Everything except observation age, which depends on the request time."""

    corridor_km: float
    segment_count: int
    clear_scene: tuple[str, float]
    cloudy_scene: tuple[str, float]
    valid_acq_times: tuple[datetime, ...]
    shared_pixel_segments: int
    scenarios: tuple[ScenarioOutcome, ...]
    synthetic_coverage_pct: float
    synthetic_segments: int
    offline_ok: bool
    offline_note: str


@lru_cache(maxsize=1)
def _static_kpis() -> _StaticKpis:
    segments = [s for s in load_rail_segments() if s.corridor_id == CORRIDOR_ID]
    segment_ids = {s.segment_id for s in segments}
    corridor_km = math.fsum(s.geom_dist_end_m - s.geom_dist_start_m for s in segments) / 1000.0

    observations = [
        o
        for o in load_thermal_observations()
        if o.corridor_id == CORRIDOR_ID and o.pass_type == "DAY"
    ]
    per_scene: dict[str, list[bool]] = {}
    groups: dict[tuple[str, str], set[str]] = {}
    for obs in observations:
        per_scene.setdefault(obs.scene_id, []).append(obs.valid_coverage_pct >= VALID_COVERAGE_PCT)
        groups.setdefault((obs.scene_id, obs.shared_pixel_group), set()).add(obs.segment_id)
    if not per_scene:
        raise ValueError("no DAY thermal observations available for the scoreboard")
    scene_valid_pct = {
        scene: 100.0 * sum(flags) / len(segment_ids or flags) for scene, flags in per_scene.items()
    }
    ranked = sorted(scene_valid_pct.items(), key=lambda item: (item[1], item[0]))
    shared = set().union(*(members for members in groups.values() if len(members) > 1))

    replay_ids = set(_reported_inputs()["gps_synthetic_replay_segment_ids"].value or [])
    covered = replay_ids & segment_ids
    offline_ok, offline_note = _offline_artifacts_verified()

    return _StaticKpis(
        corridor_km=corridor_km,
        segment_count=len(segment_ids),
        clear_scene=ranked[-1],
        cloudy_scene=ranked[0],
        valid_acq_times=tuple(
            o.acq_time_utc for o in observations if o.valid_coverage_pct >= VALID_COVERAGE_PCT
        ),
        shared_pixel_segments=len(shared & segment_ids),
        scenarios=tuple(canonical_scenarios()),
        synthetic_coverage_pct=100.0 * len(covered) / len(segment_ids) if segment_ids else 0.0,
        synthetic_segments=len(covered),
        offline_ok=offline_ok,
        offline_note=offline_note,
    )


def _round(value: float, digits: int = 3) -> float:
    return round(value, digits)


def build_scoreboard(now_utc: datetime | None = None) -> JuryScoreboardResponse:
    """Compute every Jury Scoreboard KPI (raises on an AIM Space firewall violation)."""
    now = now_utc or datetime.now(UTC)
    tracked = _git_tracked_files()
    violations = aim_space_violations(tracked) if tracked is not None else []
    if violations:
        raise AimSpaceFirewallViolationError(f"{len(violations)} restricted files tracked in Git")

    kpis = _static_kpis()
    ages = sorted(max(0.0, (now - t).total_seconds() / 3600.0) for t in kpis.valid_acq_times)
    inputs = _reported_inputs()
    buffer_artifact = _buffer_sensitivity()
    buffer_delta = (
        buffer_artifact.delta_c if buffer_artifact is not None else _reported_number(BUFFER_KPI)
    )
    volunteer_pct = _reported_number("gps_volunteer_coverage_pct")
    battery = _reported_number("pwa_battery_drain_pct_per_hr")
    if volunteer_pct is not None and volunteer_pct > 100.0:
        raise ValueError("gps_volunteer_coverage_pct must be <= 100")

    status: dict[str, KpiStatus] = {
        "corridor_km_processed": "MEASURED",
        "valid_segments_clear_pct": "MEASURED",
        "valid_segments_cloudy_pct": "MEASURED",
        "obs_age_hours_p50": "MEASURED" if ages else "PENDING_INPUT",
        "obs_age_hours_p95": "MEASURED" if ages else "PENDING_INPUT",
        "shared_pixel_segments_count": "MEASURED",
        BUFFER_KPI: (
            "MEASURED"
            if buffer_artifact is not None
            else ("PENDING_INPUT" if buffer_delta is None else "STATION_REPORTED")
        ),
        "simulated_delay_minutes_total": "HYPOTHETICAL",
        "des_conflicts_count": "HYPOTHETICAL",
        "gps_synthetic_coverage_pct": "STATION_REPORTED",
        "gps_volunteer_coverage_pct": (
            "PENDING_INPUT" if volunteer_pct is None else "STATION_REPORTED"
        ),
        "pwa_battery_drain_pct_per_hr": "PENDING_INPUT" if battery is None else "STATION_REPORTED",
        "offline_reproducible": "VERIFIED_CHECK" if kpis.offline_ok else "UNVERIFIED",
        "aim_space_committed_files": "VERIFIED_CHECK" if tracked is not None else "UNVERIFIED",
    }
    artifact = "data/processed/"
    sources = {
        "corridor_km_processed": f"{artifact}segments_m300.parquet",
        "valid_segments_clear_pct": f"{artifact}thermal_obs_m300.parquet ({kpis.clear_scene[0]})",
        "valid_segments_cloudy_pct": (
            f"{artifact}thermal_obs_m300.parquet ({kpis.cloudy_scene[0]})"
        ),
        "obs_age_hours_p50": f"{artifact}thermal_obs_m300.parquet acq_time_utc",
        "obs_age_hours_p95": f"{artifact}thermal_obs_m300.parquet acq_time_utc",
        "shared_pixel_segments_count": f"{artifact}thermal_obs_m300.parquet shared_pixel_group",
        "simulated_delay_minutes_total": "backend/simulator (canonical benchmark suite)",
        "des_conflicts_count": "backend/simulator/single_track_des.py (canonical suite)",
        "offline_reproducible": kpis.offline_note,
        "aim_space_committed_files": "git ls-files vs Guardrail 5 restricted patterns",
    }
    for kpi, key in (
        ("buffer_sensitivity_100m_vs_250m_delta_c", "buffer_sensitivity_100m_vs_250m_delta_c"),
        ("gps_synthetic_coverage_pct", "gps_synthetic_replay_segment_ids"),
        ("gps_volunteer_coverage_pct", "gps_volunteer_coverage_pct"),
        ("pwa_battery_drain_pct_per_hr", "pwa_battery_drain_pct_per_hr"),
    ):
        sources[kpi] = f"[{inputs[key].owner}] {inputs[key].source}"
    if buffer_artifact is not None:
        sources[BUFFER_KPI] = (
            f"[P2] {artifact}buffer_sensitivity_summary.json (D-49, pipeline/buffer_sensitivity.py)"
        )

    methodology = {
        "corridor_km_processed": "Sum of OSM geometric segment lengths (not official CFR km).",
        "valid_segments_clear_pct": (
            f"% of {kpis.segment_count} segments with valid_coverage_pct >= 50 in the DAY scene "
            "with the most valid segments."
        ),
        "valid_segments_cloudy_pct": (
            "Same rule in the DAY scene with the fewest valid segments; the rest render GRAY."
        ),
        "obs_age_hours_p50": (
            "Nearest-rank median age (generated_at_utc - acq_time_utc) of valid (>= 50 %) "
            "archived Landsat 9 observations. Archive age, not live operational telemetry."
        ),
        "obs_age_hours_p95": "Nearest-rank P95 of the same archive-age distribution.",
        "shared_pixel_segments_count": (
            "Segments sharing a 100 m native Landsat 9 pixel group with at least one other "
            "segment in any DAY scene."
        ),
        BUFFER_KPI: (
            "Mean absolute Landsat 9 LST delta between 100 m and 250 m corridor buffers over "
            "matched valid (>= 50 %) DAY segment-scene pairs"
            + (
                f" ({buffer_artifact.matched_pairs} pairs; widening to 250 m flips "
                f"{buffer_artifact.threshold_flips} cloudy segments over 50 % using "
                "off-corridor pixels, so 100 m stays the default)."
                if buffer_artifact is not None
                else ". 0.0 is a placeholder while PENDING_INPUT."
            )
        ),
        "simulated_delay_minutes_total": (
            "Sum of added delay over the canonical HYPOTHETICAL suite: What-If 10 km "
            "100->60 km/h, DES defaults, DES with Train A 10 min late (see scenario_breakdown)."
        ),
        "des_conflicts_count": "Station holds summed over the canonical DES scenarios.",
        "gps_synthetic_coverage_pct": (
            f"{kpis.synthetic_segments} of {kpis.segment_count} corridor segments receive a "
            "DEMO_REPLAY fix (synthetic, HYPOTHETICAL)."
        ),
        "gps_volunteer_coverage_pct": (
            "Corridor segments covered during the live volunteer PWA test. 0.0 is a "
            "placeholder while PENDING_INPUT."
        ),
        "pwa_battery_drain_pct_per_hr": "Foreground PWA battery drain on volunteer devices.",
        "offline_reproducible": "Every hashed manifest artifact is present with matching sha256.",
        "aim_space_committed_files": "Restricted AIM Space / raw EO files tracked in Git.",
    }

    return JuryScoreboardResponse(
        generated_at_utc=now,
        corridor_id=CORRIDOR_ID,
        corridor_km_processed=_round(kpis.corridor_km),
        valid_segments_clear_pct=_round(kpis.clear_scene[1], 2),
        valid_segments_cloudy_pct=_round(kpis.cloudy_scene[1], 2),
        obs_age_hours_p50=_round(_nearest_rank(ages, 50.0), 1) if ages else 0.0,
        obs_age_hours_p95=_round(_nearest_rank(ages, 95.0), 1) if ages else 0.0,
        shared_pixel_segments_count=kpis.shared_pixel_segments,
        buffer_sensitivity_100m_vs_250m_delta_c=buffer_delta if buffer_delta is not None else 0.0,
        simulated_delay_minutes_total=_round(math.fsum(s.added_delay_min for s in kpis.scenarios)),
        des_conflicts_count=sum(s.conflicts_detected for s in kpis.scenarios),
        gps_synthetic_coverage_pct=_round(kpis.synthetic_coverage_pct, 2),
        gps_volunteer_coverage_pct=volunteer_pct if volunteer_pct is not None else 0.0,
        pwa_battery_drain_pct_per_hr=battery,
        offline_reproducible=kpis.offline_ok,
        aim_space_committed_files=0,
        kpi_status=status,
        kpi_sources=sources,
        methodology=methodology,
        pending_inputs=sorted(k for k, v in status.items() if v == "PENDING_INPUT"),
        scenario_breakdown=list(kpis.scenarios),
    )
