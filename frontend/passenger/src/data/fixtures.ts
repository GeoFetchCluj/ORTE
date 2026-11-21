import irn473ScheduleRaw from "@fixtures/irn473_schedule_demo.json";
import segmentsDemoRaw from "@fixtures/segments_demo.json";
import telemetryDemoRaw from "@fixtures/telemetry_demo.json";
import type {
  AggregatedTrainTelemetry,
  InfoferTrainSnapshot,
  PublicTrainSummary,
  RailSegment,
  TrainSchedule,
} from "../types/contracts";

export const IRN473_SCHEDULE_FIXTURE = irn473ScheduleRaw as TrainSchedule;
export const SEGMENTS_DEMO_FIXTURE = segmentsDemoRaw as RailSegment[];
export const TELEMETRY_DEMO_FIXTURE = telemetryDemoRaw as AggregatedTrainTelemetry;

export const PUBLIC_TRAINS_FIXTURE: PublicTrainSummary[] = [
  {
    train_number: IRN473_SCHEDULE_FIXTURE.trip_key.train_number,
    operator: IRN473_SCHEDULE_FIXTURE.trip_key.operator,
    corridor_id: IRN473_SCHEDULE_FIXTURE.corridor_id,
    origin: IRN473_SCHEDULE_FIXTURE.origin,
    destination: IRN473_SCHEDULE_FIXTURE.destination,
    service_date: IRN473_SCHEDULE_FIXTURE.trip_key.service_date,
    schedule_edition: IRN473_SCHEDULE_FIXTURE.trip_key.schedule_edition,
    source_license: IRN473_SCHEDULE_FIXTURE.source_license,
    provenance: "OBSERVED",
  },
];

/**
 * Deterministic offline Infofer cached snapshot for schedule-first / 0-GPS utility.
 * Clearly distinguishes INFOFER_IRIS_APPROX (station-passage approximation) vs
 * INFOFER_OPERATOR_GPS (TFC/ATC operator GPS) per Guardrail 7.
 */
export const OFFLINE_INFOFER_SNAPSHOTS: Record<
  "INFOFER_IRIS_APPROX" | "INFOFER_OPERATOR_GPS",
  InfoferTrainSnapshot
> = {
  INFOFER_IRIS_APPROX: {
    trip_key: IRN473_SCHEDULE_FIXTURE.trip_key,
    source_type: "INFOFER_IRIS_APPROX",
    last_station: "Brazi",
    delay_min: 4,
    fetched_at_utc: "2026-12-12T08:53:00Z",
    is_cached_fallback: true,
    provenance: "OBSERVED",
  },
  INFOFER_OPERATOR_GPS: {
    trip_key: IRN473_SCHEDULE_FIXTURE.trip_key,
    source_type: "INFOFER_OPERATOR_GPS",
    last_station: "Brazi",
    delay_min: 2,
    fetched_at_utc: "2026-12-12T08:53:30Z",
    is_cached_fallback: true,
    provenance: "OBSERVED",
  },
};

/**
 * Default 0-GPS schedule-first position payload: immediately useful with 0 contributors.
 */
export function buildScheduleFirstTelemetry(
  schedule: TrainSchedule = IRN473_SCHEDULE_FIXTURE
): AggregatedTrainTelemetry {
  const nowIso = new Date().toISOString();
  return {
    trip_key: schedule.trip_key,
    segment_id: "M300_SEG_001",
    progress_m: 0,
    window_start_utc: nowIso,
    window_end_utc: nowIso,
    observation_age_sec: 0,
    source_type: "SCHEDULE",
    confidence_class: "NONE",
    provenance: "OBSERVED",
  };
}

/**
 * Geographic anchor coordinates along Romanian Corridor M300 for offline-safe MapLibre rendering.
 * Brazi -> Crivina -> Peris -> Buftea anchors align directly with contracts/fixtures/segments_demo.json.
 */
export interface CorridorStationAnchor {
  station_name: string;
  lat: number;
  lon: number;
  official_cfr_km: number;
  is_hotspot?: boolean;
}

export const M300_STATION_ANCHORS: CorridorStationAnchor[] = [
  { station_name: "Brașov", lat: 45.6606, lon: 25.6136, official_cfr_km: 166.3 },
  { station_name: "Predeal", lat: 45.5025, lon: 25.5761, official_cfr_km: 140.4 },
  { station_name: "Ploiești Vest", lat: 44.9296, lon: 25.9936, official_cfr_km: 59.0 },
  { station_name: "Brazi", lat: 44.8492, lon: 26.0185, official_cfr_km: 50.2, is_hotspot: true },
  { station_name: "Crivina", lat: 44.7690, lon: 26.0005, official_cfr_km: 39.8, is_hotspot: true },
  { station_name: "Periș", lat: 44.6775, lon: 25.9840, official_cfr_km: 29.4, is_hotspot: true },
  { station_name: "Buftea", lat: 44.5655, lon: 25.9488, official_cfr_km: 20.5, is_hotspot: true },
  { station_name: "București Nord", lat: 44.4468, lon: 26.0743, official_cfr_km: 0.0 },
];

/**
 * Deterministic sequence for HYPOTHETICAL Synthetic Demo Replay (offline-safe).
 */
export const DEMO_REPLAY_STEPS: AggregatedTrainTelemetry[] = [
  {
    ...TELEMETRY_DEMO_FIXTURE,
    segment_id: "M300_SEG_001",
    progress_m: 180.0,
    observation_age_sec: 12,
    source_type: "DEMO_REPLAY",
    confidence_class: "HIGH_CONCORDANT",
    provenance: "HYPOTHETICAL",
  },
  {
    ...TELEMETRY_DEMO_FIXTURE,
    segment_id: "M300_SEG_001",
    progress_m: 640.0,
    observation_age_sec: 18,
    source_type: "DEMO_REPLAY",
    confidence_class: "HIGH_CONCORDANT",
    provenance: "HYPOTHETICAL",
  },
  {
    ...TELEMETRY_DEMO_FIXTURE,
    segment_id: "M300_SEG_002",
    progress_m: 410.0,
    observation_age_sec: 15,
    source_type: "DEMO_REPLAY",
    confidence_class: "HIGH_CONCORDANT",
    provenance: "HYPOTHETICAL",
  },
  {
    ...TELEMETRY_DEMO_FIXTURE,
    segment_id: "M300_SEG_002",
    progress_m: 890.0,
    observation_age_sec: 22,
    source_type: "DEMO_REPLAY",
    confidence_class: "HIGH_CONCORDANT",
    provenance: "HYPOTHETICAL",
  },
  {
    ...TELEMETRY_DEMO_FIXTURE,
    segment_id: "M300_SEG_003",
    progress_m: 520.0,
    observation_age_sec: 19,
    source_type: "DEMO_REPLAY",
    confidence_class: "HIGH_CONCORDANT",
    provenance: "HYPOTHETICAL",
  },
];
