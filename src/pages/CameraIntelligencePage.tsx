import { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Activity,
  AlertTriangle,
  Camera,
  CheckCircle2,
  Cpu,
  Database,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Sliders,
  Square,
  StepForward,
  Trash2,
  Upload,
  Video,
} from 'lucide-react';
import { DataProvenanceLine } from '../components/DataProvenanceLine.tsx';
import {
  DEFAULT_YOLOV8N_ONNX_URL,
  OnnxYoloVehicleDetector,
  YOLOV8_MODEL_LIMITATIONS,
} from '../cv/yoloDetector.ts';
import { TrafficVideoProcessor } from '../cv/videoPipeline.ts';
import {
  DEFAULT_COUNTING_LINES,
  QUEUE_ESTIMATION_LIMITATION_NOTE,
  evaluateCameraCalibration,
} from '../cv/trafficMetrics.ts';
import {
  type CvPipelineUiStatus,
  evaluateCvPipelineReadiness,
  extractFrameFromVideo,
  validateVideoFile,
  validateVideoMetadata,
} from '../cv/videoValidator.ts';
import type {
  CameraCalibration,
  CvAnalysisSessionRecord,
  CvFrameTelemetry,
  CvModelLoadState,
  VideoMetadata,
  VirtualCountingLine,
} from '../cv/types.ts';
import type {
  CameraTelemetryPacket,
  RecordedTelemetryEvent,
} from '../predictive/types.ts';
import {
  deletePersistedCvAnalysisSession,
  ingestCvIntersectionTelemetry,
  persistCameraSource,
  persistCvAnalysisSession,
  reportCvCameraFailure,
} from '../services/api.ts';
import type {
  BhopalNetworkGraph,
  CameraSourceRecord,
  CardinalDirection,
  SimulationSnapshot,
} from '../types/traffic.ts';

interface CameraIntelligencePageProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  user: User | null;
  persistedCameras: CameraSourceRecord[];
  persistedCvSessions: CvAnalysisSessionRecord[];
  recordedCvTraceCount: number;
  onRecordCvTelemetry: (ev: RecordedTelemetryEvent) => void;
  onClearRecordedCvTrace: () => void;
  onRefreshDb: () => Promise<void>;
  onSnapshotUpdate: (snap: SimulationSnapshot) => void;
}

const CLASS_COLORS: Record<string, string> = {
  car: '#38BDF8',
  motorcycle: '#A78BFA',
  bus: '#F59E0B',
  truck: '#F97316',
  bicycle: '#34D399',
};

