/**
 * Offline fallback data: the frozen deterministic fixtures in `contracts/fixtures/`
 * (owned by P1), bundled at build time so the dashboard runs with zero network.
 */
import segmentsJson from "@fixtures/segments_demo.json";
import thermalJson from "@fixtures/thermal_obs_demo.json";
import scheduleJson from "@fixtures/irn473_schedule_demo.json";
import telemetryJson from "@fixtures/telemetry_demo.json";
import type {
  AggregatedTrainTelemetry,
  InternalTrainDetail,
  RailSegment,
  SegmentThermalObservation,
  TrainSchedule,
} from "../types/contracts";

export const FIXTURE_SEGMENTS = segmentsJson as unknown as RailSegment[];
export const FIXTURE_THERMAL = thermalJson as unknown as SegmentThermalObservation[];
export const FIXTURE_TRAIN_DETAIL: InternalTrainDetail = {
  schedule: scheduleJson as unknown as TrainSchedule,
  latest_telemetry: telemetryJson as unknown as AggregatedTrainTelemetry,
};
