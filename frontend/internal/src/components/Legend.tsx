import { INSUFFICIENT_GRAY, INSUFFICIENT_LABEL, LST_RAMP } from "../lib/thermal";
import { ProvenanceBadge } from "./Badges";

export function ThermalLegend() {
  const first = LST_RAMP[0][0];
  const last = LST_RAMP[LST_RAMP.length - 1][0];
  const gradient = LST_RAMP.map(([t, c]) => `${c} ${((t - first) / (last - first)) * 100}%`).join(", ");
  return (
    <div className="legend" aria-label="Map legend">
      <div className="legend-title">
        Corridor LST, satellite (°C) <ProvenanceBadge tag="OBSERVED" />
      </div>
      <div className="legend-ramp" style={{ background: `linear-gradient(90deg, ${gradient})` }} />
      <div className="legend-ticks">
        {LST_RAMP.map(([t]) => (
          <span key={t}>{t === first ? `≤${t}` : t === last ? `≥${t}` : t}</span>
        ))}
      </div>
      <ul className="legend-keys">
        <li>
          <span className="key-line key-dashed" style={{ color: INSUFFICIENT_GRAY }} />
          {INSUFFICIENT_LABEL} (valid coverage &lt; 50 %)
        </li>
        <li>
          <span className="key-halo key-shared" />
          Shares a 100 m native pixel with the selected segment
        </li>
        <li>
          <span className="key-dots">
            <span className="key-dot" />
            <span className="key-dot hollow" />
          </span>
          IRN 473 commercial stop / passing point
        </li>
      </ul>
    </div>
  );
}

export function ProvenanceKey() {
  return (
    <div className="prov-key" aria-label="Provenance key">
      <span><ProvenanceBadge tag="OBSERVED" /> satellite, timetable</span>
      <span><ProvenanceBadge tag="MODELED" /> railtemp physics</span>
      <span><ProvenanceBadge tag="HYPOTHETICAL" /> What-If / DES (Gate 3)</span>
    </div>
  );
}
