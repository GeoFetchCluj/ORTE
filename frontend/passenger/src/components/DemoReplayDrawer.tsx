import {
  ArrowRightLeft,
  Clock,
  FlaskConical,
  MapPin,
  Pause,
  Play,
  RotateCcw,
  StepForward,
} from "lucide-react";
import { DEMO_REPLAY_STEP_LABELS, isDeepCorridor } from "../data/fixtures";
import {
  STALENESS_EXPIRY_SEC,
  formatAgeSeconds,
  isDemoReplaySupported,
  type ResolvedTelemetryState,
} from "../services/telemetryLogic";
import type { PositionSourceType } from "../types/contracts";

export type DemoScenarioKind =
  | "SCHEDULE"
  | "INFOFER_OPERATOR_GPS"
  | "INFOFER_IRIS_APPROX"
  | "HIGH_CONCORDANT"
  | "LOW_SINGLE"
  | "DISCORDANT"
  | "STALENESS_EXPIRY";

interface DemoReplayDrawerProps {
  trainNumber: string;
  corridorId: string;
  isPlaying: boolean;
  stepIndex: number;
  totalSteps: number;
  resolved: ResolvedTelemetryState;
  currentSource: PositionSourceType;
  onTogglePlay: () => void;
  onStepReplay: () => void;
  onSelectStep: (idx: number) => void;
  onTriggerScenario: (scenario: DemoScenarioKind) => void;
  onSwitchToIrn473AndDemo: () => void;
  onExitDemo: () => void;
  onViewMap: () => void;
}

