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
import { Lock, Shield } from 'lucide-react';
import {
  CHART_THEME,
  EmptyState,
  NoticeBanner,
  ProvenanceChip,
  SectionCard,
  StatusBadge,
} from '../ui/ControlRoomPrimitives.tsx';
import { buildFourWayJunctionIntelligence } from '../../intelligence/fourWayIntelligence.ts';
import type {
  BhopalNetworkGraph,
  CardinalDirection,
  SimulationSnapshot,
} from '../../types/traffic.ts';
import type { CvVehicleClass } from '../../cv/types.ts';

interface FourWayJunctionPanelProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  intersectionId: string;
  customApproachNames?: Partial<Record<CardinalDirection, string>>;
  cvDirectionClassCounts?: Record<CardinalDirection, Record<CvVehicleClass, number>>;
}

function sourceToBadgeTone(src: string): 'good' | 'warning' | 'critical' | 'neutral' {
  if (src === 'UPLOADED_VIDEO' || src === 'MIXED') return 'good';
  if (src === 'STALE_DATA') return 'critical';
  return 'neutral';
}

export function FourWayJunctionPanel({
  network,
  snapshot,
  intersectionId,
  customApproachNames,
  cvDirectionClassCounts,
}: FourWayJunctionPanelProps) {
  const intel = useMemo(() => {
    if (!snapshot) return null;
    return buildFourWayJunctionIntelligence({
      network,
      snapshot,
      intersectionId,
      customApproachNames,
      cvDirectionClassCounts,
    });
  }, [network, snapshot, intersectionId, customApproachNames, cvDirectionClassCounts]);

  if (!snapshot || !intel) {
    return (
      <EmptyState
        title="Waiting for junction snapshot"
        description="Four-way North/South/East/West approach intelligence appears once the Bhopal simulation snapshot loads."
      />
    );
  }

  const dirs: CardinalDirection[] = ['N', 'S', 'E', 'W'];
  const chartData = dirs.map((d) => ({
    approach: `${d} (${intel.approaches[d].label.split(' ')[0]})`,
    DemandScore: intel.approaches[d].demandScore,
    DensityPct: intel.approaches[d].trafficDensityPct,
  }));

  const rec = intel.recommendation;

  return (
    <div className="space-y-4">
      <SectionCard
        title={`Four-Way Approach Intelligence — ${intel.intersectionName}`}
        subtitle="Independent North, South, East, and West traffic demand with explainable safety-bounded signal recommendation."
        right={
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge tone={sourceToBadgeTone(intel.overallDataSource)}>
              {intel.overallDataSource.replace(/_/g, ' ')}
            </StatusBadge>
            <ProvenanceChip kind="SIMULATED" labelOverride="15–55s Safe" />
          </div>
        }
      >
        <div className="space-y-4">
          <NoticeBanner tone="info">{intel.disclaimer}</NoticeBanner>

          {/* Explainable Adaptive Signal Recommendation Card */}
          <div className="rounded-xl border border-[var(--uf-accent-bright)]/45 bg-[var(--uf-bg)] p-4 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-[var(--uf-accent-bright)] shrink-0" />
                <span className="font-semibold text-[var(--uf-text-primary)]">
                  Recommended Next Phase: {rec.nextPhase}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={rec.spillbackRisk ? 'warning' : 'good'}>
                  {rec.recommendedApproach} Priority · {rec.recommendedGreenSec}s Green
                </StatusBadge>
                <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[var(--uf-warning-fg)]">
                  <Lock className="w-3 h-3" />
                  {rec.safetyLock}
                </span>
              </div>
            </div>
            <p className="text-[11px] text-[var(--uf-text-secondary)] leading-relaxed">
              {rec.reason}
            </p>
            <div className="flex flex-wrap items-center gap-4 text-[10px] font-mono text-[var(--uf-text-muted)]">
              <span>Current: {rec.currentAxis}:{rec.currentPhase}</span>
              <span>Clearance: {rec.clearanceConstraints}</span>
              <span>Confidence: {rec.confidencePct}%</span>
              <span>{rec.controlModeNote}</span>
            </div>
          </div>

          {/* 4 Independent Approach Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 text-xs">
            {dirs.map((d) => {
              const ap = intel.approaches[d];
              const isRec = rec.recommendedApproach === d;
              return (
                <div
                  key={d}
                  className={`rounded-xl border p-3.5 space-y-2 ${
                    isRec
                      ? 'bg-[var(--uf-raised)] border-[var(--uf-accent-bright)]/50'
                      : 'bg-[var(--uf-card)] border-[var(--uf-border)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--uf-text-primary)] truncate">
                      {ap.direction} · {ap.label}
                    </span>
                    <StatusBadge
                      tone={
                        ap.congestionLevel === 'gridlock'
                          ? 'critical'
                          : ap.congestionLevel === 'heavy' || ap.congestionLevel === 'moderate'
                            ? 'warning'
                            : 'good'
                      }
                    >
                      {ap.congestionLevel}
                    </StatusBadge>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums">
                    <div>
                      <span className="text-[var(--uf-text-muted)]">Count: </span>
                      <span>{ap.vehicleCount}</span>
                    </div>
                    <div>
                      <span className="text-[var(--uf-text-muted)]">Queue: </span>
                      <span>{ap.estimatedQueueLength}</span>
                    </div>
                    <div>
                      <span className="text-[var(--uf-text-muted)]">Density: </span>
                      <span>{ap.trafficDensityPct}%</span>
                    </div>
                    <div>
                      <span className="text-[var(--uf-text-muted)]">Arr/m: </span>
                      <span>{ap.arrivalRateVehPerMin}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-mono text-[var(--uf-text-muted)] pt-1 border-t border-[var(--uf-border)]/60">
                    <span>
                      Speed:{' '}
                      {ap.avgSpeedKmh !== null
                        ? `${ap.avgSpeedKmh} km/h (${ap.speedProvenance})`
                        : 'Uncalibrated'}
                    </span>
                    <span>Conf {ap.confidencePct}%</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-mono text-[var(--uf-text-muted)]">
                    <span>Src: {ap.dataSource}</span>
                    <span>
                      {ap.freshnessSec !== null ? `${ap.freshnessSec}s age` : 'sim'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Demand Comparison Bar Chart */}
          <div className="h-52 w-full min-w-0 pt-2">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                <XAxis dataKey="approach" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                <YAxis stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                <Bar
                  dataKey="DemandScore"
                  name="Demand Score"
                  fill={CHART_THEME.colors.cyan}
                  radius={[4, 4, 0, 0]}
                />
                <Bar
                  dataKey="DensityPct"
                  name="Density (%)"
                  fill={CHART_THEME.colors.amber}
                  radius={[4, 4, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
