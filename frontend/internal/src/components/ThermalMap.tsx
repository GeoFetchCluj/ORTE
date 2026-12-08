import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import romaniaBorderRaw from "@processed/romania_border.geojson?raw";
import { authorizeMapRequest } from "../api/client";

const ROMANIA_BORDER = JSON.parse(romaniaBorderRaw) as GeoJSON.FeatureCollection;
import { calloutSpot } from "../lib/corridorView";
import { liveRailColor, liveRailTooltipHtml } from "../lib/liveRail";
import {
  MACRO_ZOOM_MAX,
  ROMANIA_BOUNDS,
  ROMANIA_FIT_MAX_ZOOM,
  ROMANIA_FIT_PADDING,
  S3_RAMP,
  backdropOpacityExpression,
  boundsCenter,
  imageCorners,
  scaleMode,
  toLngLatBounds,
  type ScaleMode,
} from "../lib/multiscale";
import {
  BACKDROP_UNDER_RAILS_OPACITY,
  NATIONAL_INSUFFICIENT_FILTER,
  NATIONAL_VALID_FILTER,
  nationalColorExpression,
  nationalOpacityExpression,
  nationalTooltipHtml,
  nationalWidthExpression,
  type NationalRailProps,
} from "../lib/national";
import { normalizeStation } from "../lib/schedule";
import { TRAIN_PIN_HTML } from "../lib/trainIcon";
import { isBridged, showsLabel, TRAIN_STYLE, trainKey, trainStyle, trainTooltipHtml } from "../lib/trains";
import {
  INSUFFICIENT_GRAY,
  INSUFFICIENT_LABEL,
  NO_OBSERVATION_COLOR,
  displayLst,
  segmentColor,
  thermalStatus,
} from "../lib/thermal";
import type {
  BoundsWgs84,
  CorridorCatalogEntry,
  LiveRailStressSegment,
  NationalTrainPosition,
  RailSegment,
  SegmentThermalObservation,
  TrainScheduleStop,
} from "../types/contracts";

export interface ThermalMapHandle {
  /** Smoothly fit the given segments (or all segments when empty). */
  flyToSegments: (ids: string[], opts?: { maxZoom?: number }) => void;
  flyToPoint: (lonLat: [number, number], zoom?: number) => void;
  /** Fit a WGS84 bounding box (corridor callouts, Romania overview). */
  flyToBounds: (b: BoundsWgs84, opts?: { maxZoom?: number }) => void;
  /** Frame all of Romania tightly (story 1, Romania button, first load). */
  fitRomania: () => void;
}

/** National 1 km Sentinel-3 backdrop (live only: there is no offline PNG substitute). */
export interface BackdropLayer {
  url: string;
  bounds: BoundsWgs84;
}

interface ThermalMapProps {
  segments: RailSegment[];
  sceneObs: Map<string, SegmentThermalObservation>;
  /**
   * D-67 Today · Rail mode: when set, segments are coloured by today's MODELED UIC 60 steel rail
   * temperature instead of the archived Landsat 9 LST. Null = Satellite (OBSERVED) mode.
   */
  liveRail: Map<string, LiveRailStressSegment> | null;
  stops: TrainScheduleStop[];
  anchorSegmentIds: Set<string>;
  selectedSegmentId: string | null;
  sharedNeighborIds: string[];
  /** Extra emphasis (story 2 GRAY segments, hazard filter matches). */
  focusIds: string[];
  basemap: boolean;
  /** National OSM rail network: D-56 heat-tagged ~4 km macro segments. */
  nationalNetwork: GeoJSON.FeatureCollection | null;
  /** National rail median LST (°C) for the hover delta. */
  nationalMedianC: number | null;
  /** D-68 adaptive S3 ramp matching the active national snapshot (`archive` or `recent`). */
  nationalRamp?: ReadonlyArray<readonly [number, string]>;
  /** D-73 dynamic physical temperature ramp for the active 100 m corridor scene. */
  corridorRamp?: ReadonlyArray<readonly [number, string]>;
  selectedMacroId: string | null;
  onSelectNational: (macroId: string) => void;
  backdrop: BackdropLayer | null;
  showBackdrop: boolean;
  corridors: (CorridorCatalogEntry & { loadedSegments: number })[];
  activeCorridorId: string | null;
  onSelectCorridor: (c: CorridorCatalogEntry & { loadedSegments: number }) => void;
  /** Reports scale-mode changes (zoom crossing 8.5). */
  onScaleMode: (m: ScaleMode) => void;
  /** Start on the national overview instead of fitting the anchor stretch. */
  startNational: boolean;
  /** Right padding so fitted content is not hidden behind the inspector drawer. */
  rightInset: number;
  /** True once segments AND the timetable (anchor stretch) have settled. */
  fitReady: boolean;
  onSelectSegment: (segmentId: string | null) => void;
  /** D-76 3B: segment hovered on the along-track profile chart (map halo). */
  hoverSegmentId?: string | null;
  /** D-76 live trains (already TTL-filtered: expired bridged pins never reach the map). */
  trains?: NationalTrainPosition[];
  /** Seconds left of the 120 s RAM TTL per bridged train key (`trainKey`). */
  trainTtl?: ReadonlyMap<string, number>;
  showTrains?: boolean;
  selectedTrainKey?: string | null;
  /** Keep the map centred on this train while it moves (cancelled by a manual drag). */
  followTrainKey?: string | null;
  onSelectTrain?: (t: NationalTrainPosition) => void;
  onFollowCancel?: () => void;
}

