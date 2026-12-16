import { useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, AlertTriangle, CheckCircle2, FlaskConical, Save, ShieldCheck, Video } from 'lucide-react';
import { DataProvenanceLine } from '../components/DataProvenanceLine.tsx';
import {
  persistNetworkExperiment,
  persistPredictionEvaluation,
  runBenchmarkApi,
  runCameraControlBenchmarkApi,
  runFourWayBenchmarkApi,
  runNetworkBenchmarkApi,
} from '../services/api.ts';
import type {
  NetworkBenchmarkControllerKey,
  NetworkBenchmarkExperimentResult,
  NetworkOptimizationExperimentRecord,
} from '../coordination/types.ts';
import type {
  BenchmarkResult,
  BhopalNetworkGraph,
  SimulationSnapshot,
} from '../types/traffic.ts';
import type {
  CameraControlBenchmarkResult,
  RecordedTelemetryEvent,
} from '../predictive/types.ts';
import type {
  FourWayBenchmarkResult,
  FourWayControllerKey,
  PredictionEvaluationRecord,
} from '../explainability/types.ts';

interface AnalyticsPageProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  historySeries: {
    tick: number;
    avgSpeedKmh: number;
    avgWaitSec: number;
    totalQueued: number;
    totalVehicles: number;
  }[];
  latestBenchmark: BenchmarkResult | null;
  onBenchmarkComplete: (result: BenchmarkResult) => void;
  recordedCvTrace: RecordedTelemetryEvent[];
  user?: User | null;
  savedEvaluations?: PredictionEvaluationRecord[];
  savedNetworkExperiments?: NetworkOptimizationExperimentRecord[];
  onRefreshDb?: () => Promise<void>;
}

