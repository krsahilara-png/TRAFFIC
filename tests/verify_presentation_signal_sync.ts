import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BHOPAL_NETWORK } from '../src/traffic/bhopalNetwork.ts';
import { STALE_OBSERVATION_THRESHOLD_SEC } from '../src/intelligence/dataQuality.ts';
import {
  CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
  evaluateCameraObservationFreshness,
  generateSynchronizedSignalRecommendation,
  reconcileCanonicalCameraObservation,
  resolveSharedJunctionState,
  type CanonicalCameraObservation,
} from '../src/intelligence/sharedTrafficObservation.ts';
import type { SimulationSnapshot } from '../src/types/traffic.ts';

function makeObs(overrides: Partial<CanonicalCameraObservation> = {}): CanonicalCameraObservation {
  return {
    sessionId: 'demo-cam-sync-1',
    intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
    approachDirection: 'N',
    videoSourceKind: 'uploaded_video',
    videoFileName: 'mp_nagar_jyoti.mp4',
    activeProfileId: 'bhopal_5class',
    modelReady: true,
    confidenceThreshold: 0.35,
    processingStatus: 'running',
    measuredAtIso: '2026-12-23T10:00:00.000Z',
    vehicleClassCounts: { car: 27, motorcycle: 0, bus: 2, truck: 0, bicycle: 0 },
    directionCounts: { N: 27, S: 2, E: 0, W: 0 },
    activeTrackedVehicleCount: 6,
    rawDetectionCount: 6,
    totalCrossings: 29,
    estimatedQueueCount: 1,
    calibrated: false,
    calibrationReason: 'Uncalibrated (no ground-truth reference span)',
    calibratedAvgSpeedKmh: null,
    estimatedQueueLengthMeters: null,
    meanConfidence: 0.64,
    congestionLevel: 'moderate',
    flowVehPerHr: 320,
    telemetrySyncState: 'synced',
    lastTelemetryMessage: 'Accepted local video frame',
    ...overrides,
  };
}

