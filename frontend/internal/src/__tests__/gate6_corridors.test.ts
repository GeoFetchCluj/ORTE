import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CALLOUT_PLACEMENT,
  UNION_VIEW,
  boxesOverlap,
  calloutBox,
  calloutSpot,
  corridorFocus,
  corridorScenes,
  defaultView,
  isValidView,
  mapIndex,
  summarizeView,
  unionIndex,
  unionLabel,
  viewIndex,
} from "../lib/corridorView";
import { ROMANIA_FIT_MAX_ZOOM, ROMANIA_FIT_PADDING, scalePill } from "../lib/multiscale";
import { sharedPixelNeighbors, thermalStatus } from "../lib/thermal";
import type { BoundsWgs84, RailSegment, SegmentThermalObservation } from "../types/contracts";

// --- synthetic corridors following the real D-58 geometry (sampled from the API) -------------------
const PATHS: Record<string, [number, number][]> = {
  M300: [[25.62, 45.661], [25.551, 45.441], [25.564, 45.318], [25.667, 45.199], [25.776, 45.073], [25.911, 44.972], [26.031, 44.85], [26.02, 44.713], [25.956, 44.569], [26.069, 44.45]],
  M800: [[26.069, 44.45], [26.541, 44.447], [26.813, 44.441], [27.104, 44.432], [27.383, 44.427], [27.666, 44.421], [27.913, 44.366], [28.032, 44.324], [28.137, 44.267], [28.389, 44.212], [28.63, 44.17]],
  M500: [[26.069, 44.45], [26.026, 44.755], [26.024, 44.924], [26.265, 44.948], [26.492, 45.019], [26.715, 45.106], [26.925, 45.206], [27.055, 45.357], [27.12, 45.526], [27.169, 45.70]],
};
const COUNTS: Record<string, number> = { M300: 166, M800: 223, M500: 200 };
const BOUNDS: Record<string, BoundsWgs84> = {
  M300: [25.5354, 44.4468, 26.0738, 45.6618],
  M800: [26.041, 44.1619, 28.6315, 44.4895],
  M500: [25.9518, 44.4468, 27.1692, 45.7013],
};

function along(path: [number, number][], f: number): [number, number] {
  const t = f * (path.length - 1);
  const i = Math.min(path.length - 2, Math.floor(t));
  const k = t - i;
  return [path[i][0] + (path[i + 1][0] - path[i][0]) * k, path[i][1] + (path[i + 1][1] - path[i][1]) * k];
}

const SEGMENTS: RailSegment[] = Object.entries(PATHS).flatMap(([c, path]) =>
  Array.from({ length: COUNTS[c] }, (_, i) => {
    const [lon, lat] = along(path, (i + 0.5) / COUNTS[c]);
    return {
      segment_id: `${c}_SEG_${String(i + 1).padStart(3, "0")}`,
      corridor_id: c,
      center_lon: lon,
      center_lat: lat,
      geom_dist_start_m: i * 1000,
      geom_dist_end_m: (i + 1) * 1000,
    } as unknown as RailSegment;
  }),
);

// --- observations ----------------------------------------------------------------------------------
function obs(segment_id: string, scene_id: string, pct: number, lst: number | null, extra: Partial<SegmentThermalObservation> = {}) {
  return {
    segment_id,
    corridor_id: segment_id.slice(0, 4),
    scene_id,
    acq_time_utc: `${scene_id.slice(17, 21)}-${scene_id.slice(21, 23)}-${scene_id.slice(23, 25)}T09:00:00Z`,
    pass_type: "DAY",
    source_sensor: "LANDSAT9_TIRS2",
    native_resolution_m: 100,
    valid_coverage_pct: pct,
    lst_median_c: lst,
    lst_anomaly_c: lst === null ? null : 0,
    shared_pixel_group: "G1",
    ...extra,
  } as unknown as SegmentThermalObservation;
}
const M800_W = "LC09_L2SP_182029_20240718_02_T1";
const M800_E = "LC09_L2SP_181029_20240711_02_T1";
const M500_A = "LC09_L2SP_182029_20240819_02_T1";
const M500_B = "LC09_L2SP_182028_20240819_02_T1";
const M300_CLEAR = "LC09_L2SP_183029_20240709_02_T1";
const M300_CLOUDY = "LC09_L2SP_183029_20240725_02_T1";

