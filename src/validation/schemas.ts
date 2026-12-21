import { INTERSECTION_BY_ID, SEGMENT_BY_ID } from '../traffic/bhopalNetwork.ts';
import { CORRIDOR_BY_ID } from '../coordination/corridors.ts';
import type { CityLookupMaps } from '../cities/types.ts';
import type {
  CardinalDirection,
  ClosureSeverity,
  SignalControlMode,
} from '../types/traffic.ts';
import type { RecordedTelemetryEvent } from '../predictive/types.ts';
import { validateControllerParameters } from '../explainability/parameters.ts';
import type {
  ControllerParameters,
  FourWayBenchmarkResult,
  OptimizationCandidateResult,
  SignalDecisionExplanation,
} from '../explainability/types.ts';

export const MIN_SAFE_GREEN_SEC = 15;
export const MAX_SAFE_GREEN_SEC = 55;

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

const ALLOWED_CONTROL_MODES: readonly SignalControlMode[] = [
  'fixed',
  'adaptive',
  'coordinated',
  'manual',
  'drl_experimental',
];

const ALLOWED_DIRECTIONS: readonly CardinalDirection[] = ['N', 'S', 'E', 'W'];
const ALLOWED_SEVERITIES: readonly ClosureSeverity[] = ['full', 'partial'];
const ALLOWED_EMERGENCY_TYPES = ['ambulance', 'fire_tender', 'police_escort'] as const;
const ALLOWED_CAMERA_SOURCE_TYPES = [
  'simulated_test',
  'rtsp_unconfigured',
  'local_video_upload',
] as const;

const SANDBOX_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const CALLSIGN_PATTERN = /^[A-Za-z0-9 _-]{2,40}$/;

export function isValidSandboxId(raw: unknown): raw is string {
  return typeof raw === 'string' && SANDBOX_ID_PATTERN.test(raw.trim());
}

function asRecord(input: unknown): Record<string, unknown> | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return null;
  }
  return input as Record<string, unknown>;
}

function cleanString(input: unknown, minLen: number, maxLen: number): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return null;
  return trimmed;
}

export function validateSimulationControlPayload(input: unknown): ValidationResult<{
  running?: boolean;
  speedMultiplier?: number;
  demandMultiplier?: number;
  networkControlMode?: SignalControlMode;
  spillbackGuardEnabled?: boolean;
  action?: 'step' | 'reset';
  seed?: number;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };

  const out: {
    running?: boolean;
    speedMultiplier?: number;
    demandMultiplier?: number;
    networkControlMode?: SignalControlMode;
    spillbackGuardEnabled?: boolean;
    action?: 'step' | 'reset';
    seed?: number;
  } = {};

  if (body.running !== undefined) {
    if (typeof body.running !== 'boolean') return { ok: false, error: 'running must be boolean.' };
    out.running = body.running;
  }

  if (body.speedMultiplier !== undefined) {
    const n = Number(body.speedMultiplier);
    if (!Number.isFinite(n) || n < 1 || n > 4) {
      return { ok: false, error: 'speedMultiplier must be between 1 and 4.' };
    }
    out.speedMultiplier = n;
  }

  if (body.demandMultiplier !== undefined) {
    const n = Number(body.demandMultiplier);
    if (!Number.isFinite(n) || n < 0.4 || n > 2.5) {
      return { ok: false, error: 'demandMultiplier must be between 0.4 and 2.5.' };
    }
    out.demandMultiplier = n;
  }

  if (body.networkControlMode !== undefined) {
    if (
      typeof body.networkControlMode !== 'string' ||
      !ALLOWED_CONTROL_MODES.includes(body.networkControlMode as SignalControlMode)
    ) {
      return { ok: false, error: 'Invalid networkControlMode.' };
    }
    out.networkControlMode = body.networkControlMode as SignalControlMode;
  }

  if (body.spillbackGuardEnabled !== undefined) {
    if (typeof body.spillbackGuardEnabled !== 'boolean') {
      return { ok: false, error: 'spillbackGuardEnabled must be boolean.' };
    }
    out.spillbackGuardEnabled = body.spillbackGuardEnabled;
  }

  if (body.action !== undefined) {
    if (body.action !== 'step' && body.action !== 'reset') {
      return { ok: false, error: 'action must be "step" or "reset".' };
    }
    out.action = body.action;
  }

  if (body.seed !== undefined) {
    const s = Number(body.seed);
    if (!Number.isInteger(s) || s < 1 || s > 2_147_483_647) {
      return { ok: false, error: 'seed must be a positive 32-bit integer.' };
    }
    out.seed = s;
  }

  return { ok: true, value: out };
}

export function validateSignalOverridePayload(input: unknown): ValidationResult<{
  intersectionId: string;
  controlMode: SignalControlMode;
  greenNsSeconds: number;
  greenEwSeconds: number;
  spillbackGuard: boolean;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };

  if (typeof body.intersectionId !== 'string' || !INTERSECTION_BY_ID.has(body.intersectionId)) {
    return { ok: false, error: 'Unknown or invalid Bhopal intersectionId.' };
  }

  if (
    typeof body.controlMode !== 'string' ||
    !ALLOWED_CONTROL_MODES.includes(body.controlMode as SignalControlMode)
  ) {
    return { ok: false, error: 'Invalid signal controlMode.' };
  }

  const greenNs = Number(body.greenNsSeconds);
  const greenEw = Number(body.greenEwSeconds);
  if (
    !Number.isInteger(greenNs) ||
    greenNs < MIN_SAFE_GREEN_SEC ||
    greenNs > MAX_SAFE_GREEN_SEC
  ) {
    return {
      ok: false,
      error: `Unsafe N-S green timing: must be an integer between ${MIN_SAFE_GREEN_SEC}s (pedestrian minimum) and ${MAX_SAFE_GREEN_SEC}s.`,
    };
  }
  if (
    !Number.isInteger(greenEw) ||
    greenEw < MIN_SAFE_GREEN_SEC ||
    greenEw > MAX_SAFE_GREEN_SEC
  ) {
    return {
      ok: false,
      error: `Unsafe E-W green timing: must be an integer between ${MIN_SAFE_GREEN_SEC}s (pedestrian minimum) and ${MAX_SAFE_GREEN_SEC}s.`,
    };
  }

  if (typeof body.spillbackGuard !== 'boolean') {
    return { ok: false, error: 'spillbackGuard must be boolean.' };
  }

  return {
    ok: true,
    value: {
      intersectionId: body.intersectionId,
      controlMode: body.controlMode as SignalControlMode,
      greenNsSeconds: greenNs,
      greenEwSeconds: greenEw,
      spillbackGuard: body.spillbackGuard,
    },
  };
}

export function validateRoadClosurePayload(input: unknown): ValidationResult<{
  segmentId: string;
  reason: string;
  severity: ClosureSeverity;
  active: boolean;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };

  if (typeof body.segmentId !== 'string' || !SEGMENT_BY_ID.has(body.segmentId)) {
    return { ok: false, error: 'Unknown or invalid Bhopal segmentId.' };
  }

  const active = body.active === undefined ? true : body.active;
  if (typeof active !== 'boolean') {
    return { ok: false, error: 'active must be boolean.' };
  }

  const severity = body.severity === undefined ? 'full' : body.severity;
  if (
    typeof severity !== 'string' ||
    !ALLOWED_SEVERITIES.includes(severity as ClosureSeverity)
  ) {
    return { ok: false, error: 'severity must be "full" or "partial".' };
  }

  let reason = '';
  if (active) {
    const cleaned = cleanString(body.reason, 2, 180);
    if (!cleaned) {
      return { ok: false, error: 'reason must be between 2 and 180 characters.' };
    }
    reason = cleaned;
  }

  return {
    ok: true,
    value: {
      segmentId: body.segmentId,
      reason,
      severity: severity as ClosureSeverity,
      active,
    },
  };
}

export function validateEmergencyDispatchPayload(input: unknown): ValidationResult<{
  unitCode: string;
  vehicleType: 'ambulance' | 'fire_tender' | 'police_escort';
  originId: string;
  destinationId: string;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };

  if (typeof body.originId !== 'string' || !INTERSECTION_BY_ID.has(body.originId)) {
    return { ok: false, error: 'Unknown or invalid Bhopal originId.' };
  }
  if (typeof body.destinationId !== 'string' || !INTERSECTION_BY_ID.has(body.destinationId)) {
    return { ok: false, error: 'Unknown or invalid Bhopal destinationId.' };
  }
  if (body.originId === body.destinationId) {
    return { ok: false, error: 'originId and destinationId must differ.' };
  }

  const unitCode = cleanString(body.unitCode, 2, 40);
  if (!unitCode || !CALLSIGN_PATTERN.test(unitCode)) {
    return {
      ok: false,
      error: 'unitCode must be 2-40 alphanumeric, space, underscore, or hyphen characters.',
    };
  }

  const vType = body.vehicleType ?? 'ambulance';
  if (
    typeof vType !== 'string' ||
    !(ALLOWED_EMERGENCY_TYPES as readonly string[]).includes(vType)
  ) {
    return { ok: false, error: 'Invalid emergency vehicleType.' };
  }

  return {
    ok: true,
    value: {
      unitCode,
      vehicleType: vType as 'ambulance' | 'fire_tender' | 'police_escort',
      originId: body.originId,
      destinationId: body.destinationId,
    },
  };
}

export function validateRoutePayload(input: unknown): ValidationResult<{
  originId: string;
  destinationId: string;
  algorithm: 'dijkstra' | 'astar';
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };

  if (typeof body.originId !== 'string' || !INTERSECTION_BY_ID.has(body.originId)) {
    return { ok: false, error: 'Unknown or invalid Bhopal originId.' };
  }
  if (typeof body.destinationId !== 'string' || !INTERSECTION_BY_ID.has(body.destinationId)) {
    return { ok: false, error: 'Unknown or invalid Bhopal destinationId.' };
  }
  const alg = body.algorithm ?? 'astar';
  if (alg !== 'dijkstra' && alg !== 'astar') {
    return { ok: false, error: 'algorithm must be "dijkstra" or "astar".' };
  }
  return {
    ok: true,
    value: {
      originId: body.originId,
      destinationId: body.destinationId,
      algorithm: alg,
    },
  };
}

export function validateBenchmarkRunRequest(input: unknown): ValidationResult<{
  name: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  adaptiveMode: 'adaptive' | 'coordinated' | 'drl_experimental';
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };

  const seed = body.seed === undefined ? 202604 : Number(body.seed);
  if (!Number.isInteger(seed) || seed < 1 || seed > 2_147_483_647) {
    return { ok: false, error: 'seed must be a positive 32-bit integer.' };
  }

  const demandMultiplier =
    body.demandMultiplier === undefined ? 1.5 : Number(body.demandMultiplier);
  if (!Number.isFinite(demandMultiplier) || demandMultiplier < 0.5 || demandMultiplier > 2.5) {
    return { ok: false, error: 'demandMultiplier must be between 0.5 and 2.5.' };
  }

  const steps = body.steps === undefined ? 120 : Number(body.steps);
  if (!Number.isInteger(steps) || steps < 30 || steps > 240) {
    return { ok: false, error: 'steps must be an integer between 30 and 240.' };
  }

  const mode = body.adaptiveMode ?? 'coordinated';
  if (mode !== 'adaptive' && mode !== 'coordinated' && mode !== 'drl_experimental') {
    return { ok: false, error: 'Invalid adaptiveMode.' };
  }

  const name =
    body.name === undefined
      ? `Bhopal ${mode} vs Fixed (Seed ${seed})`
      : cleanString(body.name, 2, 120);
  if (!name) {
    return { ok: false, error: 'name must be between 2 and 120 characters.' };
  }

  return {
    ok: true,
    value: { name, seed, demandMultiplier, steps, adaptiveMode: mode },
  };
}

