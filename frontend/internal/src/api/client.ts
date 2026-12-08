/**
 * Typed Zone 1 internal_api client (contracts/internal_api.yaml) with seamless
 * fallback to the bundled contracts/fixtures/ so the dashboard runs 100% offline.
 *
 * Requests are same-origin (`/api/internal/...`) and proxied to :8001 by Vite (D-33).
 *
 * Fallback policy
 *  - Reads: network error / timeout / 401 / 5xx -> bundled fixtures. A timetable 404 is
 *    surfaced ("not running on that date"); a 404 on a route that is not merged yet
 *    (ground-motion, segment risk) falls back to fixtures.
 *  - Simulations: unreachable / route not merged (404/405/501) / 5xx -> deterministic LOCAL
 *    PREVIEW (labelled as such). 401/403 are shown as auth errors — never silently bypassed.
 */
import {
  FIXTURE_CORRIDORS,
  FIXTURE_HAZARDS,
  FIXTURE_NATIONAL_TRAINS,
  FIXTURE_SEGMENTS,
  FIXTURE_THERMAL,
  FIXTURE_TRAIN_DETAIL,
} from "../data/fixtures";
import type { LiveLoad } from "../lib/live";
import { rejectLiveRail, type LiveRailLoad } from "../lib/liveRail";
import type { NationalSnapshot } from "../lib/national";
import { rejectReason, type SharpeningLoad } from "../lib/sharpening";
import { fromServerSignals, type LayerSignal, type ServerSignal } from "../lib/hazards";
import { localDes, localWhatIf } from "../lib/simulators";
import { nationalTrainsPath, sanitizeTrains, type NationalTrainsQuery } from "../lib/trains";
import type {
  CorridorCatalogEntry,
  DesSimulationRequest,
  DesSimulationResult,
  HazardObservation,
  InternalTrainDetail,
  JuryScoreboardResponse,
  LiveConditionsResponse,
  LiveCorridorRailStressResponse,
  NationalTrainsResponse,
  PassType,
  RailSegment,
  SegmentThermalObservation,
  Sentinel3BackdropMeta,
  ThermalSharpeningResponse,
  WhatIfRequest,
  WhatIfResult,
} from "../types/contracts";

const API_BASE = (import.meta.env.VITE_INTERNAL_API_BASE ?? "").replace(/\/$/, "");
const TIMEOUT_MS = 4000;
/** Live weather-driven routes wait for the server's own 4 s upstream deadline plus margin. */
export const LIVE_TIMEOUT_MS = 6000;

// --- staff role / bearer token ------------------------------------------------------

export type StaffRole = "viewer" | "analyst" | "admin" | "custom";

/**
 * Fixed demo bearers accepted by internal_api only while OFFLINE_DEMO_MODE=true.
 * `custom` = a minted JWT from VITE_INTERNAL_API_TOKEN in an untracked `.env.local`.
 */
const DEMO_TOKENS: Record<Exclude<StaffRole, "custom">, string> = {
  viewer: "viewer-demo-token",
  analyst: "analyst-demo-token",
  admin: "admin-demo-token",
};
export const CUSTOM_TOKEN_AVAILABLE = Boolean(import.meta.env.VITE_INTERNAL_API_TOKEN);

let activeRole: StaffRole = CUSTOM_TOKEN_AVAILABLE ? "custom" : "analyst";
export const getRole = () => activeRole;
export function setRole(role: StaffRole) {
  activeRole = role === "custom" && !CUSTOM_TOKEN_AVAILABLE ? "analyst" : role;
}
function bearer(): string {
  return activeRole === "custom" ? (import.meta.env.VITE_INTERNAL_API_TOKEN as string) : DEMO_TOKENS[activeRole];
}

/**
 * MapLibre `transformRequest` hook: the national backdrop PNG and any other internal_api
 * asset MapLibre fetches itself need the same staff bearer as our JSON calls (401 otherwise).
 */