const OBS: SegmentThermalObservation[] = [
  // M800: west half clear on Jul 18, east half clear on Jul 11 (each GRAY elsewhere)
  obs("M800_SEG_001", M800_W, 100, 44.1),
  obs("M800_SEG_001", M800_E, 10, null),
  obs("M800_SEG_200", M800_W, 20, null),
  obs("M800_SEG_200", M800_E, 96, 51.7),
  // M500: same-orbit tiles 24 s apart; SEG_190 is cloudy in both -> stays GRAY
  obs("M500_SEG_010", M500_A, 99, 47.2),
  obs("M500_SEG_010", M500_B, 0, null),
  obs("M500_SEG_190", M500_A, 30, null),
  obs("M500_SEG_190", M500_B, 45, null),
  // M300: clear + cloudy scenes
  obs("M300_SEG_117", M300_CLEAR, 100, 44.72),
  obs("M300_SEG_117", M300_CLOUDY, 18, null),
  obs("M300_SEG_118", M300_CLEAR, 100, 37.84),
  obs("M300_SEG_118", M300_CLOUDY, 70, 33.1),
];

describe("D-58 corridor callouts", () => {
  it("styles.css never sets position on the callout itself (MapLibre keeps it absolute)", () => {
    const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    const rules = [...css.matchAll(/([^{}]*\.corridor-callout[^{}]*)\{([^}]*)\}/g)];
    expect(rules.length).toBeGreaterThan(3);
    for (const [, selector, body] of rules) {
      const own = selector.split(",").filter((sel) => !sel.includes("::after") && !sel.includes(".cc-"));
      if (own.length) expect(body, selector.trim()).not.toMatch(/(^|[;\s])position\s*:/);
    }
  });

  it("each callout sits on its own section: M300 Predeal–Câmpina, M500 Buzău–Focșani, M800 Fetești–Constanța", () => {
    const at = (c: string) => calloutSpot(c, BOUNDS[c], SEGMENTS).lngLat;
    const [m300Lon, m300Lat] = at("M300");
    expect(m300Lat).toBeGreaterThan(45.05); // north of Câmpina/Florești, south of Predeal
    expect(m300Lat).toBeLessThan(45.45);
    const [m500Lon, m500Lat] = at("M500");
    expect(m500Lon).toBeGreaterThan(26.8); // east of Buzău
    expect(m500Lat).toBeGreaterThan(45.15);
    const [m800Lon] = at("M800");
    expect(m800Lon).toBeGreaterThan(27.8); // Fetești and beyond
    expect(Math.abs(m300Lon - m500Lon)).toBeGreaterThan(1);
  });

  it("no two callouts overlap anywhere in the macro view (zoom 5.5–8.4)", () => {
    const spots = Object.keys(CALLOUT_PLACEMENT).map((c) => calloutSpot(c, BOUNDS[c], SEGMENTS));
    const size: [number, number] = [96, 28]; // generous: real pills are ~70×22 px
    for (let z = 5.5; z <= 8.4 + 1e-9; z += 0.1) {
      const boxes = spots.map((s) => calloutBox(s, z, size));
      for (let i = 0; i < boxes.length; i++)
        for (let j = i + 1; j < boxes.length; j++) expect(boxesOverlap(boxes[i], boxes[j]), `z=${z.toFixed(1)} ${i}/${j}`).toBe(false);
    }
  });

  it("a corridor with no loaded segments falls back to its bounds centre, pointing down", () => {
    const s = calloutSpot("M900", [20, 40, 22, 42], SEGMENTS);
    expect(s.lngLat).toEqual([21, 41]);
    expect(s.anchor).toBe("bottom");
  });

  it("opening a corridor targets a point on its line", () => {
    const [lon, lat] = corridorFocus("M800", BOUNDS.M800, SEGMENTS);
    expect(lat).toBeGreaterThan(44.3); // on the line, not the bbox centre (44.33 at mid-lon is south of it)
    expect(lon).toBeGreaterThan(27);
  });
});

