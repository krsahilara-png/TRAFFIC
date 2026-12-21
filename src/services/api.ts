import { authFetch } from '../lib/firebase.ts';
import { resolveApiUrl } from '../lib/runtimeConfig.ts';
import type {
  BenchmarkResult,
  BhopalNetworkGraph,
  CameraSourceRecord,
  CardinalDirection,
  ClosureSeverity,
  EmergencyCorridor,
  EmergencyDispatchRecord,
  HealthStatus,
  ModuleStatusItem,
  RoadClosureRecord,
  RoutePrediction,
  SignalControlMode,
  SimulationSnapshot,
} from '../types/traffic.ts';
import type {
  CvAnalysisSessionRecord,
  CvSessionSummaryPayload,
  IntersectionCvTelemetry,
} from '../cv/types.ts';
import type {
  CameraControlBenchmarkResult,
  CameraTelemetryPacket,
  RecordedTelemetryEvent,
  TelemetryIngestionResult,
} from '../predictive/types.ts';
import type {
  ControllerParameters,
  FourWayBenchmarkResult,
  OptimizationCandidateResult,
  OptimizationExperimentRecord,
  OptimizationExperimentResult,
  OptimizationParameterConfigRecord,
  PredictionEvaluationRecord,
  SignalDecisionExplanation,
  SignalDecisionExplanationRecord,
} from '../explainability/types.ts';
import type {
  BalancedRoutePlan,
  CoordinationPlanRecord,
  CorridorOptimizationRecord,
  EmergencyCorridorPlanRecord,
  NetworkBenchmarkExperimentResult,
  NetworkOptimizationExperimentRecord,
  NetworkStateSnapshotRecord,
} from '../coordination/types.ts';
import type {
  CalibrationExperimentDbRecord,
  CalibrationExperimentResult,
  DigitalTwinComparisonReport,
  ParsedTrafficDatasetResult,
  ShadowModeDbRecord,
  ShadowModeEvaluationResult,
  ShadowModeRecommendation,
  TrafficDatasetRecord,
  TwinCalibrationParameters,
} from '../digitalTwin/types.ts';
import type {
  AlertThresholdConfig,
  AuditLogRecord,
  AuthSessionVerificationDto,
  BackupReadinessReport,
  CentralSystemHealthReport,
  OperationalAlertRecord,
  OperationalErrorRecord,
  PerformanceMetricsSummary,
} from '../operations/types.ts';
import type {
  IncidentCategory,
  IncidentSeverity,
  OperatorWorkspaceSummary,
  PilotConfigRecord,
  PilotReportRecord,
  RecommendationDecision,
  RecommendationReviewRecord,
  TrafficIncidentRecord,
} from '../pilot/types.ts';

let cachedSandboxId: string | null = null;

/**
 * Per-tab isolated sandbox session ID so unauthenticated sessions never mutate another user's simulation.
 */
