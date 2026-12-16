import type {
  ActiveClosureInfo,
  DataSourceTag,
  RoutePrediction,
  SignalControlMode,
} from '../types/traffic.ts';
import type { ControlDataSource } from '../predictive/types.ts';
import type { SafetyAuditSummary } from '../explainability/types.ts';

export type CoordinationHealthStatus =
  | 'coordinated_active'
  | 'degraded_partial'
  | 'fallback_individual';

export type RiskLevel = 'low' | 'moderate' | 'high' | 'critical';

export interface CorridorDefinition {
  id: string;
  name: string;
  description: string;
  primaryAxis: 'NS' | 'EW';
  intersectionIds: string[];
  segmentIds: string[];
  totalLengthMeters: number;
}

export interface BhopalZoneDefinition {
  id: string;
  name: string;
  description: string;
  intersectionIds: string[];
  reliefCorridorIds: string[];
}

/**
 * Timestamped state packet exchanged between neighboring connected intersections.
 */
export interface NeighborStateMessage {
  fromIntersectionId: string;
  toIntersectionId: string;
  corridorSegmentId: string;
  axis: 'NS' | 'EW';
  sentAtTick: number;
  sentAtIso: string;
  ageSec: number;
  isStale: boolean;
  isDisconnected: boolean;
  activePhase: 'GREEN' | 'YELLOW' | 'ALL_RED';
  activeAxis: 'NS' | 'EW';
  remainingSeconds: number;
  outboundQueue: number;
  downstreamReceivingCapacityPct: number;
  estimatedOutflowVehPerMin: number;
  dataSource: ControlDataSource;
  uncertaintyPct: number;
}

export interface CooperativeNodeState {
  intersectionId: string;
  intersectionName: string;
  connectedNeighborIds: string[];
  freshNeighborCount: number;
  staleOrDisconnectedNeighborIds: string[];
  coordinationStatus: CoordinationHealthStatus;
  fallbackReason: string | null;
  incomingDemandScore: number;
  downstreamCapacityPct: number;
  queuePressureScore: number;
  recommendedOffsetSec: number;
  recommendedCycleSec: number;
  recommendedGreenAdjustmentSec: number;
  confidence: number;
  uncertaintyPct: number;
  dataSource: ControlDataSource;
}

export interface GreenWaveArrivalWindow {
  fromIntersectionId: string;
  toIntersectionId: string;
  segmentId: string;
  estimatedTravelTimeSec: number;
  earliestArrivalSec: number;
  expectedArrivalSec: number;
  latestArrivalSec: number;
  uncertaintySec: number;
  speedSource: 'CALIBRATED_CV' | 'SIMULATED_LINK_SPEED' | 'BPR_PREDICTED';
}

export interface CorridorSignalTiming {
  intersectionId: string;
  intersectionName: string;
  corridorAxis: 'NS' | 'EW';
  offsetSeconds: number;
  recommendedGreenSec: number;
  downstreamCapacityPct: number;
  localQueue: number;
  cappedBySafetyOrCapacity: boolean;
  fallbackToIndividual: boolean;
}

export interface GreenWaveEffectivenessMetrics {
  progressionIndexPct: number;
  bandwidthUtilizationPct: number;
  arrivalWindowAlignmentPct: number;
  corridorAvgSpeedKmh: number;
  corridorEstimatedTravelSec: number;
  corridorFreeFlowSec: number;
  delayAboveFreeFlowSec: number;
  sampleVehiclesOnCorridor: number;
}

export interface CorridorGreenWavePlan {
  corridorId: string;
  corridorName: string;
  dominantDirection: 'forward' | 'reverse' | 'balanced';
  forwardDemandScore: number;
  reverseDemandScore: number;
  sharedCycleSec: number;
  status: CoordinationHealthStatus;
  fallbackToIndividual: boolean;
  fallbackReason: string | null;
  participatingIntersections: string[];
  signalTimings: CorridorSignalTiming[];
  arrivalWindows: GreenWaveArrivalWindow[];
  effectiveness: GreenWaveEffectivenessMetrics;
  confidence: number;
  uncertaintyPct: number;
  activeConstraints: string[];
  dataSource: DataSourceTag;
  computedAtIso: string;
}

