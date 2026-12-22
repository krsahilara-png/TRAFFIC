import { useMemo } from 'react';
import { ArrowDown, ArrowRight, ArrowUp, ShieldAlert } from 'lucide-react';
import {
  EmptyState,
  NoticeBanner,
  ProvenanceChip,
  SectionCard,
  StatusBadge,
} from '../ui/ControlRoomPrimitives.tsx';
import { buildQueueSpillbackReport } from '../../intelligence/queueSpillback.ts';
import type {
  BhopalNetworkGraph,
  CardinalDirection,
  SimulationSnapshot,
} from '../../types/traffic.ts';

interface QueueSpillbackPanelProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  intersectionId: string;
  customApproachNames?: Partial<Record<CardinalDirection, string>>;
  calibratedMetersPerPixel?: number | null;
  previousQueues?: Partial<Record<CardinalDirection, number>> | null;
}

export function QueueSpillbackPanel({
  network,
  snapshot,
  intersectionId,
  customApproachNames,
  calibratedMetersPerPixel = null,
  previousQueues = null,
}: QueueSpillbackPanelProps) {
  const report = useMemo(() => {
    if (!snapshot) return null;
    return buildQueueSpillbackReport({
      network,
      snapshot,
      intersectionId,
      customApproachNames,
      calibratedMetersPerPixel,
      previousQueues,
    });
  }, [network, snapshot, intersectionId, customApproachNames, calibratedMetersPerPixel, previousQueues]);

  if (!report) {
    return (
      <EmptyState
        title="Queue analysis awaiting snapshot"
        description="Approach-level queue length and spillback risk appear once junction data is loaded."
      />
    );
  }

  const dirs: CardinalDirection[] = ['N', 'S', 'E', 'W'];
  const riskTone = (r: 'low' | 'medium' | 'high') =>
    r === 'high' ? 'critical' : r === 'medium' ? 'warning' : 'good';

  return (
    <SectionCard
      title={
        <span className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-[var(--uf-warning-fg)]" />
          <span>Queue Length &amp; Spillback Risk — {report.intersectionName}</span>
        </span>
      }
      subtitle="Vehicle count and relative queue level per direction; physical metres shown only when calibrated."
      right={
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge tone={riskTone(report.overallSpillbackRisk)}>
            Spillback: {report.overallSpillbackRisk}
          </StatusBadge>
          <ProvenanceChip
            kind={report.calibratedGeometryAvailable ? 'CAMERA' : 'SIMULATED'}
            labelOverride={report.calibratedGeometryAvailable ? 'Calibrated Geom.' : 'Count / Level Only'}
          />
        </div>
      }
    >
      <div className="space-y-3.5 text-xs">
        <NoticeBanner tone={report.calibratedGeometryAvailable ? 'info' : 'warning'}>
          {report.provenanceNote}
        </NoticeBanner>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {dirs.map((d) => {
            const q = report.approaches[d];
            return (
              <div
                key={d}
                className={`rounded-xl border p-3.5 space-y-2 ${
                  q.spillbackRisk === 'high'
                    ? 'border-[var(--uf-error-border)] bg-[var(--uf-error-bg)]'
                    : q.spillbackRisk === 'medium'
                      ? 'border-[var(--uf-warning-border)] bg-[var(--uf-warning-bg)]'
                      : 'border-[var(--uf-border)] bg-[var(--uf-card)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--uf-text-primary)] truncate">
                    {d} · {q.label}
                  </span>
                  <StatusBadge tone={riskTone(q.spillbackRisk)}>
                    {q.relativeQueueLevel}
                  </StatusBadge>
                </div>

                <div className="font-mono text-sm font-semibold text-[var(--uf-text-primary)] tabular-nums">
                  {q.queueLengthDisplay}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] font-mono text-[var(--uf-text-secondary)]">
                  <span>Density: {q.queueDensityPct}%</span>
                  <span className="inline-flex items-center gap-0.5">
                    {q.queueGrowthTrend === 'rising' ? (
                      <>
                        <ArrowUp className="w-3 h-3 text-[var(--uf-error-fg)]" />
                        <span>Rising</span>
                      </>
                    ) : q.queueGrowthTrend === 'falling' ? (
                      <>
                        <ArrowDown className="w-3 h-3 text-[var(--uf-good-fg)]" />
                        <span>Easing</span>
                      </>
                    ) : q.queueGrowthTrend === 'stable' ? (
                      <>
                        <ArrowRight className="w-3 h-3 text-[var(--uf-text-secondary)]" />
                        <span>Stable</span>
                      </>
                    ) : (
                      <span className="text-[var(--uf-text-muted)]">Baseline</span>
                    )}
                  </span>
                </div>

                <p className="text-[11px] text-[var(--uf-text-secondary)] leading-relaxed pt-1 border-t border-[var(--uf-border)]/60">
                  {q.signalImpactNote}
                </p>

                <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-mono text-[var(--uf-text-muted)]">
                  <span>Conf: {q.queueConfidencePct}%</span>
                  <span>{q.dataSource.replace(/_/g, ' ')}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </SectionCard>
  );
}
