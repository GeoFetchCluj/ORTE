import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Compass, Flame, Layers, MapPin, Maximize2 } from "lucide-react";
import {
  CORRIDOR_ANCHORS_BY_ID,
  M300_STATION_ANCHORS,
  isDeepCorridor,
  type CorridorStationAnchor,
} from "../data/fixtures";
import {
  selectNonOverlappingLabelPlacements,
  type LabelCandidate,
  type LabelSide,
  type ScreenBox,
} from "../services/mapLabelLayout";
import {
  cleanStationName,
  isAnchorTrainNumber,
  isBraziBufteaHotspot,
  resolveTrainMarkerCoords,
} from "../services/telemetryLogic";
import type { AggregatedTrainTelemetry, RailSegment, TrainSchedule } from "../types/contracts";

interface CorridorMapProps {
  corridorId: string;
  schedule: TrainSchedule;
  segments: RailSegment[];
  telemetry: AggregatedTrainTelemetry;
}

interface ManagedStationLabel {
  id: string;
  anchor: CorridorStationAnchor;
  marker: maplibregl.Marker;
  chipEl: HTMLSpanElement;
}

export const DEFAULT_USE_ONLINE_BASEMAP = true;

function buildOfflineSafeStyle(includeOsmTiles: boolean): maplibregl.StyleSpecification {
  const sources: maplibregl.StyleSpecification["sources"] = {};
  const layers: maplibregl.LayerSpecification[] = [
    {
      id: "canvas-bg",
      type: "background",
      paint: {
        "background-color": "#EDF1F5",
      },
    },
  ];

  if (includeOsmTiles) {
    sources["osm-raster"] = {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      maxzoom: 19,
      attribution: "© OpenStreetMap contributors (ODbL)",
    };
    layers.push({
      id: "osm-raster-layer",
      type: "raster",
      source: "osm-raster",
      paint: {
        "raster-opacity": 0.82,
      },
    });
  }

  return {
    version: 8,
    sources,
    layers,
  };
}

function abbreviateStationLabel(raw: string): string {
  const cleaned = cleanStationName(raw);
  return cleaned
    .replace(/^București Nord$/i, "București N.")
    .replace(/^Timișoara Nord$/i, "Timișoara N.")
    .replace(/^Drobeta-Turnu Severin$/i, "Drobeta-T.S.")
    .replace(/^Ploiești Vest$/i, "Ploiești V.");
}

/**
 * Builds geographic station anchors directly from any non-corridor All-Romania
 * schedule whose stops include WGS84 `lat`/`lon` coordinates (D-81).
 */
function buildNationalAnchorsFromSchedule(schedule: TrainSchedule): CorridorStationAnchor[] {
  const geoStops = schedule.stops.filter(
    (s): s is typeof s & { lat: number; lon: number } =>
      typeof s.lat === "number" &&
      Number.isFinite(s.lat) &&
      typeof s.lon === "number" &&
      Number.isFinite(s.lon)
  );

  if (geoStops.length === 0) return [];

  // Highlight origin, destination, and up to 3 evenly spaced key intermediate stops
  const majorIndices = new Set<number>([0, geoStops.length - 1]);
  if (geoStops.length >= 4) {
    const stepCount = geoStops.length >= 8 ? 3 : geoStops.length >= 6 ? 2 : 1;
    for (let k = 1; k <= stepCount; k += 1) {
      const idx = Math.round((k * (geoStops.length - 1)) / (stepCount + 1));
      majorIndices.add(idx);
    }
  }

  return geoStops.map((stop, idx) => {
    const isOrigin = idx === 0;
    const isDest = idx === geoStops.length - 1;
    const isMajor = majorIndices.has(idx);
    return {
      station_name: stop.station_name,
      short_label: abbreviateStationLabel(stop.station_name),
      segment_id: stop.segment_id ?? `NAT_STOP_${idx}`,
      lat: stop.lat,
      lon: stop.lon,
      official_cfr_km: stop.official_cfr_km ?? 0,
      is_major: isMajor,
      priority: isOrigin ? 100 : isDest ? 98 : isMajor ? 76 : 40,
    };
  });
}

function computeCoordBounds(coords: [number, number][]): [[number, number], [number, number]] {
  if (coords.length === 0) {
    return [
      [25.5, 44.42],
      [26.16, 45.7],
    ];
  }
  let minLon = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;

  for (const [lon, lat] of coords) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  const lonPad = Math.max(0.08, (maxLon - minLon) * 0.1);
  const latPad = Math.max(0.06, (maxLat - minLat) * 0.1);
  return [
    [minLon - lonPad, minLat - latPad],
    [maxLon + lonPad, maxLat + latPad],
  ];
}

