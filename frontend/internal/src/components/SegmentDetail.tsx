import type { ReactNode } from "react";
import { formatMeters, formatUtc } from "../lib/schedule";
import {
  INSUFFICIENT_LABEL,
  SENSOR_LABEL,
  formatThermalResolution,
  segmentColor,
  thermalStatus,
} from "../lib/thermal";
import type { RailSegment, SegmentThermalObservation, TrainScheduleStop } from "../types/contracts";
import { ProvenanceBadge } from "./Badges";

interface SegmentDetailProps {
  segment: RailSegment;
  obs: SegmentThermalObservation | undefined;
  sharedNeighborIds: string[];
  linkedStops: TrainScheduleStop[];
  onSelectSegment: (id: string) => void;
}

function Row({ k, v, hint }: { k: string; v: ReactNode; hint?: string }) {
  return (
    <div className="kv">
      <dt title={hint}>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}

const fmt = (n: number, digits = 1) => n.toFixed(digits);

export function SegmentDetail({
  segment,
  obs,
  sharedNeighborIds,
  linkedStops,
  onSelectSegment,
}: SegmentDetailProps) {
  const status = thermalStatus(obs);

  return (
    <section className="card" aria-labelledby="seg-title">
      <header className="card-head">
        <div>
          <h2 id="seg-title">{segment.segment_id}</h2>
          <p className="muted">
            {segment.from_station} → {segment.to_station} · {segment.corridor_id}
          </p>
        </div>
        <ProvenanceBadge tag="OBSERVED" />
      </header>

      {/* Distances — OSM geometry and official CFR km are never merged */}
      <h3 className="sub">Distance references</h3>
      <dl className="kvs">
        <Row
          k="OSM geometric distance"
          hint="Chainage measured along the OpenStreetMap centreline in EPSG:3844 — not official CFR km."
          v={`${formatMeters(segment.geom_dist_start_m)} – ${formatMeters(segment.geom_dist_end_m)} (${segment.crs})`}
        />
        <Row
          k="Official CFR km (segment)"
          hint="Official CFR kilometrage, kept separate from OSM geometric distance."
          v={segment.official_cfr_km ?? <span className="muted">Not assigned for this segment</span>}
        />
        {linkedStops.map((s) => (
          <Row
            key={s.station_name}
            k={`CFR timetable km at ${s.station_name}`}
            hint="Official CFR Călători XML (OGL-ROU-1.0) cumulative route distance from the train's origin, not M300 line kilometrage or OSM chainage."
            v={
              s.official_cfr_km !== null
                ? `km ${s.official_cfr_km.toFixed(3)} (cumulative from train origin)`
                : "—"
            }
          />
        ))}
      </dl>

      {/* OBSERVED satellite LST */}
      <div className="block block-observed">
        <div className="block-head">
          <h3>Satellite land surface temperature</h3>
          <ProvenanceBadge tag="OBSERVED" />
        </div>
        {!obs ? (
          <p className="muted">No observation for this segment in the selected scene.</p>
        ) : (
          <>
            <div className="lst-hero">
              <span
                className={`lst-swatch ${status === "INSUFFICIENT" ? "lst-swatch-gray" : ""}`}
                style={{ background: segmentColor(obs) }}
                aria-hidden="true"
              />
              {status === "VALID" ? (
                <span className="lst-value">
                  {fmt(obs.lst_median_c as number)} °C
                  <small>
                    corridor LST median
                    {obs.lst_anomaly_c !== null && (
                      <> · anomaly {obs.lst_anomaly_c >= 0 ? "+" : ""}{fmt(obs.lst_anomaly_c)} °C</>
                    )}
                  </small>
                </span>
              ) : (
                <span className="lst-value lst-gray">
                  {INSUFFICIENT_LABEL}
                  <small>valid coverage below 50 % — no LST shown or interpolated</small>
                </span>
              )}
            </div>
            <dl className="kvs">
              <Row k="Valid coverage" v={`${fmt(obs.valid_coverage_pct)} %`} />
              <Row k="Native pixels" v={obs.native_pixel_count} />
              <Row k="Sensor" v={SENSOR_LABEL[obs.source_sensor]} />
              <Row
                k="Thermal resolution"
                v={formatThermalResolution(obs.source_sensor, obs.native_resolution_m)}
              />
              <Row k="Pass" v={obs.pass_type} />
              <Row k="Satellite scene date" v={formatUtc(obs.acq_time_utc)} />
              <Row k="Scene ID" v={<code className="wrap">{obs.scene_id}</code>} />
            </dl>
            <p className="note">
              Mixed corridor surface temperature (ballast, sleepers, vegetation, urban fabric),
              not steel rail temperature: two 7 cm rail heads fill ~0.14 % of a 100 m native pixel.
            </p>
          </>
        )}
      </div>

      {/* Shared native pixel disclosure */}
      {obs && (
        <div className={`block ${sharedNeighborIds.length ? "block-shared" : ""}`}>
          <div className="block-head">
            <h3>Shared native pixel</h3>
            <code>{obs.shared_pixel_group}</code>
          </div>
          {sharedNeighborIds.length ? (
            <>
              <p className="warn">
                ⚠ This segment shares its 100 m native thermal pixel group with{" "}
                {sharedNeighborIds.length} other segment{sharedNeighborIds.length > 1 ? "s" : ""} in
                this scene. Their LST values are not independent; do not treat them as separate
                findings.
              </p>
              <div className="chips">
                {sharedNeighborIds.map((id) => (
                  <button key={id} type="button" className="chip" onClick={() => onSelectSegment(id)}>
                    {id}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="muted">No other segment shares this pixel group in the selected scene.</p>
          )}
        </div>
      )}

      {/* MODELED rail physics */}
      {obs && (
        <div className="block block-modeled">
          <div className="block-head">
            <h3>Rail temperature model (Piloto et al. railtemp)</h3>
            <ProvenanceBadge tag="MODELED" />
          </div>
          <dl className="kvs">
            <Row k="Est. rail temp — full sun" v={`${fmt(obs.t_rail_est_sun_c)} °C`} />
            <Row k="Est. rail temp — shade" v={`${fmt(obs.t_rail_est_shade_c)} °C`} />
            <Row k="Assumed neutral temp Tₙ" v={`${fmt(obs.t_neutral_assumed_c)} °C`} />
            <Row
              k="Idealized axial stress"
              hint="Idealized fully-restrained CWR axial thermal stress; negative = compression."
              v={`${fmt(obs.ideal_thermal_stress_mpa)} MPa`}
            />
            <Row k="Air temp / solar / wind" v={`${fmt(obs.air_temp_c)} °C · ${fmt(obs.solar_rad_wm2, 0)} W/m² · ${fmt(obs.wind_speed_ms)} m/s`} />
            <Row k="Meteo source" v={obs.meteo_source} />
            <Row k="Meteo issue time" v={formatUtc(obs.meteo_issue_time_utc)} />
          </dl>
          <p className="note">
            Modeled estimate from meteorological inputs. It's computed independently of the satellite LST above and isn't merged with it.
          </p>
        </div>
      )}
    </section>
  );
}
