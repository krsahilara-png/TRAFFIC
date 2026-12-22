import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BHOPAL_NETWORK } from '../src/traffic/bhopalNetwork.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import { buildTrajectoryAnalytics } from '../src/cv/trajectoryIntelligence.ts';
import { buildQueueSpillbackReport } from '../src/intelligence/queueSpillback.ts';
import { runFourStrategyComparison } from '../src/intelligence/strategySimulator.ts';
import { computeEmergencyRouteOptions } from '../src/intelligence/emergencyIntelligence.ts';
import type { AnonymousVehicleTrack, LineCrossingEvent } from '../src/cv/types.ts';

const BASE = 'http://127.0.0.1:3000';

async function run() {
  let passed = 0;

  // 1. Trajectory Intelligence (Feature 1)
  {
    const sampleTracks: AnonymousVehicleTrack[] = [
      {
        trackId: 'TRK-001',
        numericId: 1,
        vehicleClass: 'car',
        rawLabel: 'car',
        confidence: 0.89,
        trackConfidence: 0.87,
        trackState: 'confirmed',
        bbox: { x: 100, y: 120, width: 60, height: 40 },
        centroid: { x: 130, y: 140 },
        history: [
          { x: 100, y: 100, timestampSec: 1 },
          { x: 115, y: 120, timestampSec: 2 },
          { x: 130, y: 140, timestampSec: 3 },
        ],
        vxPxPerSec: 15,
        vyPxPerSec: 20,
        direction: 'S',
        estimatedMovement: 'straight',
        estimatedSpeedKmh: null,
        ageFrames: 3,
        missedFrames: 0,
        stationaryFrames: 0,
        isQueued: false,
        crossedLineIds: ['line-1'],
      },
      {
        trackId: 'TRK-002',
        numericId: 2,
        vehicleClass: 'motorcycle',
        rawLabel: 'motorcycle',
        confidence: 0.72,
        trackConfidence: 0.68,
        trackState: 'occluded',
        bbox: { x: 300, y: 200, width: 25, height: 30 },
        centroid: { x: 312, y: 215 },
        history: [
          { x: 280, y: 215, timestampSec: 1 },
          { x: 312, y: 215, timestampSec: 2 },
        ],
        vxPxPerSec: 32,
        vyPxPerSec: 0,
        direction: 'E',
        estimatedMovement: 'left_turn',
        estimatedSpeedKmh: null,
        ageFrames: 2,
        missedFrames: 1,
        stationaryFrames: 0,
        isQueued: false,
        crossedLineIds: [],
      },
    ];
    const crossings: LineCrossingEvent[] = [
      {
        trackId: 'TRK-001',
        lineId: 'line-1',
        lineLabel: 'Main Line',
        vehicleClass: 'car',
        rawLabel: 'car',
        direction: 'S',
        estimatedMovement: 'straight',
        confidence: 0.89,
        videoTimestampSec: 3,
        measuredAtIso: new Date().toISOString(),
        estimatedSpeedKmh: null,
      },
    ];
    const analytics = buildTrajectoryAnalytics({
      tracks: sampleTracks,
      recentCrossings: crossings,
      frameWidth: 640,
      frameHeight: 360,
      calibrated: false,
    });
    assert.equal(analytics.totalActiveTracks, 2);
    assert.equal(analytics.confirmedTracks, 1);
    assert.equal(analytics.occludedTracks, 1);
    assert.equal(analytics.densityGrid.rows, 6);
    assert.equal(analytics.densityGrid.cols, 8);
    assert.equal(analytics.densityGrid.cells.length, 48);
    assert.equal(analytics.junctionMovementByDirection.S.straight, 1);
    assert.ok(analytics.disclaimer.toLowerCase().includes('single-camera'));
    console.log('PASS [1] Trajectory intelligence summaries, density grid, occlusion & disclaimer');
    passed++;
  }

  // 2. Queue Length & Spillback Intelligence (Feature 2)
  {
    const engine = new UrbanFlowSimulationEngine(202619);
    for (let i = 0; i < 30; i++) engine.step(1);
    const snap = engine.getSnapshot();

    const uncal = buildQueueSpillbackReport({
      network: BHOPAL_NETWORK,
      snapshot: snap,
      intersectionId: 'mp-nagar',
      calibratedMetersPerPixel: null,
    });
    assert.ok(uncal);
    assert.equal(uncal.calibratedGeometryAvailable, false);
    assert.equal(uncal.safetyLock, 'SAFETY_BLOCK_ENFORCED');
    for (const dir of ['N', 'S', 'E', 'W'] as const) {
      assert.equal(
        uncal.approaches[dir].estimatedQueueMeters,
        null,
        `Uncalibrated approach ${dir} MUST NOT fabricate meters`,
      );
    }

    const cal = buildQueueSpillbackReport({
      network: BHOPAL_NETWORK,
      snapshot: snap,
      intersectionId: 'mp-nagar',
      calibratedMetersPerPixel: 0.05,
      previousQueues: { N: 0, S: 100, E: uncal.approaches.E.queuedVehicleCount, W: 0 },
    });
    assert.ok(cal);
    assert.equal(cal.calibratedGeometryAvailable, true);
    assert.equal(cal.assumedVehicleSpacingMeters, 6.0);
    assert.equal(typeof cal.approaches.N.estimatedQueueMeters, 'number');
    assert.equal(cal.approaches.S.queueGrowthTrend, 'falling');
    assert.equal(cal.approaches.E.queueGrowthTrend, 'stable');
    console.log('PASS [2] Queue/spillback honest uncalibrated null vs calibrated meters & trends');
    passed++;
  }

  // 3. Emergency Corridor Coordination (Feature 4)
  {
    const engine = new UrbanFlowSimulationEngine(202619);
    for (let i = 0; i < 20; i++) engine.step(1);
    const snap = engine.getSnapshot();
    const res = computeEmergencyRouteOptions({
      graph: BHOPAL_NETWORK,
      snapshot: snap,
      originId: 'board-office',
      destinationId: 'rani-kamlapati',
      vehicleType: 'ambulance',
    });
    assert.equal(res.reachable, true);
    assert.ok(res.corridorCoordination, 'corridorCoordination must be attached');
    assert.ok(res.corridorCoordination.affectedJunctions.length >= 2);
    assert.equal(res.corridorCoordination.safetyLock, 'SAFETY_BLOCK_ENFORCED');
    assert.ok(res.corridorCoordination.baselineTravelTimeSec >= res.corridorCoordination.simulatedPreemptedTravelTimeSec);
    console.log('PASS [3] Emergency Green Corridor coordination & SAFETY_BLOCK_ENFORCED');
    passed++;
  }

  // 4. Four-Strategy Comparison Simulator (Feature 6)
  {
    const report = runFourStrategyComparison({
      scenarioKey: 'high_demand',
      seed: 202619,
      steps: 40,
    });
    assert.equal(report.dataSource, 'SHADOW_MODE');
    assert.equal(report.strategies.length, 4);
    const modes = report.strategies.map((s) => s.mode);
    assert.deepEqual(modes, ['fixed', 'adaptive', 'coordinated', 'drl_experimental']);
    const drl = report.strategies.find((s) => s.mode === 'drl_experimental')!;
    assert.ok(drl.honestSubtitle.toLowerCase().includes('not a trained'));
    const fixed = report.strategies.find((s) => s.mode === 'fixed')!;
    assert.equal(fixed.deltaVsFixedWaitPct, 0);

    const closureReport = runFourStrategyComparison({
      scenarioKey: 'road_closure',
      seed: 202619,
      steps: 30,
      closureSegmentId: 'seg-board-mpnagar',
    });
    assert.equal(closureReport.closureSegmentId, 'seg-board-mpnagar');
    assert.equal(closureReport.strategies.length, 4);
    console.log('PASS [4] 4-strategy simulator (fixed/adaptive/coordinated/drl_experimental heuristic)');
    passed++;
  }

  // 5. Navigation Integrity (All 17 routes across 6 simplified groups) & Overview Tour hook
  {
    const shellSrc = fs.readFileSync('src/components/CommandShell.tsx', 'utf8');
    for (const grp of [
      'OVERVIEW',
      'TRAFFIC NETWORK',
      'AI INTELLIGENCE',
      'SIMULATION & TWIN',
      'ANALYTICS & REPORTS',
      'SYSTEM & OPERATIONS',
    ]) {
      assert.ok(shellSrc.includes(`'${grp}'`), `Missing group ${grp}`);
    }
    assert.ok(shellSrc.includes('PORTAL_THEME_BY_SECTION'), 'Missing hybrid theme map');
    const routeIds = [
      'overview', 'map', 'intersections', 'cameras', 'signals', 'coordination',
      'network_intel', 'emergency', 'routes', 'analytics', 'digital_twin',
      'simulation', 'command_shell', 'operations', 'pilot_ops', 'cities', 'settings',
    ];
    for (const id of routeIds) {
      assert.ok(shellSrc.includes(`id: '${id}'`), `Missing NavSectionId ${id}`);
    }
    assert.ok(shellSrc.includes('Simulation Safe Mode'));
    assert.ok(shellSrc.includes('Data Not Updating'));
    const overviewSrc = fs.readFileSync('src/pages/OverviewPage.tsx', 'utf8');
    assert.ok(overviewSrc.includes('Take the tour'), 'Must preserve Take the tour button');
    assert.ok(overviewSrc.includes('Network Advisory:'), 'Must include 1-line advisory banner');
    console.log('PASS [5] 17 NavSectionIds in 6 groups + plain-language UI + Take the tour preserved');
    passed++;
  }

  // 6. Live HTTP Endpoints Check
  {
    const qRes = await fetch(`${BASE}/api/intelligence/queue-spillback?intersectionId=mp-nagar`);
    assert.equal(qRes.status, 200);
    const qJson = await qRes.json() as { report: { calibratedGeometryAvailable: boolean; approaches: Record<string, { estimatedQueueMeters: number | null }> }; safetyLock: string };
    assert.equal(qJson.safetyLock, 'SAFETY_BLOCK_ENFORCED');
    assert.equal(qJson.report.calibratedGeometryAvailable, false);
    assert.equal(qJson.report.approaches.N.estimatedQueueMeters, null);

    const badRes = await fetch(`${BASE}/api/intelligence/queue-spillback?intersectionId=nonexistent-city`);
    assert.equal(badRes.status, 400);

    const sRes = await fetch(`${BASE}/api/intelligence/strategy-comparison`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenarioKey: 'peak_hour', seed: 202619, steps: 30 }),
    });
    assert.equal(sRes.status, 200);
    const sJson = await sRes.json() as { strategies: unknown[]; dataSource: string };
    assert.equal(sJson.dataSource, 'SHADOW_MODE');
    assert.equal(sJson.strategies.length, 4);
    console.log('PASS [6] Live HTTP /api/intelligence/queue-spillback & /api/intelligence/strategy-comparison');
    passed++;
  }

  console.log(`\nALL PHASE 19 CHECKS PASSED: ${passed}/6`);
}

run().catch((err) => {
  console.error('PHASE 19 VERIFY FAILED:', err);
  process.exit(1);
});
