/**
 * Module 4 — Computer Vision Traffic Intelligence Automated Test Suite
 *
 * Covers all 9 required test categories:
 *  1. Video loading & invalid file rejection (format, size, empty, duration, resolution)
 *  2. Frame extraction & letterbox RGBA -> NCHW tensor preprocessing
 *  3. Real YOLOv8n output tensor decoding, COCO vehicle filtering (excluding person), & NMS validation
 *  4. Anonymous tracking ID consistency across consecutive frames & retirement
 *  5. Virtual counting-line crossing detection (single-count guarantee & bidirectional)
 *  6. Direction classification (N / S / E / W / STATIONARY)
 *  7. Invalid or missing camera calibration (strict null speed) vs valid calibrated km/h
 *  8. Model loading & frame processing failure handling (no fabricated detections)
 *  9. Integration with existing intersection traffic metrics, HTTP validation, & Cloud SQL PostgreSQL ownership
 */

import 'dotenv/config';
import { eq, inArray } from 'drizzle-orm';
import {
  MAX_VIDEO_FILE_BYTES,
  evaluateCvPipelineReadiness,
  extractFrameFromVideo,
  validateVideoFile,
  validateVideoMetadata,
} from '../src/cv/videoValidator.ts';
import {
  OnnxYoloVehicleDetector,
  YOLO_INPUT_SIZE,
  computeLetterboxTransform,
  decodeYoloV8Output,
  preprocessRgbaToYoloTensor,
} from '../src/cv/yoloDetector.ts';
import {
  AnonymousVehicleTracker,
  classifyMovementDirection,
} from '../src/cv/tracker.ts';
import {
  DEFAULT_COUNTING_LINES,
  evaluateCameraCalibration,
  evaluateCountingLineCrossings,
} from '../src/cv/trafficMetrics.ts';
import { TrafficVideoProcessor } from '../src/cv/videoPipeline.ts';
import type { VehicleDetection, VirtualCountingLine } from '../src/cv/types.ts';
import {
  validateCvIntersectionTelemetryPayload,
  validateCvSessionSummaryPayload,
} from '../src/validation/schemas.ts';
import { db, pool } from '../src/db/index.ts';
import { cvAnalysisSessions, users } from '../src/db/schema.ts';
import {
  createCvAnalysisSession,
  deleteCvAnalysisSession,
  getOrCreateUser,
  listCvAnalysisSessions,
} from '../src/db/queries.ts';

