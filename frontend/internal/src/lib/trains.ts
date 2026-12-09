/**
 * D-76 live national + corridor train layer: pure helpers (no DOM, no MapLibre) so the
 * provenance mapping, the 120 s GDPR TTL clock and the time-of-day query are unit-tested.
 *
 * Guardrail 2: every pin carries exactly one evidence kind, by its `position_source`:
 *  - TIMETABLE_INTERPOLATED → MODELED     · slate-blue directional arrow (official CFR XML schedule)
 *  - GPS_AGGREGATED         → OBSERVED    · pulsing emerald beacon (≥ 3 concordant phones, Zone 2 → 1)
 *  - DEMO_REPLAY            → HYPOTHETICAL · pulsing violet beacon (synthetic App 2 replay)
 * Guardrail 6: bridged pins live at most 120 s; an expired pin is dropped, never extrapolated.
 */
import type {
  NationalTrainPosition,
  NationalTrainSourceType,
  ProvenanceTag,
} from "../types/contracts";

/** Live poll cadence: App 2 → App 1 Demo Replay / GPS moves on the map within 5 s. */
export const TRAIN_POLL_MS = 5000;
/** GDPR RAM lifetime of a bridged observation (Guardrail 6). */
export const BRIDGE_TTL_SEC = 120;
/** Demo Day preview: IRN 473 crosses Brazi–Buftea at 10:15. */
export const PEAK_TIME = "10:15";
/** Official CFR Călători 2025–2026 timetable validity (OGL-ROU-1.0). */
export const TIMETABLE_VALID_FROM = "2025-12-14";
export const TIMETABLE_VALID_TO = "2026-12-12";
/** Trains on by default. */
export const DEFAULT_SHOW_TRAINS = true;

export interface TrainStyle {
  provenance: ProvenanceTag;
  /** Tooltip / card provenance line. */
  label: string;
  /** Legend text. */
  legend: string;
  color: string;
  /** Pulsing beacon (bridged pins) vs crisp directional arrow (timetable). */
  pulse: boolean;
  /** CSS modifier. */
  cls: "tt" | "gps" | "replay";
}

export const TRAIN_STYLE: Record<NationalTrainSourceType, TrainStyle> = {
  TIMETABLE_INTERPOLATED: {
    provenance: "MODELED",
    label: "MODELED · Timetable",
    legend: "Timetable",
    color: "#1D4ED8",
    pulse: false,
    cls: "tt",
  },
  GPS_AGGREGATED: {
    provenance: "OBSERVED",
    label: "OBSERVED · Live GPS",
    legend: "Live GPS",
    color: "#059669",
    pulse: true,
    cls: "gps",
  },
  DEMO_REPLAY: {
    provenance: "HYPOTHETICAL",
    label: "HYPOTHETICAL · Demo Replay",
    legend: "Demo Replay",
    color: "#7C3AED",
    pulse: true,
    cls: "replay",
  },
};

export const TRAIN_SOURCE_NOTE: Record<NationalTrainSourceType, string> = {
  TIMETABLE_INTERPOLATED: "Position interpolated from the official CFR 2025–2026 XML timetable (OGL-ROU-1.0). Not a live fix.",
  GPS_AGGREGATED: "Median of ≥ 3 concordant anonymous passenger phones via the one-way Zone 2 → 1 bridge. Auto-expires from RAM after 120 s.",
  DEMO_REPLAY: "Synthetic App 2 Demo Replay, not a real train fix. Auto-expires from RAM after 120 s.",
};

export const trainStyle = (t: Pick<NationalTrainPosition, "position_source">) => TRAIN_STYLE[t.position_source];

/** Overnight trains run under two circulation dates at once: the key carries both. */
export const trainKey = (t: Pick<NationalTrainPosition, "train_number" | "service_date">) => `${t.train_number}|${t.service_date}`;

export const isBridged = (t: Pick<NationalTrainPosition, "position_source">) => t.position_source !== "TIMETABLE_INTERPOLATED";

/**
 * Defence in depth for the frozen D-76 invariants: a pin whose source, provenance and confidence
 * disagree (or a bridged pin without a ≤ 120 s TTL) is dropped — it is never relabelled.
 */
