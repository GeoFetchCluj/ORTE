/**
 * D-88 Live Train Inspector: the corridor thermal context under ANY active train, as pure data so
 * the Guardrail 1 / 2 rules are unit-tested without a DOM.
 *
 * - OBSERVED satellite LST of the train's current 100 m segment goes through `displayLst`, so a
 *   segment under 50 % clear sky (or never observed) stays GRAY `Insufficient Data`, never a number.
 * - MODELED UIC 60 full-sun rail °C is a separate value with its own weather source and timestamp.
 * - The train's circulation date and the satellite scene date are separate fields, never merged.
 */
import type { LiveRailStressSegment, NationalTrainPosition, RailSegment, SegmentThermalObservation, ThermalSensor } from "../types/contracts";
import { AGIFER_BUCKLING_REFERENCE_C } from "./physics";
import { displayLst, thermalStatus, type SegmentThermalStatus } from "./thermal";
import { DEEP_CORRIDORS } from "./trains";

export interface TrainThermalContext {
  corridor_id: string;
  segment_id: string;
  /** Segment geometry is loaded in App 1, so `Inspect Segment` can select it. */
  segmentLoaded: boolean;
  from_station: string | null;
  to_station: string | null;
  /** OBSERVED surface LST: null whenever GRAY (< 50 % clear) or unobserved. */
  lstC: number | null;
  status: SegmentThermalStatus;
  coveragePct: number | null;
  sensor: ThermalSensor | null;
  nativeResolutionM: number | null;
  /** Archived satellite scene time — never the train's circulation date. */
  sceneAcqUtc: string | null;
  /** MODELED UIC 60 full-sun rail temperature. */
  railSunC: number | null;
  railSource: "TODAY_WEATHER" | "SCENE_WEATHER" | null;
  railAtUtc: string | null;
  /** Modeled rail ≥ 46 °C: AGIFER buckling reference (inspection priority, not a limit). */
  railAtAgifer: boolean;
}

/**
 * Context for a train on M300 / M800 / M500 with a snapped segment; null otherwise (national
 * timetable trains off the deep corridors carry no 100 m segment).
 */
export function trainThermalContext(
  train: Pick<NationalTrainPosition, "corridor_id" | "segment_id"> | null,
  obsBySegment: ReadonlyMap<string, SegmentThermalObservation>,
  railToday: ReadonlyMap<string, LiveRailStressSegment> | null,
  segmentsById: ReadonlyMap<string, Pick<RailSegment, "from_station" | "to_station">>,
): TrainThermalContext | null {
  if (!train?.segment_id || !train.corridor_id || !DEEP_CORRIDORS.has(train.corridor_id)) return null;
  const id = train.segment_id;
  const obs = obsBySegment.get(id);
  const seg = segmentsById.get(id);
  const today = railToday?.get(id);
  const railSunC = today ? today.t_rail_est_sun_c : (obs?.t_rail_est_sun_c ?? null);
  const rail = Number.isFinite(railSunC) ? railSunC : null;
  return {
    corridor_id: train.corridor_id,
    segment_id: id,
    segmentLoaded: seg !== undefined,
    from_station: seg?.from_station ?? null,
    to_station: seg?.to_station ?? null,
    lstC: displayLst(obs),
    status: thermalStatus(obs),
    coveragePct: obs ? obs.valid_coverage_pct : null,
    sensor: obs?.source_sensor ?? null,
    nativeResolutionM: obs?.native_resolution_m ?? null,
    sceneAcqUtc: obs?.acq_time_utc ?? null,
    railSunC: rail,
    railSource: rail === null ? null : today ? "TODAY_WEATHER" : "SCENE_WEATHER",
    railAtUtc: today ? today.observed_at_utc : (obs?.acq_time_utc ?? null),
    railAtAgifer: rail !== null && rail >= AGIFER_BUCKLING_REFERENCE_C,
  };
}
