import {
  CORRIDOR_ANCHORS_BY_ID,
  DEMO_REPLAY_TRAIN,
  M300_STATION_ANCHORS,
  buildScheduleFirstTelemetry,
  isDeepCorridor,
} from "../data/fixtures";
import type {
  AggregatedTrainTelemetry,
  ApiConnectionMode,
  ConfidenceClass,
  InfoferTrainSnapshot,
  PositionSourceType,
  ProvenanceTag,
  PublicLiveRadarTrain,
  RailSegment,
  TrainSchedule,
} from "../types/contracts";

export const AGGREGATION_WINDOW_SEC = 60;
export const STALENESS_EXPIRY_SEC = 120;

export type TrainCategoryCode = "IC" | "IRN" | "IR" | "R";

export interface TrainCategoryMeta {
  code: TrainCategoryCode;
  label: string;
  tone: "navy" | "indigo" | "teal" | "slate";
}

export const TRAIN_CATEGORY_META: Record<TrainCategoryCode, TrainCategoryMeta> = {
  IC: { code: "IC", label: "InterCity", tone: "navy" },
  IRN: { code: "IRN", label: "InterRegio Night", tone: "indigo" },
  IR: { code: "IR", label: "InterRegio", tone: "teal" },
  R: { code: "R", label: "Regio", tone: "slate" },
};

export function getTrainCategoryCode(trainNumber: string): TrainCategoryCode {
  const norm = trainNumber.trim().toUpperCase();
  if (norm.startsWith("IRN")) return "IRN";
  if (norm.startsWith("IC")) return "IC";
  if (norm.startsWith("IR")) return "IR";
  if (norm.startsWith("RE") || norm.startsWith("R-") || norm.startsWith("R ")) return "R";
  return "R";
}

const ANCHOR_TRAIN_KEYS = new Set(["IRN473", "473", "IR1581", "1581", "IR1661", "1661"]);

export function isAnchorTrainNumber(trainNumber: string): boolean {
  const norm = trainNumber.toUpperCase().replace(/[^0-9A-Z]/g, "");
  return ANCHOR_TRAIN_KEYS.has(norm);
}

export function isDemoReplaySupported(trainNumber: string): boolean {
  const norm = trainNumber.toUpperCase().replace(/[^0-9A-Z]/g, "");
  return norm === DEMO_REPLAY_TRAIN.replace(/\s+/g, "") || norm === "473";
}

export interface SourceBadgeMeta {
  label: string;
  consumerLabel: string;
  shortLabel: string;
  description: string;
  tone: "teal" | "emerald" | "violet";
}

/**
 * Gate 4 Unified Color Coding:
 * - OBSERVED (Schedule / Infofer): teal (#0F766E)
 * - GPS_AGGREGATED (HIGH_CONCORDANT >= 3 phones): emerald (#15803D)
 * - HYPOTHETICAL (Demo Replay): violet (#6D28D9)
 */
export const SOURCE_TYPE_META: Record<PositionSourceType, SourceBadgeMeta> = {
  SCHEDULE: {
    label: "Official CFR Schedule",
    consumerLabel: "Official Schedule",
    shortLabel: "SCHEDULE",
    description:
      "Official data.gov.ro CFR Călători 2025–2026 XML timetable (OGL-ROU-1.0). Works at 0 GPS users.",
    tone: "teal",
  },
  INFOFER_OPERATOR_GPS: {
    label: "Infofer Operator GPS",
    consumerLabel: "Infofer GPS",
    shortLabel: "INFOFER_OPERATOR_GPS",
    description:
      "Server-side authorized Infofer snapshot backed by rail operator (TFC/ATC) GPS.",
    tone: "teal",
  },
  INFOFER_IRIS_APPROX: {
    label: "Infofer IRIS Approx.",
    consumerLabel: "Infofer",
    shortLabel: "INFOFER_IRIS_APPROX",
    description:
      "Server-side authorized Infofer station-passage approximation (not continuous train GPS).",
    tone: "teal",
  },
  GPS_AGGREGATED: {
    label: "Crowdsourced GPS (In-Memory)",
    consumerLabel: "Passenger GPS",
    shortLabel: "GPS_AGGREGATED",
    description:
      "Ephemeral in-memory aggregate of voluntary foreground passenger pings (60 s window, 120 s auto-expiry).",
    tone: "emerald",
  },
  DEMO_REPLAY: {
    label: "Synthetic Demo Replay",
    consumerLabel: "Demo Replay",
    shortLabel: "DEMO_REPLAY",
    description:
      "Deterministic Brazi–Buftea replay sequence for Demo Day — NOT live train telemetry.",
    tone: "violet",
  },
};