export function CorridorMap({ corridorId, schedule, segments, telemetry }: CorridorMapProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const mapLoadedRef = useRef<boolean>(false);
  const trainMarkerRef = useRef<maplibregl.Marker | null>(null);
  const stationLabelsRef = useRef<ManagedStationLabel[]>([]);
  const [useOnlineBasemap, setUseOnlineBasemap] = useState(DEFAULT_USE_ONLINE_BASEMAP);
  const [osmTileFallback, setOsmTileFallback] = useState(
    () => typeof navigator !== "undefined" && navigator.onLine === false
  );
  const showOsmTiles = useOnlineBasemap && !osmTileFallback;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOffline = () => setOsmTileFallback(true);
    const onOnline = () => setOsmTileFallback(false);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  const isCorridor = isDeepCorridor(corridorId);
  const isAnchor = isAnchorTrainNumber(schedule.trip_key.train_number);
  const nationalAnchors = useMemo(() => buildNationalAnchorsFromSchedule(schedule), [schedule]);
  // Use full stop-by-stop national geometry for any non-anchor train (e.g. IC 531 to Cluj-Napoca
  // or IR 1530 to Timișoara), while keeping curated 100 m geometry for flagship anchor corridors.
  const useFullScheduleRoute = !isAnchor && nationalAnchors.length >= 2;

  const anchors = useMemo(() => {
    if (useFullScheduleRoute) {
      return nationalAnchors;
    }
    if (isCorridor) {
      return CORRIDOR_ANCHORS_BY_ID[corridorId] ?? M300_STATION_ANCHORS;
    }
    return nationalAnchors;
  }, [corridorId, isCorridor, nationalAnchors, useFullScheduleRoute]);

  const markerInfo = useMemo(
    () => resolveTrainMarkerCoords(telemetry, segments, corridorId, schedule),
    [telemetry, segments, corridorId, schedule]
  );

  const markerInfoRef = useRef(markerInfo);
  markerInfoRef.current = markerInfo;

  const trainLabelRef = useRef(telemetry.trip_key.train_number);
  trainLabelRef.current = telemetry.trip_key.train_number;

  const routeCoords = useMemo<[number, number][]>(() => {
    if (!useFullScheduleRoute && isCorridor && segments.length >= 2) {
      return segments.map((s) => [s.center_lon, s.center_lat]);
    }
    return anchors.map((s) => [s.lon, s.lat]);
  }, [anchors, isCorridor, segments, useFullScheduleRoute]);

  const corridorBounds = useMemo(() => computeCoordBounds(routeCoords), [routeCoords]);

  const corridorGeoJson = useMemo(() => {
    return {
      type: "FeatureCollection" as const,
      features:
        routeCoords.length >= 2
          ? [
              {
                type: "Feature" as const,
                properties: {
                  kind: isCorridor ? "corridor_active" : "national_route",
                  corridor_id: corridorId,
                },
                geometry: {
                  type: "LineString" as const,
                  coordinates: routeCoords,
                },
              },
            ]
          : [],
    };
  }, [corridorId, isCorridor, routeCoords]);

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
    if (matched) {
      return {
        type: "FeatureCollection" as const,
        features: [
          {
            type: "Feature" as const,
            properties: { segment_id: matched.segment_id },
            geometry: {
              type: "Point" as const,
              coordinates: [matched.center_lon, matched.center_lat],
            },
          },
        ],
      };
    }
    if (!isCorridor && anchors.length > 0) {
      return {
        type: "FeatureCollection" as const,
        features: [
          {
            type: "Feature" as const,
            properties: { segment_id: "NATIONAL_SCHEDULE" },
            geometry: {
              type: "Point" as const,
              coordinates: [markerInfo.lon, markerInfo.lat],
            },
          },
        ],
      };
    }
    return { type: "FeatureCollection" as const, features: [] };
  }, [anchors.length, isCorridor, markerInfo.lat, markerInfo.lon, segments, telemetry.segment_id]);

  /**
   * Deterministic screen-space label layout: prevents collisions among station badges,
   * the active train pill, top floating controls, and bottom-right zoom buttons.
   */
  const applyCollisionFreeLabelLayout = useCallback((map: maplibregl.Map) => {
    const managed = stationLabelsRef.current;
    if (managed.length === 0) return;

    const canvas = map.getCanvas();
    const rect = canvas.getBoundingClientRect();
    const width = rect.width || canvas.clientWidth || 360;
    const height = rect.height || canvas.clientHeight || 295;

    const activePin = markerInfoRef.current;
    const pinScreen = map.project([activePin.lon, activePin.lat]);
    const trainLabelText = trainLabelRef.current;
    const trainPinW = Math.max(82, Math.round(trainLabelText.length * 7.8 + 38));

    // Train pin is anchored "bottom" with offset [0, -10] above the dot; reserve its exact box
    const obstacles: ScreenBox[] = [
      {
        left: pinScreen.x - trainPinW / 2,
        right: pinScreen.x + trainPinW / 2,
        top: pinScreen.y - 42,
        bottom: pinScreen.y - 10,
      },
      // Bottom-right MapLibre +/- zoom controls
      {
        left: width - 48,
        right: width,
        top: height - 88,
        bottom: height,
      },
    ];

    const isEastWest = corridorId === "M800";
    const candidates: LabelCandidate[] = managed.map((item, idx) => {
      const pt = map.project([item.anchor.lon, item.anchor.lat]);
      const preferredSides: LabelSide[] = isEastWest
        ? idx % 2 === 0
          ? ["bottom", "top", "right", "left"]
          : ["top", "bottom", "left", "right"]
        : idx % 2 === 0
          ? ["right", "left", "bottom", "top"]
          : ["left", "right", "bottom", "top"];

      return {
        id: item.id,
        text: item.anchor.short_label,
        x: pt.x,
        y: pt.y,
        priority: item.anchor.priority ?? 75,
        preferredSides,
      };
    });

    const placements = selectNonOverlappingLabelPlacements(candidates, obstacles, {
      width,
      height,
      topSafePx: 60,
      bottomSafePx: 8,
      leftSafePx: 6,
      rightSafePx: 6,
    });

    for (const item of managed) {
      const placed = placements.get(item.id);
      if (!placed) {
        item.chipEl.style.display = "none";
        item.chipEl.dataset.side = "hidden";
      } else {
        item.chipEl.style.display = "inline-flex";
        item.chipEl.dataset.side = placed.side;
      }
    }
  }, [corridorId]);

  const rebuildStationLabels = useCallback(
    (map: maplibregl.Map) => {
      stationLabelsRef.current.forEach((m) => m.marker.remove());
      stationLabelsRef.current = anchors
        .filter((s) => s.is_major)
        .map((st, idx) => {
          // Outer wrapper is owned by MapLibre (NEVER set position: relative here per D-76c)
          const wrapperEl = document.createElement("div");
          wrapperEl.className = "map-station-anchor";

          const chipEl = document.createElement("span");
          chipEl.className = `map-station-chip ${
            st.is_hotspot ? "map-station-chip--hotspot" : ""
          }`;
          chipEl.textContent = st.short_label;
          chipEl.dataset.side = "right";
          wrapperEl.appendChild(chipEl);

          const marker = new maplibregl.Marker({
            element: wrapperEl,
            anchor: "center",
          })
            .setLngLat([st.lon, st.lat])
            .addTo(map);

          return {
            id: `${st.segment_id}-${idx}`,
            anchor: st,
            marker,
            chipEl,
          };
        });

      applyCollisionFreeLabelLayout(map);
    },
    [anchors, applyCollisionFreeLabelLayout]
  );

  const fitPadding = useMemo(() => {
    if (!isCorridor) {
      return { top: 68, bottom: 34, left: 36, right: 54 };
    }
    return corridorId === "M800"
      ? { top: 70, bottom: 44, left: 46, right: 52 }
      : { top: 66, bottom: 28, left: 40, right: 82 };
  }, [corridorId, isCorridor]);

  // Initialize MapLibre map once (re-style only when basemap toggle changes)
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;

    mapLoadedRef.current = false;
    const map = new maplibregl.Map({
      container,
      style: buildOfflineSafeStyle(showOsmTiles),
      center: [25.6, 45.2],
      zoom: 6.4,
      attributionControl: false,
    });

    // Quietly absorb offline OSM tile errors and fall back to the offline vector canvas
    // so airplane-mode Demo Day never breaks or logs errors.
    let tileErrCount = 0;
    const handleMapError = (evt: { sourceId?: string }) => {
      if (evt?.sourceId === "osm-raster") {
        tileErrCount += 1;
        if (
          (typeof navigator !== "undefined" && navigator.onLine === false) ||
          tileErrCount >= 4
        ) {
          setOsmTileFallback(true);
        }
      }
    };
    map.on("error", handleMapError);

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");

    const handleRelayout = () => {
      if (mapLoadedRef.current) {
        applyCollisionFreeLabelLayout(map);
      }
    };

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

      const markerEl = document.createElement("div");
      markerEl.className = "train-map-pin";
      markerEl.dataset.source = telemetry.source_type;
      markerEl.dataset.provenance = telemetry.provenance;
      markerEl.dataset.confidence = telemetry.confidence_class;
      markerEl.innerHTML = `<span class="train-map-pin__pulse"></span><span class="train-map-pin__label">${telemetry.trip_key.train_number}</span>`;

      trainMarkerRef.current = new maplibregl.Marker({
        element: markerEl,
        anchor: "bottom",
        offset: [0, -10],
      })
        .setLngLat([markerInfo.lon, markerInfo.lat])
        .addTo(map);

      map.fitBounds(corridorBounds, {
        padding: fitPadding,
        duration: 0,
      });

      rebuildStationLabels(map);
    });

    map.on("moveend", handleRelayout);
    map.on("zoomend", handleRelayout);
    map.on("resize", handleRelayout);

    mapRef.current = map;

    return () => {
      mapLoadedRef.current = false;
      map.off("error", handleMapError);
      map.off("moveend", handleRelayout);
      map.off("zoomend", handleRelayout);
      map.off("resize", handleRelayout);
      stationLabelsRef.current.forEach((m) => m.marker.remove());
      stationLabelsRef.current = [];
      trainMarkerRef.current?.remove();
      trainMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showOsmTiles]);

  // Update corridor/national geometry, stations, labels, and bounds smoothly when switching trains
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;

    const corridorSrc = map.getSource("active-corridor") as maplibregl.GeoJSONSource | undefined;
    corridorSrc?.setData(corridorGeoJson);

    const hotspotSrc = map.getSource("corridor-hotspot") as maplibregl.GeoJSONSource | undefined;
    hotspotSrc?.setData(hotspotGeoJson);

    const stationsSrc = map.getSource("corridor-stations") as maplibregl.GeoJSONSource | undefined;
    stationsSrc?.setData(stationsGeoJson);

    map.fitBounds(corridorBounds, {
      padding: fitPadding,
      duration: 420,
    });

    rebuildStationLabels(map);
  }, [
    corridorBounds,
    corridorGeoJson,
    fitPadding,
    hotspotGeoJson,
    rebuildStationLabels,
    stationsGeoJson,
  ]);

  // Synchronize live train pin, active segment, and label collision avoidance cleanly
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

    applyCollisionFreeLabelLayout(map);
  }, [
    activeSegmentGeoJson,
    applyCollisionFreeLabelLayout,
    markerInfo,
    telemetry.confidence_class,
    telemetry.provenance,
    telemetry.source_type,
    telemetry.trip_key.train_number,
  ]);

  const handleFocusTrain = () => {
    mapRef.current?.flyTo({
      center: [markerInfo.lon, markerInfo.lat],
      zoom: isCorridor ? 10.4 : 8.5,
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
    <section
      className="map-card"
      aria-label={isCorridor ? `Corridor ${corridorId} live map` : "All Romania train route map"}
    >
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
                : isCorridor
                  ? `Fit entire ${corridorId} corridor`
                  : "Fit full Romanian train route"
            }
          >
            {corridorId === "M300" ? (
              <Flame size={15} aria-hidden="true" />
            ) : (
              <Maximize2 size={14} aria-hidden="true" />
            )}
            <span>
              {corridorId === "M300" ? "Brazi–Buftea" : isCorridor ? `Fit ${corridorId}` : "Fit Route"}
            </span>
          </button>
          <button
            type="button"
            className={`map-pill-btn ${showOsmTiles ? "map-pill-btn--accent" : ""}`}
            onClick={() => {
              if (showOsmTiles) {
                setUseOnlineBasemap(false);
              } else {
                setOsmTileFallback(false);
                setUseOnlineBasemap(true);
              }
            }}
            title="Toggle OpenStreetMap basemap (on by default; automatically falls back to offline canvas without network)"
          >
            <Layers size={15} aria-hidden="true" />
            <span>{showOsmTiles ? "OSM" : "Offline"}</span>
          </button>
        </div>
      </div>

      <div className="map-caption-bar">
        <div className="map-caption-left">
          <MapPin size={14} aria-hidden="true" />
          <span className="map-caption-area">{markerInfo.areaLabel}</span>
        </div>
        <span className="map-caption-meta tabular-nums">
          {isCorridor ? (
            <>
              <code>{telemetry.segment_id}</code> · {Math.round(telemetry.progress_m)} m
            </>
          ) : (
            <span>Official CFR Route · {schedule.stops.length} stops</span>
          )}
        </span>
      </div>
    </section>
  );
}
