import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  ArrowRight,
  Clock,
  Compass,
  Flame,
  Layers,
  MapPin,
  Maximize2,
  Navigation,
  Radar,
  TrainFront,
  WifiOff,
  X,
} from "lucide-react";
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
  TRAIN_CATEGORY_META,
  cleanStationName,
  getRadarProvenanceMeta,
  getTrainCategoryCode,
  isAnchorTrainNumber,
  isBraziBufteaHotspot,
  resolveTrainMarkerCoords,
} from "../services/telemetryLogic";
import type {
  AggregatedTrainTelemetry,
  ApiConnectionMode,
  MapViewMode,
  PublicLiveRadarResponse,
  PublicLiveRadarTrain,
  PublicRailNetworkGeoJson,
  RadarCategoryFilter,
  RadarTimePreset,
  RailSegment,
  TrainSchedule,
} from "../types/contracts";

interface CorridorMapProps {
  corridorId: string;
  schedule: TrainSchedule;
  segments: RailSegment[];
  telemetry: AggregatedTrainTelemetry;
  mapMode: MapViewMode;
  onChangeMapMode: (mode: MapViewMode) => void;
  radarResponse: PublicLiveRadarResponse;
  radarApiMode: ApiConnectionMode;
  radarCategory: RadarCategoryFilter;
  onChangeRadarCategory: (cat: RadarCategoryFilter) => void;
  radarTimePreset: RadarTimePreset;
  onChangeRadarTimePreset: (preset: RadarTimePreset) => void;
  railNetwork: PublicRailNetworkGeoJson | null;
  myTrainRadarPin: PublicLiveRadarTrain | null;
  onTrackRadarTrain: (train: PublicLiveRadarTrain) => void;
}

interface ManagedStationLabel {
  id: string;
  anchor: CorridorStationAnchor;
  marker: maplibregl.Marker;
  chipEl: HTMLSpanElement;
}

interface ManagedRadarMarker {
  trainNumber: string;
  marker: maplibregl.Marker;
  wrapEl: HTMLDivElement;
  headingEl: HTMLSpanElement;
  discEl: HTMLSpanElement;
  tagEl: HTMLSpanElement;
  currentLon: number;
  currentLat: number;
  animFrameId: number | null;
}

export const DEFAULT_USE_ONLINE_BASEMAP = true;

export const ROMANIA_RADAR_BOUNDS: [[number, number], [number, number]] = [
  [20.2, 43.6],
  [29.8, 48.3],
];

const EMPTY_FEATURE_COLLECTION = {
  type: "FeatureCollection" as const,
  features: [],
};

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

