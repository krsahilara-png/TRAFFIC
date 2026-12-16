import type { ControllerParameters, AccuracyMetricSet, PredictionHorizonSec } from '../explainability/types.ts';
import type { CardinalDirection } from '../types/traffic.ts';

export type TwinProvenanceTag =
  | 'IMPORTED_DATASET'
  | 'SIMULATED'
  | 'SHADOW_MODE_RECOMMENDATION'
  | 'CALIBRATED_MODEL'
  | 'UNCONFIGURED_LIVE_FEED';

export type DatasetFormat = 'csv' | 'geojson';

export interface ExternalTrafficObservation {
  recordKey: string;
  intersectionId: string;
  intersectionName: string;
  segmentId: string | null;
  corridorId: string | null;
  approach: CardinalDirection;
  observedAtIso: string;
  observedAtMs: number;
  vehicleCount: number;
  densityVehPerKm: number;
  queueEstimate: number;
  avgSpeedKmh: number | null;
  calibrated: boolean;
  lat: number;
  lng: number;
  sourceAttribution: string;
  speedUnitNormalized: string;
  densityUnitNormalized: string;
  dataProvenance: 'IMPORTED_DATASET';
}

export interface DatasetImportError {
  rowIndex: number;
  field: string;
  code:
    | 'UNKNOWN_INTERSECTION'
    | 'UNKNOWN_SEGMENT'
    | 'INVALID_COORDINATES'
    | 'COORDINATE_MISMATCH'
    | 'INVALID_TIMESTAMP'
    | 'MISSING_FIELD'
    | 'INVALID_UNIT'
    | 'INVALID_NUMBER'
    | 'DUPLICATE_RECORD';
  message: string;
  rawSnippet?: string;
}

export interface DatasetValidationSummary {
  format: DatasetFormat;
  totalRows: number;
  acceptedCount: number;
  rejectedCount: number;
  duplicateCount: number;
  uncalibratedCount: number;
  qualityScore: number; // 0..100
  dataQualityGrade: 'high' | 'moderate' | 'low';
  mappedIntersectionIds: string[];
  mappedSegmentIds: string[];
  mappedCorridorIds: string[];
  timeRangeStartIso: string | null;
  timeRangeEndIso: string | null;
  errors: DatasetImportError[];
  warnings: string[];
  dataProvenance: 'IMPORTED_DATASET';
}

export interface ParsedTrafficDatasetResult {
  ok: boolean;
  name: string;
  format: DatasetFormat;
  sourceAttribution: string;
  versionLabel: string;
  observations: ExternalTrafficObservation[];
  previewRows: ExternalTrafficObservation[];
  validationSummary: DatasetValidationSummary;
}

export interface IntersectionTwinComparison {
  intersectionId: string;
  intersectionName: string;
  corridorName: string;
  sampleCount: number;
  calibratedSampleCount: number;
  observedVehicleCountMean: number;
  simulatedVehicleCount: number;
  vehicleCountDelta: number;
  observedQueueMean: number;
  simulatedQueue: number;
  queueDelta: number;
  observedDensityMean: number;
  simulatedDensity: number;
  densityDelta: number;
  observedSpeedMeanKmh: number | null;
  simulatedSpeedKmh: number;
  speedDeltaKmh: number | null;
  maeQueue: number;
  rmseQueue: number;
  dataProvenanceObserved: 'IMPORTED_DATASET';
  dataProvenanceSimulated: 'SIMULATED';
}

export interface SegmentTwinComparison {
  segmentId: string;
  segmentName: string;
  sampleCount: number;
  observedDensityMean: number;
  simulatedDensity: number;
  densityDelta: number;
  observedSpeedMeanKmh: number | null;
  simulatedSpeedKmh: number;
  observedVehicleCountMean: number;
  simulatedVehicleCount: number;
}

export interface CorridorTwinComparison {
  corridorId: string;
  corridorName: string;
  sampleCount: number;
  observedMeanDensity: number;
  simulatedMeanDensity: number;
  observedMeanQueue: number;
  simulatedMeanQueue: number;
  observedTotalVehiclesMean: number;
  simulatedTotalVehicles: number;
  observedEstimatedTravelSec: number | null;
  simulatedTravelSec: number;
  travelTimeDeltaSec: number | null;
}

export interface ModelDriftIndicator {
  driftStatus: 'stable' | 'watch' | 'drift_detected' | 'insufficient_data';
  earlyWindowMae: number | null;
  recentWindowMae: number | null;
  maeDelta: number | null;
  biasTrend: 'over_predicting' | 'under_predicting' | 'balanced' | 'unavailable';
  summary: string;
  flaggedIntersectionIds: string[];
}

export interface HorizonValidationSummary {
  horizonSec: PredictionHorizonSec;
  metrics: AccuracyMetricSet;
  degrading: boolean;
  confidenceLabel: 'high' | 'moderate' | 'low';
}

