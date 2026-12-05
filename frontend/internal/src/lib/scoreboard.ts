/**
 * Jury Scoreboard (TEAM_PLAN.md §4, `JuryScoreboardMetrics`).
 *
 * Source of truth is P3's deterministic `GET /api/internal/scoreboard`. Until it exists, the
 * view shows ONLY the KPIs that can be derived honestly in the browser from the data it has
 * already loaded (status LOCAL); every KPI that depends on another station's artifact or on a
 * reference set P3 has not published yet stays PENDING with its owner — never a placeholder
 * number.
 */
import { pickScene, CLEAR_SCENE_ID, CLOUDY_SCENE_ID } from "./story";
import { indexScene, summarizeScenes, thermalStatus } from "./thermal";
import type {
  JuryScoreboardMetrics,
  JuryScoreboardResponse,
  ProvenanceTag,
  ScoreboardKpiStatus,
  RailSegment,
  SegmentThermalObservation,
} from "../types/contracts";

export type KpiKey = Exclude<keyof JuryScoreboardMetrics, "generated_at_utc" | "corridor_id">;
export type KpiStatus = "LIVE" | "LOCAL" | "PENDING";
export type KpiGroup = "coverage" | "simulation" | "passenger" | "governance";

export interface KpiDef {
  key: KpiKey;
  group: KpiGroup;
  label: string;
  unit: string;
  decimals: number;
  /** null = governance check (no OBSERVED/MODELED/HYPOTHETICAL tag). */
  prov: ProvenanceTag | null;
  /** Station that produces the KPI when it cannot be computed locally. */
  owner: string;
  method: string;
}

export const KPI_DEFS: KpiDef[] = [
  {
    key: "corridor_km_processed",
    group: "coverage",
    label: "Corridor processed",
    unit: "km",
    decimals: 1,
    prov: "OBSERVED",
    owner: "P3",
    method: "Sum of OSM geometric lengths of the ~1 km station-bounded M300 segments (EPSG:3844 chainage), not official CFR km.",
  },
  {
    key: "valid_segments_clear_pct",
    group: "coverage",
    label: "Valid segments · clear scene",
    unit: "%",
    decimals: 1,
    prov: "OBSERVED",
    owner: "P3",
    method: "Share of segments with valid_coverage_pct ≥ 50 % in the clear Landsat 9 scene (2024-07-09). The rest render GRAY.",
  },
  {
    key: "valid_segments_cloudy_pct",
    group: "coverage",
    label: "Valid segments · cloudy scene",
    unit: "%",
    decimals: 1,
    prov: "OBSERVED",
    owner: "P3",
    method: "Same rule on the cloud-occluded scene (2024-07-25). Shown alongside the clear scene to prove nothing is interpolated over clouds.",
  },
  {
    key: "shared_pixel_segments_count",
    group: "coverage",
    label: "Shared-pixel segments",
    unit: "segments",
    decimals: 0,
    prov: "OBSERVED",
    owner: "P3",
    method: "Segments whose shared_pixel_group (100 m native Landsat 9 pixel) contains at least one other segment in the clear scene. Proves no pseudo-30 m claims.",
  },
  {
    key: "obs_age_hours_p50",
    group: "coverage",
    label: "Observation age · p50",
    unit: "h",
    decimals: 0,
    prov: "OBSERVED",
    owner: "P3",
    method: "Median age of the archived satellite scenes at P3's generated_at_utc. Archive age, not live telemetry.",
  },
  {
    key: "obs_age_hours_p95",
    group: "coverage",
    label: "Observation age · p95",
    unit: "h",
    decimals: 0,
    prov: "OBSERVED",
    owner: "P3",
    method: "95th-percentile archive age of the scenes at P3's generated_at_utc.",
  },
  {
    key: "buffer_sensitivity_100m_vs_250m_delta_c",
    group: "coverage",
    label: "Buffer sensitivity 100 m vs 250 m",
    unit: "°C",
    decimals: 3,
    prov: "OBSERVED",
    owner: "P2",
    method: "Mean absolute corridor LST difference between a 100 m and a 250 m track buffer: how much urban/vegetation mixing moves the signal.",
  },
  {
    key: "simulated_delay_minutes_total",
    group: "simulation",
    label: "Simulated delay · total",
    unit: "min",
    decimals: 1,
    prov: "HYPOTHETICAL",
    owner: "P3",
    method: "Total hypothetical delay across P3's What-If scenario set (includes the +4.0 min canonical 10 km · 100 → 60 km/h benchmark).",
  },
  {
    key: "des_conflicts_count",
    group: "simulation",
    label: "DES crossing conflicts",
    unit: "holds",
    decimals: 0,
    prov: "HYPOTHETICAL",
    owner: "P3",
    method: "Station holds counted across P3's SCHEMATIC_SINGLE_TRACK_3STATIONS scenario set (D-37).",
  },
  {
    key: "gps_synthetic_coverage_pct",
    group: "passenger",
    label: "GPS coverage · Demo Replay",
    unit: "%",
    decimals: 1,
    prov: "HYPOTHETICAL",
    owner: "P5/P6",
    method: "Corridor segment coverage reached by the synthetic DEMO_REPLAY run.",
  },
  {
    key: "gps_volunteer_coverage_pct",
    group: "passenger",
    label: "GPS coverage · volunteers",
    unit: "%",
    decimals: 1,
    prov: "OBSERVED",
    owner: "P5/P6",
    method: "Corridor coverage from consented volunteer PWA sessions. Reported honestly even when modest: 0 % still works via Schedule + Infofer.",
  },
  {
    key: "pwa_battery_drain_pct_per_hr",
    group: "passenger",
    label: "PWA battery drain",
    unit: "%/h",
    decimals: 1,
    prov: "OBSERVED",
    owner: "P6",
    method: "Measured foreground battery drain on 2+ volunteer phones during Week 3 test rides.",
  },
  {
    key: "offline_reproducible",
    group: "governance",
    label: "Offline reproducible",
    unit: "",
    decimals: 0,
    prov: null,
    owner: "P1",
    method: "Both apps boot in airplane mode from committed data/processed/ and contracts/fixtures/ (Gate 4 check, 7 Dec).",
  },
  {
    key: "aim_space_committed_files",
    group: "governance",
    label: "AIM Space files committed",
    unit: "files",
    decimals: 0,
    prov: null,
    owner: "P1",
    method: "Schema-enforced (≤ 0) and guarded by the CI leak-guard; all AIM Space data stays in gitignored data/aim_space_private/.",
  },
];

