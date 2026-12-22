import * as ort from 'onnxruntime-web';
import type {
  BoundingBox,
  CvModelInfo,
  CvVehicleClass,
  VehicleDetection,
} from './types.ts';
import {
  getModelClassProfile,
  toCoreVehicleClass,
  validateModelProfileCompatibility,
  type ModelClassProfile,
} from './modelProfiles.ts';

/**
 * Default pretrained YOLOv8n (COCO-80) ONNX weights hosted on Hugging Face Hub with CORS support.
 * Users may also load a local custom YOLOv8 .onnx file directly in the browser without uploading to any server.
 */
export const DEFAULT_YOLOV8N_ONNX_URL =
  'https://huggingface.co/Kalray/yolov8/resolve/main/yolov8n.onnx';

export const YOLO_INPUT_SIZE = 640;

/**
 * Strict COCO-80 class allowlist for road vehicles ONLY.
 * Explicitly excludes class 0 ("person") and all non-vehicle classes to enforce privacy-by-design.
 */
export const COCO_VEHICLE_CLASS_MAP: Record<number, CvVehicleClass> = {
  1: 'bicycle',
  2: 'car',
  3: 'motorcycle',
  5: 'bus',
  7: 'truck',
};

export const YOLOV8_MODEL_LIMITATIONS: string[] = [
  'Pretrained on COCO-80 (car, motorcycle, bus, truck, bicycle); Indian auto-rickshaws and e-rickshaws are not native COCO classes and may classify as car or motorcycle.',
  'Browser-side WASM/WebGPU inference speed depends on client hardware and video resolution (typically 2–12 FPS on CPU WASM, higher on WebGPU).',
  'Heavy rain, night headlight glare, motion blur, and severe multi-lane occlusion reduce detection recall.',
  'Monocular bounding boxes cannot measure absolute speed without a calibrated pixel-to-meter road-plane reference.',
];

export interface LetterboxTransform {
  scale: number;
  padX: number;
  padY: number;
  inputSize: number;
  srcWidth: number;
  srcHeight: number;
}

/**
 * Computes aspect-ratio-preserving letterbox geometry from source frame to YOLO 640x640 tensor.
 */
export function computeLetterboxTransform(
  srcWidth: number,
  srcHeight: number,
  inputSize = YOLO_INPUT_SIZE,
): LetterboxTransform {
  if (srcWidth <= 0 || srcHeight <= 0) {
    throw new Error(`Invalid frame dimensions for letterbox transform: ${srcWidth}x${srcHeight}`);
  }
  const scale = Math.min(inputSize / srcWidth, inputSize / srcHeight);
  const resizedW = Math.round(srcWidth * scale);
  const resizedH = Math.round(srcHeight * scale);
  const padX = Math.floor((inputSize - resizedW) / 2);
  const padY = Math.floor((inputSize - resizedH) / 2);
  return { scale, padX, padY, inputSize, srcWidth, srcHeight };
}

/**
 * Precomputed 0..255 -> [0..1] lookup table eliminates 1.23M floating-point divisions per frame.
 */
export const INV_255_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  INV_255_LUT[i] = i / 255;
}

const YOLO_PAD_NORMALIZED = 114 / 255;

/**
 * Converts raw RGBA frame pixels into an NCHW Float32Array [1, 3, 640, 640] normalized to [0, 1]
 * with standard YOLO 114-gray letterbox padding. Pure TypeScript (works in both Browser & Node tests).
 * Pass `outBuffer` to reuse a pre-allocated Float32Array and avoid 4.91 MB/frame GC churn.
 */
