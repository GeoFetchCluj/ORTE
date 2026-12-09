/**
 * D-83 Enterprise UX polish, map decluttering & any-train linked simulator:
 * (a) Express (IC/IRN/IR) vs All-trains fleet filter at Macro zoom: live-bridged (OBSERVED GPS /
 *     HYPOTHETICAL replay), anchor and selected trains always stay; the 100 m view shows every
 *     train on the open corridor.
 * (b) Any-train simulator: realistic baseline pre-fill, Step 1 What-If requests, Step 1 → Step 2
 *     DES auto-linking (sync vs canonical Demo Day +10 min), all strictly HYPOTHETICAL.
 * (c) Wiring: enterprise nav + Case Studies (keys 1–5 + Esc kept), Layers popover, one bottom bar.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_NATIONAL_TRAINS } from "../data/fixtures";
import { buildProfile } from "../lib/profile";
import {
  CANONICAL_DES_DELAY_MIN,
  DEFAULT_SIM_TRAIN,
  FLAGSHIP_SIM_TRAINS,
  baselineSpeedFor,
  buildWhatIfRequest,
  compareCapScenarios,
  defaultOpposingTrain,
  defaultStretchMode,
  effectiveBaselineKmh,
  flagshipCorridor,
  hotStretch,
  linkedDesRequest,
  presetStretch,
  suggestReferenceCap,
  toStretch,
} from "../lib/simLink";
import { DES_DEFAULT_REQUEST, localDes, localWhatIf, validateDes, validateWhatIf } from "../lib/simulators";
import { STORIES } from "../lib/story";
import {
  DEFAULT_FLEET_FILTER,
  countFleet,
  filterFleet,
  isExpress,
  normCategory,
  trainKey,
} from "../lib/trains";
import type { NationalTrainPosition, RailSegment, SegmentThermalObservation } from "../types/contracts";

const BASE = FIXTURE_NATIONAL_TRAINS.trains.find((t) => t.position_source === "TIMETABLE_INTERPOLATED")!;
const pos = (over: Partial<NationalTrainPosition>): NationalTrainPosition => ({
  ...BASE,
  is_anchor_train: false,
  corridor_id: null,
  segment_id: null,
  progress_m: null,
  ...over,
});
const replay = FIXTURE_NATIONAL_TRAINS.trains.find((t) => t.position_source === "DEMO_REPLAY")!;
const gps: NationalTrainPosition = {
  ...replay,
  train_number: "IR 1735",
  train_category: "R",
  is_anchor_train: false,
  position_source: "GPS_AGGREGATED",
  provenance: "OBSERVED",
  confidence_class: "HIGH_CONCORDANT",
};

const FLEET: NationalTrainPosition[] = [
  pos({ train_number: "IC 531", train_category: "IC" }),
  pos({ train_number: "IR 1735", train_category: "IR" }),
  pos({ train_number: "IRN 1941", train_category: "IR-N" }),
  pos({ train_number: "R 3002", train_category: "R" }),
  pos({ train_number: "R-E 8010", train_category: "RE" }),
  pos({ train_number: "R-M 9001", train_category: "RM" }),
  pos({ train_number: "R 5011", train_category: "R", corridor_id: "M300", segment_id: "M300_SEG_120" }),
  pos({ train_number: "R 7001", train_category: "R", is_anchor_train: true, corridor_id: "M500" }),
  { ...replay, train_category: "R" },
  gps,
];
const numbers = (list: NationalTrainPosition[]) => list.map((t) => t.train_number).sort();

describe("D-83 (a) Express vs All trains at Macro zoom", () => {
  it("opens on Express: IC / IR / IRN (dashes normalised), never the regional R / RE / RM", () => {
    expect(DEFAULT_FLEET_FILTER).toBe("EXPRESS");
    expect(normCategory("IR-N")).toBe("IRN");
    for (const c of ["IC", "IR", "IRN", "IR-N"]) expect(isExpress({ train_category: c })).toBe(true);
    for (const c of ["R", "RE", "R-E", "RM", "CFR", ""]) expect(isExpress({ train_category: c })).toBe(false);
  });

  it("Express at Macro keeps express + every live-bridged and anchor train, hides plain regional pins", () => {
    const shown = filterFleet(FLEET, "EXPRESS", { micro: false, activeCorridorId: "M300" });
    const n = numbers(shown);
    expect(n).toEqual(expect.arrayContaining(["IC 531", "IR 1735", "IRN 1941"]));
    // OBSERVED GPS and HYPOTHETICAL replay pins are R-category here and still stay visible.
    expect(shown).toContain(gps);
    expect(shown.some((t) => t.position_source === "DEMO_REPLAY")).toBe(true);
    // Anchor regional train stays.
    expect(n).toContain("R 7001");
    // Plain regional trains (and the corridor R train at Macro zoom) are hidden.
    for (const hidden of ["R 3002", "R-E 8010", "R-M 9001", "R 5011"]) expect(n).not.toContain(hidden);
  });

  it("one click on All shows every active train, regional R included, untouched", () => {
    const all = filterFleet(FLEET, "ALL", { micro: false, activeCorridorId: null });
    expect(all).toEqual(FLEET);
    const c = countFleet(FLEET);
    expect(c.all).toBe(FLEET.length);
    expect(c.express).toBe(3);
    expect(c.regional).toBe(FLEET.length - 3);
  });

  it("Micro (zoom ≥ 8.5) shows all trains on the open corridor; the selected train always stays", () => {
    const micro = numbers(filterFleet(FLEET, "EXPRESS", { micro: true, activeCorridorId: "M300" }));
    expect(micro).toContain("R 5011");
    expect(micro).not.toContain("R 3002");
    const sel = FLEET.find((t) => t.train_number === "R 3002")!;
    const kept = filterFleet(FLEET, "EXPRESS", { micro: false, activeCorridorId: null, keepKey: trainKey(sel) });
    expect(kept).toContain(sel);
  });

  it("filtering never relabels a pin: provenance, source and TTL are passed through as-is", () => {
    for (const t of filterFleet(FLEET, "EXPRESS", { micro: false, activeCorridorId: null })) {
      const orig = FLEET.find((x) => trainKey(x) === trainKey(t) && x.position_source === t.position_source)!;
      expect(t).toBe(orig);
    }
  });

  it("the real fixture fleet keeps all three flagship anchors + the replay pin under Express", () => {
    const shown = filterFleet(FIXTURE_NATIONAL_TRAINS.trains, "EXPRESS", { micro: false, activeCorridorId: null });
    for (const f of FLAGSHIP_SIM_TRAINS) expect(shown.some((t) => t.train_number === f.train_number)).toBe(true);
  });
});

// --- (b) any-train simulator --------------------------------------------------------------------

const id = (i: number) => `M800_SEG_${String(i).padStart(3, "0")}`;
const seg = (i: number, speed = 160): RailSegment => ({
  segment_id: id(i),
  corridor_id: "M800",
  from_station: `S${i}`,
  to_station: `S${i + 1}`,
  geom_dist_start_m: i * 1000,
  geom_dist_end_m: (i + 1) * 1000,
  official_cfr_km: null,
  crs: "EPSG:3844",
  center_lat: 44.4,
  center_lon: 26 + i * 0.013,
  line_speed_baseline_kmh: speed,
  provenance: "OBSERVED",
});

describe("D-83 (b) any-train simulator: baseline pre-fill + Step 1", () => {
  it("pre-fills 160 km/h on M800 and 100 km/h on M300 / M500 / any other train", () => {
    expect(baselineSpeedFor("M800")).toBe(160);
    for (const c of ["M300", "M500", null, undefined, "RO_OTHER"]) expect(baselineSpeedFor(c)).toBe(100);
    expect(DEFAULT_SIM_TRAIN).toBe("IRN 473");
    expect(FLAGSHIP_SIM_TRAINS.map((f) => f.label)).toEqual(["IRN 473 · M300", "IR 1581 · M800", "IR 1661 · M500"]);
    expect(flagshipCorridor("IR 1581")).toBe("M800");
    expect(flagshipCorridor("R 3002")).toBeNull();
  });

  it("opposing train: flagship pairings, else the opposite-direction number of the same category", () => {
    expect(defaultOpposingTrain("IRN 473")).toBe("R 3002");
    expect(defaultOpposingTrain("IR 1581")).toBe("IR 1582");
    expect(defaultOpposingTrain("IR 1661")).toBe("IR 1662");
    expect(defaultOpposingTrain("R 5011")).toBe("R 5012");
    expect(defaultOpposingTrain("IC 532")).toBe("IC 531");
    expect(defaultOpposingTrain("special")).toBe(DES_DEFAULT_REQUEST.train_b_id);
  });

  it("custom distance runs at the pre-filled baseline; a valid HYPOTHETICAL request for ANY train", () => {
    const req = buildWhatIfRequest("R 5011", null, { baseline_kmh: 100, cap_kmh: 60, custom_km: 10 }, "CUSTOM_STRETCH");
    expect(validateWhatIf(req)).toBeNull();
    expect(req.train_number).toBe("R 5011");
    const r = localWhatIf(req);
    expect(r.provenance).toBe("HYPOTHETICAL");
    expect(r.added_delay_min).toBeCloseTo(4, 6); // 10 km: 6.0 → 10.0 min
  });

  it("segment stretches use each segment's own line speed and never cap above it", () => {
    const st = toStretch("M800", [seg(0), seg(1, 50), seg(2)])!;
    expect(st.km).toBe(3);
    const req = buildWhatIfRequest("IR 1581", st, { baseline_kmh: 160, cap_kmh: 60, custom_km: 10 }, "x");
    expect(req.restrictions.map((r) => r.baseline_speed_kmh)).toEqual([160, 50, 160]);
    expect(req.restrictions.map((r) => r.capped_speed_kmh)).toEqual([60, 50, 60]);
    expect(validateWhatIf(req)).toBeNull();
  });

  it("≥ 46 °C (AGIFER) stretch reads the MODELED rail, never satellite LST; GRAY LST does not hide a hot rail", () => {
    const segs = [seg(0), seg(1), seg(2)];
    const o = (i: number, over: Partial<SegmentThermalObservation>): SegmentThermalObservation =>
      ({
        segment_id: id(i),
        valid_coverage_pct: 90,
        lst_median_c: 30,
        lst_anomaly_c: 0,
        t_rail_est_sun_c: 40,
        acq_time_utc: "2024-07-09T09:02:00Z",
        ...over,
      }) as SegmentThermalObservation;
    const idx = new Map([
      [id(0), o(0, { lst_median_c: 55, t_rail_est_sun_c: 44 })], // hot LST, cool modeled rail → not hot
      [id(1), o(1, { t_rail_est_sun_c: 46.2 })],
      [id(2), o(2, { valid_coverage_pct: 20, lst_median_c: null, t_rail_est_sun_c: 47 })],
    ]);
    const rows = new Map(buildProfile(segs, idx, null).map((r) => [r.segment_id, r]));
    const hot = hotStretch("M800", segs, rows)!;
    expect(hot.segments.map((s) => s.segment_id)).toEqual([id(1), id(2)]);
    expect(hotStretch("M800", [seg(0)], new Map())).toBeNull();
  });

  it("stretch default: ahead, then ≥ 46 °C, then custom; a lookahead preset keeps its segments", () => {
    const st = toStretch("M800", [seg(0)]);
    expect(defaultStretchMode(st, st)).toBe("AHEAD");
    expect(defaultStretchMode(null, st)).toBe("HOT46");
    expect(defaultStretchMode(null, null)).toBe("CUSTOM");
    const p = presetStretch({
      train_number: "IRN 473",
      restrictions: [{ segment_id: "M300_SEG_133", length_km: 1.2, baseline_speed_kmh: 140, capped_speed_kmh: 60 }],
    })!;
    expect(p.corridor_id).toBe("M300");
    expect(p.segments[0]).toEqual({ segment_id: "M300_SEG_133", length_km: 1.2, baseline_kmh: 140 });
  });
});

describe("D-83 (b) Step 1 → Step 2 DES auto-link", () => {
  const step1Req = buildWhatIfRequest("IR 1581", null, { baseline_kmh: 160, cap_kmh: 60, custom_km: 15 }, "M800_SEG_128");
  const step1 = localWhatIf(step1Req);

  it("SYNC pre-fills train A, the cap, the baseline and Step 1's added delay (1 decimal)", () => {
    const req = linkedDesRequest(
      DES_DEFAULT_REQUEST,
      { train_number: "IR 1581", baseline_kmh: 160, cap_kmh: 60, added_delay_min: step1.added_delay_min },
      defaultOpposingTrain("IR 1581"),
      "SYNC",
    );
    expect(req.train_a_id).toBe("IR 1581");
    expect(req.train_b_id).toBe("IR 1582");
    expect(req.baseline_speed_kmh).toBe(160);
    expect(req.train_a_capped_speed_kmh).toBe(60);
    expect(req.train_a_initial_delay_min).toBe(Math.round(step1.added_delay_min * 10) / 10);
    expect(req.train_a_initial_delay_min).toBeCloseTo(9.4, 6); // 15 km: 5.625 → 15.0 min
    // Section, opposing offset and clearance are kept from the base scenario.
    expect(req.section_length_km).toBe(DES_DEFAULT_REQUEST.section_length_km);
    expect(req.crossing_clearance_min).toBe(DES_DEFAULT_REQUEST.crossing_clearance_min);
    expect(validateDes(req)).toBeNull();
    const run = localDes(req);
    expect(run.result.provenance).toBe("HYPOTHETICAL");
    expect(run.result.topology_label).toBe("SCHEMATIC_SINGLE_TRACK_3STATIONS");
    expect(run.result.trains[0].train_id).toBe("IR 1581");
    expect(run.result.trains[1].total_delay_min).toBeGreaterThan(0); // knock-on onto the opposing train
  });

  it("CANONICAL reproduces the Demo Day `Cap + 10 min late` scenario (R 3002 +10.0 min)", () => {
    const req = linkedDesRequest(
      DES_DEFAULT_REQUEST,
      { train_number: "IRN 473", baseline_kmh: baselineSpeedFor("M300"), cap_kmh: 60, added_delay_min: 9.2 },
      defaultOpposingTrain("IRN 473"),
      "CANONICAL",
    );
    expect(CANONICAL_DES_DELAY_MIN).toBe(10);
    expect(req).toEqual({ ...DES_DEFAULT_REQUEST, train_a_initial_delay_min: 10 });
    const b = localDes(req).result.trains[1];
    expect(b.train_id).toBe("R 3002");
    expect(b.total_delay_min).toBeCloseTo(10, 6);
  });

  it("never lets the cap exceed the section baseline and clamps a missing Step 1 delay to 0", () => {
    const req = linkedDesRequest(DES_DEFAULT_REQUEST, { train_number: "R 5011", baseline_kmh: 100, cap_kmh: 140, added_delay_min: null }, "R 5012", "SYNC");
    expect(req.train_a_capped_speed_kmh).toBe(100);
    expect(req.train_a_initial_delay_min).toBe(0);
    expect(validateDes(req)).toBeNull();
    expect(validateDes(linkedDesRequest(DES_DEFAULT_REQUEST, { train_number: "R 5011", baseline_kmh: 100, cap_kmh: 60, added_delay_min: 1 }, "R 5011", "SYNC"))).toMatch(
      /different ids/,
    );
  });
});

// --- (c) wiring ----------------------------------------------------------------------------------

describe("D-83 (c) enterprise navigation, Case Studies and decluttered map", () => {
  const src = (f: string) => readFileSync(path.resolve(__dirname, f), "utf8");
  const app = src("../App.tsx");
  const sim = src("../components/SimulateTab.tsx");
  const FORBIDDEN = /certified safe speed|measured rail temperature|speed restriction order|dispatch command/i;

  it("primary nav is National Map · M300 · M800 · M500 · Metrics & Audit; case studies move to a menu", () => {
    expect(app).toContain("National Map");
    expect(app).toContain('NAV_CORRIDORS: CorridorId[] = ["M300", "M800", "M500"]');
    expect(app).toContain("Metrics &amp; Audit");
    expect(app).toContain("Case Studies");
    expect(app).not.toContain('className="stories"');
    expect(STORIES.map((s) => s.menu)).toEqual([
      "Romania Overview",
      "Brazi–Buftea Heatwave (9 Jul 2024)",
      "Cloud-Masked Honesty (25 Jul 2024)",
      "Predeal Multi-Hazard (May 2025)",
      "Scoreboard & Verification",
    ]);
  });

  it("keys 1–5 and Esc still drive the Demo Day presets", () => {
    expect(app).toMatch(/\["1", "2", "3", "4", "5"\]\.includes\(e\.key\)\) runStory\(Number\(e\.key\) as StoryId\)/);
    expect(app).toContain('e.key === "Escape"');
    expect(app).toContain("aria-keyshortcuts={String(s.id)}");
  });

  it("the map gets the filtered fleet; Layers holds trains, filter, time, S3 field and basemap", () => {
    expect(app).toContain("trains={mapTrains}");
    expect(app).toContain("filterFleet(fleet.trains, fleetFilter");
    const layers = app.slice(app.indexOf('className="map-layers"'), app.indexOf('className="overlay-bl"'));
    for (const s of ["<TrainsPill", "1 km S3 satellite field", "Online basemap"]) expect(layers).toContain(s);
    // One compact bottom-left bar: no Zoom-to button, no second trains pill.
    const bar = app.slice(app.indexOf('className="overlay-bl"'), app.indexOf("inspector drawer"));
    expect(bar).not.toContain("Zoom to Brazi–Buftea");
    expect(bar).not.toContain("<TrainsPill");
    expect(bar).toContain("9 Jul 2024");
    expect(bar).toContain("INSUFFICIENT_LABEL");
    expect(bar.match(/className="pill /g)).toHaveLength(1);
  });

  it("macro non-anchor badges are 16 px; pins stay rail-locked MapLibre markers", () => {
    const css = src("../styles.css");
    expect(css).toMatch(/\.trains-macro \.train-pin \{ --tp-size: 16px; \}/);
    expect(src("../components/ThermalMap.tsx")).toMatch(/subpixelPositioning: true/);
  });

  it("Simulate: Step 1 What-If on top, Step 2 DES below, both HYPOTHETICAL with their disclaimers", () => {
    const s1 = sim.indexOf("Speed-cap travel time");
    const s2 = sim.indexOf("Knock-on on single track");
    expect(s1).toBeGreaterThan(0);
    expect(s2).toBeGreaterThan(s1);
    expect(sim.match(/<Prov tag="HYPOTHETICAL" \/>/g)!.length).toBeGreaterThanOrEqual(2);
    expect(sim).toContain("Not an operational speed order.");
    expect(sim).toContain("{result.topology_label}");
    expect(sim).toContain("Dashed</b> = planned timetable · <b>Solid</b> = delayed run · <b>Thick bar</b> = waiting at passing siding");
    expect(sim).toContain("Canonical +{CANONICAL_DES_DELAY_MIN} min");
    expect(sim).not.toMatch(FORBIDDEN);
    expect(app).toContain("setSimTrain(t.train_number)");
    expect(app).toContain("setSimTrain(laTrain.train_number)");
  });

  it("Inspect: observation details stay collapsed with a 100 m native preview chip", () => {
    const tab = src("../components/InspectTab.tsx");
    expect(tab).toContain('<details className="disclose obs-details">');
    expect(tab).not.toMatch(/<details className="disclose obs-details" open/);
    expect(tab).toContain("L9 100 m native");
    expect(tab).toContain('["Thermal resolution", formatThermalResolution(obs.source_sensor, obs.native_resolution_m)]');
  });
});

// --- D-84 non-binding reference scenario cap, trade-off strip & step-by-step guide ---------------

describe("D-84 reference scenario cap suggestion, delay trade-off strip & guide popover", () => {
  const src = (f: string) => readFileSync(path.resolve(__dirname, f), "utf8");
  const sim = src("../components/SimulateTab.tsx");
  const FORBIDDEN = /certified safe speed|measured rail temperature|speed restriction order|dispatch command|optimal safe speed/i;

  it("suggestReferenceCap obeys AGIFER 46 °C (−20 km/h) and CFR 50 °C (−30 km/h) references without forbidden claims", () => {
    const unmodeled = suggestReferenceCap(null, 100);
    expect(unmodeled.tier).toBe("UNMODELED");
    expect(unmodeled.suggestedCapKmh).toBeNull();

    const cool = suggestReferenceCap(43.4, 100);
    expect(cool.tier).toBe("NORMAL");
    expect(cool.suggestedCapKmh).toBeNull();

    const agifer100 = suggestReferenceCap(47.8, 100);
    expect(agifer100.tier).toBe("AGIFER_WATCH");
    expect(agifer100.suggestedCapKmh).toBe(80);

    const agifer160 = suggestReferenceCap(48.1, 160);
    expect(agifer160.tier).toBe("AGIFER_WATCH");
    expect(agifer160.suggestedCapKmh).toBe(140);

    const cfr100 = suggestReferenceCap(52.3, 100);
    expect(cfr100.tier).toBe("CFR_HEAT");
    expect(cfr100.suggestedCapKmh).toBe(70);

    const cfr160 = suggestReferenceCap(51.0, 160);
    expect(cfr160.tier).toBe("CFR_HEAT");
    expect(cfr160.suggestedCapKmh).toBe(130);

    for (const s of [unmodeled, cool, agifer100, agifer160, cfr100, cfr160]) {
      expect(`${s.badge} ${s.headline} ${s.rationale}`).not.toMatch(FORBIDDEN);
    }
  });

  it("compareCapScenarios computes monotonic lower-bound delays and flags the reference cap", () => {
    const rows = compareCapScenarios(
      "IRN 473",
      null,
      { baseline_kmh: 100, cap_kmh: 60, custom_km: 10 },
      "M300_SEG_128",
      70,
    );
    expect(rows.map((r) => r.capKmh)).toEqual([80, 70, 60, 40]);
    expect(rows.find((r) => r.capKmh === 70)?.isSuggested).toBe(true);
    expect(rows.find((r) => r.capKmh === 60)?.addedDelayMin).toBeCloseTo(4.0, 6);
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i].addedDelayMin).toBeGreaterThan(rows[i - 1].addedDelayMin);
    }
  });

  it("toStretch computes peakRailSunC while ignoring null/cloud segments and computes harmonic baseline", () => {
    const segs = [seg(0, 100), seg(1, 100), seg(2, 160)];
    const o = (i: number, tRail: number | null): SegmentThermalObservation =>
      ({
        segment_id: id(i),
        valid_coverage_pct: tRail == null ? 15 : 95,
        lst_median_c: tRail == null ? null : 44,
        lst_anomaly_c: tRail == null ? null : 5,
        t_rail_est_sun_c: tRail,
        acq_time_utc: "2024-07-09T09:02:00Z",
      }) as SegmentThermalObservation;
    const idx = new Map([
      [id(0), o(0, 44.2)],
      [id(1), o(1, 51.64)],
      [id(2), o(2, null)],
    ]);
    const rows = new Map(buildProfile(segs, idx, null).map((r) => [r.segment_id, r]));
    const st = toStretch("M800", segs, rows)!;
    expect(st.peakRailSunC).toBe(51.6);
    expect(effectiveBaselineKmh(st, 100)).toBe(110); // 3 km / (1/100 + 1/100 + 1/160) = 114.3 → 110 km/h
  });

  it("SimulateTab exposes the How-this-works guide popover, manual-only reference cap button, and auto-update status", () => {
    expect(sim).toContain("How this works");
    expect(sim).toContain("How this simulation works");
    expect(sim).toContain("Never auto-applied");
    expect(sim).toContain("Auto-updates live on every change");
    expect(sim).toContain("Recalculated just now");
    expect(sim).toContain("EU Reg. 402/2013");
    expect(sim).not.toMatch(FORBIDDEN);
  });
});
