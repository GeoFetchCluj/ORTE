/**
 * D-58 multi-corridor 100 m views (M300, M800, M500). Pure + tested.
 *
 * - Every corridor has its own Landsat 9 scenes; a scene never leaks into another corridor.
 * - A corridor can be shown as ONE scene, or as an honest same-pass-type UNION of its
 *   scenes: each segment keeps the single observation (with its own scene ID and date) that
 *   has the most clear sky. Nothing is averaged, nothing is filled: a segment that is < 50 %
 *   clear in every scene stays GRAY with no value. DAY and NIGHT are never mixed.
 * - D-67: daily-pulled RECENT passes (`include_recent=true`) are listed as their own scenes only.
 *   They never enter a union, never become a default view and never feed the archive KPIs, so a
 *   December pass is never mixed with the Summer 2024 heatwave archive.
 * - D-74: the national snapshot (`9 Jul 2024 | Latest S3`) sets the EPOCH of the Micro view too.
 *   In the "archive" epoch nothing changes. In the "recent" epoch every corridor is coloured with
 *   its own recent pass only, so a July 2024 orange corridor never crosses a winter national map.
 */
import type { BoundsWgs84, RailSegment, SegmentThermalObservation } from "../types/contracts";
import { summarizeScenes, thermalStatus, type SceneSummary } from "./thermal";

export const CORRIDOR_IDS = ["M300", "M800", "M500"] as const;
export type CorridorId = (typeof CORRIDOR_IDS)[number];
export const DEFAULT_CORRIDOR: CorridorId = "M300";
/** Sentinel value of the scene selector for the per-segment union. */
export const UNION_VIEW = "UNION";
/** Opening a corridor lands in the 100 m view (MACRO_ZOOM_MAX is 8.5). */
export const CORRIDOR_OPEN_MIN_ZOOM = 9;

export const isCorridorId = (v: string | null | undefined): v is CorridorId =>
  !!v && (CORRIDOR_IDS as readonly string[]).includes(v);

/** The frozen heatwave archive is Summer 2024; any pass acquired from here on is a recent daily pull. */
export const RECENT_FROM_UTC = "2025-01-01T00:00:00Z";
export const isRecentAcq = (acqTimeUtc: string) => new Date(acqTimeUtc).getTime() >= Date.parse(RECENT_FROM_UTC);
export const isRecentObs = (o: { acq_time_utc: string }) => isRecentAcq(o.acq_time_utc);
export const archiveObservations = (observations: SegmentThermalObservation[]) => observations.filter((o) => !isRecentObs(o));
export const archiveScenes = (scenes: SceneSummary[]) => scenes.filter((s) => !isRecentObs(s));
export const recentScenes = (scenes: SceneSummary[]) => scenes.filter(isRecentObs);

const corridorOfSegment = (segmentId: string) => segmentId.replace(/_SEG_.*$/, "");

/** Observation's corridor (field when present, else the segment id prefix). */
export const obsCorridor = (o: SegmentThermalObservation): string =>
  (o as SegmentThermalObservation & { corridor_id?: string }).corridor_id ?? corridorOfSegment(o.segment_id);

export function corridorObservations(observations: SegmentThermalObservation[], corridorId: string): SegmentThermalObservation[] {
  return observations.filter((o) => obsCorridor(o) === corridorId);
}

/** The scenes that cover one corridor, counted on that corridor only. */
export function corridorScenes(observations: SegmentThermalObservation[], corridorId: string): SceneSummary[] {
  return summarizeScenes(corridorObservations(observations, corridorId));
}

const better = (a: SegmentThermalObservation, b: SegmentThermalObservation) => {
  const va = thermalStatus(a) === "VALID";
  const vb = thermalStatus(b) === "VALID";
  if (va !== vb) return va;
  if (a.valid_coverage_pct !== b.valid_coverage_pct) return a.valid_coverage_pct > b.valid_coverage_pct;
  return a.scene_id < b.scene_id; // deterministic tie-break
};

/**
 * Per-segment union of one corridor's ARCHIVE scenes of ONE pass type. Returns, for each segment,
 * one real observation, unchanged. Recent passes are left out (another season). Throws if asked
 * to mix DAY and NIGHT.
 */
export function unionIndex(observations: SegmentThermalObservation[], corridorId: string): Map<string, SegmentThermalObservation> {
  const rows = archiveObservations(corridorObservations(observations, corridorId));
  const passes = new Set(rows.map((o) => o.pass_type));
  if (passes.size > 1) throw new Error(`Refusing to mix ${[...passes].join(" and ")} passes in one view`);
  const out = new Map<string, SegmentThermalObservation>();
  for (const o of rows) {
    const cur = out.get(o.segment_id);
    if (!cur || better(o, cur)) out.set(o.segment_id, o);
  }
  return out;
}

/** One scene of one corridor, by segment. */
export function sceneIndex(
  observations: SegmentThermalObservation[],
  corridorId: string,
  sceneId: string,
): Map<string, SegmentThermalObservation> {
  const out = new Map<string, SegmentThermalObservation>();
  for (const o of observations) if (o.scene_id === sceneId && obsCorridor(o) === corridorId) out.set(o.segment_id, o);
  return out;
}

