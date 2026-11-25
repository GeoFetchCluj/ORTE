import {
  AGIFER_BUCKLING_REFERENCE_C,
  CFR_HEAT_MEASURE_C,
  T_NEUTRAL_MAX_C,
  T_NEUTRAL_MIN_C,
  idealAxialStressMpa,
} from "../lib/physics";
import { addDays, formatMeters, formatUtc, stopDayOffset } from "../lib/schedule";
import {
  INSUFFICIENT_LABEL,
  SENSOR_LABEL,
  formatThermalResolution,
  segmentColor,
  thermalStatus,
  type SceneSummary,
} from "../lib/thermal";
import type {
  RailSegment,
  SegmentThermalObservation,
  TrainSchedule,
  TrainScheduleStop,
} from "../types/contracts";
import { Callout, Info, Kv, Prov, Section, Skeleton, Stat, fmt, signed } from "./ui";

interface InspectTabProps {
  loading: boolean;
  segment: RailSegment | null;
  obs: SegmentThermalObservation | undefined;
  scene: SceneSummary | null;
  schedule: TrainSchedule | null;
  linkedStops: TrainScheduleStop[];
  sharedNeighborIds: string[];
  tNeutral: number;
  onTNeutral: (v: number) => void;
  onSelectSegment: (id: string | null) => void;
  overview: { sceneValid: number; sceneTotal: number; anchorValid: number; anchorGray: number; anchorTotal: number };
}

/** Linear 0–60 °C scale for the rail-temperature comparison bar. */
const AXIS_MAX = 60;
const pct = (t: number) => `${Math.max(0, Math.min(100, (t / AXIS_MAX) * 100))}%`;

