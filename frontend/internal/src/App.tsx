import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CUSTOM_TOKEN_AVAILABLE,
  NotFoundError,
  apiUrl,
  checkHealth,
  fetchBackdropMeta,
  fetchCorridorRisk,
  fetchCorridors,
  fetchGroundMotion,
  fetchHeatmap,
  fetchLiveConditions,
  fetchLiveRailStress,
  fetchNationalNetwork,
  fetchRailSegments,
  fetchScoreboard,
  fetchThermalSharpening,
  fetchTrain,
  getRole,
  setRole as setApiRole,
  type DataOrigin,
  type HazardDataSource,
  type Sourced,
  type StaffRole,
} from "./api/client";
import { FIXTURE_HAZARDS } from "./data/fixtures";
import { HazardsTab } from "./components/HazardsTab";
import { IconLayers, IconPanel } from "./components/icons";
import { InspectTab } from "./components/InspectTab";
import { Popover } from "./components/Popover";
import { CorridorProfileChart } from "./components/CorridorProfileChart";
import { FleetHud, TrainCard, TrainsPill, useNationalTrains, useTrainSelection } from "./components/LiveTrains";
import { TrainLookahead } from "./components/TrainLookahead";
import { RouteTab } from "./components/RouteTab";
import { Scoreboard } from "./components/Scoreboard";
import { SimulateTab, type SimStretches, type WhatIfPreset } from "./components/SimulateTab";
import { ThermalMap, type ThermalMapHandle } from "./components/ThermalMap";
import { Info, Prov } from "./components/ui";
import {
  FILTER_LABEL,
  LAYERS,
  computeSignals,
  countSignals,
  matchesFilter,
  type HazardFilter,
  type LayerId,
  type LayerSignal,
} from "./lib/hazards";
import { S3_RAMP, corridorStatus, rampGradient, scalePill, type ScaleMode } from "./lib/multiscale";
import {
  CORRIDOR_OPEN_MIN_ZOOM,
  DEFAULT_CORRIDOR,
  UNION_VIEW,
  archiveObservations,
  archiveScenes,
  belongsToOtherEpoch,
  corridorFocus,
  corridorScenes,
  defaultViewForEpoch,
  epochForScenePick,
  isCorridorId,
  isValidView,
  isValidViewForEpoch,
  mapIndex,
  recentScenes,
  summarizeView,
  unionLabel,
  viewEpoch,
  viewIndex,
  type CorridorId,
} from "./lib/corridorView";
import {
  DEFAULT_NATIONAL_SNAPSHOT,
  DEFAULT_SHOW_BACKDROP,
  RECENT_S3_UNAVAILABLE_HINT,
  RECENT_SNAPSHOT_CUTOFF_ISO,
  buildNationalRamp,
  featureBounds,
  isMacroFeature,
  isRecentNationalSnapshot,
  networkMeta,
  topHotspots,
  type NationalFeature,
  type NationalSnapshot,
} from "./lib/national";
import { DEFAULT_SHOW_BASEMAP, type LiveLoad } from "./lib/live";
import {
  DEFAULT_RAIL_MAP_MODE,
  LIVE_RAIL_LEGEND,
  LIVE_RAIL_LEGEND_TITLE,
  LIVE_RAIL_NOTE,
  RAIL_TODAY_OFFLINE_HINT,
  liveRailAvailable,
  liveRailIndex,
  liveRailPill,
  summarizeLiveRail,
  type LiveRailLoad,
  type RailMapMode,
} from "./lib/liveRail";
import { T_NEUTRAL_DEFAULT_C } from "./lib/physics";
import {
  DEFAULT_FLEET_FILTER,
  DEFAULT_SHOW_TRAINS,
  PEAK_TIME,
  TRAIN_STYLE,
  countFleet,
  filterFleet,
  isHhmm,
  trainKey,
  type FleetFilter,
  type TrainTimeMode,
} from "./lib/trains";
import { DEFAULT_SIM_TRAIN, flagshipCorridor, hotStretch, toStretch } from "./lib/simLink";
import { trainThermalContext } from "./lib/trainInspector";
import { buildBriefHtml, briefFilename, openBrief, rankPriorities } from "./lib/exportBrief";
import { aheadSlice, capAheadRequest, corridorTrain, lookaheadStats, travelDirection } from "./lib/lookahead";
import { buildProfile, orderSegments, trainKm } from "./lib/profile";
import { localWhatIf } from "./lib/simulators";
import { buildRows, computeLocalKpis } from "./lib/scoreboard";
import { anchorRange, anchorSegments, formatUtc } from "./lib/schedule";
import type { SharpeningLoad } from "./lib/sharpening";
import {
  CLEAR_SCENE_ID,
  CLOUDY_SCENE_ID,
  HEATWAVE_SEGMENT_ID,
  LANDSLIDE_POINT,
  LANDSLIDE_SEGMENT_ID,
  SCOREBOARD_STORY,
  STORIES,
  neighbourhood,
  pickScene,
  type StoryId,
} from "./lib/story";
import {
  INSUFFICIENT_GRAY,
  INSUFFICIENT_LABEL,
  corridorLstRamp,
  indexScene,
  sharedPixelNeighbors,
  thermalStatus,
} from "./lib/thermal";
import type {
  CorridorCatalogEntry,
  HazardObservation,
  InternalTrainDetail,
  JuryScoreboardResponse,
  NationalTrainPosition,
  PassType,
  RailSegment,
  SegmentThermalObservation,
  Sentinel3BackdropMeta,
} from "./types/contracts";

/** Overnight IRN 473 departing 2026-12-11 passes Brazi–Buftea on Demo Day morning (Dec 12). */
const DEFAULT_SERVICE_DATE = "2026-12-11";
const TRAIN_NUMBER = "IRN 473";
/** The corridor every analysis panel, hazard filter and scoreboard KPI is computed on. */
const ANALYSIS_CORRIDOR = "M300";

type Tab = "inspect" | "simulate" | "hazards" | "route";
const NAV_CORRIDORS: CorridorId[] = ["M300", "M800", "M500"];
const TABS: { id: Tab; label: string }[] = [
  { id: "inspect", label: "Inspect" },
  { id: "hazards", label: "Hazards" },
  { id: "simulate", label: "Simulate" },
  { id: "route", label: "Trains" },
];

type Load<T> = { state: "loading" } | ({ state: "ok" } & Sourced<T>) | { state: "error"; message: string };
const ok = <T,>(l: Load<T>) => (l.state === "ok" ? l : null);
type LiveOnly<T> = { state: "loading" } | { state: "ok"; data: T } | { state: "unavailable"; reason: string };