const BASE_URL = 'http://127.0.0.1:3000';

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
  console.log('=== UrbanFlow Module 4 — Computer Vision Verification Suite ===\n');

  // ---------------------------------------------------------------------------
  // 1. Video Loading & Invalid File Rejection
  // ---------------------------------------------------------------------------
  await runCheck('1. Video loading & invalid file rejection (format, size, empty, duration, resolution)', () => {
    assert(
      validateVideoFile({ name: 'bhopal_mpnagar.mp4', type: 'video/mp4', sizeBytes: 12_500_000 }).ok,
      'Valid MP4 video should pass file validation',
    );
    assert(
      validateVideoFile({ name: 'traffic_clip.webm', type: 'video/webm', sizeBytes: 8_000_000 }).ok,
      'Valid WebM video should pass file validation',
    );

    const empty = validateVideoFile({ name: 'empty.mp4', type: 'video/mp4', sizeBytes: 0 });
    assert(!empty.ok && empty.code === 'EMPTY_FILE', 'Empty 0-byte file must be rejected');

    const tooBig = validateVideoFile({
      name: 'huge.mp4',
      type: 'video/mp4',
      sizeBytes: MAX_VIDEO_FILE_BYTES + 1024,
    });
    assert(!tooBig.ok && tooBig.code === 'FILE_TOO_LARGE', 'Oversized >250MB file must be rejected');

    const badMime = validateVideoFile({ name: 'fake.mp4', type: 'text/plain', sizeBytes: 4096 });
    assert(!badMime.ok && badMime.code === 'INVALID_FORMAT', 'Non-video MIME disguised as .mp4 must be rejected');

    const badExt = validateVideoFile({ name: 'document.pdf', type: 'application/pdf', sizeBytes: 4096 });
    assert(!badExt.ok && badExt.code === 'INVALID_FORMAT', 'PDF file must be rejected');

    assert(
      validateVideoMetadata({ durationSeconds: 45.2, width: 1280, height: 720 }).ok,
      'Valid 720p 45s metadata should pass',
    );

    const tooShort = validateVideoMetadata({ durationSeconds: 0.1, width: 1280, height: 720 });
    assert(!tooShort.ok && tooShort.code === 'INVALID_DURATION', 'Duration < 0.5s must be rejected');

    const tooLong = validateVideoMetadata({ durationSeconds: 3600, width: 1280, height: 720 });
    assert(!tooLong.ok && tooLong.code === 'INVALID_DURATION', 'Duration > 1800s must be rejected');

    const tinyRes = validateVideoMetadata({ durationSeconds: 30, width: 100, height: 80 });
    assert(!tinyRes.ok && tinyRes.code === 'INVALID_RESOLUTION', 'Resolution < 160x120 must be rejected');

    // Verify Start Real Detection gating across model/video/decoding transitions
    const gNoVideo = evaluateCvPipelineReadiness({
      hasVideoUrl: false,
      videoMeta: null,
      modelStatus: 'ready',
      processingStatus: 'idle',
    });
    assert(!gNoVideo.canStartDetection && !gNoVideo.videoReady, 'Button must stay disabled without video');

    const gValidating = evaluateCvPipelineReadiness({
      hasVideoUrl: true,
      videoMeta: { fileName: 'clip.mp4', mimeType: 'video/mp4', fileSizeBytes: 1024, durationSeconds: 0, width: 0, height: 0 },
      modelStatus: 'ready',
      processingStatus: 'validating',
    });
    assert(!gValidating.canStartDetection, 'Button must stay disabled before loadedmetadata resolves dimensions');

    const gModelLoading = evaluateCvPipelineReadiness({
      hasVideoUrl: true,
      videoMeta: { fileName: 'clip.mp4', mimeType: 'video/mp4', fileSizeBytes: 500000, durationSeconds: 10, width: 640, height: 360 },
      modelStatus: 'loading',
      processingStatus: 'ready',
    });
    assert(!gModelLoading.canStartDetection && gModelLoading.videoReady, 'Button must stay disabled while ONNX model is loading');

    const gReady = evaluateCvPipelineReadiness({
      hasVideoUrl: true,
      videoMeta: { fileName: 'clip.mp4', mimeType: 'video/mp4', fileSizeBytes: 500000, durationSeconds: 10, width: 640, height: 360 },
      modelStatus: 'ready',
      processingStatus: 'ready',
    });
    assert(gReady.canStartDetection && gReady.blockingReason === null, 'Button must enable once valid video and ONNX model are both ready');

    console.log('       Accepted valid MP4/WebM & 720p metadata; rejected empty, oversized, spoofed MIME, short/long, low-res, and premature button states.');
  });

  // ---------------------------------------------------------------------------
  // 2. Frame Extraction & Letterbox Tensor Preprocessing
  // ---------------------------------------------------------------------------
  await runCheck('2. Frame extraction guard & RGBA -> 640x640 NCHW letterbox preprocessing', () => {
    // Verify extractFrameFromVideo rejects unready video element cleanly
    let threwUnready = false;
    try {
      extractFrameFromVideo(
        { readyState: 0, videoWidth: 0, videoHeight: 0, currentTime: 0 } as unknown as HTMLVideoElement,
        {} as unknown as HTMLCanvasElement,
      );
    } catch {
      threwUnready = true;
    }
    assert(threwUnready, 'extractFrameFromVideo must throw when video has readyState < 2');

    // Verify 1280x720 -> 640x640 letterbox geometry & RGB normalization
    const width = 320;
    const height = 180;
    const rgba = new Uint8ClampedArray(width * height * 4);
    // Paint entire frame pure red (255, 0, 0, 255)
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 255;
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
      rgba[i + 3] = 255;
    }

    const { tensorData, transform } = preprocessRgbaToYoloTensor(rgba, width, height, YOLO_INPUT_SIZE);
    assert(tensorData.length === 3 * 640 * 640, 'NCHW Float32 tensor must have 3 * 640 * 640 elements');
    assert(transform.scale === 2, `Expected scale=2 for 320x180 -> 640x640, got ${transform.scale}`);
    assert(transform.padX === 0 && transform.padY === 140, `Expected padX=0, padY=140, got (${transform.padX}, ${transform.padY})`);

    // Top padding row (y=0) must be 114/255 gray across all 3 channels
    const expectedPad = 114 / 255;
    assert(Math.abs(tensorData[0] - expectedPad) < 1e-4, 'Letterbox pad should equal 114/255');

    // Center active pixel (y=320, x=320) must be R=1.0, G=0.0, B=0.0
    const plane = 640 * 640;
    const centerIdx = 320 * 640 + 320;
    assert(Math.abs(tensorData[centerIdx] - 1.0) < 1e-4, 'Red channel should normalize to 1.0');
    assert(Math.abs(tensorData[plane + centerIdx] - 0.0) < 1e-4, 'Green channel should normalize to 0.0');
    assert(Math.abs(tensorData[2 * plane + centerIdx] - 0.0) < 1e-4, 'Blue channel should normalize to 0.0');

    console.log('       Verified unready-video error guard, 640x640 letterbox padding (114/255), and NCHW RGB [0..1] normalization.');
  });

  // ---------------------------------------------------------------------------
  // 3. YOLOv8 Output Tensor Decoding, COCO Vehicle Filtering & NMS
  // ---------------------------------------------------------------------------
  await runCheck('3. YOLOv8n output tensor decoding ([1,84,N] & [1,N,84]), privacy class filter & NMS', () => {
    const transform = computeLetterboxTransform(1280, 720, 640); // scale=0.5, padY=140
    const numBoxes = 6;
    const outputCF = new Float32Array(84 * numBoxes);

    const writeCF = (boxIdx: number, cx: number, cy: number, w: number, h: number, clsId: number, conf: number) => {
      outputCF[0 * numBoxes + boxIdx] = cx;
      outputCF[1 * numBoxes + boxIdx] = cy;
      outputCF[2 * numBoxes + boxIdx] = w;
      outputCF[3 * numBoxes + boxIdx] = h;
      outputCF[(4 + clsId) * numBoxes + boxIdx] = conf;
    };

    // Box 0: Car (COCO cls 2), conf 0.88
    writeCF(0, 320, 320, 100, 80, 2, 0.88);
    // Box 1: Overlapping duplicate Car (should be suppressed by NMS!)
    writeCF(1, 324, 322, 98, 78, 2, 0.72);
    // Box 2: Bus (COCO cls 5), conf 0.81
    writeCF(2, 120, 340, 90, 110, 5, 0.81);
    // Box 3: Person (COCO cls 0), conf 0.95 -> MUST BE EXCLUDED for privacy
    writeCF(3, 500, 320, 40, 90, 0, 0.95);
    // Box 4: Motorcycle (COCO cls 3), conf 0.22 -> Below 0.35 threshold, MUST BE EXCLUDED
    writeCF(4, 450, 360, 30, 50, 3, 0.22);
    // Box 5: Truck (COCO cls 7), conf 0.77
    writeCF(5, 520, 380, 100, 90, 7, 0.77);

    const decoded = decodeYoloV8Output({
      outputData: outputCF,
      dims: [1, 84, numBoxes],
      transform,
      confidenceThreshold: 0.35,
      iouThreshold: 0.45,
    });

    assert(decoded.length === 3, `Expected 3 kept vehicles (car, bus, truck) after privacy filter + NMS, got ${decoded.length}`);
    assert(decoded[0].vehicleClass === 'car' && decoded[0].confidence === 0.88, 'Top detection should be car (0.88)');
    assert(decoded.some((d) => d.vehicleClass === 'bus'), 'Bus detection should be kept');
    assert(decoded.some((d) => d.vehicleClass === 'truck'), 'Truck detection should be kept');
    // Verify inverse letterbox coordinate mapping for Box 0 (cx=320, cy=320 -> src x=640, src y=(320-140)/0.5=360)
    assert(
      Math.abs(decoded[0].centroid.x - 640) <= 1 && Math.abs(decoded[0].centroid.y - 360) <= 1,
      `Inverse letterbox centroid mismatch: got (${decoded[0].centroid.x}, ${decoded[0].centroid.y})`,
    );

    // Also verify transposed [1, N, 84] layout
    const outputCL = new Float32Array(numBoxes * 84);
    for (let b = 0; b < numBoxes; b++) {
      for (let a = 0; a < 84; a++) {
        outputCL[b * 84 + a] = outputCF[a * numBoxes + b];
      }
    }
    const decodedCL = decodeYoloV8Output({
      outputData: outputCL,
      dims: [1, numBoxes, 84],
      transform,
      confidenceThreshold: 0.35,
      iouThreshold: 0.45,
    });
    assert(decodedCL.length === 3, `Expected 3 vehicles in [1,N,84] layout, got ${decodedCL.length}`);
    console.log('       Verified [1,84,N] & [1,N,84] decoding, COCO vehicle allowlist (excluded person), NMS deduplication, and coordinate un-letterboxing.');
  });

  // ---------------------------------------------------------------------------
  // 4, 5, 6. Tracking ID Consistency, Virtual Counting Line Crossing & Direction
  // ---------------------------------------------------------------------------
  await runCheck('4-6. Anonymous tracking ID consistency, single-count virtual line crossing & N/S/E/W direction', () => {
    assert(classifyMovementDirection(0, -40) === 'N', 'Upward velocity should classify as N');
    assert(classifyMovementDirection(0, 40) === 'S', 'Downward velocity should classify as S');
    assert(classifyMovementDirection(45, 5) === 'E', 'Rightward velocity should classify as E');
    assert(classifyMovementDirection(-45, 5) === 'W', 'Leftward velocity should classify as W');
    assert(classifyMovementDirection(1, 1) === 'STATIONARY', 'Low velocity should classify as STATIONARY');

    const tracker = new AnonymousVehicleTracker();
    const lines: VirtualCountingLine[] = DEFAULT_COUNTING_LINES; // horizontal y = 0.62 * 720 = 446.4 px
    const uncal = evaluateCameraCalibration({ enabled: false, referenceMeters: 10, referencePixels: 200 });

    const seenIdsCarA = new Set<string>();
    const seenIdsBusB = new Set<string>();
    let totalNorthCrossings = 0;
    let totalSouthCrossings = 0;

    // Simulate 8 consecutive frames (dt = 0.25s):
    // Car A moves North (upward y: 540 -> 330 across y=446.4)
    // Bus B moves South (downward y: 360 -> 570 across y=446.4)
    for (let f = 0; f < 8; f++) {
      const carY = 540 - f * 30;
      const busY = 360 + f * 30;
      const dets: VehicleDetection[] = [
        {
          classId: 2,
          vehicleClass: 'car',
          confidence: 0.86,
          bbox: { x: 280, y: carY - 25, width: 70, height: 50 },
          centroid: { x: 315, y: carY },
        },
        {
          classId: 5,
          vehicleClass: 'bus',
          confidence: 0.82,
          bbox: { x: 760, y: busY - 40, width: 90, height: 80 },
          centroid: { x: 805, y: busY },
        },
      ];

      const tracks = tracker.update({
        detections: dets,
        frameWidth: 1280,
        frameHeight: 720,
        timestampSec: f * 0.25,
        calibration: uncal,
      });

      const carTrack = tracks.find((t) => t.vehicleClass === 'car');
      const busTrack = tracks.find((t) => t.vehicleClass === 'bus');
      assert(carTrack && busTrack, `Both anonymous tracks must remain active on frame ${f}`);
      seenIdsCarA.add(carTrack.trackId);
      seenIdsBusB.add(busTrack.trackId);

      const crossings = evaluateCountingLineCrossings({
        tracks,
        lines,
        frameWidth: 1280,
        frameHeight: 720,
        videoTimestampSec: f * 0.25,
        measuredAtIso: new Date().toISOString(),
      });
      for (const ev of crossings) {
        if (ev.direction === 'N') totalNorthCrossings += 1;
        if (ev.direction === 'S') totalSouthCrossings += 1;
      }

      if (f >= 2) {
        assert(carTrack.direction === 'N', `Expected Car A moving N, got ${carTrack.direction}`);
        assert(busTrack.direction === 'S', `Expected Bus B moving S, got ${busTrack.direction}`);
      }
    }

    assert(seenIdsCarA.size === 1, `Car A track ID drifted across frames: ${Array.from(seenIdsCarA).join(', ')}`);
    assert(seenIdsBusB.size === 1, `Bus B track ID drifted across frames: ${Array.from(seenIdsBusB).join(', ')}`);
    assert(totalNorthCrossings === 1, `Expected exactly 1 North crossing (no double count), got ${totalNorthCrossings}`);
    assert(totalSouthCrossings === 1, `Expected exactly 1 South crossing (no double count), got ${totalSouthCrossings}`);
    console.log(
      `       Maintained stable anonymous IDs (${Array.from(seenIdsCarA)[0]}, ${Array.from(seenIdsBusB)[0]}), exact 1 N + 1 S line crossing, and N/S/E/W classification.`,
    );
  });

  // ---------------------------------------------------------------------------
  // 7. Invalid / Missing Calibration vs Valid Calibrated Speed
  // ---------------------------------------------------------------------------
  await runCheck('7. Missing/invalid camera calibration blocks speed (null); valid calibration computes accurate km/h', () => {
    const disabled = evaluateCameraCalibration({ enabled: false, referenceMeters: 10, referencePixels: 200 });
    assert(!disabled.valid && disabled.metersPerPixel === null, 'Disabled calibration must return valid=false and null scale');

    const zeroMeters = evaluateCameraCalibration({ enabled: true, referenceMeters: 0, referencePixels: 200 });
    assert(!zeroMeters.valid, 'Zero referenceMeters must be rejected');

    const tinyPx = evaluateCameraCalibration({ enabled: true, referenceMeters: 10, referencePixels: 5 });
    assert(!tinyPx.valid, 'referencePixels < 10 must be rejected');

    const absurdScale = evaluateCameraCalibration({ enabled: true, referenceMeters: 5000, referencePixels: 10 });
    assert(!absurdScale.valid, 'Implausible m/px scale must be rejected');

    // Valid calibration: 10 meters = 100 pixels -> 0.1 m/px
    // Vehicle moving 100 px/sec = 10 m/s = 36.0 km/h
    const validCal = evaluateCameraCalibration({ enabled: true, referenceMeters: 10, referencePixels: 100 });
    assert(validCal.valid && validCal.metersPerPixel === 0.1, 'Valid calibration should compute 0.1 m/px');

    const trackerUncal = new AnonymousVehicleTracker();
    const trackerCal = new AnonymousVehicleTracker();
    for (let f = 0; f < 4; f++) {
      const det: VehicleDetection = {
        classId: 2,
        vehicleClass: 'car',
        confidence: 0.9,
        bbox: { x: 400, y: 500 - f * 25, width: 60, height: 45 },
        centroid: { x: 430, y: 522.5 - f * 25 },
      };
      // 25 px per 0.25s = 100 px/s -> 36.0 km/h when 0.1 m/px
      const tUncal = trackerUncal.update({
        detections: [det],
        frameWidth: 1280,
        frameHeight: 720,
        timestampSec: f * 0.25,
        calibration: disabled,
      });
      const tCal = trackerCal.update({
        detections: [det],
        frameWidth: 1280,
        frameHeight: 720,
        timestampSec: f * 0.25,
        calibration: validCal,
      });

      assert(tUncal[0].estimatedSpeedKmh === null, 'Uncalibrated track speed MUST be strictly null');
      if (f === 3) {
        assert(
          tCal[0].estimatedSpeedKmh !== null && Math.abs(tCal[0].estimatedSpeedKmh - 36.0) <= 2.5,
          `Expected calibrated speed ~36.0 km/h, got ${String(tCal[0].estimatedSpeedKmh)}`,
        );
      }
    }
    console.log('       Confirmed uncalibrated speed === null and calibrated 100 px/s @ 0.1 m/px ≈ 36.0 km/h.');
  });

  // ---------------------------------------------------------------------------
  // 8. Processing & Model Failure Handling (No Fabricated Detections)
  // ---------------------------------------------------------------------------
  await runCheck('8. Model & processing failure handling throws authentic errors without fabricated detections', async () => {
    const detector = new OnnxYoloVehicleDetector();
    const dummyFrame = { data: new Uint8ClampedArray(320 * 240 * 4), width: 320, height: 240 };

    // Attempting detection before loading model MUST throw
    let threwUnloaded = false;
    try {
      await detector.detectFrame(dummyFrame, 0.35);
    } catch (e) {
      threwUnloaded = e instanceof Error && e.message.includes('not loaded');
    }
    assert(threwUnloaded, 'detectFrame on unloaded model must throw explicit error');

    // Loading tiny corrupt ONNX buffer MUST throw
    let threwCorrupt = false;
    try {
      await detector.load({ modelBuffer: new ArrayBuffer(16) });
    } catch {
      threwCorrupt = true;
    }
    assert(threwCorrupt, 'Loading corrupt ONNX buffer must throw explicit error');

    // TrafficVideoProcessor MUST propagate detector failure cleanly without inventing tracks
    const processor = new TrafficVideoProcessor();
    let propagatedError = false;
    try {
      await processor.processFrame({
        detector: {
          async detectFrame() {
            throw new Error('Simulated ONNX WebGPU execution failure');
          },
        },
        frame: dummyFrame,
        videoTimestampSec: 1.0,
        countingLines: DEFAULT_COUNTING_LINES,
        calibration: { enabled: false, referenceMeters: 10, referencePixels: 200 },
      });
    } catch (e) {
      propagatedError = e instanceof Error && e.message.includes('WebGPU execution failure');
    }
    assert(propagatedError, 'TrafficVideoProcessor must propagate inference failure rather than fabricating results');
    assert(processor.getAggregateStats().processedFrames === 0, 'Failed frame must not increment processedFrames');

    console.log('       Verified unloaded-model error, corrupt-ONNX rejection, and zero fabricated detections on inference failure.');
  });

  // ---------------------------------------------------------------------------
  // 9. Integration with Intersection Metrics, HTTP Validation & Cloud SQL Ownership
  // ---------------------------------------------------------------------------
  await runCheck('9. Integration with Bhopal intersection telemetry, API validation & Cloud SQL cv_analysis_sessions ownership', async () => {
    // 9a. Schema validation rejects raw video frames & strips uncalibrated speed
    const frameRejected = validateCvSessionSummaryPayload({
      intersectionId: 'mp-nagar',
      frames: ['base64-not-allowed'],
    });
    assert(!frameRejected.ok, 'Validator must reject payloads containing raw video frames');

    const uncalStripped = validateCvIntersectionTelemetryPayload({
      intersectionId: 'mp-nagar',
      sourceModel: 'YOLOv8n (COCO-80 Pretrained ONNX)',
      videoFileName: 'mp_nagar_morning.mp4',
      directionCounts: { N: 6, S: 4, E: 1, W: 0 },
      totalCrossings: 11,
      estimatedQueueCount: 4,
      congestionLevel: 'moderate',
      meanConfidence: 0.78,
      calibrated: false,
      calibratedAvgSpeedKmh: 48.5, // Should be stripped to null because calibrated=false!
      measuredAtIso: new Date().toISOString(),
    });
    assert(uncalStripped.ok && uncalStripped.value.calibratedAvgSpeedKmh === null, 'Validator must strip speed when calibrated=false');

    // 9b. Live HTTP /api/cv/telemetry integration into isolated sandbox intersection
    const sandboxId = 'sbx_cv_verify_0001';
    const unauthRes = await fetch(`${BASE_URL}/api/cv/telemetry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(uncalStripped.value),
    });
    assert(unauthRes.status === 401, `Headerless POST /api/cv/telemetry must return 401, got ${unauthRes.status}`);

    const ingestRes = await fetch(`${BASE_URL}/api/cv/telemetry`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-UrbanFlow-Sandbox-Id': sandboxId,
      },
      body: JSON.stringify(uncalStripped.value),
    });
    assert(ingestRes.status === 200, `POST /api/cv/telemetry with sandbox header must return 200, got ${ingestRes.status}`);
    const ingestJson = (await ingestRes.json()) as {
      snapshot: {
        signals: Record<
          string,
          {
            queueByAxis: { NS: number; EW: number };
            cvTelemetry?: { totalCrossings: number; dataSource: string; calibratedAvgSpeedKmh: number | null } | null;
          }
        >;
      };
    };
    const mpnSignal = ingestJson.snapshot.signals['mp-nagar'];
    assert(mpnSignal.cvTelemetry?.totalCrossings === 11, 'Intersection signal state must reflect ingested CV crossings');
    assert(mpnSignal.cvTelemetry?.dataSource === 'REAL_CV_INFERENCE', 'CV telemetry provenance must be REAL_CV_INFERENCE');
    assert(mpnSignal.cvTelemetry?.calibratedAvgSpeedKmh === null, 'Uncalibrated ingested speed must remain null');
    assert(mpnSignal.queueByAxis.NS >= 4, 'Ingested CV queue count must reflect in NS intersection queue pressure');

    // 9c. Cloud SQL PostgreSQL ownership isolation on cv_analysis_sessions (with guaranteed cleanup)
    const suffix = `${Date.now()}`;
    const actorA = await getOrCreateUser(`verify-cv-a-${suffix}`, `cv-a-${suffix}@urbanflow.local`, 'CV Op A');
    const actorB = await getOrCreateUser(`verify-cv-b-${suffix}`, `cv-b-${suffix}@urbanflow.local`, 'CV Op B');
    try {
      const savedA = await createCvAnalysisSession(actorA, {
        intersectionId: 'mp-nagar',
        videoFileName: 'mp_nagar_morning.mp4',
        videoMimeType: 'video/mp4',
        videoFileSizeBytes: 14_200_000,
        videoDurationSec: 60.5,
        videoWidth: 1280,
        videoHeight: 720,
        modelName: 'YOLOv8n (COCO-80 Pretrained ONNX)',
        executionProvider: 'wasm',
        processedFrames: 180,
        avgProcessingFps: 5.4,
        meanConfidence: 0.79,
        totalCrossings: 14,
        directionCounts: { N: 8, S: 6, E: 0, W: 0 },
        classCounts: { car: 7, motorcycle: 4, bus: 2, truck: 1, bicycle: 0 },
        calibrated: false,
        calibratedAvgSpeedKmh: null,
        maxQueueCount: 4,
        congestionLevel: 'moderate',
        measuredAtIso: new Date().toISOString(),
      });

      assert(savedA.id > 0 && savedA.calibratedAvgSpeedKmh === null, 'CV summary should persist cleanly to Cloud SQL');
      assert(
        (await listCvAnalysisSessions(actorB)).every((r) => r.id !== savedA.id),
        'Operator B must NOT read Operator A CV summary',
      );
      assert(
        (await deleteCvAnalysisSession(savedA.id, actorB)) === null,
        'Operator B must NOT delete Operator A CV summary',
      );
      const deletedA = await deleteCvAnalysisSession(savedA.id, actorA);
      assert(deletedA !== null && deletedA.id === savedA.id, 'Owner Operator A should delete own CV summary');
    } finally {
      await db.delete(cvAnalysisSessions).where(inArray(cvAnalysisSessions.userId, [actorA.id, actorB.id]));
      await db.delete(users).where(eq(users.id, actorA.id));
      await db.delete(users).where(eq(users.id, actorB.id));
    }

    console.log('       Verified frame-payload rejection, uncalibrated speed stripping, live /api/cv/telemetry intersection integration, and Cloud SQL ownership isolation.');
  });

  await pool.end();

  console.log(`\n=== Module 4 CV Summary: ${passed} PASSED, ${failed} FAILED ===`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch(async (err) => {
  console.error('Fatal CV verification error:', err);
  try {
    await pool.end();
  } catch {
    // ignore
  }
  process.exit(1);
});
