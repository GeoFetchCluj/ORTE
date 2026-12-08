import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { AuthError, runDes, runWhatIf, type SimSourced, type StaffRole } from "../api/client";
import {
  CANONICAL_WHAT_IF,
  DES_DEFAULT_REQUEST,
  desMatchesLocal,
  desTakeaway,
  localDes,
  splitWaits,
  validateDes,
  validateWhatIf,
  type DesTrajectory,
} from "../lib/simulators";
import { compactIds } from "../lib/thermal";
import type { DesSimulationRequest, DesSimulationResult, WhatIfRequest, WhatIfResult } from "../types/contracts";
import { Callout, Prov, SourceChip, fmt } from "./ui";

/** D-76 lookahead pre-fill: the exact hot segments ahead of a corridor train (HYPOTHETICAL). */
export interface WhatIfPreset {
  req: WhatIfRequest;
  /** e.g. "ahead of IRN 473 (towards București Nord)". */
  context: string;
  /** Bumped on every click so the same preset re-runs. */
  nonce: number;
}

interface SimulateTabProps {
  role: StaffRole;
  selectedSegmentId: string | null;
  anchorKm: number | null;
  anchorFirstSegmentId: string | null;
  preset?: WhatIfPreset | null;
  onClearPreset?: () => void;
}

type Run<T> = { state: "idle" } | { state: "running" } | { state: "done"; out: SimSourced<T> } | { state: "error"; message: string };

const refusal = (e: unknown) =>
  e instanceof AuthError
    ? `the API refused this role (${e.status}: ${e.message}). Switch to analyst or admin in the top bar.`
    : String(e);

