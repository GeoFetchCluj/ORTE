import irn473ScheduleRaw from "@fixtures/irn473_schedule_demo.json";
import segmentsDemoRaw from "@fixtures/segments_demo.json";
import telemetryDemoRaw from "@fixtures/telemetry_demo.json";
import irn473OfficialRaw from "./irn473_m300_official.json";
import m300SegmentsRaw from "./m300_segments.json";
import type {
  AggregatedTrainTelemetry,
  InfoferTrainSnapshot,
  PublicTrainSummary,
  RailSegment,
  TrainSchedule,
} from "../types/contracts";

/**
 * Frozen contract fixtures from `contracts/fixtures/` (read-only @fixtures alias).
 */
export const IRN473_SCHEDULE_FIXTURE = irn473ScheduleRaw as TrainSchedule;
export const SEGMENTS_DEMO_FIXTURE = segmentsDemoRaw as RailSegment[];
export const TELEMETRY_DEMO_FIXTURE = telemetryDemoRaw as AggregatedTrainTelemetry;

/**
 * Real committed M300 corridor geometry (166 ~1 km OSM segments in EPSG:3844,
 * Brașov M300_SEG_001 -> București Nord M300_SEG_166) & official CFR XML IRN 473
 * overnight Demo Day timetable (service_date = 2026-12-11, +1d morning arrival).
 * Aligns 1:1 with Zone 2 Public API (`:8002`) per D-27 / D-34.
 */
export const M300_SEGMENTS_CORRIDOR = m300SegmentsRaw as RailSegment[];
export const IRN473_OFFICIAL_FALLBACK = irn473OfficialRaw as TrainSchedule;

export const PUBLIC_TRAINS_FIXTURE: PublicTrainSummary[] = [
  {
    train_number: IRN473_OFFICIAL_FALLBACK.trip_key.train_number,
    operator: IRN473_OFFICIAL_FALLBACK.trip_key.operator,
    corridor_id: IRN473_OFFICIAL_FALLBACK.corridor_id,
    origin: IRN473_OFFICIAL_FALLBACK.origin,
    destination: IRN473_OFFICIAL_FALLBACK.destination,
    service_date: IRN473_OFFICIAL_FALLBACK.trip_key.service_date,
    schedule_edition: IRN473_OFFICIAL_FALLBACK.trip_key.schedule_edition,
    source_license: IRN473_OFFICIAL_FALLBACK.source_license,
    provenance: "OBSERVED",
  },
];

/**
 * Deterministic offline Infofer cached snapshots for 0-GPS fallback & demo comparison.
 * Explicitly distinguishes INFOFER_IRIS_APPROX (station-passage approximation) vs
 * INFOFER_OPERATOR_GPS (TFC/ATC operator GPS) per Guardrail 7.
 */
export const OFFLINE_INFOFER_SNAPSHOTS: Record<
  "INFOFER_IRIS_APPROX" | "INFOFER_OPERATOR_GPS",
  InfoferTrainSnapshot
> = {
  INFOFER_IRIS_APPROX: {
    trip_key: IRN473_OFFICIAL_FALLBACK.trip_key,
    source_type: "INFOFER_IRIS_APPROX",
    last_station: "Brazi",
    delay_min: 4,
    fetched_at_utc: "2026-12-12T08:10:00Z",
    is_cached_fallback: true,
    provenance: "OBSERVED",
  },
  INFOFER_OPERATOR_GPS: {
    trip_key: IRN473_OFFICIAL_FALLBACK.trip_key,
    source_type: "INFOFER_OPERATOR_GPS",
    last_station: "Brazi",
    delay_min: 2,
    fetched_at_utc: "2026-12-12T08:10:30Z",
    is_cached_fallback: true,
    provenance: "OBSERVED",
  },
};

/**
 * Default 0-GPS schedule-first position payload: anchors on the first M300-linked
 * timetable stop (matching Zone 2 Public API `GET /api/public/trains/{n}/position`).
 */
