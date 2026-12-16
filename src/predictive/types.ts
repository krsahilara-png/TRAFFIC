import type {
  BenchmarkSummary,
  CardinalDirection,
  CongestionLevel,
  SignalPhase,
} from '../types/traffic.ts';

/**
 * Authoritative control provenance for each Bhopal intersection.
 * Strictly separates live camera inference from simulation fallback and manual operator plans.
 */
export type ControlDataSource = 'REAL_CV_INFERENCE' | 'SIMULATION' | 'MANUAL';

export type CameraProcessingStatus =
  | 'active'
  | 'degraded'
  | 'disconnected'
  | 'inference_error'
  | 'stale'
  | 'idle';

export type TelemetryRejectionReason =
  | 'INVALID_INTERSECTION'
  | 'INVALID_SCHEMA'
  | 'DUPLICATE_TELEMETRY'
  | 'STALE_TELEMETRY'
  | 'FUTURE_TIMESTAMP'
  | 'CAMERA_ERROR_STATUS'
  | 'LOW_CONFIDENCE';

/**
 * Validated telemetry packet emitted by Module 4 (Real Computer Vision) and consumed by Module 5.
 */
export interface CameraTelemetryPacket {
  cameraId: string;
  intersectionId: string;
  approachDirection: CardinalDirection;
  sequenceNumber?: number;
  sourceModel: string;
  videoFileName: string;
  processingStatus: CameraProcessingStatus;
  directionCounts: Record<CardinalDirection, number>;
  flowVehPerHr: number;
  totalCrossings: number;
  estimatedQueueCount: number;
  activeVehicleCount: number;
  congestionLevel: CongestionLevel;
  meanConfidence: number;
  calibrated: boolean;
  calibratedAvgSpeedKmh: number | null;
  measuredAtIso: string;
  dataSource: 'REAL_CV_INFERENCE';
}

/**
 * Camera-derived traffic state estimate kept explicitly separate from simulated values.
 */
export interface CameraDerivedTrafficEstimate {
  directionalFlowVehPerHr: Record<CardinalDirection, number>;
  arrivalRateVehPerMin: {
    NS: number;
    EW: number;
  };
  /** Perspective- and uncertainty-adjusted queue pressure index (NOT an exact physical queue count). */
  queuePressureIndex: {
    NS: number;
    EW: number;
  };
  /** Bounded physical queue range [lower, upper] accounting for monocular foreshortening/occlusion. */
  perspectiveAdjustedQueueRange: [number, number];
  rawBoxQueueCount: number;
  approachDemandScore: {
    NS: number;
    EW: number;
  };
  approxCongestionLevel: CongestionLevel;
  activeVehicleCount: number;
  totalCrossings: number;
}

export interface SimulatedTrafficBaseline {
  queueByAxis: {
    NS: number;
    EW: number;
  };
  downstreamReceivingCapacityPct: {
    NS: number;
    EW: number;
  };
  occupancyPct: number;
}

/**
 * Per-intersection fused traffic state estimate with explicit provenance, uncertainty, and fallback state.
 */
export interface IntersectionTrafficStateEstimate {
  intersectionId: string;
  cameraId: string | null;
  approachDirection: CardinalDirection | null;
  activeControlSource: ControlDataSource;
  cameraHealth: CameraProcessingStatus;
  fallbackActive: boolean;
  fallbackReason: string | null;
  lastCameraMeasuredAtIso: string | null;
  telemetryAgeSec: number | null;
  confidence: number;
  /** Propagated estimation uncertainty (%) incorporating confidence, perspective limits, and telemetry age. */
  uncertaintyPct: number;
  perspectiveLimitationNote: string;
  calibrationAvailable: boolean;
  calibratedSpeedKmh: number | null;
  cameraDerived: CameraDerivedTrafficEstimate | null;
  simulatedBaseline: SimulatedTrafficBaseline;
  fusedControlDemand: {
    NS: number;
    EW: number;
    downstreamReceivingCapacityPct: {
      NS: number;
      EW: number;
    };
    sourceUsed: ControlDataSource;
  };
}

/**
 * Predictive arrival pattern at a neighboring downstream Bhopal intersection.
 */
export interface DownstreamArrivalForecast {
  fromIntersectionId: string;
  toIntersectionId: string;
  segmentId: string;
  axis: 'NS' | 'EW';
  distanceMeters: number;
  /** Explicitly identifies whether calibrated CV speed or posted/BPR fallback speed was used. */
  speedSourceUsed: 'CALIBRATED_CV' | 'POSTED_SPEED_BPR_FALLBACK';
  speedUsedKmh: number;
  predictedArrivalRateVehPerMin: number;
  expectedVehiclesNext30s: number;
  estimatedTravelTimeSec: number;
  /** Propagated +/- travel-time uncertainty in seconds. */
  travelTimeUncertaintySec: number;
  signalPhaseAtOrigin: SignalPhase;
  signalPhaseAtTarget: SignalPhase;
  dataSource: ControlDataSource;
  staleOrFallback: boolean;
}

export interface TelemetryIngestionResult {
  accepted: boolean;
  appliedToControl: boolean;
  reason?: TelemetryRejectionReason;
  message: string;
  activeSource: ControlDataSource;
  state?: IntersectionTrafficStateEstimate;
}

export interface PredictiveControlSummary {
  activeCameraIntersections: string[];
  fallbackIntersections: string[];
  manualIntersections: string[];
  totalRejectedPackets: number;
  lastRejectionReason: string | null;
  trafficStates: Record<string, IntersectionTrafficStateEstimate>;
  downstreamForecasts: DownstreamArrivalForecast[];
}

/**
 * Deterministic recorded camera telemetry event for reproducible replay and benchmarking.
 */
export interface RecordedTelemetryEvent {
  step: number;
  packet: Omit<CameraTelemetryPacket, 'measuredAtIso'> & { measuredAtIso?: string };
}

export interface CameraControlBenchmarkSeriesPoint {
  step: number;
  simAdaptiveWait: number;
  cvAdaptiveWait: number;
  simAdaptiveQueue: number;
  cvAdaptiveQueue: number;
  simAdaptiveThroughput: number;
  cvAdaptiveThroughput: number;
}

export interface CameraControlBenchmarkResult {
  name: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  scheduledArrivals: number;
  telemetrySource: 'RECORDED_REPLAY' | 'DETERMINISTIC_SCENARIO';
  telemetryEventsReplayed: number;
  monitoredIntersections: string[];
  simulationOnlyAdaptive: BenchmarkSummary;
  cameraInformedAdaptive: BenchmarkSummary;
  waitDeltaPct: number;
  travelTimeDeltaPct: number;
  throughputDeltaPct: number;
  queueDelta: number;
  spillbackDelta: number;
  honestAssessment: string;
  timeSeries: CameraControlBenchmarkSeriesPoint[];
  dataSource: 'SIMULATED';
}
