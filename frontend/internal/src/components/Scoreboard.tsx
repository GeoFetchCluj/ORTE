import { useMemo } from "react";
import { formatUtc } from "../lib/schedule";
import {
  GROUP_LABEL,
  KPI_DEFS,
  crossCheckDiffers,
  statusLabel,
  type KpiGroup,
  type KpiRow,
  type LocalContext,
} from "../lib/scoreboard";
import type { SharpeningLoad } from "../lib/sharpening";
import { CANONICAL_WHAT_IF, DES_DEFAULT_REQUEST, localDes, localWhatIf } from "../lib/simulators";
import type { JuryScoreboardResponse } from "../types/contracts";
import { IconClose } from "./icons";
import { Benchmark } from "./InspectTab";
import { Info, Prov, Skeleton, SourceChip, fmt } from "./ui";

interface ScoreboardProps {
  loading: boolean;
  rows: KpiRow[];
  live: boolean;
  generatedAt: string | null;
  fallbackReason?: string;
  ctx: LocalContext;
  scenarios?: JuryScoreboardResponse["scenario_breakdown"];
  sharpening: SharpeningLoad;
  onClose: () => void;
}

const GROUPS: KpiGroup[] = ["coverage", "simulation", "passenger", "governance"];
const footnoteNo = new Map(KPI_DEFS.map((d, i) => [d.key, i + 1]));

function formatValue(row: KpiRow): string {
  const v = row.value;
  if (v === null) return "Pending";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return fmt(v, row.def.decimals);
}

export function Scoreboard(p: ScoreboardProps) {
  // Canonical HYPOTHETICAL reference cases (same formulas as P3, D-37) — shown as context,
  // never substituted for P3's scenario-set totals.
  const refs = useMemo(() => {
    const wi = localWhatIf({ train_number: "IRN 473", restrictions: [{ segment_id: "M300_SEG_116", ...CANONICAL_WHAT_IF }] });
    const d0 = localDes(DES_DEFAULT_REQUEST).result;
    const d10 = localDes({ ...DES_DEFAULT_REQUEST, train_a_initial_delay_min: 10 }).result;
    return { wi, d0, d10 };
  }, []);

  const counts = {
    LIVE: p.rows.filter((r) => r.status === "LIVE").length,
    LOCAL: p.rows.filter((r) => r.status === "LOCAL").length,
    PENDING: p.rows.filter((r) => r.status === "PENDING").length,
  };

  return (
    <section className="scoreboard" aria-labelledby="sb-title">
      <header className="sb-head">
        <div>
          <h2 id="sb-title">Jury scoreboard</h2>
          <p className="muted">
            Corridor M300 · deterministic KPIs from committed artifacts
            {p.generatedAt && (
              <>
                {" "}
                · generated <span className="num">{formatUtc(p.generatedAt)}</span>
              </>
            )}
          </p>
        </div>
        <div className="sb-head-right">
          <SourceChip
            live={p.live}
            liveLabel="P3 scoreboard · :8001"
            fallbackLabel="Computed locally · P3 /scoreboard pending"
            reason={p.fallbackReason}
          />
          <span className="sb-counts num" title="KPI sources">
            {counts.LIVE > 0 && <span className="c-live">{counts.LIVE} live</span>}
            {counts.LOCAL > 0 && <span className="c-local">{counts.LOCAL} local</span>}
            {counts.PENDING > 0 && <span className="c-pending">{counts.PENDING} pending</span>}
          </span>
          <button type="button" className="icon-btn" onClick={p.onClose} aria-label="Back to map (Esc)" title="Back to map (Esc)">
            <IconClose />
          </button>
        </div>
      </header>

      {p.loading ? (
        <Skeleton lines={8} />
      ) : (
        <>
          {GROUPS.map((g) => (
            <div key={g} className="sb-group">
              <h3 className="sb-group-title">{GROUP_LABEL[g]}</h3>
              <div className="sb-grid">
                {p.rows
                  .filter((r) => r.def.group === g)
                  .map((r) => (
                    <KpiCard key={r.def.key} row={r} />
                  ))}
              </div>
              {g === "coverage" && p.ctx.sceneDates.length > 0 && (
                <p className="sb-context muted small">
                  Archived Landsat 9 scenes: <span className="num">{p.ctx.sceneDates.join(" · ")}</span>. These are archive
                  observations, not live telemetry; satellite LST is corridor surface temperature (100 m native, 30 m
                  grid), not rail temperature.
                </p>
              )}
              {g === "simulation" && p.scenarios && p.scenarios.length > 0 && (
                <p className="sb-context muted small">
                  P3 canonical suite:{" "}
                  {p.scenarios.map((sc, i) => (
                    <span key={sc.scenario_id}>
                      {i > 0 && " · "}
                      <code>{sc.scenario_id}</code> <span className="num">+{fmt(sc.added_delay_min)} min</span>
                      {sc.conflicts_detected > 0 && <span className="num">, {sc.conflicts_detected} hold</span>}
                    </span>
                  ))}
                  . Hypothetical scenario caps, never operational orders.
                </p>
              )}
              {g === "simulation" && !(p.scenarios && p.scenarios.length > 0) && (
                <p className="sb-context muted small">
                  Reference cases (same formulas as P3, D-37): What-If 10 km · 100 → 60 km/h ={" "}
                  <span className="num">+{fmt(refs.wi.added_delay_min)} min</span>; DES defaults ={" "}
                  <span className="num">{refs.d0.conflicts_detected}</span> hold, A{" "}
                  <span className="num">+{fmt(refs.d0.trains[0].total_delay_min)} min</span>; A 10 min late ={" "}
                  <span className="num">+{fmt(refs.d10.secondary_delay_min)} min</span> secondary on{" "}
                  {refs.d10.trains[1].train_id}. Hypothetical scenario caps, never operational orders.
                </p>
              )}
            </div>
          ))}

          <div className="sb-group">
            <h3 className="sb-group-title">
              AI thermal sharpening · Sentinel-3 1 km → 100 m <Prov tag="MODELED" />
            </h3>
            {p.sharpening.state === "ok" ? (
              <div className="sb-bench">
                <Benchmark data={p.sharpening.data} />
              </div>
            ) : (
              <p className="sb-context muted small">
                {p.sharpening.state === "loading" ? "Loading…" : `Not available: ${p.sharpening.reason}. No offline substitute.`}
              </p>
            )}
          </div>

          <ol className="sb-notes">
            {p.rows.map((r) => (
              <li key={r.def.key} id={`sb-note-${footnoteNo.get(r.def.key)}`}>
                <b>{r.def.label}.</b> {r.method}
                {r.source && (
                  <>
                    {" "}
                    <span className="sb-src">Source: {r.source}</span>
                  </>
                )}
              </li>
            ))}
          </ol>
          <p className="sb-safety">
            Inspection priority screening only. CFR's ≥ 50 °C heat measure is not a buckling threshold (AGIFER
            Sîrca–Podu Iloaiei, 46 °C, 2022); operational speed orders require EU Reg. 402/2013 assessment.
          </p>
        </>
      )}
    </section>
  );
}

