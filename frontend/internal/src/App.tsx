import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CUSTOM_TOKEN_AVAILABLE,
  NotFoundError,
  checkHealth,
  fetchCorridorRisk,
  fetchGroundMotion,
  fetchHeatmap,
  fetchRailSegments,
  fetchScoreboard,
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
import { InspectTab } from "./components/InspectTab";
import { RouteTab } from "./components/RouteTab";
import { Scoreboard } from "./components/Scoreboard";
import { SimulateTab } from "./components/SimulateTab";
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
import { T_NEUTRAL_DEFAULT_C } from "./lib/physics";
import { buildRows, computeLocalKpis } from "./lib/scoreboard";
import { anchorRange, anchorSegments } from "./lib/schedule";
import {
  CLEAR_SCENE_ID,
  CLOUDY_SCENE_ID,
  HEATWAVE_SEGMENT_ID,
  LANDSLIDE_POINT,
  LANDSLIDE_SEGMENT_ID,
  STORIES,
  neighbourhood,
  pickScene,
  type StoryId,
} from "./lib/story";
import {
  INSUFFICIENT_GRAY,
  INSUFFICIENT_LABEL,
  LST_RAMP,
  defaultSceneId,
  indexScene,
  sharedPixelNeighbors,
  summarizeScenes,
  thermalStatus,
} from "./lib/thermal";
import type {
  HazardObservation,
  InternalTrainDetail,
  JuryScoreboardResponse,
  PassType,
  RailSegment,
  SegmentThermalObservation,
} from "./types/contracts";

/** Overnight IRN 473 departing 2026-12-11 passes Brazi–Buftea on Demo Day morning (Dec 12). */
const DEFAULT_SERVICE_DATE = "2026-12-11";
const TRAIN_NUMBER = "IRN 473";

type Tab = "inspect" | "simulate" | "hazards" | "route";
const TABS: { id: Tab; label: string }[] = [
  { id: "inspect", label: "Inspect" },
  { id: "simulate", label: "Simulate" },
  { id: "hazards", label: "Hazards" },
  { id: "route", label: "IRN 473" },
];

type Load<T> = { state: "loading" } | ({ state: "ok" } & Sourced<T>) | { state: "error"; message: string };
const ok = <T,>(l: Load<T>) => (l.state === "ok" ? l : null);

