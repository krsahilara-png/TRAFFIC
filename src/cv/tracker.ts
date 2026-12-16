import type { CardinalDirection } from '../types/traffic.ts';
import type {
  AnonymousVehicleTrack,
  BoundingBox,
  CalibrationEvaluation,
  VehicleDetection,
} from './types.ts';
import { computeBoxIoU } from './yoloDetector.ts';

export interface TrackerConfig {
  /** Minimum IoU to associate detection with predicted track box. */
  minIoU: number;
  /** Maximum normalized centroid distance (fraction of frame diagonal) for fallback matching. */
  maxCentroidDistanceRatio: number;
  /** Frames a track can be missed before being retired. */
  maxMissedFrames: number;
  /** Max centroid history points stored per track. */
  maxHistoryLength: number;
}

const DEFAULT_TRACKER_CONFIG: TrackerConfig = {
  minIoU: 0.22,
  maxCentroidDistanceRatio: 0.14,
  maxMissedFrames: 6,
  maxHistoryLength: 24,
};

/**
 * Classifies movement direction from image-plane velocity vector (vx, vy).
 * Standard image coordinates: +x = East (right), -x = West (left), -y = North (up), +y = South (down).
 */
export function classifyMovementDirection(
  vxPxPerSec: number,
  vyPxPerSec: number,
  minSpeedPxPerSec = 6,
): CardinalDirection | 'STATIONARY' {
  const speed = Math.hypot(vxPxPerSec, vyPxPerSec);
  if (speed < minSpeedPxPerSec) return 'STATIONARY';
  if (Math.abs(vyPxPerSec) >= Math.abs(vxPxPerSec)) {
    return vyPxPerSec < 0 ? 'N' : 'S';
  }
  return vxPxPerSec >= 0 ? 'E' : 'W';
}

/**
 * Privacy-preserving anonymous multi-object vehicle tracker.
 * Uses constant-velocity prediction + IoU/centroid association to maintain ephemeral IDs across frames.
 */
export class AnonymousVehicleTracker {
  private readonly cfg: TrackerConfig;
  private nextId = 1;
  private tracks: AnonymousVehicleTrack[] = [];
  private lastTimestampSec: number | null = null;

  constructor(config: Partial<TrackerConfig> = {}) {
    this.cfg = { ...DEFAULT_TRACKER_CONFIG, ...config };
  }

  public reset(): void {
    this.nextId = 1;
    this.tracks = [];
    this.lastTimestampSec = null;
  }

  public getActiveTracks(): AnonymousVehicleTrack[] {
    return this.tracks;
  }

