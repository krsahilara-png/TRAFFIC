import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BHOPAL_NETWORK } from '../src/traffic/bhopalNetwork.ts';
import {
  CAMERA_DEMAND_THRESHOLDS,
  CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
  DEMO_OBSERVATION_STORAGE_KEY,
  TRAFFIC_COLOR_SPECS,
  ZERO_OBSERVATIONS_LABEL,
  classifyTrafficColorFromCamera,
  formatVehicleClassBreakdown,
  generateSynchronizedSignalRecommendation,
  getMappedSegmentIdsForObservation,
  isObservationSufficientForColor,
  resolveSharedJunctionState,
  resolveSharedSegmentState,
  type CanonicalCameraObservation,
} from '../src/intelligence/sharedTrafficObservation.ts';
import type { SimulationSnapshot } from '../src/types/traffic.ts';

let passed = 0;
let failed = 0;

function check(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    failed += 1;
  }
}

const nowMs = Date.parse('2026-12-23T10:00:00.000Z');
const freshIso = new Date(nowMs - 4_000).toISOString();
const staleIso = new Date(nowMs - 45_000).toISOString();

const makeMpNagarObs = (
  overrides: Partial<CanonicalCameraObservation> = {},
): CanonicalCameraObservation => ({
  sessionId: 'demo-cam-mp-nagar-1',
  intersectionId: CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
  approachDirection: 'N',
  videoSourceKind: 'uploaded_video',
  videoFileName: 'mp_nagar_jyoti.mp4',
  activeProfileId: 'bhopal_5class',
  modelReady: true,
  confidenceThreshold: 0.35,
  processingStatus: 'processing',
  measuredAtIso: freshIso,
  vehicleClassCounts: { car: 10, motorcycle: 6, bus: 2, truck: 1, bicycle: 1 },
  directionCounts: { N: 8, S: 6, E: 4, W: 2 },
  activeTrackedVehicleCount: 5,
  rawDetectionCount: 7,
  totalCrossings: 20,
  estimatedQueueCount: 4,
  calibrated: false,
  calibrationReason: 'Reference distance not calibrated.',
  calibratedAvgSpeedKmh: null,
  estimatedQueueLengthMeters: null,
  meanConfidence: 0.61,
  congestionLevel: 'moderate',
  flowVehPerHr: 300,
  telemetrySyncState: 'synced',
  lastTelemetryMessage: null,
  ...overrides,
});

const makeHeavySimSnapshot = (): SimulationSnapshot => {
  const signals: Record<string, Record<string, unknown>> = {};
  for (const node of BHOPAL_NETWORK.intersections) {
    signals[node.id] = {
      intersectionId: node.id,
      phase: 'GREEN',
      activeAxis: 'NS',
      remainingSeconds: 18,
      greenNsSeconds: 32,
      greenEwSeconds: 24,
      controlMode: 'adaptive',
      occupancyPct: node.id === 'board-office' ? 92 : node.id === 'mp-nagar' ? 75 : 15,
      queueByAxis: { NS: 6, EW: 4 },
      directionalCounts: { N: 12, S: 10, E: 8, W: 6 },
      spillbackGated: false,
      emergencyPreempted: false,
      activeControlSource: 'SIMULATION',
    };
  }
  const segmentMetrics: Record<string, Record<string, unknown>> = {};
  for (let i = 0; i < BHOPAL_NETWORK.segments.length; i += 1) {
    const seg = BHOPAL_NETWORK.segments[i];
    const level = i % 3 === 0 ? 'heavy' : i % 3 === 1 ? 'moderate' : 'free';
    segmentMetrics[seg.id] = {
      segmentId: seg.id,
      vehicleCount: 9,
      avgSpeedKmh: level === 'heavy' ? 11 : level === 'moderate' ? 24 : 44,
      flowVehPerHour: level === 'heavy' ? 600 : level === 'moderate' ? 320 : 120,
      forwardOccupancyPct: level === 'heavy' ? 88 : level === 'moderate' ? 52 : 18,
      reverseOccupancyPct: level === 'heavy' ? 82 : level === 'moderate' ? 46 : 16,
      congestionLevel: level,
      closed: false,
    };
  }
  return {
    tick: 240,
    simTimeSeconds: 240,
    running: true,
    speedMultiplier: 1,
    timestampIso: freshIso,
    dataSource: 'SIMULATION',
    summary: {
      totalVehicles: 160,
      avgSpeedKmh: 22,
      avgWaitSec: 34,
      totalQueued: 45,
      activeEmergencies: 0,
      activeClosures: 0,
    },
    vehicles: [],
    activeEmergencies: [],
    activeClosures: [],
    signals,
    segmentMetrics,
  } as unknown as SimulationSnapshot;
};

