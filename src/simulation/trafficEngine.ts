import { CITY_REGISTRY } from '../cities/cityRegistry.ts';
import type { CityNetworkDefinition } from '../cities/types.ts';
import {
  ALL_RED_CLEARANCE_SECONDS,
  MAX_GREEN_SECONDS,
  MIN_GREEN_SECONDS,
  PEDESTRIAN_MIN_CLEARANCE_SEC,
  YELLOW_CLEARANCE_SECONDS,
  classifyCongestion,
  computeCorridorProgressionOffsets,
  computeNextPhaseDuration,
  computeRoute,
  createSeededRng,
  getEffectiveSegmentCapacity,
} from './algorithms.ts';
import type {
  ActiveClosureInfo,
  ArrivalScheduleEntry,
  BenchmarkResult,
  BenchmarkSeriesPoint,
  BhopalNetworkGraph,
  EmergencyCorridor,
  IntersectionNode,
  RoadSegment,
  SegmentMetrics,
  SignalControlMode,
  SignalState,
  SimulatedVehicle,
  SimulationSnapshot,
  VehicleClass,
} from '../types/traffic.ts';
import type { IntersectionCvTelemetry } from '../cv/types.ts';
import {
  CameraTelemetryManager,
  DEFAULT_STALE_TELEMETRY_SEC,
} from '../predictive/telemetryPipeline.ts';
import type {
  CameraTelemetryPacket,
  DownstreamArrivalForecast,
  IntersectionTrafficStateEstimate,
  PredictiveControlSummary,
  TelemetryIngestionResult,
} from '../predictive/types.ts';
import {
  BASELINE_CONFIG_VERSION,
  DEFAULT_CONTROLLER_PARAMETERS,
  validateControllerParameters,
} from '../explainability/parameters.ts';
import { buildSignalDecisionExplanation } from '../explainability/decisionExplainer.ts';
import { PredictionAccuracyTracker } from '../explainability/predictionAccuracy.ts';
import { analyzeIntersectionCongestionRootCauses } from '../explainability/rootCauseAnalyzer.ts';
import type {
  ControllerParameters,
  ExplainableAiSnapshot,
  IntersectionRootCauseAnalysis,
  PredictionAccuracyReport,
  PredictionHorizonSec,
  SafetyAuditSummary,
  SignalDecisionExplanation,
} from '../explainability/types.ts';
import {
  buildCooperativeDecisionExplanation,
  buildCooperativeNodeStates,
  computeCorridorGreenWavePlans,
  exchangeNeighborStates,
  type NeighborLinkFault,
} from '../coordination/neighborCoordinator.ts';
import {
  analyzeCongestionPropagation,
  computeRegionalDemandBalance,
} from '../coordination/congestionPropagation.ts';
import {
  evaluateEmergencyReplanning,
  planCooperativeEmergencyCorridors,
} from '../coordination/emergencyCorridor.ts';
import {
  computeBalancedCorridorRoutes,
  selectDistributedVehicleRoute,
  summarizeRouteRedistribution,
} from '../coordination/dynamicRerouting.ts';
import type {
  BalancedRoutePlan,
  CityWideCoordinationSnapshot,
  CoordinationHealthStatus,
  CooperativeDecisionExplanation,
  CooperativeNodeState,
  CorridorGreenWavePlan,
  EmergencyConflictResolution,
  EmergencyCorridorPlan,
  NeighborStateMessage,
} from '../coordination/types.ts';

interface VehicleProfile {
  cls: VehicleClass;
  weight: number;
  speedFactor: number;
  pcuWeight: number;
  lengthMeters: number;
}

const VEHICLE_PROFILES: VehicleProfile[] = [
  { cls: 'two_wheeler', weight: 0.42, speedFactor: 1.02, pcuWeight: 0.6, lengthMeters: 2.5 },
  { cls: 'car', weight: 0.34, speedFactor: 1.0, pcuWeight: 1.0, lengthMeters: 4.5 },
  { cls: 'auto', weight: 0.14, speedFactor: 0.8, pcuWeight: 0.9, lengthMeters: 3.2 },
  { cls: 'bus', weight: 0.1, speedFactor: 0.7, pcuWeight: 2.8, lengthMeters: 11.0 },
];

const PROFILE_BY_CLASS: Record<VehicleClass, VehicleProfile> = {
  two_wheeler: VEHICLE_PROFILES[0],
  car: VEHICLE_PROFILES[1],
  auto: VEHICLE_PROFILES[2],
  bus: VEHICLE_PROFILES[3],
  ambulance: { cls: 'ambulance', weight: 0, speedFactor: 1.15, pcuWeight: 1.5, lengthMeters: 6.0 },
  fire_tender: { cls: 'fire_tender', weight: 0, speedFactor: 1.05, pcuWeight: 2.5, lengthMeters: 9.0 },
};

function toNetworkGraph(city: CityNetworkDefinition): BhopalNetworkGraph {
  return {
    city: city.displayName,
    center: [city.center[0], city.center[1]],
    defaultZoom: city.defaultZoom,
    dataSource: city.metadata.dataSource,
    intersections: [...city.intersections],
    segments: [...city.segments],
  };
}

function interpolatePolyline(
  waypoints: [number, number][],
  progress: number,
  reverse: boolean,
): { lat: number; lng: number; headingDeg: number } {
  const pts = reverse ? [...waypoints].reverse() : waypoints;
  if (pts.length < 2) {
    return { lat: pts[0][0], lng: pts[0][1], headingDeg: 0 };
  }

  const clamped = Math.max(0, Math.min(1, progress));
  const cumulative: number[] = [0];
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const dLat = pts[i + 1][0] - pts[i][0];
    const dLng = (pts[i + 1][1] - pts[i][1]) * Math.cos((pts[i][0] * Math.PI) / 180);
    total += Math.hypot(dLat, dLng);
    cumulative.push(total);
  }
  if (total <= 0) {
    return { lat: pts[0][0], lng: pts[0][1], headingDeg: 0 };
  }

  const targetDist = clamped * total;
  let idx = 0;
  while (idx < pts.length - 2 && cumulative[idx + 1] < targetDist) {
    idx++;
  }
  const segStart = cumulative[idx];
  const segLen = cumulative[idx + 1] - segStart;
  const localT = segLen > 0 ? Math.max(0, Math.min(1, (targetDist - segStart) / segLen)) : 0;

  const [lat1, lng1] = pts[idx];
  const [lat2, lng2] = pts[idx + 1];

  const lat = lat1 + (lat2 - lat1) * localT;
  const lng = lng1 + (lng2 - lng1) * localT;
  const headingDeg = (Math.atan2(lng2 - lng1, lat2 - lat1) * 180) / Math.PI;
  return { lat, lng, headingDeg };
}

/**
 * Generates an immutable, deterministic arrival schedule shared identically across controllers.
 */
export function generateDeterministicArrivalSchedule(params: {
  seed: number;
  demandMultiplier: number;
  steps: number;
  initialCount?: number;
  city?: CityNetworkDefinition;
}): ArrivalScheduleEntry[] {
  const activeCity = params.city ?? CITY_REGISTRY.getDefaultCity();
  const { seed, demandMultiplier, steps, initialCount = Math.round(55 * demandMultiplier) } = params;
  const rng = createSeededRng(seed);
  const nodes = activeCity.intersections;

  // Concentrate 45% of peak trips along major central hubs so realistic queues & spillback form
  const highDemandHubs =
    activeCity.highDemandHubIds.length > 0
      ? activeCity.highDemandHubIds
      : nodes.slice(0, Math.min(6, nodes.length)).map((n) => n.id);

  const pickNode = () => {
    if (rng() < 0.45) {
      return highDemandHubs[Math.floor(rng() * highDemandHubs.length)];
    }
    return nodes[Math.floor(rng() * nodes.length)].id;
  };

  const pickClass = (): VehicleClass => {
    const r = rng();
    let acc = 0;
    for (const p of VEHICLE_PROFILES) {
      acc += p.weight;
      if (r <= acc) return p.cls;
    }
    return 'car';
  };

  const schedule: ArrivalScheduleEntry[] = [];

  const pushTrip = (spawnTick: number) => {
    const originId = pickNode();
    let destinationId = pickNode();
    if (destinationId === originId) {
      const idx = nodes.findIndex((n) => n.id === originId);
      destinationId = nodes[(idx + 4) % nodes.length].id;
    }
    schedule.push({
      spawnTick,
      originId,
      destinationId,
      vehicleClass: pickClass(),
    });
  };

  for (let i = 0; i < initialCount; i++) {
    pushTrip(0);
  }

  const arrivalsPerTick = Math.max(1, Math.round(1.4 * demandMultiplier));
  for (let t = 1; t <= steps; t++) {
    for (let k = 0; k < arrivalsPerTick; k++) {
      if (rng() < Math.min(0.95, 0.52 * demandMultiplier)) {
        pushTrip(t);
      }
    }
  }

  return schedule;
}

export class UrbanFlowSimulationEngine {
  public tick = 0;
  public running = true;
  public speedMultiplier = 1;
  public demandMultiplier = 1.0;
  public networkControlMode: SignalControlMode = 'adaptive';
  public spillbackGuardEnabled = true;

  private rng: () => number;
  private vehicleSeq = 1;
  private totalSpawned = 0;
  private vehicles: SimulatedVehicle[] = [];
  private signals: Record<string, SignalState> = {};
  private segmentMetrics: Record<string, SegmentMetrics> = {};
  private activeClosures = new Map<string, ActiveClosureInfo>();
  private activeEmergencies: EmergencyCorridor[] = [];
  private completedTrips = 0;
  private reroutedTrips = 0;
  private cancelledTrips = 0;
  private completedTravelTimeSum = 0;
  private emergencyCompletedTravelSec: number | null = null;
  private spillbackEventsCount = 0;
  private manualOverrides = new Map<
    string,
    { controlMode: SignalControlMode; greenNsSeconds: number; greenEwSeconds: number; spillbackGuard: boolean }
  >();

  // Optional immutable schedule for scientifically fair benchmarks
  private externalSchedule: ArrivalScheduleEntry[] | null = null;
  private scheduleCursor = 0;

  // City Network Configuration (parameterized via CityRegistry, defaulting to Bhopal)
  public readonly city: CityNetworkDefinition;
  private readonly cityGraph: BhopalNetworkGraph;
  private readonly intersectionById: Map<string, IntersectionNode>;
  private readonly segmentById: Map<string, RoadSegment>;
  private readonly corridorOffsets: Record<string, number>;

  // Module 5: Camera-Driven Predictive Traffic Control state
  private telemetryManager: CameraTelemetryManager;
  private deterministicBaseMs: number | null = null;
  private pureSimQueues: Record<string, { NS: number; EW: number }> = {};
  private trafficStates: Record<string, IntersectionTrafficStateEstimate> = {};
  private downstreamForecasts: DownstreamArrivalForecast[] = [];

  // Module 6: Explainable AI, Prediction Accuracy, Root-Cause Analysis, Bounded Parameters & Safety Audit
  private activeControllerParams: ControllerParameters = { ...DEFAULT_CONTROLLER_PARAMETERS };
  private activeConfigVersion = BASELINE_CONFIG_VERSION;
  private latestDecisionsByIntersection: Record<string, SignalDecisionExplanation> = {};
  private recentDecisions: SignalDecisionExplanation[] = [];
  private predictionTracker = new PredictionAccuracyTracker(1);
  private previousTotalQueueByIntersection: Record<string, number> = {};
  private cameraControlledPhaseDecisions = 0;
  private fallbackPhaseDecisions = 0;
  private safetyAudit: SafetyAuditSummary = {
    totalPhaseTransitions: 0,
    conflictingGreenViolations: 0,
    missingClearanceViolations: 0,
    minGreenViolations: 0,
    maxGreenViolations: 0,
    spillbackGateViolations: 0,
    totalViolations: 0,
    safetyPassed: true,
  };

  // Module 7: Multi-Intersection Cooperative Intelligence & City-Wide Coordination
  private cooperativeModeEnabled = false;
  private neighborFaults = new Map<string, NeighborLinkFault>();
  private divertedLoadBySegment = new Map<string, number>();
  private vehicleLastRerouteTick = new Map<string, number>();
  private activeDiversionsCount = 0;
  private hysteresisSuppressedCount = 0;
  private previousZoneUtilization: Record<string, number> = {};
  private previousCorridorProgression: Record<string, number> = {};
  private replannedEmergencyReasons = new Map<string, string>();
  private latestCooperativeNodeStates: Record<string, CooperativeNodeState> = {};
  private latestCorridorPlans: CorridorGreenWavePlan[] = [];
  private latestNeighborMessages: NeighborStateMessage[] = [];
  private latestEmergencyCorridorPlans: EmergencyCorridorPlan[] = [];
  private latestEmergencyConflicts: EmergencyConflictResolution[] = [];
  private cooperativeExplanations: CooperativeDecisionExplanation[] = [];
  private redWaitTicksByIntersectionAxis: Record<string, { NS: number; EW: number }> = {};
  private starvationViolationsCount = 0;

