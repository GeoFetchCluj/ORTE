/**
 * D-67 "Today · Rail" corridor map mode (pure + unit-tested).
 *
 * Hourly MODELED UIC 60 steel rail temperature & idealized axial stress, driven by live
 * Open-Meteo current weather (GET /api/internal/live-rail-stress). Guardrails:
 *  - Always MODELED, never OBSERVED, never called satellite LST (Guardrails 1–2).
 *  - Live only: offline or a missing route resolves to OFFLINE; no fixture is ever shown as today.
 *  - Inspection priority context only, never an operational order (Guardrail 3).
 */
import type { LiveCorridorRailStressResponse, LiveRailStressSegment } from "../types/contracts";
import { rampColor } from "./national";
import { stressRegimeLabel } from "./live";

/** Which evidence colours the 100 m corridor segments. */
export type RailMapMode = "SATELLITE" | "RAIL_TODAY";
export const DEFAULT_RAIL_MAP_MODE: RailMapMode = "SATELLITE";

export type LiveRailLoad =
  | { state: "loading" }
  | { state: "ok"; data: LiveCorridorRailStressResponse }
  | { state: "offline"; reason: string };

/** Hint on the disabled toggle while the live model is unavailable. */
export const RAIL_TODAY_OFFLINE_HINT = "Offline — archive active";

/** Below this the rail is in winter tension (cool blues). */
export const RAIL_TENSILE_BELOW_C = 15;
/** Near-neutral band upper bound (teal). */
export const RAIL_NEUTRAL_MAX_C = 32;
/** From here the rail is in summer compression (amber → red). */
export const RAIL_COMPRESSIVE_FROM_C = 40;

const WINTER_DEEP = "#1D4ED8";
const WINTER = "#0284C7";
const NEUTRAL = "#0F766E";
const SUMMER = "#D97706";
const SUMMER_DEEP = "#DC2626";

/** Domain of the continuous parts of the ramp. */
const COLD_END_C = -10;
const HOT_END_C = 50;

/**
 * Modeled steel rail °C → colour. Blues under 15 °C (deeper when colder), flat teal across the
 * 15–32 °C near-neutral band, teal → amber 32–40 °C, amber → red from 40 °C to ≥ 50 °C.
 */
export function liveRailColor(t: number): string {
  if (t < RAIL_TENSILE_BELOW_C) return rampColor(t, [[COLD_END_C, WINTER_DEEP], [RAIL_TENSILE_BELOW_C, WINTER]]);
  if (t <= RAIL_NEUTRAL_MAX_C) return NEUTRAL;
  if (t < RAIL_COMPRESSIVE_FROM_C) return rampColor(t, [[RAIL_NEUTRAL_MAX_C, NEUTRAL], [RAIL_COMPRESSIVE_FROM_C, SUMMER]]);
  return rampColor(t, [[RAIL_COMPRESSIVE_FROM_C, SUMMER], [HOT_END_C, SUMMER_DEEP]]);
}

/** Legend swatches: the three regimes, each with its own words (never colour alone). */
export const LIVE_RAIL_LEGEND: { key: string; label: string; background: string }[] = [
  { key: "tensile", label: `< ${RAIL_TENSILE_BELOW_C} winter tensile`, background: `linear-gradient(90deg, ${WINTER_DEEP}, ${WINTER})` },
  { key: "neutral", label: `${RAIL_TENSILE_BELOW_C}–${RAIL_NEUTRAL_MAX_C} near neutral`, background: NEUTRAL },
  { key: "compressive", label: `≥ ${RAIL_COMPRESSIVE_FROM_C} summer compressive`, background: `linear-gradient(90deg, ${SUMMER}, ${SUMMER_DEEP})` },
];

/** Why a payload cannot be drawn as the MODELED rail map (null = fine). */
export function rejectLiveRail(body: unknown): string | null {
  if (!body || typeof body !== "object") return "not an object";
  const b = body as Partial<LiveCorridorRailStressResponse>;
  if (b.live_status !== "LIVE" && b.live_status !== "OFFLINE") return "missing live_status";
  if (b.provenance !== "MODELED") return "provenance is not MODELED";
  if (!Array.isArray(b.segments)) return "missing segments";
  if (b.segments.some((s) => s?.provenance !== "MODELED")) return "a segment is not MODELED";
  return null;
}

