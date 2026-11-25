/**
 * TypeScript mirror of the frozen Pydantic v2 contracts in `contracts/schemas.py`.
 * Read-only for P4: if a field changes there (P1 review), update this file to match.
 */

export type ProvenanceTag = "OBSERVED" | "MODELED" | "HYPOTHETICAL";

export interface TrainTripKey {
  operator: string;
  train_number: string;
  /** Train circulation date at origin (YYYY-MM-DD) — never a satellite scene date. */
  service_date: string;
  direction: "UP" | "DOWN";
  schedule_edition: string;
}

export interface GeoJsonLineString {
  type: "LineString";
  /** Ordered [lon, lat] WGS84 pairs. */
  coordinates: [number, number][];
}

export interface RailSegment {
  segment_id: string;
  corridor_id: string;
  from_station: string;
  to_station: string;
  /** OSM geometric chainage (m) — never the official CFR kilometrage. */
  geom_dist_start_m: number;
  geom_dist_end_m: number;
  official_cfr_km: string | null;
  crs: string;
  center_lat: number;
  center_lon: number;
  geometry_geojson?: GeoJsonLineString | null;
  line_speed_baseline_kmh: number;
  provenance: "OBSERVED";
}

export type StopType = "ORIGIN" | "COMMERCIAL" | "PASS" | "TECHNICAL" | "DESTINATION";

export interface TrainScheduleStop {
  station_name: string;
  stop_type?: StopType | null;
  arrival_local: string | null;
  departure_local: string | null;
  arrival_day_offset?: number | null;
  departure_day_offset?: number | null;
  official_cfr_km: number | null;
  segment_id: string | null;
}

export interface TrainSchedule {
  trip_key: TrainTripKey;
  corridor_id: string;
  origin: string;
  destination: string;
  source_license: string;
  provenance: "OBSERVED";
  stops: TrainScheduleStop[];
}

export type ThermalSensor = "LANDSAT9_TIRS2" | "SENTINEL3_SLSTR" | "ECOSTRESS";
export type PassType = "DAY" | "NIGHT";

export interface SegmentThermalObservation {
  segment_id: string;
  corridor_id: string;
  geom_dist_start_m: number;
  geom_dist_end_m: number;
  official_cfr_km: string | null;

  scene_id: string;
  source_sensor: ThermalSensor;
  native_resolution_m: number;
  pass_type: PassType;
  /** Archived satellite scene acquisition time (UTC) — never the train date. */
  acq_time_utc: string;
  valid_coverage_pct: number;
  lst_median_c: number | null;
  lst_anomaly_c: number | null;
  native_pixel_count: number;
  shared_pixel_group: string;

  meteo_source: string;
  meteo_issue_time_utc: string;
  air_temp_c: number;
  solar_rad_wm2: number;
  wind_speed_ms: number;
  t_rail_est_sun_c: number;
  t_rail_est_shade_c: number;
  t_neutral_assumed_c: number;
  ideal_thermal_stress_mpa: number;

  provenance_obs: "OBSERVED";
  provenance_model: "MODELED";
}

export interface AggregatedTrainTelemetry {
  trip_key: TrainTripKey;
  segment_id: string;
  progress_m: number;
  window_start_utc: string;
  window_end_utc: string;
  observation_age_sec: number;
  source_type: "SCHEDULE" | "INFOFER_OPERATOR_GPS" | "INFOFER_IRIS_APPROX" | "GPS_AGGREGATED" | "DEMO_REPLAY";
  confidence_class: "NONE" | "LOW_SINGLE" | "DISCORDANT" | "HIGH_CONCORDANT";
  provenance: ProvenanceTag;
}

export interface InternalTrainDetail {
  schedule: TrainSchedule;
  latest_telemetry: AggregatedTrainTelemetry | null;
}

