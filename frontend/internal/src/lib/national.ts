/**
 * D-56 national macro rail layer: 3,318 ~4 km OSM segments across Romania, each carrying
 * the 1 km native Sentinel-3 SLSTR corridor surface LST (OBSERVED). Pure + tested.
 *
 * Guardrail 1: a 1 km cell is corridor *surface* temperature, never rail steel. A segment
 * under < 50 % clear sky (or with no value) is GRAY Insufficient Data: never coloured, never
 * given a number.
 */
import type { BoundsWgs84 } from "../types/contracts";
import { S3_RAMP } from "./multiscale";
import { INSUFFICIENT_GRAY } from "./thermal";

/** The full-country 1 km raster is an optional EO layer: rails-first by default (D-56). */
export const DEFAULT_SHOW_BACKDROP = false;
/** D-68 national Sentinel-3 snapshot selector: frozen July 2024 heatwave archive vs daily-pulled recent pass. */
export type NationalSnapshot = "archive" | "recent";
export const DEFAULT_NATIONAL_SNAPSHOT: NationalSnapshot = "archive";
/** Cutoff separating frozen Summer 2024 archive from daily-pulled recent Sentinel-3 passes. */
export const RECENT_SNAPSHOT_CUTOFF_ISO = "2025-01-01T00:00:00Z";
export const RECENT_S3_UNAVAILABLE_HINT = "Recent Sentinel-3 snapshot not served yet (waiting for P3 ?snapshot=recent)";
/** Opacity of the 1 km raster under the rails when the user switches it on. */
export const BACKDROP_UNDER_RAILS_OPACITY = 0.6;
/** Coverage floor shared with the 100 m corridor rule. */
export const NATIONAL_MIN_COVERAGE_PCT = 50;
/** Zoom the "Inspect at 100 m" action flies to (well inside the micro view). */
export const DEEP_INSPECT_ZOOM = 11.5;

export const NATIONAL_GUARDRAIL_NOTE =
  "1 km native Sentinel-3 SLSTR surface temperature for national macro triage — not measured steel rail temperature. " +
  "Full 100 m Landsat 9 + Neural Thermal Sharpening + UIC 60 rail-steel physics are available on deep corridors.";

export interface NationalRailProps {
  macro_id: string;
  usage: "main" | "branch";
  electrified: boolean;
  length_km: number;
  nearest_hub: string;
  ref?: string | null;
  s3_lst_c: number | null;
  s3_lst_anomaly_c: number | null;
  valid_coverage_pct: number;
  is_cloud_masked: boolean;
  thermal_status: "VALID" | "INSUFFICIENT";
  native_resolution_m: number;
  source_sensor: string;
  acq_time_utc: string;
  provenance: "OBSERVED";
  deep_corridor_id?: string | null;
}

export interface NationalNetworkMeta {
  approx_network_km: number | null;
  national_rail_median_lst_c: number | null;
  lst_min_c: number | null;
  lst_max_c: number | null;
  valid_segments: number | null;
  cloud_masked_segments: number | null;
  s3_scene_id: string | null;
  s3_acq_time_utc: string | null;
  s3_native_resolution_m: number | null;
  recent_snapshot: boolean;
}

export type NationalFeature = GeoJSON.Feature<GeoJSON.LineString | GeoJSON.MultiLineString, NationalRailProps>;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

export function networkMeta(fc: GeoJSON.FeatureCollection | null): NationalNetworkMeta {
  const r = (fc ?? {}) as Record<string, unknown>;
  return {
    approx_network_km: num(r.approx_network_km),
    national_rail_median_lst_c: num(r.national_rail_median_lst_c),
    lst_min_c: num(r.lst_min_c),
    lst_max_c: num(r.lst_max_c),
    valid_segments: num(r.valid_segments),
    cloud_masked_segments: num(r.cloud_masked_segments),
    s3_scene_id: str(r.s3_scene_id),
    s3_acq_time_utc: str(r.s3_acq_time_utc),
    s3_native_resolution_m: num(r.s3_native_resolution_m),
    recent_snapshot: r.recent_snapshot === true,
  };
}

/** True only when a national FeatureCollection is genuinely a recent daily-pulled pass (never July 2024 archive). */
export function isRecentNationalSnapshot(fc: GeoJSON.FeatureCollection | null): boolean {
  if (!fc) return false;
  const m = networkMeta(fc);
  if (m.recent_snapshot) return true;
  return m.s3_acq_time_utc !== null && m.s3_acq_time_utc >= RECENT_SNAPSHOT_CUTOFF_ISO;
}

