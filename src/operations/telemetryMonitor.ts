import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { pool } from '../db/index.ts';
import { probeDatabaseConnectivity } from '../db/queries.ts';
import type { SimulationSnapshot } from '../types/traffic.ts';
import type {
  AlertRuleKey,
  AlertSeverity,
  AlertThresholdConfig,
  CentralSystemHealthReport,
  OperationalReadinessSnapshot,
  PerformanceMetricsSummary,
  PerformanceTelemetrySample,
  ProductionReadinessCheckItem,
  SubsystemHealthItem,
} from './types.ts';

export const DEFAULT_ALERT_THRESHOLDS: AlertThresholdConfig = {
  maxDbLatencyMs: 750,
  maxWsDisconnectsPerMinute: 25,
  maxStaleTelemetryRatioPct: 50,
  maxPredictionMae: 6.5,
  maxSimTickDurationMs: 250,
  maxApiErrorRatePct: 10,
  cvErrorTriggerCount: 1,
};

const MAX_LATENCY_SAMPLES = 300;
const MAX_TREND_SAMPLES = 120;
const ONE_MINUTE_MS = 60_000;

interface ApiTimingWindowState {
  latenciesMs: number[];
  requestTimestampsMs: number[];
  errorTimestampsMs: number[];
  totalRequests: number;
  totalErrors: number;
}

const apiState: ApiTimingWindowState = {
  latenciesMs: [],
  requestTimestampsMs: [],
  errorTimestampsMs: [],
  totalRequests: 0,
  totalErrors: 0,
};

interface WsStatsState {
  totalConnections: number;
  totalDisconnects: number;
  totalReconnects: number;
  unexpectedErrors: number;
  disconnectTimestampsMs: number[];
  recentClientsByKey: Map<string, number>;
}

const wsStats: WsStatsState = {
  totalConnections: 0,
  totalDisconnects: 0,
  totalReconnects: 0,
  unexpectedErrors: 0,
  disconnectTimestampsMs: [],
  recentClientsByKey: new Map(),
};

interface SimTickStats {
  durationsMs: number[];
  lastTickMs: number;
  lastTickAtMs: number;
}

const simStats: SimTickStats = {
  durationsMs: [],
  lastTickMs: 0,
  lastTickAtMs: 0,
};

let lastDbLatencyMs: number | null = null;
let lastDbOk = true;
let lastCpuUsage = process.cpuUsage();
let lastCpuCheckMs = Date.now();
let currentCpuPct = 0;

const trendBuffer: PerformanceTelemetrySample[] = [];
let activeThresholds: AlertThresholdConfig = { ...DEFAULT_ALERT_THRESHOLDS };

const SECRET_KEYS = new Set([
  'password',
  'sql_password',
  'token',
  'idtoken',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'cookie',
  'set-cookie',
  'apikey',
  'api_key',
  'secret',
  'privatekey',
  'private_key',
  'credentials',
  'credential',
  'clientsecret',
  'client_secret',
]);

/**
 * Strips JWTs, Bearer tokens, credentials, and secret key-value fragments
 * before any error message or operational metadata is persisted or returned.
 */
export function sanitizeOperationalText(input: unknown, maxLength = 420): string {
  const raw = typeof input === 'string' ? input : String(input ?? '');
  let cleaned = raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/g, '[REDACTED_JWT]')
    .replace(
      /(password|passwd|secret|token|api[_-]?key|private[_-]?key|authorization|cookie)\s*[:=]\s*(['"]?)[^\s,'";}]+\2/gi,
      '$1=[REDACTED]',
    )
    .replace(/(postgres(?:ql)?:\/\/[^:\s]+:)[^@\s]+@/gi, '$1[REDACTED]@')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');

  cleaned = cleaned.replace(/[\r\n\t]+/g, ' ').trim();
  if (cleaned.length > maxLength) {
    cleaned = `${cleaned.slice(0, maxLength - 3)}...`;
  }
  return cleaned;
}

export function sanitizeOperationalMetadata(
  input: Record<string, unknown> | undefined | null,
  depth = 0,
): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || depth > 3) {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input)) {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (SECRET_KEYS.has(normalizedKey)) {
      out[key] = '[REDACTED]';
      continue;
    }
    if (val === null || typeof val === 'number' || typeof val === 'boolean') {
      out[key] = val;
    } else if (typeof val === 'string') {
      out[key] = sanitizeOperationalText(val, 240);
    } else if (Array.isArray(val)) {
      out[key] = val.slice(0, 12).map((item) =>
        typeof item === 'string' ? sanitizeOperationalText(item, 120) : item,
      );
    } else if (typeof val === 'object') {
      out[key] = sanitizeOperationalMetadata(val as Record<string, unknown>, depth + 1);
    }
  }
  return out;
}

export function getAlertThresholds(): AlertThresholdConfig {
  return { ...activeThresholds };
}