check('1. Zero observations initial state across all junctions and roads', () => {
  const snap = makeHeavySimSnapshot();
  assert.equal(CONTROLLED_DEMO_ACTIVE_JUNCTION_ID, 'mp-nagar');
  for (const node of BHOPAL_NETWORK.intersections) {
    const state = resolveSharedJunctionState({
      network: BHOPAL_NETWORK,
      intersectionId: node.id,
      snapshot: snap,
      sharedObservation: null,
      controlledDemoMode: true,
      nowMs,
    });
    assert.equal(state.usesCameraObservation, false);
    assert.equal(state.cameraObservation, null);
    assert.equal(state.sourceLabel, 'UNAVAILABLE');
    assert.equal(state.trafficColor.key, 'GREY');
    assert.equal(state.trafficColor.hex, '#64748B');
  }
  const mpZero = resolveSharedJunctionState({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    snapshot: snap,
    sharedObservation: null,
    controlledDemoMode: true,
    nowMs,
  });
  assert.equal(mpZero.cameraFreshness.explanation, ZERO_OBSERVATIONS_LABEL);
});

check('2. All road segments return GREY (#64748B) before camera observation', () => {
  const snap = makeHeavySimSnapshot();
  assert.equal(BHOPAL_NETWORK.segments.length >= 1, true);
  for (const seg of BHOPAL_NETWORK.segments) {
    const state = resolveSharedSegmentState({
      network: BHOPAL_NETWORK,
      segmentId: seg.id,
      snapshot: snap,
      sharedObservation: null,
      controlledDemoMode: true,
      nowMs,
    });
    assert.equal(state.trafficColor.key, 'GREY');
    assert.equal(state.trafficColor.hex, '#64748B');
    assert.equal(state.sourceLabel, 'UNAVAILABLE');
    assert.equal(state.usesCameraObservation, false);
    assert.equal(state.cameraFreshness.explanation, ZERO_OBSERVATIONS_LABEL);
  }
});

check('3. Zero pre-existing green/orange/red simulation colours leak in controlled demo mode', () => {
  const snap = makeHeavySimSnapshot();
  const nonGreyJunctions = BHOPAL_NETWORK.intersections.filter((node) => {
    const st = resolveSharedJunctionState({
      network: BHOPAL_NETWORK,
      intersectionId: node.id,
      snapshot: snap,
      sharedObservation: null,
      controlledDemoMode: true,
      nowMs,
    });
    return st.trafficColor.key !== 'GREY';
  });
  const nonGreySegments = BHOPAL_NETWORK.segments.filter((seg) => {
    const st = resolveSharedSegmentState({
      network: BHOPAL_NETWORK,
      segmentId: seg.id,
      snapshot: snap,
      sharedObservation: null,
      controlledDemoMode: true,
      nowMs,
    });
    return st.trafficColor.key !== 'GREY';
  });
  assert.equal(nonGreyJunctions.length, 0);
  assert.equal(nonGreySegments.length, 0);
});

check('4. Accepted MP Nagar camera observation updates mp-nagar junction', () => {
  const snap = makeHeavySimSnapshot();
  const obs = makeMpNagarObs({ totalCrossings: 10, estimatedQueueCount: 3, congestionLevel: 'moderate' });
  const mpState = resolveSharedJunctionState({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    snapshot: snap,
    sharedObservation: obs,
    controlledDemoMode: true,
    nowMs,
  });
  assert.equal(mpState.usesCameraObservation, true);
  assert.equal(mpState.sourceLabel, 'CAMERA OBSERVED');
  assert.equal(mpState.trafficColor.key, 'ORANGE');
  assert.equal(mpState.cameraObservation?.totalCrossings, 10);
});

