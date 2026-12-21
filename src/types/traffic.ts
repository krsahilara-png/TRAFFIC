import type { IntersectionCvTelemetry } from '../cv/types.ts';
import type {
  ControlDataSource,
  PredictiveControlSummary,
} from '../predictive/types.ts';
import type { ExplainableAiSnapshot } from '../explainability/types.ts';
import type { CityWideCoordinationSnapshot } from '../coordination/types.ts';

export type DataSourceTag =
  | 'REAL_OSM_GEOMETRY'
  | 'REAL_CV_INFERENCE'
  | 'IMPORTED_DATASET'
  | 'CALIBRATED_MODEL'
  | 'SHADOW_MODE'
  | 'SIMULATED'
  | 'MANUAL'
  | 'PREDICTED'
  | 'SAMPLE_TEST_MODE'
  | 'PERSISTED_DB'
  | 'SYSTEM_TELEMETRY'
  | 'UNCONFIGURED_FEED';

export type CardinalDirection = 'N' | 'S' | 'E' | 'W';

export type SignalControlMode =
  | 'fixed'
  | 'adaptive'
  | 'coordinated'
  | 'manual'
  | 'drl_experimental';

export type SignalPhase = 'GREEN' | 'YELLOW' | 'ALL_RED';

export type ClosureSeverity = 'full' | 'partial';

export type VehicleClass =
  | 'car'
  | 'two_wheeler'
  | 'auto'
  | 'bus'
  | 'ambulance'
  | 'fire_tender';

export type CongestionLevel = 'free' | 'moderate' | 'heavy' | 'gridlock';

export interface IntersectionNode {
  id: string;
  name: string;
  area: string;
  lat: number;
  lng: number;
  corridor: string;
  approaches: CardinalDirection[];
  neighborIds: string[];
  hasCameraMount: boolean;
}

export interface RoadSegment {
  id: string;
  name: string;
  fromId: string;
  toId: string;
  bidirectional: boolean;
  lengthMeters: number;
  speedLimitKmh: number;
  lanes: number;
  roadClass: 'arterial' | 'primary' | 'connector';
  axis: 'NS' | 'EW';
  waypoints: [number, number][];
}

export interface BhopalNetworkGraph {
  city: string;
  center: [number, number];
  defaultZoom: number;
  dataSource: DataSourceTag;
  intersections: IntersectionNode[];
  segments: RoadSegment[];
}

export interface SimulatedVehicle {
  id: string;
  vehicleClass: VehicleClass;
  pcuWeight: number;
  segmentId: string;
  direction: 'forward' | 'reverse';
  progress: number;
  speedKmh: number;
  maxSpeedKmh: number;
  waitSeconds: number;
  travelSeconds: number;
  routeNodeIds: string[];
  routeIndex: number;
  lat: number;
  lng: number;
  headingDeg: number;
  isEmergency: boolean;
}

export interface SignalState {
  intersectionId: string;
  controlMode: SignalControlMode;
  activeAxis: 'NS' | 'EW';
  nextAxis: 'NS' | 'EW';
  phase: SignalPhase;
  remainingSeconds: number;
  elapsedInPhaseSeconds: number;
  greenNsSeconds: number;
  greenEwSeconds: number;
  minGreenSeconds: number;
  maxGreenSeconds: number;
  pedestrianMinClearanceSec: number;
  spillbackGuard: boolean;
  spillbackGated: boolean;
  emergencyPreempted: boolean;
  emergencyTargetAxis: 'NS' | 'EW' | null;
  recoveryPending: boolean;
  recoveryTargetAxis: 'NS' | 'EW' | null;
  emergencyRecoverySec: number;
  offsetSeconds: number;
  directionalCounts: Record<CardinalDirection, number>;
  queueByAxis: {
    NS: number;
    EW: number;
  };
  occupancyPct: number;
  lastDecisionReason: string;
  activeControlSource?: ControlDataSource;
  cvTelemetry?: IntersectionCvTelemetry | null;
}

export interface SegmentMetrics {
  segmentId: string;
  vehicleCount: number;
  pcuLoad: number;
  densityVehPerKm: number;
  forwardOccupancyPct: number;
  reverseOccupancyPct: number;
  avgSpeedKmh: number;
  congestionLevel: CongestionLevel;
  flowVehPerHour: number;
  closed: boolean;
  closureSeverity?: ClosureSeverity;
  closureReason?: string;
}

export interface ActiveClosureInfo {
  segmentId: string;
  reason: string;
  severity: ClosureSeverity;
}

export interface EmergencyCorridor {
  id: string;
  unitCode: string;
  vehicleType: 'ambulance' | 'fire_tender' | 'police_escort';
  originId: string;
  destinationId: string;
  routeNodeIds: string[];
  routeSegmentIds: string[];
  vehicleId: string;
  etaSeconds: number;
  elapsedSeconds: number;
  preemptedIntersectionIds: string[];
  status: 'active' | 'recovering' | 'completed';
  startedAtTick: number;
  completedAtTick?: number;
  dataSource: DataSourceTag;
}

