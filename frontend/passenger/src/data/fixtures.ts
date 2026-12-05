import irn473ScheduleRaw from "@fixtures/irn473_schedule_demo.json";
import segmentsDemoRaw from "@fixtures/segments_demo.json";
import telemetryDemoRaw from "@fixtures/telemetry_demo.json";
import ir1581OfficialRaw from "./ir1581_m800_official.json";
import ir1661OfficialRaw from "./ir1661_m500_official.json";
import irn473OfficialRaw from "./irn473_m300_official.json";
import m300SegmentsRaw from "./m300_segments.json";
import m500SegmentsRaw from "./m500_segments.json";
import m800SegmentsRaw from "./m800_segments.json";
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
 * Zone 2's 5-step Brazi–Buftea Demo Replay is configured exclusively for IRN 473 (M300) per D-63.
 */
export const DEMO_REPLAY_TRAIN = "IRN 473";

/**
 * Real committed open OSM corridor segments (589 total across M300/M800/M500)
 * & official CFR Călători 2025–2026 anchor schedules (`OGL-ROU-1.0`, D-58 / D-60 / D-63).
 */
export const M300_SEGMENTS_CORRIDOR = m300SegmentsRaw as RailSegment[];
export const M800_SEGMENTS_CORRIDOR = m800SegmentsRaw as RailSegment[];
export const M500_SEGMENTS_CORRIDOR = m500SegmentsRaw as RailSegment[];

export const CORRIDOR_SEGMENTS_BY_ID: Record<string, RailSegment[]> = {
  M300: M300_SEGMENTS_CORRIDOR,
  M800: M800_SEGMENTS_CORRIDOR,
  M500: M500_SEGMENTS_CORRIDOR,
};

export const IRN473_OFFICIAL_FALLBACK = irn473OfficialRaw as TrainSchedule;
export const IR1581_OFFICIAL_FALLBACK = ir1581OfficialRaw as TrainSchedule;
export const IR1661_OFFICIAL_FALLBACK = ir1661OfficialRaw as TrainSchedule;

export const OFFICIAL_SCHEDULES_BY_TRAIN: Record<string, TrainSchedule> = {
  "IRN 473": IRN473_OFFICIAL_FALLBACK,
  "IR 1581": IR1581_OFFICIAL_FALLBACK,
  "IR 1661": IR1661_OFFICIAL_FALLBACK,
};

function normalizeTrainKey(raw: string): string {
  return raw.toUpperCase().replace(/[^0-9A-Z]/g, "");
}

export function getOfflineScheduleForTrain(trainNumber: string): TrainSchedule {
  const key = normalizeTrainKey(trainNumber);
  for (const sched of Object.values(OFFICIAL_SCHEDULES_BY_TRAIN)) {
    const designation = sched.trip_key.train_number;
    const numericSuffix = designation.split(" ").pop() ?? "";
    if (key === normalizeTrainKey(designation) || key === normalizeTrainKey(numericSuffix)) {
      return sched;
    }
  }
  return IRN473_OFFICIAL_FALLBACK;
}

function summarizeSchedule(schedule: TrainSchedule): PublicTrainSummary {
  return {
    train_number: schedule.trip_key.train_number,
    operator: schedule.trip_key.operator,
    corridor_id: schedule.corridor_id,
    origin: schedule.origin,
    destination: schedule.destination,
    service_date: schedule.trip_key.service_date,
    schedule_edition: schedule.trip_key.schedule_edition,
    source_license: schedule.source_license,
    provenance: "OBSERVED",
  };
}

/**
 * Full 3-train official CFR 2025–2026 catalog mirroring Zone 2 `GET /api/public/trains` (D-63).
 */
export const PUBLIC_TRAINS_FIXTURE: PublicTrainSummary[] = [
  summarizeSchedule(IRN473_OFFICIAL_FALLBACK),
  summarizeSchedule(IR1581_OFFICIAL_FALLBACK),
  summarizeSchedule(IR1661_OFFICIAL_FALLBACK),
];

/**
 * Deterministic offline Infofer cached snapshots for 0-GPS fallback & demo comparison (IRN 473).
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
 * Default 0-GPS schedule-first position payload: anchors on the first corridor-linked
 * timetable stop (matching Zone 2 Public API `GET /api/public/trains/{n}/position`).
 */
export function buildScheduleFirstTelemetry(
  schedule: TrainSchedule = IRN473_OFFICIAL_FALLBACK
): AggregatedTrainTelemetry {
  const nowIso = new Date().toISOString();
  const corridorPrefix = `${schedule.corridor_id}_SEG_`;
  const firstLinkedSegment =
    schedule.stops.find(
      (stop) => stop.segment_id !== null && stop.segment_id.startsWith(corridorPrefix)
    )?.segment_id ??
    schedule.stops.find((stop) => stop.segment_id !== null)?.segment_id ??
    `${schedule.corridor_id}_SEG_001`;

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
 * Geographic station anchors along Romanian Corridors M300, M800, and M500 aligned with real
 * `segments_<corridor>.parquet` segment IDs (D-34 / D-58 / D-60) for MapLibre rendering.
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

function buildAnchorsFromSchedule(
  schedule: TrainSchedule,
  segments: RailSegment[],
  majorSegmentIds: Set<string>,
  shortLabels: Record<string, string>
): CorridorStationAnchor[] {
  const segById = new Map(segments.map((s) => [s.segment_id, s]));
  const anchors: CorridorStationAnchor[] = [];
  for (const stop of schedule.stops) {
    if (!stop.segment_id) continue;
    const seg = segById.get(stop.segment_id);
    if (!seg) continue;
    anchors.push({
      station_name: stop.station_name,
      short_label:
        shortLabels[stop.segment_id] ??
        stop.station_name.replace(/\s+Gr\.A$/i, "").replace(/\s+Hm\.$/i, ""),
      segment_id: stop.segment_id,
      lat: seg.center_lat,
      lon: seg.center_lon,
      official_cfr_km: stop.official_cfr_km ?? 0,
      is_major: majorSegmentIds.has(stop.segment_id),
    });
  }
  return anchors;
}

export const M800_STATION_ANCHORS: CorridorStationAnchor[] = buildAnchorsFromSchedule(
  IR1581_OFFICIAL_FALLBACK,
  M800_SEGMENTS_CORRIDOR,
  new Set(["M800_SEG_001", "M800_SEG_147", "M800_SEG_223"]),
  {
    M800_SEG_001: "București N.",
    M800_SEG_147: "Fetești",
    M800_SEG_223: "Constanța",
  }
);

export const M500_STATION_ANCHORS: CorridorStationAnchor[] = buildAnchorsFromSchedule(
  IR1661_OFFICIAL_FALLBACK,
  M500_SEGMENTS_CORRIDOR,
  new Set(["M500_SEG_001", "M500_SEG_062", "M500_SEG_131", "M500_SEG_200"]),
  {
    M500_SEG_001: "București N.",
    M500_SEG_062: "Ploiești Sud",
    M500_SEG_131: "Buzău",
    M500_SEG_200: "Focșani",
  }
);

export const CORRIDOR_ANCHORS_BY_ID: Record<string, CorridorStationAnchor[]> = {
  M300: M300_STATION_ANCHORS,
  M800: M800_STATION_ANCHORS,
  M500: M500_STATION_ANCHORS,
};

/**
 * Deterministic 5-step Brazi -> Buftea sequence matching P5 `:8002`
 * `POST /api/passenger/demo-replay` (`M300_SEG_116`, `123`, `128`, `138`, `151`) for IRN 473.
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
