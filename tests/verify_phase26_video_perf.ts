import assert from 'node:assert/strict';
import {
  AdaptiveFrameScheduler,
  PERFORMANCE_MODE_META,
} from '../src/cv/frameScheduler.ts';
import {
  INV_255_LUT,
  YOLO_INPUT_SIZE,
  computeLetterboxTransform,
  decodeYoloV8Output,
  preprocessLetterboxedRgbaToYoloTensor,
  preprocessRgbaToYoloTensor,
} from '../src/cv/yoloDetector.ts';
import { AnonymousVehicleTracker } from '../src/cv/tracker.ts';
import {
  evaluateCameraCalibration,
  evaluateCountingLineCrossings,
} from '../src/cv/trafficMetrics.ts';
import type { VehicleDetection, VirtualCountingLine } from '../src/cv/types.ts';

function runTests() {
  let passed = 0;
  const check = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  // 1. AdaptiveFrameScheduler single-slot bounded queue & zero concurrency
  check('Single-slot bounded queue drops outdated frames and prevents concurrency', () => {
    const scheduler = new AdaptiveFrameScheduler();
    scheduler.setMode('balanced');
    scheduler.setTargetSampleFps(5);
    scheduler.setActive(true);

    // First decoded frame runs immediately
    assert.equal(scheduler.evaluateIncomingFrame(1000), 'run_now');
    scheduler.markRunStarted(1000);
    assert.equal(scheduler.isBusy(), true);

    // Next 4 decoded frames arrive while inference is still running
    assert.equal(scheduler.evaluateIncomingFrame(1033), 'replace_pending');
    assert.equal(scheduler.evaluateIncomingFrame(1066), 'replace_pending');
    assert.equal(scheduler.evaluateIncomingFrame(1100), 'replace_pending');
    assert.equal(scheduler.evaluateIncomingFrame(1133), 'replace_pending');

    const mBusy = scheduler.getMetrics();
    assert.equal(mBusy.pendingQueueSize, 1, 'Queue size must never exceed 1');
    assert.equal(mBusy.maxQueueSize, 1);
    assert.equal(mBusy.droppedFrames, 3, 'Three outdated pending frames must be dropped');

    // Completing inference yields the single freshest pending frame
    scheduler.markRunFinished({ inferenceMs: 220, preprocessMs: 4 });
    assert.equal(scheduler.isBusy(), false);
    assert.equal(scheduler.consumePendingOnComplete(), true);
    assert.equal(scheduler.consumePendingOnComplete(), false);
  });

  // 2. Auto-throttle at observed 3939ms / 0.3 FPS baseline and gradual recovery
  check('Auto mode throttles down at 3939ms latency and recovers gradually when fast', () => {
    const scheduler = new AdaptiveFrameScheduler();
    scheduler.setMode('auto');
    scheduler.setTargetSampleFps(5);
    scheduler.setActive(true);

    scheduler.markRunStarted(0);
    scheduler.markRunFinished({ inferenceMs: 3939, preprocessMs: 12 });
    const throttled = scheduler.getMetrics();
    assert.equal(throttled.status, 'throttled');
    assert.ok(throttled.effectiveSampleFps < 0.5, `Expected < 0.5 FPS, got ${throttled.effectiveSampleFps}`);
    assert.ok(throttled.inferenceFps > 0.2 && throttled.inferenceFps < 0.35);
    assert.equal(throttled.isRealTimeCapable, false);
    assert.ok(throttled.throttleReason && throttled.throttleReason.includes('Auto-throttled'));

    // Feed fast 80ms inferences to drain the 12-sample moving average and verify gradual recovery
    for (let i = 0; i < 20; i++) {
      scheduler.markRunFinished({ inferenceMs: 80, preprocessMs: 2 });
    }
    const recovered = scheduler.getMetrics();
    assert.ok(
      recovered.effectiveSampleFps > throttled.effectiveSampleFps,
      `Expected recovery above ${throttled.effectiveSampleFps}, got ${recovered.effectiveSampleFps}`,
    );
  });

  // 3. Low Load mode caps at 1.5 FPS regardless of target FPS
  check('Low Load mode enforces 1.5 FPS cap without lowering confidence', () => {
    const scheduler = new AdaptiveFrameScheduler();
    scheduler.setTargetSampleFps(8);
    scheduler.setMode('low_load');
    scheduler.setActive(true);
    const m = scheduler.getMetrics();
    assert.equal(m.effectiveSampleFps, 1.5);
    assert.equal(m.targetSampleFps, 8);
    assert.ok(PERFORMANCE_MODE_META.low_load.label === 'Low Load');
  });

  // 4. Separate native video playback FPS vs actual inference FPS & honest real-time flag
  check('Measures native video FPS independently of inference FPS and is honest about real-time', () => {
    const scheduler = new AdaptiveFrameScheduler();
    scheduler.setMode('auto');
    scheduler.setTargetSampleFps(5);
    scheduler.setActive(true);
    // Simulate 30 FPS native video decode over 1 second
    for (let i = 0; i <= 30; i++) {
      scheduler.recordNativeVideoFrame(1000 + i * (1000 / 30));
    }
    // Simulate 5 FPS inference (200ms)
    scheduler.markRunFinished({ inferenceMs: 200, preprocessMs: 3.2 });
    const m = scheduler.getMetrics();
    assert.ok(m.nativeVideoFps >= 29 && m.nativeVideoFps <= 31, `nativeVideoFps=${m.nativeVideoFps}`);
    assert.ok(Math.abs(m.inferenceFps - 5) < 0.1, `inferenceFps=${m.inferenceFps}`);
    assert.equal(m.isRealTimeCapable, false, '5 FPS inference on 30 FPS video is NOT real-time');

    // Only when inference matches or exceeds native video FPS is isRealTimeCapable true
    const fastScheduler = new AdaptiveFrameScheduler();
    fastScheduler.setActive(true);
    for (let i = 0; i <= 30; i++) {
      fastScheduler.recordNativeVideoFrame(1000 + i * (1000 / 30));
    }
    fastScheduler.markRunFinished({ inferenceMs: 25, preprocessMs: 1.5 });
    assert.equal(fastScheduler.getMetrics().isRealTimeCapable, true);
  });

  // 5. INV_255_LUT precision and buffer reuse equivalence
  check('INV_255_LUT matches exact i/255 and preprocessLetterboxedRgbaToYoloTensor reuses buffer', () => {
    for (let i = 0; i < 256; i++) {
      assert.ok(Math.abs(INV_255_LUT[i] - i / 255) < 1e-7);
    }
    const size = 64;
    const plane = size * size;
    const rgba = new Uint8ClampedArray(plane * 4);
    for (let i = 0; i < plane; i++) {
      rgba[i * 4] = i % 256;
      rgba[i * 4 + 1] = (i * 3) % 256;
      rgba[i * 4 + 2] = (i * 7) % 256;
      rgba[i * 4 + 3] = 255;
    }

    const reused = new Float32Array(3 * plane);
    const out1 = preprocessLetterboxedRgbaToYoloTensor(rgba, size, reused);
    const out2 = preprocessLetterboxedRgbaToYoloTensor(rgba, size, reused);
    assert.equal(out1, reused, 'Must reuse provided Float32Array without allocating');
    assert.equal(out2, reused);

    const { tensorData: ref } = preprocessRgbaToYoloTensor(rgba, size, size, size);
    for (let i = 0; i < ref.length; i++) {
      assert.ok(Math.abs(out1[i] - ref[i]) < 1e-6, `Mismatch at index ${i}`);
    }
  });

  // 6. Preprocessing micro-benchmark on realistic 1280x720 -> 640x640 tensor conversion
  check('Benchmark: letterboxed linear pass + reused buffer vs full 1280x720 JS resize', () => {
    const srcW = 1280;
    const srcH = 720;
    const srcRgba = new Uint8ClampedArray(srcW * srcH * 4);
    const lbRgba = new Uint8ClampedArray(YOLO_INPUT_SIZE * YOLO_INPUT_SIZE * 4);
    for (let i = 0; i < srcRgba.length; i += 4) {
      srcRgba[i] = 120;
      srcRgba[i + 1] = 140;
      srcRgba[i + 2] = 160;
      srcRgba[i + 3] = 255;
    }
    for (let i = 0; i < lbRgba.length; i += 4) {
      lbRgba[i] = 120;
      lbRgba[i + 1] = 140;
      lbRgba[i + 2] = 160;
      lbRgba[i + 3] = 255;
    }

    // Warm up JIT
    const reusedBuf = new Float32Array(3 * YOLO_INPUT_SIZE * YOLO_INPUT_SIZE);
    preprocessRgbaToYoloTensor(srcRgba, srcW, srcH, YOLO_INPUT_SIZE);
    preprocessLetterboxedRgbaToYoloTensor(lbRgba, YOLO_INPUT_SIZE, reusedBuf);

    const iters = 10;
    const tLegacy0 = performance.now();
    for (let k = 0; k < iters; k++) {
      preprocessRgbaToYoloTensor(srcRgba, srcW, srcH, YOLO_INPUT_SIZE);
    }
    const legacyMs = (performance.now() - tLegacy0) / iters;

    const tFast0 = performance.now();
    for (let k = 0; k < iters; k++) {
      preprocessLetterboxedRgbaToYoloTensor(lbRgba, YOLO_INPUT_SIZE, reusedBuf);
    }
    const fastMs = (performance.now() - tFast0) / iters;

    console.log(
      `  [BENCH] 1280x720->640x640 legacy JS resize+alloc: ${legacyMs.toFixed(2)} ms/frame | letterboxed LUT+reuse: ${fastMs.toFixed(2)} ms/frame (${(legacyMs / Math.max(0.01, fastMs)).toFixed(2)}x faster)`,
    );
    assert.ok(fastMs < legacyMs, `Expected fast path (${fastMs.toFixed(2)}ms) < legacy (${legacyMs.toFixed(2)}ms)`);
  });

  // 7. Exact bbox coordinate mapping preserved for 1280x720 letterboxed to 640x640
  check('Letterbox 1280x720 -> 640x640 preserves exact source bbox coordinate decoding', () => {
    const transform = computeLetterboxTransform(1280, 720, 640);
    assert.equal(transform.scale, 0.5);
    assert.equal(transform.padX, 0);
    assert.equal(transform.padY, 140);

    // Construct fake YOLOv8 output [1, 84, 1] with a car centered at source (640, 360), size (120, 80)
    // In 640x640 letterboxed space: cx=320, cy=180+140=320, w=60, h=40
    const output = new Float32Array(84 * 1);
    output[0] = 320; // cx
    output[1] = 320; // cy
    output[2] = 60; // w
    output[3] = 40; // h
    output[4 + 2] = 0.88; // class 2 = car

    const dets = decodeYoloV8Output({
      outputData: output,
      dims: [1, 84, 1],
      transform,
      confidenceThreshold: 0.35,
    });
    assert.equal(dets.length, 1);
    assert.equal(dets[0].vehicleClass, 'car');
    assert.equal(dets[0].bbox.x, 580);
    assert.equal(dets[0].bbox.y, 320);
    assert.equal(dets[0].bbox.width, 120);
    assert.equal(dets[0].bbox.height, 80);
  });

  // 8. Track ID continuity & duplicate-crossing prevention across skipped frames (dtSec = 1.0s)
  check('Tracker preserves anonymous ID and prevents duplicate line crossings when frames are skipped', () => {
    const tracker = new AnonymousVehicleTracker();
    const cal = evaluateCameraCalibration({
      enabled: false,
      referenceMeters: 10,
      referencePixels: 200,
      notes: '',
    });
    const line: VirtualCountingLine = {
      id: 'north-entry',
      label: 'North Entry Line',
      x1: 0.1,
      y1: 0.5,
      x2: 0.9,
      y2: 0.5,
      positiveDirection: 'N',
      negativeDirection: 'S',
    };

    const mkCar = (x: number, y: number): VehicleDetection => ({
      classId: 2,
      vehicleClass: 'car',
      confidence: 0.91,
      bbox: { x: x - 40, y: y - 30, width: 80, height: 60 },
      centroid: { x, y },
    });

    // t=0.0s: vehicle at y=460 (below midline 360 going North)
    let tracks = tracker.update({
      detections: [mkCar(640, 460)],
      frameWidth: 1280,
      frameHeight: 720,
      timestampSec: 0,
      calibration: cal,
    });
    assert.equal(tracks.length, 1);
    const id0 = tracks[0].trackId;
    assert.equal(
      evaluateCountingLineCrossings({
        tracks,
        lines: [line],
        frameWidth: 1280,
        frameHeight: 720,
        videoTimestampSec: 0,
        measuredAtIso: new Date(0).toISOString(),
      }).length,
      0,
    );

    // t=1.2s (skipped 35 frames at 30 FPS): vehicle jumped 210px North to y=250 (across y=360)
    tracks = tracker.update({
      detections: [mkCar(640, 250)],
      frameWidth: 1280,
      frameHeight: 720,
      timestampSec: 1.2,
      calibration: cal,
    });
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0].trackId, id0, 'Vehicle must retain track ID across skipped frames');
    const c1 = evaluateCountingLineCrossings({
      tracks,
      lines: [line],
      frameWidth: 1280,
      frameHeight: 720,
      videoTimestampSec: 1.2,
      measuredAtIso: new Date(1200).toISOString(),
    });
    assert.equal(c1.length, 1, 'Line crossing must be counted once across skipped jump');

    // t=2.4s: vehicle continues North to y=140 — must NOT double-count
    tracks = tracker.update({
      detections: [mkCar(640, 140)],
      frameWidth: 1280,
      frameHeight: 720,
      timestampSec: 2.4,
      calibration: cal,
    });
    assert.equal(tracks[0].trackId, id0);
    const c2 = evaluateCountingLineCrossings({
      tracks,
      lines: [line],
      frameWidth: 1280,
      frameHeight: 720,
      videoTimestampSec: 2.4,
      measuredAtIso: new Date(2400).toISOString(),
    });
    assert.equal(c2.length, 0, 'Duplicate crossing must be blocked');
  });

  // 9. Phase 27 getVideoPlaybackQuality() metrics, 25 FPS sourceFps estimation & extract/normalize split
  check('Phase 27: Tracks getVideoPlaybackQuality(), 25 FPS sourceFps, playbackRateActual, and extractMs/normalizeMs split', () => {
    const scheduler = new AdaptiveFrameScheduler();
    scheduler.setActive(true);
    // Simulate 25 FPS source mediaTime deltas (0.04s per frame) even if presentation drops frames
    for (let i = 0; i < 10; i++) {
      scheduler.recordNativeVideoFrame(1000 + i * 175, i * 0.04);
    }
    scheduler.recordPlaybackQuality({
      nowMs: 1000,
      currentTimeSec: 0,
      totalVideoFrames: 25,
      droppedVideoFrames: 0,
    });
    scheduler.recordPlaybackQuality({
      nowMs: 2000,
      currentTimeSec: 1.0,
      totalVideoFrames: 50,
      droppedVideoFrames: 19,
    });
    scheduler.markRunFinished({
      inferenceMs: 2382,
      preprocessMs: 165.5,
      extractMs: 158.2,
      normalizeMs: 7.3,
    });
    const m = scheduler.getMetrics();
    assert.ok(m.sourceFps >= 24 && m.sourceFps <= 26, `sourceFps=${m.sourceFps}`);
    assert.equal(m.totalVideoFrames, 50);
    assert.equal(m.droppedVideoFrames, 19);
    assert.equal(m.decodedVideoFrames, 31);
    assert.ok(Math.abs(m.nativeVideoFps - 6) < 0.2, `Expected ~6.0 presented FPS, got ${m.nativeVideoFps}`);
    assert.ok(Math.abs(m.playbackRateActual - 1.0) < 0.05, `Expected 1.0x media progression, got ${m.playbackRateActual}`);
    assert.equal(m.lastExtractMs, 158.2);
    assert.equal(m.lastNormalizeMs, 7.3);
  });

  console.log(`\nALL ${passed} PHASE 26/27 VIDEO PERFORMANCE TESTS PASSED.`);
}

runTests();
