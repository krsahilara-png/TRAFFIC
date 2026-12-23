import { useState } from 'react';
import type { User } from 'firebase/auth';
import {
  CheckCircle2,
  FlaskConical,
  History,
  RotateCcw,
  Save,
} from 'lucide-react';
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  CollapsibleDetails,
  DataTableContainer,
  EmptyState,
  INPUT_CLS,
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
  activateOrRollbackParameterConfigApi,
  applyControllerParametersApi,
  persistBenchmarkRun,
  persistOptimizationExperiment,
  persistParameterConfig,
  runBenchmarkApi,
  runOptimizationExperimentApi,
  setCooperativeModeApi,
  updateSimulationControl,
} from '../services/api.ts';
import type { NetworkOptimizationExperimentRecord } from '../coordination/types.ts';
import {
  CONTROLLER_PARAMETER_BOUNDS,
  DEFAULT_CONTROLLER_PARAMETERS,
} from '../explainability/parameters.ts';
import type {
  ControllerParameters,
  OptimizationExperimentRecord,
  OptimizationExperimentResult,
  OptimizationParameterConfigRecord,
} from '../explainability/types.ts';
import type { RecordedTelemetryEvent } from '../predictive/types.ts';
import type {
  BenchmarkResult,
  BhopalNetworkGraph,
  SimulationSnapshot,
} from '../types/traffic.ts';

interface SimulationLabPageProps {
  network?: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  onSnapshotUpdate: (snap: SimulationSnapshot) => void;
  latestBenchmark: BenchmarkResult | null;
  onBenchmarkComplete: (res: BenchmarkResult) => void;
  recordedCvTrace?: RecordedTelemetryEvent[];
  user: User | null;
  savedBenchmarks: {
    id: number;
    name: string;
    seed: number;
    demandMultiplier: number;
    steps: number;
    fixedAvgWaitSec: number;
    adaptiveAvgWaitSec: number;
    fixedThroughput: number;
    adaptiveThroughput: number;
    waitReductionPct: number;
    createdAt: string;
  }[];
  savedParameterConfigs?: OptimizationParameterConfigRecord[];
  savedExperiments?: OptimizationExperimentRecord[];
  savedNetworkExperiments?: NetworkOptimizationExperimentRecord[];
  onRefreshDb: () => Promise<void>;
}