export interface ProvenanceBadgeMeta {
  label: string;
  explanation: string;
  tone: "teal" | "indigo" | "violet";
}

export const PROVENANCE_META: Record<ProvenanceTag, ProvenanceBadgeMeta> = {
  OBSERVED: {
    label: "OBSERVED",
    explanation: "Direct official timetable, Infofer feed, or aggregated live GPS observation.",
    tone: "teal",
  },
  MODELED: {
    label: "MODELED",
    explanation: "Derived or interpolated estimate from observed inputs.",
    tone: "indigo",
  },
  HYPOTHETICAL: {
    label: "HYPOTHETICAL",
    explanation: "Synthetic Demo Replay or scenario simulation — not live operational data.",
    tone: "violet",
  },
};

export interface ConfidenceBadgeMeta {
  label: string;
  consumerLabel: string;
  shortLabel: string;
  explanation: string;
  tone: "slate" | "amber" | "rose" | "emerald";
}

export const CONFIDENCE_META: Record<ConfidenceClass, ConfidenceBadgeMeta> = {
  NONE: {
    label: "0 GPS Contributors",
    consumerLabel: "0 GPS",
    shortLabel: "NONE",
    explanation: "No active crowdsourced GPS cluster; displaying official Schedule / Infofer.",
    tone: "slate",
  },
  LOW_SINGLE: {
    label: "1 Contributor (Local-Only)",
    consumerLabel: "Local-Only (1)",
    shortLabel: "LOW_SINGLE",
    explanation:
      "Single foreground device only — suppressed from cross-zone broadcast to protect privacy & avoid single-phone spoofing.",
    tone: "amber",
  },
  DISCORDANT: {
    label: "Discordant Pair (2 Conflicting)",
    consumerLabel: "Discordant (2)",
    shortLabel: "DISCORDANT",
    explanation:
      "Two voluntary contributors reported conflicting corridor segments — withheld from high-confidence consensus.",
    tone: "rose",
  },
  HIGH_CONCORDANT: {
    label: "High Concordant (≥ 3 Median)",
    consumerLabel: "≥3 Concordant",
    shortLabel: "HIGH_CONCORDANT",
    explanation:
      "Median corridor progress across ≥ 3 agreeing voluntary foreground devices within the 60 s in-memory window.",
    tone: "emerald",
  },
};

export interface ResolvedTelemetryState {
  effective: AggregatedTrainTelemetry;
  effectiveAgeSec: number;
  remainingFreshSec: number;
  isStaleExpired: boolean;
  revertedFromSource: PositionSourceType | null;
}

/**
 * Returns true if a segment falls within the M300 Brazi–Buftea thermal inspection hotspot
 * (`M300_SEG_116` Brazi through `M300_SEG_151` Buftea).
 */
export function isBraziBufteaHotspot(segmentId: string | null | undefined): boolean {
  if (!segmentId) return false;
  const match = /^M300_SEG_(\d{3})$/.exec(segmentId);
  if (!match) return false;
  const num = Number(match[1]);
  return num >= 116 && num <= 151;
}

export function cleanStationName(name: string): string {
  return name.replace(/\s+Gr\.A$/i, "").replace(/\s+Hm\.$/i, "").trim();
}

