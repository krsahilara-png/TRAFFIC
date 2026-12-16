import 'dotenv/config';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { BHOPAL_NETWORK, INTERSECTION_BY_ID, SEGMENT_BY_ID } from '../src/traffic/bhopalNetwork.ts';
import { BHOPAL_CORRIDORS, BHOPAL_REGIONAL_ZONES } from '../src/coordination/corridors.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import { runNetworkWideOptimizationBenchmark } from '../src/coordination/networkBenchmark.ts';
import { db } from '../src/db/index.ts';
import { users } from '../src/db/schema.ts';
import {
  createCoordinationPlan,
  createCorridorOptimization,
  createEmergencyCorridorPlan,
  createNetworkOptimizationExperiment,
  createNetworkStateSnapshot,
  deleteCoordinationPlan,
  deleteCorridorOptimization,
  deleteEmergencyCorridorPlan,
  deleteNetworkOptimizationExperiment,
  deleteNetworkStateSnapshot,
  getOrCreateUser,
  listCoordinationPlans,
  listCorridorOptimizations,
  listEmergencyCorridorPlans,
  listNetworkOptimizationExperiments,
  listNetworkStateSnapshots,
} from '../src/db/queries.ts';

interface CheckResult {
  name: string;
  passed: boolean;
  details: string;
}

const results: CheckResult[] = [];

function createCoopEngine(seed: number, demandMultiplier: number): UrbanFlowSimulationEngine {
  const engine = new UrbanFlowSimulationEngine(
    seed,
    'coordinated',
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
  );
  engine.demandMultiplier = demandMultiplier;
  return engine;
}

