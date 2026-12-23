import { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Car,
  ChevronDown,
  ChevronUp,
  Clock,
  Compass,
  Gauge,
  Megaphone,
  Pause,
  Play,
  Presentation,
  Radio,
  RotateCcw,
  Siren,
  SkipForward,
} from 'lucide-react';
import { OverviewSchematicMap } from '../components/map/OverviewSchematicMap.tsx';
import { MpNagarContextCard } from '../components/briefing/PresentationRunBriefing.tsx';
import {
  buildJunctionVisibilitySummaries,
} from '../intelligence/trafficVisibility.ts';
import {
  CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
  TRAFFIC_COLOR_SPECS,
  ZERO_OBSERVATIONS_LABEL,
  formatVehicleClassBreakdown,
  resolveSharedJunctionState,
  type CanonicalCameraObservation,
} from '../intelligence/sharedTrafficObservation.ts';
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  CHART_THEME,
  DataSourceBadge,
  DataTableContainer,
  EmptyState,
  KpiCard,
  OperatorSummaryBar,
  PageHeader,
  SectionCard,
  SkeletonBlock,
  StatusBadge,
  StatusIndicator,
  TABLE_HEAD_CLS,
  TABLE_TD_CLS,
  TABLE_TH_CLS,
  TABLE_TR_CLS,
} from '../components/ui/ControlRoomPrimitives.tsx';
import { useToast } from '../components/ui/ToastProvider.tsx';
import { updateSimulationControl } from '../services/api.ts';
import type {
  BhopalNetworkGraph,
  HealthStatus,
  ModuleStatusItem,
  NavSectionId,
  SimulationSnapshot,
} from '../types/traffic.ts';

interface OverviewPageProps {
  network: BhopalNetworkGraph;
  modules: ModuleStatusItem[];
  snapshot: SimulationSnapshot | null;
  onSnapshotUpdate: (snap: SimulationSnapshot) => void;
  historySeries: {
    tick: number;
    avgSpeedKmh: number;
    avgWaitSec: number;
    totalQueued: number;
    totalVehicles: number;
  }[];
  telemetryAgeSec: number;
  isTelemetryStale: boolean;
  health: HealthStatus | null;
  onNavigate: (section: NavSectionId) => void;
  onStartTour?: () => void;
  onStartPresentationMode?: () => void;
  sharedObservation?: CanonicalCameraObservation | null;
  controlledDemoMode?: boolean;
  onToggleControlledDemoMode?: () => void;
  onResetDemoSession?: () => void;
}

const STATUS_BADGE: Record<ModuleStatusItem['status'], { label: string; cls: string }> = {
  implemented: { label: 'Implemented', cls: 'text-[var(--uf-good-fg)]' },
  partial: { label: 'Partial / Exp.', cls: 'text-[var(--uf-warning-fg)]' },
  test_mode: { label: 'Test Mode', cls: 'text-[var(--uf-warning-fg)]' },
  planned: { label: 'Planned', cls: 'text-[var(--uf-text-secondary)]' },
};

