import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import * as dotenv from 'dotenv';

import {
  BHOPAL_NETWORK,
  INTERSECTION_BY_ID,
  URBANFLOW_MODULE_STATUS,
} from './src/traffic/bhopalNetwork.ts';
import { CITY_REGISTRY, toCitySummaryDto } from './src/cities/cityRegistry.ts';
import {
  buildSnapshotEnvelope,
  computeSimulationDelta,
  WS_PROTOCOL_VERSION,
} from './src/realtime/deltaProtocol.ts';
import { computeRoute } from './src/simulation/algorithms.ts';
import {
  UrbanFlowSimulationEngine,
  runFixedVsAdaptiveBenchmark,
} from './src/simulation/trafficEngine.ts';
import { runCameraVsSimAdaptiveBenchmark } from './src/predictive/benchmark.ts';
import { runFourWayTrafficBenchmark } from './src/explainability/advancedBenchmark.ts';
import { runControlledParameterOptimization } from './src/explainability/optimizer.ts';
import type { ControllerParameters } from './src/explainability/types.ts';
import { runNetworkWideOptimizationBenchmark } from './src/coordination/networkBenchmark.ts';
import { adminAuth, FIREBASE_PROJECT_ID } from './src/lib/firebase-admin.ts';
import { requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import { createRateLimiter } from './src/middleware/rateLimit.ts';
import {
  generateCongestionForecast,
  type ForecastHorizonMinutes,
} from './src/intelligence/congestionForecast.ts';
import { computeEmergencyRouteOptions } from './src/intelligence/emergencyIntelligence.ts';
import {
  runShadowModeScenarioComparison,
  type TwinScenarioKey,
} from './src/intelligence/twinScenarios.ts';
import { buildCopilotGroundingContext } from './src/intelligence/copilotContext.ts';
import {
  copilotProvider,
  type CopilotMessageTurn,
} from './src/intelligence/copilotProvider.ts';
import {
  buildAllFourWayIntelligence,
  buildFourWayJunctionIntelligence,
} from './src/intelligence/fourWayIntelligence.ts';
import { buildQueueSpillbackReport } from './src/intelligence/queueSpillback.ts';
import { runFourStrategyComparison } from './src/intelligence/strategySimulator.ts';
import { UNCONFIGURED_RTSP_ADAPTER } from './src/cv/cameraSources.ts';
import { pool } from './src/db/index.ts';
import {
  activateOrRollbackCalibrationExperiment,
  activateOrRollbackParameterConfig,
  createBenchmarkRun,
  createCalibrationExperiment,
  createCameraSource,
  createCoordinationPlan,
  createCorridorOptimization,
  createCvAnalysisSession,
  createEmergencyCorridorPlan,
  createEmergencyDispatch,
  createNetworkOptimizationExperiment,
  createNetworkStateSnapshot,
  createOptimizationExperiment,
  createParameterConfig,
  createPilotConfig,
  createPilotReport,
  createPredictionEvaluation,
  createRecommendationReview,
  createRoadClosure,
  createShadowModeRecordsBatch,
  createSignalDecisionExplanation,
  createTrafficDataset,
  createTrafficIncident,
  deactivateRoadClosure,
  deleteBenchmarkRun,
  deleteCalibrationExperiment,
  deleteCameraSource,
  deleteCoordinationPlan,
  deleteCorridorOptimization,
  deleteCvAnalysisSession,
  deleteEmergencyCorridorPlan,
  deleteNetworkOptimizationExperiment,
  deleteNetworkStateSnapshot,
  deleteOptimizationExperiment,
  deleteParameterConfig,
  deletePilotReport,
  deletePredictionEvaluation,
  deleteShadowModeRecord,
  deleteSignalDecisionExplanation,
  deleteSignalOverride,
  deleteTrafficDataset,
  deleteTrafficIncident,
  getLatestAlertThresholdConfig,
  getOrCreateUser,
  listAuditLogs,
  listBenchmarkRuns,
  listCalibrationExperiments,
  listCameraSources,
  listCoordinationPlans,
  listCorridorOptimizations,
  listCvAnalysisSessions,
  listEmergencyCorridorPlans,
  listEmergencyDispatches,
  listNetworkOptimizationExperiments,
  listNetworkStateSnapshots,
  listOperationalAlerts,
  listOperationalErrors,
  listOptimizationExperiments,
  listParameterConfigs,
  listPilotConfigs,
  listPilotReports,
  listPredictionEvaluations,
  listRecommendationReviews,
  listRoadClosures,
  listShadowModeRecords,
  listSignalDecisionExplanations,
  listSignalOverrides,
  listTrafficDatasets,
  listTrafficIncidents,
  probeDatabaseConnectivity,
  recordAuditLog,
  recordOperationalError,
  resolveOperationalError,
  saveAlertThresholdConfig,
  transitionOperationalAlert,
  updateEmergencyDispatchStatus,
  updateTrafficIncident,
  upsertOperationalAlert,
  upsertSignalOverride,
} from './src/db/queries.ts';
import {
  buildAutomatedPilotReport,
  buildOperatorWorkspaceSummary,
} from './src/pilot/pilotService.ts';
import { getBackupReadinessReport } from './src/operations/backupRecovery.ts';
import {
  buildCentralSystemHealthReport,
  capturePerformanceSample,
  evaluateAlertConditions,
  getAlertThresholds,
  getPerformanceMetricsSummary,
  probeDatabaseWithLatency,
  recordSimulationTickDuration,
  recordWsConnect,
  recordWsDisconnect,
  recordWsUnexpectedError,
  requestTelemetryMiddleware,
  sanitizeOperationalText,
  setAlertThresholds,
} from './src/operations/telemetryMonitor.ts';
import {
  buildSampleBhopalValidationCsv,
  parseTrafficDataset,
} from './src/digitalTwin/datasetIngestor.ts';
import {
  compareDatasetWithDigitalTwin,
  evaluateShadowModeDecisions,
  runBoundedDigitalTwinCalibration,
  validateTwinCalibrationParameters,
} from './src/digitalTwin/twinEngine.ts';
import {
  isValidSandboxId,
  validateAlertThresholdPayload,
  validateBenchmarkRunRequest,
  validateCameraBenchmarkRequest,
  validateCameraFailurePayload,
  validateCameraSourcePayload,
  validateCityIdParam,
  validateControllerParametersPayload,
  validateCoordinationModePayload,
  validateCreateIncidentPayload,
  validateCvIntersectionTelemetryPayload,
  validateCvSessionSummaryPayload,
  validateDigitalTwinImportPayload,
  validateEmergencyDispatchPayload,
  validateFourWayBenchmarkRequest,
  validateNeighborFaultPayload,
  validateNetworkBenchmarkRequest,
  validateOperationalErrorPayload,
  validateOptimizationRunRequest,
  validatePersistBenchmarkPayload,
  validatePersistCalibrationExperimentPayload,
  validatePersistCoordinationPlanPayload,
  validatePersistCorridorOptimizationPayload,
  validatePersistEmergencyCorridorPlanPayload,
  validatePersistNetworkExperimentPayload,
  validatePersistNetworkSnapshotPayload,
  validatePersistOptimizationExperimentPayload,
  validatePersistParameterConfigPayload,
  validatePersistPredictionEvaluationPayload,
  validatePersistShadowModePayload,
  validatePersistSignalDecisionExplanationPayload,
  validatePilotConfigPayload,
  validateRecommendationReviewPayload,
  validateRoadClosurePayload,
  validateRoutePayload,
  validateRoutePayloadForCity,
  validateSignalOverridePayload,
  validateSimulationControlPayload,
  validateUpdateIncidentPayload,
} from './src/validation/schemas.ts';
import type {
  ActiveClosureInfo,
  HealthStatus,
  RoadClosureRecord,
  SignalControlMode,
  SimulationSnapshot,
} from './src/types/traffic.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env['PORT'] || 3000);
const isProd = process.env['NODE_ENV'] === 'production';

interface SandboxSession {
  key: string;
  cityId: string;
  engine: UrbanFlowSimulationEngine;
  closures: Map<string, RoadClosureRecord>;
  closureSeq: number;
  lastAccessMs: number;
}

const MAX_SESSIONS = 32;
const SESSION_TTL_MS = 20 * 60 * 1000;
const IDLE_TICK_PAUSE_MS = 15_000;
const MAX_WS_CLIENTS = 64;
const MAX_WS_PER_SESSION = 8;
const MAX_WS_PAYLOAD_BYTES = 64 * 1024;
const MAX_WS_BUFFERED_BYTES = 256 * 1024;
const WS_HEARTBEAT_INTERVAL_MS = 30_000;
const EMERGENCY_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const sessions = new Map<string, SandboxSession>();
const defaultReadEngine = new UrbanFlowSimulationEngine(
  202604,
  'coordinated',
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  true,
);
let defaultLastAccessMs = Date.now();

interface SessionDeltaState {
  seq: number;
  lastSnapshot: SimulationSnapshot | null;
}

const sessionDeltaStates = new Map<string, SessionDeltaState>();

function getDeltaStateKey(sessionKey: string, cityId: string): string {
  return `${sessionKey}:${cityId}`;
}

function deleteSessionDeltaStates(sessionKey: string): void {
  const prefix = `${sessionKey}:`;
  for (const key of sessionDeltaStates.keys()) {
    if (key === sessionKey || key.startsWith(prefix)) {
      sessionDeltaStates.delete(key);
    }
  }
}

function getOrCreateSession(key: string): SandboxSession {
  const existing = sessions.get(key);
  if (existing) {
    existing.lastAccessMs = Date.now();
    return existing;
  }

  // Evict stale or oldest sessions when at capacity
  const now = Date.now();
  for (const [k, s] of sessions.entries()) {
    if (now - s.lastAccessMs > SESSION_TTL_MS) {
      sessions.delete(k);
      deleteSessionDeltaStates(k);
    }
  }
  while (sessions.size >= MAX_SESSIONS) {
    let oldestKey: string | null = null;
    let oldestTime = Infinity;
    for (const [k, s] of sessions.entries()) {
      if (s.lastAccessMs < oldestTime) {
        oldestTime = s.lastAccessMs;
        oldestKey = k;
      }
    }
    if (!oldestKey) break;
    sessions.delete(oldestKey);
    deleteSessionDeltaStates(oldestKey);
  }

  const defaultCity = CITY_REGISTRY.getDefaultCity();
  const created: SandboxSession = {
    key,
    cityId: defaultCity.cityId,
    engine: new UrbanFlowSimulationEngine(
      202604,
      'coordinated',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      defaultCity,
    ),
    closures: new Map(),
    closureSeq: 1,
    lastAccessMs: now,
  };
  sessions.set(key, created);
  return created;
}

const JWT_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/**
 * Resolves an isolated simulation session key from EITHER:
 *  - Verified Firebase Bearer ID token -> `user:<uid>`
 *  - Validated per-client `X-UrbanFlow-Sandbox-Id` header -> `sandbox:<id>`
 * Returns null if neither is valid (caller receives 401 on write routes).
 */
async function resolveWriteSession(req: express.Request): Promise<SandboxSession | null> {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (token.length >= 50 && JWT_PATTERN.test(token)) {
      try {
        const decoded = await adminAuth.verifyIdToken(token);
        return getOrCreateSession(`user:${decoded.uid}`);
      } catch {
        return null;
      }
    }
    return null;
  }

  const sandboxHeader = req.headers['x-urbanflow-sandbox-id'];
  if (isValidSandboxId(sandboxHeader)) {
    return getOrCreateSession(`sandbox:${sandboxHeader.trim()}`);
  }

  return null;
}