export function validatePersistBenchmarkPayload(input: unknown): ValidationResult<{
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
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };

  const name = cleanString(body.name, 2, 120);
  if (!name) return { ok: false, error: 'name must be between 2 and 120 characters.' };

  const seed = Number(body.seed);
  const demandMultiplier = Number(body.demandMultiplier);
  const steps = Number(body.steps);
  const fixedAvgWaitSec = Number(body.fixedAvgWaitSec);
  const adaptiveAvgWaitSec = Number(body.adaptiveAvgWaitSec);
  const fixedThroughput = Number(body.fixedThroughput);
  const adaptiveThroughput = Number(body.adaptiveThroughput);
  const fixedMaxQueue = Number(body.fixedMaxQueue);
  const adaptiveMaxQueue = Number(body.adaptiveMaxQueue);
  const waitReductionPct = Number(body.waitReductionPct);

  const nums = [
    seed,
    demandMultiplier,
    steps,
    fixedAvgWaitSec,
    adaptiveAvgWaitSec,
    fixedThroughput,
    adaptiveThroughput,
    fixedMaxQueue,
    adaptiveMaxQueue,
    waitReductionPct,
  ];
  if (!nums.every((n) => Number.isFinite(n))) {
    return { ok: false, error: 'All benchmark numeric fields must be finite numbers.' };
  }
  if (!Number.isInteger(seed) || !Number.isInteger(steps) || steps < 30 || steps > 240) {
    return { ok: false, error: 'seed and steps must be valid integers.' };
  }

  return {
    ok: true,
    value: {
      name,
      seed,
      demandMultiplier,
      steps,
      fixedAvgWaitSec,
      adaptiveAvgWaitSec,
      fixedThroughput: Math.max(0, Math.round(fixedThroughput)),
      adaptiveThroughput: Math.max(0, Math.round(adaptiveThroughput)),
      fixedMaxQueue: Math.max(0, Math.round(fixedMaxQueue)),
      adaptiveMaxQueue: Math.max(0, Math.round(adaptiveMaxQueue)),
      waitReductionPct,
    },
  };
}

export function validateCameraSourcePayload(input: unknown): ValidationResult<{
  cameraCode: string;
  intersectionId: string;
  direction: CardinalDirection;
  sourceType: 'simulated_test' | 'rtsp_unconfigured' | 'local_video_upload';
  streamUrlPlaceholder?: string;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };

  const cameraCode = cleanString(body.cameraCode, 2, 40);
  if (!cameraCode || !CALLSIGN_PATTERN.test(cameraCode)) {
    return { ok: false, error: 'cameraCode must be 2-40 valid characters.' };
  }

  if (typeof body.intersectionId !== 'string' || !INTERSECTION_BY_ID.has(body.intersectionId)) {
    return { ok: false, error: 'Unknown or invalid Bhopal intersectionId.' };
  }

  if (
    typeof body.direction !== 'string' ||
    !ALLOWED_DIRECTIONS.includes(body.direction as CardinalDirection)
  ) {
    return { ok: false, error: 'direction must be N, S, E, or W.' };
  }

  if (
    typeof body.sourceType !== 'string' ||
    !(ALLOWED_CAMERA_SOURCE_TYPES as readonly string[]).includes(body.sourceType)
  ) {
    return { ok: false, error: 'Invalid camera sourceType.' };
  }

  let streamUrlPlaceholder: string | undefined;
  if (body.streamUrlPlaceholder !== undefined && body.streamUrlPlaceholder !== '') {
    const cleaned = cleanString(body.streamUrlPlaceholder, 1, 250);
    if (!cleaned) {
      return { ok: false, error: 'streamUrlPlaceholder must be <= 250 characters.' };
    }
    const lower = cleaned.toLowerCase();
    if (lower.startsWith('javascript:') || lower.startsWith('data:')) {
      return { ok: false, error: 'Invalid stream URL scheme.' };
    }
    streamUrlPlaceholder = cleaned;
  }

  return {
    ok: true,
    value: {
      cameraCode,
      intersectionId: body.intersectionId,
      direction: body.direction as CardinalDirection,
      sourceType: body.sourceType as 'simulated_test' | 'rtsp_unconfigured' | 'local_video_upload',
      streamUrlPlaceholder,
    },
  };
}

const ALLOWED_CONGESTION_LEVELS = ['free', 'moderate', 'heavy', 'gridlock'] as const;

function parseNonNegativeCounts(
  raw: unknown,
  keys: readonly string[],
): Record<string, number> | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const out: Record<string, number> = {};
  for (const k of keys) {
    const n = Number(rec[k] ?? 0);
    if (!Number.isInteger(n) || n < 0 || n > 1_000_000) return null;
    out[k] = n;
  }
  return out;
}

const ALLOWED_CAMERA_STATUSES = [
  'active',
  'degraded',
  'disconnected',
  'inference_error',
  'stale',
  'idle',
] as const;

/**
 * Validates lightweight real-CV telemetry pushed to an intersection's intelligence & predictive control state.
 * Rejects raw video frames/blobs and strips speed whenever calibrated === false.
 */
export function validateCvIntersectionTelemetryPayload(input: unknown): ValidationResult<{
  cameraId: string;
  intersectionId: string;
  approachDirection: CardinalDirection;
  sequenceNumber?: number;
  sourceModel: string;
  videoFileName: string;
  processingStatus: 'active' | 'degraded' | 'disconnected' | 'inference_error' | 'stale' | 'idle';
  directionCounts: Record<CardinalDirection, number>;
  flowVehPerHr: number;
  totalCrossings: number;
  estimatedQueueCount: number;
  activeVehicleCount: number;
  congestionLevel: 'free' | 'moderate' | 'heavy' | 'gridlock';
  meanConfidence: number;
  calibrated: boolean;
  calibratedAvgSpeedKmh: number | null;
  measuredAtIso: string;
  dataSource: 'REAL_CV_INFERENCE';
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if ('frames' in body || 'imageData' in body || 'videoBytes' in body) {
    return { ok: false, error: 'Raw video frames or binary blobs are not accepted by telemetry APIs.' };
  }

  if (typeof body.intersectionId !== 'string' || !INTERSECTION_BY_ID.has(body.intersectionId)) {
    return { ok: false, error: 'Unknown or invalid Bhopal intersectionId.' };
  }

  const cameraId =
    body.cameraId === undefined
      ? `CAM-${body.intersectionId.toUpperCase()}`
      : cleanString(body.cameraId, 2, 48);
  if (!cameraId || !CALLSIGN_PATTERN.test(cameraId)) {
    return { ok: false, error: 'cameraId must be 2-40 alphanumeric, space, underscore, or hyphen characters.' };
  }

  const sourceModel = cleanString(body.sourceModel, 2, 120);
  if (!sourceModel) return { ok: false, error: 'sourceModel must be 2-120 characters.' };

  const videoFileName = cleanString(body.videoFileName, 1, 180);
  if (!videoFileName) return { ok: false, error: 'videoFileName must be 1-180 characters.' };

  const dirCounts = parseNonNegativeCounts(body.directionCounts, ALLOWED_DIRECTIONS);
  if (!dirCounts) return { ok: false, error: 'Invalid directionCounts object.' };

  let approachDirection: CardinalDirection;
  if (body.approachDirection === undefined) {
    approachDirection = ALLOWED_DIRECTIONS.reduce((best, d) =>
      dirCounts[d] > dirCounts[best] ? d : best,
    'N' as CardinalDirection);
  } else if (
    typeof body.approachDirection === 'string' &&
    ALLOWED_DIRECTIONS.includes(body.approachDirection as CardinalDirection)
  ) {
    approachDirection = body.approachDirection as CardinalDirection;
  } else {
    return { ok: false, error: 'approachDirection must be N, S, E, or W.' };
  }

  let sequenceNumber: number | undefined;
  if (body.sequenceNumber !== undefined) {
    const seq = Number(body.sequenceNumber);
    if (!Number.isInteger(seq) || seq < 0 || seq > 10_000_000) {
      return { ok: false, error: 'sequenceNumber must be a non-negative integer.' };
    }
    sequenceNumber = seq;
  }

  const processingStatus = body.processingStatus === undefined ? 'active' : body.processingStatus;
  if (
    typeof processingStatus !== 'string' ||
    !(ALLOWED_CAMERA_STATUSES as readonly string[]).includes(processingStatus)
  ) {
    return { ok: false, error: 'Invalid camera processingStatus.' };
  }

  const totalCrossings = Number(body.totalCrossings);
  const estimatedQueueCount = Number(body.estimatedQueueCount);
  const meanConfidence = Number(body.meanConfidence);
  const flowVehPerHr =
    body.flowVehPerHr === undefined ? totalCrossings * 12 : Number(body.flowVehPerHr);
  const activeVehicleCount =
    body.activeVehicleCount === undefined ? estimatedQueueCount : Number(body.activeVehicleCount);

  if (!Number.isInteger(totalCrossings) || totalCrossings < 0 || totalCrossings > 1_000_000) {
    return { ok: false, error: 'Invalid totalCrossings.' };
  }
  if (!Number.isInteger(estimatedQueueCount) || estimatedQueueCount < 0 || estimatedQueueCount > 500) {
    return { ok: false, error: 'Invalid estimatedQueueCount.' };
  }
  if (!Number.isFinite(flowVehPerHr) || flowVehPerHr < 0 || flowVehPerHr > 50_000) {
    return { ok: false, error: 'Invalid flowVehPerHr.' };
  }
  if (!Number.isInteger(activeVehicleCount) || activeVehicleCount < 0 || activeVehicleCount > 500) {
    return { ok: false, error: 'Invalid activeVehicleCount.' };
  }
  if (!Number.isFinite(meanConfidence) || meanConfidence < 0 || meanConfidence > 1) {
    return { ok: false, error: 'meanConfidence must be between 0 and 1.' };
  }

  if (
    typeof body.congestionLevel !== 'string' ||
    !(ALLOWED_CONGESTION_LEVELS as readonly string[]).includes(body.congestionLevel)
  ) {
    return { ok: false, error: 'Invalid congestionLevel.' };
  }

  const calibrated = Boolean(body.calibrated);
  let calibratedAvgSpeedKmh: number | null = null;
  if (calibrated && body.calibratedAvgSpeedKmh !== null && body.calibratedAvgSpeedKmh !== undefined) {
    const spd = Number(body.calibratedAvgSpeedKmh);
    if (!Number.isFinite(spd) || spd < 0 || spd > 220) {
      return { ok: false, error: 'calibratedAvgSpeedKmh must be between 0 and 220 km/h.' };
    }
    calibratedAvgSpeedKmh = Number(spd.toFixed(1));
  }

  const measuredAtIso = cleanString(body.measuredAtIso, 10, 40) ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(measuredAtIso))) {
    return { ok: false, error: 'measuredAtIso must be a valid ISO-8601 timestamp.' };
  }

  return {
    ok: true,
    value: {
      cameraId,
      intersectionId: body.intersectionId,
      approachDirection,
      sequenceNumber,
      sourceModel,
      videoFileName,
      processingStatus: processingStatus as
        | 'active'
        | 'degraded'
        | 'disconnected'
        | 'inference_error'
        | 'stale'
        | 'idle',
      directionCounts: dirCounts as Record<CardinalDirection, number>,
      flowVehPerHr: Math.round(flowVehPerHr),
      totalCrossings,
      estimatedQueueCount,
      activeVehicleCount,
      congestionLevel: body.congestionLevel as 'free' | 'moderate' | 'heavy' | 'gridlock',
      meanConfidence: Number(meanConfidence.toFixed(3)),
      calibrated,
      calibratedAvgSpeedKmh,
      measuredAtIso,
      dataSource: 'REAL_CV_INFERENCE',
    },
  };
}