export function OverviewPage({
  network,
  modules,
  snapshot,
  onSnapshotUpdate,
  historySeries,
  telemetryAgeSec,
  isTelemetryStale,
  health,
  onNavigate,
  onStartTour,
  onStartPresentationMode,
  sharedObservation = null,
  controlledDemoMode = false,
  onToggleControlledDemoMode,
  onResetDemoSession,
}: OverviewPageProps) {
  const { pushToast } = useToast();
  const [selectedMapNodeId, setSelectedMapNodeId] = useState<string>(
    network.intersections.find((n) => n.id === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID)?.id ??
      network.intersections[6]?.id ??
      network.intersections[0]?.id ??
      'mp-nagar',
  );
  const [simBusy, setSimBusy] = useState(false);
  const [showTracker, setShowTracker] = useState(false);

  const avgCongestionPct = useMemo(() => {
    if (!snapshot) return 0;
    const vals = Object.values(snapshot.signals).map((s) => s.occupancyPct);
    if (vals.length === 0) return 0;
    return Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
  }, [snapshot]);

  const avgQueuePerJunction = useMemo(() => {
    if (!snapshot || network.intersections.length === 0) return '0.0';
    return (snapshot.summary.totalQueued / network.intersections.length).toFixed(1);
  }, [snapshot, network.intersections.length]);

  const junctionSummaries = useMemo(
    () =>
      buildJunctionVisibilitySummaries(network, snapshot, {
        telemetryAgeSec,
        isTelemetryStale,
      }),
    [network, snapshot, telemetryAgeSec, isTelemetryStale],
  );
  const summaryById = useMemo(
    () => new Map(junctionSummaries.map((j) => [j.intersectionId, j])),
    [junctionSummaries],
  );
  const selectedVisibility = summaryById.get(selectedMapNodeId) ?? junctionSummaries[0] ?? null;

  const mpNagarState = useMemo(
    () =>
      resolveSharedJunctionState({
        network,
        intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
        snapshot,
        sharedObservation,
        controlledDemoMode: true,
        isTelemetryStale,
      }),
    [isTelemetryStale, network, sharedObservation, snapshot],
  );
  const mpNagarObs = mpNagarState.usesCameraObservation ? mpNagarState.cameraObservation : null;
  const mpNagarNode = useMemo(
    () => network.intersections.find((n) => n.id === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID) ?? null,
    [network.intersections],
  );
  const mpClassSummary = useMemo(() => {
    if (!mpNagarObs) return '';
    return formatVehicleClassBreakdown(mpNagarObs)
      .filter((c) => c.count > 0)
      .map((c) => `${c.label}: ${c.count}`)
      .join(' · ');
  }, [mpNagarObs]);
  const demoLocationRows = useMemo(() => {
    return [...network.intersections]
      .sort((a, b) => {
        if (a.id === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID) return -1;
        if (b.id === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID) return 1;
        return a.name.localeCompare(b.name);
      })
      .slice(0, 6);
  }, [network.intersections]);

  const topCongested = useMemo(() => {
    return network.intersections
      .map((node) => {
        const sig = snapshot?.signals[node.id];
        const vis = summaryById.get(node.id);
        const queue = vis?.waitingQueueVehicles ?? 0;
        const approaching = vis?.vehiclesOnApproaches ?? 0;
        const occ = vis?.downstreamOccupancyPct ?? 0;
        return { node, sig, vis, queue, approaching, occ };
      })
      .sort((a, b) => b.occ - a.occ || b.queue - a.queue)
      .slice(0, 6);
  }, [network.intersections, snapshot, summaryById]);

  const handleSimAction = async (
    payload: Parameters<typeof updateSimulationControl>[0],
    label: string,
  ) => {
    setSimBusy(true);
    try {
      const updated = await updateSimulationControl(payload);
      onSnapshotUpdate(updated);
      pushToast({ tone: 'success', title: label, detail: `Step ${updated.tick}` });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Simulation control failed',
        detail: err instanceof Error ? err.message : 'Request failed',
      });
    } finally {
      setSimBusy(false);
    }
  };

  if (!snapshot) {
    return (
      <div className="space-y-4">
        <SkeletonBlock className="h-16 w-full" />
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <SkeletonBlock key={i} className="h-28" />
          ))}
        </div>
        <SkeletonBlock className="h-96 w-full" />
      </div>
    );
  }

  const prevPoint = historySeries.length >= 2 ? historySeries[historySeries.length - 2] : null;
  const waitDelta = prevPoint
    ? Math.round((snapshot.summary.avgWaitSec - prevPoint.avgWaitSec) * 10) / 10
    : 0;
  const activeCameraCount = snapshot.predictiveControl?.activeCameraIntersections.length ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Bhopal Traffic Overview"
        description={
          controlledDemoMode
            ? 'Controlled MP Nagar-only demonstration — all other locations start with zero observations awaiting camera data.'
            : 'See traffic speed, waiting times, busy junctions, and system health across Bhopal at a glance.'
        }
        meta={
          controlledDemoMode ? (
            <>
              <StatusIndicator
                tone={mpNagarObs ? 'good' : 'neutral'}
                label={mpNagarObs ? 'MP Nagar camera observed' : 'Awaiting MP Nagar camera data'}
              />
              <span aria-hidden="true">·</span>
              <span className="text-[var(--uf-text-secondary)] font-medium">
                Controlled demo · MP Nagar only
              </span>
              <span aria-hidden="true">·</span>
              <DataSourceBadge source="verified_real" labelOverride="Real road map" />
            </>
          ) : (
            <>
              <StatusIndicator
                tone={snapshot.running ? 'good' : 'warning'}
                label={snapshot.running ? 'Simulation running' : 'Simulation paused'}
              />
              <span aria-hidden="true">·</span>
              <StatusIndicator
                tone={isTelemetryStale ? 'critical' : 'good'}
                label={isTelemetryStale ? 'Updates delayed' : 'Updates connected'}
              />
              <span aria-hidden="true">·</span>
              <DataSourceBadge source="simulation" labelOverride="Simulated traffic" />
              <span aria-hidden="true">·</span>
              <DataSourceBadge source="verified_real" labelOverride="Real road map" />
            </>
          )
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {onResetDemoSession && (
              <button
                type="button"
                onClick={onResetDemoSession}
                title="Clears only the active MP Nagar demo session (never database records or history)"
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
                <Activity className="w-3.5 h-3.5 text-[var(--uf-secondary)]" />
                <span>{controlledDemoMode ? 'Simulation View' : 'Return to Controlled Demo'}</span>
              </button>
            )}
            {onStartTour && (
              <button
                type="button"
                onClick={onStartTour}
                className={BUTTON_SECONDARY}
              >
                <Compass className="w-3.5 h-3.5 text-[var(--uf-secondary)]" />
                <span>Guided tour</span>
              </button>
            )}
            {onStartPresentationMode && (
              <button
                type="button"
                onClick={onStartPresentationMode}
                className={BUTTON_PRIMARY}
              >
                <Presentation className="w-3.5 h-3.5" />
                <span>Presentation Mode</span>
              </button>
            )}
            {!controlledDemoMode && (
              <div
                role="group"
                aria-label="Simulation playback controls"
                className="inline-flex flex-wrap items-center gap-1.5 rounded-md border border-[var(--uf-border)] bg-[var(--uf-card)] p-1"
              >
                <span className="inline-flex items-center gap-1.5 px-2.5 text-[12px] font-medium text-[var(--uf-text-secondary)] tabular-nums">
                  <span
                    aria-hidden="true"
                    className={`w-2 h-2 rounded-full ${
                      snapshot.running ? 'bg-[var(--uf-good)]' : 'bg-[var(--uf-warning)]'
                    }`}
                  />
                  <span>{snapshot.running ? 'Running' : 'Paused'}</span>
                  <span className="opacity-50" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-[var(--uf-text-primary)]">Step {snapshot.tick}</span>
                </span>

                <button
                  type="button"
                  disabled={simBusy}
                  onClick={() =>
                    void handleSimAction(
                      { running: !snapshot.running },
                      snapshot.running ? 'Simulation paused' : 'Simulation resumed',
                    )
                  }
                  className={BUTTON_PRIMARY}
                >
                  {snapshot.running ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{snapshot.running ? 'Pause' : 'Resume'}</span>
                </button>

                <button
                  type="button"
                  disabled={simBusy}
                  onClick={() => void handleSimAction({ action: 'step' }, 'Stepped +1s')}
                  className={BUTTON_SECONDARY}
                >
                  <SkipForward className="w-3.5 h-3.5" />
                  <span>Step +1s</span>
                </button>

                <button
                  type="button"
                  disabled={simBusy}
                  onClick={() =>
                    void handleSimAction(
                      { action: 'reset', seed: 202604 },
                      'Simulation reset to start',
                    )
                  }
                  className={BUTTON_SECONDARY}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              </div>
            )}
          </div>
        }
      />

      {controlledDemoMode ? (
        <OperatorSummaryBar
          tone={mpNagarObs ? 'good' : 'neutral'}
          happening={
            mpNagarObs ? (
              <>
                MP Nagar Zone-II camera recorded <strong>{mpNagarObs.totalCrossings}</strong> crossings ({mpNagarObs.activeTrackedVehicleCount} in frame)
                {mpClassSummary ? ` · ${mpClassSummary}` : ''}. All other {network.intersections.length - 1} locations remain zero awaiting camera data.
              </>
            ) : (
              <>
                <strong>{ZERO_OBSERVATIONS_LABEL}.</strong> No simulated traffic values are shown in Controlled Demo Mode.
              </>
            )
          }
          where={
            mpNagarObs
              ? `${mpNagarNode?.name ?? 'MP Nagar Zone-II (Jyoti)'} · N:${mpNagarObs.directionCounts.N} S:${mpNagarObs.directionCounts.S} E:${mpNagarObs.directionCounts.E} W:${mpNagarObs.directionCounts.W}`
              : 'MP Nagar Zone-II (Jyoti) — sole active camera observation target'
          }
          nextStep={
            <span className="inline-flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onNavigate('cameras')}
                className="font-semibold text-[var(--uf-primary)] underline hover:opacity-80 whitespace-nowrap"
              >
                Open Traffic Cameras
              </button>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => onNavigate('map')}
                className="font-semibold text-[var(--uf-primary)] underline hover:opacity-80 whitespace-nowrap"
              >
                Open Bhopal Map
              </button>
            </span>
          }
        />
      ) : (() => {
        const busyCount = Object.values(snapshot.signals).filter((s) => s.occupancyPct >= 65).length;
        const busiest = topCongested[0];
        const tone = busiest && busiest.occ >= 75 ? 'critical' : busyCount > 0 ? 'warning' : 'good';
        return (
          <OperatorSummaryBar
            tone={tone}
            happening={
              <>
                {busyCount > 0
                  ? `${busyCount} of ${network.intersections.length} junctions are busy. Average speed is ${snapshot.summary.avgSpeedKmh} km/h.`
                  : `Traffic is moving smoothly across all ${network.intersections.length} junctions (${snapshot.summary.avgSpeedKmh} km/h avg).`}{' '}
                <span className="text-[var(--uf-text-secondary)] font-normal">
                  (Practice simulation data — safe mode is active.)
                </span>
              </>
            }
            where={
              busiest ? (
                <>
                  <strong>{busiest.node.name}</strong> ({busiest.occ}% full, {busiest.queue} vehicles waiting)
                </>
              ) : (
                'All junctions clear'
              )
            }
            nextStep={
              <span className="inline-flex flex-wrap items-center gap-2">
                <span>
                  {busiest && busiest.occ >= 75
                    ? 'Check road status or review signal timing.'
                    : 'No urgent action needed. Keep monitoring.'}
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate('network_intel')}
                  className="font-semibold text-[var(--uf-primary)] underline hover:opacity-80 whitespace-nowrap"
                >
                  Open Road Traffic Status
                </button>
              </span>
            }
          />
        );
      })()}

      {/* Safe Mode Advisory Banner (Simulation View only) */}
      {!controlledDemoMode && topCongested[0] && topCongested[0].occ >= 75 && (
        <section
          aria-label="Traffic alert"
          className="rounded-md border border-[var(--uf-advisory-border)]/40 bg-[var(--uf-advisory-bg)] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-[13px] text-[var(--uf-advisory-fg)]"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Megaphone className="w-4 h-4 shrink-0" aria-hidden="true" />
            <p className="min-w-0 leading-snug">
              <strong>Attention needed:</strong> Heavy traffic at{' '}
              <strong>{topCongested[0].node.name}</strong>{' '}
              ({topCongested[0].occ}% full, {topCongested[0].queue} vehicles waiting). Safe Mode is on, so real road lights are not changed from this screen.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('signals')}
            className="font-semibold underline hover:opacity-80 whitespace-nowrap shrink-0"
          >
            Review Signal Control
          </button>
        </section>
      )}

      {/* 4 Executive KPI Cards */}
      {controlledDemoMode ? (
        <section
          aria-label="Controlled demo KPIs"
          className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
        >
          <KpiCard
            label="Accepted Crossings"
            value={mpNagarObs?.totalCrossings ?? 0}
            unit="veh"
            tone={mpNagarObs ? 'good' : 'default'}
            icon={<Car className="w-4 h-4" />}
            subtext={
              mpNagarObs
                ? `MP Nagar Zone-II · ${mpNagarObs.measuredAtIso ? new Date(mpNagarObs.measuredAtIso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'timestamp n/a'}`
                : 'Awaiting MP Nagar camera video'
            }
            dataSource={mpNagarObs ? 'verified_real' : 'unavailable'}
            dataSourceLabel={mpNagarObs ? 'Camera Observed' : 'Awaiting Camera'}
          />

          <KpiCard
            label="Active Tracked"
            value={mpNagarObs?.activeTrackedVehicleCount ?? 0}
            unit="veh"
            tone={mpNagarObs ? 'good' : 'default'}
            icon={<Clock className="w-4 h-4" />}
            subtext={mpNagarObs ? `Est. queue: ${mpNagarObs.estimatedQueueCount} veh` : 'No active tracks yet'}
            dataSource={mpNagarObs ? 'verified_real' : 'unavailable'}
            dataSourceLabel={mpNagarObs ? 'Camera Observed' : 'Awaiting Camera'}
          />

          <KpiCard
            label="Active Locations"
            value={mpNagarObs ? 1 : 0}
            unit={`/ ${network.intersections.length}`}
            tone={mpNagarObs ? 'good' : 'default'}
            icon={<Gauge className="w-4 h-4" />}
            subtext="Only MP Nagar Zone-II receives demo camera data"
            dataSource={mpNagarObs ? 'verified_real' : 'unavailable'}
            dataSourceLabel="Controlled Demo"
          />

          <KpiCard
            label="MP Nagar Status"
            value={mpNagarObs ? mpNagarState.trafficColor.shortLabel : 'Awaiting'}
            tone={
              mpNagarState.trafficColor.key === 'RED'
                ? 'critical'
                : mpNagarState.trafficColor.key === 'ORANGE'
                  ? 'warning'
                  : mpNagarState.trafficColor.key === 'GREEN'
                    ? 'good'
                    : 'default'
            }
            icon={<Radio className="w-4 h-4" />}
            subtext={
              mpNagarObs
                ? mpNagarObs.calibrated
                  ? 'Calibrated local video'
                  : 'Uncalibrated local video (not municipal CCTV)'
                : 'GREY until ≥2 accepted crossings arrive'
            }
            dataSource={mpNagarObs ? 'verified_real' : 'unavailable'}
            dataSourceLabel={mpNagarObs ? mpNagarState.sourceLabel : 'Awaiting Camera'}
          />
        </section>
      ) : (
        <section
          aria-label="Network KPIs"
          className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
        >
          <KpiCard
            label="Average Speed"
            value={snapshot.summary.avgSpeedKmh}
            unit="km/h"
            tone={avgCongestionPct >= 75 ? 'critical' : avgCongestionPct >= 50 ? 'warning' : 'good'}
            icon={<Car className="w-4 h-4" />}
            subtext={`${snapshot.summary.totalVehicles} vehicles on roads`}
            dataSource="simulation"
            dataSourceLabel="Simulated"
          />

          <KpiCard
            label="Average Wait Time"
            value={snapshot.summary.avgWaitSec}
            unit="sec"
            tone={snapshot.summary.avgWaitSec >= 35 ? 'warning' : 'default'}
            icon={<Clock className="w-4 h-4" />}
            subtext={
              waitDelta === 0
                ? `About ${avgQueuePerJunction} vehicles waiting per junction`
                : `${waitDelta > 0 ? '+' : ''}${waitDelta}s vs last step · ${snapshot.summary.totalQueued} waiting`
            }
            dataSource="simulation"
            dataSourceLabel="Simulated"
          />

          <KpiCard
            label="Busy Junctions"
            value={Object.values(snapshot.signals).filter((s) => s.occupancyPct >= 65).length}
            unit={`/ ${network.intersections.length}`}
            tone={
              Object.values(snapshot.signals).some((s) => s.occupancyPct >= 80)
                ? 'critical'
                : avgCongestionPct >= 50
                  ? 'warning'
                  : 'good'
            }
            icon={<Gauge className="w-4 h-4" />}
            subtext={`Average traffic level: ${avgCongestionPct}% full`}
            dataSource="simulation"
            dataSourceLabel="Simulated"
          />

          <KpiCard
            label="System Health"
            value={isTelemetryStale ? 'Delayed' : 'Healthy'}
            tone={isTelemetryStale ? 'critical' : 'good'}
            icon={<Radio className="w-4 h-4" />}
            subtext={`${activeCameraCount} local camera${activeCameraCount === 1 ? '' : 's'} active · updated ${telemetryAgeSec}s ago`}
            dataSource={activeCameraCount > 0 ? 'verified_real' : 'unavailable'}
            dataSourceLabel={
              activeCameraCount > 0 ? 'Local Camera Active' : 'City CCTV Not Connected'
            }
          />
        </section>
      )}

      {/* Network Map Preview + Top Congested Intersections */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        <div className="xl:col-span-8 flex flex-col">
          <OverviewSchematicMap
            network={network}
            snapshot={snapshot}
            selectedIntersectionId={selectedMapNodeId}
            onSelectIntersection={setSelectedMapNodeId}
            junctionSummaries={junctionSummaries}
            selectedSummary={selectedVisibility}
            onInspect={() => onNavigate('intersections')}
            onOpenFullMap={() => onNavigate('map')}
            isTelemetryStale={isTelemetryStale}
            telemetryAgeSec={telemetryAgeSec}
            controlledDemoMode={controlledDemoMode}
            sharedObservation={sharedObservation}
          />
          {selectedMapNodeId === 'mp-nagar' && (
            <div className="mt-3">
              <MpNagarContextCard
                calibrated={Boolean(
                  controlledDemoMode
                    ? mpNagarObs?.calibrated
                    : selectedVisibility?.cameraObservation?.calibrated,
                )}
                compact
              />
            </div>
          )}
        </div>

        <div className="xl:col-span-4 flex flex-col">
          {controlledDemoMode ? (
            <SectionCard
              title="Demonstration Locations"
              subtitle="MP Nagar Zone-II is the sole active camera target; all other locations stay zero."
              right={
                <button
                  type="button"
                  onClick={() => onNavigate('intersections')}
                  className="text-[13px] font-semibold text-[var(--uf-accent-bright)] hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <span>View All {network.intersections.length}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              }
              className="flex-1 flex flex-col"
            >
              <div className="flex items-center justify-between gap-2 px-2.5 pb-2 border-b border-[var(--uf-border)] text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--uf-text-secondary)]">
                <span>Location</span>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="w-16 text-right">Obs.</span>
                  <span className="w-20 text-center">Status</span>
                </div>
              </div>

              <div className="divide-y divide-[var(--uf-border)]/70">
                {demoLocationRows.map((node) => {
                  const isTarget = node.id === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID;
                  const isSelected = selectedMapNodeId === node.id;
                  const activeObs = isTarget ? mpNagarObs : null;
                  const colorSpec = isTarget ? mpNagarState.trafficColor : TRAFFIC_COLOR_SPECS.GREY;
                  return (
                    <button
                      key={node.id}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => setSelectedMapNodeId(node.id)}
                      className={`w-full py-2.5 px-2.5 rounded-md flex items-center justify-between gap-2 text-left transition-colors duration-[120ms] ${
                        isSelected
                          ? 'bg-[var(--uf-raised)] ring-1 ring-[var(--uf-primary)]'
                          : 'hover:bg-[var(--uf-raised)]/60'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-[var(--uf-text-primary)] truncate">
                          {node.name}
                        </div>
                        <div className="text-[11px] text-[var(--uf-text-secondary)] truncate">
                          {isTarget ? 'Active camera target' : 'Zero observations / awaiting camera'}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 font-mono text-xs tabular-nums">
                        <span className="w-16 text-right text-[var(--uf-text-primary)]">
                          {activeObs ? `${activeObs.totalCrossings} x` : '0 obs'}
                        </span>
                        <span
                          className="w-20 text-center rounded-full border px-2 py-0.5 text-[10px] font-semibold"
                          style={{
                            backgroundColor: colorSpec.bgHex,
                            borderColor: colorSpec.borderHex,
                            color: colorSpec.textHex,
                          }}
                        >
                          {activeObs ? colorSpec.shortLabel : 'Awaiting'}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="mt-auto pt-3 border-t border-[var(--uf-border)]/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--uf-text-secondary)]">
                <span>Simulator stays isolated outside demo view.</span>
                <button
                  type="button"
                  onClick={() => onNavigate('signals')}
                  className="text-[var(--uf-accent-bright)] hover:underline font-semibold whitespace-nowrap"
                >
                  Open Signal Control
                </button>
              </div>
            </SectionCard>
          ) : (
            <SectionCard
              title="Busy Junctions"
              subtitle="Ranked by downstream occupancy (%) — waiting vs approaching counts separated"
              right={
                <button
                  type="button"
                  onClick={() => onNavigate('intersections')}
                  className="text-[13px] font-semibold text-[var(--uf-accent-bright)] hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <span>View All {network.intersections.length}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              }
              className="flex-1 flex flex-col"
            >
              <div className="flex items-center justify-between gap-2 px-2.5 pb-2 border-b border-[var(--uf-border)] text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--uf-text-secondary)]">
                <span>Junction / Light</span>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="w-16 text-right">Q / Appr</span>
                  <span className="w-14 text-center">Occ.</span>
                </div>
              </div>

              <div className="divide-y divide-[var(--uf-border)]/70">
                {topCongested.map(({ node, sig, vis, queue, approaching, occ }) => {
                  const isSelected = selectedMapNodeId === node.id;
                  const tone = occ >= 80 ? 'critical' : occ >= 55 ? 'warning' : 'good';
                  const barColor =
                    occ >= 80
                      ? 'bg-[var(--uf-critical)]'
                      : occ >= 55
                        ? 'bg-[var(--uf-warning)]'
                        : 'bg-[var(--uf-secondary)]';

                  return (
                    <button
                      key={node.id}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => setSelectedMapNodeId(node.id)}
                      className={`w-full py-2.5 px-2.5 rounded-md flex flex-col gap-1.5 text-left transition-colors duration-[120ms] ${
                        isSelected
                          ? 'bg-[var(--uf-raised)] ring-1 ring-[var(--uf-primary)]'
                          : 'hover:bg-[var(--uf-raised)]/60'
                      }`}
                    >
                      <div className="w-full flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[13px] font-semibold text-[var(--uf-text-primary)] truncate">
                            {node.name}
                          </div>
                          <div className="text-[11px] text-[var(--uf-text-secondary)] truncate font-mono">
                            {sig ? `${sig.activeAxis} ${sig.phase} (${sig.remainingSeconds}s)` : '—'}
                            {vis?.queueLengthMeters !== null && vis?.queueLengthMeters !== undefined && vis.queueLengthMeters > 0
                              ? ` · ~${vis.queueLengthMeters}m`
                              : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 font-mono text-xs tabular-nums">
                          <span
                            className="w-16 text-right text-[var(--uf-text-primary)]"
                            title="Waiting queue / Vehicles on incoming approaches"
                          >
                            {queue} / {approaching}
                          </span>
                          <StatusBadge tone={tone} className="w-14 justify-center font-mono font-semibold">
                            {occ}%
                          </StatusBadge>
                        </div>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-[var(--uf-bg)] overflow-hidden">
                        <div
                          className={`h-full rounded-full ${barColor}`}
                          style={{ width: `${Math.min(100, Math.max(4, occ))}%` }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="mt-auto pt-3 border-t border-[var(--uf-border)]/70 space-y-1.5 text-[11px] text-[var(--uf-text-secondary)]">
                <p className="text-[10px] text-[var(--uf-text-muted)]">
                  <strong>Note:</strong> Occ. % shows leaving-road PCU load (buses/autos weigh more), which can be high even when few vehicles are stopped in Q.
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>Click to highlight on map</span>
                  <button
                    type="button"
                    onClick={() => onNavigate('signals')}
                    className="text-[var(--uf-accent-bright)] hover:underline font-semibold whitespace-nowrap"
                  >
                    Open Signal Control
                  </button>
                </div>
              </div>
            </SectionCard>
          )}
        </div>
      </div>

      {/* Bottom: Controlled Demo Actions OR Simulated Delay & Queue Trend */}
      {controlledDemoMode ? (
        <SectionCard
          title="Controlled Demonstration Workflow"
          subtitle="Start from zero network observations and populate MP Nagar Zone-II from accepted camera video only."
        >
          <div className="flex flex-wrap items-center justify-between gap-4 text-[13px] text-[var(--uf-text-secondary)]">
            <p className="max-w-2xl leading-relaxed">
              The existing multi-junction Bhopal traffic simulator is preserved but hidden from this view so no synthetic counts appear on the map or KPIs. Switch to <strong>Simulation View</strong> anytime to run the full 14-junction simulator.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {onStartPresentationMode && (
                <button type="button" onClick={onStartPresentationMode} className={BUTTON_PRIMARY}>
                  <Presentation className="w-3.5 h-3.5" />
                  <span>Open Presentation Mode</span>
                </button>
              )}
              <button type="button" onClick={() => onNavigate('cameras')} className={BUTTON_SECONDARY}>
                <span>Open Traffic Cameras</span>
              </button>
              {onToggleControlledDemoMode && (
                <button type="button" onClick={onToggleControlledDemoMode} className={BUTTON_SECONDARY}>
                  <span>Simulation View</span>
                </button>
              )}
            </div>
          </div>
        </SectionCard>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
          <div className="xl:col-span-7">
            <SectionCard
              title="Wait Time & Queue Trend"
              subtitle="Recent simulation steps (simulated wait time and queued vehicle count)"
              right={
                <div className="flex items-center gap-3">
                  <DataSourceBadge source="simulation" labelOverride="Simulation" />
                  <button
                    type="button"
                    onClick={() => onNavigate('analytics')}
                    className="text-[13px] font-semibold text-[var(--uf-accent-bright)] hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <span>Reports &amp; Trends</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              }
            >
              {historySeries.length < 2 ? (
                <EmptyState
                  title="Collecting simulated time-series"
                  description="Run or step the simulation for a few seconds to render queue and delay trends."
                />
              ) : (
                <div className="h-60 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={historySeries} margin={{ top: 8, right: 12, left: 0, bottom: 16 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                      <XAxis
                        dataKey="tick"
                        stroke={CHART_THEME.axisStroke}
                        tick={CHART_THEME.axisTick}
                        label={{ value: 'Simulation step', position: 'insideBottom', offset: -8, fontSize: 11, fill: 'var(--uf-chart-tick)' }}
                      />
                      <YAxis
                        stroke={CHART_THEME.axisStroke}
                        tick={CHART_THEME.axisTick}
                        width={42}
                      />
                      <Tooltip
                        contentStyle={CHART_THEME.tooltipStyle}
                        formatter={(val: unknown, name: unknown) => [
                          String(name).includes('Wait') ? `${val} sec` : `${val} veh`,
                          String(name),
                        ]}
                      />
                      <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                      <Area
                        type="monotone"
                        dataKey="avgWaitSec"
                        name="Avg Wait Time (sec)"
                        stroke={CHART_THEME.colors.blue}
                        fill={CHART_THEME.colors.blue}
                        fillOpacity={0.14}
                        strokeWidth={2}
                      />
                      <Area
                        type="monotone"
                        dataKey="totalQueued"
                        name="Total Queued (veh)"
                        stroke={CHART_THEME.colors.amber}
                        fill={CHART_THEME.colors.amber}
                        fillOpacity={0.1}
                        strokeWidth={2}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </SectionCard>
          </div>

          <div className="xl:col-span-5">
            <SectionCard
              title="Road Status & Active Alerts"
              subtitle={`Signal mode: ${
                snapshot.networkControlMode === 'fixed'
                  ? 'Fixed Timer'
                  : snapshot.networkControlMode === 'adaptive'
                    ? 'Automatic (Queue-Based)'
                    : snapshot.networkControlMode === 'coordinated'
                      ? 'Green Wave'
                      : 'Test Rule'
              } · Queue block protection: ${
                snapshot.spillbackGuardEnabled ? 'ON' : 'OFF'
              }`}
              className="h-full"
            >
              <div className="space-y-3 text-[13px]">
                {snapshot.activeClosures.length === 0 && snapshot.activeEmergencies.length === 0 ? (
                  <div className="rounded-md bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3.5 text-[var(--uf-text-secondary)] flex items-center gap-2.5">
                    <Activity className="w-4 h-4 text-[var(--uf-good)] shrink-0" />
                    <span>All 20 Bhopal road segments open · 0 active simulated emergencies.</span>
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--uf-border)] rounded-md border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)]">
                    {snapshot.activeClosures.map((c) => (
                      <div
                        key={c.segmentId}
                        className="p-2.5 flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <AlertTriangle className="w-4 h-4 text-[var(--uf-warning)] shrink-0" />
                          <div className="truncate">
                            <span className="font-semibold text-[var(--uf-text-primary)]">
                              {network.segments.find((s) => s.id === c.segmentId)?.name ?? c.segmentId}
                            </span>
                            <span className="text-[var(--uf-text-secondary)]"> · {c.severity}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onNavigate('routes')}
                          className="text-[var(--uf-accent-bright)] hover:underline font-semibold shrink-0"
                        >
                          Manage
                        </button>
                      </div>
                    ))}
                    {snapshot.activeEmergencies.map((emg) => (
                      <div
                        key={emg.id}
                        className="p-2.5 flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Siren className="w-4 h-4 text-[var(--uf-critical)] shrink-0" />
                          <div className="truncate font-mono text-[var(--uf-text-primary)]">
                            {emg.unitCode} · ETA {emg.etaSeconds}s (Sim)
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onNavigate('emergency')}
                          className="text-[var(--uf-accent-bright)] hover:underline font-semibold shrink-0"
                        >
                          Inspect
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="rounded-md bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3 flex items-center justify-between gap-2 text-[12px]">
                  <div className="min-w-0">
                    <div className="font-semibold text-[var(--uf-text-primary)]">Traffic Cameras</div>
                    <div className="text-[var(--uf-text-secondary)]">
                      {activeCameraCount > 0
                        ? `${activeCameraCount} local video/webcam feed${activeCameraCount === 1 ? '' : 's'} counting vehicles`
                        : 'Upload a video or use webcam · City CCTV not connected'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('cameras')}
                    className="text-[var(--uf-accent-bright)] hover:underline font-semibold whitespace-nowrap shrink-0"
                  >
                    Open
                  </button>
                </div>
              </div>
            </SectionCard>
          </div>
        </div>
      )}

      {/* Collapsible System Feature List */}
      <SectionCard
        title={`System Feature Checklist (${modules.length} items)`}
        subtitle="Summary of active features and safe-mode items"
        right={
          <button
            type="button"
            aria-expanded={showTracker}
            onClick={() => setShowTracker((p) => !p)}
            className={BUTTON_SECONDARY}
          >
            {showTracker ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            <span>{showTracker ? 'Hide List' : 'Show List'}</span>
          </button>
        }
      >
        {showTracker && (
          <DataTableContainer>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className={TABLE_HEAD_CLS}>
                  <th className={TABLE_TH_CLS}>#</th>
                  <th className={TABLE_TH_CLS}>Capability</th>
                  <th className={TABLE_TH_CLS}>Status</th>
                  <th className={TABLE_TH_CLS}>Notes</th>
                </tr>
              </thead>
              <tbody>
                {modules.map((mod) => {
                  const st = STATUS_BADGE[mod.status];
                  return (
                    <tr key={mod.number} className={TABLE_TR_CLS}>
                      <td className={`${TABLE_TD_CLS} font-mono text-[var(--uf-text-muted)]`}>
                        {String(mod.number).padStart(2, '0')}
                      </td>
                      <td className={`${TABLE_TD_CLS} font-semibold`}>{mod.title}</td>
                      <td className={`${TABLE_TD_CLS} font-mono whitespace-nowrap ${st.cls}`}>
                        {st.label}
                      </td>
                      <td className={`${TABLE_TD_CLS} text-[var(--uf-text-secondary)]`}>
                        {mod.summary}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>
        )}
      </SectionCard>
    </div>
  );
}
