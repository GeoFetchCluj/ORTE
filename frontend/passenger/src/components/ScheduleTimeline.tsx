import { useEffect, useMemo, useState } from "react";
import { Calendar, CheckCircle2, MapPin } from "lucide-react";
import { isDeepCorridor } from "../data/fixtures";
import { cleanStationName, isBraziBufteaHotspot } from "../services/telemetryLogic";
import type { TrainSchedule } from "../types/contracts";

interface ScheduleTimelineProps {
  schedule: TrainSchedule;
  activeSegmentId: string;
}

export function ScheduleTimeline({ schedule, activeSegmentId }: ScheduleTimelineProps) {
  const isCorridor = isDeepCorridor(schedule.corridor_id);
  const corridorPrefix = `${schedule.corridor_id}_SEG_`;
  const corridorStops = useMemo(
    () =>
      isCorridor
        ? schedule.stops.filter(
            (stop) => stop.segment_id !== null && stop.segment_id.startsWith(corridorPrefix)
          )
        : [],
    [corridorPrefix, isCorridor, schedule.stops]
  );
  const hasExtendedRoute =
    corridorStops.length > 0 && corridorStops.length < schedule.stops.length;

  const [scope, setScope] = useState<"corridor" | "full">(
    hasExtendedRoute ? "corridor" : "full"
  );

  // Reset scope cleanly whenever the user switches corridor / train
  useEffect(() => {
    setScope(hasExtendedRoute ? "corridor" : "full");
  }, [hasExtendedRoute, schedule.corridor_id, schedule.trip_key.train_number]);

  const visibleStops =
    scope === "corridor" && hasExtendedRoute ? corridorStops : schedule.stops;

  return (
    <section className="timetable-section" aria-label="Official train timetable">
      <div className="surface-card timetable-header-card">
        <div className="timetable-header-top">
          <div>
            <div className="timetable-title-row">
              <span className="train-badge train-badge--sm">
                {schedule.trip_key.train_number}
              </span>
              <span
                className={`corridor-chip corridor-chip--sm ${
                  !isCorridor ? "corridor-chip--national" : ""
                }`}
              >
                {isCorridor ? schedule.corridor_id : "All Romania"}
              </span>
              <h2 className="section-title">Official Timetable</h2>
            </div>
            <p className="section-subtitle">
              {schedule.trip_key.operator} · {cleanStationName(schedule.origin)} →{" "}
              {cleanStationName(schedule.destination)}
            </p>
          </div>
          <span className="pill pill--prov-teal">{schedule.provenance}</span>
        </div>

        <div className="timetable-meta-row">
          <span className="meta-tag tabular-nums">
            <Calendar size={12} aria-hidden="true" />
            <span>Train date: {schedule.trip_key.service_date}</span>
          </span>
          <span className="meta-tag">
            <span>{schedule.source_license}</span>
          </span>
          <span className="meta-tag">
            <span>
              {isCorridor
                ? `${corridorStops.length} linked ${schedule.corridor_id} stops`
                : `${schedule.stops.length} official stops`}
            </span>
          </span>
        </div>

        {hasExtendedRoute && (
          <div className="segmented-control" role="tablist" aria-label="Timetable route scope">
            <button
              type="button"
              role="tab"
              aria-selected={scope === "corridor"}
              className={`segmented-btn ${scope === "corridor" ? "segmented-btn--active" : ""}`}
              onClick={() => setScope("corridor")}
            >
              {schedule.corridor_id} Corridor ({corridorStops.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === "full"}
              className={`segmented-btn ${scope === "full" ? "segmented-btn--active" : ""}`}
              onClick={() => setScope("full")}
            >
              Full Route ({schedule.stops.length})
            </button>
          </div>
        )}
      </div>

      {/* Swiss-Rail / SBB Mobile Connected Vertical Station Line */}
      <div className="surface-card timetable-list-card">
        <div className="timetable-legend">
          <span className="legend-item">
            <span className="legend-dot legend-dot--solid" aria-hidden="true" />
            <span>Stop</span>
          </span>
          <span className="legend-item">
            <span className="legend-dot legend-dot--hollow" aria-hidden="true" />
            <span>Pass</span>
          </span>
          {schedule.corridor_id === "M300" && (
            <span className="legend-item">
              <span className="legend-dot legend-dot--hotspot" aria-hidden="true" />
              <span>Brazi–Buftea</span>
            </span>
          )}
        </div>

        <ol className="swiss-timeline">
          {visibleStops.map((stop, idx) => {
            const isFirst = idx === 0;
            const isLast = idx === visibleStops.length - 1;
            const isPass = stop.stop_type === "PASS";
            const isTerminal =
              stop.stop_type === "ORIGIN" ||
              stop.stop_type === "DESTINATION" ||
              (scope === "full" && (isFirst || isLast));
            const isHotspot =
              schedule.corridor_id === "M300" && isBraziBufteaHotspot(stop.segment_id);
            const isActiveSegment =
              stop.segment_id !== null && stop.segment_id === activeSegmentId;

            const primaryTime = stop.departure_local ?? stop.arrival_local;
            const primaryOffset = stop.departure_day_offset ?? stop.arrival_day_offset;
            const hasDualTimes =
              !isPass &&
              stop.arrival_local !== null &&
              stop.departure_local !== null &&
              stop.arrival_local !== stop.departure_local;

            return (
              <li
                key={`${stop.station_name}-${idx}`}
                className={[
                  "swiss-stop",
                  isPass ? "swiss-stop--pass" : "",
                  isHotspot ? "swiss-stop--hotspot" : "",
                  isActiveSegment ? "swiss-stop--active" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                {/* Left time column (tabular-nums) */}
                <div className="swiss-time-col tabular-nums">
                  {hasDualTimes ? (
                    <>
                      <span className="swiss-time-arr">{stop.arrival_local}</span>
                      <span className="swiss-time-dep">{stop.departure_local}</span>
                    </>
                  ) : (
                    <span className={`swiss-time-main ${isPass ? "swiss-time-main--pass" : ""}`}>
                      {primaryTime ?? "—"}
                    </span>
                  )}
                  {primaryOffset !== undefined && primaryOffset !== null && primaryOffset > 0 && (
                    <span className="day-offset-tag">+{primaryOffset}d</span>
                  )}
                </div>

                {/* Vertical track & dot */}
                <div className="swiss-rail" aria-hidden="true">
                  {!isFirst && (
                    <span
                      className={`swiss-line swiss-line--top ${
                        isHotspot ? "swiss-line--hotspot" : ""
                      }`}
                    />
                  )}
                  <span
                    className={[
                      "swiss-dot",
                      isActiveSegment
                        ? "swiss-dot--active"
                        : isTerminal
                          ? "swiss-dot--terminal"
                          : isPass
                            ? "swiss-dot--pass"
                            : "swiss-dot--commercial",
                      isHotspot && !isActiveSegment ? "swiss-dot--hotspot" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  />
                  {!isLast && (
                    <span
                      className={`swiss-line swiss-line--bottom ${
                        isHotspot ? "swiss-line--hotspot" : ""
                      }`}
                    />
                  )}
                </div>

                {/* Station info column */}
                <div className="swiss-info-col">
                  <div className="swiss-station-row">
                    <span
                      className={`swiss-station-name ${
                        isPass ? "swiss-station-name--pass" : ""
                      }`}
                    >
                      {stop.station_name}
                    </span>

                    <div className="swiss-chips">
                      {isPass && <span className="chip-pass">PASS</span>}
                      {isActiveSegment && (
                        <span className="chip-live-here">
                          <MapPin size={11} aria-hidden="true" />
                          <span>Here</span>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="swiss-meta-sub tabular-nums">
                    <span>
                      CFR{" "}
                      {stop.official_cfr_km !== null
                        ? `km ${stop.official_cfr_km.toFixed(1)}`
                        : "—"}
                    </span>
                    {stop.segment_id && (
                      <>
                        <span aria-hidden="true">·</span>
                        <code className="seg-code-inline">{stop.segment_id}</code>
                      </>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>

        <footer className="timetable-footnote">
          <CheckCircle2 size={15} aria-hidden="true" />
          <span>
            Official <code>data.gov.ro</code> CFR Călători 2025–2026 XML ({schedule.source_license}
            ). CFR km (cumulative from origin) is kept separate from OSM segment IDs.
          </span>
        </footer>
      </div>
    </section>
  );
}