export function provenanceViolation(t: NationalTrainPosition): string | null {
  const want = TRAIN_STYLE[t.position_source as NationalTrainSourceType];
  if (!want) return `unknown position_source ${String(t.position_source)}`;
  if (t.provenance !== want.provenance) return `${t.position_source} must be ${want.provenance}`;
  if (t.position_source === "TIMETABLE_INTERPOLATED") {
    if (t.confidence_class !== "SCHEDULE_ONLY") return "timetable pin must be SCHEDULE_ONLY";
    if (t.ttl_remaining_sec != null || t.observation_age_sec != null) return "timetable pin must not carry a TTL";
    return null;
  }
  const conf = t.position_source === "GPS_AGGREGATED" ? "HIGH_CONCORDANT" : "DEMO_REPLAY";
  if (t.confidence_class !== conf) return `${t.position_source} must be ${conf}`;
  const ttl = t.ttl_remaining_sec;
  if (ttl == null || ttl < 0 || ttl > BRIDGE_TTL_SEC) return "bridged pin needs a 0–120 s TTL";
  if (t.observation_age_sec == null || t.observation_age_sec < 0 || t.observation_age_sec > BRIDGE_TTL_SEC)
    return "bridged pin needs a 0–120 s observation age";
  return null;
}

export function sanitizeTrains(trains: NationalTrainPosition[]): NationalTrainPosition[] {
  return trains.filter(
    (t) => provenanceViolation(t) === null && Number.isFinite(t.lat) && Number.isFinite(t.lon),
  );
}

// --- 120 s TTL clock ---------------------------------------------------------------------------

/** expiry instant (epoch ms) per bridged train key. */
export type TtlClock = ReadonlyMap<string, number>;

/**
 * Live payloads are authoritative: every poll re-arms expiry from the server's TTL. An offline
 * fixture is a frozen snapshot, so re-reading it must NOT re-arm its countdown (otherwise a
 * replay pin would live forever in airplane mode): its expiry is set once and kept.
 */
export function armTtlClock(
  prev: TtlClock,
  trains: NationalTrainPosition[],
  live: boolean,
  nowMs: number,
): Map<string, number> {
  const next = new Map<string, number>();
  for (const t of trains) {
    if (!isBridged(t) || t.ttl_remaining_sec == null) continue;
    const k = `${trainKey(t)}|${t.position_source}`;
    const kept = prev.get(k);
    next.set(k, !live && kept !== undefined ? kept : nowMs + t.ttl_remaining_sec * 1000);
  }
  return next;
}

/** Seconds left (0–120) for a bridged train; null for timetable pins. */
export function ttlLeft(clock: TtlClock, t: NationalTrainPosition, nowMs: number): number | null {
  if (!isBridged(t)) return null;
  const exp = clock.get(`${trainKey(t)}|${t.position_source}`);
  if (exp === undefined) return t.ttl_remaining_sec ?? 0;
  return Math.max(0, Math.min(BRIDGE_TTL_SEC, Math.ceil((exp - nowMs) / 1000)));
}

/** What the map shows right now: expired bridged pins are gone (never extrapolated). */
export function visibleTrains(trains: NationalTrainPosition[], clock: TtlClock, nowMs: number): NationalTrainPosition[] {
  return trains.filter((t) => !isBridged(t) || (ttlLeft(clock, t, nowMs) ?? 0) > 0);
}

export function formatTtl(sec: number | null | undefined): string {
  if (sec == null) return "—";
  const s = Math.max(0, Math.min(BRIDGE_TTL_SEC, Math.round(sec)));
  return `${s} s / ${BRIDGE_TTL_SEC} s`;
}

export const ttlPct = (sec: number | null | undefined) =>
  sec == null ? 0 : Math.max(0, Math.min(100, (sec / BRIDGE_TTL_SEC) * 100));

// --- time of day ---------------------------------------------------------------------------------

export type TrainTimeMode = "NOW" | "PEAK";

export function bucharestClock(d: Date = new Date()): { date: string; hhmm: string } {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Bucharest", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const hhmm = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Bucharest", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return { date, hhmm };
}

/** Demo Day: the date every `10:15 Peak` / custom-time preview runs on. */
export const DEMO_DAY = TIMETABLE_VALID_TO;

/**
 * Previews always run on Demo Day (12 Dec 2026), whatever today is. That is the morning the
 * overnight IRN 473 of 11 Dec crosses Brazi–Buftea, and the trip App 2's Demo Replay bridges, so a
 * rehearsal on any day shows the same fleet and the same live replay pin as the real demo.
 */
export function previewServiceDate(): string {
  return DEMO_DAY;
}

