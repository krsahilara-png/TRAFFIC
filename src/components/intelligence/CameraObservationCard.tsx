import { RotateCcw } from 'lucide-react';
import {
  evaluateCameraObservationFreshness,
  formatVehicleClassBreakdown,
  classifyTrafficColorFromCamera,
  isObservationSufficientForColor,
  type CanonicalCameraObservation,
} from '../../intelligence/sharedTrafficObservation.ts';
import { StatusBadge } from '../ui/ControlRoomPrimitives.tsx';

interface CameraObservationCardProps {
  observation: CanonicalCameraObservation;
  junctionName: string;
  mappedSegmentNames?: string[];
  compact?: boolean;
  nowMs?: number;
  onResetDemo?: () => void;
}

function formatObservedTime(iso: string | null): string {
  if (!iso) return 'Unavailable';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unavailable';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function CameraObservationCard({
  observation,
  junctionName,
  mappedSegmentNames = [],
  compact = false,
  nowMs,
  onResetDemo,
}: CameraObservationCardProps) {
  const freshness = evaluateCameraObservationFreshness(observation, { nowMs });
  const trafficColor = classifyTrafficColorFromCamera(observation, { nowMs });
  const sufficiency = isObservationSufficientForColor(observation);
  const classes = formatVehicleClassBreakdown(observation);

  return (
    <div
      className="rounded-lg border bg-[var(--uf-card)] p-3 space-y-2.5 text-xs"
      style={{ borderColor: trafficColor.borderHex }}
    >
      {!sufficiency.sufficient && (
        <div className="rounded bg-[#F1F5F9] border border-[#CBD5E1] px-2.5 py-1.5 text-[11px] text-[#475569]">
          {sufficiency.reason}
        </div>
      )}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className="inline-block w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: trafficColor.hex }}
              aria-hidden="true"
            />
            <span className="font-semibold text-[var(--uf-text-primary)]">
              {junctionName} · Camera Data
            </span>
          </div>
          <div className="text-[11px] text-[var(--uf-text-secondary)] mt-0.5 truncate">
            {observation.videoFileName ?? 'Uploaded video session'} ·{' '}
            {observation.videoSourceKind === 'browser_webcam' ? 'Local webcam' : 'Uploaded video (not live CCTV)'}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <StatusBadge
            tone={
              freshness.isFresh
                ? 'good'
                : freshness.isStale
                  ? 'warning'
                  : 'neutral'
            }
          >
            {freshness.sourceBadge}
          </StatusBadge>
          {!observation.calibrated && (
            <StatusBadge tone="neutral">UNCALIBRATED</StatusBadge>
          )}
        </div>
      </div>

      {/* Key metrics row */}
      <div className="grid grid-cols-3 gap-2 tabular-nums">
        <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2">
          <div className="text-[10px] text-[var(--uf-text-muted)]">Traffic Status</div>
          <div
            className="font-semibold text-xs mt-0.5"
            style={{ color: trafficColor.textHex }}
          >
            {trafficColor.shortLabel}
          </div>
        </div>
        <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2">
          <div className="text-[10px] text-[var(--uf-text-muted)]">Crossings</div>
          <div className="font-mono font-semibold text-sm text-[var(--uf-text-primary)] mt-0.5">
            {observation.totalCrossings}
          </div>
        </div>
        <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2">
          <div className="text-[10px] text-[var(--uf-text-muted)]">In Frame</div>
          <div className="font-mono font-semibold text-sm text-[var(--uf-text-primary)] mt-0.5">
            {observation.activeTrackedVehicleCount}
          </div>
        </div>
      </div>

      {/* Direction-wise counts */}
      <div className="space-y-1">
        <div className="text-[10.5px] font-medium text-[var(--uf-text-secondary)]">
          Direction-Wise Vehicle Counts
        </div>
        <div className="grid grid-cols-4 gap-1.5 font-mono text-[11px] tabular-nums text-center">
          {(['N', 'S', 'E', 'W'] as const).map((dir) => (
            <div
              key={dir}
              className="rounded border border-[var(--uf-border)] bg-[var(--uf-bg)] py-1"
            >
              <span className="text-[var(--uf-text-muted)]">{dir}: </span>
              <strong className="text-[var(--uf-text-primary)]">
                {observation.directionCounts[dir] ?? 0}
              </strong>
            </div>
          ))}
        </div>
      </div>

      {/* Vehicle class breakdown */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[10.5px] text-[var(--uf-text-secondary)]">
          <span className="font-medium">Vehicle Classes</span>
          <span className="font-mono text-[10px] text-[var(--uf-text-muted)]">
            {observation.activeProfileId}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5 font-mono text-[10.5px] tabular-nums">
          {classes.map((cls) => (
            <span
              key={cls.key}
              className="rounded border border-[var(--uf-border)] bg-[var(--uf-bg)] px-2 py-0.5 text-[var(--uf-text-primary)]"
            >
              {cls.label}: <strong>{cls.count}</strong>
            </span>
          ))}
        </div>
      </div>

      {!compact && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-[var(--uf-text-secondary)] pt-0.5">
          <div>
            Queue est. (total):{' '}
            <strong className="font-mono text-[var(--uf-text-primary)]">
              {observation.estimatedQueueCount} veh
            </strong>
            {observation.estimatedQueueLengthMeters !== null
              ? ` (~${observation.estimatedQueueLengthMeters} m)`
              : ' (distance uncalibrated)'}
            <div className="text-[10px] text-[var(--uf-text-muted)]">
              Directional NS/EW queue: Unavailable (single-view camera)
            </div>
          </div>
          <div className="sm:text-right">
            Mean conf.:{' '}
            <strong className="font-mono text-[var(--uf-text-primary)]">
              {observation.meanConfidence !== null
                ? `${Math.round(observation.meanConfidence * 100)}%`
                : '—'}
            </strong>{' '}
            <span className="text-[10px] text-[var(--uf-text-muted)]">(not accuracy)</span>
          </div>
        </div>
      )}

      {mappedSegmentNames.length > 0 && (
        <div className="text-[10.5px] text-[var(--uf-text-secondary)]">
          Mapped road{mappedSegmentNames.length === 1 ? '' : 's'}:{' '}
          <span className="text-[var(--uf-text-primary)] font-medium">
            {mappedSegmentNames.join(', ')}
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--uf-border)]/70 text-[10.5px] text-[var(--uf-text-muted)]">
        <span className="font-mono tabular-nums break-all">
          Updated: {formatObservedTime(observation.measuredAtIso)}
          {freshness.ageSec !== null ? ` (${freshness.ageSec}s ago)` : ''}
          {observation.sessionId ? ` · Session ${observation.sessionId}` : ''}
        </span>
        {onResetDemo && (
          <button
            type="button"
            onClick={onResetDemo}
            className="inline-flex items-center gap-1 font-medium text-[var(--uf-text-secondary)] hover:text-[var(--uf-primary)] underline-offset-2 hover:underline"
          >
            <RotateCcw className="w-3 h-3" aria-hidden="true" />
            <span>Reset Demo</span>
          </button>
        )}
      </div>
    </div>
  );
}
