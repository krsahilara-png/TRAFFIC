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

/**
 * Extracts raw RGBA ImageData from an active HTMLVideoElement onto an offscreen canvas.
 * Throws cleanly if the video has not decoded a playable frame.
 */
export function extractFrameFromVideo(
  video: HTMLVideoElement,
  scratchCanvas: HTMLCanvasElement,
): { imageData: ImageData; width: number; height: number; timestampSec: number } {
  const width = video.videoWidth;
  const height = video.videoHeight;

  if (video.readyState < 2 || width < MIN_VIDEO_WIDTH || height < MIN_VIDEO_HEIGHT) {
    throw new Error(
      `Video frame not ready for extraction (readyState=${video.readyState}, ${width}x${height}).`,
    );
  }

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
  const srcWidth = video.videoWidth;
  const srcHeight = video.videoHeight;

  if (video.readyState < 2 || srcWidth < MIN_VIDEO_WIDTH || srcHeight < MIN_VIDEO_HEIGHT) {
    throw new Error(
      `Video frame not ready for extraction (readyState=${video.readyState}, ${srcWidth}x${srcHeight}).`,
    );
  }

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

