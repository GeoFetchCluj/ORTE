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
  shortLabel: string;
  description: string;
  tone: "slate" | "sky" | "teal" | "emerald" | "amber";
}

export const SOURCE_TYPE_META: Record<PositionSourceType, SourceBadgeMeta> = {
  SCHEDULE: {
    label: "Official CFR Schedule",
    shortLabel: "SCHEDULE",
    description:
      "Official data.gov.ro CFR Călători 2025–2026 XML timetable (OGL-ROU-1.0). Works at 0 GPS users.",
    tone: "slate",
  },
  INFOFER_OPERATOR_GPS: {
    label: "Infofer Operator GPS",
    shortLabel: "INFOFER_OPERATOR_GPS",
    description:
      "Server-side authorized Infofer snapshot backed by rail operator (TFC/ATC) GPS.",
    tone: "teal",
  },
  INFOFER_IRIS_APPROX: {
    label: "Infofer IRIS Approx.",
    shortLabel: "INFOFER_IRIS_APPROX",
    description:
      "Server-side authorized Infofer station-passage approximation (not continuous train GPS).",
    tone: "sky",
  },
  GPS_AGGREGATED: {
    label: "Crowdsourced GPS (In-Memory)",
    shortLabel: "GPS_AGGREGATED",
    description:
      "Ephemeral in-memory aggregate of voluntary foreground passenger pings (60 s window, 120 s auto-expiry).",
    tone: "emerald",
  },
  DEMO_REPLAY: {
    label: "Synthetic Demo Replay",
    shortLabel: "DEMO_REPLAY",
    description:
      "Deterministic synthetic replay sequence for Demo Day — NOT live train telemetry.",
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
  shortLabel: string;
  explanation: string;
  tone: "slate" | "amber" | "rose" | "emerald";
}

export const CONFIDENCE_META: Record<ConfidenceClass, ConfidenceBadgeMeta> = {
  NONE: {
    label: "0 GPS Contributors",
    shortLabel: "NONE",
    explanation: "No active crowdsourced GPS cluster; displaying official Schedule / Infofer.",
    tone: "slate",
  },
  LOW_SINGLE: {
    label: "1 Contributor (Local-Only)",
    shortLabel: "LOW_SINGLE",
    explanation:
      "Single foreground device only — suppressed from cross-zone broadcast to protect privacy & avoid single-phone spoofing.",
    tone: "amber",
  },
  DISCORDANT: {
    label: "Discordant Pair (2 Conflicting)",
    shortLabel: "DISCORDANT",
    explanation:
      "Two voluntary contributors reported conflicting corridor segments — withheld from high-confidence consensus.",
    tone: "rose",
  },
  HIGH_CONCORDANT: {
    label: "High Concordant (≥ 3 Median)",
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
      const reverted: AggregatedTrainTelemetry = {
        trip_key: raw.trip_key,
        segment_id: raw.segment_id,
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
 * Raw lat/lon is NEVER stored, cached, or logged.
 */
export function projectLatLonToSegment(
  lat: number,
  lon: number,
  segments: RailSegment[]
): ProjectedCorridorPoint {
  let bestSegment = segments[0];
  let bestDist = Number.POSITIVE_INFINITY;

  for (const seg of segments) {
    const dist = haversineMeters(lat, lon, seg.center_lat, seg.center_lon);
    if (dist < bestDist) {
      bestDist = dist;
      bestSegment = seg;
    }
  }

  const segLength = Math.max(100, bestSegment.geom_dist_end_m - bestSegment.geom_dist_start_m);
  // Estimate along-segment progress deterministically around segment center without persisting raw coords
  const deltaNorthM = (bestSegment.center_lat - lat) * 111320;
  const rawProgress = segLength / 2 + deltaNorthM;
  const clampedProgress = Math.max(0, Math.min(segLength, Math.round(rawProgress)));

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
): { lon: number; lat: number; segmentLabel: string } {
  const matched = segments.find((s) => s.segment_id === telemetry.segment_id);
  if (matched) {
    const segLen = Math.max(1, matched.geom_dist_end_m - matched.geom_dist_start_m);
    const frac = Math.max(0, Math.min(1, telemetry.progress_m / segLen));
    // Shift slightly southward along corridor proportional to progress_m
    const latOffset = (0.5 - frac) * 0.0075;
    const lonOffset = (0.5 - frac) * 0.0022;
    return {
      lon: matched.center_lon + lonOffset,
      lat: matched.center_lat + latOffset,
      segmentLabel: `${matched.from_station} → ${matched.to_station} (${matched.segment_id})`,
    };
  }

  // Fallback to Brazi anchor on M300
  const brazi = M300_STATION_ANCHORS[3];
  return {
    lon: brazi.lon,
    lat: brazi.lat,
    segmentLabel: `${brazi.station_name} (${telemetry.segment_id})`,
  };
}

export function formatAgeSeconds(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${mins}m ${rem.toString().padStart(2, "0")}s`;
}