function makeSnapshot(signalOverrides: Record<string, unknown> = {}): SimulationSnapshot {
  const signals: Record<string, Record<string, unknown>> = {};
  for (const node of BHOPAL_NETWORK.intersections) {
    signals[node.id] = {
      intersectionId: node.id,
      phase: 'GREEN',
      activeAxis: 'NS',
      remainingSeconds: 18,
      greenNsSeconds: 30,
      greenEwSeconds: 26,
      controlMode: 'adaptive',
      manualOverrideActive: false,
      emergencyPreempted: false,
      spillbackGated: false,
      occupancyPct: 35,
      queueByAxis: { NS: 0, EW: 0 },
      directionalCounts: { N: 0, S: 0, E: 0, W: 0 },
      activeControlSource: 'SIMULATION',
      cvTelemetry: null,
    };
  }
  signals[CONTROLLED_DEMO_ACTIVE_JUNCTION_ID] = {
    ...signals[CONTROLLED_DEMO_ACTIVE_JUNCTION_ID],
    ...signalOverrides,
  };
  return {
    timestampIso: '2026-12-23T10:00:09.000Z',
    tick: 10,
    running: true,
    speedMultiplier: 1,
    scenario: 'normal',
    networkControlMode: 'adaptive',
    spillbackGuardEnabled: true,
    metrics: {
      totalVehicles: 0,
      avgWaitSeconds: 0,
      avgSpeedKmh: 0,
      throughputVehPerHour: 0,
      totalQueuedVehicles: 0,
      congestedSegments: 0,
      emergencyCount: 0,
      avgEmergencyResponseSeconds: 0,
    },
    segmentMetrics: {},
    signals,
    vehicles: [],
    emergencies: [],
    events: [],
    activeIncidentCount: 0,
    activeClosureCount: 0,
  } as unknown as SimulationSnapshot;
}

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS [${passed}] ${name}`);
}

const network = BHOPAL_NETWORK;
const baseNowMs = Date.parse('2026-12-23T10:00:09.000Z'); // 9s after measuredAtIso

check('1. Fresh Presentation Mode observation reaches Signal Control', () => {
  const obs = makeObs();
  const snap = makeSnapshot();
  const res = generateSynchronizedSignalRecommendation({
    network,
    intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: obs,
    controlledDemoMode: true,
    nowMs: baseNowMs,
  });
  assert.equal(res.cameraUsed, true);
  assert.equal(res.sourceLabel, 'CAMERA OBSERVED');
  assert.equal(res.recommendation.dataSource, 'Local Camera Observation');
});

check('2. Presentation Mode and Signal Control resolve identical sessionId', () => {
  const obs = makeObs({ sessionId: 'demo-cam-canonical-abc' });
  const snap = makeSnapshot();
  const signalRes = generateSynchronizedSignalRecommendation({
    network,
    intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: obs,
    controlledDemoMode: true,
    nowMs: baseNowMs,
  });
  const presState = resolveSharedJunctionState({
    network,
    intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
    snapshot: snap,
    sharedObservation: obs,
    controlledDemoMode: true,
    nowMs: baseNowMs,
  });
  assert.equal(signalRes.canonicalObservation?.sessionId, 'demo-cam-canonical-abc');
  assert.equal(presState.cameraObservation?.sessionId, 'demo-cam-canonical-abc');
  assert.equal(signalRes.canonicalObservation?.sessionId, presState.cameraObservation?.sessionId);
});

check('3. Both views resolve identical measuredAtIso without artificial refresh', () => {
  const originalIso = '2026-12-23T10:00:00.000Z';
  const obs = makeObs({ measuredAtIso: originalIso });
  const snap = makeSnapshot();
  const res1 = generateSynchronizedSignalRecommendation({
    network,
    intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: obs,
    controlledDemoMode: true,
    nowMs: baseNowMs,
  });
  const res2 = generateSynchronizedSignalRecommendation({
    network,
    intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: obs,
    controlledDemoMode: true,
    nowMs: baseNowMs + 60_000,
  });
  assert.equal(res1.canonicalObservation?.measuredAtIso, originalIso);
  assert.equal(res2.canonicalObservation?.measuredAtIso, originalIso);
});

check('4. Fresh observation (9s <= 15s) does NOT appear stale in Signal Control', () => {
  const obs = makeObs();
  const snap = makeSnapshot();
  const res = generateSynchronizedSignalRecommendation({
    network,
    intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: obs,
    controlledDemoMode: true,
    nowMs: baseNowMs,
  });
  assert.equal(res.freshness.isFresh, true);
  assert.equal(res.freshness.isStale, false);
  assert.equal(res.freshness.ageSec, 9);
  assert.equal(STALE_OBSERVATION_THRESHOLD_SEC, 15);
});

check('5. Older localStorage or stale replay cannot overwrite newer in-memory observation', () => {
  const newer = makeObs({
    sessionId: 'demo-cam-new',
    measuredAtIso: '2026-12-23T10:07:11.000Z',
    totalCrossings: 29,
  });
  const older = makeObs({
    sessionId: 'demo-cam-old',
    measuredAtIso: '2026-12-23T10:00:00.000Z',
    totalCrossings: 4,
  });
  const untimestamped = makeObs({
    sessionId: 'demo-cam-empty',
    measuredAtIso: null,
    totalCrossings: 0,
  });
  const wrongJunction = makeObs({
    sessionId: 'demo-cam-other',
    intersectionId: 'board-office',
    measuredAtIso: '2026-12-23T10:09:00.000Z',
  });
  assert.equal(
    reconcileCanonicalCameraObservation(newer, older, { controlledDemoMode: true }),
    newer,
  );
  assert.equal(
    reconcileCanonicalCameraObservation(newer, untimestamped, { controlledDemoMode: true }),
    newer,
  );
  assert.equal(
    reconcileCanonicalCameraObservation(newer, wrongJunction, { controlledDemoMode: true }),
    newer,
  );

  const freshest = makeObs({
    sessionId: 'demo-cam-freshest',
    measuredAtIso: '2026-12-23T10:07:20.000Z',
    totalCrossings: 31,
  });
  assert.equal(
    reconcileCanonicalCameraObservation(newer, freshest, { controlledDemoMode: true }),
    freshest,
  );
});

check('6. Actually stale observation (431s > 15s) still triggers safe fallback', () => {
  const obs = makeObs({ measuredAtIso: '2026-12-23T10:00:00.000Z' });
  const nowAfter431s = Date.parse('2026-12-23T10:07:11.000Z');
  const snap = makeSnapshot();
  const res = generateSynchronizedSignalRecommendation({
    network,
    intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: obs,
    controlledDemoMode: true,
    nowMs: nowAfter431s,
  });
  const freshness = evaluateCameraObservationFreshness(obs, { nowMs: nowAfter431s });
  assert.equal(freshness.isStale, true);
  assert.equal(freshness.ageSec, 431);
  assert.equal(res.cameraUsed, false);
  assert.equal(res.sourceLabel, 'STALE');
  assert.equal(res.freshness.ageSec, 431);
  assert.match(res.fallbackReason ?? '', /431s/);
});

check('7. Queue metrics retain exact semantics (crossings != queue, scalar vs directional)', () => {
  const obs = makeObs({
    totalCrossings: 29,
    estimatedQueueCount: 1,
    directionCounts: { N: 27, S: 2, E: 0, W: 0 },
  });
  const snap = makeSnapshot({ queueByAxis: { NS: 0, EW: 0 } });
  const res = generateSynchronizedSignalRecommendation({
    network,
    intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: obs,
    controlledDemoMode: true,
    nowMs: baseNowMs,
  });
  assert.equal(res.cameraQueueEstimate, 1);
  assert.notEqual(res.cameraQueueEstimate, obs.totalCrossings);
  assert.equal(res.directionalQueueAvailable, false);
  assert.equal(res.recommendation.nsQueueVehicles, 0);
  assert.equal(res.recommendation.ewQueueVehicles, 0);
});

check('8. Directional crossing counts stay consistent across Presentation & Signal Control', () => {
  const obs = makeObs({
    vehicleClassCounts: { car: 27, motorcycle: 0, bus: 2, truck: 0, bicycle: 0 },
    directionCounts: { N: 27, S: 2, E: 0, W: 0 },
  });
  const snap = makeSnapshot();
  const res = generateSynchronizedSignalRecommendation({
    network,
    intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: obs,
    controlledDemoMode: true,
    nowMs: baseNowMs,
  });
  assert.deepEqual(res.canonicalObservation?.directionCounts, { N: 27, S: 2, E: 0, W: 0 });
  assert.deepEqual(res.canonicalObservation?.vehicleClassCounts, {
    car: 27,
    motorcycle: 0,
    bus: 2,
    truck: 0,
    bicycle: 0,
  });
});

check('9. Safety locks (Spillback Guard, Emergency Priority, Shadow Mode, bounds) remain intact', () => {
  const obs = makeObs();
  const spillbackSnap = makeSnapshot({ spillbackGated: true, occupancyPct: 86 });
  const spillRes = generateSynchronizedSignalRecommendation({
    network,
    intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: spillbackSnap,
    sharedObservation: obs,
    controlledDemoMode: true,
    nowMs: baseNowMs,
  });
  assert.equal(spillRes.recommendation.safetyStatus, 'SAFETY_BLOCK_SPILLBACK');
  assert.equal(spillRes.recommendation.shadowModeOnly, true);
  assert.equal(spillRes.recommendation.suggestedGreenSeconds, 15);

  const emergencySnap = makeSnapshot({ emergencyPreempted: true, occupancyPct: 40 });
  const emergRes = generateSynchronizedSignalRecommendation({
    network,
    intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: emergencySnap,
    sharedObservation: obs,
    controlledDemoMode: true,
    nowMs: baseNowMs,
  });
  assert.equal(emergRes.recommendation.safetyStatus, 'EMERGENCY_PREEMPT');
  assert.equal(emergRes.recommendation.shadowModeOnly, true);
  assert.ok(
    emergRes.recommendation.suggestedGreenSeconds === null ||
      (emergRes.recommendation.suggestedGreenSeconds >= 15 &&
        emergRes.recommendation.suggestedGreenSeconds <= 55),
  );
});

check('10. Controlled demo isolation, live clock ticks, and exact 17 routes preserved', () => {
  const obs = makeObs({ intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID });
  const snap = makeSnapshot();
  const other = resolveSharedJunctionState({
    network,
    intersectionId: 'board-office',
    snapshot: snap,
    sharedObservation: obs,
    controlledDemoMode: true,
    nowMs: baseNowMs,
  });
  assert.equal(other.usesCameraObservation, false);
  assert.equal(other.sourceLabel, 'UNAVAILABLE');
  assert.equal(other.trafficColor.hex, '#64748B');

  const appSrc = fs.readFileSync('src/App.tsx', 'utf8');
  const routeChecks = appSrc.match(/activeSection === '/g) ?? [];
  assert.equal(routeChecks.length, 17, `Expected 17 routes in App.tsx, found ${routeChecks.length}`);

  const presSrc = fs.readFileSync('src/components/presentation/PresentationModeView.tsx', 'utf8');
  const sigSrc = fs.readFileSync('src/pages/SignalControlPage.tsx', 'utf8');
  const cardSrc = fs.readFileSync('src/components/intelligence/CameraObservationCard.tsx', 'utf8');
  assert.match(presSrc, /window\.setInterval\(\(\) => setNowMs\(Date\.now\(\)\), 1000\)/);
  assert.match(sigSrc, /window\.setInterval\(\(\) => setNowMs\(Date\.now\(\)\), 1000\)/);
  assert.match(sigSrc, /<CameraObservationCard/);
  assert.match(cardSrc, /nowMs\?: number/);
});

console.log(`\nALL ${passed} PRESENTATION→SIGNAL SYNC CHECKS PASSED`);
