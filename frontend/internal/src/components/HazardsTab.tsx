import type { HazardDataSource } from "../api/client";
import { formatUtc } from "../lib/schedule";
import { FILTER_LABEL, LAYERS, type HazardFilter, type LayerId, type LayerSignal } from "../lib/hazards";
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
  signals: LayerSignal[] | null;
  onSelectSegment: (id: string) => void;
}

const STATE_LABEL = {
  ACTIVE: "Signal active",
  INACTIVE: "Below rule",
  MISSING: "Missing observation",
  UNCLASSIFIED: "Unclassified unit",
} as const;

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

  return (
    <div className="tab-body">
      <p className="lede">Each layer keeps its own unit, date and confidence. Layers are never averaged into one number.</p>
      <div className="row-between">
        <SourceChip
          live={p.live}
          liveLabel={fixtureData ? "P3 risk · :8001 · DEMO_FIXTURE data" : "P3 risk · :8001 · P2 Parquet"}
          fallbackLabel="Offline · DEMO_FIXTURE rows"
          reason={p.fallbackReason}
        />
        {fixtureData && <span className="muted small">P2 hazards_m300.parquet pending</span>}
      </div>

      <div className="filter-pills" role="group" aria-label="Combinational filters">
        {(Object.keys(FILTER_LABEL) as HazardFilter[]).map((f) => (
          <button
            key={f}
            type="button"
            className={`fpill ${p.filter === f ? "on" : ""}`}
            aria-pressed={p.filter === f}
            onClick={() => p.onFilter(p.filter === f ? null : f)}
          >
            {FILTER_LABEL[f]}
            <span className="fpill-count num">{p.filterCounts[f]}</span>
          </button>
        ))}
      </div>
      {p.filter && (
        <div className="filter-result">
          <p className="muted small">
            {p.matchingIds.length} of {p.totalSegments} segments match <b>{FILTER_LABEL[p.filter]}</b> across the enabled
            layers. They're highlighted in blue on the map.
          </p>
          {p.matchingIds.length > 0 && (
            <div className="chips">
              {p.matchingIds.slice(0, 12).map((id) => (
                <button key={id} type="button" className="chip num" onClick={() => p.onSelectSegment(id)}>
                  {id.replace("M300_SEG_", "#")}
                </button>
              ))}
              {p.matchingIds.length > 12 && <span className="muted small">+{p.matchingIds.length - 12} more</span>}
            </div>
          )}
        </div>
      )}

      {!p.selectedSegmentId && <p className="muted small">Select a segment to see its reading on every layer.</p>}
      {p.selectedSegmentId && (
        <p className="muted small">
          Readings for <b className="num">{p.selectedSegmentId}</b>
        </p>
      )}

      <ul className="layers">
        {LAYERS.map((l) => {
          const on = p.enabled.includes(l.id);
          const sg = byLayer.get(l.id);
          const st = sg?.status ?? "MISSING";
          return (
            <li key={l.id} className={`layer ${on ? "" : "off"}`}>
              <div className="layer-head">
                <label className="switch">
                  <input type="checkbox" checked={on} onChange={() => p.onToggleLayer(l.id)} />
                  <span className="switch-ui" aria-hidden="true" />
                  <span className="layer-name">{l.label}</span>
                </label>
                <span className="unit num">{l.unit}</span>
              </div>
              <div className="layer-meta">
                <span>{l.source}</span>
                <span>
                  rule <span className="num">{sg?.rule ?? l.ruleText}</span>
                </span>
                <span className="num">
                  {p.layerCoverage[l.id] ?? 0}/{p.totalSegments} segments observed
                  {l.id === "EGMS_GROUND_MOTION" && p.egmsCorridorCount > 0 && ` · ${p.egmsCorridorCount} corridor rows`}
                </span>
              </div>
              {p.selectedSegmentId && on && (
                <div className={`reading reading-${st.toLowerCase()}`}>
                  {sg && sg.value !== null ? (
                    <>
                      <span className="reading-v num">
                        {l.id === "THERMAL_LST" || l.id === "EGMS_GROUND_MOTION"
                          ? signed(sg.value)
                          : fmt(sg.value, l.id === "VEGETATION_NDVI" ? 2 : 1)}{" "}
                        <small>{sg.unit}</small>
                      </span>
                      <span className="reading-state">{STATE_LABEL[st]}</span>
                      {sg.provenance && <Prov tag={sg.provenance} />}
                      <span className="reading-meta num">
                        {sg.acq_time_utc ? formatUtc(sg.acq_time_utc) : "—"}
                        {sg.confidence ? ` · confidence ${sg.confidence}` : ""}
                        {sg.count > 1 ? ` · latest of ${sg.count}` : ""}
                      </span>
                      {sg.source && <span className="reading-notes">{sg.source}</span>}
                    </>
                  ) : (
                    <span className="reading-state">{STATE_LABEL[st]}</span>
                  )}
                </div>
              )}
              {l.caveat && <p className="layer-caveat">{l.caveat}</p>}
            </li>
          );
        })}
      </ul>

      <Callout info="Signals are counted, never combined: a segment matches 'At least 2 signals active' when two or more enabled layers individually meet their own published rule (P3 risk.py). Rules are screening for inspection priority, not safety limits. The thermal layer uses each segment's latest DAY scene, and a GRAY < 50 % segment counts as a missing observation.">
        Rules are transparent screening for inspection priority, not safety limits.
      </Callout>
    </div>
  );
}
