import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Check, Copy, QrCode, Smartphone, X } from "lucide-react";

interface QrOnboardingBannerProps {
  expanded: boolean;
  onToggle: () => void;
  trainNumber: string;
}

export function QrOnboardingBanner({
  expanded,
  onToggle,
  trainNumber,
}: QrOnboardingBannerProps) {
  const defaultUrl =
    typeof window !== "undefined" ? window.location.href : "http://127.0.0.1:5174/";
  const [shareUrl, setShareUrl] = useState<string>(defaultUrl);
  const [qrSvg, setQrSvg] = useState<string>("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!expanded) return;
    let active = true;
    QRCode.toString(shareUrl || defaultUrl, {
      type: "svg",
      margin: 1,
      width: 176,
      color: {
        dark: "#0f2942",
        light: "#ffffff",
      },
    })
      .then((svg) => {
        if (active) setQrSvg(svg);
      })
      .catch(() => {
        if (active) setQrSvg("");
      });
    return () => {
      active = false;
    };
  }, [expanded, shareUrl, defaultUrl]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  if (!expanded) {
    return (
      <section className="qr-compact-banner" aria-label="QR code onboarding banner">
        <div className="qr-compact-copy">
          <Smartphone size={17} className="qr-compact-icon" />
          <div>
            <strong>Zero-install QR Onboarding</strong>
            <span>Open {trainNumber} on any phone browser — no app store needed</span>
          </div>
        </div>
        <button type="button" className="btn-secondary-sm" onClick={onToggle}>
          <QrCode size={15} />
          <span>Show QR</span>
        </button>
      </section>
    );
  }

  return (
    <section className="qr-expanded-card" aria-label="QR code onboarding card">
      <div className="card-header-row">
        <div className="card-title-group">
          <QrCode size={18} />
          <h2>Scan to Join on Mobile ({trainNumber})</h2>
        </div>
        <button
          type="button"
          className="icon-btn icon-btn--light"
          onClick={onToggle}
          aria-label="Collapse QR onboarding"
        >
          <X size={17} />
        </button>
      </div>

      <div className="qr-body-grid">
        <div
          className="qr-svg-frame"
          aria-label="QR code for ORTE Passenger PWA"
          dangerouslySetInnerHTML={{ __html: qrSvg }}
        />
        <div className="qr-instructions">
          <p className="qr-lead">
            Instant zero-install Progressive Web App for Android &amp; iOS browsers. Works
            immediately at <strong>0 GPS users</strong> with official CFR schedules, or join
            voluntary foreground crowdsourcing after GDPR consent.
          </p>
          <label className="qr-url-label">
            <span>Demo / LAN URL encoded in QR:</span>
            <div className="qr-url-row">
              <input
                type="url"
                value={shareUrl}
                onChange={(e) => setShareUrl(e.target.value)}
                className="qr-url-input"
              />
              <button type="button" className="btn-secondary-sm" onClick={handleCopy}>
                {copied ? <Check size={14} /> : <Copy size={14} />}
                <span>{copied ? "Copied" : "Copy"}</span>
              </button>
            </div>
          </label>
        </div>
      </div>
    </section>
  );
}