  constructor(
    seed = 202604,
    initialControlMode: SignalControlMode = 'adaptive',
    externalSchedule?: ArrivalScheduleEntry[],
    deterministicBaseMs?: number,
    staleThresholdSec?: number,
    initialControllerParams?: ControllerParameters,
    initialConfigVersion?: string,
    enableCooperativeCoordination = false,
    city?: CityNetworkDefinition,
  ) {
    this.city = city ?? CITY_REGISTRY.getDefaultCity();
    this.cityGraph = toNetworkGraph(this.city);
    this.intersectionById = new Map(this.city.intersections.map((n) => [n.id, n]));
    this.segmentById = new Map(this.city.segments.map((s) => [s.id, s]));
    this.corridorOffsets = computeCorridorProgressionOffsets(
      this.cityGraph,
      this.city.referenceHubIntersectionId,
    );
    this.telemetryManager = new CameraTelemetryManager(
      staleThresholdSec ?? DEFAULT_STALE_TELEMETRY_SEC,
      this.city,
    );

    this.rng = createSeededRng(seed);
    this.networkControlMode = initialControlMode;
    this.cooperativeModeEnabled = enableCooperativeCoordination;
    this.externalSchedule = externalSchedule ? [...externalSchedule] : null;
    if (deterministicBaseMs !== undefined) {
      this.deterministicBaseMs = deterministicBaseMs;
    }
    if (initialControllerParams) {
      this.activeControllerParams = validateControllerParameters(initialControllerParams, {
        strict: false,
      }).parameters;
    }
    if (initialConfigVersion) {
      this.activeConfigVersion = initialConfigVersion;
    }
    this.initializeSignals();
    this.recomputeSegmentMetrics();
    if (this.externalSchedule) {
      this.spawnScheduledForTick(0);
    } else {
      const initCount =
        this.city.intersections.length === 14
          ? 64
          : Math.max(64, Math.round((this.city.intersections.length / 14) * 64));
      this.seedInitialVehicles(initCount);
    }
    this.recomputePredictiveStates(this.getCurrentClockMs());
    this.recomputeCooperativeCoordination(this.getCurrentClockMs());
    this.seedInitialDecisionExplanations();
  }

  public getCityId(): string {
    return this.city.cityId;
  }

  public setCooperativeCoordinationEnabled(enabled: boolean): void {
    this.cooperativeModeEnabled = Boolean(enabled);
    this.recomputeCooperativeCoordination(this.getCurrentClockMs());
  }

  public isCooperativeCoordinationEnabled(): boolean {
    return this.cooperativeModeEnabled;
  }

  public injectNeighborFault(fault: NeighborLinkFault): void {
    if (!this.intersectionById.has(fault.intersectionId)) {
      throw new Error(`Unknown intersectionId: ${fault.intersectionId}`);
    }
    this.neighborFaults.set(fault.intersectionId, fault);
    this.recomputeCooperativeCoordination(this.getCurrentClockMs());
  }

  public clearNeighborFaults(intersectionId?: string): void {
    if (intersectionId) {
      this.neighborFaults.delete(intersectionId);
    } else {
      this.neighborFaults.clear();
    }
    this.recomputeCooperativeCoordination(this.getCurrentClockMs());
  }

  public getStarvationViolationsCount(): number {
    return this.starvationViolationsCount;
  }

  public getBalancedRoutes(params: {
    originId: string;
    destinationId: string;
    algorithm: 'dijkstra' | 'astar';
  }): BalancedRoutePlan {
    return computeBalancedCorridorRoutes({
      originId: params.originId,
      destinationId: params.destinationId,
      algorithm: params.algorithm,
      segmentMetrics: this.segmentMetrics,
      signals: this.signals,
      closures: this.activeClosures,
      trafficStates: this.trafficStates,
      divertedLoadBySegment: this.divertedLoadBySegment,
      nowIso: new Date(this.getCurrentClockMs()).toISOString(),
      city: this.city,
    });
  }

  public setControllerParameters(
    params: Partial<ControllerParameters>,
    versionLabel = 'custom-active',
  ): { parameters: ControllerParameters; versionLabel: string } {
    const validated = validateControllerParameters(params, { strict: false });
    this.activeControllerParams = { ...validated.parameters };
    this.activeConfigVersion = versionLabel.trim().slice(0, 48) || 'custom-active';
    return {
      parameters: { ...this.activeControllerParams },
      versionLabel: this.activeConfigVersion,
    };
  }

  public resetControllerParameters(): { parameters: ControllerParameters; versionLabel: string } {
    this.activeControllerParams = { ...DEFAULT_CONTROLLER_PARAMETERS };
    this.activeConfigVersion = BASELINE_CONFIG_VERSION;
    return {
      parameters: { ...this.activeControllerParams },
      versionLabel: this.activeConfigVersion,
    };
  }

  public getControllerParameters(): { parameters: ControllerParameters; versionLabel: string } {
    return {
      parameters: { ...this.activeControllerParams },
      versionLabel: this.activeConfigVersion,
    };
  }

  public getSafetyAudit(): SafetyAuditSummary {
    return { ...this.safetyAudit };
  }

  public getDecisionSourceCounts(): {
    cameraControlledPhaseDecisions: number;
    fallbackPhaseDecisions: number;
  } {
    return {
      cameraControlledPhaseDecisions: this.cameraControlledPhaseDecisions,
      fallbackPhaseDecisions: this.fallbackPhaseDecisions,
    };
  }

  public getPredictionAccuracyReport(): PredictionAccuracyReport {
    return this.predictionTracker.getReport(this.getCurrentClockMs(), this.intersectionById);
  }

  private recordDecisionExplanation(explanation: SignalDecisionExplanation): void {
    this.latestDecisionsByIntersection[explanation.intersectionId] = explanation;
    this.recentDecisions.unshift(explanation);
    if (this.recentDecisions.length > 48) {
      this.recentDecisions.length = 48;
    }
  }

  private seedInitialDecisionExplanations(): void {
    const nowIso = new Date(this.getCurrentClockMs()).toISOString();
    for (const sig of Object.values(this.signals)) {
      const downstreamMaxOcc = this.computeDownstreamOccupancy(sig.intersectionId, sig.activeAxis);
      const plan = computeNextPhaseDuration({
        signal: sig,
        nextAxis: sig.activeAxis,
        downstreamMaxOccupancy: downstreamMaxOcc,
        simClockSec: this.tick,
        mode: sig.controlMode,
        trafficState: this.trafficStates[sig.intersectionId],
        incomingForecasts: this.downstreamForecasts.filter(
          (f) => f.toIntersectionId === sig.intersectionId,
        ),
        controllerParams: this.activeControllerParams,
        configVersion: this.activeConfigVersion,
        recordedAtIso: nowIso,
        intersectionNameOverride: this.intersectionById.get(sig.intersectionId)?.name,
      });
      this.latestDecisionsByIntersection[sig.intersectionId] = plan.explanation;
      this.previousTotalQueueByIntersection[sig.intersectionId] =
        sig.queueByAxis.NS + sig.queueByAxis.EW;
    }
  }

  private updatePredictionsAndObservations(stepClockMs: number): void {
    const horizons: PredictionHorizonSec[] = [15, 30, 60];

    // 1. Match actual observed queues against previously recorded predictions targeting this tick
    for (const sig of Object.values(this.signals)) {
      this.predictionTracker.observeActual({
        intersectionId: sig.intersectionId,
        approachAxis: 'NS',
        observedTick: this.tick,
        observedAtMs: stepClockMs,
        actualValue: sig.queueByAxis.NS,
        metricKind: 'queue_vehicles',
      });
      this.predictionTracker.observeActual({
        intersectionId: sig.intersectionId,
        approachAxis: 'EW',
        observedTick: this.tick,
        observedAtMs: stepClockMs,
        actualValue: sig.queueByAxis.EW,
        metricKind: 'queue_vehicles',
      });
    }

    // 2. Every 5 ticks, issue new 15s / 30s / 60s forecasts strictly tagged by active source
    if (this.tick > 0 && this.tick % 5 === 0) {
      for (const sig of Object.values(this.signals)) {
        const ts = this.trafficStates[sig.intersectionId];
        const useCv =
          ts?.activeControlSource === 'REAL_CV_INFERENCE' &&
          !ts.fallbackActive &&
          ts.cameraDerived !== null;
        const source: 'REAL_CV_INFERENCE' | 'SIMULATION' = useCv
          ? 'REAL_CV_INFERENCE'
          : 'SIMULATION';

        const incomingNs = this.downstreamForecasts
          .filter((f) => f.toIntersectionId === sig.intersectionId && f.axis === 'NS')
          .reduce((sum, f) => sum + f.expectedVehiclesNext30s, 0);
        const incomingEw = this.downstreamForecasts
          .filter((f) => f.toIntersectionId === sig.intersectionId && f.axis === 'EW')
          .reduce((sum, f) => sum + f.expectedVehiclesNext30s, 0);

        for (const axis of ['NS', 'EW'] as const) {
          const currentQueue = sig.queueByAxis[axis];
          const incoming30s = axis === 'NS' ? incomingNs : incomingEw;
          const cvArrivalRate = useCv && ts?.cameraDerived
            ? ts.cameraDerived.arrivalRateVehPerMin[axis]
            : 0;
          const isCurrentlyGreen = sig.phase === 'GREEN' && sig.activeAxis === axis;
          const dischargeRatePer30s = isCurrentlyGreen ? 4.5 : 1.8;

          for (const horizonSec of horizons) {
            const hScale = horizonSec / 30;
            const arrivalContribution = useCv
              ? Math.max(incoming30s * hScale * 0.45, (cvArrivalRate / 2) * hScale * 0.35)
              : incoming30s * hScale * 0.4 + (sig.occupancyPct / 100) * 1.4 * hScale;
            const predictedQueue = Math.max(
              0,
              currentQueue * Math.max(0.35, 1 - 0.15 * hScale) +
                arrivalContribution -
                dischargeRatePer30s * 0.25 * hScale,
            );
            this.predictionTracker.recordPrediction({
              intersectionId: sig.intersectionId,
              approachAxis: axis,
              horizonSec,
              issuedTick: this.tick,
              issuedAtMs: stepClockMs,
              predictedValue: predictedQueue,
              metricKind: 'queue_vehicles',
              dataSource: source,
              confidence: useCv && ts ? ts.confidence : null,
            });
          }
        }
      }
    }
  }

  public getCurrentClockMs(): number {
    return this.deterministicBaseMs !== null
      ? this.deterministicBaseMs + this.tick * 1000
      : Date.now();
  }

  public setDeterministicClock(baseMs: number): void {
    this.deterministicBaseMs = baseMs;
  }

  private initializeSignals() {
    this.signals = {};
    this.city.intersections.forEach((node, idx) => {
      const offsetSeconds = this.corridorOffsets[node.id] ?? 0;
      const startAxis: 'NS' | 'EW' = idx % 2 === 0 ? 'NS' : 'EW';
      const nextAxis: 'NS' | 'EW' = startAxis === 'NS' ? 'EW' : 'NS';
      const initialGreen = Math.max(MIN_GREEN_SECONDS, Math.min(35, 18 + (offsetSeconds % 16)));
      this.signals[node.id] = {
        intersectionId: node.id,
        controlMode: this.networkControlMode,
        activeAxis: startAxis,
        nextAxis,
        phase: 'GREEN',
        remainingSeconds: initialGreen,
        elapsedInPhaseSeconds: 0,
        greenNsSeconds: 30,
        greenEwSeconds: 30,
        minGreenSeconds: MIN_GREEN_SECONDS,
        maxGreenSeconds: MAX_GREEN_SECONDS,
        pedestrianMinClearanceSec: PEDESTRIAN_MIN_CLEARANCE_SEC,
        spillbackGuard: this.spillbackGuardEnabled,
        spillbackGated: false,
        emergencyPreempted: false,
        emergencyTargetAxis: null,
        recoveryPending: false,
        recoveryTargetAxis: null,
        emergencyRecoverySec: 0,
        offsetSeconds,
        directionalCounts: { N: 0, S: 0, E: 0, W: 0 },
        queueByAxis: { NS: 0, EW: 0 },
        occupancyPct: 0,
        lastDecisionReason: `Initialized (hub progression offset ${offsetSeconds}s)`,
        activeControlSource: this.networkControlMode === 'manual' ? 'MANUAL' : 'SIMULATION',
      };
      this.pureSimQueues[node.id] = { NS: 0, EW: 0 };
      this.redWaitTicksByIntersectionAxis[node.id] = { NS: 0, EW: 0 };
    });
  }

