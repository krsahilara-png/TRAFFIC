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
  CollapsibleDetails,
  DataSourceBadge,
  DataTableContainer,
  EmptyState,
  KpiCard,
  OperatorSummaryBar,
  PageHeader,
  SectionCard,
  SegmentedTabs,
  StatusBadge,
  TABLE_HEAD_CLS,
  TABLE_TD_CLS,
  TABLE_TH_CLS,
  TABLE_TR_CLS,
} from '../components/ui/ControlRoomPrimitives.tsx';
import { useToast } from '../components/ui/ToastProvider.tsx';
import { persistPredictionEvaluation } from '../services/api.ts';
import { CongestionForecastPanel } from '../components/intelligence/CongestionForecastPanel.tsx';
import {
  CONGESTION_RULE_SUMMARY,
  buildStandardRoadMetrics,
  formatTravelTimeSec,
  statusLabelToTone,
} from '../intelligence/dataQuality.ts';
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

const STATUS_RANK = {
  Closed: 5,
  Severe: 4,
  Heavy: 3,
  Moderate: 2,
  Smooth: 1,
  Unavailable: 0,
} as const;

export function NetworkIntelligencePage({
  network,
  snapshot,
  historySeries = [],
  user,
  savedEvaluations = [],
  onRefreshDb,
}: NetworkIntelligencePageProps) {
  const { pushToast } = useToast();
  const [filterMode, setFilterMode] = useState<'all' | 'attention'>('all');
  const [selectedHorizon, setSelectedHorizon] = useState<PredictionHorizonSec>(30);
  const [savingEval, setSavingEval] = useState(false);

  const accuracyReport = snapshot?.explainableAi?.predictionAccuracy;
  const predictive = snapshot?.predictiveControl;
  const rootCauses = snapshot?.explainableAi?.topCongestedRootCauses ?? [];

  const updatedTimeLabel = snapshot?.timestampIso
    ? new Date(snapshot.timestampIso).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : 'Waiting';

  const roadRows = useMemo(() => {
    const standard = buildStandardRoadMetrics(network, snapshot);
    return standard
      .map((row) => ({
        ...row,
        id: row.segmentId,
        location: `${row.fromName} ↔ ${row.toName}`,
        rank: STATUS_RANK[row.status],
        tone: statusLabelToTone(row.status),
      }))
      .sort((a, b) => b.rank - a.rank || (b.occupancyPct ?? -1) - (a.occupancyPct ?? -1));
  }, [network, snapshot]);

  const attentionRoads = roadRows.filter((r) => r.rank >= 3);
  const visibleRoads = filterMode === 'attention' ? attentionRoads : roadRows;

  const roadComparisonChartData = useMemo(() => {
    return roadRows
      .filter((r) => !r.closed && r.avgSpeedKmh !== null)
      .slice(0, 10)
      .map((r) => ({
        road: r.name.length > 18 ? `${r.name.slice(0, 17)}…` : r.name,
        fullName: r.name,
        avgSpeedKmh: r.avgSpeedKmh,
        flowVehPerHour: r.flowVehPerHour,
        occupancyPct: r.occupancyPct,
      }));
  }, [roadRows]);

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
      horizon: `${h.horizonSec}s (n=${h.metrics.matchedSamples})`,
      mae: h.metrics.matchedSamples > 0 ? h.metrics.mae : null,
      rmse: h.metrics.matchedSamples > 0 ? h.metrics.rmse : null,
      samples: h.metrics.matchedSamples,
    }));
  }, [accuracyReport]);

  const selectedHorizonEntry = useMemo(
    () => accuracyReport?.byHorizon.find((h) => h.horizonSec === selectedHorizon) ?? null,
    [accuracyReport, selectedHorizon],
  );
  const canArchiveSelectedHorizon = Boolean(
    user &&
      accuracyReport &&
      selectedHorizonEntry &&
      selectedHorizonEntry.metrics.matchedSamples > 0,
  );

  const handleSavePredictionEvaluation = async () => {
    if (
      !accuracyReport ||
      !user ||
      !selectedHorizonEntry ||
      selectedHorizonEntry.metrics.matchedSamples === 0
    ) {
      return;
    }
    const m = selectedHorizonEntry.metrics;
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
        matchedSamples: m.matchedSamples,
        mae: m.mae,
        rmse: m.rmse,
        mapePct: m.mapePct,
        bias: m.bias,
        excludedZeroActuals: m.excludedZeroActuals,
        evaluatedAtIso: accuracyReport.evaluatedAtIso,
      });
      if (onRefreshDb) await onRefreshDb();
      pushToast({
        tone: 'success',
        title: `Saved ${selectedHorizon}s forecast reliability record`,
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Could not save forecast record',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingEval(false);
    }
  };

  const nameOf = (id: string) =>
    network.intersections.find((n) => n.id === id)?.name ?? id;

  const topProblemRoad = attentionRoads[0] ?? roadRows[0];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Road Traffic Status"
        description="Simple overview of current traffic level on every monitored Bhopal road, with roads needing attention highlighted first."
        meta={
          <>
            <DataSourceBadge source="simulation" labelOverride="Simulated traffic" />
            <span aria-hidden="true">·</span>
            <DataSourceBadge
              source={(predictive?.activeCameraIntersections.length ?? 0) > 0 ? 'verified_real' : 'unavailable'}
              labelOverride={
                (predictive?.activeCameraIntersections.length ?? 0) > 0
                  ? `${predictive?.activeCameraIntersections.length} local camera active`
                  : 'City CCTV not connected'
              }
            />
          </>
        }
        actions={
          <SegmentedTabs
            ariaLabel="Filter road status list"
            value={filterMode}
            onChange={setFilterMode}
            items={[
              { id: 'all', label: `All Roads (${roadRows.length})` },
              { id: 'attention', label: `Needs Attention (${attentionRoads.length})` },
            ]}
          />
        }
      />

      <OperatorSummaryBar
        tone={attentionRoads.length > 0 ? 'warning' : 'good'}
        happening={
          attentionRoads.length > 0
            ? `${attentionRoads.length} of ${roadRows.length} roads have heavy traffic, severe traffic, or closures.`
            : `All ${roadRows.length} monitored roads are moving smoothly or moderately.`
        }
        where={
          topProblemRoad ? (
            <>
              <strong>{topProblemRoad.name}</strong> ({topProblemRoad.status}
              {topProblemRoad.occupancyPct !== null ? ` · ${topProblemRoad.occupancyPct}% occ` : ''}
              {topProblemRoad.avgSpeedKmh !== null && !topProblemRoad.closed
                ? ` · ${topProblemRoad.avgSpeedKmh} km/h`
                : ''}
              )
            </>
          ) : (
            'Waiting for traffic update'
          )
        }
        nextStep={
          attentionRoads.length > 0
            ? 'Check the highlighted roads below. Open Signal Control or Route & Diversions if needed.'
            : 'No road action needed right now. Continue routine monitoring.'
        }
      />

      {/* Prioritized Simple Road Traffic Status List */}
      <SectionCard
        title="Roads Ranked by Traffic Level"
        subtitle={`Last updated: ${updatedTimeLabel} · Snapshot tick ${snapshot?.tick ?? '—'} · Sorted with closed and busy roads at the top`}
      >
        <p className="text-[11px] text-[var(--uf-text-muted)] mb-3">
          <strong>Classification rules (matching Map &amp; Engine):</strong> {CONGESTION_RULE_SUMMARY}
        </p>
        {visibleRoads.length === 0 ? (
          <EmptyState
            title="No roads currently need urgent attention"
            description="Switch to All Roads to view every monitored Bhopal road."
          />
        ) : (
          <DataTableContainer>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className={TABLE_HEAD_CLS}>
                  <th className={TABLE_TH_CLS}>Road Name</th>
                  <th className={TABLE_TH_CLS}>Location</th>
                  <th className={TABLE_TH_CLS}>Status</th>
                  <th className={`${TABLE_TH_CLS} text-right`}>Avg Speed</th>
                  <th className={`${TABLE_TH_CLS} text-right`}>Volume</th>
                  <th className={`${TABLE_TH_CLS} text-right`}>Occupancy</th>
                  <th className={`${TABLE_TH_CLS} text-right`}>Est. Travel</th>
                  <th className={TABLE_TH_CLS}>Freshness</th>
                  <th className={TABLE_TH_CLS}>Source</th>
                </tr>
              </thead>
              <tbody>
                {visibleRoads.map((road) => (
                  <tr
                    key={road.id}
                    className={`${TABLE_TR_CLS} ${
                      road.rank >= 3 ? 'bg-[var(--uf-warning-bg)]/35' : ''
                    }`}
                  >
                    <td className={`${TABLE_TD_CLS} font-semibold`}>{road.name}</td>
                    <td className={`${TABLE_TD_CLS} text-[var(--uf-text-secondary)]`}>
                      {road.location}
                    </td>
                    <td className={TABLE_TD_CLS}>
                      <StatusBadge tone={road.tone}>{road.status}</StatusBadge>
                    </td>
                    <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                      {road.closed
                        ? '0 km/h'
                        : road.avgSpeedKmh !== null
                          ? `${road.avgSpeedKmh} km/h`
                          : 'Unavailable'}
                    </td>
                    <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                      {road.flowVehPerHour !== null ? `${road.flowVehPerHour} veh/hr` : 'Unavailable'}
                    </td>
                    <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                      {road.closed
                        ? '—'
                        : road.occupancyPct !== null
                          ? `${road.occupancyPct}%`
                          : 'Unavailable'}
                    </td>
                    <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                      {road.closed ? 'Closed' : formatTravelTimeSec(road.estimatedTravelTimeSec)}
                    </td>
                    <td className={`${TABLE_TD_CLS} tabular-nums whitespace-nowrap`}>
                      <span
                        className={
                          road.isStale
                            ? 'text-[var(--uf-warning-fg)]'
                            : 'text-[var(--uf-good-fg)]'
                        }
                      >
                        {!snapshot ? 'Unavailable' : road.isStale ? 'Stale' : 'Fresh'}
                      </span>
                    </td>
                    <td className={`${TABLE_TD_CLS} text-[var(--uf-text-secondary)] whitespace-nowrap`}>
                      {road.provenance}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableContainer>
        )}
      </SectionCard>

      {/* Road Speed & Volume Comparison */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <SectionCard
          title="Average Road Speed Comparison (Top 10 Priority Open Roads)"
          subtitle="Unit: km/h · Window: current snapshot tick · Source: Simulated Traffic (Real OSM Geometry)"
        >
          {roadComparisonChartData.length === 0 ? (
            <EmptyState
              title="No open road speed data available"
              description="Speed bars populate once valid segment speed measurements arrive."
            />
          ) : (
            <div className="h-64 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={roadComparisonChartData} margin={{ top: 8, right: 12, left: 0, bottom: 28 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                  <XAxis
                    dataKey="road"
                    stroke={CHART_THEME.axisStroke}
                    tick={{ ...CHART_THEME.axisTick, fontSize: 10 }}
                    angle={-25}
                    textAnchor="end"
                    height={52}
                  />
                  <YAxis
                    stroke={CHART_THEME.axisStroke}
                    tick={CHART_THEME.axisTick}
                    width={42}
                    label={{ value: 'km/h', angle: -90, position: 'insideLeft', fontSize: 11, fill: 'var(--uf-chart-tick)' }}
                  />
                  <Tooltip
                    contentStyle={CHART_THEME.tooltipStyle}
                    labelFormatter={(_, payload) =>
                      String(payload?.[0]?.payload?.fullName ?? '')
                    }
                    formatter={(val: unknown) => [`${String(val)} km/h`, 'Avg Speed']}
                  />
                  <Bar dataKey="avgSpeedKmh" name="Avg Speed (km/h)" fill={CHART_THEME.colors.cyan} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </SectionCard>

        <SectionCard
          title="Road Traffic Volume Comparison (Top 10 Priority Open Roads)"
          subtitle="Unit: veh/hr (density × speed) · Window: current snapshot tick · Source: Simulated Traffic"
        >
          {roadComparisonChartData.length === 0 ? (
            <EmptyState
              title="No road volume data available"
              description="Volume bars populate once valid segment flow readings arrive."
            />
          ) : (
            <div className="h-64 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={roadComparisonChartData} margin={{ top: 8, right: 12, left: 0, bottom: 28 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                  <XAxis
                    dataKey="road"
                    stroke={CHART_THEME.axisStroke}
                    tick={{ ...CHART_THEME.axisTick, fontSize: 10 }}
                    angle={-25}
                    textAnchor="end"
                    height={52}
                  />
                  <YAxis
                    stroke={CHART_THEME.axisStroke}
                    tick={CHART_THEME.axisTick}
                    width={48}
                    label={{ value: 'veh/hr', angle: -90, position: 'insideLeft', fontSize: 11, fill: 'var(--uf-chart-tick)' }}
                  />
                  <Tooltip
                    contentStyle={CHART_THEME.tooltipStyle}
                    labelFormatter={(_, payload) =>
                      String(payload?.[0]?.payload?.fullName ?? '')
                    }
                    formatter={(val: unknown) => [`${String(val)} veh/hr`, 'Est. Flow Volume']}
                  />
                  <Bar dataKey="flowVehPerHour" name="Volume (veh/hr)" fill={CHART_THEME.colors.amber} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </SectionCard>
      </div>

      {/* Short-Term Outlook (Next 15–60 min) */}
      <CongestionForecastPanel
        network={network}
        snapshot={snapshot}
        historySeries={historySeries}
      />

      {/* All technical forecast accuracy, MAE/RMSE, confidence & fallback details tucked cleanly away */}
      <CollapsibleDetails
        title="Advanced Forecast Details"
        subtitle="Technical forecast reliability (MAE, RMSE, error checks), data source fallback status, and bottleneck factors"
        defaultOpen={false}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedTabs
            ariaLabel="Prediction horizon"
            value={String(selectedHorizon) as '15' | '30' | '60'}
            onChange={(val) => setSelectedHorizon(Number(val) as PredictionHorizonSec)}
            items={HORIZONS.map((h) => ({
              id: String(h) as '15' | '30' | '60',
              label: `${h}s Window`,
            }))}
          />
          {canArchiveSelectedHorizon && (
            <button
              type="button"
              disabled={savingEval}
              onClick={handleSavePredictionEvaluation}
              className={BUTTON_PRIMARY}
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingEval ? 'Saving...' : `Save ${selectedHorizon}s Record`}</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <KpiCard
            label={`Matched Checks (${selectedHorizon}s)`}
            value={horizonMetric?.matchedSamples ?? 0}
            subtext={`Waiting: ${horizonMetric?.pendingPredictions ?? 0}`}
          />
          <KpiCard
            label="Avg Error (MAE)"
            value={
              horizonMetric?.mae !== null && horizonMetric?.mae !== undefined
                ? `${horizonMetric.mae} veh`
                : 'Waiting'
            }
            subtext="Mean absolute error"
            tone="accent"
          />
          <KpiCard
            label="Spread Error (RMSE)"
            value={
              horizonMetric?.rmse !== null && horizonMetric?.rmse !== undefined
                ? `${horizonMetric.rmse} veh`
                : 'Waiting'
            }
            subtext="Root mean squared"
            tone="info"
          />
          <KpiCard
            label="Percent Error (MAPE)"
            value={
              horizonMetric?.mapePct !== null && horizonMetric?.mapePct !== undefined
                ? `${horizonMetric.mapePct}%`
                : 'N/A'
            }
            subtext={`Excl. ${horizonMetric?.excludedZeroActuals ?? 0} zeros`}
            tone="warning"
          />
          <KpiCard
            label="Forecast Bias"
            value={
              horizonMetric?.bias !== null && horizonMetric?.bias !== undefined
                ? `${horizonMetric.bias >= 0 ? '+' : ''}${horizonMetric.bias}`
                : 'N/A'
            }
            subtext={(horizonMetric?.biasDirection ?? 'unavailable').replace(/_/g, ' ')}
          />
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          <SectionCard
            className="xl:col-span-6"
            title="Forecast Reliability Comparison (15s / 30s / 60s)"
            subtitle={accuracyReport?.comparisonSummary ?? 'Strict timestamp matching. No historical accuracy is invented.'}
          >
            {!accuracyReport || accuracyReport.overall.matchedSamples === 0 ? (
              <EmptyState
                title="Not enough checks yet"
                description={`Pending forecasts: ${accuracyReport?.overall.pendingPredictions ?? 0}. Reliability scores appear only after real 15s, 30s, or 60s windows complete.`}
              />
            ) : (
              <div className="space-y-4">
                <div className="h-60 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={horizonChartData} margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                      <XAxis dataKey="horizon" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                      <YAxis
                        stroke={CHART_THEME.axisStroke}
                        tick={CHART_THEME.axisTick}
                        width={42}
                        label={{ value: 'veh', angle: -90, position: 'insideLeft', fontSize: 11, fill: 'var(--uf-chart-tick)' }}
                      />
                      <Tooltip
                        contentStyle={CHART_THEME.tooltipStyle}
                        formatter={(val: unknown, name: unknown) =>
                          val === null || val === undefined ? ['Unavailable (n=0)', String(name)] : [`${val} veh`, String(name)]
                        }
                      />
                      <Legend wrapperStyle={{ fontSize: '12px', color: 'var(--uf-text-secondary)', paddingTop: '6px' }} />
                      <Bar dataKey="mae" name="MAE (veh)" fill={CHART_THEME.colors.amber} radius={[4, 4, 0, 0]} />
                      <Bar dataKey="rmse" name="RMSE (veh)" fill={CHART_THEME.colors.blue} radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                {savedEvaluations.length > 0 && (
                  <div className="text-[11px] font-mono text-[var(--uf-text-secondary)]">
                    Saved database records: {savedEvaluations.length} (latest MAE:{' '}
                    {savedEvaluations[0].mae ?? 'N/A'})
                  </div>
                )}
              </div>
            )}
          </SectionCard>

          <SectionCard
            className="xl:col-span-6"
            title={
              <span className="flex items-center gap-2">
                <Cpu className="w-4 h-4 text-[var(--uf-accent-bright)]" />
                <span>Data Source &amp; Fallback Matrix (14 Junctions)</span>
              </span>
            }
            subtitle="Shows whether each junction uses local camera data or simulated fallback."
          >
            <DataTableContainer className="max-h-64 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className={TABLE_HEAD_CLS}>
                    <th className={TABLE_TH_CLS}>Junction</th>
                    <th className={TABLE_TH_CLS}>Source</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Reliability</th>
                    <th className={TABLE_TH_CLS}>Status</th>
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
                                ? 'text-[var(--uf-accent-bright)]'
                                : est?.activeControlSource === 'MANUAL'
                                  ? 'text-[var(--uf-info-fg)]'
                                  : 'text-[var(--uf-warning-fg)]'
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
                            <span className="text-[var(--uf-warning-fg)]">{est.fallbackReason ?? 'Fallback active'}</span>
                          ) : (
                            <span className="text-[var(--uf-good-fg)] inline-flex items-center gap-1">
                              <CheckCircle2 className="w-3 h-3" /> Normal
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

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          <SectionCard
            className="xl:col-span-7"
            title="Expected Vehicles Moving Between Junctions"
            subtitle="Short-term arrival estimates across connected roads."
          >
            {(predictive?.downstreamForecasts.length ?? 0) === 0 ? (
              <EmptyState
                title="No movement estimates yet"
                description="Estimates appear after traffic moves between junctions."
              />
            ) : (
              <DataTableContainer>
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className={TABLE_HEAD_CLS}>
                      <th className={TABLE_TH_CLS}>Road Link</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Next 30s</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Speed</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Travel Time</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono tabular-nums">
                    {predictive?.downstreamForecasts.slice(0, 10).map((f) => (
                      <tr key={`${f.segmentId}-${f.toIntersectionId}`} className={TABLE_TR_CLS}>
                        <td className={`${TABLE_TD_CLS} font-sans whitespace-nowrap`}>
                          {nameOf(f.fromIntersectionId)} → {nameOf(f.toIntersectionId)}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-accent-bright)]`}>
                          {f.expectedVehiclesNext30s} veh
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right text-[var(--uf-text-secondary)]`}>
                          {f.speedUsedKmh} km/h
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right`}>
                          {f.estimatedTravelTimeSec}s (±{f.travelTimeUncertaintySec}s)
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
                <Activity className="w-4 h-4 text-[var(--uf-warning-fg)]" />
                <span>Main Contributing Factors</span>
              </span>
            }
            subtitle="Reasons why busy junctions are building up."
          >
            {rootCauses.length === 0 ? (
              <EmptyState
                title="No major bottlenecks"
                description="Details appear when a junction gets heavily backed up."
              />
            ) : (
              <div className="space-y-3 text-xs">
                {rootCauses.slice(0, 4).map((rc) => (
                  <div
                    key={rc.intersectionId}
                    className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--uf-text-primary)]">{rc.intersectionName}</span>
                      <span className="font-mono text-[11px] uppercase text-[var(--uf-warning-fg)]">
                        {rc.congestionSeverity} · {rc.observedOccupancyPct}% full
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--uf-text-secondary)]">{rc.summary}</p>
                    {rc.factors[0] && (
                      <div className="text-[11px] text-[var(--uf-text-primary)] flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 text-[var(--uf-warning-fg)] shrink-0" />
                        <span>
                          Main reason: {rc.factors[0].label} (score {rc.factors[0].contributionScore})
                        </span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </SectionCard>
        </div>
      </CollapsibleDetails>
    </div>
  );
}