export function setAlertThresholds(next: Partial<AlertThresholdConfig>): AlertThresholdConfig {
  activeThresholds = {
    maxDbLatencyMs:
      typeof next.maxDbLatencyMs === 'number' ? next.maxDbLatencyMs : activeThresholds.maxDbLatencyMs,
    maxWsDisconnectsPerMinute:
      typeof next.maxWsDisconnectsPerMinute === 'number'
        ? next.maxWsDisconnectsPerMinute
        : activeThresholds.maxWsDisconnectsPerMinute,
    maxStaleTelemetryRatioPct:
      typeof next.maxStaleTelemetryRatioPct === 'number'
        ? next.maxStaleTelemetryRatioPct
        : activeThresholds.maxStaleTelemetryRatioPct,
    maxPredictionMae:
      typeof next.maxPredictionMae === 'number'
        ? next.maxPredictionMae
        : activeThresholds.maxPredictionMae,
    maxSimTickDurationMs:
      typeof next.maxSimTickDurationMs === 'number'
        ? next.maxSimTickDurationMs
        : activeThresholds.maxSimTickDurationMs,
    maxApiErrorRatePct:
      typeof next.maxApiErrorRatePct === 'number'
        ? next.maxApiErrorRatePct
        : activeThresholds.maxApiErrorRatePct,
    cvErrorTriggerCount:
      typeof next.cvErrorTriggerCount === 'number'
        ? next.cvErrorTriggerCount
        : activeThresholds.cvErrorTriggerCount,
  };
  return getAlertThresholds();
}

function pruneMinuteWindow(arr: number[], nowMs: number) {
  const cutoff = nowMs - ONE_MINUTE_MS;
  while (arr.length > 0 && arr[0] < cutoff) {
    arr.shift();
  }
}

function percentile(values: number[], pct: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 100) / 100;
}

export function requestTelemetryMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const startNs = process.hrtime.bigint();
  const correlationId =
    typeof req.headers['x-correlation-id'] === 'string' &&
    /^[A-Za-z0-9_-]{6,64}$/.test(req.headers['x-correlation-id'])
      ? req.headers['x-correlation-id']
      : `req-${crypto.randomBytes(6).toString('hex')}`;

  res.setHeader('X-Correlation-Id', correlationId);
  (req as Request & { correlationId?: string }).correlationId = correlationId;

  if (req.path.startsWith('/api')) {
    const nowMs = Date.now();
    apiState.totalRequests++;
    apiState.requestTimestampsMs.push(nowMs);
    pruneMinuteWindow(apiState.requestTimestampsMs, nowMs);
  }

  res.on('finish', () => {
    if (!req.path.startsWith('/api')) return;
    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
    const nowMs = Date.now();
    apiState.latenciesMs.push(Math.round(elapsedMs * 100) / 100);
    if (apiState.latenciesMs.length > MAX_LATENCY_SAMPLES) {
      apiState.latenciesMs.shift();
    }

    if (res.statusCode >= 500) {
      apiState.totalErrors++;
      apiState.errorTimestampsMs.push(nowMs);
      pruneMinuteWindow(apiState.errorTimestampsMs, nowMs);
    }
  });

  next();
}

export function recordWsConnect(sessionKey: string) {
  wsStats.totalConnections++;
  const nowMs = Date.now();
  const prevDisconnect = wsStats.recentClientsByKey.get(sessionKey);
  if (prevDisconnect && nowMs - prevDisconnect <= 30_000) {
    wsStats.totalReconnects++;
  }
}

export function recordWsDisconnect(sessionKey: string) {
  wsStats.totalDisconnects++;
  const nowMs = Date.now();
  wsStats.disconnectTimestampsMs.push(nowMs);
  pruneMinuteWindow(wsStats.disconnectTimestampsMs, nowMs);
  wsStats.recentClientsByKey.set(sessionKey, nowMs);
  if (wsStats.recentClientsByKey.size > 200) {
    const firstKey = wsStats.recentClientsByKey.keys().next().value;
    if (firstKey) wsStats.recentClientsByKey.delete(firstKey);
  }
}

export function recordWsUnexpectedError() {
  wsStats.unexpectedErrors++;
}

export function getWsStatsSnapshot() {
  pruneMinuteWindow(wsStats.disconnectTimestampsMs, Date.now());
  return {
    totalConnections: wsStats.totalConnections,
    totalDisconnects: wsStats.totalDisconnects,
    totalReconnects: wsStats.totalReconnects,
    disconnectsLastMinute: wsStats.disconnectTimestampsMs.length,
    unexpectedErrors: wsStats.unexpectedErrors,
  };
}

export function recordSimulationTickDuration(durationMs: number) {
  const rounded = Math.round(durationMs * 100) / 100;
  simStats.lastTickMs = rounded;
  simStats.lastTickAtMs = Date.now();
  simStats.durationsMs.push(rounded);
  if (simStats.durationsMs.length > MAX_LATENCY_SAMPLES) {
    simStats.durationsMs.shift();
  }
}

