import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BHOPAL_NETWORK } from '../src/traffic/bhopalNetwork.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import { MIN_GREEN_SECONDS, MAX_GREEN_SECONDS } from '../src/simulation/algorithms.ts';
import { AnonymousVehicleTracker } from '../src/cv/tracker.ts';
import {
  DEFAULT_COUNTING_LINES,
  evaluateCameraCalibration,
  evaluateCountingLineCrossings,
} from '../src/cv/trafficMetrics.ts';
import {
  DEFAULT_QUEUED_VEHICLE_SPACING_M,
  aggregateObservationWindow,
  buildJunctionVisibilitySummaries,
  computeCameraQueueBreakdown,
  generateSignalRecommendation,
  mapCameraToRoadSegments,
  validateCameraObservationMapping,
} from '../src/intelligence/trafficVisibility.ts';
import { WS_PROTOCOL_VERSION } from '../src/realtime/deltaProtocol.ts';
import type { AnonymousVehicleTrack, LineCrossingEvent } from '../src/cv/types.ts';

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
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

// 1. Vehicle tracking uniqueness
test('1. AnonymousVehicleTracker maintains unique ephemeral IDs across frames', () => {
  const tracker = new AnonymousVehicleTracker();
  const cal = evaluateCameraCalibration(null);
  const f1 = tracker.update({
    detections: [
      { classId: 2, vehicleClass: 'car', confidence: 0.9, bbox: { x: 100, y: 300, width: 60, height: 40 }, centroid: { x: 130, y: 320 } },
      { classId: 2, vehicleClass: 'car', confidence: 0.88, bbox: { x: 300, y: 300, width: 60, height: 40 }, centroid: { x: 330, y: 320 } },
    ],
    timestampSec: 0.0,
    calibration: cal,
    frameWidth: 640,
    frameHeight: 480,
  });
  const ids1 = new Set(f1.map((t) => t.trackId));
  assert.equal(ids1.size, 2);

  const f2 = tracker.update({
    detections: [
      { classId: 2, vehicleClass: 'car', confidence: 0.92, bbox: { x: 102, y: 280, width: 60, height: 40 }, centroid: { x: 132, y: 300 } },
      { classId: 2, vehicleClass: 'car', confidence: 0.89, bbox: { x: 302, y: 280, width: 60, height: 40 }, centroid: { x: 332, y: 300 } },
    ],
    timestampSec: 0.5,
    calibration: cal,
    frameWidth: 640,
    frameHeight: 480,
  });
  assert.equal(f2.length, 2);
  assert.equal(new Set(f2.map((t) => t.trackId)).size, 2);
  assert.ok(ids1.has(f2[0].trackId) && ids1.has(f2[1].trackId));
});

// 2 & 3. Directional line-crossing & duplicate prevention
test('2-3. Directional line-crossing emits N/S accurately and prevents duplicate crossings', () => {
  const track: AnonymousVehicleTrack = {
    trackId: 'TRK-010',
    numericId: 10,
    vehicleClass: 'car',
    confidence: 0.9,
    bbox: { x: 300, y: 260, width: 50, height: 35 },
    centroid: { x: 325, y: 277 },
    history: [
      { x: 325, y: 320, timestampSec: 0 }, // below 0.62 * 480 = 297.6
      { x: 325, y: 277, timestampSec: 0.5 }, // above 297.6 => N crossing
    ],
    vxPxPerSec: 0,
    vyPxPerSec: -86,
    direction: 'N',
    estimatedSpeedKmh: null,
    ageFrames: 2,
    missedFrames: 0,
    stationaryFrames: 0,
    isQueued: false,
    crossedLineIds: [],
  };

  const first = evaluateCountingLineCrossings({
    tracks: [track],
    lines: DEFAULT_COUNTING_LINES,
    frameWidth: 640,
    frameHeight: 480,
    videoTimestampSec: 0.5,
    measuredAtIso: new Date().toISOString(),
  });
  assert.equal(first.length, 1);
  assert.equal(first[0].direction, 'N');

  // Re-evaluate same crossing => must NOT double-count
  const second = evaluateCountingLineCrossings({
    tracks: [track],
    lines: DEFAULT_COUNTING_LINES,
    frameWidth: 640,
    frameHeight: 480,
    videoTimestampSec: 1.0,
    measuredAtIso: new Date().toISOString(),
  });
  assert.equal(second.length, 0);

  // Validation layer also deduplicates repeated trackId:lineId records
  const dupEvent: LineCrossingEvent = { ...first[0] };
  const val = validateCameraObservationMapping({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    approachDirection: 'N',
    crossings: [first[0], dupEvent, { ...first[0], trackId: '' }],
    measuredAtIso: new Date().toISOString(),
  });
  assert.equal(val.deduplicatedCrossings.length, 1);
  assert.equal(val.duplicateCrossingCount, 1);
  assert.equal(val.invalidTrackIdCount, 1);
  assert.equal(val.valid, false);
});

