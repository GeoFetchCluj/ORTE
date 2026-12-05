/**
 * HYPOTHETICAL simulators: request validation + deterministic LOCAL PREVIEW models used
 * only when internal_api is unreachable (offline Demo Day) or the P3 route is not merged yet.
 * Results are always labelled HYPOTHETICAL and carry the contract disclaimers.
 */
import {
  STANDARD_SAFETY_DISCLAIMER,
  type DesSimulationRequest,
  type DesSimulationResult,
  type DesTrainOutcome,
  type WhatIfRequest,
  type WhatIfResult,
} from "../types/contracts";

// ---------------------------------------------------------------------------------
// What-If speed cap (mirrors backend/simulator/what_if.py: constant-speed running,
// braking/acceleration not modeled => added delay is a transparent lower bound).
// ---------------------------------------------------------------------------------

export const CANONICAL_WHAT_IF = { length_km: 10, baseline_speed_kmh: 100, capped_speed_kmh: 60 } as const;

export function validateWhatIf(req: WhatIfRequest): string | null {
  if (!req.train_number.trim()) return "Train number is required.";
  if (!req.restrictions.length) return "Add at least one restricted stretch.";
  for (const r of req.restrictions) {
    if (!(r.length_km > 0)) return "Length must be greater than 0 km.";
    if (!(r.baseline_speed_kmh > 0 && r.baseline_speed_kmh <= 200)) return "Baseline speed must be 1–200 km/h.";
    if (!(r.capped_speed_kmh > 0 && r.capped_speed_kmh <= 200)) return "Capped speed must be 1–200 km/h.";
    if (r.capped_speed_kmh > r.baseline_speed_kmh) return "The hypothetical cap cannot exceed the baseline speed.";
  }
  return null;
}

const travelMin = (km: number, kmh: number) => (km * 60) / kmh;

export function localWhatIf(req: WhatIfRequest): WhatIfResult {
  const baseline = req.restrictions.reduce((a, r) => a + travelMin(r.length_km, r.baseline_speed_kmh), 0);
  const scenario = req.restrictions.reduce((a, r) => a + travelMin(r.length_km, r.capped_speed_kmh), 0);
  return {
    train_number: req.train_number,
    total_restricted_km: req.restrictions.reduce((a, r) => a + r.length_km, 0),
    baseline_travel_min: baseline,
    scenario_travel_min: scenario,
    added_delay_min: Math.max(0, scenario - baseline),
    provenance: "HYPOTHETICAL",
    disclaimer: STANDARD_SAFETY_DISCLAIMER,
  };
}

// ---------------------------------------------------------------------------------
// Schematic single-track DES — faithful TypeScript port of P3's event-driven model
// (backend/simulator/single_track_des.py, DECISIONS.md D-37), used for the offline
// LOCAL PREVIEW and to draw the space-time diagram for live results.
//
//   S1 WEST TERMINAL ── section X ── S2 CROSSING LOOP ── section Y ── S3 EAST TERMINAL
//   Train A (capped) ──────────────────────────────────────────────────────▶
//   ◀────────────────────────────────────────────────────── Train B (baseline)
//
// Each section is `section_length_km` long and holds one train; opposing trains pass only
// at the loop. Sections are allocated first-come-first-served with `crossing_clearance_min`
// headway; exact ties go to the terminal-side train. The planned run (baseline, A at t=0,
// B ready at its offset) is the timetable; in the disturbed run A is capped at
// min(cap, baseline) and late by `train_a_initial_delay_min`, and nobody departs a station
// before its planned time.
// ---------------------------------------------------------------------------------

export const DES_DEFAULT_REQUEST: DesSimulationRequest = {
  train_a_id: "IRN 473",
  train_b_id: "R 3002",
  section_length_km: 10,
  baseline_speed_kmh: 100,
  train_a_capped_speed_kmh: 60,
  train_a_initial_delay_min: 0,
  train_b_scheduled_departure_offset_min: 6,
  crossing_clearance_min: 2,
};