export function preprocessRgbaToYoloTensor(
  rgba: Uint8ClampedArray,
  srcWidth: number,
  srcHeight: number,
  inputSize = YOLO_INPUT_SIZE,
  outBuffer?: Float32Array,
): { tensorData: Float32Array; transform: LetterboxTransform } {
  if (rgba.length < srcWidth * srcHeight * 4) {
    throw new Error(
      `RGBA buffer length (${rgba.length}) is smaller than expected ${srcWidth * srcHeight * 4}.`,
    );
  }

  const transform = computeLetterboxTransform(srcWidth, srcHeight, inputSize);
  const planeSize = inputSize * inputSize;
  const requiredLen = 3 * planeSize;
  const tensorData =
    outBuffer && outBuffer.length === requiredLen
      ? outBuffer
      : new Float32Array(requiredLen);
  // Standard Ultralytics letterbox fill value = 114 / 255
  tensorData.fill(YOLO_PAD_NORMALIZED);

  const resizedW = Math.round(srcWidth * transform.scale);
  const resizedH = Math.round(srcHeight * transform.scale);
  const plane1 = planeSize;
  const plane2 = 2 * planeSize;

  for (let dy = 0; dy < resizedH; dy++) {
    const sy = Math.min(srcHeight - 1, Math.floor(dy / transform.scale));
    const dstY = dy + transform.padY;
    const dstRowOffset = dstY * inputSize;
    const srcRowOffset = sy * srcWidth;

    for (let dx = 0; dx < resizedW; dx++) {
      const sx = Math.min(srcWidth - 1, Math.floor(dx / transform.scale));
      const srcIdx = (srcRowOffset + sx) * 4;
      const dstPixel = dstRowOffset + dx + transform.padX;

      tensorData[dstPixel] = INV_255_LUT[rgba[srcIdx]];
      tensorData[plane1 + dstPixel] = INV_255_LUT[rgba[srcIdx + 1]];
      tensorData[plane2 + dstPixel] = INV_255_LUT[rgba[srcIdx + 2]];
    }
  }

  return { tensorData, transform };
}

/**
 * Fast linear pass converting pre-letterboxed `inputSize x inputSize` RGBA pixels (e.g., from
 * GPU-accelerated Canvas2D drawImage) into an NCHW Float32Array [1, 3, inputSize, inputSize].
 * Eliminates nearest-neighbor resize math and fill passes, and reuses `outBuffer` when provided.
 */
export function preprocessLetterboxedRgbaToYoloTensor(
  rgba: Uint8ClampedArray,
  inputSize = YOLO_INPUT_SIZE,
  outBuffer?: Float32Array,
): Float32Array {
  const planeSize = inputSize * inputSize;
  const expectedRgba = planeSize * 4;
  if (rgba.length < expectedRgba) {
    throw new Error(
      `Letterboxed RGBA buffer length (${rgba.length}) is smaller than expected ${expectedRgba}.`,
    );
  }

  const requiredLen = 3 * planeSize;
  const tensorData =
    outBuffer && outBuffer.length === requiredLen
      ? outBuffer
      : new Float32Array(requiredLen);
  const plane1 = planeSize;
  const plane2 = 2 * planeSize;

  for (let i = 0, j = 0; i < planeSize; i++, j += 4) {
    tensorData[i] = INV_255_LUT[rgba[j]];
    tensorData[plane1 + i] = INV_255_LUT[rgba[j + 1]];
    tensorData[plane2 + i] = INV_255_LUT[rgba[j + 2]];
  }

  return tensorData;
}

export function computeBoxIoU(a: BoundingBox, b: BoundingBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const interW = Math.max(0, x2 - x1);
  const interH = Math.max(0, y2 - y1);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;
  const unionArea = a.width * a.height + b.width * b.height - interArea;
  return unionArea > 0 ? interArea / unionArea : 0;
}

/**
 * Greedy class-aware Non-Maximum Suppression.
 */
export function applyNonMaxSuppression(
  detections: VehicleDetection[],
  iouThreshold = 0.45,
  maxDetections = 100,
): VehicleDetection[] {
  const sorted = [...detections].sort((a, b) => b.confidence - a.confidence);
  const kept: VehicleDetection[] = [];

  for (const cand of sorted) {
    let suppressed = false;
    for (const prev of kept) {
      if (computeBoxIoU(cand.bbox, prev.bbox) > iouThreshold) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) {
      kept.push(cand);
      if (kept.length >= maxDetections) break;
    }
  }

  return kept;
}

