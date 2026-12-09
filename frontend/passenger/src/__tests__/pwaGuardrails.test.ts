import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CORRIDOR_SEGMENTS_BY_ID,
  DEMO_REPLAY_STEPS,
  IC531_NATIONAL_FALLBACK,
  IR1581_OFFICIAL_FALLBACK,
  IR1661_OFFICIAL_FALLBACK,
  IR1691_NATIONAL_FALLBACK,
  IRN473_OFFICIAL_FALLBACK,
  IRN473_SCHEDULE_FIXTURE,
  M300_SEGMENTS_CORRIDOR,
  M500_SEGMENTS_CORRIDOR,
  M800_SEGMENTS_CORRIDOR,
  OFFLINE_INFOFER_SNAPSHOTS,
  PUBLIC_LIVE_RADAR_FIXTURE,
  PUBLIC_TRAINS_FIXTURE,
  PUBLIC_TRAINS_SEARCH_FIXTURE,
  SEGMENTS_DEMO_FIXTURE,
  TELEMETRY_DEMO_FIXTURE,
  buildOfflineLiveRadarResponse,
  buildScheduleFirstTelemetry,
  getOfflineScheduleForTrain,
  isDeepCorridor,
  normalizeRomanianSearchText,
  searchOfflineTrainCatalog,
} from "../data/fixtures";
import {
  boxesOverlap,
  selectNonOverlappingLabelPlacements,
  type LabelCandidate,
  type ScreenBox,
} from "../services/mapLabelLayout";
import {
  DEFAULT_PUBLIC_API_BASE,
  DemoReplayUnsupportedError,
  assertZone2PublicApiUrl,
  fetchPublicLiveRadar,
  getCorridorSegments,
  postDemoReplay,
} from "../services/publicApi";
import {
  CONFIDENCE_META,
  PROVENANCE_META,
  SOURCE_TYPE_META,
  STALENESS_EXPIRY_SEC,
  TRAIN_CATEGORY_META,
  buildPassengerHeadline,
  findRadarPinForTrain,
  getCorridorRouteSummary,
  getRadarProvenanceMeta,
  getTrainCategoryCode,
  isBraziBufteaHotspot,
  isDemoReplaySupported,
  isValidPublicRadarTrain,
  projectLatLonToSegment,
  resolveEffectiveTelemetry,
  resolveTrainMarkerCoords,
  sanitizeRadarTrains,
  selectMyTrainRadarPosition,
} from "../services/telemetryLogic";
import type { PublicLiveRadarTrain } from "../types/contracts";

function collectRuntimeSourceFiles(): string[] {
  const srcRoot = path.resolve(__dirname, "..");
  const filesToScan: string[] = [];

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "__tests__") walk(full);
      } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
        filesToScan.push(full);
      }
    }
  };

  walk(srcRoot);
  return filesToScan;
}

