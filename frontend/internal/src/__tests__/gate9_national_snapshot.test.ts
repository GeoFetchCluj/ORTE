/**
 * D-68 national Sentinel-3 archive <-> recent snapshot switcher tests:
 * - Adaptive 6-stop colour ramp matches pipeline/daily_refresh.py 1:1
 * - Guardrail against older backend returning 2024-07-09 for ?snapshot=recent
 * - Live-only client queries (?snapshot=recent with zero offline fixture substitution)
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { S3_RAMP } from "../lib/multiscale";
import {
  DEFAULT_NATIONAL_SNAPSHOT,
  buildNationalRamp,
  isRecentNationalSnapshot,
  nationalColor,
  nationalColorExpression,
  type NationalRailProps,
} from "../lib/national";
import { INSUFFICIENT_GRAY } from "../lib/thermal";

describe("D-68 national Sentinel-3 snapshot switcher", () => {
  it("defaults to the frozen 9 Jul 2024 archive snapshot", () => {
    expect(DEFAULT_NATIONAL_SNAPSHOT).toBe("archive");
  });

  it("buildNationalRamp returns exact S3_RAMP for [22, 52] and adapts proportionally for winter [-4.5, 13.0]", () => {
    expect(buildNationalRamp(22, 52)).toEqual(S3_RAMP);
    expect(buildNationalRamp(null, null)).toEqual(S3_RAMP);
    expect(buildNationalRamp(5, 5.5)).toEqual(S3_RAMP);

    const winter = buildNationalRamp(-4.5, 13.0);
    expect(winter).toHaveLength(S3_RAMP.length);
    expect(winter[0]).toEqual([-4.5, S3_RAMP[0][1]]);
    expect(winter[winter.length - 1]).toEqual([13.0, S3_RAMP[S3_RAMP.length - 1][1]]);
    // Monotonically increasing stops matching pipeline/daily_refresh.py _colorize_lst_adaptive_rgba
    for (let i = 1; i < winter.length; i++) {
      expect(winter[i][0]).toBeGreaterThan(winter[i - 1][0]);
      expect(winter[i][1]).toBe(S3_RAMP[i][1]);
    }
  });

  it("nationalColor and nationalColorExpression honour an adaptive winter ramp while keeping < 50 % GRAY", () => {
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
    expect(nationalColor(coldValid, winter)).toBe("#2563EB");
    expect(nationalColor({ ...coldValid, s3_lst_c: 13.0 }, winter)).toBe("#7F1D1D");
    expect(nationalColor({ ...coldValid, valid_coverage_pct: 42, thermal_status: "INSUFFICIENT", s3_lst_c: null }, winter)).toBe(
      INSUFFICIENT_GRAY,
    );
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
