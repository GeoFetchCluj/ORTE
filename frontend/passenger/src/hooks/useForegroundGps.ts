import { useCallback, useEffect, useRef, useState } from "react";
import {
  postLocationSession,
  postPassengerObservation,
} from "../services/publicApi";
import {
  STALENESS_EXPIRY_SEC,
  projectLatLonToSegment,
} from "../services/telemetryLogic";
import type {
  AggregatedTrainTelemetry,
  RailSegment,
  TrainSchedule,
} from "../types/contracts";

export type GpsSharingStatus =
  | "idle"
  | "active"
  | "paused_background"
  | "unsupported"
  | "error";

export interface ForegroundGpsState {
  status: GpsSharingStatus;
  consentGranted: boolean;
  sampleIntervalSec: number;
  pingsSent: number;
  sessionElapsedSec: number;
  secondsSinceLastActivity: number;
  remainingExpirySec: number;
  lastProjectedSegmentId: string | null;
  lastProjectedProgressM: number | null;
  errorMessage: string | null;
  batteryStartPct: number | null;
  batteryCurrentPct: number | null;
}

interface BatteryManagerLike {
  level: number;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

interface NavigatorWithBattery extends Navigator {
  getBattery?: () => Promise<BatteryManagerLike>;
}

interface UseForegroundGpsArgs {
  schedule: TrainSchedule;
  segments: RailSegment[];
  onLocalSingleTelemetry: (telemetry: AggregatedTrainTelemetry) => void;
  onStopRevert: () => void;
}

/**
 * GDPR Privacy-by-Design Foreground Geolocation Hook (Guardrail 6).
 *
 * Guarantees:
 * 1. NEVER invokes navigator.geolocation.watchPosition until explicit consent is granted.
 * 2. Foreground-only: pauses geolocation watcher automatically when tab becomes hidden.
 * 3. Strictly RAM-only server-issued ephemeral token: zero writes to persistent storage or logs.
 * 4. Throttles pings to 5-10 s (default 8 s) for mobile battery conservation.
 * 5. One-tap stopSharing() clears watchPosition, calls Zone 2 withdrawal, and wipes RAM state.
 */
export function useForegroundGps({
  schedule,
  segments,
  onLocalSingleTelemetry,
  onStopRevert,
}: UseForegroundGpsArgs) {
  const [state, setState] = useState<ForegroundGpsState>({
    status: "idle",
    consentGranted: false,
    sampleIntervalSec: 8,
    pingsSent: 0,
    sessionElapsedSec: 0,
    secondsSinceLastActivity: 0,
    remainingExpirySec: STALENESS_EXPIRY_SEC,
    lastProjectedSegmentId: null,
    lastProjectedProgressM: null,
    errorMessage: null,
    batteryStartPct: null,
    batteryCurrentPct: null,
  });

  // Strictly RAM-only refs — never persisted or logged
  const ephemeralTokenRef = useRef<string | null>(null);
  const activeTrainRef = useRef<string>(schedule.trip_key.train_number);
  const watchIdRef = useRef<number | null>(null);
  const lastPingMsRef = useRef<number>(0);
  const sampleIntervalSecRef = useRef<number>(8);
  const isSharingRef = useRef<boolean>(false);

  const clearGeoWatch = useCallback(() => {
    if (watchIdRef.current !== null && typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
  }, []);

  const attachGeoWatch = useCallback(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setState((prev) => ({
        ...prev,
        status: "unsupported",
        errorMessage:
          "Browser Geolocation API is unavailable here. Official Schedule & Demo Replay remain ready.",
      }));
      return;
    }

    clearGeoWatch();

    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        const nowMs = Date.now();
        const minIntervalMs = sampleIntervalSecRef.current * 1000;
        if (nowMs - lastPingMsRef.current < minIntervalMs) {
          return;
        }
        lastPingMsRef.current = nowMs;

        const token = ephemeralTokenRef.current;
        if (!token || !isSharingRef.current) return;

        // Project immediately in RAM onto active corridor segment; discard raw lat/lon
        const projected = projectLatLonToSegment(
          position.coords.latitude,
          position.coords.longitude,
          segments
        );
        const nowIso = new Date(nowMs).toISOString();
        const winStartIso = new Date(nowMs - 60_000).toISOString();

        void postPassengerObservation({
          ephemeral_token: token,
          trip_key: schedule.trip_key,
          segment_id: projected.segment_id,
          progress_m: projected.progress_m,
          observed_at_utc: nowIso,
        }).then((res) => {
          if (!isSharingRef.current) return;
          if (res.data.sessionExpired) {
            isSharingRef.current = false;
            ephemeralTokenRef.current = null;
            clearGeoWatch();
            setState((prev) => ({
              ...prev,
              status: "error",
              consentGranted: false,
              remainingExpirySec: 0,
              errorMessage:
                res.data.rejectedReason ??
                "Sharing session expired after 120 s idle. Reverted to Official Schedule.",
            }));
            onStopRevert();
            return;
          }
          if (!res.data.accepted && res.data.rejectedReason) {
            setState((prev) => ({
              ...prev,
              errorMessage: res.data.rejectedReason ?? null,
            }));
          }
        });

        setState((prev) => ({
          ...prev,
          status: "active",
          pingsSent: prev.pingsSent + 1,
          secondsSinceLastActivity: 0,
          remainingExpirySec: STALENESS_EXPIRY_SEC,
          lastProjectedSegmentId: projected.segment_id,
          lastProjectedProgressM: projected.progress_m,
          errorMessage: null,
        }));

        // Honest local-only feedback: 1 contributor stays LOW_SINGLE until >=3 riders agree
        onLocalSingleTelemetry({
          trip_key: schedule.trip_key,
          segment_id: projected.segment_id,
          progress_m: projected.progress_m,
          window_start_utc: winStartIso,
          window_end_utc: nowIso,
          observation_age_sec: 0,
          source_type: "GPS_AGGREGATED",
          confidence_class: "LOW_SINGLE",
          provenance: "OBSERVED",
        });
      },
      (geoError) => {
        setState((prev) => ({
          ...prev,
          status: "error",
          errorMessage:
            geoError.code === geoError.PERMISSION_DENIED
              ? "Location permission denied. Official Schedule & Infofer stay fully available."
              : `Location temporarily unavailable (${geoError.message}). Official Schedule remains active.`,
        }));
      },
      {
        enableHighAccuracy: false,
        maximumAge: 5000,
        timeout: 10000,
      }
    );
  }, [clearGeoWatch, onLocalSingleTelemetry, onStopRevert, schedule.trip_key, segments]);

  const startSharing = useCallback(
    async (explicitConsent: boolean, intervalSec = 8) => {
      if (!explicitConsent) {
        return;
      }

      const clampedInterval = Math.max(5, Math.min(10, Math.round(intervalSec)));
      sampleIntervalSecRef.current = clampedInterval;
      lastPingMsRef.current = 0;

      // Optional browser battery level capture for Week 3 volunteer telemetry
      let startBattery: number | null = null;
      const navWithBattery = navigator as NavigatorWithBattery;
      if (typeof navWithBattery.getBattery === "function") {
        try {
          const bm = await navWithBattery.getBattery();
          startBattery = Math.round(bm.level * 100);
        } catch {
          startBattery = null;
        }
      }

      try {
        const sessionRes = await postLocationSession({
          action: "start",
          train_number: schedule.trip_key.train_number,
          consent_granted: true,
        });

        ephemeralTokenRef.current = sessionRes.data.ephemeral_token;
        activeTrainRef.current = schedule.trip_key.train_number;
        isSharingRef.current = true;

        setState({
          status: "active",
          consentGranted: true,
          sampleIntervalSec: clampedInterval,
          pingsSent: 0,
          sessionElapsedSec: 0,
          secondsSinceLastActivity: 0,
          remainingExpirySec: STALENESS_EXPIRY_SEC,
          lastProjectedSegmentId: null,
          lastProjectedProgressM: null,
          errorMessage: null,
          batteryStartPct: startBattery,
          batteryCurrentPct: startBattery,
        });

        attachGeoWatch();
      } catch {
        isSharingRef.current = false;
        ephemeralTokenRef.current = null;
        setState((prev) => ({
          ...prev,
          status: "error",
          consentGranted: false,
          errorMessage: "Could not start consent session. Official Schedule remains active.",
        }));
      }
    },
    [attachGeoWatch, schedule.trip_key.train_number]
  );

  const stopSharing = useCallback(
    async (revertView = true) => {
      const token = ephemeralTokenRef.current;
      const sessionTrain = activeTrainRef.current || schedule.trip_key.train_number;
      isSharingRef.current = false;
      ephemeralTokenRef.current = null;
      clearGeoWatch();

      if (token) {
        try {
          await postLocationSession({
            action: "stop",
            train_number: sessionTrain,
            ephemeral_token: token,
            consent_granted: false,
          });
        } catch {
          // Local RAM token is already cleared; proceed cleanly
        }
      }

      setState((prev) => ({
        ...prev,
        status: "idle",
        consentGranted: false,
        sessionElapsedSec: 0,
        secondsSinceLastActivity: 0,
        remainingExpirySec: STALENESS_EXPIRY_SEC,
        lastProjectedSegmentId: null,
        lastProjectedProgressM: null,
        errorMessage: null,
      }));

      if (revertView) {
        onStopRevert();
      }
    },
    [clearGeoWatch, onStopRevert, schedule.trip_key.train_number]
  );

  // Foreground-only enforcement: auto-pause watchPosition when browser tab is hidden
  useEffect(() => {
    const handleVisibility = () => {
      if (!isSharingRef.current) return;
      if (document.hidden) {
        clearGeoWatch();
        setState((prev) => ({ ...prev, status: "paused_background" }));
      } else {
        setState((prev) => ({ ...prev, status: "active" }));
        attachGeoWatch();
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [attachGeoWatch, clearGeoWatch]);

  // Session elapsed timer & 120 s auto-expiry countdown while active or paused
  useEffect(() => {
    if (state.status !== "active" && state.status !== "paused_background") return;
    const timer = window.setInterval(() => {
      setState((prev) => {
        const nextIdle = prev.secondsSinceLastActivity + 1;
        return {
          ...prev,
          sessionElapsedSec: prev.sessionElapsedSec + 1,
          secondsSinceLastActivity: nextIdle,
          remainingExpirySec: Math.max(0, STALENESS_EXPIRY_SEC - nextIdle),
        };
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [state.status]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      isSharingRef.current = false;
      ephemeralTokenRef.current = null;
      clearGeoWatch();
    };
  }, [clearGeoWatch]);

  return {
    gpsState: state,
    startSharing,
    stopSharing,
  };
}
