import { Radio, TrainFront, WifiOff } from "lucide-react";
import type { ApiConnectionMode, PublicTrainSummary } from "../types/contracts";

interface HeaderBarProps {
  trains: PublicTrainSummary[];
  selectedTrain: string;
  activeCorridorId: string;
  onSelectTrain: (trainNumber: string) => void;
  apiMode: ApiConnectionMode;
  isDemoReplayActive: boolean;
}

export function HeaderBar({
  trains,
  selectedTrain,
  activeCorridorId,
  onSelectTrain,
  apiMode,
  isDemoReplayActive,
}: HeaderBarProps) {
  return (
    <header className="app-header">
      <div className="header-row">
        <div className="brand-lockup">
          <span className="brand-mark" aria-hidden="true">
            <TrainFront size={18} strokeWidth={2.2} />
          </span>
          <div className="brand-copy">
            <h1 className="brand-name">ORTE Rail</h1>
            <span className="brand-corridor">Corridor {activeCorridorId} · Public PWA</span>
          </div>
        </div>

        <div className="header-right">
          {isDemoReplayActive ? (
            <span
              className="conn-pill conn-pill--demo"
              title="Synthetic Demo Replay active (HYPOTHETICAL)"
            >
              <span className="conn-dot conn-dot--demo" aria-hidden="true" />
              <span>Demo</span>
            </span>
          ) : (
            <span
              className={`conn-pill ${
                apiMode === "LIVE_PUBLIC_API" ? "conn-pill--live" : "conn-pill--offline"
              }`}
              title={
                apiMode === "LIVE_PUBLIC_API"
                  ? "Connected to Zone 2 Public API (:8002)"
                  : "Offline mode — serving official CFR timetables & corridor geometry"
              }
            >
              {apiMode === "LIVE_PUBLIC_API" ? (
                <>
                  <Radio size={12} aria-hidden="true" />
                  <span>Live :8002</span>
                </>
              ) : (
                <>
                  <WifiOff size={12} aria-hidden="true" />
                  <span>Offline</span>
                </>
              )}
            </span>
          )}
        </div>
      </div>

      {/* 3-Train Corridor Switcher Bar (IRN 473 M300 / IR 1581 M800 / IR 1661 M500) */}
      <div className="train-switcher" role="tablist" aria-label="Select official CFR corridor train">
        {trains.map((train) => {
          const isSelected = train.train_number === selectedTrain;
          return (
            <button
              key={train.train_number}
              type="button"
              role="tab"
              aria-selected={isSelected}
              className={`train-switch-btn ${isSelected ? "train-switch-btn--active" : ""}`}
              onClick={() => onSelectTrain(train.train_number)}
            >
              <span className="train-switch-num">{train.train_number}</span>
              <span className="train-switch-corridor">{train.corridor_id}</span>
            </button>
          );
        })}
      </div>
    </header>
  );
}