/**
 * Decodes raw YOLOv8 ONNX output tensor (`[1, 84, N]` or `[1, N, 84]`) into road-vehicle detections
 * mapped back into source video pixel coordinates, followed by NMS.
 */
export function decodeYoloV8Output(params: {
  outputData: Float32Array;
  dims: readonly number[];
  transform: LetterboxTransform;
  confidenceThreshold?: number;
  iouThreshold?: number;
  classProfile?: ModelClassProfile;
}): VehicleDetection[] {
  const {
    outputData,
    dims,
    transform,
    confidenceThreshold = 0.35,
    iouThreshold = 0.45,
    classProfile = getModelClassProfile('coco80_yolov8n'),
  } = params;

  if (dims.length !== 3 || dims[0] !== 1) {
    throw new Error(`Unexpected YOLOv8 output tensor shape: [${dims.join(', ')}]`);
  }

  const dim1 = dims[1];
  const dim2 = dims[2];

  // Support both channels-first [1, 84, 8400] (standard Ultralytics export) and [1, 8400, 84]
  let channelsFirst: boolean;
  let numAttrs: number;
  let numBoxes: number;

  if (dim1 === 84 && dim2 !== 84) {
    channelsFirst = true;
    numAttrs = dim1;
    numBoxes = dim2;
  } else if (dim2 === 84 && dim1 !== 84) {
    channelsFirst = false;
    numAttrs = dim2;
    numBoxes = dim1;
  } else if (dim1 >= 11 && dim1 <= 120 && dim2 > dim1) {
    channelsFirst = true;
    numAttrs = dim1;
    numBoxes = dim2;
  } else if (dim2 >= 11 && dim2 <= 120 && dim1 > dim2) {
    channelsFirst = false;
    numAttrs = dim2;
    numBoxes = dim1;
  } else {
    throw new Error(`Unsupported YOLOv8 output layout: [${dims.join(', ')}]`);
  }

  const numClasses = numAttrs - 4;
  const compat = validateModelProfileCompatibility(classProfile, numClasses);
  if (!compat.compatible) {
    throw new Error(compat.error ?? `Model has only ${numClasses} classes; incompatible with ${classProfile.name}.`);
  }

  const getAttr = (boxIdx: number, attrIdx: number): number =>
    channelsFirst
      ? outputData[attrIdx * numBoxes + boxIdx]
      : outputData[boxIdx * numAttrs + attrIdx];

  const vehicleClassIds = Object.keys(classProfile.classIdMap).map(Number);
  const rawDetections: VehicleDetection[] = [];

  for (let i = 0; i < numBoxes; i++) {
    let bestClassId = -1;
    let bestScore = confidenceThreshold;

    for (const clsId of vehicleClassIds) {
      if (clsId >= numClasses) continue;
      const score = getAttr(i, 4 + clsId);
      if (score >= bestScore) {
        bestScore = score;
        bestClassId = clsId;
      }
    }

    if (bestClassId < 0) continue;

    // YOLOv8 outputs center-x, center-y, width, height in 640x640 (or normalized [0..1]) space
    let cx = getAttr(i, 0);
    let cy = getAttr(i, 1);
    let w = getAttr(i, 2);
    let h = getAttr(i, 3);

    // Handle normalized coordinates if an exported ONNX variant outputs [0..1]
    if (cx <= 1.5 && cy <= 1.5 && w <= 1.5 && h <= 1.5) {
      cx *= transform.inputSize;
      cy *= transform.inputSize;
      w *= transform.inputSize;
      h *= transform.inputSize;
    }

    const x1Model = cx - w / 2;
    const y1Model = cy - h / 2;
    const x2Model = cx + w / 2;
    const y2Model = cy + h / 2;

    const x1 = Math.max(0, Math.min(transform.srcWidth, (x1Model - transform.padX) / transform.scale));
    const y1 = Math.max(0, Math.min(transform.srcHeight, (y1Model - transform.padY) / transform.scale));
    const x2 = Math.max(0, Math.min(transform.srcWidth, (x2Model - transform.padX) / transform.scale));
    const y2 = Math.max(0, Math.min(transform.srcHeight, (y2Model - transform.padY) / transform.scale));

    const bw = x2 - x1;
    const bh = y2 - y1;
    if (bw < 6 || bh < 6) continue;

    const rawLabel = classProfile.classIdMap[bestClassId];
    rawDetections.push({
      classId: bestClassId,
      vehicleClass: toCoreVehicleClass(rawLabel),
      rawLabel,
      confidence: Number(Math.min(1, bestScore).toFixed(3)),
      bbox: {
        x: Math.round(x1),
        y: Math.round(y1),
        width: Math.round(bw),
        height: Math.round(bh),
      },
      centroid: {
        x: x1 + bw / 2,
        y: y1 + bh / 2,
      },
    });
  }

  return applyNonMaxSuppression(rawDetections, iouThreshold);
}