export function validateCameraFailurePayload(input: unknown): ValidationResult<{
  intersectionId: string;
  cameraId: string;
  status: 'disconnected' | 'inference_error' | 'stale' | 'idle';
  reason?: string;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (typeof body.intersectionId !== 'string' || !INTERSECTION_BY_ID.has(body.intersectionId)) {
    return { ok: false, error: 'Unknown or invalid Bhopal intersectionId.' };
  }
  const cameraId =
    body.cameraId === undefined
      ? `CAM-${body.intersectionId.toUpperCase()}`
      : cleanString(body.cameraId, 2, 40);
  if (!cameraId || !CALLSIGN_PATTERN.test(cameraId)) {
    return { ok: false, error: 'Invalid cameraId.' };
  }
  const status = body.status;
  if (
    status !== 'disconnected' &&
    status !== 'inference_error' &&
    status !== 'stale' &&
    status !== 'idle'
  ) {
    return { ok: false, error: 'status must be disconnected, inference_error, stale, or idle.' };
  }
  let reason: string | undefined;
  if (body.reason !== undefined) {
    const cleaned = cleanString(body.reason, 2, 220);
    if (!cleaned) return { ok: false, error: 'reason must be 2-220 characters.' };
    reason = cleaned;
  }
  return {
    ok: true,
    value: {
      intersectionId: body.intersectionId,
      cameraId,
      status,
      reason,
    },
  };
}

export function validateCameraBenchmarkRequest(input: unknown): ValidationResult<{
  name: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  adaptiveMode: 'adaptive' | 'coordinated';
  recordedTelemetry: Array<{
    step: number;
    packet: ReturnType<typeof validateCvIntersectionTelemetryPayload> extends ValidationResult<infer U> ? U : never;
  }>;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };

  const seed = body.seed === undefined ? 202604 : Number(body.seed);
  if (!Number.isInteger(seed) || seed < 1 || seed > 2_147_483_647) {
    return { ok: false, error: 'seed must be a positive 32-bit integer.' };
  }

  const demandMultiplier =
    body.demandMultiplier === undefined ? 1.45 : Number(body.demandMultiplier);
  if (!Number.isFinite(demandMultiplier) || demandMultiplier < 0.5 || demandMultiplier > 2.5) {
    return { ok: false, error: 'demandMultiplier must be between 0.5 and 2.5.' };
  }

  const steps = body.steps === undefined ? 120 : Number(body.steps);
  if (!Number.isInteger(steps) || steps < 30 || steps > 240) {
    return { ok: false, error: 'steps must be an integer between 30 and 240.' };
  }

  const mode = body.adaptiveMode ?? 'coordinated';
  if (mode !== 'adaptive' && mode !== 'coordinated') {
    return { ok: false, error: 'adaptiveMode must be "adaptive" or "coordinated".' };
  }

  const name =
    body.name === undefined
      ? `Camera-Informed vs Simulation-Only (${mode}, Seed ${seed})`
      : cleanString(body.name, 2, 120);
  if (!name) return { ok: false, error: 'name must be 2-120 characters.' };

  const recordedTelemetry: Array<{
    step: number;
    packet: ReturnType<typeof validateCvIntersectionTelemetryPayload> extends ValidationResult<infer U> ? U : never;
  }> = [];

  if (body.recordedTelemetry !== undefined) {
    if (!Array.isArray(body.recordedTelemetry) || body.recordedTelemetry.length > 500) {
      return { ok: false, error: 'recordedTelemetry must be an array of at most 500 events.' };
    }
    for (const rawEv of body.recordedTelemetry) {
      const evRec = asRecord(rawEv);
      if (!evRec) return { ok: false, error: 'Each recordedTelemetry entry must be an object.' };
      const stepNum = Number(evRec.step);
      if (!Number.isInteger(stepNum) || stepNum < 1 || stepNum > steps) {
        return { ok: false, error: `recordedTelemetry step must be an integer between 1 and ${steps}.` };
      }
      const pktCheck = validateCvIntersectionTelemetryPayload(evRec.packet);
      if (!pktCheck.ok) {
        return { ok: false, error: `Invalid recordedTelemetry packet: ${pktCheck.error}` };
      }
      recordedTelemetry.push({ step: stepNum, packet: pktCheck.value });
    }
  }

  return {
    ok: true,
    value: {
      name,
      seed,
      demandMultiplier,
      steps,
      adaptiveMode: mode,
      recordedTelemetry,
    },
  };
}

/**
 * Validates CV video metadata + aggregated summary before persisting to Cloud SQL PostgreSQL.
 * Strictly forbids storing video frames or binary media in PostgreSQL.
 */
export function validateCvSessionSummaryPayload(input: unknown): ValidationResult<{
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
  classCounts: Record<'car' | 'motorcycle' | 'bus' | 'truck' | 'bicycle', number>;
  calibrated: boolean;
  calibratedAvgSpeedKmh: number | null;
  maxQueueCount: number;
  congestionLevel: 'free' | 'moderate' | 'heavy' | 'gridlock';
  measuredAtIso: string;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if ('frames' in body || 'imageData' in body || 'videoBytes' in body) {
    return { ok: false, error: 'Video frames must never be stored in PostgreSQL.' };
  }

  if (typeof body.intersectionId !== 'string' || !INTERSECTION_BY_ID.has(body.intersectionId)) {
    return { ok: false, error: 'Unknown or invalid Bhopal intersectionId.' };
  }

  const videoFileName = cleanString(body.videoFileName, 1, 180);
  const videoMimeType = cleanString(body.videoMimeType, 3, 80);
  const modelName = cleanString(body.modelName, 2, 120);
  const executionProvider = cleanString(body.executionProvider, 2, 32);
  if (!videoFileName || !videoMimeType || !modelName || !executionProvider) {
    return { ok: false, error: 'Missing required video or model metadata strings.' };
  }

  const videoFileSizeBytes = Number(body.videoFileSizeBytes);
  const videoDurationSec = Number(body.videoDurationSec);
  const videoWidth = Number(body.videoWidth);
  const videoHeight = Number(body.videoHeight);
  const processedFrames = Number(body.processedFrames);
  const avgProcessingFps = Number(body.avgProcessingFps);
  const meanConfidence = Number(body.meanConfidence);
  const totalCrossings = Number(body.totalCrossings);
  const maxQueueCount = Number(body.maxQueueCount);

  if (!Number.isInteger(videoFileSizeBytes) || videoFileSizeBytes <= 0 || videoFileSizeBytes > 250 * 1024 * 1024) {
    return { ok: false, error: 'Invalid videoFileSizeBytes.' };
  }
  if (!Number.isFinite(videoDurationSec) || videoDurationSec < 0.5 || videoDurationSec > 1800) {
    return { ok: false, error: 'Invalid videoDurationSec.' };
  }
  if (!Number.isInteger(videoWidth) || videoWidth < 160 || videoWidth > 7680) {
    return { ok: false, error: 'Invalid videoWidth.' };
  }
  if (!Number.isInteger(videoHeight) || videoHeight < 120 || videoHeight > 4320) {
    return { ok: false, error: 'Invalid videoHeight.' };
  }
  if (!Number.isInteger(processedFrames) || processedFrames < 1 || processedFrames > 500_000) {
    return { ok: false, error: 'processedFrames must be >= 1.' };
  }
  if (!Number.isFinite(avgProcessingFps) || avgProcessingFps < 0 || avgProcessingFps > 240) {
    return { ok: false, error: 'Invalid avgProcessingFps.' };
  }
  if (!Number.isFinite(meanConfidence) || meanConfidence < 0 || meanConfidence > 1) {
    return { ok: false, error: 'meanConfidence must be between 0 and 1.' };
  }
  if (!Number.isInteger(totalCrossings) || totalCrossings < 0 || totalCrossings > 1_000_000) {
    return { ok: false, error: 'Invalid totalCrossings.' };
  }
  if (!Number.isInteger(maxQueueCount) || maxQueueCount < 0 || maxQueueCount > 500) {
    return { ok: false, error: 'Invalid maxQueueCount.' };
  }

  const directionCounts = parseNonNegativeCounts(body.directionCounts, ALLOWED_DIRECTIONS);
  const classCounts = parseNonNegativeCounts(body.classCounts, [
    'car',
    'motorcycle',
    'bus',
    'truck',
    'bicycle',
  ]);
  if (!directionCounts || !classCounts) {
    return { ok: false, error: 'Invalid directionCounts or classCounts.' };
  }

  if (
    typeof body.congestionLevel !== 'string' ||
    !(ALLOWED_CONGESTION_LEVELS as readonly string[]).includes(body.congestionLevel)
  ) {
    return { ok: false, error: 'Invalid congestionLevel.' };
  }

  const calibrated = Boolean(body.calibrated);
  let calibratedAvgSpeedKmh: number | null = null;
  if (calibrated && body.calibratedAvgSpeedKmh !== null && body.calibratedAvgSpeedKmh !== undefined) {
    const spd = Number(body.calibratedAvgSpeedKmh);
    if (!Number.isFinite(spd) || spd < 0 || spd > 220) {
      return { ok: false, error: 'calibratedAvgSpeedKmh must be between 0 and 220 km/h.' };
    }
    calibratedAvgSpeedKmh = Number(spd.toFixed(1));
  }

  const measuredAtIso = cleanString(body.measuredAtIso, 10, 40) ?? new Date().toISOString();

  return {
    ok: true,
    value: {
      intersectionId: body.intersectionId,
      videoFileName,
      videoMimeType,
      videoFileSizeBytes,
      videoDurationSec: Number(videoDurationSec.toFixed(2)),
      videoWidth,
      videoHeight,
      modelName,
      executionProvider,
      processedFrames,
      avgProcessingFps: Number(avgProcessingFps.toFixed(1)),
      meanConfidence: Number(meanConfidence.toFixed(3)),
      totalCrossings,
      directionCounts: directionCounts as Record<CardinalDirection, number>,
      classCounts: classCounts as Record<'car' | 'motorcycle' | 'bus' | 'truck' | 'bicycle', number>,
      calibrated,
      calibratedAvgSpeedKmh,
      maxQueueCount,
      congestionLevel: body.congestionLevel as 'free' | 'moderate' | 'heavy' | 'gridlock',
      measuredAtIso,
    },
  };
}

// ── Module 6: Explainable AI, Parameter Optimization & 4-Way Benchmarking Validators ──

