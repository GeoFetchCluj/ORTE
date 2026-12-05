/**
 * Independent multi-hazard layers (AGENTS.md Guardrail 4), mirroring P3's
 * `backend/internal_api/risk.py` screening rules so offline (fixture) results match the
 * live `/api/internal/segments/{id}/risk` signals exactly.
 *
 * Each layer keeps its own physical unit, timestamp, source, confidence and provenance.
 * Nothing here combines values across layers: the only cross-layer logic is COUNTING which
 * independent screening signals are active ("At least 2 signals active") or missing
 * ("Missing observation"). Rules are inspection-priority screening, not safety limits.
 */
import { THERMAL_CONFIDENCE_BASIS, thermalConfidence } from "./thermal";
import type { HazardObservation, HazardType, SegmentThermalObservation } from "../types/contracts";

export type LayerId = "THERMAL_LST" | HazardType;
export type SignalStatus = "ACTIVE" | "INACTIVE" | "MISSING" | "UNCLASSIFIED";

interface UnitRule {
  units: string[];
  isActive: (value: number) => boolean;
  text: string;
}

export interface LayerDef {
  id: LayerId;
  label: string;
  /** Display unit(s) of the layer. */
  unit: string;
  source: string;
  /** Screening rule shown verbatim in the UI (same text as P3's risk.py). */
  ruleText: string;
  rules: UnitRule[];
  caveat?: string;
}

/** D-48 screening thresholds (identical to P3 `risk.py`, D-51). Screening, not safety limits. */
export const THERMAL_ANOMALY_ACTIVE_C = 5.0;
export const EGMS_ACTIVE_MM_YR = 5.0;
export const PRECIPITATION_ACTIVE_MM = 60.0;
export const FROST_ACTIVE_C = -15.0;
export const SEISMIC_ACTIVE_ML = 4.5;
export const VEGETATION_ACTIVE_NDVI = 0.7;

export const LAYERS: LayerDef[] = [
  {
    id: "THERMAL_LST",
    label: "Corridor LST anomaly",
    unit: "°C",
    source: "Landsat 9 TIRS-2 · latest DAY scene",
    ruleText: `anomaly ≥ +${THERMAL_ANOMALY_ACTIVE_C.toFixed(1)} °C (GRAY < 50 % = missing)`,
    rules: [{ units: ["°C"], isActive: (v) => v >= THERMAL_ANOMALY_ACTIVE_C, text: "anomaly ≥ +5.0 °C" }],
  },
  {
    id: "EGMS_GROUND_MOTION",
    label: "EGMS InSAR ground motion",
    unit: "mm/yr",
    source: "Copernicus EGMS",
    ruleText: "|velocity| ≥ 5.0 mm/yr",
    rules: [{ units: ["mm/yr", "mm/year"], isActive: (v) => Math.abs(v) >= EGMS_ACTIVE_MM_YR, text: "|velocity| ≥ 5.0 mm/yr" }],
    caveat:
      "Predeal–Timișu de Sus (28 May 2025) is a post-event corridor case study and monitoring context, not a retrospective prediction.",
  },
  {
    id: "PRECIPITATION",
    label: "Precipitation",
    unit: "mm",
    source: "ERA5-Land / Open-Meteo",
    ruleText: `accumulation ≥ ${PRECIPITATION_ACTIVE_MM.toFixed(1)} mm (severe 72 h storm)`,
    rules: [
      { units: ["mm"], isActive: (v) => v >= PRECIPITATION_ACTIVE_MM, text: "accumulation ≥ 60.0 mm (severe 72 h storm)" },
    ],
  },
  {
    id: "FROST_SNOW",
    label: "Frost / snow",
    unit: "°C | %",
    source: "ERA5-Land / CLMS",
    ruleText: `temperature ≤ ${FROST_ACTIVE_C.toFixed(1)} °C | snow cover ≥ 50 %`,
    rules: [
      {
        units: ["°c", "degc", "c"],
        isActive: (v) => v <= FROST_ACTIVE_C,
        text: "temperature ≤ −15.0 °C (severe CWR tensile freeze)",
      },
      { units: ["%"], isActive: (v) => v >= 50, text: "snow cover fraction ≥ 50 %" },
    ],
  },
  {
    id: "SEISMIC_EMSC",
    label: "Seismic event",
    unit: "M_L",
    source: "EMSC-CSEM FDSN",
    ruleText: `magnitude ≥ ${SEISMIC_ACTIVE_ML.toFixed(1)} M_L`,
    rules: [
      {
        units: ["m_l", "ml"],
        isActive: (v) => v >= SEISMIC_ACTIVE_ML,
        text: "magnitude ≥ 4.5 M_L (post-quake rail inspection trigger)",
      },
    ],
  },
  {
    id: "VEGETATION_NDVI",
    label: "Vegetation (NDVI)",
    unit: "NDVI",
    source: "Sentinel-2 L2A",
    ruleText: `NDVI ≥ ${VEGETATION_ACTIVE_NDVI.toFixed(2)} (dense canopy)`,
    rules: [{ units: ["ndvi"], isActive: (v) => v >= VEGETATION_ACTIVE_NDVI, text: "NDVI ≥ 0.70 (dense canopy)" }],
    caveat: "Seasonal vegetation context only: Sentinel-2 does not detect fallen trees in real time.",
  },
];