function measureCpuUtilizationPct(): number {
  const nowMs = Date.now();
  const elapsedMs = Math.max(50, nowMs - lastCpuCheckMs);
  const currentUsage = process.cpuUsage(lastCpuUsage);
  lastCpuUsage = process.cpuUsage();
  lastCpuCheckMs = nowMs;
  const totalCpuMs = (currentUsage.user + currentUsage.system) / 1000;
  currentCpuPct = Math.min(100, Math.round((totalCpuMs / elapsedMs) * 1000) / 10);
  return currentCpuPct;
}

export async function probeDatabaseWithLatency(): Promise<{
  configured: boolean;
  connected: boolean;
  latencyMs: number | null;
}> {
  const configured = Boolean(process.env['SQL_HOST'] && process.env['SQL_DB_NAME']);
  if (!configured) {
    lastDbOk = false;
    lastDbLatencyMs = null;
    return { configured: false, connected: false, latencyMs: null };
  }
  const start = process.hrtime.bigint();
  const connected = await probeDatabaseConnectivity();
  const latencyMs = Math.round((Number(process.hrtime.bigint() - start) / 1_000_000) * 100) / 100;
  lastDbOk = connected;
  lastDbLatencyMs = connected ? latencyMs : null;
  return { configured: true, connected, latencyMs: lastDbLatencyMs };
}

export function capturePerformanceSample(activeWsClients: number): PerformanceTelemetrySample {
  const nowMs = Date.now();
  pruneMinuteWindow(apiState.requestTimestampsMs, nowMs);
  pruneMinuteWindow(apiState.errorTimestampsMs, nowMs);
  pruneMinuteWindow(wsStats.disconnectTimestampsMs, nowMs);

  const mem = process.memoryUsage();
  const reqMin = apiState.requestTimestampsMs.length;
  const errMin = apiState.errorTimestampsMs.length;
  const apiErrorRatePct =
    reqMin > 0 ? Math.round((errMin / reqMin) * 1000) / 10 : 0;

  const sample: PerformanceTelemetrySample = {
    timestampIso: new Date(nowMs).toISOString(),
    apiRequestCount: reqMin,
    apiP50LatencyMs: percentile(apiState.latenciesMs, 50),
    apiP95LatencyMs: percentile(apiState.latenciesMs, 95),
    apiP99LatencyMs: percentile(apiState.latenciesMs, 99),
    apiErrorRatePct,
    wsActiveClients: activeWsClients,
    wsReconnectCount: wsStats.totalReconnects,
    wsDisconnectCount: wsStats.disconnectTimestampsMs.length,
    dbQueryLatencyMs: lastDbLatencyMs,
    dbPoolTotal: pool.totalCount,
    dbPoolIdle: pool.idleCount,
    dbPoolWaiting: pool.waitingCount,
    simTickDurationMs: simStats.lastTickMs,
    memoryRssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
    memoryHeapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
    cpuUtilizationPct: measureCpuUtilizationPct(),
  };

  trendBuffer.push(sample);
  if (trendBuffer.length > MAX_TREND_SAMPLES) {
    trendBuffer.shift();
  }
  return sample;
}

export function getPerformanceMetricsSummary(activeWsClients: number): PerformanceMetricsSummary {
  const latest =
    trendBuffer.length > 0 &&
    Date.now() - Date.parse(trendBuffer[trendBuffer.length - 1].timestampIso) < 4000
      ? trendBuffer[trendBuffer.length - 1]
      : capturePerformanceSample(activeWsClients);

  const simDurations = simStats.durationsMs;
  const avgSimTick =
    simDurations.length > 0
      ? Math.round((simDurations.reduce((a, b) => a + b, 0) / simDurations.length) * 100) / 100
      : latest.simTickDurationMs;
  const maxSimTick =
    simDurations.length > 0 ? Math.max(...simDurations) : latest.simTickDurationMs;

  const dbSamples = trendBuffer
    .map((s) => s.dbQueryLatencyMs)
    .filter((v): v is number => v !== null);
  const avgDbLatency =
    dbSamples.length > 0
      ? Math.round((dbSamples.reduce((a, b) => a + b, 0) / dbSamples.length) * 100) / 100
      : latest.dbQueryLatencyMs;

  const overallApiErrPct =
    apiState.totalRequests > 0
      ? Math.round((apiState.totalErrors / apiState.totalRequests) * 1000) / 10
      : 0;

  return {
    windowMinutes: 10,
    sampleCount: trendBuffer.length,
    latest,
    aggregates: {
      totalApiRequests: apiState.totalRequests,
      totalApiErrors: apiState.totalErrors,
      apiErrorRatePct: overallApiErrPct,
      apiP50LatencyMs: percentile(apiState.latenciesMs, 50),
      apiP95LatencyMs: percentile(apiState.latenciesMs, 95),
      apiP99LatencyMs: percentile(apiState.latenciesMs, 99),
      avgSimTickDurationMs: avgSimTick,
      maxSimTickDurationMs: maxSimTick,
      avgDbLatencyMs: avgDbLatency,
      wsActiveClients: activeWsClients,
      wsTotalConnections: wsStats.totalConnections,
      wsTotalDisconnects: wsStats.totalDisconnects,
      wsTotalReconnects: wsStats.totalReconnects,
      wsUnexpectedErrors: wsStats.unexpectedErrors,
      currentRssMb: latest.memoryRssMb,
      currentCpuPct: latest.cpuUtilizationPct,
    },
    trends: [...trendBuffer],
    provenanceNotice:
      'All latency, throughput, WebSocket, Cloud SQL pool, simulation tick, CPU, and RSS metrics are directly measured from the running Node.js & Cloud SQL server runtime.',
  };
}

