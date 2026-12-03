"""Independent per-segment multi-hazard detail for `GET /api/internal/segments/{id}/risk`.

Station Owner: P3 (P3_Radu)

Guardrail 4: hazards with incompatible physical units are NEVER averaged or fused into a
single risk score. Each layer keeps its own value, unit, timestamp, provenance and
confidence. The only combination is transparent counting for P4's filters:
`"At least 2 signals active"` and `"Missing observation"`.

Screening rules (DECISIONS.md D-38, tightened by D-48) flag a layer as ACTIVE for
**inspection priority only**. They are not safety thresholds, speed restriction orders or
dispatch commands.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from backend.internal_api.store import (
    HazardDataSource,
    list_thermal_observations,
    load_hazard_observations,
)
from contracts.schemas import HazardObservation, RailSegment, SegmentThermalObservation

SignalType = Literal[
    "THERMAL_LST",
    "EGMS_GROUND_MOTION",
    "PRECIPITATION",
    "FROST_SNOW",
    "SEISMIC_EMSC",
    "VEGETATION_NDVI",
]
SignalStatus = Literal["ACTIVE", "NOT_ACTIVE", "MISSING_OBSERVATION", "UNCLASSIFIED"]

RISK_DISCLAIMER = (
    "Independent hazard layers for INSPECTION PRIORITY screening only: never averaged into "
    "a single risk score, not a certified safety assessment, speed restriction order or "
    "dispatch command (EU Reg. 402/2013). Satellite LST is mixed 100 m native-pixel corridor "
    "surface temperature, not measured rail temperature. EGMS ground motion is monitoring "
    "context, not a retrospective landslide prediction."
)

THERMAL_ANOMALY_ACTIVE_C = 5.0

# D-48 thermal observation confidence: clear-sky radiometric confidence of the 100 m
# native corridor surface LST (never rail-head thermometer precision).
THERMAL_CONFIDENCE_TIERS: tuple[tuple[float, Literal["HIGH", "MEDIUM", "LOW"]], ...] = (
    (95.0, "HIGH"),
    (80.0, "MEDIUM"),
    (50.0, "LOW"),
)
THERMAL_CONFIDENCE_BASIS = (
    "Clear-sky radiometric confidence of 100 m native corridor surface LST from the scene's "
    "valid_coverage_pct (HIGH >= 95 %, MEDIUM 80-95 %, LOW 50-80 %, INSUFFICIENT < 50 % / "
    "GRAY). Not rail-head thermometer precision; see shared_pixel_group."
)


@dataclass(frozen=True, slots=True)
class _Rule:
    units: frozenset[str]
    is_active: Callable[[float], bool]
    text: str


def _units(*names: str) -> frozenset[str]:
    return frozenset(n.casefold() for n in names)


# Units are matched case-insensitively; an unrecognized unit is UNCLASSIFIED, never guessed.
HAZARD_RULES: dict[str, tuple[_Rule, ...]] = {
    "EGMS_GROUND_MOTION": (
        _Rule(_units("mm/yr", "mm/year"), lambda v: abs(v) >= 5.0, "|velocity| >= 5.0 mm/yr"),
    ),
    "PRECIPITATION": (
        _Rule(_units("mm"), lambda v: v >= 60.0, "accumulation >= 60.0 mm (severe 72 h storm)"),
    ),
    "FROST_SNOW": (
        _Rule(
            _units("°C", "degC", "C"),
            lambda v: v <= -15.0,
            "temperature <= -15.0 °C (severe CWR tensile freeze)",
        ),
        _Rule(_units("%"), lambda v: v >= 50.0, "snow cover fraction >= 50 %"),
    ),
    "SEISMIC_EMSC": (
        _Rule(
            _units("M_L", "ML"),
            lambda v: v >= 4.5,
            "magnitude >= 4.5 M_L (post-quake rail inspection trigger)",
        ),
    ),
    "VEGETATION_NDVI": (_Rule(_units("NDVI"), lambda v: v >= 0.70, "NDVI >= 0.70 (dense canopy)"),),
}
THERMAL_RULE_TEXT = (
    f"latest DAY scene lst_anomaly_c >= +{THERMAL_ANOMALY_ACTIVE_C} °C "
    "(OBSERVED corridor surface LST anomaly; GRAY < 50 % coverage = missing)"
)


class HazardSignal(BaseModel):
    """Screening status of ONE independent layer (its own unit, never fused)."""

    signal_type: SignalType
    status: SignalStatus
    value: float | None = None
    unit: str | None = None
    acq_time_utc: datetime | None = None
    source: str | None = None
    confidence: Literal["HIGH", "MEDIUM", "LOW", "INSUFFICIENT"] | None = None
    provenance: Literal["OBSERVED", "MODELED"] | None = None
    observation_count: int = Field(..., ge=0)
    screening_rule: str
    confidence_basis: str | None = None


class SegmentRiskDetail(BaseModel):
    """Independent multi-hazard detail for one segment (Guardrail 4)."""

    segment: RailSegment
    thermal_observations: list[SegmentThermalObservation]
    hazards: list[HazardObservation]
    signals: list[HazardSignal]
    active_signal_count: int = Field(..., ge=0)
    active_signal_types: list[SignalType]
    at_least_2_signals_active: bool
    missing_observation_types: list[SignalType]
    has_missing_observation: bool
    aggregation_policy: Literal["INDEPENDENT_LAYERS_NO_AVERAGING"] = (
        "INDEPENDENT_LAYERS_NO_AVERAGING"
    )
    hazard_data_source: HazardDataSource
    disclaimer: str = RISK_DISCLAIMER


def _hazard_signal(hazard_type: str, observations: list[HazardObservation]) -> HazardSignal:
    rules = HAZARD_RULES[hazard_type]
    rule_text = " | ".join(r.text for r in rules)
    if not observations:
        return HazardSignal(
            signal_type=hazard_type,  # type: ignore[arg-type]
            status="MISSING_OBSERVATION",
            observation_count=0,
            screening_rule=rule_text,
        )
    latest = max(observations, key=lambda o: o.acq_time_utc)
    unit = latest.unit.strip().casefold()
    rule = next((r for r in rules if unit in r.units), None)
    status: SignalStatus
    if latest.confidence == "INSUFFICIENT":
        status = "MISSING_OBSERVATION"
    elif rule is None:
        status = "UNCLASSIFIED"
    else:
        status = "ACTIVE" if rule.is_active(latest.value) else "NOT_ACTIVE"
    return HazardSignal(
        signal_type=hazard_type,  # type: ignore[arg-type]
        status=status,
        value=latest.value,
        unit=latest.unit,
        acq_time_utc=latest.acq_time_utc,
        source=latest.source,
        confidence=latest.confidence,
        provenance=latest.provenance,
        observation_count=len(observations),
        screening_rule=rule.text if rule else f"no rule for unit {latest.unit!r}; {rule_text}",
    )


def thermal_confidence(
    obs: SegmentThermalObservation,
) -> Literal["HIGH", "MEDIUM", "LOW", "INSUFFICIENT"]:
    """D-48 tier from valid coverage; GRAY (< 50 % or no LST) is INSUFFICIENT."""
    if obs.lst_median_c is None or obs.valid_coverage_pct < 50.0:
        return "INSUFFICIENT"
    return next(tier for floor, tier in THERMAL_CONFIDENCE_TIERS if obs.valid_coverage_pct >= floor)


def _thermal_signal(observations: list[SegmentThermalObservation]) -> HazardSignal:
    if not observations:
        return HazardSignal(
            signal_type="THERMAL_LST",
            status="MISSING_OBSERVATION",
            observation_count=0,
            screening_rule=THERMAL_RULE_TEXT,
        )
    latest = max(observations, key=lambda o: o.acq_time_utc)
    anomaly = latest.lst_anomaly_c
    if anomaly is None:
        status: SignalStatus = "MISSING_OBSERVATION"
    else:
        status = "ACTIVE" if anomaly >= THERMAL_ANOMALY_ACTIVE_C else "NOT_ACTIVE"
    return HazardSignal(
        signal_type="THERMAL_LST",
        status=status,
        value=anomaly,
        unit="°C",
        acq_time_utc=latest.acq_time_utc,
        source=f"{latest.source_sensor} {latest.scene_id} ({latest.native_resolution_m} m native)",
        confidence=thermal_confidence(latest),
        provenance="OBSERVED",
        observation_count=len(observations),
        screening_rule=THERMAL_RULE_TEXT,
        confidence_basis=THERMAL_CONFIDENCE_BASIS,
    )


def build_segment_risk(segment: RailSegment) -> SegmentRiskDetail:
    """Assemble every independent layer for `segment` plus transparent filter metadata."""
    thermal = [
        o for o in list_thermal_observations(pass_type="DAY") if o.segment_id == segment.segment_id
    ]
    store = load_hazard_observations()
    hazards = [o for o in store.observations if o.segment_id == segment.segment_id]

    signals = [_thermal_signal(thermal)]
    signals += [
        _hazard_signal(hazard_type, [o for o in hazards if o.hazard_type == hazard_type])
        for hazard_type in HAZARD_RULES
    ]
    active = [s.signal_type for s in signals if s.status == "ACTIVE"]
    missing = [s.signal_type for s in signals if s.status == "MISSING_OBSERVATION"]
    return SegmentRiskDetail(
        segment=segment,
        thermal_observations=thermal,
        hazards=hazards,
        signals=signals,
        active_signal_count=len(active),
        active_signal_types=active,
        at_least_2_signals_active=len(active) >= 2,
        missing_observation_types=missing,
        has_missing_observation=bool(missing),
        hazard_data_source=store.data_source,
    )
