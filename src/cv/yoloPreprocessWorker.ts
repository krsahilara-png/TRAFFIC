/// <reference lib="webworker" />

/**
 * Dedicated Web Worker for zero-allocation RGBA -> NCHW Float32 YOLOv8 tensor conversion.
 * Keeps CPU pixel normalization off the browser UI thread using Transferable ArrayBuffers.
 */

const INV_255 = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  INV_255[i] = i / 255;
}

interface PreprocessRequest {
  id: number;
  rgbaBuffer: ArrayBuffer;
  inputSize: number;
  fillGrayValue?: number;
}

self.onmessage = (event: MessageEvent<PreprocessRequest>) => {
  const { id, rgbaBuffer, inputSize } = event.data;
  const rgba = new Uint8ClampedArray(rgbaBuffer);
  const planeSize = inputSize * inputSize;
  const tensorData = new Float32Array(3 * planeSize);
  const p0 = 0;
  const p1 = planeSize;
  const p2 = planeSize * 2;

  // Tight linear pass over pre-letterboxed RGBA pixels with precomputed INV_255 LUT
  for (let i = 0, j = 0; i < planeSize; i++, j += 4) {
    tensorData[p0 + i] = INV_255[rgba[j]];
    tensorData[p1 + i] = INV_255[rgba[j + 1]];
    tensorData[p2 + i] = INV_255[rgba[j + 2]];
  }

  const outBuf = tensorData.buffer;
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(
    { id, tensorBuffer: outBuf, rgbaBuffer },
    [outBuf, rgbaBuffer],
  );
};