export const DES_DISCLAIMER =
  "DIDACTIC SCHEMATIC MODEL (3 stations / 1 crossing loop / 2 opposing trains) illustrating " +
  "single-track delay propagation (DRR 2026: 7,600 of 10,615 km single track). " +
  "Not an operational dispatching engine.";

export function validateDes(req: DesSimulationRequest): string | null {
  if (!req.train_a_id.trim() || !req.train_b_id.trim()) return "Both train ids are required.";
  if (req.train_a_id.trim() === req.train_b_id.trim()) return "The two trains need different ids.";
  if (!(req.section_length_km > 0)) return "Section length must be greater than 0 km.";
  for (const v of [req.baseline_speed_kmh, req.train_a_capped_speed_kmh]) {
    if (!(v > 0 && v <= 200)) return "Speeds must be 1–200 km/h.";
  }
  for (const v of [req.train_a_initial_delay_min, req.train_b_scheduled_departure_offset_min, req.crossing_clearance_min]) {
    if (!(v >= 0) || !Number.isFinite(v)) return "Times must be 0 min or more.";
  }
  return null;
}

const EPS = 1e-9;
const ARRIVE = 0,
  REQUEST = 1;
type Pair = [number, number];

interface Spec {
  sections: Pair; // section indices in travel order (0 = X, 1 = Y)
  ready: number;
  run: Pair;
}
interface Trace {
  dep: Pair;
  arr: Pair;
  hold: Pair;
}

function simulate(specs: [Spec, Spec], clearance: number, notBefore?: [Pair, Pair]): [Trace, Trace] {
  const sections = [0, 1].map(() => ({ occupant: null as number | null, availableAt: -Infinity, waiting: [] as Pair[] }));
  const traces: [Trace, Trace] = [0, 1].map(() => ({ dep: [NaN, NaN], arr: [NaN, NaN], hold: [0, 0] })) as [Trace, Trace];
  const ready: [Pair, Pair] = [
    [specs[0].ready, NaN],
    [specs[1].ready, NaN],
  ];
  // key = (rounded time, kind, leg, train, seq): arrivals before requests; terminal (leg 0) wins ties.
  const queue: { key: number[]; kind: number; train: number; leg: number; t: number }[] = [];
  let seq = 0;
  const push = (t: number, kind: number, train: number, leg: number) => {
    queue.push({ key: [Math.round(t * 1e9) / 1e9, kind, leg, train, seq++], kind, train, leg, t });
  };
  const requestTime = (train: number, leg: number) => Math.max(ready[train][leg], notBefore ? notBefore[train][leg] : -Infinity);
  for (const i of [0, 1]) push(requestTime(i, 0), REQUEST, i, 0);

  let guard = 64;
  while (queue.length) {
    if (--guard < 0) throw new Error("single-track DES did not converge");
    queue.sort((a, b) => {
      for (let k = 0; k < a.key.length; k++) if (a.key[k] !== b.key[k]) return a.key[k] - b.key[k];
      return 0;
    });
    const ev = queue.shift()!;
    const spec = specs[ev.train];
    const section = sections[spec.sections[ev.leg]];
    if (ev.kind === ARRIVE) {
      traces[ev.train].arr[ev.leg] = ev.t;
      section.occupant = null;
      section.availableAt = ev.t + clearance;
      for (const [wt, wl] of section.waiting) push(section.availableAt, REQUEST, wt, wl);
      section.waiting = [];
      if (ev.leg === 0) {
        ready[ev.train][1] = ev.t;
        push(requestTime(ev.train, 1), REQUEST, ev.train, 1);
      }
      continue;
    }
    if (section.occupant !== null) {
      section.waiting.push([ev.train, ev.leg]);
      continue;
    }
    if (ev.t + EPS < section.availableAt) {
      push(section.availableAt, REQUEST, ev.train, ev.leg);
      continue;
    }
    section.occupant = ev.train;
    traces[ev.train].dep[ev.leg] = ev.t;
    traces[ev.train].hold[ev.leg] = Math.max(0, ev.t - ready[ev.train][ev.leg]);
    push(ev.t + spec.run[ev.leg], ARRIVE, ev.train, ev.leg);
  }
  return traces;
}