function KpiCard({ row }: { row: KpiRow }) {
  const { def, status } = row;
  const n = footnoteNo.get(def.key);
  const isPct = def.unit === "%" && typeof row.value === "number";
  const differs = crossCheckDiffers(row);
  return (
    <article className={`kpi kpi-${status.toLowerCase()}`}>
      <header className="kpi-head">
        <span className="kpi-label">
          {def.label}
          <a className="kpi-fn" href={`#sb-note-${n}`} aria-label={`Methodology note ${n}`}>
            {n}
          </a>
        </span>
        {def.prov ? <Prov tag={def.prov} /> : <span className="gov">CHECK</span>}
      </header>
      <div className={`kpi-value ${row.value === null ? "is-pending" : ""}`}>
        <span className={row.value === null ? "" : "num"}>{formatValue(row)}</span>
        {row.value !== null && def.unit && typeof row.value === "number" && <span className="kpi-unit">{def.unit}</span>}
        <Info label={`How ${def.label} is measured`}>
          {row.method}
          {row.source && <span className="sb-src"> Source: {row.source}</span>}
        </Info>
      </div>
      {isPct && (
        <span className="kpi-meter" aria-hidden="true">
          <span style={{ width: `${Math.max(0, Math.min(100, row.value as number))}%` }} />
        </span>
      )}
      <footer className="kpi-foot">
        <span className={`kpi-status st-${status.toLowerCase()}`}>{statusLabel(row)}</span>
        {status === "LIVE" && row.crossCheck !== undefined && (
          <span className={`kpi-check ${differs ? "is-diff" : ""}`}>
            {differs
              ? `browser recompute ${typeof row.crossCheck === "number" ? fmt(row.crossCheck, def.decimals) : String(row.crossCheck)}`
              : "browser recompute matches"}
          </span>
        )}
      </footer>
    </article>
  );
}