export const GROUP_LABEL: Record<KpiGroup, string> = {
  coverage: "Satellite coverage & honesty",
  simulation: "Hypothetical simulators",
  passenger: "Passenger app (Zone 2)",
  governance: "Governance",
};

export type LocalKpis = Partial<Record<KpiKey, number | boolean>>;

export interface LocalContext {
  clearSceneId: string | null;
  cloudySceneId: string | null;
  sceneDates: string[];
}

/**
 * KPIs derivable in the browser from loaded segments + DAY thermal observations.
 * The cloudy KPI is only reported when a distinct second scene exists.
 */
export function computeLocalKpis(
  segments: RailSegment[],
  dayObservations: SegmentThermalObservation[],
): { kpis: LocalKpis; ctx: LocalContext } {
  const kpis: LocalKpis = {};
  const obs = dayObservations.filter((o) => o.pass_type === "DAY");
  const scenes = summarizeScenes(obs);
  const clear = pickScene(scenes, CLEAR_SCENE_ID, "clearest");
  const cloudyPick = pickScene(scenes, CLOUDY_SCENE_ID, "cloudiest");
  const cloudy = cloudyPick && cloudyPick !== clear ? cloudyPick : null;

  if (segments.length) {
    kpis.corridor_km_processed = segments.reduce((a, s) => a + (s.geom_dist_end_m - s.geom_dist_start_m), 0) / 1000;
  }
  const validPct = (sceneId: string) => {
    const idx = indexScene(obs, sceneId);
    const total = segments.length || idx.size;
    if (!total) return undefined;
    let valid = 0;
    for (const s of segments.length ? segments.map((x) => x.segment_id) : [...idx.keys()]) {
      if (thermalStatus(idx.get(s)) === "VALID") valid += 1;
    }
    return (valid / total) * 100;
  };
  if (clear) {
    kpis.valid_segments_clear_pct = validPct(clear);
    const idx = indexScene(obs, clear);
    const groups = new Map<string, number>();
    for (const o of idx.values()) groups.set(o.shared_pixel_group, (groups.get(o.shared_pixel_group) ?? 0) + 1);
    kpis.shared_pixel_segments_count = [...idx.values()].filter((o) => (groups.get(o.shared_pixel_group) ?? 0) >= 2).length;
  }
  if (cloudy) kpis.valid_segments_cloudy_pct = validPct(cloudy);
  // Contract constraint (le=0) + CI leak-guard: a fact of the repository, not a measurement.
  kpis.aim_space_committed_files = 0;

  return {
    kpis,
    ctx: { clearSceneId: clear, cloudySceneId: cloudy, sceneDates: scenes.map((s) => s.acq_time_utc.slice(0, 10)) },
  };
}

