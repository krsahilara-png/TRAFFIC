import { useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, AlertTriangle, CheckCircle2, Cpu, Save } from 'lucide-react';
import {
  BUTTON_PRIMARY,
  CHART_THEME,
  DataTableContainer,
  EmptyState,
  KpiCard,
  PageHeader,
  SectionCard,
  SegmentedTabs,
  TABLE_HEAD_CLS,
  TABLE_TD_CLS,
  TABLE_TH_CLS,
  TABLE_TR_CLS,
} from '../components/ui/ControlRoomPrimitives.tsx';
import { useToast } from '../components/ui/ToastProvider.tsx';
import { persistPredictionEvaluation } from '../services/api.ts';
import { CongestionForecastPanel } from '../components/intelligence/CongestionForecastPanel.tsx';
import type { HistorySample } from '../intelligence/congestionForecast.ts';
import type { PredictionEvaluationRecord, PredictionHorizonSec } from '../explainability/types.ts';
import type { BhopalNetworkGraph, SimulationSnapshot } from '../types/traffic.ts';

interface NetworkIntelligencePageProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  historySeries?: HistorySample[];
  user: User | null;
  savedEvaluations?: PredictionEvaluationRecord[];
  onRefreshDb?: () => Promise<void>;
}

const HORIZONS: PredictionHorizonSec[] = [15, 30, 60];

