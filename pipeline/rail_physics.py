"""Illustrative Rail Thermal Energy Balance (`railtemp`) & Idealized Axial Stress Model.

Station Owner: P2 (P2_David) — Desk-checked and signed off with Claude Opus 5.5 (D-35).

Scientific Guardrails (AGENTS.md):
- Outputs are strictly tagged `MODELED` (never confused with OBSERVED satellite LST).
- Computes BOTH full-sun (`t_rail_est_sun_c`) and shade (`t_rail_est_shade_c`) hypotheses
  following Piloto et al.'s `railtemp` lumped steady-state energy balance for a
  UIC 60 / 60E1 continuous welded steel rail (EN 13674-1).
- Computes idealized continuous-welded-rail axial thermal stress with an explicit
  stress-free neutral temperature (`t_neutral_c`, default 25.0 °C):
  ``sigma = -E * alpha * (T_rail - T_n)`` (negative = compressive, positive = tensile).
- Never outputs automated operational speed orders (cite AGIFER 46°C & EU Reg. 402/2013).
"""

from __future__ import annotations

import math
from dataclasses import dataclass

# Mechanical & thermal properties of pearlitic rail steel (UIC 60 / 60E1, EN 13674-1)
STEEL_YOUNG_MODULUS_MPA: float = 210_000.0
STEEL_THERMAL_EXPANSION_PER_C: float = 1.15e-5
UIC60_CROSS_SECTION_M2: float = 7.67e-3
UIC60_EXPOSED_PERIMETER_M: float = 0.538  # 0.688 m total - 0.150 m base on sleeper pad
# Effective lumped solar intercept width (m): combines 0.072 m head crown, sunlit web/foot
# projection, and diffuse shortwave reflection off crushed-stone ballast albedo (~0.15-0.20)
# rather than pure top-down head width alone (D-35 desk-check note).
UIC60_SUN_PROJECTED_WIDTH_M: float = 0.215
SHADE_DIFFUSE_SHORTWAVE_FRACTION: float = 0.15

# Optical & radiative constants (weathered/oxidized rail steel)
RAIL_SOLAR_ABSORPTIVITY: float = 0.75
RAIL_THERMAL_EMISSIVITY: float = 0.80
STEFAN_BOLTZMANN_WM2K4: float = 5.670374419e-8
KELVIN_OFFSET: float = 273.15

# Aerodynamic logarithmic boundary-layer adjustment (10 m ERA5-Land mast -> 0.5 m rail height)
BALLAST_ROUGHNESS_LENGTH_M: float = 0.03
RAIL_WIND_REF_HEIGHT_M: float = 0.50
METEO_WIND_REF_HEIGHT_M: float = 10.0
WIND_10M_TO_RAIL_FACTOR: float = math.log(
    RAIL_WIND_REF_HEIGHT_M / BALLAST_ROUGHNESS_LENGTH_M
) / math.log(METEO_WIND_REF_HEIGHT_M / BALLAST_ROUGHNESS_LENGTH_M)

# Convective heat transfer coefficients (Jurges / McAdams external natural + forced convection)
CONVECTIVE_NATURAL_FLOOR_WM2K: float = 5.6
CONVECTIVE_WIND_SLOPE_WS_M3K: float = 4.0

# Illustrative ballast solar warming slope (K per W/m^2 global horizontal irradiance)
BALLAST_WARMING_SUN_K_PER_WM2: float = 0.015
BALLAST_WARMING_SHADE_K_PER_WM2: float = 0.004


@dataclass(frozen=True)
class RailThermalEstimate:
    """Modeled full-sun/shade steel rail temperature and idealized axial stress."""

    t_rail_est_sun_c: float
    t_rail_est_shade_c: float
    t_neutral_assumed_c: float
    ideal_thermal_stress_mpa: float
    provenance: str = "MODELED"


def _validate_finite(name: str, value: float) -> float:
    val = float(value)
    if not math.isfinite(val):
        raise ValueError(f"{name} must be finite, got {value!r}")
    return val


def compute_ideal_axial_stress_mpa(
    rail_temp_c: float,
    *,
    t_neutral_c: float = 25.0,
) -> float:
    """Compute idealized fully-restrained CWR axial thermal stress in MPa.

    Formula: ``sigma = -E * alpha * (T_rail - T_n)``
    - Negative (< 0 MPa): compressive stress when ``T_rail > T_n`` (summer buckling hazard).
    - Positive (> 0 MPa): tensile stress when ``T_rail < T_n`` (winter rail fracture hazard).
    - Zero (= 0 MPa): at stress-free neutral temperature ``T_rail == T_n``.
    """
    t_rail = _validate_finite("rail_temp_c", rail_temp_c)
    t_n = _validate_finite("t_neutral_c", t_neutral_c)
    stress = -STEEL_YOUNG_MODULUS_MPA * STEEL_THERMAL_EXPANSION_PER_C * (t_rail - t_n)
    return round(stress, 2)


def compute_ideal_axial_force_kn(
    rail_temp_c: float,
    *,
    t_neutral_c: float = 25.0,
    cross_section_m2: float = UIC60_CROSS_SECTION_M2,
) -> float:
    """Compute idealized CWR axial thermal force (kN) for a UIC 60 / 60E1 rail section."""
    area = _validate_finite("cross_section_m2", cross_section_m2)
    if area <= 0.0:
        raise ValueError("cross_section_m2 must be strictly positive")
    stress_mpa = compute_ideal_axial_stress_mpa(rail_temp_c, t_neutral_c=t_neutral_c)
    # 1 MPa * 1 m^2 = 1e6 N = 1e3 kN
    return round(stress_mpa * area * 1_000.0, 2)


