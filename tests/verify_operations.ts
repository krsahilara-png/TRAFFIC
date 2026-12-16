import assert from 'node:assert/strict';
import * as dotenv from 'dotenv';
import { eq } from 'drizzle-orm';
import { WebSocket } from 'ws';
import { db, pool } from '../src/db/index.ts';
import {
  getOrCreateUser,
  listAuditLogs,
  listOperationalAlerts,
  listOperationalErrors,
  recordAuditLog,
  recordOperationalError,
  resolveOperationalError,
  saveAlertThresholdConfig,
  transitionOperationalAlert,
  upsertOperationalAlert,
} from '../src/db/queries.ts';
import {
  alertThresholdConfigs,
  auditLogs,
  operationalAlerts,
  operationalErrors,
  users,
} from '../src/db/schema.ts';
import {
  evaluateAlertConditions,
  getAlertThresholds,
  sanitizeOperationalMetadata,
  sanitizeOperationalText,
  setAlertThresholds,
} from '../src/operations/telemetryMonitor.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import type {
  BackupReadinessReport,
  CentralSystemHealthReport,
  PerformanceMetricsSummary,
} from '../src/operations/types.ts';

dotenv.config({ override: true });

const API_BASE = 'http://127.0.0.1:3000';
const WS_BASE = 'ws://127.0.0.1:3000/ws/traffic';

let passed = 0;
let failed = 0;