// 4. Camera-to-road mapping & unrelated road isolation
test('4. Camera maps strictly to matching junction axis segments', () => {
  const mappedNs = mapCameraToRoadSegments({
    network: BHOPAL_NETWORK,
    intersectionId: 'mp-nagar',
    approachDirection: 'N',
  });
  assert.ok(mappedNs.length > 0);
  for (const seg of mappedNs) {
    assert.equal(seg.axis, 'NS');
    assert.ok(seg.fromId === 'mp-nagar' || seg.toId === 'mp-nagar');
  }
  const bad = validateCameraObservationMapping({
    network: BHOPAL_NETWORK,
    intersectionId: 'does-not-exist',
    approachDirection: 'N',
  });
  assert.equal(bad.valid, false);
  assert.equal(bad.mappedSegmentIds.length, 0);
});

// 5. Queue estimate validation (moving vs stopped vs queued; uncalibrated length === null)
test('5. Queue breakdown separates moving/stopped/queued and returns null meters when uncalibrated', () => {
  const makeTrack = (id: number, speed: number | null, queued: boolean, dir: 'N' | 'STATIONARY'): AnonymousVehicleTrack => ({
    trackId: `TRK-${id}`,
    numericId: id,
    vehicleClass: 'car',
    confidence: 0.85,
    bbox: { x: 0, y: 0, width: 40, height: 30 },
    centroid: { x: 20, y: 15 },
    history: [],
    vxPxPerSec: 0,
    vyPxPerSec: 0,
    direction: dir,
    estimatedSpeedKmh: speed,
    ageFrames: 4,
    missedFrames: 0,
    stationaryFrames: queued ? 3 : 0,
    isQueued: queued,
    crossedLineIds: [],
  });

  const tracks = [
    makeTrack(1, 32, false, 'N'), // moving
    makeTrack(2, 4, false, 'N'), // slow (stopped/slow, not yet queued)
    makeTrack(3, 0, true, 'STATIONARY'), // queued
    makeTrack(4, 1, true, 'STATIONARY'), // queued
  ];

  const uncal = computeCameraQueueBreakdown({
    tracks,
    calibration: evaluateCameraCalibration(null),
  });
  assert.equal(uncal.detectedCount, 4);
  assert.equal(uncal.movingCount, 1);
  assert.equal(uncal.stoppedOrSlowCount, 3);
  assert.equal(uncal.estimatedQueueVehicles, 2);
  assert.equal(uncal.estimatedQueueLengthMeters, null);

  const cal = computeCameraQueueBreakdown({
    tracks,
    calibration: evaluateCameraCalibration({
      enabled: true,
      referenceMeters: 10,
      referencePixels: 200,
    }),
  });
  assert.equal(cal.calibrationAvailable, true);
  assert.equal(cal.estimatedQueueLengthMeters, 2 * DEFAULT_QUEUED_VEHICLE_SPACING_M);
});

