import type { CardinalDirection } from '../types/traffic.ts';
import type {
  AnonymousVehicleTrack,
  LineCrossingEvent,
  MovementType,
  TrackLifecycleState,
} from './types.ts';

export interface TrackTrajectorySummary {
  trackId: string;
  vehicleClass: string;
  rawLabel: string | null;
  trackState: TrackLifecycleState;
  trackConfidence: number;
  direction: CardinalDirection | 'STATIONARY';
  estimatedMovement: MovementType;
  pointCount: number;
  displacementPx: number;
  isOccluded: boolean;
  isQueued: boolean;
  points: Array<{ x: number; y: number }>;
}

export interface TrajectoryDensityCell {
  row: number;
  col: number;
  count: number;
  intensity: number; // 0..1 normalized to max bin
}

export interface TrajectoryAnalytics {
  totalActiveTracks: number;
  confirmedTracks: number;
  occludedTracks: number;
  movementCounts: Record<MovementType, number>;
  junctionMovementByDirection: Record<CardinalDirection, Record<MovementType, number>>;
  tracks: TrackTrajectorySummary[];
  densityGrid: {
    rows: number;
    cols: number;
    maxCount: number;
    cells: TrajectoryDensityCell[];
  };
  calibrationSupportsTurnEstimate: boolean;
  disclaimer: string;
}

const GRID_COLS = 8;
const GRID_ROWS = 6;

function emptyMoveMap(): Record<MovementType, number> {
  return { straight: 0, left_turn: 0, right_turn: 0, u_turn: 0, unknown: 0 };
}

/**
 * Computes genuine single-camera trajectory analytics strictly from active anonymous tracks
 * and recorded line-crossing events. Never invents tracks or claims cross-camera re-identification.
 */
export function buildTrajectoryAnalytics(params: {
  tracks: AnonymousVehicleTrack[];
  recentCrossings: LineCrossingEvent[];
  frameWidth: number;
  frameHeight: number;
  calibrated: boolean;
}): TrajectoryAnalytics {
  const { tracks, recentCrossings, frameWidth, frameHeight, calibrated } = params;
  const safeW = Math.max(1, frameWidth);
  const safeH = Math.max(1, frameHeight);

  const movementCounts = emptyMoveMap();
  const junctionMovementByDirection: Record<CardinalDirection, Record<MovementType, number>> = {
    N: emptyMoveMap(),
    S: emptyMoveMap(),
    E: emptyMoveMap(),
    W: emptyMoveMap(),
  };

  for (const ev of recentCrossings) {
    const mv: MovementType = ev.estimatedMovement ?? 'unknown';
    junctionMovementByDirection[ev.direction][mv] += 1;
  }

  const bins = new Array<number>(GRID_ROWS * GRID_COLS).fill(0);
  const summaries: TrackTrajectorySummary[] = [];
  let confirmedTracks = 0;
  let occludedTracks = 0;

  for (const tr of tracks) {
    const state = tr.trackState ?? (tr.missedFrames > 0 ? 'occluded' : tr.ageFrames >= 2 ? 'confirmed' : 'tentative');
    if (state === 'confirmed') confirmedTracks += 1;
    if (state === 'occluded' || tr.missedFrames > 0) occludedTracks += 1;

    const mv: MovementType = tr.estimatedMovement ?? 'unknown';
    movementCounts[mv] += 1;

    let displacementPx = 0;
    if (tr.history.length >= 2) {
      const start = tr.history[0];
      const end = tr.history[tr.history.length - 1];
      displacementPx = Number(Math.hypot(end.x - start.x, end.y - start.y).toFixed(1));
    }

    for (const pt of tr.history) {
      const col = Math.max(0, Math.min(GRID_COLS - 1, Math.floor((pt.x / safeW) * GRID_COLS)));
      const row = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor((pt.y / safeH) * GRID_ROWS)));
      bins[row * GRID_COLS + col] += 1;
    }

    summaries.push({
      trackId: tr.trackId,
      vehicleClass: tr.vehicleClass,
      rawLabel: tr.rawLabel ?? null,
      trackState: state,
      trackConfidence: Number(((tr.trackConfidence ?? tr.confidence) * 100).toFixed(0)),
      direction: tr.direction,
      estimatedMovement: mv,
      pointCount: tr.history.length,
      displacementPx,
      isOccluded: tr.missedFrames > 0,
      isQueued: tr.isQueued,
      points: tr.history.slice(-16).map((p) => ({
        x: Math.max(0, Math.min(1, Number((p.x / safeW).toFixed(3)))),
        y: Math.max(0, Math.min(1, Number((p.y / safeH).toFixed(3)))),
      })),
    });
  }

  const maxCount = bins.reduce((m, v) => (v > m ? v : m), 0);
  const cells: TrajectoryDensityCell[] = [];
  for (let row = 0; row < GRID_ROWS; row++) {
    for (let col = 0; col < GRID_COLS; col++) {
      const count = bins[row * GRID_COLS + col];
      cells.push({
        row,
        col,
        count,
        intensity: maxCount > 0 ? Number((count / maxCount).toFixed(3)) : 0,
      });
    }
  }

  summaries.sort((a, b) => b.pointCount - a.pointCount || b.displacementPx - a.displacementPx);

  return {
    totalActiveTracks: tracks.length,
    confirmedTracks,
    occludedTracks,
    movementCounts,
    junctionMovementByDirection,
    tracks: summaries.slice(0, 20),
    densityGrid: {
      rows: GRID_ROWS,
      cols: GRID_COLS,
      maxCount,
      cells,
    },
    calibrationSupportsTurnEstimate: calibrated,
    disclaimer: calibrated
      ? 'Turning movements are 2D image-plane heading-delta estimates within this single camera view — NO cross-camera vehicle identity tracking.'
      : 'Camera is uncalibrated — turning movements are rough 2D image-plane estimates within this single-camera view only (NO cross-camera identity tracking). Enable calibration for improved roadway geometry.',
  };
}
