import type {
  ActiveClosureInfo,
  DataSourceTag,
  EmergencyCorridor,
  SegmentMetrics,
  SignalControlMode,
  SignalState,
  SimulatedVehicle,
  SimulationSnapshot,
  SimulationSummary,
} from '../types/traffic.ts';
import type {
  DownstreamArrivalForecast,
  IntersectionTrafficStateEstimate,
  PredictiveControlSummary,
} from '../predictive/types.ts';
import type {
  ControllerParameters,
  ExplainableAiSnapshot,
  IntersectionRootCauseAnalysis,
  PredictionAccuracyReport,
  SignalDecisionExplanation,
} from '../explainability/types.ts';
import type {
  CityWideCoordinationSnapshot,
  CongestionPropagationEdge,
  CongestionPropagationReport,
  CoordinationHealthStatus,
  CooperativeDecisionExplanation,
  CooperativeNodeState,
  CorridorBottleneck,
  CorridorGreenWavePlan,
  EmergencyConflictResolution,
  EmergencyCorridorPlan,
  NeighborStateMessage,
  RegionalDemandBalanceReport,
  RiskLevel,
  RouteRedistributionSummary,
} from '../coordination/types.ts';

export const WS_PROTOCOL_VERSION = '2.0-delta' as const;

export interface WsSnapshotEnvelope {
  type: 'simulation_snapshot';
  protocolVersion: typeof WS_PROTOCOL_VERSION;
  cityId: string;
  seq: number;
  tick: number;
  timestampIso: string;
  data: SimulationSnapshot;
}

export type VehicleFieldPatch = Partial<SimulatedVehicle> & { id: string };
export type SignalFieldPatch = Partial<SignalState>;

export interface CongestionPropagationDeltaPatch {
  timestampIso?: string;
  networkRiskLevel?: RiskLevel;
  networkRiskScore?: number;
  propagatingEdgeCount?: number;
  activeBottlenecks?: CorridorBottleneck[];
  edgesUpsert?: Record<string, CongestionPropagationEdge>;
  edgesRemoved?: string[];
  edgesTimestampSync?: { keys: string[]; timestampIso: string };
  edgesOrder?: string[];
  activeDisruptions?: CongestionPropagationReport['activeDisruptions'];
  methodologyNote?: string;
}

export interface PredictiveControlDeltaPatch {
  activeCameraIntersections?: string[];
  fallbackIntersections?: string[];
  manualIntersections?: string[];
  totalRejectedPackets?: number;
  lastRejectionReason?: string | null;
  trafficStatesUpsert?: Record<string, IntersectionTrafficStateEstimate>;
  trafficStatesRemoved?: string[];
  downstreamForecasts?: DownstreamArrivalForecast[];
}

export interface ExplainableAiDeltaPatch {
  activeConfigVersion?: string;
  activeParameters?: ControllerParameters;
  latestDecisionsUpsert?: Record<string, SignalDecisionExplanation>;
  latestDecisionsRemoved?: string[];
  recentDecisions?: SignalDecisionExplanation[];
  predictionAccuracy?: PredictionAccuracyReport;
  predictionAccuracyEvaluatedAtIso?: string;
  rootCauseUpsert?: Record<string, IntersectionRootCauseAnalysis>;
  rootCauseRemoved?: string[];
  rootCauseAnalyzedAtIsoSync?: {
    ids: string[];
    analyzedAtIso: string;
  };
  topCongestedRootCauses?: IntersectionRootCauseAnalysis[];
  topCongestedAnalyzedAtIso?: string;
}

export interface CityWideCoordinationDeltaPatch {
  tick?: number;
  timestampIso?: string;
  cooperativeModeEnabled?: boolean;
  overallStatus?: CoordinationHealthStatus;
  connectedIntersectionCount?: number;
  freshNeighborLinksCount?: number;
  staleOrDisconnectedLinksCount?: number;
  neighborMessages?: NeighborStateMessage[];
  nodeStatesUpsert?: Record<string, CooperativeNodeState>;
  nodeStatesRemoved?: string[];
  corridorPlans?: CorridorGreenWavePlan[];
  congestionPropagation?: CongestionPropagationReport;
  congestionPropagationPatch?: CongestionPropagationDeltaPatch;
  emergencyCorridorPlans?: EmergencyCorridorPlan[];
  emergencyConflicts?: EmergencyConflictResolution[];
  regionalBalance?: RegionalDemandBalanceReport;
  regionalBalanceTimestampIso?: string;
  routeRedistribution?: RouteRedistributionSummary;
  latestExplanations?: CooperativeDecisionExplanation[];
  safetyInvariantsVerified?: boolean;
  activeSafetyViolations?: number;
  dataSource?: DataSourceTag;
}

export interface SimulationDeltaPatch {
  running?: boolean;
  speedMultiplier?: number;
  demandMultiplier?: number;
  networkControlMode?: SignalControlMode;
  spillbackGuardEnabled?: boolean;
  dataSource?: DataSourceTag;
  vehiclesAdd?: SimulatedVehicle[];
  vehiclesPatch?: VehicleFieldPatch[];
  vehiclesRemoved?: string[];
  vehiclesOrder?: string[];
  signalsUpsert?: Record<string, SignalState>;
  signalsPatch?: Record<string, SignalFieldPatch>;
  signalsRemoved?: string[];
  segmentMetricsUpsert?: Record<string, SegmentMetrics>;
  segmentMetricsRemoved?: string[];
  activeEmergencies?: EmergencyCorridor[];
  closedSegmentIds?: string[];
  activeClosures?: ActiveClosureInfo[];
  summary?: SimulationSummary;
  predictiveControl?: PredictiveControlDeltaPatch | null;
  explainableAi?: ExplainableAiDeltaPatch | null;
  cityWideCoordination?: CityWideCoordinationDeltaPatch | null;
}

export interface WsDeltaEnvelope {
  type: 'simulation_delta';
  protocolVersion: typeof WS_PROTOCOL_VERSION;
  cityId: string;
  seq: number;
  baseSeq: number;
  baseTick: number;
  tick: number;
  timestampIso: string;
  patch: SimulationDeltaPatch;
}

