import { useMemo, useState } from 'react';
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
import {
  Activity,
  Download,
  FlaskConical,
  Save,
  ShieldCheck,
  Sliders,
  Video,
} from 'lucide-react';
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  CHART_THEME,
  DataTableContainer,
  EmptyState,
  NoticeBanner,
  OperatorSummaryBar,
  PageHeader,
  ProvenanceChip,
  SectionCard,
  SegmentedTabs,
  SELECT_CLS,
  StatusBadge,
  TABLE_HEAD_CLS,
  TABLE_TD_CLS,
  TABLE_TH_CLS,
  TABLE_TR_CLS,
} from '../components/ui/ControlRoomPrimitives.tsx';
import { ExecutiveImpactPanel } from '../components/intelligence/ExecutiveImpactPanel.tsx';
import { useToast } from '../components/ui/ToastProvider.tsx';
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
  NavSectionId,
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
  onNavigate?: (section: NavSectionId) => void;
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
  onNavigate,
}: AnalyticsPageProps) {
  const { pushToast } = useToast();
  const [viewMode, setViewMode] = useState<'executive' | 'benchmarks'>('executive');

  // Filter controls
  const [demandFilter, setDemandFilter] = useState<number>(1.35);
  const [stepsFilter, setStepsFilter] = useState<number>(120);
  const [horizonFilter, setHorizonFilter] = useState<15 | 30 | 60>(30);

  const [runningBench, setRunningBench] = useState(false);
  const [quickBenchError, setQuickBenchError] = useState<string | null>(null);
  const [runningCvBench, setRunningCvBench] = useState(false);
  const [cvBenchmark, setCvBenchmark] = useState<CameraControlBenchmarkResult | null>(null);
  const [cvBenchError, setCvBenchError] = useState<string | null>(null);

  const [runningFourWay, setRunningFourWay] = useState(false);
  const [fourWayResult, setFourWayResult] = useState<FourWayBenchmarkResult | null>(null);
  const [fourWayError, setFourWayError] = useState<string | null>(null);
  const [savingEval, setSavingEval] = useState(false);
  const [evalFeedback, setEvalFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [runningNetBench, setRunningNetBench] = useState(false);
  const [netBenchResult, setNetBenchResult] = useState<NetworkBenchmarkExperimentResult | null>(null);
  const [netBenchError, setNetBenchError] = useState<string | null>(null);
  const [savingNetBench, setSavingNetBench] = useState(false);
  const [netBenchNotice, setNetBenchNotice] = useState<string | null>(null);

  const accuracyReport = snapshot?.explainableAi?.predictionAccuracy;

  const downloadBlob = (filename: string, content: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    pushToast({ tone: 'info', title: `Exported ${filename}` });
  };

  const handleExportJson = () => {
    const payload = {
      exportedAtIso: new Date().toISOString(),
      city: network.city,
      provenance: 'SIMULATED',
      filters: { demandMultiplier: demandFilter, steps: stepsFilter, horizonSec: horizonFilter },
      historySeries,
      latestBenchmark,
      cvBenchmark,
      fourWayResult,
      netBenchResult,
      accuracyReport,
    };
    downloadBlob('urbanflow-analytics-export.json', JSON.stringify(payload, null, 2), 'application/json');
  };

  const handleExportCsv = () => {
    const rows: string[] = [];
    if (latestBenchmark && latestBenchmark.timeSeries.length > 0) {
      rows.push('step,fixedAvgWaitSec,adaptiveAvgWaitSec,demandMultiplier,seed');
      for (const p of latestBenchmark.timeSeries) {
        rows.push(
          `${p.step},${p.fixedAvgWait},${p.adaptiveAvgWait},${latestBenchmark.demandMultiplier},${latestBenchmark.seed}`,
        );
      }
    } else {
      rows.push('tick,avgSpeedKmh,avgWaitSec,totalQueued,totalVehicles');
      for (const h of historySeries) {
        rows.push(`${h.tick},${h.avgSpeedKmh},${h.avgWaitSec},${h.totalQueued},${h.totalVehicles}`);
      }
    }
    downloadBlob('urbanflow-telemetry-benchmark.csv', rows.join('\n'), 'text/csv;charset=utf-8');
  };

  const handleRunNetworkBenchmark = async () => {
    setRunningNetBench(true);
    setNetBenchError(null);
    setNetBenchNotice(null);
    try {
      const res = await runNetworkBenchmarkApi({
        name: 'Bhopal Multi-Seed Multi-Demand Cooperative Benchmark',
        seeds: [202604, 202605, 202606],
        demandLevels: [1.0, demandFilter >= 1.2 ? demandFilter : 1.4],
        steps: Math.min(90, Math.max(45, Math.round(stepsFilter / 2))),
        emergencyOriginId: 'aiims-bhopal',
        emergencyDestinationId: 'roshanpura',
      });
      setNetBenchResult(res);
      pushToast({ tone: 'success', title: 'Multi-seed network benchmark complete' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network benchmark failed.';
      setNetBenchError(msg);
      pushToast({ tone: 'error', title: 'Network benchmark failed', detail: msg });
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
      const msg = 'Multi-seed network benchmark archived to Cloud SQL PostgreSQL.';
      setNetBenchNotice(msg);
      pushToast({ tone: 'success', title: 'Benchmark saved to Cloud SQL' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save network benchmark.';
      setNetBenchError(msg);
      pushToast({ tone: 'error', title: 'Save failed', detail: msg });
    } finally {
      setSavingNetBench(false);
    }
  };

  const handleRunFourWayBenchmark = async (useRecorded: boolean) => {
    setRunningFourWay(true);
    setFourWayError(null);
    try {
      const steps = Math.min(180, Math.max(60, stepsFilter));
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
        demandMultiplier: demandFilter,
        steps,
        targetIntersectionId: 'board-office',
        recordedTelemetry: normalizedRecorded,
        optimizedParameters: snapshot?.explainableAi?.activeParameters,
        optimizedConfigVersion: snapshot?.explainableAi?.activeConfigVersion ?? 'v1-optimized',
      });
      setFourWayResult(res);
      pushToast({ tone: 'success', title: '4-way benchmark completed' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '4-way benchmark failed.';
      setFourWayError(msg);
      pushToast({ tone: 'error', title: '4-way benchmark failed', detail: msg });
    } finally {
      setRunningFourWay(false);
    }
  };

  const handleSavePredictionEvaluation = async () => {
    if (!accuracyReport || !user) return;
    const horizonEntry = accuracyReport.byHorizon.find((h) => h.horizonSec === horizonFilter);
    if (!horizonEntry || horizonEntry.metrics.matchedSamples === 0) {
      setEvalFeedback({
        type: 'error',
        text: `No matched observations available for the ${horizonFilter}s horizon yet. Wait for predictions to mature before archiving.`,
      });
      return;
    }
    setSavingEval(true);
    setEvalFeedback(null);
    try {
      const metrics = horizonEntry.metrics;
      await persistPredictionEvaluation({
        intersectionId: 'ALL',
        approach: 'ALL',
        horizonSec: horizonFilter,
        dataSource:
          accuracyReport.cameraInformed.matchedSamples > 0
            ? 'CAMERA_AND_SIMULATION'
            : 'SIMULATION',
        matchedSamples: metrics.matchedSamples,
        mae: metrics.mae,
        rmse: metrics.rmse,
        mapePct: metrics.mapePct,
        bias: metrics.bias,
        excludedZeroActuals: metrics.excludedZeroActuals,
        evaluatedAtIso: accuracyReport.evaluatedAtIso,
      });
      if (onRefreshDb) await onRefreshDb();
      setEvalFeedback({
        type: 'success',
        text: `Prediction accuracy (${horizonFilter}s horizon) persisted to Cloud SQL PostgreSQL.`,
      });
      pushToast({ tone: 'success', title: 'Prediction evaluation archived' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save evaluation.';
      setEvalFeedback({ type: 'error', text: msg });
      pushToast({ tone: 'error', title: 'Save failed', detail: msg });
    } finally {
      setSavingEval(false);
    }
  };

  const handleQuickBenchmark = async () => {
    setRunningBench(true);
    setQuickBenchError(null);
    try {
      const res = await runBenchmarkApi({
        name: `Quick ${stepsFilter}-Step Bhopal Benchmark`,
        seed: 202604,
        demandMultiplier: demandFilter,
        steps: stepsFilter,
        adaptiveMode: 'coordinated',
      });
      onBenchmarkComplete(res);
      pushToast({
        tone: 'success',
        title: `Benchmark complete (${res.waitReductionPct}% wait delta)`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Quick benchmark execution failed.';
      setQuickBenchError(msg);
      pushToast({ tone: 'error', title: 'Benchmark failed', detail: msg });
    } finally {
      setRunningBench(false);
    }
  };

  const handleCameraControlBenchmark = async (useRecorded: boolean) => {
    setRunningCvBench(true);
    setCvBenchError(null);
    try {
      const benchmarkSteps = stepsFilter;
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
        demandMultiplier: Math.max(1.2, demandFilter),
        steps: benchmarkSteps,
        adaptiveMode: 'coordinated',
        recordedTelemetry: normalizedRecorded,
      });
      setCvBenchmark(res);
      pushToast({ tone: 'success', title: 'Camera vs Sim benchmark finished' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Camera-informed benchmark failed.';
      setCvBenchError(msg);
      pushToast({ tone: 'error', title: 'Camera benchmark failed', detail: msg });
    } finally {
      setRunningCvBench(false);
    }
  };

  const corridorDensityData = useMemo(
    () =>
      network.segments.slice(0, 10).map((seg) => {
        const m = snapshot?.segmentMetrics[seg.id];
        return {
          corridor: seg.name.split(' ')[0] + ' ' + (seg.name.split(' ')[1] ?? ''),
          density: m ? m.densityVehPerKm : null,
          speed: m ? m.avgSpeedKmh : null,
        };
      }),
    [network.segments, snapshot],
  );

  return (
    <div className="space-y-5">
      <PageHeader
        meta={
          <>
            <span>Bhopal Traffic Reports</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{network.intersections.length} Junctions</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{historySeries.length} Recorded Updates</span>
          </>
        }
        title="Reports & Trends"
        description={`Review traffic trends and side-by-side comparison tests across ${network.intersections.length} Bhopal junctions. No fabricated data is shown.`}
        badges={
          <>
            <ProvenanceChip kind="SIMULATED" labelOverride="Practice Data" />
            <ProvenanceChip
              kind="CAMERA"
              labelOverride={`CAMERAS (${snapshot?.predictiveControl?.activeCameraIntersections.length ?? 0})`}
            />
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedTabs
              ariaLabel="Reports view"
              value={viewMode}
              onChange={setViewMode}
              items={[
                { id: 'executive', label: 'Simple Summary' },
                { id: 'benchmarks', label: 'Detailed Tests & Accuracy' },
              ]}
            />
            {viewMode === 'benchmarks' && onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('simulation')}
                className={BUTTON_SECONDARY}
              >
                <Sliders className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
                <span>Open Test Lab</span>
              </button>
            )}
            {viewMode === 'benchmarks' && (
              <>
                <button type="button" onClick={handleExportCsv} className={BUTTON_SECONDARY}>
                  <Download className="w-3.5 h-3.5" />
                  <span>Download CSV</span>
                </button>
                <button type="button" onClick={handleExportJson} className={BUTTON_SECONDARY}>
                  <Download className="w-3.5 h-3.5" />
                  <span>Download JSON</span>
                </button>
                <button
                  type="button"
                  disabled={runningBench}
                  onClick={handleQuickBenchmark}
                  className={BUTTON_PRIMARY}
                >
                  <FlaskConical className="w-3.5 h-3.5" />
                  <span>{runningBench ? `Running ${stepsFilter} Steps...` : 'Compare Fixed vs Auto'}</span>
                </button>
              </>
            )}
          </div>
        }
      />

      <OperatorSummaryBar
        tone="neutral"
        happening={
          latestBenchmark
            ? `Latest comparison shows ${latestBenchmark.waitReductionPct}% wait-time change on practice traffic.`
            : `Tracking ${historySeries.length} live updates across ${network.intersections.length} Bhopal junctions.`
        }
        where="Stay on Simple Summary for quick charts, or switch to Detailed Tests & Accuracy for full numbers."
        nextStep="Use Download CSV/JSON to share reports, or run a comparison test inside Detailed Tests & Accuracy."
      />

      {viewMode === 'executive' ? (
        <ExecutiveImpactPanel
          network={network}
          snapshot={snapshot}
          historySeries={historySeries}
          latestBenchmark={latestBenchmark}
          onExportJson={handleExportJson}
          onExportCsv={handleExportCsv}
        />
      ) : (
        <>
      {/* Scenario & Horizon Filter Bar */}
      <div className="rounded-xl bg-[var(--uf-card)] border border-[var(--uf-border)] p-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs items-end">
        <label className="space-y-1 block">
          <span className="text-[var(--uf-text-secondary)]">Benchmark Demand Scenario</span>
          <select
            value={demandFilter}
            onChange={(e) => setDemandFilter(Number(e.target.value))}
            className={SELECT_CLS}
          >
            <option value={1.0}>1.0x Normal Arterial Load</option>
            <option value={1.35}>1.35x Peak Rush Hour (Default)</option>
            <option value={1.65}>1.65x Heavy Surge Stress</option>
          </select>
        </label>
        <label className="space-y-1 block">
          <span className="text-[var(--uf-text-secondary)]">Evaluation Horizon Steps</span>
          <select
            value={stepsFilter}
            onChange={(e) => setStepsFilter(Number(e.target.value))}
            className={SELECT_CLS}
          >
            <option value={60}>60 Simulation Steps</option>
            <option value={120}>120 Simulation Steps</option>
            <option value={180}>180 Simulation Steps</option>
          </select>
        </label>
        <div className="space-y-1">
          <span className="text-[var(--uf-text-secondary)] block">Accuracy Forecast Horizon</span>
          <SegmentedTabs<'15' | '30' | '60'>
            ariaLabel="Accuracy forecast horizon"
            value={String(horizonFilter) as '15' | '30' | '60'}
            onChange={(v) => setHorizonFilter(Number(v) as 15 | 30 | 60)}
            items={[
              { id: '15', label: '15s' },
              { id: '30', label: '30s' },
              { id: '60', label: '60s' },
            ]}
          />
        </div>
      </div>

      {quickBenchError && (
        <NoticeBanner tone="error">{quickBenchError}</NoticeBanner>
      )}

      {/* Live Rolling Simulation Metrics */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <SectionCard
          title="Live Simulated Speed & Wait Time Trend"
          subtitle="Captured directly from active Bhopal simulation stream (SIMULATED)"
        >
          {historySeries.length < 2 ? (
            <EmptyState
              title="Collecting live simulation samples"
              description="Allow the simulation to advance for a few seconds to chart speed and wait trajectories."
            />
          ) : (
            <div className="h-64 min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={historySeries} margin={{ top: 8, right: 12, left: 0, bottom: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                  <XAxis
                    dataKey="tick"
                    stroke={CHART_THEME.axisStroke}
                    tick={CHART_THEME.axisTick}
                    label={{ value: 'Simulation step', position: 'insideBottom', offset: -8, fontSize: 11, fill: 'var(--uf-chart-tick)' }}
                  />
                  <YAxis stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} width={42} />
                  <Tooltip
                    contentStyle={CHART_THEME.tooltipStyle}
                    formatter={(val: unknown, name: unknown) => [
                      String(name).includes('Speed') ? `${val} km/h` : `${val} sec`,
                      String(name),
                    ]}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                  <Line
                    type="monotone"
                    dataKey="avgSpeedKmh"
                    name="Avg Speed (km/h)"
                    stroke={CHART_THEME.colors.blue}
                    strokeWidth={2}
                    dot={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="avgWaitSec"
                    name="Avg Wait (sec)"
                    stroke={CHART_THEME.colors.amber}
                    strokeWidth={2}
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </SectionCard>

        <SectionCard
          title="Corridor Density & Speed Snapshot (Top 10 Arterials)"
          subtitle="Simulated vehicles/km vs. average corridor speed (km/h)"
        >
          <div className="h-64 min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={corridorDensityData} margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                <XAxis
                  dataKey="corridor"
                  stroke={CHART_THEME.axisStroke}
                  tick={{ fill: 'var(--uf-chart-tick)', fontSize: 10 }}
                  interval={0}
                  angle={-18}
                  textAnchor="end"
                  height={48}
                />
                <YAxis stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} width={42} />
                <Tooltip
                  contentStyle={CHART_THEME.tooltipStyle}
                  formatter={(val: unknown, name: unknown) => [
                    String(name).includes('Density') ? `${val} veh/km` : `${val} km/h`,
                    String(name),
                  ]}
                />
                <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '6px' }} />
                <Bar dataKey="density" name="Density (veh/km)" fill={CHART_THEME.colors.blue} radius={[4, 4, 0, 0]} />
                <Bar dataKey="speed" name="Avg Speed (km/h)" fill={CHART_THEME.colors.green} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>
      </div>

      {/* Fixed-Time vs Adaptive Benchmark Results */}
      <SectionCard
        title="Fixed-Time vs. Adaptive Signal Benchmark Comparison"
        subtitle="Deterministic seed-locked comparison under identical Bhopal vehicle arrivals"
        right={
          latestBenchmark && (
            <span className="text-xs font-mono tabular-nums text-[var(--uf-good-fg)]">
              Wait delta: {latestBenchmark.waitReductionPct}% · Seed {latestBenchmark.seed}
            </span>
          )
        }
      >
        {!latestBenchmark ? (
          <EmptyState
            title="No benchmark comparison executed yet"
            description="UrbanFlow never displays fabricated curves. Run a deterministic comparison to measure Fixed-Time vs. Coordinated Adaptive delays and queues."
            action={
              <button
                type="button"
                disabled={runningBench}
                onClick={handleQuickBenchmark}
                className={BUTTON_PRIMARY}
              >
                <FlaskConical className="w-3.5 h-3.5" />
                <span>{runningBench ? 'Running...' : `Run ${stepsFilter}-Step Benchmark`}</span>
              </button>
            }
          />
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs font-mono tabular-nums">
              <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3.5">
                <div className="font-sans text-[var(--uf-text-secondary)]">Fixed-Time Mean Wait</div>
                <div className="mt-1 text-lg font-semibold text-[var(--uf-warning-fg)]">
                  {latestBenchmark.fixed.avgWaitSec}s
                </div>
              </div>
              <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3.5">
                <div className="font-sans text-[var(--uf-text-secondary)]">Adaptive Mean Wait</div>
                <div className="mt-1 text-lg font-semibold text-[var(--uf-good-fg)]">
                  {latestBenchmark.adaptive.avgWaitSec}s
                </div>
              </div>
              <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3.5">
                <div className="font-sans text-[var(--uf-text-secondary)]">Max Queue (Fixed / Adaptive)</div>
                <div className="mt-1 text-lg font-semibold text-[var(--uf-text-primary)]">
                  {latestBenchmark.fixed.maxQueue} / {latestBenchmark.adaptive.maxQueue}
                </div>
              </div>
              <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3.5">
                <div className="font-sans text-[var(--uf-text-secondary)]">Completed Trips</div>
                <div className="mt-1 text-lg font-semibold text-[var(--uf-accent-bright)]">
                  {latestBenchmark.fixed.completedTrips} / {latestBenchmark.adaptive.completedTrips}
                </div>
              </div>
            </div>

            <div className="h-64 min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={latestBenchmark.timeSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                  <XAxis dataKey="step" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                  <YAxis stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                  <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Area
                    type="monotone"
                    dataKey="fixedAvgWait"
                    name="Fixed-Time Avg Wait (s)"
                    stroke={CHART_THEME.colors.amber}
                    fill={CHART_THEME.colors.amber}
                    fillOpacity={0.14}
                  />
                  <Area
                    type="monotone"
                    dataKey="adaptiveAvgWait"
                    name="Adaptive Avg Wait (s)"
                    stroke={CHART_THEME.colors.green}
                    fill={CHART_THEME.colors.green}
                    fillOpacity={0.18}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </SectionCard>

      {/* Module 5: Camera-Informed Adaptive vs Simulation-Only Adaptive Benchmark */}
      <SectionCard
        title="Camera-Informed vs. Simulation-Only Adaptive Control Benchmark"
        subtitle="Identical seeded arrival schedule comparing simulation-only adaptive control against camera-informed predictive control"
        right={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningCvBench}
              onClick={() => void handleCameraControlBenchmark(false)}
              className={BUTTON_PRIMARY}
            >
              <FlaskConical className="w-3.5 h-3.5" />
              <span>{runningCvBench ? 'Running...' : 'Run Deterministic Scenario'}</span>
            </button>
            <button
              type="button"
              disabled={runningCvBench || recordedCvTrace.length === 0}
              onClick={() => void handleCameraControlBenchmark(true)}
              className={BUTTON_SECONDARY}
            >
              <Video className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
              <span>Replay Recorded CV ({recordedCvTrace.length})</span>
            </button>
          </div>
        }
      >
        {cvBenchError && (
          <NoticeBanner tone="error">{cvBenchError}</NoticeBanner>
        )}

        <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px]">
            <span className="text-[var(--uf-accent-bright)]">
              Live CV Intersections: {snapshot?.predictiveControl?.activeCameraIntersections.length ?? 0}
            </span>
            <span className="text-[var(--uf-warning-fg)]">
              Fallback Intersections: {snapshot?.predictiveControl?.fallbackIntersections.length ?? 0}
            </span>
            <span className="text-[var(--uf-text-secondary)]">
              Rejected Telemetry: {snapshot?.predictiveControl?.totalRejectedPackets ?? 0}
            </span>
          </div>
          <span className="text-[11px] text-[var(--uf-text-muted)]">
            Camera-derived metrics tracked separately from simulated baselines
          </span>
        </div>

        {!cvBenchmark ? (
          <EmptyState
            title="No Camera-Informed Adaptive benchmark executed yet"
            description="Run a deterministic scenario or record video telemetry in Camera Intelligence and replay it here."
          />
        ) : (
          <div className="space-y-4">
            <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-accent-bright)]/30 px-3.5 py-2.5 text-xs text-[var(--uf-text-primary)] leading-relaxed">
              <span className="font-semibold text-[var(--uf-accent-bright)]">Measured Outcome: </span>
              {cvBenchmark.honestAssessment}
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 text-xs font-mono tabular-nums">
              <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                <div className="font-sans text-[var(--uf-text-secondary)]">Avg Wait (Sim / CV)</div>
                <div className="mt-1 text-base font-semibold text-[var(--uf-text-primary)]">
                  {cvBenchmark.simulationOnlyAdaptive.avgWaitSec}s /{' '}
                  <span className="text-[var(--uf-accent-bright)]">{cvBenchmark.cameraInformedAdaptive.avgWaitSec}s</span>
                </div>
                <div className="text-[11px] text-[var(--uf-text-muted)]">Delta: {cvBenchmark.waitDeltaPct}%</div>
              </div>

              <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                <div className="font-sans text-[var(--uf-text-secondary)]">Travel Time (Sim / CV)</div>
                <div className="mt-1 text-base font-semibold text-[var(--uf-text-primary)]">
                  {cvBenchmark.simulationOnlyAdaptive.avgTravelTimeSec}s /{' '}
                  <span className="text-[var(--uf-accent-bright)]">{cvBenchmark.cameraInformedAdaptive.avgTravelTimeSec}s</span>
                </div>
                <div className="text-[11px] text-[var(--uf-text-muted)]">Delta: {cvBenchmark.travelTimeDeltaPct}%</div>
              </div>

              <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                <div className="font-sans text-[var(--uf-text-secondary)]">Throughput (Sim / CV)</div>
                <div className="mt-1 text-base font-semibold text-[var(--uf-text-primary)]">
                  {cvBenchmark.simulationOnlyAdaptive.completedTrips} /{' '}
                  <span className="text-[var(--uf-good-fg)]">{cvBenchmark.cameraInformedAdaptive.completedTrips}</span>
                </div>
                <div className="text-[11px] text-[var(--uf-text-muted)]">Delta: {cvBenchmark.throughputDeltaPct}%</div>
              </div>

              <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                <div className="font-sans text-[var(--uf-text-secondary)]">Max Queue (Sim / CV)</div>
                <div className="mt-1 text-base font-semibold text-[var(--uf-text-primary)]">
                  {cvBenchmark.simulationOnlyAdaptive.maxQueue} /{' '}
                  {cvBenchmark.cameraInformedAdaptive.maxQueue}
                </div>
                <div className="text-[11px] text-[var(--uf-text-muted)]">
                  Delta: {cvBenchmark.queueDelta >= 0 ? `+${cvBenchmark.queueDelta}` : cvBenchmark.queueDelta}
                </div>
              </div>

              <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                <div className="font-sans text-[var(--uf-text-secondary)]">Spillback Events</div>
                <div className="mt-1 text-base font-semibold text-[var(--uf-text-primary)]">
                  {cvBenchmark.simulationOnlyAdaptive.spillbackEvents} /{' '}
                  {cvBenchmark.cameraInformedAdaptive.spillbackEvents}
                </div>
                <div className="text-[11px] text-[var(--uf-text-muted)]">
                  Events: {cvBenchmark.telemetryEventsReplayed}
                </div>
              </div>
            </div>

            <div className="h-60 min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={cvBenchmark.timeSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                  <XAxis dataKey="step" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                  <YAxis stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                  <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Area
                    type="monotone"
                    dataKey="simAdaptiveWait"
                    name="Simulation-Only Adaptive Wait (s)"
                    stroke={CHART_THEME.colors.blue}
                    fill={CHART_THEME.colors.blue}
                    fillOpacity={0.14}
                  />
                  <Area
                    type="monotone"
                    dataKey="cvAdaptiveWait"
                    name="Camera-Informed Adaptive Wait (s)"
                    stroke={CHART_THEME.colors.cyan}
                    fill={CHART_THEME.colors.cyan}
                    fillOpacity={0.18}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </SectionCard>

      {/* Module 6: Traffic Prediction Accuracy Engine */}
      <SectionCard
        title={
          <span className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-[var(--uf-accent-bright)]" />
            <span>Traffic Prediction Accuracy Engine (Observed vs. Predicted)</span>
          </span>
        }
        subtitle={`Strict timestamp & horizon matching (${horizonFilter}s selected) · Zero-actual values excluded from MAPE`}
        right={
          (() => {
            const selectedEntry = accuracyReport?.byHorizon.find(
              (h) => h.horizonSec === horizonFilter,
            );
            const hasSelectedSamples = Boolean(
              selectedEntry && selectedEntry.metrics.matchedSamples > 0,
            );
            if (user && accuracyReport && hasSelectedSamples) {
              return (
                <button
                  type="button"
                  disabled={savingEval}
                  onClick={handleSavePredictionEvaluation}
                  className={BUTTON_PRIMARY}
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingEval ? 'Saving...' : `Save ${horizonFilter}s Eval to Cloud SQL`}</span>
                </button>
              );
            }
            return (
              <span className="text-xs text-[var(--uf-text-muted)]">
                {user
                  ? `Waiting for matched ${horizonFilter}s predictions...`
                  : 'Sign in to archive accuracy evaluations'}
              </span>
            );
          })()
        }
      >
        {evalFeedback && (
          <NoticeBanner tone={evalFeedback.type}>{evalFeedback.text}</NoticeBanner>
        )}

        {!accuracyReport || accuracyReport.overall.matchedSamples === 0 ? (
          <EmptyState
            title="No matched prediction-to-observation pairs available yet"
            description={`Pending predictions: ${accuracyReport?.overall.pendingPredictions ?? 0}. Accuracy is computed strictly once target horizons (15s / 30s / 60s) are observed.`}
          />
        ) : (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 font-mono tabular-nums">
              <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                <div className="font-sans text-[var(--uf-text-secondary)]">Matched Pairs</div>
                <div className="mt-1 text-base font-semibold text-[var(--uf-text-primary)]">
                  {accuracyReport.overall.matchedSamples}
                </div>
                <div className="text-[11px] text-[var(--uf-text-muted)]">
                  Pending: {accuracyReport.overall.pendingPredictions}
                </div>
              </div>
              <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                <div className="font-sans text-[var(--uf-text-secondary)]">Overall MAE</div>
                <div className="mt-1 text-base font-semibold text-[var(--uf-accent-bright)]">
                  {accuracyReport.overall.mae !== null ? `${accuracyReport.overall.mae} veh` : 'N/A'}
                </div>
              </div>
              <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                <div className="font-sans text-[var(--uf-text-secondary)]">Overall RMSE</div>
                <div className="mt-1 text-base font-semibold text-[var(--uf-info-fg)]">
                  {accuracyReport.overall.rmse !== null ? `${accuracyReport.overall.rmse} veh` : 'N/A'}
                </div>
              </div>
              <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                <div className="font-sans text-[var(--uf-text-secondary)]">Zero-Safe MAPE</div>
                <div className="mt-1 text-base font-semibold text-[var(--uf-warning-fg)]">
                  {accuracyReport.overall.mapePct !== null
                    ? `${accuracyReport.overall.mapePct}%`
                    : 'N/A'}
                </div>
                <div className="text-[10px] text-[var(--uf-text-muted)]">
                  Excl. {accuracyReport.overall.excludedZeroActuals} zero actuals
                </div>
              </div>
              <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                <div className="font-sans text-[var(--uf-text-secondary)]">Prediction Bias</div>
                <div className="mt-1 text-base font-semibold text-[var(--uf-text-primary)]">
                  {accuracyReport.overall.bias !== null
                    ? `${accuracyReport.overall.bias >= 0 ? '+' : ''}${accuracyReport.overall.bias}`
                    : 'N/A'}
                </div>
                <div className="text-[10px] text-[var(--uf-text-muted)] capitalize">
                  {accuracyReport.overall.biasDirection.replace('_', ' ')}
                </div>
              </div>
            </div>

            <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] px-3.5 py-2.5 text-[var(--uf-text-secondary)] space-y-1">
              <div>{accuracyReport.comparisonSummary}</div>
              <div className="font-mono text-[11px] text-[var(--uf-text-muted)]">
                Evaluation window:{' '}
                {accuracyReport.evaluationWindow?.fromIso && accuracyReport.evaluationWindow?.toIso
                  ? `${new Date(accuracyReport.evaluationWindow.fromIso).toLocaleTimeString('en-IN', { hour12: false })} → ${new Date(accuracyReport.evaluationWindow.toIso).toLocaleTimeString('en-IN', { hour12: false })}`
                  : new Date(accuracyReport.evaluatedAtIso).toLocaleTimeString('en-IN', { hour12: false })}
                {' · '}Sample size: {accuracyReport.overall.matchedSamples} matched ·{' '}
                {accuracyReport.overall.unmatchedExpired} expired
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3.5 space-y-2.5">
                <div className="font-semibold text-[var(--uf-text-primary)]">Accuracy by Forecast Horizon</div>
                <DataTableContainer>
                  <table className="w-full text-left border-collapse text-[11px] font-mono">
                    <thead className={TABLE_HEAD_CLS}>
                      <tr>
                        <th className={TABLE_TH_CLS}>Horizon</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Pairs</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>MAE</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>RMSE</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Bias</th>
                      </tr>
                    </thead>
                    <tbody>
                      {accuracyReport.byHorizon.map((h) => (
                        <tr
                          key={h.horizonSec}
                          className={`${TABLE_TR_CLS} ${h.horizonSec === horizonFilter ? 'bg-[var(--uf-raised)]/70' : ''}`}
                        >
                          <td className={`${TABLE_TD_CLS} tabular-nums`}>{h.horizonSec}s</td>
                          <td className={`${TABLE_TD_CLS} text-right tabular-nums text-[var(--uf-text-secondary)]`}>
                            {h.metrics.matchedSamples}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right tabular-nums text-[var(--uf-accent)]`}>
                            {h.metrics.mae !== null ? h.metrics.mae : 'N/A'}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right tabular-nums text-[var(--uf-info-fg)]`}>
                            {h.metrics.rmse !== null ? h.metrics.rmse : 'N/A'}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right tabular-nums text-[var(--uf-text-secondary)]`}>
                            {h.metrics.bias !== null ? h.metrics.bias : 'N/A'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableContainer>
              </div>

              <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3.5 space-y-2.5">
                <div className="font-semibold text-[var(--uf-text-primary)]">
                  Camera-Informed vs. Simulation-Only Accuracy
                </div>
                <DataTableContainer>
                  <table className="w-full text-left border-collapse text-[11px] font-mono">
                    <thead className={TABLE_HEAD_CLS}>
                      <tr>
                        <th className={TABLE_TH_CLS}>Source</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Pairs</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>MAE</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>RMSE</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>MAPE</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className={TABLE_TR_CLS}>
                        <td className={`${TABLE_TD_CLS} font-sans text-[var(--uf-accent)]`}>Camera-Informed (CV)</td>
                        <td className={`${TABLE_TD_CLS} text-right tabular-nums text-[var(--uf-text-secondary)]`}>
                          {accuracyReport.cameraInformed.matchedSamples}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right tabular-nums`}>
                          {accuracyReport.cameraInformed.mae ?? 'N/A'}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right tabular-nums`}>
                          {accuracyReport.cameraInformed.rmse ?? 'N/A'}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right tabular-nums text-[var(--uf-text-secondary)]`}>
                          {accuracyReport.cameraInformed.mapePct !== null
                            ? `${accuracyReport.cameraInformed.mapePct}%`
                            : 'N/A'}
                        </td>
                      </tr>
                      <tr className={TABLE_TR_CLS}>
                        <td className={`${TABLE_TD_CLS} font-sans text-[var(--uf-warning-fg)]`}>Simulation-Only</td>
                        <td className={`${TABLE_TD_CLS} text-right tabular-nums text-[var(--uf-text-secondary)]`}>
                          {accuracyReport.simulationOnly.matchedSamples}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right tabular-nums`}>
                          {accuracyReport.simulationOnly.mae ?? 'N/A'}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right tabular-nums`}>
                          {accuracyReport.simulationOnly.rmse ?? 'N/A'}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right tabular-nums text-[var(--uf-text-secondary)]`}>
                          {accuracyReport.simulationOnly.mapePct !== null
                            ? `${accuracyReport.simulationOnly.mapePct}%`
                            : 'N/A'}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </DataTableContainer>
              </div>
            </div>

            {savedEvaluations.length > 0 && (
              <div className="text-[11px] font-mono text-[var(--uf-text-secondary)]">
                Persisted evaluations in Cloud SQL: {savedEvaluations.length} (latest MAE:{' '}
                {savedEvaluations[0].mae ?? 'N/A'}, matched pairs: {savedEvaluations[0].matchedSamples}).
              </div>
            )}
          </div>
        )}
      </SectionCard>

      {/* Module 6: Advanced 4-Way Benchmark Comparison */}
      <SectionCard
        title={
          <span className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[var(--uf-good-fg)]" />
            <span>4-Way Controller Benchmark (Fixed vs. Sim-Adaptive vs. Camera-Adaptive vs. Optimized)</span>
          </span>
        }
        subtitle="Identical Bhopal seed, arrival schedule, emergency dispatch & 0-violation safety audit"
        right={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningFourWay}
              onClick={() => handleRunFourWayBenchmark(false)}
              className={BUTTON_PRIMARY}
            >
              <FlaskConical className="w-3.5 h-3.5" />
              <span>{runningFourWay ? 'Running 4-Way...' : 'Run 4-Way Benchmark'}</span>
            </button>
            <button
              type="button"
              disabled={runningFourWay || recordedCvTrace.length === 0}
              onClick={() => handleRunFourWayBenchmark(true)}
              className={BUTTON_SECONDARY}
            >
              <Video className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
              <span>4-Way Replay ({recordedCvTrace.length} CV)</span>
            </button>
          </div>
        }
      >
        {fourWayError && <NoticeBanner tone="error">{fourWayError}</NoticeBanner>}

        {!fourWayResult ? (
          <EmptyState
            title="4-way benchmark not yet executed"
            description={`Compare Fixed-Time, Sim-Adaptive, Camera-Adaptive (v0), and Optimized Camera-Informed (${snapshot?.explainableAi?.activeConfigVersion ?? 'v0-baseline'}).`}
          />
        ) : (
          <div className="space-y-4 text-xs">
            <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 space-y-1">
              <div className="text-[var(--uf-text-primary)] leading-relaxed">{fourWayResult.tradeoffAssessment}</div>
              <div className="text-[11px] text-[var(--uf-text-muted)]">{fourWayResult.nonRealWorldDisclaimer}</div>
            </div>

            <DataTableContainer>
              <table className="w-full text-left border-collapse text-xs">
                <thead className={TABLE_HEAD_CLS}>
                  <tr>
                    <th className={TABLE_TH_CLS}>Controller</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Avg Wait</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Avg Travel</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Throughput</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Spillback</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Mean/Max Q</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Pred MAE</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Safety Viol.</th>
                  </tr>
                </thead>
                <tbody className="font-mono tabular-nums">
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
                      <tr key={key} className={TABLE_TR_CLS}>
                        <td className={`${TABLE_TD_CLS} font-sans`}>
                          <div className="font-medium text-[var(--uf-text-primary)]">{m.label}</div>
                          <div className="text-[10px] font-mono text-[var(--uf-text-muted)]">
                            {m.configVersion} · {m.completedTrips} trips
                          </div>
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right`}>
                          <div>{m.avgWaitSec}s</div>
                          {key !== 'fixed' && cmp && (
                            <div className="text-[10px] text-[var(--uf-text-secondary)]">
                              {cmp.waitDeltaVsFixedPct >= 0 ? '+' : ''}
                              {cmp.waitDeltaVsFixedPct}%
                            </div>
                          )}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right`}>
                          <div>{m.avgTravelTimeSec}s</div>
                          {key !== 'fixed' && cmp && (
                            <div className="text-[10px] text-[var(--uf-text-secondary)]">
                              {cmp.travelTimeDeltaVsFixedPct >= 0 ? '+' : ''}
                              {cmp.travelTimeDeltaVsFixedPct}%
                            </div>
                          )}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-accent)]`}>
                          <div>{m.throughputVehPerHour} v/h</div>
                          {key !== 'fixed' && cmp && (
                            <div className="text-[10px] text-[var(--uf-text-secondary)]">
                              {cmp.throughputDeltaVsFixedPct >= 0 ? '+' : ''}
                              {cmp.throughputDeltaVsFixedPct}%
                            </div>
                          )}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-text-secondary)]`}>
                          {m.spillbackEvents}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-text-secondary)]`}>
                          {m.meanQueue} / {m.maxQueue}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-accent)]`}>
                          {m.predictionMae !== null ? m.predictionMae : 'N/A'}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right`}>
                          <StatusBadge tone={m.safetyAudit.totalViolations === 0 ? 'good' : 'critical'}>
                            {m.safetyAudit.totalViolations}
                          </StatusBadge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </DataTableContainer>

            <div className="h-64 min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={fourWayResult.timeSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                  <XAxis dataKey="step" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                  <YAxis stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                  <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Line type="monotone" dataKey="fixedWait" name="Fixed Wait (s)" stroke={CHART_THEME.colors.amber} strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="simAdaptiveWait" name="Sim-Adaptive Wait (s)" stroke={CHART_THEME.colors.blue} strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="cameraAdaptiveWait" name="Camera-Adaptive v0 Wait (s)" stroke={CHART_THEME.colors.cyan} strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="optimizedCameraWait" name="Optimized Camera Wait (s)" stroke={CHART_THEME.colors.green} strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </SectionCard>

      {/* Module 7: Multi-Seed, Multi-Demand 4-Controller Network-Wide Benchmark */}
      <SectionCard
        title={
          <span className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[var(--uf-accent-bright)]" />
            <span>Multi-Seed Network-Wide Cooperative Benchmark</span>
          </span>
        }
        subtitle="3 seeds (202604–202606) × 2 demand levels reporting mean ± stdDev (never single-seed claims)"
        right={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningNetBench}
              onClick={() => void handleRunNetworkBenchmark()}
              className={BUTTON_PRIMARY}
            >
              <FlaskConical className="w-3.5 h-3.5" />
              <span>{runningNetBench ? 'Running 6 Scenarios × 4...' : 'Run Multi-Seed Benchmark'}</span>
            </button>
            {user && netBenchResult && (
              <button
                type="button"
                disabled={savingNetBench}
                onClick={() => void handleSaveNetworkBenchmark()}
                className={BUTTON_SECONDARY}
              >
                <Save className="w-3.5 h-3.5 text-[var(--uf-good-fg)]" />
                <span>{savingNetBench ? 'Saving...' : 'Save to Cloud SQL'}</span>
              </button>
            )}
          </div>
        }
      >
        {netBenchError && <NoticeBanner tone="error">{netBenchError}</NoticeBanner>}
        {netBenchNotice && <NoticeBanner tone="success">{netBenchNotice}</NoticeBanner>}

        {!netBenchResult ? (
          <EmptyState
            title="No multi-seed network-wide benchmark executed yet"
            description={`Runs 24 deterministic simulations (3 seeds × 2 demands × 4 controllers) with full FSM & starvation verification. Archived in Cloud SQL: ${savedNetworkExperiments.length}.`}
          />
        ) : (
          <div className="space-y-4 text-xs">
            <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 space-y-1">
              <div className="text-[var(--uf-text-primary)] leading-relaxed">
                {netBenchResult.multiMetricAssessment}
              </div>
              <div className="text-[11px] text-[var(--uf-text-muted)]">
                {netBenchResult.nonRealWorldDisclaimer}
              </div>
            </div>

            <DataTableContainer>
              <table className="w-full text-left border-collapse text-xs">
                <thead className={TABLE_HEAD_CLS}>
                  <tr>
                    <th className={TABLE_TH_CLS}>Controller (n=6 runs)</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Wait (mean ± σ)</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Throughput (v/h)</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Corridor Travel</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Green Wave %</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Spillback</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Safety / Starv</th>
                  </tr>
                </thead>
                <tbody className="font-mono tabular-nums">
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
                      const clean = agg.totalSafetyViolations === 0 && agg.totalStarvationViolations === 0;
                      return (
                        <tr key={key} className={TABLE_TR_CLS}>
                          <td className={`${TABLE_TD_CLS} font-sans font-medium`}>
                            {agg.label}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right`}>
                            {agg.avgWaitSec.mean}s ± {agg.avgWaitSec.stdDev}s
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-accent)]`}>
                            {agg.throughputVehPerHour.mean} ± {agg.throughputVehPerHour.stdDev}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right`}>
                            {agg.corridorTravelTimeSec.mean}s ± {agg.corridorTravelTimeSec.stdDev}s
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-good-fg)]`}>
                            {agg.greenWaveProgressionPct.mean}%
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-text-secondary)]`}>
                            {agg.spillbackEvents.mean}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right`}>
                            <StatusBadge tone={clean ? 'good' : 'critical'}>
                              {agg.totalSafetyViolations} / {agg.totalStarvationViolations}
                            </StatusBadge>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </DataTableContainer>

            <div className="h-56 min-w-0">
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
                  <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                  <XAxis dataKey="name" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                  <YAxis stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                  <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar dataKey="meanWait" name="Mean Wait (s)" fill={CHART_THEME.colors.amber} radius={[4, 4, 0, 0]} />
                  <Bar
                    dataKey="greenWavePct"
                    name="Green-Wave Progression (%)"
                    fill={CHART_THEME.colors.green}
                    radius={[4, 4, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </SectionCard>
        </>
      )}
    </div>
  );
}
