/**
 * Gate 4 polish (D-61 / D-62 / D-66):
 * - Live Right Now card helpers & zero forbidden operational wording
 * - Viewport-clamped Info (?) popover positioning (flips upward near bottom, clamps horizontally)
 * - Default Online basemap = true with graceful offline degradation
 * - All-corridor AI thermal sharpening (M300 same-day check + M800/M500 zero-shot gap-filling)
 * - Offline-reproducible Romania ADM0 national border GeoJSON
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import romaniaBorderRaw from "@processed/romania_border.geojson?raw";
import thermalSharpeningFixture from "@fixtures/thermal_sharpening_demo.json";
import {
  DEFAULT_SHOW_BASEMAP,
  LIVE_GUARDRAIL_NOTE,
  clampPopoverPosition,
  stressRegimeLabel,
  stressRegimeTone,
} from "../lib/live";
import { errorVsLandsat, rejectReason, rowFor } from "../lib/sharpening";
import type { ThermalSharpeningResponse } from "../types/contracts";

const repo = path.resolve(__dirname, "../../../..");

describe("D-66 viewport-clamped Info (?) popover", () => {
  it("opens below the anchor when there is plenty of room and clamps right edge", () => {
    const pos = clampPopoverPosition(
      { top: 100, bottom: 118, left: 1380, right: 1398 },
      { width: 300, height: 140 },
      { width: 1440, height: 900 },
    );
    expect(pos.placement).toBe("below");
    expect(pos.top).toBe(124);
    expect(pos.left + 300).toBeLessThanOrEqual(1440 - 12);
    expect(pos.left).toBeGreaterThanOrEqual(12);
  });

  it("flips upward near the bottom of the viewport (legend & footer ? buttons)", () => {
    const pos = clampPopoverPosition(
      { top: 860, bottom: 878, left: 40, right: 58 },
      { width: 300, height: 180 },
      { width: 1440, height: 900 },
    );
    expect(pos.placement).toBe("above");
    expect(pos.top).toBeLessThan(860);
    expect(pos.top).toBeGreaterThanOrEqual(12);
    expect(pos.left).toBeGreaterThanOrEqual(12);
  });

  it("clamps horizontally inside narrow viewports without ever overflowing left", () => {
    const pos = clampPopoverPosition(
      { top: 400, bottom: 418, left: 4, right: 22 },
      { width: 300, height: 120 },
      { width: 360, height: 800 },
    );
    expect(pos.left).toBeGreaterThanOrEqual(12);
    expect(pos.left + 300).toBeLessThanOrEqual(360 - 12);
  });
});

describe("D-61 Live Right Now helpers & guardrails", () => {
  it("maps UIC 60 stress regimes to honest labels and tones", () => {
    expect(stressRegimeLabel("TENSILE_WINTER")).toMatch(/tensile/i);
    expect(stressRegimeLabel("COMPRESSIVE_SUMMER")).toMatch(/compressive/i);
    expect(stressRegimeLabel("NEUTRAL")).toMatch(/neutral/i);
    expect(stressRegimeTone("TENSILE_WINTER")).toBe("winter");
    expect(stressRegimeTone("COMPRESSIVE_SUMMER")).toBe("summer");
    expect(stressRegimeTone("NEUTRAL")).toBe("neutral");
  });

  it("guardrail note cites AGIFER 46 °C and EU Reg 402/2013 and contains zero forbidden safety orders", () => {
    expect(LIVE_GUARDRAIL_NOTE).toMatch(/46\s*°C/);
    expect(LIVE_GUARDRAIL_NOTE).toMatch(/402\/2013/);
    expect(LIVE_GUARDRAIL_NOTE).not.toMatch(/certified safe speed|speed restriction order|automatic dispatch command/i);
  });

  it("defaults Online basemap to true (gracefully offline-safe)", () => {
    expect(DEFAULT_SHOW_BASEMAP).toBe(true);
  });

  it("fetchLiveConditions never substitutes an offline fixture", () => {
    const src = readFileSync(path.resolve(__dirname, "../api/client.ts"), "utf8");
    const fn = src.slice(src.indexOf("export async function fetchLiveConditions"));
    expect(fn.slice(0, fn.indexOf("\n}\n"))).not.toMatch(/live_conditions_demo|FIXTURE/);
  });
});

describe("D-62 all-corridor AI thermal sharpening (M300 + M800/M500 gap-filling)", () => {
  const base = thermalSharpeningFixture as unknown as ThermalSharpeningResponse;
  const multiCorridor: ThermalSharpeningResponse = {
    summary: base.summary,
    segments: [
      ...base.segments,
      {
        segment_id: "M800_SEG_120",
        corridor_id: "M800",
        s3_1km_lst_c: 44.1,
        sharpened_100m_lst_c: 45.8,
        l9_100m_observed_lst_c: null,
        residual_c: 1.7,
        model_name: "MLP_NEURAL_RESIDUAL",
        provenance: "MODELED",
      },
      {
        segment_id: "M500_SEG_050",
        corridor_id: "M500",
        s3_1km_lst_c: 41.2,
        sharpened_100m_lst_c: 39.9,
        l9_100m_observed_lst_c: null,
        residual_c: -1.3,
        model_name: "MLP_NEURAL_RESIDUAL",
        provenance: "MODELED",
      },
    ],
  };

  it("accepts M800 and M500 zero-shot gap-filling rows (l9_100m_observed_lst_c === null)", () => {
    expect(rejectReason(multiCorridor)).toBeNull();
    const m800 = rowFor(multiCorridor, "M800_SEG_120")!;
    expect(m800.sharpened_100m_lst_c).toBe(45.8);
    expect(m800.l9_100m_observed_lst_c).toBeNull();
    expect(errorVsLandsat(m800)).toBeNull();
  });

  it("fetchThermalSharpening defaults to corridor_id=ALL so all 3 deep corridors are covered", () => {
    const src = readFileSync(path.resolve(__dirname, "../api/client.ts"), "utf8");
    expect(src).toMatch(/fetchThermalSharpening[\s\S]{0,120}corridorId[^=]*=\s*"ALL"/);
  });
});

describe("D-66 Romania ADM0 national outline", () => {
  it("bundles a valid GeoJSON FeatureCollection offline from data/processed/romania_border.geojson", () => {
    const fc = JSON.parse(romaniaBorderRaw) as GeoJSON.FeatureCollection;
    expect(fc.type).toBe("FeatureCollection");
    expect(fc.features.length).toBeGreaterThanOrEqual(1);
    const geom = fc.features[0].geometry;
    expect(["Polygon", "MultiPolygon"]).toContain(geom.type);
    expect(readFileSync(path.join(repo, "frontend/internal/src/components/ThermalMap.tsx"), "utf8")).toContain("romania-border");
  });
});
