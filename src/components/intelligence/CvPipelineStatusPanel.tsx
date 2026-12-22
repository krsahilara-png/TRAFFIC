import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Loader2,
} from 'lucide-react';
import { SectionCard, StatusBadge } from '../ui/ControlRoomPrimitives.tsx';
import type { CvFrameTelemetry, VideoMetadata } from '../../cv/types.ts';
import type { CvPipelineUiStatus } from '../../cv/videoValidator.ts';
import type { FourWayJunctionIntelligence } from '../../intelligence/fourWayIntelligence.ts';

export type PipelineStageStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface PipelineStageState {
  id:
    | 'video_uploaded'
    | 'inference'
    | 'tracking'
    | 'line_crossing'
    | 'telemetry'
    | 'approach_demand'
    | 'signal_recommendation';
  label: string;
  status: PipelineStageStatus;
  lastUpdateIso: string | null;
  metric: string;
  errorDetail: string | null;
}

export type TelemetrySyncState = 'idle' | 'syncing' | 'applied' | 'fallback' | 'error';

export function computePipelineStages(params: {
  videoMeta: VideoMetadata | null;
  videoError: string | null;
  modelStatus: 'idle' | 'loading' | 'ready' | 'error';
  modelError: string | null;
  processingStatus: CvPipelineUiStatus;
  processingError: string | null;
  telemetry: CvFrameTelemetry | null;
  totalDetections: number;
  lastFrameAtIso: string | null;
  telemetrySyncState: TelemetrySyncState;
  lastTelemetrySeq: number | null;
  lastTelemetryAtIso: string | null;
  lastTelemetryMessage: string | null;
  lastTelemetryError: string | null;
  fourWayIntel: FourWayJunctionIntelligence | null;
}): PipelineStageState[] {
  const {
    videoMeta,
    videoError,
    modelStatus,
    modelError,
    processingStatus,
    processingError,
    telemetry,
    totalDetections,
    lastFrameAtIso,
    telemetrySyncState,
    lastTelemetrySeq,
    lastTelemetryAtIso,
    lastTelemetryMessage,
    lastTelemetryError,
    fourWayIntel,
  } = params;

  const hasValidVideo = Boolean(videoMeta && videoMeta.width > 0 && videoMeta.height > 0);
  const videoStatus: PipelineStageStatus = videoError
    ? 'failed'
    : hasValidVideo
      ? 'completed'
      : processingStatus === 'validating'
        ? 'running'
        : 'pending';

  const hasFrames = Boolean(telemetry && telemetry.frameIndex > 0);
  const inferenceStatus: PipelineStageStatus =
    modelStatus === 'error' || (processingStatus === 'error' && Boolean(processingError))
      ? 'failed'
      : processingStatus === 'processing' || modelStatus === 'loading'
        ? 'running'
        : hasFrames
          ? 'completed'
          : 'pending';

  const activeTrackCount = telemetry
    ? telemetry.activeTracks.filter((t) => t.missedFrames === 0).length
    : 0;
  const trackingStatus: PipelineStageStatus =
    processingStatus === 'error' && Boolean(processingError)
      ? 'failed'
      : processingStatus === 'processing' && hasFrames
        ? 'running'
        : hasFrames && (totalDetections > 0 || activeTrackCount > 0)
          ? 'completed'
          : 'pending';

  const crossingCount = telemetry?.totalCrossings ?? 0;
  const crossingStatus: PipelineStageStatus =
    crossingCount > 0
      ? processingStatus === 'processing'
        ? 'running'
        : 'completed'
      : processingStatus === 'processing' && hasFrames
        ? 'running'
        : 'pending';

  const telemetryStatus: PipelineStageStatus =
    telemetrySyncState === 'error'
      ? 'failed'
      : telemetrySyncState === 'syncing'
        ? 'running'
        : telemetrySyncState === 'applied' || telemetrySyncState === 'fallback'
          ? 'completed'
          : 'pending';

  const hasCvInDemand = Boolean(fourWayIntel?.hasActiveCvTelemetry);
  const demandStatus: PipelineStageStatus = hasCvInDemand
    ? 'completed'
    : telemetrySyncState === 'applied'
      ? 'running'
      : 'pending';

  const signalStatus: PipelineStageStatus =
    hasCvInDemand && fourWayIntel?.recommendation
      ? 'completed'
      : demandStatus === 'running'
        ? 'running'
        : 'pending';

  return [
    {
      id: 'video_uploaded',
      label: 'Video Uploaded',
      status: videoStatus,
      lastUpdateIso: hasValidVideo ? lastFrameAtIso : null,
      metric: hasValidVideo
        ? `${videoMeta!.width}×${videoMeta!.height} · ${videoMeta!.durationSeconds}s`
        : 'No video decoded',
      errorDetail: videoError,
    },
    {
      id: 'inference',
      label: 'Inference',
      status: inferenceStatus,
      lastUpdateIso: telemetry?.measuredAtIso ?? null,
      metric: hasFrames
        ? `${telemetry!.frameIndex} fr · ${telemetry!.processingFps} fps · ${telemetry!.inferenceMs}ms`
        : modelStatus === 'loading'
          ? 'Loading ONNX...'
          : modelStatus === 'ready'
            ? 'Model ready'
            : 'Model idle',
      errorDetail: modelError ?? (processingStatus === 'error' ? processingError : null),
    },
    {
      id: 'tracking',
      label: 'Tracking',
      status: trackingStatus,
      lastUpdateIso: hasFrames ? telemetry!.measuredAtIso : null,
      metric: hasFrames
        ? `${activeTrackCount} active · ${totalDetections} dets`
        : 'Awaiting frames',
      errorDetail: null,
    },
    {
      id: 'line_crossing',
      label: 'Line Crossing',
      status: crossingStatus,
      lastUpdateIso: hasFrames ? telemetry!.measuredAtIso : null,
      metric: `${crossingCount} crossing${crossingCount === 1 ? '' : 's'}`,
      errorDetail: null,
    },
    {
      id: 'telemetry',
      label: 'Telemetry',
      status: telemetryStatus,
      lastUpdateIso: lastTelemetryAtIso,
      metric:
        telemetrySyncState === 'applied'
          ? `seq #${lastTelemetrySeq ?? '—'} · applied`
          : telemetrySyncState === 'fallback'
            ? `seq #${lastTelemetrySeq ?? '—'} · fallback`
            : telemetrySyncState === 'syncing'
              ? 'Posting /api/cv/telemetry'
              : 'Not sent yet',
      errorDetail:
        telemetrySyncState === 'error'
          ? lastTelemetryError
          : telemetrySyncState === 'fallback'
            ? lastTelemetryMessage
            : null,
    },
    {
      id: 'approach_demand',
      label: 'Approach Demand',
      status: demandStatus,
      lastUpdateIso: hasCvInDemand ? lastTelemetryAtIso : null,
      metric: hasCvInDemand && fourWayIntel
        ? `N:${fourWayIntel.approaches.N.demandScore} S:${fourWayIntel.approaches.S.demandScore} E:${fourWayIntel.approaches.E.demandScore} W:${fourWayIntel.approaches.W.demandScore}`
        : 'Simulation baseline',
      errorDetail: null,
    },
    {
      id: 'signal_recommendation',
      label: 'Signal Rec.',
      status: signalStatus,
      lastUpdateIso: hasCvInDemand ? lastTelemetryAtIso : null,
      metric:
        hasCvInDemand && fourWayIntel
          ? `${fourWayIntel.recommendation.recommendedApproach} · ${fourWayIntel.recommendation.recommendedGreenSec}s`
          : 'Awaiting CV push',
      errorDetail: null,
    },
  ];
}