  private pickVehicleProfile(): VehicleProfile {
    const r = this.rng();
    let acc = 0;
    for (const p of VEHICLE_PROFILES) {
      acc += p.weight;
      if (r <= acc) return p;
    }
    return VEHICLE_PROFILES[0];
  }

  private findSegmentBetween(
    a: string,
    b: string,
  ): { segment: RoadSegment; direction: 'forward' | 'reverse' } | null {
    for (const seg of this.city.segments) {
      if (seg.fromId === a && seg.toId === b) return { segment: seg, direction: 'forward' };
      if (seg.bidirectional && seg.toId === a && seg.fromId === b) {
        return { segment: seg, direction: 'reverse' };
      }
    }
    return null;
  }

  private spawnSpecificVehicle(
    originId: string,
    destinationId: string,
    vehicleClass: VehicleClass,
    initialProgress = 0.02,
  ): SimulatedVehicle | null {
    let route = computeRoute({
      originId,
      destinationId,
      algorithm: 'astar',
      segmentMetrics: this.segmentMetrics,
      signals: this.signals,
      closuresBySegment: this.activeClosures,
      graph: this.cityGraph,
    });

    if (this.cooperativeModeEnabled) {
      const distributed = selectDistributedVehicleRoute({
        vehicleSeqHash: this.vehicleSeq,
        originId,
        destinationId,
        segmentMetrics: this.segmentMetrics,
        signals: this.signals,
        closures: this.activeClosures,
        trafficStates: this.trafficStates,
        divertedLoadBySegment: this.divertedLoadBySegment,
        city: this.city,
      });
      if (distributed.selectedRoute.reachable) {
        if (distributed.selectedRoute.segmentIds.join('>') !== route.segmentIds.join('>')) {
          this.activeDiversionsCount += 1;
          for (const segId of distributed.selectedRoute.segmentIds) {
            this.divertedLoadBySegment.set(segId, (this.divertedLoadBySegment.get(segId) ?? 0) + 1);
          }
        }
        route = distributed.selectedRoute;
      }
    }

    if (!route.reachable || route.nodeIds.length < 2) return null;

    const firstLeg = this.findSegmentBetween(route.nodeIds[0], route.nodeIds[1]);
    if (!firstLeg) return null;

    const profile = PROFILE_BY_CLASS[vehicleClass] ?? VEHICLE_PROFILES[1];
    const maxSpeedKmh = Math.round(firstLeg.segment.speedLimitKmh * profile.speedFactor);
    const pos = interpolatePolyline(
      firstLeg.segment.waypoints,
      initialProgress,
      firstLeg.direction === 'reverse',
    );

    const vehicle: SimulatedVehicle = {
      id: `SIM-${String(this.vehicleSeq++).padStart(4, '0')}`,
      vehicleClass,
      pcuWeight: profile.pcuWeight,
      segmentId: firstLeg.segment.id,
      direction: firstLeg.direction,
      progress: initialProgress,
      speedKmh: maxSpeedKmh * 0.72,
      maxSpeedKmh,
      waitSeconds: 0,
      travelSeconds: 0,
      routeNodeIds: route.nodeIds,
      routeIndex: 0,
      lat: pos.lat,
      lng: pos.lng,
      headingDeg: pos.headingDeg,
      isEmergency: false,
    };

    this.vehicles.push(vehicle);
    this.totalSpawned += 1;
    return vehicle;
  }

  private spawnScheduledForTick(targetTick: number) {
    if (!this.externalSchedule) return;
    while (
      this.scheduleCursor < this.externalSchedule.length &&
      this.externalSchedule[this.scheduleCursor].spawnTick <= targetTick
    ) {
      const entry = this.externalSchedule[this.scheduleCursor++];
      const initProgress = targetTick === 0 ? 0.08 + (this.scheduleCursor % 7) * 0.1 : 0.02;
      this.spawnSpecificVehicle(
        entry.originId,
        entry.destinationId,
        entry.vehicleClass,
        Math.min(0.75, initProgress),
      );
    }
    this.recomputeSegmentMetrics();
  }

  private spawnRandomVehicle(initialProgress = 0.02): SimulatedVehicle | null {
    const nodes = this.city.intersections;
    const hubs =
      this.city.highDemandHubIds.length > 0
        ? this.city.highDemandHubIds
        : nodes.slice(0, Math.min(6, nodes.length)).map((n) => n.id);
    const pickNode = () =>
      this.rng() < 0.45
        ? hubs[Math.floor(this.rng() * hubs.length)]
        : nodes[Math.floor(this.rng() * nodes.length)].id;

    const originId = pickNode();
    let destId = pickNode();
    if (destId === originId) {
      const idx = nodes.findIndex((n) => n.id === originId);
      destId = nodes[(idx + 5) % nodes.length].id;
    }

    const profile = this.pickVehicleProfile();
    return this.spawnSpecificVehicle(originId, destId, profile.cls, initialProgress);
  }

  private seedInitialVehicles(count: number) {
    for (let i = 0; i < count; i++) {
      this.spawnRandomVehicle(0.08 + this.rng() * 0.72);
    }
    this.recomputeSegmentMetrics();
  }

  public setControlMode(mode: SignalControlMode) {
    this.networkControlMode = mode;
    for (const id of Object.keys(this.signals)) {
      if (!this.manualOverrides.has(id)) {
        this.signals[id].controlMode = mode;
      }
    }
  }

  public setSpillbackGuard(enabled: boolean) {
    this.spillbackGuardEnabled = enabled;
    for (const id of Object.keys(this.signals)) {
      if (!this.manualOverrides.has(id)) {
        this.signals[id].spillbackGuard = enabled;
      }
    }
  }

  /**
   * Applies a validated operator override without ever violating min/max green or jumping conflicting phases.
   */
  public applyIntersectionOverride(params: {
    intersectionId: string;
    controlMode: SignalControlMode;
    greenNsSeconds: number;
    greenEwSeconds: number;
    spillbackGuard: boolean;
  }) {
    if (!this.intersectionById.has(params.intersectionId)) {
      throw new Error(`Unknown intersectionId: ${params.intersectionId}`);
    }
    if (
      params.greenNsSeconds < MIN_GREEN_SECONDS ||
      params.greenNsSeconds > MAX_GREEN_SECONDS ||
      params.greenEwSeconds < MIN_GREEN_SECONDS ||
      params.greenEwSeconds > MAX_GREEN_SECONDS
    ) {
      throw new Error(
        `Unsafe signal timing: green durations must be between ${MIN_GREEN_SECONDS}s (pedestrian minimum) and ${MAX_GREEN_SECONDS}s.`,
      );
    }

    this.manualOverrides.set(params.intersectionId, {
      controlMode: params.controlMode,
      greenNsSeconds: params.greenNsSeconds,
      greenEwSeconds: params.greenEwSeconds,
      spillbackGuard: params.spillbackGuard,
    });

    const sig = this.signals[params.intersectionId];
    if (sig) {
      sig.controlMode = params.controlMode;
      sig.greenNsSeconds = params.greenNsSeconds;
      sig.greenEwSeconds = params.greenEwSeconds;
      sig.spillbackGuard = params.spillbackGuard;
      sig.activeControlSource = params.controlMode === 'manual' ? 'MANUAL' : sig.activeControlSource;
      sig.lastDecisionReason = `[${params.controlMode === 'manual' ? 'MANUAL' : 'SIMULATION'}] Operator override saved (${params.controlMode}: NS ${params.greenNsSeconds}s / EW ${params.greenEwSeconds}s)`;
    }
    this.recomputePredictiveStates(this.getCurrentClockMs());
  }

  /**
   * Module 5: Validates and ingests real Computer Vision telemetry into the predictive
   * traffic state estimator and adaptive signal controller.
   * Rejects invalid, duplicate, stale, future-dated, or error-status telemetry and
   * automatically falls back to SIMULATION on low confidence or failure.
   */
  public ingestCameraTelemetry(
    telemetry: CameraTelemetryPacket | IntersectionCvTelemetry,
    nowMs = this.getCurrentClockMs(),
  ): TelemetryIngestionResult {
    const sig = this.signals[telemetry.intersectionId];
    if (!sig) {
      return this.telemetryManager.ingest(
        {
          cameraId: 'cameraId' in telemetry ? telemetry.cameraId : 'CAM-UNKNOWN',
          intersectionId: telemetry.intersectionId,
          approachDirection: 'approachDirection' in telemetry ? telemetry.approachDirection : 'N',
          sourceModel: telemetry.sourceModel,
          videoFileName: telemetry.videoFileName,
          processingStatus: 'processingStatus' in telemetry ? telemetry.processingStatus : 'active',
          directionCounts: telemetry.directionCounts,
          flowVehPerHr: 'flowVehPerHr' in telemetry ? telemetry.flowVehPerHr : telemetry.totalCrossings * 12,
          totalCrossings: telemetry.totalCrossings,
          estimatedQueueCount: telemetry.estimatedQueueCount,
          activeVehicleCount:
            'activeVehicleCount' in telemetry ? telemetry.activeVehicleCount : telemetry.estimatedQueueCount,
          congestionLevel: telemetry.congestionLevel,
          meanConfidence: telemetry.meanConfidence,
          calibrated: telemetry.calibrated,
          calibratedAvgSpeedKmh: telemetry.calibrated ? telemetry.calibratedAvgSpeedKmh : null,
          measuredAtIso: telemetry.measuredAtIso,
          dataSource: 'REAL_CV_INFERENCE',
        },
        nowMs,
      );
    }

    // Normalize optional Module 4 fields cleanly into full Module 5 packet
    const dc = telemetry.directionCounts;
    const dominantDir =
      (['N', 'S', 'E', 'W'] as const).reduce((best, dir) =>
        dc[dir] > dc[best] ? dir : best,
      'N' as 'N' | 'S' | 'E' | 'W');

    const packet: CameraTelemetryPacket = {
      cameraId:
        'cameraId' in telemetry && telemetry.cameraId
          ? telemetry.cameraId
          : `CAM-${telemetry.intersectionId.toUpperCase()}`,
      intersectionId: telemetry.intersectionId,
      approachDirection:
        'approachDirection' in telemetry && telemetry.approachDirection
          ? telemetry.approachDirection
          : dominantDir,
      sequenceNumber: 'sequenceNumber' in telemetry ? telemetry.sequenceNumber : undefined,
      sourceModel: telemetry.sourceModel,
      videoFileName: telemetry.videoFileName,
      processingStatus:
        'processingStatus' in telemetry && telemetry.processingStatus
          ? telemetry.processingStatus
          : 'active',
      directionCounts: { ...telemetry.directionCounts },
      flowVehPerHr:
        'flowVehPerHr' in telemetry && Number.isFinite(telemetry.flowVehPerHr)
          ? telemetry.flowVehPerHr
          : Math.max(0, telemetry.totalCrossings * 12),
      totalCrossings: telemetry.totalCrossings,
      estimatedQueueCount: telemetry.estimatedQueueCount,
      activeVehicleCount:
        'activeVehicleCount' in telemetry && Number.isFinite(telemetry.activeVehicleCount)
          ? telemetry.activeVehicleCount
          : Math.max(telemetry.estimatedQueueCount, telemetry.totalCrossings > 0 ? 1 : 0),
      congestionLevel: telemetry.congestionLevel,
      meanConfidence: telemetry.meanConfidence,
      calibrated: Boolean(telemetry.calibrated),
      calibratedAvgSpeedKmh: telemetry.calibrated ? telemetry.calibratedAvgSpeedKmh : null,
      measuredAtIso: telemetry.measuredAtIso,
      dataSource: 'REAL_CV_INFERENCE',
    };

    const result = this.telemetryManager.ingest(packet, nowMs);

    if (result.appliedToControl) {
      sig.cvTelemetry = {
        intersectionId: packet.intersectionId,
        sourceModel: packet.sourceModel,
        videoFileName: packet.videoFileName,
        directionCounts: { ...packet.directionCounts },
        totalCrossings: packet.totalCrossings,
        estimatedQueueCount: packet.estimatedQueueCount,
        congestionLevel: packet.congestionLevel,
        meanConfidence: packet.meanConfidence,
        calibrated: packet.calibrated,
        calibratedAvgSpeedKmh: packet.calibrated ? packet.calibratedAvgSpeedKmh : null,
        measuredAtIso: packet.measuredAtIso,
        dataSource: 'REAL_CV_INFERENCE',
      };

      const nsCv = packet.directionCounts.N + packet.directionCounts.S;
      const ewCv = packet.directionCounts.E + packet.directionCounts.W;
      // Reflect validated CV queue pressure into signal intelligence when higher than simulated baseline
      if (packet.estimatedQueueCount > 0) {
        if (nsCv >= ewCv) {
          sig.queueByAxis.NS = Math.max(sig.queueByAxis.NS, packet.estimatedQueueCount);
        } else {
          sig.queueByAxis.EW = Math.max(sig.queueByAxis.EW, packet.estimatedQueueCount);
        }
      }

      const speedNote =
        packet.calibrated && packet.calibratedAvgSpeedKmh !== null
          ? `${packet.calibratedAvgSpeedKmh} km/h calibrated`
          : 'speed uncalibrated';
      sig.lastDecisionReason = `[REAL_CV_INFERENCE] ${packet.cameraId} (${packet.sourceModel}: ${packet.totalCrossings} crossings, queue~${packet.estimatedQueueCount}, ${speedNote})`;
    } else {
      // On rejection / low confidence / failure: NEVER zero simulated queues; show explicit fallback reason
      sig.lastDecisionReason = `[SIMULATION] ${result.message}`;
    }

    this.recomputePredictiveStates(nowMs);
    return {
      ...result,
      state: this.trafficStates[packet.intersectionId],
    };
  }

