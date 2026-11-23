import { useEffect, useRef } from "react";
import { addDays, stopDayOffset } from "../lib/schedule";
import type { InternalTrainDetail, TrainScheduleStop } from "../types/contracts";
import { ProvenanceBadge } from "./Badges";

interface SchedulePanelProps {
  detail: InternalTrainDetail | null;
  notFound: string | null;
  serviceDate: string;
  onServiceDateChange: (d: string) => void;
  anchor: [number, number] | null;
  selectedSegmentId: string | null;
  onSelectSegment: (id: string) => void;
}

const STOP_LABEL: Record<string, string> = {
  ORIGIN: "Origin",
  COMMERCIAL: "Stop",
  PASS: "Pass",
  TECHNICAL: "Tech",
  DESTINATION: "Dest.",
};

function timeCell(time: string | null, offset: number | null | undefined) {
  if (!time) return <span className="muted">—</span>;
  return (
    <>
      {time}
      {offset ? <sup className="dayoff" title={`+${offset} day after origin service date`}>+{offset}</sup> : null}
    </>
  );
}

export function SchedulePanel({
  detail,
  notFound,
  serviceDate,
  onServiceDateChange,
  anchor,
  selectedSegmentId,
  onSelectSegment,
}: SchedulePanelProps) {
  const schedule = detail?.schedule;
  const key = schedule?.trip_key;
  const wrapRef = useRef<HTMLDivElement | null>(null);

  // Bring the Brazi–Buftea anchor rows into view inside the table (not the page).
  useEffect(() => {
    const wrap = wrapRef.current;
    const row = wrap?.querySelector<HTMLTableRowElement>("tr.anchor");
    if (wrap && row) wrap.scrollTop = Math.max(0, row.offsetTop - 60);
  }, [schedule]);

  return (
    <section className="card" aria-labelledby="sched-title">
      <header className="card-head">
        <div>
          <h2 id="sched-title">{key?.train_number ?? "IRN 473"} official timetable</h2>
          {schedule && (
            <p className="muted">
              {key!.operator} · {schedule.origin} → {schedule.destination} · {key!.direction}
            </p>
          )}
        </div>
        <ProvenanceBadge tag="OBSERVED" />
      </header>

      <label className="field">
        <span>Train circulation date (origin)</span>
        <input
          type="date"
          value={serviceDate}
          onChange={(e) => e.target.value && onServiceDateChange(e.target.value)}
        />
      </label>

      {notFound && <p className="warn">⚠ {notFound}</p>}
      {key && key.service_date !== serviceDate && (
        <p className="warn">
          ⚠ Showing the offline fixture timetable for {key.service_date}, not the requested{" "}
          {serviceDate}.
        </p>
      )}

      {schedule && (
        <>
          <p className="muted small">
            Showing service date <strong>{key!.service_date}</strong> · edition{" "}
            <code>{key!.schedule_edition}</code> · source data.gov.ro CFR Călători XML (
            {schedule.source_license})
          </p>
          <div className="table-wrap" ref={wrapRef}>
            <table className="sched">
              <thead>
                <tr>
                  <th scope="col">Station</th>
                  <th scope="col">Type</th>
                  <th scope="col">Arr.</th>
                  <th scope="col">Dep.</th>
                  <th scope="col" title="Official CFR XML cumulative route distance from the train's origin (not OSM chainage)">
                    CFR km<sup>Σ</sup>
                  </th>
                  <th scope="col">Segment</th>
                </tr>
              </thead>
              <tbody>
                {schedule.stops.map((s: TrainScheduleStop, i) => {
                  const inAnchor = anchor !== null && i >= anchor[0] && i <= anchor[1];
                  const selected = s.segment_id !== null && s.segment_id === selectedSegmentId;
                  const date = addDays(key!.service_date, stopDayOffset(s));
                  return (
                    <tr
                      key={`${s.station_name}-${i}`}
                      className={[inAnchor ? "anchor" : "", selected ? "selected" : ""].join(" ")}
                      title={`Local calendar date at this stop: ${date}`}
                    >
                      <th scope="row">{s.station_name}</th>
                      <td>{s.stop_type ? STOP_LABEL[s.stop_type] : "—"}</td>
                      <td>{timeCell(s.arrival_local, s.arrival_day_offset)}</td>
                      <td>{timeCell(s.departure_local, s.departure_day_offset)}</td>
                      <td className="num">{s.official_cfr_km !== null ? s.official_cfr_km.toFixed(1) : "—"}</td>
                      <td>
                        {s.segment_id ? (
                          <button type="button" className="link" onClick={() => onSelectSegment(s.segment_id!)}>
                            {s.segment_id.replace("M300_SEG_", "#")}
                          </button>
                        ) : (
                          <span className="muted">off M300</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted small">
            <span className="anchor-key" /> Brazi – Buftea anchor stretch. CFR km<sup>Σ</sup> = official
            cumulative distance from the train's origin. <sup className="dayoff">+1</sup> = day after
            origin date. Latest telemetry:{" "}
            {detail?.latest_telemetry ? (
              <>
                {detail.latest_telemetry.source_type} · {detail.latest_telemetry.confidence_class}{" "}
                <ProvenanceBadge tag={detail.latest_telemetry.provenance} />
              </>
            ) : (
              "none (aggregation bridge pending)"
            )}
          </p>
        </>
      )}
    </section>
  );
}