export function DemoReplayDrawer({
  trainNumber,
  corridorId,
  isPlaying,
  stepIndex,
  totalSteps,
  resolved,
  currentSource,
  onTogglePlay,
  onStepReplay,
  onSelectStep,
  onTriggerScenario,
  onSwitchToIrn473AndDemo,
  onExitDemo,
  onViewMap,
}: DemoReplayDrawerProps) {
  const supportsDemo = isDemoReplaySupported(trainNumber);
  const isHypothetical = resolved.effective.provenance === "HYPOTHETICAL";
  const isVolatile =
    resolved.effective.source_type === "DEMO_REPLAY" ||
    resolved.effective.source_type === "GPS_AGGREGATED";
  const freshnessPct = isVolatile
    ? Math.max(0, Math.min(100, (resolved.remainingFreshSec / STALENESS_EXPIRY_SEC) * 100))
    : 100;

  return (
    <section
      className="surface-card demo-card"
      aria-label="Hypothetical Synthetic Demo Replay Controls"
    >
      <div className="demo-card-banner">
        <div className="demo-banner-head">
          <span className="icon-chip icon-chip--violet" aria-hidden="true">
            <FlaskConical size={18} />
          </span>
          <div>
            <div className="demo-title-row">
              <h2 className="section-title">Synthetic Demo Replay</h2>
              <span className="pill pill--prov-violet">HYPOTHETICAL</span>
            </div>
            <p className="demo-subcopy">
              Deterministic Brazi–Buftea playback (<code>DEMO_REPLAY</code>) for Demo Day — never
              live train GPS.
            </p>
          </div>
        </div>
      </div>

      <div className="demo-card-body">
        {/* D-63 Scoping: Zone 2 Demo Replay is exclusively for IRN 473 (M300) */}
        {!supportsDemo ? (
          <div className="demo-scoped-notice" role="status">
            <p className="demo-scoped-title">
              Synthetic Brazi–Buftea Demo Replay is configured for{" "}
              <strong>IRN 473 (M300)</strong>
            </p>
            <p className="demo-scoped-copy">
              {isDeepCorridor(corridorId) ? (
                <>
                  You are currently viewing <strong>{trainNumber}</strong> ({corridorId}), which
                  runs in official CFR schedule-first &amp; live voluntary GPS modes. Switch to{" "}
                  <strong>IRN 473</strong> to run the 5-step Brazi–Buftea Demo Replay without error.
                </>
              ) : (
                <>
                  You are viewing <strong>{trainNumber}</strong> (All Romania · Official CFR
                  Schedule). Voluntary GPS crowdsourcing &amp; Demo Replay are enabled on deep
                  corridors <strong>M300, M800 &amp; M500</strong>. Switch to{" "}
                  <strong>IRN 473</strong> to run the 5-step Brazi–Buftea Demo Replay.
                </>
              )}
            </p>
            <button
              type="button"
              className="btn-violet-solid"
              onClick={onSwitchToIrn473AndDemo}
            >
              <ArrowRightLeft size={16} aria-hidden="true" />
              <span>Switch to IRN 473 &amp; Run Demo</span>
            </button>
          </div>
        ) : (
          <>
            {/* Live countdown preview right inside Demo tab */}
            {(isHypothetical || resolved.isStaleExpired) && (
              <div className="demo-live-status">
                <div className="demo-live-status-top tabular-nums">
                  <span>
                    Active: <strong>{resolved.effective.source_type}</strong> ·{" "}
                    <code>{resolved.effective.segment_id}</code>
                  </span>
                  {isVolatile ? (
                    <span className="demo-live-age">
                      {formatAgeSeconds(resolved.effectiveAgeSec)} / 120 s
                    </span>
                  ) : (
                    <span className="demo-live-reverted">Reverted cleanly</span>
                  )}
                </div>
                {isVolatile && (
                  <div className="staleness-track">
                    <div
                      className={`staleness-fill ${
                        resolved.remainingFreshSec <= 25
                          ? "staleness-fill--danger"
                          : "staleness-fill--violet"
                      }`}
                      style={{ width: `${freshnessPct}%` }}
                    />
                  </div>
                )}
              </div>
            )}

            {/* Primary Playback Controls */}
            <div className="demo-play-controls">
              <button type="button" className="btn-violet-solid" onClick={onTogglePlay}>
                {isPlaying ? (
                  <Pause size={16} aria-hidden="true" />
                ) : (
                  <Play size={16} aria-hidden="true" />
                )}
                <span>{isPlaying ? "Pause Replay" : "Play Brazi–Buftea"}</span>
              </button>
              <button type="button" className="btn-outline-sm" onClick={onStepReplay}>
                <StepForward size={15} aria-hidden="true" />
                <span className="tabular-nums">
                  Step {stepIndex + 1}/{totalSteps}
                </span>
              </button>
            </div>

            {/* 5-step real M300 corridor stepper */}
            <div className="demo-stepper" role="group" aria-label="Brazi to Buftea replay stops">
              {DEMO_REPLAY_STEP_LABELS.map((label, idx) => {
                const active = isHypothetical && stepIndex === idx;
                return (
                  <button
                    key={label}
                    type="button"
                    className={`stepper-chip ${active ? "stepper-chip--active" : ""}`}
                    onClick={() => onSelectStep(idx)}
                  >
                    <span className="stepper-num tabular-nums">{idx + 1}</span>
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            {/* 1-tap 114 s -> 120 s Auto-Expiry Demo */}
            <button
              type="button"
              className="btn-expiry-demo"
              onClick={() => onTriggerScenario("STALENESS_EXPIRY")}
            >
              <Clock size={16} aria-hidden="true" />
              <span>Run 114 s → 120 s Auto-Expiry Demo</span>
            </button>

            {/* Confidence & Official Fallback Scenarios */}
            <div className="demo-group">
              <span className="demo-group-label">
                Synthetic Confidence States (<code>HYPOTHETICAL</code>)
              </span>
              <div className="demo-grid">
                <button
                  type="button"
                  className="scenario-btn"
                  onClick={() => onTriggerScenario("HIGH_CONCORDANT")}
                >
                  ≥3 Concordant
                </button>
                <button
                  type="button"
                  className="scenario-btn"
                  onClick={() => onTriggerScenario("LOW_SINGLE")}
                >
                  1 User (Local-Only)
                </button>
                <button
                  type="button"
                  className="scenario-btn"
                  onClick={() => onTriggerScenario("DISCORDANT")}
                >
                  2 Users (Discordant)
                </button>
                <button type="button" className="scenario-btn" onClick={onViewMap}>
                  <MapPin size={14} aria-hidden="true" />
                  <span>Watch on Map</span>
                </button>
              </div>
            </div>

            <div className="demo-group">
              <span className="demo-group-label">
                Official 0-GPS Sources (<code>OBSERVED</code>)
              </span>
              <div className="demo-grid demo-grid--three">
                <button
                  type="button"
                  className={`scenario-btn ${
                    currentSource === "SCHEDULE" ? "scenario-btn--selected" : ""
                  }`}
                  onClick={() => onTriggerScenario("SCHEDULE")}
                >
                  Schedule
                </button>
                <button
                  type="button"
                  className={`scenario-btn ${
                    currentSource === "INFOFER_IRIS_APPROX" ? "scenario-btn--selected" : ""
                  }`}
                  onClick={() => onTriggerScenario("INFOFER_IRIS_APPROX")}
                >
                  Infofer IRIS
                </button>
                <button
                  type="button"
                  className={`scenario-btn ${
                    currentSource === "INFOFER_OPERATOR_GPS" ? "scenario-btn--selected" : ""
                  }`}
                  onClick={() => onTriggerScenario("INFOFER_OPERATOR_GPS")}
                >
                  Infofer GPS
                </button>
              </div>
            </div>

            <button type="button" className="btn-reset-observed" onClick={onExitDemo}>
              <RotateCcw size={15} aria-hidden="true" />
              <span>Reset to Live / Observed State</span>
            </button>
          </>
        )}
      </div>
    </section>
  );
}
