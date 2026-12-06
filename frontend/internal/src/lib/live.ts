/**
 * D-61 live conditions & D-66 UI polish helpers (pure + unit-tested).
 *
 * Guardrails:
 *  - Live weather & EMSC earthquakes are OBSERVED; live UIC 60 rail temp & stress are MODELED.
 *  - Never substitutes an offline fixture for live data: offline / unreachable degrades cleanly.
 *  - Never outputs automated operational safety commands (inspection priority context only).
 */
import type { LiveConditionsResponse, StressRegime } from "../types/contracts";

export type LiveLoad =
  | { state: "loading" }
  | { state: "ok"; data: LiveConditionsResponse }
  | { state: "offline"; reason: string };

/** Online basemap is checked by default; degrades gracefully to offline canvas + border. */
export const DEFAULT_SHOW_BASEMAP = true;

export const LIVE_GUARDRAIL_NOTE =
  "Live meteorological (Open-Meteo, OBSERVED) and seismic (EMSC-CSEM, OBSERVED) feeds paired with " +
  "idealized UIC 60 rail stress (MODELED) for inspection priority context only — never an operational order " +
  "(AGIFER buckling reference 46 °C; automated operational speed orders require EU Regulation 402/2013 certification).";

export function stressRegimeLabel(regime: StressRegime): string {
  if (regime === "TENSILE_WINTER") return "Winter tensile";
  if (regime === "COMPRESSIVE_SUMMER") return "Summer compressive";
  return "Near neutral";
}

export function stressRegimeTone(regime: StressRegime): "winter" | "summer" | "neutral" {
  if (regime === "TENSILE_WINTER") return "winter";
  if (regime === "COMPRESSIVE_SUMMER") return "summer";
  return "neutral";
}

export interface RectBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * Clamp a fixed-position "?" popover strictly inside the viewport.
 * Prefers opening below the trigger, flips above when below would clip, and clamps
 * horizontally inside [margin, viewportWidth - popWidth - margin].
 */
export function clampPopoverPosition(
  trigger: RectBox,
  pop: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 12,
  gap = 6,
): { top: number; left: number; placement: "below" | "above" } {
  const belowTop = trigger.bottom + gap;
  const aboveTop = trigger.top - pop.height - gap;
  const fitsBelow = belowTop + pop.height <= viewport.height - margin;
  const fitsAbove = aboveTop >= margin;

  let top: number;
  let placement: "below" | "above";
  if (fitsBelow || !fitsAbove) {
    placement = "below";
    top = Math.min(belowTop, Math.max(margin, viewport.height - pop.height - margin));
  } else {
    placement = "above";
    top = Math.max(margin, aboveTop);
  }

  // Right-align to trigger by default (matching existing aesthetic), clamped to viewport.
  const preferredLeft = trigger.right - pop.width;
  const maxLeft = Math.max(margin, viewport.width - pop.width - margin);
  const left = Math.min(Math.max(margin, preferredLeft), maxLeft);
  return { top: Math.round(top), left: Math.round(left), placement };
}
