/**
 * D-76 Step 3B one-click Dispatcher Inspection Brief: a self-contained, print-ready HTML document
 * (no network, no external CSS/fonts) opened in a new tab for "Print / Save as PDF", or downloaded
 * when pop-ups are blocked. 100 % offline.
 *
 * Guardrail 4: the Top-10 is ordered by transparent, separate keys (count of active independent
 * signals, then observed LST anomaly, then modeled rail °C) — nothing is fused into one number; every column
 * keeps its own unit and evidence badge. Guardrail 3: inspection priority only, never an order.
 */
import { LAYER_BY_ID, countSignals, type LayerId, type LayerSignal } from "./hazards";
import type { LookaheadStats, AheadSlice } from "./lookahead";
import { AGIFER_BUCKLING_REFERENCE_C, CFR_HEAT_MEASURE_C } from "./physics";
import type { ProfileRow } from "./profile";
import { INSUFFICIENT_LABEL } from "./thermal";
import { STANDARD_SAFETY_DISCLAIMER, type ProvenanceTag, type WhatIfResult } from "../types/contracts";

export const BRIEF_TOP_N = 10;

/** Mandatory text blocks: every brief carries all of them (unit-tested). */
export const BRIEF_DISCLAIMERS = {
  inspection:
    "Inspection priority screening only. This brief is not a speed order, not a dispatch instruction and not a safety certification; operational decisions stay with CFR Infrastructură staff and their procedures.",
  agifer: `AGIFER investigation, Sîrca–Podu Iloaiei (29 June 2022): track buckling occurred at ${AGIFER_BUCKLING_REFERENCE_C} °C rail temperature after recent track works. It is a historical reference point, not a safe limit.`,
  cfr: `CFR summer heat measure (24 June 2025) at ≥ ${CFR_HEAT_MEASURE_C} °C is an operating practice, not an absolute physical buckling threshold.`,
  euReg:
    "Any automated operational speed measure would require a formal risk assessment under EU Regulation 402/2013 (Common Safety Method for Risk Evaluation and Assessment). Nothing in this brief has been through that process.",
  lst: "Observed LST is the mixed radiometric surface temperature of the corridor (ballast, sleepers, vegetation, urban fabric) in a 100 m native Landsat 9 thermal pixel (delivered on a 30 m grid). Two rail heads fill about 0.14 % of that pixel: it is not steel rail temperature.",
  gray: "Segments with < 50 % clear sky are GRAY (Insufficient Data): no LST value is shown, interpolated or guessed.",
  rail: "Modeled rail °C is the Piloto et al. railtemp full-sun estimate for a UIC 60 rail from weather data (MODELED), never a satellite reading.",
  hypothetical: "Speed caps in this brief are HYPOTHETICAL scenario caps for delay sensitivity only.",
} as const;

export const BRIEF_ATTRIBUTIONS = [
  "Landsat 9 C2 L2SP thermal (ST_B10 + QA_PIXEL): courtesy of the U.S. Geological Survey (public domain).",
  "Sentinel-3 SLSTR LST & Sentinel-2 L2A: contains modified Copernicus Sentinel data, processed by ORTE.",
  "European Ground Motion Service (EGMS): Copernicus Land Monitoring Service.",
  "Rail geometry & stations: © OpenStreetMap contributors (ODbL 1.0).",
  "Timetables: SNTFC CFR Călători 2025–2026 XML via data.gov.ro (OGL-ROU-1.0).",
  "Weather: Open-Meteo / ERA5-Land (CC BY 4.0). Seismicity: EMSC.",
  "Tier 1 open data only: no AIM Space educational VHR imagery or derivative is used in this brief.",
] as const;

export interface BriefPriority extends ProfileRow {
  officialCfrKm: string | null;
  /** Active independent signal layers; null = not screened for this corridor. */
  activeSignals: LayerId[] | null;
}

/** Transparent ordering: signals, then observed anomaly, then modeled rail. No fused score. */
export function rankPriorities(
  rows: (ProfileRow & { officialCfrKm?: string | null })[],
  signals: ReadonlyMap<string, LayerSignal[]> | null,
  enabled: LayerId[],
  n = BRIEF_TOP_N,
): BriefPriority[] {
  const withSig: BriefPriority[] = rows.map((r) => {
    const sig = signals?.get(r.segment_id);
    return { ...r, officialCfrKm: r.officialCfrKm ?? null, activeSignals: signals ? (sig ? countSignals(sig, enabled).active : []) : null };
  });
  const key = (v: number | null) => (v === null ? -Infinity : v);
  return withSig
    .sort(
      (a, b) =>
        (b.activeSignals?.length ?? 0) - (a.activeSignals?.length ?? 0) ||
        key(b.anomaly) - key(a.anomaly) ||
        key(b.railSun) - key(a.railSun) ||
        a.startKm - b.startKm,
    )
    .slice(0, n);
}

