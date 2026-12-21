import type { CardinalDirection, CongestionLevel } from '../types/traffic.ts';
import type {
  AnonymousVehicleTrack,
  CalibrationEvaluation,
  CameraCalibration,
  CvVehicleClass,
  LineCrossingEvent,
  MovementType,
  VirtualCountingLine,
} from './types.ts';

export const QUEUE_ESTIMATION_LIMITATION_NOTE =
  'Monocular queue count estimates vehicles moving slowly (<6 km/h calibrated or <1.8% frame-diagonal/sec uncalibrated) across >=2 frames; perspective foreshortening and occlusion can undercount distant queued vehicles.';

export const DEFAULT_COUNTING_LINES: VirtualCountingLine[] = [
  {
    id: 'line-primary',
    label: 'Primary Approach Line (ROI-1)',
    x1: 0.08,
    y1: 0.62,
    x2: 0.92,
    y2: 0.62,
    positiveDirection: 'N',
    negativeDirection: 'S',
  },
];

/**
 * Strictly validates camera pixel-to-meter calibration.
 * If calibration is disabled, missing, zero, negative, NaN, or physically implausible,
 * speed estimation MUST return null rather than a fabricated number.
 */
export function evaluateCameraCalibration(
  calibration: CameraCalibration | null | undefined,
): CalibrationEvaluation {
  if (!calibration || !calibration.enabled) {
    return {
      valid: false,
      metersPerPixel: null,
      reason: 'Uncalibrated camera — enable and enter a real ground reference distance (meters & pixels) to unlock speed estimation.',
    };
  }

  const { referenceMeters, referencePixels } = calibration;
  if (
    !Number.isFinite(referenceMeters) ||
    !Number.isFinite(referencePixels) ||
    referenceMeters <= 0 ||
    referencePixels < 10
  ) {
    return {
      valid: false,
      metersPerPixel: null,
      reason: 'Invalid calibration — referenceMeters must be > 0 and referencePixels must be >= 10 px.',
    };
  }

  const metersPerPixel = referenceMeters / referencePixels;
  // Sanity bounds for roadway cameras: 0.002 m/px (very close) to 0.6 m/px (high mast)
  if (metersPerPixel < 0.002 || metersPerPixel > 0.6) {
    return {
      valid: false,
      metersPerPixel: null,
      reason: `Calibration scale (${metersPerPixel.toFixed(4)} m/px) is outside plausible roadway range [0.002, 0.600] m/px.`,
    };
  }

  return {
    valid: true,
    metersPerPixel: Number(metersPerPixel.toFixed(5)),
    reason: `Calibrated (${referenceMeters}m / ${referencePixels}px = ${metersPerPixel.toFixed(4)} m/px; assumes planar road surface).`,
  };
}

function cross2d(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

/**
 * Checks whether movement segment P1->P2 strictly crosses counting line segment A->B.
 * Returns crossing orientation sign (+1 or -1) or 0 if no crossing occurred.
 */
export function detectSegmentCrossing(
  p1x: number,
  p1y: number,
  p2x: number,
  p2y: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): 1 | -1 | 0 {
  const lx = bx - ax;
  const ly = by - ay;
  const mx = p2x - p1x;
  const my = p2y - p1y;

  const denom = cross2d(mx, my, lx, ly);
  if (Math.abs(denom) < 1e-6) return 0; // parallel or stationary

  const d1 = cross2d(lx, ly, p1x - ax, p1y - ay);
  const d2 = cross2d(lx, ly, p2x - ax, p2y - ay);

  // Must move strictly from one side of the line to the other (or land on the line from one side)
  if ((d1 > 0 && d2 > 0) || (d1 < 0 && d2 < 0) || (d1 === 0 && d2 === 0)) {
    return 0;
  }

  // Compute parameter t along movement segment and u along counting line
  const apx = ax - p1x;
  const apy = ay - p1y;
  const t = cross2d(apx, apy, lx, ly) / denom;
  const u = cross2d(apx, apy, mx, my) / denom;

  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
    // Sign of d1 -> d2 crossing: moving from +side (below horizontal line in image Y) to -side (above) => +1
    return d1 >= 0 && d2 <= 0 ? 1 : -1;
  }

  return 0;
}

/**
 * Evaluates all active anonymous tracks against all configured virtual counting lines,
 * mutating `track.crossedLineIds` to guarantee each anonymous track is counted at most once per line.
 */
