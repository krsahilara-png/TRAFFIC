import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { TrafficVideoProcessor } from '../src/cv/videoPipeline.ts';
import type { FrameDetectorInterface } from '../src/cv/videoPipeline.ts';
import type {
  CameraCalibration,
  VehicleDetection,
  VirtualCountingLine,
} from '../src/cv/types.ts';
import { normalizeCountingLine } from '../src/cv/calibrationStore.ts';
import {
  buildDemoSessionReport,
  formatDemoReportText,
} from '../src/cv/demoReport.ts';
import { computePipelineStages } from '../src/components/intelligence/CvPipelineStatusPanel.tsx';
import { buildFourWayJunctionIntelligence } from '../src/intelligence/fourWayIntelligence.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import { MAX_GREEN_SECONDS, MIN_GREEN_SECONDS } from '../src/simulation/algorithms.ts';
import { BHOPAL_NETWORK } from '../src/traffic/bhopalNetwork.ts';
import type { CameraTelemetryPacket } from '../src/predictive/types.ts';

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
  conf = 0.86,
): VehicleDetection {
  return {
    classId: cls === 'car' ? 2 : cls === 'bus' ? 5 : cls === 'truck' ? 7 : cls === 'motorcycle' ? 3 : 1,
    vehicleClass: cls,
    confidence: conf,
    bbox: { x: cx - 22, y: cy - 14, width: 44, height: 28 },
    centroid: { x: cx, y: cy },
  };
}

const frameBuf = { data: new Uint8ClampedArray(640 * 360 * 4), width: 640, height: 360 };
const uncalibrated: CameraCalibration = {
  enabled: false,
  referenceMeters: 10,
  referencePixels: 200,
};

