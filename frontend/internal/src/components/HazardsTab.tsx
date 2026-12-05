import type { HazardDataSource } from "../api/client";
import { formatUtc } from "../lib/schedule";
import { FILTER_LABEL, LAYERS, type HazardFilter, type LayerId, type LayerSignal } from "../lib/hazards";
import type { ThermalConfidence } from "../lib/thermal";
import { ConfidencePill } from "./InspectTab";
import { Callout, Prov, Skeleton, SourceChip, fmt, signed } from "./ui";

interface HazardsTabProps {
  loading: boolean;
  live: boolean;
  dataSource: HazardDataSource;
  fallbackReason?: string;
  egmsCorridorCount: number;
  enabled: LayerId[];
  onToggleLayer: (id: LayerId) => void;
  filter: HazardFilter | null;
  onFilter: (f: HazardFilter | null) => void;
  filterCounts: Record<HazardFilter, number>;
  matchingIds: string[];
  /** Segments with at least one observation per layer. */
  layerCoverage: Record<LayerId, number>;
  totalSegments: number;
  selectedSegmentId: string | null;
  selectedRoute: string | null;
  signals: LayerSignal[] | null;
  onSelectSegment: (id: string) => void;
}

const STATE_LABEL = {
  ACTIVE: "Signal active",
  INACTIVE: "Below rule",
  MISSING: "Missing observation",
  UNCLASSIFIED: "Unclassified unit",
} as const;

const FILTER_HINT: Record<HazardFilter, string> = {
  AT_LEAST_2_ACTIVE: "two or more layers each meet their own rule",
  MISSING_OBSERVATION: "at least one enabled layer has no usable reading",
};

