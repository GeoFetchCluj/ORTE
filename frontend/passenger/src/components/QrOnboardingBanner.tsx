import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Check, Copy, QrCode, Smartphone } from "lucide-react";

interface QrOnboardingBannerProps {
  trainNumber: string;
}

export function QrOnboardingBanner({ trainNumber }: QrOnboardingBannerProps) {
  const defaultUrl =
    typeof window !== "undefined" ? window.location.href : "http://127.0.0.1:5174/";
  const [shareUrl, setShareUrl] = useState<string>(defaultUrl);
  const [qrSvg, setQrSvg] = useState<string>("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    QRCode.toString(shareUrl || defaultUrl, {
      type: "svg",
      margin: 1,
      width: 184,
      color: {
        dark: "#0f172a",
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
  }, [shareUrl, defaultUrl]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="surface-card qr-card" aria-label="QR code onboarding">
      <div className="card-heading-row">
        <div className="card-heading-left">
          <span className="icon-chip icon-chip--navy" aria-hidden="true">
            <QrCode size={17} />
          </span>
          <div>
            <h2 className="section-title">Scan to Open on Phone</h2>
            <p className="section-subtitle">Zero-install PWA for {trainNumber}</p>
          </div>
        </div>
        <span className="pill pill--slate">
          <Smartphone size={11} aria-hidden="true" />
          <span>0 GPS Ready</span>
        </span>
      </div>

      <div className="qr-stage">
        <div
          className="qr-svg-box"
          aria-label={`QR code for ${trainNumber} Passenger PWA`}
          dangerouslySetInnerHTML={{ __html: qrSvg }}
        />
        <p className="qr-caption">
          Offline-generated SVG QR code. Scan with any Android or iOS camera to view official CFR
          schedules immediately or opt into anonymous GPS sharing.
        </p>
      </div>

      <label className="qr-url-field">
        <span className="field-label">Demo / LAN URL encoded in QR</span>
        <div className="qr-input-group">
          <input
            type="url"
            value={shareUrl}
            onChange={(e) => setShareUrl(e.target.value)}
            className="qr-url-input"
            aria-label="URL encoded in QR code"
          />
          <button type="button" className="btn-copy-url" onClick={handleCopy}>
            {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>
      </label>
    </section>
  );
}
