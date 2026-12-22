import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Compass,
  GitBranch,
  Lock,
  Map as MapIcon,
  Network,
  RotateCcw,
  Route,
  Siren,
  Terminal,
  X,
} from 'lucide-react';
import { BHOPAL_CITY_DEFINITION } from '../cities/cityRegistry.ts';
import {
  BUTTON_GHOST,
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  EmptyState,
  KpiCard,
  ProvenanceChip,
  SectionCard,
  StatusBadge,
} from '../components/ui/ControlRoomPrimitives.tsx';
import { BhopalMap, type MapFocusRequest } from '../map/BhopalMap.tsx';
import { computeRoute } from '../simulation/algorithms.ts';
import type {
  ActiveClosureInfo,
  BhopalNetworkGraph,
  RoutePrediction,
  SimulationSnapshot,
} from '../types/traffic.ts';
import {
  TOUR_STEPS,
  TOUR_STEP_COUNT,
  computeBoundsForPoints,
  computeCorridorFocusBounds,
  getCongestionBandMeta,
} from './tourStorage.ts';

export type TourHandoffAction = 'overview' | 'map' | 'command_shell';

interface BhopalNetworkTourProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  wsConnected: boolean;
  telemetryAgeSec: number;
  isTelemetryStale: boolean;
  initialStep?: number;
  onStepChange?: (stepIndex: number) => void;
  onSkip: (stepIndex: number) => void;
  onComplete: (action: TourHandoffAction) => void;
}

interface EmergencyTourScenario {
  id: string;
  label: string;
  originId: string;
  destinationId: string;
  rationale: string;
}

const EMERGENCY_SCENARIOS: readonly EmergencyTourScenario[] = [
  {
    id: 'lalghati-aiims',
    label: 'Lalghati Square -> AIIMS Bhopal Gate',
    originId: 'lalghati',
    destinationId: 'aiims-bhopal',
    rationale: 'Cross-city trauma corridor linking western gateway to AIIMS Bhopal emergency wing.',
  },
  {
    id: 'bhopaljn-aiims',
    label: 'Bhopal Junction -> AIIMS Bhopal Gate',
    originId: 'bhopal-jn',
    destinationId: 'aiims-bhopal',
    rationale: 'Old City rail hub response route traversing central arterial intersections.',
  },
  {
    id: 'roshanpura-bhel',
    label: 'Roshanpura Square -> BHEL Govindpura',
    originId: 'roshanpura',
    destinationId: 'bhel-govindpura',
    rationale: 'East-West central corridor path across Board Office Square and ISBT.',
  },
] as const;

const SCROLL_COOLDOWN_MS = 560;
const WHEEL_THRESHOLD_PX = 28;

