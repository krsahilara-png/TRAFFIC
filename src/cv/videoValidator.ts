import type {
  VideoFileDescriptor,
  VideoMetadata,
  VideoValidationResult,
} from './types.ts';
import {
  YOLO_INPUT_SIZE,
  computeLetterboxTransform,
  type LetterboxTransform,
} from './yoloDetector.ts';

export const MAX_VIDEO_FILE_BYTES = 250 * 1024 * 1024; // 250 MB client-side local processing limit
export const MIN_VIDEO_DURATION_SEC = 0.5;
export const MAX_VIDEO_DURATION_SEC = 1800; // 30 minutes
export const MIN_VIDEO_WIDTH = 160;
export const MIN_VIDEO_HEIGHT = 120;

const ALLOWED_MIME_TYPES = new Set([
  'video/mp4',
  'video/webm',
  'video/ogg',
  'video/quicktime',
  'video/x-matroska',
]);

const ALLOWED_EXTENSIONS = new Set(['.mp4', '.webm', '.ogv', '.ogg', '.mov', '.m4v', '.mkv']);

function extractExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return idx >= 0 ? fileName.slice(idx).toLowerCase() : '';
}

/**
 * Validates file format and size BEFORE creating an object URL or loading into <video>.
 */
export function validateVideoFile(file: VideoFileDescriptor): VideoValidationResult {
  if (!file || typeof file.name !== 'string' || file.name.trim().length === 0) {
    return { ok: false, code: 'INVALID_FORMAT', error: 'No video file provided.' };
  }

  if (!Number.isFinite(file.sizeBytes) || file.sizeBytes <= 0) {
    return { ok: false, code: 'EMPTY_FILE', error: 'Uploaded video file is empty (0 bytes).' };
  }

  if (file.sizeBytes > MAX_VIDEO_FILE_BYTES) {
    const mb = (file.sizeBytes / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      code: 'FILE_TOO_LARGE',
      error: `Video file is ${mb} MB, exceeding the 250 MB browser processing limit.`,
    };
  }

  const ext = extractExtension(file.name);
  const mime = (file.type || '').toLowerCase().split(';')[0].trim();

  const mimeAllowed = mime !== '' && ALLOWED_MIME_TYPES.has(mime);
  const extAllowed = ext !== '' && ALLOWED_EXTENSIONS.has(ext);

  if (!mimeAllowed && !extAllowed) {
    return {
      ok: false,
      code: 'INVALID_FORMAT',
      error: `Unsupported video format (${mime || ext || 'unknown'}). Upload MP4, WebM, OGG, or MOV traffic video.`,
    };
  }

  // Reject explicit non-video MIME types (e.g., an image or text renamed to .mp4)
  if (mime !== '' && !mime.startsWith('video/')) {
    return {
      ok: false,
      code: 'INVALID_FORMAT',
      error: `File MIME type "${mime}" is not a valid video stream.`,
    };
  }

  return { ok: true };
}

/**
 * Validates decoded video metadata (duration and pixel resolution) after loadedmetadata fires.
 */
export function validateVideoMetadata(meta: Pick<VideoMetadata, 'durationSeconds' | 'width' | 'height'>): VideoValidationResult {
  if (
    !Number.isFinite(meta.durationSeconds) ||
    meta.durationSeconds < MIN_VIDEO_DURATION_SEC
  ) {
    return {
      ok: false,
      code: 'INVALID_DURATION',
      error: `Video duration must be at least ${MIN_VIDEO_DURATION_SEC}s (got ${String(meta.durationSeconds)}s).`,
    };
  }

  if (meta.durationSeconds > MAX_VIDEO_DURATION_SEC) {
    return {
      ok: false,
      code: 'INVALID_DURATION',
      error: `Video duration (${Math.round(meta.durationSeconds)}s) exceeds the ${MAX_VIDEO_DURATION_SEC}s (30-minute) browser analysis limit.`,
    };
  }

  if (
    !Number.isInteger(meta.width) ||
    !Number.isInteger(meta.height) ||
    meta.width < MIN_VIDEO_WIDTH ||
    meta.height < MIN_VIDEO_HEIGHT
  ) {
    return {
      ok: false,
      code: 'INVALID_RESOLUTION',
      error: `Video resolution ${meta.width}x${meta.height} is below the minimum ${MIN_VIDEO_WIDTH}x${MIN_VIDEO_HEIGHT} required for vehicle detection.`,
    };
  }

  return { ok: true };
}

