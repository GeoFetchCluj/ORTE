import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { BottomTabBar } from "./components/BottomTabBar";
import { CorridorMap } from "./components/CorridorMap";
import { DemoReplayDrawer, type DemoScenarioKind } from "./components/DemoReplayDrawer";
import { GdprConsentModal } from "./components/GdprConsentModal";
import { HeaderBar } from "./components/HeaderBar";
import { PositionStatusCard } from "./components/PositionStatusCard";
import { QrOnboardingBanner } from "./components/QrOnboardingBanner";
import { ScheduleTimeline } from "./components/ScheduleTimeline";
import { SharingActiveBar } from "./components/SharingActiveBar";
import {
  DEMO_REPLAY_STEPS,
  DEMO_REPLAY_TRAIN,
  IRN473_OFFICIAL_FALLBACK,
  OFFLINE_INFOFER_SNAPSHOTS,
  PUBLIC_TRAINS_FIXTURE,
  buildScheduleFirstTelemetry,
  getOfflineScheduleForTrain,
} from "./data/fixtures";
import { useForegroundGps } from "./hooks/useForegroundGps";
import {
  fetchPublicHealth,
  fetchPublicTrains,
  fetchTrainPosition,
  fetchTrainSchedule,
  getCorridorSegments,
  postDemoReplay,
} from "./services/publicApi";
import {
  cleanStationName,
  formatDayOffset,
  isDemoReplaySupported,
  resolveEffectiveTelemetry,
} from "./services/telemetryLogic";
import type {
  ActiveTab,
  AggregatedTrainTelemetry,
  ApiConnectionMode,
  InfoferTrainSnapshot,
  PublicTrainSummary,
  TrainSchedule,
} from "./types/contracts";

