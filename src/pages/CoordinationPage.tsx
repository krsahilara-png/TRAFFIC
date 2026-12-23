import { useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  RefreshCw,
  Save,
  ShieldCheck,
  Siren,
  Waves,
  WifiOff,
} from 'lucide-react';
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  CollapsibleDetails,
  DataTableContainer,
  EmptyState,
  KpiCard,
  NoticeBanner,
  OperatorSummaryBar,
  PageHeader,
  ProvenanceChip,
  SectionCard,
  SELECT_CLS,
  StatusBadge,
  TABLE_HEAD_CLS,
  TABLE_TD_CLS,
  TABLE_TH_CLS,
  TABLE_TR_CLS,
} from '../components/ui/ControlRoomPrimitives.tsx';
import { useToast } from '../components/ui/ToastProvider.tsx';
import {
  persistCoordinationPlan,
  persistCorridorOptimization,
  persistEmergencyCorridorPlan,
  persistNetworkSnapshot,
  setCooperativeModeApi,
  updateNeighborFaultApi,
} from '../services/api.ts';
import type {
  CoordinationPlanRecord,
  CorridorGreenWavePlan,
  CorridorOptimizationRecord,
  EmergencyCorridorPlan,
  EmergencyCorridorPlanRecord,
  NetworkStateSnapshotRecord,
} from '../coordination/types.ts';
import type {
  BhopalNetworkGraph,
  NavSectionId,
  SimulationSnapshot,
} from '../types/traffic.ts';

interface CoordinationPageProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  onSnapshotUpdate: (snap: SimulationSnapshot) => void;
  user: User | null;
  savedPlans: CoordinationPlanRecord[];
  savedCorridorOpts: CorridorOptimizationRecord[];
  savedNetworkSnapshots: NetworkStateSnapshotRecord[];
  savedEmergencyPlans: EmergencyCorridorPlanRecord[];
  onRefreshDb: () => Promise<void>;
  onNavigate: (section: NavSectionId) => void;
}

