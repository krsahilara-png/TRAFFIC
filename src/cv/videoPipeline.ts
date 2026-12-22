import type { CardinalDirection } from '../types/traffic.ts';
import type {
  CameraCalibration,
  CvFrameTelemetry,
  CvVehicleClass,
  LineCrossingEvent,
  MovementType,
  VehicleDetection,
  VirtualCountingLine,
} from './types.ts';
import { AnonymousVehicleTracker } from './tracker.ts';
import {
  QUEUE_ESTIMATION_LIMITATION_NOTE,
  computeCalibratedAverageSpeed,
  createEmptyClassCounts,
  createEmptyDirectionClassCounts,
  createEmptyDirectionCounts,
  createEmptyMovementCounts,
  estimateQueueAndCongestion,
  evaluateCameraCalibration,
  evaluateCountingLineCrossings,
} from './trafficMetrics.ts';

export interface FrameDetectorInterface {
  detectFrame(
    imageData: { data: Uint8ClampedArray; width: number; height: number },
    confidenceThreshold?: number,
  ): Promise<{ detections: VehicleDetection[]; inferenceMs: number }>;
}

/**
 * Stateful frame-by-frame Computer Vision traffic processor.
 * Accepts any real detector implementation (OnnxYoloVehicleDetector in production, injected detector in unit tests).
 * Never fabricates detections when the detector throws or returns empty results.
 */
export class TrafficVideoProcessor {
  private readonly tracker = new AnonymousVehicleTracker();
  private frameIndex = 0;
  private totalDetections = 0;
  private totalCrossings = 0;
  private directionCounts: Record<CardinalDirection, number> = createEmptyDirectionCounts();
  private classCounts: Record<CvVehicleClass, number> = createEmptyClassCounts();
  private directionClassCounts: Record<CardinalDirection, Record<CvVehicleClass, number>> =
    createEmptyDirectionClassCounts();
  private movementCounts: Record<MovementType, number> = createEmptyMovementCounts();
  private recentCrossings: LineCrossingEvent[] = [];
  private fpsSamples: number[] = [];
  private confidenceSum = 0;
  private confidenceCount = 0;
  private maxQueueCount = 0;
  private firstVideoTimestampSec: number | null = null;

  public reset(): void {
    this.tracker.reset();
    this.frameIndex = 0;
    this.totalDetections = 0;
    this.totalCrossings = 0;
    this.directionCounts = createEmptyDirectionCounts();
    this.classCounts = createEmptyClassCounts();
    this.directionClassCounts = createEmptyDirectionClassCounts();
    this.movementCounts = createEmptyMovementCounts();
    this.recentCrossings = [];
    this.fpsSamples = [];
    this.confidenceSum = 0;
    this.confidenceCount = 0;
    this.maxQueueCount = 0;
    this.firstVideoTimestampSec = null;
  }

  public getAggregateStats() {
    const avgProcessingFps =
      this.fpsSamples.length > 0
        ? Number(
            (
              this.fpsSamples.reduce((a, b) => a + b, 0) / this.fpsSamples.length
            ).toFixed(1),
          )
        : 0;
    const meanConfidence =
      this.confidenceCount > 0
        ? Number((this.confidenceSum / this.confidenceCount).toFixed(3))
        : 0;

    return {
      processedFrames: this.frameIndex,
      totalDetections: this.totalDetections,
      avgProcessingFps,
      meanConfidence,
      totalCrossings: this.totalCrossings,
      directionCounts: { ...this.directionCounts },
      classCounts: { ...this.classCounts },
      directionClassCounts: {
        N: { ...this.directionClassCounts.N },
        S: { ...this.directionClassCounts.S },
        E: { ...this.directionClassCounts.E },
        W: { ...this.directionClassCounts.W },
      },
      movementCounts: { ...this.movementCounts },
      maxQueueCount: this.maxQueueCount,
      recentCrossings: [...this.recentCrossings],
    };
  }

