/**
 * Pure, framework-free scientific display rules for the thermal map (AGENTS.md Guardrail 1).
 * Covered by src/__tests__/guardrails.test.ts.
 */
import type { SegmentThermalObservation, ThermalSensor } from "../types/contracts";

export const COVERAGE_THRESHOLD_PCT = 50.0;
export const INSUFFICIENT_GRAY = "#9CA3AF";
export const INSUFFICIENT_LABEL = "Insufficient Data";
export const NO_OBSERVATION_COLOR = "#E5E7EB";

/**
 * Single-hue (orange) sequential ramp for corridor LST, light -> dark. No grays, so it
 * never collides with the GRAY Insufficient Data state (which is also dashed).
 * Fixed absolute stops so both scenes share one legend; scenes are still shown one at a time.
 */
export const LST_RAMP: ReadonlyArray<readonly [number, string]> = [
  [22, "#F8C79A"],
  [29, "#F4A261"],
  [36, "#EB6834"],
  [43, "#C2410C"],
  [50, "#7C2D12"],
];

export type SegmentThermalStatus = "VALID" | "INSUFFICIENT" | "NO_OBSERVATION";

/** `< 50 %` valid coverage OR missing LST is always GRAY — never interpolated. */
export function thermalStatus(obs: SegmentThermalObservation | undefined): SegmentThermalStatus {
  if (!obs) return "NO_OBSERVATION";
  if (obs.valid_coverage_pct < COVERAGE_THRESHOLD_PCT || obs.lst_median_c === null) {
    return "INSUFFICIENT";
  }
  return "VALID";
}

/** LST shown to users; null whenever the segment is not VALID (no fabricated values). */
export function displayLst(obs: SegmentThermalObservation | undefined): number | null {
  return thermalStatus(obs) === "VALID" ? (obs!.lst_median_c as number) : null;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Ramp color for a VALID LST value (clamped to the ramp ends). */
export function lstColor(lstC: number): string {
  const first = LST_RAMP[0];
  const last = LST_RAMP[LST_RAMP.length - 1];
  if (lstC <= first[0]) return first[1];
  if (lstC >= last[0]) return last[1];
  for (let i = 1; i < LST_RAMP.length; i++) {
    const [t1, c1] = LST_RAMP[i];
    if (lstC <= t1) {
      const [t0, c0] = LST_RAMP[i - 1];
      const f = (lstC - t0) / (t1 - t0);
      const a = hexToRgb(c0);
      const b = hexToRgb(c1);
      const mix = a.map((v, k) => Math.round(v + (b[k] - v) * f));
      return `#${mix.map((v) => v.toString(16).padStart(2, "0")).join("")}`.toUpperCase();
    }
  }
  return last[1];
}

export function segmentColor(obs: SegmentThermalObservation | undefined): string {
  const status = thermalStatus(obs);
  if (status === "NO_OBSERVATION") return NO_OBSERVATION_COLOR;
  if (status === "INSUFFICIENT") return INSUFFICIENT_GRAY;
  return lstColor(obs!.lst_median_c as number);
}

/** Landsat 9 TIRS-2 is ALWAYS 100 m native (delivered on a 30 m grid) — never "30 m". */
export function formatThermalResolution(sensor: ThermalSensor, nativeResolutionM: number): string {
  if (sensor === "LANDSAT9_TIRS2") return "100 m native (30 m grid)";
  return `${nativeResolutionM} m native`;
}

export const SENSOR_LABEL: Record<ThermalSensor, string> = {
  LANDSAT9_TIRS2: "Landsat 9 TIRS-2 (C2 L2SP ST_B10)",
  SENTINEL3_SLSTR: "Sentinel-3 SLSTR L2 LST",
  ECOSTRESS: "ECOSTRESS",
};

export interface SceneSummary {
  scene_id: string;
  acq_time_utc: string;
  source_sensor: ThermalSensor;
  pass_type: SegmentThermalObservation["pass_type"];
  total: number;
  valid: number;
}

/**
 * Group observations by scene. Each scene is displayed on its own — observations are
 * never aggregated or ranked across scenes. Sorted by acquisition time.
 */
export function summarizeScenes(observations: SegmentThermalObservation[]): SceneSummary[] {
  const byScene = new Map<string, SceneSummary>();
  for (const o of observations) {
    let s = byScene.get(o.scene_id);
    if (!s) {
      s = {
        scene_id: o.scene_id,
        acq_time_utc: o.acq_time_utc,
        source_sensor: o.source_sensor,
        pass_type: o.pass_type,
        total: 0,
        valid: 0,
      };
      byScene.set(o.scene_id, s);
    }
    s.total += 1;
    if (thermalStatus(o) === "VALID") s.valid += 1;
  }
  return [...byScene.values()].sort((a, b) => a.acq_time_utc.localeCompare(b.acq_time_utc));
}

/** Default scene = the one with the most VALID segments (the clear scene). */
export function defaultSceneId(scenes: SceneSummary[]): string | null {
  if (scenes.length === 0) return null;
  return scenes.reduce((best, s) => (s.valid > best.valid ? s : best)).scene_id;
}

/** Index one scene's observations by segment_id. */
export function indexScene(
  observations: SegmentThermalObservation[],
  sceneId: string | null,
): Map<string, SegmentThermalObservation> {
  const m = new Map<string, SegmentThermalObservation>();
  if (!sceneId) return m;
  for (const o of observations) if (o.scene_id === sceneId) m.set(o.segment_id, o);
  return m;
}

/**
 * Other segments of the SAME scene whose LST comes from the same 100 m native pixel group.
 * Groups are scene-specific (cloud masks differ per scene), so never match across scenes.
 */
export function sharedPixelNeighbors(
  sceneObs: Map<string, SegmentThermalObservation>,
  segmentId: string,
): string[] {
  const self = sceneObs.get(segmentId);
  if (!self) return [];
  const out: string[] = [];
  for (const o of sceneObs.values()) {
    if (o.segment_id !== segmentId && o.shared_pixel_group === self.shared_pixel_group) {
      out.push(o.segment_id);
    }
  }
  return out.sort();
}