export interface CongestionPropagationEdge {
  fromIntersectionId: string;
  toIntersectionId: string;
  segmentId: string;
  segmentName: string;
  direction: 'forward' | 'reverse';
  riskLevel: RiskLevel;
  propagationRiskScore: number; // 0..100
  measuredValues: {
    linkOccupancyPct: number;
    downstreamReceivingCapacityPct: number;
    upstreamQueueVehicles: number;
    downstreamQueueVehicles: number;
    avgSpeedKmh: number;
    source: ControlDataSource;
  };
  predictedValues: {
    expectedQueueGrowthNext30s: number;
    estimatedSpillbackEtaSec: number | null;
    predictedDelaySec: number;
  };
  inferredContributingFactors: Array<{
    factor: string;
    weight: number;
    evidence: string;
    nonCausalNote: string;
  }>;
  confidence: number;
  timestampIso: string;
}

export interface CorridorBottleneck {
  segmentId: string;
  segmentName: string;
  corridorId: string | null;
  occupancyPct: number;
  receivingCapacityPct: number;
  severity: RiskLevel;
  hasClosure: boolean;
  closureSeverity?: 'full' | 'partial';
  emergencyAffected: boolean;
}

export interface CongestionPropagationReport {
  timestampIso: string;
  networkRiskLevel: RiskLevel;
  networkRiskScore: number; // 0..100
  propagatingEdgeCount: number;
  activeBottlenecks: CorridorBottleneck[];
  propagationEdges: CongestionPropagationEdge[];
  activeDisruptions: {
    fullClosures: number;
    partialClosures: number;
    activeEmergencies: number;
  };
  methodologyNote: string;
}

export interface EmergencySignalScheduleStep {
  intersectionId: string;
  intersectionName: string;
  incomingSegmentId: string;
  requiredAxis: 'NS' | 'EW';
  earliestArrivalSec: number;
  expectedArrivalSec: number;
  latestArrivalSec: number;
  preemptionLeadSec: number;
  clearanceRequiredSec: number; // 3s Yellow + 2s All-Red when conflicting
  status: 'passed' | 'preempting_now' | 'scheduled_ahead' | 'recovering' | 'conflict_deferred';
  safetyConstraints: string[];
}

export interface EmergencyConflictResolution {
  intersectionId: string;
  intersectionName: string;
  competingCorridorIds: string[];
  winningCorridorId: string;
  winningUnitCode: string;
  deferredCorridorId: string;
  deferredUnitCode: string;
  reason: string;
  staggerDelaySec: number;
}

export interface EmergencyCorridorPlan {
  corridorId: string;
  unitCode: string;
  vehicleType: 'ambulance' | 'fire_tender' | 'police_escort';
  originId: string;
  destinationId: string;
  status: 'active' | 'recovering' | 'completed';
  replannedDueToDisruption: boolean;
  replanReason: string | null;
  totalRemainingEtaSec: number;
  scheduleSteps: EmergencySignalScheduleStep[];
  activePreemptionIds: string[];
  recoveryIntersectionIds: string[];
  conflictsResolved: EmergencyConflictResolution[];
  safetyVerified: boolean;
  updatedAtIso: string;
}

export interface RouteAlternativeEvaluation {
  routeIndex: number;
  route: RoutePrediction;
  predictedEtaSec: number;
  capacityAdjustedCostSec: number;
  meanOccupancyPct: number;
  minDownstreamCapacityPct: number;
  spillbackRiskCount: number;
  assignedSharePct: number;
  recommended: boolean;
  hysteresisProtected: boolean;
  rationale: string;
}

export interface BalancedRoutePlan {
  originId: string;
  destinationId: string;
  algorithm: 'dijkstra' | 'astar';
  primaryRoute: RoutePrediction;
  alternatives: RouteAlternativeEvaluation[];
  redistributionActive: boolean;
  hysteresisThresholdPct: number;
  hysteresisCooldownTicks: number;
  summary: string;
  dataSource: DataSourceTag;
  computedAtIso: string;
}

