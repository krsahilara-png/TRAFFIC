import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BHOPAL_NETWORK } from '../src/traffic/bhopalNetwork.ts';
import {
  DEMO_OBSERVATION_STORAGE_KEY,
  TRAFFIC_COLOR_SPECS,
  classifyTrafficColorFromCamera,
  classifyTrafficColorFromSim,
  computeQueueMetersIfCalibrated,
  evaluateCameraObservationFreshness,
  formatVehicleClassBreakdown,
  generateSynchronizedSignalRecommendation,
  getMappedSegmentIdsForObservation,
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

const baseMpNagarObs: CanonicalCameraObservation = {
  sessionId: 'demo-cam-test-1',
  intersectionId: 'mp-nagar',
  approachDirection: 'N',
  videoSourceKind: 'uploaded_video',
  videoFileName: 'mp_nagar_jyoti_sample.mp4',
  activeProfileId: 'bhopal_5class',
  modelReady: true,
  confidenceThreshold: 0.35,
  processingStatus: 'processing',
  measuredAtIso: freshIso,
  vehicleClassCounts: { car: 12, motorcycle: 8, bus: 2, truck: 1, bicycle: 1 },
  directionCounts: { N: 9, S: 7, E: 5, W: 3 },
  activeTrackedVehicleCount: 6,
  rawDetectionCount: 8,
  totalCrossings: 24,
  estimatedQueueCount: 4,
  calibrated: false,
  calibrationReason: 'Reference distance not calibrated.',
  calibratedAvgSpeedKmh: null,
  estimatedQueueLengthMeters: null,
  meanConfidence: 0.62,
  congestionLevel: 'moderate',
  flowVehPerHr: 320,
  telemetrySyncState: 'synced',
  lastTelemetryMessage: null,
};

const makeMockSnapshot = (): SimulationSnapshot => ({
  tick: 120,
  simTimeSeconds: 120,
  running: true,
  speedMultiplier: 1,
  timestampIso: freshIso,
  dataSource: 'SIMULATION',
  summary: {
    totalVehicles: 42,
    avgSpeedKmh: 28,
    avgWaitSec: 18,
    totalQueued: 12,
    activeEmergencies: 0,
    activeClosures: 0,
  },
  vehicles: [],
  activeEmergencies: [],
  activeClosures: [],
  signals: {
    'mp-nagar': {
      intersectionId: 'mp-nagar',
      phase: 'GREEN',
      activeAxis: 'NS',
      remainingSeconds: 16,
      greenNsSeconds: 30,
      greenEwSeconds: 26,
      controlMode: 'adaptive',
      occupancyPct: 18, // Low simulation occupancy — MUST NOT overwrite fresh camera observation!
      queueByAxis: { NS: 2, EW: 2 },
      directionalCounts: { N: 1, S: 1, E: 1, W: 1 },
      spillbackGated: false,
      emergencyPreempted: false,
      activeControlSource: 'SIMULATION',
    },
    'board-office': {
      intersectionId: 'board-office',
      phase: 'GREEN',
      activeAxis: 'EW',
      remainingSeconds: 12,
      greenNsSeconds: 28,
      greenEwSeconds: 28,
      controlMode: 'adaptive',
      occupancyPct: 22,
      queueByAxis: { NS: 1, EW: 1 },
      directionalCounts: { N: 2, S: 2, E: 2, W: 2 },
      spillbackGated: false,
      emergencyPreempted: false,
      activeControlSource: 'SIMULATION',
    },
  },
  segmentMetrics: {
    'seg-board-mpnagar': {
      segmentId: 'seg-board-mpnagar',
      vehicleCount: 2,
      avgSpeedKmh: 44,
      flowVehPerHour: 90,
      forwardOccupancyPct: 12,
      reverseOccupancyPct: 10,
      congestionLevel: 'free',
      closed: false,
    },
    'seg-mpnagar-rkmp': {
      segmentId: 'seg-mpnagar-rkmp',
      vehicleCount: 2,
      avgSpeedKmh: 45,
      flowVehPerHour: 80,
      forwardOccupancyPct: 15,
      reverseOccupancyPct: 12,
      congestionLevel: 'free',
      closed: false,
    },
    'seg-mpnagar-isbt': {
      segmentId: 'seg-mpnagar-isbt',
      vehicleCount: 3,
      avgSpeedKmh: 30,
      flowVehPerHour: 150,
      forwardOccupancyPct: 35,
      reverseOccupancyPct: 30,
      congestionLevel: 'moderate',
      closed: false,
    },
    'seg-roshanpura-arera': {
      segmentId: 'seg-roshanpura-arera',
      vehicleCount: 4,
      avgSpeedKmh: 42,
      flowVehPerHour: 110,
      forwardOccupancyPct: 18,
      reverseOccupancyPct: 15,
      congestionLevel: 'free',
      closed: false,
    },
  },
} as unknown as SimulationSnapshot);

check('1. Shared observation preserves bhopal_5class Cars & Autos grouping and N/S/E/W counts', () => {
  const breakdown = formatVehicleClassBreakdown(baseMpNagarObs);
  assert.equal(breakdown[0].label, 'Cars & Autos');
  assert.equal(breakdown[0].count, 12);
  assert.equal(
    baseMpNagarObs.directionCounts.N +
      baseMpNagarObs.directionCounts.S +
      baseMpNagarObs.directionCounts.E +
      baseMpNagarObs.directionCounts.W,
    24,
  );
});

check('2. MP Nagar observation maps strictly to NS axis segments for N approach', () => {
  const mapped = getMappedSegmentIdsForObservation(BHOPAL_NETWORK, baseMpNagarObs);
  assert.equal(mapped.has('seg-mpnagar-rkmp'), true); // NS arterial
  assert.equal(mapped.has('seg-board-mpnagar'), false); // EW axis in BHOPAL_NETWORK
  assert.equal(mapped.has('seg-mpnagar-isbt'), false); // EW connector
  assert.equal(mapped.has('seg-roshanpura-arera'), false); // unrelated road
});

check('3. Unrelated junctions stay SIMULATED and never receive MP Nagar camera observations', () => {
  const snap = makeMockSnapshot();
  const mpState = resolveSharedJunctionState({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    snapshot: snap,
    sharedObservation: baseMpNagarObs,
    nowMs,
  });
  const boardState = resolveSharedJunctionState({
    network: BHOPAL_NETWORK,
    intersectionId: 'board-office',
    snapshot: snap,
    sharedObservation: baseMpNagarObs,
    nowMs,
  });

  assert.equal(mpState.usesCameraObservation, true);
  assert.equal(mpState.sourceLabel, 'CAMERA OBSERVED');
  assert.equal(mpState.trafficColor.key, 'RED'); // 24 crossings >= highCrossings(20)

  assert.equal(boardState.usesCameraObservation, false);
  assert.equal(boardState.sourceLabel, 'SIMULATED');
  assert.equal(boardState.cameraObservation, null);
  assert.equal(boardState.trafficColor.key, 'GREEN');
});

check('4. Simulation low traffic never overwrites fresh camera observation on mapped road', () => {
  const snap = makeMockSnapshot();
  const mappedSeg = resolveSharedSegmentState({
    network: BHOPAL_NETWORK,
    segmentId: 'seg-mpnagar-rkmp',
    snapshot: snap,
    sharedObservation: baseMpNagarObs,
    nowMs,
  });
  const unrelatedSeg = resolveSharedSegmentState({
    network: BHOPAL_NETWORK,
    segmentId: 'seg-roshanpura-arera',
    snapshot: snap,
    sharedObservation: baseMpNagarObs,
    nowMs,
  });

  assert.equal(mappedSeg.usesCameraObservation, true);
  assert.equal(mappedSeg.sourceLabel, 'CAMERA OBSERVED');
  assert.equal(mappedSeg.trafficColor.key, 'RED');

  assert.equal(unrelatedSeg.usesCameraObservation, false);
  assert.equal(unrelatedSeg.sourceLabel, 'SIMULATED');
  assert.equal(unrelatedSeg.trafficColor.key, 'GREEN');
});

check('5. Traffic colour classification is consistent across Low / Moderate / High / Unavailable', () => {
  assert.equal(classifyTrafficColorFromSim({ congestionLevel: 'free' }).key, 'GREEN');
  assert.equal(classifyTrafficColorFromSim({ congestionLevel: 'moderate' }).key, 'ORANGE');
  assert.equal(classifyTrafficColorFromSim({ congestionLevel: 'heavy' }).key, 'RED');
  assert.equal(classifyTrafficColorFromSim({ congestionLevel: 'gridlock' }).key, 'RED');
  assert.equal(classifyTrafficColorFromSim({ occupancyPct: undefined }).key, 'GREY');
  assert.equal(classifyTrafficColorFromSim({ congestionLevel: 'free', isStale: true }).key, 'GREY');
  assert.equal(classifyTrafficColorFromCamera(null).key, 'GREY');
  assert.equal(TRAFFIC_COLOR_SPECS.GREEN.label, 'Low Traffic');
  assert.equal(TRAFFIC_COLOR_SPECS.ORANGE.label, 'Moderate Traffic');
  assert.equal(TRAFFIC_COLOR_SPECS.RED.label, 'High Traffic');
  assert.equal(TRAFFIC_COLOR_SPECS.GREY.label, 'Data Unavailable');
});

check('6. Stale camera observation yields STALE badge, GREY colour, and explicit fallback reason', () => {
  const staleObs: CanonicalCameraObservation = { ...baseMpNagarObs, measuredAtIso: staleIso };
  const freshness = evaluateCameraObservationFreshness(staleObs, { nowMs });
  assert.equal(freshness.isStale, true);
  assert.equal(freshness.sourceBadge, 'STALE');
  assert.equal(classifyTrafficColorFromCamera(staleObs, { nowMs }).key, 'GREY');

  const snap = makeMockSnapshot();
  const rec = generateSynchronizedSignalRecommendation({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: staleObs,
    nowMs,
  });
  assert.equal(rec.cameraUsed, false);
  assert.equal(rec.sourceLabel, 'STALE');
  assert.match(rec.fallbackReason ?? '', /stale/i);
});

check('7. Fresh shared observation feeds signal recommendation while enforcing Shadow Mode & SAFETY_BLOCK', () => {
  const snap = makeMockSnapshot();
  const recFresh = generateSynchronizedSignalRecommendation({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: baseMpNagarObs,
    nowMs,
  });
  assert.equal(recFresh.cameraUsed, true);
  assert.equal(recFresh.sourceLabel, 'CAMERA OBSERVED');
  assert.equal(recFresh.recommendation.shadowModeOnly, true);

  // Spillback guard check
  snap.signals['mp-nagar'].occupancyPct = 88;
  const recBlocked = generateSynchronizedSignalRecommendation({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    intersectionName: 'MP Nagar Zone-II (Jyoti)',
    snapshot: snap,
    sharedObservation: baseMpNagarObs,
    nowMs,
  });
  assert.equal(recBlocked.recommendation.safetyStatus, 'SAFETY_BLOCK_SPILLBACK');
  assert.equal(recBlocked.recommendation.recommendedAxis, 'HOLD');
});

check('8. Uncalibrated observation never fabricates queue length in metres', () => {
  assert.equal(computeQueueMetersIfCalibrated(4, false), null);
  assert.equal(computeQueueMetersIfCalibrated(4, true), 26);
});

check('9. Isolated demo storage key & App.tsx preserve exact 17 routes and safe reset', () => {
  assert.equal(DEMO_OBSERVATION_STORAGE_KEY, 'urbanflow_demo_camera_observation_v1');
  const appSrc = fs.readFileSync('src/App.tsx', 'utf8');
  assert.equal((appSrc.match(/activeSection === '/g) ?? []).length, 17);
  assert.equal(appSrc.includes('handleResetDemoSession'), true);
  assert.equal(appSrc.includes('clearDemoObservationStorage'), true);
  // Ensure CameraIntelligencePage never wipes sharedObservation on empty remount
  const camSrc = fs.readFileSync('src/pages/CameraIntelligencePage.tsx', 'utf8');
  assert.equal(camSrc.includes('if (!onSharedObservationChange || !telemetry) return;'), true);
});

console.log(`SHARED TRAFFIC SYNC SUITE: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