type Bounds = [[number, number], [number, number]];

const NO_TRAINS: NationalTrainPosition[] = [];
const NO_TTL: ReadonlyMap<string, number> = new Map();
/** Pins glide to each new 5 s poll position instead of jumping. */
const TRAIN_TWEEN_MS = 900;

interface TrainPin {
  marker: maplibregl.Marker;
  el: HTMLButtonElement;
  train: NationalTrainPosition;
  from: [number, number];
  to: [number, number];
  start: number;
}

const TRAIN_PIN_KINDS = Object.values(TRAIN_STYLE).map((st) => `tp-${st.cls}`);

/** Upright train badge with a heading nose (all sources); bridged pins add a radar pulse. Built once, updated in place. */
function buildTrainPin(t: NationalTrainPosition): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.classList.add("train-pin");
  el.innerHTML = TRAIN_PIN_HTML;
  updateTrainPin(el, t, null, false);
  return el;
}

function updateTrainPin(el: HTMLButtonElement, t: NationalTrainPosition, ttl: number | null, selected: boolean) {
  const st = trainStyle(t);
  // Toggle only our own classes: assigning `className` would strip MapLibre's `maplibregl-marker`
  // (position:absolute) and anchor classes after the first poll, dropping the pin into document flow.
  for (const kind of TRAIN_PIN_KINDS) el.classList.toggle(kind, kind === `tp-${st.cls}`);
  el.classList.toggle("tp-anchor", t.is_anchor_train);
  el.classList.toggle("tp-labelled", showsLabel(t));
  el.classList.toggle("is-selected", selected);
  el.style.setProperty("--tp-color", st.color);
  el.style.setProperty("--tp-bearing", `${t.bearing_deg}deg`);
  el.setAttribute(
    "aria-label",
    `${t.train_number}, ${t.origin} to ${t.destination}, between ${t.prev_station} and ${t.next_station}. ${st.label}${
      isBridged(t) && ttl != null ? `, expires in ${ttl} seconds` : ""
    }. Open train card.`,
  );
  (el.querySelector(".tp-num") as HTMLElement).textContent = t.train_number;
  (el.querySelector(".tp-ttl") as HTMLElement).textContent = isBridged(t) && ttl != null ? `${ttl} s` : "";
}

const OSM_SOURCE: maplibregl.RasterSourceSpecification = {
  type: "raster",
  tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
  tileSize: 256,
  maxzoom: 19,
  attribution: "© OpenStreetMap contributors (ODbL)",
};

const W = (a: number, b: number): maplibregl.ExpressionSpecification => [
  "interpolate",
  ["linear"],
  ["zoom"],
  7,
  a,
  14,
  b,
];

/**
 * 100 m corridor segments appear just before the 8.5 switch and own the micro view; in the
 * national view the heat-coloured 1 km rails are the only lines (no two ramps at once).
 */
const SEG_MIN_ZOOM = MACRO_ZOOM_MAX - 0.8;
const segFade = (max: number): maplibregl.ExpressionSpecification => [
  "interpolate",
  ["linear"],
  ["zoom"],
  SEG_MIN_ZOOM,
  0,
  MACRO_ZOOM_MAX,
  max,
];

function segmentCoords(s: RailSegment): [number, number][] {
  const coords = s.geometry_geojson?.coordinates;
  if (coords && coords.length >= 2) return coords;
  // No geometry: a short stub at the segment centre rather than an invented track.
  return [
    [s.center_lon - 0.0008, s.center_lat],
    [s.center_lon + 0.0008, s.center_lat],
  ];
}

