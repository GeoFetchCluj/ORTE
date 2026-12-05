/**
 * D-52 / D-53 / D-54 Sentinel-3 1 km → 100 m residual thermal sharpening (MODELED).
 *
 * Display rules (Guardrails 1 & 2):
 *  - The neural-net 100 m value is MODELED, always. The 1 km Sentinel-3 cell and the
 *    100 m Landsat 9 value it is checked against are OBSERVED.
 *  - A payload that is not MODELED, or claims AIM Space data, is rejected (not shown).
 *  - A segment whose 1 km cell is cloud-masked has no sharpened value: never filled.
 *  - The bundled contract fixture is never shown as live (no offline substitution).
 */
import type {
  ThermalSharpeningModelScore,
  ThermalSharpeningResponse,
  ThermalSharpeningSegmentRow,
} from "../types/contracts";

/** The two adjacent Brazi segments that share one 1 km Sentinel-3 cell (D-54 sub-pixel proof). */
export const BRAZI_PROOF_IDS = ["M300_SEG_117", "M300_SEG_118"] as const;

export type SharpeningLoad =
  | { state: "loading" }
  | { state: "ok"; data: ThermalSharpeningResponse }
  | { state: "unavailable"; reason: string };

/** Validate a live payload; returns a reason string when it must not be displayed. */
export function rejectReason(body: unknown): string | null {
  const b = body as Partial<ThermalSharpeningResponse> | null;
  if (!b || typeof b !== "object" || !b.summary || !Array.isArray(b.segments)) return "unrecognised payload";
  if (b.summary.provenance !== "MODELED") return "summary is not tagged MODELED";
  if (b.summary.aim_space_used !== false) return "summary does not confirm zero AIM Space data";
  if (!Array.isArray(b.summary.models) || b.summary.models.length < 2) return "benchmark has fewer than 2 models";
  for (const r of b.segments) {
    if (r.provenance !== "MODELED") return `row ${r.segment_id} is not tagged MODELED`;
    if (r.s3_1km_lst_c === null && r.sharpened_100m_lst_c !== null) return `row ${r.segment_id} fills a cloud-masked cell`;
  }
  return null;
}

export function rowFor(data: ThermalSharpeningResponse, segmentId: string): ThermalSharpeningSegmentRow | null {
  return data.segments.find((r) => r.segment_id === segmentId) ?? null;
}

/** Signed model error against the same-day OBSERVED Landsat 9 value, when both exist. */
export function errorVsLandsat(row: ThermalSharpeningSegmentRow): number | null {
  if (row.sharpened_100m_lst_c === null || row.l9_100m_observed_lst_c === null) return null;
  return row.sharpened_100m_lst_c - row.l9_100m_observed_lst_c;
}

/** Benchmark ordered worst → best RMSE, flagging the winner named by the summary. */
export function benchmark(data: ThermalSharpeningResponse): (ThermalSharpeningModelScore & { winner: boolean })[] {
  return [...data.summary.models]
    .sort((a, b) => b.rmse_c - a.rmse_c)
    .map((m) => ({ ...m, winner: m.model_name === data.summary.winning_model }));
}

const MODEL_LABEL: Record<string, string> = {
  RAW_S3_1KM: "Raw Sentinel-3 1 km",
  S3_SOLAR_BIAS_36MIN: "S3 + solar-time bias",
  TSHARP_RIDGE_RESIDUAL: "TsHARP ridge",
  HIST_GBDT_RESIDUAL: "Gradient-boosted trees",
  MLP_NEURAL_RESIDUAL: "Neural network (MLP)",
};
export const modelLabel = (name: string) => MODEL_LABEL[name] ?? name.replace(/_/g, " ").toLowerCase();

/**
 * The sub-pixel proof: two segments in the SAME 1 km cell are told apart by the model.
 * Returns null unless both rows exist, share the S3 value and have modeled + observed values.
 */
export function subPixelProof(data: ThermalSharpeningResponse) {
  const [a, b] = BRAZI_PROOF_IDS.map((id) => rowFor(data, id));
  if (!a || !b) return null;
  if (a.s3_1km_lst_c === null || b.s3_1km_lst_c === null || a.s3_1km_lst_c !== b.s3_1km_lst_c) return null;
  if (a.sharpened_100m_lst_c === null || b.sharpened_100m_lst_c === null) return null;
  if (a.l9_100m_observed_lst_c === null || b.l9_100m_observed_lst_c === null) return null;
  return {
    s3: a.s3_1km_lst_c,
    rows: [a, b] as const,
    modeledSpread: Math.abs(a.sharpened_100m_lst_c - b.sharpened_100m_lst_c),
    observedSpread: Math.abs(a.l9_100m_observed_lst_c - b.l9_100m_observed_lst_c),
  };
}
