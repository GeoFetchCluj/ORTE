import {
  LIVE_GUARDRAIL_NOTE,
  stressRegimeLabel,
  stressRegimeTone,
  type LiveLoad,
} from "../lib/live";
import { formatUtc } from "../lib/schedule";
import { Info, Prov, Skeleton, fmt, signed } from "./ui";

interface LiveConditionsCardProps {
  load: LiveLoad;
  corridorFilter?: string | null;
  onRefresh?: () => void;
}

/**
 * D-61 "Live Right Now" panel: real-time Open-Meteo corridor weather (OBSERVED) +
 * live UIC 60 rail stress (MODELED) + recent EMSC Romania earthquakes (OBSERVED).
 * Gracefully shows a calm offline pill in airplane mode (never a red error banner).
 */
export function LiveConditionsCard({ load, corridorFilter, onRefresh }: LiveConditionsCardProps) {
  if (load.state === "loading") {
    return (
      <section className="card live-card" aria-label="Live conditions right now">
        <header className="card-head">
          <h3>Live right now</h3>
          <span className="live-badge is-loading">Connecting…</span>
        </header>
        <Skeleton lines={3} />
      </section>
    );
  }

  if (load.state === "offline" || load.data.live_status === "OFFLINE") {
    const note =
      load.state === "offline"
        ? `Offline mode — live weather & seismic feeds paused (${load.reason}). Archived satellite layers remain active.`
        : (load.data.offline_note ?? "Offline mode — live meteorological & seismic feeds paused; archive data active.");
    return (
      <section className="card live-card is-offline" aria-label="Live conditions right now">
        <header className="card-head">
          <h3>Live right now</h3>
          <span className="live-head-right">
            <span className="live-badge is-off">Offline</span>
            {onRefresh && (
              <button type="button" className="btn-ghost-xs" onClick={onRefresh} title="Retry live weather & seismic feeds">
                Retry
              </button>
            )}
          </span>
        </header>
        <p className="muted small">{note}</p>
      </section>
    );
  }

  const d = load.data;
  const stations = corridorFilter
    ? d.weather_stations.filter((w) => w.corridor_id === corridorFilter)
    : d.weather_stations;
  const displayStations = stations.length ? stations : d.weather_stations;
  const quakes = corridorFilter
    ? d.seismic_events.filter((q) => q.nearest_corridor_id === corridorFilter || q.distance_km <= 100)
    : d.seismic_events;

  return (
    <section className="card live-card" aria-label="Live conditions right now">
      <header className="card-head">
        <h3>Live right now</h3>
        <span className="live-head-right">
          <span className={`live-badge ${d.live_status === "LIVE" ? "is-live" : "is-partial"}`}>
            <span className="dot" aria-hidden="true" />
            {d.live_status === "LIVE" ? "LIVE" : "PARTIAL"}
          </span>
          <Info label="About live weather, rail stress and seismic feeds">{LIVE_GUARDRAIL_NOTE}</Info>
          {onRefresh && (
            <button type="button" className="btn-ghost-xs" onClick={onRefresh} title="Refresh live feeds (cached 5 min server-side)">
              ↻
            </button>
          )}
        </span>
      </header>

      <div className="live-meta-row">
        <span className="num muted small">Updated {formatUtc(d.fetched_at_utc)}</span>
        <span className="live-provs">
          <Prov tag="OBSERVED" />
          <Prov tag="MODELED" />
        </span>
      </div>

      {d.weather_status === "LIVE" && displayStations.length > 0 ? (
        <ul className="live-wx-list">
          {displayStations.map((w) => {
            const tone = stressRegimeTone(w.stress_regime);
            return (
              <li key={`${w.corridor_id}-${w.station_name}`} className="live-wx-row">
                <div className="lwx-top">
                  <span className="lwx-name">
                    <b>{w.station_name.replace(/\s*\(M\d+\)$/, "")}</b>
                    <span className="lwx-cid num">{w.corridor_id}</span>
                  </span>
                  <span className={`regime regime-${tone}`}>
                    <span className="num">{signed(w.ideal_thermal_stress_mpa, 1)} MPa</span> · {stressRegimeLabel(w.stress_regime)}
                  </span>
                </div>
                <div className="lwx-nums num">
                  <span>
                    Air <b>{fmt(w.air_temp_c, 1)} °C</b>
                  </span>
                  <span>Wind {fmt(w.wind_speed_ms, 1)} m/s</span>
                  <span>
                    Rail <b>{fmt(w.t_rail_est_sun_c, 1)} °C</b>
                  </span>
                  {w.precip_mm > 0 && <span>Rain {fmt(w.precip_mm, 1)} mm</span>}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted small">Live Open-Meteo weather currently offline.</p>
      )}

      <div className="live-seismic">
        <div className="live-subhead">
          <span>Recent Romania earthquakes (EMSC, M<sub>L</sub>)</span>
          <Prov tag="OBSERVED" />
        </div>
        {d.seismic_status === "OFFLINE" ? (
          <p className="muted small">EMSC seismic feed temporarily offline.</p>
        ) : quakes.length === 0 ? (
          <p className="muted small">No M_L ≥ 2.0 events recorded in the last 30 days.</p>
        ) : (
          <ul className="live-eq-list">
            {quakes.slice(0, 3).map((q) => (
              <li key={q.event_id} className="live-eq-row">
                <span className="eq-mag num">M<sub>L</sub> {fmt(q.magnitude_ml, 1)}</span>
                <span className="eq-main">
                  <span className="eq-reg">{q.region}</span>
                  <span className="eq-sub num">
                    {q.time_utc.slice(0, 10)} · {fmt(q.depth_km, 0)} km deep · {fmt(q.distance_km, 0)} km to {q.nearest_corridor_id}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
