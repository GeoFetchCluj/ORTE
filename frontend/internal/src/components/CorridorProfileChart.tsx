/**
 * D-76 Step 3B interactive along-track corridor profile (0 km → terminus).
 *
 * OBSERVED 100 m LST as flat 1 km steps that break at every GRAY band (never interpolated across
 * cloud), MODELED UIC 60 full-sun rail °C (scene-day or today's weather), dashed AGIFER 46 °C and
 * CFR 50 °C references, the selected segment and the corridor train's live km. Hover highlights a
 * segment on the map; click (or Enter) selects it.
 */
import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { RAIL_REFERENCES, grayBands, profileDomain, rowAtKm, stepPath, type ProfileRow, type RailSource } from "../lib/profile";
import type { ProvenanceTag } from "../types/contracts";
import { Info, Prov } from "./ui";

export interface ProfileTrainMarker {
  label: string;
  km: number;
  color: string;
  provenance: ProvenanceTag;
}

const W = 384;
const H = 190;
const M = { l: 30, r: 62, t: 12, b: 24 };
const PW = W - M.l - M.r;
const PH = H - M.t - M.b;

export function CorridorProfileChart({
  corridorId,
  rows,
  railSource,
  selectedId,
  train,
  window: aheadWindow,
  onHover,
  onSelect,
}: {
  corridorId: string;
  rows: ProfileRow[];
  railSource: RailSource;
  selectedId: string | null;
  train: ProfileTrainMarker | null;
  /** Lookahead window [from, to] km, shaded. */
  window: [number, number] | null;
  onHover: (segmentId: string | null) => void;
  onSelect: (segmentId: string) => void;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hover, setHover] = useState<ProfileRow | null>(null);

  const geo = useMemo(() => {
    const x0 = rows.length ? rows[0].startKm : 0;
    const x1 = rows.length ? rows[rows.length - 1].endKm : 1;
    const [y0, y1] = profileDomain(rows);
    const x = (km: number) => M.l + ((km - x0) / Math.max(1e-6, x1 - x0)) * PW;
    const y = (c: number) => M.t + (1 - (c - y0) / (y1 - y0)) * PH;
    const step = x1 - x0 > 120 ? 50 : x1 - x0 > 40 ? 25 : 10;
    const xTicks: number[] = [];
    for (let k = Math.ceil(x0 / step) * step; k <= x1 + 1e-6; k += step) xTicks.push(k);
    const yTicks: number[] = [];
    for (let c = y0; c <= y1 + 1e-6; c += 10) yTicks.push(c);
    return { x0, x1, y0, y1, x, y, xTicks, yTicks };
  }, [rows]);

  const lstD = useMemo(() => stepPath(rows, (r) => r.lst, geo.x, geo.y), [rows, geo]);
  const railD = useMemo(() => stepPath(rows, (r) => r.railSun, geo.x, geo.y), [rows, geo]);
  const gray = useMemo(() => grayBands(rows), [rows]);
  const missing = useMemo(() => grayBands(rows, "NO_OBSERVATION"), [rows]);
  const sel = rows.find((r) => r.segment_id === selectedId) ?? null;
  const focus = hover ?? sel;

  const kmAt = (clientX: number) => {
    const box = svgRef.current?.getBoundingClientRect();
    if (!box || !box.width) return null;
    const vx = ((clientX - box.left) / box.width) * W;
    return geo.x0 + ((vx - M.l) / PW) * (geo.x1 - geo.x0);
  };
  const setHoverRow = (r: ProfileRow | null) => {
    setHover(r);
    onHover(r?.segment_id ?? null);
  };
  const onMove = (e: PointerEvent<SVGRectElement>) => {
    const km = kmAt(e.clientX);
    setHoverRow(km === null ? null : rowAtKm(rows, km));
  };
  const onKey = (e: KeyboardEvent<SVGRectElement>) => {
    if (!rows.length) return;
    const i = Math.max(0, rows.findIndex((r) => r.segment_id === (hover ?? sel)?.segment_id));
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      setHoverRow(rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowRight" ? 1 : -1)))]);
    } else if ((e.key === "Enter" || e.key === " ") && hover) {
      e.preventDefault();
      onSelect(hover.segment_id);
    }
  };

  if (!rows.length) return null;
  const railName = railSource === "TODAY_WEATHER" ? "Rail, full sun · today" : "Rail, full sun · scene day";
  const grayCount = rows.filter((r) => r.status === "INSUFFICIENT").length;

  return (
    <section className="card profile" aria-label={`Corridor ${corridorId} along-track profile`}>
      <header className="card-head">
        <h3>Along the track · {corridorId}</h3>
        <Info label="About the corridor profile">
          Each 1 km segment from the corridor origin (0 km, OSM geometry) to its terminus. The teal steps are the archived
          Landsat 9 surface temperature of the corridor (OBSERVED, 100 m native); they stop at every GRAY band where less
          than 50 % of the segment was clear, and nothing is drawn or guessed across the gap. The amber steps are the
          modeled UIC 60 steel rail temperature in full sun (MODELED), from {railSource === "TODAY_WEATHER" ? "today's live weather" : "the scene day's weather"}.
          The dashed lines are references, not limits: AGIFER found buckling at 46 °C at Sîrca–Podu Iloaiei (2022); CFR's
          50 °C summer measure is an operating practice. Hover to highlight a segment on the map, click to inspect it.
        </Info>
      </header>
      <div className="pf-legend">
        <span>
          <i className="pf-sw pf-sw-lst" aria-hidden="true" />
          Surface LST <Prov tag="OBSERVED" />
        </span>
        <span>
          <i className="pf-sw pf-sw-rail" aria-hidden="true" />
          {railName} <Prov tag="MODELED" />
        </span>
        <span>
          <i className="pf-sw pf-sw-gray" aria-hidden="true" />
          GRAY &lt; 50 % clear{grayCount ? ` · ${grayCount}` : ""}
        </span>
      </div>
      <svg
        ref={svgRef}
        className="pf-svg"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Corridor ${corridorId}: ${rows.length} segments, ${grayCount} GRAY. Observed surface LST and modeled rail temperature by km, with AGIFER 46 °C and CFR 50 °C reference lines.`}
      >
        <defs>
          <pattern id="pf-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" fill="#eef0f3" />
            <line x1="0" y1="0" x2="0" y2="5" stroke="#9ca3af" strokeWidth="1.4" />
          </pattern>
        </defs>

        {geo.yTicks.map((c) => (
          <g key={c} className="pf-grid">
            <line x1={M.l} x2={M.l + PW} y1={geo.y(c)} y2={geo.y(c)} />
            <text x={M.l - 4} y={geo.y(c) + 3} textAnchor="end">
              {c === geo.yTicks[geo.yTicks.length - 1] ? `${c}°C` : c}
            </text>
          </g>
        ))}
        {geo.xTicks.map((k) => (
          <text key={k} className="pf-tick" x={geo.x(k)} y={H - 8} textAnchor="middle">
            {k}
          </text>
        ))}
        <text className="pf-tick" x={M.l + PW} y={H - 8} textAnchor="start" dx={4}>
          km
        </text>

        {aheadWindow && (
          <rect
            className="pf-ahead"
            x={geo.x(Math.min(...aheadWindow))}
            y={M.t}
            width={Math.max(1, Math.abs(geo.x(aheadWindow[1]) - geo.x(aheadWindow[0])))}
            height={PH}
          />
        )}
        {gray.map(([a, b]) => (
          <rect key={`g${a}`} className="pf-gray" x={geo.x(a)} y={M.t} width={Math.max(1, geo.x(b) - geo.x(a))} height={PH} fill="url(#pf-hatch)" />
        ))}
        {missing.map(([a, b]) => (
          <rect key={`m${a}`} className="pf-missing" x={geo.x(a)} y={M.t} width={Math.max(1, geo.x(b) - geo.x(a))} height={PH} />
        ))}

        {RAIL_REFERENCES.map((r) => (
          <g key={r.c} className={`pf-ref pf-ref-${r.c}`}>
            <line x1={M.l} x2={M.l + PW} y1={geo.y(r.c)} y2={geo.y(r.c)} />
            <text x={M.l + PW + 4} y={geo.y(r.c) + 3}>
              {r.label}
            </text>
          </g>
        ))}

        <path className="pf-rail" d={railD} />
        <path className="pf-lst" d={lstD} />

        {focus && (
          <g className="pf-focus">
            <line x1={geo.x((focus.startKm + focus.endKm) / 2)} x2={geo.x((focus.startKm + focus.endKm) / 2)} y1={M.t} y2={M.t + PH} />
            {focus.lst !== null && <circle className="pf-dot-lst" cx={geo.x((focus.startKm + focus.endKm) / 2)} cy={geo.y(focus.lst)} r={3.6} />}
            {focus.railSun !== null && <circle className="pf-dot-rail" cx={geo.x((focus.startKm + focus.endKm) / 2)} cy={geo.y(focus.railSun)} r={3} />}
          </g>
        )}
        {sel && (sel.lst ?? sel.railSun) !== null && (
          <circle className="pf-dot-sel" cx={geo.x((sel.startKm + sel.endKm) / 2)} cy={geo.y((sel.lst ?? sel.railSun) as number)} r={5} />
        )}

        {train && train.km >= geo.x0 && train.km <= geo.x1 && (
          <g className="pf-train" style={{ transform: `translateX(${geo.x(train.km)}px)`, color: train.color }}>
            <line x1={0} x2={0} y1={M.t + 6} y2={M.t + PH} />
            <path d="M-5,4 L5,4 L0,11 Z" />
            <text x={0} y={2} textAnchor="middle">
              {train.label}
            </text>
          </g>
        )}

        <rect
          className="pf-hit"
          x={M.l}
          y={M.t}
          width={PW}
          height={PH}
          tabIndex={0}
          role="slider"
          aria-label="Move along the corridor (arrow keys), Enter to inspect the segment"
          aria-valuemin={Math.round(geo.x0)}
          aria-valuemax={Math.round(geo.x1)}
          aria-valuenow={focus ? Math.round(focus.startKm) : Math.round(geo.x0)}
          aria-valuetext={focus ? `${focus.segment_id}, km ${focus.startKm.toFixed(1)}` : "none"}
          onPointerMove={onMove}
          onPointerLeave={() => setHoverRow(null)}
          onBlur={() => setHoverRow(null)}
          onKeyDown={onKey}
          onClick={(e) => {
            const km = kmAt(e.clientX);
            const r = km === null ? hover : rowAtKm(rows, km);
            if (r) onSelect(r.segment_id);
          }}
        />
      </svg>
      <div className="pf-readout" aria-live="polite">
        {focus ? (
          <>
            <b className="num">{focus.segment_id}</b>
            <span className="num">
              km {focus.startKm.toFixed(1)}–{focus.endKm.toFixed(1)}
            </span>
            <span>
              {focus.lst !== null ? (
                <>
                  LST <b className="num">{focus.lst.toFixed(1)} °C</b>
                </>
              ) : (
                <b className="pf-gray-txt">{focus.status === "INSUFFICIENT" ? "GRAY · Insufficient Data" : "No observation"}</b>
              )}
            </span>
            <span>
              rail <b className="num">{focus.railSun !== null ? `${focus.railSun.toFixed(1)} °C` : "—"}</b>
            </span>
          </>
        ) : (
          <span className="muted">
            {train ? `${train.label} at km ${train.km.toFixed(1)} · ` : ""}hover the profile to find a segment
          </span>
        )}
      </div>
    </section>
  );
}