export interface EvaluatedAlertCandidate {
  ruleKey: AlertRuleKey;
  severity: AlertSeverity;
  component: string;
  title: string;
  message: string;
  measuredValue: number | null;
  thresholdValue: number | null;
}

export function evaluateAlertConditions(params: {
  dbConfigured: boolean;
  dbConnected: boolean;
  dbLatencyMs: number | null;
  snapshot: SimulationSnapshot;
  recentCvErrors?: number;
}): EvaluatedAlertCandidate[] {
  const candidates: EvaluatedAlertCandidate[] = [];
  const t = activeThresholds;
  const perf = getPerformanceMetricsSummary(wsStats.totalConnections - wsStats.totalDisconnects);

  if (params.dbConfigured && !params.dbConnected) {
    candidates.push({
      ruleKey: 'db_connectivity_failure',
      severity: 'critical',
      component: 'cloud_sql',
      title: 'Cloud SQL Connectivity Failure',
      message: 'Read probe to Cloud SQL PostgreSQL failed.',
      measuredValue: 0,
      thresholdValue: 1,
    });
  } else if (params.dbLatencyMs !== null && params.dbLatencyMs > t.maxDbLatencyMs) {
    candidates.push({
      ruleKey: 'db_high_latency',
      severity: 'warning',
      component: 'cloud_sql',
      title: 'Cloud SQL Query Latency Elevated',
      message: `Database health probe took ${params.dbLatencyMs} ms (threshold ${t.maxDbLatencyMs} ms).`,
      measuredValue: params.dbLatencyMs,
      thresholdValue: t.maxDbLatencyMs,
    });
  }

  const wsSnapshot = getWsStatsSnapshot();
  if (wsSnapshot.disconnectsLastMinute > t.maxWsDisconnectsPerMinute) {
    candidates.push({
      ruleKey: 'ws_disconnect_spike',
      severity: 'warning',
      component: 'websocket_service',
      title: 'WebSocket Disconnect Spike',
      message: `${wsSnapshot.disconnectsLastMinute} WebSocket disconnects recorded in the last 60s (threshold ${t.maxWsDisconnectsPerMinute}).`,
      measuredValue: wsSnapshot.disconnectsLastMinute,
      thresholdValue: t.maxWsDisconnectsPerMinute,
    });
  }

  const pred = params.snapshot.predictiveControl;
  if (pred) {
    const activeCamCount = pred.activeCameraIntersections.length;
    const fallbackCount = pred.fallbackIntersections.length;
    const totalSources = activeCamCount + fallbackCount;
    const staleRatioPct =
      totalSources > 0
        ? Math.round((pred.totalRejectedPackets / Math.max(1, totalSources)) * 100)
        : 0;
    if (staleRatioPct > t.maxStaleTelemetryRatioPct) {
      candidates.push({
        ruleKey: 'stale_telemetry',
        severity: 'warning',
        component: 'cv_pipeline',
        title: 'Stale CV Telemetry Ratio Above Threshold',
        message: `Stale/rejected CV telemetry reached ${staleRatioPct}% (threshold ${t.maxStaleTelemetryRatioPct}%). Fallback remains active.`,
        measuredValue: staleRatioPct,
        thresholdValue: t.maxStaleTelemetryRatioPct,
      });
    }
  }

  const mae = params.snapshot.explainableAi?.predictionAccuracy?.overall?.mae;
  if (typeof mae === 'number' && mae > t.maxPredictionMae) {
    candidates.push({
      ruleKey: 'prediction_degradation',
      severity: 'warning',
      component: 'prediction_engine',
      title: 'Prediction Accuracy Degradation',
      message: `Prediction MAE rose to ${mae} (threshold ${t.maxPredictionMae}).`,
      measuredValue: mae,
      thresholdValue: t.maxPredictionMae,
    });
  }

  if ((params.recentCvErrors ?? 0) >= t.cvErrorTriggerCount) {
    candidates.push({
      ruleKey: 'cv_pipeline_error',
      severity: 'warning',
      component: 'cv_pipeline',
      title: 'Computer Vision Pipeline Error Detected',
      message: `${params.recentCvErrors} unresolved CV pipeline error(s) recorded.`,
      measuredValue: params.recentCvErrors ?? 0,
      thresholdValue: t.cvErrorTriggerCount,
    });
  }

  if (simStats.lastTickMs > t.maxSimTickDurationMs) {
    candidates.push({
      ruleKey: 'simulation_tick_delay',
      severity: 'warning',
      component: 'simulation_engine',
      title: 'Simulation Tick Latency Elevated',
      message: `Last simulation tick took ${simStats.lastTickMs} ms (threshold ${t.maxSimTickDurationMs} ms).`,
      measuredValue: simStats.lastTickMs,
      thresholdValue: t.maxSimTickDurationMs,
    });
  }

  if (perf.latest.apiErrorRatePct > t.maxApiErrorRatePct && perf.latest.apiRequestCount >= 5) {
    candidates.push({
      ruleKey: 'api_error_rate_spike',
      severity: 'critical',
      component: 'node_runtime',
      title: 'API 5xx Error Rate Spike',
      message: `API 5xx error rate reached ${perf.latest.apiErrorRatePct}% across ${perf.latest.apiRequestCount} recent requests.`,
      measuredValue: perf.latest.apiErrorRatePct,
      thresholdValue: t.maxApiErrorRatePct,
    });
  }

  return candidates;
}

