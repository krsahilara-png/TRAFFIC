/**
 * Non-blocking, bounded-queue frame scheduler for decoupled HTML5 video playback
 * and YOLOv8n ONNX inference. Pure TypeScript — safe in both browser & Node unit tests.
 */

export type CvPerformanceMode = 'auto' | 'low_load' | 'balanced';

export type CvSchedulerStatus =
  | 'idle'
  | 'warming'
  | 'keeping_up'
  | 'throttled'
  | 'lagging';

export const PERFORMANCE_MODE_META: Record<
  CvPerformanceMode,
  { label: string; description: string }
> = {
  auto: {
    label: 'Auto',
    description:
      'Reduces sampling rate automatically when inference lags and recovers gradually when latency improves.',
  },
  low_load: {
    label: 'Low Load',
    description:
      'Caps sampling at up to 1.5 FPS to prioritize smooth video playback and low CPU/GPU usage.',
  },
  balanced: {
    label: 'Balanced',
    description:
      'Uses your configured sample FPS with a single-slot bounded queue that drops outdated frames.',
  },
};

export interface VideoPlaybackQualitySample {
  nowMs: number;
  currentTimeSec: number;
  totalVideoFrames: number;
  droppedVideoFrames: number;
}

export interface CvPerformanceMetrics {
  mode: CvPerformanceMode;
  status: CvSchedulerStatus;
  /** Estimated source video FPS from mediaTime frame deltas (0 if unknown). */
  sourceFps: number;
  /** Native video presentation FPS measured from getVideoPlaybackQuality() or rVFC. */
  nativeVideoFps: number;
  totalVideoFrames: number;
  decodedVideoFrames: number;
  droppedVideoFrames: number;
  /** Ratio of video.currentTime delta to wall-clock elapsed time (1.0x = real-time speed). */
  playbackRateActual: number;
  inferenceFps: number;
  avgInferenceMs: number;
  lastInferenceMs: number;
  lastPreprocessMs: number;
  /** Isolated canvas drawImage + getImageData GPU-to-CPU readback time (ms). */
  lastExtractMs: number;
  /** Isolated RGBA -> NCHW Float32 normalization time (worker or main-thread LUT, ms). */
  lastNormalizeMs: number;
  targetSampleFps: number;
  effectiveSampleFps: number;
  droppedFrames: number;
  processedFrames: number;
  pendingQueueSize: number;
  maxQueueSize: number;
  modelInitMs: number | null;
  uiFrameGapMs: number;
  preprocessBackend: 'worker' | 'main_thread';
  captureApi: 'rvfc' | 'raf';
  throttleReason: string | null;
  isRealTimeCapable: boolean;
}

export interface ScheduledFrameMeta {
  captureTimeMs: number;
  videoTimestampSec: number;
}

export class AdaptiveFrameScheduler {
  private readonly maxQueueSize = 1; // Strict latest-frame-only bounded queue
  private mode: CvPerformanceMode = 'auto';
  private targetSampleFps = 5;
  private effectiveSampleFps = 5;
  private inFlight = false;
  private pendingCount = 0;
  private droppedFrames = 0;
  private processedFrames = 0;
  private lastSubmitMs = 0;
  private lastInferenceMs = 0;
  private avgInferenceMs = 0;
  private lastPreprocessMs = 0;
  private lastExtractMs = 0;
  private lastNormalizeMs = 0;
  private inferenceWindowMs: number[] = [];
  private sourceFps = 0;
  private lastMediaTimeSec: number | null = null;
  private mediaDeltaSamples: number[] = [];
  private nativeVideoFps = 0;
  private videoFrameTimestamps: number[] = [];
  private totalVideoFrames = 0;
  private droppedVideoFrames = 0;
  private playbackRateActual = 0;
  private prevQualitySample: VideoPlaybackQualitySample | null = null;
  private modelInitMs: number | null = null;
  private uiFrameGapMs = 16.7;
  private preprocessBackend: 'worker' | 'main_thread' = 'main_thread';
  private captureApi: 'rvfc' | 'raf' = 'raf';
  private consecutiveFastFrames = 0;
  private throttleReason: string | null = null;
  private active = false;