export function InspectTab(p: InspectTabProps) {
  if (p.loading) return <Skeleton lines={6} />;
  if (!p.segment) return <Overview {...p} />;

  const { segment, obs, schedule } = p;
  const status = thermalStatus(obs);
  const linked = p.linkedStops[0];
  const trainDate = schedule?.trip_key.service_date ?? null;

  return (
    <div className="tab-body">
      {/* Hero ------------------------------------------------------------------- */}
      <header className="hero">
        <div>
          <div className="hero-id num">{segment.segment_id}</div>
          <div className="hero-route">
            {segment.from_station} → {segment.to_station}
          </div>
        </div>
        <div className="hero-aside">
          <span className={`status-chip status-${status.toLowerCase()}`}>
            {status === "VALID" ? "LST available" : status === "INSUFFICIENT" ? INSUFFICIENT_LABEL : "No observation"}
          </span>
          <button type="button" className="icon-btn" onClick={() => p.onSelectSegment(null)} aria-label="Clear selection (Esc)" title="Clear selection (Esc)">
            ×
          </button>
        </div>
      </header>

      {/* Dates & distances: always side by side, never merged -------------------------- */}
      <div className="ctx-grid">
        <div className="ctx">
          <span className="ctx-k">Train circulation date</span>
          <span className="ctx-v num">{trainDate ?? "—"}</span>
          <span className="ctx-s">
            {linked && trainDate && linked.arrival_local
              ? `IRN 473 at ${linked.station_name}: ${addDays(trainDate, stopDayOffset(linked))} ${linked.arrival_local}`
              : "IRN 473 origin date"}
          </span>
        </div>
        <div className="ctx">
          <span className="ctx-k">Archived scene date</span>
          <span className="ctx-v num">{p.scene ? formatUtc(p.scene.acq_time_utc).replace(" UTC", "") : "—"}</span>
          <span className="ctx-s">UTC · Landsat 9 {p.scene?.pass_type ?? ""}</span>
        </div>
        <div className="ctx">
          <span className="ctx-k">OSM geometric distance</span>
          <span className="ctx-v num">
            {formatMeters(segment.geom_dist_start_m)}–{formatMeters(segment.geom_dist_end_m).replace(" m", "")}
          </span>
          <span className="ctx-s">{segment.crs} chainage</span>
        </div>
        <div className="ctx">
          <span className="ctx-k">CFR km</span>
          <span className="ctx-v num">
            {segment.official_cfr_km ??
              (linked?.official_cfr_km != null ? `Σ ${linked.official_cfr_km.toFixed(3)}` : "—")}
          </span>
          <span className="ctx-s">
            {segment.official_cfr_km
              ? "Official segment kilometrage"
              : linked?.official_cfr_km != null
                ? `Timetable km at ${linked.station_name} (cumulative from origin)`
                : "Not assigned for this segment"}
          </span>
        </div>
      </div>

      {/* KPI tiles: OBSERVED vs MODELED ------------------------------------------------ */}
      {!obs ? (
        <Callout tone="gray">No observation for this segment in the selected scene.</Callout>
      ) : (
        <>
          <div className="stat-grid">
            {status === "VALID" ? (
              <Stat
                label="Corridor LST"
                prov="OBSERVED"
                value={fmt(obs.lst_median_c as number)}
                unit="°C"
                sub={
                  <>
                    <span className="swatch" style={{ background: segmentColor(obs) }} />
                    anomaly <span className="num">{signed(obs.lst_anomaly_c ?? 0)} °C</span>
                  </>
                }
              />
            ) : (
              <Stat
                label="Corridor LST"
                prov="OBSERVED"
                tone="gray"
                value={INSUFFICIENT_LABEL}
                sub={<>valid coverage below 50 %, so no LST shown or interpolated</>}
              />
            )}
            <Stat
              label="Rail model · sun"
              prov="MODELED"
              value={fmt(obs.t_rail_est_sun_c)}
              unit="°C"
              sub={
                <>
                  shade <span className="num">{fmt(obs.t_rail_est_shade_c)} °C</span>
                </>
              }
            />
          </div>

          <Callout
            info={
              <>
                Satellite LST is the mixed radiometric surface temperature of the corridor (ballast, sleepers,
                vegetation, urban fabric). Two 7 cm rail heads over 100 m fill about 0.14 % of a 100 m native
                pixel, so this is <b>not</b> steel rail temperature. Landsat 9 thermal is{" "}
                {formatThermalResolution(obs.source_sensor, obs.native_resolution_m)}.
              </>
            }
          >
            Corridor surface temperature, not rail temperature.
          </Callout>

          <Section title="Observation" prov="OBSERVED">
            <Kv
              rows={[
                ["Sensor", SENSOR_LABEL[obs.source_sensor]],
                ["Thermal resolution", formatThermalResolution(obs.source_sensor, obs.native_resolution_m)],
                ["Valid coverage", <span className="num">{fmt(obs.valid_coverage_pct)} %</span>],
                ["Native pixels", <span className="num">{obs.native_pixel_count}</span>],
                ["Pass", obs.pass_type],
                ["Scene ID", <code className="wrap">{obs.scene_id}</code>],
              ]}
            />
          </Section>

          {/* Shared native pixel ---------------------------------------------------------- */}
          <Section title="Shared native pixel" aside={<code className="muted">{obs.shared_pixel_group}</code>}>
            {p.sharedNeighborIds.length ? (
              <>
                <Callout
                  tone="shared"
                  info="Adjacent segments inside the same 100 m native thermal pixel group draw on the same radiometric signal. Treat them as one finding, not several."
                >
                  Shares its pixel with {p.sharedNeighborIds.length} segment{p.sharedNeighborIds.length > 1 ? "s" : ""}. Not independent findings.
                </Callout>
                <div className="chips">
                  {p.sharedNeighborIds.map((id) => (
                    <button key={id} type="button" className="chip chip-shared num" onClick={() => p.onSelectSegment(id)}>
                      {id.replace("M300_SEG_", "#")}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <p className="muted small">No other segment shares this pixel group in this scene.</p>
            )}
          </Section>

          <RailModel obs={obs} tNeutral={p.tNeutral} onTNeutral={p.onTNeutral} />
        </>
      )}
    </div>
  );
}

function RailModel({
  obs,
  tNeutral,
  onTNeutral,
}: {
  obs: SegmentThermalObservation;
  tNeutral: number;
  onTNeutral: (v: number) => void;
}) {
  const stressSun = idealAxialStressMpa(obs.t_rail_est_sun_c, tNeutral);
  const stressShade = idealAxialStressMpa(obs.t_rail_est_shade_c, tNeutral);
  const stressAgifer = idealAxialStressMpa(AGIFER_BUCKLING_REFERENCE_C, tNeutral);
  const committedDiffers = Math.abs(idealAxialStressMpa(obs.t_rail_est_sun_c, obs.t_neutral_assumed_c) - obs.ideal_thermal_stress_mpa) > 0.5;

  return (
    <Section title="Rail temperature model · UIC 60 railtemp" prov="MODELED">
      <div className="tbar" role="img" aria-label={`Modeled rail temperature: shade ${fmt(obs.t_rail_est_shade_c)} °C, full sun ${fmt(obs.t_rail_est_sun_c)} °C`}>
        <div className="tbar-track">
          <span className="tbar-range" style={{ left: pct(obs.t_rail_est_shade_c), width: `calc(${pct(obs.t_rail_est_sun_c)} - ${pct(obs.t_rail_est_shade_c)})` }} />
          <span className="tbar-dot tbar-shade" style={{ left: pct(obs.t_rail_est_shade_c) }} />
          <span className="tbar-dot tbar-sun" style={{ left: pct(obs.t_rail_est_sun_c) }} />
          <span className="tbar-ref" style={{ left: pct(AGIFER_BUCKLING_REFERENCE_C) }} />
          <span className="tbar-ref tbar-ref-cfr" style={{ left: pct(CFR_HEAT_MEASURE_C) }} />
          <span className="tbar-ref tbar-ref-tn" style={{ left: pct(tNeutral) }} />
        </div>
        <div className="tbar-labels num">
          <span style={{ left: pct(obs.t_rail_est_shade_c) }} className="lbl-below">shade {fmt(obs.t_rail_est_shade_c)}°</span>
          <span style={{ left: pct(obs.t_rail_est_sun_c) }} className="lbl-above">sun {fmt(obs.t_rail_est_sun_c)}°</span>
          <span style={{ left: pct(tNeutral) }} className="lbl-below lbl-tn">Tₙ</span>
        </div>
        <div className="tbar-axis num">
          <span>0 °C</span>
          <span>30</span>
          <span>60 °C</span>
        </div>
        <div className="tbar-key">
          <span><i className="k-agifer" />AGIFER buckling case {AGIFER_BUCKLING_REFERENCE_C} °C</span>
          <span><i className="k-cfr" />CFR heat measure {CFR_HEAT_MEASURE_C} °C</span>
          <span><i className="k-tn" /><span>T<sub>n</sub> (slider)</span></span>
        </div>
      </div>

      <label className="slider">
        <span className="slider-head">
          <span>
            <span>
              Neutral temperature T<sub>n</sub>
            </span>
            <Info label="About the neutral temperature">
              Stress-free temperature of continuous welded rail. Idealized fully-restrained axial stress σ = −2.415
              MPa/°C × (T<sub>rail</sub> − T<sub>n</sub>), E 210 GPa × α 1.15·10⁻⁵ /°C (P2 railtemp, D-35). A lower T<sub>n</sub>{" "}
              (e.g. after track works) means more compression at the same rail temperature.
            </Info>
          </span>
          <b className="num">{fmt(tNeutral, 0)} °C</b>
        </span>
        <input
          type="range"
          min={T_NEUTRAL_MIN_C}
          max={T_NEUTRAL_MAX_C}
          step={1}
          value={tNeutral}
          onChange={(e) => onTNeutral(Number(e.target.value))}
          aria-valuetext={`${tNeutral} °C`}
        />
        <span className="slider-scale num">
          <span>{T_NEUTRAL_MIN_C}</span>
          <span>{T_NEUTRAL_MAX_C} °C</span>
        </span>
      </label>

      <div className="stat-grid">
        <Stat
          label="Stress · full sun"
          prov="MODELED"
          value={signed(stressSun)}
          unit="MPa"
          sub={stressSun < 0 ? "compression" : stressSun > 0 ? "tension" : "stress-free"}
        />
        <Stat
          label="At AGIFER 46 °C"
          value={signed(stressAgifer)}
          unit="MPa"
          sub={<>shade case {signed(stressShade)} MPa</>}
        />
      </div>
      <p className="muted small">
        Committed railtemp output at T<sub>n</sub> {fmt(obs.t_neutral_assumed_c, 0)} °C:{" "}
        <span className="num">{signed(obs.ideal_thermal_stress_mpa)} MPa</span>
        {committedDiffers && " (the fixture predates P2's −2.415 MPa/°C model)"}.
      </p>

      <details className="disclose">
        <summary>Meteorological inputs</summary>
        <Kv
          rows={[
            ["Air temperature", <span className="num">{fmt(obs.air_temp_c)} °C</span>],
            ["Solar radiation", <span className="num">{fmt(obs.solar_rad_wm2, 0)} W/m²</span>],
            ["Wind speed", <span className="num">{fmt(obs.wind_speed_ms)} m/s</span>],
            ["Source", obs.meteo_source],
            ["Issued", <span className="num">{formatUtc(obs.meteo_issue_time_utc)}</span>],
          ]}
        />
      </details>
    </Section>
  );
}

function Overview(p: InspectTabProps) {
  const o = p.overview;
  return (
    <div className="tab-body">
      <header className="hero">
        <div>
          <div className="hero-id">Corridor M300</div>
          <div className="hero-route">Brașov → București Nord · {o.sceneTotal} segments</div>
        </div>
        <Prov tag="OBSERVED" />
      </header>
      <div className="stat-grid">
        <Stat label="Valid in this scene" value={`${o.sceneValid}/${o.sceneTotal}`} sub="segments with ≥ 50 % coverage" />
        <Stat
          label="Brazi–Buftea"
          value={`${o.anchorValid}/${o.anchorTotal}`}
          sub={`${o.anchorGray} GRAY · ${INSUFFICIENT_LABEL}`}
          tone={o.anchorGray ? "gray" : undefined}
        />
      </div>
      <div className="ctx-grid">
        <div className="ctx">
          <span className="ctx-k">Archived scene date</span>
          <span className="ctx-v num">{p.scene ? formatUtc(p.scene.acq_time_utc).replace(" UTC", "") : "—"}</span>
          <span className="ctx-s">UTC · Landsat 9 {p.scene?.pass_type ?? ""}</span>
        </div>
        <div className="ctx">
          <span className="ctx-k">Train circulation date</span>
          <span className="ctx-v num">{p.schedule?.trip_key.service_date ?? "—"}</span>
          <span className="ctx-s">IRN 473 origin date</span>
        </div>
      </div>
      <div className="empty-hint">
        <p>
          <b>Click a segment</b> on the map, or press <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> for a guided story, <kbd>4</kbd> for the Jury Scoreboard.
        </p>
        <p className="muted small">Inspection priority screening. Nothing here is an operational order.</p>
      </div>
    </div>
  );
}