export interface DigitalTwinComparisonReport {
  datasetName: string;
  versionLabel: string;
  sourceAttribution: string;
  comparedAtIso: string;
  overallMetrics: {
    queueMetrics: AccuracyMetricSet;
    vehicleCountMae: number | null;
    densityMae: number | null;
    calibratedSpeedMaeKmh: number | null;
    uncalibratedObservationsExcludedFromSpeed: number;
  };
  horizonValidation: HorizonValidationSummary[];
  driftIndicator: ModelDriftIndicator;
  byIntersection: IntersectionTwinComparison[];
  bySegment: SegmentTwinComparison[];
  byCorridor: CorridorTwinComparison[];
  provenanceNotice: string;
}

export interface TwinCalibrationParameters {
  demandScaleFactor: number; // 0.60 .. 1.60
  queueSensitivity: number; // 0.50 .. 1.50
  bprCongestionScale: number; // 0.70 .. 1.40
  controllerParameters: ControllerParameters;
}

export interface CalibrationMetricSnapshot {
  queueMae: number;
  queueRmse: number;
  vehicleCountMae: number;
  densityMae: number;
  avgWaitSec: number;
  avgTravelTimeSec: number;
  throughputVehicles: number;
  safetyViolations: number;
}

export interface CalibrationCandidateEvaluation {
  candidateId: string;
  label: string;
  parameters: TwinCalibrationParameters;
  metrics: CalibrationMetricSnapshot;
  improvementOverBaselinePct: number;
}

export interface CalibrationExperimentResult {
  name: string;
  datasetName: string;
  configVersion: string;
  baselineConfigVersion: string;
  seed: number;
  steps: number;
  baselineParameters: TwinCalibrationParameters;
  calibratedParameters: TwinCalibrationParameters;
  baselineMetrics: CalibrationMetricSnapshot;
  calibratedMetrics: CalibrationMetricSnapshot;
  candidates: CalibrationCandidateEvaluation[];
  driftDetected: boolean;
  safetyViolations: number;
  immutableSafetyConfirmed: boolean;
  assessment: string;
  evaluatedAtIso: string;
  dataProvenance: 'CALIBRATED_MODEL';
}

export interface ShadowModeRecommendation {
  intersectionId: string;
  intersectionName: string;
  corridorId: string | null;
  observedAtIso: string;
  observedSource: 'IMPORTED_DATASET';
  physicalSignalControlBlocked: true;
  controlModeLabel: 'SHADOW_MODE_ONLY';
  recommendedAction: string;
  recommendedAxis: 'NS' | 'EW';
  recommendedGreenSec: number;
  reason: string;
  expectedOutcome: string;
  confidence: number;
  observedVehicleCount: number;
  observedQueueEstimate: number;
  simulatedQueueEstimate: number;
  agreesWithObservedNeeds: boolean;
  safetyConstraintsChecked: string[];
}

export interface ShadowModeEvaluationResult {
  datasetName: string;
  evaluatedAtIso: string;
  physicalSignalControlBlocked: true;
  liveMunicipalFeedStatus: 'UNCONFIGURED_LIVE_FEED';
  totalEvaluated: number;
  agreementRatePct: number;
  recommendations: ShadowModeRecommendation[];
}

export interface TrafficDatasetRecord {
  id: number;
  name: string;
  format: DatasetFormat;
  sourceAttribution: string;
  versionLabel: string;
  recordCount: number;
  rejectedCount: number;
  duplicateCount: number;
  uncalibratedCount: number;
  qualityScore: number;
  intersectionIds: string[];
  records: ExternalTrafficObservation[];
  validationSummary: DatasetValidationSummary;
  createdAt: string;
}

export interface CalibrationExperimentDbRecord {
  id: number;
  datasetId: number | null;
  name: string;
  configVersion: string;
  baselineConfigVersion: string;
  baselineParameters: TwinCalibrationParameters;
  calibratedParameters: TwinCalibrationParameters;
  baselineMetrics: CalibrationMetricSnapshot;
  calibratedMetrics: CalibrationMetricSnapshot;
  driftDetected: boolean;
  safetyViolations: number;
  isActive: boolean;
  rolledBackFromId: number | null;
  assessment: string;
  createdAt: string;
}

export interface ShadowModeDbRecord {
  id: number;
  datasetId: number | null;
  intersectionId: string;
  corridorId: string | null;
  observedAtIso: string;
  observedSource: string;
  recommendedAction: string;
  reason: string;
  expectedOutcome: string;
  confidence: number;
  observedVehicleCount: number;
  observedQueueEstimate: number;
  simulatedQueueEstimate: number;
  agreesWithObservedNeeds: boolean;
  createdAt: string;
}