async function main() {
  console.log('=== Phase 18: Real Video ML Demo & End-to-End Verification ===\n');

  // 1. Pipeline observability never claims completed before execution
  await runTest('computePipelineStages marks unexecuted stages as pending, never completed', () => {
    const idleStages = computePipelineStages({
      videoMeta: null,
      videoError: null,
      modelStatus: 'idle',
      modelError: null,
      processingStatus: 'idle',
      processingError: null,
      telemetry: null,
      totalDetections: 0,
      lastFrameAtIso: null,
      telemetrySyncState: 'idle',
      lastTelemetrySeq: null,
      lastTelemetryAtIso: null,
      lastTelemetryMessage: null,
      lastTelemetryError: null,
      fourWayIntel: null,
    });
    assert.equal(idleStages.length, 7);
    assert.ok(idleStages.every((s) => s.status === 'pending'), 'All idle stages must be pending');

    const failStages = computePipelineStages({
      videoMeta: null,
      videoError: 'Unsupported codec',
      modelStatus: 'error',
      modelError: 'WASM init failed',
      processingStatus: 'error',
      processingError: 'Decode failed',
      telemetry: null,
      totalDetections: 0,
      lastFrameAtIso: null,
      telemetrySyncState: 'error',
      lastTelemetrySeq: 1,
      lastTelemetryAtIso: new Date().toISOString(),
      lastTelemetryMessage: null,
      lastTelemetryError: 'HTTP 422',
      fourWayIntel: null,
    });
    assert.equal(failStages.find((s) => s.id === 'video_uploaded')?.status, 'failed');
    assert.equal(failStages.find((s) => s.id === 'inference')?.status, 'failed');
    assert.equal(failStages.find((s) => s.id === 'telemetry')?.status, 'failed');
  });

  // 2. Processor tracks cumulative totalDetections, crossings, and suppresses uncalibrated speed
  await runTest('TrafficVideoProcessor accumulates totalDetections & suppresses speed when uncalibrated', async () => {
    const line: VirtualCountingLine = normalizeCountingLine({
      id: 'demo-line',
      label: 'North Demo Line',
      x1: 0.1,
      y1: 0.5,
      x2: 0.9,
      y2: 0.5,
      positiveDirection: 'N',
      negativeDirection: 'S',
    });

    const seq: VehicleDetection[][] = [
      [makeDet('car', 240, 220), makeDet('motorcycle', 420, 240)],
      [makeDet('car', 240, 195), makeDet('motorcycle', 420, 215)],
      [makeDet('car', 240, 160), makeDet('motorcycle', 420, 185)], // car crosses N
      [makeDet('car', 240, 130), makeDet('motorcycle', 420, 155)], // moto crosses N; car NOT double-counted
    ];
    let i = 0;
    const mockDetector: FrameDetectorInterface = {
      detectFrame: async () => ({ detections: seq[i++] ?? [], inferenceMs: 18 }),
    };

    const proc = new TrafficVideoProcessor();
    let lastFrame;
    for (let f = 0; f < seq.length; f++) {
      lastFrame = await proc.processFrame({
        detector: mockDetector,
        frame: frameBuf,
        videoTimestampSec: f * 0.5,
        countingLines: [line],
        calibration: uncalibrated,
      });
    }

    const agg = proc.getAggregateStats();
    assert.equal(agg.processedFrames, 4);
    assert.equal(agg.totalDetections, 8, 'Expected 2 detections * 4 frames = 8 totalDetections');
    assert.equal(agg.totalCrossings, 2, 'Expected 1 car + 1 motorcycle crossing');
    assert.equal(agg.directionCounts.N, 2);
    assert.equal(agg.directionClassCounts.N.car, 1);
    assert.equal(agg.directionClassCounts.N.motorcycle, 1);
    assert.equal(lastFrame!.calibratedAvgSpeedKmh, null, 'Uncalibrated feed must keep speed null');
  });

  // 3. Different directional demand levels shift four-way priority approach & green time within [15, 55]
  await runTest('Directional CV demand shifts four-way signal priority within safe bounds', () => {
    const now = Date.now();
    const northHeavyEngine = new UrbanFlowSimulationEngine(9001);
    northHeavyEngine.ingestCameraTelemetry({
      cameraId: 'CAM-DEMO-N',
      intersectionId: 'mp-nagar',
      approachDirection: 'N',
      sequenceNumber: 1,
      sourceModel: 'yolov8n-coco80',
      videoFileName: 'north_surge.mp4',
      processingStatus: 'active',
      directionCounts: { N: 42, S: 3, E: 2, W: 1 },
      flowVehPerHr: 1200,
      totalCrossings: 48,
      estimatedQueueCount: 11,
      activeVehicleCount: 14,
      congestionLevel: 'gridlock',
      meanConfidence: 0.88,
      calibrated: false,
      calibratedAvgSpeedKmh: null,
      measuredAtIso: new Date(now).toISOString(),
      dataSource: 'REAL_CV_INFERENCE',
    });
    northHeavyEngine.step(2);
    const northIntel = buildFourWayJunctionIntelligence({
      network: BHOPAL_NETWORK,
      snapshot: northHeavyEngine.getSnapshot(),
      intersectionId: 'mp-nagar',
    })!;
    assert.equal(northIntel.hasActiveCvTelemetry, true);
    assert.equal(northIntel.recommendation.recommendedApproach, 'N');
    assert.ok(northIntel.recommendation.recommendedGreenSec >= MIN_GREEN_SECONDS);
    assert.ok(northIntel.recommendation.recommendedGreenSec <= MAX_GREEN_SECONDS);
    assert.equal(northIntel.recommendation.safetyLock, 'SAFETY_BLOCK_ENFORCED');
    assert.equal(northIntel.recommendation.clearanceConstraints, 'YELLOW 3s + ALL_RED 2s');

    const eastHeavyEngine = new UrbanFlowSimulationEngine(9001);
    eastHeavyEngine.ingestCameraTelemetry({
      cameraId: 'CAM-DEMO-E',
      intersectionId: 'mp-nagar',
      approachDirection: 'E',
      sequenceNumber: 1,
      sourceModel: 'yolov8n-coco80',
      videoFileName: 'east_surge.mp4',
      processingStatus: 'active',
      directionCounts: { N: 2, S: 1, E: 44, W: 4 },
      flowVehPerHr: 1260,
      totalCrossings: 51,
      estimatedQueueCount: 10,
      activeVehicleCount: 13,
      congestionLevel: 'heavy',
      meanConfidence: 0.86,
      calibrated: false,
      calibratedAvgSpeedKmh: null,
      measuredAtIso: new Date(now).toISOString(),
      dataSource: 'REAL_CV_INFERENCE',
    });
    eastHeavyEngine.step(2);
    const eastIntel = buildFourWayJunctionIntelligence({
      network: BHOPAL_NETWORK,
      snapshot: eastHeavyEngine.getSnapshot(),
      intersectionId: 'mp-nagar',
    })!;
    assert.equal(eastIntel.recommendation.recommendedApproach, 'E');
    assert.equal(eastIntel.recommendation.recommendedAxis, 'EW');
    assert.ok(eastIntel.approaches.E.demandScore > eastIntel.approaches.N.demandScore);
  });

  // 4. Stale, disconnected, low-confidence, and simulation fallback checks
  await runTest('Stale, low-confidence, and disconnected telemetry safely fall back to SIMULATION', () => {
    const engine = new UrbanFlowSimulationEngine(5150);
    const now = Date.now();
    const base: CameraTelemetryPacket = {
      cameraId: 'CAM-TEST-FALLBACK',
      intersectionId: 'board-office',
      approachDirection: 'N',
      sequenceNumber: 10,
      sourceModel: 'yolov8n-coco80',
      videoFileName: 'sample.mp4',
      processingStatus: 'active',
      directionCounts: { N: 12, S: 2, E: 1, W: 1 },
      flowVehPerHr: 400,
      totalCrossings: 16,
      estimatedQueueCount: 5,
      activeVehicleCount: 7,
      congestionLevel: 'moderate',
      meanConfidence: 0.8,
      calibrated: false,
      calibratedAvgSpeedKmh: null,
      measuredAtIso: new Date(now).toISOString(),
      dataSource: 'REAL_CV_INFERENCE',
    };

    const ok = engine.ingestCameraTelemetry(base);
    assert.equal(ok.appliedToControl, true);

    const lowConf = engine.ingestCameraTelemetry({
      ...base,
      sequenceNumber: 11,
      meanConfidence: 0.28,
      measuredAtIso: new Date(now + 1000).toISOString(),
    });
    assert.equal(lowConf.appliedToControl, false);
    assert.equal(lowConf.reason, 'LOW_CONFIDENCE');
    assert.equal(lowConf.activeSource, 'SIMULATION');

    const stale = engine.ingestCameraTelemetry({
      ...base,
      sequenceNumber: 12,
      measuredAtIso: new Date(now - 60_000).toISOString(),
    });
    assert.equal(stale.accepted, false);
    assert.equal(stale.reason, 'STALE_TELEMETRY');
    assert.equal(stale.activeSource, 'SIMULATION');

    const disc = engine.ingestCameraTelemetry({
      ...base,
      sequenceNumber: 13,
      processingStatus: 'disconnected',
      measuredAtIso: new Date(now + 2000).toISOString(),
    });
    assert.equal(disc.appliedToControl, false);
    assert.equal(disc.reason, 'CAMERA_ERROR_STATUS');
    assert.equal(disc.activeSource, 'SIMULATION');
  });

  // 5. Genuine Demo Session Report generation (JSON + TXT)
  await runTest('buildDemoSessionReport & formatDemoReportText preserve genuine provenance and errors', () => {
    const engine = new UrbanFlowSimulationEngine(404);
    engine.step(4);
    const intel = buildFourWayJunctionIntelligence({
      network: BHOPAL_NETWORK,
      snapshot: engine.getSnapshot(),
      intersectionId: 'mp-nagar',
    });

    const report = buildDemoSessionReport({
      sourceBadge: 'UPLOADED VIDEO',
      intersectionId: 'mp-nagar',
      intersectionName: 'MP Nagar Square',
      cameraId: 'CAM-MPN-01',
      assignedApproach: 'N',
      videoMeta: {
        fileName: 'bhopal_sample.mp4',
        mimeType: 'video/mp4',
        fileSizeBytes: 4200000,
        durationSeconds: 18.5,
        width: 1280,
        height: 720,
      },
      processingDurationSec: 9.4,
      aggregates: {
        processedFrames: 42,
        totalDetections: 188,
        avgProcessingFps: 4.5,
        meanConfidence: 0.79,
        totalCrossings: 14,
        maxQueueCount: 6,
        classCounts: { car: 8, motorcycle: 4, bus: 1, truck: 1, bicycle: 0 },
        directionCounts: { N: 9, S: 2, E: 2, W: 1 },
        directionClassCounts: {
          N: { car: 5, motorcycle: 3, bus: 1, truck: 0, bicycle: 0 },
          S: { car: 1, motorcycle: 1, bus: 0, truck: 0, bicycle: 0 },
          E: { car: 1, motorcycle: 0, bus: 0, truck: 1, bicycle: 0 },
          W: { car: 1, motorcycle: 0, bus: 0, truck: 0, bicycle: 0 },
        },
        movementCounts: { straight: 10, left_turn: 2, right_turn: 1, u_turn: 0, unknown: 1 },
      },
      model: {
        name: 'YOLOv8n COCO-80',
        profileId: 'coco80_yolov8n',
        executionProvider: 'wasm',
        supportsAutoRickshaw: false,
        limitations: ['Auto-rickshaws are not native COCO-80 classes.'],
      },
      calibrationEval: { valid: false, metersPerPixel: null, reason: 'Uncalibrated' },
      fourWayIntel: intel,
      recommendationHistory: [
        {
          id: 'r1',
          recordedAtIso: new Date().toISOString(),
          trigger: 'auto_stream',
          sequenceNumber: 2,
          intersectionId: 'mp-nagar',
          intersectionName: 'MP Nagar Square',
          cameraId: 'CAM-MPN-01',
          dataSource: 'REAL_CV_INFERENCE',
          appliedToControl: true,
          recommendedApproach: 'N',
          recommendedGreenSec: 34,
          demandComparison: { N: 12.1, S: 4.2, E: 3.8, W: 2.1 },
          reason: 'North leads demand',
          safetyLock: 'SAFETY_BLOCK_ENFORCED',
        },
      ],
      errors: [
        {
          timestampIso: new Date().toISOString(),
          stage: 'telemetry',
          message: 'Sample transient timeout',
        },
      ],
    });

    assert.equal(report.dataProvenance.municipalCctvConnected, false);
    assert.equal(report.dataProvenance.physicalSignalActuation, false);
    assert.equal(report.dataProvenance.sourceBadge, 'UPLOADED VIDEO');
    assert.equal(report.session.totalDetections, 188);
    assert.equal(report.session.totalCrossings, 14);
    assert.equal(report.recommendationHistory.length, 1);
    assert.equal(report.errors.length, 1);

    const txt = formatDemoReportText(report);
    assert.ok(txt.includes('Municipal CCTV Connected: NO'));
    assert.ok(txt.includes('Total Detections: 188'));
    assert.ok(txt.includes('bhopal_sample.mp4'));
    assert.ok(txt.includes('Sample transient timeout'));
  });

  // 6. Live HTTP end-to-end: /api/cv/telemetry (sandbox) -> four-way intelligence -> WebSocket /ws/traffic
  const baseUrl = 'http://127.0.0.1:3000';
  const sandboxId = `phase18-e2e-${Date.now()}`;

  await runTest('Live E2E: POST /api/cv/telemetry -> sandbox four-way recommendation -> WebSocket broadcast', async () => {
    // Open WebSocket subscribed to sandbox session with protocol 2.0-delta
    const wsMessageReceived = await new Promise<boolean>((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:3000/ws/traffic?cityId=bhopal&sandboxId=${sandboxId}&protocol=2.0-delta`,
      );
      const timer = setTimeout(() => {
        ws.close();
        resolve(false);
      }, 4500);
      ws.on('message', (data) => {
        try {
          const text = String(data);
          // Initial snapshot arrives before POST; wait for the post-ingestion broadcast containing totalCrossings=44
          if (text.includes('"totalCrossings":44') || text.includes('"CAM-P18-MPN"')) {
            clearTimeout(timer);
            ws.close();
            resolve(true);
          }
        } catch {
          // ignore
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      ws.on('open', async () => {
        const res = await fetch(`${baseUrl}/api/cv/telemetry`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-UrbanFlow-Sandbox-Id': sandboxId,
          },
          body: JSON.stringify({
            cameraId: 'CAM-P18-MPN',
            intersectionId: 'mp-nagar',
            approachDirection: 'N',
            sequenceNumber: 1,
            sourceModel: 'yolov8n-coco80',
            videoFileName: 'phase18_demo.mp4',
            processingStatus: 'active',
            directionCounts: { N: 36, S: 4, E: 2, W: 2 },
            flowVehPerHr: 1080,
            totalCrossings: 44,
            estimatedQueueCount: 9,
            activeVehicleCount: 12,
            congestionLevel: 'heavy',
            meanConfidence: 0.87,
            calibrated: false,
            calibratedAvgSpeedKmh: null,
            measuredAtIso: new Date().toISOString(),
            dataSource: 'REAL_CV_INFERENCE',
          }),
        });
        assert.equal(res.status, 200);
        const body = (await res.json()) as {
          ingestion: { accepted: boolean; appliedToControl: boolean; activeSource: string };
          snapshot: { signals: Record<string, { cvTelemetry?: { totalCrossings: number } }> };
        };
        assert.equal(body.ingestion.accepted, true);
        assert.equal(body.ingestion.appliedToControl, true);
        assert.equal(body.ingestion.activeSource, 'REAL_CV_INFERENCE');
        assert.equal(body.snapshot.signals['mp-nagar'].cvTelemetry?.totalCrossings, 44);
      });
    });
    assert.equal(wsMessageReceived, true, 'Expected WebSocket /ws/traffic update after sandbox CV telemetry');

    // Verify sandbox GET /api/intelligence/four-way reflects uploaded CV demand
    const fwRes = await fetch(`${baseUrl}/api/intelligence/four-way?intersectionId=mp-nagar`, {
      headers: { 'X-UrbanFlow-Sandbox-Id': sandboxId },
    });
    assert.equal(fwRes.status, 200);
    const fwBody = (await fwRes.json()) as {
      intersection: {
        hasActiveCvTelemetry: boolean;
        overallDataSource: string;
        recommendation: { recommendedApproach: string; safetyLock: string };
      };
    };
    assert.equal(fwBody.intersection.hasActiveCvTelemetry, true);
    assert.equal(fwBody.intersection.overallDataSource, 'MIXED');
    assert.equal(fwBody.intersection.recommendation.safetyLock, 'SAFETY_BLOCK_ENFORCED');
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
