import irn473ScheduleRaw from "@fixtures/irn473_schedule_demo.json";
import publicLiveRadarRaw from "@fixtures/public_live_radar_demo.json";
import publicTrainsSearchRaw from "@fixtures/public_trains_search_demo.json";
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
  PublicLiveRadarResponse,
  PublicLiveRadarTrain,
  PublicTrainSearchItem,
  PublicTrainSearchResponse,
  PublicTrainSummary,
  RadarCategoryFilter,
  RailSegment,
  TrainCategoryFilter,
  TrainSchedule,
} from "../types/contracts";

/**
 * Frozen contract fixtures from `contracts/fixtures/` (read-only @fixtures alias).
 */
export const IRN473_SCHEDULE_FIXTURE = irn473ScheduleRaw as TrainSchedule;
export const SEGMENTS_DEMO_FIXTURE = segmentsDemoRaw as RailSegment[];
export const TELEMETRY_DEMO_FIXTURE = telemetryDemoRaw as AggregatedTrainTelemetry;
export const PUBLIC_TRAINS_SEARCH_FIXTURE =
  publicTrainsSearchRaw as PublicTrainSearchResponse;
export const PUBLIC_LIVE_RADAR_FIXTURE =
  publicLiveRadarRaw as PublicLiveRadarResponse;

/**
 * Zone 2's 5-step Brazi–Buftea Demo Replay is configured exclusively for IRN 473 (M300) per D-63.
 */
export const DEMO_REPLAY_TRAIN = "IRN 473";

export const DEEP_CORRIDOR_IDS = new Set(["M300", "M800", "M500"]);

export function isDeepCorridor(corridorId: string | null | undefined): boolean {
  return Boolean(corridorId && DEEP_CORRIDOR_IDS.has(corridorId.toUpperCase()));
}

/**
 * Diacritic-insensitive Romanian normalizer for search matching
 * (`Brașov` == `Brasov`, `Timișoara` == `Timisoara`, `Iași` == `Iasi`, `Lőkösháza` == `Lokoshaza`).
 */
export function normalizeRomanianSearchText(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[șş]/gi, "s")
    .replace(/[țţ]/gi, "t")
    .replace(/[ăâ]/gi, "a")
    .replace(/[î]/gi, "i")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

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

/**
 * Authentic offline all-Romania non-corridor schedules matching `public_trains_search_demo.json`
 * (`IC 531` București Nord -> Cluj-Napoca & `IR 1691` București Nord -> Timișoara Nord)
 * with real OSM WGS84 station coordinates so D-81 works seamlessly offline and before P5 merges.
 */
export const IC531_NATIONAL_FALLBACK: TrainSchedule = {
  trip_key: {
    operator: "CFR Călători",
    train_number: "IC 531",
    service_date: "2026-12-12",
    direction: "UP",
    schedule_edition: "2025-2026_OGL_20251208",
  },
  corridor_id: "NATIONAL",
  origin: "București Nord",
  destination: "Cluj-Napoca",
  source_license: "OGL-ROU-1.0",
  provenance: "OBSERVED",
  stops: [
    {
      station_name: "București Nord",
      stop_type: "ORIGIN",
      arrival_local: null,
      departure_local: "06:00",
      arrival_day_offset: null,
      departure_day_offset: 0,
      official_cfr_km: 0.0,
      segment_id: null,
      lat: 44.44994,
      lon: 26.06884,
    },
    {
      station_name: "Ploiești Vest",
      stop_type: "COMMERCIAL",
      arrival_local: "06:41",
      departure_local: "06:43",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 59.0,
      segment_id: null,
      lat: 44.92145,
      lon: 25.99979,
    },
    {
      station_name: "Sinaia",
      stop_type: "COMMERCIAL",
      arrival_local: "07:32",
      departure_local: "07:34",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 121.2,
      segment_id: null,
      lat: 45.34901,
      lon: 25.55422,
    },
    {
      station_name: "Predeal",
      stop_type: "COMMERCIAL",
      arrival_local: "07:56",
      departure_local: "07:58",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 140.4,
      segment_id: null,
      lat: 45.50031,
      lon: 25.57454,
    },
    {
      station_name: "Brașov",
      stop_type: "COMMERCIAL",
      arrival_local: "08:28",
      departure_local: "08:40",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 166.3,
      segment_id: null,
      lat: 45.66078,
      lon: 25.62028,
    },
    {
      station_name: "Sighișoara",
      stop_type: "COMMERCIAL",
      arrival_local: "10:42",
      departure_local: "10:45",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 294.6,
      segment_id: null,
      lat: 46.2244,
      lon: 24.7908,
    },
    {
      station_name: "Mediaș",
      stop_type: "COMMERCIAL",
      arrival_local: "11:24",
      departure_local: "11:26",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 332.9,
      segment_id: null,
      lat: 46.1672,
      lon: 24.3519,
    },
    {
      station_name: "Teiuș",
      stop_type: "COMMERCIAL",
      arrival_local: "12:35",
      departure_local: "12:42",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 396.4,
      segment_id: null,
      lat: 46.1997,
      lon: 23.6817,
    },
    {
      station_name: "Câmpia Turzii",
      stop_type: "COMMERCIAL",
      arrival_local: "14:18",
      departure_local: "14:20",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 447.0,
      segment_id: null,
      lat: 46.5442,
      lon: 23.8842,
    },
    {
      station_name: "Cluj-Napoca",
      stop_type: "DESTINATION",
      arrival_local: "15:25",
      departure_local: null,
      arrival_day_offset: 0,
      departure_day_offset: null,
      official_cfr_km: 497.0,
      segment_id: null,
      lat: 46.78462,
      lon: 23.58617,
    },
  ],
};

