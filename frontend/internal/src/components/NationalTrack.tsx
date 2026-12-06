import { S3_RAMP } from "../lib/multiscale";
import {
  NATIONAL_GUARDRAIL_NOTE,
  formatVsMedian,
  hubName,
  nationalColor,
  nationalLst,
  usageLabel,
  vsMedian,
  type NationalNetworkMeta,
  type NationalRailProps,
} from "../lib/national";
import { formatUtc } from "../lib/schedule";
import { IconArrowRight, IconClose } from "./icons";
import { Callout, Info, Kv, Prov, fmt } from "./ui";

const DEEP_CORRIDOR = "M300";

/** National Macro Track Inspection Card: one ~4 km stretch, 1 km Sentinel-3, OBSERVED. */
export function NationalTrackCard({
  p,
  meta,
  ramp = S3_RAMP,
  onClose,
  onDeepInspect,
}: {
  p: NationalRailProps;
  meta: NationalNetworkMeta;
  ramp?: ReadonlyArray<readonly [number, string]>;
  onClose: () => void;
  onDeepInspect: (macroId: string) => void;
}) {
  const t = nationalLst(p);
  const median = meta.national_rail_median_lst_c;
  const delta = vsMedian(p, median);
  const onDeep = p.deep_corridor_id === DEEP_CORRIDOR;

  return (
    <div className="tab-body">
      <header className="hero">
        <div className="hero-text">
          <h2 className="hero-title">Near {hubName(p.nearest_hub)}</h2>
          <div className="hero-id num">
            {p.macro_id} · {p.nearest_hub.match(/\(([^)]*)\)/)?.[1] ?? "—"} from hub
            {p.ref ? ` · ${p.ref}` : ""}
          </div>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Clear selection (Esc)" title="Clear selection (Esc)">
          <IconClose />
        </button>
      </header>

      <section className="lead" aria-label="Corridor surface temperature, 1 km">
        <div className="lead-row">
          <div className="lead-value">
            {t !== null ? (
              <>
                <span className="swatch swatch-lg" style={{ background: nationalColor(p, ramp) }} aria-hidden="true" />
                <span className="big num">{fmt(t)}</span>
                <span className="big-unit">°C</span>
              </>
            ) : (
              <span className="big-gray">Insufficient Data</span>
            )}
          </div>
          <div className="lead-badges">
            <Prov tag="OBSERVED" />
            <span className={`conf ${t === null ? "conf-insufficient" : ""}`} title="Share of the stretch's 1 km cells under clear sky">
              {t === null ? "GRAY" : "CLEAR"}
              <span className="conf-pct num">{fmt(p.valid_coverage_pct, 0)} %</span>
            </span>
          </div>
        </div>
        <p className="lead-label">Corridor surface · Sentinel-3 SLSTR, 1 km native · {formatUtc(p.acq_time_utc)}</p>
        <div className="takeaway">
          {t === null ? (
            <>
              Too cloudy to read: only <span className="num">{fmt(p.valid_coverage_pct, 0)} %</span> clear sky (&lt; 50 %).
              No temperature is shown or guessed.
            </>
          ) : (
            <>
              <b className="num">{formatVsMedian(delta)}</b> versus the national rail median
              {median !== null ? (
                <>
                  {" "}
                  (<span className="num">{median.toFixed(2)} °C</span>)
                </>
              ) : null}{" "}
              in the same scene. A triage signal for where to look closer, not an operational order.
            </>
          )}
        </div>
      </section>

      <Callout tone="gray">{NATIONAL_GUARDRAIL_NOTE}</Callout>

      {onDeep ? (
        <button type="button" className="btn-primary btn-wide" onClick={() => onDeepInspect(p.macro_id)}>
          Inspect at 100 m (M300 + Neural Sharpening) <IconArrowRight />
        </button>
      ) : (
        <button type="button" className="btn-secondary btn-wide" onClick={() => onDeepInspect(p.macro_id)}>
          Jump to Deep Corridor (M300) <IconArrowRight />
        </button>
      )}

      <div className="ctx-grid">
        <div className="ctx">
          <span className="ctx-k">Location</span>
          <span className="ctx-v">{hubName(p.nearest_hub)}</span>
          <span className="ctx-s">nearest CFR hub · {p.nearest_hub.match(/\(([^)]*)\)/)?.[1] ?? "—"}</span>
        </div>
        <div className="ctx">
          <span className="ctx-k">Track</span>
          <span className="ctx-v">{usageLabel(p.usage)}</span>
          <span className="ctx-s">{p.electrified ? "Electrified" : "Non-electrified"}</span>
        </div>
        <div className="ctx">
          <span className="ctx-k">Stretch length</span>
          <span className="ctx-v num">{p.length_km.toFixed(2)} km</span>
          <span className="ctx-s">OSM geometry</span>
        </div>
        <div className="ctx">
          <span className="ctx-k">Archived scene date</span>
          <span className="ctx-v num">{formatUtc(p.acq_time_utc)}</span>
          <span className="ctx-s">Sentinel-3 day pass</span>
        </div>
      </div>

      <details className="disclose">
        <summary>Observation details</summary>
        <Kv
          rows={[
            ["Segment", <code>{p.macro_id}</code>],
            ["Sensor", "Sentinel-3 SLSTR L2 LST"],
            ["Resolution", <span className="num">{p.native_resolution_m.toLocaleString("en-US")} m native</span>],
            ["Clear sky", <span className="num">{fmt(p.valid_coverage_pct, 1)} %</span>],
            ["Deep corridor", p.deep_corridor_id ?? "None yet (1 km only)"],
            ["Scene ID", <code className="wrap">{meta.s3_scene_id ?? "—"}</code>],
          ]}
        />
      </details>
    </div>
  );
}

/** "National Rail Heat Triage": the hottest mainline stretches, one per hub, never GRAY. */
export function RailHeatTriage({
  rows,
  median,
  ramp = S3_RAMP,
  onPick,
}: {
  rows: NationalRailProps[];
  median: number | null;
  ramp?: ReadonlyArray<readonly [number, string]>;
  onPick: (macroId: string) => void;
}) {
  return (
    <section className="section" aria-label="National rail heat triage">
      <header className="section-head">
        <h3>National Rail Heat Triage</h3>
        <Info label="How the triage list is built">
          The five hottest mainline stretches on the 1 km Sentinel-3 scene, one per nearest CFR hub. Stretches under &lt; 50 %
          clear sky are never ranked. Corridor surface temperature for inspection priority screening, not rail steel temperature.
        </Info>
      </header>
      {rows.length ? (
        <ol className="triage">
          {rows.map((r, i) => (
            <li key={r.macro_id}>
              <button type="button" className="triage-row" onClick={() => onPick(r.macro_id)}>
                <span className="tr-rank num">{i + 1}</span>
                <span className="swatch" style={{ background: nationalColor(r, ramp) }} aria-hidden="true" />
                <span className="tr-main">
                  <span className="tr-hub">{hubName(r.nearest_hub)}</span>
                  <span className="tr-sub num">
                    {r.macro_id} · {r.nearest_hub.match(/\(([^)]*)\)/)?.[1] ?? ""}
                    {r.deep_corridor_id ? ` · ${r.deep_corridor_id}` : ""}
                  </span>
                </span>
                <span className="tr-val num">
                  {fmt(r.s3_lst_c as number)} °C
                  <small>{formatVsMedian(vsMedian(r, median))}</small>
                </span>
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted small">The national rail heat layer is not available.</p>
      )}
    </section>
  );
}