export function App() {
  const mapRef = useRef<ThermalMapHandle | null>(null);
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const deepLinked = params.has("segment") || params.has("tab") || params.get("view") === "scoreboard";

  // --- data --------------------------------------------------------------------------------
  const [apiUp, setApiUp] = useState<boolean | null>(null);
  const [segmentsLoad, setSegmentsLoad] = useState<Load<RailSegment[]>>({ state: "loading" });
  const [heatLoad, setHeatLoad] = useState<Load<SegmentThermalObservation[]>>({ state: "loading" });
  const [trainLoad, setTrainLoad] = useState<Load<InternalTrainDetail | null>>({ state: "loading" });
  const [hazLoad, setHazLoad] = useState<Load<{ rows: HazardObservation[]; dataSource: HazardDataSource }>>({ state: "loading" });
  const [corridorsLoad, setCorridorsLoad] = useState<Load<CorridorCatalogEntry[]>>({ state: "loading" });
  const [backdropMeta, setBackdropMeta] = useState<LiveOnly<Sentinel3BackdropMeta>>({ state: "loading" });
  const [network, setNetwork] = useState<LiveOnly<GeoJSON.FeatureCollection>>({ state: "loading" });
  const [recentBackdropMeta, setRecentBackdropMeta] = useState<LiveOnly<Sentinel3BackdropMeta>>({ state: "loading" });
  const [recentNetwork, setRecentNetwork] = useState<LiveOnly<GeoJSON.FeatureCollection>>({ state: "loading" });
  const [nationalSnapshot, setNationalSnapshot] = useState<NationalSnapshot>(DEFAULT_NATIONAL_SNAPSHOT);
  /** D-74: the active national snapshot is also the epoch of the 100 m corridor view. */
  const epochRef = useRef<NationalSnapshot>(DEFAULT_NATIONAL_SNAPSHOT);
  const [sharpening, setSharpening] = useState<SharpeningLoad>({ state: "loading" });
  const [liveConditions, setLiveConditions] = useState<LiveLoad>({ state: "loading" });
  const [liveRail, setLiveRail] = useState<LiveRailLoad>({ state: "loading" });
  const [risk, setRisk] = useState<
    | { state: "idle" | "loading" }
    | { state: "ok"; map: Map<string, LayerSignal[]>; origin: DataOrigin; dataSource: HazardDataSource; reason?: string }
  >({ state: "idle" });
  const [trainNotFound, setTrainNotFound] = useState<string | null>(null);

  // --- ui state -------------------------------------------------------------------------------
  const [tab, setTab] = useState<Tab>(() => (params.get("tab") as Tab) || "inspect");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [passType, setPassType] = useState<PassType>("DAY");
  /** Selected view of the ACTIVE corridor: one of its scene IDs, or UNION_VIEW. */
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [activeCorridorId, setActiveCorridorId] = useState<CorridorId>(DEFAULT_CORRIDOR);
  const [serviceDate, setServiceDate] = useState(DEFAULT_SERVICE_DATE);
  const [selectedId, setSelectedId] = useState<string | null>(() => params.get("segment"));
  const [basemap, setBasemap] = useState(DEFAULT_SHOW_BASEMAP); // online by default; offline tile errors ignored cleanly
  // D-56: rails-first. The full-country 1 km raster is an opt-in EO layer.
  const [showBackdrop, setShowBackdrop] = useState(DEFAULT_SHOW_BACKDROP);
  const [selectedMacroId, setSelectedMacroId] = useState<string | null>(null);
  const [mode, setMode] = useState<ScaleMode>(deepLinked ? "MICRO" : "MACRO");
  /** D-67: what colours the 100 m corridor segments — archived satellite LST or today's modeled rail. */
  const [railMode, setRailMode] = useState<RailMapMode>(DEFAULT_RAIL_MAP_MODE);
  const [role, setRoleState] = useState<StaffRole>(getRole());
  const [story, setStory] = useState<StoryId | null>(() =>
    params.get("view") === "scoreboard" ? SCOREBOARD_STORY : deepLinked ? null : 1,
  );
  const [toast, setToast] = useState<string | null>(null);
  const [tNeutral, setTNeutral] = useState(T_NEUTRAL_DEFAULT_C);
  const [enabledLayers, setEnabledLayers] = useState<LayerId[]>(LAYERS.map((l) => l.id));
  const [hazardFilter, setHazardFilter] = useState<HazardFilter | null>(null);
  // D-76 live trains: on by default; `10:15 Peak` previews IRN 473 on Brazi–Buftea at any hour.
  const [showTrains, setShowTrains] = useState(DEFAULT_SHOW_TRAINS);
  const [trainMode, setTrainMode] = useState<TrainTimeMode>(() => (isHhmm(params.get("trains_at") ?? "") ? "PEAK" : "NOW"));
  const [trainTime, setTrainTime] = useState(() => {
    const at = params.get("trains_at") ?? "";
    return isHhmm(at) ? at : PEAK_TIME;
  });
  const fleet = useNationalTrains(trainMode, trainTime);
  const trainSel = useTrainSelection();
  /** D-83: Express (IC/IRN/IR) keeps the national map clean; one click shows every regional train. */
  const [fleetFilter, setFleetFilter] = useState<FleetFilter>(DEFAULT_FLEET_FILTER);
  /** D-83 any-train simulator: the train Step 1 + Step 2 run for (map click / lookahead auto-select it). */
  const [simTrain, setSimTrain] = useState(DEFAULT_SIM_TRAIN);
  /** D-88: bumped by the top-bar search button / `/` key to focus the Trains-tab search box. */
  const [trainSearchFocus, setTrainSearchFocus] = useState(0);
  // D-76 3B: chart hover → map halo; lookahead → pre-filled HYPOTHETICAL What-If.
  const [hoverSegId, setHoverSegId] = useState<string | null>(null);
  const [whatIfPreset, setWhatIfPreset] = useState<WhatIfPreset | null>(null);
  const [view, setView] = useState<"map" | "scoreboard">(() => (params.get("view") === "scoreboard" ? "scoreboard" : "map"));
  const [board, setBoard] = useState<
    | { state: "idle" | "loading" }
    | { state: "ok"; live: JuryScoreboardResponse | null; reason?: string }
  >({ state: "idle" });

  useEffect(() => {
    const ctl = new AbortController();
    const s = ctl.signal;
    checkHealth(s).then(setApiUp);
    fetchRailSegments(s)
      .then((r) => setSegmentsLoad({ state: "ok", ...r }))
      .catch((e) => !s.aborted && setSegmentsLoad({ state: "error", message: String(e) }));
    fetchGroundMotion(s)
      .then((r) => setHazLoad({ state: "ok", ...r }))
      .catch((e) => !s.aborted && setHazLoad({ state: "error", message: String(e) }));
    fetchCorridors(s)
      .then((r) => setCorridorsLoad({ state: "ok", ...r }))
      .catch((e) => !s.aborted && setCorridorsLoad({ state: "error", message: String(e) }));
    fetchBackdropMeta(s, "archive")
      .then((r) => setBackdropMeta(r.ok ? { state: "ok", data: r.data } : { state: "unavailable", reason: r.reason }))
      .catch(() => undefined);
    fetchNationalNetwork(s, "archive")
      .then((r) => setNetwork(r.ok ? { state: "ok", data: r.data } : { state: "unavailable", reason: r.reason }))
      .catch(() => undefined);
    fetchBackdropMeta(s, "recent")
      .then((r) => {
        if (!r.ok) setRecentBackdropMeta({ state: "unavailable", reason: r.reason });
        else if (r.data.acq_time_utc < RECENT_SNAPSHOT_CUTOFF_ISO)
          setRecentBackdropMeta({ state: "unavailable", reason: "backend does not serve ?snapshot=recent yet" });
        else setRecentBackdropMeta({ state: "ok", data: r.data });
      })
      .catch(() => undefined);
    fetchNationalNetwork(s, "recent")
      .then((r) => {
        if (!r.ok) setRecentNetwork({ state: "unavailable", reason: r.reason });
        else if (!isRecentNationalSnapshot(r.data))
          setRecentNetwork({ state: "unavailable", reason: "backend does not serve ?snapshot=recent yet" });
        else setRecentNetwork({ state: "ok", data: r.data });
      })
      .catch(() => undefined);
    fetchThermalSharpening(s)
      .then(setSharpening)
      .catch(() => undefined);
    fetchLiveConditions(s)
      .then((r) => !s.aborted && setLiveConditions(r))
      .catch(() => undefined);
    fetchLiveRailStress(s)
      .then((r) => !s.aborted && setLiveRail(r))
      .catch(() => undefined);
    return () => ctl.abort();
  }, []);

  const refreshLive = useCallback(() => {
    setLiveConditions({ state: "loading" });
    fetchLiveConditions()
      .then(setLiveConditions)
      .catch(() => setLiveConditions({ state: "offline", reason: "network unreachable" }));
    fetchLiveRailStress()
      .then(setLiveRail)
      .catch(() => setLiveRail({ state: "offline", reason: "network unreachable" }));
  }, []);

  useEffect(() => {
    const ctl = new AbortController();
    setHeatLoad({ state: "loading" });
    fetchHeatmap(passType, ctl.signal)
      .then((r) => {
        setHeatLoad({ state: "ok", ...r });
        // Default view per corridor is chosen by the reconcile effect below.
        const wanted = params.get("scene");
        const m300 = corridorScenes(r.data, DEFAULT_CORRIDOR);
        setSceneId(wanted && isValidView(wanted, m300) ? wanted : defaultViewForEpoch(DEFAULT_CORRIDOR, m300, epochRef.current));
      })
      .catch((e) => !ctl.signal.aborted && setHeatLoad({ state: "error", message: String(e) }));
    return () => ctl.abort();
  }, [passType, params]);

  useEffect(() => {
    const ctl = new AbortController();
    setTrainLoad({ state: "loading" });
    setTrainNotFound(null);
    fetchTrain(TRAIN_NUMBER, serviceDate, ctl.signal)
      .then((r) => setTrainLoad({ state: "ok", ...r }))
      .catch((e) => {
        if (ctl.signal.aborted) return;
        if (e instanceof NotFoundError) {
          setTrainNotFound(`${TRAIN_NUMBER} does not run on ${serviceDate}: ${e.message}`);
          setTrainLoad({ state: "ok", data: null, origin: "LIVE_API" });
        } else setTrainLoad({ state: "error", message: String(e) });
      });
    return () => ctl.abort();
  }, [serviceDate]);

  // --- derived -------------------------------------------------------------------------------
  const allSegments = ok(segmentsLoad)?.data ?? [];
  const segments = useMemo(() => allSegments.filter((s) => s.corridor_id === ANALYSIS_CORRIDOR), [allSegments]);
  const observations = ok(heatLoad)?.data ?? [];
  const analysisIds = useMemo(() => new Set(segments.map((s) => s.segment_id)), [segments]);
  // KPIs, hazards and the scoreboard stay on the frozen Summer 2024 archive (D-67: recent passes never move them).
  const analysisObs = useMemo(
    () => archiveObservations(observations).filter((o) => analysisIds.has(o.segment_id)),
    [observations, analysisIds],
  );
  const detail = ok(trainLoad)?.data ?? null;
  const schedule = detail?.schedule ?? null;

  const recentNationalAvailable = recentNetwork.state === "ok";
  useEffect(() => {
    if (!recentNationalAvailable && nationalSnapshot === "recent") setNationalSnapshot("archive");
  }, [recentNationalAvailable, nationalSnapshot]);
  const activeSnapshot: NationalSnapshot = nationalSnapshot === "recent" && recentNationalAvailable ? "recent" : "archive";
  epochRef.current = activeSnapshot;

  // D-58: every corridor has its own scenes; the selector only lists the active corridor's.
  const scenes = useMemo(() => corridorScenes(observations, activeCorridorId), [observations, activeCorridorId]);
  const m300Scenes = useMemo(() => corridorScenes(observations, DEFAULT_CORRIDOR), [observations]);
  const scene = scenes.find((s) => s.scene_id === sceneId) ?? null;
  /**
   * D-74: the epoch of the 100 m map follows the selected view (a recent pass picked while the recent
   * national snapshot is unavailable still paints the other corridors with recent passes), else the
   * national snapshot. A recent map never carries a July 2024 corridor.
   */
  const mapEpoch: NationalSnapshot = viewEpoch(sceneId, scenes) ?? activeSnapshot;
  /** Map + inspector observations: active corridor's view, other corridors on their epoch default. */
  const sceneObs = useMemo(
    () => mapIndex(observations, activeCorridorId, sceneId, mapEpoch),
    [observations, activeCorridorId, sceneId, mapEpoch],
  );
  const activeView = useMemo(
    () => summarizeView(viewIndex(observations, activeCorridorId, sceneId)),
    [observations, activeCorridorId, sceneId],
  );
  // Archive: unchanged (active corridor's view). Recent: one cool D-73 ramp over all three corridors.
  const corridorRamp = useMemo(
    () => corridorLstRamp((mapEpoch === "recent" ? sceneObs : viewIndex(observations, activeCorridorId, sceneId)).values()),
    [mapEpoch, sceneObs, observations, activeCorridorId, sceneId],
  );
  const activeSegments = useMemo(() => allSegments.filter((s) => s.corridor_id === activeCorridorId), [allSegments, activeCorridorId]);
  const observationsRef = useRef(observations);
  observationsRef.current = observations;

  // D-67 Today · Rail (MODELED). Live-only: when the model is offline the toggle is disabled and
  // the map falls back to the archived satellite view.
  const railAvailable = liveRailAvailable(liveRail);
  const railIndex = useMemo(() => liveRailIndex(liveRail), [liveRail]);
  useEffect(() => {
    if (!railAvailable && railMode === "RAIL_TODAY") setRailMode("SATELLITE");
  }, [railAvailable, railMode]);

  /** Switch the 100 m corridor; it opens on its own default view for the active epoch. */
  const activateCorridor = useCallback((c: CorridorId) => {
    setActiveCorridorId(c);
    setSceneId(defaultViewForEpoch(c, corridorScenes(observationsRef.current, c), epochRef.current));
  }, []);

  // A view that does not belong to the active corridor or epoch (pass, corridor or snapshot switch) resets.
  useEffect(() => {
    if (scenes.length && !isValidViewForEpoch(sceneId, scenes, activeSnapshot))
      setSceneId(defaultViewForEpoch(activeCorridorId, scenes, activeSnapshot));
  }, [scenes, sceneId, activeCorridorId, activeSnapshot]);

  // Clicking a 100 m segment of another corridor makes that corridor active.
  useEffect(() => {
    const c = selectedId?.replace(/_SEG_.*$/, "");
    if (isCorridorId(c) && c !== activeCorridorId) activateCorridor(c);
  }, [selectedId, activeCorridorId, activateCorridor]);

  const anchor = useMemo(() => (schedule ? anchorRange(schedule) : null), [schedule]);
  const anchorIds = useMemo(
    () => (schedule && anchor ? anchorSegments(schedule, anchor, segments) : new Set<string>()),
    [schedule, anchor, segments],
  );
  const anchorList = useMemo(() => [...anchorIds].sort(), [anchorIds]);

  const corridors = useMemo(
    () => corridorStatus(ok(corridorsLoad)?.data ?? [], allSegments),
    [corridorsLoad, allSegments],
  );
  const activeBackdropLoad = activeSnapshot === "recent" ? recentBackdropMeta : backdropMeta;
  const activeNetworkLoad = activeSnapshot === "recent" ? recentNetwork : network;
  const backdrop = useMemo(
    () =>
      activeBackdropLoad.state === "ok"
        ? { url: apiUrl(activeBackdropLoad.data.image_url), bounds: activeBackdropLoad.data.bounds_wgs84 }
        : null,
    [activeBackdropLoad],
  );
  const networkData = activeNetworkLoad.state === "ok" ? activeNetworkLoad.data : null;
  const natMeta = useMemo(() => networkMeta(networkData), [networkData]);
  const nationalRamp = useMemo(
    () =>
      activeSnapshot === "recent"
        ? buildNationalRamp(
            activeBackdropLoad.state === "ok" ? activeBackdropLoad.data.lst_min_c : natMeta.lst_min_c,
            activeBackdropLoad.state === "ok" ? activeBackdropLoad.data.lst_max_c : natMeta.lst_max_c,
          )
        : S3_RAMP,
    [activeSnapshot, activeBackdropLoad, natMeta.lst_min_c, natMeta.lst_max_c],
  );
  const recentShortDate = useMemo(() => {
    const iso = recentNetwork.state === "ok" ? networkMeta(recentNetwork.data).s3_acq_time_utc : null;
    if (!iso) return null;
    return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  }, [recentNetwork]);
  const networkKm = natMeta.approx_network_km;
  const macroIndex = useMemo(() => {
    const m = new Map<string, NationalFeature>();
    for (const f of networkData?.features ?? []) if (isMacroFeature(f)) m.set(f.properties.macro_id, f);
    return m;
  }, [networkData]);
  const hotspots = useMemo(() => topHotspots(networkData?.features ?? [], 5), [networkData]);
  const selectedMacro = selectedMacroId ? (macroIndex.get(selectedMacroId)?.properties ?? null) : null;

  const selected = allSegments.find((s) => s.segment_id === selectedId) ?? null;
  const sharedNeighborIds = useMemo(
    () => (selectedId ? sharedPixelNeighbors(sceneObs, selectedId) : []),
    [sceneObs, selectedId],
  );
  const linkedStops = useMemo(
    () => (schedule && selectedId ? schedule.stops.filter((s) => s.segment_id === selectedId) : []),
    [schedule, selectedId],
  );

  const overview = useMemo(() => {
    let sceneValid = 0,
      anchorValid = 0,
      anchorGray = 0;
    for (const s of activeSegments) {
      const st = thermalStatus(sceneObs.get(s.segment_id));
      if (st === "VALID") sceneValid += 1;
      if (anchorIds.has(s.segment_id)) {
        if (st === "VALID") anchorValid += 1;
        else anchorGray += 1;
      }
    }
    return { sceneValid, sceneTotal: activeSegments.length, anchorValid, anchorGray, anchorTotal: anchorIds.size };
  }, [activeSegments, sceneObs, anchorIds]);

  // Hazards: independent per-layer signals; filters only COUNT them (never average).
  // Live: P3's own per-segment signals (loaded lazily for the whole corridor the first
  // time the Hazards tab opens). Offline: identical D-48 rules computed from the fixtures.
  const segmentIds = useMemo(() => segments.map((s) => s.segment_id), [segments]);
  const segmentsReady = segmentsLoad.state === "ok" && heatLoad.state === "ok";
  const riskStarted = useRef(false);
  // D-76: the M300 lookahead and brief count independent signals too, so the open M300 corridor loads them.
  const wantRisk = tab === "hazards" || (view === "map" && mode === "MICRO" && activeCorridorId === ANALYSIS_CORRIDOR);
  useEffect(() => {
    if (!wantRisk || riskStarted.current || !segmentsReady) return;
    riskStarted.current = true;
    setRisk({ state: "loading" });
    const day = analysisObs.filter((o) => o.pass_type === "DAY");
    fetchCorridorRisk(segmentIds)
      .then((r) => {
        if (r.data) {
          const map = new Map([...r.data].map(([id, d]) => [id, d.signals]));
          const src = [...r.data.values()].some((d) => d.dataSource === "PROCESSED_PARQUET") ? "PROCESSED_PARQUET" : "DEMO_FIXTURE";
          setRisk({ state: "ok", map, origin: "LIVE_API", dataSource: src });
        } else {
          const map = new Map(
            segmentIds.map((id) => [
              id,
              computeSignals(
                FIXTURE_HAZARDS.filter((h) => h.segment_id === id),
                day.filter((o) => o.segment_id === id),
              ),
            ]),
          );
          setRisk({ state: "ok", map, origin: "OFFLINE_FIXTURE", dataSource: "DEMO_FIXTURE", reason: r.fallbackReason });
        }
      })
      .catch(() => {
        riskStarted.current = false;
        setRisk({ state: "idle" });
      });
  }, [wantRisk, segmentsReady, segmentIds, analysisObs]);

  const signalMap = risk.state === "ok" ? risk.map : null;
  const counted = useMemo(
    () => (signalMap ? segmentIds.map((id) => ({ id, c: countSignals(signalMap.get(id) ?? [], enabledLayers) })) : []),
    [signalMap, segmentIds, enabledLayers],
  );
  const filterCounts = useMemo(
    () =>
      Object.fromEntries(
        (Object.keys(FILTER_LABEL) as HazardFilter[]).map((f) => [f, counted.filter((x) => matchesFilter(x.c, f)).length]),
      ) as Record<HazardFilter, number>,
    [counted],
  );
  const matchingIds = useMemo(
    () => (hazardFilter ? counted.filter((x) => matchesFilter(x.c, hazardFilter)).map((x) => x.id) : []),
    [counted, hazardFilter],
  );
  const layerCoverage = useMemo(() => {
    const c = Object.fromEntries(LAYERS.map((l) => [l.id, 0])) as Record<LayerId, number>;
    if (signalMap) for (const list of signalMap.values()) for (const sg of list) if (sg.count > 0) c[sg.layer] += 1;
    return c;
  }, [signalMap]);
  const selectedSignals = selectedId && signalMap ? (signalMap.get(selectedId) ?? null) : null;

  // --- D-76 3B along-track profile + lookahead ahead of the corridor train ---------------------
  const railOnMicro = railMode === "RAIL_TODAY" && railAvailable && mode !== "MACRO";
  const profileRows = useMemo(
    () => buildProfile(activeSegments, sceneObs, railOnMicro ? railIndex : null),
    [activeSegments, sceneObs, railOnMicro, railIndex],
  );
  const profileIndex = useMemo(() => new Map(profileRows.map((r) => [r.segment_id, r])), [profileRows]);
  const orderedActive = useMemo(() => orderSegments(activeSegments), [activeSegments]);
  const activeIdSet = useMemo(() => new Set(activeSegments.map((s) => s.segment_id)), [activeSegments]);
  const laTrain = corridorTrain(fleet.trains, activeCorridorId, activeIdSet, trainSel.selectedKey, trainKey);
  const laSlice = useMemo(() => {
    if (!laTrain?.segment_id) return null;
    const idx = orderedActive.findIndex((s) => s.segment_id === laTrain.segment_id);
    if (idx < 0) return null;
    return aheadSlice(orderedActive, laTrain.segment_id, travelDirection(orderedActive, idx, laTrain.bearing_deg), laTrain.progress_m);
  }, [laTrain, orderedActive]);
  const corridorSignals = activeCorridorId === ANALYSIS_CORRIDOR ? signalMap : null;
  const signalsState = activeCorridorId !== ANALYSIS_CORRIDOR ? "unscreened" : signalMap ? "ok" : "loading";
  const laStats = useMemo(
    () => (laSlice ? lookaheadStats(laSlice, profileIndex, corridorSignals, enabledLayers) : null),
    [laSlice, profileIndex, corridorSignals, enabledLayers],
  );
  const capRequest = laTrain && laSlice && laStats ? capAheadRequest(laTrain.train_number, laSlice, laStats.railAtLeast46) : null;
  const towards = laSlice && orderedActive.length
    ? laSlice.direction === 1
      ? orderedActive[orderedActive.length - 1].to_station
      : orderedActive[0].from_station
    : "";
  const presetIds = tab === "simulate" && whatIfPreset ? whatIfPreset.req.restrictions.map((r) => r.segment_id) : [];

  // --- D-83 fleet filter + any-train simulator context ------------------------------------------
  const fleetCounts = useMemo(() => countFleet(fleet.trains), [fleet.trains]);
  const mapTrains = useMemo(
    () => filterFleet(fleet.trains, fleetFilter, { micro: mode !== "MACRO", activeCorridorId, keepKey: trainSel.selectedKey }),
    [fleet.trains, fleetFilter, mode, activeCorridorId, trainSel.selectedKey],
  );
  const simPosition = useMemo(() => {
    const same = fleet.trains.filter((t) => t.train_number === simTrain);
    return same.find((t) => trainKey(t) === trainSel.selectedKey) ?? same.find((t) => t.segment_id) ?? same[0] ?? null;
  }, [fleet.trains, simTrain, trainSel.selectedKey]);
  const simCorridorId = simPosition ? simPosition.corridor_id : flagshipCorridor(simTrain);
  const simStretches = useMemo<SimStretches>(() => {
    if (tab !== "simulate" || !simCorridorId) return { ahead: null, hot: null, profileRows: null };
    const segs = allSegments.filter((s) => s.corridor_id === simCorridorId);
    if (!segs.length) return { ahead: null, hot: null, profileRows: null };
    const ordered = orderSegments(segs);
    const rows = buildProfile(segs, sceneObs, railOnMicro ? railIndex : null);
    const rowMap = new Map(rows.map((r) => [r.segment_id, r]));
    let ahead = null;
    if (simPosition?.segment_id && simPosition.corridor_id === simCorridorId) {
      const idx = ordered.findIndex((s) => s.segment_id === simPosition.segment_id);
      const slice = idx < 0 ? null : aheadSlice(ordered, simPosition.segment_id, travelDirection(ordered, idx, simPosition.bearing_deg), simPosition.progress_m);
      ahead = slice ? toStretch(simCorridorId, slice.segments, rowMap) : null;
    }
    return { ahead, hot: hotStretch(simCorridorId, segs, rowMap), profileRows: rowMap };
  }, [tab, simCorridorId, allSegments, simPosition, sceneObs, railOnMicro, railIndex]);

  const grayAnchorIds = useMemo(
    () => anchorList.filter((id) => thermalStatus(sceneObs.get(id)) !== "VALID"),
    [anchorList, sceneObs],
  );
  const focusIds = story === 3 ? grayAnchorIds : tab === "hazards" && hazardFilter ? matchingIds : presetIds;

  // The scoreboard takes the full width for the jury; the drawer comes back on exit.
  const drawerBeforeBoard = useRef<boolean | null>(null);
  useEffect(() => {
    if (view === "scoreboard") {
      if (drawerBeforeBoard.current === null) drawerBeforeBoard.current = drawerOpen;
      setDrawerOpen(false);
    } else if (drawerBeforeBoard.current !== null) {
      setDrawerOpen(drawerBeforeBoard.current);
      drawerBeforeBoard.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  // Jury Scoreboard: P3's deterministic KPIs when available, else only honest local ones.
  const boardStarted = useRef(false);
  useEffect(() => {
    if (view !== "scoreboard" || boardStarted.current) return;
    boardStarted.current = true;
    setBoard({ state: "loading" });
    fetchScoreboard()
      .then((r) => setBoard(r.data ? { state: "ok", live: r.data } : { state: "ok", live: null, reason: r.fallbackReason }))
      .catch(() => {
        boardStarted.current = false;
        setBoard({ state: "idle" });
      });
  }, [view]);
  const local = useMemo(() => computeLocalKpis(segments, analysisObs), [segments, analysisObs]);
  const boardRows = useMemo(
    () => buildRows(board.state === "ok" ? board.live : null, local.kpis),
    [board, local],
  );

  // A collapsed drawer must not be reachable by keyboard or screen readers.
  const drawerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = drawerRef.current;
    if (!el) return;
    if (drawerOpen) el.removeAttribute("inert");
    else el.setAttribute("inert", "");
  }, [drawerOpen]);

  // --- actions -------------------------------------------------------------------------------
  const flash = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), 4200);
  }, []);

  const selectSegment = useCallback((id: string | null) => {
    setSelectedId(id);
    setSelectedMacroId(null);
    if (id) setDrawerOpen(true);
  }, []);

  /** Click on any national rail: open its macro card, dropping any stale 100 m selection. */
  const selectNational = useCallback((macroId: string | null) => {
    setSelectedMacroId(macroId);
    if (!macroId) return;
    setSelectedId(null);
    setView("map");
    setTab("inspect");
    setDrawerOpen(true);
  }, []);

  /**
   * D-74: `9 Jul 2024 ↔ Latest S3` switches the epoch of BOTH views: the active corridor moves to
   * its default view for that epoch, and a card selected in the other epoch closes, so a 44.7 °C
   * July 2024 card never sits next to a November map.
   */
  const switchEpoch = useCallback(
    (next: NationalSnapshot) => {
      if (next === "recent" && !recentNationalAvailable) return;
      setNationalSnapshot(next);
      if (next === "recent") setStory(null);
      if (next === activeSnapshot) return;
      setSceneId(defaultViewForEpoch(activeCorridorId, scenes, next));
      if (belongsToOtherEpoch(selectedId ? sceneObs.get(selectedId) : null, next)) setSelectedId(null);
      if (belongsToOtherEpoch(selectedMacro, next)) setSelectedMacroId(null);
    },
    [recentNationalAvailable, activeSnapshot, activeCorridorId, scenes, selectedId, sceneObs, selectedMacro],
  );

  /** Micro scene pick: a recent pass moves the national map to Latest S3, an archive scene back. */
  const selectScene = useCallback(
    (v: string | null) => {
      setSceneId(v);
      setStory(null);
      const next = epochForScenePick(v, scenes, activeSnapshot, recentNationalAvailable);
      if (next === activeSnapshot) return;
      setNationalSnapshot(next);
      if (belongsToOtherEpoch(selectedMacro, next)) setSelectedMacroId(null);
    },
    [scenes, activeSnapshot, recentNationalAvailable, selectedMacro],
  );

  /** Triage row: fly to the stretch (staying in the 1 km view) and open its card. */
  const flyToNational = useCallback(
    (macroId: string) => {
      const f = macroIndex.get(macroId);
      const b = f ? featureBounds(f) : null;
      selectNational(macroId);
      if (b) mapRef.current?.flyToBounds(b, { maxZoom: 8.2 });
    },
    [macroIndex, selectNational],
  );

  const focusSegment = useCallback(
    (segId: string) => {
      selectSegment(segId);
      setTab("inspect");
      mapRef.current?.flyToSegments(neighbourhood(segId, 2), { maxZoom: 13 });
    },
    [selectSegment],
  );

  /**
   * Train pin / HUD / D-88 search: fly to it, select its 100 m segment when on a deep corridor, open
   * its card. A dispatcher working in the `Trains` tab stays there (the Live Train Inspector shows it).
   */
  const selectTrain = useCallback(
    (t: NationalTrainPosition, stayOnTrains = false) => {
      setView("map");
      setStory(null);
      setShowTrains(true);
      trainSel.setSelectedKey(trainKey(t));
      setSimTrain(t.train_number);
      const seg = t.segment_id && allSegments.some((s) => s.segment_id === t.segment_id) ? t.segment_id : null;
      if (seg) selectSegment(seg);
      setTab((cur) => (stayOnTrains || cur === "route" ? "route" : seg ? "inspect" : cur));
      if (stayOnTrains) setDrawerOpen(true);
      mapRef.current?.flyToPoint([t.lon, t.lat], seg ? 12.5 : 8.2);
    },
    [allSegments, selectSegment, trainSel],
  );
  /** D-88: a search result → select, fly, keep the Trains tab (the Express filter keeps it via keepKey). */
  const pickTrain = useCallback((t: NationalTrainPosition) => selectTrain(t, true), [selectTrain]);
  const followTrain = useCallback(
    (t: NationalTrainPosition, on: boolean) => {
      if (!on) {
        trainSel.setFollowKey(null);
        return;
      }
      selectTrain(t, true);
      trainSel.setFollowKey(trainKey(t));
    },
    [selectTrain, trainSel],
  );
  /** D-88 → D-83: open Simulate with this train (HYPOTHETICAL scenario cap; no lookahead preset). */
  const simulateTrain = useCallback((t: NationalTrainPosition) => {
    setSimTrain(t.train_number);
    setWhatIfPreset(null);
    setStory(null);
    setTab("simulate");
    setDrawerOpen(true);
  }, []);
  /** D-88 top-bar search button / `/`: jump to the Trains tab with the search box focused. */
  const openTrainSearch = useCallback(() => {
    setTab("route");
    setDrawerOpen(true);
    setTrainSearchFocus((n) => n + 1);
  }, []);
  const selectedTrain = trainSel.selectedKey ? (fleet.trains.find((t) => trainKey(t) === trainSel.selectedKey) ?? null) : null;
  const segmentsById = useMemo(() => new Map(allSegments.map((s) => [s.segment_id, s])), [allSegments]);
  /**
   * D-88 Live Train Inspector: OBSERVED LST (GRAY < 50 %) + MODELED rail under the selected train.
   * The modeled rail follows the map's Satellite / Rail mode: scene-day weather next to the scene's
   * LST by default, today's weather only under `Today · Rail` (never a Dec value beside a Jul LST).
   */
  const selectedTrainThermal =
    tab === "route"
      ? trainThermalContext(selectedTrain, sceneObs, railMode === "RAIL_TODAY" && railAvailable ? railIndex : null, segmentsById)
      : null;

  // A bridged pin whose 120 s RAM TTL ran out is gone from the map: its card closes too.
  const expiredKey = trainSel.selectedKey && fleet.fleet && !selectedTrain ? trainSel.selectedKey : null;
  useEffect(() => {
    if (!expiredKey) return;
    trainSel.clear();
    flash(`${expiredKey.split("|")[0]} is no longer on the map (bridged pin expired after 120 s, or the train finished its run).`);
  }, [expiredKey, trainSel, flash]);

  /** D-76 lookahead → Simulate with the exact hot segments ahead pre-selected (HYPOTHETICAL). */
  const simulateCapAhead = useCallback(() => {
    if (!capRequest || !laTrain) return;
    setSimTrain(laTrain.train_number);
    setWhatIfPreset({ req: capRequest, context: `ahead of ${laTrain.train_number} towards ${towards}`, nonce: Date.now() });
    setStory(null);
    setTab("simulate");
    setDrawerOpen(true);
  }, [capRequest, laTrain, towards]);

  /** D-76 one-click print-ready inspection brief for the open corridor (offline, no network). */
  const exportBrief = useCallback(() => {
    const c = corridors.find((x) => x.corridor_id === activeCorridorId) ?? null;
    const segById = new Map(activeSegments.map((x) => [x.segment_id, x]));
    const rows = profileRows.map((r) => ({ ...r, officialCfrKm: segById.get(r.segment_id)?.official_cfr_km ?? null }));
    const laSeg = laTrain?.segment_id ? segById.get(laTrain.segment_id) : undefined;
    const generatedAtUtc = new Date().toISOString();
    const m300Date = activeCorridorId === ANALYSIS_CORRIDOR && schedule ? { train_number: TRAIN_NUMBER, service_date: schedule.trip_key.service_date } : null;
    const html = buildBriefHtml({
      generatedAtUtc,
      corridor: {
        id: activeCorridorId,
        name: c ? c.name.replace(/^Corridor \w+ \(|\)$/g, "") : activeCorridorId,
        lengthKm: profileRows.length ? profileRows[profileRows.length - 1].endKm - profileRows[0].startKm : 0,
        segmentCount: profileRows.length,
        anchorTrain: c?.anchor_train ?? null,
      },
      scene: { dates: activeView.dates, sceneIds: activeView.sceneIds, passType },
      trainDate: laTrain ? { train_number: laTrain.train_number, service_date: laTrain.service_date } : m300Date,
      train: laTrain
        ? {
            train_number: laTrain.train_number,
            origin: laTrain.origin,
            destination: laTrain.destination,
            service_date: laTrain.service_date,
            positionLabel: TRAIN_STYLE[laTrain.position_source].legend,
            provenance: laTrain.provenance,
            segment_id: laTrain.segment_id,
            km: laSeg ? trainKm(laSeg, laTrain.progress_m) : null,
          }
        : null,
      railSource: railOnMicro ? "TODAY_WEATHER" : "SCENE_WEATHER",
      priorities: rankPriorities(rows, corridorSignals, enabledLayers),
      signalsNote:
        activeCorridorId !== ANALYSIS_CORRIDOR
          ? "Independent hazard signals are screened on M300 only: the signals column reads 'not screened'."
          : !corridorSignals
            ? "Hazard signals were still loading at export time: the signals column reads 'not screened'."
            : risk.state === "ok" && risk.origin === "OFFLINE_FIXTURE"
              ? "Hazard signals were computed offline from the DEMO_FIXTURE rows."
              : null,
      lookahead: laSlice && laStats ? { slice: laSlice, stats: laStats, whatIf: capRequest ? localWhatIf(capRequest) : null } : null,
    });
    const how = openBrief(html, briefFilename(activeCorridorId, generatedAtUtc));
    flash(how === "opened" ? "Inspection brief opened in a new tab: use Print / Save as PDF there." : "Pop-up blocked: the inspection brief was downloaded as an HTML file.");
  }, [corridors, activeCorridorId, activeSegments, profileRows, laTrain, schedule, activeView, passType, railOnMicro, corridorSignals, enabledLayers, risk, laSlice, laStats, capRequest, flash]);

  /** From a macro card down to the 100 m corridor: nearest M300 segment, or Brazi–Buftea. */
  const deepInspect = useCallback(
    (macroId: string) => {
      const f = macroIndex.get(macroId);
      const b = f ? featureBounds(f) : null;
      if (f?.properties.deep_corridor_id === ANALYSIS_CORRIDOR && b && segments.length) {
        const [cx, cy] = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
        const k = Math.cos((cy * Math.PI) / 180);
        let best: string | null = null;
        let bestD = Infinity;
        for (const sg of segments) {
          const d = ((sg.center_lon - cx) * k) ** 2 + (sg.center_lat - cy) ** 2;
          if (d < bestD) {
            bestD = d;
            best = sg.segment_id;
          }
        }
        if (best) {
          setStory(null);
          focusSegment(best);
          return;
        }
      }
      setSelectedMacroId(null);
      setStory(null);
      mapRef.current?.flyToSegments(anchorList, { maxZoom: 12.5 });
    },
    [macroIndex, segments, focusSegment, anchorList],
  );

  const selectCorridor = useCallback(
    (c: CorridorCatalogEntry & { loadedSegments: number }) => {
      setStory(null);
      setView("map");
      if (c.loadedSegments === 0) {
        mapRef.current?.flyToBounds(c.bounds_wgs84, { maxZoom: 8.2 });
        flash(`${c.corridor_id}: 100 m Landsat 9 segments arrive with P2 Step 2B. Showing the 1 km national view meanwhile.`);
        return;
      }
      if (isCorridorId(c.corridor_id)) activateCorridor(c.corridor_id);
      setSelectedId(null);
      setSelectedMacroId(null);
      setTab("inspect");
      setDrawerOpen(true);
      // Land inside the 100 m view, on the line itself.
      mapRef.current?.flyToPoint(corridorFocus(c.corridor_id, c.bounds_wgs84, allSegments), CORRIDOR_OPEN_MIN_ZOOM + 0.2);
    },
    [flash, activateCorridor, allSegments],
  );

  const runStory = useCallback(
    (id: StoryId) => {
      setStory(id);
      if (id === SCOREBOARD_STORY) {
        setView("scoreboard");
        return;
      }
      setView("map");
      setDrawerOpen(true);
      setHazardFilter(null);
      // Stories 2-4 are M300 stories; the overview keeps whatever corridor is active.
      if (id !== 1 && activeCorridorId !== DEFAULT_CORRIDOR) activateCorridor(DEFAULT_CORRIDOR);
      // Stories 2-4 tell the archived satellite heatwave: the map shows OBSERVED Landsat 9.
      if (id !== 1) setRailMode("SATELLITE");
      // D-74: stories 2–4 are the Summer 2024 heatwave, cloud and landslide demos: archive epoch.
      if (id !== 1) setNationalSnapshot("archive");
      const has = (segId: string) => segments.some((s) => s.segment_id === segId);
      if (id !== 1) setSelectedMacroId(null);
      if (id === 1) {
        // Rails-first: the 1 km raster stays as the user left it (off by default).
        setSelectedId(null);
        setSelectedMacroId(null);
        setTab("inspect");
        mapRef.current?.fitRomania();
        if (network.state === "unavailable") flash(`National rail heat layer unavailable: ${network.reason}`);
      } else if (id === 2) {
        if (passType !== "DAY") setPassType("DAY");
        setSceneId(pickScene(m300Scenes, CLEAR_SCENE_ID, "clearest"));
        const target = has(HEATWAVE_SEGMENT_ID) ? HEATWAVE_SEGMENT_ID : (anchorList[0] ?? null);
        setSelectedId(target);
        setTab("inspect");
        mapRef.current?.flyToSegments(anchorList.length ? anchorList : [], { maxZoom: 12.5 });
      } else if (id === 3) {
        if (passType !== "DAY") setPassType("DAY");
        const cloudy = pickScene(m300Scenes, CLOUDY_SCENE_ID, "cloudiest");
        setSceneId(cloudy);
        const cloudyObs = indexScene(observations, cloudy);
        const gray = anchorList.find((sid) => thermalStatus(cloudyObs.get(sid)) === "INSUFFICIENT") ?? null;
        setSelectedId(gray);
        setTab("inspect");
        mapRef.current?.flyToSegments(anchorList, { maxZoom: 12.5 });
        if (!gray) flash("No GRAY (< 50 %) segment on Brazi–Buftea in the loaded scenes.");
      } else {
        if (passType !== "DAY") setPassType("DAY");
        setSceneId(pickScene(m300Scenes, CLEAR_SCENE_ID, "clearest"));
        setTab("hazards");
        if (has(LANDSLIDE_SEGMENT_ID)) {
          setSelectedId(LANDSLIDE_SEGMENT_ID);
          mapRef.current?.flyToSegments(neighbourhood(LANDSLIDE_SEGMENT_ID, 6), { maxZoom: 13 });
        } else {
          setSelectedId(null);
          mapRef.current?.flyToPoint(LANDSLIDE_POINT, 12);
          flash("Predeal–Timișu de Sus segments are not in the offline fixtures.");
        }
      }
    },
    [segments, m300Scenes, observations, anchorList, passType, flash, network, activeCorridorId, activateCorridor],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("input, select, textarea") || t.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (["1", "2", "3", "4", "5"].includes(e.key)) runStory(Number(e.key) as StoryId);
      else if (e.key === "/") {
        e.preventDefault();
        openTrainSearch();
      } else if (e.key === "Escape") {
        if (view === "scoreboard") {
          setView("map");
          setStory(null);
          return;
        }
        setSelectedId(null);
        setSelectedMacroId(null);
        setStory(null);
        setHazardFilter(null);
        trainSel.clear();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [runStory, view, trainSel, openTrainSearch]);

  /** D-83 enterprise navigation: National Map · M300 · M800 · M500 · Metrics & Audit. */
  const goNational = useCallback(() => {
    setStory(null);
    setView("map");
    setSelectedId(null);
    setSelectedMacroId(null);
    setTab("inspect");
    mapRef.current?.fitRomania();
  }, []);
  const goCorridor = useCallback(
    (id: CorridorId) => {
      const c = corridors.find((x) => x.corridor_id === id);
      if (c) selectCorridor(c);
    },
    [corridors, selectCorridor],
  );
  const goMetrics = useCallback(() => {
    setStory(null);
    setView("scoreboard");
  }, []);

  const changeRole = (r: StaffRole) => {
    setApiRole(r);
    setRoleState(getRole());
  };

  // --- source status ----------------------------------------------------------------------------
  const resources = [
    ["Segments", segmentsLoad],
    ["Thermal", heatLoad],
    ["Timetable", trainLoad],
    ["Hazards", hazLoad],
  ] as const;
  const origins = resources.map(([, l]) => (l.state === "ok" ? l.origin : l.state));
  const allLive = origins.every((o) => o === "LIVE_API");
  const anyLoading = origins.includes("loading");
  const allOffline = origins.every((o) => o === "OFFLINE_FIXTURE" || o === "error");
  const statusLabel = anyLoading ? "Connecting…" : allLive ? "Live · :8001" : allOffline ? "Offline fixtures" : "Partly offline";
  const statusTone = anyLoading ? "loading" : allLive ? "live" : allOffline ? "offline" : "partial";
  const liveLayers: [string, LiveOnly<unknown> | SharpeningLoad][] = [
    ["1 km heat map", backdropMeta],
    ["Rail network", network],
    ["Neural sharpening", sharpening],
  ];

  const loading = segmentsLoad.state === "loading" || heatLoad.state === "loading";
  const macro = mode === "MACRO";
  /** Today · Rail colours the 100 m view only; the Macro view is always the 1 km satellite layer. */
  const railToday = railMode === "RAIL_TODAY" && railAvailable && !macro;
  const pill = railToday ? liveRailPill(activeCorridorId) : { ...scalePill(mode, activeCorridorId), provenance: "OBSERVED" as const };
  const laSeg = laTrain?.segment_id ? activeSegments.find((x) => x.segment_id === laTrain.segment_id) : undefined;
  const deck =
    !macro && profileRows.length ? (
      <>
        <CorridorProfileChart
          corridorId={activeCorridorId}
          rows={profileRows}
          railSource={railOnMicro ? "TODAY_WEATHER" : "SCENE_WEATHER"}
          selectedId={selectedId}
          train={
            laTrain && laSeg
              ? { label: laTrain.train_number, km: trainKm(laSeg, laTrain.progress_m), color: TRAIN_STYLE[laTrain.position_source].color, provenance: laTrain.provenance }
              : null
          }
          window={laSlice ? [laSlice.fromKm, laSlice.toKm] : null}
          onHover={setHoverSegId}
          onSelect={focusSegment}
        />
        {laTrain && laSlice && laStats ? (
          <TrainLookahead
            train={laTrain}
            slice={laSlice}
            stats={laStats}
            towards={towards}
            railToday={railOnMicro}
            signalsState={signalsState}
            hotCount={capRequest?.restrictions.length ?? 0}
            onSimulate={capRequest ? simulateCapAhead : null}
            onFocusSegment={focusSegment}
          />
        ) : (
          <p className="muted small la-empty">
            No train with a known position on {activeCorridorId} right now, so there is no lookahead.
            {fleet.origin === "OFFLINE_FIXTURE" ? " Offline: press 10:15 Peak on the map to replay the Demo Day snapshot." : ""}
          </p>
        )}
      </>
    ) : null;
  const archiveList = archiveScenes(scenes);
  const recentList = recentScenes(scenes);
  const sceneLabel = (s: (typeof scenes)[number]) => `${s.acq_time_utc.slice(0, 10)} · ${s.scene_id.slice(10, 16)} · ${s.valid}/${s.total} clear`;
  const pillDate = railToday && liveRail.state === "ok"
    ? `model run ${formatUtc(liveRail.data.fetched_at_utc)}`
    : macro
    ? natMeta.s3_acq_time_utc
      ? formatUtc(natMeta.s3_acq_time_utc)
      : backdropMeta.state === "ok"
        ? formatUtc(backdropMeta.data.acq_time_utc)
        : null
    : scene
      ? formatUtc(scene.acq_time_utc)
      : sceneId === UNION_VIEW && activeView.dates.length
        ? `${activeView.dates.join(" + ")} · ${activeView.sceneIds.length} scenes`
        : null;

  const navNational = view === "map" && macro;

  return (
    <div className="app">
      {/* ---------------------------------------------------------------- command bar */}
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">ORTE</span>
          <span className="brand-name">Rail Ops Console</span>
        </div>

        <nav className="nav" aria-label="Primary">
          <button
            type="button"
            className={`nav-btn ${navNational ? "on" : ""}`}
            aria-current={navNational ? "page" : undefined}
            onClick={goNational}
            title="All Romania: 12,126 km of rail on the 1 km Sentinel-3 heat layer"
          >
            National Map
          </button>
          <span className="nav-sep" aria-hidden="true" />
          {NAV_CORRIDORS.map((id) => {
            const on = view === "map" && !macro && activeCorridorId === id;
            const c = corridors.find((x) => x.corridor_id === id);
            return (
              <button
                key={id}
                type="button"
                className={`nav-btn nav-corridor ${on ? "on" : ""}`}
                aria-current={on ? "page" : undefined}
                disabled={!c}
                onClick={() => goCorridor(id)}
                title={c ? `${c.name} · 100 m Landsat 9 corridor` : `${id} loading`}
              >
                {id}
              </button>
            );
          })}
          <span className="nav-sep" aria-hidden="true" />
          <button
            type="button"
            className={`nav-btn ${view === "scoreboard" ? "on" : ""}`}
            aria-current={view === "scoreboard" ? "page" : undefined}
            onClick={goMetrics}
            title="14-KPI verification scoreboard with methodology notes"
          >
            Metrics &amp; Audit
          </button>
        </nav>

        <div className="topbar-right">
          <Popover
            className="cases"
            buttonClass="cases-btn"
            role="menu"
            ariaLabel="Case studies"
            title="Demo Day case studies (keys 1–5, Esc resets)"
            label={
              <>
                Case Studies
                {story !== null && <kbd className="cases-on">{story}</kbd>}
                <span className="caret" aria-hidden="true" />
              </>
            }
          >
            {(close) => (
              <ul className="cases-list">
                {STORIES.map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      role="menuitem"
                      className={`case-item ${story === s.id ? "on" : ""}`}
                      aria-keyshortcuts={String(s.id)}
                      aria-current={story === s.id ? "step" : undefined}
                      onClick={() => {
                        close();
                        runStory(s.id);
                      }}
                    >
                      <kbd className="story-n">{s.id}</kbd>
                      <span className="case-text">
                        <span className="case-label">{s.menu}</span>
                        <span className="case-hint">{s.hint}</span>
                      </span>
                    </button>
                  </li>
                ))}
                <li className="cases-foot muted small">
                  Keys <kbd>1</kbd>–<kbd>5</kbd> jump straight to a case · <kbd>Esc</kbd> resets
                </li>
              </ul>
            )}
          </Popover>
          <FleetHud
            state={fleet}
            onJump={selectTrain}
            onSearch={openTrainSearch}
            filter={fleetFilter}
            onFilter={setFleetFilter}
            counts={fleetCounts}
            mode={trainMode}
            time={trainTime}
            onMode={setTrainMode}
            onTime={setTrainTime}
          />
          <details className="status-menu">
            <summary className={`status status-${statusTone}`}>
              <span className="dot" aria-hidden="true" />
              {statusLabel}
            </summary>
            <div className="menu" role="group" aria-label="Data sources">
              <div className="menu-title">Data sources</div>
              <div className="menu-row">
                <span>internal_api</span>
                <b className={apiUp ? "t-live" : "t-off"}>{apiUp === null ? "checking…" : apiUp ? "online :8001" : "unreachable"}</b>
              </div>
              {resources.map(([name, l]) => (
                <div className="menu-row" key={name}>
                  <span>{name}</span>
                  <b className={l.state === "ok" && l.origin === "LIVE_API" ? "t-live" : "t-off"}>
                    {l.state === "loading" ? "loading…" : l.state === "error" ? "error" : l.origin === "LIVE_API" ? "Live API" : "Offline fixture"}
                  </b>
                  {l.state === "ok" && l.fallbackReason && <small>{l.fallbackReason}</small>}
                </div>
              ))}
              {liveLayers.map(([name, l]) => (
                <div className="menu-row" key={name}>
                  <span>{name}</span>
                  <b className={l.state === "ok" ? "t-live" : "t-off"}>
                    {l.state === "loading" ? "loading…" : l.state === "ok" ? "Live API" : "Not available"}
                  </b>
                  {l.state === "unavailable" && <small>{l.reason} · no offline substitute</small>}
                </div>
              ))}
              <div className="menu-row">
                <span>Train fleet</span>
                <b className={fleet.origin === "LIVE_API" ? "t-live" : "t-off"}>
                  {fleet.origin === null ? "loading…" : fleet.origin === "LIVE_API" ? "Live API" : "Offline fixture"}
                </b>
                {fleet.fallbackReason && <small>{fleet.fallbackReason}</small>}
              </div>
              <div className="menu-row">
                <span>Live weather &amp; seismic</span>
                <b className={liveConditions.state === "ok" && liveConditions.data.live_status !== "OFFLINE" ? "t-live" : "t-off"}>
                  {liveConditions.state === "loading"
                    ? "connecting…"
                    : liveConditions.state === "ok"
                      ? liveConditions.data.live_status
                      : "Offline"}
                </b>
                {liveConditions.state === "offline" && <small>{liveConditions.reason} · archive unaffected</small>}
              </div>
              <div className="menu-row">
                <span>Today · rail model</span>
                <b className={railAvailable ? "t-live" : "t-off"}>
                  {liveRail.state === "loading" ? "connecting…" : railAvailable ? "LIVE · MODELED" : "Offline"}
                </b>
                {liveRail.state === "offline" && <small>{liveRail.reason} · archive unaffected</small>}
                {liveRail.state === "ok" && !railAvailable && <small>{liveRail.data.offline_note ?? "live model offline"} · archive unaffected</small>}
              </div>
            </div>
          </details>

          <label className="role" title="Staff role sent to the API (demo tokens need OFFLINE_DEMO_MODE=true on internal_api)">
            <span>Role</span>
            <select value={role} onChange={(e) => changeRole(e.target.value as StaffRole)}>
              <option value="viewer">viewer</option>
              <option value="analyst">analyst</option>
              <option value="admin">admin</option>
              {CUSTOM_TOKEN_AVAILABLE && <option value="custom">custom JWT</option>}
            </select>
          </label>

          <button
            type="button"
            className="icon-btn"
            aria-pressed={drawerOpen}
            aria-label={drawerOpen ? "Hide inspector" : "Show inspector"}
            title={drawerOpen ? "Hide inspector" : "Show inspector"}
            onClick={() => setDrawerOpen((v) => !v)}
          >
            <IconPanel open={drawerOpen} />
          </button>
        </div>
      </header>

      {/* ---------------------------------------------------------------- workspace */}
      <div className={`workspace ${drawerOpen ? "" : "drawer-closed"}`}>
        <div className="map-area">
          {segmentsLoad.state === "error" ? (
            <div className="map-error">Could not load segments: {segmentsLoad.message}</div>
          ) : (
            <ThermalMap
              ref={mapRef}
              segments={allSegments}
              sceneObs={sceneObs}
              liveRail={railToday ? railIndex : null}
              stops={schedule?.stops ?? []}
              anchorSegmentIds={anchorIds}
              selectedSegmentId={selectedId}
              sharedNeighborIds={sharedNeighborIds}
              focusIds={focusIds}
              basemap={basemap}
              nationalNetwork={networkData}
              nationalMedianC={natMeta.national_rail_median_lst_c}
              nationalRamp={nationalRamp}
              corridorRamp={corridorRamp}
              selectedMacroId={selectedMacroId}
              onSelectNational={selectNational}
              backdrop={backdrop}
              showBackdrop={showBackdrop}
              corridors={corridors}
              activeCorridorId={activeCorridorId}
              onSelectCorridor={selectCorridor}
              onScaleMode={setMode}
              startNational={!deepLinked}
              rightInset={0}
              fitReady={segmentsLoad.state === "ok" && trainLoad.state !== "loading"}
              onSelectSegment={selectSegment}
              hoverSegmentId={hoverSegId}
              trains={mapTrains}
              trainTtl={fleet.ttl}
              showTrains={showTrains}
              selectedTrainKey={trainSel.selectedKey}
              followTrainKey={trainSel.followKey}
              onSelectTrain={selectTrain}
              onFollowCancel={() => trainSel.setFollowKey(null)}
            />
          )}
          {loading && <div className="map-loading" role="status">Loading corridor…</div>}

          {/* Scale & provenance: what resolution and what kind of evidence you are looking at. */}
          {view === "map" && (
            <div className={`scale-pill scale-${mode.toLowerCase()}${railToday ? " scale-modeled" : ""}`} role="status" aria-live="polite">
              <span className="sp-scale">{pill.scale}</span>
              <span className="sp-sensor">{pill.sensor}</span>
              <span className="sp-where">{pill.where}</span>
              <Prov tag={pill.provenance} />
              {pillDate && <span className="sp-date num">{pillDate}</span>}
            </div>
          )}

          {view === "map" && showTrains && selectedTrain && !(tab === "route" && drawerOpen) && (
            <TrainCard
              train={selectedTrain}
              ttl={fleet.ttl.get(trainKey(selectedTrain)) ?? null}
              follow={trainSel.followKey === trainKey(selectedTrain)}
              onFollow={(v) => trainSel.setFollowKey(v ? trainKey(selectedTrain) : null)}
              onClose={trainSel.clear}
              onInspectSegment={
                selectedTrain.segment_id && allSegments.some((x) => x.segment_id === selectedTrain.segment_id) ? focusSegment : undefined
              }
            />
          )}

          {view === "scoreboard" && (
            <Scoreboard
              loading={board.state !== "ok" || loading}
              rows={boardRows}
              live={board.state === "ok" && board.live !== null}
              generatedAt={board.state === "ok" && board.live ? board.live.generated_at_utc : null}
              fallbackReason={board.state === "ok" ? board.reason : undefined}
              ctx={local.ctx}
              scenarios={board.state === "ok" && board.live ? board.live.scenario_breakdown : undefined}
              sharpening={sharpening}
              onClose={() => {
                setView("map");
                setStory(null);
              }}
            />
          )}
          {toast && (
            <div className="toast" role="status">
              {toast}
            </div>
          )}

          {view === "map" && (
            <div className="map-layers">
              <Popover
                buttonClass="layers-btn"
                ariaLabel="Map layers"
                title="Trains, fleet filter, time of day and base layers"
                label={
                  <>
                    <IconLayers />
                    Layers
                    <span className="caret" aria-hidden="true" />
                  </>
                }
              >
                {() => (
                  <div className="layers-pop">
                    <TrainsPill
                      show={showTrains}
                      onShow={setShowTrains}
                      mode={trainMode}
                      time={trainTime}
                      onMode={setTrainMode}
                      onTime={setTrainTime}
                      state={fleet}
                      filter={fleetFilter}
                      onFilter={setFleetFilter}
                      counts={fleetCounts}
                      shown={mapTrains.length}
                    />
                    <section className="layers-sec" aria-label="Base layers">
                      {macro && (
                        <label className="pill-toggle" title={backdrop ? "Raw 1 km Sentinel-3 LST raster under the rails (cloud cells stay transparent)" : "1 km raster not available"}>
                          <input
                            type="checkbox"
                            checked={showBackdrop}
                            disabled={!backdrop}
                            onChange={(e) => setShowBackdrop(e.target.checked)}
                          />
                          1 km S3 satellite field
                        </label>
                      )}
                      <label className="pill-toggle" title="Online OpenStreetMap tiles. Keep off for airplane-mode demos.">
                        <input type="checkbox" checked={basemap} onChange={(e) => setBasemap(e.target.checked)} />
                        Online basemap
                      </label>
                    </section>
                    {!macro && (
                      <section className="layers-sec layers-jump" aria-label="Jump to">
                        <span className="layers-k">Jump to</span>
                        <button type="button" className="pill-btn" onClick={() => mapRef.current?.flyToSegments(activeSegments.map((x) => x.segment_id))}>
                          Whole {activeCorridorId}
                        </button>
                        {activeCorridorId === ANALYSIS_CORRIDOR && (
                          <button type="button" className="pill-btn" onClick={() => mapRef.current?.flyToSegments(anchorList, { maxZoom: 12.5 })}>
                            Brazi–Buftea
                          </button>
                        )}
                        <button type="button" className="pill-btn" onClick={() => mapRef.current?.fitRomania()}>
                          Romania
                        </button>
                      </section>
                    )}
                  </div>
                )}
              </Popover>
            </div>
          )}

          {view === "map" && (
            <div className="overlay-bl">
              <div className="pill map-bar">
                {macro ? (
                  <div className="seg seg-mode" role="radiogroup" aria-label="National Sentinel-3 snapshot">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={activeSnapshot === "archive"}
                      className={activeSnapshot === "archive" ? "on" : ""}
                      onClick={() => switchEpoch("archive")}
                      title="Frozen 9 July 2024 summer heatwave Sentinel-3 1 km pass (OBSERVED)"
                    >
                      9 Jul 2024
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={activeSnapshot === "recent"}
                      aria-disabled={!recentNationalAvailable}
                      className={activeSnapshot === "recent" ? "on" : ""}
                      onClick={() => switchEpoch("recent")}
                      title={
                        recentNationalAvailable
                          ? `Daily-pulled latest Sentinel-3 1 km pass${recentShortDate ? ` (${recentShortDate})` : ""} (OBSERVED)`
                          : RECENT_S3_UNAVAILABLE_HINT
                      }
                    >
                      Latest S3{recentShortDate ? ` · ${recentShortDate}` : ""}
                    </button>
                  </div>
                ) : (
                  <>
                  <div className="seg seg-mode" role="radiogroup" aria-label="What colours the corridor">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={!railToday}
                      className={!railToday ? "on" : ""}
                      onClick={() => setRailMode("SATELLITE")}
                      title="Archived Landsat 9 corridor surface temperature (OBSERVED)"
                    >
                      Satellite <span className="seg-prov prov-obs">OBSERVED</span>
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={railToday}
                      aria-disabled={!railAvailable}
                      className={railToday ? "on" : ""}
                      onClick={() => {
                        if (!railAvailable) return;
                        setRailMode("RAIL_TODAY");
                        setStory(null);
                      }}
                      title={railAvailable ? "Today's modeled rail steel temperature from live weather (MODELED)" : RAIL_TODAY_OFFLINE_HINT}
                    >
                      Today · Rail <span className="seg-prov prov-mod">MODELED</span>
                    </button>
                  </div>
                  {!railToday && (
                    <>
                      <div className="seg" role="radiogroup" aria-label="Satellite pass">
                        {(["DAY", "NIGHT"] as PassType[]).map((pt) => (
                          <button
                            key={pt}
                            type="button"
                            role="radio"
                            aria-checked={passType === pt}
                            className={passType === pt ? "on" : ""}
                            onClick={() => setPassType(pt)}
                          >
                            {pt === "DAY" ? "Day" : "Night"}
                          </button>
                        ))}
                      </div>
                      <select
                        className="scene-select"
                        value={sceneId ?? ""}
                        onChange={(e) => selectScene(e.target.value || null)}
                        disabled={!scenes.length}
                        aria-label={`Landsat 9 scene for ${activeCorridorId}`}
                        title={sceneId === UNION_VIEW ? activeView.sceneIds.join("\n") : scene?.scene_id}
                      >
                        {!scenes.length && <option value="">No {passType.toLowerCase()} scenes</option>}
                        {recentList.length ? (
                          <>
                            <optgroup label="Summer 2024 heatwave archive">
                              {archiveList.length > 1 && (
                                <option value={UNION_VIEW}>
                                  {unionLabel(scenes, summarizeView(viewIndex(observations, activeCorridorId, UNION_VIEW)))}
                                </option>
                              )}
                              {archiveList.map((s) => (
                                <option key={s.scene_id} value={s.scene_id}>
                                  {sceneLabel(s)}
                                </option>
                              ))}
                            </optgroup>
                            <optgroup label="Recent · daily pull">
                              {recentList.map((s) => (
                                <option key={s.scene_id} value={s.scene_id}>
                                  {sceneLabel(s)}
                                </option>
                              ))}
                            </optgroup>
                          </>
                        ) : (
                          <>
                            {archiveList.length > 1 && (
                              <option value={UNION_VIEW}>
                                {unionLabel(scenes, summarizeView(viewIndex(observations, activeCorridorId, UNION_VIEW)))}
                              </option>
                            )}
                            {scenes.map((s) => (
                              <option key={s.scene_id} value={s.scene_id}>
                                {sceneLabel(s)}
                              </option>
                            ))}
                          </>
                        )}
                      </select>
                    </>
                  )}
                  </>
                )}
                {macro ? (
                  <div className="map-legend" aria-label="Map legend">
                    <span className="lg-title">
                      Railway surface °C · 1 km <Prov tag="OBSERVED" />
                    </span>
                    <span className="lg-ramp-wrap">
                      <span className="lg-ramp" style={{ background: rampGradient(nationalRamp) }} />
                      <span className="lg-ticks num">
                        <span>≤{nationalRamp[0][0]}</span>
                        <span>{Math.round(nationalRamp[2][0])}</span>
                        <span>≥{nationalRamp[nationalRamp.length - 1][0]}</span>
                      </span>
                    </span>
                    <span className="lg-item lg-gray" title="< 50 % clear sky: no value is shown or guessed">
                      <span className="lg-dash" style={{ color: INSUFFICIENT_GRAY }} aria-hidden="true" />
                      {INSUFFICIENT_LABEL} <span className="lg-opt">(&lt; 50 % clear)</span>
                    </span>
                    <Info label="About the national rail heat layer">
                      Every railway in Romania, cut into ~4 km stretches and coloured by the 1 km native Sentinel-3 SLSTR land
                      surface temperature of its corridor (9 July 2024 day pass). It is the ground surface around the track, not
                      measured steel rail temperature. Stretches under &lt; 50 % clear sky are GRAY and dashed: no value is
                      shown or guessed. Hover any line for its reading; click it to inspect. Turn on the 1 km S3 satellite field
                      to see the raw raster underneath (cloud cells stay transparent). Zoom past 8.5 for 100 m Landsat 9.
                    </Info>
                  </div>
                ) : railToday ? (
                  <div className="map-legend" aria-label="Map legend">
                    <span className="lg-title">
                      {LIVE_RAIL_LEGEND_TITLE} <Prov tag="MODELED" />
                    </span>
                    {LIVE_RAIL_LEGEND.map((l) => (
                      <span className="lg-item" key={l.key}>
                        <span className="lg-swatch" style={{ background: l.background }} aria-hidden="true" />
                        <span className="num">{l.label}</span>
                      </span>
                    ))}
                    <span className="lg-item lg-opt">live Open-Meteo · never satellite LST</span>
                    <Info label="About today's modeled rail map">{LIVE_RAIL_NOTE}</Info>
                  </div>
                ) : (
                  <div className="map-legend" aria-label="Map legend">
                    <span className="lg-title">
                      Corridor surface °C · 100 m <Prov tag="OBSERVED" />
                    </span>
                    <span className="lg-ramp-wrap">
                      <span className="lg-ramp" style={{ background: rampGradient(corridorRamp) }} />
                      <span className="lg-ticks num">
                        <span>≤{Math.round(corridorRamp[0][0])}</span>
                        <span>{Math.round(corridorRamp[2][0])}</span>
                        <span>≥{Math.round(corridorRamp[corridorRamp.length - 1][0])}</span>
                      </span>
                    </span>
                    <span className="lg-item lg-gray" title="< 50 % clear sky: no value is shown or guessed">
                      <span className="lg-dash" style={{ color: INSUFFICIENT_GRAY }} aria-hidden="true" />
                      {INSUFFICIENT_LABEL} <span className="lg-opt">(&lt; 50 % clear)</span>
                    </span>
                    <span className="lg-item">
                      <span className="lg-halo lg-shared" aria-hidden="true" />
                      Shares a 100 m pixel
                    </span>
                    {focusIds.length > 0 && (
                      <span className="lg-item">
                        <span className="lg-halo lg-focus" aria-hidden="true" />
                        {story === 3 ? "GRAY on Brazi–Buftea" : hazardFilter ? FILTER_LABEL[hazardFilter] : "Focus"}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* ---------------------------------------------------------------- inspector drawer */}
        <aside className="drawer" aria-label="Inspector" ref={drawerRef}>
          <div className="tabs" role="tablist" aria-label="Inspector views">
            {TABS.map((t) => (
              <button
                key={t.id}
                id={`tab-${t.id}`}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                aria-controls="drawer-panel"
                className={tab === t.id ? "on" : ""}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="drawer-body" role="tabpanel" id="drawer-panel" aria-labelledby={`tab-${tab}`}>
            {tab === "inspect" && (
              <InspectTab
                loading={loading}
                macro={macro}
                segment={selected}
                obs={selected ? sceneObs.get(selected.segment_id) : undefined}
                scene={scene}
                activeCorridor={corridors.find((c) => c.corridor_id === activeCorridorId) ?? null}
                viewSummary={activeView}
                unionView={sceneId === UNION_VIEW}
                schedule={schedule}
                linkedStops={linkedStops}
                sharedNeighborIds={sharedNeighborIds}
                tNeutral={tNeutral}
                onTNeutral={setTNeutral}
                onSelectSegment={selectSegment}
                onFocusSegment={focusSegment}
                overview={overview}
                sharpening={sharpening}
                backdropMeta={activeBackdropLoad.state === "ok" ? activeBackdropLoad.data : null}
                backdropReason={activeBackdropLoad.state === "unavailable" ? activeBackdropLoad.reason : null}
                networkLines={networkData?.features.length ?? null}
                networkKm={networkKm}
                corridors={corridors}
                onSelectCorridor={selectCorridor}
                onRunStory={runStory}
                nationalSelected={selectedMacro}
                natMeta={natMeta}
                nationalRamp={nationalRamp}
                corridorRamp={corridorRamp}
                hotspots={hotspots}
                onPickNational={flyToNational}
                onClearNational={() => setSelectedMacroId(null)}
                onDeepInspect={deepInspect}
                liveConditions={liveConditions}
                onRefreshLive={refreshLive}
                liveRail={
                  railToday && selected
                    ? { row: railIndex.get(selected.segment_id) ?? null, anchors: liveRail.state === "ok" ? liveRail.data.sampled_anchor_count : 0 }
                    : null
                }
                liveRailSummary={
                  railToday && liveRail.state === "ok"
                    ? { s: summarizeLiveRail(railIndex, activeCorridorId), fetchedAt: liveRail.data.fetched_at_utc }
                    : null
                }
                deck={deck}
                onExportBrief={!macro && profileRows.length ? exportBrief : null}
              />
            )}
            {tab === "simulate" && (
              <SimulateTab
                role={role}
                trains={fleet.trains}
                simTrain={simTrain}
                onSimTrain={setSimTrain}
                simPosition={simPosition}
                simCorridorId={simCorridorId}
                stretches={simStretches}
                customSegmentId={selectedId ?? (simCorridorId === ANALYSIS_CORRIDOR ? anchorList[0] : null) ?? "CUSTOM_STRETCH"}
                preset={whatIfPreset}
                onClearPreset={() => setWhatIfPreset(null)}
              />
            )}
            {tab === "hazards" && (
              <HazardsTab
                loading={risk.state !== "ok"}
                live={risk.state === "ok" && risk.origin === "LIVE_API"}
                dataSource={risk.state === "ok" ? risk.dataSource : ok(hazLoad)?.data.dataSource ?? "DEMO_FIXTURE"}
                fallbackReason={risk.state === "ok" ? risk.reason : undefined}
                egmsCorridorCount={ok(hazLoad)?.data.rows.length ?? 0}
                enabled={enabledLayers}
                onToggleLayer={(id) =>
                  setEnabledLayers((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))
                }
                filter={hazardFilter}
                onFilter={(f) => {
                  setHazardFilter(f);
                  if (story === 3) setStory(null);
                }}
                filterCounts={filterCounts}
                matchingIds={matchingIds}
                layerCoverage={layerCoverage}
                totalSegments={segments.length}
                selectedSegmentId={selectedId}
                selectedRoute={selected ? `${selected.from_station} → ${selected.to_station}` : null}
                signals={selectedSignals}
                onSelectSegment={focusSegment}
              />
            )}
            {tab === "route" && (
              <RouteTab
                loading={trainLoad.state === "loading"}
                detail={detail}
                origin={ok(trainLoad)?.origin ?? null}
                fallbackReason={ok(trainLoad)?.fallbackReason}
                notFound={trainNotFound}
                serviceDate={serviceDate}
                onServiceDate={setServiceDate}
                anchor={anchor}
                selectedSegmentId={selectedId}
                onStop={focusSegment}
                corridors={corridors}
                fleetTrains={fleet.trains}
                fleetAtLabel={`${fleet.fleet?.at_local ?? "—"}${fleet.origin && fleet.origin !== "LIVE_API" ? " · offline fixture" : ""}`}
                selectedTrain={selectedTrain}
                selectedTtl={selectedTrain ? (fleet.ttl.get(trainKey(selectedTrain)) ?? null) : null}
                following={selectedTrain !== null && trainSel.followKey === trainKey(selectedTrain)}
                thermal={selectedTrainThermal}
                onPickTrain={pickTrain}
                onFollowTrain={followTrain}
                onSimulateTrain={simulateTrain}
                onInspectSegment={focusSegment}
                onCloseTrain={trainSel.clear}
                searchFocus={trainSearchFocus}
              />
            )}
          </div>

          <details className="drawer-foot">
            <summary>
              <span className="foot-text">Inspection priority screening · not an operational order</span>
              <span className="foot-more">Why</span>
            </summary>
            <div className="foot-body">
              <p>
                CFR's ≥ 50 °C summer heat measure (24 June 2025) is not an absolute buckling threshold: the AGIFER
                investigation at Sîrca–Podu Iloaiei (29 June 2022) found buckling at 46 °C after recent track works.
                Any automated operational speed restriction requires a formal EU Regulation 402/2013 (CSM-RA) safety
                assessment. Simulator outputs are a hypothetical scenario cap, never an order.
              </p>
              <p>
                Satellite LST is corridor surface temperature: two rail heads fill about 0.14 % of a 100 m native Landsat 9
                pixel (delivered on a 30 m grid). Sentinel-3 cells are 1 km native.
              </p>
              <p className="credits">
                Landsat 9 C2 L2SP courtesy of the U.S. Geological Survey · Sentinel-3 SLSTR, Sentinel-2 & Copernicus DEM ©
                European Union (Copernicus) · Timetable: CFR Călători via data.gov.ro (OGL-ROU-1.0) · Track geometry &
                basemap © OpenStreetMap contributors (ODbL) · Meteorology: ERA5-Land / Open-Meteo (CC BY 4.0) · Copernicus
                EGMS © European Union.
              </p>
              <div className="muted">
                Local AIM Space VHR views are not part of this build. Any local VHR view must show the Section 13 credit
                and is never served from <code>public/</code>.
                <Info label="Section 13 credit">
                  "Data © AIM Space, provided for educational use in the ROSPIN Satellite Data Processing Masterclass
                  2026" plus the sensor credit.
                </Info>
              </div>
            </div>
          </details>
        </aside>
      </div>
    </div>
  );
}