export interface WsResyncRequest {
  type: 'request_resync';
  cityId?: string;
  lastSeq?: number;
  reason?: string;
}

export type DeltaFailureKind =
  | 'no_base'
  | 'version_mismatch'
  | 'city_mismatch'
  | 'duplicate'
  | 'out_of_order'
  | 'gap'
  | 'tick_mismatch';

export type DeltaApplyResult =
  | { ok: true; snapshot: SimulationSnapshot }
  | { ok: false; kind?: DeltaFailureKind; reason: string };

export function fastDeepEqual(a: unknown, b: unknown, ignoreKey?: string): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (!fastDeepEqual(a[i], b[i], ignoreKey)) return false;
    }
    return true;
  }

  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, key)) {
      return false;
    }
    if (ignoreKey && key === ignoreKey) continue;
    if (!fastDeepEqual(objA[key], objB[key], ignoreKey)) {
      return false;
    }
  }
  return true;
}

function diffRecord<T>(
  prev: Record<string, T> | undefined,
  next: Record<string, T> | undefined,
): { upsert?: Record<string, T>; removed?: string[] } {
  const prevRec = prev ?? {};
  const nextRec = next ?? {};
  const upsert: Record<string, T> = {};
  const removed: string[] = [];

  for (const [k, nextVal] of Object.entries(nextRec)) {
    if (!Object.prototype.hasOwnProperty.call(prevRec, k) || !fastDeepEqual(prevRec[k], nextVal)) {
      upsert[k] = nextVal;
    }
  }
  for (const k of Object.keys(prevRec)) {
    if (!Object.prototype.hasOwnProperty.call(nextRec, k)) {
      removed.push(k);
    }
  }

  return {
    upsert: Object.keys(upsert).length > 0 ? upsert : undefined,
    removed: removed.length > 0 ? removed : undefined,
  };
}

function diffObjectFields<T extends object>(prevObj: T, nextObj: T): Partial<T> | null {
  const diff: Partial<T> = {};
  let changed = false;
  for (const key of Object.keys(nextObj) as (keyof T)[]) {
    if (!fastDeepEqual(prevObj[key], nextObj[key])) {
      diff[key] = nextObj[key];
      changed = true;
    }
  }
  return changed ? diff : null;
}

function edgeKey(e: CongestionPropagationEdge): string {
  return `${e.segmentId}:${e.direction}:${e.fromIntersectionId}->${e.toIntersectionId}`;
}

function diffCongestionPropagation(
  prev: CongestionPropagationReport,
  next: CongestionPropagationReport,
): CongestionPropagationDeltaPatch | undefined {
  const patch: CongestionPropagationDeltaPatch = {};
  let hasChanges = false;

  if (prev.timestampIso !== next.timestampIso) {
    patch.timestampIso = next.timestampIso;
    hasChanges = true;
  }
  if (prev.networkRiskLevel !== next.networkRiskLevel) {
    patch.networkRiskLevel = next.networkRiskLevel;
    hasChanges = true;
  }
  if (prev.networkRiskScore !== next.networkRiskScore) {
    patch.networkRiskScore = next.networkRiskScore;
    hasChanges = true;
  }
  if (prev.propagatingEdgeCount !== next.propagatingEdgeCount) {
    patch.propagatingEdgeCount = next.propagatingEdgeCount;
    hasChanges = true;
  }
  if (!fastDeepEqual(prev.activeBottlenecks, next.activeBottlenecks)) {
    patch.activeBottlenecks = next.activeBottlenecks;
    hasChanges = true;
  }
  if (!fastDeepEqual(prev.activeDisruptions, next.activeDisruptions)) {
    patch.activeDisruptions = next.activeDisruptions;
    hasChanges = true;
  }
  if (prev.methodologyNote !== next.methodologyNote) {
    patch.methodologyNote = next.methodologyNote;
    hasChanges = true;
  }

  const prevEdgeMap = new Map<string, CongestionPropagationEdge>();
  const prevOrder: string[] = [];
  for (const e of prev.propagationEdges) {
    const k = edgeKey(e);
    prevEdgeMap.set(k, e);
    prevOrder.push(k);
  }

  const nextKeys = new Set<string>();
  const nextOrder: string[] = [];
  const edgesUpsert: Record<string, CongestionPropagationEdge> = {};
  const tsSyncKeys: string[] = [];
  let tsSyncIso = '';

  for (const e of next.propagationEdges) {
    const k = edgeKey(e);
    nextKeys.add(k);
    nextOrder.push(k);
    const prevE = prevEdgeMap.get(k);
    if (!prevE) {
      edgesUpsert[k] = e;
    } else if (!fastDeepEqual(prevE, e)) {
      if (fastDeepEqual(prevE, e, 'timestampIso')) {
        tsSyncKeys.push(k);
        tsSyncIso = e.timestampIso;
      } else {
        edgesUpsert[k] = e;
      }
    }
  }

  const edgesRemoved = prevOrder.filter((k) => !nextKeys.has(k));
  const defaultReconstructedOrder = [
    ...prevOrder.filter((k) => nextKeys.has(k)),
    ...nextOrder.filter((k) => !prevEdgeMap.has(k)),
  ];

  if (Object.keys(edgesUpsert).length > 0) {
    patch.edgesUpsert = edgesUpsert;
    hasChanges = true;
  }
  if (edgesRemoved.length > 0) {
    patch.edgesRemoved = edgesRemoved;
    hasChanges = true;
  }
  if (tsSyncKeys.length > 0) {
    patch.edgesTimestampSync = { keys: tsSyncKeys, timestampIso: tsSyncIso };
    hasChanges = true;
  }
  if (!fastDeepEqual(defaultReconstructedOrder, nextOrder)) {
    patch.edgesOrder = nextOrder;
    hasChanges = true;
  }

  return hasChanges ? patch : undefined;
}

