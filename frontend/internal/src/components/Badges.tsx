import type { DataOrigin } from "../api/client";
import type { ProvenanceTag } from "../types/contracts";

const PROVENANCE_HELP: Record<ProvenanceTag, string> = {
  OBSERVED:
    "OBSERVED — satellite LST, EGMS, EMSC, official CFR XML timetable, Infofer feed.",
  MODELED:
    "MODELED — Piloto et al. railtemp full-sun/shade rail temperature, idealized axial stress, adaptive ETA.",
  HYPOTHETICAL:
    "HYPOTHETICAL — manual What-If speed caps, schematic single-track DES, synthetic Demo Replay.",
};

export function ProvenanceBadge({ tag }: { tag: ProvenanceTag }) {
  return (
    <span className={`prov prov-${tag.toLowerCase()}`} title={PROVENANCE_HELP[tag]}>
      {tag}
    </span>
  );
}

export function DataOriginBadge({
  label,
  origin,
  reason,
}: {
  label: string;
  origin: DataOrigin | "LOADING" | "ERROR";
  reason?: string;
}) {
  const text =
    origin === "LIVE_API"
      ? "Live API"
      : origin === "OFFLINE_FIXTURE"
        ? "Offline fixtures"
        : origin === "LOADING"
          ? "Loading…"
          : "Unavailable";
  const title =
    origin === "LIVE_API"
      ? `${label}: internal_api (:8001)`
      : origin === "OFFLINE_FIXTURE"
        ? `${label}: contracts/fixtures/ (fallback — ${reason ?? "API unavailable"})`
        : `${label}: ${reason ?? text}`;
  return (
    <span className={`origin origin-${origin.toLowerCase()}`} title={title}>
      <span className="origin-dot" aria-hidden="true" />
      <span className="origin-label">{label}</span>
      <span className="origin-text">{text}</span>
    </span>
  );
}