export function viewIndex(
  observations: SegmentThermalObservation[],
  corridorId: string,
  view: string | null,
): Map<string, SegmentThermalObservation> {
  if (!view) return new Map();
  return view === UNION_VIEW ? unionIndex(observations, corridorId) : sceneIndex(observations, corridorId, view);
}

/**
 * Default view, always from the Summer 2024 archive when it has scenes: M300 opens on its clear
 * scene (the stories depend on it); a corridor split across several Landsat tiles opens on its
 * union so the whole line is readable. A recent pass is only the default when nothing else exists.
 */
export function defaultView(corridorId: string, scenes: SceneSummary[]): string | null {
  if (!scenes.length) return null;
  const archive = archiveScenes(scenes);
  if (corridorId !== DEFAULT_CORRIDOR && archive.length > 1) return UNION_VIEW;
  const pool = archive.length ? archive : scenes;
  return pool.reduce((best, s) => (s.valid / Math.max(1, s.total) > best.valid / Math.max(1, best.total) ? s : best)).scene_id;
}

/** A view is valid for a corridor if it is one of its scenes, or the union of >1 archive scenes. */
export const isValidView = (view: string | null, scenes: SceneSummary[]) =>
  view !== null && (view === UNION_VIEW ? archiveScenes(scenes).length > 1 : scenes.some((s) => s.scene_id === view));

// --- D-74 epochs ---------------------------------------------------------------------------------

/** Which season the map shows: the frozen Summer 2024 archive or the daily-pulled recent passes. */
export type ViewEpoch = "archive" | "recent";
export const epochOfAcq = (acqTimeUtc: string): ViewEpoch => (isRecentAcq(acqTimeUtc) ? "recent" : "archive");

const clearShare = (s: SceneSummary) => s.valid / Math.max(1, s.total);
const newer = (a: SceneSummary, b: SceneSummary) => Date.parse(a.acq_time_utc) > Date.parse(b.acq_time_utc);

/**
 * Default view of a corridor in an epoch. "archive" is exactly `defaultView`. "recent" opens on the
 * newest recent pass that is at least half clear, else the clearest recent pass (newest on a tie),
 * and is `null` when the corridor has no recent pass: no value is honest, July 2024 is not.
 */
export function defaultViewForEpoch(corridorId: string, scenes: SceneSummary[], epoch: ViewEpoch = "archive"): string | null {
  if (epoch === "archive") return defaultView(corridorId, scenes);
  const recent = recentScenes(scenes);
  if (!recent.length) return null;
  const halfClear = recent.filter((s) => clearShare(s) >= 0.5);
  if (halfClear.length) return halfClear.reduce((best, s) => (newer(s, best) ? s : best)).scene_id;
  return recent.reduce((best, s) =>
    clearShare(s) > clearShare(best) || (clearShare(s) === clearShare(best) && newer(s, best)) ? s : best,
  ).scene_id;
}

/** In the recent epoch only a recent pass is a valid view; the archive epoch keeps `isValidView`. */
export const isValidViewForEpoch = (view: string | null, scenes: SceneSummary[], epoch: ViewEpoch) =>
  epoch === "archive" ? isValidView(view, scenes) : view !== null && recentScenes(scenes).some((s) => s.scene_id === view);

/** Epoch of a selector value: the union is archive-only; `null` for no view or an unknown scene. */
export function viewEpoch(view: string | null, scenes: SceneSummary[]): ViewEpoch | null {
  if (view === null) return null;
  if (view === UNION_VIEW) return "archive";
  const s = scenes.find((x) => x.scene_id === view);
  return s ? epochOfAcq(s.acq_time_utc) : null;
}

/**
 * National snapshot after a manual Micro scene pick: a recent pass switches to "recent" (only when
 * the recent national snapshot is available), an archive scene or the union back to "archive".
 */
export function epochForScenePick(
  view: string | null,
  scenes: SceneSummary[],
  current: ViewEpoch,
  recentAvailable: boolean,
): ViewEpoch {
  const ep = viewEpoch(view, scenes);
  if (ep === null || (ep === "recent" && !recentAvailable)) return current;
  return ep;
}

/** A selected card (segment observation or national stretch) from the other epoch is stale. */
export const belongsToOtherEpoch = (o: { acq_time_utc?: string | null } | null | undefined, epoch: ViewEpoch) =>
  !!o?.acq_time_utc && epochOfAcq(o.acq_time_utc) !== epoch;

export interface ViewSummary {
  valid: number;
  total: number;
  sceneIds: string[];
  dates: string[];
  sameDay: boolean;
}

export function summarizeView(index: Map<string, SegmentThermalObservation>): ViewSummary {
  let valid = 0;
  const scenes = new Map<string, string>();
  for (const o of index.values()) {
    if (thermalStatus(o) === "VALID") valid += 1;
    scenes.set(o.scene_id, o.acq_time_utc.slice(0, 10));
  }
  const sceneIds = [...scenes.keys()].sort();
  const dates = [...new Set(scenes.values())].sort();
  return { valid, total: index.size, sceneIds, dates, sameDay: dates.length <= 1 };
}

