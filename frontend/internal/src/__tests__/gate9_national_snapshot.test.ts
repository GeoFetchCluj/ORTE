/**
 * D-68 / D-73 national Sentinel-3 snapshot switcher & physical temperature-anchored palette tests:
 * - Physical temperature palette maps winter (-4.5..+13 °C) strictly to frost-blue/cyan (never red!)
 * - Summer [22..52 °C] preserves frozen S3_RAMP (yellow/orange/red/crimson)
 * - Micro corridorLstRamp dynamically switches cool Nov/Dec Landsat 9 scenes to cool blue/teal
 * - Guardrail against older backend returning 2024-07-09 for ?snapshot=recent
 * - Live-only client queries (?snapshot=recent with zero offline fixture substitution)
 * - Epoch sync (9 Jul 2024 ↔ Latest S3) across Macro and Micro: a recent national map never sits
 *   next to July 2024 orange corridors, and a stale July 2024 card never sits next to a winter map
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  UNION_VIEW,
  belongsToOtherEpoch,
  corridorScenes,
  defaultView,
  defaultViewForEpoch,
  epochForScenePick,
  isRecentObs,
  isValidViewForEpoch,
  mapIndex,
  viewEpoch,
} from "../lib/corridorView";
import { FIXTURE_THERMAL } from "../data/fixtures";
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

// --- D-74 epoch sync across Macro and Micro ------------------------------------------------------

const row = (seg: string, scene: string, acq: string, cov: number, lst: number): SegmentThermalObservation =>
  ({
    segment_id: seg,
    scene_id: scene,
    acq_time_utc: acq,
    pass_type: "DAY",
    source_sensor: "LANDSAT9_TIRS2",
    valid_coverage_pct: cov,
    lst_median_c: cov >= 50 ? lst : null,
    lst_anomaly_c: cov >= 50 ? 0 : null,
    native_resolution_m: 100,
  }) as unknown as SegmentThermalObservation;

const JUL9 = "LC09_L2SP_182029_20240709_x";
const JUL25 = "LC09_L2SP_182029_20240725_x";
const M800_JUL = "LC09_L2SP_181029_20240711_x";
const M800_JUL_B = "LC09_L2SP_181029_20240718_x";
const M500_AUG = "LC09_L2SP_182028_20240819_x";
const OCT25 = "LC09_L2SP_182029_20251012_x"; // recent, clearest
const NOV26 = "LC09_L2SP_182029_20261120_x"; // recent, newest, clear enough
const NOV26_CLOUDY = "LC09_L2SP_182029_20261128_x"; // recent, newest of all, mostly cloud
const M800_NOV = "LC09_L2SP_181029_20261118_x";

const ROWS: SegmentThermalObservation[] = [
  // M300: two archive scenes + three recent passes
  row("M300_SEG_001", JUL9, "2024-07-09T09:14:00Z", 100, 44.7),
  row("M300_SEG_002", JUL9, "2024-07-09T09:14:00Z", 100, 43.1),
  row("M300_SEG_001", JUL25, "2024-07-25T09:14:00Z", 30, 40),
  row("M300_SEG_002", JUL25, "2024-07-25T09:14:00Z", 20, 40),
  row("M300_SEG_001", OCT25, "2025-10-12T09:14:00Z", 100, 14),
  row("M300_SEG_002", OCT25, "2025-10-12T09:14:00Z", 100, 15),
  row("M300_SEG_001", NOV26, "2026-11-20T09:14:00Z", 100, 4),
  row("M300_SEG_002", NOV26, "2026-11-20T09:14:00Z", 40, 5),
  row("M300_SEG_001", NOV26_CLOUDY, "2026-11-28T09:14:00Z", 10, 2),
  row("M300_SEG_002", NOV26_CLOUDY, "2026-11-28T09:14:00Z", 20, 2),
  // M800: two archive tiles (opens on the union) + one recent pass
  row("M800_SEG_001", M800_JUL, "2024-07-11T09:00:00Z", 90, 46),
  row("M800_SEG_002", M800_JUL_B, "2024-07-18T09:00:00Z", 95, 45),
  row("M800_SEG_001", M800_NOV, "2026-11-18T09:00:00Z", 100, 7),
  row("M800_SEG_002", M800_NOV, "2026-11-18T09:00:00Z", 100, 8),
  // M500: archive only (no recent pass yet)
  row("M500_SEG_001", M500_AUG, "2024-08-19T09:00:00Z", 100, 42),
];

describe("D-74 defaultViewForEpoch", () => {
  it("archive epoch keeps the exact D-58/D-67 defaults (stories 2–5 and Scoreboard unchanged)", () => {
    for (const c of ["M300", "M800", "M500"]) {
      const scenes = corridorScenes(ROWS, c);
      expect(defaultViewForEpoch(c, scenes, "archive")).toBe(defaultView(c, scenes));
      expect(defaultViewForEpoch(c, scenes)).toBe(defaultView(c, scenes));
    }
    expect(defaultViewForEpoch("M300", corridorScenes(ROWS, "M300"), "archive")).toBe(JUL9);
    expect(defaultViewForEpoch("M800", corridorScenes(ROWS, "M800"), "archive")).toBe(UNION_VIEW);
  });

  it("recent epoch picks the newest recent pass that is at least half clear, never a 2024 scene", () => {
    expect(defaultViewForEpoch("M300", corridorScenes(ROWS, "M300"), "recent")).toBe(NOV26);
    expect(defaultViewForEpoch("M800", corridorScenes(ROWS, "M800"), "recent")).toBe(M800_NOV);
  });

  it("recent epoch falls back to the clearest recent pass when none is half clear", () => {
    const rows = ROWS.filter((o) => o.scene_id === NOV26_CLOUDY || o.scene_id === JUL9);
    expect(defaultViewForEpoch("M300", corridorScenes(rows, "M300"), "recent")).toBe(NOV26_CLOUDY);
  });

  it("recent epoch with no recent pass shows nothing rather than the July 2024 heatwave", () => {
    expect(defaultViewForEpoch("M500", corridorScenes(ROWS, "M500"), "recent")).toBeNull();
    expect(defaultViewForEpoch("M300", [], "recent")).toBeNull();
  });

  it("isValidViewForEpoch only accepts recent scenes in the recent epoch", () => {
    const scenes = corridorScenes(ROWS, "M300");
    expect(isValidViewForEpoch(NOV26, scenes, "recent")).toBe(true);
    expect(isValidViewForEpoch(JUL9, scenes, "recent")).toBe(false);
    expect(isValidViewForEpoch(UNION_VIEW, scenes, "recent")).toBe(false);
    // archive epoch is unchanged: a manually picked recent pass stays valid offline
    expect(isValidViewForEpoch(JUL9, scenes, "archive")).toBe(true);
    expect(isValidViewForEpoch(NOV26, scenes, "archive")).toBe(true);
  });
});

describe("D-74 mapIndex per epoch", () => {
  it("archive epoch is byte-for-byte the D-58 behaviour", () => {
    expect([...mapIndex(ROWS, "M300", JUL9, "archive")]).toEqual([...mapIndex(ROWS, "M300", JUL9)]);
    const m = mapIndex(ROWS, "M300", JUL9, "archive");
    expect(m.get("M300_SEG_001")?.scene_id).toBe(JUL9);
    expect(m.get("M500_SEG_001")?.scene_id).toBe(M500_AUG);
    for (const o of m.values()) expect(isRecentObs(o)).toBe(false);
  });

  it("archive epoch is unchanged on the committed offline fixtures", () => {
    const day = FIXTURE_THERMAL.filter((o) => o.pass_type === "DAY");
    const v = defaultView("M300", corridorScenes(day, "M300"));
    expect([...mapIndex(day, "M300", v, "archive")]).toEqual([...mapIndex(day, "M300", v)]);
  });

  it("recent epoch colours every corridor with its own recent pass and leaks zero 2024 rows", () => {
    const m = mapIndex(ROWS, "M300", NOV26, "recent");
    expect(m.get("M300_SEG_001")?.scene_id).toBe(NOV26);
    expect(m.get("M800_SEG_001")?.scene_id).toBe(M800_NOV);
    expect(m.has("M500_SEG_001")).toBe(false); // no recent M500 pass → no value, not July orange
    expect(m.size).toBeGreaterThan(0);
    for (const o of m.values()) expect(isRecentObs(o), o.scene_id).toBe(true);
  });

  it("recent epoch drops a stale archive active view instead of painting it", () => {
    const m = mapIndex(ROWS, "M300", JUL9, "recent");
    for (const o of m.values()) expect(isRecentObs(o), o.scene_id).toBe(true);
    const u = mapIndex(ROWS, "M800", UNION_VIEW, "recent");
    for (const o of u.values()) expect(isRecentObs(o), o.scene_id).toBe(true);
  });

  it("a recent corridor view gets the cool D-73 ramp, never the heatwave LST_RAMP", () => {
    const m = mapIndex(ROWS, "M300", NOV26, "recent");
    const ramp = corridorLstRamp(m.values());
    expect(ramp).not.toEqual(LST_RAMP);
    const [r, , b] = rgb(segmentColor(m.get("M800_SEG_001"), ramp));
    expect(b).toBeGreaterThan(r);
  });
});

describe("D-74 epoch sync on scene selection and snapshot toggle", () => {
  const scenes = corridorScenes(ROWS, "M300");

  it("viewEpoch classifies scenes, the union and unknown views", () => {
    expect(viewEpoch(JUL9, scenes)).toBe("archive");
    expect(viewEpoch(UNION_VIEW, scenes)).toBe("archive");
    expect(viewEpoch(NOV26, scenes)).toBe("recent");
    expect(viewEpoch(null, scenes)).toBeNull();
    expect(viewEpoch("NOT_A_SCENE", scenes)).toBeNull();
  });

  it("picking a Recent · daily pull scene syncs the national snapshot to recent when it is available", () => {
    expect(epochForScenePick(NOV26, scenes, "archive", true)).toBe("recent");
    expect(epochForScenePick(NOV26, scenes, "archive", false)).toBe("archive");
  });

  it("picking an archive scene or the union syncs the national snapshot back to archive", () => {
    expect(epochForScenePick(JUL9, scenes, "recent", true)).toBe("archive");
    expect(epochForScenePick(UNION_VIEW, scenes, "recent", true)).toBe("archive");
    expect(epochForScenePick(null, scenes, "recent", true)).toBe("recent");
  });

  it("a July 2024 card is stale on a November map, and vice versa", () => {
    const jul = { acq_time_utc: "2024-07-09T09:14:00Z" };
    const nov = { acq_time_utc: "2026-11-22T08:36:21Z" };
    expect(belongsToOtherEpoch(jul, "recent")).toBe(true);
    expect(belongsToOtherEpoch(jul, "archive")).toBe(false);
    expect(belongsToOtherEpoch(nov, "archive")).toBe(true);
    expect(belongsToOtherEpoch(nov, "recent")).toBe(false);
    expect(belongsToOtherEpoch(null, "recent")).toBe(false);
    expect(belongsToOtherEpoch(undefined, "archive")).toBe(false);
  });

  it("App wires the epoch through toggles, scene picks, corridor opens and stories 2–4", () => {
    const app = readFileSync(path.resolve(__dirname, "../App.tsx"), "utf8");
    expect(app).toContain("mapIndex(observations, activeCorridorId, sceneId, mapEpoch)");
    expect(app).toMatch(/const switchEpoch = useCallback/);
    expect(app).toContain("epochForScenePick(");
    expect(app).toContain("belongsToOtherEpoch(");
    expect(app).toContain("defaultViewForEpoch(c, corridorScenes(observationsRef.current, c), epochRef.current)");
    const stories = app.slice(app.indexOf("const runStory"), app.indexOf("// --- source status"));
    expect(stories).toContain('if (id !== 1) setNationalSnapshot("archive")');
  });
});