export function getCorridorRouteSummary(schedule: TrainSchedule): {
  corridorTitle: string;
  originNote: string | null;
} {
  const cleanOrig = cleanStationName(schedule.origin);
  const cleanDest = cleanStationName(schedule.destination);
  if (isDemoReplaySupported(schedule.trip_key.train_number) && schedule.corridor_id === "M300") {
    return {
      corridorTitle: "Brașov → București Nord",
      originNote:
        cleanOrig && !cleanOrig.toLowerCase().includes("bra")
          ? `International service from ${cleanOrig} · ${schedule.trip_key.operator}`
          : `${schedule.trip_key.operator} · Corridor M300`,
    };
  }
  if (isAnchorTrainNumber(schedule.trip_key.train_number) && schedule.corridor_id === "M500") {
    return {
      corridorTitle: `${cleanOrig} → ${cleanDest}`,
      originNote: `M500 deep corridor via Ploiești Sud, Buzău & Focșani · ${schedule.trip_key.operator}`,
    };
  }
  if (isAnchorTrainNumber(schedule.trip_key.train_number) && schedule.corridor_id === "M800") {
    return {
      corridorTitle: `${cleanOrig} → ${cleanDest}`,
      originNote: `M800 corridor via Lehliu, Fetești & Medgidia · ${schedule.trip_key.operator}`,
    };
  }
  if (isDeepCorridor(schedule.corridor_id)) {
    return {
      corridorTitle: `${cleanOrig} → ${cleanDest}`,
      originNote: `Corridor ${schedule.corridor_id} linked · ${schedule.trip_key.operator}`,
    };
  }
  return {
    corridorTitle: `${cleanOrig} → ${cleanDest}`,
    originNote: `All Romania · Official CFR Schedule · ${schedule.trip_key.operator}`,
  };
}

/**
 * Enforces Guardrail 6 in the UI:
 * Once a GPS_AGGREGATED or DEMO_REPLAY observation exceeds 120 s without fresh pings,
 * visibly revert to Infofer (if cached snapshot exists) or Official Schedule (confidence NONE).
 */
export function resolveEffectiveTelemetry(
  raw: AggregatedTrainTelemetry,
  elapsedSinceFetchSec: number,
  schedule: TrainSchedule,
  fallbackInfofer?: InfoferTrainSnapshot | null
): ResolvedTelemetryState {
  const effectiveAgeSec = Math.max(0, Math.floor(raw.observation_age_sec + elapsedSinceFetchSec));
  const isVolatileGps =
    raw.source_type === "GPS_AGGREGATED" || raw.source_type === "DEMO_REPLAY";

  if (isVolatileGps && effectiveAgeSec > STALENESS_EXPIRY_SEC) {
    if (fallbackInfofer) {
      const stationSeg =
        schedule.stops.find(
          (stop) =>
            stop.segment_id &&
            stop.station_name.toLowerCase().includes(fallbackInfofer.last_station.toLowerCase())
        )?.segment_id ?? raw.segment_id;

      const reverted: AggregatedTrainTelemetry = {
        trip_key: raw.trip_key,
        segment_id: stationSeg,
        progress_m: 0,
        window_start_utc: fallbackInfofer.fetched_at_utc,
        window_end_utc: fallbackInfofer.fetched_at_utc,
        observation_age_sec: effectiveAgeSec,
        source_type: fallbackInfofer.source_type,
        confidence_class: "NONE",
        provenance: "OBSERVED",
      };
      return {
        effective: reverted,
        effectiveAgeSec,
        remainingFreshSec: 0,
        isStaleExpired: true,
        revertedFromSource: raw.source_type,
      };
    }

    const scheduleFallback = buildScheduleFirstTelemetry(schedule);
    return {
      effective: {
        ...scheduleFallback,
        observation_age_sec: 0,
      },
      effectiveAgeSec: 0,
      remainingFreshSec: 0,
      isStaleExpired: true,
      revertedFromSource: raw.source_type,
    };
  }

  return {
    effective: {
      ...raw,
      observation_age_sec: effectiveAgeSec,
    },
    effectiveAgeSec,
    remainingFreshSec: isVolatileGps
      ? Math.max(0, STALENESS_EXPIRY_SEC - effectiveAgeSec)
      : STALENESS_EXPIRY_SEC,
    isStaleExpired: false,
    revertedFromSource: null,
  };
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export interface ProjectedCorridorPoint {
  segment_id: string;
  progress_m: number;
  distance_to_corridor_m: number;
}

/**
 * Projects a browser Geolocation fix onto the nearest segment of the active corridor in RAM.
 * Guarantees `0 <= progress_m <= floor(geom_dist_end_m - geom_dist_start_m)` so
 * Zone 2 Public API (`:8002`) segment-length validation always succeeds.
 * Raw lat/lon is NEVER stored, cached, or logged.
 */
export function projectLatLonToSegment(
  lat: number,
  lon: number,
  segments: RailSegment[]
): ProjectedCorridorPoint {
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const dist = haversineMeters(lat, lon, seg.center_lat, seg.center_lon);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }

  const bestSegment = segments[bestIdx];
  const segLength = Math.max(100, bestSegment.geom_dist_end_m - bestSegment.geom_dist_start_m);
  const maxAllowedProgress = Math.max(0, Math.floor(segLength - 1));

  // Project along local corridor tangent using adjacent segment when available
  const prevSeg = segments[bestIdx - 1];
  const nextSeg = segments[bestIdx + 1];
  const refA = prevSeg ?? bestSegment;
  const refB = nextSeg ?? bestSegment;
  const cosLat = Math.cos((bestSegment.center_lat * Math.PI) / 180);
  const dirEast = (refB.center_lon - refA.center_lon) * 111320 * cosLat;
  const dirNorth = (refB.center_lat - refA.center_lat) * 111320;
  const dirNorm = Math.hypot(dirEast, dirNorth);

  let deltaAlongM: number;
  if (dirNorm > 1) {
    const pEast = (lon - bestSegment.center_lon) * 111320 * cosLat;
    const pNorth = (lat - bestSegment.center_lat) * 111320;
    deltaAlongM = (pEast * dirEast + pNorth * dirNorth) / dirNorm;
  } else {
    deltaAlongM = (bestSegment.center_lat - lat) * 111320;
  }

  const rawProgress = segLength / 2 + deltaAlongM;
  const clampedProgress = Math.max(0, Math.min(maxAllowedProgress, Math.round(rawProgress)));

  return {
    segment_id: bestSegment.segment_id,
    progress_m: clampedProgress,
    distance_to_corridor_m: Math.round(bestDist),
  };
}

