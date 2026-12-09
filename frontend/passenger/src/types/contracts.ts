/**
 * TypeScript DTOs mirroring frozen Pydantic v2 contracts in `contracts/schemas.py`
 * and OpenAPI 3.1 endpoints in `contracts/public_api.yaml` (Zone 2 ONLY).
 */

export type ProvenanceTag = "OBSERVED" | "MODELED" | "HYPOTHETICAL";

export type CorridorId = "M300" | "M800" | "M500";

export type TrainCategoryFilter = "ALL" | "IC" | "IRN" | "IR" | "R";

export type PositionSourceType =
  | "SCHEDULE"
  | "INFOFER_OPERATOR_GPS"
  | "INFOFER_IRIS_APPROX"
  | "GPS_AGGREGATED"
  | "DEMO_REPLAY";

export type ConfidenceClass =
  | "NONE"
  | "LOW_SINGLE"
  | "DISCORDANT"
  | "HIGH_CONCORDANT";

export type StopType =
  | "ORIGIN"
  | "COMMERCIAL"
  | "PASS"
  | "TECHNICAL"
  | "DESTINATION";

export type ActiveTab = "map" | "timetable" | "demo";

export type MapViewMode = "my_train" | "romania_radar";

export type RadarPositionSource =
  | "TIMETABLE_INTERPOLATED"
  | "GPS_AGGREGATED"
  | "DEMO_REPLAY";

export type RadarConfidenceClass =
  | "SCHEDULE_ONLY"
  | "HIGH_CONCORDANT"
  | "DEMO_REPLAY";

export type RadarCategoryFilter = "EXPRESS" | "ALL";

export type RadarTimePreset = "NOW" | "PEAK_1015";

export interface GeoJsonLineString {
  type: "LineString";
  coordinates: [number, number][];
}

export interface TrainTripKey {
  operator: string;
  train_number: string;
  service_date: string; // ISO YYYY-MM-DD (kept separate from EO scene dates)
  direction: "UP" | "DOWN";
  schedule_edition: string;
}

export interface RailSegment {
  segment_id: string;
  corridor_id: string;
  from_station: string;
  to_station: string;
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

export interface TrainScheduleStop {
  station_name: string;
  stop_type?: StopType | null;
  arrival_local: string | null;
  departure_local: string | null;
  arrival_day_offset?: number | null;
  departure_day_offset?: number | null;
  official_cfr_km: number | null;
  segment_id: string | null;
  lat?: number | null;
  lon?: number | null;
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

export interface PublicTrainSearchItem {
  train_number: string;
  train_category: string;
  operator: string;
  origin: string;
  destination: string;
  departure_local: string | null;
  arrival_local: string | null;
  stop_count: number;
  corridor_id: string | null;
  is_anchor_train: boolean;
  supports_gps_crowdsourcing: boolean;
  supports_demo_replay: boolean;
  source_license: string;
  provenance: "OBSERVED";
}

export interface PublicTrainSearchResponse {
  query: string;
  category: string;
  total_catalog_trains: number;
  matched_count: number;
  items: PublicTrainSearchItem[];
  source: string;
  provenance: "OBSERVED";
}

export interface PublicLiveRadarTrain {
  train_number: string;
  train_category: string;
  operator: string;
  service_date: string;
  origin: string;
  destination: string;
  lat: number;
  lon: number;
  bearing_deg: number;
  prev_station: string;
  next_station: string;
  leg_progress_pct: number;
  corridor_id: string | null;
  segment_id: string | null;
  is_anchor_train: boolean;
  supports_gps_crowdsourcing: boolean;
  position_source: RadarPositionSource;
  provenance: ProvenanceTag;
  confidence_class: RadarConfidenceClass;
  observation_age_sec: number | null;
  ttl_remaining_sec: number | null;
}

export interface PublicLiveRadarResponse {
  generated_at_utc: string;
  service_date: string;
  at_local: string;
  category_filter: RadarCategoryFilter;
  total_catalog_trains: number;
  active_train_count: number;
  live_gps_count: number;
  trains: PublicLiveRadarTrain[];
  source: string;
  disclaimer: string;
}

export interface PublicRailNetworkFeature {
  type: "Feature";
  properties?: {
    line_class?: string;
    [key: string]: unknown;
  };
  geometry:
    | GeoJsonLineString
    | {
        type: "MultiLineString";
        coordinates: [number, number][][];
      };
}

export interface PublicRailNetworkGeoJson {
  type: "FeatureCollection";
  features: PublicRailNetworkFeature[];
}

export interface InfoferTrainSnapshot {
  trip_key: TrainTripKey;
  source_type: "INFOFER_OPERATOR_GPS" | "INFOFER_IRIS_APPROX";
  last_station: string;
  delay_min: number | null;
  fetched_at_utc: string;
  is_cached_fallback: boolean;
  provenance: "OBSERVED";
}

export interface AggregatedTrainTelemetry {
  trip_key: TrainTripKey;
  segment_id: string;
  progress_m: number;
  window_start_utc: string;
  window_end_utc: string;
  observation_age_sec: number;
  source_type: PositionSourceType;
  confidence_class: ConfidenceClass;
  provenance: ProvenanceTag;
}

export interface PublicHealthResponse {
  status: string;
  service: string;
  zone: string;
  isolated_from_internal_db: boolean;
  m300_volunteer_covered_segment_count?: number;
}

export interface PublicTrainSummary {
  train_number: string;
  operator: string;
  corridor_id: string;
  origin: string;
  destination: string;
  service_date: string;
  schedule_edition: string;
  source_license: string;
  provenance: "OBSERVED";
}

export interface LocationSessionRequest {
  action: "start" | "stop";
  train_number: string;
  ephemeral_token?: string;
  consent_granted: boolean;
}

export interface LocationSessionResponse {
  status: "started" | "stopped";
  ephemeral_token: string;
  window_sec: number;
  expiry_sec: number;
}

export interface PassengerObservationRequest {
  ephemeral_token: string;
  trip_key: TrainTripKey;
  segment_id: string;
  progress_m: number;
  observed_at_utc: string;
}

export interface DemoReplayRequest {
  train_number: string;
  step_index?: number;
  confidence_class?: ConfidenceClass;
  observation_age_sec?: number;
}

export type ApiConnectionMode = "LIVE_PUBLIC_API" | "OFFLINE_FIXTURE_FALLBACK";
