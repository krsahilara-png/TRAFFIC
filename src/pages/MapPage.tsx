import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  Clock,
  Compass,
  ExternalLink,
  FilterX,
  Layers,
  MapPin,
  Navigation,
  RotateCcw,
  Route as RouteIcon,
  Search,
  SkipForward,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  BhopalMap,
  type MapDataLayerMode,
  type MapFocusRequest,
  type VehicleCategoryFilter,
} from '../map/BhopalMap.tsx';
import {
  CONGESTION_HEX_COLORS,
  CONGESTION_LABELS,
  buildBhopalPlaceCatalog,
  buildCitywidePlaceEntry,
  compareBhopalAreas,
  searchBhopalPlaces,
  summarizeNetworkCongestionCounts,
  summarizePlaceTraffic,
  summarizeRoadSegmentTraffic,
  type BhopalPlaceEntry,
  type TelemetrySourceKind,
} from '../map/bhopalPlaceIntelligence.ts';
import { CITY_REGISTRY } from '../cities/cityRegistry.ts';
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  CollapsibleDetails,
  INPUT_CLS,
  ProvenanceChip,
  type ProvenanceChipKind,
} from '../components/ui/ControlRoomPrimitives.tsx';
import { MpNagarContextCard } from '../components/briefing/PresentationRunBriefing.tsx';
import { CameraObservationCard } from '../components/intelligence/CameraObservationCard.tsx';
import {
  CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
  TRAFFIC_COLOR_SPECS,
  ZERO_OBSERVATIONS_LABEL,
  getMappedSegmentIdsForObservation,
  hasAcceptedObservations,
  resolveSharedJunctionState,
  resolveSharedSegmentState,
  type CanonicalCameraObservation,
} from '../intelligence/sharedTrafficObservation.ts';
import { useToast } from '../components/ui/ToastProvider.tsx';
import { computeRouteApi, updateSimulationControl } from '../services/api.ts';
import type {
  BhopalNetworkGraph,
  CongestionLevel,
  NavSectionId,
  RoutePrediction,
  SimulationSnapshot,
} from '../types/traffic.ts';

type InspectorTab = 'place' | 'road' | 'intersection' | 'compare';

const RECENT_PLACES_STORAGE_KEY = 'urbanflow_recent_bhopal_places_v1';

interface MapPageProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  onSnapshotUpdate: (snap: SimulationSnapshot) => void;
  routeOverlay: RoutePrediction | null;
  onSetRouteOverlay?: (route: RoutePrediction | null) => void;
  onClearRouteOverlay: () => void;
  onNavigate?: (section: NavSectionId) => void;
  wsConnected?: boolean;
  wsReconnectCount?: number;
  lastTelemetryAtIso?: string | null;
  telemetryAgeSec?: number;
  isTelemetryStale?: boolean;
  sharedObservation?: CanonicalCameraObservation | null;
  controlledDemoMode?: boolean;
  onToggleControlledDemoMode?: () => void;
  onResetDemoSession?: () => void;
}

const SEVERITY_FILTER_OPTIONS: Array<{
  value: 'all' | CongestionLevel;
  label: string;
  dotColor?: string;
}> = [
  { value: 'all', label: 'All Roads' },
  { value: 'free', label: 'Free', dotColor: CONGESTION_HEX_COLORS.free },
  { value: 'moderate', label: 'Moderate', dotColor: CONGESTION_HEX_COLORS.moderate },
  { value: 'heavy', label: 'Heavy', dotColor: CONGESTION_HEX_COLORS.heavy },
  { value: 'gridlock', label: 'Severe', dotColor: CONGESTION_HEX_COLORS.gridlock },
];

function sourceToProvenanceKind(src: TelemetrySourceKind): ProvenanceChipKind {
  if (src === 'CAMERA') return 'CAMERA';
  if (src === 'MANUAL') return 'MANUAL';
  return 'SIMULATED';
}

function sourceDisplayLabel(src: TelemetrySourceKind): string {
  switch (src) {
    case 'CAMERA':
      return 'Local Camera';
    case 'MIXED_CAMERA_SIM':
      return 'Local Camera + Simulated';
    case 'MANUAL':
      return 'Manual Setting';
    case 'MIXED_MANUAL_SIM':
      return 'Manual + Simulated';
    case 'SIMULATED':
      return 'Simulated';
    case 'UNAVAILABLE':
      return 'Not available';
  }
}

function formatIsoTime(iso: string | null): string {
  if (!iso) return 'Unavailable';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unavailable';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function readRecentPlaceIds(validIds: Set<string>): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_PLACES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((id): id is string => typeof id === 'string' && validIds.has(id))
      .slice(0, 5);
  } catch {
    return [];
  }
}

function writeRecentPlaceIds(ids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RECENT_PLACES_STORAGE_KEY, JSON.stringify(ids.slice(0, 5)));
  } catch {
    // ignore storage quota errors
  }
}

