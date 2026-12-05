import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_HAZARDS, FIXTURE_THERMAL } from "../data/fixtures";
import {
  FILTER_LABEL,
  LAYERS,
  computeSignals,
  countSignals,
  fromServerSignals,
  matchesFilter,
  type LayerId,
} from "../lib/hazards";
import {
  AGIFER_BUCKLING_REFERENCE_C,
  STRESS_MPA_PER_C,
  T_NEUTRAL_MAX_C,
  T_NEUTRAL_MIN_C,
  clampNeutral,
  idealAxialStressMpa,
} from "../lib/physics";
import {
  CANONICAL_WHAT_IF,
  DES_DEFAULT_REQUEST,
  desMatchesLocal,
  localDes,
  localWhatIf,
  validateDes,
  validateWhatIf,
} from "../lib/simulators";
import { STANDARD_SAFETY_DISCLAIMER, type WhatIfRequest } from "../types/contracts";

const canonical: WhatIfRequest = {
  train_number: "IRN 473",
  restrictions: [{ segment_id: "M300_SEG_116", ...CANONICAL_WHAT_IF }],
};

describe("What-If speed cap (HYPOTHETICAL)", () => {
  it("canonical 10 km · 100 -> 60 km/h adds exactly +4.0 min", () => {
    const r = localWhatIf(canonical);
    expect(r.baseline_travel_min).toBeCloseTo(6.0, 10);
    expect(r.scenario_travel_min).toBeCloseTo(10.0, 10);
    expect(r.added_delay_min).toBeCloseTo(4.0, 10);
    expect(r.provenance).toBe("HYPOTHETICAL");
    expect(r.disclaimer).toBe(STANDARD_SAFETY_DISCLAIMER);
  });

  it("rejects a cap above baseline and non-positive inputs", () => {
    expect(validateWhatIf(canonical)).toBeNull();
    const bad = (o: Partial<WhatIfRequest["restrictions"][0]>) =>
      validateWhatIf({ ...canonical, restrictions: [{ ...canonical.restrictions[0], ...o }] });
    expect(bad({ capped_speed_kmh: 120 })).toMatch(/cannot exceed/);
    expect(bad({ length_km: 0 })).not.toBeNull();
    expect(bad({ capped_speed_kmh: 0 })).not.toBeNull();
    expect(bad({ baseline_speed_kmh: 250, capped_speed_kmh: 60 })).not.toBeNull();
  });

  it("disclaimer cites CFR 50 °C, AGIFER 46 °C and EU Reg. 402/2013", () => {
    expect(STANDARD_SAFETY_DISCLAIMER).toMatch(/50°C/);
    expect(STANDARD_SAFETY_DISCLAIMER).toMatch(/46°C/);
    expect(STANDARD_SAFETY_DISCLAIMER).toMatch(/402\/2013/);
  });
});

