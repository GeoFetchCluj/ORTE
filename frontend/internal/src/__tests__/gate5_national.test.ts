import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BACKDROP_UNDER_RAILS_OPACITY,
  DEFAULT_SHOW_BACKDROP,
  NATIONAL_GUARDRAIL_NOTE,
  NATIONAL_INSUFFICIENT_FILTER,
  NATIONAL_VALID_FILTER,
  featureBounds,
  hubName,
  nationalColor,
  nationalColorExpression,
  nationalLst,
  nationalStatus,
  nationalTooltipHtml,
  nationalWidthExpression,
  networkMeta,
  rampColor,
  topHotspots,
  vsMedian,
  type NationalRailProps,
} from "../lib/national";
import { S3_RAMP } from "../lib/multiscale";
import { INSUFFICIENT_GRAY } from "../lib/thermal";

const base: NationalRailProps = {
  macro_id: "RO_RAIL_0001",
  usage: "main",
  electrified: true,
  length_km: 3.95,
  nearest_hub: "Roșiori Nord (16 km)",
  s3_lst_c: 50.71,
  s3_lst_anomaly_c: 13.47,
  valid_coverage_pct: 100,
  is_cloud_masked: false,
  thermal_status: "VALID",
  native_resolution_m: 1000,
  source_sensor: "SENTINEL3_SLSTR",
  acq_time_utc: "2024-07-09T08:26:13.232267Z",
  provenance: "OBSERVED",
};
const row = (o: Partial<NationalRailProps>): NationalRailProps => ({ ...base, ...o });
const feat = (p: NationalRailProps): GeoJSON.Feature => ({
  type: "Feature",
  properties: p,
  geometry: { type: "LineString", coordinates: [[24.9, 44.1], [24.95, 44.12]] },
});
const MEDIAN = 37.24;

describe("D-56 national macro rail colour & GRAY rule", () => {
  it("colours VALID rows on the exact S3 ramp stops", () => {
    for (const [t, c] of S3_RAMP) expect(rampColor(t)).toBe(c);
    expect(rampColor(10)).toBe(S3_RAMP[0][1]);
    expect(rampColor(60)).toBe(S3_RAMP[S3_RAMP.length - 1][1]);
    expect(nationalColor(row({ s3_lst_c: 35 }))).toBe("#FACC15");
  });

  it.each([
    ["null value", { s3_lst_c: null }],
    ["server INSUFFICIENT", { thermal_status: "INSUFFICIENT" as const }],
    ["< 50 % clear sky", { valid_coverage_pct: 49.9 }],
  ])("%s -> GRAY, no value", (_, o) => {
    const p = row(o);
    expect(nationalStatus(p)).toBe("INSUFFICIENT");
    expect(nationalLst(p)).toBeNull();
    expect(nationalColor(p)).toBe(INSUFFICIENT_GRAY);
    expect(vsMedian(p, MEDIAN)).toBeNull();
  });

  it("50.0 % clear sky exactly is still readable", () => {
    expect(nationalStatus(row({ valid_coverage_pct: 50 }))).toBe("VALID");
  });

  it("map filters split VALID and GRAY with the same three conditions", () => {
    expect(JSON.stringify(NATIONAL_VALID_FILTER)).toContain('"thermal_status"],"VALID"');
    expect(JSON.stringify(NATIONAL_VALID_FILTER)).toContain('"s3_lst_c"],null');
    expect(JSON.stringify(NATIONAL_VALID_FILTER)).toContain(",50]");
    expect(NATIONAL_INSUFFICIENT_FILTER[0]).toBe("!");
    expect(NATIONAL_INSUFFICIENT_FILTER[1]).toBe(NATIONAL_VALID_FILTER);
  });

  it("colour expression interpolates s3_lst_c over the S3 ramp; widths main 2.2–4.0, branch 1.2–2.2", () => {
    const e = nationalColorExpression();
    expect(e.slice(0, 2)).toEqual(["interpolate", ["linear"]]);
    expect(e.slice(3)).toEqual(S3_RAMP.flatMap(([t, c]) => [t, c]));
    const w = JSON.stringify(nationalWidthExpression());
    expect(w).toContain('"main"],2.2,1.2]');
    expect(w).toContain('"main"],4,2.2]');
  });
});

describe("D-56 1 km raster is opt-in", () => {
  it("defaults to OFF and sits under the rails at 0.55–0.65", () => {
    expect(DEFAULT_SHOW_BACKDROP).toBe(false);
    expect(BACKDROP_UNDER_RAILS_OPACITY).toBeGreaterThanOrEqual(0.55);
    expect(BACKDROP_UNDER_RAILS_OPACITY).toBeLessThanOrEqual(0.65);
  });

  it("App starts rails-first and no story forces the raster on", () => {
    const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
    expect(app).toContain("useState(DEFAULT_SHOW_BACKDROP)");
    expect(app).not.toMatch(/setShowBackdrop\(true\)/);
    expect(app).toContain("1 km S3 satellite field");
  });
});

