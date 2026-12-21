import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BHOPAL_NETWORK } from '../src/traffic/bhopalNetwork.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import { generateCongestionForecast } from '../src/intelligence/congestionForecast.ts';
import { computeEmergencyRouteOptions } from '../src/intelligence/emergencyIntelligence.ts';
import { runShadowModeScenarioComparison } from '../src/intelligence/twinScenarios.ts';
import { VideoIncidentAnalyzer } from '../src/intelligence/incidentDetector.ts';
import { buildRoadHealthSummary } from '../src/intelligence/roadHealth.ts';
import { buildCopilotGroundingContext } from '../src/intelligence/copilotContext.ts';
import { copilotProvider } from '../src/intelligence/copilotProvider.ts';
import type { CvFrameTelemetry } from '../src/cv/types.ts';

const BASE_URL = process.env.TEST_BASE_URL ?? 'http://127.0.0.1:3000';

let passed = 0;
let failed = 0;

async function runCheck(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`PASS | ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL | ${name} —`, err instanceof Error ? err.message : err);
  }
}

async function main() {
  console.log('=== UrbanFlow AI Intelligence Upgrade Verification Suite ===');
  const engine = new UrbanFlowSimulationEngine(202612);
  for (let i = 0; i < 20; i++) engine.step(1);
  const snap = engine.getSnapshot();

  await runCheck('1. 15/30/60m Congestion Forecast engine & honest provenance', () => {
    const f15 = generateCongestionForecast({
      network: BHOPAL_NETWORK,
      snapshot: snap,
      horizonMinutes: 15,
      overrideReferenceHour: 17.5,
    });
    const f30 = generateCongestionForecast({
      network: BHOPAL_NETWORK,
      snapshot: snap,
      horizonMinutes: 30,
      overrideReferenceHour: 17.5,
    });
    const f60 = generateCongestionForecast({
      network: BHOPAL_NETWORK,
      snapshot: snap,
      horizonMinutes: 60,
      overrideReferenceHour: 17.5,
    });
    assert.equal(f30.segments.length, 20);
    assert.equal(f30.intersections.length, 14);
    assert.equal(f30.corridors.length, 5);
    assert.equal(f30.trendSeries.length, 4);
    assert.ok(f15.overallConfidencePct >= f30.overallConfidencePct);
    assert.ok(f30.overallConfidencePct >= f60.overallConfidencePct);
    assert.ok(f30.disclaimer.includes('NOT verified real-world'));
  });

  await runCheck('2. Emergency Response Intelligence produces ranked distinct corridors', () => {
    const res = computeEmergencyRouteOptions({
      graph: BHOPAL_NETWORK,
      snapshot: snap,
      originId: 'aiims-bhopal',
      destinationId: 'roshanpura',
      algorithm: 'astar',
      vehicleType: 'ambulance',
    });
    assert.equal(res.reachable, true);
    assert.ok(res.candidates.length >= 2, 'Expected primary + at least 1 alternate route');
    assert.equal(res.candidates[0].recommended, true);
    assert.ok(res.candidates[0].route.predictedEtaSeconds <= res.candidates[1].route.predictedEtaSeconds);
    assert.ok(res.safetyDisclaimer.includes('SAFETY_BLOCK'));
  });

  await runCheck('3. Shadow Mode Digital Twin compares 5 scenarios in isolation', () => {
    const report = runShadowModeScenarioComparison({
      seed: 202612,
      steps: 25,
      strategyMode: 'coordinated',
      closureSegmentId: 'seg-board-mpnagar',
    });
    assert.equal(report.dataSource, 'SHADOW_MODE');
    assert.equal(report.scenarios.length, 5);
    assert.ok(report.safetyDisclaimer.includes('Shadow Mode'));
    const normal = report.scenarios.find((s) => s.key === 'normal');
    assert.ok(normal);
    assert.equal(normal.travelTimeDeltaPctVsBaseline, 0);
  });

  await runCheck('4. YOLOv8n Video Incident Analyzer detects buildup & blockage honestly', () => {
    const analyzer = new VideoIncidentAnalyzer();
    let buildupDetected = false;
    let blockageDetected = false;

    const makeFrame = (
      frameIndex: number,
      activeTracksCount: number,
      crossings: number,
      queueProxy: number,
    ): CvFrameTelemetry => ({
      frameIndex,
      videoTimestampSec: frameIndex * 0.2,
      measuredAtIso: new Date().toISOString(),
      processingFps: 24,
      inferenceMs: 42,
      detections: [],
      activeTracks: Array.from({ length: activeTracksCount }, (_, idx) => ({
        trackId: `TRK-${String(idx + 1).padStart(3, '0')}`,
        numericId: idx + 1,
        vehicleClass: 'car' as const,
        confidence: 0.85,
        bbox: { x: 10, y: 10, width: 40, height: 30 },
        centroid: { x: 30, y: 25 },
        history: [],
        vxPxPerSec: 0,
        vyPxPerSec: 0,
        direction: 'STATIONARY' as const,
        estimatedSpeedKmh: null,
        ageFrames: 5,
        missedFrames: 0,
        stationaryFrames: 4,
        isQueued: idx < queueProxy,
        crossedLineIds: [],
      })),
      newCrossings: [],
      totalCrossings: crossings,
      directionCounts: { N: crossings, S: 0, E: 0, W: 0 },
      classCounts: { car: activeTracksCount, motorcycle: 0, bus: 0, truck: 0, bicycle: 0 },
      meanConfidence: 0.85,
      calibratedAvgSpeedKmh: null,
      calibrationStatus: { valid: false, metersPerPixel: null, reason: 'Uncalibrated test fixture' },
      flowVehPerHr: crossings * 120,
      estimatedQueueCount: queueProxy,
      congestionLevel: activeTracksCount >= 8 ? 'heavy' : 'free',
      queueLimitationNote: 'Test fixture',
    });

    for (let i = 1; i <= 8; i++) {
      analyzer.ingestFrame({
        frame: makeFrame(i, 2, i, 1),
        intersectionId: 'mp-nagar',
        intersectionName: 'MP Nagar Zone-II',
        cameraId: 'CAM-1',
        approachDirection: 'N',
      });
    }
    for (let i = 9; i <= 24; i++) {
      const alerts = analyzer.ingestFrame({
        frame: makeFrame(i, 10, 8, 7),
        intersectionId: 'mp-nagar',
        intersectionName: 'MP Nagar Zone-II',
        cameraId: 'CAM-1',
        approachDirection: 'N',
      });
      for (const a of alerts) {
        if (a.type === 'unusual_buildup') buildupDetected = true;
        if (a.type === 'potential_blockage') blockageDetected = true;
        assert.ok(a.disclaimer.includes('NOT verified crash'));
      }
    }
    assert.equal(buildupDetected, true, 'Expected unusual_buildup alert');
    assert.equal(blockageDetected, true, 'Expected potential_blockage alert');
  });

  await runCheck('5. Road Health summary stays honest (zero fabricated municipal records)', () => {
    const engineClosure = new UrbanFlowSimulationEngine(101);
    engineClosure.setClosedSegments([
      {
        segmentId: 'seg-board-mpnagar',
        reason: 'Simulated repair test',
        severity: 'full',
      },
    ]);
    const summary = buildRoadHealthSummary({
      network: BHOPAL_NETWORK,
      snapshot: engineClosure.getSnapshot(),
      persistedClosures: [],
      manualIssues: [],
    });
    assert.equal(summary.municipalFeedStatus, 'UNCONFIGURED_FEED');
    assert.equal(summary.fullClosuresCount, 1);
    const closed = summary.items.find((i) => i.segmentId === 'seg-board-mpnagar');
    assert.ok(closed && closed.capacityReductionPct === 100);
    assert.ok(closed.alternativeRoute && closed.alternativeRoute.reachable);
  });

  await runCheck('6. Copilot Grounding Context & Provider Safety Guards', () => {
    const ctx = buildCopilotGroundingContext({ network: BHOPAL_NETWORK, snapshot: snap });
    assert.equal(ctx.safetyLock, 'SAFETY_BLOCK_ENFORCED');
    assert.equal(ctx.corridors.length, 5);
    assert.ok(ctx.unavailableDataSources.length >= 3);
    const status = copilotProvider.getStatus();
    assert.equal(status.actuationAllowed, false);
    assert.equal(status.safetyLock, 'SAFETY_BLOCK_ENFORCED');
  });

  await runCheck('7. Static Security Invariants (no frontend API keys, no paid maps)', () => {
    const copilotUi = fs.readFileSync(
      path.join(process.cwd(), 'src/components/intelligence/AiCopilotDrawer.tsx'),
      'utf8',
    );
    const mapSrc = fs.readFileSync(path.join(process.cwd(), 'src/map/BhopalMap.tsx'), 'utf8');
    assert.ok(!/GEMINI_API_KEY|@google\/genai/.test(copilotUi), 'Frontend must never import @google/genai or keys');
    assert.ok(!/mapbox|maps\.googleapis|cartocdn/i.test(mapSrc), 'BhopalMap must stay keyless OSM');
  });

  await runCheck('8. Live /api/intelligence/* HTTP endpoints respond correctly', async () => {
    const fRes = await fetch(`${BASE_URL}/api/intelligence/forecast?horizon=30`);
    assert.equal(fRes.status, 200);
    const fBody = (await fRes.json()) as { horizonMinutes: number; segments: unknown[] };
    assert.equal(fBody.horizonMinutes, 30);
    assert.equal(fBody.segments.length, 20);

    const sRes = await fetch(`${BASE_URL}/api/intelligence/copilot/status`);
    assert.equal(sRes.status, 200);
    const sBody = (await sRes.json()) as { actuationAllowed: boolean; safetyLock: string };
    assert.equal(sBody.actuationAllowed, false);
    assert.equal(sBody.safetyLock, 'SAFETY_BLOCK_ENFORCED');

    const eRes = await fetch(`${BASE_URL}/api/intelligence/emergency-routes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        originId: 'aiims-bhopal',
        destinationId: 'roshanpura',
        algorithm: 'astar',
        vehicleType: 'ambulance',
      }),
    });
    assert.equal(eRes.status, 200);
    const eBody = (await eRes.json()) as { reachable: boolean; candidates: unknown[] };
    assert.equal(eBody.reachable, true);
    assert.ok(eBody.candidates.length >= 2);

    const badRes = await fetch(`${BASE_URL}/api/intelligence/emergency-routes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ originId: 'invalid-node', destinationId: 'roshanpura' }),
    });
    assert.equal(badRes.status, 400);

    const tRes = await fetch(`${BASE_URL}/api/intelligence/twin-scenarios`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        seed: 202612,
        steps: 25,
        strategyMode: 'coordinated',
        selectedKeys: ['normal', 'high_demand'],
      }),
    });
    assert.equal(tRes.status, 200);
    const tBody = (await tRes.json()) as { dataSource: string; scenarios: unknown[] };
    assert.equal(tBody.dataSource, 'SHADOW_MODE');
    assert.equal(tBody.scenarios.length, 2);
  });

  console.log(`--- Summary: ${passed}/${passed + failed} AI Intelligence upgrade checks passed ---`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
