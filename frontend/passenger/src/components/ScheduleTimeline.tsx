import { Calendar, CheckCircle2, FileText, MapPin } from "lucide-react";
import type { TrainSchedule } from "../types/contracts";

interface ScheduleTimelineProps {
  schedule: TrainSchedule;
  activeSegmentId: string;
}

export function ScheduleTimeline({ schedule, activeSegmentId }: ScheduleTimelineProps) {
  return (
    <section className="schedule-card" aria-label="Official train schedule">
      <div className="card-header-row">
        <div className="card-title-group">
          <FileText size={18} />
          <div>
            <h2>
              {schedule.trip_key.train_number} Official Timetable
            </h2>
            <p className="card-subtitle">
              {schedule.trip_key.operator} · Corridor {schedule.corridor_id} ({schedule.origin} →{" "}
              {schedule.destination})
            </p>
          </div>
        </div>
        <span className="pill pill--prov-emerald">{schedule.provenance}</span>
      </div>

      <div className="schedule-meta-chips">
        <span className="meta-chip">
          <Calendar size={12} />
          <span>
            Train Circulation Date: <strong>{schedule.trip_key.service_date}</strong>
          </span>
        </span>
        <span className="meta-chip">
          <span>
            License: <strong>{schedule.source_license}</strong>
          </span>
        </span>
        <span className="meta-chip">
          <span>
            Edition: <code>{schedule.trip_key.schedule_edition}</code>
          </span>
        </span>
      </div>

      <ol className="timeline-list">
        {schedule.stops.map((stop, idx) => {
          const isOrigin = idx === 0;
          const isDest = idx === schedule.stops.length - 1;
          const isActiveSegment =
            stop.segment_id !== null && stop.segment_id === activeSegmentId;

          return (
            <li
              key={`${stop.station_name}-${idx}`}
              className={`timeline-item ${isActiveSegment ? "timeline-item--active" : ""}`}
            >
              <div className="timeline-rail" aria-hidden="true">
                <span
                  className={`timeline-dot ${
                    isActiveSegment
                      ? "timeline-dot--active"
                      : isOrigin || isDest
                        ? "timeline-dot--terminal"
                        : ""
                  }`}
                />
                {!isDest && <span className="timeline-line" />}
              </div>

              <div className="timeline-content">
                <div className="timeline-row-top">
                  <div className="timeline-station-wrap">
                    <strong className="timeline-station">{stop.station_name}</strong>
                    {isActiveSegment && (
                      <span className="active-stop-tag">
                        <MapPin size={11} />
                        <span>Active area</span>
                      </span>
                    )}
                  </div>
                  <div className="timeline-times">
                    {stop.arrival_local && (
                      <span className="time-badge">
                        Arr <strong>{stop.arrival_local}</strong>
                      </span>
                    )}
                    {stop.departure_local && (
                      <span className="time-badge time-badge--dep">
                        Dep <strong>{stop.departure_local}</strong>
                      </span>
                    )}
                  </div>
                </div>

                <div className="timeline-row-sub">
                  <span>
                    Official CFR km:{" "}
                    <strong>
                      {stop.official_cfr_km !== null ? `km ${stop.official_cfr_km.toFixed(1)}` : "—"}
                    </strong>
                  </span>
                  {stop.segment_id && (
                    <span className="segment-code">Segment: {stop.segment_id}</span>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>

      <footer className="schedule-footer">
        <CheckCircle2 size={14} />
        <span>
          Source: Official <code>data.gov.ro</code> CFR Călători 2025–2026 XML (
          {schedule.source_license}). Works at 0 GPS users; no satellite or operational speed
          commands are issued here.
        </span>
      </footer>
    </section>
  );
}
