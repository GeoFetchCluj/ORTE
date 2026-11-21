import {
  AlertTriangle,
  Clock,
  Info,
  Navigation,
  Radio,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import {
  CONFIDENCE_META,
  PROVENANCE_META,
  SOURCE_TYPE_META,
  STALENESS_EXPIRY_SEC,
  formatAgeSeconds,
  type ResolvedTelemetryState,
} from "../services/telemetryLogic";
import type { InfoferTrainSnapshot } from "../types/contracts";

interface PositionStatusCardProps {
  resolved: ResolvedTelemetryState;
  infoferSnapshot: InfoferTrainSnapshot;
  isSharingGps: boolean;
  onRequestShareGps: () => void;
}

export function PositionStatusCard({
  resolved,
  infoferSnapshot,
  isSharingGps,
  onRequestShareGps,
}: PositionStatusCardProps) {
  const { effective, effectiveAgeSec, remainingFreshSec, isStaleExpired, revertedFromSource } =
    resolved;
  const sourceMeta = SOURCE_TYPE_META[effective.source_type];
  const provMeta = PROVENANCE_META[effective.provenance];
  const confMeta = CONFIDENCE_META[effective.confidence_class];

  const isVolatileGps =
    effective.source_type === "GPS_AGGREGATED" || effective.source_type === "DEMO_REPLAY";
  const freshnessPct = isVolatileGps
    ? Math.max(0, Math.min(100, (remainingFreshSec / STALENESS_EXPIRY_SEC) * 100))
    : 100;

  return (
    <section
      className={`status-card ${
        effective.provenance === "HYPOTHETICAL" ? "status-card--hypothetical" : ""
      }`}
      aria-label="Train position source, provenance and staleness status"
    >
      {effective.provenance === "HYPOTHETICAL" && (
        <div className="hypothetical-callout" role="status">
          <Sparkles size={15} />
          <span>
            <strong>HYPOTHETICAL / SYNTHETIC DEMO REPLAY ACTIVE</strong> — Simulated movement
            for Demo Day; not live train telemetry.
          </span>
        </div>
      )}

      {isStaleExpired && revertedFromSource && (
        <div className="expiry-callout" role="status">
          <AlertTriangle size={15} />
          <span>
            <strong>120 s Staleness Auto-Expiry Triggered:</strong> Previous{" "}
            <code>{revertedFromSource}</code> observation exceeded 120 s without fresh
            concordant pings and reverted cleanly to <code>{effective.source_type}</code>.
          </span>
        </div>
      )}

      <div className="badge-row">
        <span className={`pill pill--${sourceMeta.tone}`}>
          <Radio size={12} />
          <span>{sourceMeta.shortLabel}</span>
        </span>
        <span className={`pill pill--prov-${provMeta.tone}`}>
          <span>{provMeta.label}</span>
        </span>
        <span className={`pill pill--conf-${confMeta.tone}`}>
          <span>CONF: {confMeta.shortLabel}</span>
        </span>
      </div>

      <div className="status-main-grid">
        <div className="status-metric">
          <span className="metric-label">Active Source</span>
          <strong className="metric-value">{sourceMeta.label}</strong>
          <p className="metric-help">{sourceMeta.description}</p>
        </div>

        <div className="status-metric">
          <span className="metric-label">Confidence State</span>
          <strong className="metric-value">{confMeta.label}</strong>
          <p className="metric-help">{confMeta.explanation}</p>
        </div>
      </div>

      {/* Live observation_age_sec & 120 s staleness bar */}
      <div className="staleness-box">
        <div className="staleness-header">
          <span className="staleness-label">
            <Clock size={14} />
            <span>
              Observation Age: <strong>{formatAgeSeconds(effectiveAgeSec)}</strong>
            </span>
          </span>
          <span className="staleness-countdown">
            {isVolatileGps ? (
              <>
                Auto-expiry in <strong>{remainingFreshSec}s</strong> (120 s max)
              </>
            ) : (
              <>Official schedule / server snapshot</>
            )}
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
              remainingFreshSec <= 25 && isVolatileGps
                ? "staleness-fill--danger"
                : effective.provenance === "HYPOTHETICAL"
                  ? "staleness-fill--amber"
                  : "staleness-fill--ok"
            }`}
            style={{ width: `${freshnessPct}%` }}
          />
        </div>
      </div>

      {/* Server-side Infofer delay summary (never polled from browser) */}
      <div className="infofer-strip">
        <div className="infofer-strip-top">
          <span className="infofer-tag">
            <Info size={13} />
            <span>
              Infofer Delay Status (<code>{infoferSnapshot.source_type}</code>):
            </span>
          </span>
          <strong className="infofer-delay">
            {infoferSnapshot.delay_min === 0
              ? "On time"
              : `+${infoferSnapshot.delay_min} min`}
          </strong>
        </div>
        <p className="infofer-meta">
          Last reported station: <strong>{infoferSnapshot.last_station}</strong> · Server-side
          cached snapshot ({infoferSnapshot.is_cached_fallback ? "offline Parquet fallback" : "live"}) ·{" "}
          {infoferSnapshot.provenance}
        </p>
      </div>

      {!isSharingGps && (
        <div className="cta-row">
          <button type="button" className="btn-primary-full" onClick={onRequestShareGps}>
            <Navigation size={16} />
            <span>Contribute Foreground GPS (Opt-In GDPR)</span>
          </button>
          <p className="cta-privacy-note">
            <ShieldAlert size={13} />
            <span>
              Optional · App stays fully useful at 0 GPS · Explicit GDPR consent required before
              browser location starts.
            </span>
          </p>
        </div>
      )}
    </section>
  );
}
