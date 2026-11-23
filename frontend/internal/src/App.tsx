import { useCallback, useEffect, useMemo, useState } from "react";
import {
  NotFoundError,
  checkHealth,
  fetchHeatmap,
  fetchRailSegments,
  fetchTrain,
  type DataOrigin,
  type Sourced,
} from "./api/client";
import { DataOriginBadge, ProvenanceBadge } from "./components/Badges";
import { SafetyFootnote } from "./components/Footnotes";
import { ProvenanceKey, ThermalLegend } from "./components/Legend";
import { SchedulePanel } from "./components/SchedulePanel";
import { SegmentDetail } from "./components/SegmentDetail";
import { ThermalMap } from "./components/ThermalMap";
import { addDays, anchorRange, anchorSegments, formatUtc, stopDayOffset } from "./lib/schedule";
import {
  SENSOR_LABEL,
  defaultSceneId,
  formatThermalResolution,
  indexScene,
  sharedPixelNeighbors,
  summarizeScenes,
  thermalStatus,
} from "./lib/thermal";
import type {
  InternalTrainDetail,
  PassType,
  RailSegment,
  SegmentThermalObservation,
} from "./types/contracts";

/** Overnight IRN 473 departing 2026-12-11 passes Brazi–Buftea on Demo Day morning (Dec 12). */
const DEFAULT_SERVICE_DATE = "2026-12-11";
const TRAIN_NUMBER = "IRN 473";

type Load<T> = { state: "loading" } | ({ state: "ok" } & Sourced<T>) | { state: "error"; message: string };

function originOf<T>(l: Load<T>): DataOrigin | "LOADING" | "ERROR" {
  return l.state === "ok" ? l.origin : l.state === "loading" ? "LOADING" : "ERROR";
}