  /**
   * Explicitly reports camera disconnection, inference error, or staleness and reverts
   * the intersection immediately to safe SIMULATION baseline control.
   */
  public reportCameraFailure(params: {
    intersectionId: string;
    cameraId: string;
    status: 'disconnected' | 'inference_error' | 'stale' | 'idle';
    reason?: string;
    nowMs?: number;
  }): TelemetryIngestionResult {
    const nowMs = params.nowMs ?? this.getCurrentClockMs();
    const res = this.telemetryManager.reportCameraFailure({ ...params, nowMs });
    const sig = this.signals[params.intersectionId];
    if (sig) {
      sig.lastDecisionReason = `[SIMULATION] ${res.message}`;
    }
    this.recomputePredictiveStates(nowMs);
    return {
      ...res,
      state: this.trafficStates[params.intersectionId],
    };
  }

  public getTrafficStates(): Record<string, IntersectionTrafficStateEstimate> {
    return this.trafficStates;
  }

  public getPredictiveSummary(): PredictiveControlSummary {
    const activeCameraIntersections: string[] = [];
    const fallbackIntersections: string[] = [];
    const manualIntersections: string[] = [];

    for (const st of Object.values(this.trafficStates)) {
      if (st.activeControlSource === 'REAL_CV_INFERENCE') {
        activeCameraIntersections.push(st.intersectionId);
      } else if (st.activeControlSource === 'MANUAL') {
        manualIntersections.push(st.intersectionId);
      }
      if (st.fallbackActive) {
        fallbackIntersections.push(st.intersectionId);
      }
    }

    return {
      activeCameraIntersections,
      fallbackIntersections,
      manualIntersections,
      totalRejectedPackets: this.telemetryManager.getRejectedCount(),
      lastRejectionReason: this.telemetryManager.getLastRejectionReason(),
      trafficStates: this.trafficStates,
      downstreamForecasts: this.downstreamForecasts,
    };
  }

  private recomputePredictiveStates(nowMs = this.getCurrentClockMs()): void {
    this.telemetryManager.evaluateFreshness(nowMs);

    const nextStates: Record<string, IntersectionTrafficStateEstimate> = {};
    for (const node of this.city.intersections) {
      const sig = this.signals[node.id];
      if (!sig) continue;
      const pureQ = this.pureSimQueues[node.id] ?? { NS: 0, EW: 0 };
      const simDownNs = this.computeDownstreamOccupancy(node.id, 'NS');
      const simDownEw = this.computeDownstreamOccupancy(node.id, 'EW');

      const state = this.telemetryManager.estimateTrafficState({
        signal: {
          ...sig,
          queueByAxis: { ...pureQ },
        },
        simulatedDownstreamNsOcc: simDownNs,
        simulatedDownstreamEwOcc: simDownEw,
        nowMs,
      });

      nextStates[node.id] = state;
      sig.activeControlSource = state.activeControlSource;
    }

    this.trafficStates = nextStates;
    this.downstreamForecasts = this.telemetryManager.predictDownstreamArrivals({
      trafficStates: nextStates,
      signals: this.signals,
      segmentMetrics: this.segmentMetrics,
      closures: this.activeClosures,
    });
  }

  public setClosedSegments(closures: ActiveClosureInfo[]) {
    this.activeClosures.clear();
    for (const c of closures) {
      if (this.segmentById.has(c.segmentId)) {
        this.activeClosures.set(c.segmentId, {
          segmentId: c.segmentId,
          reason: c.reason,
          severity: c.severity === 'partial' ? 'partial' : 'full',
        });
      }
    }

    // Reroute vehicles currently on or heading toward a FULL-closed segment (never drop as completedTrips!)
    const retained: SimulatedVehicle[] = [];
    for (const v of this.vehicles) {
      const currentClosure = this.activeClosures.get(v.segmentId);
      if (currentClosure?.severity === 'full') {
        const destId = v.routeNodeIds[v.routeNodeIds.length - 1];
        const seg = this.segmentById.get(v.segmentId);
        const startNode = seg
          ? v.direction === 'forward'
            ? seg.fromId
            : seg.toId
          : v.routeNodeIds[0];
        const reroute = computeRoute({
          originId: startNode,
          destinationId: destId,
          algorithm: 'astar',
          segmentMetrics: this.segmentMetrics,
          signals: this.signals,
          closuresBySegment: this.activeClosures,
          graph: this.cityGraph,
        });
        if (reroute.reachable && reroute.nodeIds.length >= 2) {
          const nextLeg = this.findSegmentBetween(reroute.nodeIds[0], reroute.nodeIds[1]);
          if (nextLeg) {
            v.routeNodeIds = reroute.nodeIds;
            v.routeIndex = 0;
            v.segmentId = nextLeg.segment.id;
            v.direction = nextLeg.direction;
            v.progress = 0.04;
            this.reroutedTrips += 1;
            retained.push(v);
            continue;
          }
        }
        // Unreachable destination -> count strictly as cancelledTrips, NOT completedTrips
        this.cancelledTrips += 1;
        continue;
      }
      retained.push(v);
    }

    this.vehicles = retained;
    this.recomputeSegmentMetrics();
  }

  public dispatchEmergency(params: {
    unitCode: string;
    vehicleType: 'ambulance' | 'fire_tender' | 'police_escort';
    originId: string;
    destinationId: string;
  }): EmergencyCorridor | null {
    const route = computeRoute({
      originId: params.originId,
      destinationId: params.destinationId,
      algorithm: 'astar',
      segmentMetrics: this.segmentMetrics,
      signals: this.signals,
      closuresBySegment: this.activeClosures,
      graph: this.cityGraph,
    });

    if (!route.reachable || route.nodeIds.length < 2 || route.segmentIds.length < 1) return null;

    const firstLeg = this.findSegmentBetween(route.nodeIds[0], route.nodeIds[1]);
    if (!firstLeg) return null;

    const pos = interpolatePolyline(
      firstLeg.segment.waypoints,
      0.04,
      firstLeg.direction === 'reverse',
    );
    const vehicleId = `EMG-${String(this.vehicleSeq++).padStart(3, '0')}`;
    const vClass: VehicleClass =
      params.vehicleType === 'fire_tender' ? 'fire_tender' : 'ambulance';
    const profile = PROFILE_BY_CLASS[vClass];

    const emergencyVehicle: SimulatedVehicle = {
      id: vehicleId,
      vehicleClass: vClass,
      pcuWeight: profile.pcuWeight,
      segmentId: firstLeg.segment.id,
      direction: firstLeg.direction,
      progress: 0.04,
      speedKmh: 58,
      maxSpeedKmh: 66,
      waitSeconds: 0,
      travelSeconds: 0,
      routeNodeIds: route.nodeIds,
      routeIndex: 0,
      lat: pos.lat,
      lng: pos.lng,
      headingDeg: pos.headingDeg,
      isEmergency: true,
    };

    this.vehicles.push(emergencyVehicle);
    this.totalSpawned += 1;

    const corridor: EmergencyCorridor = {
      id: `corridor-${Date.now()}-${this.tick}-${this.vehicleSeq}`,
      unitCode: params.unitCode,
      vehicleType: params.vehicleType,
      originId: params.originId,
      destinationId: params.destinationId,
      routeNodeIds: route.nodeIds,
      routeSegmentIds: route.segmentIds,
      vehicleId,
      etaSeconds: Math.max(25, Math.round(route.freeFlowSeconds * 0.88)),
      elapsedSeconds: 0,
      preemptedIntersectionIds: route.nodeIds.slice(1, 3),
      status: 'active',
      startedAtTick: this.tick,
      dataSource: 'SIMULATED',
    };

    this.activeEmergencies.push(corridor);
    // Request safe preemption (transitions conflicting GREEN into YELLOW -> ALL_RED, NEVER flips directly!)
    this.syncEmergencyPreemptionRequests();
    return corridor;
  }

  public clearEmergency(corridorId: string) {
    const target = this.activeEmergencies.find((c) => c.id === corridorId);
    if (!target) return;
    const hadVehicle = this.vehicles.some((v) => v.id === target.vehicleId);
    if (hadVehicle) {
      this.vehicles = this.vehicles.filter((v) => v.id !== target.vehicleId);
      this.cancelledTrips += 1;
    }
    for (const nodeId of target.preemptedIntersectionIds) {
      const sig = this.signals[nodeId];
      if (sig) {
        sig.emergencyPreempted = false;
        sig.emergencyTargetAxis = null;
      }
    }
    this.activeEmergencies = this.activeEmergencies.filter((c) => c.id !== corridorId);
  }

  /**
   * Deterministic test harness helper to position a junction on a specific starting GREEN axis.
   */
  public configureSignalPhaseForTest(
    intersectionId: string,
    activeAxis: 'NS' | 'EW',
    remainingSeconds = 25,
  ) {
    const sig = this.signals[intersectionId];
    if (!sig) throw new Error(`Unknown intersectionId: ${intersectionId}`);
    sig.activeAxis = activeAxis;
    sig.nextAxis = activeAxis === 'NS' ? 'EW' : 'NS';
    sig.phase = 'GREEN';
    sig.remainingSeconds = remainingSeconds;
    sig.elapsedInPhaseSeconds = 5;
  }

