import {
  DEMO_REPLAY_STEPS,
  IRN473_SCHEDULE_FIXTURE,
  OFFLINE_INFOFER_SNAPSHOTS,
  PUBLIC_TRAINS_FIXTURE,
  SEGMENTS_DEMO_FIXTURE,
  buildScheduleFirstTelemetry,
} from "../data/fixtures";
import type {
  AggregatedTrainTelemetry,
  ApiConnectionMode,
  DemoReplayRequest,
  InfoferTrainSnapshot,
  LocationSessionRequest,
  LocationSessionResponse,
  PassengerObservationRequest,
  PublicHealthResponse,
  PublicTrainSummary,
  RailSegment,
  TrainSchedule,
} from "../types/contracts";

/**
 * STRICT ZONE 2 ISOLATION GUARD (Guardrail 6):
 * This PWA communicates EXCLUSIVELY with Zone 2 Public API (`:8002`)
 * with offline fallback to `contracts/fixtures/`.
 * Zero calls, tokens, or links to Zone 1 Internal API (`:8001`).
 */
export const DEFAULT_PUBLIC_API_BASE = "http://127.0.0.1:8002";

export function assertZone2PublicApiUrl(rawUrl: string): string {
  const normalized = rawUrl.trim().replace(/\/+$/, "");
  if (
    normalized.includes(":8001") ||
    normalized.toLowerCase().includes("internal_api") ||
    normalized.toLowerCase().includes("/api/internal")
  ) {
    throw new Error(
      "Zone 2 Isolation Violation: Passenger PWA MUST NOT target Zone 1 Internal API (:8001)."
    );
  }
  return normalized || DEFAULT_PUBLIC_API_BASE;
}

