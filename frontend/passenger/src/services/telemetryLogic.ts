import {
  M300_STATION_ANCHORS,
  buildScheduleFirstTelemetry,
} from "../data/fixtures";
import type {
  AggregatedTrainTelemetry,
  ConfidenceClass,
  InfoferTrainSnapshot,
  PositionSourceType,
  ProvenanceTag,
  RailSegment,
  TrainSchedule,
} from "../types/contracts";

export const AGGREGATION_WINDOW_SEC = 60;
export const STALENESS_EXPIRY_SEC = 120;

export interface SourceBadgeMeta {
  label: string;
  consumerLabel: string;
  shortLabel: string;
  description: string;
  tone: "slate" | "sky" | "teal" | "emerald" | "amber";
}

export const SOURCE_TYPE_META: Record<PositionSourceType, SourceBadgeMeta> = {
  SCHEDULE: {
    label: "Official CFR Schedule",
    consumerLabel: "Official Schedule",
    shortLabel: "SCHEDULE",
    description:
      "Official data.gov.ro CFR Călători 2025–2026 XML timetable (OGL-ROU-1.0). Works at 0 GPS users.",
    tone: "slate",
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
    tone: "sky",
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
    tone: "amber",
  },
};

export interface ProvenanceBadgeMeta {
  label: string;
  explanation: string;
  tone: "emerald" | "indigo" | "amber";
}

export const PROVENANCE_META: Record<ProvenanceTag, ProvenanceBadgeMeta> = {
  OBSERVED: {
    label: "OBSERVED",
    explanation: "Direct official timetable, Infofer feed, or aggregated live GPS observation.",
    tone: "emerald",
  },
  MODELED: {
    label: "MODELED",
    explanation: "Derived or interpolated estimate from observed inputs.",
    tone: "indigo",
  },
  HYPOTHETICAL: {
    label: "HYPOTHETICAL",
    explanation: "Synthetic Demo Replay or scenario simulation — not live operational data.",
    tone: "amber",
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
 * Returns true if a segment falls within the Brazi–Buftea thermal inspection hotspot
 * (`M300_SEG_116` Brazi through `M300_SEG_151` Buftea).
 */
export function isBraziBufteaHotspot(segmentId: string | null | undefined): boolean {
  if (!segmentId) return false;
  const match = /^M300_SEG_(\d{3})$/.exec(segmentId);
  if (!match) return false;
  const num = Number(match[1]);
  return num >= 116 && num <= 151;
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
 * Projects a browser Geolocation fix onto the nearest M300 corridor segment in RAM.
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
 */
export function resolveTrainMarkerCoords(
  telemetry: AggregatedTrainTelemetry,
  segments: RailSegment[]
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

  const anchor =
    M300_STATION_ANCHORS.find((s) => s.segment_id === telemetry.segment_id) ??
    M300_STATION_ANCHORS.find((s) => s.segment_id === "M300_SEG_116") ??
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
 * Generates a calm, jargon-free 3-second passenger status headline above the fold.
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
  const marker = resolveTrainMarkerCoords(effective, segments);

  if (effective.source_type === "DEMO_REPLAY") {
    return {
      headline: `Demo Replay · ${marker.areaLabel}`,
      subline: `Simulated Brazi–Buftea run · ${formatAgeSeconds(effectiveAgeSec)} ago · Not live telemetry`,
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

  // Schedule-first (0 GPS users) — immediately useful!
  const braziStop = schedule.stops.find((s) => s.segment_id === "M300_SEG_116");
  const activeStop = schedule.stops.find((s) => s.segment_id === effective.segment_id);

  if (braziStop) {
    const braziTime = braziStop.departure_local ?? braziStop.arrival_local ?? "10:06";
    const braziDay = formatDayOffset(braziStop.departure_day_offset ?? braziStop.arrival_day_offset);
    const destStop = schedule.stops[schedule.stops.length - 1];
    const destTime = destStop?.arrival_local ?? "10:37";
    const destDay = formatDayOffset(destStop?.arrival_day_offset);
    const destName = (destStop?.station_name ?? "București Nord").replace(/\s+Gr\.A$/i, "");
    return {
      headline: `Scheduled pass · Brazi ${braziTime}${braziDay}`,
      subline: `Official CFR timetable · Arrives ${destName} ${destTime}${destDay}`,
    };
  }

  if (activeStop) {
    const t = activeStop.departure_local ?? activeStop.arrival_local ?? "";
    const d = formatDayOffset(activeStop.departure_day_offset ?? activeStop.arrival_day_offset);
    const verb = activeStop.stop_type === "PASS" ? "Scheduled pass" : "Scheduled stop";
    return {
      headline: `${verb} · ${activeStop.station_name} ${t}${d}`.trim(),
      subline: "Official CFR Călători 2025–2026 timetable · Works at 0 GPS users",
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
