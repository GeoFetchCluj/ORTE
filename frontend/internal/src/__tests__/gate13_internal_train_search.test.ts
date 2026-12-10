/**
 * D-88 universal active-train search & Live Train Inspector (App 1 `Trains` tab):
 * (a) `searchActiveTrains`: diacritic- / case-insensitive match on number, origin, destination,
 *     prev / next station and corridor; All / Express / Regional / Live Bridged filters; priority
 *     order (number prefix → live-bridged → anchor → numeric).
 * (b) `trainThermalContext`: OBSERVED LST through `displayLst` (GRAY < 50 %), MODELED rail kept
 *     separate with its own time, circulation date never merged with the scene date.
 * (c) Wiring: RouteTab keeps the flagship timetable; App selects + flies + keeps the pin visible;
 *     top-bar search shortcut; zero forbidden safety wording, AIM Space refs or localStorage.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_NATIONAL_TRAINS } from "../data/fixtures";
import { trainThermalContext } from "../lib/trainInspector";
import {
  TRAIN_SEARCH_FILTERS,
  TRAIN_SEARCH_PLACEHOLDER,
  TRAIN_SOURCE_BADGE,
  compassPoint,
  countTrainFilters,
  filterFleet,
  foldText,
  rankLabel,
  searchActiveTrains,
  trainKey,
  trainNumberPrefix,
} from "../lib/trains";
import type { LiveRailStressSegment, NationalTrainPosition, SegmentThermalObservation } from "../types/contracts";

const base: NationalTrainPosition = {
  train_number: "R 3002",
  train_category: "R",
  operator: "CFR Călători",
  service_date: "2026-12-12",
  origin: "Ploiești Vest",
  destination: "București Nord",
  lat: 44.6,
  lon: 26.0,
  bearing_deg: 180,
  prev_station: "Brazi",
  next_station: "Buftea",
  prev_departure_local: "10:00",
  next_arrival_local: "10:20",
  leg_progress_pct: 40,
  corridor_id: "M300",
  segment_id: "M300_SEG_117",
  progress_m: 100,
  is_anchor_train: false,
  position_source: "TIMETABLE_INTERPOLATED",
  provenance: "MODELED",
  confidence_class: "SCHEDULE_ONLY",
  observation_age_sec: null,
  ttl_remaining_sec: null,
};
const mk = (o: Partial<NationalTrainPosition>): NationalTrainPosition => ({ ...base, ...o });

const FLEET: NationalTrainPosition[] = [
  mk({ train_number: "IC 531", train_category: "IC", origin: "București Nord", destination: "Cluj Napoca", prev_station: "Brașov", next_station: "Sighișoara", corridor_id: null, segment_id: null }),
  mk({ train_number: "IR 1531", train_category: "IR-N", origin: "Curtici", destination: "Timișoara Nord", prev_station: "Arad", next_station: "Vinga", corridor_id: null, segment_id: null }),
  mk({ train_number: "IR 1581", train_category: "IR", origin: "București Nord", destination: "Constanța", prev_station: "Lehliu", next_station: "Fetești", corridor_id: "M800", segment_id: "M800_SEG_040", is_anchor_train: true }),
  mk({ train_number: "R 9001", train_category: "R", origin: "Constanța", destination: "Mangalia", prev_station: "Eforie Nord", next_station: "Techirghiol", corridor_id: "M800", segment_id: null }),
  mk({ train_number: "R 3002" }),
  mk({
    train_number: "IRN 473",
    train_category: "IRN",
    service_date: "2026-12-11",
    origin: "Lőkösháza (Curtici)",
    is_anchor_train: true,
    position_source: "DEMO_REPLAY",
    provenance: "HYPOTHETICAL",
    confidence_class: "DEMO_REPLAY",
    observation_age_sec: 12,
    ttl_remaining_sec: 108,
  }),
  mk({
    train_number: "R 5005",
    train_category: "R",
    origin: "Pitești",
    destination: "Craiova",
    prev_station: "Slatina",
    next_station: "Balș",
    corridor_id: null,
    segment_id: null,
    position_source: "GPS_AGGREGATED",
    provenance: "OBSERVED",
    confidence_class: "HIGH_CONCORDANT",
    observation_age_sec: 20,
    ttl_remaining_sec: 100,
  }),
];
const nums = (ts: NationalTrainPosition[]) => ts.map((t) => t.train_number);

describe("D-88 (a) searchActiveTrains: diacritic-insensitive universal search", () => {
  it("folds ș ş ț ţ ă â î ő and case", () => {
    expect(foldText("Brașov Sighişoara ȚĂRÂÎ Lőkösháza")).toBe("brasov sighisoara tarai lokoshaza");
    expect(foldText("  Cluj   Napoca ")).toBe("cluj napoca");
  });

  it("finds a city / station typed without diacritics, in any case", () => {
    expect(nums(searchActiveTrains(FLEET, "brasov", "ALL"))).toEqual(["IC 531"]);
    expect(nums(searchActiveTrains(FLEET, "SIGHISOARA", "ALL"))).toEqual(["IC 531"]);
    expect(nums(searchActiveTrains(FLEET, "cluj", "ALL"))).toEqual(["IC 531"]);
    expect(nums(searchActiveTrains(FLEET, "Brașov", "ALL"))).toEqual(["IC 531"]);
    expect(nums(searchActiveTrains(FLEET, "lokoshaza", "ALL"))).toEqual(["IRN 473"]);
    // prev / next station
    expect(nums(searchActiveTrains(FLEET, "techirghiol", "ALL"))).toEqual(["R 9001"]);
    expect(nums(searchActiveTrains(FLEET, "bals", "ALL"))).toEqual(["R 5005"]);
  });

  it("matches multi-word queries word by word across fields", () => {
    expect(nums(searchActiveTrains(FLEET, "bucuresti constanta", "ALL"))).toEqual(["IR 1581"]);
    expect(nums(searchActiveTrains(FLEET, "timisoara nord", "ALL"))).toEqual(["IR 1531"]);
  });

  it("matches train numbers by prefix with or without space / category", () => {
    expect(nums(searchActiveTrains(FLEET, "IC 531", "ALL"))).toEqual(["IC 531"]);
    expect(nums(searchActiveTrains(FLEET, "ic531", "ALL"))).toEqual(["IC 531"]);
    expect(nums(searchActiveTrains(FLEET, "473", "ALL"))).toEqual(["IRN 473"]);
    expect(nums(searchActiveTrains(FLEET, "15", "ALL"))).toEqual(["IR 1581", "IR 1531"]); // both prefix: anchor first
    expect(trainNumberPrefix(FLEET[0], "ic 5")).toBe(true);
    // `IC 531` never pulls `IR 1531` in via a station containing "ic" (Curtici).
    expect(nums(searchActiveTrains(FLEET, "IC 531", "ALL"))).not.toContain("IR 1531");
  });

  it("matches a corridor id", () => {
    expect(nums(searchActiveTrains(FLEET, "M800", "ALL"))).toEqual(["IR 1581", "R 9001"]);
    expect(nums(searchActiveTrains(FLEET, "m300", "ALL"))).toEqual(["IRN 473", "R 3002"]);
  });

  it("All / Express / Regional / Live Bridged filters with per-chip counts", () => {
    expect(TRAIN_SEARCH_FILTERS.map((f) => f.label)).toEqual(["All", "Express (IC/IRN/IR)", "Regional (R)", "Live Bridged"]);
    expect(nums(searchActiveTrains(FLEET, "", "EXPRESS")).sort()).toEqual(["IC 531", "IR 1531", "IR 1581", "IRN 473"]);
    expect(nums(searchActiveTrains(FLEET, "", "REGIONAL")).sort()).toEqual(["R 3002", "R 5005", "R 9001"]);
    expect(nums(searchActiveTrains(FLEET, "", "LIVE"))).toEqual(["R 5005", "IRN 473"]);
    expect(countTrainFilters(FLEET)).toEqual({ ALL: 7, EXPRESS: 4, REGIONAL: 3, LIVE: 2 });
    // filter + query combine
    expect(nums(searchActiveTrains(FLEET, "bucuresti", "REGIONAL"))).toEqual(["R 3002"]);
  });

  it("orders: number prefix → live GPS → Demo Replay → anchor → numeric", () => {
    expect(nums(searchActiveTrains(FLEET, "", "ALL"))).toEqual(["R 5005", "IRN 473", "IR 1581", "IC 531", "IR 1531", "R 3002", "R 9001"]);
    // `bucuresti`: the bridged replay pin and the anchor rank above plain timetable trains.
    expect(nums(searchActiveTrains(FLEET, "bucuresti", "ALL"))).toEqual(["IRN 473", "IR 1581", "IC 531", "R 3002"]);
  });

  it("never mutates or relabels a pin, and returns [] (clean empty state) on no match", () => {
    const before = JSON.stringify(FLEET);
    const out = searchActiveTrains(FLEET, "", "ALL");
    expect(JSON.stringify(FLEET)).toBe(before);
    for (const t of out) expect(FLEET).toContain(t);
    expect(searchActiveTrains(FLEET, "zzz-nowhere", "ALL")).toEqual([]);
  });

  it("works on the committed offline fixture (Demo Day 100 % offline)", () => {
    const fx = FIXTURE_NATIONAL_TRAINS.trains;
    expect(nums(searchActiveTrains(fx, "irn 473", "ALL"))).toEqual(["IRN 473"]);
    expect(searchActiveTrains(fx, "", "LIVE").every((t) => t.position_source !== "TIMETABLE_INTERPOLATED")).toBe(true);
    expect(searchActiveTrains(fx, "", "ALL")[0].position_source).not.toBe("TIMETABLE_INTERPOLATED");
  });

  it("a picked regional train stays on the Express map via keepKey", () => {
    const r = FLEET.find((t) => t.train_number === "R 9001")!;
    const ctx = { micro: false, activeCorridorId: null };
    expect(filterFleet(FLEET, "EXPRESS", ctx)).not.toContain(r);
    expect(filterFleet(FLEET, "EXPRESS", { ...ctx, keepKey: trainKey(r) })).toContain(r);
  });

  it("rank chip, compass and strict provenance badge labels", () => {
    expect(rankLabel(FLEET[1])).toBe("IRN");
    expect(rankLabel(FLEET[0])).toBe("IC");
    expect(compassPoint(176)).toBe("S");
    expect(compassPoint(94)).toBe("E");
    expect(compassPoint(-10)).toBe("N");
    expect(TRAIN_SOURCE_BADGE).toEqual({
      TIMETABLE_INTERPOLATED: "Timetable",
      GPS_AGGREGATED: "Live Passenger GPS",
      DEMO_REPLAY: "Demo Replay",
    });
    expect(TRAIN_SEARCH_PLACEHOLDER).toMatch(/number, city, station, or corridor/);
  });
});

describe("D-88 (b) trainThermalContext: Guardrails 1 & 2 under any train", () => {
  const obs = (o: Partial<SegmentThermalObservation>) =>
    ({
      segment_id: "M300_SEG_117",
      source_sensor: "LANDSAT9_TIRS2",
      native_resolution_m: 100,
      pass_type: "DAY",
      acq_time_utc: "2024-07-09T09:02:00Z",
      valid_coverage_pct: 96,
      lst_median_c: 44.7,
      t_rail_est_sun_c: 47.2,
      ...o,
    }) as SegmentThermalObservation;
  const segs = new Map([["M300_SEG_117", { from_station: "Brazi", to_station: "Buftea" }]]);
  const train = FLEET.find((t) => t.train_number === "R 3002")!;

  it("VALID: OBSERVED LST + MODELED scene-day rail, scene date kept apart from circulation date", () => {
    const c = trainThermalContext(train, new Map([["M300_SEG_117", obs({})]]), null, segs)!;
    expect(c.lstC).toBe(44.7);
    expect(c.status).toBe("VALID");
    expect(c.railSunC).toBe(47.2);
    expect(c.railSource).toBe("SCENE_WEATHER");
    expect(c.railAtAgifer).toBe(true);
    expect(c.sceneAcqUtc).toBe("2024-07-09T09:02:00Z");
    expect(c.sceneAcqUtc!.slice(0, 10)).not.toBe(train.service_date);
    expect(c.segmentLoaded).toBe(true);
    expect(c.from_station).toBe("Brazi");
  });

  it("< 50 % clear stays GRAY: no LST value even if the payload carries one", () => {
    const c = trainThermalContext(train, new Map([["M300_SEG_117", obs({ valid_coverage_pct: 31, lst_median_c: 39.9 })]]), null, segs)!;
    expect(c.lstC).toBeNull();
    expect(c.status).toBe("INSUFFICIENT");
    expect(c.coveragePct).toBe(31);
  });

  it("today's MODELED rail (live weather) wins over scene-day rail, with its own timestamp", () => {
    const today = new Map([["M300_SEG_117", { t_rail_est_sun_c: 12.5, observed_at_utc: "2026-12-12T08:00:00Z" } as LiveRailStressSegment]]);
    const c = trainThermalContext(train, new Map([["M300_SEG_117", obs({})]]), today, segs)!;
    expect(c.railSunC).toBe(12.5);
    expect(c.railSource).toBe("TODAY_WEATHER");
    expect(c.railAtUtc).toBe("2026-12-12T08:00:00Z");
    expect(c.railAtAgifer).toBe(false);
    expect(c.lstC).toBe(44.7);
  });

  it("no context off the deep corridors or without a snapped segment", () => {
    expect(trainThermalContext(FLEET[0], new Map(), null, segs)).toBeNull();
    expect(trainThermalContext(FLEET.find((t) => t.train_number === "R 9001")!, new Map(), null, segs)).toBeNull();
    expect(trainThermalContext(null, new Map(), null, segs)).toBeNull();
    const unobserved = trainThermalContext(train, new Map(), null, new Map())!;
    expect(unobserved.status).toBe("NO_OBSERVATION");
    expect(unobserved.lstC).toBeNull();
    expect(unobserved.segmentLoaded).toBe(false);
  });
});

describe("D-88 (c) wiring & guardrails", () => {
  const src = (f: string) => readFileSync(path.resolve(__dirname, f), "utf8");
  const route = src("../components/RouteTab.tsx");
  const search = src("../components/TrainSearch.tsx");
  const app = src("../App.tsx");
  const hud = src("../components/LiveTrains.tsx");
  const FORBIDDEN = /certified safe speed|measured rail temperature|speed restriction order|dispatch command/i;

  it("RouteTab keeps the 3 flagship buttons + CFR timetable + circulation date picker, adds search + inspector", () => {
    expect(route).toMatch(/\["IRN 473"|\[PRIMARY, "M300"\]/);
    expect(route).toContain('["IR 1581", "M800"]');
    expect(route).toContain('["IR 1661", "M500"]');
    expect(route).toContain("Train circulation date (origin)");
    expect(route).toContain('className="timeline is-boxed"');
    expect(route).toContain("<TrainSearch");
    expect(route).toContain("<TrainInspector");
    expect(route.indexOf("<TrainSearch")).toBeLessThan(route.indexOf("Flagship timetable"));
  });

  it("inspector shows circulation date, leg progress, heading, TTL, OBSERVED/MODELED context and actions", () => {
    for (const s of [
      "Circulation date (origin)",
      "En route:",
      "heading {Math.round(train.bearing_deg)}°",
      "Live Bridged · GDPR RAM TTL",
      '<Prov tag="OBSERVED" />',
      '<Prov tag="MODELED" />',
      "Insufficient Data",
      "Scene date",
      "Inspect Segment",
      "Fly to & Follow",
      "Simulate Speed Cap",
    ])
      expect(search).toContain(s);
    expect(search).toContain("formatThermalResolution");
    expect(search).not.toMatch(/\b30 m native|L9 30 m|Landsat 9 30 m/);
  });

  it("App: search pick selects + flies + stays on Trains; Simulate reuses D-83 simTrain; keepKey keeps the pin", () => {
    expect(app).toContain("const pickTrain = useCallback((t: NationalTrainPosition) => selectTrain(t, true)");
    expect(app).toContain("mapRef.current?.flyToPoint([t.lon, t.lat]");
    expect(app).toContain("trainSel.setFollowKey(trainKey(t))");
    expect(app).toMatch(/const simulateTrain = useCallback\(\(t: NationalTrainPosition\) => \{\s+setSimTrain\(t\.train_number\);/);
    expect(app).toContain('setTab("simulate")');
    expect(app).toContain("keepKey: trainSel.selectedKey");
    expect(app).toContain("fleetTrains={fleet.trains}");
    expect(app).toContain("trainThermalContext(selectedTrain, sceneObs");
  });

  it("top-bar search shortcut + `/` key open the Trains tab with the search focused", () => {
    expect(hud).toContain('className="fh-search"');
    expect(app).toContain("onSearch={openTrainSearch}");
    expect(app).toContain('e.key === "/"');
    expect(route).toContain("searchRef.current?.focus()");
  });

  it("zero forbidden safety wording, AIM Space refs or localStorage in the new code", () => {
    for (const f of [route, search, src("../lib/trainInspector.ts"), src("../lib/trains.ts")]) {
      expect(f).not.toMatch(FORBIDDEN);
      expect(f).not.toMatch(/aim.?space/i);
      expect(f).not.toMatch(/localStorage|sessionStorage/);
    }
  });
});
