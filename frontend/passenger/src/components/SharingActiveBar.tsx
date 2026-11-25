import { BatteryCharging, PauseCircle, Radio, Square } from "lucide-react";
import type { ForegroundGpsState } from "../hooks/useForegroundGps";
import { formatAgeSeconds } from "../services/telemetryLogic";

interface SharingActiveBarProps {
  gpsState: ForegroundGpsState;
  onStopSharing: () => void;
}

export function SharingActiveBar({ gpsState, onStopSharing }: SharingActiveBarProps) {
  if (gpsState.status === "idle") return null;

  const isPaused = gpsState.status === "paused_background";
  const isError = gpsState.status === "error" || gpsState.status === "unsupported";

  return (
    <aside
      className={`sharing-sticky-bar ${isError ? "sharing-sticky-bar--error" : ""}`}
      aria-live="polite"
      aria-label="Active location sharing controls"
    >
      <div className="sharing-bar-info">
        <div className="sharing-bar-title">
          {isPaused ? (
            <PauseCircle size={15} aria-hidden="true" />
          ) : (
            <Radio size={15} className="sharing-pulse-icon" aria-hidden="true" />
          )}
          <strong>
            {isPaused
              ? "Paused (Tab Hidden)"
              : isError
                ? "Location Unavailable"
                : "Sharing Foreground GPS"}
          </strong>
        </div>

        <p className="sharing-bar-meta tabular-nums">
          {gpsState.errorMessage ? (
            gpsState.errorMessage
          ) : (
            <>
              {gpsState.pingsSent} pings · {formatAgeSeconds(gpsState.sessionElapsedSec)}
              {gpsState.lastProjectedSegmentId && (
                <>
                  {" "}
                  · <code>{gpsState.lastProjectedSegmentId}</code> ({gpsState.lastProjectedProgressM}{" "}
                  m)
                </>
              )}
              {gpsState.batteryCurrentPct !== null && (
                <>
                  {" "}
                  · <BatteryCharging size={11} className="inline-icon" aria-hidden="true" />{" "}
                  {gpsState.batteryCurrentPct}%
                </>
              )}
            </>
          )}
        </p>
      </div>

      <button type="button" className="btn-stop-sharing" onClick={onStopSharing}>
        <Square size={13} fill="currentColor" aria-hidden="true" />
        <span>Stop Sharing</span>
      </button>
    </aside>
  );
}
