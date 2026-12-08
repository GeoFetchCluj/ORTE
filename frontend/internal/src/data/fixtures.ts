/**
 * Offline fallback data: the frozen deterministic fixtures in `contracts/fixtures/`
 * (owned by P1), bundled at build time so the dashboard runs with zero network.
 */
import segmentsJson from "@fixtures/segments_demo.json";
import thermalJson from "@fixtures/thermal_obs_demo.json";
import scheduleJson from "@fixtures/irn473_schedule_demo.json";
import telemetryJson from "@fixtures/telemetry_demo.json";
import hazardsJson from "@fixtures/hazards_demo.json";
import corridorsJson from "@fixtures/corridors_demo.json";
import nationalTrainsJson from "@fixtures/national_trains_demo.json";
import type {
  AggregatedTrainTelemetry,
  CorridorCatalogEntry,
  HazardObservation,
  InternalTrainDetail,
  NationalTrainsResponse,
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

/** DEMO_FIXTURE hazard rows (3 segments). Their `source` strings carry the DEMO_FIXTURE tag. */
export const FIXTURE_HAZARDS = hazardsJson as unknown as HazardObservation[];

/** Frozen D-46 corridor catalog (only M300 has offline segments). */
export const FIXTURE_CORRIDORS = corridorsJson as unknown as CorridorCatalogEntry[];

/** Frozen D-76 national fleet snapshot (10:15 on Demo Day, 5 trains incl. IRN 473 Demo Replay). */
export const FIXTURE_NATIONAL_TRAINS = nationalTrainsJson as unknown as NationalTrainsResponse;
