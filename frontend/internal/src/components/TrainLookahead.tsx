/**
 * D-76 Step 3B "Next 15 km Ahead of Train" dispatcher lookahead strip. Every figure keeps its own
 * unit and evidence kind (OBSERVED LST / MODELED rail / independent hazard count); the button only
 * pre-fills a HYPOTHETICAL What-If scenario.
 */
import type { AheadSlice, LookaheadStats } from "../lib/lookahead";
import { SIM_CAP_KMH } from "../lib/lookahead";
import { compactIds } from "../lib/thermal";
import { trainStyle } from "../lib/trains";
import type { NationalTrainPosition } from "../types/contracts";
import { Info, Prov } from "./ui";

export type SignalsState = "ok" | "loading" | "unscreened";

export function TrainLookahead({
  train,
  slice,
  stats,
  towards,
  railToday,
  signalsState,
  hotCount,
  onSimulate,
  onFocusSegment,
}: {
  train: NationalTrainPosition;
  slice: AheadSlice;
  stats: LookaheadStats;
  /** Station name in the travel direction (corridor terminus or origin). */
  towards: string;
  railToday: boolean;
  signalsState: SignalsState;
  hotCount: number;
  onSimulate: (() => void) | null;
  onFocusSegment: (id: string) => void;
}) {
  const st = trainStyle(train);
  const seg = (id: string) => (
    <button type="button" className="link num" onClick={() => onFocusSegment(id)}>
      {id.replace(/^M\d+_SEG_0*/, "#")}
    </button>
  );
  return (
    <section className="card lookahead" aria-label={`Next ${slice.coveredKm.toFixed(0)} km ahead of ${train.train_number}`}>
      <header className="card-head">
        <h3>
          Next <span className="num">{slice.coveredKm.toFixed(1)}</span> km ahead of {train.train_number}
        </h3>
        <Prov tag={st.provenance} />
      </header>
      <p className="muted small la-sub">
        <span className="la-sw" style={{ background: st.color }} aria-hidden="true" />
        {st.label} · km <span className="num">{slice.fromKm.toFixed(1)}</span> → <span className="num">{slice.toKm.toFixed(1)}</span>{" "}
        towards {towards}
        {slice.reachesTerminus ? " (corridor end)" : ""} · <span className="num">{stats.segmentCount}</span> segments
      </p>
      <div className="la-grid">
        <div className="la-tile">
          <span className="la-k">
            Peak surface <Prov tag="OBSERVED" />
          </span>
          <span className="la-v num">{stats.peakLst ? `${stats.peakLst.c.toFixed(1)} °C` : "—"}</span>
          <span className="la-s">{stats.peakLst ? seg(stats.peakLst.segment_id) : "no readable segment"}</span>
        </div>
        <div className="la-tile">
          <span className="la-k">
            Peak rail, sun <Prov tag="MODELED" />
          </span>
          <span className="la-v num">{stats.peakRail ? `${stats.peakRail.c.toFixed(1)} °C` : "—"}</span>
          <span className="la-s">{railToday ? "today's weather" : "scene-day weather"}</span>
        </div>
        <div className="la-tile">
          <span className="la-k">
            ≥ 46 / 50 °C <Prov tag="MODELED" />
          </span>
          <span className={`la-v num${stats.railAtLeast46.length ? " la-hot" : ""}`}>
            {stats.railAtLeast46.length} / {stats.railAtLeast50.length}
          </span>
          <span className="la-s">rail · AGIFER / CFR refs</span>
        </div>
        <div className="la-tile">
          <span className="la-k">
            Cloud-blind <Prov tag="OBSERVED" />
          </span>
          <span className={`la-v num${stats.gray.length ? " la-gray" : ""}`}>{stats.gray.length}</span>
          <span className="la-s">{stats.missing.length ? `GRAY · ${stats.missing.length} not observed` : "GRAY < 50 % clear"}</span>
        </div>
        <div className="la-tile">
          <span className="la-k">≥ 2 signals</span>
          <span className="la-v num">
            {signalsState === "ok" && stats.multiHazard ? stats.multiHazard.length : signalsState === "loading" ? "…" : "—"}
          </span>
          <span className="la-s">
            {signalsState === "ok" ? "independent layers" : signalsState === "loading" ? "loading signals" : "screened on M300 only"}
          </span>
        </div>
      </div>
      {stats.railAtLeast46.length > 0 && (
        <p className="small la-list">
          Modeled ≥ 46 °C ahead: <span className="num">{compactIds(stats.railAtLeast46)}</span>
        </p>
      )}
      <div className="la-actions">
        <button
          type="button"
          className="btn-hypo"
          disabled={!onSimulate}
          onClick={() => onSimulate?.()}
          title={onSimulate ? "Opens Simulate with these segments pre-selected (HYPOTHETICAL)" : "No segment ahead reaches the 46 °C modeled reference"}
        >
          Simulate {SIM_CAP_KMH} km/h cap ahead
          {hotCount > 0 && <span className="num"> · {hotCount} seg</span>}
        </button>
        <Info label="About the lookahead">
          The window starts at {train.train_number}'s current position ({st.label}) and follows its direction of travel along
          the OSM track geometry. Observed surface temperature, modeled rail temperature and hazard signals are counted
          separately and never combined into one score. The button opens a hypothetical scenario cap over the segments whose
          modeled full-sun rail temperature reaches the 46 °C AGIFER reference: delay sensitivity for inspection planning,
          not an operational speed order.
        </Info>
      </div>
    </section>
  );
}
