/**
 * D-76 Step 3B — along-track profile, "Next 15 km Ahead of Train" lookahead, inspection brief:
 * - Guardrail 1 cloud-gap honesty: < 50 % clear sky → null LST, the profile line BREAKS (never bridged)
 * - 15 km ahead-of-train slice math (direction from bearing, clamping at corridor ends, travel order)
 * - Provenance-separated lookahead stats + HYPOTHETICAL cap pre-fill (cap ≤ line speed)
 * - Exported brief carries every mandatory disclaimer, both dates, badges and attributions
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_NATIONAL_TRAINS, FIXTURE_THERMAL } from "../data/fixtures";
import {
  BRIEF_ATTRIBUTIONS,
  BRIEF_DISCLAIMERS,
  BRIEF_TOP_N,
  briefFilename,
  buildBriefHtml,
  openBrief,
  rankPriorities,
  type BriefInput,
} from "../lib/exportBrief";
import type { LayerSignal } from "../lib/hazards";
import {
  LOOKAHEAD_KM,
  aheadSlice,
  bearingDeg,
  capAheadRequest,
  corridorTrain,
  lookaheadStats,
  travelDirection,
} from "../lib/lookahead";
import { buildProfile, grayBands, profileDomain, rowAtKm, stepPath, trainKm, type ProfileRow } from "../lib/profile";
import { localWhatIf, validateWhatIf } from "../lib/simulators";
import { trainKey } from "../lib/trains";
import type { LiveRailStressSegment, RailSegment, SegmentThermalObservation } from "../types/contracts";

// --- synthetic 30 km corridor running due south (chainage grows southwards) --------------------
const id = (i: number) => `M300_SEG_${String(i).padStart(3, "0")}`;
const seg = (i: number, over: Partial<RailSegment> = {}): RailSegment => ({
  segment_id: id(i),
  corridor_id: "M300",
  from_station: `S${i}`,
  to_station: `S${i + 1}`,
  geom_dist_start_m: i * 1000,
  geom_dist_end_m: (i + 1) * 1000,
  official_cfr_km: null,
  crs: "EPSG:3844",
  center_lat: 45 - i * 0.009,
  center_lon: 26,
  line_speed_baseline_kmh: 100,
  provenance: "OBSERVED",
  ...over,
});
const CORRIDOR = Array.from({ length: 30 }, (_, i) => seg(i));
const base = FIXTURE_THERMAL[0];
const obs = (i: number, over: Partial<SegmentThermalObservation>): SegmentThermalObservation => ({
  ...base,
  segment_id: id(i),
  geom_dist_start_m: i * 1000,
  geom_dist_end_m: (i + 1) * 1000,
  valid_coverage_pct: 90,
  lst_median_c: 40,
  lst_anomaly_c: 1,
  t_rail_est_sun_c: 40,
  ...over,
});
const lin = (v: number) => v;

describe("Guardrail 1 — cloud-gap honesty in the along-track profile", () => {
  it("< 50 % clear sky drops LST to null even if a bad payload carries a value; the rail model stays MODELED", () => {
    const idx = new Map([
      [id(0), obs(0, {})],
      [id(1), obs(1, { valid_coverage_pct: 32, lst_median_c: 47.5, lst_anomaly_c: 8, t_rail_est_sun_c: 48 })],
    ]);
    const rows = buildProfile(CORRIDOR.slice(0, 3), idx, null);
    expect(rows[1]).toMatchObject({ status: "INSUFFICIENT", lst: null, anomaly: null, railSun: 48, railSource: "SCENE_WEATHER" });
    expect(rows[2]).toMatchObject({ status: "NO_OBSERVATION", lst: null, railSun: null });
    expect(rows[0].lst).toBe(40);
  });

  it("the LST line restarts after every GRAY segment instead of bridging it", () => {
    const idx = new Map([0, 1, 2, 3, 4].map((i) => [id(i), obs(i, { lst_median_c: 30 + i, valid_coverage_pct: i === 2 ? 49.99 : 80 })]));
    const rows = buildProfile(CORRIDOR.slice(0, 5), idx, null);
    const d = stepPath(rows, (r) => r.lst, lin, lin);
    expect(d.match(/M/g)).toHaveLength(2);
    // Run 1 ends at km 2 (start of the GRAY segment), run 2 starts at km 3: nothing is drawn over km 2–3.
    expect(d).toContain("L2.0,31.0M3.0,33.0");
    const coords = [...d.matchAll(/[ML]([\d.]+),/g)].map((m) => Number(m[1]));
    expect(coords.some((x) => x > 2 && x < 3)).toBe(false);
    expect(grayBands(rows)).toEqual([[2, 3]]);
  });

  it("the real fixture's cloudy segment has no LST in the profile", () => {
    const cloudy = FIXTURE_THERMAL.find((o) => o.valid_coverage_pct < 50)!;
    const s = seg(0, { segment_id: cloudy.segment_id, geom_dist_start_m: cloudy.geom_dist_start_m, geom_dist_end_m: cloudy.geom_dist_end_m });
    const [row] = buildProfile([s], new Map([[cloudy.segment_id, cloudy]]), null);
    expect(row.status).toBe("INSUFFICIENT");
    expect(row.lst).toBeNull();
  });

  it("contiguous GRAY segments merge into one band; Today · Rail swaps only the modeled series", () => {
    const idx = new Map([0, 1, 2, 3].map((i) => [id(i), obs(i, { valid_coverage_pct: i === 1 || i === 2 ? 10 : 90 })]));
    expect(grayBands(buildProfile(CORRIDOR.slice(0, 4), idx, null))).toEqual([[1, 3]]);
    const today = new Map([[id(0), { t_rail_est_sun_c: 3.5 } as LiveRailStressSegment]]);
    const rows = buildProfile(CORRIDOR.slice(0, 2), idx, today);
    expect(rows[0]).toMatchObject({ lst: 40, railSun: 3.5, railSource: "TODAY_WEATHER" });
    expect(rows[1]).toMatchObject({ railSun: null, railSource: null });
  });

  it("the °C axis always shows both reference lines", () => {
    const [lo, hi] = profileDomain([{ lst: 4, railSun: 6 } as ProfileRow]);
    expect(lo).toBeLessThanOrEqual(4);
    expect(hi).toBeGreaterThanOrEqual(50);
  });

  it("hover maps a km position to its segment and the train km stays inside its segment", () => {
    const rows = buildProfile(CORRIDOR, new Map(), null);
    expect(rowAtKm(rows, 12.4)?.segment_id).toBe(id(12));
    expect(rowAtKm(rows, 99)?.segment_id).toBe(id(29));
    expect(trainKm(CORRIDOR[12], 420)).toBeCloseTo(12.42);
    expect(trainKm(CORRIDOR[12], 5000)).toBeCloseTo(13);
    expect(trainKm(CORRIDOR[12], null)).toBeCloseTo(12.5);
  });
});

describe("Next 15 km ahead of train — slice math", () => {
  it("reads the travel direction from the train bearing vs the local corridor heading", () => {
    expect(bearingDeg([26, 45], [26, 44.9])).toBeCloseTo(180, 0);
    expect(travelDirection(CORRIDOR, 10, 176)).toBe(1); // IRN 473 southbound to București
    expect(travelDirection(CORRIDOR, 10, 356)).toBe(-1);
    expect(travelDirection(CORRIDOR, 0, 170)).toBe(1);
  });

  it("walks 15 km of chainage ahead, own segment first, partial edge segments included", () => {
    const s = aheadSlice(CORRIDOR, id(10), 1, 500)!;
    expect(LOOKAHEAD_KM).toBe(15);
    expect(s.fromKm).toBeCloseTo(10.5);
    expect(s.toKm).toBeCloseTo(25.5);
    expect(s.coveredKm).toBeCloseTo(15);
    expect(s.segments.map((x) => x.segment_id)).toEqual(Array.from({ length: 16 }, (_, k) => id(10 + k)));
    expect(s.reachesTerminus).toBe(false);
  });

  it("backwards travel lists segments in travel order and clamps at the corridor origin", () => {
    const s = aheadSlice(CORRIDOR, id(10), -1, 500)!;
    expect(s.fromKm).toBeCloseTo(10.5);
    expect(s.toKm).toBe(0);
    expect(s.coveredKm).toBeCloseTo(10.5);
    expect(s.reachesTerminus).toBe(true);
    expect(s.segments.map((x) => x.segment_id)).toEqual(Array.from({ length: 11 }, (_, k) => id(10 - k)));
  });

  it("clamps at the terminus and keeps the train's own segment first on an exact edge", () => {
    const end = aheadSlice(CORRIDOR, id(28), 1, 0)!;
    expect(end.coveredKm).toBeCloseTo(2);
    expect(end.reachesTerminus).toBe(true);
    expect(end.segments.map((x) => x.segment_id)).toEqual([id(28), id(29)]);
    const edge = aheadSlice(CORRIDOR, id(10), -1, 0)!;
    expect(edge.segments[0].segment_id).toBe(id(10));
    expect(edge.segments[1].segment_id).toBe(id(9));
    expect(new Set(edge.segments.map((x) => x.segment_id)).size).toBe(edge.segments.length);
  });

  it("unordered input, null progress and an unknown segment", () => {
    const shuffled = [...CORRIDOR].reverse();
    const s = aheadSlice(shuffled, id(5), 1, null)!;
    expect(s.fromKm).toBeCloseTo(5.5);
    expect(s.segments[1].segment_id).toBe(id(6));
    expect(aheadSlice(CORRIDOR, "M300_SEG_999", 1, 0)).toBeNull();
  });

  it("lookahead counts stay separate per evidence kind and GRAY never yields a peak LST", () => {
    const idx = new Map<string, SegmentThermalObservation>([
      [id(10), obs(10, { lst_median_c: 41, t_rail_est_sun_c: 47 })],
      [id(11), obs(11, { valid_coverage_pct: 20, lst_median_c: 55, t_rail_est_sun_c: 51 })],
      [id(12), obs(12, { lst_median_c: 44, t_rail_est_sun_c: 30 })],
    ]);
    const rows = new Map(buildProfile(CORRIDOR, idx, null).map((r) => [r.segment_id, r]));
    const s = aheadSlice(CORRIDOR, id(10), 1, 0, 3)!;
    const active = (n: number): LayerSignal[] =>
      Array.from({ length: n }, (_, k) => ({ layer: (["THERMAL_LST", "PRECIPITATION"] as const)[k], status: "ACTIVE" }) as unknown as LayerSignal);
    const sig = new Map([
      [id(10), active(2)],
      [id(12), active(1)],
    ]);
    const st = lookaheadStats(s, rows, sig, ["THERMAL_LST", "PRECIPITATION"]);
    expect(st.segmentCount).toBe(3);
    expect(st.peakLst).toEqual({ c: 44, segment_id: id(12) });
    expect(st.peakRail).toEqual({ c: 51, segment_id: id(11) });
    expect(st.railAtLeast46).toEqual([id(10), id(11)]);
    expect(st.railAtLeast50).toEqual([id(11)]);
    expect(st.gray).toEqual([id(11)]);
    expect(st.multiHazard).toEqual([id(10)]);
    expect(lookaheadStats(s, rows, null, []).multiHazard).toBeNull();
  });

  it("the cap pre-fill covers exactly the hot segments, never above line speed (HYPOTHETICAL)", () => {
    const slow = CORRIDOR.map((x, i) => (i === 11 ? { ...x, line_speed_baseline_kmh: 50 } : x));
    const s = aheadSlice(slow, id(10), 1, 0, 3)!;
    const req = capAheadRequest("IRN 473", s, [id(11), id(10), "M300_SEG_999"])!;
    expect(req.train_number).toBe("IRN 473");
    expect(req.restrictions).toEqual([
      { segment_id: id(10), length_km: 1, baseline_speed_kmh: 100, capped_speed_kmh: 60 },
      { segment_id: id(11), length_km: 1, baseline_speed_kmh: 50, capped_speed_kmh: 50 },
    ]);
    expect(validateWhatIf(req)).toBeNull();
    expect(localWhatIf(req).provenance).toBe("HYPOTHETICAL");
    expect(capAheadRequest("IRN 473", s, [])).toBeNull();
  });

  it("follows the selected train on the corridor, else the anchor train", () => {
    const known = new Set(["M300_SEG_117", "M800_SEG_128"]);
    const trains = FIXTURE_NATIONAL_TRAINS.trains;
    expect(corridorTrain(trains, "M300", known, null, trainKey)?.train_number).toBe("IRN 473");
    expect(corridorTrain(trains, "M800", known, null, trainKey)?.train_number).toBe("IR 1581");
    expect(corridorTrain(trains, "M500", known, null, trainKey)).toBeNull(); // segment not loaded → no guess
  });
});

describe("Export Inspection Brief", () => {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const idx = new Map([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => [id(i), obs(i, { lst_anomaly_c: i, t_rail_est_sun_c: 40 + i, valid_coverage_pct: i === 11 ? 12 : 90 })]));
  const rows = buildProfile(CORRIDOR.slice(0, 12), idx, null);
  const slice = aheadSlice(CORRIDOR, id(3), 1, 0)!;
  const stats = lookaheadStats(slice, new Map(rows.map((r) => [r.segment_id, r])), null, []);
  const cap = capAheadRequest("IRN 473", slice, stats.railAtLeast46)!;
  const input = (over: Partial<BriefInput> = {}): BriefInput => ({
    generatedAtUtc: "2026-12-12T08:15:00.000Z",
    corridor: { id: "M300", name: "Brașov → București Nord", lengthKm: 166.4, segmentCount: 166, anchorTrain: "IRN 473" },
    scene: { dates: ["2024-07-09"], sceneIds: ["LC09_L2SP_183029_20240709"], passType: "DAY" },
    trainDate: { train_number: "IRN 473", service_date: "2026-12-11" },
    train: {
      train_number: "IRN 473",
      origin: "Lőkösháza (Curtici)",
      destination: "București Nord",
      service_date: "2026-12-11",
      positionLabel: "Demo Replay",
      provenance: "HYPOTHETICAL",
      segment_id: id(3),
      km: 3,
    },
    railSource: "SCENE_WEATHER",
    priorities: rankPriorities(rows, null, []),
    signalsNote: null,
    lookahead: { slice, stats, whatIf: localWhatIf(cap) },
    ...over,
  });

  it("carries every mandatory disclaimer and attribution", () => {
    const html = buildBriefHtml(input());
    for (const d of Object.values(BRIEF_DISCLAIMERS)) expect(html).toContain(esc(d));
    for (const a of BRIEF_ATTRIBUTIONS) expect(html).toContain(esc(a));
    expect(html).toContain("AGIFER");
    expect(html).toContain("29 June 2022");
    expect(html).toContain("46 °C");
    expect(html).toContain("≥ 50 °C");
    expect(html).toContain("EU Regulation 402/2013");
    expect(html).toContain("OGL-ROU-1.0");
    expect(html).toContain("ODbL");
    expect(html).toContain("100 m native");
    expect(html).toMatch(/no AIM Space/i);
  });

  it("shows the train circulation date and the archived scene date separately, with all three badges", () => {
    const html = buildBriefHtml(input());
    expect(html).toContain("Train circulation date</span><b>2026-12-11</b>");
    expect(html).toMatch(/Archived satellite scene date .*<b>2024-07-09<\/b>/);
    expect(html).toContain('class="b b-observed">OBSERVED');
    expect(html).toContain('class="b b-modeled">MODELED');
    expect(html).toContain('class="b b-hypothetical">HYPOTHETICAL');
    // No live train: the circulation date still prints, the position section says so.
    const none = buildBriefHtml(input({ train: null, lookahead: null }));
    expect(none).toContain("2026-12-11");
    expect(none).toContain("No corridor train position available");
  });

  it("Top-10 is ordered by separate keys, keeps raw units and shows GRAY as Insufficient Data", () => {
    const top = input().priorities;
    expect(top).toHaveLength(BRIEF_TOP_N);
    expect(top[0].segment_id).toBe(id(10)); // highest observed anomaly (#11 is GRAY: no anomaly)
    expect(top.every((p) => !("score" in p))).toBe(true);
    const signals = new Map([[id(2), [{ layer: "PRECIPITATION", status: "ACTIVE" }, { layer: "FROST_SNOW", status: "ACTIVE" }] as unknown as LayerSignal[]]]);
    const withSig = rankPriorities(rows, signals, ["PRECIPITATION", "FROST_SNOW"]);
    expect(withSig[0].segment_id).toBe(id(2));
    expect(withSig[0].activeSignals).toEqual(["PRECIPITATION", "FROST_SNOW"]);
    const gray = buildBriefHtml(input({ priorities: rankPriorities(rows.filter((r) => r.status === "INSUFFICIENT"), null, []) }));
    expect(gray).toContain("Insufficient Data");
    expect(gray).toContain("not screened");
  });

  it("escapes data and never issues orders or calls LST rail temperature", () => {
    const html = buildBriefHtml(input({ corridor: { id: "M300", name: "<script>x</script>", lengthKm: 1, segmentCount: 1, anchorTrain: null } }));
    expect(html).not.toContain("<script>x");
    const forbidden = /certified safe speed|measured rail temperature|speed restriction order|dispatch command|risk score/i;
    expect(html).not.toMatch(forbidden);
    for (const f of ["lib/exportBrief.ts", "lib/lookahead.ts", "lib/profile.ts", "components/CorridorProfileChart.tsx", "components/TrainLookahead.tsx"]) {
      expect(readFileSync(path.resolve(__dirname, "..", f), "utf8"), f).not.toMatch(forbidden);
    }
  });

  it("is a self-contained offline document (no external URLs) with a print button", () => {
    const html = buildBriefHtml(input());
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("window.print()");
    expect(html).not.toMatch(/(src|href)=["']https?:/);
    expect(briefFilename("M300", "2026-12-12T08:15:00.000Z")).toBe("orte-inspection-brief-M300-2026-12-12-0815.html");
  });

  describe("openBrief", () => {
    afterEach(() => vi.unstubAllGlobals());
    it("opens a new tab, or downloads when pop-ups are blocked", () => {
      const click = vi.fn();
      vi.stubGlobal("window", { open: vi.fn(() => ({})), setTimeout: vi.fn() });
      expect(openBrief("<!DOCTYPE html>", "b.html")).toBe("opened");
      vi.stubGlobal("window", { open: vi.fn(() => null), setTimeout: vi.fn() });
      vi.stubGlobal("document", { createElement: () => ({ click, remove: vi.fn() }), body: { appendChild: vi.fn() } });
      expect(openBrief("<!DOCTYPE html>", "b.html")).toBe("downloaded");
      expect(click).toHaveBeenCalledOnce();
    });
  });
});

describe("App wiring", () => {
  it("InspectTab hosts the profile + lookahead deck and the Export brief button; Simulate takes the preset", () => {
    const app = readFileSync(path.resolve(__dirname, "../App.tsx"), "utf8");
    for (const s of ["<CorridorProfileChart", "<TrainLookahead", "deck={deck}", "onExportBrief=", "preset={whatIfPreset}", "hoverSegmentId={hoverSegId}"])
      expect(app).toContain(s);
    const inspect = readFileSync(path.resolve(__dirname, "../components/InspectTab.tsx"), "utf8");
    expect(inspect).toContain("Export brief");
    expect(inspect.match(/\{p\.deck\}/g)?.length).toBeGreaterThanOrEqual(3);
  });
});