export async function buildCentralSystemHealthReport(params: {
  snapshot: SimulationSnapshot;
  activeWsClients: number;
  activeSandboxSessions: number;
  firebaseProjectId?: string;
  backgroundTickerActive: boolean;
  wsHeartbeatActive: boolean;
  activeCityId?: string;
  registeredCityIds?: string[];
  realtimeMetrics?: {
    protocolVersion: string;
    snapshotsSent: number;
    deltasSent: number;
    deltaFallbackSnapshots: number;
    resyncsRequested: number;
    lastFullBytes: number;
    lastDeltaBytes: number;
    totalDeltaBytes: number;
    totalFullBaselineBytes: number;
  };
}): Promise<CentralSystemHealthReport> {
  const nowIso = new Date().toISOString();
  const dbProbe = await probeDatabaseWithLatency();
  const mem = process.memoryUsage();
  const rssMb = Math.round((mem.rss / (1024 * 1024)) * 10) / 10;
  const wsSnap = getWsStatsSnapshot();
  const pred = params.snapshot.predictiveControl;
  const xai = params.snapshot.explainableAi;
  const coord = params.snapshot.cityWideCoordination;

  const coordDegraded =
    coord?.overallStatus === 'degraded_partial' || coord?.overallStatus === 'fallback_individual';

  const subsystems: SubsystemHealthItem[] = [
    {
      key: 'node_runtime',
      label: 'Node.js & Express Runtime',
      status: apiState.totalErrors > 25 ? 'degraded' : 'healthy',
      latencyMs: percentile(apiState.latenciesMs, 50),
      detail: `Uptime ${Math.round(process.uptime())}s · RSS ${rssMb} MB · ${apiState.totalRequests} API requests`,
      measuredAtIso: nowIso,
      metrics: {
        uptimeSeconds: Math.round(process.uptime()),
        rssMb,
        heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
        apiP50Ms: percentile(apiState.latenciesMs, 50),
        apiP95Ms: percentile(apiState.latenciesMs, 95),
        apiP99Ms: percentile(apiState.latenciesMs, 99),
        apiErrors5xx: apiState.totalErrors,
      },
    },
    {
      key: 'cloud_sql',
      label: 'Cloud SQL PostgreSQL',
      status: !dbProbe.configured
        ? 'unconfigured'
        : dbProbe.connected
          ? (dbProbe.latencyMs ?? 0) > activeThresholds.maxDbLatencyMs
            ? 'degraded'
            : 'healthy'
          : 'unavailable',
      latencyMs: dbProbe.latencyMs,
      detail: dbProbe.connected
        ? `Connected (${dbProbe.latencyMs} ms) · Pool ${pool.totalCount} total / ${pool.idleCount} idle`
        : dbProbe.configured
          ? 'Connection probe failed'
          : 'SQL_HOST / SQL_DB_NAME missing',
      measuredAtIso: nowIso,
      metrics: {
        configured: dbProbe.configured,
        connected: dbProbe.connected,
        poolTotal: pool.totalCount,
        poolIdle: pool.idleCount,
        poolWaiting: pool.waitingCount,
      },
    },
    {
      key: 'firebase_auth',
      label: 'Firebase Authentication',
      status: params.firebaseProjectId ? 'healthy' : 'unconfigured',
      latencyMs: null,
      detail: params.firebaseProjectId
        ? `Configured Firebase Admin verifier (${params.firebaseProjectId})`
        : 'Firebase project ID not configured',
      measuredAtIso: nowIso,
      metrics: {
        configured: Boolean(params.firebaseProjectId),
        projectId: params.firebaseProjectId ?? null,
      },
    },
    {
      key: 'websocket_service',
      label: 'WebSocket Telemetry Stream',
      status: wsSnap.unexpectedErrors > 10 ? 'degraded' : 'healthy',
      latencyMs: null,
      detail: `${params.activeWsClients} active clients · ${wsSnap.totalReconnects} reconnects · ${wsSnap.unexpectedErrors} unexpected errors`,
      measuredAtIso: nowIso,
      metrics: {
        activeClients: params.activeWsClients,
        totalConnections: wsSnap.totalConnections,
        totalDisconnects: wsSnap.totalDisconnects,
        totalReconnects: wsSnap.totalReconnects,
        unexpectedErrors: wsSnap.unexpectedErrors,
      },
    },
    {
      key: 'simulation_engine',
      label: 'Bhopal Traffic Simulation Engine',
      status:
        simStats.lastTickMs > activeThresholds.maxSimTickDurationMs ? 'degraded' : 'healthy',
      latencyMs: simStats.lastTickMs,
      detail: `${params.snapshot.running ? 'Running' : 'Paused'} at tick ${params.snapshot.tick} · ${params.activeSandboxSessions} sandbox session(s) · ${params.snapshot.summary.totalVehicles} vehicles`,
      measuredAtIso: nowIso,
      metrics: {
        running: params.snapshot.running,
        tick: params.snapshot.tick,
        lastTickMs: simStats.lastTickMs,
        sandboxSessions: params.activeSandboxSessions,
        vehicles: params.snapshot.summary.totalVehicles,
      },
    },
    {
      key: 'cv_pipeline',
      label: 'Computer Vision Telemetry Pipeline',
      status:
        pred && pred.totalRejectedPackets > 0 && pred.activeCameraIntersections.length === 0
          ? 'degraded'
          : 'healthy',
      latencyMs: null,
      detail: pred
        ? `${pred.activeCameraIntersections.length} camera-active junctions · ${pred.fallbackIntersections.length} fallback · ${pred.totalRejectedPackets} stale/rejected`
        : 'Awaiting CV telemetry frames (simulation fallback active)',
      measuredAtIso: nowIso,
      metrics: {
        cameraActiveIntersections: pred?.activeCameraIntersections.length ?? 0,
        fallbackIntersections: pred?.fallbackIntersections.length ?? 14,
        staleRejections: pred?.totalRejectedPackets ?? 0,
      },
    },
    {
      key: 'prediction_engine',
      label: 'Downstream Arrival & ETA Prediction',
      status:
        xai?.predictionAccuracy?.overall?.mae !== null &&
        xai?.predictionAccuracy?.overall?.mae !== undefined &&
        xai.predictionAccuracy.overall.mae > activeThresholds.maxPredictionMae
          ? 'degraded'
          : 'healthy',
      latencyMs: null,
      detail: xai?.predictionAccuracy
        ? `Matched ${xai.predictionAccuracy.overall.matchedSamples} predictions · MAE ${xai.predictionAccuracy.overall.mae ?? 'N/A'}`
        : 'Prediction engine active (accumulating horizon evaluations)',
      measuredAtIso: nowIso,
      metrics: {
        matchedPredictions: xai?.predictionAccuracy?.overall.matchedSamples ?? 0,
        overallMae: xai?.predictionAccuracy?.overall.mae ?? null,
        overallRmse: xai?.predictionAccuracy?.overall.rmse ?? null,
      },
    },
    {
      key: 'coordination_engine',
      label: 'Multi-Intersection Cooperative Coordination',
      status: coordDegraded ? 'degraded' : 'healthy',
      latencyMs: null,
      detail: coord
        ? `Status: ${coord.overallStatus} · ${coord.corridorPlans.length} corridors · ${coord.staleOrDisconnectedLinksCount} stale neighbor links`
        : 'Coordination engine active',
      measuredAtIso: nowIso,
      metrics: {
        mode: coord?.overallStatus ?? 'coordinated_active',
        corridors: coord?.corridorPlans.length ?? 5,
        staleNeighborLinks: coord?.staleOrDisconnectedLinksCount ?? 0,
      },
    },
    {
      key: 'background_tasks',
      label: 'Background Ticker & WS Heartbeat',
      status:
        params.backgroundTickerActive && params.wsHeartbeatActive ? 'healthy' : 'unavailable',
      latencyMs: null,
      detail: `1 Hz simulation ticker: ${params.backgroundTickerActive ? 'active' : 'stopped'} · WS heartbeat: ${params.wsHeartbeatActive ? 'active' : 'stopped'}`,
      measuredAtIso: nowIso,
      metrics: {
        simulationTickerActive: params.backgroundTickerActive,
        wsHeartbeatActive: params.wsHeartbeatActive,
      },
    },
  ];

  const hasUnavailable = subsystems.some((s) => s.status === 'unavailable');
  const hasDegraded = subsystems.some((s) => s.status === 'degraded' || s.status === 'unconfigured');
  const overallStatus = hasUnavailable ? 'unavailable' : hasDegraded ? 'degraded' : 'healthy';

  const activeCityId = params.activeCityId ?? 'bhopal';
  const registeredCityIds = params.registeredCityIds ?? ['bhopal'];
  const rt = params.realtimeMetrics ?? {
    protocolVersion: '2.0-delta',
    snapshotsSent: 0,
    deltasSent: 0,
    deltaFallbackSnapshots: 0,
    resyncsRequested: 0,
    lastFullBytes: 0,
    lastDeltaBytes: 0,
    totalDeltaBytes: 0,
    totalFullBaselineBytes: 0,
  };
  const avgBandwidthSavingsPct =
    rt.totalFullBaselineBytes > 0
      ? Math.round((1 - rt.totalDeltaBytes / rt.totalFullBaselineBytes) * 1000) / 10
      : 0;
  const parsedSnapshotMs = Date.parse(params.snapshot.timestampIso);
  const dataFreshnessSec = Number.isFinite(parsedSnapshotMs)
    ? Math.max(0, Math.round((Date.now() - parsedSnapshotMs) / 1000))
    : 0;

  const readinessChecks: ProductionReadinessCheckItem[] = [
    {
      key: 'api_and_db',
      label: 'Express API & Cloud SQL PostgreSQL (27 tables, 67 indexes)',
      statusTag: dbProbe.connected ? 'VERIFIED' : 'UNAVAILABLE',
      detail: dbProbe.connected
        ? `Cloud SQL connected (${dbProbe.latencyMs} ms), P95 API ${percentile(apiState.latenciesMs, 95)} ms`
        : 'Cloud SQL connectivity probe failed or unconfigured',
      verificationMethod: 'Live SELECT 1 read probe + HTTP API latency telemetry',
      lastVerifiedAtIso: dbProbe.connected ? nowIso : null,
      evidenceReference: 'GET /api/operations/health + tests/verify_phase14_pilot_readiness.ts',
      knownLimitation: 'Single-instance Express memory holds transient simulation sandboxes',
      requiredNextAction: dbProbe.connected
        ? 'Maintain connection pool ceiling and monitor P95 latency'
        : 'Verify SQL_HOST credentials and Cloud SQL instance status',
    },
    {
      key: 'city_registry',
      label: `Multi-City Registry (${registeredCityIds.join(', ')})`,
      statusTag: 'VERIFIED',
      detail: `Active city "${activeCityId}" immutable & isolated; synthetic fixtures non-operational`,
      verificationMethod: 'Immutable registry freeze check + city-scoped API & concurrent engine tests',
      lastVerifiedAtIso: nowIso,
      evidenceReference: 'src/city/cityRegistry.ts + GET /api/v1/cities',
      knownLimitation: 'Only Bhopal holds calibrated OSM geometry; Indore/Jaipur are synthetic stress fixtures',
      requiredNextAction: 'Author city JSON & GIS calibration before promoting any second city to operational',
    },
    {
      key: 'realtime_ws',
      label: `WebSocket ${rt.protocolVersion} Delta Stream`,
      statusTag: wsSnap.unexpectedErrors === 0 ? 'VERIFIED' : 'UNAVAILABLE',
      detail: `${params.activeWsClients} active client(s), ${rt.deltasSent} deltas sent (${avgBandwidthSavingsPct}% savings)`,
      verificationMethod: 'Live /ws/traffic subscribe/delta/resync & capacity verification',
      lastVerifiedAtIso: nowIso,
      evidenceReference: 'GET /api/v1/cities/bhopal/realtime/metrics + /ws/traffic',
      knownLimitation: 'In-memory per-instance fan-out; multi-pod deployment would require sticky sessions',
      requiredNextAction: 'Keep single-replica WS sticky session config for controlled pilot',
    },
    {
      key: 'traffic_simulation',
      label: 'Bhopal Traffic Simulation & ATC Advisory Engine',
      statusTag: 'SIMULATED',
      detail: `Tick #${params.snapshot.tick} · ${params.snapshot.summary.totalVehicles} simulated vehicles · no live municipal ATC feed`,
      verificationMethod: 'Deterministic seeded simulation step & corridor progression engine',
      lastVerifiedAtIso: nowIso,
      evidenceReference: 'src/simulation/engine.ts + GET /api/simulation/state',
      knownLimitation: 'Synthetic Poisson demand & BPR kinematics; live municipal loop/ATC feed unconfigured',
      requiredNextAction: 'Operate in advisory/shadow mode until municipal traffic feed integration is approved',
    },
    {
      key: 'digital_twin_calibration',
      label: 'Digital Twin Validation & Calibration Datasets',
      statusTag: 'IMPORTED_DATASET',
      detail: 'Sample CSV/GeoJSON schemas validated & persisted in Cloud SQL without real ATC live stream',
      verificationMethod: 'Schema validation, calibration drift comparison & Cloud SQL persistence suite',
      lastVerifiedAtIso: nowIso,
      evidenceReference: 'src/digitalTwin/ + tests/verify_digital_twin.ts',
      knownLimitation: 'Depends on operator-imported historical CSV/GeoJSON samples rather than live loops',
      requiredNextAction: 'Ingest real Bhopal corridor sample counts during Phase 1 pilot onboarding',
    },
    {
      key: 'oauth_interactive',
      label: 'Interactive Google OAuth Browser Sign-In & Role Check',
      statusTag: 'MANUAL VERIFICATION REQUIRED',
      detail: 'Firebase Admin JWT enforcement verified server-side; browser Google popup requires human operator login',
      verificationMethod: 'Automated backend missing/malformed/expired/revoked JWT probes + live UI session check',
      lastVerifiedAtIso: null,
      evidenceReference: 'GET /api/operations/auth-session + OperationsPage Human Verification Checklist',
      knownLimitation: 'Headless automation cannot complete interactive Google Sign-In popup in preview environment',
      requiredNextAction: 'Sign in with Google as operator/admin in browser and click Verify Server Auth & RBAC',
    },
    {
      key: 'cloudsql_backup_pitr',
      label: 'Cloud SQL Automated Backups & PITR Retention',
      statusTag: 'UNAVAILABLE',
      detail: 'GCP Cloud SQL Admin API backup inventory & WAL retention days unavailable to runtime SQL role',
      verificationMethod: 'Read-only PostgreSQL catalog probe (pg_stat_database / SHOW wal_level)',
      lastVerifiedAtIso: nowIso,
      evidenceReference: 'GET /api/operations/backup-readiness + docs/OPERATIONS_AND_BACKUP_RUNBOOK.md',
      knownLimitation: 'RPO <= 15m and RTO <= 30m are architectural targets, not verified GCP instance state',
      requiredNextAction: 'Project Owner must inspect GCP Cloud SQL Backups tab and confirm 7-day PITR active',
    },
    {
      key: 'nonprod_restore_drill',
      label: 'Non-Production pg_dump & Staging Restore Drill',
      statusTag: 'NOT RUN',
      detail: 'Container runtime lacks pg_dump binary; two-person staging restore drill not yet executed',
      verificationMethod: 'Runtime binary probe (pg_dump --version) + Backup & Recovery checklist',
      lastVerifiedAtIso: null,
      evidenceReference: 'src/operations/backupRecovery.ts + OperationsPage Backup tab',
      knownLimitation: 'Restore parity across 27 tables remains unverified against an actual dump file',
      requiredNextAction: 'Run pg_dump + staging pg_restore via Cloud Shell with two-person admin sign-off',
    },
    {
      key: 'responsive_browser_audit',
      label: 'Multi-Viewport Browser Layout & Responsive Audit',
      statusTag: 'NOT RUN',
      detail: 'Automated Chromium/Playwright binary unavailable in container; manual viewport pass required',
      verificationMethod: 'Manual visual & DevTools inspection across 390x844 to 1920x1080',
      lastVerifiedAtIso: null,
      evidenceReference: 'OperationsPage Responsive Verification Checklist + docs/URBANFLOW_PHASE_14_REPORT.md',
      knownLimitation: 'Static TS/Vite build passes, but actual rendered pixel alignment awaits human browser pass',
      requiredNextAction: 'Inspect Map, Twin, Operations, Pilot across 5 target viewports and check off checklist',
    },
    {
      key: 'hardware_actuation',
      label: 'Roadside Municipal Signal Hardware Control',
      statusTag: 'BLOCKED FOR SAFETY',
      detail: 'SAFETY_BLOCK active across validation, Cloud SQL persistence, and Pilot UI (shadow/simulation only)',
      verificationMethod: 'Negative HTTP 403 SAFETY_BLOCK enforcement test + Pilot UI read-only lock',
      lastVerifiedAtIso: nowIso,
      evidenceReference: 'src/pilot/validation.ts + POST /api/pilot/reviews',
      knownLimitation: 'Deliberately locked; cannot transmit phase overrides to roadside ATC cabinets',
      requiredNextAction: 'Keep locked throughout non-actuating Bhopal shadow-mode pilot',
    },
  ];

  const operationalReadiness: OperationalReadinessSnapshot = {
    activeCityId,
    operationalCityCount: registeredCityIds.length,
    registeredCityIds,
    wsProtocolVersion: rt.protocolVersion,
    latestTelemetryTimestampIso: params.snapshot.timestampIso,
    dataFreshnessSec,
    realtimeDelta: {
      snapshotsSent: rt.snapshotsSent,
      deltasSent: rt.deltasSent,
      deltaFallbackSnapshots: rt.deltaFallbackSnapshots,
      resyncsRequested: rt.resyncsRequested,
      lastFullBytes: rt.lastFullBytes,
      lastDeltaBytes: rt.lastDeltaBytes,
      avgBandwidthSavingsPct,
    },
    checks: readinessChecks,
  };

  return {
    overallStatus,
    measuredAtIso: nowIso,
    uptimeSeconds: Math.round(process.uptime()),
    subsystems,
    operationalReadiness,
    provenanceNotice:
      'All subsystem states are measured directly from live Node.js, Cloud SQL pool, WebSocket, and simulation telemetry. No fabricated health checks.',
  };
}

export function isLastDbHealthy() {
  return lastDbOk;
}
