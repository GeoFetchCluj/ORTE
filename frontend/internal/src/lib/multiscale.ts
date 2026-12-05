/**
 * D-46 / D-50 multi-scale map rules: one zoom threshold separates the national 1 km
 * Sentinel-3 overview from the 100 m native Landsat 9 corridor view. Pure + tested.
 */
import type { BoundsWgs84, CorridorCatalogEntry, RailSegment } from "../types/contracts";

/** Below this zoom the map is a national overview; at or above it, a corridor view. */
export const MACRO_ZOOM_MAX = 8.5;
/** Romania overview camera (story 1). */
export const ROMANIA_BOUNDS: BoundsWgs84 = [20.2, 43.6, 29.8, 48.3];
export const ROMANIA_ZOOM = 6.3;
/** Tight framing so Romania fills ~75–85 % of the map area (pills sit bottom-left). */
export const ROMANIA_FIT_PADDING = { top: 56, bottom: 96, left: 32, right: 32 } as const;
export const ROMANIA_FIT_MAX_ZOOM = 7.2;

export type ScaleMode = "MACRO" | "MICRO";

export const scaleMode = (zoom: number): ScaleMode => (zoom < MACRO_ZOOM_MAX ? "MACRO" : "MICRO");

/**
 * Text of the floating Scale & Provenance pill. Resolution claims are fixed per sensor
 * (Guardrail 1): Sentinel-3 is 1 km native, Landsat 9 is 100 m native on a 30 m grid.
 */
export function scalePill(mode: ScaleMode, corridorId: string | null): { scale: string; sensor: string; where: string } {
  return mode === "MACRO"
    ? { scale: "Macro", sensor: "Sentinel-3 1 km native", where: "All Romania" }
    : { scale: "Micro", sensor: "Landsat 9 100 m native (30 m grid)", where: corridorId ?? "Corridor" };
}

/**
 * Backdrop opacity per zoom: full in the macro view, faded out across the threshold so
 * the 1 km cells never sit under the 100 m segments when the corridor view is active.
 */
export function backdropOpacityExpression(maxOpacity = 0.82): unknown[] {
  return ["interpolate", ["linear"], ["zoom"], MACRO_ZOOM_MAX - 0.9, maxOpacity, MACRO_ZOOM_MAX, 0];
}

/** Image-source corners (top-left, top-right, bottom-right, bottom-left) from WGS84 bounds. */
export function imageCorners(b: BoundsWgs84): [[number, number], [number, number], [number, number], [number, number]] {
  const [w, s, e, n] = b;
  return [
    [w, n],
    [e, n],
    [e, s],
    [w, s],
  ];
}

export const boundsCenter = (b: BoundsWgs84): [number, number] => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];

/** Fit-bounds pair for MapLibre from WGS84 bounds. */
export const toLngLatBounds = (b: BoundsWgs84): [[number, number], [number, number]] => [
  [b[0], b[1]],
  [b[2], b[3]],
];

/**
 * Corridor catalog annotated with whether its 100 m segments are actually loaded. A
 * corridor listed by P3 but without segments (P2 Step 2B pending) is shown as such,
 * never drawn with invented geometry.
 */
export function corridorStatus(
  corridors: CorridorCatalogEntry[],
  segments: RailSegment[],
): (CorridorCatalogEntry & { loadedSegments: number })[] {
  const counts = new Map<string, number>();
  for (const s of segments) counts.set(s.corridor_id, (counts.get(s.corridor_id) ?? 0) + 1);
  return corridors.map((c) => ({ ...c, loadedSegments: counts.get(c.corridor_id) ?? 0 }));
}

/**
 * Colour stops of P2's committed 1 km PNG (pipeline/national_assets.py THERMAL_COLOR_STOPS),
 * so the legend reads exactly what the raster encodes. Values outside clamp to the ends.
 */
export const S3_RAMP: ReadonlyArray<readonly [number, string]> = [
  [22, "#2563EB"],
  [29, "#14B8A6"],
  [35, "#FACC15"],
  [41, "#F97316"],
  [46, "#DC2626"],
  [52, "#7F1D1D"],
];

export function rampGradient(ramp: ReadonlyArray<readonly [number, string]>): string {
  const lo = ramp[0][0];
  const hi = ramp[ramp.length - 1][0];
  return `linear-gradient(90deg, ${ramp.map(([t, c]) => `${c} ${(((t - lo) / (hi - lo)) * 100).toFixed(1)}%`).join(", ")})`;
}
