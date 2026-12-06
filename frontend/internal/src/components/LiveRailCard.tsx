import { stressRegimeLabel, stressRegimeTone } from "../lib/live";
import { LIVE_RAIL_NOTE, liveRailColor, type LiveRailSummary } from "../lib/liveRail";
import { formatUtc } from "../lib/schedule";
import type { LiveRailStressSegment } from "../types/contracts";
import { Callout, Info, Prov, fmt, signed } from "./ui";

/** Today · Rail (D-67): one segment's hourly MODELED UIC 60 rail steel temperature & stress. */
export function LiveRailCard({ row, anchors }: { row: LiveRailStressSegment | null; anchors: number }) {
  if (!row) {
    return <Callout tone="gray">No modeled rail value for this segment in today's live run. The archived satellite reading is below.</Callout>;
  }
  const tone = stressRegimeTone(row.stress_regime);
  return (
    <section className="card card-mod live-rail-card" aria-label="Today's modeled rail steel temperature">
      <header className="card-head">
        <h3>Today · rail steel</h3>
        <span className="live-head-right">
          <Prov tag="MODELED" />
          <Info label="About today's modeled rail steel">{LIVE_RAIL_NOTE}</Info>
        </span>
      </header>
      <div className="lr-lead">
        <span className="swatch swatch-lg" style={{ background: liveRailColor(row.t_rail_est_sun_c) }} aria-hidden="true" />
        <span className="big num">{fmt(row.t_rail_est_sun_c, 1)}</span>
        <span className="big-unit">°C</span>
        <span className={`regime regime-${tone}`}>
          <span className="num">{signed(row.ideal_thermal_stress_mpa, 1)} MPa</span> · {stressRegimeLabel(row.stress_regime)}
        </span>
      </div>
      <p className="lead-label">
        UIC 60 rail in full sun · shade <span className="num">{fmt(row.t_rail_est_shade_c, 1)} °C</span> · neutral{" "}
        <span className="num">{fmt(row.t_neutral_assumed_c, 0)} °C</span> assumed
      </p>
      <dl className="lr-inputs">
        <div>
          <dt>Air</dt>
          <dd className="num">{fmt(row.air_temp_c, 1)} °C</dd>
        </div>
        <div>
          <dt>Wind</dt>
          <dd className="num">{fmt(row.wind_speed_ms, 1)} m/s</dd>
        </div>
        <div>
          <dt>Sun</dt>
          <dd className="num">{fmt(row.solar_rad_wm2, 0)} W/m²</dd>
        </div>
        <div>
          <dt>Rain</dt>
          <dd className="num">{fmt(row.precip_mm, 1)} mm</dd>
        </div>
      </dl>
      <p className="muted small">
        Live Open-Meteo weather at <span className="num">{formatUtc(row.observed_at_utc)}</span>
        {anchors ? (
          <>
            , interpolated from <span className="num">{anchors}</span> sample points
          </>
        ) : null}
        . Modeled, not satellite LST.
      </p>
    </section>
  );
}

/** Corridor roll-up for the overview while Today · Rail colours the map. */
export function LiveRailSummaryLine({ s, fetchedAt }: { s: LiveRailSummary; fetchedAt: string }) {
  if (!s.n) return null;
  return (
    <section className="card card-mod live-rail-card" aria-label="Today's modeled rail steel on this corridor">
      <header className="card-head">
        <h3>Today · rail steel on the map</h3>
        <span className="live-head-right">
          <Prov tag="MODELED" />
          <Info label="About today's modeled rail steel">{LIVE_RAIL_NOTE}</Info>
        </span>
      </header>
      <p className="lr-range num">
        {fmt(s.min!, 1)} – {fmt(s.max!, 1)} °C <small>across {s.n} segments</small>
      </p>
      <p className="muted small">
        <span className="num">{s.tensile}</span> winter tensile · <span className="num">{s.neutral}</span> near neutral ·{" "}
        <span className="num">{s.compressive}</span> summer compressive · model run {formatUtc(fetchedAt)}
      </p>
    </section>
  );
}
