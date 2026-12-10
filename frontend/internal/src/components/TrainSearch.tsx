/**
 * D-88 universal active-train search + Live Train Inspector (App 1 `Trains` tab).
 *
 * Every row and card carries exactly one evidence kind (Guardrail 2): timetable positions are
 * MODELED, passenger GPS OBSERVED, Demo Replay HYPOTHETICAL. The train's circulation date is never
 * shown as (or next to an unlabelled) satellite scene date, and the corridor LST below a train goes
 * through `displayLst`, so a < 50 % clear segment stays GRAY `Insufficient Data`.
 */
import { forwardRef, useMemo, useState, type CSSProperties } from "react";
import { formatThermalResolution } from "../lib/thermal";
import {
  DEEP_CORRIDORS,
  TRAIN_SEARCH_FILTERS,
  TRAIN_SEARCH_LIMIT,
  TRAIN_SEARCH_PLACEHOLDER,
  TRAIN_SOURCE_BADGE,
  TRAIN_SOURCE_NOTE,
  compassPoint,
  countTrainFilters,
  formatTtl,
  isBridged,
  rankLabel,
  searchActiveTrains,
  trainKey,
  trainStyle,
  ttlPct,
  type TrainSearchFilter,
} from "../lib/trains";
import type { TrainThermalContext } from "../lib/trainInspector";
import type { NationalTrainPosition } from "../types/contracts";
import { IconSearch } from "./icons";
import { Prov } from "./ui";

const sensorShort = (c: TrainThermalContext) =>
  c.sensor === "LANDSAT9_TIRS2" ? "Landsat 9" : c.sensor === "SENTINEL3_SLSTR" ? "Sentinel-3" : (c.sensor ?? "—");
const utcDay = (iso: string | null) => (iso ? iso.slice(0, 10) : "—");
const utcTime = (iso: string | null) => (iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : "—");
const segShort = (id: string) => id.replace(/^M\d+_SEG_/, "#");

// --- search ------------------------------------------------------------------------------------------

export interface TrainSearchProps {
  trains: NationalTrainPosition[];
  selectedKey: string | null;
  onPick: (t: NationalTrainPosition) => void;
  /** e.g. `10:15 · offline fixture` — when the positions were computed. */
  atLabel: string;
}

