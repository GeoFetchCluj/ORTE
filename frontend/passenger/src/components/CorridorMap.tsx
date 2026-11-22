import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Compass, Layers, MapPin } from "lucide-react";
import { M300_STATION_ANCHORS } from "../data/fixtures";
import { resolveTrainMarkerCoords } from "../services/telemetryLogic";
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
        "background-color": "#e8eef5",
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
        "raster-opacity": 0.72,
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
  const [useOnlineBasemap, setUseOnlineBasemap] = useState(false);

  const markerInfo = useMemo(
    () => resolveTrainMarkerCoords(telemetry, segments),
    [telemetry, segments]
  );

  // Build self-contained GeoJSON for M300 corridor line, Brazi-Buftea segments & stations
  const corridorGeoJson = useMemo(() => {
    const lineCoords = M300_STATION_ANCHORS.map((s) => [s.lon, s.lat]);
    return {
      type: "FeatureCollection" as const,
      features: [
        {
          type: "Feature" as const,
          properties: { kind: "corridor_m300" },
          geometry: {
            type: "LineString" as const,
            coordinates: lineCoords,
          },
        },
      ],
    };
  }, []);

  const stationsGeoJson = useMemo(() => {
    return {
      type: "FeatureCollection" as const,
      features: M300_STATION_ANCHORS.map((s) => ({
        type: "Feature" as const,
        properties: {
          name: s.station_name,
          cfr_km: s.official_cfr_km,
          is_hotspot: s.is_hotspot ? 1 : 0,
        },
        geometry: {
          type: "Point" as const,
          coordinates: [s.lon, s.lat],
        },
      })),
    };
  }, []);

  const segmentsGeoJson = useMemo(() => {
    return {
      type: "FeatureCollection" as const,
      features: segments.map((seg) => ({
        type: "Feature" as const,
        properties: {
          segment_id: seg.segment_id,
          label: `${seg.from_station} → ${seg.to_station}`,
          active: seg.segment_id === telemetry.segment_id ? 1 : 0,
        },
        geometry: {
          type: "Point" as const,
          coordinates: [seg.center_lon, seg.center_lat],
        },
      })),
    };
  }, [segments, telemetry.segment_id]);

  // Initialize MapLibre map once (re-style if basemap toggle changes)
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;

    const map = new maplibregl.Map({
      container,
      style: buildOfflineSafeStyle(useOnlineBasemap),
      center: [25.98, 44.74],
      zoom: 8.6,
      attributionControl: false,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");

    map.on("load", () => {
      // Corridor polyline
      map.addSource("m300-corridor", {
        type: "geojson",
        data: corridorGeoJson,
      });
      map.addLayer({
        id: "m300-corridor-casing",
        type: "line",
        source: "m300-corridor",
        paint: {
          "line-color": "#ffffff",
          "line-width": 7,
          "line-opacity": 0.9,
        },
      });
      map.addLayer({
        id: "m300-corridor-line",
        type: "line",
        source: "m300-corridor",
        paint: {
          "line-color": "#1e5fa8",
          "line-width": 3.5,
        },
      });

      // Highlighted Brazi-Buftea 1 km fixture segments
      map.addSource("m300-segments", {
        type: "geojson",
        data: segmentsGeoJson,
      });
      map.addLayer({
        id: "m300-segments-dots",
        type: "circle",
        source: "m300-segments",
        paint: {
          "circle-radius": ["case", ["==", ["get", "active"], 1], 9, 5.5],
          "circle-color": ["case", ["==", ["get", "active"], 1], "#f59e0b", "#0ea5e9"],
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
        },
      });

      // Stations
      map.addSource("m300-stations", {
        type: "geojson",
        data: stationsGeoJson,
      });
      map.addLayer({
        id: "m300-stations-dots",
        type: "circle",
        source: "m300-stations",
        paint: {
          "circle-radius": ["case", ["==", ["get", "is_hotspot"], 1], 5, 4.5],
          "circle-color": "#0f2942",
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 2,
        },
      });

      // Custom DOM marker for active train pin
      const markerEl = document.createElement("div");
      markerEl.className = "train-map-pin";
      markerEl.innerHTML = `<span class="train-map-pin__pulse"></span><span class="train-map-pin__label">${telemetry.trip_key.train_number}</span>`;

      trainMarkerRef.current = new maplibregl.Marker({ element: markerEl, anchor: "bottom" })
        .setLngLat([markerInfo.lon, markerInfo.lat])
        .addTo(map);
    });

    mapRef.current = map;

    return () => {
      trainMarkerRef.current?.remove();
      trainMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useOnlineBasemap]);

  // Keep train marker and active segment highlight synchronized without recreating the map
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (trainMarkerRef.current) {
      trainMarkerRef.current.setLngLat([markerInfo.lon, markerInfo.lat]);
      const el = trainMarkerRef.current.getElement();
      el.dataset.source = telemetry.source_type;
      el.dataset.provenance = telemetry.provenance;
    }

    const segSource = map.getSource("m300-segments") as maplibregl.GeoJSONSource | undefined;
    if (segSource) {
      segSource.setData(segmentsGeoJson);
    }
  }, [markerInfo, segmentsGeoJson, telemetry.provenance, telemetry.source_type]);

  const handleRecenter = () => {
    mapRef.current?.flyTo({
      center: [markerInfo.lon, markerInfo.lat],
      zoom: 10.2,
      duration: 500,
    });
  };

  return (
    <section className="map-card" aria-label="Corridor M300 live map">
      <div className="map-toolbar">
        <div className="map-toolbar-title">
          <MapPin size={15} />
          <span>{markerInfo.segmentLabel}</span>
        </div>
        <div className="map-toolbar-actions">
          <button
            type="button"
            className="map-chip-btn"
            onClick={() => setUseOnlineBasemap((v) => !v)}
            title="Switch between 100% offline corridor canvas and online OpenStreetMap tiles"
          >
            <Layers size={13} />
            <span>{useOnlineBasemap ? "OSM Tiles" : "Offline Map"}</span>
          </button>
          <button
            type="button"
            className="map-chip-btn"
            onClick={handleRecenter}
            title="Center map on train pin"
          >
            <Compass size={13} />
            <span>Focus</span>
          </button>
        </div>
      </div>

      <div className="map-canvas-wrap">
        <div ref={mapContainerRef} className="map-canvas" />
        <div className="map-station-legend" aria-hidden="true">
          <span>Brașov</span>
          <span>Predeal</span>
          <span>Ploiești</span>
          <span className="legend-highlight">Brazi–Buftea</span>
          <span>București N.</span>
        </div>
      </div>

      <div className="map-footnote">
        <span>
          Progress on segment: <strong>{Math.round(telemetry.progress_m)} m</strong> (OSM
          geometric chainage kept separate from official CFR km)
        </span>
      </div>
    </section>
  );
}
