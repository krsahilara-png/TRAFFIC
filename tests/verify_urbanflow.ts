/**
 * Comprehensive UrbanFlow Automated Verification Suite
 *
 * Covers:
 *  1. Strict Signal State Machine (GREEN -> YELLOW 3s -> ALL_RED 2s -> NEXT_GREEN)
 *  2. Safe Emergency Preemption (no instant conflicting green flips)
 *  3. Exact Multi-Hop Emergency Axis Selection Across 90-Degree Turns
 *  4. Post-Passage Emergency Recovery Phase
 *  5. Pedestrian-Safe Min/Max Green Bounds (15s–55s) & Unsafe Override Rejection
 *  6. Calibrated High-Demand Spillback Gating (Downstream Receiving Links Only)
 *  7. BPR Congestion Delay Under Real Congested Conditions
 *  8. Partial Road Closures (50% Capacity/Speed Penalty, Reachable)
 *  9. Full Closures, Dynamic Rerouting & Strict Traffic Conservation
 * 10. Corridor Progression Offset Calculation
 * 11. Scientifically Fair Seeded Benchmark & Repeatability
 * 12. Live HTTP Security, Input Validation, Session Isolation & Honest Health Probe
 * 13. Live Cloud SQL PostgreSQL Ownership / IDOR Enforcement (with Cleanup)
 * 14. Live WebSocket Disconnect & Exponential-Backoff Reconnection
 */

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { eq, inArray } from 'drizzle-orm';
import WebSocket from 'ws';
import { MAP_TILE_PROVIDERS, TILE_PROVIDER_FALLBACK_ORDER, getNextFallbackTileProvider } from '../src/map/tileProviders.ts';
import { BHOPAL_NETWORK, SEGMENT_BY_ID } from '../src/traffic/bhopalNetwork.ts';
import {
  ALL_RED_CLEARANCE_SECONDS,
  MAX_GREEN_SECONDS,
  MIN_GREEN_SECONDS,
  YELLOW_CLEARANCE_SECONDS,
  computeCorridorProgressionOffsets,
  computeRoute,
} from '../src/simulation/algorithms.ts';
import {
  UrbanFlowSimulationEngine,
  generateDeterministicArrivalSchedule,
  runFixedVsAdaptiveBenchmark,
} from '../src/simulation/trafficEngine.ts';
import { computeReconnectDelayMs } from '../src/hooks/useUrbanFlow.ts';
import { db, pool } from '../src/db/index.ts';
import {
  benchmarkRuns,
  cameraSources,
  emergencyDispatches,
  roadClosures,
  signalOverrides,
  users,
} from '../src/db/schema.ts';
import {
  createBenchmarkRun,
  createCameraSource,
  createEmergencyDispatch,
  createRoadClosure,
  deactivateRoadClosure,
  deleteBenchmarkRun,
  deleteCameraSource,
  deleteSignalOverride,
  getOrCreateUser,
  listBenchmarkRuns,
  listCameraSources,
  listEmergencyDispatches,
  listRoadClosures,
  listSignalOverrides,
  updateEmergencyDispatchStatus,
  upsertSignalOverride,
} from '../src/db/queries.ts';
import type { SignalPhase } from '../src/types/traffic.ts';

const BASE_URL = 'http://127.0.0.1:3000';
const WS_BASE_URL = 'ws://127.0.0.1:3000';

