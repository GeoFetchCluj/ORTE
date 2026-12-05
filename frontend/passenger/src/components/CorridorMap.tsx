import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Compass, Flame, Layers, MapPin, Maximize2 } from "lucide-react";
import { CORRIDOR_ANCHORS_BY_ID, M300_STATION_ANCHORS } from "../data/fixtures";
import { isBraziBufteaHotspot, resolveTrainMarkerCoords } from "../services/telemetryLogic";
import type { AggregatedTrainTelemetry, RailSegment } from "../types/contracts";

interface CorridorMapProps {
  corridorId: string;
  segments: RailSegment[];
  telemetry: AggregatedTrainTelemetry;
}

function buildOfflineSafeStyle(includeOsmTiles: boolean): maplibregl.StyleSpecification {
  const sources: maplibregl.StyleSpecification["sources"] = {};
  const layers: maplibregl.LayerSpecification[] = [
    {
      id: "canvas-bg",
      type: "background",
      paint: {
        "background-color": "#edf2f7",
      },
    },
  ];

  if (includeOsmTiles) {
    sources["osm-raster"] = {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors (ODbL)",
    };
    layers.push({
      id: "osm-raster-layer",
      type: "raster",
      source: "osm-raster",
      paint: {
        "raster-opacity": 0.78,
      },
    });
  }

  return {
    version: 8,
    sources,
    layers,
  };
}

function computeSegmentBounds(segments: RailSegment[]): [[number, number], [number, number]] {
  if (segments.length === 0) {
    return [
      [25.5, 44.42],
      [26.16, 45.7],
    ];
  }
  let minLon = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;

  for (const s of segments) {
    if (s.center_lon < minLon) minLon = s.center_lon;
    if (s.center_lon > maxLon) maxLon = s.center_lon;
    if (s.center_lat < minLat) minLat = s.center_lat;
    if (s.center_lat > maxLat) maxLat = s.center_lat;
  }

  const lonPad = Math.max(0.06, (maxLon - minLon) * 0.08);
  const latPad = Math.max(0.05, (maxLat - minLat) * 0.08);
  return [
    [minLon - lonPad, minLat - latPad],
    [maxLon + lonPad, maxLat + latPad],
  ];
}