function resolveReadEngine(req: express.Request): UrbanFlowSimulationEngine {
  const sandboxHeader = req.headers['x-urbanflow-sandbox-id'];
  if (isValidSandboxId(sandboxHeader)) {
    return getOrCreateSession(`sandbox:${sandboxHeader.trim()}`).engine;
  }
  defaultLastAccessMs = Date.now();
  return defaultReadEngine;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Baseline browser & API security headers (preserves iframe preview compatibility without X-Frame-Options)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');

    const origin = req.headers.origin;
    const extraOrigins = (process.env['ALLOWED_ORIGINS'] || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const isCapacitorOrigin =
      origin === 'https://localhost' ||
      origin === 'capacitor://localhost' ||
      origin === 'http://localhost' ||
      (origin ? extraOrigins.includes(origin) : false);
    if (origin && isCapacitorOrigin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-UrbanFlow-Sandbox-Id',
      );
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));
  app.use(requestTelemetryMiddleware);

  // Scoped sliding-window rate limiting protecting CPU-heavy compute and write endpoints
  const computeRateLimiter = createRateLimiter({
    name: 'compute-benchmarks',
    windowMs: 60_000,
    maxRequests: 30,
  });
  const writeRateLimiter = createRateLimiter({
    name: 'api-writes',
    windowMs: 60_000,
    maxRequests: 240,
  });
  const readRateLimiter = createRateLimiter({
    name: 'api-reads',
    windowMs: 60_000,
    maxRequests: 600,
  });

  app.use('/api/benchmarks', computeRateLimiter.middleware);
  app.use('/api/optimization', computeRateLimiter.middleware);
  app.use('/api/digital-twin/calibrate', computeRateLimiter.middleware);
  app.use('/api/digital-twin', (req, res, next) =>
    req.method === 'GET' ? readRateLimiter.middleware(req, res, next) : writeRateLimiter.middleware(req, res, next),
  );
  app.use('/api/operations', (req, res, next) =>
    req.method === 'GET' ? readRateLimiter.middleware(req, res, next) : writeRateLimiter.middleware(req, res, next),
  );
  app.use('/api/pilot', (req, res, next) =>
    req.method === 'GET' ? readRateLimiter.middleware(req, res, next) : writeRateLimiter.middleware(req, res, next),
  );
  app.use('/api/simulation', (req, res, next) =>
    req.method === 'GET' ? readRateLimiter.middleware(req, res, next) : writeRateLimiter.middleware(req, res, next),
  );
  app.use('/api/db', (req, res, next) =>
    req.method === 'GET' ? readRateLimiter.middleware(req, res, next) : writeRateLimiter.middleware(req, res, next),
  );
  app.use('/api/cv', writeRateLimiter.middleware);
  app.use('/api/coordination', (req, res, next) =>
    req.method === 'GET' ? readRateLimiter.middleware(req, res, next) : writeRateLimiter.middleware(req, res, next),
  );
  app.use('/api/routes', writeRateLimiter.middleware);
  app.use('/api/network', readRateLimiter.middleware);
  app.use('/api/explainability', readRateLimiter.middleware);
  app.use('/api/v1/cities', (req, res, next) =>
    req.method === 'GET' ? readRateLimiter.middleware(req, res, next) : writeRateLimiter.middleware(req, res, next),
  );

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws/traffic',
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  interface WsClientMeta {
    sessionKey: string;
    cityId: string;
    protocol: 'snapshot' | 'delta';
    lastSeq: number | null;
  }

  const wsSessionMap = new Map<WebSocket, string>();
  const wsClientMetaMap = new Map<WebSocket, WsClientMeta>();
  const wsAliveMap = new Map<WebSocket, boolean>();
  const realtimeMetrics = {
    protocolVersion: WS_PROTOCOL_VERSION,
    snapshotsSent: 0,
    deltasSent: 0,
    deltaFallbackSnapshots: 0,
    resyncsRequested: 0,
    lastFullBytes: 0,
    lastDeltaBytes: 0,
    totalDeltaBytes: 0,
    totalFullBaselineBytes: 0,
    lastComputeDeltaMs: 0,
  };

  const countSocketsForSession = (sessionKey: string): number => {
    let count = 0;
    for (const key of wsSessionMap.values()) {
      if (key === sessionKey) count++;
    }
    return count;
  };

  const hasActiveSubscribers = (sessionKey: string): boolean => {
    for (const [client, key] of wsSessionMap.entries()) {
      if (key === sessionKey && client.readyState === WebSocket.OPEN) {
        return true;
      }
    }
    return false;
  };

  const getEngineForSessionKey = (sessionKey: string): UrbanFlowSimulationEngine =>
    sessionKey === 'default'
      ? defaultReadEngine
      : sessions.get(sessionKey)?.engine ?? defaultReadEngine;

  const sendPayloadSafely = (ws: WebSocket, payload: string) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    // Backpressure guard: skip frame rather than allowing unbounded RAM buffering on slow clients
    if (ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) return;
    ws.send(payload);
  };

  const sendInitialSnapshotToClient = (ws: WebSocket, meta: WsClientMeta) => {
    const eng = getEngineForSessionKey(meta.sessionKey);
    if (meta.protocol === 'snapshot') {
      const snap = eng.getSnapshot();
      const payload = JSON.stringify({
        type: 'simulation_snapshot',
        data: snap,
      });
      realtimeMetrics.snapshotsSent += 1;
      realtimeMetrics.lastFullBytes = Buffer.byteLength(payload, 'utf8');
      sendPayloadSafely(ws, payload);
      return;
    }

    const deltaKey = getDeltaStateKey(meta.sessionKey, meta.cityId);
    let deltaState = sessionDeltaStates.get(deltaKey);
    if (!deltaState) {
      deltaState = { seq: 0, lastSnapshot: null };
      sessionDeltaStates.set(deltaKey, deltaState);
    }
    const snap =
      deltaState.lastSnapshot && deltaState.lastSnapshot.tick === eng.tick
        ? deltaState.lastSnapshot
        : eng.getSnapshot();
    if (!deltaState.lastSnapshot || deltaState.lastSnapshot.tick !== snap.tick) {
      deltaState.lastSnapshot = snap;
    }
    const envelope = buildSnapshotEnvelope({
      snapshot: snap,
      cityId: meta.cityId,
      seq: deltaState.seq,
    });
    const payload = JSON.stringify(envelope);
    meta.lastSeq = deltaState.seq;
    realtimeMetrics.snapshotsSent += 1;
    realtimeMetrics.lastFullBytes = Buffer.byteLength(payload, 'utf8');
    sendPayloadSafely(ws, payload);
  };

  const broadcastSessionSnapshot = (sessionKey: string) => {
    if (!hasActiveSubscribers(sessionKey)) return;

    const sessionCityId =
      sessions.get(sessionKey)?.cityId ?? CITY_REGISTRY.getDefaultCity().cityId;

    let hasLegacyClient = false;
    let hasDeltaClient = false;
    for (const [client, meta] of wsClientMetaMap.entries()) {
      if (
        meta.sessionKey !== sessionKey ||
        meta.cityId !== sessionCityId ||
        client.readyState !== WebSocket.OPEN
      ) {
        continue;
      }
      if (meta.protocol === 'delta') hasDeltaClient = true;
      else hasLegacyClient = true;
    }

    if (!hasLegacyClient && !hasDeltaClient) return;

    const eng = getEngineForSessionKey(sessionKey);
    const nextSnap = eng.getSnapshot();

    let legacyPayload: string | null = null;
    if (hasLegacyClient) {
      legacyPayload = JSON.stringify({
        type: 'simulation_snapshot',
        data: nextSnap,
      });
    }

    let deltaPayload: string | null = null;
    let fullDeltaEnvelopePayload: string | null = null;
    let newSeq = 0;
    let expectedBaseSeq: number | null = null;
    let sendFullFallbackToAll = false;

    if (hasDeltaClient) {
      const deltaKey = getDeltaStateKey(sessionKey, sessionCityId);
      let deltaState = sessionDeltaStates.get(deltaKey);
      if (!deltaState) {
        deltaState = { seq: 0, lastSnapshot: null };
        sessionDeltaStates.set(deltaKey, deltaState);
      }

      const t0 = performance.now();
      if (deltaState.lastSnapshot === null) {
        deltaState.seq = 0;
        deltaState.lastSnapshot = nextSnap;
        newSeq = 0;
        fullDeltaEnvelopePayload = JSON.stringify(
          buildSnapshotEnvelope({ snapshot: nextSnap, cityId: sessionCityId, seq: 0 }),
        );
        sendFullFallbackToAll = true;
        realtimeMetrics.lastFullBytes = Buffer.byteLength(fullDeltaEnvelopePayload, 'utf8');
      } else {
        const prevSeq = deltaState.seq;
        expectedBaseSeq = prevSeq;
        newSeq = prevSeq + 1;
        const deltaEnv = computeSimulationDelta({
          prevSnapshot: deltaState.lastSnapshot,
          nextSnapshot: nextSnap,
          cityId: sessionCityId,
          seq: newSeq,
          baseSeq: prevSeq,
        });
        deltaPayload = JSON.stringify(deltaEnv);
        const deltaBytes = Buffer.byteLength(deltaPayload, 'utf8');
        realtimeMetrics.lastComputeDeltaMs = Math.round((performance.now() - t0) * 100) / 100;
        realtimeMetrics.lastDeltaBytes = deltaBytes;

        if (realtimeMetrics.lastFullBytes <= 0) {
          fullDeltaEnvelopePayload = JSON.stringify(
            buildSnapshotEnvelope({ snapshot: nextSnap, cityId: sessionCityId, seq: newSeq }),
          );
          realtimeMetrics.lastFullBytes = Buffer.byteLength(fullDeltaEnvelopePayload, 'utf8');
        }
        if (realtimeMetrics.lastFullBytes > 0 && deltaBytes >= realtimeMetrics.lastFullBytes * 0.9) {
          if (!fullDeltaEnvelopePayload) {
            fullDeltaEnvelopePayload = JSON.stringify(
              buildSnapshotEnvelope({ snapshot: nextSnap, cityId: sessionCityId, seq: newSeq }),
            );
          }
          sendFullFallbackToAll = true;
          realtimeMetrics.deltaFallbackSnapshots += 1;
        }
        deltaState.seq = newSeq;
        deltaState.lastSnapshot = nextSnap;
      }
    }

    for (const [client, meta] of wsClientMetaMap.entries()) {
      if (
        meta.sessionKey !== sessionKey ||
        meta.cityId !== sessionCityId ||
        client.readyState !== WebSocket.OPEN
      ) {
        continue;
      }
      if (meta.protocol === 'snapshot') {
        if (legacyPayload) {
          realtimeMetrics.snapshotsSent += 1;
          sendPayloadSafely(client, legacyPayload);
        }
        continue;
      }

      if (
        sendFullFallbackToAll ||
        expectedBaseSeq === null ||
        meta.lastSeq !== expectedBaseSeq
      ) {
        if (!fullDeltaEnvelopePayload) {
          fullDeltaEnvelopePayload = JSON.stringify(
            buildSnapshotEnvelope({ snapshot: nextSnap, cityId: meta.cityId, seq: newSeq }),
          );
          realtimeMetrics.lastFullBytes = Buffer.byteLength(fullDeltaEnvelopePayload, 'utf8');
        }
        meta.lastSeq = newSeq;
        realtimeMetrics.snapshotsSent += 1;
        sendPayloadSafely(client, fullDeltaEnvelopePayload);
      } else if (deltaPayload) {
        meta.lastSeq = newSeq;
        realtimeMetrics.deltasSent += 1;
        realtimeMetrics.totalDeltaBytes += realtimeMetrics.lastDeltaBytes;
        realtimeMetrics.totalFullBaselineBytes += realtimeMetrics.lastFullBytes;
        sendPayloadSafely(client, deltaPayload);
      }
    }
  };

  wss.on('connection', (ws, req) => {
    if (wsSessionMap.size >= MAX_WS_CLIENTS) {
      ws.close(1013, 'Server at WebSocket capacity; retry shortly.');
      return;
    }

    const parsedUrl = new URL(req.url || '/ws/traffic', `http://${req.headers.host || 'localhost'}`);
    const cityParamRaw = parsedUrl.searchParams.get('cityId') ?? 'bhopal';
    const cityValidation = validateCityIdParam(cityParamRaw);
    const cityDef = cityValidation.ok ? CITY_REGISTRY.getCity(cityValidation.value) : null;
    if (!cityValidation.ok || !cityDef || !cityDef.metadata.isOperational) {
      ws.send(
        JSON.stringify({
          type: 'error',
          code: 'CITY_NOT_FOUND',
          error: `Unsupported or non-operational cityId "${cityParamRaw}".`,
        }),
      );
      ws.close(1008, 'Unknown or non-operational cityId.');
      return;
    }

    const protocolParam = parsedUrl.searchParams.get('protocol');
    const wsProtocol: 'snapshot' | 'delta' =
      protocolParam === 'delta' || protocolParam === WS_PROTOCOL_VERSION ? 'delta' : 'snapshot';

    const sandboxParam = parsedUrl.searchParams.get('sandboxId');
    const sessionKey = isValidSandboxId(sandboxParam)
      ? `sandbox:${sandboxParam.trim()}`
      : 'default';

    if (countSocketsForSession(sessionKey) >= MAX_WS_PER_SESSION) {
      ws.close(1013, 'Too many concurrent WebSocket connections for this session.');
      return;
    }

    if (sessionKey !== 'default') {
      getOrCreateSession(sessionKey);
    } else {
      defaultLastAccessMs = Date.now();
    }

    const clientMeta: WsClientMeta = {
      sessionKey,
      cityId: cityDef.cityId,
      protocol: wsProtocol,
      lastSeq: null,
    };
    wsSessionMap.set(ws, sessionKey);
    wsClientMetaMap.set(ws, clientMeta);
    wsAliveMap.set(ws, true);
    recordWsConnect(sessionKey);
    sendInitialSnapshotToClient(ws, clientMeta);

    ws.on('pong', () => {
      wsAliveMap.set(ws, true);
    });

    // Optional first-frame Firebase ID token authentication + delta resync control
    ws.on('message', async (raw) => {
      try {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        if (text.length > MAX_WS_PAYLOAD_BYTES) {
          ws.close(1009, 'Message too large.');
          return;
        }
        const msg = JSON.parse(text) as {
          type?: unknown;
          token?: unknown;
          cityId?: unknown;
          protocol?: unknown;
          lastSeq?: unknown;
          reason?: unknown;
        };
        if (msg && msg.type === 'subscribe') {
          const meta = wsClientMetaMap.get(ws);
          if (!meta) return;
          const requestedCityRaw =
            typeof msg.cityId === 'string' ? msg.cityId.trim() : meta.cityId;
          const cityCheck = validateCityIdParam(requestedCityRaw);
          const nextCity = cityCheck.ok ? CITY_REGISTRY.getCity(cityCheck.value) : null;
          if (!cityCheck.ok || !nextCity || !nextCity.metadata.isOperational) {
            sendPayloadSafely(
              ws,
              JSON.stringify({
                type: 'error',
                code: 'CITY_NOT_FOUND',
                error: `Unsupported or non-operational cityId "${requestedCityRaw}".`,
              }),
            );
            return;
          }
          const nextProtocol: 'snapshot' | 'delta' =
            msg.protocol === 'snapshot'
              ? 'snapshot'
              : msg.protocol === 'delta' || msg.protocol === WS_PROTOCOL_VERSION
                ? 'delta'
                : meta.protocol;
          meta.cityId = nextCity.cityId;
          meta.protocol = nextProtocol;
          meta.lastSeq = null;
          sendInitialSnapshotToClient(ws, meta);
          return;
        }
        if (msg && msg.type === 'request_resync') {
          const meta = wsClientMetaMap.get(ws);
          if (!meta) return;
          realtimeMetrics.resyncsRequested += 1;
          meta.lastSeq = null;
          sendInitialSnapshotToClient(ws, meta);
          return;
        }
        if (msg && msg.type === 'authenticate') {
          const token = typeof msg.token === 'string' ? msg.token.trim() : '';
          if (token.length < 50 || !JWT_PATTERN.test(token)) {
            sendPayloadSafely(
              ws,
              JSON.stringify({
                type: 'auth_result',
                authenticated: false,
                error: 'Malformed authentication token.',
              }),
            );
            return;
          }
          try {
            const decoded = await adminAuth.verifyIdToken(token);
            const userKey = `user:${decoded.uid}`;
            const previousKey = wsSessionMap.get(ws);
            if (
              previousKey !== userKey &&
              countSocketsForSession(userKey) >= MAX_WS_PER_SESSION
            ) {
              sendPayloadSafely(
                ws,
                JSON.stringify({
                  type: 'auth_result',
                  authenticated: false,
                  code: 'SESSION_CONNECTION_LIMIT',
                  error: 'Too many concurrent WebSocket connections for this authenticated user.',
                }),
              );
              ws.close(1013, 'Too many concurrent WebSocket connections for this session.');
              return;
            }
            getOrCreateSession(userKey);
            wsSessionMap.set(ws, userKey);
            const meta = wsClientMetaMap.get(ws);
            if (meta) {
              meta.sessionKey = userKey;
              meta.lastSeq = null;
            }
            sendPayloadSafely(
              ws,
              JSON.stringify({
                type: 'auth_result',
                authenticated: true,
                uid: decoded.uid,
              }),
            );
            if (meta) {
              sendInitialSnapshotToClient(ws, meta);
            }
          } catch (err: unknown) {
            const fbCode =
              typeof err === 'object' && err !== null && 'code' in err
                ? String((err as { code?: unknown }).code ?? '')
                : '';
            const mappedCode =
              fbCode === 'auth/id-token-expired'
                ? 'TOKEN_EXPIRED'
                : fbCode === 'auth/id-token-revoked'
                  ? 'TOKEN_REVOKED'
                  : 'TOKEN_INVALID';
            const mappedError =
              mappedCode === 'TOKEN_EXPIRED'
                ? 'Authentication token has expired.'
                : mappedCode === 'TOKEN_REVOKED'
                  ? 'Authentication token has been revoked.'
                  : 'Invalid or expired authentication token.';
            sendPayloadSafely(
              ws,
              JSON.stringify({
                type: 'auth_result',
                authenticated: false,
                code: mappedCode,
                error: mappedError,
              }),
            );
          }
        }
      } catch {
        sendPayloadSafely(
          ws,
          JSON.stringify({ type: 'error', error: 'Invalid WebSocket JSON payload.' }),
        );
      }
    });

    ws.on('error', (err: Error & { code?: string }) => {
      wsSessionMap.delete(ws);
      wsClientMetaMap.delete(ws);
      wsAliveMap.delete(ws);
      const isExpectedClientGuardError =
        err.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH' ||
        err.code === 'ECONNRESET' ||
        err.code === 'EPIPE' ||
        err.message === 'Max payload size exceeded';
      if (!isExpectedClientGuardError) {
        recordWsUnexpectedError();
        console.warn('WebSocket client error:', err.message);
      }
    });

    ws.on('close', () => {
      const closedKey = wsSessionMap.get(ws) ?? 'default';
      wsSessionMap.delete(ws);
      wsClientMetaMap.delete(ws);
      wsAliveMap.delete(ws);
      recordWsDisconnect(closedKey);
    });
  });

  // Periodic heartbeat to reap half-open/dead WebSocket connections
  const wsHeartbeatTimer = setInterval(() => {
    for (const [client, alive] of wsAliveMap.entries()) {
      if (!alive) {
        wsSessionMap.delete(client);
        wsClientMetaMap.delete(client);
        wsAliveMap.delete(client);
        client.terminate();
        continue;
      }
      wsAliveMap.set(client, false);
      try {
        client.ping();
      } catch {
        wsSessionMap.delete(client);
        wsClientMetaMap.delete(client);
        wsAliveMap.delete(client);
        client.terminate();
      }
    }
  }, WS_HEARTBEAT_INTERVAL_MS);

  let perfSampleTickCounter = 0;

  // Authoritative 1 Hz ticker advancing only active engines with subscribers or recent HTTP activity
  const simulationTicker = setInterval(() => {
    const tickStartNs = process.hrtime.bigint();
    const now = Date.now();
    const defaultActive =
      hasActiveSubscribers('default') || now - defaultLastAccessMs <= IDLE_TICK_PAUSE_MS;
    if (defaultReadEngine.running && defaultActive) {
      const steps = Math.max(1, Math.min(4, Math.round(defaultReadEngine.speedMultiplier)));
      for (let i = 0; i < steps; i++) defaultReadEngine.step(1);
      broadcastSessionSnapshot('default');
    }

    for (const [key, session] of sessions.entries()) {
      const hasSubs = hasActiveSubscribers(key);
      if (!hasSubs && now - session.lastAccessMs > SESSION_TTL_MS) {
        sessions.delete(key);
        deleteSessionDeltaStates(key);
        continue;
      }
      const isRecentlyActive = hasSubs || now - session.lastAccessMs <= IDLE_TICK_PAUSE_MS;
      if (session.engine.running && isRecentlyActive) {
        const steps = Math.max(1, Math.min(4, Math.round(session.engine.speedMultiplier)));
        for (let i = 0; i < steps; i++) session.engine.step(1);
        broadcastSessionSnapshot(key);
      }
    }
    const tickDurationMs = Number(process.hrtime.bigint() - tickStartNs) / 1_000_000;
    recordSimulationTickDuration(tickDurationMs);
    perfSampleTickCounter++;
    if (perfSampleTickCounter % 5 === 0) {
      capturePerformanceSample(wsSessionMap.size);
    }
  }, 1000);

  // Hydrate persisted alert thresholds on startup (non-blocking)
  void getLatestAlertThresholdConfig().then((cfg) => {
    if (cfg) {
      setAlertThresholds({
        maxDbLatencyMs: cfg.maxDbLatencyMs,
        maxWsDisconnectsPerMinute: cfg.maxWsDisconnectsPerMinute,
        maxStaleTelemetryRatioPct: cfg.maxStaleTelemetryRatioPct,
        maxPredictionMae: cfg.maxPredictionMae,
        maxSimTickDurationMs: cfg.maxSimTickDurationMs,
        maxApiErrorRatePct: cfg.maxApiErrorRatePct,
        cvErrorTriggerCount: cfg.cvErrorTriggerCount,
      });
    }
  });

  // --- Health & Read-Only Network APIs ---

  app.get('/api/health', async (req, res) => {
    const dbConfigured = Boolean(
      process.env['DATABASE_URL'] ||
        (process.env['SQL_HOST'] && process.env['SQL_DB_NAME']),
    );
    let databaseStatus: HealthStatus['databaseStatus'] = dbConfigured
      ? 'configured'
      : 'unconfigured';
    let databaseLatencyMs: number | null = null;
    let databaseError: string | null = null;

    if (req.query['probe'] === 'db' && dbConfigured) {
      const t0 = performance.now();
      const ok = await probeDatabaseConnectivity();
      databaseLatencyMs = Math.round((performance.now() - t0) * 10) / 10;
      databaseStatus = ok ? 'connected' : 'error';
      if (!ok) {
        databaseError = 'PostgreSQL connectivity probe failed.';
      }
    }

    const mem = process.memoryUsage();
    const health: HealthStatus = {
      status: databaseStatus === 'error' ? 'degraded' : 'ok',
      service: 'urbanflow-command-api',
      runtime: 'node-express-tsx + fastapi-reference',
      timestampIso: new Date().toISOString(),
      simulationRunning: defaultReadEngine.running,
      simulationTick: defaultReadEngine.tick,
      databaseConfigured: dbConfigured,
      databaseStatus,
      databaseProvider: 'Cloud SQL PostgreSQL (Drizzle ORM)',
      databaseLatencyMs,
      databaseError,
      schemaTableCount: 27,
      firebaseConfigured: Boolean(FIREBASE_PROJECT_ID),
      firebaseProjectId: FIREBASE_PROJECT_ID || null,
      websocketPath: '/ws/traffic',
      pythonFastApiReferencePath: 'backend/app/main.py',
      uptimeSeconds: Math.round(process.uptime()),
      activeSandboxSessions: sessions.size,
      activeWsClients: wsSessionMap.size,
      memoryRssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
    };
    res.json(health);
  });

  app.get('/api/network', (_req, res) => {
    res.json({
      network: BHOPAL_NETWORK,
      modules: URBANFLOW_MODULE_STATUS,
    });
  });

  app.get('/api/simulation/state', (req, res) => {
    const eng = resolveReadEngine(req);
    res.json(eng.getSnapshot());
  });

  // --- Phase 12D: Backward-Compatible Read-Only City-Scoped API Foundation ---

  const resolveOperationalCityLookup = (rawCityId: unknown, res: express.Response) => {
    const parsedId = validateCityIdParam(rawCityId);
    if (!parsedId.ok) {
      res.status(400).json({ error: parsedId.error });
      return null;
    }
    const lookup = CITY_REGISTRY.getLookup(parsedId.value);
    if (!lookup || !lookup.city.metadata.isOperational) {
      res.status(404).json({
        error: `City "${parsedId.value}" is not registered as an operational UrbanFlow city.`,
        availableCities: CITY_REGISTRY.listCities().map((c) => c.cityId),
      });
      return null;
    }
    return lookup;
  };

  app.get('/api/v1/cities', (_req, res) => {
    res.json({
      defaultCityId: CITY_REGISTRY.getDefaultCity().cityId,
      cities: CITY_REGISTRY.listCitySummaries(),
    });
  });

  app.get('/api/v1/cities/:cityId', (req, res) => {
    const lookup = resolveOperationalCityLookup(req.params.cityId, res);
    if (!lookup) return;
    res.json({
      city: toCitySummaryDto(lookup.city),
      modules: URBANFLOW_MODULE_STATUS,
      realtime: {
        websocketPath: `/ws/traffic?cityId=${lookup.city.cityId}&protocol=delta`,
        supportedProtocols: ['snapshot', WS_PROTOCOL_VERSION],
      },
    });
  });

  app.get('/api/v1/cities/:cityId/network', (req, res) => {
    const lookup = resolveOperationalCityLookup(req.params.cityId, res);
    if (!lookup) return;
    res.json({
      cityId: lookup.city.cityId,
      network: {
        city: lookup.city.displayName,
        center: [lookup.city.center[0], lookup.city.center[1]],
        defaultZoom: lookup.city.defaultZoom,
        dataSource: lookup.city.metadata.dataSource,
        intersections: lookup.city.intersections,
        segments: lookup.city.segments,
      },
      corridors: lookup.city.corridors,
      zones: lookup.city.zones,
      modules: URBANFLOW_MODULE_STATUS,
      metadata: lookup.city.metadata,
    });
  });

  app.get('/api/v1/cities/:cityId/corridors', (req, res) => {
    const lookup = resolveOperationalCityLookup(req.params.cityId, res);
    if (!lookup) return;
    res.json({
      cityId: lookup.city.cityId,
      count: lookup.city.corridors.length,
      corridors: lookup.city.corridors,
    });
  });

  app.get('/api/v1/cities/:cityId/zones', (req, res) => {
    const lookup = resolveOperationalCityLookup(req.params.cityId, res);
    if (!lookup) return;
    res.json({
      cityId: lookup.city.cityId,
      count: lookup.city.zones.length,
      zones: lookup.city.zones,
    });
  });

  app.get('/api/v1/cities/:cityId/simulation/state', (req, res) => {
    const lookup = resolveOperationalCityLookup(req.params.cityId, res);
    if (!lookup) return;
    const eng = resolveReadEngine(req);
    res.json({
      cityId: lookup.city.cityId,
      ...eng.getSnapshot(),
    });
  });

  app.post('/api/v1/cities/:cityId/routes/compute', (req, res) => {
    const lookup = resolveOperationalCityLookup(req.params.cityId, res);
    if (!lookup) return;
    const parsed = validateRoutePayloadForCity(req.body, lookup);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const eng = resolveReadEngine(req);
    const snap = eng.getSnapshot();
    const closuresMap = new Map<string, ActiveClosureInfo>(
      snap.activeClosures.map((c) => [c.segmentId, c]),
    );
    const route = computeRoute({
      graph: {
        city: lookup.city.displayName,
        center: [lookup.city.center[0], lookup.city.center[1]],
        defaultZoom: lookup.city.defaultZoom,
        dataSource: lookup.city.metadata.dataSource,
        intersections: [...lookup.city.intersections],
        segments: [...lookup.city.segments],
      },
      originId: parsed.value.originId,
      destinationId: parsed.value.destinationId,
      algorithm: parsed.value.algorithm,
      segmentMetrics: snap.segmentMetrics,
      closedSegmentIds: new Set(snap.closedSegmentIds),
      closuresBySegment: closuresMap,
      signals: snap.signals,
    });
    res.json({
      cityId: lookup.city.cityId,
      ...route,
    });
  });

  app.get('/api/v1/cities/:cityId/realtime/metrics', (req, res) => {
    const lookup = resolveOperationalCityLookup(req.params.cityId, res);
    if (!lookup) return;
    const avgBandwidthSavingsPct =
      realtimeMetrics.totalFullBaselineBytes > 0
        ? Math.round(
            (1 - realtimeMetrics.totalDeltaBytes / realtimeMetrics.totalFullBaselineBytes) * 1000,
          ) / 10
        : 0;
    res.json({
      cityId: lookup.city.cityId,
      ...realtimeMetrics,
      avgBandwidthSavingsPct,
    });
  });

  // --- Session-Isolated / Auth-Protected Simulation Write APIs ---

  app.post('/api/simulation/control', async (req, res) => {
    const session = await resolveWriteSession(req);
    if (!session) {
      res.status(401).json({
        error: 'Unauthorized: Valid operator token or isolated sandbox session ID is required.',
      });
      return;
    }

    const parsed = validateSimulationControlPayload(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const body = parsed.value;
    if (body.running !== undefined) session.engine.running = body.running;
    if (body.speedMultiplier !== undefined) session.engine.speedMultiplier = body.speedMultiplier;
    if (body.demandMultiplier !== undefined) session.engine.demandMultiplier = body.demandMultiplier;
    if (body.networkControlMode !== undefined) {
      session.engine.setControlMode(body.networkControlMode);
    }
    if (body.spillbackGuardEnabled !== undefined) {
      session.engine.setSpillbackGuard(body.spillbackGuardEnabled);
    }
    if (body.action === 'step') session.engine.step(1);
    if (body.action === 'reset') session.engine.reset(body.seed ?? 202604);

    const snap = session.engine.getSnapshot();
    broadcastSessionSnapshot(session.key);
    res.json(snap);
  });

  app.post('/api/simulation/signals/override', async (req, res) => {
    const session = await resolveWriteSession(req);
    if (!session) {
      res.status(401).json({
        error: 'Unauthorized: Valid operator token or isolated sandbox session ID is required.',
      });
      return;
    }

    const parsed = validateSignalOverridePayload(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    try {
      session.engine.applyIntersectionOverride(parsed.value);
      const snap = session.engine.getSnapshot();
      broadcastSessionSnapshot(session.key);
      res.json(snap);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : 'Invalid signal override.',
      });
    }
  });

  app.post('/api/simulation/closures', async (req, res) => {
    const session = await resolveWriteSession(req);
    if (!session) {
      res.status(401).json({
        error: 'Unauthorized: Valid operator token or isolated sandbox session ID is required.',
      });
      return;
    }

    const parsed = validateRoadClosurePayload(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const { segmentId, reason, severity, active } = parsed.value;
    if (!active) {
      session.closures.delete(segmentId);
    } else {
      session.closures.set(segmentId, {
        id: session.closureSeq++,
        segmentId,
        reason,
        severity,
        active: true,
        createdAt: new Date().toISOString(),
      });
    }

    const closureInfos: ActiveClosureInfo[] = Array.from(session.closures.values()).map((c) => ({
      segmentId: c.segmentId,
      reason: c.reason,
      severity: c.severity,
    }));
    session.engine.setClosedSegments(closureInfos);

    const snap = session.engine.getSnapshot();
    broadcastSessionSnapshot(session.key);
    res.json({
      closures: Array.from(session.closures.values()),
      snapshot: snap,
    });
  });

  app.post('/api/simulation/emergency/dispatch', async (req, res) => {
    const session = await resolveWriteSession(req);
    if (!session) {
      res.status(401).json({
        error: 'Unauthorized: Valid operator token or isolated sandbox session ID is required.',
      });
      return;
    }

    const parsed = validateEmergencyDispatchPayload(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const corridor = session.engine.dispatchEmergency(parsed.value);
    if (!corridor) {
      res.status(422).json({
        error: 'No reachable route between selected intersections (check active road closures).',
      });
      return;
    }

    broadcastSessionSnapshot(session.key);
    res.json({ corridor, snapshot: session.engine.getSnapshot() });
  });

  app.delete('/api/simulation/emergency/:id', async (req, res) => {
    const session = await resolveWriteSession(req);
    if (!session) {
      res.status(401).json({
        error: 'Unauthorized: Valid operator token or isolated sandbox session ID is required.',
      });
      return;
    }

    const emergencyId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    if (!EMERGENCY_ID_PATTERN.test(emergencyId)) {
      res.status(400).json({ error: 'Invalid emergency corridor ID format.' });
      return;
    }

    session.engine.clearEmergency(emergencyId);
    broadcastSessionSnapshot(session.key);
    res.json({ snapshot: session.engine.getSnapshot() });
  });

  // --- Stateless Routing & Deterministic Benchmarking ---

  app.post('/api/routes/compute', (req, res) => {
    const parsed = validateRoutePayload(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const eng = resolveReadEngine(req);
    const snap = eng.getSnapshot();
    const closuresMap = new Map<string, ActiveClosureInfo>(
      snap.activeClosures.map((c) => [c.segmentId, c]),
    );
    const route = computeRoute({
      originId: parsed.value.originId,
      destinationId: parsed.value.destinationId,
      algorithm: parsed.value.algorithm,
      segmentMetrics: snap.segmentMetrics,
      signals: snap.signals,
      closuresBySegment: closuresMap,
      trafficStates: snap.predictiveControl?.trafficStates,
    });
    res.json(route);
  });

  app.post('/api/benchmarks/run', (req, res) => {
    const parsed = validateBenchmarkRunRequest(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const result = runFixedVsAdaptiveBenchmark(parsed.value);
    res.json(result);
  });

  app.post('/api/benchmarks/camera-control', (req, res) => {
    const parsed = validateCameraBenchmarkRequest(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const result = runCameraVsSimAdaptiveBenchmark(parsed.value);
    res.json(result);
  });

  // --- Computer Vision Lightweight Telemetry Ingestion & Failure Fallback (Isolated from Video Decoding) ---

  app.post('/api/cv/telemetry', async (req, res) => {
    const session = await resolveWriteSession(req);
    if (!session) {
      res.status(401).json({
        error: 'Authentication or a valid X-UrbanFlow-Sandbox-Id header is required to ingest CV telemetry.',
      });
      return;
    }

    const parsed = validateCvIntersectionTelemetryPayload(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const ingestion = session.engine.ingestCameraTelemetry(parsed.value);
    const snap = session.engine.getSnapshot();
    broadcastSessionSnapshot(session.key);

    if (!ingestion.accepted) {
      res.status(422).json({
        error: ingestion.message,
        reason: ingestion.reason,
        ingestion,
        snapshot: snap,
      });
      return;
    }

    res.json({
      ingested: parsed.value,
      ingestion,
      snapshot: snap,
    });
  });

  app.post('/api/cv/telemetry/failure', async (req, res) => {
    const session = await resolveWriteSession(req);
    if (!session) {
      res.status(401).json({
        error: 'Authentication or a valid X-UrbanFlow-Sandbox-Id header is required to report camera status.',
      });
      return;
    }

    const parsed = validateCameraFailurePayload(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const ingestion = session.engine.reportCameraFailure(parsed.value);
    const snap = session.engine.getSnapshot();
    broadcastSessionSnapshot(session.key);
    res.json({
      ingestion,
      snapshot: snap,
    });
  });

  // --- Authenticated & Ownership-Scoped Cloud SQL PostgreSQL Persistence APIs ---

  app.get('/api/db/state', requireAuth, async (req: AuthRequest, res) => {
    try {
      const actor = await getOrCreateUser(
        req.user!.uid,
        req.user!.email ?? '',
        req.user!.name,
      );

      const [
        closures,
        overrides,
        dispatches,
        benchmarks,
        cameras,
        cvSessions,
        parameterConfigs,
        optimizationExperiments,
        predictionEvaluations,
        decisionExplanations,
        coordinationPlans,
        corridorOptimizations,
        networkSnapshots,
        emergencyCorridorPlans,
        networkExperiments,
        trafficDatasets,
        calibrationExperiments,
        shadowModeRecords,
      ] = await Promise.all([
        listRoadClosures(actor),
        listSignalOverrides(actor),
        listEmergencyDispatches(actor, 20),
        listBenchmarkRuns(actor, 20),
        listCameraSources(actor),
        listCvAnalysisSessions(actor, 20),
        listParameterConfigs(actor, 30),
        listOptimizationExperiments(actor, 20),
        listPredictionEvaluations(actor, 30),
        listSignalDecisionExplanations(actor, 30),
        listCoordinationPlans(actor, 20),
        listCorridorOptimizations(actor, 25),
        listNetworkStateSnapshots(actor, 25),
        listEmergencyCorridorPlans(actor, 20),
        listNetworkOptimizationExperiments(actor, 20),
        listTrafficDatasets(actor, 25),
        listCalibrationExperiments(actor, 25),
        listShadowModeRecords(actor, 50),
      ]);

      // Hydrate the caller's isolated sandbox session (if header present) from their authoritative DB state
      const sandboxHeader = req.headers['x-urbanflow-sandbox-id'];
      if (isValidSandboxId(sandboxHeader)) {
        const session = getOrCreateSession(`sandbox:${sandboxHeader.trim()}`);
        session.closures.clear();
        for (const c of closures) {
          session.closures.set(c.segmentId, {
            id: c.id,
            segmentId: c.segmentId,
            reason: c.reason,
            severity: c.severity === 'partial' ? 'partial' : 'full',
            active: c.active,
            createdAt: c.createdAt.toISOString(),
          });
        }
        session.engine.setClosedSegments(
          closures.map((c) => ({
            segmentId: c.segmentId,
            reason: c.reason,
            severity: c.severity === 'partial' ? 'partial' : 'full',
          })),
        );
        for (const ov of overrides) {
          if (
            ov.greenNsSeconds >= 15 &&
            ov.greenNsSeconds <= 55 &&
            ov.greenEwSeconds >= 15 &&
            ov.greenEwSeconds <= 55
          ) {
            session.engine.applyIntersectionOverride({
              intersectionId: ov.intersectionId,
              controlMode: ov.controlMode as SignalControlMode,
              greenNsSeconds: ov.greenNsSeconds,
              greenEwSeconds: ov.greenEwSeconds,
              spillbackGuard: ov.spillbackGuard,
            });
          }
        }
        const activeConfig = parameterConfigs.find((cfg) => cfg.isActive);
        if (activeConfig) {
          session.engine.setControllerParameters(
            activeConfig.parameters as unknown as Partial<ControllerParameters>,
            activeConfig.versionLabel,
          );
        }
        const activeCalibration = calibrationExperiments.find((cal) => cal.isActive);
        if (
          activeCalibration &&
          (!activeConfig || activeCalibration.createdAt.getTime() >= activeConfig.createdAt.getTime())
        ) {
          const calParams = activeCalibration.calibratedParameters as {
            controllerParameters?: Partial<ControllerParameters>;
          };
          if (calParams?.controllerParameters) {
            session.engine.setControllerParameters(
              calParams.controllerParameters,
              activeCalibration.configVersion,
            );
          }
        }
        broadcastSessionSnapshot(session.key);
      }

      res.json({
        dataSource: 'PERSISTED_DB',
        role: actor.role,
        closures,
        overrides,
        dispatches,
        benchmarks,
        cameras,
        cvSessions,
        parameterConfigs,
        optimizationExperiments,
        predictionEvaluations,
        decisionExplanations,
        coordinationPlans,
        corridorOptimizations,
        networkSnapshots,
        emergencyCorridorPlans,
        networkExperiments,
        trafficDatasets,
        calibrationExperiments,
        shadowModeRecords,
      });
    } catch (error: unknown) {
      console.error('Failed to load persisted state:', error);
      res.status(500).json({ error: 'Failed to load persisted state.' });
    }
  });

  app.post('/api/db/closures', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validateRoadClosurePayload({ ...req.body, active: true });
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }

      const actor = await getOrCreateUser(
        req.user!.uid,
        req.user!.email ?? '',
        req.user!.name,
      );
      const saved = await createRoadClosure(
        actor,
        parsed.value.segmentId,
        parsed.value.reason,
        parsed.value.severity,
      );

      res.status(201).json({ closure: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to create road closure:', error);
      res.status(500).json({ error: 'Failed to save road closure.' });
    }
  });

  app.delete('/api/db/closures/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const closureId = Number(req.params.id);
      if (!Number.isInteger(closureId) || closureId <= 0) {
        res.status(400).json({ error: 'Invalid closure ID.' });
        return;
      }

      const actor = await getOrCreateUser(
        req.user!.uid,
        req.user!.email ?? '',
        req.user!.name,
      );
      const updated = await deactivateRoadClosure(closureId, actor);
      if (!updated) {
        res.status(403).json({
          error: 'Forbidden: Road closure not found or owned by another operator.',
        });
        return;
      }

      res.json({ closure: updated, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete road closure:', error);
      res.status(500).json({ error: 'Failed to remove road closure.' });
    }
  });

  app.post('/api/db/signals', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validateSignalOverridePayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }

      const actor = await getOrCreateUser(
        req.user!.uid,
        req.user!.email ?? '',
        req.user!.name,
      );
      const saved = await upsertSignalOverride(actor, parsed.value);
      res.json({ override: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to save signal override:', error);
      res.status(500).json({ error: 'Failed to save signal override.' });
    }
  });

  app.delete('/api/db/signals/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const overrideId = Number(req.params.id);
      if (!Number.isInteger(overrideId) || overrideId <= 0) {
        res.status(400).json({ error: 'Invalid signal override ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteSignalOverride(overrideId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Signal override not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete signal override:', error);
      res.status(500).json({ error: 'Failed to delete signal override.' });
    }
  });

  app.post('/api/db/emergencies', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validateEmergencyDispatchPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const rawRoute = Array.isArray(req.body?.routeIntersectionIds)
        ? req.body.routeIntersectionIds
        : [];
      if (
        rawRoute.length > 32 ||
        !rawRoute.every((x: unknown): x is string => typeof x === 'string' && INTERSECTION_BY_ID.has(x))
      ) {
        res.status(400).json({
          error: 'routeIntersectionIds must contain up to 32 valid Bhopal intersection IDs.',
        });
        return;
      }
      const eta = Number(req.body?.estimatedEtaSeconds);
      if (!Number.isFinite(eta) || eta < 0 || eta > 86400) {
        res.status(400).json({ error: 'estimatedEtaSeconds must be between 0 and 86400.' });
        return;
      }

      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createEmergencyDispatch(actor, {
        ...parsed.value,
        routeIntersectionIds: rawRoute,
        estimatedEtaSeconds: eta,
      });
      res.status(201).json({ dispatch: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to persist emergency dispatch:', error);
      res.status(500).json({ error: 'Failed to save emergency dispatch.' });
    }
  });

  app.patch('/api/db/emergencies/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const dispatchId = Number(req.params.id);
      const status = req.body?.status;
      if (!Number.isInteger(dispatchId) || dispatchId <= 0) {
        res.status(400).json({ error: 'Invalid dispatch ID.' });
        return;
      }
      if (status !== 'active' && status !== 'completed' && status !== 'cancelled') {
        res.status(400).json({ error: 'Invalid status.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const updated = await updateEmergencyDispatchStatus(dispatchId, actor, status);
      if (!updated) {
        res.status(403).json({
          error: 'Forbidden: Emergency dispatch not found or owned by another operator.',
        });
        return;
      }
      res.json({ dispatch: updated, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to update emergency dispatch:', error);
      res.status(500).json({ error: 'Failed to update emergency dispatch.' });
    }
  });

  app.post('/api/db/benchmarks', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validatePersistBenchmarkPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createBenchmarkRun(actor, parsed.value);
      res.status(201).json({ benchmark: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to persist benchmark run:', error);
      res.status(500).json({ error: 'Failed to save benchmark run.' });
    }
  });

  app.delete('/api/db/benchmarks/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const benchmarkId = Number(req.params.id);
      if (!Number.isInteger(benchmarkId) || benchmarkId <= 0) {
        res.status(400).json({ error: 'Invalid benchmark ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteBenchmarkRun(benchmarkId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Benchmark run not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete benchmark run:', error);
      res.status(500).json({ error: 'Failed to delete benchmark run.' });
    }
  });

  app.post('/api/db/cameras', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validateCameraSourcePayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createCameraSource(actor, parsed.value);
      res.status(201).json({ camera: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to persist camera source:', error);
      res.status(500).json({ error: 'Failed to save camera source.' });
    }
  });

  app.delete('/api/db/cameras/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const cameraId = Number(req.params.id);
      if (!Number.isInteger(cameraId) || cameraId <= 0) {
        res.status(400).json({ error: 'Invalid camera ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteCameraSource(cameraId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Camera source not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete camera source:', error);
      res.status(500).json({ error: 'Failed to delete camera source.' });
    }
  });

  app.get('/api/db/cv-sessions', requireAuth, async (req: AuthRequest, res) => {
    try {
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const sessionsList = await listCvAnalysisSessions(actor, 20);
      res.json({ cvSessions: sessionsList, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to load CV analysis sessions:', error);
      res.status(500).json({ error: 'Failed to load CV analysis sessions.' });
    }
  });

  app.post('/api/db/cv-sessions', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validateCvSessionSummaryPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createCvAnalysisSession(actor, parsed.value);
      res.status(201).json({ cvSession: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to persist CV analysis session:', error);
      res.status(500).json({ error: 'Failed to save CV analysis summary.' });
    }
  });

  app.delete('/api/db/cv-sessions/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const sessionId = Number(req.params.id);
      if (!Number.isInteger(sessionId) || sessionId <= 0) {
        res.status(400).json({ error: 'Invalid CV session ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteCvAnalysisSession(sessionId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: CV analysis session not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete CV analysis session:', error);
      res.status(500).json({ error: 'Failed to delete CV analysis session.' });
    }
  });

  // --- Module 6: Explainable AI, Controlled Parameter Optimization & 4-Way Benchmarking APIs ---

  app.get('/api/explainability/live', (req, res) => {
    const engine = resolveReadEngine(req);
    res.json({
      explainableAi: engine.getExplainableAiSnapshot(),
      safetyAudit: engine.getSafetyAudit(),
    });
  });

  app.post('/api/simulation/parameters', async (req, res) => {
    const session = await resolveWriteSession(req);
    if (!session) {
      res.status(401).json({
        error: 'Authentication or a valid X-UrbanFlow-Sandbox-Id header is required to tune simulation parameters.',
      });
      return;
    }

    if (req.body && req.body.reset === true) {
      const resetRes = session.engine.resetControllerParameters();
      const snapshot = session.engine.getSnapshot();
      broadcastSessionSnapshot(session.key);
      res.json({ ...resetRes, snapshot });
      return;
    }

    const parsed = validateControllerParametersPayload(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const applied = session.engine.setControllerParameters(
      parsed.value.parameters,
      parsed.value.versionLabel,
    );
    const snapshot = session.engine.getSnapshot();
    broadcastSessionSnapshot(session.key);
    res.json({ ...applied, snapshot });
  });

  app.post('/api/optimization/run', (req, res) => {
    const parsed = validateOptimizationRunRequest(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const result = runControlledParameterOptimization(parsed.value);
    res.json(result);
  });

  app.post('/api/benchmarks/four-way', (req, res) => {
    const parsed = validateFourWayBenchmarkRequest(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const result = runFourWayTrafficBenchmark(parsed.value);
    res.json(result);
  });

  // --- Module 6: Authenticated & Ownership-Scoped Cloud SQL PostgreSQL Persistence ---

  app.post('/api/db/parameter-configs', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validatePersistParameterConfigPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createParameterConfig(actor, parsed.value);

      if (parsed.value.activate) {
        const sandboxHeader = req.headers['x-urbanflow-sandbox-id'];
        if (isValidSandboxId(sandboxHeader)) {
          const session = getOrCreateSession(`sandbox:${sandboxHeader.trim()}`);
          session.engine.setControllerParameters(parsed.value.parameters, parsed.value.versionLabel);
          broadcastSessionSnapshot(session.key);
        }
      }

      res.status(201).json({ config: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to save parameter config:', error);
      res.status(500).json({ error: 'Failed to save parameter configuration.' });
    }
  });

  app.post('/api/db/parameter-configs/:id/activate', requireAuth, async (req: AuthRequest, res) => {
    try {
      const configId = Number(req.params.id);
      if (!Number.isInteger(configId) || configId <= 0) {
        res.status(400).json({ error: 'Invalid parameter config ID.' });
        return;
      }
      const isRollback = Boolean(req.body?.rollback);
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const activated = await activateOrRollbackParameterConfig(configId, actor, isRollback);
      if (!activated) {
        res.status(403).json({
          error: 'Forbidden: Parameter configuration not found or owned by another operator.',
        });
        return;
      }

      const sandboxHeader = req.headers['x-urbanflow-sandbox-id'];
      if (isValidSandboxId(sandboxHeader)) {
        const session = getOrCreateSession(`sandbox:${sandboxHeader.trim()}`);
        session.engine.setControllerParameters(
          activated.parameters as unknown as Partial<ControllerParameters>,
          activated.versionLabel,
        );
        broadcastSessionSnapshot(session.key);
      }

      res.json({ config: activated, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to activate/rollback parameter config:', error);
      res.status(500).json({ error: 'Failed to activate parameter configuration.' });
    }
  });

  app.delete('/api/db/parameter-configs/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const configId = Number(req.params.id);
      if (!Number.isInteger(configId) || configId <= 0) {
        res.status(400).json({ error: 'Invalid parameter config ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteParameterConfig(configId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Parameter configuration not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete parameter config:', error);
      res.status(500).json({ error: 'Failed to delete parameter configuration.' });
    }
  });

  app.post('/api/db/optimization-experiments', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validatePersistOptimizationExperimentPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createOptimizationExperiment(actor, parsed.value);
      res.status(201).json({ experiment: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to persist optimization experiment:', error);
      res.status(500).json({ error: 'Failed to save optimization experiment.' });
    }
  });

  app.delete('/api/db/optimization-experiments/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const experimentId = Number(req.params.id);
      if (!Number.isInteger(experimentId) || experimentId <= 0) {
        res.status(400).json({ error: 'Invalid experiment ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteOptimizationExperiment(experimentId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Optimization experiment not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete optimization experiment:', error);
      res.status(500).json({ error: 'Failed to delete optimization experiment.' });
    }
  });

  app.post('/api/db/prediction-evaluations', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validatePersistPredictionEvaluationPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createPredictionEvaluation(actor, parsed.value);
      res.status(201).json({ evaluation: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to persist prediction evaluation:', error);
      res.status(500).json({ error: 'Failed to save prediction evaluation.' });
    }
  });

  app.delete('/api/db/prediction-evaluations/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const evaluationId = Number(req.params.id);
      if (!Number.isInteger(evaluationId) || evaluationId <= 0) {
        res.status(400).json({ error: 'Invalid prediction evaluation ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deletePredictionEvaluation(evaluationId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Prediction evaluation not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete prediction evaluation:', error);
      res.status(500).json({ error: 'Failed to delete prediction evaluation.' });
    }
  });

  app.post('/api/db/decision-explanations', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validatePersistSignalDecisionExplanationPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createSignalDecisionExplanation(actor, parsed.value);
      res.status(201).json({ explanation: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to persist decision explanation:', error);
      res.status(500).json({ error: 'Failed to save signal decision explanation.' });
    }
  });

  app.delete('/api/db/decision-explanations/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const explanationId = Number(req.params.id);
      if (!Number.isInteger(explanationId) || explanationId <= 0) {
        res.status(400).json({ error: 'Invalid decision explanation ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteSignalDecisionExplanation(explanationId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Signal decision explanation not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete decision explanation:', error);
      res.status(500).json({ error: 'Failed to delete signal decision explanation.' });
    }
  });

  // --- Module 7: Multi-Intersection Cooperative Intelligence & City-Wide Coordination APIs ---

  app.get('/api/coordination/live', (req, res) => {
    const engine = resolveReadEngine(req);
    res.json({
      cityWideCoordination: engine.getCityWideCoordinationSnapshot(),
      safetyAudit: engine.getSafetyAudit(),
    });
  });

  app.post('/api/coordination/mode', async (req, res) => {
    const session = await resolveWriteSession(req);
    if (!session) {
      res.status(401).json({
        error: 'Authentication or a valid X-UrbanFlow-Sandbox-Id header is required.',
      });
      return;
    }
    const parsed = validateCoordinationModePayload(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    session.engine.setCooperativeCoordinationEnabled(parsed.value.cooperativeModeEnabled);
    if (parsed.value.cooperativeModeEnabled && session.engine.networkControlMode === 'adaptive') {
      session.engine.setControlMode('coordinated');
    }
    const snapshot = session.engine.getSnapshot();
    broadcastSessionSnapshot(session.key);
    res.json({
      cooperativeModeEnabled: session.engine.isCooperativeCoordinationEnabled(),
      snapshot,
    });
  });

  app.post('/api/coordination/fault', async (req, res) => {
    const session = await resolveWriteSession(req);
    if (!session) {
      res.status(401).json({
        error: 'Authentication or a valid X-UrbanFlow-Sandbox-Id header is required.',
      });
      return;
    }
    const parsed = validateNeighborFaultPayload(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    if (parsed.value.action === 'clear') {
      session.engine.clearNeighborFaults(parsed.value.intersectionId);
    } else {
      session.engine.injectNeighborFault({
        intersectionId: parsed.value.intersectionId!,
        status: parsed.value.status!,
        ageSec: parsed.value.ageSec!,
        reason: parsed.value.reason!,
      });
    }
    const snapshot = session.engine.getSnapshot();
    broadcastSessionSnapshot(session.key);
    res.json({ snapshot });
  });

  app.post('/api/routes/balanced', (req, res) => {
    const parsed = validateRoutePayload(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const engine = resolveReadEngine(req);
    const plan = engine.getBalancedRoutes(parsed.value);
    res.json(plan);
  });

  app.post('/api/benchmarks/network', (req, res) => {
    const parsed = validateNetworkBenchmarkRequest(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const result = runNetworkWideOptimizationBenchmark(parsed.value);
    res.json(result);
  });

  // --- Module 7: Authenticated & Ownership-Scoped Cloud SQL PostgreSQL Persistence ---

  app.post('/api/db/coordination-plans', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validatePersistCoordinationPlanPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createCoordinationPlan(actor, parsed.value);
      res.status(201).json({ plan: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to persist coordination plan:', error);
      res.status(500).json({ error: 'Failed to save coordination plan.' });
    }
  });

  app.delete('/api/db/coordination-plans/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const planId = Number(req.params.id);
      if (!Number.isInteger(planId) || planId <= 0) {
        res.status(400).json({ error: 'Invalid coordination plan ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteCoordinationPlan(planId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Coordination plan not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete coordination plan:', error);
      res.status(500).json({ error: 'Failed to delete coordination plan.' });
    }
  });

  app.post('/api/db/corridor-optimizations', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validatePersistCorridorOptimizationPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createCorridorOptimization(actor, parsed.value);
      res.status(201).json({ optimization: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to persist corridor optimization:', error);
      res.status(500).json({ error: 'Failed to save corridor optimization.' });
    }
  });

  app.delete('/api/db/corridor-optimizations/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const recordId = Number(req.params.id);
      if (!Number.isInteger(recordId) || recordId <= 0) {
        res.status(400).json({ error: 'Invalid corridor optimization ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteCorridorOptimization(recordId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Corridor optimization not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete corridor optimization:', error);
      res.status(500).json({ error: 'Failed to delete corridor optimization.' });
    }
  });

  app.post('/api/db/network-snapshots', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validatePersistNetworkSnapshotPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createNetworkStateSnapshot(actor, parsed.value);
      res.status(201).json({ snapshotRecord: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to persist network snapshot:', error);
      res.status(500).json({ error: 'Failed to save network state snapshot.' });
    }
  });

  app.delete('/api/db/network-snapshots/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const snapshotId = Number(req.params.id);
      if (!Number.isInteger(snapshotId) || snapshotId <= 0) {
        res.status(400).json({ error: 'Invalid network snapshot ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteNetworkStateSnapshot(snapshotId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Network snapshot not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete network snapshot:', error);
      res.status(500).json({ error: 'Failed to delete network snapshot.' });
    }
  });

  app.post('/api/db/emergency-corridor-plans', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validatePersistEmergencyCorridorPlanPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createEmergencyCorridorPlan(actor, parsed.value);
      res.status(201).json({ emergencyPlan: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to persist emergency corridor plan:', error);
      res.status(500).json({ error: 'Failed to save emergency corridor plan.' });
    }
  });

  app.delete('/api/db/emergency-corridor-plans/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const planId = Number(req.params.id);
      if (!Number.isInteger(planId) || planId <= 0) {
        res.status(400).json({ error: 'Invalid emergency corridor plan ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteEmergencyCorridorPlan(planId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Emergency corridor plan not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete emergency corridor plan:', error);
      res.status(500).json({ error: 'Failed to delete emergency corridor plan.' });
    }
  });

  app.post('/api/db/network-experiments', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validatePersistNetworkExperimentPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createNetworkOptimizationExperiment(actor, parsed.value);
      res.status(201).json({ experiment: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to persist network experiment:', error);
      res.status(500).json({ error: 'Failed to save network optimization experiment.' });
    }
  });

  app.delete('/api/db/network-experiments/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const experimentId = Number(req.params.id);
      if (!Number.isInteger(experimentId) || experimentId <= 0) {
        res.status(400).json({ error: 'Invalid network experiment ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteNetworkOptimizationExperiment(experimentId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Network experiment not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete network experiment:', error);
      res.status(500).json({ error: 'Failed to delete network experiment.' });
    }
  });

  // --- Module 9: Digital Twin Validation, Calibration & Shadow Mode APIs ---

  app.get('/api/digital-twin/sample-csv', (_req, res) => {
    res.json({
      name: 'Bhopal Corridor Sample Validation Dataset',
      format: 'csv',
      sourceAttribution: 'SAMPLE_TEST_MODE (Not Live Municipal Feed)',
      versionLabel: 'v1.0-sample',
      content: buildSampleBhopalValidationCsv(),
      dataSource: 'SAMPLE_TEST_MODE',
    });
  });

  app.post('/api/digital-twin/validate', (req, res) => {
    const parsed = validateDigitalTwinImportPayload(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const result = parseTrafficDataset(parsed.value);
    res.json(result);
  });

  app.post('/api/digital-twin/compare', (req, res) => {
    const body = req.body as {
      name?: unknown;
      format?: unknown;
      content?: unknown;
      sourceAttribution?: unknown;
      versionLabel?: unknown;
      calibrationParameters?: unknown;
    };
    const parsed = validateDigitalTwinImportPayload(body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const dataset = parseTrafficDataset(parsed.value);
    if (!dataset.ok || dataset.observations.length === 0) {
      res.status(422).json({
        error: 'Dataset has zero valid observations after validation.',
        validationSummary: dataset.validationSummary,
      });
      return;
    }
    let calParams = undefined;
    if (body.calibrationParameters !== undefined) {
      const checked = validateTwinCalibrationParameters(
        body.calibrationParameters as Record<string, unknown>,
      );
      if (!checked.ok) {
        res.status(400).json({ error: checked.error });
        return;
      }
      calParams = checked.value;
    }
    const engine = resolveReadEngine(req);
    const report = compareDatasetWithDigitalTwin({
      datasetName: dataset.name,
      versionLabel: dataset.versionLabel,
      sourceAttribution: dataset.sourceAttribution,
      observations: dataset.observations,
      snapshot: engine.getSnapshot(),
      calibrationParams: calParams,
    });
    res.json({ dataset, report });
  });

  app.post('/api/digital-twin/calibrate', (req, res) => {
    const body = req.body as {
      name?: unknown;
      format?: unknown;
      content?: unknown;
      sourceAttribution?: unknown;
      versionLabel?: unknown;
      seed?: unknown;
      steps?: unknown;
      baselineConfigVersion?: unknown;
      baselineParameters?: unknown;
    };
    const parsed = validateDigitalTwinImportPayload(body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const dataset = parseTrafficDataset(parsed.value);
    if (!dataset.ok || dataset.observations.length === 0) {
      res.status(422).json({
        error: 'Cannot calibrate without at least 1 valid observation.',
        validationSummary: dataset.validationSummary,
      });
      return;
    }
    const seed = body.seed !== undefined ? Number(body.seed) : 202609;
    const steps = body.steps !== undefined ? Number(body.steps) : 60;
    if (!Number.isInteger(seed) || seed < 1 || seed > 2_147_483_647) {
      res.status(400).json({ error: 'seed must be a positive 32-bit integer.' });
      return;
    }
    if (!Number.isInteger(steps) || steps < 20 || steps > 180) {
      res.status(400).json({ error: 'steps must be an integer between 20 and 180.' });
      return;
    }
    const result = runBoundedDigitalTwinCalibration({
      name: typeof body.name === 'string' ? body.name : undefined,
      datasetName: dataset.name,
      observations: dataset.observations,
      baselineConfigVersion:
        typeof body.baselineConfigVersion === 'string' ? body.baselineConfigVersion : undefined,
      baselineParameters:
        body.baselineParameters && typeof body.baselineParameters === 'object'
          ? (body.baselineParameters as Record<string, unknown>)
          : undefined,
      seed,
      steps,
    });
    res.json(result);
  });

  app.post('/api/digital-twin/shadow-mode', (req, res) => {
    const parsed = validateDigitalTwinImportPayload(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const dataset = parseTrafficDataset(parsed.value);
    if (!dataset.ok || dataset.observations.length === 0) {
      res.status(422).json({
        error: 'Shadow mode requires at least 1 valid observation.',
        validationSummary: dataset.validationSummary,
      });
      return;
    }
    const engine = resolveReadEngine(req);
    const result = evaluateShadowModeDecisions({
      datasetName: dataset.name,
      observations: dataset.observations,
      snapshot: engine.getSnapshot(),
    });
    res.json(result);
  });

  // --- Module 9: Authenticated & Ownership-Scoped Cloud SQL Persistence ---

  app.post('/api/db/digital-twin/datasets', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validateDigitalTwinImportPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const dataset = parseTrafficDataset(parsed.value);
      if (!dataset.ok) {
        res.status(422).json({
          error: 'Dataset validation failed with zero accepted rows.',
          validationSummary: dataset.validationSummary,
        });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createTrafficDataset(actor, {
        name: dataset.name,
        format: dataset.format,
        sourceAttribution: dataset.sourceAttribution,
        versionLabel: dataset.versionLabel,
        recordCount: dataset.validationSummary.acceptedCount,
        rejectedCount: dataset.validationSummary.rejectedCount,
        duplicateCount: dataset.validationSummary.duplicateCount,
        uncalibratedCount: dataset.validationSummary.uncalibratedCount,
        qualityScore: dataset.validationSummary.qualityScore,
        intersectionIds: dataset.validationSummary.mappedIntersectionIds,
        records: dataset.observations as unknown as Array<Record<string, unknown>>,
        validationSummary: dataset.validationSummary as unknown as Record<string, unknown>,
      });
      await recordAuditLog({
        actor,
        action: 'dataset_imported',
        entityType: 'traffic_dataset',
        entityId: saved.id,
        summary: `Imported ${dataset.format.toUpperCase()} dataset "${dataset.name}" (${dataset.validationSummary.acceptedCount} accepted)`,
        details: { format: dataset.format, acceptedCount: dataset.validationSummary.acceptedCount },
      });
      res.status(201).json({ dataset: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to persist traffic dataset:', error);
      res.status(500).json({ error: 'Failed to save traffic dataset.' });
    }
  });

  app.delete('/api/db/digital-twin/datasets/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const datasetId = Number(req.params.id);
      if (!Number.isInteger(datasetId) || datasetId <= 0) {
        res.status(400).json({ error: 'Invalid dataset ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteTrafficDataset(datasetId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Traffic dataset not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete traffic dataset:', error);
      res.status(500).json({ error: 'Failed to delete traffic dataset.' });
    }
  });

  app.post('/api/db/digital-twin/calibrations', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validatePersistCalibrationExperimentPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createCalibrationExperiment(actor, parsed.value);

      if (parsed.value.activate) {
        const calParams = saved.calibratedParameters as {
          controllerParameters?: Partial<ControllerParameters>;
        };
        const sandboxHeader = req.headers['x-urbanflow-sandbox-id'];
        if (isValidSandboxId(sandboxHeader) && calParams?.controllerParameters) {
          const session = getOrCreateSession(`sandbox:${sandboxHeader.trim()}`);
          session.engine.setControllerParameters(
            calParams.controllerParameters,
            saved.configVersion,
          );
          broadcastSessionSnapshot(session.key);
        }

        await recordAuditLog({
          actor,
          action: 'calibration_activated',
          entityType: 'calibration_experiment',
          entityId: saved.id,
          summary: `Persisted and activated calibration "${saved.name}" (${saved.configVersion})`,
          details: { configVersion: saved.configVersion, driftDetected: saved.driftDetected },
        });
      }

      res.status(201).json({ calibration: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to persist calibration experiment:', error);
      res.status(500).json({ error: 'Failed to save calibration experiment.' });
    }
  });

  app.post('/api/db/digital-twin/calibrations/:id/activate', requireAuth, async (req: AuthRequest, res) => {
    try {
      const calibrationId = Number(req.params.id);
      if (!Number.isInteger(calibrationId) || calibrationId <= 0) {
        res.status(400).json({ error: 'Invalid calibration experiment ID.' });
        return;
      }
      const isRollback = Boolean(req.body?.rollback);
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const activated = await activateOrRollbackCalibrationExperiment(calibrationId, actor, isRollback);
      if (!activated) {
        res.status(403).json({
          error: 'Forbidden: Calibration configuration not found or owned by another operator.',
        });
        return;
      }

      const calParams = activated.calibratedParameters as {
        controllerParameters?: Partial<ControllerParameters>;
      };
      const sandboxHeader = req.headers['x-urbanflow-sandbox-id'];
      if (isValidSandboxId(sandboxHeader) && calParams?.controllerParameters) {
        const session = getOrCreateSession(`sandbox:${sandboxHeader.trim()}`);
        session.engine.setControllerParameters(
          calParams.controllerParameters,
          activated.configVersion,
        );
        broadcastSessionSnapshot(session.key);
      }

      await recordAuditLog({
        actor,
        action: isRollback ? 'calibration_rolled_back' : 'calibration_activated',
        entityType: 'calibration_experiment',
        entityId: activated.id,
        summary: `${isRollback ? 'Rolled back to' : 'Activated'} calibration "${activated.name}" (${activated.configVersion})`,
        details: { configVersion: activated.configVersion, isRollback },
      });

      res.json({ calibration: activated, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to activate calibration experiment:', error);
      res.status(500).json({ error: 'Failed to update calibration configuration.' });
    }
  });

  app.delete('/api/db/digital-twin/calibrations/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const calibrationId = Number(req.params.id);
      if (!Number.isInteger(calibrationId) || calibrationId <= 0) {
        res.status(400).json({ error: 'Invalid calibration experiment ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteCalibrationExperiment(calibrationId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Calibration experiment not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete calibration experiment:', error);
      res.status(500).json({ error: 'Failed to delete calibration experiment.' });
    }
  });

  app.post('/api/db/digital-twin/shadow-mode', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validatePersistShadowModePayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const saved = await createShadowModeRecordsBatch(
        actor,
        parsed.value.datasetId,
        parsed.value.records,
      );
      res.status(201).json({ records: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to persist shadow-mode records:', error);
      res.status(500).json({ error: 'Failed to save shadow-mode records.' });
    }
  });

  app.delete('/api/db/digital-twin/shadow-mode/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const recordId = Number(req.params.id);
      if (!Number.isInteger(recordId) || recordId <= 0) {
        res.status(400).json({ error: 'Invalid shadow-mode record ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteShadowModeRecord(recordId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Shadow-mode record not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete shadow-mode record:', error);
      res.status(500).json({ error: 'Failed to delete shadow-mode record.' });
    }
  });

  // --- Module 10: Smart City Operations, Observability, Alerting & Backup Readiness APIs ---

  app.get('/api/operations/health', async (req, res) => {
    try {
      const engine = resolveReadEngine(req);
      const report = await buildCentralSystemHealthReport({
        snapshot: engine.getSnapshot(),
        activeWsClients: wsSessionMap.size,
        activeSandboxSessions: sessions.size,
        firebaseProjectId: FIREBASE_PROJECT_ID,
        backgroundTickerActive: Boolean(simulationTicker),
        wsHeartbeatActive: Boolean(wsHeartbeatTimer),
        activeCityId: CITY_REGISTRY.getDefaultCity().cityId,
        registeredCityIds: CITY_REGISTRY.listCities().map((c) => c.cityId),
        realtimeMetrics,
      });
      res.json({ ...report, dataSource: 'SYSTEM_TELEMETRY' });
    } catch (error: unknown) {
      console.error('Failed to build system health report:', error);
      res.status(500).json({ error: 'Failed to build system health report.' });
    }
  });

  app.get('/api/operations/metrics', (_req, res) => {
    const summary = getPerformanceMetricsSummary(wsSessionMap.size);
    res.json({ ...summary, dataSource: 'SYSTEM_TELEMETRY' });
  });

  app.get('/api/operations/backup-readiness', async (_req, res) => {
    const report = await getBackupReadinessReport();
    res.json({ ...report, dataSource: 'SYSTEM_TELEMETRY' });
  });

  app.get('/api/operations/auth-session', requireAuth, async (req: AuthRequest, res) => {
    try {
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const authSec = typeof req.user?.auth_time === 'number' ? req.user.auth_time : null;
      const expSec = typeof req.user?.exp === 'number' ? req.user.exp : null;
      res.json({
        verified: true,
        uid: actor.uid,
        email: actor.email || req.user?.email || null,
        role: actor.role,
        authTimeIso: authSec ? new Date(authSec * 1000).toISOString() : null,
        expiresAtIso: expSec ? new Date(expSec * 1000).toISOString() : null,
        firebaseProjectId: FIREBASE_PROJECT_ID || null,
        verifiedAtIso: new Date().toISOString(),
        dataSource: 'SYSTEM_TELEMETRY',
      });
    } catch (error: unknown) {
      console.error('Failed to verify server auth session:', error);
      res.status(500).json({ error: 'Failed to verify server auth session.' });
    }
  });

  app.get('/api/operations/admin-check', requireAuth, async (req: AuthRequest, res) => {
    try {
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      if (actor.role !== 'admin') {
        res.status(403).json({
          allowed: false,
          role: actor.role,
          error: 'Forbidden: Administrator role required for this operations capability.',
        });
        return;
      }
      res.json({
        allowed: true,
        role: actor.role,
        checkedAtIso: new Date().toISOString(),
        dataSource: 'SYSTEM_TELEMETRY',
      });
    } catch (error: unknown) {
      console.error('Failed to verify admin RBAC access:', error);
      res.status(500).json({ error: 'Failed to verify admin RBAC access.' });
    }
  });

  app.get('/api/operations/thresholds', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const persisted = await getLatestAlertThresholdConfig();
      res.json({
        thresholds: persisted
          ? {
              maxDbLatencyMs: persisted.maxDbLatencyMs,
              maxWsDisconnectsPerMinute: persisted.maxWsDisconnectsPerMinute,
              maxStaleTelemetryRatioPct: persisted.maxStaleTelemetryRatioPct,
              maxPredictionMae: persisted.maxPredictionMae,
              maxSimTickDurationMs: persisted.maxSimTickDurationMs,
              maxApiErrorRatePct: persisted.maxApiErrorRatePct,
              cvErrorTriggerCount: persisted.cvErrorTriggerCount,
            }
          : getAlertThresholds(),
        dataSource: persisted ? 'PERSISTED_DB' : 'SYSTEM_TELEMETRY',
      });
    } catch (error: unknown) {
      console.error('Failed to load alert thresholds:', error);
      res.status(500).json({ error: 'Failed to load alert thresholds.' });
    }
  });

  app.put('/api/operations/thresholds', requireAuth, async (req: AuthRequest, res) => {
    try {
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      if (actor.role !== 'admin') {
        res.status(403).json({
          error: 'Forbidden: Only administrator accounts may modify operational alert thresholds.',
        });
        return;
      }
      const parsed = validateAlertThresholdPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const saved = await saveAlertThresholdConfig(actor, parsed.value);
      setAlertThresholds(parsed.value);
      await recordAuditLog({
        actor,
        action: 'alert_thresholds_updated',
        entityType: 'alert_threshold_config',
        entityId: saved.id,
        summary: 'Updated operational alert threshold policy',
        details: parsed.value,
      });
      res.json({ thresholds: parsed.value, saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to update alert thresholds:', error);
      res.status(500).json({ error: 'Failed to update alert thresholds.' });
    }
  });

  app.get('/api/operations/alerts', requireAuth, async (req: AuthRequest, res) => {
    try {
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const engine = resolveReadEngine(req);
      const dbProbe = await probeDatabaseWithLatency();
      const recentErrors = await listOperationalErrors(actor, 30);
      const unresolvedCvErrors = recentErrors.filter(
        (e) => !e.resolved && e.component === 'cv_pipeline',
      ).length;

      const candidates = evaluateAlertConditions({
        dbConfigured: dbProbe.configured,
        dbConnected: dbProbe.connected,
        dbLatencyMs: dbProbe.latencyMs,
        snapshot: engine.getSnapshot(),
        recentCvErrors: unresolvedCvErrors,
      });

      for (const c of candidates) {
        await upsertOperationalAlert({
          userId: actor.id,
          ruleKey: c.ruleKey,
          severity: c.severity,
          component: c.component,
          title: c.title,
          message: c.message,
          measuredValue: c.measuredValue,
          thresholdValue: c.thresholdValue,
        });
      }

      const alerts = await listOperationalAlerts(actor, 60);
      res.json({ alerts, thresholds: getAlertThresholds(), dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to load operational alerts:', error);
      res.status(500).json({ error: 'Failed to load operational alerts.' });
    }
  });

  app.post('/api/operations/alerts/:id/ack', requireAuth, async (req: AuthRequest, res) => {
    try {
      const alertId = Number(req.params.id);
      if (!Number.isInteger(alertId) || alertId <= 0) {
        res.status(400).json({ error: 'Invalid alert ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const updated = await transitionOperationalAlert(alertId, actor, 'acknowledged');
      if (!updated) {
        res.status(403).json({
          error: 'Forbidden: Operational alert not found or owned by another operator.',
        });
        return;
      }
      await recordAuditLog({
        actor,
        action: 'alert_acknowledged',
        entityType: 'operational_alert',
        entityId: updated.id,
        summary: `Acknowledged alert "${updated.title}"`,
        details: { ruleKey: updated.ruleKey, component: updated.component },
      });
      res.json({ alert: updated, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to acknowledge alert:', error);
      res.status(500).json({ error: 'Failed to acknowledge alert.' });
    }
  });

  app.post('/api/operations/alerts/:id/resolve', requireAuth, async (req: AuthRequest, res) => {
    try {
      const alertId = Number(req.params.id);
      if (!Number.isInteger(alertId) || alertId <= 0) {
        res.status(400).json({ error: 'Invalid alert ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const updated = await transitionOperationalAlert(alertId, actor, 'resolved');
      if (!updated) {
        res.status(403).json({
          error: 'Forbidden: Operational alert not found or owned by another operator.',
        });
        return;
      }
      await recordAuditLog({
        actor,
        action: 'alert_resolved',
        entityType: 'operational_alert',
        entityId: updated.id,
        summary: `Resolved alert "${updated.title}"`,
        details: { ruleKey: updated.ruleKey, component: updated.component },
      });
      res.json({ alert: updated, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to resolve alert:', error);
      res.status(500).json({ error: 'Failed to resolve alert.' });
    }
  });

  app.get('/api/operations/errors', requireAuth, async (req: AuthRequest, res) => {
    try {
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const errors = await listOperationalErrors(actor, 60);
      res.json({ errors, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to list operational errors:', error);
      res.status(500).json({ error: 'Failed to load operational errors.' });
    }
  });

  app.post('/api/operations/errors/report', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validateOperationalErrorPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const correlationId = (req as express.Request & { correlationId?: string }).correlationId ?? null;
      const recorded = await recordOperationalError({
        userId: actor.id,
        ...parsed.value,
        correlationId,
      });
      res.status(201).json({ errorRecord: recorded, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to record operational error:', error);
      res.status(500).json({ error: 'Failed to record operational error.' });
    }
  });

  app.post('/api/operations/errors/:id/resolve', requireAuth, async (req: AuthRequest, res) => {
    try {
      const errorId = Number(req.params.id);
      if (!Number.isInteger(errorId) || errorId <= 0) {
        res.status(400).json({ error: 'Invalid error ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const updated = await resolveOperationalError(errorId, actor);
      if (!updated) {
        res.status(403).json({
          error: 'Forbidden: Operational error not found or owned by another operator.',
        });
        return;
      }
      await recordAuditLog({
        actor,
        action: 'operational_error_resolved',
        entityType: 'operational_error',
        entityId: updated.id,
        summary: `Marked ${updated.component}/${updated.errorCode} error as resolved`,
      });
      res.json({ errorRecord: updated, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to resolve operational error:', error);
      res.status(500).json({ error: 'Failed to resolve operational error.' });
    }
  });

  app.get('/api/operations/audit', requireAuth, async (req: AuthRequest, res) => {
    try {
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const logs = await listAuditLogs(actor, 100);
      res.json({ logs, role: actor.role, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to load audit logs:', error);
      res.status(500).json({ error: 'Failed to load audit logs.' });
    }
  });

  // --- Module 11: Intelligent Traffic Operations, Incidents, Review & Pilot Management APIs ---

  app.get('/api/pilot/workspace', async (req, res) => {
    try {
      const engine = resolveReadEngine(req);
      const snap = engine.getSnapshot();
      const healthReport = await buildCentralSystemHealthReport({
        snapshot: snap,
        activeWsClients: wsSessionMap.size,
        activeSandboxSessions: sessions.size,
        firebaseProjectId: FIREBASE_PROJECT_ID,
        backgroundTickerActive: Boolean(simulationTicker),
        wsHeartbeatActive: Boolean(wsHeartbeatTimer),
        activeCityId: CITY_REGISTRY.getDefaultCity().cityId,
        registeredCityIds: CITY_REGISTRY.listCities().map((c) => c.cityId),
        realtimeMetrics,
      });

      const authHeader = req.headers.authorization;
      let hasValidatedDataset = false;
      let hasCalibrationExperiment = false;
      let hasActivePilotConfig = false;
      let role: 'admin' | 'operator' | null = null;

      if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.slice('Bearer '.length).trim();
        if (token.length >= 50 && JWT_PATTERN.test(token)) {
          try {
            const decoded = await adminAuth.verifyIdToken(token);
            const actor = await getOrCreateUser(decoded.uid, decoded.email ?? '', decoded.name);
            role = actor.role;
            const [ds, cals, cfgs] = await Promise.all([
              listTrafficDatasets(actor, 5),
              listCalibrationExperiments(actor, 5),
              listPilotConfigs(),
            ]);
            hasValidatedDataset = ds.some((d) => d.recordCount > 0);
            hasCalibrationExperiment = cals.length > 0;
            hasActivePilotConfig = cfgs.some((c) => c.isActive);
          } catch {
            // Optional auth enrichment; unauthenticated workspace still renders safely
          }
        }
      }

      const workspace = buildOperatorWorkspaceSummary({
        snapshot: snap,
        healthReport,
        hasValidatedDataset,
        hasCalibrationExperiment,
        hasActivePilotConfig,
      });

      res.json({ workspace, role, dataSource: 'SIMULATED' });
    } catch (error: unknown) {
      console.error('Failed to build operator workspace:', error);
      res.status(500).json({ error: 'Failed to load operator workspace.' });
    }
  });

  app.get('/api/pilot/incidents', requireAuth, async (req: AuthRequest, res) => {
    try {
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const incidents = await listTrafficIncidents(actor, 60);
      res.json({ incidents, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to load incidents:', error);
      res.status(500).json({ error: 'Failed to load incidents.' });
    }
  });

  app.post('/api/pilot/incidents', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validateCreateIncidentPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const incident = await createTrafficIncident(actor, parsed.value);
      await recordAuditLog({
        actor,
        action: 'incident_created',
        entityType: 'traffic_incident',
        entityId: incident.id,
        summary: `Created ${incident.severity} incident "${incident.title}" (${incident.category})`,
        details: { category: incident.category, severity: incident.severity },
      });
      res.status(201).json({ incident, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to create incident:', error);
      res.status(500).json({ error: 'Failed to create incident.' });
    }
  });

  app.patch('/api/pilot/incidents/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const incidentId = Number(req.params.id);
      if (!Number.isInteger(incidentId) || incidentId <= 0) {
        res.status(400).json({ error: 'Invalid incident ID.' });
        return;
      }
      const parsed = validateUpdateIncidentPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const updated = await updateTrafficIncident(incidentId, actor, parsed.value);
      if (!updated) {
        res.status(403).json({
          error: 'Forbidden: Incident not found or owned by another operator.',
        });
        return;
      }
      await recordAuditLog({
        actor,
        action: `incident_${updated.status}`,
        entityType: 'traffic_incident',
        entityId: updated.id,
        summary: `Updated incident "${updated.title}" -> status=${updated.status}`,
        details: { status: updated.status, assignedToEmail: updated.assignedToEmail },
      });
      res.json({ incident: updated, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to update incident:', error);
      res.status(500).json({ error: 'Failed to update incident.' });
    }
  });

  app.delete('/api/pilot/incidents/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const incidentId = Number(req.params.id);
      if (!Number.isInteger(incidentId) || incidentId <= 0) {
        res.status(400).json({ error: 'Invalid incident ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deleteTrafficIncident(incidentId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Incident not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete incident:', error);
      res.status(500).json({ error: 'Failed to delete incident.' });
    }
  });

  app.get('/api/pilot/reviews', requireAuth, async (req: AuthRequest, res) => {
    try {
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const reviews = await listRecommendationReviews(actor, 60);
      res.json({ reviews, physicalHardwareControlBlocked: true, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to load recommendation reviews:', error);
      res.status(500).json({ error: 'Failed to load recommendation reviews.' });
    }
  });

  app.post('/api/pilot/reviews', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = validateRecommendationReviewPayload(req.body);
      if (!parsed.ok) {
        const statusCode = parsed.error.startsWith('SAFETY_BLOCK:') ? 403 : 400;
        res.status(statusCode).json({ error: parsed.error });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const review = await createRecommendationReview(actor, parsed.value);
      await recordAuditLog({
        actor,
        action: 'recommendation_reviewed',
        entityType: 'recommendation_review',
        entityId: review.id,
        summary: `Operator decision=${review.decision} on "${review.recommendationTitle}" (physical actuation blocked)`,
        details: {
          sourceModule: review.sourceModule,
          decision: review.decision,
          physicalControlBlocked: true,
        },
      });
      res.status(201).json({
        review,
        physicalHardwareControlBlocked: true,
        dataSource: 'PERSISTED_DB',
      });
    } catch (error: unknown) {
      console.error('Failed to persist recommendation review:', error);
      res.status(500).json({ error: 'Failed to save recommendation review.' });
    }
  });

  app.get('/api/pilot/configs', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const configs = await listPilotConfigs();
      res.json({ configs, physicalHardwareLocked: true, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to load pilot configs:', error);
      res.status(500).json({ error: 'Failed to load pilot configurations.' });
    }
  });

  app.post('/api/pilot/configs', requireAuth, async (req: AuthRequest, res) => {
    try {
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      if (actor.role !== 'admin') {
        res.status(403).json({
          error: 'Forbidden: Only administrator accounts may create or modify pilot configurations.',
        });
        return;
      }
      const parsed = validatePilotConfigPayload(req.body);
      if (!parsed.ok) {
        const statusCode = parsed.error.startsWith('SAFETY_BLOCK:') ? 403 : 400;
        res.status(statusCode).json({ error: parsed.error });
        return;
      }
      const config = await createPilotConfig(actor, parsed.value);
      await recordAuditLog({
        actor,
        action: 'pilot_config_saved',
        entityType: 'pilot_config',
        entityId: config.id,
        summary: `Saved pilot config "${config.pilotName}" (${config.operatingMode}, physicalHardwareLocked=true)`,
        details: { operatingMode: config.operatingMode, corridors: config.corridorIds },
      });
      res.status(201).json({ config, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to save pilot config:', error);
      res.status(500).json({ error: 'Failed to save pilot configuration.' });
    }
  });

  app.get('/api/pilot/reports', requireAuth, async (req: AuthRequest, res) => {
    try {
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const reports = await listPilotReports(actor, 30);
      res.json({ reports, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to load pilot reports:', error);
      res.status(500).json({ error: 'Failed to load pilot reports.' });
    }
  });

  app.post('/api/pilot/reports/generate', requireAuth, async (req: AuthRequest, res) => {
    try {
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const title =
        typeof req.body?.title === 'string' && req.body.title.trim().length >= 3
          ? req.body.title.trim().slice(0, 120)
          : `Bhopal Pilot Evaluation Report (${new Date().toISOString().slice(0, 10)})`;
      const periodLabel =
        typeof req.body?.periodLabel === 'string' && req.body.periodLabel.trim().length >= 2
          ? req.body.periodLabel.trim().slice(0, 60)
          : 'Current Operational Session';

      const engine = resolveReadEngine(req);
      const snap = engine.getSnapshot();
      const [healthReport, incidents, reviews, alerts, configs] = await Promise.all([
        buildCentralSystemHealthReport({
          snapshot: snap,
          activeWsClients: wsSessionMap.size,
          activeSandboxSessions: sessions.size,
          firebaseProjectId: FIREBASE_PROJECT_ID,
          backgroundTickerActive: Boolean(simulationTicker),
          wsHeartbeatActive: Boolean(wsHeartbeatTimer),
          activeCityId: CITY_REGISTRY.getDefaultCity().cityId,
          registeredCityIds: CITY_REGISTRY.listCities().map((c) => c.cityId),
          realtimeMetrics,
        }),
        listTrafficIncidents(actor, 100),
        listRecommendationReviews(actor, 100),
        listOperationalAlerts(actor, 100),
        listPilotConfigs(),
      ]);
      const metricsSummary = getPerformanceMetricsSummary(wsSessionMap.size);
      const activeConfig = configs.find((c) => c.isActive) ?? configs[0] ?? null;

      const generated = buildAutomatedPilotReport({
        title,
        periodLabel,
        pilotName: activeConfig?.pilotName ?? 'Bhopal Shadow-Mode Evaluation Pilot',
        snapshot: snap,
        healthReport,
        metricsSummary,
        incidents,
        reviews,
        alerts,
      });

      const saved = await createPilotReport(actor, {
        pilotConfigId: activeConfig?.id ?? null,
        title,
        periodLabel,
        reportData: generated.payload as unknown as Record<string, unknown>,
        markdownSummary: generated.markdownSummary,
      });

      await recordAuditLog({
        actor,
        action: 'pilot_report_generated',
        entityType: 'pilot_report',
        entityId: saved.id,
        summary: `Generated pilot evaluation report "${saved.title}"`,
        details: { periodLabel, incidentsCount: incidents.length, reviewsCount: reviews.length },
      });

      res.status(201).json({ report: saved, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to generate pilot report:', error);
      res.status(500).json({ error: 'Failed to generate pilot evaluation report.' });
    }
  });

  app.delete('/api/pilot/reports/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const reportId = Number(req.params.id);
      if (!Number.isInteger(reportId) || reportId <= 0) {
        res.status(400).json({ error: 'Invalid report ID.' });
        return;
      }
      const actor = await getOrCreateUser(req.user!.uid, req.user!.email ?? '', req.user!.name);
      const deleted = await deletePilotReport(reportId, actor);
      if (!deleted) {
        res.status(403).json({
          error: 'Forbidden: Pilot report not found or owned by another operator.',
        });
        return;
      }
      res.json({ deleted, dataSource: 'PERSISTED_DB' });
    } catch (error: unknown) {
      console.error('Failed to delete pilot report:', error);
      res.status(500).json({ error: 'Failed to delete pilot report.' });
    }
  });

  // =========================================================================
  // UrbanFlow Intelligence Upgrade: Forecast, AI Copilot, Emergency & Twin
  // =========================================================================
  const copilotRateLimiter = createRateLimiter({
    name: 'ai-copilot',
    windowMs: 60_000,
    maxRequests: 20,
  });
  const twinScenarioLimiter = createRateLimiter({
    name: 'twin-scenarios',
    windowMs: 60_000,
    maxRequests: 10,
  });

  app.get('/api/intelligence/forecast', (req, res) => {
    try {
      const rawHorizon = Number(req.query.horizon ?? 30);
      const horizonMinutes: ForecastHorizonMinutes =
        rawHorizon === 15 || rawHorizon === 30 || rawHorizon === 60 ? rawHorizon : 30;
      const engine = resolveReadEngine(req);
      const snap = engine.getSnapshot();
      const forecast = generateCongestionForecast({
        network: BHOPAL_NETWORK,
        snapshot: snap,
        horizonMinutes,
      });
      res.json(forecast);
    } catch (error: unknown) {
      console.error('Failed to generate congestion forecast:', error);
      res.status(500).json({ error: 'Failed to generate congestion forecast.' });
    }
  });

  app.post('/api/intelligence/emergency-routes', (req, res) => {
    try {
      const body = req.body as Record<string, unknown> | undefined;
      const originId = typeof body?.originId === 'string' ? body.originId.trim() : '';
      const destinationId =
        typeof body?.destinationId === 'string' ? body.destinationId.trim() : '';
      if (!INTERSECTION_BY_ID.has(originId) || !INTERSECTION_BY_ID.has(destinationId)) {
        res.status(400).json({ error: 'Valid Bhopal originId and destinationId are required.' });
        return;
      }
      const algorithm = body?.algorithm === 'dijkstra' ? 'dijkstra' : 'astar';
      const vehicleType =
        body?.vehicleType === 'fire_tender' || body?.vehicleType === 'police_escort'
          ? body.vehicleType
          : 'ambulance';
      const engine = resolveReadEngine(req);
      const snap = engine.getSnapshot();
      const comparison = computeEmergencyRouteOptions({
        graph: BHOPAL_NETWORK,
        snapshot: snap,
        originId,
        destinationId,
        algorithm,
        vehicleType,
      });
      res.json(comparison);
    } catch (error: unknown) {
      console.error('Failed to compute emergency route options:', error);
      res.status(500).json({ error: 'Failed to compute emergency route options.' });
    }
  });

  app.post('/api/intelligence/twin-scenarios', twinScenarioLimiter.middleware, (req, res) => {
    try {
      const body = req.body as Record<string, unknown> | undefined;
      const rawSeed = Number(body?.seed ?? 202612);
      const seed = Number.isFinite(rawSeed) ? Math.floor(rawSeed) : 202612;
      const rawSteps = Number(body?.steps ?? 60);
      const steps = Number.isFinite(rawSteps) ? Math.max(20, Math.min(120, Math.floor(rawSteps))) : 60;
      const strategyMode =
        body?.strategyMode === 'fixed' ||
        body?.strategyMode === 'adaptive' ||
        body?.strategyMode === 'coordinated'
          ? body.strategyMode
          : 'coordinated';
      const closureSegmentId =
        typeof body?.closureSegmentId === 'string' ? body.closureSegmentId.trim() : undefined;
      const validKeys = new Set<TwinScenarioKey>([
        'normal',
        'high_demand',
        'road_closure',
        'emergency_vehicle',
        'peak_hour',
      ]);
      const selectedKeys = Array.isArray(body?.selectedKeys)
        ? body.selectedKeys.filter(
            (k): k is TwinScenarioKey => typeof k === 'string' && validKeys.has(k as TwinScenarioKey),
          )
        : undefined;

      const report = runShadowModeScenarioComparison({
        seed,
        steps,
        strategyMode,
        closureSegmentId,
        selectedKeys,
      });
      res.json(report);
    } catch (error: unknown) {
      console.error('Failed to run Shadow Mode twin scenarios:', error);
      res.status(500).json({ error: 'Failed to run Digital Twin scenario comparison.' });
    }
  });

  app.get('/api/intelligence/copilot/status', (_req, res) => {
    res.json(copilotProvider.getStatus());
  });

  app.get('/api/intelligence/four-way', (req, res) => {
    try {
      const engine = resolveReadEngine(req);
      const snap = engine.getSnapshot();
      const rawId = typeof req.query.intersectionId === 'string' ? req.query.intersectionId.trim() : '';
      if (rawId) {
        if (!INTERSECTION_BY_ID.has(rawId)) {
          res.status(400).json({ error: 'Unknown Bhopal intersectionId.' });
          return;
        }
        const single = buildFourWayJunctionIntelligence({
          network: BHOPAL_NETWORK,
          snapshot: snap,
          intersectionId: rawId,
        });
        res.json({
          intersection: single,
          dataSource: single?.overallDataSource ?? 'SIMULATION',
          safetyLock: 'SAFETY_BLOCK_ENFORCED',
        });
        return;
      }
      const junctions = buildAllFourWayIntelligence(BHOPAL_NETWORK, snap);
      res.json({
        count: junctions.length,
        junctions,
        safetyLock: 'SAFETY_BLOCK_ENFORCED',
      });
    } catch (error: unknown) {
      console.error('Failed to compute four-way intelligence:', error);
      res.status(500).json({ error: 'Failed to compute four-way approach intelligence.' });
    }
  });

  app.get('/api/intelligence/queue-spillback', (req, res) => {
    try {
      const engine = resolveReadEngine(req);
      const snap = engine.getSnapshot();
      const rawId = typeof req.query.intersectionId === 'string' ? req.query.intersectionId.trim() : '';
      if (!rawId || !INTERSECTION_BY_ID.has(rawId)) {
        res.status(400).json({ error: 'Valid Bhopal intersectionId is required.' });
        return;
      }
      const rawMpp = req.query.calibratedMetersPerPixel;
      const parsedMpp =
        typeof rawMpp === 'string' && rawMpp.trim() !== '' ? Number(rawMpp) : null;
      const calibratedMetersPerPixel =
        parsedMpp !== null && Number.isFinite(parsedMpp) && parsedMpp > 0 ? parsedMpp : null;

      const report = buildQueueSpillbackReport({
        network: BHOPAL_NETWORK,
        snapshot: snap,
        intersectionId: rawId,
        calibratedMetersPerPixel,
      });
      if (!report) {
        res.status(404).json({ error: 'Queue report unavailable for requested intersection.' });
        return;
      }
      res.json({
        report,
        safetyLock: 'SAFETY_BLOCK_ENFORCED',
      });
    } catch (error: unknown) {
      console.error('Failed to compute queue spillback intelligence:', error);
      res.status(500).json({ error: 'Failed to compute queue spillback intelligence.' });
    }
  });

  app.post('/api/intelligence/strategy-comparison', twinScenarioLimiter.middleware, (req, res) => {
    try {
      const body = req.body as Record<string, unknown> | undefined;
      const validKeys = new Set<TwinScenarioKey>([
        'normal',
        'high_demand',
        'road_closure',
        'emergency_vehicle',
        'peak_hour',
      ]);
      const scenarioKey: TwinScenarioKey =
        typeof body?.scenarioKey === 'string' && validKeys.has(body.scenarioKey as TwinScenarioKey)
          ? (body.scenarioKey as TwinScenarioKey)
          : 'high_demand';
      const rawSeed = Number(body?.seed ?? 202619);
      const seed = Number.isFinite(rawSeed) ? Math.floor(rawSeed) : 202619;
      const rawSteps = Number(body?.steps ?? 60);
      const steps = Number.isFinite(rawSteps)
        ? Math.max(20, Math.min(120, Math.floor(rawSteps)))
        : 60;
      const closureSegmentId =
        typeof body?.closureSegmentId === 'string' ? body.closureSegmentId.trim() : undefined;

      const report = runFourStrategyComparison({
        scenarioKey,
        seed,
        steps,
        closureSegmentId,
      });
      res.json(report);
    } catch (error: unknown) {
      console.error('Failed to run 4-strategy comparison:', error);
      res.status(500).json({ error: 'Failed to run 4-strategy comparison simulation.' });
    }
  });

  app.get('/api/intelligence/cameras/status', (req, res) => {
    try {
      const engine = resolveReadEngine(req);
      const snap = engine.getSnapshot();
      const trafficStates = snap.predictiveControl?.trafficStates ?? {};
      const cameraStates = Object.values(trafficStates)
        .filter((s) => s.cameraId !== null)
        .map((s) => ({
          intersectionId: s.intersectionId,
          cameraId: s.cameraId,
          health: s.cameraHealth,
          activeControlSource: s.activeControlSource,
          fallbackActive: s.fallbackActive,
          telemetryAgeSec: s.telemetryAgeSec,
          confidence: s.confidence,
          lastMeasuredAtIso: s.lastCameraMeasuredAtIso,
        }));
      res.json({
        supportedSources: {
          uploadedVideo: true,
          browserWebcamPermissionBased: true,
          rtspCctv: false,
          ipHttpHlsOnvif: false,
          municipalCctvConnected: false,
        },
        rtspAdapter: UNCONFIGURED_RTSP_ADAPTER.getStatus(),
        activeCameraIntersections: snap.predictiveControl?.activeCameraIntersections ?? [],
        fallbackIntersections: snap.predictiveControl?.fallbackIntersections ?? [],
        cameraStates,
      });
    } catch (error: unknown) {
      console.error('Failed to fetch camera adapter status:', error);
      res.status(500).json({ error: 'Failed to fetch camera adapter status.' });
    }
  });

  app.post('/api/intelligence/copilot/ask', copilotRateLimiter.middleware, async (req, res) => {
    try {
      const body = req.body as Record<string, unknown> | undefined;
      const question = typeof body?.question === 'string' ? body.question.trim() : '';
      if (!question || question.length < 2) {
        res.status(400).json({ error: 'Please enter a traffic operations question.' });
        return;
      }
      if (question.length > 1000) {
        res.status(400).json({ error: 'Question must be 1000 characters or fewer.' });
        return;
      }

      const history: CopilotMessageTurn[] = Array.isArray(body?.history)
        ? body.history
            .filter(
              (m): m is { role: 'user' | 'assistant'; content: string } =>
                Boolean(m) &&
                typeof m === 'object' &&
                ((m as { role?: unknown }).role === 'user' ||
                  (m as { role?: unknown }).role === 'assistant') &&
                typeof (m as { content?: unknown }).content === 'string',
            )
            .slice(-8)
            .map((m) => ({ role: m.role, content: m.content.slice(0, 1200) }))
        : [];

      const engine = resolveReadEngine(req);
      const snap = engine.getSnapshot();

      // Optional authenticated enrichment for operator's active alerts (never leaks across users)
      let operationalAlerts: Array<{ severity: string; title: string; component: string }> | undefined;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.slice('Bearer '.length).trim();
        if (token.length >= 50 && JWT_PATTERN.test(token)) {
          try {
            const decoded = await adminAuth.verifyIdToken(token);
            const actor = await getOrCreateUser(decoded.uid, decoded.email ?? '', decoded.name);
            const alerts = await listOperationalAlerts(actor, 10);
            operationalAlerts = alerts
              .filter((a) => a.status === 'open')
              .map((a) => ({
                severity: a.severity,
                title: a.title,
                component: a.component,
              }));
          } catch {
            // Optional auth enrichment; proceed with public simulation/sandbox context
          }
        }
      }

      const context = buildCopilotGroundingContext({
        network: BHOPAL_NETWORK,
        snapshot: snap,
        operationalAlerts,
      });

      const result = await copilotProvider.ask({ question, history, context });
      res.json({
        ...result,
        referencedCorridors: context.corridors.slice(0, 3).map((c) => ({
          corridorId: c.corridorId,
          name: c.name,
          currentScore: c.currentScore,
          predicted30mScore: c.predicted30mScore,
        })),
        referencedIntersections: context.topIntersectionsNeedingAttention.slice(0, 4).map((n) => ({
          id: n.id,
          name: n.name,
          queue: n.queue,
          occupancyPct: n.occupancyPct,
          spillbackGated: n.spillbackGated,
        })),
        activeClosuresCount: context.activeClosures.length,
        activeEmergenciesCount: context.activeEmergencies.length,
      });
    } catch (error: unknown) {
      const statusCode =
        typeof error === 'object' && error !== null && 'statusCode' in error
          ? Number((error as { statusCode?: unknown }).statusCode)
          : 500;
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code)
          : 'AI_COPILOT_ERROR';
      const safeMsg = sanitizeOperationalText(
        error instanceof Error ? error.message : 'AI Copilot request failed.',
      );
      if (statusCode >= 500) {
        console.error('AI Copilot error:', safeMsg);
      }
      res.status(statusCode >= 400 && statusCode < 600 ? statusCode : 500).json({
        error: safeMsg,
        code,
      });
    }
  });

  // Safe JSON error handler preventing stack trace disclosure on malformed payloads or internal errors
  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      const isSyntaxError =
        err instanceof SyntaxError &&
        typeof (err as { status?: unknown }).status === 'number' &&
        (err as { status?: number }).status === 400;
      if (isSyntaxError) {
        res.status(400).json({ error: 'Malformed JSON request body.' });
        return;
      }
      const correlationId = (req as express.Request & { correlationId?: string }).correlationId ?? null;
      const safeMessage = sanitizeOperationalText(
        err instanceof Error ? err.message : 'Unhandled API error',
      );
      void recordOperationalError({
        severity: 'error',
        component: 'api',
        errorCode: 'UNHANDLED_API_EXCEPTION',
        message: safeMessage,
        correlationId,
        endpoint: req.path,
        httpMethod: req.method,
        statusCode: 500,
      });
      console.error('Unhandled API error:', safeMessage);
      res.status(500).json({ error: 'Internal server error.', correlationId });
    },
  );

  // --- Static ONNX Runtime Assets & Vite Middleware ---
  // Serve /ort directly before Vite so dynamic `?import` module requests from onnxruntime-web
  // are never rejected by Vite's public-directory import restriction.
  const ortPublicDir = path.resolve(__dirname, 'public', 'ort');
  app.use(
    '/ort',
    express.static(ortPublicDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.mjs') || filePath.endsWith('.js')) {
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        } else if (filePath.endsWith('.wasm')) {
          res.setHeader('Content-Type', 'application/wasm');
        }
      },
    }),
  );

  // Ensure unknown /api/* endpoints return honest JSON 404 instead of SPA index.html (HTTP 200)
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`UrbanFlow server listening on http://0.0.0.0:${PORT}`);
  });

  const gracefulShutdown = (signal: string) => {
    console.log(`Received ${signal}; shutting down UrbanFlow gracefully...`);
    clearInterval(simulationTicker);
    clearInterval(wsHeartbeatTimer);
    for (const client of wsSessionMap.keys()) {
      try {
        client.close(1001, 'Server shutting down');
      } catch {
        client.terminate();
      }
    }
    sessions.clear();
    sessionDeltaStates.clear();
    wsSessionMap.clear();
    wsClientMetaMap.clear();
    wsAliveMap.clear();
    wss.close();
    server.close(() => {
      void pool.end().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => gracefulShutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
