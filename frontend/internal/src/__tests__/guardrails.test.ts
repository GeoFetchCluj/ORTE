import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_SEGMENTS, FIXTURE_THERMAL, FIXTURE_TRAIN_DETAIL } from "../data/fixtures";
import { addDays, anchorRange, anchorSegments, normalizeStation } from "../lib/schedule";
import {
  INSUFFICIENT_GRAY,
  LST_RAMP,
  defaultSceneId,
  displayLst,
  formatThermalResolution,
  indexScene,
  lstColor,
  segmentColor,
  sharedPixelNeighbors,
  summarizeScenes,
  thermalStatus,
} from "../lib/thermal";
import type { SegmentThermalObservation } from "../types/contracts";

const base = FIXTURE_THERMAL[0];
const obs = (over: Partial<SegmentThermalObservation>): SegmentThermalObservation => ({
  ...base,
  ...over,
});

describe("Guardrail 1 — < 50 % valid coverage renders GRAY, never interpolated", () => {
  it("fixture cloud-occluded segment (32 %) is INSUFFICIENT and gray", () => {
    const cloudy = FIXTURE_THERMAL.find((o) => o.valid_coverage_pct < 50)!;
    expect(thermalStatus(cloudy)).toBe("INSUFFICIENT");
    expect(segmentColor(cloudy)).toBe(INSUFFICIENT_GRAY);
    expect(displayLst(cloudy)).toBeNull();
  });

  it("is gray even if a bad payload carries an LST value below 50 %", () => {
    const bad = obs({ valid_coverage_pct: 49.99, lst_median_c: 44 });
    expect(thermalStatus(bad)).toBe("INSUFFICIENT");
    expect(displayLst(bad)).toBeNull();
    expect(segmentColor(bad)).toBe(INSUFFICIENT_GRAY);
  });

  it("exactly 50 % with an LST is VALID and colored from the ramp", () => {
    const ok = obs({ valid_coverage_pct: 50, lst_median_c: 36 });
    expect(thermalStatus(ok)).toBe("VALID");
    expect(segmentColor(ok)).toBe("#EB6834");
  });

  it("missing observation is not invented", () => {
    expect(thermalStatus(undefined)).toBe("NO_OBSERVATION");
    expect(displayLst(undefined)).toBeNull();
  });

  it("LST ramp contains no gray that could be confused with Insufficient Data", () => {
    for (const t of [10, 22, 30, 40, 50, 60]) {
      const hex = lstColor(t);
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeGreaterThan(60);
      expect(hex).not.toBe(INSUFFICIENT_GRAY);
    }
    expect(LST_RAMP.length).toBeGreaterThanOrEqual(3);
  });
});

describe("Guardrail 1 — Landsat 9 resolution honesty", () => {
  it("formats Landsat 9 as 100 m native (30 m grid), never bare 30 m", () => {
    const label = formatThermalResolution("LANDSAT9_TIRS2", 100);
    expect(label).toBe("100 m native (30 m grid)");
    expect(label.startsWith("30")).toBe(false);
  });

  it("source tree never claims measured rail temperature or a bare 30 m resolution", () => {
    const srcDir = path.resolve(__dirname, "..");
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = path.join(d, f);
        if (statSync(p).isDirectory()) {
          if (f !== "__tests__") walk(p);
        } else if (/\.(tsx?|css)$/.test(f)) files.push(p);
      }
    };
    walk(srcDir);
    for (const f of files) {
      const text = readFileSync(f, "utf8").toLowerCase();
      expect(text, f).not.toMatch(/measured rail temp/);
      expect(text, f).not.toMatch(/certified safe speed|speed restriction order|automatic dispatch/);
      expect(text, f).not.toMatch(/(?<!\()\b30 ?m (native|resolution|thermal)/);
    }
  });
});

describe("Shared native pixel disclosure", () => {
  it("fixture Brazi segments 001/002 share one pixel group; 003 does not", () => {
    const scene = indexScene(FIXTURE_THERMAL, FIXTURE_THERMAL[0].scene_id);
    expect(sharedPixelNeighbors(scene, "M300_SEG_001")).toEqual(["M300_SEG_002"]);
    expect(sharedPixelNeighbors(scene, "M300_SEG_003")).toEqual([]);
  });

  it("never matches pixel groups across different scenes", () => {
    const other = obs({ segment_id: "M300_SEG_099", scene_id: "OTHER_SCENE" });
    const scene = indexScene([...FIXTURE_THERMAL, other], FIXTURE_THERMAL[0].scene_id);
    expect(sharedPixelNeighbors(scene, "M300_SEG_001")).not.toContain("M300_SEG_099");
  });
});