export function CorridorMap({ corridorId, segments, telemetry }: CorridorMapProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const mapLoadedRef = useRef<boolean>(false);
  const trainMarkerRef = useRef<maplibregl.Marker | null>(null);
  const stationMarkersRef = useRef<maplibregl.Marker[]>([]);
  const [useOnlineBasemap, setUseOnlineBasemap] = useState(false);

  const anchors = useMemo(
    () => CORRIDOR_ANCHORS_BY_ID[corridorId] ?? M300_STATION_ANCHORS,
    [corridorId]
  );

  const markerInfo = useMemo(
    () => resolveTrainMarkerCoords(telemetry, segments, corridorId),
    [telemetry, segments, corridorId]
  );

  const corridorBounds = useMemo(() => computeSegmentBounds(segments), [segments]);

  const corridorGeoJson = useMemo(() => {
    const coords =
      segments.length >= 2
        ? segments.map((s) => [s.center_lon, s.center_lat])
        : anchors.map((s) => [s.lon, s.lat]);
    return {
      type: "FeatureCollection" as const,
      features:
        coords.length >= 2
          ? [
              {
                type: "Feature" as const,
                properties: { kind: "corridor_active", corridor_id: corridorId },
                geometry: {
                  type: "LineString" as const,
                  coordinates: coords,
                },
              },
            ]
          : [],
    };
  }, [anchors, corridorId, segments]);

  // Distinct Brazi -> Buftea thermal corridor highlight (M300 only)
  const hotspotGeoJson = useMemo(() => {
    if (corridorId !== "M300") {
      return { type: "FeatureCollection" as const, features: [] };
    }
    const hotspotSegs = segments.filter((s) => isBraziBufteaHotspot(s.segment_id));
    const coords =
      hotspotSegs.length >= 2
        ? hotspotSegs.map((s) => [s.center_lon, s.center_lat])
        : M300_STATION_ANCHORS.filter((s) => s.is_hotspot).map((s) => [s.lon, s.lat]);
    return {
      type: "FeatureCollection" as const,
      features: [
        {
          type: "Feature" as const,
          properties: { kind: "brazi_buftea_hotspot" },
          geometry: {
            type: "LineString" as const,
            coordinates: coords,
          },
        },
      ],
    };
  }, [corridorId, segments]);

  const stationsGeoJson = useMemo(() => {
    return {
      type: "FeatureCollection" as const,
      features: anchors.map((s) => ({
        type: "Feature" as const,
        properties: {
          name: s.short_label,
          segment_id: s.segment_id,
          is_hotspot: s.is_hotspot ? 1 : 0,
          is_major: s.is_major ? 1 : 0,
        },
        geometry: {
          type: "Point" as const,
          coordinates: [s.lon, s.lat],
        },
      })),
    };
  }, [anchors]);

  const activeSegmentGeoJson = useMemo(() => {
    const matched = segments.find((s) => s.segment_id === telemetry.segment_id);
    return {
      type: "FeatureCollection" as const,
      features: matched
        ? [
            {
              type: "Feature" as const,
              properties: { segment_id: matched.segment_id },
              geometry: {
                type: "Point" as const,
                coordinates: [matched.center_lon, matched.center_lat],
              },
            },
          ]
        : [],
    };
  }, [segments, telemetry.segment_id]);

  const rebuildStationLabels = useCallback(
    (map: maplibregl.Map) => {
      stationMarkersRef.current.forEach((m) => m.remove());
      const isEastWest = corridorId === "M800";
      stationMarkersRef.current = anchors
        .filter((s) => s.is_major)
        .map((st) => {
          const labelEl = document.createElement("div");
          labelEl.className = `map-station-chip ${
            st.is_hotspot ? "map-station-chip--hotspot" : ""
          }`;
          labelEl.textContent = st.short_label;
          return new maplibregl.Marker({
            element: labelEl,
            anchor: isEastWest ? "top" : "left",
            offset: isEastWest ? [0, 8] : [8, 0],
          })
            .setLngLat([st.lon, st.lat])
            .addTo(map);
        });
    },
    [anchors, corridorId]
  );

  const fitPadding = useMemo(
    () =>
      corridorId === "M800"
        ? { top: 68, bottom: 42, left: 44, right: 48 }
        : { top: 62, bottom: 26, left: 22, right: 86 },
    [corridorId]
  );

  // Initialize MapLibre map once (re-style only when basemap toggle changes)
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;

    mapLoadedRef.current = false;
    const map = new maplibregl.Map({
      container,
      style: buildOfflineSafeStyle(useOnlineBasemap),
      center: [26.0, 44.95],
      zoom: 6.8,
      attributionControl: false,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");

    map.on("load", () => {
      mapLoadedRef.current = true;

      map.addSource("active-corridor", {
        type: "geojson",
        data: corridorGeoJson,
      });
      map.addLayer({
        id: "active-corridor-casing",
        type: "line",
        source: "active-corridor",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#ffffff",
          "line-width": 7,
          "line-opacity": 0.95,
        },
      });
      map.addLayer({
        id: "active-corridor-line",
        type: "line",
        source: "active-corridor",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#0f766e",
          "line-width": 3.5,
        },
      });

      map.addSource("corridor-hotspot", {
        type: "geojson",
        data: hotspotGeoJson,
      });
      map.addLayer({
        id: "corridor-hotspot-line",
        type: "line",
        source: "corridor-hotspot",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#1d4ed8",
          "line-width": 4.5,
        },
      });

      map.addSource("active-segment", {
        type: "geojson",
        data: activeSegmentGeoJson,
      });
      map.addLayer({
        id: "active-segment-dot",
        type: "circle",
        source: "active-segment",
        paint: {
          "circle-radius": 10,
          "circle-color": "#0f766e",
          "circle-opacity": 0.2,
          "circle-stroke-color": "#0f766e",
          "circle-stroke-width": 1.5,
        },
      });

      map.addSource("corridor-stations", {
        type: "geojson",
        data: stationsGeoJson,
      });
      map.addLayer({
        id: "corridor-stations-dots",
        type: "circle",
        source: "corridor-stations",
        paint: {
          "circle-radius": ["case", ["==", ["get", "is_major"], 1], 5, 3.5],
          "circle-color": ["case", ["==", ["get", "is_hotspot"], 1], "#1d4ed8", "#0f172a"],
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
        },
      });

      rebuildStationLabels(map);

      const markerEl = document.createElement("div");
      markerEl.className = "train-map-pin";
      markerEl.dataset.source = telemetry.source_type;
      markerEl.dataset.provenance = telemetry.provenance;
      markerEl.dataset.confidence = telemetry.confidence_class;
      markerEl.innerHTML = `<span class="train-map-pin__pulse"></span><span class="train-map-pin__label">${telemetry.trip_key.train_number}</span>`;

      trainMarkerRef.current = new maplibregl.Marker({ element: markerEl, anchor: "bottom" })
        .setLngLat([markerInfo.lon, markerInfo.lat])
        .addTo(map);

      map.fitBounds(corridorBounds, {
        padding: fitPadding,
        duration: 0,
      });
    });

    mapRef.current = map;

    return () => {
      mapLoadedRef.current = false;
      stationMarkersRef.current.forEach((m) => m.remove());
      stationMarkersRef.current = [];
      trainMarkerRef.current?.remove();
      trainMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useOnlineBasemap]);

  // Update corridor geometry, stations, labels, and bounds smoothly when switching M300/M800/M500
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;

    const corridorSrc = map.getSource("active-corridor") as maplibregl.GeoJSONSource | undefined;
    corridorSrc?.setData(corridorGeoJson);

    const hotspotSrc = map.getSource("corridor-hotspot") as maplibregl.GeoJSONSource | undefined;
    hotspotSrc?.setData(hotspotGeoJson);

    const stationsSrc = map.getSource("corridor-stations") as maplibregl.GeoJSONSource | undefined;
    stationsSrc?.setData(stationsGeoJson);

    rebuildStationLabels(map);

    map.fitBounds(corridorBounds, {
      padding: fitPadding,
      duration: 450,
    });
  }, [corridorBounds, corridorGeoJson, fitPadding, hotspotGeoJson, rebuildStationLabels, stationsGeoJson]);

  // Synchronize live train pin and active segment cleanly
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;

    if (trainMarkerRef.current) {
      trainMarkerRef.current.setLngLat([markerInfo.lon, markerInfo.lat]);
      const el = trainMarkerRef.current.getElement();
      el.dataset.source = telemetry.source_type;
      el.dataset.provenance = telemetry.provenance;
      el.dataset.confidence = telemetry.confidence_class;
      const labelNode = el.querySelector(".train-map-pin__label");
      if (labelNode) {
        labelNode.textContent = telemetry.trip_key.train_number;
      }
    }

    const activeSource = map.getSource("active-segment") as maplibregl.GeoJSONSource | undefined;
    activeSource?.setData(activeSegmentGeoJson);
  }, [
    activeSegmentGeoJson,
    markerInfo,
    telemetry.confidence_class,
    telemetry.provenance,
    telemetry.source_type,
    telemetry.trip_key.train_number,
  ]);

  const handleFocusTrain = () => {
    mapRef.current?.flyTo({
      center: [markerInfo.lon, markerInfo.lat],
      zoom: 10.4,
      duration: 480,
    });
  };

  const handleFocusCorridorStretch = () => {
    if (corridorId === "M300") {
      mapRef.current?.flyTo({
        center: [26.005, 44.71],
        zoom: 9.8,
        duration: 500,
      });
      return;
    }
    mapRef.current?.fitBounds(corridorBounds, {
      padding: fitPadding,
      duration: 500,
    });
  };

  return (
    <section className="map-card" aria-label={`Corridor ${corridorId} live map`}>
      <div className="map-canvas-wrap">
        <div ref={mapContainerRef} className="map-canvas" />

        {/* Floating >= 44px tap controls */}
        <div className="map-floating-controls">
          <button
            type="button"
            className="map-pill-btn"
            onClick={handleFocusTrain}
            title="Center map on active train pin"
          >
            <Compass size={15} aria-hidden="true" />
            <span>Train</span>
          </button>
          <button
            type="button"
            className="map-pill-btn map-pill-btn--teal"
            onClick={handleFocusCorridorStretch}
            title={
              corridorId === "M300"
                ? "Zoom to Brazi–Buftea corridor stretch"
                : `Fit entire ${corridorId} corridor`
            }
          >
            {corridorId === "M300" ? (
              <Flame size={15} aria-hidden="true" />
            ) : (
              <Maximize2 size={14} aria-hidden="true" />
            )}
            <span>{corridorId === "M300" ? "Brazi–Buftea" : `Fit ${corridorId}`}</span>
          </button>
          <button
            type="button"
            className="map-pill-btn"
            onClick={() => setUseOnlineBasemap((v) => !v)}
            title="Toggle online OpenStreetMap tiles (offline vector canvas by default)"
          >
            <Layers size={15} aria-hidden="true" />
            <span>{useOnlineBasemap ? "OSM" : "Offline"}</span>
          </button>
        </div>
      </div>

      <div className="map-caption-bar">
        <div className="map-caption-left">
          <MapPin size={14} aria-hidden="true" />
          <span className="map-caption-area">{markerInfo.areaLabel}</span>
        </div>
        <span className="map-caption-meta tabular-nums">
          <code>{telemetry.segment_id}</code> · {Math.round(telemetry.progress_m)} m
        </span>
      </div>
    </section>
  );
}
