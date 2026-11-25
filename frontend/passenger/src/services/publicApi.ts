import {
  DEMO_REPLAY_STEPS,
  IRN473_OFFICIAL_FALLBACK,
  M300_SEGMENTS_CORRIDOR,
  OFFLINE_INFOFER_SNAPSHOTS,
  PUBLIC_TRAINS_FIXTURE,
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
 * with offline fallback to `contracts/fixtures/` and open M300 corridor geometry.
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

export class PublicApiHttpError extends Error {
  readonly status: number;

  constructor(status: number, message?: string) {
    super(message ?? `HTTP ${status} from Public API`);
    this.name = "PublicApiHttpError";
    this.status = status;
  }
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init?: RequestInit,
  timeoutMs = 3000
): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (init?.body) {
      headers["Content-Type"] = "application/json";
    }
    const resp = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        ...headers,
        ...(init?.headers as Record<string, string> | undefined),
      },
    });
    if (!resp.ok) {
      throw new PublicApiHttpError(resp.status);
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
    return { data: IRN473_OFFICIAL_FALLBACK, mode: "OFFLINE_FIXTURE_FALLBACK" };
  }
}

export async function fetchTrainPosition(
  trainNumber: string,
  scheduleForFallback: TrainSchedule = IRN473_OFFICIAL_FALLBACK
): Promise<
  ApiResult<{
    telemetry: AggregatedTrainTelemetry;
    infoferSnapshot: InfoferTrainSnapshot | null;
  }>
> {
  const base = getPublicApiBaseUrl();
  try {
    const encoded = encodeURIComponent(trainNumber);
    const telemetry = await fetchJsonWithTimeout<AggregatedTrainTelemetry>(
      `${base}/api/public/trains/${encoded}/position`
    );

    const matchedStop = scheduleForFallback.stops.find(
      (s) => s.segment_id === telemetry.segment_id
    );
    const liveInfoferSnapshot: InfoferTrainSnapshot | null =
      telemetry.source_type === "INFOFER_OPERATOR_GPS" ||
      telemetry.source_type === "INFOFER_IRIS_APPROX"
        ? {
            trip_key: telemetry.trip_key,
            source_type: telemetry.source_type,
            last_station: matchedStop?.station_name ?? telemetry.segment_id,
            delay_min: null,
            fetched_at_utc: telemetry.window_end_utc,
            is_cached_fallback: false,
            provenance: "OBSERVED",
          }
        : null;

    return {
      data: {
        telemetry,
        infoferSnapshot: liveInfoferSnapshot,
      },
      mode: "LIVE_PUBLIC_API",
    };
  } catch {
    return {
      data: {
        telemetry: buildScheduleFirstTelemetry(scheduleForFallback),
        infoferSnapshot: OFFLINE_INFOFER_SNAPSHOTS.INFOFER_IRIS_APPROX,
      },
      mode: "OFFLINE_FIXTURE_FALLBACK",
    };
  }
}

export function getCorridorSegments(): RailSegment[] {
  return M300_SEGMENTS_CORRIDOR;
}

export function getOfflineCorridorSegments(): RailSegment[] {
  return M300_SEGMENTS_CORRIDOR;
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
  // Strict schema compliance (`extra="forbid"` on Zone 2 Public API):
  // omit `ephemeral_token` when starting so `:8002` mints a server-generated token.
  const payload: LocationSessionRequest =
    req.action === "start"
      ? {
          action: "start",
          train_number: req.train_number,
          consent_granted: req.consent_granted,
        }
      : {
          action: "stop",
          train_number: req.train_number,
          ephemeral_token: req.ephemeral_token,
          consent_granted: req.consent_granted,
        };

  try {
    const data = await fetchJsonWithTimeout<LocationSessionResponse>(
      `${base}/api/passenger/location-session`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    );
    return { data, mode: "LIVE_PUBLIC_API" };
  } catch (err) {
    if (err instanceof PublicApiHttpError && (err.status === 403 || err.status === 422)) {
      throw err;
    }
    return {
      data: {
        status: req.action === "start" ? "started" : "stopped",
        ephemeral_token:
          req.action === "start" ? generateEphemeralRamToken() : "",
        window_sec: 60,
        expiry_sec: 120,
      },
      mode: "OFFLINE_FIXTURE_FALLBACK",
    };
  }
}

