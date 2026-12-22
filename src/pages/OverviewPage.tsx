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
  Map as MapIcon,
  Megaphone,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Siren,
  SkipForward,
} from 'lucide-react';
import { BhopalMap } from '../map/BhopalMap.tsx';
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  CHART_THEME,
  DataTableContainer,
  EmptyState,
  KpiCard,
  PageHeader,
  ProvenanceChip,
  SectionCard,
  SkeletonBlock,
  StatusBadge,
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
}: OverviewPageProps) {
  const { pushToast } = useToast();
  const [selectedMapNodeId, setSelectedMapNodeId] = useState<string>(
    network.intersections[6]?.id ?? network.intersections[0]?.id ?? 'board-office',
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

  const topCongested = useMemo(() => {
    return network.intersections
      .map((node) => {
        const sig = snapshot?.signals[node.id];
        const queue = sig ? sig.queueByAxis.NS + sig.queueByAxis.EW : 0;
        const occ = Math.round(sig?.occupancyPct ?? 0);
        return { node, sig, queue, occ };
      })
      .sort((a, b) => b.occ - a.occ || b.queue - a.queue)
      .slice(0, 6);
  }, [network.intersections, snapshot]);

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
        title="Bhopal Overview Command Center"
        description="Real-time simulated traffic speed, wait times, and congestion hotspots across 14 monitored intersections and 20 road segments."
        meta={
          <>
            <span
              className={`font-mono font-semibold ${
                snapshot.running ? 'text-[var(--uf-good-fg)]' : 'text-[var(--uf-warning-fg)]'
              }`}
            >
              {snapshot.running ? 'SIM RUNNING' : 'SIM PAUSED'}
            </span>
            <span aria-hidden="true">·</span>
            <span
              className={`font-mono ${isTelemetryStale ? 'text-[var(--uf-error-fg)]' : 'text-[var(--uf-good-fg)]'}`}
              title={isTelemetryStale ? 'Telemetry updates delayed or paused' : 'Receiving live updates'}
            >
              {isTelemetryStale ? 'DATA NOT UPDATING' : 'UPDATING LIVE'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-[var(--uf-warning-fg)]">SIMULATED TRAFFIC</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-[var(--uf-text-secondary)]">OSM MAP</span>
            {activeCameraCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-[var(--uf-secondary)]">
                  CAMERA CV ({activeCameraCount})
                </span>
              </>
            )}
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {onStartTour && (
              <button
                type="button"
                onClick={onStartTour}
                className={BUTTON_SECONDARY}
              >
                <Compass className="w-3.5 h-3.5 text-[var(--uf-secondary)]" />
                <span>Take the tour</span>
              </button>
            )}
            <div
              role="group"
              aria-label="Simulation playback controls"
              className="inline-flex flex-wrap items-center gap-1.5 rounded-md border border-[var(--uf-border)] bg-[var(--uf-card)] p-1"
            >
              <span className="inline-flex items-center gap-1.5 px-2.5 text-[12px] font-mono text-[var(--uf-text-secondary)] tabular-nums">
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
                <span className="text-[var(--uf-text-primary)]">Tick #{snapshot.tick}</span>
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
                <span>{snapshot.running ? 'Pause Simulation' : 'Resume Simulation'}</span>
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
                    'Simulation reset (Seed 202604)',
                  )
                }
                className={BUTTON_SECONDARY}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
            </div>
          </div>
        }
      />

      {/* Stitch Government Portal Warning-Container Advisory Banner */}
      {topCongested[0] && (
        <section
          aria-label="Network advisory"
          className="rounded-md border border-[var(--uf-advisory-border)]/40 bg-[var(--uf-advisory-bg)] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-[13px] text-[var(--uf-advisory-fg)]"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Megaphone className="w-4 h-4 shrink-0" aria-hidden="true" />
            <p className="min-w-0 leading-snug">
              <strong>Network Advisory:</strong> Shadow Mode is active — recommendations do not operate roadside lights. Highest pressure at{' '}
              <strong>{topCongested[0].node.name}</strong>{' '}
              ({topCongested[0].occ}% occupancy, {topCongested[0].queue} queued vehicles).{' '}
              {topCongested[0].occ >= 75
                ? 'Review adaptive green split or corridor wave.'
                : 'Flow remains within nominal bounds.'}
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <span className="font-mono text-[11px] font-semibold uppercase">Simulated</span>
            <button
              type="button"
              onClick={() => onNavigate('network_intel')}
              className="font-semibold underline hover:opacity-80 whitespace-nowrap"
            >
              Open Forecasts
            </button>
          </div>
        </section>
      )}

      {/* 4 Executive KPI Cards */}
      <section
        aria-label="Network KPIs"
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
      >
        <KpiCard
          label="Average Traffic Speed"
          value={snapshot.summary.avgSpeedKmh}
          unit="km/h"
          tone={avgCongestionPct >= 75 ? 'critical' : avgCongestionPct >= 50 ? 'warning' : 'good'}
          icon={<Car className="w-4 h-4" />}
          subtext={`${snapshot.summary.totalVehicles} active vehicles · ${snapshot.summary.completedTrips} trips completed`}
        />

        <KpiCard
          label="Average Delay"
          value={snapshot.summary.avgWaitSec}
          unit="sec"
          tone={snapshot.summary.avgWaitSec >= 35 ? 'warning' : 'default'}
          icon={<Clock className="w-4 h-4" />}
          subtext={
            waitDelta === 0
              ? `Avg queue ${avgQueuePerJunction} veh/junction`
              : `${waitDelta > 0 ? '+' : ''}${waitDelta}s vs previous · ${snapshot.summary.totalQueued} queued`
          }
        />

        <KpiCard
          label="Congested Junctions"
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
          subtext={`Avg congestion ${avgCongestionPct}% · ${snapshot.summary.spillbackIntersections} spillback risk`}
        />

        <KpiCard
          label="System & Camera Health"
          value={isTelemetryStale ? 'Delayed' : 'Healthy'}
          tone={isTelemetryStale ? 'critical' : 'good'}
          icon={<Radio className="w-4 h-4" />}
          subtext={`${activeCameraCount} video camera${activeCameraCount === 1 ? '' : 's'} active · ${telemetryAgeSec}s ago · DB ${health?.databaseStatus ?? 'ok'}`}
        />
      </section>

      {/* Network Map Preview + Top Congested Intersections */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        <div className="xl:col-span-7 flex flex-col">
          <SectionCard
            title="Live Network Map Preview"
            subtitle="OSM Basemap with simulated junction queues — click any junction to inspect or open full map."
            right={
              <div className="flex items-center gap-2">
                <ProvenanceChip kind="SIMULATED" />
                <button
                  type="button"
                  onClick={() => onNavigate('map')}
                  className={BUTTON_SECONDARY}
                >
                  <MapIcon className="w-3.5 h-3.5 text-[var(--uf-secondary)]" />
                  <span>Open Full Map</span>
                </button>
              </div>
            }
            className="flex-1 flex flex-col"
          >
            <BhopalMap
              network={network}
              snapshot={snapshot}
              selectedIntersectionId={selectedMapNodeId}
              onSelectIntersection={setSelectedMapNodeId}
              heightClass="h-[420px] md:h-[460px]"
            />
          </SectionCard>
        </div>

        <div className="xl:col-span-5 flex flex-col">
          <SectionCard
            title="Busy Junctions"
            subtitle="Ranked by simulated occupancy % and queued vehicles"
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
            <div className="flex items-center justify-between gap-3 px-2.5 pb-2 border-b border-[var(--uf-border)] text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--uf-text-secondary)]">
              <span>Junction / Signal State</span>
              <div className="flex items-center gap-3 shrink-0">
                <span className="w-16 text-right">Queue</span>
                <span className="w-14 text-center">Occ</span>
              </div>
            </div>

            <div className="divide-y divide-[var(--uf-border)]/70">
              {topCongested.map(({ node, sig, queue, occ }) => {
                const isSelected = selectedMapNodeId === node.id;
                const tone = occ >= 75 ? 'critical' : occ >= 50 ? 'warning' : 'good';
                const barColor =
                  occ >= 75
                    ? 'bg-[var(--uf-critical)]'
                    : occ >= 50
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
                    <div className="w-full flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-[var(--uf-text-primary)] truncate">
                          {node.name}
                        </div>
                        <div className="text-[11px] text-[var(--uf-text-secondary)] truncate font-mono">
                          {node.corridor} ·{' '}
                          {sig ? `${sig.activeAxis} ${sig.phase} (${sig.remainingSeconds}s)` : '—'}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0 font-mono text-xs tabular-nums">
                        <span className="w-16 text-right text-[var(--uf-text-primary)]">
                          {queue} veh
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

            <div className="mt-auto pt-3 border-t border-[var(--uf-border)]/70 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--uf-text-secondary)]">
              <span>Select any junction to highlight on map</span>
              <button
                type="button"
                onClick={() => onNavigate('signals')}
                className="text-[var(--uf-accent-bright)] hover:underline font-semibold whitespace-nowrap"
              >
                Inspect in Signal Control
              </button>
            </div>
          </SectionCard>
        </div>
      </div>

      {/* Bottom: Simulated Delay & Queue Trend + Closures & Emergencies */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        <div className="xl:col-span-7">
          <SectionCard
            title="Wait Time & Queue Trend"
            subtitle="Recent simulation steps (simulated wait time and queued vehicle count)"
            right={
              <div className="flex items-center gap-2">
                <ProvenanceChip kind="SIMULATED" />
                <button
                  type="button"
                  onClick={() => onNavigate('analytics')}
                  className="text-[13px] font-semibold text-[var(--uf-accent-bright)] hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <span>Executive Analytics</span>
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
              <div className="h-56 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={historySeries}>
                    <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                    <XAxis dataKey="tick" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                    <YAxis stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                    <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Area
                      type="monotone"
                      dataKey="avgWaitSec"
                      name="Wait Time (s, Sim)"
                      stroke={CHART_THEME.colors.blue}
                      fill={CHART_THEME.colors.blue}
                      fillOpacity={0.14}
                      strokeWidth={2}
                    />
                    <Area
                      type="monotone"
                      dataKey="totalQueued"
                      name="Queued Vehicles (Sim)"
                      stroke={CHART_THEME.colors.cyan}
                      fill={CHART_THEME.colors.cyan}
                      fillOpacity={0.12}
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
            subtitle={`Signal mode: ${snapshot.networkControlMode.replace(/_/g, ' ')} · Spillback protection: ${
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
                            {c.segmentId}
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

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--uf-border)]/70 text-[12px] text-[var(--uf-text-secondary)]">
                <span>Check camera feeds or uploaded traffic video:</span>
                <button
                  type="button"
                  onClick={() => onNavigate('cameras')}
                  className="text-[var(--uf-accent-bright)] hover:underline font-semibold whitespace-nowrap"
                >
                  Check Cameras
                </button>
              </div>
            </div>
          </SectionCard>
        </div>
      </div>

      {/* Collapsible Module Implementation Registry */}
      <SectionCard
        title={`Capability Status Tracker (${modules.length} modules)`}
        subtitle="Audit registry tracking verified capabilities vs hardware-gated test modes"
        right={
          <button
            type="button"
            aria-expanded={showTracker}
            onClick={() => setShowTracker((p) => !p)}
            className={BUTTON_SECONDARY}
          >
            {showTracker ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            <span>{showTracker ? 'Hide Matrix' : 'Expand Matrix'}</span>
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