function boundsOf(segments: RailSegment[]): Bounds | null {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const s of segments) {
    for (const [x, y] of segmentCoords(s)) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return Number.isFinite(minX) ? [[minX, minY], [maxX, maxY]] : null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Stations labelled on the map (DOM markers: no glyph server needed, works offline). */
const LABELLED = new Set([
  "brasov",
  "predeal",
  "timisu de sus",
  "sinaia",
  "campina",
  "ploiesti vest",
  "brazi",
  "buftea",
  "bucuresti nord",
]);

export const ThermalMap = forwardRef<ThermalMapHandle, ThermalMapProps>(function ThermalMap(
  {
    segments,
    sceneObs,
    liveRail,
    stops,
    anchorSegmentIds,
    selectedSegmentId,
    sharedNeighborIds,
    focusIds,
    basemap,
    nationalNetwork,
    nationalMedianC,
    nationalRamp = S3_RAMP,
    corridorRamp,
    selectedMacroId,
    onSelectNational,
    backdrop,
    showBackdrop,
    corridors,
    activeCorridorId,
    onSelectCorridor,
    onScaleMode,
    startNational,
    rightInset,
    fitReady,
    onSelectSegment,
    hoverSegmentId = null,
    trains = NO_TRAINS,
    trainTtl = NO_TTL,
    showTrains = true,
    selectedTrainKey = null,
    followTrainKey = null,
    onSelectTrain,
    onFollowCancel,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const tipsRef = useRef(new Map<string, string>());
  const tipRef = useRef<maplibregl.Popup | null>(null);
  const onSelectRef = useRef(onSelectSegment);
  onSelectRef.current = onSelectSegment;
  const onScaleRef = useRef(onScaleMode);
  onScaleRef.current = onScaleMode;
  const onNationalRef = useRef(onSelectNational);
  onNationalRef.current = onSelectNational;
  const medianRef = useRef(nationalMedianC);
  medianRef.current = nationalMedianC;
  const onCorridorRef = useRef(onSelectCorridor);
  onCorridorRef.current = onSelectCorridor;
  const corridorMarkersRef = useRef<maplibregl.Marker[]>([]);
  const onTrainRef = useRef(onSelectTrain);
  onTrainRef.current = onSelectTrain;
  const onFollowCancelRef = useRef(onFollowCancel);
  onFollowCancelRef.current = onFollowCancel;
  const trainPinsRef = useRef(new Map<string, TrainPin>());
  const trainTipRef = useRef<maplibregl.Popup | null>(null);
  const hoverTrainRef = useRef<string | null>(null);
  const tweenRef = useRef<number | null>(null);
  const insetRef = useRef(rightInset);
  insetRef.current = rightInset;
  const [ready, setReady] = useState(false);

  const byId = useMemo(() => new Map(segments.map((s) => [s.segment_id, s])), [segments]);
  const padding = () => ({ top: 64, bottom: 150, left: 64, right: 64 + insetRef.current });

  useImperativeHandle(
    ref,
    () => ({
      flyToSegments: (ids, opts) => {
        const map = mapRef.current;
        if (!map) return;
        const list = ids.map((id) => byId.get(id)).filter((s): s is RailSegment => !!s);
        const b = boundsOf(list.length ? list : segments);
        if (b) map.fitBounds(b, { padding: padding(), maxZoom: opts?.maxZoom ?? 13, duration: 1400, essential: true });
      },
      flyToPoint: (lonLat, zoom = 12) => {
        mapRef.current?.flyTo({ center: lonLat, zoom, duration: 1400, essential: true, padding: padding() });
      },
      fitRomania: () => {
        mapRef.current?.fitBounds(toLngLatBounds(ROMANIA_BOUNDS), {
          padding: ROMANIA_FIT_PADDING,
          maxZoom: ROMANIA_FIT_MAX_ZOOM,
          duration: 1400,
          essential: true,
        });
      },
      flyToBounds: (b, opts) => {
        mapRef.current?.fitBounds(toLngLatBounds(b), {
          padding: { top: 72, bottom: 120, left: 48, right: 48 + insetRef.current },
          maxZoom: opts?.maxZoom ?? 12,
          duration: 1600,
          essential: true,
        });
      },
    }),
    [byId, segments],
  );

  const segmentsGeoJson = useMemo<GeoJSON.FeatureCollection>(
    () => ({
      type: "FeatureCollection",
      features: segments.map((s) => {
        const o = sceneObs.get(s.segment_id);
        const r = liveRail?.get(s.segment_id);
        return {
          type: "Feature",
          properties: {
            segment_id: s.segment_id,
            // Today · Rail: a weather model is cloud-proof (no GRAY); a segment without a modeled row is "no value".
            status: liveRail ? (r ? "VALID" : "NO_OBSERVATION") : thermalStatus(o),
            color: liveRail ? (r ? liveRailColor(r.t_rail_est_sun_c) : NO_OBSERVATION_COLOR) : segmentColor(o, corridorRamp),
            anchor: anchorSegmentIds.has(s.segment_id),
          },
          geometry: { type: "LineString", coordinates: segmentCoords(s) },
        };
      }),
    }),
    [segments, sceneObs, liveRail, anchorSegmentIds, corridorRamp],
  );

  const stationFeatures = useMemo(() => {
    const out: { name: string; stopping: boolean; coord: [number, number]; labelled: boolean }[] = [];
    for (const stop of stops) {
      const seg = stop.segment_id ? byId.get(stop.segment_id) : undefined;
      if (!seg) continue;
      out.push({
        name: stop.station_name,
        stopping: stop.stop_type !== "PASS" && stop.stop_type !== "TECHNICAL",
        // Timing point sits at the start of its linked segment's OSM geometry.
        coord: segmentCoords(seg)[0],
        labelled: LABELLED.has(normalizeStation(stop.station_name)),
      });
    }
    return out;
  }, [stops, byId]);

  // --- create map once --------------------------------------------------------------
  useEffect(() => {
    if (!containerRef.current) return;
    const empty: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
    // Data layers live in the inline style so they render even when the online OSM
    // basemap never loads (airplane-mode Demo Day).
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: {
        version: 8,
        sources: {
          osm: OSM_SOURCE,
          border: { type: "geojson", data: ROMANIA_BORDER },
          segments: { type: "geojson", data: empty },
          stations: { type: "geojson", data: empty },
          national: { type: "geojson", data: empty },
        },
        layers: [
          { id: "bg", type: "background", paint: { "background-color": "#EDF1F5" } },
          {
            id: "osm",
            type: "raster",
            source: "osm",
            layout: { visibility: basemap ? "visible" : "none" },
            paint: { "raster-opacity": 0.6, "raster-saturation": -0.85 },
          },
          // Offline-reproducible Romania ADM0 national outline (geoBoundaries CC-BY-3.0).
          {
            id: "romania-border",
            type: "line",
            source: "border",
            layout: { "line-join": "round", "line-cap": "round" },
            paint: {
              "line-color": "#475569",
              "line-width": ["interpolate", ["linear"], ["zoom"], 5, 1.4, 9, 2.0],
              "line-opacity": ["interpolate", ["linear"], ["zoom"], 5, 0.72, 9, 0.45, 11, 0.25],
            },
          },
          // D-56 national rails: dark casing + 1 km S3 heat colour; GRAY dashed under cloud.
          {
            id: "national-casing",
            type: "line",
            source: "national",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": "#1E293B",
              "line-width": nationalWidthExpression(1.6) as maplibregl.ExpressionSpecification,
              "line-opacity": nationalOpacityExpression(0.55) as maplibregl.ExpressionSpecification,
            },
          },
          {
            id: "national-selected-halo",
            type: "line",
            source: "national",
            filter: ["==", ["get", "macro_id"], ""],
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": "#0F172A",
              "line-width": nationalWidthExpression(7) as maplibregl.ExpressionSpecification,
              "line-opacity": 0.9,
            },
          },
          {
            id: "national-rail",
            type: "line",
            source: "national",
            filter: NATIONAL_VALID_FILTER as unknown as maplibregl.FilterSpecification,
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": nationalColorExpression() as maplibregl.ExpressionSpecification,
              "line-width": nationalWidthExpression() as maplibregl.ExpressionSpecification,
              "line-opacity": nationalOpacityExpression() as maplibregl.ExpressionSpecification,
            },
          },
          {
            id: "national-insufficient",
            type: "line",
            source: "national",
            filter: NATIONAL_INSUFFICIENT_FILTER as unknown as maplibregl.FilterSpecification,
            layout: { "line-join": "round" },
            paint: {
              "line-color": INSUFFICIENT_GRAY,
              "line-width": nationalWidthExpression() as maplibregl.ExpressionSpecification,
              "line-dasharray": [1.4, 1],
              "line-opacity": nationalOpacityExpression() as maplibregl.ExpressionSpecification,
            },
          },
          {
            id: "seg-anchor-band",
            type: "line",
            source: "segments",
            minzoom: SEG_MIN_ZOOM,
            filter: ["==", ["get", "anchor"], true],
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#0F766E", "line-width": W(14, 28), "line-opacity": 0.1, "line-blur": 2 },
          },
          {
            id: "seg-casing",
            type: "line",
            source: "segments",
            minzoom: SEG_MIN_ZOOM,
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#334155", "line-width": W(4.5, 11), "line-opacity": segFade(0.5) },
          },
          {
            id: "seg-focus-halo",
            type: "line",
            source: "segments",
            minzoom: SEG_MIN_ZOOM,
            filter: ["in", ["get", "segment_id"], ["literal", []]],
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#0284C7", "line-width": W(10, 22), "line-opacity": 0.35 },
          },
          {
            id: "seg-shared-halo",
            type: "line",
            source: "segments",
            minzoom: SEG_MIN_ZOOM,
            filter: ["in", ["get", "segment_id"], ["literal", []]],
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#7C3AED", "line-width": W(10, 22), "line-opacity": 0.5 },
          },
          {
            id: "seg-hover-halo",
            type: "line",
            source: "segments",
            minzoom: SEG_MIN_ZOOM,
            filter: ["==", ["get", "segment_id"], ""],
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#0284C7", "line-width": W(12, 26), "line-opacity": 0.55 },
          },
          {
            id: "seg-selected-halo",
            type: "line",
            source: "segments",
            minzoom: SEG_MIN_ZOOM,
            filter: ["==", ["get", "segment_id"], ""],
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#0F172A", "line-width": W(11, 24) },
          },
          {
            id: "seg-valid",
            type: "line",
            source: "segments",
            minzoom: SEG_MIN_ZOOM,
            filter: ["==", ["get", "status"], "VALID"],
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": ["get", "color"], "line-width": W(3.2, 8), "line-opacity": segFade(1) },
          },
          // GRAY Insufficient Data: its own dashed layer (shape + color, never color alone).
          {
            id: "seg-insufficient",
            type: "line",
            source: "segments",
            minzoom: SEG_MIN_ZOOM,
            filter: ["==", ["get", "status"], "INSUFFICIENT"],
            layout: { "line-join": "round" },
            paint: { "line-color": INSUFFICIENT_GRAY, "line-width": W(3.2, 8), "line-dasharray": [1.2, 0.9], "line-opacity": segFade(1) },
          },
          {
            id: "seg-no-obs",
            type: "line",
            source: "segments",
            minzoom: SEG_MIN_ZOOM,
            filter: ["==", ["get", "status"], "NO_OBSERVATION"],
            layout: { "line-join": "round" },
            paint: { "line-color": NO_OBSERVATION_COLOR, "line-width": W(2, 6), "line-dasharray": [0.4, 1.2] },
          },
          {
            id: "stations",
            type: "circle",
            source: "stations",
            // Station dots belong to the 100 m corridor view only.
            minzoom: MACRO_ZOOM_MAX,
            paint: {
              "circle-radius": ["interpolate", ["linear"], ["zoom"], 7, ["case", ["get", "stopping"], 2, 1], 9, ["case", ["get", "stopping"], 4.5, 3]],
              "circle-color": ["case", ["get", "stopping"], "#0F172A", "#FFFFFF"],
              "circle-stroke-color": "#0F172A",
              "circle-stroke-width": 1.5,
            },
          },
        ],
      },
      center: startNational ? boundsCenter(ROMANIA_BOUNDS) : [25.98, 44.65],
      zoom: startNational ? 6.3 : 10,
      attributionControl: { compact: true },
      fadeDuration: 150,
      // The national backdrop PNG (and any internal asset) needs the staff bearer.
      transformRequest: (url) => authorizeMapRequest(url),
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");

    const markReady = () => {
      if (map.getSource("segments")) setReady(true);
    };
    map.on("styledata", markReady);
    map.on("load", markReady);
    // Gracefully absorb offline OSM tile fetch errors in airplane mode without console noise.
    map.on("error", () => undefined);
    let lastMode: ScaleMode | null = null;
    const reportMode = () => {
      const m = scaleMode(map.getZoom());
      if (m !== lastMode) {
        lastMode = m;
        onScaleRef.current(m);
      }
    };
    map.on("zoom", reportMode);
    map.on("load", reportMode);

    const tip = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 12,
      className: "map-tip",
      maxWidth: "280px",
    });
    tipRef.current = tip;
    const hitLayers = ["seg-valid", "seg-insufficient", "seg-no-obs"];
    const nationalLayers = ["national-rail", "national-insufficient"];
    const box = (p: maplibregl.Point, r = 7): [maplibregl.PointLike, maplibregl.PointLike] => [
      [p.x - r, p.y - r],
      [p.x + r, p.y + r],
    ];
    /** Macro view: national rails first. Micro view: 100 m segments first, national as fallback. */
    const pick = (p: maplibregl.Point) => {
      if (!map.getLayer("seg-valid")) return null;
      const segHit = () => {
        const f = map.queryRenderedFeatures(box(p), { layers: hitLayers })[0];
        return f ? { kind: "segment" as const, id: String(f.properties?.segment_id) } : null;
      };
      const natHit = () => {
        const f = map.queryRenderedFeatures(box(p, 6), { layers: nationalLayers })[0];
        return f?.properties?.macro_id
          ? { kind: "national" as const, id: String(f.properties.macro_id), props: f.properties as NationalRailProps }
          : null;
      };
      return scaleMode(map.getZoom()) === "MACRO" ? (natHit() ?? segHit()) : (segHit() ?? natHit());
    };
    map.on("mousemove", (e) => {
      if ((e.originalEvent.target as HTMLElement | null)?.closest?.(".train-pin")) {
        tip.remove();
        return;
      }
      const hit = pick(e.point);
      map.getCanvas().style.cursor = hit ? "pointer" : "";
      const html = !hit
        ? undefined
        : hit.kind === "segment"
          ? tipsRef.current.get(hit.id)
          : nationalTooltipHtml(hit.props, medianRef.current);
      if (html) tip.setLngLat(e.lngLat).setHTML(html).addTo(map);
      else tip.remove();
    });
    map.on("mouseout", () => tip.remove());
    // A manual pan ends "Follow train".
    map.on("dragstart", () => onFollowCancelRef.current?.());
    map.on("click", (e) => {
      const hit = pick(e.point);
      if (hit?.kind === "national") onNationalRef.current(hit.id);
      else onSelectRef.current(hit ? hit.id : null);
    });

    const ro = new ResizeObserver(() => map.resize());
    ro.observe(containerRef.current);

    mapRef.current = map;
    return () => {
      ro.disconnect();
      tip.remove();
      trainTipRef.current?.remove();
      for (const p of trainPinsRef.current.values()) p.marker.remove();
      trainPinsRef.current.clear();
      if (tweenRef.current !== null) cancelAnimationFrame(tweenRef.current);
      tweenRef.current = null;
      map.remove();
      mapRef.current = null;
      // React 18 StrictMode mounts twice: the next map must wait for its own style.
      setReady(false);
    };
  }, []);

  // --- data -------------------------------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    (map.getSource("segments") as maplibregl.GeoJSONSource).setData(segmentsGeoJson);
    (map.getSource("stations") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: stationFeatures.map((s) => ({
        type: "Feature",
        properties: { name: s.name, stopping: s.stopping },
        geometry: { type: "Point", coordinates: s.coord },
      })),
    });

    const tips = new Map<string, string>();
    for (const s of segments) {
      if (liveRail) {
        tips.set(s.segment_id, liveRailTooltipHtml(s, liveRail.get(s.segment_id)));
        continue;
      }
      const o = sceneObs.get(s.segment_id);
      const status = thermalStatus(o);
      const lst = displayLst(o);
      const row = (k: string, v: string) => `<div class="tip-row"><span>${k}</span><b class="num">${v}</b></div>`;
      const body =
        status === "VALID"
          ? row("Corridor surface", `${lst!.toFixed(1)} °C`) +
            row("Clear sky", `${o!.valid_coverage_pct.toFixed(0)} %`) +
            row("Rail model, sun (MODELED)", `${o!.t_rail_est_sun_c.toFixed(1)} °C`)
          : status === "INSUFFICIENT"
            ? `<div class="tip-gray">${INSUFFICIENT_LABEL}</div>` +
              row("Clear sky", `${o!.valid_coverage_pct.toFixed(0)} % &lt; 50 %`)
            : `<div class="tip-gray">No observation in this scene</div>`;
      tips.set(
        s.segment_id,
        `<div class="tip-head"><b class="num">${esc(s.segment_id)}</b><span>${esc(s.from_station)} → ${esc(s.to_station)}</span></div>${body}` +
          `<div class="tip-foot">OBSERVED · Landsat 9 · 100 m native</div>`,
      );
    }
    tipsRef.current = tips;
  }, [ready, segmentsGeoJson, stationFeatures, segments, sceneObs, liveRail]);

  // A hover tooltip from the other evidence kind must never linger after a mode switch.
  const railOn = liveRail !== null;
  useEffect(() => {
    tipRef.current?.remove();
  }, [railOn]);

  // --- station labels -----------------------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    for (const m of markersRef.current) m.remove();
    markersRef.current = stationFeatures
      .filter((s) => s.labelled)
      .map((s) => {
        const el = document.createElement("div");
        el.className = `stn-label${s.stopping ? "" : " stn-pass"}`;
        el.textContent = s.name.replace(/\s+(Hm\.|Gr\.\s*A)$/i, "");
        return new maplibregl.Marker({ element: el, anchor: "left", offset: [9, 0] }).setLngLat(s.coord).addTo(map);
      });
    // Station names belong to the corridor view; the national view keeps only corridor callouts.
    const sync = () => {
      const macro = map.getZoom() < MACRO_ZOOM_MAX;
      for (const m of markersRef.current) m.getElement().classList.toggle("is-hidden", macro);
    };
    sync();
    map.on("zoom", sync);
    map.on("moveend", sync);
    return () => {
      map.off("zoom", sync);
      map.off("moveend", sync);
    };
  }, [ready, stationFeatures]);

  // --- emphasis layers ---------------------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    map.setFilter("seg-selected-halo", ["==", ["get", "segment_id"], selectedSegmentId ?? ""]);
    map.setFilter("seg-hover-halo", ["==", ["get", "segment_id"], hoverSegmentId ?? ""]);
    map.setFilter("seg-shared-halo", ["in", ["get", "segment_id"], ["literal", sharedNeighborIds]]);
    map.setFilter("seg-focus-halo", ["in", ["get", "segment_id"], ["literal", focusIds]]);
    map.setFilter("national-selected-halo", ["==", ["get", "macro_id"], selectedMacroId ?? ""]);
  }, [ready, selectedSegmentId, sharedNeighborIds, focusIds, selectedMacroId, hoverSegmentId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    map.setLayoutProperty("osm", "visibility", basemap ? "visible" : "none");
  }, [ready, basemap]);

  // --- national network ----------------------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    (map.getSource("national") as maplibregl.GeoJSONSource).setData(
      nationalNetwork ?? { type: "FeatureCollection", features: [] },
    );
  }, [ready, nationalNetwork]);

  // --- D-68 adaptive colour ramp for national rails (archive summer vs recent winter) --------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !map.getLayer("national-rail")) return;
    map.setPaintProperty("national-rail", "line-color", nationalColorExpression(nationalRamp) as maplibregl.ExpressionSpecification);
  }, [ready, nationalRamp]);

  // --- 1 km Sentinel-3 backdrop (image source, faded out across zoom 8.5) -------------------
  const backdropUrlRef = useRef<string | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !backdrop) return;
    const coords = imageCorners(backdrop.bounds);
    const existing = map.getSource("s3") as maplibregl.ImageSource | undefined;
    if (!existing) {
      map.addSource("s3", { type: "image", url: backdrop.url, coordinates: coords });
      map.addLayer(
        {
          id: "s3-backdrop",
          type: "raster",
          source: "s3",
          paint: {
            "raster-opacity": backdropOpacityExpression(BACKDROP_UNDER_RAILS_OPACITY) as maplibregl.ExpressionSpecification,
            "raster-resampling": "nearest",
            "raster-fade-duration": 0,
          },
        },
        "national-casing",
      );
      backdropUrlRef.current = backdrop.url;
    } else if (backdropUrlRef.current !== backdrop.url) {
      existing.updateImage({ url: backdrop.url, coordinates: coords });
      backdropUrlRef.current = backdrop.url;
    }
    map.setLayoutProperty("s3-backdrop", "visibility", showBackdrop ? "visible" : "none");
  }, [ready, backdrop, showBackdrop]);

  // --- corridor callouts (macro view) -------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    for (const m of corridorMarkersRef.current) m.remove();
    corridorMarkersRef.current = corridors.map((c) => {
      const spot = calloutSpot(c.corridor_id, c.bounds_wgs84, segments);
      const el = document.createElement("button");
      el.type = "button";
      el.className = `corridor-callout cc-a-${spot.anchor}${c.loadedSegments ? "" : " is-pending"}${
        c.corridor_id === activeCorridorId ? " is-active" : ""
      }`;
      const what = c.loadedSegments ? `${c.loadedSegments} segments at 100 m` : "100 m segments pending";
      el.setAttribute("aria-label", `${c.corridor_id}, ${c.name}: ${what}. Open the 100 m corridor view.`);
      el.title = `${c.name} · ${what} · anchor ${c.anchor_train ?? "—"}`;
      el.innerHTML = `<span class="cc-id">${esc(c.corridor_id)}</span><span class="cc-sub num">${
        c.loadedSegments ? c.loadedSegments : "pending"
      }</span>`;
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        onCorridorRef.current(c);
      });
      return new maplibregl.Marker({ element: el, anchor: spot.anchor, offset: spot.offset }).setLngLat(spot.lngLat).addTo(map);
    });
    const sync = () => {
      const macro = map.getZoom() < MACRO_ZOOM_MAX;
      for (const m of corridorMarkersRef.current) m.getElement().classList.toggle("is-hidden", !macro);
    };
    sync();
    map.on("zoom", sync);
    return () => {
      map.off("zoom", sync);
    };
  }, [ready, corridors, activeCorridorId, segments]);

  // --- D-76 live train pins (DOM markers: pulse + labels work offline, no glyph server) -------
  const ttlOf = (t: NationalTrainPosition) => (isBridged(t) ? (trainTtl.get(trainKey(t)) ?? t.ttl_remaining_sec ?? null) : null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    if (!trainTipRef.current) {
      trainTipRef.current = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 14, className: "map-tip", maxWidth: "300px" });
    }
    const pins = trainPinsRef.current;
    const list = showTrains ? trains : NO_TRAINS;
    const seen = new Set<string>();
    const now = performance.now();
    let moving = false;
    for (const t of list) {
      const k = trainKey(t);
      seen.add(k);
      const to: [number, number] = [t.lon, t.lat];
      const pin = pins.get(k);
      if (!pin) {
        const el = buildTrainPin(t);
        el.addEventListener("click", (e) => {
          e.stopPropagation();
          const cur = trainPinsRef.current.get(k);
          if (cur) onTrainRef.current?.(cur.train);
        });
        el.addEventListener("mouseenter", () => {
          const cur = trainPinsRef.current.get(k);
          if (!cur) return;
          hoverTrainRef.current = k;
          trainTipRef.current?.setLngLat(cur.marker.getLngLat()).setHTML(cur.el.dataset.tip ?? "").addTo(map);
        });
        el.addEventListener("mouseleave", () => {
          hoverTrainRef.current = null;
          trainTipRef.current?.remove();
        });
        const marker = new maplibregl.Marker({ element: el, anchor: "center", subpixelPositioning: true })
          .setLngLat(to)
          .addTo(map);
        pins.set(k, { marker, el, train: t, from: to, to, start: now });
      } else {
        const cur = pin.marker.getLngLat();
        if (cur.lng !== to[0] || cur.lat !== to[1]) {
          pin.from = [cur.lng, cur.lat];
          pin.to = to;
          pin.start = now;
          moving = true;
        }
        pin.train = t;
      }
      const p = pins.get(k)!;
      const ttl = ttlOf(t);
      updateTrainPin(p.el, t, ttl, k === selectedTrainKey);
      p.el.dataset.tip = trainTooltipHtml(t, ttl);
      if (hoverTrainRef.current === k) trainTipRef.current?.setHTML(p.el.dataset.tip);
    }
    for (const [k, p] of pins) {
      if (seen.has(k)) continue;
      p.marker.remove();
      pins.delete(k);
      if (hoverTrainRef.current === k) {
        hoverTrainRef.current = null;
        trainTipRef.current?.remove();
      }
    }
    if (moving && tweenRef.current === null) {
      const step = (ts: number) => {
        let active = false;
        for (const p of trainPinsRef.current.values()) {
          const f = Math.min(1, (ts - p.start) / TRAIN_TWEEN_MS);
          if (f < 1) active = true;
          const e = f < 0.5 ? 2 * f * f : 1 - (-2 * f + 2) ** 2 / 2;
          const at: [number, number] = [p.from[0] + (p.to[0] - p.from[0]) * e, p.from[1] + (p.to[1] - p.from[1]) * e];
          p.marker.setLngLat(at);
          if (hoverTrainRef.current === trainKey(p.train)) trainTipRef.current?.setLngLat(at);
        }
        tweenRef.current = active ? requestAnimationFrame(step) : null;
      };
      tweenRef.current = requestAnimationFrame(step);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, trains, trainTtl, showTrains, selectedTrainKey]);

  // Macro (all Romania) keeps pins compact; the 100 m view gets full-size pins.
  useEffect(() => {
    const map = mapRef.current;
    const box = containerRef.current;
    if (!map || !ready || !box) return;
    const sync = () => box.classList.toggle("trains-macro", map.getZoom() < MACRO_ZOOM_MAX);
    sync();
    map.on("zoom", sync);
    return () => {
      map.off("zoom", sync);
    };
  }, [ready]);

  // Follow: keep the followed train centred as it moves (one gentle ease per poll).
  const followed = followTrainKey ? trains.find((t) => trainKey(t) === followTrainKey) : undefined;
  const followLon = followed?.lon;
  const followLat = followed?.lat;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || followLon === undefined || followLat === undefined) return;
    map.easeTo({ center: [followLon, followLat], duration: TRAIN_TWEEN_MS, essential: true, padding: padding() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, followTrainKey, followLon, followLat]);

  // Initial fit to Brazi–Buftea once data arrives.
  const fittedRef = useRef(false);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !fitReady || fittedRef.current || !segments.length) return;
    if (startNational) {
      map.fitBounds(toLngLatBounds(ROMANIA_BOUNDS), { padding: ROMANIA_FIT_PADDING, maxZoom: ROMANIA_FIT_MAX_ZOOM, duration: 0 });
      fittedRef.current = true;
      return;
    }
    const anchor = segments.filter((s) => anchorSegmentIds.has(s.segment_id));
    const b = boundsOf(anchor.length ? anchor : segments);
    if (b) {
      map.fitBounds(b, { padding: padding(), maxZoom: 12.5, duration: 0 });
      fittedRef.current = true;
    }
  }, [ready, fitReady, segments, anchorSegmentIds, startNational]);

  return <div ref={containerRef} className="map" role="region" aria-label="Romania rail thermal map: every railway coloured by 1 km Sentinel-3 surface temperature, and 100 m corridor view" />;
});