export interface KpiRow {
  def: KpiDef;
  status: KpiStatus;
  value: number | boolean | null;
  /** P3's per-KPI status (MEASURED / HYPOTHETICAL / STATION_REPORTED / VERIFIED_CHECK / PENDING_INPUT). */
  liveKind?: ScoreboardKpiStatus;
  /** Owner that still has to deliver this KPI (from P3's kpi_sources "[P2] ..." prefix). */
  owner: string;
  /** Artifact or input P3 computed the value from. */
  source?: string;
  /** Methodology text (P3's when live, else the local definition). */
  method: string;
  /** Browser recomputation shown next to a LIVE value when both exist. */
  crossCheck?: number | boolean;
}

const OWNER_PREFIX = /^\s*\[(P\d(?:\/P\d)*)\]/;

/**
 * LIVE wins; otherwise LOCAL when derivable; otherwise PENDING with value null.
 * A live KPI that P3 marks PENDING_INPUT (or lists in pending_inputs) is PENDING even
 * though the frozen contract forces a numeric placeholder (e.g. 0.0): it is never shown
 * as a measured value.
 */
export function buildRows(live: JuryScoreboardResponse | JuryScoreboardMetrics | null, local: LocalKpis): KpiRow[] {
  const meta = (live ?? {}) as Partial<JuryScoreboardResponse>;
  return KPI_DEFS.map((def) => {
    const l = local[def.key];
    const source = meta.kpi_sources?.[def.key];
    const owner = source?.match(OWNER_PREFIX)?.[1] ?? def.owner;
    const method = meta.methodology?.[def.key] ?? def.method;
    if (live) {
      const kind = meta.kpi_status?.[def.key];
      const pending =
        kind === "PENDING_INPUT" ||
        (meta.pending_inputs ?? []).includes(def.key) ||
        live[def.key] === null;
      if (pending) return { def, status: "PENDING", value: null, liveKind: kind ?? "PENDING_INPUT", owner, source, method };
      return { def, status: "LIVE", value: live[def.key], crossCheck: l, liveKind: kind, owner, source, method };
    }
    return l === undefined
      ? { def, status: "PENDING", value: null, owner, method }
      : { def, status: "LOCAL", value: l, owner, method };
  });
}

/** Human label for a row's provenance status. */
export function statusLabel(row: KpiRow): string {
  if (row.status === "PENDING") return `Pending · ${row.owner}`;
  if (row.status === "LOCAL") {
    return row.def.key === "aim_space_committed_files" ? "Enforced by contract + CI" : "Computed locally";
  }
  switch (row.liveKind) {
    case "MEASURED":
      return "Live · measured";
    case "HYPOTHETICAL":
      return "Live · hypothetical benchmark";
    case "STATION_REPORTED":
      return `Live · reported by ${row.owner}`;
    case "VERIFIED_CHECK":
      return "Live · verified check";
    default:
      return "Live · P3";
  }
}

/** True when a LIVE value and its browser recomputation disagree beyond rounding. */
export function crossCheckDiffers(row: KpiRow): boolean {
  if (row.status !== "LIVE" || row.crossCheck === undefined || row.value === null) return false;
  if (typeof row.value === "boolean" || typeof row.crossCheck === "boolean") return row.value !== row.crossCheck;
  const tol = Math.max(0.5 * 10 ** -row.def.decimals, 0.05);
  return Math.abs(row.value - row.crossCheck) > tol;
}
