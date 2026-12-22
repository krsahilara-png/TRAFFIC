import { memo, useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { User } from 'firebase/auth';
import {
  Camera,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  FileText,
  Pause,
  Play,
  Plus,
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
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  ConfirmDialog,
  DataTableContainer,
  EmptyState,
  INPUT_CLS,
  NoticeBanner,
  PageHeader,
  ProvenanceChip,
  SectionCard,
  SegmentedTabs,
  SELECT_CLS,
  StatusBadge,
  TABLE_HEAD_CLS,
  TABLE_TD_CLS,
  TABLE_TH_CLS,
  TABLE_TR_CLS,
} from '../components/ui/ControlRoomPrimitives.tsx';
import {
  DEFAULT_YOLOV8N_ONNX_URL,
  OnnxYoloVehicleDetector,
  YOLO_INPUT_SIZE,
} from '../cv/yoloDetector.ts';
import { TrafficVideoProcessor } from '../cv/videoPipeline.ts';
import {
  AdaptiveFrameScheduler,
  PERFORMANCE_MODE_META,
  type CvPerformanceMetrics,
  type CvPerformanceMode,
} from '../cv/frameScheduler.ts';
import {
  DEFAULT_COUNTING_LINES,
  QUEUE_ESTIMATION_LIMITATION_NOTE,
  evaluateCameraCalibration,
} from '../cv/trafficMetrics.ts';
import {
  type CvPipelineUiStatus,
  evaluateCvPipelineReadiness,
  extractLetterboxedFrameFromVideo,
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
import { VideoIncidentPanel } from '../components/intelligence/VideoIncidentPanel.tsx';
import { CameraCalibrationWizard } from '../components/intelligence/CameraCalibrationWizard.tsx';
import { FourWayJunctionPanel } from '../components/intelligence/FourWayJunctionPanel.tsx';
import { QueueSpillbackPanel } from '../components/intelligence/QueueSpillbackPanel.tsx';
import { TrajectoryAnalyticsPanel } from '../components/intelligence/TrajectoryAnalyticsPanel.tsx';
import {
  CvPipelineStatusPanel,
  computePipelineStages,
  type TelemetrySyncState,
} from '../components/intelligence/CvPipelineStatusPanel.tsx';
import {
  buildDemoSessionReport,
  formatDemoReportText,
  triggerTextDownload,
  type SessionErrorEntry,
  type SignalRecommendationHistoryEntry,
} from '../cv/demoReport.ts';
import { buildFourWayJunctionIntelligence } from '../intelligence/fourWayIntelligence.ts';
import {
  DEFAULT_APPROACH_NAMES,
  loadCalibrationProfile,
} from '../cv/calibrationStore.ts';
import {
  MODEL_CLASS_PROFILES,
  type ModelClassProfile,
} from '../cv/modelProfiles.ts';
import {
  describeCameraIntegrationCategory,
  requestBrowserWebcamStream,
  resolveCameraDisplayBadge,
  stopMediaStreamSafely,
  type CameraAdapterReadinessSnapshot,
  type CameraConnectionStatus,
  type CameraSourceKind,
} from '../cv/cameraSources.ts';
import {
  VideoIncidentAnalyzer,
  type VideoIncidentAlert,
} from '../intelligence/incidentDetector.ts';
import {
  createTrafficIncidentApi,
  deletePersistedCvAnalysisSession,
  fetchCameraAdapterStatusApi,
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

const READY_STATE_LABELS: Record<number, string> = {
  0: 'HAVE_NOTHING',
  1: 'HAVE_METADATA',
  2: 'HAVE_CURRENT_DATA',
  3: 'HAVE_FUTURE_DATA',
  4: 'HAVE_ENOUGH_DATA',
};

const NETWORK_STATE_LABELS: Record<number, string> = {
  0: 'NETWORK_EMPTY',
  1: 'NETWORK_IDLE',
  2: 'NETWORK_LOADING',
  3: 'NETWORK_NO_SOURCE',
};

const MEDIA_ERROR_LABELS: Record<number, string> = {
  1: 'MEDIA_ERR_ABORTED',
  2: 'MEDIA_ERR_NETWORK',
  3: 'MEDIA_ERR_DECODE',
  4: 'MEDIA_ERR_SRC_NOT_SUPPORTED',
};

const TRACKED_MEDIA_EVENTS = [
  'loadstart',
  'loadedmetadata',
  'loadeddata',
  'canplay',
  'canplaythrough',
  'play',
  'playing',
  'pause',
  'waiting',
  'stalled',
  'suspend',
  'abort',
  'emptied',
  'seeking',
  'seeked',
  'ended',
  'error',
] as const;

function formatBufferedRanges(buffered: TimeRanges): string {
  if (!buffered || buffered.length === 0) return 'none';
  const parts: string[] = [];
  for (let i = 0; i < buffered.length; i += 1) {
    parts.push(`${buffered.start(i).toFixed(2)}–${buffered.end(i).toFixed(2)}s`);
  }
  return parts.join(', ');
}

function formatMediaError(err: MediaError | null): string {
  if (!err) return 'none';
  const label = MEDIA_ERROR_LABELS[err.code] ?? 'UNKNOWN_MEDIA_ERROR';
  const msg = err.message ? ` — ${err.message}` : '';
  return `code ${err.code} (${label})${msg}`;
}

function diagClock(): string {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

interface MediaDiagDomRefs {
  currentTime?: HTMLSpanElement | null;
  duration?: HTMLSpanElement | null;
  paused?: HTMLSpanElement | null;
  ended?: HTMLSpanElement | null;
  readyState?: HTMLSpanElement | null;
  networkState?: HTMLSpanElement | null;
  error?: HTMLSpanElement | null;
  playbackRate?: HTMLSpanElement | null;
  buffered?: HTMLSpanElement | null;
  quality?: HTMLSpanElement | null;
  blobStatus?: HTMLSpanElement | null;
  mounts?: HTMLSpanElement | null;
  lastEvent?: HTMLSpanElement | null;
  lastInterruption?: HTMLSpanElement | null;
  log?: HTMLPreElement | null;
  copyBtn?: HTMLButtonElement | null;
}

interface PersistentVideoStageProps {
  videoUrl: string | null;
  isSmoothMode: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  overlayCanvasRef: RefObject<HTMLCanvasElement | null>;
  onLoadedMetadata: () => void;
  onError: () => void;
  onEnded: () => void;
  onStageLifecycle: (phase: 'mount' | 'unmount') => void;
}

/**
 * Strictly memoized single persistent <video> + <canvas> stage.
 * Prevents WebSocket snapshot ticks (~1 Hz), AI telemetry, and unrelated page state updates
 * from re-rendering or remounting the HTMLVideoElement during playback.
 */
const PersistentVideoStage = memo(function PersistentVideoStage({
  videoUrl,
  isSmoothMode,
  videoRef,
  overlayCanvasRef,
  onLoadedMetadata,
  onError,
  onEnded,
  onStageLifecycle,
}: PersistentVideoStageProps) {
  useEffect(() => {
    onStageLifecycle('mount');
    return () => {
      onStageLifecycle('unmount');
    };
  }, [onStageLifecycle]);

  return (
    <div className={isSmoothMode ? 'relative w-full' : 'relative w-full [contain:layout_paint]'}>
      <video
        ref={videoRef}
        src={videoUrl ?? undefined}
        controls={isSmoothMode}
        preload="auto"
        muted
        playsInline
        disablePictureInPicture
        onLoadedMetadata={onLoadedMetadata}
        onLoadedData={onLoadedMetadata}
        onError={onError}
        onEnded={onEnded}
        className={
          isSmoothMode
            ? 'w-full max-h-[460px] object-contain block bg-black'
            : 'w-full max-h-[460px] object-contain block bg-black transform-gpu'
        }
      />
      <canvas
        ref={overlayCanvasRef}
        className={`absolute inset-0 w-full h-full object-contain pointer-events-none transform-gpu ${
          isSmoothMode ? 'hidden' : ''
        }`}
      />
    </div>
  );
});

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
  const incidentAnalyzerRef = useRef<VideoIncidentAnalyzer>(new VideoIncidentAnalyzer());
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const processingLoopRef = useRef<number | null>(null);
  const rvfcHandleRef = useRef<number | null>(null);
  const playbackRafRef = useRef<number | null>(null);
  const uiMonitorRafRef = useRef<number | null>(null);
  const qualityTimerRef = useRef<number | null>(null);
  const lastUiTickRef = useRef(0);
  const lastPerfFlushRef = useRef(0);
  const busyFrameRef = useRef(false);
  const isProcessingRef = useRef(false);
  const isDiagnosticPlayRef = useRef(false);
  const runEpochRef = useRef(0);
  const schedulerRef = useRef<AdaptiveFrameScheduler>(new AdaptiveFrameScheduler());
  const workerRef = useRef<Worker | null>(null);
  const workerReqIdRef = useRef(0);
  const workerPendingMapRef = useRef<
    Map<number, { resolve: (tensor: Float32Array) => void; reject: (err: Error) => void }>
  >(new Map());
  // Imperative media diagnostics refs (updated without triggering React rerenders during playback)
  const programmaticPauseRef = useRef<string | null>(null);
  const blobLifecycleRef = useRef<{
    url: string;
    status: 'active' | 'revoked';
    detail: string;
  } | null>(null);
  const stageMountCountRef = useRef(0);
  const stageUnmountCountRef = useRef(0);
  const mediaDiagTimerRef = useRef<number | null>(null);
  const mediaDiagDomRef = useRef<MediaDiagDomRefs>({});
  const mediaDiagRef = useRef<{
    lastEvent: string;
    lastInterruption: string;
    entries: string[];
  }>({
    lastEvent: 'none',
    lastInterruption: 'none',
    entries: [],
  });

  // Model state
  const [modelState, setModelState] = useState<CvModelLoadState>({ status: 'idle' });
  const [preferredProvider, setPreferredProvider] = useState<'auto' | 'webgpu' | 'wasm'>('auto');
  const [diagnosticMode, setDiagnosticMode] = useState<'yolo' | 'video_only' | 'overlay_only'>('video_only');
  const diagnosticModeRef = useRef<'yolo' | 'video_only' | 'overlay_only'>('video_only');
  diagnosticModeRef.current = diagnosticMode;
  const [diagnosticResults, setDiagnosticResults] = useState<
    Partial<Record<'video_only' | 'overlay_only' | 'yolo', { fps: number; dropped: number; total: number; rate: number }>>
  >({});
  const [confidenceThreshold, setConfidenceThreshold] = useState(0.35);
  const [targetFps, setTargetFps] = useState(5);
  const [performanceMode, setPerformanceMode] = useState<CvPerformanceMode>('auto');
  const [perfMetrics, setPerfMetrics] = useState<CvPerformanceMetrics>(() =>
    new AdaptiveFrameScheduler().getMetrics(),
  );
  const [showBoxes, setShowBoxes] = useState(true);
  const [showTrackIds, setShowTrackIds] = useState(true);
  const [showCountingLines, setShowCountingLines] = useState(true);
  const [rightSubTab, setRightSubTab] = useState<'counts' | 'calibration' | 'mounts'>('counts');
  const [intelTab, setIntelTab] = useState<'fourway' | 'trajectories' | 'matrix' | 'multicam'>('fourway');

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

  // Live CV telemetry output & AI anomaly alerts
  const [telemetry, setTelemetry] = useState<CvFrameTelemetry | null>(null);
  const [incidentAlerts, setIncidentAlerts] = useState<VideoIncidentAlert[]>([]);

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
  const [wizardOpen, setWizardOpen] = useState(false);
  const [selectedModelProfile, setSelectedModelProfile] =
    useState<ModelClassProfile['id']>('coco80_yolov8n');
  const [approachNames, setApproachNames] = useState<Record<CardinalDirection, string>>(
    DEFAULT_APPROACH_NAMES,
  );
  const [activeSourceKind, setActiveSourceKind] = useState<CameraSourceKind>('simulation_only');
  const [cameraConnStatus, setCameraConnStatus] = useState<CameraConnectionStatus>('idle');
  const webcamStreamRef = useRef<MediaStream | null>(null);
  const [adapterReadiness, setAdapterReadiness] = useState<CameraAdapterReadinessSnapshot | null>(
    null,
  );
  const [adapterReadinessError, setAdapterReadinessError] = useState<string | null>(null);

  // Phase 18 observable end-to-end demo session state
  const [telemetrySyncState, setTelemetrySyncState] = useState<TelemetrySyncState>('idle');
  const [lastTelemetrySeq, setLastTelemetrySeq] = useState<number | null>(null);
  const [lastTelemetryAtIso, setLastTelemetryAtIso] = useState<string | null>(null);
  const [lastTelemetryMessage, setLastTelemetryMessage] = useState<string | null>(null);
  const [lastTelemetryError, setLastTelemetryError] = useState<string | null>(null);
  const [lastFrameAtIso, setLastFrameAtIso] = useState<string | null>(null);
  const [processingDurationSec, setProcessingDurationSec] = useState(0);
  const processingStartedAtMsRef = useRef<number | null>(null);
  const accumulatedProcessingMsRef = useRef(0);
  const [recommendationHistory, setRecommendationHistory] = useState<
    SignalRecommendationHistoryEntry[]
  >([]);
  const [sessionErrors, setSessionErrors] = useState<SessionErrorEntry[]>([]);

  const recordSessionError = useCallback((stage: SessionErrorEntry['stage'], message: string) => {
    setSessionErrors((prev) =>
      [{ timestampIso: new Date().toISOString(), stage, message }, ...prev].slice(0, 30),
    );
  }, []);

  const recordRecommendationFromSnapshot = useCallback(
    (params: {
      snap: SimulationSnapshot;
      trigger: SignalRecommendationHistoryEntry['trigger'];
      sequenceNumber: number | null;
      appliedToControl: boolean;
      dataSourceLabel: string;
    }) => {
      const intel = buildFourWayJunctionIntelligence({
        network,
        snapshot: params.snap,
        intersectionId: targetIntersectionRef.current,
        customApproachNames: approachNames,
      });
      if (!intel) return;
      const entry: SignalRecommendationHistoryEntry = {
        id: `rec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        recordedAtIso: new Date().toISOString(),
        trigger: params.trigger,
        sequenceNumber: params.sequenceNumber,
        intersectionId: intel.intersectionId,
        intersectionName: intel.intersectionName,
        cameraId: targetCameraIdRef.current.trim() || `CAM-${intel.intersectionId}`,
        dataSource: params.dataSourceLabel,
        appliedToControl: params.appliedToControl,
        recommendedApproach: intel.recommendation.recommendedApproach,
        recommendedGreenSec: intel.recommendation.recommendedGreenSec,
        demandComparison: { ...intel.recommendation.demandComparison },
        reason: intel.recommendation.reason,
        safetyLock: intel.recommendation.safetyLock,
      };
      setRecommendationHistory((prev) => [entry, ...prev].slice(0, 40));
    },
    [approachNames, network],
  );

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

  // Cleanup on unmount & safe Web Worker initialization for off-main-thread tensor preprocessing
  useEffect(() => {
    scratchCanvasRef.current = document.createElement('canvas');
    detectorRef.current = new OnnxYoloVehicleDetector();
    const scheduler = schedulerRef.current;
    scheduler.setMode('auto');
    scheduler.setTargetSampleFps(targetFpsRef.current);

    let worker: Worker | null = null;
    const pendingMap = workerPendingMapRef.current;
    try {
      worker = new Worker(new URL('../cv/yoloPreprocessWorker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (event: MessageEvent<{ id: number; tensorBuffer: ArrayBuffer }>) => {
        const pending = pendingMap.get(event.data.id);
        if (pending) {
          pendingMap.delete(event.data.id);
          pending.resolve(new Float32Array(event.data.tensorBuffer));
        }
      };
      worker.onerror = () => {
        workerRef.current = null;
        scheduler.setRuntimeBackends({ preprocessBackend: 'main_thread' });
        for (const pending of pendingMap.values()) {
          pending.reject(new Error('Preprocessing worker error; falling back to main thread.'));
        }
        pendingMap.clear();
        worker?.terminate();
      };
      workerRef.current = worker;
      scheduler.setRuntimeBackends({ preprocessBackend: 'worker' });
    } catch {
      workerRef.current = null;
      scheduler.setRuntimeBackends({ preprocessBackend: 'main_thread' });
    }

    const supportsRvfc =
      typeof HTMLVideoElement !== 'undefined' &&
      'requestVideoFrameCallback' in HTMLVideoElement.prototype;
    scheduler.setRuntimeBackends({ captureApi: supportsRvfc ? 'rvfc' : 'raf' });
    setPerfMetrics(scheduler.getMetrics());

    return () => {
      isProcessingRef.current = false;
      scheduler.setActive(false);
      if (processingLoopRef.current !== null) {
        window.clearTimeout(processingLoopRef.current);
      }
      if (playbackRafRef.current !== null) {
        window.cancelAnimationFrame(playbackRafRef.current);
      }
      if (uiMonitorRafRef.current !== null) {
        window.cancelAnimationFrame(uiMonitorRafRef.current);
      }
      if (qualityTimerRef.current !== null) {
        window.clearInterval(qualityTimerRef.current);
      }
      const video = videoRef.current as (HTMLVideoElement & {
        cancelVideoFrameCallback?: (id: number) => void;
      }) | null;
      if (rvfcHandleRef.current !== null && video?.cancelVideoFrameCallback) {
        try {
          video.cancelVideoFrameCallback(rvfcHandleRef.current);
        } catch {
          // ignore if video element detached
        }
      }
      for (const pending of pendingMap.values()) {
        pending.reject(new Error('Camera page unmounted.'));
      }
      pendingMap.clear();
      workerRef.current?.terminate();
      workerRef.current = null;
      stopMediaStreamSafely(webcamStreamRef.current);
      webcamStreamRef.current = null;
      void detectorRef.current?.dispose();
    };
  }, []);

  // Keep scheduler synced with user-selected performance mode and sample FPS
  useEffect(() => {
    schedulerRef.current.setMode(performanceMode);
    setPerfMetrics(schedulerRef.current.getMetrics());
  }, [performanceMode]);

  useEffect(() => {
    schedulerRef.current.setTargetSampleFps(targetFps);
    setPerfMetrics(schedulerRef.current.getMetrics());
  }, [targetFps]);

  // Load saved calibration profile when target intersection changes
  useEffect(() => {
    const saved = loadCalibrationProfile(targetIntersectionId);
    if (saved) {
      setCountingLines(saved.countingLines);
      setCalibration(saved.calibration);
      setApproachNames({ ...DEFAULT_APPROACH_NAMES, ...saved.approachNames });
    }
  }, [targetIntersectionId]);

  const paintMediaDiagDom = useCallback(() => {
    const dom = mediaDiagDomRef.current;
    const video = videoRef.current;
    const diag = mediaDiagRef.current;

    if (video) {
      if (dom.currentTime) {
        dom.currentTime.textContent = Number.isFinite(video.currentTime)
          ? `${video.currentTime.toFixed(2)}s`
          : String(video.currentTime);
      }
      if (dom.duration) {
        dom.duration.textContent = Number.isFinite(video.duration)
          ? `${video.duration.toFixed(2)}s`
          : String(video.duration);
      }
      if (dom.paused) dom.paused.textContent = String(video.paused);
      if (dom.ended) dom.ended.textContent = String(video.ended);
      if (dom.readyState) {
        const rsLabel = READY_STATE_LABELS[video.readyState] ?? 'UNKNOWN';
        dom.readyState.textContent = `${video.readyState} (${rsLabel})`;
      }
      if (dom.networkState) {
        const nsLabel = NETWORK_STATE_LABELS[video.networkState] ?? 'UNKNOWN';
        dom.networkState.textContent = `${video.networkState} (${nsLabel})`;
      }
      if (dom.error) {
        dom.error.textContent = formatMediaError(video.error);
      }
      if (dom.playbackRate) {
        dom.playbackRate.textContent = `${video.playbackRate.toFixed(2)}x`;
      }
      if (dom.buffered) {
        dom.buffered.textContent = formatBufferedRanges(video.buffered);
      }
      if (dom.quality) {
        const getQuality = (video as HTMLVideoElement & {
          getVideoPlaybackQuality?: () => { totalVideoFrames: number; droppedVideoFrames: number };
        }).getVideoPlaybackQuality;
        if (typeof getQuality === 'function') {
          try {
            const q = getQuality.call(video);
            const decoded = Math.max(0, q.totalVideoFrames - q.droppedVideoFrames);
            dom.quality.textContent = `${decoded} / ${q.droppedVideoFrames} / ${q.totalVideoFrames}`;
          } catch {
            dom.quality.textContent = 'unavailable';
          }
        } else {
          dom.quality.textContent = 'unsupported';
        }
      }
    }

    if (dom.blobStatus) {
      const b = blobLifecycleRef.current;
      dom.blobStatus.textContent = b ? `${b.status} (${b.detail})` : 'none';
    }
    if (dom.mounts) {
      dom.mounts.textContent = `mounts ${stageMountCountRef.current} / unmounts ${stageUnmountCountRef.current}`;
    }
    if (dom.lastEvent) dom.lastEvent.textContent = diag.lastEvent;
    if (dom.lastInterruption) dom.lastInterruption.textContent = diag.lastInterruption;
    if (dom.log) {
      dom.log.textContent =
        diag.entries.length > 0
          ? diag.entries.join('\n')
          : 'Waiting for media events...';
    }
  }, []);

  const recordMediaDiagEvent = useCallback(
    (eventLabel: string, detail?: string, interruptionReason?: string) => {
      const ts = diagClock();
      const video = videoRef.current;
      const tStr =
        video && Number.isFinite(video.currentTime) ? `t=${video.currentTime.toFixed(2)}s` : 't=n/a';
      const stateStr = video
        ? `rs=${video.readyState} ns=${video.networkState} paused=${video.paused}`
        : 'no-video';
      const line = `[${ts}] ${eventLabel} (${tStr}, ${stateStr})${detail ? ` — ${detail}` : ''}`;

      const diag = mediaDiagRef.current;
      diag.lastEvent = `${ts} · ${eventLabel}${detail ? ` (${detail})` : ''}`;
      if (interruptionReason) {
        diag.lastInterruption = `${ts} · ${interruptionReason}`;
      }
      diag.entries.unshift(line);
      if (diag.entries.length > 60) {
        diag.entries.length = 60;
      }

      if (eventLabel === 'error') {
        console.error('[UrbanFlow MediaDiag]', line);
      } else {
        console.info('[UrbanFlow MediaDiag]', line);
      }
      paintMediaDiagDom();
    },
    [paintMediaDiagDom],
  );

  // Revoke previous object URL when replaced or unmounted (logged to media diagnostics)
  useEffect(() => {
    if (videoUrl) {
      blobLifecycleRef.current = {
        url: videoUrl,
        status: 'active',
        detail: videoUrl.startsWith('blob:') ? 'blob URL active' : 'non-blob source',
      };
      recordMediaDiagEvent('source:set', videoUrl.startsWith('blob:') ? 'blob URL attached' : videoUrl);
    }
    return () => {
      if (videoUrl && videoUrl.startsWith('blob:')) {
        blobLifecycleRef.current = {
          url: videoUrl,
          status: 'revoked',
          detail: 'revoked by effect cleanup',
        };
        recordMediaDiagEvent(
          'blob:revoked',
          'URL.revokeObjectURL called (source replaced or page unmounted)',
          'blob URL revoked during playback/cleanup',
        );
        URL.revokeObjectURL(videoUrl);
      }
    };
  }, [videoUrl, recordMediaDiagEvent]);

  // Attach native HTMLVideoElement media event listeners directly (zero React prop churn)
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !videoUrl) return;

    const handlers = new Map<string, EventListener>();
    for (const evtName of TRACKED_MEDIA_EVENTS) {
      const listener: EventListener = () => {
        const extraParts: string[] = [];
        let interruption: string | undefined;

        if (evtName === 'error') {
          const errStr = formatMediaError(video.error);
          extraParts.push(`error=${errStr}`);
          interruption = `error: ${errStr}`;
        } else if (evtName === 'pause') {
          const appOrigin = programmaticPauseRef.current;
          const hiddenTag = typeof document !== 'undefined' && document.hidden ? 'tab-hidden' : 'tab-visible';
          if (appOrigin) {
            extraParts.push(`origin=app:${appOrigin}, ${hiddenTag}, ended=${video.ended}`);
            if (!video.ended) {
              interruption = `app pause (${appOrigin})`;
            }
          } else {
            extraParts.push(`origin=browser/user/unknown, ${hiddenTag}, ended=${video.ended}`);
            if (!video.ended) {
              interruption = `unexpected/user pause (${hiddenTag})`;
            }
          }
        } else if (evtName === 'ended') {
          const dur = Number.isFinite(video.duration) ? video.duration : NaN;
          const early = Number.isFinite(dur) && dur > 0 && video.currentTime + 1 < dur;
          extraParts.push(early ? `EARLY END before ${dur.toFixed(2)}s` : 'normal end');
          interruption = early
            ? `ended early at ${video.currentTime.toFixed(2)}s / ${dur.toFixed(2)}s`
            : `ended at ${video.currentTime.toFixed(2)}s`;
        } else if (evtName === 'waiting') {
          extraParts.push(`buffered=${formatBufferedRanges(video.buffered)}`);
          interruption = `waiting for data at ${video.currentTime.toFixed(2)}s`;
        } else if (evtName === 'stalled') {
          extraParts.push(`buffered=${formatBufferedRanges(video.buffered)}`);
          interruption = `stalled at ${video.currentTime.toFixed(2)}s`;
        } else if (evtName === 'abort' || evtName === 'emptied') {
          interruption = `${evtName} at ${video.currentTime.toFixed(2)}s`;
        } else if (evtName === 'loadedmetadata' || evtName === 'loadeddata') {
          const dur = Number.isFinite(video.duration) ? `${video.duration.toFixed(2)}s` : String(video.duration);
          extraParts.push(`${video.videoWidth}x${video.videoHeight}, dur=${dur}`);
        } else if (evtName === 'suspend') {
          extraParts.push(`buffered=${formatBufferedRanges(video.buffered)}`);
        }

        recordMediaDiagEvent(evtName, extraParts.join(' · ') || undefined, interruption);
      };
      handlers.set(evtName, listener);
      video.addEventListener(evtName, listener);
    }

    paintMediaDiagDom();

    return () => {
      for (const [evtName, listener] of handlers.entries()) {
        video.removeEventListener(evtName, listener);
      }
    };
  }, [videoUrl, recordMediaDiagEvent, paintMediaDiagDom]);

  // Imperative 500ms snapshot painter ONLY in Smooth Video mode (zero React setState calls)
  useEffect(() => {
    if (diagnosticMode !== 'video_only' || !videoUrl) {
      if (mediaDiagTimerRef.current !== null) {
        window.clearInterval(mediaDiagTimerRef.current);
        mediaDiagTimerRef.current = null;
      }
      return;
    }
    paintMediaDiagDom();
    mediaDiagTimerRef.current = window.setInterval(() => {
      paintMediaDiagDom();
    }, 500);
    return () => {
      if (mediaDiagTimerRef.current !== null) {
        window.clearInterval(mediaDiagTimerRef.current);
        mediaDiagTimerRef.current = null;
      }
    };
  }, [diagnosticMode, videoUrl, paintMediaDiagDom]);

  const showBoxesRef = useRef(showBoxes);
  showBoxesRef.current = showBoxes;
  const showTrackIdsRef = useRef(showTrackIds);
  showTrackIdsRef.current = showTrackIds;
  const showLinesRef = useRef(showCountingLines);
  showLinesRef.current = showCountingLines;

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
      if (showLinesRef.current) {
        for (const line of lines) {
          const x1 = line.x1 * width;
          const y1 = line.y1 * height;
          const x2 = line.x2 * width;
          const y2 = line.y2 * height;

          ctx.strokeStyle = '#22D3EE';
          ctx.lineWidth = Math.max(2, Math.round(width / 320));
          ctx.setLineDash([10, 6]);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.setLineDash([]);

          const labelText = `${line.label} (+${line.positiveDirection} / -${line.negativeDirection})`;
          ctx.font = `600 ${Math.max(11, Math.round(width / 58))}px "Red Hat Mono", monospace`;
          const metrics = ctx.measureText(labelText);
          const lx = Math.max(6, Math.min(width - metrics.width - 12, x1 + 6));
          const ly = Math.max(20, y1 - 8);
          ctx.fillStyle = 'rgba(11, 18, 32, 0.88)';
          ctx.fillRect(lx - 4, ly - 13, metrics.width + 8, 17);
          ctx.fillStyle = '#22D3EE';
          ctx.fillText(labelText, lx, ly);
        }
      }

      if (!frameTelemetry) return;

      // 2. Draw active anonymous tracks, bounding boxes, confidences, and trajectories
      const fontSize = Math.max(11, Math.round(width / 62));
      ctx.font = `600 ${fontSize}px "Red Hat Mono", monospace`;

      for (const track of frameTelemetry.activeTracks) {
        if (track.missedFrames > 0) continue;
        const color = track.isQueued ? '#EF4444' : (CLASS_COLORS[track.vehicleClass] ?? '#22D3EE');

        if (showBoxesRef.current && track.history.length >= 2) {
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(track.history[0].x, track.history[0].y);
          for (let i = 1; i < track.history.length; i++) {
            ctx.lineTo(track.history[i].x, track.history[i].y);
          }
          ctx.stroke();
        }

        if (showBoxesRef.current) {
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(2, Math.round(width / 380));
          ctx.strokeRect(track.bbox.x, track.bbox.y, track.bbox.width, track.bbox.height);
        }

        if (showTrackIdsRef.current) {
          const speedTag =
            track.estimatedSpeedKmh !== null ? ` ${track.estimatedSpeedKmh}km/h` : '';
          const dirTag = track.direction === 'STATIONARY' ? ' Q' : ` ${track.direction}`;
          const tag = `${track.trackId} ${track.vehicleClass} ${(track.confidence * 100).toFixed(0)}%${dirTag}${speedTag}`;

          const textW = ctx.measureText(tag).width;
          const boxX = Math.max(2, Math.min(width - textW - 10, track.bbox.x));
          const boxY = Math.max(fontSize + 6, track.bbox.y - 4);
          ctx.fillStyle = 'rgba(11, 18, 32, 0.9)';
          ctx.fillRect(boxX - 2, boxY - fontSize - 3, textW + 8, fontSize + 6);
          ctx.fillStyle = '#E6EDF7';
          ctx.fillText(tag, boxX + 2, boxY - 2);
        }
      }
    },
    [],
  );

  const telemetryRef = useRef(telemetry);
  telemetryRef.current = telemetry;

  // Redraw counting lines & overlay toggles ONLY when NOT in Smooth Video Presentation mode
  // and only when lines/toggles/metadata change (avoids duplicate full-canvas clear+repaint).
  useEffect(() => {
    if (diagnosticModeRef.current === 'video_only') return;
    if (videoMeta && videoMeta.width > 0) {
      drawOverlay(videoMeta.width, videoMeta.height, telemetryRef.current, countingLines);
    }
  }, [countingLines, videoMeta, showBoxes, showTrackIds, showCountingLines, drawOverlay]);

  const flushPerfMetrics = useCallback((force = false) => {
    const now = performance.now();
    if (!force && now - lastPerfFlushRef.current < 250) return;
    lastPerfFlushRef.current = now;
    setPerfMetrics(schedulerRef.current.getMetrics());
  }, []);

  const sampleVideoPlaybackQuality = useCallback((video: HTMLVideoElement) => {
    const getQuality = (video as HTMLVideoElement & {
      getVideoPlaybackQuality?: () => {
        totalVideoFrames: number;
        droppedVideoFrames: number;
      };
    }).getVideoPlaybackQuality;
    if (typeof getQuality === 'function') {
      try {
        const q = getQuality.call(video);
        schedulerRef.current.recordPlaybackQuality({
          nowMs: performance.now(),
          currentTimeSec: Number.isFinite(video.currentTime) ? video.currentTime : 0,
          totalVideoFrames: q.totalVideoFrames,
          droppedVideoFrames: q.droppedVideoFrames,
        });
      } catch {
        // Ignore browser-specific playback quality errors
      }
    }
  }, []);

  const abortPendingWorkerRequests = useCallback((reason: string) => {
    const pendingMap = workerPendingMapRef.current;
    if (pendingMap.size === 0) return;
    for (const pending of pendingMap.values()) {
      pending.reject(new Error(reason));
    }
    pendingMap.clear();
  }, []);

  const cancelAllActiveLoops = useCallback(() => {
    runEpochRef.current += 1;
    isProcessingRef.current = false;
    isDiagnosticPlayRef.current = false;
    schedulerRef.current.setActive(false);
    abortPendingWorkerRequests('Playback loop stopped or switched to Smooth Video mode.');
    if (processingLoopRef.current !== null) {
      window.clearTimeout(processingLoopRef.current);
      processingLoopRef.current = null;
    }
    if (playbackRafRef.current !== null) {
      window.cancelAnimationFrame(playbackRafRef.current);
      playbackRafRef.current = null;
    }
    if (uiMonitorRafRef.current !== null) {
      window.cancelAnimationFrame(uiMonitorRafRef.current);
      uiMonitorRafRef.current = null;
    }
    if (qualityTimerRef.current !== null) {
      window.clearInterval(qualityTimerRef.current);
      qualityTimerRef.current = null;
    }
    lastUiTickRef.current = 0;
    const video = videoRef.current as (HTMLVideoElement & {
      cancelVideoFrameCallback?: (id: number) => void;
    }) | null;
    if (rvfcHandleRef.current !== null && video?.cancelVideoFrameCallback) {
      try {
        video.cancelVideoFrameCallback(rvfcHandleRef.current);
      } catch {
        // ignore if element already detached
      }
      rvfcHandleRef.current = null;
    }
  }, [abortPendingWorkerRequests]);

  const stopProcessingLoop = useCallback(() => {
    const prevMode = isDiagnosticPlayRef.current ? diagnosticMode : isProcessingRef.current ? 'yolo' : null;
    cancelAllActiveLoops();
    if (processingStartedAtMsRef.current !== null) {
      accumulatedProcessingMsRef.current += Date.now() - processingStartedAtMsRef.current;
      processingStartedAtMsRef.current = null;
      setProcessingDurationSec(Number((accumulatedProcessingMsRef.current / 1000).toFixed(1)));
    }
    const video = videoRef.current;
    if (video) {
      sampleVideoPlaybackQuality(video);
      if (!video.paused) {
        programmaticPauseRef.current = 'stopProcessingLoop()';
        video.pause();
        window.setTimeout(() => {
          if (programmaticPauseRef.current === 'stopProcessingLoop()') {
            programmaticPauseRef.current = null;
          }
        }, 0);
      }
    }
    const finalMetrics = schedulerRef.current.getMetrics();
    if (prevMode && finalMetrics.totalVideoFrames > 0) {
      setDiagnosticResults((prev) => ({
        ...prev,
        [prevMode]: {
          fps: finalMetrics.nativeVideoFps,
          dropped: finalMetrics.droppedVideoFrames,
          total: finalMetrics.totalVideoFrames,
          rate: finalMetrics.playbackRateActual,
        },
      }));
    }
    flushPerfMetrics(true);
  }, [cancelAllActiveLoops, diagnosticMode, flushPerfMetrics, sampleVideoPlaybackQuality]);

  const handleLoadPretrainedModel = async () => {
    const detector = detectorRef.current;
    if (!detector) return;
    setProcessingError(null);
    setModelState({ status: 'loading', progressPct: 5, detail: 'Initializing ONNX Runtime Web...' });
    try {
      const info = await detector.load({
        modelUrl: DEFAULT_YOLOV8N_ONNX_URL,
        preferredProvider,
        onProgress: (progressPct, detail) => {
          setModelState({ status: 'loading', progressPct, detail });
        },
      });
      schedulerRef.current.setModelInitMs(info.initMs ?? null);
      flushPerfMetrics(true);
      setModelState({ status: 'ready', info });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load YOLOv8n ONNX model.';
      setModelState({ status: 'error', error: msg });
      recordSessionError('model', msg);
    }
  };

  const handleLoadLocalOnnx = async (file: File | undefined) => {
    if (!file || !detectorRef.current) return;
    if (!file.name.toLowerCase().endsWith('.onnx')) {
      const msg = 'Please select a valid .onnx model weights file.';
      setModelState({ status: 'error', error: msg });
      recordSessionError('model', msg);
      return;
    }
    setProcessingError(null);
    setModelState({ status: 'loading', progressPct: 20, detail: `Reading ${file.name}...` });
    try {
      const buf = await file.arrayBuffer();
      const info = await detectorRef.current.load({
        modelBuffer: buf,
        modelLabel: `${file.name} (Local ONNX)`,
        profileId: selectedModelProfile,
        preferredProvider,
        onProgress: (progressPct, detail) => {
          setModelState({ status: 'loading', progressPct, detail });
        },
      });
      schedulerRef.current.setModelInitMs(info.initMs ?? null);
      flushPerfMetrics(true);
      setModelState({ status: 'ready', info });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to initialize local ONNX weights.';
      setModelState({ status: 'error', error: msg });
      recordSessionError('model', msg);
    }
  };

  // Load backend CCTV adapter readiness honestly (zero fake live feeds)
  useEffect(() => {
    let cancelled = false;
    fetchCameraAdapterStatusApi()
      .then((res) => {
        if (!cancelled) {
          setAdapterReadiness(res);
          setAdapterReadinessError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setAdapterReadinessError(
            err instanceof Error ? err.message : 'Unable to probe CCTV adapter status.',
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Keep live webcam MediaStream bound to <video>.srcObject after PersistentVideoStage mounts
  useEffect(() => {
    if (activeSourceKind !== 'browser_webcam' || !webcamStreamRef.current) return;
    const video = videoRef.current;
    const stream = webcamStreamRef.current;
    if (!video) return;
    if (video.srcObject !== stream) {
      video.srcObject = stream;
      void video.play().catch((err) => {
        recordMediaDiagEvent(
          'webcam:play-rejected',
          err instanceof Error ? err.message : 'Webcam play() rejected',
          'Browser blocked webcam playback',
        );
      });
    }
    const tracks = stream.getVideoTracks();
    const onTrackEnded = () => {
      webcamStreamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
      setActiveSourceKind('simulation_only');
      setCameraConnStatus('disconnected');
      setProcessingStatus('idle');
      setVideoError('Browser webcam stream ended or permission was revoked.');
    };
    for (const track of tracks) {
      track.addEventListener('ended', onTrackEnded);
    }
    return () => {
      for (const track of tracks) {
        track.removeEventListener('ended', onTrackEnded);
      }
    };
  }, [activeSourceKind, cameraConnStatus, recordMediaDiagEvent]);

  const handleToggleBrowserWebcam = async () => {
    if (webcamStreamRef.current) {
      stopProcessingLoop();
      stopMediaStreamSafely(webcamStreamRef.current);
      webcamStreamRef.current = null;
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      setActiveSourceKind('simulation_only');
      setCameraConnStatus('disconnected');
      setProcessingStatus('idle');
      return;
    }
    stopProcessingLoop();
    setVideoError(null);
    setCameraConnStatus('connecting');
    try {
      const stream = await requestBrowserWebcamStream({ width: 640, height: 360 });
      webcamStreamRef.current = stream;
      setVideoUrl(null);
      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings?.() ?? {};
      const width = Number(settings.width) >= 160 ? Number(settings.width) : 640;
      const height = Number(settings.height) >= 120 ? Number(settings.height) : 360;
      setVideoMeta({
        fileName: 'Browser Webcam (Local Permission)',
        mimeType: 'video/webcam',
        fileSizeBytes: 0,
        durationSeconds: 1800,
        width,
        height,
      });
      setActiveSourceKind('browser_webcam');
      setCameraConnStatus('connected');
      setProcessingStatus('ready');
    } catch (err) {
      setCameraConnStatus('error');
      setVideoError(
        err instanceof Error ? err.message : 'Webcam permission denied or unavailable.',
      );
    }
  };

  const handleVideoFileSelect = (file: File | undefined) => {
    if (!file) return;
    stopProcessingLoop();
    const hadWebcam = Boolean(webcamStreamRef.current);
    stopMediaStreamSafely(webcamStreamRef.current);
    webcamStreamRef.current = null;
    if (hadWebcam && videoRef.current) {
      videoRef.current.srcObject = null;
    }
    mediaDiagRef.current = {
      lastEvent: 'none',
      lastInterruption: 'none',
      entries: [],
    };
    recordMediaDiagEvent(
      'file:selected',
      `${file.name} (${file.size} bytes, type=${file.type || 'empty'})`,
    );
    setActiveSourceKind('uploaded_video');
    setCameraConnStatus('connected');
    setVideoError(null);
    setProcessingError(null);
    setTelemetry(null);
    setIncidentAlerts([]);
    setTelemetryFeedback(null);
    setSummaryFeedback(null);
    setTelemetrySyncState('idle');
    setLastTelemetrySeq(null);
    setLastTelemetryAtIso(null);
    setLastTelemetryMessage(null);
    setLastTelemetryError(null);
    setLastFrameAtIso(null);
    setProcessingDurationSec(0);
    accumulatedProcessingMsRef.current = 0;
    processingStartedAtMsRef.current = null;
    setRecommendationHistory([]);
    setSessionErrors([]);
    processorRef.current.reset();
    incidentAnalyzerRef.current.reset();
    schedulerRef.current.reset({ keepModelInitMs: true });
    flushPerfMetrics(true);

    const fileCheck = validateVideoFile({
      name: file.name,
      type: file.type,
      sizeBytes: file.size,
    });
    if (!fileCheck.ok) {
      setVideoUrl(null);
      setVideoMeta(null);
      videoMetaRef.current = null;
      setCameraConnStatus('error');
      setProcessingStatus('error');
      setVideoError(fileCheck.error);
      recordSessionError('video', fileCheck.error);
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
      recordMediaDiagEvent(
        'metadata:rejected',
        `dur=${video.duration} w=${video.videoWidth} h=${video.videoHeight} reason=${metaCheck.error}`,
        `metadata check cleared source: ${metaCheck.error}`,
      );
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
    if (diagnosticModeRef.current !== 'video_only') {
      drawOverlay(updatedMeta.width, updatedMeta.height, null, linesRef.current);
    }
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
        setTelemetrySyncState('fallback');
        setLastTelemetryAtIso(new Date().toISOString());
        setLastTelemetryMessage(res.ingestion.message);
        recordRecommendationFromSnapshot({
          snap: res.snapshot,
          trigger: 'fallback',
          sequenceNumber: null,
          appliedToControl: false,
          dataSourceLabel: res.ingestion.activeSource,
        });
        setTelemetryFeedback({
          type: 'success',
          text: `Fallback activated (${res.ingestion.activeSource}): ${res.ingestion.message}`,
        });
      } catch {
        // Non-fatal if simulation backend is temporarily unreachable
      }
    },
    [onSnapshotUpdate, recordRecommendationFromSnapshot],
  );

  const handleVideoElementError = () => {
    const video = videoRef.current;
    const mediaErrStr = formatMediaError(video?.error ?? null);
    recordMediaDiagEvent(
      'handler:onError',
      mediaErrStr,
      `onError fired: ${mediaErrStr}`,
    );
    stopProcessingLoop();
    const errMsg =
      video?.error
        ? `Video playback error: ${mediaErrStr}. Confirm codec support (H.264/AAC MP4, VP8/VP9 WebM, or OGG) or inspect the Media Diagnostics panel below.`
        : 'Browser emitted a video error event without a MediaError code. Inspect the Media Diagnostics panel below.';
    setVideoError(errMsg);
    setCameraConnStatus('error');
    setProcessingStatus('error');
    recordSessionError('video', errMsg);
    void notifyCameraFailure('disconnected', errMsg);
  };

  // Stable ref-backed event handlers keep React.memo(PersistentVideoStage) completely immune
  // to WebSocket snapshot ticks, AI telemetry updates, and unrelated page state changes.
  const loadedMetadataHandlerRef = useRef(handleVideoLoadedMetadata);
  loadedMetadataHandlerRef.current = handleVideoLoadedMetadata;
  const videoErrorHandlerRef = useRef(handleVideoElementError);
  videoErrorHandlerRef.current = handleVideoElementError;
  const stopLoopHandlerRef = useRef(stopProcessingLoop);
  stopLoopHandlerRef.current = stopProcessingLoop;
  const diagRecordRef = useRef(recordMediaDiagEvent);
  diagRecordRef.current = recordMediaDiagEvent;

  const stableOnLoadedMetadata = useCallback(() => {
    loadedMetadataHandlerRef.current();
  }, []);
  const stableOnVideoError = useCallback(() => {
    videoErrorHandlerRef.current();
  }, []);
  const stableOnVideoEnded = useCallback(() => {
    if (isProcessingRef.current || isDiagnosticPlayRef.current) {
      stopLoopHandlerRef.current();
    }
    setProcessingStatus('completed');
  }, []);
  const stableOnStageLifecycle = useCallback((phase: 'mount' | 'unmount') => {
    if (phase === 'mount') {
      stageMountCountRef.current += 1;
      diagRecordRef.current('stage:mount', `mount #${stageMountCountRef.current}`);
    } else {
      stageUnmountCountRef.current += 1;
      diagRecordRef.current(
        'stage:unmount',
        `unmount #${stageUnmountCountRef.current}`,
        `PersistentVideoStage unmounted (#${stageUnmountCountRef.current})`,
      );
    }
  }, []);

  const preprocessViaWorker = useCallback(
    (rgba: Uint8ClampedArray, inputSize: number): Promise<Float32Array> => {
      const worker = workerRef.current;
      if (!worker) {
        return Promise.reject(new Error('No preprocessing worker available.'));
      }
      const id = ++workerReqIdRef.current;
      // Transfer a standalone ArrayBuffer zero-copy when possible; copy only if subarray
      const rgbaBuffer =
        rgba.byteOffset === 0 && rgba.byteLength === rgba.buffer.byteLength
          ? (rgba.buffer as ArrayBuffer)
          : (rgba.slice().buffer as ArrayBuffer);

      return new Promise<Float32Array>((resolve, reject) => {
        workerPendingMapRef.current.set(id, { resolve, reject });
        try {
          worker.postMessage({ id, rgbaBuffer, inputSize }, [rgbaBuffer]);
        } catch (postErr) {
          workerPendingMapRef.current.delete(id);
          reject(postErr instanceof Error ? postErr : new Error('Failed to post frame to worker.'));
        }
      });
    },
    [],
  );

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
    const myEpoch = runEpochRef.current;
    const submitNowMs = performance.now();
    schedulerRef.current.markRunStarted(submitNowMs);
    let measuredInfMs = 0;
    let measuredPrepMs = 0;
    let measuredExtractMs = 0;
    let measuredNormalizeMs = 0;
    let runSucceeded = false;
    try {
      // GPU-accelerated 640x640 letterbox extraction via Canvas2D drawImage (runs outside rVFC!)
      const extracted = extractLetterboxedFrameFromVideo(video, scratch, YOLO_INPUT_SIZE);
      measuredExtractMs = extracted.extractMs;
      const frameResult = await processorRef.current.processFrame({
        detector,
        frame: {
          data: extracted.rgba,
          width: extracted.srcWidth,
          height: extracted.srcHeight,
        },
        videoTimestampSec: extracted.timestampSec,
        countingLines: linesRef.current,
        calibration: calibrationRef.current,
        confidenceThreshold: confidenceRef.current,
        runInference: async () => {
          // Prefer off-main-thread Web Worker normalization with graceful main-thread fallback
          if (workerRef.current) {
            try {
              const prepT0 = performance.now();
              const tensorData = await preprocessViaWorker(extracted.rgba, YOLO_INPUT_SIZE);
              if (runEpochRef.current !== myEpoch || diagnosticModeRef.current === 'video_only') {
                return { detections: [], inferenceMs: 0 };
              }
              measuredNormalizeMs = performance.now() - prepT0;
              const workerPrepMs = extracted.extractMs + measuredNormalizeMs;
              const res = await detector.detectPreprocessedTensor({
                tensorData,
                transform: extracted.transform,
                confidenceThreshold: confidenceRef.current,
                preprocessMs: workerPrepMs,
              });
              measuredInfMs = res.inferenceMs;
              measuredPrepMs = res.preprocessMs;
              return { detections: res.detections, inferenceMs: res.inferenceMs };
            } catch {
              if (runEpochRef.current !== myEpoch || diagnosticModeRef.current === 'video_only') {
                return { detections: [], inferenceMs: 0 };
              }
              // Seamless fallback to reused-buffer main-thread preprocessing
              schedulerRef.current.setRuntimeBackends({ preprocessBackend: 'main_thread' });
            }
          }
          if (runEpochRef.current !== myEpoch || diagnosticModeRef.current === 'video_only') {
            return { detections: [], inferenceMs: 0 };
          }
          const res = await detector.detectLetterboxedFrame({
            rgba: extracted.rgba,
            transform: extracted.transform,
            confidenceThreshold: confidenceRef.current,
          });
          measuredInfMs = res.inferenceMs;
          measuredNormalizeMs = res.preprocessMs;
          measuredPrepMs = extracted.extractMs + res.preprocessMs;
          return { detections: res.detections, inferenceMs: res.inferenceMs };
        },
      });
      // Ignore stale in-flight frame completely if operator switched to Smooth Video mode or stopped
      if (runEpochRef.current !== myEpoch || diagnosticModeRef.current === 'video_only') {
        return;
      }
      runSucceeded = true;
      schedulerRef.current.markRunFinished({
        inferenceMs: measuredInfMs || frameResult.inferenceMs,
        preprocessMs: measuredPrepMs,
        extractMs: measuredExtractMs,
        normalizeMs: measuredNormalizeMs,
      });
      flushPerfMetrics(false);

      // Update overlay canvas directly on its isolated layer (no duplicate redraw in useEffect)
      telemetryRef.current = frameResult;
      setTelemetry(frameResult);
      setLastFrameAtIso(frameResult.measuredAtIso);
      if (processingStartedAtMsRef.current !== null) {
        setProcessingDurationSec(
          Number(
            (
              (accumulatedProcessingMsRef.current + (Date.now() - processingStartedAtMsRef.current)) /
              1000
            ).toFixed(1),
          ),
        );
      }
      const activeIntId = targetIntersectionRef.current;
      const targetNode = network.intersections.find((n) => n.id === activeIntId);
      const newAlerts = incidentAnalyzerRef.current.ingestFrame({
        frame: frameResult,
        intersectionId: activeIntId,
        intersectionName: targetNode?.name ?? activeIntId,
        cameraId: targetCameraIdRef.current,
        approachDirection: targetApproachRef.current,
      });
      if (newAlerts.length > 0) {
        setIncidentAlerts((prev) => [...newAlerts, ...prev].slice(0, 25));
      }
      drawOverlay(extracted.srcWidth, extracted.srcHeight, frameResult, linesRef.current);

      // Module 5: optional throttled streaming into predictive signal controller + deterministic replay trace
      const nowMs = Date.now();
      if (autoStreamRef.current && nowMs - lastAutoStreamMsRef.current >= 2500) {
        const packet = buildModule5TelemetryPacket(frameResult);
        if (packet) {
          lastAutoStreamMsRef.current = nowMs;
          setTelemetrySyncState('syncing');
          onRecordCvTelemetry({
            step: Math.min(120, Math.max(1, traceCountRef.current * 4 + 1)),
            packet,
          });
          void ingestCvIntersectionTelemetry(packet)
            .then((res) => {
              onSnapshotUpdate(res.snapshot);
              setLastTelemetrySeq(packet.sequenceNumber ?? null);
              setLastTelemetryAtIso(new Date().toISOString());
              setLastTelemetryMessage(res.ingestion.message);
              setLastTelemetryError(null);
              setTelemetrySyncState(res.ingestion.appliedToControl ? 'applied' : 'fallback');
              recordRecommendationFromSnapshot({
                snap: res.snapshot,
                trigger: 'auto_stream',
                sequenceNumber: packet.sequenceNumber ?? null,
                appliedToControl: res.ingestion.appliedToControl,
                dataSourceLabel: res.ingestion.activeSource,
              });
              setTelemetryFeedback({
                type: 'success',
                text: !res.ingestion.appliedToControl
                  ? `Auto-stream degraded -> ${res.ingestion.activeSource}: ${res.ingestion.message}`
                  : `Auto-streamed seq #${packet.sequenceNumber} (${packet.cameraId}) -> ${res.ingestion.activeSource} (uncertainty ${Math.round(res.ingestion.state?.uncertaintyPct ?? 0)}%).`,
              });
            })
            .catch((streamErr) => {
              const msg =
                streamErr instanceof Error ? streamErr.message : 'Auto-stream telemetry rejected.';
              setTelemetrySyncState('error');
              setLastTelemetryAtIso(new Date().toISOString());
              setLastTelemetryError(msg);
              recordSessionError('telemetry', msg);
              setTelemetryFeedback({
                type: 'error',
                text: msg,
              });
            });
        }
      }
    } finally {
      if (!runSucceeded) {
        schedulerRef.current.markRunAborted();
      }
      busyFrameRef.current = false;
    }
  }, [
    buildModule5TelemetryPacket,
    drawOverlay,
    flushPerfMetrics,
    network.intersections,
    onRecordCvTelemetry,
    onSnapshotUpdate,
    preprocessViaWorker,
    recordRecommendationFromSnapshot,
    recordSessionError,
  ]);

  const runDecoupledInferenceTask = useCallback(() => {
    if (!isProcessingRef.current || busyFrameRef.current || processingLoopRef.current !== null) return;
    // Yield to a macrotask so rVFC / frame presentation finishes cleanly BEFORE canvas getImageData()
    processingLoopRef.current = window.setTimeout(() => {
      processingLoopRef.current = null;
      if (!isProcessingRef.current || busyFrameRef.current) return;
      void processSingleCurrentFrame()
        .then(() => {
          if (!isProcessingRef.current) return;
          const video = videoRef.current;
          if (video?.ended) {
            stopProcessingLoop();
            setProcessingStatus('completed');
            return;
          }
          // Single-slot latest-frame-only drain: process freshest frame if newer frames arrived during inference
          if (schedulerRef.current.consumePendingOnComplete()) {
            runDecoupledInferenceTask();
          }
        })
        .catch((err) => {
          stopProcessingLoop();
          const msg =
            err instanceof Error ? err.message : 'Frame inference failed during video processing.';
          setProcessingError(msg);
          setProcessingStatus('error');
          recordSessionError('inference', msg);
          void notifyCameraFailure('inference_error', msg);
        });
    }, 0);
  }, [notifyCameraFailure, processSingleCurrentFrame, recordSessionError, stopProcessingLoop]);

  const startQualitySampler = useCallback(
    (video: HTMLVideoElement) => {
      if (qualityTimerRef.current !== null) {
        window.clearInterval(qualityTimerRef.current);
      }
      sampleVideoPlaybackQuality(video);
      // Lightweight 500ms passive sampler (replaces continuous 60Hz rAF loop & halves full-page React re-renders)
      qualityTimerRef.current = window.setInterval(() => {
        if (!isProcessingRef.current && !isDiagnosticPlayRef.current) return;
        sampleVideoPlaybackQuality(video);
        if (Number.isFinite(video.currentTime)) {
          setCurrentTimeSec(video.currentTime);
        }
        // Single two-frame rAF gap probe once per 500ms interval (zero continuous animation loop)
        const tStart = performance.now();
        uiMonitorRafRef.current = window.requestAnimationFrame((tEnd) => {
          uiMonitorRafRef.current = null;
          schedulerRef.current.recordUiFrameGap(tEnd - tStart);
          flushPerfMetrics(true);
        });
      }, 500);
    },
    [flushPerfMetrics, sampleVideoPlaybackQuality],
  );

  const startPlaybackMonitors = useCallback(() => {
    const video = videoRef.current as (HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number, meta?: { mediaTime?: number }) => void) => number;
    }) | null;
    if (!video) return;

    startQualitySampler(video);

    // Native video frame observer: requestVideoFrameCallback where supported, rAF fallback otherwise
    if (typeof video.requestVideoFrameCallback === 'function') {
      schedulerRef.current.setRuntimeBackends({ captureApi: 'rvfc' });
      const onVideoFrame = (now: number, meta?: { mediaTime?: number }) => {
        if (!isProcessingRef.current) return;
        if (video.ended) {
          stopProcessingLoop();
          setProcessingStatus('completed');
          return;
        }
        schedulerRef.current.recordNativeVideoFrame(now, meta?.mediaTime);
        const decision = schedulerRef.current.evaluateIncomingFrame(now);
        if (decision === 'run_now') {
          runDecoupledInferenceTask();
        }
        rvfcHandleRef.current = video.requestVideoFrameCallback!(onVideoFrame);
      };
      rvfcHandleRef.current = video.requestVideoFrameCallback(onVideoFrame);
    } else {
      schedulerRef.current.setRuntimeBackends({ captureApi: 'raf' });
      let lastObservedTime = -1;
      const onPlaybackRaf = (now: number) => {
        if (!isProcessingRef.current) return;
        if (video.ended) {
          stopProcessingLoop();
          setProcessingStatus('completed');
          return;
        }
        if (video.currentTime !== lastObservedTime) {
          lastObservedTime = video.currentTime;
          schedulerRef.current.recordNativeVideoFrame(now, video.currentTime);
          const decision = schedulerRef.current.evaluateIncomingFrame(now);
          if (decision === 'run_now') {
            runDecoupledInferenceTask();
          }
        }
        playbackRafRef.current = window.requestAnimationFrame(onPlaybackRaf);
      };
      playbackRafRef.current = window.requestAnimationFrame(onPlaybackRaf);
    }
  }, [runDecoupledInferenceTask, startQualitySampler, stopProcessingLoop]);

  const handleEnterSmoothPresentationMode = useCallback(() => {
    // Stop ALL AI inference, worker promises, timers, rAF, and rVFC while preserving <video> & currentTime
    cancelAllActiveLoops();
    if (processingStartedAtMsRef.current !== null) {
      accumulatedProcessingMsRef.current += Date.now() - processingStartedAtMsRef.current;
      processingStartedAtMsRef.current = null;
    }
    setProcessingError(null);
    setDiagnosticMode('video_only');
    setProcessingStatus((prev) => (prev === 'processing' ? 'paused' : prev));
  }, [cancelAllActiveLoops]);

  const handleRunDiagnosticPlayback = async (mode: 'video_only' | 'overlay_only') => {
    if (mode === 'video_only') {
      handleEnterSmoothPresentationMode();
      return;
    }
    const video = videoRef.current;
    const currentMeta = videoMetaRef.current;
    if (!video || !currentMeta || currentMeta.width <= 0 || !videoUrl) {
      setProcessingError('Upload and decode a valid traffic video file first.');
      return;
    }
    stopProcessingLoop();
    setDiagnosticMode(mode);
    setProcessingError(null);
    schedulerRef.current.reset({ keepModelInitMs: true });
    if (video.ended || processingStatus === 'completed') {
      video.currentTime = 0;
    }
    try {
      await waitForVideoFrameReady(video);
      await video.play();
      isDiagnosticPlayRef.current = true;
      processingStartedAtMsRef.current = Date.now();
      setProcessingStatus('processing');
      startQualitySampler(video);
      flushPerfMetrics(true);
    } catch (err) {
      stopProcessingLoop();
      setProcessingError(err instanceof Error ? err.message : 'Unable to start diagnostic playback.');
    }
  };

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
    if (isDiagnosticPlayRef.current) {
      stopProcessingLoop();
    }

    setDiagnosticMode('yolo');
    setProcessingError(null);
    if (video.ended || processingStatus === 'completed') {
      video.currentTime = 0;
      processorRef.current.reset();
      schedulerRef.current.reset({ keepModelInitMs: true });
      telemetryRef.current = null;
      setTelemetry(null);
    }

    try {
      await waitForVideoFrameReady(video);
      await video.play();
      isProcessingRef.current = true;
      processingStartedAtMsRef.current = Date.now();
      schedulerRef.current.setActive(true);
      setProcessingStatus('processing');
      flushPerfMetrics(true);
      // Never block HTML5 video playback waiting for the first YOLO inference frame
      startPlaybackMonitors();
      runDecoupledInferenceTask();
    } catch (err) {
      stopProcessingLoop();
      const msg =
        err instanceof Error ? err.message : 'Unable to start video playback for frame extraction.';
      setProcessingError(msg);
      setProcessingStatus('error');
      recordSessionError('inference', msg);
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
    incidentAnalyzerRef.current.reset();
    setTelemetry(null);
    setIncidentAlerts([]);
    setProcessingError(null);
    setTelemetrySyncState('idle');
    setLastTelemetrySeq(null);
    setLastTelemetryAtIso(null);
    setLastTelemetryMessage(null);
    setLastTelemetryError(null);
    setLastFrameAtIso(null);
    setProcessingDurationSec(0);
    accumulatedProcessingMsRef.current = 0;
    processingStartedAtMsRef.current = null;
    setRecommendationHistory([]);
    setSessionErrors([]);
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
    setTelemetrySyncState('syncing');
    setTelemetryFeedback(null);
    try {
      const res = await ingestCvIntersectionTelemetry(packet);
      onSnapshotUpdate(res.snapshot);
      onRecordCvTelemetry({
        step: Math.min(120, Math.max(1, recordedCvTraceCount * 5 + 1)),
        packet,
      });
      setLastTelemetrySeq(packet.sequenceNumber ?? null);
      setLastTelemetryAtIso(new Date().toISOString());
      setLastTelemetryMessage(res.ingestion.message);
      setLastTelemetryError(null);
      setTelemetrySyncState(res.ingestion.appliedToControl ? 'applied' : 'fallback');
      recordRecommendationFromSnapshot({
        snap: res.snapshot,
        trigger: 'manual_push',
        sequenceNumber: packet.sequenceNumber ?? null,
        appliedToControl: res.ingestion.appliedToControl,
        dataSourceLabel: res.ingestion.activeSource,
      });
      const node = network.intersections.find((n) => n.id === targetIntersectionId);
      setTelemetryFeedback({
        type: 'success',
        text: !res.ingestion.appliedToControl
          ? `${node?.name ?? targetIntersectionId} kept safe ${res.ingestion.activeSource} fallback: ${res.ingestion.message}`
          : `Connected seq #${packet.sequenceNumber} (${packet.cameraId} · ${packet.approachDirection}) to ${node?.name ?? targetIntersectionId} — active source: ${res.ingestion.activeSource}, uncertainty ${Math.round(res.ingestion.state?.uncertaintyPct ?? 0)}%.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to push CV telemetry to intersection.';
      setTelemetrySyncState('error');
      setLastTelemetryAtIso(new Date().toISOString());
      setLastTelemetryError(msg);
      recordSessionError('telemetry', msg);
      setTelemetryFeedback({
        type: 'error',
        text: msg,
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

  const activeConfirmSession =
    confirmDeleteSummaryId !== null
      ? persistedCvSessions.find((s) => s.id === confirmDeleteSummaryId) ?? null
      : null;

  const displaySourceBadge = resolveCameraDisplayBadge({
    sourceKind: activeSourceKind,
    connectionStatus: cameraConnStatus,
    telemetryAgeSec:
      snapshot?.predictiveControl?.trafficStates[targetIntersectionId]?.telemetryAgeSec ?? null,
  });

  const currentAggregates = processorRef.current.getAggregateStats();
  const currentFourWayIntel = snapshot
    ? buildFourWayJunctionIntelligence({
        network,
        snapshot,
        intersectionId: targetIntersectionId,
        customApproachNames: approachNames,
        cvDirectionClassCounts: telemetry?.directionClassCounts,
      })
    : null;

  const pipelineStages = computePipelineStages({
    videoMeta,
    videoError,
    modelStatus: modelState.status,
    modelError: modelState.status === 'error' ? modelState.error : null,
    processingStatus,
    processingError,
    telemetry,
    totalDetections: currentAggregates.totalDetections,
    lastFrameAtIso,
    telemetrySyncState,
    lastTelemetrySeq,
    lastTelemetryAtIso,
    lastTelemetryMessage,
    lastTelemetryError,
    fourWayIntel: currentFourWayIntel,
  });

  const handleDownloadDemoReport = (format: 'json' | 'txt') => {
    const node = network.intersections.find((n) => n.id === targetIntersectionId);
    const activeProfile = MODEL_CLASS_PROFILES[selectedModelProfile];
    const report = buildDemoSessionReport({
      sourceBadge: displaySourceBadge,
      intersectionId: targetIntersectionId,
      intersectionName: node?.name ?? targetIntersectionId,
      cameraId: targetCameraId.trim() || `CAM-${targetIntersectionId}`,
      assignedApproach: targetApproachDirection,
      videoMeta,
      processingDurationSec,
      aggregates: processorRef.current.getAggregateStats(),
      model: {
        name: modelState.status === 'ready' ? modelState.info.name : null,
        profileId: modelState.status === 'ready' ? (modelState.info.profileId ?? selectedModelProfile) : selectedModelProfile,
        executionProvider: modelState.status === 'ready' ? modelState.info.executionProvider : 'unloaded',
        supportsAutoRickshaw:
          modelState.status === 'ready'
            ? Boolean(modelState.info.supportsAutoRickshaw)
            : activeProfile.supportsAutoRickshaw,
        limitations:
          modelState.status === 'ready' ? modelState.info.limitations : activeProfile.limitations,
      },
      calibrationEval,
      fourWayIntel: currentFourWayIntel,
      recommendationHistory,
      errors: sessionErrors,
    });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    if (format === 'json') {
      triggerTextDownload(
        JSON.stringify(report, null, 2),
        `urbanflow-cv-demo-${targetIntersectionId}-${stamp}.json`,
        'application/json',
      );
    } else {
      triggerTextDownload(
        formatDemoReportText(report),
        `urbanflow-cv-demo-${targetIntersectionId}-${stamp}.txt`,
        'text/plain;charset=utf-8',
      );
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        meta={
          <>
            <span>Edge Vision</span>
            <span aria-hidden="true">·</span>
            <span>YOLOv8n ONNX Runtime Web</span>
            <span aria-hidden="true">·</span>
            <span>Primary Demo: Uploaded Traffic Video (On-Device)</span>
          </>
        }
        title="Camera Intelligence & Video Inference"
        description="Upload real traffic footage to run browser-local YOLOv8n detection, anonymous tracking, virtual counting lines, and live adaptive signal recommendations."
        badges={
          <>
            <ProvenanceChip
              kind={activeSourceKind === 'simulation_only' ? 'SIMULATED' : 'CAMERA'}
              labelOverride={displaySourceBadge}
            />
            <ProvenanceChip kind="SHADOW" labelOverride="ON-DEVICE ONLY" />
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              tone={
                processingStatus === 'processing'
                  ? 'good'
                  : processingStatus === 'error'
                    ? 'critical'
                    : processingStatus === 'ready' || processingStatus === 'completed'
                      ? 'info'
                      : 'neutral'
              }
            >
              {pipelineStatusLabel[processingStatus]}
            </StatusBadge>
            <StatusBadge
              tone={
                modelState.status === 'ready'
                  ? 'good'
                  : modelState.status === 'error'
                    ? 'critical'
                    : modelState.status === 'loading'
                      ? 'warning'
                      : 'neutral'
              }
            >
              {modelStatusLabel}
            </StatusBadge>
            <button
              type="button"
              disabled={!videoMeta && !telemetry && recommendationHistory.length === 0}
              onClick={() => handleDownloadDemoReport('json')}
              className={BUTTON_SECONDARY}
              title="Download genuine session report as JSON"
            >
              <Download className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
              <span>Export JSON</span>
            </button>
            <button
              type="button"
              disabled={!videoMeta && !telemetry && recommendationHistory.length === 0}
              onClick={() => handleDownloadDemoReport('txt')}
              className={BUTTON_SECONDARY}
              title="Download genuine session summary as TXT"
            >
              <FileText className="w-3.5 h-3.5 text-[var(--uf-good-fg)]" />
              <span>Export TXT</span>
            </button>
          </div>
        }
      />

      {/* Mandatory Live CCTV Authorization Banner */}
      <NoticeBanner tone="warning">
        <strong>Uploaded traffic video is the primary demonstration source.</strong> Live municipal RTSP/ONVIF CCTV is <strong>NOT connected</strong> — requires municipal authorization. Browser webcam input is optional and strictly permission-based.
      </NoticeBanner>

      {/* Observable 7-Stage End-to-End Pipeline Status Panel */}
      <CvPipelineStatusPanel
        stages={pipelineStages}
        autoStreamActive={autoStreamControl}
        dataSourceBadge={displaySourceBadge}
      />

      {/* 3-Column Control Room Layout (3 / 6 / 3 for large video demo stage) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN (3 cols): Upload, Model & Playback Controls */}
        <div className="xl:col-span-3 space-y-4">
          {/* Model Loader */}
          <SectionCard
            title={
              <span className="flex items-center gap-2">
                <Cpu className="w-4 h-4 text-[var(--uf-accent-bright)]" />
                <span>1. YOLOv8n ONNX Model</span>
              </span>
            }
            subtitle={
              modelState.status === 'ready'
                ? `Ready (${modelState.info.executionProvider.toUpperCase()}) · 640×640`
                : modelState.status === 'loading'
                  ? modelState.detail
                  : 'Load pretrained COCO-80 (~12.2 MB) or select local .onnx file.'
            }
          >
            <div className="flex flex-col gap-2 text-xs">
              <button
                type="button"
                disabled={modelState.status === 'loading'}
                onClick={() => void handleLoadPretrainedModel()}
                className={`${BUTTON_PRIMARY} w-full`}
              >
                <Cpu className="w-3.5 h-3.5" />
                <span>
                  {modelState.status === 'ready'
                    ? 'Reload YOLOv8n'
                    : modelState.status === 'loading'
                      ? `Loading ${modelState.progressPct}%`
                      : 'Load YOLOv8n (12.2 MB)'}
                </span>
              </button>
              <label className="space-y-1 block text-[11px]">
                <span className="text-[var(--uf-text-secondary)]">Model Class Profile</span>
                <select
                  aria-label="ONNX Model Class Profile"
                  value={selectedModelProfile}
                  onChange={(e) =>
                    setSelectedModelProfile(e.target.value as ModelClassProfile['id'])
                  }
                  className={SELECT_CLS}
                >
                  <option value="coco80_yolov8n">
                    {MODEL_CLASS_PROFILES.coco80_yolov8n.name}
                  </option>
                  <option value="indian_traffic_custom">
                    {MODEL_CLASS_PROFILES.indian_traffic_custom.name}
                  </option>
                </select>
                {selectedModelProfile === 'coco80_yolov8n' ? (
                  <p className="text-[10px] text-[var(--uf-text-muted)]">
                    Detects car, motorcycle, bus, truck, bicycle. Auto-rickshaw is NOT a native COCO-80 class.
                  </p>
                ) : (
                  <p className="text-[10px] text-[var(--uf-warning-fg)]">
                    Requires uploading compatible Indian-traffic-trained .onnx weights (auto/e-rickshaw not bundled).
                  </p>
                )}
              </label>
              <div className="block space-y-1">
                <span className="text-[11px] text-[var(--uf-text-secondary)]">
                  Inference Backend (Reload Model to Apply)
                </span>
                <div className="grid grid-cols-3 gap-1 rounded border border-[var(--uf-border)] bg-[var(--uf-bg)] p-0.5">
                  {([
                    ['auto', 'Auto'],
                    ['webgpu', 'WebGPU'],
                    ['wasm', 'WASM CPU'],
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      title={
                        key === 'wasm'
                          ? 'Runs YOLOv8n on CPU WASM to eliminate GPU-process contention with hardware H.264 video playback.'
                          : key === 'webgpu'
                            ? 'Uses browser WebGPU acceleration (shares Chromium GPU process with video decoding).'
                            : 'Tries WebGPU first and falls back to CPU WASM if unavailable.'
                      }
                      onClick={() => setPreferredProvider(key)}
                      className={`rounded px-1.5 py-1 text-[10px] font-medium transition-colors ${
                        preferredProvider === key
                          ? 'bg-[var(--uf-primary)] text-white'
                          : 'text-[var(--uf-text-secondary)] hover:bg-[var(--uf-surface)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <label className={`${BUTTON_SECONDARY} w-full cursor-pointer`}>
                <Upload className="w-3.5 h-3.5" />
                <span>Upload Local .onnx</span>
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
              <button
                type="button"
                onClick={() => void handleToggleBrowserWebcam()}
                className={`${BUTTON_SECONDARY} w-full`}
              >
                <Camera className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
                <span>
                  {activeSourceKind === 'browser_webcam' && cameraConnStatus === 'connected'
                    ? 'Stop Browser Webcam'
                    : 'Use Browser Webcam (Permission)'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setWizardOpen(true)}
                className={`${BUTTON_SECONDARY} w-full`}
              >
                <Sliders className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
                <span>Open Calibration Wizard</span>
              </button>
            </div>
            {modelState.status === 'error' && (
              <NoticeBanner tone="error">
                <div className="space-y-1">
                  <div className="font-semibold">Model Error</div>
                  <div>{modelState.error}</div>
                  <button
                    type="button"
                    onClick={() => void handleLoadPretrainedModel()}
                    className="inline-flex items-center gap-1 text-[var(--uf-accent-bright)] underline"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Retry</span>
                  </button>
                </div>
              </NoticeBanner>
            )}
            {modelState.status === 'ready' && (
              <div className="text-[11px] text-[var(--uf-good-fg)] flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>{modelState.info.privacyGuarantee}</span>
              </div>
            )}
          </SectionCard>

          {/* Video Dropzone & Target Junction */}
          <SectionCard
            title="2. Traffic Video (Primary Demo)"
            subtitle="Local uploaded file — frames stay on-device."
          >
            <div className="space-y-3 text-xs">
              <label className="block rounded-lg border border-dashed border-[var(--uf-accent)]/60 hover:border-[var(--uf-accent)] bg-[var(--uf-bg-secondary)] p-4 text-center cursor-pointer transition-colors space-y-1.5">
                <Upload className="w-5 h-5 text-[var(--uf-accent)] mx-auto" />
                <div className="font-medium text-[var(--uf-text-primary)]">Upload Traffic Video</div>
                <div className="text-[11px] text-[var(--uf-text-muted)]">MP4, WebM, MOV, OGG · Max 250 MB</div>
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

              {videoMeta && videoMeta.width > 0 && (
                <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] px-2.5 py-2 font-mono text-[11px] text-[var(--uf-text-secondary)] tabular-nums">
                  <div className="text-[var(--uf-text-primary)] truncate">{videoMeta.fileName}</div>
                  <div>
                    {videoMeta.width}×{videoMeta.height} · {videoMeta.durationSeconds}s
                  </div>
                </div>
              )}

              <label className="space-y-1 block">
                <span className="text-[var(--uf-text-secondary)]">Assigned Intersection</span>
                <select
                  value={targetIntersectionId}
                  onChange={(e) => setTargetIntersectionId(e.target.value)}
                  className={SELECT_CLS}
                >
                  {network.intersections.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name}
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-1 2xl:grid-cols-2 gap-2">
                <label className="space-y-1 block">
                  <span className="text-[var(--uf-text-secondary)]">Camera ID</span>
                  <input
                    type="text"
                    value={targetCameraId}
                    onChange={(e) => setTargetCameraId(e.target.value)}
                    className={`${INPUT_CLS} font-mono`}
                  />
                </label>
                <label className="space-y-1 block">
                  <span className="text-[var(--uf-text-secondary)]">Approach</span>
                  <select
                    value={targetApproachDirection}
                    onChange={(e) => setTargetApproachDirection(e.target.value as CardinalDirection)}
                    className={SELECT_CLS}
                  >
                    <option value="N">North (N)</option>
                    <option value="S">South (S)</option>
                    <option value="E">East (E)</option>
                    <option value="W">West (W)</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  disabled={!pipelineReadiness.canStartDetection}
                  onClick={() => void handleToggleProcessing()}
                  className={BUTTON_PRIMARY}
                >
                  {processingStatus === 'processing' ? (
                    <>
                      <Pause className="w-3.5 h-3.5" />
                      <span>Pause</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" />
                      <span>{processingStatus === 'paused' ? 'Resume' : 'Start'}</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={processingStatus !== 'processing' && processingStatus !== 'paused'}
                  onClick={handleStopProcessing}
                  className={BUTTON_SECONDARY}
                >
                  <Square className="w-3.5 h-3.5 text-[var(--uf-error-fg)]" />
                  <span>Stop</span>
                </button>
                <button
                  type="button"
                  disabled={!pipelineReadiness.canStartDetection}
                  onClick={() => void handleStepFrame()}
                  className={BUTTON_SECONDARY}
                >
                  <StepForward className="w-3.5 h-3.5" />
                  <span>Step</span>
                </button>
                <button
                  type="button"
                  disabled={!videoUrl}
                  onClick={handleResetAnalysis}
                  className={BUTTON_SECONDARY}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              </div>
              {pipelineReadiness.blockingReason && (
                <div className="text-[11px] text-[var(--uf-text-secondary)]">{pipelineReadiness.blockingReason}</div>
              )}
            </div>
          </SectionCard>
        </div>

        {/* CENTER COLUMN (6 cols): Large Synchronized Video + Overlay Stage */}
        <div className="xl:col-span-6 space-y-4">
          <SectionCard
            title="Detection Stage & Live Overlay"
            right={
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {[
                  ['Boxes', showBoxes, setShowBoxes],
                  ['IDs', showTrackIds, setShowTrackIds],
                  ['Lines', showCountingLines, setShowCountingLines],
                ].map(([label, val, setter]) => (
                  <button
                    key={label as string}
                    type="button"
                    aria-pressed={val as boolean}
                    onClick={() => (setter as (v: boolean) => void)(!(val as boolean))}
                    className={`px-2 py-1 rounded-md border transition-colors ${
                      val
                        ? 'border-[var(--uf-accent-bright)]/50 bg-[var(--uf-raised)] text-[var(--uf-accent-bright)]'
                        : 'border-[var(--uf-border)] bg-[var(--uf-bg)] text-[var(--uf-text-muted)] hover:text-[var(--uf-text-primary)]'
                    }`}
                  >
                    {label as string}
                  </button>
                ))}
              </div>
            }
          >
            {videoError && <NoticeBanner tone="error">{videoError}</NoticeBanner>}
            {processingError && <NoticeBanner tone="warning">{processingError}</NoticeBanner>}

            <div className="relative rounded-lg overflow-hidden border border-[var(--uf-border)] bg-[var(--uf-bg)] min-h-[340px] flex items-center justify-center">
              {videoUrl || activeSourceKind === 'browser_webcam' ? (
                <PersistentVideoStage
                  videoUrl={videoUrl}
                  isSmoothMode={diagnosticMode === 'video_only'}
                  videoRef={videoRef}
                  overlayCanvasRef={overlayCanvasRef}
                  onLoadedMetadata={stableOnLoadedMetadata}
                  onError={stableOnVideoError}
                  onEnded={stableOnVideoEnded}
                  onStageLifecycle={stableOnStageLifecycle}
                />
              ) : (
                <div className="p-8 text-center space-y-2 max-w-sm">
                  <Video className="w-8 h-8 text-[var(--uf-text-muted)] mx-auto" />
                  <div className="text-sm font-medium text-[var(--uf-text-primary)]">No Video Uploaded</div>
                  <p className="text-xs text-[var(--uf-text-secondary)]">
                    Load the YOLOv8n model and upload an MP4/WebM/MOV traffic video on the left to
                    run browser-local inference.
                  </p>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="h-1.5 w-full bg-[var(--uf-bg)] rounded overflow-hidden">
                <div
                  className="h-full bg-[var(--uf-accent)] transition-all duration-150"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <div className="flex justify-between text-[11px] font-mono tabular-nums text-[var(--uf-text-secondary)]">
                <span>
                  {currentTimeSec.toFixed(1)}s / {videoMeta?.durationSeconds ?? 0}s ({progressPct}%)
                </span>
                <span>
                  Frame {telemetry?.frameIndex ?? 0} · {telemetry?.inferenceMs ?? '—'} ms
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-[var(--uf-border)] text-xs">
              <label className="space-y-1">
                <div className="flex justify-between text-[var(--uf-text-secondary)]">
                  <span>Confidence</span>
                  <span className="font-mono tabular-nums text-[var(--uf-text-primary)]">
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
                  className="w-full accent-[var(--uf-primary)]"
                />
              </label>
              <label className="space-y-1">
                <div className="flex justify-between text-[var(--uf-text-secondary)]">
                  <span>Sample FPS</span>
                  <span className="font-mono tabular-nums text-[var(--uf-text-primary)]">
                    {targetFps} FPS
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={10}
                  step={1}
                  value={targetFps}
                  onChange={(e) => setTargetFps(Number(e.target.value))}
                  className="w-full accent-[var(--uf-primary)]"
                />
              </label>
              <div className="space-y-1">
                <div className="flex justify-between text-[var(--uf-text-secondary)]">
                  <span>Performance Mode</span>
                  <span
                    className={`font-mono text-[10px] ${
                      perfMetrics.status === 'lagging'
                        ? 'text-[var(--uf-error-fg)]'
                        : perfMetrics.status === 'throttled'
                          ? 'text-[var(--uf-warning-fg)]'
                          : perfMetrics.status === 'keeping_up'
                            ? 'text-[var(--uf-good-fg)]'
                            : 'text-[var(--uf-text-muted)]'
                    }`}
                  >
                    {perfMetrics.status === 'keeping_up'
                      ? perfMetrics.isRealTimeCapable
                        ? 'Real-Time'
                        : 'On Target'
                      : perfMetrics.status === 'throttled'
                        ? 'Auto-Throttled'
                        : perfMetrics.status === 'lagging'
                          ? 'Lagging'
                          : perfMetrics.status === 'warming'
                            ? 'Warming'
                            : 'Idle'}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1 rounded border border-[var(--uf-border)] bg-[var(--uf-bg)] p-0.5">
                  {(['auto', 'low_load', 'balanced'] as CvPerformanceMode[]).map((modeKey) => (
                    <button
                      key={modeKey}
                      type="button"
                      title={PERFORMANCE_MODE_META[modeKey].description}
                      onClick={() => setPerformanceMode(modeKey)}
                      className={`rounded px-1.5 py-1 text-[10px] font-medium transition-colors ${
                        performanceMode === modeKey
                          ? 'bg-[var(--uf-primary)] text-white'
                          : 'text-[var(--uf-text-secondary)] hover:bg-[var(--uf-surface)]'
                      }`}
                    >
                      {PERFORMANCE_MODE_META[modeKey].label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Presentation Mode Switcher: A (Smooth Native HTML5 Video) vs B (Real AI Detection Demo) */}
            {videoUrl && (
              <div className="rounded border border-[var(--uf-border)] bg-[var(--uf-bg)] px-2.5 py-2 space-y-1.5 text-[11px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-[var(--uf-text-secondary)]">Playback Mode:</span>
                    <button
                      type="button"
                      onClick={() => handleEnterSmoothPresentationMode()}
                      className={`rounded border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        diagnosticMode === 'video_only'
                          ? 'border-[var(--uf-primary)] bg-[var(--uf-primary)] text-white'
                          : 'border-[var(--uf-border)] bg-[var(--uf-surface)] text-[var(--uf-text-primary)] hover:bg-[var(--uf-bg)]'
                      }`}
                    >
                      A. Smooth Video Presentation
                    </button>
                    <button
                      type="button"
                      disabled={modelState.status !== 'ready'}
                      onClick={() => {
                        setDiagnosticMode('yolo');
                        if (!isProcessingRef.current && videoMeta && videoMeta.width > 0) {
                          drawOverlay(videoMeta.width, videoMeta.height, telemetryRef.current, countingLines);
                        }
                      }}
                      className={`rounded border px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-45 ${
                        diagnosticMode === 'yolo'
                          ? 'border-[var(--uf-primary)] bg-[var(--uf-primary)] text-white'
                          : 'border-[var(--uf-border)] bg-[var(--uf-surface)] text-[var(--uf-text-primary)] hover:bg-[var(--uf-bg)]'
                      }`}
                    >
                      B. Real AI Detection Demo
                    </button>
                  </div>
                  <span className="text-[10px] text-[var(--uf-text-muted)]">
                    {diagnosticMode === 'video_only'
                      ? 'Native HTML5 player · zero AI/canvas/timer overhead'
                      : 'AI detection sampling can be slower than native video playback.'}
                  </span>
                </div>
              </div>
            )}

            {/* Temporary Smooth Video Media Diagnostics Panel (zero React rerenders via imperative DOM refs) */}
            {videoUrl && diagnosticMode === 'video_only' && (
              <div className="rounded border border-[var(--uf-border)] bg-[var(--uf-surface)] p-2.5 space-y-2 text-[11px]">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--uf-border)] pb-1.5">
                  <div>
                    <span className="font-semibold text-[var(--uf-text-primary)]">
                      Media Diagnostics (Temporary — Smooth Video)
                    </span>
                    <span className="ml-2 text-[10px] text-[var(--uf-text-muted)]">
                      Updates via DOM refs every 500ms + discrete media events (0 React rerenders)
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => paintMediaDiagDom()}
                      className="rounded border border-[var(--uf-border)] bg-[var(--uf-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)]"
                    >
                      Refresh
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        mediaDiagRef.current.entries = [];
                        mediaDiagRef.current.lastEvent = 'cleared';
                        mediaDiagRef.current.lastInterruption = 'none';
                        paintMediaDiagDom();
                      }}
                      className="rounded border border-[var(--uf-border)] bg-[var(--uf-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)]"
                    >
                      Clear Log
                    </button>
                    <button
                      ref={(el) => {
                        mediaDiagDomRef.current.copyBtn = el;
                      }}
                      type="button"
                      onClick={() => {
                        const dom = mediaDiagDomRef.current;
                        const summary = [
                          `currentTime: ${dom.currentTime?.textContent ?? 'n/a'}`,
                          `duration: ${dom.duration?.textContent ?? 'n/a'}`,
                          `paused: ${dom.paused?.textContent ?? 'n/a'}`,
                          `ended: ${dom.ended?.textContent ?? 'n/a'}`,
                          `readyState: ${dom.readyState?.textContent ?? 'n/a'}`,
                          `networkState: ${dom.networkState?.textContent ?? 'n/a'}`,
                          `error: ${dom.error?.textContent ?? 'none'}`,
                          `playbackRate: ${dom.playbackRate?.textContent ?? 'n/a'}`,
                          `buffered: ${dom.buffered?.textContent ?? 'none'}`,
                          `quality (dec/drop/tot): ${dom.quality?.textContent ?? 'n/a'}`,
                          `blobStatus: ${dom.blobStatus?.textContent ?? 'n/a'}`,
                          `stage: ${dom.mounts?.textContent ?? 'n/a'}`,
                          `lastEvent: ${mediaDiagRef.current.lastEvent}`,
                          `lastInterruption: ${mediaDiagRef.current.lastInterruption}`,
                          '--- Media Event Log (newest first) ---',
                          ...mediaDiagRef.current.entries,
                        ].join('\n');
                        const btn = dom.copyBtn;
                        const flash = (label: string) => {
                          if (!btn) return;
                          btn.textContent = label;
                          window.setTimeout(() => {
                            if (btn) btn.textContent = 'Copy Log';
                          }, 1500);
                        };
                        if (navigator.clipboard?.writeText) {
                          navigator.clipboard
                            .writeText(summary)
                            .then(() => flash('Copied'))
                            .catch(() => flash('Copy failed'));
                        } else {
                          flash('No clipboard');
                        }
                      }}
                      className="rounded border border-[var(--uf-primary)] bg-[var(--uf-primary)] px-2 py-0.5 text-[10px] font-medium text-white"
                    >
                      Copy Log
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 font-mono tabular-nums text-[10px]">
                  <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2 py-1">
                    <div className="font-sans text-[9px] text-[var(--uf-text-muted)]">currentTime / duration</div>
                    <div className="font-semibold text-[var(--uf-text-primary)]">
                      <span ref={(el) => { mediaDiagDomRef.current.currentTime = el; }}>—</span> /{' '}
                      <span ref={(el) => { mediaDiagDomRef.current.duration = el; }}>—</span>
                    </div>
                  </div>
                  <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2 py-1">
                    <div className="font-sans text-[9px] text-[var(--uf-text-muted)]">paused / ended / rate</div>
                    <div className="font-semibold text-[var(--uf-text-primary)]">
                      <span ref={(el) => { mediaDiagDomRef.current.paused = el; }}>—</span> /{' '}
                      <span ref={(el) => { mediaDiagDomRef.current.ended = el; }}>—</span> /{' '}
                      <span ref={(el) => { mediaDiagDomRef.current.playbackRate = el; }}>—</span>
                    </div>
                  </div>
                  <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2 py-1">
                    <div className="font-sans text-[9px] text-[var(--uf-text-muted)]">readyState</div>
                    <div className="font-semibold text-[var(--uf-text-primary)] truncate">
                      <span ref={(el) => { mediaDiagDomRef.current.readyState = el; }}>—</span>
                    </div>
                  </div>
                  <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2 py-1">
                    <div className="font-sans text-[9px] text-[var(--uf-text-muted)]">networkState</div>
                    <div className="font-semibold text-[var(--uf-text-primary)] truncate">
                      <span ref={(el) => { mediaDiagDomRef.current.networkState = el; }}>—</span>
                    </div>
                  </div>
                  <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2 py-1">
                    <div className="font-sans text-[9px] text-[var(--uf-text-muted)]">buffered ranges</div>
                    <div className="font-semibold text-[var(--uf-text-primary)] truncate">
                      <span ref={(el) => { mediaDiagDomRef.current.buffered = el; }}>—</span>
                    </div>
                  </div>
                  <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2 py-1">
                    <div className="font-sans text-[9px] text-[var(--uf-text-muted)]">Quality (dec / drop / tot)</div>
                    <div className="font-semibold text-[var(--uf-text-primary)] truncate">
                      <span ref={(el) => { mediaDiagDomRef.current.quality = el; }}>—</span>
                    </div>
                  </div>
                  <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2 py-1">
                    <div className="font-sans text-[9px] text-[var(--uf-text-muted)]">Blob URL status</div>
                    <div className="font-semibold text-[var(--uf-text-primary)] truncate">
                      <span ref={(el) => { mediaDiagDomRef.current.blobStatus = el; }}>—</span>
                    </div>
                  </div>
                  <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2 py-1">
                    <div className="font-sans text-[9px] text-[var(--uf-text-muted)]">Video Stage lifecycle</div>
                    <div className="font-semibold text-[var(--uf-text-primary)] truncate">
                      <span ref={(el) => { mediaDiagDomRef.current.mounts = el; }}>—</span>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 font-mono text-[10px]">
                  <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2 py-1">
                    <div className="font-sans text-[9px] text-[var(--uf-text-muted)]">video.error</div>
                    <div className="font-semibold text-[var(--uf-error-fg)] break-words">
                      <span ref={(el) => { mediaDiagDomRef.current.error = el; }}>none</span>
                    </div>
                  </div>
                  <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2 py-1">
                    <div className="font-sans text-[9px] text-[var(--uf-text-muted)]">Last interruption reason</div>
                    <div className="font-semibold text-[var(--uf-warning-fg)] break-words">
                      <span ref={(el) => { mediaDiagDomRef.current.lastInterruption = el; }}>none</span>
                    </div>
                  </div>
                </div>

                <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2 py-1 font-mono text-[10px]">
                  <div className="font-sans text-[9px] text-[var(--uf-text-muted)] mb-0.5">
                    Last media event:{' '}
                    <span
                      className="font-mono text-[var(--uf-text-primary)]"
                      ref={(el) => { mediaDiagDomRef.current.lastEvent = el; }}
                    >
                      none
                    </span>
                  </div>
                  <pre
                    ref={(el) => { mediaDiagDomRef.current.log = el; }}
                    className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words text-[10px] leading-snug text-[var(--uf-text-secondary)]"
                  >
                    Waiting for media events...
                  </pre>
                </div>
              </div>
            )}

            {/* Decoupled Playback vs Inference Telemetry Strip (getVideoPlaybackQuality) */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-[var(--uf-border)] text-[11px] font-mono tabular-nums">
              <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2.5 py-1.5">
                <div className="font-sans text-[10px] text-[var(--uf-text-muted)]">Video / Source FPS</div>
                <div className="font-semibold text-[var(--uf-text-primary)]">
                  {perfMetrics.nativeVideoFps > 0 ? `${perfMetrics.nativeVideoFps.toFixed(1)}` : '—'} /{' '}
                  {perfMetrics.sourceFps > 0 ? `${perfMetrics.sourceFps.toFixed(1)}` : '—'}
                </div>
              </div>
              <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2.5 py-1.5">
                <div className="font-sans text-[10px] text-[var(--uf-text-muted)]">Decoded / Dropped / Total</div>
                <div className="font-semibold text-[var(--uf-text-primary)]">
                  {perfMetrics.decodedVideoFrames} /{' '}
                  <span className={perfMetrics.droppedVideoFrames > 0 ? 'text-[var(--uf-warning-fg)]' : ''}>
                    {perfMetrics.droppedVideoFrames}
                  </span>{' '}
                  / {perfMetrics.totalVideoFrames}
                </div>
              </div>
              <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2.5 py-1.5">
                <div className="font-sans text-[10px] text-[var(--uf-text-muted)]">Actual Inference</div>
                <div
                  className={`font-semibold ${
                    perfMetrics.status === 'lagging'
                      ? 'text-[var(--uf-error-fg)]'
                      : perfMetrics.status === 'throttled'
                        ? 'text-[var(--uf-warning-fg)]'
                        : 'text-[var(--uf-text-primary)]'
                  }`}
                >
                  {perfMetrics.inferenceFps > 0 ? `${perfMetrics.inferenceFps.toFixed(2)} FPS` : '—'}
                </div>
              </div>
              <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2.5 py-1.5">
                <div className="font-sans text-[10px] text-[var(--uf-text-muted)]">Infer / Extract / Norm</div>
                <div className="font-semibold text-[var(--uf-text-primary)]">
                  {perfMetrics.avgInferenceMs > 0
                    ? `${Math.round(perfMetrics.avgInferenceMs)} / ${perfMetrics.lastExtractMs.toFixed(0)} / ${perfMetrics.lastNormalizeMs.toFixed(0)}ms`
                    : '—'}
                </div>
              </div>
              <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2.5 py-1.5">
                <div className="font-sans text-[10px] text-[var(--uf-text-muted)]">Speed / AI Queue</div>
                <div className="font-semibold text-[var(--uf-text-primary)]">
                  {perfMetrics.playbackRateActual > 0 ? `${perfMetrics.playbackRateActual.toFixed(2)}x` : '—'} ·{' '}
                  {perfMetrics.pendingQueueSize}/{perfMetrics.maxQueueSize} (d{perfMetrics.droppedFrames})
                </div>
              </div>
              <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2.5 py-1.5">
                <div className="font-sans text-[10px] text-[var(--uf-text-muted)]">Effective / Target</div>
                <div className="font-semibold text-[var(--uf-text-primary)]">
                  {perfMetrics.effectiveSampleFps.toFixed(1)} / {perfMetrics.targetSampleFps} FPS
                </div>
              </div>
              <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2.5 py-1.5">
                <div className="font-sans text-[10px] text-[var(--uf-text-muted)]">Model Init / UI Gap</div>
                <div className="font-semibold text-[var(--uf-text-primary)]">
                  {perfMetrics.modelInitMs !== null ? `${Math.round(perfMetrics.modelInitMs)}ms` : '—'} ·{' '}
                  {perfMetrics.uiFrameGapMs.toFixed(1)}ms
                </div>
              </div>
              <div className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] px-2.5 py-1.5">
                <div className="font-sans text-[10px] text-[var(--uf-text-muted)]">Path / Provider / Cal</div>
                <div
                  className={`font-semibold ${
                    calibrationEval.valid ? 'text-[var(--uf-good-fg)]' : 'text-[var(--uf-warning-fg)]'
                  }`}
                >
                  {perfMetrics.preprocessBackend === 'worker' ? 'Worker' : 'Main'}·
                  {perfMetrics.captureApi === 'rvfc' ? 'rVFC' : 'rAF'} ·{' '}
                  {modelState.status === 'ready' ? modelState.info.executionProvider.toUpperCase() : '—'}
                </div>
              </div>
            </div>
            {perfMetrics.throttleReason && (
              <div className="rounded border border-[var(--uf-warning-border)] bg-[var(--uf-warning-bg)] px-2.5 py-1.5 text-[11px] text-[var(--uf-warning-fg)]">
                {perfMetrics.throttleReason} Confidence threshold and all vehicle classes remain unchanged.
              </div>
            )}
            <div className="text-[10px] text-[var(--uf-text-muted)] leading-relaxed">
              Limitations: {MODEL_CLASS_PROFILES[selectedModelProfile].limitations[0]} Native video metrics come directly from HTMLVideoElement.getVideoPlaybackQuality() (independent of YOLO). Uncalibrated feeds suppress speed (null). If WebGPU stalls video playback on your GPU, switch Inference Backend to WASM CPU and reload the model.
            </div>
          </SectionCard>

          {/* Active Tracked Entities */}
          <SectionCard
            title="Active Anonymous Tracks"
            right={
              <span className="text-xs font-mono tabular-nums text-[var(--uf-text-secondary)]">
                {telemetry?.activeTracks.filter((t) => t.missedFrames === 0).length ?? 0} active
              </span>
            }
          >
            {!telemetry || telemetry.activeTracks.filter((t) => t.missedFrames === 0).length === 0 ? (
              <EmptyState
                title="No active vehicles in frame"
                description="Run or step video inference to inspect anonymous tracked detections."
              />
            ) : (
              <DataTableContainer className="max-h-48 overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs font-mono">
                  <thead className={TABLE_HEAD_CLS}>
                    <tr>
                      <th className={TABLE_TH_CLS}>ID</th>
                      <th className={TABLE_TH_CLS}>Class</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Conf</th>
                      <th className={TABLE_TH_CLS}>Dir</th>
                      <th className={TABLE_TH_CLS}>Track</th>
                      <th className={TABLE_TH_CLS}>Motion</th>
                    </tr>
                  </thead>
                  <tbody>
                    {telemetry.activeTracks
                      .filter((t) => t.missedFrames === 0)
                      .slice(0, 12)
                      .map((tr) => (
                        <tr key={tr.trackId} className={TABLE_TR_CLS}>
                          <td className={`${TABLE_TD_CLS} text-[var(--uf-accent)]`}>{tr.trackId}</td>
                          <td className={`${TABLE_TD_CLS} capitalize font-sans`}>
                            {tr.rawLabel && tr.rawLabel !== tr.vehicleClass ? tr.rawLabel : tr.vehicleClass}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right tabular-nums`}>
                            {((tr.trackConfidence ?? tr.confidence) * 100).toFixed(0)}%
                          </td>
                          <td className={TABLE_TD_CLS}>{tr.direction}</td>
                          <td className={TABLE_TD_CLS}>
                            <StatusBadge tone={tr.trackState === 'confirmed' ? 'good' : 'neutral'}>
                              {tr.trackState ?? 'tentative'}
                            </StatusBadge>
                          </td>
                          <td className={TABLE_TD_CLS}>
                            <StatusBadge tone={tr.isQueued ? 'critical' : 'good'}>
                              {tr.isQueued ? 'Queued' : 'Moving'}
                            </StatusBadge>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </DataTableContainer>
            )}
          </SectionCard>
        </div>

        {/* RIGHT COLUMN (3 cols): Live Counts, Predictive Control Push & Config Sub-Tabs */}
        <div className="xl:col-span-3 space-y-4">
          <SectionCard>
            <div className="border-b border-[var(--uf-border)] pb-3">
              <SegmentedTabs
                ariaLabel="Camera telemetry and configuration tabs"
                value={rightSubTab}
                onChange={setRightSubTab}
                items={[
                  { id: 'counts', label: 'Live Counts & Push' },
                  { id: 'calibration', label: 'Lines & Calibration' },
                  { id: 'mounts', label: `Mounts (${allCameras.length})` },
                ]}
              />
            </div>

            {rightSubTab === 'counts' && (
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-2.5 font-mono tabular-nums">
                  <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3">
                    <div className="font-sans text-[var(--uf-text-secondary)]">Line Crossings</div>
                    <div className="mt-1 text-lg font-semibold text-[var(--uf-good-fg)]">
                      {telemetry?.totalCrossings ?? 0}
                    </div>
                    <div className="text-[11px] text-[var(--uf-text-muted)]">
                      ~{telemetry?.flowVehPerHr ?? 0} veh/hr
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3">
                    <div className="font-sans text-[var(--uf-text-secondary)]">FPS / Confidence</div>
                    <div className="mt-1 text-lg font-semibold text-[var(--uf-accent)]">
                      {telemetry?.processingFps ?? 0} fps
                    </div>
                    <div className="text-[11px] text-[var(--uf-text-muted)]">
                      {telemetry ? `${(telemetry.meanConfidence * 100).toFixed(0)}% conf` : 'Idle'}
                    </div>
                  </div>
                </div>

                {/* Class breakdown */}
                <div className="space-y-1.5">
                  <div className="text-[var(--uf-text-secondary)] font-medium">Counts by Class (CAMERA)</div>
                  <div className="grid grid-cols-5 gap-1.5 text-center font-mono tabular-nums">
                    {(
                      [
                        ['car', 'Car', 'Car'],
                        ['motorcycle', 'Moto', 'Motorcycle'],
                        ['bus', 'Bus', 'Bus'],
                        ['truck', 'Truck', 'Truck'],
                        ['bicycle', 'Bike', 'Bicycle'],
                      ] as const
                    ).map(([cls, shortLabel, fullLabel]) => (
                      <div
                        key={cls}
                        title={fullLabel}
                        className="rounded bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] py-1.5"
                      >
                        <div className="text-[10px] text-[var(--uf-text-muted)] truncate px-0.5">
                          {shortLabel}
                        </div>
                        <div className="text-[var(--uf-text-primary)] font-semibold">
                          {telemetry?.classCounts[cls] ?? 0}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Direction breakdown */}
                <div className="space-y-1.5">
                  <div className="text-[var(--uf-text-secondary)] font-medium">Direction Crossings</div>
                  <div className="grid grid-cols-4 gap-2 text-center font-mono">
                    {(['N', 'S', 'E', 'W'] as const).map((dir) => (
                      <div key={dir} className="rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] py-1.5">
                        <div className="text-[10px] text-[var(--uf-text-muted)]">{dir}</div>
                        <div className="text-[var(--uf-text-primary)] font-semibold">
                          {telemetry?.directionCounts[dir] ?? 0}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="text-[11px] text-[var(--uf-text-muted)] leading-relaxed">
                  {QUEUE_ESTIMATION_LIMITATION_NOTE}
                </div>

                {/* Auto-stream & Push buttons */}
                <div className="border-t border-[var(--uf-border)] pt-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <label className="inline-flex items-center gap-2 text-[var(--uf-text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoStreamControl}
                        onChange={(e) => setAutoStreamControl(e.target.checked)}
                        className="rounded accent-[var(--uf-primary)]"
                      />
                      <span>Auto-stream packets ({recordedCvTraceCount} trace)</span>
                    </label>
                    {recordedCvTraceCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setConfirmClearTrace(true)}
                        className="text-[11px] text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] underline"
                      >
                        Clear
                      </button>
                    )}
                  </div>

                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      disabled={!telemetry || syncingTelemetry}
                      onClick={() => void handlePushToIntersection()}
                      className={`${BUTTON_PRIMARY} w-full`}
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{syncingTelemetry ? 'Syncing...' : 'Send to Predictive Control'}</span>
                    </button>
                    <div className="grid grid-cols-1 2xl:grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={reportingFailure}
                        title="Simulate camera disconnect to verify automatic fallback to simulation"
                        onClick={() => void handleManualCameraFallback()}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-lg border border-[#F59E0B]/50 bg-[#F59E0B]/10 hover:bg-[#F59E0B]/20 text-[var(--uf-warning-fg)] font-medium whitespace-nowrap disabled:opacity-40"
                      >
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                        <span>{reportingFailure ? 'Fallback...' : 'Test Fallback'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={!telemetry || savingSummary}
                        onClick={() => void handleSaveSummaryToDb()}
                        className={`${BUTTON_SECONDARY} whitespace-nowrap`}
                      >
                        <Database className="w-3.5 h-3.5 text-[var(--uf-good-fg)] shrink-0" />
                        <span>{savingSummary ? 'Saving...' : 'Save Summary'}</span>
                      </button>
                    </div>
                  </div>

                  {telemetryFeedback && (
                    <NoticeBanner tone={telemetryFeedback.type === 'error' ? 'error' : 'info'}>
                      {telemetryFeedback.text}
                    </NoticeBanner>
                  )}
                  {summaryFeedback && (
                    <NoticeBanner tone={summaryFeedback.type === 'error' ? 'error' : 'success'}>
                      {summaryFeedback.text}
                    </NoticeBanner>
                  )}
                </div>

                {/* Saved CV Sessions */}
                <div className="border-t border-[var(--uf-border)] pt-3 space-y-2">
                  <div className="flex justify-between text-[var(--uf-text-secondary)]">
                    <span>Saved Summaries (Cloud SQL)</span>
                    <span className="font-mono">{persistedCvSessions.length}</span>
                  </div>
                  {persistedCvSessions.length === 0 ? (
                    <div className="text-[var(--uf-text-muted)]">
                      {user ? 'No saved video sessions yet.' : 'Sign in to archive CV summaries.'}
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--uf-border)]/70 max-h-40 overflow-y-auto">
                      {persistedCvSessions.map((sess) => (
                        <div key={sess.id} className="py-2 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[var(--uf-text-primary)] truncate">{sess.videoFileName}</div>
                            <div className="text-[10px] font-mono tabular-nums text-[var(--uf-text-muted)]">
                              {sess.intersectionId} · {sess.totalCrossings} crossings
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteSummaryId(sess.id)}
                            className="p-1 rounded-md text-[var(--uf-text-muted)] hover:text-[var(--uf-error-fg)] hover:bg-[var(--uf-raised)] transition-colors shrink-0"
                            aria-label="Delete saved CV summary"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {rightSubTab === 'calibration' && (
              <div className="space-y-4 text-xs">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 font-medium text-[var(--uf-text-primary)]">
                    <Sliders className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
                    <span>Virtual Counting Lines</span>
                  </div>
                  <button
                    type="button"
                    disabled={countingLines.length >= 3}
                    onClick={handleAddCountingLine}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--uf-border)] bg-[var(--uf-raised)] text-[11px] text-[var(--uf-text-primary)] disabled:opacity-40"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Add Line</span>
                  </button>
                </div>

                {countingLines.map((line, idx) => (
                  <div
                    key={line.id}
                    className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[var(--uf-text-primary)]">{line.label}</span>
                      {idx > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setCountingLines((prev) => prev.filter((l) => l.id !== line.id))
                          }
                          className="text-[var(--uf-text-muted)] hover:text-[var(--uf-error-fg)]"
                          aria-label={`Remove ${line.label}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    <label className="block space-y-1">
                      <div className="flex justify-between text-[11px] text-[var(--uf-text-secondary)]">
                        <span>Vertical Position</span>
                        <span className="font-mono text-[var(--uf-text-primary)]">{Math.round(line.y1 * 100)}%</span>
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
                        className="w-full accent-[var(--uf-primary)]"
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-2 text-[11px]">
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
                        className="rounded bg-[var(--uf-card)] border border-[var(--uf-border)] px-2 py-1 text-[var(--uf-text-primary)]"
                      >
                        <option value="N">+N</option>
                        <option value="S">+S</option>
                        <option value="E">+E</option>
                        <option value="W">+W</option>
                      </select>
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
                        className="rounded bg-[var(--uf-card)] border border-[var(--uf-border)] px-2 py-1 text-[var(--uf-text-primary)]"
                      >
                        <option value="S">-S</option>
                        <option value="N">-N</option>
                        <option value="E">-E</option>
                        <option value="W">-W</option>
                      </select>
                    </div>
                  </div>
                ))}

                <div className="border-t border-[var(--uf-border)] pt-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[var(--uf-text-primary)]">Planar Speed Calibration</span>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-[var(--uf-text-secondary)]">
                      <input
                        type="checkbox"
                        checked={calibration.enabled}
                        onChange={(e) =>
                          setCalibration((prev) => ({ ...prev, enabled: e.target.checked }))
                        }
                        className="accent-[var(--uf-primary)]"
                      />
                      <span>Enable</span>
                    </label>
                  </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-1 block">
                        <span className="text-[var(--uf-text-secondary)]">Meters</span>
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
                          className={`${INPUT_CLS} font-mono`}
                        />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[var(--uf-text-secondary)]">Pixels</span>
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
                          className={`${INPUT_CLS} font-mono`}
                        />
                      </label>
                    </div>
                    <div className={calibrationEval.valid ? 'text-[var(--uf-good-fg)]' : 'text-[var(--uf-warning-fg)]'}>
                      {calibrationEval.reason}
                    </div>
                  </div>
                </div>
            )}

            {rightSubTab === 'mounts' && (
              <div className="space-y-4 text-xs">
                <form onSubmit={handleAddCamera} className="space-y-2.5">
                  <div className="font-medium text-[var(--uf-text-primary)]">Register Camera Mount</div>
                  <input
                    type="text"
                    required
                    value={cameraCode}
                    onChange={(e) => setCameraCode(e.target.value)}
                    placeholder="Camera Code"
                    aria-label="Camera code"
                    className={`${INPUT_CLS} font-mono`}
                  />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <select
                      aria-label="Camera intersection"
                      value={intersectionId}
                      onChange={(e) => setIntersectionId(e.target.value)}
                      className={SELECT_CLS}
                    >
                      {network.intersections.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.name}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Camera approach direction"
                      value={direction}
                      onChange={(e) => setDirection(e.target.value as CardinalDirection)}
                      className={SELECT_CLS}
                    >
                      <option value="N">Northbound (N)</option>
                      <option value="S">Southbound (S)</option>
                      <option value="E">Eastbound (E)</option>
                      <option value="W">Westbound (W)</option>
                    </select>
                  </div>
                  <select
                    aria-label="Camera source type"
                    value={sourceType}
                    onChange={(e) =>
                      setSourceType(
                        e.target.value as
                          | 'local_video_upload'
                          | 'rtsp_unconfigured'
                          | 'simulated_test',
                      )
                    }
                    className={SELECT_CLS}
                  >
                    <option value="local_video_upload">Local Video Upload (ONNX CV)</option>
                    <option value="rtsp_unconfigured">RTSP (Not Connected — Auth Required)</option>
                    <option value="simulated_test">Simulated Reference</option>
                  </select>
                  <input
                    type="text"
                    aria-label="Stream URL placeholder"
                    value={streamPlaceholder}
                    onChange={(e) => setStreamPlaceholder(e.target.value)}
                    className={`${INPUT_CLS} font-mono`}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--uf-text-secondary)]">
                      {cameraFeedback ?? (user ? 'Saves to Cloud SQL' : 'Session only')}
                    </span>
                    <button
                      type="submit"
                      disabled={savingCamera}
                      className={BUTTON_PRIMARY}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{savingCamera ? 'Saving...' : 'Register'}</span>
                    </button>
                  </div>
                </form>

                <div className="border-t border-[var(--uf-border)] pt-3 space-y-1.5">
                  <div className="text-[var(--uf-text-secondary)] font-medium">
                    CCTV Integration Readiness
                  </div>
                  {adapterReadinessError ? (
                    <div className="rounded border border-[var(--uf-error-border)] bg-[var(--uf-error-bg)] px-2.5 py-1.5 text-[11px] text-[var(--uf-error-fg)]">
                      Adapter status unavailable: {adapterReadinessError}
                    </div>
                  ) : (
                    <div className="rounded border border-[var(--uf-border)] bg-[var(--uf-bg)] px-2.5 py-2 space-y-1 text-[10px]">
                      <div className="flex justify-between">
                        <span className="text-[var(--uf-text-secondary)]">Active Category</span>
                        <span className="font-mono text-[var(--uf-text-primary)]">
                          {describeCameraIntegrationCategory({
                            sourceKind: activeSourceKind,
                            connectionStatus: cameraConnStatus,
                          }).label}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[var(--uf-text-secondary)]">Local Uploaded Video</span>
                        <span className="font-mono text-[var(--uf-good-fg)]">
                          {adapterReadiness?.supportedSources.uploadedVideo === false ? 'Unavailable' : 'Supported'}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[var(--uf-text-secondary)]">Browser Webcam</span>
                        <span className="font-mono text-[var(--uf-text-primary)]">Permission-based</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[var(--uf-text-secondary)]">RTSP / ONVIF Live CCTV</span>
                        <span className="font-mono text-[var(--uf-warning-fg)]">
                          {adapterReadiness?.supportedSources.municipalCctvConnected
                            ? 'Connected'
                            : 'Not Connected (0)'}
                        </span>
                      </div>
                      {adapterReadiness?.rtspAdapter.externalRequirements && (
                        <ul className="pt-1 border-t border-[var(--uf-border)] list-disc pl-3.5 text-[var(--uf-text-muted)] space-y-0.5">
                          {adapterReadiness.rtspAdapter.externalRequirements.map((req) => (
                            <li key={req}>{req}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>

                <div className="border-t border-[var(--uf-border)] pt-3 space-y-1.5">
                  <div className="text-[var(--uf-text-secondary)] font-medium">Registered Mounts</div>
                  {allCameras.length === 0 ? (
                    <div className="text-[var(--uf-text-muted)] flex items-center gap-1.5 py-2">
                      <Camera className="w-4 h-4" />
                      <span>No mounts registered.</span>
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--uf-border)]/60 max-h-40 overflow-y-auto">
                      {allCameras.map((cam) => (
                        <div key={cam.id} className="py-2 flex items-center justify-between gap-2">
                          <div>
                            <div className="font-mono text-[var(--uf-text-primary)]">{cam.cameraCode}</div>
                            <div className="text-[11px] text-[var(--uf-text-secondary)]">
                              {cam.intersectionId} · {cam.direction}
                            </div>
                          </div>
                          <span className="text-[10px] font-mono text-[var(--uf-accent-bright)]">
                            {cam.sourceType === 'rtsp_unconfigured'
                              ? 'NOT CONNECTED'
                              : cam.sourceType.replace(/_/g, ' ')}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </SectionCard>
        </div>
      </div>

      <ConfirmDialog
        open={confirmClearTrace}
        title="Clear recorded CV trace?"
        description={`This removes ${recordedCvTraceCount} locally recorded camera telemetry packets from the current browser session.`}
        confirmLabel="Clear Trace"
        onConfirm={() => {
          onClearRecordedCvTrace();
          setConfirmClearTrace(false);
        }}
        onCancel={() => setConfirmClearTrace(false)}
      />

      <ConfirmDialog
        open={confirmDeleteSummaryId !== null}
        title="Delete saved CV summary?"
        description={
          activeConfirmSession
            ? `Remove "${activeConfirmSession.videoFileName}" (${activeConfirmSession.totalCrossings} crossings) from Cloud SQL PostgreSQL?`
            : 'Remove this saved CV session summary from Cloud SQL PostgreSQL?'
        }
        confirmLabel={deletingSummaryId !== null ? 'Deleting...' : 'Delete Summary'}
        busy={deletingSummaryId !== null}
        onConfirm={() => {
          if (confirmDeleteSummaryId !== null) {
            void handleDeleteSavedSummary(confirmDeleteSummaryId);
          }
        }}
        onCancel={() => {
          if (deletingSummaryId === null) setConfirmDeleteSummaryId(null);
        }}
      />
      <VideoIncidentPanel
        alerts={incidentAlerts}
        canEscalate={Boolean(user)}
        onAcknowledge={(id) =>
          setIncidentAlerts((prev) =>
            prev.map((a) => (a.id === id ? { ...a, status: 'acknowledged' } : a)),
          )
        }
        onDismiss={(id) =>
          setIncidentAlerts((prev) =>
            prev.map((a) => (a.id === id ? { ...a, status: 'dismissed' } : a)),
          )
        }
        onEscalate={async (alert) => {
          if (!user) return;
          try {
            await createTrafficIncidentApi({
              title: alert.title,
              description: `${alert.description} [CV Heuristic, Conf ${alert.confidencePct}%, NOT verified crash]`,
              category:
                alert.type === 'camera_feed_degraded' ? 'camera_outage' : 'congestion_surge',
              severity: alert.severity === 'high' ? 'high' : 'medium',
              intersectionId: alert.intersectionId,
              corridorId: null,
            });
            setIncidentAlerts((prev) =>
              prev.map((a) => (a.id === alert.id ? { ...a, status: 'escalated' } : a)),
            );
            setSummaryFeedback({
              type: 'success',
              text: `Escalated "${alert.title}" to Cloud SQL Pilot Incidents log.`,
            });
          } catch (err) {
            setSummaryFeedback({
              type: 'error',
              text: err instanceof Error ? err.message : 'Failed to escalate alert.',
            });
          }
        }}
      />

      {/* Progressive-Disclosure Intelligence Tabs (Four-Way & Queue | Trajectories | Matrix | Multi-Camera) */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedTabs<'fourway' | 'trajectories' | 'matrix' | 'multicam'>
            ariaLabel="Video intelligence analytics view"
            value={intelTab}
            onChange={setIntelTab}
            items={[
              { id: 'fourway', label: 'Four-Way Demand & Queue' },
              { id: 'trajectories', label: 'Vehicle Trajectories' },
              { id: 'matrix', label: 'Crossing Matrix & History' },
              { id: 'multicam', label: 'Multi-Camera Overview' },
            ]}
          />
          <span className="text-[11px] text-[var(--uf-text-muted)]">
            Single-camera anonymous tracking · No fake RTSP feeds
          </span>
        </div>

        {intelTab === 'fourway' && (
          <div className="space-y-5">
            <FourWayJunctionPanel
              network={network}
              snapshot={snapshot}
              intersectionId={targetIntersectionId}
              customApproachNames={approachNames}
              cvDirectionClassCounts={telemetry?.directionClassCounts}
            />
            <QueueSpillbackPanel
              network={network}
              snapshot={snapshot}
              intersectionId={targetIntersectionId}
              customApproachNames={approachNames}
              calibratedMetersPerPixel={
                calibrationEval.valid && calibrationEval.metersPerPixel
                  ? calibrationEval.metersPerPixel
                  : null
              }
            />
          </div>
        )}

        {intelTab === 'trajectories' && (
          <TrajectoryAnalyticsPanel
            tracks={telemetry?.activeTracks ?? []}
            recentCrossings={currentAggregates.recentCrossings}
            frameWidth={videoMeta?.width ?? 640}
            frameHeight={videoMeta?.height ?? 360}
            calibrated={calibrationEval.valid}
          />
        )}

        {intelTab === 'matrix' && (
          <div className="space-y-5">
            {/* Session Signal Recommendation History */}
            <SectionCard
              title="Signal Recommendation History (This Session)"
              subtitle="Chronological log showing how real uploaded-video telemetry pushes or fallback events influenced recommended green phases."
              right={
                <span className="text-xs font-mono tabular-nums text-[var(--uf-text-secondary)]">
                  {recommendationHistory.length} event{recommendationHistory.length === 1 ? '' : 's'}
                </span>
              }
            >
              {recommendationHistory.length === 0 ? (
                <EmptyState
                  title="No telemetry-driven recommendations recorded yet"
                  description="Push CV telemetry manually or enable Auto-Stream during video playback to log how detected demand updates signal recommendations."
                />
              ) : (
                <DataTableContainer className="max-h-56 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className={TABLE_HEAD_CLS}>
                      <tr>
                        <th className={TABLE_TH_CLS}>Time</th>
                        <th className={TABLE_TH_CLS}>Trigger</th>
                        <th className={TABLE_TH_CLS}>Source</th>
                        <th className={TABLE_TH_CLS}>Priority</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Green</th>
                        <th className={TABLE_TH_CLS}>Reasoning</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recommendationHistory.map((item) => (
                        <tr key={item.id} className={TABLE_TR_CLS}>
                          <td className={`${TABLE_TD_CLS} font-mono whitespace-nowrap`}>
                            {new Date(item.recordedAtIso).toLocaleTimeString('en-IN', { hour12: false })}
                          </td>
                          <td className={`${TABLE_TD_CLS} font-mono whitespace-nowrap`}>
                            {item.trigger}
                            {item.sequenceNumber !== null ? ` #${item.sequenceNumber}` : ''}
                          </td>
                          <td className={TABLE_TD_CLS}>
                            <StatusBadge tone={item.appliedToControl ? 'good' : 'warning'}>
                              {item.dataSource}
                            </StatusBadge>
                          </td>
                          <td className={`${TABLE_TD_CLS} font-mono font-semibold`}>
                            {item.recommendedApproach}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                            {item.recommendedGreenSec}s
                          </td>
                          <td className={`${TABLE_TD_CLS} text-[var(--uf-text-secondary)] max-w-md truncate`} title={item.reason}>
                            {item.reason}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableContainer>
              )}
            </SectionCard>

            {/* Direction × Vehicle Class Matrix & Estimated Movement Breakdown */}
            {telemetry && (telemetry.directionClassCounts || telemetry.movementCounts) ? (
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
                {telemetry.directionClassCounts && (
                  <SectionCard
                    className="xl:col-span-8"
                    title="Vehicle-Class × Direction Counting Matrix"
                    subtitle="Unique virtual-line crossings cross-tabulated by cardinal direction and detected vehicle class."
                    right={<ProvenanceChip kind="CAMERA" labelOverride="Line Crossings" />}
                  >
                    <DataTableContainer>
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className={TABLE_HEAD_CLS}>
                            <th className={TABLE_TH_CLS}>Direction</th>
                            <th className={`${TABLE_TH_CLS} text-right`}>Car</th>
                            <th className={`${TABLE_TH_CLS} text-right`}>Motorcycle</th>
                            <th className={`${TABLE_TH_CLS} text-right`}>Bus</th>
                            <th className={`${TABLE_TH_CLS} text-right`}>Truck</th>
                            <th className={`${TABLE_TH_CLS} text-right`}>Bicycle</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(['N', 'S', 'E', 'W'] as const).map((dir) => {
                            const row = telemetry.directionClassCounts![dir];
                            return (
                              <tr key={dir} className={TABLE_TR_CLS}>
                                <td className={`${TABLE_TD_CLS} font-medium`}>
                                  {dir} · {approachNames[dir]}
                                </td>
                                <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>{row.car}</td>
                                <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>{row.motorcycle}</td>
                                <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>{row.bus}</td>
                                <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>{row.truck}</td>
                                <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>{row.bicycle}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </DataTableContainer>
                  </SectionCard>
                )}

                {telemetry.movementCounts && (
                  <SectionCard
                    className="xl:col-span-4"
                    title="Movement Classification"
                    subtitle="2D trajectory heading-delta estimate (NOT verified lane-level turn detection)."
                    right={<StatusBadge tone="warning">Estimated Geometry</StatusBadge>}
                  >
                    <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums">
                      {[
                        { label: 'Straight', value: telemetry.movementCounts.straight },
                        { label: 'Left Turn', value: telemetry.movementCounts.left_turn },
                        { label: 'Right Turn', value: telemetry.movementCounts.right_turn },
                        { label: 'U-Turn', value: telemetry.movementCounts.u_turn },
                        { label: 'Insufficient Hist.', value: telemetry.movementCounts.unknown },
                      ].map((m) => (
                        <div
                          key={m.label}
                          className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] px-3 py-2 flex items-center justify-between gap-2"
                        >
                          <span className="text-[11px] text-[var(--uf-text-secondary)]">{m.label}</span>
                          <span className="font-semibold text-[var(--uf-text-primary)]">{m.value}</span>
                        </div>
                      ))}
                    </div>
                  </SectionCard>
                )}
              </div>
            ) : (
              <EmptyState
                title="No crossing matrix data yet"
                description="Run detection on an uploaded traffic video to populate direction × vehicle class counts."
              />
            )}
          </div>
        )}

        {intelTab === 'multicam' && (
          <SectionCard
            title="Multi-Camera Traffic Intelligence Overview"
            subtitle="Configured camera mounts, active browser upload session, calibration status, and source health. Cross-camera vehicle deduplication is NOT performed."
            right={<StatusBadge tone="warning">RTSP / CCTV Not Connected</StatusBadge>}
          >
            <div className="space-y-4">
              <NoticeBanner tone="info">
                Showing genuine registered camera mounts and the active browser session only. Live municipal RTSP/ONVIF CCTV feeds remain <strong>NOT connected</strong> pending authorization.
              </NoticeBanner>

              <DataTableContainer>
                <table className="w-full text-left border-collapse text-xs">
                  <thead className={TABLE_HEAD_CLS}>
                    <tr>
                      <th className={TABLE_TH_CLS}>Camera ID</th>
                      <th className={TABLE_TH_CLS}>Intersection</th>
                      <th className={TABLE_TH_CLS}>Approach</th>
                      <th className={TABLE_TH_CLS}>Source</th>
                      <th className={TABLE_TH_CLS}>Calibration</th>
                      <th className={TABLE_TH_CLS}>Last Update</th>
                      <th className={TABLE_TH_CLS}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {/* Active browser upload / webcam session row */}
                    <tr className={TABLE_TR_CLS}>
                      <td className={`${TABLE_TD_CLS} font-mono font-semibold text-[var(--uf-accent-bright)]`}>
                        {targetCameraId}
                      </td>
                      <td className={TABLE_TD_CLS}>
                        {network.intersections.find((n) => n.id === targetIntersectionId)?.name ??
                          targetIntersectionId}
                      </td>
                      <td className={`${TABLE_TD_CLS} font-mono`}>{targetApproachDirection}</td>
                      <td className={TABLE_TD_CLS}>
                        <ProvenanceChip
                          kind={activeSourceKind === 'simulation_only' ? 'SIMULATED' : 'CAMERA'}
                          labelOverride={displaySourceBadge}
                        />
                      </td>
                      <td className={TABLE_TD_CLS}>
                        <StatusBadge tone={calibrationEval.valid ? 'good' : 'warning'}>
                          {calibrationEval.valid ? 'Calibrated' : 'Uncalibrated'}
                        </StatusBadge>
                      </td>
                      <td className={`${TABLE_TD_CLS} font-mono text-[11px] text-[var(--uf-text-secondary)]`}>
                        {lastTelemetryAtIso
                          ? new Date(lastTelemetryAtIso).toLocaleTimeString('en-IN', { hour12: false })
                          : lastFrameAtIso
                            ? new Date(lastFrameAtIso).toLocaleTimeString('en-IN', { hour12: false })
                            : 'No frame yet'}
                      </td>
                      <td className={TABLE_TD_CLS}>
                        <StatusBadge
                          tone={
                            processingStatus === 'error'
                              ? 'critical'
                              : processingStatus === 'processing'
                                ? 'good'
                                : 'neutral'
                          }
                        >
                          {pipelineStatusLabel[processingStatus]}
                        </StatusBadge>
                      </td>
                    </tr>

                    {/* Registered camera mounts */}
                    {allCameras.map((cam) => {
                      const state = snapshot?.predictiveControl?.trafficStates[cam.intersectionId];
                      const isRtsp = cam.sourceType === 'rtsp_unconfigured';
                      const ageSec = state?.cameraId === cam.cameraCode ? state.telemetryAgeSec : null;
                      return (
                        <tr key={cam.id} className={TABLE_TR_CLS}>
                          <td className={`${TABLE_TD_CLS} font-mono`}>{cam.cameraCode}</td>
                          <td className={TABLE_TD_CLS}>
                            {network.intersections.find((n) => n.id === cam.intersectionId)?.name ??
                              cam.intersectionId}
                          </td>
                          <td className={`${TABLE_TD_CLS} font-mono`}>{cam.direction}</td>
                          <td className={`${TABLE_TD_CLS} text-[11px]`}>
                            {isRtsp ? 'RTSP (Unconfigured)' : cam.sourceType.replace(/_/g, ' ')}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-[var(--uf-text-muted)]`}>
                            Per-session
                          </td>
                          <td className={`${TABLE_TD_CLS} font-mono text-[11px] text-[var(--uf-text-secondary)]`}>
                            {ageSec !== null ? `${ageSec}s ago` : '—'}
                          </td>
                          <td className={TABLE_TD_CLS}>
                            <StatusBadge tone={isRtsp ? 'warning' : 'neutral'}>
                              {isRtsp ? 'Not Connected' : 'Registered'}
                            </StatusBadge>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </DataTableContainer>

              {allCameras.length === 0 && (
                <div className="text-xs text-[var(--uf-text-muted)]">
                  No additional camera mounts registered yet. Use the &ldquo;Mounts&rdquo; tab above to register future junction camera locations.
                </div>
              )}
            </div>
          </SectionCard>
        )}
      </div>

      <CameraCalibrationWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        intersectionId={targetIntersectionId}
        intersectionName={
          network.intersections.find((n) => n.id === targetIntersectionId)?.name ??
          targetIntersectionId
        }
        cameraId={targetCameraId}
        videoMeta={videoMeta}
        countingLines={countingLines}
        calibration={calibration}
        recentCrossings={processorRef.current.getAggregateStats().recentCrossings}
        onApply={({ countingLines: nextLines, calibration: nextCal, approachNames: nextNames }) => {
          setCountingLines(nextLines);
          setCalibration(nextCal);
          setApproachNames(nextNames);
        }}
      />
    </div>
  );
}