function containsForbiddenMediaFields(body: Record<string, unknown>): boolean {
  return (
    'frames' in body ||
    'imageData' in body ||
    'videoBytes' in body ||
    'rawVideo' in body ||
    'frameBase64' in body
  );
}

export function validateControllerParametersPayload(input: unknown): ValidationResult<{
  parameters: ControllerParameters;
  versionLabel: string;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (containsForbiddenMediaFields(body)) {
    return { ok: false, error: 'Raw video frames or binary blobs are not permitted.' };
  }

  const rawParams = asRecord(body.parameters ?? body);
  if (!rawParams) {
    return { ok: false, error: 'parameters object is required.' };
  }
  const checked = validateControllerParameters(rawParams, { strict: true });
  if (!checked.valid) {
    return { ok: false, error: checked.errors.join(' ') };
  }

  const versionLabel =
    body.versionLabel === undefined
      ? 'custom-active'
      : cleanString(body.versionLabel, 1, 48);
  if (!versionLabel) {
    return { ok: false, error: 'versionLabel must be 1-48 characters.' };
  }

  return {
    ok: true,
    value: {
      parameters: checked.parameters,
      versionLabel,
    },
  };
}

export function validateOptimizationRunRequest(input: unknown): ValidationResult<{
  name?: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  targetIntersectionId: string;
  recordedTelemetry?: RecordedTelemetryEvent[];
  baselineParameters?: Partial<ControllerParameters>;
  baselineVersion?: string;
  customCandidates?: Array<{ label?: string; parameters: Partial<ControllerParameters> }>;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (containsForbiddenMediaFields(body)) {
    return { ok: false, error: 'Raw video frames or binary blobs are not permitted.' };
  }

  const seed = Number(body.seed ?? 202604);
  const demandMultiplier = Number(body.demandMultiplier ?? 1.25);
  const steps = Number(body.steps ?? 90);
  if (!Number.isInteger(seed) || seed < 1 || seed > 99_999_999) {
    return { ok: false, error: 'seed must be an integer between 1 and 99,999,999.' };
  }
  if (!Number.isFinite(demandMultiplier) || demandMultiplier < 0.5 || demandMultiplier > 2.2) {
    return { ok: false, error: 'demandMultiplier must be between 0.5 and 2.2.' };
  }
  if (!Number.isInteger(steps) || steps < 30 || steps > 180) {
    return { ok: false, error: 'steps must be an integer between 30 and 180.' };
  }

  const targetIntersectionId =
    body.targetIntersectionId === undefined ? 'board-office' : body.targetIntersectionId;
  if (typeof targetIntersectionId !== 'string' || !INTERSECTION_BY_ID.has(targetIntersectionId)) {
    return { ok: false, error: 'Unknown or invalid Bhopal targetIntersectionId.' };
  }

  let name: string | undefined;
  if (body.name !== undefined) {
    const cleaned = cleanString(body.name, 2, 90);
    if (!cleaned) return { ok: false, error: 'name must be 2-90 characters.' };
    name = cleaned;
  }

  let baselineVersion: string | undefined;
  if (body.baselineVersion !== undefined) {
    const cleaned = cleanString(body.baselineVersion, 1, 48);
    if (!cleaned) return { ok: false, error: 'baselineVersion must be 1-48 characters.' };
    baselineVersion = cleaned;
  }

  let baselineParameters: Partial<ControllerParameters> | undefined;
  if (body.baselineParameters !== undefined) {
    const checked = validateControllerParameters(
      asRecord(body.baselineParameters) ?? undefined,
      { strict: true },
    );
    if (!checked.valid) {
      return { ok: false, error: `Invalid baselineParameters: ${checked.errors.join(' ')}` };
    }
    baselineParameters = checked.parameters;
  }

  let customCandidates: Array<{ label?: string; parameters: Partial<ControllerParameters> }> | undefined;
  if (body.customCandidates !== undefined) {
    if (!Array.isArray(body.customCandidates) || body.customCandidates.length > 4) {
      return { ok: false, error: 'customCandidates must be an array of at most 4 items.' };
    }
    customCandidates = [];
    for (let i = 0; i < body.customCandidates.length; i++) {
      const item = asRecord(body.customCandidates[i]);
      if (!item || !asRecord(item.parameters)) {
        return { ok: false, error: `customCandidates[${i}] must include a parameters object.` };
      }
      const checked = validateControllerParameters(asRecord(item.parameters)!, { strict: true });
      if (!checked.valid) {
        return {
          ok: false,
          error: `customCandidates[${i}] invalid: ${checked.errors.join(' ')}`,
        };
      }
      const label = item.label === undefined ? undefined : cleanString(item.label, 2, 60) ?? undefined;
      customCandidates.push({ label, parameters: checked.parameters });
    }
  }

  let recordedTelemetry: RecordedTelemetryEvent[] | undefined;
  if (body.recordedTelemetry !== undefined) {
    if (!Array.isArray(body.recordedTelemetry) || body.recordedTelemetry.length > 120) {
      return { ok: false, error: 'recordedTelemetry must be an array of at most 120 events.' };
    }
    recordedTelemetry = [];
    for (let i = 0; i < body.recordedTelemetry.length; i++) {
      const ev = asRecord(body.recordedTelemetry[i]);
      if (!ev) return { ok: false, error: `recordedTelemetry[${i}] must be an object.` };
      const step = Number(ev.step);
      if (!Number.isInteger(step) || step < 1 || step > steps) {
        return { ok: false, error: `recordedTelemetry[${i}].step must be between 1 and ${steps}.` };
      }
      const pktCheck = validateCvIntersectionTelemetryPayload(ev.packet);
      if (!pktCheck.ok) {
        return { ok: false, error: `recordedTelemetry[${i}].packet: ${pktCheck.error}` };
      }
      recordedTelemetry.push({ step, packet: pktCheck.value });
    }
  }

  return {
    ok: true,
    value: {
      name,
      seed,
      demandMultiplier,
      steps,
      targetIntersectionId,
      recordedTelemetry,
      baselineParameters,
      baselineVersion,
      customCandidates,
    },
  };
}

export function validateFourWayBenchmarkRequest(input: unknown): ValidationResult<{
  name?: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  targetIntersectionId: string;
  recordedTelemetry?: RecordedTelemetryEvent[];
  optimizedParameters?: ControllerParameters;
  optimizedConfigVersion?: string;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (containsForbiddenMediaFields(body)) {
    return { ok: false, error: 'Raw video frames or binary blobs are not permitted.' };
  }

  const base = validateOptimizationRunRequest(body);
  if (!base.ok) return base;

  let optimizedParameters: ControllerParameters | undefined;
  if (body.optimizedParameters !== undefined) {
    const checked = validateControllerParameters(
      asRecord(body.optimizedParameters) ?? undefined,
      { strict: true },
    );
    if (!checked.valid) {
      return { ok: false, error: `Invalid optimizedParameters: ${checked.errors.join(' ')}` };
    }
    optimizedParameters = checked.parameters;
  }

  let optimizedConfigVersion: string | undefined;
  if (body.optimizedConfigVersion !== undefined) {
    const cleaned = cleanString(body.optimizedConfigVersion, 1, 48);
    if (!cleaned) return { ok: false, error: 'optimizedConfigVersion must be 1-48 characters.' };
    optimizedConfigVersion = cleaned;
  }

  return {
    ok: true,
    value: {
      name: base.value.name,
      seed: base.value.seed,
      demandMultiplier: base.value.demandMultiplier,
      steps: base.value.steps,
      targetIntersectionId: base.value.targetIntersectionId,
      recordedTelemetry: base.value.recordedTelemetry,
      optimizedParameters,
      optimizedConfigVersion,
    },
  };
}

export function validatePersistParameterConfigPayload(input: unknown): ValidationResult<{
  versionLabel: string;
  name: string;
  parameters: ControllerParameters;
  activate: boolean;
  notes: string | null;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (containsForbiddenMediaFields(body)) {
    return { ok: false, error: 'Raw video frames or binary blobs are not permitted.' };
  }

  const versionLabel = cleanString(body.versionLabel, 1, 48);
  const name = cleanString(body.name, 2, 90);
  if (!versionLabel) return { ok: false, error: 'versionLabel must be 1-48 characters.' };
  if (!name) return { ok: false, error: 'name must be 2-90 characters.' };

  const checked = validateControllerParameters(asRecord(body.parameters) ?? undefined, {
    strict: true,
  });
  if (!checked.valid) {
    return { ok: false, error: checked.errors.join(' ') };
  }

  const notes = body.notes === undefined || body.notes === null ? null : cleanString(body.notes, 0, 300);
  return {
    ok: true,
    value: {
      versionLabel,
      name,
      parameters: checked.parameters,
      activate: Boolean(body.activate),
      notes,
    },
  };
}

export function validatePersistOptimizationExperimentPayload(input: unknown): ValidationResult<{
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
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (containsForbiddenMediaFields(body)) {
    return { ok: false, error: 'Raw video frames or binary blobs are not permitted.' };
  }

  const name = cleanString(body.name, 2, 120);
  const telemetrySource = cleanString(body.telemetrySource, 2, 48);
  const configVersion = cleanString(body.configVersion, 1, 48);
  const baselineConfigVersion = cleanString(body.baselineConfigVersion, 1, 48);
  const assessment = cleanString(body.assessment, 4, 1200);
  if (!name || !telemetrySource || !configVersion || !baselineConfigVersion || !assessment) {
    return { ok: false, error: 'Required experiment metadata fields are missing or invalid.' };
  }

  const seed = Number(body.seed);
  const demandMultiplier = Number(body.demandMultiplier);
  const steps = Number(body.steps);
  const safetyViolations = Number(body.safetyViolations ?? 0);
  if (!Number.isInteger(seed) || seed < 1 || seed > 99_999_999) {
    return { ok: false, error: 'Invalid seed.' };
  }
  if (!Number.isFinite(demandMultiplier) || demandMultiplier < 0.5 || demandMultiplier > 2.2) {
    return { ok: false, error: 'Invalid demandMultiplier.' };
  }
  if (!Number.isInteger(steps) || steps < 10 || steps > 600) {
    return { ok: false, error: 'Invalid steps.' };
  }
  if (!Number.isInteger(safetyViolations) || safetyViolations < 0 || safetyViolations > 10_000) {
    return { ok: false, error: 'Invalid safetyViolations.' };
  }

  const checkedParams = validateControllerParameters(
    asRecord(body.bestParameters) ?? undefined,
    { strict: true },
  );
  if (!checkedParams.valid) {
    return { ok: false, error: `Invalid bestParameters: ${checkedParams.errors.join(' ')}` };
  }

  if (!Array.isArray(body.candidateSummaries) || body.candidateSummaries.length > 20) {
    return { ok: false, error: 'candidateSummaries must be an array (max 20).' };
  }

  return {
    ok: true,
    value: {
      name,
      seed,
      demandMultiplier,
      steps,
      telemetrySource,
      configVersion,
      baselineConfigVersion,
      bestParameters: checkedParams.parameters,
      fourWayResults: (asRecord(body.fourWayResults) as FourWayBenchmarkResult | null) ?? null,
      candidateSummaries: body.candidateSummaries as OptimizationCandidateResult[],
      safetyViolations,
      assessment,
    },
  };
}