export function NetworkIntelligencePage({
  network,
  snapshot,
  historySeries = [],
  user,
  savedEvaluations = [],
  onRefreshDb,
}: NetworkIntelligencePageProps) {
  const { pushToast } = useToast();
  const [viewMode, setViewMode] = useState<'forecast' | 'accuracy'>('forecast');
  const [selectedHorizon, setSelectedHorizon] = useState<PredictionHorizonSec>(30);
  const [savingEval, setSavingEval] = useState(false);

  const accuracyReport = snapshot?.explainableAi?.predictionAccuracy;
  const predictive = snapshot?.predictiveControl;
  const rootCauses = snapshot?.explainableAi?.topCongestedRootCauses ?? [];

  const horizonMetric = useMemo(() => {
    if (!accuracyReport) return null;
    return (
      accuracyReport.byHorizon.find((h) => h.horizonSec === selectedHorizon)?.metrics ??
      accuracyReport.overall
    );
  }, [accuracyReport, selectedHorizon]);

  const horizonChartData = useMemo(() => {
    if (!accuracyReport) return [];
    return accuracyReport.byHorizon.map((h) => ({
      horizon: `${h.horizonSec}s`,
      mae: h.metrics.mae ?? 0,
      rmse: h.metrics.rmse ?? 0,
      samples: h.metrics.matchedSamples,
    }));
  }, [accuracyReport]);

  const handleSavePredictionEvaluation = async () => {
    if (!accuracyReport || !user) return;
    setSavingEval(true);
    try {
      await persistPredictionEvaluation({
        intersectionId: 'ALL',
        approach: 'ALL',
        horizonSec: selectedHorizon,
        dataSource:
          accuracyReport.cameraInformed.matchedSamples > 0
            ? 'CAMERA_AND_SIMULATION'
            : 'SIMULATION',
        matchedSamples: horizonMetric?.matchedSamples ?? accuracyReport.overall.matchedSamples,
        mae: horizonMetric?.mae ?? accuracyReport.overall.mae,
        rmse: horizonMetric?.rmse ?? accuracyReport.overall.rmse,
        mapePct: horizonMetric?.mapePct ?? accuracyReport.overall.mapePct,
        bias: horizonMetric?.bias ?? accuracyReport.overall.bias,
        excludedZeroActuals:
          horizonMetric?.excludedZeroActuals ?? accuracyReport.overall.excludedZeroActuals,
        evaluatedAtIso: accuracyReport.evaluatedAtIso,
      });
      if (onRefreshDb) await onRefreshDb();
      pushToast({
        tone: 'success',
        title: `Archived ${selectedHorizon}s prediction evaluation to Cloud SQL`,
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Failed to archive prediction evaluation',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingEval(false);
    }
  };

  const nameOf = (id: string) =>
    network.intersections.find((n) => n.id === id)?.name ?? id;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Network Intelligence & Forecast Horizons"
        description="Observed-vs-predicted arrival accuracy across 15s / 30s / 60s horizons, confidence bounds, stale-telemetry fallback monitoring, and non-causal bottleneck root-cause scoring."
        meta={
          <>
            <span className="font-mono text-[#FBBF24]">SIMULATED TRAFFIC</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-[#22D3EE]">
              CAMERA CV ({predictive?.activeCameraIntersections.length ?? 0} LIVE)
            </span>
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedTabs
              ariaLabel="Intelligence view"
              value={viewMode}
              onChange={setViewMode}
              items={[
                { id: 'forecast', label: '15/30/60m Forecast' },
                { id: 'accuracy', label: 'Forecast Accuracy Center' },
              ]}
            />

            {viewMode === 'accuracy' && (
              <SegmentedTabs
                ariaLabel="Prediction horizon"
                value={String(selectedHorizon) as '15' | '30' | '60'}
                onChange={(val) => setSelectedHorizon(Number(val) as PredictionHorizonSec)}
                items={HORIZONS.map((h) => ({
                  id: String(h) as '15' | '30' | '60',
                  label: `${h}s Horizon`,
                }))}
              />
            )}

            {viewMode === 'accuracy' &&
              user &&
              accuracyReport &&
              accuracyReport.overall.matchedSamples > 0 && (
                <button
                  type="button"
                  disabled={savingEval}
                  onClick={handleSavePredictionEvaluation}
                  className={BUTTON_PRIMARY}
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingEval ? 'Archiving...' : 'Archive Evaluation'}</span>
                </button>
              )}
          </div>
        }
      />

      {viewMode === 'forecast' ? (
        <CongestionForecastPanel
          network={network}
          snapshot={snapshot}
          historySeries={historySeries}
        />
      ) : (
        <>
      {/* Prediction KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <KpiCard
          label={`Matched Pairs (${selectedHorizon}s)`}
          value={horizonMetric?.matchedSamples ?? 0}
          subtext={`Pending: ${horizonMetric?.pendingPredictions ?? 0}`}
        />
        <KpiCard
          label="Horizon MAE"
          value={
            horizonMetric?.mae !== null && horizonMetric?.mae !== undefined
              ? `${horizonMetric.mae} veh`
              : 'Waiting'
          }
          subtext="Mean absolute error"
          tone="accent"
        />
        <KpiCard
          label="Horizon RMSE"
          value={
            horizonMetric?.rmse !== null && horizonMetric?.rmse !== undefined
              ? `${horizonMetric.rmse} veh`
              : 'Waiting'
          }
          subtext="Root mean squared"
          tone="info"
        />
        <KpiCard
          label="Zero-Safe MAPE"
          value={
            horizonMetric?.mapePct !== null && horizonMetric?.mapePct !== undefined
              ? `${horizonMetric.mapePct}%`
              : 'N/A'
          }
          subtext={`Excl. ${horizonMetric?.excludedZeroActuals ?? 0} zeros`}
          tone="warning"
        />
        <KpiCard
          label="Prediction Bias"
          value={
            horizonMetric?.bias !== null && horizonMetric?.bias !== undefined
              ? `${horizonMetric.bias >= 0 ? '+' : ''}${horizonMetric.bias}`
              : 'N/A'
          }
          subtext={(horizonMetric?.biasDirection ?? 'unavailable').replace(/_/g, ' ')}
        />
      </div>

      {/* Forecast Error Chart + Stale Telemetry Fallback Monitor */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <SectionCard
          className="xl:col-span-6"
          title="Traffic Forecast Accuracy Center (15s / 30s / 60s)"
          subtitle={accuracyReport?.comparisonSummary ?? 'Strict timestamp matching across horizons. No historical accuracy is fabricated.'}
          right={
            <span className="text-[10px] font-mono text-[#FBBF24]">
              {(accuracyReport?.cameraInformed.matchedSamples ?? 0) > 0
                ? 'CAMERA_AND_SIMULATION'
                : 'SIMULATED'}
            </span>
          }
        >
          {!accuracyReport || accuracyReport.overall.matchedSamples === 0 ? (
            <EmptyState
              title="Insufficient observations for accuracy score"
              description={`Pending predictions: ${accuracyReport?.overall.pendingPredictions ?? 0}. MAE/RMSE/Bias appear only after real 15s, 30s, or 60s horizons mature and match observed demand.`}
            />
          ) : (
            <div className="space-y-4">
              <div className="h-60 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={horizonChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                    <XAxis dataKey="horizon" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                    <YAxis stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                    <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                    <Legend wrapperStyle={{ fontSize: '11px', color: '#94A3B8' }} />
                    <Bar dataKey="mae" name="MAE (veh)" fill={CHART_THEME.colors.cyan} radius={[4, 4, 0, 0]} />
                    <Bar dataKey="rmse" name="RMSE (veh)" fill={CHART_THEME.colors.blue} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              {savedEvaluations.length > 0 && (
                <div className="text-[11px] font-mono text-[var(--uf-text-secondary)]">
                  Cloud SQL archived evaluations: {savedEvaluations.length} (latest MAE:{' '}
                  {savedEvaluations[0].mae ?? 'N/A'})
                </div>
              )}
            </div>
          )}
        </SectionCard>

        {/* Stale-Telemetry Fallback & Provenance Status */}
        <SectionCard
          className="xl:col-span-6"
          title={
            <span className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-[#22D3EE]" />
              <span>Telemetry Source &amp; Fallback Matrix (14 Junctions)</span>
            </span>
          }
          subtitle="Tracks active camera streams, uncertainty bounds, and automatic fallback to simulated control."
        >
          <DataTableContainer className="max-h-64 overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className={TABLE_HEAD_CLS}>
                  <th className={TABLE_TH_CLS}>Junction</th>
                  <th className={TABLE_TH_CLS}>Active Source</th>
                  <th className={`${TABLE_TH_CLS} text-right`}>Conf / Unc</th>
                  <th className={TABLE_TH_CLS}>Fallback State</th>
                </tr>
              </thead>
              <tbody>
                {network.intersections.map((node) => {
                  const est = predictive?.trafficStates[node.id];
                  return (
                    <tr key={node.id} className={TABLE_TR_CLS}>
                      <td className={`${TABLE_TD_CLS} font-medium whitespace-nowrap`}>
                        {node.name}
                      </td>
                      <td className={`${TABLE_TD_CLS} font-mono text-[11px]`}>
                        <span
                          className={
                            est?.activeControlSource === 'REAL_CV_INFERENCE'
                              ? 'text-[#22D3EE]'
                              : est?.activeControlSource === 'MANUAL'
                                ? 'text-[#60A5FA]'
                                : 'text-[#FBBF24]'
                          }
                        >
                          {est?.activeControlSource ?? 'SIMULATION'}
                        </span>
                      </td>
                      <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-text-secondary)]`}>
                        {est ? `${Math.round(est.confidence * 100)}% (±${est.uncertaintyPct}%)` : '—'}
                      </td>
                      <td className={`${TABLE_TD_CLS} text-[11px] text-[var(--uf-text-secondary)]`}>
                        {est?.fallbackActive ? (
                          <span className="text-[#FBBF24]">{est.fallbackReason ?? 'Fallback active'}</span>
                        ) : (
                          <span className="text-[#4ADE80] inline-flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" /> Nominal
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableContainer>
        </SectionCard>
      </div>

      {/* Downstream Arrival Forecasts & Root-Cause Attribution */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <SectionCard
          className="xl:col-span-7"
          title="Downstream Corridor Arrival Forecasts"
          subtitle="Propagated vehicle arrival rates, BPR vs. calibrated CV speeds, and ± travel-time uncertainty."
        >
          {(predictive?.downstreamForecasts.length ?? 0) === 0 ? (
            <EmptyState
              title="No downstream arrival forecasts available"
              description="Forecasts populate once the simulation generates inter-junction platoon flows."
            />
          ) : (
            <DataTableContainer>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className={TABLE_HEAD_CLS}>
                    <th className={TABLE_TH_CLS}>Link</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Next 30s</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Speed Used</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>ETA (±Unc)</th>
                    <th className={TABLE_TH_CLS}>Source</th>
                  </tr>
                </thead>
                <tbody className="font-mono tabular-nums">
                  {predictive?.downstreamForecasts.slice(0, 10).map((f) => (
                    <tr key={`${f.segmentId}-${f.toIntersectionId}`} className={TABLE_TR_CLS}>
                      <td className={`${TABLE_TD_CLS} font-sans whitespace-nowrap`}>
                        {nameOf(f.fromIntersectionId)} → {nameOf(f.toIntersectionId)}
                      </td>
                      <td className={`${TABLE_TD_CLS} text-right text-[#22D3EE]`}>
                        {f.expectedVehiclesNext30s} veh
                      </td>
                      <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-text-secondary)]`}>
                        {f.speedUsedKmh} km/h
                      </td>
                      <td className={`${TABLE_TD_CLS} text-right`}>
                        {f.estimatedTravelTimeSec}s (±{f.travelTimeUncertaintySec}s)
                      </td>
                      <td className={`${TABLE_TD_CLS} text-[11px]`}>
                        <span
                          className={
                            f.speedSourceUsed === 'CALIBRATED_CV'
                              ? 'text-[#22D3EE]'
                              : 'text-[#FBBF24]'
                          }
                        >
                          {f.speedSourceUsed === 'CALIBRATED_CV' ? 'CAMERA CV' : 'BPR FALLBACK'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableContainer>
          )}
        </SectionCard>

        <SectionCard
          className="xl:col-span-5"
          title={
            <span className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#F59E0B]" />
              <span>Top Congested Bottleneck Root Causes</span>
            </span>
          }
          subtitle="Ranked non-causal contributing factors derived from live queue growth and downstream capacity."
        >
          {rootCauses.length === 0 ? (
            <EmptyState
              title="No severe congestion bottlenecks"
              description="Root-cause factor breakdowns appear when junctions encounter elevated queue or spillback pressure."
            />
          ) : (
            <div className="space-y-3 text-xs">
              {rootCauses.slice(0, 4).map((rc) => (
                <div
                  key={rc.intersectionId}
                  className="rounded-lg bg-[#0B1220] border border-[#22304D] p-3 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#E6EDF7]">{rc.intersectionName}</span>
                    <span className="font-mono text-[11px] uppercase text-[#F59E0B]">
                      {rc.congestionSeverity} · {rc.observedOccupancyPct}% occ
                    </span>
                  </div>
                  <p className="text-[11px] text-[#94A3B8]">{rc.summary}</p>
                  {rc.factors[0] && (
                    <div className="text-[11px] text-[#E6EDF7] flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                      <span>
                        Primary factor: {rc.factors[0].label} (score{' '}
                        {rc.factors[0].contributionScore})
                      </span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      </div>

      {/* Corridor-Level Forecast Confidence Summary */}
      <SectionCard
        title="Corridor-Level Forecast Accuracy & Confidence"
        subtitle="Aggregated across Bhopal corridors from current telemetry uncertainty and source provenance. Real error rates remain blank until matched observations accumulate."
      >
        <DataTableContainer>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className={TABLE_HEAD_CLS}>
                <th className={TABLE_TH_CLS}>Corridor</th>
                <th className={`${TABLE_TH_CLS} text-right`}>Junctions</th>
                <th className={`${TABLE_TH_CLS} text-right`}>Avg Confidence</th>
                <th className={TABLE_TH_CLS}>Data Source</th>
                <th className={TABLE_TH_CLS}>Matched Accuracy Status</th>
              </tr>
            </thead>
            <tbody>
              {Array.from(new Set(network.intersections.map((n) => n.corridor))).map((corridorName) => {
                const nodes = network.intersections.filter((n) => n.corridor === corridorName);
                const ests = nodes
                  .map((n) => predictive?.trafficStates[n.id])
                  .filter((e): e is NonNullable<typeof e> => Boolean(e));
                const avgConf =
                  ests.length > 0
                    ? Math.round((ests.reduce((s, e) => s + e.confidence, 0) / ests.length) * 100)
                    : null;
                const hasCamera = ests.some((e) => e.activeControlSource === 'REAL_CV_INFERENCE');
                const matched = horizonMetric?.matchedSamples ?? 0;
                return (
                  <tr key={corridorName} className={TABLE_TR_CLS}>
                    <td className={`${TABLE_TD_CLS} font-medium`}>{corridorName}</td>
                    <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                      {nodes.length}
                    </td>
                    <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                      {avgConf !== null ? `${avgConf}%` : '—'}
                    </td>
                    <td className={`${TABLE_TD_CLS} font-mono text-[11px]`}>
                      <span className={hasCamera ? 'text-[#22D3EE]' : 'text-[#FBBF24]'}>
                        {hasCamera ? 'CAMERA_AND_SIMULATION' : 'SIMULATED'}
                      </span>
                    </td>
                    <td className={`${TABLE_TD_CLS} text-[11px] text-[var(--uf-text-secondary)]`}>
                      {matched > 0
                        ? `Network MAE ${horizonMetric?.mae ?? '—'} veh (${matched} pairs @ ${selectedHorizon}s)`
                        : 'Insufficient observations'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </DataTableContainer>
      </SectionCard>
        </>
      )}
    </div>
  );
}
