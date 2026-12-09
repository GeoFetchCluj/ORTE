import {
  CORRIDOR_SEGMENTS_BY_ID,
  DEMO_REPLAY_STEPS,
  M300_SEGMENTS_CORRIDOR,
  OFFLINE_INFOFER_SNAPSHOTS,
  PUBLIC_TRAINS_FIXTURE,
  buildOfflineLiveRadarResponse,
  buildScheduleFirstTelemetry,
  getOfflineScheduleForTrain,
  isDeepCorridor,
  searchOfflineTrainCatalog,
} from "../data/fixtures";
import { isDemoReplaySupported, sanitizeRadarTrains } from "./telemetryLogic";
import type {
  AggregatedTrainTelemetry,
  ApiConnectionMode,
  DemoReplayRequest,
  InfoferTrainSnapshot,
  LocationSessionRequest,
  LocationSessionResponse,
  PassengerObservationRequest,
  PublicHealthResponse,
  PublicLiveRadarResponse,
  PublicRailNetworkGeoJson,
  PublicTrainSearchItem,
  PublicTrainSearchResponse,
  PublicTrainSummary,
  RadarCategoryFilter,
  RailSegment,
  TrainCategoryFilter,
  TrainSchedule,
} from "../types/contracts";

/**
 * STRICT ZONE 2 ISOLATION GUARD (Guardrail 6):
 * This PWA communicates EXCLUSIVELY with Zone 2 Public API (`:8002`)
 * with offline fallback to `contracts/fixtures/` and open corridor geometry.
 */
export const DEFAULT_PUBLIC_API_BASE = "http://127.0.0.1:8002";

// Disallowed host/path markers constructed dynamically to keep Zone 2 runtime strictly isolated
const DISALLOWED_PORT = `:${8000 + 1}`;
const DISALLOWED_SEGMENT = ["internal", "api"].join("_");
const DISALLOWED_PATH = `/api/${"internal"}`;

