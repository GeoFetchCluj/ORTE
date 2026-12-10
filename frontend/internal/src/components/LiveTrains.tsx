/**
 * D-76 live train fleet UI: polling hook, map Layers trains section (toggle + D-83 Express/All filter
 * + time of day + legend), compact Train Card (follow + 120 s GDPR TTL bar) and the Top-Bar Live Bridge HUD.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { fetchNationalTrains, type DataOrigin } from "../api/client";
import {
  PEAK_TIME,
  TRAIN_POLL_MS,
  TRAIN_SOURCE_NOTE,
  TRAIN_STYLE,
  armTtlClock,
  fleetSummary,
  formatTtl,
  isBridged,
  isHhmm,
  trainKey,
  trainQuery,
  trainStyle,
  ttlLeft,
  ttlPct,
  visibleTrains,
  type FleetCounts,
  type FleetFilter,
  type FleetSummary,
  type TrainTimeMode,
  type TtlClock,
} from "../lib/trains";
import type { NationalTrainPosition, NationalTrainsResponse } from "../types/contracts";
import { TRAIN_GLYPH_SVG } from "../lib/trainIcon";
import { IconSearch } from "./icons";
import { Popover } from "./Popover";
import { Info, Prov } from "./ui";

/** Small static copy of the map's circular train badge (legend + train card). Markup is a constant. */
function TrainBadge({ cls, color }: { cls: string; color: string }) {
  return (
    <span
      className={`lg-train lg-train-${cls}`}
      style={{ "--tp-color": color } as CSSProperties}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: TRAIN_GLYPH_SVG }}
    />
  );
}

export interface FleetState {
  fleet: NationalTrainsResponse | null;
  origin: DataOrigin | null;
  fallbackReason?: string;
  /** TTL-filtered trains on the map right now. */
  trains: NationalTrainPosition[];
  /** Seconds left per bridged train key. */
  ttl: ReadonlyMap<string, number>;
  summary: FleetSummary;
}

/**
 * Polls `/national-trains` every 5 s (bundled fixture offline) and ticks the 120 s TTL clock
 * once a second while any bridged pin is on the map. Changing the time of day re-arms the clock.
 */
export function useNationalTrains(mode: TrainTimeMode, time: string): FleetState {
  const [load, setLoad] = useState<{ fleet: NationalTrainsResponse; origin: DataOrigin; fallbackReason?: string } | null>(null);
  const [clock, setClock] = useState<TtlClock>(new Map());
  const clockRef = useRef<TtlClock>(clock);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const ctl = new AbortController();
    clockRef.current = new Map();
    let inFlight = false;
    const poll = () => {
      if (inFlight || ctl.signal.aborted) return;
      inFlight = true;
      fetchNationalTrains(trainQuery(mode, time), ctl.signal)
        .then((r) => {
          if (ctl.signal.aborted) return;
          const t = Date.now();
          const next = armTtlClock(clockRef.current, r.data.trains, r.origin === "LIVE_API", t);
          clockRef.current = next;
          setClock(next);
          setNow(t);
          setLoad({ fleet: r.data, origin: r.origin, fallbackReason: r.fallbackReason });
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
        });
    };
    poll();
    const id = window.setInterval(poll, TRAIN_POLL_MS);
    return () => {
      ctl.abort();
      window.clearInterval(id);
    };
  }, [mode, time]);

  const hasBridged = clock.size > 0;
  useEffect(() => {
    if (!hasBridged) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasBridged]);

  return useMemo(() => {
    const all = load?.fleet.trains ?? [];
    const trains = visibleTrains(all, clock, now);
    const ttl = new Map<string, number>();
    for (const t of trains) {
      const s = ttlLeft(clock, t, now);
      if (s !== null) ttl.set(trainKey(t), s);
    }
    return {
      fleet: load?.fleet ?? null,
      origin: load?.origin ?? null,
      fallbackReason: load?.fallbackReason,
      trains,
      ttl,
      summary: fleetSummary(trains, clock, now),
    };
  }, [load, clock, now]);
}