export interface VideoFrameGuardLike {
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  seeking?: boolean;
  error?: { code?: number; message?: string } | null;
  networkState?: number;
  currentSrc?: string;
  src?: string;
  srcObject?: unknown;
}

export interface DecoderRecoveryState {
  stageKey: number;
  hasError: boolean;
  isDecodeError: boolean;
  isRecovering: boolean;
  decodeErrorCount: number;
  lastErrorStageKey: number | null;
  lastErrorCode: number | null;
  lastErrorMessage: string | null;
  recoveryAttempts: number;
}

export const MAX_RECOMMENDED_DECODE_RETRIES = 2;

export function createDecoderRecoveryState(): DecoderRecoveryState {
  return {
    stageKey: 0,
    hasError: false,
    isDecodeError: false,
    isRecovering: false,
    decodeErrorCount: 0,
    lastErrorStageKey: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    recoveryAttempts: 0,
  };
}

export function isDecodeMediaError(
  error: { code?: number; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.code === 3) return true;
  const msg = String(error.message ?? '').toUpperCase();
  return msg.includes('MEDIA_ERR_DECODE') || msg.includes('PIPELINE_ERROR_DECODE');
}

export function canExtractFrameFromVideo(
  video: VideoFrameGuardLike | null | undefined,
  options?: { mediaErrorActive?: boolean; isRecovering?: boolean },
): { ok: boolean; reason: string | null } {
  if (!video) return { ok: false, reason: 'No video element attached.' };
  if (options?.mediaErrorActive) {
    return { ok: false, reason: 'Video decoder error is active.' };
  }
  if (options?.isRecovering) {
    return { ok: false, reason: 'Video decoder recovery is in progress.' };
  }
  if (video.error) {
    return { ok: false, reason: `Video element reported error code ${video.error.code ?? 'unknown'}.` };
  }
  if (video.seeking) {
    return { ok: false, reason: 'Video element is currently seeking.' };
  }
  if (video.networkState === 3 && !video.srcObject) {
    return { ok: false, reason: 'Video element has no active media source (NETWORK_NO_SOURCE).' };
  }
  if (video.readyState < 2) {
    return { ok: false, reason: `Video frame not decoded yet (readyState=${video.readyState}).` };
  }
  if (video.videoWidth < MIN_VIDEO_WIDTH || video.videoHeight < MIN_VIDEO_HEIGHT) {
    return {
      ok: false,
      reason: `Video dimensions ${video.videoWidth}x${video.videoHeight} are below ${MIN_VIDEO_WIDTH}x${MIN_VIDEO_HEIGHT}.`,
    };
  }
  return { ok: true, reason: null };
}

export function transitionDecoderOnError(
  state: DecoderRecoveryState,
  error: { code?: number; message?: string } | null | undefined,
  formattedError: string,
): { nextState: DecoderRecoveryState; ignoredDuplicate: boolean; isDecode: boolean } {
  // Ignore duplicate trailing error events emitted by the exact same failed video element instance.
  if (state.hasError && state.lastErrorStageKey === state.stageKey) {
    return { nextState: state, ignoredDuplicate: true, isDecode: state.isDecodeError };
  }
  const isDecode = isDecodeMediaError(error) || formattedError.toUpperCase().includes('MEDIA_ERR_DECODE') || formattedError.toUpperCase().includes('PIPELINE_ERROR_DECODE');
  return {
    ignoredDuplicate: false,
    isDecode,
    nextState: {
      ...state,
      hasError: true,
      isDecodeError: isDecode,
      isRecovering: false,
      decodeErrorCount: isDecode ? state.decodeErrorCount + 1 : state.decodeErrorCount,
      lastErrorStageKey: state.stageKey,
      lastErrorCode: typeof error?.code === 'number' ? error.code : null,
      lastErrorMessage: formattedError,
    },
  };
}