  public reset(options?: { keepModelInitMs?: boolean }): void {
    this.inFlight = false;
    this.pendingCount = 0;
    this.droppedFrames = 0;
    this.processedFrames = 0;
    this.lastSubmitMs = 0;
    this.lastInferenceMs = 0;
    this.avgInferenceMs = 0;
    this.lastPreprocessMs = 0;
    this.lastExtractMs = 0;
    this.lastNormalizeMs = 0;
    this.inferenceWindowMs = [];
    this.sourceFps = 0;
    this.lastMediaTimeSec = null;
    this.mediaDeltaSamples = [];
    this.nativeVideoFps = 0;
    this.videoFrameTimestamps = [];
    this.totalVideoFrames = 0;
    this.droppedVideoFrames = 0;
    this.playbackRateActual = 0;
    this.prevQualitySample = null;
    this.uiFrameGapMs = 16.7;
    this.consecutiveFastFrames = 0;
    this.throttleReason = null;
    this.effectiveSampleFps = this.computeCeilingFps();
    if (!options?.keepModelInitMs) {
      this.modelInitMs = null;
    }
  }

  public setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.pendingCount = 0;
    }
  }

  public setMode(mode: CvPerformanceMode): void {
    this.mode = mode;
    this.consecutiveFastFrames = 0;
    this.effectiveSampleFps = this.computeCeilingFps();
    if (mode === 'low_load') {
      this.throttleReason = 'Low-load mode caps sampling at 1.5 FPS for smooth playback.';
    } else if (mode === 'balanced') {
      this.throttleReason = null;
    }
  }

  public setTargetSampleFps(fps: number): void {
    const clamped = Math.max(0.5, Math.min(10, Number(fps) || 5));
    this.targetSampleFps = clamped;
    this.consecutiveFastFrames = 0;
    const ceiling = this.computeCeilingFps();
    if (this.effectiveSampleFps > ceiling || this.mode !== 'auto') {
      this.effectiveSampleFps = ceiling;
    }
  }

  public setModelInitMs(ms: number | null): void {
    this.modelInitMs = ms !== null && Number.isFinite(ms) ? Number(ms.toFixed(1)) : null;
  }

  public setRuntimeBackends(opts: {
    preprocessBackend?: 'worker' | 'main_thread';
    captureApi?: 'rvfc' | 'raf';
  }): void {
    if (opts.preprocessBackend) this.preprocessBackend = opts.preprocessBackend;
    if (opts.captureApi) this.captureApi = opts.captureApi;
  }

  public recordUiFrameGap(gapMs: number): void {
    if (!Number.isFinite(gapMs) || gapMs <= 0 || gapMs > 2000) return;
    this.uiFrameGapMs = Number((this.uiFrameGapMs * 0.8 + gapMs * 0.2).toFixed(1));
  }

  /**
   * Tracks decoded/presented HTML5 video frames from rVFC/rAF callbacks (fallback when
   * getVideoPlaybackQuality() is unavailable) and estimates source FPS from mediaTime deltas.
   */
  public recordNativeVideoFrame(nowMs: number, mediaTimeSec?: number): void {
    this.videoFrameTimestamps.push(nowMs);
    const cutoff = nowMs - 2000;
    while (this.videoFrameTimestamps.length > 0 && this.videoFrameTimestamps[0] < cutoff) {
      this.videoFrameTimestamps.shift();
    }
    if (this.videoFrameTimestamps.length >= 2 && this.prevQualitySample === null) {
      const spanSec =
        (this.videoFrameTimestamps[this.videoFrameTimestamps.length - 1] -
          this.videoFrameTimestamps[0]) /
        1000;
      if (spanSec > 0.1) {
        this.nativeVideoFps = Number(
          ((this.videoFrameTimestamps.length - 1) / spanSec).toFixed(1),
        );
      }
    }

    if (typeof mediaTimeSec === 'number' && Number.isFinite(mediaTimeSec) && mediaTimeSec >= 0) {
      if (this.lastMediaTimeSec !== null) {
        const dt = mediaTimeSec - this.lastMediaTimeSec;
        if (dt > 0.008 && dt < 0.25) {
          this.mediaDeltaSamples.push(dt);
          if (this.mediaDeltaSamples.length > 24) this.mediaDeltaSamples.shift();
          // Use median/lower-quartile delta so single skipped frames don't depress source FPS estimate
          const sorted = [...this.mediaDeltaSamples].sort((a, b) => a - b);
          const qIdx = Math.max(0, Math.floor((sorted.length - 1) * 0.25));
          const frameDur = sorted[qIdx];
          if (frameDur > 0.008) {
            this.sourceFps = Number(Math.min(120, 1 / frameDur).toFixed(1));
          }
        }
      }
      this.lastMediaTimeSec = mediaTimeSec;
    }
  }

  /**
   * Records native browser HTMLVideoElement.getVideoPlaybackQuality() counters directly —
   * completely independent of YOLO inference completions.
   */
  public recordPlaybackQuality(sample: VideoPlaybackQualitySample): void {
    const total = Math.max(0, Math.round(sample.totalVideoFrames));
    const dropped = Math.max(0, Math.min(total, Math.round(sample.droppedVideoFrames)));
    this.totalVideoFrames = total;
    this.droppedVideoFrames = dropped;

    if (this.prevQualitySample) {
      const wallSec = (sample.nowMs - this.prevQualitySample.nowMs) / 1000;
      if (wallSec >= 0.25) {
        const prevDecoded = Math.max(
          0,
          this.prevQualitySample.totalVideoFrames - this.prevQualitySample.droppedVideoFrames,
        );
        const currDecoded = Math.max(0, total - dropped);
        const deltaDecoded = Math.max(0, currDecoded - prevDecoded);
        const deltaMedia = Math.max(0, sample.currentTimeSec - this.prevQualitySample.currentTimeSec);
        this.nativeVideoFps = Number((deltaDecoded / wallSec).toFixed(1));
        this.playbackRateActual = Number((deltaMedia / wallSec).toFixed(2));
        this.prevQualitySample = {
          nowMs: sample.nowMs,
          currentTimeSec: sample.currentTimeSec,
          totalVideoFrames: total,
          droppedVideoFrames: dropped,
        };
      }
    } else {
      this.prevQualitySample = {
        nowMs: sample.nowMs,
        currentTimeSec: sample.currentTimeSec,
        totalVideoFrames: total,
        droppedVideoFrames: dropped,
      };
    }
  }

  private computeCeilingFps(): number {
    if (this.mode === 'low_load') return Math.min(this.targetSampleFps, 1.5);
    return this.targetSampleFps;
  }

  public getMinIntervalMs(): number {
    return Math.max(80, Math.round(1000 / Math.max(0.25, this.effectiveSampleFps)));
  }

  public isBusy(): boolean {
    return this.inFlight;
  }

  /**
   * Decides whether a freshly decoded video frame should be inferred now, queued as the
   * latest pending frame (dropping any older pending frame), or skipped to protect playback.
   */
  public evaluateIncomingFrame(nowMs: number): 'run_now' | 'replace_pending' | 'skip' {
    if (!this.active) return 'skip';
    const minInterval = this.getMinIntervalMs();
    if (this.inFlight) {
      if (this.pendingCount >= this.maxQueueSize) {
        this.droppedFrames += 1;
        return 'replace_pending';
      }
      this.pendingCount = 1;
      return 'replace_pending';
    }
    if (this.lastSubmitMs > 0 && nowMs - this.lastSubmitMs < minInterval) {
      return 'skip';
    }
    return 'run_now';
  }

  public markRunStarted(nowMs: number): void {
    this.inFlight = true;
    this.pendingCount = 0;
    this.lastSubmitMs = nowMs;
  }

  public markRunFinished(params: {
    inferenceMs: number;
    preprocessMs?: number;
    extractMs?: number;
    normalizeMs?: number;
  }): void {
    this.inFlight = false;
    this.processedFrames += 1;
    const infMs = Math.max(0.1, Number(params.inferenceMs) || 0.1);
    const prepMs = Math.max(0, Number(params.preprocessMs ?? 0));
    this.lastInferenceMs = Number(infMs.toFixed(1));
    this.lastPreprocessMs = Number(prepMs.toFixed(1));
    this.lastExtractMs = Number(Math.max(0, Number(params.extractMs ?? 0)).toFixed(1));
    this.lastNormalizeMs = Number(Math.max(0, Number(params.normalizeMs ?? 0)).toFixed(1));

    this.inferenceWindowMs.push(infMs);
    if (this.inferenceWindowMs.length > 12) {
      this.inferenceWindowMs.shift();
    }
    const sum = this.inferenceWindowMs.reduce((a, b) => a + b, 0);
    this.avgInferenceMs = Number((sum / this.inferenceWindowMs.length).toFixed(1));

    this.rebalanceSampleRate();
  }

  public markRunAborted(): void {
    this.inFlight = false;
  }

  public consumePendingOnComplete(): boolean {
    if (!this.active || this.pendingCount <= 0) return false;
    this.pendingCount = 0;
    return true;
  }

  private rebalanceSampleRate(): void {
    const ceiling = this.computeCeilingFps();
    if (this.mode === 'low_load') {
      this.effectiveSampleFps = ceiling;
      this.throttleReason = 'Low-load mode caps sampling at 1.5 FPS for smooth playback.';
      return;
    }
    if (this.mode === 'balanced') {
      this.effectiveSampleFps = ceiling;
      const budgetMs = 1000 / Math.max(0.25, ceiling);
      this.throttleReason =
        this.avgInferenceMs > budgetMs * 1.15
          ? `Inference (${Math.round(this.avgInferenceMs)} ms) exceeds ${ceiling} FPS budget (${Math.round(budgetMs)} ms); outdated frames are dropped.`
          : null;
      return;
    }

    // Auto adaptive mode: scale down quickly when lagging, recover gradually when ahead
    const budgetMs = 1000 / Math.max(0.25, this.effectiveSampleFps);
    const achievableFps = Math.max(0.25, 1000 / Math.max(1, this.avgInferenceMs * 1.15));

    if (this.avgInferenceMs > budgetMs * 1.15) {
      this.consecutiveFastFrames = 0;
      const nextFps = Math.max(0.25, Math.min(this.effectiveSampleFps, Number(achievableFps.toFixed(2))));
      this.effectiveSampleFps = nextFps;
      this.throttleReason = `Auto-throttled to ${nextFps.toFixed(1)} FPS (avg ${Math.round(this.avgInferenceMs)} ms exceeds ${Math.round(budgetMs)} ms budget).`;
    } else if (this.avgInferenceMs < budgetMs * 0.65 && this.effectiveSampleFps < ceiling) {
      this.consecutiveFastFrames += 1;
      if (this.consecutiveFastFrames >= 3) {
        this.consecutiveFastFrames = 0;
        const recovered = Math.min(ceiling, Number((this.effectiveSampleFps + 0.5).toFixed(2)));
        this.effectiveSampleFps = recovered;
        this.throttleReason =
          recovered < ceiling
            ? `Auto-recovering toward ${ceiling} FPS (currently ${recovered.toFixed(1)} FPS).`
            : null;
      }
    } else {
      this.consecutiveFastFrames = 0;
      if (this.effectiveSampleFps >= ceiling) {
        this.throttleReason = null;
      }
    }
  }

  public getMetrics(): CvPerformanceMetrics {
    const inferenceFps =
      this.avgInferenceMs > 0
        ? Number(Math.min(120, 1000 / this.avgInferenceMs).toFixed(2))
        : 0;

    let status: CvSchedulerStatus = 'idle';
    if (this.active) {
      if (this.processedFrames === 0) {
        status = 'warming';
      } else if (this.avgInferenceMs > 1000 / Math.max(0.25, this.targetSampleFps) * 1.25) {
        status = this.mode === 'auto' ? 'throttled' : 'lagging';
      } else if (this.mode === 'auto' && this.effectiveSampleFps < this.targetSampleFps) {
        status = 'throttled';
      } else {
        status = 'keeping_up';
      }
    }

    const isRealTimeCapable =
      this.nativeVideoFps > 0 && inferenceFps >= this.nativeVideoFps;

    return {
      mode: this.mode,
      status,
      sourceFps: this.sourceFps,
      nativeVideoFps: this.nativeVideoFps,
      totalVideoFrames: this.totalVideoFrames,
      decodedVideoFrames: Math.max(0, this.totalVideoFrames - this.droppedVideoFrames),
      droppedVideoFrames: this.droppedVideoFrames,
      playbackRateActual: this.playbackRateActual,
      inferenceFps,
      avgInferenceMs: this.avgInferenceMs,
      lastInferenceMs: this.lastInferenceMs,
      lastPreprocessMs: this.lastPreprocessMs,
      lastExtractMs: this.lastExtractMs,
      lastNormalizeMs: this.lastNormalizeMs,
      targetSampleFps: this.targetSampleFps,
      effectiveSampleFps: Number(this.effectiveSampleFps.toFixed(2)),
      droppedFrames: this.droppedFrames,
      processedFrames: this.processedFrames,
      pendingQueueSize: this.pendingCount,
      maxQueueSize: this.maxQueueSize,
      modelInitMs: this.modelInitMs,
      uiFrameGapMs: this.uiFrameGapMs,
      preprocessBackend: this.preprocessBackend,
      captureApi: this.captureApi,
      throttleReason: this.throttleReason,
      isRealTimeCapable,
    };
  }
}
