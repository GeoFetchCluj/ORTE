import { useState, type ReactNode } from "react";
import {
  AGIFER_BUCKLING_REFERENCE_C,
  CFR_HEAT_MEASURE_C,
  T_NEUTRAL_MAX_C,
  T_NEUTRAL_MIN_C,
  idealAxialStressMpa,
} from "../lib/physics";
import { addDays, formatMeters, formatUtc, stopDayOffset } from "../lib/schedule";
import { THERMAL_ANOMALY_ACTIVE_C } from "../lib/hazards";
import {
  BRAZI_PROOF_IDS,
  benchmark,
  errorVsLandsat,
  modelLabel,
  rowFor,
  subPixelProof,
  type SharpeningLoad,
} from "../lib/sharpening";
import type { StoryId } from "../lib/story";
import {
  CONFIDENCE_RANGE,
  INSUFFICIENT_LABEL,
  SENSOR_LABEL,
  THERMAL_CONFIDENCE_BASIS,
  formatThermalResolution,
  segmentColor,
  thermalConfidence,
  thermalStatus,
  type SceneSummary,
  type ThermalConfidence,
} from "../lib/thermal";
import type {
  CorridorCatalogEntry,
  LiveRailStressSegment,
  RailSegment,
  Sentinel3BackdropMeta,
  SegmentThermalObservation,
  ThermalSharpeningResponse,
  TrainSchedule,
  TrainScheduleStop,
} from "../types/contracts";
import { compactIds } from "../lib/thermal";
import type { ViewSummary } from "../lib/corridorView";
import type { NationalNetworkMeta, NationalRailProps } from "../lib/national";
import { IconArrowRight, IconClose } from "./icons";
import { LiveConditionsCard } from "./LiveConditionsCard";
import { LiveRailCard, LiveRailSummaryLine } from "./LiveRailCard";
import type { LiveRailSummary } from "../lib/liveRail";
import { NationalTrackCard, RailHeatTriage } from "./NationalTrack";
import { Callout, Info, Kv, Prov, Skeleton, Stat, fmt, signed } from "./ui";
import type { LiveLoad } from "../lib/live";

type CorridorRow = CorridorCatalogEntry & { loadedSegments: number };

interface InspectTabProps {
  loading: boolean;
  macro: boolean;
  segment: RailSegment | null;
  obs: SegmentThermalObservation | undefined;
  scene: SceneSummary | null;
  schedule: TrainSchedule | null;
  linkedStops: TrainScheduleStop[];
  sharedNeighborIds: string[];
  tNeutral: number;
  onTNeutral: (v: number) => void;
  onSelectSegment: (id: string | null) => void;
  onFocusSegment: (id: string) => void;
  overview: { sceneValid: number; sceneTotal: number; anchorValid: number; anchorGray: number; anchorTotal: number };
  sharpening: SharpeningLoad;
  backdropMeta: Sentinel3BackdropMeta | null;
  backdropReason: string | null;
  networkLines: number | null;
  networkKm: number | null;
  corridors: CorridorRow[];
  onSelectCorridor: (c: CorridorRow) => void;
  onRunStory: (id: StoryId) => void;
  /** D-56 national macro rail selected on the map (takes precedence over the overview). */
  nationalSelected: NationalRailProps | null;
  natMeta: NationalNetworkMeta;
  nationalRamp?: ReadonlyArray<readonly [number, string]>;
  corridorRamp?: ReadonlyArray<readonly [number, string]>;
  hotspots: NationalRailProps[];
  onPickNational: (macroId: string) => void;
  onClearNational: () => void;
  onDeepInspect: (macroId: string) => void;
  /** D-58: the corridor whose 100 m view is active (M300, M800 or M500). */
  activeCorridor: CorridorRow | null;
  viewSummary: ViewSummary;
  unionView: boolean;
  /** D-61: live right now Open-Meteo weather + UIC 60 rail stress + EMSC earthquakes. */
  liveConditions: LiveLoad;
  onRefreshLive: () => void;
  /** D-67 Today · Rail mode is colouring the map: the selected segment's MODELED row (null = none). */
  liveRail: { row: LiveRailStressSegment | null; anchors: number } | null;
  /** D-67 corridor roll-up of today's modeled rail, while Today · Rail is on. */
  liveRailSummary: { s: LiveRailSummary; fetchedAt: string } | null;
  /** D-76 along-track profile + train lookahead for the open deep corridor (null in Macro). */
  deck?: ReactNode;
  /** D-76 one-click printable inspection brief for the open corridor. */
  onExportBrief?: (() => void) | null;
}

function ExportBriefButton({ onExport }: { onExport?: (() => void) | null }) {
  if (!onExport) return null;
  return (
    <button type="button" className="btn-brief" onClick={onExport} title="Open a print-ready inspection brief for this corridor (works offline)">
      Export brief
    </button>
  );
}

