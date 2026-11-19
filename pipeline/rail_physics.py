"""Illustrative Rail Thermal Energy Balance (`railtemp`) & Idealized Axial Stress Model.

Station Owner: P2 (P2_David) — Physics verified with Claude Opus 5.5 audit.

Scientific Guardrails (AGENTS.md):
- Outputs are strictly tagged `MODELED` (never confused with OBSERVED satellite LST).
- Computes BOTH full-sun (`t_rail_est_sun_c`) and shade (`t_rail_est_shade_c`) hypotheses
  following Piloto et al.'s `railtemp` energy balance.
- Computes idealized continuous-welded-rail axial thermal stress with an explicit
  stress-free neutral temperature (`t_neutral_c`, default 25.0 °C).
- Never outputs automated operational speed orders (cite AGIFER 46°C & EU Reg. 402/2013).
"""

from __future__ import annotations

from dataclasses import dataclass

STEEL_YOUNG_MODULUS_MPA: float = 210_000.0
STEEL_THERMAL_EXPANSION_PER_C: float = 1.15e-5


@dataclass(frozen=True)
class RailThermalEstimate:
    """Modeled full-sun/shade steel rail temperature and idealized axial stress."""

    t_rail_est_sun_c: float
    t_rail_est_shade_c: float
    t_neutral_assumed_c: float
    ideal_thermal_stress_mpa: float


def estimate_rail_temp_and_stress(
    air_temp_c: float,
    solar_rad_wm2: float,
    wind_speed_ms: float,
    *,
    t_neutral_c: float = 25.0,
) -> RailThermalEstimate:
    """Estimate full-sun and shade rail temperature plus idealized axial stress.

    Pending P2 implementation (Gate 2).
    """
    raise NotImplementedError("Pending P2 implementation: Piloto et al. railtemp & axial stress")
