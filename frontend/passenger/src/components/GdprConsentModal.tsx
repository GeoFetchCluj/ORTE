import { useState } from "react";
import { Lock, Navigation, ShieldCheck, X } from "lucide-react";

interface GdprConsentModalProps {
  open: boolean;
  trainNumber: string;
  onClose: () => void;
  onAccept: (sampleIntervalSec: number) => void;
}

export function GdprConsentModal({
  open,
  trainNumber,
  onClose,
  onAccept,
}: GdprConsentModalProps) {
  const [checked, setChecked] = useState(false);
  const [intervalSec, setIntervalSec] = useState(8);

  if (!open) return null;

  const handleConfirm = () => {
    if (!checked) return;
    onAccept(intervalSec);
    setChecked(false);
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="gdpr-consent-title"
    >
      <div className="modal-sheet">
        <div className="modal-header">
          <div className="card-title-group">
            <ShieldCheck size={20} className="text-emerald" />
            <h2 id="gdpr-consent-title">GDPR Privacy-by-Design Consent</h2>
          </div>
          <button
            type="button"
            className="icon-btn icon-btn--light"
            onClick={onClose}
            aria-label="Cancel consent and stay in 0-GPS schedule mode"
          >
            <X size={18} />
          </button>
        </div>

        <p className="modal-intro">
          Voluntarily help improve anonymous live corridor progress for{" "}
          <strong>{trainNumber}</strong>. Sharing is completely optional — this app remains fully
          useful at <strong>0 GPS users</strong>.
        </p>

        <ul className="gdpr-bullet-list">
          <li>
            <strong>Foreground-Only While Tab Is Open:</strong> Uses browser{" "}
            <code>navigator.geolocation.watchPosition</code> only while this tab is visible.
            Automatically pauses if you switch apps or lock your screen.
          </li>
          <li>
            <strong>60 s In-Memory Aggregation Window:</strong> Pings are combined strictly in
            server RAM (Zone 2 Public API) using a 60-second sliding window.
          </li>
          <li>
            <strong>120 s Automatic Expiry:</strong> Observations older than 120 seconds are
            deleted from memory and the display reverts cleanly to Infofer / Official CFR Schedule.
          </li>
          <li>
            <strong>Zero Stored Coordinates or Identifiers:</strong> Raw latitude/longitude,{" "}
            <code>user_id</code>, <code>device_id</code>, and <code>session_id</code> are NEVER
            saved to disk, localStorage, or server logs. A single contributor stays{" "}
            <code>LOW_SINGLE</code> (local-only, suppressed from cross-zone broadcast).
          </li>
          <li>
            <strong>Instant Withdrawal:</strong> Tap the sticky <strong>Stop Sharing</strong>{" "}
            button at any time to terminate GPS tracking and wipe your ephemeral RAM token
            immediately.
          </li>
        </ul>

        <div className="interval-picker">
          <span className="interval-label">Battery-friendly ping interval (5–10 s):</span>
          <div className="interval-options" role="radiogroup" aria-label="Ping interval">
            {[5, 8, 10].map((sec) => (
              <button
                key={sec}
                type="button"
                className={`interval-btn ${intervalSec === sec ? "interval-btn--selected" : ""}`}
                onClick={() => setIntervalSec(sec)}
                aria-pressed={intervalSec === sec}
              >
                {sec}s
              </button>
            ))}
          </div>
        </div>

        <p className="gdpr-legal-ref">
          <Lock size={12} />
          <span>
            Legal baseline: GDPR Arts. 4–7, 13, 17, 25, 32; ANSPDCP Decision 174/2018 Art.
            1(1)(g); Romanian Law 506/2004.
          </span>
        </p>

        <label className="consent-checkbox-row">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
          />
          <span>
            I explicitly consent to ephemeral, foreground-only location sharing for{" "}
            <strong>{trainNumber}</strong> under the terms above.
          </span>
        </label>

        <div className="modal-actions">
          <button type="button" className="btn-secondary-full" onClick={onClose}>
            Decline (Keep 0-GPS Mode)
          </button>
          <button
            type="button"
            className="btn-primary-full"
            disabled={!checked}
            onClick={handleConfirm}
          >
            <Navigation size={16} />
            <span>Accept &amp; Start Sharing</span>
          </button>
        </div>
      </div>
    </div>
  );
}
