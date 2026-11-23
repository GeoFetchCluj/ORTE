import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  INSUFFICIENT_GRAY,
  INSUFFICIENT_LABEL,
  NO_OBSERVATION_COLOR,
  displayLst,
  segmentColor,
  thermalStatus,
} from "../lib/thermal";
import type { RailSegment, SegmentThermalObservation, TrainScheduleStop } from "../types/contracts";

interface ThermalMapProps {
  segments: RailSegment[];
  sceneObs: Map<string, SegmentThermalObservation>;
  stops: TrainScheduleStop[];
  anchorSegmentIds: Set<string>;
  selectedSegmentId: string | null;
  sharedNeighborIds: string[];
  onSelectSegment: (segmentId: string | null) => void;
}

type Bounds = [[number, number], [number, number]];

const OSM_SOURCE: maplibregl.RasterSourceSpecification = {
  type: "raster",
  tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
  tileSize: 256,
  maxzoom: 19,
  attribution: "© OpenStreetMap contributors (ODbL)",
};

function segmentCoords(s: RailSegment): [number, number][] {
  const coords = s.geometry_geojson?.coordinates;
  if (coords && coords.length >= 2) return coords;
  // No geometry: render a short stub at the segment centre rather than inventing a track.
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

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function ThermalMap({
  segments,
  sceneObs,
  stops,
  anchorSegmentIds,
  selectedSegmentId,
  sharedNeighborIds,
  onSelectSegment,
}: ThermalMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [ready, setReady] = useState(false);
  const [basemap, setBasemap] = useState(true);
  const onSelectRef = useRef(onSelectSegment);
  onSelectRef.current = onSelectSegment;
  /** Hover tooltip HTML per segment_id, rebuilt whenever the scene changes. */
  const tipsRef = useRef(new Map<string, string>());

  const segmentsGeoJson = useMemo<GeoJSON.FeatureCollection>(
    () => ({
      type: "FeatureCollection",
      features: segments.map((s) => {
        const o = sceneObs.get(s.segment_id);
        return {
          type: "Feature",
          id: s.segment_id,
          properties: {
            segment_id: s.segment_id,
            status: thermalStatus(o),
            color: segmentColor(o),
          },
          geometry: { type: "LineString", coordinates: segmentCoords(s) },
        };
      }),
    }),
    [segments, sceneObs],
  );

  const stationsGeoJson = useMemo<GeoJSON.FeatureCollection>(() => {
    const byId = new Map(segments.map((s) => [s.segment_id, s]));
    const features: GeoJSON.Feature[] = [];
    for (const stop of stops) {
      const seg = stop.segment_id ? byId.get(stop.segment_id) : undefined;
      if (!seg) continue;
      features.push({
        type: "Feature",
        properties: {
          name: stop.station_name,
          stopping: stop.stop_type !== "PASS" && stop.stop_type !== "TECHNICAL",
        },
        // Timing point sits at the start of its linked segment's OSM geometry.
        geometry: { type: "Point", coordinates: segmentCoords(seg)[0] },
      });
    }
    return { type: "FeatureCollection", features };
  }, [segments, stops]);

  const anchorBounds = useMemo(() => {
    const anchor = segments.filter((s) => anchorSegmentIds.has(s.segment_id));
    return boundsOf(anchor.length ? anchor : segments);
  }, [segments, anchorSegmentIds]);
  const fullBounds = useMemo(() => boundsOf(segments), [segments]);

  // --- create map once -------------------------------------------------------
  useEffect(() => {
    if (!containerRef.current) return;
    const empty: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
    // Data layers live in the inline style itself, so they render even when the online
    // OSM basemap tiles never arrive (offline Demo Day).
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: {
        version: 8,
        sources: {
          osm: OSM_SOURCE,
          segments: { type: "geojson", data: empty },
          stations: { type: "geojson", data: empty },
        },
        layers: [
          { id: "bg", type: "background", paint: { "background-color": "#EEF2F6" } },
          { id: "osm", type: "raster", source: "osm", paint: { "raster-opacity": 0.55, "raster-saturation": -0.7 } },
          {
            id: "seg-casing",
            type: "line",
            source: "segments",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#1F2937", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 4, 14, 10], "line-opacity": 0.55 },
          },
          {
            id: "seg-shared-halo",
            type: "line",
            source: "segments",
            filter: ["in", ["get", "segment_id"], ["literal", []]],
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#7C3AED", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 9, 14, 20], "line-opacity": 0.55 },
          },
          {
            id: "seg-selected-halo",
            type: "line",
            source: "segments",
            filter: ["==", ["get", "segment_id"], ""],
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#0F172A", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 10, 14, 22] },
          },
          {
            id: "seg-valid",
            type: "line",
            source: "segments",
            filter: ["==", ["get", "status"], "VALID"],
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 8, 3, 14, 8] },
          },
          // GRAY Insufficient Data: separate dashed layer (shape + color, never color alone).
          {
            id: "seg-insufficient",
            type: "line",
            source: "segments",
            filter: ["==", ["get", "status"], "INSUFFICIENT"],
            layout: { "line-join": "round" },
            paint: {
              "line-color": INSUFFICIENT_GRAY,
              "line-width": ["interpolate", ["linear"], ["zoom"], 8, 3, 14, 8],
              "line-dasharray": [1.2, 0.9],
          },
          },
          {
            id: "seg-no-obs",
            type: "line",
            source: "segments",
            filter: ["==", ["get", "status"], "NO_OBSERVATION"],
            layout: { "line-join": "round" },
            paint: { "line-color": NO_OBSERVATION_COLOR, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 2, 14, 6], "line-dasharray": [0.4, 1.2] },
          },
          {
            id: "stations",
            type: "circle",
            source: "stations",
            paint: {
              "circle-radius": ["case", ["get", "stopping"], 5, 3.5],
              "circle-color": ["case", ["get", "stopping"], "#0F2942", "#FFFFFF"],
              "circle-stroke-color": "#0F2942",
              "circle-stroke-width": 1.5,
          },
          },
        ],
      },
      center: [25.98, 44.65],
      zoom: 10,
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");

    const markReady = () => {
      if (map.getSource("segments")) setReady(true);
    };
    map.on("styledata", markReady);
    map.on("load", markReady);

    const hoverPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10, className: "map-tip" });
    const hitLayers = ["seg-valid", "seg-insufficient", "seg-no-obs"];
    map.on("mousemove", (e) => {
      if (!map.getLayer("seg-valid")) return;
      const box: [maplibregl.PointLike, maplibregl.PointLike] = [
        [e.point.x - 6, e.point.y - 6],
        [e.point.x + 6, e.point.y + 6],
      ];
      const segHit = map.queryRenderedFeatures(box, { layers: hitLayers })[0];
      const stnHit = map.queryRenderedFeatures(box, { layers: ["stations"] })[0];
      map.getCanvas().style.cursor = segHit ? "pointer" : "";
      const html = stnHit
        ? `<strong>${escapeHtml(String(stnHit.properties?.name))}</strong><br/>IRN 473 timing point`
        : segHit
          ? (tipsRef.current.get(String(segHit.properties?.segment_id)) ?? "")
          : "";
      if (html) hoverPopup.setLngLat(e.lngLat).setHTML(html).addTo(map);
      else hoverPopup.remove();
    });
    map.on("mouseout", () => hoverPopup.remove());
    map.on("click", (e) => {
      if (!map.getLayer("seg-valid")) return;
      const box: [maplibregl.PointLike, maplibregl.PointLike] = [
        [e.point.x - 6, e.point.y - 6],
        [e.point.x + 6, e.point.y + 6],
      ];
      const hit = map.queryRenderedFeatures(box, { layers: hitLayers })[0];
      onSelectRef.current(hit ? String(hit.properties?.segment_id) : null);
    });

    mapRef.current = map;
    return () => {
      hoverPopup.remove();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // --- data updates ------------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    (map.getSource("segments") as maplibregl.GeoJSONSource).setData(segmentsGeoJson);
    (map.getSource("stations") as maplibregl.GeoJSONSource).setData(stationsGeoJson);

    const tips = new Map<string, string>();
    for (const s of segments) {
      const o = sceneObs.get(s.segment_id);
      const lst = displayLst(o);
      const status = thermalStatus(o);
      const thermal =
        status === "VALID"
          ? `Corridor LST ${lst!.toFixed(1)} °C <span class="tip-tag">OBSERVED</span>`
          : status === "INSUFFICIENT"
            ? `<span class="tip-gray">${INSUFFICIENT_LABEL}</span> (valid ${o!.valid_coverage_pct.toFixed(0)} % &lt; 50 %)`
            : "No observation in this scene";
      tips.set(
        s.segment_id,
        `<strong>${escapeHtml(s.segment_id)}</strong> · ${escapeHtml(s.from_station)} → ${escapeHtml(s.to_station)}<br/>${thermal}` +
          (o && status === "VALID" ? `<br/>Valid coverage ${o.valid_coverage_pct.toFixed(0)} %` : ""),
      );
    }
    tipsRef.current = tips;
  }, [ready, segmentsGeoJson, stationsGeoJson, segments, sceneObs]);

  // --- selection & shared-pixel highlight ---------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    map.setFilter("seg-selected-halo", ["==", ["get", "segment_id"], selectedSegmentId ?? ""]);
    map.setFilter("seg-shared-halo", ["in", ["get", "segment_id"], ["literal", sharedNeighborIds]]);
  }, [ready, selectedSegmentId, sharedNeighborIds]);

  // --- initial fit to Brazi–Buftea ------------------------------------------------
  const fittedRef = useRef(false);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !anchorBounds || fittedRef.current) return;
    map.fitBounds(anchorBounds, { padding: 60, duration: 0, maxZoom: 13 });
    fittedRef.current = true;
  }, [ready, anchorBounds]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    map.setLayoutProperty("osm", "visibility", basemap ? "visible" : "none");
  }, [ready, basemap]);

  const fit = (b: Bounds | null) => b && mapRef.current?.fitBounds(b, { padding: 60, maxZoom: 13 });

  return (
    <div className="map-wrap">
      <div ref={containerRef} className="map" role="region" aria-label="Corridor M300 thermal map" />
      <div className="map-tools">
        <button type="button" onClick={() => fit(anchorBounds)}>Brazi–Buftea</button>
        <button type="button" onClick={() => fit(fullBounds)}>Full M300</button>
        <label className="map-toggle">
          <input type="checkbox" checked={basemap} onChange={(e) => setBasemap(e.target.checked)} />
          OSM basemap (online)
        </label>
      </div>
    </div>
  );
}