check('5. ONLY mapped MP Nagar segment(s) update for the active approach axis', () => {
  const snap = makeHeavySimSnapshot();
  const nsObs = makeMpNagarObs({ approachDirection: 'N', totalCrossings: 22, congestionLevel: 'heavy' });
  const mappedIds = getMappedSegmentIdsForObservation(BHOPAL_NETWORK, nsObs);
  assert.equal(mappedIds.has('seg-mpnagar-rkmp'), true);
  assert.equal(mappedIds.has('seg-board-mpnagar'), false);
  assert.equal(mappedIds.has('seg-mpnagar-isbt'), false);

  const rkmpState = resolveSharedSegmentState({
    network: BHOPAL_NETWORK,
    segmentId: 'seg-mpnagar-rkmp',
    snapshot: snap,
    sharedObservation: nsObs,
    controlledDemoMode: true,
    nowMs,
  });
  assert.equal(rkmpState.usesCameraObservation, true);
  assert.equal(rkmpState.trafficColor.key, 'RED');

  const boardSegState = resolveSharedSegmentState({
    network: BHOPAL_NETWORK,
    segmentId: 'seg-board-mpnagar',
    snapshot: snap,
    sharedObservation: nsObs,
    controlledDemoMode: true,
    nowMs,
  });
  assert.equal(boardSegState.usesCameraObservation, false);
  assert.equal(boardSegState.trafficColor.key, 'GREY');
  assert.equal(boardSegState.sourceLabel, 'UNAVAILABLE');
});

check('6. All other junctions remain zero / UNAVAILABLE even with MP Nagar observation active', () => {
  const snap = makeHeavySimSnapshot();
  const obs = makeMpNagarObs();
  const nonMp = BHOPAL_NETWORK.intersections.filter((n) => n.id !== 'mp-nagar');
  assert.equal(nonMp.length, BHOPAL_NETWORK.intersections.length - 1);
  for (const node of nonMp) {
    const st = resolveSharedJunctionState({
      network: BHOPAL_NETWORK,
      intersectionId: node.id,
      snapshot: snap,
      sharedObservation: obs,
      controlledDemoMode: true,
      nowMs,
    });
    assert.equal(st.usesCameraObservation, false);
    assert.equal(st.cameraObservation, null);
    assert.equal(st.sourceLabel, 'UNAVAILABLE');
    assert.equal(st.trafficColor.key, 'GREY');
  }

  // Even a rogue non-MP-Nagar observation is ignored in controlled demo mode
  const rogueObs = makeMpNagarObs({ intersectionId: 'board-office' });
  const rogueBoard = resolveSharedJunctionState({
    network: BHOPAL_NETWORK,
    intersectionId: 'board-office',
    snapshot: snap,
    sharedObservation: rogueObs,
    controlledDemoMode: true,
    nowMs,
  });
  assert.equal(rogueBoard.usesCameraObservation, false);
  assert.equal(rogueBoard.sourceLabel, 'UNAVAILABLE');
  assert.equal(rogueBoard.trafficColor.key, 'GREY');
});

check('7. All unrelated road segments remain GREY (#64748B)', () => {
  const snap = makeHeavySimSnapshot();
  const obs = makeMpNagarObs({ approachDirection: 'N' });
  const mappedIds = getMappedSegmentIdsForObservation(BHOPAL_NETWORK, obs);
  for (const seg of BHOPAL_NETWORK.segments) {
    if (mappedIds.has(seg.id)) continue;
    const st = resolveSharedSegmentState({
      network: BHOPAL_NETWORK,
      segmentId: seg.id,
      snapshot: snap,
      sharedObservation: obs,
      controlledDemoMode: true,
      nowMs,
    });
    assert.equal(st.usesCameraObservation, false);
    assert.equal(st.trafficColor.key, 'GREY');
    assert.equal(st.trafficColor.hex, '#64748B');
  }
});

check('8. Vehicle class counts stay consistent with bhopal_5class Cars & Autos grouping', () => {
  const obs = makeMpNagarObs();
  const breakdown = formatVehicleClassBreakdown(obs);
  assert.equal(breakdown[0].key, 'car');
  assert.equal(breakdown[0].label, 'Cars & Autos');
  assert.equal(breakdown[0].count, 10);
  const sum = breakdown.reduce((acc, item) => acc + item.count, 0);
  assert.equal(sum, 20);
});