export function App() {
  const mapRef = useRef<ThermalMapHandle | null>(null);
  const params = useMemo(() => new URLSearchParams(window.location.search), []);

  // --- data --------------------------------------------------------------------------------
  const [apiUp, setApiUp] = useState<boolean | null>(null);
  const [segmentsLoad, setSegmentsLoad] = useState<Load<RailSegment[]>>({ state: "loading" });
  const [heatLoad, setHeatLoad] = useState<Load<SegmentThermalObservation[]>>({ state: "loading" });
  const [trainLoad, setTrainLoad] = useState<Load<InternalTrainDetail | null>>({ state: "loading" });
  const [hazLoad, setHazLoad] = useState<Load<{ rows: HazardObservation[]; dataSource: HazardDataSource }>>({ state: "loading" });
  const [risk, setRisk] = useState<
    | { state: "idle" | "loading" }
    | { state: "ok"; map: Map<string, LayerSignal[]>; origin: DataOrigin; dataSource: HazardDataSource; reason?: string }
  >({ state: "idle" });
  const [trainNotFound, setTrainNotFound] = useState<string | null>(null);

  // --- ui state -------------------------------------------------------------------------------
  const [tab, setTab] = useState<Tab>(() => (params.get("tab") as Tab) || "inspect");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [passType, setPassType] = useState<PassType>("DAY");
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [serviceDate, setServiceDate] = useState(DEFAULT_SERVICE_DATE);
  const [selectedId, setSelectedId] = useState<string | null>(() => params.get("segment"));
  const [basemap, setBasemap] = useState(false); // airplane-mode safe default
  const [role, setRoleState] = useState<StaffRole>(getRole());
  const [story, setStory] = useState<StoryId | null>(() => (params.get("view") === "scoreboard" ? 4 : null));
  const [toast, setToast] = useState<string | null>(null);
  const [tNeutral, setTNeutral] = useState(T_NEUTRAL_DEFAULT_C);
  const [enabledLayers, setEnabledLayers] = useState<LayerId[]>(LAYERS.map((l) => l.id));
  const [hazardFilter, setHazardFilter] = useState<HazardFilter | null>(null);
  const [view, setView] = useState<"map" | "scoreboard">(() => (params.get("view") === "scoreboard" ? "scoreboard" : "map"));
  const [board, setBoard] = useState<
    | { state: "idle" | "loading" }
    | { state: "ok"; live: JuryScoreboardResponse | null; reason?: string }
  >({ state: "idle" });

  useEffect(() => {
    const ctl = new AbortController();
    checkHealth(ctl.signal).then(setApiUp);
    fetchRailSegments(ctl.signal)
      .then((r) => setSegmentsLoad({ state: "ok", ...r }))
      .catch((e) => !ctl.signal.aborted && setSegmentsLoad({ state: "error", message: String(e) }));
    fetchGroundMotion(ctl.signal)
      .then((r) => setHazLoad({ state: "ok", ...r }))
      .catch((e) => !ctl.signal.aborted && setHazLoad({ state: "error", message: String(e) }));
    return () => ctl.abort();
  }, []);

  useEffect(() => {
    const ctl = new AbortController();
    setHeatLoad({ state: "loading" });
    fetchHeatmap(passType, ctl.signal)
      .then((r) => {
        setHeatLoad({ state: "ok", ...r });
        const scenes = summarizeScenes(r.data);
        const wanted = params.get("scene");
        setSceneId(wanted && scenes.some((s) => s.scene_id === wanted) ? wanted : defaultSceneId(scenes));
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
  const segments = ok(segmentsLoad)?.data ?? [];
  const observations = ok(heatLoad)?.data ?? [];
  const detail = ok(trainLoad)?.data ?? null;
  const schedule = detail?.schedule ?? null;

  const scenes = useMemo(() => summarizeScenes(observations), [observations]);
  const scene = scenes.find((s) => s.scene_id === sceneId) ?? null;
  const sceneObs = useMemo(() => indexScene(observations, sceneId), [observations, sceneId]);

  const anchor = useMemo(() => (schedule ? anchorRange(schedule) : null), [schedule]);
  const anchorIds = useMemo(
    () => (schedule && anchor ? anchorSegments(schedule, anchor, segments) : new Set<string>()),
    [schedule, anchor, segments],
  );
  const anchorList = useMemo(() => [...anchorIds].sort(), [anchorIds]);
  const anchorKm = useMemo(() => {
    const list = segments.filter((s) => anchorIds.has(s.segment_id));
    return list.length ? list.reduce((a, s) => a + (s.geom_dist_end_m - s.geom_dist_start_m), 0) / 1000 : null;
  }, [segments, anchorIds]);

  const selected = segments.find((s) => s.segment_id === selectedId) ?? null;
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
    for (const s of segments) {
      const st = thermalStatus(sceneObs.get(s.segment_id));
      if (st === "VALID") sceneValid += 1;
      if (anchorIds.has(s.segment_id)) {
        if (st === "VALID") anchorValid += 1;
        else anchorGray += 1;
      }
    }
    return { sceneValid, sceneTotal: segments.length, anchorValid, anchorGray, anchorTotal: anchorIds.size };
  }, [segments, sceneObs, anchorIds]);

  // Hazards: independent per-layer signals; filters only COUNT them (never average).
  // Live: P3's own per-segment signals (loaded lazily for the whole corridor the first
  // time the Hazards tab opens). Offline: identical rules computed from the fixtures.
  const segmentIds = useMemo(() => segments.map((s) => s.segment_id), [segments]);
  const segmentsReady = segmentsLoad.state === "ok" && heatLoad.state === "ok";
  // Started once per session; deliberately not aborted on re-render (setting "loading"
  // would otherwise cancel the batch it just started).
  const riskStarted = useRef(false);
  useEffect(() => {
    if (tab !== "hazards" || riskStarted.current || !segmentsReady) return;
    riskStarted.current = true;
    setRisk({ state: "loading" });
    const day = observations.filter((o) => o.pass_type === "DAY");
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
  }, [tab, segmentsReady, segmentIds, observations]);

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

  const grayAnchorIds = useMemo(
    () => anchorList.filter((id) => thermalStatus(sceneObs.get(id)) !== "VALID"),
    [anchorList, sceneObs],
  );
  const focusIds = story === 2 ? grayAnchorIds : tab === "hazards" && hazardFilter ? matchingIds : [];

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
  const local = useMemo(() => computeLocalKpis(segments, observations), [segments, observations]);
  const boardRows = useMemo(
    () => buildRows(board.state === "ok" ? board.live : null, local.kpis),
    [board, local],
  );

  // --- actions -------------------------------------------------------------------------------
  const flash = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), 4200);
  }, []);

  const selectSegment = useCallback((id: string | null) => {
    setSelectedId(id);
    if (id) setDrawerOpen(true);
  }, []);

  const flyToStop = useCallback(
    (segId: string) => {
      selectSegment(segId);
      setTab("inspect");
      mapRef.current?.flyToSegments(neighbourhood(segId, 2), { maxZoom: 13 });
    },
    [selectSegment],
  );

  const runStory = useCallback(
    (id: StoryId) => {
      setStory(id);
      if (id === 4) {
        setView("scoreboard");
        return;
      }
      setView("map");
      setDrawerOpen(true);
      setHazardFilter(null);
      const has = (segId: string) => segments.some((s) => s.segment_id === segId);
      if (id === 1) {
        if (passType !== "DAY") setPassType("DAY");
        setSceneId(pickScene(scenes, CLEAR_SCENE_ID, "clearest"));
        const target = has(HEATWAVE_SEGMENT_ID) ? HEATWAVE_SEGMENT_ID : (anchorList[0] ?? null);
        setSelectedId(target);
        setTab("inspect");
        mapRef.current?.flyToSegments(anchorList.length ? anchorList : [], { maxZoom: 12.5 });
      } else if (id === 2) {
        if (passType !== "DAY") setPassType("DAY");
        const cloudy = pickScene(scenes, CLOUDY_SCENE_ID, "cloudiest");
        setSceneId(cloudy);
        const cloudyObs = indexScene(observations, cloudy);
        const gray = anchorList.find((sid) => thermalStatus(cloudyObs.get(sid)) === "INSUFFICIENT") ?? null;
        setSelectedId(gray);
        setTab("inspect");
        mapRef.current?.flyToSegments(anchorList, { maxZoom: 12.5 });
        if (!gray) flash("No GRAY (< 50 %) segment on Brazi–Buftea in the loaded scenes.");
      } else {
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
    [segments, scenes, observations, anchorList, passType, flash],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("input, select, textarea") || t.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (["1", "2", "3", "4"].includes(e.key)) runStory(Number(e.key) as StoryId);
      else if (e.key === "Escape") {
        if (view === "scoreboard") {
          setView("map");
          setStory(null);
          return;
        }
        setSelectedId(null);
        setStory(null);
        setHazardFilter(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [runStory, view]);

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
  const statusLabel = anyLoading ? "Connecting…" : allLive ? "Live :8001" : allOffline ? "Offline fixtures" : "Partly offline";
  const statusTone = anyLoading ? "loading" : allLive ? "live" : allOffline ? "offline" : "partial";

  const loading = segmentsLoad.state === "loading" || heatLoad.state === "loading";

  return (
    <div className="app">
      {/* ---------------------------------------------------------------- command bar */}
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">ORTE</span>
          <span className="brand-name">Ops Console</span>
          <span className="zone">Zone 1</span>
        </div>

        <nav className="stories" aria-label="Guided story presets">
          {STORIES.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`story ${story === s.id ? "on" : ""}`}
              onClick={() => runStory(s.id)}
              title={`${s.hint} (key ${s.id})`}
              aria-keyshortcuts={String(s.id)}
            >
              <span className="story-n">{s.id}</span>
              {s.label}
            </button>
          ))}
        </nav>

        <div className="topbar-right">
          <details className="status-menu">
            <summary className={`status status-${statusTone}`} title="Data sources">
              <span className="dot" aria-hidden="true" />
              {statusLabel}
            </summary>
            <div className="menu">
              <div className="menu-title">Data sources</div>
              <div className="menu-row">
                <span>internal_api</span>
                <b>{apiUp === null ? "checking…" : apiUp ? "online :8001" : "unreachable"}</b>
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
            </div>
          </details>

          <label className="role" title="Staff role used for API calls (demo tokens need OFFLINE_DEMO_MODE=true on internal_api)">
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
            className="icon-btn drawer-toggle"
            aria-pressed={drawerOpen}
            onClick={() => setDrawerOpen((v) => !v)}
            title={drawerOpen ? "Collapse inspector" : "Open inspector"}
          >
            {drawerOpen ? "⇥" : "⇤"}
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
              segments={segments}
              sceneObs={sceneObs}
              stops={schedule?.stops ?? []}
              anchorSegmentIds={anchorIds}
              selectedSegmentId={selectedId}
              sharedNeighborIds={sharedNeighborIds}
              focusIds={focusIds}
              basemap={basemap}
              rightInset={0}
              fitReady={segmentsLoad.state === "ok" && trainLoad.state !== "loading"}
              onSelectSegment={selectSegment}
            />
          )}
          {loading && <div className="map-loading">Loading corridor…</div>}
          {view === "scoreboard" && (
            <Scoreboard
              loading={board.state !== "ok" || loading}
              rows={boardRows}
              live={board.state === "ok" && board.live !== null}
              generatedAt={board.state === "ok" && board.live ? board.live.generated_at_utc : null}
              fallbackReason={board.state === "ok" ? board.reason : undefined}
              ctx={local.ctx}
              scenarios={board.state === "ok" && board.live ? board.live.scenario_breakdown : undefined}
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

          <div className="overlay-bl">
            <div className="pill scene-pill">
              <div className="seg" role="radiogroup" aria-label="Pass type">
                {(["DAY", "NIGHT"] as PassType[]).map((pt) => (
                  <button key={pt} type="button" role="radio" aria-checked={passType === pt} className={passType === pt ? "on" : ""} onClick={() => setPassType(pt)}>
                    {pt}
                  </button>
                ))}
              </div>
              <select
                className="scene-select num"
                value={sceneId ?? ""}
                onChange={(e) => {
                  setSceneId(e.target.value || null);
                  setStory(null);
                }}
                disabled={!scenes.length}
                aria-label="Satellite scene"
                title={scene?.scene_id}
              >
                {!scenes.length && <option value="">No {passType} scenes</option>}
                {scenes.map((s) => (
                  <option key={s.scene_id} value={s.scene_id}>
                    {s.acq_time_utc.slice(0, 10)} · {s.valid}/{s.total} valid
                  </option>
                ))}
              </select>
              <span className="pill-sep" />
              <button type="button" className="pill-btn" onClick={() => mapRef.current?.flyToSegments(anchorList, { maxZoom: 12.5 })}>
                Brazi–Buftea
              </button>
              <button type="button" className="pill-btn" onClick={() => mapRef.current?.flyToSegments([])}>
                Full M300
              </button>
              <span className="pill-sep" />
              <label className="pill-toggle" title="Online OpenStreetMap raster tiles (keep off for airplane-mode demos)">
                <input type="checkbox" checked={basemap} onChange={(e) => setBasemap(e.target.checked)} />
                Basemap
              </label>
            </div>

            <div className="pill legend-pill" aria-label="Map legend">
              <span className="lg-title">
                Corridor LST °C <Prov tag="OBSERVED" />
              </span>
              <span className="lg-ramp-wrap">
                <span
                  className="lg-ramp"
                  style={{
                    background: `linear-gradient(90deg, ${LST_RAMP.map(([t, c]) => `${c} ${((t - LST_RAMP[0][0]) / (LST_RAMP[LST_RAMP.length - 1][0] - LST_RAMP[0][0])) * 100}%`).join(", ")})`,
                  }}
                />
                <span className="lg-ticks num">
                  <span>≤{LST_RAMP[0][0]}</span>
                  <span>{LST_RAMP[2][0]}</span>
                  <span>≥{LST_RAMP[LST_RAMP.length - 1][0]}</span>
                </span>
              </span>
              <span className="lg-item">
                <span className="lg-dash" style={{ color: INSUFFICIENT_GRAY }} />
                {INSUFFICIENT_LABEL} &lt; 50 %
              </span>
              <span className="lg-item">
                <span className="lg-halo lg-shared" />
                Shared pixel
              </span>
              {focusIds.length > 0 && (
                <span className="lg-item">
                  <span className="lg-halo lg-focus" />
                  {story === 2 ? "GRAY on Brazi–Buftea" : hazardFilter ? FILTER_LABEL[hazardFilter] : "Focus"}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* ---------------------------------------------------------------- inspector drawer */}
        <aside className="drawer" aria-label="Inspector" aria-hidden={!drawerOpen}>
          <div className="tabs" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={tab === t.id ? "on" : ""}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="drawer-body" role="tabpanel">
            {tab === "inspect" && (
              <InspectTab
                loading={loading}
                segment={selected}
                obs={selected ? sceneObs.get(selected.segment_id) : undefined}
                scene={scene}
                schedule={schedule}
                linkedStops={linkedStops}
                sharedNeighborIds={sharedNeighborIds}
                tNeutral={tNeutral}
                onTNeutral={setTNeutral}
                onSelectSegment={selectSegment}
                overview={overview}
              />
            )}
            {tab === "simulate" && (
              <SimulateTab role={role} selectedSegmentId={selectedId} anchorKm={anchorKm} anchorFirstSegmentId={anchorList[0] ?? null} />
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
                  if (story === 2) setStory(null);
                }}
                filterCounts={filterCounts}
                matchingIds={matchingIds}
                layerCoverage={layerCoverage}
                totalSegments={segments.length}
                selectedSegmentId={selectedId}
                signals={selectedSignals}
                onSelectSegment={selectSegment}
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
                onStop={flyToStop}
              />
            )}
          </div>

          <details className="drawer-foot">
            <summary>
              <span>Inspection priority screening only · not an operational order</span>
              <span className="foot-more">Notes</span>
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
                pixel (delivered on a 30 m grid).
              </p>
              <p className="credits">
                Landsat 9 C2 L2SP courtesy of the U.S. Geological Survey · Timetable: CFR Călători via data.gov.ro
                (OGL-ROU-1.0) · Track geometry & basemap © OpenStreetMap contributors (ODbL) · Meteorology: ERA5-Land /
                Open-Meteo (CC BY 4.0) · Copernicus EGMS / Sentinel data © European Union.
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
