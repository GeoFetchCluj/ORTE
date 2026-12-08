/**
 * D-76 Step 3B along-track corridor profile: km-by-km rows for the SVG cross-section.
 *
 * Guardrail 1: observed LST comes only through `displayLst` (null below 50 % clear sky, even if a
 * bad payload carries a value). The LST line is drawn as flat 1 km steps and BREAKS at every GRAY
 * or unobserved segment: a cloud gap is never bridged by a line or an interpolated value.
 * Guardrail 2: observed LST (OBSERVED) and the UIC 60 rail model (MODELED) stay separate series.
 */
import { AGIFER_BUCKLING_REFERENCE_C, CFR_HEAT_MEASURE_C } from "./physics";
import { displayLst, thermalStatus, type SegmentThermalStatus } from "./thermal";
import type { LiveRailStressSegment, RailSegment, SegmentThermalObservation } from "../types/contracts";

export type RailSource = "SCENE_WEATHER" | "TODAY_WEATHER";

export interface ProfileRow {
  segment_id: string;
  from_station: string;
  to_station: string;
  startKm: number;
  endKm: number;
  status: SegmentThermalStatus;
  /** OBSERVED 100 m LST; null unless ≥ 50 % clear sky. */
  lst: number | null;
  /** OBSERVED LST anomaly vs the scene's corridor median; null under cloud. */
  anomaly: number | null;
  /** MODELED UIC 60 full-sun steel rail °C (weather-driven: exists under cloud too). */
  railSun: number | null;
  railSource: RailSource | null;
  acqTimeUtc: string | null;
}

/** Corridor order: 0 km at the corridor origin → terminus (OSM geometric chainage). */
export const orderSegments = (segments: RailSegment[]) =>
  [...segments].sort((a, b) => a.geom_dist_start_m - b.geom_dist_start_m);

/**
 * One row per segment. When Today · Rail is on, `liveRail` (today's MODELED rows) replaces the
 * scene-weather rail model; observed LST always stays the archived scene.
 */
export function buildProfile(
  segments: RailSegment[],
  obs: ReadonlyMap<string, SegmentThermalObservation>,
  liveRail: ReadonlyMap<string, LiveRailStressSegment> | null,
): ProfileRow[] {
  return orderSegments(segments).map((s) => {
    const o = obs.get(s.segment_id);
    const status = thermalStatus(o);
    const today = liveRail?.get(s.segment_id);
    const railSun = liveRail ? (today?.t_rail_est_sun_c ?? null) : (o?.t_rail_est_sun_c ?? null);
    return {
      segment_id: s.segment_id,
      from_station: s.from_station,
      to_station: s.to_station,
      startKm: s.geom_dist_start_m / 1000,
      endKm: s.geom_dist_end_m / 1000,
      status,
      lst: displayLst(o),
      anomaly: status === "VALID" ? (o?.lst_anomaly_c ?? null) : null,
      railSun: Number.isFinite(railSun) ? railSun : null,
      railSource: railSun === null ? null : liveRail ? "TODAY_WEATHER" : "SCENE_WEATHER",
      acqTimeUtc: o?.acq_time_utc ?? null,
    };
  });
}

export const RAIL_REFERENCES = [
  { c: AGIFER_BUCKLING_REFERENCE_C, label: "AGIFER 46 °C", note: "Sîrca–Podu Iloaiei buckling, 29 Jun 2022" },
  { c: CFR_HEAT_MEASURE_C, label: "CFR 50 °C", note: "CFR summer heat measure, 24 Jun 2025" },
] as const;

/** °C axis that always shows both reference lines and every plotted value. */
export function profileDomain(rows: ProfileRow[]): [number, number] {
  const vals = rows.flatMap((r) => [r.lst, r.railSun]).filter((v): v is number => v !== null);
  const lo = Math.min(AGIFER_BUCKLING_REFERENCE_C - 16, ...vals);
  const hi = Math.max(CFR_HEAT_MEASURE_C + 4, ...vals);
  return [Math.floor((lo - 2) / 5) * 5, Math.ceil((hi + 1) / 5) * 5];
}

type Scale = (v: number) => number;

/**
 * Step path of a series. A row with no value ends the current run (`M` restarts after it), so a
 * gap is never crossed. Adjacent valued rows join with a vertical riser.
 */
export function stepPath(rows: ProfileRow[], pick: (r: ProfileRow) => number | null, x: Scale, y: Scale): string {
  let d = "";
  let open = false;
  let lastEnd = NaN;
  for (const r of rows) {
    const v = pick(r);
    if (v === null) {
      open = false;
      continue;
    }
    const contiguous = open && Math.abs(r.startKm - lastEnd) < 0.05;
    d += `${contiguous ? "L" : "M"}${x(r.startKm).toFixed(1)},${y(v).toFixed(1)}L${x(r.endKm).toFixed(1)},${y(v).toFixed(1)}`;
    open = true;
    lastEnd = r.endKm;
  }
  return d;
}

/** Contiguous GRAY (< 50 % clear sky) runs, merged, for the gap bands. */
export function grayBands(rows: ProfileRow[], status: SegmentThermalStatus = "INSUFFICIENT"): [number, number][] {
  const out: [number, number][] = [];
  for (const r of rows) {
    if (r.status !== status) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(r.startKm - last[1]) < 0.05) last[1] = r.endKm;
    else out.push([r.startKm, r.endKm]);
  }
  return out;
}

/** Row under a km position (hover / click on the chart). */
export function rowAtKm(rows: ProfileRow[], km: number): ProfileRow | null {
  if (!rows.length) return null;
  let best = rows[0];
  for (const r of rows) {
    if (km >= r.startKm && km < r.endKm) return r;
    const d = Math.min(Math.abs(km - r.startKm), Math.abs(km - r.endKm));
    const bd = Math.min(Math.abs(km - best.startKm), Math.abs(km - best.endKm));
    if (d < bd) best = r;
  }
  return best;
}

/** Train position along the corridor in km (segment start + metres into it, clamped to the segment). */
export function trainKm(segment: RailSegment, progressM: number | null): number {
  const len = segment.geom_dist_end_m - segment.geom_dist_start_m;
  const p = Math.max(0, Math.min(len, progressM ?? len / 2));
  return (segment.geom_dist_start_m + p) / 1000;
}