let passed = 0;
let failed = 0;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function runCheck(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`[PASS] ${name}`);
  } catch (err) {
    failed += 1;
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[FAIL] ${name}\n       -> ${msg}`);
  }
}

async function main() {
  console.log('=== UrbanFlow Automated Engineering Verification Suite ===\n');

  // ---------------------------------------------------------------------------
  // 1. Signal State Machine: GREEN -> YELLOW (3s) -> ALL_RED (2s) -> NEXT_GREEN
  // ---------------------------------------------------------------------------
  await runCheck('1. Strict signal state machine (GREEN -> YELLOW 3s -> ALL_RED 2s -> NEXT_GREEN)', () => {
    const engine = new UrbanFlowSimulationEngine(202604, 'adaptive');
    const prevPhase = new Map<string, { phase: SignalPhase; axis: 'NS' | 'EW' }>();
    const yellowTicks = new Map<string, number>();
    const allRedTicks = new Map<string, number>();
    let observedCompleteSwitches = 0;

    for (const [id, sig] of Object.entries(engine.getSnapshot().signals)) {
      prevPhase.set(id, { phase: sig.phase, axis: sig.activeAxis });
    }

    for (let t = 1; t <= 260; t++) {
      engine.step(1);
      const snap = engine.getSnapshot();
      for (const [id, sig] of Object.entries(snap.signals)) {
        const prev = prevPhase.get(id)!;

        // Illegal direct transition YELLOW -> GREEN is strictly forbidden
        assert(
          !(prev.phase === 'YELLOW' && sig.phase === 'GREEN'),
          `Illegal direct YELLOW -> GREEN transition at ${id} on tick ${t}`,
        );
        // Illegal direct conflicting GREEN -> GREEN axis flip is strictly forbidden
        assert(
          !(prev.phase === 'GREEN' && sig.phase === 'GREEN' && prev.axis !== sig.activeAxis),
          `Illegal conflicting GREEN flip ${prev.axis} -> ${sig.activeAxis} at ${id} on tick ${t}`,
        );

        if (sig.phase === 'YELLOW') {
          yellowTicks.set(id, (yellowTicks.get(id) ?? 0) + 1);
        } else if (prev.phase === 'YELLOW' && sig.phase === 'ALL_RED') {
          const yDur = yellowTicks.get(id) ?? 0;
          assert(
            yDur === YELLOW_CLEARANCE_SECONDS,
            `Expected ${YELLOW_CLEARANCE_SECONDS}s YELLOW at ${id}, observed ${yDur}s on tick ${t}`,
          );
          yellowTicks.set(id, 0);
          allRedTicks.set(id, 1);
        } else if (sig.phase === 'ALL_RED') {
          allRedTicks.set(id, (allRedTicks.get(id) ?? 0) + 1);
        } else if (prev.phase === 'ALL_RED' && sig.phase === 'GREEN') {
          const arDur = allRedTicks.get(id) ?? 0;
          assert(
            arDur === ALL_RED_CLEARANCE_SECONDS,
            `Expected ${ALL_RED_CLEARANCE_SECONDS}s ALL_RED at ${id}, observed ${arDur}s on tick ${t}`,
          );
          allRedTicks.set(id, 0);
          observedCompleteSwitches += 1;
        }

        prevPhase.set(id, { phase: sig.phase, axis: sig.activeAxis });
      }
    }

    assert(
      observedCompleteSwitches >= 30,
      `Expected >=30 complete safe switches over 260 ticks, observed ${observedCompleteSwitches}`,
    );
    console.log(`       Verified ${observedCompleteSwitches} complete GREEN->YELLOW(3s)->ALL_RED(2s)->GREEN transitions.`);
  });

  // ---------------------------------------------------------------------------
  // 2 & 3. Safe Emergency Preemption + Exact 2nd-Hop Axis Selection (90° turn)
  // ---------------------------------------------------------------------------
  await runCheck('2-3. Safe emergency preemption (no unsafe flips) & exact 2nd-hop axis on 90° turn', () => {
    const engine = new UrbanFlowSimulationEngine(202604, 'adaptive');
    // Force rani-kamlapati to conflicting NS GREEN and mp-nagar to conflicting EW GREEN
    engine.configureSignalPhaseForTest('rani-kamlapati', 'NS', 25);
    engine.configureSignalPhaseForTest('mp-nagar', 'EW', 25);

    const corridor = engine.dispatchEmergency({
      unitCode: 'VERIFY-AMB-90',
      vehicleType: 'ambulance',
      originId: 'aiims-bhopal',
      destinationId: 'board-office',
    });
    assert(corridor !== null, 'Emergency dispatch aiims-bhopal -> board-office should be reachable');

    // Verify expected geometry of the 2-hop turn:
    // seg-rkmp-aiims is EW (entering rani-kamlapati), seg-mpnagar-rkmp is NS (entering mp-nagar)
    const seg1 = SEGMENT_BY_ID.get(corridor.routeSegmentIds[0]);
    const seg2 = SEGMENT_BY_ID.get(corridor.routeSegmentIds[1]);
    assert(seg1 && seg2, 'Emergency route should have at least 2 segments');
    const hop1Node = corridor.routeNodeIds[1];
    const hop2Node = corridor.routeNodeIds[2];

    const hop1Seq: string[] = [];
    const hop2Seq: string[] = [];
    let verifiedHop2Axis = false;

    // Record t=0 immediately after dispatchEmergency() initiates YELLOW clearance
    const s0 = engine.getSnapshot();
    hop1Seq.push(`${s0.signals[hop1Node].activeAxis}:${s0.signals[hop1Node].phase}`);
    hop2Seq.push(`${s0.signals[hop2Node].activeAxis}:${s0.signals[hop2Node].phase}`);

    for (let t = 1; t <= 12; t++) {
      engine.step(1);
      const s = engine.getSnapshot();
      const s1 = s.signals[hop1Node];
      const s2 = s.signals[hop2Node];
      hop1Seq.push(`${s1.activeAxis}:${s1.phase}`);
      hop2Seq.push(`${s2.activeAxis}:${s2.phase}`);

      if (s2.emergencyPreempted && s2.emergencyTargetAxis === seg2.axis) {
        verifiedHop2Axis = true;
      }
    }

    // Confirm hop 1 (conflicting NS GREEN -> needed EW) observed 3 YELLOW ticks (t=0,1,2), 2 ALL_RED ticks (t=3,4), then EW:GREEN (t=5)
    const expectedPrefix = [
      'NS:YELLOW',
      'NS:YELLOW',
      'NS:YELLOW',
      'NS:ALL_RED',
      'NS:ALL_RED',
      `${seg1.axis}:GREEN`,
    ];
    if (hop1Node === 'rani-kamlapati' && seg1.axis === 'EW') {
      for (let i = 0; i < expectedPrefix.length; i++) {
        assert(
          hop1Seq[i] === expectedPrefix[i],
          `At step ${i + 1}, expected ${hop1Node}=${expectedPrefix[i]}, got ${hop1Seq[i]} (full: ${hop1Seq.join(', ')})`,
        );
      }
    }
    assert(
      verifiedHop2Axis,
      `2nd-hop junction ${hop2Node} was not preempted with exact incoming segment axis ${seg2.axis} (seq: ${hop2Seq.join(', ')})`,
    );
    console.log(
      `       Hop 1 (${hop1Node}, need ${seg1.axis}): ${hop1Seq.slice(0, 6).join(' -> ')} | Hop 2 (${hop2Node}, need ${seg2.axis}) axis verified.`,
    );
  });

  // ---------------------------------------------------------------------------
  // 4. Emergency Post-Passage Recovery Phase
  // ---------------------------------------------------------------------------
  await runCheck('4. Emergency post-passage recovery serves interrupted cross-direction', () => {
    const engine = new UrbanFlowSimulationEngine(202604, 'adaptive');
    engine.configureSignalPhaseForTest('rani-kamlapati', 'NS', 25);

    const corridor = engine.dispatchEmergency({
      unitCode: 'VERIFY-REC-01',
      vehicleType: 'ambulance',
      originId: 'aiims-bhopal',
      destinationId: 'board-office',
    });
    assert(corridor !== null, 'Emergency dispatch should succeed');

    let sawRecoveryActive = false;
    let sawEmergencyComplete = false;
    for (let t = 1; t <= 420; t++) {
      engine.step(1);
      const snap = engine.getSnapshot();
      const s = snap.signals['rani-kamlapati'];
      if (s.emergencyRecoverySec > 0 && s.activeAxis === 'NS' && s.phase === 'GREEN') {
        sawRecoveryActive = true;
      }
      if (engine.getEmergencyCompletedTravelSec() !== null && snap.activeEmergencies.length === 0) {
        sawEmergencyComplete = true;
      }
      if (sawRecoveryActive && sawEmergencyComplete) break;
    }

    assert(sawEmergencyComplete, 'Emergency vehicle should complete 4.45km corridor and clear activeEmergencies within 420 ticks');
    assert(
      sawRecoveryActive,
      'Interrupted NS cross-direction at rani-kamlapati did not receive post-passage recovery GREEN phase',
    );
    console.log(
      `       Verified emergency passage completion (${engine.getEmergencyCompletedTravelSec()}s) and interrupted NS cross-direction recovery GREEN.`,
    );
  });

  // ---------------------------------------------------------------------------
  // 5. Pedestrian-Safe Min/Max Green Bounds (15s–55s) & Unsafe Override Rejection
  // ---------------------------------------------------------------------------
  await runCheck('5. Pedestrian-safe 15s–55s green bounds & unsafe manual override rejection', () => {
    const engine = new UrbanFlowSimulationEngine(202604, 'adaptive');

    let rejectedLow = false;
    try {
      engine.applyIntersectionOverride({
        intersectionId: 'board-office',
        controlMode: 'manual',
        greenNsSeconds: 5,
        greenEwSeconds: 30,
        spillbackGuard: true,
      });
    } catch {
      rejectedLow = true;
    }
    assert(rejectedLow, 'applyIntersectionOverride must reject greenNsSeconds=5 (<15s pedestrian min)');

    let rejectedHigh = false;
    try {
      engine.applyIntersectionOverride({
        intersectionId: 'board-office',
        controlMode: 'manual',
        greenNsSeconds: 30,
        greenEwSeconds: 90,
        spillbackGuard: true,
      });
    } catch {
      rejectedHigh = true;
    }
    assert(rejectedHigh, 'applyIntersectionOverride must reject greenEwSeconds=90 (>55s max)');

    let rejectedBadId = false;
    try {
      engine.applyIntersectionOverride({
        intersectionId: 'nonexistent-junction',
        controlMode: 'manual',
        greenNsSeconds: 25,
        greenEwSeconds: 25,
        spillbackGuard: true,
      });
    } catch {
      rejectedBadId = true;
    }
    assert(rejectedBadId, 'applyIntersectionOverride must reject unknown intersection IDs');

    // Run 180 ticks and assert every newly started GREEN phase respects [15, 55]
    const prev = new Map<string, SignalPhase>();
    for (const [id, sig] of Object.entries(engine.getSnapshot().signals)) {
      prev.set(id, sig.phase);
    }
    for (let t = 1; t <= 180; t++) {
      engine.step(1);
      for (const [id, sig] of Object.entries(engine.getSnapshot().signals)) {
        if (prev.get(id) === 'ALL_RED' && sig.phase === 'GREEN') {
          assert(
            sig.remainingSeconds >= MIN_GREEN_SECONDS && sig.remainingSeconds <= MAX_GREEN_SECONDS,
            `Signal ${id} started GREEN with out-of-bounds duration ${sig.remainingSeconds}s`,
          );
        }
        prev.set(id, sig.phase);
      }
    }
    console.log(`       Rejected unsafe overrides (<${MIN_GREEN_SECONDS}s, >${MAX_GREEN_SECONDS}s, invalid ID); all runtime greens within [${MIN_GREEN_SECONDS}s, ${MAX_GREEN_SECONDS}s].`);
  });

  // ---------------------------------------------------------------------------
  // 6 & 7. Calibrated High Demand -> Downstream Spillback Gating & BPR Delay > 0
  // ---------------------------------------------------------------------------
  await runCheck('6-7. High-demand downstream spillback gating & positive BPR congestion delay', () => {
    const engine = new UrbanFlowSimulationEngine(202604, 'adaptive');
    engine.demandMultiplier = 2.2;
    engine.setSpillbackGuard(true);

    let peakOccupancyPct = 0;
    let peakDownstreamOcc = 0;
    let maxBprDelaySec = 0;

    for (let t = 1; t <= 220; t++) {
      engine.step(1);
      const snap = engine.getSnapshot();
      for (const m of Object.values(snap.segmentMetrics)) {
        const occ = Math.max(m.forwardOccupancyPct, m.reverseOccupancyPct);
        if (occ > peakOccupancyPct) peakOccupancyPct = occ;
      }
      for (const sig of Object.values(snap.signals)) {
        if (sig.occupancyPct > peakDownstreamOcc) peakDownstreamOcc = sig.occupancyPct;
      }
      if (t % 20 === 0) {
        const route = computeRoute({
          originId: 'lalghati',
          destinationId: 'aiims-bhopal',
          algorithm: 'astar',
          segmentMetrics: snap.segmentMetrics,
          signals: snap.signals,
        });
        if (route.congestionDelaySeconds > maxBprDelaySec) {
          maxBprDelaySec = route.congestionDelaySeconds;
        }
      }
    }

    const spillbackEvents = engine.getSpillbackEventCount();
    assert(
      peakOccupancyPct >= 60,
      `Expected calibrated high demand to produce >=60% link occupancy, got ${peakOccupancyPct}%`,
    );
    assert(
      spillbackEvents > 0,
      `Expected downstream spillback gating events > 0 under 2.2x demand (peak downstream occ=${peakDownstreamOcc}%), got ${spillbackEvents}`,
    );
    assert(
      maxBprDelaySec > 0,
      `Expected BPR congestion delay > 0s under congested conditions, got ${maxBprDelaySec}s`,
    );
    console.log(
      `       Peak link occ=${peakOccupancyPct}%, peak downstream occ=${peakDownstreamOcc}%, spillbackEvents=${spillbackEvents}, max BPR delay=${maxBprDelaySec}s.`,
    );
  });

  // ---------------------------------------------------------------------------
  // 8. Partial Road Closure (50% Speed/Capacity Penalty, Still Reachable)
  // ---------------------------------------------------------------------------
  await runCheck('8. Partial road closure halves effective capacity/speed & increases ETA while reachable', () => {
    const base = computeRoute({
      originId: 'lalghati',
      destinationId: 'vip-retghat',
      algorithm: 'astar',
    });
    const partial = computeRoute({
      originId: 'lalghati',
      destinationId: 'vip-retghat',
      algorithm: 'astar',
      closuresBySegment: new Map([
        ['seg-lalghati-vip', { segmentId: 'seg-lalghati-vip', reason: 'Lane repair', severity: 'partial' }],
      ]),
    });

    assert(base.reachable && partial.reachable, 'Partial closure corridor must remain reachable');
    assert(
      partial.partialClosureSegmentsUsed.includes('seg-lalghati-vip'),
      'Route should report seg-lalghati-vip in partialClosureSegmentsUsed',
    );
    assert(
      partial.predictedEtaSeconds > base.predictedEtaSeconds,
      `Partial closure ETA (${partial.predictedEtaSeconds}s) should exceed normal ETA (${base.predictedEtaSeconds}s)`,
    );
    assert(
      partial.congestionDelaySeconds > base.congestionDelaySeconds,
      `Partial closure delay (${partial.congestionDelaySeconds}s) should exceed baseline (${base.congestionDelaySeconds}s)`,
    );
    console.log(
      `       Normal ETA=${base.predictedEtaSeconds}s -> Partial closure ETA=${partial.predictedEtaSeconds}s (+${partial.congestionDelaySeconds}s delay).`,
    );
  });

  // ---------------------------------------------------------------------------
  // 9. Full Closure Dynamic Rerouting & Strict Traffic Conservation
  // ---------------------------------------------------------------------------
  await runCheck('9. Full road closure reroutes vehicles & strictly preserves traffic conservation', () => {
    const engine = new UrbanFlowSimulationEngine(202604, 'adaptive');
    for (let t = 1; t <= 40; t++) engine.step(1);

    // Close a busy central arterial corridor
    engine.setClosedSegments([
      { segmentId: 'seg-board-mpnagar', reason: 'Utility excavation', severity: 'full' },
      { segmentId: 'seg-roshanpura-board', reason: 'VIP movement', severity: 'full' },
    ]);

    for (let t = 1; t <= 60; t++) {
      engine.step(1);
      const snap = engine.getSnapshot();
      const accounted =
        snap.summary.totalVehicles + snap.summary.completedTrips + snap.summary.cancelledTrips;
      assert(
        accounted === snap.summary.totalSpawned,
        `Conservation violated on tick ${snap.tick}: totalSpawned=${snap.summary.totalSpawned}, active+completed+cancelled=${accounted}`,
      );
      // No active vehicle should remain on a full-closed segment
      const onClosed = snap.vehicles.filter(
        (v) => v.segmentId === 'seg-board-mpnagar' || v.segmentId === 'seg-roshanpura-board',
      );
      assert(
        onClosed.length === 0,
        `Found ${onClosed.length} vehicle(s) still traveling on full-closed segments`,
      );
    }

    const finalSnap = engine.getSnapshot();
    assert(
      finalSnap.summary.reroutedTrips > 0,
      `Expected dynamic reroutedTrips > 0 after closing central corridors, got ${finalSnap.summary.reroutedTrips}`,
    );
    console.log(
      `       Conservation exact: spawned=${finalSnap.summary.totalSpawned} === active(${finalSnap.summary.totalVehicles}) + completed(${finalSnap.summary.completedTrips}) + cancelled(${finalSnap.summary.cancelledTrips}); rerouted=${finalSnap.summary.reroutedTrips}.`,
    );
  });

  // ---------------------------------------------------------------------------
  // 10. Coordinated Progression Offsets
  // ---------------------------------------------------------------------------
  await runCheck('10. Corridor progression offsets computed from inter-junction travel times', () => {
    const offsets = computeCorridorProgressionOffsets(BHOPAL_NETWORK, 'board-office');
    assert(offsets['board-office'] === 0, 'Reference hub board-office must have 0s offset');
    const uniqueOffsets = new Set(Object.values(offsets));
    assert(uniqueOffsets.size >= 8, `Expected diverse travel-time offsets across 14 nodes, got ${uniqueOffsets.size}`);
    for (const [id, off] of Object.entries(offsets)) {
      assert(off >= 0 && off < 64, `Offset for ${id} out of reference cycle bounds [0,63]: ${off}`);
    }
    console.log(`       Verified ${uniqueOffsets.size} distinct travel-time progression offsets (board-office=0s, mp-nagar=${offsets['mp-nagar']}s, rkmp=${offsets['rani-kamlapati']}s).`);
  });

  // ---------------------------------------------------------------------------
  // 11. Scientifically Fair Seeded Benchmark & Repeatability
  // ---------------------------------------------------------------------------
  await runCheck('11. Scientifically fair benchmark: identical arrival schedule & bit-for-bit repeatability', () => {
    const schedA = generateDeterministicArrivalSchedule({ seed: 4242, demandMultiplier: 1.5, steps: 120 });
    const schedB = generateDeterministicArrivalSchedule({ seed: 4242, demandMultiplier: 1.5, steps: 120 });
    assert(
      JSON.stringify(schedA) === JSON.stringify(schedB),
      'Seeded arrival schedule is not deterministic',
    );

    const run1 = runFixedVsAdaptiveBenchmark({
      name: 'Fair Verification Run 1',
      seed: 4242,
      demandMultiplier: 1.5,
      steps: 120,
      adaptiveMode: 'coordinated',
    });
    const run2 = runFixedVsAdaptiveBenchmark({
      name: 'Fair Verification Run 1',
      seed: 4242,
      demandMultiplier: 1.5,
      steps: 120,
      adaptiveMode: 'coordinated',
    });

    assert(run1.identicalArrivalSchedule === true, 'Benchmark must mark identicalArrivalSchedule=true');
    assert(run1.scheduledArrivals === schedA.length, 'scheduledArrivals must match generated schedule length');
    assert(
      JSON.stringify(run1) === JSON.stringify(run2),
      'Repeated benchmark with same seed/demand/steps did not produce identical results',
    );
    console.log(
      `       Seed 4242 (${run1.scheduledArrivals} shared arrivals): Fixed wait=${run1.fixed.avgWaitSec}s / travel=${run1.fixed.avgTravelTimeSec}s / throughput=${run1.fixed.completedTrips} / spillback=${run1.fixed.spillbackEvents} vs Adaptive wait=${run1.adaptive.avgWaitSec}s / travel=${run1.adaptive.avgTravelTimeSec}s / throughput=${run1.adaptive.completedTrips} / spillback=${run1.adaptive.spillbackEvents} (wait delta ${run1.waitReductionPct}%).`,
    );
  });

  // ---------------------------------------------------------------------------
  // 12. Live HTTP Security, Input Validation, Session Isolation & Health Probe
  // ---------------------------------------------------------------------------
  await runCheck('12. Live HTTP security, validation, session isolation & honest /api/health probe', async () => {
    const hDefaultRes = await fetch(`${BASE_URL}/api/health`);
    assert(hDefaultRes.status === 200, `GET /api/health returned ${hDefaultRes.status}`);
    const hDefault = (await hDefaultRes.json()) as { databaseStatus: string; databaseConfigured: boolean };
    assert(
      hDefault.databaseStatus === 'configured',
      `Default /api/health should report databaseStatus='configured' without eager probe, got '${hDefault.databaseStatus}'`,
    );

    const hProbeRes = await fetch(`${BASE_URL}/api/health?probe=db`);
    assert(hProbeRes.status === 200, `GET /api/health?probe=db returned ${hProbeRes.status}`);
    const hProbeText = await hProbeRes.text();
    const hProbe = JSON.parse(hProbeText) as {
      databaseStatus: string;
      databaseLatencyMs?: number | null;
      firebaseConfigured?: boolean;
      firebaseProjectId?: string | null;
      websocketPath?: string;
    };
    assert(
      hProbe.databaseStatus === 'connected',
      `Explicit /api/health?probe=db should report databaseStatus='connected', got '${hProbe.databaseStatus}'`,
    );
    assert(
      typeof hProbe.databaseLatencyMs === 'number' && hProbe.databaseLatencyMs >= 0,
      `Expected measured databaseLatencyMs from /api/health?probe=db, got ${String(hProbe.databaseLatencyMs)}`,
    );
    assert(
      hProbe.firebaseConfigured === true && Boolean(hProbe.firebaseProjectId),
      'Expected firebaseConfigured=true and firebaseProjectId on /api/health',
    );
    assert(hProbe.websocketPath === '/ws/traffic', 'Expected websocketPath=/ws/traffic on /api/health');
    assert(
      !/password|secret|private_key|sql_password/i.test(hProbeText),
      'Health endpoint response must never leak credentials or secrets',
    );

    // Unauthenticated DB state read -> 401
    const unauthDb = await fetch(`${BASE_URL}/api/db/state`);
    assert(unauthDb.status === 401, `Unauthenticated /api/db/state must return 401, got ${unauthDb.status}`);

    // Malformed JWT Bearer token -> 401 cleanly
    const badJwtDb = await fetch(`${BASE_URL}/api/db/state`, {
      headers: { Authorization: 'Bearer not-a-real-jwt' },
    });
    assert(badJwtDb.status === 401, `Malformed Bearer JWT must return 401, got ${badJwtDb.status}`);

    // Headerless simulation write -> 401
    const noSandboxWrite = await fetch(`${BASE_URL}/api/simulation/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'step' }),
    });
    assert(
      noSandboxWrite.status === 401,
      `Headerless POST /api/simulation/control must return 401, got ${noSandboxWrite.status}`,
    );

    // Valid sandbox header + invalid intersectionId -> 400
    const sandboxA = 'sbx_verify_alpha_001';
    const sandboxB = 'sbx_verify_bravo_002';

    const badNodeRes = await fetch(`${BASE_URL}/api/simulation/signals/override`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-UrbanFlow-Sandbox-Id': sandboxA,
      },
      body: JSON.stringify({
        intersectionId: 'fake-junction-99',
        controlMode: 'manual',
        greenNsSeconds: 30,
        greenEwSeconds: 30,
        spillbackGuard: true,
      }),
    });
    assert(badNodeRes.status === 400, `Invalid intersectionId must return 400, got ${badNodeRes.status}`);

    // Valid sandbox header + unsafe green duration (<15s) -> 400
    const unsafeGreenRes = await fetch(`${BASE_URL}/api/simulation/signals/override`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-UrbanFlow-Sandbox-Id': sandboxA,
      },
      body: JSON.stringify({
        intersectionId: 'board-office',
        controlMode: 'manual',
        greenNsSeconds: 5,
        greenEwSeconds: 30,
        spillbackGuard: true,
      }),
    });
    assert(unsafeGreenRes.status === 400, `Unsafe greenNsSeconds=5 must return 400, got ${unsafeGreenRes.status}`);

    // Session isolation: Sandbox A closes a road; Sandbox B must NOT see Sandbox A's closure
    const closeRes = await fetch(`${BASE_URL}/api/simulation/closures`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-UrbanFlow-Sandbox-Id': sandboxA,
      },
      body: JSON.stringify({
        segmentId: 'seg-board-mpnagar',
        reason: 'Sandbox A test closure',
        severity: 'partial',
        active: true,
      }),
    });
    assert(closeRes.status === 200, `Sandbox A closure write should return 200, got ${closeRes.status}`);

    const stateBRes = await fetch(`${BASE_URL}/api/simulation/state`, {
      headers: { 'X-UrbanFlow-Sandbox-Id': sandboxB },
    });
    const stateB = (await stateBRes.json()) as { activeClosures: { segmentId: string }[] };
    assert(
      !stateB.activeClosures.some((c) => c.segmentId === 'seg-board-mpnagar'),
      'Sandbox B observed Sandbox A closure — sandbox sessions are not isolated!',
    );
    console.log('       Verified /api/health (configured vs connected), 401 auth guards, 400 schema validation, and sandbox isolation.');
  });

  // ---------------------------------------------------------------------------
  // 13. Live PostgreSQL Ownership & IDOR Enforcement (with Cleanup)
  // ---------------------------------------------------------------------------
  await runCheck('13. Cloud SQL PostgreSQL ownership & IDOR enforcement across all persisted tables', async () => {
    const suffix = `${Date.now()}`;
    const actorA = await getOrCreateUser(`verify-uid-a-${suffix}`, `verify-a-${suffix}@urbanflow.local`, 'Verify A');
    const actorB = await getOrCreateUser(`verify-uid-b-${suffix}`, `verify-b-${suffix}@urbanflow.local`, 'Verify B');

    try {
      const closureA = await createRoadClosure(actorA, 'seg-board-mpnagar', 'Verify ownership test', 'partial');
      const overrideA = await upsertSignalOverride(actorA, {
        intersectionId: 'board-office',
        controlMode: 'manual',
        greenNsSeconds: 32,
        greenEwSeconds: 28,
        spillbackGuard: true,
      });
      const dispatchA = await createEmergencyDispatch(actorA, {
        unitCode: 'VERIFY-OWN-1',
        vehicleType: 'ambulance',
        originId: 'aiims-bhopal',
        destinationId: 'board-office',
        routeIntersectionIds: ['aiims-bhopal', 'rani-kamlapati', 'mp-nagar', 'board-office'],
        estimatedEtaSeconds: 180,
      });
      const benchA = await createBenchmarkRun(actorA, {
        name: 'Verify Ownership Bench',
        seed: 99,
        demandMultiplier: 1.2,
        steps: 60,
        fixedAvgWaitSec: 12,
        adaptiveAvgWaitSec: 10,
        fixedThroughput: 20,
        adaptiveThroughput: 24,
        fixedMaxQueue: 8,
        adaptiveMaxQueue: 6,
        waitReductionPct: 16.7,
      });
      const camA = await createCameraSource(actorA, {
        cameraCode: `CAM-V-${suffix.slice(-4)}`,
        intersectionId: 'board-office',
        direction: 'N',
        sourceType: 'test_bench',
      });

      // Operator B MUST NOT see any of Operator A's records
      assert((await listRoadClosures(actorB)).every((r) => r.id !== closureA.id), 'Operator B saw Operator A road closure');
      assert((await listSignalOverrides(actorB)).every((r) => r.id !== overrideA.id), 'Operator B saw Operator A signal override');
      assert((await listEmergencyDispatches(actorB)).every((r) => r.id !== dispatchA.id), 'Operator B saw Operator A emergency dispatch');
      assert((await listBenchmarkRuns(actorB)).every((r) => r.id !== benchA.id), 'Operator B saw Operator A benchmark run');
      assert((await listCameraSources(actorB)).every((r) => r.id !== camA.id), 'Operator B saw Operator A camera source');

      // Operator B MUST NOT mutate or delete any of Operator A's records (SQL WHERE userId check)
      assert((await deactivateRoadClosure(closureA.id, actorB)) === null, 'IDOR: Operator B deactivated Operator A closure!');
      assert((await deleteSignalOverride(overrideA.id, actorB)) === null, 'IDOR: Operator B deleted Operator A signal override!');
      assert((await updateEmergencyDispatchStatus(dispatchA.id, actorB, 'cancelled')) === null, 'IDOR: Operator B mutated Operator A dispatch!');
      assert((await deleteBenchmarkRun(benchA.id, actorB)) === null, 'IDOR: Operator B deleted Operator A benchmark!');
      assert((await deleteCameraSource(camA.id, actorB)) === null, 'IDOR: Operator B deleted Operator A camera!');

      // Operator B upserting signal override on same junction MUST NOT overwrite Operator A's override
      const overrideB = await upsertSignalOverride(actorB, {
        intersectionId: 'board-office',
        controlMode: 'adaptive',
        greenNsSeconds: 20,
        greenEwSeconds: 20,
        spillbackGuard: false,
      });
      assert(overrideB.id !== overrideA.id, 'Operator B signal override collided with Operator A record!');
      const listAOverrides = await listSignalOverrides(actorA);
      const stillA = listAOverrides.find((o) => o.id === overrideA.id);
      assert(stillA && stillA.greenNsSeconds === 32, 'Operator A signal override was modified by Operator B!');

      // Operator A CAN cleanly deactivate/delete their own records
      const deactA = await deactivateRoadClosure(closureA.id, actorA);
      assert(deactA !== null && deactA.active === false, 'Owner Operator A failed to deactivate own road closure');
      console.log('       Verified SQL WHERE ownership isolation across all 5 operational tables for Operator A vs Operator B.');
    } finally {
      // Guaranteed cleanup so verification leaves zero test rows in Cloud SQL
      const testUserIds = [actorA.id, actorB.id];
      await db.delete(roadClosures).where(inArray(roadClosures.userId, testUserIds));
      await db.delete(signalOverrides).where(inArray(signalOverrides.userId, testUserIds));
      await db.delete(emergencyDispatches).where(inArray(emergencyDispatches.userId, testUserIds));
      await db.delete(benchmarkRuns).where(inArray(benchmarkRuns.userId, testUserIds));
      await db.delete(cameraSources).where(inArray(cameraSources.userId, testUserIds));
      await db.delete(users).where(eq(users.id, actorA.id));
      await db.delete(users).where(eq(users.id, actorB.id));
    }
  });

  // ---------------------------------------------------------------------------
  // 14. WebSocket Disconnect & Bounded Exponential-Backoff Reconnection
  // ---------------------------------------------------------------------------
  await runCheck('14. Live WebSocket disconnect & bounded exponential-backoff reconnection', async () => {
    const delays = [0, 1, 2, 3, 4, 5].map((a) => computeReconnectDelayMs(a));
    assert(
      JSON.stringify(delays) === JSON.stringify([1000, 2000, 4000, 8000, 15000, 15000]),
      `Unexpected backoff sequence: ${JSON.stringify(delays)}`,
    );

    const sandboxWs = 'sbx_verify_ws_001';
    const wsUrl = `${WS_BASE_URL}/ws/traffic?sandboxId=${sandboxWs}`;

    const waitForFirstTick = (url: string) =>
      new Promise<{ ws: WebSocket; tick: number }>((resolve, reject) => {
        const ws = new WebSocket(url);
        const timer = setTimeout(() => {
          ws.terminate();
          reject(new Error('WebSocket timed out waiting for snapshot'));
        }, 5000);
        ws.on('message', (raw) => {
          const parsed = JSON.parse(String(raw)) as { type?: string; data?: { tick?: number } };
          if (parsed.type === 'simulation_snapshot' && typeof parsed.data?.tick === 'number') {
            clearTimeout(timer);
            resolve({ ws, tick: parsed.data.tick });
          }
        });
        ws.on('error', (e) => {
          clearTimeout(timer);
          reject(e);
        });
      });

    const first = await waitForFirstTick(wsUrl);
    // Simulate unexpected disconnect
    await new Promise<void>((resolve) => {
      first.ws.once('close', () => resolve());
      first.ws.close();
    });

    // Advance one tick via API then reconnect and confirm resumed stream
    await fetch(`${BASE_URL}/api/simulation/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-UrbanFlow-Sandbox-Id': sandboxWs },
      body: JSON.stringify({ action: 'step' }),
    });

    const second = await waitForFirstTick(wsUrl);
    second.ws.close();
    assert(
      second.tick > first.tick,
      `Reconnected WS tick (${second.tick}) should advance past pre-disconnect tick (${first.tick})`,
    );
    console.log(`       Backoff verified (${delays.join('ms -> ')}ms); live WS reconnected cleanly (tick ${first.tick} -> ${second.tick}).`);
  });

  // ---------------------------------------------------------------------------
  // 15. Keyless OpenStreetMap Tile Primary + Fallback, ONNX /ort Asset Serving & Clean Stack
  // ---------------------------------------------------------------------------
  await runCheck('15. Keyless OpenStreetMap map config (zero CARTO), /ort ?import serving & zero Supabase artifacts', async () => {
    assert(TILE_PROVIDER_FALLBACK_ORDER.length === 3, 'Expected 3 ordered keyless tile modes (osm_standard -> osm_hot -> vector_only)');
    assert(TILE_PROVIDER_FALLBACK_ORDER[0] === 'osm_standard', 'Primary map tile provider must be osm_standard');
    assert(
      MAP_TILE_PROVIDERS.osm_standard.urlTemplate === 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      'Primary tile URL must be https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    );
    for (const id of TILE_PROVIDER_FALLBACK_ORDER) {
      const spec = MAP_TILE_PROVIDERS[id];
      assert(spec.requiresApiKey === false, `Map provider ${id} must never require an API key`);
      if (spec.urlTemplate) {
        assert(!/api_key|apikey|access_token|carto\.com|cartocdn/i.test(spec.urlTemplate), `Tile URL ${id} must not use CARTO or require a key`);
      }
    }
    assert(getNextFallbackTileProvider('osm_standard') === 'osm_hot', 'OSM Standard must fall back to OSM HOT');
    assert(getNextFallbackTileProvider('osm_hot') === 'vector_only', 'OSM HOT must fall back to Vector Only');
    assert(getNextFallbackTileProvider('vector_only') === null, 'Vector Only is terminal fallback');

    const ortRes = await fetch(`${BASE_URL}/ort/ort-wasm-simd-threaded.jsep.mjs?import`);
    assert(ortRes.status === 200, `Expected 200 for /ort/ort-wasm-simd-threaded.jsep.mjs?import, got ${ortRes.status}`);

    const rootDir = process.cwd();
    assert(!fs.existsSync(path.join(rootDir, 'docs/supabase_schema.sql')), 'Obsolete docs/supabase_schema.sql must remain deleted');
    const tileProvSrc = fs.readFileSync(path.join(rootDir, 'src/map/tileProviders.ts'), 'utf8');
    const bhopalMapSrc = fs.readFileSync(path.join(rootDir, 'src/map/BhopalMap.tsx'), 'utf8');
    assert(!/cartocdn\.com|basemaps\.cartocdn/i.test(tileProvSrc), 'tileProviders.ts must not contain any cartocdn.com URLs');
    assert(!/cartocdn\.com|basemaps\.cartocdn/i.test(bhopalMapSrc), 'BhopalMap.tsx must not contain any cartocdn.com URLs');
    const pyConfig = fs.readFileSync(path.join(rootDir, 'backend/app/core/config.py'), 'utf8');
    const pyReqs = fs.readFileSync(path.join(rootDir, 'backend/requirements.txt'), 'utf8');
    const readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf8');
    const settingsUi = fs.readFileSync(path.join(rootDir, 'src/pages/SettingsPage.tsx'), 'utf8');
    assert(!/supabase/i.test(pyConfig), 'backend/app/core/config.py must not reference Supabase');
    assert(!/supabase/i.test(pyReqs), 'backend/requirements.txt must not depend on supabase');
    assert(!/supabase/i.test(readme), 'README.md must not instruct Supabase setup');
    assert(!/supabase/i.test(settingsUi), 'SettingsPage.tsx must not reference Supabase');
    console.log('       Verified OpenStreetMap primary tiles, zero CARTO endpoints, /ort ?import HTTP 200, and zero Supabase refs.');
  });

  await pool.end();

  console.log(`\n=== Summary: ${passed} PASSED, ${failed} FAILED ===`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch(async (err) => {
  console.error('Fatal verification error:', err);
  try {
    await pool.end();
  } catch {
    // ignore
  }
  process.exit(1);
});