/**
 * Computes [lon, lat] for the MapLibre train pin given current AggregatedTrainTelemetry.
 * Supports both deep corridors (589 real 100 m segments) and any All-Romania schedule
 * with WGS84 stop coordinates (`lat`/`lon`).
 */
export function resolveTrainMarkerCoords(
  telemetry: AggregatedTrainTelemetry,
  segments: RailSegment[],
  corridorId = "M300",
  schedule?: TrainSchedule | null,
  positionStopIndex?: number | null
): {
  lon: number;
  lat: number;
  segmentLabel: string;
  areaLabel: string;
  matchedSegment: RailSegment | null;
} {
  const idx = segments.findIndex((s) => s.segment_id === telemetry.segment_id);
  if (idx >= 0) {
    const matched = segments[idx];
    const segLen = Math.max(1, matched.geom_dist_end_m - matched.geom_dist_start_m);
    const frac = Math.max(0, Math.min(1, telemetry.progress_m / segLen));

    const prevSeg = segments[idx - 1];
    const nextSeg = segments[idx + 1];
    let lon = matched.center_lon;
    let lat = matched.center_lat;

    if (nextSeg && prevSeg) {
      const spanLon = (nextSeg.center_lon - prevSeg.center_lon) / 2;
      const spanLat = (nextSeg.center_lat - prevSeg.center_lat) / 2;
      lon = matched.center_lon + (frac - 0.5) * spanLon;
      lat = matched.center_lat + (frac - 0.5) * spanLat;
    } else if (nextSeg) {
      lon = matched.center_lon + frac * (nextSeg.center_lon - matched.center_lon) * 0.5;
      lat = matched.center_lat + frac * (nextSeg.center_lat - matched.center_lat) * 0.5;
    }

    const areaLabel =
      matched.from_station === matched.to_station
        ? matched.from_station
        : `${matched.from_station} → ${matched.to_station}`;

    return {
      lon,
      lat,
      segmentLabel: `${areaLabel} (${matched.segment_id})`,
      areaLabel,
      matchedSegment: matched,
    };
  }

  // Non-corridor All-Romania trains: honor P5 D-81a X-ORTE-Position-Stop-Index or geolocated stops
  if (!isDeepCorridor(corridorId) && schedule) {
    const indexedStop =
      typeof positionStopIndex === "number" &&
      positionStopIndex >= 0 &&
      positionStopIndex < schedule.stops.length
        ? schedule.stops[positionStopIndex]
        : null;
    if (
      indexedStop &&
      typeof indexedStop.lat === "number" &&
      Number.isFinite(indexedStop.lat) &&
      typeof indexedStop.lon === "number" &&
      Number.isFinite(indexedStop.lon)
    ) {
      const cleanName = cleanStationName(indexedStop.station_name);
      return {
        lon: indexedStop.lon,
        lat: indexedStop.lat,
        segmentLabel: `${cleanName} (Official Schedule)`,
        areaLabel: cleanName,
        matchedSegment: null,
      };
    }

    const geoStops = schedule.stops.filter(
      (s): s is typeof s & { lat: number; lon: number } =>
        typeof s.lat === "number" &&
        Number.isFinite(s.lat) &&
        typeof s.lon === "number" &&
        Number.isFinite(s.lon)
    );
    const stopAnchor =
      geoStops.find((s) => s.segment_id && s.segment_id === telemetry.segment_id) ?? geoStops[0];
    if (stopAnchor) {
      const cleanName = cleanStationName(stopAnchor.station_name);
      return {
        lon: stopAnchor.lon,
        lat: stopAnchor.lat,
        segmentLabel: `${cleanName} (Official Schedule)`,
        areaLabel: cleanName,
        matchedSegment: null,
      };
    }
    const cleanOrig = cleanStationName(schedule.origin);
    return {
      lon: 26.06884,
      lat: 44.44994,
      segmentLabel: `${cleanOrig} (Official Schedule)`,
      areaLabel: cleanOrig,
      matchedSegment: null,
    };
  }

  const anchors = CORRIDOR_ANCHORS_BY_ID[corridorId] ?? M300_STATION_ANCHORS;
  const anchor =
    anchors.find((s) => s.segment_id === telemetry.segment_id) ??
    anchors[0] ??
    M300_STATION_ANCHORS[0];

  return {
    lon: anchor.lon,
    lat: anchor.lat,
    segmentLabel: `${anchor.station_name} (${telemetry.segment_id})`,
    areaLabel: anchor.station_name,
    matchedSegment: null,
  };
}

