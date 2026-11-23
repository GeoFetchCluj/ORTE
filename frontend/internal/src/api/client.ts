/**
 * Typed Zone 1 internal_api client (contracts/internal_api.yaml) with seamless
 * fallback to the bundled contracts/fixtures/ so the dashboard runs 100% offline.
 *
 * Requests are same-origin (`/api/internal/...`) and proxied to :8001 by Vite.
 */
import { FIXTURE_SEGMENTS, FIXTURE_THERMAL, FIXTURE_TRAIN_DETAIL } from "../data/fixtures";
import type {
  InternalTrainDetail,
  PassType,
  RailSegment,
  SegmentThermalObservation,
} from "../types/contracts";

const API_BASE = (import.meta.env.VITE_INTERNAL_API_BASE ?? "").replace(/\/$/, "");
/**
 * Staff bearer token. Defaults to the backend's fixed `viewer-demo-token`, which
 * internal_api only accepts while OFFLINE_DEMO_MODE=true. Override with a minted JWT
 * via VITE_INTERNAL_API_TOKEN in an untracked `.env.local` (never commit tokens).
 */
const API_TOKEN = import.meta.env.VITE_INTERNAL_API_TOKEN ?? "viewer-demo-token";
const TIMEOUT_MS = 4000;

export type DataOrigin = "LIVE_API" | "OFFLINE_FIXTURE";

export interface Sourced<T> {
  data: T;
  origin: DataOrigin;
  /** Why we fell back to fixtures (network error, 401, 5xx...). Undefined when live. */
  fallbackReason?: string;
}

export class NotFoundError extends Error {}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { Accept: "application/json", Authorization: `Bearer ${API_TOKEN}` },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (res.status === 404) {
    let detail = "Not found";
    try {
      detail = ((await res.json()) as { detail?: string }).detail ?? detail;
    } catch {
      /* non-JSON 404 */
    }
    throw new NotFoundError(detail);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`.trim());
  const type = res.headers.get("content-type") ?? "";
  // A dev-server SPA fallback (HTML) means the proxy target is down.
  if (!type.includes("application/json")) throw new Error("internal_api unreachable");
  return (await res.json()) as T;
}

function describe(err: unknown): string {
  if (err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return "internal_api timed out";
  }
  if (err instanceof TypeError) return "internal_api unreachable";
  return err instanceof Error ? err.message : String(err);
}

async function withFallback<T>(
  live: () => Promise<T>,
  fixture: () => T,
  signal?: AbortSignal,
): Promise<Sourced<T>> {
  try {
    return { data: await live(), origin: "LIVE_API" };
  } catch (err) {
    if (err instanceof NotFoundError || signal?.aborted) throw err;
    return { data: fixture(), origin: "OFFLINE_FIXTURE", fallbackReason: describe(err) };
  }
}

export async function checkHealth(signal?: AbortSignal): Promise<boolean> {
  try {
    const body = await getJson<{ status?: string }>("/health", signal);
    return body.status === "ok";
  } catch {
    return false;
  }
}

export function fetchRailSegments(signal?: AbortSignal, corridorId = "M300") {
  return withFallback<RailSegment[]>(
    () =>
      getJson(`/api/internal/rail-segments?corridor_id=${encodeURIComponent(corridorId)}`, signal),
    () => FIXTURE_SEGMENTS.filter((s) => s.corridor_id === corridorId),
    signal,
  );
}

/** One pass type per request — DAY and NIGHT are never mixed (Guardrail 1). */
export function fetchHeatmap(passType: PassType, signal?: AbortSignal) {
  return withFallback<SegmentThermalObservation[]>(
    () => getJson(`/api/internal/heatmap?pass_type=${passType}`, signal),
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
    () => getJson(`/api/internal/trains/${encodeURIComponent(trainNumber)}${qs}`, signal),
    () => FIXTURE_TRAIN_DETAIL,
    signal,
  );
}