describe("Schematic single-track DES (HYPOTHETICAL) — port of P3 D-37", () => {
  it("is labelled SCHEMATIC_SINGLE_TRACK_3STATIONS + HYPOTHETICAL with 2 trains", () => {
    const { result } = localDes(DES_DEFAULT_REQUEST);
    expect(result.topology_label).toBe("SCHEMATIC_SINGLE_TRACK_3STATIONS");
    expect(result.provenance).toBe("HYPOTHETICAL");
    expect(result.trains).toHaveLength(2);
    expect(result.disclaimer).toMatch(/Not an operational dispatching engine/);
  });

  it("defaults: A +4.0 min, 0 secondary — the planned 8-min loop hold absorbs the cap (D-37)", () => {
    const a = localDes(DES_DEFAULT_REQUEST).result;
    expect(a).toEqual(localDes(DES_DEFAULT_REQUEST).result); // deterministic
    const [A, B] = a.trains;
    expect(A.scheduled_arrival_min).toBeCloseTo(20, 6);
    expect(A.simulated_arrival_min).toBeCloseTo(24, 6);
    expect(A.total_delay_min).toBeCloseTo(4, 6);
    expect(A.crossing_wait_min).toBeCloseTo(4, 6); // still held 10 -> 14 at the loop
    expect(B.total_delay_min).toBe(0);
    expect(a.secondary_delay_min).toBe(0);
    expect(a.conflicts_detected).toBe(1); // every (train, station) hold counts
  });

  it("+10 min initial delay cascades +10.0 min secondary delay onto B at the loop (D-37)", () => {
    const { result, trajectories } = localDes({ ...DES_DEFAULT_REQUEST, train_a_initial_delay_min: 10 });
    const [A, B] = result.trains;
    expect(B.total_delay_min).toBeCloseTo(10, 6);
    expect(B.crossing_wait_min).toBeCloseTo(10, 6);
    expect(result.secondary_delay_min).toBeCloseTo(10, 6);
    expect(A.total_delay_min).toBeCloseTo(10, 6); // primary only: 10 late + capped running absorbed
    expect(result.conflicts_detected).toBe(1);
    // Opposing trains only pass each other at the loop (km = L).
    const L = DES_DEFAULT_REQUEST.section_length_km;
    for (const t of trajectories.simulated) expect(t.points[2].km).toBe(L);
    expect(trajectories.simulated[1].waits).toEqual([{ from: 12, to: 22, km: L }]);
  });

  it("a cap never speeds a train up and no train leaves before its planned time", () => {
    const fast = localDes({ ...DES_DEFAULT_REQUEST, train_a_capped_speed_kmh: 160 }).result;
    expect(fast.trains[0].total_delay_min).toBe(0);
    expect(fast.trains[0].simulated_arrival_min).toBeCloseTo(fast.trains[0].scheduled_arrival_min, 6);
  });

  it("validates inputs and compares live vs local results", () => {
    expect(validateDes(DES_DEFAULT_REQUEST)).toBeNull();
    expect(validateDes({ ...DES_DEFAULT_REQUEST, train_b_id: "IRN 473" })).toMatch(/different/);
    expect(validateDes({ ...DES_DEFAULT_REQUEST, section_length_km: 0 })).not.toBeNull();
    const local = localDes(DES_DEFAULT_REQUEST).result;
    expect(desMatchesLocal(local, local)).toBe(true);
    const shifted = { ...local, trains: local.trains.map((t) => ({ ...t, simulated_arrival_min: t.simulated_arrival_min + 1 })) };
    expect(desMatchesLocal(shifted, local)).toBe(false);
  });
});

describe("T_n slider — idealized CWR axial stress (MODELED)", () => {
  it("uses P2's -2.415 MPa/°C (E 210 GPa × α 1.15e-5)", () => {
    expect(STRESS_MPA_PER_C).toBeCloseTo(2.415, 10);
    expect(idealAxialStressMpa(46.87, 25)).toBeCloseTo(-52.82, 2);
  });

  it("reproduces the real committed railtemp stresses (D-31: Brazi & Predeal, 2024-07-09, T_n 25 °C)", () => {
    expect(idealAxialStressMpa(46.87, 25)).toBeCloseTo(-52.83, 1);
    expect(idealAxialStressMpa(40.28, 25)).toBeCloseTo(-36.9, 1);
    // NOTE: Day-0 contracts/fixtures/thermal_obs_demo.json predates P2's model and uses
    // ~2.49 MPa/°C (-71.2 MPa @ 53.6 °C); the UI shows committed vs recomputed side by side.
    const fx = FIXTURE_THERMAL[0];
    expect(Math.abs(idealAxialStressMpa(fx.t_rail_est_sun_c, 25) - fx.ideal_thermal_stress_mpa)).toBeGreaterThan(1);
  });

  it("is zero at T_n, compressive above, tensile below, and clamps to 15–35 °C", () => {
    expect(idealAxialStressMpa(30, 30)).toBe(0);
    expect(idealAxialStressMpa(AGIFER_BUCKLING_REFERENCE_C, 25)).toBeLessThan(0);
    expect(idealAxialStressMpa(10, 25)).toBeGreaterThan(0);
    expect(clampNeutral(5)).toBe(T_NEUTRAL_MIN_C);
    expect(clampNeutral(50)).toBe(T_NEUTRAL_MAX_C);
    // Raising T_n relieves compression at a fixed rail temperature.
    expect(idealAxialStressMpa(46, 35)).toBeGreaterThan(idealAxialStressMpa(46, 15));
  });
});