export const LAYER_BY_ID = new Map(LAYERS.map((l) => [l.id, l]));

/** One independent layer's screening status for one segment — always single-unit. */
export interface LayerSignal {
  layer: LayerId;
  status: SignalStatus;
  value: number | null;
  unit: string | null;
  acq_time_utc: string | null;
  source: string | null;
  confidence: HazardObservation["confidence"] | null;
  provenance: "OBSERVED" | "MODELED" | null;
  notes?: string | null;
  /** D-48: how `confidence` was derived (thermal layer: clear-sky radiometric coverage). */
  confidenceBasis?: string | null;
  rule: string;
  count: number;
}

const fold = (u: string) => u.trim().toLowerCase();

function hazardSignal(def: LayerDef, observations: HazardObservation[]): LayerSignal {
  const base = { layer: def.id, rule: def.ruleText, count: observations.length };
  if (!observations.length) {
    return { ...base, status: "MISSING", value: null, unit: null, acq_time_utc: null, source: null, confidence: null, provenance: null };
  }
  // Several observations of one layer: report the most recent; never average them.
  const latest = observations.reduce((a, b) => (b.acq_time_utc > a.acq_time_utc ? b : a));
  const rule = def.rules.find((r) => r.units.map(fold).includes(fold(latest.unit)));
  const status: SignalStatus =
    latest.confidence === "INSUFFICIENT" ? "MISSING" : !rule ? "UNCLASSIFIED" : rule.isActive(latest.value) ? "ACTIVE" : "INACTIVE";
  return {
    ...base,
    status,
    value: latest.value,
    unit: latest.unit,
    acq_time_utc: latest.acq_time_utc,
    source: latest.source,
    confidence: latest.confidence,
    provenance: latest.provenance,
    notes: latest.notes,
    rule: rule ? rule.text : `no rule for unit "${latest.unit}"; ${def.ruleText}`,
  };
}