export const TrainSearch = forwardRef<HTMLInputElement, TrainSearchProps>(function TrainSearch(p, inputRef) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<TrainSearchFilter>("ALL");
  const counts = useMemo(() => countTrainFilters(p.trains), [p.trains]);
  const results = useMemo(() => searchActiveTrains(p.trains, query, filter), [p.trains, query, filter]);
  const shown = results.slice(0, TRAIN_SEARCH_LIMIT);

  return (
    <section className="ts" aria-label="Search active trains">
      <div className="ts-box">
        <IconSearch />
        <input
          ref={inputRef}
          type="search"
          className="ts-input"
          placeholder={TRAIN_SEARCH_PLACEHOLDER}
          aria-label="Search active trains by number, city, station or corridor"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && shown[0]) p.onPick(shown[0]);
            if (e.key === "Escape" && query) {
              e.stopPropagation();
              setQuery("");
            }
          }}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <div className="ts-chips" role="radiogroup" aria-label="Train type">
        {TRAIN_SEARCH_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            role="radio"
            aria-checked={filter === f.id}
            className={`ts-chip ts-chip-${f.id.toLowerCase()}${filter === f.id ? " on" : ""}`}
            title={f.title}
            onClick={() => setFilter(f.id)}
          >
            {f.label} <span className="ts-n num">{counts[f.id].toLocaleString("en-US")}</span>
          </button>
        ))}
      </div>
      <div className="ts-meta muted small" aria-live="polite">
        {results.length === 0
          ? "0 matches"
          : results.length > shown.length
            ? `Top ${shown.length} of ${results.length.toLocaleString("en-US")} matches`
            : `${results.length} match${results.length === 1 ? "" : "es"}`}{" "}
        · positions at {p.atLabel}
      </div>
      {shown.length === 0 ? (
        <div className="ts-empty" role="status">
          <b>No active train matches “{query.trim() || "this filter"}”.</b>
          <span>
            Only trains running at the selected time are listed. Try a train number (<code>IRN 473</code>), a city without
            diacritics (<code>brasov</code>) or a corridor (<code>M800</code>), or switch to <b>All</b>.
          </span>
        </div>
      ) : (
        <ul className="ts-list" role="listbox" aria-label="Matching active trains">
          {shown.map((t) => {
            const st = trainStyle(t);
            const key = trainKey(t);
            const on = key === p.selectedKey;
            return (
              <li key={key} role="option" aria-selected={on}>
                <button type="button" className={`ts-row${on ? " on" : ""}`} onClick={() => p.onPick(t)} title={`${st.label}: select and fly to ${t.train_number}`}>
                  <span className={`ts-rank ts-rank-${st.cls}`}>{rankLabel(t)}</span>
                  <span className="ts-main">
                    <span className="ts-l1">
                      <b className="num">{t.train_number}</b>
                      <span className="ts-od">
                        {t.origin} → {t.destination}
                      </span>
                    </span>
                    <span className="ts-l2">
                      {t.prev_station} → {t.next_station}
                    </span>
                  </span>
                  <span className="ts-side">
                    {t.corridor_id && DEEP_CORRIDORS.has(t.corridor_id) && <span className="ts-corr num">{t.corridor_id}</span>}
                    <span className={`ts-src ts-src-${st.cls}`} title={st.label}>
                      <span className="ts-dot" style={{ "--tp-color": st.color } as CSSProperties} aria-hidden="true" />
                      {st.provenance}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
});

// --- inspector -----------------------------------------------------------------------------------------

export interface TrainInspectorProps {
  train: NationalTrainPosition;
  ttl: number | null;
  following: boolean;
  thermal: TrainThermalContext | null;
  onFollow: (on: boolean) => void;
  onSimulate: () => void;
  onInspectSegment: (segmentId: string) => void;
  onClose: () => void;
}

export const TrainInspector = forwardRef<HTMLElement, TrainInspectorProps>(function TrainInspector(
  { train, ttl, following, thermal, onFollow, onSimulate, onInspectSegment, onClose },
  ref,
) {
  const st = trainStyle(train);
  const bridged = isBridged(train);
  const pct = Math.max(0, Math.min(100, train.leg_progress_pct));
  return (
    <section ref={ref} className={`card ti ti-${st.cls}`} aria-label={`Live train inspector ${train.train_number}`}>
      <header className="ti-head">
        <span className={`ts-rank ts-rank-${st.cls}`}>{rankLabel(train)}</span>
        <div className="ti-title">
          <h3 className="num">{train.train_number}</h3>
          <div className="ti-od">
            {train.origin} → {train.destination}
          </div>
        </div>
        <button type="button" className="tc-close" aria-label="Close train inspector" onClick={onClose}>
          ×
        </button>
      </header>

      <div className={`ti-prov ti-prov-${st.cls}`}>
        <span>{TRAIN_SOURCE_BADGE[train.position_source]}</span>
        <Prov tag={st.provenance} />
      </div>

      <dl className="ti-grid">
        <dt>Circulation date (origin)</dt>
        <dd className="num">{train.service_date}</dd>
        <dt>Operator</dt>
        <dd>{train.operator}</dd>
      </dl>

      <div className="ti-leg">
        <div className="ti-leg-row">
          <span>
            En route: <b>{train.prev_station}</b> → <b>{train.next_station}</b>
          </span>
          <b className="num">{Math.round(pct)} %</b>
        </div>
        <div className="ti-bar" aria-hidden="true">
          <span style={{ width: `${pct}%`, background: st.color }} />
        </div>
        <div className="ti-leg-sub num">
          dep {train.prev_departure_local ?? "—"} → arr {train.next_arrival_local ?? "—"} · heading {Math.round(train.bearing_deg)}° (
          {compassPoint(train.bearing_deg)})
        </div>
      </div>

      {bridged && (
        <div className="tc-ttl" role="timer" aria-label={`Live Bridged GDPR RAM TTL ${formatTtl(ttl)}`}>
          <div className="tc-ttl-row">
            <span>Live Bridged · GDPR RAM TTL</span>
            <b className="num">{formatTtl(ttl)}</b>
          </div>
          <div className="tc-bar" aria-hidden="true">
            <span style={{ width: `${ttlPct(ttl)}%`, background: st.color }} />
          </div>
        </div>
      )}

      <p className="tc-note">
        <b>{st.label}.</b> {TRAIN_SOURCE_NOTE[train.position_source]}
      </p>

      {thermal ? (
        <div className="ti-thermal" aria-label="Corridor thermal context">
          <div className="ti-th-head">
            <span className="ti-th-title">Corridor thermal context</span>
            <span className="ts-corr num">{thermal.corridor_id}</span>
            <span className="num muted small">
              {segShort(thermal.segment_id)}
              {thermal.from_station && ` · ${thermal.from_station} → ${thermal.to_station}`}
            </span>
          </div>
          <div className="ti-th-tiles">
            <div className={`ti-tile${thermal.lstC === null ? " is-gray" : ""}`}>
              <div className="ti-tile-k">
                Satellite surface LST <Prov tag="OBSERVED" />
              </div>
              {thermal.lstC === null ? (
                <div className="ti-gray">
                  <span className="ti-gray-sw" aria-hidden="true" />
                  Insufficient Data
                </div>
              ) : (
                <div className="ti-tile-v num">{thermal.lstC.toFixed(1)} °C</div>
              )}
              <div className="ti-tile-s num">
                {thermal.status === "NO_OBSERVATION"
                  ? "No scene over this segment"
                  : `${sensorShort(thermal)} ${formatThermalResolution(thermal.sensor!, thermal.nativeResolutionM ?? 100)} · ${Math.round(thermal.coveragePct ?? 0)} % clear`}
              </div>
              {thermal.sceneAcqUtc && <div className="ti-tile-s num">Scene date {utcDay(thermal.sceneAcqUtc)}</div>}
            </div>
            <div className="ti-tile">
              <div className="ti-tile-k">
                UIC 60 full-sun rail <Prov tag="MODELED" />
              </div>
              <div className="ti-tile-v num">{thermal.railSunC === null ? "—" : `${thermal.railSunC.toFixed(1)} °C`}</div>
              <div className="ti-tile-s">
                {thermal.railSource === "TODAY_WEATHER"
                  ? `Today's weather · ${utcTime(thermal.railAtUtc)}`
                  : thermal.railSource === "SCENE_WEATHER"
                    ? `Scene-day weather · ${utcDay(thermal.railAtUtc)}`
                    : "No modeled value"}
              </div>
              {thermal.railAtAgifer && <div className="ti-flag">≥ 46 °C AGIFER reference · inspection priority</div>}
            </div>
          </div>
          <p className="ti-th-note small muted">
            LST is the mixed corridor surface in a 100 m pixel, not the rail head. The modeled rail value is a physics estimate.
          </p>
          {thermal.segmentLoaded && (
            <button type="button" className="btn-ghost btn-sm" onClick={() => onInspectSegment(thermal.segment_id)}>
              Inspect Segment {segShort(thermal.segment_id)}
            </button>
          )}
        </div>
      ) : (
        <p className="ti-off small muted">
          Not on a 100 m deep corridor (M300 · M800 · M500), so no segment-level thermal context. Position from the national
          timetable network.
        </p>
      )}

      <div className="ti-actions">
        <button
          type="button"
          className={following ? "btn-primary btn-sm" : "btn-secondary btn-sm"}
          aria-pressed={following}
          onClick={() => onFollow(!following)}
        >
          {following ? "Following · stop" : "Fly to & Follow"}
        </button>
        <button type="button" className="btn-secondary btn-sm ti-sim" onClick={onSimulate} title="Open Simulate with this train: HYPOTHETICAL scenario cap">
          Simulate Speed Cap
        </button>
      </div>
    </section>
  );
});