def _solve_steady_state_rail_temp_c(
    air_temp_c: float,
    solar_rad_wm2: float,
    wind_speed_ms: float,
    *,
    shaded: bool,
) -> float:
    """Solve steady-state UIC 60 rail thermal equilibrium via Newton-Raphson.

    Balances absorbed shortwave solar irradiance against convective cooling to ambient air
    and longwave radiative exchange with sky (Swinbank 1963 effective sky temperature),
    optional overhead canopy/cutting in shade, and underlying ballast.

    Note on nighttime / zero-irradiance regime (D-35): in the shaded hypothesis, overhead
    canopy/bridge structure occupies half of the upper hemisphere at ambient air temperature
    (``f_canopy=0.25``, ``f_sky=0.25`` vs. open-sky ``f_sky=0.50``), reducing longwave cooling
    to the cold night sky so ``t_rail_est_shade_c > t_rail_est_sun_c`` when ``solar_rad_wm2 == 0``.
    """
    t_air_k = air_temp_c + KELVIN_OFFSET
    if t_air_k <= 50.0:
        raise ValueError(f"air_temp_c={air_temp_c} is below physical terrestrial range")

    v_rail_ms = wind_speed_ms * WIND_10M_TO_RAIL_FACTOR
    h_conv = CONVECTIVE_NATURAL_FLOOR_WM2K + CONVECTIVE_WIND_SLOPE_WS_M3K * v_rail_ms

    # Swinbank (1963) clear-sky effective longwave temperature [K]
    t_sky_k = min(t_air_k, 0.0552 * (t_air_k**1.5))

    if shaded:
        t_grd_k = t_air_k + BALLAST_WARMING_SHADE_K_PER_WM2 * solar_rad_wm2
        f_sky, f_canopy, f_grd = 0.25, 0.25, 0.50
        w_eff = UIC60_SUN_PROJECTED_WIDTH_M * SHADE_DIFFUSE_SHORTWAVE_FRACTION
    else:
        t_grd_k = t_air_k + BALLAST_WARMING_SUN_K_PER_WM2 * solar_rad_wm2
        f_sky, f_canopy, f_grd = 0.50, 0.0, 0.50
        w_eff = UIC60_SUN_PROJECTED_WIDTH_M

    q_solar = RAIL_SOLAR_ABSORPTIVITY * solar_rad_wm2 * w_eff
    rad_coeff = RAIL_THERMAL_EMISSIVITY * STEFAN_BOLTZMANN_WM2K4 * UIC60_EXPOSED_PERIMETER_M
    conv_coeff = h_conv * UIC60_EXPOSED_PERIMETER_M

    # f(T) = q_solar - conv_coeff*(T - T_air) - rad_coeff*(T^4 - T_env^4) = 0
    # Strictly decreasing derivative f'(T) < 0 for all T > 0 -> guaranteed fast convergence.
    t_env_fourth = f_sky * (t_sky_k**4) + f_canopy * (t_air_k**4) + f_grd * (t_grd_k**4)
    t_k = t_air_k
    for _ in range(40):
        f_val = q_solar - conv_coeff * (t_k - t_air_k) - rad_coeff * ((t_k**4) - t_env_fourth)
        df_val = -conv_coeff - 4.0 * rad_coeff * (t_k**3)
        delta = f_val / df_val
        t_k -= delta
        if abs(delta) < 1e-9:
            break

    return t_k - KELVIN_OFFSET


def estimate_rail_temp_and_stress(
    air_temp_c: float,
    solar_rad_wm2: float,
    wind_speed_ms: float,
    *,
    t_neutral_c: float = 25.0,
) -> RailThermalEstimate:
    """Estimate full-sun and shade rail temperature plus idealized axial stress.

    Parameters
    ----------
    air_temp_c:
        Ambient 2 m air temperature in °C (e.g., ERA5-Land / Open-Meteo).
    solar_rad_wm2:
        Global horizontal shortwave irradiance in W/m² (must be >= 0).
    wind_speed_ms:
        10 m meteorological wind speed in m/s (must be >= 0); adjusted to rail height
        via the logarithmic boundary-layer profile over track ballast.
    t_neutral_c:
        Assumed continuous-welded-rail stress-free neutral temperature in °C (default 25.0 °C).

    Returns
    -------
    RailThermalEstimate
        Strictly ``MODELED`` estimate with ``t_rail_est_sun_c``, ``t_rail_est_shade_c``,
        ``t_neutral_assumed_c``, and worst-case full-sun ``ideal_thermal_stress_mpa``.
    """
    air_c = _validate_finite("air_temp_c", air_temp_c)
    rad_wm2 = _validate_finite("solar_rad_wm2", solar_rad_wm2)
    wind_ms = _validate_finite("wind_speed_ms", wind_speed_ms)
    t_n = _validate_finite("t_neutral_c", t_neutral_c)

    if rad_wm2 < 0.0:
        raise ValueError(f"solar_rad_wm2 must be >= 0, got {rad_wm2}")
    if wind_ms < 0.0:
        raise ValueError(f"wind_speed_ms must be >= 0, got {wind_ms}")

    t_sun = _solve_steady_state_rail_temp_c(air_c, rad_wm2, wind_ms, shaded=False)
    t_shade = _solve_steady_state_rail_temp_c(air_c, rad_wm2, wind_ms, shaded=True)
    stress_mpa = compute_ideal_axial_stress_mpa(t_sun, t_neutral_c=t_n)

    return RailThermalEstimate(
        t_rail_est_sun_c=round(t_sun, 2),
        t_rail_est_shade_c=round(t_shade, 2),
        t_neutral_assumed_c=round(t_n, 2),
        ideal_thermal_stress_mpa=stress_mpa,
        provenance="MODELED",
    )
