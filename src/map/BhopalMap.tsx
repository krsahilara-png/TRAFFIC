import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { Compass, Layers, Maximize2, Minimize2, RefreshCw, X } from 'lucide-react';
import {
  DEFAULT_MAP_TILE_PROVIDER,
  MAP_TILE_PROVIDERS,
  TILE_PROVIDER_FALLBACK_ORDER,
  getNextFallbackTileProvider,
  type MapTileProviderId,
} from './tileProviders.ts';
import { CITY_REGISTRY } from '../cities/cityRegistry.ts';
import {
  generateCongestionForecast,
  scoreToCongestionLevel,
} from '../intelligence/congestionForecast.ts';
import type {
  BhopalNetworkGraph,
  CongestionLevel,
  RoadSegment,
  RoutePrediction,
  SegmentMetrics,
  SimulationSnapshot,
  VehicleClass,
} from '../types/traffic.ts';

export type VehicleCategoryFilter =
  | 'all'
  | 'private'
  | 'two_wheeler'
  | 'transit'
  | 'emergency';

export interface MapFocusRequest {
  key: number;
  bounds?: [[number, number], [number, number]];
  center?: [number, number];
  zoom?: number;
}

interface BhopalMapProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  selectedIntersectionId: string | null;
  onSelectIntersection: (id: string) => void;
  selectedSegmentId?: string | null;
  onSelectSegment?: (id: string | null) => void;
  selectedCorridorId?: string | null;
  highlightedSegmentIds?: string[] | null;
  highlightedIntersectionIds?: string[] | null;
  roadSeverityFilter?: 'all' | CongestionLevel;
  focusRequest?: MapFocusRequest | null;
  resetViewKey?: number;
  routeOverlay?: RoutePrediction | null;
  showTraffic?: boolean;
  showVehicles?: boolean;
  showSignals?: boolean;
  showCoordination?: boolean;
  showCongestion?: boolean;
  showHeatmap?: boolean;
  heatmapMode?: 'current' | 'pred_15' | 'pred_30' | 'pred_60' | 'peak';
  showEmergencyCorridors?: boolean;
  vehicleCategoryFilter?: VehicleCategoryFilter;
  wsConnected?: boolean;
  wsReconnectCount?: number;
  isTelemetryStale?: boolean;
  telemetryAgeSec?: number;
  selectedAreaLabel?: string | null;
  onClearSelectedArea?: () => void;
  heightClass?: string;
  wrapperClassName?: string;
}

type TileStatusState = 'loading' | 'ready' | 'fallback' | 'vector_only';

const CONGESTION_COLORS: Record<CongestionLevel, string> = {
  free: '#22C55E',
  moderate: '#EAB308',
  heavy: '#F97316',
  gridlock: '#DC2626',
};

const VEHICLE_CLASS_LABELS: Record<VehicleClass, string> = {
  car: 'Car',
  two_wheeler: 'Two-Wheeler',
  auto: 'Auto-Rickshaw',
  bus: 'Bus',
  ambulance: 'Ambulance',
  fire_tender: 'Fire Tender',
};

function matchesVehicleCategory(
  cls: VehicleClass,
  filter: VehicleCategoryFilter,
): boolean {
  if (filter === 'all') return true;
  if (filter === 'private') return cls === 'car' || cls === 'auto';
  if (filter === 'two_wheeler') return cls === 'two_wheeler';
  if (filter === 'transit') return cls === 'bus';
  if (filter === 'emergency') return cls === 'ambulance' || cls === 'fire_tender';
  return true;
}

/**
 * Builds a DOM-safe Leaflet popup element using textContent (no raw HTML interpolation).
 */
function buildSegmentPopupElement(
  seg: RoadSegment,
  metrics: SegmentMetrics | undefined,
  color: string,
  isStale = false,
): HTMLElement {
  const root = document.createElement('div');
  root.style.minWidth = '210px';
  root.style.fontSize = '12px';

  const titleEl = document.createElement('div');
  titleEl.style.fontWeight = '600';
  titleEl.style.marginBottom = '3px';
  titleEl.textContent = seg.name;
  root.appendChild(titleEl);

  const metaEl = document.createElement('div');
  metaEl.style.color = '#94a3b8';
  metaEl.style.marginBottom = '4px';
  metaEl.textContent = `${(seg.lengthMeters / 1000).toFixed(2)} km · ${seg.lanes} lanes · Limit ${seg.speedLimitKmh} km/h`;
  root.appendChild(metaEl);

  const statusEl = document.createElement('div');
  statusEl.style.color = color === '#7F1D1D' ? '#93000A' : color;
  statusEl.style.fontWeight = '600';
  statusEl.style.marginBottom = '3px';
  const staleSuffix = isStale ? ' · STALE' : '';
  if (metrics?.closed && metrics.closureSeverity === 'full') {
    statusEl.textContent = `FULL CLOSURE (${metrics.closureReason || 'Diversion'}) · Sim${staleSuffix}`;
  } else if (metrics?.closureSeverity === 'partial') {
    statusEl.textContent = `PARTIAL CLOSURE 50% CAP · Est. ${metrics.avgSpeedKmh} km/h${staleSuffix}`;
  } else {
    statusEl.textContent = `${(metrics?.congestionLevel ?? 'free').toUpperCase()} (Sim) · ${metrics?.avgSpeedKmh ?? seg.speedLimitKmh} km/h (Est.) · ${metrics?.vehicleCount ?? 0} sim vehicles${staleSuffix}`;
  }
  root.appendChild(statusEl);

  const srcEl = document.createElement('div');
  srcEl.style.color = '#64748b';
  srcEl.style.fontSize = '11px';
  srcEl.textContent = isStale
    ? 'Geometry: Real OSM · Traffic: Simulated (Telemetry Stale)'
    : 'Geometry: Real OSM · Traffic/Speed: Simulated Engine';
  root.appendChild(srcEl);

  return root;
}