export function getSandboxId(): string {
  if (cachedSandboxId) return cachedSandboxId;
  try {
    const existing = window.sessionStorage.getItem('urbanflow_sandbox_id');
    if (existing && /^[A-Za-z0-9_-]{16,64}$/.test(existing)) {
      cachedSandboxId = existing;
      return existing;
    }
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '')
        : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
    window.sessionStorage.setItem('urbanflow_sandbox_id', generated);
    cachedSandboxId = generated;
    return generated;
  } catch {
    cachedSandboxId = `sb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    return cachedSandboxId;
  }
}

const DEFAULT_API_TIMEOUT_MS = 15_000;
const HEAVY_COMPUTE_TIMEOUT_MS = 60_000;

export async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_API_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const callerSignal = init.signal;
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }
  const timer =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? globalThis.setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  const resolvedUrl = resolveApiUrl(input);
  try {
    return await fetch(resolvedUrl, { ...init, signal: controller.signal });
  } catch (err: unknown) {
    if (timedOut) {
      throw new Error(`Request timed out after ${timeoutMs}ms while contacting ${resolvedUrl}.`);
    }
    throw err;
  } finally {
    if (timer !== null) globalThis.clearTimeout(timer);
    if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
  }
}

function sandboxHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'X-UrbanFlow-Sandbox-Id': getSandboxId(),
    ...extra,
  };
}

async function parseJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      if (body?.error) message = body.error;
    } catch {
      // ignore non-JSON error body
    }
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

export async function fetchHealth(probeDb = false): Promise<HealthStatus> {
  const url = probeDb ? '/api/health?probe=db' : '/api/health';
  return parseJson<HealthStatus>(await fetchWithTimeout(url));
}

export async function fetchNetworkAndModules(): Promise<{
  network: BhopalNetworkGraph;
  modules: ModuleStatusItem[];
}> {
  return parseJson(await fetchWithTimeout('/api/network'));
}

export async function fetchSimulationState(): Promise<SimulationSnapshot> {
  return parseJson(
    await fetchWithTimeout('/api/simulation/state', {
      headers: sandboxHeaders(),
    }),
  );
}

export async function updateSimulationControl(payload: {
  running?: boolean;
  speedMultiplier?: number;
  demandMultiplier?: number;
  networkControlMode?: SignalControlMode;
  spillbackGuardEnabled?: boolean;
  action?: 'step' | 'reset';
  seed?: number;
}): Promise<SimulationSnapshot> {
  return parseJson(
    await fetchWithTimeout('/api/simulation/control', {
      method: 'POST',
      headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    }),
  );
}

export async function applySessionSignalOverride(payload: {
  intersectionId: string;
  controlMode: SignalControlMode;
  greenNsSeconds: number;
  greenEwSeconds: number;
  spillbackGuard: boolean;
}): Promise<SimulationSnapshot> {
  return parseJson(
    await fetchWithTimeout('/api/simulation/signals/override', {
      method: 'POST',
      headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    }),
  );
}

export async function applySessionClosure(payload: {
  segmentId: string;
  reason: string;
  severity?: ClosureSeverity;
  active: boolean;
}): Promise<{ closures: RoadClosureRecord[]; snapshot: SimulationSnapshot }> {
  return parseJson(
    await fetchWithTimeout('/api/simulation/closures', {
      method: 'POST',
      headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    }),
  );
}

export async function dispatchSimulationEmergency(payload: {
  unitCode: string;
  vehicleType: 'ambulance' | 'fire_tender' | 'police_escort';
  originId: string;
  destinationId: string;
}): Promise<{ corridor: EmergencyCorridor; snapshot: SimulationSnapshot }> {
  return parseJson(
    await fetchWithTimeout('/api/simulation/emergency/dispatch', {
      method: 'POST',
      headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    }),
  );
}

export async function clearSimulationEmergency(
  corridorId: string,
): Promise<{ snapshot: SimulationSnapshot }> {
  return parseJson(
    await fetchWithTimeout(`/api/simulation/emergency/${encodeURIComponent(corridorId)}`, {
      method: 'DELETE',
      headers: sandboxHeaders(),
    }),
  );
}

export async function computeRouteApi(payload: {
  originId: string;
  destinationId: string;
  algorithm: 'dijkstra' | 'astar';
}): Promise<RoutePrediction> {
  return parseJson(
    await fetchWithTimeout('/api/routes/compute', {
      method: 'POST',
      headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    }),
  );
}

export async function runBenchmarkApi(payload: {
  name?: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  adaptiveMode: 'adaptive' | 'coordinated' | 'drl_experimental';
}): Promise<BenchmarkResult> {
  return parseJson(
    await fetchWithTimeout(
      '/api/benchmarks/run',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      HEAVY_COMPUTE_TIMEOUT_MS,
    ),
  );
}

// --- Authenticated Cloud SQL Persistence Calls ---

export interface PersistedDbState {
  dataSource: 'PERSISTED_DB';
  role?: 'admin' | 'operator';
  closures: RoadClosureRecord[];
  overrides: {
    id: number;
    intersectionId: string;
    controlMode: SignalControlMode;
    greenNsSeconds: number;
    greenEwSeconds: number;
    spillbackGuard: boolean;
    updatedAt: string;
  }[];
  dispatches: EmergencyDispatchRecord[];
  benchmarks: {
    id: number;
    name: string;
    seed: number;
    demandMultiplier: number;
    steps: number;
    fixedAvgWaitSec: number;
    adaptiveAvgWaitSec: number;
    fixedThroughput: number;
    adaptiveThroughput: number;
    fixedMaxQueue: number;
    adaptiveMaxQueue: number;
    waitReductionPct: number;
    createdAt: string;
  }[];
  cameras: CameraSourceRecord[];
  cvSessions: CvAnalysisSessionRecord[];
  parameterConfigs?: OptimizationParameterConfigRecord[];
  optimizationExperiments?: OptimizationExperimentRecord[];
  predictionEvaluations?: PredictionEvaluationRecord[];
  decisionExplanations?: SignalDecisionExplanationRecord[];
  coordinationPlans?: CoordinationPlanRecord[];
  corridorOptimizations?: CorridorOptimizationRecord[];
  networkSnapshots?: NetworkStateSnapshotRecord[];
  emergencyCorridorPlans?: EmergencyCorridorPlanRecord[];
  networkExperiments?: NetworkOptimizationExperimentRecord[];
  trafficDatasets?: TrafficDatasetRecord[];
  calibrationExperiments?: CalibrationExperimentDbRecord[];
  shadowModeRecords?: ShadowModeDbRecord[];
}

export async function fetchPersistedDbState(): Promise<PersistedDbState> {
  return parseJson(
    await authFetch('/api/db/state', {
      headers: sandboxHeaders(),
    }),
  );
}

export async function persistRoadClosure(payload: {
  segmentId: string;
  reason: string;
  severity: ClosureSeverity;
}): Promise<{ closure: RoadClosureRecord }> {
  return parseJson(
    await authFetch('/api/db/closures', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function deletePersistedRoadClosure(closureId: number): Promise<void> {
  await parseJson(
    await authFetch(`/api/db/closures/${closureId}`, {
      method: 'DELETE',
    }),
  );
}

export async function persistSignalOverride(payload: {
  intersectionId: string;
  controlMode: SignalControlMode;
  greenNsSeconds: number;
  greenEwSeconds: number;
  spillbackGuard: boolean;
}): Promise<void> {
  await parseJson(
    await authFetch('/api/db/signals', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function persistEmergencyDispatch(payload: {
  unitCode: string;
  vehicleType: string;
  originId: string;
  destinationId: string;
  routeIntersectionIds: string[];
  estimatedEtaSeconds: number;
}): Promise<{ dispatch: EmergencyDispatchRecord }> {
  return parseJson(
    await authFetch('/api/db/emergencies', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function persistBenchmarkRun(payload: {
  name: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  fixedAvgWaitSec: number;
  adaptiveAvgWaitSec: number;
  fixedThroughput: number;
  adaptiveThroughput: number;
  fixedMaxQueue: number;
  adaptiveMaxQueue: number;
  waitReductionPct: number;
}): Promise<void> {
  await parseJson(
    await authFetch('/api/db/benchmarks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function persistCameraSource(payload: {
  cameraCode: string;
  intersectionId: string;
  direction: CardinalDirection;
  sourceType: 'simulated_test' | 'rtsp_unconfigured' | 'local_video_upload';
  streamUrlPlaceholder?: string;
}): Promise<{ camera: CameraSourceRecord }> {
  return parseJson(
    await authFetch('/api/db/cameras', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function ingestCvIntersectionTelemetry(
  payload: CameraTelemetryPacket | IntersectionCvTelemetry,
): Promise<{
  ingested: CameraTelemetryPacket;
  ingestion: TelemetryIngestionResult;
  snapshot: SimulationSnapshot;
}> {
  return parseJson(
    await fetchWithTimeout('/api/cv/telemetry', {
      method: 'POST',
      headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    }),
  );
}

export async function reportCvCameraFailure(payload: {
  intersectionId: string;
  cameraId: string;
  status: 'disconnected' | 'inference_error' | 'stale' | 'idle';
  reason?: string;
}): Promise<{ ingestion: TelemetryIngestionResult; snapshot: SimulationSnapshot }> {
  return parseJson(
    await fetchWithTimeout('/api/cv/telemetry/failure', {
      method: 'POST',
      headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    }),
  );
}

export async function runCameraControlBenchmarkApi(payload: {
  name?: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  adaptiveMode: 'adaptive' | 'coordinated';
  recordedTelemetry?: RecordedTelemetryEvent[];
}): Promise<CameraControlBenchmarkResult> {
  return parseJson(
    await fetchWithTimeout(
      '/api/benchmarks/camera-control',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      HEAVY_COMPUTE_TIMEOUT_MS,
    ),
  );
}

export async function persistCvAnalysisSession(
  payload: CvSessionSummaryPayload,
): Promise<{ cvSession: CvAnalysisSessionRecord }> {
  return parseJson(
    await authFetch('/api/db/cv-sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function deletePersistedCvAnalysisSession(sessionId: number): Promise<void> {
  await parseJson(
    await authFetch(`/api/db/cv-sessions/${sessionId}`, {
      method: 'DELETE',
    }),
  );
}

// ── Module 6: Explainable AI, Bounded Parameter Optimization & 4-Way Benchmarking APIs ──

export async function applyControllerParametersApi(payload: {
  parameters?: ControllerParameters;
  versionLabel?: string;
  reset?: boolean;
}): Promise<{
  parameters: ControllerParameters;
  versionLabel: string;
  snapshot: SimulationSnapshot;
}> {
  return parseJson(
    await fetchWithTimeout('/api/simulation/parameters', {
      method: 'POST',
      headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    }),
  );
}

export async function runOptimizationExperimentApi(payload: {
  name?: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  targetIntersectionId: string;
  recordedTelemetry?: RecordedTelemetryEvent[];
  baselineParameters?: Partial<ControllerParameters>;
  baselineVersion?: string;
  customCandidates?: Array<{ label?: string; parameters: Partial<ControllerParameters> }>;
}): Promise<OptimizationExperimentResult> {
  return parseJson(
    await fetchWithTimeout(
      '/api/optimization/run',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      HEAVY_COMPUTE_TIMEOUT_MS,
    ),
  );
}

export async function runFourWayBenchmarkApi(payload: {
  name?: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  targetIntersectionId: string;
  recordedTelemetry?: RecordedTelemetryEvent[];
  optimizedParameters?: ControllerParameters;
  optimizedConfigVersion?: string;
}): Promise<FourWayBenchmarkResult> {
  return parseJson(
    await fetchWithTimeout(
      '/api/benchmarks/four-way',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      HEAVY_COMPUTE_TIMEOUT_MS,
    ),
  );
}

export async function persistParameterConfig(payload: {
  versionLabel: string;
  name: string;
  parameters: ControllerParameters;
  activate?: boolean;
  notes?: string | null;
}): Promise<{ config: OptimizationParameterConfigRecord }> {
  return parseJson(
    await authFetch('/api/db/parameter-configs', {
      method: 'POST',
      headers: sandboxHeaders(),
      body: JSON.stringify(payload),
    }),
  );
}

export async function activateOrRollbackParameterConfigApi(
  configId: number,
  rollback = false,
): Promise<{ config: OptimizationParameterConfigRecord }> {
  return parseJson(
    await authFetch(`/api/db/parameter-configs/${configId}/activate`, {
      method: 'POST',
      headers: sandboxHeaders(),
      body: JSON.stringify({ rollback }),
    }),
  );
}

export async function deletePersistedParameterConfig(configId: number): Promise<void> {
  await parseJson(
    await authFetch(`/api/db/parameter-configs/${configId}`, {
      method: 'DELETE',
    }),
  );
}

export async function persistOptimizationExperiment(payload: {
  name: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  telemetrySource: string;
  configVersion: string;
  baselineConfigVersion: string;
  bestParameters: ControllerParameters;
  fourWayResults?: FourWayBenchmarkResult | null;
  candidateSummaries: OptimizationCandidateResult[];
  safetyViolations: number;
  assessment: string;
}): Promise<{ experiment: OptimizationExperimentRecord }> {
  return parseJson(
    await authFetch('/api/db/optimization-experiments', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function deletePersistedOptimizationExperiment(experimentId: number): Promise<void> {
  await parseJson(
    await authFetch(`/api/db/optimization-experiments/${experimentId}`, {
      method: 'DELETE',
    }),
  );
}

export async function persistPredictionEvaluation(payload: {
  experimentId?: number | null;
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
}): Promise<{ evaluation: PredictionEvaluationRecord }> {
  return parseJson(
    await authFetch('/api/db/prediction-evaluations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function persistSignalDecisionExplanation(
  payload: SignalDecisionExplanation,
): Promise<{ explanation: SignalDecisionExplanationRecord }> {
  return parseJson(
    await authFetch('/api/db/decision-explanations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

// ── Module 7: Multi-Intersection Cooperative Intelligence & City-Wide Coordination APIs ──

export async function setCooperativeModeApi(
  cooperativeModeEnabled: boolean,
): Promise<{ cooperativeModeEnabled: boolean; snapshot: SimulationSnapshot }> {
  return parseJson(
    await fetchWithTimeout('/api/coordination/mode', {
      method: 'POST',
      headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ cooperativeModeEnabled }),
    }),
  );
}

export async function updateNeighborFaultApi(payload: {
  action: 'inject' | 'clear';
  intersectionId?: string;
  status?: 'stale' | 'disconnected';
  ageSec?: number;
  reason?: string;
}): Promise<{ snapshot: SimulationSnapshot }> {
  return parseJson(
    await fetchWithTimeout('/api/coordination/fault', {
      method: 'POST',
      headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    }),
  );
}

export async function computeBalancedRouteApi(payload: {
  originId: string;
  destinationId: string;
  algorithm: 'dijkstra' | 'astar';
}): Promise<BalancedRoutePlan> {
  return parseJson(
    await fetchWithTimeout('/api/routes/balanced', {
      method: 'POST',
      headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    }),
  );
}

export async function runNetworkBenchmarkApi(payload: {
  name?: string;
  seeds: number[];
  demandLevels: number[];
  steps: number;
  closures?: Array<{ segmentId: string; reason: string; severity: 'full' | 'partial' }>;
  emergencyOriginId?: string;
  emergencyDestinationId?: string;
}): Promise<NetworkBenchmarkExperimentResult> {
  return parseJson(
    await fetchWithTimeout(
      '/api/benchmarks/network',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      HEAVY_COMPUTE_TIMEOUT_MS,
    ),
  );
}

export async function persistCoordinationPlan(payload: {
  name: string;
  overallStatus: string;
  participatingIntersections: string[];
  corridorCount: number;
  confidence: number;
  uncertaintyPct: number;
  safetyConstraints: string[];
  planPayload: Record<string, unknown>;
  recordedAtIso: string;
}): Promise<{ plan: CoordinationPlanRecord }> {
  return parseJson(
    await authFetch('/api/db/coordination-plans', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function persistCorridorOptimization(payload: {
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
}): Promise<{ optimization: CorridorOptimizationRecord }> {
  return parseJson(
    await authFetch('/api/db/corridor-optimizations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function persistNetworkSnapshot(payload: {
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
}): Promise<{ snapshotRecord: NetworkStateSnapshotRecord }> {
  return parseJson(
    await authFetch('/api/db/network-snapshots', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function persistEmergencyCorridorPlan(payload: {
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
}): Promise<{ emergencyPlan: EmergencyCorridorPlanRecord }> {
  return parseJson(
    await authFetch('/api/db/emergency-corridor-plans', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function persistNetworkExperiment(payload: {
  name: string;
  seeds: number[];
  demandLevels: number[];
  steps: number;
  totalSafetyViolations: number;
  aggregates: Record<string, unknown>;
  runsSummary: Array<Record<string, unknown>>;
  assessment: string;
}): Promise<{ experiment: NetworkOptimizationExperimentRecord }> {
  return parseJson(
    await authFetch('/api/db/network-experiments', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

// ── Module 9: Digital Twin Validation, Calibration & Shadow Mode APIs ──

export async function fetchSampleDigitalTwinCsv(): Promise<{
  name: string;
  format: 'csv';
  sourceAttribution: string;
  versionLabel: string;
  content: string;
}> {
  return parseJson(await fetchWithTimeout('/api/digital-twin/sample-csv'));
}

export async function validateDigitalTwinDatasetApi(payload: {
  name: string;
  format: 'csv' | 'geojson';
  content: string;
  sourceAttribution: string;
  versionLabel: string;
}): Promise<ParsedTrafficDatasetResult> {
  return parseJson(
    await fetchWithTimeout('/api/digital-twin/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  );
}

export async function compareDigitalTwinDatasetApi(payload: {
  name: string;
  format: 'csv' | 'geojson';
  content: string;
  sourceAttribution: string;
  versionLabel: string;
  calibrationParameters?: TwinCalibrationParameters;
}): Promise<{ dataset: ParsedTrafficDatasetResult; report: DigitalTwinComparisonReport }> {
  return parseJson(
    await fetchWithTimeout('/api/digital-twin/compare', {
      method: 'POST',
      headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    }),
  );
}

export async function runDigitalTwinCalibrationApi(payload: {
  name?: string;
  format: 'csv' | 'geojson';
  content: string;
  sourceAttribution: string;
  versionLabel: string;
  seed?: number;
  steps?: number;
}): Promise<CalibrationExperimentResult> {
  return parseJson(
    await fetchWithTimeout(
      '/api/digital-twin/calibrate',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      HEAVY_COMPUTE_TIMEOUT_MS,
    ),
  );
}

export async function evaluateShadowModeApi(payload: {
  name: string;
  format: 'csv' | 'geojson';
  content: string;
  sourceAttribution: string;
  versionLabel: string;
}): Promise<ShadowModeEvaluationResult> {
  return parseJson(
    await fetchWithTimeout('/api/digital-twin/shadow-mode', {
      method: 'POST',
      headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    }),
  );
}

export async function persistTrafficDataset(payload: {
  name: string;
  format: 'csv' | 'geojson';
  content: string;
  sourceAttribution: string;
  versionLabel: string;
}): Promise<{ dataset: TrafficDatasetRecord }> {
  return parseJson(
    await authFetch('/api/db/digital-twin/datasets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function deletePersistedTrafficDataset(datasetId: number): Promise<void> {
  await parseJson(
    await authFetch(`/api/db/digital-twin/datasets/${datasetId}`, {
      method: 'DELETE',
    }),
  );
}

export async function persistCalibrationExperiment(payload: {
  datasetId?: number | null;
  name: string;
  configVersion: string;
  baselineConfigVersion: string;
  baselineParameters: TwinCalibrationParameters;
  calibratedParameters: TwinCalibrationParameters;
  baselineMetrics: Record<string, unknown>;
  calibratedMetrics: Record<string, unknown>;
  driftDetected: boolean;
  safetyViolations: number;
  activate?: boolean;
  assessment: string;
}): Promise<{ calibration: CalibrationExperimentDbRecord }> {
  return parseJson(
    await authFetch('/api/db/digital-twin/calibrations', {
      method: 'POST',
      headers: sandboxHeaders(),
      body: JSON.stringify(payload),
    }),
  );
}

export async function activateOrRollbackCalibrationApi(
  calibrationId: number,
  rollback = false,
): Promise<{ calibration: CalibrationExperimentDbRecord }> {
  return parseJson(
    await authFetch(`/api/db/digital-twin/calibrations/${calibrationId}/activate`, {
      method: 'POST',
      headers: sandboxHeaders(),
      body: JSON.stringify({ rollback }),
    }),
  );
}

export async function persistShadowModeRecords(payload: {
  datasetId?: number | null;
  records: ShadowModeRecommendation[];
}): Promise<{ records: ShadowModeDbRecord[] }> {
  return parseJson(
    await authFetch('/api/db/digital-twin/shadow-mode', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

// ── Module 10: Operations, Observability & Reliability ──

export async function fetchCentralSystemHealthApi(): Promise<CentralSystemHealthReport> {
  return parseJson(await fetchWithTimeout('/api/operations/health', { headers: sandboxHeaders() }));
}

export async function fetchOperationalMetricsApi(): Promise<PerformanceMetricsSummary> {
  return parseJson(await fetchWithTimeout('/api/operations/metrics', { headers: sandboxHeaders() }));
}

export async function fetchBackupReadinessApi(): Promise<BackupReadinessReport> {
  return parseJson(await fetchWithTimeout('/api/operations/backup-readiness'));
}

export async function fetchOperationalThresholdsApi(): Promise<{
  thresholds: AlertThresholdConfig;
}> {
  return parseJson(await authFetch('/api/operations/thresholds'));
}

export async function updateOperationalThresholdsApi(
  thresholds: AlertThresholdConfig,
): Promise<{ thresholds: AlertThresholdConfig }> {
  return parseJson(
    await authFetch('/api/operations/thresholds', {
      method: 'PUT',
      body: JSON.stringify(thresholds),
    }),
  );
}

export async function fetchOperationalAlertsApi(): Promise<{
  alerts: OperationalAlertRecord[];
  thresholds: AlertThresholdConfig;
}> {
  return parseJson(await authFetch('/api/operations/alerts', { headers: sandboxHeaders() }));
}

export async function acknowledgeAlertApi(
  alertId: number,
): Promise<{ alert: OperationalAlertRecord }> {
  return parseJson(
    await authFetch(`/api/operations/alerts/${alertId}/ack`, { method: 'POST' }),
  );
}

export async function resolveAlertApi(
  alertId: number,
): Promise<{ alert: OperationalAlertRecord }> {
  return parseJson(
    await authFetch(`/api/operations/alerts/${alertId}/resolve`, { method: 'POST' }),
  );
}

export async function fetchOperationalErrorsApi(): Promise<{
  errors: OperationalErrorRecord[];
}> {
  return parseJson(await authFetch('/api/operations/errors'));
}

export async function resolveOperationalErrorApi(
  errorId: number,
): Promise<{ errorRecord: OperationalErrorRecord }> {
  return parseJson(
    await authFetch(`/api/operations/errors/${errorId}/resolve`, { method: 'POST' }),
  );
}

export async function fetchAuditLogsApi(): Promise<{
  logs: AuditLogRecord[];
  role: 'admin' | 'operator';
}> {
  return parseJson(await authFetch('/api/operations/audit'));
}

export async function verifyAuthSessionApi(): Promise<AuthSessionVerificationDto> {
  return parseJson(await authFetch('/api/operations/auth-session'));
}

export async function verifyAdminAccessApi(): Promise<{
  allowed: boolean;
  role: 'admin' | 'operator';
  checkedAtIso: string;
}> {
  return parseJson(await authFetch('/api/operations/admin-check'));
}

// ── Module 11: Pilot Operations, Incidents & Recommendation Review ──

export async function fetchOperatorWorkspaceApi(
  authenticated = false,
): Promise<{ workspace: OperatorWorkspaceSummary; role: 'admin' | 'operator' | null }> {
  if (authenticated) {
    return parseJson(await authFetch('/api/pilot/workspace', { headers: sandboxHeaders() }));
  }
  return parseJson(await fetchWithTimeout('/api/pilot/workspace', { headers: sandboxHeaders() }));
}

export async function fetchTrafficIncidentsApi(): Promise<{ incidents: TrafficIncidentRecord[] }> {
  return parseJson(await authFetch('/api/pilot/incidents'));
}

export async function createTrafficIncidentApi(payload: {
  title: string;
  description: string;
  category: IncidentCategory;
  severity: IncidentSeverity;
  intersectionId: string | null;
  corridorId: string | null;
}): Promise<{ incident: TrafficIncidentRecord }> {
  return parseJson(
    await authFetch('/api/pilot/incidents', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function updateTrafficIncidentApi(
  incidentId: number,
  patch: {
    status?: 'open' | 'investigating' | 'resolved';
    assignedToEmail?: string | null;
    resolutionNotes?: string | null;
  },
): Promise<{ incident: TrafficIncidentRecord }> {
  return parseJson(
    await authFetch(`/api/pilot/incidents/${incidentId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  );
}