export interface RouteRedistributionSummary {
  activeDiversionsCount: number;
  hysteresisSuppressedCount: number;
  balancedCorridorSpreadPct: number;
  topDivertedSegments: Array<{
    segmentId: string;
    segmentName: string;
    occupancyPct: number;
    reroutePressurePct: number;
  }>;
}

export interface RegionalZoneState {
  zoneId: string;
  zoneName: string;
  intersectionIds: string[];
  activeVehicles: number;
  totalPcuLoad: number;
  effectiveCapacityPcu: number;
  utilizationPct: number;
  totalQueuedVehicles: number;
  avgOccupancyPct: number;
  congestionLevel: RiskLevel;
  trend: 'rising' | 'stable' | 'easing';
  predictedDemandImbalancePct: number;
  availableReliefCorridors: Array<{
    corridorId: string;
    corridorName: string;
    spareCapacityPct: number;
  }>;
}

export interface RegionalDemandBalanceReport {
  timestampIso: string;
  coverageDisclaimer: string;
  networkDemandUtilizationPct: number;
  spatialImbalanceIndexPct: number; // stdDev of zone utilizations
  highCongestionZoneIds: string[];
  zones: RegionalZoneState[];
  recommendedRedistributionActions: string[];
}

export interface CooperativeRejectedAlternative {
  optionId: string;
  label: string;
  summary: string;
  reasonRejected: string;
}

export interface CooperativeDecisionExplanation {
  decisionId: string;
  tick: number;
  recordedAtIso: string;
  scope: 'corridor_green_wave' | 'network_rebalance' | 'emergency_corridor' | 'fallback_safety';
  corridorId: string | null;
  participatingIntersections: string[];
  connectingCorridors: string[];
  networkConditions: {
    meanOccupancyPct: number;
    totalQueuedVehicles: number;
    propagatingEdges: number;
    activeClosures: number;
    activeEmergencies: number;
  };
  predictedIncomingTraffic: {
    totalExpectedNext30s: number;
    dominantCorridorDirection: string;
  };
  downstreamCapacity: {
    minReceivingCapacityPct: number;
    meanReceivingCapacityPct: number;
  };
  selectedPlanSummary: string;
  selectedOffsetsAndTimings: Array<{
    intersectionId: string;
    offsetSec: number;
    greenSec: number;
    axis: 'NS' | 'EW';
  }>;
  rejectedAlternatives: CooperativeRejectedAlternative[];
  confidence: number;
  uncertaintyPct: number;
  activeSafetyConstraints: string[];
  expectedOutcome: string;
  observedOutcome: string | null;
  dataProvenance: ControlDataSource | 'SIMULATION';
}

export interface CityWideCoordinationSnapshot {
  tick: number;
  timestampIso: string;
  cooperativeModeEnabled: boolean;
  overallStatus: CoordinationHealthStatus;
  connectedIntersectionCount: number;
  freshNeighborLinksCount: number;
  staleOrDisconnectedLinksCount: number;
  neighborMessages: NeighborStateMessage[];
  nodeStates: Record<string, CooperativeNodeState>;
  corridorPlans: CorridorGreenWavePlan[];
  congestionPropagation: CongestionPropagationReport;
  emergencyCorridorPlans: EmergencyCorridorPlan[];
  emergencyConflicts: EmergencyConflictResolution[];
  regionalBalance: RegionalDemandBalanceReport;
  routeRedistribution: RouteRedistributionSummary;
  latestExplanations: CooperativeDecisionExplanation[];
  safetyInvariantsVerified: boolean;
  activeSafetyViolations: number;
  dataSource: DataSourceTag;
}

export type NetworkBenchmarkControllerKey =
  | 'fixed'
  | 'individual_adaptive'
  | 'camera_adaptive'
  | 'optimized_camera_adaptive'
  | 'cooperative_multi_intersection';

