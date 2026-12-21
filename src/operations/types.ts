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

export type ProductionReadinessStatusTag =
  | 'VERIFIED'
  | 'SIMULATED'
  | 'IMPORTED_DATASET'
  | 'MANUAL VERIFICATION REQUIRED'
  | 'NOT RUN'
  | 'UNAVAILABLE'
  | 'BLOCKED FOR SAFETY';

export interface ProductionReadinessCheckItem {
  key: string;
  label: string;
  statusTag: ProductionReadinessStatusTag;
  detail: string;
  verificationMethod: string;
  lastVerifiedAtIso: string | null;
  evidenceReference: string;
  knownLimitation: string;
  requiredNextAction: string;
}

export interface AuthSessionVerificationDto {
  verified: boolean;
  uid: string;
  email: string | null;
  role: 'admin' | 'operator';
  authTimeIso: string | null;
  expiresAtIso: string | null;
  firebaseProjectId: string | null;
  verifiedAtIso: string;
}

export interface OperationalReadinessSnapshot {
  activeCityId: string;
  operationalCityCount: number;
  registeredCityIds: string[];
  wsProtocolVersion: string;
  latestTelemetryTimestampIso: string;
  dataFreshnessSec: number;
  realtimeDelta: {
    snapshotsSent: number;
    deltasSent: number;
    deltaFallbackSnapshots: number;
    resyncsRequested: number;
    lastFullBytes: number;
    lastDeltaBytes: number;
    avgBandwidthSavingsPct: number;
  };
  checks: ProductionReadinessCheckItem[];
}

export interface CentralSystemHealthReport {
  overallStatus: 'healthy' | 'degraded' | 'unavailable';
  measuredAtIso: string;
  uptimeSeconds: number;
  subsystems: SubsystemHealthItem[];
  operationalReadiness?: OperationalReadinessSnapshot;
  provenanceNotice: string;
}

export interface PerformanceTelemetrySample {
  timestampIso: string;
  apiRequestCount: number;
  apiP50LatencyMs: number;
  apiP95LatencyMs: number;
  apiP99LatencyMs: number;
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
    apiP99LatencyMs: number;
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
  pgDumpBinaryAvailable?: boolean;
  nonProdRestoreDrillStatus?: 'NOT RUN' | 'VERIFIED';
  nonProdRestoreDrillReason?: string;
  backupConfigurationStatus?: 'POLICY_DEFINED_ONLY' | 'UNCONFIGURED';
  lastVerifiedBackupStatus?: 'UNAVAILABLE' | 'NOT RUN';
  lastVerifiedBackupAtIso?: string | null;
  pitrConfigurationStatus?: 'UNAVAILABLE';
  pitrRetentionDays?: number | null;
  providerPermissionsStatus?: string;
  nonProductionRestoreChecklist?: Array<{
    id: string;
    label: string;
    requiresTwoPersonApproval: boolean;
    status: 'NOT RUN' | 'MANUAL VERIFICATION REQUIRED';
  }>;
  downtimeConsiderations?: string[];
  dataLossLimitations?: string[];
  humanApprovalPrerequisites?: string[];
  probeWarning: string | null;
}
