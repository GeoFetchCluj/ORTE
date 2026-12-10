import { useEffect, useRef, useState } from "react";
import { NotFoundError, fetchTrain, type DataOrigin } from "../api/client";
import { addDays, stopDayOffset } from "../lib/schedule";
import type { TrainThermalContext } from "../lib/trainInspector";
import { trainKey } from "../lib/trains";
import type { CorridorCatalogEntry, InternalTrainDetail, NationalTrainPosition } from "../types/contracts";
import { TrainInspector, TrainSearch } from "./TrainSearch";
import { Callout, Prov, Skeleton, SourceChip } from "./ui";

interface RouteTabProps {
  loading: boolean;
  /** IRN 473 (primary anchor train), loaded by the app for the map. */
  detail: InternalTrainDetail | null;
  origin: DataOrigin | null;
  fallbackReason?: string;
  notFound: string | null;
  serviceDate: string;
  onServiceDate: (d: string) => void;
  anchor: [number, number] | null;
  selectedSegmentId: string | null;
  onStop: (segmentId: string) => void;
  corridors: (CorridorCatalogEntry & { loadedSegments: number })[];
  // --- D-88 universal active-train search + Live Train Inspector --------------------------------
  /** Every active train right now (TTL-filtered, NOT the Express map filter). */
  fleetTrains: NationalTrainPosition[];
  fleetAtLabel: string;
  /** Selected on the map or in the search (shared with the map's `trainSel`). */
  selectedTrain: NationalTrainPosition | null;
  selectedTtl: number | null;
  following: boolean;
  thermal: TrainThermalContext | null;
  onPickTrain: (t: NationalTrainPosition) => void;
  onFollowTrain: (t: NationalTrainPosition, on: boolean) => void;
  onSimulateTrain: (t: NationalTrainPosition) => void;
  onInspectSegment: (segmentId: string) => void;
  onCloseTrain: () => void;
  /** Bumped by the top-bar search button / `/` key: focus the search box. */
  searchFocus: number;
}

const PRIMARY = "IRN 473";
/** D-48 anchor trains, one per deep corridor (used when the catalog has not loaded). */
const DEFAULT_TRAINS: [string, string][] = [
  [PRIMARY, "M300"],
  ["IR 1581", "M800"],
  ["IR 1661", "M500"],
];

const TYPE_LABEL: Record<string, string> = {
  ORIGIN: "Origin",
  COMMERCIAL: "Stop",
  PASS: "Pass",
  TECHNICAL: "Tech",
  DESTINATION: "Terminus",
};

type Other =
  | { state: "loading" }
  | { state: "ok"; detail: InternalTrainDetail; origin: DataOrigin; reason?: string }
  | { state: "error"; message: string };

