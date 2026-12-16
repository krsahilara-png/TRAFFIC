import { useState } from 'react';
import type { User } from 'firebase/auth';
import { AlertTriangle, CheckCircle2, Info, Save, ShieldAlert } from 'lucide-react';
import { DataProvenanceLine } from '../components/DataProvenanceLine.tsx';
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
    desc: 'Dynamically adjusts 15s–55s green splits proportional to live directional queues.',
  },
  {
    id: 'coordinated',
    label: 'Coordinated Green Wave',
    desc: 'Extends adaptive control with neighbor corridor progression offsets.',
  },
  {
    id: 'drl_experimental',
    label: 'DRL Policy (Experimental)',
    desc: 'Linear value-function pressure heuristic previewing RL phase selection.',
  },
];

export function SignalControlPage({
  network,
  snapshot,
  onSnapshotUpdate,
  user,
  savedExplanations = [],
  onRefreshDb,
}: SignalControlPageProps) {
  const [selectedId, setSelectedId] = useState(network.intersections[6]?.id ?? 'board-office');
  const [overrideMode, setOverrideMode] = useState<SignalControlMode>('manual');
  const [greenNs, setGreenNs] = useState(34);
  const [greenEw, setGreenEw] = useState(26);
  const [spillback, setSpillback] = useState(true);
  const [saving, setSaving] = useState(false);
  const [controlBusy, setControlBusy] = useState(false);
  const [controlError, setControlError] = useState<string | null>(null);
  const [savingExplanation, setSavingExplanation] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [explanationFeedback, setExplanationFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const selectedDecision = snapshot?.explainableAi?.latestDecisionsByIntersection[selectedId];
  const activeConfigVersion = snapshot?.explainableAi?.activeConfigVersion ?? 'v0-baseline';

  const handleSaveDecisionExplanation = async () => {
    if (!selectedDecision || !user) return;
    setSavingExplanation(true);
    setExplanationFeedback(null);
    try {
      await persistSignalDecisionExplanation(selectedDecision);
      await onRefreshDb();
      setExplanationFeedback({
        type: 'success',
        text: 'Signal decision explanation archived to Cloud SQL PostgreSQL.',
      });
    } catch (err) {
      setExplanationFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save decision explanation.',
      });
    } finally {
      setSavingExplanation(false);
    }
  };

  const handleNetworkModeChange = async (mode: SignalControlMode) => {
    setControlBusy(true);
    setControlError(null);
    try {
      const snap = await updateSimulationControl({ networkControlMode: mode });
      onSnapshotUpdate(snap);
    } catch (err) {
      setControlError(err instanceof Error ? err.message : 'Failed to switch network control mode.');
    } finally {
      setControlBusy(false);
    }
  };

  const handleToggleSpillback = async () => {
    setControlBusy(true);
    setControlError(null);
    try {
      const next = !(snapshot?.spillbackGuardEnabled ?? true);
      const snap = await updateSimulationControl({ spillbackGuardEnabled: next });
      onSnapshotUpdate(snap);
    } catch (err) {
      setControlError(err instanceof Error ? err.message : 'Failed to toggle spillback guard.');
    } finally {
      setControlBusy(false);
    }
  };

  const handleSaveOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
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
        setFeedback({ type: 'success', text: 'Signal timing override persisted to PostgreSQL.' });
      } else {
        setFeedback({
          type: 'success',
          text: 'Applied to live simulation session (sign in to persist to PostgreSQL).',
        });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to apply signal override.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div>
          <h2 className="text-xl font-semibold text-slate-50">
            Adaptive Signal Control &amp; Spillback Guard
          </h2>
          <DataProvenanceLine
            source="SIMULATED"
            details={[
              `Active policy: ${snapshot?.networkControlMode ?? 'adaptive'}`,
              `Spillback prevention: ${snapshot?.spillbackGuardEnabled ? 'Enabled (>80% gate)' : 'Disabled'}`,
            ]}
            className="mt-1"
          />
        </div>

        <button
          type="button"
          disabled={controlBusy}
          onClick={handleToggleSpillback}
          className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-md border text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-50 ${
            snapshot?.spillbackGuardEnabled
              ? 'border-emerald-700/80 bg-emerald-950/40 text-emerald-300 hover:bg-emerald-950/70'
              : 'border-amber-700/80 bg-amber-950/40 text-amber-300 hover:bg-amber-950/70'
          }`}
        >
          <ShieldAlert className="w-4 h-4" />
          <span>
            Spillback Prevention: {snapshot?.spillbackGuardEnabled ? 'ON' : 'OFF'}
          </span>
        </button>
      </div>

      {controlError && (
        <div className="rounded-md bg-red-950/50 border border-red-800/70 px-4 py-2.5 text-xs text-red-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
          <span>{controlError}</span>
        </div>
      )}

      {/* Network Strategy Selector */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {CONTROL_MODES.map((m) => {
          const active = snapshot?.networkControlMode === m.id;
          return (
            <button
              key={m.id}
              type="button"
              disabled={controlBusy}
              onClick={() => handleNetworkModeChange(m.id)}
              className={`text-left rounded-lg p-4 border transition-colors disabled:opacity-60 ${
                active
                  ? 'border-blue-500 bg-blue-950/30 text-slate-50'
                  : 'border-slate-800 bg-[#111827] hover:border-slate-700 text-slate-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold">{m.label}</span>
                {active && <span className="text-[11px] text-blue-400 font-medium">Active</span>}
              </div>
              <p className="mt-1.5 text-xs text-slate-400 leading-relaxed">{m.desc}</p>
            </button>
          );
        })}
      </div>

      {/* Predictive Control & Safety Interlock Summary */}
      <div className="rounded-lg bg-[#111827] border border-slate-800 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="text-slate-300 font-medium">Predictive Telemetry Control:</span>
          <span className="font-mono text-cyan-400">
            {snapshot?.predictiveControl?.activeCameraIntersections.length ?? 0} REAL_CV_INFERENCE
          </span>
          <span className="font-mono text-amber-400">
            {snapshot?.predictiveControl?.fallbackIntersections.length ?? 0} Fallback→SIMULATION
          </span>
          <span className="font-mono text-violet-400">
            {snapshot?.predictiveControl?.manualIntersections.length ?? 0} MANUAL
          </span>
          <span className="font-mono text-slate-400">
            Rejected packets: {snapshot?.predictiveControl?.totalRejectedPackets ?? 0}
          </span>
        </div>
        <div className="text-[11px] text-slate-400">
          Safety interlocks immutable: GREEN → YELLOW (3s) → ALL_RED (2s) · 15s–55s pedestrian bounds
        </div>
      </div>

      {/* Module 7: Cooperative Green-Wave Offset & Safety Precedence Strip */}
      {snapshot?.cityWideCoordination?.nodeStates[selectedId] && (() => {
        const cNode = snapshot.cityWideCoordination.nodeStates[selectedId];
        return (
          <div className="rounded-lg bg-[#0B1120] border border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px]">
              <span className="font-sans font-medium text-slate-200">
                Cooperative Offset ({cNode.intersectionName}):
              </span>
              <span className="text-emerald-400">
                {snapshot.cityWideCoordination.cooperativeModeEnabled ? 'COOPERATIVE ON' : 'INDIVIDUAL FALLBACK'}
              </span>
              <span className="text-cyan-300">
                Cycle {cNode.recommendedCycleSec}s · Offset +{cNode.recommendedOffsetSec}s · Adj{' '}
                {cNode.recommendedGreenAdjustmentSec >= 0 ? '+' : ''}
                {cNode.recommendedGreenAdjustmentSec}s
              </span>
              <span className="text-slate-400">
                Recv Cap {cNode.downstreamCapacityPct}% · Conf {Math.round(cNode.confidence * 100)}%
              </span>
            </div>
            <span className="text-[11px] text-slate-500">
              Precedence: Emergency &gt; Manual &gt; Local Safety Interlocks &gt; Cooperative Offset
            </span>
          </div>
        );
      })()}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Live Signal Matrix */}
        <div className="xl:col-span-8 rounded-lg bg-[#111827] border border-slate-800 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800 text-sm font-semibold text-slate-100">
            Live Intersection Signal Phases (Simulated)
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-[#0D1424] text-slate-400">
                  <th className="py-2.5 px-4 font-medium">Junction</th>
                  <th className="py-2.5 px-4 font-medium">Active Source</th>
                  <th className="py-2.5 px-4 font-medium">Mode</th>
                  <th className="py-2.5 px-4 font-medium">Phase</th>
                  <th className="py-2.5 px-4 font-medium text-right">Countdown</th>
                  <th className="py-2.5 px-4 font-medium">Decision Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {network.intersections.map((node) => {
                  const sig = snapshot?.signals[node.id];
                  const pred = snapshot?.predictiveControl?.trafficStates[node.id];
                  const src = pred?.activeControlSource ?? sig?.activeControlSource ?? 'SIMULATION';
                  return (
                    <tr
                      key={node.id}
                      onClick={() => setSelectedId(node.id)}
                      className={`cursor-pointer transition-colors ${
                        selectedId === node.id ? 'bg-blue-600/15' : 'hover:bg-slate-800/30'
                      }`}
                    >
                      <td className="py-2.5 px-4 font-medium text-slate-200 whitespace-nowrap">
                        {node.name}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] whitespace-nowrap">
                        <span
                          className={
                            src === 'REAL_CV_INFERENCE'
                              ? 'text-cyan-400 font-semibold'
                              : src === 'MANUAL'
                                ? 'text-violet-400 font-semibold'
                                : pred?.fallbackActive
                                  ? 'text-amber-400 font-semibold'
                                  : 'text-sky-400'
                          }
                        >
                          {src === 'REAL_CV_INFERENCE'
                            ? 'REAL_CV'
                            : src === 'MANUAL'
                              ? 'MANUAL'
                              : pred?.fallbackActive
                                ? 'FALLBACK→SIM'
                                : 'SIMULATION'}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-slate-400 capitalize whitespace-nowrap">
                        {sig?.controlMode.replace('_', ' ') ?? '—'}
                      </td>
                      <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                        <span
                          className={
                            sig?.phase === 'ALL_RED'
                              ? 'text-red-400 font-semibold'
                              : sig?.emergencyPreempted
                                ? 'text-red-400 font-semibold'
                                : sig?.phase === 'YELLOW'
                                  ? 'text-amber-400'
                                  : sig?.activeAxis === 'NS'
                                    ? 'text-emerald-400'
                                    : 'text-blue-400'
                          }
                        >
                          {sig
                            ? sig.phase === 'ALL_RED'
                              ? `ALL-RED → ${sig.nextAxis}`
                              : `${sig.activeAxis} ${sig.phase}`
                            : '—'}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-200">
                        {sig ? `${sig.remainingSeconds}s` : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-slate-400 max-w-xs truncate">
                        {sig?.lastDecisionReason ?? '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Per-Intersection Operator Override Form */}
        <form
          onSubmit={handleSaveOverride}
          className="xl:col-span-4 rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4"
        >
          <div>
            <h3 className="text-sm font-semibold text-slate-100">Intersection Timing Override</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Safe bounds enforced: 15s pedestrian minimum to 55s maximum green with 3s Yellow + 2s All-Red clearance.
            </p>
          </div>

          <div className="space-y-3 text-xs">
            <label className="block space-y-1">
              <span className="text-slate-400">Target Intersection</span>
              <select
                value={selectedId}
                onChange={(e) => setSelectedId(e.target.value)}
                className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
              >
                {network.intersections.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-slate-400">Controller Mode</span>
              <select
                value={overrideMode}
                onChange={(e) => setOverrideMode(e.target.value as SignalControlMode)}
                className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
              >
                <option value="manual">Manual Fixed Override</option>
                <option value="adaptive">Adaptive Queue</option>
                <option value="coordinated">Coordinated Green Wave</option>
                <option value="fixed">Fixed-Time</option>
              </select>
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-slate-400">N-S Green (15-55s)</span>
                <input
                  type="number"
                  min={15}
                  max={55}
                  value={greenNs}
                  onChange={(e) => setGreenNs(Number(e.target.value))}
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100 font-mono tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-slate-400">E-W Green (15-55s)</span>
                <input
                  type="number"
                  min={15}
                  max={55}
                  value={greenEw}
                  onChange={(e) => setGreenEw(Number(e.target.value))}
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100 font-mono tabular-nums"
                />
              </label>
            </div>

            <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={spillback}
                onChange={(e) => setSpillback(e.target.checked)}
                className="accent-blue-600"
              />
              <span>Enable downstream spillback gating (&gt;80% occupancy)</span>
            </label>
          </div>

          {feedback && (
            <div
              className={`rounded-md border px-3 py-2 text-xs flex items-center gap-2 ${
                feedback.type === 'error'
                  ? 'border-red-800/70 bg-red-950/40 text-red-200'
                  : 'border-emerald-800/60 bg-emerald-950/30 text-emerald-200'
              }`}
            >
              {feedback.type === 'error' ? (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-red-400" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Applying...' : 'Apply Signal Override'}</span>
          </button>
        </form>
      </div>

      {/* Module 6: Explainable Signal Decision Engine Panel */}
      <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <div>
            <div className="flex items-center gap-2">
              <Info className="w-4 h-4 text-cyan-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                Explainable Signal Decision Inspector —{' '}
                {selectedDecision?.intersectionName ?? selectedId}
              </h3>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Generated directly from live controller inputs, safety interlocks, and counterfactual timing comparisons · Active config:{' '}
              <span className="font-mono text-cyan-300">{activeConfigVersion}</span>
            </p>
          </div>

          {user && selectedDecision ? (
            <button
              type="button"
              disabled={savingExplanation}
              onClick={handleSaveDecisionExplanation}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingExplanation ? 'Saving...' : 'Save Explanation to PostgreSQL'}</span>
            </button>
          ) : (
            <span className="text-xs text-slate-500">
              {user ? 'Awaiting next signal phase transition...' : 'Sign in to archive decision records'}
            </span>
          )}
        </div>

        {explanationFeedback && (
          <div
            className={`rounded-md border px-3 py-2 text-xs flex items-center gap-2 ${
              explanationFeedback.type === 'error'
                ? 'border-red-800/70 bg-red-950/40 text-red-200'
                : 'border-emerald-800/60 bg-emerald-950/30 text-emerald-200'
            }`}
          >
            {explanationFeedback.type === 'error' ? (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-red-400" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
            )}
            <span>{explanationFeedback.text}</span>
          </div>
        )}

        {!selectedDecision ? (
          <div className="py-6 text-xs text-slate-400">
            Select an intersection above to inspect its latest signal allocation explanation.
          </div>
        ) : (
          <div className="space-y-4 text-xs">
            <div className="rounded-md bg-[#0B1120] border border-slate-800 p-3.5 text-slate-200 leading-relaxed">
              {selectedDecision.summary}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-6 gap-2.5 font-mono tabular-nums">
              <div className="rounded bg-[#0B1120] border border-slate-800 p-2.5">
                <div className="text-[11px] font-sans text-slate-400">Selected Green</div>
                <div className="text-sm font-semibold text-emerald-400 mt-0.5">
                  {selectedDecision.calculation.selectedGreenSec}s ({selectedDecision.approachAxis})
                </div>
              </div>
              <div className="rounded bg-[#0B1120] border border-slate-800 p-2.5">
                <div className="text-[11px] font-sans text-slate-400">Queue Pressure</div>
                <div className="text-sm font-semibold text-slate-100 mt-0.5">
                  {selectedDecision.inputs.estimatedQueuePressure}
                </div>
                <div className="text-[10px] text-slate-500">
                  Q={selectedDecision.inputs.queueOnSelectedAxis} vs {selectedDecision.inputs.queueOnOpposingAxis}
                </div>
              </div>
              <div className="rounded bg-[#0B1120] border border-slate-800 p-2.5">
                <div className="text-[11px] font-sans text-slate-400">
                  Predicted Arrivals ({selectedDecision.inputs.predictionHorizonSec}s)
                </div>
                <div className="text-sm font-semibold text-sky-400 mt-0.5">
                  {selectedDecision.inputs.predictedArrivalsInHorizon} veh
                </div>
                <div className="text-[10px] text-slate-500">
                  {selectedDecision.inputs.currentArrivalRateVehPerMin} veh/min
                </div>
              </div>
              <div className="rounded bg-[#0B1120] border border-slate-800 p-2.5">
                <div className="text-[11px] font-sans text-slate-400">Downstream Capacity</div>
                <div
                  className={`text-sm font-semibold mt-0.5 ${
                    selectedDecision.inputs.spillbackRiskLevel === 'high'
                      ? 'text-red-400'
                      : selectedDecision.inputs.spillbackRiskLevel === 'moderate'
                        ? 'text-amber-400'
                        : 'text-emerald-400'
                  }`}
                >
                  {selectedDecision.inputs.downstreamReceivingCapacityPct}% free
                </div>
                <div className="text-[10px] text-slate-500">
                  Spillback: {selectedDecision.inputs.spillbackRiskLevel}
                </div>
              </div>
              <div className="rounded bg-[#0B1120] border border-slate-800 p-2.5">
                <div className="text-[11px] font-sans text-slate-400">Camera Confidence</div>
                <div className="text-sm font-semibold text-cyan-400 mt-0.5">
                  {selectedDecision.inputs.cameraConfidence !== null
                    ? `${Math.round(selectedDecision.inputs.cameraConfidence * 100)}%`
                    : 'N/A'}
                </div>
                <div className="text-[10px] text-slate-500">
                  {selectedDecision.inputs.telemetryFreshnessSec !== null
                    ? `Age ${selectedDecision.inputs.telemetryFreshnessSec}s`
                    : selectedDecision.dataProvenance}
                </div>
              </div>
              <div className="rounded bg-[#0B1120] border border-slate-800 p-2.5">
                <div className="text-[11px] font-sans text-slate-400">Unclamped Target</div>
                <div className="text-sm font-semibold text-slate-200 mt-0.5">
                  {selectedDecision.calculation.unclampedTargetSec}s
                </div>
                <div className="text-[10px] text-slate-500">
                  Bounds {selectedDecision.calculation.minGreenFloorSec}–{selectedDecision.calculation.maxGreenCeilingSec}s
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Constraints & Calculation Breakdown */}
              <div className="rounded-md bg-[#0B1120] border border-slate-800 p-3.5 space-y-2.5">
                <div className="font-semibold text-slate-200">
                  Active Constraints &amp; Timing Calculation
                </div>
                <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                  {selectedDecision.constraintsApplied.map((c) => (
                    <span
                      key={c}
                      className={`px-2 py-0.5 rounded border ${
                        c.includes('SPILLBACK') || c.includes('EMERGENCY')
                          ? 'border-amber-700/80 bg-amber-950/40 text-amber-300'
                          : 'border-slate-700 bg-slate-900 text-slate-300'
                      }`}
                    >
                      {c}
                    </span>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-[11px] text-slate-400 pt-1">
                  <div>Base green: {selectedDecision.calculation.baseGreenSec}s</div>
                  <div>Queue adj: +{selectedDecision.calculation.queuePressureAdjustmentSec}s</div>
                  <div>Arrival adj: +{selectedDecision.calculation.arrivalPressureAdjustmentSec}s</div>
                  <div>Downstream adj: {selectedDecision.calculation.downstreamCapacityAdjustmentSec}s</div>
                  <div>Congestion adj: {selectedDecision.calculation.congestionAdjustmentSec}s</div>
                  <div>Coord offset adj: {selectedDecision.calculation.coordinationAdjustmentSec}s</div>
                </div>
              </div>

              {/* Counterfactual Alternatives */}
              <div className="rounded-md bg-[#0B1120] border border-slate-800 p-3.5 space-y-2">
                <div className="font-semibold text-slate-200">
                  Why This Duration Over Alternatives
                </div>
                <div className="space-y-2">
                  {selectedDecision.alternativesConsidered.map((alt) => (
                    <div
                      key={alt.optionId}
                      className="rounded border border-slate-800 bg-[#111827] p-2.5 space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-slate-200 font-medium">
                        <span>{alt.label}</span>
                        <span className="font-mono text-[11px] text-slate-400">
                          Δ {alt.deltaFromSelectedSec >= 0 ? '+' : ''}
                          {alt.deltaFromSelectedSec}s
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 leading-relaxed">
                        {alt.reasonNotSelected}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {savedExplanations.length > 0 && (
              <div className="border-t border-slate-800 pt-3 space-y-2">
                <div className="text-xs font-medium text-slate-300">
                  Archived Decision Explanations (Cloud SQL PostgreSQL: {savedExplanations.length})
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {savedExplanations.slice(0, 4).map((rec) => (
                    <div
                      key={rec.id}
                      className="rounded bg-[#0B1120] border border-slate-800 p-2.5 text-[11px] space-y-1"
                    >
                      <div className="flex items-center justify-between font-mono text-slate-200">
                        <span>
                          {rec.intersectionId} · {rec.approachAxis} · {rec.selectedGreenSec}s
                        </span>
                        <span className="text-cyan-400">{rec.activeSource}</span>
                      </div>
                      <div className="text-slate-400 line-clamp-2">{rec.explanationSummary}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