  public update(params: {
    detections: VehicleDetection[];
    frameWidth: number;
    frameHeight: number;
    timestampSec: number;
    calibration: CalibrationEvaluation;
  }): AnonymousVehicleTrack[] {
    const { detections, frameWidth, frameHeight, timestampSec, calibration } = params;
    const frameDiag = Math.max(1, Math.hypot(frameWidth, frameHeight));
    const maxCentroidDist = frameDiag * this.cfg.maxCentroidDistanceRatio;

    const rawDt =
      this.lastTimestampSec !== null ? timestampSec - this.lastTimestampSec : 0.2;
    const dtSec = rawDt > 0.005 && rawDt < 5.0 ? rawDt : 0.2;
    this.lastTimestampSec = timestampSec;

    // 1. Predict next bounding box positions via constant-velocity model
    const predictedBoxes = new Map<number, { bbox: BoundingBox; cx: number; cy: number }>();
    for (const tr of this.tracks) {
      const dx = tr.vxPxPerSec * dtSec;
      const dy = tr.vyPxPerSec * dtSec;
      const predBox: BoundingBox = {
        x: tr.bbox.x + dx,
        y: tr.bbox.y + dy,
        width: tr.bbox.width,
        height: tr.bbox.height,
      };
      predictedBoxes.set(tr.numericId, {
        bbox: predBox,
        cx: tr.centroid.x + dx,
        cy: tr.centroid.y + dy,
      });
    }

    // 2. Score candidate (track, detection) pairs using IoU + centroid proximity
    interface MatchCandidate {
      trackIdx: number;
      detIdx: number;
      score: number;
    }

    const candidates: MatchCandidate[] = [];
    for (let tIdx = 0; tIdx < this.tracks.length; tIdx++) {
      const tr = this.tracks[tIdx];
      const pred = predictedBoxes.get(tr.numericId)!;
      for (let dIdx = 0; dIdx < detections.length; dIdx++) {
        const det = detections[dIdx];
        const iou = computeBoxIoU(pred.bbox, det.bbox);
        const dist = Math.hypot(pred.cx - det.centroid.x, pred.cy - det.centroid.y);
        if (iou >= this.cfg.minIoU || dist <= maxCentroidDist) {
          const distScore = Math.max(0, 1 - dist / maxCentroidDist);
          const classBonus = tr.vehicleClass === det.vehicleClass ? 0.12 : 0;
          const score = iou * 0.72 + distScore * 0.28 + classBonus;
          candidates.push({ trackIdx: tIdx, detIdx: dIdx, score });
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);

    const matchedTracks = new Set<number>();
    const matchedDets = new Set<number>();
    const updatedTracks: AnonymousVehicleTrack[] = [];

    for (const cand of candidates) {
      if (matchedTracks.has(cand.trackIdx) || matchedDets.has(cand.detIdx)) continue;
      matchedTracks.add(cand.trackIdx);
      matchedDets.add(cand.detIdx);

      const tr = this.tracks[cand.trackIdx];
      const det = detections[cand.detIdx];

      const instVx = (det.centroid.x - tr.centroid.x) / dtSec;
      const instVy = (det.centroid.y - tr.centroid.y) / dtSec;
      // Exponential smoothing prevents jitter from bounding-box noise
      const alpha = tr.ageFrames <= 1 ? 0.85 : 0.45;
      const vx = tr.vxPxPerSec * (1 - alpha) + instVx * alpha;
      const vy = tr.vyPxPerSec * (1 - alpha) + instVy * alpha;

      const speedPxPerSec = Math.hypot(vx, vy);
      const estimatedSpeedKmh =
        calibration.valid && calibration.metersPerPixel !== null
          ? Number((speedPxPerSec * calibration.metersPerPixel * 3.6).toFixed(1))
          : null;

      const lowMotion =
        estimatedSpeedKmh !== null
          ? estimatedSpeedKmh < 6.0
          : speedPxPerSec < frameDiag * 0.018;

      const stationaryFrames = lowMotion ? tr.stationaryFrames + 1 : 0;
      const direction = classifyMovementDirection(vx, vy, Math.max(4, frameDiag * 0.008));

      const history = [
        ...tr.history,
        { x: det.centroid.x, y: det.centroid.y, timestampSec },
      ].slice(-this.cfg.maxHistoryLength);

      updatedTracks.push({
        ...tr,
        vehicleClass: det.confidence >= tr.confidence - 0.1 ? det.vehicleClass : tr.vehicleClass,
        confidence: det.confidence,
        bbox: det.bbox,
        centroid: det.centroid,
        history,
        vxPxPerSec: Number(vx.toFixed(2)),
        vyPxPerSec: Number(vy.toFixed(2)),
        direction,
        estimatedSpeedKmh,
        ageFrames: tr.ageFrames + 1,
        missedFrames: 0,
        stationaryFrames,
        isQueued: stationaryFrames >= 2,
      });
    }

    // 3. Retain briefly occluded unmatched tracks up to maxMissedFrames
    for (let tIdx = 0; tIdx < this.tracks.length; tIdx++) {
      if (matchedTracks.has(tIdx)) continue;
      const tr = this.tracks[tIdx];
      const missed = tr.missedFrames + 1;
      if (missed <= this.cfg.maxMissedFrames) {
        const pred = predictedBoxes.get(tr.numericId)!;
        updatedTracks.push({
          ...tr,
          bbox: pred.bbox,
          centroid: { x: pred.cx, y: pred.cy },
          missedFrames: missed,
        });
      }
    }

    // 4. Spawn new anonymous tracks for unmatched detections
    for (let dIdx = 0; dIdx < detections.length; dIdx++) {
      if (matchedDets.has(dIdx)) continue;
      const det = detections[dIdx];
      const numericId = this.nextId++;
      updatedTracks.push({
        trackId: `TRK-${String(numericId).padStart(3, '0')}`,
        numericId,
        vehicleClass: det.vehicleClass,
        confidence: det.confidence,
        bbox: det.bbox,
        centroid: det.centroid,
        history: [{ x: det.centroid.x, y: det.centroid.y, timestampSec }],
        vxPxPerSec: 0,
        vyPxPerSec: 0,
        direction: 'STATIONARY',
        estimatedSpeedKmh: null,
        ageFrames: 1,
        missedFrames: 0,
        stationaryFrames: 0,
        isQueued: false,
        crossedLineIds: [],
      });
    }

    this.tracks = updatedTracks;
    return this.tracks;
  }
}