/** Primary anchor corridor (IRN 473 timetable + Brazi–Buftea sub-pixel proof). */
const PRIMARY_CORRIDOR = "M300";

/** Linear 0–60 °C scale for the rail-temperature comparison bar. */
const AXIS_MAX = 60;
const pct = (t: number) => `${Math.max(0, Math.min(100, (t / AXIS_MAX) * 100))}%`;
const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export function InspectTab(p: InspectTabProps) {
  if (p.nationalSelected)
    return (
      <NationalTrackCard
        p={p.nationalSelected}
        meta={p.natMeta}
        ramp={p.nationalRamp}
        onClose={p.onClearNational}
        onDeepInspect={p.onDeepInspect}
      />
    );
  if (p.loading) return <Skeleton lines={6} />;
  if (!p.segment) return p.macro ? <NationalOverview {...p} /> : <CorridorOverview {...p} />;

  const { segment, obs, schedule } = p;
  const status = thermalStatus(obs);
  const conf = thermalConfidence(obs);
  const linked = p.linkedStops[0];
  // IRN 473 is M300's anchor train; other corridors' trains live in the Trains tab.
  const onM300 = segment.corridor_id === PRIMARY_CORRIDOR;
  const corridor = p.corridors.find((c) => c.corridor_id === segment.corridor_id) ?? null;
  const trainDate = onM300 ? (schedule?.trip_key.service_date ?? null) : null;
  const anomaly = obs?.lst_anomaly_c ?? null;
  const hot = status === "VALID" && anomaly !== null && anomaly >= THERMAL_ANOMALY_ACTIVE_C;

  return (
    <div className="tab-body">
      {/* Hero ------------------------------------------------------------------- */}
      <header className="hero">
        <div className="hero-text">
          <h2 className="hero-title">
            {segment.from_station} → {segment.to_station}
          </h2>
          <div className="hero-id num">{segment.segment_id}</div>
        </div>
        <div className="hero-actions">
          <ExportBriefButton onExport={p.onExportBrief} />
          <button type="button" className="icon-btn" onClick={() => p.onSelectSegment(null)} aria-label="Clear selection (Esc)" title="Clear selection (Esc)">
            <IconClose />
          </button>
        </div>
      </header>

      {p.liveRail && (
        <>
          <LiveRailCard row={p.liveRail.row} anchors={p.liveRail.anchors} />
          <h3 className="evidence-k">
            Archived satellite · Landsat 9 <Prov tag="OBSERVED" />
          </h3>
        </>
      )}

      {!obs ? (
        <>
          <Callout tone="gray">No Landsat 9 observation for this segment in the selected scene.</Callout>
          {p.deck}
        </>
      ) : (
        <>
          {/* Lead: one number, one sentence --------------------------------------------- */}
          <section className={`lead ${status === "VALID" ? "" : "lead-gray"}`} aria-label="Corridor surface temperature">
            <div className="lead-row">
              <div className="lead-value">
                {status === "VALID" ? (
                  <>
                    <span className="swatch swatch-lg" style={{ background: segmentColor(obs, p.corridorRamp) }} aria-hidden="true" />
                    <span className="big num">{fmt(obs.lst_median_c as number)}</span>
                    <span className="big-unit">°C</span>
                  </>
                ) : (
                  <span className="big-gray">{INSUFFICIENT_LABEL}</span>
                )}
              </div>
              <div className="lead-badges">
                <Prov tag="OBSERVED" />
                <ConfidencePill conf={conf} pct={obs.valid_coverage_pct} />
              </div>
            </div>
            <p className="lead-label">Ground surface around the track · Landsat 9, {shortDate(obs.acq_time_utc)}</p>
            <div className="takeaway">
              {status !== "VALID" ? (
                <>
                  Too cloudy to read: only <span className="num">{fmt(obs.valid_coverage_pct, 0)} %</span> clear sky. No
                  temperature is shown or guessed.
                </>
              ) : hot ? (
                <>
                  <b>Hot spot.</b> <span className="num">{signed(anomaly!)} °C</span> above the corridor median in this scene,
                  which flags it for inspection priority.
                </>
              ) : (
                <>
                  <span className="num">{signed(anomaly ?? 0)} °C</span> versus the corridor median in this scene: below the
                  +5 °C screening rule, not flagged.
                </>
              )}{" "}
              <Info label="Why this is not rail temperature">
                Satellite LST is the mixed surface temperature of the corridor (ballast, sleepers, vegetation, urban
                fabric). Two 7 cm rail heads over 100 m fill about 0.14 % of a 100 m native pixel, so this is <b>not</b>{" "}
                steel rail temperature. Landsat 9 thermal is {formatThermalResolution(obs.source_sensor, obs.native_resolution_m)}.
              </Info>
            </div>
          </section>

          {p.sharedNeighborIds.length > 0 && (
            <Callout
              tone="shared"
              info={`Adjacent segments inside the same 100 m native thermal pixel group (${obs.shared_pixel_group}) draw on the same radiometric signal. Count them as one finding, not several.`}
            >
              {`Shares one 100 m pixel group with ${p.sharedNeighborIds.length} neighbouring segment${p.sharedNeighborIds.length > 1 ? "s" : ""} `}
              (<span className="num">{compactIds(p.sharedNeighborIds)}</span>). One finding, not {p.sharedNeighborIds.length + 1}.
            </Callout>
          )}

          {p.deck}

          <Sharpening
            segmentId={segment.segment_id}
            corridorId={segment.corridor_id}
            sceneId={obs.scene_id}
            load={p.sharpening}
            onFocusSegment={p.onFocusSegment}
          />

          <RailModel obs={obs} tNeutral={p.tNeutral} onTNeutral={p.onTNeutral} />
        </>
      )}

      {/* Dates & distances: always side by side, never merged (Guardrail 2) ------------- */}
      <div className="ctx-grid">
        <div className="ctx">
          <span className="ctx-k">Train circulation date</span>
          <span className="ctx-v num">{trainDate ?? "—"}</span>
          <span className="ctx-s">
            {!onM300
              ? `${corridor?.anchor_train ?? "Anchor train"}: see the Trains tab`
              : linked && trainDate && linked.arrival_local
                ? `IRN 473 at ${linked.station_name}: ${addDays(trainDate, stopDayOffset(linked))} ${linked.arrival_local}`
                : "IRN 473 origin date"}
          </span>
        </div>
        <div className="ctx">
          <span className="ctx-k">Archived scene date</span>
          <span className="ctx-v num">{obs ? formatUtc(obs.acq_time_utc) : "—"}</span>
          <span className="ctx-s">
            Landsat 9 {obs?.pass_type === "NIGHT" ? "night" : "day"} pass{obs ? ` · ${obs.scene_id.slice(10, 16)}` : ""}
          </span>
        </div>
        <div className="ctx">
          <span className="ctx-k">OSM geometric distance</span>
          <span className="ctx-v num">
            {formatMeters(segment.geom_dist_start_m)}–{formatMeters(segment.geom_dist_end_m).replace(" m", "")}
          </span>
          <span className="ctx-s">along the OSM track line</span>
        </div>
        <div className="ctx">
          <span className="ctx-k">Official CFR km</span>
          <span className="ctx-v num">
            {segment.official_cfr_km ?? (linked?.official_cfr_km != null ? `Σ ${linked.official_cfr_km.toFixed(3)}` : "—")}
          </span>
          <span className="ctx-s">
            {segment.official_cfr_km
              ? "Official segment kilometrage"
              : linked?.official_cfr_km != null
                ? `Timetable km at ${linked.station_name}`
                : "Not assigned for this segment"}
          </span>
        </div>
      </div>

      {obs && (
        <details className="disclose obs-details">
          <summary>
            Observation details
            <span className="obs-chip num">
              {obs.source_sensor === "LANDSAT9_TIRS2" ? "L9 100 m native" : formatThermalResolution(obs.source_sensor, obs.native_resolution_m)} ·{" "}
              {fmt(obs.valid_coverage_pct, 0)} % clear
            </span>
          </summary>
          <Kv
            rows={[
              ["Sensor", SENSOR_LABEL[obs.source_sensor]],
              ["Thermal resolution", formatThermalResolution(obs.source_sensor, obs.native_resolution_m)],
              ["Clear-sky coverage", <span className="num">{fmt(obs.valid_coverage_pct)} %</span>],
              ["Native pixels", <span className="num">{obs.native_pixel_count}</span>],
              ["Pixel group", <code>{obs.shared_pixel_group}</code>],
              ["Scene ID", <code className="wrap">{obs.scene_id}</code>],
              ["Geometry CRS", <code>{segment.crs}</code>],
            ]}
          />
        </details>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------
// D-48 confidence pill
// ------------------------------------------------------------------------------------------

export function ConfidencePill({ conf, pct, basis }: { conf: ThermalConfidence; pct?: number | null; basis?: string | null }) {
  return (
    <span className={`conf conf-${conf.toLowerCase()}`}>
      <span className="conf-dots" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <i key={i} className={i < { HIGH: 3, MEDIUM: 2, LOW: 1, INSUFFICIENT: 0 }[conf] ? "on" : ""} />
        ))}
      </span>
      {conf === "INSUFFICIENT" ? "GRAY" : conf}
      {pct != null && <span className="conf-pct num">{fmt(pct, 0)} % clear</span>}
      <Info label={`Thermal confidence ${conf}: ${CONFIDENCE_RANGE[conf]}`}>
        <b>Observation confidence: {conf}</b> ({CONFIDENCE_RANGE[conf]}). {basis ?? THERMAL_CONFIDENCE_BASIS}
      </Info>
    </span>
  );
}

// ------------------------------------------------------------------------------------------
// D-52 AI thermal sharpening (MODELED)
// ------------------------------------------------------------------------------------------

function Sharpening({
  segmentId,
  corridorId,
  sceneId,
  load,
  onFocusSegment,
}: {
  segmentId: string;
  corridorId: string;
  sceneId: string | null;
  load: SharpeningLoad;
  onFocusSegment: (id: string) => void;
}) {
  const [proof, setProof] = useState(false);
  if (load.state === "loading") return null;

  if (load.state === "unavailable") {
    return (
      <section className="card card-mod" aria-label="AI thermal sharpening">
        <header className="card-head">
          <h3>AI thermal sharpening · 1 km → 100 m</h3>
          <Prov tag="MODELED" />
        </header>
        <p className="muted small">
          Not available: {load.reason}. Nothing is substituted offline; the Landsat 9 value above is unaffected.
        </p>
      </section>
    );
  }

  // On M300, the model was checked on ONE clear day (9 Jul 2024); never pair it with the cloudy Jul 25 scene.
  // On M800/M500 (D-62), no Landsat 9 overpass flew on 9 Jul 2024, so the model provides zero-shot gap-filling.
  if (corridorId === PRIMARY_CORRIDOR && sceneId && sceneId !== load.data.summary.scene_l9_id) {
    return (
      <section className="card card-mod" aria-label="AI thermal sharpening">
        <header className="card-head">
          <h3>AI thermal sharpening · 1 km → 100 m</h3>
          <Prov tag="MODELED" />
        </header>
        <p className="muted small">
          Computed for the clear {shortDate(load.data.summary.acq_time_l9_utc)} scene only. Select that scene (or press{" "}
          <kbd>2</kbd>) to compare it with Landsat 9. Clouds are never filled by the model.
        </p>
      </section>
    );
  }
  const row = rowFor(load.data, segmentId);
  const err = row ? errorVsLandsat(row) : null;
  const hasSameDayL9 = row !== null && row.l9_100m_observed_lst_c !== null;
  const winner = load.data.summary.models.find((m) => m.model_name === load.data.summary.winning_model);

  return (
    <section className="card card-mod" aria-label="AI thermal sharpening">
      <header className="card-head">
        <h3>
          AI thermal sharpening · 1 km → 100 m{!hasSameDayL9 && row ? " (gap-fill)" : ""}
        </h3>
        <Prov tag="MODELED" />
      </header>
      <p className="lede">
        {hasSameDayL9
          ? "A neural network turns the coarse daily 1 km Sentinel-3 reading into a 100 m estimate, using only Sentinel-2 land cover and terrain. Landsat 9 checks how close it gets."
          : `Zero-shot ${shortDate(load.data.summary.acq_time_s3_utc)} gap-filling on ${corridorId}: no Landsat 9 overpass flew that day, so the neural net sharpens the daily 1 km Sentinel-3 reading to 100 m using Sentinel-2 land cover and terrain.`}
      </p>

      {row && row.s3_1km_lst_c !== null ? (
        hasSameDayL9 ? (
          <div className="steps" role="group" aria-label="Sharpening steps for this segment">
            <Step label="Sentinel-3" res="1 km cell" tag="OBSERVED" value={row.s3_1km_lst_c} />
            <span className="step-arrow" aria-hidden="true">
              <IconArrowRight />
            </span>
            <Step
              label="Neural net"
              res="100 m"
              tag="MODELED"
              value={row.sharpened_100m_lst_c}
              emphasis
              sub={err !== null ? `${signed(err, 2)} °C off` : undefined}
            />
            <span className="step-vs" aria-hidden="true">
              vs
            </span>
            <Step label="Landsat 9" res="100 m" tag="OBSERVED" value={row.l9_100m_observed_lst_c} />
          </div>
        ) : (
          <div className="steps steps-2" role="group" aria-label="Zero-shot sharpening steps for this segment">
            <Step label="Sentinel-3" res="1 km cell" tag="OBSERVED" value={row.s3_1km_lst_c} />
            <span className="step-arrow" aria-hidden="true">
              <IconArrowRight />
            </span>
            <Step
              label="Neural net"
              res="100 m · 9 Jul"
              tag="MODELED"
              value={row.sharpened_100m_lst_c}
              emphasis
              sub={row.residual_c !== null ? `${signed(row.residual_c, 2)} °C sub-pixel shift` : undefined}
            />
          </div>
        )
      ) : (
        <Callout tone="gray">
          {row ? "This segment's 1 km cell is cloud-masked, so there is no sharpened value. Clouds are never filled." : "No sharpening row for this segment."}
        </Callout>
      )}

      {corridorId === PRIMARY_CORRIDOR &&
        (proof ? (
          <SubPixelProof data={load.data} onFocusSegment={onFocusSegment} onClose={() => setProof(false)} />
        ) : (
          <button type="button" className="btn-secondary" onClick={() => setProof(true)}>
            See the Brazi sub-pixel proof ({BRAZI_PROOF_IDS.map((id) => id.replace("M300_SEG_", "#")).join(" vs ")})
          </button>
        ))}

      <details className="disclose">
        <summary>
          How good is the model?{" "}
          {winner && (
            <span className="num muted">
              error {fmt(winner.rmse_c, 2)} °C, {fmt(load.data.summary.rmse_reduction_pct, 1)} % lower than raw 1 km
            </span>
          )}
        </summary>
        <Benchmark data={load.data} />
      </details>
    </section>
  );
}

function Step({ label, res, tag, value, sub, emphasis }: { label: string; res: string; tag: "OBSERVED" | "MODELED"; value: number | null; sub?: string; emphasis?: boolean }) {
  return (
    <div className={`step ${emphasis ? "step-em" : ""}`}>
      <span className="step-label">
        {label} <span className="step-res">{res}</span>
      </span>
      <span className="step-value num">{value === null ? "—" : `${fmt(value, 2)}`}<small> °C</small></span>
      <Prov tag={tag} />
      {sub && <span className="step-sub num">{sub}</span>}
    </div>
  );
}

function SubPixelProof({ data, onFocusSegment, onClose }: { data: ThermalSharpeningResponse; onFocusSegment: (id: string) => void; onClose: () => void }) {
  const proof = subPixelProof(data);
  if (!proof) {
    return <p className="muted small">The two Brazi proof segments are not in this payload.</p>;
  }
  return (
    <div className="proof" role="group" aria-label="Sub-pixel proof">
      <div className="proof-head">
        <p>
          Both segments sit in <b>one</b> 1 km Sentinel-3 cell reading <b className="num">{fmt(proof.s3, 2)} °C</b>. The
          model splits them <b className="num">{fmt(proof.modeledSpread, 2)} °C</b> apart; Landsat 9 measures{" "}
          <b className="num">{fmt(proof.observedSpread, 2)} °C</b>.
        </p>
        <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} aria-label="Close sub-pixel proof">
          <IconClose />
        </button>
      </div>
      <table className="proof-table">
        <thead>
          <tr>
            <th scope="col">Segment</th>
            <th scope="col">S3 1 km</th>
            <th scope="col">Model 100 m</th>
            <th scope="col">Landsat 100 m</th>
          </tr>
        </thead>
        <tbody>
          {proof.rows.map((r) => (
            <tr key={r.segment_id}>
              <th scope="row">
                <button type="button" className="link num" onClick={() => onFocusSegment(r.segment_id)}>
                  {r.segment_id.replace("M300_SEG_", "#")}
                </button>
              </th>
              <td className="num">{fmt(r.s3_1km_lst_c!, 2)}</td>
              <td className="num cell-mod">{fmt(r.sharpened_100m_lst_c!, 2)}</td>
              <td className="num">{fmt(r.l9_100m_observed_lst_c!, 2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">°C · 9 July 2024 · Sentinel-3 and Landsat 9 OBSERVED, model MODELED.</p>
    </div>
  );
}

export function Benchmark({ data }: { data: ThermalSharpeningResponse }) {
  const rows = benchmark(data);
  const max = Math.max(...rows.map((r) => r.rmse_c));
  const s = data.summary;
  return (
    <figure className="bench">
      <figcaption className="bench-cap">
        Typical error against Landsat 9 (RMSE, °C, lower is better)
      </figcaption>
      <ol className="bench-rows">
        {rows.map((r) => (
          <li
            key={r.model_name}
            className={`bench-row ${r.winner ? "is-winner" : ""}`}
            title={`${modelLabel(r.model_name)}: RMSE ${fmt(r.rmse_c, 3)} °C · MAE ${fmt(r.mae_c, 3)} °C · R² ${fmt(r.r2, 3)}`}
          >
            <span className="bench-name">{modelLabel(r.model_name)}</span>
            <span className="bench-track">
              <span className="bench-bar" style={{ width: `${(r.rmse_c / max) * 100}%` }} />
            </span>
            <span className="bench-v num">{fmt(r.rmse_c, 3)}</span>
          </li>
        ))}
      </ol>
      <p className="bench-note">
        <span className="num">{s.training_pixel_count.toLocaleString("en-US")}</span> open Copernicus/USGS pixels ·{" "}
        <span className="num">{s.spatial_blocks}</span>-fold 10 km spatial-block cross-validation · zero AIM Space data ·
        never fills clouds. Winner R² <span className="num">{fmt(rows.find((r) => r.winner)?.r2 ?? 0, 3)}</span>.
      </p>
    </figure>
  );
}

// ------------------------------------------------------------------------------------------
// Rail temperature model (MODELED)
// ------------------------------------------------------------------------------------------

function RailModel({
  obs,
  tNeutral,
  onTNeutral,
}: {
  obs: SegmentThermalObservation;
  tNeutral: number;
  onTNeutral: (v: number) => void;
}) {
  const stressSun = idealAxialStressMpa(obs.t_rail_est_sun_c, tNeutral);
  const stressShade = idealAxialStressMpa(obs.t_rail_est_shade_c, tNeutral);
  const stressAgifer = idealAxialStressMpa(AGIFER_BUCKLING_REFERENCE_C, tNeutral);
  const committedDiffers = Math.abs(idealAxialStressMpa(obs.t_rail_est_sun_c, obs.t_neutral_assumed_c) - obs.ideal_thermal_stress_mpa) > 0.5;

  return (
    <details className="card card-mod disclose-card">
      <summary className="card-head">
        <span className="summary-text">
          <h3>Rail steel model</h3>
          <span className="muted small num">
            {fmt(obs.t_rail_est_shade_c)}–{fmt(obs.t_rail_est_sun_c)} °C shade to full sun
          </span>
        </span>
        <Prov tag="MODELED" />
      </summary>
      <p className="lede">
        Physics model (UIC 60 railtemp) of the steel rail from weather at the scene time. Compared with two published
        heat references.
      </p>
      <div className="tbar" role="img" aria-label={`Modeled rail temperature: shade ${fmt(obs.t_rail_est_shade_c)} °C, full sun ${fmt(obs.t_rail_est_sun_c)} °C`}>
        <div className="tbar-track">
          <span className="tbar-range" style={{ left: pct(obs.t_rail_est_shade_c), width: `calc(${pct(obs.t_rail_est_sun_c)} - ${pct(obs.t_rail_est_shade_c)})` }} />
          <span className="tbar-dot tbar-shade" style={{ left: pct(obs.t_rail_est_shade_c) }} />
          <span className="tbar-dot tbar-sun" style={{ left: pct(obs.t_rail_est_sun_c) }} />
          <span className="tbar-ref" style={{ left: pct(AGIFER_BUCKLING_REFERENCE_C) }} />
          <span className="tbar-ref tbar-ref-cfr" style={{ left: pct(CFR_HEAT_MEASURE_C) }} />
          <span className="tbar-ref tbar-ref-tn" style={{ left: pct(tNeutral) }} />
        </div>
        <div className="tbar-labels num">
          <span style={{ left: pct(obs.t_rail_est_shade_c) }} className="lbl-below">shade {fmt(obs.t_rail_est_shade_c)}°</span>
          <span style={{ left: pct(obs.t_rail_est_sun_c) }} className="lbl-above">sun {fmt(obs.t_rail_est_sun_c)}°</span>
          <span style={{ left: pct(tNeutral) }} className="lbl-below lbl-tn">Tₙ</span>
        </div>
        <div className="tbar-axis num">
          <span>0 °C</span>
          <span>30</span>
          <span>60 °C</span>
        </div>
        <div className="tbar-key">
          <span><i className="k-agifer" />AGIFER buckling case {AGIFER_BUCKLING_REFERENCE_C} °C</span>
          <span><i className="k-cfr" />CFR heat measure {CFR_HEAT_MEASURE_C} °C</span>
          <span><i className="k-tn" /><span>T<sub>n</sub> (slider)</span></span>
        </div>
      </div>

      <label className="slider">
        <span className="slider-head">
          <span>
            <span>
              Neutral temperature T<sub>n</sub>
            </span>
            <Info label="About the neutral temperature">
              Stress-free temperature of continuous welded rail. Idealized fully-restrained axial stress σ = −2.415
              MPa/°C × (T<sub>rail</sub> − T<sub>n</sub>), E 210 GPa × α 1.15·10⁻⁵ /°C (P2 railtemp, D-35). A lower T<sub>n</sub>{" "}
              (e.g. after track works) means more compression at the same rail temperature.
            </Info>
          </span>
          <b className="num">{fmt(tNeutral, 0)} °C</b>
        </span>
        <input
          type="range"
          min={T_NEUTRAL_MIN_C}
          max={T_NEUTRAL_MAX_C}
          step={1}
          value={tNeutral}
          onChange={(e) => onTNeutral(Number(e.target.value))}
          aria-valuetext={`${tNeutral} °C`}
        />
        <span className="slider-scale num">
          <span>{T_NEUTRAL_MIN_C}</span>
          <span>{T_NEUTRAL_MAX_C} °C</span>
        </span>
      </label>

      <div className="stat-grid">
        <Stat
          label="Stress · full sun"
          prov="MODELED"
          value={signed(stressSun)}
          unit="MPa"
          sub={stressSun < 0 ? "compression" : stressSun > 0 ? "tension" : "stress-free"}
        />
        <Stat label="At AGIFER 46 °C" value={signed(stressAgifer)} unit="MPa" sub={<>shade case {signed(stressShade)} MPa</>} />
      </div>
      <p className="muted small">
        Committed railtemp output at T<sub>n</sub> {fmt(obs.t_neutral_assumed_c, 0)} °C:{" "}
        <span className="num">{signed(obs.ideal_thermal_stress_mpa)} MPa</span>
        {committedDiffers && " (the fixture predates P2's −2.415 MPa/°C model)"}.
      </p>
      <details className="disclose">
        <summary>Weather inputs</summary>
        <Kv
          rows={[
            ["Air temperature", <span className="num">{fmt(obs.air_temp_c)} °C</span>],
            ["Solar radiation", <span className="num">{fmt(obs.solar_rad_wm2, 0)} W/m²</span>],
            ["Wind speed", <span className="num">{fmt(obs.wind_speed_ms)} m/s</span>],
            ["Source", obs.meteo_source],
            ["Issued", <span className="num">{formatUtc(obs.meteo_issue_time_utc)}</span>],
          ]}
        />
      </details>
    </details>
  );
}

// ------------------------------------------------------------------------------------------
// Overviews (nothing selected)
// ------------------------------------------------------------------------------------------

function NationalOverview(p: InspectTabProps) {
  const m = p.backdropMeta;
  const n = p.natMeta;
  const when = n.s3_acq_time_utc ?? m?.acq_time_utc ?? null;
  const total = (n.valid_segments ?? 0) + (n.cloud_masked_segments ?? 0);
  return (
    <div className="tab-body">
      <header className="hero">
        <div className="hero-text">
          <h2 className="hero-title">Romania rail heat overview</h2>
          <div className="hero-sub">{when ? `Sentinel-3 day pass, ${shortDate(when)} · 1 km native` : "Sentinel-3 · 1 km native"}</div>
        </div>
        <Prov tag="OBSERVED" />
      </header>

      <LiveConditionsCard load={p.liveConditions} onRefresh={p.onRefreshLive} />

      <div className="lead-pair">
        <div>
          <span className="big num">{p.networkKm ? `≈ ${Math.round(p.networkKm).toLocaleString("en-US")}` : "—"}</span>
          <span className="big-unit">km</span>
          <p className="lead-label">of railway, every stretch coloured by its surface temperature</p>
        </div>
        <div>
          <span className="big num">
            {total ? n.valid_segments!.toLocaleString("en-US") : "—"}
            {total ? <small>/{total.toLocaleString("en-US")}</small> : null}
          </span>
          <p className="lead-label">
            ~4 km stretches readable{n.cloud_masked_segments ? `, ${n.cloud_masked_segments} GRAY under cloud` : ""}
          </p>
        </div>
      </div>
      <p className="takeaway">
        {total ? (
          <>
            Hover any railway in Romania for its 1 km reading; click it to inspect. Corridor surface, not rail steel
            {n.national_rail_median_lst_c !== null ? (
              <>
                {" "}
                · national rail median <span className="num">{n.national_rail_median_lst_c.toFixed(2)} °C</span>
              </>
            ) : null}
            .
          </>
        ) : (
          <>The national rail heat layer is not available ({p.backdropReason ?? "loading"}). Corridors still work.</>
        )}
      </p>

      <RailHeatTriage rows={p.hotspots} median={n.national_rail_median_lst_c} ramp={p.nationalRamp} onPick={p.onPickNational} />

      <section className="section" aria-label="Deep corridors">
        <header className="section-head">
          <h3>Corridors with 100 m detail</h3>
        </header>
        <ul className="corridor-list">
          {p.corridors.map((c) => (
            <li key={c.corridor_id}>
              <button type="button" className="corridor-row" onClick={() => p.onSelectCorridor(c)}>
                <span className="cr-id num">{c.corridor_id}</span>
                <span className="cr-main">
                  <span className="cr-name">{c.name.replace(/^Corridor \w+ \(|\)$/g, "")}</span>
                  <span className="cr-sub">
                    {c.loadedSegments ? (
                      <>
                        <span className="num">{c.loadedSegments}</span> segments · anchor {c.anchor_train}
                      </>
                    ) : (
                      <>100 m segments pending (P2 Step 2B) · anchor {c.anchor_train}</>
                    )}
                  </span>
                </span>
                <span className={`cr-state ${c.loadedSegments ? "is-live" : ""}`}>{c.loadedSegments ? "Open" : "Pending"}</span>
              </button>
            </li>
          ))}
          {!p.corridors.length && <li className="muted small">Corridor catalog not loaded.</li>}
        </ul>
      </section>

      {m && (
        <details className="disclose">
          <summary>Scene details</summary>
          <Kv
            rows={[
              ["Sensor", "Sentinel-3 SLSTR L2 LST · 1 km native"],
              ["Acquired", <span className="num">{formatUtc(m.acq_time_utc)}</span>],
              ["Clear 1 km cells", <span className="num">{m.valid_cells.toLocaleString("en-US")}</span>],
              ["Cloud-masked cells", <span className="num">{m.cloud_masked_cells.toLocaleString("en-US")} (left blank)</span>],
              ["Scene ID", <code className="wrap">{m.scene_id}</code>],
            ]}
          />
        </details>
      )}

      <NextSteps onRunStory={p.onRunStory} />
    </div>
  );
}

function CorridorOverview(p: InspectTabProps) {
  const o = p.overview;
  const c = p.activeCorridor;
  const id = c?.corridor_id ?? "M300";
  const isM300 = id === PRIMARY_CORRIDOR;
  const v = p.viewSummary;
  const name = c ? c.name.replace(/^Corridor \w+ \(|\)$/g, "") : "Brașov → București Nord";
  return (
    <div className="tab-body">
      <header className="hero">
        <div className="hero-text">
          <h2 className="hero-title">
            Corridor {id} · {name}
          </h2>
          <div className="hero-sub">
            Landsat 9{" "}
            {p.unionView
              ? `${v.sameDay ? "same-pass mosaic" : "clearest per segment"}, ${v.dates.map(shortDate).join(" + ")}`
              : p.scene
                ? shortDate(p.scene.acq_time_utc)
                : "—"}{" "}
            · {o.sceneTotal} segments of 1 km
          </div>
        </div>
        <div className="hero-actions">
          <Prov tag="OBSERVED" />
          <ExportBriefButton onExport={p.onExportBrief} />
        </div>
      </header>
      {p.liveRailSummary && <LiveRailSummaryLine s={p.liveRailSummary.s} fetchedAt={p.liveRailSummary.fetchedAt} />}
      <LiveConditionsCard load={p.liveConditions} corridorFilter={id} onRefresh={p.onRefreshLive} />
      <div className="lead-pair">
        <div>
          <span className="big num">
            {o.sceneValid}
            <small>/{o.sceneTotal}</small>
          </span>
          <p className="lead-label">segments clear enough to read (≥ 50 % clear sky)</p>
        </div>
        {isM300 ? (
          <div>
            <span className={`big num ${o.anchorGray ? "is-gray" : ""}`}>
              {o.anchorValid}
              <small>/{o.anchorTotal}</small>
            </span>
            <p className="lead-label">on Brazi–Buftea{o.anchorGray ? `, ${o.anchorGray} GRAY` : ""}</p>
          </div>
        ) : (
          <div>
            <span className="big num">{v.sceneIds.length}</span>
            <p className="lead-label">Landsat 9 scene{v.sceneIds.length === 1 ? "" : "s"} in this view · anchor {c?.anchor_train ?? "—"}</p>
          </div>
        )}
      </div>
      {p.deck}
      <p className="takeaway">
        {o.sceneTotal - o.sceneValid > 0
          ? `${o.sceneTotal - o.sceneValid} segment${o.sceneTotal - o.sceneValid === 1 ? " is" : "s are"} too cloudy in ${
              p.unionView ? "every scene" : "this scene"
            } and show GRAY: no value is guessed.`
          : p.unionView
            ? "Every segment is readable in at least one scene."
            : "Every segment is readable in this scene."}{" "}
        {p.unionView ? "Each segment keeps its own scene ID and date; nothing is averaged. " : ""}Click a segment on the map to
        inspect it.
      </p>
      <div className="ctx-grid">
        <div className="ctx">
          <span className="ctx-k">Archived scene date</span>
          <span className="ctx-v num">{p.unionView ? v.dates.join(" + ") : p.scene ? formatUtc(p.scene.acq_time_utc) : "—"}</span>
          <span className="ctx-s">Landsat 9 {p.scene?.pass_type === "NIGHT" ? "night" : "day"} pass</span>
        </div>
        <div className="ctx">
          <span className="ctx-k">Train circulation date</span>
          <span className="ctx-v num">{isM300 ? (p.schedule?.trip_key.service_date ?? "—") : "—"}</span>
          <span className="ctx-s">{isM300 ? "IRN 473 origin date" : `${c?.anchor_train ?? "Anchor train"}: see the Trains tab`}</span>
        </div>
      </div>
      {p.unionView && (
        <details className="disclose">
          <summary>Scenes in this view</summary>
          <Kv rows={v.sceneIds.map((sid) => [sid.slice(10, 25), <code className="wrap">{sid}</code>])} />
        </details>
      )}
      <NextSteps onRunStory={p.onRunStory} />
    </div>
  );
}

function NextSteps({ onRunStory }: { onRunStory: (id: StoryId) => void }) {
  const steps: [StoryId, string][] = [
    [2, "Brazi–Buftea heatwave and the neural-net proof"],
    [3, "How clouds are handled honestly"],
    [4, "Predeal landslide corridor and hazard layers"],
    [5, "Jury scoreboard"],
  ];
  return (
    <section className="next" aria-label="Guided stories">
      <h3 className="next-title">Next</h3>
      <ul>
        {steps.map(([id, text]) => (
          <li key={id}>
            <button type="button" className="next-btn" onClick={() => onRunStory(id)}>
              <kbd>{id}</kbd>
              {text}
            </button>
          </li>
        ))}
      </ul>
      <p className="muted small">Inspection priority screening. Nothing here is an operational order.</p>
    </section>
  );
}
