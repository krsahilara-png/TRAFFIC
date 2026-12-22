import { useState } from 'react';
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
import { Play, Sliders } from 'lucide-react';
import {
  BUTTON_PRIMARY,
  CHART_THEME,
  DataTableContainer,
  EmptyState,
  NoticeBanner,
  ProvenanceChip,
  SectionCard,
  SELECT_CLS,
  StatusBadge,
  TABLE_HEAD_CLS,
  TABLE_TD_CLS,
  TABLE_TH_CLS,
  TABLE_TR_CLS,
} from '../ui/ControlRoomPrimitives.tsx';
import { useToast } from '../ui/ToastProvider.tsx';
import { runStrategyComparisonApi } from '../../services/api.ts';
import type { FourStrategyComparisonReport } from '../../intelligence/strategySimulator.ts';
import type { TwinScenarioKey } from '../../intelligence/twinScenarios.ts';
import type { BhopalNetworkGraph } from '../../types/traffic.ts';

interface StrategyComparisonPanelProps {
  network: BhopalNetworkGraph;
}

export function StrategyComparisonPanel({ network }: StrategyComparisonPanelProps) {
  const { pushToast } = useToast();
  const [scenarioKey, setScenarioKey] = useState<TwinScenarioKey>('high_demand');
  const [closureSegmentId, setClosureSegmentId] = useState('seg-board-mpnagar');
  const [steps, setSteps] = useState(60);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<FourStrategyComparisonReport | null>(null);

  const handleRun = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await runStrategyComparisonApi({
        scenarioKey,
        seed: 202612,
        steps,
        closureSegmentId,
      });
      setReport(res);
      pushToast({
        tone: 'success',
        title: `Compared 4 signal strategies on ${res.scenarioLabel}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Strategy comparison failed.';
      setError(msg);
      pushToast({ tone: 'error', title: 'Comparison failed', detail: msg });
    } finally {
      setBusy(false);
    }
  };

  const chartData =
    report?.strategies.map((s) => ({
      strategy: s.label.replace(' Baseline', '').replace(' Control', '').replace(' Green Wave', ''),
      AvgWaitSec: s.avgWaitSec,
      AvgQueue: s.avgQueue,
    })) ?? [];

  return (
    <div className="space-y-4">
      <NoticeBanner tone="warning">
        Compares Fixed-Time, Adaptive Queue, Coordinated Green Wave, and Experimental DRL Heuristic (NOT trained RL) in isolated <strong>Simulation Safe Mode</strong>. Negative outcomes are never hidden.
      </NoticeBanner>

      <SectionCard
        title={
          <span className="flex items-center gap-2">
            <Sliders className="w-4 h-4 text-[var(--uf-accent-bright)]" />
            <span>AI Traffic Strategy Comparison</span>
          </span>
        }
        subtitle="Test all four signal strategies on identical traffic demand, random seed, and measurement window."
        right={<ProvenanceChip kind="SHADOW" />}
      >
        <div className="space-y-4 text-xs">
          <div
            className={`grid grid-cols-1 gap-3 ${
              scenarioKey === 'road_closure' ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
            }`}
          >
            <label className="space-y-1 block">
              <span className="text-[var(--uf-text-secondary)]">Traffic Scenario</span>
              <select
                value={scenarioKey}
                onChange={(e) => setScenarioKey(e.target.value as TwinScenarioKey)}
                className={SELECT_CLS}
              >
                <option value="normal">Normal Traffic (1.0x)</option>
                <option value="high_demand">High Demand (1.6x)</option>
                <option value="peak_hour">Peak-Hour Surge (1.85x)</option>
                <option value="road_closure">Road Closure</option>
                <option value="emergency_vehicle">Emergency Vehicle</option>
              </select>
            </label>

            <label className="space-y-1 block">
              <span className="text-[var(--uf-text-secondary)]">Simulation Window</span>
              <select
                value={String(steps)}
                onChange={(e) => setSteps(Number(e.target.value))}
                className={SELECT_CLS}
              >
                <option value="30">30 steps (Fast)</option>
                <option value="60">60 steps (Standard)</option>
                <option value="90">90 steps (Extended)</option>
              </select>
            </label>

            {scenarioKey === 'road_closure' && (
              <label className="space-y-1 block">
                <span className="text-[var(--uf-text-secondary)]">Closed Road Segment</span>
                <select
                  value={closureSegmentId}
                  onChange={(e) => setClosureSegmentId(e.target.value)}
                  className={SELECT_CLS}
                >
                  {network.segments.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {error && <NoticeBanner tone="error">{error}</NoticeBanner>}

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRun()}
            className={BUTTON_PRIMARY}
          >
            <Play className="w-3.5 h-3.5" />
            <span>{busy ? 'Comparing 4 Strategies...' : 'Run 4-Strategy Comparison'}</span>
          </button>
        </div>
      </SectionCard>

      {!report ? (
        <EmptyState
          title="No strategy comparison run yet"
          description="Select a Bhopal traffic scenario and click Run 4-Strategy Comparison to see honest side-by-side waiting time, queue, throughput, and travel-time results."
        />
      ) : (
        <div className="space-y-4">
          <NoticeBanner tone="info">{report.methodologyNote}</NoticeBanner>

          <SectionCard
            title={`Waiting Time & Queue — ${report.scenarioLabel}`}
            subtitle={`Identical seed ${report.seed} · ${report.steps} steps`}
          >
            <div className="h-60 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                  <XAxis dataKey="strategy" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                  <YAxis stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                  <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: '11px', color: 'var(--uf-text-secondary)' }} />
                  <Bar dataKey="AvgWaitSec" name="Avg Wait (s)" fill={CHART_THEME.colors.cyan} radius={[4, 4, 0, 0]} />
                  <Bar dataKey="AvgQueue" name="Avg Queue (veh)" fill={CHART_THEME.colors.amber} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </SectionCard>

          <SectionCard title="Side-by-Side Strategy Results">
            <DataTableContainer>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className={TABLE_HEAD_CLS}>
                    <th className={TABLE_TH_CLS}>Strategy</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Avg Wait</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Avg Queue</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Throughput</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Travel Time</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Congestion</th>
                    <th className={TABLE_TH_CLS}>Timing &amp; Explanation</th>
                  </tr>
                </thead>
                <tbody>
                  {report.strategies.map((s) => {
                    const isBest = s.mode === report.bestWaitMode;
                    return (
                      <tr key={s.mode} className={TABLE_TR_CLS}>
                        <td className={TABLE_TD_CLS}>
                          <div className="flex flex-wrap items-center gap-1.5 font-semibold text-[var(--uf-text-primary)]">
                            <span>{s.label}</span>
                            {isBest && (
                              <StatusBadge tone="good" className="whitespace-nowrap shrink-0">
                                Lowest Wait
                              </StatusBadge>
                            )}
                          </div>
                          <div className="text-[11px] text-[var(--uf-text-muted)]">{s.honestSubtitle}</div>
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums whitespace-nowrap`}>
                          {s.avgWaitSec}s{' '}
                          {s.mode !== 'fixed' && (
                            <span
                              className={
                                s.deltaVsFixedWaitPct > 0 ? 'text-[var(--uf-error-fg)]' : 'text-[var(--uf-good-fg)]'
                              }
                            >
                              ({s.deltaVsFixedWaitPct >= 0 ? '+' : ''}
                              {s.deltaVsFixedWaitPct}%)
                            </span>
                          )}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums whitespace-nowrap`}>
                          {s.avgQueue} veh
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums whitespace-nowrap`}>
                          {s.completedTrips} ({s.throughputPerMin}/m)
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums whitespace-nowrap`}>
                          {s.avgTravelTimeSec}s
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums whitespace-nowrap`}>
                          {s.congestionPct}%
                        </td>
                        <td className={TABLE_TD_CLS}>
                          <div className="text-[10px] font-mono text-[var(--uf-text-muted)]">
                            {s.signalTimingSummary}
                          </div>
                          <div className="text-[11px] text-[var(--uf-text-secondary)]">
                            {s.explanation}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </DataTableContainer>
          </SectionCard>
        </div>
      )}
    </div>
  );
}
