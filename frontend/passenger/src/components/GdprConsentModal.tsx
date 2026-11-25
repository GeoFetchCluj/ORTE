import { useState } from "react";
import { Clock, Eye, Lock, Navigation, ShieldCheck, X } from "lucide-react";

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
      className="sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="gdpr-consent-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bottom-sheet">
        <div className="sheet-handle" aria-hidden="true" />

        <div className="sheet-header">
          <div className="sheet-title-wrap">
            <span className="sheet-icon-badge" aria-hidden="true">
              <ShieldCheck size={20} />
            </span>
            <div>
              <h2 id="gdpr-consent-title" className="sheet-title">
                Share Anonymous Progress
              </h2>
              <p className="sheet-subtitle">
                Optional for <strong>{trainNumber}</strong> · Works at 0 GPS users
              </p>
            </div>
          </div>
          <button
            type="button"
            className="sheet-close-btn"
            onClick={onClose}
            aria-label="Close privacy consent sheet"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {/* 3 scannable icon bullets */}
        <ul className="gdpr-icon-list">
          <li className="gdpr-icon-item">
            <span className="gdpr-bullet-icon gdpr-bullet-icon--blue" aria-hidden="true">
              <Eye size={17} />
            </span>
            <div>
              <strong>Foreground only while tab is open</strong>
              <p>
                Automatically pauses if you switch apps or lock your screen. Stop anytime with one
                tap.
              </p>
            </div>
          </li>

          <li className="gdpr-icon-item">
            <span className="gdpr-bullet-icon gdpr-bullet-icon--teal" aria-hidden="true">
              <Clock size={17} />
            </span>
            <div>
              <strong>Aggregated in RAM only — 60 s window, 120 s auto-delete</strong>
              <p>
                Combined in memory with other riders. Expired fixes disappear after 120 s and
                revert to Official Schedule.
              </p>
            </div>
          </li>

          <li className="gdpr-icon-item">
            <span className="gdpr-bullet-icon gdpr-bullet-icon--emerald" aria-hidden="true">
              <Lock size={17} />
            </span>
            <div>
              <strong>Zero coordinates or device IDs stored or logged</strong>
              <p>
                Raw GPS, user IDs, and device IDs are never saved to disk. A single rider stays
                local-only (<code>LOW_SINGLE</code>).
              </p>
            </div>
          </li>
        </ul>

        <div className="cadence-row">
          <span className="cadence-label">Battery-friendly ping interval</span>
          <div className="cadence-pills" role="radiogroup" aria-label="Ping interval">
            {[5, 8, 10].map((sec) => (
              <button
                key={sec}
                type="button"
                className={`cadence-pill tabular-nums ${
                  intervalSec === sec ? "cadence-pill--active" : ""
                }`}
                onClick={() => setIntervalSec(sec)}
                aria-pressed={intervalSec === sec}
              >
                {sec}s
              </button>
            ))}
          </div>
        </div>

        <label className="consent-check-card">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
          />
          <span>
            I consent to optional, foreground-only anonymous corridor sharing for{" "}
            <strong>{trainNumber}</strong>.
          </span>
        </label>

        <div className="sheet-actions">
          <button type="button" className="btn-sheet-secondary" onClick={onClose}>
            Not Now
          </button>
          <button
            type="button"
            className="btn-sheet-primary"
            disabled={!checked}
            onClick={handleConfirm}
          >
            <Navigation size={16} aria-hidden="true" />
            <span>Accept &amp; Share</span>
          </button>
        </div>

        <p className="sheet-legal-foot">
          GDPR Arts. 4–7, 13, 17, 25, 32 · ANSPDCP Decision 174/2018 Art. 1(1)(g) · Law 506/2004
        </p>
      </div>
    </div>
  );
}