export interface NetworkSingleRunMetrics {
  seed: number;
  demandMultiplier: number;
  controllerKey: NetworkBenchmarkControllerKey;
  label: string;
  controlMode: SignalControlMode;
  avgWaitSec: number;
  avgTravelTimeSec: number;
  completedTrips: number;
  throughputVehPerHour: number;
  meanQueue: number;
  maxQueue: number;
  spillbackEvents: number;
  corridorTravelTimeSec: number;
  emergencyRouteDelaySec: number | null;
  emergencyTravelTimeSec: number | null;
  greenWaveProgressionPct: number;
  predictionMae: number | null;
  safetyViolations: number;
  starvationViolations: number;
  safetyAudit: SafetyAuditSummary;
}

export interface NetworkMetricStats {
  mean: number;
  stdDev: number;
  min: number;
  max: number;
}

export interface NetworkControllerAggregate {
  controllerKey: NetworkBenchmarkControllerKey;
  label: string;
  runCount: number;
  avgWaitSec: NetworkMetricStats;
  avgTravelTimeSec: NetworkMetricStats;
  completedTrips: NetworkMetricStats;
  throughputVehPerHour: NetworkMetricStats;
  meanQueue: NetworkMetricStats;
  maxQueue: NetworkMetricStats;
  spillbackEvents: NetworkMetricStats;
  corridorTravelTimeSec: NetworkMetricStats;
  emergencyRouteDelaySec: NetworkMetricStats | null;
  greenWaveProgressionPct: NetworkMetricStats;
  predictionMae: NetworkMetricStats | null;
  totalSafetyViolations: number;
  totalStarvationViolations: number;
}

export interface NetworkBenchmarkExperimentResult {
  name: string;
  seeds: number[];
  demandLevels: number[];
  steps: number;
  closuresApplied: ActiveClosureInfo[];
  emergencyScenario: {
    dispatchStep: number;
    originId: string;
    destinationId: string;
  };
  identicalConditionsGuaranteed: boolean;
  aggregates: Record<NetworkBenchmarkControllerKey, NetworkControllerAggregate>;
  includedControllers?: NetworkBenchmarkControllerKey[];
  runs: NetworkSingleRunMetrics[];
  multiMetricAssessment: string;
  nonRealWorldDisclaimer: string;
  evaluatedAtIso: string;
  dataSource: DataSourceTag;
}

// ── Persisted Cloud SQL PostgreSQL DTO Records (Module 7) ──

export interface CoordinationPlanRecord {
  id: number;
  name: string;
  overallStatus: string;
  participatingIntersections: string[];
  corridorCount: number;
  confidence: number;
  uncertaintyPct: number;
  safetyConstraints: string[];
  planPayload: Record<string, unknown>;
  recordedAtIso: string;
  createdAt: string;
}

export interface CorridorOptimizationRecord {
  id: number;
  corridorId: string;
  corridorName: string;
  dominantDirection: string;
  sharedCycleSec: number;
  status: string;
  progressionIndexPct: number;
  corridorTravelSec: number;
  fallbackToIndividual: boolean;
  signalTimings: Array<Record<string, unknown>>;
  recordedAtIso: string;
  createdAt: string;
}

export interface NetworkStateSnapshotRecord {
  id: number;
  tick: number;
  overallStatus: string;
  networkRiskLevel: string;
  networkRiskScore: number;
  spatialImbalancePct: number;
  propagatingEdgeCount: number;
  activeClosures: number;
  activeEmergencies: number;
  summaryPayload: Record<string, unknown>;
  recordedAtIso: string;
  createdAt: string;
}

export interface EmergencyCorridorPlanRecord {
  id: number;
  unitCode: string;
  vehicleType: string;
  originId: string;
  destinationId: string;
  replanned: boolean;
  conflictsResolvedCount: number;
  totalRemainingEtaSec: number;
  safetyVerified: boolean;
  scheduleSteps: Array<Record<string, unknown>>;
  recordedAtIso: string;
  createdAt: string;
}

export interface NetworkOptimizationExperimentRecord {
  id: number;
  name: string;
  seeds: number[];
  demandLevels: number[];
  steps: number;
  totalSafetyViolations: number;
  aggregates: Record<string, unknown>;
  runsSummary: Array<Record<string, unknown>>;
  assessment: string;
  createdAt: string;
}