export function formatDayOffset(offset?: number | null): string {
  if (!offset || offset <= 0) return "";
  return ` (+${offset}d)`;
}

/**
 * Generates a calm, jargon-free 3-second passenger status headline above the fold
 * for all 3 anchor trains (IRN 473 M300, IR 1581 M800, IR 1661 M500).
 */
export function buildPassengerHeadline(
  resolved: ResolvedTelemetryState,
  schedule: TrainSchedule,
  segments: RailSegment[],
  infoferSnapshot: InfoferTrainSnapshot | null
): {
  headline: string;
  subline: string;
} {
  const { effective, effectiveAgeSec } = resolved;
  const marker = resolveTrainMarkerCoords(effective, segments, schedule.corridor_id, schedule);

  if (effective.source_type === "DEMO_REPLAY") {
    return {
      headline: `Demo Replay · ${marker.areaLabel}`,
      subline: `Hypothetical Brazi–Buftea playback · ${formatAgeSeconds(effectiveAgeSec)} ago · Not live telemetry`,
    };
  }

  if (effective.source_type === "GPS_AGGREGATED") {
    if (effective.confidence_class === "LOW_SINGLE") {
      return {
        headline: `Your Phone (Local Only) · ${marker.areaLabel}`,
        subline: `1 volunteer · ${formatAgeSeconds(effectiveAgeSec)} ago · Needs ≥3 riders for public consensus`,
      };
    }
    if (effective.confidence_class === "DISCORDANT") {
      return {
        headline: `Conflicting GPS Reports · ${marker.areaLabel}`,
        subline: `2 volunteers disagree · Waiting for consensus (${formatAgeSeconds(effectiveAgeSec)} ago)`,
      };
    }
    return {
      headline: `Live Crowdsourced GPS · ${marker.areaLabel}`,
      subline: `≥3 riders agree · Updated ${formatAgeSeconds(effectiveAgeSec)} ago`,
    };
  }

  if (
    effective.source_type === "INFOFER_OPERATOR_GPS" ||
    effective.source_type === "INFOFER_IRIS_APPROX"
  ) {
    const station = infoferSnapshot?.last_station ?? marker.areaLabel;
    const delayLabel =
      infoferSnapshot && infoferSnapshot.delay_min !== null
        ? infoferSnapshot.delay_min === 0
          ? "On time"
          : `+${infoferSnapshot.delay_min} min`
        : "Reported via Infofer";
    const kind =
      effective.source_type === "INFOFER_OPERATOR_GPS"
        ? "Infofer Operator GPS"
        : "Infofer Station Report";
    return {
      headline: `${kind} · ${station} · ${delayLabel}`,
      subline: infoferSnapshot?.is_cached_fallback
        ? "Offline cached Infofer snapshot · Official schedule below"
        : "Server-side Infofer update · Official schedule below",
    };
  }

  // Schedule-first (0 GPS users) — tailored cleanly per corridor!
  const destStop = schedule.stops[schedule.stops.length - 1];
  const destName = cleanStationName(destStop?.station_name ?? schedule.destination);
  const destTime = destStop?.arrival_local ?? "";
  const destDay = formatDayOffset(destStop?.arrival_day_offset);

  const braziStop = schedule.stops.find((s) => s.segment_id === "M300_SEG_116");
  if (
    isDemoReplaySupported(schedule.trip_key.train_number) &&
    schedule.corridor_id === "M300" &&
    braziStop
  ) {
    const braziTime = braziStop.departure_local ?? braziStop.arrival_local ?? "10:06";
    const braziDay = formatDayOffset(braziStop.departure_day_offset ?? braziStop.arrival_day_offset);
    return {
      headline: `Scheduled pass · Brazi ${braziTime}${braziDay}`,
      subline: `Official CFR timetable · Arrives ${destName} ${destTime}${destDay}`,
    };
  }

  const originStop = schedule.stops[0];
  if (originStop) {
    const depTime = originStop.departure_local ?? originStop.arrival_local ?? "";
    const depDay = formatDayOffset(originStop.departure_day_offset ?? originStop.arrival_day_offset);
    const origName = cleanStationName(originStop.station_name);
    const scopeSuffix = isDeepCorridor(schedule.corridor_id) ? "Works at 0 GPS" : "All Romania";
    return {
      headline: `Scheduled departure · ${origName} ${depTime}${depDay}`.trim(),
      subline: `Official CFR timetable · Arrives ${destName} ${destTime}${destDay} · ${scopeSuffix}`,
    };
  }

  return {
    headline: `Official Schedule · ${marker.areaLabel}`,
    subline: "CFR Călători 2025–2026 timetable · Works at 0 GPS users",
  };
}