function diffPredictiveControl(
  prev: PredictiveControlSummary | undefined,
  next: PredictiveControlSummary | undefined,
): PredictiveControlDeltaPatch | null | undefined {
  if (!next && !prev) return undefined;
  if (!next) return null;
  if (!prev) {
    return {
      activeCameraIntersections: next.activeCameraIntersections,
      fallbackIntersections: next.fallbackIntersections,
      manualIntersections: next.manualIntersections,
      totalRejectedPackets: next.totalRejectedPackets,
      lastRejectionReason: next.lastRejectionReason,
      trafficStatesUpsert: next.trafficStates,
      downstreamForecasts: next.downstreamForecasts,
    };
  }

  const patch: PredictiveControlDeltaPatch = {};
  let hasChanges = false;

  if (!fastDeepEqual(prev.activeCameraIntersections, next.activeCameraIntersections)) {
    patch.activeCameraIntersections = next.activeCameraIntersections;
    hasChanges = true;
  }
  if (!fastDeepEqual(prev.fallbackIntersections, next.fallbackIntersections)) {
    patch.fallbackIntersections = next.fallbackIntersections;
    hasChanges = true;
  }
  if (!fastDeepEqual(prev.manualIntersections, next.manualIntersections)) {
    patch.manualIntersections = next.manualIntersections;
    hasChanges = true;
  }
  if (prev.totalRejectedPackets !== next.totalRejectedPackets) {
    patch.totalRejectedPackets = next.totalRejectedPackets;
    hasChanges = true;
  }
  if (prev.lastRejectionReason !== next.lastRejectionReason) {
    patch.lastRejectionReason = next.lastRejectionReason;
    hasChanges = true;
  }

  const statesDiff = diffRecord(prev.trafficStates, next.trafficStates);
  if (statesDiff.upsert) {
    patch.trafficStatesUpsert = statesDiff.upsert;
    hasChanges = true;
  }
  if (statesDiff.removed) {
    patch.trafficStatesRemoved = statesDiff.removed;
    hasChanges = true;
  }

  if (!fastDeepEqual(prev.downstreamForecasts, next.downstreamForecasts)) {
    patch.downstreamForecasts = next.downstreamForecasts;
    hasChanges = true;
  }

  return hasChanges ? patch : undefined;
}

function diffExplainableAi(
  prev: ExplainableAiSnapshot | undefined,
  next: ExplainableAiSnapshot | undefined,
): ExplainableAiDeltaPatch | null | undefined {
  if (!next && !prev) return undefined;
  if (!next) return null;
  if (!prev) {
    return {
      activeConfigVersion: next.activeConfigVersion,
      activeParameters: next.activeParameters,
      latestDecisionsUpsert: next.latestDecisionsByIntersection,
      recentDecisions: next.recentDecisions,
      predictionAccuracy: next.predictionAccuracy,
      rootCauseUpsert: next.rootCauseByIntersection,
      topCongestedRootCauses: next.topCongestedRootCauses,
    };
  }

  const patch: ExplainableAiDeltaPatch = {};
  let hasChanges = false;

  if (prev.activeConfigVersion !== next.activeConfigVersion) {
    patch.activeConfigVersion = next.activeConfigVersion;
    hasChanges = true;
  }
  if (!fastDeepEqual(prev.activeParameters, next.activeParameters)) {
    patch.activeParameters = next.activeParameters;
    hasChanges = true;
  }

  const latestDiff = diffRecord(
    prev.latestDecisionsByIntersection,
    next.latestDecisionsByIntersection,
  );
  if (latestDiff.upsert) {
    patch.latestDecisionsUpsert = latestDiff.upsert;
    hasChanges = true;
  }
  if (latestDiff.removed) {
    patch.latestDecisionsRemoved = latestDiff.removed;
    hasChanges = true;
  }

  if (!fastDeepEqual(prev.recentDecisions, next.recentDecisions)) {
    patch.recentDecisions = next.recentDecisions;
    hasChanges = true;
  }

  if (!fastDeepEqual(prev.predictionAccuracy, next.predictionAccuracy)) {
    if (fastDeepEqual(prev.predictionAccuracy, next.predictionAccuracy, 'evaluatedAtIso')) {
      patch.predictionAccuracyEvaluatedAtIso = next.predictionAccuracy.evaluatedAtIso;
    } else {
      patch.predictionAccuracy = next.predictionAccuracy;
    }
    hasChanges = true;
  }

  const rootUpsert: Record<string, IntersectionRootCauseAnalysis> = {};
  const rootRemoved: string[] = [];
  const rootTimestampSyncIds: string[] = [];
  let rootSyncIso = '';

  for (const [id, nextRc] of Object.entries(next.rootCauseByIntersection)) {
    const prevRc = prev.rootCauseByIntersection[id];
    if (!prevRc) {
      rootUpsert[id] = nextRc;
    } else if (!fastDeepEqual(prevRc, nextRc)) {
      if (fastDeepEqual(prevRc, nextRc, 'analyzedAtIso')) {
        rootTimestampSyncIds.push(id);
        rootSyncIso = nextRc.analyzedAtIso;
      } else {
        rootUpsert[id] = nextRc;
      }
    }
  }
  for (const id of Object.keys(prev.rootCauseByIntersection)) {
    if (!Object.prototype.hasOwnProperty.call(next.rootCauseByIntersection, id)) {
      rootRemoved.push(id);
    }
  }

  if (Object.keys(rootUpsert).length > 0) {
    patch.rootCauseUpsert = rootUpsert;
    hasChanges = true;
  }
  if (rootRemoved.length > 0) {
    patch.rootCauseRemoved = rootRemoved;
    hasChanges = true;
  }
  if (rootTimestampSyncIds.length > 0) {
    patch.rootCauseAnalyzedAtIsoSync = {
      ids: rootTimestampSyncIds,
      analyzedAtIso: rootSyncIso,
    };
    hasChanges = true;
  }

  if (!fastDeepEqual(prev.topCongestedRootCauses, next.topCongestedRootCauses)) {
    if (fastDeepEqual(prev.topCongestedRootCauses, next.topCongestedRootCauses, 'analyzedAtIso')) {
      patch.topCongestedAnalyzedAtIso = next.topCongestedRootCauses[0]?.analyzedAtIso ?? '';
    } else {
      patch.topCongestedRootCauses = next.topCongestedRootCauses;
    }
    hasChanges = true;
  }

  return hasChanges ? patch : undefined;
}

