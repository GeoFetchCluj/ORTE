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

// --- D-46 multi-scale (contracts/schemas.py: Sentinel3BackdropMeta, CorridorCatalogEntry) ---

/** [west_lon, south_lat, east_lon, north_lat] in WGS84. */
export type BoundsWgs84 = [number, number, number, number];

export interface Sentinel3BackdropMeta {
  scene_id: string;
  sensor: "SENTINEL3_SLSTR";
  /** Always 1000: Sentinel-3 SLSTR LST is 1 km native. */
  native_resolution_m: number;
  pass_type: PassType;
  acq_time_utc: string;
  bounds_wgs84: BoundsWgs84;
  lst_min_c: number;
  lst_max_c: number;
  valid_cells: number;
  cloud_masked_cells: number;
  image_url: string;
  provenance: "OBSERVED";
  disclaimer?: string;
}

export interface CorridorCatalogEntry {
  corridor_id: string;
  name: string;
  tier: "DEEP_100M_LANDSAT" | "NATIONAL_1KM_OVERVIEW";
  segment_count: number;
  length_km: number;
  anchor_train: string | null;
  story_highlight: string;
  bounds_wgs84: BoundsWgs84;
  provenance: "OBSERVED";
}

// --- D-52 thermal sharpening (contracts/schemas.py: ThermalSharpening*) --------------------

export interface ThermalSharpeningModelScore {
  model_name: string;
  model_family: "BASELINE" | "LINEAR_TSHARP" | "TREE_GBDT" | "NEURAL_MLP";
  rmse_c: number;
  mae_c: number;
  r2: number;
  bias_c: number;
  rmse_improvement_vs_s3_pct: number;
}

export interface ThermalSharpeningSummary {
  scene_s3_id: string;
  scene_l9_id: string;
  acq_time_s3_utc: string;
  acq_time_l9_utc: string;
  training_pixel_count: number;
  cv_strategy: string;
  spatial_blocks: number;
  features: string[];
  winning_model: string;
  baseline_s3_rmse_c: number;
  winning_model_rmse_c: number;
  rmse_reduction_c: number;
  rmse_reduction_pct: number;
  models: ThermalSharpeningModelScore[];
  aim_space_used: false;
  provenance: "MODELED";
  disclaimer?: string;
}

export interface ThermalSharpeningSegmentRow {
  segment_id: string;
  corridor_id: string;
  s3_1km_lst_c: number | null;
  sharpened_100m_lst_c: number | null;
  l9_100m_observed_lst_c: number | null;
  residual_c: number | null;
  model_name: string;
  provenance: "MODELED";
}

export interface ThermalSharpeningResponse {
  summary: ThermalSharpeningSummary;
  segments: ThermalSharpeningSegmentRow[];
}

// --- D-61 live conditions (contracts/schemas.py: LiveConditionsResponse) --------------------

export type StressRegime = "COMPRESSIVE_SUMMER" | "NEUTRAL" | "TENSILE_WINTER";

export interface LiveWeatherStation {
  corridor_id: string;
  station_name: string;
  lat: number;
  lon: number;
  observed_at_utc: string;
  air_temp_c: number;
  wind_speed_ms: number;
  solar_rad_wm2: number;
  precip_mm: number;
  meteo_provenance: "OBSERVED";
  t_rail_est_sun_c: number;
  t_rail_est_shade_c: number;
  t_neutral_assumed_c: number;
  ideal_thermal_stress_mpa: number;
  stress_regime: StressRegime;
  rail_model_provenance: "MODELED";
  source: string;
}

export interface LiveSeismicEvent {
  event_id: string;
  time_utc: string;
  magnitude_ml: number;
  depth_km: number;
  lat: number;
  lon: number;
  region: string;
  nearest_corridor_id: string;
  distance_km: number;
  provenance: "OBSERVED";
  source: string;
}

export interface LiveConditionsResponse {
  fetched_at_utc: string;
  live_status: "LIVE" | "PARTIAL" | "OFFLINE";
  weather_status: "LIVE" | "OFFLINE";
  seismic_status: "LIVE" | "OFFLINE";
  weather_stations: LiveWeatherStation[];
  seismic_events: LiveSeismicEvent[];
  cache_ttl_sec: number;
  offline_note: string | null;
  disclaimer: string;
}

// --- D-67 hourly live MODELED rail stress map (contracts/schemas.py: LiveCorridorRailStressResponse)

export interface LiveRailStressSegment {
  segment_id: string;
  corridor_id: string;
  observed_at_utc: string;
  air_temp_c: number;
  wind_speed_ms: number;
  solar_rad_wm2: number;
  precip_mm: number;
  t_rail_est_sun_c: number;
  t_rail_est_shade_c: number;
  t_neutral_assumed_c: number;
  ideal_thermal_stress_mpa: number;
  stress_regime: StressRegime;
  provenance: "MODELED";
}

export interface LiveCorridorRailStressResponse {
  fetched_at_utc: string;
  live_status: "LIVE" | "OFFLINE";
  corridor_id: string;
  sampled_anchor_count: number;
  segments: LiveRailStressSegment[];
  cache_ttl_sec: number;
  provenance: "MODELED";
  source: string;
  offline_note: string | null;
  disclaimer: string;
}

// --- D-76 national live train fleet (contracts/schemas.py: NationalTrainPosition, NationalTrainsResponse)

export type NationalTrainSourceType = "TIMETABLE_INTERPOLATED" | "GPS_AGGREGATED" | "DEMO_REPLAY";
export type NationalTrainConfidence = "SCHEDULE_ONLY" | "HIGH_CONCORDANT" | "DEMO_REPLAY";

export interface NationalTrainPosition {
  train_number: string;
  train_category: string;
  operator: string;
  /** Origin circulation date (YYYY-MM-DD) — never a satellite scene date. */
  service_date: string;
  origin: string;
  destination: string;
  lat: number;
  lon: number;
  bearing_deg: number;
  prev_station: string;
  next_station: string;
  prev_departure_local: string | null;
  next_arrival_local: string | null;
  leg_progress_pct: number;
  corridor_id: string | null;
  segment_id: string | null;
  progress_m: number | null;
  is_anchor_train: boolean;
  position_source: NationalTrainSourceType;
  provenance: ProvenanceTag;
  confidence_class: NationalTrainConfidence;
  /** Bridged pins only (≤ 120 s); null for timetable positions. */
  observation_age_sec: number | null;
  /** Bridged pins only (≤ 120 s GDPR RAM TTL); null for timetable positions. */
  ttl_remaining_sec: number | null;
}

export interface NationalTrainsResponse {
  generated_at_utc: string;
  service_date: string;
  at_local: string;
  fleet_scope: "FULL_ROMANIA_CFR_XML" | "ANCHOR_CORRIDORS_ONLY";
  total_catalog_trains: number;
  active_train_count: number;
  live_bridge_count: number;
  corridor_filter: string;
  trains: NationalTrainPosition[];
  source: string;
  disclaimer: string;
}
