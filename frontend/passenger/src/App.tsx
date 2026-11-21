import { useCallback, useEffect, useMemo, useState } from "react";
import { CorridorMap } from "./components/CorridorMap";
import { DemoReplayDrawer } from "./components/DemoReplayDrawer";
import { GdprConsentModal } from "./components/GdprConsentModal";
import { HeaderBar } from "./components/HeaderBar";
import { PositionStatusCard } from "./components/PositionStatusCard";
import { QrOnboardingBanner } from "./components/QrOnboardingBanner";
import { ScheduleTimeline } from "./components/ScheduleTimeline";
import { SharingActiveBar } from "./components/SharingActiveBar";
import {
  DEMO_REPLAY_STEPS,
  IRN473_SCHEDULE_FIXTURE,
  OFFLINE_INFOFER_SNAPSHOTS,
  PUBLIC_TRAINS_FIXTURE,
  buildScheduleFirstTelemetry,
} from "./data/fixtures";
import { useForegroundGps } from "./hooks/useForegroundGps";
import {
  fetchPublicHealth,
  fetchPublicTrains,
  fetchTrainPosition,
  fetchTrainSchedule,
  getOfflineCorridorSegments,
  postDemoReplay,
} from "./services/publicApi";
import { resolveEffectiveTelemetry } from "./services/telemetryLogic";
import type {
  AggregatedTrainTelemetry,
  ApiConnectionMode,
  InfoferTrainSnapshot,
  PublicTrainSummary,
  TrainSchedule,
} from "./types/contracts";

