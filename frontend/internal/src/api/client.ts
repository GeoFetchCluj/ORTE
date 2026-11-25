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
import { FIXTURE_HAZARDS, FIXTURE_SEGMENTS, FIXTURE_THERMAL, FIXTURE_TRAIN_DETAIL } from "../data/fixtures";
import { fromServerSignals, type LayerSignal, type ServerSignal } from "../lib/hazards";
import { localDes, localWhatIf } from "../lib/simulators";
import type {
  DesSimulationRequest,
  DesSimulationResult,
  HazardObservation,
  InternalTrainDetail,
  JuryScoreboardResponse,
  PassType,
  RailSegment,
  SegmentThermalObservation,
  WhatIfRequest,
  WhatIfResult,
} from "../types/contracts";

const API_BASE = (import.meta.env.VITE_INTERNAL_API_BASE ?? "").replace(/\/$/, "");
const TIMEOUT_MS = 4000;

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
): Promise<{ body: T; headers: Headers }> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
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
  if (!type.includes("application/json")) throw new Error("internal_api unreachable");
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

export function fetchRailSegments(signal?: AbortSignal, corridorId = "M300") {
  return withFallback<RailSegment[]>(
    () => request(`/api/internal/rail-segments?corridor_id=${encodeURIComponent(corridorId)}`, {}, signal),
    () => FIXTURE_SEGMENTS.filter((s) => s.corridor_id === corridorId),
    signal,
  );
}

/** One pass type per request — DAY and NIGHT are never mixed (Guardrail 1). */
export function fetchHeatmap(passType: PassType, signal?: AbortSignal) {
  return withFallback<SegmentThermalObservation[]>(
    () => request(`/api/internal/heatmap?pass_type=${passType}`, {}, signal),
    () => FIXTURE_THERMAL.filter((o) => o.pass_type === passType),
    signal,
  );
}

/**
 * Official CFR XML timetable. A 404 (train not running on that circulation date) is
 * surfaced as-is: we never substitute a fixture timetable for a different date.
 */
export function fetchTrain(trainNumber: string, serviceDate: string, signal?: AbortSignal) {
  const qs = serviceDate ? `?service_date=${encodeURIComponent(serviceDate)}` : "";
  return withFallback<InternalTrainDetail>(
    () => request(`/api/internal/trains/${encodeURIComponent(trainNumber)}${qs}`, {}, signal),
    () => FIXTURE_TRAIN_DETAIL,
    signal,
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
