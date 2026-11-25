/** Guided Demo Day story presets (keys 1 / 2 / 3). */
import { segNum } from "./schedule";
import type { SceneSummary } from "./thermal";

export const CLEAR_SCENE_ID = "LC09_L2SP_183029_20240709_02_T1";
export const CLOUDY_SCENE_ID = "LC09_L2SP_183029_20240725_02_T1";
export const HEATWAVE_SEGMENT_ID = "M300_SEG_116"; // Brazi → Crivina, first Brazi–Buftea segment
export const LANDSLIDE_SEGMENT_ID = "M300_SEG_017"; // Timișu de Sus → Predeal
/** Approximate Predeal–Timișu de Sus midpoint, used when that segment is not loaded (offline fixtures). */
export const LANDSLIDE_POINT: [number, number] = [25.583, 45.53];

export type StoryId = 1 | 2 | 3 | 4;

export const STORIES: { id: StoryId; label: string; hint: string }[] = [
  { id: 1, label: "Brazi–Buftea Heatwave", hint: "Clear 9 July 2024 scene · Brazi → Crivina segment" },
  { id: 2, label: "Cloud-Occluded Honesty", hint: "Cloudy 25 July 2024 scene · GRAY < 50 % segments" },
  { id: 3, label: "Predeal–Timișu Landslide", hint: "Predeal–Timișu de Sus · independent hazard layers" },
  { id: 4, label: "Jury Scoreboard", hint: "Deterministic KPIs with methodology footnotes" },
];

/** The wanted scene if loaded, else the clearest / cloudiest available scene. */
export function pickScene(scenes: SceneSummary[], wantedId: string, fallback: "clearest" | "cloudiest"): string | null {
  if (!scenes.length) return null;
  if (scenes.some((s) => s.scene_id === wantedId)) return wantedId;
  const ratio = (s: SceneSummary) => s.valid / Math.max(1, s.total);
  const sorted = [...scenes].sort((a, b) => ratio(a) - ratio(b));
  return (fallback === "clearest" ? sorted[sorted.length - 1] : sorted[0]).scene_id;
}

/** Segment ids within ±radius of a segment number (map context around a story target). */
export function neighbourhood(id: string, radius: number): string[] {
  const n = segNum(id);
  if (!Number.isFinite(n)) return [id];
  const out: string[] = [];
  for (let k = Math.max(1, n - radius); k <= n + radius; k++) out.push(`M300_SEG_${String(k).padStart(3, "0")}`);
  return out;
}