export async function fetchRecommendationReviewsApi(): Promise<{
  reviews: RecommendationReviewRecord[];
  physicalHardwareControlBlocked: boolean;
}> {
  return parseJson(await authFetch('/api/pilot/reviews'));
}

export async function submitRecommendationReviewApi(payload: {
  sourceModule: string;
  candidateKey: string;
  intersectionId: string | null;
  corridorId: string | null;
  recommendationTitle: string;
  rationale: string;
  decision: RecommendationDecision;
  reviewerNotes?: string;
}): Promise<{ review: RecommendationReviewRecord; physicalHardwareControlBlocked: boolean }> {
  return parseJson(
    await authFetch('/api/pilot/reviews', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function fetchPilotConfigsApi(): Promise<{
  configs: PilotConfigRecord[];
  physicalHardwareLocked: boolean;
}> {
  return parseJson(await authFetch('/api/pilot/configs'));
}

export async function createPilotConfigApi(payload: {
  pilotName: string;
  corridorIds: string[];
  intersectionIds: string[];
  operatingMode: 'shadow_mode' | 'simulation_only';
  startDateIso: string;
  endDateIso: string;
  notes?: string;
  isActive?: boolean;
}): Promise<{ config: PilotConfigRecord }> {
  return parseJson(
    await authFetch('/api/pilot/configs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  );
}

export async function fetchPilotReportsApi(): Promise<{ reports: PilotReportRecord[] }> {
  return parseJson(await authFetch('/api/pilot/reports'));
}

export async function generatePilotReportApi(payload: {
  title?: string;
  periodLabel?: string;
}): Promise<{ report: PilotReportRecord }> {
  return parseJson(
    await authFetch('/api/pilot/reports/generate', {
      method: 'POST',
      timeoutMs: 30_000,
      headers: sandboxHeaders(),
      body: JSON.stringify(payload),
    }),
  );
}

export async function deletePilotReportApi(reportId: number): Promise<void> {
  await parseJson(await authFetch(`/api/pilot/reports/${reportId}`, { method: 'DELETE' }));
}

// =========================================================================
// UrbanFlow Intelligence Upgrade API Helpers
// =========================================================================

export async function fetchCongestionForecastApi(
  horizonMinutes: 15 | 30 | 60 = 30,
): Promise<import('../intelligence/congestionForecast.ts').CongestionForecastReport> {
  return parseJson(
    await fetchWithTimeout(`/api/intelligence/forecast?horizon=${horizonMinutes}`, {
      headers: sandboxHeaders(),
    }),
  );
}

export async function fetchEmergencyRouteOptionsApi(payload: {
  originId: string;
  destinationId: string;
  algorithm?: 'astar' | 'dijkstra';
  vehicleType?: 'ambulance' | 'fire_tender' | 'police_escort';
}): Promise<import('../intelligence/emergencyIntelligence.ts').EmergencyRouteComparison> {
  return parseJson(
    await fetchWithTimeout('/api/intelligence/emergency-routes', {
      method: 'POST',
      headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    }),
  );
}

export async function runTwinScenarioComparisonApi(payload: {
  seed?: number;
  steps?: number;
  strategyMode?: SignalControlMode;
  closureSegmentId?: string;
  selectedKeys?: import('../intelligence/twinScenarios.ts').TwinScenarioKey[];
}): Promise<import('../intelligence/twinScenarios.ts').TwinScenarioComparisonReport> {
  return parseJson(
    await fetchWithTimeout(
      '/api/intelligence/twin-scenarios',
      {
        method: 'POST',
        headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      },
      HEAVY_COMPUTE_TIMEOUT_MS,
    ),
  );
}

export interface CopilotStatusResponse {
  configured: boolean;
  provider: 'gemini' | 'unconfigured';
  model: string | null;
  requiresConfigurationMessage: string | null;
  safetyLock: 'SAFETY_BLOCK_ENFORCED';
  actuationAllowed: false;
}

export interface CopilotAskResponse {
  answer: string;
  provider: 'gemini';
  model: string;
  generatedAtIso: string;
  dataSource: 'SIMULATED_GROUNDED_AI';
  safetyNotice: string;
  referencedCorridors: Array<{
    corridorId: string;
    name: string;
    currentScore: number;
    predicted30mScore: number;
  }>;
  referencedIntersections: Array<{
    id: string;
    name: string;
    queue: number;
    occupancyPct: number;
    spillbackGated: boolean;
  }>;
  activeClosuresCount: number;
  activeEmergenciesCount: number;
}

export async function fetchCopilotStatusApi(): Promise<CopilotStatusResponse> {
  return parseJson(await fetchWithTimeout('/api/intelligence/copilot/status'));
}

export async function askCopilotApi(payload: {
  question: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}): Promise<CopilotAskResponse> {
  // Attach optional Firebase ID token if signed in (never blocks guest sandbox users)
  try {
    return await parseJson(
      await authFetch('/api/intelligence/copilot/ask', {
        method: 'POST',
        timeoutMs: 30_000,
        headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      }),
    );
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.includes('Operator sign-in is required')
    ) {
      return parseJson(
        await fetchWithTimeout(
          '/api/intelligence/copilot/ask',
          {
            method: 'POST',
            headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(payload),
          },
          30_000,
        ),
      );
    }
    throw err;
  }
}

export async function fetchFourWayIntelligenceApi(intersectionId?: string): Promise<{
  intersection?: import('../intelligence/fourWayIntelligence.ts').FourWayJunctionIntelligence;
  junctions?: import('../intelligence/fourWayIntelligence.ts').FourWayJunctionIntelligence[];
  count?: number;
  safetyLock: 'SAFETY_BLOCK_ENFORCED';
}> {
  const qs = intersectionId ? `?intersectionId=${encodeURIComponent(intersectionId)}` : '';
  return parseJson(
    await fetchWithTimeout(`/api/intelligence/four-way${qs}`, {
      headers: sandboxHeaders(),
    }),
  );
}

export async function fetchCameraAdapterStatusApi(): Promise<{
  supportedSources: {
    uploadedVideo: boolean;
    browserWebcamPermissionBased: boolean;
    rtspCctv: boolean;
    ipHttpHlsOnvif: boolean;
    municipalCctvConnected: boolean;
  };
  rtspAdapter: {
    connected: false;
    status: 'unconfigured';
    reason: string;
    externalRequirements: string[];
  };
  activeCameraIntersections: string[];
  fallbackIntersections: string[];
  cameraStates: Array<{
    intersectionId: string;
    cameraId: string | null;
    health: string;
    activeControlSource: string;
    fallbackActive: boolean;
    telemetryAgeSec: number | null;
    confidence: number;
    lastMeasuredAtIso: string | null;
  }>;
}> {
  return parseJson(
    await fetchWithTimeout('/api/intelligence/cameras/status', {
      headers: sandboxHeaders(),
    }),
  );
}

export async function fetchQueueSpillbackApi(params: {
  intersectionId: string;
  calibratedMetersPerPixel?: number | null;
}): Promise<{
  report: import('../intelligence/queueSpillback.ts').JunctionQueueSpillbackReport;
  safetyLock: 'SAFETY_BLOCK_ENFORCED';
}> {
  const qs = new URLSearchParams({ intersectionId: params.intersectionId });
  if (
    typeof params.calibratedMetersPerPixel === 'number' &&
    Number.isFinite(params.calibratedMetersPerPixel) &&
    params.calibratedMetersPerPixel > 0
  ) {
    qs.set('calibratedMetersPerPixel', String(params.calibratedMetersPerPixel));
  }
  return parseJson(
    await fetchWithTimeout(`/api/intelligence/queue-spillback?${qs.toString()}`, {
      headers: sandboxHeaders(),
    }),
  );
}

export async function runStrategyComparisonApi(payload: {
  scenarioKey?: import('../intelligence/twinScenarios.ts').TwinScenarioKey;
  seed?: number;
  steps?: number;
  closureSegmentId?: string;
}): Promise<import('../intelligence/strategySimulator.ts').FourStrategyComparisonReport> {
  return parseJson(
    await fetchWithTimeout(
      '/api/intelligence/strategy-comparison',
      {
        method: 'POST',
        headers: sandboxHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      },
      HEAVY_COMPUTE_TIMEOUT_MS,
    ),
  );
}