check('9. Directional counts (N/S/E/W) stay consistent across shared helpers', () => {
  const obs = makeMpNagarObs();
  const dirSum =
    obs.directionCounts.N +
    obs.directionCounts.S +
    obs.directionCounts.E +
    obs.directionCounts.W;
  assert.equal(dirSum, obs.totalCrossings);

  const mpState = resolveSharedJunctionState({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    snapshot: makeHeavySimSnapshot(),
    sharedObservation: obs,
    controlledDemoMode: true,
    nowMs,
  });
  assert.deepEqual(mpState.cameraObservation?.directionCounts, { N: 8, S: 6, E: 4, W: 2 });
});

check('10. Single canonical observation model is imported across Presentation Mode and dashboard views', () => {
  const files = [
    'src/App.tsx',
    'src/components/presentation/PresentationModeView.tsx',
    'src/map/BhopalMap.tsx',
    'src/components/map/OverviewSchematicMap.tsx',
    'src/pages/OverviewPage.tsx',
    'src/pages/MapPage.tsx',
    'src/pages/IntersectionsPage.tsx',
    'src/pages/SignalControlPage.tsx',
  ];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    assert.equal(
      src.includes('sharedTrafficObservation'),
      true,
      `Expected ${file} to consume sharedTrafficObservation`,
    );
  }
});

check('11. Traffic colour activates ONLY after sufficient observations (minCrossingsForClassification = 2)', () => {
  assert.equal(CAMERA_DEMAND_THRESHOLDS.minCrossingsForClassification, 2);

  const oneCrossing = makeMpNagarObs({
    totalCrossings: 1,
    activeTrackedVehicleCount: 1,
    estimatedQueueCount: 0,
    congestionLevel: 'free',
    flowVehPerHr: 30,
  });
  assert.equal(isObservationSufficientForColor(oneCrossing).sufficient, false);
  assert.equal(classifyTrafficColorFromCamera(oneCrossing, { nowMs }).key, 'GREY');

  const lowSufficient = makeMpNagarObs({
    totalCrossings: 3,
    activeTrackedVehicleCount: 2,
    estimatedQueueCount: 1,
    congestionLevel: 'free',
    flowVehPerHr: 90,
  });
  assert.equal(isObservationSufficientForColor(lowSufficient).sufficient, true);
  assert.equal(classifyTrafficColorFromCamera(lowSufficient, { nowMs }).key, 'GREEN');

  const moderateSufficient = makeMpNagarObs({
    totalCrossings: 9,
    estimatedQueueCount: 3,
    congestionLevel: 'moderate',
    flowVehPerHr: 250,
  });
  assert.equal(classifyTrafficColorFromCamera(moderateSufficient, { nowMs }).key, 'ORANGE');

  const highSufficient = makeMpNagarObs({
    totalCrossings: 21,
    estimatedQueueCount: 7,
    congestionLevel: 'heavy',
    flowVehPerHr: 520,
  });
  assert.equal(classifyTrafficColorFromCamera(highSufficient, { nowMs }).key, 'RED');
  assert.equal(TRAFFIC_COLOR_SPECS.GREY.hex, '#64748B');
});

check('12. Stale observations (>15s) revert to GREY and STALE source badge', () => {
  const staleObs = makeMpNagarObs({ measuredAtIso: staleIso });
  const mpState = resolveSharedJunctionState({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    snapshot: makeHeavySimSnapshot(),
    sharedObservation: staleObs,
    controlledDemoMode: true,
    nowMs,
  });
  assert.equal(mpState.trafficColor.key, 'GREY');
  assert.equal(mpState.sourceLabel, 'STALE');
  assert.equal(mpState.cameraFreshness.isStale, true);

  const segState = resolveSharedSegmentState({
    network: BHOPAL_NETWORK,
    segmentId: 'seg-mpnagar-rkmp',
    snapshot: makeHeavySimSnapshot(),
    sharedObservation: staleObs,
    controlledDemoMode: true,
    nowMs,
  });
  assert.equal(segState.trafficColor.key, 'GREY');
  assert.equal(segState.sourceLabel, 'STALE');
});

check('13. CameraIntelligencePage remount guard preserves accepted observation', () => {
  const camSrc = fs.readFileSync('src/pages/CameraIntelligencePage.tsx', 'utf8');
  assert.equal(camSrc.includes('if (!onSharedObservationChange || !telemetry) return;'), true);
});

