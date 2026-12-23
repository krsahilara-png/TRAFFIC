import { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download } from 'lucide-react';
import { BHOPAL_CORRIDORS } from '../../coordination/corridors.ts';
import {
  computeEstimatedTravelTimeSec,
  formatTravelTimeSec,
} from '../../intelligence/dataQuality.ts';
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
    const segById = new Map(network.segments.map((s) => [s.id, s]));
    return BHOPAL_CORRIDORS.map((c) => {
      const pairs = c.segmentIds
        .map((id) => ({ seg: segById.get(id), m: snapshot.segmentMetrics[id] }))
        .filter((p): p is { seg: NonNullable<typeof p.seg>; m: NonNullable<typeof p.m> } =>
          Boolean(p.seg && p.m),
        );
      const avgOcc =
        pairs.length > 0
          ? Math.round(
              (pairs.reduce(
                (s, { m }) => s + Math.max(m.forwardOccupancyPct, m.reverseOccupancyPct),
                0,
              ) /
                pairs.length) *
                10,
            ) / 10
          : null;
      const avgSpeed =
        pairs.length > 0
          ? Math.round((pairs.reduce((s, { m }) => s + m.avgSpeedKmh, 0) / pairs.length) * 10) / 10
          : null;
      let freeFlowTotalSec = 0;
      let estTotalSec = 0;
      let hasOpenTravel = false;
      for (const { seg, m } of pairs) {
        if (m.closed && m.closureSeverity !== 'partial') continue;
        const ff = computeEstimatedTravelTimeSec({
          lengthMeters: seg.lengthMeters,
          avgSpeedKmh: seg.speedLimitKmh,
        });
        const est = computeEstimatedTravelTimeSec({
          lengthMeters: seg.lengthMeters,
          avgSpeedKmh: m.avgSpeedKmh,
          closed: m.closed,
          closureSeverity: m.closureSeverity,
        });
        if (ff !== null && est !== null) {
          freeFlowTotalSec += ff;
          estTotalSec += est;
          hasOpenTravel = true;
        }
      }
      const closures = pairs.filter((p) => p.m.closed).length;
      return {
        id: c.id,
        name: c.name,
        shortName: c.name.split(' ')[0],
        avgOcc,
        avgSpeed,
        freeFlowTotalSec: hasOpenTravel ? Math.round(freeFlowTotalSec) : null,
        estTotalSec: hasOpenTravel ? Math.round(estTotalSec) : null,
        closures,
      };
    }).sort((a, b) => (b.avgOcc ?? -1) - (a.avgOcc ?? -1));
  }, [network.segments, snapshot]);

  const vehicleCategoryData = useMemo(() => {
    if (!snapshot || snapshot.vehicles.length === 0) return [];
    const counts = {
      'Two-Wheeler': 0,
      Car: 0,
      'Auto-Rickshaw': 0,
      Bus: 0,
      Emergency: 0,
    };
    for (const v of snapshot.vehicles) {
      if (v.vehicleClass === 'two_wheeler') counts['Two-Wheeler'] += 1;
      else if (v.vehicleClass === 'car') counts.Car += 1;
      else if (v.vehicleClass === 'auto') counts['Auto-Rickshaw'] += 1;
      else if (v.vehicleClass === 'bus') counts.Bus += 1;
      else counts.Emergency += 1;
    }
    const palette = [
      CHART_THEME.colors.cyan,
      CHART_THEME.colors.blue,
      CHART_THEME.colors.amber,
      CHART_THEME.colors.green,
      CHART_THEME.colors.red,
    ];
    return Object.entries(counts)
      .filter(([, value]) => value > 0)
      .map(([name, value], idx) => ({
        name,
        value,
        fill: palette[idx % palette.length],
      }));
  }, [snapshot]);

  const sessionPeak = useMemo(() => {
    if (historySeries.length === 0) return null;
    let peakQueue = historySeries[0];
    let minSpeed = historySeries[0];
    let peakWait = historySeries[0];
    for (const pt of historySeries) {
      if (pt.totalQueued > peakQueue.totalQueued) peakQueue = pt;
      if (pt.avgSpeedKmh < minSpeed.avgSpeedKmh) minSpeed = pt;
      if (pt.avgWaitSec > peakWait.avgWaitSec) peakWait = pt;
    }
    return { peakQueue, minSpeed, peakWait, sampleCount: historySeries.length };
  }, [historySeries]);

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
              title="Session Congestion & Queue Trend"
              subtitle="Units: veh & sec · Window: rolling last 40 ticks · Source: Simulated Traffic"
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
              subtitle="Units: % occupancy & km/h speed · Window: current tick · Source: Simulated Traffic"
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

          {/* Vehicle Categories Donut + Travel Time Comparison + Session Peak */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            <SectionCard
              className="xl:col-span-4"
              title="Active Vehicle Categories"
              subtitle="Unit: vehicles · Window: current tick · Source: Simulated Traffic"
            >
              {vehicleCategoryData.length === 0 ? (
                <EmptyState
                  title="No active vehicles in snapshot"
                  description="Vehicle mix appears when simulated vehicles are moving on the Bhopal network."
                />
              ) : (
                <div className="h-64 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={vehicleCategoryData}
                        dataKey="value"
                        nameKey="name"
                        innerRadius={52}
                        outerRadius={82}
                        paddingAngle={2}
                      >
                        {vehicleCategoryData.map((entry) => (
                          <Cell key={entry.name} fill={entry.fill} />
                        ))}
                      </Pie>
                      <Tooltip
                        contentStyle={CHART_THEME.tooltipStyle}
                        formatter={(val: unknown, name: unknown) => [
                          `${String(val)} veh`,
                          String(name),
                        ]}
                      />
                      <Legend wrapperStyle={{ fontSize: '11px', color: 'var(--uf-text-secondary)' }} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
            </SectionCard>

            <SectionCard
              className="xl:col-span-5"
              title="Corridor Travel Time vs Free-Flow"
              subtitle="Unit: seconds · Open segments only · Window: current tick · Source: Simulated Traffic"
            >
              {corridorRows.filter((c) => c.estTotalSec !== null).length === 0 ? (
                <EmptyState
                  title="No open corridor travel times"
                  description="Travel times appear when open roads have valid speed measurements."
                />
              ) : (
                <div className="h-64 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={corridorRows.filter((c) => c.estTotalSec !== null)}>
                      <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                      <XAxis dataKey="shortName" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                      <YAxis
                        stroke={CHART_THEME.axisStroke}
                        tick={CHART_THEME.axisTick}
                        width={42}
                        label={{ value: 'sec', angle: -90, position: 'insideLeft', fontSize: 11, fill: 'var(--uf-chart-tick)' }}
                      />
                      <Tooltip
                        contentStyle={CHART_THEME.tooltipStyle}
                        formatter={(val: unknown, name: unknown) => [
                          formatTravelTimeSec(typeof val === 'number' ? val : null),
                          String(name),
                        ]}
                      />
                      <Legend wrapperStyle={{ fontSize: '11px', color: 'var(--uf-text-secondary)' }} />
                      <Bar dataKey="freeFlowTotalSec" name="Free-Flow (s)" fill={CHART_THEME.colors.green} radius={[4, 4, 0, 0]} />
                      <Bar dataKey="estTotalSec" name="Current Est. (s)" fill={CHART_THEME.colors.amber} radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </SectionCard>

            <SectionCard
              className="xl:col-span-3"
              title="Peak Traffic Summary"
              subtitle="Current session only · Multi-day peaks unavailable"
            >
              {!sessionPeak ? (
                <EmptyState
                  title="No session peaks yet"
                  description="Peaks populate as simulation ticks accumulate."
                />
              ) : (
                <div className="space-y-3 text-xs">
                  <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-3">
                    <div className="text-[var(--uf-text-secondary)]">Peak Total Queue</div>
                    <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[var(--uf-warning-fg)]">
                      {sessionPeak.peakQueue.totalQueued} veh
                    </div>
                    <div className="text-[11px] text-[var(--uf-text-muted)]">
                      At tick {sessionPeak.peakQueue.tick}
                    </div>
                  </div>
                  <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-3">
                    <div className="text-[var(--uf-text-secondary)]">Lowest Network Speed</div>
                    <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[var(--uf-text-primary)]">
                      {sessionPeak.minSpeed.avgSpeedKmh.toFixed(1)} km/h
                    </div>
                    <div className="text-[11px] text-[var(--uf-text-muted)]">
                      At tick {sessionPeak.minSpeed.tick}
                    </div>
                  </div>
                  <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-3">
                    <div className="text-[var(--uf-text-secondary)]">Peak Avg Wait</div>
                    <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[var(--uf-text-primary)]">
                      {sessionPeak.peakWait.avgWaitSec.toFixed(1)} s
                    </div>
                    <div className="text-[11px] text-[var(--uf-text-muted)]">
                      Across {sessionPeak.sampleCount} observed sim ticks
                    </div>
                  </div>
                  <p className="text-[11px] text-[var(--uf-text-muted)]">
                    Historical morning/evening municipal peaks require archived real sensor data (currently unavailable).
                  </p>
                </div>
              )}
            </SectionCard>
          </div>

          {/* Junction Performance Ranking */}
          <SectionCard
            title="Junction Performance Leaderboard (14 Bhopal Intersections)"
            subtitle="Ranked by current simulated traffic level with queue block protection and active signal mode."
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
                          {row.spillback ? 'Queue Blocked' : row.occ >= 70 ? 'Heavy Load' : 'Nominal'}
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