function formatClock(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', { hour12: false });
}

function stageTone(status: PipelineStageStatus): 'good' | 'info' | 'critical' | 'neutral' {
  if (status === 'completed') return 'good';
  if (status === 'running') return 'info';
  if (status === 'failed') return 'critical';
  return 'neutral';
}

function StageIcon({ status }: { status: PipelineStageStatus }) {
  if (status === 'completed') return <CheckCircle2 className="w-3.5 h-3.5 text-[var(--uf-good-fg)] shrink-0" />;
  if (status === 'running') return <Loader2 className="w-3.5 h-3.5 text-[var(--uf-accent-bright)] animate-spin shrink-0" />;
  if (status === 'failed') return <AlertTriangle className="w-3.5 h-3.5 text-[var(--uf-error-fg)] shrink-0" />;
  return <Clock className="w-3.5 h-3.5 text-[var(--uf-text-muted)] shrink-0" />;
}

export function CvPipelineStatusPanel({
  stages,
  autoStreamActive,
  dataSourceBadge,
}: {
  stages: PipelineStageState[];
  autoStreamActive: boolean;
  dataSourceBadge: string;
}) {
  const completedCount = stages.filter((s) => s.status === 'completed').length;

  return (
    <SectionCard
      title={
        <span className="flex items-center gap-2">
          <Activity className="w-4 h-4 text-[var(--uf-accent-bright)]" />
          <span>End-to-End Video ML Pipeline Status</span>
        </span>
      }
      subtitle="Stages transition strictly from real runtime execution — never marked completed before running."
      right={
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <StatusBadge tone={autoStreamActive ? 'good' : 'neutral'}>
            {autoStreamActive ? 'Auto-Stream ON' : 'Auto-Stream OFF'}
          </StatusBadge>
          <StatusBadge tone="info">{dataSourceBadge}</StatusBadge>
          <span className="font-mono tabular-nums text-[var(--uf-text-secondary)]">
            {completedCount}/{stages.length} complete
          </span>
        </div>
      }
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-2.5">
        {stages.map((stage, idx) => (
          <div key={stage.id} className="flex items-stretch gap-1.5 min-w-0">
            <div
              className={`flex-1 min-w-0 rounded-lg border p-2.5 flex flex-col justify-between gap-1.5 text-[11px] ${
                stage.status === 'completed'
                  ? 'border-[var(--uf-good-border)] bg-[var(--uf-good-bg)]'
                  : stage.status === 'running'
                    ? 'border-[var(--uf-accent-bright)]/45 bg-[var(--uf-raised)]'
                    : stage.status === 'failed'
                      ? 'border-[var(--uf-error-border)] bg-[var(--uf-error-bg)]'
                      : 'border-[var(--uf-border)] bg-[var(--uf-bg)]'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1 font-semibold text-[var(--uf-text-primary)] truncate">
                  <StageIcon status={stage.status} />
                  <span className="truncate">{stage.label}</span>
                </span>
              </div>
              <div className="flex items-center justify-between gap-1">
                <StatusBadge tone={stageTone(stage.status)}>{stage.status}</StatusBadge>
                <span className="font-mono text-[10px] text-[var(--uf-text-muted)]">
                  {formatClock(stage.lastUpdateIso)}
                </span>
              </div>
              <div className="font-mono text-[10px] text-[var(--uf-text-secondary)] truncate" title={stage.metric}>
                {stage.metric}
              </div>
              {stage.errorDetail && (
                <div
                  className="text-[10px] text-[var(--uf-error-fg)] leading-tight line-clamp-2"
                  title={stage.errorDetail}
                >
                  {stage.errorDetail}
                </div>
              )}
            </div>
            {idx < stages.length - 1 && (
              <div className="hidden xl:flex items-center text-[var(--uf-text-muted)] shrink-0">
                <ArrowRight className="w-3 h-3" />
              </div>
            )}
          </div>
        ))}
      </div>
    </SectionCard>
  );
}