export function CameraIntelligencePage({
  network,
  snapshot,
  user,
  persistedCameras,
  persistedCvSessions,
  recordedCvTraceCount,
  onRecordCvTelemetry,
  onClearRecordedCvTrace,
  onRefreshDb,
  onSnapshotUpdate,
}: CameraIntelligencePageProps) {
  // Core CV engine refs (kept outside React render loop for high-throughput frame processing)
  const detectorRef = useRef<OnnxYoloVehicleDetector | null>(null);
  const processorRef = useRef<TrafficVideoProcessor>(new TrafficVideoProcessor());
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const processingLoopRef = useRef<number | null>(null);
  const busyFrameRef = useRef(false);
  const isProcessingRef = useRef(false);

  // Model state
  const [modelState, setModelState] = useState<CvModelLoadState>({ status: 'idle' });
  const [confidenceThreshold, setConfidenceThreshold] = useState(0.35);
  const [targetFps, setTargetFps] = useState(5);

  // Video input state
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoMeta, setVideoMeta] = useState<VideoMetadata | null>(null);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [processingStatus, setProcessingStatus] = useState<CvPipelineUiStatus>('idle');
  const [processingError, setProcessingError] = useState<string | null>(null);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);

  // Configurable counting lines & camera calibration
  const [countingLines, setCountingLines] = useState<VirtualCountingLine[]>(DEFAULT_COUNTING_LINES);
  const [calibration, setCalibration] = useState<CameraCalibration>({
    enabled: false,
    referenceMeters: 10,
    referencePixels: 220,
    notes: 'Measure known lane marking or road width in source pixels.',
  });

  // Live CV telemetry output
  const [telemetry, setTelemetry] = useState<CvFrameTelemetry | null>(null);

  // Intersection integration, Module 5 predictive streaming & Cloud SQL summary persistence
  const [targetIntersectionId, setTargetIntersectionId] = useState('mp-nagar');
  const [targetCameraId, setTargetCameraId] = useState('CAM-BPL-MPN-01');
  const [targetApproachDirection, setTargetApproachDirection] = useState<CardinalDirection>('N');
  const [autoStreamControl, setAutoStreamControl] = useState(false);
  const [syncingTelemetry, setSyncingTelemetry] = useState(false);
  const [reportingFailure, setReportingFailure] = useState(false);
  const [telemetryFeedback, setTelemetryFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [savingSummary, setSavingSummary] = useState(false);
  const [deletingSummaryId, setDeletingSummaryId] = useState<number | null>(null);
  const [confirmDeleteSummaryId, setConfirmDeleteSummaryId] = useState<number | null>(null);
  const [confirmClearTrace, setConfirmClearTrace] = useState(false);
  const [summaryFeedback, setSummaryFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Camera mount registry form (preserved existing functionality)
  const [cameraCode, setCameraCode] = useState('CAM-BPL-MPN-01');
  const [intersectionId, setIntersectionId] = useState('mp-nagar');
  const [direction, setDirection] = useState<CardinalDirection>('N');
  const [sourceType, setSourceType] = useState<
    'local_video_upload' | 'rtsp_unconfigured' | 'simulated_test'
  >('local_video_upload');
  const [streamPlaceholder, setStreamPlaceholder] = useState(
    'rtsp://smartcity-bhopal.example/mp-nagar-n',
  );
  const [localCameras, setLocalCameras] = useState<CameraSourceRecord[]>([]);
  const [savingCamera, setSavingCamera] = useState(false);
  const [cameraFeedback, setCameraFeedback] = useState<string | null>(null);

  const allCameras = persistedCameras.length > 0 ? persistedCameras : localCameras;
  const calibrationEval = evaluateCameraCalibration(calibration);

  // Keep latest config accessible inside async processing loop
  const linesRef = useRef(countingLines);
  linesRef.current = countingLines;
  const calibrationRef = useRef(calibration);
  calibrationRef.current = calibration;
  const confidenceRef = useRef(confidenceThreshold);
  confidenceRef.current = confidenceThreshold;
  const targetFpsRef = useRef(targetFps);
  targetFpsRef.current = targetFps;
  const targetIntersectionRef = useRef(targetIntersectionId);
  targetIntersectionRef.current = targetIntersectionId;
  const targetCameraIdRef = useRef(targetCameraId);
  targetCameraIdRef.current = targetCameraId;
  const targetApproachRef = useRef(targetApproachDirection);
  targetApproachRef.current = targetApproachDirection;
  const autoStreamRef = useRef(autoStreamControl);
  autoStreamRef.current = autoStreamControl;
  const videoMetaRef = useRef(videoMeta);
  videoMetaRef.current = videoMeta;
  const modelStateRef = useRef(modelState);
  modelStateRef.current = modelState;
  const telemetrySeqRef = useRef(0);
  const lastAutoStreamMsRef = useRef(0);
  const traceCountRef = useRef(recordedCvTraceCount);
  traceCountRef.current = recordedCvTraceCount;

  // Cleanup on unmount
  useEffect(() => {
    scratchCanvasRef.current = document.createElement('canvas');
    detectorRef.current = new OnnxYoloVehicleDetector();
    return () => {
      isProcessingRef.current = false;
      if (processingLoopRef.current !== null) {
        window.clearTimeout(processingLoopRef.current);
      }
      void detectorRef.current?.dispose();
    };
  }, []);

  // Revoke previous object URL when replaced or unmounted
  useEffect(() => {
    return () => {
      if (videoUrl) {
        URL.revokeObjectURL(videoUrl);
      }
    };
  }, [videoUrl]);

  // Draw bounding boxes, anonymous track IDs, motion trails & virtual counting lines on synchronized overlay canvas
  const drawOverlay = useCallback(
    (
      width: number,
      height: number,
      frameTelemetry: CvFrameTelemetry | null,
      lines: VirtualCountingLine[],
    ) => {
      const canvas = overlayCanvasRef.current;
      if (!canvas) return;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, width, height);

      // 1. Draw configurable virtual counting lines
      for (const line of lines) {
        const x1 = line.x1 * width;
        const y1 = line.y1 * height;
        const x2 = line.x2 * width;
        const y2 = line.y2 * height;

        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = Math.max(2, Math.round(width / 320));
        ctx.setLineDash([10, 6]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.setLineDash([]);

        const labelText = `${line.label} (+${line.positiveDirection} / -${line.negativeDirection})`;
        ctx.font = `600 ${Math.max(11, Math.round(width / 58))}px JetBrains Mono, monospace`;
        const metrics = ctx.measureText(labelText);
        const lx = Math.max(6, Math.min(width - metrics.width - 12, x1 + 6));
        const ly = Math.max(20, y1 - 8);
        ctx.fillStyle = 'rgba(9, 13, 22, 0.85)';
        ctx.fillRect(lx - 4, ly - 13, metrics.width + 8, 17);
        ctx.fillStyle = '#38BDF8';
        ctx.fillText(labelText, lx, ly);
      }

      if (!frameTelemetry) return;

      // 2. Draw active anonymous tracks, bounding boxes, confidences, and trajectories
      const fontSize = Math.max(11, Math.round(width / 62));
      ctx.font = `600 ${fontSize}px JetBrains Mono, monospace`;

      for (const track of frameTelemetry.activeTracks) {
        if (track.missedFrames > 0) continue;
        const color = track.isQueued ? '#EF4444' : (CLASS_COLORS[track.vehicleClass] ?? '#38BDF8');

        // Draw anonymous centroid trajectory tail
        if (track.history.length >= 2) {
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(track.history[0].x, track.history[0].y);
          for (let i = 1; i < track.history.length; i++) {
            ctx.lineTo(track.history[i].x, track.history[i].y);
          }
          ctx.stroke();
        }

        // Draw bounding box
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(2, Math.round(width / 380));
        ctx.strokeRect(track.bbox.x, track.bbox.y, track.bbox.width, track.bbox.height);

        // Label: Anonymous Track ID + class + confidence + direction (+ calibrated speed if available)
        const speedTag =
          track.estimatedSpeedKmh !== null ? ` ${track.estimatedSpeedKmh}km/h` : '';
        const dirTag = track.direction === 'STATIONARY' ? ' Q' : ` ${track.direction}`;
        const tag = `${track.trackId} ${track.vehicleClass} ${(track.confidence * 100).toFixed(0)}%${dirTag}${speedTag}`;

        const textW = ctx.measureText(tag).width;
        const boxX = Math.max(2, Math.min(width - textW - 10, track.bbox.x));
        const boxY = Math.max(fontSize + 6, track.bbox.y - 4);
        ctx.fillStyle = 'rgba(9, 13, 22, 0.88)';
        ctx.fillRect(boxX - 2, boxY - fontSize - 3, textW + 8, fontSize + 6);
        ctx.fillStyle = '#F8FAFC';
        ctx.fillText(tag, boxX + 2, boxY - 2);
      }
    },
    [],
  );

  // Redraw counting lines immediately when edited while paused/ready
  useEffect(() => {
    if (videoMeta) {
      drawOverlay(videoMeta.width, videoMeta.height, telemetry, countingLines);
    }
  }, [countingLines, telemetry, videoMeta, drawOverlay]);

  const stopProcessingLoop = useCallback(() => {
    isProcessingRef.current = false;
    if (processingLoopRef.current !== null) {
      window.clearTimeout(processingLoopRef.current);
      processingLoopRef.current = null;
    }
    const video = videoRef.current;
    if (video && !video.paused) {
      video.pause();
    }
  }, []);

  const handleLoadPretrainedModel = async () => {
    const detector = detectorRef.current;
    if (!detector) return;
    setProcessingError(null);
    setModelState({ status: 'loading', progressPct: 5, detail: 'Initializing ONNX Runtime Web...' });
    try {
      const info = await detector.load({
        modelUrl: DEFAULT_YOLOV8N_ONNX_URL,
        onProgress: (progressPct, detail) => {
          setModelState({ status: 'loading', progressPct, detail });
        },
      });
      setModelState({ status: 'ready', info });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load YOLOv8n ONNX model.';
      setModelState({ status: 'error', error: msg });
    }
  };

  const handleLoadLocalOnnx = async (file: File | undefined) => {
    if (!file || !detectorRef.current) return;
    if (!file.name.toLowerCase().endsWith('.onnx')) {
      setModelState({ status: 'error', error: 'Please select a valid .onnx model weights file.' });
      return;
    }
    setProcessingError(null);
    setModelState({ status: 'loading', progressPct: 20, detail: `Reading ${file.name}...` });
    try {
      const buf = await file.arrayBuffer();
      const info = await detectorRef.current.load({
        modelBuffer: buf,
        modelLabel: `${file.name} (Local ONNX)`,
        onProgress: (progressPct, detail) => {
          setModelState({ status: 'loading', progressPct, detail });
        },
      });
      setModelState({ status: 'ready', info });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to initialize local ONNX weights.';
      setModelState({ status: 'error', error: msg });
    }
  };

  const handleVideoFileSelect = (file: File | undefined) => {
    if (!file) return;
    stopProcessingLoop();
    setVideoError(null);
    setProcessingError(null);
    setTelemetry(null);
    setTelemetryFeedback(null);
    setSummaryFeedback(null);
    processorRef.current.reset();

    const fileCheck = validateVideoFile({
      name: file.name,
      type: file.type,
      sizeBytes: file.size,
    });
    if (!fileCheck.ok) {
      setVideoUrl(null);
      setVideoMeta(null);
      videoMetaRef.current = null;
      setProcessingStatus('error');
      setVideoError(fileCheck.error);
      return;
    }

    const nextUrl = URL.createObjectURL(file);
    const pendingMeta: VideoMetadata = {
      fileName: file.name,
      mimeType: file.type || 'video/mp4',
      fileSizeBytes: file.size,
      durationSeconds: 0,
      width: 0,
      height: 0,
    };
    videoMetaRef.current = pendingMeta;
    setVideoUrl(nextUrl);
    setVideoMeta(pendingMeta);
    setCurrentTimeSec(0);
    setProcessingStatus('validating');
  };

  const handleVideoLoadedMetadata = () => {
    const video = videoRef.current;
    const baseMeta = videoMetaRef.current;
    if (!video || !baseMeta) return;
    if (baseMeta.width > 0 && baseMeta.durationSeconds > 0) return;

    const metaCheck = validateVideoMetadata({
      durationSeconds: video.duration,
      width: video.videoWidth,
      height: video.videoHeight,
    });

    if (!metaCheck.ok) {
      setVideoError(metaCheck.error);
      setProcessingStatus('error');
      setVideoUrl(null);
      setVideoMeta(null);
      videoMetaRef.current = null;
      return;
    }

    const updatedMeta: VideoMetadata = {
      ...baseMeta,
      durationSeconds: Number(video.duration.toFixed(2)),
      width: video.videoWidth,
      height: video.videoHeight,
    };
    videoMetaRef.current = updatedMeta;
    setVideoMeta(updatedMeta);
    setProcessingStatus('ready');
    drawOverlay(updatedMeta.width, updatedMeta.height, null, linesRef.current);
  };

  const buildModule5TelemetryPacket = useCallback(
    (frameResult: CvFrameTelemetry): CameraTelemetryPacket | null => {
      const meta = videoMetaRef.current;
      const ms = modelStateRef.current;
      if (!meta || ms.status !== 'ready') return null;
      telemetrySeqRef.current += 1;
      return {
        cameraId: targetCameraIdRef.current.trim() || `CAM-${targetIntersectionRef.current}`,
        intersectionId: targetIntersectionRef.current,
        approachDirection: targetApproachRef.current,
        sequenceNumber: telemetrySeqRef.current,
        processingStatus: 'active',
        sourceModel: ms.info.name,
        videoFileName: meta.fileName,
        directionCounts: frameResult.directionCounts,
        totalCrossings: frameResult.totalCrossings,
        activeVehicleCount: frameResult.detections.length,
        flowVehPerHr: frameResult.flowVehPerHr,
        estimatedQueueCount: frameResult.estimatedQueueCount,
        congestionLevel: frameResult.congestionLevel,
        meanConfidence: frameResult.meanConfidence,
        calibrated: frameResult.calibrationStatus.valid,
        calibratedAvgSpeedKmh: frameResult.calibratedAvgSpeedKmh,
        measuredAtIso: frameResult.measuredAtIso,
        dataSource: 'REAL_CV_INFERENCE',
      };
    },
    [],
  );

  const notifyCameraFailure = useCallback(
    async (
      status: 'disconnected' | 'inference_error' | 'stale' | 'idle',
      reason: string,
    ) => {
      try {
        const res = await reportCvCameraFailure({
          intersectionId: targetIntersectionRef.current,
          cameraId: targetCameraIdRef.current.trim() || `CAM-${targetIntersectionRef.current}`,
          status,
          reason,
        });
        onSnapshotUpdate(res.snapshot);
        setTelemetryFeedback({
          type: 'success',
          text: `Fallback activated (${res.ingestion.activeSource}): ${res.ingestion.message}`,
        });
      } catch {
        // Non-fatal if simulation backend is temporarily unreachable
      }
    },
    [onSnapshotUpdate],
  );

  const handleVideoElementError = () => {
    stopProcessingLoop();
    const errMsg =
      'Browser could not decode this video codec. Use H.264 MP4, VP8/VP9 WebM, or OGG video.';
    setVideoError(errMsg);
    setProcessingStatus('error');
    void notifyCameraFailure('disconnected', errMsg);
  };

  const processSingleCurrentFrame = useCallback(async () => {
    const video = videoRef.current;
    const scratch = scratchCanvasRef.current;
    const detector = detectorRef.current;
    if (!video || !scratch || !detector) return;
    if (!detector.isReady()) {
      throw new Error('Load the YOLOv8n ONNX vehicle detection model before processing frames.');
    }
    if (busyFrameRef.current) return;
    busyFrameRef.current = true;
    try {
      const extracted = extractFrameFromVideo(video, scratch);
      const frameResult = await processorRef.current.processFrame({
        detector,
        frame: {
          data: extracted.imageData.data,
          width: extracted.width,
          height: extracted.height,
        },
        videoTimestampSec: extracted.timestampSec,
        countingLines: linesRef.current,
        calibration: calibrationRef.current,
        confidenceThreshold: confidenceRef.current,
      });
      setCurrentTimeSec(extracted.timestampSec);
      setTelemetry(frameResult);
      drawOverlay(extracted.width, extracted.height, frameResult, linesRef.current);

      // Module 5: optional throttled streaming into predictive signal controller + deterministic replay trace
      const nowMs = Date.now();
      if (autoStreamRef.current && nowMs - lastAutoStreamMsRef.current >= 2500) {
        const packet = buildModule5TelemetryPacket(frameResult);
        if (packet) {
          lastAutoStreamMsRef.current = nowMs;
          onRecordCvTelemetry({
            step: Math.min(120, Math.max(1, traceCountRef.current * 4 + 1)),
            packet,
          });
          void ingestCvIntersectionTelemetry(packet)
            .then((res) => {
              onSnapshotUpdate(res.snapshot);
              setTelemetryFeedback({
                type: 'success',
                text: !res.ingestion.appliedToControl
                  ? `Auto-stream degraded -> ${res.ingestion.activeSource}: ${res.ingestion.message}`
                  : `Auto-streamed seq #${packet.sequenceNumber} (${packet.cameraId}) -> ${res.ingestion.activeSource} (uncertainty ${Math.round(res.ingestion.state?.uncertaintyPct ?? 0)}%).`,
              });
            })
            .catch((streamErr) => {
              setTelemetryFeedback({
                type: 'error',
                text:
                  streamErr instanceof Error ? streamErr.message : 'Auto-stream telemetry rejected.',
              });
            });
        }
      }
    } finally {
      busyFrameRef.current = false;
    }
  }, [buildModule5TelemetryPacket, drawOverlay, onRecordCvTelemetry, onSnapshotUpdate]);

  const scheduleNextFrame = useCallback(() => {
    if (!isProcessingRef.current) return;
    const intervalMs = Math.max(80, Math.round(1000 / Math.max(1, targetFpsRef.current)));

    processingLoopRef.current = window.setTimeout(async () => {
      if (!isProcessingRef.current) return;
      const video = videoRef.current;
      if (!video) {
        stopProcessingLoop();
        return;
      }

      if (video.ended) {
        stopProcessingLoop();
        setProcessingStatus('completed');
        return;
      }

      try {
        await processSingleCurrentFrame();
        if (isProcessingRef.current && !video.ended) {
          scheduleNextFrame();
        }
      } catch (err) {
        stopProcessingLoop();
        const msg =
          err instanceof Error ? err.message : 'Frame inference failed during video processing.';
        setProcessingError(msg);
        setProcessingStatus('error');
        void notifyCameraFailure('inference_error', msg);
      }
    }, intervalMs);
  }, [notifyCameraFailure, processSingleCurrentFrame, stopProcessingLoop]);

  const waitForVideoFrameReady = async (video: HTMLVideoElement, timeoutMs = 1500) => {
    if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        video.removeEventListener('loadeddata', done);
        video.removeEventListener('canplay', done);
        resolve();
      };
      video.addEventListener('loadeddata', done, { once: true });
      video.addEventListener('canplay', done, { once: true });
      window.setTimeout(() => {
        video.removeEventListener('loadeddata', done);
        video.removeEventListener('canplay', done);
        resolve();
      }, timeoutMs);
    });
  };

  const handleToggleProcessing = async () => {
    const video = videoRef.current;
    const currentMeta = videoMetaRef.current;
    if (!video || !currentMeta || currentMeta.width <= 0 || !videoUrl) {
      setProcessingError('Upload and decode a valid traffic video file first.');
      return;
    }
    if (modelState.status !== 'ready') {
      setProcessingError('Load the YOLOv8n ONNX model first before starting detection.');
      return;
    }

    if (isProcessingRef.current) {
      stopProcessingLoop();
      setProcessingStatus('paused');
      return;
    }

    setProcessingError(null);
    if (video.ended || processingStatus === 'completed') {
      video.currentTime = 0;
      processorRef.current.reset();
      setTelemetry(null);
    }

    try {
      await waitForVideoFrameReady(video);
      await video.play();
      isProcessingRef.current = true;
      setProcessingStatus('processing');
      await processSingleCurrentFrame();
      if (isProcessingRef.current && !video.ended) {
        scheduleNextFrame();
      }
    } catch (err) {
      stopProcessingLoop();
      const msg =
        err instanceof Error ? err.message : 'Unable to start video playback for frame extraction.';
      setProcessingError(msg);
      setProcessingStatus('error');
      void notifyCameraFailure('inference_error', msg);
    }
  };

  const handleStopProcessing = () => {
    stopProcessingLoop();
    if (videoMetaRef.current && videoMetaRef.current.width > 0) {
      setProcessingStatus('stopped');
    } else {
      setProcessingStatus('idle');
    }
  };

  const handleStepFrame = async () => {
    const video = videoRef.current;
    const currentMeta = videoMetaRef.current;
    if (!video || !currentMeta || currentMeta.width <= 0 || modelState.status !== 'ready') return;
    stopProcessingLoop();
    setProcessingError(null);
    const stepSec = Math.min(currentMeta.durationSeconds, video.currentTime + 1 / Math.max(1, targetFps));
    video.currentTime = stepSec;
    await new Promise<void>((resolve) => {
      const onSeeked = () => {
        video.removeEventListener('seeked', onSeeked);
        resolve();
      };
      video.addEventListener('seeked', onSeeked, { once: true });
      window.setTimeout(() => {
        video.removeEventListener('seeked', onSeeked);
        resolve();
      }, 400);
    });
    try {
      await waitForVideoFrameReady(video);
      await processSingleCurrentFrame();
      setProcessingStatus(video.ended ? 'completed' : 'paused');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Single-frame inference failed.';
      setProcessingError(msg);
      setProcessingStatus('error');
      void notifyCameraFailure('inference_error', msg);
    }
  };

  const handleResetAnalysis = () => {
    stopProcessingLoop();
    processorRef.current.reset();
    setTelemetry(null);
    setProcessingError(null);
    if (videoRef.current) {
      videoRef.current.currentTime = 0;
    }
    setCurrentTimeSec(0);
    if (videoMetaRef.current && videoMetaRef.current.width > 0) {
      setProcessingStatus('ready');
      drawOverlay(videoMetaRef.current.width, videoMetaRef.current.height, null, countingLines);
    } else {
      setProcessingStatus('idle');
    }
  };

  const handleAddCountingLine = () => {
    if (countingLines.length >= 3) return;
    const idx = countingLines.length + 1;
    setCountingLines((prev) => [
      ...prev,
      {
        id: `line-${Date.now()}`,
        label: `Secondary ROI-${idx}`,
        x1: 0.12,
        y1: idx === 2 ? 0.38 : 0.78,
        x2: 0.88,
        y2: idx === 2 ? 0.38 : 0.78,
        positiveDirection: 'E',
        negativeDirection: 'W',
      },
    ]);
  };

  const handlePushToIntersection = async () => {
    if (!telemetry || !videoMeta || modelState.status !== 'ready') return;
    const packet = buildModule5TelemetryPacket(telemetry);
    if (!packet) return;
    setSyncingTelemetry(true);
    setTelemetryFeedback(null);
    try {
      const res = await ingestCvIntersectionTelemetry(packet);
      onSnapshotUpdate(res.snapshot);
      onRecordCvTelemetry({
        step: Math.min(120, Math.max(1, recordedCvTraceCount * 5 + 1)),
        packet,
      });
      const node = network.intersections.find((n) => n.id === targetIntersectionId);
      setTelemetryFeedback({
        type: 'success',
        text: !res.ingestion.appliedToControl
          ? `${node?.name ?? targetIntersectionId} kept safe ${res.ingestion.activeSource} fallback: ${res.ingestion.message}`
          : `Connected seq #${packet.sequenceNumber} (${packet.cameraId} · ${packet.approachDirection}) to ${node?.name ?? targetIntersectionId} — active source: ${res.ingestion.activeSource}, uncertainty ${Math.round(res.ingestion.state?.uncertaintyPct ?? 0)}%.`,
      });
    } catch (err) {
      setTelemetryFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to push CV telemetry to intersection.',
      });
    } finally {
      setSyncingTelemetry(false);
    }
  };

  const handleManualCameraFallback = async () => {
    setReportingFailure(true);
    setTelemetryFeedback(null);
    try {
      await notifyCameraFailure(
        'disconnected',
        'Operator triggered camera disconnection / safe simulation fallback check.',
      );
    } finally {
      setReportingFailure(false);
    }
  };

  const handleSaveSummaryToDb = async () => {
    if (!telemetry || !videoMeta || modelState.status !== 'ready') return;
    if (!user) {
      setSummaryFeedback({
        type: 'error',
        text: 'Sign in with Google in the header to persist CV summaries to PostgreSQL.',
      });
      return;
    }
    setSavingSummary(true);
    setSummaryFeedback(null);
    try {
      const agg = processorRef.current.getAggregateStats();
      await persistCvAnalysisSession({
        intersectionId: targetIntersectionId,
        videoFileName: videoMeta.fileName,
        videoMimeType: videoMeta.mimeType,
        videoFileSizeBytes: videoMeta.fileSizeBytes,
        videoDurationSec: videoMeta.durationSeconds,
        videoWidth: videoMeta.width,
        videoHeight: videoMeta.height,
        modelName: modelState.info.name,
        executionProvider: modelState.info.executionProvider,
        processedFrames: Math.max(1, agg.processedFrames),
        avgProcessingFps: agg.avgProcessingFps,
        meanConfidence: agg.meanConfidence,
        totalCrossings: agg.totalCrossings,
        directionCounts: agg.directionCounts,
        classCounts: agg.classCounts,
        calibrated: telemetry.calibrationStatus.valid,
        calibratedAvgSpeedKmh: telemetry.calibratedAvgSpeedKmh,
        maxQueueCount: agg.maxQueueCount,
        congestionLevel: telemetry.congestionLevel,
        measuredAtIso: telemetry.measuredAtIso,
      });
      await onRefreshDb();
      setSummaryFeedback({
        type: 'success',
        text: 'Video metadata & CV summary saved to Cloud SQL PostgreSQL (no frames stored).',
      });
    } catch (err) {
      setSummaryFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save CV summary to PostgreSQL.',
      });
    } finally {
      setSavingSummary(false);
    }
  };

  const handleDeleteSavedSummary = async (id: number) => {
    setDeletingSummaryId(id);
    setSummaryFeedback(null);
    try {
      await deletePersistedCvAnalysisSession(id);
      setConfirmDeleteSummaryId(null);
      await onRefreshDb();
      setSummaryFeedback({
        type: 'success',
        text: 'Saved CV summary deleted from Cloud SQL PostgreSQL.',
      });
    } catch (err) {
      setSummaryFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to delete saved summary.',
      });
    } finally {
      setDeletingSummaryId(null);
    }
  };

  const handleAddCamera = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCamera(true);
    setCameraFeedback(null);
    try {
      if (user) {
        await persistCameraSource({
          cameraCode,
          intersectionId,
          direction,
          sourceType,
          streamUrlPlaceholder: streamPlaceholder,
        });
        await onRefreshDb();
        setCameraFeedback('Camera mount saved to PostgreSQL.');
      } else {
        setLocalCameras((prev) => [
          {
            id: Date.now(),
            cameraCode,
            intersectionId,
            direction,
            sourceType,
            streamUrlPlaceholder: streamPlaceholder,
            active: true,
            createdAt: new Date().toISOString(),
          },
          ...prev,
        ]);
        setCameraFeedback('Added to local session (sign in to save to PostgreSQL).');
      }
      setCameraCode(`CAM-BPL-${Math.floor(100 + Math.random() * 899)}`);
    } catch (err) {
      setCameraFeedback(err instanceof Error ? err.message : 'Failed to save camera.');
    } finally {
      setSavingCamera(false);
    }
  };

  const progressPct =
    videoMeta && videoMeta.durationSeconds > 0
      ? Math.min(100, Math.round((currentTimeSec / videoMeta.durationSeconds) * 100))
      : 0;

  const pipelineReadiness = evaluateCvPipelineReadiness({
    hasVideoUrl: Boolean(videoUrl),
    videoMeta,
    modelStatus: modelState.status,
    processingStatus,
  });

  const pipelineStatusLabel: Record<CvPipelineUiStatus, string> = {
    idle: 'Awaiting Video',
    validating: 'Decoding Video...',
    ready: 'Video Loaded',
    processing: 'Detection Running',
    paused: 'Paused',
    stopped: 'Stopped',
    completed: 'Completed',
    error: 'Error',
  };

  const modelStatusLabel =
    modelState.status === 'ready'
      ? `Model Ready (${modelState.info.executionProvider.toUpperCase()})`
      : modelState.status === 'loading'
        ? `Model Loading (${modelState.progressPct}%)`
        : modelState.status === 'error'
          ? 'Model Error'
          : 'Model Idle';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="border-b border-slate-800 pb-5">
        <h2 className="text-xl font-semibold text-slate-50">
          Real Computer Vision Traffic Intelligence
        </h2>
        <p className="mt-1 text-sm text-slate-400 max-w-4xl">
          Browser-native real vehicle detection and anonymous multi-object tracking powered by{' '}
          <span className="text-slate-200 font-medium">ONNX Runtime Web + YOLOv8n (COCO-80)</span>.
          Upload real MP4/WebM/MOV traffic videos to extract actual frames, detect road vehicles
          (car, motorcycle, bus, truck, bicycle), track anonymous IDs across frames, count
          virtual-line crossings, and connect validated measurements to Bhopal intersections. No live
          municipal RTSP CCTV feed is connected; raw video frames stay strictly on-device.
        </p>
        <DataProvenanceLine
          source={telemetry ? 'REAL_CV_INFERENCE' : 'UNCONFIGURED_FEED'}
          details={[
            modelState.status === 'ready'
              ? `Model: ${modelState.info.name} (${modelState.info.executionProvider.toUpperCase()})`
              : 'Model: Not Loaded',
            'Privacy: Anonymous Track IDs Only (No Face/Plate Recognition)',
            'No Live Municipal RTSP CCTV',
          ]}
          className="mt-2"
        />
      </div>

      {/* Model Loader & Controls Strip */}
      <div className="rounded-lg bg-[#111827] border border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Cpu className="w-4 h-4 text-cyan-400 shrink-0" />
            <div>
              <div className="text-sm font-semibold text-slate-100">
                Pretrained Detection Engine — YOLOv8n (COCO-80 ONNX)
              </div>
              <div className="text-xs text-slate-400">
                {modelState.status === 'ready'
                  ? `Active (${modelState.info.executionProvider.toUpperCase()}) · Input 640×640 · Classes: car, motorcycle, bus, truck, bicycle`
                  : modelState.status === 'loading'
                    ? modelState.detail
                    : 'Runs 100% locally via ONNX Runtime Web. Load pretrained weights (~12.2 MB) or select a local .onnx file.'}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={modelState.status === 'loading'}
              onClick={() => void handleLoadPretrainedModel()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium disabled:opacity-50 transition-colors"
            >
              <Cpu className="w-3.5 h-3.5" />
              <span>
                {modelState.status === 'ready'
                  ? 'Reload YOLOv8n ONNX'
                  : modelState.status === 'loading'
                    ? `Loading ${modelState.progressPct}%`
                    : 'Load YOLOv8n (12.2 MB)'}
              </span>
            </button>

            <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-xs text-slate-200 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>Local .onnx</span>
              <input
                type="file"
                accept=".onnx"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.currentTarget.value = '';
                  void handleLoadLocalOnnx(file);
                }}
              />
            </label>
          </div>
        </div>

        {modelState.status === 'loading' && (
          <div className="space-y-1">
            <div className="h-1.5 w-full bg-slate-800 rounded overflow-hidden">
              <div
                className="h-full bg-cyan-500 transition-all duration-200"
                style={{ width: `${modelState.progressPct}%` }}
              />
            </div>
          </div>
        )}

        {modelState.status === 'error' && (
          <div className="rounded-md bg-red-950/50 border border-red-800/80 px-3 py-2.5 text-xs text-red-200 flex items-start justify-between gap-3">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-red-300">Model Loading Error (No Fallback Fake Detections)</div>
                <div className="mt-0.5">{modelState.error}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleLoadPretrainedModel()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-red-900/60 hover:bg-red-800/70 border border-red-700/70 text-red-100 text-[11px] font-medium shrink-0"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Retry Model Load</span>
            </button>
          </div>
        )}

        {modelState.status === 'ready' && (
          <div className="text-[11px] text-slate-400 bg-[#0B1120] border border-slate-800/80 rounded-md px-3 py-2 space-y-1">
            <div className="text-emerald-400 font-medium flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{modelState.info.privacyGuarantee}</span>
            </div>
            <div>
              <span className="text-slate-300 font-medium">Known model limitations: </span>
              {YOLOV8_MODEL_LIMITATIONS[0]} {YOLOV8_MODEL_LIMITATIONS[2]}
            </div>
          </div>
        )}
      </div>

      {/* Main Split: Video Processor (left 7 cols) + Configuration & Persistence (right 5 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 space-y-5">
          {/* Video Input, Synchronized Detection Overlay & Playback Controls */}
          <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  Uploaded Traffic Video &amp; Live Detection Overlay
                </h3>
                <div className="text-xs text-slate-400 mt-0.5">
                  {videoMeta && videoMeta.width > 0
                    ? `${videoMeta.fileName} · ${videoMeta.width}×${videoMeta.height} · ${videoMeta.durationSeconds}s · ${(videoMeta.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB`
                    : 'Upload MP4, WebM, OGG, or MOV traffic video (up to 250 MB / 30 min)'}
                </div>
              </div>

              <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer transition-colors">
                <Upload className="w-3.5 h-3.5" />
                <span>Upload Traffic Video</span>
                <input
                  type="file"
                  accept="video/mp4,video/webm,video/ogg,video/quicktime,.mp4,.webm,.ogv,.mov"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.currentTarget.value = '';
                    handleVideoFileSelect(file);
                  }}
                />
              </label>
            </div>

            {videoError && (
              <div className="rounded-md bg-red-950/50 border border-red-800/80 px-3 py-2.5 text-xs text-red-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span>{videoError}</span>
              </div>
            )}

            {processingError && (
              <div className="rounded-md bg-amber-950/50 border border-amber-800/80 px-3 py-2.5 text-xs text-amber-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>{processingError}</span>
              </div>
            )}

            {/* Video + Synchronized Overlay Stage */}
            <div className="relative rounded-md overflow-hidden border border-slate-800 bg-[#090D16] min-h-[300px] flex items-center justify-center">
              {videoUrl ? (
                <div className="relative w-full">
                  <video
                    ref={videoRef}
                    src={videoUrl}
                    preload="auto"
                    muted
                    playsInline
                    onLoadedMetadata={handleVideoLoadedMetadata}
                    onLoadedData={handleVideoLoadedMetadata}
                    onError={handleVideoElementError}
                    onEnded={() => {
                      stopProcessingLoop();
                      setProcessingStatus('completed');
                    }}
                    className="w-full max-h-[420px] object-contain block bg-black"
                  />
                  <canvas
                    ref={overlayCanvasRef}
                    className="absolute inset-0 w-full h-full object-contain pointer-events-none"
                  />
                </div>
              ) : (
                <div className="p-8 text-center space-y-2 max-w-md">
                  <Video className="w-8 h-8 text-slate-600 mx-auto" />
                  <div className="text-sm font-medium text-slate-300">
                    No Traffic Video Loaded
                  </div>
                  <p className="text-xs text-slate-500">
                    Synthetic canvas rectangles have been removed. Load the YOLOv8n ONNX model and
                    upload a real road video (MP4/WebM/MOV) to run real vehicle detection and
                    tracking.
                  </p>
                </div>
              )}
            </div>

            {/* Playback, Inference Rate & Frame Progress */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={!pipelineReadiness.canStartDetection}
                    onClick={() => void handleToggleProcessing()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    {processingStatus === 'processing' ? (
                      <>
                        <Pause className="w-3.5 h-3.5" />
                        <span>Pause</span>
                      </>
                    ) : processingStatus === 'paused' || processingStatus === 'stopped' ? (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        <span>Resume Detection</span>
                      </>
                    ) : processingStatus === 'completed' ? (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        <span>Restart Detection</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        <span>Start Real Detection</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={processingStatus !== 'processing' && processingStatus !== 'paused'}
                    onClick={handleStopProcessing}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-xs text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Square className="w-3.5 h-3.5 text-rose-400" />
                    <span>Stop</span>
                  </button>

                  <button
                    type="button"
                    disabled={!pipelineReadiness.canStartDetection}
                    onClick={() => void handleStepFrame()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-xs text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <StepForward className="w-3.5 h-3.5" />
                    <span>Step Frame</span>
                  </button>

                  <button
                    type="button"
                    disabled={!videoUrl}
                    onClick={handleResetAnalysis}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-xs text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 text-xs font-mono tabular-nums text-slate-400">
                  <span className="px-2 py-0.5 rounded bg-[#0B1120] border border-slate-800 text-slate-200">
                    {pipelineStatusLabel[processingStatus]}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-[#0B1120] border border-slate-800 text-cyan-300">
                    {modelStatusLabel}
                  </span>
                  <span>
                    Frame: <span className="text-slate-100">{telemetry?.frameIndex ?? 0}</span>
                  </span>
                  <span>
                    FPS:{' '}
                    <span className="text-cyan-400">{telemetry?.processingFps ?? 0}</span>
                  </span>
                </div>
              </div>

              {pipelineReadiness.blockingReason && (
                <div className="text-[11px] text-slate-400 bg-[#0B1120] border border-slate-800/80 rounded px-2.5 py-1.5">
                  {pipelineReadiness.blockingReason}
                </div>
              )}

              {/* Frame progress bar */}
              <div className="space-y-1">
                <div className="h-1.5 w-full bg-slate-800 rounded overflow-hidden">
                  <div
                    className="h-full bg-blue-500 transition-all duration-150"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500">
                  <span>
                    Video Time: {currentTimeSec.toFixed(1)}s /{' '}
                    {videoMeta?.durationSeconds ? `${videoMeta.durationSeconds}s` : '0.0s'} ({progressPct}%)
                  </span>
                  <span>
                    Inference: {telemetry ? `${telemetry.inferenceMs} ms` : '—'} · Confidence:{' '}
                    {telemetry ? `${(telemetry.meanConfidence * 100).toFixed(1)}%` : '—'}
                  </span>
                </div>
              </div>

              {/* Inference tuning sliders */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1 border-t border-slate-800 text-xs">
                <label className="space-y-1">
                  <div className="flex justify-between text-slate-400">
                    <span>Confidence Threshold</span>
                    <span className="font-mono text-slate-200">
                      {(confidenceThreshold * 100).toFixed(0)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={0.8}
                    step={0.05}
                    value={confidenceThreshold}
                    onChange={(e) => setConfidenceThreshold(Number(e.target.value))}
                    className="w-full accent-cyan-500"
                  />
                </label>

                <label className="space-y-1">
                  <div className="flex justify-between text-slate-400">
                    <span>Target Sample Rate</span>
                    <span className="font-mono text-slate-200">{targetFps} FPS</span>
                  </div>
                  <input
                    type="range"
                    min={2}
                    max={10}
                    step={1}
                    value={targetFps}
                    onChange={(e) => setTargetFps(Number(e.target.value))}
                    className="w-full accent-cyan-500"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* Live Traffic Measurements & Active Tracks */}
          <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-100">
                Measured Traffic Telemetry (Real Frame Inference)
              </h3>
              <span className="text-[11px] font-mono text-slate-500">
                {telemetry ? `Measured ${telemetry.measuredAtIso}` : 'Awaiting processed video frames'}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                <div className="text-slate-400">Active Vehicles</div>
                <div className="mt-1 text-lg font-mono tabular-nums font-semibold text-slate-100">
                  {telemetry?.detections.length ?? 0}
                </div>
                <div className="text-[11px] text-slate-500">
                  {telemetry?.activeTracks.filter((t) => t.missedFrames === 0).length ?? 0} tracked IDs
                </div>
              </div>

              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                <div className="text-slate-400">Line Crossings</div>
                <div className="mt-1 text-lg font-mono tabular-nums font-semibold text-emerald-400">
                  {telemetry?.totalCrossings ?? 0}
                </div>
                <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                  Flow ~{telemetry?.flowVehPerHr ?? 0} veh/hr
                </div>
              </div>

              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                <div className="text-slate-400">Calibrated Speed</div>
                <div className="mt-1 text-lg font-mono tabular-nums font-semibold text-cyan-400">
                  {telemetry?.calibratedAvgSpeedKmh !== null &&
                  telemetry?.calibratedAvgSpeedKmh !== undefined
                    ? `${telemetry.calibratedAvgSpeedKmh} km/h`
                    : 'N/A'}
                </div>
                <div className="text-[11px] text-amber-300/90">
                  {calibrationEval.valid ? 'Calibrated planar ref' : 'Uncalibrated camera'}
                </div>
              </div>

              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                <div className="text-slate-400">Est. Queue / State</div>
                <div className="mt-1 text-lg font-mono tabular-nums font-semibold text-slate-100">
                  {telemetry?.estimatedQueueCount ?? 0}{' '}
                  <span className="text-xs font-normal uppercase text-amber-400">
                    {telemetry?.congestionLevel ?? 'free'}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500">Monocular estimate</div>
              </div>
            </div>

            {/* Direction-Wise & Class-Wise Breakdown */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3 space-y-2">
                <div className="text-slate-300 font-medium">Direction-Wise Crossings</div>
                <div className="grid grid-cols-4 gap-2 text-center font-mono tabular-nums">
                  {(['N', 'S', 'E', 'W'] as const).map((dir) => (
                    <div key={dir} className="rounded bg-[#111827] border border-slate-800 py-1.5">
                      <div className="text-slate-500">{dir}</div>
                      <div className="text-slate-100 font-semibold">
                        {telemetry?.directionCounts[dir] ?? 0}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3 space-y-2">
                <div className="text-slate-300 font-medium">Counted Vehicle Classes</div>
                <div className="grid grid-cols-5 gap-1.5 text-center font-mono tabular-nums text-[11px]">
                  {(['car', 'motorcycle', 'bus', 'truck', 'bicycle'] as const).map((cls) => (
                    <div key={cls} className="rounded bg-[#111827] border border-slate-800 py-1.5">
                      <div className="text-slate-500 truncate px-0.5">{cls.slice(0, 4)}</div>
                      <div className="text-slate-100 font-semibold">
                        {telemetry?.classCounts[cls] ?? 0}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="text-[11px] text-slate-500 leading-relaxed">
              <span className="text-slate-400 font-medium">Queue &amp; speed caveats: </span>
              {QUEUE_ESTIMATION_LIMITATION_NOTE}
            </div>

            {/* Active Anonymous Tracks Table */}
            <div className="border-t border-slate-800 pt-3">
              <div className="text-xs font-medium text-slate-300 mb-2">
                Active Anonymous Vehicle Tracks (Ephemeral IDs)
              </div>
              {!telemetry || telemetry.activeTracks.filter((t) => t.missedFrames === 0).length === 0 ? (
                <div className="text-xs text-slate-500 py-3">
                  No active vehicles detected in the current frame.
                </div>
              ) : (
                <div className="overflow-x-auto max-h-48 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs font-mono">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-1.5 pr-3">Track ID</th>
                        <th className="py-1.5 pr-3">Class</th>
                        <th className="py-1.5 pr-3">Conf</th>
                        <th className="py-1.5 pr-3">Dir</th>
                        <th className="py-1.5 pr-3">Speed</th>
                        <th className="py-1.5">State</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {telemetry.activeTracks
                        .filter((t) => t.missedFrames === 0)
                        .slice(0, 16)
                        .map((tr) => (
                          <tr key={tr.trackId} className="text-slate-200">
                            <td className="py-1.5 pr-3 text-cyan-400">{tr.trackId}</td>
                            <td className="py-1.5 pr-3 capitalize">{tr.vehicleClass}</td>
                            <td className="py-1.5 pr-3">{(tr.confidence * 100).toFixed(0)}%</td>
                            <td className="py-1.5 pr-3">{tr.direction}</td>
                            <td className="py-1.5 pr-3 text-slate-300">
                              {tr.estimatedSpeedKmh !== null
                                ? `${tr.estimatedSpeedKmh} km/h`
                                : 'Uncalibrated'}
                            </td>
                            <td className="py-1.5">
                              <span className={tr.isQueued ? 'text-red-400' : 'text-emerald-400'}>
                                {tr.isQueued ? 'Queued' : 'Moving'}
                              </span>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Column: Counting Lines, Calibration, Intersection Integration, DB History & Camera Registry */}
        <div className="xl:col-span-5 space-y-5">
          {/* Virtual Counting Lines & Calibration */}
          <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sliders className="w-4 h-4 text-blue-400" />
                <h3 className="text-sm font-semibold text-slate-100">
                  Virtual Counting Lines &amp; Calibration
                </h3>
              </div>
              <button
                type="button"
                disabled={countingLines.length >= 3}
                onClick={handleAddCountingLine}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-[11px] text-slate-200 disabled:opacity-40"
              >
                <Plus className="w-3 h-3" />
                <span>Add Line</span>
              </button>
            </div>

            <div className="space-y-3">
              {countingLines.map((line, idx) => (
                <div
                  key={line.id}
                  className="rounded-md bg-[#0B1120] border border-slate-800 p-3 space-y-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-200">{line.label}</span>
                    {idx > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setCountingLines((prev) => prev.filter((l) => l.id !== line.id))
                        }
                        className="text-slate-500 hover:text-red-400"
                        aria-label={`Remove ${line.label}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px] text-slate-400">
                      <span>Vertical Position (Y)</span>
                      <span className="font-mono text-slate-200">
                        {Math.round(line.y1 * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.15}
                      max={0.88}
                      step={0.02}
                      value={line.y1}
                      onChange={(e) => {
                        const y = Number(e.target.value);
                        setCountingLines((prev) =>
                          prev.map((l) => (l.id === line.id ? { ...l, y1: y, y2: y } : l)),
                        );
                      }}
                      className="w-full accent-blue-500"
                    />
                  </label>

                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <label className="space-y-1">
                      <span className="text-slate-400 block">Upward Crossing</span>
                      <select
                        value={line.positiveDirection}
                        onChange={(e) =>
                          setCountingLines((prev) =>
                            prev.map((l) =>
                              l.id === line.id
                                ? { ...l, positiveDirection: e.target.value as CardinalDirection }
                                : l,
                            ),
                          )
                        }
                        className="w-full rounded bg-[#111827] border border-slate-700 px-2 py-1 text-slate-100"
                      >
                        <option value="N">North (N)</option>
                        <option value="S">South (S)</option>
                        <option value="E">East (E)</option>
                        <option value="W">West (W)</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-slate-400 block">Downward Crossing</span>
                      <select
                        value={line.negativeDirection}
                        onChange={(e) =>
                          setCountingLines((prev) =>
                            prev.map((l) =>
                              l.id === line.id
                                ? { ...l, negativeDirection: e.target.value as CardinalDirection }
                                : l,
                            ),
                          )
                        }
                        className="w-full rounded bg-[#111827] border border-slate-700 px-2 py-1 text-slate-100"
                      >
                        <option value="S">South (S)</option>
                        <option value="N">North (N)</option>
                        <option value="E">East (E)</option>
                        <option value="W">West (W)</option>
                      </select>
                    </label>
                  </div>
                </div>
              ))}
            </div>

            {/* Camera Calibration */}
            <div className="border-t border-slate-800 pt-4 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-medium text-slate-200">
                  Camera Speed Calibration (Pixel-to-Meter)
                </span>
                <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={calibration.enabled}
                    onChange={(e) =>
                      setCalibration((prev) => ({ ...prev, enabled: e.target.checked }))
                    }
                    className="rounded accent-cyan-500"
                  />
                  <span>Enable</span>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-slate-400 block">Ground Distance (m)</span>
                  <input
                    type="number"
                    min={0.5}
                    max={200}
                    step={0.5}
                    disabled={!calibration.enabled}
                    value={calibration.referenceMeters}
                    onChange={(e) =>
                      setCalibration((prev) => ({
                        ...prev,
                        referenceMeters: Number(e.target.value),
                      }))
                    }
                    className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-2.5 py-1.5 font-mono text-slate-100 disabled:opacity-50"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-400 block">Pixel Span (px)</span>
                  <input
                    type="number"
                    min={10}
                    max={4000}
                    step={5}
                    disabled={!calibration.enabled}
                    value={calibration.referencePixels}
                    onChange={(e) =>
                      setCalibration((prev) => ({
                        ...prev,
                        referencePixels: Number(e.target.value),
                      }))
                    }
                    className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-2.5 py-1.5 font-mono text-slate-100 disabled:opacity-50"
                  />
                </label>
              </div>
              <div
                className={`text-[11px] ${
                  calibrationEval.valid ? 'text-emerald-400' : 'text-amber-300/90'
                }`}
              >
                {calibrationEval.reason}
              </div>
            </div>
          </div>

          {/* Intersection Intelligence Integration & Predictive Control Pipeline (Module 5) */}
          <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Radio className="w-4 h-4 text-cyan-400" />
                <h3 className="text-sm font-semibold text-slate-100">
                  Predictive Telemetry Pipeline &amp; Persistence
                </h3>
              </div>
              <span className="font-mono text-[11px] text-slate-400">
                Trace: {recordedCvTraceCount} pkts
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="space-y-1 block sm:col-span-2">
                <span className="text-slate-400 block">Target Bhopal Intersection</span>
                <select
                  value={targetIntersectionId}
                  onChange={(e) => setTargetIntersectionId(e.target.value)}
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                >
                  {network.intersections.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name} ({n.corridor})
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 block">
                <span className="text-slate-400 block">Camera Telemetry ID</span>
                <input
                  type="text"
                  value={targetCameraId}
                  onChange={(e) => setTargetCameraId(e.target.value)}
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-2.5 py-1.5 font-mono text-slate-100"
                />
              </label>

              <label className="space-y-1 block">
                <span className="text-slate-400 block">Approach Direction</span>
                <select
                  value={targetApproachDirection}
                  onChange={(e) => setTargetApproachDirection(e.target.value as CardinalDirection)}
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-2.5 py-1.5 text-slate-100"
                >
                  <option value="N">Northbound (N)</option>
                  <option value="S">Southbound (S)</option>
                  <option value="E">Eastbound (E)</option>
                  <option value="W">Westbound (W)</option>
                </select>
              </label>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-md bg-[#0B1120] border border-slate-800 px-3 py-2">
              <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoStreamControl}
                  onChange={(e) => setAutoStreamControl(e.target.checked)}
                  className="rounded accent-cyan-500"
                />
                <span>Auto-stream validated CV packets (~2.5s)</span>
              </label>
              {recordedCvTraceCount > 0 &&
                (confirmClearTrace ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        onClearRecordedCvTrace();
                        setConfirmClearTrace(false);
                      }}
                      className="text-[11px] px-2 py-0.5 rounded border border-red-800/70 bg-red-950/50 text-red-200"
                    >
                      Confirm Clear
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearTrace(false)}
                      className="text-[11px] text-slate-400 hover:text-slate-200"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearTrace(true)}
                    className="text-[11px] text-slate-400 hover:text-slate-200 underline"
                  >
                    Clear replay trace
                  </button>
                ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={!telemetry || syncingTelemetry}
                onClick={() => void handlePushToIntersection()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-medium disabled:opacity-40"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{syncingTelemetry ? 'Syncing...' : 'Send to Predictive Control'}</span>
              </button>

              <button
                type="button"
                disabled={reportingFailure}
                onClick={() => void handleManualCameraFallback()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-amber-700/70 bg-amber-950/30 hover:bg-amber-950/60 text-amber-200 font-medium disabled:opacity-40"
              >
                <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                <span>{reportingFailure ? 'Falling back...' : 'Test Camera Fallback'}</span>
              </button>

              <button
                type="button"
                disabled={!telemetry || savingSummary}
                onClick={() => void handleSaveSummaryToDb()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-slate-200 font-medium disabled:opacity-40"
              >
                <Database className="w-3.5 h-3.5 text-emerald-400" />
                <span>{savingSummary ? 'Saving...' : 'Save Summary to PostgreSQL'}</span>
              </button>
            </div>

            {telemetryFeedback && (
              <div
                className={`rounded-md border px-3 py-2 text-xs flex items-center gap-2 ${
                  telemetryFeedback.type === 'error'
                    ? 'border-red-800/70 bg-red-950/40 text-red-200'
                    : 'border-cyan-800/60 bg-cyan-950/25 text-cyan-200'
                }`}
              >
                {telemetryFeedback.type === 'error' ? (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-red-400" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-cyan-400" />
                )}
                <span>{telemetryFeedback.text}</span>
              </div>
            )}
            {summaryFeedback && (
              <div
                className={`rounded-md border px-3 py-2 text-xs flex items-center gap-2 ${
                  summaryFeedback.type === 'error'
                    ? 'border-red-800/70 bg-red-950/40 text-red-200'
                    : 'border-emerald-800/60 bg-emerald-950/30 text-emerald-200'
                }`}
              >
                {summaryFeedback.type === 'error' ? (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-red-400" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                )}
                <span>{summaryFeedback.text}</span>
              </div>
            )}

            {/* Live Target Intersection Predictive State (Camera vs Simulation Provenance) */}
            {(() => {
              const targetState = snapshot?.predictiveControl?.trafficStates[targetIntersectionId];
              const outgoingForecasts =
                snapshot?.predictiveControl?.downstreamForecasts.filter(
                  (f) => f.fromIntersectionId === targetIntersectionId,
                ) ?? [];
              if (!targetState) return null;
              return (
                <div className="border-t border-slate-800 pt-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-medium text-slate-200">
                      <Activity className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Active Control State ({targetIntersectionId})</span>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded font-mono text-[10px] font-semibold ${
                        targetState.activeControlSource === 'REAL_CV_INFERENCE'
                          ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                          : targetState.activeControlSource === 'MANUAL'
                            ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                            : targetState.fallbackActive
                              ? 'bg-amber-950/60 text-amber-300 border border-amber-700/60'
                              : 'bg-slate-800 text-slate-300 border border-slate-700'
                      }`}
                    >
                      {targetState.fallbackActive
                        ? 'SIMULATION (FALLBACK)'
                        : targetState.activeControlSource}
                    </span>
                  </div>

                  {targetState.fallbackActive && targetState.fallbackReason && (
                    <div className="rounded bg-amber-950/40 border border-amber-800/60 px-2.5 py-1.5 text-[11px] text-amber-200">
                      {targetState.fallbackReason}
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <div className="rounded bg-[#0B1120] border border-slate-800 p-2 space-y-0.5">
                      <div className="text-cyan-300 font-medium">Camera-Derived (CV)</div>
                      {targetState.cameraDerived ? (
                        <div className="font-mono text-slate-300 space-y-0.5">
                          <div>
                            Queue est: {targetState.cameraDerived.perspectiveAdjustedQueueRange[0]}–
                            {targetState.cameraDerived.perspectiveAdjustedQueueRange[1]} veh
                          </div>
                          <div>
                            Demand NS/EW: {targetState.cameraDerived.approachDemandScore.NS.toFixed(1)} /{' '}
                            {targetState.cameraDerived.approachDemandScore.EW.toFixed(1)}
                          </div>
                          <div>
                            Uncertainty: {Math.round(targetState.uncertaintyPct)}% ·{' '}
                            {targetState.calibrationAvailable &&
                            targetState.calibratedSpeedKmh !== null
                              ? `${targetState.calibratedSpeedKmh} km/h`
                              : 'Speed N/A'}
                          </div>
                        </div>
                      ) : (
                        <div className="text-slate-500">No active camera telemetry</div>
                      )}
                    </div>

                    <div className="rounded bg-[#0B1120] border border-slate-800 p-2 space-y-0.5">
                      <div className="text-slate-300 font-medium">Simulated Baseline</div>
                      <div className="font-mono text-slate-400 space-y-0.5">
                        <div>
                          Queue NS/EW: {targetState.simulatedBaseline.queueByAxis.NS} /{' '}
                          {targetState.simulatedBaseline.queueByAxis.EW} veh
                        </div>
                        <div>
                          Occupancy: {targetState.simulatedBaseline.occupancyPct.toFixed(0)}%
                        </div>
                        <div>
                          Downstream cap NS/EW:{' '}
                          {targetState.simulatedBaseline.downstreamReceivingCapacityPct.NS.toFixed(0)}% /{' '}
                          {targetState.simulatedBaseline.downstreamReceivingCapacityPct.EW.toFixed(0)}%
                        </div>
                      </div>
                    </div>
                  </div>

                  {outgoingForecasts.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-slate-400 font-medium">
                        Outgoing Downstream Arrival Forecasts
                      </div>
                      <div className="space-y-1 max-h-28 overflow-y-auto">
                        {outgoingForecasts.slice(0, 3).map((fc) => (
                          <div
                            key={`${fc.segmentId}-${fc.toIntersectionId}`}
                            className="flex items-center justify-between rounded bg-[#0B1120] border border-slate-800/80 px-2 py-1 text-[11px] font-mono text-slate-300"
                          >
                            <span className="truncate pr-2">→ {fc.toIntersectionId}</span>
                            <span className="shrink-0 text-cyan-300">
                              ~{fc.expectedVehiclesNext30s} veh/30s in {fc.estimatedTravelTimeSec}s (±
                              {fc.travelTimeUncertaintySec}s) ·{' '}
                              {fc.speedSourceUsed === 'CALIBRATED_CV' ? 'Calib' : 'BPR'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Saved Cloud SQL CV Analysis Summaries */}
            <div className="border-t border-slate-800 pt-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-medium text-slate-300">
                  Saved Video Processing Summaries (PostgreSQL)
                </span>
                <span className="font-mono text-slate-500">{persistedCvSessions.length} saved</span>
              </div>
              {persistedCvSessions.length === 0 ? (
                <div className="text-slate-500">
                  {user
                    ? 'No video summaries persisted yet.'
                    : 'Sign in with Google to view and store your PostgreSQL CV summaries.'}
                </div>
              ) : (
                <div className="divide-y divide-slate-800/70 max-h-44 overflow-y-auto">
                  {persistedCvSessions.map((sess) => (
                    <div
                      key={sess.id}
                      className="py-2 flex items-center justify-between gap-2 text-[11px]"
                    >
                      <div className="min-w-0">
                        <div className="text-slate-200 font-medium truncate">
                          {sess.videoFileName}
                        </div>
                        <div className="text-slate-400 font-mono">
                          {sess.intersectionId} · {sess.totalCrossings} crossings ·{' '}
                          {sess.processedFrames} frames · {(sess.meanConfidence * 100).toFixed(0)}% conf
                        </div>
                      </div>
                      {confirmDeleteSummaryId === sess.id ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={deletingSummaryId === sess.id}
                            onClick={() => void handleDeleteSavedSummary(sess.id)}
                            className="px-2 py-0.5 rounded border border-red-800/70 bg-red-950/50 text-red-200 text-[10px] disabled:opacity-50"
                          >
                            {deletingSummaryId === sess.id ? '...' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            disabled={deletingSummaryId === sess.id}
                            onClick={() => setConfirmDeleteSummaryId(null)}
                            className="px-2 py-0.5 rounded border border-slate-700 bg-[#0B1120] text-slate-300 text-[10px]"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={deletingSummaryId !== null}
                          onClick={() => setConfirmDeleteSummaryId(sess.id)}
                          className="text-slate-500 hover:text-red-400 shrink-0 disabled:opacity-50"
                          aria-label="Delete saved CV summary"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Preserved Camera Mount Registry */}
          <form
            onSubmit={handleAddCamera}
            className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4"
          >
            <h3 className="text-sm font-semibold text-slate-100">Register Camera Mount</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-slate-400 block">Camera Code</span>
                <input
                  type="text"
                  required
                  value={cameraCode}
                  onChange={(e) => setCameraCode(e.target.value)}
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400 block">Bhopal Intersection</span>
                <select
                  value={intersectionId}
                  onChange={(e) => setIntersectionId(e.target.value)}
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                >
                  {network.intersections.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-slate-400 block">Approach Direction</span>
                <select
                  value={direction}
                  onChange={(e) => setDirection(e.target.value as CardinalDirection)}
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                >
                  <option value="N">Northbound (N)</option>
                  <option value="S">Southbound (S)</option>
                  <option value="E">Eastbound (E)</option>
                  <option value="W">Westbound (W)</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-slate-400 block">Feed Mode</span>
                <select
                  value={sourceType}
                  onChange={(e) =>
                    setSourceType(
                      e.target.value as
                        | 'local_video_upload'
                        | 'rtsp_unconfigured'
                        | 'simulated_test',
                    )
                  }
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                >
                  <option value="local_video_upload">Local Video Upload (ONNX CV)</option>
                  <option value="rtsp_unconfigured">RTSP (Unconfigured Hardware)</option>
                  <option value="simulated_test">Simulated Reference</option>
                </select>
              </label>
            </div>
            <label className="space-y-1 text-xs block">
              <span className="text-slate-400 block">RTSP Stream Placeholder (No Credentials)</span>
              <input
                type="text"
                value={streamPlaceholder}
                onChange={(e) => setStreamPlaceholder(e.target.value)}
                className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-200 font-mono"
              />
            </label>
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-slate-400">
                {cameraFeedback ?? (user ? 'Saves to PostgreSQL' : 'Local session unless signed in')}
              </span>
              <button
                type="submit"
                disabled={savingCamera}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium whitespace-nowrap disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{savingCamera ? 'Saving...' : 'Register Camera'}</span>
              </button>
            </div>
          </form>

          <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">Registered Camera Mounts</h3>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                {allCameras.length} configured
              </span>
            </div>
            {allCameras.length === 0 ? (
              <div className="py-5 text-center text-xs text-slate-500 space-y-1">
                <Camera className="w-5 h-5 mx-auto text-slate-600" />
                <div>No cameras registered yet.</div>
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70 text-xs">
                {allCameras.map((cam) => {
                  const node = network.intersections.find((n) => n.id === cam.intersectionId);
                  return (
                    <div key={cam.id} className="py-2.5 flex items-center justify-between gap-3">
                      <div>
                        <div className="font-mono font-medium text-slate-200">{cam.cameraCode}</div>
                        <div className="text-slate-400">
                          {node?.name ?? cam.intersectionId} · Approach {cam.direction}
                        </div>
                      </div>
                      <span className="text-cyan-300 font-medium whitespace-nowrap">
                        {cam.sourceType.replace(/_/g, ' ')}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
