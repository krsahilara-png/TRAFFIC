import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { WebSocket } from 'ws';
import 'dotenv/config';

import {
  BHOPAL_CITY_DEFINITION,
  validateCityNetworkDefinition,
} from '../src/cities/cityRegistry.ts';
import {
  buildIndoreTestCityDefinition,
  buildJaipurTestCityDefinition,
  buildScaledSyntheticCityDefinition,
} from '../src/cities/syntheticTestCities.ts';
import { pool } from '../src/db/index.ts';
import { probeDatabaseConnectivity } from '../src/db/queries.ts';
import { adminAuth } from '../src/lib/firebase-admin.ts';
import { requireAuth, type AuthRequest } from '../src/middleware/auth.ts';
import {
  applySimulationDelta,
  buildSnapshotEnvelope,
  computeSimulationDelta,
  WS_PROTOCOL_VERSION,
  type WsDeltaEnvelope,
  type WsSnapshotEnvelope,
} from '../src/realtime/deltaProtocol.ts';
import { computeRoute } from '../src/simulation/algorithms.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import type { SimulationSnapshot } from '../src/types/traffic.ts';
import type { ProductionReadinessStatusTag } from '../src/operations/types.ts';

const BASE_URL = 'http://127.0.0.1:3000';
const WS_BASE_URL = 'ws://127.0.0.1:3000/ws/traffic';

const ALLOWED_STATUS_TAGS = new Set<ProductionReadinessStatusTag>([
  'VERIFIED',
  'SIMULATED',
  'IMPORTED_DATASET',
  'MANUAL VERIFICATION REQUIRED',
  'NOT RUN',
  'UNAVAILABLE',
  'BLOCKED FOR SAFETY',
]);

interface CheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

const results: CheckResult[] = [];

