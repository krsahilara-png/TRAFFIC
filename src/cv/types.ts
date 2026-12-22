import type { CardinalDirection, CongestionLevel } from '../types/traffic.ts';

/**
 * Road-vehicle classes supported by COCO-80 pretrained YOLOv8n.
 * Person/face classes are intentionally excluded to enforce privacy-by-design.
 */
export type CvVehicleClass = 'car' | 'motorcycle' | 'bus' | 'truck' | 'bicycle';

export interface BoundingBox {
  x: number; // left pixel in source video frame
  y: number; // top pixel in source video frame
  width: number;
  height: number;
}

export type MovementType = 'straight' | 'left_turn' | 'right_turn' | 'u_turn' | 'unknown';

export type TrackLifecycleState = 'tentative' | 'confirmed' | 'occluded' | 'expired';

export interface VehicleDetection {
  classId: number;
  vehicleClass: CvVehicleClass;
  rawLabel?: string;
  confidence: number; // [0, 1]
  bbox: BoundingBox;
  centroid: { x: number; y: number };
}

export interface VideoFileDescriptor {
  name: string;
  type: string;
  sizeBytes: number;
}

export interface VideoMetadata {
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  durationSeconds: number;
  width: number;
  height: number;
}

export type VideoValidationResult =
  | { ok: true }
  | { ok: false; code: 'INVALID_FORMAT' | 'EMPTY_FILE' | 'FILE_TOO_LARGE' | 'INVALID_DURATION' | 'INVALID_RESOLUTION'; error: string };

export interface CameraCalibration {
  enabled: boolean;
  /** Real-world ground distance in meters between two reference points on the road plane. */
  referenceMeters: number;
  /** Corresponding image-plane pixel distance in the source video resolution. */
  referencePixels: number;
  /** Optional homography note (e.g., lane width = 3.5m). */
  notes?: string;
}

export interface CalibrationEvaluation {
  valid: boolean;
  metersPerPixel: number | null;
  reason: string;
}

export interface VirtualCountingLine {
  id: string;
  label: string;
  /** Normalized [0..1] start/end endpoints relative to video width & height. */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Direction attributed when cross-product crossing sign is positive (left-to-right / bottom-to-top). */
  positiveDirection: CardinalDirection;
  /** Direction attributed when cross-product crossing sign is negative. */
  negativeDirection: CardinalDirection;
  /** Optional human-readable road approach assigned in Camera Calibration Wizard. */
  approachName?: string;
  /** Optional primary approach direction associated with this counting line. */
  approachDirection?: CardinalDirection;
}

export interface AnonymousVehicleTrack {
  /** Ephemeral anonymous tracking ID (e.g., "TRK-001"). Never tied to PII/ANPR. */
  trackId: string;
  numericId: number;
  vehicleClass: CvVehicleClass;
  rawLabel?: string;
  confidence: number;
  /** Rolling mean detection confidence across matched observations. */
  trackConfidence?: number;
  /** Track lifecycle stage (tentative -> confirmed -> occluded -> expired). */
  trackState?: TrackLifecycleState;
  bbox: BoundingBox;
  centroid: { x: number; y: number };
  /** Recent centroid history in source video pixel coordinates. */
  history: Array<{ x: number; y: number; timestampSec: number }>;
  /** Smoothed image-plane velocity in pixels/second. */
  vxPxPerSec: number;
  vyPxPerSec: number;
  /** Cardinal movement direction inferred from trajectory displacement. */
  direction: CardinalDirection | 'STATIONARY';
  /** Geometry-estimated turning movement (clearly marked non-verified). */
  estimatedMovement?: MovementType;
  /** Calibrated speed in km/h, or null whenever valid camera calibration is absent. */
  estimatedSpeedKmh: number | null;
  /** Consecutive processed frames in which this track has been observed. */
  ageFrames: number;
  /** Consecutive processed frames missed before track retirement. */
  missedFrames: number;
  /** Consecutive low-motion frames used for queue detection. */
  stationaryFrames: number;
  /** Whether the track is currently classified as queued/stopped. */
  isQueued: boolean;
  /** Line IDs already crossed by this anonymous track (prevents double-counting). */
  crossedLineIds: string[];
}

export interface LineCrossingEvent {
  trackId: string;
  lineId: string;
  lineLabel: string;
  vehicleClass: CvVehicleClass;
  rawLabel?: string;
  direction: CardinalDirection;
  estimatedMovement?: MovementType;
  confidence: number;
  videoTimestampSec: number;
  measuredAtIso: string;
  estimatedSpeedKmh: number | null;
}

export interface CvModelInfo {
  id: string;
  name: string;
  profileId?: string;
  runtime: 'onnxruntime-web';
  executionProvider: 'webgpu' | 'wasm' | 'unloaded';
  weightsUrl: string;
  inputSize: number;
  supportedClasses: CvVehicleClass[];
  supportsAutoRickshaw?: boolean;
  privacyGuarantee: string;
  limitations: string[];
  /** Measured ONNX Runtime Web session initialization latency (ms). */
  initMs?: number;
}

export type CvModelLoadState =
  | { status: 'idle' }
  | { status: 'loading'; progressPct: number; detail: string }
  | { status: 'ready'; info: CvModelInfo }
  | { status: 'error'; error: string };

export interface CvFrameTelemetry {
  frameIndex: number;
  videoTimestampSec: number;
  measuredAtIso: string;
  processingFps: number;
  inferenceMs: number;
  detections: VehicleDetection[];
  activeTracks: AnonymousVehicleTrack[];
  newCrossings: LineCrossingEvent[];
  totalCrossings: number;
  directionCounts: Record<CardinalDirection, number>;
  classCounts: Record<CvVehicleClass, number>;
  /** Cross-tabulated vehicle class counts per cardinal direction (additive). */
  directionClassCounts?: Record<CardinalDirection, Record<CvVehicleClass, number>>;
  /** Estimated trajectory movement counts (straight / left / right / u-turn / unknown). */
  movementCounts?: Record<MovementType, number>;
  meanConfidence: number;
  calibratedAvgSpeedKmh: number | null;
  calibrationStatus: CalibrationEvaluation;
  flowVehPerHr: number;
  estimatedQueueCount: number;
  congestionLevel: CongestionLevel;
  queueLimitationNote: string;
}

export interface CvSessionSummaryPayload {
  intersectionId: string;
  videoFileName: string;
  videoMimeType: string;
  videoFileSizeBytes: number;
  videoDurationSec: number;
  videoWidth: number;
  videoHeight: number;
  modelName: string;
  executionProvider: string;
  processedFrames: number;
  avgProcessingFps: number;
  meanConfidence: number;
  totalCrossings: number;
  directionCounts: Record<CardinalDirection, number>;
  classCounts: Record<CvVehicleClass, number>;
  calibrated: boolean;
  calibratedAvgSpeedKmh: number | null;
  maxQueueCount: number;
  congestionLevel: CongestionLevel;
  measuredAtIso: string;
}

export interface CvAnalysisSessionRecord extends CvSessionSummaryPayload {
  id: number;
  createdAt: string;
}

export interface IntersectionCvTelemetry {
  intersectionId: string;
  sourceModel: string;
  videoFileName: string;
  directionCounts: Record<CardinalDirection, number>;
  totalCrossings: number;
  estimatedQueueCount: number;
  congestionLevel: CongestionLevel;
  meanConfidence: number;
  calibrated: boolean;
  calibratedAvgSpeedKmh: number | null;
  measuredAtIso: string;
  dataSource: 'REAL_CV_INFERENCE';
}