export function App() {
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>("map");

  const [trains, setTrains] = useState<PublicTrainSummary[]>(PUBLIC_TRAINS_FIXTURE);
  const [selectedTrain, setSelectedTrain] = useState<string>(DEMO_REPLAY_TRAIN);
  const [schedule, setSchedule] = useState<TrainSchedule>(IRN473_OFFICIAL_FALLBACK);
  const [apiMode, setApiMode] = useState<ApiConnectionMode>("OFFLINE_FIXTURE_FALLBACK");

  const [infoferSnapshot, setInfoferSnapshot] = useState<InfoferTrainSnapshot | null>(null);
  const [rawTelemetry, setRawTelemetry] = useState<AggregatedTrainTelemetry>(() =>
    buildScheduleFirstTelemetry(IRN473_OFFICIAL_FALLBACK)
  );
  const [elapsedSinceFetchSec, setElapsedSinceFetchSec] = useState<number>(0);

  // Modals & Demo Replay state
  const [consentOpen, setConsentOpen] = useState(false);
  const [demoPlaying, setDemoPlaying] = useState(false);
  const [demoStepIndex, setDemoStepIndex] = useState(0);
  const pendingDemoAfterSwitchRef = useRef<boolean>(false);

  // Active corridor segments dynamically match selected train (M300 / M800 / M500)
  const segments = useMemo(
    () => getCorridorSegments(schedule.corridor_id),
    [schedule.corridor_id]
  );

  const handleChangeTab = useCallback((nextTab: ActiveTab) => {
    setActiveTab(nextTab);
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0 });
    }
  }, []);

  const loadObservedTrainData = useCallback(async (trainNumber: string) => {
    const [healthRes, trainsRes, schedRes] = await Promise.all([
      fetchPublicHealth(),
      fetchPublicTrains(),
      fetchTrainSchedule(trainNumber),
    ]);
    const posRes = await fetchTrainPosition(trainNumber, schedRes.data);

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
    if (pendingDemoAfterSwitchRef.current && isDemoReplaySupported(selectedTrain)) {
      pendingDemoAfterSwitchRef.current = false;
      void (async () => {
        const [healthRes, trainsRes, schedRes, demoRes] = await Promise.all([
          fetchPublicHealth(),
          fetchPublicTrains(),
          fetchTrainSchedule(DEMO_REPLAY_TRAIN),
          postDemoReplay({
            train_number: DEMO_REPLAY_TRAIN,
            step_index: 0,
            confidence_class: "HIGH_CONCORDANT",
          }),
        ]);
        setApiMode(
          healthRes.mode === "LIVE_PUBLIC_API" && schedRes.mode === "LIVE_PUBLIC_API"
            ? "LIVE_PUBLIC_API"
            : "OFFLINE_FIXTURE_FALLBACK"
        );
        setTrains(trainsRes.data);
        setSchedule(schedRes.data);
        setInfoferSnapshot(null);
        setDemoStepIndex(0);
        setRawTelemetry(demoRes.data);
        setElapsedSinceFetchSec(0);
      })();
      return;
    }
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

  const handleSelectTrain = useCallback(
    (nextTrain: string) => {
      if (nextTrain === selectedTrain) return;
      setDemoPlaying(false);
      if (gpsState.status !== "idle") {
        void stopSharing(false);
      }
      // Immediately populate offline schedule/corridor for instant zero-jank UI switch
      const immediateSched = getOfflineScheduleForTrain(nextTrain);
      setSelectedTrain(nextTrain);
      setSchedule(immediateSched);
      setRawTelemetry(buildScheduleFirstTelemetry(immediateSched));
      setInfoferSnapshot(null);
      setElapsedSinceFetchSec(0);
    },
    [gpsState.status, selectedTrain, stopSharing]
  );

  // Gentle 15 s background refresh when connected live to :8002 and not in Demo Replay
  useEffect(() => {
    if (
      apiMode !== "LIVE_PUBLIC_API" ||
      rawTelemetry.source_type === "DEMO_REPLAY" ||
      demoPlaying
    ) {
      return;
    }
    const poll = window.setInterval(() => {
      void fetchTrainPosition(selectedTrain, schedule).then((posRes) => {
        if (posRes.mode !== "LIVE_PUBLIC_API") return;
        if (
          gpsState.status === "active" &&
          posRes.data.telemetry.confidence_class !== "HIGH_CONCORDANT"
        ) {
          return;
        }
        setRawTelemetry(posRes.data.telemetry);
        setInfoferSnapshot(posRes.data.infoferSnapshot);
        setElapsedSinceFetchSec(0);
      });
    }, 15_000);
    return () => window.clearInterval(poll);
  }, [apiMode, demoPlaying, gpsState.status, rawTelemetry.source_type, schedule, selectedTrain]);

  // Auto-advance Demo Replay when playing (strictly IRN 473 per D-63)
  useEffect(() => {
    if (!demoPlaying || !isDemoReplaySupported(selectedTrain)) return;
    const runStep = async (nextIdx: number) => {
      const res = await postDemoReplay({
        train_number: DEMO_REPLAY_TRAIN,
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
    }, 2600);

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

  const runDemoStep = useCallback(async (stepIdx: number) => {
    const normalized =
      ((stepIdx % DEMO_REPLAY_STEPS.length) + DEMO_REPLAY_STEPS.length) %
      DEMO_REPLAY_STEPS.length;
    setDemoStepIndex(normalized);
    const res = await postDemoReplay({
      train_number: DEMO_REPLAY_TRAIN,
      step_index: normalized,
      confidence_class: "HIGH_CONCORDANT",
    });
    setRawTelemetry(res.data);
    setElapsedSinceFetchSec(0);
  }, []);

  const handleSwitchToIrn473AndDemo = useCallback(async () => {
    setDemoPlaying(false);
    if (gpsState.status !== "idle") {
      await stopSharing(false);
    }
    if (isDemoReplaySupported(selectedTrain)) {
      await runDemoStep(0);
      return;
    }
    pendingDemoAfterSwitchRef.current = true;
    setSelectedTrain(DEMO_REPLAY_TRAIN);
  }, [gpsState.status, runDemoStep, selectedTrain, stopSharing]);

  const handleStepReplay = async () => {
    if (!isDemoReplaySupported(selectedTrain)) return;
    setDemoPlaying(false);
    await runDemoStep(demoStepIndex + 1);
  };

  const handleSelectStep = async (idx: number) => {
    if (!isDemoReplaySupported(selectedTrain)) return;
    setDemoPlaying(false);
    await runDemoStep(idx);
  };

  const handleTogglePlay = async () => {
    if (!isDemoReplaySupported(selectedTrain)) return;
    if (demoPlaying) {
      setDemoPlaying(false);
      return;
    }
    await runDemoStep(demoStepIndex);
    setDemoPlaying(true);
  };

  const handleTriggerScenario = async (scenario: DemoScenarioKind) => {
    setDemoPlaying(false);

    if (scenario === "SCHEDULE") {
      setInfoferSnapshot(null);
      setRawTelemetry(buildScheduleFirstTelemetry(schedule));
      setElapsedSinceFetchSec(0);
      return;
    }

    if (scenario === "INFOFER_OPERATOR_GPS" || scenario === "INFOFER_IRIS_APPROX") {
      const snap = OFFLINE_INFOFER_SNAPSHOTS[scenario];
      setInfoferSnapshot(snap);
      setRawTelemetry({
        trip_key: schedule.trip_key,
        segment_id: "M300_SEG_116",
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

    if (!isDemoReplaySupported(selectedTrain)) {
      return;
    }

    if (scenario === "STALENESS_EXPIRY") {
      // Start at 114 s so presenter can watch live 114 -> 120 s countdown auto-revert
      const res = await postDemoReplay({
        train_number: DEMO_REPLAY_TRAIN,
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
      train_number: DEMO_REPLAY_TRAIN,
      step_index: demoStepIndex,
      confidence_class: scenario,
      observation_age_sec: 12,
    });
    setRawTelemetry({
      ...res.data,
      confidence_class: scenario,
    });
    setElapsedSinceFetchSec(0);
  };

  const handleExitDemo = () => {
    setDemoPlaying(false);
    void loadObservedTrainData(selectedTrain);
  };

  const handleTryDemoFromHero = () => {
    if (!isDemoReplaySupported(selectedTrain)) {
      void handleSwitchToIrn473AndDemo();
      return;
    }
    if (resolvedTelemetry.effective.source_type === "DEMO_REPLAY") {
      handleChangeTab("demo");
      return;
    }
    void runDemoStep(0);
  };

  // Key upcoming stops per active corridor for the Live Map quick-peek strip
  const quickPeekStops = useMemo(() => {
    const preferredByCorridor: Record<string, string[]> = {
      M300: ["M300_SEG_116", "M300_SEG_151", "M300_SEG_166"],
      M800: ["M800_SEG_001", "M800_SEG_147", "M800_SEG_223"],
      M500: ["M500_SEG_001", "M500_SEG_131", "M500_SEG_200"],
    };
    const preferredIds = new Set(preferredByCorridor[schedule.corridor_id] ?? []);
    const picked = schedule.stops.filter(
      (s) => s.segment_id !== null && preferredIds.has(s.segment_id)
    );
    if (picked.length > 0) return picked;
    return schedule.stops.slice(0, 3);
  }, [schedule.corridor_id, schedule.stops]);

  const isDemoActive = resolvedTelemetry.effective.source_type === "DEMO_REPLAY";
  const isSharingActive = gpsState.status !== "idle";

  return (
    <div className="app-viewport">
      <div className={`app-shell ${isSharingActive ? "app-shell--sharing" : ""}`}>
        <HeaderBar
          trains={trains}
          selectedTrain={selectedTrain}
          activeCorridorId={schedule.corridor_id}
          onSelectTrain={handleSelectTrain}
          apiMode={apiMode}
          isDemoReplayActive={isDemoActive}
        />

        <main ref={mainScrollRef} className="app-main">
          {activeTab === "map" && (
            <div className="tab-stack">
              <PositionStatusCard
                schedule={schedule}
                segments={segments}
                resolved={resolvedTelemetry}
                infoferSnapshot={infoferSnapshot}
                apiMode={apiMode}
                isSharingGps={isSharingActive}
                onRequestShareGps={() => setConsentOpen(true)}
                onTryDemoReplay={handleTryDemoFromHero}
                onExitDemo={handleExitDemo}
              />

              <CorridorMap
                corridorId={schedule.corridor_id}
                segments={segments}
                telemetry={resolvedTelemetry.effective}
              />

              {/* Compact Quick-Peek Corridor Stops Strip */}
              <section
                className="surface-card quick-peek-card"
                aria-label={`Key ${schedule.corridor_id} times`}
              >
                <div className="quick-peek-header">
                  <span className="quick-peek-title">Key {schedule.corridor_id} Times</span>
                  <button
                    type="button"
                    className="text-link-btn"
                    onClick={() => handleChangeTab("timetable")}
                  >
                    <span>Full Timetable</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </button>
                </div>

                <div className="quick-peek-grid">
                  {quickPeekStops.map((stop) => {
                    const timeStr = stop.departure_local ?? stop.arrival_local ?? "—";
                    const dayStr = formatDayOffset(
                      stop.departure_day_offset ?? stop.arrival_day_offset
                    );
                    const isPass = stop.stop_type === "PASS";
                    const isOrigin = stop.stop_type === "ORIGIN";
                    return (
                      <div key={stop.station_name} className="quick-peek-cell">
                        <span className="quick-peek-station">
                          {cleanStationName(stop.station_name)}
                        </span>
                        <strong className="quick-peek-time tabular-nums">
                          {timeStr}
                          {dayStr && <span className="quick-peek-day">{dayStr}</span>}
                        </strong>
                        <span className="quick-peek-kind">
                          {isPass ? "Pass" : isOrigin ? "Departs" : "Stop"}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          )}

          {activeTab === "timetable" && (
            <div className="tab-stack">
              <ScheduleTimeline
                schedule={schedule}
                activeSegmentId={resolvedTelemetry.effective.segment_id}
              />
            </div>
          )}

          {activeTab === "demo" && (
            <div className="tab-stack">
              <DemoReplayDrawer
                trainNumber={selectedTrain}
                corridorId={schedule.corridor_id}
                isPlaying={demoPlaying}
                stepIndex={demoStepIndex}
                totalSteps={DEMO_REPLAY_STEPS.length}
                resolved={resolvedTelemetry}
                currentSource={resolvedTelemetry.effective.source_type}
                onTogglePlay={() => void handleTogglePlay()}
                onStepReplay={() => void handleStepReplay()}
                onSelectStep={(idx) => void handleSelectStep(idx)}
                onTriggerScenario={(scenario) => void handleTriggerScenario(scenario)}
                onSwitchToIrn473AndDemo={() => void handleSwitchToIrn473AndDemo()}
                onExitDemo={handleExitDemo}
                onViewMap={() => handleChangeTab("map")}
              />

              <QrOnboardingBanner trainNumber={selectedTrain} />

              <footer className="surface-card legal-footer-card">
                <p className="legal-footer-title">
                  ORTE App 2 · Isolated Public Zone 2 · ROSPIN 2026
                </p>
                <p className="legal-footer-copy">
                  Official CFR Călători 2025–2026 XML via <code>data.gov.ro</code> (
                  <code>OGL-ROU-1.0</code>). Corridor geometry: OpenStreetMap (<code>ODbL</code>
                  ). Privacy baseline: GDPR, ANSPDCP Decision 174/2018 Art. 1(1)(g), Law 506/2004,
                  NIS2 (OUG 155/2024).
                </p>
              </footer>
            </div>
          )}
        </main>

        <SharingActiveBar
          gpsState={gpsState}
          onStopSharing={() => void stopSharing(true)}
        />

        <BottomTabBar
          activeTab={activeTab}
          onChangeTab={handleChangeTab}
          isDemoActive={isDemoActive}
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