function diffCityWideCoordination(
  prev: CityWideCoordinationSnapshot | undefined,
  next: CityWideCoordinationSnapshot | undefined,
): CityWideCoordinationDeltaPatch | null | undefined {
  if (!next && !prev) return undefined;
  if (!next) return null;
  if (!prev) {
    return {
      tick: next.tick,
      timestampIso: next.timestampIso,
      cooperativeModeEnabled: next.cooperativeModeEnabled,
      overallStatus: next.overallStatus,
      connectedIntersectionCount: next.connectedIntersectionCount,
      freshNeighborLinksCount: next.freshNeighborLinksCount,
      staleOrDisconnectedLinksCount: next.staleOrDisconnectedLinksCount,
      neighborMessages: next.neighborMessages,
      nodeStatesUpsert: next.nodeStates,
      corridorPlans: next.corridorPlans,
      congestionPropagation: next.congestionPropagation,
      emergencyCorridorPlans: next.emergencyCorridorPlans,
      emergencyConflicts: next.emergencyConflicts,
      regionalBalance: next.regionalBalance,
      routeRedistribution: next.routeRedistribution,
      latestExplanations: next.latestExplanations,
      safetyInvariantsVerified: next.safetyInvariantsVerified,
      activeSafetyViolations: next.activeSafetyViolations,
      dataSource: next.dataSource,
    };
  }

  const patch: CityWideCoordinationDeltaPatch = {};
  let hasChanges = false;

  if (prev.tick !== next.tick) {
    patch.tick = next.tick;
    hasChanges = true;
  }
  if (prev.timestampIso !== next.timestampIso) {
    patch.timestampIso = next.timestampIso;
    hasChanges = true;
  }
  if (prev.cooperativeModeEnabled !== next.cooperativeModeEnabled) {
    patch.cooperativeModeEnabled = next.cooperativeModeEnabled;
    hasChanges = true;
  }
  if (prev.overallStatus !== next.overallStatus) {
    patch.overallStatus = next.overallStatus;
    hasChanges = true;
  }
  if (prev.connectedIntersectionCount !== next.connectedIntersectionCount) {
    patch.connectedIntersectionCount = next.connectedIntersectionCount;
    hasChanges = true;
  }
  if (prev.freshNeighborLinksCount !== next.freshNeighborLinksCount) {
    patch.freshNeighborLinksCount = next.freshNeighborLinksCount;
    hasChanges = true;
  }
  if (prev.staleOrDisconnectedLinksCount !== next.staleOrDisconnectedLinksCount) {
    patch.staleOrDisconnectedLinksCount = next.staleOrDisconnectedLinksCount;
    hasChanges = true;
  }
  if (!fastDeepEqual(prev.neighborMessages, next.neighborMessages)) {
    patch.neighborMessages = next.neighborMessages;
    hasChanges = true;
  }

  const nodesDiff = diffRecord(prev.nodeStates, next.nodeStates);
  if (nodesDiff.upsert) {
    patch.nodeStatesUpsert = nodesDiff.upsert;
    hasChanges = true;
  }
  if (nodesDiff.removed) {
    patch.nodeStatesRemoved = nodesDiff.removed;
    hasChanges = true;
  }

  if (!fastDeepEqual(prev.corridorPlans, next.corridorPlans)) {
    patch.corridorPlans = next.corridorPlans;
    hasChanges = true;
  }

  const propPatch = diffCongestionPropagation(prev.congestionPropagation, next.congestionPropagation);
  if (propPatch) {
    patch.congestionPropagationPatch = propPatch;
    hasChanges = true;
  }

  if (!fastDeepEqual(prev.emergencyCorridorPlans, next.emergencyCorridorPlans)) {
    patch.emergencyCorridorPlans = next.emergencyCorridorPlans;
    hasChanges = true;
  }
  if (!fastDeepEqual(prev.emergencyConflicts, next.emergencyConflicts)) {
    patch.emergencyConflicts = next.emergencyConflicts;
    hasChanges = true;
  }

  if (!fastDeepEqual(prev.regionalBalance, next.regionalBalance)) {
    if (fastDeepEqual(prev.regionalBalance, next.regionalBalance, 'timestampIso')) {
      patch.regionalBalanceTimestampIso = next.regionalBalance.timestampIso;
    } else {
      patch.regionalBalance = next.regionalBalance;
    }
    hasChanges = true;
  }

  if (!fastDeepEqual(prev.routeRedistribution, next.routeRedistribution)) {
    patch.routeRedistribution = next.routeRedistribution;
    hasChanges = true;
  }
  if (!fastDeepEqual(prev.latestExplanations, next.latestExplanations)) {
    patch.latestExplanations = next.latestExplanations;
    hasChanges = true;
  }
  if (prev.safetyInvariantsVerified !== next.safetyInvariantsVerified) {
    patch.safetyInvariantsVerified = next.safetyInvariantsVerified;
    hasChanges = true;
  }
  if (prev.activeSafetyViolations !== next.activeSafetyViolations) {
    patch.activeSafetyViolations = next.activeSafetyViolations;
    hasChanges = true;
  }
  if (prev.dataSource !== next.dataSource) {
    patch.dataSource = next.dataSource;
    hasChanges = true;
  }

  return hasChanges ? patch : undefined;
}

export function buildSnapshotEnvelope(params: {
  snapshot: SimulationSnapshot;
  cityId: string;
  seq: number;
}): WsSnapshotEnvelope {
  return {
    type: 'simulation_snapshot',
    protocolVersion: WS_PROTOCOL_VERSION,
    cityId: params.cityId,
    seq: params.seq,
    tick: params.snapshot.tick,
    timestampIso: params.snapshot.timestampIso,
    data: params.snapshot,
  };
}

