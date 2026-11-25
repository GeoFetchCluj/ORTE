import { useState, type ChangeEvent } from "react";
import { AuthError, runDes, runWhatIf, type SimSourced, type StaffRole } from "../api/client";
import {
  CANONICAL_WHAT_IF,
  DES_DEFAULT_REQUEST,
  desMatchesLocal,
  localDes,
  validateDes,
  validateWhatIf,
  type DesTrajectory,
} from "../lib/simulators";
import type { DesSimulationRequest, DesSimulationResult, WhatIfResult } from "../types/contracts";
import { Callout, Prov, SourceChip, Stat, fmt } from "./ui";

interface SimulateTabProps {
  role: StaffRole;
  selectedSegmentId: string | null;
  anchorKm: number | null;
  anchorFirstSegmentId: string | null;
}

type Run<T> = { state: "idle" } | { state: "running" } | { state: "done"; out: SimSourced<T> } | { state: "error"; message: string };

export function SimulateTab(p: SimulateTabProps) {
  return (
    <div className="tab-body">
      {p.role === "viewer" && (
        <Callout tone="warn">
          Viewer role: simulations need <b>analyst</b> or <b>admin</b> (the API answers 403). Switch role in the top bar.
        </Callout>
      )}
      <WhatIfCard {...p} />
      <DesCard />
    </div>
  );
}

// ------------------------------------------------------------------------------------------
// What-If speed cap
// ------------------------------------------------------------------------------------------

