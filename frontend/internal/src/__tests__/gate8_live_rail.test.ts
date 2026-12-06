/**
 * D-67 Today · Rail map mode, recent scenes and the pinned live card:
 * - colour ramp (winter tensile blues < 15 °C, teal 15–32 °C, amber → red ≥ 40 °C)
 * - provenance separation (always MODELED; never OBSERVED, never satellite LST)
 * - graceful offline (404 / unreachable / OFFLINE / not MODELED → toggle disabled, no fixture)
 * - recent passes never mix into the Summer 2024 union, defaults or KPIs
 * - zero forbidden operational wording
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import liveRailFixture from "@fixtures/live_rail_stress_demo.json";
import { fetchLiveRailStress, heatmapPath, LIVE_TIMEOUT_MS } from "../api/client";
import {
  DEFAULT_RAIL_MAP_MODE,
  LIVE_RAIL_LEGEND,
  LIVE_RAIL_NOTE,
  RAIL_TODAY_OFFLINE_HINT,
  liveRailAvailable,
  liveRailColor,
  liveRailIndex,
  liveRailPill,
  liveRailTooltipHtml,
  rejectLiveRail,
  summarizeLiveRail,
  type LiveRailLoad,
} from "../lib/liveRail";
import {
  UNION_VIEW,
  archiveObservations,
  corridorScenes,
  defaultView,
  isRecentObs,
  isValidView,
  unionIndex,
  unionLabel,
  summarizeView,
  viewIndex,
} from "../lib/corridorView";
import type { LiveCorridorRailStressResponse, LiveRailStressSegment, SegmentThermalObservation } from "../types/contracts";

const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const FIXTURE = liveRailFixture as LiveCorridorRailStressResponse;

const railRow = (o: Partial<LiveRailStressSegment>): LiveRailStressSegment => ({
  ...FIXTURE.segments[0],
  ...o,
});
const payload = (o: Partial<LiveCorridorRailStressResponse> = {}): LiveCorridorRailStressResponse => ({ ...FIXTURE, ...o });
const ok = (d: LiveCorridorRailStressResponse): LiveRailLoad => ({ state: "ok", data: d });

describe("D-67 modeled rail colour ramp", () => {
  it("winter tensile is blue below 15 °C, deeper when colder", () => {
    expect(liveRailColor(-10)).toBe("#1D4ED8");
    expect(liveRailColor(-25)).toBe("#1D4ED8");
    const c = liveRailColor(0);
    expect(c).toMatch(/^#[0-9A-F]{6}$/);
    // Blue channel dominates for every winter value.
    for (const t of [-20, -5, 0, 5, 10, 14.9]) {
      const [r, , b] = [1, 3, 5].map((i) => parseInt(liveRailColor(t).slice(i, i + 2), 16));
      expect(b, String(t)).toBeGreaterThan(r);
    }
  });

  it("near neutral 15–32 °C is flat teal #0F766E", () => {
    for (const t of [15, 20, 25, 32]) expect(liveRailColor(t)).toBe("#0F766E");
  });

  it("summer compressive runs amber #D97706 at 40 °C to red #DC2626 at ≥ 50 °C", () => {
    expect(liveRailColor(40)).toBe("#D97706");
    expect(liveRailColor(50)).toBe("#DC2626");
    expect(liveRailColor(62)).toBe("#DC2626");
    const mid = liveRailColor(36);
    expect(mid).not.toBe("#0F766E");
    expect(mid).not.toBe("#D97706");
  });

  it("legend names all three regimes in words, not colour alone", () => {
    expect(LIVE_RAIL_LEGEND.map((l) => l.label)).toEqual(["< 15 winter tensile", "15–32 near neutral", "≥ 40 summer compressive"]);
  });
});

describe("D-67 provenance separation (always MODELED)", () => {
  it("scale pill: Micro · Live Weather → UIC 60 Rail Model · <corridor>, MODELED", () => {
    const p = liveRailPill("M800");
    expect([p.scale, p.sensor, p.where]).toEqual(["Micro", "Live Weather → UIC 60 Rail Model", "M800"]);
    expect(p.provenance).toBe("MODELED");
    expect(JSON.stringify(p)).not.toMatch(/OBSERVED|Landsat|LST/);
  });

  it("App shows the pill's own provenance badge and switches the pill only in Today · Rail", () => {
    const app = src("../App.tsx");
    expect(app).toContain("<Prov tag={pill.provenance} />");
    expect(app).toContain('railToday ? liveRailPill(activeCorridorId)');
    expect(app).not.toMatch(/<Prov tag="OBSERVED" \/>\s*\{pillDate/);
  });

  it("accepts the contract fixture; rejects any payload or row that is not MODELED", () => {
    expect(rejectLiveRail(FIXTURE)).toBeNull();
    expect(rejectLiveRail(payload({ provenance: "OBSERVED" as never }))).toMatch(/not MODELED/);
    expect(rejectLiveRail(payload({ segments: [railRow({ provenance: "OBSERVED" as never })] }))).toMatch(/not MODELED/);
    expect(rejectLiveRail(null)).not.toBeNull();
    expect(rejectLiveRail({ live_status: "LIVE", provenance: "MODELED" })).toMatch(/segments/);
  });

  it("tooltip says MODELED + live weather + not satellite LST, and shows stress with its regime", () => {
    const html = liveRailTooltipHtml({ segment_id: "M300_SEG_117", from_station: "Brazi", to_station: "Buftea" }, FIXTURE.segments[0]);
    expect(html).toContain("MODELED");
    expect(html).toContain("live Open-Meteo weather");
    expect(html).toContain("not satellite LST");
    expect(html).toContain("0.1 °C");
    expect(html).toContain("+60.2 MPa · Winter tensile");
    expect(html).not.toContain("OBSERVED");
    expect(html).not.toMatch(/Corridor surface|Clear sky/);
  });

  it("tooltip escapes station names and handles a segment with no modeled row", () => {
    const html = liveRailTooltipHtml({ segment_id: "X", from_station: "<b>a</b>", to_station: "b" }, undefined);
    expect(html).not.toContain("<b>a</b>");
    expect(html).toContain("No modeled value");
    expect(html).not.toMatch(/°C/);
  });

  it("Inspect keeps the archived Landsat 9 observation under the modeled card", () => {
    const tab = src("../components/InspectTab.tsx");
    const card = tab.indexOf("<LiveRailCard");
    const archived = tab.indexOf("Archived satellite · Landsat 9");
    const lead = tab.indexOf('aria-label="Corridor surface temperature"');
    expect(card).toBeGreaterThan(0);
    expect(archived).toBeGreaterThan(card);
    expect(lead).toBeGreaterThan(archived);
    const rail = src("../components/LiveRailCard.tsx");
    expect(rail).toContain('<Prov tag="MODELED" />');
    expect(rail).not.toContain('<Prov tag="OBSERVED" />');
    for (const k of ["air_temp_c", "wind_speed_ms", "solar_rad_wm2", "precip_mm", "ideal_thermal_stress_mpa", "t_rail_est_shade_c"]) {
      expect(rail).toContain(k);
    }
  });
});

describe("D-67 graceful offline", () => {
  it("only a LIVE payload with segments enables the toggle", () => {
    expect(DEFAULT_RAIL_MAP_MODE).toBe("SATELLITE");
    expect(RAIL_TODAY_OFFLINE_HINT).toBe("Offline — archive active");
    expect(liveRailAvailable(ok(FIXTURE))).toBe(true);
    expect(liveRailAvailable(ok(payload({ live_status: "OFFLINE", segments: [] })))).toBe(false);
    expect(liveRailAvailable(ok(payload({ segments: [] })))).toBe(false);
    expect(liveRailAvailable({ state: "offline", reason: "x" })).toBe(false);
    expect(liveRailAvailable({ state: "loading" })).toBe(false);
    expect(liveRailIndex({ state: "offline", reason: "x" }).size).toBe(0);
    expect(liveRailIndex(ok(payload({ live_status: "OFFLINE" }))).size).toBe(0);
    expect(liveRailIndex(ok(FIXTURE)).get("M300_SEG_117")?.t_rail_est_sun_c).toBe(0.08);
  });

  it("App: disabled toggle uses aria-disabled + the calm hint, and falls back to Satellite when offline", () => {
    const app = src("../App.tsx");
    expect(app).toContain("aria-disabled={!railAvailable}");
    expect(app).toContain("RAIL_TODAY_OFFLINE_HINT");
    expect(app).toMatch(/if \(!railAvailable && railMode === "RAIL_TODAY"\) setRailMode\("SATELLITE"\)/);
    expect(app).toContain("Satellite <span");
    expect(app).toContain("Today · Rail <span");
    // Stories 2–4 tell the archived satellite heatwave.
    expect(app).toContain('if (id !== 1) setRailMode("SATELLITE")');
  });

  describe("fetchLiveRailStress (live-only, never a fixture)", () => {
    afterEach(() => vi.unstubAllGlobals());
    const respond = (status: number, body: unknown) =>
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));

    it("uses a 6 s live timeout", () => expect(LIVE_TIMEOUT_MS).toBe(6000));

    it("LIVE payload → ok", async () => {
      respond(200, FIXTURE);
      const r = await fetchLiveRailStress();
      expect(r.state).toBe("ok");
      const call = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
      expect(call).toContain("/api/internal/live-rail-stress?corridor_id=ALL");
    });

    it("route not merged (404) → offline, no fixture", async () => {
      respond(404, { detail: "Not Found" });
      const r = await fetchLiveRailStress();
      expect(r).toEqual({ state: "offline", reason: "live rail model route not on internal_api yet" });
    });

    it("network down → offline", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
      const r = await fetchLiveRailStress();
      expect(r.state).toBe("offline");
    });

    it("payload claiming OBSERVED → offline (rejected)", async () => {
      respond(200, payload({ provenance: "OBSERVED" as never }));
      const r = await fetchLiveRailStress();
      expect(r.state).toBe("offline");
      expect(r.state === "offline" && r.reason).toMatch(/rejected/);
    });
  });
});

describe("D-67 corridor roll-up", () => {
  it("counts regimes and the °C range on one corridor only", () => {
    const idx = new Map<string, LiveRailStressSegment>(
      [
        railRow({ segment_id: "M300_SEG_001", t_rail_est_sun_c: -3, stress_regime: "TENSILE_WINTER" }),
        railRow({ segment_id: "M300_SEG_002", t_rail_est_sun_c: 24, stress_regime: "NEUTRAL" }),
        railRow({ segment_id: "M300_SEG_003", t_rail_est_sun_c: 47, stress_regime: "COMPRESSIVE_SUMMER" }),
        railRow({ segment_id: "M800_SEG_001", corridor_id: "M800", t_rail_est_sun_c: 99 }),
      ].map((r) => [r.segment_id, r]),
    );
    expect(summarizeLiveRail(idx, "M300")).toEqual({ n: 3, min: -3, max: 47, tensile: 1, neutral: 1, compressive: 1 });
    expect(summarizeLiveRail(idx, "M500").n).toBe(0);
  });
});

// --- recent scenes ---------------------------------------------------------------------------

const obs = (seg: string, scene: string, acq: string, cov: number, lst = 40): SegmentThermalObservation =>
  ({
    segment_id: seg,
    scene_id: scene,
    acq_time_utc: acq,
    pass_type: "DAY",
    source_sensor: "LANDSAT9_TIRS2",
    valid_coverage_pct: cov,
    lst_median_c: cov >= 50 ? lst : null,
    lst_anomaly_c: cov >= 50 ? 1 : null,
    native_resolution_m: 100,
  }) as unknown as SegmentThermalObservation;

const JUL9 = "LC09_L2SP_182029_20240709_x";
const JUL25 = "LC09_L2SP_182029_20240725_x";
const DEC = "LC09_L2SP_182029_20261203_x";
const M800_A = "LC09_L2SP_181029_20240711_x";
const M800_B = "LC09_L2SP_182029_20240718_x";

describe("D-67 recent Landsat 9 passes in the Scene dropdown", () => {
  it("the heatmap request asks for recent passes", () => {
    expect(heatmapPath("DAY")).toBe("/api/internal/heatmap?pass_type=DAY&corridor_id=ALL&include_recent=true");
  });

  const m300 = [
    obs("M300_SEG_001", JUL9, "2024-07-09T09:14:00Z", 100),
    obs("M300_SEG_002", JUL9, "2024-07-09T09:14:00Z", 40),
    obs("M300_SEG_001", JUL25, "2024-07-25T09:14:00Z", 30),
    obs("M300_SEG_002", JUL25, "2024-07-25T09:14:00Z", 20),
    // A perfectly clear December pass must NOT become the default.
    obs("M300_SEG_001", DEC, "2026-12-03T09:20:00Z", 100, 3),
    obs("M300_SEG_002", DEC, "2026-12-03T09:20:00Z", 100, 2),
  ];

  it("recent is detected by acquisition time; the archive is untouched", () => {
    expect(isRecentObs({ acq_time_utc: "2026-12-03T09:20:00Z" })).toBe(true);
    expect(isRecentObs({ acq_time_utc: "2024-08-19T09:00:00Z" })).toBe(false);
    expect(archiveObservations(m300)).toHaveLength(4);
  });

  it("M300 still opens on the July 2024 clear scene (stories 2–5), recent pass is listed", () => {
    const scenes = corridorScenes(m300, "M300");
    expect(scenes.map((s) => s.scene_id)).toContain(DEC);
    expect(defaultView("M300", scenes)).toBe(JUL9);
    expect(isValidView(DEC, scenes)).toBe(true);
  });

  it("the union never mixes a recent pass into the Summer 2024 archive", () => {
    const rows = [
      obs("M800_SEG_001", M800_A, "2024-07-11T09:00:00Z", 20),
      obs("M800_SEG_001", M800_B, "2024-07-18T09:00:00Z", 30),
      obs("M800_SEG_001", DEC, "2026-12-03T09:20:00Z", 100, 4),
      obs("M800_SEG_002", M800_A, "2024-07-11T09:00:00Z", 90),
    ];
    const scenes = corridorScenes(rows, "M800");
    expect(defaultView("M800", scenes)).toBe(UNION_VIEW);
    const u = unionIndex(rows, "M800");
    // Cloudy in both archive scenes → GRAY, never filled from the December pass.
    expect(u.get("M800_SEG_001")?.scene_id).not.toBe(DEC);
    expect(u.get("M800_SEG_001")?.lst_median_c).toBeNull();
    for (const o of u.values()) expect(isRecentObs(o)).toBe(false);
    expect(unionLabel(scenes, summarizeView(viewIndex(rows, "M800", UNION_VIEW)))).not.toContain("2026");
  });

  it("one archive scene + one recent pass is not a union", () => {
    const rows = [obs("M500_SEG_001", M800_A, "2024-08-19T09:00:00Z", 100), obs("M500_SEG_001", DEC, "2026-12-03T09:20:00Z", 100)];
    const scenes = corridorScenes(rows, "M500");
    expect(isValidView(UNION_VIEW, scenes)).toBe(false);
    expect(defaultView("M500", scenes)).toBe(M800_A);
  });

  it("KPIs and hazards read the archive only; the dropdown groups the two", () => {
    const app = src("../App.tsx");
    expect(app).toMatch(/archiveObservations\(observations\)\.filter\(\(o\) => analysisIds\.has/);
    expect(app).toContain('label="Summer 2024 heatwave archive"');
    expect(app).toContain('label="Recent · daily pull"');
  });
});

describe("D-67 live card is pinned above the fold", () => {
  const tab = src("../components/InspectTab.tsx");
  const national = tab.slice(tab.indexOf("function NationalOverview"), tab.indexOf("function CorridorOverview"));
  const corridor = tab.slice(tab.indexOf("function CorridorOverview"), tab.indexOf("function NextSteps"));

  it("National Overview: right under the hero, above the heat numbers and the triage", () => {
    const live = national.indexOf("<LiveConditionsCard");
    expect(live).toBeGreaterThan(national.indexOf("</header>"));
    expect(live).toBeLessThan(national.indexOf('className="lead-pair"'));
    expect(live).toBeLessThan(national.indexOf("<RailHeatTriage"));
    expect(national.match(/<LiveConditionsCard/g)).toHaveLength(1);
  });

  it("Corridor Overview: right under the hero, above the scene stats", () => {
    const live = corridor.indexOf("<LiveConditionsCard");
    expect(live).toBeGreaterThan(corridor.indexOf("</header>"));
    expect(live).toBeLessThan(corridor.indexOf('className="lead-pair"'));
    expect(corridor.match(/<LiveConditionsCard/g)).toHaveLength(1);
  });
});

describe("D-67 zero forbidden operational wording", () => {
  it("rail mode copy never issues orders or calls the model measured rail temperature", () => {
    const texts = [
      LIVE_RAIL_NOTE,
      liveRailTooltipHtml({ segment_id: "a", from_station: "b", to_station: "c" }, FIXTURE.segments[0]),
      src("../lib/liveRail.ts"),
      src("../components/LiveRailCard.tsx"),
    ];
    for (const t of texts) {
      expect(t).not.toMatch(/certified safe speed|speed restriction order|dispatch command/i);
      expect(t.toLowerCase()).not.toContain("measured rail temperature");
    }
    expect(LIVE_RAIL_NOTE).toContain("Never satellite LST");
    expect(LIVE_RAIL_NOTE).toContain("EU Regulation 402/2013");
    expect(LIVE_RAIL_NOTE).toContain("46 °C");
  });
});