export function MapPage({
  network,
  snapshot,
  onSnapshotUpdate,
  routeOverlay,
  onSetRouteOverlay,
  onClearRouteOverlay,
  onNavigate,
  wsConnected = true,
  wsReconnectCount = 0,
  lastTelemetryAtIso = null,
  telemetryAgeSec = 0,
  isTelemetryStale = false,
  sharedObservation = null,
  controlledDemoMode = false,
  onToggleControlledDemoMode,
  onResetDemoSession,
}: MapPageProps) {
  const { pushToast } = useToast();

  // Strictly operational Bhopal definition from CITY_REGISTRY (never synthetic test fixtures)
  const bhopalCity = useMemo(
    () => CITY_REGISTRY.getCity('bhopal') ?? CITY_REGISTRY.getDefaultCity(),
    [],
  );
  const cityCorridors = bhopalCity.corridors;
  const corridorById = useMemo(
    () => new Map(cityCorridors.map((c) => [c.id, c])),
    [cityCorridors],
  );

  const placeCatalog = useMemo(
    () => buildBhopalPlaceCatalog(bhopalCity),
    [bhopalCity],
  );
  const placeById = useMemo(
    () => new Map(placeCatalog.map((p) => [p.id, p])),
    [placeCatalog],
  );
  const citywidePlace = useMemo(
    () => buildCitywidePlaceEntry(bhopalCity),
    [bhopalCity],
  );
  const localityOptions = useMemo(
    () => placeCatalog.filter((p) => p.kind === 'locality' || p.kind === 'zone'),
    [placeCatalog],
  );
  const quickLocalities = useMemo(
    () => placeCatalog.filter((p) => p.kind === 'locality').slice(0, 8),
    [placeCatalog],
  );

  const [selectedId, setSelectedId] = useState<string>(
    network.intersections.find((n) => n.id === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID)?.id ??
      network.intersections[6]?.id ??
      'mp-nagar',
  );
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null);
  const [selectedCorridorId, setSelectedCorridorId] = useState<string | null>(null);
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [recentPlaceIds, setRecentPlaceIds] = useState<string[]>(() =>
    readRecentPlaceIds(new Set(placeCatalog.map((p) => p.id))),
  );

  // Place Explorer search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchDropdownOpen, setSearchDropdownOpen] = useState(false);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);

  // Area comparison selectors
  const [compareAreaAId, setCompareAreaAId] = useState<string>(
    () => localityOptions[0]?.id ?? 'loc-mp-nagar',
  );
  const [compareAreaBId, setCompareAreaBId] = useState<string>(
    () => localityOptions[4]?.id ?? 'loc-kolar-road',
  );

  // Layer & filter state
  const [dataLayer, setDataLayer] = useState<MapDataLayerMode>('congestion');
  const [showTraffic, setShowTraffic] = useState(true);
  const [showSignals, setShowSignals] = useState(true);
  const [showVehicles, setShowVehicles] = useState(true);
  const [showCoordination, setShowCoordination] = useState(true);
  const [showCongestion, setShowCongestion] = useState(true);
  const [showHeatmap, setShowHeatmap] = useState(false);
  const [heatmapMode, setHeatmapMode] = useState<
    'current' | 'pred_15' | 'pred_30' | 'pred_60' | 'peak'
  >('current');
  const [showEmergencyCorridors, setShowEmergencyCorridors] = useState(true);
  const [roadSeverityFilter, setRoadSeverityFilter] = useState<'all' | CongestionLevel>('all');
  const [vehicleCategoryFilter, setVehicleCategoryFilter] =
    useState<VehicleCategoryFilter>('all');
  const [busy, setBusy] = useState(false);

  // Map focus/zoom requests (only triggered by explicit selection, never on WS ticks)
  const focusSeqRef = useRef(1);
  const [focusRequest, setFocusRequest] = useState<MapFocusRequest | null>(null);
  const [resetViewKey, setResetViewKey] = useState(0);

  // Toolbars & panel state (Place mode is default exploration view!)
  const [layersBarOpen, setLayersBarOpen] = useState(false);
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [routeOriginId, setRouteOriginId] = useState('lalghati');
  const [routeDestinationId, setRouteDestinationId] = useState('aiims-bhopal');
  const [routeAlgorithm, setRouteAlgorithm] = useState<'astar' | 'dijkstra'>('astar');
  const [routingBusy, setRoutingBusy] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('place');
  const [mobilePanelExpanded, setMobilePanelExpanded] = useState(true);

  useEffect(() => {
    const handleOutsideClick = (ev: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(ev.target as Node)) {
        setSearchDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const searchResults = useMemo(
    () => searchBhopalPlaces(searchQuery, placeCatalog, 12),
    [searchQuery, placeCatalog],
  );

  const recentPlaces = useMemo(
    () =>
      recentPlaceIds
        .map((id) => placeById.get(id))
        .filter((p): p is BhopalPlaceEntry => Boolean(p)),
    [recentPlaceIds, placeById],
  );

  const selectedPlace = useMemo(
    () => (selectedPlaceId ? placeById.get(selectedPlaceId) ?? null : null),
    [placeById, selectedPlaceId],
  );

  const activePlaceForSummary = selectedPlace ?? citywidePlace;
  const activePlaceSummary = useMemo(
    () =>
      summarizePlaceTraffic({
        place: activePlaceForSummary,
        city: bhopalCity,
        snapshot,
        lastTelemetryAtIso,
        telemetryAgeSec,
        isTelemetryStale,
      }),
    [
      activePlaceForSummary,
      bhopalCity,
      snapshot,
      lastTelemetryAtIso,
      telemetryAgeSec,
      isTelemetryStale,
    ],
  );

  const selectedNode =
    network.intersections.find((n) => n.id === selectedId) ?? network.intersections[0];
  const selectedSignal = snapshot?.signals[selectedNode.id];
  const selectedTrafficState = snapshot?.predictiveControl?.trafficStates[selectedNode.id];
  const outboundForecasts =
    snapshot?.predictiveControl?.downstreamForecasts.filter(
      (f) => f.fromIntersectionId === selectedNode.id,
    ) ?? [];

  const selectedSegment = selectedSegmentId
    ? bhopalCity.segments.find((s) => s.id === selectedSegmentId) ?? null
    : null;
  const selectedSegmentDetail = useMemo(() => {
    if (!selectedSegment) return null;
    return summarizeRoadSegmentTraffic({
      segment: selectedSegment,
      city: bhopalCity,
      snapshot,
      lastTelemetryAtIso,
      telemetryAgeSec,
      isTelemetryStale,
    });
  }, [selectedSegment, bhopalCity, snapshot, lastTelemetryAtIso, telemetryAgeSec, isTelemetryStale]);

  const observedMappedSegmentIds = useMemo(
    () => getMappedSegmentIdsForObservation(network, sharedObservation),
    [network, sharedObservation],
  );
  const observedMappedSegmentNames = useMemo(
    () =>
      Array.from(observedMappedSegmentIds)
        .map((id) => network.segments.find((s) => s.id === id)?.name ?? id),
    [network.segments, observedMappedSegmentIds],
  );
  const observedJunctionName = useMemo(
    () =>
      sharedObservation
        ? network.intersections.find((n) => n.id === sharedObservation.intersectionId)?.name ??
          sharedObservation.intersectionId
        : '',
    [network.intersections, sharedObservation],
  );
  const selectedSharedJunction = useMemo(
    () =>
      resolveSharedJunctionState({
        network,
        intersectionId: selectedNode.id,
        snapshot,
        sharedObservation,
        controlledDemoMode,
        isTelemetryStale,
      }),
    [controlledDemoMode, network, selectedNode.id, snapshot, sharedObservation, isTelemetryStale],
  );
  const selectedSharedSegment = useMemo(
    () =>
      selectedSegment
        ? resolveSharedSegmentState({
            network,
            segmentId: selectedSegment.id,
            snapshot,
            sharedObservation,
            controlledDemoMode,
            isTelemetryStale,
          })
        : null,
    [controlledDemoMode, network, selectedSegment, snapshot, sharedObservation, isTelemetryStale],
  );
  const placeIncludesObservedJunction = Boolean(
    sharedObservation &&
      hasAcceptedObservations(sharedObservation) &&
      (!selectedPlace ||
        selectedPlace.intersectionIds.includes(sharedObservation.intersectionId)),
  );

  const networkCounts = useMemo(
    () => summarizeNetworkCongestionCounts(bhopalCity, snapshot),
    [bhopalCity, snapshot],
  );

  const comparisonResult = useMemo(() => {
    const placeA = localityOptions.find((p) => p.id === compareAreaAId) ?? localityOptions[0];
    const placeB = localityOptions.find((p) => p.id === compareAreaBId) ?? localityOptions[1];
    if (!placeA || !placeB) return null;
    const sumA = summarizePlaceTraffic({
      place: placeA,
      city: bhopalCity,
      snapshot,
      lastTelemetryAtIso,
      telemetryAgeSec,
      isTelemetryStale,
    });
    const sumB = summarizePlaceTraffic({
      place: placeB,
      city: bhopalCity,
      snapshot,
      lastTelemetryAtIso,
      telemetryAgeSec,
      isTelemetryStale,
    });
    return compareBhopalAreas(sumA, sumB);
  }, [
    localityOptions,
    compareAreaAId,
    compareAreaBId,
    bhopalCity,
    snapshot,
    lastTelemetryAtIso,
    telemetryAgeSec,
    isTelemetryStale,
  ]);

  const triggerFocus = (req: Omit<MapFocusRequest, 'key'>) => {
    focusSeqRef.current += 1;
    setFocusRequest({ key: focusSeqRef.current, ...req });
  };

  const recordRecentPlace = (placeId: string) => {
    setRecentPlaceIds((prev) => {
      const next = [placeId, ...prev.filter((id) => id !== placeId)].slice(0, 5);
      writeRecentPlaceIds(next);
      return next;
    });
  };

  const handleSelectPlace = (place: BhopalPlaceEntry) => {
    setSearchDropdownOpen(false);
    setSearchQuery(place.name);
    setMobilePanelExpanded(true);
    recordRecentPlace(place.id);

    if (place.kind === 'segment' && place.primarySegmentId) {
      setSelectedPlaceId(null);
      setSelectedCorridorId(null);
      setSelectedSegmentId(place.primarySegmentId);
      if (place.primaryIntersectionId) setSelectedId(place.primaryIntersectionId);
      setInspectorTab('road');
      triggerFocus({ bounds: place.bounds });
      return;
    }

    if (place.kind === 'intersection' && place.primaryIntersectionId) {
      setSelectedPlaceId(null);
      setSelectedSegmentId(null);
      setSelectedCorridorId(null);
      setSelectedId(place.primaryIntersectionId);
      setInspectorTab('intersection');
      triggerFocus({ center: place.center, zoom: 15 });
      return;
    }

    setSelectedPlaceId(place.id);
    setSelectedSegmentId(null);
    setSelectedCorridorId(place.corridorId ?? null);
    if (place.primaryIntersectionId) {
      setSelectedId(place.primaryIntersectionId);
    }
    setInspectorTab('place');
    triggerFocus({ bounds: place.bounds });
  };

  const handleClearArea = () => {
    setSelectedPlaceId(null);
    setSelectedCorridorId(null);
    setSelectedSegmentId(null);
    setSearchQuery('');
    setInspectorTab('place');
  };

  const handleReturnToBhopalNetwork = () => {
    handleClearArea();
    setResetViewKey((k) => k + 1);
  };

  const handleResetFilters = () => {
    setRoadSeverityFilter('all');
    setVehicleCategoryFilter('all');
    setDataLayer('congestion');
    setShowTraffic(true);
    setShowSignals(true);
    setShowVehicles(true);
    setShowCoordination(true);
    setShowCongestion(true);
    setShowEmergencyCorridors(true);
    setSelectedCorridorId(null);
  };

  const handleInspectSegment = (segId: string) => {
    const seg = bhopalCity.segments.find((s) => s.id === segId);
    if (!seg) return;
    setSelectedSegmentId(seg.id);
    setSelectedId(seg.fromId);
    setMobilePanelExpanded(true);
    setInspectorTab('road');
    const lats = seg.waypoints.map((w) => w[0]);
    const lngs = seg.waypoints.map((w) => w[1]);
    triggerFocus({
      bounds: [
        [Math.min(...lats), Math.min(...lngs)],
        [Math.max(...lats), Math.max(...lngs)],
      ],
    });
  };

  const handleInspectIntersection = (intId: string) => {
    const node = bhopalCity.intersections.find((n) => n.id === intId);
    setSelectedId(intId);
    setSelectedSegmentId(null);
    setMobilePanelExpanded(true);
    setInspectorTab('intersection');
    if (node) {
      triggerFocus({ center: [node.lat, node.lng], zoom: 14.5 });
    }
  };

  const handleStep = async () => {
    setBusy(true);
    try {
      const snap = await updateSimulationControl({ action: 'step' });
      onSnapshotUpdate(snap);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Simulation step failed',
        detail: err instanceof Error ? err.message : 'Error stepping simulation',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    setBusy(true);
    try {
      const snap = await updateSimulationControl({ action: 'reset', seed: 202604 });
      onSnapshotUpdate(snap);
      pushToast({ tone: 'success', title: 'Simulation reset', detail: 'Starting traffic restored' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Reset failed',
        detail: err instanceof Error ? err.message : 'Failed to reset',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSpeedChange = async (speed: number) => {
    setBusy(true);
    try {
      const snap = await updateSimulationControl({ speedMultiplier: speed });
      onSnapshotUpdate(snap);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Speed change failed',
        detail: err instanceof Error ? err.message : 'Failed',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCorridorChange = (corridorId: string) => {
    const next = corridorId || null;
    setSelectedCorridorId(next);
    if (next) {
      const corrPlace = placeCatalog.find((p) => p.corridorId === next);
      if (corrPlace) {
        setSelectedPlaceId(corrPlace.id);
        setSelectedSegmentId(null);
        setInspectorTab('place');
        setMobilePanelExpanded(true);
        triggerFocus({ bounds: corrPlace.bounds });
        return;
      }
      const corr = corridorById.get(next);
      if (corr && corr.intersectionIds.length > 0 && !corr.intersectionIds.includes(selectedId)) {
        setSelectedId(corr.intersectionIds[0]);
      }
    } else if (selectedPlace?.kind === 'corridor') {
      setSelectedPlaceId(null);
    }
  };

  const handlePlanRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (routeOriginId === routeDestinationId) {
      pushToast({ tone: 'error', title: 'Select different origin and destination' });
      return;
    }
    setRoutingBusy(true);
    try {
      const res = await computeRouteApi({
        originId: routeOriginId,
        destinationId: routeDestinationId,
        algorithm: routeAlgorithm,
      });
      onSetRouteOverlay?.(res);
      if (!res.reachable) {
        pushToast({ tone: 'error', title: 'No reachable path', detail: 'Road closures block route' });
      } else {
        pushToast({
          tone: 'success',
          title: `Route found (${res.algorithm === 'astar' ? 'Fastest Estimate' : 'Shortest Time'})`,
          detail: `ETA ${Math.floor(res.predictedEtaSeconds / 60)}m ${res.predictedEtaSeconds % 60}s · ${(res.totalDistanceMeters / 1000).toFixed(2)} km`,
        });
      }
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Routing failed',
        detail: err instanceof Error ? err.message : 'Failed to compute route',
      });
    } finally {
      setRoutingBusy(false);
    }
  };

  const highlightedSegmentIds = selectedPlace ? selectedPlace.segmentIds : null;
  const highlightedIntersectionIds = selectedPlace ? selectedPlace.intersectionIds : null;
  const selectedAreaLabel = selectedPlace
    ? `${selectedPlace.name} · ${selectedPlace.segmentIds.length} monitored roads`
    : selectedSegment
      ? `Road: ${selectedSegment.name}`
      : null;

  const hasNonDefaultFilters =
    roadSeverityFilter !== 'all' ||
    vehicleCategoryFilter !== 'all' ||
    !showTraffic ||
    !showSignals ||
    !showVehicles ||
    !showCoordination ||
    !showCongestion ||
    !showEmergencyCorridors ||
    Boolean(selectedCorridorId);

  const ratedTotal =
    activePlaceSummary.roadCounts.free +
    activePlaceSummary.roadCounts.moderate +
    activePlaceSummary.roadCounts.heavy +
    activePlaceSummary.roadCounts.gridlock;

  return (
    <div className="flex flex-col gap-3 lg:h-[calc(100vh-6.25rem)] lg:min-h-[680px]">
      {/* Compact Command Header + Prominent Place Explorer */}
      <section className="shrink-0 rounded-xl bg-[var(--uf-card)] border border-[var(--uf-border)] p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <h2 className="text-[18px] font-semibold tracking-tight text-[var(--uf-text-primary)] leading-tight">
              Bhopal Traffic Map
            </h2>
            <span className="text-[12px] font-medium text-[var(--uf-text-secondary)]">
              {controlledDemoMode
                ? 'Controlled demo · MP Nagar only · Grey until camera data arrives'
                : 'Real road map · Simulated traffic'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onResetDemoSession && (
              <button
                type="button"
                onClick={onResetDemoSession}
                title="Clears only the isolated MP Nagar demo session (never database records or history)"
                className={BUTTON_SECONDARY}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Demo</span>
              </button>
            )}
            {onToggleControlledDemoMode && (
              <button
                type="button"
                onClick={onToggleControlledDemoMode}
                className={BUTTON_SECONDARY}
              >
                <span>{controlledDemoMode ? 'Simulation View' : 'Return to Controlled Demo'}</span>
              </button>
            )}
            {!controlledDemoMode && (
              <>
                <div className="inline-flex items-center rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg)] p-0.5 text-xs">
                  {[1, 2, 4].map((spd) => (
                    <button
                      key={spd}
                      type="button"
                      disabled={busy}
                      aria-pressed={(snapshot?.speedMultiplier ?? 1) === spd}
                      onClick={() => void handleSpeedChange(spd)}
                      className={`px-2.5 py-1 rounded-md font-mono transition-colors ${
                        (snapshot?.speedMultiplier ?? 1) === spd
                          ? 'bg-[var(--uf-primary)] text-[var(--uf-on-primary)] font-semibold'
                          : 'text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)]'
                      }`}
                    >
                      {spd}x
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleStep()}
                  className={BUTTON_SECONDARY}
                >
                  <SkipForward className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Step +1s</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleReset()}
                  className={BUTTON_SECONDARY}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Reset</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setPlannerOpen((p) => !p)}
              className={plannerOpen ? BUTTON_PRIMARY : BUTTON_SECONDARY}
            >
              <RouteIcon className="w-3.5 h-3.5" />
              <span>Find Route</span>
            </button>
            {onNavigate && !controlledDemoMode && (
              <button
                type="button"
                onClick={() => onNavigate('routes')}
                className={BUTTON_SECONDARY}
              >
                <span>Closures ({snapshot?.activeClosures.length ?? 0})</span>
              </button>
            )}
          </div>
        </div>

        {/* Primary Place Explorer Search Bar + Actions */}
        <div className="flex flex-col md:flex-row md:items-center gap-2">
          <div ref={searchBoxRef} className="relative flex-1 min-w-0">
            <label htmlFor="bhopal-place-search" className="sr-only">
              Search Bhopal locality, road or junction
            </label>
            <div className="relative flex items-center">
              <Search className="w-4 h-4 text-[var(--uf-accent-bright)] absolute left-3 pointer-events-none" />
              <input
                id="bhopal-place-search"
                type="text"
                value={searchQuery}
                onFocus={() => setSearchDropdownOpen(true)}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchDropdownOpen(true);
                }}
                placeholder="Search Bhopal locality, road or junction..."
                className="w-full rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] pl-9 pr-8 py-2 text-[13px] text-[var(--uf-text-primary)] placeholder:text-[var(--uf-text-muted)] focus:outline-none focus:border-[var(--uf-focus)]"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search query"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchDropdownOpen(true);
                  }}
                  className="absolute right-2.5 text-[var(--uf-text-muted)] hover:text-[var(--uf-text-primary)]"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {searchDropdownOpen && (
              <div className="absolute left-0 right-0 top-full mt-1 z-[960] max-h-80 overflow-y-auto rounded-md bg-[var(--uf-card)] border border-[var(--uf-border)] shadow-lg divide-y divide-[var(--uf-border)]/70">
                {!searchQuery.trim() && recentPlaces.length > 0 && (
                  <div className="p-2 bg-[var(--uf-card)]/80 space-y-1">
                    <div className="px-2 text-[10px] font-mono uppercase tracking-wider text-[var(--uf-text-muted)]">
                      Recent Selections
                    </div>
                    {recentPlaces.map((entry) => (
                      <button
                        key={`recent-${entry.id}`}
                        type="button"
                        onClick={() => handleSelectPlace(entry)}
                        className="w-full px-2.5 py-1.5 rounded text-left hover:bg-[var(--uf-raised)] transition-colors flex items-center justify-between gap-2"
                      >
                        <span className="inline-flex items-center gap-2 min-w-0 text-xs text-[var(--uf-text-primary)]">
                          <Clock className="w-3 h-3 text-[var(--uf-accent-bright)] shrink-0" />
                          <span className="truncate">{entry.name}</span>
                        </span>
                        <span className="font-mono text-[10px] uppercase text-[var(--uf-text-secondary)] shrink-0">
                          {entry.kind}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                {searchResults.length === 0 ? (
                  <div className="px-3.5 py-3 text-xs text-[var(--uf-warning-fg)]">
                    Location not available in current Bhopal network coverage.
                  </div>
                ) : (
                  searchResults.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => handleSelectPlace(entry)}
                      className="w-full px-3.5 py-2 text-left hover:bg-[var(--uf-raised)] transition-colors flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[var(--uf-text-primary)] truncate">
                          {entry.name}
                        </div>
                        <div className="text-[11px] text-[var(--uf-text-secondary)] truncate">{entry.subtitle}</div>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-[var(--uf-accent-bright)]">
                        {entry.kind} · {entry.segmentIds.length}R
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setLayersBarOpen((p) => !p)}
              className={layersBarOpen ? BUTTON_PRIMARY : BUTTON_SECONDARY}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Layers &amp; Filters</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMobilePanelExpanded(true);
                setInspectorTab('compare');
              }}
              className={inspectorTab === 'compare' ? BUTTON_PRIMARY : BUTTON_SECONDARY}
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              <span>Compare</span>
            </button>
            <button
              type="button"
              onClick={handleReturnToBhopalNetwork}
              className={BUTTON_SECONDARY}
            >
              <Compass className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
              <span>Back to Bhopal Network</span>
            </button>
          </div>
        </div>

        {/* Quick Bhopal Locality Buttons + Severity Filter Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--uf-border)]/70 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[var(--uf-text-muted)] mr-0.5">Localities:</span>
            {quickLocalities.map((loc) => {
              const active = selectedPlaceId === loc.id;
              return (
                <button
                  key={loc.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSelectPlace(loc)}
                  className={`px-2 py-1 rounded border transition-colors ${
                    active
                      ? 'border-[var(--uf-accent-bright)] bg-[var(--uf-raised)] text-[var(--uf-accent-bright)] font-medium'
                      : 'border-[var(--uf-border)] bg-[var(--uf-bg)] text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] hover:border-[var(--uf-border-strong)]'
                  }`}
                >
                  {loc.name.split('(')[0].split('&')[0].trim()}
                </button>
              );
            })}
          </div>

          {!controlledDemoMode && (
            <div className="flex flex-wrap items-center gap-1">
              {SEVERITY_FILTER_OPTIONS.map((opt) => {
                const active = roadSeverityFilter === opt.value;
                const count =
                  opt.value === 'all' ? networkCounts.total : networkCounts[opt.value];
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setRoadSeverityFilter(opt.value)}
                    className={`inline-flex items-center gap-1.5 px-2 py-1 rounded border transition-colors ${
                      active
                        ? 'border-[var(--uf-accent-bright)] bg-[var(--uf-raised)] text-[var(--uf-text-primary)] font-medium'
                        : 'border-[var(--uf-border)] bg-[var(--uf-bg)] text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)]'
                    }`}
                  >
                    {opt.dotColor && (
                      <span
                        className="w-2 h-2 rounded-full inline-block"
                        style={{ backgroundColor: opt.dotColor }}
                      />
                    )}
                    <span>{opt.label}</span>
                    <span className="font-mono text-[var(--uf-text-muted)]">({count})</span>
                  </button>
                );
              })}
              {hasNonDefaultFilters && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--uf-border)] bg-[var(--uf-bg)] text-[var(--uf-accent-bright)] hover:bg-[var(--uf-raised)]"
                >
                  <FilterX className="w-3 h-3" />
                  <span>Reset</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Collapsible Map Layers, Corridor & Vehicle Filters (kept cleanly outside the map canvas) */}
        {layersBarOpen && (
          <div className="pt-2.5 border-t border-[var(--uf-border)]/70 grid grid-cols-1 xl:grid-cols-12 gap-2.5 items-center text-xs">
            <div className="xl:col-span-6 flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--uf-text-secondary)] mr-1">
                <Layers className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
                <span>View:</span>
              </span>
              {(
                [
                  ['congestion', 'Congestion'],
                  ['volume', 'Volume'],
                  ['speed', 'Avg Speed'],
                  ['junction_status', 'Junctions'],
                ] as Array<[MapDataLayerMode, string]>
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={dataLayer === mode}
                  onClick={() => setDataLayer(mode)}
                  className={`px-2.5 py-1 rounded border text-[11px] font-medium transition-colors ${
                    dataLayer === mode
                      ? 'border-[var(--uf-primary)] bg-[var(--uf-primary)] text-white'
                      : 'border-[var(--uf-border)] bg-[var(--uf-bg)] text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)]'
                  }`}
                >
                  {label}
                </button>
              ))}
              <span className="mx-1 text-[var(--uf-border)]" aria-hidden="true">|</span>
              {(
                [
                  ['Traffic', showTraffic, setShowTraffic],
                  ['Intersections', showSignals, setShowSignals],
                  ['Queues', showCongestion, setShowCongestion],
                  ['Heatmap', showHeatmap, setShowHeatmap],
                  ['Corridors', showCoordination, setShowCoordination],
                  ['Emergency', showEmergencyCorridors, setShowEmergencyCorridors],
                  ['Vehicles', showVehicles, setShowVehicles],
                ] as Array<[string, boolean, (v: boolean) => void]>
              ).map(([label, val, setter]) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={val}
                  onClick={() => setter(!val)}
                  className={`px-2.5 py-1 rounded border text-[11px] transition-colors ${
                    val
                      ? 'border-[var(--uf-accent-bright)]/50 bg-[var(--uf-raised)] text-[var(--uf-accent-bright)]'
                      : 'border-[var(--uf-border)] bg-[var(--uf-bg)] text-[var(--uf-text-muted)]'
                  }`}
                >
                  {label}: {val ? 'ON' : 'OFF'}
                </button>
              ))}
              {showHeatmap && (
                <select
                  aria-label="Heatmap horizon"
                  value={heatmapMode}
                  onChange={(e) =>
                    setHeatmapMode(
                      e.target.value as 'current' | 'pred_15' | 'pred_30' | 'pred_60' | 'peak',
                    )
                  }
                  className="rounded border border-[var(--uf-warning-border)] bg-[var(--uf-card)] px-2 py-1 text-[11px] text-[var(--uf-warning-fg)] focus:outline-none focus:border-[var(--uf-focus)]"
                >
                  <option value="current">Heatmap: Current (Sim)</option>
                  <option value="pred_15">Heatmap: +15m Predicted</option>
                  <option value="pred_30">Heatmap: +30m Predicted</option>
                  <option value="pred_60">Heatmap: +60m Predicted</option>
                  <option value="peak">Heatmap: Peak Pattern (18:00 IST)</option>
                </select>
              )}
            </div>
            <div className="xl:col-span-3">
              <select
                aria-label="Corridor focus"
                value={selectedCorridorId ?? ''}
                onChange={(e) => handleCorridorChange(e.target.value)}
                className={INPUT_CLS}
              >
                <option value="">All 5 Arterial Corridors</option>
                {cityCorridors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="xl:col-span-3">
              <select
                aria-label="Vehicle class filter"
                value={vehicleCategoryFilter}
                onChange={(e) => setVehicleCategoryFilter(e.target.value as VehicleCategoryFilter)}
                className={INPUT_CLS}
              >
                <option value="all">All Vehicle Classes</option>
                <option value="private">Private (Cars &amp; Autos)</option>
                <option value="two_wheeler">Two-Wheelers</option>
                <option value="transit">Transit Buses</option>
                <option value="emergency">Emergency Units</option>
              </select>
            </div>
          </div>
        )}

        {/* Collapsible Closure-Aware Route Planner */}
        {plannerOpen && (
          <form
            onSubmit={handlePlanRoute}
            className="pt-2.5 border-t border-[var(--uf-border)]/70 grid grid-cols-1 md:grid-cols-5 gap-2.5 items-end text-xs"
          >
            <label className="space-y-1 block">
              <span className="text-[11px] text-[var(--uf-text-secondary)]">Origin</span>
              <select
                value={routeOriginId}
                onChange={(e) => setRouteOriginId(e.target.value)}
                className={INPUT_CLS}
              >
                {network.intersections.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 block">
              <span className="text-[11px] text-[var(--uf-text-secondary)]">Destination</span>
              <select
                value={routeDestinationId}
                onChange={(e) => setRouteDestinationId(e.target.value)}
                className={INPUT_CLS}
              >
                {network.intersections.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 block">
              <span className="text-[11px] text-[var(--uf-text-secondary)]">Route Preference</span>
              <select
                value={routeAlgorithm}
                onChange={(e) => setRouteAlgorithm(e.target.value as 'astar' | 'dijkstra')}
                className={INPUT_CLS}
              >
                <option value="astar">Fastest Route Estimate</option>
                <option value="dijkstra">Shortest Time Path</option>
              </select>
            </label>
            <button type="submit" disabled={routingBusy} className={BUTTON_PRIMARY}>
              <Navigation className="w-3.5 h-3.5" />
              <span>{routingBusy ? 'Finding...' : 'Show Route on Map'}</span>
            </button>
            {routeOverlay ? (
              <button type="button" onClick={onClearRouteOverlay} className={BUTTON_SECONDARY}>
                <X className="w-3.5 h-3.5" />
                <span>Clear Route ({routeOverlay.predictedEtaSeconds}s)</span>
              </button>
            ) : (
              <div className="text-[11px] text-[var(--uf-text-muted)] py-2">
                Avoids closed roads automatically.
              </div>
            )}
          </form>
        )}
      </section>

      {/* Stale Telemetry Warning Banner */}
      {isTelemetryStale && (
        <div
          role="alert"
          className="shrink-0 rounded-lg bg-[var(--uf-error-bg)] border border-[var(--uf-error-border)] px-3.5 py-2 text-xs text-[var(--uf-error-fg)] flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[var(--uf-error-fg)] shrink-0" />
            <span>
              Live updates are delayed ({telemetryAgeSec}s since last update). Showing the most recent traffic snapshot.
            </span>
          </div>
          <span className="text-[11px] font-semibold uppercase">
            {wsConnected ? 'Delayed' : wsReconnectCount > 0 ? 'Reconnecting...' : 'Offline'}
          </span>
        </div>
      )}

      {/* Balanced Side-by-Side Workspace: 65–70% Map + 30–35% Scrollable Intelligence Panel */}
      <div className="flex-1 min-h-[440px] md:h-[calc(100vh-14rem)] md:min-h-[480px] lg:h-auto lg:min-h-[440px] grid grid-cols-1 md:grid-cols-12 gap-3.5 items-stretch">
        {/* Main GIS Map Column */}
        <div className="md:col-span-7 lg:col-span-8 flex flex-col min-h-[420px] md:min-h-0">
          <BhopalMap
            network={network}
            snapshot={snapshot}
            selectedIntersectionId={selectedId}
            onSelectIntersection={(id) => {
              setSelectedId(id);
              setSelectedSegmentId(null);
              setInspectorTab('intersection');
              setMobilePanelExpanded(true);
            }}
            selectedSegmentId={selectedSegmentId}
            onSelectSegment={(segId) => {
              if (segId) {
                setSelectedSegmentId(segId);
                setInspectorTab('road');
                setMobilePanelExpanded(true);
              } else {
                setSelectedSegmentId(null);
              }
            }}
            selectedCorridorId={selectedCorridorId}
            highlightedSegmentIds={highlightedSegmentIds}
            highlightedIntersectionIds={highlightedIntersectionIds}
            roadSeverityFilter={roadSeverityFilter}
            focusRequest={focusRequest}
            resetViewKey={resetViewKey}
            routeOverlay={routeOverlay}
            dataLayer={dataLayer}
            showTraffic={showTraffic}
            showSignals={showSignals}
            showVehicles={showVehicles}
            showCoordination={showCoordination}
            showCongestion={showCongestion}
            showHeatmap={showHeatmap}
            heatmapMode={heatmapMode}
            showEmergencyCorridors={showEmergencyCorridors}
            vehicleCategoryFilter={vehicleCategoryFilter}
            wsConnected={wsConnected}
            wsReconnectCount={wsReconnectCount}
            isTelemetryStale={isTelemetryStale}
            telemetryAgeSec={telemetryAgeSec}
            selectedAreaLabel={selectedAreaLabel}
            onClearSelectedArea={handleClearArea}
            sharedObservation={sharedObservation}
            controlledDemoMode={controlledDemoMode}
            heightClass="h-[380px] sm:h-[440px] md:h-full"
            wrapperClassName="flex-1 h-full"
          />
        </div>

        {/* Right Intelligence Panel (Place | Road | Junction | Compare) */}
        <aside
          aria-label="Place-wise traffic intelligence panel"
          className="md:col-span-5 lg:col-span-4 flex flex-col min-h-0 rounded-xl bg-[var(--uf-card)] border border-[var(--uf-border)] overflow-hidden"
        >
          {/* Mobile Expandable Header (<768px) */}
          <div className="md:hidden flex items-center justify-between px-3.5 py-2.5 bg-[var(--uf-raised)] border-b border-[var(--uf-border)]">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--uf-text-primary)] min-w-0">
              <MapPin className="w-3.5 h-3.5 text-[var(--uf-accent-bright)] shrink-0" />
              <span className="truncate">
                {selectedPlace ? selectedPlace.name : 'Traffic Intelligence Panel'}
              </span>
            </div>
            <button
              type="button"
              aria-expanded={mobilePanelExpanded}
              onClick={() => setMobilePanelExpanded((p) => !p)}
              className="inline-flex items-center gap-1 text-[11px] text-[var(--uf-accent-bright)] shrink-0"
            >
              <span>{mobilePanelExpanded ? 'Collapse' : 'Expand'}</span>
              {mobilePanelExpanded ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          {/* Pinned 4-Mode Segmented Tab Bar */}
          <div
            role="tablist"
            aria-label="Map intelligence inspector modes"
            className={`${
              mobilePanelExpanded ? 'grid' : 'hidden md:grid'
            } shrink-0 grid-cols-4 gap-1 p-2 bg-[var(--uf-bg)] border-b border-[var(--uf-border)]`}
          >
            {(
              [
                ['place', 'Place'],
                ['road', 'Road'],
                ['intersection', 'Junction'],
                ['compare', 'Compare'],
              ] as Array<[InspectorTab, string]>
            ).map(([tabKey, tabLabel]) => (
              <button
                key={tabKey}
                type="button"
                role="tab"
                aria-selected={inspectorTab === tabKey}
                onClick={() => {
                  setInspectorTab(tabKey);
                  setMobilePanelExpanded(true);
                }}
                className={`py-1.5 px-2 rounded text-[12px] transition-colors whitespace-nowrap ${
                  inspectorTab === tabKey
                    ? 'bg-[var(--uf-primary)] text-[var(--uf-on-primary)] font-semibold'
                    : 'bg-[var(--uf-card)] text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)] font-medium'
                }`}
              >
                {tabLabel}
              </button>
            ))}
          </div>

          {/* Scrollable Intelligence Content */}
          <div
            className={`${
              mobilePanelExpanded ? 'block' : 'hidden md:block'
            } flex-1 min-h-0 overflow-y-auto p-4 space-y-4 text-xs`}
          >
            {/* ==================== MODE 1: PLACE (DEFAULT EXPLORATION VIEW) ==================== */}
            {inspectorTab === 'place' && (
              <div className="space-y-4">
                {/* Locality Header & Overall Status */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--uf-accent-bright)]">
                      {selectedPlace ? 'Monitored Area' : 'Citywide Monitored Coverage'}
                    </div>
                    <h3 className="text-[16px] font-semibold text-[var(--uf-text-primary)] mt-0.5 leading-snug">
                      {activePlaceSummary.place.name}
                    </h3>
                    <div className="text-[11px] text-[var(--uf-text-secondary)] mt-0.5">
                      {activePlaceSummary.place.subtitle}
                    </div>
                  </div>
                  {selectedPlace && (
                    <button
                      type="button"
                      onClick={handleReturnToBhopalNetwork}
                      className="shrink-0 px-2.5 py-1 rounded border border-[var(--uf-border)] bg-[var(--uf-raised)] hover:border-[var(--uf-accent-bright)] text-[11px] text-[var(--uf-text-primary)]"
                    >
                      All Bhopal
                    </button>
                  )}
                </div>

                {/* Overall Traffic Status Card */}
                {controlledDemoMode ? (() => {
                  const mpObservedHere = Boolean(
                    placeIncludesObservedJunction &&
                      sharedObservation &&
                      sharedObservation.intersectionId === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
                  );
                  const mpState = resolveSharedJunctionState({
                    network,
                    intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
                    snapshot,
                    sharedObservation,
                    controlledDemoMode: true,
                    isTelemetryStale,
                  });
                  return (
                    <div className="rounded-lg bg-[var(--uf-raised)] border border-[var(--uf-border)] p-3 flex items-center justify-between gap-3">
                      <div>
                        <div className="text-[11px] text-[var(--uf-text-secondary)]">Overall Traffic Status</div>
                        <div
                          className="text-[15px] font-semibold mt-0.5"
                          style={{
                            color: mpObservedHere
                              ? mpState.trafficColor.hex
                              : TRAFFIC_COLOR_SPECS.GREY.hex,
                          }}
                        >
                          {mpObservedHere
                            ? mpState.trafficColor.label
                            : 'Awaiting Camera Data'}
                        </div>
                      </div>
                      <div className="text-right font-mono">
                        <div className="text-[11px] text-[var(--uf-text-secondary)]">Coverage</div>
                        <div className="text-sm font-semibold text-[var(--uf-text-primary)] tabular-nums">
                          {mpObservedHere ? '1' : '0'}/{activePlaceSummary.monitoredIntersectionCount} cam
                        </div>
                      </div>
                    </div>
                  );
                })() : (
                  <div className="rounded-lg bg-[var(--uf-raised)] border border-[var(--uf-border)] p-3 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-[11px] text-[var(--uf-text-secondary)]">Overall Traffic Status</div>
                      <div
                        className="text-[16px] font-semibold mt-0.5"
                        style={{
                          color: activePlaceSummary.overallCongestion
                            ? CONGESTION_HEX_COLORS[activePlaceSummary.overallCongestion]
                            : 'var(--uf-text-muted)',
                        }}
                      >
                        {activePlaceSummary.overallCongestion
                          ? CONGESTION_LABELS[activePlaceSummary.overallCongestion]
                          : 'Unavailable'}
                      </div>
                    </div>
                    <div className="text-right font-mono">
                      <div className="text-[11px] text-[var(--uf-text-secondary)]">Coverage</div>
                      <div className="text-sm font-semibold text-[var(--uf-text-primary)] tabular-nums">
                        {activePlaceSummary.monitoredRoadCount}/{activePlaceSummary.totalNetworkRoads} roads
                      </div>
                    </div>
                  </div>
                )}

                {placeIncludesObservedJunction && sharedObservation && (
                  <CameraObservationCard
                    observation={sharedObservation}
                    junctionName={observedJunctionName}
                    mappedSegmentNames={observedMappedSegmentNames}
                    onResetDemo={onResetDemoSession}
                  />
                )}

                {/* Summary Metric Grid */}
                {controlledDemoMode ? (() => {
                  const mpObsHere =
                    placeIncludesObservedJunction &&
                    sharedObservation &&
                    sharedObservation.intersectionId === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID
                      ? sharedObservation
                      : null;
                  return (
                    <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-2 gap-2.5">
                      <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2.5">
                        <div className="text-[11px] text-[var(--uf-text-secondary)]">Accepted Crossings</div>
                        <div className="text-base font-mono font-semibold text-[var(--uf-text-primary)] mt-0.5 tabular-nums">
                          {mpObsHere ? mpObsHere.totalCrossings : 0}
                        </div>
                      </div>
                      <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2.5">
                        <div className="text-[11px] text-[var(--uf-text-secondary)]">In Frame (Tracked)</div>
                        <div className="text-base font-mono font-semibold text-[var(--uf-text-primary)] mt-0.5 tabular-nums">
                          {mpObsHere ? mpObsHere.activeTrackedVehicleCount : 0}
                        </div>
                      </div>
                      <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2.5">
                        <div className="text-[11px] text-[var(--uf-text-secondary)]">Est. Queue</div>
                        <div className="text-base font-mono font-semibold text-[var(--uf-text-primary)] mt-0.5 tabular-nums">
                          {mpObsHere ? `${mpObsHere.estimatedQueueCount} veh` : '0 veh'}
                        </div>
                      </div>
                      <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2.5">
                        <div className="text-[11px] text-[var(--uf-text-secondary)]">Active Camera Feeds</div>
                        <div className="text-base font-mono font-semibold text-[var(--uf-text-primary)] mt-0.5 tabular-nums">
                          {mpObsHere ? '1' : '0'} / {activePlaceSummary.monitoredIntersectionCount}
                        </div>
                      </div>
                    </div>
                  );
                })() : (
                  <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-2 gap-2.5">
                    <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2.5">
                      <div className="text-[11px] text-[var(--uf-text-secondary)]">Monitored Roads</div>
                      <div className="text-base font-mono font-semibold text-[var(--uf-text-primary)] mt-0.5 tabular-nums">
                        {activePlaceSummary.monitoredRoadCount}
                      </div>
                    </div>
                    <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2.5">
                      <div className="text-[11px] text-[var(--uf-text-secondary)]">Vehicles</div>
                      <div className="text-base font-mono font-semibold text-[var(--uf-text-primary)] mt-0.5 tabular-nums">
                        {activePlaceSummary.totalVehicles !== null
                          ? activePlaceSummary.totalVehicles
                          : 'Unavailable'}
                      </div>
                    </div>
                    <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2.5">
                      <div className="text-[11px] text-[var(--uf-text-secondary)]">Average Queue</div>
                      <div className="text-base font-mono font-semibold text-[var(--uf-text-primary)] mt-0.5 tabular-nums">
                        {activePlaceSummary.averageQueueVehicles !== null
                          ? `${activePlaceSummary.averageQueueVehicles} veh`
                          : 'Unavailable'}
                      </div>
                    </div>
                    <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2.5">
                      <div className="text-[11px] text-[var(--uf-text-secondary)]">Affected Junctions</div>
                      <div className="text-base font-mono font-semibold text-[var(--uf-text-primary)] mt-0.5 tabular-nums">
                        {activePlaceSummary.affectedIntersectionsCount !== null
                          ? `${activePlaceSummary.affectedIntersectionsCount} / ${activePlaceSummary.monitoredIntersectionCount}`
                          : 'Unavailable'}
                      </div>
                    </div>
                  </div>
                )}

                {controlledDemoMode ? (
                  <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3 text-[11px] text-[var(--uf-text-secondary)] space-y-2">
                    <div className="font-semibold text-[var(--uf-text-primary)]">
                      Controlled Demo Road Coverage ({activePlaceSummary.roadItems.length} roads)
                    </div>
                    <div className="space-y-1.5">
                      {activePlaceSummary.roadItems.map((item) => {
                        const segState = resolveSharedSegmentState({
                          network,
                          segmentId: item.segment.id,
                          snapshot,
                          sharedObservation,
                          controlledDemoMode: true,
                          isTelemetryStale,
                        });
                        return (
                          <button
                            key={item.segment.id}
                            type="button"
                            onClick={() => handleInspectSegment(item.segment.id)}
                            className="w-full text-left rounded bg-[var(--uf-card)] border border-[var(--uf-border)] hover:border-[var(--uf-primary)] px-2.5 py-1.5 flex items-center justify-between gap-2"
                          >
                            <span className="inline-flex items-center gap-2 min-w-0">
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: segState.trafficColor.hex }}
                              />
                              <span className="truncate text-[var(--uf-text-primary)] font-medium">
                                {item.segment.name}
                              </span>
                            </span>
                            <span
                              className="font-mono text-[10.5px] shrink-0 font-semibold"
                              style={{ color: segState.trafficColor.hex }}
                            >
                              {segState.usesCameraObservation ? segState.trafficColor.shortLabel : 'Awaiting'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <>
                    {/* 1. Congestion Distribution */}
                    <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3 space-y-2.5">
                      <div className="flex items-center justify-between text-[11px] text-[var(--uf-text-secondary)]">
                        <span className="font-medium text-[var(--uf-text-primary)]">1. Congestion Distribution</span>
                        <span className="font-mono">{ratedTotal} rated</span>
                      </div>
                      <div className="h-2.5 w-full rounded-full overflow-hidden bg-[var(--uf-raised)] flex">
                        {ratedTotal > 0 ? (
                          <>
                            {activePlaceSummary.roadCounts.free > 0 && (
                              <div
                                style={{
                                  width: `${(activePlaceSummary.roadCounts.free / ratedTotal) * 100}%`,
                                  backgroundColor: CONGESTION_HEX_COLORS.free,
                                }}
                              />
                            )}
                            {activePlaceSummary.roadCounts.moderate > 0 && (
                              <div
                                style={{
                                  width: `${(activePlaceSummary.roadCounts.moderate / ratedTotal) * 100}%`,
                                  backgroundColor: CONGESTION_HEX_COLORS.moderate,
                                }}
                              />
                            )}
                            {activePlaceSummary.roadCounts.heavy > 0 && (
                              <div
                                style={{
                                  width: `${(activePlaceSummary.roadCounts.heavy / ratedTotal) * 100}%`,
                                  backgroundColor: CONGESTION_HEX_COLORS.heavy,
                                }}
                              />
                            )}
                            {activePlaceSummary.roadCounts.gridlock > 0 && (
                              <div
                                style={{
                                  width: `${(activePlaceSummary.roadCounts.gridlock / ratedTotal) * 100}%`,
                                  backgroundColor: CONGESTION_HEX_COLORS.gridlock,
                                }}
                              />
                            )}
                          </>
                        ) : null}
                      </div>
                      <div className="grid grid-cols-4 gap-1.5 text-center font-mono text-[11px]">
                        <div className="rounded bg-[var(--uf-card)] py-1.5">
                          <div className="text-[var(--uf-good-fg)] font-semibold">
                            {snapshot ? activePlaceSummary.roadCounts.free : '—'}
                          </div>
                          <div className="text-[10px] text-[var(--uf-text-secondary)]">Free</div>
                        </div>
                        <div className="rounded bg-[var(--uf-card)] py-1.5 border border-[var(--uf-border)]/60">
                          <div className="text-[#B45309] font-semibold">
                            {snapshot ? activePlaceSummary.roadCounts.moderate : '—'}
                          </div>
                          <div className="text-[10px] text-[var(--uf-text-secondary)]">Moderate</div>
                        </div>
                        <div className="rounded bg-[var(--uf-card)] py-1.5 border border-[var(--uf-border)]/60">
                          <div className="text-[#C2410C] font-semibold">
                            {snapshot ? activePlaceSummary.roadCounts.heavy : '—'}
                          </div>
                          <div className="text-[10px] text-[var(--uf-text-secondary)]">Heavy</div>
                        </div>
                        <div className="rounded bg-[var(--uf-card)] py-1.5 border border-[var(--uf-border)]/60">
                          <div className="text-[#BA1A1A] font-semibold">
                            {snapshot ? activePlaceSummary.roadCounts.gridlock : '—'}
                          </div>
                          <div className="text-[10px] text-[var(--uf-text-secondary)]">Severe</div>
                        </div>
                      </div>
                    </div>

                    {/* 2. Most Congested Monitored Roads */}
                    <div className="space-y-2">
                      <div className="text-xs font-medium text-[var(--uf-text-primary)]">
                        2. Most Congested Monitored Roads
                      </div>
                      <div className="space-y-1.5">
                        {activePlaceSummary.mostCongestedRoads.map((item) => (
                          <button
                            key={`top-${item.segment.id}`}
                            type="button"
                            onClick={() => handleInspectSegment(item.segment.id)}
                            className="w-full text-left rounded-lg bg-[var(--uf-raised)]/70 border border-[var(--uf-border)] hover:border-[var(--uf-accent-bright)] px-3 py-2 flex items-center justify-between gap-2 transition-colors"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-[var(--uf-text-primary)] truncate">
                                {item.segment.name}
                              </div>
                              <div className="text-[11px] text-[var(--uf-text-secondary)] truncate">
                                {item.fromIntersection?.name ?? item.segment.fromId} →{' '}
                                {item.toIntersection?.name ?? item.segment.toId}
                              </div>
                            </div>
                            <div className="shrink-0 text-right font-mono text-[11px]">
                              <div
                                className="font-semibold"
                                style={{
                                  color: item.congestionLevel
                                    ? CONGESTION_HEX_COLORS[item.congestionLevel]
                                    : '#94A3B8',
                                }}
                              >
                                {item.congestionLevel
                                  ? CONGESTION_LABELS[item.congestionLevel]
                                  : 'Unavailable'}
                              </div>
                              <div className="text-[var(--uf-text-secondary)]">
                                {item.occupancyPct !== null ? `${item.occupancyPct}% full` : '—'}
                              </div>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* 3. Road-Wise Traffic List */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-[var(--uf-text-primary)]">
                          3. Road-Wise Traffic List ({activePlaceSummary.roadItems.length})
                        </span>
                        <span className="text-[11px] text-[var(--uf-text-muted)]">Click road for details</span>
                      </div>
                      <div className="space-y-1.5">
                        {activePlaceSummary.roadItems.map((item) => (
                          <button
                            key={item.segment.id}
                            type="button"
                            onClick={() => handleInspectSegment(item.segment.id)}
                            className="w-full text-left rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] hover:border-[var(--uf-accent-bright)] px-3 py-2 flex items-center justify-between gap-2 transition-colors"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className="w-2.5 h-2.5 rounded-full shrink-0"
                                style={{
                                  backgroundColor: item.congestionLevel
                                    ? CONGESTION_HEX_COLORS[item.congestionLevel]
                                    : '#64748B',
                                }}
                              />
                              <div className="min-w-0">
                                <div className="text-xs font-medium text-[var(--uf-text-primary)] truncate">
                                  {item.segment.name}
                                </div>
                                <div className="text-[11px] text-[var(--uf-text-secondary)] truncate">
                                  {item.vehicleCount !== null ? `${item.vehicleCount} veh` : 'Unavailable'} ·{' '}
                                  {item.calibratedAvgSpeedKmh !== null
                                    ? `${item.calibratedAvgSpeedKmh} km/h`
                                    : 'Speed uncalibrated'}
                                </div>
                              </div>
                            </div>
                            <span
                              className="shrink-0 font-mono text-[11px] font-semibold"
                              style={{
                                color: item.congestionLevel
                                  ? CONGESTION_HEX_COLORS[item.congestionLevel]
                                  : '#94A3B8',
                              }}
                            >
                              {item.congestionLevel
                                ? CONGESTION_LABELS[item.congestionLevel]
                                : 'Unavailable'}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* 4. Nearby Monitored Intersections */}
                    <div className="space-y-2">
                      <div className="text-xs font-medium text-[var(--uf-text-primary)]">
                        4. Nearby Monitored Intersections ({activePlaceSummary.nearbyIntersections.length})
                      </div>
                      <div className="grid grid-cols-1 gap-1.5">
                        {activePlaceSummary.nearbyIntersections.map((node) => {
                          const sig = snapshot?.signals[node.id];
                          const q = sig ? sig.queueByAxis.NS + sig.queueByAxis.EW : null;
                          return (
                            <button
                              key={`near-${node.id}`}
                              type="button"
                              onClick={() => handleInspectIntersection(node.id)}
                              className="w-full text-left rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] hover:border-[var(--uf-accent-bright)] px-3 py-2 flex items-center justify-between gap-2 transition-colors"
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-medium text-[var(--uf-text-primary)] truncate">
                                  {node.name}
                                </div>
                                <div className="text-[11px] text-[var(--uf-text-secondary)] truncate">{node.area}</div>
                              </div>
                              <div className="shrink-0 text-right font-mono text-[11px]">
                                <div className="text-[var(--uf-good-fg)]">
                                  {sig ? `${sig.activeAxis} ${sig.phase}` : 'Unavailable'}
                                </div>
                                <div className="text-[var(--uf-text-secondary)]">
                                  {q !== null ? `Q:${q} veh` : '—'}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* 5. Data Source & Freshness */}
                    <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3 flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-medium text-[var(--uf-text-primary)]">5. Data Source</span>
                      <ProvenanceChip
                        kind={sourceToProvenanceKind(activePlaceSummary.primarySource)}
                        labelOverride={sourceDisplayLabel(activePlaceSummary.primarySource)}
                      />
                    </div>
                  </>
                )}

                <CollapsibleDetails
                  title="Advanced Details"
                  subtitle="Area metadata, freshness & speed calibration"
                  defaultOpen={false}
                >
                  <div className="space-y-2 text-[11px]">
                    {selectedPlace && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--uf-text-secondary)]">Area Type / ID</span>
                        <span className="font-mono text-[var(--uf-text-primary)]">
                          {selectedPlace.kind} · {selectedPlace.id}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--uf-text-secondary)]">Last Update / Freshness</span>
                      <span className="font-mono text-[var(--uf-text-primary)]">
                        {formatIsoTime(activePlaceSummary.lastTelemetryAtIso)} ·{' '}
                        {activePlaceSummary.isStale
                          ? `Stale (${activePlaceSummary.telemetryAgeSec ?? 0}s)`
                          : activePlaceSummary.telemetryAgeSec !== null
                            ? `${activePlaceSummary.telemetryAgeSec}s ago`
                            : 'Unavailable'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--uf-text-secondary)]">Speed Calibration</span>
                      <span className="font-mono text-[var(--uf-text-secondary)] text-right">
                        {activePlaceSummary.calibratedAvgSpeedKmh !== null
                          ? `${activePlaceSummary.calibratedAvgSpeedKmh} km/h (Calibrated CV)`
                          : 'Uncalibrated (No roadside CV homography)'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--uf-text-secondary)]">Vehicle Count Basis</span>
                      <span className="font-mono text-[var(--uf-text-secondary)]">
                        Deduplicated across overlapping roads
                      </span>
                    </div>
                  </div>
                </CollapsibleDetails>

                {/* 6. Monitored Network Coverage Disclaimer */}
                <div className="rounded-lg bg-[var(--uf-raised)]/60 border border-[#F59E0B]/40 p-3 text-[11px] text-[var(--uf-warning-fg)] leading-relaxed">
                  {activePlaceSummary.disclaimer}
                </div>
              </div>
            )}

            {/* ==================== MODE 2: ROAD DETAIL ==================== */}
            {inspectorTab === 'road' && (
              selectedSegmentDetail ? (
                <div className="space-y-4">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--uf-accent-bright)]">
                        Monitored Road
                      </span>
                      {selectedSegmentDetail.isStale && (
                        <span className="font-mono text-[10px] font-semibold text-[var(--uf-error-fg)]">
                          Delayed
                        </span>
                      )}
                    </div>
                    <h3 className="text-[16px] font-semibold text-[var(--uf-text-primary)] mt-0.5">
                      {selectedSegmentDetail.segment.name}
                    </h3>
                    <div className="text-[11px] text-[var(--uf-text-secondary)] mt-0.5">
                      {(selectedSegmentDetail.segment.lengthMeters / 1000).toFixed(2)} km ·{' '}
                      {selectedSegmentDetail.segment.lanes} lanes
                    </div>
                  </div>

                  {/* Start & End Intersections */}
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => handleInspectIntersection(selectedSegmentDetail.segment.fromId)}
                      className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] hover:border-[var(--uf-accent-bright)] p-2.5 text-left transition-colors"
                    >
                      <div className="text-[10px] text-[var(--uf-text-muted)] uppercase">Start Intersection</div>
                      <div className="text-xs font-medium text-[var(--uf-text-primary)] truncate mt-0.5">
                        {selectedSegmentDetail.fromIntersection?.name ??
                          selectedSegmentDetail.segment.fromId}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleInspectIntersection(selectedSegmentDetail.segment.toId)}
                      className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] hover:border-[var(--uf-accent-bright)] p-2.5 text-left transition-colors"
                    >
                      <div className="text-[10px] text-[var(--uf-text-muted)] uppercase">End Intersection</div>
                      <div className="text-xs font-medium text-[var(--uf-text-primary)] truncate mt-0.5">
                        {selectedSegmentDetail.toIntersection?.name ??
                          selectedSegmentDetail.segment.toId}
                      </div>
                    </button>
                  </div>

                  {selectedSharedSegment?.usesCameraObservation &&
                    selectedSharedSegment.cameraObservation && (
                      <CameraObservationCard
                        observation={selectedSharedSegment.cameraObservation}
                        junctionName={observedJunctionName}
                        mappedSegmentNames={[selectedSegmentDetail.segment.name]}
                        onResetDemo={onResetDemoSession}
                      />
                    )}

                  {/* Congestion, Vehicles, Queue & Speed */}
                  {controlledDemoMode && !selectedSharedSegment?.usesCameraObservation ? (
                    <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 text-center space-y-1">
                      <div className="text-xs font-semibold text-[#64748B]">
                        {ZERO_OBSERVATIONS_LABEL}
                      </div>
                      <div className="text-[11px] text-[var(--uf-text-secondary)]">
                        No simulated vehicle counts or speed values are shown in Controlled Demo Mode.
                      </div>
                    </div>
                  ) : controlledDemoMode && selectedSharedSegment?.cameraObservation ? (
                    <div className="grid grid-cols-2 gap-2.5 font-mono">
                      <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                        <div className="font-sans text-[11px] text-[var(--uf-text-secondary)]">Classification</div>
                        <div
                          className="mt-1 text-sm font-semibold"
                          style={{ color: selectedSharedSegment.trafficColor.hex }}
                        >
                          {selectedSharedSegment.trafficColor.label}
                        </div>
                      </div>
                      <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                        <div className="font-sans text-[11px] text-[var(--uf-text-secondary)]">Crossings</div>
                        <div className="mt-1 text-sm font-semibold text-[var(--uf-text-primary)] tabular-nums">
                          {selectedSharedSegment.cameraObservation.totalCrossings}
                        </div>
                      </div>
                      <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                        <div className="font-sans text-[11px] text-[var(--uf-text-secondary)]">In Frame</div>
                        <div className="mt-1 text-sm font-semibold text-[var(--uf-text-primary)] tabular-nums">
                          {selectedSharedSegment.cameraObservation.activeTrackedVehicleCount} veh
                        </div>
                      </div>
                      <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                        <div className="font-sans text-[11px] text-[var(--uf-text-secondary)]">Speed</div>
                        <div className="mt-1 text-xs font-semibold text-[var(--uf-text-primary)] leading-snug">
                          {selectedSharedSegment.cameraObservation.calibratedAvgSpeedKmh !== null
                            ? `${selectedSharedSegment.cameraObservation.calibratedAvgSpeedKmh} km/h`
                            : 'Uncalibrated'}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2.5 font-mono">
                      <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                        <div className="font-sans text-[11px] text-[var(--uf-text-secondary)]">Congestion</div>
                        <div
                          className="mt-1 text-sm font-semibold"
                          style={{
                            color: selectedSegmentDetail.congestionLevel
                              ? CONGESTION_HEX_COLORS[selectedSegmentDetail.congestionLevel]
                              : '#94A3B8',
                          }}
                        >
                          {selectedSegmentDetail.congestionLevel
                            ? CONGESTION_LABELS[selectedSegmentDetail.congestionLevel]
                            : 'Unavailable'}
                        </div>
                      </div>
                      <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                        <div className="font-sans text-[11px] text-[var(--uf-text-secondary)]">Vehicle Count</div>
                        <div className="mt-1 text-sm font-semibold text-[var(--uf-text-primary)] tabular-nums">
                          {selectedSegmentDetail.vehicleCount !== null
                            ? `${selectedSegmentDetail.vehicleCount} veh`
                            : 'Unavailable'}
                        </div>
                      </div>
                      <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                        <div className="font-sans text-[11px] text-[var(--uf-text-secondary)]">Queue Estimate</div>
                        <div className="mt-1 text-sm font-semibold text-[var(--uf-text-primary)] tabular-nums">
                          {selectedSegmentDetail.endpointQueueEstimate !== null
                            ? `${selectedSegmentDetail.endpointQueueEstimate} veh`
                            : 'Unavailable'}
                        </div>
                      </div>
                      <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                        <div className="font-sans text-[11px] text-[var(--uf-text-secondary)]">Speed</div>
                        <div className="mt-1 text-xs font-semibold text-[var(--uf-text-primary)] leading-snug">
                          {selectedSegmentDetail.calibratedAvgSpeedKmh !== null
                            ? `${selectedSegmentDetail.calibratedAvgSpeedKmh} km/h (Calibrated)`
                            : 'Uncalibrated'}
                        </div>
                        {selectedSegmentDetail.calibratedAvgSpeedKmh === null &&
                          selectedSegmentDetail.simulatedAvgSpeedKmh !== null && (
                            <div className="mt-0.5 font-sans text-[10px] text-[var(--uf-text-muted)]">
                              Sim model est: {selectedSegmentDetail.simulatedAvgSpeedKmh} km/h
                            </div>
                          )}
                      </div>
                    </div>
                  )}

                  {selectedSegmentDetail.closed && (
                    <div className="rounded-lg bg-[var(--uf-error-bg)] border border-[var(--uf-error-border)] px-3 py-2 text-xs text-[var(--uf-error-fg)]">
                      Closure active ({selectedSegmentDetail.closureSeverity ?? 'full'}):{' '}
                      {selectedSegmentDetail.closureReason || 'Operator road closure'}
                    </div>
                  )}

                  {/* Connected Corridors */}
                  <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3 space-y-2">
                    <div className="text-[11px] font-medium text-[var(--uf-text-primary)]">
                      Connected Arterial Corridors
                    </div>
                    {selectedSegmentDetail.connectedCorridors.length > 0 ? (
                      <div className="flex flex-col gap-1.5">
                        {selectedSegmentDetail.connectedCorridors.map((corr) => (
                          <button
                            key={corr.id}
                            type="button"
                            onClick={() => handleCorridorChange(corr.id)}
                            className="w-full text-left px-2.5 py-1.5 rounded bg-[var(--uf-card)] border border-[var(--uf-border)] hover:border-[var(--uf-accent-bright)] text-[11px] text-[var(--uf-accent-bright)] transition-colors"
                          >
                            {corr.name}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="text-[11px] text-[var(--uf-text-secondary)]">
                        Connector link (not assigned to a primary trunk corridor)
                      </div>
                    )}
                  </div>

                  {/* Simple Source Summary */}
                  <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3 flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-[var(--uf-text-secondary)]">Data Source</span>
                    <ProvenanceChip
                      kind={sourceToProvenanceKind(selectedSegmentDetail.dataSource)}
                      labelOverride={sourceDisplayLabel(selectedSegmentDetail.dataSource)}
                    />
                  </div>

                  <CollapsibleDetails
                    title="Advanced Details"
                    subtitle="Segment ID & diagnostic details"
                    defaultOpen={false}
                  >
                    <div className="space-y-2 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--uf-text-secondary)]">Segment ID</span>
                        <span className="font-mono text-[var(--uf-text-primary)]">
                          {selectedSegmentDetail.segment.id}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--uf-text-secondary)]">Road Class</span>
                        <span className="font-mono text-[var(--uf-text-primary)]">
                          {selectedSegmentDetail.segment.roadClass}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--uf-text-secondary)]">Last Update</span>
                        <span className="font-mono text-[var(--uf-text-primary)]">
                          {formatIsoTime(selectedSegmentDetail.lastTelemetryAtIso)} ·{' '}
                          {selectedSegmentDetail.isStale
                            ? 'Stale'
                            : selectedSegmentDetail.telemetryAgeSec !== null
                              ? `${selectedSegmentDetail.telemetryAgeSec}s ago`
                              : 'Unavailable'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--uf-text-secondary)]">CV Confidence</span>
                        <span className="font-mono text-[var(--uf-text-secondary)]">
                          {selectedSegmentDetail.confidencePct !== null
                            ? `${selectedSegmentDetail.confidencePct}%`
                            : 'Unavailable (Simulated)'}
                        </span>
                      </div>
                    </div>
                  </CollapsibleDetails>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleInspectSegment(selectedSegmentDetail.segment.id)}
                      className={BUTTON_PRIMARY + ' flex-1'}
                    >
                      <span>Zoom to Road</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setInspectorTab('place')}
                      className={BUTTON_SECONDARY}
                    >
                      <span>Area Overview</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-4 space-y-3">
                  <div className="text-sm font-medium text-[var(--uf-text-primary)]">Select a Road Segment</div>
                  <p className="text-[11px] text-[var(--uf-text-secondary)] leading-relaxed">
                    Click any monitored road segment on the map or choose one from the current area
                    list below to inspect segment speed, congestion, queues, and connected corridors.
                  </p>
                  <div className="space-y-1.5">
                    {activePlaceSummary.roadItems.slice(0, 6).map((item) => (
                      <button
                        key={`pick-seg-${item.segment.id}`}
                        type="button"
                        onClick={() => handleInspectSegment(item.segment.id)}
                        className="w-full text-left rounded bg-[var(--uf-card)] border border-[var(--uf-border)] hover:border-[var(--uf-accent-bright)] px-3 py-2 text-xs text-[var(--uf-text-primary)] flex items-center justify-between gap-2"
                      >
                        <span className="truncate">{item.segment.name}</span>
                        <span
                          className="font-mono text-[11px] shrink-0"
                          style={{
                            color: item.congestionLevel
                              ? CONGESTION_HEX_COLORS[item.congestionLevel]
                              : '#94A3B8',
                          }}
                        >
                          {item.congestionLevel
                            ? CONGESTION_LABELS[item.congestionLevel]
                            : 'Unavailable'}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )
            )}

            {/* ==================== MODE 3: JUNCTION INSPECTOR ==================== */}
            {inspectorTab === 'intersection' && (
              <div className="space-y-4">
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--uf-accent-bright)]">
                    Junction Status
                  </div>
                  <h3 className="text-[16px] font-semibold text-[var(--uf-text-primary)] mt-0.5">
                    {selectedNode.name}
                  </h3>
                  <div className="text-[11px] text-[var(--uf-text-secondary)] mt-0.5">
                    {selectedNode.area} · {selectedNode.corridor}
                  </div>
                </div>

                {controlledDemoMode && !selectedSharedJunction.usesCameraObservation ? (
                  <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 text-center space-y-1">
                    <div className="text-xs font-semibold text-[#64748B]">
                      {ZERO_OBSERVATIONS_LABEL}
                    </div>
                    <div className="text-[11px] text-[var(--uf-text-secondary)]">
                      {selectedNode.id === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID
                        ? 'Run MP Nagar traffic video in Presentation Mode or Traffic Cameras to populate observations.'
                        : 'Controlled demo isolates camera data to MP Nagar Zone-II only.'}
                    </div>
                  </div>
                ) : controlledDemoMode && selectedSharedJunction.cameraObservation ? (
                  <div className="grid grid-cols-2 gap-2.5 font-mono">
                    <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                      <div className="font-sans text-[11px] text-[var(--uf-text-secondary)]">Traffic Status</div>
                      <div
                        className="mt-1 text-sm font-semibold"
                        style={{ color: selectedSharedJunction.trafficColor.hex }}
                      >
                        {selectedSharedJunction.trafficColor.label}
                      </div>
                    </div>
                    <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                      <div className="font-sans text-[11px] text-[var(--uf-text-secondary)]">Crossings / Frame</div>
                      <div className="mt-1 text-sm font-semibold text-[var(--uf-text-primary)] tabular-nums">
                        {selectedSharedJunction.cameraObservation.totalCrossings} / {selectedSharedJunction.cameraObservation.activeTrackedVehicleCount}
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-2.5 font-mono">
                      <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                        <div className="font-sans text-[11px] text-[var(--uf-text-secondary)]">Signal Phase</div>
                        <div className="mt-1 text-sm font-semibold text-[var(--uf-good-fg)]">
                          {selectedSignal
                            ? `${selectedSignal.activeAxis} ${selectedSignal.phase} (${selectedSignal.remainingSeconds}s)`
                            : 'Unavailable'}
                        </div>
                      </div>
                      <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                        <div className="font-sans text-[11px] text-[var(--uf-text-secondary)]">Waiting / Load</div>
                        <div className="mt-1 text-sm font-semibold text-[var(--uf-text-primary)] tabular-nums">
                          {selectedSignal
                            ? `${selectedSignal.queueByAxis.NS + selectedSignal.queueByAxis.EW} veh · ${Math.round(selectedSignal.occupancyPct)}%`
                            : 'Unavailable'}
                        </div>
                      </div>
                    </div>

                    <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3 flex items-center justify-between">
                      <span className="text-[var(--uf-text-secondary)]">Data Source</span>
                      <div className="flex items-center gap-1.5">
                        {isTelemetryStale && (
                          <span className="font-mono text-[10px] text-[var(--uf-error-fg)]">Delayed</span>
                        )}
                        <ProvenanceChip
                          kind={
                            selectedTrafficState?.activeControlSource === 'REAL_CV_INFERENCE'
                              ? 'CAMERA'
                              : selectedTrafficState?.activeControlSource === 'MANUAL'
                                ? 'MANUAL'
                                : 'SIMULATED'
                          }
                        />
                      </div>
                    </div>
                  </>
                )}

                {selectedSharedJunction.usesCameraObservation &&
                  selectedSharedJunction.cameraObservation && (
                    <CameraObservationCard
                      observation={selectedSharedJunction.cameraObservation}
                      junctionName={selectedNode.name}
                      mappedSegmentNames={observedMappedSegmentNames}
                      onResetDemo={onResetDemoSession}
                    />
                  )}

                {selectedNode.id === 'mp-nagar' && (
                  <MpNagarContextCard
                    calibrated={Boolean(
                      selectedSharedJunction.cameraObservation?.calibrated ??
                        selectedSignal?.cvTelemetry?.calibrated,
                    )}
                    compact
                  />
                )}

                <CollapsibleDetails
                  title="Advanced Details"
                  subtitle="Junction ID, coordinates & telemetry status"
                  defaultOpen={false}
                >
                  <div className="space-y-2 text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--uf-text-secondary)]">Intersection ID</span>
                      <span className="font-mono text-[var(--uf-text-primary)]">{selectedNode.id}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--uf-text-secondary)]">Coordinates</span>
                      <span className="font-mono text-[var(--uf-text-secondary)]">
                        {selectedNode.lat.toFixed(4)}°N, {selectedNode.lng.toFixed(4)}°E
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--uf-text-secondary)]">Control Source Key</span>
                      <span className="font-mono text-[var(--uf-text-secondary)]">
                        {selectedTrafficState?.activeControlSource ?? 'SIMULATION'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--uf-text-secondary)]">Telemetry Freshness</span>
                      <span className="font-mono text-[var(--uf-text-primary)]">
                        {isTelemetryStale ? 'STALE' : 'FRESH'}
                      </span>
                    </div>
                  </div>
                </CollapsibleDetails>

                <div className="space-y-2">
                  <div className="text-xs font-medium text-[var(--uf-text-primary)]">
                    Neighbouring Intersections ({selectedNode.neighborIds.length})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedNode.neighborIds.map((nid) => {
                      const n = network.intersections.find((x) => x.id === nid);
                      return (
                        <button
                          key={nid}
                          type="button"
                          onClick={() => handleInspectIntersection(nid)}
                          className="px-2.5 py-1.5 rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] hover:border-[var(--uf-accent-bright)] text-[var(--uf-text-primary)] text-[11px]"
                        >
                          {n?.name ?? nid}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {outboundForecasts.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-[var(--uf-text-primary)]">Downstream Forecasts</div>
                    <div className="space-y-1.5">
                      {outboundForecasts.slice(0, 4).map((fc) => (
                        <div
                          key={`${fc.segmentId}-${fc.toIntersectionId}`}
                          className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] px-3 py-2 flex items-center justify-between font-mono text-[11px]"
                        >
                          <span className="font-sans text-[var(--uf-text-primary)] truncate pr-2">
                            → {network.intersections.find((n) => n.id === fc.toIntersectionId)?.name ?? fc.toIntersectionId}
                          </span>
                          <span className="text-[var(--uf-accent-bright)] shrink-0">
                            ~{fc.expectedVehiclesNext30s} veh / {fc.estimatedTravelTimeSec}s
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      triggerFocus({ center: [selectedNode.lat, selectedNode.lng], zoom: 15 })
                    }
                    className={BUTTON_SECONDARY}
                  >
                    <span>Zoom</span>
                  </button>
                  {onNavigate && (
                    <>
                      <button
                        type="button"
                        onClick={() => onNavigate('intersections')}
                        className={BUTTON_PRIMARY + ' flex-1'}
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Intersections</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onNavigate('signals')}
                        className={BUTTON_SECONDARY}
                      >
                        <span>Signal Control</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* ==================== MODE 4: SIDE-BY-SIDE AREA COMPARISON ==================== */}
            {inspectorTab === 'compare' && (
              <div className="space-y-4">
                <div>
                  <div className="text-[11px] font-mono uppercase tracking-wider text-[var(--uf-accent-bright)]">
                    Side-by-Side Comparison
                  </div>
                  <h3 className="text-[16px] font-semibold text-[var(--uf-text-primary)] mt-0.5">
                    Compare Bhopal Localities
                  </h3>
                  <p className="text-[11px] text-[var(--uf-text-secondary)] mt-0.5">
                    Compare monitored road coverage, congestion distribution, queues, and freshness.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-1 xl:grid-cols-2 gap-2.5">
                  <label className="space-y-1 block">
                    <span className="text-[11px] text-[var(--uf-text-secondary)]">Locality A</span>
                    <select
                      aria-label="Compare Area A"
                      value={compareAreaAId}
                      onChange={(e) => setCompareAreaAId(e.target.value)}
                      className={INPUT_CLS}
                    >
                      {localityOptions.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[11px] text-[var(--uf-text-secondary)]">Locality B</span>
                    <select
                      aria-label="Compare Area B"
                      value={compareAreaBId}
                      onChange={(e) => setCompareAreaBId(e.target.value)}
                      className={INPUT_CLS}
                    >
                      {localityOptions.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {comparisonResult && (
                  <>
                    {comparisonResult.warnings.length > 0 && (
                      <div className="rounded-lg bg-[var(--uf-raised)] border border-[#F59E0B]/50 p-3 space-y-1.5 text-[11px] text-[var(--uf-warning-fg)]">
                        {comparisonResult.warnings.map((w, idx) => (
                          <div key={idx} className="flex items-start gap-2">
                            <AlertTriangle className="w-3.5 h-3.5 text-[var(--uf-warning-fg)] shrink-0 mt-0.5" />
                            <span>{w}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] overflow-x-auto text-[11px]">
                      <table className="w-full min-w-[300px] text-left border-collapse">
                        <thead>
                          <tr className="border-b border-[var(--uf-border)] bg-[var(--uf-raised)]/60 text-[var(--uf-text-secondary)]">
                            <th className="p-2.5 font-medium">Metric</th>
                            <th className="p-2.5 font-medium">Locality A</th>
                            <th className="p-2.5 font-medium">Locality B</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--uf-border)]/70 font-mono">
                          <tr>
                            <td className="p-2.5 font-sans text-[var(--uf-text-secondary)]">Overall Status</td>
                            <td
                              className="p-2.5 font-semibold"
                              style={{
                                color: comparisonResult.areaA.overallCongestion
                                  ? CONGESTION_HEX_COLORS[comparisonResult.areaA.overallCongestion]
                                  : '#94A3B8',
                              }}
                            >
                              {comparisonResult.areaA.overallCongestion
                                ? CONGESTION_LABELS[comparisonResult.areaA.overallCongestion]
                                : 'Unavailable'}
                            </td>
                            <td
                              className="p-2.5 font-semibold"
                              style={{
                                color: comparisonResult.areaB.overallCongestion
                                  ? CONGESTION_HEX_COLORS[comparisonResult.areaB.overallCongestion]
                                  : '#94A3B8',
                              }}
                            >
                              {comparisonResult.areaB.overallCongestion
                                ? CONGESTION_LABELS[comparisonResult.areaB.overallCongestion]
                                : 'Unavailable'}
                            </td>
                          </tr>
                          <tr>
                            <td className="p-2.5 font-sans text-[var(--uf-text-secondary)]">Distribution (F/M/H/S)</td>
                            <td className="p-2.5 text-[var(--uf-text-primary)]">
                              {snapshot
                                ? `${comparisonResult.areaA.roadCounts.free}/${comparisonResult.areaA.roadCounts.moderate}/${comparisonResult.areaA.roadCounts.heavy}/${comparisonResult.areaA.roadCounts.gridlock}`
                                : 'Unavailable'}
                            </td>
                            <td className="p-2.5 text-[var(--uf-text-primary)]">
                              {snapshot
                                ? `${comparisonResult.areaB.roadCounts.free}/${comparisonResult.areaB.roadCounts.moderate}/${comparisonResult.areaB.roadCounts.heavy}/${comparisonResult.areaB.roadCounts.gridlock}`
                                : 'Unavailable'}
                            </td>
                          </tr>
                          <tr>
                            <td className="p-2.5 font-sans text-[var(--uf-text-secondary)]">Monitored Coverage</td>
                            <td className="p-2.5 text-[var(--uf-text-primary)]">
                              {comparisonResult.areaA.monitoredRoadCount}/20 R ·{' '}
                              {comparisonResult.areaA.monitoredIntersectionCount}/14 J
                            </td>
                            <td className="p-2.5 text-[var(--uf-text-primary)]">
                              {comparisonResult.areaB.monitoredRoadCount}/20 R ·{' '}
                              {comparisonResult.areaB.monitoredIntersectionCount}/14 J
                            </td>
                          </tr>
                          <tr>
                            <td className="p-2.5 font-sans text-[var(--uf-text-secondary)]">Vehicles (Dedup)</td>
                            <td className="p-2.5 text-[var(--uf-text-primary)]">
                              {comparisonResult.areaA.totalVehicles ?? 'Unavailable'}
                            </td>
                            <td className="p-2.5 text-[var(--uf-text-primary)]">
                              {comparisonResult.areaB.totalVehicles ?? 'Unavailable'}
                            </td>
                          </tr>
                          <tr>
                            <td className="p-2.5 font-sans text-[var(--uf-text-secondary)]">Average Queue</td>
                            <td className="p-2.5 text-[var(--uf-text-primary)]">
                              {comparisonResult.areaA.averageQueueVehicles !== null
                                ? `${comparisonResult.areaA.averageQueueVehicles} veh`
                                : 'Unavailable'}
                            </td>
                            <td className="p-2.5 text-[var(--uf-text-primary)]">
                              {comparisonResult.areaB.averageQueueVehicles !== null
                                ? `${comparisonResult.areaB.averageQueueVehicles} veh`
                                : 'Unavailable'}
                            </td>
                          </tr>
                          <tr>
                            <td className="p-2.5 font-sans text-[var(--uf-text-secondary)]">Severe Roads</td>
                            <td className="p-2.5 text-[#DC2626]">
                              {snapshot ? comparisonResult.areaA.roadCounts.gridlock : 'Unavailable'}
                            </td>
                            <td className="p-2.5 text-[#DC2626]">
                              {snapshot ? comparisonResult.areaB.roadCounts.gridlock : 'Unavailable'}
                            </td>
                          </tr>
                          <tr>
                            <td className="p-2.5 font-sans text-[var(--uf-text-secondary)]">Freshness / Source</td>
                            <td className="p-2.5 text-[var(--uf-text-secondary)]">
                              {comparisonResult.areaA.primarySource} ·{' '}
                              {comparisonResult.areaA.isStale
                                ? 'Stale'
                                : comparisonResult.areaA.telemetryAgeSec !== null
                                  ? `${comparisonResult.areaA.telemetryAgeSec}s`
                                  : 'Unavailable'}
                            </td>
                            <td className="p-2.5 text-[var(--uf-text-secondary)]">
                              {comparisonResult.areaB.primarySource} ·{' '}
                              {comparisonResult.areaB.isStale
                                ? 'Stale'
                                : comparisonResult.areaB.telemetryAgeSec !== null
                                  ? `${comparisonResult.areaB.telemetryAgeSec}s`
                                  : 'Unavailable'}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleSelectPlace(comparisonResult.areaA.place)}
                        className={BUTTON_SECONDARY + ' flex-1'}
                      >
                        <span>Inspect Locality A</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSelectPlace(comparisonResult.areaB.place)}
                        className={BUTTON_SECONDARY + ' flex-1'}
                      >
                        <span>Inspect Locality B</span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