  /**
   * Computes exact per-junction look-ahead axis from each hop's actual incoming segment.
   * Never flips conflicting GREEN directly to opposing GREEN; initiates YELLOW (3s) -> ALL_RED (2s) clearance.
   */
  private syncEmergencyPreemptionRequests(): Set<string> {
    const desired = new Map<string, { axis: 'NS' | 'EW'; unitCode: string }>();

    // Module 7: Cooperative Emergency Corridor Replanning & Conflict Resolution
    if (this.activeEmergencies.length > 0) {
      for (const corridor of this.activeEmergencies) {
        if (corridor.status !== 'active') continue;
        const veh = this.vehicles.find((v) => v.id === corridor.vehicleId);
        if (!veh) continue;

        const replanCheck = evaluateEmergencyReplanning({
          corridor,
          vehicle: veh,
          segmentMetrics: this.segmentMetrics,
          signals: this.signals,
          closures: this.activeClosures,
          trafficStates: this.trafficStates,
          faultsByIntersection: this.neighborFaults,
          city: this.city,
        });
        if (replanCheck.needsReplan && replanCheck.newRouteNodeIds && replanCheck.newRouteSegmentIds) {
          corridor.routeNodeIds = replanCheck.newRouteNodeIds;
          corridor.routeSegmentIds = replanCheck.newRouteSegmentIds;
          veh.routeNodeIds = [...replanCheck.newRouteNodeIds];
          veh.routeIndex = 0;
          if (replanCheck.reason) {
            this.replannedEmergencyReasons.set(corridor.id, replanCheck.reason);
          }
        }
      }

      const coopEmergency = planCooperativeEmergencyCorridors({
        nowIso: new Date(this.getCurrentClockMs()).toISOString(),
        activeEmergencies: this.activeEmergencies,
        vehicles: this.vehicles,
        signals: this.signals,
        segmentMetrics: this.segmentMetrics,
        closures: this.activeClosures,
        trafficStates: this.trafficStates,
        replannedByCorridorId: this.replannedEmergencyReasons,
        city: this.city,
      });
      this.latestEmergencyCorridorPlans = coopEmergency.plans;
      this.latestEmergencyConflicts = coopEmergency.conflicts;

      if (this.cooperativeModeEnabled) {
        for (const [intersectionId, override] of coopEmergency.preemptionOverrides.entries()) {
          desired.set(intersectionId, { axis: override.axis, unitCode: override.unitCode });
        }
        for (const corridor of this.activeEmergencies) {
          const plan = coopEmergency.plans.find((p) => p.corridorId === corridor.id);
          if (plan) {
            corridor.preemptedIntersectionIds = [...plan.activePreemptionIds];
          }
        }
      }
    } else {
      this.latestEmergencyCorridorPlans = [];
      this.latestEmergencyConflicts = [];
    }

    if (!this.cooperativeModeEnabled) {
      for (const corridor of this.activeEmergencies) {
        if (corridor.status !== 'active') continue;
        const veh = this.vehicles.find((v) => v.id === corridor.vehicleId);
        if (!veh) continue;

        const lookAheadIds: string[] = [];
        for (let hop = 0; hop < 2; hop++) {
          const segIdx = veh.routeIndex + hop;
          const nodeIdx = veh.routeIndex + 1 + hop;
          if (segIdx >= corridor.routeSegmentIds.length || nodeIdx >= corridor.routeNodeIds.length) {
            break;
          }
          const incomingSeg = this.segmentById.get(corridor.routeSegmentIds[segIdx]);
          const targetNodeId = corridor.routeNodeIds[nodeIdx];
          if (!incomingSeg || !targetNodeId) continue;

          lookAheadIds.push(targetNodeId);
          if (!desired.has(targetNodeId)) {
            desired.set(targetNodeId, { axis: incomingSeg.axis, unitCode: corridor.unitCode });
          }
        }
        corridor.preemptedIntersectionIds = lookAheadIds;
      }
    }

    const newlyTransitionedToYellow = new Set<string>();

    // Apply safe preemption transitions
    for (const sig of Object.values(this.signals)) {
      const req = desired.get(sig.intersectionId);
      if (req) {
        sig.emergencyPreempted = true;
        sig.emergencyTargetAxis = req.axis;

        if (sig.phase === 'GREEN') {
          if (sig.activeAxis === req.axis) {
            // Already GREEN on exact needed axis: safely hold green
            sig.remainingSeconds = Math.max(sig.remainingSeconds, 8);
            sig.lastDecisionReason = `Preempted hold GREEN (${req.axis}) for ${req.unitCode}`;
          } else {
            // Conflicting axis is GREEN: MUST go through YELLOW (3s) -> ALL_RED (2s) before opposing GREEN!
            sig.recoveryPending = true;
            sig.recoveryTargetAxis = sig.activeAxis;
            sig.nextAxis = req.axis;
            sig.phase = 'YELLOW';
            sig.remainingSeconds = YELLOW_CLEARANCE_SECONDS;
            sig.elapsedInPhaseSeconds = 0;
            sig.lastDecisionReason = `Safe clearance YELLOW->ALL_RED before ${req.axis} preemption for ${req.unitCode}`;
            newlyTransitionedToYellow.add(sig.intersectionId);
          }
        } else {
          // Already in YELLOW or ALL_RED clearance: queue target axis cleanly without skipping clearance!
          sig.nextAxis = req.axis;
          if (!sig.recoveryPending && sig.activeAxis !== req.axis) {
            sig.recoveryPending = true;
            sig.recoveryTargetAxis = sig.activeAxis;
          }
        }
      } else if (sig.emergencyPreempted) {
        // Emergency vehicle has cleared this junction -> release preemption & trigger recovery
        sig.emergencyPreempted = false;
        sig.emergencyTargetAxis = null;
        if (sig.recoveryPending && sig.recoveryTargetAxis && sig.phase === 'GREEN') {
          const minRemaining = Math.max(0, MIN_GREEN_SECONDS - sig.elapsedInPhaseSeconds);
          sig.remainingSeconds = Math.min(sig.remainingSeconds, Math.max(1, minRemaining));
          sig.lastDecisionReason = `Emergency cleared — transitioning to ${sig.recoveryTargetAxis} recovery phase`;
        }
      }
    }

    return newlyTransitionedToYellow;
  }

