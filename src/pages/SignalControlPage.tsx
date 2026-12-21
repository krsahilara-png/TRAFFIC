import { useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  CheckCircle2,
  HelpCircle,
  Lock,
  Save,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  DataTableContainer,
  EmptyState,
  INPUT_CLS,
  NoticeBanner,
  PageHeader,
  ProvenanceChip,
  SectionCard,
  TABLE_HEAD_CLS,
  TABLE_TD_CLS,
  TABLE_TH_CLS,
  TABLE_TR_CLS,
} from '../components/ui/ControlRoomPrimitives.tsx';
import { useToast } from '../components/ui/ToastProvider.tsx';
import {
  applySessionSignalOverride,
  persistSignalDecisionExplanation,
  persistSignalOverride,
  updateSimulationControl,
} from '../services/api.ts';
import type { SignalDecisionExplanationRecord } from '../explainability/types.ts';
import type {
  BhopalNetworkGraph,
  SignalControlMode,
  SignalState,
  SimulationSnapshot,
} from '../types/traffic.ts';

interface SignalControlPageProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  onSnapshotUpdate: (snap: SimulationSnapshot) => void;
  user: User | null;
  savedExplanations?: SignalDecisionExplanationRecord[];
  onRefreshDb: () => Promise<void>;
}

const CONTROL_MODES: { id: SignalControlMode; label: string; desc: string }[] = [
  {
    id: 'fixed',
    label: 'Fixed-Time',
    desc: 'Static 30s NS / 30s EW cycle regardless of queue pressure.',
  },
  {
    id: 'adaptive',
    label: 'Adaptive Queue',
    desc: 'Adjusts 15s–55s green splits proportional to live directional queues.',
  },
  {
    id: 'coordinated',
    label: 'Coordinated Green Wave',
    desc: 'Extends adaptive control with neighbor corridor progression offsets.',
  },
  {
    id: 'drl_experimental',
    label: 'Experimental Heuristic (Not Trained RL)',
    desc: 'Deterministic linear pressure heuristic — NOT a trained deep reinforcement learning model.',
  },
];

