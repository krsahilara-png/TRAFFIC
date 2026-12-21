import assert from 'node:assert/strict';
import {
  getModelClassProfile,
  toCoreVehicleClass,
  validateModelProfileCompatibility,
} from '../src/cv/modelProfiles.ts';
import {
  computeLetterboxTransform,
  decodeYoloV8Output,
} from '../src/cv/yoloDetector.ts';
import {
  AnonymousVehicleTracker,
  BYTETRACK_BACKEND_PLACEHOLDER,
  estimateMovementFromHistory,
} from '../src/cv/tracker.ts';
import { TrafficVideoProcessor } from '../src/cv/videoPipeline.ts';
import type { FrameDetectorInterface } from '../src/cv/videoPipeline.ts';
import type {
  CameraCalibration,
  CvFrameTelemetry,
  VehicleDetection,
  VirtualCountingLine,
} from '../src/cv/types.ts';
import { normalizeCountingLine } from '../src/cv/calibrationStore.ts';
import {
  UNCONFIGURED_RTSP_ADAPTER,
  resolveCameraDisplayBadge,
} from '../src/cv/cameraSources.ts';
import { CameraTelemetryManager } from '../src/predictive/telemetryPipeline.ts';
import type { CameraTelemetryPacket } from '../src/predictive/types.ts';
import { BHOPAL_NETWORK } from '../src/traffic/bhopalNetwork.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import { MAX_GREEN_SECONDS, MIN_GREEN_SECONDS } from '../src/simulation/algorithms.ts';
import {
  buildAllFourWayIntelligence,
  buildFourWayJunctionIntelligence,
} from '../src/intelligence/fourWayIntelligence.ts';
import { runShadowModeScenarioComparison } from '../src/intelligence/twinScenarios.ts';
import {
  CV_INCIDENT_DISCLAIMER,
  VideoIncidentAnalyzer,
} from '../src/intelligence/incidentDetector.ts';
import { buildCopilotGroundingContext } from '../src/intelligence/copilotContext.ts';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${name}`);
    console.error(err);
  }
}

function makeDet(
  cls: VehicleDetection['vehicleClass'],
  cx: number,
  cy: number,
  w = 40,
  h = 28,
  conf = 0.85,
  rawLabel?: VehicleDetection['rawLabel'],
): VehicleDetection {
  return {
    classId: cls === 'car' ? 2 : cls === 'bus' ? 5 : cls === 'truck' ? 7 : cls === 'motorcycle' ? 3 : 1,
    vehicleClass: cls,
    rawLabel,
    confidence: conf,
    bbox: { x: cx - w / 2, y: cy - h / 2, width: w, height: h },
    centroid: { x: cx, y: cy },
  };
}

const dummyFrame = { data: new Uint8ClampedArray(640 * 360 * 4), width: 640, height: 360 };
const dummyCal: CameraCalibration = {
  enabled: true,
  referenceMeters: 12,
  referencePixels: 180,
};

async function main() {
  console.log('=== UrbanFlow CV & Four-Way Adaptive Intelligence Verification ===\n');

  // 1. Model class profile mapping
  await runTest('Model profiles honestly distinguish COCO-80 vs custom Indian template', () => {
    const coco = getModelClassProfile('coco80_yolov8n');
    const custom = getModelClassProfile('indian_traffic_custom');

    assert.equal(coco.supportsAutoRickshaw, false, 'COCO-80 must not claim auto-rickshaw support');
    assert.equal(coco.classIdMap[0], undefined, 'COCO-80 must exclude class 0 (person)');
    assert.equal(coco.classIdMap[2], 'car');
    assert.equal(custom.supportsAutoRickshaw, true);
    assert.equal(custom.requiresCustomWeightsUpload, true);
    assert.equal(custom.classIdMap[5], 'auto_rickshaw');
    assert.equal(custom.classIdMap[6], 'e_rickshaw');
    assert.equal(toCoreVehicleClass('auto_rickshaw'), 'car');
    assert.equal(toCoreVehicleClass('e_rickshaw'), 'car');

    assert.equal(validateModelProfileCompatibility(coco, 6).compatible, false);
    assert.equal(validateModelProfileCompatibility(custom, 7).compatible, true);

    // Decode synthetic channels-first [1, 11, 12] custom Indian tensor containing an auto_rickshaw (class 5)
    const numAttrs = 4 + 7;
    const numBoxes = 12;
    const tensor = new Float32Array(numAttrs * numBoxes);
    // Box 0: center (320, 320), size (80, 60), class 5 (auto_rickshaw) score 0.91
    tensor[0 * numBoxes + 0] = 320;
    tensor[1 * numBoxes + 0] = 320;
    tensor[2 * numBoxes + 0] = 80;
    tensor[3 * numBoxes + 0] = 60;
    tensor[(4 + 5) * numBoxes + 0] = 0.91;

    const transform = computeLetterboxTransform(640, 360, 640);
    const decoded = decodeYoloV8Output({
      outputData: tensor,
      dims: [1, numAttrs, numBoxes],
      transform,
      confidenceThreshold: 0.4,
      classProfile: custom,
    });
    assert.equal(decoded.length, 1);
    assert.equal(decoded[0].vehicleClass, 'car');
    assert.equal(decoded[0].rawLabel, 'auto_rickshaw');
  });

  // 2. Tracker lifecycle, rolling confidence, movement estimation, ByteTrack placeholder
  await runTest('AnonymousVehicleTracker lifecycle, rolling confidence, and ByteTrack interface', () => {
    assert.equal(BYTETRACK_BACKEND_PLACEHOLDER.implementedInBrowser, false);
    assert.equal(BYTETRACK_BACKEND_PLACEHOLDER.requiresBackendWorker, true);
    assert.ok(BYTETRACK_BACKEND_PLACEHOLDER.describe().includes('ByteTrack'));

    const tracker = new AnonymousVehicleTracker();
    const calEval = { valid: false, metersPerPixel: null, reason: 'uncalibrated' };

    const t1 = tracker.update({
      detections: [makeDet('car', 100, 180, 40, 26, 0.8, 'auto_rickshaw')],
      frameWidth: 640,
      frameHeight: 360,
      timestampSec: 0,
      calibration: calEval,
    });
    assert.equal(t1[0].trackState, 'tentative');
    assert.equal(t1[0].rawLabel, 'auto_rickshaw');

    const t2 = tracker.update({
      detections: [makeDet('car', 125, 180, 40, 26, 0.9, 'auto_rickshaw')],
      frameWidth: 640,
      frameHeight: 360,
      timestampSec: 0.5,
      calibration: calEval,
    });
    assert.equal(t2[0].trackState, 'confirmed');
    assert.ok(t2[0].trackConfidence !== undefined && Math.abs(t2[0].trackConfidence - 0.85) < 0.01);

    // Occluded when detection disappears briefly
    const t3 = tracker.update({
      detections: [],
      frameWidth: 640,
      frameHeight: 360,
      timestampSec: 1.0,
      calibration: calEval,
    });
    assert.equal(t3.length, 1);
    assert.equal(t3[0].trackState, 'occluded');

    // Movement classification geometry checks
    const straightHist = [
      { x: 0, y: 100, timestampSec: 0 },
      { x: 30, y: 100, timestampSec: 0.2 },
      { x: 60, y: 100, timestampSec: 0.4 },
      { x: 90, y: 100, timestampSec: 0.6 },
      { x: 120, y: 100, timestampSec: 0.8 },
    ];
    assert.equal(estimateMovementFromHistory(straightHist), 'straight');

    const rightTurnHist = [
      { x: 100, y: 100, timestampSec: 0 },
      { x: 100, y: 80, timestampSec: 0.2 },
      { x: 100, y: 60, timestampSec: 0.4 },
      { x: 130, y: 60, timestampSec: 0.6 },
      { x: 160, y: 60, timestampSec: 0.8 },
    ];
    assert.equal(estimateMovementFromHistory(rightTurnHist), 'right_turn');

    const leftTurnHist = [
      { x: 100, y: 100, timestampSec: 0 },
      { x: 100, y: 80, timestampSec: 0.2 },
      { x: 100, y: 60, timestampSec: 0.4 },
      { x: 70, y: 60, timestampSec: 0.6 },
      { x: 40, y: 60, timestampSec: 0.8 },
    ];
    assert.equal(estimateMovementFromHistory(leftTurnHist), 'left_turn');

    const uTurnHist = [
      { x: 100, y: 100, timestampSec: 0 },
      { x: 100, y: 70, timestampSec: 0.2 },
      { x: 100, y: 40, timestampSec: 0.4 },
      { x: 100, y: 70, timestampSec: 0.6 },
      { x: 100, y: 100, timestampSec: 0.8 },
    ];
    assert.equal(estimateMovementFromHistory(uTurnHist), 'u_turn');
  });

  // 3. End-to-end CV processor -> crossing -> duplicate prevention -> directionClassCounts & movementCounts
  await runTest('TrafficVideoProcessor tracks crossings without duplicates and builds N/S/E/W x class matrix', async () => {
    const line: VirtualCountingLine = normalizeCountingLine({
      id: 'north-line',
      label: 'North Entry Line',
      x1: 0.1,
      y1: 0.5,
      x2: 0.9,
      y2: 0.5,
      positiveDirection: 'N',
      negativeDirection: 'S',
    });

    const framesDetections: VehicleDetection[][] = [
      [makeDet('bus', 320, 90, 60, 40, 0.9)],
      [makeDet('bus', 320, 115, 60, 40, 0.9)],
      [makeDet('bus', 320, 140, 60, 40, 0.9)],
      [makeDet('bus', 320, 165, 60, 40, 0.9)],
      [makeDet('bus', 320, 200, 60, 40, 0.9)], // crosses y=180 on 5th observation -> movement='straight'
      [makeDet('bus', 320, 225, 60, 40, 0.9)], // stays past line -> must NOT double-count
      [makeDet('bus', 320, 250, 60, 40, 0.9)],
    ];

    let idx = 0;
    const mockDetector: FrameDetectorInterface = {
      detectFrame: async () => ({
        detections: framesDetections[idx++] ?? [],
        inferenceMs: 12,
      }),
    };

    const processor = new TrafficVideoProcessor();
    for (let f = 0; f < framesDetections.length; f++) {
      await processor.processFrame({
        detector: mockDetector,
        frame: dummyFrame,
        videoTimestampSec: f * 0.4,
        countingLines: [line],
        calibration: dummyCal,
      });
    }

    const stats = processor.getAggregateStats();
    assert.equal(stats.totalCrossings, 1, 'Vehicle crossing the line must be counted exactly once');
    assert.equal(stats.directionCounts.S, 1);
    assert.equal(stats.directionClassCounts.S.bus, 1);
    assert.equal(stats.classCounts.bus, 1);
    assert.equal(stats.movementCounts.straight, 1);
  });

  // 4. Calibration line clamping
  await runTest('normalizeCountingLine strictly clamps coordinates to [0, 1]', () => {
    const out = normalizeCountingLine({
      id: 'clamp-test',
      label: 'Out of bounds',
      x1: -0.4,
      y1: 1.7,
      x2: Number.NaN,
      y2: 0.456789,
      positiveDirection: 'E',
      negativeDirection: 'W',
    });
    assert.equal(out.x1, 0);
    assert.equal(out.y1, 1);
    assert.equal(out.x2, 0.5);
    assert.equal(out.y2, 0.4568);
  });

  // 5. Honest camera source badges & unconfigured RTSP adapter
  await runTest('Camera source badges never claim LIVE CAMERA for uploaded video or simulation', () => {
    assert.equal(UNCONFIGURED_RTSP_ADAPTER.configured, false);
    assert.equal(UNCONFIGURED_RTSP_ADAPTER.getStatus().connected, false);
    assert.equal(UNCONFIGURED_RTSP_ADAPTER.getStatus().status, 'unconfigured');

    assert.equal(
      resolveCameraDisplayBadge({
        sourceKind: 'uploaded_video',
        connectionStatus: 'connected',
        telemetryAgeSec: 2,
      }),
      'UPLOADED VIDEO',
    );
    assert.equal(
      resolveCameraDisplayBadge({
        sourceKind: 'simulation_only',
        connectionStatus: 'connected',
        telemetryAgeSec: 0,
      }),
      'SIMULATION',
    );
    assert.equal(
      resolveCameraDisplayBadge({
        sourceKind: 'browser_webcam',
        connectionStatus: 'connected',
        telemetryAgeSec: 1,
      }),
      'LIVE CAMERA',
    );
    assert.equal(
      resolveCameraDisplayBadge({
        sourceKind: 'browser_webcam',
        connectionStatus: 'connected',
        telemetryAgeSec: 25,
      }),
      'STALE DATA',
    );
    assert.equal(
      resolveCameraDisplayBadge({
        sourceKind: 'browser_webcam',
        connectionStatus: 'error',
        telemetryAgeSec: 1,
      }),
      'CAMERA DISCONNECTED',
    );
  });

  // 6. CameraTelemetryManager validation, stale fallback, and end-to-end 4-way intelligence
  await runTest('Telemetry validation, stale fallback, and four-way safety-bounded signal recommendations', () => {
    const manager = new CameraTelemetryManager(10);
    const now = Date.now();
    const packet: CameraTelemetryPacket = {
      cameraId: 'cam-mp-north',
      intersectionId: 'mp-nagar',
      approachDirection: 'N',
      sequenceNumber: 1,
      sourceModel: 'yolov8n-coco80',
      videoFileName: 'mp_nagar_test.mp4',
      processingStatus: 'active',
      directionCounts: { N: 12, S: 4, E: 3, W: 2 },
      flowVehPerHr: 420,
      totalCrossings: 21,
      estimatedQueueCount: 7,
      activeVehicleCount: 9,
      congestionLevel: 'moderate',
      meanConfidence: 0.82,
      calibrated: true,
      calibratedAvgSpeedKmh: 24.5,
      measuredAtIso: new Date(now).toISOString(),
      dataSource: 'REAL_CV_INFERENCE',
    };

    const accepted = manager.ingest(packet, now);
    assert.equal(accepted.accepted, true);
    assert.equal(accepted.appliedToControl, true);

    const badNode = manager.ingest({ ...packet, intersectionId: 'mumbai-invalid' }, now + 1000);
    assert.equal(badNode.accepted, false);
    assert.equal(badNode.reason, 'INVALID_INTERSECTION');

    // Feed into simulation engine and verify four-way intelligence + stale fallback
    const engine = new UrbanFlowSimulationEngine(4242);
    engine.ingestCameraTelemetry(packet);
    engine.step(3);
    const snap = engine.getSnapshot();

    const fourWay = buildFourWayJunctionIntelligence({
      network: BHOPAL_NETWORK,
      snapshot: snap,
      intersectionId: 'mp-nagar',
      customApproachNames: { N: 'DB Mall Entry', S: 'Board Office Side' },
      cvDirectionClassCounts: {
        N: { car: 6, motorcycle: 4, bus: 1, truck: 1, bicycle: 0 },
        S: { car: 2, motorcycle: 2, bus: 0, truck: 0, bicycle: 0 },
        E: { car: 2, motorcycle: 1, bus: 0, truck: 0, bicycle: 0 },
        W: { car: 1, motorcycle: 1, bus: 0, truck: 0, bicycle: 0 },
      },
    });
    assert.ok(fourWay);
    assert.equal(fourWay.approaches.N.label, 'DB Mall Entry');
    assert.equal(fourWay.approaches.N.classDistribution.bus, 1);
    assert.ok(fourWay.recommendation.recommendedGreenSec >= MIN_GREEN_SECONDS);
    assert.ok(fourWay.recommendation.recommendedGreenSec <= MAX_GREEN_SECONDS);
    assert.equal(fourWay.recommendation.clearanceConstraints, 'YELLOW 3s + ALL_RED 2s');
    assert.equal(fourWay.recommendation.safetyLock, 'SAFETY_BLOCK_ENFORCED');

    // Check honest experimental heuristic label
    engine.setControlMode('drl_experimental');
    engine.step(1);
    const expFourWay = buildFourWayJunctionIntelligence({
      network: BHOPAL_NETWORK,
      snapshot: engine.getSnapshot(),
      intersectionId: 'mp-nagar',
    });
    assert.ok(expFourWay?.recommendation.controlModeNote.includes('NOT trained RL'));

    // Verify all 14 intersections return valid 4-way intelligence
    const all = buildAllFourWayIntelligence(BHOPAL_NETWORK, engine.getSnapshot());
    assert.equal(all.length, BHOPAL_NETWORK.intersections.length);
  });

  // 7. Signal safety clearance invariant (YELLOW 3s + ALL_RED 2s)
  await runTest('Simulation preserves YELLOW 3s + ALL_RED 2s clearance transition invariant', () => {
    const engine = new UrbanFlowSimulationEngine(777);
    engine.setControlMode('adaptive');
    let sawYellow = false;
    let sawAllRed = false;
    let yellowTicks = 0;
    let allRedTicks = 0;

    for (let i = 0; i < 80; i++) {
      engine.step(1);
      const mp = engine.getSnapshot().signals['mp-nagar'];
      if (mp.phase === 'YELLOW') {
        sawYellow = true;
        yellowTicks += 1;
      } else if (mp.phase === 'ALL_RED') {
        sawAllRed = true;
        allRedTicks += 1;
      }
    }
    assert.ok(sawYellow && yellowTicks >= 3, 'Expected >= 3s YELLOW clearance phase');
    assert.ok(sawAllRed && allRedTicks >= 2, 'Expected >= 2s ALL_RED clearance phase');
  });

  // 8. Digital Twin metric fix (no inverted negative travel time delta under high demand)
  await runTest('Digital Twin high_demand and peak_hour show non-inverted travel-time deltas and fixed baseline', () => {
    const report = runShadowModeScenarioComparison({
      seed: 202612,
      steps: 30,
      strategyMode: 'coordinated',
    });
    assert.equal(report.scenarios.length, 5);
    assert.ok(report.metricMethodologyNote.includes('2.2 km'));

    const normal = report.scenarios.find((s) => s.key === 'normal')!;
    const highDemand = report.scenarios.find((s) => s.key === 'high_demand')!;
    const peakHour = report.scenarios.find((s) => s.key === 'peak_hour')!;

    assert.ok(highDemand.avgSpeedKmh <= normal.avgSpeedKmh + 0.1, 'High demand should not run faster than normal');
    assert.ok(
      highDemand.travelTimeDeltaPctVsBaseline >= 0,
      `Expected non-negative travelTimeDeltaPctVsBaseline for high_demand, got ${highDemand.travelTimeDeltaPctVsBaseline}`,
    );
    assert.ok(
      peakHour.travelTimeDeltaPctVsBaseline >= highDemand.travelTimeDeltaPctVsBaseline - 0.5,
      `Expected peak_hour delta (${peakHour.travelTimeDeltaPctVsBaseline}) >= high_demand (${highDemand.travelTimeDeltaPctVsBaseline})`,
    );
    assert.ok(typeof normal.baselineFixedAvgWaitSec === 'number');
    assert.ok(typeof normal.throughputPerMin === 'number');
    assert.ok(normal.approachWaitingDemand.N >= 0 && normal.approachWaitingDemand.E >= 0);
  });

  // 9. Enriched CV incident heuristics (evidence, recommendedAction, honest non-crash disclaimer)
  await runTest('VideoIncidentAnalyzer emits enriched evidence and recommendedAction without claiming crash detection', () => {
    const analyzer = new VideoIncidentAnalyzer();
    const emitted: ReturnType<VideoIncidentAnalyzer['ingestFrame']> = [];

    for (let i = 1; i <= 18; i++) {
      const detCount = i <= 6 ? 2 : 11;
      const tracks = Array.from({ length: detCount }, (_, idx) => ({
        trackId: `TRK-${idx}`,
        numericId: idx + 1,
        vehicleClass: 'car' as const,
        confidence: 0.85,
        bbox: { x: 100 + idx * 15, y: 180, width: 32, height: 22 },
        centroid: { x: 116 + idx * 15, y: 191 },
        history: [{ x: 116 + idx * 15, y: 191, timestampSec: i * 0.5 }],
        vxPxPerSec: 0,
        vyPxPerSec: 0,
        direction: 'STATIONARY' as const,
        estimatedSpeedKmh: 2,
        ageFrames: i,
        missedFrames: 0,
        stationaryFrames: i,
        isQueued: i > 6,
        crossedLineIds: [],
      }));
      const frame: CvFrameTelemetry = {
        frameIndex: i,
        videoTimestampSec: i * 0.5,
        measuredAtIso: new Date().toISOString(),
        inferenceMs: 1400,
        processingFps: 0.7,
        detections: tracks.map((t) => ({
          classId: 2,
          vehicleClass: t.vehicleClass,
          confidence: t.confidence,
          bbox: t.bbox,
          centroid: t.centroid,
        })),
        activeTracks: tracks,
        newCrossings: [],
        totalCrossings: 0,
        directionCounts: { N: 0, S: 0, E: 0, W: 0 },
        classCounts: { car: 0, motorcycle: 0, bus: 0, truck: 0, bicycle: 0 },
        estimatedQueueCount: i <= 6 ? 1 : 10,
        congestionLevel: i <= 6 ? 'free' : 'gridlock',
        calibratedAvgSpeedKmh: 2,
        calibrationStatus: { valid: true, metersPerPixel: 0.05, reason: 'test' },
        flowVehPerHr: 0,
        meanConfidence: 0.85,
        queueLimitationNote: 'monocular proxy',
      };
      emitted.push(
        ...analyzer.ingestFrame({
          frame,
          intersectionId: 'mp-nagar',
          intersectionName: 'MP Nagar Square',
          cameraId: 'cam-mp-1',
          approachDirection: 'N',
        }),
      );
    }

    const types = new Set(emitted.map((a) => a.type));
    assert.ok(types.has('sudden_density_increase'), 'Expected sudden_density_increase alert');
    assert.ok(types.has('unusual_buildup'), 'Expected unusual_buildup alert');
    assert.ok(types.has('abnormal_queue_growth'), 'Expected abnormal_queue_growth alert');
    assert.ok(types.has('possible_spillback'), 'Expected possible_spillback alert');
    assert.ok(types.has('potential_blockage'), 'Expected potential_blockage alert');
    assert.ok(types.has('camera_feed_degraded'), 'Expected camera_feed_degraded alert');

    for (const alert of emitted) {
      assert.ok(alert.evidence && alert.evidence.length > 5);
      assert.ok(alert.recommendedAction && alert.recommendedAction.length > 5);
      assert.equal(alert.dataSource, 'UPLOADED_VIDEO_CV');
      if (alert.type !== 'camera_feed_degraded') {
        assert.equal(alert.disclaimer, CV_INCIDENT_DISCLAIMER);
      }
    }
  });

  // 10. Copilot grounding context includes 4-way demand + camera health
  await runTest('buildCopilotGroundingContext includes fourWayTopJunctions and cameraTelemetryHealth', () => {
    const engine = new UrbanFlowSimulationEngine(101);
    engine.step(6);
    const ctx = buildCopilotGroundingContext({
      network: BHOPAL_NETWORK,
      snapshot: engine.getSnapshot(),
    });
    assert.equal(ctx.safetyLock, 'SAFETY_BLOCK_ENFORCED');
    assert.equal(ctx.fourWayTopJunctions.length, 5);
    assert.ok(['N', 'S', 'E', 'W'].includes(ctx.fourWayTopJunctions[0].recommendedApproach));
    assert.equal(ctx.cameraTelemetryHealth.rtspMunicipalCctv, 'UNCONFIGURED_NOT_CONNECTED');
  });

  // 11. Live HTTP checks against port 3000
  const baseUrl = 'http://127.0.0.1:3000';
  await runTest('Live GET /api/intelligence/four-way returns all 14 junctions and safety lock', async () => {
    const res = await fetch(`${baseUrl}/api/intelligence/four-way`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { junctions: Array<{ intersectionId: string; recommendation: { safetyLock: string } }> };
    assert.equal(body.junctions.length, 14);
    assert.equal(body.junctions[0].recommendation.safetyLock, 'SAFETY_BLOCK_ENFORCED');
  });

  await runTest('Live GET /api/intelligence/four-way?intersectionId=mp-nagar works and invalid ID returns 400/404', async () => {
    const okRes = await fetch(`${baseUrl}/api/intelligence/four-way?intersectionId=mp-nagar`);
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as {
      intersection: { intersectionId: string; approaches: Record<string, unknown> };
      safetyLock: string;
    };
    assert.equal(okBody.intersection.intersectionId, 'mp-nagar');
    assert.equal(okBody.safetyLock, 'SAFETY_BLOCK_ENFORCED');
    assert.ok(
      okBody.intersection.approaches.N &&
        okBody.intersection.approaches.S &&
        okBody.intersection.approaches.E &&
        okBody.intersection.approaches.W,
    );

    const badRes = await fetch(`${baseUrl}/api/intelligence/four-way?intersectionId=nonexistent-city`);
    assert.ok(badRes.status === 400 || badRes.status === 404, `Expected 400/404, got ${badRes.status}`);
  });

  await runTest('Live GET /api/intelligence/cameras/status honestly reports RTSP unconfigured', async () => {
    const res = await fetch(`${baseUrl}/api/intelligence/cameras/status`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      supportedSources: {
        uploadedVideo: boolean;
        browserWebcamPermissionBased: boolean;
        rtspCctv: boolean;
        municipalCctvConnected: boolean;
      };
      rtspAdapter: { status: string; connected: boolean };
    };
    assert.equal(body.supportedSources.uploadedVideo, true);
    assert.equal(body.supportedSources.browserWebcamPermissionBased, true);
    assert.equal(body.supportedSources.rtspCctv, false);
    assert.equal(body.supportedSources.municipalCctvConnected, false);
    assert.equal(body.rtspAdapter.connected, false);
    assert.equal(body.rtspAdapter.status, 'unconfigured');
  });

  await runTest('Live POST /api/intelligence/twin-scenarios returns consistent non-inverted travel-time deltas', async () => {
    const res = await fetch(`${baseUrl}/api/intelligence/twin-scenarios`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ seed: 202612, steps: 30, strategyMode: 'coordinated' }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      scenarios: Array<{ key: string; travelTimeDeltaPctVsBaseline: number }>;
      metricMethodologyNote: string;
    };
    assert.equal(body.scenarios.length, 5);
    assert.ok(body.metricMethodologyNote.includes('2.2 km'));
    const highDemand = body.scenarios.find((s) => s.key === 'high_demand')!;
    assert.ok(highDemand.travelTimeDeltaPctVsBaseline >= 0);
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