describe("Independent multi-hazard layers — never averaged (mirrors P3 risk.py)", () => {
  const allLayers = LAYERS.map((l) => l.id);
  const sig = (id: string) =>
    computeSignals(
      FIXTURE_HAZARDS.filter((h) => h.segment_id === id),
      FIXTURE_THERMAL.filter((o) => o.segment_id === id),
    );
  const byLayer = (list: ReturnType<typeof sig>) => new Map(list.map((x) => [x.layer, x]));

  it("every layer declares its unit and a published screening rule", () => {
    expect(new Set(allLayers).size).toBe(6);
    for (const l of LAYERS) {
      expect(l.unit.length).toBeGreaterThan(0);
      expect(l.ruleText.length).toBeGreaterThan(0);
    }
    expect(FILTER_LABEL.AT_LEAST_2_ACTIVE).toBe("At least 2 signals active");
    expect(FILTER_LABEL.MISSING_OBSERVATION).toBe("Missing observation");
  });

  it("keeps each layer's own unit (no unit mixing)", () => {
    const m = byLayer(sig("M300_SEG_001"));
    expect(m.get("EGMS_GROUND_MOTION")?.unit).toBe("mm/yr");
    expect(m.get("THERMAL_LST")?.unit).toBe("°C");
    expect(m.get("THERMAL_LST")?.value).toBe(FIXTURE_THERMAL[0].lst_anomaly_c);
  });

  it("thermal rule is anomaly ≥ +5.0 °C; GRAY counts as missing, not zero", () => {
    expect(byLayer(sig("M300_SEG_001")).get("THERMAL_LST")?.status).toBe("ACTIVE"); // +5.8
    const gray = byLayer(sig("M300_SEG_003")).get("THERMAL_LST")!;
    expect(gray.status).toBe("MISSING");
    expect(gray.value).toBeNull();
    const below = computeSignals([], [{ ...FIXTURE_THERMAL[0], lst_anomaly_c: 4.9 }]);
    expect(byLayer(below).get("THERMAL_LST")?.status).toBe("INACTIVE");
  });

  it("'At least 2 signals active' counts independent signals over enabled layers", () => {
    // SEG_001: LST +5.8 °C and EGMS -8.4 mm/yr. SEG_002: LST +5.3 °C but only 34.6 mm rain,
    // below the D-48 60.0 mm storm rule, so it is a single signal.
    expect(matchesFilter(countSignals(sig("M300_SEG_001"), allLayers), "AT_LEAST_2_ACTIVE")).toBe(true);
    expect(matchesFilter(countSignals(sig("M300_SEG_002"), allLayers), "AT_LEAST_2_ACTIVE")).toBe(false);
    const onlyThermal: LayerId[] = ["THERMAL_LST"];
    expect(matchesFilter(countSignals(sig("M300_SEG_001"), onlyThermal), "AT_LEAST_2_ACTIVE")).toBe(false);
  });

  it("'Missing observation' flags enabled layers without data or with INSUFFICIENT confidence", () => {
    const c = countSignals(sig("M300_SEG_002"), allLayers);
    expect(c.missing).toContain("SEISMIC_EMSC");
    expect(matchesFilter(c, "MISSING_OBSERVATION")).toBe(true);
    const insufficient = computeSignals([{ ...FIXTURE_HAZARDS[0], confidence: "INSUFFICIENT" }], []);
    expect(byLayer(insufficient).get("EGMS_GROUND_MOTION")?.status).toBe("MISSING");
  });

  it("an unrecognised unit is UNCLASSIFIED, never guessed (frost/snow in mm)", () => {
    const s2 = computeSignals([{ ...FIXTURE_HAZARDS[0], hazard_type: "FROST_SNOW", unit: "mm", value: 40 }], []);
    expect(byLayer(s2).get("FROST_SNOW")?.status).toBe("UNCLASSIFIED");
    const ok = computeSignals([{ ...FIXTURE_HAZARDS[0], hazard_type: "FROST_SNOW", unit: "°C", value: -15 }], []);
    expect(byLayer(ok).get("FROST_SNOW")?.status).toBe("ACTIVE");
  });

  it("maps P3 server signals 1:1 (NOT_ACTIVE / MISSING_OBSERVATION)", () => {
    const mapped = fromServerSignals([
      { signal_type: "EGMS_GROUND_MOTION", status: "NOT_ACTIVE", value: -1, unit: "mm/yr", observation_count: 1, screening_rule: "|velocity| >= 5.0 mm/yr" },
      { signal_type: "SEISMIC_EMSC", status: "MISSING_OBSERVATION", observation_count: 0, screening_rule: "magnitude >= 3.5 M_L" },
    ]);
    expect(mapped.map((m) => m.status)).toEqual(["INACTIVE", "MISSING"]);
    expect(mapped[0].rule).toBe("|velocity| >= 5.0 mm/yr");
  });

  it("the hazards module exposes no combined score", async () => {
    const mod = await import("../lib/hazards");
    for (const name of Object.keys(mod)) expect(name).not.toMatch(/score|average|fuse|composite/i);
  });
});