// --- shared controls -----------------------------------------------------------------------------

/** `Now | 10:15 Peak` + preview time (Romania local). */
export function TrainTimeControls({
  mode,
  time,
  at,
  onMode,
  onTime,
}: {
  mode: TrainTimeMode;
  time: string;
  at: string | undefined;
  onMode: (m: TrainTimeMode) => void;
  onTime: (t: string) => void;
}) {
  return (
    <div className="tt-controls">
      <div className="seg" role="radiogroup" aria-label="Train time of day">
        <button type="button" role="radio" aria-checked={mode === "NOW"} className={mode === "NOW" ? "on" : ""} onClick={() => onMode("NOW")}>
          Now
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={mode === "PEAK" && time === PEAK_TIME}
          className={mode === "PEAK" && time === PEAK_TIME ? "on" : ""}
          onClick={() => {
            onTime(PEAK_TIME);
            onMode("PEAK");
          }}
          title="Preview 10:15: IRN 473 crossing Brazi–Buftea"
        >
          10:15 Peak
        </button>
      </div>
      <input
        className="tp-time num"
        type="time"
        aria-label="Preview time (Romania local)"
        value={mode === "PEAK" ? time : (at ?? "")}
        onChange={(e) => {
          if (!isHhmm(e.target.value)) return;
          onTime(e.target.value);
          onMode("PEAK");
        }}
      />
    </div>
  );
}

/** D-83 `Express | All (N)`: one click from the clean express map to every regional train. */
export function FleetFilterToggle({
  filter,
  onFilter,
  counts,
  long = false,
}: {
  filter: FleetFilter;
  onFilter: (f: FleetFilter) => void;
  counts: FleetCounts;
  long?: boolean;
}) {
  const n = (v: number) => v.toLocaleString("en-US");
  return (
    <div className={`seg seg-fleet${long ? " seg-fleet-long" : ""}`} role="radiogroup" aria-label="Train fleet filter">
      <button
        type="button"
        role="radio"
        aria-checked={filter === "EXPRESS"}
        className={filter === "EXPRESS" ? "on" : ""}
        onClick={() => onFilter("EXPRESS")}
        title={`Long-distance IC / IRN / IR trains (${n(counts.express)}). Live-bridged and anchor trains always stay on the map.`}
      >
        {long ? "Express (IC/IRN/IR)" : "Express"}
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={filter === "ALL"}
        className={filter === "ALL" ? "on" : ""}
        onClick={() => onFilter("ALL")}
        title={`Every active train, regional R / RE / RM included (${n(counts.all)})`}
      >
        {long ? "All trains (incl. R)" : "All"} <span className="num seg-n">{n(counts.all)}</span>
      </button>
    </div>
  );
}

function SourceLine({ state }: { state: FleetState }) {
  const at = state.fleet?.at_local;
  const offline = state.origin === "OFFLINE_FIXTURE";
  return (
    <span className={`lg-item tp-src ${offline ? "t-off" : "t-live"}`} title={state.fallbackReason}>
      {state.origin === null ? "connecting…" : offline ? `Offline fixture · ${at ?? PEAK_TIME} snapshot` : `Live · ${at ?? ""}`}
    </span>
  );
}

function TrainLegend() {
  return (
    <ul className="tp-legend" aria-label="Train position provenance">
      {(Object.keys(TRAIN_STYLE) as (keyof typeof TRAIN_STYLE)[]).map((src) => (
        <li className="lg-item" key={src}>
          <TrainBadge cls={TRAIN_STYLE[src].cls} color={TRAIN_STYLE[src].color} />
          {TRAIN_STYLE[src].legend} <Prov tag={TRAIN_STYLE[src].provenance} />
        </li>
      ))}
    </ul>
  );
}

// --- map Layers popover: trains section -------------------------------------------------------------