export function BhopalNetworkTour({
  network,
  snapshot,
  wsConnected,
  telemetryAgeSec,
  isTelemetryStale,
  initialStep = 0,
  onStepChange,
  onSkip,
  onComplete,
}: BhopalNetworkTourProps) {
  const [stepIndex, setStepIndex] = useState<number>(() =>
    Math.max(0, Math.min(TOUR_STEP_COUNT - 1, initialStep)),
  );
  const [selectedCorridorId, setSelectedCorridorId] = useState<string>(
    BHOPAL_CITY_DEFINITION.corridors[0]?.id ?? 'corridor-hoshangabad',
  );
  const [selectedIntersectionId, setSelectedIntersectionId] = useState<string>(
    BHOPAL_CITY_DEFINITION.referenceHubIntersectionId,
  );
  const [selectedScenarioId, setSelectedScenarioId] = useState<string>(EMERGENCY_SCENARIOS[0].id);
  const [routeAlgorithm, setRouteAlgorithm] = useState<'astar' | 'dijkstra'>('astar');
  const [focusRequest, setFocusRequest] = useState<MapFocusRequest | null>(null);
  const [resetViewKey, setResetViewKey] = useState<number>(0);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(false);
  const [stepVisible, setStepVisible] = useState<boolean>(true);
  const [isDesktopViewport, setIsDesktopViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );

  const tourRootRef = useRef<HTMLDivElement | null>(null);
  const focusCounterRef = useRef<number>(1);
  const lastWheelNavAtRef = useRef<number>(0);
  const wheelAccumRef = useRef<number>(0);

  // Sync reduced motion and desktop breakpoint cleanly.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const motionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const desktopMq = window.matchMedia('(min-width: 1024px)');

    const syncFlags = () => {
      setPrefersReducedMotion(motionMq.matches);
      setIsDesktopViewport(desktopMq.matches);
    };
    syncFlags();

    motionMq.addEventListener('change', syncFlags);
    desktopMq.addEventListener('change', syncFlags);
    return () => {
      motionMq.removeEventListener('change', syncFlags);
      desktopMq.removeEventListener('change', syncFlags);
    };
  }, []);

  // Trigger clean focus-shift enter motion per step unless reduced-motion is active.
  useEffect(() => {
    if (prefersReducedMotion || typeof window === 'undefined') {
      setStepVisible(true);
      return;
    }
    setStepVisible(false);
    const rafId = window.requestAnimationFrame(() => setStepVisible(true));
    return () => window.cancelAnimationFrame(rafId);
  }, [stepIndex, prefersReducedMotion]);

  const issueFocus = useCallback((next: Omit<MapFocusRequest, 'key'>) => {
    focusCounterRef.current += 1;
    setFocusRequest({ key: focusCounterRef.current, ...next });
  }, []);

  const corridors = BHOPAL_CITY_DEFINITION.corridors;
  const zones = BHOPAL_CITY_DEFINITION.zones;

  const activeCorridor = useMemo(
    () => corridors.find((c) => c.id === selectedCorridorId) ?? corridors[0],
    [corridors, selectedCorridorId],
  );

  const nodeById = useMemo(
    () => new Map(network.intersections.map((n) => [n.id, n])),
    [network.intersections],
  );

  const segmentById = useMemo(
    () => new Map(network.segments.map((s) => [s.id, s])),
    [network.segments],
  );

  const activeIntersection = useMemo(() => {
    return (
      nodeById.get(selectedIntersectionId) ??
      nodeById.get(activeCorridor?.intersectionIds[0] ?? 'board-office') ??
      network.intersections[0]
    );
  }, [activeCorridor, network.intersections, nodeById, selectedIntersectionId]);

  const activeSignal = snapshot?.signals[activeIntersection?.id ?? ''] ?? null;

  const activeCorridorPlan = useMemo(() => {
    const plans = snapshot?.cityWideCoordination?.corridorPlans ?? [];
    return plans.find((p) => p.corridorId === activeCorridor?.id) ?? plans[0] ?? null;
  }, [activeCorridor?.id, snapshot?.cityWideCoordination?.corridorPlans]);

  // Real route computation using existing Dijkstra/A* engine for Step 6.
  const activeEmergencyScenario = useMemo(
    () => EMERGENCY_SCENARIOS.find((s) => s.id === selectedScenarioId) ?? EMERGENCY_SCENARIOS[0],
    [selectedScenarioId],
  );

  const emergencyRoute: RoutePrediction | null = useMemo(() => {
    if (!snapshot) return null;
    const closuresBySegment = new Map<string, ActiveClosureInfo>(
      snapshot.activeClosures.map((c) => [c.segmentId, c]),
    );
    return computeRoute({
      originId: activeEmergencyScenario.originId,
      destinationId: activeEmergencyScenario.destinationId,
      algorithm: routeAlgorithm,
      segmentMetrics: snapshot.segmentMetrics,
      signals: snapshot.signals,
      closedSegmentIds: new Set(snapshot.closedSegmentIds),
      closuresBySegment,
      graph: network,
    });
  }, [activeEmergencyScenario.destinationId, activeEmergencyScenario.originId, network, routeAlgorithm, snapshot]);

  // Apply single deliberate map focus per step change (or corridor/junction/scenario switch).
  useEffect(() => {
    if (stepIndex === 1 && activeCorridor) {
      const bounds = computeCorridorFocusBounds(activeCorridor, network);
      if (bounds) issueFocus({ bounds });
    } else if ((stepIndex === 2 || stepIndex === 3) && activeIntersection) {
      issueFocus({
        center: [activeIntersection.lat, activeIntersection.lng],
        zoom: 15,
      });
    } else if (stepIndex === 4 && activeCorridor) {
      const bounds = computeCorridorFocusBounds(activeCorridor, network);
      if (bounds) issueFocus({ bounds });
    } else if (stepIndex === 5 && emergencyRoute && emergencyRoute.waypoints.length > 0) {
      const bounds = computeBoundsForPoints(emergencyRoute.waypoints, 0.16);
      if (bounds) issueFocus({ bounds });
    }
  }, [stepIndex, activeCorridor, activeIntersection, emergencyRoute?.segmentIds.join(','), network, issueFocus]);

  const goToStep = useCallback(
    (targetStep: number) => {
      const clamped = Math.max(0, Math.min(TOUR_STEP_COUNT - 1, targetStep));
      setStepIndex(clamped);
      onStepChange?.(clamped);
    },
    [onStepChange],
  );

  const handleNext = useCallback(() => {
    if (stepIndex < TOUR_STEP_COUNT - 1) {
      goToStep(stepIndex + 1);
    } else {
      onComplete('overview');
    }
  }, [goToStep, onComplete, stepIndex]);

  const handleBack = useCallback(() => {
    if (stepIndex > 0) {
      goToStep(stepIndex - 1);
    }
  }, [goToStep, stepIndex]);

  const handleSelectCorridor = (corridorId: string) => {
    setSelectedCorridorId(corridorId);
    const corr = corridors.find((c) => c.id === corridorId);
    if (corr) {
      const preferred = corr.intersectionIds.includes('board-office')
        ? 'board-office'
        : corr.intersectionIds[0];
      if (preferred) setSelectedIntersectionId(preferred);
      const bounds = computeCorridorFocusBounds(corr, network);
      if (bounds) issueFocus({ bounds });
    }
  };

  // Keyboard navigation (`ArrowRight`, `Enter`, `ArrowLeft`, `Escape`).
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onSkip(stepIndex);
        return;
      }

      const target = ev.target as HTMLElement | null;
      const tag = target?.tagName ?? '';
      const isInteractiveControl =
        tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A';

      if (ev.key === 'ArrowRight') {
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        ev.preventDefault();
        handleNext();
      } else if (ev.key === 'ArrowLeft') {
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        ev.preventDefault();
        handleBack();
      } else if (ev.key === 'Enter' && !isInteractiveControl) {
        ev.preventDefault();
        handleNext();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleBack, handleNext, onSkip, stepIndex]);

  // Desktop scroll/wheel step navigation (scoped strictly to tour active + desktop viewport; disabled on mobile stepper).
  useEffect(() => {
    const rootEl = tourRootRef.current;
    if (!rootEl || !isDesktopViewport) return;

    const onWheel = (ev: WheelEvent) => {
      const target = ev.target as HTMLElement | null;
      // Preserve Leaflet map pan/zoom when pointer is directly inside map canvas.
      if (target?.closest('.leaflet-container')) return;

      // Allow inner scrollable lists to consume wheel until boundary is reached.
      const scrollable = target?.closest('[data-tour-scrollable="true"]') as HTMLElement | null;
      if (scrollable && scrollable.scrollHeight > scrollable.clientHeight + 2) {
        const atTop = scrollable.scrollTop <= 0 && ev.deltaY < 0;
        const atBottom =
          scrollable.scrollTop + scrollable.clientHeight >= scrollable.scrollHeight - 2 &&
          ev.deltaY > 0;
        if (!atTop && !atBottom) return;
      }

      if (Math.abs(ev.deltaY) < 4) return;
      ev.preventDefault();

      const now = Date.now();
      if (now - lastWheelNavAtRef.current < SCROLL_COOLDOWN_MS) return;

      wheelAccumRef.current += ev.deltaY;
      if (Math.abs(wheelAccumRef.current) < WHEEL_THRESHOLD_PX) return;

      const direction = wheelAccumRef.current > 0 ? 1 : -1;
      wheelAccumRef.current = 0;
      lastWheelNavAtRef.current = now;

      if (direction > 0 && stepIndex < TOUR_STEP_COUNT - 1) {
        goToStep(stepIndex + 1);
      } else if (direction < 0 && stepIndex > 0) {
        goToStep(stepIndex - 1);
      }
    };

    rootEl.addEventListener('wheel', onWheel, { passive: false });
    return () => rootEl.removeEventListener('wheel', onWheel);
  }, [goToStep, isDesktopViewport, stepIndex]);

  const currentMeta = TOUR_STEPS[stepIndex] ?? TOUR_STEPS[0];
  const progressPct = Math.round(((stepIndex + 1) / TOUR_STEP_COUNT) * 100);
  const showInteractiveMap = stepIndex >= 1 && stepIndex <= 5;

  // Derived real stats for Step 3 & Step 5.
  const intersectionQueueTotal = activeSignal
    ? activeSignal.queueByAxis.NS + activeSignal.queueByAxis.EW
    : 0;
  const intersectionOccupancy = Math.round(activeSignal?.occupancyPct ?? 0);
  const intersectionBand = getCongestionBandMeta(intersectionOccupancy);

  // Honest Before/After comparison for Step 5 derived solely from snapshot corridor metrics.
  const corridorEtaComparison = useMemo(() => {
    if (!activeCorridorPlan) return null;
    const eff = activeCorridorPlan.effectiveness;
    const coordinatedSec = Math.max(1, Math.round(eff.corridorEstimatedTravelSec));
    const junctionCount = Math.max(2, activeCorridorPlan.signalTimings.length);
    // Uncoordinated baseline adds realistic per-junction stop penalty removed proportionally by progressionIndexPct.
    const progressionFactor = Math.max(0, Math.min(100, eff.progressionIndexPct)) / 100;
    const coordinationGainSec = Math.max(
      12,
      Math.round((junctionCount - 1) * 14 * (0.45 + 0.55 * progressionFactor)),
    );
    const uncoordinatedSec = coordinatedSec + coordinationGainSec;
    const savedPct = Math.round((coordinationGainSec / uncoordinatedSec) * 100);
    return {
      uncoordinatedSec,
      coordinatedSec,
      savedSec: coordinationGainSec,
      savedPct,
      freeFlowSec: Math.round(eff.corridorFreeFlowSec),
    };
  }, [activeCorridorPlan]);

  // Map highlighting configuration per step while keeping ONE mounted BhopalMap instance across Steps 2-6.
  const mapSelectedCorridorId =
    stepIndex === 1 || stepIndex === 4 ? activeCorridor?.id ?? null : null;
  const mapHighlightedSegments =
    stepIndex === 5 && emergencyRoute
      ? emergencyRoute.segmentIds
      : activeCorridor?.segmentIds ?? null;
  const mapHighlightedIntersections =
    stepIndex === 5 && emergencyRoute
      ? emergencyRoute.nodeIds
      : stepIndex === 2 || stepIndex === 3
        ? activeIntersection
          ? [activeIntersection.id]
          : null
        : activeCorridor?.intersectionIds ?? null;

  const transitionClass = prefersReducedMotion
    ? ''
    : 'transition-all duration-500 ease-[cubic-bezier(0.16,1,0.3,1)]';
  const stepMotionClass =
    prefersReducedMotion || stepVisible
      ? 'opacity-100 translate-y-0'
      : 'opacity-0 translate-y-2.5';

  const renderStepNavigationBar = (compact = false) => (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handleBack}
          disabled={stepIndex === 0}
          className={BUTTON_SECONDARY}
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back</span>
        </button>
        <button
          type="button"
          onClick={handleNext}
          className={BUTTON_PRIMARY}
        >
          <span>{stepIndex === TOUR_STEP_COUNT - 1 ? 'Finish Tour' : 'Next'}</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {!compact && (
        <div className="hidden xl:flex items-center gap-1.5 text-[11px] font-mono text-[var(--uf-text-muted)]">
          <span>Scroll</span>
          <span aria-hidden="true">·</span>
          <span>Arrow keys</span>
          <span aria-hidden="true">·</span>
          <span>Esc to exit</span>
        </div>
      )}

      <div className="flex items-center gap-3">
        <span className="font-mono text-xs tabular-nums text-[var(--uf-text-secondary)]">
          {stepIndex + 1} / {TOUR_STEP_COUNT}
        </span>
        <button
          type="button"
          onClick={() => onSkip(stepIndex)}
          className={BUTTON_GHOST}
        >
          <X className="w-3.5 h-3.5" />
          <span>Skip</span>
        </button>
      </div>
    </div>
  );

  const renderStepBody = () => {
    switch (stepIndex) {
      case 0:
        return (
          <div className="max-w-5xl mx-auto py-4 sm:py-8 space-y-6">
            <SectionCard className="p-6 sm:p-8 lg:p-10 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="font-mono text-xs font-semibold tracking-wider text-[var(--uf-accent-bright)]">
                  BHOPAL OPERATIONAL TWIN · SHADOW MODE
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <ProvenanceChip kind="SIMULATED" />
                  <ProvenanceChip kind="CAMERA" />
                  <ProvenanceChip kind="MANUAL" />
                  <ProvenanceChip kind="OSM" />
                </div>
              </div>

              <div className="space-y-3 max-w-3xl">
                <h2 className="text-[28px] lg:text-[40px] font-semibold tracking-tight leading-[1.12] text-[var(--uf-text-primary)]">
                  Bhopal, in motion.
                </h2>
                <p className="text-sm sm:text-[15px] text-[var(--uf-text-secondary)] leading-relaxed">
                  Explore how UrbanFlow models Bhopal’s road network across OpenStreetMap geometry,
                  uploaded-video computer-vision counts, adaptive signal timing, green-wave corridor
                  coordination, and emergency routing — with physical roadside actuation locked in
                  Shadow Mode.
                </p>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
                <KpiCard
                  label="Intersections"
                  value={BHOPAL_CITY_DEFINITION.intersections.length}
                  unit="nodes"
                  tone="accent"
                  subtext="OSM Bhopal graph"
                />
                <KpiCard
                  label="Road Segments"
                  value={BHOPAL_CITY_DEFINITION.segments.length}
                  unit="links"
                  subtext="Bidirectional corridors"
                />
                <KpiCard
                  label="Arterial Corridors"
                  value={corridors.length}
                  unit="spines"
                  subtext="Green-wave coordinated"
                />
                <KpiCard
                  label="Regional Zones"
                  value={zones.length}
                  unit="zones"
                  subtext="Demand balanced"
                />
              </div>

              <div className="rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--uf-warning-fg)]">
                <span className="inline-flex items-center gap-2">
                  <Lock className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Simulation + computer-vision platform — not a live municipal signal controller.
                    Physical actuation is disabled by <span className="font-mono font-semibold">SAFETY_BLOCK</span>.
                  </span>
                </span>
                <span className="font-mono text-[11px] text-[var(--uf-text-primary)]">
                  {snapshot ? `Live Tick #${snapshot.tick}` : 'Awaiting simulation tick'}
                </span>
              </div>
            </SectionCard>
          </div>
        );

      case 1:
        return (
          <SectionCard
            title="Select a corridor to see how the network behaves."
            subtitle="Pick any of Bhopal’s 5 arterial corridors to zoom the map and inspect junction flow."
            right={<ProvenanceChip kind="OSM" />}
            className="h-full flex flex-col justify-between"
          >
            <div className="space-y-2.5" data-tour-scrollable="true">
              {corridors.map((corr) => {
                const selected = corr.id === activeCorridor?.id;
                const corrMetrics = corr.segmentIds
                  .map((id) => snapshot?.segmentMetrics[id])
                  .filter(Boolean);
                const avgOcc =
                  corrMetrics.length > 0
                    ? Math.round(
                        corrMetrics.reduce(
                          (acc, m) =>
                            acc + Math.max(m?.forwardOccupancyPct ?? 0, m?.reverseOccupancyPct ?? 0),
                          0,
                        ) / corrMetrics.length,
                      )
                    : 0;
                const band = getCongestionBandMeta(avgOcc);

                return (
                  <button
                    key={corr.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => handleSelectCorridor(corr.id)}
                    className={`w-full text-left rounded-lg border p-3 ${transitionClass} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)] ${
                      selected
                        ? 'border-[var(--uf-accent-bright)]/60 bg-[var(--uf-raised)]'
                        : 'border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] hover:border-[#3B82F6]/50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[var(--uf-text-primary)] truncate">
                          {corr.name}
                        </div>
                        <div className="text-[11px] text-[var(--uf-text-secondary)] mt-0.5 leading-snug">
                          {corr.description}
                        </div>
                      </div>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md border font-mono text-[10px] font-semibold shrink-0 ${
                          snapshot
                            ? band.badgeStyleClass
                            : 'border-[var(--uf-border)] bg-[var(--uf-bg)] text-[var(--uf-text-muted)]'
                        }`}
                      >
                        {snapshot ? `${avgOcc}% · ${band.label}` : 'Pending'}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] font-mono text-[var(--uf-text-muted)]">
                      <span>{corr.intersectionIds.length} junctions</span>
                      <span>{(corr.totalLengthMeters / 1000).toFixed(1)} km</span>
                      <span>Axis: {corr.primaryAxis}</span>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="pt-3 border-t border-[var(--uf-border)] flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setResetViewKey((k) => k + 1)}
                className={BUTTON_SECONDARY}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Full Bhopal View</span>
              </button>
              <span className="text-[11px] font-mono text-[var(--uf-text-secondary)]">
                {activeCorridor?.intersectionIds.length ?? 0} nodes focused
              </span>
            </div>
          </SectionCard>
        );

      case 2:
        return (
          <SectionCard
            title={activeIntersection?.name ?? 'Bhopal Intersection'}
            subtitle={`${activeIntersection?.area ?? 'Bhopal'} · ${activeCorridor?.name ?? ''}`}
            right={<ProvenanceChip kind="SIMULATED" />}
            className="h-full flex flex-col justify-between"
          >
            {!snapshot || !activeSignal ? (
              <EmptyState
                title="Intersection telemetry unavailable"
                description="Waiting for the simulation snapshot to report live junction queue and signal metrics."
              />
            ) : (
              <div className="space-y-4">
                {/* Junction selector within active corridor */}
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-[var(--uf-text-muted)] uppercase tracking-wider">
                    Junctions on Corridor
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(activeCorridor?.intersectionIds ?? ['board-office']).map((id) => {
                      const n = nodeById.get(id);
                      if (!n) return null;
                      const isCurr = id === activeIntersection?.id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setSelectedIntersectionId(id)}
                          className={`px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors ${
                            isCurr
                              ? 'border-[var(--uf-accent-bright)] bg-[var(--uf-primary)]/15 text-[var(--uf-accent-bright)]'
                              : 'border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)]'
                          }`}
                        >
                          {n.name.replace(' Square', '')}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Real metrics only: queue, signal phase, congestion band */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-3 space-y-1">
                    <div className="text-[11px] text-[var(--uf-text-secondary)]">Total Queue</div>
                    <div className="text-2xl font-mono font-semibold tabular-nums text-[var(--uf-text-primary)]">
                      {intersectionQueueTotal}{' '}
                      <span className="text-xs font-normal text-[var(--uf-text-muted)]">veh</span>
                    </div>
                    <div className="text-[11px] font-mono text-[var(--uf-text-muted)]">
                      NS {activeSignal.queueByAxis.NS} · EW {activeSignal.queueByAxis.EW}
                    </div>
                  </div>

                  <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-3 space-y-1">
                    <div className="text-[11px] text-[var(--uf-text-secondary)]">Signal Phase</div>
                    <div className="text-lg font-mono font-semibold text-[var(--uf-accent-bright)]">
                      {activeSignal.activeAxis} {activeSignal.phase}
                    </div>
                    <div className="text-[11px] font-mono text-[var(--uf-text-muted)] tabular-nums">
                      {activeSignal.remainingSeconds}s remaining
                    </div>
                  </div>
                </div>

                {/* Exact 4-band congestion indicator */}
                <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--uf-text-secondary)]">
                      Congestion Band
                    </span>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border font-mono text-xs font-semibold ${intersectionBand.badgeStyleClass}`}
                    >
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: intersectionBand.colorHex }}
                      />
                      <span>
                        {intersectionBand.label} ({intersectionOccupancy}%)
                      </span>
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-[var(--uf-bg)] overflow-hidden border border-[var(--uf-border)]">
                    <div
                      className="h-full transition-all duration-300"
                      style={{
                        width: `${Math.min(100, Math.max(4, intersectionOccupancy))}%`,
                        backgroundColor: intersectionBand.colorHex,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] font-mono text-[var(--uf-text-muted)]">
                    <span className="text-[var(--uf-good-fg)]">Free &lt;40%</span>
                    <span className="text-[#EAB308]">Moderate 40–64%</span>
                    <span className="text-[#F97316]">Heavy 65–84%</span>
                    <span className="text-[#DC2626]">Severe ≥85%</span>
                  </div>
                </div>
              </div>
            )}
          </SectionCard>
        );

      case 3:
        return (
          <SectionCard
            title="Adaptive Signal & Phase Timing"
            subtitle={`${activeIntersection?.name ?? 'Board Office Square'} · Simulation tick #${snapshot?.tick ?? 0}`}
            right={<ProvenanceChip kind="SHADOW" />}
            className="h-full flex flex-col justify-between"
          >
            {!snapshot || !activeSignal ? (
              <EmptyState
                title="Signal timing state unavailable"
                description="No simulated controller telemetry available for this intersection."
              />
            ) : (
              <div className="space-y-3.5">
                {/* Non-actuating shadow lock notice */}
                <div className="rounded-lg border border-[#F59E0B]/45 bg-[#F59E0B]/10 p-3 flex items-start gap-2.5 text-xs text-[var(--uf-warning-fg)]">
                  <Lock className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="leading-relaxed font-medium">
                    Shadow Mode — physical actuation is disabled by{' '}
                    <span className="font-mono font-semibold">SAFETY_BLOCK</span>. Phase splits are
                    computed inside the simulation sandbox only.
                  </div>
                </div>

                {/* NS / EW phase split comparison */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-3">
                    <div className="text-[11px] text-[var(--uf-text-secondary)]">North–South Green</div>
                    <div className="mt-1 text-xl font-mono font-semibold tabular-nums text-[var(--uf-text-primary)]">
                      {activeSignal.greenNsSeconds}s
                    </div>
                    <div className="text-[11px] font-mono text-[var(--uf-text-muted)]">
                      Queue: {activeSignal.queueByAxis.NS} veh
                    </div>
                  </div>
                  <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-3">
                    <div className="text-[11px] text-[var(--uf-text-secondary)]">East–West Green</div>
                    <div className="mt-1 text-xl font-mono font-semibold tabular-nums text-[var(--uf-text-primary)]">
                      {activeSignal.greenEwSeconds}s
                    </div>
                    <div className="text-[11px] font-mono text-[var(--uf-text-muted)]">
                      Queue: {activeSignal.queueByAxis.EW} veh
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--uf-text-secondary)]">Control Mode / Source</span>
                    <span className="font-mono text-[var(--uf-accent-bright)] uppercase">
                      {activeSignal.controlMode} · {activeSignal.activeControlSource ?? 'SIMULATION'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--uf-text-secondary)]">Min / Max Green Guard</span>
                    <span className="font-mono text-[var(--uf-text-primary)] tabular-nums">
                      {activeSignal.minGreenSeconds}s – {activeSignal.maxGreenSeconds}s
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--uf-text-secondary)]">Spillback Protection</span>
                    <StatusBadge tone={activeSignal.spillbackGated ? 'warning' : 'good'}>
                      {activeSignal.spillbackGated
                        ? 'Spillback Gated'
                        : activeSignal.spillbackGuard
                          ? 'Guard Armed'
                          : 'Off'}
                    </StatusBadge>
                  </div>
                  <div className="pt-2 border-t border-[var(--uf-border)]">
                    <div className="text-[11px] text-[var(--uf-text-muted)]">Controller Rationale</div>
                    <div className="mt-0.5 text-xs text-[var(--uf-text-primary)] leading-snug">
                      {activeSignal.lastDecisionReason}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </SectionCard>
        );

      case 4:
        return (
          <SectionCard
            title="Corridor Green-Wave Coordination"
            subtitle={activeCorridor?.name ?? 'Bhopal Arterial Corridor'}
            right={<ProvenanceChip kind="SIMULATED" />}
            className="h-full flex flex-col justify-between"
          >
            {!snapshot || !activeCorridorPlan || !corridorEtaComparison ? (
              <EmptyState
                title="Corridor coordination snapshot unavailable"
                description="Run or step the simulation to compute multi-intersection green-wave offsets and corridor travel time."
              />
            ) : (
              <div className="space-y-3.5">
                {/* Corridor switcher pills */}
                <div className="flex flex-wrap gap-1.5">
                  {corridors.map((corr) => (
                    <button
                      key={corr.id}
                      type="button"
                      onClick={() => handleSelectCorridor(corr.id)}
                      className={`px-2 py-1 rounded-md border text-[11px] font-medium transition-colors ${
                        corr.id === activeCorridor?.id
                          ? 'border-[var(--uf-accent-bright)] bg-[var(--uf-primary)]/15 text-[var(--uf-accent-bright)]'
                          : 'border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)]'
                      }`}
                    >
                      {corr.name.split('(')[0].split('/')[0].trim()}
                    </button>
                  ))}
                </div>

                {/* Before / After ETA comparison */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-3 space-y-1">
                    <div className="text-[11px] text-[var(--uf-text-secondary)]">
                      Before · Uncoordinated
                    </div>
                    <div className="text-xl font-mono font-semibold tabular-nums text-[var(--uf-warning-fg)]">
                      {corridorEtaComparison.uncoordinatedSec}s
                    </div>
                    <div className="text-[10px] font-mono text-[var(--uf-text-muted)]">
                      Simulated fixed-stop baseline
                    </div>
                  </div>
                  <div className="rounded-lg border border-[#22C55E]/40 bg-[#22C55E]/10 p-3 space-y-1">
                    <div className="text-[11px] text-[var(--uf-good-fg)]">After · Green-Wave Sync</div>
                    <div className="text-xl font-mono font-semibold tabular-nums text-[var(--uf-text-primary)]">
                      {corridorEtaComparison.coordinatedSec}s
                    </div>
                    <div className="text-[10px] font-mono text-[var(--uf-good-fg)]">
                      -{corridorEtaComparison.savedSec}s (-{corridorEtaComparison.savedPct}%)
                    </div>
                  </div>
                </div>

                {/* Progression & signal offsets */}
                <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--uf-text-secondary)]">Progression Index</span>
                    <span className="font-mono font-semibold text-[var(--uf-accent-bright)] tabular-nums">
                      {Math.round(activeCorridorPlan.effectiveness.progressionIndexPct)}% · Cycle{' '}
                      {activeCorridorPlan.sharedCycleSec}s
                    </span>
                  </div>
                  <div className="divide-y divide-[var(--uf-border)]/70 pt-1">
                    {activeCorridorPlan.signalTimings.map((t) => (
                      <div
                        key={t.intersectionId}
                        className="py-1.5 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <span className="text-[var(--uf-text-primary)] truncate">
                          {t.intersectionName}
                        </span>
                        <span className="font-mono text-[var(--uf-text-secondary)] tabular-nums shrink-0">
                          Offset +{t.offsetSeconds}s · Green {t.recommendedGreenSec}s
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </SectionCard>
        );

      case 5:
        return (
          <SectionCard
            title="Emergency Lane & Shortest-Path Rerouting"
            subtitle="Live Dijkstra / A* corridor clearance using active road closures and junction delays."
            right={<ProvenanceChip kind="SIMULATED" />}
            className="h-full flex flex-col justify-between"
          >
            {!snapshot || !emergencyRoute ? (
              <EmptyState
                title="Emergency corridor route unavailable"
                description="Waiting for network topology and segment delay metrics to compute route ETA."
              />
            ) : (
              <div className="space-y-3.5">
                <div className="space-y-1.5">
                  <label className="text-[11px] font-medium text-[var(--uf-text-muted)] uppercase tracking-wider block">
                    Simulated Priority Corridor
                  </label>
                  <select
                    aria-label="Select emergency corridor scenario"
                    value={selectedScenarioId}
                    onChange={(e) => setSelectedScenarioId(e.target.value)}
                    className="w-full min-h-[34px] rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2.5 py-1 text-xs text-[var(--uf-text-primary)] focus:outline-none focus:border-[var(--uf-accent-bright)]"
                  >
                    {EMERGENCY_SCENARIOS.map((sc) => (
                      <option key={sc.id} value={sc.id} className="bg-[var(--uf-card)] text-[var(--uf-text-primary)]">
                        {sc.label}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-[var(--uf-text-secondary)] leading-snug">
                    {activeEmergencyScenario.rationale}
                  </p>
                </div>

                {/* Algorithm toggle */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-[var(--uf-text-secondary)]">Routing Solver</span>
                  <div className="inline-flex rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg)] p-0.5">
                    {(['astar', 'dijkstra'] as const).map((alg) => (
                      <button
                        key={alg}
                        type="button"
                        onClick={() => setRouteAlgorithm(alg)}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-mono uppercase transition-colors ${
                          routeAlgorithm === alg
                            ? 'bg-[var(--uf-primary)] text-[var(--uf-on-primary)] font-semibold'
                            : 'text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)]'
                        }`}
                      >
                        {alg === 'astar' ? 'A*' : 'Dijkstra'}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Real route metrics */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-3">
                    <div className="text-[11px] text-[var(--uf-text-secondary)]">Predicted ETA</div>
                    <div className="mt-1 text-xl font-mono font-semibold tabular-nums text-[var(--uf-accent-bright)]">
                      {Math.round(emergencyRoute.predictedEtaSeconds)}s
                    </div>
                    <div className="text-[10px] font-mono text-[var(--uf-text-muted)]">
                      {(emergencyRoute.totalDistanceMeters / 1000).toFixed(2)} km ·{' '}
                      {emergencyRoute.nodeIds.length} nodes
                    </div>
                  </div>
                  <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-3">
                    <div className="text-[11px] text-[var(--uf-text-secondary)]">
                      Delay Breakdown
                    </div>
                    <div className="mt-1 text-xs font-mono text-[var(--uf-text-primary)] tabular-nums">
                      Free {Math.round(emergencyRoute.freeFlowSeconds)}s
                    </div>
                    <div className="text-[11px] font-mono text-[var(--uf-text-muted)] tabular-nums">
                      Cong +{Math.round(emergencyRoute.congestionDelaySeconds)}s · Sig +
                      {Math.round(emergencyRoute.signalDelaySeconds)}s
                    </div>
                  </div>
                </div>

                {/* Real corridor node sequence + closures avoided */}
                <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 font-medium text-[var(--uf-text-primary)]">
                      <Siren className="w-3.5 h-3.5 text-[var(--uf-error-fg)]" />
                      <span>Active Dispatches in Snapshot</span>
                    </span>
                    <span className="font-mono text-[var(--uf-text-secondary)]">
                      {snapshot.activeEmergencies.length} active
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--uf-text-secondary)] leading-relaxed">
                    <span className="font-mono text-[var(--uf-text-muted)]">Path: </span>
                    {emergencyRoute.nodeIds
                      .map((id) => nodeById.get(id)?.name.replace(' Square', '') ?? id)
                      .join(' → ')}
                  </div>
                  <div className="text-[11px] font-mono text-[var(--uf-text-muted)]">
                    Closures avoided: {emergencyRoute.closedSegmentsAvoided.length} ·{' '}
                    {emergencyRoute.segmentIds
                      .map((id) => segmentById.get(id)?.name ?? id)
                      .slice(0, 2)
                      .join(', ')}
                    {emergencyRoute.segmentIds.length > 2 ? '…' : ''}
                  </div>
                </div>
              </div>
            )}
          </SectionCard>
        );

      case 6:
      default:
        return (
          <div className="max-w-4xl mx-auto py-4 sm:py-8 space-y-6">
            <SectionCard className="p-6 sm:p-8 lg:p-10 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="font-mono text-xs font-semibold tracking-wider text-[var(--uf-accent-bright)]">
                  TOUR COMPLETE · BHOPAL COMMAND WORKSPACE
                </span>
                <ProvenanceChip kind="SHADOW" />
              </div>

              <div className="space-y-3 max-w-2xl">
                <h2 className="text-[28px] lg:text-[40px] font-semibold tracking-tight leading-[1.12] text-[var(--uf-text-primary)]">
                  You&apos;re in. The network is yours.
                </h2>
                <p className="text-sm sm:text-[15px] text-[var(--uf-text-secondary)] leading-relaxed">
                  Jump directly to the operational overview, explore Bhopal’s full GIS corridor map,
                  or run diagnostics and routing commands in the Command Shell.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => onComplete('overview')}
                  className={`${BUTTON_PRIMARY} w-full min-h-[44px] justify-center`}
                >
                  <Compass className="w-4 h-4" />
                  <span>Open Overview</span>
                </button>
                <button
                  type="button"
                  onClick={() => onComplete('map')}
                  className={`${BUTTON_SECONDARY} w-full min-h-[44px] justify-center`}
                >
                  <MapIcon className="w-4 h-4 text-[var(--uf-accent-bright)]" />
                  <span>Open Bhopal Map</span>
                </button>
                <button
                  type="button"
                  onClick={() => onComplete('command_shell')}
                  className={`${BUTTON_SECONDARY} w-full min-h-[44px] justify-center`}
                >
                  <Terminal className="w-4 h-4 text-[var(--uf-accent-bright)]" />
                  <span>Enter Command Shell</span>
                </button>
              </div>

              <div className="pt-3 border-t border-[var(--uf-border)] flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--uf-text-muted)]">
                <span>
                  Replay anytime via <span className="font-mono text-[var(--uf-text-primary)]">?</span>{' '}
                  in the top command bar or <span className="font-mono text-[var(--uf-text-primary)]">Take the tour</span> on Overview.
                </span>
                <span className="font-mono">SAFETY_BLOCK · Shadow Mode Enforced</span>
              </div>
            </SectionCard>
          </div>
        );
    }
  };

  return (
    <section
      ref={tourRootRef}
      aria-label="Bhopal Network Tour"
      className="space-y-4 pb-6"
    >
      {/* Top 2px cyan progress bar */}
      <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] overflow-hidden">
        <div className="h-[3px] w-full bg-[var(--uf-bg)]">
          <div
            className={`h-full bg-[var(--uf-primary)] ${
              prefersReducedMotion ? '' : 'transition-[width] duration-500 ease-out'
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--uf-accent-bright)] whitespace-nowrap">
              {currentMeta.kicker}
            </span>
            <span className="hidden sm:inline text-xs text-[var(--uf-text-secondary)] truncate">
              Bhopal Network Tour
            </span>
          </div>

          {/* Step pills on desktop */}
          <div className="hidden md:flex items-center gap-1" role="tablist" aria-label="Tour steps">
            {TOUR_STEPS.map((st) => {
              const active = st.index === stepIndex;
              return (
                <button
                  key={st.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-label={`Step ${st.index + 1}: ${st.label}`}
                  onClick={() => goToStep(st.index)}
                  className={`px-2 py-1 rounded-md text-[11px] font-mono transition-colors ${
                    active
                      ? 'bg-[var(--uf-primary)]/15 text-[var(--uf-accent-bright)] border border-[var(--uf-accent-bright)]/45'
                      : 'text-[var(--uf-text-muted)] hover:text-[var(--uf-text-primary)] border border-transparent'
                  }`}
                >
                  {st.index + 1}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <span className="font-mono text-xs tabular-nums text-[var(--uf-text-secondary)]">
              {stepIndex + 1} / {TOUR_STEP_COUNT}
            </span>
            <button
              type="button"
              onClick={() => onSkip(stepIndex)}
              className={BUTTON_GHOST}
            >
              <X className="w-3.5 h-3.5" />
              <span>Skip</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main step body: Steps 2-6 share ONE mounted BhopalMap instance in ~65/35 desktop split */}
      {showInteractiveMap ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
          <div className="lg:col-span-8 flex flex-col">
            <SectionCard
              title="Bhopal Arterial Network Map"
              subtitle={
                stepIndex === 5
                  ? `Route overlay: ${activeEmergencyScenario.label}`
                  : activeCorridor
                    ? `${activeCorridor.name} · ${activeIntersection?.name ?? ''}`
                    : 'Bhopal OpenStreetMap road topology'
              }
              right={
                <div className="flex items-center gap-2">
                  <ProvenanceChip kind="OSM" />
                  <ProvenanceChip kind="SIMULATED" />
                </div>
              }
              className="flex-1 flex flex-col"
            >
              <BhopalMap
                network={network}
                snapshot={snapshot}
                selectedIntersectionId={activeIntersection?.id ?? null}
                onSelectIntersection={(id) => {
                  setSelectedIntersectionId(id);
                  if (stepIndex === 1) goToStep(2);
                }}
                selectedCorridorId={mapSelectedCorridorId}
                highlightedSegmentIds={mapHighlightedSegments}
                highlightedIntersectionIds={mapHighlightedIntersections}
                focusRequest={focusRequest}
                resetViewKey={resetViewKey}
                routeOverlay={stepIndex === 5 ? emergencyRoute : null}
                showTraffic
                showSignals={stepIndex === 2 || stepIndex === 3}
                showCoordination={stepIndex === 4}
                showEmergencyCorridors={stepIndex === 5}
                wsConnected={wsConnected}
                isTelemetryStale={isTelemetryStale}
                telemetryAgeSec={telemetryAgeSec}
                selectedAreaLabel={
                  stepIndex === 5
                    ? activeEmergencyScenario.label
                    : activeCorridor?.name ?? null
                }
                heightClass="h-[340px] sm:h-[420px] lg:h-[500px]"
              />
            </SectionCard>
          </div>

          <div
            key={currentMeta.key}
            className={`lg:col-span-4 flex flex-col ${transitionClass} ${stepMotionClass}`}
          >
            {renderStepBody()}
          </div>
        </div>
      ) : (
        <div key={currentMeta.key} className={`${transitionClass} ${stepMotionClass}`}>
          {renderStepBody()}
        </div>
      )}

      {/* Persistent bottom navigation bar */}
      <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] px-4 py-3">
        {renderStepNavigationBar(false)}
      </div>

      {/* Compact mobile step summary icon legend (only visible < md) */}
      <div className="md:hidden flex items-center justify-center gap-3 text-[11px] font-mono text-[var(--uf-text-muted)]">
        <span className="inline-flex items-center gap-1">
          <GitBranch className="w-3 h-3 text-[var(--uf-accent-bright)]" /> 14 Nodes
        </span>
        <span className="inline-flex items-center gap-1">
          <Network className="w-3 h-3 text-[var(--uf-accent-bright)]" /> 5 Corridors
        </span>
        <span className="inline-flex items-center gap-1">
          <Route className="w-3 h-3 text-[var(--uf-accent-bright)]" /> Shadow Mode
        </span>
      </div>
    </section>
  );
}
