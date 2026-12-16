export type SubsystemHealthState =
  | 'healthy'
  | 'degraded'
  | 'unavailable'
  | 'unconfigured';

export interface SubsystemHealthItem {
  key:
    | 'node_runtime'
    | 'cloud_sql'
    | 'firebase_auth'
    | 'websocket_service'
    | 'simulation_engine'
    | 'cv_pipeline'
    | 'prediction_engine'
    | 'coordination_engine'
    | 'background_tasks';
  label: string;
  status: SubsystemHealthState;
  latencyMs: number | null;
  detail: string;
  measuredAtIso: string;
  metrics: Record<string, string | number | boolean | null>;
}

export interface CentralSystemHealthReport {
  overallStatus: 'healthy' | 'degraded' | 'unavailable';
  measuredAtIso: string;
  uptimeSeconds: number;
  subsystems: SubsystemHealthItem[];
  provenanceNotice: string;
}

export interface PerformanceTelemetrySample {
  timestampIso: string;
  apiRequestCount: number;
  apiP50LatencyMs: number;
  apiP95LatencyMs: number;
  apiErrorRatePct: number;
  wsActiveClients: number;
  wsReconnectCount: number;
  wsDisconnectCount: number;
  dbQueryLatencyMs: number | null;
  dbPoolTotal: number;
  dbPoolIdle: number;
  dbPoolWaiting: number;
  simTickDurationMs: number;
  memoryRssMb: number;
  memoryHeapUsedMb: number;
  cpuUtilizationPct: number;
}

export interface PerformanceMetricsSummary {
  windowMinutes: number;
  sampleCount: number;
  latest: PerformanceTelemetrySample;
  aggregates: {
    totalApiRequests: number;
    totalApiErrors: number;
    apiErrorRatePct: number;
    apiP50LatencyMs: number;
    apiP95LatencyMs: number;
    avgSimTickDurationMs: number;
    maxSimTickDurationMs: number;
    avgDbLatencyMs: number | null;
    wsActiveClients: number;
    wsTotalConnections: number;
    wsTotalDisconnects: number;
    wsTotalReconnects: number;
    wsUnexpectedErrors: number;
    currentRssMb: number;
    currentCpuPct: number;
  };
  trends: PerformanceTelemetrySample[];
  provenanceNotice: string;
}

export type AlertSeverity = 'info' | 'warning' | 'critical';
export type AlertStatus = 'open' | 'acknowledged' | 'resolved';

export type AlertRuleKey =
  | 'db_connectivity_failure'
  | 'db_high_latency'
  | 'ws_disconnect_spike'
  | 'stale_telemetry'
  | 'cv_pipeline_error'
  | 'prediction_degradation'
  | 'simulation_tick_delay'
  | 'api_error_rate_spike';

export interface AlertThresholdConfig {
  maxDbLatencyMs: number;
  maxWsDisconnectsPerMinute: number;
  maxStaleTelemetryRatioPct: number;
  maxPredictionMae: number;
  maxSimTickDurationMs: number;
  maxApiErrorRatePct: number;
  cvErrorTriggerCount: number;
}

export interface OperationalAlertRecord {
  id: number;
  userId: number | null;
  ruleKey: AlertRuleKey;
  severity: AlertSeverity;
  status: AlertStatus;
  component: string;
  title: string;
  message: string;
  measuredValue: number | null;
  thresholdValue: number | null;
  acknowledgedByUid: string | null;
  acknowledgedByEmail: string | null;
  acknowledgedAt: string | null;
  resolvedByUid: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OperationalErrorRecord {
  id: number;
  userId: number | null;
  severity: 'warning' | 'error' | 'critical';
  component: string;
  errorCode: string;
  message: string;
  correlationId: string | null;
  endpoint: string | null;
  httpMethod: string | null;
  statusCode: number | null;
  occurrenceCount: number;
  resolved: boolean;
  resolvedAt: string | null;
  lastOccurredAt: string;
  createdAt: string;
}

export interface AuditLogRecord {
  id: number;
  actorUserId: number | null;
  actorUid: string;
  actorEmail: string;
  actorRole: 'admin' | 'operator';
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string;
  details: Record<string, unknown>;
  correlationId: string | null;
  createdAt: string;
}

export interface BackupReadinessReport {
  checkedAtIso: string;
  databaseConfigured: boolean;
  readOnlyProbeSucceeded: boolean;
  databaseName: string | null;
  postgresVersion: string | null;
  databaseSizeBytes: number | null;
  inRecoveryMode: boolean | null;
  activeConnections: number | null;
  commitsTotal: number | null;
  rollbacksTotal: number | null;
  walLevel: string | null;
  walLevelNotice: string;
  rpoTargetMinutes: number;
  rtoTargetMinutes: number;
  cadenceDescription: string;
  targetCaveat: string;
  nonProductionRestoreRunbook: string[];
  probeWarning: string | null;
}