export function computeSimulationDelta(params: {
  prevSnapshot: SimulationSnapshot;
  nextSnapshot: SimulationSnapshot;
  cityId: string;
  seq: number;
  baseSeq: number;
}): WsDeltaEnvelope {
  const { prevSnapshot: prev, nextSnapshot: next, cityId, seq, baseSeq } = params;
  const patch: SimulationDeltaPatch = {};

  if (prev.running !== next.running) patch.running = next.running;
  if (prev.speedMultiplier !== next.speedMultiplier) patch.speedMultiplier = next.speedMultiplier;
  if (prev.demandMultiplier !== next.demandMultiplier) patch.demandMultiplier = next.demandMultiplier;
  if (prev.networkControlMode !== next.networkControlMode) {
    patch.networkControlMode = next.networkControlMode;
  }
  if (prev.spillbackGuardEnabled !== next.spillbackGuardEnabled) {
    patch.spillbackGuardEnabled = next.spillbackGuardEnabled;
  }
  if (prev.dataSource !== next.dataSource) patch.dataSource = next.dataSource;

  // Vehicles: sparse field-level patch + exact order preservation
  const prevVehiclesById = new Map<string, SimulatedVehicle>();
  const prevOrder: string[] = [];
  for (const v of prev.vehicles) {
    prevVehiclesById.set(v.id, v);
    prevOrder.push(v.id);
  }
  const nextVehicleIds = new Set<string>();
  const nextOrder: string[] = [];
  const vehiclesAdd: SimulatedVehicle[] = [];
  const vehiclesPatch: VehicleFieldPatch[] = [];

  for (const v of next.vehicles) {
    nextVehicleIds.add(v.id);
    nextOrder.push(v.id);
    const prevV = prevVehiclesById.get(v.id);
    if (!prevV) {
      vehiclesAdd.push(v);
    } else {
      const fieldDiff = diffObjectFields(prevV, v);
      if (fieldDiff) {
        vehiclesPatch.push({ ...fieldDiff, id: v.id });
      }
    }
  }
  const vehiclesRemoved = prevOrder.filter((id) => !nextVehicleIds.has(id));
  const defaultReconstructedOrder = [
    ...prevOrder.filter((id) => nextVehicleIds.has(id)),
    ...vehiclesAdd.map((v) => v.id),
  ];

  if (vehiclesAdd.length > 0) patch.vehiclesAdd = vehiclesAdd;
  if (vehiclesPatch.length > 0) patch.vehiclesPatch = vehiclesPatch;
  if (vehiclesRemoved.length > 0) patch.vehiclesRemoved = vehiclesRemoved;
  if (!fastDeepEqual(defaultReconstructedOrder, nextOrder)) {
    patch.vehiclesOrder = nextOrder;
  }

  // Signals: sparse field-level patch for existing intersections
  const signalsUpsert: Record<string, SignalState> = {};
  const signalsPatch: Record<string, SignalFieldPatch> = {};
  const signalsRemoved: string[] = [];
  for (const [k, nextSig] of Object.entries(next.signals)) {
    const prevSig = prev.signals[k];
    if (!prevSig) {
      signalsUpsert[k] = nextSig;
    } else {
      const fieldDiff = diffObjectFields(prevSig, nextSig);
      if (fieldDiff) {
        signalsPatch[k] = fieldDiff;
      }
    }
  }
  for (const k of Object.keys(prev.signals)) {
    if (!Object.prototype.hasOwnProperty.call(next.signals, k)) {
      signalsRemoved.push(k);
    }
  }
  if (Object.keys(signalsUpsert).length > 0) patch.signalsUpsert = signalsUpsert;
  if (Object.keys(signalsPatch).length > 0) patch.signalsPatch = signalsPatch;
  if (signalsRemoved.length > 0) patch.signalsRemoved = signalsRemoved;

  const segDiff = diffRecord(prev.segmentMetrics, next.segmentMetrics);
  if (segDiff.upsert) patch.segmentMetricsUpsert = segDiff.upsert;
  if (segDiff.removed) patch.segmentMetricsRemoved = segDiff.removed;

  if (!fastDeepEqual(prev.activeEmergencies, next.activeEmergencies)) {
    patch.activeEmergencies = next.activeEmergencies;
  }
  if (!fastDeepEqual(prev.closedSegmentIds, next.closedSegmentIds)) {
    patch.closedSegmentIds = next.closedSegmentIds;
  }
  if (!fastDeepEqual(prev.activeClosures, next.activeClosures)) {
    patch.activeClosures = next.activeClosures;
  }
  if (!fastDeepEqual(prev.summary, next.summary)) {
    patch.summary = next.summary;
  }

  const predPatch = diffPredictiveControl(prev.predictiveControl, next.predictiveControl);
  if (predPatch !== undefined) patch.predictiveControl = predPatch;

  const xaiPatch = diffExplainableAi(prev.explainableAi, next.explainableAi);
  if (xaiPatch !== undefined) patch.explainableAi = xaiPatch;

  const coordPatch = diffCityWideCoordination(prev.cityWideCoordination, next.cityWideCoordination);
  if (coordPatch !== undefined) patch.cityWideCoordination = coordPatch;

  return {
    type: 'simulation_delta',
    protocolVersion: WS_PROTOCOL_VERSION,
    cityId,
    seq,
    baseSeq,
    baseTick: prev.tick,
    tick: next.tick,
    timestampIso: next.timestampIso,
    patch,
  };
}

