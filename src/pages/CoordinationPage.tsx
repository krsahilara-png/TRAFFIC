import { useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  Network,
  RefreshCw,
  Save,
  ShieldCheck,
  Siren,
  Waves,
  WifiOff,
} from 'lucide-react';
import { DataProvenanceLine } from '../components/DataProvenanceLine.tsx';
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
  const [busyMode, setBusyMode] = useState(false);
  const [faultTargetId, setFaultTargetId] = useState('board-office');
  const [faultStatus, setFaultStatus] = useState<'stale' | 'disconnected'>('stale');
  const [busyFault, setBusyFault] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const coord = snapshot?.cityWideCoordination;

  const nameOf = (id: string) =>
    network.intersections.find((n) => n.id === id)?.name ?? id;

  const handleToggleCooperative = async () => {
    if (!coord) return;
    setBusyMode(true);
    setFeedback(null);
    try {
      const res = await setCooperativeModeApi(!coord.cooperativeModeEnabled);
      onSnapshotUpdate(res.snapshot);
      setFeedback({
        type: 'success',
        text: res.cooperativeModeEnabled
          ? 'City-wide cooperative multi-intersection coordination enabled.'
          : 'Reverted safely to individual intersection adaptive control.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to toggle cooperative mode.',
      });
    } finally {
      setBusyMode(false);
    }
  };

  const handleInjectFault = async () => {
    setBusyFault(true);
    setFeedback(null);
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
      setFeedback({
        type: 'success',
        text: `Injected ${faultStatus} neighbor state fault at ${nameOf(faultTargetId)} — affected corridors revert safely to individual adaptive control.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to inject neighbor fault.',
      });
    } finally {
      setBusyFault(false);
    }
  };

  const handleClearFaults = async () => {
    setBusyFault(true);
    setFeedback(null);
    try {
      const res = await updateNeighborFaultApi({ action: 'clear' });
      onSnapshotUpdate(res.snapshot);
      setFeedback({
        type: 'success',
        text: 'Cleared all injected neighbor link faults; fresh neighbor state exchange resumed.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to clear neighbor faults.',
      });
    } finally {
      setBusyFault(false);
    }
  };

  const handleSaveNetworkSnapshot = async () => {
    if (!coord || !user) return;
    setSavingKey('snapshot');
    setFeedback(null);
    try {
      await persistNetworkSnapshot({
        tick: coord.tick,
        overallStatus: coord.overallStatus,
        networkRiskLevel: coord.congestionPropagation.networkRiskLevel,
        networkRiskScore: coord.congestionPropagation.networkRiskScore,
        spatialImbalancePct: coord.regionalBalance.spatialImbalanceIndexPct,
        propagatingEdgeCount: coord.congestionPropagation.propagatingEdgeCount,
        activeClosures: coord.congestionPropagation.activeDisruptions.fullClosures + coord.congestionPropagation.activeDisruptions.partialClosures,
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
      setFeedback({
        type: 'success',
        text: 'Network state snapshot persisted to Cloud SQL PostgreSQL.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to persist network snapshot.',
      });
    } finally {
      setSavingKey(null);
    }
  };

  const handleSaveCoordinationPlan = async () => {
    if (!coord || !user) return;
    setSavingKey('plan');
    setFeedback(null);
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
      setFeedback({
        type: 'success',
        text: 'Cooperative coordination plan archived to Cloud SQL PostgreSQL.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to persist coordination plan.',
      });
    } finally {
      setSavingKey(null);
    }
  };

  const handleSaveCorridorOpt = async (plan: CorridorGreenWavePlan) => {
    if (!user) return;
    setSavingKey(`corridor-${plan.corridorId}`);
    setFeedback(null);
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
      setFeedback({
        type: 'success',
        text: `Corridor optimization for "${plan.corridorName}" persisted to PostgreSQL.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to persist corridor optimization.',
      });
    } finally {
      setSavingKey(null);
    }
  };

  const handleSaveEmergencyPlan = async (plan: EmergencyCorridorPlan) => {
    if (!user) return;
    setSavingKey(`emg-${plan.corridorId}`);
    setFeedback(null);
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
      setFeedback({
        type: 'success',
        text: `Emergency corridor plan for ${plan.unitCode} persisted to PostgreSQL.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to persist emergency plan.',
      });
    } finally {
      setSavingKey(null);
    }
  };

  const riskColor = (level: string) => {
    if (level === 'critical') return 'text-red-400';
    if (level === 'high') return 'text-amber-400';
    if (level === 'moderate') return 'text-sky-400';
    return 'text-emerald-400';
  };

  const statusColor = (status: string) => {
    if (status === 'coordinated_active') return 'text-emerald-400';
    if (status === 'degraded_partial') return 'text-amber-400';
    return 'text-rose-400';
  };

  if (!coord) {
    return (
      <div className="rounded-lg bg-[#111827] border border-slate-800 p-8 text-center text-xs text-slate-400">
        Initializing multi-intersection cooperative coordination snapshot...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Top Action Bar */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div>
          <div className="flex items-center gap-2">
            <Network className="w-5 h-5 text-cyan-400" />
            <h2 className="text-xl font-semibold text-slate-50">
              City-Wide Cooperative Traffic Coordination (Bhopal Network)
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-400 max-w-3xl">
            Multi-intersection neighbor state exchange, dynamic green-wave corridor offsets,
            network-wide congestion propagation analysis, regional demand balancing across 5 Bhopal
            zones, and conflict-free cooperative emergency corridors — strictly bounded by local
            signal safety interlocks.
          </p>
          <DataProvenanceLine
            source="SIMULATED"
            details={[
              `${coord.connectedIntersectionCount} Bhopal junctions · ${coord.corridorPlans.length} arterial corridors`,
              `Links: ${coord.freshNeighborLinksCount} fresh / ${coord.staleOrDisconnectedLinksCount} stale or disconnected`,
              `Safety audit: ${coord.safetyInvariantsVerified ? '0 violations' : `${coord.activeSafetyViolations} violations`}`,
            ]}
            className="mt-2"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyMode}
            onClick={handleToggleCooperative}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-medium border transition-colors whitespace-nowrap disabled:opacity-50 ${
              coord.cooperativeModeEnabled
                ? 'border-emerald-700 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-950/80'
                : 'border-amber-700 bg-amber-950/50 text-amber-300 hover:bg-amber-950/80'
            }`}
          >
            <ShieldCheck className="w-4 h-4" />
            <span>
              {coord.cooperativeModeEnabled
                ? 'Cooperative Coordination: ON'
                : 'Individual Adaptive Fallback: ON'}
            </span>
          </button>

          {user && (
            <>
              <button
                type="button"
                disabled={savingKey !== null}
                onClick={handleSaveCoordinationPlan}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium disabled:opacity-50 whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingKey === 'plan' ? 'Saving...' : 'Save Plan'}</span>
              </button>
              <button
                type="button"
                disabled={savingKey !== null}
                onClick={handleSaveNetworkSnapshot}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium disabled:opacity-50 whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingKey === 'snapshot' ? 'Saving...' : 'Save Snapshot'}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-md border px-4 py-2.5 text-xs flex items-center gap-2 ${
            feedback.type === 'error'
              ? 'border-red-800/70 bg-red-950/40 text-red-200'
              : 'border-emerald-800/60 bg-emerald-950/30 text-emerald-200'
          }`}
        >
          {feedback.type === 'error' ? (
            <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Top KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
        <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
          <div className="text-slate-400">Coordination Status</div>
          <div className={`mt-1 text-base font-semibold capitalize ${statusColor(coord.overallStatus)}`}>
            {coord.overallStatus.replace(/_/g, ' ')}
          </div>
          <div className="mt-1 font-mono text-[11px] text-slate-500">
            {coord.freshNeighborLinksCount} fresh / {coord.staleOrDisconnectedLinksCount} degraded links
          </div>
        </div>

        <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
          <div className="text-slate-400">Network Propagation Risk</div>
          <div className={`mt-1 text-base font-mono font-semibold uppercase ${riskColor(coord.congestionPropagation.networkRiskLevel)}`}>
            {coord.congestionPropagation.networkRiskLevel} ({coord.congestionPropagation.networkRiskScore})
          </div>
          <div className="mt-1 font-mono text-[11px] text-slate-500">
            {coord.congestionPropagation.propagatingEdgeCount} propagating edges ·{' '}
            {coord.congestionPropagation.activeBottlenecks.length} bottlenecks
          </div>
        </div>

        <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
          <div className="text-slate-400">Regional Demand Balance</div>
          <div className="mt-1 text-base font-mono font-semibold text-sky-400">
            {coord.regionalBalance.networkDemandUtilizationPct}% util
          </div>
          <div className="mt-1 font-mono text-[11px] text-slate-500">
            Spatial imbalance σ: {coord.regionalBalance.spatialImbalanceIndexPct}%
          </div>
        </div>

        <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
          <div className="text-slate-400">Green-Wave Corridors</div>
          <div className="mt-1 text-base font-mono font-semibold text-emerald-400">
            {coord.corridorPlans.filter((c) => !c.fallbackToIndividual).length} /{' '}
            {coord.corridorPlans.length} active
          </div>
          <div className="mt-1 font-mono text-[11px] text-slate-500">
            Mean prog:{' '}
            {Math.round(
              coord.corridorPlans.reduce((s, c) => s + c.effectiveness.progressionIndexPct, 0) /
                Math.max(1, coord.corridorPlans.length),
            )}
            %
          </div>
        </div>

        <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
          <div className="text-slate-400">Safety Interlocks</div>
          <div
            className={`mt-1 text-base font-mono font-semibold ${
              coord.safetyInvariantsVerified ? 'text-emerald-400' : 'text-red-400'
            }`}
          >
            {coord.safetyInvariantsVerified ? 'VERIFIED (0 viol)' : `${coord.activeSafetyViolations} VIOL`}
          </div>
          <div className="mt-1 font-mono text-[11px] text-slate-500">
            3s YEL · 2s ALL-RED · 15–55s GRN
          </div>
        </div>
      </div>

      {/* Neighbor Fault Resilience Tester */}
      <div className="rounded-lg bg-[#111827] border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2 text-slate-300">
          <WifiOff className="w-4 h-4 text-amber-400 shrink-0" />
          <span className="font-medium">Stale / Disconnected Network Fallback Test:</span>
          <span className="text-slate-400 hidden xl:inline">
            Simulate communication staleness or link loss to verify automatic safe reversion to individual adaptive control.
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={faultTargetId}
            onChange={(e) => setFaultTargetId(e.target.value)}
            className="rounded-md bg-[#0B1120] border border-slate-700 px-2.5 py-1.5 text-slate-100"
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
            className="rounded-md bg-[#0B1120] border border-slate-700 px-2.5 py-1.5 text-slate-100"
          >
            <option value="stale">Stale State (&gt;25s)</option>
            <option value="disconnected">Disconnected Node</option>
          </select>

          <button
            type="button"
            disabled={busyFault}
            onClick={handleInjectFault}
            className="px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 text-white font-medium disabled:opacity-50"
          >
            Inject Fault
          </button>
          <button
            type="button"
            disabled={busyFault}
            onClick={handleClearFaults}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-slate-200 disabled:opacity-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Clear Faults</span>
          </button>
        </div>
      </div>

      {/* Section B: Green Wave Corridor Optimization Plans */}
      <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Waves className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-slate-100">
              Green Wave Corridor Optimization ({coord.corridorPlans.length} Bhopal Arterials)
            </h3>
          </div>
          <span className="text-xs text-slate-400">
            Dynamic shared cycles (54s–76s), uncertainty-bounded arrival windows &amp; capacity safety gating
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {coord.corridorPlans.map((plan) => (
            <div
              key={plan.corridorId}
              className="rounded-md bg-[#0B1120] border border-slate-800 p-4 space-y-3 text-xs"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="font-semibold text-slate-100">{plan.corridorName}</div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                    Cycle {plan.sharedCycleSec}s · Dir:{' '}
                    <span className="text-cyan-400 capitalize">{plan.dominantDirection}</span> ·{' '}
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
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 bg-[#111827] hover:bg-slate-800 text-[11px] text-slate-200 disabled:opacity-50"
                  >
                    <Save className="w-3 h-3 text-emerald-400" />
                    <span>Save</span>
                  </button>
                )}
              </div>

              {plan.fallbackToIndividual && plan.fallbackReason && (
                <div className="rounded bg-amber-950/40 border border-amber-800/70 px-2.5 py-1.5 text-[11px] text-amber-200">
                  Fallback Active: {plan.fallbackReason}
                </div>
              )}

              <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
                <div className="rounded bg-[#111827] border border-slate-800 p-2">
                  <div className="font-sans text-slate-400">Progression</div>
                  <div className="text-emerald-400 font-semibold mt-0.5">
                    {plan.effectiveness.progressionIndexPct}%
                  </div>
                </div>
                <div className="rounded bg-[#111827] border border-slate-800 p-2">
                  <div className="font-sans text-slate-400">Travel / Free</div>
                  <div className="text-slate-100 font-semibold mt-0.5">
                    {plan.effectiveness.corridorEstimatedTravelSec}s /{' '}
                    {plan.effectiveness.corridorFreeFlowSec}s
                  </div>
                </div>
                <div className="rounded bg-[#111827] border border-slate-800 p-2">
                  <div className="font-sans text-slate-400">Confidence</div>
                  <div className="text-sky-400 font-semibold mt-0.5">
                    {Math.round(plan.confidence * 100)}% (±{plan.uncertaintyPct}%)
                  </div>
                </div>
              </div>

              {/* Per-junction offset & timing table */}
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-[11px] font-mono">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-1 pr-2 font-sans">Junction</th>
                      <th className="py-1 px-2 text-right">Offset</th>
                      <th className="py-1 px-2 text-right">Rec Green</th>
                      <th className="py-1 px-2 text-right">Recv Cap</th>
                      <th className="py-1 pl-2 text-right">Queue</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {plan.signalTimings.map((st) => (
                      <tr key={st.intersectionId}>
                        <td className="py-1 pr-2 font-sans text-slate-200 truncate max-w-[140px]">
                          {st.intersectionName}
                        </td>
                        <td className="py-1 px-2 text-right text-cyan-300">+{st.offsetSeconds}s</td>
                        <td className="py-1 px-2 text-right text-slate-100">
                          {st.recommendedGreenSec}s ({st.corridorAxis})
                          {st.cappedBySafetyOrCapacity && (
                            <span className="text-amber-400 ml-1" title="Capacity/safety capped">
                              *
                            </span>
                          )}
                        </td>
                        <td
                          className={`py-1 px-2 text-right ${
                            st.downstreamCapacityPct <= 25 ? 'text-red-400' : 'text-slate-300'
                          }`}
                        >
                          {st.downstreamCapacityPct}%
                        </td>
                        <td className="py-1 pl-2 text-right text-slate-300">{st.localQueue}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {plan.arrivalWindows.length > 0 && (
                <div className="pt-1 border-t border-slate-800/80 space-y-1 text-[11px] text-slate-400">
                  <div className="font-medium text-slate-300">Arrival Windows (Earliest–Expected–Latest):</div>
                  {plan.arrivalWindows.map((w) => (
                    <div key={`${w.fromIntersectionId}-${w.toIntersectionId}`} className="font-mono flex justify-between gap-2">
                      <span className="font-sans truncate">
                        {nameOf(w.fromIntersectionId)} → {nameOf(w.toIntersectionId)}
                      </span>
                      <span className="text-cyan-400 shrink-0">
                        [{w.earliestArrivalSec}s–{w.expectedArrivalSec}s–{w.latestArrivalSec}s] (±{w.uncertaintySec}s)
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Section C & F: Congestion Propagation + Regional Traffic Demand Balancing */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Network-Wide Congestion Propagation */}
        <div className="xl:col-span-7 rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                Network-Wide Congestion Propagation Analysis
              </h3>
            </div>
            <span className={`text-xs font-mono uppercase font-semibold ${riskColor(coord.congestionPropagation.networkRiskLevel)}`}>
              Risk: {coord.congestionPropagation.networkRiskLevel} ({coord.congestionPropagation.networkRiskScore}/100)
            </span>
          </div>

          <p className="text-[11px] text-slate-400 leading-relaxed">
            {coord.congestionPropagation.methodologyNote}
          </p>

          {coord.congestionPropagation.propagationEdges.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-md">
              No elevated congestion propagation links detected right now.
            </div>
          ) : (
            <div className="space-y-3">
              {coord.congestionPropagation.propagationEdges.slice(0, 6).map((edge) => (
                <div
                  key={`${edge.segmentId}-${edge.direction}`}
                  className="rounded-md bg-[#0B1120] border border-slate-800 p-3.5 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-medium text-slate-100">
                      {edge.segmentName}{' '}
                      <span className="text-slate-500 font-normal">
                        ({nameOf(edge.fromIntersectionId)} → {nameOf(edge.toIntersectionId)})
                      </span>
                    </div>
                    <span className={`font-mono text-[11px] font-semibold uppercase ${riskColor(edge.riskLevel)}`}>
                      {edge.riskLevel} · Score {edge.propagationRiskScore} · {Math.round(edge.confidence * 100)}% conf
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-[11px]">
                    <div className="rounded bg-[#111827] border border-slate-800 p-2 space-y-0.5">
                      <div className="font-sans text-sky-400 font-medium">
                        Measured ({edge.measuredValues.source})
                      </div>
                      <div className="text-slate-200">
                        Occ: {edge.measuredValues.linkOccupancyPct}% · Recv Cap:{' '}
                        {edge.measuredValues.downstreamReceivingCapacityPct}%
                      </div>
                      <div className="text-slate-400">
                        Q Up/Down: {edge.measuredValues.upstreamQueueVehicles} /{' '}
                        {edge.measuredValues.downstreamQueueVehicles} · {edge.measuredValues.avgSpeedKmh} km/h
                      </div>
                    </div>

                    <div className="rounded bg-[#111827] border border-slate-800 p-2 space-y-0.5">
                      <div className="font-sans text-cyan-400 font-medium">Predicted (Next 30s)</div>
                      <div className="text-slate-200">
                        Queue Growth: +{edge.predictedValues.expectedQueueGrowthNext30s} veh · Delay: +
                        {edge.predictedValues.predictedDelaySec}s
                      </div>
                      <div className="text-slate-400">
                        Spillback ETA:{' '}
                        {edge.predictedValues.estimatedSpillbackEtaSec !== null
                          ? `~${edge.predictedValues.estimatedSpillbackEtaSec}s`
                          : 'Not imminent'}
                      </div>
                    </div>
                  </div>

                  {edge.inferredContributingFactors.length > 0 && (
                    <div className="space-y-1 pt-1">
                      <div className="text-[11px] font-medium text-amber-300">
                        Inferred Contributing Factors (Non-Causal Evidence):
                      </div>
                      {edge.inferredContributingFactors.slice(0, 2).map((f) => (
                        <div key={f.factor} className="text-[11px] text-slate-400">
                          <span className="text-slate-200 font-medium">{f.factor}</span> (wt{' '}
                          {f.weight}): {f.evidence}{' '}
                          <span className="text-slate-500 italic">— {f.nonCausalNote}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Regional Traffic Demand Balancing (5 Bhopal Zones) */}
        <div className="xl:col-span-5 rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-sky-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                Regional Traffic Demand Balancing (5 Bhopal Zones)
              </h3>
            </div>
            <span className="font-mono text-xs text-sky-400">
              σ {coord.regionalBalance.spatialImbalanceIndexPct}%
            </span>
          </div>

          <div className="space-y-2.5 text-xs">
            {coord.regionalBalance.zones.map((z) => (
              <div
                key={z.zoneId}
                className="rounded-md bg-[#0B1120] border border-slate-800 p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-100">{z.zoneName}</span>
                  <span className={`font-mono text-[11px] uppercase font-semibold ${riskColor(z.congestionLevel)}`}>
                    {z.utilizationPct}% · {z.trend}
                  </span>
                </div>
                <div className="h-1.5 w-full bg-slate-800 rounded overflow-hidden">
                  <div
                    className={`h-full ${
                      z.utilizationPct >= 75
                        ? 'bg-red-500'
                        : z.utilizationPct >= 45
                          ? 'bg-amber-500'
                          : 'bg-emerald-500'
                    }`}
                    style={{ width: `${Math.min(100, z.utilizationPct)}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-400">
                  <span>
                    {z.activeVehicles} veh · {z.totalQueuedVehicles} queued · {z.intersectionIds.length} nodes
                  </span>
                  <span>
                    Imbalance: {z.predictedDemandImbalancePct >= 0 ? '+' : ''}
                    {z.predictedDemandImbalancePct}%
                  </span>
                </div>
                {z.availableReliefCorridors.length > 0 && (
                  <div className="text-[11px] text-slate-400">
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
            <div className="rounded-md bg-[#0B1120] border border-slate-800 p-3 space-y-1 text-xs">
              <div className="font-medium text-slate-200">Recommended Load Redistribution</div>
              {coord.regionalBalance.recommendedRedistributionActions.map((act, idx) => (
                <div key={idx} className="text-[11px] text-slate-400">
                  • {act}
                </div>
              ))}
            </div>
          )}

          <div className="text-[11px] text-slate-500 leading-relaxed">
            {coord.regionalBalance.coverageDisclaimer}
          </div>
        </div>
      </div>

      {/* Section A & D: Connected Intersection Exchange + Emergency Corridor Plans */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Connected Intersection Node States */}
        <div className="xl:col-span-7 rounded-lg bg-[#111827] border border-slate-800 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-cyan-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                Connected Intersection State Exchange ({coord.connectedIntersectionCount} Junctions)
              </h3>
            </div>
            <span className="text-xs font-mono text-slate-400">Tick {coord.tick}</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-[#0D1424] text-slate-400">
                  <th className="py-2 px-3 font-medium">Intersection</th>
                  <th className="py-2 px-3 font-medium">Status</th>
                  <th className="py-2 px-3 font-medium text-right">Fresh Links</th>
                  <th className="py-2 px-3 font-medium text-right">Offset / Adj</th>
                  <th className="py-2 px-3 font-medium text-right">Recv Cap</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {Object.values(coord.nodeStates).map((ns) => (
                  <tr key={ns.intersectionId} className="hover:bg-slate-800/30">
                    <td className="py-2 px-3">
                      <div className="font-medium text-slate-200">{ns.intersectionName}</div>
                      <div className="text-[10px] font-mono text-slate-500">{ns.dataSource}</div>
                    </td>
                    <td className={`py-2 px-3 font-mono text-[11px] capitalize ${statusColor(ns.coordinationStatus)}`}>
                      {ns.coordinationStatus.replace(/_/g, ' ')}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-300">
                      {ns.freshNeighborCount}/{ns.connectedNeighborIds.length}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-cyan-300">
                      +{ns.recommendedOffsetSec}s /{' '}
                      {ns.recommendedGreenAdjustmentSec >= 0 ? '+' : ''}
                      {ns.recommendedGreenAdjustmentSec}s
                    </td>
                    <td
                      className={`py-2 px-3 text-right font-mono tabular-nums ${
                        ns.downstreamCapacityPct <= 25 ? 'text-red-400' : 'text-slate-300'
                      }`}
                    >
                      {ns.downstreamCapacityPct}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Cooperative Emergency Corridor Coordination */}
        <div className="xl:col-span-5 rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Siren className="w-4 h-4 text-red-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                Cooperative Emergency Corridors
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('emergency')}
              className="text-xs text-blue-400 hover:text-blue-300 underline"
            >
              Dispatch Unit
            </button>
          </div>

          {coord.emergencyCorridorPlans.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-md">
              No active emergency corridors. Dispatch one or two overlapping units on the Emergency
              page to inspect sequential arrival-window preemption and conflict resolution.
            </div>
          ) : (
            <div className="space-y-3 text-xs">
              {coord.emergencyCorridorPlans.map((ep) => (
                <div
                  key={ep.corridorId}
                  className="rounded-md bg-[#0B1120] border border-slate-800 p-3.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-mono font-semibold text-red-400">
                      {ep.unitCode} · ETA ~{ep.totalRemainingEtaSec}s
                    </div>
                    {user && (
                      <button
                        type="button"
                        disabled={savingKey !== null}
                        onClick={() => void handleSaveEmergencyPlan(ep)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#111827] hover:bg-slate-800 text-[11px] text-slate-200"
                      >
                        <Save className="w-3 h-3 text-emerald-400" />
                        <span>Save</span>
                      </button>
                    )}
                  </div>
                  <div className="text-slate-300">
                    {nameOf(ep.originId)} → {nameOf(ep.destinationId)}
                    {ep.replannedDueToDisruption && (
                      <span className="ml-2 text-amber-400 font-medium">[Replanned]</span>
                    )}
                  </div>
                  <div className="space-y-1 font-mono text-[11px]">
                    {ep.scheduleSteps.slice(0, 5).map((step) => (
                      <div key={step.intersectionId} className="flex justify-between gap-2 text-slate-400">
                        <span className="font-sans text-slate-300 truncate">
                          {step.intersectionName} ({step.requiredAxis})
                        </span>
                        <span className="shrink-0">
                          {step.status === 'preempting_now' ? (
                            <span className="text-red-400">PREEMPT NOW</span>
                          ) : step.status === 'conflict_deferred' ? (
                            <span className="text-amber-400">DEFERRED</span>
                          ) : (
                            `t+${step.expectedArrivalSec}s [${step.earliestArrivalSec}-${step.latestArrivalSec}s]`
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                  {ep.conflictsResolved.length > 0 && (
                    <div className="rounded bg-amber-950/40 border border-amber-800/70 p-2 text-[11px] text-amber-200">
                      Conflict Resolution: {ep.conflictsResolved[0].reason}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Section H: Explainable Coordination Decisions & PostgreSQL Archive */}
      <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Explainable Multi-Intersection Coordination Decisions
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Participating junctions, selected offsets/timings, rejected alternatives with explicit
              reasons, active safety constraints, and expected vs. observed outcomes.
            </p>
          </div>
          <span className="font-mono text-xs text-slate-400">
            PostgreSQL: {savedPlans.length} plans · {savedCorridorOpts.length} corridors ·{' '}
            {savedNetworkSnapshots.length} snapshots · {savedEmergencyPlans.length} emergency plans
          </span>
        </div>

        <div className="space-y-3 text-xs">
          {coord.latestExplanations.slice(0, 3).map((exp) => (
            <div
              key={exp.decisionId}
              className="rounded-md bg-[#0B1120] border border-slate-800 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-slate-100">
                  Tick {exp.tick} · {exp.scope.replace(/_/g, ' ').toUpperCase()} ·{' '}
                  {exp.participatingIntersections.length} Junctions
                </div>
                <span className="font-mono text-[11px] text-cyan-400">
                  Conf {Math.round(exp.confidence * 100)}% (±{exp.uncertaintyPct}%) ·{' '}
                  {exp.dataProvenance}
                </span>
              </div>

              <p className="text-slate-200 leading-relaxed">{exp.selectedPlanSummary}</p>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div className="rounded bg-[#111827] border border-slate-800 p-3 space-y-1.5">
                  <div className="font-medium text-slate-200">Rejected Alternatives</div>
                  {exp.rejectedAlternatives.map((alt) => (
                    <div
                      key={alt.optionId}
                      className="rounded border border-slate-800 bg-[#0B1120] p-2.5 space-y-0.5"
                    >
                      <div className="text-slate-200 font-medium">{alt.label}</div>
                      <div className="text-[11px] text-slate-400">{alt.reasonRejected}</div>
                    </div>
                  ))}
                </div>

                <div className="rounded bg-[#111827] border border-slate-800 p-3 space-y-2">
                  <div className="font-medium text-slate-200">
                    Active Safety Constraints &amp; Expected vs. Observed Outcome
                  </div>
                  <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
                    {exp.activeSafetyConstraints.map((c) => (
                      <span
                        key={c}
                        className="px-2 py-0.5 rounded border border-emerald-800/70 bg-emerald-950/30 text-emerald-300"
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                  <div className="text-[11px] text-slate-300">
                    <span className="text-slate-400">Expected: </span>
                    {exp.expectedOutcome}
                  </div>
                  {exp.observedOutcome && (
                    <div className="text-[11px] text-emerald-300 flex items-start gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>Observed: {exp.observedOutcome}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