export function App() {
  const segments = useMemo(() => getOfflineCorridorSegments(), []);
  const [trains, setTrains] = useState<PublicTrainSummary[]>(PUBLIC_TRAINS_FIXTURE);
  const [selectedTrain, setSelectedTrain] = useState<string>("IRN 473");
  const [schedule, setSchedule] = useState<TrainSchedule>(IRN473_SCHEDULE_FIXTURE);
  const [apiMode, setApiMode] = useState<ApiConnectionMode>("OFFLINE_FIXTURE_FALLBACK");

  const [infoferSnapshot, setInfoferSnapshot] = useState<InfoferTrainSnapshot>(
    OFFLINE_INFOFER_SNAPSHOTS.INFOFER_IRIS_APPROX
  );
  const [rawTelemetry, setRawTelemetry] = useState<AggregatedTrainTelemetry>(() =>
    buildScheduleFirstTelemetry(IRN473_SCHEDULE_FIXTURE)
  );
  const [elapsedSinceFetchSec, setElapsedSinceFetchSec] = useState<number>(0);

  // UI drawers / modals
  const [qrExpanded, setQrExpanded] = useState(false);
  const [consentOpen, setConsentOpen] = useState(false);
  const [demoDrawerOpen, setDemoDrawerOpen] = useState(false);
  const [demoPlaying, setDemoPlaying] = useState(false);
  const [demoStepIndex, setDemoStepIndex] = useState(0);

  const loadObservedTrainData = useCallback(async (trainNumber: string) => {
    const [healthRes, trainsRes, schedRes, posRes] = await Promise.all([
      fetchPublicHealth(),
      fetchPublicTrains(),
      fetchTrainSchedule(trainNumber),
      fetchTrainPosition(trainNumber),
    ]);

    setApiMode(
      healthRes.mode === "LIVE_PUBLIC_API" && schedRes.mode === "LIVE_PUBLIC_API"
        ? "LIVE_PUBLIC_API"
        : "OFFLINE_FIXTURE_FALLBACK"
    );
    setTrains(trainsRes.data);
    setSchedule(schedRes.data);
    setRawTelemetry(posRes.data.telemetry);
    setInfoferSnapshot(posRes.data.infoferSnapshot);
    setElapsedSinceFetchSec(0);
  }, []);

  useEffect(() => {
    void loadObservedTrainData(selectedTrain);
  }, [loadObservedTrainData, selectedTrain]);

  // 1-second live observation_age_sec ticker (drives 120 s auto-expiry revert)
  useEffect(() => {
    const timer = window.setInterval(() => {
      setElapsedSinceFetchSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const handleLocalSingleTelemetry = useCallback((telemetry: AggregatedTrainTelemetry) => {
    setDemoPlaying(false);
    setRawTelemetry(telemetry);
    setElapsedSinceFetchSec(0);
  }, []);

  const handleStopRevert = useCallback(() => {
    void loadObservedTrainData(selectedTrain);
  }, [loadObservedTrainData, selectedTrain]);

  const { gpsState, startSharing, stopSharing } = useForegroundGps({
    schedule,
    segments,
    onLocalSingleTelemetry: handleLocalSingleTelemetry,
    onStopRevert: handleStopRevert,
  });

  // Auto-advance Demo Replay when playing
  useEffect(() => {
    if (!demoPlaying) return;
    const runStep = async (nextIdx: number) => {
      const res = await postDemoReplay({
        train_number: selectedTrain,
        step_index: nextIdx,
        confidence_class: "HIGH_CONCORDANT",
      });
      setRawTelemetry(res.data);
      setElapsedSinceFetchSec(0);
    };

    const interval = window.setInterval(() => {
      setDemoStepIndex((prev) => {
        const next = (prev + 1) % DEMO_REPLAY_STEPS.length;
        void runStep(next);
        return next;
      });
    }, 2500);

    return () => window.clearInterval(interval);
  }, [demoPlaying, selectedTrain]);

  const resolvedTelemetry = useMemo(
    () =>
      resolveEffectiveTelemetry(
        rawTelemetry,
        elapsedSinceFetchSec,
        schedule,
        infoferSnapshot
      ),
    [rawTelemetry, elapsedSinceFetchSec, schedule, infoferSnapshot]
  );

  const handleStepReplay = async () => {
    setDemoPlaying(false);
    const nextIdx = (demoStepIndex + 1) % DEMO_REPLAY_STEPS.length;
    setDemoStepIndex(nextIdx);
    const res = await postDemoReplay({
      train_number: selectedTrain,
      step_index: nextIdx,
      confidence_class: "HIGH_CONCORDANT",
    });
    setRawTelemetry(res.data);
    setElapsedSinceFetchSec(0);
  };

  const handleTogglePlay = async () => {
    if (demoPlaying) {
      setDemoPlaying(false);
      return;
    }
    const res = await postDemoReplay({
      train_number: selectedTrain,
      step_index: demoStepIndex,
      confidence_class: "HIGH_CONCORDANT",
    });
    setRawTelemetry(res.data);
    setElapsedSinceFetchSec(0);
    setDemoPlaying(true);
  };

  const handleTriggerScenario = async (
    scenario:
      | "SCHEDULE"
      | "INFOFER_OPERATOR_GPS"
      | "INFOFER_IRIS_APPROX"
      | "HIGH_CONCORDANT"
      | "LOW_SINGLE"
      | "DISCORDANT"
      | "STALENESS_EXPIRY"
  ) => {
    setDemoPlaying(false);

    if (scenario === "SCHEDULE") {
      setRawTelemetry(buildScheduleFirstTelemetry(schedule));
      setElapsedSinceFetchSec(0);
      return;
    }

    if (scenario === "INFOFER_OPERATOR_GPS" || scenario === "INFOFER_IRIS_APPROX") {
      const snap = OFFLINE_INFOFER_SNAPSHOTS[scenario];
      setInfoferSnapshot(snap);
      setRawTelemetry({
        trip_key: schedule.trip_key,
        segment_id: "M300_SEG_001",
        progress_m: scenario === "INFOFER_OPERATOR_GPS" ? 310 : 0,
        window_start_utc: snap.fetched_at_utc,
        window_end_utc: snap.fetched_at_utc,
        observation_age_sec: 15,
        source_type: snap.source_type,
        confidence_class: "NONE",
        provenance: "OBSERVED",
      });
      setElapsedSinceFetchSec(0);
      return;
    }

    if (scenario === "STALENESS_EXPIRY") {
      // Start at 114 s so presenter can watch live countdown 114..120 s -> auto-revert
      const res = await postDemoReplay({
        train_number: selectedTrain,
        step_index: demoStepIndex,
        confidence_class: "HIGH_CONCORDANT",
        observation_age_sec: 114,
      });
      setRawTelemetry({
        ...res.data,
        observation_age_sec: 114,
      });
      setElapsedSinceFetchSec(0);
      return;
    }

    const res = await postDemoReplay({
      train_number: selectedTrain,
      step_index: demoStepIndex,
      confidence_class: scenario,
      observation_age_sec: 14,
    });
    setRawTelemetry({
      ...res.data,
      confidence_class: scenario,
    });
    setElapsedSinceFetchSec(0);
  };

  const handleExitDemo = () => {
    setDemoPlaying(false);
    setDemoDrawerOpen(false);
    void loadObservedTrainData(selectedTrain);
  };

  const isDemoActive = resolvedTelemetry.effective.source_type === "DEMO_REPLAY";
  const isSharingActive = gpsState.status !== "idle";

  return (
    <div className="app-viewport">
      <div className={`app-shell ${isSharingActive ? "app-shell--with-sticky-bar" : ""}`}>
        <HeaderBar
          trains={trains}
          selectedTrain={selectedTrain}
          onSelectTrain={(next) => {
            setDemoPlaying(false);
            setSelectedTrain(next);
          }}
          apiMode={apiMode}
          isDemoReplayActive={isDemoActive}
          onToggleQr={() => setQrExpanded((v) => !v)}
          onToggleDemoDrawer={() => setDemoDrawerOpen((v) => !v)}
        />

        <main className="app-main">
          <QrOnboardingBanner
            expanded={qrExpanded}
            onToggle={() => setQrExpanded((v) => !v)}
            trainNumber={selectedTrain}
          />

          <DemoReplayDrawer
            open={demoDrawerOpen}
            isPlaying={demoPlaying}
            stepIndex={demoStepIndex}
            totalSteps={DEMO_REPLAY_STEPS.length}
            currentSource={resolvedTelemetry.effective.source_type}
            onClose={() => setDemoDrawerOpen(false)}
            onTogglePlay={() => void handleTogglePlay()}
            onStepReplay={() => void handleStepReplay()}
            onTriggerScenario={(scenario) => void handleTriggerScenario(scenario)}
            onExitDemo={handleExitDemo}
          />

          <CorridorMap
            segments={segments}
            telemetry={resolvedTelemetry.effective}
          />

          <PositionStatusCard
            resolved={resolvedTelemetry}
            infoferSnapshot={infoferSnapshot}
            isSharingGps={isSharingActive}
            onRequestShareGps={() => setConsentOpen(true)}
          />

          <ScheduleTimeline
            schedule={schedule}
            activeSegmentId={resolvedTelemetry.effective.segment_id}
          />

          <footer className="app-footer">
            <p>
              <strong>ORTE App 2 — Public Passenger PWA (Zone 2)</strong> · ROSPIN Satellite
              Data Processing Masterclass 2026.
            </p>
            <p>
              Static timetables: official CFR Călători 2025–2026 XML via{" "}
              <code>data.gov.ro</code> (<code>OGL-ROU-1.0</code>). Map geometry: OpenStreetMap (
              <code>ODbL</code>). Privacy baseline: GDPR, ANSPDCP Decision 174/2018 Art.
              1(1)(g), Law 506/2004, NIS2 (OUG 155/2024).
            </p>
          </footer>
        </main>

        <SharingActiveBar
          gpsState={gpsState}
          onStopSharing={() => void stopSharing()}
        />

        <GdprConsentModal
          open={consentOpen}
          trainNumber={selectedTrain}
          onClose={() => setConsentOpen(false)}
          onAccept={(intervalSec) => {
            setConsentOpen(false);
            void startSharing(true, intervalSec);
          }}
        />
      </div>
    </div>
  );
}

export default App;