export function BhopalMap({
  network,
  snapshot,
  selectedIntersectionId,
  onSelectIntersection,
  selectedSegmentId = null,
  onSelectSegment,
  selectedCorridorId = null,
  highlightedSegmentIds = null,
  highlightedIntersectionIds = null,
  roadSeverityFilter = 'all',
  focusRequest = null,
  resetViewKey = 0,
  routeOverlay = null,
  showTraffic = true,
  showVehicles = true,
  showSignals = true,
  showCoordination = true,
  showCongestion = true,
  showHeatmap = false,
  heatmapMode = 'current',
  showEmergencyCorridors = true,
  vehicleCategoryFilter = 'all',
  wsConnected = true,
  wsReconnectCount = 0,
  isTelemetryStale = false,
  telemetryAgeSec = 0,
  selectedAreaLabel = null,
  onClearSelectedArea,
  heightClass = 'h-[580px]',
  wrapperClassName = '',
}: BhopalMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);

  // Separate panes/groups so vehicle ticks never recreate road or signal DOM layers
  const corridorHaloGroupRef = useRef<L.LayerGroup | null>(null);
  const segmentsGroupRef = useRef<L.LayerGroup | null>(null);
  const coordinationGroupRef = useRef<L.LayerGroup | null>(null);
  const congestionGroupRef = useRef<L.LayerGroup | null>(null);
  const nodesGroupRef = useRef<L.LayerGroup | null>(null);
  const vehiclesGroupRef = useRef<L.LayerGroup | null>(null);

  const segmentLayersMapRef = useRef<
    Map<string, { casing: L.Polyline; ribbon: L.Polyline }>
  >(new Map());
  const nodeLayersMapRef = useRef<
    Map<string, { halo: L.CircleMarker; marker: L.CircleMarker }>
  >(new Map());

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [providerId, setProviderId] = useState<MapTileProviderId>(DEFAULT_MAP_TILE_PROVIDER);
  const [tileStatus, setTileStatus] = useState<TileStatusState>('loading');
  const [tileNotice, setTileNotice] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [mapZoom, setMapZoom] = useState<number>(network.defaultZoom);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const centerLat = network.center[0];
  const centerLng = network.center[1];
  const defaultZoom = network.defaultZoom;
  const intersectionsRef = useRef(network.intersections);
  intersectionsRef.current = network.intersections;

  const onSelectIntersectionRef = useRef(onSelectIntersection);
  onSelectIntersectionRef.current = onSelectIntersection;
  const onSelectSegmentRef = useRef(onSelectSegment);
  onSelectSegmentRef.current = onSelectSegment;

  const bhopalCityDef = useMemo(
    () => CITY_REGISTRY.getCity('bhopal') ?? CITY_REGISTRY.getDefaultCity(),
    [],
  );

  const fitBhopalViewport = (map: L.Map, animate: boolean) => {
    const pts = intersectionsRef.current.map((n) => [n.lat, n.lng] as [number, number]);
    if (pts.length >= 2) {
      const bounds = L.latLngBounds(pts);
      map.fitBounds(bounds, {
        paddingTopLeft: [46, 40],
        paddingBottomRight: [40, 36],
        maxZoom: 13,
        animate,
      });
    } else {
      map.setView([centerLat, centerLng], defaultZoom, { animate });
    }
  };

  // Initialize Leaflet map once for component lifetime and enforce Bhopal-only maxBounds/zoom
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const { minLat, maxLat, minLng, maxLng } = bhopalCityDef.bounds;
    const bhopalMaxBounds = L.latLngBounds(
      [minLat - 0.03, minLng - 0.03],
      [maxLat + 0.03, maxLng + 0.03],
    );

    const map = L.map(el, {
      center: [centerLat, centerLng],
      zoom: defaultZoom,
      minZoom: 11,
      maxZoom: 18,
      maxBounds: bhopalMaxBounds,
      maxBoundsViscosity: 0.85,
      zoomControl: true,
      preferCanvas: false,
      zoomSnap: 0.5,
      zoomDelta: 0.5,
      fadeAnimation: false,
    });

    const nodesPane = map.createPane('nodesPane');
    nodesPane.style.zIndex = '450';
    const vehiclesPane = map.createPane('vehiclesPane');
    vehiclesPane.style.zIndex = '465';

    corridorHaloGroupRef.current = L.layerGroup().addTo(map);
    segmentsGroupRef.current = L.layerGroup().addTo(map);
    coordinationGroupRef.current = L.layerGroup().addTo(map);
    congestionGroupRef.current = L.layerGroup().addTo(map);
    nodesGroupRef.current = L.layerGroup().addTo(map);
    vehiclesGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const handleZoomEnd = () => {
      setMapZoom(map.getZoom());
    };
    map.on('zoomend', handleZoomEnd);

    let rafId = 0;
    let didInitialFit = false;
    let lastWidth = el.clientWidth;
    let lastHeight = el.clientHeight;
    let lastDpr = window.devicePixelRatio || 1;

    const syncMapSize = () => {
      if (!containerRef.current || mapRef.current !== map) return;
      const w = containerRef.current.clientWidth;
      const h = containerRef.current.clientHeight;
      const dpr = window.devicePixelRatio || 1;
      if (w <= 0 || h <= 0) return;

      const sizeChanged = w !== lastWidth || h !== lastHeight;
      const dprChanged = Math.abs(dpr - lastDpr) > 0.01;
      lastWidth = w;
      lastHeight = h;
      lastDpr = dpr;

      map.invalidateSize({ animate: false, pan: false });
      if (!didInitialFit) {
        didInitialFit = true;
        fitBhopalViewport(map, false);
        setMapZoom(map.getZoom());
        return;
      }
      if (sizeChanged || dprChanged) {
        map.fire('moveend');
      }
    };

    const scheduleSync = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        syncMapSize();
      });
    };

    scheduleSync();
    const settleTimer1 = window.setTimeout(scheduleSync, 150);
    const settleTimer2 = window.setTimeout(scheduleSync, 400);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        scheduleSync();
      });
      observer.observe(el);
      if (el.parentElement) {
        observer.observe(el.parentElement);
      }
    }

    window.addEventListener('resize', scheduleSync);
    window.visualViewport?.addEventListener('resize', scheduleSync);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer1);
      window.clearTimeout(settleTimer2);
      observer?.disconnect();
      window.removeEventListener('resize', scheduleSync);
      window.visualViewport?.removeEventListener('resize', scheduleSync);
      map.off('zoomend', handleZoomEnd);
      if (tileLayerRef.current) {
        map.removeLayer(tileLayerRef.current);
        tileLayerRef.current = null;
      }
      map.remove();
      mapRef.current = null;
    };
    // Map instance stays bound to component lifetime so user pan/zoom is preserved
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Attach / swap keyless tile layer with automatic fallback on network/CDN errors
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
      tileLayerRef.current = null;
    }

    const spec = MAP_TILE_PROVIDERS[providerId];
    if (!spec.urlTemplate) {
      setTileStatus('vector_only');
      setTileNotice(
        'OpenStreetMap raster tiles could not be loaded; displaying Bhopal vector road geometry and live intersections.',
      );
      return;
    }

    setTileStatus('loading');
    let loadedTileCount = 0;
    let errorTileCount = 0;
    let switchedAway = false;

    const layerOptions: L.TileLayerOptions = {
      attribution: spec.attribution,
      maxZoom: spec.maxZoom,
      maxNativeZoom: spec.maxZoom,
      detectRetina: false,
      crossOrigin: false,
      keepBuffer: 4,
      updateWhenZooming: false,
    };
    if (spec.subdomains) {
      layerOptions.subdomains = spec.subdomains;
    }

    const layer = L.tileLayer(spec.urlTemplate, layerOptions);

    layer.on('loading', () => {
      if (!switchedAway && loadedTileCount === 0) {
        setTileStatus('loading');
      }
    });

    layer.on('tileload', () => {
      loadedTileCount += 1;
      errorTileCount = 0;
      if (!switchedAway) {
        setTileStatus('ready');
        if (providerId === DEFAULT_MAP_TILE_PROVIDER) {
          setTileNotice(null);
        }
      }
    });

    layer.on('load', () => {
      if (!switchedAway && loadedTileCount > 0) {
        setTileStatus('ready');
      }
    });

    layer.on('tileerror', () => {
      if (switchedAway) return;
      errorTileCount += 1;
      if (loadedTileCount === 0 && errorTileCount >= 4) {
        switchedAway = true;
        const nextProvider = getNextFallbackTileProvider(providerId);
        if (nextProvider) {
          const nextSpec = MAP_TILE_PROVIDERS[nextProvider];
          setTileStatus(nextProvider === 'vector_only' ? 'vector_only' : 'fallback');
          setTileNotice(
            nextProvider === 'vector_only'
              ? `Map tiles failed to load (${spec.shortLabel} unavailable); showing Bhopal vector road network instead.`
              : `${spec.shortLabel} tiles failed to load; switched to ${nextSpec.shortLabel} (keyless OpenStreetMap fallback).`,
          );
          setProviderId(nextProvider);
        } else {
          setTileStatus('vector_only');
          setTileNotice(
            'OpenStreetMap tile servers are unreachable; rendering Bhopal vector network geometry offline.',
          );
        }
      }
    });

    layer.addTo(map);
    layer.bringToBack();
    tileLayerRef.current = layer;

    return () => {
      layer.off();
      if (mapRef.current && tileLayerRef.current === layer) {
        mapRef.current.removeLayer(layer);
        tileLayerRef.current = null;
      }
    };
  }, [providerId, retryToken]);

  // Build structural road segments & intersection markers once per network change
  useEffect(() => {
    const segGroup = segmentsGroupRef.current;
    const nodeGroup = nodesGroupRef.current;
    if (!segGroup || !nodeGroup) return;

    segGroup.clearLayers();
    nodeGroup.clearLayers();
    const segMap = new Map<string, { casing: L.Polyline; ribbon: L.Polyline }>();
    const nodeMap = new Map<string, { halo: L.CircleMarker; marker: L.CircleMarker }>();

    for (const seg of network.segments) {
      const baseWeight =
        seg.roadClass === 'arterial' ? 4.2 : seg.roadClass === 'primary' ? 3.4 : 2.8;

      const casing = L.polyline(seg.waypoints, {
        color: '#0F172A',
        weight: baseWeight + 2,
        opacity: 0.34,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
      }).addTo(segGroup);

      const ribbon = L.polyline(seg.waypoints, {
        color: '#16A34A',
        weight: baseWeight,
        opacity: 0.9,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(segGroup);

      ribbon.bindPopup(buildSegmentPopupElement(seg, undefined, '#16A34A'), {
        autoPanPaddingTopLeft: L.point(56, 56),
        autoPanPaddingBottomRight: L.point(240, 76),
      });
      ribbon.on('click', () => {
        onSelectSegmentRef.current?.(seg.id);
      });

      segMap.set(seg.id, { casing, ribbon });
    }

    for (const node of network.intersections) {
      const halo = L.circleMarker([node.lat, node.lng], {
        pane: 'nodesPane',
        radius: 13,
        color: '#0F172A',
        weight: 1.5,
        fillColor: '#38BDF8',
        fillOpacity: 0,
        opacity: 0,
        interactive: false,
      }).addTo(nodeGroup);

      const marker = L.circleMarker([node.lat, node.lng], {
        pane: 'nodesPane',
        radius: 6,
        color: '#FFFFFF',
        weight: 1.75,
        fillColor: '#16A34A',
        fillOpacity: 0.98,
      }).addTo(nodeGroup);

      marker.on('click', () => onSelectIntersectionRef.current(node.id));
      marker.bindTooltip(node.name, { direction: 'top', offset: [0, -8] });
      nodeMap.set(node.id, { halo, marker });
    }

    segmentLayersMapRef.current = segMap;
    nodeLayersMapRef.current = nodeMap;

    return () => {
      segGroup.clearLayers();
      nodeGroup.clearLayers();
      segmentLayersMapRef.current.clear();
      nodeLayersMapRef.current.clear();
    };
  }, [network]);

  // Operational Bhopal definition only (never load synthetic test fixtures on the operational map)
  const activeCityDef = bhopalCityDef;

  const activeCorridor = useMemo(
    () =>
      selectedCorridorId
        ? activeCityDef.corridors.find((c) => c.id === selectedCorridorId) ?? null
        : null,
    [activeCityDef, selectedCorridorId],
  );

  // Explicit pan/zoom when user selects a Bhopal place, road, intersection, or corridor
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusRequest) return;
    if (focusRequest.bounds) {
      const [[minLat, minLng], [maxLat, maxLng]] = focusRequest.bounds;
      const latSpan = Math.abs(maxLat - minLat);
      const lngSpan = Math.abs(maxLng - minLng);
      if (latSpan < 0.002 && lngSpan < 0.002) {
        map.setView([(minLat + maxLat) / 2, (minLng + maxLng) / 2], 15, { animate: true });
      } else {
        map.fitBounds(focusRequest.bounds, {
          paddingTopLeft: [56, 56],
          paddingBottomRight: [56, 56],
          maxZoom: 15,
          animate: true,
        });
      }
    } else if (focusRequest.center) {
      map.setView(focusRequest.center, focusRequest.zoom ?? 15, { animate: true });
    }
  }, [focusRequest]);

  // Return to full Bhopal network extent when requested externally
  useEffect(() => {
    if (resetViewKey <= 0) return;
    const map = mapRef.current;
    if (!map) return;
    fitBhopalViewport(map, true);
  }, [resetViewKey]);

  // Layer B (Traffic) & Layer C (Intersections) — fast in-place style updates (preserves open popups/tooltips)
  useEffect(() => {
    const corridorSegs = activeCorridor ? new Set(activeCorridor.segmentIds) : null;
    const corridorNodes = activeCorridor ? new Set(activeCorridor.intersectionIds) : null;
    const areaSegs = highlightedSegmentIds ? new Set(highlightedSegmentIds) : null;
    const areaNodes = highlightedIntersectionIds ? new Set(highlightedIntersectionIds) : null;
    const zoomScale =
      mapZoom >= 15 ? 1.32 : mapZoom >= 13.5 ? 1.14 : mapZoom <= 11.5 ? 0.85 : 1.0;

    for (const seg of network.segments) {
      const layers = segmentLayersMapRef.current.get(seg.id);
      if (!layers) continue;

      const metrics = snapshot?.segmentMetrics[seg.id];
      const fullClosed = Boolean(metrics?.closed && metrics.closureSeverity !== 'partial');
      const partialClosed = metrics?.closureSeverity === 'partial';
      const inCorridor = !corridorSegs || corridorSegs.has(seg.id);
      const inArea = !areaSegs || areaSegs.has(seg.id);
      const segLevel: CongestionLevel = metrics?.congestionLevel ?? 'free';
      const matchesSeverity =
        roadSeverityFilter === 'all' || segLevel === roadSeverityFilter;
      const isSelectedSeg = seg.id === selectedSegmentId;
      const isHighlighted = inCorridor && inArea && matchesSeverity;

      const color = showTraffic
        ? fullClosed
          ? '#7F1D1D'
          : partialClosed
            ? '#F59E0B'
            : CONGESTION_COLORS[segLevel]
        : '#475569';

      const baseWeight =
        (seg.roadClass === 'arterial' ? 4.2 : seg.roadClass === 'primary' ? 3.4 : 2.8) *
        zoomScale;
      const weight = isSelectedSeg
        ? baseWeight + 2.2
        : areaSegs && inArea
          ? baseWeight + 0.9
          : baseWeight;

      layers.casing.setStyle({
        color: isSelectedSeg ? '#38BDF8' : '#0F172A',
        weight: weight + (isSelectedSeg ? 3 : 2),
        opacity: isSelectedSeg
          ? 0.78
          : !matchesSeverity
            ? 0.08
            : showTraffic
              ? isHighlighted
                ? 0.38
                : 0.12
              : 0.2,
      });

      layers.ribbon.setStyle({
        color,
        weight,
        opacity: !matchesSeverity
          ? 0.12
          : showTraffic
            ? isHighlighted
              ? fullClosed
                ? 0.96
                : 0.94
              : 0.24
            : isHighlighted
              ? 0.52
              : 0.2,
        dashArray: fullClosed ? '8, 8' : partialClosed ? '4, 6' : undefined,
      });

      layers.ribbon.setPopupContent(
        buildSegmentPopupElement(seg, metrics, color, isTelemetryStale),
      );
    }

    for (const node of network.intersections) {
      const layers = nodeLayersMapRef.current.get(node.id);
      if (!layers) continue;

      const sig = snapshot?.signals[node.id];
      const isSelected = node.id === selectedIntersectionId;
      const inCorridor = !corridorNodes || corridorNodes.has(node.id);
      const inArea = !areaNodes || areaNodes.has(node.id);
      const nodeHighlighted = inCorridor && inArea;

      let fillColor = '#38BDF8';
      if (showSignals && sig) {
        if (sig.phase === 'ALL_RED') {
          fillColor = '#7F1D1D';
        } else if (sig.emergencyPreempted) {
          fillColor = '#EF4444';
        } else if (sig.spillbackGated) {
          fillColor = '#D97706';
        } else if (sig.phase === 'YELLOW') {
          fillColor = '#F59E0B';
        } else {
          fillColor = sig.activeAxis === 'NS' ? '#16A34A' : '#2563EB';
        }
      } else if (!showSignals) {
        fillColor = '#64748B';
      }

      const showAreaHalo = Boolean(areaNodes && inArea && !isSelected);
      layers.halo.setStyle({
        color: isSelected ? '#22D3EE' : '#38BDF8',
        fillColor: isSelected ? '#22D3EE' : '#38BDF8',
        opacity: isSelected ? 0.95 : showAreaHalo ? 0.65 : 0,
        fillOpacity: isSelected ? 0.25 : showAreaHalo ? 0.14 : 0,
      });

      layers.marker.setRadius(
        isSelected ? 8.5 : showAreaHalo ? 7 : showSignals ? 6 : 4.5,
      );
      layers.marker.setStyle({
        color: '#FFFFFF',
        weight: isSelected ? 2.5 : 1.75,
        fillColor,
        fillOpacity: nodeHighlighted ? 0.98 : 0.35,
        opacity: nodeHighlighted ? 1 : 0.45,
      });

      const srcShort =
        sig?.activeControlSource === 'REAL_CV_INFERENCE'
          ? 'CV-INF'
          : sig?.activeControlSource === 'MANUAL'
            ? 'MANUAL'
            : 'SIM';
      const staleTag = isTelemetryStale ? ' · STALE' : '';
      layers.marker.setTooltipContent(
        `${node.name}${sig ? ` (${sig.phase === 'ALL_RED' ? 'ALL-RED' : `${sig.activeAxis} ${sig.phase}`} ${sig.remainingSeconds}s · Sim Q:${sig.queueByAxis.NS + sig.queueByAxis.EW} · ${srcShort}${staleTag})` : ''}`,
      );
    }
  }, [
    network,
    snapshot,
    selectedIntersectionId,
    selectedSegmentId,
    activeCorridor,
    highlightedSegmentIds,
    highlightedIntersectionIds,
    roadSeverityFilter,
    showTraffic,
    showSignals,
    mapZoom,
    isTelemetryStale,
  ]);

  // Layer E (Network Coordination, Corridor Highlight, Congestion Propagation, Routes & Emergencies)
  useEffect(() => {
    const haloGroup = corridorHaloGroupRef.current;
    const coordGroup = coordinationGroupRef.current;
    const congGroup = congestionGroupRef.current;
    if (!haloGroup || !coordGroup || !congGroup) return;

    haloGroup.clearLayers();
    coordGroup.clearLayers();
    congGroup.clearLayers();

    // Highlight selected area segments or active corridor lightly beneath the traffic ribbon
    const haloIds = new Set<string>([
      ...(activeCorridor?.segmentIds ?? []),
      ...(highlightedSegmentIds ?? []),
    ]);
    for (const segId of haloIds) {
      const seg = network.segments.find((s) => s.id === segId);
      if (!seg) continue;
      L.polyline(seg.waypoints, {
        color: '#0284C7',
        weight: 10,
        opacity: 0.28,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
      }).addTo(haloGroup);
    }

    if (routeOverlay && routeOverlay.reachable && routeOverlay.waypoints.length >= 2) {
      L.polyline(routeOverlay.waypoints, {
        color: '#0F172A',
        weight: 8,
        opacity: 0.45,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
      }).addTo(coordGroup);
      L.polyline(routeOverlay.waypoints, {
        color: '#2563EB',
        weight: 5,
        opacity: 0.96,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(coordGroup);
    }

    if (showCoordination && snapshot) {
      // Neighbor coordination links around the selected junction (distinct cyan/amber dashed overlay)
      if (selectedIntersectionId && snapshot.cityWideCoordination?.neighborMessages) {
        const selectedNode = network.intersections.find(
          (n) => n.id === selectedIntersectionId,
        );
        if (selectedNode) {
          const msgs = snapshot.cityWideCoordination.neighborMessages.filter(
            (m) => m.toIntersectionId === selectedIntersectionId,
          );
          for (const msg of msgs) {
            const fromNode = network.intersections.find(
              (n) => n.id === msg.fromIntersectionId,
            );
            if (!fromNode) continue;
            const degraded = msg.isStale || msg.isDisconnected;
            L.polyline(
              [
                [fromNode.lat, fromNode.lng],
                [selectedNode.lat, selectedNode.lng],
              ],
              {
                color: degraded ? '#F59E0B' : '#06B6D4',
                weight: 2,
                opacity: 0.78,
                dashArray: '4, 6',
                interactive: false,
              },
            ).addTo(coordGroup);
          }
        }
      }
    }

    if (showEmergencyCorridors && snapshot) {
      // Active emergency preemption corridors
      for (const emg of snapshot.activeEmergencies) {
        if (emg.status !== 'active') continue;
        const pts: [number, number][] = [];
        for (const segId of emg.routeSegmentIds) {
          const seg = network.segments.find((s) => s.id === segId);
          if (seg) pts.push(...seg.waypoints);
        }
        if (pts.length >= 2) {
          L.polyline(pts, {
            color: '#EF4444',
            weight: 5.5,
            opacity: 0.95,
            lineCap: 'round',
            lineJoin: 'round',
            dashArray: '10, 6',
          }).addTo(coordGroup);
        }
      }
    }

    // Predictive & Current Congestion Heatmap (native Leaflet translucent circles — zero paid deps)
    if (showHeatmap && snapshot) {
      const forecast =
        heatmapMode === 'current'
          ? null
          : generateCongestionForecast({
              network,
              snapshot,
              horizonMinutes:
                heatmapMode === 'pred_15'
                  ? 15
                  : heatmapMode === 'pred_60'
                    ? 60
                    : 30,
              overrideReferenceHour: heatmapMode === 'peak' ? 17.5 : undefined,
            });
      const nodeForecastById = new Map(
        (forecast?.intersections ?? []).map((n) => [n.intersectionId, n]),
      );
      const segForecastById = new Map(
        (forecast?.segments ?? []).map((s) => [s.segmentId, s]),
      );
      const modeLabel =
        heatmapMode === 'current'
          ? 'Current (Sim)'
          : heatmapMode === 'pred_15'
            ? '+15m Predicted'
            : heatmapMode === 'pred_30'
              ? '+30m Predicted'
              : heatmapMode === 'pred_60'
                ? '+60m Predicted'
                : 'Peak Pattern (18:00 IST Model)';

      for (const node of network.intersections) {
        const sig = snapshot.signals[node.id];
        const fc = nodeForecastById.get(node.id);
        const score = fc ? fc.predictedScore : Math.round(sig?.occupancyPct ?? 0);
        const lvl = scoreToCongestionLevel(score);
        if (roadSeverityFilter !== 'all' && lvl !== roadSeverityFilter) continue;
        const heatColor =
          score >= 80
            ? '#DC2626'
            : score >= 58
              ? '#F97316'
              : score >= 34
                ? '#EAB308'
                : '#22C55E';
        const radiusMeters = 280 + Math.min(440, score * 4.2);
        L.circle([node.lat, node.lng], {
          radius: radiusMeters,
          color: heatColor,
          weight: 0,
          fillColor: heatColor,
          fillOpacity: Math.min(0.42, 0.14 + (score / 100) * 0.28),
          interactive: false,
        }).addTo(haloGroup);
      }

      for (const seg of network.segments) {
        if (seg.waypoints.length < 2) continue;
        const metrics = snapshot.segmentMetrics[seg.id];
        const sfc = segForecastById.get(seg.id);
        const score = sfc
          ? sfc.predictedScore
          : Math.max(metrics?.forwardOccupancyPct ?? 0, metrics?.reverseOccupancyPct ?? 0);
        const lvl = scoreToCongestionLevel(score);
        if (roadSeverityFilter !== 'all' && lvl !== roadSeverityFilter) continue;
        const heatColor =
          score >= 80
            ? '#DC2626'
            : score >= 58
              ? '#F97316'
              : score >= 34
                ? '#EAB308'
                : '#22C55E';
        const midPt = seg.waypoints[Math.floor(seg.waypoints.length / 2)];
        const circle = L.circle(midPt, {
          radius: 190 + Math.min(260, score * 2.5),
          color: heatColor,
          weight: 0,
          fillColor: heatColor,
          fillOpacity: Math.min(0.32, 0.08 + (score / 100) * 0.22),
        }).addTo(haloGroup);
        circle.bindTooltip(
          `${modeLabel}: ${seg.name} · Index ${Math.round(score)}/100`,
          { direction: 'top' },
        );
      }
    }

    // Congestion propagation bottleneck markers (non-low risk edges)
    if (showCongestion && snapshot?.cityWideCoordination?.congestionPropagation) {
      const edges = snapshot.cityWideCoordination.congestionPropagation.propagationEdges;
      const seenSegments = new Set<string>();
      for (const edge of edges) {
        if (edge.riskLevel === 'low' || seenSegments.has(edge.segmentId)) continue;
        seenSegments.add(edge.segmentId);
        const seg = network.segments.find((s) => s.id === edge.segmentId);
        if (!seg || seg.waypoints.length < 2) continue;
        const midPt = seg.waypoints[Math.floor(seg.waypoints.length / 2)];
        const ringColor =
          edge.riskLevel === 'critical'
            ? '#7F1D1D'
            : edge.riskLevel === 'high'
              ? '#EF4444'
              : '#F59E0B';
        const marker = L.circleMarker(midPt, {
          radius: 9,
          color: ringColor,
          weight: 2.25,
          dashArray: '3, 3',
          fillColor: ringColor,
          fillOpacity: 0.24,
        }).addTo(congGroup);
        marker.bindTooltip(
          `Propagation ${edge.riskLevel.toUpperCase()} (${edge.propagationRiskScore}/100, Sim): ${edge.segmentName} · Sim Occ ${edge.measuredValues.linkOccupancyPct}%`,
          { direction: 'top', offset: [0, -6] },
        );
      }
    }
  }, [
    network,
    snapshot,
    selectedIntersectionId,
    activeCorridor,
    highlightedSegmentIds,
    roadSeverityFilter,
    routeOverlay,
    showCoordination,
    showCongestion,
    showHeatmap,
    heatmapMode,
    showEmergencyCorridors,
  ]);

  // Layer D (Vehicle Movement) — isolated high-frequency update with zoom-aware spatial decluttering
  useEffect(() => {
    const vehGroup = vehiclesGroupRef.current;
    if (!vehGroup) return;

    vehGroup.clearLayers();
    if (!showVehicles || !snapshot) return;

    const map = mapRef.current;
    const filtered = snapshot.vehicles.filter((v) =>
      matchesVehicleCategory(v.vehicleClass, vehicleCategoryFilter),
    );

    const emergencies = filtered.filter((v) => v.isEmergency);
    for (const veh of emergencies) {
      const m = L.circleMarker([veh.lat, veh.lng], {
        pane: 'vehiclesPane',
        radius: mapZoom >= 14 ? 6 : 5,
        color: '#FFFFFF',
        weight: 2,
        fillColor: '#EF4444',
        fillOpacity: 0.98,
      }).addTo(vehGroup);
      m.bindTooltip(
        `${VEHICLE_CLASS_LABELS[veh.vehicleClass]} · ${Math.round(veh.speedKmh)} km/h (Simulated Emergency)`,
        { direction: 'top', offset: [0, -6] },
      );
    }

    if (mapZoom > 11) {
      const minGapPx = mapZoom >= 14 ? 9 : 16;
      const minGapSq = minGapPx * minGapPx;
      const placedPoints: L.Point[] = [];

      const civilians = filtered
        .filter((v) => !v.isEmergency)
        .sort((a, b) => a.speedKmh - b.speedKmh);

      for (const veh of civilians) {
        if (map) {
          const pt = map.latLngToLayerPoint([veh.lat, veh.lng]);
          let crowded = false;
          for (let i = 0; i < placedPoints.length; i++) {
            const dx = pt.x - placedPoints[i].x;
            const dy = pt.y - placedPoints[i].y;
            if (dx * dx + dy * dy < minGapSq) {
              crowded = true;
              break;
            }
          }
          if (crowded) continue;
          placedPoints.push(pt);
        }

        const queued = veh.speedKmh < 2;
        const m = L.circleMarker([veh.lat, veh.lng], {
          pane: 'vehiclesPane',
          radius: mapZoom >= 14 ? 3.2 : 2.6,
          color: '#FFFFFF',
          weight: 1.25,
          fillColor: queued ? '#F59E0B' : '#1E293B',
          fillOpacity: 0.95,
        }).addTo(vehGroup);
        m.bindTooltip(
          `${VEHICLE_CLASS_LABELS[veh.vehicleClass]} · ${Math.round(veh.speedKmh)} km/h · Wait ${veh.waitSeconds}s [Simulated]`,
          { direction: 'top', offset: [0, -5] },
        );
      }
    }
  }, [snapshot, showVehicles, vehicleCategoryFilter, mapZoom]);

  const currentProvider = MAP_TILE_PROVIDERS[providerId];

  const handleRetryTiles = () => {
    setTileNotice(null);
    setTileStatus('loading');
    setProviderId(DEFAULT_MAP_TILE_PROVIDER);
    setRetryToken((prev) => prev + 1);
  };

  const handleRecenter = () => {
    const map = mapRef.current;
    if (!map) return;
    fitBhopalViewport(map, true);
  };

  const handleToggleFullscreen = async () => {
    const el = wrapperRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen();
        setIsFullscreen(true);
      } else {
        await document.exitFullscreen();
        setIsFullscreen(false);
      }
    } catch {
      // Fullscreen unavailable in embedded sandbox; ignore safely
    }
  };

  return (
    <div
      ref={wrapperRef}
      className={`relative w-full min-w-0 flex flex-col rounded-xl border border-[var(--uf-border)] overflow-hidden bg-[var(--uf-bg)] ${wrapperClassName}`}
    >
      <div className={`relative w-full min-w-0 flex-1 ${heightClass} min-h-[340px] overflow-hidden`}>
        <div
          ref={containerRef}
          data-basemap={
            providerId === 'vector_only' || tileStatus === 'vector_only'
              ? 'vector'
              : tileStatus === 'ready'
                ? 'raster-ready'
                : 'raster-loading'
          }
          className="w-full h-full"
        />

        {/* Compact Selected-Area Indicator (top-left beside Leaflet zoom controls, never overlapping roads) */}
        {selectedAreaLabel && (
          <div className="absolute top-2.5 left-12 z-[800] max-w-[calc(100%-280px)] hidden sm:inline-flex items-center gap-2 rounded-lg bg-[var(--uf-card)]/95 backdrop-blur border border-[var(--uf-accent-bright)]/50 px-3 py-1 text-[11px] text-[var(--uf-text-primary)] shadow-md">
            <span className="w-2 h-2 rounded-full bg-[var(--uf-primary)] shrink-0" aria-hidden="true" />
            <span className="truncate font-medium">{selectedAreaLabel}</span>
            {onClearSelectedArea && (
              <button
                type="button"
                onClick={onClearSelectedArea}
                title="Clear selected area"
                aria-label="Clear selected area"
                className="text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        {/* Top-right keyless basemap, reset view & fullscreen controls */}
        <div className="absolute top-2.5 right-2.5 z-[800] max-w-[calc(100%-54px)] flex flex-wrap items-center justify-end gap-1.5">
          <label className="inline-flex items-center gap-1.5 min-h-[32px] rounded-lg bg-[var(--uf-card)]/95 backdrop-blur border border-[var(--uf-border)] px-2.5 py-1 text-[11px] text-[var(--uf-text-primary)] shadow-lg">
            <Layers className="w-3.5 h-3.5 text-[var(--uf-accent-bright)] shrink-0" />
            <select
              aria-label="Map tile layer"
              value={providerId}
              onChange={(e) => {
                setTileNotice(null);
                setProviderId(e.target.value as MapTileProviderId);
              }}
              className="bg-transparent text-[var(--uf-text-primary)] focus:outline-none cursor-pointer"
            >
              {TILE_PROVIDER_FALLBACK_ORDER.map((id) => (
                <option key={id} value={id} className="bg-[var(--uf-card)] text-[var(--uf-text-primary)]">
                  {MAP_TILE_PROVIDERS[id].shortLabel}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={handleRecenter}
            title="Reset map bounds to monitored Bhopal network"
            aria-label="Reset map view"
            className="inline-flex items-center gap-1.5 min-h-[32px] rounded-lg bg-[var(--uf-card)]/95 backdrop-blur hover:bg-[var(--uf-raised)] border border-[var(--uf-border)] px-2.5 py-1 text-[11px] text-[var(--uf-text-primary)] shadow-lg transition-colors"
          >
            <Compass className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
            <span className="hidden sm:inline whitespace-nowrap">Reset View</span>
          </button>

          <button
            type="button"
            onClick={() => void handleToggleFullscreen()}
            title="Toggle map fullscreen"
            aria-label="Toggle map fullscreen"
            className="inline-flex items-center justify-center min-h-[32px] min-w-[32px] rounded-lg bg-[var(--uf-card)]/95 backdrop-blur hover:bg-[var(--uf-raised)] border border-[var(--uf-border)] p-1.5 text-[var(--uf-text-primary)] shadow-md transition-colors"
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5 text-[var(--uf-text-secondary)]" />
            )}
          </button>

          {(tileStatus === 'vector_only' || tileStatus === 'fallback') && (
            <button
              type="button"
              onClick={handleRetryTiles}
              className="inline-flex items-center gap-1 min-h-[32px] rounded-lg bg-[var(--uf-card)]/95 hover:bg-[var(--uf-raised)] border border-[var(--uf-warning-border)] px-2.5 py-1 text-[11px] text-[var(--uf-warning-fg)] shadow-md transition-colors"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Retry Tiles</span>
            </button>
          )}
        </div>

        {/* Unobtrusive bottom-left simulated provenance & WS freshness status */}
        <div className="pointer-events-none absolute bottom-2.5 left-2.5 z-[800] flex flex-col gap-1 max-w-[calc(100%-160px)]">
          {tileStatus === 'loading' && (
            <div className="w-fit rounded-md bg-[var(--uf-card)]/95 border border-[var(--uf-border)] px-2.5 py-0.5 text-[11px] text-[var(--uf-text-secondary)]">
              Loading {currentProvider.shortLabel} tiles...
            </div>
          )}

          {tileNotice && (
            <div className="pointer-events-auto max-w-sm rounded-md bg-[var(--uf-warning-bg)] border border-[var(--uf-warning-border)] px-2.5 py-1 text-[11px] text-[var(--uf-warning-fg)] shadow-md">
              {tileNotice}
            </div>
          )}

          {isTelemetryStale && (
            <div
              role="status"
              className="w-fit rounded-md bg-[var(--uf-error-bg)] border border-[var(--uf-error-border)] px-2.5 py-0.5 text-[11px] font-mono font-semibold text-[var(--uf-error-fg)] shadow-md"
            >
              STALE TELEMETRY ({telemetryAgeSec}s old) — Not live
            </div>
          )}

          {snapshot && (
            <div className="inline-flex w-fit flex-wrap items-center gap-1.5 rounded-md bg-[var(--uf-card)]/95 backdrop-blur border border-[var(--uf-warning-border)]/70 px-2.5 py-0.5 text-[11px] font-mono text-[var(--uf-warning-fg)] shadow">
              <span className="font-semibold">SIMULATED</span>
              <span className="text-[var(--uf-text-secondary)] tabular-nums">
                · Tick {snapshot.tick}
                {(snapshot.predictiveControl?.activeCameraIntersections.length ?? 0) > 0
                  ? ` · ${snapshot.predictiveControl?.activeCameraIntersections.length} CAMERA`
                  : ''}
              </span>
              <span
                className={
                  isTelemetryStale
                    ? 'text-[var(--uf-error-fg)]'
                    : wsConnected
                      ? 'text-[var(--uf-good-fg)]'
                      : wsReconnectCount > 0
                        ? 'text-[var(--uf-warning-fg)]'
                        : 'text-[var(--uf-text-secondary)]'
                }
              >
                ·{' '}
                {isTelemetryStale
                  ? 'Stale'
                  : wsConnected
                    ? 'Connected'
                    : wsReconnectCount > 0
                      ? 'Reconnecting'
                      : 'Offline'}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Legend + Topology Summary Footer (outside map canvas so intersections remain unobstructed) */}
      <div className="px-3.5 py-2.5 bg-[var(--uf-card)] border-t border-[var(--uf-border)] flex flex-wrap items-center justify-between gap-2.5 text-[11px] text-[var(--uf-text-secondary)] shrink-0">
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-1 bg-[#22C55E] inline-block rounded-full" />
            <span>Free flow</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-1 bg-[#EAB308] inline-block rounded-full" />
            <span>Moderate</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-1 bg-[#F97316] inline-block rounded-full" />
            <span>Heavy</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-1 bg-[#DC2626] inline-block rounded-full" />
            <span>Severe / Jammed</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[var(--uf-primary)] border border-white inline-block" />
            <span>Selected</span>
          </span>
          <span className="text-[var(--uf-text-muted)]">
            · Monitored roads only (OSM unmonitored roads uncolored)
          </span>
        </div>
        <span className="font-mono text-[var(--uf-text-muted)] tabular-nums">
          {network.intersections.length}J · {network.segments.length}S · {activeCityDef.corridors.length}C · {activeCityDef.zones.length}Z · {currentProvider.shortLabel}
        </span>
      </div>
    </div>
  );
}