export function validatePersistPredictionEvaluationPayload(input: unknown): ValidationResult<{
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
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (containsForbiddenMediaFields(body)) {
    return { ok: false, error: 'Raw video frames or binary blobs are not permitted.' };
  }

  const intersectionId = cleanString(body.intersectionId, 2, 48);
  if (
    !intersectionId ||
    (intersectionId !== 'ALL' && !INTERSECTION_BY_ID.has(intersectionId))
  ) {
    return { ok: false, error: 'intersectionId must be a valid Bhopal intersection or ALL.' };
  }

  const approach = cleanString(body.approach, 1, 12);
  if (!approach || !['NS', 'EW', 'ALL', 'N', 'S', 'E', 'W'].includes(approach)) {
    return { ok: false, error: 'approach must be NS, EW, ALL, N, S, E, or W.' };
  }

  const horizonSec = Number(body.horizonSec);
  if (!Number.isInteger(horizonSec) || horizonSec < 0 || horizonSec > 600) {
    return { ok: false, error: 'horizonSec must be an integer between 0 and 600.' };
  }

  const dataSource = cleanString(body.dataSource, 2, 48);
  if (!dataSource) return { ok: false, error: 'dataSource is required.' };

  const matchedSamples = Number(body.matchedSamples);
  const excludedZeroActuals = Number(body.excludedZeroActuals ?? 0);
  if (!Number.isInteger(matchedSamples) || matchedSamples < 0 || matchedSamples > 1_000_000) {
    return { ok: false, error: 'matchedSamples must be a non-negative integer.' };
  }
  if (!Number.isInteger(excludedZeroActuals) || excludedZeroActuals < 0 || excludedZeroActuals > 1_000_000) {
    return { ok: false, error: 'excludedZeroActuals must be a non-negative integer.' };
  }

  const parseNullableMetric = (val: unknown, label: string, min: number, max: number): number | null | 'INVALID' => {
    if (val === null || val === undefined) return null;
    const n = Number(val);
    if (!Number.isFinite(n) || n < min || n > max) return 'INVALID';
    return Math.round(n * 1000) / 1000;
  };

  const mae = parseNullableMetric(body.mae, 'mae', 0, 10_000);
  const rmse = parseNullableMetric(body.rmse, 'rmse', 0, 10_000);
  const mapePct = parseNullableMetric(body.mapePct, 'mapePct', 0, 100_000);
  const bias = parseNullableMetric(body.bias, 'bias', -10_000, 10_000);
  if (mae === 'INVALID' || rmse === 'INVALID' || mapePct === 'INVALID' || bias === 'INVALID') {
    return { ok: false, error: 'Numeric accuracy metrics (mae, rmse, mapePct, bias) out of range.' };
  }

  let experimentId: number | null = null;
  if (body.experimentId !== undefined && body.experimentId !== null) {
    const eid = Number(body.experimentId);
    if (!Number.isInteger(eid) || eid <= 0) {
      return { ok: false, error: 'experimentId must be a positive integer or null.' };
    }
    experimentId = eid;
  }

  const evaluatedAtIso = cleanString(body.evaluatedAtIso, 10, 40) ?? new Date().toISOString();

  return {
    ok: true,
    value: {
      experimentId,
      intersectionId,
      approach,
      horizonSec,
      dataSource,
      matchedSamples,
      mae,
      rmse,
      mapePct,
      bias,
      excludedZeroActuals,
      evaluatedAtIso,
    },
  };
}

export function validatePersistSignalDecisionExplanationPayload(
  input: unknown,
): ValidationResult<SignalDecisionExplanation> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (containsForbiddenMediaFields(body)) {
    return { ok: false, error: 'Raw video frames or binary blobs are not permitted.' };
  }

  const intersectionId = cleanString(body.intersectionId, 2, 48);
  if (!intersectionId || !INTERSECTION_BY_ID.has(intersectionId)) {
    return { ok: false, error: 'Unknown or invalid Bhopal intersectionId.' };
  }
  if (body.approachAxis !== 'NS' && body.approachAxis !== 'EW') {
    return { ok: false, error: 'approachAxis must be NS or EW.' };
  }
  if (body.signalPhase !== 'GREEN' && body.signalPhase !== 'YELLOW' && body.signalPhase !== 'ALL_RED') {
    return { ok: false, error: 'Invalid signalPhase.' };
  }

  const calc = asRecord(body.calculation);
  const inputsRec = asRecord(body.inputs);
  const summary = cleanString(body.summary, 4, 1000);
  if (!calc || !inputsRec || !summary) {
    return { ok: false, error: 'decision explanation must contain inputs, calculation, and summary.' };
  }

  const selectedGreenSec = Number(calc.selectedGreenSec);
  if (!Number.isInteger(selectedGreenSec) || selectedGreenSec < 15 || selectedGreenSec > 55) {
    return { ok: false, error: 'selectedGreenSec must be an integer between 15 and 55.' };
  }

  if (!Array.isArray(body.constraintsApplied) || body.constraintsApplied.length > 20) {
    return { ok: false, error: 'constraintsApplied must be an array of up to 20 strings.' };
  }

  return {
    ok: true,
    value: body as unknown as SignalDecisionExplanation,
  };
}

// ── Module 7: Multi-Intersection Cooperative Intelligence & Network Optimization Validators ──

export function validateCoordinationModePayload(input: unknown): ValidationResult<{
  cooperativeModeEnabled: boolean;
}> {
  const body = asRecord(input);
  if (!body || typeof body.cooperativeModeEnabled !== 'boolean') {
    return { ok: false, error: 'cooperativeModeEnabled must be a boolean.' };
  }
  return { ok: true, value: { cooperativeModeEnabled: body.cooperativeModeEnabled } };
}

export function validateNeighborFaultPayload(input: unknown): ValidationResult<{
  action: 'inject' | 'clear';
  intersectionId?: string;
  status?: 'stale' | 'disconnected';
  ageSec?: number;
  reason?: string;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (containsForbiddenMediaFields(body)) {
    return { ok: false, error: 'Raw video frames or binary blobs are not permitted.' };
  }

  const action = body.action === 'clear' ? 'clear' : body.action === 'inject' ? 'inject' : null;
  if (!action) return { ok: false, error: 'action must be "inject" or "clear".' };

  if (action === 'clear') {
    if (body.intersectionId !== undefined) {
      if (typeof body.intersectionId !== 'string' || !INTERSECTION_BY_ID.has(body.intersectionId)) {
        return { ok: false, error: 'Invalid Bhopal intersectionId.' };
      }
      return { ok: true, value: { action: 'clear', intersectionId: body.intersectionId } };
    }
    return { ok: true, value: { action: 'clear' } };
  }

  if (typeof body.intersectionId !== 'string' || !INTERSECTION_BY_ID.has(body.intersectionId)) {
    return { ok: false, error: 'Valid Bhopal intersectionId is required.' };
  }
  const status = body.status === 'disconnected' ? 'disconnected' : body.status === 'stale' ? 'stale' : null;
  if (!status) return { ok: false, error: 'status must be "stale" or "disconnected".' };

  const ageSec = body.ageSec === undefined ? 30 : Number(body.ageSec);
  if (!Number.isFinite(ageSec) || ageSec < 1 || ageSec > 3600) {
    return { ok: false, error: 'ageSec must be between 1 and 3600.' };
  }
  const reason =
    cleanString(body.reason, 2, 180) ??
    `Injected ${status} neighbor telemetry fault (${ageSec}s age)`;

  return {
    ok: true,
    value: {
      action: 'inject',
      intersectionId: body.intersectionId,
      status,
      ageSec: Math.round(ageSec),
      reason,
    },
  };
}

/**
 * Strictly bounds multi-seed, multi-demand network benchmarks to prevent unbounded compute DoS.
 */
export function validateNetworkBenchmarkRequest(input: unknown): ValidationResult<{
  name?: string;
  seeds: number[];
  demandLevels: number[];
  steps: number;
  closures: Array<{ segmentId: string; reason: string; severity: 'full' | 'partial' }>;
  emergencyOriginId: string;
  emergencyDestinationId: string;
  includeOptimizedCamera: boolean;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (containsForbiddenMediaFields(body)) {
    return { ok: false, error: 'Raw video frames or binary blobs are not permitted.' };
  }

  const rawSeeds = Array.isArray(body.seeds) ? body.seeds : [202604, 202605, 202606];
  if (rawSeeds.length < 1 || rawSeeds.length > 5) {
    return { ok: false, error: 'seeds must contain between 1 and 5 positive integers.' };
  }
  const seeds: number[] = [];
  for (const s of rawSeeds) {
    const n = Number(s);
    if (!Number.isInteger(n) || n < 1 || n > 99_999_999) {
      return { ok: false, error: 'Each seed must be an integer between 1 and 99,999,999.' };
    }
    if (!seeds.includes(n)) seeds.push(n);
  }

  const rawDemands = Array.isArray(body.demandLevels) ? body.demandLevels : [1.0, 1.4];
  if (rawDemands.length < 1 || rawDemands.length > 3) {
    return { ok: false, error: 'demandLevels must contain between 1 and 3 values.' };
  }
  const demandLevels: number[] = [];
  for (const d of rawDemands) {
    const n = Number(d);
    if (!Number.isFinite(n) || n < 0.6 || n > 2.2) {
      return { ok: false, error: 'Each demandLevel must be between 0.6 and 2.2.' };
    }
    const rounded = Math.round(n * 100) / 100;
    if (!demandLevels.includes(rounded)) demandLevels.push(rounded);
  }

  if (seeds.length * demandLevels.length > 10) {
    return {
      ok: false,
      error: 'Bounded experiment limit exceeded: seeds × demandLevels must be at most 10 scenarios.',
    };
  }

  const steps = Number(body.steps ?? 75);
  if (!Number.isInteger(steps) || steps < 30 || steps > 180) {
    return { ok: false, error: 'steps must be an integer between 30 and 180.' };
  }

  const includeOptimizedCamera =
    body.includeOptimizedCamera === undefined ? false : Boolean(body.includeOptimizedCamera);

  let name: string | undefined;
  if (body.name !== undefined) {
    const cleaned = cleanString(body.name, 2, 120);
    if (!cleaned) return { ok: false, error: 'name must be 2-120 characters.' };
    name = cleaned;
  }

  const closures: Array<{ segmentId: string; reason: string; severity: 'full' | 'partial' }> = [];
  if (body.closures !== undefined) {
    if (!Array.isArray(body.closures) || body.closures.length > 4) {
      return { ok: false, error: 'closures must be an array of at most 4 items.' };
    }
    for (const rawC of body.closures) {
      const c = asRecord(rawC);
      if (!c || typeof c.segmentId !== 'string' || !SEGMENT_BY_ID.has(c.segmentId)) {
        return { ok: false, error: 'Each closure must specify a valid Bhopal segmentId.' };
      }
      const severity = c.severity === 'partial' ? 'partial' : 'full';
      const reason = cleanString(c.reason, 2, 120) ?? 'Benchmark scenario disruption';
      closures.push({ segmentId: c.segmentId, reason, severity });
    }
  }

  const emergencyOriginId =
    body.emergencyOriginId === undefined ? 'aiims-bhopal' : body.emergencyOriginId;
  const emergencyDestinationId =
    body.emergencyDestinationId === undefined ? 'board-office' : body.emergencyDestinationId;
  if (
    typeof emergencyOriginId !== 'string' ||
    !INTERSECTION_BY_ID.has(emergencyOriginId) ||
    typeof emergencyDestinationId !== 'string' ||
    !INTERSECTION_BY_ID.has(emergencyDestinationId) ||
    emergencyOriginId === emergencyDestinationId
  ) {
    return {
      ok: false,
      error: 'emergencyOriginId and emergencyDestinationId must be two distinct valid Bhopal intersections.',
    };
  }

  return {
    ok: true,
    value: {
      name,
      seeds,
      demandLevels,
      steps,
      closures,
      emergencyOriginId,
      emergencyDestinationId,
      includeOptimizedCamera,
    },
  };
}