export interface BriefInput {
  generatedAtUtc: string;
  corridor: { id: string; name: string; lengthKm: number; segmentCount: number; anchorTrain: string | null };
  /** Archived satellite scene(s) behind the observed columns. */
  scene: { dates: string[]; sceneIds: string[]; passType: string };
  /** Train circulation date (separate from the scene date, Guardrail 2), even with no live position. */
  trainDate: { train_number: string; service_date: string } | null;
  /** Corridor train position at export time (null = none known). */
  train: {
    train_number: string;
    origin: string;
    destination: string;
    service_date: string;
    positionLabel: string;
    provenance: ProvenanceTag;
    segment_id: string | null;
    km: number | null;
  } | null;
  railSource: "SCENE_WEATHER" | "TODAY_WEATHER";
  priorities: BriefPriority[];
  signalsNote: string | null;
  lookahead: { slice: AheadSlice; stats: LookaheadStats; whatIf: WhatIfResult | null } | null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const f1 = (v: number | null | undefined, unit = "") => (v == null ? "—" : `${v.toFixed(1)}${unit}`);
const badge = (t: ProvenanceTag) => `<span class="b b-${t.toLowerCase()}">${t}</span>`;
const sign = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}`;

export function buildBriefHtml(b: BriefInput): string {
  const railLabel = b.railSource === "TODAY_WEATHER" ? "today's weather" : "scene-day weather";
  const rows = b.priorities
    .map((p, i) => {
      const lst = p.status === "VALID" && p.lst !== null ? `${p.lst.toFixed(1)} °C` : `<span class="gray">${p.status === "INSUFFICIENT" ? INSUFFICIENT_LABEL : "No observation"}</span>`;
      const anomaly = p.anomaly === null ? "—" : `${sign(p.anomaly)} °C`;
      const sig =
        p.activeSignals === null
          ? '<span class="muted">not screened</span>'
          : p.activeSignals.length
            ? p.activeSignals.map((l) => esc(LAYER_BY_ID.get(l)?.label ?? l)).join(", ")
            : "none";
      return `<tr><td class="n">${i + 1}</td><td><b>${esc(p.segment_id)}</b><br><span class="muted">${esc(p.from_station)} → ${esc(p.to_station)}</span></td>
<td class="n">${p.startKm.toFixed(1)}–${p.endKm.toFixed(1)}</td><td class="n">${esc(p.officialCfrKm ?? "—")}</td>
<td class="n">${lst}</td><td class="n">${anomaly}</td><td class="n">${f1(p.railSun, " °C")}</td><td>${sig}</td></tr>`;
    })
    .join("\n");

  const train = b.train
    ? `<p><b>${esc(b.train.train_number)}</b> ${esc(b.train.origin)} → ${esc(b.train.destination)} · position ${badge(b.train.provenance)} ${esc(b.train.positionLabel)}${
        b.train.segment_id ? ` · ${esc(b.train.segment_id)}${b.train.km !== null ? ` (km ${b.train.km.toFixed(1)})` : ""}` : ""
      }</p>`
    : `<p class="muted">No corridor train position available at export time.</p>`;

  const la = b.lookahead;
  const lookahead = la
    ? `<h2>Next ${la.slice.coveredKm.toFixed(1)} km ahead of ${esc(b.train?.train_number ?? "train")}</h2>