/** True when today's modeled rail map can be shown. */
export const liveRailAvailable = (load: LiveRailLoad): boolean =>
  load.state === "ok" && load.data.live_status === "LIVE" && load.data.segments.length > 0;

/** Segment id → today's MODELED row (empty unless LIVE). */
export function liveRailIndex(load: LiveRailLoad): Map<string, LiveRailStressSegment> {
  const out = new Map<string, LiveRailStressSegment>();
  if (load.state !== "ok" || !liveRailAvailable(load)) return out;
  for (const s of load.data.segments) if (s.provenance === "MODELED" && Number.isFinite(s.t_rail_est_sun_c)) out.set(s.segment_id, s);
  return out;
}

/** Top-left scale pill in Today · Rail mode. Provenance is always MODELED. */
export function liveRailPill(corridorId: string | null): { scale: string; sensor: string; where: string; provenance: "MODELED" } {
  return { scale: "Micro", sensor: "Live Weather → UIC 60 Rail Model", where: corridorId ?? "Corridor", provenance: "MODELED" };
}

export const LIVE_RAIL_LEGEND_TITLE = "Modeled steel rail °C · today";

export const LIVE_RAIL_NOTE =
  "Modeled steel rail °C from live Open-Meteo weather (CC BY 4.0) through the UIC 60 rail model, refreshed hourly. " +
  "Never satellite LST and never measured on the track. Stress assumes a 25 °C neutral temperature unless stated. " +
  "Inspection priority context only, not an operational order (AGIFER buckling reference 46 °C; " +
  "automated speed orders require EU Regulation 402/2013 certification).";

export interface LiveRailSummary {
  n: number;
  min: number | null;
  max: number | null;
  tensile: number;
  neutral: number;
  compressive: number;
}

/** Corridor roll-up of today's modeled rail (counts per regime, °C range). */
export function summarizeLiveRail(index: Map<string, LiveRailStressSegment>, corridorId: string): LiveRailSummary {
  const out: LiveRailSummary = { n: 0, min: null, max: null, tensile: 0, neutral: 0, compressive: 0 };
  for (const s of index.values()) {
    if (s.corridor_id !== corridorId) continue;
    out.n += 1;
    out.min = out.min === null ? s.t_rail_est_sun_c : Math.min(out.min, s.t_rail_est_sun_c);
    out.max = out.max === null ? s.t_rail_est_sun_c : Math.max(out.max, s.t_rail_est_sun_c);
    if (s.stress_regime === "TENSILE_WINTER") out.tensile += 1;
    else if (s.stress_regime === "COMPRESSIVE_SUMMER") out.compressive += 1;
    else out.neutral += 1;
  }
  return out;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const signedMpa = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)} MPa`;

/** Map hover in Today · Rail mode. Says MODELED and live weather; never satellite LST. */
export function liveRailTooltipHtml(seg: { segment_id: string; from_station: string; to_station: string }, row: LiveRailStressSegment | undefined): string {
  const head = `<div class="tip-head"><b class="num">${esc(seg.segment_id)}</b><span>${esc(seg.from_station)} → ${esc(seg.to_station)}</span></div>`;
  if (!row) return `${head}<div class="tip-gray">No modeled value in today's live run</div><div class="tip-foot">MODELED · live Open-Meteo weather</div>`;
  const r = (k: string, v: string) => `<div class="tip-row"><span>${k}</span><b class="num">${v}</b></div>`;
  return (
    head +
    r("Rail steel, sun", `${row.t_rail_est_sun_c.toFixed(1)} °C`) +
    r("Stress", `${signedMpa(row.ideal_thermal_stress_mpa)} · ${stressRegimeLabel(row.stress_regime)}`) +
    r("Air · wind", `${row.air_temp_c.toFixed(1)} °C · ${row.wind_speed_ms.toFixed(1)} m/s`) +
    `<div class="tip-foot">MODELED · live Open-Meteo weather · not satellite LST</div>`
  );
}