async function runCheck(name: string, fn: () => Promise<string>) {
  try {
    const detail = await fn();
    passed++;
    console.log(`PASS | ${name} — ${detail}`);
  } catch (err) {
    failed++;
    console.error(`FAIL | ${name} — ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function main() {
  console.log('=== UrbanFlow Module 10: Operations, Observability & Reliability Verification ===');

  await runCheck('1. Secret Scrubbing Eliminates Tokens, Passwords & DB Credentials', async () => {
    const dirtyMsg =
      'Auth failed with Bearer eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456 password=SuperSecret123 postgres://admin:TopSecretPass@10.0.0.1:5432/db';
    const scrubbed = sanitizeOperationalText(dirtyMsg);
    assert.ok(!scrubbed.includes('eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9'), 'JWT leaked in scrubbed text');
    assert.ok(!scrubbed.includes('SuperSecret123'), 'Password leaked in scrubbed text');
    assert.ok(!scrubbed.includes('TopSecretPass'), 'Postgres password leaked in scrubbed text');
    assert.ok(scrubbed.includes('[REDACTED]'), 'Expected [REDACTED] markers');

    const scrubbedMeta = sanitizeOperationalMetadata({
      authorization: 'Bearer secret-token-xyz',
      apiKey: 'AIzaSyTestKey123456',
      intersectionId: 'board-office',
      safeCount: 42,
    });
    assert.equal(scrubbedMeta.authorization, '[REDACTED]');
    assert.equal(scrubbedMeta.apiKey, '[REDACTED]');
    assert.equal(scrubbedMeta.intersectionId, 'board-office');
    assert.equal(scrubbedMeta.safeCount, 42);
    return 'JWT, Bearer header, password, API key, and DB URI password stripped cleanly';
  });

  await runCheck('2. Central Measured System Health API (/api/operations/health)', async () => {
    const res = await fetch(`${API_BASE}/api/operations/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as CentralSystemHealthReport & { dataSource: string };
    assert.equal(body.dataSource, 'SYSTEM_TELEMETRY');
    assert.ok(body.subsystems.length === 9, `Expected 9 subsystems, got ${body.subsystems.length}`);
    const keys = new Set(body.subsystems.map((s) => s.key));
    for (const reqKey of [
      'node_runtime',
      'cloud_sql',
      'firebase_auth',
      'websocket_service',
      'simulation_engine',
      'cv_pipeline',
      'prediction_engine',
      'coordination_engine',
      'background_tasks',
    ] as const) {
      assert.ok(keys.has(reqKey), `Missing subsystem ${reqKey}`);
    }
    const sqlSub = body.subsystems.find((s) => s.key === 'cloud_sql')!;
    assert.equal(sqlSub.status, 'healthy', `Expected healthy Cloud SQL, got ${sqlSub.status}`);
    return `9/9 subsystems measured; Cloud SQL latency=${sqlSub.latencyMs}ms; overall=${body.overallStatus}`;
  });

  await runCheck('3. Performance Metrics & WebSocket Reconnect Telemetry', async () => {
    const sandboxId = `m10ws_${Date.now().toString(36)}_0123456789`;
    // Open, close, and reconnect same sandbox session to trigger measured WS connect/disconnect/reconnect counters
    for (let attempt = 0; attempt < 2; attempt++) {
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`${WS_BASE}?sandboxId=${sandboxId}`);
        const timer = setTimeout(() => {
          ws.terminate();
          reject(new Error('WS telemetry probe timed out'));
        }, 5000);
        let messageReceived = false;
        ws.on('message', () => {
          if (messageReceived) return;
          messageReceived = true;
          ws.close();
        });
        ws.on('close', () => {
          clearTimeout(timer);
          if (messageReceived) {
            setTimeout(resolve, 25);
          } else {
            reject(new Error('WS closed before initial snapshot message'));
          }
        });
        ws.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
    }

    const res = await fetch(`${API_BASE}/api/operations/metrics`);
    assert.equal(res.status, 200);
    const metrics = (await res.json()) as PerformanceMetricsSummary & { dataSource: string };
    assert.equal(metrics.dataSource, 'SYSTEM_TELEMETRY');
    assert.ok(metrics.aggregates.totalApiRequests >= 2, 'Expected measured API request count >= 2');
    assert.ok(metrics.aggregates.wsTotalConnections >= 2, 'Expected measured WS connections >= 2');
    assert.ok(metrics.aggregates.wsTotalReconnects >= 1, 'Expected measured WS reconnect >= 1');
    assert.equal(metrics.aggregates.wsUnexpectedErrors, 0, 'Normal WS close must not log unexpected errors');
    return `API reqs=${metrics.aggregates.totalApiRequests}, WS conns=${metrics.aggregates.wsTotalConnections}, reconnects=${metrics.aggregates.wsTotalReconnects}, unexpectedErrors=0`;
  });

  await runCheck('4. Operational Alert Threshold Evaluation Engine', async () => {
    const engine = new UrbanFlowSimulationEngine(202610, 'coordinated', undefined, undefined, undefined, undefined, 'm10', true);
    engine.step(20);
    const snap = engine.getSnapshot();
    const prev = getAlertThresholds();
    try {
      setAlertThresholds({ maxDbLatencyMs: 5, cvErrorTriggerCount: 1 });
      const triggered = evaluateAlertConditions({
        dbConfigured: true,
        dbConnected: false,
        dbLatencyMs: null,
        snapshot: snap,
        recentCvErrors: 2,
      });
      const rules = new Set(triggered.map((c) => c.ruleKey));
      assert.ok(rules.has('db_connectivity_failure'), 'DB failure should trigger critical alert');
      assert.ok(rules.has('cv_pipeline_error'), 'CV error count >= threshold should trigger alert');
      return `Evaluated ${triggered.length} triggered alert rule(s) (${[...rules].join(', ')})`;
    } finally {
      setAlertThresholds(prev);
    }
  });

  await runCheck('5. Safe Read-Only Cloud SQL Backup Readiness Probe & Runbook', async () => {
    const res = await fetch(`${API_BASE}/api/operations/backup-readiness`);
    assert.equal(res.status, 200);
    const report = (await res.json()) as BackupReadinessReport;
    assert.equal(report.readOnlyProbeSucceeded, true);
    assert.ok(Boolean(report.databaseName), 'databaseName should be reported');
    assert.ok((report.databaseSizeBytes ?? 0) > 0, 'databaseSizeBytes should be positive');
    assert.ok(report.targetCaveat.includes('NOT guarantees'), 'Must explicitly state RPO/RTO are targets');
    assert.ok(report.nonProductionRestoreRunbook.length >= 4);
    return `DB=${report.databaseName}, size=${((report.databaseSizeBytes ?? 0) / (1024 * 1024)).toFixed(2)}MB, WAL=${report.walLevel ?? 'restricted'}, RPO target<=${report.rpoTargetMinutes}m`;
  });

  await runCheck('6. Cloud SQL Errors, Alert Ack/Resolve, Thresholds & Role-Scoped Audit Isolation', async () => {
    const suffix = Date.now().toString(36);
    const opA = await getOrCreateUser(`verify-m10-a-${suffix}`, `verify-m10-a-${suffix}@urbanflow.test`, 'Op A');
    const opB = await getOrCreateUser(`verify-m10-b-${suffix}`, `verify-m10-b-${suffix}@urbanflow.test`, 'Op B');

    let errId: number | null = null;
    let alertId: number | null = null;
    let alertBId: number | null = null;
    let auditId: number | null = null;
    let threshId: number | null = null;

    try {
      const errRec = await recordOperationalError({
        userId: opA.id,
        severity: 'error',
        component: 'cv_pipeline',
        errorCode: 'TEST_SCRUB',
        message: 'Failure with Bearer eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOiIxIn0.xyz token=mysecret999',
        endpoint: '/api/cv/test',
        httpMethod: 'POST',
        statusCode: 500,
      });
      assert.ok(errRec && !errRec.message.includes('mysecret999'), 'Persisted error must scrub secrets');
      errId = errRec.id;

      // Cross-operator isolation: opB must NOT see or resolve opA's error
      const opBErrors = await listOperationalErrors(opB, 20);
      assert.equal(opBErrors.some((e) => e.id === errRec.id), false, 'Operator B leaked Operator A error');
      const blockedResolve = await resolveOperationalError(errRec.id, opB);
      assert.equal(blockedResolve, null, 'Operator B must not resolve Operator A error');
      const okResolve = await resolveOperationalError(errRec.id, opA);
      assert.equal(okResolve?.resolved, true);

      // Alert multi-operator isolation + ack -> resolve lifecycle
      const sharedRuleKey = `test_rule_${suffix}`;
      const alertRec = await upsertOperationalAlert({
        userId: opA.id,
        ruleKey: sharedRuleKey,
        severity: 'warning',
        component: 'simulation_engine',
        title: 'Test Latency Alert',
        message: 'Simulated delay for verification A',
        measuredValue: 310,
        thresholdValue: 250,
      });
      assert.ok(alertRec);
      alertId = alertRec.id;
      assert.equal((await listOperationalAlerts(opB, 20)).some((a) => a.id === alertRec.id), false);

      const alertRecB = await upsertOperationalAlert({
        userId: opB.id,
        ruleKey: sharedRuleKey,
        severity: 'warning',
        component: 'simulation_engine',
        title: 'Test Latency Alert',
        message: 'Simulated delay for verification B',
        measuredValue: 325,
        thresholdValue: 250,
      });
      assert.ok(alertRecB);
      alertBId = alertRecB.id;
      assert.notEqual(alertRecB.id, alertRec.id, 'Same ruleKey across operators must remain isolated per user');
      assert.equal((await listOperationalAlerts(opA, 20)).some((a) => a.id === alertRecB.id), false);
      assert.equal(await transitionOperationalAlert(alertRec.id, opB, 'acknowledged'), null);

      const acked = await transitionOperationalAlert(alertRec.id, opA, 'acknowledged');
      assert.equal(acked?.status, 'acknowledged');
      const resolved = await transitionOperationalAlert(alertRec.id, opA, 'resolved');
      assert.equal(resolved?.status, 'resolved');

      // Audit log role-scoped isolation
      const auditRec = await recordAuditLog({
        actor: opA,
        action: 'test_audit_event',
        entityType: 'operational_alert',
        entityId: alertRec.id,
        summary: 'Audit test Authorization: Bearer secret123',
        details: { password: 'hidden', safeNote: 'verified' },
      });
      assert.ok(auditRec);
      auditId = auditRec.id;
      assert.equal((auditRec.details as Record<string, unknown>).password, '[REDACTED]');
      assert.equal((await listAuditLogs(opB, 50)).some((l) => l.id === auditRec.id), false);
      assert.equal((await listAuditLogs(opA, 50)).some((l) => l.id === auditRec.id), true);

      // Threshold config save
      const savedTh = await saveAlertThresholdConfig(opA, getAlertThresholds());
      threshId = savedTh.id;

      return 'Errors scrubbed, Alert multi-operator isolation & open->acknowledged->resolved verified';
    } finally {
      if (threshId) await db.delete(alertThresholdConfigs).where(eq(alertThresholdConfigs.id, threshId));
      if (auditId) await db.delete(auditLogs).where(eq(auditLogs.id, auditId));
      if (alertBId) await db.delete(operationalAlerts).where(eq(operationalAlerts.id, alertBId));
      if (alertId) await db.delete(operationalAlerts).where(eq(operationalAlerts.id, alertId));
      if (errId) await db.delete(operationalErrors).where(eq(operationalErrors.id, errId));
      await db.delete(users).where(eq(users.id, opA.id));
      await db.delete(users).where(eq(users.id, opB.id));
    }
  });

  await runCheck('7. Protected Operations APIs Enforce 401 Without Firebase Auth', async () => {
    for (const [method, endpoint] of [
      ['GET', '/api/operations/alerts'],
      ['GET', '/api/operations/errors'],
      ['GET', '/api/operations/audit'],
      ['GET', '/api/operations/thresholds'],
      ['PUT', '/api/operations/thresholds'],
    ] as const) {
      const r = await fetch(`${API_BASE}${endpoint}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'PUT' ? JSON.stringify(getAlertThresholds()) : undefined,
      });
      assert.equal(r.status, 401, `Expected 401 on ${method} ${endpoint}, got ${r.status}`);
    }
    return 'All 5 protected Module 10 endpoints return 401 without valid Firebase ID token';
  });

  console.log(`\nSUMMARY: ${passed}/${passed + failed} Module 10 checks passed.`);
  await pool.end();
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Module 10 verification fatal error:', err);
  process.exit(1);
});
