import type { ControlDataSource } from '../predictive/types.ts';
import type { SignalControlMode, SignalPhase } from '../types/traffic.ts';

export interface ControllerParameters {
  /** Multiplier applied to validated camera confidence weight when blending CV pressure. */
  cameraConfidenceWeight: number;
  /** Forecast horizon (seconds) used when weighting incoming downstream vehicle arrivals. */
  predictionHorizonSec: number;
  /** Weight applied to predicted incoming arrivals and arrival pressure. */
  arrivalPressureWeight: number;
  /** Weight applied to queue pressure and opposing-axis imbalance. */
  queuePressureWeight: number;
  /** Weight for proactive green tapering when downstream occupancy rises below the 80% hard gate. */
  downstreamCapacityWeight: number;
  /** Weight for congestion-aware green modulation on heavily loaded approaches. */
  congestionPenaltyWeight: number;
}

export interface ParameterBoundSpec {
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  unit: string;
  label: string;
  description: string;
}

export type ParameterBoundsMap = Record<keyof ControllerParameters, ParameterBoundSpec>;

export interface ParameterValidationResult {
  valid: boolean;
  parameters: ControllerParameters;
  errors: string[];
  clampedFields: string[];
}

export interface DecisionAlternativeComparison {
  optionId: 'fixed_30s' | 'unconstrained_demand' | 'opposite_axis_priority' | 'baseline_v0';
  label: string;
  alternativeGreenSec: number;
  deltaFromSelectedSec: number;
  reasonNotSelected: string;
}

export interface SignalDecisionExplanation {
  id: string;
  intersectionId: string;
  intersectionName: string;
  approachAxis: 'NS' | 'EW';
  signalPhase: SignalPhase;
  controlMode: SignalControlMode;
  activeSource: ControlDataSource;
  dataProvenance: 'REAL_CV_INFERENCE' | 'SIMULATION' | 'MANUAL';
  tick: number;
  recordedAtIso: string;
  configVersion: string;
  inputs: {
    queueOnSelectedAxis: number;
    queueOnOpposingAxis: number;
    estimatedQueuePressure: number;
    currentArrivalRateVehPerMin: number;
    predictedArrivalsInHorizon: number;
    predictionHorizonSec: number;
    downstreamOccupancyPct: number;
    downstreamReceivingCapacityPct: number;
    spillbackRiskLevel: 'low' | 'moderate' | 'high';
    cameraConfidence: number | null;
    telemetryFreshnessSec: number | null;
    telemetryStatus: string;
    activeParameters: ControllerParameters;
  };
  calculation: {
    baseGreenSec: number;
    queuePressureAdjustmentSec: number;
    arrivalPressureAdjustmentSec: number;
    downstreamCapacityAdjustmentSec: number;
    congestionAdjustmentSec: number;
    coordinationAdjustmentSec: number;
    unclampedTargetSec: number;
    selectedGreenSec: number;
    minGreenFloorSec: number;
    maxGreenCeilingSec: number;
  };
  constraintsApplied: string[];
  alternativesConsidered: DecisionAlternativeComparison[];
  summary: string;
  whyNotAlternatives: string;
}

export type PredictionSourceType = 'REAL_CV_INFERENCE' | 'SIMULATION';
export type PredictionHorizonSec = 15 | 30 | 60;

export interface StoredPredictionRecord {
  id: string;
  intersectionId: string;
  approachAxis: 'NS' | 'EW';
  horizonSec: PredictionHorizonSec;
  issuedTick: number;
  targetTick: number;
  issuedAtIso: string;
  targetAtIso: string;
  predictedValue: number;
  metricKind: 'queue_vehicles' | 'incoming_arrivals';
  dataSource: PredictionSourceType;
  confidence: number | null;
}

export interface MatchedPredictionObservation extends StoredPredictionRecord {
  actualValue: number;
  observedTick: number;
  observedAtIso: string;
  signedError: number;
  absError: number;
  squaredError: number;
  absPctError: number | null;
  isZeroActual: boolean;
}