export function applySimulationDelta(params: {
  currentSnapshot: SimulationSnapshot | null;
  expectedBaseSeq: number | null;
  expectedCityId?: string;
  envelope: WsDeltaEnvelope;
}): DeltaApplyResult {
  const { currentSnapshot, expectedBaseSeq, expectedCityId, envelope } = params;
  if (!currentSnapshot) {
    return { ok: false, kind: 'no_base', reason: 'No base simulation snapshot present before delta.' };
  }
  if (envelope.protocolVersion !== WS_PROTOCOL_VERSION) {
    return {
      ok: false,
      kind: 'version_mismatch',
      reason: `Unsupported delta protocol version "${envelope.protocolVersion}".`,
    };
  }
  if (expectedCityId && envelope.cityId !== expectedCityId) {
    return {
      ok: false,
      kind: 'city_mismatch',
      reason: `City mismatch: expected "${expectedCityId}", got "${envelope.cityId}".`,
    };
  }
  if (expectedBaseSeq !== null) {
    if (envelope.seq === expectedBaseSeq && envelope.tick === currentSnapshot.tick) {
      return {
        ok: false,
        kind: 'duplicate',
        reason: `Duplicate delta seq=${envelope.seq} at tick=${envelope.tick}.`,
      };
    }
    if (envelope.seq < expectedBaseSeq || envelope.tick < currentSnapshot.tick) {
      return {
        ok: false,
        kind: 'out_of_order',
        reason: `Out-of-order stale delta seq=${envelope.seq} (expected > ${expectedBaseSeq}, current tick=${currentSnapshot.tick}, got tick=${envelope.tick}).`,
      };
    }
    if (envelope.baseSeq !== expectedBaseSeq) {
      return {
        ok: false,
        kind: 'gap',
        reason: `Sequence gap: expected baseSeq ${expectedBaseSeq}, got ${envelope.baseSeq} (seq ${envelope.seq}).`,
      };
    }
  }
  if (envelope.seq !== envelope.baseSeq + 1) {
    return {
      ok: false,
      kind: 'gap',
      reason: `Non-monotonic delta sequence: baseSeq=${envelope.baseSeq}, seq=${envelope.seq}.`,
    };
  }
  if (envelope.baseTick !== currentSnapshot.tick) {
    return {
      ok: false,
      kind: 'tick_mismatch',
      reason: `Tick mismatch: local tick=${currentSnapshot.tick}, delta baseTick=${envelope.baseTick}.`,
    };
  }

  const p = envelope.patch;

  // Vehicles reconstruction (preserving exact order & sparse field merges)
  let nextVehicles = currentSnapshot.vehicles;
  if (p.vehiclesAdd || p.vehiclesPatch || p.vehiclesRemoved || p.vehiclesOrder) {
    const removedSet = new Set(p.vehiclesRemoved ?? []);
    const patchMap = new Map((p.vehiclesPatch ?? []).map((vp) => [vp.id, vp]));
    const byId = new Map<string, SimulatedVehicle>();
    const defaultOrdered: SimulatedVehicle[] = [];

    for (const v of currentSnapshot.vehicles) {
      if (removedSet.has(v.id)) continue;
      const vp = patchMap.get(v.id);
      const merged = vp ? { ...v, ...vp } : v;
      byId.set(merged.id, merged);
      defaultOrdered.push(merged);
    }
    for (const added of p.vehiclesAdd ?? []) {
      byId.set(added.id, added);
      defaultOrdered.push(added);
    }

    if (p.vehiclesOrder) {
      const reordered: SimulatedVehicle[] = [];
      for (const id of p.vehiclesOrder) {
        const v = byId.get(id);
        if (v) reordered.push(v);
      }
      nextVehicles = reordered;
    } else {
      nextVehicles = defaultOrdered;
    }
  }

  // Signals reconstruction
  let nextSignals = currentSnapshot.signals;
  if (p.signalsUpsert || p.signalsPatch || p.signalsRemoved) {
    nextSignals = { ...currentSnapshot.signals };
    for (const remId of p.signalsRemoved ?? []) {
      delete nextSignals[remId];
    }
    if (p.signalsPatch) {
      for (const [id, sigPatch] of Object.entries(p.signalsPatch)) {
        const prevSig = nextSignals[id];
        if (prevSig) {
          nextSignals[id] = { ...prevSig, ...sigPatch };
        }
      }
    }
    if (p.signalsUpsert) {
      Object.assign(nextSignals, p.signalsUpsert);
    }
  }

  // Segment metrics
  let nextSegmentMetrics = currentSnapshot.segmentMetrics;
  if (p.segmentMetricsUpsert || p.segmentMetricsRemoved) {
    nextSegmentMetrics = { ...currentSnapshot.segmentMetrics };
    for (const remId of p.segmentMetricsRemoved ?? []) {
      delete nextSegmentMetrics[remId];
    }
    if (p.segmentMetricsUpsert) {
      Object.assign(nextSegmentMetrics, p.segmentMetricsUpsert);
    }
  }

  // Predictive control
  let nextPredictive = currentSnapshot.predictiveControl;
  if (p.predictiveControl === null) {
    nextPredictive = undefined;
  } else if (p.predictiveControl) {
    const prevPred = currentSnapshot.predictiveControl;
    const nextTrafficStates =
      p.predictiveControl.trafficStatesUpsert || p.predictiveControl.trafficStatesRemoved
        ? { ...(prevPred?.trafficStates ?? {}) }
        : prevPred?.trafficStates ?? {};
    if (p.predictiveControl.trafficStatesRemoved) {
      for (const id of p.predictiveControl.trafficStatesRemoved) {
        delete nextTrafficStates[id];
      }
    }
    if (p.predictiveControl.trafficStatesUpsert) {
      Object.assign(nextTrafficStates, p.predictiveControl.trafficStatesUpsert);
    }
    nextPredictive = {
      activeCameraIntersections:
        p.predictiveControl.activeCameraIntersections ?? prevPred?.activeCameraIntersections ?? [],
      fallbackIntersections:
        p.predictiveControl.fallbackIntersections ?? prevPred?.fallbackIntersections ?? [],
      manualIntersections:
        p.predictiveControl.manualIntersections ?? prevPred?.manualIntersections ?? [],
      totalRejectedPackets:
        p.predictiveControl.totalRejectedPackets ?? prevPred?.totalRejectedPackets ?? 0,
      lastRejectionReason:
        p.predictiveControl.lastRejectionReason !== undefined
          ? p.predictiveControl.lastRejectionReason
          : prevPred?.lastRejectionReason ?? null,
      trafficStates: nextTrafficStates,
      downstreamForecasts:
        p.predictiveControl.downstreamForecasts ?? prevPred?.downstreamForecasts ?? [],
    };
  }

  // Explainable AI
  let nextXai = currentSnapshot.explainableAi;
  if (p.explainableAi === null) {
    nextXai = undefined;
  } else if (p.explainableAi && currentSnapshot.explainableAi) {
    const prevXai = currentSnapshot.explainableAi;
    const xp = p.explainableAi;

    let nextLatestDecisions = prevXai.latestDecisionsByIntersection;
    if (xp.latestDecisionsUpsert || xp.latestDecisionsRemoved) {
      nextLatestDecisions = { ...prevXai.latestDecisionsByIntersection };
      for (const id of xp.latestDecisionsRemoved ?? []) {
        delete nextLatestDecisions[id];
      }
      if (xp.latestDecisionsUpsert) {
        Object.assign(nextLatestDecisions, xp.latestDecisionsUpsert);
      }
    }

    let nextRootCauses = prevXai.rootCauseByIntersection;
    if (xp.rootCauseUpsert || xp.rootCauseRemoved || xp.rootCauseAnalyzedAtIsoSync) {
      nextRootCauses = { ...prevXai.rootCauseByIntersection };
      for (const id of xp.rootCauseRemoved ?? []) {
        delete nextRootCauses[id];
      }
      if (xp.rootCauseAnalyzedAtIsoSync) {
        const { ids, analyzedAtIso } = xp.rootCauseAnalyzedAtIsoSync;
        for (const id of ids) {
          const existing = nextRootCauses[id];
          if (existing) {
            nextRootCauses[id] = { ...existing, analyzedAtIso };
          }
        }
      }
      if (xp.rootCauseUpsert) {
        Object.assign(nextRootCauses, xp.rootCauseUpsert);
      }
    }

    let nextPredictionAccuracy = xp.predictionAccuracy ?? prevXai.predictionAccuracy;
    if (!xp.predictionAccuracy && xp.predictionAccuracyEvaluatedAtIso) {
      nextPredictionAccuracy = {
        ...prevXai.predictionAccuracy,
        evaluatedAtIso: xp.predictionAccuracyEvaluatedAtIso,
      };
    }

    let nextTopCongested = xp.topCongestedRootCauses ?? prevXai.topCongestedRootCauses;
    if (!xp.topCongestedRootCauses && xp.topCongestedAnalyzedAtIso !== undefined) {
      nextTopCongested = prevXai.topCongestedRootCauses.map((item) => ({
        ...item,
        analyzedAtIso: xp.topCongestedAnalyzedAtIso!,
      }));
    }

    nextXai = {
      activeConfigVersion: xp.activeConfigVersion ?? prevXai.activeConfigVersion,
      activeParameters: xp.activeParameters ?? prevXai.activeParameters,
      latestDecisionsByIntersection: nextLatestDecisions,
      recentDecisions: xp.recentDecisions ?? prevXai.recentDecisions,
      predictionAccuracy: nextPredictionAccuracy,
      rootCauseByIntersection: nextRootCauses,
      topCongestedRootCauses: nextTopCongested,
    };
  } else if (p.explainableAi && !currentSnapshot.explainableAi) {
    const xp = p.explainableAi;
    if (
      xp.activeConfigVersion &&
      xp.activeParameters &&
      xp.recentDecisions &&
      xp.predictionAccuracy &&
      xp.topCongestedRootCauses
    ) {
      nextXai = {
        activeConfigVersion: xp.activeConfigVersion,
        activeParameters: xp.activeParameters,
        latestDecisionsByIntersection: xp.latestDecisionsUpsert ?? {},
        recentDecisions: xp.recentDecisions,
        predictionAccuracy: xp.predictionAccuracy,
        rootCauseByIntersection: xp.rootCauseUpsert ?? {},
        topCongestedRootCauses: xp.topCongestedRootCauses,
      };
    }
  }

  // City-Wide Coordination
  let nextCoord = currentSnapshot.cityWideCoordination;
  if (p.cityWideCoordination === null) {
    nextCoord = undefined;
  } else if (p.cityWideCoordination && currentSnapshot.cityWideCoordination) {
    const prevC = currentSnapshot.cityWideCoordination;
    const cp = p.cityWideCoordination;

    let nextNodeStates = prevC.nodeStates;
    if (cp.nodeStatesUpsert || cp.nodeStatesRemoved) {
      nextNodeStates = { ...prevC.nodeStates };
      for (const id of cp.nodeStatesRemoved ?? []) {
        delete nextNodeStates[id];
      }
      if (cp.nodeStatesUpsert) {
        Object.assign(nextNodeStates, cp.nodeStatesUpsert);
      }
    }

    let nextPropagation = cp.congestionPropagation ?? prevC.congestionPropagation;
    if (!cp.congestionPropagation && cp.congestionPropagationPatch) {
      const pp = cp.congestionPropagationPatch;
      let nextEdges = prevC.congestionPropagation.propagationEdges;
      if (pp.edgesUpsert || pp.edgesRemoved || pp.edgesTimestampSync || pp.edgesOrder) {
        const remSet = new Set(pp.edgesRemoved ?? []);
        const upsertObj = pp.edgesUpsert ?? {};
        const tsSyncSet = new Set(pp.edgesTimestampSync?.keys ?? []);
        const tsSyncIso = pp.edgesTimestampSync?.timestampIso ?? '';
        const edgeByKey = new Map<string, CongestionPropagationEdge>();
        const defaultOrdered: CongestionPropagationEdge[] = [];

        for (const e of prevC.congestionPropagation.propagationEdges) {
          const k = edgeKey(e);
          if (remSet.has(k)) continue;
          let updated = Object.prototype.hasOwnProperty.call(upsertObj, k) ? upsertObj[k] : e;
          if (!Object.prototype.hasOwnProperty.call(upsertObj, k) && tsSyncSet.has(k)) {
            updated = { ...updated, timestampIso: tsSyncIso };
          }
          edgeByKey.set(k, updated);
          defaultOrdered.push(updated);
        }
        for (const [k, added] of Object.entries(upsertObj)) {
          if (!edgeByKey.has(k)) {
            edgeByKey.set(k, added);
            defaultOrdered.push(added);
          }
        }
        if (pp.edgesOrder) {
          const reordered: CongestionPropagationEdge[] = [];
          for (const k of pp.edgesOrder) {
            const found = edgeByKey.get(k);
            if (found) reordered.push(found);
          }
          nextEdges = reordered;
        } else {
          nextEdges = defaultOrdered;
        }
      }
      nextPropagation = {
        timestampIso: pp.timestampIso ?? prevC.congestionPropagation.timestampIso,
        networkRiskLevel: pp.networkRiskLevel ?? prevC.congestionPropagation.networkRiskLevel,
        networkRiskScore: pp.networkRiskScore ?? prevC.congestionPropagation.networkRiskScore,
        propagatingEdgeCount:
          pp.propagatingEdgeCount ?? prevC.congestionPropagation.propagatingEdgeCount,
        activeBottlenecks: pp.activeBottlenecks ?? prevC.congestionPropagation.activeBottlenecks,
        propagationEdges: nextEdges,
        activeDisruptions: pp.activeDisruptions ?? prevC.congestionPropagation.activeDisruptions,
        methodologyNote: pp.methodologyNote ?? prevC.congestionPropagation.methodologyNote,
      };
    }

    let nextBalance = cp.regionalBalance ?? prevC.regionalBalance;
    if (!cp.regionalBalance && cp.regionalBalanceTimestampIso) {
      nextBalance = {
        ...prevC.regionalBalance,
        timestampIso: cp.regionalBalanceTimestampIso,
      };
    }

    nextCoord = {
      tick: cp.tick ?? prevC.tick,
      timestampIso: cp.timestampIso ?? prevC.timestampIso,
      cooperativeModeEnabled: cp.cooperativeModeEnabled ?? prevC.cooperativeModeEnabled,
      overallStatus: cp.overallStatus ?? prevC.overallStatus,
      connectedIntersectionCount:
        cp.connectedIntersectionCount ?? prevC.connectedIntersectionCount,
      freshNeighborLinksCount: cp.freshNeighborLinksCount ?? prevC.freshNeighborLinksCount,
      staleOrDisconnectedLinksCount:
        cp.staleOrDisconnectedLinksCount ?? prevC.staleOrDisconnectedLinksCount,
      neighborMessages: cp.neighborMessages ?? prevC.neighborMessages,
      nodeStates: nextNodeStates,
      corridorPlans: cp.corridorPlans ?? prevC.corridorPlans,
      congestionPropagation: nextPropagation,
      emergencyCorridorPlans: cp.emergencyCorridorPlans ?? prevC.emergencyCorridorPlans,
      emergencyConflicts: cp.emergencyConflicts ?? prevC.emergencyConflicts,
      regionalBalance: nextBalance,
      routeRedistribution: cp.routeRedistribution ?? prevC.routeRedistribution,
      latestExplanations: cp.latestExplanations ?? prevC.latestExplanations,
      safetyInvariantsVerified: cp.safetyInvariantsVerified ?? prevC.safetyInvariantsVerified,
      activeSafetyViolations: cp.activeSafetyViolations ?? prevC.activeSafetyViolations,
      dataSource: cp.dataSource ?? prevC.dataSource,
    };
  } else if (p.cityWideCoordination && !currentSnapshot.cityWideCoordination) {
    const cp = p.cityWideCoordination;
    if (
      cp.tick !== undefined &&
      cp.timestampIso &&
      cp.overallStatus &&
      cp.neighborMessages &&
      cp.corridorPlans &&
      cp.congestionPropagation &&
      cp.emergencyCorridorPlans &&
      cp.emergencyConflicts &&
      cp.regionalBalance &&
      cp.routeRedistribution &&
      cp.latestExplanations &&
      cp.dataSource
    ) {
      nextCoord = {
        tick: cp.tick,
        timestampIso: cp.timestampIso,
        cooperativeModeEnabled: cp.cooperativeModeEnabled ?? false,
        overallStatus: cp.overallStatus,
        connectedIntersectionCount: cp.connectedIntersectionCount ?? 0,
        freshNeighborLinksCount: cp.freshNeighborLinksCount ?? 0,
        staleOrDisconnectedLinksCount: cp.staleOrDisconnectedLinksCount ?? 0,
        neighborMessages: cp.neighborMessages,
        nodeStates: cp.nodeStatesUpsert ?? {},
        corridorPlans: cp.corridorPlans,
        congestionPropagation: cp.congestionPropagation,
        emergencyCorridorPlans: cp.emergencyCorridorPlans,
        emergencyConflicts: cp.emergencyConflicts,
        regionalBalance: cp.regionalBalance,
        routeRedistribution: cp.routeRedistribution,
        latestExplanations: cp.latestExplanations,
        safetyInvariantsVerified: cp.safetyInvariantsVerified ?? true,
        activeSafetyViolations: cp.activeSafetyViolations ?? 0,
        dataSource: cp.dataSource,
      };
    }
  }

  return {
    ok: true,
    snapshot: {
      tick: envelope.tick,
      timestampIso: envelope.timestampIso,
      running: p.running ?? currentSnapshot.running,
      speedMultiplier: p.speedMultiplier ?? currentSnapshot.speedMultiplier,
      demandMultiplier: p.demandMultiplier ?? currentSnapshot.demandMultiplier,
      networkControlMode: p.networkControlMode ?? currentSnapshot.networkControlMode,
      spillbackGuardEnabled: p.spillbackGuardEnabled ?? currentSnapshot.spillbackGuardEnabled,
      dataSource: p.dataSource ?? currentSnapshot.dataSource,
      vehicles: nextVehicles,
      signals: nextSignals,
      segmentMetrics: nextSegmentMetrics,
      activeEmergencies: p.activeEmergencies ?? currentSnapshot.activeEmergencies,
      closedSegmentIds: p.closedSegmentIds ?? currentSnapshot.closedSegmentIds,
      activeClosures: p.activeClosures ?? currentSnapshot.activeClosures,
      summary: p.summary ?? currentSnapshot.summary,
      predictiveControl: nextPredictive,
      explainableAi: nextXai,
      cityWideCoordination: nextCoord,
    },
  };
}
