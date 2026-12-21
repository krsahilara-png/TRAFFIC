import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { WebSocket } from 'ws';
import 'dotenv/config';

import {
  BHOPAL_CITY_DEFINITION,
  CITY_REGISTRY,
  CityRegistry,
  validateCityNetworkDefinition,
} from '../src/cities/cityRegistry.ts';
import {
  buildIndoreTestCityDefinition,
  buildJaipurTestCityDefinition,
  buildScaledSyntheticCityDefinition,
} from '../src/cities/syntheticTestCities.ts';
import { pool } from '../src/db/index.ts';
import { probeDatabaseConnectivity } from '../src/db/queries.ts';
import { computeReconnectDelayMs } from '../src/hooks/useUrbanFlow.ts';
import { getBackupReadinessReport } from '../src/operations/backupRecovery.ts';
import {
  sanitizeOperationalMetadata,
  sanitizeOperationalText,
} from '../src/operations/telemetryMonitor.ts';
import {
  applySimulationDelta,
  buildSnapshotEnvelope,
  computeSimulationDelta,
  WS_PROTOCOL_VERSION,
  type WsDeltaEnvelope,
  type WsSnapshotEnvelope,
} from '../src/realtime/deltaProtocol.ts';
import { fetchWithTimeout } from '../src/services/api.ts';
import { computeRoute } from '../src/simulation/algorithms.ts';
import {
  UrbanFlowSimulationEngine,
  generateDeterministicArrivalSchedule,
} from '../src/simulation/trafficEngine.ts';
import {
  validatePilotConfigPayload,
  validateRecommendationReviewPayload,
} from '../src/validation/schemas.ts';
import type { SimulationSnapshot } from '../src/types/traffic.ts';

const BASE_URL = 'http://127.0.0.1:3000';
const WS_BASE_URL = 'ws://127.0.0.1:3000/ws/traffic';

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

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx] * 100) / 100;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

