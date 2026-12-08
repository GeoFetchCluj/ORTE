/**
 * D-76 Step 3B "Next 15 km Ahead of Train" dispatcher lookahead (pure, unit-tested).
 *
 * The corridor train's position comes from the D-76 fleet feed (MODELED timetable, OBSERVED live
 * GPS or HYPOTHETICAL replay). Its travel direction is read from its bearing against the local
 * corridor heading; the slice then walks ~15 km of OSM chainage ahead of it.
 * Every figure stays in its own unit and evidence kind (Guardrail 4: nothing is fused into a score).
 * The cap button only pre-fills a HYPOTHETICAL What-If scenario, never an operational order.
 */
import { countSignals, type LayerId, type LayerSignal } from "./hazards";
import { AGIFER_BUCKLING_REFERENCE_C, CFR_HEAT_MEASURE_C } from "./physics";
import type { ProfileRow } from "./profile";
import { orderSegments } from "./profile";
import type { NationalTrainPosition, RailSegment, WhatIfRequest } from "../types/contracts";

export const LOOKAHEAD_KM = 15;
export const SIM_CAP_KMH = 60;

export type Direction = 1 | -1;

const toRad = (d: number) => (d * Math.PI) / 180;

/** Initial great-circle bearing a → b in degrees [0, 360). */
export function bearingDeg(a: [number, number], b: [number, number]): number {
  const [lon1, lat1] = a.map(toRad);
  const [lon2, lat2] = b.map(toRad);
  const y = Math.sin(lon2 - lon1) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(lon2 - lon1);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const angleDiff = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

/**
 * +1 = towards the terminus (increasing chainage), −1 = towards the corridor origin. The local
 * corridor heading uses the neighbouring segment centres (robust to a short or reversed geometry).
 */
export function travelDirection(ordered: RailSegment[], idx: number, trainBearingDeg: number): Direction {
  const a = ordered[Math.max(0, idx - 1)];
  const b = ordered[Math.min(ordered.length - 1, idx + 1)];
  if (!a || !b || a === b) return 1;
  const heading = bearingDeg([a.center_lon, a.center_lat], [b.center_lon, b.center_lat]);
  return angleDiff(heading, trainBearingDeg) <= 90 ? 1 : -1;
}

export interface AheadSlice {
  direction: Direction;
  /** Train position (km of OSM chainage). */
  fromKm: number;
  /** End of the window (km), clamped at the corridor end. */
  toKm: number;
  /** Real length scanned (< 15 km near a terminus). */
  coveredKm: number;
  /** Segments in travel order, the train's own segment first. */
  segments: RailSegment[];
  reachesTerminus: boolean;
}

/**
 * Segments overlapping (pos, pos ± km] in travel order. `progressM` is metres into the train's
 * segment along increasing chainage (null = mid-segment).
 */
export function aheadSlice(
  segments: RailSegment[],
  segmentId: string,
  direction: Direction,
  progressM: number | null,
  km = LOOKAHEAD_KM,
): AheadSlice | null {
  const ordered = orderSegments(segments);
  const here = ordered.find((s) => s.segment_id === segmentId);
  if (!here || !ordered.length) return null;
  const len = here.geom_dist_end_m - here.geom_dist_start_m;
  const pos = here.geom_dist_start_m + Math.max(0, Math.min(len, progressM ?? len / 2));
  const start = ordered[0].geom_dist_start_m;
  const end = ordered[ordered.length - 1].geom_dist_end_m;
  const reach = km * 1000;
  const lo = direction === 1 ? pos : Math.max(start, pos - reach);
  const hi = direction === 1 ? Math.min(end, pos + reach) : pos;
  const inWindow = ordered.filter((s) => s.geom_dist_end_m > lo && s.geom_dist_start_m < hi && s.segment_id !== segmentId);
  const travelOrder = direction === 1 ? inWindow : [...inWindow].reverse();
  return {
    direction,
    fromKm: pos / 1000,
    toKm: (direction === 1 ? hi : lo) / 1000,
    coveredKm: (hi - lo) / 1000,
    // The train's own segment always leads, even when it sits exactly on a segment edge.
    segments: [here, ...travelOrder],
    reachesTerminus: direction === 1 ? hi >= end : lo <= start,
  };
}

export interface LookaheadStats {
  segmentCount: number;
  /** OBSERVED: hottest readable 100 m LST ahead (null if every segment is GRAY). */
  peakLst: { c: number; segment_id: string } | null;
  /** MODELED: hottest full-sun UIC 60 rail °C ahead. */
  peakRail: { c: number; segment_id: string } | null;
  /** MODELED rail ≥ 46 °C (AGIFER) / ≥ 50 °C (CFR). */
  railAtLeast46: string[];
  railAtLeast50: string[];
  /** OBSERVED coverage: < 50 % clear sky (GRAY) and no observation at all. */
  gray: string[];
  missing: string[];
  /** Independent hazard signals: segments with ≥ 2 active (null = not screened for this corridor). */
  multiHazard: string[] | null;
}

export function lookaheadStats(
  slice: AheadSlice,
  rows: ReadonlyMap<string, ProfileRow>,
  signals: ReadonlyMap<string, LayerSignal[]> | null,
  enabledLayers: LayerId[],
): LookaheadStats {
  const out: LookaheadStats = {
    segmentCount: slice.segments.length,
    peakLst: null,
    peakRail: null,
    railAtLeast46: [],
    railAtLeast50: [],
    gray: [],
    missing: [],
    multiHazard: signals ? [] : null,
  };
  for (const s of slice.segments) {
    const r = rows.get(s.segment_id);
    if (!r || r.status === "NO_OBSERVATION") out.missing.push(s.segment_id);
    else if (r.status === "INSUFFICIENT") out.gray.push(s.segment_id);
    if (r?.lst != null && (!out.peakLst || r.lst > out.peakLst.c)) out.peakLst = { c: r.lst, segment_id: s.segment_id };
    if (r?.railSun != null) {
      if (!out.peakRail || r.railSun > out.peakRail.c) out.peakRail = { c: r.railSun, segment_id: s.segment_id };
      if (r.railSun >= AGIFER_BUCKLING_REFERENCE_C) out.railAtLeast46.push(s.segment_id);
      if (r.railSun >= CFR_HEAT_MEASURE_C) out.railAtLeast50.push(s.segment_id);
    }
    if (signals && out.multiHazard) {
      const sig = signals.get(s.segment_id);
      if (sig && countSignals(sig, enabledLayers).active.length >= 2) out.multiHazard.push(s.segment_id);
    }
  }
  return out;
}

/**
 * HYPOTHETICAL What-If pre-fill: a 60 km/h scenario cap over the hot segments ahead (modeled rail
 * ≥ 46 °C), each at its own segment length and line-speed baseline. The cap never exceeds the
 * baseline. Null when no segment ahead reaches the reference.
 */
export function capAheadRequest(trainNumber: string, slice: AheadSlice, hotIds: string[], capKmh = SIM_CAP_KMH): WhatIfRequest | null {
  const hot = new Set(hotIds);
  const restrictions = slice.segments
    .filter((s) => hot.has(s.segment_id))
    .map((s) => ({
      segment_id: s.segment_id,
      length_km: Math.round(((s.geom_dist_end_m - s.geom_dist_start_m) / 1000) * 1000) / 1000,
      baseline_speed_kmh: s.line_speed_baseline_kmh,
      capped_speed_kmh: Math.min(capKmh, s.line_speed_baseline_kmh),
    }))
    .filter((r) => r.length_km > 0 && r.baseline_speed_kmh > 0);
  return restrictions.length ? { train_number: trainNumber, restrictions } : null;
}

/**
 * The corridor train the lookahead follows: the selected train if it is on this corridor, else an
 * anchor train, else any train with a known segment here.
 */
export function corridorTrain(
  trains: NationalTrainPosition[],
  corridorId: string,
  knownSegmentIds: ReadonlySet<string>,
  preferKey: string | null,
  keyOf: (t: NationalTrainPosition) => string,
): NationalTrainPosition | null {
  const here = trains.filter((t) => t.corridor_id === corridorId && t.segment_id !== null && knownSegmentIds.has(t.segment_id));
  return here.find((t) => keyOf(t) === preferKey) ?? here.find((t) => t.is_anchor_train) ?? here[0] ?? null;
}