function WhatIfCard({ selectedSegmentId, anchorKm, anchorFirstSegmentId }: SimulateTabProps) {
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
      setRun({ state: "error", message: e instanceof AuthError ? `${e.status}: ${e.message}` : String(e) });
    }
  };

  const num = (k: keyof typeof form) => (e: ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [k]: Number(e.target.value) });

  const r = run.state === "done" ? run.out.data : null;
  const maxMin = r ? Math.max(r.baseline_travel_min, r.scenario_travel_min) : 1;

  return (
    <section className="card card-hypo">
      <header className="card-head">
        <h3>What-If speed cap</h3>
        <Prov tag="HYPOTHETICAL" />
      </header>
      <p className="muted small">
        Hypothetical scenario cap for IRN 473 on <span className="num">{segmentId}</span>
        {selectedSegmentId ? " (selected)" : " (Brazi–Buftea start)"}. Constant-speed running, so the added time is a lower bound.
      </p>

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
            Brazi–Buftea · {fmt(anchorKm)} km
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
          <span>Baseline</span>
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

      {run.state === "error" && <Callout tone="warn">Simulation refused: {run.message}</Callout>}

      {run.state === "done" && r && (
        <div className="result">
          <div className="result-head">
            <SourceChip
              live={run.out.origin === "LIVE_API"}
              liveLabel="P3 simulator · :8001"
              fallbackLabel="Local preview"
              reason={run.out.fallbackReason}
            />
            <span className="delta num">+{fmt(r.added_delay_min)} min</span>
          </div>
          <div className="bars">
            <div className="bar-row">
              <span className="bar-k">Baseline</span>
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
          <p className="muted small num">
            {fmt(r.total_restricted_km)} km restricted · train {r.train_number}
          </p>
          <Callout tone="hypo" info={r.disclaimer}>
            Hypothetical scenario cap. Not an operational speed order.
          </Callout>
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------------------------------
// Schematic single-track DES
// ------------------------------------------------------------------------------------------

const DES_PRESETS: { label: string; req: Partial<DesSimulationRequest> }[] = [
  { label: "Cap only", req: { train_a_initial_delay_min: 0 } },
  { label: "Cap + 10 min late", req: { train_a_initial_delay_min: 10 } },
];

function DesCard() {
  const [req, setReq] = useState<DesSimulationRequest>({ ...DES_DEFAULT_REQUEST });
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
      setRun({ state: "error", message: e instanceof AuthError ? `${e.status}: ${e.message}` : String(e) });
    }
  };

  const field = (k: keyof DesSimulationRequest, label: string, unit: string, step = 1) => (
    <label>
      <span>{label}</span>
      <span className="input-unit">
        <input type="number" min={0} step={step} value={req[k] as number} onChange={(e) => setReq({ ...req, [k]: Number(e.target.value) })} />
        {unit}
      </span>
    </label>
  );

  const result = run.state === "done" ? run.out.data : null;
  const local = ranReq ? localDes(ranReq) : null;
  const mismatch = run.state === "done" && run.out.origin === "LIVE_API" && local && result ? !desMatchesLocal(result, local.result) : false;

  return (
    <section className="card card-hypo">
      <header className="card-head">
        <h3>Single-track crossing</h3>
        <Prov tag="HYPOTHETICAL" />
      </header>
      <p className="muted small">
        <code>SCHEMATIC_SINGLE_TRACK_3STATIONS</code>: West terminal, crossing loop, East terminal; each section{" "}
        <span className="num">{req.section_length_km} km</span>. {req.train_a_id} is capped; {req.train_b_id} runs at
        baseline speed.
      </p>

      <div className="presets">
        {DES_PRESETS.map((pr) => (
          <button key={pr.label} type="button" className="preset" onClick={() => go({ ...req, ...pr.req })}>
            {pr.label}
          </button>
        ))}
      </div>

      <details className="disclose">
        <summary>Parameters</summary>
        <div className="fields fields-2">
          {field("section_length_km", "Section length", "km", 0.5)}
          {field("baseline_speed_kmh", "Baseline", "km/h")}
          {field("train_a_capped_speed_kmh", `${req.train_a_id} cap`, "km/h")}
          {field("train_a_initial_delay_min", `${req.train_a_id} late by`, "min")}
          {field("train_b_scheduled_departure_offset_min", `${req.train_b_id} departs at`, "min")}
          {field("crossing_clearance_min", "Crossing clearance", "min", 0.5)}
        </div>
      </details>
      {invalid && <p className="field-error">{invalid}</p>}

      <button type="button" className="btn-primary" disabled={!!invalid || run.state === "running"} onClick={() => go()}>
        {run.state === "running" ? "Running…" : "Run simulation"}
      </button>

      {run.state === "error" && <Callout tone="warn">Simulation refused: {run.message}</Callout>}

      {run.state === "done" && result && local && ranReq && (
        <div className="result">
          <div className="result-head">
            <SourceChip
              live={run.out.origin === "LIVE_API"}
              liveLabel="P3 DES · :8001"
              fallbackLabel="Local preview"
              reason={run.out.fallbackReason ?? "P3 DES pending"}
            />
            <span className="muted small">
              {run.out.origin === "LOCAL_PREVIEW" ? "P3 DES route not available, so this is a deterministic local model" : ""}
            </span>
          </div>
          <SpaceTime req={ranReq} sched={local.trajectories.scheduled} sim={local.trajectories.simulated} />
          {mismatch && (
            <Callout tone="warn">The P3 result differs from the local schematic used for the diagram. The tiles show P3's numbers.</Callout>
          )}
          <div className="stat-grid">
            <Stat label="Station holds" value={result.conflicts_detected} sub="conflicts detected" />
            <Stat label="Secondary delay" value={`+${fmt(result.secondary_delay_min)}`} unit="min" sub={`knock-on to ${result.trains[1]?.train_id}`} />
            {result.trains.map((t) => (
              <Stat
                key={t.train_id}
                label={t.train_id}
                value={`+${fmt(t.total_delay_min)}`}
                unit="min"
                sub={
                  <>
                    loop wait <span className="num">{fmt(t.crossing_wait_min)} min</span>
                  </>
                }
              />
            ))}
          </div>
          <Callout tone="hypo" info={result.disclaimer}>
            Didactic schematic. Not an operational dispatching engine.
          </Callout>
        </div>
      )}
    </section>
  );
}

/** Space-time (graphic timetable) diagram: time → x, position along the line → y. */
function SpaceTime({ req, sched, sim }: { req: DesSimulationRequest; sched: DesTrajectory[]; sim: DesTrajectory[] }) {
  const Wd = 372,
    H = 188,
    padL = 52,
    padR = 10,
    padT = 14,
    padB = 26;
  const L = req.section_length_km;
  const tMax = Math.max(...[...sched, ...sim].flatMap((t) => t.points.map((p) => p.t)), 1);
  const niceMax = Math.ceil(tMax / 5) * 5;
  const x = (t: number) => padL + (t / niceMax) * (Wd - padL - padR);
  const y = (km: number) => padT + (km / (2 * L)) * (H - padT - padB);
  const path = (t: DesTrajectory) => t.points.filter((p) => Number.isFinite(p.t)).map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.km).toFixed(1)}`).join(" ");
  const COLORS = ["#2563EB", "#DB2777"];
  const ticks = Array.from({ length: niceMax / 5 + 1 }, (_, i) => i * 5).filter((t, _, a) => a.length <= 9 || t % 10 === 0);

  return (
    <figure className="spacetime">
      <svg viewBox={`0 0 ${Wd} ${H}`} role="img" aria-label="Space-time diagram of the two trains crossing at the loop">
        {/* stations */}
        {[
          [0, "West"],
          [L, "Loop"],
          [2 * L, "East"],
        ].map(([km, name]) => (
          <g key={name as string}>
            <line x1={padL} x2={Wd - padR} y1={y(km as number)} y2={y(km as number)} className={name === "Loop" ? "st-loop" : "st-grid"} />
            <text x={padL - 6} y={y(km as number) + 4} className="st-label" textAnchor="end">
              {name}
            </text>
          </g>
        ))}
        {ticks.map((t) => (
          <text key={t} x={x(t)} y={H - 8} className="st-tick" textAnchor="middle">
            {t}
          </text>
        ))}
        {/* scheduled (dashed, faint) */}
        {sched.map((t, i) => (
          <path key={`s-${t.train_id}`} d={path(t)} className="st-sched" stroke={COLORS[i]} />
        ))}
        {/* simulated */}
        {sim.map((t, i) => (
          <g key={`x-${t.train_id}`}>
            <path d={path(t)} className="st-sim" stroke={COLORS[i]} />
            {t.waits.map((w, k) => (
              <line key={k} x1={x(w.from)} x2={x(w.to)} y1={y(w.km)} y2={y(w.km)} className="st-wait" stroke={COLORS[i]} />
            ))}
            <text
              x={x(t.points[4].t) - 6}
              y={y(t.points[4].km) + (t.direction === "EASTBOUND" ? -6 : 13)}
              className="st-train"
              textAnchor="end"
              fill={COLORS[i]}
            >
              {t.train_id}
            </text>
          </g>
        ))}
      </svg>
      <figcaption className="muted small">
        Time (min) → · dashed = timetable, solid = scenario, thick = waiting at the loop
      </figcaption>
    </figure>
  );
}