export function TrainsPill({
  show,
  onShow,
  mode,
  time,
  onMode,
  onTime,
  state,
  filter,
  onFilter,
  counts,
  shown,
}: {
  show: boolean;
  onShow: (v: boolean) => void;
  mode: TrainTimeMode;
  time: string;
  onMode: (m: TrainTimeMode) => void;
  onTime: (t: string) => void;
  state: FleetState;
  filter: FleetFilter;
  onFilter: (f: FleetFilter) => void;
  counts: FleetCounts;
  /** Pins on the map after the filter. */
  shown: number;
}) {
  return (
    <section className="layers-sec" aria-label="Live trains">
      <div className="layers-row">
        <label className="pill-toggle" title="Show active CFR trains on the map">
          <input type="checkbox" checked={show} onChange={(e) => onShow(e.target.checked)} />
          Trains
        </label>
        <span className="muted small num">
          {show ? `${shown.toLocaleString("en-US")} of ${counts.all.toLocaleString("en-US")} on map` : "hidden"}
        </span>
      </div>
      <FleetFilterToggle filter={filter} onFilter={onFilter} counts={counts} long />
      <p className="layers-note">
        Express keeps the national map clean. Live-bridged and anchor trains always show; the 100 m corridor view shows
        every train on the open corridor.
      </p>
      <div className="layers-row">
        <span className="layers-k">Time</span>
        <TrainTimeControls mode={mode} time={time} at={state.fleet?.at_local} onMode={onMode} onTime={onTime} />
      </div>
      <TrainLegend />
      <div className="layers-row">
        <SourceLine state={state} />
        <Info label="About the live train layer">
          {state.fleet?.disclaimer ??
            "Timetable positions are MODELED from official OGL-ROU-1.0 CFR schedules; bridged pins expire after 120 s."}{" "}
          Pins show where trains are, for inspection planning context only: they are not dispatch instructions and never
          replace CFR operational systems. Offline, the frozen 10:15 Demo Day fixture is shown and labelled as such.
        </Info>
      </div>
    </section>
  );
}

// --- train card ------------------------------------------------------------------------------------

