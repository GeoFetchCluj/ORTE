import { ChevronDown, Radio, TrainFront, WifiOff } from "lucide-react";
import type { ApiConnectionMode, PublicTrainSummary } from "../types/contracts";

interface HeaderBarProps {
  trains: PublicTrainSummary[];
  selectedTrain: string;
  onSelectTrain: (trainNumber: string) => void;
  apiMode: ApiConnectionMode;
  isDemoReplayActive: boolean;
}

export function HeaderBar({
  trains,
  selectedTrain,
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
            <span className="brand-corridor">M300 · Passenger</span>
          </div>
        </div>

        <div className="header-right">
          {trains.length > 1 && (
            <label className="train-picker-compact">
              <span className="sr-only">Select train</span>
              <select
                className="train-picker-select"
                value={selectedTrain}
                onChange={(e) => onSelectTrain(e.target.value)}
                aria-label="Select train number"
              >
                {trains.map((t) => (
                  <option key={t.train_number} value={t.train_number}>
                    {t.train_number}
                  </option>
                ))}
              </select>
              <ChevronDown size={13} className="train-picker-chevron" aria-hidden="true" />
            </label>
          )}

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
                  : "Offline mode — serving official M300 timetable & fixtures"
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
    </header>
  );
}
