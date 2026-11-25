import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Compass, Flame, Layers, MapPin } from "lucide-react";
import { M300_STATION_ANCHORS } from "../data/fixtures";
import { isBraziBufteaHotspot, resolveTrainMarkerCoords } from "../services/telemetryLogic";
import type { AggregatedTrainTelemetry, RailSegment } from "../types/contracts";

interface CorridorMapProps {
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

export function CorridorMap({ segments, telemetry }: CorridorMapProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const trainMarkerRef = useRef<maplibregl.Marker | null>(null);
  const stationMarkersRef = useRef<maplibregl.Marker[]>([]);
  const [useOnlineBasemap, setUseOnlineBasemap] = useState(false);

  const markerInfo = useMemo(
    () => resolveTrainMarkerCoords(telemetry, segments),
    [telemetry, segments]
  );

  // Full 166-segment M300 corridor curve (Brașov -> București Nord)
  const corridorGeoJson = useMemo(() => {
    const coords =
      segments.length >= 2
        ? segments.map((s) => [s.center_lon, s.center_lat])
        : M300_STATION_ANCHORS.map((s) => [s.lon, s.lat]);
    return {
      type: "FeatureCollection" as const,
      features: [
        {
          type: "Feature" as const,
          properties: { kind: "corridor_m300" },
          geometry: {
            type: "LineString" as const,
            coordinates: coords,
          },
        },
      ],
    };
  }, [segments]);

  // Distinct Brazi -> Buftea thermal inspection corridor (`M300_SEG_116`..`M300_SEG_151`)
  const hotspotGeoJson = useMemo(() => {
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
  }, [segments]);

  const stationsGeoJson = useMemo(() => {
    return {
      type: "FeatureCollection" as const,
      features: M300_STATION_ANCHORS.map((s) => ({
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
  }, []);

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

  // Initialize MapLibre map once (re-style if basemap toggle changes)
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;

    const map = new maplibregl.Map({
      container,
      style: buildOfflineSafeStyle(useOnlineBasemap),
      center: [25.85, 45.05],
      zoom: 7.2,
      attributionControl: false,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");

    map.on("load", () => {
      // M300 full corridor line
      map.addSource("m300-corridor", {
        type: "geojson",
        data: corridorGeoJson,
      });
      map.addLayer({
        id: "m300-corridor-casing",
        type: "line",
        source: "m300-corridor",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#ffffff",
          "line-width": 7,
          "line-opacity": 0.95,
        },
      });
      map.addLayer({
        id: "m300-corridor-line",
        type: "line",
        source: "m300-corridor",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#1d4ed8",
          "line-width": 3.5,
        },
      });

      // Brazi–Buftea focus stretch
      map.addSource("m300-hotspot", {
        type: "geojson",
        data: hotspotGeoJson,
      });
      map.addLayer({
        id: "m300-hotspot-line",
        type: "line",
        source: "m300-hotspot",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#0d9488",
          "line-width": 4.5,
        },
      });

      // Active segment halo
      map.addSource("m300-active-seg", {
        type: "geojson",
        data: activeSegmentGeoJson,
      });
      map.addLayer({
        id: "m300-active-seg-dot",
        type: "circle",
        source: "m300-active-seg",
        paint: {
          "circle-radius": 10,
          "circle-color": "#0284c7",
          "circle-opacity": 0.2,
          "circle-stroke-color": "#0284c7",
          "circle-stroke-width": 1.5,
        },
      });

      // Station circles
      map.addSource("m300-stations", {
        type: "geojson",
        data: stationsGeoJson,
      });
      map.addLayer({
        id: "m300-stations-dots",
        type: "circle",
        source: "m300-stations",
        paint: {
          "circle-radius": ["case", ["==", ["get", "is_major"], 1], 5, 3.5],
          "circle-color": ["case", ["==", ["get", "is_hotspot"], 1], "#0f766e", "#0f172a"],
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
        },
      });

      // Lightweight offline-safe DOM labels for major corridor stations (no glyph CDN needed)
      stationMarkersRef.current = M300_STATION_ANCHORS.filter((s) => s.is_major).map((st) => {
        const labelEl = document.createElement("div");
        labelEl.className = `map-station-chip ${st.is_hotspot ? "map-station-chip--hotspot" : ""}`;
        labelEl.textContent = st.short_label;
        return new maplibregl.Marker({ element: labelEl, anchor: "left", offset: [8, 0] })
          .setLngLat([st.lon, st.lat])
          .addTo(map);
      });

      // Custom DOM marker for active train pin
      const markerEl = document.createElement("div");
      markerEl.className = "train-map-pin";
      markerEl.dataset.source = telemetry.source_type;
      markerEl.dataset.provenance = telemetry.provenance;
      markerEl.innerHTML = `<span class="train-map-pin__pulse"></span><span class="train-map-pin__label">${telemetry.trip_key.train_number}</span>`;

      trainMarkerRef.current = new maplibregl.Marker({ element: markerEl, anchor: "bottom" })
        .setLngLat([markerInfo.lon, markerInfo.lat])
        .addTo(map);

      // Fit full Brașov -> București Nord corridor inside the mobile map viewport
      map.fitBounds(
        [
          [25.5, 44.42],
          [26.16, 45.7],
        ],
        {
          padding: { top: 58, bottom: 22, left: 20, right: 78 },
          duration: 0,
        }
      );
    });

    mapRef.current = map;

    return () => {
      stationMarkersRef.current.forEach((m) => m.remove());
      stationMarkersRef.current = [];
      trainMarkerRef.current?.remove();
      trainMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useOnlineBasemap]);

  // Synchronize live train pin and active segment smoothly without recreating map
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (trainMarkerRef.current) {
      trainMarkerRef.current.setLngLat([markerInfo.lon, markerInfo.lat]);
      const el = trainMarkerRef.current.getElement();
      el.dataset.source = telemetry.source_type;
      el.dataset.provenance = telemetry.provenance;
    }

    const activeSource = map.getSource("m300-active-seg") as maplibregl.GeoJSONSource | undefined;
    if (activeSource) {
      activeSource.setData(activeSegmentGeoJson);
    }
  }, [activeSegmentGeoJson, markerInfo, telemetry.provenance, telemetry.source_type]);

  const handleFocusTrain = () => {
    mapRef.current?.flyTo({
      center: [markerInfo.lon, markerInfo.lat],
      zoom: 10.6,
      duration: 500,
    });
  };

  const handleFocusHotspot = () => {
    mapRef.current?.flyTo({
      center: [26.005, 44.71],
      zoom: 9.8,
      duration: 550,
    });
  };

  return (
    <section className="map-card" aria-label="Corridor M300 live map">
      <div className="map-canvas-wrap">
        <div ref={mapContainerRef} className="map-canvas" />

        {/* Sleek floating map controls */}
        <div className="map-floating-controls">
          <button
            type="button"
            className="map-pill-btn"
            onClick={handleFocusTrain}
            title="Center map on train pin"
          >
            <Compass size={14} aria-hidden="true" />
            <span>Train</span>
          </button>
          <button
            type="button"
            className="map-pill-btn map-pill-btn--teal"
            onClick={handleFocusHotspot}
            title="Zoom to Brazi–Buftea corridor stretch"
          >
            <Flame size={14} aria-hidden="true" />
            <span>Brazi–Buftea</span>
          </button>
          <button
            type="button"
            className="map-pill-btn"
            onClick={() => setUseOnlineBasemap((v) => !v)}
            title="Toggle online OpenStreetMap tiles (offline vector canvas by default)"
          >
            <Layers size={14} aria-hidden="true" />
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