export function getPublicApiBaseUrl(): string {
  const configured =
    (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env
      ?.VITE_PUBLIC_API_URL ?? DEFAULT_PUBLIC_API_BASE;
  return assertZone2PublicApiUrl(configured);
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init?: RequestInit,
  timeoutMs = 2500
): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} from Public API`);
    }
    return (await resp.json()) as T;
  } finally {
    window.clearTimeout(timer);
  }
}

export interface ApiResult<T> {
  data: T;
  mode: ApiConnectionMode;
}

export async function fetchPublicHealth(): Promise<ApiResult<PublicHealthResponse>> {
  const base = getPublicApiBaseUrl();
  try {
    const data = await fetchJsonWithTimeout<PublicHealthResponse>(`${base}/health`);
    return { data, mode: "LIVE_PUBLIC_API" };
  } catch {
    return {
      data: {
        status: "offline_fallback",
        service: "public_api",
        zone: "ZONE_2_PUBLIC_PASSENGER",
        isolated_from_internal_db: true,
      },
      mode: "OFFLINE_FIXTURE_FALLBACK",
    };
  }
}

export async function fetchPublicTrains(): Promise<ApiResult<PublicTrainSummary[]>> {
  const base = getPublicApiBaseUrl();
  try {
    const data = await fetchJsonWithTimeout<PublicTrainSummary[]>(
      `${base}/api/public/trains`
    );
    if (Array.isArray(data) && data.length > 0) {
      return { data, mode: "LIVE_PUBLIC_API" };
    }
    return { data: PUBLIC_TRAINS_FIXTURE, mode: "OFFLINE_FIXTURE_FALLBACK" };
  } catch {
    return { data: PUBLIC_TRAINS_FIXTURE, mode: "OFFLINE_FIXTURE_FALLBACK" };
  }
}

export async function fetchTrainSchedule(
  trainNumber: string
): Promise<ApiResult<TrainSchedule>> {
  const base = getPublicApiBaseUrl();
  try {
    const encoded = encodeURIComponent(trainNumber);
    const data = await fetchJsonWithTimeout<TrainSchedule>(
      `${base}/api/public/trains/${encoded}`
    );
    return { data, mode: "LIVE_PUBLIC_API" };
  } catch {
    return { data: IRN473_SCHEDULE_FIXTURE, mode: "OFFLINE_FIXTURE_FALLBACK" };
  }
}

export async function fetchTrainPosition(
  trainNumber: string
): Promise<
  ApiResult<{
    telemetry: AggregatedTrainTelemetry;
    infoferSnapshot: InfoferTrainSnapshot;
  }>
> {
  const base = getPublicApiBaseUrl();
  try {
    const encoded = encodeURIComponent(trainNumber);
    const telemetry = await fetchJsonWithTimeout<AggregatedTrainTelemetry>(
      `${base}/api/public/trains/${encoded}/position`
    );
    return {
      data: {
        telemetry,
        infoferSnapshot: OFFLINE_INFOFER_SNAPSHOTS.INFOFER_IRIS_APPROX,
      },
      mode: "LIVE_PUBLIC_API",
    };
  } catch {
    return {
      data: {
        telemetry: buildScheduleFirstTelemetry(IRN473_SCHEDULE_FIXTURE),
        infoferSnapshot: OFFLINE_INFOFER_SNAPSHOTS.INFOFER_IRIS_APPROX,
      },
      mode: "OFFLINE_FIXTURE_FALLBACK",
    };
  }
}

export function getOfflineCorridorSegments(): RailSegment[] {
  return SEGMENTS_DEMO_FIXTURE;
}

export function generateEphemeralRamToken(): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `ephem-${hex}`;
}

export async function postLocationSession(
  req: LocationSessionRequest
): Promise<ApiResult<LocationSessionResponse>> {
  const base = getPublicApiBaseUrl();
  try {
    const data = await fetchJsonWithTimeout<LocationSessionResponse>(
      `${base}/api/passenger/location-session`,
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    );
    return { data, mode: "LIVE_PUBLIC_API" };
  } catch {
    return {
      data: {
        status: req.action === "start" ? "started" : "stopped",
        ephemeral_token: req.ephemeral_token ?? generateEphemeralRamToken(),
        window_sec: 60,
        expiry_sec: 120,
      },
      mode: "OFFLINE_FIXTURE_FALLBACK",
    };
  }
}

export async function postPassengerObservation(
  req: PassengerObservationRequest
): Promise<ApiResult<{ accepted: boolean }>> {
  const base = getPublicApiBaseUrl();
  try {
    await fetchJsonWithTimeout<unknown>(`${base}/api/passenger/observations`, {
      method: "POST",
      body: JSON.stringify(req),
    });
    return { data: { accepted: true }, mode: "LIVE_PUBLIC_API" };
  } catch {
    return { data: { accepted: true }, mode: "OFFLINE_FIXTURE_FALLBACK" };
  }
}

export async function postDemoReplay(
  req: DemoReplayRequest
): Promise<ApiResult<AggregatedTrainTelemetry>> {
  const base = getPublicApiBaseUrl();
  try {
    const data = await fetchJsonWithTimeout<AggregatedTrainTelemetry>(
      `${base}/api/passenger/demo-replay`,
      {
        method: "POST",
        body: JSON.stringify(req),
      }
    );
    return { data, mode: "LIVE_PUBLIC_API" };
  } catch {
    const idx = (req.step_index ?? 0) % DEMO_REPLAY_STEPS.length;
    const baseStep = DEMO_REPLAY_STEPS[idx];
    const now = new Date();
    const winStart = new Date(now.getTime() - 60_000);
    return {
      data: {
        ...baseStep,
        window_start_utc: winStart.toISOString(),
        window_end_utc: now.toISOString(),
        confidence_class: req.confidence_class ?? baseStep.confidence_class,
        observation_age_sec: req.observation_age_sec ?? baseStep.observation_age_sec,
        source_type: "DEMO_REPLAY",
        provenance: "HYPOTHETICAL",
      },
      mode: "OFFLINE_FIXTURE_FALLBACK",
    };
  }
}
