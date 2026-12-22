import { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { GitCommitHorizontal } from 'lucide-react';
import {
  CHART_THEME,
  DataTableContainer,
  EmptyState,
  NoticeBanner,
  ProvenanceChip,
  SectionCard,
  StatusBadge,
  TABLE_HEAD_CLS,
  TABLE_TD_CLS,
  TABLE_TH_CLS,
  TABLE_TR_CLS,
} from '../ui/ControlRoomPrimitives.tsx';
import { buildTrajectoryAnalytics } from '../../cv/trajectoryIntelligence.ts';
import type { AnonymousVehicleTrack, LineCrossingEvent } from '../../cv/types.ts';

interface TrajectoryAnalyticsPanelProps {
  tracks: AnonymousVehicleTrack[];
  recentCrossings: LineCrossingEvent[];
  frameWidth: number;
  frameHeight: number;
  calibrated: boolean;
}

export function TrajectoryAnalyticsPanel({
  tracks,
  recentCrossings,
  frameWidth,
  frameHeight,
  calibrated,
}: TrajectoryAnalyticsPanelProps) {
  const analytics = useMemo(
    () =>
      buildTrajectoryAnalytics({
        tracks,
        recentCrossings,
        frameWidth,
        frameHeight,
        calibrated,
      }),
    [tracks, recentCrossings, frameWidth, frameHeight, calibrated],
  );

  const turnChartData = [
    { movement: 'Straight', count: analytics.movementCounts.straight },
    { movement: 'Left Turn', count: analytics.movementCounts.left_turn },
    { movement: 'Right Turn', count: analytics.movementCounts.right_turn },
    { movement: 'U-Turn', count: analytics.movementCounts.u_turn },
    { movement: 'Insufficient Hist.', count: analytics.movementCounts.unknown },
  ];

  return (
    <SectionCard
      title={
        <span className="flex items-center gap-2">
          <GitCommitHorizontal className="w-4 h-4 text-[var(--uf-accent-bright)]" />
          <span>Vehicle Trajectory &amp; Turning Patterns</span>
        </span>
      }
      subtitle="Single-camera anonymous movement trails, density heatmap, and estimated turning distribution from processed frames."
      right={
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <StatusBadge tone="good">{analytics.confirmedTracks} confirmed</StatusBadge>
          {analytics.occludedTracks > 0 && (
            <StatusBadge tone="warning">{analytics.occludedTracks} occluded</StatusBadge>
          )}
          <ProvenanceChip kind="CAMERA" labelOverride="Single-Camera Only" />
        </div>
      }
    >
      <div className="space-y-4">
        <NoticeBanner tone="info">{analytics.disclaimer}</NoticeBanner>

        {analytics.totalActiveTracks === 0 ? (
          <EmptyState
            title="No trajectory trails yet"
            description="Run uploaded-video detection to visualize real vehicle paths, movement density, and turning estimates."
          />
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* 8x6 Normalized Movement Density Grid */}
            <div className="xl:col-span-5 space-y-2">
              <div className="text-xs font-medium text-[var(--uf-text-primary)]">
                Movement Density Grid (Observed Track Points)
              </div>
              <div
                className="grid gap-1 rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg)] p-2.5"
                style={{
                  gridTemplateColumns: `repeat(${analytics.densityGrid.cols}, minmax(0, 1fr))`,
                }}
              >
                {analytics.densityGrid.cells.map((cell) => (
                  <div
                    key={`${cell.row}-${cell.col}`}
                    title={`Cell (${cell.col + 1},${cell.row + 1}): ${cell.count} track points`}
                    className="aspect-[4/3] rounded border border-[var(--uf-border)]/60 flex items-center justify-center font-mono text-[9px] text-[var(--uf-text-primary)]"
                    style={{
                      backgroundColor:
                        cell.count === 0
                          ? 'rgba(15, 23, 42, 0.7)'
                          : `rgba(34, 211, 238, ${0.18 + cell.intensity * 0.72})`,
                    }}
                  >
                    {cell.count > 0 ? cell.count : ''}
                  </div>
                ))}
              </div>
              <div className="text-[10px] text-[var(--uf-text-muted)]">
                Darker cyan = higher observed trajectory point density (max {analytics.densityGrid.maxCount} pts/cell).
              </div>
            </div>

            {/* Turning Movement Distribution Bar Chart */}
            <div className="xl:col-span-7 space-y-2">
              <div className="text-xs font-medium text-[var(--uf-text-primary)]">
                Estimated Movement Distribution (Active Tracks)
              </div>
              <div className="h-48 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={turnChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                    <XAxis dataKey="movement" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                    <YAxis allowDecimals={false} stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                    <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                    <Bar dataKey="count" name="Tracks" fill={CHART_THEME.colors.cyan} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Individual Track Trail History Table */}
            <div className="xl:col-span-12">
              <DataTableContainer className="max-h-52 overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className={TABLE_HEAD_CLS}>
                      <th className={TABLE_TH_CLS}>Track ID</th>
                      <th className={TABLE_TH_CLS}>Class</th>
                      <th className={TABLE_TH_CLS}>Status</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Confidence</th>
                      <th className={TABLE_TH_CLS}>Direction</th>
                      <th className={TABLE_TH_CLS}>Est. Movement</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Path Pts</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Shift (px)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analytics.tracks.slice(0, 12).map((tr) => (
                      <tr key={tr.trackId} className={TABLE_TR_CLS}>
                        <td className={`${TABLE_TD_CLS} font-mono text-[var(--uf-accent-bright)]`}>{tr.trackId}</td>
                        <td className={`${TABLE_TD_CLS} capitalize`}>
                          {tr.rawLabel && tr.rawLabel !== tr.vehicleClass ? tr.rawLabel : tr.vehicleClass}
                        </td>
                        <td className={TABLE_TD_CLS}>
                          <StatusBadge
                            tone={
                              tr.isOccluded
                                ? 'warning'
                                : tr.trackState === 'confirmed'
                                  ? 'good'
                                  : 'neutral'
                            }
                          >
                            {tr.isOccluded ? 'Occluded' : tr.trackState}
                          </StatusBadge>
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                          {tr.trackConfidence}%
                        </td>
                        <td className={`${TABLE_TD_CLS} font-mono`}>{tr.direction}</td>
                        <td className={`${TABLE_TD_CLS} capitalize`}>
                          {tr.estimatedMovement === 'left_turn'
                            ? 'Left Turn'
                            : tr.estimatedMovement === 'right_turn'
                              ? 'Right Turn'
                              : tr.estimatedMovement === 'u_turn'
                                ? 'U-Turn'
                                : tr.estimatedMovement === 'unknown'
                                  ? 'Insufficient Hist.'
                                  : 'Straight'}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                          {tr.pointCount}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                          {tr.displacementPx}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableContainer>
            </div>
          </div>
        )}
      </div>
    </SectionCard>
  );
}