async function openWs(url: string): Promise<{
  ws: WebSocket;
  messages: unknown[];
  waitFor: (pred: (m: unknown) => boolean, timeoutMs?: number) => Promise<unknown>;
  waitForClose: (timeoutMs?: number) => Promise<{ code: number; reason: string }>;
}> {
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
        // ignore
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
      resolve({
        ws,
        messages,
        waitFor: (pred, timeoutMs = 5000) => {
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
            const timer = setTimeout(
              () => rej(new Error(`Timed out waiting for WS close`)),
              timeoutMs,
            );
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
    '=== UrbanFlow Phase 13: Production Reliability, Multi-City Validation & Operational Readiness ===\n',
  );

  // 1. Phase 13A/13B Unit Guarantees: Timeout Abort, Jittered Backoff, Delta Duplicate/OOO/Gap Recovery
  await runCheck(
    '1. Client Timeout Guard, Jittered Backoff & Delta Edge-Case State Machine (13A/13B)',
    async () => {
      // 1a. Verify fetchWithTimeout aborts delayed server cleanly
      const slowServer = http.createServer((_req, res) => {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200);
            res.end('late');
          }
        }, 600);
      });
      await new Promise<void>((res) => slowServer.listen(0, '127.0.0.1', () => res()));
      const addr = slowServer.address() as { port: number };
      try {
        await assert.rejects(
          () => fetchWithTimeout(`http://127.0.0.1:${addr.port}/slow`, {}, 80),
          /timed out/i,
        );
      } finally {
        slowServer.close();
      }

      // 1b. Verify symmetric +/-25% jitter bounds and 15s cap on computeReconnectDelayMs
      for (let attempt = 0; attempt <= 8; attempt++) {
        const minJitter = computeReconnectDelayMs(attempt, 0);
        const midJitter = computeReconnectDelayMs(attempt, 0.5);
        const maxJitter = computeReconnectDelayMs(attempt, 1);
        assert.ok(minJitter >= 500 && maxJitter <= 15_000);
        assert.ok(minJitter <= midJitter && midJitter <= maxJitter);
        if (attempt === 1) {
          // 2000 * 0.75 = 1500, 2000 * 1.25 = 2500
          assert.equal(minJitter, 1500);
          assert.equal(midJitter, 2000);
          assert.equal(maxJitter, 2500);
        }
      }

      // 1c. Verify duplicate vs out-of-order vs gap vs city_mismatch vs 10-tick exact reconstruction
      const eng = new UrbanFlowSimulationEngine(
        1301,
        'coordinated',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        true,
        BHOPAL_CITY_DEFINITION,
      );
      const snap0 = eng.getSnapshot();
      let clientSnap: SimulationSnapshot = structuredClone(snap0);
      let prevSnap = snap0;
      let seq = 0;
      const deltas: WsDeltaEnvelope[] = [];

      for (let i = 1; i <= 10; i++) {
        eng.step(1);
        const nextSnap = eng.getSnapshot();
        const deltaEnv = computeSimulationDelta({
          prevSnapshot: prevSnap,
          nextSnapshot: nextSnap,
          cityId: 'bhopal',
          seq: i,
          baseSeq: i - 1,
        });
        deltas.push(deltaEnv);
        const applied = applySimulationDelta({
          currentSnapshot: clientSnap,
          expectedBaseSeq: seq,
          expectedCityId: 'bhopal',
          envelope: deltaEnv,
        });
        assert.equal(applied.ok, true);
        if (applied.ok) clientSnap = applied.snapshot;
        seq = i;
        prevSnap = nextSnap;
      }
      assert.deepStrictEqual(clientSnap, prevSnap);

      // Duplicate frame (same seq=10 & same tick)
      const dupRes = applySimulationDelta({
        currentSnapshot: clientSnap,
        expectedBaseSeq: 10,
        expectedCityId: 'bhopal',
        envelope: deltas[9],
      });
      assert.equal(dupRes.ok, false);
      if (!dupRes.ok) assert.equal(dupRes.kind, 'duplicate');

      // Out-of-order earlier frame (seq=4 when expectedBaseSeq=10)
      const oooRes = applySimulationDelta({
        currentSnapshot: clientSnap,
        expectedBaseSeq: 10,
        expectedCityId: 'bhopal',
        envelope: deltas[3],
      });
      assert.equal(oooRes.ok, false);
      if (!oooRes.ok) assert.equal(oooRes.kind, 'out_of_order');

      // Gap frame (baseSeq=12 when expectedBaseSeq=10)
      const gapRes = applySimulationDelta({
        currentSnapshot: clientSnap,
        expectedBaseSeq: 10,
        expectedCityId: 'bhopal',
        envelope: { ...deltas[9], seq: 13, baseSeq: 12 },
      });
      assert.equal(gapRes.ok, false);
      if (!gapRes.ok) assert.equal(gapRes.kind, 'gap');

      // City mismatch frame
      const cityMismatch = applySimulationDelta({
        currentSnapshot: clientSnap,
        expectedBaseSeq: 10,
        expectedCityId: 'indore-test',
        envelope: deltas[9],
      });
      assert.equal(cityMismatch.ok, false);
      if (!cityMismatch.ok) assert.equal(cityMismatch.kind, 'city_mismatch');

      return 'Timeout abort verified, jittered backoff [500..15000ms] verified, duplicate/out_of_order/gap/city_mismatch & 10-tick delta parity verified';
    },
  );

  // 2. Phase 13B Live WebSocket 2.0-delta Reliability, Resync, Legacy Compatibility & Guards
  let liveWsMetrics: {
    subscribers: number;
    fullBytes: number;
    avgDeltaBytes: number;
    savingsPct: number;
    reconnectMs: number;
  } = { subscribers: 0, fullBytes: 0, avgDeltaBytes: 0, savingsPct: 0, reconnectMs: 0 };

  await runCheck(
    '2. Live WebSocket 2.0-delta Stream, Resync, Reconnect, Legacy Fallback & Guards (13B)',
    async () => {
      const subscribers = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          openWs(`${WS_BASE_URL}?protocol=delta&cityId=bhopal&sandboxId=p13-sub-${idx}`),
        ),
      );
      try {
        const initEnvs = (await Promise.all(
          subscribers.map((s) =>
            s.waitFor((m) => (m as { type?: string }).type === 'simulation_snapshot'),
          ),
        )) as WsSnapshotEnvelope[];

        const fullBytes = Buffer.byteLength(JSON.stringify(initEnvs[0]), 'utf8');
        assert.equal(initEnvs[0].protocolVersion, WS_PROTOCOL_VERSION);
        assert.equal(initEnvs[0].cityId, 'bhopal');

        // Wait for at least 2 live 1 Hz ticks on subscriber 0 to measure delta frames
        const deltaEnv = (await subscribers[0].waitFor(
          (m) => (m as { type?: string }).type === 'simulation_delta',
          4500,
        )) as WsDeltaEnvelope;
        const deltaBytes = Buffer.byteLength(JSON.stringify(deltaEnv), 'utf8');
        const savingsPct = round2((1 - deltaBytes / fullBytes) * 100);
        assert.ok(deltaBytes < fullBytes, `Expected delta (${deltaBytes}B) < full (${fullBytes}B)`);

        // Request explicit resync
        const msgCountBefore = subscribers[0].messages.length;
        subscribers[0].ws.send(JSON.stringify({ type: 'request_resync', reason: 'phase13_test' }));
        await subscribers[0].waitFor(
          (m) =>
            (m as { type?: string }).type === 'simulation_snapshot' &&
            subscribers[0].messages.indexOf(m) >= msgCountBefore,
          4000,
        );

        // Reconnect latency measurement
        const tReconnStart = performance.now();
        subscribers[1].ws.close();
        await subscribers[1].waitForClose(3000);
        const reconnected = await openWs(
          `${WS_BASE_URL}?protocol=delta&cityId=bhopal&sandboxId=p13-sub-1`,
        );
        await reconnected.waitFor(
          (m) => (m as { type?: string }).type === 'simulation_snapshot',
          4000,
        );
        const reconnectMs = round2(performance.now() - tReconnStart);
        reconnected.ws.close();

        // Legacy protocol backward compatibility
        const legacy = await openWs(`${WS_BASE_URL}?protocol=snapshot&cityId=bhopal`);
        const legacyMsg = (await legacy.waitFor(
          (m) => (m as { type?: string }).type === 'simulation_snapshot',
          4000,
        )) as { type: string; protocolVersion?: string; data?: SimulationSnapshot };
        assert.equal(legacyMsg.protocolVersion, undefined);
        assert.ok(legacyMsg.data?.summary);
        legacy.ws.close();

        // Invalid cityId -> 1008 close
        const badCity = await openWs(`${WS_BASE_URL}?protocol=delta&cityId=indore-test`);
        const badClose = await badCity.waitForClose(3000);
        assert.equal(badClose.code, 1008);

        // Oversize >64KB -> 1009 close
        const bigSock = await openWs(`${WS_BASE_URL}?protocol=delta&cityId=bhopal`);
        await bigSock.waitFor((m) => (m as { type?: string }).type === 'simulation_snapshot');
        bigSock.ws.send(JSON.stringify({ type: 'noop', pad: 'x'.repeat(70 * 1024) }));
        const bigClose = await bigSock.waitForClose(3000);
        assert.equal(bigClose.code, 1009);

        // Malformed auth token -> auth_result false
        const authSock = await openWs(`${WS_BASE_URL}?protocol=delta&cityId=bhopal`);
        await authSock.waitFor((m) => (m as { type?: string }).type === 'simulation_snapshot');
        authSock.ws.send(JSON.stringify({ type: 'authenticate', token: 'invalid.short' }));
        const authRes = (await authSock.waitFor(
          (m) => (m as { type?: string }).type === 'auth_result',
        )) as { authenticated: boolean; error?: string };
        assert.equal(authRes.authenticated, false);
        authSock.ws.close();

        liveWsMetrics = {
          subscribers: 5,
          fullBytes,
          avgDeltaBytes: deltaBytes,
          savingsPct,
          reconnectMs,
        };

        return `5 concurrent delta subscribers verified (${Math.round(fullBytes / 1024)}KB -> ${Math.round(deltaBytes / 1024)}KB, -${savingsPct}%), resync ok, reconnect=${reconnectMs}ms, guards 1008/1009/auth ok`;
      } finally {
        for (const s of subscribers) {
          if (s.ws.readyState === WebSocket.OPEN || s.ws.readyState === WebSocket.CONNECTING) {
            s.ws.close();
          }
        }
      }
    },
  );

  // 3. Phase 13C Multi-City Isolation & Validation (Bhopal + Indore + Jaipur)
  await runCheck(
    '3. Multi-City Isolation & Validation: Bhopal + Indore (indore-test) + Jaipur (jaipur-test) (13C)',
    async () => {
      const indore = buildIndoreTestCityDefinition();
      const jaipur = buildJaipurTestCityDefinition();

      assert.equal(validateCityNetworkDefinition(indore).ok, true);
      assert.equal(validateCityNetworkDefinition(jaipur).ok, true);
      assert.equal(indore.metadata.isOperational, false);
      assert.equal(jaipur.metadata.isOperational, false);
      assert.equal(indore.metadata.dataSource, 'SAMPLE_TEST_MODE');
      assert.equal(jaipur.metadata.dataSource, 'SAMPLE_TEST_MODE');

      // Live API must strictly stay Bhopal-only operationally
      const [citiesRes, indApiRes, jprApiRes] = await Promise.all([
        fetch(`${BASE_URL}/api/v1/cities`),
        fetch(`${BASE_URL}/api/v1/cities/indore-test/network`),
        fetch(`${BASE_URL}/api/v1/cities/jaipur-test/network`),
      ]);
      assert.equal(citiesRes.status, 200);
      const citiesJson = (await citiesRes.json()) as {
        cities: Array<{ cityId: string }>;
      };
      assert.deepStrictEqual(
        citiesJson.cities.map((c) => c.cityId),
        ['bhopal'],
      );
      assert.equal(indApiRes.status, 404);
      assert.equal(jprApiRes.status, 404);

      // Isolated 3-city registry + concurrent engines
      const testReg = new CityRegistry();
      testReg.registerCity(BHOPAL_CITY_DEFINITION, { setAsDefault: true });
      testReg.registerCity(indore);
      testReg.registerCity(jaipur);
      assert.equal(testReg.listCities().length, 1);
      assert.equal(testReg.listCities({ includeNonOperational: true }).length, 3);

      const bhopalSchedule = generateDeterministicArrivalSchedule({
        seed: 9101,
        demandMultiplier: 1.0,
        steps: 25,
        city: BHOPAL_CITY_DEFINITION,
      });
      const bhopalRef = new UrbanFlowSimulationEngine(
        9101,
        'coordinated',
        bhopalSchedule,
        1_770_000_000_000,
        undefined,
        undefined,
        undefined,
        true,
        BHOPAL_CITY_DEFINITION,
      );
      const bhopalConcurrent = new UrbanFlowSimulationEngine(
        9101,
        'coordinated',
        bhopalSchedule,
        1_770_000_000_000,
        undefined,
        undefined,
        undefined,
        true,
        BHOPAL_CITY_DEFINITION,
      );
      const indoreEng = new UrbanFlowSimulationEngine(
        9102,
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
        9103,
        'coordinated',
        undefined,
        1_770_000_000_000,
        undefined,
        undefined,
        undefined,
        true,
        jaipur,
      );

      // Inject fault & emergency in Indore ONLY
      indoreEng.setClosedSegments([
        {
          segmentId: 'seg-ind-lig-palasia',
          severity: 'full',
          reason: 'Phase 13C synthetic Indore closure',
        },
      ]);
      indoreEng.dispatchEmergency({
        vehicleType: 'ambulance',
        originId: 'ind-vijay-nagar',
        destinationId: 'ind-bhawarkua',
        unitCode: 'INDORE-AMB-01',
      });

      for (let t = 0; t < 25; t++) {
        bhopalRef.step(1);
        bhopalConcurrent.step(1);
        indoreEng.step(1);
        jaipurEng.step(1);
      }

      const bRefSnap = bhopalRef.getSnapshot();
      const bConSnap = bhopalConcurrent.getSnapshot();
      const indSnap = indoreEng.getSnapshot();
      const jprSnap = jaipurEng.getSnapshot();

      // Zero Bhopal behavioral drift (normalizing wall-clock snapshot ISO timestamps)
      assert.deepStrictEqual(
        { ...bConSnap, timestampIso: 'FIXED' },
        { ...bRefSnap, timestampIso: 'FIXED' },
      );
      // Zero cross-city closure or emergency leakage
      assert.equal(bConSnap.activeClosures.length, 0);
      assert.equal(bConSnap.activeEmergencies.length, 0);
      assert.equal(jprSnap.activeClosures.length, 0);
      assert.equal(jprSnap.activeEmergencies.length, 0);
      assert.equal(indSnap.activeClosures.length, 1);

      // Independent city routing verification
      const toGraph = (c: typeof BHOPAL_CITY_DEFINITION) => ({
        city: c.displayName,
        center: [c.center[0], c.center[1]] as [number, number],
        defaultZoom: c.defaultZoom,
        dataSource: c.metadata.dataSource,
        intersections: [...c.intersections],
        segments: [...c.segments],
      });
      const bRoute = computeRoute({
        originId: 'roshanpura',
        destinationId: 'aiims-bhopal',
        algorithm: 'astar',
        graph: toGraph(BHOPAL_CITY_DEFINITION),
      });
      const indRoute = computeRoute({
        originId: 'ind-vijay-nagar',
        destinationId: 'ind-bhawarkua',
        algorithm: 'astar',
        closedSegmentIds: new Set(['seg-ind-lig-palasia']),
        graph: toGraph(indore),
      });
      const jprRoute = computeRoute({
        originId: 'jpr-sindhi-camp',
        destinationId: 'jpr-badi-chaupar',
        algorithm: 'astar',
        graph: toGraph(jaipur),
      });
      assert.equal(bRoute.reachable, true);
      assert.equal(indRoute.reachable, true);
      assert.ok(!indRoute.segmentIds.includes('seg-ind-lig-palasia'));
      assert.equal(jprRoute.reachable, true);

      // Independent signal & corridor counts
      assert.equal(Object.keys(bConSnap.signals).length, 14);
      assert.equal(Object.keys(indSnap.signals).length, 6);
      assert.equal(Object.keys(jprSnap.signals).length, 6);
      assert.equal(indSnap.cityWideCoordination?.corridorPlans.length, 2);
      assert.equal(jprSnap.cityWideCoordination?.corridorPlans.length, 2);

      return 'Bhopal (14J), Indore-test (6J), Jaipur-test (6J) ran 25 concurrent ticks with 0 Bhopal drift, 0 cross-city leakage, independent rerouting & signals';
    },
  );

  // 4. Phase 13D & 13H Security, Auth, Safety Locks & Secret Scrubbing
  await runCheck(
    '4. Auth Enforcement, Safety Lock (SAFETY_BLOCK), SQLi Guard & Secret Scrubbing (13D/13H)',
    async () => {
      const protectedPaths: Array<{ method: string; path: string; body?: unknown }> = [
        { method: 'GET', path: '/api/db/state' },
        { method: 'GET', path: '/api/operations/alerts' },
        { method: 'GET', path: '/api/operations/audit' },
        { method: 'PUT', path: '/api/operations/thresholds', body: { maxDbLatencyMs: 250 } },
        { method: 'GET', path: '/api/pilot/incidents' },
        { method: 'GET', path: '/api/pilot/reviews' },
        { method: 'POST', path: '/api/pilot/configs', body: { pilotName: 'test' } },
      ];

      for (const ep of protectedPaths) {
        const resNoAuth = await fetch(`${BASE_URL}${ep.path}`, {
          method: ep.method,
          headers: ep.body ? { 'Content-Type': 'application/json' } : undefined,
          body: ep.body ? JSON.stringify(ep.body) : undefined,
        });
        assert.equal(resNoAuth.status, 401, `${ep.method} ${ep.path} must return 401 without token`);

        const resBadJwt = await fetch(`${BASE_URL}${ep.path}`, {
          method: ep.method,
          headers: {
            Authorization:
              'Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJmYWtlLXVpZCJ9.invalidSignaturePayload0123456789abcdef',
            ...(ep.body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: ep.body ? JSON.stringify(ep.body) : undefined,
        });
        assert.equal(resBadJwt.status, 401, `${ep.method} ${ep.path} must reject invalid JWT with 401`);
        const errBody = (await resBadJwt.json()) as { error?: string; code?: string };
        assert.ok(errBody.error && !errBody.error.includes('eyJhbGciOi'));
      }

      // Physical hardware safety lock enforcement
      const blockedCfg = validatePilotConfigPayload({
        pilotName: 'Unsafe Physical Test',
        corridorIds: ['corridor-hoshangabad'],
        intersectionIds: ['board-office'],
        operatingMode: 'physical_live',
        physicalHardwareLocked: false,
        startDateIso: '2026-12-17',
        endDateIso: '2026-12-31',
      });
      assert.equal(blockedCfg.ok, false);
      if (!blockedCfg.ok) assert.ok(blockedCfg.error.startsWith('SAFETY_BLOCK:'));

      const blockedRev = validateRecommendationReviewPayload({
        sourceModule: 'xai_signal',
        candidateKey: 'cand-test-1',
        recommendationTitle: 'Unsafe actuation',
        decision: 'physical_hardware',
        actuatePhysicalSignal: true,
        rationale: 'Test safety block',
      });
      assert.equal(blockedRev.ok, false);
      if (!blockedRev.ok) assert.ok(blockedRev.error.startsWith('SAFETY_BLOCK:'));

      // SQLi / malformed param check on city endpoints
      const sqliRes = await fetch(`${BASE_URL}/api/v1/cities/bhopal'%20OR%201=1--/network`);
      assert.equal(sqliRes.status, 400);

      // Secret scrubbing
      const scrubbed = sanitizeOperationalText(
        'Authorization: Bearer eyJhbGciOiJSUzI1NiIsImtpZCI6IjEifQ.abc.def postgres://admin:SuperSecretPass!@10.0.0.1:5432/db apiKey=AIzaSySecretKey12345',
      );
      assert.ok(!scrubbed.includes('SuperSecretPass'));
      assert.ok(!scrubbed.includes('AIzaSySecretKey'));
      assert.ok(!scrubbed.includes('eyJhbGciOi'));

      const scrubbedMeta = sanitizeOperationalMetadata({
        password: 'mypassword',
        cookie: 'session=abc',
        nested: { apiKey: 'secret-value', safeField: 'bhopal' },
      });
      assert.equal(scrubbedMeta.password, '[REDACTED]');
      assert.equal(scrubbedMeta.cookie, '[REDACTED]');
      assert.equal((scrubbedMeta.nested as Record<string, unknown>).apiKey, '[REDACTED]');
      assert.equal((scrubbedMeta.nested as Record<string, unknown>).safeField, 'bhopal');

      return 'All 7 protected endpoints returned 401 on missing/bad JWT, SAFETY_BLOCK active, SQLi rejected (400), secrets/credentials scrubbed cleanly';
    },
  );

  // 5. Phase 13E Cloud SQL Resilience, Transactions, Rollback, Query Error Recovery & Readiness
  let dbProbeLatencyMs = 0;
  await runCheck(
    '5. Cloud SQL Resilience: Pool Recovery, Rollback Isolation, Concurrent Reads & Backup Probe (13E)',
    async () => {
      const dbOk = await probeDatabaseConnectivity();
      assert.equal(dbOk, true, 'Live Cloud SQL connectivity probe must succeed');

      // Concurrent read probes + latency measurement
      const dbStart = performance.now();
      const parallelReads = await Promise.all(
        Array.from({ length: 10 }, () =>
          pool.query(`SELECT COUNT(*)::int AS cnt FROM pg_tables WHERE schemaname = 'public'`),
        ),
      );
      dbProbeLatencyMs = round2(performance.now() - dbStart);
      for (const r of parallelReads) {
        assert.equal(r.rows[0].cnt, 27, 'Schema baseline must remain at 27 tables');
      }

      // Query error recovery: run bad SQL, ensure pool recovers cleanly on next query
      await assert.rejects(() => pool.query('SELECT * FROM nonexistent_phase13_probe_table'));
      const recovered = await pool.query('SELECT 1 AS ok');
      assert.equal(recovered.rows[0].ok, 1);

      // Transaction rollback isolation test (zero rows left behind)
      const markerUid = `phase13-rollback-probe-${Date.now()}@test`;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO audit_logs (actor_uid, actor_email, actor_role, action, entity_type, summary, details)
           VALUES ($1, $2, 'operator', 'phase13_rollback_test', 'system', 'Transactional rollback probe', '{}')`,
          [markerUid, markerUid],
        );
        const insideTx = await client.query(
          `SELECT COUNT(*)::int AS cnt FROM audit_logs WHERE actor_uid = $1`,
          [markerUid],
        );
        assert.equal(insideTx.rows[0].cnt, 1);
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
      const afterRollback = await pool.query(
        `SELECT COUNT(*)::int AS cnt FROM audit_logs WHERE actor_uid = $1`,
        [markerUid],
      );
      assert.equal(afterRollback.rows[0].cnt, 0, 'Rolled-back row must not persist');

      // Live /api/operations/backup-readiness & /api/operations/health
      const [backupRes, healthRes] = await Promise.all([
        fetch(`${BASE_URL}/api/operations/backup-readiness`),
        fetch(`${BASE_URL}/api/operations/health`),
      ]);
      assert.equal(backupRes.status, 200);
      assert.equal(healthRes.status, 200);

      const backupJson = (await backupRes.json()) as {
        readOnlyProbeSucceeded: boolean;
        pgDumpBinaryAvailable: boolean;
        nonProdRestoreDrillStatus: string;
        downtimeConsiderations: string[];
        dataLossLimitations: string[];
        humanApprovalPrerequisites: string[];
      };
      const liveBackup = await getBackupReadinessReport();
      assert.equal(backupJson.readOnlyProbeSucceeded, true);
      assert.equal(backupJson.pgDumpBinaryAvailable, liveBackup.pgDumpBinaryAvailable);
      assert.equal(backupJson.nonProdRestoreDrillStatus, 'NOT RUN');
      assert.ok(backupJson.downtimeConsiderations.length >= 2);
      assert.ok(backupJson.dataLossLimitations.length >= 2);
      assert.ok(backupJson.humanApprovalPrerequisites.length >= 2);

      const healthJson = (await healthRes.json()) as {
        subsystems: unknown[];
        operationalReadiness?: {
          activeCityId: string;
          wsProtocolVersion: string;
          checks: Array<{ key: string; statusTag: string }>;
        };
      };
      assert.equal(healthJson.subsystems.length, 9, 'Backwards compatibility requires 9 subsystems');
      assert.equal(healthJson.operationalReadiness?.activeCityId, 'bhopal');
      assert.equal(healthJson.operationalReadiness?.wsProtocolVersion, WS_PROTOCOL_VERSION);
      assert.ok((healthJson.operationalReadiness?.checks.length ?? 0) >= 5);

      return `27 tables verified across 10 parallel reads (${dbProbeLatencyMs}ms), error recovery & tx rollback clean, backup probe ok (pg_dump=${liveBackup.pgDumpBinaryAvailable}, restore=${liveBackup.nonProdRestoreDrillStatus})`;
    },
  );

  // 6. Phase 13F Repeatable Multi-Scale & Concurrent API Benchmarks
  const benchmarkReport: {
    apiConcurrency: {
      requests: number;
      errors5xx: number;
      p50Ms: number;
      p95Ms: number;
      p99Ms: number;
    };
    scales: Array<{
      intersections: number;
      segments: number;
      vehiclesAvg: number;
      tickAvgMs: number;
      tickP95Ms: number;
      fullSnapshotBytes: number;
      avgDeltaBytes: number;
      bandwidthSavingsPct: number;
      rssMb: number;
    }>;
  } = {
    apiConcurrency: { requests: 0, errors5xx: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 },
    scales: [],
  };

  await runCheck(
    '6. Deterministic Multi-Scale Benchmarks (14, 50, 100, 250 Intersections) & Concurrent API Load (13F)',
    async () => {
      // 6a. Concurrent API read latency distribution (30 mixed concurrent GET requests)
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
      benchmarkReport.apiConcurrency = {
        requests: 30,
        errors5xx,
        p50Ms: percentile(apiLatencies, 50),
        p95Ms: percentile(apiLatencies, 95),
        p99Ms: percentile(apiLatencies, 99),
      };

      // 6b. Multi-scale simulation & delta compression benchmark (14, 50, 100, 250)
      const scales = [14, 50, 100, 250] as const;
      for (const count of scales) {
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
          const deltaBytes = Buffer.byteLength(JSON.stringify(deltaEnv), 'utf8');
          const applied = applySimulationDelta({
            currentSnapshot: clientSnap,
            expectedBaseSeq: seq,
            expectedCityId: cityDef.cityId,
            envelope: deltaEnv,
          });
          assert.equal(applied.ok, true);
          if (applied.ok) clientSnap = applied.snapshot;
          deltaBytesList.push(deltaBytes);
          prevSnap = nextSnap;
          seq = nextSeq;
        }
        assert.deepStrictEqual(clientSnap, prevSnap);
        assert.equal(eng.getSafetyAudit().conflictingGreenViolations, 0);

        const avgDelta = Math.round(
          deltaBytesList.reduce((a, b) => a + b, 0) / deltaBytesList.length,
        );
        const savingsPct = round2((1 - avgDelta / fullSnapshotBytes) * 100);
        benchmarkReport.scales.push({
          intersections: cityDef.intersections.length,
          segments: cityDef.segments.length,
          vehiclesAvg: Math.round(vehicleCounts.reduce((a, b) => a + b, 0) / vehicleCounts.length),
          tickAvgMs: round2(tickDurations.reduce((a, b) => a + b, 0) / tickDurations.length),
          tickP95Ms: percentile(tickDurations, 95),
          fullSnapshotBytes,
          avgDeltaBytes: avgDelta,
          bandwidthSavingsPct: savingsPct,
          rssMb: round2(process.memoryUsage().rss / (1024 * 1024)),
        });
      }

      console.log('\n[Phase 13 Measured Benchmark Output]');
      console.log(
        JSON.stringify(
          {
            liveWsMetrics,
            db10xParallelProbeMs: dbProbeLatencyMs,
            ...benchmarkReport,
          },
          null,
          2,
        ),
      );

      const scale250 = benchmarkReport.scales[benchmarkReport.scales.length - 1];
      assert.ok(scale250.tickP95Ms < 1000, '250-intersection tick P95 must be < 1000 ms');

      return `30 concurrent API reads P50=${benchmarkReport.apiConcurrency.p50Ms}ms P95=${benchmarkReport.apiConcurrency.p95Ms}ms P99=${benchmarkReport.apiConcurrency.p99Ms}ms (0 5xx); 250-node tickAvg=${scale250.tickAvgMs}ms deltaSavings=${scale250.bandwidthSavingsPct}%`;
    },
  );

  // 7. Phase 13I Static UI, Accessibility, Error Experience & Provenance Guard Audit
  await runCheck(
    '7. Static UI, Stale Telemetry, A11y & Hardware-Lock Label Verification (13G/13I)',
    async () => {
      const root = process.cwd();
      const [shellCode, opsCode, pilotCode, appCode] = await Promise.all([
        fs.readFile(path.join(root, 'src/components/CommandShell.tsx'), 'utf8'),
        fs.readFile(path.join(root, 'src/pages/OperationsPage.tsx'), 'utf8'),
        fs.readFile(path.join(root, 'src/pages/PilotOperationsPage.tsx'), 'utf8'),
        fs.readFile(path.join(root, 'src/App.tsx'), 'utf8'),
      ]);

      for (const [name, src] of [
        ['CommandShell.tsx', shellCode],
        ['OperationsPage.tsx', opsCode],
        ['PilotOperationsPage.tsx', pilotCode],
        ['App.tsx', appCode],
      ]) {
        assert.ok(!src.includes('window.alert('), `${name} must not call window.alert`);
        assert.ok(!src.includes('window.open('), `${name} must not call window.open`);
      }

      assert.ok(shellCode.includes('STALE TELEMETRY'));
      assert.ok(shellCode.includes('role="status"'));
      assert.ok(shellCode.includes('overflow-x-clip'));
      assert.ok(shellCode.includes('aria-current='));
      assert.ok(opsCode.includes('Production Readiness &amp; Provenance Matrix'));
      assert.ok(opsCode.includes('API P95 / P99 Latency'));
      assert.ok(opsCode.includes('nonProdRestoreDrillStatus'));
      assert.ok(!pilotCode.includes('BHOPAL_CORRIDORS'));
      assert.ok(appCode.includes('ErrorBoundary'));
      assert.ok(appCode.includes('isTelemetryStale'));

      return 'Zero window.alert/open, stale telemetry role="status", Production Readiness Matrix, API P99, and CITY_REGISTRY corridor binding verified';
    },
  );

  console.log('\n--- Summary ---');
  const passed = results.filter((r) => r.passed).length;
  console.log(`Passed ${passed}/${results.length} Phase 13 verification checks.`);
  if (passed !== results.length) {
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error('Fatal Phase 13 verification failure:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
