/**
 * D-83 any-train linked simulator (pure, unit-tested).
 *
 * Step 1 · Speed-cap What-If (`POST /simulations/what-if`): the travel-time cost of a HYPOTHETICAL
 * scenario cap for ANY train over a stretch (the next ~15 km ahead of it, the corridor's modeled
 * rail ≥ 46 °C segments, or a custom distance).
 * Step 2 · Single-track knock-on (`POST /simulations/des`): the same train, the same cap and, by
 * default, Step 1's added delay as its lateness, meeting an opposing train at a passing siding.
 *
 * Every output is HYPOTHETICAL: a scenario cap for delay sensitivity, never an operational speed
 * order (Guardrail 3). Nothing here averages or fuses hazard units (Guardrail 4).
 */
import { AGIFER_BUCKLING_REFERENCE_C } from "./physics";
import { orderSegments, type ProfileRow } from "./profile";
import { DES_DEFAULT_REQUEST, localWhatIf } from "./simulators";
import type { DesSimulationRequest, RailSegment, WhatIfRequest } from "../types/contracts";

/** CFR published June 24, 2025 summer heat-measure reference (not a physical buckling floor). */
export const CFR_HEAT_REFERENCE_C = 50;

export interface FlagshipSimTrain {
  train_number: string;
  corridor_id: "M300" | "M800" | "M500";
  label: string;
  /** Sensible opposing train for the single-track crossing. */
  opposing: string;
}

/** The three anchor trains of the deep 100 m corridors. */
export const FLAGSHIP_SIM_TRAINS: FlagshipSimTrain[] = [
  { train_number: "IRN 473", corridor_id: "M300", label: "IRN 473 · M300", opposing: "R 3002" },
  { train_number: "IR 1581", corridor_id: "M800", label: "IR 1581 · M800", opposing: "IR 1582" },
  { train_number: "IR 1661", corridor_id: "M500", label: "IR 1661 · M500", opposing: "IR 1662" },
];
export const DEFAULT_SIM_TRAIN = FLAGSHIP_SIM_TRAINS[0].train_number;

/** Realistic line speed pre-fill: the M800 București–Constanța main line runs at 160 km/h. */
export const CORRIDOR_BASELINE_KMH: Readonly<Record<string, number>> = { M800: 160 };
export const DEFAULT_BASELINE_KMH = 100;
export const SIM_CAP_CHOICES = [40, 60, 80] as const;
export const DEFAULT_SIM_CAP_KMH = 60;
export const DEFAULT_CUSTOM_KM = 10;
/** The Demo Day knock-on: cap + 10 min late. */
export const CANONICAL_DES_DELAY_MIN = 10;

export const baselineSpeedFor = (corridorId: string | null | undefined) =>
  (corridorId ? CORRIDOR_BASELINE_KMH[corridorId] : undefined) ?? DEFAULT_BASELINE_KMH;

export const flagshipCorridor = (trainNumber: string) =>
  FLAGSHIP_SIM_TRAINS.find((f) => f.train_number === trainNumber)?.corridor_id ?? null;

/**
 * Opposing train for the crossing: the flagship pairing, else the same-category train number of the
 * opposite parity (CFR numbers the two directions odd / even: IR 1581 ↔ IR 1582).
 */
export function defaultOpposingTrain(trainNumber: string): string {
  const flag = FLAGSHIP_SIM_TRAINS.find((f) => f.train_number === trainNumber);
  if (flag) return flag.opposing;
  const m = /^(.*?)(\d+)$/.exec(trainNumber.trim());
  if (!m) return DES_DEFAULT_REQUEST.train_b_id;
  const n = Number(m[2]);
  const other = n % 2 === 1 ? n + 1 : Math.max(1, n - 1);
  const candidate = `${m[1]}${other}`;
  return candidate === trainNumber ? DES_DEFAULT_REQUEST.train_b_id : candidate;
}

// --- Step 1 stretches -------------------------------------------------------------------------------

export type StretchMode = "AHEAD" | "HOT46" | "CUSTOM" | "PRESET";