export interface AccuracyMetricSet {
  matchedSamples: number;
  pendingPredictions: number;
  unmatchedExpired: number;
  mae: number | null;
  rmse: number | null;
  mapePct: number | null;
  mapeSampleCount: number;
  excludedZeroActuals: number;
  mapeNote: string | null;
  bias: number | null;
  biasDirection: 'over_predicting' | 'under_predicting' | 'balanced' | 'unavailable';
}

export interface IntersectionAccuracyBreakdown {
  intersectionId: string;
  intersectionName: string;
  approachAxis: 'NS' | 'EW';
  metrics: AccuracyMetricSet;
}

export interface HorizonAccuracyBreakdown {
  horizonSec: PredictionHorizonSec;
  metrics: AccuracyMetricSet;
}

export interface PredictionAccuracyReport {
  overall: AccuracyMetricSet;
  byHorizon: HorizonAccuracyBreakdown[];
  byIntersectionApproach: IntersectionAccuracyBreakdown[];
  cameraInformed: AccuracyMetricSet;
  simulationOnly: AccuracyMetricSet;
  comparisonSummary: string;
  evaluatedAtIso: string;
  dataProvenance: 'OBSERVED_VS_PREDICTED_MATCHED';
  evaluationWindow?: {
    fromIso: string | null;
    toIso: string | null;
    totalMatchedPairs: number;
    sourceBreakdown: {
      cameraMatched: number;
      simulationMatched: number;
    };
  };
}

export type CongestionFactorCategory =
  | 'high_incoming_demand'
  | 'downstream_capacity_deficit'
  | 'queue_growth'
  | 'spillback_propagation'
  | 'signal_constraint'
  | 'road_closure'
  | 'emergency_preemption'
  | 'telemetry_uncertainty';

export interface CongestionContributingFactor {
  rank: number;
  category: CongestionFactorCategory;
  label: string;
  contributionScore: number;
  confidence: number;
  evidence: string;
  nonCausalNote: string;
}

export interface IntersectionRootCauseAnalysis {
  intersectionId: string;
  intersectionName: string;
  congestionSeverity: 'low' | 'moderate' | 'high' | 'severe';
  observedOccupancyPct: number;
  totalQueuedVehicles: number;
  queueDeltaVehicles: number;
  factors: CongestionContributingFactor[];
  summary: string;
  methodologyNote: string;
  analyzedAtIso: string;
}

export interface ExplainableAiSnapshot {
  activeConfigVersion: string;
  activeParameters: ControllerParameters;
  latestDecisionsByIntersection: Record<string, SignalDecisionExplanation>;
  recentDecisions: SignalDecisionExplanation[];
  predictionAccuracy: PredictionAccuracyReport;
  rootCauseByIntersection: Record<string, IntersectionRootCauseAnalysis>;
  topCongestedRootCauses: IntersectionRootCauseAnalysis[];
}

export interface SafetyAuditSummary {
  totalPhaseTransitions: number;
  conflictingGreenViolations: number;
  missingClearanceViolations: number;
  minGreenViolations: number;
  maxGreenViolations: number;
  spillbackGateViolations: number;
  totalViolations: number;
  safetyPassed: boolean;
}

export type FourWayControllerKey =
  | 'fixed'
  | 'sim_adaptive'
  | 'camera_adaptive'
  | 'optimized_camera_adaptive';

export interface FourWayControllerMetrics {
  key: FourWayControllerKey;
  label: string;
  controlMode: SignalControlMode;
  configVersion: string;
  parametersUsed: ControllerParameters | null;
  avgWaitSec: number;
  avgTravelTimeSec: number;
  completedTrips: number;
  throughputVehPerHour: number;
  spillbackEvents: number;
  maxQueue: number;
  meanQueue: number;
  meanCongestionPct: number;
  avgSpeedKmh: number;
  predictionMae: number | null;
  predictionRmse: number | null;
  matchedPredictions: number;
  cameraControlledPhaseDecisions: number;
  fallbackPhaseDecisions: number;
  emergencyTravelTimeSec: number | null;
  safetyAudit: SafetyAuditSummary;
}

