import { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowDownRight, ArrowUpRight, Minus, TrendingUp } from 'lucide-react';
import {
  CHART_THEME,
  DataTableContainer,
  EmptyState,
  KpiCard,
  NoticeBanner,
  ProvenanceChip,
  SectionCard,
  SegmentedTabs,
  StatusBadge,
  TABLE_HEAD_CLS,
  TABLE_TD_CLS,
  TABLE_TH_CLS,
  TABLE_TR_CLS,
} from '../ui/ControlRoomPrimitives.tsx';
import {
  generateCongestionForecast,
  type ForecastHorizonMinutes,
  type HistorySample,
} from '../../intelligence/congestionForecast.ts';
import type {
  BhopalNetworkGraph,
  CongestionLevel,
  SimulationSnapshot,
} from '../../types/traffic.ts';

interface CongestionForecastPanelProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  historySeries?: HistorySample[];
}

function levelTone(lvl: CongestionLevel): 'good' | 'warning' | 'critical' | 'neutral' {
  if (lvl === 'gridlock') return 'critical';
  if (lvl === 'heavy' || lvl === 'moderate') return 'warning';
  return 'good';
}

function TrendIcon({ trend }: { trend: 'increasing' | 'decreasing' | 'stable' }) {
  if (trend === 'increasing') return <ArrowUpRight className="w-3.5 h-3.5 text-[var(--uf-error-fg)]" />;
  if (trend === 'decreasing') return <ArrowDownRight className="w-3.5 h-3.5 text-[var(--uf-good-fg)]" />;
  return <Minus className="w-3.5 h-3.5 text-[var(--uf-text-secondary)]" />;
}