export const IR1691_NATIONAL_FALLBACK: TrainSchedule = {
  trip_key: {
    operator: "CFR Călători",
    train_number: "IR 1691",
    service_date: "2026-12-12",
    direction: "UP",
    schedule_edition: "2025-2026_OGL_20251208",
  },
  corridor_id: "NATIONAL",
  origin: "București Nord",
  destination: "Timișoara Nord",
  source_license: "OGL-ROU-1.0",
  provenance: "OBSERVED",
  stops: [
    {
      station_name: "București Nord",
      stop_type: "ORIGIN",
      arrival_local: null,
      departure_local: "10:45",
      arrival_day_offset: null,
      departure_day_offset: 0,
      official_cfr_km: 0.0,
      segment_id: null,
      lat: 44.44994,
      lon: 26.06884,
    },
    {
      station_name: "Videle",
      stop_type: "COMMERCIAL",
      arrival_local: "11:28",
      departure_local: "11:30",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 51.0,
      segment_id: null,
      lat: 44.2797,
      lon: 25.5297,
    },
    {
      station_name: "Roșiori Nord",
      stop_type: "COMMERCIAL",
      arrival_local: "12:08",
      departure_local: "12:10",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 100.1,
      segment_id: null,
      lat: 44.1194,
      lon: 24.9858,
    },
    {
      station_name: "Caracal",
      stop_type: "COMMERCIAL",
      arrival_local: "12:54",
      departure_local: "12:56",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 155.8,
      segment_id: null,
      lat: 44.1128,
      lon: 24.3372,
    },
    {
      station_name: "Craiova",
      stop_type: "COMMERCIAL",
      arrival_local: "13:42",
      departure_local: "13:52",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 209.0,
      segment_id: null,
      lat: 44.3278,
      lon: 23.8091,
    },
    {
      station_name: "Drobeta-Turnu Severin",
      stop_type: "COMMERCIAL",
      arrival_local: "16:14",
      departure_local: "16:19",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 322.5,
      segment_id: null,
      lat: 44.6225,
      lon: 22.6517,
    },
    {
      station_name: "Orșova",
      stop_type: "COMMERCIAL",
      arrival_local: "16:52",
      departure_local: "16:55",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 347.2,
      segment_id: null,
      lat: 44.7161,
      lon: 22.4044,
    },
    {
      station_name: "Caransebeș",
      stop_type: "COMMERCIAL",
      arrival_local: "18:36",
      departure_local: "18:40",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 435.6,
      segment_id: null,
      lat: 45.4158,
      lon: 22.2122,
    },
    {
      station_name: "Lugoj",
      stop_type: "COMMERCIAL",
      arrival_local: "19:18",
      departure_local: "19:21",
      arrival_day_offset: 0,
      departure_day_offset: 0,
      official_cfr_km: 475.1,
      segment_id: null,
      lat: 45.6911,
      lon: 21.9036,
    },
    {
      station_name: "Timișoara Nord",
      stop_type: "DESTINATION",
      arrival_local: "20:15",
      departure_local: null,
      arrival_day_offset: 0,
      departure_day_offset: null,
      official_cfr_km: 533.0,
      segment_id: null,
      lat: 45.7506,
      lon: 21.2072,
    },
  ],
};