describe("D-58 per-corridor scenes & honest union", () => {
  it("each corridor lists only its own scenes, counted on its own segments", () => {
    expect(corridorScenes(OBS, "M800").map((s) => s.scene_id).sort()).toEqual([M800_E, M800_W].sort());
    expect(corridorScenes(OBS, "M300").every((s) => s.total === 2)).toBe(true);
  });

  it("M300 opens on its clear single scene; multi-tile corridors open on the union", () => {
    expect(defaultView("M300", corridorScenes(OBS, "M300"))).toBe(M300_CLEAR);
    expect(defaultView("M800", corridorScenes(OBS, "M800"))).toBe(UNION_VIEW);
    expect(defaultView("M500", corridorScenes(OBS, "M500"))).toBe(UNION_VIEW);
    expect(defaultView("M800", [])).toBeNull();
    expect(isValidView(M300_CLEAR, corridorScenes(OBS, "M800"))).toBe(false);
    expect(isValidView(UNION_VIEW, corridorScenes(OBS, "M800"))).toBe(true);
  });

  it("M800 union keeps each segment's real observation and scene date", () => {
    const u = unionIndex(OBS, "M800");
    expect(u.get("M800_SEG_001")?.scene_id).toBe(M800_W);
    expect(u.get("M800_SEG_001")?.lst_median_c).toBe(44.1);
    expect(u.get("M800_SEG_200")?.scene_id).toBe(M800_E);
    expect(u.get("M800_SEG_200")?.lst_median_c).toBe(51.7);
    const v = summarizeView(u);
    expect(v).toMatchObject({ valid: 2, total: 2, dates: ["2024-07-11", "2024-07-18"], sameDay: false });
    expect(unionLabel(corridorScenes(OBS, "M800"), v)).toBe("Clearest per segment · 2024-07-11 + 2024-07-18 · 2/2 clear");
  });

  it("M500 same-orbit mosaic: a segment < 50 % clear in every tile stays GRAY with no value", () => {
    const u = unionIndex(OBS, "M500");
    const gray = u.get("M500_SEG_190")!;
    expect(thermalStatus(gray)).toBe("INSUFFICIENT");
    expect(gray.lst_median_c).toBeNull();
    expect(gray.valid_coverage_pct).toBe(45); // the better of two GRAY rows, never a fabricated one
    const v = summarizeView(u);
    expect(v).toMatchObject({ valid: 1, total: 2, sameDay: true });
    expect(unionLabel(corridorScenes(OBS, "M500"), v)).toBe("2024-08-19 same-pass mosaic · 1/2 clear");
  });

  it("a single-scene view shows that scene's GRAY honestly (no borrowing from the other tile)", () => {
    const west = viewIndex(OBS, "M800", M800_W);
    expect(thermalStatus(west.get("M800_SEG_200"))).toBe("INSUFFICIENT");
    expect(west.get("M800_SEG_200")?.lst_median_c).toBeNull();
  });

  it("refuses to mix DAY and NIGHT", () => {
    const mixed = [...OBS, obs("M800_SEG_001", "LC09_L2SP_182029_20240720_02_T1", 100, 20, { pass_type: "NIGHT" })];
    expect(() => unionIndex(mixed, "M800")).toThrow(/mix/);
  });

  it("map index: active corridor uses its selected view, the others their defaults", () => {
    const m = mapIndex(OBS, "M300", M300_CLOUDY);
    expect(m.get("M300_SEG_117")?.scene_id).toBe(M300_CLOUDY);
    expect(m.get("M800_SEG_200")?.scene_id).toBe(M800_E); // M800 default union
    expect(m.size).toBe(6);
  });

  it("shared 100 m pixels never match across scenes in a union", () => {
    const m = new Map([
      ["M800_SEG_001", obs("M800_SEG_001", M800_W, 100, 44.1)],
      ["M800_SEG_002", obs("M800_SEG_002", M800_E, 100, 44.3)],
      ["M800_SEG_003", obs("M800_SEG_003", M800_W, 100, 44.0)],
    ]);
    expect(sharedPixelNeighbors(m, "M800_SEG_001")).toEqual(["M800_SEG_003"]);
  });

  it("scale pill names the active corridor", () => {
    expect(scalePill("MICRO", "M800")).toEqual({ scale: "Micro", sensor: "Landsat 9 100 m native (30 m grid)", where: "M800" });
    expect(scalePill("MICRO", "M500").where).toBe("M500");
  });
});

describe("Romania overview framing", () => {
  it("uses tight padding and a 7.2 zoom cap", () => {
    expect(ROMANIA_FIT_PADDING).toEqual({ top: 56, bottom: 96, left: 32, right: 32 });
    expect(ROMANIA_FIT_MAX_ZOOM).toBe(7.2);
  });
});