  public step(dtSec = 1): void {
    this.tick += 1;

    // 1. Spawn vehicles (either from immutable benchmark schedule or live demand)
    if (this.externalSchedule) {
      this.spawnScheduledForTick(this.tick);
    } else {
      const baseTarget =
        this.city.intersections.length === 14
          ? 130
          : Math.max(130, Math.round(this.city.intersections.length * 9));
      const baseSpawns =
        this.city.intersections.length === 14
          ? 1.6
          : (this.city.intersections.length / 14) * 1.6;
      const targetPopulation = Math.round(baseTarget * this.demandMultiplier);
      const maxSpawnsPerTick = Math.max(1, Math.round(baseSpawns * this.demandMultiplier));
      for (let k = 0; k < maxSpawnsPerTick; k++) {
        if (this.vehicles.length < targetPopulation) {
          const spawnProb = Math.min(0.95, 0.45 * this.demandMultiplier);
          if (this.rng() < spawnProb) {
            this.spawnRandomVehicle(0.02);
          }
        }
      }
    }

    // 1.5 Evaluate camera telemetry freshness & refresh predictive + cooperative states before signal decisions
    const stepClockMs = this.getCurrentClockMs();
    this.recomputePredictiveStates(stepClockMs);
    if (this.cooperativeModeEnabled && this.tick % 5 === 0) {
      this.recomputeCooperativeCoordination(stepClockMs);
    }

    // 2. Sync emergency preemption requests safely
    const newlyYellowIds = this.syncEmergencyPreemptionRequests();

    // 3. Advance signal finite-state machine: GREEN -> YELLOW (3s) -> ALL_RED (2s) -> NEXT_GREEN
    for (const sig of Object.values(this.signals)) {
      if (sig.emergencyRecoverySec > 0) {
        sig.emergencyRecoverySec = Math.max(0, sig.emergencyRecoverySec - dtSec);
      }

      if (newlyYellowIds.has(sig.intersectionId)) {
        continue;
      }

      sig.elapsedInPhaseSeconds += dtSec;
      sig.remainingSeconds -= dtSec;

      if (sig.phase === 'GREEN') {
        // Hold preempted green on exact target axis while emergency approaches
        if (sig.emergencyPreempted && sig.emergencyTargetAxis === sig.activeAxis) {
          sig.remainingSeconds = Math.max(sig.remainingSeconds, 4);
          continue;
        }

        // Enforce hard pedestrian-safe minimum green before switching to YELLOW
        if (sig.remainingSeconds <= 0 && sig.elapsedInPhaseSeconds >= sig.minGreenSeconds) {
          const nextAxis: 'NS' | 'EW' =
            sig.recoveryPending && sig.recoveryTargetAxis
              ? sig.recoveryTargetAxis
              : sig.activeAxis === 'NS'
                ? 'EW'
                : 'NS';
          sig.phase = 'YELLOW';
          sig.nextAxis = nextAxis;
          sig.remainingSeconds = YELLOW_CLEARANCE_SECONDS;
          sig.elapsedInPhaseSeconds = 0;
        } else if (sig.remainingSeconds <= 0) {
          sig.remainingSeconds = sig.minGreenSeconds - sig.elapsedInPhaseSeconds;
        }
      } else if (sig.phase === 'YELLOW') {
        if (sig.remainingSeconds <= 0) {
          // Strict mandatory ALL_RED clearance interval (NEVER jump directly to GREEN!)
          sig.phase = 'ALL_RED';
          sig.remainingSeconds = ALL_RED_CLEARANCE_SECONDS;
          sig.elapsedInPhaseSeconds = 0;
        }
      } else if (sig.phase === 'ALL_RED') {
        if (sig.remainingSeconds <= 0) {
          sig.activeAxis = sig.nextAxis;
          sig.phase = 'GREEN';
          sig.elapsedInPhaseSeconds = 0;
          this.safetyAudit.totalPhaseTransitions += 1;
          const recordedAtIso = new Date(stepClockMs).toISOString();

          if (sig.emergencyPreempted && sig.emergencyTargetAxis === sig.activeAxis) {
            sig.remainingSeconds = 24;
            sig.spillbackGated = false;
            sig.lastDecisionReason = `Preempted GREEN (${sig.activeAxis}) active after 3s Yellow + 2s All-Red clearance`;
            const nodeName = this.intersectionById.get(sig.intersectionId)?.name ?? sig.intersectionId;
            this.recordDecisionExplanation(
              buildSignalDecisionExplanation({
                intersectionId: sig.intersectionId,
                intersectionName: nodeName,
                approachAxis: sig.activeAxis,
                signalPhase: 'GREEN',
                controlMode: sig.controlMode,
                activeSource: sig.activeControlSource ?? 'SIMULATION',
                tick: this.tick,
                recordedAtIso,
                configVersion: this.activeConfigVersion,
                queueOnSelectedAxis: sig.queueByAxis[sig.activeAxis],
                queueOnOpposingAxis: sig.queueByAxis[sig.activeAxis === 'NS' ? 'EW' : 'NS'],
                estimatedQueuePressure: sig.queueByAxis[sig.activeAxis],
                currentArrivalRateVehPerMin: 0,
                predictedArrivalsInHorizon: 0,
                downstreamOccupancyPct: this.computeDownstreamOccupancy(sig.intersectionId, sig.activeAxis),
                cameraConfidence: null,
                telemetryFreshnessSec: null,
                telemetryStatus: 'emergency-preemption-override',
                activeParameters: this.activeControllerParams,
                baseGreenSec: 24,
                queuePressureAdjustmentSec: 0,
                arrivalPressureAdjustmentSec: 0,
                downstreamCapacityAdjustmentSec: 0,
                congestionAdjustmentSec: 0,
                coordinationAdjustmentSec: 0,
                unclampedTargetSec: 24,
                selectedGreenSec: 24,
                minGreenFloorSec: MIN_GREEN_SECONDS,
                maxGreenCeilingSec: MAX_GREEN_SECONDS,
                constraintsApplied: [
                  'EMERGENCY_PREEMPTION_ACTIVE',
                  'MANDATORY_YELLOW_3S_ALL_RED_2S_CLEARANCE',
                ],
                fixedBaselineSec: sig.activeAxis === 'NS' ? sig.greenNsSeconds : sig.greenEwSeconds,
                spillbackGated: false,
                reasonText: sig.lastDecisionReason,
              }),
            );
          } else if (sig.recoveryPending && sig.recoveryTargetAxis === sig.activeAxis) {
            const recoveryGreen = Math.max(MIN_GREEN_SECONDS, 22);
            sig.remainingSeconds = recoveryGreen;
            sig.emergencyRecoverySec = recoveryGreen;
            sig.recoveryPending = false;
            sig.recoveryTargetAxis = null;
            sig.spillbackGated = false;
            sig.lastDecisionReason = `Recovery phase serving interrupted ${sig.activeAxis} cross-direction (${recoveryGreen}s)`;
            const nodeName = this.intersectionById.get(sig.intersectionId)?.name ?? sig.intersectionId;
            this.recordDecisionExplanation(
              buildSignalDecisionExplanation({
                intersectionId: sig.intersectionId,
                intersectionName: nodeName,
                approachAxis: sig.activeAxis,
                signalPhase: 'GREEN',
                controlMode: sig.controlMode,
                activeSource: sig.activeControlSource ?? 'SIMULATION',
                tick: this.tick,
                recordedAtIso,
                configVersion: this.activeConfigVersion,
                queueOnSelectedAxis: sig.queueByAxis[sig.activeAxis],
                queueOnOpposingAxis: sig.queueByAxis[sig.activeAxis === 'NS' ? 'EW' : 'NS'],
                estimatedQueuePressure: sig.queueByAxis[sig.activeAxis],
                currentArrivalRateVehPerMin: 0,
                predictedArrivalsInHorizon: 0,
                downstreamOccupancyPct: this.computeDownstreamOccupancy(sig.intersectionId, sig.activeAxis),
                cameraConfidence: null,
                telemetryFreshnessSec: null,
                telemetryStatus: 'post-emergency-recovery',
                activeParameters: this.activeControllerParams,
                baseGreenSec: recoveryGreen,
                queuePressureAdjustmentSec: 0,
                arrivalPressureAdjustmentSec: 0,
                downstreamCapacityAdjustmentSec: 0,
                congestionAdjustmentSec: 0,
                coordinationAdjustmentSec: 0,
                unclampedTargetSec: recoveryGreen,
                selectedGreenSec: recoveryGreen,
                minGreenFloorSec: MIN_GREEN_SECONDS,
                maxGreenCeilingSec: MAX_GREEN_SECONDS,
                constraintsApplied: [
                  'EMERGENCY_RECOVERY_PHASE',
                  'PEDESTRIAN_MIN_GREEN_15S',
                  'MANDATORY_YELLOW_3S_ALL_RED_2S_CLEARANCE',
                ],
                fixedBaselineSec: sig.activeAxis === 'NS' ? sig.greenNsSeconds : sig.greenEwSeconds,
                spillbackGated: false,
                reasonText: sig.lastDecisionReason,
              }),
            );
          } else {
            const downstreamMaxOcc = this.computeDownstreamOccupancy(
              sig.intersectionId,
              sig.activeAxis,
            );
            const incomingForecasts = this.downstreamForecasts.filter(
              (f) => f.toIntersectionId === sig.intersectionId,
            );
            const coopNode = this.cooperativeModeEnabled
              ? this.latestCooperativeNodeStates[sig.intersectionId]
              : undefined;
            const useCoopTiming =
              this.cooperativeModeEnabled &&
              sig.controlMode === 'coordinated' &&
              coopNode !== undefined &&
              coopNode.coordinationStatus !== 'fallback_individual';

            if (useCoopTiming && coopNode) {
              sig.offsetSeconds = coopNode.recommendedOffsetSec;
            }

            const plan = computeNextPhaseDuration({
              signal: sig,
              nextAxis: sig.activeAxis,
              downstreamMaxOccupancy: downstreamMaxOcc,
              simClockSec: this.tick,
              mode: sig.controlMode,
              trafficState: this.trafficStates[sig.intersectionId],
              incomingForecasts,
              controllerParams: this.activeControllerParams,
              configVersion: this.activeConfigVersion,
              recordedAtIso,
              cooperativeCycleSec: useCoopTiming ? coopNode!.recommendedCycleSec : undefined,
              cooperativeOffsetSec: useCoopTiming ? coopNode!.recommendedOffsetSec : undefined,
              cooperativeGreenAdjustmentSec: useCoopTiming
                ? coopNode!.recommendedGreenAdjustmentSec
                : 0,
              intersectionNameOverride: this.intersectionById.get(sig.intersectionId)?.name,
            });
            sig.remainingSeconds = plan.greenSeconds;
            sig.spillbackGated = plan.gated;
            sig.activeControlSource = plan.sourceUsed;
            sig.lastDecisionReason = plan.reason;
            if (plan.sourceUsed === 'REAL_CV_INFERENCE') {
              this.cameraControlledPhaseDecisions += 1;
            } else if (this.trafficStates[sig.intersectionId]?.fallbackActive) {
              this.fallbackPhaseDecisions += 1;
            }
            if (plan.gated) {
              this.spillbackEventsCount += 1;
            }

            // Safety invariant verification on every phase allocation
            if (plan.greenSeconds < MIN_GREEN_SECONDS) {
              this.safetyAudit.minGreenViolations += 1;
            }
            if (plan.greenSeconds > MAX_GREEN_SECONDS) {
              this.safetyAudit.maxGreenViolations += 1;
            }
            if (
              sig.controlMode !== 'fixed' &&
              sig.controlMode !== 'manual' &&
              sig.spillbackGuard &&
              downstreamMaxOcc >= 80 &&
              plan.greenSeconds > MIN_GREEN_SECONDS
            ) {
              this.safetyAudit.spillbackGateViolations += 1;
            }
            this.safetyAudit.totalViolations =
              this.safetyAudit.conflictingGreenViolations +
              this.safetyAudit.missingClearanceViolations +
              this.safetyAudit.minGreenViolations +
              this.safetyAudit.maxGreenViolations +
              this.safetyAudit.spillbackGateViolations;
            this.safetyAudit.safetyPassed = this.safetyAudit.totalViolations === 0;

            this.recordDecisionExplanation(plan.explanation);
          }
        }
      }
    }

    // 4. Reset live queue counters
    for (const sig of Object.values(this.signals)) {
      sig.queueByAxis = { NS: 0, EW: 0 };
    }

    // 5. Move vehicles with longitudinal spacing per directional lane group
    const groups = new Map<string, SimulatedVehicle[]>();
    for (const veh of this.vehicles) {
      const key = `${veh.segmentId}:${veh.direction}`;
      const list = groups.get(key);
      if (list) list.push(veh);
      else groups.set(key, [veh]);
    }

    const surviving: SimulatedVehicle[] = [];
    for (const group of groups.values()) {
      // Leader (highest progress) moves first so followers respect longitudinal headway
      group.sort((a, b) => b.progress - a.progress);
      let leaderProgress: number | null = null;

      for (const veh of group) {
        veh.travelSeconds += dtSec;
        const seg = this.segmentById.get(veh.segmentId);
        if (!seg) {
          this.cancelledTrips += 1;
          continue;
        }

        const closure = this.activeClosures.get(seg.id);
        const { effectiveLanes, effectiveSpeedLimitKmh, jamPcuPerKm } =
          getEffectiveSegmentCapacity(seg, closure);
        const targetNodeId = veh.direction === 'forward' ? seg.toId : seg.fromId;
        const targetSignal = this.signals[targetNodeId];
        const metrics = this.segmentMetrics[seg.id];

        const dirOccupancyPct = metrics
          ? veh.direction === 'forward'
            ? metrics.forwardOccupancyPct
            : metrics.reverseOccupancyPct
          : 0;
        const densityFactor = veh.isEmergency
          ? Math.max(0.65, 1 - (dirOccupancyPct / 100) * 0.35)
          : Math.max(0.18, 1 - (dirOccupancyPct / 100) * 0.82);

        const capSpeedKmh = Math.min(
          veh.maxSpeedKmh,
          veh.isEmergency ? effectiveSpeedLimitKmh * 1.25 : effectiveSpeedLimitKmh,
        );
        const desiredSpeedKmh = capSpeedKmh * densityFactor;

        // Stop-line signal compliance (ALL_RED and YELLOW stop everyone; opposing RED stops approach)
        const nearStopLine = veh.progress >= 0.87;
        const isGreenForAxis =
          !targetSignal ||
          (targetSignal.phase === 'GREEN' && targetSignal.activeAxis === seg.axis);

        if (nearStopLine && !isGreenForAxis) {
          veh.speedKmh = 0;
          veh.waitSeconds += dtSec;
          if (targetSignal) {
            targetSignal.queueByAxis[seg.axis] += 1;
          }
          leaderProgress = veh.progress;
          surviving.push(veh);
          continue;
        }

        const distMeters = ((desiredSpeedKmh * 1000) / 3600) * dtSec;
        const rawNextProgress = veh.progress + distMeters / Math.max(seg.lengthMeters, 50);

        // Longitudinal car-following headway gap (scaled by effective lanes)
        const profile = PROFILE_BY_CLASS[veh.vehicleClass] ?? VEHICLE_PROFILES[1];
        const spacingMeters = (profile.lengthMeters + 5.0) / Math.max(0.5, effectiveLanes);
        const minGapProgress = Math.min(0.08, spacingMeters / Math.max(seg.lengthMeters, 80));

        let nextProgress = rawNextProgress;
        if (leaderProgress !== null && !veh.isEmergency) {
          const maxAllowed = leaderProgress - minGapProgress;
          if (nextProgress > maxAllowed) {
            nextProgress = Math.max(veh.progress, maxAllowed);
            if (nextProgress - veh.progress < 0.0005) {
              // Blocked in physical queue behind leader
              veh.speedKmh = 0;
              veh.waitSeconds += dtSec;
              if (targetSignal) {
                targetSignal.queueByAxis[seg.axis] += 1;
              }
              leaderProgress = veh.progress;
              surviving.push(veh);
              continue;
            }
          }
        }

        // Prevent unused variable warning on jamPcuPerKm while preserving capacity awareness
        void jamPcuPerKm;

        veh.speedKmh = Number(
          (((nextProgress - veh.progress) * seg.lengthMeters) / Math.max(dtSec, 1) * 3.6).toFixed(1),
        );
        veh.progress = nextProgress;

        if (veh.progress >= 1.0) {
          if (targetSignal) {
            const dir = this.resolveApproachDirection(seg, veh.direction);
            targetSignal.directionalCounts[dir] += 1;
          }

          veh.routeIndex += 1;
          if (veh.routeIndex >= veh.routeNodeIds.length - 1) {
            this.completedTrips += 1;
            this.completedTravelTimeSum += veh.travelSeconds;
            if (veh.isEmergency) {
              this.emergencyCompletedTravelSec = veh.travelSeconds;
              for (const c of this.activeEmergencies) {
                if (c.vehicleId === veh.id) {
                  c.status = 'recovering';
                  c.completedAtTick = this.tick;
                }
              }
            }
            continue;
          }

          const nextFrom = veh.routeNodeIds[veh.routeIndex];
          const nextTo = veh.routeNodeIds[veh.routeIndex + 1];
          let nextLeg = this.findSegmentBetween(nextFrom, nextTo);

          // Dynamically reroute if next planned segment is now FULL-closed (NEVER count as completedTrips!)
          if (!nextLeg || this.activeClosures.get(nextLeg.segment.id)?.severity === 'full') {
            const destId = veh.routeNodeIds[veh.routeNodeIds.length - 1];
            const reroute = computeRoute({
              originId: nextFrom,
              destinationId: destId,
              algorithm: 'astar',
              segmentMetrics: this.segmentMetrics,
              signals: this.signals,
              closuresBySegment: this.activeClosures,
              graph: this.cityGraph,
            });
            if (reroute.reachable && reroute.nodeIds.length >= 2) {
              const altLeg = this.findSegmentBetween(reroute.nodeIds[0], reroute.nodeIds[1]);
              if (altLeg) {
                veh.routeNodeIds = reroute.nodeIds;
                veh.routeIndex = 0;
                nextLeg = altLeg;
                this.reroutedTrips += 1;
              } else {
                this.cancelledTrips += 1;
                continue;
              }
            } else {
              this.cancelledTrips += 1;
              continue;
            }
          }

          veh.segmentId = nextLeg.segment.id;
          veh.direction = nextLeg.direction;
          veh.progress = 0.02;
          const nextPos = interpolatePolyline(
            nextLeg.segment.waypoints,
            veh.progress,
            veh.direction === 'reverse',
          );
          veh.lat = nextPos.lat;
          veh.lng = nextPos.lng;
          veh.headingDeg = nextPos.headingDeg;
          surviving.push(veh);
        } else {
          const pos = interpolatePolyline(seg.waypoints, veh.progress, veh.direction === 'reverse');
          veh.lat = pos.lat;
          veh.lng = pos.lng;
          veh.headingDeg = pos.headingDeg;
          leaderProgress = veh.progress;
          surviving.push(veh);
        }
      }
    }

    this.vehicles = surviving;

    // Update active/recovering emergency corridors
    for (const c of this.activeEmergencies) {
      if (c.status === 'active') {
        c.elapsedSeconds += dtSec;
        c.etaSeconds = Math.max(0, c.etaSeconds - dtSec);
      } else if (c.status === 'recovering' && c.completedAtTick !== undefined) {
        if (this.tick - c.completedAtTick >= 22) {
          c.status = 'completed';
        }
      }
    }
    this.activeEmergencies = this.activeEmergencies.filter((c) => c.status !== 'completed');

    // Track continuous red wait on queued approaches to audit zero starvation
    for (const sig of Object.values(this.signals)) {
      const tracker = this.redWaitTicksByIntersectionAxis[sig.intersectionId] ?? { NS: 0, EW: 0 };
      for (const axis of ['NS', 'EW'] as const) {
        const isGreen = sig.phase === 'GREEN' && sig.activeAxis === axis;
        if (isGreen || sig.queueByAxis[axis] === 0 || sig.emergencyPreempted) {
          tracker[axis] = 0;
        } else {
          tracker[axis] += dtSec;
          if (tracker[axis] > 125) {
            this.starvationViolationsCount += 1;
            tracker[axis] = 0;
          }
        }
      }
      this.redWaitTicksByIntersectionAxis[sig.intersectionId] = tracker;
    }

    // Decay diverted load tracker gradually every 15 ticks so route redistribution stays current
    if (this.tick % 15 === 0 && this.divertedLoadBySegment.size > 0) {
      for (const [segId, count] of this.divertedLoadBySegment.entries()) {
        const nextCount = Math.floor(count * 0.7);
        if (nextCount <= 0) this.divertedLoadBySegment.delete(segId);
        else this.divertedLoadBySegment.set(segId, nextCount);
      }
    }

    // Snapshot pure simulated queues before refreshing predictive estimates
    for (const sig of Object.values(this.signals)) {
      this.pureSimQueues[sig.intersectionId] = { ...sig.queueByAxis };
    }

    this.recomputeSegmentMetrics();
    const postStepClockMs = this.getCurrentClockMs();
    this.recomputePredictiveStates(postStepClockMs);
    this.updatePredictionsAndObservations(postStepClockMs);
    if (this.tick % 5 === 0) {
      this.recomputeCooperativeCoordination(postStepClockMs);
    }

    // Update prior queue baseline every 10 ticks for root-cause queue growth deltas
    if (this.tick % 10 === 0) {
      for (const sig of Object.values(this.signals)) {
        this.previousTotalQueueByIntersection[sig.intersectionId] =
          sig.queueByAxis.NS + sig.queueByAxis.EW;
      }
    }
  }

