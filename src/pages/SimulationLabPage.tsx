import { useState } from 'react';
import type { User } from 'firebase/auth';
import { AlertTriangle, CheckCircle2, FlaskConical, History, RotateCcw, Save, Sliders } from 'lucide-react';
import { DataProvenanceLine } from '../components/DataProvenanceLine.tsx';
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

  // Module 6: Bounded Parameter Optimization & Version Rollback state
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
      setOptFeedback({
        type: 'success',
        text: `Applied bounded parameter config "${res.versionLabel}" to live simulation sandbox.`,
      });
    } catch (err) {
      setOptFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to apply parameters.',
      });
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
    } catch (err) {
      setOptFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to reset parameters.',
      });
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
        text: `Evaluated ${res.candidatesEvaluated.length} bounded configs (hash ${res.reproducibilityHash}, 0 safety violations: ${res.allSafetyInvariantsPassed ? 'PASS' : 'FAIL'}).`,
      });
    } catch (err) {
      setOptFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Optimization experiment failed.',
      });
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
    } catch (err) {
      setOptFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save parameter config.',
      });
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
    } catch (err) {
      setOptFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save experiment.',
      });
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
        text: `Activated / rolled back to config "${cfg.versionLabel}" from PostgreSQL.`,
      });
    } catch (err) {
      setOptFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Rollback failed.',
      });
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
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to reset live simulation.',
      });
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
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Benchmark failed.',
      });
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
      setFeedback({ type: 'success', text: 'Benchmark run saved to PostgreSQL.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save benchmark.',
      });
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
    <div className="space-y-6">
      <div className="border-b border-slate-800 pb-5">
        <h2 className="text-xl font-semibold text-slate-50">
          Simulation Lab &amp; Strategy Benchmarking
        </h2>
        <DataProvenanceLine
          source="SIMULATED"
          details={[
            'Seed-locked PRNG (Mulberry32)',
            'DRL Policy: Experimental heuristic stub (offline PyTorch training documented)',
          ]}
          className="mt-1"
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <form
          onSubmit={handleRunExperiment}
          className="xl:col-span-5 rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-slate-100">Experiment Configuration</h3>

          <div className="space-y-3.5 text-xs">
            <label className="space-y-1 block">
              <span className="text-slate-400">Experiment Label</span>
              <input
                type="text"
                required
                value={runName}
                onChange={(e) => setRunName(e.target.value)}
                className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="text-slate-400">Random Seed</span>
                <input
                  type="number"
                  value={seed}
                  onChange={(e) => setSeed(Number(e.target.value))}
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100 font-mono tabular-nums"
                />
              </label>

              <label className="space-y-1 block">
                <span className="text-slate-400">Simulation Steps</span>
                <input
                  type="number"
                  min={30}
                  max={240}
                  value={steps}
                  onChange={(e) => setSteps(Number(e.target.value))}
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100 font-mono tabular-nums"
                />
              </label>
            </div>

            <label className="space-y-1.5 block">
              <div className="flex justify-between text-slate-400">
                <span>Traffic Demand Multiplier</span>
                <span className="font-mono tabular-nums text-slate-200">{demand.toFixed(2)}x</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={2.0}
                step={0.1}
                value={demand}
                onChange={(e) => handleApplyLiveDemand(Number(e.target.value))}
                className="w-full accent-blue-600"
              />
            </label>

            <label className="space-y-1 block">
              <span className="text-slate-400">Challenger Strategy vs. Fixed-Time</span>
              <select
                value={adaptiveMode}
                onChange={(e) =>
                  setAdaptiveMode(e.target.value as 'adaptive' | 'coordinated' | 'drl_experimental')
                }
                className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
              >
                <option value="coordinated">Adaptive + Coordinated Green Wave + Spillback Guard</option>
                <option value="adaptive">Adaptive Queue-Weighted Only</option>
                <option value="drl_experimental">Experimental DRL Linear Value Policy (Test Stub)</option>
              </select>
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

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="submit"
              disabled={running}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium disabled:opacity-50"
            >
              <FlaskConical className="w-4 h-4" />
              <span>{running ? 'Simulating...' : 'Run Deterministic Benchmark'}</span>
            </button>
            <button
              type="button"
              disabled={resetBusy}
              onClick={() => void handleResetSeed()}
              className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-xs text-slate-200 disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{resetBusy ? 'Resetting...' : 'Reset Live'}</span>
            </button>
          </div>
        </form>

        {/* Latest Run Summary + Persisted History */}
        <div className="xl:col-span-7 space-y-5">
          {latestBenchmark && (
            <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">{latestBenchmark.name}</h3>
                  <div className="text-xs text-slate-400 font-mono tabular-nums">
                    Seed {latestBenchmark.seed} · {latestBenchmark.steps} steps ·{' '}
                    {latestBenchmark.demandMultiplier}x demand · {latestBenchmark.scheduledArrivals}{' '}
                    shared arrivals
                  </div>
                </div>

                {user ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleSaveBenchmark}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{saving ? 'Saving...' : 'Save to PostgreSQL'}</span>
                  </button>
                ) : (
                  <span className="text-xs text-slate-400">Sign in to save run to PostgreSQL</span>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2 pr-4 font-medium">Metric (Identical Arrival Schedule)</th>
                      <th className="py-2 px-4 font-medium text-right">Fixed-Time</th>
                      <th className="py-2 pl-4 font-medium text-right">Adaptive Strategy</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                    <tr>
                      <td className="py-2.5 pr-4 font-sans text-slate-300">Average Travel Time</td>
                      <td className="py-2.5 px-4 text-right text-slate-200">
                        {latestBenchmark.fixed.avgTravelTimeSec}s
                      </td>
                      <td className="py-2.5 pl-4 text-right text-slate-200">
                        {latestBenchmark.adaptive.avgTravelTimeSec}s
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 pr-4 font-sans text-slate-300">Average Wait Time</td>
                      <td className="py-2.5 px-4 text-right text-amber-400">
                        {latestBenchmark.fixed.avgWaitSec}s
                      </td>
                      <td className="py-2.5 pl-4 text-right text-emerald-400">
                        {latestBenchmark.adaptive.avgWaitSec}s
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 pr-4 font-sans text-slate-300">Peak Network Queue</td>
                      <td className="py-2.5 px-4 text-right text-slate-200">
                        {latestBenchmark.fixed.maxQueue} veh
                      </td>
                      <td className="py-2.5 pl-4 text-right text-slate-200">
                        {latestBenchmark.adaptive.maxQueue} veh
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 pr-4 font-sans text-slate-300">Completed Trips (Throughput)</td>
                      <td className="py-2.5 px-4 text-right text-slate-200">
                        {latestBenchmark.fixed.completedTrips}
                      </td>
                      <td className="py-2.5 pl-4 text-right text-sky-400">
                        {latestBenchmark.adaptive.completedTrips}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 pr-4 font-sans text-slate-300">Spillback Gating Events</td>
                      <td className="py-2.5 px-4 text-right text-slate-300">
                        {latestBenchmark.fixed.spillbackEvents}
                      </td>
                      <td className="py-2.5 pl-4 text-right text-slate-300">
                        {latestBenchmark.adaptive.spillbackEvents}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 pr-4 font-sans text-slate-300">Emergency Travel Time</td>
                      <td className="py-2.5 px-4 text-right text-slate-300">
                        {latestBenchmark.fixed.emergencyTravelTimeSec !== null
                          ? `${latestBenchmark.fixed.emergencyTravelTimeSec}s`
                          : 'In transit'}
                      </td>
                      <td className="py-2.5 pl-4 text-right text-slate-300">
                        {latestBenchmark.adaptive.emergencyTravelTimeSec !== null
                          ? `${latestBenchmark.adaptive.emergencyTravelTimeSec}s`
                          : 'In transit'}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">
                Saved Benchmark Runs (PostgreSQL)
              </h3>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                {savedBenchmarks.length} saved
              </span>
            </div>

            {savedBenchmarks.length === 0 ? (
              <div className="py-6 text-xs text-slate-500">
                {user
                  ? 'No saved benchmark runs yet. Run an experiment and click "Save to PostgreSQL".'
                  : 'Sign in as an operator to archive benchmark runs in PostgreSQL.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2 pr-3 font-medium">Run</th>
                      <th className="py-2 px-3 font-medium text-right">Seed</th>
                      <th className="py-2 px-3 font-medium text-right">Fixed / Adaptive Wait</th>
                      <th className="py-2 pl-3 font-medium text-right">Wait Delta</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {savedBenchmarks.map((run) => (
                      <tr key={run.id}>
                        <td className="py-2.5 pr-3 text-slate-200">{run.name}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400">
                          {run.seed}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300">
                          {run.fixedAvgWaitSec}s / {run.adaptiveAvgWaitSec}s
                        </td>
                        <td className="py-2.5 pl-3 text-right font-mono tabular-nums text-emerald-400">
                          {run.waitReductionPct}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Module 6: Controlled Adaptive Parameter Optimization & Rollback */}
      <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <Sliders className="w-4 h-4 text-cyan-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                Controlled Adaptive Parameter Optimization &amp; Config Versioning
              </h3>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Bounded simulation/replay parameter tuning only · Safety interlocks (15s–55s green,
              3s Yellow, 2s All-Red, &ge;80% spillback gate) are immutable and unbypassable · Live
              version:{' '}
              <span className="font-mono text-cyan-300">
                {snapshot?.explainableAi?.activeConfigVersion ?? 'v0-baseline'}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningOpt}
              onClick={handleRunOptimization}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium disabled:opacity-50"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              <span>{runningOpt ? 'Evaluating Candidates...' : 'Run Bounded Optimization'}</span>
            </button>
            <button
              type="button"
              onClick={handleResetParametersToBaseline}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-xs text-slate-200"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Rollback to v0 Baseline</span>
            </button>
          </div>
        </div>

        {optFeedback && (
          <div
            className={`rounded-md border px-3 py-2 text-xs flex items-center gap-2 ${
              optFeedback.type === 'error'
                ? 'border-red-800/70 bg-red-950/40 text-red-200'
                : 'border-emerald-800/60 bg-emerald-950/30 text-emerald-200'
            }`}
          >
            {optFeedback.type === 'error' ? (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-red-400" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
            )}
            <span>{optFeedback.text}</span>
          </div>
        )}

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Bounded Parameter Sliders */}
          <div className="xl:col-span-5 rounded-md bg-[#0B1120] border border-slate-800 p-4 space-y-3.5 text-xs">
            <div className="font-semibold text-slate-200">
              Safety-Bounded Controller Parameters
            </div>

            {network && (
              <label className="block space-y-1">
                <span className="text-slate-400">Primary Camera-Monitored Junction</span>
                <select
                  value={targetIntersectionId}
                  onChange={(e) => setTargetIntersectionId(e.target.value)}
                  className="w-full rounded bg-[#111827] border border-slate-700 px-2.5 py-1.5 text-slate-100"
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
                      <span className="text-slate-300">{spec.label}</span>
                      <span className="font-mono tabular-nums text-cyan-300">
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
                      className="w-full accent-cyan-500"
                    />
                  </label>
                );
              },
            )}

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <label className="block space-y-1">
                <span className="text-slate-400">Version Tag</span>
                <input
                  type="text"
                  value={configVersionLabel}
                  onChange={(e) => setConfigVersionLabel(e.target.value)}
                  className="w-full rounded bg-[#111827] border border-slate-700 px-2.5 py-1.5 text-slate-100 font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-slate-400">Config Label</span>
                <input
                  type="text"
                  value={configName}
                  onChange={(e) => setConfigName(e.target.value)}
                  className="w-full rounded bg-[#111827] border border-slate-700 px-2.5 py-1.5 text-slate-100"
                />
              </label>
            </div>

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={handleApplyParametersToLive}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Apply to Live Sandbox</span>
              </button>
              {user && (
                <button
                  type="button"
                  disabled={savingOpt}
                  onClick={handleSaveParameterConfigToDb}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save Version</span>
                </button>
              )}
            </div>
          </div>

          {/* Candidate Results + Experiment History & Rollback */}
          <div className="xl:col-span-7 space-y-4 text-xs">
            {optResult && (
              <div className="rounded-md bg-[#0B1120] border border-slate-800 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-100">{optResult.name}</div>
                    <div className="font-mono text-[11px] text-slate-400">
                      Hash {optResult.reproducibilityHash} · Seed {optResult.seed} ·{' '}
                      {optResult.telemetrySource} · Safety:{' '}
                      <span className="text-emerald-400">
                        {optResult.allSafetyInvariantsPassed ? '0 violations' : 'VIOLATION'}
                      </span>
                    </div>
                  </div>
                  {user && (
                    <button
                      type="button"
                      disabled={savingOpt}
                      onClick={handleSaveOptimizationExperiment}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Save Experiment to PostgreSQL</span>
                    </button>
                  )}
                </div>

                <p className="text-slate-300 leading-relaxed">{optResult.assessment}</p>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[11px]">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-1.5 pr-2">Candidate</th>
                        <th className="py-1.5 px-2 text-right">Score</th>
                        <th className="py-1.5 px-2 text-right">Wait (Δ)</th>
                        <th className="py-1.5 px-2 text-right">Throughput</th>
                        <th className="py-1.5 px-2 text-right">Spillback</th>
                        <th className="py-1.5 pl-2 text-right">Safety</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                      {optResult.candidatesEvaluated.map((c) => (
                        <tr
                          key={c.candidateId}
                          className={
                            c.candidateId === optResult.bestCandidateId ? 'bg-cyan-950/30' : ''
                          }
                        >
                          <td className="py-2 pr-2 font-sans text-slate-200">
                            {c.label}
                            {c.candidateId === optResult.bestCandidateId && (
                              <span className="ml-1.5 text-[10px] font-mono text-cyan-400">
                                [TOP]
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-2 text-right text-cyan-300">
                            {c.compositeScore}
                          </td>
                          <td className="py-2 px-2 text-right text-slate-200">
                            {c.metrics.avgWaitSec}s ({c.waitDeltaVsBaselinePct >= 0 ? '+' : ''}
                            {c.waitDeltaVsBaselinePct}%)
                          </td>
                          <td className="py-2 px-2 text-right text-sky-400">
                            {c.metrics.throughputVehPerHour} v/h
                          </td>
                          <td className="py-2 px-2 text-right text-slate-300">
                            {c.metrics.spillbackEvents}
                          </td>
                          <td className="py-2 pl-2 text-right text-emerald-400">
                            {c.safetyViolations}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="text-[10px] text-slate-500">
                  {optResult.nonRealWorldDisclaimer}
                </div>
              </div>
            )}

            {/* Versioned Parameter Configurations & Rollback */}
            <div className="rounded-md bg-[#0B1120] border border-slate-800 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                  <History className="w-3.5 h-3.5 text-slate-400" />
                  <span>Versioned Parameter Configs &amp; Rollback (PostgreSQL)</span>
                </div>
                <span className="font-mono text-[11px] text-slate-400">
                  {savedParameterConfigs.length} versions
                </span>
              </div>

              {savedParameterConfigs.length === 0 ? (
                <div className="text-slate-500 py-2">
                  {user
                    ? 'No saved parameter versions yet. Tune parameters or run optimization, then click "Save Version".'
                    : 'Sign in as an operator to persist versioned parameter configs and rollback history.'}
                </div>
              ) : (
                <div className="space-y-2">
                  {savedParameterConfigs.slice(0, 6).map((cfg) => (
                    <div
                      key={cfg.id}
                      className="rounded bg-[#111827] border border-slate-800 px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-cyan-300 font-semibold">
                            {cfg.versionLabel}
                          </span>
                          <span className="text-slate-200 truncate">{cfg.name}</span>
                          {cfg.isActive && (
                            <span className="text-[10px] font-mono text-emerald-400">
                              [ACTIVE]
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[10px] text-slate-400">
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
                          className="px-2.5 py-1 rounded border border-slate-700 hover:bg-slate-800 text-[11px] text-slate-200"
                        >
                          Activate / Rollback
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Saved Optimization Experiments */}
            {savedExperiments.length > 0 && (
              <div className="rounded-md bg-[#0B1120] border border-slate-800 p-4 space-y-2">
                <div className="font-semibold text-slate-200">
                  Saved Optimization Experiments (PostgreSQL: {savedExperiments.length})
                </div>
                <div className="space-y-1.5">
                  {savedExperiments.slice(0, 4).map((exp) => (
                    <div
                      key={exp.id}
                      className="rounded bg-[#111827] border border-slate-800 px-3 py-2 space-y-0.5"
                    >
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="font-sans font-medium text-slate-200">{exp.name}</span>
                        <span className="text-cyan-400">
                          {exp.configVersion} · Seed {exp.seed} · Viol: {exp.safetyViolations}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 line-clamp-2">
                        {exp.assessment}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Module 7: Cooperative Network Mode & Multi-Seed Experiments */}
            <div className="rounded-md bg-[#0B1120] border border-slate-800 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-200">
                  City-Wide Cooperative Mode &amp; Network Experiments (PostgreSQL:{' '}
                  {savedNetworkExperiments.length})
                </span>
                <button
                  type="button"
                  disabled={coopBusy}
                  onClick={() => void handleToggleCoopFromLab()}
                  className="px-2.5 py-1 rounded border border-slate-700 bg-[#111827] hover:bg-slate-800 text-[11px] text-cyan-300 disabled:opacity-50"
                >
                  {coopBusy
                    ? 'Updating...'
                    : snapshot?.cityWideCoordination?.cooperativeModeEnabled
                      ? 'Switch to Individual Adaptive'
                      : 'Enable Cooperative Coordination'}
                </button>
              </div>
              {savedNetworkExperiments.length === 0 ? (
                <div className="text-[11px] text-slate-500">
                  Run the Multi-Seed Network Benchmark in Analytics and archive it to track
                  multi-seed cooperative trade-offs here.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {savedNetworkExperiments.slice(0, 4).map((exp) => (
                    <div
                      key={exp.id}
                      className="rounded bg-[#111827] border border-slate-800 px-3 py-2 space-y-0.5"
                    >
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="font-sans font-medium text-slate-200">{exp.name}</span>
                        <span className="text-emerald-400">
                          {exp.seeds.length} seeds × {exp.demandLevels.length} demands · Viol:{' '}
                          {exp.totalSafetyViolations}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 line-clamp-2">
                        {exp.assessment}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