// 6 & 7. Source attribution separation & metric aggregation
test('6-7. Visibility summaries separate waiting queue, approaching vehicles, crossings, and downstream occ', () => {
  const engine = new UrbanFlowSimulationEngine();
  engine.step(4);
  const snap = engine.getSnapshot();
  const summaries = buildJunctionVisibilitySummaries(BHOPAL_NETWORK, snap, {
    telemetryAgeSec: 1,
    isTelemetryStale: false,
  });
  assert.equal(summaries.length, BHOPAL_NETWORK.intersections.length);
  for (const s of summaries) {
    assert.equal(s.provenance, 'Simulated Traffic');
    assert.ok(s.waitingQueueVehicles !== null && s.waitingQueueVehicles >= 0);
    assert.ok(s.vehiclesOnApproaches !== null && s.vehiclesOnApproaches >= 0);
    assert.ok(s.cumulativeCrossings !== null && s.cumulativeCrossings >= 0);
    assert.ok(s.downstreamOccupancyPct !== null && s.downstreamOccupancyPct >= 0 && s.downstreamOccupancyPct <= 100);
    assert.equal(s.recommendation.shadowModeOnly, true);
  }
});

// 8. Camera-to-network integration without overwriting unrelated junctions
test('8. ingestCameraTelemetry updates mapped junction only and preserves simulation on unrelated junctions', () => {
  const engine = new UrbanFlowSimulationEngine();
  engine.step(3);
  const nowIso = new Date().toISOString();
  const res = engine.ingestCameraTelemetry({
    intersectionId: 'mp-nagar',
    cameraId: 'CAM-BPL-MPN-01',
    approachDirection: 'N',
    sourceModel: 'yolov8n-bhopal-5class',
    videoFileName: 'traffic_light_360p.mp4',
    processingStatus: 'active',
    directionCounts: { N: 8, S: 5, E: 2, W: 1 },
    flowVehPerHr: 420,
    totalCrossings: 16,
    estimatedQueueCount: 6,
    activeVehicleCount: 5,
    congestionLevel: 'heavy',
    meanConfidence: 0.78,
    calibrated: false,
    calibratedAvgSpeedKmh: null,
    measuredAtIso: nowIso,
    dataSource: 'REAL_CV_INFERENCE',
  });
  assert.equal(res.accepted, true);
  const snap = engine.getSnapshot();
  const summaries = buildJunctionVisibilitySummaries(BHOPAL_NETWORK, snap, {
    telemetryAgeSec: 0,
    isTelemetryStale: false,
  });
  const mpn = summaries.find((s) => s.intersectionId === 'mp-nagar')!;
  const other = summaries.find((s) => s.intersectionId === 'board-office')!;
  assert.equal(mpn.cameraObservation?.totalCrossings, 16);
  assert.equal(mpn.cameraObservation?.estimatedQueueLengthMeters, null);
  assert.equal(other.cameraObservation, null);
  assert.equal(other.provenance, 'Simulated Traffic');
});

// 9 & 10. Signal recommendation constraints + Shadow Mode / SAFETY_BLOCK preservation
test('9-10. Signal recommendations honor 15-55s bounds, spillback SAFETY_BLOCK, and Shadow Mode', () => {
  const engine = new UrbanFlowSimulationEngine();
  const snap = engine.getSnapshot();
  const baseSig = { ...snap.signals['board-office'] };

  // Higher EW demand => dynamic green extension suggestion inside [15, 55]
  const recEw = generateSignalRecommendation({
    intersectionId: 'board-office',
    intersectionName: 'Board Office Square',
    signal: {
      ...baseSig,
      spillbackGated: false,
      occupancyPct: 45,
      emergencyPreempted: false,
      greenNsSeconds: 30,
      greenEwSeconds: 30,
      queueByAxis: { NS: 2, EW: 9 },
    },
  });
  assert.equal(recEw.recommendedAxis, 'EW');
  assert.ok(recEw.suggestedDeltaSeconds > 0);
  assert.ok(
    recEw.suggestedGreenSeconds !== null &&
      recEw.suggestedGreenSeconds >= MIN_GREEN_SECONDS &&
      recEw.suggestedGreenSeconds <= MAX_GREEN_SECONDS,
  );
  assert.equal(recEw.shadowModeOnly, true);

  // Downstream spillback >=80% => SAFETY_BLOCK overrides extension
  const recSpill = generateSignalRecommendation({
    intersectionId: 'board-office',
    intersectionName: 'Board Office Square',
    signal: {
      ...baseSig,
      spillbackGated: true,
      occupancyPct: 88,
      emergencyPreempted: false,
      queueByAxis: { NS: 1, EW: 12 },
    },
  });
  assert.equal(recSpill.safetyStatus, 'SAFETY_BLOCK_SPILLBACK');
  assert.equal(recSpill.suggestedGreenSeconds, MIN_GREEN_SECONDS);
  assert.equal(recSpill.shadowModeOnly, true);

  // Emergency preemption suspends normal recommendation
  const recEmg = generateSignalRecommendation({
    intersectionId: 'board-office',
    intersectionName: 'Board Office Square',
    signal: {
      ...baseSig,
      emergencyPreempted: true,
      activeAxis: 'NS',
    },
  });
  assert.equal(recEmg.safetyStatus, 'EMERGENCY_PREEMPT');
});