/**
 * Browser-side ONNX Runtime Web YOLOv8n vehicle detection engine.
 * Never fabricates detections when unloaded or when inference fails.
 */
export class OnnxYoloVehicleDetector {
  private session: ort.InferenceSession | null = null;
  private inputName = 'images';
  private outputName = 'output0';
  private modelInfo: CvModelInfo | null = null;
  private activeProfile: ModelClassProfile = getModelClassProfile('coco80_yolov8n');
  private reusableTensorData: Float32Array | null = null;

  public isReady(): boolean {
    return this.session !== null && this.modelInfo !== null;
  }

  public getModelInfo(): CvModelInfo | null {
    return this.modelInfo;
  }

  public getActiveProfile(): ModelClassProfile {
    return this.activeProfile;
  }

  public async dispose(): Promise<void> {
    if (this.session) {
      try {
        await this.session.release();
      } catch {
        // ignore release error
      }
      this.session = null;
    }
    this.reusableTensorData = null;
    this.modelInfo = null;
  }

  /**
   * Loads real pretrained YOLOv8n ONNX weights from URL or a local ArrayBuffer (user-provided .onnx).
   */
  public async load(options?: {
    modelUrl?: string;
    modelBuffer?: ArrayBuffer;
    modelLabel?: string;
    profileId?: ModelClassProfile['id'];
    preferredProvider?: 'auto' | 'webgpu' | 'wasm';
    onProgress?: (progressPct: number, detail: string) => void;
  }): Promise<CvModelInfo> {
    await this.dispose();

    const profile = getModelClassProfile(options?.profileId);
    this.activeProfile = profile;
    const modelUrl = options?.modelUrl ?? DEFAULT_YOLOV8N_ONNX_URL;
    const onProgress = options?.onProgress;
    const preferredProvider = options?.preferredProvider ?? 'auto';

    // Point ONNX Runtime Web to locally hosted /ort/ WASM runtime assets
    ort.env.wasm.wasmPaths = '/ort/';
    ort.env.wasm.numThreads = 1; // Safe without requiring COOP/COEP SharedArrayBuffer headers

    let bytes: Uint8Array;
    if (options?.modelBuffer) {
      onProgress?.(40, 'Validating local ONNX weights buffer...');
      if (options.modelBuffer.byteLength < 1024) {
        throw new Error('Selected ONNX model file is too small or corrupt.');
      }
      bytes = new Uint8Array(options.modelBuffer);
    } else {
      onProgress?.(10, 'Downloading pretrained YOLOv8n (COCO-80) ONNX weights...');
      const controller = new AbortController();
      const timeoutId = globalThis.setTimeout(() => controller.abort(), 45_000);
      try {
        let response: Response;
        try {
          response = await fetch(modelUrl, { signal: controller.signal });
        } catch (fetchErr) {
          const isAbort = fetchErr instanceof Error && fetchErr.name === 'AbortError';
          throw new Error(
            isAbort
              ? 'Timed out downloading pretrained YOLOv8n weights (45s). Check network connection or load a local .onnx file.'
              : `Network/CORS error downloading YOLOv8n weights from ${modelUrl}. You can also load a local .onnx file.`,
            { cause: fetchErr },
          );
        }

        if (!response.ok) {
          throw new Error(
            `Failed to download pretrained ONNX model (${response.status} ${response.statusText}) from ${modelUrl}.`,
          );
        }

        const contentLength = Number(response.headers.get('content-length') || 0);
        if (response.body && contentLength > 0) {
          const reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let received = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              chunks.push(value);
              received += value.byteLength;
              const pct = Math.min(78, 10 + Math.round((received / contentLength) * 68));
              const mbDone = (received / (1024 * 1024)).toFixed(1);
              const mbTotal = (contentLength / (1024 * 1024)).toFixed(1);
              onProgress?.(pct, `Downloading YOLOv8n weights (${mbDone} / ${mbTotal} MB)...`);
            }
          }
          bytes = new Uint8Array(received);
          let offset = 0;
          for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
          }
        } else {
          const buf = await response.arrayBuffer();
          bytes = new Uint8Array(buf);
        }

