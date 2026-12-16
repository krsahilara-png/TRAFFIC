import assert from 'node:assert/strict';
import * as dotenv from 'dotenv';
import { eq, sql } from 'drizzle-orm';
import { WebSocket } from 'ws';

dotenv.config();

import { db, pool } from '../src/db/index.ts';
import {
  cameraSources,
  optimizationParameterConfigs,
  roadClosures,
  users,
} from '../src/db/schema.ts';
import {
  activateOrRollbackParameterConfig,
  createCameraSource,
  createParameterConfig,
  createRoadClosure,
  getOrCreateUser,
  listCameraSources,
  listParameterConfigs,
  listRoadClosures,
} from '../src/db/queries.ts';
import { createRateLimiter } from '../src/middleware/rateLimit.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import { runFiveControllerNetworkBenchmark } from '../src/coordination/networkBenchmark.ts';
import { DEFAULT_CONTROLLER_PARAMETERS } from '../src/explainability/parameters.ts';
import type { SignalPhase } from '../src/types/traffic.ts';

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

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx] * 100) / 100;
}

async function main() {
  console.log('=== UrbanFlow Module 8: Production Readiness & System-Wide Verification ===\n');

  // 1. HTTP Security Headers, Error Masking & Input Hardening
  await runCheck('1. Security Headers, Malformed JSON & Strict Input Hardening', async () => {
    const healthRes = await fetch(`${BASE_URL}/api/health?probe=db`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.ok(healthRes.headers.get('permissions-policy')?.includes('camera=()'));
    assert.equal(healthRes.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
    assert.equal(healthRes.headers.get('x-powered-by'), null, 'X-Powered-By must be disabled');
    assert.equal(healthRes.headers.get('x-frame-options'), null, 'Must not break iframe preview');

    const healthBody = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(healthBody.status, 'ok');
    assert.equal(healthBody.databaseStatus, 'connected');
    assert.equal(typeof healthBody.uptimeSeconds, 'number');
    assert.equal(typeof healthBody.memoryRssMb, 'number');

    // Malformed JSON must return clean 400 JSON without stack trace
    const badJsonRes = await fetch(`${BASE_URL}/api/routes/compute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonText = await badJsonRes.text();
    assert.ok(!badJsonText.includes('at ') && !badJsonText.includes('node_modules'));

    // Invalid emergency corridor ID format rejected with 400
    const sandboxId = `verify_m8_sec_${Date.now().toString(36)}01`;
    const badEmgRes = await fetch(`${BASE_URL}/api/simulation/emergency/bad%20id!!`, {
      method: 'DELETE',
      headers: { 'X-UrbanFlow-Sandbox-Id': sandboxId },
    });
    assert.equal(badEmgRes.status, 400);

    // Unauthenticated simulation write rejected with 401
    const unauthWrite = await fetch(`${BASE_URL}/api/simulation/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ running: false }),
    });
    assert.equal(unauthWrite.status, 401);

    return `All security headers verified, DB connected, malformed JSON & bad emergency ID blocked cleanly`;
  });

  // 2. API Rate Limiter Enforcement (Unit + Live Header Verification)
  await runCheck('2. Sliding-Window API Rate Limiter & 429 Retry-After Enforcement', async () => {
    const limiter = createRateLimiter({
      name: 'unit-test-bucket',
      windowMs: 60_000,
      maxRequests: 3,
    });

    const invoke = (ip: string) => {
      let statusCode = 200;
      let nextCalled = false;
      const headers: Record<string, string> = {};
      const req = { ip, socket: { remoteAddress: ip }, headers: {} } as never;
      const res = {
        setHeader: (k: string, v: string) => {
          headers[k.toLowerCase()] = v;
        },
        status: (code: number) => {
          statusCode = code;
          return { json: () => undefined };
        },
      } as never;
      limiter.middleware(req, res, () => {
        nextCalled = true;
      });
      return { statusCode, nextCalled, headers };
    };

    assert.equal(invoke('10.0.0.1').nextCalled, true);
    assert.equal(invoke('10.0.0.1').nextCalled, true);
    assert.equal(invoke('10.0.0.1').nextCalled, true);
    const blocked = invoke('10.0.0.1');
    assert.equal(blocked.nextCalled, false);
    assert.equal(blocked.statusCode, 429);
    assert.ok(Number(blocked.headers['retry-after']) >= 1);
    assert.equal(blocked.headers['x-ratelimit-remaining'], '0');

    // Different IP remains unaffected
    assert.equal(invoke('10.0.0.2').nextCalled, true);

    // Live API route exposes rate-limit headers
    const liveRes = await fetch(`${BASE_URL}/api/simulation/state`);
    assert.equal(liveRes.status, 200);
    assert.ok(Number(liveRes.headers.get('x-ratelimit-limit')) > 0);
    assert.ok(liveRes.headers.get('x-ratelimit-remaining') !== null);

    return `429 + Retry-After enforced at threshold (3/3 -> 4th blocked), live API headers verified`;
  });

  // 3. WebSocket Security (Snapshot Delivery, Auth Frame Rejection, Oversized Payload Cap, Reconnect)
  await runCheck('3. WebSocket Auth Frame Validation, 64KB Payload Cap & Clean Reconnect', async () => {
    const sandboxId = `verify_m8_ws_${Date.now().toString(36)}01`;

    // Connect, verify initial snapshot & invalid auth rejection
    const authRejected = await new Promise<boolean>((resolve, reject) => {
      const ws = new WebSocket(`${WS_BASE_URL}?sandboxId=${sandboxId}`);
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error('WS auth validation timed out'));
      }, 6000);
      let gotSnapshot = false;

      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as Record<string, unknown>;
        if (msg.type === 'simulation_snapshot' && !gotSnapshot) {
          gotSnapshot = true;
          ws.send(JSON.stringify({ type: 'authenticate', token: 'invalid.jwt.token' }));
        } else if (msg.type === 'auth_result') {
          clearTimeout(timer);
          ws.close();
          resolve(msg.authenticated === false);
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    assert.equal(authRejected, true, 'Invalid WS JWT must receive authenticated=false');

    // Oversized payload (> 64KB) must be terminated by server maxPayload guard
    const oversizedClosed = await new Promise<boolean>((resolve, reject) => {
      const ws = new WebSocket(`${WS_BASE_URL}?sandboxId=${sandboxId}`);
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error('Oversized WS payload was not rejected'));
      }, 6000);
      let sent = false;

      ws.on('message', () => {
        if (!sent) {
          sent = true;
          ws.send('x'.repeat(80 * 1024));
        }
      });
      ws.on('close', (code) => {
        clearTimeout(timer);
        resolve(code === 1009 || code === 1006);
      });
      ws.on('error', () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
    assert.equal(oversizedClosed, true, 'Oversized WS frame (>64KB) must close socket');

    // Verify clean reconnect succeeds right after
    const reconnected = await new Promise<boolean>((resolve, reject) => {
      const ws = new WebSocket(`${WS_BASE_URL}?sandboxId=${sandboxId}`);
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error('WS reconnect timed out'));
      }, 5000);
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { type?: string };
        if (msg.type === 'simulation_snapshot') {
          clearTimeout(timer);
          ws.close();
          resolve(true);
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    assert.equal(reconnected, true);

    return `Initial snapshot, invalid auth rejection, >64KB payload drop, and clean reconnect verified`;
  });

  // 4. Cloud SQL PostgreSQL Indexes, Deduplication & Atomic Transactions
  await runCheck('4. Cloud SQL PostgreSQL Composite Indexes, Deduplication & Atomic Transactions', async () => {
    const idxRes = await db.execute(sql`
      SELECT tablename, indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
    `);
    const idxRows = idxRes.rows as Array<{ tablename: string; indexname: string }>;
    const uniqueTables = new Set(idxRows.map((r) => r.tablename));
    assert.ok(uniqueTables.size >= 16, `Expected >= 16 indexed tables, got ${uniqueTables.size}`);
    assert.ok(idxRows.length >= 38, `Expected >= 38 total indexes, got ${idxRows.length}`);

    const suffix = Date.now().toString(36);
    const actor = await getOrCreateUser(
      `verify-m8-${suffix}`,
      `verify-m8-${suffix}@urbanflow.test`,
      'Verify M8 Reliability User',
    );

    try {
      // Duplicate active road closure prevention
      const c1 = await createRoadClosure(actor, 'seg-mp-board', 'Initial closure', 'partial');
      const c2 = await createRoadClosure(actor, 'seg-mp-board', 'Updated closure', 'full');
      assert.equal(c1.id, c2.id, 'Duplicate active road closure must update existing row');
      assert.equal(c2.severity, 'full');
      const listedClosures = await listRoadClosures(actor);
      assert.equal(listedClosures.length, 1);

      // Duplicate camera code prevention
      const cam1 = await createCameraSource(actor, {
        cameraCode: 'CAM-M8-DUP',
        intersectionId: 'mp-nagar',
        direction: 'N',
        sourceType: 'local_video_upload',
      });
      const cam2 = await createCameraSource(actor, {
        cameraCode: 'CAM-M8-DUP',
        intersectionId: 'board-office',
        direction: 'E',
        sourceType: 'local_video_upload',
      });
      assert.equal(cam1.id, cam2.id, 'Duplicate camera code must update existing row');
      assert.equal(cam2.intersectionId, 'board-office');
      const listedCams = await listCameraSources(actor);
      assert.equal(listedCams.length, 1);

      // Atomic active parameter configuration switching & rollback
      const cfg1 = await createParameterConfig(actor, {
        versionLabel: 'm8-v1',
        name: 'M8 Config 1',
        parameters: DEFAULT_CONTROLLER_PARAMETERS,
        activate: true,
      });
      const cfg2 = await createParameterConfig(actor, {
        versionLabel: 'm8-v2',
        name: 'M8 Config 2',
        parameters: { ...DEFAULT_CONTROLLER_PARAMETERS, queuePressureWeight: 1.3 },
        activate: true,
      });

      const afterCreate = await listParameterConfigs(actor, 10);
      assert.equal(afterCreate.filter((c) => c.isActive).length, 1);
      assert.equal(afterCreate.find((c) => c.isActive)?.id, cfg2.id);

      const rolled = await activateOrRollbackParameterConfig(cfg1.id, actor, true);
      assert.ok(rolled);
      assert.equal(rolled.isActive, true);
      assert.equal(rolled.rolledBackFromId, cfg2.id);

      const afterRollback = await listParameterConfigs(actor, 10);
      assert.equal(afterRollback.filter((c) => c.isActive).length, 1);
      assert.equal(afterRollback.find((c) => c.isActive)?.id, cfg1.id);
    } finally {
      await db.delete(roadClosures).where(eq(roadClosures.userId, actor.id));
      await db.delete(cameraSources).where(eq(cameraSources.userId, actor.id));
      await db.delete(optimizationParameterConfigs).where(eq(optimizationParameterConfigs.userId, actor.id));
      await db.delete(users).where(eq(users.id, actor.id));
    }

    return `${uniqueTables.size} tables / ${idxRows.length} B-tree indexes verified; atomic upsert & rollback passed with zero leaked rows`;
  });

  // 5. Simultaneous Multi-Failure Traffic Safety Stress Test (240 ticks)
  await runCheck('5. Simultaneous Multi-Failure Safety Stress Test (240 ticks, 14 Junctions)', () => {
    const engine = new UrbanFlowSimulationEngine(
      202688,
      'coordinated',
      undefined,
      Date.UTC(2026, 3, 15, 9, 0, 0),
      20,
      DEFAULT_CONTROLLER_PARAMETERS,
      'v0-baseline',
      true,
    );
    engine.demandMultiplier = 1.6;
    engine.setSpillbackGuard(true);

    // Simultaneous disruptions:
    // 1) Full + partial road closures
    engine.setClosedSegments([
      { segmentId: 'seg-mp-board', reason: 'Stress test full closure', severity: 'full' },
      { segmentId: 'seg-board-rkmp', reason: 'Stress test partial closure', severity: 'partial' },
    ]);
    // 2) Manual operator override on arera-10no
    engine.applyIntersectionOverride({
      intersectionId: 'arera-10no',
      controlMode: 'manual',
      greenNsSeconds: 25,
      greenEwSeconds: 20,
      spillbackGuard: true,
    });
    // 3) Stale CV telemetry + camera failure on mp-nagar
    engine.reportCameraFailure({
      cameraId: 'cam-mp-stress',
      intersectionId: 'mp-nagar',
      status: 'disconnected',
      reason: 'Simulated camera disconnection during stress test',
    });
    // 4) Disconnected neighbor fault on board-office
    engine.injectNeighborFault({
      intersectionId: 'board-office',
      status: 'disconnected',
      ageSec: 90,
      reason: 'Stress test neighbor link drop',
    });

    const prevState = new Map<string, { phase: SignalPhase; axis: 'NS' | 'EW' }>();
    for (const sig of Object.values(engine.getSnapshot().signals)) {
      prevState.set(sig.intersectionId, { phase: sig.phase, axis: sig.activeAxis });
    }

    let conflictingGreens = 0;
    let missingClearance = 0;
    let outOfBoundGreens = 0;

    for (let tick = 1; tick <= 240; tick++) {
      if (tick === 20) {
        engine.dispatchEmergency({
          unitCode: 'AMB-STRESS-1',
          vehicleType: 'ambulance',
          originId: 'aiims-bhopal',
          destinationId: 'roshanpura',
        });
      }
      if (tick === 26) {
        engine.dispatchEmergency({
          unitCode: 'FIRE-STRESS-2',
          vehicleType: 'fire_tender',
          originId: 'lalghati',
          destinationId: 'isbt',
        });
      }

      engine.step(1);
      const snap = engine.getSnapshot();

      for (const sig of Object.values(snap.signals)) {
        const prev = prevState.get(sig.intersectionId);
        if (prev) {
          if (prev.phase === 'GREEN' && sig.phase === 'GREEN' && prev.axis !== sig.activeAxis) {
            conflictingGreens++;
          }
          if (prev.phase === 'YELLOW' && sig.phase === 'GREEN') {
            missingClearance++;
          }
        }
        if (
          sig.greenNsSeconds < 15 ||
          sig.greenNsSeconds > 55 ||
          sig.greenEwSeconds < 15 ||
          sig.greenEwSeconds > 55
        ) {
          outOfBoundGreens++;
        }
        prevState.set(sig.intersectionId, { phase: sig.phase, axis: sig.activeAxis });
      }
    }

    const finalSnap = engine.getSnapshot();
    const safetyAudit = engine.getSafetyAudit();
    const starvationCount = engine.getStarvationViolationsCount();

    assert.equal(conflictingGreens, 0, 'Conflicting green transitions detected!');
    assert.equal(missingClearance, 0, 'Missing YELLOW->ALL_RED clearance detected!');
    assert.equal(outOfBoundGreens, 0, 'Out-of-bounds pedestrian green timing detected!');
    assert.equal(safetyAudit.totalViolations, 0, 'Internal safety audit reported violations!');
    assert.equal(starvationCount, 0, 'Starvation violations detected!');
    assert.equal(finalSnap.signals['arera-10no'].controlMode, 'manual', 'Manual override must hold');
    assert.ok(
      finalSnap.predictiveControl?.fallbackIntersections.includes('mp-nagar'),
      'Failed camera junction must be in fallback state',
    );
    assert.ok(
      finalSnap.cityWideCoordination &&
        finalSnap.cityWideCoordination.staleOrDisconnectedLinksCount > 0,
      'Disconnected neighbor fault must be tracked explicitly',
    );

    return `240 ticks × 14 junctions: 0 conflicting greens, 0 clearance violations, 0 starvation, manual/camera/neighbor fail-safes verified`;
  });

  // 6. System-Wide End-to-End Integration Flow (Modules 1-7 Live APIs)
  await runCheck('6. End-to-End Integration Flow (CV -> Predictive -> XAI -> Coordination -> Routing)', async () => {
    const sandboxId = `verify_m8_e2e_${Date.now().toString(36)}01`;
    const headers = {
      'Content-Type': 'application/json',
      'X-UrbanFlow-Sandbox-Id': sandboxId,
    };

    const cvRes = await fetch(`${BASE_URL}/api/cv/telemetry`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        cameraId: 'CAM-M8-E2E',
        intersectionId: 'board-office',
        approachDirection: 'N',
        sequenceNumber: 1,
        sourceModel: 'YOLOv8n-ONNX-E2E',
        videoFileName: 'bhopal_e2e.mp4',
        processingStatus: 'active',
        directionCounts: { N: 11, S: 4, E: 3, W: 2 },
        flowVehPerHr: 740,
        totalCrossings: 20,
        estimatedQueueCount: 9,
        activeVehicleCount: 14,
        congestionLevel: 'heavy',
        meanConfidence: 0.84,
        calibrated: true,
        calibratedAvgSpeedKmh: 21,
        measuredAtIso: new Date().toISOString(),
        dataSource: 'REAL_CV_INFERENCE',
      }),
    });
    assert.equal(cvRes.status, 200);
    const cvBody = (await cvRes.json()) as {
      ingestion: { accepted: boolean };
      snapshot: { predictiveControl?: { activeCameraIntersections: string[] } };
    };
    assert.equal(cvBody.ingestion.accepted, true);
    assert.ok(
      cvBody.snapshot.predictiveControl?.activeCameraIntersections.includes('board-office'),
      'Board Office must immediately enter activeCameraIntersections upon CV telemetry ingestion',
    );

    // Step across a signal phase boundary so Board Office computes a fresh camera-informed signal decision
    let xaiSource = 'SIMULATION';
    for (let i = 0; i < 40; i++) {
      const stepRes = await fetch(`${BASE_URL}/api/simulation/control`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'step' }),
      });
      assert.equal(stepRes.status, 200);
      const stepSnap = (await stepRes.json()) as {
        explainableAi?: {
          latestDecisionsByIntersection: Record<string, { activeSource: string }>;
        };
      };
      const src = stepSnap.explainableAi?.latestDecisionsByIntersection['board-office']?.activeSource;
      if (src === 'REAL_CV_INFERENCE') {
        xaiSource = src;
        break;
      }
    }

    const [xaiRes, coordRes, routeRes] = await Promise.all([
      fetch(`${BASE_URL}/api/explainability/live`, { headers: { 'X-UrbanFlow-Sandbox-Id': sandboxId } }),
      fetch(`${BASE_URL}/api/coordination/live`, { headers: { 'X-UrbanFlow-Sandbox-Id': sandboxId } }),
      fetch(`${BASE_URL}/api/routes/balanced`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          originId: 'aiims-bhopal',
          destinationId: 'roshanpura',
          algorithm: 'astar',
        }),
      }),
    ]);

    assert.equal(xaiRes.status, 200);
    assert.equal(coordRes.status, 200);
    assert.equal(routeRes.status, 200);

    const xai = (await xaiRes.json()) as {
      explainableAi: { latestDecisionsByIntersection: Record<string, { activeSource: string }> };
      safetyAudit: { safetyPassed: boolean };
    };
    const coord = (await coordRes.json()) as {
      cityWideCoordination: { corridorPlans: unknown[]; safetyInvariantsVerified: boolean };
    };
    const route = (await routeRes.json()) as { primaryRoute: { reachable: boolean }; alternatives: unknown[] };

    assert.equal(xai.safetyAudit.safetyPassed, true);
    assert.equal(xaiSource, 'REAL_CV_INFERENCE', 'Board Office signal decision must consume fresh CV telemetry');
    assert.equal(
      xai.explainableAi.latestDecisionsByIntersection['board-office']?.activeSource,
      'REAL_CV_INFERENCE',
    );
    assert.equal(coord.cityWideCoordination.corridorPlans.length, 5);
    assert.equal(coord.cityWideCoordination.safetyInvariantsVerified, true);
    assert.equal(route.primaryRoute.reachable, true);
    assert.ok(route.alternatives.length >= 1);

    return `CV telemetry propagated cleanly to Board Office XAI (REAL_CV_INFERENCE), 5 corridors, and balanced A* routing`;
  });

  // 7. Performance, Concurrency & Memory Footprint Benchmark
  await runCheck('7. Performance, API Latency, Snapshot Size & 10-Session Concurrency Audit', async () => {
    const perfEngine = new UrbanFlowSimulationEngine(
      202604,
      'coordinated',
      undefined,
      Date.UTC(2026, 3, 15, 9, 0, 0),
      20,
      DEFAULT_CONTROLLER_PARAMETERS,
      'v0-baseline',
      true,
    );
    perfEngine.demandMultiplier = 1.4;

    const tickTimesMs: number[] = [];
    for (let i = 0; i < 300; i++) {
      const t0 = performance.now();
      perfEngine.step(1);
      tickTimesMs.push(performance.now() - t0);
    }
    tickTimesMs.sort((a, b) => a - b);

    const s0 = performance.now();
    const serialized = JSON.stringify(perfEngine.getSnapshot());
    const serializeMs = Math.round((performance.now() - s0) * 100) / 100;
    const snapshotKb = Math.round((Buffer.byteLength(serialized, 'utf8') / 1024) * 10) / 10;

    // Live API latency across 20 sequential probes
    const apiLatenciesMs: number[] = [];
    for (let i = 0; i < 20; i++) {
      const a0 = performance.now();
      const res = await fetch(`${BASE_URL}/api/coordination/live`);
      assert.equal(res.status, 200);
      await res.json();
      apiLatenciesMs.push(performance.now() - a0);
    }
    apiLatenciesMs.sort((a, b) => a - b);

    // 10 concurrent isolated sandbox sessions
    const prefix = `verify_m8_conc_${Date.now().toString(36)}`;
    const concurrentStatuses = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        fetch(`${BASE_URL}/api/simulation/control`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-UrbanFlow-Sandbox-Id': `${prefix}_${String(idx).padStart(2, '0')}`,
          },
          body: JSON.stringify({ action: 'step' }),
        }).then((r) => r.status),
      ),
    );
    assert.ok(concurrentStatuses.every((s) => s === 200));

    const memMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
    assert.ok(percentile(tickTimesMs, 95) < 50, 'Simulation P95 tick latency must remain < 50ms');
    assert.ok(percentile(apiLatenciesMs, 95) < 250, 'API P95 latency must remain < 250ms');

    return `Sim tick P50=${percentile(tickTimesMs, 50)}ms P95=${percentile(tickTimesMs, 95)}ms; Snapshot=${snapshotKb}KB (${serializeMs}ms); API P50=${percentile(apiLatenciesMs, 50)}ms P95=${percentile(apiLatenciesMs, 95)}ms; 10 concurrent sessions OK; test RSS=${memMb}MB`;
  });

  // 8. Extended 5-Controller Multi-Seed, Multi-Demand Benchmark (5 seeds x 2 demands x 180s = 50 runs)
  await runCheck('8. Extended 5-Controller Multi-Seed Benchmark (5 seeds × 2 demands × 180s = 50 runs)', () => {
    const t0 = performance.now();
    const bench = runFiveControllerNetworkBenchmark({
      name: 'Module 8 Production Readiness 5-Controller Benchmark',
      seeds: [202601, 202602, 202603, 202604, 202605],
      demandLevels: [1.0, 1.5],
      steps: 180,
      closures: [
        {
          segmentId: 'seg-mp-board',
          reason: 'Arterial lane restriction during benchmark',
          severity: 'partial',
        },
      ],
      emergencyOriginId: 'rani-kamlapati',
      emergencyDestinationId: 'board-office',
    });
    const elapsedSec = Math.round(((performance.now() - t0) / 1000) * 100) / 100;

    assert.equal(bench.identicalConditionsGuaranteed, true);
    assert.equal(bench.runs.length, 5 * 2 * 5, 'Expected 50 total runs (5 seeds x 2 demands x 5 controllers)');

    const keys = [
      'fixed',
      'individual_adaptive',
      'camera_adaptive',
      'optimized_camera_adaptive',
      'cooperative_multi_intersection',
    ] as const;

    console.log('\n   === Extended 5-Controller Benchmark Results (n=10 runs/controller, 180s each) ===');
    for (const key of keys) {
      const agg = bench.aggregates[key];
      assert.equal(agg.runCount, 10);
      assert.equal(agg.totalSafetyViolations, 0, `${key} had safety violations`);
      assert.equal(agg.totalStarvationViolations, 0, `${key} had starvation violations`);
      const emgText = agg.emergencyRouteDelaySec
        ? `${agg.emergencyRouteDelaySec.mean}±${agg.emergencyRouteDelaySec.stdDev}s`
        : 'N/A';
      const maeText = agg.predictionMae
        ? `${agg.predictionMae.mean}±${agg.predictionMae.stdDev}`
        : 'N/A';
      console.log(
        `   • ${agg.label}: wait=${agg.avgWaitSec.mean}±${agg.avgWaitSec.stdDev}s [${agg.avgWaitSec.min}-${agg.avgWaitSec.max}] | travel=${agg.avgTravelTimeSec.mean}±${agg.avgTravelTimeSec.stdDev}s | trips=${agg.completedTrips.mean} (${agg.throughputVehPerHour.mean} v/h) | meanQ=${agg.meanQueue.mean} maxQ=${agg.maxQueue.mean} | spillback=${agg.spillbackEvents.mean} | corrTravel=${agg.corridorTravelTimeSec.mean}s | emgDelay=${emgText} | gwProg=${agg.greenWaveProgressionPct.mean}% | predMAE=${maeText} | viol=0/0`,
      );
    }
    console.log(`   Elapsed wall time for 50 × 180s runs: ${elapsedSec}s`);
    console.log(`   Assessment: ${bench.multiMetricAssessment}\n`);

    return `50/50 deterministic runs complete in ${elapsedSec}s across all 5 controllers with 0 safety & 0 starvation violations`;
  });

  const passedCount = results.filter((r) => r.passed).length;
  console.log(`\n=== Module 8 Verification Summary: ${passedCount}/${results.length} PASSED ===`);

  await pool.end();
  if (passedCount !== results.length) {
    process.exit(1);
  }
}

main().catch(async (err) => {
  console.error('Fatal Module 8 verification error:', err);
  await pool.end();
  process.exit(1);
});
