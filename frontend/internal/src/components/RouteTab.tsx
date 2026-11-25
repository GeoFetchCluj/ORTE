import { useEffect, useRef } from "react";
import type { DataOrigin } from "../api/client";
import { addDays, stopDayOffset } from "../lib/schedule";
import type { InternalTrainDetail } from "../types/contracts";
import { Callout, Prov, Skeleton, SourceChip } from "./ui";

interface RouteTabProps {
  loading: boolean;
  detail: InternalTrainDetail | null;
  origin: DataOrigin | null;
  fallbackReason?: string;
  notFound: string | null;
  serviceDate: string;
  onServiceDate: (d: string) => void;
  anchor: [number, number] | null;
  selectedSegmentId: string | null;
  onStop: (segmentId: string) => void;
}

const TYPE_LABEL: Record<string, string> = {
  ORIGIN: "Origin",
  COMMERCIAL: "Stop",
  PASS: "Pass",
  TECHNICAL: "Tech",
  DESTINATION: "Terminus",
};

export function RouteTab(p: RouteTabProps) {
  const listRef = useRef<HTMLOListElement | null>(null);
  const schedule = p.detail?.schedule;
  const key = schedule?.trip_key;

  // Bring the Brazi–Buftea stretch into view inside the timeline (not the page).
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(".stop.anchor");
    const scroller = list?.closest<HTMLElement>(".drawer-body");
    if (row && scroller) scroller.scrollTop = Math.max(0, row.offsetTop - 160);
  }, [schedule]);

  return (
    <div className="tab-body">
      <header className="hero">
        <div>
          <div className="hero-id">{key?.train_number ?? "IRN 473"}</div>
          <div className="hero-route">{schedule ? `${schedule.origin} → ${schedule.destination}` : "Official timetable"}</div>
        </div>
        <Prov tag="OBSERVED" />
      </header>

      <div className="row-between">
        <label className="field">
          <span>Train circulation date (origin)</span>
          <input type="date" value={p.serviceDate} onChange={(e) => e.target.value && p.onServiceDate(e.target.value)} />
        </label>
        {p.origin && (
          <SourceChip live={p.origin === "LIVE_API"} liveLabel="CFR XML · :8001" fallbackLabel="Offline fixture" reason={p.fallbackReason} />
        )}
      </div>

      {p.notFound && <Callout tone="warn">{p.notFound}</Callout>}
      {key && key.service_date !== p.serviceDate && (
        <Callout tone="warn">
          Showing the offline fixture timetable for <span className="num">{key.service_date}</span>, not{" "}
          <span className="num">{p.serviceDate}</span>.
        </Callout>
      )}
      {p.loading && <Skeleton lines={8} />}

      {schedule && (
        <>
          <p className="muted small">
            {key!.operator} · {key!.direction} · edition <code>{key!.schedule_edition}</code> · data.gov.ro CFR XML (
            {schedule.source_license})
          </p>
          <ol className="timeline" ref={listRef}>
            {schedule.stops.map((s, i) => {
              const inAnchor = p.anchor !== null && i >= p.anchor[0] && i <= p.anchor[1];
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
                      {s.official_cfr_km !== null && <span className="num">km Σ {s.official_cfr_km.toFixed(1)}</span>}
                      {s.segment_id ? <span className="num link-hint">{s.segment_id.replace("M300_SEG_", "#")} →</span> : <span className="muted">off M300</span>}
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
            <span className="anchor-key" /> Brazi–Buftea stretch · km Σ = official cumulative distance from the train's origin ·{" "}
            <span className="dayoff">+1d</span> = day after origin date. Telemetry:{" "}
            {p.detail?.latest_telemetry ? (
              <>
                {p.detail.latest_telemetry.source_type} <Prov tag={p.detail.latest_telemetry.provenance} />
              </>
            ) : (
              "none yet (bridge pending)"
            )}
          </p>
        </>
      )}
    </div>
  );
}