  public async processFrame(params: {
    detector: FrameDetectorInterface;
    frame: { data: Uint8ClampedArray; width: number; height: number };
    videoTimestampSec: number;
    countingLines: VirtualCountingLine[];
    calibration: CameraCalibration;
    confidenceThreshold?: number;
    runInference?: () => Promise<{ detections: VehicleDetection[]; inferenceMs: number }>;
  }): Promise<CvFrameTelemetry> {
    const {
      detector,
      frame,
      videoTimestampSec,
      countingLines,
      calibration,
      confidenceThreshold = 0.35,
      runInference,
    } = params;

    const wallStart = performance.now();
    // Propagate detector errors authentically — never catch and fabricate synthetic boxes!
    const { detections, inferenceMs } = runInference
      ? await runInference()
      : await detector.detectFrame(frame, confidenceThreshold);

    const calibrationStatus = evaluateCameraCalibration(calibration);
    const measuredAtIso = new Date().toISOString();
    this.frameIndex += 1;

    if (this.firstVideoTimestampSec === null) {
      this.firstVideoTimestampSec = videoTimestampSec;
    }

    const activeTracks = this.tracker.update({
      detections,
      frameWidth: frame.width,
      frameHeight: frame.height,
      timestampSec: videoTimestampSec,
      calibration: calibrationStatus,
    });

    const newCrossings = evaluateCountingLineCrossings({
      tracks: activeTracks,
      lines: countingLines,
      frameWidth: frame.width,
      frameHeight: frame.height,
      videoTimestampSec,
      measuredAtIso,
    });

    for (const ev of newCrossings) {
      this.totalCrossings += 1;
      this.directionCounts[ev.direction] += 1;
      this.classCounts[ev.vehicleClass] += 1;
      this.directionClassCounts[ev.direction][ev.vehicleClass] += 1;
      const mv: MovementType = ev.estimatedMovement ?? 'unknown';
      this.movementCounts[mv] += 1;
      this.recentCrossings.unshift(ev);
    }
    if (this.recentCrossings.length > 40) {
      this.recentCrossings.length = 40;
    }

    for (const det of detections) {
      this.totalDetections += 1;
      this.confidenceSum += det.confidence;
      this.confidenceCount += 1;
    }

    const calibratedAvgSpeedKmh = computeCalibratedAverageSpeed(activeTracks, calibrationStatus);
    const { estimatedQueueCount, congestionLevel } = estimateQueueAndCongestion({
      tracks: activeTracks,
      calibratedAvgSpeedKmh,
    });

    if (estimatedQueueCount > this.maxQueueCount) {
      this.maxQueueCount = estimatedQueueCount;
    }

    const elapsedVideoSec = Math.max(
      1,
      videoTimestampSec - (this.firstVideoTimestampSec ?? 0),
    );
    const flowVehPerHr = Math.round((this.totalCrossings / elapsedVideoSec) * 3600);

    const totalWallMs = Math.max(1, performance.now() - wallStart);
    const processingFps = Number(Math.min(120, 1000 / Math.max(totalWallMs, inferenceMs, 1)).toFixed(1));
    this.fpsSamples.push(processingFps);
    if (this.fpsSamples.length > 60) this.fpsSamples.shift();

    const frameMeanConfidence =
      detections.length > 0
        ? Number(
            (detections.reduce((sum, d) => sum + d.confidence, 0) / detections.length).toFixed(3),
          )
        : this.confidenceCount > 0
          ? Number((this.confidenceSum / this.confidenceCount).toFixed(3))
          : 0;

    return {
      frameIndex: this.frameIndex,
      videoTimestampSec: Number(videoTimestampSec.toFixed(2)),
      measuredAtIso,
      processingFps,
      inferenceMs,
      detections,
      activeTracks: activeTracks.map((t) => ({
        ...t,
        history: [...t.history],
        crossedLineIds: [...t.crossedLineIds],
      })),
      newCrossings,
      totalCrossings: this.totalCrossings,
      directionCounts: { ...this.directionCounts },
      classCounts: { ...this.classCounts },
      directionClassCounts: {
        N: { ...this.directionClassCounts.N },
        S: { ...this.directionClassCounts.S },
        E: { ...this.directionClassCounts.E },
        W: { ...this.directionClassCounts.W },
      },
      movementCounts: { ...this.movementCounts },
      meanConfidence: frameMeanConfidence,
      calibratedAvgSpeedKmh,
      calibrationStatus,
      flowVehPerHr,
      estimatedQueueCount,
      congestionLevel,
      queueLimitationNote: QUEUE_ESTIMATION_LIMITATION_NOTE,
    };
  }
}