export function RouteTab(p: RouteTabProps) {
  const listRef = useRef<HTMLOListElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const inspectorRef = useRef<HTMLElement | null>(null);
  const [train, setTrain] = useState(PRIMARY);
  const [other, setOther] = useState<Other>({ state: "loading" });

  // D-48 anchor trains always listed; the live catalog can only add to them.
  const trains: [string, string][] = [...DEFAULT_TRAINS];
  for (const c of p.corridors) {
    if (c.anchor_train && !trains.some(([n]) => n === c.anchor_train)) trains.push([c.anchor_train, c.corridor_id]);
  }
  const corridorOf = new Map(trains);

  // D-88: a flagship picked on the map or in the search also switches the timetable below.
  const pickedNumber = p.selectedTrain?.train_number ?? null;
  const pickedKey = p.selectedTrain ? trainKey(p.selectedTrain) : null;
  useEffect(() => {
    if (pickedNumber && corridorOf.has(pickedNumber)) setTrain(pickedNumber);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedNumber]);
  useEffect(() => {
    if (pickedKey) inspectorRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [pickedKey]);
  useEffect(() => {
    if (p.searchFocus > 0) searchRef.current?.focus();
  }, [p.searchFocus]);

  useEffect(() => {
    if (train === PRIMARY) return;
    const ctl = new AbortController();
    setOther({ state: "loading" });
    fetchTrain(train, p.serviceDate, ctl.signal)
      .then((r) => setOther({ state: "ok", detail: r.data, origin: r.origin, reason: r.fallbackReason }))
      .catch((e) => {
        if (ctl.signal.aborted) return;
        setOther({
          state: "error",
          message: e instanceof NotFoundError ? `${train} does not run on ${p.serviceDate}: ${e.message}` : String(e instanceof Error ? e.message : e),
        });
      });
    return () => ctl.abort();
  }, [train, p.serviceDate]);

  const primary = train === PRIMARY;
  const detail = primary ? p.detail : other.state === "ok" ? other.detail : null;
  const origin = primary ? p.origin : other.state === "ok" ? other.origin : null;
  const reason = primary ? p.fallbackReason : other.state === "ok" ? other.reason : undefined;
  const loading = primary ? p.loading : other.state === "loading";
  const schedule = detail?.schedule;
  const key = schedule?.trip_key;
  const linkedCount = schedule?.stops.filter((s) => s.segment_id).length ?? 0;

  // Bring the Brazi–Buftea stretch into view inside the timeline box (never scroll the search away).
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(".stop.anchor");
    if (list && row) list.scrollTop = Math.max(0, row.offsetTop - 80);
  }, [schedule]);

  return (
    <div className="tab-body">
      <div className="train-picker" role="radiogroup" aria-label="Anchor train">
        {trains.map(([n, c]) => (
          <button key={n} type="button" role="radio" aria-checked={train === n} className={train === n ? "on" : ""} onClick={() => setTrain(n)}>
            <span className="tp-n">{n}</span>
            <span className="tp-c num">{c}</span>
          </button>
        ))}
      </div>

      <TrainSearch ref={searchRef} trains={p.fleetTrains} selectedKey={pickedKey} onPick={p.onPickTrain} atLabel={p.fleetAtLabel} />

      {p.selectedTrain && (
        <TrainInspector
          ref={inspectorRef}
          train={p.selectedTrain}
          ttl={p.selectedTtl}
          following={p.following}
          thermal={p.thermal}
          onFollow={(on) => p.onFollowTrain(p.selectedTrain!, on)}
          onSimulate={() => p.onSimulateTrain(p.selectedTrain!)}
          onInspectSegment={p.onInspectSegment}
          onClose={p.onCloseTrain}
        />
      )}

      <div className="rt-section">Flagship timetable · official CFR XML</div>

      <header className="hero">
        <div className="hero-text">
          <h2 className="hero-title">{schedule ? `${schedule.origin} → ${schedule.destination}` : train}</h2>
          <div className="hero-sub">
            {train} · corridor {corridorOf.get(train) ?? "—"} · official CFR timetable
          </div>
        </div>
        <Prov tag="OBSERVED" />
      </header>

      <div className="row-between">
        <label className="field">
          <span>Train circulation date (origin)</span>
          <input type="date" value={p.serviceDate} onChange={(e) => e.target.value && p.onServiceDate(e.target.value)} />
        </label>
        {origin && <SourceChip live={origin === "LIVE_API"} liveLabel="CFR XML · live" fallbackLabel="Offline fixture" reason={reason} />}
      </div>

      {primary && p.notFound && <Callout tone="warn">{p.notFound}</Callout>}
      {!primary && other.state === "error" && <Callout tone="warn">{other.message}</Callout>}
      {key && key.service_date !== p.serviceDate && (
        <Callout tone="warn">
          Showing the offline fixture timetable for <span className="num">{key.service_date}</span>, not{" "}
          <span className="num">{p.serviceDate}</span>.
        </Callout>
      )}
      {schedule && !primary && linkedCount === 0 && (
        <Callout tone="gray" info="Stops link to 100 m corridor segments once P2 delivers this corridor's segments (Step 2B) and P3 re-runs the CFR XML ETL.">
          No stop is linked to a 100 m segment yet: {corridorOf.get(train)} segments are pending.
        </Callout>
      )}
      {loading && <Skeleton lines={8} />}

      {schedule && detail?.latest_telemetry && (
        <div className={`telem-banner ${detail.latest_telemetry.provenance === "HYPOTHETICAL" ? "is-hypo" : "is-live"}`} role="status">
          <div className="telem-head">
            <span className="telem-title">
              <span className="dot" aria-hidden="true" />
              {detail.latest_telemetry.source_type === "DEMO_REPLAY"
                ? "Live Demo Replay (App 2 → App 1)"
                : `Live Passenger Telemetry · ${detail.latest_telemetry.confidence_class}`}
            </span>
            <Prov tag={detail.latest_telemetry.provenance} />
          </div>
          <div className="telem-sub num">
            Segment <b>{detail.latest_telemetry.segment_id}</b> · +{Math.round(detail.latest_telemetry.progress_m)} m · age{" "}
            {detail.latest_telemetry.observation_age_sec}s / 120s GDPR TTL
          </div>
        </div>
      )}

      {schedule && (
        <>
          <ol className="timeline is-boxed" ref={listRef}>
            {schedule.stops.map((s, i) => {
              const inAnchor = primary && p.anchor !== null && i >= p.anchor[0] && i <= p.anchor[1];
              const stopping = s.stop_type !== "PASS" && s.stop_type !== "TECHNICAL";
              const off = stopDayOffset(s);
              const selected = s.segment_id !== null && s.segment_id === p.selectedSegmentId;
              const time = s.arrival_local ?? s.departure_local ?? "—";
              const dwell = s.arrival_local && s.departure_local && s.arrival_local !== s.departure_local ? s.departure_local : null;
              const content = (
                <>
                  <span className="stop-time num">
                    <span className="t-main">
                      {time}
                      {off > 0 && (
                        <span className="dayoff" title={`${addDays(key!.service_date, off)} (+${off} day after origin date)`}>
                          +{off}d
                        </span>
                      )}
                    </span>
                    {dwell && <span className="stop-dep">dep {dwell}</span>}
                  </span>
                  <span className="stop-rail" aria-hidden="true">
                    <span className={`stop-mark ${stopping ? "mark-stop" : "mark-pass"}`} />
                  </span>
                  <span className="stop-main">
                    <span className="stop-name">{s.station_name}</span>
                    <span className="stop-meta">
                      <span className={`type type-${(s.stop_type ?? "na").toLowerCase()}`}>{s.stop_type ? TYPE_LABEL[s.stop_type] : "—"}</span>
                      {s.official_cfr_km !== null && <span className="num">CFR km Σ {s.official_cfr_km.toFixed(1)}</span>}
                      {s.segment_id ? <span className="num link-hint">{s.segment_id.replace(/^M\d+_SEG_/, "#")} on map</span> : null}
                    </span>
                  </span>
                </>
              );
              return (
                <li key={`${s.station_name}-${i}`} className={`stop ${inAnchor ? "anchor" : ""} ${selected ? "selected" : ""} ${s.segment_id ? "linked" : ""}`}>
                  {s.segment_id ? (
                    <button type="button" className="stop-btn" onClick={() => p.onStop(s.segment_id!)} title="Fly to segment and inspect">
                      {content}
                    </button>
                  ) : (
                    <div className="stop-btn">{content}</div>
                  )}
                </li>
              );
            })}
          </ol>
          <p className="muted small">
            {primary && (
              <>
                <span className="anchor-key" /> Brazi–Buftea stretch ·{" "}
              </>
            )}
            CFR km Σ = official cumulative distance from origin · <span className="dayoff">+1d</span> = day after the origin
            date · {key!.operator}, edition <code>{key!.schedule_edition}</code>, data.gov.ro ({schedule.source_license}).
            {primary && (
              <>
                {" "}
                Telemetry:{" "}
                {detail?.latest_telemetry ? (
                  <>
                    {detail.latest_telemetry.source_type} <Prov tag={detail.latest_telemetry.provenance} />
                  </>
                ) : (
                  "none yet"
                )}
              </>
            )}
          </p>
        </>
      )}
    </div>
  );
}
