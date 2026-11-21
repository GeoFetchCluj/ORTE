import { BatteryCharging, PauseCircle, Radio, Square } from "lucide-react";
import type { ForegroundGpsState } from "../hooks/useForegroundGps";
import { formatAgeSeconds } from "../services/telemetryLogic";

interface SharingActiveBarProps {
  gpsState: ForegroundGpsState;
  onStopSharing: () => void;
}

export function SharingActiveBar({ gpsState, onStopSharing }: SharingActiveBarProps) {
  if (gpsState.status === "idle") return null;

  return (
    <aside className="sharing-sticky-bar" aria-live="polite" aria-label="Active location sharing controls">
      <div className="sharing-bar-info">
        <div className="sharing-bar-title">
          {gpsState.status === "paused_background" ? (
            <PauseCircle size={16} className="text-amber" />
          ) : (
            <Radio size={16} className="sharing-pulse-icon" />
          )}
          <strong>
            {gpsState.status === "paused_background"
              ? "Paused (Tab Hidden)"
              : gpsState.status === "error" || gpsState.status === "unsupported"
                ? "Location Unavailable"
                : "Foreground GPS Active (RAM-only)"}
          </strong>
        </div>

        <p className="sharing-bar-meta">
          {gpsState.errorMessage ? (
            gpsState.errorMessage
          ) : (
            <>
              Pings: <strong>{gpsState.pingsSent}</strong> ({gpsState.sampleIntervalSec}s) ·
              Elapsed: <strong>{formatAgeSeconds(gpsState.sessionElapsedSec)}</strong>
              {gpsState.lastProjectedSegmentId && (
                <>
                  {" "}
                  · Projected: <code>{gpsState.lastProjectedSegmentId}</code> (
                  {gpsState.lastProjectedProgressM} m)
                </>
              )}
              {gpsState.batteryCurrentPct !== null && (
                <>
                  {" "}
                  · <BatteryCharging size={12} className="inline-icon" />{" "}
                  {gpsState.batteryCurrentPct}%
                </>
              )}
            </>
          )}
        </p>
      </div>

      <button type="button" className="btn-stop-sharing" onClick={onStopSharing}>
        <Square size={14} />
        <span>Stop Sharing</span>
      </button>
    </aside>
  );
}
