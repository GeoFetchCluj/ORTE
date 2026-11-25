import type { ReactNode } from "react";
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
 * the DOM (verifiable in tests / screen readers) but only expands on demand.
 */
export function Info({ label = "More information", children }: { label?: string; children: ReactNode }) {
  return (
    <details className="info">
      <summary aria-label={label} title={label}>
        ?
      </summary>
      <div className="info-pop" role="note">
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