function PhaseRingVisual({
  signal,
  name,
}: {
  signal: SignalState | undefined;
  name: string;
}) {
  const nsGreen = signal?.greenNsSeconds ?? 30;
  const ewGreen = signal?.greenEwSeconds ?? 30;
  const yellowSec = 3;
  const allRedSec = 2;
  const totalCycle = nsGreen + yellowSec + allRedSec + ewGreen + yellowSec + allRedSec;

  const currentPhase = signal?.phase ?? 'GREEN';
  const activeAxis = signal?.activeAxis ?? 'NS';
  const remaining = signal?.remainingSeconds ?? 0;

  const phaseDuration =
    currentPhase === 'GREEN'
      ? activeAxis === 'NS'
        ? nsGreen
        : ewGreen
      : currentPhase === 'YELLOW'
        ? yellowSec
        : allRedSec;
  const pctRemaining = Math.max(0, Math.min(100, (remaining / Math.max(1, phaseDuration)) * 100));

  const ringColor =
    currentPhase === 'ALL_RED' || signal?.emergencyPreempted
      ? '#EF4444'
      : currentPhase === 'YELLOW'
        ? '#F59E0B'
        : activeAxis === 'NS'
          ? '#22C55E'
          : '#22D3EE';

  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - pctRemaining / 100);

  return (
    <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
      {/* Circular countdown phase ring */}
      <div className="md:col-span-4 flex items-center gap-4 rounded-lg bg-[#0B1220] border border-[#22304D] p-3.5">
        <div className="relative w-24 h-24 shrink-0">
          <svg viewBox="0 0 108 108" className="w-full h-full -rotate-90">
            <circle
              cx="54"
              cy="54"
              r={radius}
              fill="none"
              stroke="#16213A"
              strokeWidth="8"
            />
            <circle
              cx="54"
              cy="54"
              r={radius}
              fill="none"
              stroke={ringColor}
              strokeWidth="8"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              className="transition-[stroke-dashoffset] duration-300"
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="font-mono text-lg font-bold tabular-nums text-[#E6EDF7]">
              {signal ? `${remaining}s` : '—'}
            </span>
            <span className="font-mono text-[10px] uppercase text-[#94A3B8]">
              {signal ? `${activeAxis} ${currentPhase === 'ALL_RED' ? 'CLR' : currentPhase}` : 'WAIT'}
            </span>
          </div>
        </div>

        <div className="min-w-0 space-y-1 text-xs">
          <div className="font-semibold text-[#E6EDF7] truncate">{name}</div>
          <div className="font-mono text-[11px] text-[#94A3B8]">
            Cycle: <span className="text-[#E6EDF7]">{totalCycle}s</span> · Offset:{' '}
            <span className="text-[#22D3EE]">+{signal?.offsetSeconds ?? 0}s</span>
          </div>
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {signal?.emergencyPreempted && (
              <span className="px-1.5 py-0.5 rounded bg-[#EF4444]/15 border border-[#EF4444]/40 font-mono text-[10px] text-[#FCA5A5]">
                EMERGENCY PREEMPT
              </span>
            )}
            {signal?.spillbackGated && (
              <span className="px-1.5 py-0.5 rounded bg-[#F59E0B]/15 border border-[#F59E0B]/40 font-mono text-[10px] text-[#F59E0B]">
                SPILLBACK GATED
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Phase Ring Timeline + Fixed vs Adaptive comparison */}
      <div className="md:col-span-8 rounded-lg bg-[#0B1220] border border-[#22304D] p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium text-[#E6EDF7]">
            Cycle Timeline (15s–55s Pedestrian Bounds · 3s Yellow · 2s All-Red)
          </span>
          <span className="font-mono text-[11px] text-[#94A3B8]">
            Next axis: <span className="text-[#22D3EE]">{signal?.nextAxis ?? 'EW'}</span>
          </span>
        </div>

        {/* Stacked Timeline Bar */}
        <div className="h-7 w-full rounded-lg overflow-hidden flex border border-[#22304D] font-mono text-[10px] font-semibold">
          <div
            style={{ width: `${(nsGreen / totalCycle) * 100}%` }}
            className={`bg-[#22C55E]/25 text-[#22C55E] flex items-center justify-center border-r border-[#22304D] ${
              activeAxis === 'NS' && currentPhase === 'GREEN' ? 'ring-1 ring-inset ring-[#22C55E]' : ''
            }`}
            title={`N-S Green: ${nsGreen}s`}
          >
            NS {nsGreen}s
          </div>
          <div
            style={{ width: `${(yellowSec / totalCycle) * 100}%` }}
            className="bg-[#F59E0B]/30 text-[#F59E0B] flex items-center justify-center border-r border-[#22304D]"
            title="Yellow clearance: 3s"
          >
            Y
          </div>
          <div
            style={{ width: `${(allRedSec / totalCycle) * 100}%` }}
            className="bg-[#EF4444]/25 text-[#FCA5A5] flex items-center justify-center border-r border-[#22304D]"
            title="All-Red clearance: 2s"
          >
            R
          </div>
          <div
            style={{ width: `${(ewGreen / totalCycle) * 100}%` }}
            className={`bg-[#22D3EE]/25 text-[#22D3EE] flex items-center justify-center border-r border-[#22304D] ${
              activeAxis === 'EW' && currentPhase === 'GREEN' ? 'ring-1 ring-inset ring-[#22D3EE]' : ''
            }`}
            title={`E-W Green: ${ewGreen}s`}
          >
            EW {ewGreen}s
          </div>
          <div
            style={{ width: `${(yellowSec / totalCycle) * 100}%` }}
            className="bg-[#F59E0B]/30 text-[#F59E0B] flex items-center justify-center border-r border-[#22304D]"
            title="Yellow clearance: 3s"
          >
            Y
          </div>
          <div
            style={{ width: `${(allRedSec / totalCycle) * 100}%` }}
            className="bg-[#EF4444]/25 text-[#FCA5A5] flex items-center justify-center"
            title="All-Red clearance: 2s"
          >
            R
          </div>
        </div>

        {/* Fixed 30s/30s vs Live Adaptive Comparison */}
        <div className="grid grid-cols-3 gap-2 text-[11px] font-mono tabular-nums">
          <div className="rounded bg-[#111A2E] border border-[#22304D] px-2.5 py-1.5">
            <span className="font-sans text-[#64748B] block">Fixed Baseline</span>
            <span className="text-[#94A3B8]">30s NS / 30s EW</span>
          </div>
          <div className="rounded bg-[#111A2E] border border-[#22304D] px-2.5 py-1.5">
            <span className="font-sans text-[#64748B] block">Active Split</span>
            <span className="text-[#E6EDF7]">
              {nsGreen}s NS / {ewGreen}s EW
            </span>
          </div>
          <div className="rounded bg-[#111A2E] border border-[#22304D] px-2.5 py-1.5">
            <span className="font-sans text-[#64748B] block">Split Delta vs Fixed</span>
            <span className="text-[#22D3EE]">
              {nsGreen - 30 >= 0 ? `+${nsGreen - 30}` : nsGreen - 30}s /{' '}
              {ewGreen - 30 >= 0 ? `+${ewGreen - 30}` : ewGreen - 30}s
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function SignalControlPage({
  network,
  snapshot,
  onSnapshotUpdate,
  user,
  savedExplanations = [],
  onRefreshDb,
}: SignalControlPageProps) {
  const { pushToast } = useToast();
  const [selectedId, setSelectedId] = useState(network.intersections[6]?.id ?? 'board-office');
  const [overrideMode, setOverrideMode] = useState<SignalControlMode>('manual');
  const [greenNs, setGreenNs] = useState(34);
  const [greenEw, setGreenEw] = useState(26);
  const [spillback, setSpillback] = useState(true);
  const [saving, setSaving] = useState(false);
  const [controlBusy, setControlBusy] = useState(false);
  const [savingExplanation, setSavingExplanation] = useState(false);
  const [xaiOpen, setXaiOpen] = useState(true);

  const selectedNode = useMemo(
    () => network.intersections.find((n) => n.id === selectedId) ?? network.intersections[0],
    [network.intersections, selectedId],
  );
  const selectedSignal = snapshot?.signals[selectedId];
  const selectedDecision = snapshot?.explainableAi?.latestDecisionsByIntersection[selectedId];
  const activeConfigVersion = snapshot?.explainableAi?.activeConfigVersion ?? 'v0-baseline';

  const handleSaveDecisionExplanation = async () => {
    if (!selectedDecision || !user) return;
    setSavingExplanation(true);
    try {
      await persistSignalDecisionExplanation(selectedDecision);
      await onRefreshDb();
      pushToast({
        tone: 'success',
        title: 'Explanation archived to Cloud SQL',
        detail: `${selectedDecision.intersectionName} (${selectedDecision.approachAxis})`,
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to archive explanation',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingExplanation(false);
    }
  };

  const handleNetworkModeChange = async (mode: SignalControlMode) => {
    setControlBusy(true);
    try {
      const snap = await updateSimulationControl({ networkControlMode: mode });
      onSnapshotUpdate(snap);
      pushToast({
        tone: 'success',
        title: `Policy switched to ${mode.replace('_', ' ')}`,
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to switch network control mode',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setControlBusy(false);
    }
  };

  const handleToggleSpillback = async () => {
    setControlBusy(true);
    try {
      const next = !(snapshot?.spillbackGuardEnabled ?? true);
      const snap = await updateSimulationControl({ spillbackGuardEnabled: next });
      onSnapshotUpdate(snap);
      pushToast({
        tone: 'info',
        title: `Spillback prevention ${next ? 'enabled' : 'disabled'}`,
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to toggle spillback guard',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setControlBusy(false);
    }
  };

  const handleSaveOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const snap = await applySessionSignalOverride({
        intersectionId: selectedId,
        controlMode: overrideMode,
        greenNsSeconds: greenNs,
        greenEwSeconds: greenEw,
        spillbackGuard: spillback,
      });
      onSnapshotUpdate(snap);

      if (user) {
        await persistSignalOverride({
          intersectionId: selectedId,
          controlMode: overrideMode,
          greenNsSeconds: greenNs,
          greenEwSeconds: greenEw,
          spillbackGuard: spillback,
        });
        await onRefreshDb();
        pushToast({
          tone: 'success',
          title: 'Signal timing override persisted to Cloud SQL',
          detail: `${selectedNode?.name ?? selectedId}: ${greenNs}s NS / ${greenEw}s EW`,
        });
      } else {
        pushToast({
          tone: 'success',
          title: 'Override applied to sandbox session',
          detail: 'Sign in to persist overrides to Cloud SQL PostgreSQL.',
        });
      }
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to apply signal override',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Adaptive Signal Control & Safety Interlocks"
        description="Configure network-wide control strategies, inspect live phase timing rings, apply bounded manual overrides, and audit explainable phase decisions."
        meta={
          <>
            <span className="font-mono text-[#FBBF24]">SIMULATED TRAFFIC</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-[#FBBF24]">SHADOW MODE — NO ROADSIDE ACTUATION</span>
          </>
        }
        actions={
          <button
            type="button"
            disabled={controlBusy}
            onClick={handleToggleSpillback}
            className={`inline-flex items-center gap-2 min-h-[36px] px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-50 ${
              snapshot?.spillbackGuardEnabled
                ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[#4ADE80] hover:bg-[#22C55E]/15'
                : 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FBBF24] hover:bg-[#F59E0B]/15'
            }`}
          >
            <ShieldAlert className="w-4 h-4" />
            <span>
              Spillback Prevention: {snapshot?.spillbackGuardEnabled ? 'ON' : 'OFF'}
            </span>
          </button>
        }
      />

      {/* Explicit Physical Actuation Safety Lock Banner */}
      <NoticeBanner tone="warning">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong>Shadow mode — no roadside actuation:</strong> Physical traffic controller outputs are locked by <span className="font-mono">SAFETY_BLOCK</span>. Immutable sequence: <span className="font-mono">GREEN → YELLOW (3s) → ALL_RED (2s)</span> · bounds <span className="font-mono">15s–55s</span>.
          </span>
          <div className="font-mono text-[11px] flex flex-wrap items-center gap-3">
            <span>CV: {snapshot?.predictiveControl?.activeCameraIntersections.length ?? 0}</span>
            <span>Fallback: {snapshot?.predictiveControl?.fallbackIntersections.length ?? 0}</span>
            <span>Manual: {snapshot?.predictiveControl?.manualIntersections.length ?? 0}</span>
            <span>Rejected: {snapshot?.predictiveControl?.totalRejectedPackets ?? 0}</span>
          </div>
        </div>
      </NoticeBanner>

      {/* Network Strategy Selector */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {CONTROL_MODES.map((m) => {
          const active = snapshot?.networkControlMode === m.id;
          return (
            <button
              key={m.id}
              type="button"
              disabled={controlBusy}
              aria-pressed={active}
              onClick={() => handleNetworkModeChange(m.id)}
              className={`text-left rounded-lg p-4 border transition-colors duration-150 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE] ${
                active
                  ? 'border-[#22D3EE] bg-[#16213A] text-[#E6EDF7]'
                  : 'border-[#22304D] bg-[#111A2E] hover:border-[#33466E] text-[#94A3B8]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-[#E6EDF7]">{m.label}</span>
                {active && (
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[#22D3EE]">
                    Active
                  </span>
                )}
              </div>
              <p className="mt-1.5 text-xs text-[#94A3B8] leading-relaxed">{m.desc}</p>
            </button>
          );
        })}
      </div>

      {/* Selected Intersection Phase Ring & Cooperative Offset Visual */}
      <SectionCard
        title={
          <span className="flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-[#22D3EE]" />
            <span>Phase Ring &amp; Cycle Timing — {selectedNode?.name ?? selectedId}</span>
          </span>
        }
        subtitle="Select any junction in the matrix below or via the dropdown to inspect real-time phase transitions and bounds."
        right={
          <button
            type="button"
            aria-expanded={xaiOpen}
            onClick={() => setXaiOpen((p) => !p)}
            className={BUTTON_SECONDARY}
          >
            <HelpCircle className="w-3.5 h-3.5 text-[#22D3EE]" />
            <span>{xaiOpen ? 'Hide Why this decision?' : 'Why this decision?'}</span>
          </button>
        }
      >
        <PhaseRingVisual signal={selectedSignal} name={selectedNode?.name ?? selectedId} />

        {snapshot?.cityWideCoordination?.nodeStates[selectedId] && (() => {
          const cNode = snapshot.cityWideCoordination.nodeStates[selectedId];
          return (
            <div className="rounded-lg bg-[#0B1220] border border-[#22304D] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px]">
                <span className="font-sans font-medium text-[#E6EDF7]">
                  Cooperative Offset:
                </span>
                <span className="text-[#22C55E]">
                  {snapshot.cityWideCoordination.cooperativeModeEnabled
                    ? 'COOPERATIVE ON'
                    : 'INDIVIDUAL FALLBACK'}
                </span>
                <span className="text-[#22D3EE]">
                  Cycle {cNode.recommendedCycleSec}s · Offset +{cNode.recommendedOffsetSec}s · Adj{' '}
                  {cNode.recommendedGreenAdjustmentSec >= 0 ? '+' : ''}
                  {cNode.recommendedGreenAdjustmentSec}s
                </span>
                <span className="text-[#94A3B8]">
                  Recv Cap {cNode.downstreamCapacityPct}% · Conf {Math.round(cNode.confidence * 100)}%
                </span>
              </div>
              <span className="text-[11px] text-[#64748B]">
                Precedence: Emergency &gt; Manual &gt; Safety Interlocks &gt; Cooperative Offset
              </span>
            </div>
          );
        })()}
      </SectionCard>

      {/* Main Split: Live Signal Matrix + Override Form */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <SectionCard
          className="xl:col-span-8"
          title="Live Intersection Signal Matrix (14 Bhopal Junctions)"
          subtitle="Click any row to inspect its phase ring, override its timing, or view XAI rationale."
          right={<ProvenanceChip kind="SIMULATED" />}
        >
          <DataTableContainer>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className={TABLE_HEAD_CLS}>
                  <th className={TABLE_TH_CLS}>Junction</th>
                  <th className={TABLE_TH_CLS}>Source</th>
                  <th className={TABLE_TH_CLS}>Mode</th>
                  <th className={TABLE_TH_CLS}>Phase</th>
                  <th className={`${TABLE_TH_CLS} text-right`}>Countdown</th>
                  <th className={TABLE_TH_CLS}>Decision Reason</th>
                </tr>
              </thead>
              <tbody>
                {network.intersections.map((node) => {
                  const sig = snapshot?.signals[node.id];
                  const pred = snapshot?.predictiveControl?.trafficStates[node.id];
                  const src = pred?.activeControlSource ?? sig?.activeControlSource ?? 'SIMULATION';
                  const active = selectedId === node.id;
                  return (
                    <tr
                      key={node.id}
                      tabIndex={0}
                      aria-selected={active}
                      onClick={() => setSelectedId(node.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedId(node.id);
                        }
                      }}
                      className={`${TABLE_TR_CLS} cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#22D3EE] ${
                        active ? 'bg-[var(--uf-raised)]' : ''
                      }`}
                    >
                      <td className={`${TABLE_TD_CLS} font-medium whitespace-nowrap`}>
                        {node.name}
                      </td>
                      <td className={`${TABLE_TD_CLS} font-mono text-[11px] whitespace-nowrap`}>
                        <span
                          className={
                            src === 'REAL_CV_INFERENCE'
                              ? 'text-[#22D3EE] font-semibold'
                              : src === 'MANUAL'
                                ? 'text-[#60A5FA] font-semibold'
                                : 'text-[#FBBF24]'
                          }
                        >
                          {src === 'REAL_CV_INFERENCE'
                            ? 'CAMERA'
                            : src === 'MANUAL'
                              ? 'MANUAL'
                              : pred?.fallbackActive
                                ? 'FALLBACK→SIM'
                                : 'SIMULATED'}
                        </span>
                      </td>
                      <td className={`${TABLE_TD_CLS} text-[var(--uf-text-secondary)] capitalize whitespace-nowrap`}>
                        {sig?.controlMode.replace('_', ' ') ?? '—'}
                      </td>
                      <td className={`${TABLE_TD_CLS} font-mono whitespace-nowrap`}>
                        <span
                          className={
                            sig?.phase === 'ALL_RED' || sig?.emergencyPreempted
                              ? 'text-[#EF4444] font-semibold'
                              : sig?.phase === 'YELLOW'
                                ? 'text-[#F59E0B]'
                                : sig?.activeAxis === 'NS'
                                  ? 'text-[#4ADE80]'
                                  : 'text-[#22D3EE]'
                          }
                        >
                          {sig
                            ? sig.phase === 'ALL_RED'
                              ? `ALL-RED → ${sig.nextAxis}`
                              : `${sig.activeAxis} ${sig.phase}`
                            : '—'}
                        </span>
                      </td>
                      <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                        {sig ? `${sig.remainingSeconds}s` : '—'}
                      </td>
                      <td className={`${TABLE_TD_CLS} text-[var(--uf-text-secondary)] max-w-xs truncate`}>
                        {sig?.lastDecisionReason ?? '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>
        </SectionCard>

        {/* Per-Intersection Operator Override Form */}
        <SectionCard
          className="xl:col-span-4"
          title="Manual Timing Override"
          subtitle="Safe bounds enforced: 15s–55s green with 3s Yellow + 2s All-Red clearance."
          right={<ProvenanceChip kind="MANUAL" />}
        >
          <form onSubmit={handleSaveOverride} className="space-y-3.5 text-xs">
            <label className="block space-y-1">
              <span className="text-[#94A3B8]">Target Intersection</span>
              <select
                value={selectedId}
                onChange={(e) => setSelectedId(e.target.value)}
                className={INPUT_CLS}
              >
                {network.intersections.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-[#94A3B8]">Controller Mode</span>
              <select
                value={overrideMode}
                onChange={(e) => setOverrideMode(e.target.value as SignalControlMode)}
                className={INPUT_CLS}
              >
                <option value="manual">Manual Fixed Override</option>
                <option value="adaptive">Adaptive Queue</option>
                <option value="coordinated">Coordinated Green Wave</option>
                <option value="fixed">Fixed-Time</option>
              </select>
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-[#94A3B8]">N-S Green (15–55s)</span>
                <input
                  type="number"
                  min={15}
                  max={55}
                  value={greenNs}
                  onChange={(e) => setGreenNs(Number(e.target.value))}
                  className={`${INPUT_CLS} font-mono tabular-nums`}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[#94A3B8]">E-W Green (15–55s)</span>
                <input
                  type="number"
                  min={15}
                  max={55}
                  value={greenEw}
                  onChange={(e) => setGreenEw(Number(e.target.value))}
                  className={`${INPUT_CLS} font-mono tabular-nums`}
                />
              </label>
            </div>

            <label className="inline-flex items-center gap-2 text-[#E6EDF7] cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={spillback}
                onChange={(e) => setSpillback(e.target.checked)}
                className="accent-[#22D3EE]"
              />
              <span>Enable downstream spillback gating (&gt;80% occupancy)</span>
            </label>

            <button
              type="submit"
              disabled={saving}
              className={`${BUTTON_PRIMARY} w-full`}
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Applying Override...' : 'Apply Signal Override'}</span>
            </button>
          </form>
        </SectionCard>
      </div>

      {/* Explainable Signal Decision Panel ("Why this decision?") */}
      {xaiOpen && (
        <SectionCard
          title={`Why This Decision? — ${selectedDecision?.intersectionName ?? selectedNode?.name ?? selectedId}`}
          subtitle={
            <span>
              Live controller inputs, safety interlocks &amp; counterfactual splits · Active config:{' '}
              <span className="font-mono text-[#22D3EE]">{activeConfigVersion}</span>
            </span>
          }
          right={
            user && selectedDecision ? (
              <button
                type="button"
                disabled={savingExplanation}
                onClick={handleSaveDecisionExplanation}
                className={BUTTON_PRIMARY}
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingExplanation ? 'Saving...' : 'Save Explanation to PostgreSQL'}</span>
              </button>
            ) : (
              <span className="text-xs text-[#64748B]">
                {user ? 'Awaiting next signal phase transition...' : 'Sign in to archive explanations'}
              </span>
            )
          }
        >
          {!selectedDecision ? (
            <EmptyState
              title="No phase decision recorded for this junction yet"
              description="Step or resume the simulation to inspect the live timing calculation and counterfactual options."
            />
          ) : (
            <div className="space-y-4 text-xs">
              <div className="rounded-lg bg-[#0B1220] border border-[#22304D] p-3.5 text-[#E6EDF7] leading-relaxed flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-[#22D3EE] shrink-0 mt-0.5" />
                <span>{selectedDecision.summary}</span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2.5 font-mono tabular-nums">
                <div className="rounded-lg bg-[#0B1220] border border-[#22304D] p-3">
                  <div className="text-[11px] font-sans text-[#94A3B8]">Selected Green</div>
                  <div className="text-sm font-semibold text-[#22C55E] mt-0.5">
                    {selectedDecision.calculation.selectedGreenSec}s ({selectedDecision.approachAxis})
                  </div>
                </div>
                <div className="rounded-lg bg-[#0B1220] border border-[#22304D] p-3">
                  <div className="text-[11px] font-sans text-[#94A3B8]">Queue Pressure</div>
                  <div className="text-sm font-semibold text-[#E6EDF7] mt-0.5">
                    {selectedDecision.inputs.estimatedQueuePressure}
                  </div>
                  <div className="text-[10px] text-[#64748B]">
                    Q={selectedDecision.inputs.queueOnSelectedAxis} vs {selectedDecision.inputs.queueOnOpposingAxis}
                  </div>
                </div>
                <div className="rounded-lg bg-[#0B1220] border border-[#22304D] p-3">
                  <div className="text-[11px] font-sans text-[#94A3B8]">
                    Arrivals ({selectedDecision.inputs.predictionHorizonSec}s)
                  </div>
                  <div className="text-sm font-semibold text-[#22D3EE] mt-0.5">
                    {selectedDecision.inputs.predictedArrivalsInHorizon} veh
                  </div>
                  <div className="text-[10px] text-[#64748B]">
                    {selectedDecision.inputs.currentArrivalRateVehPerMin} veh/min
                  </div>
                </div>
                <div className="rounded-lg bg-[#0B1220] border border-[#22304D] p-3">
                  <div className="text-[11px] font-sans text-[#94A3B8]">Downstream Cap</div>
                  <div
                    className={`text-sm font-semibold mt-0.5 ${
                      selectedDecision.inputs.spillbackRiskLevel === 'high'
                        ? 'text-[#EF4444]'
                        : selectedDecision.inputs.spillbackRiskLevel === 'moderate'
                          ? 'text-[#F59E0B]'
                          : 'text-[#22C55E]'
                    }`}
                  >
                    {selectedDecision.inputs.downstreamReceivingCapacityPct}% free
                  </div>
                  <div className="text-[10px] text-[#64748B]">
                    Spillback: {selectedDecision.inputs.spillbackRiskLevel}
                  </div>
                </div>
                <div className="rounded-lg bg-[#0B1220] border border-[#22304D] p-3">
                  <div className="text-[11px] font-sans text-[#94A3B8]">Camera Confidence</div>
                  <div className="text-sm font-semibold text-[#22D3EE] mt-0.5">
                    {selectedDecision.inputs.cameraConfidence !== null
                      ? `${Math.round(selectedDecision.inputs.cameraConfidence * 100)}%`
                      : 'N/A'}
                  </div>
                  <div className="text-[10px] text-[#64748B]">
                    {selectedDecision.inputs.telemetryFreshnessSec !== null
                      ? `Age ${selectedDecision.inputs.telemetryFreshnessSec}s`
                      : selectedDecision.dataProvenance}
                  </div>
                </div>
                <div className="rounded-lg bg-[#0B1220] border border-[#22304D] p-3">
                  <div className="text-[11px] font-sans text-[#94A3B8]">Unclamped Target</div>
                  <div className="text-sm font-semibold text-[#E6EDF7] mt-0.5">
                    {selectedDecision.calculation.unclampedTargetSec}s
                  </div>
                  <div className="text-[10px] text-[#64748B]">
                    Bounds {selectedDecision.calculation.minGreenFloorSec}–{selectedDecision.calculation.maxGreenCeilingSec}s
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-lg bg-[#0B1220] border border-[#22304D] p-3.5 space-y-2.5">
                  <div className="font-semibold text-[#E6EDF7]">
                    Active Constraints &amp; Timing Calculation
                  </div>
                  <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                    {selectedDecision.constraintsApplied.map((c) => (
                      <span
                        key={c}
                        className={`px-2 py-0.5 rounded border ${
                          c.includes('SPILLBACK') || c.includes('EMERGENCY')
                            ? 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#F59E0B]'
                            : 'border-[#22304D] bg-[#111A2E] text-[#94A3B8]'
                        }`}
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-[11px] text-[#94A3B8] pt-1">
                    <div>Base green: {selectedDecision.calculation.baseGreenSec}s</div>
                    <div>Queue adj: +{selectedDecision.calculation.queuePressureAdjustmentSec}s</div>
                    <div>Arrival adj: +{selectedDecision.calculation.arrivalPressureAdjustmentSec}s</div>
                    <div>Downstream adj: {selectedDecision.calculation.downstreamCapacityAdjustmentSec}s</div>
                    <div>Congestion adj: {selectedDecision.calculation.congestionAdjustmentSec}s</div>
                    <div>Coord offset adj: {selectedDecision.calculation.coordinationAdjustmentSec}s</div>
                  </div>
                </div>

                <div className="rounded-lg bg-[#0B1220] border border-[#22304D] p-3.5 space-y-2">
                  <div className="font-semibold text-[#E6EDF7]">
                    Why This Duration Over Alternatives
                  </div>
                  <div className="space-y-2">
                    {selectedDecision.alternativesConsidered.map((alt) => (
                      <div
                        key={alt.optionId}
                        className="rounded-lg border border-[#22304D] bg-[#111A2E] p-2.5 space-y-0.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-[#E6EDF7] font-medium">
                          <span>{alt.label}</span>
                          <span className="font-mono text-[11px] text-[#22D3EE]">
                            Δ {alt.deltaFromSelectedSec >= 0 ? '+' : ''}
                            {alt.deltaFromSelectedSec}s
                          </span>
                        </div>
                        <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                          {alt.reasonNotSelected}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {savedExplanations.length > 0 && (
                <div className="border-t border-[#22304D] pt-3 space-y-2">
                  <div className="text-xs font-medium text-[#E6EDF7]">
                    Archived Decision Explanations (Cloud SQL PostgreSQL: {savedExplanations.length})
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {savedExplanations.slice(0, 4).map((rec) => (
                      <div
                        key={rec.id}
                        className="rounded-lg bg-[#0B1220] border border-[#22304D] p-2.5 text-[11px] space-y-1"
                      >
                        <div className="flex items-center justify-between font-mono text-[#E6EDF7]">
                          <span>
                            {rec.intersectionId} · {rec.approachAxis} · {rec.selectedGreenSec}s
                          </span>
                          <span className="text-[#22D3EE]">{rec.activeSource}</span>
                        </div>
                        <div className="text-[#94A3B8] line-clamp-2">{rec.explanationSummary}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </SectionCard>
      )}
    </div>
  );
}
