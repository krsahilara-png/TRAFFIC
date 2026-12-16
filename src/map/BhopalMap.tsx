import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { Compass, Layers, RefreshCw } from 'lucide-react';
import {
  DEFAULT_MAP_TILE_PROVIDER,
  MAP_TILE_PROVIDERS,
  TILE_PROVIDER_FALLBACK_ORDER,
  getNextFallbackTileProvider,
  type MapTileProviderId,
} from './tileProviders.ts';
import { CORRIDOR_BY_ID } from '../coordination/corridors.ts';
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

interface BhopalMapProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  selectedIntersectionId: string | null;
  onSelectIntersection: (id: string) => void;
  selectedSegmentId?: string | null;
  onSelectSegment?: (id: string | null) => void;
  selectedCorridorId?: string | null;
  routeOverlay?: RoutePrediction | null;
  showTraffic?: boolean;
  showVehicles?: boolean;
  showSignals?: boolean;
  showCoordination?: boolean;
  showCongestion?: boolean;
  vehicleCategoryFilter?: VehicleCategoryFilter;
  heightClass?: string;
}

type TileStatusState = 'loading' | 'ready' | 'fallback' | 'vector_only';

const CONGESTION_COLORS: Record<CongestionLevel, string> = {
  free: '#16A34A',
  moderate: '#F59E0B',
  heavy: '#EF4444',
  gridlock: '#7F1D1D',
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
): HTMLElement {
  const root = document.createElement('div');
  root.style.minWidth = '205px';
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
  statusEl.style.color = color === '#7F1D1D' ? '#FCA5A5' : color;
  statusEl.style.fontWeight = '600';
  statusEl.style.marginBottom = '3px';
  if (metrics?.closed && metrics.closureSeverity === 'full') {
    statusEl.textContent = `FULL CLOSURE (${metrics.closureReason || 'Diversion'}) · Sim`;
  } else if (metrics?.closureSeverity === 'partial') {
    statusEl.textContent = `PARTIAL CLOSURE 50% CAP · Sim ${metrics.avgSpeedKmh} km/h`;
  } else {
    statusEl.textContent = `${(metrics?.congestionLevel ?? 'free').toUpperCase()} (Sim) · ${metrics?.avgSpeedKmh ?? seg.speedLimitKmh} km/h · ${metrics?.vehicleCount ?? 0} sim vehicles`;
  }
  root.appendChild(statusEl);

  const srcEl = document.createElement('div');
  srcEl.style.color = '#64748b';
  srcEl.style.fontSize = '11px';
  srcEl.textContent = 'Geometry: Real OSM · Traffic/Speed: Simulated Engine';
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
  routeOverlay = null,
  showTraffic = true,
  showVehicles = true,
  showSignals = true,
  showCoordination = true,
  showCongestion = true,
  vehicleCategoryFilter = 'all',
  heightClass = 'h-[580px]',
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

  const [providerId, setProviderId] = useState<MapTileProviderId>(DEFAULT_MAP_TILE_PROVIDER);
  const [tileStatus, setTileStatus] = useState<TileStatusState>('loading');
  const [tileNotice, setTileNotice] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [mapZoom, setMapZoom] = useState<number>(network.defaultZoom);

  const centerLat = network.center[0];
  const centerLng = network.center[1];
  const defaultZoom = network.defaultZoom;
  const intersectionsRef = useRef(network.intersections);
  intersectionsRef.current = network.intersections;

  const onSelectIntersectionRef = useRef(onSelectIntersection);
  onSelectIntersectionRef.current = onSelectIntersection;
  const onSelectSegmentRef = useRef(onSelectSegment);
  onSelectSegmentRef.current = onSelectSegment;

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

  // Initialize Leaflet map once for component lifetime and sync size cleanly across resizes
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [centerLat, centerLng],
      zoom: defaultZoom,
      zoomControl: true,
      preferCanvas: false,
      zoomSnap: 0.5,
      zoomDelta: 0.5,
      fadeAnimation: false,
    });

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
        radius: 13,
        color: '#0F172A',
        weight: 1.5,
        fillColor: '#38BDF8',
        fillOpacity: 0,
        opacity: 0,
        interactive: false,
      }).addTo(nodeGroup);

      const marker = L.circleMarker([node.lat, node.lng], {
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

  const activeCorridor = useMemo(
    () => (selectedCorridorId ? CORRIDOR_BY_ID.get(selectedCorridorId) ?? null : null),
    [selectedCorridorId],
  );

  // Layer B (Traffic) & Layer C (Intersections) — fast in-place style updates (preserves open popups/tooltips)
  useEffect(() => {
    const corridorSegs = activeCorridor ? new Set(activeCorridor.segmentIds) : null;
    const corridorNodes = activeCorridor ? new Set(activeCorridor.intersectionIds) : null;

    for (const seg of network.segments) {
      const layers = segmentLayersMapRef.current.get(seg.id);
      if (!layers) continue;

      const metrics = snapshot?.segmentMetrics[seg.id];
      const fullClosed = Boolean(metrics?.closed && metrics.closureSeverity !== 'partial');
      const partialClosed = metrics?.closureSeverity === 'partial';
      const inCorridor = !corridorSegs || corridorSegs.has(seg.id);
      const isSelectedSeg = seg.id === selectedSegmentId;

      const color = showTraffic
        ? fullClosed
          ? '#7F1D1D'
          : partialClosed
            ? '#F59E0B'
            : CONGESTION_COLORS[metrics?.congestionLevel ?? 'free']
        : '#475569';

      const baseWeight =
        seg.roadClass === 'arterial' ? 4.2 : seg.roadClass === 'primary' ? 3.4 : 2.8;
      const weight = isSelectedSeg ? baseWeight + 2 : baseWeight;

      layers.casing.setStyle({
        color: isSelectedSeg ? '#38BDF8' : '#0F172A',
        weight: weight + (isSelectedSeg ? 3 : 2),
        opacity: isSelectedSeg ? 0.72 : showTraffic ? (inCorridor ? 0.36 : 0.14) : 0.22,
      });

      layers.ribbon.setStyle({
        color,
        weight,
        opacity: showTraffic
          ? inCorridor
            ? fullClosed
              ? 0.96
              : 0.9
            : 0.3
          : inCorridor
            ? 0.52
            : 0.22,
        dashArray: fullClosed ? '8, 8' : partialClosed ? '4, 6' : undefined,
      });

      layers.ribbon.setPopupContent(buildSegmentPopupElement(seg, metrics, color));
    }

    for (const node of network.intersections) {
      const layers = nodeLayersMapRef.current.get(node.id);
      if (!layers) continue;

      const sig = snapshot?.signals[node.id];
      const isSelected = node.id === selectedIntersectionId;
      const inCorridor = !corridorNodes || corridorNodes.has(node.id);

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

      layers.halo.setStyle({
        opacity: isSelected ? 0.85 : 0,
        fillOpacity: isSelected ? 0.22 : 0,
      });

      layers.marker.setRadius(isSelected ? 8 : showSignals ? 6 : 4.5);
      layers.marker.setStyle({
        color: '#FFFFFF',
        weight: isSelected ? 2.5 : 1.75,
        fillColor,
        fillOpacity: inCorridor ? 0.98 : 0.45,
        opacity: inCorridor ? 1 : 0.55,
      });

      const srcShort =
        sig?.activeControlSource === 'REAL_CV_INFERENCE'
          ? 'CV-INF'
          : sig?.activeControlSource === 'MANUAL'
            ? 'MANUAL'
            : 'SIM';
      layers.marker.setTooltipContent(
        `${node.name}${sig ? ` (${sig.phase === 'ALL_RED' ? 'ALL-RED' : `${sig.activeAxis} ${sig.phase}`} ${sig.remainingSeconds}s · Sim Q:${sig.queueByAxis.NS + sig.queueByAxis.EW} · ${srcShort})` : ''}`,
      );
    }
  }, [
    network,
    snapshot,
    selectedIntersectionId,
    selectedSegmentId,
    activeCorridor,
    showTraffic,
    showSignals,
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

    // Highlight active corridor roads lightly beneath the traffic ribbon
    if (activeCorridor) {
      for (const segId of activeCorridor.segmentIds) {
        const seg = network.segments.find((s) => s.id === segId);
        if (!seg) continue;
        L.polyline(seg.waypoints, {
          color: '#0284C7',
          weight: 10,
          opacity: 0.26,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false,
        }).addTo(haloGroup);
      }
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
    routeOverlay,
    showCoordination,
    showCongestion,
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

  const handleRecenter = () => {
    const map = mapRef.current;
    if (!map) return;
    fitBhopalViewport(map, true);
  };

  const handleRetryTiles = () => {
    setTileNotice(null);
    if (providerId === 'vector_only') {
      setProviderId(DEFAULT_MAP_TILE_PROVIDER);
    } else {
      setRetryToken((c) => c + 1);
    }
  };

  const currentProvider = MAP_TILE_PROVIDERS[providerId];

  return (
    <div className="relative w-full min-w-0 rounded-lg border border-slate-800 overflow-hidden bg-[#0B1120]">
      <div className={`relative w-full min-w-0 ${heightClass} min-h-[420px] overflow-hidden`}>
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

        {/* Top-right keyless basemap & reset-to-network controls (above all Leaflet panes) */}
        <div className="absolute top-3 right-3 z-[800] flex flex-wrap items-center gap-1.5">
          <label className="inline-flex items-center gap-1.5 rounded-md bg-[#0C1220]/95 border border-slate-700/90 px-2.5 py-1.5 text-[11px] text-slate-200 shadow-lg">
            <Layers className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <select
              aria-label="Map tile layer"
              value={providerId}
              onChange={(e) => {
                setTileNotice(null);
                setProviderId(e.target.value as MapTileProviderId);
              }}
              className="bg-transparent text-slate-100 focus:outline-none cursor-pointer"
            >
              {TILE_PROVIDER_FALLBACK_ORDER.map((id) => (
                <option key={id} value={id} className="bg-[#0C1220] text-slate-100">
                  {MAP_TILE_PROVIDERS[id].shortLabel}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={handleRecenter}
            title="Reset map bounds to monitored Bhopal network"
            className="inline-flex items-center gap-1 rounded-md bg-[#0C1220]/95 hover:bg-slate-800 border border-slate-700/90 px-2.5 py-1.5 text-[11px] text-slate-200 shadow-lg transition-colors"
          >
            <Compass className="w-3.5 h-3.5 text-blue-400" />
            <span>Reset View</span>
          </button>

          {(tileStatus === 'vector_only' || tileStatus === 'fallback') && (
            <button
              type="button"
              onClick={handleRetryTiles}
              className="inline-flex items-center gap-1 rounded-md bg-[#0C1220]/95 hover:bg-slate-800 border border-amber-700/70 px-2.5 py-1.5 text-[11px] text-amber-300 shadow-lg transition-colors"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Retry Tiles</span>
            </button>
          )}
        </div>

        {/* Bottom-left monitored scope & provenance badge */}
        <div className="pointer-events-none absolute bottom-3 left-3 z-[800] flex flex-col gap-1.5">
          {tileStatus === 'loading' && (
            <div className="rounded-md bg-[#0C1220]/90 border border-slate-700/80 px-2.5 py-1 text-[11px] text-slate-300">
              Loading {currentProvider.shortLabel} tiles (no API key required)...
            </div>
          )}

          {tileNotice && (
            <div className="pointer-events-auto max-w-md rounded-md bg-amber-950/90 border border-amber-700/70 px-2.5 py-1.5 text-[11px] text-amber-200 shadow-lg">
              {tileNotice}
            </div>
          )}

          {snapshot && (
            <div className="inline-flex w-fit items-center gap-1.5 rounded-md bg-amber-950/90 border border-amber-700/70 px-2.5 py-1 text-[11px] font-mono text-amber-200 shadow-md">
              <span className="font-semibold">SIMULATED DATA</span>
              <span className="text-amber-300/90">
                · Tick {snapshot.tick}
                {(snapshot.predictiveControl?.activeCameraIntersections.length ?? 0) > 0
                  ? ` · ${snapshot.predictiveControl?.activeCameraIntersections.length} REAL_CV_INFERENCE`
                  : ' · Live municipal feed unconfigured'}
              </span>
            </div>
          )}

          <div className="rounded-md bg-[#0C1220]/90 border border-slate-700/80 px-2.5 py-1 text-[11px] text-slate-200 shadow-md">
            Monitored: {network.intersections.length} intersections · {network.segments.length} road
            segments · {CORRIDOR_BY_ID.size} corridors · 5 zones
          </div>
        </div>
      </div>

      <div className="px-4 py-2.5 bg-[#0C1220] border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-300">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-1 bg-[#16A34A] inline-block" />
            <span>Free flow</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-1 bg-[#F59E0B] inline-block" />
            <span>Moderate / Partial</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-1 bg-[#EF4444] inline-block" />
            <span>Heavy</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-1 bg-[#7F1D1D] inline-block" />
            <span>Gridlock / Closed</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#16A34A] border border-white inline-block" />
            <span>NS Green</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#2563EB] border border-white inline-block" />
            <span>EW Green</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#7F1D1D] border border-white inline-block" />
            <span>All-Red</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 border-t-2 border-dashed border-[#06B6D4] inline-block" />
            <span>Coord Link</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full border-2 border-dashed border-[#F59E0B] bg-[#F59E0B]/25 inline-block" />
            <span>Propagation Hotspot</span>
          </span>
        </div>
        <span className="text-slate-400">
          {currentProvider.shortLabel} · Keyless OSM Geometry · Simulated Traffic Overlay
        </span>
      </div>
    </div>
  );
}
