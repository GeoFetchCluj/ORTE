/**
 * D-68 / D-73 national Sentinel-3 snapshot switcher & physical temperature-anchored palette tests:
 * - Physical temperature palette maps winter (-4.5..+13 °C) strictly to frost-blue/cyan (never red!)
 * - Summer [22..52 °C] preserves frozen S3_RAMP (yellow/orange/red/crimson)
 * - Micro corridorLstRamp dynamically switches cool Nov/Dec Landsat 9 scenes to cool blue/teal
 * - Guardrail against older backend returning 2024-07-09 for ?snapshot=recent
 * - Live-only client queries (?snapshot=recent with zero offline fixture substitution)
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { S3_RAMP } from "../lib/multiscale";
import {
  DEFAULT_NATIONAL_SNAPSHOT,
  PHYSICAL_LST_STOPS,
  buildNationalRamp,
  isRecentNationalSnapshot,
  nationalColor,
  nationalColorExpression,
  type NationalRailProps,
} from "../lib/national";
import { INSUFFICIENT_GRAY, LST_RAMP, corridorLstRamp, segmentColor } from "../lib/thermal";
import type { SegmentThermalObservation } from "../types/contracts";

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

describe("D-68 / D-73 physical temperature-anchored national & corridor palettes", () => {
  it("defaults to the frozen 9 Jul 2024 archive snapshot", () => {
    expect(DEFAULT_NATIONAL_SNAPSHOT).toBe("archive");
  });

  it("buildNationalRamp preserves S3_RAMP for summer [22, 52] and uses cool frost-blue/cyan for winter [-4.5, 13.0]", () => {
    expect(buildNationalRamp(22, 52)).toEqual(S3_RAMP);
    expect(buildNationalRamp(null, null)).toEqual(S3_RAMP);
    expect(buildNationalRamp(5, 5.5)).toEqual(S3_RAMP);

    const winter = buildNationalRamp(-4.5, 13.0);
    expect(winter).toHaveLength(6);
    expect(winter[0][0]).toBe(-4.5);
    expect(winter[winter.length - 1][0]).toBe(13.0);

    // Every stop in a winter pass (-4.5..+13 °C) must be cool (blue dominant over red; NEVER heatwave crimson!)
    for (let i = 0; i < winter.length; i++) {
      const [r, , b] = rgb(winter[i][1]);
      expect(b, `stop ${winter[i][0]}°C ${winter[i][1]}`).toBeGreaterThan(r);
      if (i > 0) expect(winter[i][0]).toBeGreaterThan(winter[i - 1][0]);
    }
  });

  it("PHYSICAL_LST_STOPS matches pipeline/daily_refresh.py 1:1", () => {
    const py = readFileSync(path.resolve(__dirname, "../../../../pipeline/daily_refresh.py"), "utf8");
    const block = py.slice(py.indexOf("PHYSICAL_LST_STOPS"), py.indexOf("def _colorize_lst_adaptive_rgba"));
    const pyStops = [...block.matchAll(/\((-?\d+\.0),\s*\((\d+),\s*(\d+),\s*(\d+)\)\)/g)].map((m) => [
      Number(m[1]),
      `#${[m[2], m[3], m[4]].map((v) => Number(v).toString(16).padStart(2, "0")).join("").toUpperCase()}`,
    ]);
    expect(pyStops).toEqual(PHYSICAL_LST_STOPS.map(([t, c]) => [t, c]));
  });

  it("nationalColor and nationalColorExpression honour winter cool hues while keeping < 50 % GRAY", () => {
    const winter = buildNationalRamp(-4.5, 13.0);
    const expr = nationalColorExpression(winter);
    expect(expr).toContain(-4.5);
    expect(expr).toContain(13.0);

    const coldValid: NationalRailProps = {
      macro_id: "RO_RAIL_0001",
      usage: "main",
      electrified: true,
      length_km: 4.0,
      nearest_hub: "Brașov (3 km)",
      s3_lst_c: -4.5,
      s3_lst_anomaly_c: -12.9,
      valid_coverage_pct: 90,
      is_cloud_masked: false,
      thermal_status: "VALID",
      native_resolution_m: 1000,
      source_sensor: "SENTINEL3_SLSTR",
      acq_time_utc: "2026-11-22T08:36:21Z",
      provenance: "OBSERVED",
    };
    const [rCold, , bCold] = rgb(nationalColor(coldValid, winter));
    const [rMild, , bMild] = rgb(nationalColor({ ...coldValid, s3_lst_c: 13.0 }, winter));
    expect(bCold).toBeGreaterThan(rCold);
    expect(bMild).toBeGreaterThan(rMild);
    expect(nationalColor({ ...coldValid, valid_coverage_pct: 42, thermal_status: "INSUFFICIENT", s3_lst_c: null }, winter)).toBe(
      INSUFFICIENT_GRAY,
    );
  });

  it("corridorLstRamp keeps LST_RAMP for summer scenes and uses cool physical tones for winter scenes", () => {
    const mk = (lst: number | null, pct = 95): SegmentThermalObservation =>
      ({
        segment_id: "M800_SEG_001",
        valid_coverage_pct: pct,
        lst_median_c: lst,
      }) as unknown as SegmentThermalObservation;

    expect(corridorLstRamp([mk(36), mk(45)])).toEqual(LST_RAMP);
    const novRamp = corridorLstRamp([mk(8.2), mk(16.4)]);
    expect(novRamp[0][0]).toBe(8);
    expect(novRamp[novRamp.length - 1][0]).toBe(17);
    const [r, , b] = rgb(segmentColor(mk(12.0), novRamp));
    expect(b).toBeGreaterThan(r);
    expect(segmentColor(mk(null, 20), novRamp)).toBe(INSUFFICIENT_GRAY);
  });

  it("rejects the 9 Jul 2024 archive masquerading as a recent snapshot (older backend guard)", () => {
    const archiveFc = {
      type: "FeatureCollection",
      s3_acq_time_utc: "2024-07-09T08:26:13Z",
      features: [],
    } as unknown as GeoJSON.FeatureCollection;
    const recentFc = {
      type: "FeatureCollection",
      s3_acq_time_utc: "2026-11-22T08:36:21Z",
      recent_snapshot: true,
      features: [],
    } as unknown as GeoJSON.FeatureCollection;
    expect(isRecentNationalSnapshot(archiveFc)).toBe(false);
    expect(isRecentNationalSnapshot(null)).toBe(false);
    expect(isRecentNationalSnapshot(recentFc)).toBe(true);
  });

  it("client requests ?snapshot=recent live-only without offline fixture substitution", () => {
    const src = readFileSync(path.resolve(__dirname, "../api/client.ts"), "utf8");
    expect(src).toContain("/api/internal/backdrop/s3${qs}");
    expect(src).toContain("/api/internal/national-network${qs}");
    expect(src).toContain("?snapshot=recent");
  });
});
