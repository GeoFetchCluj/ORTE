"""Frozen Pydantic v2 domain schemas & scientific/privacy guardrails.

All 5 stations (P1-P5) build against these canonical models.
NEVER modify this file without P1 review AND updating contracts/fixtures/ + tests
in the exact same commit.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

ProvenanceTag = Literal["OBSERVED", "MODELED", "HYPOTHETICAL"]
UserRole = Literal["viewer", "analyst", "admin"]

STANDARD_WHAT_IF_DISCLAIMER = (
    "HYPOTHETICAL SCENARIO ONLY — NOT AN AUTOMATED OPERATIONAL SAFETY ORDER. "
    "Supports inspection prioritization and delay sensitivity analysis. "
    "CFR's >=50°C heat measure is not an absolute buckling boundary "
    "(AGIFER Sîrca–Podu Iloaiei June 29, 2022 buckled at 46°C after track works); "
    "automated operational speed restrictions require EU Reg. 402/2013 safety assessment."
)


class TrainTripKey(BaseModel):
    """Canonical composite identifier for a scheduled Romanian railway service."""

    operator: str = Field(..., min_length=1, description="Rail operator (e.g., CFR Călători)")
    train_number: str = Field(..., min_length=1, description="Train designation (e.g., IRN 473)")
    service_date: date = Field(
        ..., description="Train circulation date (kept separate from EO date)"
    )
    direction: Literal["UP", "DOWN"] = Field(..., description="Corridor travel direction")
    schedule_edition: str = Field(
        ...,
        min_length=1,
        description="Official schedule edition tag (e.g., 2025-2026_OGL_20251208)",
    )


class GeoJsonLineString(BaseModel):
    """WGS84 (EPSG:4326) GeoJSON LineString geometry for MapLibre GL JS rendering."""

    type: Literal["LineString"] = "LineString"
    coordinates: list[tuple[float, float]] = Field(
        ..., min_length=2, description="Ordered [lon, lat] WGS84 coordinate pairs"
    )


class RailSegment(BaseModel):
    """~1 km station-bounded railway corridor segment on Corridor M300."""

    segment_id: str = Field(..., min_length=1)
    corridor_id: str = Field(..., min_length=1, description="e.g., M300")
    from_station: str = Field(..., min_length=1)
    to_station: str = Field(..., min_length=1)
    geom_dist_start_m: float = Field(..., ge=0.0, description="OSM geometric chainage start (m)")
    geom_dist_end_m: float = Field(..., gt=0.0, description="OSM geometric chainage end (m)")
    official_cfr_km: str | None = Field(
        default=None,
        description="Official CFR kilometrage kept separate from OSM geometric distance",
    )
    crs: str = Field(default="EPSG:3844", description="Projected metric CRS used for segmentation")
    center_lat: float = Field(..., ge=-90.0, le=90.0)
    center_lon: float = Field(..., ge=-180.0, le=180.0)
    geometry_geojson: GeoJsonLineString | None = Field(
        default=None,
        description="Optional WGS84 (EPSG:4326) GeoJSON LineString for MapLibre track rendering",
    )
    line_speed_baseline_kmh: float = Field(default=100.0, gt=0.0, le=200.0)
    provenance: Literal["OBSERVED"] = "OBSERVED"

    @model_validator(mode="after")
    def _validate_distance_order(self) -> RailSegment:
        if self.geom_dist_end_m <= self.geom_dist_start_m:
            raise ValueError("geom_dist_end_m must be strictly greater than geom_dist_start_m")
        return self


class TrainScheduleStop(BaseModel):
    """Single station stop or passing point in an official CFR Călători XML timetable."""

    station_name: str = Field(..., min_length=1)
    stop_type: Literal["ORIGIN", "COMMERCIAL", "PASS", "TECHNICAL", "DESTINATION"] | None = Field(
        default=None,
        description="CFR stop classification distinguishing commercial stops from passing points",
    )
    arrival_local: str | None = Field(
        default=None, description="HH:MM local time or None at origin"
    )
    departure_local: str | None = Field(
        default=None, description="HH:MM local time or None at destination"
    )
    arrival_day_offset: int | None = Field(
        default=None,
        ge=0,
        description="Days after origin service_date (e.g. 1 for overnight IRN 473 morning arrival)",
    )
    departure_day_offset: int | None = Field(
        default=None,
        ge=0,
        description="Days after origin service_date",
    )
    official_cfr_km: float | None = Field(default=None, ge=0.0)
    segment_id: str | None = Field(default=None)
    lat: float | None = Field(default=None, ge=-90.0, le=90.0)
    lon: float | None = Field(default=None, ge=-180.0, le=180.0)


class TrainSchedule(BaseModel):
    """Official schedule-first timetable record parsed from data.gov.ro CFR XML."""

    trip_key: TrainTripKey
    corridor_id: str = Field(..., min_length=1)
    origin: str = Field(..., min_length=1)
    destination: str = Field(..., min_length=1)
    source_license: str = Field(default="OGL-ROU-1.0")
    provenance: Literal["OBSERVED"] = "OBSERVED"
    stops: list[TrainScheduleStop] = Field(..., min_length=2)


class SegmentThermalObservation(BaseModel):
    """Combined OBSERVED satellite LST and MODELED railtemp thermal physics for a segment.

    Scientific Guardrails Enforced:
    - If valid_coverage_pct < 50.0, lst_median_c and lst_anomaly_c MUST be None (renders GRAY).
    - If source_sensor == "LANDSAT9_TIRS2", native_resolution_m MUST be 100 (never 30).
    - Satellite LST is NEVER labeled as measured steel rail temperature (0.14% pixel fill).
    """

    # Spatial identifiers
    segment_id: str = Field(..., min_length=1)
    corridor_id: str = Field(..., min_length=1)
    geom_dist_start_m: float = Field(..., ge=0.0)
    geom_dist_end_m: float = Field(..., gt=0.0)
    official_cfr_km: str | None = Field(default=None)

    # Observed satellite thermal properties
    scene_id: str = Field(..., min_length=1)
    source_sensor: Literal["LANDSAT9_TIRS2", "SENTINEL3_SLSTR", "ECOSTRESS"]
    native_resolution_m: int = Field(..., gt=0)
    pass_type: Literal["DAY", "NIGHT"]
    acq_time_utc: datetime
    valid_coverage_pct: float = Field(..., ge=0.0, le=100.0)
    lst_median_c: float | None = Field(default=None)
    lst_anomaly_c: float | None = Field(default=None)
    native_pixel_count: int = Field(..., ge=0)
    shared_pixel_group: str = Field(
        ...,
        min_length=1,
        description="Identifier flagging adjacent segments sharing the same native thermal pixel",
    )

    # Modeled rail physics (Piloto et al. railtemp + idealized axial stress)
    meteo_source: str = Field(..., min_length=1)
    meteo_issue_time_utc: datetime
    air_temp_c: float
    solar_rad_wm2: float = Field(..., ge=0.0)
    wind_speed_ms: float = Field(..., ge=0.0)
    t_rail_est_sun_c: float
    t_rail_est_shade_c: float
    t_neutral_assumed_c: float = Field(default=25.0)
    ideal_thermal_stress_mpa: float

    # Explicit three-way provenance separation
    provenance_obs: Literal["OBSERVED"] = "OBSERVED"
    provenance_model: Literal["MODELED"] = "MODELED"

    @model_validator(mode="after")
    def _enforce_scientific_guardrails(self) -> SegmentThermalObservation:
        if self.geom_dist_end_m <= self.geom_dist_start_m:
            raise ValueError("geom_dist_end_m must be strictly greater than geom_dist_start_m")

        if self.valid_coverage_pct < 50.0 and (
            self.lst_median_c is not None or self.lst_anomaly_c is not None
        ):
            raise ValueError(
                "Scientific guardrail violation: when valid_coverage_pct < 50.0, "
                "both lst_median_c and lst_anomaly_c MUST be None "
                "(render GRAY / Insufficient Data)."
            )

        if self.source_sensor == "LANDSAT9_TIRS2" and self.native_resolution_m != 100:
            raise ValueError(
                "Scientific guardrail violation: LANDSAT9_TIRS2 native thermal resolution "
                "MUST be reported as 100 m (never 30 m)."
            )

        return self


class HazardObservation(BaseModel):
    """Independent physical hazard observation (NEVER averaged into a black-box scalar)."""

    segment_id: str = Field(..., min_length=1)
    hazard_type: Literal[
        "EGMS_GROUND_MOTION",
        "PRECIPITATION",
        "FROST_SNOW",
        "SEISMIC_EMSC",
        "VEGETATION_NDVI",
    ]
    value: float
    unit: str = Field(..., min_length=1, description="Physical unit: mm/yr, mm, M_L, NDVI, etc.")
    acq_time_utc: datetime
    source: str = Field(..., min_length=1)
    confidence: Literal["HIGH", "MEDIUM", "LOW", "INSUFFICIENT"]
    provenance: Literal["OBSERVED", "MODELED"]
    notes: str | None = Field(default=None)


class InfoferTrainSnapshot(BaseModel):
    """Server-side authorized Infofer polling snapshot (cached to Parquet for offline Demo Day)."""

    trip_key: TrainTripKey
    source_type: Literal["INFOFER_OPERATOR_GPS", "INFOFER_IRIS_APPROX"]
    last_station: str = Field(..., min_length=1)
    delay_min: int
    fetched_at_utc: datetime
    is_cached_fallback: bool = Field(default=False)
    provenance: Literal["OBSERVED"] = "OBSERVED"


class AggregatedTrainTelemetry(BaseModel):
    """Anonymized, GDPR-compliant train telemetry crossing the Zone 2 -> Zone 1 bridge.

    `extra="forbid"` strictly rejects raw PII fields such as user_id, device_id,
    session_id, raw_lat, raw_lon, or contributor_count.
    """

    model_config = ConfigDict(extra="forbid")

    trip_key: TrainTripKey
    segment_id: str = Field(..., min_length=1)
    progress_m: float = Field(..., ge=0.0)
    window_start_utc: datetime
    window_end_utc: datetime
    observation_age_sec: int = Field(..., ge=0)
    source_type: Literal[
        "SCHEDULE",
        "INFOFER_OPERATOR_GPS",
        "INFOFER_IRIS_APPROX",
        "GPS_AGGREGATED",
        "DEMO_REPLAY",
    ]
    confidence_class: Literal["NONE", "LOW_SINGLE", "DISCORDANT", "HIGH_CONCORDANT"]
    provenance: ProvenanceTag

    @model_validator(mode="after")
    def _validate_window(self) -> AggregatedTrainTelemetry:
        if self.window_end_utc < self.window_start_utc:
            raise ValueError("window_end_utc cannot precede window_start_utc")
        return self


class InternalTrainDetail(BaseModel):
    """Zone 1 train detail envelope (`GET /api/internal/trains/{train_number}`)."""

    schedule: TrainSchedule
    latest_telemetry: AggregatedTrainTelemetry | None = None


class WhatIfSegmentRestriction(BaseModel):
    """Single hypothetical speed cap applied to a corridor segment."""

    segment_id: str = Field(..., min_length=1)
    length_km: float = Field(..., gt=0.0)
    baseline_speed_kmh: float = Field(..., gt=0.0, le=200.0)
    capped_speed_kmh: float = Field(..., gt=0.0, le=200.0)

    @model_validator(mode="after")
    def _validate_cap(self) -> WhatIfSegmentRestriction:
        if self.capped_speed_kmh > self.baseline_speed_kmh:
            raise ValueError("capped_speed_kmh cannot exceed baseline_speed_kmh")
        return self


class WhatIfRequest(BaseModel):
    """Request for manual hypothetical What-If speed cap travel-time simulation."""

    train_number: str = Field(..., min_length=1)
    restrictions: list[WhatIfSegmentRestriction] = Field(..., min_length=1)


class WhatIfResult(BaseModel):
    """Result of manual What-If speed cap scenario (strictly labeled HYPOTHETICAL)."""

    train_number: str = Field(..., min_length=1)
    total_restricted_km: float = Field(..., ge=0.0)
    baseline_travel_min: float = Field(..., ge=0.0)
    scenario_travel_min: float = Field(..., ge=0.0)
    added_delay_min: float = Field(..., ge=0.0)
    provenance: Literal["HYPOTHETICAL"] = "HYPOTHETICAL"
    disclaimer: str = Field(default=STANDARD_WHAT_IF_DISCLAIMER)


class DesSimulationRequest(BaseModel):
    """Parameters for schematic 3-station / 1-crossing-loop / 2-opposing-train single-track DES."""

    train_a_id: str = Field(default="IRN 473")
    train_b_id: str = Field(default="R 3002")
    section_length_km: float = Field(default=10.0, gt=0.0)
    baseline_speed_kmh: float = Field(default=100.0, gt=0.0, le=200.0)
    train_a_capped_speed_kmh: float = Field(default=60.0, gt=0.0, le=200.0)
    train_a_initial_delay_min: float = Field(default=0.0, ge=0.0)
    train_b_scheduled_departure_offset_min: float = Field(default=6.0, ge=0.0)
    crossing_clearance_min: float = Field(default=2.0, ge=0.0)


class DesTrainOutcome(BaseModel):
    """Simulated arrival and waiting delay for one train in the schematic single-track DES."""

    train_id: str = Field(..., min_length=1)
    scheduled_arrival_min: float = Field(..., ge=0.0)
    simulated_arrival_min: float = Field(..., ge=0.0)
    crossing_wait_min: float = Field(..., ge=0.0)
    total_delay_min: float = Field(..., ge=0.0)


class DesSimulationResult(BaseModel):
    """Output of the didactic single-track Discrete Event Simulator."""

    topology_label: Literal["SCHEMATIC_SINGLE_TRACK_3STATIONS"] = "SCHEMATIC_SINGLE_TRACK_3STATIONS"
    conflicts_detected: int = Field(..., ge=0)
    secondary_delay_min: float = Field(..., ge=0.0)
    trains: list[DesTrainOutcome] = Field(..., min_length=2)
    provenance: Literal["HYPOTHETICAL"] = "HYPOTHETICAL"
    disclaimer: str = Field(
        default=(
            "DIDACTIC SCHEMATIC MODEL (3 stations / 1 crossing loop / 2 opposing trains) "
            "illustrating single-track delay propagation (DRR 2026: 7,600 of 10,615 km single "
            "track). Not an operational dispatching engine."
        )
    )


class JuryScoreboardMetrics(BaseModel):
    """Deterministic Jury Scoreboard KPIs computed from committed data/processed/ artifacts."""

    generated_at_utc: datetime
    corridor_id: str = Field(default="M300")
    corridor_km_processed: float = Field(..., ge=0.0)
    valid_segments_clear_pct: float = Field(..., ge=0.0, le=100.0)
    valid_segments_cloudy_pct: float = Field(..., ge=0.0, le=100.0)
    obs_age_hours_p50: float = Field(..., ge=0.0)
    obs_age_hours_p95: float = Field(..., ge=0.0)
    shared_pixel_segments_count: int = Field(..., ge=0)
    buffer_sensitivity_100m_vs_250m_delta_c: float = Field(..., ge=0.0)
    simulated_delay_minutes_total: float = Field(..., ge=0.0)
    des_conflicts_count: int = Field(..., ge=0)
    gps_synthetic_coverage_pct: float = Field(..., ge=0.0, le=100.0)
    gps_volunteer_coverage_pct: float = Field(..., ge=0.0, le=100.0)
    pwa_battery_drain_pct_per_hr: float | None = Field(default=None, ge=0.0)
    offline_reproducible: bool = Field(default=True)
    aim_space_committed_files: int = Field(default=0, ge=0, le=0)


class Sentinel3BackdropMeta(BaseModel):
    """Metadata for national 1 km Sentinel-3 SLSTR macro thermal PNG overlay (`D-46`)."""

    scene_id: str = Field(..., min_length=1)
    sensor: Literal["SENTINEL3_SLSTR"] = "SENTINEL3_SLSTR"
    native_resolution_m: int = Field(
        default=1000,
        ge=1000,
        le=1000,
        description="Honest native thermal pixel resolution for Sentinel-3 SLSTR (1000 m)",
    )
    pass_type: Literal["DAY", "NIGHT"] = "DAY"
    acq_time_utc: datetime
    bounds_wgs84: tuple[float, float, float, float] = Field(
        ...,
        description="WGS84 bounding box [west_lon, south_lat, east_lon, north_lat]",
    )
    lst_min_c: float
    lst_max_c: float
    valid_cells: int = Field(..., ge=0)
    cloud_masked_cells: int = Field(..., ge=0)
    image_url: str = Field(default="/api/internal/backdrop/s3.png")
    provenance: Literal["OBSERVED"] = "OBSERVED"
    disclaimer: str = Field(
        default=(
            "1 km native Sentinel-3 SLSTR land surface temperature for national macro heatwave "
            "triage only — NOT measured rail steel temperature. Zoom into deep corridors "
            "(M300, M800, M500) for 100 m native Landsat 9 + UIC 60 railtemp screening."
        )
    )

    @model_validator(mode="after")
    def _validate_bounds_and_range(self) -> Sentinel3BackdropMeta:
        west, south, east, north = self.bounds_wgs84
        if not (-180.0 <= west < east <= 180.0 and -90.0 <= south < north <= 90.0):
            raise ValueError("bounds_wgs84 must satisfy -180<=west<east<=180 and -90<=south<north")
        if self.lst_max_c < self.lst_min_c:
            raise ValueError("lst_max_c cannot be less than lst_min_c")
        return self


class CorridorCatalogEntry(BaseModel):
    """Summary entry for a high-precision corridor exposed by `GET /api/internal/corridors`."""

    corridor_id: str = Field(..., min_length=1, description="e.g., M300, M800, M500")
    name: str = Field(..., min_length=1)
    tier: Literal["DEEP_100M_LANDSAT", "NATIONAL_1KM_OVERVIEW"] = "DEEP_100M_LANDSAT"
    segment_count: int = Field(..., ge=0)
    length_km: float = Field(..., ge=0.0)
    anchor_train: str | None = Field(default=None)
    story_highlight: str = Field(..., min_length=1)
    bounds_wgs84: tuple[float, float, float, float]
    provenance: Literal["OBSERVED"] = "OBSERVED"

    @model_validator(mode="after")
    def _validate_bounds(self) -> CorridorCatalogEntry:
        west, south, east, north = self.bounds_wgs84
        if not (-180.0 <= west < east <= 180.0 and -90.0 <= south < north <= 90.0):
            raise ValueError("bounds_wgs84 must satisfy -180<=west<east<=180 and -90<=south<north")
        return self


class ThermalSharpeningModelScore(BaseModel):
    """Out-of-fold 2D Spatial Block CV benchmark metrics for one thermal sharpening model."""

    model_name: str = Field(..., min_length=1)
    model_family: Literal["BASELINE", "LINEAR_TSHARP", "TREE_GBDT", "NEURAL_MLP"]
    rmse_c: float = Field(..., ge=0.0)
    mae_c: float = Field(..., ge=0.0)
    r2: float = Field(..., le=1.0)
    bias_c: float
    rmse_improvement_vs_s3_pct: float


class ThermalSharpeningSummary(BaseModel):
    """Auditable ML summary for Sentinel-3 1 km -> 100 m residual thermal sharpening (D-52)."""

    scene_s3_id: str = Field(..., min_length=1)
    scene_l9_id: str = Field(..., min_length=1)
    acq_time_s3_utc: datetime
    acq_time_l9_utc: datetime
    training_pixel_count: int = Field(..., gt=0)
    cv_strategy: str = Field(..., min_length=1)
    spatial_blocks: int = Field(..., ge=2)
    features: list[str] = Field(..., min_length=1)
    winning_model: str = Field(..., min_length=1)
    baseline_s3_rmse_c: float = Field(..., ge=0.0)
    winning_model_rmse_c: float = Field(..., ge=0.0)
    rmse_reduction_c: float
    rmse_reduction_pct: float
    models: list[ThermalSharpeningModelScore] = Field(..., min_length=2)
    aim_space_used: Literal[False] = False
    provenance: Literal["MODELED"] = "MODELED"
    disclaimer: str = Field(
        default=(
            "MODELED 100 m thermal sharpening from 1 km Sentinel-3 SLSTR + 10 m Sentinel-2 "
            "NDVI/NDBI/NDWI + Copernicus DEM (trained exclusively on open Copernicus/USGS data; "
            "zero AIM Space VHR data). Evaluated with 2D Spatial Block CV against same-day "
            "Landsat 9 ST_B10. Never replaces OBSERVED Landsat 9 and never fills cloudy pixels."
        )
    )


class ThermalSharpeningSegmentRow(BaseModel):
    """Per-segment MODELED 100 m thermal sharpening comparison against S3 1 km & L9 100 m."""

    segment_id: str = Field(..., min_length=1)
    corridor_id: str = Field(..., min_length=1)
    s3_1km_lst_c: float | None = Field(default=None)
    sharpened_100m_lst_c: float | None = Field(default=None)
    l9_100m_observed_lst_c: float | None = Field(default=None)
    residual_c: float | None = Field(default=None)
    model_name: str = Field(..., min_length=1)
    provenance: Literal["MODELED"] = "MODELED"

    @model_validator(mode="after")
    def _enforce_no_cloud_fabrication(self) -> ThermalSharpeningSegmentRow:
        if self.s3_1km_lst_c is None and self.sharpened_100m_lst_c is not None:
            raise ValueError(
                "Guardrail 1 violation: sharpened_100m_lst_c must be None when s3_1km_lst_c is "
                "cloud-masked (None) — never fabricate LST over clouds."
            )
        return self


class ThermalSharpeningResponse(BaseModel):
    """Envelope returned by `GET /api/internal/thermal-sharpening`."""

    summary: ThermalSharpeningSummary
    segments: list[ThermalSharpeningSegmentRow]


class LiveWeatherStation(BaseModel):
    """Real-time corridor weather (OBSERVED) + live UIC 60 rail-stress estimate (MODELED, D-61)."""

    corridor_id: str = Field(..., min_length=1, description="M300, M800, or M500")
    station_name: str = Field(..., min_length=1)
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    observed_at_utc: datetime
    air_temp_c: float
    wind_speed_ms: float = Field(..., ge=0.0)
    solar_rad_wm2: float = Field(..., ge=0.0)
    precip_mm: float = Field(..., ge=0.0)
    meteo_provenance: Literal["OBSERVED"] = "OBSERVED"
    t_rail_est_sun_c: float
    t_rail_est_shade_c: float
    t_neutral_assumed_c: float = Field(default=25.0)
    ideal_thermal_stress_mpa: float = Field(
        ...,
        description="Negative (<0) = compressive summer buckling; positive (>0) = tensile winter",
    )
    stress_regime: Literal["COMPRESSIVE_SUMMER", "NEUTRAL", "TENSILE_WINTER"]
    rail_model_provenance: Literal["MODELED"] = "MODELED"
    source: str = Field(default="Open-Meteo Current Weather (CC BY 4.0) + Piloto UIC 60 railtemp")


class LiveSeismicEvent(BaseModel):
    """Recent real earthquake near Romanian rail corridors from EMSC-CSEM (OBSERVED, D-61)."""

    event_id: str = Field(..., min_length=1)
    time_utc: datetime
    magnitude_ml: float
    depth_km: float = Field(..., ge=0.0)
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    region: str = Field(..., min_length=1)
    nearest_corridor_id: str = Field(..., min_length=1)
    distance_km: float = Field(..., ge=0.0)
    provenance: Literal["OBSERVED"] = "OBSERVED"
    source: str = Field(default="EMSC-CSEM FDSN Seismic Catalog (CC BY 4.0)")


class LiveConditionsResponse(BaseModel):
    """Real-time weather, live UIC 60 rail stress, and EMSC seismic envelope (D-61).

    Gracefully returns `live_status="OFFLINE"` with empty lists in airplane mode so offline
    Demo Day never fails or blocks.
    """

    fetched_at_utc: datetime
    live_status: Literal["LIVE", "PARTIAL", "OFFLINE"]
    weather_status: Literal["LIVE", "OFFLINE"]
    seismic_status: Literal["LIVE", "OFFLINE"]
    weather_stations: list[LiveWeatherStation] = Field(default_factory=list)
    seismic_events: list[LiveSeismicEvent] = Field(default_factory=list)
    cache_ttl_sec: int = Field(default=300, ge=30)
    offline_note: str | None = Field(default=None)
    disclaimer: str = Field(
        default=(
            "Live meteorological (Open-Meteo, OBSERVED) and seismic (EMSC-CSEM, OBSERVED) feeds "
            "paired with idealized UIC 60 rail temperature & axial stress (MODELED) for inspection "
            "priority context only — never an automated speed restriction or dispatch command "
            "(EU Reg. 402/2013). Gracefully degrades to OFFLINE in airplane mode."
        )
    )


class LiveRailStressSegment(BaseModel):
    """Per-segment hourly MODELED UIC 60 rail temp & axial stress from live weather (D-67)."""

    segment_id: str = Field(..., min_length=1)
    corridor_id: str = Field(..., min_length=1)
    observed_at_utc: datetime
    air_temp_c: float
    wind_speed_ms: float = Field(..., ge=0.0)
    solar_rad_wm2: float = Field(..., ge=0.0)
    precip_mm: float = Field(..., ge=0.0)
    t_rail_est_sun_c: float
    t_rail_est_shade_c: float
    t_neutral_assumed_c: float = Field(default=25.0)
    ideal_thermal_stress_mpa: float
    stress_regime: Literal["COMPRESSIVE_SUMMER", "NEUTRAL", "TENSILE_WINTER"]
    provenance: Literal["MODELED"] = "MODELED"


class LiveCorridorRailStressResponse(BaseModel):
    """Hourly live MODELED corridor rail heat & stress map payload (D-67).

    Always labeled MODELED (never OBSERVED satellite LST). Gracefully returns
    `live_status="OFFLINE"` with empty segments in airplane mode.
    """

    fetched_at_utc: datetime
    live_status: Literal["LIVE", "OFFLINE"]
    corridor_id: str = Field(..., min_length=1)
    sampled_anchor_count: int = Field(..., ge=0)
    segments: list[LiveRailStressSegment] = Field(default_factory=list)
    cache_ttl_sec: int = Field(default=300, ge=30)
    provenance: Literal["MODELED"] = "MODELED"
    source: str = Field(
        default="Open-Meteo Current Weather (CC BY 4.0) -> Piloto UIC 60 railtemp (interpolated)"
    )
    offline_note: str | None = Field(default=None)
    disclaimer: str = Field(
        default=(
            "Hourly MODELED UIC 60 steel rail temperature & idealized axial stress driven by live "
            "Open-Meteo weather — NOT satellite LST and NOT an automated speed restriction order "
            "(AGIFER buckling reference 46 °C; EU Reg. 402/2013). Gracefully OFFLINE offline."
        )
    )


NationalTrainSourceType = Literal["TIMETABLE_INTERPOLATED", "GPS_AGGREGATED", "DEMO_REPLAY"]


class NationalTrainPosition(BaseModel):
    """Single active Romanian train position for the Ops Console live map (D-76).

    Strictly enforces Guardrail 2 (3-way provenance separation) and Guardrail 6
    (zero PII via extra="forbid"; sparse single-device GPS never broadcast to Zone 1):
    - `TIMETABLE_INTERPOLATED` -> `provenance == "MODELED"` (official OGL-ROU-1.0 CFR schedule)
    - `GPS_AGGREGATED` -> `provenance == "OBSERVED"` + `confidence_class == "HIGH_CONCORDANT"`
    - `DEMO_REPLAY` -> `provenance == "HYPOTHETICAL"` + `confidence_class == "DEMO_REPLAY"`
    """

    model_config = ConfigDict(extra="forbid")

    train_number: str = Field(..., min_length=1, description="e.g., IRN 473, IR 1581, IC 531")
    train_category: str = Field(..., min_length=1, description="CFR rank (IRN, IR, IC, R, RE)")
    operator: str = Field(default="CFR Călători", min_length=1)
    service_date: date = Field(..., description="Origin circulation date (separate from EO date)")
    origin: str = Field(..., min_length=1)
    destination: str = Field(..., min_length=1)
    lat: float = Field(..., ge=43.3, le=48.5)
    lon: float = Field(..., ge=20.0, le=30.2)
    bearing_deg: float = Field(default=0.0, ge=0.0, lt=360.0)
    prev_station: str = Field(..., min_length=1)
    next_station: str = Field(..., min_length=1)
    prev_departure_local: str | None = Field(default=None, description="HH:MM local Romania time")
    next_arrival_local: str | None = Field(default=None, description="HH:MM local Romania time")
    leg_progress_pct: float = Field(..., ge=0.0, le=100.0)
    corridor_id: str | None = Field(
        default=None, description="Deep corridor ID (M300, M800, M500) if currently on one"
    )
    segment_id: str | None = Field(
        default=None, description="Exact ~1 km deep corridor segment_id when linked or bridged"
    )
    progress_m: float | None = Field(default=None, ge=0.0)
    is_anchor_train: bool = Field(default=False)
    position_source: NationalTrainSourceType
    provenance: ProvenanceTag
    confidence_class: Literal["SCHEDULE_ONLY", "HIGH_CONCORDANT", "DEMO_REPLAY"] = "SCHEDULE_ONLY"
    observation_age_sec: int | None = Field(default=None, ge=0, le=120)
    ttl_remaining_sec: int | None = Field(default=None, ge=0, le=120)

    @model_validator(mode="after")
    def _enforce_provenance_and_ttl_invariants(self) -> NationalTrainPosition:
        if self.position_source == "TIMETABLE_INTERPOLATED":
            if self.provenance != "MODELED":
                raise ValueError("TIMETABLE_INTERPOLATED trains must have provenance='MODELED'.")
            if self.confidence_class != "SCHEDULE_ONLY":
                raise ValueError(
                    "TIMETABLE_INTERPOLATED trains must have confidence_class='SCHEDULE_ONLY'."
                )
            if self.observation_age_sec is not None or self.ttl_remaining_sec is not None:
                raise ValueError(
                    "TIMETABLE_INTERPOLATED trains must not carry live GPS age/TTL counters."
                )
        elif self.position_source == "GPS_AGGREGATED":
            if self.provenance != "OBSERVED":
                raise ValueError("GPS_AGGREGATED trains must have provenance='OBSERVED'.")
            if self.confidence_class != "HIGH_CONCORDANT":
                raise ValueError(
                    "Guardrail 6: only HIGH_CONCORDANT (>=3 devices) GPS may appear in Zone 1."
                )
            if self.observation_age_sec is None or self.ttl_remaining_sec is None:
                raise ValueError("GPS_AGGREGATED trains must report observation_age_sec & TTL.")
        elif self.position_source == "DEMO_REPLAY":
            if self.provenance != "HYPOTHETICAL":
                raise ValueError("DEMO_REPLAY trains must have provenance='HYPOTHETICAL'.")
            if self.confidence_class != "DEMO_REPLAY":
                raise ValueError("DEMO_REPLAY trains must have confidence_class='DEMO_REPLAY'.")
            if self.observation_age_sec is None or self.ttl_remaining_sec is None:
                raise ValueError("DEMO_REPLAY trains must report observation_age_sec & TTL.")
        return self


class NationalTrainsResponse(BaseModel):
    """Envelope returned by `GET /api/internal/national-trains` (D-76)."""

    model_config = ConfigDict(extra="forbid")

    generated_at_utc: datetime
    service_date: date
    at_local: str = Field(..., pattern=r"^\d{2}:\d{2}$", description="Evaluated Romania time HH:MM")
    fleet_scope: Literal["FULL_ROMANIA_CFR_XML", "ANCHOR_CORRIDORS_ONLY"]
    total_catalog_trains: int = Field(..., ge=0)
    active_train_count: int = Field(..., ge=0)
    live_bridge_count: int = Field(..., ge=0)
    corridor_filter: str = Field(default="ALL")
    trains: list[NationalTrainPosition] = Field(default_factory=list)
    source: str = Field(
        default=(
            'data.gov.ro SNTFC "CFR Calatori" 2025-2026 XML (OGL-ROU-1.0) + '
            "OSM Romania Stations (ODbL 1.0) + Zone 2 One-Way Anonymized Bridge"
        )
    )
    disclaimer: str = Field(
        default=(
            "Timetable positions are MODELED from official OGL-ROU-1.0 CFR schedules (zero "
            "Infofer CAPTCHA scraping). Live GPS pins (OBSERVED) and Demo Replay pins "
            "(HYPOTHETICAL) arrive strictly via the anonymized Zone 2->1 bridge and auto-expire "
            "from RAM after 120 s (GDPR privacy-by-design)."
        )
    )


class PublicTrainSearchItem(BaseModel):
    """Single Romanian train search result for the Zone 2 Passenger PWA (D-81)."""

    model_config = ConfigDict(extra="forbid")

    train_number: str = Field(..., min_length=1, description="e.g., IRN 473, IC 531, IR 1691")
    train_category: str = Field(..., min_length=1, description="CFR rank (IC, IRN, IR, R, RE)")
    operator: str = Field(default="CFR Călători", min_length=1)
    origin: str = Field(..., min_length=1)
    destination: str = Field(..., min_length=1)
    departure_local: str | None = Field(default=None, description="Origin departure HH:MM")
    arrival_local: str | None = Field(default=None, description="Destination arrival HH:MM")
    stop_count: int = Field(..., ge=2)
    corridor_id: str | None = Field(
        default=None, description="Deep corridor ID (M300/M800/M500) if linked, else None"
    )
    is_anchor_train: bool = Field(default=False)
    supports_gps_crowdsourcing: bool = Field(
        default=False,
        description="True on deep corridors (M300/M800/M500) with 100 m segments",
    )
    supports_demo_replay: bool = Field(
        default=False, description="True for IRN 473 (canonical Brazi-Buftea replay)"
    )
    source_license: str = Field(default="OGL-ROU-1.0")
    provenance: Literal["OBSERVED"] = "OBSERVED"


class PublicTrainSearchResponse(BaseModel):
    """Envelope returned by `GET /api/public/trains/search` (Zone 2, D-81)."""

    model_config = ConfigDict(extra="forbid")

    query: str = Field(default="")
    category: str = Field(default="ALL")
    total_catalog_trains: int = Field(..., ge=0)
    matched_count: int = Field(..., ge=0)
    items: list[PublicTrainSearchItem] = Field(default_factory=list)
    source: str = Field(
        default='data.gov.ro SNTFC "CFR Calatori" 2025-2026 XML (OGL-ROU-1.0)'
    )
    provenance: Literal["OBSERVED"] = "OBSERVED"


class PublicLiveRadarTrain(BaseModel):
    """Single live train pin on the Zone 2 All-Romania Passenger Live Radar (D-86).

    Strictly public & anonymous (extra="forbid", zero PII, zero Zone 1 EO fields).
    Distinguishes continuous curved-track timetable interpolation (`MODELED`) from
    voluntary >=3-rider passenger GPS (`OBSERVED`, <=120s GDPR TTL) and synthetic
    Demo Replay (`HYPOTHETICAL`).
    """

    model_config = ConfigDict(extra="forbid")

    train_number: str = Field(..., min_length=1, description="e.g., IRN 473, IC 531, IR 1581")
    train_category: str = Field(..., min_length=1, description="CFR rank (IC, IRN, IR, R, RE)")
    operator: str = Field(default="CFR Călători", min_length=1)
    service_date: date = Field(..., description="Origin circulation date of this train run")
    origin: str = Field(..., min_length=1)
    destination: str = Field(..., min_length=1)
    lat: float = Field(..., ge=43.0, le=49.0)
    lon: float = Field(..., ge=20.0, le=30.5)
    bearing_deg: float = Field(..., ge=0.0, le=360.0)
    prev_station: str = Field(..., min_length=1)
    next_station: str = Field(..., min_length=1)
    leg_progress_pct: float = Field(..., ge=0.0, le=100.0)
    corridor_id: str | None = Field(default=None)
    segment_id: str | None = Field(default=None)
    is_anchor_train: bool = Field(default=False)
    supports_gps_crowdsourcing: bool = Field(default=False)
    position_source: Literal["TIMETABLE_INTERPOLATED", "GPS_AGGREGATED", "DEMO_REPLAY"]
    provenance: Literal["OBSERVED", "MODELED", "HYPOTHETICAL"]
    confidence_class: Literal["SCHEDULE_ONLY", "HIGH_CONCORDANT", "DEMO_REPLAY"]
    observation_age_sec: int | None = Field(default=None, ge=0, le=120)
    ttl_remaining_sec: int | None = Field(default=None, ge=0, le=120)

    @model_validator(mode="after")
    def _validate_public_radar_provenance_and_ttl(self) -> PublicLiveRadarTrain:
        if self.position_source == "TIMETABLE_INTERPOLATED":
            if self.provenance != "MODELED":
                raise ValueError(
                    "TIMETABLE_INTERPOLATED radar pins must have provenance='MODELED'."
                )
            if self.confidence_class != "SCHEDULE_ONLY":
                raise ValueError(
                    "TIMETABLE_INTERPOLATED radar pins must have confidence_class='SCHEDULE_ONLY'."
                )
            if self.observation_age_sec is not None or self.ttl_remaining_sec is not None:
                raise ValueError("TIMETABLE_INTERPOLATED pins must not carry GPS age/TTL.")
        elif self.position_source == "GPS_AGGREGATED":
            if self.provenance != "OBSERVED":
                raise ValueError("GPS_AGGREGATED radar pins must have provenance='OBSERVED'.")
            if self.confidence_class != "HIGH_CONCORDANT":
                raise ValueError(
                    "Guardrail 6: only HIGH_CONCORDANT (>=3 riders) GPS may appear on public radar."
                )
            if self.observation_age_sec is None or self.ttl_remaining_sec is None:
                raise ValueError("GPS_AGGREGATED radar pins must report age & <=120s GDPR TTL.")
        elif self.position_source == "DEMO_REPLAY":
            if self.provenance != "HYPOTHETICAL":
                raise ValueError("DEMO_REPLAY radar pins must have provenance='HYPOTHETICAL'.")
            if self.confidence_class != "DEMO_REPLAY":
                raise ValueError("DEMO_REPLAY radar pins must have confidence_class='DEMO_REPLAY'.")
            if self.observation_age_sec is None or self.ttl_remaining_sec is None:
                raise ValueError("DEMO_REPLAY radar pins must report age & <=120s TTL.")
        return self


class PublicLiveRadarResponse(BaseModel):
    """Envelope returned by `GET /api/public/live-radar` (Zone 2, D-86)."""

    model_config = ConfigDict(extra="forbid")

    generated_at_utc: datetime
    service_date: date
    at_local: str = Field(..., pattern=r"^\d{2}:\d{2}$", description="Evaluated Romania time HH:MM")
    category_filter: Literal["EXPRESS", "ALL"] = "EXPRESS"
    total_catalog_trains: int = Field(..., ge=0)
    active_train_count: int = Field(..., ge=0)
    live_gps_count: int = Field(..., ge=0)
    trains: list[PublicLiveRadarTrain] = Field(default_factory=list)
    source: str = Field(
        default=(
            'data.gov.ro SNTFC "CFR Calatori" 2025-2026 XML (OGL-ROU-1.0) + '
            "OSM Romania Rail Network (ODbL 1.0) + Zone 2 RAM-Only GPS Aggregator"
        )
    )
    disclaimer: str = Field(
        default=(
            "Continuous rail-following positions default to official OGL-ROU-1.0 timetable "
            "interpolation (MODELED, zero Infofer CAPTCHA scraping) and upgrade automatically "
            "to Live Passenger GPS (OBSERVED) when >=3 consenting riders share in RAM (auto-erased "
            "after 120 s, zero PII stored)."
        )
    )