const runMin = (km: number, kmh: number) => (km * 60) / kmh;
const out = (v: number) => {
  const r = Math.round(v * 1e6) / 1e6;
  return Math.abs(r) < 1e-6 ? 0 : r;
};

function specsFor(req: DesSimulationRequest, disturbed: boolean): [Spec, Spec] {
  const base = runMin(req.section_length_km, req.baseline_speed_kmh);
  const aSpeed = disturbed ? Math.min(req.train_a_capped_speed_kmh, req.baseline_speed_kmh) : req.baseline_speed_kmh;
  const a = runMin(req.section_length_km, aSpeed);
  return [
    { sections: [0, 1], ready: disturbed ? req.train_a_initial_delay_min : 0, run: [a, a] },
    { sections: [1, 0], ready: req.train_b_scheduled_departure_offset_min, run: [base, base] },
  ];
}

/** Position (km from the West terminal) over time (min) for the space-time diagram. */
export interface DesTrajectory {
  train_id: string;
  direction: "EASTBOUND" | "WESTBOUND";
  points: { t: number; km: number }[];
  /** Time held at a station (origin or loop), drawn as a thick horizontal stroke. */
  waits: { from: number; to: number; km: number }[];
}

export interface DesRun {
  trajectories: { scheduled: DesTrajectory[]; simulated: DesTrajectory[] };
  result: DesSimulationResult;
  /** Minutes each train waits in the TIMETABLE itself (planned crossing), per train. */
  plannedWaitMin: [number, number];
}

function trajectory(req: DesSimulationRequest, idx: 0 | 1, tr: Trace): DesTrajectory {
  const L = req.section_length_km;
  const kms = idx === 0 ? [0, L, 2 * L] : [2 * L, L, 0];
  const waits = [0, 1]
    .filter((leg) => tr.hold[leg] > EPS)
    .map((leg) => ({ from: tr.dep[leg] - tr.hold[leg], to: tr.dep[leg], km: kms[leg] }));
  const start = tr.dep[0] - tr.hold[0];
  return {
    train_id: idx === 0 ? req.train_a_id : req.train_b_id,
    direction: idx === 0 ? "EASTBOUND" : "WESTBOUND",
    points: [
      { t: start, km: kms[0] },
      { t: tr.dep[0], km: kms[0] },
      { t: tr.arr[0], km: kms[1] },
      { t: tr.dep[1], km: kms[1] },
      { t: tr.arr[1], km: kms[2] },
    ],
    waits,
  };
}

export function localDes(req: DesSimulationRequest): DesRun {
  const clearance = req.crossing_clearance_min;
  const plannedSpecs = specsFor(req, false);
  const planned = simulate(plannedSpecs, clearance);
  const notBefore: [Pair, Pair] = [
    [planned[0].dep[0], planned[0].dep[1]],
    [planned[1].dep[0], planned[1].dep[1]],
  ];
  const disturbedSpecs = specsFor(req, true);
  const disturbed = simulate(disturbedSpecs, clearance, notBefore);

  const primary: Pair = [
    req.train_a_initial_delay_min + disturbedSpecs[0].run[0] + disturbedSpecs[0].run[1] - (plannedSpecs[0].run[0] + plannedSpecs[0].run[1]),
    0,
  ];
  let holds = 0;
  let secondary = 0;
  const trains: DesTrainOutcome[] = ([0, 1] as const).map((i) => {
    const totalDelay = Math.max(0, disturbed[i].arr[1] - planned[i].arr[1]);
    secondary += Math.max(0, totalDelay - primary[i]);
    holds += disturbed[i].hold.filter((h) => h > EPS).length;
    return {
      train_id: i === 0 ? req.train_a_id : req.train_b_id,
      scheduled_arrival_min: out(planned[i].arr[1]),
      simulated_arrival_min: out(disturbed[i].arr[1]),
      crossing_wait_min: out(disturbed[i].hold[0] + disturbed[i].hold[1]),
      total_delay_min: out(totalDelay),
    };
  });

  return {
    plannedWaitMin: [out(planned[0].hold[0] + planned[0].hold[1]), out(planned[1].hold[0] + planned[1].hold[1])],
    trajectories: {
      scheduled: [trajectory(req, 0, planned[0]), trajectory(req, 1, planned[1])],
      simulated: [trajectory(req, 0, disturbed[0]), trajectory(req, 1, disturbed[1])],
    },
    result: {
      topology_label: "SCHEMATIC_SINGLE_TRACK_3STATIONS",
      conflicts_detected: holds,
      secondary_delay_min: out(secondary),
      trains,
      provenance: "HYPOTHETICAL",
      disclaimer: DES_DISCLAIMER,
    },
  };
}