export const isHhmm = (s: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

export interface NationalTrainsQuery {
  at_local?: string;
  service_date?: string;
  corridor_id?: "ALL" | "M300" | "M800" | "M500";
}

/** `NOW` lets the server use its own Europe/Bucharest clock; `PEAK` pins a preview time. */
export function trainQuery(mode: TrainTimeMode, time: string): NationalTrainsQuery {
  if (mode === "NOW") return { corridor_id: "ALL" };
  return {
    at_local: isHhmm(time) ? time : PEAK_TIME,
    service_date: previewServiceDate(),
    corridor_id: "ALL",
  };
}

export function nationalTrainsPath(q: NationalTrainsQuery): string {
  const p = new URLSearchParams();
  if (q.at_local) p.set("at_local", q.at_local);
  if (q.service_date) p.set("service_date", q.service_date);
  p.set("corridor_id", q.corridor_id ?? "ALL");
  return `/api/internal/national-trains?${p.toString()}`;
}

// --- fleet summary / HUD -------------------------------------------------------------------------

export interface FleetSummary {
  active: number;
  bridged: number;
  /** The bridged pin the HUD jumps to: live GPS before Demo Replay, then the freshest. */
  focus: NationalTrainPosition | null;
}

export function fleetSummary(trains: NationalTrainPosition[], clock: TtlClock, nowMs: number): FleetSummary {
  const bridged = trains.filter(isBridged);
  const rank = (t: NationalTrainPosition) => (t.position_source === "GPS_AGGREGATED" ? 1000 : 0) + (ttlLeft(clock, t, nowMs) ?? 0);
  const focus = bridged.reduce<NationalTrainPosition | null>((best, t) => (!best || rank(t) > rank(best) ? t : best), null);
  return { active: trains.length, bridged: bridged.length, focus };
}

// --- tooltip ---------------------------------------------------------------------------------------

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Short map label: the train number (anchors + bridged only, to keep the map clean). */
export const showsLabel = (t: NationalTrainPosition) => t.is_anchor_train || isBridged(t);

export function trainTooltipHtml(t: NationalTrainPosition, ttl: number | null): string {
  const st = trainStyle(t);
  const row = (k: string, v: string) => `<div class="tip-row"><span>${k}</span><b class="num">${v}</b></div>`;
  const times =
    t.prev_departure_local || t.next_arrival_local
      ? row("Dep → arr", `${esc(t.prev_departure_local ?? "—")} → ${esc(t.next_arrival_local ?? "—")}`)
      : "";
  const corridor = t.segment_id ? row("Corridor", `${esc(t.corridor_id ?? "")} · ${esc(t.segment_id)}`) : "";
  const live = isBridged(t) ? row("RAM TTL", formatTtl(ttl)) : "";
  return (
    `<div class="tip-head"><b class="num">${esc(t.train_number)}</b><span>${esc(t.origin)} → ${esc(t.destination)}</span></div>` +
    row("Between", `${esc(t.prev_station)} → ${esc(t.next_station)}`) +
    times +
    row("Circulation date", esc(t.service_date)) +
    corridor +
    live +
    `<div class="tip-foot"><span class="tip-prov tip-prov-${st.cls}">${st.label}</span></div>`
  );
}

// --- D-83 fleet filter: Express (IC/IR/IRN) vs All trains ------------------------------------------

/**
 * At national zoom ~1,230 pins would bury the glowing thermal rails, so the map opens on the
 * long-distance express fleet. One click on `All trains` adds every regional (R / RE / RM) train.
 * Filtering only hides timetable pins: provenance, TTL and positions are never touched.
 */
export type FleetFilter = "EXPRESS" | "ALL";
export const DEFAULT_FLEET_FILTER: FleetFilter = "EXPRESS";
/** Long-distance CFR categories (CFR XML spells IR-N / I-C with a dash: normalised away). */
export const EXPRESS_CATEGORIES: ReadonlySet<string> = new Set(["IC", "ICN", "IR", "IRN", "EC", "EN"]);

export const normCategory = (c: string | null | undefined) => (c ?? "").replace(/[^A-Za-z]/g, "").toUpperCase();
export const isExpress = (t: Pick<NationalTrainPosition, "train_category">) => EXPRESS_CATEGORIES.has(normCategory(t.train_category));

export interface FleetFilterContext {
  /** 100 m corridor view (zoom ≥ 8.5): every train on the active corridor is shown. */
  micro: boolean;
  activeCorridorId: string | null;
  /** The selected train always stays on the map, whatever the filter. */
  keepKey?: string | null;
}

/**
 * Express keeps: IC/IR/IRN trains, every live-bridged pin (OBSERVED GPS / HYPOTHETICAL replay),
 * every anchor train, the selected train, and, in the 100 m view, all trains on the open corridor.
 */
export function filterFleet(trains: NationalTrainPosition[], filter: FleetFilter, ctx: FleetFilterContext): NationalTrainPosition[] {
  if (filter === "ALL") return trains;
  return trains.filter(
    (t) =>
      isExpress(t) ||
      isBridged(t) ||
      t.is_anchor_train ||
      (ctx.keepKey != null && trainKey(t) === ctx.keepKey) ||
      (ctx.micro && ctx.activeCorridorId != null && t.corridor_id === ctx.activeCorridorId),
  );
}

export interface FleetCounts {
  all: number;
  express: number;
  regional: number;
}

export function countFleet(trains: NationalTrainPosition[]): FleetCounts {
  const express = trains.filter(isExpress).length;
  return { all: trains.length, express, regional: trains.length - express };
}