function buildNationalAnchorsFromSchedule(schedule: TrainSchedule): CorridorStationAnchor[] {
  const geoStops = schedule.stops.filter(
    (s): s is typeof s & { lat: number; lon: number } =>
      typeof s.lat === "number" &&
      Number.isFinite(s.lat) &&
      typeof s.lon === "number" &&
      Number.isFinite(s.lon)
  );

  if (geoStops.length === 0) return [];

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

function glideMarkerTo(
  marker: maplibregl.Marker,
  fromLon: number,
  fromLat: number,
  toLon: number,
  toLat: number,
  onStep: (lon: number, lat: number) => void,
  onDone: () => void,
  durationMs = 650
): number | null {
  const dLon = toLon - fromLon;
  const dLat = toLat - fromLat;
  const dist = Math.hypot(dLon, dLat);
  if (dist < 1e-6 || dist > 0.6 || typeof window === "undefined" || !window.requestAnimationFrame) {
    marker.setLngLat([toLon, toLat]);
    onStep(toLon, toLat);
    onDone();
    return null;
  }

  const start = performance.now();
  let frameId: number | null = null;

  const tick = (now: number) => {
    const rawT = Math.min(1, (now - start) / durationMs);
    const eased = 1 - (1 - rawT) ** 3;
    const lon = fromLon + dLon * eased;
    const lat = fromLat + dLat * eased;
    marker.setLngLat([lon, lat]);
    onStep(lon, lat);
    if (rawT < 1) {
      frameId = window.requestAnimationFrame(tick);
    } else {
      onDone();
    }
  };

  frameId = window.requestAnimationFrame(tick);
  return frameId;
}

export function CorridorMap({
  corridorId,
  schedule,
  segments,
  telemetry,
  mapMode,
  onChangeMapMode,
  radarResponse,
  radarApiMode,
  radarCategory,
  onChangeRadarCategory,
  radarTimePreset,
  onChangeRadarTimePreset,
  railNetwork,
  myTrainRadarPin,
  onTrackRadarTrain,
}: CorridorMapProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const mapLoadedRef = useRef<boolean>(false);
  const trainMarkerRef = useRef<maplibregl.Marker | null>(null);
  const myTrainPosRef = useRef<{ lon: number; lat: number; animFrameId: number | null } | null>(
    null
  );
  const stationLabelsRef = useRef<ManagedStationLabel[]>([]);
  const radarMarkersRef = useRef<Map<string, ManagedRadarMarker>>(new Map());

  const [useOnlineBasemap, setUseOnlineBasemap] = useState(DEFAULT_USE_ONLINE_BASEMAP);
  const [osmTileFallback, setOsmTileFallback] = useState(
    () => typeof navigator !== "undefined" && navigator.onLine === false
  );
  const [tappedRadarTrainNumber, setTappedRadarTrainNumber] = useState<string | null>(null);

  const showOsmTiles = useOnlineBasemap && !osmTileFallback;
  const isRadarMode = mapMode === "romania_radar";
  const isRadarModeRef = useRef(isRadarMode);
  isRadarModeRef.current = isRadarMode;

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

  // Dismiss tapped radar card when leaving Romania Radar mode
  useEffect(() => {
    if (!isRadarMode) {
      setTappedRadarTrainNumber(null);
    }
  }, [isRadarMode]);

  const tappedRadarTrain = useMemo(() => {
    if (!tappedRadarTrainNumber) return null;
    return (
      radarResponse.trains.find((t) => t.train_number === tappedRadarTrainNumber) ?? null
    );
  }, [radarResponse.trains, tappedRadarTrainNumber]);

  const isCorridor = isDeepCorridor(corridorId);
  const isAnchor = isAnchorTrainNumber(schedule.trip_key.train_number);
  const nationalAnchors = useMemo(() => buildNationalAnchorsFromSchedule(schedule), [schedule]);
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

  const baseMarkerInfo = useMemo(
    () => resolveTrainMarkerCoords(telemetry, segments, corridorId, schedule),
    [telemetry, segments, corridorId, schedule]
  );

  // D-86: Continuous gliding coordinates for My Train when active on radar (and no GPS/Demo override)
  const effectiveMyTrainMarker = useMemo(() => {
    if (myTrainRadarPin) {
      return {
        lon: myTrainRadarPin.lon,
        lat: myTrainRadarPin.lat,
        bearingDeg: myTrainRadarPin.bearing_deg,
        areaLabel: `${cleanStationName(myTrainRadarPin.prev_station)} → ${cleanStationName(myTrainRadarPin.next_station)} (${Math.round(myTrainRadarPin.leg_progress_pct)}%)`,
        isContinuousRadar: true,
        provenance: myTrainRadarPin.provenance,
        source: myTrainRadarPin.position_source,
      };
    }
    return {
      lon: baseMarkerInfo.lon,
      lat: baseMarkerInfo.lat,
      bearingDeg: null as number | null,
      areaLabel: baseMarkerInfo.areaLabel,
      isContinuousRadar: false,
      provenance: telemetry.provenance,
      source: telemetry.source_type,
    };
  }, [baseMarkerInfo, myTrainRadarPin, telemetry.provenance, telemetry.source_type]);

  const markerInfoRef = useRef(effectiveMyTrainMarker);
  markerInfoRef.current = effectiveMyTrainMarker;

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

  const hotspotGeoJson = useMemo(() => {
    if (corridorId !== "M300") {
      return EMPTY_FEATURE_COLLECTION;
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
    if (effectiveMyTrainMarker.isContinuousRadar) {
      return {
        type: "FeatureCollection" as const,
        features: [
          {
            type: "Feature" as const,
            properties: { segment_id: myTrainRadarPin?.segment_id ?? "RADAR_GLIDE" },
            geometry: {
              type: "Point" as const,
              coordinates: [effectiveMyTrainMarker.lon, effectiveMyTrainMarker.lat],
            },
          },
        ],
      };
    }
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
              coordinates: [effectiveMyTrainMarker.lon, effectiveMyTrainMarker.lat],
            },
          },
        ],
      };
    }
    return EMPTY_FEATURE_COLLECTION;
  }, [
    anchors.length,
    effectiveMyTrainMarker.isContinuousRadar,
    effectiveMyTrainMarker.lat,
    effectiveMyTrainMarker.lon,
    isCorridor,
    myTrainRadarPin?.segment_id,
    segments,
    telemetry.segment_id,
  ]);

  const applyCollisionFreeLabelLayout = useCallback(
    (map: maplibregl.Map) => {
      const managed = stationLabelsRef.current;
      if (managed.length === 0) return;

      if (isRadarModeRef.current) {
        for (const item of managed) {
          item.chipEl.style.display = "none";
          item.chipEl.dataset.side = "hidden";
        }
        return;
      }

      const canvas = map.getCanvas();
      const rect = canvas.getBoundingClientRect();
      const width = rect.width || canvas.clientWidth || 360;
      const height = rect.height || canvas.clientHeight || 305;

      const activePin = markerInfoRef.current;
      const pinScreen = map.project([activePin.lon, activePin.lat]);
      const trainLabelText = trainLabelRef.current;
      const trainPinW = Math.max(82, Math.round(trainLabelText.length * 7.8 + 42));

      const obstacles: ScreenBox[] = [
        {
          left: pinScreen.x - trainPinW / 2,
          right: pinScreen.x + trainPinW / 2,
          top: pinScreen.y - 42,
          bottom: pinScreen.y - 10,
        },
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
    },
    [corridorId]
  );

  const rebuildStationLabels = useCallback(
    (map: maplibregl.Map) => {
      stationLabelsRef.current.forEach((m) => m.marker.remove());
      stationLabelsRef.current = anchors
        .filter((s) => s.is_major)
        .map((st, idx) => {
          // Outer marker root is owned by MapLibre (NEVER set position: relative here per D-76c)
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

  const clearRadarMarkers = useCallback(() => {
    for (const managed of radarMarkersRef.current.values()) {
      if (managed.animFrameId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(managed.animFrameId);
      }
      managed.marker.remove();
    }
    radarMarkersRef.current.clear();
  }, []);

  const syncLayerVisibility = useCallback((map: maplibregl.Map, radarActive: boolean) => {
    const myTrainVis = radarActive ? "none" : "visible";
    const radarVis = radarActive ? "visible" : "none";

    const myTrainLayerIds = [
      "active-corridor-casing",
      "active-corridor-line",
      "corridor-hotspot-line",
      "active-segment-dot",
      "corridor-stations-dots",
    ];
    for (const id of myTrainLayerIds) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, "visibility", myTrainVis);
      }
    }
    if (map.getLayer("public-rail-network-line")) {
      map.setLayoutProperty("public-rail-network-line", "visibility", radarVis);
    }

    if (trainMarkerRef.current) {
      trainMarkerRef.current.getElement().style.display = radarActive ? "none" : "inline-flex";
    }
  }, []);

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
      center: [25.0, 45.8],
      zoom: 6.0,
      attributionControl: false,
    });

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

    const handleMapClick = () => {
      if (isRadarModeRef.current) {
        setTappedRadarTrainNumber(null);
      }
    };

    map.on("load", () => {
      mapLoadedRef.current = true;

      // D-86: Subtle slate national railway backdrop for Romania Radar mode
      map.addSource("public-rail-network", {
        type: "geojson",
        data: (railNetwork ?? EMPTY_FEATURE_COLLECTION) as GeoJSON.GeoJSON,
      });
      map.addLayer({
        id: "public-rail-network-line",
        type: "line",
        source: "public-rail-network",
        layout: {
          "line-cap": "round",
          "line-join": "round",
          visibility: isRadarModeRef.current ? "visible" : "none",
        },
        paint: {
          "line-color": [
            "case",
            ["==", ["get", "line_class"], "mainline"],
            "#334155",
            "#64748b",
          ],
          "line-width": ["case", ["==", ["get", "line_class"], "mainline"], 1.8, 1.15],
          "line-opacity": 0.62,
        },
      });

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

      // My Train marker root (subpixelPositioning: true, NEVER set position: relative per D-76c)
      const markerEl = document.createElement("div");
      markerEl.className = "train-map-pin";
      markerEl.dataset.source = effectiveMyTrainMarker.source;
      markerEl.dataset.provenance = effectiveMyTrainMarker.provenance;
      markerEl.dataset.confidence = telemetry.confidence_class;
      markerEl.innerHTML = `<span class="train-map-pin__pulse"></span><span class="train-map-pin__arrow" aria-hidden="true">▲</span><span class="train-map-pin__label">${telemetry.trip_key.train_number}</span>`;

      trainMarkerRef.current = new maplibregl.Marker({
        element: markerEl,
        anchor: "bottom",
        offset: [0, -10],
        subpixelPositioning: true,
      })
        .setLngLat([effectiveMyTrainMarker.lon, effectiveMyTrainMarker.lat])
        .addTo(map);

      myTrainPosRef.current = {
        lon: effectiveMyTrainMarker.lon,
        lat: effectiveMyTrainMarker.lat,
        animFrameId: null,
      };

      syncLayerVisibility(map, isRadarModeRef.current);

      if (isRadarModeRef.current) {
        map.fitBounds(ROMANIA_RADAR_BOUNDS, {
          padding: { top: 72, bottom: 26, left: 16, right: 16 },
          duration: 0,
        });
      } else {
        map.fitBounds(corridorBounds, {
          padding: fitPadding,
          duration: 0,
        });
      }

      rebuildStationLabels(map);
    });

    map.on("moveend", handleRelayout);
    map.on("zoomend", handleRelayout);
    map.on("resize", handleRelayout);
    map.on("click", handleMapClick);

    mapRef.current = map;

    return () => {
      mapLoadedRef.current = false;
      map.off("error", handleMapError);
      map.off("moveend", handleRelayout);
      map.off("zoomend", handleRelayout);
      map.off("resize", handleRelayout);
      map.off("click", handleMapClick);
      if (myTrainPosRef.current?.animFrameId && typeof window !== "undefined") {
        window.cancelAnimationFrame(myTrainPosRef.current.animFrameId);
      }
      myTrainPosRef.current = null;
      clearRadarMarkers();
      stationLabelsRef.current.forEach((m) => m.marker.remove());
      stationLabelsRef.current = [];
      trainMarkerRef.current?.remove();
      trainMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showOsmTiles]);

  // Feed public rail network GeoJSON into the map once fetched
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;
    const src = map.getSource("public-rail-network") as maplibregl.GeoJSONSource | undefined;
    src?.setData((railNetwork ?? EMPTY_FEATURE_COLLECTION) as GeoJSON.GeoJSON);
  }, [railNetwork]);

  // Switch cleanly between My Train & Romania Radar viewports and layer visibility
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;

    syncLayerVisibility(map, isRadarMode);
    applyCollisionFreeLabelLayout(map);

    const resizeTimer = window.setTimeout(() => {
      map.resize();
      if (isRadarMode) {
        map.fitBounds(ROMANIA_RADAR_BOUNDS, {
          padding: { top: 72, bottom: 26, left: 16, right: 16 },
          duration: 460,
        });
      } else {
        map.fitBounds(corridorBounds, {
          padding: fitPadding,
          duration: 460,
        });
      }
    }, 40);

    return () => window.clearTimeout(resizeTimer);
  }, [applyCollisionFreeLabelLayout, corridorBounds, fitPadding, isRadarMode, syncLayerVisibility]);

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

    rebuildStationLabels(map);

    if (!isRadarMode) {
      map.fitBounds(corridorBounds, {
        padding: fitPadding,
        duration: 420,
      });
    }
  }, [
    corridorBounds,
    corridorGeoJson,
    fitPadding,
    hotspotGeoJson,
    isRadarMode,
    rebuildStationLabels,
    stationsGeoJson,
  ]);

  // Synchronize My Train gliding pin (with continuous radar bearing & smooth lerp)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;

    if (trainMarkerRef.current) {
      const marker = trainMarkerRef.current;
      const prev = myTrainPosRef.current;
      if (prev?.animFrameId && typeof window !== "undefined") {
        window.cancelAnimationFrame(prev.animFrameId);
      }

      const startLon = prev?.lon ?? effectiveMyTrainMarker.lon;
      const startLat = prev?.lat ?? effectiveMyTrainMarker.lat;
      const frameId = glideMarkerTo(
        marker,
        startLon,
        startLat,
        effectiveMyTrainMarker.lon,
        effectiveMyTrainMarker.lat,
        (lon, lat) => {
          if (myTrainPosRef.current) {
            myTrainPosRef.current.lon = lon;
            myTrainPosRef.current.lat = lat;
          }
        },
        () => {
          if (myTrainPosRef.current) {
            myTrainPosRef.current.animFrameId = null;
          }
          if (mapLoadedRef.current) {
            applyCollisionFreeLabelLayout(map);
          }
        }
      );

      myTrainPosRef.current = {
        lon: startLon,
        lat: startLat,
        animFrameId: frameId,
      };

      const el = marker.getElement();
      el.dataset.source = effectiveMyTrainMarker.source;
      el.dataset.provenance = effectiveMyTrainMarker.provenance;
      el.dataset.confidence = effectiveMyTrainMarker.isContinuousRadar
        ? "SCHEDULE_ONLY"
        : telemetry.confidence_class;

      const labelNode = el.querySelector(".train-map-pin__label");
      if (labelNode) {
        labelNode.textContent = telemetry.trip_key.train_number;
      }

      const arrowNode = el.querySelector(".train-map-pin__arrow") as HTMLElement | null;
      if (arrowNode) {
        if (effectiveMyTrainMarker.bearingDeg !== null) {
          arrowNode.style.display = "inline-block";
          arrowNode.style.transform = `rotate(${Math.round(effectiveMyTrainMarker.bearingDeg)}deg)`;
        } else {
          arrowNode.style.display = "none";
        }
      }
    }

    const activeSource = map.getSource("active-segment") as maplibregl.GeoJSONSource | undefined;
    activeSource?.setData(activeSegmentGeoJson);

    applyCollisionFreeLabelLayout(map);
  }, [
    activeSegmentGeoJson,
    applyCollisionFreeLabelLayout,
    effectiveMyTrainMarker,
    telemetry.confidence_class,
    telemetry.trip_key.train_number,
  ]);

  // Synchronize live Romania Radar gliding train markers (subpixelPositioning: true, D-76c safe!)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoadedRef.current) return;

    if (!isRadarMode) {
      clearRadarMarkers();
      return;
    }

    const existing = radarMarkersRef.current;
    const seen = new Set<string>();

    for (const train of radarResponse.trains) {
      seen.add(train.train_number);
      const provMeta = getRadarProvenanceMeta(train);
      const isSelectedPin =
        train.train_number === tappedRadarTrainNumber ||
        train.train_number === telemetry.trip_key.train_number;
      const showTag =
        isSelectedPin ||
        train.is_anchor_train ||
        train.position_source !== "TIMETABLE_INTERPOLATED";
      const rankCode = getTrainCategoryCode(train.train_number);

      let managed = existing.get(train.train_number);
      if (!managed) {
        // Marker root strictly preserves MapLibre's `.maplibregl-marker` positioning (NO position: relative!)
        const rootEl = document.createElement("button");
        rootEl.type = "button";
        rootEl.className = "radar-marker-hit";
        rootEl.setAttribute(
          "aria-label",
          `${train.train_number} ${cleanStationName(train.origin)} to ${cleanStationName(train.destination)} (${provMeta.consumerLabel})`
        );

        const wrapEl = document.createElement("div");
        wrapEl.className = "radar-pin-wrap";

        const pulseEl = document.createElement("span");
        pulseEl.className = "radar-pin-pulse";
        pulseEl.setAttribute("aria-hidden", "true");

        const headingEl = document.createElement("span");
        headingEl.className = "radar-pin-heading";
        headingEl.setAttribute("aria-hidden", "true");

        const discEl = document.createElement("span");
        discEl.className = "radar-pin-disc";

        const tagEl = document.createElement("span");
        tagEl.className = "radar-pin-tag";
        tagEl.textContent = train.train_number;

        wrapEl.appendChild(pulseEl);
        wrapEl.appendChild(headingEl);
        wrapEl.appendChild(discEl);
        wrapEl.appendChild(tagEl);
        rootEl.appendChild(wrapEl);

        const trainNum = train.train_number;
        rootEl.addEventListener("click", (ev) => {
          ev.stopPropagation();
          setTappedRadarTrainNumber(trainNum);
        });

        const marker = new maplibregl.Marker({
          element: rootEl,
          anchor: "center",
          subpixelPositioning: true,
        })
          .setLngLat([train.lon, train.lat])
          .addTo(map);

        managed = {
          trainNumber: train.train_number,
          marker,
          wrapEl,
          headingEl,
          discEl,
          tagEl,
          currentLon: train.lon,
          currentLat: train.lat,
          animFrameId: null,
        };
        existing.set(train.train_number, managed);
      } else {
        if (managed.animFrameId !== null && typeof window !== "undefined") {
          window.cancelAnimationFrame(managed.animFrameId);
        }
        const entry = managed;
        entry.animFrameId = glideMarkerTo(
          entry.marker,
          entry.currentLon,
          entry.currentLat,
          train.lon,
          train.lat,
          (lon, lat) => {
            entry.currentLon = lon;
            entry.currentLat = lat;
          },
          () => {
            entry.animFrameId = null;
          }
        );
      }

      managed.wrapEl.dataset.source = train.position_source;
      managed.wrapEl.dataset.provenance = train.provenance;
      managed.wrapEl.dataset.pulse = provMeta.pulse ? "true" : "false";
      managed.wrapEl.dataset.selected = isSelectedPin ? "true" : "false";
      managed.wrapEl.dataset.anchor = train.is_anchor_train ? "true" : "false";
      managed.headingEl.style.transform = `rotate(${Math.round(train.bearing_deg)}deg)`;
      managed.discEl.textContent = rankCode;
      managed.tagEl.style.display = showTag ? "inline-flex" : "none";
    }

    for (const [trainNum, managed] of existing.entries()) {
      if (!seen.has(trainNum)) {
        if (managed.animFrameId !== null && typeof window !== "undefined") {
          window.cancelAnimationFrame(managed.animFrameId);
        }
        managed.marker.remove();
        existing.delete(trainNum);
      }
    }
  }, [
    clearRadarMarkers,
    isRadarMode,
    radarResponse.trains,
    tappedRadarTrainNumber,
    telemetry.trip_key.train_number,
  ]);

  const handleFocusTrain = () => {
    mapRef.current?.flyTo({
      center: [effectiveMyTrainMarker.lon, effectiveMyTrainMarker.lat],
      zoom: isCorridor ? 10.4 : 8.5,
      duration: 480,
    });
  };

  const handleFocusCorridorStretch = () => {
    if (corridorId === "M300" && isAnchor) {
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

  const handleResetRomaniaView = () => {
    mapRef.current?.fitBounds(ROMANIA_RADAR_BOUNDS, {
      padding: { top: 72, bottom: 26, left: 16, right: 16 },
      duration: 460,
    });
  };

  const tappedProvMeta = tappedRadarTrain ? getRadarProvenanceMeta(tappedRadarTrain) : null;
  const tappedRankMeta = tappedRadarTrain
    ? TRAIN_CATEGORY_META[getTrainCategoryCode(tappedRadarTrain.train_number)]
    : null;

  return (
    <section
      className="map-card"
      aria-label={
        isRadarMode
          ? "Live All-Romania passenger train radar map"
          : isCorridor
            ? `Corridor ${corridorId} live map`
            : "All Romania train route map"
      }
    >
      {/* 1-Tap Segmented Map Mode Toolbar: My Train | Romania Radar */}
      <div className="map-mode-bar" role="tablist" aria-label="Map view mode">
        <button
          type="button"
          role="tab"
          aria-selected={!isRadarMode}
          className={`map-mode-btn ${!isRadarMode ? "map-mode-btn--active" : ""}`}
          onClick={() => onChangeMapMode("my_train")}
        >
          <TrainFront size={15} aria-hidden="true" />
          <span>My Train</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={isRadarMode}
          className={`map-mode-btn ${isRadarMode ? "map-mode-btn--active" : ""}`}
          onClick={() => onChangeMapMode("romania_radar")}
        >
          <Radar size={15} aria-hidden="true" />
          <span>Romania Radar</span>
          <span className="map-mode-count tabular-nums">{radarResponse.active_train_count}</span>
        </button>
      </div>

      <div className={`map-canvas-wrap ${isRadarMode ? "map-canvas-wrap--radar" : ""}`}>
        <div ref={mapContainerRef} className="map-canvas" />

        {/* Floating >= 44px tap controls */}
        {!isRadarMode ? (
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
                corridorId === "M300" && isAnchor
                  ? "Zoom to Brazi–Buftea corridor stretch"
                  : isCorridor && isAnchor
                    ? `Fit entire ${corridorId} corridor`
                    : "Fit full Romanian train route"
              }
            >
              {corridorId === "M300" && isAnchor ? (
                <Flame size={15} aria-hidden="true" />
              ) : (
                <Maximize2 size={14} aria-hidden="true" />
              )}
              <span>
                {corridorId === "M300" && isAnchor
                  ? "Brazi–Buftea"
                  : isCorridor && isAnchor
                    ? `Fit ${corridorId}`
                    : "Fit Route"}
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
        ) : (
          <div className="radar-controls-stack">
            <div className="radar-controls-row">
              {/* Express (IC/IRN/IR) | All */}
              <div className="radar-seg-group" role="group" aria-label="Filter radar train categories">
                <button
                  type="button"
                  aria-pressed={radarCategory === "EXPRESS"}
                  className={`radar-seg-btn ${
                    radarCategory === "EXPRESS" ? "radar-seg-btn--active" : ""
                  }`}
                  onClick={() => onChangeRadarCategory("EXPRESS")}
                >
                  Express
                </button>
                <button
                  type="button"
                  aria-pressed={radarCategory === "ALL"}
                  className={`radar-seg-btn ${
                    radarCategory === "ALL" ? "radar-seg-btn--active" : ""
                  }`}
                  onClick={() => onChangeRadarCategory("ALL")}
                >
                  All
                </button>
              </div>

              {/* Now | 10:15 Peak */}
              <div className="radar-seg-group" role="group" aria-label="Select radar time">
                <button
                  type="button"
                  aria-pressed={radarTimePreset === "NOW"}
                  className={`radar-seg-btn ${
                    radarTimePreset === "NOW" ? "radar-seg-btn--active" : ""
                  }`}
                  onClick={() => onChangeRadarTimePreset("NOW")}
                >
                  Now
                </button>
                <button
                  type="button"
                  aria-pressed={radarTimePreset === "PEAK_1015"}
                  className={`radar-seg-btn ${
                    radarTimePreset === "PEAK_1015" ? "radar-seg-btn--active" : ""
                  }`}
                  onClick={() => onChangeRadarTimePreset("PEAK_1015")}
                >
                  10:15 Peak
                </button>
              </div>

              <button
                type="button"
                className="radar-icon-btn"
                onClick={handleResetRomaniaView}
                title="Fit all of Romania"
                aria-label="Fit all of Romania"
              >
                <Maximize2 size={15} aria-hidden="true" />
              </button>
            </div>

            {radarApiMode === "OFFLINE_FIXTURE_FALLBACK" && (
              <div className="radar-offline-chip" role="status">
                <WifiOff size={12} aria-hidden="true" />
                <span>Offline 10:15 snapshot · {radarResponse.active_train_count} trains</span>
              </div>
            )}
          </div>
        )}

        {/* Tap-Any-Moving-Train Mobile Bottom Overlay Card inside Radar Map */}
        {isRadarMode && tappedRadarTrain && tappedProvMeta && tappedRankMeta && (
          <div
            className="radar-train-card"
            role="region"
            aria-label={`Selected radar train ${tappedRadarTrain.train_number}`}
          >
            <div className="radar-train-card-top">
              <div className="radar-train-card-id">
                <span className={`rank-badge rank-badge--${tappedRankMeta.tone}`}>
                  {tappedRankMeta.code}
                </span>
                <strong className="radar-train-card-num">{tappedRadarTrain.train_number}</strong>
                <span className={`pill pill--radar-${tappedProvMeta.tone}`}>
                  <span>
                    {tappedProvMeta.consumerLabel} · {tappedProvMeta.provenance}
                  </span>
                </span>
              </div>
              <button
                type="button"
                className="radar-card-close-btn"
                onClick={() => setTappedRadarTrainNumber(null)}
                aria-label="Dismiss train preview"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="radar-train-card-route">
              <span>{cleanStationName(tappedRadarTrain.origin)}</span>
              <ArrowRight size={13} aria-hidden="true" />
              <span>{cleanStationName(tappedRadarTrain.destination)}</span>
            </div>

            <div className="radar-train-card-leg">
              <div className="radar-train-card-leg-row tabular-nums">
                <span className="radar-leg-copy">
                  En route: <strong>{cleanStationName(tappedRadarTrain.prev_station)}</strong> →{" "}
                  <strong>{cleanStationName(tappedRadarTrain.next_station)}</strong>
                </span>
                <strong className="radar-leg-pct">
                  {Math.round(tappedRadarTrain.leg_progress_pct)}%
                </strong>
              </div>
              <div
                className="radar-progress-track"
                role="progressbar"
                aria-valuenow={Math.round(tappedRadarTrain.leg_progress_pct)}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className={`radar-progress-fill radar-progress-fill--${tappedProvMeta.tone}`}
                  style={{
                    width: `${Math.max(4, Math.min(100, tappedRadarTrain.leg_progress_pct))}%`,
                  }}
                />
              </div>
              {tappedRadarTrain.ttl_remaining_sec !== null && (
                <div className="radar-ttl-note tabular-nums">
                  <Clock size={12} aria-hidden="true" />
                  <span>
                    GDPR RAM TTL: <strong>{tappedRadarTrain.ttl_remaining_sec} s</strong> remaining
                    (auto-erased at 120 s)
                  </span>
                </div>
              )}
            </div>

            <button
              type="button"
              className="btn-hero-primary radar-track-cta"
              onClick={() => {
                setTappedRadarTrainNumber(null);
                onTrackRadarTrain(tappedRadarTrain);
              }}
            >
              <Navigation size={15} aria-hidden="true" />
              <span>Track This Train</span>
            </button>
          </div>
        )}
      </div>

      {/* Bottom Map Caption Bar */}
      {isRadarMode ? (
        <div className="map-caption-bar map-caption-bar--radar">
          <div className="radar-legend-row" aria-label="Radar pin provenance legend">
            <span className="radar-legend-item">
              <span className="radar-dot radar-dot--blue" aria-hidden="true" />
              <span>Timetable (MODELED)</span>
            </span>
            <span className="radar-legend-item">
              <span className="radar-dot radar-dot--emerald" aria-hidden="true" />
              <span>GPS (OBSERVED)</span>
            </span>
            <span className="radar-legend-item">
              <span className="radar-dot radar-dot--violet" aria-hidden="true" />
              <span>Demo</span>
            </span>
          </div>
          <span className="map-caption-meta tabular-nums">
            {radarResponse.at_local} RO · {radarResponse.live_gps_count} GPS
          </span>
        </div>
      ) : (
        <div className="map-caption-bar">
          <div className="map-caption-left">
            <MapPin size={14} aria-hidden="true" />
            <span className="map-caption-area">{effectiveMyTrainMarker.areaLabel}</span>
          </div>
          <span className="map-caption-meta tabular-nums">
            {effectiveMyTrainMarker.isContinuousRadar ? (
              <span>Timetable Est. · MODELED</span>
            ) : isCorridor ? (
              <>
                <code>{telemetry.segment_id}</code> · {Math.round(telemetry.progress_m)} m
              </>
            ) : (
              <span>Official CFR Route · {schedule.stops.length} stops</span>
            )}
          </span>
        </div>
      )}
    </section>
  );
}