/**
 * Absolute physical temperature-anchored LST palette (D-73; mirrors `pipeline/daily_refresh.py`
 * `PHYSICAL_LST_STOPS` 1:1). Every °C value maps to its true physical hue across all seasons:
 * frost-indigo/blue/cyan in winter, teal/emerald in spring, yellow/orange/red/crimson in heatwaves.
 */
export const PHYSICAL_LST_STOPS: ReadonlyArray<readonly [number, string]> = [
  [-15, "#312E81"],
  [-5, "#1E40AF"],
  [0, "#2563EB"],
  [6, "#0284C7"],
  [12, "#06B6D4"],
  [18, "#14B8A6"],
  [24, "#10B981"],
  [30, "#84CC16"],
  [35, "#FACC15"],
  [41, "#F97316"],
  [46, "#DC2626"],
  [52, "#7F1D1D"],
];

/**
 * Dynamic temperature-anchored colour ramp sliced to `[minC, maxC]` (D-73).
 * Preserves the exact frozen `S3_RAMP` for the July 9, 2024 heatwave (`[22, 52]`), and samples
 * `PHYSICAL_LST_STOPS` across `[minC, maxC]` for any winter/spring/autumn pass so winter never
 * renders red and the legend matches the PNG + rail lines pixel-for-pixel.
 */
export function buildNationalRamp(
  minC: number | null,
  maxC: number | null,
): ReadonlyArray<readonly [number, string]> {
  if (minC === null || maxC === null || !Number.isFinite(minC) || !Number.isFinite(maxC) || maxC - minC < 1) {
    return S3_RAMP;
  }
  if (Math.abs(minC - S3_RAMP[0][0]) < 0.01 && Math.abs(maxC - S3_RAMP[S3_RAMP.length - 1][0]) < 0.01) {
    return S3_RAMP;
  }
  const steps = 6;
  const out: [number, string][] = [];
  for (let i = 0; i < steps; i++) {
    const t = Number((minC + ((maxC - minC) * i) / (steps - 1)).toFixed(2));
    out.push([t, rampColor(t, PHYSICAL_LST_STOPS)]);
  }
  return out;
}

/** True only for D-56 macro segments (the older 519-line network has no macro_id). */
export const isMacroFeature = (f: GeoJSON.Feature): f is NationalFeature =>
  typeof (f.properties as Partial<NationalRailProps> | null)?.macro_id === "string";

/** VALID needs the server status, a value AND >= 50 % clear sky: any doubt is GRAY. */
export function nationalStatus(p: Pick<NationalRailProps, "thermal_status" | "s3_lst_c" | "valid_coverage_pct">): "VALID" | "INSUFFICIENT" {
  return p.thermal_status === "VALID" && num(p.s3_lst_c) !== null && p.valid_coverage_pct >= NATIONAL_MIN_COVERAGE_PCT
    ? "VALID"
    : "INSUFFICIENT";
}

/** The temperature to show, or null (GRAY). Never a value under the coverage floor. */
export const nationalLst = (p: NationalRailProps): number | null => (nationalStatus(p) === "VALID" ? p.s3_lst_c : null);

function hexToRgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Colour on the S3 ramp (same stops as the 1 km PNG), clamped at both ends. */
export function rampColor(t: number, ramp: ReadonlyArray<readonly [number, string]> = S3_RAMP): string {
  if (t <= ramp[0][0]) return ramp[0][1];
  for (let i = 1; i < ramp.length; i++) {
    const [t1, c1] = ramp[i];
    if (t <= t1) {
      const [t0, c0] = ramp[i - 1];
      const k = (t - t0) / (t1 - t0);
      const a = hexToRgb(c0);
      const b = hexToRgb(c1);
      return `#${a.map((v, j) => Math.round(v + (b[j] - v) * k).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
    }
  }
  return ramp[ramp.length - 1][1];
}

export const nationalColor = (
  p: NationalRailProps,
  ramp: ReadonlyArray<readonly [number, string]> = S3_RAMP,
): string => {
  const t = nationalLst(p);
  return t === null ? INSUFFICIENT_GRAY : rampColor(t, ramp);
};

// --- MapLibre expressions (kept here so the rules above and the map cannot drift) ---------------

/** Filter: rows that may be coloured. */
export const NATIONAL_VALID_FILTER = [
  "all",
  ["==", ["get", "thermal_status"], "VALID"],
  ["!=", ["get", "s3_lst_c"], null],
  [">=", ["to-number", ["get", "valid_coverage_pct"], 0], NATIONAL_MIN_COVERAGE_PCT],
] as const;

/** Filter: everything else is GRAY dashed. */
export const NATIONAL_INSUFFICIENT_FILTER = ["!", NATIONAL_VALID_FILTER] as const;

export function nationalColorExpression(
  ramp: ReadonlyArray<readonly [number, string]> = S3_RAMP,
): unknown[] {
  return ["interpolate", ["linear"], ["to-number", ["get", "s3_lst_c"], 0], ...ramp.flatMap(([t, c]) => [t, c])];
}

/** Line width by zoom: mainlines 2.2–4.0 px, branches 1.2–2.2 px. `extra` widens casing/halo. */
export function nationalWidthExpression(extra = 0): unknown[] {
  const byUsage = (main: number, branch: number) => ["case", ["==", ["get", "usage"], "main"], main + extra, branch + extra];
  return ["interpolate", ["linear"], ["zoom"], 5, byUsage(2.2, 1.2), 9, byUsage(4.0, 2.2)];
}

/** Full strength in the macro view, receding under the 100 m corridor segments past 8.5. */
export function nationalOpacityExpression(max = 1): unknown[] {
  return ["interpolate", ["linear"], ["zoom"], 7.8, max, 8.5, max * 0.7, 10, max * 0.28, 12, max * 0.18];
}

// --- triage ----------------------------------------------------------------------------------

/** "Roșiori Nord (16 km)" -> "Roșiori Nord". */
export const hubName = (nearestHub: string): string => nearestHub.replace(/\s*\([^)]*\)\s*$/, "").trim();

/**
 * Hottest clickable MAINLINE stretches, one per nearest hub so the list covers distinct
 * places. GRAY rows (no value or < 50 % clear) are never ranked.
 */
export function topHotspots(features: GeoJSON.Feature[], n = 5): NationalRailProps[] {
  const rows = features
    .filter(isMacroFeature)
    .map((f) => f.properties)
    .filter((p) => p.usage === "main" && nationalLst(p) !== null)
    .sort((a, b) => (b.s3_lst_c as number) - (a.s3_lst_c as number) || a.macro_id.localeCompare(b.macro_id));
  const seen = new Set<string>();
  const out: NationalRailProps[] = [];
  for (const p of rows) {
    const hub = hubName(p.nearest_hub);
    if (seen.has(hub)) continue;
    seen.add(hub);
    out.push(p);
    if (out.length === n) break;
  }
  return out;
}

export function featureBounds(f: GeoJSON.Feature): BoundsWgs84 | null {
  const g = f.geometry;
  const lines =
    g?.type === "LineString" ? [g.coordinates] : g?.type === "MultiLineString" ? g.coordinates : [];
  let w = Infinity,
    s = Infinity,
    e = -Infinity,
    nn = -Infinity;
  for (const line of lines)
    for (const [x, y] of line) {
      w = Math.min(w, x);
      s = Math.min(s, y);
      e = Math.max(e, x);
      nn = Math.max(nn, y);
    }
  return Number.isFinite(w) ? [w, s, e, nn] : null;
}

// --- words -------------------------------------------------------------------------------------

export const usageLabel = (u: NationalRailProps["usage"]) => (u === "main" ? "Mainline" : "Branch");

const signedC = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(1)} °C`;

/** Delta vs the national rail median, from the server anomaly when present. */
export function vsMedian(p: NationalRailProps, median: number | null): number | null {
  if (nationalLst(p) === null) return null;
  if (num(p.s3_lst_anomaly_c) !== null) return p.s3_lst_anomaly_c;
  return median === null ? null : (p.s3_lst_c as number) - median;
}

export const formatVsMedian = (d: number | null) => (d === null ? "—" : signedC(d));

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Hover tooltip HTML for one macro segment (values only from the feature, escaped). */
export function nationalTooltipHtml(p: NationalRailProps, median: number | null): string {
  const row = (k: string, v: string) => `<div class="tip-row"><span>${k}</span><b class="num">${v}</b></div>`;
  const head =
    `<div class="tip-head"><b>${esc(p.nearest_hub)}</b>` +
    `<span>${usageLabel(p.usage)} · <span class="num">${p.length_km.toFixed(1)} km</span>` +
    `${p.electrified ? ' · <span class="tip-badge">Electrified</span>' : ""}</span></div>`;
  const t = nationalLst(p);
  const body =
    t === null
      ? `<div class="tip-gray">GRAY · Insufficient Data (&lt; 50 % clear sky)</div>` +
        row("Clear sky", `${p.valid_coverage_pct.toFixed(0)} %`)
      : row("Corridor surface (1 km S3)", `${t.toFixed(1)} °C`) +
        row("vs national rail median", formatVsMedian(vsMedian(p, median))) +
        row("Clear sky", `${p.valid_coverage_pct.toFixed(0)} %`);
  return `${head}${body}<div class="tip-foot">OBSERVED · 1 km native · click to inspect</div>`;
}
