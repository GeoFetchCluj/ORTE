/**
 * D-76 Step 3A — live national + corridor train layer:
 * - Guardrail 2 provenance badge mapping (MODELED timetable / OBSERVED live GPS / HYPOTHETICAL replay)
 * - Guardrail 6 120 s RAM TTL clock + formatting (expired bridged pins are dropped, never extrapolated)
 * - Offline fallback to the frozen contracts/fixtures/national_trains_demo.json (airplane-mode Demo Day)
 * - Time-of-day query (`Now` vs `10:15 Peak`) and zero forbidden operational / thermal wording
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchNationalTrains } from "../api/client";
import { FIXTURE_NATIONAL_TRAINS } from "../data/fixtures";
import {
  BRIDGE_TTL_SEC,
  DEFAULT_SHOW_TRAINS,
  PEAK_TIME,
  TRAIN_POLL_MS,
  TRAIN_SOURCE_NOTE,
  TRAIN_STYLE,
  armTtlClock,
  bucharestClock,
  fleetSummary,
  formatTtl,
  isBridged,
  nationalTrainsPath,
  previewServiceDate,
  provenanceViolation,
  sanitizeTrains,
  trainKey,
  trainQuery,
  trainStyle,
  trainTooltipHtml,
  ttlLeft,
  ttlPct,
  visibleTrains,
} from "../lib/trains";
import type { NationalTrainPosition } from "../types/contracts";

const TRAINS = FIXTURE_NATIONAL_TRAINS.trains;
const byNumber = (n: string) => TRAINS.find((t) => t.train_number === n)!;
const IRN473 = byNumber("IRN 473");
const IR1581 = byNumber("IR 1581");
const pin = (over: Partial<NationalTrainPosition>): NationalTrainPosition => ({ ...IR1581, ...over });
const gps = (over: Partial<NationalTrainPosition> = {}): NationalTrainPosition =>
  pin({
    train_number: "IR 1661",
    position_source: "GPS_AGGREGATED",
    provenance: "OBSERVED",
    confidence_class: "HIGH_CONCORDANT",
    observation_age_sec: 20,
    ttl_remaining_sec: 100,
    ...over,
  });

describe("D-76 fixture & contract mirror", () => {
  it("bundled fixture is the 10:15 Demo Day snapshot with IRN 473 bridged on Brazi–Buftea", () => {
    expect(FIXTURE_NATIONAL_TRAINS.at_local).toBe("10:15");
    expect(TRAINS).toHaveLength(5);
    expect(IRN473.position_source).toBe("DEMO_REPLAY");
    expect(IRN473.prev_station).toBe("Brazi");
    expect(IRN473.next_station).toBe("Buftea");
    expect(IRN473.service_date).toBe("2026-12-11");
    expect(sanitizeTrains(TRAINS)).toHaveLength(5);
  });

  it("anchors IRN 473 / IR 1581 / IR 1661 are flagged and carry a deep corridor segment", () => {
    const anchors = TRAINS.filter((t) => t.is_anchor_train).map((t) => t.train_number).sort();
    expect(anchors).toEqual(["IR 1581", "IR 1661", "IRN 473"]);
    for (const t of TRAINS.filter((x) => x.is_anchor_train)) expect(t.segment_id).toMatch(/^M(300|800|500)_SEG_/);
  });
});

describe("Guardrail 2 — provenance badge mapping", () => {
  it("each position source maps to exactly one evidence kind and colour", () => {
    expect(TRAIN_STYLE.TIMETABLE_INTERPOLATED).toMatchObject({ provenance: "MODELED", label: "MODELED · Timetable", color: "#2563EB", pulse: false });
    expect(TRAIN_STYLE.GPS_AGGREGATED).toMatchObject({ provenance: "OBSERVED", label: "OBSERVED · Live GPS", color: "#15803D", pulse: true });
    expect(TRAIN_STYLE.DEMO_REPLAY).toMatchObject({ provenance: "HYPOTHETICAL", label: "HYPOTHETICAL · Demo Replay", color: "#6D28D9", pulse: true });
    expect(new Set(Object.values(TRAIN_STYLE).map((s) => s.color)).size).toBe(3);
  });

  it("every fixture train's badge equals its contract provenance", () => {
    for (const t of TRAINS) expect(trainStyle(t).provenance).toBe(t.provenance);
  });

  it("pins violating the frozen invariants are dropped, never relabelled", () => {
    expect(provenanceViolation(pin({ provenance: "OBSERVED" }))).toMatch(/MODELED/);
    expect(provenanceViolation(pin({ ttl_remaining_sec: 60 }))).toMatch(/TTL/);
    expect(provenanceViolation(gps({ confidence_class: "SCHEDULE_ONLY" }))).toMatch(/HIGH_CONCORDANT/);
    expect(provenanceViolation(gps({ provenance: "HYPOTHETICAL" }))).toMatch(/OBSERVED/);
    expect(provenanceViolation(gps({ ttl_remaining_sec: null }))).toMatch(/TTL/);
    expect(provenanceViolation(gps({ ttl_remaining_sec: 121 }))).toMatch(/TTL/);
    expect(provenanceViolation({ ...IRN473, provenance: "MODELED" })).toMatch(/HYPOTHETICAL/);
    expect(provenanceViolation(gps())).toBeNull();
    const kept = sanitizeTrains([gps(), gps({ train_number: "IR 9", provenance: "MODELED" })]);
    expect(kept.map((t) => t.train_number)).toEqual(["IR 1661"]);
  });

  it("tooltip carries the provenance line, the circulation date and escapes text", () => {
    const tt = trainTooltipHtml(IR1581, null);
    expect(tt).toContain("MODELED · Timetable");
    expect(tt).toContain("Circulation date");
    expect(tt).toContain("2026-12-12");
    expect(tt).toContain("Lehliu → Fetești");
    expect(tt).not.toContain("RAM TTL");
    const replay = trainTooltipHtml(IRN473, 108);
    expect(replay).toContain("HYPOTHETICAL · Demo Replay");
    expect(replay).toContain("108 s / 120 s");
    expect(trainTooltipHtml(gps(), 90)).toContain("OBSERVED · Live GPS");
    expect(trainTooltipHtml(pin({ origin: "<img src=x>" }), null)).not.toContain("<img");
  });
});

describe("Guardrail 6 — 120 s TTL clock", () => {
  it("formats the countdown against the 120 s GDPR lifetime", () => {
    expect(BRIDGE_TTL_SEC).toBe(120);
    expect(formatTtl(108)).toBe("108 s / 120 s");
    expect(formatTtl(0)).toBe("0 s / 120 s");
    expect(formatTtl(130)).toBe("120 s / 120 s");
    expect(formatTtl(-4)).toBe("0 s / 120 s");
    expect(formatTtl(null)).toBe("—");
    expect(ttlPct(60)).toBe(50);
    expect(ttlPct(120)).toBe(100);
    expect(ttlPct(null)).toBe(0);
  });

  it("counts down from the server TTL and drops the pin at 0 (never extrapolated)", () => {
    const t0 = 1_000_000;
    const clock = armTtlClock(new Map(), TRAINS, true, t0);
    expect(clock.size).toBe(1);
    expect(ttlLeft(clock, IRN473, t0)).toBe(108);
    expect(ttlLeft(clock, IRN473, t0 + 50_000)).toBe(58);
    expect(ttlLeft(clock, IR1581, t0)).toBeNull();
    expect(visibleTrains(TRAINS, clock, t0 + 107_000)).toHaveLength(5);
    const after = visibleTrains(TRAINS, clock, t0 + 108_000);
    expect(after).toHaveLength(4);
    expect(after.some(isBridged)).toBe(false);
  });

  it("a live poll re-arms the TTL; re-reading the offline fixture does not", () => {
    const t0 = 1_000_000;
    const first = armTtlClock(new Map(), TRAINS, false, t0);
    const reread = armTtlClock(first, TRAINS, false, t0 + 30_000);
    expect(ttlLeft(reread, IRN473, t0 + 30_000)).toBe(78);
    const live = armTtlClock(first, TRAINS, true, t0 + 30_000);
    expect(ttlLeft(live, IRN473, t0 + 30_000)).toBe(108);
  });

  it("HUD counts bridged pins and jumps to live GPS before a Demo Replay", () => {
    const t0 = 0;
    const list = [...TRAINS, gps()];
    const clock = armTtlClock(new Map(), list, true, t0);
    const s = fleetSummary(list, clock, t0);
    expect(s.active).toBe(6);
    expect(s.bridged).toBe(2);
    expect(s.focus?.position_source).toBe("GPS_AGGREGATED");
    const onlyReplay = fleetSummary(TRAINS, armTtlClock(new Map(), TRAINS, true, t0), t0);
    expect(onlyReplay.focus?.train_number).toBe("IRN 473");
    expect(fleetSummary([IR1581], new Map(), t0)).toMatchObject({ bridged: 0, focus: null });
  });

  it("train key separates overnight circulation dates", () => {
    expect(trainKey(IRN473)).toBe("IRN 473|2026-12-11");
    expect(trainKey({ ...IRN473, service_date: "2026-12-12" })).not.toBe(trainKey(IRN473));
  });
});

describe("Time of day (Now | 10:15 Peak)", () => {
  it("Now defers to the server clock; Peak pins 10:15 on a valid circulation date", () => {
    expect(trainQuery("NOW", PEAK_TIME)).toEqual({ corridor_id: "ALL" });
    expect(trainQuery("PEAK", "10:15")).toEqual({ at_local: "10:15", service_date: "2026-12-12", corridor_id: "ALL" });
    expect(trainQuery("PEAK", "25:99").at_local).toBe(PEAK_TIME);
  });

  it("Bucharest clock is EET and previews always run on Demo Day", () => {
    expect(bucharestClock(new Date("2026-12-12T08:15:00Z"))).toEqual({ date: "2026-12-12", hhmm: "10:15" });
    // Previews always run on Demo Day: the date App 2's IRN 473 Demo Replay (trip of 11 Dec) is bridged for.
    expect(previewServiceDate()).toBe("2026-12-12");
    expect(trainQuery("PEAK", "10:15").service_date).toBe("2026-12-12");
    expect(trainQuery("PEAK", "07:30").service_date).toBe("2026-12-12");
  });

  it("builds the contract query string", () => {
    expect(nationalTrainsPath({ at_local: "10:15", service_date: "2026-12-12" })).toBe(
      "/api/internal/national-trains?at_local=10%3A15&service_date=2026-12-12&corridor_id=ALL",
    );
    expect(nationalTrainsPath({})).toBe("/api/internal/national-trains?corridor_id=ALL");
  });

  it("polls every 5 s and trains are on by default", () => {
    expect(TRAIN_POLL_MS).toBe(5000);
    expect(DEFAULT_SHOW_TRAINS).toBe(true);
  });
});

describe("fetchNationalTrains — offline fallback never breaks airplane mode", () => {
  afterEach(() => vi.unstubAllGlobals());
  const respond = (status: number, body: unknown) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));

  it("network down → bundled fixture, labelled OFFLINE_FIXTURE", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const r = await fetchNationalTrains({ at_local: "10:15" });
    expect(r.origin).toBe("OFFLINE_FIXTURE");
    expect(r.fallbackReason).toBe("internal_api unreachable");
    expect(r.data.trains).toHaveLength(5);
  });

  it("route not merged yet (404) → fixture", async () => {
    respond(404, { detail: "Not Found" });
    const r = await fetchNationalTrains();
    expect(r.origin).toBe("OFFLINE_FIXTURE");
  });

  it("401 / 5xx / malformed payload → fixture", async () => {
    respond(401, { detail: "no token" });
    expect((await fetchNationalTrains()).origin).toBe("OFFLINE_FIXTURE");
    respond(503, { detail: "fleet not built" });
    expect((await fetchNationalTrains()).origin).toBe("OFFLINE_FIXTURE");
    respond(200, { hello: "world" });
    expect((await fetchNationalTrains()).origin).toBe("OFFLINE_FIXTURE");
  });

  it("live payload is used, queried with the contract params, and bad pins are dropped", async () => {
    const bad = { ...IR1581, train_number: "IR 1", provenance: "OBSERVED" };
    respond(200, { ...FIXTURE_NATIONAL_TRAINS, trains: [...TRAINS, bad] });
    const r = await fetchNationalTrains({ at_local: "10:15", service_date: "2026-12-12", corridor_id: "ALL" });
    expect(r.origin).toBe("LIVE_API");
    expect(r.data.trains).toHaveLength(5);
    const url = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    expect(url).toContain("/api/internal/national-trains?at_local=10%3A15&service_date=2026-12-12&corridor_id=ALL");
  });
});

describe("Guardrail 3 / 1 wording — zero forbidden strings", () => {
  const FORBIDDEN = /certified safe speed|measured rail temperature|speed restriction order|dispatch command/i;

  it("tooltips, source notes and labels never issue orders or claim measured rail temperature", () => {
    const texts = [
      ...TRAINS.map((t) => trainTooltipHtml(t, t.ttl_remaining_sec)),
      ...Object.values(TRAIN_SOURCE_NOTE),
      ...Object.values(TRAIN_STYLE).flatMap((s) => [s.label, s.legend]),
      FIXTURE_NATIONAL_TRAINS.disclaimer,
    ];
    for (const t of texts) expect(t).not.toMatch(FORBIDDEN);
  });

  it("the new train sources stay clean", () => {
    const root = path.resolve(__dirname, "..");
    for (const f of ["lib/trains.ts", "components/LiveTrains.tsx", "components/ThermalMap.tsx"]) {
      expect(readFileSync(path.join(root, f), "utf8"), f).not.toMatch(FORBIDDEN);
    }
  });

  it("App wires the HUD, the pill, the card and the map layer", () => {
    const app = readFileSync(path.resolve(__dirname, "../App.tsx"), "utf8");
    for (const s of ["<FleetHud", "<TrainsPill", "<TrainCard", "trains={fleet.trains}", "onSelectTrain={selectTrain}"]) expect(app).toContain(s);
  });
});