  private resolveApproachDirection(
    seg: RoadSegment,
    dir: 'forward' | 'reverse',
  ): 'N' | 'S' | 'E' | 'W' {
    const a = this.intersectionById.get(seg.fromId);
    const b = this.intersectionById.get(seg.toId);
    if (!a || !b) return 'N';
    const dLat = dir === 'forward' ? b.lat - a.lat : a.lat - b.lat;
    const dLng = dir === 'forward' ? b.lng - a.lng : a.lng - b.lng;
    if (Math.abs(dLat) >= Math.abs(dLng)) {
      return dLat >= 0 ? 'S' : 'N';
    }
    return dLng >= 0 ? 'W' : 'E';
  }

  /**
   * Computes true DOWNSTREAM receiving-link occupancy ONLY (segments leaving intersectionId along axis).
   * Incoming upstream queues are strictly excluded so spillback gating reacts solely to downstream congestion.
   */
  public computeDownstreamOccupancy(intersectionId: string, axis: 'NS' | 'EW'): number {
    let maxOcc = 0;
    for (const seg of this.city.segments) {
      if (seg.axis !== axis) continue;
      const m = this.segmentMetrics[seg.id];
      if (!m) continue;

      if (seg.fromId === intersectionId) {
        // Outgoing receiving direction is 'forward'
        if (m.forwardOccupancyPct > maxOcc) maxOcc = m.forwardOccupancyPct;
      } else if (seg.bidirectional && seg.toId === intersectionId) {
        // Outgoing receiving direction is 'reverse'
        if (m.reverseOccupancyPct > maxOcc) maxOcc = m.reverseOccupancyPct;
      }
    }
    return maxOcc;
  }

  private recomputeSegmentMetrics() {
    const buckets = new Map<
      string,
      { count: number; speedSum: number; pcuForward: number; pcuReverse: number }
    >();
    for (const seg of this.city.segments) {
      buckets.set(seg.id, { count: 0, speedSum: 0, pcuForward: 0, pcuReverse: 0 });
    }

    for (const v of this.vehicles) {
      const b = buckets.get(v.segmentId);
      if (b) {
        b.count += 1;
        b.speedSum += v.speedKmh;
        if (v.direction === 'forward') b.pcuForward += v.pcuWeight;
        else b.pcuReverse += v.pcuWeight;
      }
    }

    for (const seg of this.city.segments) {
      const b = buckets.get(seg.id) ?? { count: 0, speedSum: 0, pcuForward: 0, pcuReverse: 0 };
      const closure = this.activeClosures.get(seg.id);
      const { effectiveSpeedLimitKmh, jamPcuPerKm } = getEffectiveSegmentCapacity(seg, closure);
      const lengthKm = Math.max(0.25, seg.lengthMeters / 1000);
      const pcuLoad = Number((b.pcuForward + b.pcuReverse).toFixed(1));
      const densityVehPerKm = Number((b.count / lengthKm).toFixed(1));

      // Per-direction capacity is half of bidirectional jamPcuPerKm
      const dirJamPcu = Math.max(1.5, (jamPcuPerKm * 0.5) * lengthKm);
      const forwardOccupancyPct = Math.min(100, Math.round((b.pcuForward / dirJamPcu) * 100));
      const reverseOccupancyPct = Math.min(100, Math.round((b.pcuReverse / dirJamPcu) * 100));
      const peakOcc = Math.max(forwardOccupancyPct, reverseOccupancyPct);

      const fullClosed = closure?.severity === 'full';
      const avgSpeedKmh = fullClosed
        ? 0
        : b.count > 0
          ? Number((b.speedSum / b.count).toFixed(1))
          : effectiveSpeedLimitKmh;
      const flowVehPerHour = fullClosed ? 0 : Math.round(densityVehPerKm * avgSpeedKmh);

      this.segmentMetrics[seg.id] = {
        segmentId: seg.id,
        vehicleCount: b.count,
        pcuLoad,
        densityVehPerKm,
        forwardOccupancyPct: fullClosed ? 100 : forwardOccupancyPct,
        reverseOccupancyPct: fullClosed ? 100 : reverseOccupancyPct,
        avgSpeedKmh,
        congestionLevel: fullClosed
          ? 'gridlock'
          : classifyCongestion(avgSpeedKmh, seg.speedLimitKmh, peakOcc),
        flowVehPerHour,
        closed: Boolean(closure),
        closureSeverity: closure?.severity,
        closureReason: closure?.reason,
      };
    }

    // Update each intersection's downstream receiving occupancy
    for (const node of this.city.intersections) {
      const sig = this.signals[node.id];
      if (!sig) continue;
      const nsDown = this.computeDownstreamOccupancy(node.id, 'NS');
      const ewDown = this.computeDownstreamOccupancy(node.id, 'EW');
      sig.occupancyPct = Math.round(Math.max(nsDown, ewDown));
    }
  }

  public getSpillbackEventCount(): number {
    return this.spillbackEventsCount;
  }

  public getEmergencyCompletedTravelSec(): number | null {
    return this.emergencyCompletedTravelSec;
  }

  public getExplainableAiSnapshot(): ExplainableAiSnapshot {
    const nowMs = this.getCurrentClockMs();
    const nowIso = new Date(nowMs).toISOString();
    const predictiveSummary = this.getPredictiveSummary();
    const activeClosuresList = Array.from(this.activeClosures.values());

    const rootCauseByIntersection: Record<string, IntersectionRootCauseAnalysis> = {};
    for (const sig of Object.values(this.signals)) {
      rootCauseByIntersection[sig.intersectionId] = analyzeIntersectionCongestionRootCauses({
        intersectionId: sig.intersectionId,
        signal: sig,
        segmentMetrics: this.segmentMetrics,
        activeClosures: activeClosuresList,
        activeEmergencies: this.activeEmergencies,
        predictiveControl: predictiveSummary,
        previousTotalQueue: this.previousTotalQueueByIntersection[sig.intersectionId] ?? 0,
        analyzedAtIso: nowIso,
        intersectionNameOverride: this.intersectionById.get(sig.intersectionId)?.name,
        networkSegments: this.city.segments,
      });
    }

    const topCongestedRootCauses = Object.values(rootCauseByIntersection)
      .sort(
        (a, b) =>
          b.observedOccupancyPct * 0.7 +
          b.totalQueuedVehicles * 3 -
          (a.observedOccupancyPct * 0.7 + a.totalQueuedVehicles * 3),
      )
      .slice(0, 5);

    return {
      activeConfigVersion: this.activeConfigVersion,
      activeParameters: { ...this.activeControllerParams },
      latestDecisionsByIntersection: { ...this.latestDecisionsByIntersection },
      recentDecisions: this.recentDecisions.slice(0, 24),
      predictionAccuracy: this.predictionTracker.getReport(nowMs, this.intersectionById),
      rootCauseByIntersection,
      topCongestedRootCauses,
    };
  }

  private recomputeCooperativeCoordination(nowMs = this.getCurrentClockMs()): void {
    const nowIso = new Date(nowMs).toISOString();

    this.latestNeighborMessages = exchangeNeighborStates({
      tick: this.tick,
      nowIso,
      signals: this.signals,
      segmentMetrics: this.segmentMetrics,
      trafficStates: this.trafficStates,
      faultsByIntersection: this.neighborFaults,
      city: this.city,
    });

    this.latestCorridorPlans = computeCorridorGreenWavePlans({
      tick: this.tick,
      nowIso,
      signals: this.signals,
      segmentMetrics: this.segmentMetrics,
      vehicles: this.vehicles,
      closures: this.activeClosures,
      trafficStates: this.trafficStates,
      neighborMessages: this.latestNeighborMessages,
      faultsByIntersection: this.neighborFaults,
      city: this.city,
    });

    this.latestCooperativeNodeStates = buildCooperativeNodeStates({
      signals: this.signals,
      neighborMessages: this.latestNeighborMessages,
      corridorPlans: this.latestCorridorPlans,
      trafficStates: this.trafficStates,
      downstreamForecasts: this.downstreamForecasts,
      faultsByIntersection: this.neighborFaults,
      city: this.city,
    });

    const propagation = analyzeCongestionPropagation({
      nowIso,
      signals: this.signals,
      segmentMetrics: this.segmentMetrics,
      closures: this.activeClosures,
      activeEmergencies: this.activeEmergencies,
      trafficStates: this.trafficStates,
      downstreamForecasts: this.downstreamForecasts,
      previousQueueByIntersection: this.previousTotalQueueByIntersection,
      city: this.city,
    });

    const sigValues = Object.values(this.signals);
    const meanOcc =
      sigValues.length > 0
        ? sigValues.reduce((s, x) => s + x.occupancyPct, 0) / sigValues.length
        : 0;
    const totalQueued = sigValues.reduce(
      (s, x) => s + x.queueByAxis.NS + x.queueByAxis.EW,
      0,
    );
    const totalIncoming30s = this.downstreamForecasts.reduce(
      (s, f) => s + f.expectedVehiclesNext30s,
      0,
    );

    // Record explainable coordination decision for primary corridor (highest-demand corridor)
    const featuredCorridor =
      [...this.latestCorridorPlans].sort(
        (a, b) =>
          b.forwardDemandScore + b.reverseDemandScore - (a.forwardDemandScore + a.reverseDemandScore),
      )[0];
    if (featuredCorridor) {
      const prevProg = this.previousCorridorProgression[featuredCorridor.corridorId] ?? null;
      const explanation = buildCooperativeDecisionExplanation({
        tick: this.tick,
        nowIso,
        corridorPlan: featuredCorridor,
        networkMeanOccPct: meanOcc,
        totalQueuedVehicles: totalQueued,
        propagatingEdgesCount: propagation.propagatingEdgeCount,
        activeClosuresCount: this.activeClosures.size,
        activeEmergenciesCount: this.activeEmergencies.filter((e) => e.status === 'active').length,
        totalPredictedIncoming30s: totalIncoming30s,
        previousProgressionPct: prevProg,
      });
      this.cooperativeExplanations = [
        explanation,
        ...this.cooperativeExplanations.filter((item) => item.decisionId !== explanation.decisionId),
      ].slice(0, 24);
      for (const p of this.latestCorridorPlans) {
        this.previousCorridorProgression[p.corridorId] = p.effectiveness.progressionIndexPct;
      }
    }
  }

  public getCityWideCoordinationSnapshot(): CityWideCoordinationSnapshot {
    const nowMs = this.getCurrentClockMs();
    const nowIso = new Date(nowMs).toISOString();

    if (this.latestCorridorPlans.length === 0) {
      this.recomputeCooperativeCoordination(nowMs);
    }

    const congestionPropagation = analyzeCongestionPropagation({
      nowIso,
      signals: this.signals,
      segmentMetrics: this.segmentMetrics,
      closures: this.activeClosures,
      activeEmergencies: this.activeEmergencies,
      trafficStates: this.trafficStates,
      downstreamForecasts: this.downstreamForecasts,
      previousQueueByIntersection: this.previousTotalQueueByIntersection,
      city: this.city,
    });

    const regionalBalance = computeRegionalDemandBalance({
      nowIso,
      signals: this.signals,
      segmentMetrics: this.segmentMetrics,
      vehicles: this.vehicles,
      closures: this.activeClosures,
      previousZoneUtilization: this.previousZoneUtilization,
      city: this.city,
    });
    for (const z of regionalBalance.zones) {
      this.previousZoneUtilization[z.zoneId] = z.utilizationPct;
    }

    const routeRedistribution = summarizeRouteRedistribution({
      segmentMetrics: this.segmentMetrics,
      divertedLoadBySegment: this.divertedLoadBySegment,
      activeDiversionsCount: this.activeDiversionsCount,
      hysteresisSuppressedCount: this.hysteresisSuppressedCount,
      city: this.city,
    });

    const freshLinks = this.latestNeighborMessages.filter((m) => !m.isStale && !m.isDisconnected).length;
    const staleLinks = this.latestNeighborMessages.length - freshLinks;
    const fallbackPlans = this.latestCorridorPlans.filter((p) => p.fallbackToIndividual).length;

    let overallStatus: CoordinationHealthStatus = 'coordinated_active';
    if (!this.cooperativeModeEnabled || fallbackPlans >= Math.ceil(this.latestCorridorPlans.length / 2)) {
      overallStatus = 'fallback_individual';
    } else if (staleLinks > 0 || fallbackPlans > 0) {
      overallStatus = 'degraded_partial';
    }

    const hasCv = Object.values(this.trafficStates).some(
      (s) => s.activeControlSource === 'REAL_CV_INFERENCE' && !s.fallbackActive,
    );

    return {
      tick: this.tick,
      timestampIso: nowIso,
      cooperativeModeEnabled: this.cooperativeModeEnabled,
      overallStatus,
      connectedIntersectionCount: this.city.intersections.length,
      freshNeighborLinksCount: freshLinks,
      staleOrDisconnectedLinksCount: staleLinks,
      neighborMessages: this.latestNeighborMessages,
      nodeStates: { ...this.latestCooperativeNodeStates },
      corridorPlans: this.latestCorridorPlans,
      congestionPropagation,
      emergencyCorridorPlans: this.latestEmergencyCorridorPlans,
      emergencyConflicts: this.latestEmergencyConflicts,
      regionalBalance,
      routeRedistribution,
      latestExplanations: this.cooperativeExplanations.slice(0, 12),
      safetyInvariantsVerified:
        this.safetyAudit.totalViolations === 0 && this.starvationViolationsCount === 0,
      activeSafetyViolations: this.safetyAudit.totalViolations + this.starvationViolationsCount,
      dataSource: hasCv ? 'REAL_CV_INFERENCE' : 'SIMULATED',
    };
  }