describe("ORTE Passenger PWA Guardrails (Station P6)", () => {
  it("enforces strict Zone 2 isolation — rejects any :8001 or internal_api URL", () => {
    expect(DEFAULT_PUBLIC_API_BASE).toBe("http://127.0.0.1:8002");
    expect(assertZone2PublicApiUrl("http://127.0.0.1:8002/")).toBe("http://127.0.0.1:8002");
    expect(() => assertZone2PublicApiUrl("http://127.0.0.1:8001")).toThrow(/Zone 2 Isolation/);
    expect(() =>
      assertZone2PublicApiUrl("http://127.0.0.1:8002/api/internal/rail-segments")
    ).toThrow(/Zone 2 Isolation/);
  });

  it("contains ZERO static references to :8001, internal_api, or Zone 1 in runtime source files", () => {
    const filesToScan = collectRuntimeSourceFiles();
    expect(filesToScan.length).toBeGreaterThan(8);

    for (const filePath of filesToScan) {
      const base = path.basename(filePath);
      const text = fs.readFileSync(filePath, "utf-8");
      expect(text, `Unexpected :8001 reference in ${base}`).not.toContain(":8001");
      expect(text, `Unexpected internal_api reference in ${base}`).not.toContain("internal_api");
      expect(text, `Unexpected Zone 1 reference in ${base}`).not.toContain("Zone 1");
    }
  });

  it("enforces GDPR RAM-only privacy — zero localStorage, sessionStorage, indexedDB, or console.log in runtime source", () => {
    const filesToScan = collectRuntimeSourceFiles();
    for (const filePath of filesToScan) {
      const base = path.basename(filePath);
      const text = fs.readFileSync(filePath, "utf-8");
      expect(text, `Unexpected localStorage in ${base}`).not.toContain("localStorage");
      expect(text, `Unexpected sessionStorage in ${base}`).not.toContain("sessionStorage");
      expect(text, `Unexpected indexedDB in ${base}`).not.toContain("indexedDB");
      expect(text, `Unexpected console.log in ${base}`).not.toContain("console.log");
    }
  });

  it("provides schedule-first IRN 473 utility at 0 GPS users matching frozen fixtures", () => {
    expect(IRN473_SCHEDULE_FIXTURE.trip_key.train_number).toBe("IRN 473");
    expect(IRN473_SCHEDULE_FIXTURE.source_license).toBe("OGL-ROU-1.0");
    expect(IRN473_SCHEDULE_FIXTURE.provenance).toBe("OBSERVED");
    expect(IRN473_SCHEDULE_FIXTURE.stops.length).toBeGreaterThanOrEqual(6);

    const scheduleFirst = buildScheduleFirstTelemetry(IRN473_SCHEDULE_FIXTURE);
    expect(scheduleFirst.source_type).toBe("SCHEDULE");
    expect(scheduleFirst.confidence_class).toBe("NONE");
    expect(scheduleFirst.provenance).toBe("OBSERVED");
  });

  it("reverts GPS_AGGREGATED / DEMO_REPLAY cleanly to Infofer/Schedule after 120 s staleness expiry", () => {
    // At 120 s -> still fresh
    const fresh = resolveEffectiveTelemetry(
      { ...TELEMETRY_DEMO_FIXTURE, observation_age_sec: 100 },
      20,
      IRN473_SCHEDULE_FIXTURE,
      OFFLINE_INFOFER_SNAPSHOTS.INFOFER_IRIS_APPROX
    );
    expect(fresh.isStaleExpired).toBe(false);
    expect(fresh.effective.source_type).toBe("DEMO_REPLAY");
    expect(fresh.effectiveAgeSec).toBe(STALENESS_EXPIRY_SEC);

    // At 121 s -> expired and reverted cleanly to OBSERVED Infofer snapshot with NONE confidence
    const expiredToInfofer = resolveEffectiveTelemetry(
      { ...TELEMETRY_DEMO_FIXTURE, observation_age_sec: 100 },
      21,
      IRN473_SCHEDULE_FIXTURE,
      OFFLINE_INFOFER_SNAPSHOTS.INFOFER_IRIS_APPROX
    );
    expect(expiredToInfofer.isStaleExpired).toBe(true);
    expect(expiredToInfofer.revertedFromSource).toBe("DEMO_REPLAY");
    expect(expiredToInfofer.effective.source_type).toBe("INFOFER_IRIS_APPROX");
    expect(expiredToInfofer.effective.confidence_class).toBe("NONE");
    expect(expiredToInfofer.effective.provenance).toBe("OBSERVED");

    // Without Infofer snapshot -> reverts cleanly to SCHEDULE
    const expiredToSchedule = resolveEffectiveTelemetry(
      {
        ...TELEMETRY_DEMO_FIXTURE,
        source_type: "GPS_AGGREGATED",
        provenance: "OBSERVED",
        observation_age_sec: 110,
      },
      15,
      IRN473_SCHEDULE_FIXTURE,
      null
    );
    expect(expiredToSchedule.isStaleExpired).toBe(true);
    expect(expiredToSchedule.effective.source_type).toBe("SCHEDULE");
    expect(expiredToSchedule.effective.confidence_class).toBe("NONE");
  });

  it("projects browser coordinates onto nearest corridor segment in RAM without retaining raw lat/lon", () => {
    const projected = projectLatLonToSegment(44.8425, 26.0165, SEGMENTS_DEMO_FIXTURE);
    expect(projected.segment_id).toBe("M300_SEG_001");
    expect(projected.progress_m).toBeGreaterThanOrEqual(0);
    expect(projected.progress_m).toBeLessThanOrEqual(1000);
    expect("raw_lat" in projected).toBe(false);
    expect("raw_lon" in projected).toBe(false);
  });

  it("aligns with all 589 real committed segments across M300 (166), M800 (223), and M500 (200)", () => {
    expect(M300_SEGMENTS_CORRIDOR).toHaveLength(166);
    expect(M800_SEGMENTS_CORRIDOR).toHaveLength(223);
    expect(M500_SEGMENTS_CORRIDOR).toHaveLength(200);
    expect(
      M300_SEGMENTS_CORRIDOR.length +
        M800_SEGMENTS_CORRIDOR.length +
        M500_SEGMENTS_CORRIDOR.length
    ).toBe(589);
    expect(Object.keys(CORRIDOR_SEGMENTS_BY_ID)).toEqual(["M300", "M800", "M500"]);

    const byId = new Map(M300_SEGMENTS_CORRIDOR.map((s) => [s.segment_id, s]));
    expect(byId.get("M300_SEG_001")?.from_station).toBe("Brașov");
    expect(byId.get("M300_SEG_116")?.from_station).toBe("Brazi");
    expect(byId.get("M300_SEG_151")?.from_station).toBe("Buftea");
    expect(byId.get("M300_SEG_166")?.to_station).toBe("București Nord");

    // Projecting Brazi & Buftea matches M300_SEG_116 and M300_SEG_151
    const brazi = projectLatLonToSegment(44.8586, 26.02802, M300_SEGMENTS_CORRIDOR);
    expect(brazi.segment_id).toBe("M300_SEG_116");
    expect(isBraziBufteaHotspot("M300_SEG_116")).toBe(true);
    expect(isBraziBufteaHotspot("M300_SEG_151")).toBe(true);
    expect(isBraziBufteaHotspot("M800_SEG_116")).toBe(false);

    // Projecting Constanța on M800 and Focșani on M500 matches real corridor endpoints
    const m800Last = M800_SEGMENTS_CORRIDOR[M800_SEGMENTS_CORRIDOR.length - 1];
    const projM800 = projectLatLonToSegment(
      m800Last.center_lat,
      m800Last.center_lon,
      getCorridorSegments("M800")
    );
    expect(projM800.segment_id).toBe("M800_SEG_223");
    expect(projM800.progress_m).toBeLessThanOrEqual(
      m800Last.geom_dist_end_m - m800Last.geom_dist_start_m
    );

    const m500Last = M500_SEGMENTS_CORRIDOR[M500_SEGMENTS_CORRIDOR.length - 1];
    const projM500 = projectLatLonToSegment(
      m500Last.center_lat,
      m500Last.center_lon,
      getCorridorSegments("M500")
    );
    expect(projM500.segment_id).toBe("M500_SEG_200");
    expect(projM500.progress_m).toBeLessThanOrEqual(
      m500Last.geom_dist_end_m - m500Last.geom_dist_start_m
    );
  });

  it("serves full 3-train official CFR 2025-2026 catalog (IRN 473, IR 1581, IR 1661) offline & schedule-first (D-63)", () => {
    expect(PUBLIC_TRAINS_FIXTURE.map((t) => [t.train_number, t.corridor_id, t.service_date])).toEqual([
      ["IRN 473", "M300", "2026-12-11"],
      ["IR 1581", "M800", "2026-12-12"],
      ["IR 1661", "M500", "2026-12-12"],
    ]);

    expect(getOfflineScheduleForTrain("IRN 473").corridor_id).toBe("M300");
    expect(getOfflineScheduleForTrain("IR 1581").corridor_id).toBe("M800");
    expect(getOfflineScheduleForTrain("IR 1661").corridor_id).toBe("M500");

    // Linked corridor stop counts match D-60 / D-63
    expect(
      IR1581_OFFICIAL_FALLBACK.stops.filter((s) => s.segment_id?.startsWith("M800_SEG_"))
    ).toHaveLength(21);
    expect(
      IR1661_OFFICIAL_FALLBACK.stops.filter((s) => s.segment_id?.startsWith("M500_SEG_"))
    ).toHaveLength(21);

    // Schedule-first telemetry anchors cleanly on each train's own corridor
    expect(buildScheduleFirstTelemetry(IRN473_OFFICIAL_FALLBACK).segment_id).toBe("M300_SEG_001");
    expect(buildScheduleFirstTelemetry(IR1581_OFFICIAL_FALLBACK).segment_id).toBe("M800_SEG_001");
    expect(buildScheduleFirstTelemetry(IR1661_OFFICIAL_FALLBACK).segment_id).toBe("M500_SEG_001");

    // Plain-English headlines work at 0 GPS for all 3 trains
    const m800Copy = buildPassengerHeadline(
      resolveEffectiveTelemetry(
        buildScheduleFirstTelemetry(IR1581_OFFICIAL_FALLBACK),
        0,
        IR1581_OFFICIAL_FALLBACK,
        null
      ),
      IR1581_OFFICIAL_FALLBACK,
      M800_SEGMENTS_CORRIDOR,
      null
    );
    expect(m800Copy.headline).toContain("08:17");
    expect(m800Copy.subline).toContain("10:33");

    const m500Copy = buildPassengerHeadline(
      resolveEffectiveTelemetry(
        buildScheduleFirstTelemetry(IR1661_OFFICIAL_FALLBACK),
        0,
        IR1661_OFFICIAL_FALLBACK,
        null
      ),
      IR1661_OFFICIAL_FALLBACK,
      M500_SEGMENTS_CORRIDOR,
      null
    );
    expect(m500Copy.headline).toContain("11:50");
    expect(m500Copy.subline).toContain("18:08");
  });

  it("scopes 5-step Brazi–Buftea Demo Replay strictly to IRN 473 (D-63) and prevents unhandled 422 on IR 1581 / IR 1661", async () => {
    expect(isDemoReplaySupported("IRN 473")).toBe(true);
    expect(isDemoReplaySupported("IR 1581")).toBe(false);
    expect(isDemoReplaySupported("IR 1661")).toBe(false);

    await expect(postDemoReplay({ train_number: "IR 1581", step_index: 0 })).rejects.toThrow(
      DemoReplayUnsupportedError
    );
    await expect(postDemoReplay({ train_number: "IR 1661", step_index: 0 })).rejects.toThrow(
      DemoReplayUnsupportedError
    );

    // Demo replay steps mirror P5 :8002 DEMO_REPLAY_STEPS 1:1
    expect(DEMO_REPLAY_STEPS.map((s) => s.segment_id)).toEqual([
      "M300_SEG_116",
      "M300_SEG_123",
      "M300_SEG_128",
      "M300_SEG_138",
      "M300_SEG_151",
    ]);
    expect(DEMO_REPLAY_STEPS[1].progress_m).toBe(420);
    for (const step of DEMO_REPLAY_STEPS) {
      expect(step.source_type).toBe("DEMO_REPLAY");
      expect(step.provenance).toBe("HYPOTHETICAL");
      const coords = resolveTrainMarkerCoords(step, M300_SEGMENTS_CORRIDOR, "M300");
      expect(coords.matchedSegment?.segment_id).toBe(step.segment_id);
    }

    // 114 s -> 120 s countdown stays fresh at +6 s and reverts cleanly at +7 s
    const countdown120 = resolveEffectiveTelemetry(
      { ...DEMO_REPLAY_STEPS[0], observation_age_sec: 114 },
      6,
      IRN473_OFFICIAL_FALLBACK,
      null
    );
    expect(countdown120.isStaleExpired).toBe(false);
    expect(countdown120.remainingFreshSec).toBe(0);

    const countdown121 = resolveEffectiveTelemetry(
      { ...DEMO_REPLAY_STEPS[0], observation_age_sec: 114 },
      7,
      IRN473_OFFICIAL_FALLBACK,
      null
    );
    expect(countdown121.isStaleExpired).toBe(true);
    expect(countdown121.effective.source_type).toBe("SCHEDULE");
    expect(countdown121.effective.provenance).toBe("OBSERVED");
    expect(countdown121.effective.segment_id).toBe("M300_SEG_001");
  });

  it("enforces Gate 4 provenance & confidence color coding (teal OBSERVED, emerald GPS, violet HYPOTHETICAL, non-emerald LOW_SINGLE)", () => {
    expect(SOURCE_TYPE_META.SCHEDULE.tone).toBe("teal");
    expect(SOURCE_TYPE_META.INFOFER_IRIS_APPROX.tone).toBe("teal");
    expect(SOURCE_TYPE_META.INFOFER_OPERATOR_GPS.tone).toBe("teal");
    expect(PROVENANCE_META.OBSERVED.tone).toBe("teal");

    expect(SOURCE_TYPE_META.GPS_AGGREGATED.tone).toBe("emerald");
    expect(CONFIDENCE_META.HIGH_CONCORDANT.tone).toBe("emerald");

    expect(SOURCE_TYPE_META.DEMO_REPLAY.tone).toBe("violet");
    expect(PROVENANCE_META.HYPOTHETICAL.tone).toBe("violet");

    expect(CONFIDENCE_META.LOW_SINGLE.tone).not.toBe("emerald");
    expect(CONFIDENCE_META.DISCORDANT.tone).not.toBe("emerald");
  });

  it("supports D-81 diacritic-insensitive universal train search & rank filters offline", () => {
    expect(PUBLIC_TRAINS_SEARCH_FIXTURE.total_catalog_trains).toBe(1230);
    expect(normalizeRomanianSearchText("Timișoara Nord")).toBe("timisoara nord");
    expect(normalizeRomanianSearchText("Brașov")).toBe("brasov");
    expect(normalizeRomanianSearchText("Constanța")).toBe("constanta");
    expect(normalizeRomanianSearchText("Iași")).toBe("iasi");

    // Diacritic-insensitive city & train number matching
    const clujRes = searchOfflineTrainCatalog("cluj", "ALL", 25);
    expect(clujRes.total_catalog_trains).toBe(1230);
    expect(clujRes.items.map((t) => t.train_number)).toContain("IC 531");

    const timisoaraRes = searchOfflineTrainCatalog("timisoara", "ALL", 25);
    expect(timisoaraRes.items.map((t) => t.train_number)).toEqual(["IR 1691"]);

    const brasovRes = searchOfflineTrainCatalog("brasov", "ALL", 25);
    expect(brasovRes.items.map((t) => t.train_number)).toContain("IRN 473");

    const numericRes = searchOfflineTrainCatalog("531", "ALL", 25);
    expect(numericRes.items.map((t) => t.train_number)).toEqual(["IC 531"]);

    // Rank filter pills (IC / IRN / IR)
    expect(searchOfflineTrainCatalog("", "IC", 25).items.every((t) => t.train_category === "IC")).toBe(
      true
    );
    expect(
      searchOfflineTrainCatalog("", "IRN", 25).items.every((t) => t.train_category === "IRN")
    ).toBe(true);
    expect(searchOfflineTrainCatalog("", "IR", 25).items.every((t) => t.train_category === "IR")).toBe(
      true
    );

    // Rank color palette consistency
    expect(TRAIN_CATEGORY_META[getTrainCategoryCode("IC 531")].tone).toBe("navy");
    expect(TRAIN_CATEGORY_META[getTrainCategoryCode("IRN 473")].tone).toBe("indigo");
    expect(TRAIN_CATEGORY_META[getTrainCategoryCode("IR 1691")].tone).toBe("teal");
    expect(TRAIN_CATEGORY_META[getTrainCategoryCode("R 3001")].tone).toBe("slate");
  });

  it("renders non-corridor All-Romania trains (IC 531, IR 1691) cleanly with WGS84 routes and zero 422s", async () => {
    expect(isDeepCorridor("M300")).toBe(true);
    expect(isDeepCorridor("M800")).toBe(true);
    expect(isDeepCorridor("M500")).toBe(true);
    expect(isDeepCorridor("NATIONAL")).toBe(false);
    expect(isDeepCorridor(null)).toBe(false);
    expect(getCorridorSegments("NATIONAL")).toEqual([]);

    for (const sched of [IC531_NATIONAL_FALLBACK, IR1691_NATIONAL_FALLBACK]) {
      expect(sched.stops.length).toBeGreaterThanOrEqual(8);
      for (const stop of sched.stops) {
        expect(typeof stop.lat).toBe("number");
        expect(typeof stop.lon).toBe("number");
      }

      const telemetry = buildScheduleFirstTelemetry(sched);
      expect(telemetry.source_type).toBe("SCHEDULE");
      expect(telemetry.confidence_class).toBe("NONE");
      expect(telemetry.provenance).toBe("OBSERVED");

      const marker = resolveTrainMarkerCoords(telemetry, [], sched.corridor_id, sched);
      expect(marker.lat).toBeCloseTo(sched.stops[0].lat ?? 0, 3);
      expect(marker.lon).toBeCloseTo(sched.stops[0].lon ?? 0, 3);

      const summary = getCorridorRouteSummary(sched);
      expect(summary.originNote).toContain("All Romania");

      const copy = buildPassengerHeadline(
        resolveEffectiveTelemetry(telemetry, 0, sched, null),
        sched,
        [],
        null
      );
      expect(copy.subline).toContain("All Romania");

      await expect(
        postDemoReplay({ train_number: sched.trip_key.train_number, step_index: 0 })
      ).rejects.toThrow(DemoReplayUnsupportedError);
    }
  });

  it("prevents station & train map label collisions on mobile viewport (Brașov/Predeal/IRN 473 & Buftea/București N.)", () => {
    // Simulated screen projections at 360x295 mobile map height for M300 Brașov -> București Nord
    // Train pin sits anchored "bottom" with offset [0, -10] above Brașov (x=158, y=76)
    const trainPinObstacle: ScreenBox = {
      left: 112,
      right: 204,
      top: 34,
      bottom: 66,
    };
    const zoomControlsObstacle: ScreenBox = {
      left: 312,
      right: 360,
      top: 207,
      bottom: 295,
    };

    const candidates: LabelCandidate[] = [
      { id: "brasov", text: "Brașov", x: 158, y: 76, priority: 100 },
      { id: "predeal", text: "Predeal", x: 152, y: 98, priority: 70 },
      { id: "brazi", text: "Brazi", x: 204, y: 196, priority: 85 },
      { id: "buftea", text: "Buftea", x: 195, y: 236, priority: 80 },
      { id: "bucuresti", text: "București N.", x: 210, y: 256, priority: 95 },
    ];

    const placed = selectNonOverlappingLabelPlacements(
      candidates,
      [trainPinObstacle, zoomControlsObstacle],
      { width: 360, height: 295, topSafePx: 60, bottomSafePx: 8, leftSafePx: 6, rightSafePx: 6 }
    );

    // High-priority origin & terminus must both be placed cleanly
    expect(placed.has("brasov")).toBe(true);
    expect(placed.has("bucuresti")).toBe(true);
    expect(placed.size).toBeGreaterThanOrEqual(4);

    // Verify ZERO pairwise overlaps among all placed labels and obstacles
    const boxes = Array.from(placed.values()).map((p) => p.box);
    for (let i = 0; i < boxes.length; i += 1) {
      expect(boxesOverlap(boxes[i], trainPinObstacle)).toBe(false);
      expect(boxesOverlap(boxes[i], zoomControlsObstacle)).toBe(false);
      for (let j = i + 1; j < boxes.length; j += 1) {
        expect(boxesOverlap(boxes[i], boxes[j])).toBe(false);
      }
    }
  });

  it("enables OpenStreetMap basemap by default with graceful offline canvas fallback (D-82)", () => {
    const mapSource = fs.readFileSync(
      path.resolve(__dirname, "..", "components", "CorridorMap.tsx"),
      "utf-8"
    );
    expect(mapSource).toContain("export const DEFAULT_USE_ONLINE_BASEMAP = true;");
    expect(mapSource).toContain("https://tile.openstreetmap.org/{z}/{x}/{y}.png");
    expect(mapSource).toContain('map.on("error", handleMapError)');
    expect(mapSource).toContain('window.addEventListener("offline", onOffline)');
  });

  it("validates D-86 Live Radar fixture & enforces strict 3-way provenance styling", () => {
    expect(PUBLIC_LIVE_RADAR_FIXTURE.total_catalog_trains).toBe(1230);
    expect(PUBLIC_LIVE_RADAR_FIXTURE.at_local).toBe("10:15");
    expect(PUBLIC_LIVE_RADAR_FIXTURE.trains.length).toBe(5);
    expect(sanitizeRadarTrains(PUBLIC_LIVE_RADAR_FIXTURE.trains)).toHaveLength(5);

    const ir1581 = findRadarPinForTrain(PUBLIC_LIVE_RADAR_FIXTURE.trains, "IR 1581");
    expect(ir1581).not.toBeNull();
    expect(ir1581?.position_source).toBe("TIMETABLE_INTERPOLATED");
    expect(ir1581?.provenance).toBe("MODELED");
    const modeledMeta = getRadarProvenanceMeta(ir1581!);
    expect(modeledMeta.color).toBe("#1D4ED8");
    expect(modeledMeta.provenance).toBe("MODELED");
    expect(modeledMeta.pulse).toBe(false);

    const irn473 = findRadarPinForTrain(PUBLIC_LIVE_RADAR_FIXTURE.trains, "IRN 473");
    expect(irn473).not.toBeNull();
    expect(irn473?.position_source).toBe("GPS_AGGREGATED");
    expect(irn473?.provenance).toBe("OBSERVED");
    const observedMeta = getRadarProvenanceMeta(irn473!);
    expect(observedMeta.color).toBe("#059669");
    expect(observedMeta.provenance).toBe("OBSERVED");
    expect(observedMeta.pulse).toBe(true);

    const syntheticDemoPin: PublicLiveRadarTrain = {
      ...irn473!,
      position_source: "DEMO_REPLAY",
      provenance: "HYPOTHETICAL",
      confidence_class: "DEMO_REPLAY",
      observation_age_sec: 15,
      ttl_remaining_sec: 105,
    };
    expect(isValidPublicRadarTrain(syntheticDemoPin)).toBe(true);
    const demoMeta = getRadarProvenanceMeta(syntheticDemoPin);
    expect(demoMeta.color).toBe("#6D28D9");
    expect(demoMeta.provenance).toBe("HYPOTHETICAL");
    expect(demoMeta.pulse).toBe(true);
  });

  it("blocks LOW_SINGLE, DISCORDANT, and >120s TTL pins from ever rendering on Public Live Radar (Guardrail 6)", () => {
    const baseGps = findRadarPinForTrain(PUBLIC_LIVE_RADAR_FIXTURE.trains, "IRN 473")!;
    const lowSinglePin = {
      ...baseGps,
      confidence_class: "LOW_SINGLE",
    } as unknown as PublicLiveRadarTrain;
    const discordantPin = {
      ...baseGps,
      confidence_class: "DISCORDANT",
    } as unknown as PublicLiveRadarTrain;
    const expiredPin: PublicLiveRadarTrain = {
      ...baseGps,
      observation_age_sec: 125,
      ttl_remaining_sec: 0,
    };
    const mislabeledTimetable: PublicLiveRadarTrain = {
      ...findRadarPinForTrain(PUBLIC_LIVE_RADAR_FIXTURE.trains, "IR 1581")!,
      provenance: "OBSERVED",
    };

    expect(isValidPublicRadarTrain(lowSinglePin)).toBe(false);
    expect(isValidPublicRadarTrain(discordantPin)).toBe(false);
    expect(isValidPublicRadarTrain(expiredPin)).toBe(false);
    expect(isValidPublicRadarTrain(mislabeledTimetable)).toBe(false);

    const cleaned = sanitizeRadarTrains([
      baseGps,
      lowSinglePin,
      discordantPin,
      expiredPin,
      mislabeledTimetable,
    ]);
    expect(cleaned).toHaveLength(1);
    expect(cleaned[0].train_number).toBe("IRN 473");
  });

  it("prioritizes GPS/Demo/Infofer over radar gliding in My Train mode and falls back cleanly offline (D-86)", async () => {
    const ir1581Pin = findRadarPinForTrain(PUBLIC_LIVE_RADAR_FIXTURE.trains, "IR 1581")!;
    const irn473GpsPin = findRadarPinForTrain(PUBLIC_LIVE_RADAR_FIXTURE.trains, "IRN 473")!;

    // SCHEDULE mode glides continuously on TIMETABLE_INTERPOLATED both live and offline
    const scheduleResolved = resolveEffectiveTelemetry(
      buildScheduleFirstTelemetry(IR1581_OFFICIAL_FALLBACK),
      0,
      IR1581_OFFICIAL_FALLBACK,
      null
    );
    expect(selectMyTrainRadarPosition(scheduleResolved, ir1581Pin, "LIVE_PUBLIC_API")).toEqual(
      ir1581Pin
    );
    expect(
      selectMyTrainRadarPosition(scheduleResolved, ir1581Pin, "OFFLINE_FIXTURE_FALLBACK")
    ).toEqual(ir1581Pin);

    // Offline fallback NEVER misrepresents a fixture GPS pin as live GPS in My Train mode
    const irn473ScheduleResolved = resolveEffectiveTelemetry(
      buildScheduleFirstTelemetry(IRN473_OFFICIAL_FALLBACK),
      0,
      IRN473_OFFICIAL_FALLBACK,
      null
    );
    expect(
      selectMyTrainRadarPosition(irn473ScheduleResolved, irn473GpsPin, "OFFLINE_FIXTURE_FALLBACK")
    ).toBeNull();

    // Active DEMO_REPLAY or local LOW_SINGLE GPS always takes priority over radar
    const demoResolved = resolveEffectiveTelemetry(
      DEMO_REPLAY_STEPS[0],
      0,
      IRN473_OFFICIAL_FALLBACK,
      null
    );
    expect(selectMyTrainRadarPosition(demoResolved, irn473GpsPin, "LIVE_PUBLIC_API")).toBeNull();

    const lowSingleResolved = resolveEffectiveTelemetry(
      {
        ...buildScheduleFirstTelemetry(IRN473_OFFICIAL_FALLBACK),
        source_type: "GPS_AGGREGATED",
        confidence_class: "LOW_SINGLE",
        provenance: "OBSERVED",
      },
      0,
      IRN473_OFFICIAL_FALLBACK,
      null
    );
    expect(
      selectMyTrainRadarPosition(lowSingleResolved, irn473GpsPin, "LIVE_PUBLIC_API")
    ).toBeNull();

    // Offline helper & live fetch gracefully fall back to the 10:15 snapshot when API is offline
    const offlineResp = buildOfflineLiveRadarResponse("EXPRESS", "IC 531");
    expect(offlineResp.active_train_count).toBe(5);
    expect(offlineResp.trains.some((t) => t.train_number === "IC 531")).toBe(true);

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response("Not Found", { status: 404 })) as typeof fetch;
    try {
      const fallbackResult = await fetchPublicLiveRadar({
        category: "EXPRESS",
        atLocal: "10:15",
        serviceDate: "2026-12-12",
      });
      expect(fallbackResult.mode).toBe("OFFLINE_FIXTURE_FALLBACK");
      expect(fallbackResult.data.at_local).toBe("10:15");
      expect(fallbackResult.data.trains).toHaveLength(5);
    } finally {
      globalThis.fetch = origFetch;
    }

    // D-76c + D-86 marker integrity: subpixelPositioning enabled & zero position: relative on marker root
    const mapSource = fs.readFileSync(
      path.resolve(__dirname, "..", "components", "CorridorMap.tsx"),
      "utf-8"
    );
    expect(mapSource).toContain("subpixelPositioning: true");
    expect(mapSource).toContain("ROMANIA_RADAR_BOUNDS");
  });
});