export interface FourWayBenchmarkComparisonRow {
  controllerKey: FourWayControllerKey;
  label: string;
  waitDeltaVsFixedPct: number;
  travelTimeDeltaVsFixedPct: number;
  throughputDeltaVsFixedPct: number;
  spillbackDeltaVsFixed: number;
  queueDeltaVsFixedPct: number;
}

export interface FourWayBenchmarkTimeSeriesPoint {
  step: number;
  fixedWait: number;
  simAdaptiveWait: number;
  cameraAdaptiveWait: number;
  optimizedCameraWait: number;
  fixedQueue: number;
  simAdaptiveQueue: number;
  cameraAdaptiveQueue: number;
  optimizedCameraQueue: number;
}

export interface FourWayBenchmarkResult {
  name: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  durationSeconds: number;
  scheduledArrivals: number;
  identicalScenarioGuaranteed: boolean;
  telemetrySource: 'RECORDED_CV_REPLAY' | 'DETERMINISTIC_CV_SCENARIO';
  targetIntersectionId: string;
  optimizedConfigVersion: string;
  optimizedParameters: ControllerParameters;
  controllers: Record<FourWayControllerKey, FourWayControllerMetrics>;
  comparisonsVsFixed: FourWayBenchmarkComparisonRow[];
  timeSeries: FourWayBenchmarkTimeSeriesPoint[];
  tradeoffAssessment: string;
  nonRealWorldDisclaimer: string;
  evaluatedAtIso: string;
}

export interface OptimizationCandidateResult {
  candidateId: string;
  label: string;
  parameters: ControllerParameters;
  configHash: string;
  compositeScore: number;
  metrics: FourWayControllerMetrics;
  waitDeltaVsBaselinePct: number;
  travelDeltaVsBaselinePct: number;
  throughputDeltaVsBaselinePct: number;
  spillbackDeltaVsBaseline: number;
  safetyViolations: number;
}

export interface OptimizationExperimentResult {
  name: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  targetIntersectionId: string;
  telemetrySource: 'RECORDED_CV_REPLAY' | 'DETERMINISTIC_CV_SCENARIO';
  baselineVersion: string;
  recommendedVersion: string;
  baselineParameters: ControllerParameters;
  recommendedParameters: ControllerParameters;
  candidatesEvaluated: OptimizationCandidateResult[];
  bestCandidateId: string;
  reproducibilityHash: string;
  allSafetyInvariantsPassed: boolean;
  assessment: string;
  nonRealWorldDisclaimer: string;
  evaluatedAtIso: string;
}

export interface OptimizationParameterConfigRecord {
  id: number;
  versionLabel: string;
  name: string;
  parameters: ControllerParameters;
  isActive: boolean;
  rolledBackFromId: number | null;
  notes: string | null;
  createdAt: string;
}

export interface OptimizationExperimentRecord {
  id: number;
  name: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  telemetrySource: string;
  configVersion: string;
  baselineConfigVersion: string;
  bestParameters: ControllerParameters;
  fourWayResults: FourWayBenchmarkResult | null;
  candidateSummaries: OptimizationCandidateResult[];
  safetyViolations: number;
  assessment: string;
  createdAt: string;
}

export interface PredictionEvaluationRecord {
  id: number;
  experimentId: number | null;
  intersectionId: string;
  approach: string;
  horizonSec: number;
  dataSource: string;
  matchedSamples: number;
  mae: number | null;
  rmse: number | null;
  mapePct: number | null;
  bias: number | null;
  excludedZeroActuals: number;
  evaluatedAtIso: string;
  createdAt: string;
}

export interface SignalDecisionExplanationRecord {
  id: number;
  intersectionId: string;
  approachAxis: 'NS' | 'EW';
  signalPhase: SignalPhase;
  controlMode: SignalControlMode;
  activeSource: ControlDataSource;
  selectedGreenSec: number;
  queuePressure: number;
  predictedArrivals: number;
  downstreamCapacityPct: number;
  cameraConfidence: number | null;
  telemetryAgeSec: number | null;
  constraintsApplied: string[];
  explanationSummary: string;
  decisionPayload: SignalDecisionExplanation;
  recordedAtIso: string;
  createdAt: string;
}