export function CongestionForecastPanel({
  network,
  snapshot,
  historySeries = [],
}: CongestionForecastPanelProps) {
  const [horizon, setHorizon] = useState<ForecastHorizonMinutes>(30);

  const report = useMemo(() => {
    if (!snapshot) return null;
    return generateCongestionForecast({
      network,
      snapshot,
      horizonMinutes: horizon,
      historySeries,
    });
  }, [network, snapshot, horizon, historySeries]);

  if (!snapshot || !report) {
    return (
      <EmptyState
        title="Waiting for Bhopal simulation state"
        description="15, 30, and 60-minute congestion forecasts populate once the live simulation snapshot is available."
      />
    );
  }

  const corridorChartData = report.corridors.map((c) => ({
    name: c.corridorName.split(' ')[0],
    fullName: c.corridorName,
    Current: c.currentScore,
    Predicted: c.predictedScore,
  }));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <ProvenanceChip kind="SIMULATED" labelOverride="Simulated Input" />
          <ProvenanceChip
            kind={report.dataSource === 'CAMERA_INFORMED_MODEL' ? 'CAMERA' : 'SHADOW'}
            labelOverride={
              report.dataSource === 'CAMERA_INFORMED_MODEL'
                ? 'Camera + Diurnal Model'
                : 'Modeled Diurnal Forecast'
            }
          />
          <span className="text-xs font-mono text-[var(--uf-text-secondary)]">
            Target window: {report.diurnalPhaseLabel}
          </span>
        </div>

        <SegmentedTabs
          ariaLabel="Congestion forecast horizon"
          value={String(horizon) as '15' | '30' | '60'}
          onChange={(val) => setHorizon(Number(val) as ForecastHorizonMinutes)}
          items={[
            { id: '15', label: '+15 min' },
            { id: '30', label: '+30 min' },
            { id: '60', label: '+60 min' },
          ]}
        />
      </div>

      <NoticeBanner tone="warning">{report.disclaimer}</NoticeBanner>

      {/* Forecast KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard
          label="Current Network Index"
          value={`${report.currentNetworkScore}`}
          unit="/ 100"
          subtext={`Tick #${report.simulationTick} · Sim`}
        />
        <KpiCard
          label={`Predicted (+${report.horizonMinutes}m)`}
          value={`${report.predictedNetworkScore}`}
          unit="/ 100"
          tone={
            report.predictedNetworkScore >= 65
              ? 'critical'
              : report.predictedNetworkScore >= 38
                ? 'warning'
                : 'good'
          }
          subtext={`Delta: ${report.networkDeltaPts >= 0 ? '+' : ''}${report.networkDeltaPts} pts (${report.networkTrend})`}
        />
        <KpiCard
          label="Heuristic Confidence"
          value={`${report.overallConfidencePct}%`}
          tone="accent"
          subtext={`Horizon decay (${report.referenceHourLocal}h → ${report.predictedHourLocal}h IST, n=${historySeries.length} hist) · not empirical accuracy`}
        />
        <KpiCard
          label="Rising Segments"
          value={report.risingHotspots.length}
          tone={report.risingHotspots.length > 0 ? 'warning' : 'good'}
          subtext={`Easing: ${report.easingHotspots.length} segments`}
        />
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <SectionCard
          className="xl:col-span-6"
          title="Multi-Horizon Congestion Trend (Now → +60 min)"
          subtitle="Connects current simulated index with modeled 15m, 30m, and 60m projections."
        >
          <div className="h-64 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={report.trendSeries}>
                <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                <XAxis dataKey="label" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                <YAxis
                  domain={[0, 100]}
                  stroke={CHART_THEME.axisStroke}
                  tick={CHART_THEME.axisTick}
                />
                <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: '11px', color: 'var(--uf-text-secondary)' }} />
                <Area
                  type="monotone"
                  dataKey="networkScore"
                  name="Congestion Index (0–100)"
                  stroke={CHART_THEME.colors.amber}
                  fill="rgba(245, 158, 11, 0.2)"
                  strokeWidth={2}
                />
                <Area
                  type="monotone"
                  dataKey="avgSpeedKmh"
                  name="Est. Speed (km/h)"
                  stroke={CHART_THEME.colors.cyan}
                  fill="rgba(34, 211, 238, 0.14)"
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>

        <SectionCard
          className="xl:col-span-6"
          title={`Current vs. Predicted Corridor Congestion (+${report.horizonMinutes}m)`}
          subtitle="All 5 modeled Bhopal arterial corridors."
        >
          <div className="h-64 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={corridorChartData}>
                <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                <XAxis dataKey="name" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                <YAxis
                  domain={[0, 100]}
                  stroke={CHART_THEME.axisStroke}
                  tick={CHART_THEME.axisTick}
                />
                <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: '11px', color: 'var(--uf-text-secondary)' }} />
                <Bar dataKey="Current" name="Current (Sim)" fill={CHART_THEME.colors.blue} radius={[4, 4, 0, 0]} />
                <Bar dataKey="Predicted" name={`Predicted (+${report.horizonMinutes}m)`} fill={CHART_THEME.colors.amber} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>
      </div>

      {/* Hotspots Increasing vs Easing */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <SectionCard
          title={
            <span className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[var(--uf-error-fg)]" />
              <span>Projected Congestion Increases (+{report.horizonMinutes}m)</span>
            </span>
          }
          subtitle="Road segments forecast to worsen over the selected horizon."
        >
          {report.risingHotspots.length === 0 ? (
            <EmptyState
              title="No rising congestion segments"
              description="Current diurnal and queue trends project steady or easing traffic over this horizon."
            />
          ) : (
            <div className="space-y-2 text-xs">
              {report.risingHotspots.map((s) => (
                <div
                  key={s.segmentId}
                  className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="font-semibold text-[var(--uf-text-primary)] truncate">
                      {s.segmentName}
                    </div>
                    <div className="text-[11px] text-[var(--uf-text-secondary)]">
                      {s.factors.join(' · ')}
                    </div>
                  </div>
                  <div className="text-right font-mono shrink-0">
                    <div className="text-[var(--uf-error-fg)] font-semibold">+{s.deltaPts} pts</div>
                    <div className="text-[11px] text-[var(--uf-text-muted)]">
                      {s.currentScore} → {s.predictedScore} ({s.confidencePct}% conf)
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </SectionCard>

        <SectionCard
          title={`Road & Junction Forecast Watchlist (+${report.horizonMinutes}m)`}
          subtitle="Top intersections sorted by projected occupancy and spillback risk."
        >
          <DataTableContainer className="max-h-72 overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className={TABLE_HEAD_CLS}>
                  <th className={TABLE_TH_CLS}>Junction</th>
                  <th className={`${TABLE_TH_CLS} text-right`}>Now → Pred</th>
                  <th className={TABLE_TH_CLS}>Level</th>
                  <th className={`${TABLE_TH_CLS} text-right`}>Conf</th>
                </tr>
              </thead>
              <tbody>
                {[...report.intersections]
                  .sort((a, b) => b.predictedScore - a.predictedScore)
                  .slice(0, 10)
                  .map((n) => (
                    <tr key={n.intersectionId} className={TABLE_TR_CLS}>
                      <td className={`${TABLE_TD_CLS} font-medium whitespace-nowrap`}>
                        {n.intersectionName}
                      </td>
                      <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums whitespace-nowrap`}>
                        <span className="inline-flex items-center gap-1 justify-end">
                          {n.currentScore} → {n.predictedScore}
                          <TrendIcon trend={n.trend} />
                        </span>
                      </td>
                      <td className={TABLE_TD_CLS}>
                        <StatusBadge tone={levelTone(n.predictedLevel)}>
                          {n.predictedLevel}
                        </StatusBadge>
                      </td>
                      <td className={`${TABLE_TD_CLS} text-right font-mono text-[var(--uf-text-secondary)]`}>
                        {n.confidencePct}%
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </DataTableContainer>
        </SectionCard>
      </div>
    </div>
  );
}