function thermalSignal(observations: SegmentThermalObservation[]): LayerSignal {
  const def = LAYER_BY_ID.get("THERMAL_LST")!;
  const base = { layer: "THERMAL_LST" as const, rule: def.ruleText, count: observations.length };
  if (!observations.length) {
    return { ...base, status: "MISSING", value: null, unit: null, acq_time_utc: null, source: null, confidence: null, provenance: null };
  }
  const latest = observations.reduce((a, b) => (b.acq_time_utc > a.acq_time_utc ? b : a));
  const anomaly = latest.lst_anomaly_c;
  // GRAY (< 50 % coverage) rows carry no anomaly: a missing observation, never a zero.
  const status: SignalStatus =
    anomaly === null || latest.valid_coverage_pct < 50 ? "MISSING" : anomaly >= THERMAL_ANOMALY_ACTIVE_C ? "ACTIVE" : "INACTIVE";
  return {
    ...base,
    status,
    value: status === "MISSING" ? null : anomaly,
    unit: "°C",
    acq_time_utc: latest.acq_time_utc,
    source: `${latest.source_sensor} ${latest.scene_id} (${latest.native_resolution_m} m native)`,
    confidence: thermalConfidence(latest),
    confidenceBasis: THERMAL_CONFIDENCE_BASIS,
    provenance: "OBSERVED",
  };
}

/**
 * Client-side mirror of `build_segment_risk` signals: thermal from the segment's latest
 * DAY observation, every hazard layer from its latest observation.
 */
export function computeSignals(
  hazards: HazardObservation[],
  dayThermal: SegmentThermalObservation[],
): LayerSignal[] {
  const out: LayerSignal[] = [thermalSignal(dayThermal.filter((o) => o.pass_type === "DAY"))];
  for (const def of LAYERS) {
    if (def.id === "THERMAL_LST") continue;
    out.push(hazardSignal(def, hazards.filter((h) => h.hazard_type === def.id)));
  }
  return out;
}

/** Shape of one `signals[]` item in P3's `SegmentRiskDetail`. */
export interface ServerSignal {
  signal_type: LayerId;
  status: "ACTIVE" | "NOT_ACTIVE" | "MISSING_OBSERVATION" | "UNCLASSIFIED";
  value?: number | null;
  unit?: string | null;
  acq_time_utc?: string | null;
  source?: string | null;
  confidence?: HazardObservation["confidence"] | null;
  provenance?: "OBSERVED" | "MODELED" | null;
  observation_count: number;
  screening_rule: string;
  confidence_basis?: string | null;
}

const STATUS_FROM_SERVER: Record<ServerSignal["status"], SignalStatus> = {
  ACTIVE: "ACTIVE",
  NOT_ACTIVE: "INACTIVE",
  MISSING_OBSERVATION: "MISSING",
  UNCLASSIFIED: "UNCLASSIFIED",
};

export function fromServerSignals(signals: ServerSignal[]): LayerSignal[] {
  return signals
    .filter((s) => LAYER_BY_ID.has(s.signal_type))
    .map((s) => ({
      layer: s.signal_type,
      status: STATUS_FROM_SERVER[s.status] ?? "UNCLASSIFIED",
      value: s.value ?? null,
      unit: s.unit ?? null,
      acq_time_utc: s.acq_time_utc ?? null,
      source: s.source ?? null,
      confidence: s.confidence ?? null,
      provenance: s.provenance ?? null,
      confidenceBasis: s.confidence_basis ?? null,
      rule: s.screening_rule,
      count: s.observation_count,
    }));
}

export interface SignalCount {
  active: LayerId[];
  missing: LayerId[];
}

/** Count independent signals over the ENABLED layers only. */
export function countSignals(signals: LayerSignal[], enabled: LayerId[]): SignalCount {
  const active: LayerId[] = [];
  const missing: LayerId[] = [];
  for (const s of signals) {
    if (!enabled.includes(s.layer)) continue;
    if (s.status === "ACTIVE") active.push(s.layer);
    else if (s.status === "MISSING") missing.push(s.layer);
  }
  return { active, missing };
}

export type HazardFilter = "AT_LEAST_2_ACTIVE" | "MISSING_OBSERVATION";

export const FILTER_LABEL: Record<HazardFilter, string> = {
  AT_LEAST_2_ACTIVE: "At least 2 signals active",
  MISSING_OBSERVATION: "Missing observation",
};

export function matchesFilter(c: SignalCount, filter: HazardFilter): boolean {
  return filter === "AT_LEAST_2_ACTIVE" ? c.active.length >= 2 : c.missing.length > 0;
}