// 11. WebSocket protocol 2.0-delta preserved
test('11. WebSocket protocol version remains 2.0-delta', () => {
  assert.equal(WS_PROTOCOL_VERSION, '2.0-delta');
});

// 12. All 17 routes preserved
test('12. All 17 routes preserved in src/App.tsx', () => {
  const appSrc = fs.readFileSync('src/App.tsx', 'utf8');
  const matches = appSrc.match(/activeSection === '/g) ?? [];
  assert.equal(matches.length, 17);
});

// 13. Tracking ID lifecycle (tentative -> confirmed -> occluded -> retired, monotonic IDs)
test('13. Tracker enforces tentative -> confirmed -> occluded -> retired lifecycle with monotonic IDs', () => {
  const tracker = new AnonymousVehicleTracker({ maxMissedFrames: 1 });
  const cal = evaluateCameraCalibration(null);
  const det = {
    classId: 2,
    vehicleClass: 'car' as const,
    confidence: 0.9,
    bbox: { x: 100, y: 200, width: 50, height: 35 },
    centroid: { x: 125, y: 217 },
  };
  const f1 = tracker.update({ detections: [det], frameWidth: 640, frameHeight: 480, timestampSec: 0, calibration: cal });
  assert.equal(f1[0].trackState, 'tentative');
  const firstId = f1[0].numericId;

  const f2 = tracker.update({ detections: [det], frameWidth: 640, frameHeight: 480, timestampSec: 0.5, calibration: cal });
  assert.equal(f2[0].trackState, 'confirmed');
  assert.equal(f2[0].numericId, firstId);

  const f3 = tracker.update({ detections: [], frameWidth: 640, frameHeight: 480, timestampSec: 1.0, calibration: cal });
  assert.equal(f3[0].trackState, 'occluded');

  const f4 = tracker.update({ detections: [], frameWidth: 640, frameHeight: 480, timestampSec: 1.5, calibration: cal });
  assert.equal(f4.length, 0);

  const f5 = tracker.update({ detections: [det], frameWidth: 640, frameHeight: 480, timestampSec: 2.0, calibration: cal });
  assert.ok(f5[0].numericId > firstId, 'Retired track ID must never be reused');
});

// 14. Rolling observation-window aggregation deduplicates (trackId, lineId)
test('14. aggregateObservationWindow deduplicates crossings and counts classes/directions', () => {
  const nowIso = new Date().toISOString();
  const base: LineCrossingEvent = {
    trackId: 'TRK-001',
    lineId: 'line-primary',
    lineLabel: 'Main Line',
    vehicleClass: 'car',
    direction: 'N',
    confidence: 0.88,
    videoTimestampSec: 20,
    measuredAtIso: nowIso,
    estimatedSpeedKmh: null,
  };
  const events: LineCrossingEvent[] = [
    base,
    { ...base, videoTimestampSec: 21 }, // duplicate track+line
    { ...base, trackId: 'TRK-002', vehicleClass: 'bus', direction: 'S', videoTimestampSec: 30 },
    { ...base, trackId: 'TRK-OLD', vehicleClass: 'truck', direction: 'E', videoTimestampSec: 1 }, // outside 30s window from t=45
  ];
  const agg = aggregateObservationWindow({ events, referenceTimeSec: 45, windowSeconds: 30 });
  assert.equal(agg.totalCrossings, 2);
  assert.equal(agg.uniqueTrackCount, 2);
  assert.equal(agg.duplicateCrossingsIgnored, 1);
  assert.equal(agg.directionCounts.N, 1);
  assert.equal(agg.directionCounts.S, 1);
  assert.equal(agg.directionCounts.E, 0);
  assert.equal(agg.classCounts.car, 1);
  assert.equal(agg.classCounts.bus, 1);
  assert.equal(agg.estimatedFlowVehPerHr, 240);
});

// 15. Queue breakdown exposes confirmed vs tentative counts
test('15. computeCameraQueueBreakdown exposes confirmedCount and tentativeCount accurately', () => {
  const makeTrack = (id: number, state: 'tentative' | 'confirmed', queued: boolean): AnonymousVehicleTrack => ({
    trackId: `TRK-${id}`,
    numericId: id,
    vehicleClass: 'car',
    confidence: 0.82,
    trackState: state,
    bbox: { x: 0, y: 0, width: 40, height: 30 },
    centroid: { x: 20, y: 15 },
    history: [],
    vxPxPerSec: 0,
    vyPxPerSec: 0,
    direction: queued ? 'STATIONARY' : 'N',
    estimatedSpeedKmh: null,
    ageFrames: state === 'confirmed' ? 4 : 1,
    missedFrames: 0,
    stationaryFrames: queued ? 3 : 0,
    isQueued: queued,
    crossedLineIds: [],
  });
  const qb = computeCameraQueueBreakdown({
    tracks: [makeTrack(1, 'tentative', false), makeTrack(2, 'confirmed', true)],
    calibration: evaluateCameraCalibration(null),
  });
  assert.equal(qb.detectedCount, 2);
  assert.equal(qb.tentativeCount, 1);
  assert.equal(qb.confirmedCount, 1);
  assert.equal(qb.estimatedQueueVehicles, 1);
  assert.equal(qb.estimatedQueueLengthMeters, null);
});

// 16. Fresh vs stale camera observation provenance, mapped segments & signal recommendation integration
test('16. Camera freshness gates provenance, mappedSegmentNames, and recommendation sourceSummary', () => {
  const engine = new UrbanFlowSimulationEngine();
  engine.step(3);
  const nowMs = Date.now();
  const freshIso = new Date(nowMs - 2000).toISOString();
  const res = engine.ingestCameraTelemetry(
    {
      intersectionId: 'mp-nagar',
      cameraId: 'CAM-BPL-MPN-01',
      approachDirection: 'N',
      sourceModel: 'yolov8n-bhopal-5class',
      videoFileName: 'bhopal_sample.mp4',
      processingStatus: 'active',
      directionCounts: { N: 12, S: 8, E: 1, W: 1 },
      flowVehPerHr: 540,
      totalCrossings: 22,
      estimatedQueueCount: 7,
      activeVehicleCount: 6,
      congestionLevel: 'heavy',
      meanConfidence: 0.81,
      calibrated: false,
      calibratedAvgSpeedKmh: null,
      measuredAtIso: freshIso,
      dataSource: 'REAL_CV_INFERENCE',
    },
    nowMs,
  );
  assert.equal(res.accepted, true);
  const snap = engine.getSnapshot();

  const freshSums = buildJunctionVisibilitySummaries(BHOPAL_NETWORK, snap, { nowMs });
  const mpnFresh = freshSums.find((s) => s.intersectionId === 'mp-nagar')!;
  assert.equal(mpnFresh.cameraObservation?.active, true);
  assert.equal(mpnFresh.cameraObservation?.isStale, false);
  assert.equal(mpnFresh.cameraObservation?.directionCounts.N, 12);
  assert.ok((mpnFresh.cameraObservation?.mappedSegmentNames.length ?? 0) > 0);
  assert.equal(mpnFresh.provenance, 'Local Camera Observation');
  assert.ok(mpnFresh.recommendation.sourceSummary?.includes('camera'));

  // 25 seconds later without update => camera observation must be marked stale and provenance reverts to Simulation
  const staleSums = buildJunctionVisibilitySummaries(BHOPAL_NETWORK, snap, { nowMs: nowMs + 25_000 });
  const mpnStale = staleSums.find((s) => s.intersectionId === 'mp-nagar')!;
  assert.equal(mpnStale.cameraObservation?.isStale, true);
  assert.equal(mpnStale.cameraObservation?.active, false);
  assert.equal(mpnStale.provenance, 'Simulated Traffic');
});

console.log(`\nVISIBILITY & VIDEO-TO-SIGNAL SUITE: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