describe("D-56 national heat triage", () => {
  const rows = [
    row({ macro_id: "RO_RAIL_1944", nearest_hub: "Roșiori Nord (16 km)", s3_lst_c: 50.71 }),
    row({ macro_id: "RO_RAIL_1951", nearest_hub: "Roșiori Nord (11 km)", s3_lst_c: 50.66 }),
    row({ macro_id: "RO_RAIL_1429", nearest_hub: "Giurgiu (17 km)", s3_lst_c: 50.04 }),
    row({ macro_id: "RO_RAIL_0900", nearest_hub: "Craiova (2 km)", s3_lst_c: 55, thermal_status: "INSUFFICIENT" }),
    row({ macro_id: "RO_RAIL_0901", nearest_hub: "Arad (2 km)", s3_lst_c: null, valid_coverage_pct: 10 }),
    row({ macro_id: "RO_RAIL_0902", nearest_hub: "Deva (4 km)", s3_lst_c: 54, valid_coverage_pct: 30 }),
    row({ macro_id: "RO_RAIL_0500", nearest_hub: "Sibiu (3 km)", s3_lst_c: 52, usage: "branch" }),
    row({ macro_id: "RO_RAIL_0700", nearest_hub: "Galați (5 km)", s3_lst_c: 48.2 }),
  ];

  it("ranks hottest mainline stretches, one per hub, never GRAY or branch rows", () => {
    const top = topHotspots(rows.map(feat), 5);
    expect(top.map((r) => r.macro_id)).toEqual(["RO_RAIL_1944", "RO_RAIL_1429", "RO_RAIL_0700"]);
    for (const r of top) {
      expect(nationalStatus(r)).toBe("VALID");
      expect(r.usage).toBe("main");
    }
    expect(topHotspots(rows.map(feat), 1)).toHaveLength(1);
  });

  it("ignores features without a macro_id (older 519-line network)", () => {
    const old: GeoJSON.Feature = { type: "Feature", properties: { usage: "main" }, geometry: null as unknown as GeoJSON.Geometry };
    expect(topHotspots([old], 5)).toEqual([]);
  });

  it("hub names drop the distance; bounds come from the geometry", () => {
    expect(hubName("Roșiori Nord (16 km)")).toBe("Roșiori Nord");
    expect(featureBounds(feat(base))).toEqual([24.9, 44.1, 24.95, 44.12]);
  });

  it("delta uses the server anomaly, else the national median", () => {
    expect(vsMedian(base, MEDIAN)).toBe(13.47);
    expect(vsMedian(row({ s3_lst_anomaly_c: null, s3_lst_c: 40 }), MEDIAN)).toBeCloseTo(2.76, 6);
  });

  it("reads the FeatureCollection metadata", () => {
    const fc = { type: "FeatureCollection", features: [], national_rail_median_lst_c: 37.24, approx_network_km: 12125.6, valid_segments: 3303, cloud_masked_segments: 15 };
    const m = networkMeta(fc as unknown as GeoJSON.FeatureCollection);
    expect(m.national_rail_median_lst_c).toBe(37.24);
    expect(m.approx_network_km).toBe(12125.6);
    expect(m.valid_segments! + m.cloud_masked_segments!).toBe(3318);
    expect(networkMeta(null).s3_scene_id).toBeNull();
  });
});

describe("D-56 Guardrail 1 wording", () => {
  it("tooltip: 1 km S3 corridor surface + median delta + clear sky, OBSERVED", () => {
    const html = nationalTooltipHtml(base, MEDIAN);
    expect(html).toContain("Roșiori Nord (16 km)");
    expect(html).toContain("Mainline");
    expect(html).toContain("Electrified");
    expect(html).toContain("Corridor surface (1 km S3)");
    expect(html).toContain("50.7 °C");
    expect(html).toContain("+13.5 °C");
    expect(html).toContain("1 km native");
    expect(html).toContain("OBSERVED");
  });

  it("GRAY tooltip shows no temperature at all", () => {
    const html = nationalTooltipHtml(row({ s3_lst_c: null, thermal_status: "INSUFFICIENT", valid_coverage_pct: 12 }), MEDIAN);
    expect(html).toContain("GRAY · Insufficient Data (&lt; 50 % clear sky)");
    expect(html).not.toMatch(/°C/);
  });

  it("escapes hub names", () => {
    expect(nationalTooltipHtml(row({ nearest_hub: "<b>x</b>" }), MEDIAN)).not.toContain("<b>x</b>");
  });

  it("never calls 1 km LST measured rail temperature", () => {
    const texts = [NATIONAL_GUARDRAIL_NOTE, nationalTooltipHtml(base, MEDIAN)];
    for (const t of texts) expect(t.toLowerCase()).not.toContain("measured rail temperature");
    expect(NATIONAL_GUARDRAIL_NOTE).toContain("1 km native");
    expect(NATIONAL_GUARDRAIL_NOTE).toContain("not measured steel rail temperature");
    const card = readFileSync(new URL("../components/NationalTrack.tsx", import.meta.url), "utf8");
    expect(card).not.toMatch(/certified safe|speed restriction order|dispatch command/i);
    expect(card).toContain("Inspect at 100 m (M300 + Neural Sharpening)");
    expect(card).toContain("Jump to Deep Corridor (M300)");
  });
});
