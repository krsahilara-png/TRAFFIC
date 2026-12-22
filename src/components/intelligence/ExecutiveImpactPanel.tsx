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
import { Download } from 'lucide-react';
import { BHOPAL_CORRIDORS } from '../../coordination/corridors.ts';
import {
  BUTTON_SECONDARY,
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
import type {
  BenchmarkResult,
  BhopalNetworkGraph,
  SimulationSnapshot,
} from '../../types/traffic.ts';

interface ExecutiveImpactPanelProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  historySeries: Array<{
    tick: number;
    avgSpeedKmh: number;
    avgWaitSec: number;
    totalQueued: number;
    totalVehicles: number;
  }>;
  latestBenchmark: BenchmarkResult | null;
  onExportJson: () => void;
  onExportCsv: () => void;
}

type ReportPeriod = 'session' | 'daily' | 'weekly' | 'monthly';

export function ExecutiveImpactPanel({
  network,
  snapshot,
  historySeries,
  latestBenchmark,
  onExportJson,
  onExportCsv,
}: ExecutiveImpactPanelProps) {
  const [period, setPeriod] = useState<ReportPeriod>('session');

  const corridorRows = useMemo(() => {
    if (!snapshot) return [];
    return BHOPAL_CORRIDORS.map((c) => {
      const segs = c.segmentIds
        .map((id) => snapshot.segmentMetrics[id])
        .filter((m): m is NonNullable<typeof m> => Boolean(m));
      const avgOcc =
        segs.length > 0
          ? Math.round(
              (segs.reduce(
                (s, m) => s + Math.max(m.forwardOccupancyPct, m.reverseOccupancyPct),
                0,
              ) /
                segs.length) *
                10,
            ) / 10
          : 0;
      const avgSpeed =
        segs.length > 0
          ? Math.round((segs.reduce((s, m) => s + m.avgSpeedKmh, 0) / segs.length) * 10) / 10
          : 0;
      const closures = segs.filter((m) => m.closed).length;
      return {
        id: c.id,
        name: c.name,
        shortName: c.name.split(' ')[0],
        avgOcc,
        avgSpeed,
        closures,
      };
    }).sort((a, b) => b.avgOcc - a.avgOcc);
  }, [snapshot]);

  const junctionRows = useMemo(() => {
    if (!snapshot) return [];
    return network.intersections
      .map((node) => {
        const sig = snapshot.signals[node.id];
        return {
          id: node.id,
          name: node.name,
          area: node.area,
          queue: sig ? sig.queueByAxis.NS + sig.queueByAxis.EW : 0,
          occ: Math.round((sig?.occupancyPct ?? 0) * 10) / 10,
          spillback: Boolean(sig?.spillbackGated),
          mode: sig?.controlMode ?? 'fixed',
        };
      })
      .sort((a, b) => b.occ - a.occ);
  }, [network.intersections, snapshot]);

  const avgQueuePerJunction =
    snapshot && network.intersections.length > 0
      ? (snapshot.summary.totalQueued / network.intersections.length).toFixed(1)
      : '0.0';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <ProvenanceChip kind="SIMULATED" labelOverride="Simulated Metrics" />
          <SegmentedTabs
            ariaLabel="Reporting window"
            value={period}
            onChange={setPeriod}
            items={[
              { id: 'session', label: 'Current Session' },
              { id: 'daily', label: 'Daily' },
              { id: 'weekly', label: 'Weekly' },
              { id: 'monthly', label: 'Monthly' },
            ]}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={onExportCsv} className={BUTTON_SECONDARY}>
            <Download className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
            <span>Export CSV</span>
          </button>
          <button type="button" onClick={onExportJson} className={BUTTON_SECONDARY}>
            <Download className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
            <span>Executive JSON</span>
          </button>
        </div>
      </div>

      <NoticeBanner tone="warning">
        All travel-time, queue, speed, and adaptive improvement values below are <strong>SIMULATED ESTIMATES</strong>. Real-world emissions reductions, fuel savings, and multi-month municipal trends are not fabricated or displayed without verified sensor logs.
      </NoticeBanner>

      {period !== 'session' ? (
        <EmptyState
          title={`No verified ${period} municipal history available`}
          description={`Historical ${period} executive aggregations require continuous real-world traffic sensor ingestion or multi-day archived Cloud SQL telemetry. Switch to Current Session to inspect active Bhopal simulation metrics.`}
        />
      ) : !snapshot ? (
        <EmptyState
          title="Waiting for active simulation snapshot"
          description="Executive KPIs populate once the Bhopal simulation telemetry stream connects."
        />
      ) : (
        <div className="space-y-5">
          {/* Executive KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <KpiCard
              label="Est. Avg Travel Time"
              value={Math.round(snapshot.summary.avgTravelTimeSec)}
              unit="s"
              subtext="Simulated completed trips"
            />
            <KpiCard
              label="Avg Queue / Junction"
              value={avgQueuePerJunction}
              unit="veh"
              tone="warning"
              subtext={`Total queued: ${snapshot.summary.totalQueued}`}
            />
            <KpiCard
              label="Est. Network Speed"
              value={snapshot.summary.avgSpeedKmh.toFixed(1)}
              unit="km/h"
              tone="accent"
              subtext={`${snapshot.summary.totalVehicles} active sim veh`}
            />
            <KpiCard
              label="Emergency Corridors"
              value={snapshot.activeEmergencies.length}
              tone={snapshot.activeEmergencies.length > 0 ? 'critical' : 'good'}
              subtext={
                snapshot.activeEmergencies[0]
                  ? `Active ETA ~${snapshot.activeEmergencies[0].etaSeconds}s`
                  : 'No active preemption'
              }
            />
            <KpiCard
              label="Benchmark Wait Delta"
              value={
                latestBenchmark
                  ? `${latestBenchmark.waitReductionPct >= 0 ? '-' : '+'}${Math.abs(latestBenchmark.waitReductionPct)}%`
                  : 'Run Bench'
              }
              tone={latestBenchmark && latestBenchmark.waitReductionPct > 0 ? 'good' : 'default'}
              subtext={
                latestBenchmark ? 'Adaptive vs Fixed (Sim)' : 'Run benchmark in Benchmarks tab'
              }
            />
          </div>

          {/* Trend & Corridor Charts */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            <SectionCard
              className="xl:col-span-6"
              title="Session Congestion & Queue Trend (Simulated)"
              subtitle="Rolling telemetry across recent simulation ticks."
            >
              {historySeries.length < 2 ? (
                <EmptyState
                  title="Collecting session ticks"
                  description="Wait a few simulation ticks for time-series trend curves to populate."
                />
              ) : (
                <div className="h-64 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={historySeries.slice(-40)}>
                      <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                      <XAxis dataKey="tick" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                      <YAxis stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                      <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                      <Legend wrapperStyle={{ fontSize: '11px', color: 'var(--uf-text-secondary)' }} />
                      <Area
                        type="monotone"
                        dataKey="totalQueued"
                        name="Total Queued (veh)"
                        stroke={CHART_THEME.colors.amber}
                        fill="rgba(245, 158, 11, 0.18)"
                      />
                      <Area
                        type="monotone"
                        dataKey="avgWaitSec"
                        name="Avg Wait (s)"
                        stroke={CHART_THEME.colors.cyan}
                        fill="rgba(34, 211, 238, 0.14)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </SectionCard>

            <SectionCard
              className="xl:col-span-6"
              title="Corridor Performance Comparison (5 Corridors)"
              subtitle="Average occupancy (%) vs estimated corridor speed (km/h)."
            >
              <div className="h-64 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={corridorRows}>
                    <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                    <XAxis dataKey="shortName" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                    <YAxis stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                    <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                    <Legend wrapperStyle={{ fontSize: '11px', color: 'var(--uf-text-secondary)' }} />
                    <Bar dataKey="avgOcc" name="Avg Occupancy (%)" fill={CHART_THEME.colors.amber} radius={[4, 4, 0, 0]} />
                    <Bar dataKey="avgSpeed" name="Avg Speed (km/h)" fill={CHART_THEME.colors.cyan} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </SectionCard>
          </div>

          {/* Junction Performance Ranking */}
          <SectionCard
            title="Junction Performance Leaderboard (14 Bhopal Intersections)"
            subtitle="Ranked by current simulated occupancy with spillback gating and active signal mode."
          >
            <DataTableContainer className="max-h-72 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className={TABLE_HEAD_CLS}>
                    <th className={TABLE_TH_CLS}>Junction</th>
                    <th className={TABLE_TH_CLS}>Area</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Queue</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Occupancy</th>
                    <th className={TABLE_TH_CLS}>Mode</th>
                    <th className={TABLE_TH_CLS}>State</th>
                  </tr>
                </thead>
                <tbody>
                  {junctionRows.map((row) => (
                    <tr key={row.id} className={TABLE_TR_CLS}>
                      <td className={`${TABLE_TD_CLS} font-medium whitespace-nowrap`}>{row.name}</td>
                      <td className={`${TABLE_TD_CLS} text-[var(--uf-text-secondary)]`}>{row.area}</td>
                      <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>{row.queue}</td>
                      <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>{row.occ}%</td>
                      <td className={`${TABLE_TD_CLS} font-mono text-[11px] uppercase text-[var(--uf-text-secondary)]`}>
                        {row.mode}
                      </td>
                      <td className={TABLE_TD_CLS}>
                        <StatusBadge tone={row.spillback ? 'warning' : row.occ >= 70 ? 'critical' : 'good'}>
                          {row.spillback ? 'Spillback Gated' : row.occ >= 70 ? 'Heavy Load' : 'Nominal'}
                        </StatusBadge>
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