export function SimulationLabPage({
  network,
  snapshot,
  onSnapshotUpdate,
  latestBenchmark,
  onBenchmarkComplete,
  recordedCvTrace = [],
  user,
  savedBenchmarks,
  savedParameterConfigs = [],
  savedExperiments = [],
  savedNetworkExperiments = [],
  onRefreshDb,
}: SimulationLabPageProps) {
  const { pushToast } = useToast();
  const [seed, setSeed] = useState(202604);
  const [demand, setDemand] = useState(snapshot?.demandMultiplier ?? 1.2);
  const [steps, setSteps] = useState(120);
  const [adaptiveMode, setAdaptiveMode] = useState<'adaptive' | 'coordinated' | 'drl_experimental'>('coordinated');
  const [runName, setRunName] = useState('Bhopal Peak Demand Experiment');
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [coopBusy, setCoopBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [targetIntersectionId, setTargetIntersectionId] = useState('board-office');
  const [tunedParams, setTunedParams] = useState<ControllerParameters>(
    snapshot?.explainableAi?.activeParameters ?? { ...DEFAULT_CONTROLLER_PARAMETERS },
  );
  const [configVersionLabel, setConfigVersionLabel] = useState('v1-tuned');
  const [configName, setConfigName] = useState('Bhopal Corridor Tuned Weights');
  const [runningOpt, setRunningOpt] = useState(false);
  const [optResult, setOptResult] = useState<OptimizationExperimentResult | null>(null);
  const [optFeedback, setOptFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [savingOpt, setSavingOpt] = useState(false);

  const handleParamChange = (key: keyof ControllerParameters, value: number) => {
    setTunedParams((prev) => ({ ...prev, [key]: value }));
  };

  const handleApplyParametersToLive = async () => {
    setOptFeedback(null);
    try {
      const res = await applyControllerParametersApi({
        parameters: tunedParams,
        versionLabel: configVersionLabel,
      });
      onSnapshotUpdate(res.snapshot);
      const text = `Applied bounded parameter config "${res.versionLabel}" to live simulation sandbox.`;
      setOptFeedback({ type: 'success', text });
      pushToast({ tone: 'success', title: 'Parameters applied', detail: res.versionLabel });
    } catch (err) {
      const text = err instanceof Error ? err.message : 'Failed to apply parameters.';
      setOptFeedback({ type: 'error', text });
      pushToast({ tone: 'error', title: 'Apply failed', detail: text });
    }
  };

  const handleResetParametersToBaseline = async () => {
    setOptFeedback(null);
    try {
      const res = await applyControllerParametersApi({ reset: true });
      setTunedParams({ ...res.parameters });
      setConfigVersionLabel(res.versionLabel);
      onSnapshotUpdate(res.snapshot);
      setOptFeedback({
        type: 'success',
        text: 'Rolled back live controller parameters to baseline v0-baseline.',
      });
      pushToast({ tone: 'info', title: 'Rolled back to v0-baseline' });
    } catch (err) {
      const text = err instanceof Error ? err.message : 'Failed to reset parameters.';
      setOptFeedback({ type: 'error', text });
      pushToast({ tone: 'error', title: 'Rollback failed', detail: text });
    }
  };

  const handleRunOptimization = async () => {
    setRunningOpt(true);
    setOptFeedback(null);
    try {
      const optSteps = Math.min(180, Math.max(30, steps));
      const normalizedRecorded =
        recordedCvTrace.length > 0
          ? recordedCvTrace.map((ev, idx) => ({
              ...ev,
              step: Math.min(optSteps, Math.max(1, Math.round(ev.step || idx * 5 + 1))),
            }))
          : undefined;
      const res = await runOptimizationExperimentApi({
        name: `${runName} (Bounded Optimization)`,
        seed,
        demandMultiplier: demand,
        steps: optSteps,
        targetIntersectionId,
        recordedTelemetry: normalizedRecorded,
        baselineParameters: DEFAULT_CONTROLLER_PARAMETERS,
        customCandidates: [{ label: `Current Tuned (${configVersionLabel})`, parameters: tunedParams }],
      });
      setOptResult(res);
      setTunedParams({ ...res.recommendedParameters });
      setConfigVersionLabel(res.recommendedVersion);
      setOptFeedback({
        type: 'success',
        text: `Evaluated ${res.candidatesEvaluated.length} bounded configs (hash ${res.reproducibilityHash}, safety: ${res.allSafetyInvariantsPassed ? '0 violations' : 'FAIL'}).`,
      });
      pushToast({ tone: 'success', title: 'Bounded optimization complete' });
    } catch (err) {
      const text = err instanceof Error ? err.message : 'Optimization experiment failed.';
      setOptFeedback({ type: 'error', text });
      pushToast({ tone: 'error', title: 'Optimization failed', detail: text });
    } finally {
      setRunningOpt(false);
    }
  };

  const handleSaveParameterConfigToDb = async () => {
    if (!user) return;
    setSavingOpt(true);
    setOptFeedback(null);
    try {
      await persistParameterConfig({
        versionLabel: configVersionLabel,
        name: configName,
        parameters: tunedParams,
        activate: true,
        notes: optResult
          ? `From optimization ${optResult.reproducibilityHash} (seed ${optResult.seed}, demand ${optResult.demandMultiplier}x)`
          : 'Operator bounded configuration',
      });
      await onRefreshDb();
      setOptFeedback({
        type: 'success',
        text: `Saved & activated parameter config "${configVersionLabel}" in Cloud SQL PostgreSQL.`,
      });
      pushToast({ tone: 'success', title: 'Parameter version saved' });
    } catch (err) {
      const text = err instanceof Error ? err.message : 'Failed to save parameter config.';
      setOptFeedback({ type: 'error', text });
      pushToast({ tone: 'error', title: 'Save failed', detail: text });
    } finally {
      setSavingOpt(false);
    }
  };

  const handleSaveOptimizationExperiment = async () => {
    if (!user || !optResult) return;
    setSavingOpt(true);
    setOptFeedback(null);
    try {
      await persistOptimizationExperiment({
        name: optResult.name,
        seed: optResult.seed,
        demandMultiplier: optResult.demandMultiplier,
        steps: optResult.steps,
        telemetrySource: optResult.telemetrySource,
        configVersion: optResult.recommendedVersion,
        baselineConfigVersion: optResult.baselineVersion,
        bestParameters: optResult.recommendedParameters,
        candidateSummaries: optResult.candidatesEvaluated,
        safetyViolations: optResult.allSafetyInvariantsPassed ? 0 : 1,
        assessment: optResult.assessment,
      });
      await onRefreshDb();
      setOptFeedback({
        type: 'success',
        text: 'Optimization experiment persisted to Cloud SQL PostgreSQL.',
      });
      pushToast({ tone: 'success', title: 'Experiment saved to Cloud SQL' });
    } catch (err) {
      const text = err instanceof Error ? err.message : 'Failed to save experiment.';
      setOptFeedback({ type: 'error', text });
      pushToast({ tone: 'error', title: 'Save failed', detail: text });
    } finally {
      setSavingOpt(false);
    }
  };

  const handleActivateOrRollbackConfig = async (cfg: OptimizationParameterConfigRecord) => {
    if (!user) return;
    setOptFeedback(null);
    try {
      await activateOrRollbackParameterConfigApi(cfg.id, true);
      setTunedParams({ ...cfg.parameters });
      setConfigVersionLabel(cfg.versionLabel);
      await onRefreshDb();
      setOptFeedback({
        type: 'success',
        text: `Activated / rolled back to config "${cfg.versionLabel}" from Cloud SQL.`,
      });
      pushToast({ tone: 'success', title: `Activated ${cfg.versionLabel}` });
    } catch (err) {
      const text = err instanceof Error ? err.message : 'Rollback failed.';
      setOptFeedback({ type: 'error', text });
      pushToast({ tone: 'error', title: 'Rollback failed', detail: text });
    }
  };

  const handleApplyLiveDemand = async (nextDemand: number) => {
    setDemand(nextDemand);
    try {
      const snap = await updateSimulationControl({ demandMultiplier: nextDemand });
      onSnapshotUpdate(snap);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to update live traffic demand.',
      });
    }
  };

  const handleResetSeed = async () => {
    setResetBusy(true);
    setFeedback(null);
    try {
      const snap = await updateSimulationControl({ action: 'reset', seed });
      onSnapshotUpdate(snap);
      setFeedback({
        type: 'success',
        text: `Live simulation reset deterministically with seed ${seed}.`,
      });
      pushToast({ tone: 'info', title: `Simulation reset (Seed ${seed})` });
    } catch (err) {
      const text = err instanceof Error ? err.message : 'Failed to reset live simulation.';
      setFeedback({ type: 'error', text });
      pushToast({ tone: 'error', title: 'Reset failed', detail: text });
    } finally {
      setResetBusy(false);
    }
  };

  const handleRunExperiment = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunning(true);
    setFeedback(null);
    try {
      const res = await runBenchmarkApi({
        name: runName,
        seed,
        demandMultiplier: demand,
        steps,
        adaptiveMode,
      });
      onBenchmarkComplete(res);
      setFeedback({
        type: 'success',
        text: `Completed ${res.steps}-step comparison: Fixed ${res.fixed.avgWaitSec}s vs ${adaptiveMode} ${res.adaptive.avgWaitSec}s (${res.waitReductionPct}% delta).`,
      });
      pushToast({ tone: 'success', title: 'Deterministic benchmark complete' });
    } catch (err) {
      const text = err instanceof Error ? err.message : 'Benchmark failed.';
      setFeedback({ type: 'error', text });
      pushToast({ tone: 'error', title: 'Benchmark failed', detail: text });
    } finally {
      setRunning(false);
    }
  };

  const handleSaveBenchmark = async () => {
    if (!latestBenchmark || !user) return;
    setSaving(true);
    setFeedback(null);
    try {
      await persistBenchmarkRun({
        name: latestBenchmark.name,
        seed: latestBenchmark.seed,
        demandMultiplier: latestBenchmark.demandMultiplier,
        steps: latestBenchmark.steps,
        fixedAvgWaitSec: latestBenchmark.fixed.avgWaitSec,
        adaptiveAvgWaitSec: latestBenchmark.adaptive.avgWaitSec,
        fixedThroughput: latestBenchmark.fixed.completedTrips,
        adaptiveThroughput: latestBenchmark.adaptive.completedTrips,
        fixedMaxQueue: latestBenchmark.fixed.maxQueue,
        adaptiveMaxQueue: latestBenchmark.adaptive.maxQueue,
        waitReductionPct: latestBenchmark.waitReductionPct,
      });
      await onRefreshDb();
      setFeedback({ type: 'success', text: 'Benchmark run saved to Cloud SQL PostgreSQL.' });
      pushToast({ tone: 'success', title: 'Benchmark run saved' });
    } catch (err) {
      const text = err instanceof Error ? err.message : 'Failed to save benchmark.';
      setFeedback({ type: 'error', text });
      pushToast({ tone: 'error', title: 'Save failed', detail: text });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleCoopFromLab = async () => {
    setCoopBusy(true);
    setOptFeedback(null);
    try {
      const next = !(snapshot?.cityWideCoordination?.cooperativeModeEnabled ?? true);
      const res = await setCooperativeModeApi(next);
      onSnapshotUpdate(res.snapshot);
      setOptFeedback({
        type: 'success',
        text: next
          ? 'City-wide cooperative coordination enabled.'
          : 'Switched to individual intersection adaptive mode.',
      });
    } catch (err) {
      setOptFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to toggle cooperative mode.',
      });
    } finally {
      setCoopBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        meta={
          <>
            <span>Repeatable Traffic Tests</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">Active Setting: {snapshot?.explainableAi?.activeConfigVersion ?? 'v0-baseline'}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">Green Limits 15s–55s</span>
          </>
        }
        title="Test Lab"
        description="Run repeatable practice tests to compare fixed-timer traffic lights against automatic signal timing under different traffic loads."
        badges={
          <>
            <ProvenanceChip kind="SIMULATED" labelOverride="Practice Data" />
            <ProvenanceChip kind="SHADOW" labelOverride="Safe Mode" />
          </>
        }
      />

      <OperatorSummaryBar
        tone="neutral"
        happening={
          latestBenchmark
            ? `Last test ("${latestBenchmark.name}") measured ${latestBenchmark.waitReductionPct}% wait-time change vs. fixed timers.`
            : 'No comparison test run yet in this session.'
        }
        where="Results compare average wait time, trip speed, and longest vehicle line side by side."
        nextStep={'Choose a traffic load and click "Run Test" to compare strategies. Advanced tuning is tucked below.'}
      />

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <SectionCard
          className="xl:col-span-5"
          title="Test Setup"
          subtitle="Pick a traffic load and signal strategy to test"
        >
          <form onSubmit={handleRunExperiment} className="space-y-4">
            <div className="space-y-3.5 text-xs">
              <label className="space-y-1 block">
                <span className="text-[var(--uf-text-secondary)]">Test Run Name</span>
                <input
                  type="text"
                  required
                  value={runName}
                  onChange={(e) => setRunName(e.target.value)}
                  className={INPUT_CLS}
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 block">
                  <span className="text-[var(--uf-text-secondary)]" title="Use the same code to repeat the exact same test traffic">
                    Repeat Code (Seed)
                  </span>
                  <input
                    type="number"
                    value={seed}
                    onChange={(e) => setSeed(Number(e.target.value))}
                    className={`${INPUT_CLS} font-mono tabular-nums`}
                  />
                </label>

                <label className="space-y-1 block">
                  <span className="text-[var(--uf-text-secondary)]">Test Length (Steps)</span>
                  <input
                    type="number"
                    min={30}
                    max={240}
                    value={steps}
                    onChange={(e) => setSteps(Number(e.target.value))}
                    className={`${INPUT_CLS} font-mono tabular-nums`}
                  />
                </label>
              </div>

              <label className="space-y-1.5 block">
                <div className="flex justify-between text-[var(--uf-text-secondary)]">
                  <span>Traffic Load</span>
                  <span className="font-mono tabular-nums text-[var(--uf-accent)]">{demand.toFixed(2)}x</span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={2.0}
                  step={0.1}
                  value={demand}
                  onChange={(e) => handleApplyLiveDemand(Number(e.target.value))}
                  className="w-full accent-[var(--uf-primary)]"
                />
              </label>

              <label className="space-y-1 block">
                <span className="text-[var(--uf-text-secondary)]">Compare With Fixed Timers</span>
                <select
                  value={adaptiveMode}
                  onChange={(e) =>
                    setAdaptiveMode(e.target.value as 'adaptive' | 'coordinated' | 'drl_experimental')
                  }
                  className={SELECT_CLS}
                >
                  <option value="coordinated">Synced Green Wave + Queue Block Protection</option>
                  <option value="adaptive">Automatic (Queue-Based Only)</option>
                  <option value="drl_experimental">Test Rule (Not Trained AI)</option>
                </select>
              </label>
            </div>

            {feedback && (
              <NoticeBanner tone={feedback.type}>{feedback.text}</NoticeBanner>
            )}

            <div className="flex flex-wrap items-center gap-2.5">
              <button type="submit" disabled={running} className={BUTTON_PRIMARY + ' flex-1'}>
                <FlaskConical className="w-4 h-4" />
                <span>{running ? 'Running Test...' : 'Run Test'}</span>
              </button>
              <button
                type="button"
                disabled={resetBusy}
                onClick={() => void handleResetSeed()}
                className={BUTTON_SECONDARY}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{resetBusy ? 'Resetting...' : 'Reset Live'}</span>
              </button>
            </div>
          </form>
        </SectionCard>

        {/* Latest Run Summary + Persisted History */}
        <div className="xl:col-span-7 space-y-5">
          {latestBenchmark && (
            <SectionCard
              title={latestBenchmark.name}
              subtitle={`Seed ${latestBenchmark.seed} · ${latestBenchmark.steps} steps · ${latestBenchmark.demandMultiplier}x demand · ${latestBenchmark.scheduledArrivals} arrivals`}
              right={
                user ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSaveBenchmark}
                    className={BUTTON_PRIMARY}
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{saving ? 'Saving...' : 'Save to Cloud SQL'}</span>
                  </button>
                ) : (
                  <span className="text-xs text-[var(--uf-text-muted)]">Sign in to save run</span>
                )
              }
            >
              <DataTableContainer>
                <table className="w-full text-left border-collapse text-xs">
                  <thead className={TABLE_HEAD_CLS}>
                    <tr>
                      <th className={TABLE_TH_CLS}>Metric</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Fixed-Time</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Adaptive Strategy</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono tabular-nums">
                    <tr className={TABLE_TR_CLS}>
                      <td className={`${TABLE_TD_CLS} font-sans text-[var(--uf-text-secondary)]`}>Average Travel Time</td>
                      <td className={`${TABLE_TD_CLS} text-right`}>
                        {latestBenchmark.fixed.avgTravelTimeSec}s
                      </td>
                      <td className={`${TABLE_TD_CLS} text-right`}>
                        {latestBenchmark.adaptive.avgTravelTimeSec}s
                      </td>
                    </tr>
                    <tr className={TABLE_TR_CLS}>
                      <td className={`${TABLE_TD_CLS} font-sans text-[var(--uf-text-secondary)]`}>Average Wait Time</td>
                      <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-warning-fg)]`}>
                        {latestBenchmark.fixed.avgWaitSec}s
                      </td>
                      <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-good-fg)]`}>
                        {latestBenchmark.adaptive.avgWaitSec}s
                      </td>
                    </tr>
                    <tr className={TABLE_TR_CLS}>
                      <td className={`${TABLE_TD_CLS} font-sans text-[var(--uf-text-secondary)]`}>Peak Network Queue</td>
                      <td className={`${TABLE_TD_CLS} text-right`}>
                        {latestBenchmark.fixed.maxQueue} veh
                      </td>
                      <td className={`${TABLE_TD_CLS} text-right`}>
                        {latestBenchmark.adaptive.maxQueue} veh
                      </td>
                    </tr>
                    <tr className={TABLE_TR_CLS}>
                      <td className={`${TABLE_TD_CLS} font-sans text-[var(--uf-text-secondary)]`}>Completed Trips</td>
                      <td className={`${TABLE_TD_CLS} text-right`}>
                        {latestBenchmark.fixed.completedTrips}
                      </td>
                      <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-accent)]`}>
                        {latestBenchmark.adaptive.completedTrips}
                      </td>
                    </tr>
                    <tr className={TABLE_TR_CLS}>
                      <td className={`${TABLE_TD_CLS} font-sans text-[var(--uf-text-secondary)]`}>Spillback Gating Events</td>
                      <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-text-secondary)]`}>
                        {latestBenchmark.fixed.spillbackEvents}
                      </td>
                      <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-text-secondary)]`}>
                        {latestBenchmark.adaptive.spillbackEvents}
                      </td>
                    </tr>
                    <tr className={TABLE_TR_CLS}>
                      <td className={`${TABLE_TD_CLS} font-sans text-[var(--uf-text-secondary)]`}>Emergency Travel Time</td>
                      <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-text-secondary)]`}>
                        {latestBenchmark.fixed.emergencyTravelTimeSec !== null
                          ? `${latestBenchmark.fixed.emergencyTravelTimeSec}s`
                          : 'In transit'}
                      </td>
                      <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-text-secondary)]`}>
                        {latestBenchmark.adaptive.emergencyTravelTimeSec !== null
                          ? `${latestBenchmark.adaptive.emergencyTravelTimeSec}s`
                          : 'In transit'}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </DataTableContainer>
            </SectionCard>
          )}

          <SectionCard
            title="Saved Benchmark Runs (Cloud SQL PostgreSQL)"
            right={
              <span className="text-xs font-mono tabular-nums text-[var(--uf-text-secondary)]">
                {savedBenchmarks.length} saved
              </span>
            }
          >
            {savedBenchmarks.length === 0 ? (
              <EmptyState
                title={user ? 'No saved benchmark runs yet' : 'Operator sign-in required'}
                description={
                  user
                    ? 'Run an experiment and click "Save to Cloud SQL".'
                    : 'Sign in as an operator to archive benchmark runs in Cloud SQL.'
                }
              />
            ) : (
              <DataTableContainer>
                <table className="w-full text-left border-collapse text-xs">
                  <thead className={TABLE_HEAD_CLS}>
                    <tr>
                      <th className={TABLE_TH_CLS}>Run</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Seed</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Fixed / Adaptive Wait</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Wait Delta</th>
                    </tr>
                  </thead>
                  <tbody>
                    {savedBenchmarks.map((run) => (
                      <tr key={run.id} className={TABLE_TR_CLS}>
                        <td className={TABLE_TD_CLS}>{run.name}</td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-text-secondary)]`}>
                          {run.seed}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-text-secondary)]`}>
                          {run.fixedAvgWaitSec}s / {run.adaptiveAvgWaitSec}s
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-good-fg)]`}>
                          {run.waitReductionPct}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableContainer>
            )}
          </SectionCard>
        </div>
      </div>

      {/* Module 6: Controlled Adaptive Parameter Optimization & Rollback */}
      <CollapsibleDetails
        title="Advanced Signal Tuning & Saved Versions"
        subtitle={`Safety-bounded tuning (15s–55s green, 3s yellow, 2s all-red) · Active: ${snapshot?.explainableAi?.activeConfigVersion ?? 'v0-baseline'}`}
        defaultOpen={false}
      >
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={runningOpt}
            onClick={handleRunOptimization}
            className={BUTTON_PRIMARY}
          >
            <FlaskConical className="w-3.5 h-3.5" />
            <span>{runningOpt ? 'Testing Options...' : 'Find Best Safe Settings'}</span>
          </button>
          <button
            type="button"
            onClick={handleResetParametersToBaseline}
            className={BUTTON_SECONDARY}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Restore Default (v0)</span>
          </button>
        </div>
        {optFeedback && (
          <NoticeBanner tone={optFeedback.type}>{optFeedback.text}</NoticeBanner>
        )}

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Bounded Parameter Sliders */}
          <div className="xl:col-span-5 rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-4 space-y-3.5 text-xs">
            <div className="font-semibold text-[var(--uf-text-primary)]">
              Safety-Bounded Controller Parameters
            </div>

            {network && (
              <label className="block space-y-1">
                <span className="text-[var(--uf-text-secondary)]">Primary Camera-Monitored Junction</span>
                <select
                  value={targetIntersectionId}
                  onChange={(e) => setTargetIntersectionId(e.target.value)}
                  className={SELECT_CLS}
                >
                  {network.intersections.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {(Object.keys(CONTROLLER_PARAMETER_BOUNDS) as Array<keyof ControllerParameters>).map(
              (key) => {
                const spec = CONTROLLER_PARAMETER_BOUNDS[key];
                return (
                  <label key={key} className="block space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--uf-text-primary)]">{spec.label}</span>
                      <span className="font-mono tabular-nums text-[var(--uf-accent-bright)]">
                        {tunedParams[key]}
                        {spec.unit} [{spec.min}–{spec.max}]
                      </span>
                    </div>
                    <input
                      type="range"
                      min={spec.min}
                      max={spec.max}
                      step={spec.step}
                      value={tunedParams[key]}
                      onChange={(e) => handleParamChange(key, Number(e.target.value))}
                      className="w-full accent-[var(--uf-primary)]"
                    />
                  </label>
                );
              },
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <label className="block space-y-1">
                <span className="text-[var(--uf-text-secondary)]">Version Tag</span>
                <input
                  type="text"
                  value={configVersionLabel}
                  onChange={(e) => setConfigVersionLabel(e.target.value)}
                  className={`${INPUT_CLS} font-mono`}
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[var(--uf-text-secondary)]">Config Label</span>
                <input
                  type="text"
                  value={configName}
                  onChange={(e) => setConfigName(e.target.value)}
                  className={INPUT_CLS}
                />
              </label>
            </div>

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={handleApplyParametersToLive}
                className={BUTTON_PRIMARY + ' flex-1'}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Apply to Live Sandbox</span>
              </button>
              {user && (
                <button
                  type="button"
                  disabled={savingOpt}
                  onClick={handleSaveParameterConfigToDb}
                  className={BUTTON_SECONDARY}
                >
                  <Save className="w-3.5 h-3.5 text-[var(--uf-good-fg)]" />
                  <span>Save Version</span>
                </button>
              )}
            </div>
          </div>

          {/* Candidate Results + Experiment History & Rollback */}
          <div className="xl:col-span-7 space-y-4 text-xs">
            {optResult && (
              <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-[var(--uf-text-primary)]">{optResult.name}</div>
                    <div className="font-mono text-[11px] text-[var(--uf-text-secondary)]">
                      Hash {optResult.reproducibilityHash} · Seed {optResult.seed} ·{' '}
                      {optResult.telemetrySource} · Safety:{' '}
                      <span className="text-[var(--uf-good-fg)]">
                        {optResult.allSafetyInvariantsPassed ? '0 violations' : 'VIOLATION'}
                      </span>
                    </div>
                  </div>
                  {user && (
                    <button
                      type="button"
                      disabled={savingOpt}
                      onClick={handleSaveOptimizationExperiment}
                      className={BUTTON_PRIMARY}
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Save Experiment</span>
                    </button>
                  )}
                </div>

                <p className="text-[var(--uf-text-secondary)] leading-relaxed">{optResult.assessment}</p>

                <DataTableContainer>
                  <table className="w-full text-left border-collapse text-[11px]">
                    <thead className={TABLE_HEAD_CLS}>
                      <tr>
                        <th className={TABLE_TH_CLS}>Candidate</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Score</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Wait (Δ)</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Throughput</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Spillback</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Safety</th>
                      </tr>
                    </thead>
                    <tbody className="font-mono tabular-nums">
                      {optResult.candidatesEvaluated.map((c) => (
                        <tr
                          key={c.candidateId}
                          className={`${TABLE_TR_CLS} ${
                            c.candidateId === optResult.bestCandidateId ? 'bg-[var(--uf-raised)]/70' : ''
                          }`}
                        >
                          <td className={`${TABLE_TD_CLS} font-sans`}>
                            {c.label}
                            {c.candidateId === optResult.bestCandidateId && (
                              <StatusBadge tone="info" className="ml-2">
                                TOP
                              </StatusBadge>
                            )}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-accent)]`}>{c.compositeScore}</td>
                          <td className={`${TABLE_TD_CLS} text-right`}>
                            {c.metrics.avgWaitSec}s ({c.waitDeltaVsBaselinePct >= 0 ? '+' : ''}
                            {c.waitDeltaVsBaselinePct}%)
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-info-fg)]`}>
                            {c.metrics.throughputVehPerHour} v/h
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-text-secondary)]`}>
                            {c.metrics.spillbackEvents}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right`}>
                            <StatusBadge tone={c.safetyViolations === 0 ? 'good' : 'critical'}>
                              {c.safetyViolations}
                            </StatusBadge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableContainer>

                <div className="text-[10px] text-[var(--uf-text-muted)]">
                  {optResult.nonRealWorldDisclaimer}
                </div>
              </div>
            )}

            {/* Versioned Parameter Configurations & Rollback */}
            <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--uf-text-primary)]">
                  <History className="w-3.5 h-3.5 text-[var(--uf-accent)]" />
                  <span>Versioned Parameter Configs &amp; Rollback (Cloud SQL)</span>
                </div>
                <span className="font-mono tabular-nums text-[11px] text-[var(--uf-text-secondary)]">
                  {savedParameterConfigs.length} versions
                </span>
              </div>

              {savedParameterConfigs.length === 0 ? (
                <div className="text-[var(--uf-text-muted)] py-2">
                  {user
                    ? 'No saved parameter versions yet. Tune parameters or run optimization, then click "Save Version".'
                    : 'Sign in as an operator to persist versioned parameter configs and rollback history.'}
                </div>
              ) : (
                <div className="space-y-2">
                  {savedParameterConfigs.slice(0, 6).map((cfg) => (
                    <div
                      key={cfg.id}
                      className="rounded-lg bg-[var(--uf-card)] border border-[var(--uf-border)] px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[var(--uf-accent)] font-semibold">
                            {cfg.versionLabel}
                          </span>
                          <span className="text-[var(--uf-text-primary)] truncate">{cfg.name}</span>
                          {cfg.isActive && (
                            <StatusBadge tone="good">ACTIVE</StatusBadge>
                          )}
                        </div>
                        <div className="font-mono tabular-nums text-[10px] text-[var(--uf-text-secondary)]">
                          cam={cfg.parameters.cameraConfidenceWeight}x · hor=
                          {cfg.parameters.predictionHorizonSec}s · arr=
                          {cfg.parameters.arrivalPressureWeight}x · q=
                          {cfg.parameters.queuePressureWeight}x · down=
                          {cfg.parameters.downstreamCapacityWeight}x
                        </div>
                      </div>
                      {!cfg.isActive && user && (
                        <button
                          type="button"
                          onClick={() => handleActivateOrRollbackConfig(cfg)}
                          className={BUTTON_SECONDARY}
                        >
                          Activate / Rollback
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {savedExperiments.length > 0 && (
              <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-4 space-y-2">
                <div className="font-semibold text-[var(--uf-text-primary)]">
                  Saved Optimization Experiments (Cloud SQL: {savedExperiments.length})
                </div>
                <div className="space-y-1.5">
                  {savedExperiments.slice(0, 4).map((exp) => (
                    <div
                      key={exp.id}
                      className="rounded-lg bg-[var(--uf-card)] border border-[var(--uf-border)] px-3 py-2 space-y-0.5"
                    >
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="font-sans font-medium text-[var(--uf-text-primary)]">{exp.name}</span>
                        <span className="text-[var(--uf-accent-bright)]">
                          {exp.configVersion} · Seed {exp.seed} · Viol: {exp.safetyViolations}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--uf-text-secondary)] line-clamp-2">{exp.assessment}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Module 7: Cooperative Network Mode & Multi-Seed Experiments */}
            <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--uf-text-primary)]">
                  City-Wide Cooperative Mode &amp; Network Experiments (Cloud SQL:{' '}
                  {savedNetworkExperiments.length})
                </span>
                <button
                  type="button"
                  disabled={coopBusy}
                  onClick={() => void handleToggleCoopFromLab()}
                  className={BUTTON_SECONDARY}
                >
                  {coopBusy
                    ? 'Updating...'
                    : snapshot?.cityWideCoordination?.cooperativeModeEnabled
                      ? 'Switch to Individual Adaptive'
                      : 'Enable Cooperative Coordination'}
                </button>
              </div>
              {savedNetworkExperiments.length === 0 ? (
                <div className="text-[11px] text-[var(--uf-text-muted)]">
                  Run the Multi-Seed Network Benchmark in Analytics and archive it to track
                  multi-seed cooperative trade-offs here.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {savedNetworkExperiments.slice(0, 4).map((exp) => (
                    <div
                      key={exp.id}
                      className="rounded-lg bg-[var(--uf-card)] border border-[var(--uf-border)] px-3 py-2 space-y-0.5"
                    >
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="font-sans font-medium text-[var(--uf-text-primary)]">{exp.name}</span>
                        <span className="text-[var(--uf-good-fg)]">
                          {exp.seeds.length} seeds × {exp.demandLevels.length} demands · Viol:{' '}
                          {exp.totalSafetyViolations}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--uf-text-secondary)] line-clamp-2">{exp.assessment}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </CollapsibleDetails>
    </div>
  );
}