export interface RoutePrediction {
  algorithm: 'dijkstra' | 'astar';
  originId: string;
  destinationId: string;
  nodeIds: string[];
  segmentIds: string[];
  waypoints: [number, number][];
  totalDistanceMeters: number;
  freeFlowSeconds: number;
  congestionDelaySeconds: number;
  signalDelaySeconds: number;
  predictedEtaSeconds: number;
  closedSegmentsAvoided: string[];
  partialClosureSegmentsUsed: string[];
  reachable: boolean;
  dataSource: DataSourceTag;
}

export interface SimulationSummary {
  totalVehicles: number;
  totalSpawned: number;
  avgSpeedKmh: number;
  avgWaitSec: number;
  avgTravelTimeSec: number;
  totalQueued: number;
  completedTrips: number;
  reroutedTrips: number;
  cancelledTrips: number;
  spillbackIntersections: number;
  spillbackEvents: number;
  activeClosures: number;
  activeEmergencies: number;
}

export interface SimulationSnapshot {
  tick: number;
  timestampIso: string;
  running: boolean;
  speedMultiplier: number;
  demandMultiplier: number;
  networkControlMode: SignalControlMode;
  spillbackGuardEnabled: boolean;
  dataSource: DataSourceTag;
  vehicles: SimulatedVehicle[];
  signals: Record<string, SignalState>;
  segmentMetrics: Record<string, SegmentMetrics>;
  activeEmergencies: EmergencyCorridor[];
  closedSegmentIds: string[];
  activeClosures: ActiveClosureInfo[];
  summary: SimulationSummary;
  predictiveControl?: PredictiveControlSummary;
  explainableAi?: ExplainableAiSnapshot;
  cityWideCoordination?: CityWideCoordinationSnapshot;
}

export interface ArrivalScheduleEntry {
  spawnTick: number;
  originId: string;
  destinationId: string;
  vehicleClass: VehicleClass;
}

export interface BenchmarkSeriesPoint {
  step: number;
  fixedAvgWait: number;
  adaptiveAvgWait: number;
  fixedQueue: number;
  adaptiveQueue: number;
  fixedThroughput: number;
  adaptiveThroughput: number;
}

export interface BenchmarkSummary {
  avgTravelTimeSec: number;
  avgWaitSec: number;
  maxQueue: number;
  completedTrips: number;
  avgSpeedKmh: number;
  spillbackEvents: number;
  emergencyTravelTimeSec: number | null;
}

export interface BenchmarkResult {
  id?: number;
  name: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  scheduledArrivals: number;
  identicalArrivalSchedule: boolean;
  fixed: BenchmarkSummary;
  adaptive: BenchmarkSummary;
  waitReductionPct: number;
  travelTimeDeltaPct: number;
  throughputGainPct: number;
  timeSeries: BenchmarkSeriesPoint[];
  dataSource: DataSourceTag;
  createdAt?: string;
}

export interface HealthStatus {
  status: 'ok' | 'degraded';
  service: string;
  runtime: string;
  timestampIso: string;
  simulationRunning: boolean;
  simulationTick: number;
  databaseConfigured: boolean;
  databaseStatus: 'configured' | 'connected' | 'unconfigured' | 'error';
  databaseProvider?: string;
  databaseLatencyMs?: number | null;
  databaseError?: string | null;
  schemaTableCount?: number;
  firebaseConfigured?: boolean;
  firebaseProjectId?: string | null;
  websocketPath?: string;
  pythonFastApiReferencePath: string;
  uptimeSeconds?: number;
  activeSandboxSessions?: number;
  activeWsClients?: number;
  memoryRssMb?: number;
}

export interface ModuleStatusItem {
  number: number;
  title: string;
  status: 'implemented' | 'partial' | 'test_mode' | 'planned';
  summary: string;
  dataSource: DataSourceTag;
  realWorldRequirement?: string;
}

export interface RoadClosureRecord {
  id: number;
  segmentId: string;
  reason: string;
  severity: ClosureSeverity;
  active: boolean;
  createdAt: string;
}

export interface CameraSourceRecord {
  id: number;
  cameraCode: string;
  intersectionId: string;
  direction: CardinalDirection;
  sourceType: 'simulated_test' | 'rtsp_unconfigured' | 'local_video_upload';
  streamUrlPlaceholder?: string | null;
  active: boolean;
  createdAt: string;
}

export interface EmergencyDispatchRecord {
  id: number;
  unitCode: string;
  vehicleType: string;
  originId: string;
  destinationId: string;
  routeIntersectionIds: string[];
  estimatedEtaSeconds: number;
  status: string;
  createdAt: string;
}

export type NavSectionId =
  | 'overview'
  | 'map'
  | 'intersections'
  | 'cameras'
  | 'signals'
  | 'coordination'
  | 'network_intel'
  | 'command_shell'
  | 'analytics'
  | 'digital_twin'
  | 'operations'
  | 'pilot_ops'
  | 'cities'
  | 'emergency'
  | 'routes'
  | 'simulation'
  | 'settings';