export function buildScheduleFirstTelemetry(
  schedule: TrainSchedule = IRN473_OFFICIAL_FALLBACK
): AggregatedTrainTelemetry {
  const nowIso = new Date().toISOString();
  const firstLinkedSegment =
    schedule.stops.find((stop) => stop.segment_id !== null)?.segment_id ?? "M300_SEG_001";

  return {
    trip_key: schedule.trip_key,
    segment_id: firstLinkedSegment,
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
 * Geographic station anchors along Romanian Corridor M300 aligned with real
 * `segments_m300.parquet` segment IDs (D-34) for MapLibre rendering.
 */
export interface CorridorStationAnchor {
  station_name: string;
  short_label: string;
  segment_id: string;
  lat: number;
  lon: number;
  official_cfr_km: number;
  is_hotspot?: boolean;
  is_major?: boolean;
}

export const M300_STATION_ANCHORS: CorridorStationAnchor[] = [
  {
    station_name: "Brașov",
    short_label: "Brașov",
    segment_id: "M300_SEG_001",
    lat: 45.66078,
    lon: 25.62028,
    official_cfr_km: 460.6,
    is_major: true,
  },
  {
    station_name: "Timișu de Sus",
    short_label: "Timișu de Sus",
    segment_id: "M300_SEG_017",
    lat: 45.54279,
    lon: 25.58809,
    official_cfr_km: 476.9,
  },
  {
    station_name: "Predeal",
    short_label: "Predeal",
    segment_id: "M300_SEG_027",
    lat: 45.50031,
    lon: 25.57454,
    official_cfr_km: 486.9,
    is_major: true,
  },
  {
    station_name: "Sinaia",
    short_label: "Sinaia",
    segment_id: "M300_SEG_046",
    lat: 45.34901,
    lon: 25.55422,
    official_cfr_km: 505.7,
  },
  {
    station_name: "Câmpina",
    short_label: "Câmpina",
    segment_id: "M300_SEG_076",
    lat: 45.11801,
    lon: 25.73517,
    official_cfr_km: 535.1,
  },
  {
    station_name: "Ploiești Vest",
    short_label: "Ploiești V.",
    segment_id: "M300_SEG_109",
    lat: 44.92145,
    lon: 25.99979,
    official_cfr_km: 567.9,
    is_major: true,
  },
  {
    station_name: "Brazi",
    short_label: "Brazi",
    segment_id: "M300_SEG_116",
    lat: 44.8586,
    lon: 26.02802,
    official_cfr_km: 575.5,
    is_hotspot: true,
    is_major: true,
  },
  {
    station_name: "Crivina",
    short_label: "Crivina",
    segment_id: "M300_SEG_128",
    lat: 44.75518,
    lon: 26.02597,
    official_cfr_km: 587.2,
    is_hotspot: true,
  },
  {
    station_name: "Periș",
    short_label: "Periș",
    segment_id: "M300_SEG_138",
    lat: 44.67394,
    lon: 25.99422,
    official_cfr_km: 596.7,
    is_hotspot: true,
  },
  {
    station_name: "Buftea",
    short_label: "Buftea",
    segment_id: "M300_SEG_151",
    lat: 44.55938,
    lon: 25.95845,
    official_cfr_km: 610.0,
    is_hotspot: true,
    is_major: true,
  },
  {
    station_name: "București Nord",
    short_label: "București N.",
    segment_id: "M300_SEG_166",
    lat: 44.44994,
    lon: 26.06884,
    official_cfr_km: 626.9,
    is_major: true,
  },
];

export interface DemoReplayStepMeta {
  label: string;
  segment_id: string;
  progress_m: number;
  telemetry: AggregatedTrainTelemetry;
}

/**
 * Deterministic 5-step Brazi -> Buftea sequence matching P5 `:8002`
 * `POST /api/passenger/demo-replay` (`M300_SEG_116`, `123`, `128`, `138`, `151`).
 */
export const DEMO_REPLAY_STEPS: AggregatedTrainTelemetry[] = [
  {
    ...TELEMETRY_DEMO_FIXTURE,
    trip_key: IRN473_OFFICIAL_FALLBACK.trip_key,
    segment_id: "M300_SEG_116",
    progress_m: 0.0,
    observation_age_sec: 10,
    source_type: "DEMO_REPLAY",
    confidence_class: "HIGH_CONCORDANT",
    provenance: "HYPOTHETICAL",
  },
  {
    ...TELEMETRY_DEMO_FIXTURE,
    trip_key: IRN473_OFFICIAL_FALLBACK.trip_key,
    segment_id: "M300_SEG_123",
    progress_m: 420.0,
    observation_age_sec: 14,
    source_type: "DEMO_REPLAY",
    confidence_class: "HIGH_CONCORDANT",
    provenance: "HYPOTHETICAL",
  },
  {
    ...TELEMETRY_DEMO_FIXTURE,
    trip_key: IRN473_OFFICIAL_FALLBACK.trip_key,
    segment_id: "M300_SEG_128",
    progress_m: 0.0,
    observation_age_sec: 16,
    source_type: "DEMO_REPLAY",
    confidence_class: "HIGH_CONCORDANT",
    provenance: "HYPOTHETICAL",
  },
  {
    ...TELEMETRY_DEMO_FIXTURE,
    trip_key: IRN473_OFFICIAL_FALLBACK.trip_key,
    segment_id: "M300_SEG_138",
    progress_m: 0.0,
    observation_age_sec: 18,
    source_type: "DEMO_REPLAY",
    confidence_class: "HIGH_CONCORDANT",
    provenance: "HYPOTHETICAL",
  },
  {
    ...TELEMETRY_DEMO_FIXTURE,
    trip_key: IRN473_OFFICIAL_FALLBACK.trip_key,
    segment_id: "M300_SEG_151",
    progress_m: 0.0,
    observation_age_sec: 12,
    source_type: "DEMO_REPLAY",
    confidence_class: "HIGH_CONCORDANT",
    provenance: "HYPOTHETICAL",
  },
];

export const DEMO_REPLAY_STEP_LABELS = [
  "Brazi (M300_SEG_116)",
  "Brazi → Crivina (M300_SEG_123)",
  "Crivina Hm. (M300_SEG_128)",
  "Periș (M300_SEG_138)",
  "Buftea Hm. (M300_SEG_151)",
];
