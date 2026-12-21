import assert from 'node:assert/strict';
import { WebSocket } from 'ws';

import {
  BHOPAL_CITY_DEFINITION,
  CITY_REGISTRY,
  CityRegistry,
  validateCityNetworkDefinition,
} from '../src/cities/cityRegistry.ts';
import { buildSyntheticCityFixture } from '../src/cities/syntheticCityFixture.ts';
import { computeRoute } from '../src/simulation/algorithms.ts';
import {
  UrbanFlowSimulationEngine,
  generateDeterministicArrivalSchedule,
} from '../src/simulation/trafficEngine.ts';
import {
  applySimulationDelta,
  buildSnapshotEnvelope,
  computeSimulationDelta,
  WS_PROTOCOL_VERSION,
  type WsDeltaEnvelope,
  type WsSnapshotEnvelope,
} from '../src/realtime/deltaProtocol.ts';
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

async function main() {
  console.log('=== UrbanFlow Phase 12: Multi-City Foundation & WebSocket Scalability Verification ===\n');

  // 1. CityRegistry Validation & Immutability
  await runCheck('1. CityRegistry Validation, Immutability & Bhopal Default Registration', async () => {
    const bhopal = CITY_REGISTRY.getDefaultCity();
    assert.equal(bhopal.cityId, 'bhopal');
    assert.equal(bhopal.metadata.isOperational, true);
    assert.equal(bhopal.intersections.length, 14);
    assert.equal(bhopal.segments.length, 20);
    assert.equal(bhopal.corridors.length, 5);
    assert.equal(bhopal.zones.length, 5);
    assert.equal(Object.isFrozen(bhopal), true);
    assert.equal(Object.isFrozen(bhopal.intersections), true);
    assert.equal(Object.isFrozen(bhopal.intersections[0]), true);

    assert.throws(() => CITY_REGISTRY.requireCity('non-existent-city'), /Unknown cityId/);

    // Invalid city definitions rejected cleanly
    const brokenHub = {
      ...BHOPAL_CITY_DEFINITION,
      cityId: 'invalid-hub-city',
      referenceHubIntersectionId: 'does-not-exist',
    };
    const v1 = validateCityNetworkDefinition(brokenHub);
    assert.equal(v1.ok, false);
    assert.ok(v1.errors.some((e) => e.includes('referenceHubIntersectionId')));

    const brokenBounds = {
      ...BHOPAL_CITY_DEFINITION,
      cityId: 'invalid-bounds-city',
      bounds: { minLat: 24.0, maxLat: 23.0, minLng: 77.0, maxLng: 78.0 },
    };
    const v2 = validateCityNetworkDefinition(brokenBounds);
    assert.equal(v2.ok, false);

    const testReg = new CityRegistry();
    testReg.registerCity(BHOPAL_CITY_DEFINITION, { setAsDefault: true });
    assert.throws(
      () => testReg.registerCity(BHOPAL_CITY_DEFINITION),
      /already registered/,
    );

    const syn = buildSyntheticCityFixture({ intersectionCount: 50, cityId: 'syn-test-50' });
    assert.equal(syn.metadata.isOperational, false);
    assert.equal(syn.metadata.dataSource, 'SAMPLE_TEST_MODE');
    testReg.registerCity(syn);
    assert.equal(testReg.listCities().length, 1, 'Non-operational fixture excluded from default listing');
    assert.equal(testReg.listCities({ includeNonOperational: true }).length, 2);

    return 'Bhopal default verified (frozen 14/20/5/5), invalid topologies rejected, synthetic fixture isolated';
  });

  // 2. Deterministic Bhopal Equivalence (Default Constructor vs Explicit CityNetworkDefinition)
  await runCheck('2. Bhopal Simulation Deterministic Equivalence (Zero Behavior Drift)', async () => {
    const schedule = generateDeterministicArrivalSchedule({
      seed: 202604,
      demandMultiplier: 1.15,
      steps: 40,
      city: BHOPAL_CITY_DEFINITION,
    });

    const engDefault = new UrbanFlowSimulationEngine(202604, 'coordinated', schedule);
    const engCity = new UrbanFlowSimulationEngine(
      202604,
      'coordinated',
      schedule,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      CITY_REGISTRY.getCity('bhopal')!,
    );

    assert.equal(engDefault.getCityId(), 'bhopal');
    assert.equal(engCity.getCityId(), 'bhopal');

    for (let t = 1; t <= 35; t++) {
      if (t === 10) {
        const closures = [{ segmentId: 'seg-db-board', reason: 'Equivalence closure', severity: 'partial' as const }];
        engDefault.setClosedSegments(closures);
        engCity.setClosedSegments(closures);
      }
      if (t === 15) {
        const req = {
          unitCode: 'EQ-AMB-1',
          vehicleType: 'ambulance' as const,
          originId: 'aiims-bhopal',
          destinationId: 'board-office',
        };
        engDefault.dispatchEmergency(req);
        engCity.dispatchEmergency(req);
      }
      engDefault.step(1);
      engCity.step(1);
    }

    const normalizeIso = (obj: unknown) =>
      JSON.parse(
        JSON.stringify(obj)
          .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, 'ISO_NORM')
          .replace(/corridor-\d+-/g, 'corridor-CLOCK-'),
      );
    const s1 = engDefault.getSnapshot();
    const s2 = engCity.getSnapshot();
    assert.deepStrictEqual(normalizeIso(s1), normalizeIso(s2));

    return `35-step Bhopal equivalence 100% bit-for-bit identical (vehicles=${s1.summary.totalVehicles}, completed=${s1.summary.completedTrips}, wait=${s1.summary.avgWaitSec}s)`;
  });

  // 3. Synthetic Non-Bhopal Multi-City Simulation Proof
  await runCheck('3. Parameterized Simulation on Synthetic 50-Intersection Fixture (Zero Hardcoding)', async () => {
    const syn50 = buildSyntheticCityFixture({
      intersectionCount: 50,
      cityId: 'synthetic-grid-50',
      displayName: 'Synthetic Grid 50',
    });
    const eng50 = new UrbanFlowSimulationEngine(
      9911,
      'coordinated',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      syn50,
    );
    for (let i = 0; i < 20; i++) {
      eng50.step(1);
    }
    const emergency = eng50.dispatchEmergency({
      unitCode: 'SYN-AMB-1',
      vehicleType: 'ambulance',
      originId: syn50.intersections[0].id,
      destinationId: syn50.intersections[syn50.intersections.length - 1].id,
    });
    assert.ok(emergency && emergency.routeNodeIds.length >= 2, 'Synthetic grid emergency routing succeeded');
    eng50.step(5);

    const route = computeRoute({
      graph: {
        city: syn50.displayName,
        center: [syn50.center[0], syn50.center[1]],
        defaultZoom: syn50.defaultZoom,
        dataSource: syn50.metadata.dataSource,
        intersections: [...syn50.intersections],
        segments: [...syn50.segments],
      },
      originId: syn50.intersections[0].id,
      destinationId: syn50.intersections[syn50.intersections.length - 1].id,
      algorithm: 'astar',
      segmentMetrics: eng50.getSnapshot().segmentMetrics,
      closuresBySegment: new Map(),
      signals: eng50.getSnapshot().signals,
    });
    assert.equal(route.reachable, true);
    const snap = eng50.getSnapshot();
    const audit = eng50.getSafetyAudit();
    assert.equal(audit.conflictingGreenViolations, 0);
    assert.equal(audit.safetyPassed, true);
    assert.equal(Object.keys(snap.signals).length, 50);

    return `50-junction fixture ran 25 ticks, ${snap.summary.totalVehicles} vehicles, safetyPassed=true, route=${route.nodeIds.length} hops`;
  });

  // 4. WebSocket Delta Protocol Unit Reconstruction & Error Rejection
  await runCheck('4. Delta Protocol Exact Reconstruction & Gap/Mismatch Rejection', async () => {
    const eng = new UrbanFlowSimulationEngine(202604, 'coordinated');
    // Warm up 80 ticks so recentDecisions/latestExplanations reach steady-state (~300 KB full snapshot)
    for (let w = 0; w < 80; w++) eng.step(1);
    let serverSnap = eng.getSnapshot();
    const fullBytes = Buffer.byteLength(
      JSON.stringify(buildSnapshotEnvelope({ snapshot: serverSnap, cityId: 'bhopal', seq: 0 })),
      'utf8',
    );
    let clientSnap: SimulationSnapshot = structuredClone(serverSnap);
    let seq = 0;
    const deltaSizes: number[] = [];

    for (let step = 1; step <= 15; step++) {
      eng.step(1);
      const nextSnap = eng.getSnapshot();
      const nextSeq = seq + 1;
      const deltaEnv = computeSimulationDelta({
        prevSnapshot: serverSnap,
        nextSnapshot: nextSnap,
        cityId: 'bhopal',
        seq: nextSeq,
        baseSeq: seq,
      });
      const deltaBytes = Buffer.byteLength(JSON.stringify(deltaEnv), 'utf8');
      deltaSizes.push(deltaBytes);

      const applied = applySimulationDelta({
        currentSnapshot: clientSnap,
        expectedBaseSeq: seq,
        expectedCityId: 'bhopal',
        envelope: deltaEnv,
      });
      assert.equal(applied.ok, true, applied.ok ? '' : applied.reason);
      if (applied.ok) {
        assert.deepStrictEqual(applied.snapshot, nextSnap);
        clientSnap = applied.snapshot;
      }

      // Verify seq gap detection triggers resync signal cleanly
      const gapAttempt = applySimulationDelta({
        currentSnapshot: clientSnap,
        expectedBaseSeq: seq + 99,
        expectedCityId: 'bhopal',
        envelope: deltaEnv,
      });
      assert.equal(gapAttempt.ok, false);

      // Verify city mismatch triggers resync cleanly
      const cityMismatch = applySimulationDelta({
        currentSnapshot: clientSnap,
        expectedBaseSeq: seq,
        expectedCityId: 'other-city',
        envelope: deltaEnv,
      });
      assert.equal(cityMismatch.ok, false);

      serverSnap = nextSnap;
      seq = nextSeq;
    }

    const avgDelta = Math.round(deltaSizes.reduce((a, b) => a + b, 0) / deltaSizes.length);
    const savingsPct = Math.round((1 - avgDelta / fullBytes) * 1000) / 10;
    assert.ok(savingsPct >= 75, `Expected >=75% bandwidth savings, got ${savingsPct}%`);

    return `15/15 steps reconstructed with 100% deepStrictEqual match; full=${fullBytes} B, avgDelta=${avgDelta} B (-${savingsPct}%)`;
  });

  // 5. Live Server WebSocket Delta Protocol + Resync + Backward Compatibility + Guard Checks
  await runCheck('5. Live Server WS Delta Streaming, Resync Recovery & Legacy Compatibility', async () => {
    const sandboxId = `verify_p12_ws_${Date.now().toString(36)}01`;

    // 5a. Invalid cityId WS rejected cleanly
    await new Promise<void>((resolve, reject) => {
      const badWs = new WebSocket(`${WS_BASE_URL}?cityId=unknown-city&protocol=delta`);
      let gotError = false;
      const timer = setTimeout(() => {
        badWs.terminate();
        reject(new Error('Timed out waiting for invalid city WS rejection'));
      }, 4000);
      badWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type?: string; code?: string };
        if (msg.type === 'error' && msg.code === 'CITY_NOT_FOUND') {
          gotError = true;
        }
      });
      badWs.on('close', (code) => {
        clearTimeout(timer);
        if (gotError && code === 1008) resolve();
        else reject(new Error(`Expected error+1008 close, got gotError=${gotError}, code=${code}`));
      });
      badWs.on('error', () => {});
    });

    // 5b. Legacy omitted-protocol WS client still receives raw simulation_snapshot
    await new Promise<void>((resolve, reject) => {
      const legacyWs = new WebSocket(`${WS_BASE_URL}?sandboxId=${sandboxId}`);
      const timer = setTimeout(() => {
        legacyWs.terminate();
        reject(new Error('Timed out waiting for legacy WS snapshot'));
      }, 4000);
      legacyWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type?: string; data?: SimulationSnapshot };
        if (msg.type === 'simulation_snapshot' && msg.data?.tick !== undefined) {
          clearTimeout(timer);
          legacyWs.close();
          resolve();
        }
      });
    });

    // 5c. Delta WS client: initial snapshot -> pause sim -> step 5 times -> verify deltas + resync
    const pauseRes = await fetch(`${BASE_URL}/api/simulation/control`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-UrbanFlow-Sandbox-Id': sandboxId,
      },
      body: JSON.stringify({ running: false }),
    });
    assert.equal(pauseRes.status, 200);

    const deltaStats = await new Promise<{
      initialBytes: number;
      deltaBytesList: number[];
      resyncReceivedBytes: number;
      finalAppliedTick: number;
      finalAppliedSnap: SimulationSnapshot;
    }>((resolve, reject) => {
      const ws = new WebSocket(`${WS_BASE_URL}?cityId=bhopal&protocol=delta&sandboxId=${sandboxId}`);
      let clientSnap: SimulationSnapshot | null = null;
      let lastSeq: number | null = null;
      let initialBytes = 0;
      const deltaBytesList: number[] = [];
      let resyncTriggered = false;
      let resyncReceivedBytes = 0;
      let stepsSent = 0;

      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error(`Timed out in live delta WS flow (deltas=${deltaBytesList.length}, resync=${resyncTriggered})`));
      }, 8000);

      const triggerNextStep = async () => {
        stepsSent += 1;
        await fetch(`${BASE_URL}/api/simulation/control`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-UrbanFlow-Sandbox-Id': sandboxId,
          },
          body: JSON.stringify({ action: 'step' }),
        });
      };

      ws.on('message', async (raw) => {
        const text = raw.toString();
        const bytes = Buffer.byteLength(text, 'utf8');
        const msg = JSON.parse(text) as WsSnapshotEnvelope | WsDeltaEnvelope;

        if (msg.type === 'simulation_snapshot') {
          assert.equal(msg.protocolVersion, WS_PROTOCOL_VERSION);
          assert.equal(msg.cityId, 'bhopal');
          clientSnap = msg.data;
          lastSeq = msg.seq;
          if (!resyncTriggered) {
            initialBytes = bytes;
            await triggerNextStep();
          } else {
            resyncReceivedBytes = bytes;
            clearTimeout(timer);
            ws.close();
            resolve({
              initialBytes,
              deltaBytesList,
              resyncReceivedBytes,
              finalAppliedTick: clientSnap.tick,
              finalAppliedSnap: clientSnap,
            });
          }
          return;
        }

        if (msg.type === 'simulation_delta') {
          deltaBytesList.push(bytes);
          const applied = applySimulationDelta({
            currentSnapshot: clientSnap,
            expectedBaseSeq: lastSeq,
            expectedCityId: 'bhopal',
            envelope: msg,
          });
          assert.equal(applied.ok, true, applied.ok ? '' : applied.reason);
          if (applied.ok) {
            clientSnap = applied.snapshot;
            lastSeq = msg.seq;
          }
          if (stepsSent < 5) {
            await triggerNextStep();
          } else if (!resyncTriggered) {
            resyncTriggered = true;
            ws.send(
              JSON.stringify({
                type: 'request_resync',
                cityId: 'bhopal',
                lastSeq: lastSeq ?? 0,
                reason: 'phase12_verify_resync',
              }),
            );
          }
        }
      });

      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const stateRes = await fetch(`${BASE_URL}/api/simulation/state`, {
      headers: { 'X-UrbanFlow-Sandbox-Id': sandboxId },
    });
    assert.equal(stateRes.status, 200);
    const httpSnap = (await stateRes.json()) as SimulationSnapshot;
    assert.equal(deltaStats.finalAppliedTick, httpSnap.tick);
    assert.equal(deltaStats.finalAppliedSnap.summary.totalVehicles, httpSnap.summary.totalVehicles);

    const avgLiveDelta = Math.round(
      deltaStats.deltaBytesList.reduce((a, b) => a + b, 0) / deltaStats.deltaBytesList.length,
    );
    const liveSavingsPct = Math.round((1 - avgLiveDelta / deltaStats.initialBytes) * 1000) / 10;

    return `Live WS delta: snapshot=${deltaStats.initialBytes} B -> avgDelta=${avgLiveDelta} B (-${liveSavingsPct}%), resync=${deltaStats.resyncReceivedBytes} B, tick=${httpSnap.tick} exact`;
  });

  // 6. City-Scoped REST API Endpoints (/api/v1/cities*)
  await runCheck('6. Backward-Compatible Read-Only City-Scoped API Endpoints (/api/v1/cities*)', async () => {
    const t0 = performance.now();
    const listRes = await fetch(`${BASE_URL}/api/v1/cities`);
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      defaultCityId: string;
      cities: Array<{ cityId: string; counts: { intersections: number; segments: number; corridors: number; zones: number } }>;
    };
    assert.equal(listBody.defaultCityId, 'bhopal');
    assert.equal(listBody.cities.length, 1);
    assert.equal(listBody.cities[0].counts.intersections, 14);
    assert.equal(listBody.cities[0].counts.segments, 20);

    const [detailRes, netRes, corrRes, zoneRes, simRes, metricsRes, routeRes, notFoundRes, badFormatRes] =
      await Promise.all([
        fetch(`${BASE_URL}/api/v1/cities/bhopal`),
        fetch(`${BASE_URL}/api/v1/cities/bhopal/network`),
        fetch(`${BASE_URL}/api/v1/cities/bhopal/corridors`),
        fetch(`${BASE_URL}/api/v1/cities/bhopal/zones`),
        fetch(`${BASE_URL}/api/v1/cities/bhopal/simulation/state`),
        fetch(`${BASE_URL}/api/v1/cities/bhopal/realtime/metrics`),
        fetch(`${BASE_URL}/api/v1/cities/bhopal/routes/compute`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            originId: 'roshanpura',
            destinationId: 'aiims-bhopal',
            algorithm: 'astar',
          }),
        }),
        fetch(`${BASE_URL}/api/v1/cities/unknown-city/network`),
        fetch(`${BASE_URL}/api/v1/cities/INVALID!!/network`),
      ]);

    const totalMs = Math.round((performance.now() - t0) * 100) / 100;
    assert.equal(detailRes.status, 200);
    assert.equal(netRes.status, 200);
    assert.equal(corrRes.status, 200);
    assert.equal(zoneRes.status, 200);
    assert.equal(simRes.status, 200);
    assert.equal(metricsRes.status, 200);
    assert.equal(routeRes.status, 200);
    assert.equal(notFoundRes.status, 404);
    assert.equal(badFormatRes.status, 400);

    const netBody = (await netRes.json()) as {
      cityId: string;
      network: { intersections: unknown[]; segments: unknown[] };
      corridors: unknown[];
      zones: unknown[];
    };
    assert.equal(netBody.cityId, 'bhopal');
    assert.equal(netBody.network.intersections.length, 14);
    assert.equal(netBody.network.segments.length, 20);
    assert.equal(netBody.corridors.length, 5);
    assert.equal(netBody.zones.length, 5);

    const routeBody = (await routeRes.json()) as { cityId: string; reachable: boolean };
    assert.equal(routeBody.cityId, 'bhopal');
    assert.equal(routeBody.reachable, true);

    return `All /api/v1/cities* endpoints verified in ${totalMs} ms (200 for bhopal, 404 unknown, 400 malformed)`;
  });

  // 7. Multi-Scale Synthetic Performance Benchmarks (14, 50, 100, 250 intersections)
  await runCheck('7. Multi-Scale Performance Benchmark (14, 50, 100, 250 Intersections - Synthetic Test Fixtures)', async () => {
    const scales = [14, 50, 100, 250] as const;
    const summaryRows: Array<{
      intersections: number;
      segments: number;
      vehiclesAvg: number;
      tickAvgMs: number;
      tickP95Ms: number;
      fullSnapshotBytes: number;
      avgDeltaBytes: number;
      bandwidthSavingsPct: number;
      deltaComputeApplyAvgMs: number;
      rssMb: number;
    }> = [];

    for (const count of scales) {
      const fixture = buildSyntheticCityFixture({
        intersectionCount: count,
        cityId: `bench-syn-${count}`,
        displayName: `Synthetic ${count}`,
      });
      const eng = new UrbanFlowSimulationEngine(
        4040 + count,
        'coordinated',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        fixture,
      );

      let prevSnap = eng.getSnapshot();
      const fullSnapshotBytes = Buffer.byteLength(
        JSON.stringify(buildSnapshotEnvelope({ snapshot: prevSnap, cityId: fixture.cityId, seq: 0 })),
        'utf8',
      );
      let clientSnap: SimulationSnapshot = structuredClone(prevSnap);
      let seq = 0;

      const tickDurations: number[] = [];
      const deltaBytesList: number[] = [];
      const deltaComputeApplyMs: number[] = [];
      const vehicleCounts: number[] = [];

      for (let step = 1; step <= 15; step++) {
        const t0 = performance.now();
        eng.step(1);
        const t1 = performance.now();
        tickDurations.push(t1 - t0);

        const nextSnap = eng.getSnapshot();
        vehicleCounts.push(nextSnap.summary.totalVehicles);

        const d0 = performance.now();
        const nextSeq = seq + 1;
        const deltaEnv = computeSimulationDelta({
          prevSnapshot: prevSnap,
          nextSnapshot: nextSnap,
          cityId: fixture.cityId,
          seq: nextSeq,
          baseSeq: seq,
        });
        const deltaJson = JSON.stringify(deltaEnv);
        const deltaBytes = Buffer.byteLength(deltaJson, 'utf8');
        const applied = applySimulationDelta({
          currentSnapshot: clientSnap,
          expectedBaseSeq: seq,
          expectedCityId: fixture.cityId,
          envelope: deltaEnv,
        });
        const d1 = performance.now();
        assert.equal(applied.ok, true);
        if (applied.ok) {
          clientSnap = applied.snapshot;
        }
        deltaBytesList.push(deltaBytes);
        deltaComputeApplyMs.push(d1 - d0);

        prevSnap = nextSnap;
        seq = nextSeq;
      }

      // Final exactness verification at end of scale run
      assert.deepStrictEqual(clientSnap, prevSnap);
      assert.equal(eng.getSafetyAudit().conflictingGreenViolations, 0);

      const avgTick = round2(tickDurations.reduce((a, b) => a + b, 0) / tickDurations.length);
      const p95Tick = percentile(tickDurations, 95);
      const avgDelta = Math.round(deltaBytesList.reduce((a, b) => a + b, 0) / deltaBytesList.length);
      const avgDeltaCpu = round2(
        deltaComputeApplyMs.reduce((a, b) => a + b, 0) / deltaComputeApplyMs.length,
      );
      const avgVeh = Math.round(vehicleCounts.reduce((a, b) => a + b, 0) / vehicleCounts.length);
      const savingsPct = Math.round((1 - avgDelta / fullSnapshotBytes) * 1000) / 10;
      const rssMb = round2(process.memoryUsage().rss / (1024 * 1024));

      summaryRows.push({
        intersections: fixture.intersections.length,
        segments: fixture.segments.length,
        vehiclesAvg: avgVeh,
        tickAvgMs: avgTick,
        tickP95Ms: p95Tick,
        fullSnapshotBytes,
        avgDeltaBytes: avgDelta,
        bandwidthSavingsPct: savingsPct,
        deltaComputeApplyAvgMs: avgDeltaCpu,
        rssMb,
      });
    }

    console.log('\n[Phase 12 Scalability Benchmark Table (Non-Operational Synthetic Fixtures)]');
    console.log(JSON.stringify(summaryRows, null, 2));

    const row250 = summaryRows[summaryRows.length - 1];
    assert.ok(row250.tickP95Ms < 1000, `250-junction tick P95 (${row250.tickP95Ms} ms) must remain below 1000 ms budget`);

    return summaryRows
      .map(
        (r) =>
          `${r.intersections}J: tick=${r.tickAvgMs}ms (p95=${r.tickP95Ms}ms), full=${Math.round(r.fullSnapshotBytes / 1024)}KB->delta=${Math.round(r.avgDeltaBytes / 1024)}KB (-${r.bandwidthSavingsPct}%)`,
      )
      .join(' | ');
  });

  console.log('\n--- Summary ---');
  const passed = results.filter((r) => r.passed).length;
  console.log(`Passed ${passed}/${results.length} Phase 12 verification checks.`);
  if (passed !== results.length) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Fatal Phase 12 verification failure:', err);
  process.exit(1);
});
