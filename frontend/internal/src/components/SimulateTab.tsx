/**
 * D-83 any-train 2-step linked simulator (HYPOTHETICAL only, never an operational order).
 *  0. Train picker: flagship quick picks + any active train of the `/national-trains` fleet
 *     (auto-selected from a map click or the D-76 lookahead).
 *  1. Speed-cap What-If (`POST /simulations/what-if`): Before → After running time.
 *  2. Single-track knock-on (`POST /simulations/des`), auto-linked to Step 1 (train, cap, delay).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AuthError, runDes, runWhatIf, type SimSourced, type StaffRole } from "../api/client";
import {
  DES_DEFAULT_REQUEST,
  desMatchesLocal,
  desTakeaway,
  localDes,
  splitWaits,
  validateDes,
  validateWhatIf,
  type DesTrajectory,
} from "../lib/simulators";
import {
  CANONICAL_DES_DELAY_MIN,
  DEFAULT_CUSTOM_KM,
  DEFAULT_SIM_CAP_KMH,
  FLAGSHIP_SIM_TRAINS,
  baselineSpeedFor,
  buildWhatIfRequest,
  compareCapScenarios,
  defaultOpposingTrain,
  defaultStretchMode,
  effectiveBaselineKmh,
  linkedDesRequest,
  presetStretch,
  suggestReferenceCap,
  type DesLinkMode,
  type SegmentStretch,
  type Step1Link,
  type StretchMode,
  type WhatIfForm,
} from "../lib/simLink";
import type { ProfileRow } from "../lib/profile";
import { trainStyle } from "../lib/trains";
import { compactIds } from "../lib/thermal";
import type { DesSimulationRequest, DesSimulationResult, NationalTrainPosition, WhatIfRequest, WhatIfResult } from "../types/contracts";
import { Popover } from "./Popover";
import { Callout, Prov, SourceChip, fmt } from "./ui";

/** D-76 lookahead pre-fill: the exact hot segments ahead of a corridor train (HYPOTHETICAL). */
export interface WhatIfPreset {
  req: WhatIfRequest;
  /** e.g. "ahead of IRN 473 (towards București Nord)". */
  context: string;
  /** Bumped on every click so the same preset re-runs. */
  nonce: number;
}

/** Stretches App computes for the simulated train's corridor. */
export interface SimStretches {
  /** The ~15 km ahead of the train (its own segment first). */
  ahead: SegmentStretch | null;
  /** Corridor segments with MODELED full-sun rail ≥ 46 °C (AGIFER reference). */
  hot: SegmentStretch | null;
  /** Corridor thermal profile rows (for computing peak modeled rail °C on lookahead presets). */
  profileRows?: ReadonlyMap<string, ProfileRow> | null;
}

interface SimulateTabProps {
  role: StaffRole;
  /** Active fleet (any of them can be simulated). */
  trains: NationalTrainPosition[];
  simTrain: string;
  onSimTrain: (trainNumber: string) => void;
  simPosition: NationalTrainPosition | null;
  simCorridorId: string | null;
  stretches: SimStretches;
  /** Label for a custom-distance stretch (the selected / anchor segment, else a neutral id). */
  customSegmentId: string;
  preset?: WhatIfPreset | null;
  onClearPreset?: () => void;
}

type Run<T> =
  | { state: "idle" }
  | { state: "running"; prev?: { out: SimSourced<T>; key: string } }
  | { state: "done"; out: SimSourced<T>; key: string }
  | { state: "error"; message: string };

const refusal = (e: unknown) =>
  e instanceof AuthError
    ? `the API refused this role (${e.status}: ${e.message}). Switch to analyst or admin in the top bar.`
    : String(e);

const AUTO_RUN_MS = 350;

