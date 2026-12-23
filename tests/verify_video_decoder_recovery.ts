import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  MAX_RECOMMENDED_DECODE_RETRIES,
  canExtractFrameFromVideo,
  createDecoderRecoveryState,
  extractFrameFromVideo,
  extractLetterboxedFrameFromVideo,
  formatDecodeRecoveryMessage,
  isDecodeMediaError,
  transitionDecoderOnError,
  transitionDecoderOnFrameReady,
  transitionDecoderOnNewFile,
  transitionDecoderOnReloadStart,
  waitForDecodedVideoFrame,
  type WaitVideoTargetLike,
} from '../src/cv/videoValidator.ts';

let passed = 0;
let failed = 0;

async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`PASS: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    failed += 1;
  }
}

class FakeVideoTarget implements WaitVideoTargetLike {
  readyState = 0;
  videoWidth = 0;
  videoHeight = 0;
  error: { code?: number; message?: string } | null = null;
  private listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, listener: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn();
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  totalListeners(): number {
    let sum = 0;
    for (const set of this.listeners.values()) sum += set.size;
    return sum;
  }
}

await (async () => {
  await check('1. isDecodeMediaError accurately detects MEDIA_ERR_DECODE / PIPELINE_ERROR_DECODE', () => {
    assert.equal(isDecodeMediaError({ code: 3, message: '' }), true);
    assert.equal(isDecodeMediaError({ code: 0, message: 'PIPELINE_ERROR_DECODE: h264' }), true);
    assert.equal(isDecodeMediaError({ code: 0, message: 'MEDIA_ERR_DECODE' }), true);
    assert.equal(isDecodeMediaError({ code: 1, message: 'MEDIA_ERR_ABORTED' }), false);
    assert.equal(isDecodeMediaError({ code: 2, message: 'MEDIA_ERR_NETWORK' }), false);
    assert.equal(isDecodeMediaError({ code: 4, message: 'MEDIA_ERR_SRC_NOT_SUPPORTED' }), false);
    assert.equal(isDecodeMediaError(null), false);
  });

  await check('2. canExtractFrameFromVideo blocks invalid, errored, recovering, seeking, and unready elements', () => {
    const valid = {
      readyState: 2,
      videoWidth: 1280,
      videoHeight: 720,
      seeking: false,
      error: null,
      networkState: 1,
    };
    assert.equal(canExtractFrameFromVideo(valid).ok, true);
    assert.equal(canExtractFrameFromVideo(null).ok, false);
    assert.equal(canExtractFrameFromVideo(valid, { mediaErrorActive: true }).ok, false);
    assert.equal(canExtractFrameFromVideo(valid, { isRecovering: true }).ok, false);
    assert.equal(canExtractFrameFromVideo({ ...valid, error: { code: 3 } }).ok, false);
    assert.equal(canExtractFrameFromVideo({ ...valid, seeking: true }).ok, false);
    assert.equal(canExtractFrameFromVideo({ ...valid, networkState: 3, srcObject: null }).ok, false);
    assert.equal(canExtractFrameFromVideo({ ...valid, networkState: 3, srcObject: {} }).ok, true);
    assert.equal(canExtractFrameFromVideo({ ...valid, readyState: 1 }).ok, false);
    assert.equal(canExtractFrameFromVideo({ ...valid, videoWidth: 100, videoHeight: 80 }).ok, false);
  });

  await check('3. extractFrameFromVideo and extractLetterboxedFrameFromVideo throw before touching canvas when errored/seeking', () => {
    let contextRequested = false;
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: () => {
        contextRequested = true;
        return null;
      },
    } as unknown as HTMLCanvasElement;

    const erroredVideo = {
      readyState: 4,
      videoWidth: 1280,
      videoHeight: 720,
      seeking: false,
      error: { code: 3, message: 'PIPELINE_ERROR_DECODE' },
      networkState: 1,
    } as unknown as HTMLVideoElement;

    const seekingVideo = {
      readyState: 2,
      videoWidth: 1280,
      videoHeight: 720,
      seeking: true,
      error: null,
      networkState: 1,
    } as unknown as HTMLVideoElement;

    assert.throws(() => extractFrameFromVideo(erroredVideo, fakeCanvas), /error code 3/i);
    assert.throws(() => extractLetterboxedFrameFromVideo(erroredVideo, fakeCanvas), /error code 3/i);
    assert.throws(() => extractFrameFromVideo(seekingVideo, fakeCanvas), /seeking/i);
    assert.throws(() => extractLetterboxedFrameFromVideo(seekingVideo, fakeCanvas), /seeking/i);
    assert.equal(contextRequested, false);
  });

  await check('4. Decoder recovery state machine handles interruption, duplicate suppression, recovery, repeated errors, and new file reset', () => {
    let state = createDecoderRecoveryState();
    assert.equal(state.stageKey, 0);
    assert.equal(state.decodeErrorCount, 0);

    // First MEDIA_ERR_DECODE on stage 0
    const err1 = transitionDecoderOnError(state, { code: 3 }, 'code 3 (MEDIA_ERR_DECODE) — PIPELINE_ERROR_DECODE');
    assert.equal(err1.ignoredDuplicate, false);
    assert.equal(err1.isDecode, true);
    state = err1.nextState;
    assert.equal(state.hasError, true);
    assert.equal(state.decodeErrorCount, 1);

    // Duplicate trailing error on the exact same broken stage 0 must be ignored
    const dupErr = transitionDecoderOnError(state, { code: 3 }, 'code 3 (MEDIA_ERR_DECODE)');
    assert.equal(dupErr.ignoredDuplicate, true);
    assert.equal(dupErr.nextState.decodeErrorCount, 1);

    // Reload Video / Switch to Smooth Video starts recovery on stage 1
    state = transitionDecoderOnReloadStart(state);
    assert.equal(state.stageKey, 1);
    assert.equal(state.isRecovering, true);
    assert.equal(state.hasError, false);
    assert.equal(state.recoveryAttempts, 1);

    // Frame extraction stays blocked while recovering
    assert.equal(
      canExtractFrameFromVideo(
        { readyState: 2, videoWidth: 1280, videoHeight: 720, error: null },
        { isRecovering: state.isRecovering },
      ).ok,
      false,
    );

    // Valid decoded frame arrives -> recovery completes
    state = transitionDecoderOnFrameReady(state);
    assert.equal(state.isRecovering, false);
    assert.equal(state.hasError, false);

    // Repeated decode error on stage 1 increments count to 2
    const err2 = transitionDecoderOnError(state, { code: 3 }, 'code 3 (MEDIA_ERR_DECODE) — PIPELINE_ERROR_DECODE');
    assert.equal(err2.ignoredDuplicate, false);
    assert.equal(err2.nextState.decodeErrorCount, 2);
    assert.equal(err2.nextState.decodeErrorCount >= MAX_RECOMMENDED_DECODE_RETRIES, true);

    const repeatedMsg = formatDecodeRecoveryMessage({
      mediaErrStr: 'code 3 (MEDIA_ERR_DECODE) — PIPELINE_ERROR_DECODE',
      decodeErrorCount: err2.nextState.decodeErrorCount,
      isDecode: true,
    });
    assert.match(repeatedMsg, /repeatedly/i);
    assert.match(repeatedMsg, /retained/i);
    assert.match(repeatedMsg, /H\.264/i);

    // Uploading a new file resets error count and advances stageKey
    state = transitionDecoderOnNewFile(err2.nextState);
    assert.equal(state.stageKey, 2);
    assert.equal(state.decodeErrorCount, 0);
    assert.equal(state.recoveryAttempts, 0);
    assert.equal(state.hasError, false);
  });

  await check('5. waitForDecodedVideoFrame resolves on loadeddata, aborts on error, times out safely, and cleans up timers/listeners', async () => {
    const readyNow = new FakeVideoTarget();
    readyNow.readyState = 3;
    readyNow.videoWidth = 1280;
    readyNow.videoHeight = 720;
    const immediateRes = await waitForDecodedVideoFrame(readyNow);
    assert.deepEqual(immediateRes, { ready: true, reason: 'ready' });

    let clearedTimers = 0;
    const fakeSetTimer = (_cb: () => void, _ms: number) => 42;
    const fakeClearTimer = (id: number) => {
      if (id === 42) clearedTimers += 1;
    };

    const delayed = new FakeVideoTarget();
    const delayedPromise = waitForDecodedVideoFrame(delayed, {
      timeoutMs: 2500,
      setTimer: fakeSetTimer,
      clearTimer: fakeClearTimer,
    });
    delayed.readyState = 2;
    delayed.videoWidth = 640;
    delayed.videoHeight = 360;
    delayed.emit('loadeddata');
    assert.deepEqual(await delayedPromise, { ready: true, reason: 'ready' });
    assert.equal(delayed.totalListeners(), 0);
    assert.equal(clearedTimers, 1);

    const errored = new FakeVideoTarget();
    const errPromise = waitForDecodedVideoFrame(errored, {
      timeoutMs: 2500,
      setTimer: fakeSetTimer,
      clearTimer: fakeClearTimer,
    });
    errored.error = { code: 3, message: 'PIPELINE_ERROR_DECODE' };
    errored.emit('error');
    assert.deepEqual(await errPromise, { ready: false, reason: 'error' });
    assert.equal(errored.totalListeners(), 0);
    assert.equal(clearedTimers, 2);

    let timeoutCb: (() => void) | null = null;
    const stuck = new FakeVideoTarget();
    const stuckPromise = waitForDecodedVideoFrame(stuck, {
      timeoutMs: 200,
      setTimer: (cb) => {
        timeoutCb = cb;
        return 99;
      },
      clearTimer: () => {},
    });
    assert.ok(timeoutCb !== null);
    (timeoutCb as () => void)();
    assert.deepEqual(await stuckPromise, { ready: false, reason: 'timeout' });
    assert.equal(stuck.totalListeners(), 0);
  });

  await check('6. CameraIntelligencePage.tsx uses single canonical recovery path with retained observations & loop guards', () => {
    const src = fs.readFileSync('src/pages/CameraIntelligencePage.tsx', 'utf8');
    // Uploaded File retained for clean Object URL recreation on decoder recovery
    assert.equal(src.includes('selectedFileRef.current = file;'), true);
    assert.equal(src.includes('const freshUrl = URL.createObjectURL(retainedFile);'), true);
    // Zero synchronous video.currentTime = 0 right after video.load()
    assert.equal(/video\.load\(\);\s*video\.currentTime\s*=\s*0/.test(src), false);
    // Single canonical recovery routine remounts PersistentVideoStage cleanly via videoStageKey
    assert.equal(src.includes('const recoverVideoDecoder = useCallback('), true);
    assert.equal(src.includes('key={videoStageKey}'), true);
    // Native event listener effect re-binds after remount
    assert.equal(src.includes('[videoUrl, videoStageKey, recordMediaDiagEvent, paintMediaDiagDom]'), true);
    // Synchronous diagnosticModeRef update fixes silent early-return when resuming from Smooth Video
    assert.equal(src.includes("diagnosticModeRef.current = 'yolo';"), true);
    // Monitor epoch prevents duplicate rVFC/rAF chains
    assert.equal(src.includes('const monitorEpoch = runEpochRef.current;'), true);
    // Retained observations explicitly flagged & old counts never shown as live current-frame counts
    assert.equal(src.includes('hasRetainedObservation'), true);
    assert.equal(src.includes('Retained Vehicles Counted'), true);
    // Shared observation remount guard preserved
    assert.equal(src.includes('if (!onSharedObservationChange || !telemetry) return;'), true);
    // Deferred blob URL revocation cleans up on unmount
    assert.equal(src.includes('scheduleBlobUrlRevoke'), true);
    assert.equal(src.includes('activeBlobUrlsRef.current.clear();'), true);
    // Exact 17 routes in App.tsx preserved
    const appSrc = fs.readFileSync('src/App.tsx', 'utf8');
    assert.equal((appSrc.match(/activeSection === '/g) ?? []).length, 17);
  });

  console.log(`VIDEO DECODER RECOVERY SUITE: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();