export interface ObservationSubmitResult {
  accepted: boolean;
  sessionExpired?: boolean;
  rejectedReason?: string;
}

export async function postPassengerObservation(
  req: PassengerObservationRequest
): Promise<ApiResult<ObservationSubmitResult>> {
  const base = getPublicApiBaseUrl();
  // Strict schema compliance (`extra="forbid"`): send ONLY projected corridor fields
  const payload: PassengerObservationRequest = {
    ephemeral_token: req.ephemeral_token,
    trip_key: {
      operator: req.trip_key.operator,
      train_number: req.trip_key.train_number,
      service_date: req.trip_key.service_date,
      direction: req.trip_key.direction,
      schedule_edition: req.trip_key.schedule_edition,
    },
    segment_id: req.segment_id,
    progress_m: req.progress_m,
    observed_at_utc: req.observed_at_utc,
  };

  try {
    await fetchJsonWithTimeout<unknown>(`${base}/api/passenger/observations`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return { data: { accepted: true }, mode: "LIVE_PUBLIC_API" };
  } catch (err) {
    if (err instanceof PublicApiHttpError) {
      if (err.status === 401) {
        return {
          data: {
            accepted: false,
            sessionExpired: true,
            rejectedReason: "Your ephemeral sharing session expired after 120 s of inactivity.",
          },
          mode: "LIVE_PUBLIC_API",
        };
      }
      if (err.status === 422) {
        return {
          data: {
            accepted: false,
            rejectedReason: "Observation outside active corridor window.",
          },
          mode: "LIVE_PUBLIC_API",
        };
      }
    }
    return { data: { accepted: true }, mode: "OFFLINE_FIXTURE_FALLBACK" };
  }
}

export async function postDemoReplay(
  req: DemoReplayRequest
): Promise<ApiResult<AggregatedTrainTelemetry>> {
  const base = getPublicApiBaseUrl();
  const payload: DemoReplayRequest = {
    train_number: req.train_number,
    ...(req.step_index !== undefined ? { step_index: Math.max(0, Math.floor(req.step_index)) } : {}),
    ...(req.confidence_class !== undefined ? { confidence_class: req.confidence_class } : {}),
    ...(req.observation_age_sec !== undefined
      ? { observation_age_sec: Math.max(0, Math.floor(req.observation_age_sec)) }
      : {}),
  };

  try {
    const data = await fetchJsonWithTimeout<AggregatedTrainTelemetry>(
      `${base}/api/passenger/demo-replay`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    );
    return { data, mode: "LIVE_PUBLIC_API" };
  } catch {
    const idx = (req.step_index ?? 0) % DEMO_REPLAY_STEPS.length;
    const baseStep = DEMO_REPLAY_STEPS[idx];
    const ageSec = Math.max(0, Math.floor(req.observation_age_sec ?? baseStep.observation_age_sec));
    const observedAt = new Date(Date.now() - ageSec * 1000);
    const winStart = new Date(observedAt.getTime() - 60_000);
    return {
      data: {
        ...baseStep,
        window_start_utc: winStart.toISOString(),
        window_end_utc: observedAt.toISOString(),
        confidence_class: req.confidence_class ?? baseStep.confidence_class,
        observation_age_sec: ageSec,
        source_type: "DEMO_REPLAY",
        provenance: "HYPOTHETICAL",
      },
      mode: "OFFLINE_FIXTURE_FALLBACK",
    };
  }
}