check('14. Isolated demo storage key is used without mutating other storage keys', () => {
  assert.equal(DEMO_OBSERVATION_STORAGE_KEY, 'urbanflow_demo_camera_observation_v1');
  const sharedSrc = fs.readFileSync('src/intelligence/sharedTrafficObservation.ts', 'utf8');
  assert.equal(sharedSrc.includes('clearDemoObservationStorage'), true);
  assert.equal(sharedSrc.includes('window.localStorage.clear'), false);
});

check('15. Safe Reset Demo clears only demo state/key and never calls database delete APIs', () => {
  const appSrc = fs.readFileSync('src/App.tsx', 'utf8');
  const resetStart = appSrc.indexOf('handleResetDemoSession');
  assert.equal(resetStart >= 0, true);
  const resetSnippet = appSrc.slice(resetStart, resetStart + 600);
  assert.equal(resetSnippet.includes('clearDemoObservationStorage'), true);
  assert.equal(/fetch\(|DELETE|DROP |truncate/i.test(resetSnippet), false);
});

check('16. Signal recommendation holds advisory in controlled demo mode when missing/insufficient/stale and preserves safety locks', () => {
  const snap = makeHeavySimSnapshot();

  // Missing observation -> hold advisory, do NOT substitute simulation demand
  const recMissing = generateSynchronizedSignalRecommendation({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: null,
    controlledDemoMode: true,
    nowMs,
  });
  assert.equal(recMissing.cameraUsed, false);
  assert.equal(recMissing.sourceLabel, 'UNAVAILABLE');
  assert.match(recMissing.recommendation.headline, /awaiting eligible mp nagar/i);
  assert.equal(recMissing.recommendation.shadowModeOnly, true);

  // Insufficient (1 crossing) -> hold advisory
  const recInsuff = generateSynchronizedSignalRecommendation({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: makeMpNagarObs({ totalCrossings: 1, activeTrackedVehicleCount: 1, estimatedQueueCount: 0 }),
    controlledDemoMode: true,
    nowMs,
  });
  assert.equal(recInsuff.cameraUsed, false);
  assert.match(recInsuff.fallbackReason ?? '', /minimum 2/i);

  // Stale -> hold advisory with STALE label
  const recStale = generateSynchronizedSignalRecommendation({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: makeMpNagarObs({ measuredAtIso: staleIso }),
    controlledDemoMode: true,
    nowMs,
  });
  assert.equal(recStale.cameraUsed, false);
  assert.equal(recStale.sourceLabel, 'STALE');

  // Fresh sufficient MP Nagar obs -> uses camera observation
  const recFresh = generateSynchronizedSignalRecommendation({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: makeMpNagarObs(),
    controlledDemoMode: true,
    nowMs,
  });
  assert.equal(recFresh.cameraUsed, true);
  assert.equal(recFresh.sourceLabel, 'CAMERA OBSERVED');
  assert.equal(recFresh.recommendation.shadowModeOnly, true);

  // Safety lock preserved: spillback block
  snap.signals['mp-nagar'].occupancyPct = 90;
  const recSpillback = generateSynchronizedSignalRecommendation({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: null,
    controlledDemoMode: true,
    nowMs,
  });
  assert.equal(recSpillback.recommendation.safetyStatus, 'SAFETY_BLOCK_SPILLBACK');
  assert.equal(recSpillback.recommendation.recommendedAxis, 'HOLD');

  // Safety lock preserved: emergency preemption
  snap.signals['mp-nagar'].occupancyPct = 20;
  snap.signals['mp-nagar'].emergencyPreempted = true;
  const recEmergency = generateSynchronizedSignalRecommendation({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: null,
    controlledDemoMode: true,
    nowMs,
  });
  assert.equal(recEmergency.recommendation.safetyStatus, 'EMERGENCY_PREEMPT');
});

check('17. Exact 17 activeSection routes are preserved in src/App.tsx', () => {
  const appSrc = fs.readFileSync('src/App.tsx', 'utf8');
  assert.equal((appSrc.match(/activeSection === '/g) ?? []).length, 17);
});

console.log(`CONTROLLED DEMO MODE SUITE: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
