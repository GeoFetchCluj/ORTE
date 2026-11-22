import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  IRN473_SCHEDULE_FIXTURE,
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
  projectLatLonToSegment,
  resolveEffectiveTelemetry,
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
      // publicApi.ts contains the explicit runtime guard rejecting :8001/internal_api
      // HeaderBar.tsx displays the user-facing "Zero Internal API (:8001) links" badge
      const base = path.basename(filePath);
      if (base === "publicApi.ts" || base === "HeaderBar.tsx") continue;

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
});