export function validatePersistCoordinationPlanPayload(input: unknown): ValidationResult<{
  name: string;
  overallStatus: string;
  participatingIntersections: string[];
  corridorCount: number;
  confidence: number;
  uncertaintyPct: number;
  safetyConstraints: string[];
  planPayload: Record<string, unknown>;
  recordedAtIso: string;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (containsForbiddenMediaFields(body)) {
    return { ok: false, error: 'Raw video frames or binary blobs are not permitted.' };
  }

  const name = cleanString(body.name, 2, 120);
  const overallStatus = cleanString(body.overallStatus, 2, 40);
  if (!name || !overallStatus) {
    return { ok: false, error: 'name and overallStatus are required.' };
  }
  if (!Array.isArray(body.participatingIntersections) || body.participatingIntersections.length > 30) {
    return { ok: false, error: 'participatingIntersections must be an array (max 30).' };
  }
  const participatingIntersections = body.participatingIntersections.filter(
    (id): id is string => typeof id === 'string' && INTERSECTION_BY_ID.has(id),
  );
  const corridorCount = Number(body.corridorCount ?? 1);
  const confidence = Number(body.confidence ?? 0.7);
  const uncertaintyPct = Number(body.uncertaintyPct ?? 20);
  if (!Number.isInteger(corridorCount) || corridorCount < 0 || corridorCount > 20) {
    return { ok: false, error: 'Invalid corridorCount.' };
  }
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return { ok: false, error: 'confidence must be between 0 and 1.' };
  }
  if (!Number.isFinite(uncertaintyPct) || uncertaintyPct < 0 || uncertaintyPct > 100) {
    return { ok: false, error: 'uncertaintyPct must be between 0 and 100.' };
  }
  const safetyConstraints = Array.isArray(body.safetyConstraints)
    ? body.safetyConstraints
        .filter((s): s is string => typeof s === 'string')
        .map((s) => s.slice(0, 80))
        .slice(0, 20)
    : [];
  const planPayload = asRecord(body.planPayload) ?? {};
  const recordedAtIso = cleanString(body.recordedAtIso, 10, 40) ?? new Date().toISOString();

  return {
    ok: true,
    value: {
      name,
      overallStatus,
      participatingIntersections,
      corridorCount,
      confidence,
      uncertaintyPct,
      safetyConstraints,
      planPayload,
      recordedAtIso,
    },
  };
}

export function validatePersistCorridorOptimizationPayload(input: unknown): ValidationResult<{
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
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (containsForbiddenMediaFields(body)) {
    return { ok: false, error: 'Raw video frames or binary blobs are not permitted.' };
  }

  const corridorId = cleanString(body.corridorId, 2, 64);
  const corridorName = cleanString(body.corridorName, 2, 120);
  const dominantDirection = cleanString(body.dominantDirection, 2, 24);
  const status = cleanString(body.status, 2, 40);
  if (!corridorId || !corridorName || !dominantDirection || !status) {
    return { ok: false, error: 'Required corridor optimization metadata missing.' };
  }
  const sharedCycleSec = Number(body.sharedCycleSec);
  const progressionIndexPct = Number(body.progressionIndexPct);
  const corridorTravelSec = Number(body.corridorTravelSec);
  if (!Number.isInteger(sharedCycleSec) || sharedCycleSec < 40 || sharedCycleSec > 120) {
    return { ok: false, error: 'sharedCycleSec must be between 40 and 120.' };
  }
  if (!Number.isFinite(progressionIndexPct) || progressionIndexPct < 0 || progressionIndexPct > 100) {
    return { ok: false, error: 'progressionIndexPct must be between 0 and 100.' };
  }
  if (!Number.isFinite(corridorTravelSec) || corridorTravelSec < 0 || corridorTravelSec > 10000) {
    return { ok: false, error: 'corridorTravelSec out of range.' };
  }
  if (!Array.isArray(body.signalTimings) || body.signalTimings.length > 20) {
    return { ok: false, error: 'signalTimings must be an array (max 20).' };
  }
  const recordedAtIso = cleanString(body.recordedAtIso, 10, 40) ?? new Date().toISOString();

  return {
    ok: true,
    value: {
      corridorId,
      corridorName,
      dominantDirection,
      sharedCycleSec,
      status,
      progressionIndexPct,
      corridorTravelSec,
      fallbackToIndividual: Boolean(body.fallbackToIndividual),
      signalTimings: body.signalTimings as Array<Record<string, unknown>>,
      recordedAtIso,
    },
  };
}

export function validatePersistNetworkSnapshotPayload(input: unknown): ValidationResult<{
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
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (containsForbiddenMediaFields(body)) {
    return { ok: false, error: 'Raw video frames or binary blobs are not permitted.' };
  }

  const tick = Number(body.tick ?? 0);
  const overallStatus = cleanString(body.overallStatus, 2, 40);
  const networkRiskLevel = cleanString(body.networkRiskLevel, 2, 24);
  const networkRiskScore = Number(body.networkRiskScore ?? 0);
  const spatialImbalancePct = Number(body.spatialImbalancePct ?? 0);
  const propagatingEdgeCount = Number(body.propagatingEdgeCount ?? 0);
  const activeClosures = Number(body.activeClosures ?? 0);
  const activeEmergencies = Number(body.activeEmergencies ?? 0);

  if (!Number.isInteger(tick) || tick < 0 || tick > 10_000_000) {
    return { ok: false, error: 'Invalid tick.' };
  }
  if (!overallStatus || !networkRiskLevel) {
    return { ok: false, error: 'overallStatus and networkRiskLevel are required.' };
  }
  if (!Number.isFinite(networkRiskScore) || networkRiskScore < 0 || networkRiskScore > 100) {
    return { ok: false, error: 'networkRiskScore must be 0..100.' };
  }
  if (!Number.isFinite(spatialImbalancePct) || spatialImbalancePct < 0 || spatialImbalancePct > 200) {
    return { ok: false, error: 'spatialImbalancePct out of range.' };
  }
  if (!Number.isInteger(propagatingEdgeCount) || propagatingEdgeCount < 0 || propagatingEdgeCount > 200) {
    return { ok: false, error: 'Invalid propagatingEdgeCount.' };
  }
  if (!Number.isInteger(activeClosures) || activeClosures < 0 || activeClosures > 50) {
    return { ok: false, error: 'Invalid activeClosures.' };
  }
  if (!Number.isInteger(activeEmergencies) || activeEmergencies < 0 || activeEmergencies > 50) {
    return { ok: false, error: 'Invalid activeEmergencies.' };
  }

  const summaryPayload = asRecord(body.summaryPayload) ?? {};
  const recordedAtIso = cleanString(body.recordedAtIso, 10, 40) ?? new Date().toISOString();

  return {
    ok: true,
    value: {
      tick,
      overallStatus,
      networkRiskLevel,
      networkRiskScore,
      spatialImbalancePct,
      propagatingEdgeCount,
      activeClosures,
      activeEmergencies,
      summaryPayload,
      recordedAtIso,
    },
  };
}

export function validatePersistEmergencyCorridorPlanPayload(input: unknown): ValidationResult<{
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
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (containsForbiddenMediaFields(body)) {
    return { ok: false, error: 'Raw video frames or binary blobs are not permitted.' };
  }

  const unitCode = cleanString(body.unitCode, 2, 40);
  const vehicleType = cleanString(body.vehicleType, 2, 32);
  if (!unitCode || !vehicleType) return { ok: false, error: 'unitCode and vehicleType required.' };
  if (
    typeof body.originId !== 'string' ||
    !INTERSECTION_BY_ID.has(body.originId) ||
    typeof body.destinationId !== 'string' ||
    !INTERSECTION_BY_ID.has(body.destinationId)
  ) {
    return { ok: false, error: 'Valid Bhopal originId and destinationId required.' };
  }
  const conflictsResolvedCount = Number(body.conflictsResolvedCount ?? 0);
  const totalRemainingEtaSec = Number(body.totalRemainingEtaSec ?? 0);
  if (!Number.isInteger(conflictsResolvedCount) || conflictsResolvedCount < 0 || conflictsResolvedCount > 50) {
    return { ok: false, error: 'Invalid conflictsResolvedCount.' };
  }
  if (!Number.isFinite(totalRemainingEtaSec) || totalRemainingEtaSec < 0 || totalRemainingEtaSec > 86400) {
    return { ok: false, error: 'Invalid totalRemainingEtaSec.' };
  }
  if (!Array.isArray(body.scheduleSteps) || body.scheduleSteps.length > 30) {
    return { ok: false, error: 'scheduleSteps must be an array (max 30).' };
  }
  const recordedAtIso = cleanString(body.recordedAtIso, 10, 40) ?? new Date().toISOString();

  return {
    ok: true,
    value: {
      unitCode,
      vehicleType,
      originId: body.originId,
      destinationId: body.destinationId,
      replanned: Boolean(body.replanned),
      conflictsResolvedCount,
      totalRemainingEtaSec,
      safetyVerified: Boolean(body.safetyVerified ?? true),
      scheduleSteps: body.scheduleSteps as Array<Record<string, unknown>>,
      recordedAtIso,
    },
  };
}

export function validatePersistNetworkExperimentPayload(input: unknown): ValidationResult<{
  name: string;
  seeds: number[];
  demandLevels: number[];
  steps: number;
  totalSafetyViolations: number;
  aggregates: Record<string, unknown>;
  runsSummary: Array<Record<string, unknown>>;
  assessment: string;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (containsForbiddenMediaFields(body)) {
    return { ok: false, error: 'Raw video frames or binary blobs are not permitted.' };
  }

  const name = cleanString(body.name, 2, 120);
  const assessment = cleanString(body.assessment, 4, 1500);
  if (!name || !assessment) {
    return { ok: false, error: 'name and assessment are required.' };
  }
  if (!Array.isArray(body.seeds) || body.seeds.length < 1 || body.seeds.length > 10) {
    return { ok: false, error: 'seeds must be an array (1..10).' };
  }
  const seeds = body.seeds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (seeds.length !== body.seeds.length) {
    return { ok: false, error: 'All seeds must be positive integers.' };
  }
  if (!Array.isArray(body.demandLevels) || body.demandLevels.length < 1 || body.demandLevels.length > 5) {
    return { ok: false, error: 'demandLevels must be an array (1..5).' };
  }
  const demandLevels = body.demandLevels.map(Number).filter((n) => Number.isFinite(n) && n >= 0.5 && n <= 2.5);
  if (demandLevels.length !== body.demandLevels.length) {
    return { ok: false, error: 'All demandLevels must be between 0.5 and 2.5.' };
  }

  const steps = Number(body.steps);
  const totalSafetyViolations = Number(body.totalSafetyViolations ?? 0);
  if (!Number.isInteger(steps) || steps < 10 || steps > 600) {
    return { ok: false, error: 'Invalid steps.' };
  }
  if (!Number.isInteger(totalSafetyViolations) || totalSafetyViolations < 0 || totalSafetyViolations > 10000) {
    return { ok: false, error: 'Invalid totalSafetyViolations.' };
  }
  const aggregates = asRecord(body.aggregates);
  if (!aggregates) return { ok: false, error: 'aggregates object is required.' };
  if (!Array.isArray(body.runsSummary) || body.runsSummary.length > 60) {
    return { ok: false, error: 'runsSummary must be an array (max 60).' };
  }

  return {
    ok: true,
    value: {
      name,
      seeds,
      demandLevels,
      steps,
      totalSafetyViolations,
      aggregates,
      runsSummary: body.runsSummary as Array<Record<string, unknown>>,
      assessment,
    },
  };
}

