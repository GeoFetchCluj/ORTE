/** Guided Demo Day story presets (keys 1–5). */
import { segNum } from "./schedule";
import type { SceneSummary } from "./thermal";

export const CLEAR_SCENE_ID = "LC09_L2SP_183029_20240709_02_T1";
export const CLOUDY_SCENE_ID = "LC09_L2SP_183029_20240725_02_T1";
/** D-54 sub-pixel proof segment (Brazi): shares one 1 km S3 cell with M300_SEG_118. */
export const HEATWAVE_SEGMENT_ID = "M300_SEG_117";
export const LANDSLIDE_SEGMENT_ID = "M300_SEG_017"; // Timișu de Sus → Predeal
/** Approximate Predeal–Timișu de Sus midpoint, used when that segment is not loaded (offline fixtures). */
export const LANDSLIDE_POINT: [number, number] = [25.583, 45.53];

export type StoryId = 1 | 2 | 3 | 4 | 5;
export const SCOREBOARD_STORY: StoryId = 5;

/**
 * Demo Day case studies (keys 1–5). D-83: they live in the top bar's `Case Studies ▾` menu
 * (`menu` label); the primary navigation is National Map · M300 · M800 · M500 · Metrics & Audit.
 */
export const STORIES: { id: StoryId; label: string; short: string; menu: string; hint: string }[] = [
  { id: 1, label: "Romania overview", short: "Romania", menu: "Romania Overview", hint: "Whole rail network on the 1 km Sentinel-3 heat map (9 July 2024)" },
  { id: 2, label: "Brazi–Buftea heatwave", short: "Heatwave", menu: "Brazi–Buftea Heatwave (9 Jul 2024)", hint: "Clear 9 July 2024 Landsat 9 scene · 100 m corridor + neural sharpening" },
  { id: 3, label: "Cloud honesty", short: "Clouds", menu: "Cloud-Masked Honesty (25 Jul 2024)", hint: "Cloudy 25 July 2024 scene · < 50 % clear sky shows GRAY, never guessed" },
  { id: 4, label: "Predeal hazards", short: "Hazards", menu: "Predeal Multi-Hazard (May 2025)", hint: "Predeal–Timișu de Sus · independent hazard layers, counted not averaged" },
  { id: 5, label: "Jury scoreboard", short: "Scoreboard", menu: "Scoreboard & Verification", hint: "Deterministic KPIs with methodology notes" },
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
