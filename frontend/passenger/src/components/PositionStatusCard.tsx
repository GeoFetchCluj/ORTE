import { useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Clock,
  FlaskConical,
  Navigation,
  Radio,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import {
  CONFIDENCE_META,
  PROVENANCE_META,
  SOURCE_TYPE_META,
  STALENESS_EXPIRY_SEC,
  buildPassengerHeadline,
  formatAgeSeconds,
  type ResolvedTelemetryState,
} from "../services/telemetryLogic";
import type {
  ApiConnectionMode,
  InfoferTrainSnapshot,
  RailSegment,
  TrainSchedule,
} from "../types/contracts";

interface PositionStatusCardProps {
  schedule: TrainSchedule;
  segments: RailSegment[];
  resolved: ResolvedTelemetryState;
  infoferSnapshot: InfoferTrainSnapshot | null;
  apiMode: ApiConnectionMode;
  isSharingGps: boolean;
  onRequestShareGps: () => void;
  onTryDemoReplay: () => void;
  onExitDemo: () => void;
}

export function PositionStatusCard({
  schedule,
  segments,
  resolved,
  infoferSnapshot,
  apiMode,
  isSharingGps,
  onRequestShareGps,
  onTryDemoReplay,
  onExitDemo,
}: PositionStatusCardProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);

  const { effective, effectiveAgeSec, remainingFreshSec, isStaleExpired, revertedFromSource } =
    resolved;
  const sourceMeta = SOURCE_TYPE_META[effective.source_type];
  const provMeta = PROVENANCE_META[effective.provenance];
  const confMeta = CONFIDENCE_META[effective.confidence_class];

  const { headline, subline } = buildPassengerHeadline(
    resolved,
    schedule,
    segments,
    infoferSnapshot
  );

  const isVolatileGps =
    effective.source_type === "GPS_AGGREGATED" || effective.source_type === "DEMO_REPLAY";
  const isHypothetical = effective.provenance === "HYPOTHETICAL";
  const freshnessPct = isVolatileGps
    ? Math.max(0, Math.min(100, (remainingFreshSec / STALENESS_EXPIRY_SEC) * 100))
    : 100;

  return (
    <section
      className={`hero-card ${isHypothetical ? "hero-card--hypothetical" : ""}`}
      aria-label="Live train status"
    >
      {/* Unmistakable HYPOTHETICAL Demo Replay banner when active */}
      {isHypothetical && (
        <div className="hero-demo-strip" role="status">
          <div className="hero-demo-strip-copy">
            <Sparkles size={14} aria-hidden="true" />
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
          <AlertTriangle size={14} aria-hidden="true" />
          <span>
            <strong>120 s auto-expiry:</strong> <code>{revertedFromSource}</code> expired and
            reverted to <strong>{sourceMeta.consumerLabel}</strong>.
          </span>
        </div>
      )}

      {/* Top identity row: IRN 473 badge + Brașov -> București Nord */}
      <div className="hero-identity-row">
        <span className="train-badge">{schedule.trip_key.train_number}</span>
        <div className="route-copy">
          <h2 className="route-title">Brașov → București Nord</h2>
          {schedule.origin && !schedule.origin.toLowerCase().includes("bra") && (
            <span className="route-origin-note">
              International service from {schedule.origin} · {schedule.trip_key.operator}
            </span>
          )}
        </div>
      </div>

      {/* Plain-English 3-second clarity headline */}
      <div className="hero-status-block">
        <p className="hero-headline">{headline}</p>
        <p className="hero-subline">{subline}</p>
      </div>

      {/* Crisp semantic pills */}
      <div className="hero-pills" aria-label="Data source and provenance">
        <span className={`pill pill--${sourceMeta.tone}`}>
          <Radio size={11} aria-hidden="true" />
          <span>{sourceMeta.consumerLabel}</span>
        </span>
        <span className={`pill pill--prov-${provMeta.tone}`}>
          <span>{provMeta.label}</span>
        </span>
        {(isVolatileGps || effective.confidence_class !== "NONE") && (
          <span className={`pill pill--conf-${confMeta.tone}`}>
            <span>{confMeta.consumerLabel}</span>
          </span>
        )}
      </div>

      {/* Live 120 s freshness countdown bar when GPS or Demo Replay is active */}
      {isVolatileGps && (
        <div className="freshness-inline">
          <div className="freshness-inline-top">
            <span className="freshness-age">
              <Clock size={12} aria-hidden="true" />
              <span>{formatAgeSeconds(effectiveAgeSec)} ago</span>
            </span>
            <span className="freshness-rem">
              Expires in <strong>{remainingFreshSec}s</strong>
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
                    ? "staleness-fill--amber"
                    : "staleness-fill--ok"
              }`}
              style={{ width: `${freshnessPct}%` }}
            />
          </div>
        </div>
      )}

      {/* Primary + Secondary Consumer CTAs */}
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
          <span>{isHypothetical ? "Demo Controls" : "Try Demo Replay"}</span>
        </button>
      </div>

      {/* Progressive Disclosure: Collapsible Data Source & Privacy Details */}
      <div className="details-disclosure">
        <button
          type="button"
          className="details-toggle-btn"
          onClick={() => setDetailsOpen((v) => !v)}
          aria-expanded={detailsOpen}
        >
          <span className="details-toggle-label">
            <ShieldCheck size={14} aria-hidden="true" />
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
                <dt>OSM Segment &amp; Progress</dt>
                <dd className="tabular-nums">
                  <code>{effective.segment_id}</code> · {Math.round(effective.progress_m)} m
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
                  {apiMode === "LIVE_PUBLIC_API" ? "Public API :8002" : "Offline Fixtures"} · RAM-only
                  60 s window / 120 s expiry · Zero stored GPS/IDs · Isolated from Zone 1
                </dd>
              </div>
            </dl>
          </div>
        )}
      </div>
    </section>
  );
}