describe("UI copy guardrails (source scan)", () => {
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

  it("never presents a black-box risk score or over-claims EO capabilities", () => {
    for (const f of files) {
      const text = readFileSync(f, "utf8").toLowerCase();
      expect(text, f).not.toMatch(/risk score|composite risk|overall risk/);
      expect(text, f).not.toMatch(/detects fallen trees|fallen[- ]tree detection/);
      expect(text, f).not.toMatch(/egms predicted|predicted the (may 28|28 may|landslide)/);
    }
  });

  it("keeps the mandatory caveats in the DOM source", () => {
    const all = files.map((f) => readFileSync(f, "utf8")).join("\n");
    expect(all).toMatch(/0\.14 %/);
    expect(all).toMatch(/AGIFER/);
    expect(all).toMatch(/402\/2013/);
    expect(all).toMatch(/Hypothetical scenario cap/i);
    expect(all).toMatch(/Inspection priority/i);
  });
});

describe("Story presets", () => {
  it("segment numbers come from the trailing digits, never the M300 corridor id", async () => {
    const { neighbourhood } = await import("../lib/story");
    const { segNum } = await import("../lib/schedule");
    expect(segNum("M300_SEG_017")).toBe(17);
    expect(neighbourhood("M300_SEG_017", 2)).toEqual([
      "M300_SEG_015",
      "M300_SEG_016",
      "M300_SEG_017",
      "M300_SEG_018",
      "M300_SEG_019",
    ]);
    expect(neighbourhood("M300_SEG_001", 1)).toEqual(["M300_SEG_001", "M300_SEG_002"]);
  });

  it("falls back to the clearest / cloudiest loaded scene when the named one is absent", async () => {
    const { pickScene } = await import("../lib/story");
    const scenes = [
      { scene_id: "A", acq_time_utc: "1", source_sensor: "LANDSAT9_TIRS2" as const, pass_type: "DAY" as const, total: 10, valid: 9 },
      { scene_id: "B", acq_time_utc: "2", source_sensor: "LANDSAT9_TIRS2" as const, pass_type: "DAY" as const, total: 10, valid: 2 },
    ];
    expect(pickScene(scenes, "missing", "clearest")).toBe("A");
    expect(pickScene(scenes, "missing", "cloudiest")).toBe("B");
    expect(pickScene(scenes, "B", "clearest")).toBe("B");
  });
});

describe("DES local preview parity with P3's Python model", () => {
  it("matches backend/simulator/single_track_des.py on 60 varied requests", async () => {
    const { cases } = (await import("./data/des_parity_p3.json")).default as unknown as {
      cases: { request: Parameters<typeof localDes>[0]; result: Omit<ReturnType<typeof localDes>["result"], "disclaimer"> }[];
    };
    expect(cases.length).toBe(60);
    for (const { request, result } of cases) {
      const local = localDes(request).result;
      expect(local.conflicts_detected, JSON.stringify(request)).toBe(result.conflicts_detected);
      expect(local.secondary_delay_min).toBeCloseTo(result.secondary_delay_min, 5);
      local.trains.forEach((t, i) => {
        const p = result.trains[i];
        expect(t.train_id).toBe(p.train_id);
        expect(t.scheduled_arrival_min, JSON.stringify(request)).toBeCloseTo(p.scheduled_arrival_min, 5);
        expect(t.simulated_arrival_min, JSON.stringify(request)).toBeCloseTo(p.simulated_arrival_min, 5);
        expect(t.crossing_wait_min, JSON.stringify(request)).toBeCloseTo(p.crossing_wait_min, 5);
        expect(t.total_delay_min).toBeCloseTo(p.total_delay_min, 5);
      });
    }
  });
});
