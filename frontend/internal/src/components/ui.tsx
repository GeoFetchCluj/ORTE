import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { clampPopoverPosition } from "../lib/live";
import type { ProvenanceTag } from "../types/contracts";

const PROVENANCE_HELP: Record<ProvenanceTag, string> = {
  OBSERVED: "OBSERVED: satellite LST, EGMS, EMSC, official CFR XML timetable, Infofer feed.",
  MODELED: "MODELED: Piloto et al. railtemp full-sun/shade rail temperature, idealized axial stress, adaptive ETA.",
  HYPOTHETICAL: "HYPOTHETICAL: manual What-If speed caps, schematic single-track DES, synthetic Demo Replay.",
};

export function Prov({ tag }: { tag: ProvenanceTag }) {
  return (
    <span className={`prov prov-${tag.toLowerCase()}`} title={PROVENANCE_HELP[tag]}>
      {tag}
    </span>
  );
}

/**
 * Accessible "?" info popover built on <details>: the caveat text is always present in
 * the DOM (verifiable in tests / screen readers), and when opened it clamps itself inside
 * the viewport (`position: fixed`, flipping upward near the bottom edge so it never clips).
 */
export function Info({ label = "More information", children }: { label?: string; children: ReactNode }) {
  const detailsRef = useRef<HTMLDetailsElement | null>(null);
  const summaryRef = useRef<HTMLElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const reposition = useCallback(() => {
    const trigger = summaryRef.current?.getBoundingClientRect();
    const popEl = popRef.current;
    if (!trigger || !popEl || typeof window === "undefined") return;
    const popRect = popEl.getBoundingClientRect();
    const width = popRect.width || Math.min(300, window.innerWidth * 0.78);
    const height = popRect.height || 120;
    const clamped = clampPopoverPosition(
      trigger,
      { width, height },
      { width: window.innerWidth, height: window.innerHeight },
    );
    setPos({ top: clamped.top, left: clamped.left });
  }, []);

  useEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const raf = window.requestAnimationFrame(reposition);
    const onOutside = (e: MouseEvent) => {
      if (detailsRef.current && !detailsRef.current.contains(e.target as Node)) {
        detailsRef.current.open = false;
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && detailsRef.current) {
        detailsRef.current.open = false;
        setOpen(false);
      }
    };
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    document.addEventListener("mousedown", onOutside);
    window.addEventListener("keydown", onKey);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      document.removeEventListener("mousedown", onOutside);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, reposition]);

  const popStyle: CSSProperties | undefined = pos
    ? { position: "fixed", top: pos.top, left: pos.left, right: "auto" }
    : undefined;

  return (
    <details
      ref={detailsRef}
      className="info"
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary ref={summaryRef} aria-label={label} title={label}>
        ?
      </summary>
      <div ref={popRef} className="info-pop" role="note" style={popStyle}>
        {children}
      </div>
    </details>
  );
}

export function Callout({
  tone = "neutral",
  children,
  info,
}: {
  tone?: "neutral" | "warn" | "shared" | "hypo" | "gray";
  children: ReactNode;
  info?: ReactNode;
}) {
  return (
    <div className={`callout callout-${tone}`}>
      <span className="callout-text">{children}</span>
      {info && <Info>{info}</Info>}
    </div>
  );
}

export function Stat({
  label,
  value,
  unit,
  sub,
  prov,
  tone,
  info,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  sub?: ReactNode;
  prov?: ProvenanceTag;
  tone?: "gray" | "hypo";
  info?: ReactNode;
}) {
  return (
    <div className={`stat ${tone ? `stat-${tone}` : ""}`}>
      <div className="stat-head">
        <span className="stat-label">{label}</span>
        {prov && <Prov tag={prov} />}
      </div>
      <div className="stat-value">
        <span className="num">{value}</span>
        {unit && <span className="stat-unit">{unit}</span>}
        {info && <Info>{info}</Info>}
      </div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

export function Kv({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v]) => (
        <div key={k} className="kv-row">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Section({
  title,
  prov,
  aside,
  children,
}: {
  title: string;
  prov?: ProvenanceTag;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="section">
      <header className="section-head">
        <h3>{title}</h3>
        <span className="section-aside">
          {aside}
          {prov && <Prov tag={prov} />}
        </span>
      </header>
      {children}
    </section>
  );
}

export function Skeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="skeleton" aria-busy="true" aria-label="Loading">
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className="skeleton-line" style={{ width: `${92 - i * 14}%` }} />
      ))}
    </div>
  );
}

export function SourceChip({ live, liveLabel, fallbackLabel, reason }: {
  live: boolean;
  liveLabel: string;
  fallbackLabel: string;
  reason?: string;
}) {
  return (
    <span className={`chip-src ${live ? "is-live" : "is-fallback"}`} title={live ? liveLabel : `${fallbackLabel}${reason ? ` (${reason})` : ""}`}>
      <span className="dot" aria-hidden="true" />
      {live ? liveLabel : fallbackLabel}
    </span>
  );
}

/** Fixed-decimal number with a typographic minus (never "-0.0"). */
export const fmt = (n: number, d = 1) => {
  const s = n.toFixed(d);
  return Number(s) === 0 ? (0).toFixed(d) : s.replace("-", "−");
};
export const signed = (n: number, d = 1) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${fmt(Math.abs(n), d)}`;
