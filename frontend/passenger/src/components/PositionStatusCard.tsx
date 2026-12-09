import { useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  ChevronDown,
  ChevronUp,
  Clock,
  FlaskConical,
  Globe2,
  Navigation,
  Radio,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { isDeepCorridor } from "../data/fixtures";
import {
  CONFIDENCE_META,
  PROVENANCE_META,
  SOURCE_TYPE_META,
  STALENESS_EXPIRY_SEC,
  TRAIN_CATEGORY_META,
  buildPassengerHeadline,
  cleanStationName,
  formatAgeSeconds,
  getCorridorRouteSummary,
  getTrainCategoryCode,
  isDemoReplaySupported,
  type ResolvedTelemetryState,
} from "../services/telemetryLogic";
import type {
  ApiConnectionMode,
  InfoferTrainSnapshot,
  PublicLiveRadarTrain,
  RailSegment,
  TrainSchedule,
} from "../types/contracts";

interface PositionStatusCardProps {
  schedule: TrainSchedule;
  segments: RailSegment[];
  resolved: ResolvedTelemetryState;
  infoferSnapshot: InfoferTrainSnapshot | null;
  myTrainRadarPin?: PublicLiveRadarTrain | null;
  apiMode: ApiConnectionMode;
  isSharingGps: boolean;
  onRequestShareGps: () => void;
  onTryDemoReplay: () => void;
  onSwitchToIrn473: () => void;
  onExitDemo: () => void;
}

export function PositionStatusCard({
  schedule,
  segments,
  resolved,
  infoferSnapshot,
  myTrainRadarPin = null,
  apiMode,
  isSharingGps,
  onRequestShareGps,
  onTryDemoReplay,
  onSwitchToIrn473,
  onExitDemo,
}: PositionStatusCardProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);

  const { effective, effectiveAgeSec, remainingFreshSec, isStaleExpired, revertedFromSource } =
    resolved;
  const sourceMeta = SOURCE_TYPE_META[effective.source_type];
  const provMeta = PROVENANCE_META[effective.provenance];
  const confMeta = CONFIDENCE_META[effective.confidence_class];

  const { corridorTitle, originNote } = getCorridorRouteSummary(schedule);
  const { headline, subline } = buildPassengerHeadline(
    resolved,
    schedule,
    segments,
    infoferSnapshot
  );

  const isCorridor = isDeepCorridor(schedule.corridor_id);
  const rankMeta = TRAIN_CATEGORY_META[getTrainCategoryCode(schedule.trip_key.train_number)];
  const isVolatileGps =
    effective.source_type === "GPS_AGGREGATED" || effective.source_type === "DEMO_REPLAY";
  const isHypothetical = effective.provenance === "HYPOTHETICAL";
  const isLowSingle =
    effective.source_type === "GPS_AGGREGATED" && effective.confidence_class === "LOW_SINGLE";
  const isDiscordant =
    effective.source_type === "GPS_AGGREGATED" && effective.confidence_class === "DISCORDANT";
  const supportsDemo = isDemoReplaySupported(schedule.trip_key.train_number);

  // Never show emerald high-confidence styling for LOW_SINGLE or DISCORDANT pings
  const effectiveSourceTone = isLowSingle
    ? "amber"
    : isDiscordant
      ? "rose"
      : sourceMeta.tone;

  const freshnessPct = isVolatileGps
    ? Math.max(0, Math.min(100, (remainingFreshSec / STALENESS_EXPIRY_SEC) * 100))
    : 100;

  return (
    <section
      className={`hero-card ${isHypothetical ? "hero-card--hypothetical" : ""}`}
      aria-label="Live train status"
    >
      {/* Unmistakable HYPOTHETICAL Demo Replay banner (violet #6D28D9) */}
      {isHypothetical && (
        <div className="hero-demo-strip" role="status">
          <div className="hero-demo-strip-copy">
            <Sparkles size={15} aria-hidden="true" />
            <span>
              <strong>HYPOTHETICAL</strong> · Synthetic Demo Replay (not live GPS)
            </span>
          </div>
          <button
            type="button"
            className="hero-demo-exit-btn"
            onClick={onExitDemo}
            aria-label="Exit Demo Replay and return to observed data"
          >
            <X size={14} aria-hidden="true" />
            <span>Exit</span>
          </button>
        </div>
      )}

      {/* Clean 120 s staleness auto-expiry notice */}
      {isStaleExpired && revertedFromSource && (
        <div className="hero-expiry-strip" role="status">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>
            <strong>120 s auto-expiry:</strong> <code>{revertedFromSource}</code> expired and
            reverted to <strong>{sourceMeta.consumerLabel}</strong>.
          </span>
        </div>
      )}

      {/* Top identity row: Train badge + Corridor / All Romania pill + Route */}
      <div className="hero-identity-row">
        <div className="hero-badges-col">
          <span className={`train-badge train-badge--${rankMeta.tone}`}>
            {schedule.trip_key.train_number}
          </span>
          {isCorridor ? (
            <span className="corridor-chip">{schedule.corridor_id}</span>
          ) : (
            <span className="corridor-chip corridor-chip--national">All RO</span>
          )}
        </div>
        <div className="route-copy">
          <h2 className="route-title">{corridorTitle}</h2>
          {originNote && <span className="route-origin-note">{originNote}</span>}
        </div>
      </div>

      {/* Plain-English 3-second clarity headline */}
      <div className="hero-status-block">
        {myTrainRadarPin && myTrainRadarPin.position_source === "TIMETABLE_INTERPOLATED" ? (
          <>
            <p className="hero-headline">
              En route · {cleanStationName(myTrainRadarPin.prev_station)} →{" "}
              {cleanStationName(myTrainRadarPin.next_station)} (
              {Math.round(myTrainRadarPin.leg_progress_pct)}%)
            </p>
            <p className="hero-subline">{subline}</p>
          </>
        ) : (
          <>
            <p className="hero-headline">{headline}</p>
            <p className="hero-subline">{subline}</p>
          </>
        )}
      </div>

      {/* Consistent Provenance & Confidence Pills */}
      <div className="hero-pills" aria-label="Data source and provenance">
        {myTrainRadarPin && myTrainRadarPin.position_source === "TIMETABLE_INTERPOLATED" ? (
          <>
            <span className="pill pill--radar-blue">
              <Radio size={12} aria-hidden="true" />
              <span>Timetable Est.</span>
            </span>
            <span className="pill pill--prov-indigo">
              <span>MODELED</span>
            </span>
          </>
        ) : (
          <>
            <span className={`pill pill--${effectiveSourceTone}`}>
              <Radio size={12} aria-hidden="true" />
              <span>{isLowSingle ? "Your Phone (Local)" : sourceMeta.consumerLabel}</span>
            </span>
            <span className={`pill pill--prov-${provMeta.tone}`}>
              <span>{provMeta.label}</span>
            </span>
            {(isVolatileGps || effective.confidence_class !== "NONE") && (
              <span className={`pill pill--conf-${confMeta.tone}`}>
                <span>{confMeta.consumerLabel}</span>
              </span>
            )}
          </>
        )}
      </div>

      {/* Continuous Timetable Gliding Leg Progress Strip (D-86) */}
      {myTrainRadarPin && myTrainRadarPin.position_source === "TIMETABLE_INTERPOLATED" && (
        <div className="hero-leg-progress">
          <div className="hero-leg-progress-top tabular-nums">
            <span>
              {cleanStationName(myTrainRadarPin.prev_station)} →{" "}
              {cleanStationName(myTrainRadarPin.next_station)}
            </span>
            <strong>{Math.round(myTrainRadarPin.leg_progress_pct)}%</strong>
          </div>
          <div
            className="radar-progress-track"
            role="progressbar"
            aria-valuenow={Math.round(myTrainRadarPin.leg_progress_pct)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Estimated timetable leg progress"
          >
            <div
              className="radar-progress-fill radar-progress-fill--blue"
              style={{
                width: `${Math.max(4, Math.min(100, myTrainRadarPin.leg_progress_pct))}%`,
              }}
            />
          </div>
          {isCorridor && !isSharingGps && (
            <p className="hero-gps-upgrade-hint">
              Tap <strong>Share My Location</strong> below to upgrade to Live Passenger GPS.
            </p>
          )}
        </div>
      )}

      {/* Live 120 s freshness countdown bar when GPS or Demo Replay is active */}
      {isVolatileGps && (
        <div className="freshness-inline">
          <div className="freshness-inline-top">
            <span className="freshness-age">
              <Clock size={13} aria-hidden="true" />
              <span>{formatAgeSeconds(effectiveAgeSec)} ago</span>
            </span>
            <span className="freshness-rem">
              Auto-expires in <strong>{remainingFreshSec} s</strong>
            </span>
          </div>
          <div
            className="staleness-track"
            role="progressbar"
            aria-valuenow={effectiveAgeSec}
            aria-valuemin={0}
            aria-valuemax={STALENESS_EXPIRY_SEC}
            aria-label="Observation freshness towards 120 second expiry"
          >
            <div
              className={`staleness-fill ${
                remainingFreshSec <= 25
                  ? "staleness-fill--danger"
                  : isHypothetical
                    ? "staleness-fill--violet"
                    : isLowSingle
                      ? "staleness-fill--amber"
                      : "staleness-fill--emerald"
              }`}
              style={{ width: `${freshnessPct}%` }}
            />
          </div>
        </div>
      )}

      {/* Primary + Secondary Consumer CTAs (Strict Deep-Corridor GPS Scoping per D-81) */}
      {isCorridor ? (
        <div className="hero-actions">
          {!isSharingGps ? (
            <button type="button" className="btn-hero-primary" onClick={onRequestShareGps}>
              <Navigation size={16} aria-hidden="true" />
              <span>Share My Location (Optional)</span>
            </button>
          ) : (
            <div className="hero-sharing-chip" role="status">
              <span className="live-dot-pulse" aria-hidden="true" />
              <span>Location sharing active — stop anytime below</span>
            </div>
          )}

          <button type="button" className="btn-hero-secondary" onClick={onTryDemoReplay}>
            <FlaskConical size={16} aria-hidden="true" />
            <span>
              {isHypothetical
                ? "Demo Controls"
                : supportsDemo
                  ? "Try Demo Replay"
                  : "Run M300 Demo (IRN 473)"}
            </span>
          </button>
        </div>
      ) : (
        <div className="non-corridor-banner" role="status">
          <div className="non-corridor-banner-head">
            <Globe2 size={16} aria-hidden="true" />
            <p className="non-corridor-banner-copy">
              <strong>Official CFR Schedule</strong> · Voluntary GPS crowdsourcing &amp; Demo Replay
              are enabled on deep corridors <strong>M300, M800 &amp; M500</strong>.
            </p>
          </div>
          <button
            type="button"
            className="btn-hero-secondary"
            onClick={onSwitchToIrn473}
          >
            <ArrowRightLeft size={15} aria-hidden="true" />
            <span>Switch to IRN 473</span>
          </button>
        </div>
      )}

      {/* Progressive Disclosure: Collapsible Data Source & Privacy Details */}
      <div className="details-disclosure">
        <button
          type="button"
          className="details-toggle-btn"
          onClick={() => setDetailsOpen((v) => !v)}
          aria-expanded={detailsOpen}
        >
          <span className="details-toggle-label">
            <ShieldCheck size={15} aria-hidden="true" />
            <span>Data Source &amp; Privacy Details</span>
          </span>
          {detailsOpen ? (
            <ChevronUp size={16} aria-hidden="true" />
          ) : (
            <ChevronDown size={16} aria-hidden="true" />
          )}
        </button>

        {detailsOpen && (
          <div className="details-drawer-body">
            <dl className="tech-meta-grid">
              <div className="tech-meta-row">
                <dt>Source Type</dt>
                <dd>
                  <code>{effective.source_type}</code>
                </dd>
              </div>
              <div className="tech-meta-row">
                <dt>Provenance</dt>
                <dd>
                  <code>{effective.provenance}</code>
                </dd>
              </div>
              <div className="tech-meta-row">
                <dt>Confidence Class</dt>
                <dd>
                  <code>{effective.confidence_class}</code> ({confMeta.label})
                </dd>
              </div>
              <div className="tech-meta-row">
                <dt>Observation Age</dt>
                <dd className="tabular-nums">
                  <strong>{effectiveAgeSec} s</strong> (auto-reverts after{" "}
                  {STALENESS_EXPIRY_SEC} s)
                </dd>
              </div>
              <div className="tech-meta-row">
                <dt>Window Start (UTC)</dt>
                <dd className="tabular-nums">
                  <code>{effective.window_start_utc}</code>
                </dd>
              </div>
              <div className="tech-meta-row">
                <dt>{isCorridor ? "OSM Segment & Progress" : "Route Scope"}</dt>
                <dd className="tabular-nums">
                  {isCorridor ? (
                    <>
                      <code>{effective.segment_id}</code> · {Math.round(effective.progress_m)} m
                    </>
                  ) : (
                    <>Official All-Romania CFR stops ({schedule.stops.length} stations)</>
                  )}
                </dd>
              </div>
              <div className="tech-meta-row">
                <dt>Train Circulation Date</dt>
                <dd className="tabular-nums">
                  <strong>{schedule.trip_key.service_date}</strong> (separate from EO dates)
                </dd>
              </div>
              <div className="tech-meta-row">
                <dt>Schedule Edition &amp; License</dt>
                <dd>
                  <code>{schedule.trip_key.schedule_edition}</code> ·{" "}
                  <code>{schedule.source_license}</code>
                </dd>
              </div>
              <div className="tech-meta-row">
                <dt>Infofer Server Snapshot</dt>
                <dd>
                  {infoferSnapshot ? (
                    <>
                      <code>{infoferSnapshot.source_type}</code> · {infoferSnapshot.last_station}
                      {infoferSnapshot.delay_min !== null
                        ? ` (${infoferSnapshot.delay_min === 0 ? "on time" : `+${infoferSnapshot.delay_min} min`})`
                        : ""}
                    </>
                  ) : (
                    "None cached (serving Official Schedule)"
                  )}
                </dd>
              </div>
              <div className="tech-meta-row">
                <dt>Zone 2 Privacy &amp; Isolation</dt>
                <dd>
                  {apiMode === "LIVE_PUBLIC_API" ? "Public API :8002" : "Offline Official Snapshots"}{" "}
                  · RAM-only 60 s window / 120 s expiry · Zero stored GPS or device IDs · Strictly
                  isolated Public Zone 2
                </dd>
              </div>
            </dl>
          </div>
        )}
      </div>
    </section>
  );
}