export function authorizeMapRequest(url: string): { url: string; headers?: Record<string, string> } {
  const internal = url.startsWith("/api/internal/") || url.startsWith(`${window.location.origin}/api/internal/`) || (API_BASE !== "" && url.startsWith(`${API_BASE}/api/internal/`));
  return internal ? { url, headers: { Authorization: `Bearer ${bearer()}` } } : { url };
}

/** Absolute URL for an internal_api path (MapLibre image sources need one). */
export const apiUrl = (path: string) => (API_BASE ? `${API_BASE}${path}` : new URL(path, window.location.origin).toString());

// --- transport -----------------------------------------------------------------------

export type DataOrigin = "LIVE_API" | "OFFLINE_FIXTURE";
export type SimOrigin = "LIVE_API" | "LOCAL_PREVIEW";

export interface Sourced<T> {
  data: T;
  origin: DataOrigin;
  /** Why we fell back to fixtures (network error, 401, 5xx...). Undefined when live. */
  fallbackReason?: string;
}

export interface SimSourced<T> {
  data: T;
  origin: SimOrigin;
  fallbackReason?: string;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export class NotFoundError extends HttpError {
  constructor(message: string) {
    super(404, message);
  }
}
export class AuthError extends HttpError {}

async function request<T>(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
  return (await requestWithHeaders<T>(path, init, signal)).body;
}

async function requestWithHeaders<T>(
  path: string,
  init: RequestInit = {},
  signal?: AbortSignal,
  timeoutMs = TIMEOUT_MS,
): Promise<{ body: T; headers: Headers }> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${bearer()}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  let detail = `${res.status} ${res.statusText}`.trim();
  if (!res.ok) {
    try {
      const body = (await res.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      /* non-JSON error body */
    }
    if (res.status === 404) throw new NotFoundError(detail);
    if (res.status === 401 || res.status === 403) throw new AuthError(res.status, detail);
    throw new HttpError(res.status, detail);
  }
  const type = res.headers.get("content-type") ?? "";
  // A dev-server SPA fallback (HTML) means the proxy target is down.
  if (!/application\/(geo\+)?json/.test(type)) throw new Error("internal_api unreachable");
  return { body: (await res.json()) as T, headers: res.headers };
}

function describe(err: unknown): string {
  if (err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return "internal_api timed out";
  }
  if (err instanceof TypeError) return "internal_api unreachable";
  if (err instanceof HttpError) return `HTTP ${err.status}: ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}

async function withFallback<T>(
  live: () => Promise<T>,
  fixture: () => T,
  signal?: AbortSignal,
  opts: { notFoundFallsBack?: boolean } = {},
): Promise<Sourced<T>> {
  try {
    return { data: await live(), origin: "LIVE_API" };
  } catch (err) {
    if (signal?.aborted) throw err;
    if (err instanceof NotFoundError && !opts.notFoundFallsBack) throw err;
    return { data: fixture(), origin: "OFFLINE_FIXTURE", fallbackReason: describe(err) };
  }
}

// --- reads ---------------------------------------------------------------------------

export async function checkHealth(signal?: AbortSignal): Promise<boolean> {
  try {
    const body = await request<{ status?: string }>("/health", {}, signal);
    return body.status === "ok";
  } catch {
    return false;
  }
}

/** `ALL` = every deep corridor P3 serves (M300 today; M800 / M500 once P2 Step 2B lands). */
export type CorridorQuery = "M300" | "M800" | "M500" | "ALL";
const inCorridor = (c: CorridorQuery) => (id: string) => c === "ALL" || id === c;

export function fetchRailSegments(signal?: AbortSignal, corridorId: CorridorQuery = "ALL") {
  return withFallback<RailSegment[]>(
    () => request(`/api/internal/rail-segments?corridor_id=${encodeURIComponent(corridorId)}`, {}, signal),
    () => FIXTURE_SEGMENTS.filter((s) => inCorridor(corridorId)(s.corridor_id)),
    signal,
  );
}

/**
 * One pass type per request — DAY and NIGHT are never mixed (Guardrail 1).
 * D-67: `include_recent=true` appends the daily-pulled recent Landsat 9 passes next to the frozen
 * Summer 2024 archive (an older internal_api ignores the flag and returns the archive only).
 */
export const HEATMAP_INCLUDE_RECENT = true;
export const heatmapPath = (passType: PassType, corridorId: CorridorQuery = "ALL") =>
  `/api/internal/heatmap?pass_type=${passType}&corridor_id=${encodeURIComponent(corridorId)}&include_recent=${HEATMAP_INCLUDE_RECENT}`;

export function fetchHeatmap(passType: PassType, signal?: AbortSignal, corridorId: CorridorQuery = "ALL") {
  return withFallback<SegmentThermalObservation[]>(
    () => request(heatmapPath(passType, corridorId), {}, signal),
    () => FIXTURE_THERMAL.filter((o) => o.pass_type === passType),
    signal,
  );
}

// --- D-46 multi-scale national overview ------------------------------------------------------

/** Result of an optional live layer: there is NO fixture substitute for these. */
export type Optional<T> = { ok: true; data: T } | { ok: false; data: null; reason: string };

async function optional<T>(live: () => Promise<T>, signal?: AbortSignal): Promise<Optional<T>> {
  try {
    return { ok: true, data: await live() };
  } catch (err) {
    if (signal?.aborted) throw err;
    if (err instanceof HttpError && err.status === 503) return { ok: false, data: null, reason: `not delivered yet (503: ${err.message})` };
    return { ok: false, data: null, reason: describe(err) };
  }
}

/** Deep corridor catalog. Offline, the frozen catalog fixture is listed and labelled as such. */
export function fetchCorridors(signal?: AbortSignal) {
  return withFallback<CorridorCatalogEntry[]>(
    () => request("/api/internal/corridors", {}, signal),
    () => FIXTURE_CORRIDORS,
    signal,
    { notFoundFallsBack: true },
  );
}

/** 1 km Sentinel-3 backdrop metadata (bounds, LST range). No offline substitute: the PNG is live-only. */
export function fetchBackdropMeta(signal?: AbortSignal, snapshot: NationalSnapshot = "archive") {
  const qs = snapshot === "recent" ? "?snapshot=recent" : "";
  return optional<Sentinel3BackdropMeta>(() => request(`/api/internal/backdrop/s3${qs}`, {}, signal), signal);
}

/** Romanian OSM railway network (ODbL) for the national overview (`archive` = 9 Jul 2024; `recent` = daily pull, D-68). */
export function fetchNationalNetwork(signal?: AbortSignal, snapshot: NationalSnapshot = "archive") {
  const qs = snapshot === "recent" ? "?snapshot=recent" : "";
  return optional<GeoJSON.FeatureCollection>(() => request(`/api/internal/national-network${qs}`, {}, signal), signal);
}

// --- D-52 thermal sharpening (MODELED) ----------------------------------------------------

/**
 * MODELED 1 km → 100 m neural sharpening. Live payload only: on 503 / unreachable / invalid
 * it resolves "unavailable" — the bundled contract fixture is never shown as live data.
 */
export async function fetchThermalSharpening(signal?: AbortSignal, corridorId: CorridorQuery = "ALL"): Promise<SharpeningLoad> {
  const r = await optional<unknown>(
    () => request(`/api/internal/thermal-sharpening?corridor_id=${encodeURIComponent(corridorId)}`, {}, signal),
    signal,
  );
  if (!r.ok) return { state: "unavailable", reason: r.reason };
  const bad = rejectReason(r.data);
  return bad ? { state: "unavailable", reason: `rejected: ${bad}` } : { state: "ok", data: r.data as ThermalSharpeningResponse };
}

/**
 * D-61 real-time weather + live UIC 60 rail stress + EMSC earthquakes.
 * Live-only (no offline fixture substitute): gracefully returns `offline` in airplane mode.
 */
export async function fetchLiveConditions(signal?: AbortSignal): Promise<LiveLoad> {
  try {
    const { body } = await requestWithHeaders<LiveConditionsResponse>(
      "/api/internal/live-conditions",
      {},
      signal,
      LIVE_TIMEOUT_MS,
    );
    return { state: "ok", data: body };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { state: "offline", reason: describe(err) };
  }
}

/**
 * D-67 hourly MODELED UIC 60 rail temperature & stress for every 100 m segment, from live
 * Open-Meteo weather. Live-only (6 s): offline, a missing route (404) or a payload that is not
 * MODELED all resolve to `offline`. A fixture is never substituted for today's weather.
 */
export async function fetchLiveRailStress(signal?: AbortSignal, corridorId: CorridorQuery = "ALL"): Promise<LiveRailLoad> {
  try {
    const { body } = await requestWithHeaders<unknown>(
      `/api/internal/live-rail-stress?corridor_id=${encodeURIComponent(corridorId)}`,
      {},
      signal,
      LIVE_TIMEOUT_MS,
    );
    const bad = rejectLiveRail(body);
    if (bad) return { state: "offline", reason: `rejected: ${bad}` };
    return { state: "ok", data: body as LiveCorridorRailStressResponse };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { state: "offline", reason: err instanceof NotFoundError ? "live rail model route not on internal_api yet" : describe(err) };
  }
}

/**
 * Official CFR XML timetable. A 404 (train not running on that circulation date) is
 * surfaced as-is: we never substitute a fixture timetable for a different date.
 */
export function fetchTrain(trainNumber: string, serviceDate: string, signal?: AbortSignal) {
  const qs = serviceDate ? `?service_date=${encodeURIComponent(serviceDate)}` : "";
  return withFallback<InternalTrainDetail>(
    () => request(`/api/internal/trains/${encodeURIComponent(trainNumber)}${qs}`, {}, signal),
    () => {
      // Only IRN 473 has a frozen fixture; never show its timetable under another train number.
      if (trainNumber !== FIXTURE_TRAIN_DETAIL.schedule.trip_key.train_number) throw new Error(`no offline timetable for ${trainNumber}`);
      return FIXTURE_TRAIN_DETAIL;
    },
    signal,
  );
}

// --- D-76 national live train fleet ------------------------------------------------------------

/** Pins violating the frozen provenance / TTL invariants are dropped (never relabelled). */
function cleanFleet(r: NationalTrainsResponse): NationalTrainsResponse {
  const trains = sanitizeTrains(r.trains);
  return { ...r, trains };
}

/**
 * Active trains at a Romania local time (`GET /api/internal/national-trains`). Offline, before P3
 * merges the route (404), on 401 / 5xx or on a malformed payload it falls back to the bundled
 * frozen fixture (`contracts/fixtures/national_trains_demo.json`, 10:15 Demo Day snapshot), so the
 * map never breaks in airplane mode. The caller labels the fallback as such.
 */
export function fetchNationalTrains(params: NationalTrainsQuery = {}, signal?: AbortSignal) {
  return withFallback<NationalTrainsResponse>(
    async () => {
      const body = await request<NationalTrainsResponse>(nationalTrainsPath(params), {}, signal);
      if (!body || !Array.isArray(body.trains)) throw new Error("unrecognised national-trains payload");
      return cleanFleet(body);
    },
    () => cleanFleet(FIXTURE_NATIONAL_TRAINS),
    signal,
    { notFoundFallsBack: true },
  );
}

export type HazardDataSource = "PROCESSED_PARQUET" | "DEMO_FIXTURE";

/**
 * Corridor EGMS ground-motion layer (`/api/internal/ground-motion`, EGMS rows only).
 * `X-ORTE-Hazard-Source` tells whether P3 serves P2's Parquet or its own demo fixture.
 */
export function fetchGroundMotion(signal?: AbortSignal, corridorId = "M300") {
  return withFallback<{ rows: HazardObservation[]; dataSource: HazardDataSource }>(
    async () => {
      const { body, headers } = await requestWithHeaders<HazardObservation[]>(
        `/api/internal/ground-motion?corridor_id=${encodeURIComponent(corridorId)}`,
        {},
        signal,
      );
      const src = headers.get("X-ORTE-Hazard-Source");
      return { rows: body, dataSource: src === "PROCESSED_PARQUET" ? "PROCESSED_PARQUET" : "DEMO_FIXTURE" };
    },
    () => ({ rows: FIXTURE_HAZARDS.filter((h) => h.hazard_type === "EGMS_GROUND_MOTION"), dataSource: "DEMO_FIXTURE" }),
    signal,
    { notFoundFallsBack: true },
  );
}

/** One segment's independent multi-hazard detail (P3 `SegmentRiskDetail`). */
export interface RiskDetail {
  segment_id: string;
  signals: LayerSignal[];
  hazards: HazardObservation[];
  dataSource: HazardDataSource;
}

interface SegmentRiskDetailDto {
  segment?: { segment_id?: string };
  hazards?: HazardObservation[];
  signals?: ServerSignal[];
  hazard_data_source?: HazardDataSource;
}

export async function fetchSegmentRisk(segmentId: string, signal?: AbortSignal): Promise<RiskDetail> {
  const body = await request<SegmentRiskDetailDto>(
    `/api/internal/segments/${encodeURIComponent(segmentId)}/risk`,
    {},
    signal,
  );
  if (!Array.isArray(body.signals)) throw new Error("unrecognised risk payload");
  return {
    segment_id: body.segment?.segment_id ?? segmentId,
    signals: fromServerSignals(body.signals),
    hazards: body.hazards ?? [],
    dataSource: body.hazard_data_source === "PROCESSED_PARQUET" ? "PROCESSED_PARQUET" : "DEMO_FIXTURE",
  };
}

/**
 * Per-segment risk for the whole corridor (bounded concurrency) so the combinational
 * filters use P3's own signals. Resolves to null when the route is unavailable — the
 * caller then computes the same signals offline from fixtures.
 */
export async function fetchCorridorRisk(
  segmentIds: string[],
  signal?: AbortSignal,
  concurrency = 8,
): Promise<{ data: Map<string, RiskDetail> } | { data: null; fallbackReason: string }> {
  const out = new Map<string, RiskDetail>();
  try {
    let next = 0;
    const worker = async () => {
      while (next < segmentIds.length) {
        const id = segmentIds[next++];
        out.set(id, await fetchSegmentRisk(id, signal));
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, segmentIds.length) }, worker));
    return { data: out };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { data: null, fallbackReason: describe(err) };
  }
}

// --- jury scoreboard -----------------------------------------------------------------------

/**
 * P3's deterministic Jury Scoreboard. There is no scoreboard fixture yet, so when the
 * route is unavailable this resolves with `data: null` and the view computes only the KPIs
 * it can derive honestly from loaded data (everything else stays "Pending").
 */
export async function fetchScoreboard(
  signal?: AbortSignal,
): Promise<{ data: JuryScoreboardResponse; origin: "LIVE_API" } | { data: null; fallbackReason: string }> {
  try {
    return { data: await request<JuryScoreboardResponse>("/api/internal/scoreboard", {}, signal), origin: "LIVE_API" };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { data: null, fallbackReason: err instanceof NotFoundError ? "P3 /scoreboard route not merged yet" : describe(err) };
  }
}

// --- simulations (HYPOTHETICAL, analyst | admin) ----------------------------------------

async function simulate<T>(path: string, body: unknown, local: () => T): Promise<SimSourced<T>> {
  try {
    const data = await request<T>(path, { method: "POST", body: JSON.stringify(body) });
    return { data, origin: "LIVE_API" };
  } catch (err) {
    if (err instanceof AuthError) throw err;
    const routeMissing = err instanceof HttpError && [404, 405, 501].includes(err.status);
    return {
      data: local(),
      origin: "LOCAL_PREVIEW",
      fallbackReason: routeMissing ? "route not merged on internal_api yet" : describe(err),
    };
  }
}

export function runWhatIf(req: WhatIfRequest) {
  return simulate<WhatIfResult>("/api/internal/simulations/what-if", req, () => localWhatIf(req));
}

export function runDes(req: DesSimulationRequest) {
  return simulate<DesSimulationResult>("/api/internal/simulations/des", req, () => localDes(req).result);
}
