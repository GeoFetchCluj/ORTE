/**
 * Client-side mirror of P2's idealized CWR axial stress (pipeline/rail_physics.py,
 * D-31 / D-35 sign-off) so the T_n slider can recompute stress live without a round trip.
 *
 *   sigma = -E * alpha * (T_rail - T_n)      E = 210 000 MPa, alpha = 1.15e-5 /°C
 *         = -2.415 MPa/°C * (T_rail - T_n)   (negative = compression)
 *
 * Output is MODELED, never a certified operational value.
 */
export const STEEL_YOUNG_MODULUS_MPA = 210_000;
export const STEEL_THERMAL_EXPANSION_PER_C = 1.15e-5;
export const STRESS_MPA_PER_C = STEEL_YOUNG_MODULUS_MPA * STEEL_THERMAL_EXPANSION_PER_C; // 2.415

export const T_NEUTRAL_MIN_C = 15;
export const T_NEUTRAL_MAX_C = 35;
export const T_NEUTRAL_DEFAULT_C = 25;

/** AGIFER Sîrca–Podu Iloaiei (29 June 2022): buckling at 46 °C after recent track works. */
export const AGIFER_BUCKLING_REFERENCE_C = 46;
/** CFR summer heat measure trigger (24 June 2025) — not an absolute buckling threshold. */
export const CFR_HEAT_MEASURE_C = 50;

export function idealAxialStressMpa(tRailC: number, tNeutralC: number): number {
  const s = -STRESS_MPA_PER_C * (tRailC - tNeutralC);
  return Object.is(s, -0) ? 0 : s;
}

export function clampNeutral(tNeutralC: number): number {
  return Math.min(T_NEUTRAL_MAX_C, Math.max(T_NEUTRAL_MIN_C, tNeutralC));
}