export function App() {
  const [apiUp, setApiUp] = useState<boolean | null>(null);
  const [segmentsLoad, setSegmentsLoad] = useState<Load<RailSegment[]>>({ state: "loading" });
  const [heatLoad, setHeatLoad] = useState<Load<SegmentThermalObservation[]>>({ state: "loading" });
  const [trainLoad, setTrainLoad] = useState<Load<InternalTrainDetail | null>>({ state: "loading" });
  const [trainNotFound, setTrainNotFound] = useState<string | null>(null);

  const [passType, setPassType] = useState<PassType>("DAY");
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [serviceDate, setServiceDate] = useState(DEFAULT_SERVICE_DATE);
  // `?segment=M300_SEG_116` deep link (Demo Day bookmarks).
  const [selectedId, setSelectedId] = useState<string | null>(
    () => new URLSearchParams(window.location.search).get("segment"),
  );

  // --- loading ------------------------------------------------------------------
  useEffect(() => {
    const ctl = new AbortController();
    checkHealth(ctl.signal).then(setApiUp);
    fetchRailSegments(ctl.signal)
      .then((r) => setSegmentsLoad({ state: "ok", ...r }))
      .catch((e) => !ctl.signal.aborted && setSegmentsLoad({ state: "error", message: String(e) }));
    return () => ctl.abort();
  }, []);

  useEffect(() => {
    const ctl = new AbortController();
    setHeatLoad({ state: "loading" });
    fetchHeatmap(passType, ctl.signal)
      .then((r) => {
        setHeatLoad({ state: "ok", ...r });
        // `?scene=<scene_id>` deep link (e.g. the cloud-occluded GRAY scene), else clearest scene.
        const scenesNow = summarizeScenes(r.data);
        const wanted = new URLSearchParams(window.location.search).get("scene");
        setSceneId(
          wanted && scenesNow.some((s) => s.scene_id === wanted) ? wanted : defaultSceneId(scenesNow),
        );
      })
      .catch((e) => !ctl.signal.aborted && setHeatLoad({ state: "error", message: String(e) }));
    return () => ctl.abort();
  }, [passType]);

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

  // --- derived state ---------------------------------------------------------------
  const segments = segmentsLoad.state === "ok" ? segmentsLoad.data : [];
  const observations = heatLoad.state === "ok" ? heatLoad.data : [];
  const detail = trainLoad.state === "ok" ? trainLoad.data : null;
  const schedule = detail?.schedule ?? null;

  const scenes = useMemo(() => summarizeScenes(observations), [observations]);
  const scene = scenes.find((s) => s.scene_id === sceneId) ?? null;
  const sceneObs = useMemo(() => indexScene(observations, sceneId), [observations, sceneId]);

  const anchor = useMemo(() => (schedule ? anchorRange(schedule) : null), [schedule]);
  const anchorSegmentIds = useMemo(
    () => (schedule && anchor ? anchorSegments(schedule, anchor, segments) : new Set<string>()),
    [schedule, anchor, segments],
  );

  const selectedSegment = segments.find((s) => s.segment_id === selectedId) ?? null;
  const sharedNeighborIds = useMemo(
    () => (selectedId ? sharedPixelNeighbors(sceneObs, selectedId) : []),
    [sceneObs, selectedId],
  );
  const linkedStops = useMemo(
    () => (schedule && selectedId ? schedule.stops.filter((s) => s.segment_id === selectedId) : []),
    [schedule, selectedId],
  );

  const anchorStats = useMemo(() => {
    let valid = 0,
      gray = 0;
    for (const id of anchorSegmentIds) {
      const o = sceneObs.get(id);
      if (!o) continue;
      if (thermalStatus(o) === "VALID") valid += 1;
      else gray += 1;
    }
    return { valid, gray, total: anchorSegmentIds.size };
  }, [anchorSegmentIds, sceneObs]);

  const braziStop = schedule && anchor ? schedule.stops[anchor[0]] : null;
  const selectSegment = useCallback((id: string | null) => setSelectedId(id), []);

  // --- render -------------------------------------------------------------------------
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">ORTE</span>
          <div>
            <h1>Staff Dashboard: Corridor M300 thermal screening</h1>
            <p>Zone 1 · internal staff only · Brazi – Buftea anchor · {TRAIN_NUMBER}</p>
          </div>
        </div>
        <div className="status">
          <span className={`origin ${apiUp ? "origin-live_api" : apiUp === false ? "origin-offline_fixture" : "origin-loading"}`}>
            <span className="origin-dot" aria-hidden="true" />
            <span className="origin-label">internal_api</span>
            <span className="origin-text">{apiUp === null ? "checking…" : apiUp ? ":8001 online" : "offline"}</span>
          </span>
          <DataOriginBadge label="Segments" origin={originOf(segmentsLoad)} reason={segmentsLoad.state === "ok" ? segmentsLoad.fallbackReason : undefined} />
          <DataOriginBadge label="Thermal" origin={originOf(heatLoad)} reason={heatLoad.state === "ok" ? heatLoad.fallbackReason : undefined} />
          <DataOriginBadge label="Timetable" origin={originOf(trainLoad)} reason={trainLoad.state === "ok" ? trainLoad.fallbackReason : undefined} />
        </div>
      </header>

      <div className="controls">
        <div className="seg-control" role="radiogroup" aria-label="Pass type">
          {(["DAY", "NIGHT"] as PassType[]).map((p) => (
            <button key={p} type="button" role="radio" aria-checked={passType === p} className={passType === p ? "on" : ""} onClick={() => setPassType(p)}>
              {p}
            </button>
          ))}
        </div>
        <label className="field inline">
          <span>Satellite scene</span>
          <select value={sceneId ?? ""} onChange={(e) => setSceneId(e.target.value || null)} disabled={!scenes.length}>
            {!scenes.length && <option value="">No {passType} scenes</option>}
            {scenes.map((s) => (
              <option key={s.scene_id} value={s.scene_id}>
                {s.acq_time_utc.slice(0, 10)} · {s.valid}/{s.total} segments valid · {s.scene_id}
              </option>
            ))}
          </select>
        </label>
        <ProvenanceKey />
      </div>

      {/* Dates are always separated: train circulation vs archived satellite scene */}
      <div className="dates">
        <div className="date-card">
          <span className="date-k">Train circulation date</span>
          <span className="date-v">{schedule?.trip_key.service_date ?? serviceDate}</span>
          <span className="date-s">
            {TRAIN_NUMBER} departure date at origin
            {braziStop?.arrival_local &&
              ` · passes ${braziStop.station_name} ${addDays(schedule!.trip_key.service_date, stopDayOffset(braziStop))} ${braziStop.arrival_local} local`}
          </span>
          <ProvenanceBadge tag="OBSERVED" />
        </div>
        <div className="date-card">
          <span className="date-k">Archived satellite scene date</span>
          <span className="date-v">{scene ? formatUtc(scene.acq_time_utc) : "—"}</span>
          <span className="date-s">
            {scene ? `${SENSOR_LABEL[scene.source_sensor]} · ${formatThermalResolution(scene.source_sensor, 100)} · ${scene.pass_type}` : "No scene selected"}
          </span>
          <ProvenanceBadge tag="OBSERVED" />
        </div>
        <div className="date-card">
          <span className="date-k">Brazi – Buftea, this scene</span>
          <span className="date-v">
            {anchorStats.valid}/{anchorStats.total} valid
          </span>
          <span className="date-s">{anchorStats.gray} segment(s) GRAY · Insufficient Data</span>
        </div>
      </div>

      <main className="main">
        <div className="map-col">
          {segmentsLoad.state === "error" ? (
            <p className="warn">Could not load segments: {segmentsLoad.message}</p>
          ) : (
            <ThermalMap
              segments={segments}
              sceneObs={sceneObs}
              stops={schedule?.stops ?? []}
              anchorSegmentIds={anchorSegmentIds}
              selectedSegmentId={selectedId}
              sharedNeighborIds={sharedNeighborIds}
              onSelectSegment={selectSegment}
            />
          )}
          <ThermalLegend />
        </div>

        <aside className="side">
          {selectedSegment ? (
            <SegmentDetail
              segment={selectedSegment}
              obs={sceneObs.get(selectedSegment.segment_id)}
              sharedNeighborIds={sharedNeighborIds}
              linkedStops={linkedStops}
              onSelectSegment={selectSegment}
            />
          ) : (
            <section className="card empty">
              <h2>Select a segment</h2>
              <p className="muted">
                Click a track segment on the map or a segment link in the timetable to see its satellite
                LST (OBSERVED), railtemp physics (MODELED) and any segments that share its native pixel.
              </p>
            </section>
          )}
          <SchedulePanel
            detail={detail}
            notFound={trainNotFound}
            serviceDate={serviceDate}
            onServiceDateChange={setServiceDate}
            anchor={anchor}
            selectedSegmentId={selectedId}
            onSelectSegment={selectSegment}
          />
          {trainLoad.state === "error" && <p className="warn">Timetable error: {trainLoad.message}</p>}
        </aside>
      </main>

      <SafetyFootnote />
    </div>
  );
}