export function AnalyticsPage({
  network,
  snapshot,
  historySeries,
  latestBenchmark,
  onBenchmarkComplete,
  recordedCvTrace,
  user = null,
  savedEvaluations = [],
  savedNetworkExperiments = [],
  onRefreshDb,
}: AnalyticsPageProps) {
  const [runningBench, setRunningBench] = useState(false);
  const [quickBenchError, setQuickBenchError] = useState<string | null>(null);
  const [runningCvBench, setRunningCvBench] = useState(false);
  const [cvBenchmark, setCvBenchmark] = useState<CameraControlBenchmarkResult | null>(null);
  const [cvBenchError, setCvBenchError] = useState<string | null>(null);

  // Module 6: 4-Way Benchmark & Prediction Accuracy persistence
  const [runningFourWay, setRunningFourWay] = useState(false);
  const [fourWayResult, setFourWayResult] = useState<FourWayBenchmarkResult | null>(null);
  const [fourWayError, setFourWayError] = useState<string | null>(null);
  const [savingEval, setSavingEval] = useState(false);
  const [evalFeedback, setEvalFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Module 7: Multi-Seed, Multi-Demand Network-Wide Optimization Benchmark
  const [runningNetBench, setRunningNetBench] = useState(false);
  const [netBenchResult, setNetBenchResult] = useState<NetworkBenchmarkExperimentResult | null>(null);
  const [netBenchError, setNetBenchError] = useState<string | null>(null);
  const [savingNetBench, setSavingNetBench] = useState(false);
  const [netBenchNotice, setNetBenchNotice] = useState<string | null>(null);

  const accuracyReport = snapshot?.explainableAi?.predictionAccuracy;

  const handleRunNetworkBenchmark = async () => {
    setRunningNetBench(true);
    setNetBenchError(null);
    setNetBenchNotice(null);
    try {
      const res = await runNetworkBenchmarkApi({
        name: 'Bhopal Multi-Seed Multi-Demand Cooperative Benchmark',
        seeds: [202604, 202605, 202606],
        demandLevels: [1.0, 1.4],
        steps: 60,
        emergencyOriginId: 'aiims-bhopal',
        emergencyDestinationId: 'roshanpura',
      });
      setNetBenchResult(res);
    } catch (err) {
      setNetBenchError(err instanceof Error ? err.message : 'Network benchmark failed.');
    } finally {
      setRunningNetBench(false);
    }
  };

  const handleSaveNetworkBenchmark = async () => {
    if (!netBenchResult || !user) return;
    setSavingNetBench(true);
    setNetBenchNotice(null);
    try {
      const totalSafetyViolations = Object.values(netBenchResult.aggregates).reduce(
        (sum, agg) => sum + agg.totalSafetyViolations + agg.totalStarvationViolations,
        0,
      );
      await persistNetworkExperiment({
        name: netBenchResult.name,
        seeds: netBenchResult.seeds,
        demandLevels: netBenchResult.demandLevels,
        steps: netBenchResult.steps,
        totalSafetyViolations,
        aggregates: netBenchResult.aggregates as unknown as Record<string, unknown>,
        runsSummary: netBenchResult.runs.map((r) => ({
          seed: r.seed,
          demandMultiplier: r.demandMultiplier,
          controllerKey: r.controllerKey,
          avgWaitSec: r.avgWaitSec,
          completedTrips: r.completedTrips,
          greenWaveProgressionPct: r.greenWaveProgressionPct,
          safetyViolations: r.safetyViolations,
        })),
        assessment: netBenchResult.multiMetricAssessment,
      });
      if (onRefreshDb) await onRefreshDb();
      setNetBenchNotice('Multi-seed network benchmark archived to Cloud SQL PostgreSQL.');
    } catch (err) {
      setNetBenchError(err instanceof Error ? err.message : 'Failed to save network benchmark.');
    } finally {
      setSavingNetBench(false);
    }
  };

  const handleRunFourWayBenchmark = async (useRecorded: boolean) => {
    setRunningFourWay(true);
    setFourWayError(null);
    try {
      const steps = 90;
      const normalizedRecorded = useRecorded
        ? recordedCvTrace.map((ev, idx) => ({
            ...ev,
            step: Math.min(steps, Math.max(1, Math.round(ev.step || idx * 5 + 1))),
          }))
        : undefined;
      const res = await runFourWayBenchmarkApi({
        name: useRecorded
          ? '4-Way Bhopal Benchmark (Recorded CV Replay)'
          : '4-Way Bhopal Benchmark (Deterministic CV Scenario)',
        seed: 202604,
        demandMultiplier: 1.35,
        steps,
        targetIntersectionId: 'board-office',
        recordedTelemetry: normalizedRecorded,
        optimizedParameters: snapshot?.explainableAi?.activeParameters,
        optimizedConfigVersion: snapshot?.explainableAi?.activeConfigVersion ?? 'v1-optimized',
      });
      setFourWayResult(res);
    } catch (err) {
      setFourWayError(err instanceof Error ? err.message : '4-way benchmark failed.');
    } finally {
      setRunningFourWay(false);
    }
  };

  const handleSavePredictionEvaluation = async () => {
    if (!accuracyReport || !user) return;
    setSavingEval(true);
    setEvalFeedback(null);
    try {
      await persistPredictionEvaluation({
        intersectionId: 'ALL',
        approach: 'ALL',
        horizonSec: 30,
        dataSource:
          accuracyReport.cameraInformed.matchedSamples > 0
            ? 'CAMERA_AND_SIMULATION'
            : 'SIMULATION',
        matchedSamples: accuracyReport.overall.matchedSamples,
        mae: accuracyReport.overall.mae,
        rmse: accuracyReport.overall.rmse,
        mapePct: accuracyReport.overall.mapePct,
        bias: accuracyReport.overall.bias,
        excludedZeroActuals: accuracyReport.overall.excludedZeroActuals,
        evaluatedAtIso: accuracyReport.evaluatedAtIso,
      });
      if (onRefreshDb) await onRefreshDb();
      setEvalFeedback({
        type: 'success',
        text: 'Prediction accuracy snapshot persisted to Cloud SQL PostgreSQL.',
      });
    } catch (err) {
      setEvalFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save evaluation.',
      });
    } finally {
      setSavingEval(false);
    }
  };

  const handleQuickBenchmark = async () => {
    setRunningBench(true);
    setQuickBenchError(null);
    try {
      const res = await runBenchmarkApi({
        name: 'Quick 120-Step Bhopal Benchmark',
        seed: 202604,
        demandMultiplier: 1.35,
        steps: 120,
        adaptiveMode: 'coordinated',
      });
      onBenchmarkComplete(res);
    } catch (err) {
      setQuickBenchError(err instanceof Error ? err.message : 'Quick benchmark execution failed.');
    } finally {
      setRunningBench(false);
    }
  };

  const handleCameraControlBenchmark = async (useRecorded: boolean) => {
    setRunningCvBench(true);
    setCvBenchError(null);
    try {
      const benchmarkSteps = 120;
      const normalizedRecorded = useRecorded
        ? recordedCvTrace.map((ev, idx) => ({
            ...ev,
            step: Math.min(benchmarkSteps, Math.max(1, Math.round(ev.step || idx * 5 + 1))),
          }))
        : [];
      const res = await runCameraControlBenchmarkApi({
        name: useRecorded
          ? 'Recorded CV Replay vs Simulation-Only Adaptive'
          : 'Deterministic Camera-Informed vs Simulation-Only Adaptive',
        seed: 202604,
        demandMultiplier: 1.45,
        steps: benchmarkSteps,
        adaptiveMode: 'coordinated',
        recordedTelemetry: normalizedRecorded,
      });
      setCvBenchmark(res);
    } catch (err) {
      setCvBenchError(
        err instanceof Error ? err.message : 'Camera-informed benchmark failed.',
      );
    } finally {
      setRunningCvBench(false);
    }
  };

  const corridorDensityData = network.segments.slice(0, 10).map((seg) => {
    const m = snapshot?.segmentMetrics[seg.id];
    return {
      corridor: seg.name.split(' ')[0] + ' ' + (seg.name.split(' ')[1] ?? ''),
      density: m?.densityVehPerKm ?? 0,
      speed: m?.avgSpeedKmh ?? seg.speedLimitKmh,
    };
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div>
          <h2 className="text-xl font-semibold text-slate-50">
            Traffic Analytics &amp; Benchmark Telemetry
          </h2>
          <DataProvenanceLine
            source="SIMULATED"
            details={[
              `Rolling samples: ${historySeries.length} ticks`,
              'Zero hardcoded chart series — all values computed live',
            ]}
            className="mt-1"
          />
        </div>

        <button
          type="button"
          disabled={runningBench}
          onClick={handleQuickBenchmark}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium whitespace-nowrap disabled:opacity-50"
        >
          <FlaskConical className="w-4 h-4" />
          <span>{runningBench ? 'Running 120 Steps...' : 'Run Fixed vs Adaptive Benchmark'}</span>
        </button>
      </div>

      {quickBenchError && (
        <div className="rounded-md bg-red-950/50 border border-red-800/70 px-4 py-2.5 text-xs text-red-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
          <span>{quickBenchError}</span>
        </div>
      )}

      {/* Live Rolling Simulation Metrics */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="min-w-0 rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Live Simulated Speed &amp; Wait Time Trend
            </h3>
            <div className="text-xs text-slate-400">
              Captured directly from the active Bhopal simulation stream
            </div>
          </div>

          {historySeries.length < 2 ? (
            <div className="h-64 flex items-center justify-center text-xs text-slate-500">
              Collecting live simulation samples...
            </div>
          ) : (
            <div className="h-64 min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={historySeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                  <XAxis dataKey="tick" stroke="#64748B" fontSize={11} />
                  <YAxis stroke="#64748B" fontSize={11} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0F172A',
                      border: '1px solid #1E293B',
                      fontSize: '12px',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Line
                    type="monotone"
                    dataKey="avgSpeedKmh"
                    name="Avg Speed (km/h)"
                    stroke="#38BDF8"
                    strokeWidth={2}
                    dot={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="avgWaitSec"
                    name="Avg Wait (sec)"
                    stroke="#F59E0B"
                    strokeWidth={2}
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="min-w-0 rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Corridor Density &amp; Speed Snapshot (Top 10 Arterials)
            </h3>
            <div className="text-xs text-slate-400">
              Simulated vehicles/km vs. average corridor speed
            </div>
          </div>

          <div className="h-64 min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={corridorDensityData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                <XAxis dataKey="corridor" stroke="#64748B" fontSize={10} interval={0} angle={-18} textAnchor="end" height={48} />
                <YAxis stroke="#64748B" fontSize={11} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0F172A',
                    border: '1px solid #1E293B',
                    fontSize: '12px',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Bar dataKey="density" name="Density (veh/km)" fill="#3B82F6" radius={[3, 3, 0, 0]} />
                <Bar dataKey="speed" name="Avg Speed (km/h)" fill="#16A34A" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Fixed-Time vs Adaptive Benchmark Results (Explicit Empty State until Run) */}
      <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Fixed-Time vs. Adaptive Signal Benchmark Comparison
            </h3>
            <div className="text-xs text-slate-400">
              Deterministic seed-locked comparison under identical Bhopal vehicle arrivals
            </div>
          </div>
          {latestBenchmark && (
            <span className="text-xs font-mono tabular-nums text-emerald-400">
              Wait reduction: {latestBenchmark.waitReductionPct}% · Seed {latestBenchmark.seed}
            </span>
          )}
        </div>

        {!latestBenchmark ? (
          <div className="py-12 text-center space-y-3 border border-dashed border-slate-800 rounded-md">
            <div className="text-sm text-slate-300 font-medium">
              No benchmark comparison executed yet
            </div>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              UrbanFlow does not show fabricated benchmark curves. Run a deterministic 120-step
              simulation to measure Fixed-Time vs. Coordinated Adaptive wait times and queues.
            </p>
            <button
              type="button"
              disabled={runningBench}
              onClick={handleQuickBenchmark}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              <span>{runningBench ? 'Running...' : 'Run 120-Step Benchmark Now'}</span>
            </button>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3.5">
                <div className="text-slate-400">Fixed-Time Mean Wait</div>
                <div className="mt-1 text-lg font-mono tabular-nums font-semibold text-amber-400">
                  {latestBenchmark.fixed.avgWaitSec}s
                </div>
              </div>
              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3.5">
                <div className="text-slate-400">Adaptive Mean Wait</div>
                <div className="mt-1 text-lg font-mono tabular-nums font-semibold text-emerald-400">
                  {latestBenchmark.adaptive.avgWaitSec}s
                </div>
              </div>
              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3.5">
                <div className="text-slate-400">Max Queue (Fixed / Adaptive)</div>
                <div className="mt-1 text-lg font-mono tabular-nums font-semibold text-slate-100">
                  {latestBenchmark.fixed.maxQueue} / {latestBenchmark.adaptive.maxQueue}
                </div>
              </div>
              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3.5">
                <div className="text-slate-400">Completed Trips (Fixed / Adaptive)</div>
                <div className="mt-1 text-lg font-mono tabular-nums font-semibold text-sky-400">
                  {latestBenchmark.fixed.completedTrips} / {latestBenchmark.adaptive.completedTrips}
                </div>
              </div>
            </div>

            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={latestBenchmark.timeSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                  <XAxis dataKey="step" stroke="#64748B" fontSize={11} />
                  <YAxis stroke="#64748B" fontSize={11} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0F172A',
                      border: '1px solid #1E293B',
                      fontSize: '12px',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Area
                    type="monotone"
                    dataKey="fixedAvgWait"
                    name="Fixed-Time Avg Wait (s)"
                    stroke="#F59E0B"
                    fill="#F59E0B"
                    fillOpacity={0.14}
                  />
                  <Area
                    type="monotone"
                    dataKey="adaptiveAvgWait"
                    name="Adaptive Avg Wait (s)"
                    stroke="#16A34A"
                    fill="#16A34A"
                    fillOpacity={0.18}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </div>

      {/* Module 5: Camera-Informed Adaptive vs Simulation-Only Adaptive Benchmark */}
      <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Camera-Informed vs. Simulation-Only Adaptive Control Benchmark (Module 5)
            </h3>
            <div className="text-xs text-slate-400">
              Identical seeded arrival schedule comparing simulation-only adaptive control against
              camera-informed predictive control (recorded CV replay or deterministic scenario)
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningCvBench}
              onClick={() => void handleCameraControlBenchmark(false)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium disabled:opacity-50"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              <span>
                {runningCvBench ? 'Running...' : 'Run Deterministic Scenario'}
              </span>
            </button>

            <button
              type="button"
              disabled={runningCvBench || recordedCvTrace.length === 0}
              onClick={() => void handleCameraControlBenchmark(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-slate-200 text-xs font-medium disabled:opacity-40"
            >
              <Video className="w-3.5 h-3.5 text-cyan-400" />
              <span>Replay Recorded CV ({recordedCvTrace.length})</span>
            </button>
          </div>
        </div>

        {cvBenchError && (
          <div className="text-xs text-red-300 bg-red-950/40 border border-red-800/70 rounded px-3 py-2">
            {cvBenchError}
          </div>
        )}

        {/* Active Camera-Derived vs Simulated Provenance Strip */}
        <div className="rounded-md bg-[#0B1120] border border-slate-800 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px]">
            <span className="text-cyan-400">
              Live CV Intersections: {snapshot?.predictiveControl?.activeCameraIntersections.length ?? 0}
            </span>
            <span className="text-amber-400">
              Fallback Intersections: {snapshot?.predictiveControl?.fallbackIntersections.length ?? 0}
            </span>
            <span className="text-slate-400">
              Rejected Telemetry: {snapshot?.predictiveControl?.totalRejectedPackets ?? 0}
            </span>
          </div>
          <span className="text-[11px] text-slate-500">
            Camera-derived metrics are tracked separately from simulated baselines
          </span>
        </div>

        {!cvBenchmark ? (
          <div className="py-10 text-center space-y-2 border border-dashed border-slate-800 rounded-md">
            <div className="text-sm text-slate-300 font-medium">
              No Camera-Informed Adaptive benchmark executed yet
            </div>
            <p className="text-xs text-slate-400 max-w-lg mx-auto">
              Run a deterministic 120-step comparison (or record real video telemetry in Camera
              Intelligence and replay it here) to compare wait time, travel time, throughput, max
              queue, and spillback events honestly.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-md bg-[#0B1120] border border-cyan-900/50 px-3.5 py-2.5 text-xs text-slate-300 leading-relaxed">
              <span className="font-semibold text-cyan-400">Measured Outcome: </span>
              {cvBenchmark.honestAssessment}
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 text-xs font-mono tabular-nums">
              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                <div className="font-sans text-slate-400">Avg Wait (Sim / CV)</div>
                <div className="mt-1 text-base font-semibold text-slate-100">
                  {cvBenchmark.simulationOnlyAdaptive.avgWaitSec}s /{' '}
                  <span className="text-cyan-400">{cvBenchmark.cameraInformedAdaptive.avgWaitSec}s</span>
                </div>
                <div className="text-[11px] text-slate-500">Delta: {cvBenchmark.waitDeltaPct}%</div>
              </div>

              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                <div className="font-sans text-slate-400">Travel Time (Sim / CV)</div>
                <div className="mt-1 text-base font-semibold text-slate-100">
                  {cvBenchmark.simulationOnlyAdaptive.avgTravelTimeSec}s /{' '}
                  <span className="text-cyan-400">
                    {cvBenchmark.cameraInformedAdaptive.avgTravelTimeSec}s
                  </span>
                </div>
                <div className="text-[11px] text-slate-500">
                  Delta: {cvBenchmark.travelTimeDeltaPct}%
                </div>
              </div>

              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                <div className="font-sans text-slate-400">Throughput (Sim / CV)</div>
                <div className="mt-1 text-base font-semibold text-slate-100">
                  {cvBenchmark.simulationOnlyAdaptive.completedTrips} /{' '}
                  <span className="text-emerald-400">
                    {cvBenchmark.cameraInformedAdaptive.completedTrips}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500">
                  Delta: {cvBenchmark.throughputDeltaPct}%
                </div>
              </div>

              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                <div className="font-sans text-slate-400">Max Queue (Sim / CV)</div>
                <div className="mt-1 text-base font-semibold text-slate-100">
                  {cvBenchmark.simulationOnlyAdaptive.maxQueue} /{' '}
                  {cvBenchmark.cameraInformedAdaptive.maxQueue}
                </div>
                <div className="text-[11px] text-slate-500">
                  Delta: {cvBenchmark.queueDelta >= 0 ? `+${cvBenchmark.queueDelta}` : cvBenchmark.queueDelta}
                </div>
              </div>

              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                <div className="font-sans text-slate-400">Spillback Events</div>
                <div className="mt-1 text-base font-semibold text-slate-100">
                  {cvBenchmark.simulationOnlyAdaptive.spillbackEvents} /{' '}
                  {cvBenchmark.cameraInformedAdaptive.spillbackEvents}
                </div>
                <div className="text-[11px] text-slate-500">
                  Events: {cvBenchmark.telemetryEventsReplayed} ({cvBenchmark.telemetrySource})
                </div>
              </div>
            </div>

            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={cvBenchmark.timeSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                  <XAxis dataKey="step" stroke="#64748B" fontSize={11} />
                  <YAxis stroke="#64748B" fontSize={11} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0F172A',
                      border: '1px solid #1E293B',
                      fontSize: '12px',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Area
                    type="monotone"
                    dataKey="simAdaptiveWait"
                    name="Simulation-Only Adaptive Wait (s)"
                    stroke="#38BDF8"
                    fill="#38BDF8"
                    fillOpacity={0.14}
                  />
                  <Area
                    type="monotone"
                    dataKey="cvAdaptiveWait"
                    name="Camera-Informed Adaptive Wait (s)"
                    stroke="#22D3EE"
                    fill="#22D3EE"
                    fillOpacity={0.18}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </div>

      {/* Module 6: Traffic Prediction Accuracy Engine */}
      <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-cyan-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                Traffic Prediction Accuracy Engine (Observed vs. Predicted)
              </h3>
            </div>
            <div className="text-xs text-slate-400 mt-0.5">
              Strict timestamp &amp; horizon matching (15s / 30s / 60s) · Zero-actual values safely excluded from MAPE
            </div>
          </div>

          {user && accuracyReport && accuracyReport.overall.matchedSamples > 0 ? (
            <button
              type="button"
              disabled={savingEval}
              onClick={handleSavePredictionEvaluation}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingEval ? 'Saving...' : 'Save Evaluation to PostgreSQL'}</span>
            </button>
          ) : (
            <span className="text-xs text-slate-500">
              {user
                ? 'Waiting for matched predictions past 15s horizon...'
                : 'Sign in to archive accuracy evaluations'}
            </span>
          )}
        </div>

        {evalFeedback && (
          <div
            className={`rounded-md border px-3 py-2 text-xs flex items-center gap-2 ${
              evalFeedback.type === 'error'
                ? 'border-red-800/70 bg-red-950/40 text-red-200'
                : 'border-emerald-800/60 bg-emerald-950/30 text-emerald-200'
            }`}
          >
            {evalFeedback.type === 'error' ? (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-red-400" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
            )}
            <span>{evalFeedback.text}</span>
          </div>
        )}

        {!accuracyReport || accuracyReport.overall.matchedSamples === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-md space-y-1">
            <div className="text-slate-300 font-medium">
              No matched prediction-to-observation pairs available yet
            </div>
            <div>
              Pending predictions: {accuracyReport?.overall.pendingPredictions ?? 0}. Accuracy is
              computed strictly once target horizons (15s / 30s / 60s) are observed — never from
              unmatched predictions.
            </div>
          </div>
        ) : (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 font-mono tabular-nums">
              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                <div className="font-sans text-slate-400">Matched Pairs</div>
                <div className="mt-1 text-base font-semibold text-slate-100">
                  {accuracyReport.overall.matchedSamples}
                </div>
                <div className="text-[11px] text-slate-500">
                  Pending: {accuracyReport.overall.pendingPredictions}
                </div>
              </div>
              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                <div className="font-sans text-slate-400">Overall MAE</div>
                <div className="mt-1 text-base font-semibold text-sky-400">
                  {accuracyReport.overall.mae !== null ? `${accuracyReport.overall.mae} veh` : 'N/A'}
                </div>
              </div>
              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                <div className="font-sans text-slate-400">Overall RMSE</div>
                <div className="mt-1 text-base font-semibold text-cyan-400">
                  {accuracyReport.overall.rmse !== null ? `${accuracyReport.overall.rmse} veh` : 'N/A'}
                </div>
              </div>
              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                <div className="font-sans text-slate-400">Zero-Safe MAPE</div>
                <div className="mt-1 text-base font-semibold text-amber-300">
                  {accuracyReport.overall.mapePct !== null
                    ? `${accuracyReport.overall.mapePct}%`
                    : 'N/A'}
                </div>
                <div className="text-[10px] text-slate-500">
                  Excl. {accuracyReport.overall.excludedZeroActuals} zero actuals
                </div>
              </div>
              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                <div className="font-sans text-slate-400">Prediction Bias</div>
                <div className="mt-1 text-base font-semibold text-slate-100">
                  {accuracyReport.overall.bias !== null
                    ? `${accuracyReport.overall.bias >= 0 ? '+' : ''}${accuracyReport.overall.bias}`
                    : 'N/A'}
                </div>
                <div className="text-[10px] text-slate-500 capitalize">
                  {accuracyReport.overall.biasDirection.replace('_', ' ')}
                </div>
              </div>
            </div>

            <div className="rounded-md bg-[#0B1120] border border-slate-800 px-3.5 py-2.5 text-slate-300">
              {accuracyReport.comparisonSummary}
              {accuracyReport.overall.mapeNote && (
                <div className="text-[11px] text-slate-500 mt-1">
                  {accuracyReport.overall.mapeNote}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Horizon Breakdown */}
              <div className="rounded-md bg-[#0B1120] border border-slate-800 p-3.5 space-y-2">
                <div className="font-semibold text-slate-200">Accuracy by Forecast Horizon</div>
                <table className="w-full text-left border-collapse text-[11px] font-mono">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-1.5 pr-2 font-sans">Horizon</th>
                      <th className="py-1.5 px-2 text-right">Pairs</th>
                      <th className="py-1.5 px-2 text-right">MAE</th>
                      <th className="py-1.5 px-2 text-right">RMSE</th>
                      <th className="py-1.5 pl-2 text-right">Bias</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {accuracyReport.byHorizon.map((h) => (
                      <tr key={h.horizonSec}>
                        <td className="py-1.5 pr-2 text-slate-200">{h.horizonSec}s</td>
                        <td className="py-1.5 px-2 text-right text-slate-300">
                          {h.metrics.matchedSamples}
                        </td>
                        <td className="py-1.5 px-2 text-right text-sky-400">
                          {h.metrics.mae !== null ? h.metrics.mae : 'N/A'}
                        </td>
                        <td className="py-1.5 px-2 text-right text-cyan-400">
                          {h.metrics.rmse !== null ? h.metrics.rmse : 'N/A'}
                        </td>
                        <td className="py-1.5 pl-2 text-right text-slate-300">
                          {h.metrics.bias !== null ? h.metrics.bias : 'N/A'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Camera-Informed vs Simulation-Only */}
              <div className="rounded-md bg-[#0B1120] border border-slate-800 p-3.5 space-y-2">
                <div className="font-semibold text-slate-200">
                  Camera-Informed vs. Simulation-Only Accuracy
                </div>
                <table className="w-full text-left border-collapse text-[11px] font-mono">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-1.5 pr-2 font-sans">Source</th>
                      <th className="py-1.5 px-2 text-right">Pairs</th>
                      <th className="py-1.5 px-2 text-right">MAE</th>
                      <th className="py-1.5 px-2 text-right">RMSE</th>
                      <th className="py-1.5 pl-2 text-right">MAPE</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    <tr>
                      <td className="py-1.5 pr-2 font-sans text-cyan-400">Camera-Informed (CV)</td>
                      <td className="py-1.5 px-2 text-right text-slate-300">
                        {accuracyReport.cameraInformed.matchedSamples}
                      </td>
                      <td className="py-1.5 px-2 text-right text-slate-200">
                        {accuracyReport.cameraInformed.mae !== null
                          ? accuracyReport.cameraInformed.mae
                          : 'N/A'}
                      </td>
                      <td className="py-1.5 px-2 text-right text-slate-200">
                        {accuracyReport.cameraInformed.rmse !== null
                          ? accuracyReport.cameraInformed.rmse
                          : 'N/A'}
                      </td>
                      <td className="py-1.5 pl-2 text-right text-slate-300">
                        {accuracyReport.cameraInformed.mapePct !== null
                          ? `${accuracyReport.cameraInformed.mapePct}%`
                          : 'N/A'}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-1.5 pr-2 font-sans text-sky-400">Simulation-Only</td>
                      <td className="py-1.5 px-2 text-right text-slate-300">
                        {accuracyReport.simulationOnly.matchedSamples}
                      </td>
                      <td className="py-1.5 px-2 text-right text-slate-200">
                        {accuracyReport.simulationOnly.mae !== null
                          ? accuracyReport.simulationOnly.mae
                          : 'N/A'}
                      </td>
                      <td className="py-1.5 px-2 text-right text-slate-200">
                        {accuracyReport.simulationOnly.rmse !== null
                          ? accuracyReport.simulationOnly.rmse
                          : 'N/A'}
                      </td>
                      <td className="py-1.5 pl-2 text-right text-slate-300">
                        {accuracyReport.simulationOnly.mapePct !== null
                          ? `${accuracyReport.simulationOnly.mapePct}%`
                          : 'N/A'}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            {savedEvaluations.length > 0 && (
              <div className="text-[11px] text-slate-400">
                Persisted accuracy evaluations in Cloud SQL PostgreSQL: {savedEvaluations.length} (latest MAE:{' '}
                {savedEvaluations[0].mae ?? 'N/A'}, matched pairs: {savedEvaluations[0].matchedSamples}).
              </div>
            )}
          </div>
        )}
      </div>

      {/* Module 6: Advanced 4-Way Benchmark Comparison */}
      <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                4-Way Controller Benchmark (Fixed vs. Sim-Adaptive vs. Camera-Adaptive vs. Optimized)
              </h3>
            </div>
            <div className="text-xs text-slate-400 mt-0.5">
              Identical Bhopal seed, arrival schedule, emergency dispatch &amp; telemetry replay · Full multi-metric trade-off &amp; 0-violation safety audit
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningFourWay}
              onClick={() => handleRunFourWayBenchmark(false)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium disabled:opacity-50"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              <span>{runningFourWay ? 'Running 4-Way...' : 'Run 4-Way Benchmark'}</span>
            </button>
            <button
              type="button"
              disabled={runningFourWay || recordedCvTrace.length === 0}
              onClick={() => handleRunFourWayBenchmark(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium disabled:opacity-50"
            >
              <Video className="w-3.5 h-3.5" />
              <span>4-Way Replay ({recordedCvTrace.length} CV)</span>
            </button>
          </div>
        </div>

        {fourWayError && <div className="text-xs text-red-400">{fourWayError}</div>}

        {!fourWayResult ? (
          <div className="py-8 text-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-md">
            Execute the 4-way benchmark to compare Fixed-Time, Simulation-Only Adaptive,
            Camera-Informed Adaptive (v0), and Optimized Camera-Informed (
            <span className="font-mono text-cyan-300">
              {snapshot?.explainableAi?.activeConfigVersion ?? 'v0-baseline'}
            </span>
            ) on an identical seeded scenario.
          </div>
        ) : (
          <div className="space-y-4 text-xs">
            <div className="rounded-md bg-[#0B1120] border border-slate-800 p-3.5 space-y-1.5">
              <div className="text-slate-200 leading-relaxed">{fourWayResult.tradeoffAssessment}</div>
              <div className="text-[11px] text-slate-500">{fourWayResult.nonRealWorldDisclaimer}</div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-[#0D1424] text-slate-400">
                    <th className="py-2 px-3 font-medium">Controller</th>
                    <th className="py-2 px-3 font-medium text-right">Avg Wait</th>
                    <th className="py-2 px-3 font-medium text-right">Avg Travel</th>
                    <th className="py-2 px-3 font-medium text-right">Throughput</th>
                    <th className="py-2 px-3 font-medium text-right">Spillback</th>
                    <th className="py-2 px-3 font-medium text-right">Mean/Max Q</th>
                    <th className="py-2 px-3 font-medium text-right">Pred MAE</th>
                    <th className="py-2 px-3 font-medium text-right">Safety Viol.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                  {(
                    [
                      'fixed',
                      'sim_adaptive',
                      'camera_adaptive',
                      'optimized_camera_adaptive',
                    ] as FourWayControllerKey[]
                  ).map((key) => {
                    const m = fourWayResult.controllers[key];
                    const cmp = fourWayResult.comparisonsVsFixed.find(
                      (c) => c.controllerKey === key,
                    );
                    return (
                      <tr key={key}>
                        <td className="py-2.5 px-3 font-sans">
                          <div className="font-medium text-slate-100">{m.label}</div>
                          <div className="text-[10px] font-mono text-slate-500">
                            {m.configVersion} · {m.completedTrips} trips
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-200">
                          <div>{m.avgWaitSec}s</div>
                          {key !== 'fixed' && cmp && (
                            <div className="text-[10px] text-slate-400">
                              {cmp.waitDeltaVsFixedPct >= 0 ? '+' : ''}
                              {cmp.waitDeltaVsFixedPct}%
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-200">
                          <div>{m.avgTravelTimeSec}s</div>
                          {key !== 'fixed' && cmp && (
                            <div className="text-[10px] text-slate-400">
                              {cmp.travelTimeDeltaVsFixedPct >= 0 ? '+' : ''}
                              {cmp.travelTimeDeltaVsFixedPct}%
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right text-sky-400">
                          <div>{m.throughputVehPerHour} v/h</div>
                          {key !== 'fixed' && cmp && (
                            <div className="text-[10px] text-slate-400">
                              {cmp.throughputDeltaVsFixedPct >= 0 ? '+' : ''}
                              {cmp.throughputDeltaVsFixedPct}%
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-300">
                          {m.spillbackEvents}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-300">
                          {m.meanQueue} / {m.maxQueue}
                        </td>
                        <td className="py-2.5 px-3 text-right text-cyan-400">
                          {m.predictionMae !== null ? m.predictionMae : 'N/A'}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-semibold ${
                            m.safetyAudit.totalViolations === 0
                              ? 'text-emerald-400'
                              : 'text-red-400'
                          }`}
                        >
                          {m.safetyAudit.totalViolations}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={fourWayResult.timeSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                  <XAxis dataKey="step" stroke="#64748B" fontSize={11} />
                  <YAxis stroke="#64748B" fontSize={11} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0F172A',
                      border: '1px solid #1E293B',
                      fontSize: '12px',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Line type="monotone" dataKey="fixedWait" name="Fixed Wait (s)" stroke="#F59E0B" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="simAdaptiveWait" name="Sim-Adaptive Wait (s)" stroke="#38BDF8" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="cameraAdaptiveWait" name="Camera-Adaptive v0 Wait (s)" stroke="#22D3EE" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="optimizedCameraWait" name="Optimized Camera Wait (s)" stroke="#10B981" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </div>

      {/* Module 7: Multi-Seed, Multi-Demand 4-Controller Network-Wide Benchmark */}
      <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-cyan-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                Multi-Seed Network-Wide Cooperative Benchmark (Module 7)
              </h3>
            </div>
            <div className="text-xs text-slate-400 mt-0.5">
              3 seeds (202604–202606) × 2 demand levels (1.0x, 1.4x) comparing Fixed-Time,
              Individual Adaptive, Camera-Informed Adaptive, and Cooperative Multi-Intersection
              Control under identical arrivals &amp; emergencies · Reports mean ± stdDev (never single-seed claims)
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningNetBench}
              onClick={() => void handleRunNetworkBenchmark()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium disabled:opacity-50"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              <span>{runningNetBench ? 'Running 6 Scenarios × 4...' : 'Run Multi-Seed Network Benchmark'}</span>
            </button>
            {user && netBenchResult && (
              <button
                type="button"
                disabled={savingNetBench}
                onClick={() => void handleSaveNetworkBenchmark()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingNetBench ? 'Saving...' : 'Save to PostgreSQL'}</span>
              </button>
            )}
          </div>
        </div>

        {netBenchError && <div className="text-xs text-red-400">{netBenchError}</div>}
        {netBenchNotice && <div className="text-xs text-emerald-400">{netBenchNotice}</div>}

        {!netBenchResult ? (
          <div className="py-8 text-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-md space-y-1">
            <div className="text-slate-300 font-medium">
              No multi-seed network-wide benchmark executed yet
            </div>
            <div>
              Runs 24 deterministic simulations (3 seeds × 2 demands × 4 controllers) with full FSM
              &amp; starvation safety verification. Persisted experiments in PostgreSQL:{' '}
              {savedNetworkExperiments.length}.
            </div>
          </div>
        ) : (
          <div className="space-y-4 text-xs">
            <div className="rounded-md bg-[#0B1120] border border-slate-800 p-3.5 space-y-1.5">
              <div className="text-slate-200 leading-relaxed">
                {netBenchResult.multiMetricAssessment}
              </div>
              <div className="text-[11px] text-slate-500">
                {netBenchResult.nonRealWorldDisclaimer}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-[#0D1424] text-slate-400">
                    <th className="py-2 px-3 font-medium">Controller (n=6 runs)</th>
                    <th className="py-2 px-3 font-medium text-right">Wait (mean ± σ)</th>
                    <th className="py-2 px-3 font-medium text-right">Throughput (v/h)</th>
                    <th className="py-2 px-3 font-medium text-right">Corridor Travel</th>
                    <th className="py-2 px-3 font-medium text-right">Green Wave %</th>
                    <th className="py-2 px-3 font-medium text-right">Spillback</th>
                    <th className="py-2 px-3 font-medium text-right">Safety / Starv</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                  {(
                    netBenchResult.includedControllers ??
                    ([
                      'fixed',
                      'individual_adaptive',
                      'camera_adaptive',
                      'cooperative_multi_intersection',
                    ] as NetworkBenchmarkControllerKey[])
                  )
                    .filter((key) => Boolean(netBenchResult.aggregates[key]))
                    .map((key) => {
                      const agg = netBenchResult.aggregates[key];
                      return (
                        <tr key={key}>
                          <td className="py-2.5 px-3 font-sans font-medium text-slate-100">
                            {agg.label}
                          </td>
                          <td className="py-2.5 px-3 text-right text-slate-200">
                            {agg.avgWaitSec.mean}s ± {agg.avgWaitSec.stdDev}s
                          </td>
                          <td className="py-2.5 px-3 text-right text-sky-400">
                            {agg.throughputVehPerHour.mean} ± {agg.throughputVehPerHour.stdDev}
                          </td>
                          <td className="py-2.5 px-3 text-right text-slate-200">
                            {agg.corridorTravelTimeSec.mean}s ± {agg.corridorTravelTimeSec.stdDev}s
                          </td>
                          <td className="py-2.5 px-3 text-right text-emerald-400">
                            {agg.greenWaveProgressionPct.mean}%
                          </td>
                          <td className="py-2.5 px-3 text-right text-slate-300">
                            {agg.spillbackEvents.mean}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-semibold ${
                              agg.totalSafetyViolations === 0 && agg.totalStarvationViolations === 0
                                ? 'text-emerald-400'
                                : 'text-red-400'
                            }`}
                          >
                            {agg.totalSafetyViolations} / {agg.totalStarvationViolations}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>

            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={(
                    netBenchResult.includedControllers ??
                    ([
                      'fixed',
                      'individual_adaptive',
                      'camera_adaptive',
                      'cooperative_multi_intersection',
                    ] as NetworkBenchmarkControllerKey[])
                  )
                    .filter((k) => Boolean(netBenchResult.aggregates[k]))
                    .map((k) => ({
                      name:
                        k === 'fixed'
                          ? 'Fixed'
                          : k === 'individual_adaptive'
                            ? 'Indiv Adaptive'
                            : k === 'camera_adaptive'
                              ? 'Camera Adaptive'
                              : k === 'optimized_camera_adaptive'
                                ? 'Opt Camera'
                                : 'Cooperative',
                      meanWait: netBenchResult.aggregates[k].avgWaitSec.mean,
                      greenWavePct: netBenchResult.aggregates[k].greenWaveProgressionPct.mean,
                    }))}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                  <XAxis dataKey="name" stroke="#64748B" fontSize={11} />
                  <YAxis stroke="#64748B" fontSize={11} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0F172A',
                      border: '1px solid #1E293B',
                      fontSize: '12px',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar dataKey="meanWait" name="Mean Wait (s)" fill="#F59E0B" radius={[3, 3, 0, 0]} />
                  <Bar
                    dataKey="greenWavePct"
                    name="Green-Wave Progression (%)"
                    fill="#10B981"
                    radius={[3, 3, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