export function transitionDecoderOnReloadStart(state: DecoderRecoveryState): DecoderRecoveryState {
  return {
    ...state,
    stageKey: state.stageKey + 1,
    hasError: false,
    isDecodeError: false,
    isRecovering: true,
    recoveryAttempts: state.recoveryAttempts + 1,
  };
}

export function transitionDecoderOnFrameReady(state: DecoderRecoveryState): DecoderRecoveryState {
  return {
    ...state,
    hasError: false,
    isDecodeError: false,
    isRecovering: false,
  };
}

export function transitionDecoderOnNewFile(state: DecoderRecoveryState): DecoderRecoveryState {
  return {
    stageKey: state.stageKey + 1,
    hasError: false,
    isDecodeError: false,
    isRecovering: false,
    decodeErrorCount: 0,
    lastErrorStageKey: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    recoveryAttempts: 0,
  };
}

export function formatDecodeRecoveryMessage(params: {
  mediaErrStr: string;
  decodeErrorCount: number;
  isDecode: boolean;
}): string {
  const { mediaErrStr, decodeErrorCount, isDecode } = params;
  if (!isDecode) {
    return mediaErrStr
      ? `Video playback error: ${mediaErrStr}. Confirm codec support (H.264/AAC MP4, VP8/VP9 WebM, or OGG) or inspect the Media Diagnostics panel below.`
      : 'Browser emitted a video error event without a MediaError code. Inspect the Media Diagnostics panel below.';
  }
  if (decodeErrorCount >= MAX_RECOMMENDED_DECODE_RETRIES) {
    return `Video decoder failed repeatedly (${decodeErrorCount}×: ${mediaErrStr}). Previously accepted counts remain retained (not live). Try Switch to Smooth Video, Reload Video, or re-encode the clip as standard H.264/AAC MP4 (yuv420p) or VP8/VP9 WebM.`;
  }
  return `Video decoder interrupted (${mediaErrStr}). Inference paused and prior counts retained. Click Reload Video to rebuild the decoder or Switch to Smooth Video.`;
}

