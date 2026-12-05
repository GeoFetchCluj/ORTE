/**
 * Gate 4 (D-46 / D-48 / D-52 / D-55): multi-scale map rules, calibrated hazard thresholds,
 * thermal confidence tiers, MODELED thermal sharpening parsing, DES takeaway copy.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import thermalSharpeningFixture from "@fixtures/thermal_sharpening_demo.json";
import { FIXTURE_CORRIDORS, FIXTURE_SEGMENTS, FIXTURE_THERMAL } from "../data/fixtures";
import { LAYER_BY_ID, computeSignals, countSignals, matchesFilter } from "../lib/hazards";
import {
  MACRO_ZOOM_MAX,
  S3_RAMP,
  backdropOpacityExpression,
  corridorStatus,
  imageCorners,
  rampGradient,
  scaleMode,
  scalePill,
} from "../lib/multiscale";
import { BRAZI_PROOF_IDS, benchmark, errorVsLandsat, rejectReason, rowFor, subPixelProof } from "../lib/sharpening";
import { DES_DEFAULT_REQUEST, desTakeaway, localDes, splitWaits } from "../lib/simulators";
import { SCOREBOARD_STORY, STORIES } from "../lib/story";
import { CONFIDENCE_RANGE, THERMAL_CONFIDENCE_BASIS, thermalConfidence } from "../lib/thermal";
import type { HazardObservation, SegmentThermalObservation, ThermalSharpeningResponse } from "../types/contracts";

const repo = path.resolve(__dirname, "../../../..");

describe("D-46 multi-scale map", () => {
  it("switches macro ↔ micro exactly at zoom 8.5", () => {
    expect(MACRO_ZOOM_MAX).toBe(8.5);
    expect(scaleMode(6.3)).toBe("MACRO");
    expect(scaleMode(8.49)).toBe("MACRO");
    expect(scaleMode(8.5)).toBe("MICRO");
    expect(scaleMode(12)).toBe("MICRO");
  });

  it("scale pill states honest native resolutions (S3 1 km, L9 100 m on a 30 m grid)", () => {
    const macro = scalePill("MACRO", "M300");
    expect(`${macro.scale} · ${macro.sensor} · ${macro.where}`).toBe("Macro · Sentinel-3 1 km native · All Romania");
    const micro = scalePill("MICRO", "M300");
    expect(`${micro.scale} · ${micro.sensor} · ${micro.where}`).toBe("Micro · Landsat 9 100 m native (30 m grid) · M300");
    expect(micro.sensor).not.toMatch(/(^|\D)30 m native/);
  });

  it("fades the 1 km backdrop out before the corridor view", () => {
    const expr = backdropOpacityExpression(0.8) as [string, unknown, unknown, number, number, number, number];
    expect(expr[0]).toBe("interpolate");
    expect(expr[5]).toBe(MACRO_ZOOM_MAX);
    expect(expr[6]).toBe(0);
    expect(expr[3]).toBeLessThan(MACRO_ZOOM_MAX);
  });

  it("maps WGS84 bounds to image corners TL, TR, BR, BL", () => {
    expect(imageCorners([19.7687, 43.4937, 30.0265, 48.4016])).toEqual([
      [19.7687, 48.4016],
      [30.0265, 48.4016],
      [30.0265, 43.4937],
      [19.7687, 43.4937],
    ]);
  });

  it("legend ramp uses P2's committed PNG colour stops (22 → 52 °C)", () => {
    const src = readFileSync(path.join(repo, "pipeline/national_assets.py"), "utf8");
    const stops = [...src.matchAll(/\((\d+\.0), \((\d+), (\d+), (\d+)\)\)/g)].map((m) => [
      Number(m[1]),
      `#${[m[2], m[3], m[4]].map((v) => Number(v).toString(16).padStart(2, "0")).join("").toUpperCase()}`,
    ]);
    expect(stops).toEqual(S3_RAMP.map(([t, c]) => [t, c]));
    expect(rampGradient(S3_RAMP)).toMatch(/^linear-gradient\(90deg, #2563EB 0\.0%/);
  });

  it("flags catalog corridors whose 100 m segments are not loaded yet", () => {
    const st = corridorStatus(FIXTURE_CORRIDORS, FIXTURE_SEGMENTS);
    expect(st.find((c) => c.corridor_id === "M300")!.loadedSegments).toBeGreaterThan(0);
    expect(st.find((c) => c.corridor_id === "M800")!.loadedSegments).toBe(0);
    expect(st.find((c) => c.corridor_id === "M500")!.loadedSegments).toBe(0);
  });

  it("numbers five story presets, scoreboard last (key 5)", () => {
    expect(STORIES.map((s) => s.id)).toEqual([1, 2, 3, 4, 5]);
    expect(STORIES[0].label).toMatch(/Romania/);
    expect(SCOREBOARD_STORY).toBe(5);
    expect(STORIES[4].label).toMatch(/scoreboard/i);
  });
});

describe("D-48 calibrated hazard thresholds (mirror P3 risk.py)", () => {
  const h = (hazard_type: HazardObservation["hazard_type"], value: number, unit: string): HazardObservation => ({
    segment_id: "X",
    hazard_type,
    value,
    unit,
    acq_time_utc: "2024-07-09T00:00:00Z",
    source: "test",
    confidence: "HIGH",
    provenance: "OBSERVED",
  });
  const status = (obs: HazardObservation) => computeSignals([obs], []).find((s) => s.layer === obs.hazard_type)!.status;

  it.each([
    ["PRECIPITATION", 59.9, "mm", "INACTIVE"],
    ["PRECIPITATION", 60.0, "mm", "ACTIVE"],
    ["FROST_SNOW", -14.9, "°C", "INACTIVE"],
    ["FROST_SNOW", -15.0, "°C", "ACTIVE"],
    ["FROST_SNOW", 50, "%", "ACTIVE"],
    ["SEISMIC_EMSC", 4.3, "M_L", "INACTIVE"],
    ["SEISMIC_EMSC", 4.5, "M_L", "ACTIVE"],
    ["VEGETATION_NDVI", 0.69, "NDVI", "INACTIVE"],
    ["VEGETATION_NDVI", 0.7, "NDVI", "ACTIVE"],
    ["EGMS_GROUND_MOTION", -4.9, "mm/yr", "INACTIVE"],
    ["EGMS_GROUND_MOTION", -5.0, "mm/yr", "ACTIVE"],
  ] as const)("%s %s %s → %s", (type, value, unit, expected) => {
    expect(status(h(type, value, unit))).toBe(expected);
  });

  it("publishes the same rule wording as P3 (risk.py)", () => {
    const py = readFileSync(path.join(repo, "backend/internal_api/risk.py"), "utf8");
    for (const phrase of ["severe 72 h storm", "severe CWR tensile freeze", "post-quake rail inspection trigger", "dense canopy"]) {
      expect(py).toContain(phrase);
    }
    expect(LAYER_BY_ID.get("PRECIPITATION")!.ruleText).toContain("60.0 mm");
    expect(LAYER_BY_ID.get("FROST_SNOW")!.ruleText).toContain("-15.0 °C");
    expect(LAYER_BY_ID.get("SEISMIC_EMSC")!.ruleText).toContain("4.5 M_L");
    expect(LAYER_BY_ID.get("VEGETATION_NDVI")!.ruleText).toContain("0.70");
  });

  it("thermal anomaly +5.0 °C plus EGMS still makes 'At least 2 signals active'", () => {
    const thermal = { ...FIXTURE_THERMAL[0], lst_anomaly_c: 5.0, valid_coverage_pct: 90 };
    const c = countSignals(computeSignals([h("EGMS_GROUND_MOTION", -6, "mm/yr")], [thermal]), [...LAYER_BY_ID.keys()]);
    expect(matchesFilter(c, "AT_LEAST_2_ACTIVE")).toBe(true);
  });
});

describe("D-48 thermal observation confidence", () => {
  const o = (pct: number, lst: number | null = 40): SegmentThermalObservation => ({
    ...FIXTURE_THERMAL[0],
    valid_coverage_pct: pct,
    lst_median_c: lst,
  });
  it("tiers clear-sky coverage HIGH ≥ 95 / MEDIUM 80–95 / LOW 50–80 / INSUFFICIENT < 50", () => {
    expect(thermalConfidence(o(100))).toBe("HIGH");
    expect(thermalConfidence(o(95))).toBe("HIGH");
    expect(thermalConfidence(o(94.9))).toBe("MEDIUM");
    expect(thermalConfidence(o(80))).toBe("MEDIUM");
    expect(thermalConfidence(o(79.9))).toBe("LOW");
    expect(thermalConfidence(o(50))).toBe("LOW");
    expect(thermalConfidence(o(49.9))).toBe("INSUFFICIENT");
    expect(thermalConfidence(o(99, null))).toBe("INSUFFICIENT");
    expect(thermalConfidence(undefined)).toBe("INSUFFICIENT");
    expect(CONFIDENCE_RANGE.INSUFFICIENT).toMatch(/GRAY/);
  });

  it("offline basis text is identical to P3's confidence_basis and never claims rail precision", () => {
    const py = readFileSync(path.join(repo, "backend/internal_api/risk.py"), "utf8");
    const pyText = /THERMAL_CONFIDENCE_BASIS = \(([\s\S]*?)\)\n/.exec(py)![1].replace(/"\s*\n\s*"/g, "").replace(/^\s*"|"\s*$/g, "");
    expect(THERMAL_CONFIDENCE_BASIS).toBe(pyText);
    expect(THERMAL_CONFIDENCE_BASIS).toMatch(/Not rail-head thermometer precision/);
  });

  it("offline thermal signal carries the tier and basis", () => {
    const s = computeSignals([], [o(88)]).find((x) => x.layer === "THERMAL_LST")!;
    expect(s.confidence).toBe("MEDIUM");
    expect(s.confidenceBasis).toBe(THERMAL_CONFIDENCE_BASIS);
  });
});

describe("D-52 thermal sharpening (MODELED) parsing", () => {
  // The committed P2 artifact values (D-54), reconstructed as P3 serves them.
  const live: ThermalSharpeningResponse = {
    summary: {
      ...(thermalSharpeningFixture as unknown as ThermalSharpeningResponse).summary,
      winning_model: "MLP_NEURAL_RESIDUAL",
      training_pixel_count: 25000,
      baseline_s3_rmse_c: 2.846,
      winning_model_rmse_c: 1.384,
      rmse_reduction_pct: 51.38,
      models: [
        { model_name: "RAW_S3_1KM", model_family: "BASELINE", rmse_c: 2.846, mae_c: 2.28, r2: 0.8511, bias_c: -0.353, rmse_improvement_vs_s3_pct: 0 },
        { model_name: "S3_SOLAR_BIAS_36MIN", model_family: "BASELINE", rmse_c: 2.825, mae_c: 2.287, r2: 0.8532, bias_c: -0.001, rmse_improvement_vs_s3_pct: 0.73 },
        { model_name: "TSHARP_RIDGE_RESIDUAL", model_family: "LINEAR_TSHARP", rmse_c: 1.553, mae_c: 1.181, r2: 0.9556, bias_c: -0.002, rmse_improvement_vs_s3_pct: 45.42 },
        { model_name: "HIST_GBDT_RESIDUAL", model_family: "TREE_GBDT", rmse_c: 1.395, mae_c: 1.056, r2: 0.9642, bias_c: 0.002, rmse_improvement_vs_s3_pct: 50.96 },
        { model_name: "MLP_NEURAL_RESIDUAL", model_family: "NEURAL_MLP", rmse_c: 1.384, mae_c: 1.048, r2: 0.9648, bias_c: -0.024, rmse_improvement_vs_s3_pct: 51.38 },
      ],
    },
    segments: [
      { segment_id: "M300_SEG_117", corridor_id: "M300", s3_1km_lst_c: 42.5, sharpened_100m_lst_c: 43.92, l9_100m_observed_lst_c: 44.72, residual_c: 1.42, model_name: "MLP_NEURAL_RESIDUAL", provenance: "MODELED" },
      { segment_id: "M300_SEG_118", corridor_id: "M300", s3_1km_lst_c: 42.5, sharpened_100m_lst_c: 36.94, l9_100m_observed_lst_c: 37.84, residual_c: -5.56, model_name: "MLP_NEURAL_RESIDUAL", provenance: "MODELED" },
      { segment_id: "M300_SEG_050", corridor_id: "M300", s3_1km_lst_c: null, sharpened_100m_lst_c: null, l9_100m_observed_lst_c: null, residual_c: null, model_name: "MLP_NEURAL_RESIDUAL", provenance: "MODELED" },
    ],
  };

  it("accepts a MODELED, AIM-Space-free payload", () => {
    expect(rejectReason(live)).toBeNull();
  });

  it("rejects anything tagged OBSERVED, AIM Space use, or a filled cloud-masked cell", () => {
    expect(rejectReason({ ...live, summary: { ...live.summary, provenance: "OBSERVED" } })).toMatch(/MODELED/);
    expect(rejectReason({ ...live, summary: { ...live.summary, aim_space_used: true } })).toMatch(/AIM Space/);
    const filled = { ...live, segments: [{ ...live.segments[2], sharpened_100m_lst_c: 40 }] };
    expect(rejectReason(filled)).toMatch(/cloud-masked/);
    const obs = { ...live, segments: [{ ...live.segments[0], provenance: "OBSERVED" }] };
    expect(rejectReason(obs)).toMatch(/MODELED/);
    expect(rejectReason(null)).toMatch(/unrecognised/);
  });

  it("orders the 5-fold spatial-block benchmark worst → best and flags the MLP winner", () => {
    const b = benchmark(live);
    expect(b.map((m) => m.rmse_c)).toEqual([2.846, 2.825, 1.553, 1.395, 1.384]);
    expect(b.filter((m) => m.winner).map((m) => m.model_name)).toEqual(["MLP_NEURAL_RESIDUAL"]);
    expect(b[4].r2).toBeCloseTo(0.965, 3);
  });

  it("proves sub-pixel resolution: SEG_117 / SEG_118 share one 42.50 °C cell but split 43.92 vs 36.94 °C", () => {
    expect(BRAZI_PROOF_IDS).toEqual(["M300_SEG_117", "M300_SEG_118"]);
    const p = subPixelProof(live)!;
    expect(p.s3).toBe(42.5);
    expect(p.rows.map((r) => r.sharpened_100m_lst_c)).toEqual([43.92, 36.94]);
    expect(p.rows.map((r) => r.l9_100m_observed_lst_c)).toEqual([44.72, 37.84]);
    expect(p.modeledSpread).toBeCloseTo(6.98, 2);
    expect(p.observedSpread).toBeCloseTo(6.88, 2);
    expect(errorVsLandsat(p.rows[0])).toBeCloseTo(-0.8, 2);
  });

  it("never invents a sharpened value for a cloud-masked cell", () => {
    expect(rowFor(live, "M300_SEG_050")!.sharpened_100m_lst_c).toBeNull();
    expect(errorVsLandsat(rowFor(live, "M300_SEG_050")!)).toBeNull();
    expect(subPixelProof({ ...live, segments: live.segments.slice(0, 1) })).toBeNull();
  });

  it("the client has no fixture fallback for sharpening (503 → unavailable)", () => {
    const src = readFileSync(path.resolve(__dirname, "../api/client.ts"), "utf8");
    const fn = src.slice(src.indexOf("export async function fetchThermalSharpening"));
    expect(fn.slice(0, fn.indexOf("\n}\n"))).not.toMatch(/FIXTURE|thermal_sharpening_demo/);
    expect(src).toMatch(/503/);
  });
});

describe("DES takeaway & labels", () => {
  it("default 'cap only' keeps the opposing train on time and names the planned 8.0 min siding wait", () => {
    const run = localDes({ ...DES_DEFAULT_REQUEST });
    expect(run.plannedWaitMin[0]).toBeCloseTo(8, 6);
    const t = desTakeaway(DES_DEFAULT_REQUEST, run.result, run.plannedWaitMin);
    expect(t.tone).toBe("absorbed");
    expect(t.text).toMatch(/No knock-on delay: R 3002 keeps its timetable/);
    expect(t.text).toMatch(/planned 8\.0 min wait at the passing siding/);
  });

  it("'cap + 10 min late' reports a +10.0 min knock-on cascade onto R 3002", () => {
    const req = { ...DES_DEFAULT_REQUEST, train_a_initial_delay_min: 10 };
    const run = localDes(req);
    const t = desTakeaway(req, run.result, run.plannedWaitMin);
    expect(t.tone).toBe("cascade");
    expect(t.text).toBe(
      "Knock-on cascade: IRN 473 (capped at 60 km/h and 10.0 min late) delays opposing train R 3002 by +10.0 min at the passing siding.",
    );
  });

  it("no cap, no delay: says so plainly", () => {
    const req = { ...DES_DEFAULT_REQUEST, train_a_capped_speed_kmh: 100 };
    const run = localDes(req);
    expect(desTakeaway(req, run.result, run.plannedWaitMin).tone).toBe("none");
  });

  it("splits planned crossing wait from extra knock-on hold, never negative", () => {
    const req = { ...DES_DEFAULT_REQUEST, train_a_initial_delay_min: 10 };
    const run = localDes(req);
    for (const w of splitWaits(run.result, run.plannedWaitMin)) {
      expect(w.planned).toBeGreaterThanOrEqual(0);
      expect(w.extra).toBeGreaterThanOrEqual(0);
    }
  });

  it("copy never turns a scenario into an operational command", () => {
    const run = localDes({ ...DES_DEFAULT_REQUEST, train_a_initial_delay_min: 10 });
    const t = desTakeaway({ ...DES_DEFAULT_REQUEST, train_a_initial_delay_min: 10 }, run.result, run.plannedWaitMin).text;
    expect(t).not.toMatch(/safe speed|speed restriction order|dispatch command|certified/i);
  });
});