export function formatAgeSeconds(sec: number): string {
  if (sec < 60) return `${sec} s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${mins}m ${rem.toString().padStart(2, "0")}s`;
}

export interface RadarProvenanceMeta {
  consumerLabel: string;
  provenance: ProvenanceTag;
  tone: "blue" | "emerald" | "violet";
  color: string;
  pulse: boolean;
}

/**
 * Enforces D-86 / Guardrails 2 & 6 on every radar pin before rendering:
 * - `TIMETABLE_INTERPOLATED` -> strictly `MODELED` / `SCHEDULE_ONLY`
 * - `GPS_AGGREGATED` -> strictly `OBSERVED` / `HIGH_CONCORDANT` (`<= 120 s` TTL; NEVER `LOW_SINGLE`)
 * - `DEMO_REPLAY` -> strictly `HYPOTHETICAL` / `DEMO_REPLAY` (`<= 120 s` TTL)
 */
export function isValidPublicRadarTrain(train: PublicLiveRadarTrain): boolean {
  if (!Number.isFinite(train.lat) || !Number.isFinite(train.lon)) return false;
  if (!Number.isFinite(train.bearing_deg)) return false;

  if (train.position_source === "TIMETABLE_INTERPOLATED") {
    return (
      train.provenance === "MODELED" &&
      train.confidence_class === "SCHEDULE_ONLY" &&
      train.observation_age_sec === null &&
      train.ttl_remaining_sec === null
    );
  }
  if (train.position_source === "GPS_AGGREGATED") {
    return (
      train.provenance === "OBSERVED" &&
      train.confidence_class === "HIGH_CONCORDANT" &&
      typeof train.observation_age_sec === "number" &&
      train.observation_age_sec >= 0 &&
      train.observation_age_sec <= STALENESS_EXPIRY_SEC &&
      typeof train.ttl_remaining_sec === "number" &&
      train.ttl_remaining_sec >= 0 &&
      train.ttl_remaining_sec <= STALENESS_EXPIRY_SEC
    );
  }
  if (train.position_source === "DEMO_REPLAY") {
    return (
      train.provenance === "HYPOTHETICAL" &&
      train.confidence_class === "DEMO_REPLAY" &&
      typeof train.observation_age_sec === "number" &&
      train.observation_age_sec >= 0 &&
      train.observation_age_sec <= STALENESS_EXPIRY_SEC &&
      typeof train.ttl_remaining_sec === "number" &&
      train.ttl_remaining_sec >= 0 &&
      train.ttl_remaining_sec <= STALENESS_EXPIRY_SEC
    );
  }
  return false;
}