<table class="kv"><tbody>
<tr><th>Window</th><td>km ${la.slice.fromKm.toFixed(1)} → ${la.slice.toKm.toFixed(1)} (${la.stats.segmentCount} segments${la.slice.reachesTerminus ? ", reaches corridor end" : ""})</td></tr>
<tr><th>Peak surface LST ${badge("OBSERVED")}</th><td>${la.stats.peakLst ? `${la.stats.peakLst.c.toFixed(1)} °C · ${esc(la.stats.peakLst.segment_id)}` : "— (no readable segment)"}</td></tr>
<tr><th>Peak rail, full sun ${badge("MODELED")}</th><td>${la.stats.peakRail ? `${la.stats.peakRail.c.toFixed(1)} °C · ${esc(la.stats.peakRail.segment_id)} (${railLabel})` : "—"}</td></tr>
<tr><th>Modeled rail ≥ 46 / ≥ 50 °C ${badge("MODELED")}</th><td>${la.stats.railAtLeast46.length} / ${la.stats.railAtLeast50.length} segments</td></tr>
<tr><th>Cloud-blind (GRAY) ${badge("OBSERVED")}</th><td>${la.stats.gray.length} segments${la.stats.missing.length ? ` · ${la.stats.missing.length} without observation` : ""}</td></tr>
<tr><th>≥ 2 independent signals active</th><td>${la.stats.multiHazard === null ? "not screened for this corridor" : `${la.stats.multiHazard.length} segments`}</td></tr>
${
  la.whatIf
    ? `<tr><th>Scenario cap ${badge("HYPOTHETICAL")}</th><td>${la.whatIf.total_restricted_km.toFixed(1)} km at ≤ 60 km/h → +${la.whatIf.added_delay_min.toFixed(1)} min (constant-speed lower bound, local preview)</td></tr>`
    : ""
}
</tbody></table>`
    : "";

  const d = BRIEF_DISCLAIMERS;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>ORTE inspection brief · ${esc(b.corridor.id)} · ${esc(b.generatedAtUtc.slice(0, 16))} UTC</title>
<style>
*{box-sizing:border-box}body{font:12px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;color:#0f172a;margin:0;padding:28px 32px;max-width:1000px}
h1{font-size:20px;margin:0 0 2px}h2{font-size:14px;margin:20px 0 6px;border-bottom:1px solid #dfe4ea;padding-bottom:3px}
.muted{color:#5b677a}.gray{color:#374151;font-weight:700}.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.bar{display:flex;gap:8px;margin:0 0 14px}.bar button{font:inherit;padding:6px 12px;border:1px solid #c5ccd6;border-radius:6px;background:#fff;cursor:pointer}
.banner{border:1px solid #fdba74;background:#fff7ed;color:#9a3412;border-radius:8px;padding:8px 10px;font-weight:600;margin:10px 0}
.dates{display:grid;grid-template-columns:repeat(2,1fr);gap:8px}.dates div{border:1px solid #dfe4ea;border-radius:8px;padding:8px}
.dates b{display:block;font-size:14px}table{border-collapse:collapse;width:100%}th,td{padding:5px 6px;border-bottom:1px solid #eef1f5;vertical-align:top}
th{text-align:left;font-size:11px;color:#3f4b5e;font-weight:650}.kv th{width:42%}
.b{display:inline-block;font-size:9.5px;font-weight:800;letter-spacing:.04em;border:1px solid;border-radius:4px;padding:0 4px;vertical-align:1px}
.b-observed{color:#0f766e;background:#effcf9;border-color:#8fe3d4}.b-modeled{color:#a14a08;background:#fff8ed;border-color:#f3c77a}
.b-hypothetical{color:#6d28d9;background:#f6f3ff;border-style:dashed}ul{margin:4px 0;padding-left:18px}li{margin:2px 0}
@media print{.bar{display:none}body{padding:0}@page{margin:14mm}tr{break-inside:avoid}}
</style></head><body>
<div class="bar"><button type="button" onclick="window.print()">Print / Save as PDF</button></div>
<h1>Dispatcher inspection brief · Corridor ${esc(b.corridor.id)}</h1>
<div class="muted">${esc(b.corridor.name)} · ${b.corridor.lengthKm.toFixed(1)} km OSM geometry · ${b.corridor.segmentCount} segments · anchor ${esc(b.corridor.anchorTrain ?? "—")} · generated ${esc(b.generatedAtUtc.slice(0, 16).replace("T", " "))} UTC by ORTE Rail Ops Console</div>
<div class="banner">${esc(d.inspection)}</div>

<h2>Dates (never merged)</h2>
<div class="dates">
<div><span class="muted">Train circulation date</span><b>${esc(b.trainDate?.service_date ?? "—")}</b><span class="muted">${esc(b.trainDate ? `${b.trainDate.train_number} origin date` : "no corridor train")}</span></div>
<div><span class="muted">Archived satellite scene date ${badge("OBSERVED")}</span><b>${esc(b.scene.dates.join(" + ") || "—")}</b><span class="muted">Landsat 9 ${esc(b.scene.passType.toLowerCase())} pass · ${esc(b.scene.sceneIds.join(", ") || "—")}</span></div>
</div>

<h2>Corridor train</h2>
${train}
${lookahead}

<h2>Top ${b.priorities.length} inspection priority segments</h2>
<p class="muted">Ordered by number of active independent signals, then observed LST anomaly, then modeled rail °C. Each column keeps its own unit and evidence kind; no fused or averaged figure is computed.${b.signalsNote ? ` ${esc(b.signalsNote)}` : ""}</p>
<table><thead><tr><th>#</th><th>Segment</th><th class="n">OSM km</th><th class="n">CFR km</th><th class="n">Surface LST ${badge("OBSERVED")}</th><th class="n">Anomaly ${badge("OBSERVED")}</th><th class="n">Rail, full sun ${badge("MODELED")}<br><span class="muted">${railLabel}</span></th><th>Active signals</th></tr></thead>
<tbody>
${rows}
</tbody></table>

<h2>Reading this brief</h2>
<ul>
<li>${esc(d.lst)}</li>
<li>${esc(d.gray)}</li>
<li>${esc(d.rail)}</li>
<li>${esc(d.agifer)}</li>
<li>${esc(d.cfr)}</li>
<li>${esc(d.euReg)}</li>
<li>${esc(d.hypothetical)} ${esc(STANDARD_SAFETY_DISCLAIMER)}</li>
<li>OSM geometric distance is shown separately from official CFR kilometrage.</li>
</ul>

<h2>Data sources &amp; attribution</h2>
<ul>${BRIEF_ATTRIBUTIONS.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>
</body></html>`;
}

export const briefFilename = (corridorId: string, generatedAtUtc: string) =>
  `orte-inspection-brief-${corridorId}-${generatedAtUtc.slice(0, 10)}-${generatedAtUtc.slice(11, 16).replace(":", "")}.html`;

/** Open the brief in a new tab (print / Save as PDF there); download it when pop-ups are blocked. */
export function openBrief(html: string, filename: string): "opened" | "downloaded" {
  const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
  const win = window.open(url, "_blank");
  if (!win) {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return win ? "opened" : "downloaded";
}
