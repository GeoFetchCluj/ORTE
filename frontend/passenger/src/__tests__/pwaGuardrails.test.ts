import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEMO_REPLAY_STEPS,
  IRN473_OFFICIAL_FALLBACK,
  IRN473_SCHEDULE_FIXTURE,
  M300_SEGMENTS_CORRIDOR,
  OFFLINE_INFOFER_SNAPSHOTS,
  SEGMENTS_DEMO_FIXTURE,
  TELEMETRY_DEMO_FIXTURE,
  buildScheduleFirstTelemetry,
} from "../data/fixtures";
import {
  DEFAULT_PUBLIC_API_BASE,
  assertZone2PublicApiUrl,
} from "../services/publicApi";
import {
  STALENESS_EXPIRY_SEC,
  buildPassengerHeadline,
  isBraziBufteaHotspot,
  projectLatLonToSegment,
  resolveEffectiveTelemetry,
  resolveTrainMarkerCoords,
} from "../services/telemetryLogic";

describe("ORTE Passenger PWA Guardrails (Station P6)", () => {
  it("enforces strict Zone 2 isolation — rejects any :8001 or internal_api URL", () => {
    expect(DEFAULT_PUBLIC_API_BASE).toBe("http://127.0.0.1:8002");
    expect(assertZone2PublicApiUrl("http://127.0.0.1:8002/")).toBe("http://127.0.0.1:8002");
    expect(() => assertZone2PublicApiUrl("http://127.0.0.1:8001")).toThrow(/Zone 2 Isolation/);
    expect(() =>
      assertZone2PublicApiUrl("http://127.0.0.1:8002/api/internal/rail-segments")
    ).toThrow(/Zone 2 Isolation/);
  });

  it("contains ZERO static references to internal_api or port 8001 in runtime source files", () => {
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
    expect(filesToScan.length).toBeGreaterThan(5);

    for (const filePath of filesToScan) {
      // ONLY publicApi.ts contains the explicit runtime guard rejecting :8001/internal_api
      const base = path.basename(filePath);
      if (base === "publicApi.ts") continue;

      const text = fs.readFileSync(filePath, "utf-8");
      expect(text, `Unexpected :8001 reference in ${base}`).not.toContain(":8001");
      expect(text, `Unexpected internal_api reference in ${base}`).not.toContain("internal_api");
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

  it("projects browser coordinates onto nearest M300 segment in RAM without retaining raw lat/lon", () => {
    const projected = projectLatLonToSegment(44.8425, 26.0165, SEGMENTS_DEMO_FIXTURE);
    expect(projected.segment_id).toBe("M300_SEG_001");
    expect(projected.progress_m).toBeGreaterThanOrEqual(0);
    expect(projected.progress_m).toBeLessThanOrEqual(1000);
    expect("raw_lat" in projected).toBe(false);
    expect("raw_lon" in projected).toBe(false);
  });

  it("aligns with real committed 166-segment M300 corridor IDs (M300_SEG_001..M300_SEG_166)", () => {
    expect(M300_SEGMENTS_CORRIDOR).toHaveLength(166);

    const byId = new Map(M300_SEGMENTS_CORRIDOR.map((s) => [s.segment_id, s]));
    expect(byId.get("M300_SEG_001")?.from_station).toBe("Brașov");
    expect(byId.get("M300_SEG_017")?.from_station).toBe("Timișu de Sus");
    expect(byId.get("M300_SEG_027")?.from_station).toBe("Predeal");
    expect(byId.get("M300_SEG_109")?.from_station).toBe("Ploiești Vest");
    expect(byId.get("M300_SEG_116")?.from_station).toBe("Brazi");
    expect(byId.get("M300_SEG_151")?.from_station).toBe("Buftea");
    expect(byId.get("M300_SEG_166")?.to_station).toBe("București Nord");

    // Projecting Brazi & Buftea coordinates matches real M300_SEG_116 and M300_SEG_151
    const brazi = projectLatLonToSegment(44.8586, 26.02802, M300_SEGMENTS_CORRIDOR);
    expect(brazi.segment_id).toBe("M300_SEG_116");
    const braziLen =
      (byId.get("M300_SEG_116")?.geom_dist_end_m ?? 0) -
      (byId.get("M300_SEG_116")?.geom_dist_start_m ?? 0);
    expect(brazi.progress_m).toBeGreaterThanOrEqual(0);
    expect(brazi.progress_m).toBeLessThanOrEqual(braziLen);

    const buftea = projectLatLonToSegment(44.55938, 25.95845, M300_SEGMENTS_CORRIDOR);
    expect(buftea.segment_id).toBe("M300_SEG_151");
    expect(isBraziBufteaHotspot("M300_SEG_116")).toBe(true);
    expect(isBraziBufteaHotspot("M300_SEG_151")).toBe(true);
    expect(isBraziBufteaHotspot("M300_SEG_001")).toBe(false);
  });

  it("matches Zone 2 :8002 official overnight IRN 473 schedule (D-34) and 5-step Brazi–Buftea Demo Replay", () => {
    expect(IRN473_OFFICIAL_FALLBACK.trip_key.service_date).toBe("2026-12-11");
    const braziStop = IRN473_OFFICIAL_FALLBACK.stops.find((s) => s.segment_id === "M300_SEG_116");
    const bufteaStop = IRN473_OFFICIAL_FALLBACK.stops.find((s) => s.segment_id === "M300_SEG_151");
    expect(braziStop?.stop_type).toBe("PASS");
    expect(braziStop?.departure_local).toBe("10:06");
    expect(braziStop?.departure_day_offset).toBe(1);
    expect(bufteaStop?.stop_type).toBe("PASS");
    expect(bufteaStop?.departure_local).toBe("10:23");
    expect(bufteaStop?.departure_day_offset).toBe(1);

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
      const coords = resolveTrainMarkerCoords(step, M300_SEGMENTS_CORRIDOR);
      expect(coords.matchedSegment?.segment_id).toBe(step.segment_id);
    }

    // 114 s -> 120 s Demo Replay countdown stays fresh at +6 s and reverts cleanly at +7 s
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

    // Plain-English hero headline works immediately at 0 GPS
    const scheduleResolved = resolveEffectiveTelemetry(
      buildScheduleFirstTelemetry(IRN473_OFFICIAL_FALLBACK),
      0,
      IRN473_OFFICIAL_FALLBACK,
      null
    );
    const copy = buildPassengerHeadline(
      scheduleResolved,
      IRN473_OFFICIAL_FALLBACK,
      M300_SEGMENTS_CORRIDOR,
      null
    );
    expect(copy.headline).toContain("Brazi 10:06 (+1d)");
  });
});
