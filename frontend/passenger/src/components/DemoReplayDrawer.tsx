import {
  Clock,
  FlaskConical,
  Pause,
  Play,
  RotateCcw,
  StepForward,
  X,
} from "lucide-react";
import type { ConfidenceClass, PositionSourceType } from "../types/contracts";

interface DemoReplayDrawerProps {
  open: boolean;
  isPlaying: boolean;
  stepIndex: number;
  totalSteps: number;
  currentSource: PositionSourceType;
  onClose: () => void;
  onTogglePlay: () => void;
  onStepReplay: () => void;
  onTriggerScenario: (
    scenario:
      | "SCHEDULE"
      | "INFOFER_OPERATOR_GPS"
      | "INFOFER_IRIS_APPROX"
      | "HIGH_CONCORDANT"
      | "LOW_SINGLE"
      | "DISCORDANT"
      | "STALENESS_EXPIRY"
  ) => void;
  onExitDemo: () => void;
}

export function DemoReplayDrawer({
  open,
  isPlaying,
  stepIndex,
  totalSteps,
  currentSource,
  onClose,
  onTogglePlay,
  onStepReplay,
  onTriggerScenario,
  onExitDemo,
}: DemoReplayDrawerProps) {
  if (!open) return null;

  const triggerConfidenceLabel: Record<ConfidenceClass, string> = {
    NONE: "0 GPS",
    LOW_SINGLE: "1 User (Local-Only)",
    DISCORDANT: "2 Users (Discordant)",
    HIGH_CONCORDANT: "≥3 Users (Concordant)",
  };

  return (
    <section
      className="demo-drawer"
      aria-label="Hypothetical Synthetic Demo Replay Drawer"
    >
      <div className="demo-drawer-banner">
        <div className="card-title-group">
          <FlaskConical size={18} />
          <div>
            <h2>Synthetic Demo Replay Drawer</h2>
            <p className="demo-banner-sub">
              <strong>HYPOTHETICAL · DEMO_REPLAY</strong> — Deterministic conference-hall
              playback (not live train GPS)
            </p>
          </div>
        </div>
        <button
          type="button"
          className="icon-btn icon-btn--amber"
          onClick={onClose}
          aria-label="Close Demo Replay drawer"
        >
          <X size={17} />
        </button>
      </div>

      <div className="demo-drawer-body">
        <div className="demo-playback-row">
          <button type="button" className="btn-amber-primary" onClick={onTogglePlay}>
            {isPlaying ? <Pause size={15} /> : <Play size={15} />}
            <span>{isPlaying ? "Pause Replay" : "Play M300 Replay"}</span>
          </button>

          <button type="button" className="btn-secondary-sm" onClick={onStepReplay}>
            <StepForward size={15} />
            <span>
              Step ({stepIndex + 1}/{totalSteps})
            </span>
          </button>

          <button type="button" className="btn-secondary-sm" onClick={onExitDemo}>
            <RotateCcw size={15} />
            <span>Reset to Observed</span>
          </button>
        </div>

        <div className="demo-group">
          <span className="demo-group-label">
            1. Synthetic GPS Confidence &amp; 120 s Expiry States (<code>HYPOTHETICAL</code>):
          </span>
          <div className="demo-chip-grid">
            <button
              type="button"
              className="demo-scenario-btn"
              onClick={() => onTriggerScenario("HIGH_CONCORDANT")}
            >
              {triggerConfidenceLabel.HIGH_CONCORDANT}
            </button>
            <button
              type="button"
              className="demo-scenario-btn"
              onClick={() => onTriggerScenario("LOW_SINGLE")}
            >
              {triggerConfidenceLabel.LOW_SINGLE}
            </button>
            <button
              type="button"
              className="demo-scenario-btn"
              onClick={() => onTriggerScenario("DISCORDANT")}
            >
              {triggerConfidenceLabel.DISCORDANT}
            </button>
            <button
              type="button"
              className="demo-scenario-btn demo-scenario-btn--warn"
              onClick={() => onTriggerScenario("STALENESS_EXPIRY")}
            >
              <Clock size={13} />
              <span>Test 120 s Auto-Expiry (Starts at 114 s)</span>
            </button>
          </div>
        </div>

        <div className="demo-group">
          <span className="demo-group-label">
            2. Compare Official 0-GPS Fallback Sources (<code>OBSERVED</code>):
          </span>
          <div className="demo-chip-grid">
            <button
              type="button"
              className={`demo-scenario-btn ${
                currentSource === "SCHEDULE" ? "demo-scenario-btn--active" : ""
              }`}
              onClick={() => onTriggerScenario("SCHEDULE")}
            >
              SCHEDULE (0 GPS)
            </button>
            <button
              type="button"
              className={`demo-scenario-btn ${
                currentSource === "INFOFER_IRIS_APPROX" ? "demo-scenario-btn--active" : ""
              }`}
              onClick={() => onTriggerScenario("INFOFER_IRIS_APPROX")}
            >
              INFOFER_IRIS_APPROX
            </button>
            <button
              type="button"
              className={`demo-scenario-btn ${
                currentSource === "INFOFER_OPERATOR_GPS" ? "demo-scenario-btn--active" : ""
              }`}
              onClick={() => onTriggerScenario("INFOFER_OPERATOR_GPS")}
            >
              INFOFER_OPERATOR_GPS
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