        if (bytes.byteLength < 1024) {
          throw new Error('Downloaded ONNX model payload is empty or invalid.');
        }
      } finally {
        globalThis.clearTimeout(timeoutId);
      }
    }

    onProgress?.(85, `Initializing ONNX Runtime Web (${preferredProvider.toUpperCase()})...`);

    let executionProvider: 'webgpu' | 'wasm' = 'wasm';
    let hasWebGpuAdapter = false;
    if (preferredProvider !== 'wasm' && typeof navigator !== 'undefined' && 'gpu' in navigator) {
      try {
        const gpuApi = (navigator as Navigator & { gpu?: { requestAdapter?: () => Promise<unknown> } }).gpu;
        const adapter = await gpuApi?.requestAdapter?.();
        hasWebGpuAdapter = Boolean(adapter);
      } catch {
        hasWebGpuAdapter = false;
      }
    }

    const initStartMs = performance.now();
    if (preferredProvider !== 'wasm' && hasWebGpuAdapter) {
      try {
        this.session = await ort.InferenceSession.create(bytes, {
          executionProviders: ['webgpu', 'wasm'],
          graphOptimizationLevel: 'all',
        });
        executionProvider = 'webgpu';
      } catch {
        // Cleanly fall back to CPU WASM if WebGPU session creation fails
        this.session = await ort.InferenceSession.create(bytes, {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all',
        });
        executionProvider = 'wasm';
      }
    } else {
      this.session = await ort.InferenceSession.create(bytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      executionProvider = 'wasm';
    }
    const initMs = Number((performance.now() - initStartMs).toFixed(1));

    this.inputName = this.session.inputNames[0] ?? 'images';
    this.outputName = this.session.outputNames[0] ?? 'output0';

    this.modelInfo = {
      id: `${profile.id}-onnx`,
      profileId: profile.id,
      name: options?.modelLabel ?? profile.name,
      runtime: 'onnxruntime-web',
      executionProvider,
      weightsUrl: options?.modelBuffer ? 'local-file-upload' : modelUrl,
      inputSize: YOLO_INPUT_SIZE,
      supportedClasses: ['car', 'motorcycle', 'bus', 'truck', 'bicycle'],
      supportsAutoRickshaw: profile.supportsAutoRickshaw,
      privacyGuarantee: profile.privacyNote,
      limitations: profile.limitations,
      initMs,
    };

    onProgress?.(100, `Model ready (${executionProvider.toUpperCase()}, ${Math.round(initMs)} ms init)`);
    return this.modelInfo;
  }

  private getReusableTensorBuffer(inputSize = YOLO_INPUT_SIZE): Float32Array {
    const required = 3 * inputSize * inputSize;
    if (!this.reusableTensorData || this.reusableTensorData.length !== required) {
      this.reusableTensorData = new Float32Array(required);
    }
    return this.reusableTensorData;
  }

  /**
   * Runs ONNX Runtime Web inference using an already normalized NCHW Float32 tensor
   * (e.g., returned from the dedicated preprocessing Web Worker).
   */
  public async detectPreprocessedTensor(params: {
    tensorData: Float32Array;
    transform: LetterboxTransform;
    confidenceThreshold?: number;
    preprocessMs?: number;
  }): Promise<{ detections: VehicleDetection[]; inferenceMs: number; preprocessMs: number }> {
    if (!this.session || !this.modelInfo) {
      throw new Error(
        'Vehicle detection model is not loaded. Load YOLOv8n ONNX weights before running inference.',
      );
    }

    const { tensorData, transform, confidenceThreshold = 0.35, preprocessMs = 0 } = params;
    const t0 = performance.now();
    const inputSize = transform.inputSize;
    const inputTensor = new ort.Tensor('float32', tensorData, [
      1,
      3,
      inputSize,
      inputSize,
    ]);

    const feeds: Record<string, ort.Tensor> = {
      [this.inputName]: inputTensor,
    };

    let results: Record<string, ort.Tensor> | null = null;
    try {
      results = await this.session.run(feeds);
      const outputTensor = results[this.outputName] ?? Object.values(results)[0];
      if (!outputTensor || !(outputTensor.data instanceof Float32Array)) {
        throw new Error('ONNX inference returned missing or non-Float32 output tensor.');
      }

      const detections = decodeYoloV8Output({
        outputData: outputTensor.data,
        dims: outputTensor.dims,
        transform,
        confidenceThreshold,
        classProfile: this.activeProfile,
      });

      const runMs = performance.now() - t0;
      const inferenceMs = Number((runMs + preprocessMs).toFixed(1));
      return { detections, inferenceMs, preprocessMs: Number(preprocessMs.toFixed(1)) };
    } finally {
      inputTensor.dispose?.();
      if (results) {
        for (const tensor of Object.values(results)) {
          tensor?.dispose?.();
        }
      }
    }
  }

  /**
   * Fast path for GPU-letterboxed 640x640 RGBA buffers using the reused NCHW tensor buffer
   * and INV_255 lookup table. Zero per-frame Float32Array allocation on the main thread.
   */
  public async detectLetterboxedFrame(params: {
    rgba: Uint8ClampedArray;
    transform: LetterboxTransform;
    confidenceThreshold?: number;
  }): Promise<{ detections: VehicleDetection[]; inferenceMs: number; preprocessMs: number }> {
    if (!this.session || !this.modelInfo) {
      throw new Error(
        'Vehicle detection model is not loaded. Load YOLOv8n ONNX weights before running inference.',
      );
    }

    const prepStart = performance.now();
    const outBuffer = this.getReusableTensorBuffer(params.transform.inputSize);
    const tensorData = preprocessLetterboxedRgbaToYoloTensor(
      params.rgba,
      params.transform.inputSize,
      outBuffer,
    );
    const preprocessMs = performance.now() - prepStart;

    return this.detectPreprocessedTensor({
      tensorData,
      transform: params.transform,
      confidenceThreshold: params.confidenceThreshold,
      preprocessMs,
    });
  }

  /**
   * Runs real neural network inference on extracted RGBA frame pixels.
   * Throws an explicit error if the model is not loaded.
   */
  public async detectFrame(
    imageData: { data: Uint8ClampedArray; width: number; height: number },
    confidenceThreshold = 0.35,
  ): Promise<{ detections: VehicleDetection[]; inferenceMs: number }> {
    if (!this.session || !this.modelInfo) {
      throw new Error(
        'Vehicle detection model is not loaded. Load YOLOv8n ONNX weights before running inference.',
      );
    }

    const prepStart = performance.now();
    const outBuffer = this.getReusableTensorBuffer(YOLO_INPUT_SIZE);
    const { tensorData, transform } = preprocessRgbaToYoloTensor(
      imageData.data,
      imageData.width,
      imageData.height,
      YOLO_INPUT_SIZE,
      outBuffer,
    );
    const preprocessMs = performance.now() - prepStart;

    const { detections, inferenceMs } = await this.detectPreprocessedTensor({
      tensorData,
      transform,
      confidenceThreshold,
      preprocessMs,
    });
    return { detections, inferenceMs };
  }
}