export function TrainCard({
  train,
  ttl,
  follow,
  onFollow,
  onClose,
  onInspectSegment,
}: {
  train: NationalTrainPosition;
  ttl: number | null;
  follow: boolean;
  onFollow: (v: boolean) => void;
  onClose: () => void;
  onInspectSegment?: (segmentId: string) => void;
}) {
  const st = trainStyle(train);
  const bridged = isBridged(train);
  return (
    <section className={`train-card tc-${st.cls}`} aria-label={`Train ${train.train_number}`}>
      <header className="tc-head">
        <TrainBadge cls={st.cls} color={st.color} />
        <b className="tc-num num">{train.train_number}</b>
        <Prov tag={st.provenance} />
        <button type="button" className="tc-close" aria-label="Close train card" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="tc-route">
        {train.origin} → {train.destination}
      </div>
      <dl className="tc-grid">
        <dt>Between</dt>
        <dd>
          {train.prev_station} → {train.next_station}
        </dd>
        <dt>Dep → arr</dt>
        <dd className="num">
          {train.prev_departure_local ?? "—"} → {train.next_arrival_local ?? "—"} · {Math.round(train.leg_progress_pct)} %
        </dd>
        <dt>Circulation date</dt>
        <dd className="num">{train.service_date}</dd>
        {train.segment_id && (
          <>
            <dt>Corridor</dt>
            <dd className="num">
              {onInspectSegment ? (
                <button type="button" className="link" onClick={() => onInspectSegment(train.segment_id!)}>
                  {train.corridor_id} · {train.segment_id}
                </button>
              ) : (
                `${train.corridor_id} · ${train.segment_id}`
              )}
            </dd>
          </>
        )}
      </dl>
      {bridged && (
        <div className="tc-ttl" role="timer" aria-label={`RAM TTL ${formatTtl(ttl)}`}>
          <div className="tc-ttl-row">
            <span>GDPR RAM TTL</span>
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
      <label className="pill-toggle tc-follow">
        <input type="checkbox" checked={follow} onChange={(e) => onFollow(e.target.checked)} />
        Follow train
      </label>
    </section>
  );
}

// --- top-bar HUD -------------------------------------------------------------------------------------

/**
 * Top-bar fleet group: `N trains ▾` (time-of-day popover), the live-bridge chip (jumps to the
 * freshest bridged pin) and the `Express | All (N)` toggle, always one click away.
 */
export function FleetHud({
  state,
  onJump,
  onSearch,
  filter,
  onFilter,
  counts,
  mode,
  time,
  onMode,
  onTime,
}: {
  state: FleetState;
  onJump: (t: NationalTrainPosition) => void;
  /** D-88: jump to the Trains tab with the active-train search focused. */
  onSearch?: () => void;
  filter: FleetFilter;
  onFilter: (f: FleetFilter) => void;
  counts: FleetCounts;
  mode: TrainTimeMode;
  time: string;
  onMode: (m: TrainTimeMode) => void;
  onTime: (t: string) => void;
}) {
  const { summary, fleet, origin } = state;
  const focus = summary.focus;
  const live = summary.bridged > 0 && focus !== null;
  const scope = fleet
    ? `${fleet.fleet_scope === "FULL_ROMANIA_CFR_XML" ? "All Romania" : "Anchor corridors only"} · ${fleet.total_catalog_trains} trains in the CFR catalog · at ${fleet.at_local}${origin === "OFFLINE_FIXTURE" ? " · offline fixture" : ""}`
    : "Train fleet loading";
  return (
    <div className="fleet-group" role="group" aria-label="Live train fleet">
      <Popover
        buttonClass="fleet-hud"
        ariaLabel="Train time of day"
        title={scope}
        label={
          <>
            <span className="fh-count num">{fleet ? summary.active.toLocaleString("en-US") : "—"}</span>
            <span className="fh-label">trains</span>
            <span className="fh-at num">{mode === "PEAK" ? time : (fleet?.at_local ?? "")}</span>
            <span className="caret" aria-hidden="true" />
          </>
        }
      >
        {() => (
          <div className="fh-pop">
            <div className="menu-title">Train positions at</div>
            <TrainTimeControls mode={mode} time={time} at={fleet?.at_local} onMode={onMode} onTime={onTime} />
            <SourceLine state={state} />
            <TrainLegend />
            <p className="layers-note">{scope}. Inspection planning context only, never dispatch instructions.</p>
          </div>
        )}
      </Popover>
      {onSearch && (
        <button
          type="button"
          className="fh-search"
          aria-label="Search any active train (Trains tab)"
          title="Search any active train · /"
          onClick={onSearch}
        >
          <IconSearch />
        </button>
      )}
      {live && (
        <button
          type="button"
          className={`fh-live fh-${trainStyle(focus!).cls}`}
          aria-label={`${summary.bridged} bridged live. Jump to ${focus!.train_number}`}
          title={`${trainStyle(focus!).label}: jump to ${focus!.train_number}`}
          onClick={() => onJump(focus!)}
        >
          <span className="fh-dot" aria-hidden="true" />
          <span className="fh-live-k">Live Bridge · </span>
          {focus!.train_number}
        </button>
      )}
      <FleetFilterToggle filter={filter} onFilter={onFilter} counts={counts} />
    </div>
  );
}

/** Selected / followed train keys (memoised so dependent callbacks stay stable). */
export const useTrainSelection = () => {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [followKey, setFollowKey] = useState<string | null>(null);
  const clear = useCallback(() => {
    setSelectedKey(null);
    setFollowKey(null);
  }, []);
  return useMemo(() => ({ selectedKey, setSelectedKey, followKey, setFollowKey, clear }), [selectedKey, followKey, clear]);
};