// ── Module 9: Digital Twin Dataset Import, Calibration & Shadow Mode Validation ──

export function validateDigitalTwinImportPayload(input: unknown): ValidationResult<{
  name: string;
  format: 'csv' | 'geojson';
  content: string;
  sourceAttribution: string;
  versionLabel: string;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  const name = cleanString(body.name, 2, 120);
  if (!name) return { ok: false, error: 'Dataset name (2..120 chars) is required.' };
  if (body.format !== 'csv' && body.format !== 'geojson') {
    return { ok: false, error: 'format must be "csv" or "geojson".' };
  }
  if (typeof body.content !== 'string' || body.content.trim().length < 10 || body.content.length > 512 * 1024) {
    return { ok: false, error: 'Dataset content must be a non-empty string under 512 KB.' };
  }
  const sourceAttribution =
    cleanString(body.sourceAttribution, 2, 120) ?? 'External CSV/GeoJSON Upload';
  const versionLabel = cleanString(body.versionLabel, 1, 40) ?? 'v1.0';
  return {
    ok: true,
    value: {
      name,
      format: body.format,
      content: body.content,
      sourceAttribution,
      versionLabel,
    },
  };
}

export function validatePersistCalibrationExperimentPayload(input: unknown): ValidationResult<{
  datasetId: number | null;
  name: string;
  configVersion: string;
  baselineConfigVersion: string;
  baselineParameters: Record<string, unknown>;
  calibratedParameters: Record<string, unknown>;
  baselineMetrics: Record<string, unknown>;
  calibratedMetrics: Record<string, unknown>;
  driftDetected: boolean;
  safetyViolations: number;
  activate: boolean;
  assessment: string;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  const name = cleanString(body.name, 2, 120);
  const configVersion = cleanString(body.configVersion, 1, 40);
  const baselineConfigVersion = cleanString(body.baselineConfigVersion, 1, 40);
  const assessment = cleanString(body.assessment, 4, 1500);
  if (!name || !configVersion || !baselineConfigVersion || !assessment) {
    return { ok: false, error: 'name, configVersion, baselineConfigVersion, and assessment are required.' };
  }
  const baselineParameters = asRecord(body.baselineParameters);
  const calibratedParameters = asRecord(body.calibratedParameters);
  const baselineMetrics = asRecord(body.baselineMetrics);
  const calibratedMetrics = asRecord(body.calibratedMetrics);
  if (!baselineParameters || !calibratedParameters || !baselineMetrics || !calibratedMetrics) {
    return { ok: false, error: 'Parameter and metric objects are required.' };
  }
  const safetyViolations = Number(body.safetyViolations ?? 0);
  if (!Number.isInteger(safetyViolations) || safetyViolations < 0 || safetyViolations > 1000) {
    return { ok: false, error: 'Invalid safetyViolations count.' };
  }
  let datasetId: number | null = null;
  if (body.datasetId !== undefined && body.datasetId !== null) {
    const did = Number(body.datasetId);
    if (!Number.isInteger(did) || did <= 0) {
      return { ok: false, error: 'datasetId must be a positive integer.' };
    }
    datasetId = did;
  }
  return {
    ok: true,
    value: {
      datasetId,
      name,
      configVersion,
      baselineConfigVersion,
      baselineParameters,
      calibratedParameters,
      baselineMetrics,
      calibratedMetrics,
      driftDetected: Boolean(body.driftDetected),
      safetyViolations,
      activate: Boolean(body.activate),
      assessment,
    },
  };
}

export function validatePersistShadowModePayload(input: unknown): ValidationResult<{
  datasetId: number | null;
  records: Array<{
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
  }>;
}> {
  const body = asRecord(input);
  if (!body || !Array.isArray(body.records) || body.records.length === 0 || body.records.length > 50) {
    return { ok: false, error: 'records must be a non-empty array (max 50).' };
  }
  let datasetId: number | null = null;
  if (body.datasetId !== undefined && body.datasetId !== null) {
    const did = Number(body.datasetId);
    if (!Number.isInteger(did) || did <= 0) return { ok: false, error: 'Invalid datasetId.' };
    datasetId = did;
  }
  const validated: Array<{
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
  }> = [];
  for (const item of body.records) {
    const r = asRecord(item);
    if (!r || typeof r.intersectionId !== 'string' || !INTERSECTION_BY_ID.has(r.intersectionId)) {
      return { ok: false, error: 'Each shadow-mode record requires a valid Bhopal intersectionId.' };
    }
    const recommendedAction = cleanString(r.recommendedAction, 2, 240);
    const reason = cleanString(r.reason, 4, 800);
    const expectedOutcome = cleanString(r.expectedOutcome, 4, 400);
    const observedAtIso = cleanString(r.observedAtIso, 10, 40) ?? new Date().toISOString();
    const observedSource = cleanString(r.observedSource, 2, 80) ?? 'IMPORTED_DATASET';
    if (!recommendedAction || !reason || !expectedOutcome) {
      return { ok: false, error: 'recommendedAction, reason, and expectedOutcome are required.' };
    }
    const confidence = Number(r.confidence ?? 0.5);
    const observedVehicleCount = Number(r.observedVehicleCount ?? 0);
    const observedQueueEstimate = Number(r.observedQueueEstimate ?? 0);
    const simulatedQueueEstimate = Number(r.simulatedQueueEstimate ?? 0);
    if (
      !Number.isFinite(confidence) ||
      confidence < 0 ||
      confidence > 1 ||
      !Number.isFinite(observedVehicleCount) ||
      !Number.isFinite(observedQueueEstimate) ||
      !Number.isFinite(simulatedQueueEstimate)
    ) {
      return { ok: false, error: 'Numeric fields in shadow-mode record must be finite.' };
    }
    validated.push({
      intersectionId: r.intersectionId,
      corridorId: typeof r.corridorId === 'string' ? r.corridorId : null,
      observedAtIso,
      observedSource,
      recommendedAction,
      reason,
      expectedOutcome,
      confidence,
      observedVehicleCount,
      observedQueueEstimate,
      simulatedQueueEstimate,
      agreesWithObservedNeeds: Boolean(r.agreesWithObservedNeeds ?? true),
    });
  }
  return { ok: true, value: { datasetId, records: validated } };
}

// ── Module 10: Smart City Operations, Observability & Alert Threshold Validators ──

export function validateAlertThresholdPayload(input: unknown): ValidationResult<{
  maxDbLatencyMs: number;
  maxWsDisconnectsPerMinute: number;
  maxStaleTelemetryRatioPct: number;
  maxPredictionMae: number;
  maxSimTickDurationMs: number;
  maxApiErrorRatePct: number;
  cvErrorTriggerCount: number;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };

  const maxDbLatencyMs = Number(body.maxDbLatencyMs ?? 750);
  const maxWsDisconnectsPerMinute = Number(body.maxWsDisconnectsPerMinute ?? 25);
  const maxStaleTelemetryRatioPct = Number(body.maxStaleTelemetryRatioPct ?? 50);
  const maxPredictionMae = Number(body.maxPredictionMae ?? 6.5);
  const maxSimTickDurationMs = Number(body.maxSimTickDurationMs ?? 250);
  const maxApiErrorRatePct = Number(body.maxApiErrorRatePct ?? 10);
  const cvErrorTriggerCount = Number(body.cvErrorTriggerCount ?? 1);

  if (!Number.isFinite(maxDbLatencyMs) || maxDbLatencyMs < 20 || maxDbLatencyMs > 10_000) {
    return { ok: false, error: 'maxDbLatencyMs must be between 20 and 10000 ms.' };
  }
  if (
    !Number.isInteger(maxWsDisconnectsPerMinute) ||
    maxWsDisconnectsPerMinute < 1 ||
    maxWsDisconnectsPerMinute > 1000
  ) {
    return { ok: false, error: 'maxWsDisconnectsPerMinute must be an integer between 1 and 1000.' };
  }
  if (
    !Number.isFinite(maxStaleTelemetryRatioPct) ||
    maxStaleTelemetryRatioPct < 5 ||
    maxStaleTelemetryRatioPct > 100
  ) {
    return { ok: false, error: 'maxStaleTelemetryRatioPct must be between 5 and 100.' };
  }
  if (!Number.isFinite(maxPredictionMae) || maxPredictionMae < 0.5 || maxPredictionMae > 50) {
    return { ok: false, error: 'maxPredictionMae must be between 0.5 and 50.' };
  }
  if (
    !Number.isFinite(maxSimTickDurationMs) ||
    maxSimTickDurationMs < 10 ||
    maxSimTickDurationMs > 5000
  ) {
    return { ok: false, error: 'maxSimTickDurationMs must be between 10 and 5000 ms.' };
  }
  if (!Number.isFinite(maxApiErrorRatePct) || maxApiErrorRatePct < 1 || maxApiErrorRatePct > 100) {
    return { ok: false, error: 'maxApiErrorRatePct must be between 1 and 100.' };
  }
  if (!Number.isInteger(cvErrorTriggerCount) || cvErrorTriggerCount < 1 || cvErrorTriggerCount > 100) {
    return { ok: false, error: 'cvErrorTriggerCount must be an integer between 1 and 100.' };
  }

  return {
    ok: true,
    value: {
      maxDbLatencyMs: Number(maxDbLatencyMs.toFixed(1)),
      maxWsDisconnectsPerMinute,
      maxStaleTelemetryRatioPct: Number(maxStaleTelemetryRatioPct.toFixed(1)),
      maxPredictionMae: Number(maxPredictionMae.toFixed(2)),
      maxSimTickDurationMs: Number(maxSimTickDurationMs.toFixed(1)),
      maxApiErrorRatePct: Number(maxApiErrorRatePct.toFixed(1)),
      cvErrorTriggerCount,
    },
  };
}

const ALLOWED_ERROR_SEVERITIES = ['warning', 'error', 'critical'] as const;
const ALLOWED_COMPONENTS = [
  'api',
  'database',
  'websocket',
  'simulation',
  'cv_pipeline',
  'prediction',
  'coordination',
  'auth',
] as const;