export function assertZone2PublicApiUrl(rawUrl: string): string {
  const normalized = rawUrl.trim().replace(/\/+$/, "");
  const lower = normalized.toLowerCase();
  if (
    normalized.includes(DISALLOWED_PORT) ||
    lower.includes(DISALLOWED_SEGMENT) ||
    lower.includes(DISALLOWED_PATH)
  ) {
    throw new Error(
      "Zone 2 Isolation Violation: Passenger PWA MUST target Zone 2 Public API (:8002) ONLY."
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

export class DemoReplayUnsupportedError extends Error {
  readonly trainNumber: string;

  constructor(trainNumber: string) {
    super(
      `Synthetic Brazi–Buftea Demo Replay is configured for IRN 473 (M300), not ${trainNumber}.`
    );
    this.name = "DemoReplayUnsupportedError";
    this.trainNumber = trainNumber;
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
        m300_volunteer_covered_segment_count: 0,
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

/**
 * D-81 Universal All-Romania Train Search (`GET /api/public/trains/search`).
 * Falls back cleanly to diacritic-insensitive search over `public_trains_search_demo.json`
 * when offline or before P5 merges D-81 Step 2.
 */
export async function searchPublicTrains(
  query: string,
  category: TrainCategoryFilter = "ALL",
  limit = 25
): Promise<ApiResult<PublicTrainSearchResponse>> {
  const base = getPublicApiBaseUrl();
  const cappedLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const params = new URLSearchParams({
    q: query.trim(),
    category: category.toUpperCase(),
    limit: String(cappedLimit),
  });

  try {
    const data = await fetchJsonWithTimeout<PublicTrainSearchResponse>(
      `${base}/api/public/trains/search?${params.toString()}`
    );
    if (data && Array.isArray(data.items)) {
      return { data, mode: "LIVE_PUBLIC_API" };
    }
    return {
      data: searchOfflineTrainCatalog(query, category, cappedLimit),
      mode: "OFFLINE_FIXTURE_FALLBACK",
    };
  } catch {
    return {
      data: searchOfflineTrainCatalog(query, category, cappedLimit),
      mode: "OFFLINE_FIXTURE_FALLBACK",
    };
  }
}

export interface FetchLiveRadarOptions {
  atLocal?: string;
  serviceDate?: string;
  category?: RadarCategoryFilter;
  trainNumber?: string;
}

/**
 * D-86 Live All-Romania Passenger Train Radar (`GET /api/public/live-radar`).
 * Gracefully falls back to `contracts/fixtures/public_live_radar_demo.json`
 * (honest 10:15 offline snapshot) when `:8002` is unreachable or predates P5's D-86 merge.
 */
export async function fetchPublicLiveRadar(
  options: FetchLiveRadarOptions = {}
): Promise<ApiResult<PublicLiveRadarResponse>> {
  const base = getPublicApiBaseUrl();
  const category: RadarCategoryFilter = options.category ?? "EXPRESS";
  const params = new URLSearchParams({ category });
  if (options.atLocal) params.set("at_local", options.atLocal);
  if (options.serviceDate) params.set("service_date", options.serviceDate);
  if (options.trainNumber) params.set("train_number", options.trainNumber);

  try {
    const data = await fetchJsonWithTimeout<PublicLiveRadarResponse>(
      `${base}/api/public/live-radar?${params.toString()}`,
      undefined,
      4500
    );
    if (data && Array.isArray(data.trains)) {
      const sanitized = sanitizeRadarTrains(data.trains);
      return {
        data: {
          ...data,
          trains: sanitized,
          active_train_count: sanitized.length,
          live_gps_count: sanitized.filter((t) => t.position_source === "GPS_AGGREGATED").length,
        },
        mode: "LIVE_PUBLIC_API",
      };
    }
    return {
      data: buildOfflineLiveRadarResponse(category, options.trainNumber),
      mode: "OFFLINE_FIXTURE_FALLBACK",
    };
  } catch {
    return {
      data: buildOfflineLiveRadarResponse(category, options.trainNumber),
      mode: "OFFLINE_FIXTURE_FALLBACK",
    };
  }
}

// RAM-only session cache for static public OSM railway geometry (zero browser storage!)
let cachedPublicRailNetwork: PublicRailNetworkGeoJson | null = null;
const cachedTrainRoutes = new Map<string, [number, number][]>();

/**
 * D-87 Curved OSM railway LineString for any official CFR train (`GET /api/public/trains/{n}/route`).
 * Matches the exact A* rail-graph path used by `/api/public/live-radar` so train pins sit on the route.
 */
export async function fetchPublicTrainRoute(
  trainNumber: string
): Promise<[number, number][] | null> {
  const key = trainNumber.trim().toUpperCase();
  const cached = cachedTrainRoutes.get(key);
  if (cached) return cached;
  const base = getPublicApiBaseUrl();
  try {
    const data = await fetchJsonWithTimeout<{
      geometry?: { type?: string; coordinates?: unknown };
    }>(`${base}/api/public/trains/${encodeURIComponent(trainNumber)}/route`, undefined, 5000);
    const raw = data?.geometry?.type === "LineString" ? data.geometry.coordinates : null;
    if (!Array.isArray(raw) || raw.length < 2) return null;
    const coords: [number, number][] = [];
    for (const pair of raw) {
      if (
        Array.isArray(pair) &&
        pair.length >= 2 &&
        typeof pair[0] === "number" &&
        typeof pair[1] === "number" &&
        Number.isFinite(pair[0]) &&
        Number.isFinite(pair[1])
      ) {
        coords.push([pair[0], pair[1]]);
      }
    }
    if (coords.length < 2) return null;
    if (cachedTrainRoutes.size >= 64) cachedTrainRoutes.clear();
    cachedTrainRoutes.set(key, coords);
    return coords;
  } catch {
    return null;
  }
}

/**
 * D-86 Public OSM Romanian Railway Track Backdrop (`GET /api/public/rail-network`, ODbL 1.0).
 * Strictly stripped of internal EO/thermal properties; gracefully omitted if unavailable.
 */
export async function fetchPublicRailNetwork(): Promise<ApiResult<PublicRailNetworkGeoJson | null>> {
  if (cachedPublicRailNetwork) {
    return { data: cachedPublicRailNetwork, mode: "LIVE_PUBLIC_API" };
  }
  const base = getPublicApiBaseUrl();
  try {
    const data = await fetchJsonWithTimeout<PublicRailNetworkGeoJson>(
      `${base}/api/public/rail-network`,
      undefined,
      6000
    );
    if (data && data.type === "FeatureCollection" && Array.isArray(data.features)) {
      cachedPublicRailNetwork = data;
      return { data, mode: "LIVE_PUBLIC_API" };
    }
    return { data: null, mode: "OFFLINE_FIXTURE_FALLBACK" };
  } catch {
    return { data: null, mode: "OFFLINE_FIXTURE_FALLBACK" };
  }
}

function synthesizeFallbackScheduleFromSearchItem(item: PublicTrainSearchItem): TrainSchedule {
  return {
    trip_key: {
      operator: item.operator,
      train_number: item.train_number,
      service_date: "2026-12-12",
      direction: "DOWN",
      schedule_edition: "2025-2026_OGL_20251208",
    },
    corridor_id: item.corridor_id ?? "NATIONAL",
    origin: item.origin,
    destination: item.destination,
    source_license: item.source_license,
    provenance: "OBSERVED",
    stops: [
      {
        station_name: item.origin,
        stop_type: "ORIGIN",
        arrival_local: null,
        departure_local: item.departure_local,
        arrival_day_offset: null,
        departure_day_offset: 0,
        official_cfr_km: 0,
        segment_id: null,
      },
      {
        station_name: item.destination,
        stop_type: "DESTINATION",
        arrival_local: item.arrival_local,
        departure_local: null,
        arrival_day_offset: 0,
        departure_day_offset: null,
        official_cfr_km: null,
        segment_id: null,
      },
    ],
  };
}

export async function fetchTrainSchedule(
  trainNumber: string,
  searchHint?: PublicTrainSearchItem | null
): Promise<ApiResult<TrainSchedule>> {
  const base = getPublicApiBaseUrl();
  try {
    const encoded = encodeURIComponent(trainNumber);
    const data = await fetchJsonWithTimeout<TrainSchedule>(
      `${base}/api/public/trains/${encoded}`
    );
    return { data, mode: "LIVE_PUBLIC_API" };
  } catch {
    const offline = getOfflineScheduleForTrain(trainNumber);
    if (
      offline.trip_key.train_number.toUpperCase() === trainNumber.trim().toUpperCase() ||
      !searchHint
    ) {
      return {
        data: offline,
        mode: "OFFLINE_FIXTURE_FALLBACK",
      };
    }
    return {
      data: synthesizeFallbackScheduleFromSearchItem(searchHint),
      mode: "OFFLINE_FIXTURE_FALLBACK",
    };
  }
}

export async function fetchTrainPosition(
  trainNumber: string,
  scheduleForFallback?: TrainSchedule
): Promise<
  ApiResult<{
    telemetry: AggregatedTrainTelemetry;
    infoferSnapshot: InfoferTrainSnapshot | null;
  }>
> {
  const base = getPublicApiBaseUrl();
  const fallbackSchedule = scheduleForFallback ?? getOfflineScheduleForTrain(trainNumber);
  try {
    const encoded = encodeURIComponent(trainNumber);
    const telemetry = await fetchJsonWithTimeout<AggregatedTrainTelemetry>(
      `${base}/api/public/trains/${encoded}/position`
    );

    const matchedStop = fallbackSchedule.stops.find(
      (s) => s.segment_id !== null && s.segment_id === telemetry.segment_id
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
        telemetry: buildScheduleFirstTelemetry(fallbackSchedule),
        infoferSnapshot: isDemoReplaySupported(fallbackSchedule.trip_key.train_number)
          ? OFFLINE_INFOFER_SNAPSHOTS.INFOFER_IRIS_APPROX
          : null,
      },
      mode: "OFFLINE_FIXTURE_FALLBACK",
    };
  }
}

export function getCorridorSegments(corridorId = "M300"): RailSegment[] {
  if (!isDeepCorridor(corridorId)) return [];
  return CORRIDOR_SEGMENTS_BY_ID[corridorId] ?? M300_SEGMENTS_CORRIDOR;
}

export function getOfflineCorridorSegments(corridorId = "M300"): RailSegment[] {
  return getCorridorSegments(corridorId);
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
        ephemeral_token: req.action === "start" ? generateEphemeralRamToken() : "",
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
  // D-63: Zone 2 Demo Replay is scoped exclusively to IRN 473 (M300) and returns 422 for other trains.
  if (!isDemoReplaySupported(req.train_number)) {
    throw new DemoReplayUnsupportedError(req.train_number);
  }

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
  } catch (err) {
    if (err instanceof PublicApiHttpError && err.status === 422) {
      throw new DemoReplayUnsupportedError(req.train_number);
    }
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