export interface WaitVideoTargetLike {
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  error?: { code?: number; message?: string } | null;
  addEventListener: (type: string, listener: () => void, options?: { once?: boolean }) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

/**
 * Waits until a video element has a decoded playable frame (readyState >= 2, valid dimensions, no error).
 * Rejects/returns { ready: false } immediately on 'error' or timeout, and always cleans up listeners & timers.
 */
export async function waitForDecodedVideoFrame(
  video: WaitVideoTargetLike,
  options?: {
    timeoutMs?: number;
    setTimer?: (cb: () => void, ms: number) => number;
    clearTimer?: (id: number) => void;
  },
): Promise<{ ready: boolean; reason: 'ready' | 'error' | 'timeout' }> {
  if (video.error) {
    return { ready: false, reason: 'error' };
  }
  if (video.readyState >= 2 && video.videoWidth >= MIN_VIDEO_WIDTH && video.videoHeight >= MIN_VIDEO_HEIGHT) {
    return { ready: true, reason: 'ready' };
  }
  const timeoutMs = options?.timeoutMs ?? 2500;
  const setTimer =
    options?.setTimer ??
    ((cb: () => void, ms: number) =>
      (typeof window !== 'undefined' ? window.setTimeout(cb, ms) : Number(setTimeout(cb, ms))));
  const clearTimer =
    options?.clearTimer ??
    ((id: number) => {
      if (typeof window !== 'undefined') window.clearTimeout(id);
      else clearTimeout(id);
    });

  return new Promise<{ ready: boolean; reason: 'ready' | 'error' | 'timeout' }>((resolve) => {
    let settled = false;
    let timerId: number | null = null;

    const cleanup = () => {
      video.removeEventListener('loadeddata', onFrameReady);
      video.removeEventListener('canplay', onFrameReady);
      video.removeEventListener('error', onError);
      if (timerId !== null) {
        clearTimer(timerId);
        timerId = null;
      }
    };

    const finish = (result: { ready: boolean; reason: 'ready' | 'error' | 'timeout' }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onFrameReady = () => {
      if (video.error) {
        finish({ ready: false, reason: 'error' });
        return;
      }
      if (
        video.readyState >= 2 &&
        video.videoWidth >= MIN_VIDEO_WIDTH &&
        video.videoHeight >= MIN_VIDEO_HEIGHT
      ) {
        finish({ ready: true, reason: 'ready' });
      }
    };

    const onError = () => {
      finish({ ready: false, reason: 'error' });
    };

    video.addEventListener('loadeddata', onFrameReady);
    video.addEventListener('canplay', onFrameReady);
    video.addEventListener('error', onError, { once: true });

    timerId = setTimer(() => {
      if (video.error) {
        finish({ ready: false, reason: 'error' });
      } else if (
        video.readyState >= 2 &&
        video.videoWidth >= MIN_VIDEO_WIDTH &&
        video.videoHeight >= MIN_VIDEO_HEIGHT
      ) {
        finish({ ready: true, reason: 'ready' });
      } else {
        finish({ ready: false, reason: 'timeout' });
      }
    }, timeoutMs);
  });
}

/**
 * Extracts raw RGBA ImageData from an active HTMLVideoElement onto an offscreen canvas.
 * Throws cleanly if the video has an error, is seeking, or has not decoded a playable frame.
 */
export function extractFrameFromVideo(
  video: HTMLVideoElement,
  scratchCanvas: HTMLCanvasElement,
): { imageData: ImageData; width: number; height: number; timestampSec: number } {
  const guard = canExtractFrameFromVideo(video);
  if (!guard.ok) {
    throw new Error(guard.reason ?? 'Video frame not ready for extraction.');
  }
  const width = video.videoWidth;
  const height = video.videoHeight;

  if (scratchCanvas.width !== width || scratchCanvas.height !== height) {
    scratchCanvas.width = width;
    scratchCanvas.height = height;
  }

  const ctx = scratchCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Unable to acquire 2D canvas context for video frame extraction.');
  }

  ctx.drawImage(video, 0, 0, width, height);
  const imageData = ctx.getImageData(0, 0, width, height);
  return {
    imageData,
    width,
    height,
    timestampSec: Number.isFinite(video.currentTime) ? video.currentTime : 0,
  };
}

/**
 * Extracts a pre-letterboxed `inputSize x inputSize` RGBA frame directly via GPU-accelerated
 * Canvas2D `drawImage()`. Cuts readback bandwidth ~2.25x for 1280x720 (and ~5x for 1080p) while
 * preserving exact aspect-ratio geometry for accurate bounding-box remapping back to source size.
 */
export function extractLetterboxedFrameFromVideo(
  video: HTMLVideoElement,
  scratchCanvas: HTMLCanvasElement,
  inputSize = YOLO_INPUT_SIZE,
): {
  rgba: Uint8ClampedArray;
  srcWidth: number;
  srcHeight: number;
  transform: LetterboxTransform;
  timestampSec: number;
  extractMs: number;
} {
  const guard = canExtractFrameFromVideo(video);
  if (!guard.ok) {
    throw new Error(guard.reason ?? 'Video frame not ready for extraction.');
  }
  const srcWidth = video.videoWidth;
  const srcHeight = video.videoHeight;

  const t0 = performance.now();
  if (scratchCanvas.width !== inputSize || scratchCanvas.height !== inputSize) {
    scratchCanvas.width = inputSize;
    scratchCanvas.height = inputSize;
  }

  const ctx = scratchCanvas.getContext('2d', { willReadFrequently: true, alpha: false });
  if (!ctx) {
    throw new Error('Unable to acquire 2D canvas context for letterboxed video frame extraction.');
  }

  const transform = computeLetterboxTransform(srcWidth, srcHeight, inputSize);
  const resizedW = Math.round(srcWidth * transform.scale);
  const resizedH = Math.round(srcHeight * transform.scale);

  // Standard YOLO 114-gray letterbox fill (#727272)
  ctx.fillStyle = '#727272';
  ctx.fillRect(0, 0, inputSize, inputSize);
  ctx.drawImage(video, 0, 0, srcWidth, srcHeight, transform.padX, transform.padY, resizedW, resizedH);

  const imageData = ctx.getImageData(0, 0, inputSize, inputSize);
  const expectedRgba = inputSize * inputSize * 4;
  if (imageData.data.length < expectedRgba) {
    throw new Error(
      `Canvas getImageData returned invalid RGBA buffer length (${imageData.data.length}), expected ${expectedRgba}.`,
    );
  }
  return {
    rgba: imageData.data,
    srcWidth,
    srcHeight,
    transform,
    timestampSec: Number.isFinite(video.currentTime) ? video.currentTime : 0,
    extractMs: Number((performance.now() - t0).toFixed(2)),
  };
}

export type CvPipelineUiStatus =
  | 'idle'
  | 'validating'
  | 'ready'
  | 'processing'
  | 'paused'
  | 'stopped'
  | 'completed'
  | 'error';

export function evaluateCvPipelineReadiness(params: {
  hasVideoUrl: boolean;
  videoMeta: VideoMetadata | null;
  modelStatus: 'idle' | 'loading' | 'ready' | 'error';
  processingStatus: CvPipelineUiStatus;
}): {
  videoReady: boolean;
  modelReady: boolean;
  canStartDetection: boolean;
  blockingReason: string | null;
} {
  const { hasVideoUrl, videoMeta, modelStatus, processingStatus } = params;
  const videoReady = Boolean(
    hasVideoUrl &&
      videoMeta &&
      videoMeta.width >= MIN_VIDEO_WIDTH &&
      videoMeta.height >= MIN_VIDEO_HEIGHT &&
      videoMeta.durationSeconds >= MIN_VIDEO_DURATION_SEC &&
      processingStatus !== 'idle' &&
      processingStatus !== 'validating' &&
      processingStatus !== 'error',
  );
  const modelReady = modelStatus === 'ready';
  const canStartDetection = videoReady && modelReady;

  let blockingReason: string | null = null;
  if (!modelReady && !videoReady) {
    blockingReason =
      modelStatus === 'loading'
        ? 'Downloading/initializing YOLOv8n ONNX model and waiting for a valid traffic video...'
        : 'Load the YOLOv8n ONNX model and upload a valid MP4/WebM/MOV traffic video to enable detection.';
  } else if (!modelReady) {
    blockingReason =
      modelStatus === 'loading'
        ? 'YOLOv8n ONNX model is still loading...'
        : modelStatus === 'error'
          ? 'ONNX model failed to load. Retry loading YOLOv8n or select a local .onnx weights file.'
          : 'Load the YOLOv8n ONNX model to enable Start Real Detection.';
  } else if (!videoReady) {
    blockingReason =
      processingStatus === 'validating'
        ? 'Decoding video metadata and dimensions...'
        : processingStatus === 'error'
          ? 'Uploaded video failed validation or decoding. Upload a valid MP4/WebM/MOV video.'
          : 'Upload a valid traffic video (at least 160x120 resolution and 0.5s duration) to enable Start Real Detection.';
  }

  return {
    videoReady,
    modelReady,
    canStartDetection,
    blockingReason,
  };
}