export function HazardsTab(p: HazardsTabProps) {
  if (p.loading) {
    return (
      <div className="tab-body">
        <p className="lede">Loading independent hazard layers for every segment…</p>
        <Skeleton lines={6} />
      </div>
    );
  }
  const fixtureData = p.dataSource === "DEMO_FIXTURE";
  const byLayer = new Map((p.signals ?? []).map((s) => [s.layer, s]));
  const hotspots = p.filterCounts.AT_LEAST_2_ACTIVE;
  const activeHere = (p.signals ?? []).filter((s) => s.status === "ACTIVE" && p.enabled.includes(s.layer)).length;

  return (
    <div className="tab-body">
      <section className="lead" aria-label="Multi-hazard screening">
        <div className="lead-row">
          <div className="lead-value">
            <span className="big num">{hotspots}</span>
            <span className="big-unit">/ {p.totalSegments}</span>
          </div>
          <SourceChip
            live={p.live}
            liveLabel={fixtureData ? "P3 · demo rows" : "P3 · live"}
            fallbackLabel="Offline fixture"
            reason={p.fallbackReason ?? (fixtureData ? "P2 hazards_m300.parquet pending" : undefined)}
          />
        </div>
        <p className="lead-label">M300 segments with at least 2 hazard signals active</p>
        <p className="takeaway">
          Six layers, each with its own unit and date. They are <b>counted, never averaged</b> into one number.
        </p>
      </section>

      <div className="filter-pills" role="group" aria-label="Combinational filters">
        {(Object.keys(FILTER_LABEL) as HazardFilter[]).map((f) => (
          <button
            key={f}
            type="button"
            className={`fpill ${p.filter === f ? "on" : ""}`}
            aria-pressed={p.filter === f}
            title={FILTER_HINT[f]}
            onClick={() => p.onFilter(p.filter === f ? null : f)}
          >
            {FILTER_LABEL[f]}
            <span className="fpill-count num">{p.filterCounts[f]}</span>
          </button>
        ))}
      </div>
      {p.filter && (
        <div className="filter-result">
          <p className="small">
            <b className="num">{p.matchingIds.length}</b> of {p.totalSegments} segments: {FILTER_HINT[p.filter]}. Outlined in
            blue on the map.
          </p>
          {p.matchingIds.length > 0 && (
            <div className="chips">
              {p.matchingIds.slice(0, 14).map((id) => (
                <button key={id} type="button" className="chip num" onClick={() => p.onSelectSegment(id)}>
                  {id.replace(/^M\d+_SEG_/, "#")}
                </button>
              ))}
              {p.matchingIds.length > 14 && <span className="muted small">+{p.matchingIds.length - 14} more</span>}
            </div>
          )}
        </div>
      )}

      <div className="section-head">
        <h3>
          {p.selectedSegmentId ? (
            <>
              {p.selectedRoute ?? p.selectedSegmentId}{" "}
              <span className="muted num">· {activeHere} active</span>
            </>
          ) : (
            "Layers"
          )}
        </h3>
        {!p.selectedSegmentId && <span className="muted small">Select a segment for its readings</span>}
      </div>

      <ul className="layers">
        {LAYERS.map((l) => {
          const on = p.enabled.includes(l.id);
          const sg = byLayer.get(l.id);
          const st = sg?.status ?? "MISSING";
          return (
            <li key={l.id} className={`layer ${on ? "" : "off"} ${p.selectedSegmentId && on ? `layer-${st.toLowerCase()}` : ""}`}>
              <div className="layer-head">
                <label className="switch">
                  <input type="checkbox" checked={on} onChange={() => p.onToggleLayer(l.id)} />
                  <span className="switch-ui" aria-hidden="true" />
                  <span className="layer-name">{l.label}</span>
                </label>
                {p.selectedSegmentId && on && sg && sg.value !== null ? (
                  <span className="layer-value num">
                    {l.id === "THERMAL_LST" || l.id === "EGMS_GROUND_MOTION"
                      ? signed(sg.value)
                      : fmt(sg.value, l.id === "VEGETATION_NDVI" ? 2 : 1)}{" "}
                    <small>{sg.unit}</small>
                  </span>
                ) : (
                  <span className="unit num">{l.unit}</span>
                )}
              </div>

              {p.selectedSegmentId && on && (
                <div className="reading">
                  <span className={`reading-state rs-${st.toLowerCase()}`}>{STATE_LABEL[st]}</span>
                  {l.id === "THERMAL_LST" && sg?.confidence ? (
                    <ConfidencePill conf={sg.confidence as ThermalConfidence} basis={sg.confidenceBasis} />
                  ) : (
                    sg?.confidence && <span className="reading-meta">confidence {sg.confidence}</span>
                  )}
                  {sg?.provenance && <Prov tag={sg.provenance} />}
                  {sg?.acq_time_utc && <span className="reading-meta num">{formatUtc(sg.acq_time_utc)}</span>}
                </div>
              )}

              <details className="layer-more">
                <summary>
                  Rule <span className="num">{sg?.rule ?? l.ruleText}</span>
                </summary>
                <div className="layer-meta">
                  <span>{l.source}</span>
                  <span className="num">
                    {p.layerCoverage[l.id] ?? 0}/{p.totalSegments} segments observed
                    {l.id === "EGMS_GROUND_MOTION" && p.egmsCorridorCount > 0 && ` · ${p.egmsCorridorCount} corridor rows`}
                  </span>
                  {sg?.source && <span className="reading-notes">{sg.source}</span>}
                  {sg && sg.count > 1 && <span className="num">latest of {sg.count} readings</span>}
                </div>
                {l.caveat && <p className="layer-caveat">{l.caveat}</p>}
              </details>
            </li>
          );
        })}
      </ul>

      <Callout info="A segment matches 'At least 2 signals active' when two or more enabled layers individually meet their own published rule (same rules as P3 risk.py, D-48). Rules are screening for inspection priority, not safety limits. The thermal layer uses each segment's latest day scene, and a GRAY < 50 % segment counts as a missing observation, never as zero.">
        Rules are transparent screening for inspection priority, not safety limits.
      </Callout>
    </div>
  );
}