/** Selector label for the union option, e.g. "2024-08-19 same-pass mosaic · 198/200 clear". */
export function unionLabel(scenes: SceneSummary[], v: ViewSummary): string {
  const dates = [...new Set(archiveScenes(scenes).map((s) => s.acq_time_utc.slice(0, 10)))].sort();
  const what = dates.length === 1 ? `${dates[0]} same-pass mosaic` : `Clearest per segment · ${dates.join(" + ")}`;
  return `${what} · ${v.valid}/${v.total} clear`;
}

/**
 * Map colouring: the active corridor uses the selected view; every other corridor uses its
 * own default view for the epoch, so all 100 m lines are coloured with their own scenes.
 * D-74: in the "recent" epoch only recent rows are drawn (a stale archive active view draws
 * nothing), so the Summer 2024 heatwave never leaks onto a recent map.
 */
export function mapIndex(
  observations: SegmentThermalObservation[],
  activeCorridor: string,
  activeView: string | null,
  epoch: ViewEpoch = "archive",
): Map<string, SegmentThermalObservation> {
  const out = new Map<string, SegmentThermalObservation>();
  const ids = new Set(observations.map(obsCorridor));
  for (const c of ids) {
    const view = c === activeCorridor ? activeView : defaultViewForEpoch(c, corridorScenes(observations, c), epoch);
    for (const [k, o] of viewIndex(observations, c, view)) if (epoch === "archive" || isRecentObs(o)) out.set(k, o);
  }
  return out;
}

// --- callouts ----------------------------------------------------------------------------------

export type CalloutSide = "left" | "right" | "top";

/**
 * Where each corridor's callout sits: on its OWN section (M300 and M500 share the București–
 * Brazi track), with the pill on the side away from the other callouts.
 *   M300 → Predeal–Câmpina (pill to the west), M500 → Buzău–Focșani (pill to the east),
 *   M800 → Fetești–Constanța (pill below).
 */
export const CALLOUT_PLACEMENT: Record<CorridorId, { fraction: number; anchor: CalloutSide }> = {
  M300: { fraction: 0.4, anchor: "right" },
  M500: { fraction: 0.8, anchor: "left" },
  M800: { fraction: 0.75, anchor: "top" },
};
/** Gap between the anchor point and the pill (room for the pointer). */
export const CALLOUT_GAP_PX = 9;

export interface CalloutSpot {
  lngLat: [number, number];
  anchor: CalloutSide | "bottom";
  offset: [number, number];
}

export function calloutSpot(corridorId: string, bounds: BoundsWgs84, segments: RailSegment[]): CalloutSpot {
  const place = isCorridorId(corridorId) ? CALLOUT_PLACEMENT[corridorId] : null;
  const own = segments.filter((s) => s.corridor_id === corridorId).sort((a, b) => a.geom_dist_start_m - b.geom_dist_start_m);
  if (!place || !own.length) {
    return { lngLat: [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2], anchor: "bottom", offset: [0, -CALLOUT_GAP_PX] };
  }
  const s = own[Math.min(own.length - 1, Math.floor(place.fraction * own.length))];
  const g = CALLOUT_GAP_PX;
  const offset: [number, number] = place.anchor === "right" ? [-g, 0] : place.anchor === "left" ? [g, 0] : [0, g];
  return { lngLat: [s.center_lon, s.center_lat], anchor: place.anchor, offset };
}

/** Web-Mercator pixel position at a zoom (for overlap checks). */
export function project([lon, lat]: [number, number], zoom: number): [number, number] {
  const scale = 512 * 2 ** zoom; // MapLibre uses 512 px tiles
  const x = ((lon + 180) / 360) * scale;
  const s = Math.sin((lat * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale;
  return [x, y];
}

/** Screen box [x0, y0, x1, y1] of a callout pill of the given size at a zoom. */
export function calloutBox(spot: CalloutSpot, zoom: number, size: [number, number]): [number, number, number, number] {
  const [x, y] = project(spot.lngLat, zoom);
  const [w, h] = size;
  const px = x + spot.offset[0];
  const py = y + spot.offset[1];
  switch (spot.anchor) {
    case "right":
      return [px - w, py - h / 2, px, py + h / 2];
    case "left":
      return [px, py - h / 2, px + w, py + h / 2];
    case "top":
      return [px - w / 2, py, px + w / 2, py + h];
    default:
      return [px - w / 2, py - h, px + w / 2, py];
  }
}

export const boxesOverlap = (a: number[], b: number[]) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** Camera target for opening a corridor: its middle segment (on the line, unlike a bbox centre). */
export function corridorFocus(corridorId: string, bounds: BoundsWgs84, segments: RailSegment[]): [number, number] {
  const own = segments.filter((s) => s.corridor_id === corridorId).sort((a, b) => a.geom_dist_start_m - b.geom_dist_start_m);
  if (!own.length) return [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
  const s = own[Math.floor(own.length / 2)];
  return [s.center_lon, s.center_lat];
}