/** Debounced auto-run of a simulator on every request change (and on demand). */
function useAutoRun<Q, T>(req: Q | null, run: (q: Q) => Promise<SimSourced<T>>, role: StaffRole) {
  const key = req ? JSON.stringify(req) : "";
  const [state, setState] = useState<Run<T>>({ state: "idle" });
  const [justUpdated, setJustUpdated] = useState(false);
  const pulseTimer = useRef<number | null>(null);
  const reqRef = useRef(req);
  reqRef.current = req;
  const seq = useRef(0);
  const fire = (manual = false) => {
    const q = reqRef.current;
    if (!q) return;
    const my = ++seq.current;
    const k = JSON.stringify(q);
    setState((cur) => ({ state: "running", prev: cur.state === "done" ? { out: cur.out, key: cur.key } : cur.state === "running" ? cur.prev : undefined }));
    run(q)
      .then((out) => {
        if (my !== seq.current) return;
        setState({ state: "done", out, key: k });
        if (manual) {
          setJustUpdated(true);
          if (pulseTimer.current !== null) window.clearTimeout(pulseTimer.current);
          pulseTimer.current = window.setTimeout(() => setJustUpdated(false), 1600);
        }
      })
      .catch((e) => my === seq.current && setState({ state: "error", message: refusal(e) }));
  };
  useEffect(() => {
    return () => {
      if (pulseTimer.current !== null) window.clearTimeout(pulseTimer.current);
    };
  }, []);
  useEffect(() => {
    if (!key) return;
    const id = window.setTimeout(() => fire(false), AUTO_RUN_MS);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, role]);
  const shown = state.state === "done" ? state : state.state === "running" ? (state.prev ?? null) : null;
  return { state, shown, stale: shown ? shown.key !== key : false, running: state.state === "running", justUpdated, fire };
}

const kmLabel = (km: number) => `${fmt(km)} km`;