export const OFFICIAL_SCHEDULES_BY_TRAIN: Record<string, TrainSchedule> = {
  "IRN 473": IRN473_OFFICIAL_FALLBACK,
  "IR 1581": IR1581_OFFICIAL_FALLBACK,
  "IR 1661": IR1661_OFFICIAL_FALLBACK,
  "IC 531": IC531_NATIONAL_FALLBACK,
  "IR 1691": IR1691_NATIONAL_FALLBACK,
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

/**
 * Diacritic-insensitive offline search over `contracts/fixtures/public_trains_search_demo.json`
 * (and bundled intermediate stop names) when Zone 2 `:8002` is offline or predates D-81 Step 2.
 */
export function searchOfflineTrainCatalog(
  query: string,
  category: TrainCategoryFilter = "ALL",
  limit = 25
): PublicTrainSearchResponse {
  const normQuery = normalizeRomanianSearchText(query);
  const normCat = category.toUpperCase();
  const cappedLimit = Math.max(1, Math.min(50, Math.floor(limit)));

  const matched: PublicTrainSearchItem[] = PUBLIC_TRAINS_SEARCH_FIXTURE.items.filter((item) => {
    if (normCat !== "ALL" && item.train_category.toUpperCase() !== normCat) {
      return false;
    }
    if (!normQuery) return true;

    const sched = OFFICIAL_SCHEDULES_BY_TRAIN[item.train_number];
    const stopHaystack = sched ? sched.stops.map((s) => s.station_name).join(" ") : "";
    const haystack = normalizeRomanianSearchText(
      `${item.train_number} ${item.train_category} ${item.origin} ${item.destination} ${
        item.corridor_id ?? "all romania"
      } ${stopHaystack}`
    );
    const compactHaystack = haystack.replace(/\s+/g, "");
    const compactQuery = normQuery.replace(/\s+/g, "");
    return haystack.includes(normQuery) || compactHaystack.includes(compactQuery);
  });

  return {
    query,
    category: normCat,
    total_catalog_trains: PUBLIC_TRAINS_SEARCH_FIXTURE.total_catalog_trains,
    matched_count: matched.length,
    items: matched.slice(0, cappedLimit),
    source: PUBLIC_TRAINS_SEARCH_FIXTURE.source,
    provenance: "OBSERVED",
  };
}

const EXPRESS_RADAR_CATEGORIES = new Set(["IC", "ICN", "IR", "IRN", "EC", "EN"]);

/**
 * Deterministic offline fallback for `GET /api/public/live-radar` (D-86) using the frozen
 * 10:15 Romania snapshot (`contracts/fixtures/public_live_radar_demo.json`).
 */
export function buildOfflineLiveRadarResponse(
  category: RadarCategoryFilter = "EXPRESS",
  pinnedTrainNumber?: string
): PublicLiveRadarResponse {
  const pinnedNorm = pinnedTrainNumber ? normalizeTrainKey(pinnedTrainNumber) : null;
  const trains: PublicLiveRadarTrain[] = PUBLIC_LIVE_RADAR_FIXTURE.trains.filter((t) => {
    if (category === "ALL") return true;
    if (t.is_anchor_train) return true;
    if (t.position_source === "GPS_AGGREGATED" || t.position_source === "DEMO_REPLAY") return true;
    if (pinnedNorm && normalizeTrainKey(t.train_number) === pinnedNorm) return true;
    return EXPRESS_RADAR_CATEGORIES.has(t.train_category.toUpperCase().replace(/[^A-Z]/g, ""));
  });

  const liveGpsCount = trains.filter((t) => t.position_source === "GPS_AGGREGATED").length;

  return {
    ...PUBLIC_LIVE_RADAR_FIXTURE,
    category_filter: category,
    active_train_count: trains.length,
    live_gps_count: liveGpsCount,
    trains,
  };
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
 * Flagship 3-train Demo Day anchor catalog mirroring Zone 2 `GET /api/public/trains` (D-63 / D-81).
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
 * timetable stop (or `NATIONAL_ORIGIN` for non-corridor all-Romania trains).
 */
export function buildScheduleFirstTelemetry(
  schedule: TrainSchedule = IRN473_OFFICIAL_FALLBACK
): AggregatedTrainTelemetry {
  const nowIso = new Date().toISOString();
  const deep = isDeepCorridor(schedule.corridor_id);
  const corridorPrefix = `${schedule.corridor_id}_SEG_`;
  const firstLinkedSegment = deep
    ? schedule.stops.find(
        (stop) => stop.segment_id !== null && stop.segment_id.startsWith(corridorPrefix)
      )?.segment_id ??
      schedule.stops.find((stop) => stop.segment_id !== null)?.segment_id ??
      `${schedule.corridor_id}_SEG_001`
    : "NATIONAL_SCHEDULE";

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
  priority?: number;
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
    priority: 100,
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
    priority: 70,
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
    priority: 85,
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
    priority: 80,
  },
  {
    station_name: "București Nord",
    short_label: "București N.",
    segment_id: "M300_SEG_166",
    lat: 44.44994,
    lon: 26.06884,
    official_cfr_km: 626.9,
    is_major: true,
    priority: 95,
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
  for (let i = 0; i < schedule.stops.length; i += 1) {
    const stop = schedule.stops[i];
    if (!stop.segment_id) continue;
    const seg = segById.get(stop.segment_id);
    if (!seg) continue;
    const isTerminal = i === 0 || i === schedule.stops.length - 1;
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
      priority: isTerminal ? 100 : 75,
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