export function SimulateTab(p: SimulateTabProps) {
  return (
    <div className="tab-body">
      <p className="lede">
        What would a speed cap cost? Two hypothetical scenarios, never operational orders.
      </p>
      {p.role === "viewer" && (
        <Callout tone="warn">
          Viewer role: the simulators need <b>analyst</b> or <b>admin</b>. The API answers 403, shown as-is below.
        </Callout>
      )}
      {p.preset ? (
        <>
          <PresetWhatIfCard preset={p.preset} role={p.role} onClear={p.onClearPreset} />
          <DesCard role={p.role} />
        </>
      ) : (
        <>
          <DesCard role={p.role} />
          <WhatIfCard {...p} />
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------
// Schematic single-track DES
// ------------------------------------------------------------------------------------------

const DES_PRESETS: { id: string; label: string; req: Partial<DesSimulationRequest> }[] = [
  { id: "late", label: "Cap + 10 min late", req: { train_a_initial_delay_min: 10 } },
  { id: "cap", label: "Cap only", req: { train_a_initial_delay_min: 0 } },
];
/** Opening scenario: the one where the lines visibly split apart (knock-on cascade). */
const DES_OPENING: DesSimulationRequest = { ...DES_DEFAULT_REQUEST, train_a_initial_delay_min: 10 };

function DesCard({ role }: { role: StaffRole }) {
  const [req, setReq] = useState<DesSimulationRequest>({ ...DES_OPENING });
  const [run, setRun] = useState<Run<DesSimulationResult>>({ state: "idle" });
  const [ranReq, setRanReq] = useState<DesSimulationRequest | null>(null);
  const invalid = validateDes(req);

  const go = async (next?: DesSimulationRequest) => {
    const r = next ?? req;
    if (next) setReq(next);
    if (validateDes(r)) return;
    setRun({ state: "running" });
    try {
      const out = await runDes(r);
      setRanReq(r);
      setRun({ state: "done", out });
    } catch (e) {
      setRun({ state: "error", message: refusal(e) });
    }
  };

  // Auto-preview a meaningful scenario on open (and again after a role change).
  const lastRole = useRef<StaffRole | null>(null);
  useEffect(() => {
    if (lastRole.current === role) return;
    lastRole.current = role;
    void go(req);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role]);

  const field = (k: keyof DesSimulationRequest, label: string, unit: string, step = 1) => (
    <label>
      <span>{label}</span>
      <span className="input-unit">
        <input type="number" min={0} step={step} value={req[k] as number} onChange={(e) => setReq({ ...req, [k]: Number(e.target.value) })} />
        {unit}
      </span>
    </label>
  );

  const done = run.state === "done" ? run.out : null;
  const result = done ? done.data : null;
  const local = ranReq ? localDes(ranReq) : null;
  const mismatch = done?.origin === "LIVE_API" && local && result ? !desMatchesLocal(result, local.result) : false;
  const takeaway = result && local && ranReq ? desTakeaway(ranReq, result, local.plannedWaitMin) : null;
  const waits = result && local ? splitWaits(result, local.plannedWaitMin) : [];
  const activePreset = DES_PRESETS.find((pr) =>
    Object.entries(pr.req).every(([k, v]) => req[k as keyof DesSimulationRequest] === v),
  )?.id;

  return (
    <section className="card card-hypo" aria-label="Single-track crossing simulation">
      <header className="card-head">
        <h3>Knock-on delay on single track</h3>
        <Prov tag="HYPOTHETICAL" />
      </header>
      <TrackDiagram a={req.train_a_id} b={req.train_b_id} km={req.section_length_km} />

      <div className="presets" role="group" aria-label="Scenario presets">
        {DES_PRESETS.map((pr) => (
          <button
            key={pr.id}
            type="button"
            className={`preset ${activePreset === pr.id ? "on" : ""}`}
            aria-pressed={activePreset === pr.id}
            onClick={() => go({ ...req, ...pr.req })}
          >
            {pr.label}
          </button>
        ))}
        <span className="muted small num">
          {req.train_a_id} capped at {req.train_a_capped_speed_kmh} km/h
        </span>
      </div>

      {run.state === "running" && !result && <p className="muted small">Running…</p>}
      {run.state === "error" && <Callout tone="warn">Simulation refused: {run.message}</Callout>}

      {done && result && local && ranReq && takeaway && (
        <div className="result" aria-live="polite">
          <p className={`takeaway-banner tk-${takeaway.tone}`}>{takeaway.text}</p>
          <SpaceTime req={ranReq} sched={local.trajectories.scheduled} sim={local.trajectories.simulated} />
          {mismatch && (
            <Callout tone="warn">P3's result differs from the local schematic used to draw the diagram. The numbers below are P3's.</Callout>
          )}
          <div className="train-tiles">
            {result.trains.map((t, i) => (
              <div key={t.train_id} className="train-tile">
                <div className="tt-head">
                  <span className="tt-swatch" style={{ background: TRAIN_COLORS[i] }} aria-hidden="true" />
                  <span className="tt-name">{t.train_id}</span>
                  <span className="tt-role muted small">{i === 0 ? "capped" : "opposing"}</span>
                </div>
                <div className="tt-delay">
                  <span className="num">{t.total_delay_min > 0 ? `+${fmt(t.total_delay_min)}` : "0.0"}</span>
                  <small>min late</small>
                </div>
                <dl className="tt-waits">
                  <div>
                    <dt>Planned crossing wait</dt>
                    <dd className="num">{fmt(waits[i]?.planned ?? 0)} min</dd>
                  </div>
                  <div className={(waits[i]?.extra ?? 0) > 0 ? "is-extra" : ""}>
                    <dt>Extra knock-on hold</dt>
                    <dd className="num">{fmt(waits[i]?.extra ?? 0)} min</dd>
                  </div>
                </dl>
              </div>
            ))}
          </div>
          <div className="row-between">
            <SourceChip
              live={done.origin === "LIVE_API"}
              liveLabel="P3 simulator · live"
              fallbackLabel="Local preview"
              reason={done.fallbackReason}
            />
            <span className="muted small num">
              {result.conflicts_detected} station hold{result.conflicts_detected === 1 ? "" : "s"} · secondary +{fmt(result.secondary_delay_min)} min
            </span>
          </div>
          <Callout tone="hypo" info={result.disclaimer}>
            Didactic schematic of a passing siding. Not an operational dispatching engine.
          </Callout>
        </div>
      )}

      <details className="disclose">
        <summary>Adjust the scenario</summary>
        <div className="fields fields-2">
          {field("section_length_km", "Section length", "km", 0.5)}
          {field("baseline_speed_kmh", "Normal speed", "km/h")}
          {field("train_a_capped_speed_kmh", `${req.train_a_id} cap`, "km/h")}
          {field("train_a_initial_delay_min", `${req.train_a_id} late by`, "min")}
          {field("train_b_scheduled_departure_offset_min", `${req.train_b_id} departs at`, "min")}
          {field("crossing_clearance_min", "Crossing clearance", "min", 0.5)}
        </div>
        {invalid && <p className="field-error">{invalid}</p>}
        <button type="button" className="btn-primary" disabled={!!invalid || run.state === "running"} onClick={() => go()}>
          {run.state === "running" ? "Running…" : "Run simulation"}
        </button>
      </details>
    </section>
  );
}

const TRAIN_COLORS = ["#1D4ED8", "#BE185D"];

/** Inline single-track topology: West station ── passing siding ── East station. */
function TrackDiagram({ a, b, km }: { a: string; b: string; km: number }) {
  return (
    <svg className="track" viewBox="0 0 360 58" role="img" aria-label={`Single track: West station, ${km} km, passing siding, ${km} km, East station. ${a} runs east, ${b} runs west.`}>
      <line x1="22" x2="338" y1="34" y2="34" className="tr-line" />
      <path d="M150 34 Q160 22 172 22 H188 Q200 22 210 34" className="tr-siding" />
      <circle cx="22" cy="34" r="5" className="tr-stn" />
      <circle cx="338" cy="34" r="5" className="tr-stn" />
      <text x="22" y="54" className="tr-label" textAnchor="start">West station</text>
      <text x="180" y="54" className="tr-label" textAnchor="middle">Passing siding</text>
      <text x="338" y="54" className="tr-label" textAnchor="end">East station</text>
      <text x="86" y="28" className="tr-km num" textAnchor="middle">{km} km</text>
      <text x="274" y="28" className="tr-km num" textAnchor="middle">{km} km</text>
      <text x="22" y="12" className="tr-train" fill={TRAIN_COLORS[0]}>{a} →</text>
      <text x="338" y="12" className="tr-train" fill={TRAIN_COLORS[1]} textAnchor="end">← {b}</text>
    </svg>
  );
}

/** Space-time (graphic timetable) diagram: time → x, position along the line → y. */
function SpaceTime({ req, sched, sim }: { req: DesSimulationRequest; sched: DesTrajectory[]; sim: DesTrajectory[] }) {
  const Wd = 380,
    H = 196,
    padL = 58,
    padR = 64,
    padT = 12,
    padB = 26;
  const L = req.section_length_km;
  const tMax = Math.max(...[...sched, ...sim].flatMap((t) => t.points.map((p) => p.t)), 1);
  const niceMax = Math.ceil(tMax / 5) * 5;
  const x = (t: number) => padL + (t / niceMax) * (Wd - padL - padR);
  const y = (km: number) => padT + (km / (2 * L)) * (H - padT - padB);
  const path = (t: DesTrajectory) => t.points.filter((p) => Number.isFinite(p.t)).map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.km).toFixed(1)}`).join(" ");
  const ticks = Array.from({ length: niceMax / 5 + 1 }, (_, i) => i * 5).filter((t, _, a) => a.length <= 9 || t % 10 === 0);

  return (
    <figure className="spacetime">
      <svg viewBox={`0 0 ${Wd} ${H}`} role="img" aria-label="Time-distance diagram: dashed lines are the normal timetable, solid lines the delayed scenario, thick strokes are waits at the passing siding">
        {[
          [0, "West"],
          [L, "Siding"],
          [2 * L, "East"],
        ].map(([km, name]) => (
          <g key={name as string}>
            <line x1={padL} x2={Wd - padR} y1={y(km as number)} y2={y(km as number)} className={name === "Siding" ? "st-siding" : "st-grid"} />
            <text x={padL - 8} y={y(km as number) + 4} className="st-label" textAnchor="end">
              {name}
            </text>
          </g>
        ))}
        {ticks.map((t) => (
          <text key={t} x={x(t)} y={H - 8} className="st-tick" textAnchor="middle">
            {t}
          </text>
        ))}
        {sched.map((t, i) => (
          <path key={`s-${t.train_id}`} d={path(t)} className="st-sched" stroke={TRAIN_COLORS[i]} />
        ))}
        {sim.map((t, i) => {
          const end = t.points[t.points.length - 1];
          return (
            <g key={`x-${t.train_id}`}>
              <path d={path(t)} className="st-sim" stroke={TRAIN_COLORS[i]} />
              {t.waits.map((w, k) => (
                <line key={k} x1={x(w.from)} x2={x(w.to)} y1={y(w.km)} y2={y(w.km)} className="st-wait" stroke={TRAIN_COLORS[i]} />
              ))}
              {/* Labels sit past the line's end, never on top of it. */}
              <text x={x(end.t) + 6} y={y(end.km) + 4} className="st-train" textAnchor="start" fill={TRAIN_COLORS[i]}>
                {t.train_id}
              </text>
            </g>
          );
        })}
      </svg>
      <figcaption className="st-legend">
        <span>
          <svg width="22" height="8" aria-hidden="true"><line x1="0" x2="22" y1="4" y2="4" className="st-sched" stroke="currentColor" /></svg>
          Before: normal timetable
        </span>
        <span>
          <svg width="22" height="8" aria-hidden="true"><line x1="0" x2="22" y1="4" y2="4" className="st-sim" stroke="currentColor" /></svg>
          After: delayed scenario
        </span>
        <span>
          <svg width="22" height="8" aria-hidden="true"><line x1="3" x2="19" y1="4" y2="4" className="st-wait" stroke="currentColor" /></svg>
          Waiting
        </span>
        <span>
          <svg width="22" height="8" aria-hidden="true"><line x1="0" x2="22" y1="4" y2="4" className="st-siding" /></svg>
          Passing siding
        </span>
        <span className="st-axis-note">Time in minutes →</span>
      </figcaption>
    </figure>
  );
}

// ------------------------------------------------------------------------------------------
// What-If speed cap
// ------------------------------------------------------------------------------------------

function WhatIfCard({ selectedSegmentId, anchorKm, anchorFirstSegmentId, role }: SimulateTabProps) {
  const [form, setForm] = useState<{ length_km: number; baseline_speed_kmh: number; capped_speed_kmh: number }>({
    ...CANONICAL_WHAT_IF,
  });
  const [run, setRun] = useState<Run<WhatIfResult>>({ state: "idle" });
  const segmentId = selectedSegmentId ?? anchorFirstSegmentId ?? "M300_SEG_116";
  const request = { train_number: "IRN 473", restrictions: [{ segment_id: segmentId, ...form }] };
  const invalid = validateWhatIf(request);

  const go = async (override?: typeof form) => {
    const f = override ?? form;
    if (override) setForm(override);
    const req = { train_number: "IRN 473", restrictions: [{ segment_id: segmentId, ...f }] };
    if (validateWhatIf(req)) return;
    setRun({ state: "running" });
    try {
      setRun({ state: "done", out: await runWhatIf(req) });
    } catch (e) {
      setRun({ state: "error", message: refusal(e) });
    }
  };

  const lastRole = useRef<StaffRole | null>(null);
  useEffect(() => {
    if (lastRole.current === role) return;
    lastRole.current = role;
    void go();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role]);

  const num = (k: keyof typeof form) => (e: ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: Number(e.target.value) });

  const done = run.state === "done" ? run.out : null;
  const r = done ? done.data : null;
  const maxMin = r ? Math.max(r.baseline_travel_min, r.scenario_travel_min) : 1;

  return (
    <section className="card card-hypo" aria-label="What-If speed cap">
      <header className="card-head">
        <h3>Travel-time cost of a speed cap</h3>
        <Prov tag="HYPOTHETICAL" />
      </header>
      <p className="muted small">
        IRN 473 over <span className="num">{fmt(form.length_km)} km</span> from{" "}
        <span className="num">{segmentId}</span>
        {selectedSegmentId ? " (selected)" : " (Brazi–Buftea start)"}. Constant speed, so the added time is a lower bound.
      </p>

      {run.state === "error" && <Callout tone="warn">Simulation refused: {run.message}</Callout>}

      {done && r && (
        <div className="result">
          <div className="result-head">
            <span className="delta num">+{fmt(r.added_delay_min)} min</span>
            <span className="muted small">
              at {form.capped_speed_kmh} instead of {form.baseline_speed_kmh} km/h
            </span>
          </div>
          <div className="bars">
            <div className="bar-row">
              <span className="bar-k">Normal</span>
              <span className="bar-track">
                <span className="bar bar-base" style={{ width: `${(r.baseline_travel_min / maxMin) * 100}%` }} />
              </span>
              <span className="bar-v num">{fmt(r.baseline_travel_min)} min</span>
            </div>
            <div className="bar-row">
              <span className="bar-k">With cap</span>
              <span className="bar-track">
                <span className="bar bar-hypo" style={{ width: `${(r.scenario_travel_min / maxMin) * 100}%` }} />
              </span>
              <span className="bar-v num">{fmt(r.scenario_travel_min)} min</span>
            </div>
          </div>
          <div className="row-between">
            <SourceChip live={done.origin === "LIVE_API"} liveLabel="P3 simulator · live" fallbackLabel="Local preview" reason={done.fallbackReason} />
          </div>
          <Callout tone="hypo" info={r.disclaimer}>
            Hypothetical scenario cap. Not an operational speed order.
          </Callout>
        </div>
      )}

      <details className="disclose">
        <summary>Adjust the cap</summary>
        <div className="presets">
          <button type="button" className="preset" onClick={() => go({ ...CANONICAL_WHAT_IF })}>
            10 km · 100 → 60 km/h
          </button>
          {anchorKm !== null && (
            <button
              type="button"
              className="preset"
              onClick={() => go({ length_km: Math.round(anchorKm * 10) / 10, baseline_speed_kmh: 100, capped_speed_kmh: 60 })}
            >
              Whole Brazi–Buftea · {fmt(anchorKm)} km
            </button>
          )}
        </div>
        <div className="fields">
          <label>
            <span>Length</span>
            <span className="input-unit">
              <input type="number" min={0.1} step={0.1} value={form.length_km} onChange={num("length_km")} />
              km
            </span>
          </label>
          <label>
            <span>Normal speed</span>
            <span className="input-unit">
              <input type="number" min={1} max={200} value={form.baseline_speed_kmh} onChange={num("baseline_speed_kmh")} />
              km/h
            </span>
          </label>
          <label>
            <span>Cap</span>
            <span className="input-unit">
              <input type="number" min={1} max={200} value={form.capped_speed_kmh} onChange={num("capped_speed_kmh")} />
              km/h
            </span>
          </label>
        </div>
        {invalid && <p className="field-error">{invalid}</p>}
        <button type="button" className="btn-primary" disabled={!!invalid || run.state === "running"} onClick={() => go()}>
          {run.state === "running" ? "Running…" : "Run scenario"}
        </button>
      </details>
    </section>
  );
}

// ------------------------------------------------------------------------------------------
// D-76 "Simulate 60 km/h Cap Ahead": the lookahead's hot segments, pre-selected
// ------------------------------------------------------------------------------------------

function PresetWhatIfCard({ preset, role, onClear }: { preset: WhatIfPreset; role: StaffRole; onClear?: () => void }) {
  const [run, setRun] = useState<Run<WhatIfResult>>({ state: "idle" });
  const { req } = preset;
  const invalid = validateWhatIf(req);

  useEffect(() => {
    if (validateWhatIf(req)) return;
    let live = true;
    setRun({ state: "running" });
    runWhatIf(req)
      .then((out) => live && setRun({ state: "done", out }))
      .catch((e) => live && setRun({ state: "error", message: refusal(e) }));
    return () => {
      live = false;
    };
    // Re-run on every click (nonce) and after a role change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset.nonce, role]);

  const km = req.restrictions.reduce((a, r) => a + r.length_km, 0);
  const caps = [...new Set(req.restrictions.map((r) => r.capped_speed_kmh))].join(" / ");
  const done = run.state === "done" ? run.out : null;
  const r = done ? done.data : null;
  const maxMin = r ? Math.max(r.baseline_travel_min, r.scenario_travel_min) : 1;

  return (
    <section className="card card-hypo" aria-label="Scenario cap ahead of the train">
      <header className="card-head">
        <h3>Scenario cap ahead of {req.train_number}</h3>
        <Prov tag="HYPOTHETICAL" />
      </header>
      <p className="muted small">
        <span className="num">{req.restrictions.length}</span> hot segment{req.restrictions.length === 1 ? "" : "s"} {preset.context}{" "}
        (modeled rail ≥ 46 °C): <span className="num">{compactIds(req.restrictions.map((x) => x.segment_id))}</span>, {" "}
        <span className="num">{fmt(km)} km</span> capped at <span className="num">{caps} km/h</span> from each segment's own line speed.
      </p>
      {invalid && <p className="field-error">{invalid}</p>}
      {run.state === "running" && <p className="muted small">Running…</p>}
      {run.state === "error" && <Callout tone="warn">Simulation refused: {run.message}</Callout>}
      {done && r && (
        <div className="result">
          <div className="result-head">
            <span className="delta num">+{fmt(r.added_delay_min)} min</span>
            <span className="muted small">over {fmt(r.total_restricted_km)} km, constant speed (lower bound)</span>
          </div>
          <div className="bars">
            <div className="bar-row">
              <span className="bar-k">Normal</span>
              <span className="bar-track">
                <span className="bar bar-base" style={{ width: `${(r.baseline_travel_min / maxMin) * 100}%` }} />
              </span>
              <span className="bar-v num">{fmt(r.baseline_travel_min)} min</span>
            </div>
            <div className="bar-row">
              <span className="bar-k">With cap</span>
              <span className="bar-track">
                <span className="bar bar-hypo" style={{ width: `${(r.scenario_travel_min / maxMin) * 100}%` }} />
              </span>
              <span className="bar-v num">{fmt(r.scenario_travel_min)} min</span>
            </div>
          </div>
          <div className="row-between">
            <SourceChip live={done.origin === "LIVE_API"} liveLabel="P3 simulator · live" fallbackLabel="Local preview" reason={done.fallbackReason} />
          </div>
          <Callout tone="hypo" info={r.disclaimer}>
            Hypothetical scenario cap for delay sensitivity. Not an operational speed order.
          </Callout>
        </div>
      )}
      {onClear && (
        <button type="button" className="link" onClick={onClear}>
          Back to the manual What-If
        </button>
      )}
    </section>
  );
}
