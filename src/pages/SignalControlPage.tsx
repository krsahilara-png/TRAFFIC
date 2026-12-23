import { useEffect, useMemo, useRef, useState } from 'react';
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
  ConfirmDialog,
  DataTableContainer,
  EmptyState,
  INPUT_CLS,
  NoticeBanner,
  OperatorSummaryBar,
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
import {
  generateSynchronizedSignalRecommendation,
  hasAcceptedObservations,
  type CanonicalCameraObservation,
} from '../intelligence/sharedTrafficObservation.ts';
import { CameraObservationCard } from '../components/intelligence/CameraObservationCard.tsx';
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
  sharedObservation?: CanonicalCameraObservation | null;
  controlledDemoMode?: boolean;
  onSnapshotUpdate: (snap: SimulationSnapshot) => void;
  user: User | null;
  initialIntersectionId?: string | null;
  savedExplanations?: SignalDecisionExplanationRecord[];
  onRefreshDb: () => Promise<void>;
}

const CONTROL_MODES: { id: SignalControlMode; label: string; desc: string }[] = [
  {
    id: 'fixed',
    label: 'Fixed Timer',
    desc: 'Same 30s green light each way every cycle, regardless of traffic.',
  },
  {
    id: 'adaptive',
    label: 'Automatic (Queue-Based)',
    desc: 'Automatically gives more green time (15s–55s) to longer waiting lines.',
  },
  {
    id: 'coordinated',
    label: 'Green Wave (Corridor Flow)',
    desc: 'Times nearby signals together so vehicles keep moving along main roads.',
  },
  {
    id: 'drl_experimental',
    label: 'Test Rule (Not Trained AI)',
    desc: 'Simple experimental rule for testing only — not a trained AI model.',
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
      ? '#BA1A1A'
      : currentPhase === 'YELLOW'
        ? '#B45309'
        : activeAxis === 'NS'
          ? '#15803D'
          : '#0F2942';

  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - pctRemaining / 100);

  return (
    <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
      {/* Circular countdown phase ring */}
      <div className="md:col-span-4 flex items-center gap-4 rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5">
        <div className="relative w-24 h-24 shrink-0">
          <svg
            viewBox="0 0 108 108"
            className="w-full h-full -rotate-90"
            role="img"
            aria-label={
              signal
                ? `${name} signal is ${activeAxis} ${currentPhase === 'ALL_RED' ? 'all red' : currentPhase.toLowerCase()} with ${remaining} seconds remaining`
                : `${name} signal status unavailable`
            }
          >
            <circle
              cx="54"
              cy="54"
              r={radius}
              fill="none"
              stroke="var(--uf-border)"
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
            <span className="font-mono text-lg font-bold tabular-nums text-[var(--uf-text-primary)]">
              {signal ? `${remaining}s` : '—'}
            </span>
            <span className="font-mono text-[10px] uppercase text-[var(--uf-text-secondary)]">
              {signal ? `${activeAxis} ${currentPhase === 'ALL_RED' ? 'CLR' : currentPhase}` : 'WAIT'}
            </span>
          </div>
        </div>

        <div className="min-w-0 space-y-1 text-xs">
          <div className="font-semibold text-[var(--uf-text-primary)] truncate">{name}</div>
          <div className="font-mono text-[11px] text-[var(--uf-text-secondary)]">
            Cycle: <span className="text-[var(--uf-text-primary)]">{totalCycle}s</span> · Offset:{' '}
            <span className="text-[var(--uf-accent-bright)]">+{signal?.offsetSeconds ?? 0}s</span>
          </div>
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {signal?.emergencyPreempted && (
              <span className="px-1.5 py-0.5 rounded bg-[#EF4444]/15 border border-[#EF4444]/40 font-mono text-[10px] text-[var(--uf-error-fg)]">
                EMERGENCY PREEMPT
              </span>
            )}
            {signal?.spillbackGated && (
              <span className="px-1.5 py-0.5 rounded bg-[#F59E0B]/15 border border-[#F59E0B]/40 font-mono text-[10px] text-[var(--uf-warning-fg)]">
                QUEUE BLOCKED
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Phase Ring Timeline + Fixed vs Adaptive comparison */}
      <div className="md:col-span-8 rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium text-[var(--uf-text-primary)]">
            Cycle Timeline (15s–55s Pedestrian Bounds · 3s Yellow · 2s All-Red)
          </span>
          <span className="font-mono text-[11px] text-[var(--uf-text-secondary)]">
            Next axis: <span className="text-[var(--uf-accent-bright)]">{signal?.nextAxis ?? 'EW'}</span>
          </span>
        </div>

        {/* Stacked Timeline Bar */}
        <div className="h-7 w-full rounded-lg overflow-hidden flex border border-[var(--uf-border)] font-mono text-[10px] font-semibold">
          <div
            style={{ width: `${(nsGreen / totalCycle) * 100}%` }}
            className={`bg-[#22C55E]/25 text-[var(--uf-good-fg)] flex items-center justify-center border-r border-[var(--uf-border)] ${
              activeAxis === 'NS' && currentPhase === 'GREEN' ? 'ring-1 ring-inset ring-[#22C55E]' : ''
            }`}
            title={`N-S Green: ${nsGreen}s`}
          >
            NS {nsGreen}s
          </div>
          <div
            style={{ width: `${(yellowSec / totalCycle) * 100}%` }}
            className="bg-[#F59E0B]/30 text-[var(--uf-warning-fg)] flex items-center justify-center border-r border-[var(--uf-border)]"
            title="Yellow clearance: 3s"
          >
            Y
          </div>
          <div
            style={{ width: `${(allRedSec / totalCycle) * 100}%` }}
            className="bg-[#EF4444]/25 text-[var(--uf-error-fg)] flex items-center justify-center border-r border-[var(--uf-border)]"
            title="All-Red clearance: 2s"
          >
            R
          </div>
          <div
            style={{ width: `${(ewGreen / totalCycle) * 100}%` }}
            className={`bg-[var(--uf-primary)]/25 text-[var(--uf-accent-bright)] flex items-center justify-center border-r border-[var(--uf-border)] ${
              activeAxis === 'EW' && currentPhase === 'GREEN' ? 'ring-1 ring-inset ring-[var(--uf-focus)]' : ''
            }`}
            title={`E-W Green: ${ewGreen}s`}
          >
            EW {ewGreen}s
          </div>
          <div
            style={{ width: `${(yellowSec / totalCycle) * 100}%` }}
            className="bg-[#F59E0B]/30 text-[var(--uf-warning-fg)] flex items-center justify-center border-r border-[var(--uf-border)]"
            title="Yellow clearance: 3s"
          >
            Y
          </div>
          <div
            style={{ width: `${(allRedSec / totalCycle) * 100}%` }}
            className="bg-[#EF4444]/25 text-[var(--uf-error-fg)] flex items-center justify-center"
            title="All-Red clearance: 2s"
          >
            R
          </div>
        </div>

        {/* Fixed 30s/30s vs Live Adaptive Comparison */}
        <div className="grid grid-cols-3 gap-2 text-[11px] font-mono tabular-nums">
          <div className="rounded bg-[var(--uf-card)] border border-[var(--uf-border)] px-2.5 py-1.5">
            <span className="font-sans text-[var(--uf-text-muted)] block">Fixed Baseline</span>
            <span className="text-[var(--uf-text-secondary)]">30s NS / 30s EW</span>
          </div>
          <div className="rounded bg-[var(--uf-card)] border border-[var(--uf-border)] px-2.5 py-1.5">
            <span className="font-sans text-[var(--uf-text-muted)] block">Active Split</span>
            <span className="text-[var(--uf-text-primary)]">
              {nsGreen}s NS / {ewGreen}s EW
            </span>
          </div>
          <div className="rounded bg-[var(--uf-card)] border border-[var(--uf-border)] px-2.5 py-1.5">
            <span className="font-sans text-[var(--uf-text-muted)] block">Split Delta vs Fixed</span>
            <span className="text-[var(--uf-accent-bright)]">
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
  sharedObservation = null,
  controlledDemoMode = false,
  onSnapshotUpdate,
  user,
  initialIntersectionId = null,
  savedExplanations = [],
  onRefreshDb,
}: SignalControlPageProps) {
  const { pushToast } = useToast();
  const defaultIntersectionId = controlledDemoMode
    ? network.intersections.find((n) => n.id === 'mp-nagar')?.id ??
      network.intersections[6]?.id ??
      network.intersections[0]?.id ??
      'mp-nagar'
    : network.intersections[6]?.id ?? network.intersections[0]?.id ?? 'board-office';

  const resolveValidIntersectionId = (candidate?: string | null) => {
    if (candidate && network.intersections.some((n) => n.id === candidate)) {
      return candidate;
    }
    return defaultIntersectionId;
  };

  const clampGreen = (value: number | undefined, fallback: number) =>
    Number.isFinite(value) ? Math.min(55, Math.max(15, Math.round(value as number))) : fallback;

  const initialSelectedId = resolveValidIntersectionId(initialIntersectionId);
  const [selectedId, setSelectedId] = useState(initialSelectedId);
  const [overrideMode, setOverrideMode] = useState<SignalControlMode>('manual');
  const [greenNs, setGreenNs] = useState(() =>
    clampGreen(snapshot?.signals[initialSelectedId]?.greenNsSeconds, 34),
  );
  const [greenEw, setGreenEw] = useState(() =>
    clampGreen(snapshot?.signals[initialSelectedId]?.greenEwSeconds, 26),
  );
  const userEditedTimingRef = useRef(false);
  const syncedSnapshotForIdRef = useRef<string | null>(
    snapshot?.signals[initialSelectedId] ? initialSelectedId : null,
  );
  const [spillback, setSpillback] = useState(true);
  const [saving, setSaving] = useState(false);
  const [controlBusy, setControlBusy] = useState(false);
  const [savingExplanation, setSavingExplanation] = useState(false);
  const [xaiOpen, setXaiOpen] = useState(false);
  const [pendingModeChange, setPendingModeChange] = useState<SignalControlMode | null>(null);
  const [confirmOverrideOpen, setConfirmOverrideOpen] = useState(false);

  const selectedNode = useMemo(
    () => network.intersections.find((n) => n.id === selectedId) ?? network.intersections[0],
    [network.intersections, selectedId],
  );
  const selectedSignal = snapshot?.signals[selectedId];

  const handleSelectIntersection = (id: string) => {
    const validId = resolveValidIntersectionId(id);
    setSelectedId(validId);
    userEditedTimingRef.current = false;
    const sig = snapshot?.signals[validId];
    if (sig) {
      setGreenNs(clampGreen(sig.greenNsSeconds, 34));
      setGreenEw(clampGreen(sig.greenEwSeconds, 26));
      syncedSnapshotForIdRef.current = validId;
    } else {
      syncedSnapshotForIdRef.current = null;
    }
  };

  useEffect(() => {
    if (!initialIntersectionId) return;
    const validId = resolveValidIntersectionId(initialIntersectionId);
    setSelectedId(validId);
    userEditedTimingRef.current = false;
    const sig = snapshot?.signals[validId];
    if (sig) {
      setGreenNs(clampGreen(sig.greenNsSeconds, 34));
      setGreenEw(clampGreen(sig.greenEwSeconds, 26));
      syncedSnapshotForIdRef.current = validId;
    } else {
      syncedSnapshotForIdRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialIntersectionId, defaultIntersectionId, network.intersections]);

  useEffect(() => {
    if (!selectedSignal || userEditedTimingRef.current) return;
    if (syncedSnapshotForIdRef.current === selectedId) return;
    setGreenNs(clampGreen(selectedSignal.greenNsSeconds, 34));
    setGreenEw(clampGreen(selectedSignal.greenEwSeconds, 26));
    syncedSnapshotForIdRef.current = selectedId;
  }, [selectedId, selectedSignal]);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const selectedDecision = snapshot?.explainableAi?.latestDecisionsByIntersection[selectedId];
  const activeConfigVersion = snapshot?.explainableAi?.activeConfigVersion ?? 'v0-baseline';
  const syncedRecBundle = useMemo(() => {
    return generateSynchronizedSignalRecommendation({
      network,
      intersectionId: selectedId,
      intersectionName: selectedNode?.name ?? selectedId,
      snapshot,
      sharedObservation,
      controlledDemoMode,
      nowMs,
    });
  }, [controlledDemoMode, network, nowMs, selectedId, selectedNode?.name, sharedObservation, snapshot]);
  const advisoryRecommendation = syncedRecBundle.recommendation;
  const matchedCanonicalObservation =
    syncedRecBundle.canonicalObservation &&
    hasAcceptedObservations(syncedRecBundle.canonicalObservation)
      ? syncedRecBundle.canonicalObservation
      : null;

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
        title: `Signal mode switched to ${CONTROL_MODES.find((m) => m.id === mode)?.label ?? mode}`,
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
        title: `Queue block protection turned ${next ? 'ON' : 'OFF'}`,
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

  const validateGreenBounds = () => {
    if (
      !Number.isFinite(greenNs) ||
      !Number.isFinite(greenEw) ||
      greenNs < 15 ||
      greenNs > 55 ||
      greenEw < 15 ||
      greenEw > 55
    ) {
      pushToast({
        tone: 'error',
        title: 'Invalid green time',
        detail: 'Both North-South and East-West green times must be between 15 and 55 seconds.',
      });
      return false;
    }
    return true;
  };

  const handleSaveOverride = async () => {
    if (!validateGreenBounds()) {
      setConfirmOverrideOpen(false);
      return;
    }
    setSaving(true);
    setConfirmOverrideOpen(false);
    try {
      const snap = await applySessionSignalOverride({
        intersectionId: selectedId,
        controlMode: overrideMode,
        greenNsSeconds: Math.round(greenNs),
        greenEwSeconds: Math.round(greenEw),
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
      <ConfirmDialog
        open={pendingModeChange !== null}
        title="Change Signal Mode for All Junctions?"
        tone="primary"
        description={
          <span>
            Switch all 14 simulated junctions to{' '}
            <strong>
              {CONTROL_MODES.find((m) => m.id === pendingModeChange)?.label ?? pendingModeChange}
            </strong>
            ? Real roadside traffic lights remain locked in Safe Mode (Shadow Mode).
          </span>
        }
        confirmLabel="Change Mode"
        busy={controlBusy}
        onConfirm={() => {
          const next = pendingModeChange;
          setPendingModeChange(null);
          if (next) void handleNetworkModeChange(next);
        }}
        onCancel={() => setPendingModeChange(null)}
      />

      <ConfirmDialog
        open={confirmOverrideOpen}
        title={`Apply Manual Timing to ${selectedNode?.name ?? selectedId}?`}
        tone="primary"
        description={
          <span>
            Set green light times to <strong>{greenNs}s North-South</strong> and{' '}
            <strong>{greenEw}s East-West</strong> in simulation safe mode. Safety clearance times (3s Yellow, 2s All-Red) remain locked.
          </span>
        }
        confirmLabel={saving ? 'Applying...' : 'Apply Timing'}
        busy={saving}
        onConfirm={() => void handleSaveOverride()}
        onCancel={() => setConfirmOverrideOpen(false)}
      />

      <PageHeader
        title="Signal Control"
        description="Check current signal lights, choose how signals adjust to traffic, and test safe manual timing changes."
        meta={
          <>
            <span className="text-[var(--uf-warning-fg)] font-medium">Simulated traffic</span>
            <span aria-hidden="true">·</span>
            <span className="text-[var(--uf-warning-fg)] font-medium">Safe Mode active — no real road lights changed</span>
          </>
        }
        actions={
          <button
            type="button"
            disabled={controlBusy}
            onClick={handleToggleSpillback}
            className={`inline-flex items-center gap-2 min-h-[36px] px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-50 ${
              snapshot?.spillbackGuardEnabled
                ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[var(--uf-good-fg)] hover:bg-[#22C55E]/15'
                : 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[var(--uf-warning-fg)] hover:bg-[#F59E0B]/15'
            }`}
          >
            <ShieldAlert className="w-4 h-4" />
            <span>
              Queue Block Protection: {snapshot?.spillbackGuardEnabled ? 'ON' : 'OFF'}
            </span>
          </button>
        }
      />

      <OperatorSummaryBar
        tone="warning"
        happening={`All ${network.intersections.length} junctions are running in ${
          CONTROL_MODES.find((m) => m.id === (snapshot?.networkControlMode ?? 'adaptive'))?.label ?? 'Automatic'
        } mode (Safe Mode locked).`}
        where={`Selected junction: ${selectedNode?.name ?? selectedId} (${selectedSignal ? `${selectedSignal.activeAxis} ${selectedSignal.phase}, ${selectedSignal.remainingSeconds}s left` : 'waiting'})`}
        nextStep="Click any junction in the list to check its timing, or use the right panel to test a manual timing change."
      />

      {/* Explicit Physical Actuation Safety Lock Banner */}
      <NoticeBanner tone="warning">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong>Safe Mode (Shadow Mode) is locked:</strong> This screen cannot change real roadside signals (<span className="font-mono">SAFETY_BLOCK</span>). Every change keeps 3s Yellow and 2s All-Red safety gaps with 15s–55s green limits.
          </span>
          <div className="text-[11px] font-medium flex flex-wrap items-center gap-3">
            <span>Local Cameras: {snapshot?.predictiveControl?.activeCameraIntersections.length ?? 0}</span>
            <span>Simulated Fallback: {snapshot?.predictiveControl?.fallbackIntersections.length ?? 0}</span>
            <span>Manual: {snapshot?.predictiveControl?.manualIntersections.length ?? 0}</span>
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
              onClick={() => {
                if (!active) setPendingModeChange(m.id);
              }}
              className={`text-left rounded-lg p-4 border transition-colors duration-150 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)] ${
                active
                  ? 'border-[var(--uf-accent-bright)] bg-[var(--uf-raised)] text-[var(--uf-text-primary)]'
                  : 'border-[var(--uf-border)] bg-[var(--uf-card)] hover:border-[#33466E] text-[var(--uf-text-secondary)]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-[var(--uf-text-primary)]">{m.label}</span>
                {active && (
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--uf-accent-bright)]">
                    Active
                  </span>
                )}
              </div>
              <p className="mt-1.5 text-xs text-[var(--uf-text-secondary)] leading-relaxed">{m.desc}</p>
            </button>
          );
        })}
      </div>

      {/* Selected Intersection Phase Ring & Cooperative Offset Visual */}
      <SectionCard
        title={
          <span className="flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-[var(--uf-accent-bright)]" />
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
            <HelpCircle className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
            <span>{xaiOpen ? 'Hide Why this decision?' : 'Why this decision?'}</span>
          </button>
        }
      >
        <PhaseRingVisual signal={selectedSignal} name={selectedNode?.name ?? selectedId} />

        {/* Dynamic Advisory Signal Recommendation (Shadow Mode / SAFETY_BLOCK) */}
        <div className="rounded-lg border border-[var(--uf-primary)]/35 bg-[var(--uf-primary)]/5 p-3.5 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-[var(--uf-text-primary)]">
              Advisory Signal Recommendation (Shadow Mode Only)
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded border border-[var(--uf-border)] bg-[var(--uf-card)] px-2 py-0.5 text-[10px] font-medium text-[var(--uf-text-secondary)]">
                Source: {advisoryRecommendation.dataSource}
              </span>
              {syncedRecBundle.freshness.hasObservation && (
                <span
                  className={`rounded px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
                    syncedRecBundle.freshness.isFresh
                      ? 'bg-[#0F766E]/15 text-[var(--uf-good-fg)]'
                      : 'bg-[#B45309]/15 text-[var(--uf-warning-fg)]'
                  }`}
                >
                  {syncedRecBundle.freshness.isFresh
                    ? `Fresh (${syncedRecBundle.freshness.ageSec ?? 0}s)`
                    : `Stale (${syncedRecBundle.freshness.ageSec ?? '?'}s)`}
                </span>
              )}
              <span
                className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                  advisoryRecommendation.safetyStatus === 'EMERGENCY_PREEMPT' ||
                  advisoryRecommendation.safetyStatus === 'SAFETY_BLOCK_SPILLBACK'
                    ? 'bg-[#BA1A1A]/15 text-[var(--uf-error-fg)]'
                    : advisoryRecommendation.safetyStatus === 'SAFETY_BLOCK_BOUNDS'
                      ? 'bg-[#B45309]/15 text-[var(--uf-warning-fg)]'
                      : 'bg-[#0F766E]/15 text-[var(--uf-good-fg)]'
                }`}
              >
                {advisoryRecommendation.safetyLabel}
              </span>
            </div>
          </div>
          <p className="text-sm font-medium text-[var(--uf-text-primary)]">
            {advisoryRecommendation.headline}
          </p>
          <p className="text-[var(--uf-text-secondary)]">{advisoryRecommendation.reason}</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono tabular-nums text-[var(--uf-text-secondary)]">
            <span>
              Phase: {advisoryRecommendation.activeAxis ?? '—'}{' '}
              {advisoryRecommendation.currentPhase ?? '—'} (
              {advisoryRecommendation.remainingSeconds ?? 0}s left)
            </span>
            {syncedRecBundle.directionalQueueAvailable ? (
              <span>
                Queue (sim): {advisoryRecommendation.nsQueueVehicles} NS vs{' '}
                {advisoryRecommendation.ewQueueVehicles} EW veh
              </span>
            ) : (
              <span>
                {syncedRecBundle.cameraQueueEstimate !== null
                  ? `Camera queue est. (total): ${syncedRecBundle.cameraQueueEstimate} veh${syncedRecBundle.freshness.isStale ? ' (stale)' : ''} · Directional NS/EW queue: Unavailable`
                  : 'Directional NS/EW queue: Unavailable'}
              </span>
            )}
            <span>
              Demand score: {advisoryRecommendation.nsDemandScore} NS vs{' '}
              {advisoryRecommendation.ewDemandScore} EW
            </span>
          </div>
          {matchedCanonicalObservation && (
            <CameraObservationCard
              observation={matchedCanonicalObservation}
              junctionName={selectedNode?.name ?? selectedId}
              nowMs={nowMs}
            />
          )}
          {advisoryRecommendation.sourceSummary && (
            <p className="text-[10.5px] text-[var(--uf-text-secondary)]">
              {advisoryRecommendation.sourceSummary}
            </p>
          )}
          <p className="text-[10px] text-[var(--uf-text-muted)]">
            {advisoryRecommendation.constraintsNote}
          </p>
        </div>

        {snapshot?.cityWideCoordination?.nodeStates[selectedId] && (() => {
          const cNode = snapshot.cityWideCoordination.nodeStates[selectedId];
          return (
            <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px]">
                <span className="font-sans font-medium text-[var(--uf-text-primary)]">
                  Corridor Sync:
                </span>
                <span className="text-[var(--uf-good-fg)]">
                  {snapshot.cityWideCoordination.cooperativeModeEnabled
                    ? 'Synced with nearby signals'
                    : 'Running individually'}
                </span>
                <span className="text-[var(--uf-accent-bright)]">
                  Cycle {cNode.recommendedCycleSec}s · Offset +{cNode.recommendedOffsetSec}s · Adjust{' '}
                  {cNode.recommendedGreenAdjustmentSec >= 0 ? '+' : ''}
                  {cNode.recommendedGreenAdjustmentSec}s
                </span>
                <span className="text-[var(--uf-text-secondary)]">
                  Road space {cNode.downstreamCapacityPct}% · Confidence {Math.round(cNode.confidence * 100)}%
                </span>
              </div>
              <span className="text-[11px] text-[var(--uf-text-muted)]">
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
          subtitle="Click any row to check its signal cycle, test a timing change, or see why this timing was chosen."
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
                      onClick={() => handleSelectIntersection(node.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleSelectIntersection(node.id);
                        }
                      }}
                      className={`${TABLE_TR_CLS} cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--uf-focus)] ${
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
                              ? 'text-[var(--uf-accent-bright)] font-semibold'
                              : src === 'MANUAL'
                                ? 'text-[var(--uf-info-fg)] font-semibold'
                                : 'text-[var(--uf-warning-fg)]'
                          }
                        >
                          {src === 'REAL_CV_INFERENCE'
                            ? 'CAMERA'
                            : src === 'MANUAL'
                              ? 'MANUAL'
                              : pred?.fallbackActive
                                ? 'SIM (Fallback)'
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
                              ? 'text-[var(--uf-error-fg)] font-semibold'
                              : sig?.phase === 'YELLOW'
                                ? 'text-[var(--uf-warning-fg)]'
                                : sig?.activeAxis === 'NS'
                                  ? 'text-[var(--uf-good-fg)]'
                                  : 'text-[var(--uf-accent-bright)]'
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
          subtitle="Safe limits: 15s–55s green with automatic 3s Yellow + 2s All-Red gap."
          right={<ProvenanceChip kind="MANUAL" />}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (validateGreenBounds()) {
                setConfirmOverrideOpen(true);
              }
            }}
            className="space-y-3.5 text-xs"
          >
            <label className="block space-y-1">
              <span className="text-[var(--uf-text-secondary)]">Target Intersection</span>
              <select
                value={selectedId}
                onChange={(e) => handleSelectIntersection(e.target.value)}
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
              <span className="text-[var(--uf-text-secondary)]">Controller Mode</span>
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
                <span className="text-[var(--uf-text-secondary)]">N-S Green (15–55s)</span>
                <input
                  type="number"
                  min={15}
                  max={55}
                  value={greenNs}
                  onChange={(e) => {
                    userEditedTimingRef.current = true;
                    setGreenNs(Number(e.target.value));
                  }}
                  className={`${INPUT_CLS} font-mono tabular-nums`}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[var(--uf-text-secondary)]">E-W Green (15–55s)</span>
                <input
                  type="number"
                  min={15}
                  max={55}
                  value={greenEw}
                  onChange={(e) => {
                    userEditedTimingRef.current = true;
                    setGreenEw(Number(e.target.value));
                  }}
                  className={`${INPUT_CLS} font-mono tabular-nums`}
                />
              </label>
            </div>

            <label className="inline-flex items-center gap-2 text-[var(--uf-text-primary)] cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={spillback}
                onChange={(e) => setSpillback(e.target.checked)}
                className="accent-[var(--uf-primary)]"
              />
              <span>Stop letting cars enter if road ahead is &gt;80% full</span>
            </label>

            <button
              type="submit"
              disabled={saving}
              className={`${BUTTON_PRIMARY} w-full`}
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Applying...' : 'Apply Timing Change'}</span>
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
              <span className="font-mono text-[var(--uf-accent-bright)]">{activeConfigVersion}</span>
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
              <span className="text-xs text-[var(--uf-text-muted)]">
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
              <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 text-[var(--uf-text-primary)] leading-relaxed flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-[var(--uf-accent-bright)] shrink-0 mt-0.5" />
                <span>{selectedDecision.summary}</span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2.5 font-mono tabular-nums">
                <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                  <div className="text-[11px] font-sans text-[var(--uf-text-secondary)]">Selected Green</div>
                  <div className="text-sm font-semibold text-[var(--uf-good-fg)] mt-0.5">
                    {selectedDecision.calculation.selectedGreenSec}s ({selectedDecision.approachAxis})
                  </div>
                </div>
                <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                  <div className="text-[11px] font-sans text-[var(--uf-text-secondary)]">Queue Pressure</div>
                  <div className="text-sm font-semibold text-[var(--uf-text-primary)] mt-0.5">
                    {selectedDecision.inputs.estimatedQueuePressure}
                  </div>
                  <div className="text-[10px] text-[var(--uf-text-muted)]">
                    Q={selectedDecision.inputs.queueOnSelectedAxis} vs {selectedDecision.inputs.queueOnOpposingAxis}
                  </div>
                </div>
                <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                  <div className="text-[11px] font-sans text-[var(--uf-text-secondary)]">
                    Arrivals ({selectedDecision.inputs.predictionHorizonSec}s)
                  </div>
                  <div className="text-sm font-semibold text-[var(--uf-accent-bright)] mt-0.5">
                    {selectedDecision.inputs.predictedArrivalsInHorizon} veh
                  </div>
                  <div className="text-[10px] text-[var(--uf-text-muted)]">
                    {selectedDecision.inputs.currentArrivalRateVehPerMin} veh/min
                  </div>
                </div>
                <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                  <div className="text-[11px] font-sans text-[var(--uf-text-secondary)]">Downstream Cap</div>
                  <div
                    className={`text-sm font-semibold mt-0.5 ${
                      selectedDecision.inputs.spillbackRiskLevel === 'high'
                        ? 'text-[var(--uf-error-fg)]'
                        : selectedDecision.inputs.spillbackRiskLevel === 'moderate'
                          ? 'text-[var(--uf-warning-fg)]'
                          : 'text-[var(--uf-good-fg)]'
                    }`}
                  >
                    {selectedDecision.inputs.downstreamReceivingCapacityPct}% free
                  </div>
                  <div className="text-[10px] text-[var(--uf-text-muted)]">
                    Spillback: {selectedDecision.inputs.spillbackRiskLevel}
                  </div>
                </div>
                <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                  <div className="text-[11px] font-sans text-[var(--uf-text-secondary)]">Camera Confidence</div>
                  <div className="text-sm font-semibold text-[var(--uf-accent-bright)] mt-0.5">
                    {selectedDecision.inputs.cameraConfidence !== null
                      ? `${Math.round(selectedDecision.inputs.cameraConfidence * 100)}%`
                      : 'N/A'}
                  </div>
                  <div className="text-[10px] text-[var(--uf-text-muted)]">
                    {selectedDecision.inputs.telemetryFreshnessSec !== null
                      ? `Age ${selectedDecision.inputs.telemetryFreshnessSec}s`
                      : selectedDecision.dataProvenance}
                  </div>
                </div>
                <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                  <div className="text-[11px] font-sans text-[var(--uf-text-secondary)]">Unclamped Target</div>
                  <div className="text-sm font-semibold text-[var(--uf-text-primary)] mt-0.5">
                    {selectedDecision.calculation.unclampedTargetSec}s
                  </div>
                  <div className="text-[10px] text-[var(--uf-text-muted)]">
                    Bounds {selectedDecision.calculation.minGreenFloorSec}–{selectedDecision.calculation.maxGreenCeilingSec}s
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 space-y-2.5">
                  <div className="font-semibold text-[var(--uf-text-primary)]">
                    Active Constraints &amp; Timing Calculation
                  </div>
                  <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                    {selectedDecision.constraintsApplied.map((c) => (
                      <span
                        key={c}
                        className={`px-2 py-0.5 rounded border ${
                          c.includes('SPILLBACK') || c.includes('EMERGENCY')
                            ? 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[var(--uf-warning-fg)]'
                            : 'border-[var(--uf-border)] bg-[var(--uf-card)] text-[var(--uf-text-secondary)]'
                        }`}
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-[11px] text-[var(--uf-text-secondary)] pt-1">
                    <div>Base green: {selectedDecision.calculation.baseGreenSec}s</div>
                    <div>Queue adj: +{selectedDecision.calculation.queuePressureAdjustmentSec}s</div>
                    <div>Arrival adj: +{selectedDecision.calculation.arrivalPressureAdjustmentSec}s</div>
                    <div>Downstream adj: {selectedDecision.calculation.downstreamCapacityAdjustmentSec}s</div>
                    <div>Congestion adj: {selectedDecision.calculation.congestionAdjustmentSec}s</div>
                    <div>Coord offset adj: {selectedDecision.calculation.coordinationAdjustmentSec}s</div>
                  </div>
                </div>

                <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 space-y-2">
                  <div className="font-semibold text-[var(--uf-text-primary)]">
                    Why This Duration Over Alternatives
                  </div>
                  <div className="space-y-2">
                    {selectedDecision.alternativesConsidered.map((alt) => (
                      <div
                        key={alt.optionId}
                        className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-card)] p-2.5 space-y-0.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-[var(--uf-text-primary)] font-medium">
                          <span>{alt.label}</span>
                          <span className="font-mono text-[11px] text-[var(--uf-accent-bright)]">
                            Δ {alt.deltaFromSelectedSec >= 0 ? '+' : ''}
                            {alt.deltaFromSelectedSec}s
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--uf-text-secondary)] leading-relaxed">
                          {alt.reasonNotSelected}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {savedExplanations.length > 0 && (
                <div className="border-t border-[var(--uf-border)] pt-3 space-y-2">
                  <div className="text-xs font-medium text-[var(--uf-text-primary)]">
                    Archived Decision Explanations (Cloud SQL PostgreSQL: {savedExplanations.length})
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {savedExplanations.slice(0, 4).map((rec) => (
                      <div
                        key={rec.id}
                        className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2.5 text-[11px] space-y-1"
                      >
                        <div className="flex items-center justify-between font-mono text-[var(--uf-text-primary)]">
                          <span>
                            {rec.intersectionId} · {rec.approachAxis} · {rec.selectedGreenSec}s
                          </span>
                          <span className="text-[var(--uf-accent-bright)]">{rec.activeSource}</span>
                        </div>
                        <div className="text-[var(--uf-text-secondary)] line-clamp-2">{rec.explanationSummary}</div>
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
