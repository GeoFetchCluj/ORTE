import { FlaskConical, QrCode, Radio, ShieldCheck, TrainFront, WifiOff } from "lucide-react";
import type { ApiConnectionMode, PublicTrainSummary } from "../types/contracts";

interface HeaderBarProps {
  trains: PublicTrainSummary[];
  selectedTrain: string;
  onSelectTrain: (trainNumber: string) => void;
  apiMode: ApiConnectionMode;
  isDemoReplayActive: boolean;
  onToggleQr: () => void;
  onToggleDemoDrawer: () => void;
}

export function HeaderBar({
  trains,
  selectedTrain,
  onSelectTrain,
  apiMode,
  isDemoReplayActive,
  onToggleQr,
  onToggleDemoDrawer,
}: HeaderBarProps) {
  return (
    <header className="app-header">
      <div className="header-top-row">
        <div className="brand-block">
          <span className="brand-icon" aria-hidden="true">
            <TrainFront size={20} />
          </span>
          <div>
            <h1 className="brand-title">ORTE Passenger</h1>
            <p className="brand-subtitle">Corridor M300 · Zone 2 Public PWA</p>
          </div>
        </div>

        <div className="header-actions">
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleQr}
            aria-label="Open QR Code onboarding"
            title="QR Onboarding"
          >
            <QrCode size={18} />
          </button>
          <button
            type="button"
            className={`demo-pill-btn ${isDemoReplayActive ? "demo-pill-btn--active" : ""}`}
            onClick={onToggleDemoDrawer}
          >
            <FlaskConical size={15} />
            <span>Demo</span>
          </button>
        </div>
      </div>

      <div className="header-controls">
        <label className="train-select-wrap">
          <span className="sr-only">Select train</span>
          <select
            className="train-select"
            value={selectedTrain}
            onChange={(e) => onSelectTrain(e.target.value)}
            aria-label="Select train number"
          >
            {trains.map((t) => (
              <option key={t.train_number} value={t.train_number}>
                {t.train_number} · {t.origin} → {t.destination}
              </option>
            ))}
          </select>
        </label>

        <div
          className={`zone-status-pill ${
            apiMode === "LIVE_PUBLIC_API"
              ? "zone-status-pill--live"
              : "zone-status-pill--offline"
          }`}
          title={
            apiMode === "LIVE_PUBLIC_API"
              ? "Connected to Zone 2 Public API (:8002)"
              : "Zone 2 Public API (:8002) offline — running deterministic fixture fallback"
          }
        >
          {apiMode === "LIVE_PUBLIC_API" ? (
            <>
              <Radio size={13} />
              <span>API :8002</span>
            </>
          ) : (
            <>
              <WifiOff size={13} />
              <span>Offline Fixtures</span>
            </>
          )}
        </div>
      </div>

      <div className="zone-isolation-strip">
        <ShieldCheck size={13} />
        <span>
          Isolated Public Zone 2 · Zero Internal API (:8001) links · Schedule-first at 0 GPS users
        </span>
      </div>
    </header>
  );
}