export function CoordinationPage({
  network,
  snapshot,
  onSnapshotUpdate,
  user,
  savedPlans,
  savedCorridorOpts,
  savedNetworkSnapshots,
  savedEmergencyPlans,
  onRefreshDb,
  onNavigate,
}: CoordinationPageProps) {
  const { pushToast } = useToast();
  const [busyMode, setBusyMode] = useState(false);
  const [faultTargetId, setFaultTargetId] = useState('board-office');
  const [faultStatus, setFaultStatus] = useState<'stale' | 'disconnected'>('stale');
  const [busyFault, setBusyFault] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [selectedCorridorId, setSelectedCorridorId] = useState<string>('');

  const coord = snapshot?.cityWideCoordination;

  const activeCorridorPlan = useMemo(() => {
    if (!coord || coord.corridorPlans.length === 0) return null;
    return (
      coord.corridorPlans.find((c) => c.corridorId === selectedCorridorId) ?? coord.corridorPlans[0]
    );
  }, [coord, selectedCorridorId]);

  const nameOf = (id: string) =>
    network.intersections.find((n) => n.id === id)?.name ?? id;

  const handleToggleCooperative = async () => {
    if (!coord) return;
    setBusyMode(true);
    try {
      const res = await setCooperativeModeApi(!coord.cooperativeModeEnabled);
      onSnapshotUpdate(res.snapshot);
      pushToast({
        tone: 'success',
        title: res.cooperativeModeEnabled
          ? 'Cooperative coordination enabled'
          : 'Reverted to individual adaptive fallback',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to toggle cooperative mode',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusyMode(false);
    }
  };

  const handleInjectFault = async () => {
    setBusyFault(true);
    try {
      const res = await updateNeighborFaultApi({
        action: 'inject',
        intersectionId: faultTargetId,
        status: faultStatus,
        ageSec: faultStatus === 'stale' ? 42 : 95,
        reason:
          faultStatus === 'stale'
            ? 'Simulated telemetry staleness (>25s) for resilience verification'
            : 'Simulated fiber/backhaul disconnect for safe fallback verification',
      });
      onSnapshotUpdate(res.snapshot);
      pushToast({
        tone: 'info',
        title: `Injected ${faultStatus} fault at ${nameOf(faultTargetId)}`,
        detail: 'Affected corridors revert safely to individual adaptive control.',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to inject neighbor fault',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusyFault(false);
    }
  };

  const handleClearFaults = async () => {
    setBusyFault(true);
    try {
      const res = await updateNeighborFaultApi({ action: 'clear' });
      onSnapshotUpdate(res.snapshot);
      pushToast({
        tone: 'success',
        title: 'Cleared all injected neighbor link faults',
        detail: 'Fresh neighbor state exchange resumed.',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to clear neighbor faults',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusyFault(false);
    }
  };

  const handleSaveNetworkSnapshot = async () => {
    if (!coord || !user) return;
    setSavingKey('snapshot');
    try {
      await persistNetworkSnapshot({
        tick: coord.tick,
        overallStatus: coord.overallStatus,
        networkRiskLevel: coord.congestionPropagation.networkRiskLevel,
        networkRiskScore: coord.congestionPropagation.networkRiskScore,
        spatialImbalancePct: coord.regionalBalance.spatialImbalanceIndexPct,
        propagatingEdgeCount: coord.congestionPropagation.propagatingEdgeCount,
        activeClosures:
          coord.congestionPropagation.activeDisruptions.fullClosures +
          coord.congestionPropagation.activeDisruptions.partialClosures,
        activeEmergencies: coord.congestionPropagation.activeDisruptions.activeEmergencies,
        summaryPayload: {
          connectedIntersections: coord.connectedIntersectionCount,
          freshLinks: coord.freshNeighborLinksCount,
          staleOrDisconnectedLinks: coord.staleOrDisconnectedLinksCount,
          activeBottlenecks: coord.congestionPropagation.activeBottlenecks.length,
          highCongestionZones: coord.regionalBalance.highCongestionZoneIds,
        },
        recordedAtIso: coord.timestampIso,
      });
      await onRefreshDb();
      pushToast({
        tone: 'success',
        title: 'Network state snapshot archived to Cloud SQL',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to persist network snapshot',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingKey(null);
    }
  };

  const handleSaveCoordinationPlan = async () => {
    if (!coord || !user) return;
    setSavingKey('plan');
    try {
      const latestExp = coord.latestExplanations[0];
      await persistCoordinationPlan({
        name: `Bhopal Cooperative Plan (Tick ${coord.tick})`,
        overallStatus: coord.overallStatus,
        participatingIntersections: Object.keys(coord.nodeStates),
        corridorCount: coord.corridorPlans.length,
        confidence: latestExp?.confidence ?? 0.72,
        uncertaintyPct: latestExp?.uncertaintyPct ?? 18,
        safetyConstraints: latestExp?.activeSafetyConstraints ?? [
          'GREEN -> YELLOW (3s) -> ALL_RED (2s)',
          'Pedestrian green bounds 15s-55s',
          'Spillback gate >=80%',
        ],
        planPayload: {
          corridorSummary: coord.corridorPlans.map((c) => ({
            corridorId: c.corridorId,
            sharedCycleSec: c.sharedCycleSec,
            dominantDirection: c.dominantDirection,
            status: c.status,
            progressionIndexPct: c.effectiveness.progressionIndexPct,
          })),
          explanationSummary: latestExp?.selectedPlanSummary ?? 'Active multi-intersection plan',
        },
        recordedAtIso: coord.timestampIso,
      });
      await onRefreshDb();
      pushToast({
        tone: 'success',
        title: 'Cooperative coordination plan archived to Cloud SQL',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to persist coordination plan',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingKey(null);
    }
  };

  const handleSaveCorridorOpt = async (plan: CorridorGreenWavePlan) => {
    if (!user) return;
    setSavingKey(`corridor-${plan.corridorId}`);
    try {
      await persistCorridorOptimization({
        corridorId: plan.corridorId,
        corridorName: plan.corridorName,
        dominantDirection: plan.dominantDirection,
        sharedCycleSec: plan.sharedCycleSec,
        status: plan.status,
        progressionIndexPct: plan.effectiveness.progressionIndexPct,
        corridorTravelSec: plan.effectiveness.corridorEstimatedTravelSec,
        fallbackToIndividual: plan.fallbackToIndividual,
        signalTimings: plan.signalTimings.map((t) => ({ ...t })),
        recordedAtIso: plan.computedAtIso,
      });
      await onRefreshDb();
      pushToast({
        tone: 'success',
        title: `Corridor "${plan.corridorName}" saved to Cloud SQL`,
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to persist corridor optimization',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingKey(null);
    }
  };

  const handleSaveEmergencyPlan = async (plan: EmergencyCorridorPlan) => {
    if (!user) return;
    setSavingKey(`emg-${plan.corridorId}`);
    try {
      await persistEmergencyCorridorPlan({
        unitCode: plan.unitCode,
        vehicleType: plan.vehicleType,
        originId: plan.originId,
        destinationId: plan.destinationId,
        replanned: plan.replannedDueToDisruption,
        conflictsResolvedCount: plan.conflictsResolved.length,
        totalRemainingEtaSec: plan.totalRemainingEtaSec,
        safetyVerified: plan.safetyVerified,
        scheduleSteps: plan.scheduleSteps.map((s) => ({ ...s })),
        recordedAtIso: plan.updatedAtIso,
      });
      await onRefreshDb();
      pushToast({
        tone: 'success',
        title: `Emergency corridor plan (${plan.unitCode}) saved to Cloud SQL`,
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to persist emergency plan',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingKey(null);
    }
  };

  const riskColor = (level: string) => {
    if (level === 'critical') return 'text-[var(--uf-error-fg)]';
    if (level === 'high') return 'text-[var(--uf-warning-fg)]';
    if (level === 'moderate') return 'text-[var(--uf-info-fg)]';
    return 'text-[var(--uf-good-fg)]';
  };

  const statusColor = (status: string) => {
    if (status === 'coordinated_active') return 'text-[var(--uf-good-fg)]';
    if (status === 'degraded_partial') return 'text-[var(--uf-warning-fg)]';
    return 'text-[var(--uf-error-fg)]';
  };

  if (!coord) {
    return (
      <EmptyState
        title="Initializing multi-intersection coordination snapshot"
        description="Waiting for the next simulation telemetry frame from /ws/traffic."
      />
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        meta={
          <>
            <span>Bhopal Main Roads</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">Step {coord.tick}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {coord.connectedIntersectionCount} Junctions · {coord.corridorPlans.length} Roads
            </span>
          </>
        }
        title="Corridor Flow"
        description="See how traffic lights along Bhopal's main roads work together to keep vehicles moving smoothly and stop jams from spreading."
        badges={
          <>
            <ProvenanceChip kind="SIMULATED" labelOverride="Practice Data" />
            <ProvenanceChip kind="SHADOW" labelOverride="Safe Mode" />
          </>
        }
        actions={
          <>
            <button
              type="button"
              disabled={busyMode}
              onClick={handleToggleCooperative}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap disabled:opacity-50 ${
                coord.cooperativeModeEnabled
                  ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[var(--uf-good-fg)] hover:bg-[#22C55E]/15'
                  : 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[var(--uf-warning-fg)] hover:bg-[#F59E0B]/15'
              }`}
            >
              <ShieldCheck className="w-4 h-4" />
              <span>
                {coord.cooperativeModeEnabled
                  ? 'Sync Nearby Signals: ON'
                  : 'Single-Junction Mode'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('emergency')}
              className={BUTTON_SECONDARY}
            >
              <Siren className="w-3.5 h-3.5 text-[var(--uf-error-fg)]" />
              <span>Emergency Route</span>
            </button>

            {user && (
              <>
                <button
                  type="button"
                  disabled={savingKey !== null}
                  onClick={handleSaveCoordinationPlan}
                  className={BUTTON_PRIMARY}
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingKey === 'plan' ? 'Saving...' : 'Save Plan'}</span>
                </button>
                <button
                  type="button"
                  disabled={savingKey !== null}
                  onClick={handleSaveNetworkSnapshot}
                  className={BUTTON_SECONDARY}
                >
                  <Save className="w-3.5 h-3.5 text-[var(--uf-good-fg)]" />
                  <span>{savingKey === 'snapshot' ? 'Saving...' : 'Save Snapshot'}</span>
                </button>
              </>
            )}
          </>
        }
      />

      <OperatorSummaryBar
        tone={
          coord.congestionPropagation.networkRiskLevel === 'critical'
            ? 'critical'
            : coord.congestionPropagation.networkRiskLevel === 'high' || coord.overallStatus !== 'coordinated_active'
              ? 'warning'
              : 'good'
        }
        happening={
          coord.cooperativeModeEnabled
            ? `${coord.corridorPlans.filter((c) => !c.fallbackToIndividual).length} of ${coord.corridorPlans.length} main roads are syncing green lights together.`
            : 'Signals are running independently at each junction (sync is paused).'
        }
        where={
          coord.congestionPropagation.activeBottlenecks.length > 0
            ? `${coord.congestionPropagation.activeBottlenecks.length} busy pinch point(s) flagged; jam spread risk is ${coord.congestionPropagation.networkRiskLevel}.`
            : 'No severe jam spread risk across monitored Bhopal roads.'
        }
        nextStep={
          coord.staleOrDisconnectedLinksCount > 0
            ? 'Check degraded junction links below; affected roads fall back safely on their own.'
            : 'Select a main road below to review its green-light timing window.'
        }
      />

      {/* Top KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <KpiCard
          label="Sync Status"
          value={coord.overallStatus === 'coordinated_active' ? 'Active' : coord.overallStatus === 'degraded_partial' ? 'Partial' : 'Fallback'}
          subtext={`${coord.freshNeighborLinksCount} healthy / ${coord.staleOrDisconnectedLinksCount} delayed`}
          tone={
            coord.overallStatus === 'coordinated_active'
              ? 'good'
              : coord.overallStatus === 'degraded_partial'
                ? 'warning'
                : 'critical'
          }
        />
        <KpiCard
          label="Jam Spread Risk"
          value={`${coord.congestionPropagation.networkRiskLevel.toUpperCase()} (${coord.congestionPropagation.networkRiskScore})`}
          subtext={`${coord.congestionPropagation.propagatingEdgeCount} roads building up · ${coord.congestionPropagation.activeBottlenecks.length} bottlenecks`}
          tone={
            coord.congestionPropagation.networkRiskLevel === 'critical'
              ? 'critical'
              : coord.congestionPropagation.networkRiskLevel === 'high'
                ? 'warning'
                : coord.congestionPropagation.networkRiskLevel === 'moderate'
                  ? 'info'
                  : 'good'
          }
        />
        <KpiCard
          label="Area Balance"
          value={`${coord.regionalBalance.networkDemandUtilizationPct}% load`}
          subtext={`Difference across zones: ${coord.regionalBalance.spatialImbalanceIndexPct}%`}
          tone="accent"
        />
        <KpiCard
          label="Synced Roads"
          value={`${coord.corridorPlans.filter((c) => !c.fallbackToIndividual).length} / ${coord.corridorPlans.length}`}
          subtext={`Avg green-wave fit: ${Math.round(
            coord.corridorPlans.reduce((s, c) => s + c.effectiveness.progressionIndexPct, 0) /
              Math.max(1, coord.corridorPlans.length),
          )}%`}
          tone="good"
        />
        <KpiCard
          label="Safety Limits"
          value={coord.safetyInvariantsVerified ? 'OK (0 issues)' : `${coord.activeSafetyViolations} issue(s)`}
          subtext="3s Yellow · 2s All-Red · 15–55s Green"
          tone={coord.safetyInvariantsVerified ? 'good' : 'critical'}
        />
      </div>

      {/* Interactive Time-Space / Green-Wave Band Inspector */}
      {activeCorridorPlan && (
        <SectionCard
          title={
            <span className="flex items-center gap-2">
              <Waves className="w-4 h-4 text-[var(--uf-accent-bright)]" />
              <span>Corridor Green-Wave Progression Diagram ({coord.corridorPlans.length} Bhopal Arterials)</span>
            </span>
          }
          subtitle="Select a corridor to inspect progression offset bands, arrival windows, and spillback capacity gating."
          right={
            user && (
              <button
                type="button"
                disabled={savingKey !== null}
                onClick={() => void handleSaveCorridorOpt(activeCorridorPlan)}
                className={BUTTON_SECONDARY}
              >
                <Save className="w-3.5 h-3.5 text-[var(--uf-good-fg)]" />
                <span>Save Active Corridor</span>
              </button>
            )
          }
        >
          {/* Corridor selector */}
          <div className="flex flex-wrap gap-2">
            {coord.corridorPlans.map((plan) => {
              const selected = plan.corridorId === activeCorridorPlan.corridorId;
              return (
                <button
                  key={plan.corridorId}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setSelectedCorridorId(plan.corridorId)}
                  className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                    selected
                      ? 'border-[var(--uf-accent-bright)] bg-[var(--uf-raised)] text-[var(--uf-text-primary)]'
                      : 'border-[var(--uf-border)] bg-[var(--uf-bg)] text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)]'
                  }`}
                >
                  {plan.corridorName}{' '}
                  <span className="font-mono text-[10px] text-[var(--uf-accent-bright)] ml-1">
                    {plan.effectiveness.progressionIndexPct}%
                  </span>
                </button>
              );
            })}
          </div>

          {/* Time-Space Progression Strip for Selected Corridor */}
          <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="font-semibold text-[var(--uf-text-primary)]">{activeCorridorPlan.corridorName}</div>
              <div className="font-mono text-[11px] text-[var(--uf-text-secondary)]">
                Cycle {activeCorridorPlan.sharedCycleSec}s · Dir:{' '}
                <span className="text-[var(--uf-accent-bright)] uppercase">{activeCorridorPlan.dominantDirection}</span> ·{' '}
                Travel {activeCorridorPlan.effectiveness.corridorEstimatedTravelSec}s (Free{' '}
                {activeCorridorPlan.effectiveness.corridorFreeFlowSec}s) · Conf{' '}
                {Math.round(activeCorridorPlan.confidence * 100)}% (±{activeCorridorPlan.uncertaintyPct}%)
              </div>
            </div>

            <div className="space-y-2">
              {activeCorridorPlan.signalTimings.map((st) => {
                const startPct = Math.min(
                  80,
                  Math.round((st.offsetSeconds / Math.max(1, activeCorridorPlan.sharedCycleSec)) * 100),
                );
                const widthPct = Math.max(
                  14,
                  Math.min(
                    100 - startPct,
                    Math.round((st.recommendedGreenSec / Math.max(1, activeCorridorPlan.sharedCycleSec)) * 100),
                  ),
                );
                return (
                  <div key={st.intersectionId} className="grid grid-cols-12 items-center gap-2 text-[11px]">
                    <div className="col-span-4 sm:col-span-3 truncate text-[var(--uf-text-primary)] font-medium">
                      {st.intersectionName}
                    </div>
                    <div className="col-span-6 sm:col-span-7 h-5 rounded bg-[var(--uf-card)] border border-[var(--uf-border)] relative overflow-hidden">
                      <div
                        style={{ left: `${startPct}%`, width: `${widthPct}%` }}
                        className="absolute top-0.5 bottom-0.5 rounded bg-[#22C55E]/35 border border-[#22C55E]/70 flex items-center justify-center font-mono text-[10px] text-[var(--uf-text-primary)]"
                      >
                        +{st.offsetSeconds}s · {st.recommendedGreenSec}s
                      </div>
                    </div>
                    <div
                      className={`col-span-2 text-right font-mono tabular-nums ${
                        st.downstreamCapacityPct <= 25 ? 'text-[var(--uf-error-fg)]' : 'text-[var(--uf-text-secondary)]'
                      }`}
                    >
                      Cap {st.downstreamCapacityPct}%
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* All 5 Corridor Cards */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {coord.corridorPlans.map((plan) => (
              <div
                key={plan.corridorId}
                className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-4 space-y-3 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold text-[var(--uf-text-primary)]">{plan.corridorName}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-[var(--uf-text-secondary)]">
                      Cycle {plan.sharedCycleSec}s · Dir:{' '}
                      <span className="text-[var(--uf-accent-bright)] capitalize">{plan.dominantDirection}</span> ·{' '}
                      <span className={statusColor(plan.status)}>
                        {plan.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                  </div>
                  {user && (
                    <button
                      type="button"
                      disabled={savingKey !== null}
                      onClick={() => void handleSaveCorridorOpt(plan)}
                      className={BUTTON_SECONDARY}
                    >
                      <Save className="w-3.5 h-3.5 text-[var(--uf-good-fg)]" />
                      <span>Save</span>
                    </button>
                  )}
                </div>

                {plan.fallbackToIndividual && plan.fallbackReason && (
                  <NoticeBanner tone="warning">
                    Fallback Active: {plan.fallbackReason}
                  </NoticeBanner>
                )}

                <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
                  <div className="rounded bg-[var(--uf-card)] border border-[var(--uf-border)] p-2">
                    <div className="font-sans text-[var(--uf-text-secondary)]">Progression</div>
                    <div className="text-[var(--uf-good-fg)] font-semibold mt-0.5">
                      {plan.effectiveness.progressionIndexPct}%
                    </div>
                  </div>
                  <div className="rounded bg-[var(--uf-card)] border border-[var(--uf-border)] p-2">
                    <div className="font-sans text-[var(--uf-text-secondary)]">Travel / Free</div>
                    <div className="text-[var(--uf-text-primary)] font-semibold mt-0.5">
                      {plan.effectiveness.corridorEstimatedTravelSec}s /{' '}
                      {plan.effectiveness.corridorFreeFlowSec}s
                    </div>
                  </div>
                  <div className="rounded bg-[var(--uf-card)] border border-[var(--uf-border)] p-2">
                    <div className="font-sans text-[var(--uf-text-secondary)]">Confidence</div>
                    <div className="text-[var(--uf-accent-bright)] font-semibold mt-0.5">
                      {Math.round(plan.confidence * 100)}% (±{plan.uncertaintyPct}%)
                    </div>
                  </div>
                </div>

                <DataTableContainer>
                  <table className="w-full text-left border-collapse text-[11px] font-mono">
                    <thead className={TABLE_HEAD_CLS}>
                      <tr>
                        <th className={TABLE_TH_CLS}>Junction</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Offset</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Rec Green</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Recv Cap</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Queue</th>
                      </tr>
                    </thead>
                    <tbody>
                      {plan.signalTimings.map((st) => (
                        <tr key={st.intersectionId} className={TABLE_TR_CLS}>
                          <td className={`${TABLE_TD_CLS} font-sans truncate max-w-[140px]`}>
                            {st.intersectionName}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right tabular-nums text-[var(--uf-accent)]`}>
                            +{st.offsetSeconds}s
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right tabular-nums`}>
                            {st.recommendedGreenSec}s ({st.corridorAxis})
                            {st.cappedBySafetyOrCapacity && (
                              <span className="text-[var(--uf-warning-fg)] ml-1" title="Capacity/safety capped">
                                *
                              </span>
                            )}
                          </td>
                          <td
                            className={`${TABLE_TD_CLS} text-right tabular-nums ${
                              st.downstreamCapacityPct <= 25 ? 'text-[var(--uf-error-fg)]' : 'text-[var(--uf-text-secondary)]'
                            }`}
                          >
                            {st.downstreamCapacityPct}%
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right tabular-nums text-[var(--uf-text-secondary)]`}>
                            {st.localQueue}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableContainer>

                {plan.arrivalWindows.length > 0 && (
                  <div className="pt-1.5 border-t border-[var(--uf-border)] space-y-1 text-[11px] text-[var(--uf-text-secondary)]">
                    <div className="font-medium text-[var(--uf-text-primary)]">
                      Arrival Windows (Earliest–Expected–Latest):
                    </div>
                    {plan.arrivalWindows.map((w) => (
                      <div
                        key={`${w.fromIntersectionId}-${w.toIntersectionId}`}
                        className="font-mono tabular-nums flex justify-between gap-2"
                      >
                        <span className="font-sans truncate">
                          {nameOf(w.fromIntersectionId)} → {nameOf(w.toIntersectionId)}
                        </span>
                        <span className="text-[var(--uf-accent)] shrink-0">
                          [{w.earliestArrivalSec}s–{w.expectedArrivalSec}s–{w.latestArrivalSec}s] (±
                          {w.uncertaintySec}s)
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </SectionCard>
      )}

      {/* Neighbor Fault Resilience Tester */}
      <CollapsibleDetails
        title="Connection Fallback Test (Advanced)"
        subtitle="Simulate a delayed or offline junction link to check safe fallback behavior"
        defaultOpen={false}
      >
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <WifiOff className="w-4 h-4 text-[var(--uf-warning-fg)] shrink-0" />
          <select
            value={faultTargetId}
            onChange={(e) => setFaultTargetId(e.target.value)}
            className={`${SELECT_CLS} w-auto min-w-[200px]`}
          >
            {network.intersections.map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}
              </option>
            ))}
          </select>

          <select
            value={faultStatus}
            onChange={(e) => setFaultStatus(e.target.value as 'stale' | 'disconnected')}
            className={`${SELECT_CLS} w-auto min-w-[180px]`}
          >
            <option value="stale">Delayed Signal Data (&gt;25s)</option>
            <option value="disconnected">Offline Junction Link</option>
          </select>

          <button
            type="button"
            disabled={busyFault}
            onClick={handleInjectFault}
            className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#B45309] hover:bg-[#92400E] text-white text-xs font-semibold whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>Test Fault</span>
          </button>
          <button
            type="button"
            disabled={busyFault}
            onClick={handleClearFaults}
            className={BUTTON_SECONDARY}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Clear Tests</span>
          </button>
        </div>
      </CollapsibleDetails>

      {/* Congestion Propagation + Regional Traffic Demand Balancing */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <SectionCard
          className="xl:col-span-7"
          title="Network-Wide Congestion Propagation"
          subtitle={coord.congestionPropagation.methodologyNote}
          right={
            <span
              className={`text-xs font-mono uppercase font-semibold ${riskColor(
                coord.congestionPropagation.networkRiskLevel,
              )}`}
            >
              Risk: {coord.congestionPropagation.networkRiskLevel} (
              {coord.congestionPropagation.networkRiskScore}/100)
            </span>
          }
        >
          {coord.congestionPropagation.propagationEdges.length === 0 ? (
            <EmptyState
              title="No elevated propagation links"
              description="Downstream receiving capacity is currently healthy across monitored Bhopal segments."
            />
          ) : (
            <div className="space-y-3">
              {coord.congestionPropagation.propagationEdges.slice(0, 6).map((edge) => (
                <div
                  key={`${edge.segmentId}-${edge.direction}`}
                  className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-medium text-[var(--uf-text-primary)]">
                      {edge.segmentName}{' '}
                      <span className="text-[var(--uf-text-muted)] font-normal">
                        ({nameOf(edge.fromIntersectionId)} → {nameOf(edge.toIntersectionId)})
                      </span>
                    </div>
                    <span className={`font-mono text-[11px] font-semibold uppercase ${riskColor(edge.riskLevel)}`}>
                      {edge.riskLevel} · Score {edge.propagationRiskScore} · {Math.round(edge.confidence * 100)}% conf
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-[11px]">
                    <div className="rounded bg-[var(--uf-card)] border border-[var(--uf-border)] p-2 space-y-0.5">
                      <div className="font-sans text-[var(--uf-accent-bright)] font-medium">
                        Measured ({edge.measuredValues.source})
                      </div>
                      <div className="text-[var(--uf-text-primary)]">
                        Occ: {edge.measuredValues.linkOccupancyPct}% · Recv Cap:{' '}
                        {edge.measuredValues.downstreamReceivingCapacityPct}%
                      </div>
                      <div className="text-[var(--uf-text-secondary)]">
                        Q Up/Down: {edge.measuredValues.upstreamQueueVehicles} /{' '}
                        {edge.measuredValues.downstreamQueueVehicles} · {edge.measuredValues.avgSpeedKmh} km/h
                      </div>
                    </div>

                    <div className="rounded bg-[var(--uf-card)] border border-[var(--uf-border)] p-2 space-y-0.5">
                      <div className="font-sans text-[var(--uf-info-fg)] font-medium">Predicted (Next 30s)</div>
                      <div className="text-[var(--uf-text-primary)]">
                        Queue Growth: +{edge.predictedValues.expectedQueueGrowthNext30s} veh · Delay: +
                        {edge.predictedValues.predictedDelaySec}s
                      </div>
                      <div className="text-[var(--uf-text-secondary)]">
                        Spillback ETA:{' '}
                        {edge.predictedValues.estimatedSpillbackEtaSec !== null
                          ? `~${edge.predictedValues.estimatedSpillbackEtaSec}s`
                          : 'Not imminent'}
                      </div>
                    </div>
                  </div>

                  {edge.inferredContributingFactors.length > 0 && (
                    <div className="space-y-1 pt-1">
                      <div className="text-[11px] font-medium text-[var(--uf-warning-fg)]">
                        Inferred Contributing Factors (Non-Causal Evidence):
                      </div>
                      {edge.inferredContributingFactors.slice(0, 2).map((f) => (
                        <div key={f.factor} className="text-[11px] text-[var(--uf-text-secondary)]">
                          <span className="text-[var(--uf-text-primary)] font-medium">{f.factor}</span> (wt{' '}
                          {f.weight}): {f.evidence}{' '}
                          <span className="text-[var(--uf-text-muted)] italic">— {f.nonCausalNote}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </SectionCard>

        {/* Regional Traffic Demand Balancing (5 Bhopal Zones) */}
        <SectionCard
          className="xl:col-span-5"
          title={
            <span className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-[var(--uf-accent-bright)]" />
              <span>Regional Demand Balancing (5 Bhopal Zones)</span>
            </span>
          }
          right={
            <span className="font-mono text-xs text-[var(--uf-accent-bright)]">
              σ {coord.regionalBalance.spatialImbalanceIndexPct}%
            </span>
          }
        >
          <div className="space-y-2.5 text-xs">
            {coord.regionalBalance.zones.map((z) => (
              <div
                key={z.zoneId}
                className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[var(--uf-text-primary)]">{z.zoneName}</span>
                  <span className={`font-mono text-[11px] uppercase font-semibold ${riskColor(z.congestionLevel)}`}>
                    {z.utilizationPct}% · {z.trend}
                  </span>
                </div>
                <div className="h-1.5 w-full bg-[var(--uf-raised)] rounded overflow-hidden">
                  <div
                    className={`h-full ${
                      z.utilizationPct >= 75
                        ? 'bg-[#EF4444]'
                        : z.utilizationPct >= 45
                          ? 'bg-[#F59E0B]'
                          : 'bg-[#22C55E]'
                    }`}
                    style={{ width: `${Math.min(100, z.utilizationPct)}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[var(--uf-text-secondary)]">
                  <span>
                    {z.activeVehicles} veh · {z.totalQueuedVehicles} queued · {z.intersectionIds.length} nodes
                  </span>
                  <span>
                    Imbalance: {z.predictedDemandImbalancePct >= 0 ? '+' : ''}
                    {z.predictedDemandImbalancePct}%
                  </span>
                </div>
                {z.availableReliefCorridors.length > 0 && (
                  <div className="text-[11px] text-[var(--uf-text-secondary)]">
                    Relief:{' '}
                    {z.availableReliefCorridors
                      .map((r) => `${r.corridorName} (${r.spareCapacityPct}% free)`)
                      .join(' · ')}
                  </div>
                )}
              </div>
            ))}
          </div>

          {coord.regionalBalance.recommendedRedistributionActions.length > 0 && (
            <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3 space-y-1 text-xs">
              <div className="font-medium text-[var(--uf-text-primary)]">Recommended Load Redistribution</div>
              {coord.regionalBalance.recommendedRedistributionActions.map((act, idx) => (
                <div key={idx} className="text-[11px] text-[var(--uf-text-secondary)]">
                  • {act}
                </div>
              ))}
            </div>
          )}

          <div className="text-[11px] text-[var(--uf-text-muted)] leading-relaxed">
            {coord.regionalBalance.coverageDisclaimer}
          </div>
        </SectionCard>
      </div>

      {/* Connected Intersection Exchange + Emergency Corridor Plans */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <SectionCard
          className="xl:col-span-7"
          title={
            <span className="flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-[var(--uf-accent-bright)]" />
              <span>Connected Intersection State Exchange ({coord.connectedIntersectionCount} Junctions)</span>
            </span>
          }
          right={<span className="text-xs font-mono tabular-nums text-[var(--uf-text-muted)]">Tick {coord.tick}</span>}
        >
          <DataTableContainer>
            <table className="w-full text-left border-collapse text-xs">
              <thead className={TABLE_HEAD_CLS}>
                <tr>
                  <th className={TABLE_TH_CLS}>Intersection</th>
                  <th className={TABLE_TH_CLS}>Status</th>
                  <th className={`${TABLE_TH_CLS} text-right`}>Fresh Links</th>
                  <th className={`${TABLE_TH_CLS} text-right`}>Offset / Adj</th>
                  <th className={`${TABLE_TH_CLS} text-right`}>Recv Cap</th>
                </tr>
              </thead>
              <tbody>
                {Object.values(coord.nodeStates).map((ns) => (
                  <tr key={ns.intersectionId} className={TABLE_TR_CLS}>
                    <td className={TABLE_TD_CLS}>
                      <div className="font-medium text-[var(--uf-text-primary)]">{ns.intersectionName}</div>
                      <div className="text-[10px] font-mono text-[var(--uf-text-muted)]">{ns.dataSource}</div>
                    </td>
                    <td className={TABLE_TD_CLS}>
                      <StatusBadge
                        tone={
                          ns.coordinationStatus === 'coordinated_active'
                            ? 'good'
                            : ns.coordinationStatus === 'degraded_partial'
                              ? 'warning'
                              : 'critical'
                        }
                        className="capitalize"
                      >
                        {ns.coordinationStatus.replace(/_/g, ' ')}
                      </StatusBadge>
                    </td>
                    <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-text-secondary)]`}>
                      {ns.freshNeighborCount}/{ns.connectedNeighborIds.length}
                    </td>
                    <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-accent)]`}>
                      +{ns.recommendedOffsetSec}s /{' '}
                      {ns.recommendedGreenAdjustmentSec >= 0 ? '+' : ''}
                      {ns.recommendedGreenAdjustmentSec}s
                    </td>
                    <td
                      className={`${TABLE_TD_CLS} text-right font-mono tabular-nums ${
                        ns.downstreamCapacityPct <= 25 ? 'text-[var(--uf-error-fg)]' : 'text-[var(--uf-text-secondary)]'
                      }`}
                    >
                      {ns.downstreamCapacityPct}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>
        </SectionCard>

        <SectionCard
          className="xl:col-span-5"
          title={
            <span className="flex items-center gap-2">
              <Siren className="w-4 h-4 text-[var(--uf-error-fg)]" />
              <span>Cooperative Emergency Corridors</span>
            </span>
          }
          right={
            <button
              type="button"
              onClick={() => onNavigate('emergency')}
              className="text-xs text-[var(--uf-accent-bright)] hover:underline font-medium"
            >
              Dispatch Unit
            </button>
          }
        >
          {coord.emergencyCorridorPlans.length === 0 ? (
            <EmptyState
              title="No active emergency corridors"
              description="Dispatch an ambulance, fire tender, or police escort to inspect arrival-window preemption and conflict resolution."
              action={
                <button
                  type="button"
                  onClick={() => onNavigate('emergency')}
                  className={BUTTON_SECONDARY}
                >
                  Open Emergency Dispatch
                </button>
              }
            />
          ) : (
            <div className="space-y-3 text-xs">
              {coord.emergencyCorridorPlans.map((ep) => (
                <div
                  key={ep.corridorId}
                  className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-mono font-semibold text-[var(--uf-error-fg)]">
                      {ep.unitCode} · ETA ~{ep.totalRemainingEtaSec}s
                    </div>
                    {user && (
                      <button
                        type="button"
                        disabled={savingKey !== null}
                        onClick={() => void handleSaveEmergencyPlan(ep)}
                        className={BUTTON_SECONDARY}
                      >
                        <Save className="w-3.5 h-3.5 text-[var(--uf-good-fg)]" />
                        <span>Save</span>
                      </button>
                    )}
                  </div>
                  <div className="text-[var(--uf-text-primary)]">
                    {nameOf(ep.originId)} → {nameOf(ep.destinationId)}
                    {ep.replannedDueToDisruption && (
                      <span className="ml-2 text-[var(--uf-warning-fg)] font-medium">[Replanned]</span>
                    )}
                  </div>
                  <div className="space-y-1 font-mono text-[11px]">
                    {ep.scheduleSteps.slice(0, 5).map((step) => (
                      <div key={step.intersectionId} className="flex justify-between gap-2 text-[var(--uf-text-secondary)]">
                        <span className="font-sans text-[var(--uf-text-primary)] truncate">
                          {step.intersectionName} ({step.requiredAxis})
                        </span>
                        <span className="shrink-0">
                          {step.status === 'preempting_now' ? (
                            <span className="text-[var(--uf-error-fg)]">PREEMPT NOW</span>
                          ) : step.status === 'conflict_deferred' ? (
                            <span className="text-[var(--uf-warning-fg)]">DEFERRED</span>
                          ) : (
                            `t+${step.expectedArrivalSec}s [${step.earliestArrivalSec}-${step.latestArrivalSec}s]`
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                  {ep.conflictsResolved.length > 0 && (
                    <div className="rounded bg-[#F59E0B]/10 border border-[#F59E0B]/40 p-2 text-[11px] text-[var(--uf-warning-fg)]">
                      Conflict Resolution: {ep.conflictsResolved[0].reason}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      </div>

      {/* Explainable Coordination Decisions & PostgreSQL Archive */}
      <CollapsibleDetails
        title="Advanced Decision Explanations & Saved Archive"
        subtitle={`Cloud SQL: ${savedPlans.length} plans · ${savedCorridorOpts.length} corridors · ${savedNetworkSnapshots.length} snapshots · ${savedEmergencyPlans.length} emergency`}
        defaultOpen={false}
      >
        <div className="space-y-3 text-xs">
          {coord.latestExplanations.slice(0, 3).map((exp) => (
            <div
              key={exp.decisionId}
              className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-[var(--uf-text-primary)]">
                  Tick {exp.tick} · {exp.scope.replace(/_/g, ' ').toUpperCase()} ·{' '}
                  {exp.participatingIntersections.length} Junctions
                </div>
                <span className="font-mono text-[11px] text-[var(--uf-accent-bright)]">
                  Conf {Math.round(exp.confidence * 100)}% (±{exp.uncertaintyPct}%) ·{' '}
                  {exp.dataProvenance}
                </span>
              </div>

              <p className="text-[var(--uf-text-primary)] leading-relaxed">{exp.selectedPlanSummary}</p>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div className="rounded-lg bg-[var(--uf-card)] border border-[var(--uf-border)] p-3 space-y-1.5">
                  <div className="font-medium text-[var(--uf-text-primary)]">Rejected Alternatives</div>
                  {exp.rejectedAlternatives.map((alt) => (
                    <div
                      key={alt.optionId}
                      className="rounded border border-[var(--uf-border)] bg-[var(--uf-bg)] p-2.5 space-y-0.5"
                    >
                      <div className="text-[var(--uf-text-primary)] font-medium">{alt.label}</div>
                      <div className="text-[11px] text-[var(--uf-text-secondary)]">{alt.reasonRejected}</div>
                    </div>
                  ))}
                </div>

                <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3 space-y-2">
                  <div className="font-medium text-[var(--uf-text-primary)]">
                    Active Safety Constraints &amp; Expected vs. Observed Outcome
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-[var(--uf-good-fg)]">
                    {exp.activeSafetyConstraints.map((c, idx) => (
                      <span key={c} className="inline-flex items-center gap-1.5">
                        {idx > 0 && <span aria-hidden="true" className="text-[var(--uf-text-muted)]">·</span>}
                        <span>{c}</span>
                      </span>
                    ))}
                  </div>
                  <div className="text-[11px] text-[var(--uf-text-primary)]">
                    <span className="text-[var(--uf-text-secondary)]">Expected: </span>
                    {exp.expectedOutcome}
                  </div>
                  {exp.observedOutcome && (
                    <div className="text-[11px] text-[var(--uf-good-fg)] flex items-start gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>Observed: {exp.observedOutcome}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </CollapsibleDetails>
    </div>
  );
}