export function evaluateCountingLineCrossings(params: {
  tracks: AnonymousVehicleTrack[];
  lines: VirtualCountingLine[];
  frameWidth: number;
  frameHeight: number;
  videoTimestampSec: number;
  measuredAtIso: string;
}): LineCrossingEvent[] {
  const { tracks, lines, frameWidth, frameHeight, videoTimestampSec, measuredAtIso } = params;
  const events: LineCrossingEvent[] = [];

  for (const track of tracks) {
    if (track.missedFrames > 0 || track.history.length < 2) continue;
    const prev = track.history[track.history.length - 2];
    const curr = track.history[track.history.length - 1];

    for (const line of lines) {
      if (track.crossedLineIds.includes(line.id)) continue;

      const ax = line.x1 * frameWidth;
      const ay = line.y1 * frameHeight;
      const bx = line.x2 * frameWidth;
      const by = line.y2 * frameHeight;

      const sign = detectSegmentCrossing(prev.x, prev.y, curr.x, curr.y, ax, ay, bx, by);
      if (sign === 0) continue;

      track.crossedLineIds.push(line.id);
      const direction: CardinalDirection =
        sign > 0 ? line.positiveDirection : line.negativeDirection;

      events.push({
        trackId: track.trackId,
        lineId: line.id,
        lineLabel: line.label,
        vehicleClass: track.vehicleClass,
        rawLabel: track.rawLabel,
        direction,
        estimatedMovement: track.estimatedMovement ?? 'unknown',
        confidence: track.confidence,
        videoTimestampSec,
        measuredAtIso,
        estimatedSpeedKmh: track.estimatedSpeedKmh,
      });
    }
  }

  return events;
}

/**
 * Estimates queue count and congestion level from active visible tracks.
 */
export function estimateQueueAndCongestion(params: {
  tracks: AnonymousVehicleTrack[];
  calibratedAvgSpeedKmh: number | null;
}): { estimatedQueueCount: number; congestionLevel: CongestionLevel } {
  const visible = params.tracks.filter((t) => t.missedFrames === 0);
  const queued = visible.filter((t) => t.isQueued).length;

  if (queued >= 10 || (params.calibratedAvgSpeedKmh !== null && params.calibratedAvgSpeedKmh < 10 && visible.length >= 6)) {
    return { estimatedQueueCount: queued, congestionLevel: 'gridlock' };
  }
  if (queued >= 5 || visible.length >= 12) {
    return { estimatedQueueCount: queued, congestionLevel: 'heavy' };
  }
  if (queued >= 2 || visible.length >= 6) {
    return { estimatedQueueCount: queued, congestionLevel: 'moderate' };
  }
  return { estimatedQueueCount: queued, congestionLevel: 'free' };
}

/**
 * Computes average calibrated speed across currently tracked moving vehicles,
 * or strictly null if camera calibration is absent/invalid.
 */
export function computeCalibratedAverageSpeed(
  tracks: AnonymousVehicleTrack[],
  calibration: CalibrationEvaluation,
): number | null {
  if (!calibration.valid) return null;
  const speeds = tracks
    .filter((t) => t.missedFrames === 0 && t.ageFrames >= 2 && t.estimatedSpeedKmh !== null)
    .map((t) => t.estimatedSpeedKmh as number);
  if (speeds.length === 0) return null;
  const avg = speeds.reduce((s, v) => s + v, 0) / speeds.length;
  return Number(avg.toFixed(1));
}

export function createEmptyDirectionCounts(): Record<CardinalDirection, number> {
  return { N: 0, S: 0, E: 0, W: 0 };
}

export function createEmptyClassCounts(): Record<CvVehicleClass, number> {
  return { car: 0, motorcycle: 0, bus: 0, truck: 0, bicycle: 0 };
}

export function createEmptyDirectionClassCounts(): Record<
  CardinalDirection,
  Record<CvVehicleClass, number>
> {
  return {
    N: createEmptyClassCounts(),
    S: createEmptyClassCounts(),
    E: createEmptyClassCounts(),
    W: createEmptyClassCounts(),
  };
}

export function createEmptyMovementCounts(): Record<MovementType, number> {
  return {
    straight: 0,
    left_turn: 0,
    right_turn: 0,
    u_turn: 0,
    unknown: 0,
  };
}