export interface StretchSegment {
  segment_id: string;
  length_km: number;
  /** The segment's own line-speed baseline (km/h). */
  baseline_kmh: number;
}

export interface SegmentStretch {
  corridor_id: string;
  segments: StretchSegment[];
  km: number;
  /** Peak MODELED UIC 60 full-sun rail temperature on this stretch (never satellite LST). */
  peakRailSunC?: number | null;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;
const round1 = (v: number) => Math.round(v * 10) / 10;

function peakRailOn(segments: ReadonlyArray<{ segment_id: string }>, rows?: ReadonlyMap<string, ProfileRow>): number | null {
  if (!rows) return null;
  let peak: number | null = null;
  for (const s of segments) {
    const t = rows.get(s.segment_id)?.railSun;
    if (t != null && Number.isFinite(t) && (peak === null || t > peak)) peak = t;
  }
  return peak === null ? null : round1(peak);
}

export function toStretch(
  corridorId: string,
  segments: RailSegment[],
  rows?: ReadonlyMap<string, ProfileRow>,
): SegmentStretch | null {
  const list = segments
    .map((s) => ({
      segment_id: s.segment_id,
      length_km: round3((s.geom_dist_end_m - s.geom_dist_start_m) / 1000),
      baseline_kmh: s.line_speed_baseline_kmh,
    }))
    .filter((s) => s.length_km > 0 && s.baseline_kmh > 0);
  if (!list.length) return null;
  return {
    corridor_id: corridorId,
    segments: list,
    km: round3(list.reduce((a, s) => a + s.length_km, 0)),
    peakRailSunC: peakRailOn(list, rows),
  };
}

/** Corridor segments whose MODELED full-sun rail temperature reaches the AGIFER 46 °C reference. */
export function hotStretch(corridorId: string, segments: RailSegment[], rows: ReadonlyMap<string, ProfileRow>): SegmentStretch | null {
  const hot = orderSegments(segments).filter((s) => {
    const r = rows.get(s.segment_id);
    return r?.railSun != null && r.railSun >= AGIFER_BUCKLING_REFERENCE_C;
  });
  return toStretch(corridorId, hot, rows);
}

export interface WhatIfForm {
  baseline_kmh: number;
  cap_kmh: number;
  custom_km: number;
}

/**
 * Segment stretches run each segment at its own line speed (cap never above it); a custom distance
 * runs at the train's pre-filled baseline. `customSegmentId` labels the custom stretch.
 */
export function buildWhatIfRequest(
  trainNumber: string,
  stretch: SegmentStretch | null,
  form: WhatIfForm,
  customSegmentId: string,
): WhatIfRequest {
  if (stretch) {
    return {
      train_number: trainNumber,
      restrictions: stretch.segments.map((s) => ({
        segment_id: s.segment_id,
        length_km: s.length_km,
        baseline_speed_kmh: s.baseline_kmh,
        capped_speed_kmh: Math.min(form.cap_kmh, s.baseline_kmh),
      })),
    };
  }
  return {
    train_number: trainNumber,
    restrictions: [
      {
        segment_id: customSegmentId,
        length_km: form.custom_km,
        baseline_speed_kmh: form.baseline_kmh,
        capped_speed_kmh: form.cap_kmh,
      },
    ],
  };
}

/** A D-76 lookahead preset as a Step 1 stretch (its own segment lengths and line speeds). */
export function presetStretch(req: WhatIfRequest, rows?: ReadonlyMap<string, ProfileRow>): SegmentStretch | null {
  if (!req.restrictions.length) return null;
  const segments = req.restrictions.map((r) => ({ segment_id: r.segment_id, length_km: r.length_km, baseline_kmh: r.baseline_speed_kmh }));
  const corridor = /^(M\d{3})_SEG_/.exec(segments[0].segment_id)?.[1] ?? "";
  return {
    corridor_id: corridor,
    segments,
    km: round3(segments.reduce((a, s) => a + s.length_km, 0)),
    peakRailSunC: peakRailOn(segments, rows),
  };
}

/** First stretch available for a newly picked train: ahead, then hot, then a custom distance. */
export function defaultStretchMode(ahead: SegmentStretch | null, hot: SegmentStretch | null): StretchMode {
  return ahead ? "AHEAD" : hot ? "HOT46" : "CUSTOM";
}

// --- D-84 non-binding reference scenario cap & delay trade-off strip (HYPOTHETICAL) ----------------

export type ReferenceCapTier = "UNMODELED" | "NORMAL" | "AGIFER_WATCH" | "CFR_HEAT";

export interface ReferenceCapSuggestion {
  tier: ReferenceCapTier;
  /** Non-binding HYPOTHETICAL scenario cap to test (never auto-applied, never an operational order). */
  suggestedCapKmh: number | null;
  peakRailSunC: number | null;
  effectiveBaselineKmh: number;
  badge: string;
  headline: string;
  rationale: string;
}

export interface CapComparisonRow {
  capKmh: number;
  baselineMin: number;
  scenarioMin: number;
  addedDelayMin: number;
  isSuggested: boolean;
}

const round10 = (v: number) => Math.round(v / 10) * 10;

/** Effective line speed (km/h) for a stretch (harmonic mean weighted by length, rounded to 10 km/h). */
export function effectiveBaselineKmh(stretch: SegmentStretch | null, fallbackBaselineKmh: number): number {
  const safeFallback = Math.max(10, Math.round(fallbackBaselineKmh));
  if (!stretch || !stretch.segments.length) return safeFallback;
  const totalHr = stretch.segments.reduce((a, s) => a + s.length_km / Math.max(1, s.baseline_kmh), 0);
  if (totalHr <= 0) return safeFallback;
  return Math.max(40, round10(stretch.km / totalHr));
}

/**
 * Non-binding HYPOTHETICAL reference scenario cap derived from peak MODELED UIC 60 full-sun rail
 * temperature and published Romanian summer references (AGIFER 46 °C Sîrca 2022; CFR 50 °C
 * 24 Jun 2025 −20 to −30 km/h practice). Strictly decision support — NEVER auto-selected and
 * NEVER an operational speed order (Guardrail 3 / EU Reg. 402/2013).
 */
export function suggestReferenceCap(
  peakRailSunC: number | null | undefined,
  baselineKmh: number,
): ReferenceCapSuggestion {
  const base = Math.max(40, round10(baselineKmh));
  if (peakRailSunC == null || !Number.isFinite(peakRailSunC)) {
    return {
      tier: "UNMODELED",
      suggestedCapKmh: null,
      peakRailSunC: null,
      effectiveBaselineKmh: base,
      badge: "Custom / off-corridor",
      headline: "No modeled rail temperature on this stretch",
      rationale: "Choose any hypothetical cap below (e.g. 80, 60, or 40 km/h) to test delay sensitivity.",
    };
  }
  const peak = round1(peakRailSunC);
  if (peak < AGIFER_BUCKLING_REFERENCE_C) {
    return {
      tier: "NORMAL",
      suggestedCapKmh: null,
      peakRailSunC: peak,
      effectiveBaselineKmh: base,
      badge: "Below 46 °C reference",
      headline: `Peak modeled rail ${peak.toFixed(1)} °C — no summer heat-cap trigger modeled`,
      rationale: `Below AGIFER's ${AGIFER_BUCKLING_REFERENCE_C} °C watch reference and CFR's ${CFR_HEAT_REFERENCE_C} °C summer threshold. You can still test any hypothetical cap manually.`,
    };
  }
  if (peak < CFR_HEAT_REFERENCE_C) {
    const cap = Math.min(base, Math.max(40, round10(base - 20)));
    return {
      tier: "AGIFER_WATCH",
      suggestedCapKmh: cap,
      peakRailSunC: peak,
      effectiveBaselineKmh: base,
      badge: `AGIFER ≥ ${AGIFER_BUCKLING_REFERENCE_C} °C watch`,
      headline: `Reference test cap: ${cap} km/h (peak modeled rail ${peak.toFixed(1)} °C)`,
      rationale: `AGIFER Sîrca–Podu Iloaiei (2022) recorded buckling at ${AGIFER_BUCKLING_REFERENCE_C} °C after recent track works. Non-binding −20 km/h scenario from ${base} km/h line speed.`,
    };
  }
  const cap = Math.min(base, Math.max(40, round10(base - 30)));
  return {
    tier: "CFR_HEAT",
    suggestedCapKmh: cap,
    peakRailSunC: peak,
    effectiveBaselineKmh: base,
    badge: `CFR ≥ ${CFR_HEAT_REFERENCE_C} °C heat reference`,
    headline: `Reference test cap: ${cap} km/h (peak modeled rail ${peak.toFixed(1)} °C)`,
    rationale: `CFR's 24 Jun 2025 summer measure lowers speeds by 20–30 km/h once rail reaches ≥ ${CFR_HEAT_REFERENCE_C} °C. Non-binding −30 km/h scenario from ${base} km/h line speed.`,
  };
}

/**
 * Pure local constant-speed lower-bound delay comparison across up to 4 candidate caps so the
 * dispatcher can compare the delay trade-off side by side before clicking a cap (HYPOTHETICAL).
 */
export function compareCapScenarios(
  trainNumber: string,
  stretch: SegmentStretch | null,
  form: WhatIfForm,
  customSegmentId: string,
  suggestedCapKmh?: number | null,
): CapComparisonRow[] {
  const maxBase = stretch
    ? Math.max(...stretch.segments.map((s) => s.baseline_kmh))
    : Math.max(1, form.baseline_kmh);
  const pool = maxBase >= 140 ? [120, 100, 80, 60] : [80, 70, 60, 40];
  const set = new Set<number>();
  if (suggestedCapKmh != null && suggestedCapKmh > 0 && suggestedCapKmh < maxBase) {
    set.add(suggestedCapKmh);
  }
  for (const c of pool) {
    if (c < maxBase && set.size < 4) set.add(c);
  }
  const caps = [...set].sort((a, b) => b - a);
  return caps.map((capKmh) => {
    const req = buildWhatIfRequest(trainNumber, stretch, { ...form, cap_kmh: capKmh }, customSegmentId);
    const out = localWhatIf(req);
    return {
      capKmh,
      baselineMin: out.baseline_travel_min,
      scenarioMin: out.scenario_travel_min,
      addedDelayMin: out.added_delay_min,
      isSuggested: suggestedCapKmh != null && capKmh === suggestedCapKmh,
    };
  });
}

// --- Step 2 auto-link ------------------------------------------------------------------------------

export type DesLinkMode = "SYNC" | "CANONICAL";

export interface Step1Link {
  train_number: string;
  baseline_kmh: number;
  cap_kmh: number;
  /** Step 1's HYPOTHETICAL added delay (null until Step 1 has run). */
  added_delay_min: number | null;
}

/**
 * Step 2 request: train A = Step 1's train, capped at Step 1's cap on a section run at the train's
 * baseline, late by Step 1's added delay (`SYNC`) or by the canonical Demo Day 10 min (`CANONICAL`).
 * Everything else (section, opposing offset, clearance) is kept from `base`.
 */
export function linkedDesRequest(
  base: DesSimulationRequest,
  step1: Step1Link,
  trainB: string,
  mode: DesLinkMode,
): DesSimulationRequest {
  const baseline = Math.min(200, Math.max(1, step1.baseline_kmh));
  return {
    ...base,
    train_a_id: step1.train_number,
    train_b_id: trainB,
    baseline_speed_kmh: baseline,
    train_a_capped_speed_kmh: Math.min(step1.cap_kmh, baseline),
    train_a_initial_delay_min: mode === "CANONICAL" ? CANONICAL_DES_DELAY_MIN : round1(Math.max(0, step1.added_delay_min ?? 0)),
  };
}