export function validateOperationalErrorPayload(input: unknown): ValidationResult<{
  severity: 'warning' | 'error' | 'critical';
  component: string;
  errorCode: string;
  message: string;
  endpoint?: string;
  httpMethod?: string;
  statusCode?: number;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  const severity = cleanString(body.severity ?? 'error', 3, 20);
  if (!severity || !(ALLOWED_ERROR_SEVERITIES as readonly string[]).includes(severity)) {
    return { ok: false, error: 'severity must be warning, error, or critical.' };
  }
  const component = cleanString(body.component ?? 'api', 2, 40);
  if (!component || !(ALLOWED_COMPONENTS as readonly string[]).includes(component)) {
    return { ok: false, error: 'Invalid subsystem component.' };
  }
  const errorCode = cleanString(body.errorCode ?? 'OP_ERR', 2, 64);
  const message = cleanString(body.message, 2, 600);
  if (!errorCode || !message) {
    return { ok: false, error: 'errorCode and message are required.' };
  }
  const endpoint = cleanString(body.endpoint, 1, 160) ?? undefined;
  const httpMethod = cleanString(body.httpMethod, 3, 10) ?? undefined;
  let statusCode: number | undefined;
  if (body.statusCode !== undefined && body.statusCode !== null) {
    const sc = Number(body.statusCode);
    if (!Number.isInteger(sc) || sc < 100 || sc > 599) {
      return { ok: false, error: 'statusCode must be 100..599.' };
    }
    statusCode = sc;
  }
  return {
    ok: true,
    value: {
      severity: severity as 'warning' | 'error' | 'critical',
      component,
      errorCode,
      message,
      endpoint,
      httpMethod,
      statusCode,
    },
  };
}

// ── Module 11: Pilot Operations, Incident Management & Human Review Validators ──

const ALLOWED_INCIDENT_CATEGORIES = [
  'congestion_surge',
  'camera_outage',
  'road_closure',
  'emergency_corridor',
  'spillback_risk',
  'manual_override',
] as const;

const ALLOWED_INCIDENT_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
const ALLOWED_INCIDENT_STATUSES = ['open', 'investigating', 'resolved'] as const;

export function validateCreateIncidentPayload(input: unknown): ValidationResult<{
  title: string;
  description: string;
  category: string;
  severity: string;
  intersectionId: string | null;
  corridorId: string | null;
  assignedToEmail: string | null;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  const title = cleanString(body.title, 3, 140);
  const description = cleanString(body.description, 4, 1200);
  if (!title || !description) {
    return { ok: false, error: 'Incident title (3-140 chars) and description (4-1200 chars) are required.' };
  }
  const category = cleanString(body.category ?? 'congestion_surge', 3, 40);
  if (!category || !(ALLOWED_INCIDENT_CATEGORIES as readonly string[]).includes(category)) {
    return { ok: false, error: 'Invalid incident category.' };
  }
  const severity = cleanString(body.severity ?? 'medium', 3, 20);
  if (!severity || !(ALLOWED_INCIDENT_SEVERITIES as readonly string[]).includes(severity)) {
    return { ok: false, error: 'Invalid incident severity.' };
  }
  let intersectionId: string | null = null;
  if (body.intersectionId !== undefined && body.intersectionId !== null && body.intersectionId !== '') {
    if (typeof body.intersectionId !== 'string' || !INTERSECTION_BY_ID.has(body.intersectionId)) {
      return { ok: false, error: 'Invalid Bhopal intersectionId.' };
    }
    intersectionId = body.intersectionId;
  }
  let corridorId: string | null = null;
  if (body.corridorId !== undefined && body.corridorId !== null && body.corridorId !== '') {
    if (typeof body.corridorId !== 'string' || !CORRIDOR_BY_ID.has(body.corridorId)) {
      return { ok: false, error: 'Invalid Bhopal corridorId.' };
    }
    corridorId = body.corridorId;
  }
  const assignedToEmail = body.assignedToEmail ? cleanString(body.assignedToEmail, 3, 120) : null;
  return {
    ok: true,
    value: {
      title,
      description,
      category,
      severity,
      intersectionId,
      corridorId,
      assignedToEmail,
    },
  };
}

export function validateUpdateIncidentPayload(input: unknown): ValidationResult<{
  status?: 'open' | 'investigating' | 'resolved';
  assignedToEmail?: string | null;
  resolutionNotes?: string | null;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  let status: 'open' | 'investigating' | 'resolved' | undefined;
  if (body.status !== undefined) {
    if (typeof body.status !== 'string' || !(ALLOWED_INCIDENT_STATUSES as readonly string[]).includes(body.status)) {
      return { ok: false, error: 'status must be open, investigating, or resolved.' };
    }
    status = body.status as 'open' | 'investigating' | 'resolved';
  }
  const assignedToEmail =
    body.assignedToEmail === null
      ? null
      : body.assignedToEmail !== undefined
        ? cleanString(body.assignedToEmail, 3, 120)
        : undefined;
  const resolutionNotes =
    body.resolutionNotes === null
      ? null
      : body.resolutionNotes !== undefined
        ? cleanString(body.resolutionNotes, 2, 1200)
        : undefined;
  return { ok: true, value: { status, assignedToEmail, resolutionNotes } };
}

const ALLOWED_RECOMMENDATION_DECISIONS = [
  'approved_shadow_mode',
  'approved_simulation',
  'rejected',
  'deferred',
] as const;

export function validateRecommendationReviewPayload(input: unknown): ValidationResult<{
  sourceModule: string;
  candidateKey: string;
  intersectionId: string | null;
  corridorId: string | null;
  recommendationTitle: string;
  rationale: string;
  decision: 'approved_shadow_mode' | 'approved_simulation' | 'rejected' | 'deferred';
  reviewerNotes: string | null;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (body.decision === 'physical_hardware' || body.actuatePhysicalSignal === true) {
    return {
      ok: false,
      error:
        'SAFETY_BLOCK: Direct physical street signal actuation is strictly forbidden. Only shadow_mode or simulation decisions are permitted.',
    };
  }
  const sourceModule = cleanString(body.sourceModule, 3, 48);
  const candidateKey = cleanString(body.candidateKey, 2, 160);
  const recommendationTitle = cleanString(body.recommendationTitle, 3, 180);
  const rationale = cleanString(body.rationale, 4, 1000);
  const decision = cleanString(body.decision, 3, 40);
  if (!sourceModule || !candidateKey || !recommendationTitle || !rationale) {
    return { ok: false, error: 'sourceModule, candidateKey, recommendationTitle, and rationale are required.' };
  }
  if (!decision || !(ALLOWED_RECOMMENDATION_DECISIONS as readonly string[]).includes(decision)) {
    return {
      ok: false,
      error: 'decision must be approved_shadow_mode, approved_simulation, rejected, or deferred.',
    };
  }
  let intersectionId: string | null = null;
  if (body.intersectionId) {
    if (typeof body.intersectionId !== 'string' || !INTERSECTION_BY_ID.has(body.intersectionId)) {
      return { ok: false, error: 'Invalid Bhopal intersectionId.' };
    }
    intersectionId = body.intersectionId;
  }
  let corridorId: string | null = null;
  if (body.corridorId) {
    if (typeof body.corridorId !== 'string' || !CORRIDOR_BY_ID.has(body.corridorId)) {
      return { ok: false, error: 'Invalid Bhopal corridorId.' };
    }
    corridorId = body.corridorId;
  }
  const reviewerNotes = body.reviewerNotes ? cleanString(body.reviewerNotes, 1, 600) : null;
  return {
    ok: true,
    value: {
      sourceModule,
      candidateKey,
      intersectionId,
      corridorId,
      recommendationTitle,
      rationale,
      decision: decision as 'approved_shadow_mode' | 'approved_simulation' | 'rejected' | 'deferred',
      reviewerNotes,
    },
  };
}

export function validatePilotConfigPayload(input: unknown): ValidationResult<{
  pilotName: string;
  corridorIds: string[];
  intersectionIds: string[];
  operatingMode: 'shadow_mode' | 'simulation_only';
  startDateIso: string;
  endDateIso: string;
  notes: string | null;
  isActive: boolean;
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };
  if (body.physicalHardwareLocked === false || body.operatingMode === 'physical_live') {
    return {
      ok: false,
      error: 'SAFETY_BLOCK: Physical street signal hardware lock cannot be disabled.',
    };
  }
  const pilotName = cleanString(body.pilotName, 3, 120);
  if (!pilotName) return { ok: false, error: 'pilotName (3-120 chars) is required.' };
  if (!Array.isArray(body.corridorIds) || body.corridorIds.length === 0) {
    return { ok: false, error: 'At least one corridorId is required.' };
  }
  const corridorIds = body.corridorIds.filter(
    (c): c is string => typeof c === 'string' && CORRIDOR_BY_ID.has(c),
  );
  if (corridorIds.length === 0) {
    return { ok: false, error: 'corridorIds must contain valid Bhopal corridor IDs.' };
  }
  if (!Array.isArray(body.intersectionIds) || body.intersectionIds.length === 0) {
    return { ok: false, error: 'At least one intersectionId is required.' };
  }
  const intersectionIds = body.intersectionIds.filter(
    (i): i is string => typeof i === 'string' && INTERSECTION_BY_ID.has(i),
  );
  if (intersectionIds.length === 0) {
    return { ok: false, error: 'intersectionIds must contain valid Bhopal intersection IDs.' };
  }
  const operatingMode = body.operatingMode === 'simulation_only' ? 'simulation_only' : 'shadow_mode';
  const startDateIso = cleanString(body.startDateIso, 8, 40) ?? new Date().toISOString().slice(0, 10);
  const endDateIso =
    cleanString(body.endDateIso, 8, 40) ??
    new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
  const notes = body.notes ? cleanString(body.notes, 1, 600) : null;
  return {
    ok: true,
    value: {
      pilotName,
      corridorIds,
      intersectionIds,
      operatingMode,
      startDateIso,
      endDateIso,
      notes,
      isActive: body.isActive === undefined ? true : Boolean(body.isActive),
    },
  };
}

const CITY_ID_PARAM_PATTERN = /^[a-z0-9][a-z0-9_-]{1,47}$/;

export function validateCityIdParam(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'cityId must be a string.' };
  }
  const trimmed = raw.trim().toLowerCase();
  if (!CITY_ID_PARAM_PATTERN.test(trimmed)) {
    return {
      ok: false,
      error: 'Invalid cityId format. Expected lowercase alphanumeric slug (2-48 chars).',
    };
  }
  return { ok: true, value: trimmed };
}

export function validateRoutePayloadForCity(
  input: unknown,
  lookup: CityLookupMaps,
): ValidationResult<{
  originId: string;
  destinationId: string;
  algorithm: 'dijkstra' | 'astar';
}> {
  const body = asRecord(input);
  if (!body) return { ok: false, error: 'Request body must be a JSON object.' };

  if (typeof body.originId !== 'string' || !lookup.intersectionById.has(body.originId)) {
    return {
      ok: false,
      error: `Unknown or invalid ${lookup.city.displayName} originId.`,
    };
  }
  if (typeof body.destinationId !== 'string' || !lookup.intersectionById.has(body.destinationId)) {
    return {
      ok: false,
      error: `Unknown or invalid ${lookup.city.displayName} destinationId.`,
    };
  }
  const alg = body.algorithm ?? 'astar';
  if (alg !== 'dijkstra' && alg !== 'astar') {
    return { ok: false, error: 'algorithm must be "dijkstra" or "astar".' };
  }
  return {
    ok: true,
    value: {
      originId: body.originId,
      destinationId: body.destinationId,
      algorithm: alg,
    },
  };
}