  public reset(seed = 202604) {
    this.tick = 0;
    this.vehicleSeq = 1;
    this.totalSpawned = 0;
    this.completedTrips = 0;
    this.reroutedTrips = 0;
    this.cancelledTrips = 0;
    this.completedTravelTimeSum = 0;
    this.emergencyCompletedTravelSec = null;
    this.spillbackEventsCount = 0;
    this.vehicles = [];
    this.activeEmergencies = [];
    this.scheduleCursor = 0;
    this.rng = createSeededRng(seed);
    this.telemetryManager.reset();
    this.predictionTracker.reset();
    this.latestDecisionsByIntersection = {};
    this.recentDecisions = [];
    this.previousTotalQueueByIntersection = {};
    this.cameraControlledPhaseDecisions = 0;
    this.fallbackPhaseDecisions = 0;
    this.neighborFaults.clear();
    this.divertedLoadBySegment.clear();
    this.vehicleLastRerouteTick.clear();
    this.activeDiversionsCount = 0;
    this.hysteresisSuppressedCount = 0;
    this.previousZoneUtilization = {};
    this.previousCorridorProgression = {};
    this.replannedEmergencyReasons.clear();
    this.latestCooperativeNodeStates = {};
    this.latestCorridorPlans = [];
    this.latestNeighborMessages = [];
    this.latestEmergencyCorridorPlans = [];
    this.latestEmergencyConflicts = [];
    this.cooperativeExplanations = [];
    this.redWaitTicksByIntersectionAxis = {};
    this.starvationViolationsCount = 0;
    this.safetyAudit = {
      totalPhaseTransitions: 0,
      conflictingGreenViolations: 0,
      missingClearanceViolations: 0,
      minGreenViolations: 0,
      maxGreenViolations: 0,
      spillbackGateViolations: 0,
      totalViolations: 0,
      safetyPassed: true,
    };
    this.initializeSignals();
    this.recomputeSegmentMetrics();
    if (this.externalSchedule) {
      this.spawnScheduledForTick(0);
    } else {
      this.seedInitialVehicles(64);
    }
    this.recomputePredictiveStates(this.getCurrentClockMs());
    this.recomputeCooperativeCoordination(this.getCurrentClockMs());
    this.seedInitialDecisionExplanations();
  }

  public getSnapshot(): SimulationSnapshot {
    const totalVehicles = this.vehicles.length;
    const avgSpeedKmh =
      totalVehicles > 0
        ? Number((this.vehicles.reduce((sum, v) => sum + v.speedKmh, 0) / totalVehicles).toFixed(1))
        : 0;
    const avgWaitSec =
      totalVehicles > 0
        ? Number((this.vehicles.reduce((sum, v) => sum + v.waitSeconds, 0) / totalVehicles).toFixed(1))
        : 0;
    const avgTravelTimeSec =
      this.completedTrips > 0
        ? Number((this.completedTravelTimeSum / this.completedTrips).toFixed(1))
        : totalVehicles > 0
          ? Number(
              (this.vehicles.reduce((sum, v) => sum + v.travelSeconds, 0) / totalVehicles).toFixed(1),
            )
          : 0;
    const totalQueued = Object.values(this.signals).reduce(
      (sum, s) => sum + s.queueByAxis.NS + s.queueByAxis.EW,
      0,
    );
    const spillbackIntersections = Object.values(this.signals).filter(
      (s) => s.spillbackGated || s.occupancyPct >= 80,
    ).length;

    return {
      tick: this.tick,
      timestampIso: new Date().toISOString(),
      running: this.running,
      speedMultiplier: this.speedMultiplier,
      demandMultiplier: this.demandMultiplier,
      networkControlMode: this.networkControlMode,
      spillbackGuardEnabled: this.spillbackGuardEnabled,
      dataSource: 'SIMULATED',
      vehicles: this.vehicles.map((v) => ({ ...v })),
      signals: Object.fromEntries(
        Object.entries(this.signals).map(([k, s]) => [
          k,
          {
            ...s,
            directionalCounts: { ...s.directionalCounts },
            queueByAxis: { ...s.queueByAxis },
            cvTelemetry: s.cvTelemetry
              ? {
                  ...s.cvTelemetry,
                  directionCounts: { ...s.cvTelemetry.directionCounts },
                }
              : null,
          },
        ]),
      ),
      segmentMetrics: { ...this.segmentMetrics },
      activeEmergencies: this.activeEmergencies.map((e) => ({ ...e })),
      closedSegmentIds: Array.from(this.activeClosures.values())
        .filter((c) => c.severity === 'full')
        .map((c) => c.segmentId),
      activeClosures: Array.from(this.activeClosures.values()),
      summary: {
        totalVehicles,
        totalSpawned: this.totalSpawned,
        avgSpeedKmh,
        avgWaitSec,
        avgTravelTimeSec,
        totalQueued,
        completedTrips: this.completedTrips,
        reroutedTrips: this.reroutedTrips,
        cancelledTrips: this.cancelledTrips,
        spillbackIntersections,
        spillbackEvents: this.spillbackEventsCount,
        activeClosures: this.activeClosures.size,
        activeEmergencies: this.activeEmergencies.filter((e) => e.status === 'active').length,
      },
      predictiveControl: this.getPredictiveSummary(),
      explainableAi: this.getExplainableAiSnapshot(),
      cityWideCoordination: this.getCityWideCoordinationSnapshot(),
    };
  }
}

/**
 * Scientifically fair Fixed-Time vs Adaptive Benchmark.
 * Both controllers receive the EXACT same pre-generated seeded arrival schedule and emergency dispatch.
 */
export function runFixedVsAdaptiveBenchmark(params: {
  name?: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  adaptiveMode?: 'adaptive' | 'coordinated' | 'drl_experimental';
}): BenchmarkResult {
  const {
    name = `Bhopal Benchmark (Seed ${params.seed})`,
    seed,
    demandMultiplier,
    steps,
    adaptiveMode = 'coordinated',
  } = params;

  const schedule = generateDeterministicArrivalSchedule({
    seed,
    demandMultiplier,
    steps,
  });

  const fixedEngine = new UrbanFlowSimulationEngine(seed, 'fixed', schedule);
  fixedEngine.demandMultiplier = demandMultiplier;
  fixedEngine.setSpillbackGuard(false);

  const adaptiveEngine = new UrbanFlowSimulationEngine(seed, adaptiveMode, schedule);
  adaptiveEngine.demandMultiplier = demandMultiplier;
  adaptiveEngine.setSpillbackGuard(true);

  const emergencyDispatchStep = Math.max(5, Math.floor(steps * 0.2));
  const timeSeries: BenchmarkSeriesPoint[] = [];
  let fixedWaitSum = 0;
  let adaptiveWaitSum = 0;
  let fixedSpeedSum = 0;
  let adaptiveSpeedSum = 0;
  let fixedMaxQueue = 0;
  let adaptiveMaxQueue = 0;

  const sampleInterval = Math.max(1, Math.floor(steps / 24));

  for (let s = 1; s <= steps; s++) {
    if (s === emergencyDispatchStep) {
      fixedEngine.dispatchEmergency({
        unitCode: 'BENCH-AMB-1',
        vehicleType: 'ambulance',
        originId: 'aiims-bhopal',
        destinationId: 'board-office',
      });
      adaptiveEngine.dispatchEmergency({
        unitCode: 'BENCH-AMB-1',
        vehicleType: 'ambulance',
        originId: 'aiims-bhopal',
        destinationId: 'board-office',
      });
    }

    fixedEngine.step(1);
    adaptiveEngine.step(1);

    const fSnap = fixedEngine.getSnapshot();
    const aSnap = adaptiveEngine.getSnapshot();

    fixedWaitSum += fSnap.summary.avgWaitSec;
    adaptiveWaitSum += aSnap.summary.avgWaitSec;
    fixedSpeedSum += fSnap.summary.avgSpeedKmh;
    adaptiveSpeedSum += aSnap.summary.avgSpeedKmh;

    if (fSnap.summary.totalQueued > fixedMaxQueue) fixedMaxQueue = fSnap.summary.totalQueued;
    if (aSnap.summary.totalQueued > adaptiveMaxQueue) adaptiveMaxQueue = aSnap.summary.totalQueued;

    if (s % sampleInterval === 0 || s === steps) {
      timeSeries.push({
        step: s,
        fixedAvgWait: fSnap.summary.avgWaitSec,
        adaptiveAvgWait: aSnap.summary.avgWaitSec,
        fixedQueue: fSnap.summary.totalQueued,
        adaptiveQueue: aSnap.summary.totalQueued,
        fixedThroughput: fSnap.summary.completedTrips,
        adaptiveThroughput: aSnap.summary.completedTrips,
      });
    }
  }

  const fFinal = fixedEngine.getSnapshot();
  const aFinal = adaptiveEngine.getSnapshot();

  const fixedAvgWaitSec = Number((fixedWaitSum / steps).toFixed(2));
  const adaptiveAvgWaitSec = Number((adaptiveWaitSum / steps).toFixed(2));
  const waitReductionPct =
    fixedAvgWaitSec > 0
      ? Number((((fixedAvgWaitSec - adaptiveAvgWaitSec) / fixedAvgWaitSec) * 100).toFixed(1))
      : 0;

  const travelTimeDeltaPct =
    fFinal.summary.avgTravelTimeSec > 0
      ? Number(
          (
            ((fFinal.summary.avgTravelTimeSec - aFinal.summary.avgTravelTimeSec) /
              fFinal.summary.avgTravelTimeSec) *
            100
          ).toFixed(1),
        )
      : 0;

  const throughputGainPct =
    fFinal.summary.completedTrips > 0
      ? Number(
          (
            ((aFinal.summary.completedTrips - fFinal.summary.completedTrips) /
              fFinal.summary.completedTrips) *
            100
          ).toFixed(1),
        )
      : 0;

  return {
    name,
    seed,
    demandMultiplier,
    steps,
    scheduledArrivals: schedule.length,
    identicalArrivalSchedule: true,
    fixed: {
      avgTravelTimeSec: fFinal.summary.avgTravelTimeSec,
      avgWaitSec: fixedAvgWaitSec,
      maxQueue: fixedMaxQueue,
      completedTrips: fFinal.summary.completedTrips,
      avgSpeedKmh: Number((fixedSpeedSum / steps).toFixed(1)),
      spillbackEvents: fixedEngine.getSpillbackEventCount(),
      emergencyTravelTimeSec: fixedEngine.getEmergencyCompletedTravelSec(),
    },
    adaptive: {
      avgTravelTimeSec: aFinal.summary.avgTravelTimeSec,
      avgWaitSec: adaptiveAvgWaitSec,
      maxQueue: adaptiveMaxQueue,
      completedTrips: aFinal.summary.completedTrips,
      avgSpeedKmh: Number((adaptiveSpeedSum / steps).toFixed(1)),
      spillbackEvents: adaptiveEngine.getSpillbackEventCount(),
      emergencyTravelTimeSec: adaptiveEngine.getEmergencyCompletedTravelSec(),
    },
    waitReductionPct,
    travelTimeDeltaPct,
    throughputGainPct,
    timeSeries,
    dataSource: 'SIMULATED',
  };
}
