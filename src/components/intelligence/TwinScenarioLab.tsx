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
import { GitCompare, Play, Shield } from 'lucide-react';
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
import { runTwinScenarioComparisonApi } from '../../services/api.ts';
import type {
  TwinScenarioComparisonReport,
  TwinScenarioKey,
} from '../../intelligence/twinScenarios.ts';
import type { BhopalNetworkGraph, SignalControlMode } from '../../types/traffic.ts';

interface TwinScenarioLabProps {
  network: BhopalNetworkGraph;
}

const SCENARIO_OPTIONS: Array<{ key: TwinScenarioKey; label: string }> = [
  { key: 'normal', label: 'Normal Traffic (1.0x)' },
  { key: 'high_demand', label: 'Increased Demand (1.6x)' },
  { key: 'road_closure', label: 'Road Closure' },
  { key: 'emergency_vehicle', label: 'Emergency Vehicle' },
  { key: 'peak_hour', label: 'Peak-Hour Surge (1.85x)' },
];

export function TwinScenarioLab({ network }: TwinScenarioLabProps) {
  const { pushToast } = useToast();
  const [strategyMode, setStrategyMode] = useState<SignalControlMode>('coordinated');
  const [closureSegmentId, setClosureSegmentId] = useState('seg-board-mpnagar');
  const [steps, setSteps] = useState(60);
  const [selectedKeys, setSelectedKeys] = useState<TwinScenarioKey[]>([
    'normal',
    'high_demand',
    'road_closure',
    'emergency_vehicle',
    'peak_hour',
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<TwinScenarioComparisonReport | null>(null);
  const [history, setHistory] = useState<TwinScenarioComparisonReport[]>([]);

  const toggleKey = (k: TwinScenarioKey) => {
    setSelectedKeys((prev) =>
      prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k],
    );
  };

  const handleRun = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await runTwinScenarioComparisonApi({
        seed: 202612,
        steps,
        strategyMode,
        closureSegmentId,
        selectedKeys: selectedKeys.length > 0 ? selectedKeys : ['normal', 'high_demand'],
      });
      setReport(res);
      setHistory((prev) => [res, ...prev.slice(0, 4)]);
      pushToast({
        tone: 'success',
        title: `Completed ${res.scenarios.length} Shadow Mode scenarios`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Scenario comparison failed.';
      setError(msg);
      pushToast({ tone: 'error', title: 'Scenario run failed', detail: msg });
    } finally {
      setBusy(false);
    }
  };

  const chartData =
    report?.scenarios.map((s) => ({
      name: s.label.replace(' Traffic', '').replace(' Surge', ''),
      TravelTimeSec: s.avgTravelTimeSec,
      AvgWaitSec: s.avgWaitSec,
      AvgQueue: s.avgQueue,
    })) ?? [];

  return (
    <div className="space-y-5">
      <NoticeBanner tone="warning">
        <span className="inline-flex items-center gap-1.5">
          <Shield className="w-3.5 h-3.5 shrink-0" />
          <span>
            All Digital Twin scenarios execute in isolated in-memory <strong>Shadow Mode</strong> — zero live session mutation and zero commands sent to roadside traffic controllers.
          </span>
        </span>
      </NoticeBanner>

      <SectionCard
        title={
          <span className="flex items-center gap-2">
            <GitCompare className="w-4 h-4 text-[var(--uf-accent-bright)]" />
            <span>Multi-Scenario Shadow Mode Lab</span>
          </span>
        }
        subtitle="Compare normal traffic, demand surges, road closures, emergency preemption, and signal strategies on identical deterministic seeds."
        right={<ProvenanceChip kind="SHADOW" />}
      >
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="space-y-1 block">
              <span className="text-[var(--uf-text-secondary)]">Adaptive Signal Strategy</span>
              <select
                value={strategyMode}
                onChange={(e) => setStrategyMode(e.target.value as SignalControlMode)}
                className={SELECT_CLS}
              >
                <option value="fixed">Fixed Timing (Baseline)</option>
                <option value="adaptive">Local Adaptive</option>
                <option value="coordinated">Corridor Coordinated</option>
              </select>
            </label>

            <label className="space-y-1 block">
              <span className="text-[var(--uf-text-secondary)]">Closure Scenario Segment</span>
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

            <label className="space-y-1 block">
              <span className="text-[var(--uf-text-secondary)]">Horizon Steps (ticks)</span>
              <select
                value={String(steps)}
                onChange={(e) => setSteps(Number(e.target.value))}
                className={SELECT_CLS}
              >
                <option value="30">30 steps (Fast)</option>
                <option value="60">60 steps (Balanced)</option>
                <option value="90">90 steps (Extended)</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap gap-2">
            {SCENARIO_OPTIONS.map((opt) => {
              const active = selectedKeys.includes(opt.key);
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => toggleKey(opt.key)}
                  aria-pressed={active}
                  className={`px-3 py-1.5 rounded-lg border text-[11px] font-medium transition-colors ${
                    active
                      ? 'border-[var(--uf-accent-bright)]/55 bg-[var(--uf-primary)]/12 text-[var(--uf-accent-bright)]'
                      : 'border-[var(--uf-border)] bg-[var(--uf-bg)] text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {error && <NoticeBanner tone="error">{error}</NoticeBanner>}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              disabled={busy || selectedKeys.length === 0}
              onClick={() => void handleRun()}
              className={BUTTON_PRIMARY}
            >
              <Play className="w-3.5 h-3.5" />
              <span>{busy ? 'Simulating Scenarios...' : 'Run Shadow Mode Comparison'}</span>
            </button>
            {history.length > 0 && (
              <span className="text-[11px] font-mono text-[var(--uf-text-muted)]">
                Session scenario runs: {history.length}
              </span>
            )}
          </div>
        </div>
      </SectionCard>

      {!report ? (
        <EmptyState
          title="No scenario comparison run yet"
          description="Select scenarios and click Run Shadow Mode Comparison to evaluate travel-time, queue, and corridor impacts relative to Normal Traffic."
        />
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            <SectionCard
              className="xl:col-span-6"
              title="Travel Time & Wait Comparison (Simulated)"
              subtitle={`Strategy: ${report.strategyMode} · Seed: ${report.seed} · ${report.steps} ticks`}
            >
              <div className="h-64 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                    <XAxis dataKey="name" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                    <YAxis stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                    <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                    <Legend wrapperStyle={{ fontSize: '11px', color: 'var(--uf-text-secondary)' }} />
                    <Bar dataKey="TravelTimeSec" name="Avg Travel Time (s)" fill={CHART_THEME.colors.cyan} radius={[4, 4, 0, 0]} />
                    <Bar dataKey="AvgWaitSec" name="Avg Wait (s)" fill={CHART_THEME.colors.amber} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </SectionCard>

            <SectionCard
              className="xl:col-span-6"
              title="Average Queue Length by Scenario"
              subtitle="Mean network-wide queued vehicles over the simulated window."
            >
              <div className="h-64 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                    <XAxis dataKey="name" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                    <YAxis stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                    <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                    <Bar dataKey="AvgQueue" name="Avg Queue (veh)" fill={CHART_THEME.colors.blue} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </SectionCard>
          </div>

          <NoticeBanner tone="info">{report.metricMethodologyNote}</NoticeBanner>

          <SectionCard
            title="Scenario Impact Matrix (vs. Normal Traffic Baseline)"
            subtitle={`Closure scenario targets: ${report.closureSegmentName}`}
          >
            <DataTableContainer>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className={TABLE_HEAD_CLS}>
                    <th className={TABLE_TH_CLS}>Scenario</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Travel Time (Est.)</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Avg Queue</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Throughput</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Avg Speed</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>vs Fixed Wait</th>
                    <th className={TABLE_TH_CLS}>N/S/E/W Demand</th>
                  </tr>
                </thead>
                <tbody>
                  {report.scenarios.map((s) => (
                      <tr key={s.key} className={TABLE_TR_CLS}>
                        <td className={TABLE_TD_CLS}>
                          <div className="font-semibold text-[var(--uf-text-primary)]">{s.label}</div>
                          <div className="text-[11px] text-[var(--uf-text-muted)]">{s.description}</div>
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums whitespace-nowrap`}>
                          {s.avgTravelTimeSec}s{' '}
                          {s.key !== report.baselineKey && (
                            <span
                              className={
                                s.travelTimeDeltaPctVsBaseline > 0
                                  ? 'text-[var(--uf-error-fg)]'
                                  : 'text-[var(--uf-good-fg)]'
                              }
                            >
                              ({s.travelTimeDeltaPctVsBaseline >= 0 ? '+' : ''}
                              {s.travelTimeDeltaPctVsBaseline}%)
                            </span>
                          )}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums whitespace-nowrap`}>
                          {s.avgQueue} veh{' '}
                          {s.key !== report.baselineKey && (
                            <span
                              className={
                                s.queueDeltaPctVsBaseline > 0 ? 'text-[var(--uf-warning-fg)]' : 'text-[var(--uf-good-fg)]'
                              }
                            >
                              ({s.queueDeltaPctVsBaseline >= 0 ? '+' : ''}
                              {s.queueDeltaPctVsBaseline}%)
                            </span>
                          )}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums whitespace-nowrap`}>
                          {s.completedTrips} ({s.throughputPerMin}/m)
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                          {s.avgSpeedKmh} km/h
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums whitespace-nowrap`}>
                          <StatusBadge
                            tone={
                              s.avgWaitSec < s.baselineFixedAvgWaitSec
                                ? 'good'
                                : s.avgWaitSec > s.baselineFixedAvgWaitSec
                                  ? 'warning'
                                  : 'neutral'
                            }
                          >
                            {s.avgWaitSec}s / {s.baselineFixedAvgWaitSec}s
                          </StatusBadge>
                        </td>
                        <td className={`${TABLE_TD_CLS} font-mono text-[10px] text-[var(--uf-text-secondary)] whitespace-nowrap`}>
                          N:{s.approachWaitingDemand.N} S:{s.approachWaitingDemand.S} E:{s.approachWaitingDemand.E} W:{s.approachWaitingDemand.W}
                        </td>
                      </tr>
                  ))}
                </tbody>
              </table>
            </DataTableContainer>
          </SectionCard>
        </div>
      )}
    </div>
  );
}