describe("Scenes are displayed one at a time (no cross-scene / DAY-NIGHT mixing)", () => {
  it("groups by scene and picks the clearest scene by default", () => {
    const clear = obs({ scene_id: "CLEAR", acq_time_utc: "2024-07-09T09:02:30Z" });
    const cloudy = obs({
      scene_id: "CLOUDY",
      acq_time_utc: "2024-07-25T09:02:33Z",
      valid_coverage_pct: 10,
      lst_median_c: null,
      lst_anomaly_c: null,
    });
    const scenes = summarizeScenes([cloudy, clear, clear]);
    expect(scenes.map((s) => s.scene_id)).toEqual(["CLEAR", "CLOUDY"]);
    expect(defaultSceneId(scenes)).toBe("CLEAR");
    expect(indexScene([clear, cloudy], "CLOUDY").size).toBe(1);
  });
});

describe("Dates & distances stay separate", () => {
  it("stop calendar date derives from train service_date, not the scene date", () => {
    expect(addDays("2026-12-11", 1)).toBe("2026-12-12");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    const trainDate = FIXTURE_TRAIN_DETAIL.schedule.trip_key.service_date;
    expect(trainDate).not.toBe(FIXTURE_THERMAL[0].acq_time_utc.slice(0, 10));
  });

  it("fixture segments keep OSM metres and official CFR km as distinct fields", () => {
    for (const s of FIXTURE_SEGMENTS) {
      expect(typeof s.geom_dist_start_m).toBe("number");
      expect(s.geom_dist_end_m).toBeGreaterThan(s.geom_dist_start_m);
    }
  });
});

describe("Brazi–Buftea anchor detection", () => {
  it("normalizes CFR station spellings", () => {
    expect(normalizeStation("Buftea Hm.")).toBe("buftea");
    expect(normalizeStation("Bucureşti Nord Gr.A")).toBe("bucuresti nord");
    expect(normalizeStation("Braşov")).toBe(normalizeStation("Brașov"));
  });

  it("finds the Brazi … Buftea stretch in the fixture timetable", () => {
    const r = anchorRange(FIXTURE_TRAIN_DETAIL.schedule);
    expect(r).not.toBeNull();
    const [a, b] = r!;
    expect(normalizeStation(FIXTURE_TRAIN_DETAIL.schedule.stops[a].station_name)).toBe("brazi");
    expect(normalizeStation(FIXTURE_TRAIN_DETAIL.schedule.stops[b].station_name)).toBe("buftea");
  });

  it("fixture stretch keeps Periș→Buftea (segment ends at Buftea)", () => {
    const sched = FIXTURE_TRAIN_DETAIL.schedule;
    const ids = anchorSegments(sched, anchorRange(sched)!, FIXTURE_SEGMENTS);
    expect([...ids].sort()).toEqual(["M300_SEG_001", "M300_SEG_002", "M300_SEG_003"]);
  });

  it("drops the last stop's segment when it starts at that station (real ETL semantics)", () => {
    const seg = (n: number, from: string, to: string) => ({
      ...FIXTURE_SEGMENTS[0],
      segment_id: `M300_SEG_${String(n).padStart(3, "0")}`,
      from_station: from,
      to_station: to,
    });
    const segs = [seg(116, "Brazi", "Crivina"), seg(150, "Periș", "Buftea"), seg(151, "Buftea", "Chitila")];
    const sched = {
      ...FIXTURE_TRAIN_DETAIL.schedule,
      stops: [
        { ...FIXTURE_TRAIN_DETAIL.schedule.stops[0], station_name: "Brazi", segment_id: "M300_SEG_116" },
        { ...FIXTURE_TRAIN_DETAIL.schedule.stops[0], station_name: "Buftea Hm.", segment_id: "M300_SEG_151" },
      ],
    };
    const ids = anchorSegments(sched, [0, 1], segs);
    expect(ids.has("M300_SEG_150")).toBe(true);
    expect(ids.has("M300_SEG_151")).toBe(false);
  });
});