/** Mirrors `STANDARD_WHAT_IF_DISCLAIMER` in contracts/schemas.py. */
export const STANDARD_SAFETY_DISCLAIMER =
  "HYPOTHETICAL SCENARIO ONLY — NOT AN AUTOMATED OPERATIONAL SAFETY ORDER. " +
  "Supports inspection prioritization and delay sensitivity analysis. " +
  "CFR's >=50°C heat measure is not an absolute buckling boundary " +
  "(AGIFER Sîrca–Podu Iloaiei June 29, 2022 buckled at 46°C after track works); " +
  "automated operational speed restrictions require EU Reg. 402/2013 safety assessment.";

export type HazardType =
  | "EGMS_GROUND_MOTION"
  | "PRECIPITATION"
  | "FROST_SNOW"
  | "SEISMIC_EMSC"
  | "VEGETATION_NDVI";

/** Independent physical hazard observation (NEVER averaged into a black-box scalar). */
export interface HazardObservation {
  segment_id: string;
  hazard_type: HazardType;
  value: number;
  unit: string;
  acq_time_utc: string;
  source: string;
  confidence: "HIGH" | "MEDIUM" | "LOW" | "INSUFFICIENT";
  provenance: "OBSERVED" | "MODELED";
  notes?: string | null;
}

export interface WhatIfSegmentRestriction {
  segment_id: string;
  length_km: number;
  baseline_speed_kmh: number;
  capped_speed_kmh: number;
}

export interface WhatIfRequest {
  train_number: string;
  restrictions: WhatIfSegmentRestriction[];
}

export interface WhatIfResult {
  train_number: string;
  total_restricted_km: number;
  baseline_travel_min: number;
  scenario_travel_min: number;
  added_delay_min: number;
  provenance: "HYPOTHETICAL";
  disclaimer: string;
}

export interface DesSimulationRequest {
  train_a_id: string;
  train_b_id: string;
  section_length_km: number;
  baseline_speed_kmh: number;
  train_a_capped_speed_kmh: number;
  train_a_initial_delay_min: number;
  train_b_scheduled_departure_offset_min: number;
  crossing_clearance_min: number;
}

export interface DesTrainOutcome {
  train_id: string;
  scheduled_arrival_min: number;
  simulated_arrival_min: number;
  crossing_wait_min: number;
  total_delay_min: number;
}

export interface DesSimulationResult {
  topology_label: "SCHEMATIC_SINGLE_TRACK_3STATIONS";
  conflicts_detected: number;
  secondary_delay_min: number;
  trains: DesTrainOutcome[];
  provenance: "HYPOTHETICAL";
  disclaimer: string;
}

/** Mirrors `JuryScoreboardMetrics` (GET /api/internal/scoreboard). */
export interface JuryScoreboardMetrics {
  generated_at_utc: string;
  corridor_id: string;
  corridor_km_processed: number;
  valid_segments_clear_pct: number;
  valid_segments_cloudy_pct: number;
  obs_age_hours_p50: number;
  obs_age_hours_p95: number;
  shared_pixel_segments_count: number;
  buffer_sensitivity_100m_vs_250m_delta_c: number;
  simulated_delay_minutes_total: number;
  des_conflicts_count: number;
  gps_synthetic_coverage_pct: number;
  gps_volunteer_coverage_pct: number;
  pwa_battery_drain_pct_per_hr: number | null;
  offline_reproducible: boolean;
  aim_space_committed_files: number;
}

/** P3's per-KPI provenance (backend/internal_api/scoreboard.py `KpiStatus`). */
export type ScoreboardKpiStatus =
  | "MEASURED"
  | "HYPOTHETICAL"
  | "STATION_REPORTED"
  | "VERIFIED_CHECK"
  | "PENDING_INPUT"
  | (string & {});

/** `GET /api/internal/scoreboard` = frozen metrics + honest per-KPI rendering metadata. */
export interface JuryScoreboardResponse extends JuryScoreboardMetrics {
  kpi_status?: Record<string, ScoreboardKpiStatus>;
  kpi_sources?: Record<string, string>;
  methodology?: Record<string, string>;
  pending_inputs?: string[];
  scenario_breakdown?: {
    scenario_id: string;
    engine: string;
    added_delay_min: number;
    conflicts_detected: number;
    provenance: "HYPOTHETICAL";
  }[];
}