export function sanitizeRadarTrains(trains: PublicLiveRadarTrain[]): PublicLiveRadarTrain[] {
  return trains.filter((t) => isValidPublicRadarTrain(t));
}

export function getRadarProvenanceMeta(train: PublicLiveRadarTrain): RadarProvenanceMeta {
  if (train.position_source === "GPS_AGGREGATED") {
    return {
      consumerLabel: "Live Passenger GPS",
      provenance: "OBSERVED",
      tone: "emerald",
      color: "#059669",
      pulse: true,
    };
  }
  if (train.position_source === "DEMO_REPLAY") {
    return {
      consumerLabel: "Demo Replay",
      provenance: "HYPOTHETICAL",
      tone: "violet",
      color: "#6D28D9",
      pulse: true,
    };
  }
  return {
    consumerLabel: "Timetable Est.",
    provenance: "MODELED",
    tone: "blue",
    color: "#1D4ED8",
    pulse: false,
  };
}

function normalizeRadarTrainId(raw: string): string {
  return raw.toUpperCase().replace(/[^0-9A-Z]/g, "");
}

/**
 * Finds the matching radar pin for a given train number (case/whitespace insensitive).
 */
export function findRadarPinForTrain(
  trains: PublicLiveRadarTrain[],
  trainNumber: string
): PublicLiveRadarTrain | null {
  const target = normalizeRadarTrainId(trainNumber);
  return trains.find((t) => normalizeRadarTrainId(t.train_number) === target) ?? null;
}

/**
 * Resolves whether `My Train` should glide continuously using the radar feed (`D-86`)
 * or stay on a higher-priority telemetry override (local/live GPS, Demo Replay, Infofer).
 *
 * Priority order:
 * 1. `DEMO_REPLAY` (HYPOTHETICAL) -> keep Demo Replay
 * 2. `GPS_AGGREGATED` (`LOW_SINGLE` / `DISCORDANT` / `HIGH_CONCORDANT`) -> keep GPS
 * 3. `INFOFER_OPERATOR_GPS` / `INFOFER_IRIS_APPROX` -> keep Infofer
 * 4. `SCHEDULE` -> use valid continuous radar pin (`TIMETABLE_INTERPOLATED` in offline mode,
 *    or any valid live radar pin when connected to Zone 2 `:8002`)
 */
export function selectMyTrainRadarPosition(
  resolved: ResolvedTelemetryState,
  radarTrain: PublicLiveRadarTrain | null,
  radarApiMode: ApiConnectionMode = "LIVE_PUBLIC_API"
): PublicLiveRadarTrain | null {
  if (!radarTrain || !isValidPublicRadarTrain(radarTrain)) {
    return null;
  }

  const activeSource = resolved.effective.source_type;
  if (
    activeSource === "DEMO_REPLAY" ||
    activeSource === "GPS_AGGREGATED" ||
    activeSource === "INFOFER_OPERATOR_GPS" ||
    activeSource === "INFOFER_IRIS_APPROX"
  ) {
    return null;
  }

  // Never misrepresent an offline 10:15 fixture GPS pin as live passenger GPS on My Train
  if (
    radarApiMode === "OFFLINE_FIXTURE_FALLBACK" &&
    radarTrain.position_source !== "TIMETABLE_INTERPOLATED"
  ) {
    return null;
  }

  return radarTrain;
}