async function runCheck(name: string, fn: () => Promise<string> | string) {
  try {
    const details = await fn();
    results.push({ name, passed: true, details });
    console.log(`PASS | ${name} — ${details}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ name, passed: false, details: msg });
    console.error(`FAIL | ${name} — ${msg}`);
  }
}

async function main() {
  console.log('=== UrbanFlow Module 7 Cooperative Intelligence Verification ===\n');

  // 1. Multi-intersection graph connectivity & real Bhopal corridor/zone definitions
  await runCheck('1. Bhopal Corridor & Regional Zone Integrity', () => {
    assert.equal(BHOPAL_CORRIDORS.length, 5, 'Expected 5 Bhopal corridors');
    assert.equal(BHOPAL_REGIONAL_ZONES.length, 5, 'Expected 5 Bhopal regional zones');

    for (const corridor of BHOPAL_CORRIDORS) {
      assert.ok(corridor.intersectionIds.length >= 4, `Corridor ${corridor.id} should have >=4 junctions`);
      assert.equal(
        corridor.segmentIds.length,
        corridor.intersectionIds.length - 1,
        `Corridor ${corridor.id} segment count mismatch`,
      );
      for (let i = 0; i < corridor.segmentIds.length; i++) {
        const seg = SEGMENT_BY_ID.get(corridor.segmentIds[i]);
        assert.ok(seg, `Missing segment ${corridor.segmentIds[i]}`);
        const a = corridor.intersectionIds[i];
        const b = corridor.intersectionIds[i + 1];
        assert.ok(
          (seg.fromId === a && seg.toId === b) || (seg.fromId === b && seg.toId === a),
          `Segment ${seg.id} does not connect ${a} and ${b}`,
        );
      }
    }

    const covered = new Set<string>();
    for (const zone of BHOPAL_REGIONAL_ZONES) {
      for (const id of zone.intersectionIds) {
        assert.ok(INTERSECTION_BY_ID.has(id), `Unknown Bhopal intersection ${id} in zone ${zone.id}`);
        assert.ok(!covered.has(id), `Duplicate intersection ${id} across zones`);
        covered.add(id);
      }
    }
    assert.equal(covered.size, BHOPAL_NETWORK.intersections.length, 'Zones must partition all 14 Bhopal junctions');
    return `5 corridors & 5 zones strictly cover all ${covered.size} real Bhopal intersections and ${BHOPAL_NETWORK.segments.length} segments`;
  });

  // 2. Neighbor-state exchange timestamps, freshness & downstream capacity accuracy
  await runCheck('2. Neighbor-State Exchange & Downstream Capacity', () => {
    const engine = createCoopEngine(202604, 1.35);
    for (let i = 0; i < 20; i++) engine.step();
    const coord = engine.getCityWideCoordinationSnapshot();

    assert.equal(coord.connectedIntersectionCount, 14);
    assert.equal(coord.staleOrDisconnectedLinksCount, 0, 'All links should be fresh with no injected faults');
    assert.ok(coord.freshNeighborLinksCount >= 40, `Expected >=40 directed neighbor links, got ${coord.freshNeighborLinksCount}`);
    for (const msg of coord.neighborMessages) {
      assert.equal(msg.sentAtTick, coord.tick);
      assert.equal(msg.isStale, false);
      assert.equal(msg.isDisconnected, false);
      assert.ok(msg.downstreamReceivingCapacityPct >= 0 && msg.downstreamReceivingCapacityPct <= 100);
    }
    return `${coord.freshNeighborLinksCount} fresh directed neighbor messages exchanged at tick ${coord.tick} with valid receiving capacities`;
  });

  // 3. Green-wave offset calculation & directional demand responsiveness
  await runCheck('3. Green-Wave Offset & Shared Cycle Calculation', () => {
    const engine = createCoopEngine(202604, 1.4);
    for (let i = 0; i < 25; i++) engine.step();
    const coord = engine.getCityWideCoordinationSnapshot();

    assert.equal(coord.corridorPlans.length, 5);
    for (const plan of coord.corridorPlans) {
      assert.ok(plan.sharedCycleSec >= 54 && plan.sharedCycleSec <= 76, `Shared cycle ${plan.sharedCycleSec}s out of 54-76s range`);
      assert.equal(plan.fallbackToIndividual, false);
      assert.ok(plan.signalTimings.length >= 4);
      for (const st of plan.signalTimings) {
        assert.ok(st.recommendedGreenSec >= 15 && st.recommendedGreenSec <= 55, `Rec green ${st.recommendedGreenSec}s out of 15-55s safety bounds`);
        assert.ok(st.offsetSeconds >= 0 && st.offsetSeconds < plan.sharedCycleSec);
      }
      assert.ok(plan.effectiveness.progressionIndexPct >= 0 && plan.effectiveness.progressionIndexPct <= 100);
    }
    const avgProg =
      coord.corridorPlans.reduce((s, p) => s + p.effectiveness.progressionIndexPct, 0) /
      coord.corridorPlans.length;
    return `5 corridors computed shared cycles 54-76s, safety-bounded timings 15-55s, mean progression ${avgProg.toFixed(1)}%`;
  });

  // 4. Arrival prediction uncertainty windows
  await runCheck('4. Arrival Prediction Uncertainty Windows', () => {
    const engine = createCoopEngine(202604, 1.2);
    for (let i = 0; i < 15; i++) engine.step();
    const baselinePlan = engine
      .getCityWideCoordinationSnapshot()
      .corridorPlans.find((c) => c.corridorId === 'corridor-hoshangabad');
    assert.ok(baselinePlan && baselinePlan.arrivalWindows.length > 0);
    const baseWin = baselinePlan.arrivalWindows[0];
    assert.ok(
      baseWin.earliestArrivalSec < baseWin.expectedArrivalSec &&
        baseWin.expectedArrivalSec < baseWin.latestArrivalSec,
      'Arrival window must satisfy earliest < expected < latest',
    );

    // Partial closure should widen uncertainty window
    engine.setClosedSegments([
      { segmentId: 'seg-board-mpnagar', reason: 'Partial lane closure', severity: 'partial' },
    ]);
    engine.step();
    const degradedPlan = engine
      .getCityWideCoordinationSnapshot()
      .corridorPlans.find((c) => c.corridorId === 'corridor-hoshangabad');
    assert.ok(degradedPlan && degradedPlan.arrivalWindows.length > 0);
    const degWin = degradedPlan.arrivalWindows[0];
    assert.ok(
      degWin.uncertaintySec >= baseWin.uncertaintySec,
      `Partial closure should not narrow uncertainty (${degWin.uncertaintySec} vs ${baseWin.uncertaintySec})`,
    );
    return `Window [${baseWin.earliestArrivalSec}s..${baseWin.expectedArrivalSec}s..${baseWin.latestArrivalSec}s] (±${baseWin.uncertaintySec}s) -> partial closure ±${degWin.uncertaintySec}s`;
  });

  // 5. Congestion propagation detection & measured/predicted/non-causal separation
  await runCheck('5. Congestion Propagation & Measured vs. Inferred Separation', () => {
    const engine = createCoopEngine(202604, 1.85);
    engine.setClosedSegments([
      { segmentId: 'seg-board-mpnagar', reason: 'Partial lane work', severity: 'partial' },
    ]);
    for (let i = 0; i < 40; i++) engine.step();
    const prop = engine.getCityWideCoordinationSnapshot().congestionPropagation;

    assert.ok(prop.networkRiskScore >= 0 && prop.networkRiskScore <= 100);
    assert.ok(
      prop.methodologyNote.toLowerCase().includes('rather than proven causal') ||
        prop.methodologyNote.toLowerCase().includes('observational'),
    );
    assert.ok(prop.propagationEdges.length > 0, 'Expected at least 1 elevated propagation edge under 1.85x demand + partial closure');

    const top = prop.propagationEdges[0];
    assert.ok(typeof top.measuredValues.linkOccupancyPct === 'number');
    assert.ok(typeof top.predictedValues.expectedQueueGrowthNext30s === 'number');
    assert.ok(top.inferredContributingFactors.length > 0);
    assert.ok(top.inferredContributingFactors[0].nonCausalNote.length > 10);
    assert.ok(top.confidence > 0 && top.confidence <= 1);
    return `Risk ${prop.networkRiskLevel} (${prop.networkRiskScore}/100), ${prop.propagationEdges.length} edges with explicit measured/predicted/non-causal fields`;
  });

  // 6. Downstream capacity constraints cap upstream corridor green
  await runCheck('6. Downstream Capacity Constraints & Spillback Gating', () => {
    const engine = createCoopEngine(202604, 1.95);
    for (let i = 0; i < 65; i++) engine.step();
    const snap = engine.getSnapshot();
    const coord = snap.cityWideCoordination!;

    for (const plan of coord.corridorPlans) {
      for (const st of plan.signalTimings) {
        assert.ok(st.recommendedGreenSec >= 15 && st.recommendedGreenSec <= 55);
        if (st.downstreamCapacityPct <= 20) {
          assert.equal(st.cappedBySafetyOrCapacity, true, `Expected capacity cap at ${st.intersectionId}`);
          assert.ok(st.recommendedGreenSec <= 18, `Expected conservative green when downstream cap <=20%`);
        }
      }
    }
    return `Downstream receiving capacity verified across all 5 corridors under 1.95x load; safety bounds preserved`;
  });

  // 7. Cooperative emergency corridor scheduling, conflict resolution & closure replanning
  await runCheck('7. Emergency Corridor Coordination, Conflict Prevention & Replanning', () => {
    const engine = createCoopEngine(202604, 1.25);
    for (let i = 0; i < 6; i++) engine.step();

    // Dispatch two emergencies arriving simultaneously on orthogonal axes (NS vs EW) at board-office
    const emg1 = engine.dispatchEmergency({
      unitCode: 'AMB-108-A',
      vehicleType: 'ambulance',
      originId: 'mp-nagar',
      destinationId: 'nadra-bus',
    });
    const emg2 = engine.dispatchEmergency({
      unitCode: 'FIRE-101-B',
      vehicleType: 'fire_tender',
      originId: 'isbt',
      destinationId: 'polytechnic',
    });
    assert.ok(emg1 && emg1.routeNodeIds.includes('board-office'));
    assert.ok(emg2 && emg2.routeNodeIds.includes('board-office'));

    engine.step();
    const coord = engine.getCityWideCoordinationSnapshot();
    assert.equal(coord.emergencyCorridorPlans.length, 2, 'Expected 2 active emergency corridor plans');
    assert.ok(
      coord.emergencyConflicts.length >= 1,
      'Expected orthogonal conflict resolution when two emergencies converge at board-office',
    );
    assert.equal(coord.activeSafetyViolations, 0, 'Must have 0 safety violations during overlapping emergencies');

    // Close the downstream segment ahead of FIRE-101-B (seg-roshanpura-board) and verify dynamic replanning
    const remainingSeg = emg2.routeSegmentIds[emg2.routeSegmentIds.length - 1];
    engine.setClosedSegments([
      { segmentId: remainingSeg, reason: 'Emergency route blockage test', severity: 'full' },
    ]);
    engine.step();
    const afterClose = engine.getCityWideCoordinationSnapshot();
    const planB = afterClose.emergencyCorridorPlans.find((p) => p.unitCode === 'FIRE-101-B');
    assert.ok(planB, 'FIRE-101-B plan should remain active after closure');
    assert.equal(
      planB.replannedDueToDisruption,
      true,
      'Expected emergency corridor to replan dynamically on full road closure',
    );
    return `${coord.emergencyConflicts.length} orthogonal conflict(s) resolved at board-office; dynamic closure replanning verified with 0 safety violations`;
  });

  // 8. Dynamic corridor rerouting: load redistribution & hysteresis stability
  await runCheck('8. Dynamic Corridor Rerouting, Redistribution & Hysteresis Guard', () => {
    const engine = createCoopEngine(202604, 1.5);
    for (let i = 0; i < 20; i++) engine.step();

    const plan = engine.getBalancedRoutes({
      originId: 'lalghati',
      destinationId: 'aiims-bhopal',
      algorithm: 'astar',
    });
    assert.equal(plan.primaryRoute.reachable, true);
    assert.ok(plan.alternatives.length >= 2, `Expected >=2 alternative corridors, got ${plan.alternatives.length}`);
    const shareSum = plan.alternatives.reduce((s, a) => s + a.assignedSharePct, 0);
    assert.ok(shareSum >= 98 && shareSum <= 102, `Assigned traffic shares should sum to ~100%, got ${shareSum}`);
    assert.equal(plan.hysteresisThresholdPct, 15);
    assert.equal(plan.hysteresisCooldownTicks, 12);

    if (plan.redistributionActive) {
      assert.ok(plan.alternatives[0].assignedSharePct < 100, 'Redistribution should split flow across corridors');
    }
    return `${plan.alternatives.length} corridors ranked (shares: ${plan.alternatives.map((a) => `${a.assignedSharePct}%`).join(' / ')}), hysteresis 15%/12-tick active`;
  });

  // 9. Regional traffic demand balancing & spatial imbalance across 5 Bhopal zones
  await runCheck('9. Regional Traffic Demand Balancing (5 Bhopal Zones)', () => {
    const engine = createCoopEngine(202604, 1.4);
    for (let i = 0; i < 30; i++) engine.step();
    const rb = engine.getCityWideCoordinationSnapshot().regionalBalance;

    assert.equal(rb.zones.length, 5);
    assert.ok(rb.coverageDisclaimer.includes('14'));
    assert.ok(rb.spatialImbalanceIndexPct >= 0);
    assert.ok(rb.zones.some((z) => z.activeVehicles > 0), 'At least one Bhopal zone should carry simulated traffic');
    return `5 zones monitored, network util ${rb.networkDemandUtilizationPct}%, spatial imbalance σ=${rb.spatialImbalanceIndexPct}%`;
  });

  // 10. Stale & disconnected network state fallback reverts safely to individual adaptive
  await runCheck('10. Stale & Disconnected Network Safe Fallback', () => {
    const engine = createCoopEngine(202604, 1.3);
    for (let i = 0; i < 15; i++) engine.step();

    // Tier 1: Single stale node -> degraded_partial corridor + node-level individual fallback
    engine.injectNeighborFault({
      intersectionId: 'board-office',
      status: 'stale',
      ageSec: 45,
      reason: 'Test staleness > 25s',
    });
    engine.step();
    const singleFaultCoord = engine.getCityWideCoordinationSnapshot();
    assert.ok(singleFaultCoord.staleOrDisconnectedLinksCount > 0, 'Expected stale neighbor links');
    assert.equal(singleFaultCoord.overallStatus, 'degraded_partial');
    assert.equal(singleFaultCoord.nodeStates['board-office'].coordinationStatus, 'fallback_individual');
    const hoshPartial = singleFaultCoord.corridorPlans.find((c) => c.corridorId === 'corridor-hoshangabad');
    assert.equal(hoshPartial?.status, 'degraded_partial');
    assert.equal(
      hoshPartial?.signalTimings.find((t) => t.intersectionId === 'board-office')?.fallbackToIndividual,
      true,
    );

    // Tier 2: Majority stale/disconnected corridor nodes -> full corridor individual fallback
    engine.injectNeighborFault({
      intersectionId: 'mp-nagar',
      status: 'disconnected',
      ageSec: 95,
      reason: 'Simulated node disconnect',
    });
    engine.step();
    const multiFaultCoord = engine.getCityWideCoordinationSnapshot();
    const hoshFullFallback = multiFaultCoord.corridorPlans.find((c) => c.corridorId === 'corridor-hoshangabad');
    assert.equal(hoshFullFallback?.fallbackToIndividual, true, 'Majority-faulted corridor must fall back to individual adaptive');
    assert.equal(hoshFullFallback?.status, 'fallback_individual');

    // Clear faults and verify full recovery
    engine.clearNeighborFaults();
    engine.step();
    const recovered = engine.getCityWideCoordinationSnapshot();
    assert.equal(recovered.staleOrDisconnectedLinksCount, 0);
    assert.equal(recovered.overallStatus, 'coordinated_active');
    return `Single-node fault -> node fallback & degraded_partial; majority fault -> full corridor fallback; clear -> coordinated_active`;
  });

  // 11. Multi-seed, multi-demand 4-controller benchmark reproducibility & 0 safety/starvation violations
  await runCheck('11. Multi-Seed Multi-Demand 4-Controller Network Benchmark & Safety Audit', () => {
    const config = {
      name: 'Module 7 Multi-Seed Verification',
      seeds: [202604, 202605, 202606],
      demandLevels: [1.0, 1.4],
      steps: 60,
      emergencyOriginId: 'aiims-bhopal',
      emergencyDestinationId: 'roshanpura',
    };
    const run1 = runNetworkWideOptimizationBenchmark(config);
    const run2 = runNetworkWideOptimizationBenchmark(config);

    assert.equal(run1.runs.length, 3 * 2 * 4, 'Expected 24 total runs (3 seeds x 2 demands x 4 controllers)');
    assert.equal(run1.identicalConditionsGuaranteed, true);
    assert.equal(
      JSON.stringify(run1.aggregates),
      JSON.stringify(run2.aggregates),
      'Multi-seed network benchmark must be bit-for-bit reproducible',
    );

    const keys = [
      'fixed',
      'individual_adaptive',
      'camera_adaptive',
      'cooperative_multi_intersection',
    ] as const;

    const summaryLines: string[] = [];
    for (const k of keys) {
      const agg = run1.aggregates[k];
      assert.equal(agg.runCount, 6);
      assert.equal(agg.totalSafetyViolations, 0, `${k} had safety violations!`);
      assert.equal(agg.totalStarvationViolations, 0, `${k} had starvation violations!`);
      summaryLines.push(
        `${k}: wait=${agg.avgWaitSec.mean}±${agg.avgWaitSec.stdDev}s, trips=${agg.completedTrips.mean}, corrTravel=${agg.corridorTravelTimeSec.mean}s, gwProg=${agg.greenWaveProgressionPct.mean}%, viol=0/0`,
      );
    }
    console.log('\n   Multi-Seed Benchmark Aggregates (3 seeds × 2 demands × 60 steps):');
    for (const line of summaryLines) console.log(`     • ${line}`);
    console.log(`     Assessment: ${run1.multiMetricAssessment}\n`);
    return `24 runs reproducible bit-for-bit, 0 safety violations & 0 starvation violations across all 4 controllers`;
  });

  // 12. Cloud SQL PostgreSQL persistence & cross-user ownership isolation across all 5 new tables
  await runCheck('12. Cloud SQL PostgreSQL Persistence & Cross-User Isolation (5 Module 7 Tables)', async () => {
    const suffix = Date.now().toString(36);
    const actorA = await getOrCreateUser(
      `verify-m7-a-${suffix}`,
      `verify-m7-a-${suffix}@urbanflow.test`,
      'Verify M7 User A',
    );
    const actorB = await getOrCreateUser(
      `verify-m7-b-${suffix}`,
      `verify-m7-b-${suffix}@urbanflow.test`,
      'Verify M7 User B',
    );

    let planId: number | null = null;
    let corrId: number | null = null;
    let snapId: number | null = null;
    let emgId: number | null = null;
    let expId: number | null = null;

    try {
      const nowIso = new Date().toISOString();
      const plan = await createCoordinationPlan(actorA, {
        name: 'Verify M7 Plan',
        overallStatus: 'coordinated_active',
        participatingIntersections: ['board-office', 'mp-nagar'],
        corridorCount: 5,
        confidence: 0.78,
        uncertaintyPct: 16,
        safetyConstraints: ['3s Yellow + 2s All-Red', '15-55s green'],
        planPayload: { test: true },
        recordedAtIso: nowIso,
      });
      planId = plan.id;

      const corr = await createCorridorOptimization(actorA, {
        corridorId: 'corridor-hoshangabad',
        corridorName: 'Hoshangabad Road / AIIMS Trunk',
        dominantDirection: 'forward',
        sharedCycleSec: 64,
        status: 'coordinated_active',
        progressionIndexPct: 82,
        corridorTravelSec: 210,
        fallbackToIndividual: false,
        signalTimings: [{ intersectionId: 'board-office', offsetSeconds: 0, recommendedGreenSec: 32 }],
        recordedAtIso: nowIso,
      });
      corrId = corr.id;

      const netSnap = await createNetworkStateSnapshot(actorA, {
        tick: 42,
        overallStatus: 'coordinated_active',
        networkRiskLevel: 'moderate',
        networkRiskScore: 34,
        spatialImbalancePct: 12.5,
        propagatingEdgeCount: 2,
        activeClosures: 0,
        activeEmergencies: 0,
        summaryPayload: { connectedIntersections: 14 },
        recordedAtIso: nowIso,
      });
      snapId = netSnap.id;

      const emgPlan = await createEmergencyCorridorPlan(actorA, {
        unitCode: 'AMB-VERIFY-7',
        vehicleType: 'ambulance',
        originId: 'aiims-bhopal',
        destinationId: 'roshanpura',
        replanned: false,
        conflictsResolvedCount: 0,
        totalRemainingEtaSec: 180,
        safetyVerified: true,
        scheduleSteps: [{ intersectionId: 'board-office', requiredAxis: 'NS', expectedArrivalSec: 95 }],
        recordedAtIso: nowIso,
      });
      emgId = emgPlan.id;

      const netExp = await createNetworkOptimizationExperiment(actorA, {
        name: 'Verify M7 Multi-Seed Exp',
        seeds: [202604, 202605],
        demandLevels: [1.0, 1.4],
        steps: 40,
        totalSafetyViolations: 0,
        aggregates: { fixed: { avgWaitSec: { mean: 14 } } },
        runsSummary: [{ seed: 202604, controllerKey: 'fixed' }],
        assessment: 'Verification experiment record',
      });
      expId = netExp.id;

      // Cross-user isolation checks (User B must NOT see or delete User A's records)
      assert.equal((await listCoordinationPlans(actorB)).some((r) => r.id === planId), false);
      assert.equal(await deleteCoordinationPlan(planId, actorB), null);
      assert.equal((await listCorridorOptimizations(actorB)).some((r) => r.id === corrId), false);
      assert.equal(await deleteCorridorOptimization(corrId, actorB), null);
      assert.equal((await listNetworkStateSnapshots(actorB)).some((r) => r.id === snapId), false);
      assert.equal(await deleteNetworkStateSnapshot(snapId, actorB), null);
      assert.equal((await listEmergencyCorridorPlans(actorB)).some((r) => r.id === emgId), false);
      assert.equal(await deleteEmergencyCorridorPlan(emgId, actorB), null);
      assert.equal((await listNetworkOptimizationExperiments(actorB)).some((r) => r.id === expId), false);
      assert.equal(await deleteNetworkOptimizationExperiment(expId, actorB), null);

      // Owner reads succeed
      assert.equal((await listCoordinationPlans(actorA)).some((r) => r.id === planId), true);
      assert.equal((await listCorridorOptimizations(actorA)).some((r) => r.id === corrId), true);
      assert.equal((await listNetworkStateSnapshots(actorA)).some((r) => r.id === snapId), true);
      assert.equal((await listEmergencyCorridorPlans(actorA)).some((r) => r.id === emgId), true);
      assert.equal((await listNetworkOptimizationExperiments(actorA)).some((r) => r.id === expId), true);
    } finally {
      if (planId) await deleteCoordinationPlan(planId, actorA);
      if (corrId) await deleteCorridorOptimization(corrId, actorA);
      if (snapId) await deleteNetworkStateSnapshot(snapId, actorA);
      if (emgId) await deleteEmergencyCorridorPlan(emgId, actorA);
      if (expId) await deleteNetworkOptimizationExperiment(expId, actorA);
      await db.delete(users).where(eq(users.id, actorA.id));
      await db.delete(users).where(eq(users.id, actorB.id));
    }
    return 'All 5 Module 7 Cloud SQL tables verified for create/list/ownership-scoped delete and cleaned up cleanly';
  });

  // 13. Live HTTP API verification (auth, validation bounds, balanced route & bounded network benchmark)
  await runCheck('13. Live HTTP API Verification (Auth, Validation & Endpoints)', async () => {
    const base = 'http://127.0.0.1:3000';
    const sbHeaders = {
      'Content-Type': 'application/json',
      'X-UrbanFlow-Sandbox-Id': `verify_m7_${Date.now().toString(36)}`,
    };

    // Unauthenticated DB write must return 401
    const unauthPlan = await fetch(`${base}/api/db/coordination-plans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Unauth test' }),
    });
    assert.equal(unauthPlan.status, 401, `Expected 401 on unauthenticated DB write, got ${unauthPlan.status}`);

    // Unbounded network benchmark (>9 seed×demand combinations) must return 400
    const unbounded = await fetch(`${base}/api/benchmarks/network`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        seeds: [1, 2, 3, 4],
        demandLevels: [0.8, 1.0, 1.4],
        steps: 45,
      }),
    });
    assert.equal(unbounded.status, 400, `Expected 400 on >9 combinations, got ${unbounded.status}`);

    // Live coordination state endpoint
    const liveRes = await fetch(`${base}/api/coordination/live`, { headers: sbHeaders });
    assert.equal(liveRes.status, 200);
    const liveJson = (await liveRes.json()) as {
      cityWideCoordination: { connectedIntersectionCount: number; corridorPlans: unknown[] };
    };
    assert.equal(liveJson.cityWideCoordination.connectedIntersectionCount, 14);
    assert.equal(liveJson.cityWideCoordination.corridorPlans.length, 5);

    // Balanced multi-corridor route endpoint
    const balRes = await fetch(`${base}/api/routes/balanced`, {
      method: 'POST',
      headers: sbHeaders,
      body: JSON.stringify({ originId: 'lalghati', destinationId: 'aiims-bhopal', algorithm: 'astar' }),
    });
    assert.equal(balRes.status, 200);
    const balJson = (await balRes.json()) as { alternatives: unknown[]; primaryRoute: { reachable: boolean } };
    assert.equal(balJson.primaryRoute.reachable, true);
    assert.ok(balJson.alternatives.length >= 2);

    // Bounded network benchmark endpoint
    const benchRes = await fetch(`${base}/api/benchmarks/network`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'HTTP API Smoke Multi-Seed',
        seeds: [202604, 202605],
        demandLevels: [1.0],
        steps: 30,
      }),
    });
    assert.equal(benchRes.status, 200);
    const benchJson = (await benchRes.json()) as { runs: unknown[] };
    assert.equal(benchJson.runs.length, 8);

    return '401 auth guard, 400 unbounded compute guard, 200 /api/coordination/live, /api/routes/balanced & /api/benchmarks/network verified';
  });

  const passed = results.filter((r) => r.passed).length;
  console.log(`\n=== Module 7 Verification Summary: ${passed}/${results.length} passed ===`);
  if (passed !== results.length) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Unhandled error in Module 7 verification:', err);
  process.exit(1);
});
