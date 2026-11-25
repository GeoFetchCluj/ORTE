import { describe, expect, it } from "vitest";
import { FIXTURE_SEGMENTS, FIXTURE_THERMAL } from "../data/fixtures";
import { KPI_DEFS, buildRows, computeLocalKpis, crossCheckDiffers } from "../lib/scoreboard";
import type { JuryScoreboardMetrics, SegmentThermalObservation } from "../types/contracts";

const LIVE: JuryScoreboardMetrics = {
  generated_at_utc: "2026-12-07T08:00:00Z",
  corridor_id: "M300",
  corridor_km_processed: 3,
  valid_segments_clear_pct: 66.7,
  valid_segments_cloudy_pct: 31.9,
  obs_age_hours_p50: 20000,
  obs_age_hours_p95: 21000,
  shared_pixel_segments_count: 2,
  buffer_sensitivity_100m_vs_250m_delta_c: 0.8,
  simulated_delay_minutes_total: 4,
  des_conflicts_count: 1,
  gps_synthetic_coverage_pct: 100,
  gps_volunteer_coverage_pct: 0,
  pwa_battery_drain_pct_per_hr: null,
  offline_reproducible: true,
  aim_space_committed_files: 0,
};

describe("Jury Scoreboard — contract coverage", () => {
  it("defines every JuryScoreboardMetrics KPI exactly once, each with a methodology footnote", () => {
    const keys = KPI_DEFS.map((d) => d.key).sort();
    const contractKeys = Object.keys(LIVE)
      .filter((k) => k !== "generated_at_utc" && k !== "corridor_id")
      .sort();
    expect(keys).toEqual(contractKeys);
    for (const d of KPI_DEFS) expect(d.method.length).toBeGreaterThan(20);
  });

  it("tags simulator KPIs HYPOTHETICAL and coverage KPIs OBSERVED", () => {
    const prov = Object.fromEntries(KPI_DEFS.map((d) => [d.key, d.prov]));
    expect(prov.simulated_delay_minutes_total).toBe("HYPOTHETICAL");
    expect(prov.des_conflicts_count).toBe("HYPOTHETICAL");
    expect(prov.gps_synthetic_coverage_pct).toBe("HYPOTHETICAL");
    expect(prov.valid_segments_clear_pct).toBe("OBSERVED");
    expect(prov.shared_pixel_segments_count).toBe("OBSERVED");
  });
});

describe("Local KPIs (no P3 scoreboard yet)", () => {
  it("derives corridor km, clear-scene validity and shared-pixel count from fixtures", () => {
    const { kpis, ctx } = computeLocalKpis(FIXTURE_SEGMENTS, FIXTURE_THERMAL);
    expect(kpis.corridor_km_processed).toBeCloseTo(3.0, 6);
    expect(kpis.valid_segments_clear_pct).toBeCloseTo((2 / 3) * 100, 6); // SEG_003 is GRAY (32 %)
    expect(kpis.shared_pixel_segments_count).toBe(2); // SEG_001 + SEG_002 share BRAZI_01
    expect(kpis.aim_space_committed_files).toBe(0);
    // Only one scene in the fixtures: the cloudy KPI must not reuse the clear scene.
    expect(ctx.cloudySceneId).toBeNull();
    expect(kpis.valid_segments_cloudy_pct).toBeUndefined();
  });

  it("reports the cloudy scene separately when a distinct second scene exists", () => {
    const cloudy: SegmentThermalObservation[] = FIXTURE_THERMAL.map((o) => ({
      ...o,
      scene_id: "LC09_L2SP_183029_20240725_02_T1",
      acq_time_utc: "2024-07-25T09:02:33Z",
      valid_coverage_pct: o.segment_id === "M300_SEG_001" ? 80 : 10,
      lst_median_c: o.segment_id === "M300_SEG_001" ? 40 : null,
      lst_anomaly_c: o.segment_id === "M300_SEG_001" ? 1 : null,
    }));
    const { kpis, ctx } = computeLocalKpis(FIXTURE_SEGMENTS, [...FIXTURE_THERMAL, ...cloudy]);
    expect(ctx.cloudySceneId).toBe("LC09_L2SP_183029_20240725_02_T1");
    expect(kpis.valid_segments_cloudy_pct).toBeCloseTo(100 / 3, 6);
    expect(kpis.valid_segments_clear_pct).toBeCloseTo(200 / 3, 6);
  });

  it("never fabricates KPIs owned by other stations or by P3's reference sets", () => {
    const { kpis } = computeLocalKpis(FIXTURE_SEGMENTS, FIXTURE_THERMAL);
    const rows = buildRows(null, kpis);
    const pending = rows.filter((r) => r.status === "PENDING").map((r) => r.def.key);
    for (const k of [
      "obs_age_hours_p50",
      "obs_age_hours_p95",
      "buffer_sensitivity_100m_vs_250m_delta_c",
      "simulated_delay_minutes_total",
      "des_conflicts_count",
      "gps_synthetic_coverage_pct",
      "gps_volunteer_coverage_pct",
      "pwa_battery_drain_pct_per_hr",
      "offline_reproducible",
      "valid_segments_cloudy_pct",
    ] as const) {
      expect(pending).toContain(k);
    }
    for (const r of rows.filter((x) => x.status === "PENDING")) expect(r.value).toBeNull();
  });
});

describe("Live scoreboard", () => {
  it("LIVE values win and local recomputations become cross-checks", () => {
    const { kpis } = computeLocalKpis(FIXTURE_SEGMENTS, FIXTURE_THERMAL);
    const rows = buildRows(LIVE, kpis);
    const km = rows.find((r) => r.def.key === "corridor_km_processed")!;
    expect(km.status).toBe("LIVE");
    expect(km.value).toBe(3);
    expect(km.crossCheck).toBeCloseTo(3, 6);
    expect(crossCheckDiffers(km)).toBe(false);
    // A null battery measurement stays PENDING even when the scoreboard is live.
    expect(rows.find((r) => r.def.key === "pwa_battery_drain_pct_per_hr")!.status).toBe("PENDING");
  });

  it("flags a live value that disagrees with the browser recomputation", () => {
    const { kpis } = computeLocalKpis(FIXTURE_SEGMENTS, FIXTURE_THERMAL);
    const rows = buildRows({ ...LIVE, shared_pixel_segments_count: 9 }, kpis);
    expect(crossCheckDiffers(rows.find((r) => r.def.key === "shared_pixel_segments_count")!)).toBe(true);
  });
});