/** True when a live P3 result matches the local reconstruction used to draw the diagram. */
export function desMatchesLocal(live: DesSimulationResult, local: DesSimulationResult): boolean {
  if (live.trains.length !== local.trains.length) return false;
  return live.trains.every((t, i) => {
    const l = local.trains[i];
    return (
      Math.abs(t.simulated_arrival_min - l.simulated_arrival_min) < 0.05 &&
      Math.abs(t.scheduled_arrival_min - l.scheduled_arrival_min) < 0.05
    );
  });
}

const f1 = (n: number) => (Math.abs(n) < 0.05 ? 0 : n).toFixed(1);

/**
 * Split each train's total station wait into the planned crossing wait (in the timetable)
 * and the extra knock-on hold the scenario adds on top. Never negative.
 */
export function splitWaits(result: DesSimulationResult, plannedWaitMin: [number, number]) {
  return result.trains.map((t, i) => {
    const planned = plannedWaitMin[i] ?? 0;
    return { train_id: t.train_id, planned, extra: Math.max(0, t.crossing_wait_min - planned) };
  });
}

/**
 * One plain-English sentence above the space-time diagram. Built only from the result's
 * own numbers; says "hypothetical" implicitly via the card, never an operational order.
 */
export function desTakeaway(req: DesSimulationRequest, result: DesSimulationResult, plannedWaitMin: [number, number]): {
  tone: "cascade" | "absorbed" | "none";
  text: string;
} {
  const [a, b] = result.trains;
  const capped = req.train_a_capped_speed_kmh < req.baseline_speed_kmh;
  const what = [
    capped ? `capped at ${req.train_a_capped_speed_kmh} km/h` : null,
    req.train_a_initial_delay_min > 0 ? `${f1(req.train_a_initial_delay_min)} min late` : null,
  ]
    .filter(Boolean)
    .join(" and ");
  if (b && b.total_delay_min >= 0.05) {
    return {
      tone: "cascade",
      text: `Knock-on cascade: ${a.train_id}${what ? ` (${what})` : ""} delays opposing train ${b.train_id} by +${f1(b.total_delay_min)} min at the passing siding.`,
    };
  }
  if (a && a.total_delay_min >= 0.05) {
    const planned = plannedWaitMin[0] ?? 0;
    return {
      tone: "absorbed",
      text:
        `No knock-on delay: ${b?.train_id ?? "the opposing train"} keeps its timetable. ` +
        (planned > 0
          ? `${a.train_id}'s planned ${f1(planned)} min wait at the passing siding absorbs part of the cap; it arrives +${f1(a.total_delay_min)} min late.`
          : `${a.train_id} arrives +${f1(a.total_delay_min)} min late.`),
    };
  }
  return {
    tone: "none",
    text: `No delay: both trains keep their timetable${plannedWaitMin[0] > 0 ? `, ${a.train_id} takes its normal ${f1(plannedWaitMin[0])} min scheduled pass at the siding` : ""}.`,
  };
}