async function runCheck(name: string, fn: () => Promise<string> | string): Promise<void> {
  try {
    const detail = await fn();
    results.push({ name, passed: true, detail });
    console.log(`PASS | ${name} — ${detail}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ name, passed: false, detail: msg });
    console.error(`FAIL | ${name} — ${msg}`);
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return round2(sorted[idx]);
}

async function openWs(url: string): Promise<{
  ws: WebSocket;
  messages: unknown[];
  connectMs: number;
  waitFor: (pred: (m: unknown) => boolean, timeoutMs?: number) => Promise<unknown>;
  waitForClose: (timeoutMs?: number) => Promise<{ code: number; reason: string }>;
}> {
  const tStart = performance.now();
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: unknown[] = [];
    const waiters: Array<{ pred: (m: unknown) => boolean; resolve: (m: unknown) => void }> = [];
    let closedInfo: { code: number; reason: string } | null = null;
    const closeWaiters: Array<(c: { code: number; reason: string }) => void> = [];

    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(raw.toString('utf8'));
        messages.push(parsed);
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i].pred(parsed)) {
            const w = waiters.splice(i, 1)[0];
            w.resolve(parsed);
          }
        }
      } catch {
        // ignore non-json
      }
    });

    ws.on('close', (code, reasonBuf) => {
      closedInfo = { code, reason: reasonBuf.toString('utf8') };
      while (closeWaiters.length > 0) {
        const fn = closeWaiters.shift()!;
        fn(closedInfo);
      }
    });

    ws.once('open', () => {
      const connectMs = round2(performance.now() - tStart);
      resolve({
        ws,
        messages,
        connectMs,
        waitFor: (pred, timeoutMs = 6000) => {
          const existing = messages.find(pred);
          if (existing) return Promise.resolve(existing);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              rej(new Error(`Timed out after ${timeoutMs}ms waiting for WS message`));
            }, timeoutMs);
            waiters.push({
              pred,
              resolve: (m) => {
                clearTimeout(timer);
                res(m);
              },
            });
          });
        },
        waitForClose: (timeoutMs = 5000) => {
          if (closedInfo) return Promise.resolve(closedInfo);
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('Timed out waiting for WS close')), timeoutMs);
            closeWaiters.push((info) => {
              clearTimeout(timer);
              res(info);
            });
          });
        },
      });
    });

    ws.once('error', (err) => reject(err));
  });
}

async function main() {
  console.log(
    '=== UrbanFlow Phase 14: Independent Validation, Stress Testing & Pilot Readiness ===\n',
  );

  // 1. Phase 14A Defect Regression Verification
  await runCheck(
    '1. Phase 14A Defect Fixes: WS Session Limit, City Delta Keying & Dynamic Map Corridors',
    async () => {
      const root = process.cwd();
      const [serverSrc, mapPageSrc, opsPageSrc] = await Promise.all([
        fs.readFile(path.join(root, 'server.ts'), 'utf8'),
        fs.readFile(path.join(root, 'src/pages/MapPage.tsx'), 'utf8'),
        fs.readFile(path.join(root, 'src/pages/OperationsPage.tsx'), 'utf8'),
      ]);

      // D1: Composite delta keying + MAX_WS_PER_SESSION check inside authenticate
      assert.ok(serverSrc.includes('getDeltaStateKey(meta.sessionKey, meta.cityId)'));
      assert.ok(serverSrc.includes('meta.cityId !== sessionCityId'));
      assert.ok(serverSrc.includes("msg.type === 'subscribe'"));
      assert.ok(serverSrc.includes('SESSION_CONNECTION_LIMIT'));

      // D5: MapPage uses CITY_REGISTRY dynamically
      assert.ok(!mapPageSrc.includes('BHOPAL_CORRIDORS'));
      assert.ok(!mapPageSrc.includes('CORRIDOR_BY_ID'));
      assert.ok(mapPageSrc.includes('CITY_REGISTRY'));

      // D6: OperationsPage includes Human checklists + Verify Server Auth button
      assert.ok(opsPageSrc.includes('Verify Server Auth & RBAC'));
      assert.ok(opsPageSrc.includes('HUMAN_AUTH_CHECKLIST_ITEMS'));
      assert.ok(opsPageSrc.includes('RESPONSIVE_VIEWPORT_CHECKLIST_ITEMS'));

      // Live WS capacity cap check on sandboxId (8 max per session, 9th rejected with 1013)
      const capSandbox = `p14cap_${Date.now()}`;
      const openedSockets: WebSocket[] = [];
      try {
        for (let i = 0; i < 8; i++) {
          const conn = await openWs(
            `${WS_BASE_URL}?cityId=bhopal&protocol=delta&sandboxId=${capSandbox}`,
          );
          openedSockets.push(conn.ws);
        }
        const ninth = await openWs(
          `${WS_BASE_URL}?cityId=bhopal&protocol=delta&sandboxId=${capSandbox}`,
        );
        openedSockets.push(ninth.ws);
        const closed = await ninth.waitForClose(4000);
        assert.equal(closed.code, 1013, '9th concurrent WS for same session must close with 1013');
      } finally {
        for (const s of openedSockets) {
          if (s.readyState === WebSocket.OPEN || s.readyState === WebSocket.CONNECTING) {
            s.close();
          }
        }
      }

      return 'WS per-session cap (8 max -> 9th 1013), composite city delta keys, subscribe handler, and dynamic MapPage corridors verified';
    },
  );

  // 2. Phase 14B Server Auth Session, Expired/Revoked JWT Handling & RBAC Boundaries
  await runCheck(
    '2. Phase 14B Auth Middleware: Missing/Invalid/Expired/Revoked JWT & Admin Endpoint Guards',
    async () => {
      const protectedEndpoints = [
        { method: 'GET', path: '/api/operations/auth-session' },
        { method: 'GET', path: '/api/operations/admin-check' },
        { method: 'GET', path: '/api/operations/alerts' },
        { method: 'GET', path: '/api/operations/audit' },
        { method: 'PUT', path: '/api/operations/thresholds', body: { maxDbLatencyMs: 250 } },
        { method: 'GET', path: '/api/db/state' },
        { method: 'GET', path: '/api/pilot/incidents' },
        { method: 'POST', path: '/api/pilot/configs', body: { pilotName: 'unauth' } },
      ];

      for (const ep of protectedEndpoints) {
        const resMissing = await fetch(`${BASE_URL}${ep.path}`, {
          method: ep.method,
          headers: ep.body ? { 'Content-Type': 'application/json' } : undefined,
          body: ep.body ? JSON.stringify(ep.body) : undefined,
        });
        assert.equal(resMissing.status, 401, `${ep.method} ${ep.path} must return 401 without token`);

        const resMalformed = await fetch(`${BASE_URL}${ep.path}`, {
          method: ep.method,
          headers: {
            Authorization: 'Bearer not-a-jwt',
            ...(ep.body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: ep.body ? JSON.stringify(ep.body) : undefined,
        });
        assert.equal(resMalformed.status, 401, `${ep.method} ${ep.path} must reject malformed token`);

        const resInvalidSig = await fetch(`${BASE_URL}${ep.path}`, {
          method: ep.method,
          headers: {
            Authorization:
              'Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJwaGFzZTE0LXVuaXQifQ.invalidSignaturePayload0123456789abcdef',
            ...(ep.body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: ep.body ? JSON.stringify(ep.body) : undefined,
        });
        assert.equal(resInvalidSig.status, 401, `${ep.method} ${ep.path} must reject forged JWT`);
      }

      // Direct verification of requireAuth error-code branches for expired & revoked ID tokens
      const origVerify = adminAuth.verifyIdToken.bind(adminAuth);
      const validLookingToken =
        'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ0ZXN0LXVpZCJ9.signaturePayloadValueForUnitBranchTest123456';

      const invokeRequireAuth = async (): Promise<{ status: number; body: Record<string, unknown> }> => {
        let statusCode = 200;
        let jsonBody: Record<string, unknown> = {};
        const mockReq = {
          headers: { authorization: `Bearer ${validLookingToken}` },
        } as unknown as AuthRequest;
        const mockRes = {
          status(code: number) {
            statusCode = code;
            return this;
          },
          json(payload: Record<string, unknown>) {
            jsonBody = payload;
            return this;
          },
        };
        await requireAuth(mockReq, mockRes as never, () => {
          statusCode = 200;
        });
        return { status: statusCode, body: jsonBody };
      };

      try {
        (adminAuth as unknown as { verifyIdToken: (t: string) => Promise<unknown> }).verifyIdToken =
          async () => {
            throw Object.assign(new Error('Token expired'), { code: 'auth/id-token-expired' });
          };
        const expOut = await invokeRequireAuth();
        assert.equal(expOut.status, 401);
        assert.equal(expOut.body.code, 'TOKEN_EXPIRED');

        (adminAuth as unknown as { verifyIdToken: (t: string) => Promise<unknown> }).verifyIdToken =
          async () => {
            throw Object.assign(new Error('Token revoked'), { code: 'auth/id-token-revoked' });
          };
        const revOut = await invokeRequireAuth();
        assert.equal(revOut.status, 401);
        assert.equal(revOut.body.code, 'TOKEN_REVOKED');
      } finally {
        (adminAuth as unknown as { verifyIdToken: typeof origVerify }).verifyIdToken = origVerify;
      }

      return '8 protected endpoints returned 401 on missing/malformed/invalid JWT; requireAuth TOKEN_EXPIRED & TOKEN_REVOKED verified';
    },
  );

  // 3. Phase 14C Cloud SQL Integrity, Backup Configuration vs Evidence & Rollback
  await runCheck(
    '3. Phase 14C Cloud SQL Integrity (27 Tables / 67 Indexes), Backup Distinction & Rollback',
    async () => {
      const connected = await probeDatabaseConnectivity();
      assert.equal(connected, true);

      const [tablesRes, idxRes] = await Promise.all([
        pool.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM pg_tables WHERE schemaname = 'public'`,
        ),
        pool.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM pg_indexes WHERE schemaname = 'public'`,
        ),
      ]);
      assert.equal(tablesRes.rows[0].cnt, 27, 'Schema baseline must have 27 tables');
      assert.ok(idxRes.rows[0].cnt >= 67, `Expected >= 67 indexes, found ${idxRes.rows[0].cnt}`);

      // Rollback safety test
      const markerUid = `phase14-rollback-${Date.now()}@test`;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO audit_logs (actor_uid, actor_email, actor_role, action, entity_type, summary, details)
           VALUES ($1, $2, 'operator', 'phase14_rollback_probe', 'system', 'Phase 14 rollback check', '{}')`,
          [markerUid, markerUid],
        );
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
      const postRollback = await pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM audit_logs WHERE actor_uid = $1`,
        [markerUid],
      );
      assert.equal(postRollback.rows[0].cnt, 0);

      // Backup readiness probe distinction
      const backupRes = await fetch(`${BASE_URL}/api/operations/backup-readiness`);
      assert.equal(backupRes.status, 200);
      const b = (await backupRes.json()) as {
        readOnlyProbeSucceeded: boolean;
        backupConfigurationStatus: string;
        lastVerifiedBackupStatus: string;
        lastVerifiedBackupAtIso: string | null;
        pitrConfigurationStatus: string;
        pitrRetentionDays: number | null;
        providerPermissionsStatus: string;
        nonProdRestoreDrillStatus: string;
        nonProductionRestoreChecklist: Array<{ requiresTwoPersonApproval: boolean; status: string }>;
      };

      assert.equal(b.readOnlyProbeSucceeded, true);
      assert.equal(b.backupConfigurationStatus, 'POLICY_DEFINED_ONLY');
      assert.equal(b.lastVerifiedBackupStatus, 'UNAVAILABLE');
      assert.equal(b.lastVerifiedBackupAtIso, null);
      assert.equal(b.pitrConfigurationStatus, 'UNAVAILABLE');
      assert.equal(b.pitrRetentionDays, null);
      assert.ok(/not bound|unavailable/i.test(b.providerPermissionsStatus));
      assert.equal(b.nonProdRestoreDrillStatus, 'NOT RUN');
      assert.ok(b.nonProductionRestoreChecklist.some((item) => item.requiresTwoPersonApproval));

      return `27 tables & ${idxRes.rows[0].cnt} indexes verified, tx rollback clean, backup policy vs UNAVAILABLE backup/PITR evidence strictly separated`;
    },
  );

  // 4. Phase 14D Multi-City Stress Test (Concurrent Engines, Routing, WS Subscribe/Resync, Isolation)
  await runCheck(
    '4. Phase 14D Multi-City Stress: Concurrent Engines, WS Subscribe Switching & Zero Leakage',
    async () => {
      const indore = buildIndoreTestCityDefinition();
      const jaipur = buildJaipurTestCityDefinition();
      for (const c of [BHOPAL_CITY_DEFINITION, indore, jaipur]) {
        assert.equal(validateCityNetworkDefinition(c).ok, true);
      }

      const bhopalRef = new UrbanFlowSimulationEngine(
        1401,
        'coordinated',
        undefined,
        1_770_000_000_000,
        undefined,
        undefined,
        undefined,
        true,
        BHOPAL_CITY_DEFINITION,
      );
      const bhopalCon = new UrbanFlowSimulationEngine(
        1401,
        'coordinated',
        undefined,
        1_770_000_000_000,
        undefined,
        undefined,
        undefined,
        true,
        BHOPAL_CITY_DEFINITION,
      );
      const indoreEng = new UrbanFlowSimulationEngine(
        1402,
        'coordinated',
        undefined,
        1_770_000_000_000,
        undefined,
        undefined,
        undefined,
        true,
        indore,
      );
      const jaipurEng = new UrbanFlowSimulationEngine(
        1403,
        'coordinated',
        undefined,
        1_770_000_000_000,
        undefined,
        undefined,
        undefined,
        true,
        jaipur,
      );

      // Inject closures & emergency in Indore & Jaipur ONLY; Bhopal remains clean
      indoreEng.setClosedSegments([
        { segmentId: 'seg-ind-lig-palasia', severity: 'full', reason: 'Stress closure' },
      ]);
      indoreEng.dispatchEmergency({
        vehicleType: 'ambulance',
        originId: 'ind-vijay-nagar',
        destinationId: 'ind-bhawarkua',
        unitCode: 'IND-108',
      });
      jaipurEng.setClosedSegments([
        { segmentId: 'seg-jpr-ajmeri-chaupar', severity: 'partial', reason: 'Walled city diversion' },
      ]);

      // Verify immediate isolated dispatch before short synthetic route completes
      assert.equal(indoreEng.getSnapshot().activeEmergencies.length, 1);
      assert.equal(bhopalCon.getSnapshot().activeEmergencies.length, 0);
      assert.equal(jaipurEng.getSnapshot().activeEmergencies.length, 0);

      for (let t = 0; t < 30; t++) {
        bhopalRef.step(1);
        bhopalCon.step(1);
        indoreEng.step(1);
        jaipurEng.step(1);
      }

      const bRef = bhopalRef.getSnapshot();
      const bCon = bhopalCon.getSnapshot();
      const iSnap = indoreEng.getSnapshot();
      const jSnap = jaipurEng.getSnapshot();

      assert.deepStrictEqual(
        { ...bCon, timestampIso: 'FIXED' },
        { ...bRef, timestampIso: 'FIXED' },
      );
      assert.equal(bCon.activeClosures.length, 0);
      assert.equal(bCon.activeEmergencies.length, 0);
      assert.equal(iSnap.activeClosures.length, 1);
      assert.equal(jSnap.activeClosures.length, 1);
      assert.equal(jSnap.activeEmergencies.length, 0);

      // Dynamic city-isolated routing check
      const toGraph = (c: typeof BHOPAL_CITY_DEFINITION) => ({
        city: c.displayName,
        center: [c.center[0], c.center[1]] as [number, number],
        defaultZoom: c.defaultZoom,
        dataSource: c.metadata.dataSource,
        intersections: [...c.intersections],
        segments: [...c.segments],
      });
      const rInd = computeRoute({
        originId: 'ind-vijay-nagar',
        destinationId: 'ind-bhawarkua',
        algorithm: 'astar',
        closedSegmentIds: new Set(['seg-ind-lig-palasia']),
        graph: toGraph(indore),
      });
      assert.equal(rInd.reachable, true);
      assert.ok(!rInd.segmentIds.includes('seg-ind-lig-palasia'));

      // Live HTTP /api/v1/cities isolation check
      const citiesRes = await fetch(`${BASE_URL}/api/v1/cities`);
      assert.equal(citiesRes.status, 200);
      const citiesBody = (await citiesRes.json()) as {
        defaultCityId: string;
        cities: Array<{ cityId: string }>;
      };
      assert.equal(citiesBody.defaultCityId, 'bhopal');
      assert.equal(citiesBody.cities.length, 1);
      assert.equal(citiesBody.cities[0].cityId, 'bhopal');

      const nonOpRes = await fetch(`${BASE_URL}/api/v1/cities/indore-test/network`);
      assert.equal(nonOpRes.status, 404);
      const unknownRes = await fetch(`${BASE_URL}/api/v1/cities/mumbai/network`);
      assert.equal(unknownRes.status, 404);

      // Live WS protocol subscribe switch + unknown city error + resync
      const sb = `p14ws_${Date.now()}`;
      const conn = await openWs(`${WS_BASE_URL}?cityId=bhopal&protocol=snapshot&sandboxId=${sb}`);
      try {
        const legacyInit = (await conn.waitFor(
          (m) => (m as { type?: string }).type === 'simulation_snapshot',
        )) as { type: string };
        assert.equal(legacyInit.type, 'simulation_snapshot');

        // Reject non-operational city subscription without dropping connection
        conn.ws.send(JSON.stringify({ type: 'subscribe', cityId: 'indore-test', protocol: 'delta' }));
        const cityErr = (await conn.waitFor(
          (m) => (m as { code?: string }).code === 'CITY_NOT_FOUND',
        )) as { type: string; code: string };
        assert.equal(cityErr.type, 'error');

        // Switch cleanly to operational delta protocol
        conn.ws.send(JSON.stringify({ type: 'subscribe', cityId: 'bhopal', protocol: 'delta' }));
        const deltaInit = (await conn.waitFor(
          (m) =>
            (m as { type?: string; protocolVersion?: string }).type === 'simulation_snapshot' &&
            (m as { protocolVersion?: string }).protocolVersion === WS_PROTOCOL_VERSION,
        )) as WsSnapshotEnvelope;
        assert.equal(deltaInit.cityId, 'bhopal');

        // Trigger explicit resync
        const msgCountBeforeResync = conn.messages.length;
        conn.ws.send(JSON.stringify({ type: 'request_resync', reason: 'phase14_test' }));
        const resyncEnv = (await conn.waitFor(
          (m) =>
            (m as { type?: string }).type === 'simulation_snapshot' &&
            conn.messages.indexOf(m) >= msgCountBeforeResync,
        )) as WsSnapshotEnvelope;
        assert.equal(resyncEnv.cityId, 'bhopal');
      } finally {
        conn.ws.close();
        await conn.waitForClose(2000).catch(() => {});
      }

      return '3 concurrent cities x 30 ticks with 0 Bhopal drift & 0 leakage; /api/v1/cities isolated; WS subscribe/CITY_NOT_FOUND/resync verified';
    },
  );

  // 5. Phase 14E Repeatable Performance Benchmarks (Same Seeds/Workloads as Phase 13 + Live WS/CPU)
  const benchmarkData: {
    environment: string;
    apiLoad: { requests: number; errors5xx: number; p50Ms: number; p95Ms: number; p99Ms: number };
    wsLive: {
      concurrentClients: number;
      reconnectMs: number;
      fullSnapshotBytes: number;
      deltaBytes: number;
      bandwidthSavingsPct: number;
    };
    dbQueryLatencyMs: number;
    processStats: { rssMb: number; heapUsedMb: number; cpuUserMs: number; cpuSystemMs: number };
    scales: Array<{
      intersections: number;
      segments: number;
      vehiclesAvg: number;
      tickAvgMs: number;
      tickP50Ms: number;
      tickP95Ms: number;
      tickP99Ms: number;
      fullSnapshotBytes: number;
      avgDeltaBytes: number;
      bandwidthSavingsPct: number;
      rssMb: number;
    }>;
  } = {
    environment: 'LOCAL_SANDBOX_CONTAINER_NODE22_WITH_CLOUD_SQL',
    apiLoad: { requests: 0, errors5xx: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 },
    wsLive: {
      concurrentClients: 0,
      reconnectMs: 0,
      fullSnapshotBytes: 0,
      deltaBytes: 0,
      bandwidthSavingsPct: 0,
    },
    dbQueryLatencyMs: 0,
    processStats: { rssMb: 0, heapUsedMb: 0, cpuUserMs: 0, cpuSystemMs: 0 },
    scales: [],
  };

  await runCheck(
    '5. Phase 14E Repeatable Benchmarks (API P50/P95/P99, Live WS Reconnect & Delta, DB, Multi-Scale)',
    async () => {
      // 5a. Concurrent HTTP API load (30 parallel GETs)
      const apiEndpoints = [
        '/api/health',
        '/api/v1/cities',
        '/api/v1/cities/bhopal/network',
        '/api/v1/cities/bhopal/simulation/state',
        '/api/operations/health',
        '/api/operations/metrics',
      ];
      const apiLatencies: number[] = [];
      let errors5xx = 0;
      await Promise.all(
        Array.from({ length: 30 }, async (_, idx) => {
          const ep = apiEndpoints[idx % apiEndpoints.length];
          const t0 = performance.now();
          const res = await fetch(`${BASE_URL}${ep}`);
          apiLatencies.push(performance.now() - t0);
          if (res.status >= 500) errors5xx++;
          await res.arrayBuffer();
        }),
      );
      assert.equal(errors5xx, 0);
      benchmarkData.apiLoad = {
        requests: 30,
        errors5xx,
        p50Ms: percentile(apiLatencies, 50),
        p95Ms: percentile(apiLatencies, 95),
        p99Ms: percentile(apiLatencies, 99),
      };

      // 5b. Live DB query latency measurement
      const dbStart = performance.now();
      await pool.query('SELECT COUNT(*)::int AS cnt FROM pg_tables WHERE schemaname = $1', ['public']);
      benchmarkData.dbQueryLatencyMs = round2(performance.now() - dbStart);

      // 5c. Live WebSocket concurrent subscribers + live delta + reconnect time
      const wsSandbox = `p14bench_${Date.now()}`;
      const subClients: Array<Awaited<ReturnType<typeof openWs>>> = [];
      let fullBytes = 0;
      let deltaBytes = 0;

      try {
        for (let i = 0; i < 6; i++) {
          const c = await openWs(
            `${WS_BASE_URL}?cityId=bhopal&protocol=delta&sandboxId=${wsSandbox}`,
          );
          subClients.push(c);
        }

        const firstSnap = (await subClients[0].waitFor(
          (m) => (m as { type?: string }).type === 'simulation_snapshot',
        )) as WsSnapshotEnvelope;
        fullBytes = Buffer.byteLength(JSON.stringify(firstSnap), 'utf8');

        // Ensure simulation is running and wait for 1 Hz live delta broadcast
        const stepRes = await fetch(`${BASE_URL}/api/simulation/control`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-UrbanFlow-Sandbox-Id': wsSandbox,
          },
          body: JSON.stringify({ running: true, action: 'step' }),
        });
        assert.equal(stepRes.status, 200);

        const firstDelta = (await subClients[0].waitFor(
          (m) => (m as { type?: string }).type === 'simulation_delta',
          4500,
        )) as WsDeltaEnvelope;
        deltaBytes = Buffer.byteLength(JSON.stringify(firstDelta), 'utf8');

        // Measure reconnect time
        subClients[0].ws.close();
        await subClients[0].waitForClose(2000).catch(() => {});
        const recStart = performance.now();
        const reconnected = await openWs(
          `${WS_BASE_URL}?cityId=bhopal&protocol=delta&sandboxId=${wsSandbox}`,
        );
        subClients[0] = reconnected;
        await reconnected.waitFor((m) => (m as { type?: string }).type === 'simulation_snapshot');
        const reconnectMs = round2(performance.now() - recStart);

        benchmarkData.wsLive = {
          concurrentClients: 6,
          reconnectMs,
          fullSnapshotBytes: fullBytes,
          deltaBytes,
          bandwidthSavingsPct: round2((1 - deltaBytes / fullBytes) * 100),
        };
      } finally {
        for (const c of subClients) {
          if (c.ws.readyState === WebSocket.OPEN || c.ws.readyState === WebSocket.CONNECTING) {
            c.ws.close();
          }
        }
      }

      // 5d. Multi-scale synthetic/local benchmarks (identical seeds 7300+count as Phase 13)
      const cpuStart = process.cpuUsage();
      for (const count of [14, 50, 100, 250] as const) {
        const cityDef =
          count === 14 ? BHOPAL_CITY_DEFINITION : buildScaledSyntheticCityDefinition(count);
        assert.equal(validateCityNetworkDefinition(cityDef).ok, true);

        const eng = new UrbanFlowSimulationEngine(
          7300 + count,
          'coordinated',
          undefined,
          1_770_000_000_000,
          undefined,
          undefined,
          undefined,
          false,
          cityDef,
        );

        let prevSnap = eng.getSnapshot();
        const fullSnapshotBytes = Buffer.byteLength(
          JSON.stringify(
            buildSnapshotEnvelope({ snapshot: prevSnap, cityId: cityDef.cityId, seq: 0 }),
          ),
          'utf8',
        );
        let clientSnap: SimulationSnapshot = structuredClone(prevSnap);
        let seq = 0;
        const tickDurations: number[] = [];
        const deltaBytesList: number[] = [];
        const vehicleCounts: number[] = [];

        for (let step = 1; step <= 15; step++) {
          const t0 = performance.now();
          eng.step(1);
          tickDurations.push(performance.now() - t0);

          const nextSnap = eng.getSnapshot();
          vehicleCounts.push(nextSnap.summary.totalVehicles);

          const nextSeq = seq + 1;
          const deltaEnv = computeSimulationDelta({
            prevSnapshot: prevSnap,
            nextSnapshot: nextSnap,
            cityId: cityDef.cityId,
            seq: nextSeq,
            baseSeq: seq,
          });
          deltaBytesList.push(Buffer.byteLength(JSON.stringify(deltaEnv), 'utf8'));

          const applied = applySimulationDelta({
            currentSnapshot: clientSnap,
            expectedBaseSeq: seq,
            expectedCityId: cityDef.cityId,
            envelope: deltaEnv,
          });
          assert.equal(applied.ok, true);
          if (applied.ok) clientSnap = applied.snapshot;
          prevSnap = nextSnap;
          seq = nextSeq;
        }
        assert.deepStrictEqual(clientSnap, prevSnap);
        assert.equal(eng.getSafetyAudit().conflictingGreenViolations, 0);

        const avgDelta = Math.round(
          deltaBytesList.reduce((a, b) => a + b, 0) / deltaBytesList.length,
        );
        benchmarkData.scales.push({
          intersections: cityDef.intersections.length,
          segments: cityDef.segments.length,
          vehiclesAvg: Math.round(vehicleCounts.reduce((a, b) => a + b, 0) / vehicleCounts.length),
          tickAvgMs: round2(tickDurations.reduce((a, b) => a + b, 0) / tickDurations.length),
          tickP50Ms: percentile(tickDurations, 50),
          tickP95Ms: percentile(tickDurations, 95),
          tickP99Ms: percentile(tickDurations, 99),
          fullSnapshotBytes,
          avgDeltaBytes: avgDelta,
          bandwidthSavingsPct: round2((1 - avgDelta / fullSnapshotBytes) * 100),
          rssMb: round2(process.memoryUsage().rss / (1024 * 1024)),
        });
      }

      const cpuDiff = process.cpuUsage(cpuStart);
      const mem = process.memoryUsage();
      benchmarkData.processStats = {
        rssMb: round2(mem.rss / (1024 * 1024)),
        heapUsedMb: round2(mem.heapUsed / (1024 * 1024)),
        cpuUserMs: round2(cpuDiff.user / 1000),
        cpuSystemMs: round2(cpuDiff.system / 1000),
      };

      console.log('\n[Phase 14 Measured Benchmark Output]');
      console.log(JSON.stringify(benchmarkData, null, 2));

      return `API P95=${benchmarkData.apiLoad.p95Ms}ms (0% err), Live WS savings=${benchmarkData.wsLive.bandwidthSavingsPct}% (reconnect=${benchmarkData.wsLive.reconnectMs}ms), 250-node tickAvg=${benchmarkData.scales[3].tickAvgMs}ms`;
    },
  );

  // 6. Phase 14I Operations Readiness Matrix Verification (Strict 7 Status Tags + 6 Audit Fields)
  await runCheck(
    '6. Phase 14I Readiness Matrix: 9 Subsystems, Strict 7 Status Tags & 6 Audit Fields',
    async () => {
      const res = await fetch(`${BASE_URL}/api/operations/health`);
      assert.equal(res.status, 200);
      const report = (await res.json()) as {
        subsystems: Array<{ key: string; status: string }>;
        operationalReadiness?: {
          activeCityId: string;
          wsProtocolVersion: string;
          checks: Array<{
            key: string;
            label: string;
            statusTag: ProductionReadinessStatusTag;
            verificationMethod?: string;
            lastVerifiedAtIso?: string | null;
            evidenceReference?: string;
            knownLimitation?: string;
            requiredNextAction?: string;
          }>;
        };
      };

      assert.equal(report.subsystems.length, 9);
      const checks = report.operationalReadiness?.checks ?? [];
      assert.ok(checks.length >= 10, `Expected >= 10 readiness checks, got ${checks.length}`);

      const seenTags = new Set<string>();
      for (const item of checks) {
        assert.ok(
          ALLOWED_STATUS_TAGS.has(item.statusTag),
          `Disallowed readiness statusTag "${item.statusTag}" on ${item.key}`,
        );
        seenTags.add(item.statusTag);
        assert.ok(item.verificationMethod && item.verificationMethod.length > 5);
        assert.ok('lastVerifiedAtIso' in item);
        assert.ok(item.evidenceReference && item.evidenceReference.length > 3);
        assert.ok(item.knownLimitation && item.knownLimitation.length > 5);
        assert.ok(item.requiredNextAction && item.requiredNextAction.length > 5);
      }

      // Honest provenance checks: interactive OAuth, restore drill, and responsive audit must NOT claim VERIFIED
      const byKey = new Map(checks.map((c) => [c.key, c]));
      assert.equal(byKey.get('oauth_interactive')?.statusTag, 'MANUAL VERIFICATION REQUIRED');
      assert.equal(byKey.get('cloudsql_backup_pitr')?.statusTag, 'UNAVAILABLE');
      assert.equal(byKey.get('nonprod_restore_drill')?.statusTag, 'NOT RUN');
      assert.equal(byKey.get('responsive_browser_audit')?.statusTag, 'NOT RUN');
      assert.equal(byKey.get('hardware_actuation')?.statusTag, 'BLOCKED FOR SAFETY');
      assert.equal(byKey.get('traffic_simulation')?.statusTag, 'SIMULATED');
      assert.equal(byKey.get('digital_twin_calibration')?.statusTag, 'IMPORTED_DATASET');

      return `${checks.length} readiness items validated across all ${seenTags.size} honest status categories`;
    },
  );

  console.log('\n--- Summary ---');
  const passed = results.filter((r) => r.passed).length;
  console.log(`Passed ${passed}/${results.length} Phase 14 verification checks.`);
  if (passed !== results.length) {
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error('Fatal Phase 14 verification failure:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