export function SimulateTab(p: SimulateTabProps) {
  const options = useMemo(() => {
    const seen = new Map<string, NationalTrainPosition>();
    for (const t of p.trains) if (!seen.has(t.train_number)) seen.set(t.train_number, t);
    return [...seen.values()].sort((a, b) => a.train_number.localeCompare(b.train_number, "en", { numeric: true }));
  }, [p.trains]);

  // --- Step 1 state ------------------------------------------------------------------------------
  const corridor = p.simCorridorId;
  const [form, setForm] = useState<WhatIfForm>({ baseline_kmh: baselineSpeedFor(corridor), cap_kmh: DEFAULT_SIM_CAP_KMH, custom_km: DEFAULT_CUSTOM_KM });
  const [mode, setMode] = useState<StretchMode>(() => (p.preset ? "PRESET" : defaultStretchMode(p.stretches.ahead, p.stretches.hot)));

  // A new train (or its corridor resolving) pre-fills its line speed and its best stretch.
  const trainCtx = `${p.simTrain}|${corridor ?? ""}`;
  const lastCtx = useRef(trainCtx);
  useEffect(() => {
    if (lastCtx.current === trainCtx) return;
    lastCtx.current = trainCtx;
    setForm((f) => ({ ...f, baseline_kmh: baselineSpeedFor(corridor) }));
    setMode((m) => (m === "PRESET" && p.preset?.req.train_number === p.simTrain ? m : defaultStretchMode(p.stretches.ahead, p.stretches.hot)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trainCtx]);

  // Every lookahead click lands on the PRESET stretch with its cap.
  const presetNonce = p.preset?.nonce ?? null;
  useEffect(() => {
    if (!p.preset) return;
    setMode("PRESET");
    const cap = p.preset.req.restrictions[0]?.capped_speed_kmh;
    if (cap) setForm((f) => ({ ...f, cap_kmh: cap }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetNonce]);

  const preset = p.preset && p.preset.req.train_number === p.simTrain ? p.preset : null;
  const presetSt = useMemo(
    () => (preset ? presetStretch(preset.req, p.stretches.profileRows ?? undefined) : null),
    [preset, p.stretches.profileRows],
  );
  const available: Record<StretchMode, boolean> = {
    PRESET: !!presetSt,
    AHEAD: !!p.stretches.ahead,
    HOT46: !!p.stretches.hot,
    CUSTOM: true,
  };
  const eff: StretchMode = available[mode] ? mode : defaultStretchMode(p.stretches.ahead, p.stretches.hot);
  const stretch = eff === "PRESET" ? presetSt : eff === "AHEAD" ? p.stretches.ahead : eff === "HOT46" ? p.stretches.hot : null;
  const effBaseline = useMemo(() => effectiveBaselineKmh(stretch, form.baseline_kmh), [stretch, form.baseline_kmh]);
  const suggestion = useMemo(
    () => suggestReferenceCap(stretch?.peakRailSunC ?? null, effBaseline),
    [stretch, effBaseline],
  );
  const comparisons = useMemo(
    () => compareCapScenarios(p.simTrain, stretch, form, p.customSegmentId, suggestion.suggestedCapKmh),
    [p.simTrain, stretch, form, p.customSegmentId, suggestion.suggestedCapKmh],
  );
  const whatIfReq = useMemo(
    () => buildWhatIfRequest(p.simTrain, stretch, form, p.customSegmentId),
    [p.simTrain, stretch, form, p.customSegmentId],
  );
  const whatIfInvalid = validateWhatIf(whatIfReq);
  const step1 = useAutoRun<WhatIfRequest, WhatIfResult>(whatIfInvalid ? null : whatIfReq, runWhatIf, p.role);
  const r1 = step1.shown && !step1.stale ? step1.shown.out.data : null;

  const link: Step1Link = {
    train_number: p.simTrain,
    baseline_kmh: effBaseline,
    cap_kmh: form.cap_kmh,
    added_delay_min: r1 ? r1.added_delay_min : null,
  };

  return (
    <div className="tab-body">
      <div className="sim-lede-row">
        <p className="lede">Pick any train, test a speed cap, and see who else waits. Hypothetical scenarios, never operational orders.</p>
        <SimGuidePopover />
      </div>
      {p.role === "viewer" && (
        <Callout tone="warn">
          Viewer role: the simulators need <b>analyst</b> or <b>admin</b>. The API answers 403, shown as-is below.
        </Callout>
      )}

      <TrainPicker {...p} options={options} />

      {/* ---------------------------------------------------------------- Step 1 */}
      <section className="card card-hypo sim-step" aria-label="Step 1: speed-cap travel time">
        <header className="card-head">
          <h3>
            <span className="step-n">1</span>Speed-cap travel time
          </h3>
          <Prov tag="HYPOTHETICAL" />
        </header>

        <div className="sim-field">
          <span className="sim-k">Stretch</span>
          <div className="presets" role="radiogroup" aria-label="Capped stretch">
            {presetSt && (
              <StretchBtn on={eff === "PRESET"} onClick={() => setMode("PRESET")} title={preset?.context}>
                Lookahead · {presetSt.segments.length} hot seg
              </StretchBtn>
            )}
            {p.stretches.ahead && (
              <StretchBtn on={eff === "AHEAD"} onClick={() => setMode("AHEAD")} title={compactIds(p.stretches.ahead.segments.map((s) => s.segment_id))}>
                Next 15 km ahead
              </StretchBtn>
            )}
            {p.stretches.hot && (
              <StretchBtn on={eff === "HOT46"} onClick={() => setMode("HOT46")} title="Modeled full-sun rail ≥ 46 °C (AGIFER Sîrca–Podu Iloaiei reference, 2022)">
                Segments ≥ 46 °C (AGIFER)
              </StretchBtn>
            )}
            <StretchBtn on={eff === "CUSTOM"} onClick={() => setMode("CUSTOM")}>
              Custom distance
            </StretchBtn>
          </div>
        </div>
        <p className="muted small sim-stretch-note">
          {stretch ? (
            <>
              <span className="num">{stretch.segments.length}</span> segment{stretch.segments.length === 1 ? "" : "s"} on {stretch.corridor_id} (
              <span className="num">{compactIds(stretch.segments.map((s) => s.segment_id))}</span>), <span className="num">{kmLabel(stretch.km)}</span>, each
              from its own line speed{eff === "HOT46" ? " (modeled rail, never satellite LST)" : ""}.
            </>
          ) : (
            <>
              <label className="inline-num">
                <input
                  type="number"
                  min={0.1}
                  step={0.5}
                  value={form.custom_km}
                  aria-label="Custom distance (km)"
                  onChange={(e) => setForm({ ...form, custom_km: Number(e.target.value) })}
                />{" "}
                km
              </label>{" "}
              at a normal{" "}
              <label className="inline-num">
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={form.baseline_kmh}
                  aria-label="Normal speed (km/h)"
                  onChange={(e) => setForm({ ...form, baseline_kmh: Number(e.target.value) })}
                />{" "}
                km/h
              </label>{" "}
              (pre-filled {baselineSpeedFor(corridor)} km/h for {corridor ?? "this train"}).
            </>
          )}
        </p>

        {/* D-84 non-binding reference scenario cap card (never auto-selected) */}
        <div className={`sim-ref sim-ref-${suggestion.tier.toLowerCase()}`} aria-label="Non-binding reference speed cap suggestion">
          <div className="sim-ref-head">
            <span className="sim-ref-badge">{suggestion.badge}</span>
            <div className="sim-ref-tags">
              {suggestion.peakRailSunC !== null && <Prov tag="MODELED" />}
              <Prov tag="HYPOTHETICAL" />
            </div>
          </div>
          <p className="sim-ref-headline">{suggestion.headline}</p>
          <p className="sim-ref-note muted small">{suggestion.rationale}</p>
          {suggestion.suggestedCapKmh !== null && (
            <div className="sim-ref-actions">
              <button
                type="button"
                className={`btn-ref${form.cap_kmh === suggestion.suggestedCapKmh ? " is-active" : ""}`}
                onClick={() => setForm({ ...form, cap_kmh: suggestion.suggestedCapKmh! })}
              >
                {form.cap_kmh === suggestion.suggestedCapKmh
                  ? `✓ Testing ${suggestion.suggestedCapKmh} km/h`
                  : `Use ${suggestion.suggestedCapKmh} km/h reference cap`}
              </button>
              <span className="muted small">Never auto-applied</span>
            </div>
          )}
        </div>

        <div className="sim-field">
          <div className="row-between">
            <span className="sim-k">Scenario cap · delay trade-off</span>
            <label className="inline-num">
              <input
                type="number"
                min={1}
                max={200}
                value={form.cap_kmh}
                aria-label="Scenario cap (km/h)"
                onChange={(e) => setForm({ ...form, cap_kmh: Number(e.target.value) })}
              />{" "}
              km/h
            </label>
          </div>
          {comparisons.length > 0 && (
            <div className="cap-strip" role="radiogroup" aria-label="Scenario speed cap comparison">
              {comparisons.map((row) => {
                const active = form.cap_kmh === row.capKmh;
                return (
                  <button
                    key={row.capKmh}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`cap-pill${active ? " on" : ""}${row.isSuggested ? " is-ref" : ""}`}
                    onClick={() => setForm({ ...form, cap_kmh: row.capKmh })}
                    title={`Test ${row.capKmh} km/h hypothetical cap (+${fmt(row.addedDelayMin)} min lower-bound delay)`}
                  >
                    <span className="cap-pill-top">
                      <b className="num">{row.capKmh}</b>
                      <small>km/h</small>
                    </span>
                    <span className="cap-pill-delay num">+{fmt(row.addedDelayMin)} min</span>
                    {row.isSuggested && <span className="cap-pill-ref">Ref</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {whatIfInvalid && <p className="field-error">{whatIfInvalid}</p>}
        {step1.state.state === "error" && <Callout tone="warn">Simulation refused: {step1.state.message}</Callout>}

        {step1.shown && (
          <BeforeAfter
            result={step1.shown.out.data}
            train={p.simTrain}
            stale={step1.stale || step1.running}
            flash={step1.justUpdated}
            live={step1.shown.out.origin === "LIVE_API"}
            reason={step1.shown.out.fallbackReason}
          />
        )}
        {!step1.shown && step1.state.state !== "error" && !whatIfInvalid && <p className="muted small">Running…</p>}

        <div className="row-between sim-run-row">
          <span className={`sim-auto-status${step1.justUpdated ? " is-updated" : ""}`} aria-live="polite">
            {step1.running
              ? "Recalculating…"
              : step1.justUpdated
                ? "✓ Recalculated just now"
                : "✓ Auto-updates live on every change"}
          </span>
          <div className="sim-run-actions">
            {p.preset && p.onClearPreset && (
              <button type="button" className="link" onClick={p.onClearPreset}>
                Clear preset
              </button>
            )}
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={!!whatIfInvalid || step1.running}
              onClick={() => step1.fire(true)}
              title="Force a fresh calculation against the simulator API"
            >
              {step1.running ? "Running…" : "Re-run"}
            </button>
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------------------- Step 2 */}
      <DesStep role={p.role} link={link} step1Ready={r1 !== null} />
    </div>
  );
}

/** D-84 plain-English step-by-step explainer for the entire 2-step simulator + reference cap. */
function SimGuidePopover() {
  return (
    <Popover
      label={
        <>
          <span className="sim-q-mark" aria-hidden="true">?</span>
          <span>How this works</span>
        </>
      }
      buttonClass="btn-guide"
      panelClass="sim-guide-pop"
      align="right"
      title="Step-by-step explanation of what this simulator predicts, how it calculates delay, and how the reference speed cap works"
      ariaLabel="How this simulation works"
    >
      {(close) => (
        <div className="sim-guide-body">
          <div className="sim-guide-head">
            <h4>How this simulation works</h4>
            <button type="button" className="tc-close" aria-label="Close guide" onClick={close}>
              ×
            </button>
          </div>
          <ol className="sim-guide-steps">
            <li>
              <div className="sim-guide-step-title">
                <b>1. Hot track from satellite + physics</b>
                <Prov tag="OBSERVED" />
                <Prov tag="MODELED" />
              </div>
              <p>
                Landsat 9 thermal passes (<b>100 m native</b> on a 30 m grid) plus local weather feed the Piloto et al. UIC 60 steel rail model (full sun).
                Cloudy segments (<code>&lt; 50%</code> clear sky) stay <b>GRAY</b> and are never guessed.
              </p>
            </li>
            <li>
              <div className="sim-guide-step-title">
                <b>2. Reference speed cap suggestion</b>
                <Prov tag="HYPOTHETICAL" />
              </div>
              <p>
                When peak modeled rail hits <b>46 °C</b> (AGIFER Sîrca 2022 buckling incident), ORTE highlights a non-binding <b>−20 km/h</b> test cap; at{" "}
                <b>≥ 50 °C</b> (CFR's 24 Jun 2025 summer measure), <b>−30 km/h</b>. It is <b>never auto-applied</b> — you choose which cap to test or compare
                caps side by side.
              </p>
            </li>
            <li>
              <div className="sim-guide-step-title">
                <b>3. Step 1 · Added travel time</b>
                <Prov tag="HYPOTHETICAL" />
              </div>
              <p>
                Sums <code>length ÷ capped speed − length ÷ line speed</code> across each segment's own speed limit. Because braking and re-acceleration are
                omitted, this is a constant-speed <b>lower bound</b>. Everything auto-recalculates live as you click.
              </p>
            </li>
            <li>
              <div className="sim-guide-step-title">
                <b>4. Step 2 · Single-track knock-on</b>
                <Prov tag="HYPOTHETICAL" />
              </div>
              <p>
                <b>72%</b> of Romania's network is single track. A 3-station passing-siding simulator takes Step 1's delay and checks whether an opposing
                train must wait at the siding — turning one train's slow-down into a cascade.
              </p>
            </li>
          </ol>
          <p className="sim-guide-foot">
            <b>Decision support only:</b> strictly <code>HYPOTHETICAL</code> delay sensitivity — never an operational speed order or automated safety directive
            (EU Reg. 402/2013 CSM-RA).
          </p>
        </div>
      )}
    </Popover>
  );
}

function StretchBtn({ on, onClick, title, children }: { on: boolean; onClick: () => void; title?: string; children: ReactNode }) {
  return (
    <button type="button" role="radio" aria-checked={on} className={`preset ${on ? "on" : ""}`} title={title} onClick={onClick}>
      {children}
    </button>
  );
}

// ------------------------------------------------------------------------------------------
// Train picker
// ------------------------------------------------------------------------------------------

function TrainPicker(p: SimulateTabProps & { options: NationalTrainPosition[] }) {
  const [query, setQuery] = useState("");
  const pick = (raw: string) => {
    const q = raw.trim().toLowerCase().replace(/\s+/g, " ");
    if (!q) return false;
    const hit =
      p.options.find((t) => t.train_number.toLowerCase() === q) ??
      p.options.find((t) => t.train_number.toLowerCase().replace(/\s/g, "") === q.replace(/\s/g, ""));
    if (hit) {
      p.onSimTrain(hit.train_number);
      setQuery("");
      return true;
    }
    return false;
  };
  const pos = p.simPosition;
  const st = pos ? trainStyle(pos) : null;
  return (
    <section className="card sim-train" aria-label="Train to simulate">
      <div className="presets" role="radiogroup" aria-label="Flagship trains">
        {FLAGSHIP_SIM_TRAINS.map((f) => (
          <button
            key={f.train_number}
            type="button"
            role="radio"
            aria-checked={p.simTrain === f.train_number}
            className={`preset ${p.simTrain === f.train_number ? "on" : ""}`}
            onClick={() => p.onSimTrain(f.train_number)}
          >
            {f.label}
          </button>
        ))}
      </div>
      <label className="sim-search">
        <span className="sim-k">Any train</span>
        <input
          type="search"
          list="sim-train-list"
          placeholder={`Search ${p.options.length.toLocaleString("en-US")} active trains (e.g. IR 1735)`}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            pick(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            const q = query.trim().toLowerCase();
            const first = p.options.find((t) => t.train_number.toLowerCase().startsWith(q));
            if (first) {
              p.onSimTrain(first.train_number);
              setQuery("");
            }
          }}
        />
      </label>
      <datalist id="sim-train-list">
        {p.options.map((t) => (
          <option key={t.train_number} value={t.train_number}>
            {t.origin} → {t.destination}
          </option>
        ))}
      </datalist>
      <div className="sim-train-meta">
        <b className="num">{p.simTrain}</b>
        {pos && st ? (
          <>
            <span className="muted">
              {pos.origin} → {pos.destination} · {pos.corridor_id ? `on ${pos.corridor_id}` : "off the 100 m corridors"} · circulation{" "}
              <span className="num">{pos.service_date}</span>
            </span>
            <Prov tag={st.provenance} />
          </>
        ) : (
          <span className="muted">not running at the selected time: Step 1 offers a custom distance</span>
        )}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------
// Step 1 result
// ------------------------------------------------------------------------------------------

function BeforeAfter({
  result: r,
  train,
  stale,
  flash,
  live,
  reason,
}: {
  result: WhatIfResult;
  train: string;
  stale: boolean;
  flash: boolean;
  live: boolean;
  reason?: string;
}) {
  const maxMin = Math.max(r.baseline_travel_min, r.scenario_travel_min, 0.001);
  return (
    <div className={`result before-after${stale ? " is-stale" : ""}${flash ? " ba-flash" : ""}`} aria-live="polite">
      <div className="ba-grid">
        <div className="ba-cell">
          <span className="ba-k">Normal running time</span>
          <span className="ba-v num">{fmt(r.baseline_travel_min)} min</span>
        </div>
        <span className="ba-arrow" aria-hidden="true">→</span>
        <div className="ba-cell">
          <span className="ba-k">Capped running time</span>
          <span className="ba-v num">{fmt(r.scenario_travel_min)} min</span>
        </div>
      </div>
      <p className="ba-delta">
        <span className="delta num">+{fmt(r.added_delay_min)} min</span> added delay for <b className="num">{train}</b> over{" "}
        <span className="num">{kmLabel(r.total_restricted_km)}</span>
      </p>
      <div className="bars" aria-hidden="true">
        <div className="bar-row">
          <span className="bar-k">Normal</span>
          <span className="bar-track">
            <span className="bar bar-base" style={{ width: `${(r.baseline_travel_min / maxMin) * 100}%` }} />
          </span>
        </div>
        <div className="bar-row">
          <span className="bar-k">With cap</span>
          <span className="bar-track">
            <span className="bar bar-hypo" style={{ width: `${(r.scenario_travel_min / maxMin) * 100}%` }} />
          </span>
        </div>
      </div>
      <div className="row-between">
        <SourceChip live={live} liveLabel="P3 simulator · live" fallbackLabel="Local preview" reason={reason} />
        <span className="muted small">constant speed: a lower bound</span>
      </div>
      <Callout tone="hypo" info={r.disclaimer}>
        Hypothetical scenario cap for delay sensitivity. Not an operational speed order.
      </Callout>
    </div>
  );
}

// ------------------------------------------------------------------------------------------
// Step 2 · schematic single-track DES, auto-linked to Step 1
// ------------------------------------------------------------------------------------------

function DesStep({ role, link, step1Ready }: { role: StaffRole; link: Step1Link; step1Ready: boolean }) {
  const [trainB, setTrainB] = useState(() => defaultOpposingTrain(link.train_number));
  const [linkMode, setLinkMode] = useState<DesLinkMode>("SYNC");
  const [base, setBase] = useState<DesSimulationRequest>({ ...DES_DEFAULT_REQUEST });
  const lastA = useRef(link.train_number);
  useEffect(() => {
    if (lastA.current === link.train_number) return;
    lastA.current = link.train_number;
    setTrainB(defaultOpposingTrain(link.train_number));
  }, [link.train_number]);

  const req = linkedDesRequest(base, link, trainB, linkMode);
  const invalid = validateDes(req);
  const waiting = linkMode === "SYNC" && !step1Ready;
  const des = useAutoRun<DesSimulationRequest, DesSimulationResult>(invalid || waiting ? null : req, runDes, role);
  const shown = des.shown;
  const ranReq = shown ? (JSON.parse(shown.key) as DesSimulationRequest) : null;
  const result = shown ? shown.out.data : null;
  const local = ranReq ? localDes(ranReq) : null;
  const mismatch = shown?.out.origin === "LIVE_API" && local && result ? !desMatchesLocal(result, local.result) : false;
  const takeaway = result && local && ranReq ? desTakeaway(ranReq, result, local.plannedWaitMin) : null;
  const waits = result && local ? splitWaits(result, local.plannedWaitMin) : [];
  const knock = result?.trains[1]?.total_delay_min ?? null;

  const field = (k: keyof DesSimulationRequest, label: string, unit: string, step = 1) => (
    <label>
      <span>{label}</span>
      <span className="input-unit">
        <input type="number" min={0} step={step} value={base[k] as number} onChange={(e) => setBase({ ...base, [k]: Number(e.target.value) })} />
        {unit}
      </span>
    </label>
  );

  return (
    <details className="card card-hypo sim-step step-collapse" open aria-label="Step 2: knock-on delay on single track">
      <summary className="card-head">
        <h3>
          <span className="step-n">2</span>Knock-on on single track
        </h3>
        <span className="step-sum muted small num">
          {knock !== null ? `${trainB} +${fmt(knock)} min` : waiting ? "waiting for Step 1" : ""}
        </span>
        <Prov tag="HYPOTHETICAL" />
      </summary>

      <div className="sim-field">
        <span className="sim-k">Train A delay</span>
        <div className="seg seg-link" role="radiogroup" aria-label="Step 2 lateness of the capped train">
          <button
            type="button"
            role="radio"
            aria-checked={linkMode === "SYNC"}
            className={linkMode === "SYNC" ? "on" : ""}
            onClick={() => setLinkMode("SYNC")}
            title="Sync from Step 1: train A is late by Step 1's added delay"
          >
            Sync Step 1{link.added_delay_min !== null ? ` · +${fmt(link.added_delay_min)} min` : ""}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={linkMode === "CANONICAL"}
            className={linkMode === "CANONICAL" ? "on" : ""}
            onClick={() => setLinkMode("CANONICAL")}
            title="Reset to the canonical Demo Day scenario: cap + 10 min late"
          >
            Canonical +{CANONICAL_DES_DELAY_MIN} min
          </button>
        </div>
      </div>
      <div className="sim-field">
        <label className="sim-search">
          <span className="sim-k">Opposing train B</span>
          <input type="search" list="sim-train-list" value={trainB} aria-label="Opposing train B" onChange={(e) => setTrainB(e.target.value)} />
        </label>
      </div>
      <p className="muted small num">
        {req.train_a_id} capped at {req.train_a_capped_speed_kmh} km/h on a {req.baseline_speed_kmh} km/h section, late by +{fmt(req.train_a_initial_delay_min)} min ·{" "}
        {req.train_b_id} on time.
      </p>
      <TrackDiagram a={req.train_a_id} b={req.train_b_id} km={req.section_length_km} />

      {invalid && <p className="field-error">{invalid}</p>}
      {des.state.state === "error" && <Callout tone="warn">Simulation refused: {des.state.message}</Callout>}
      {!shown && !invalid && des.state.state !== "error" && <p className="muted small">{waiting ? "Waiting for Step 1…" : "Running…"}</p>}

      {shown && result && local && ranReq && takeaway && (
        <div className={`result${des.stale || des.running ? " is-stale" : ""}`} aria-live="polite">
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
            <SourceChip live={shown.out.origin === "LIVE_API"} liveLabel="P3 simulator · live" fallbackLabel="Local preview" reason={shown.out.fallbackReason} />
            <span className="muted small num">
              {result.conflicts_detected} station hold{result.conflicts_detected === 1 ? "" : "s"} · secondary +{fmt(result.secondary_delay_min)} min
            </span>
          </div>
          <Callout tone="hypo" info={result.disclaimer}>
            <code>{result.topology_label}</code> · didactic schematic of a passing siding. Not an operational dispatching engine.
          </Callout>
        </div>
      )}

      <details className="disclose">
        <summary>Adjust the section</summary>
        <div className="fields fields-2">
          {field("section_length_km", "Section length", "km", 0.5)}
          {field("train_b_scheduled_departure_offset_min", `${req.train_b_id} departs at`, "min")}
          {field("crossing_clearance_min", "Crossing clearance", "min", 0.5)}
        </div>
      </details>
    </details>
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
      <figcaption className="st-key">
        <span>
          <b>Dashed</b> = planned timetable · <b>Solid</b> = delayed run · <b>Thick bar</b> = waiting at passing siding
        </span>
        <span className="st-axis-note">time in minutes →</span>
      </figcaption>
    </figure>
  );
}

