import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Database,
  Download,
  FileText,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Settings2,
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
  type DecoderRecoveryState,
  canExtractFrameFromVideo,
  createDecoderRecoveryState,
  evaluateCvPipelineReadiness,
  extractLetterboxedFrameFromVideo,
  formatDecodeRecoveryMessage,
  transitionDecoderOnError,
  transitionDecoderOnFrameReady,
  transitionDecoderOnNewFile,
  transitionDecoderOnReloadStart,
  validateVideoFile,
  validateVideoMetadata,
  waitForDecodedVideoFrame,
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
import { PresentationRunBriefing } from '../components/briefing/PresentationRunBriefing.tsx';
import {
  buildDemoSessionReport,
  formatDemoReportText,
  triggerTextDownload,
  type SessionErrorEntry,
  type SignalRecommendationHistoryEntry,
} from '../cv/demoReport.ts';
import { buildFourWayJunctionIntelligence } from '../intelligence/fourWayIntelligence.ts';
import {
  computeCameraQueueBreakdown,
  mapCameraToRoadSegments,
} from '../intelligence/trafficVisibility.ts';
import {
  DEFAULT_APPROACH_NAMES,
  loadCalibrationProfile,
} from '../cv/calibrationStore.ts';
import {
  DEFAULT_BHOPAL_MODEL_URL,
  DEFAULT_MODEL_PROFILE_ID,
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

import type { PresentationCameraContext } from '../components/presentation/PresentationModeView.tsx';
import {
  computeQueueMetersIfCalibrated,
  createDemoSessionId,
  type CanonicalCameraObservation,
} from '../intelligence/sharedTrafficObservation.ts';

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
  onPresentationContextChange?: (ctx: PresentationCameraContext | null) => void;
  onSharedObservationChange?: (obs: CanonicalCameraObservation) => void;
  onReturnToPresentation?: () => void;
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
  onLoadedData?: () => void;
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
  onLoadedData,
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
        onLoadedData={onLoadedData}
        onError={onError}
        onEnded={onEnded}
        className="w-full max-h-[460px] object-contain block bg-black"
      />
      <canvas
        ref={overlayCanvasRef}
        className={`absolute inset-0 w-full h-full object-contain pointer-events-none ${
          isSmoothMode ? 'hidden' : 'transform-gpu'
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
  onPresentationContextChange,
  onSharedObservationChange,
  onReturnToPresentation,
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
  const mediaDiagFlushTimerRef = useRef<number | null>(null);
  const mediaDiagLastPaintMsRef = useRef(0);
  const mediaDiagDomRef = useRef<MediaDiagDomRefs>({});
  const advancedOpenRef = useRef(false);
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

  // Video input & canonical decoder recovery state
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoMeta, setVideoMeta] = useState<VideoMetadata | null>(null);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [isDecodeError, setIsDecodeError] = useState(false);
  const [isRecoveringDecoder, setIsRecoveringDecoder] = useState(false);
  const [videoStageKey, setVideoStageKey] = useState(0);
  const [hasRetainedObservation, setHasRetainedObservation] = useState(false);
  const [retainedObservationReason, setRetainedObservationReason] = useState<string | null>(null);
  const mediaErrorRef = useRef(false);
  const isRecoveringDecoderRef = useRef(false);
  const selectedFileRef = useRef<File | null>(null);
  const decoderRecoveryRef = useRef<DecoderRecoveryState>(createDecoderRecoveryState());
  const activeBlobUrlsRef = useRef<Set<string>>(new Set());
  const deferredRevokeTimersRef = useRef<number[]>([]);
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
    useState<ModelClassProfile['id']>(DEFAULT_MODEL_PROFILE_ID);
  const [defaultModelMissing, setDefaultModelMissing] = useState(false);
  const autoLoadAttemptedRef = useRef(false);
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
  const [advancedOpen, setAdvancedOpen] = useState(false);
  advancedOpenRef.current = advancedOpen;
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const alertsSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [exportMenuOpen]);

  const handleOpenAlertsInAdvanced = useCallback(() => {
    setAdvancedOpen(true);
    window.setTimeout(() => {
      alertsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  }, []);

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

  // Lazy CV runtime helpers: avoid allocating scratch canvas, ONNX detector, or Web Worker
  // while the user is only playing Smooth Video.
  const ensureScratchCanvas = useCallback(() => {
    if (!scratchCanvasRef.current) {
      const canvas = document.createElement('canvas');
      canvas.width = YOLO_INPUT_SIZE;
      canvas.height = YOLO_INPUT_SIZE;
      scratchCanvasRef.current = canvas;
    } else if (
      scratchCanvasRef.current.width !== YOLO_INPUT_SIZE ||
      scratchCanvasRef.current.height !== YOLO_INPUT_SIZE
    ) {
      scratchCanvasRef.current.width = YOLO_INPUT_SIZE;
      scratchCanvasRef.current.height = YOLO_INPUT_SIZE;
    }
    return scratchCanvasRef.current;
  }, []);

  const ensureDetector = useCallback(() => {
    if (!detectorRef.current) {
      detectorRef.current = new OnnxYoloVehicleDetector();
    }
    return detectorRef.current;
  }, []);

  const ensurePreprocessWorker = useCallback(() => {
    if (workerRef.current) return workerRef.current;
    const scheduler = schedulerRef.current;
    const pendingMap = workerPendingMapRef.current;
    try {
      const worker = new Worker(new URL('../cv/yoloPreprocessWorker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (
        event: MessageEvent<{ id: number; tensorBuffer?: ArrayBuffer; error?: string }>,
      ) => {
        const pending = pendingMap.get(event.data.id);
        if (!pending) return;
        pendingMap.delete(event.data.id);
        if (event.data.error) {
          pending.reject(new Error(event.data.error));
          return;
        }
        if (!event.data.tensorBuffer || event.data.tensorBuffer.byteLength === 0) {
          pending.reject(new Error('Preprocessing worker returned an empty tensor buffer.'));
          return;
        }
        pending.resolve(new Float32Array(event.data.tensorBuffer));
      };
      const handleWorkerFailure = (reason: string) => {
        workerRef.current = null;
        scheduler.setRuntimeBackends({ preprocessBackend: 'main_thread' });
        for (const pending of pendingMap.values()) {
          pending.reject(new Error(reason));
        }
        pendingMap.clear();
        worker.terminate();
      };
      worker.onerror = () => {
        handleWorkerFailure('Preprocessing worker error; falling back to main thread.');
      };
      worker.onmessageerror = () => {
        handleWorkerFailure('Preprocessing worker message error; falling back to main thread.');
      };
      workerRef.current = worker;
      scheduler.setRuntimeBackends({ preprocessBackend: 'worker' });
      return worker;
    } catch {
      workerRef.current = null;
      scheduler.setRuntimeBackends({ preprocessBackend: 'main_thread' });
      return null;
    }
  }, []);

  // Configure scheduler metadata on mount and clean up all resources on unmount
  useEffect(() => {
    const scheduler = schedulerRef.current;
    const pendingMap = workerPendingMapRef.current;
    scheduler.setMode('auto');
    scheduler.setTargetSampleFps(targetFpsRef.current);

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
      if (mediaDiagTimerRef.current !== null) {
        window.clearInterval(mediaDiagTimerRef.current);
      }
      if (mediaDiagFlushTimerRef.current !== null) {
        window.clearTimeout(mediaDiagFlushTimerRef.current);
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
      for (const timerId of deferredRevokeTimersRef.current) {
        window.clearTimeout(timerId);
      }
      deferredRevokeTimersRef.current = [];
      for (const blobUrl of activeBlobUrlsRef.current) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // ignore revocation errors on unmount
        }
      }
      activeBlobUrlsRef.current.clear();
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

  const scheduleMediaDiagPaint = useCallback(() => {
    if (!advancedOpenRef.current) return;
    const now = performance.now();
    const elapsed = now - mediaDiagLastPaintMsRef.current;
    if (elapsed >= 500) {
      mediaDiagLastPaintMsRef.current = now;
      paintMediaDiagDom();
      return;
    }
    if (mediaDiagFlushTimerRef.current !== null) return;
    mediaDiagFlushTimerRef.current = window.setTimeout(() => {
      mediaDiagFlushTimerRef.current = null;
      mediaDiagLastPaintMsRef.current = performance.now();
      if (advancedOpenRef.current) {
        paintMediaDiagDom();
      }
    }, Math.max(50, 500 - elapsed));
  }, [paintMediaDiagDom]);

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
      }
      scheduleMediaDiagPaint();
    },
    [scheduleMediaDiagPaint],
  );

  const scheduleBlobUrlRevoke = useCallback(
    (url: string | null, reason: string, delayMs = 1500) => {
      if (!url || !url.startsWith('blob:')) return;
      const timerId = window.setTimeout(() => {
        deferredRevokeTimersRef.current = deferredRevokeTimersRef.current.filter(
          (id) => id !== timerId,
        );
        if (!activeBlobUrlsRef.current.has(url)) return;
        activeBlobUrlsRef.current.delete(url);
        if (blobLifecycleRef.current?.url === url) {
          blobLifecycleRef.current = {
            url,
            status: 'revoked',
            detail: reason,
          };
        }
        recordMediaDiagEvent('blob:revoked', reason);
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore already-revoked blob URL
        }
      }, delayMs);
      deferredRevokeTimersRef.current.push(timerId);
    },
    [recordMediaDiagEvent],
  );

  // Track active object URL status without prematurely revoking during decoder resets/remounts
  useEffect(() => {
    if (!videoUrl) return;
    if (videoUrl.startsWith('blob:')) {
      activeBlobUrlsRef.current.add(videoUrl);
    }
    blobLifecycleRef.current = {
      url: videoUrl,
      status: 'active',
      detail: videoUrl.startsWith('blob:') ? 'blob URL active' : 'non-blob source',
    };
    recordMediaDiagEvent(
      'source:set',
      videoUrl.startsWith('blob:') ? `blob URL attached (stage #${videoStageKey})` : videoUrl,
    );
  }, [videoUrl, videoStageKey, recordMediaDiagEvent]);

  // Attach native HTMLVideoElement media event listeners directly (re-binds cleanly after decoder remounts)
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

        if (
          (evtName === 'loadeddata' || evtName === 'canplay') &&
          isRecoveringDecoderRef.current &&
          !video.error &&
          video.readyState >= 2 &&
          video.videoWidth > 0 &&
          video.videoHeight > 0
        ) {
          decoderRecoveryRef.current = transitionDecoderOnFrameReady(decoderRecoveryRef.current);
          isRecoveringDecoderRef.current = false;
          mediaErrorRef.current = false;
          setIsRecoveringDecoder(false);
          setCameraConnStatus('connected');
          setProcessingStatus(telemetryRef.current ? 'paused' : 'ready');
          recordMediaDiagEvent(
            'decoder:ready',
            `stage #${decoderRecoveryRef.current.stageKey} decoded first playable frame (${video.videoWidth}x${video.videoHeight})`,
          );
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
  }, [videoUrl, videoStageKey, recordMediaDiagEvent, paintMediaDiagDom]);

  // Imperative 1000ms snapshot painter ONLY when Advanced Settings is open in Smooth Video mode.
  // Stops completely (0 Hz) when collapsed or outside Smooth Video mode.
  useEffect(() => {
    if (!advancedOpen || diagnosticMode !== 'video_only' || !videoUrl) {
      if (mediaDiagTimerRef.current !== null) {
        window.clearInterval(mediaDiagTimerRef.current);
        mediaDiagTimerRef.current = null;
      }
      if (mediaDiagFlushTimerRef.current !== null) {
        window.clearTimeout(mediaDiagFlushTimerRef.current);
        mediaDiagFlushTimerRef.current = null;
      }
      return;
    }
    mediaDiagLastPaintMsRef.current = performance.now();
    paintMediaDiagDom();
    mediaDiagTimerRef.current = window.setInterval(() => {
      paintMediaDiagDom();
    }, 1000);
    return () => {
      if (mediaDiagTimerRef.current !== null) {
        window.clearInterval(mediaDiagTimerRef.current);
        mediaDiagTimerRef.current = null;
      }
      if (mediaDiagFlushTimerRef.current !== null) {
        window.clearTimeout(mediaDiagFlushTimerRef.current);
        mediaDiagFlushTimerRef.current = null;
      }
    };
  }, [advancedOpen, diagnosticMode, videoUrl, paintMediaDiagDom]);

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
      if (diagnosticModeRef.current === 'video_only') return;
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

  const handleLoadPretrainedModel = async (
    profileOverride?: ModelClassProfile['id'],
  ): Promise<boolean> => {
    const activeProfileId = profileOverride ?? selectedModelProfile;
    setProcessingError(null);

    if (activeProfileId === 'bhopal_5class') {
      setModelState({
        status: 'loading',
        progressPct: 5,
        detail: `Checking ${DEFAULT_BHOPAL_MODEL_URL}...`,
      });
      try {
        const res = await fetch(DEFAULT_BHOPAL_MODEL_URL, { cache: 'no-store' });
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        // Guard against SPA catch-all returning 200 text/html for a missing .onnx file
        if (!res.ok || contentType.includes('text/html')) {
          setDefaultModelMissing(true);
          setModelState({ status: 'idle' });
          setAdvancedOpen(true);
          return false;
        }
        const buf = await res.arrayBuffer();
        if (buf.byteLength < 1024) {
          setDefaultModelMissing(true);
          setModelState({ status: 'idle' });
          setAdvancedOpen(true);
          return false;
        }
        const detector = ensureDetector();
        ensurePreprocessWorker();
        setModelState({
          status: 'loading',
          progressPct: 40,
          detail: 'Initializing urbanflow-bhopal-v1.onnx...',
        });
        const info = await detector.load({
          modelBuffer: buf,
          modelLabel: 'urbanflow-bhopal-v1.onnx (Bhopal 5-Class)',
          profileId: 'bhopal_5class',
          preferredProvider,
          onProgress: (progressPct, detail) => {
            setModelState({ status: 'loading', progressPct, detail });
          },
        });
        setDefaultModelMissing(false);
        schedulerRef.current.setModelInitMs(info.initMs ?? null);
        flushPerfMetrics(true);
        setModelState({ status: 'ready', info });
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to load Bhopal 5-class ONNX model.';
        setModelState({ status: 'error', error: msg });
        recordSessionError('model', msg);
        return false;
      }
    }

    if (activeProfileId === 'indian_traffic_custom') {
      setDefaultModelMissing(true);
      setModelState({ status: 'idle' });
      setAdvancedOpen(true);
      return false;
    }

    const detector = ensureDetector();
    ensurePreprocessWorker();
    setDefaultModelMissing(false);
    setModelState({ status: 'loading', progressPct: 5, detail: 'Initializing ONNX Runtime Web...' });
    try {
      const info = await detector.load({
        modelUrl: DEFAULT_YOLOV8N_ONNX_URL,
        profileId: 'coco80_yolov8n',
        preferredProvider,
        onProgress: (progressPct, detail) => {
          setModelState({ status: 'loading', progressPct, detail });
        },
      });
      schedulerRef.current.setModelInitMs(info.initMs ?? null);
      flushPerfMetrics(true);
      setModelState({ status: 'ready', info });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load YOLOv8n ONNX model.';
      setModelState({ status: 'error', error: msg });
      recordSessionError('model', msg);
      return false;
    }
  };

  const handleLoadLocalOnnx = async (file: File | undefined) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.onnx')) {
      const msg = 'Please select a valid .onnx model weights file.';
      setModelState({ status: 'error', error: msg });
      recordSessionError('model', msg);
      return;
    }
    const detector = ensureDetector();
    ensurePreprocessWorker();
    setProcessingError(null);
    setDefaultModelMissing(false);
    setModelState({ status: 'loading', progressPct: 20, detail: `Reading ${file.name}...` });
    try {
      const buf = await file.arrayBuffer();
      const info = await detector.load({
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
  }, [activeSourceKind, cameraConnStatus, videoStageKey, recordMediaDiagEvent]);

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
      selectedFileRef.current = null;
      const prevUrl = videoUrl;
      decoderRecoveryRef.current = transitionDecoderOnNewFile(decoderRecoveryRef.current);
      setVideoStageKey(decoderRecoveryRef.current.stageKey);
      mediaErrorRef.current = false;
      isRecoveringDecoderRef.current = false;
      setIsRecoveringDecoder(false);
      setIsDecodeError(false);
      setHasRetainedObservation(false);
      setRetainedObservationReason(null);
      setVideoUrl(null);
      scheduleBlobUrlRevoke(prevUrl, 'Switched source from uploaded video to browser webcam');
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
    const prevUrl = videoUrl;
    mediaErrorRef.current = false;
    isRecoveringDecoderRef.current = false;
    decoderRecoveryRef.current = transitionDecoderOnNewFile(decoderRecoveryRef.current);
    setVideoStageKey(decoderRecoveryRef.current.stageKey);
    setIsRecoveringDecoder(false);
    setHasRetainedObservation(false);
    setRetainedObservationReason(null);
    setVideoError(null);
    setIsDecodeError(false);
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
      selectedFileRef.current = null;
      setVideoUrl(null);
      scheduleBlobUrlRevoke(prevUrl, 'Previous video released after invalid file selection');
      setVideoMeta(null);
      videoMetaRef.current = null;
      setCameraConnStatus('error');
      setProcessingStatus('error');
      setVideoError(fileCheck.error);
      recordSessionError('video', fileCheck.error);
      return;
    }

    selectedFileRef.current = file;
    const nextUrl = URL.createObjectURL(file);
    activeBlobUrlsRef.current.add(nextUrl);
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
    scheduleBlobUrlRevoke(prevUrl, 'Replaced by newly uploaded video file');
    setVideoMeta(pendingMeta);
    setCurrentTimeSec(0);
    setProcessingStatus('validating');
  };

  const handleVideoLoadedMetadata = () => {
    const video = videoRef.current;
    const baseMeta = videoMetaRef.current;
    if (!video || !baseMeta) return;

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
      isRecoveringDecoderRef.current = false;
      setIsRecoveringDecoder(false);
      const prevUrl = videoUrl;
      selectedFileRef.current = null;
      setVideoUrl(null);
      scheduleBlobUrlRevoke(prevUrl, 'Released after metadata validation rejection');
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
    // Do not declare ready until a real decoded frame arrives if recovering from decoder error.
    if (!isRecoveringDecoderRef.current && !mediaErrorRef.current && !video.error) {
      setProcessingStatus(telemetryRef.current ? 'paused' : 'ready');
    }
    if (diagnosticModeRef.current !== 'video_only') {
      drawOverlay(updatedMeta.width, updatedMeta.height, telemetryRef.current, linesRef.current);
    }
  };

  const handleVideoLoadedData = () => {
    const video = videoRef.current;
    if (!video || video.error || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return;
    }
    if (isRecoveringDecoderRef.current || mediaErrorRef.current) {
      decoderRecoveryRef.current = transitionDecoderOnFrameReady(decoderRecoveryRef.current);
      isRecoveringDecoderRef.current = false;
      mediaErrorRef.current = false;
      setIsRecoveringDecoder(false);
      setCameraConnStatus('connected');
      setProcessingStatus(telemetryRef.current ? 'paused' : 'ready');
      recordMediaDiagEvent(
        'decoder:ready',
        `stage #${decoderRecoveryRef.current.stageKey} frame ready (${video.videoWidth}x${video.videoHeight})`,
      );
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
        activeVehicleCount: frameResult.activeTracks.filter((t) => t.missedFrames === 0).length,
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
    const { nextState, ignoredDuplicate, isDecode } = transitionDecoderOnError(
      decoderRecoveryRef.current,
      video?.error ?? null,
      mediaErrStr,
    );
    if (ignoredDuplicate) {
      recordMediaDiagEvent('handler:onError-duplicate-ignored', mediaErrStr);
      return;
    }

    // Synchronously block any queued rVFC/rAF/macrotask canvas or worker work on the error frame.
    decoderRecoveryRef.current = nextState;
    mediaErrorRef.current = true;
    isRecoveringDecoderRef.current = false;
    setIsRecoveringDecoder(false);

    recordMediaDiagEvent(
      isDecode && nextState.decodeErrorCount >= 2 ? 'decoder:repeated-error' : 'handler:onError',
      `${mediaErrStr} (stage #${nextState.stageKey}, decodeErrCount=${nextState.decodeErrorCount})`,
      `onError fired: ${mediaErrStr}`,
    );
    stopProcessingLoop();
    const canvas = overlayCanvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
    // Preserve accepted counts strictly as retained observations — never refresh measuredAtIso.
    if (telemetryRef.current) {
      setHasRetainedObservation(true);
      setRetainedObservationReason(
        'Retained from prior valid frames before decoder interruption — NOT newly processed.',
      );
    }
    const errMsg = formatDecodeRecoveryMessage({
      mediaErrStr,
      decodeErrorCount: nextState.decodeErrorCount,
      isDecode,
    });
    setIsDecodeError(isDecode);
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
  const loadedDataHandlerRef = useRef(handleVideoLoadedData);
  loadedDataHandlerRef.current = handleVideoLoadedData;
  const videoErrorHandlerRef = useRef(handleVideoElementError);
  videoErrorHandlerRef.current = handleVideoElementError;
  const stopLoopHandlerRef = useRef(stopProcessingLoop);
  stopLoopHandlerRef.current = stopProcessingLoop;
  const diagRecordRef = useRef(recordMediaDiagEvent);
  diagRecordRef.current = recordMediaDiagEvent;

  const stableOnLoadedMetadata = useCallback(() => {
    loadedMetadataHandlerRef.current();
  }, []);
  const stableOnLoadedData = useCallback(() => {
    loadedDataHandlerRef.current();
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
      const expectedRgba = inputSize * inputSize * 4;
      if (rgba.byteLength < expectedRgba) {
        return Promise.reject(
          new Error(
            `Letterboxed RGBA buffer length (${rgba.byteLength}) is smaller than expected ${expectedRgba}.`,
          ),
        );
      }
      const id = ++workerReqIdRef.current;
      // Always transfer a dedicated copy so the caller's ImageData RGBA buffer is never
      // detached/neutered if the worker fails or main-thread fallback runs on the same frame.
      const rgbaBuffer = rgba.slice().buffer as ArrayBuffer;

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
    if (
      diagnosticModeRef.current === 'video_only' ||
      mediaErrorRef.current ||
      isRecoveringDecoderRef.current
    ) {
      return;
    }
    const video = videoRef.current;
    const scratch = ensureScratchCanvas();
    const detector = detectorRef.current;
    if (!video || !detector) return;
    const frameGuard = canExtractFrameFromVideo(video, {
      mediaErrorActive: mediaErrorRef.current,
      isRecovering: isRecoveringDecoderRef.current,
    });
    if (!frameGuard.ok) {
      return;
    }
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
          // Prefer off-main-thread Web Worker normalization with graceful main-thread fallback.
          // Isolate worker preprocessing try/catch from ONNX inference so real model errors are
          // never swallowed or re-run against a fallback path.
          let tensorData: Float32Array | null = null;
          if (workerRef.current) {
            try {
              const prepT0 = performance.now();
              tensorData = await preprocessViaWorker(extracted.rgba, YOLO_INPUT_SIZE);
              if (
                runEpochRef.current !== myEpoch ||
                diagnosticModeRef.current === 'video_only' ||
                mediaErrorRef.current ||
                Boolean(videoRef.current?.error)
              ) {
                return { detections: [], inferenceMs: 0 };
              }
              measuredNormalizeMs = performance.now() - prepT0;
            } catch {
              if (
                runEpochRef.current !== myEpoch ||
                diagnosticModeRef.current === 'video_only' ||
                mediaErrorRef.current ||
                Boolean(videoRef.current?.error)
              ) {
                return { detections: [], inferenceMs: 0 };
              }
              // Seamless fallback to reused-buffer main-thread preprocessing (extracted.rgba stays intact)
              tensorData = null;
              schedulerRef.current.setRuntimeBackends({ preprocessBackend: 'main_thread' });
            }
          }
          if (
            runEpochRef.current !== myEpoch ||
            diagnosticModeRef.current === 'video_only' ||
            mediaErrorRef.current ||
            Boolean(videoRef.current?.error)
          ) {
            return { detections: [], inferenceMs: 0 };
          }
          if (tensorData) {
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
      // Ignore stale in-flight frame completely if operator switched to Smooth Video mode, stopped, or video errored
      if (
        runEpochRef.current !== myEpoch ||
        (diagnosticModeRef.current as string) === 'video_only' ||
        mediaErrorRef.current ||
        Boolean(videoRef.current?.error)
      ) {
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
      // Fresh accepted frame arrived — clear retained-observation flag and publish new measuredAtIso.
      setHasRetainedObservation(false);
      setRetainedObservationReason(null);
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
    ensureScratchCanvas,
    flushPerfMetrics,
    network.intersections,
    onRecordCvTelemetry,
    onSnapshotUpdate,
    preprocessViaWorker,
    recordRecommendationFromSnapshot,
    recordSessionError,
  ]);

  const runDecoupledInferenceTask = useCallback(() => {
    if (
      diagnosticModeRef.current === 'video_only' ||
      mediaErrorRef.current ||
      isRecoveringDecoderRef.current ||
      Boolean(videoRef.current?.error) ||
      !isProcessingRef.current ||
      busyFrameRef.current ||
      processingLoopRef.current !== null
    ) {
      return;
    }
    const scheduledEpoch = runEpochRef.current;
    // Yield to a macrotask so rVFC / frame presentation finishes cleanly BEFORE canvas getImageData()
    processingLoopRef.current = window.setTimeout(() => {
      processingLoopRef.current = null;
      if (
        runEpochRef.current !== scheduledEpoch ||
        diagnosticModeRef.current === 'video_only' ||
        mediaErrorRef.current ||
        isRecoveringDecoderRef.current ||
        Boolean(videoRef.current?.error) ||
        !isProcessingRef.current ||
        busyFrameRef.current
      ) {
        return;
      }
      void processSingleCurrentFrame()
        .then(() => {
          if (
            runEpochRef.current !== scheduledEpoch ||
            !isProcessingRef.current ||
            diagnosticModeRef.current === 'video_only' ||
            mediaErrorRef.current ||
            isRecoveringDecoderRef.current ||
            Boolean(videoRef.current?.error)
          ) {
            return;
          }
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
          if (runEpochRef.current !== scheduledEpoch) return;
          // If the underlying video decoder errored on this frame, keep the dedicated recovery notice intact
          if (mediaErrorRef.current || isRecoveringDecoderRef.current || Boolean(videoRef.current?.error)) {
            stopProcessingLoop();
            return;
          }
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
        qualityTimerRef.current = null;
      }
      if (diagnosticModeRef.current === 'video_only') return;
      sampleVideoPlaybackQuality(video);
      // Single throttled 500ms (2 Hz) sampler — skips work when paused or in Smooth Video mode,
      // and avoids scheduling an extra rAF setState render per tick.
      qualityTimerRef.current = window.setInterval(() => {
        if (
          diagnosticModeRef.current === 'video_only' ||
          (!isProcessingRef.current && !isDiagnosticPlayRef.current) ||
          video.paused
        ) {
          return;
        }
        sampleVideoPlaybackQuality(video);
        if (Number.isFinite(video.currentTime)) {
          setCurrentTimeSec(video.currentTime);
        }
        flushPerfMetrics(true);
      }, 500);
    },
    [flushPerfMetrics, sampleVideoPlaybackQuality],
  );

  const startPlaybackMonitors = useCallback(() => {
    if (
      diagnosticModeRef.current === 'video_only' ||
      mediaErrorRef.current ||
      isRecoveringDecoderRef.current
    ) {
      return;
    }
    const video = videoRef.current as (HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number, meta?: { mediaTime?: number }) => void) => number;
      cancelVideoFrameCallback?: (id: number) => void;
    }) | null;
    if (!video || video.error) return;

    // Guarantee zero duplicate rVFC/rAF callbacks before arming fresh monitors.
    if (rvfcHandleRef.current !== null && video.cancelVideoFrameCallback) {
      try {
        video.cancelVideoFrameCallback(rvfcHandleRef.current);
      } catch {
        // ignore detached handle
      }
      rvfcHandleRef.current = null;
    }
    if (playbackRafRef.current !== null) {
      window.cancelAnimationFrame(playbackRafRef.current);
      playbackRafRef.current = null;
    }

    const monitorEpoch = runEpochRef.current;
    startQualitySampler(video);

    // Native video frame observer: requestVideoFrameCallback where supported, rAF fallback otherwise
    if (typeof video.requestVideoFrameCallback === 'function') {
      schedulerRef.current.setRuntimeBackends({ captureApi: 'rvfc' });
      const onVideoFrame = (now: number, meta?: { mediaTime?: number }) => {
        rvfcHandleRef.current = null;
        if (
          runEpochRef.current !== monitorEpoch ||
          !isProcessingRef.current ||
          diagnosticModeRef.current === 'video_only' ||
          mediaErrorRef.current ||
          isRecoveringDecoderRef.current ||
          video.error
        ) {
          return;
        }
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
        if (runEpochRef.current === monitorEpoch && isProcessingRef.current && !mediaErrorRef.current && !video.error) {
          rvfcHandleRef.current = video.requestVideoFrameCallback!(onVideoFrame);
        }
      };
      rvfcHandleRef.current = video.requestVideoFrameCallback(onVideoFrame);
    } else {
      schedulerRef.current.setRuntimeBackends({ captureApi: 'raf' });
      let lastObservedTime = -1;
      const onPlaybackRaf = (now: number) => {
        playbackRafRef.current = null;
        if (
          runEpochRef.current !== monitorEpoch ||
          !isProcessingRef.current ||
          diagnosticModeRef.current === 'video_only' ||
          mediaErrorRef.current ||
          isRecoveringDecoderRef.current ||
          video.error
        ) {
          return;
        }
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
        if (runEpochRef.current === monitorEpoch && isProcessingRef.current && !mediaErrorRef.current && !video.error) {
          playbackRafRef.current = window.requestAnimationFrame(onPlaybackRaf);
        }
      };
      playbackRafRef.current = window.requestAnimationFrame(onPlaybackRaf);
    }
  }, [runDecoupledInferenceTask, startQualitySampler, stopProcessingLoop]);

  /**
   * Single canonical decoder recovery routine used by Reload Video, Switch to Smooth Video
   * (when recovering from MEDIA_ERR_DECODE), and retry paths.
   * Remounts the <video> decoder cleanly and recreates a fresh object URL from the retained File
   * without corrupting the original File, clearing accepted session telemetry, or refreshing freshness.
   */
  const recoverVideoDecoder = useCallback(
    (targetMode: 'keep' | 'video_only', reasonLabel: string) => {
      cancelAllActiveLoops();
      if (targetMode === 'video_only') {
        diagnosticModeRef.current = 'video_only';
        setDiagnosticMode('video_only');
      }
      if (processingStartedAtMsRef.current !== null) {
        accumulatedProcessingMsRef.current += Date.now() - processingStartedAtMsRef.current;
        processingStartedAtMsRef.current = null;
      }
      const canvas = overlayCanvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        ctx?.clearRect(0, 0, canvas.width, canvas.height);
      }

      // Preserve prior accepted counts explicitly as retained observations (never reset or refresh measuredAtIso).
      if (telemetryRef.current) {
        setHasRetainedObservation(true);
        setRetainedObservationReason(
          'Retained prior observations during decoder recovery — counts update only after new decoded frames.',
        );
      }

      mediaErrorRef.current = false;
      isRecoveringDecoderRef.current = true;
      decoderRecoveryRef.current = transitionDecoderOnReloadStart(decoderRecoveryRef.current);
      const nextStageKey = decoderRecoveryRef.current.stageKey;
      setIsRecoveringDecoder(true);
      setVideoError(null);
      setIsDecodeError(false);
      setProcessingError(null);
      setCurrentTimeSec(0);
      setCameraConnStatus('connecting');
      setProcessingStatus('validating');
      setVideoStageKey(nextStageKey);

      const retainedFile = selectedFileRef.current;
      const prevUrl = videoUrl;
      if (retainedFile) {
        const freshUrl = URL.createObjectURL(retainedFile);
        activeBlobUrlsRef.current.add(freshUrl);
        setVideoUrl(freshUrl);
        scheduleBlobUrlRevoke(prevUrl, `Superseded blob URL after decoder recovery (${reasonLabel})`);
      }

      recordMediaDiagEvent(
        'decoder:recover',
        `${reasonLabel} -> stage #${nextStageKey}, attempt #${decoderRecoveryRef.current.recoveryAttempts}, retainedFile=${Boolean(retainedFile)}`,
      );
      flushPerfMetrics(true);
    },
    [cancelAllActiveLoops, flushPerfMetrics, recordMediaDiagEvent, scheduleBlobUrlRevoke, videoUrl],
  );

  const handleReloadVideo = useCallback(() => {
    if (!videoUrl && !selectedFileRef.current) {
      setProcessingStatus('idle');
      return;
    }
    recoverVideoDecoder('keep', 'Reload Video');
  }, [recoverVideoDecoder, videoUrl]);

  const handleEnterSmoothPresentationMode = useCallback(() => {
    const video = videoRef.current;
    const needsDecoderReset = Boolean(
      mediaErrorRef.current || isRecoveringDecoderRef.current || video?.error || decoderRecoveryRef.current.hasError,
    );
    if (needsDecoderReset && (videoUrl || selectedFileRef.current)) {
      recoverVideoDecoder('video_only', 'Switch to Smooth Video');
      return;
    }
    // Normal smooth switch without error: stop ALL AI inference, worker promises, timers, rAF, and rVFC while preserving <video> & currentTime
    diagnosticModeRef.current = 'video_only';
    cancelAllActiveLoops();
    const canvas = overlayCanvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
    if (processingStartedAtMsRef.current !== null) {
      accumulatedProcessingMsRef.current += Date.now() - processingStartedAtMsRef.current;
      processingStartedAtMsRef.current = null;
    }
    setProcessingError(null);
    setDiagnosticMode('video_only');
    setProcessingStatus((prev) => (prev === 'processing' || prev === 'error' ? (telemetryRef.current ? 'paused' : 'ready') : prev));
  }, [cancelAllActiveLoops, recoverVideoDecoder, videoUrl]);

  const waitForVideoFrameReady = async (video: HTMLVideoElement, timeoutMs = 2500) => {
    return waitForDecodedVideoFrame(video, { timeoutMs });
  };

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
    if (mediaErrorRef.current || video.error) {
      recoverVideoDecoder('keep', 'Diagnostic Playback Recovery');
      return;
    }
    stopProcessingLoop();
    diagnosticModeRef.current = mode;
    setDiagnosticMode(mode);
    setProcessingError(null);
    schedulerRef.current.reset({ keepModelInitMs: true });
    if (video.ended || processingStatus === 'completed') {
      try {
        video.currentTime = 0;
      } catch {
        // ignore seek error before metadata ready
      }
    }
    const startEpoch = runEpochRef.current;
    try {
      const readyCheck = await waitForVideoFrameReady(video);
      if (runEpochRef.current !== startEpoch || mediaErrorRef.current || video.error) return;
      if (!readyCheck.ready) {
        setProcessingError(
          readyCheck.reason === 'error'
            ? 'Video decoder reported an error before playback could start. Use Reload Video or Switch to Smooth Video.'
            : 'Video frames are not decoded yet. Wait for the clip to finish loading or click Reload Video.',
        );
        return;
      }
      await video.play();
      if (runEpochRef.current !== startEpoch || mediaErrorRef.current || video.error) {
        video.pause();
        return;
      }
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

  const handleToggleProcessing = async () => {
    const video = videoRef.current;
    const currentMeta = videoMetaRef.current;
    if (!video || !currentMeta || currentMeta.width <= 0 || (!videoUrl && !selectedFileRef.current)) {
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

    // Do not start inference against an errored decoder — rebuild cleanly and wait for decoded frames.
    if (mediaErrorRef.current || video.error) {
      recoverVideoDecoder('keep', 'AI Detection Resume Recovery');
      return;
    }

    // Update ref synchronously so startPlaybackMonitors() and runDecoupledInferenceTask() see 'yolo' immediately.
    diagnosticModeRef.current = 'yolo';
    setDiagnosticMode('yolo');
    setProcessingError(null);
    if (video.ended || processingStatus === 'completed') {
      try {
        video.currentTime = 0;
      } catch {
        // ignore seek error if not ready
      }
      processorRef.current.reset();
      schedulerRef.current.reset({ keepModelInitMs: true });
      telemetryRef.current = null;
      setTelemetry(null);
      setHasRetainedObservation(false);
      setRetainedObservationReason(null);
    }

    const startEpoch = runEpochRef.current;
    try {
      const readyCheck = await waitForVideoFrameReady(video);
      if (runEpochRef.current !== startEpoch || diagnosticModeRef.current !== 'yolo') return;
      if (!readyCheck.ready || mediaErrorRef.current || video.error) {
        setProcessingError(
          readyCheck.reason === 'error' || mediaErrorRef.current || video.error
            ? 'Video decoder error is active. Click Reload Video or Switch to Smooth Video before resuming detection.'
            : 'Video frame is not ready yet. Wait for loading to complete or click Reload Video.',
        );
        return;
      }
      await video.play();
      if (
        runEpochRef.current !== startEpoch ||
        diagnosticModeRef.current !== 'yolo' ||
        mediaErrorRef.current ||
        isRecoveringDecoderRef.current ||
        video.error
      ) {
        if (!video.paused) video.pause();
        return;
      }
      isProcessingRef.current = true;
      processingStartedAtMsRef.current = Date.now();
      schedulerRef.current.setActive(true);
      setProcessingStatus('processing');
      flushPerfMetrics(true);
      // Never block HTML5 video playback waiting for the first YOLO inference frame
      startPlaybackMonitors();
      runDecoupledInferenceTask();
    } catch (err) {
      if (mediaErrorRef.current || video.error) {
        stopProcessingLoop();
        return;
      }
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
    if (
      !video ||
      !currentMeta ||
      currentMeta.width <= 0 ||
      modelState.status !== 'ready' ||
      mediaErrorRef.current ||
      isRecoveringDecoderRef.current ||
      video.error
    ) {
      return;
    }
    stopProcessingLoop();
    diagnosticModeRef.current = 'yolo';
    setDiagnosticMode('yolo');
    setProcessingError(null);
    const stepEpoch = runEpochRef.current;
    const stepSec = Math.min(currentMeta.durationSeconds, video.currentTime + 1 / Math.max(1, targetFps));
    try {
      video.currentTime = stepSec;
    } catch {
      return;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const cleanup = () => {
        video.removeEventListener('seeked', onDone);
        video.removeEventListener('error', onDone);
        window.clearTimeout(timerId);
      };
      const onDone = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const timerId = window.setTimeout(onDone, 500);
      video.addEventListener('seeked', onDone, { once: true });
      video.addEventListener('error', onDone, { once: true });
    });
    if (runEpochRef.current !== stepEpoch || mediaErrorRef.current || video.error) return;
    try {
      const readyCheck = await waitForVideoFrameReady(video);
      if (!readyCheck.ready || runEpochRef.current !== stepEpoch || mediaErrorRef.current || video.error) {
        return;
      }
      await processSingleCurrentFrame();
      setProcessingStatus(video.ended ? 'completed' : 'paused');
    } catch (err) {
      if (mediaErrorRef.current || video.error) return;
      const msg = err instanceof Error ? err.message : 'Single-frame inference failed.';
      setProcessingError(msg);
      setProcessingStatus('error');
      void notifyCameraFailure('inference_error', msg);
    }
  };

  const handleResetAnalysis = () => {
    stopProcessingLoop();
    const hadDecoderErr = Boolean(
      mediaErrorRef.current || isRecoveringDecoderRef.current || videoRef.current?.error,
    );
    processorRef.current.reset();
    incidentAnalyzerRef.current.reset();
    schedulerRef.current.reset({ keepModelInitMs: true });
    telemetryRef.current = null;
    setTelemetry(null);
    setHasRetainedObservation(false);
    setRetainedObservationReason(null);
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
    setCurrentTimeSec(0);

    if (hadDecoderErr && (videoUrl || selectedFileRef.current)) {
      recoverVideoDecoder('keep', 'Reset Analysis Recovery');
      return;
    }

    mediaErrorRef.current = false;
    setVideoError(null);
    setIsDecodeError(false);
    if (videoRef.current && videoRef.current.readyState >= 1) {
      try {
        videoRef.current.currentTime = 0;
      } catch {
        // Ignore seek errors before metadata reloads
      }
    }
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

  // Skip recomputing heavy 4-way junction & pipeline diagnostics on 1 Hz WebSocket ticks
  // when Advanced Settings is collapsed (keeps Smooth Video main thread completely quiet).
  const currentAggregates = useMemo(
    () => (advancedOpen ? processorRef.current.getAggregateStats() : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [advancedOpen, telemetry],
  );
  const currentFourWayIntel = useMemo(() => {
    if (!advancedOpen || !snapshot) return null;
    return buildFourWayJunctionIntelligence({
      network,
      snapshot,
      intersectionId: targetIntersectionId,
      customApproachNames: approachNames,
      cvDirectionClassCounts: telemetry?.directionClassCounts,
    });
  }, [advancedOpen, approachNames, network, snapshot, targetIntersectionId, telemetry?.directionClassCounts]);

  const pipelineStages = useMemo(() => {
    if (!advancedOpen) return [];
    return computePipelineStages({
      videoMeta,
      videoError,
      modelStatus: modelState.status,
      modelError: modelState.status === 'error' ? modelState.error : null,
      processingStatus,
      processingError,
      telemetry,
      totalDetections: currentAggregates?.totalDetections ?? 0,
      lastFrameAtIso,
      telemetrySyncState,
      lastTelemetrySeq,
      lastTelemetryAtIso,
      lastTelemetryMessage,
      lastTelemetryError,
      fourWayIntel: currentFourWayIntel,
    });
  }, [
    advancedOpen,
    currentAggregates?.totalDetections,
    currentFourWayIntel,
    lastFrameAtIso,
    lastTelemetryAtIso,
    lastTelemetryError,
    lastTelemetryMessage,
    lastTelemetrySeq,
    modelState,
    processingError,
    processingStatus,
    telemetry,
    telemetrySyncState,
    videoError,
    videoMeta,
  ]);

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
      fourWayIntel:
        currentFourWayIntel ??
        (snapshot
          ? buildFourWayJunctionIntelligence({
              network,
              snapshot,
              intersectionId: targetIntersectionId,
              customApproachNames: approachNames,
              cvDirectionClassCounts: telemetry?.directionClassCounts,
            })
          : null),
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

  const canExportReport = Boolean(videoMeta || telemetry || recommendationHistory.length > 0);
  const activeVehicleCount = telemetry?.activeTracks.filter((t) => t.missedFrames === 0).length ?? 0;
  const carsAndAutosCount = telemetry?.classCounts.car ?? 0;
  const twoWheelersCount =
    (telemetry?.classCounts.motorcycle ?? 0) + (telemetry?.classCounts.bicycle ?? 0);
  const busesCount = telemetry?.classCounts.bus ?? 0;
  const trucksCount = telemetry?.classCounts.truck ?? 0;
  const simpleSourceLabel =
    activeSourceKind === 'browser_webcam'
      ? 'Browser Webcam'
      : videoUrl
        ? 'Uploaded Video'
        : 'Simulation';
  const summaryStatusTone: 'good' | 'critical' | 'warning' | 'info' | 'neutral' =
    processingStatus === 'processing'
      ? 'good'
      : processingStatus === 'error' || modelState.status === 'error'
        ? 'critical'
        : modelState.status === 'loading'
          ? 'warning'
          : processingStatus === 'ready' ||
              processingStatus === 'completed' ||
              modelState.status === 'ready'
            ? 'info'
            : 'neutral';
  const summaryStatusLabel =
    processingStatus === 'processing'
      ? 'Detection Running'
      : processingStatus === 'paused'
        ? 'Paused'
        : processingStatus === 'completed'
          ? 'Completed'
          : processingStatus === 'error'
            ? 'Error'
            : modelState.status === 'error'
              ? 'Model Error'
              : modelState.status === 'loading'
                ? `Loading Model ${modelState.progressPct}%`
                : modelState.status === 'ready'
                  ? 'Model Ready'
                  : videoUrl
                    ? 'Ready'
                    : 'Awaiting Video';
  const handlePrimaryPlayPause = () => {
    if (diagnosticMode === 'video_only') {
      const video = videoRef.current;
      if (!video || (!videoUrl && !selectedFileRef.current)) return;
      if (mediaErrorRef.current || video.error) {
        recoverVideoDecoder('video_only', 'Play/Pause Recovery');
        return;
      }
      if (isRecoveringDecoderRef.current) return;
      if (video.paused || video.ended) {
        if (video.ended) {
          try {
            video.currentTime = 0;
          } catch {
            // ignore seek error before metadata ready
          }
        }
        void video.play().catch((err) => {
          if (mediaErrorRef.current || video.error) return;
          setVideoError(err instanceof Error ? err.message : 'Unable to start video playback.');
        });
      } else {
        programmaticPauseRef.current = 'primaryPlayPauseButton';
        video.pause();
        window.setTimeout(() => {
          if (programmaticPauseRef.current === 'primaryPlayPauseButton') {
            programmaticPauseRef.current = null;
          }
        }, 120);
      }
      return;
    }
    void handleToggleProcessing();
  };

  const presentationProfileId =
    modelState.status === 'ready'
      ? (modelState.info.profileId ?? selectedModelProfile)
      : selectedModelProfile;

  const demoSessionIdRef = useRef<string>(createDemoSessionId('demo-cam'));
  const lastVideoKeyRef = useRef<string | null>(null);
  const currentVideoKey = videoUrl ? `${videoMeta?.fileName ?? 'video'}:${videoUrl}` : activeSourceKind === 'browser_webcam' ? 'browser_webcam' : null;
  if (currentVideoKey && currentVideoKey !== lastVideoKeyRef.current) {
    lastVideoKeyRef.current = currentVideoKey;
    demoSessionIdRef.current = createDemoSessionId('demo-cam');
  }

  useEffect(() => {
    if (!onPresentationContextChange) return;
    // Never wipe an existing accepted session when CameraIntelligencePage remounts empty
    if (!telemetry && !videoUrl && activeSourceKind !== 'browser_webcam') return;
    onPresentationContextChange({
      videoFileName: videoMeta?.fileName ?? null,
      videoReady: Boolean(videoUrl || activeSourceKind === 'browser_webcam'),
      activeSourceKind:
        activeSourceKind === 'browser_webcam'
          ? 'browser_webcam'
          : videoUrl
            ? 'uploaded_video'
            : 'none',
      activeProfileId: presentationProfileId,
      modelReady: modelState.status === 'ready',
      confidenceThreshold,
      processingStatus,
      calibrated: calibrationEval.valid,
      calibrationReason: calibrationEval.reason,
      targetIntersectionId,
      targetApproachDirection,
      telemetrySyncState,
      lastTelemetryMessage,
      telemetry,
    });
  }, [
    activeSourceKind,
    calibrationEval.reason,
    calibrationEval.valid,
    confidenceThreshold,
    lastTelemetryMessage,
    modelState.status,
    onPresentationContextChange,
    presentationProfileId,
    processingStatus,
    targetApproachDirection,
    targetIntersectionId,
    telemetry,
    telemetrySyncState,
    videoMeta?.fileName,
    videoUrl,
  ]);

  // Publish accepted CV observations into the single canonical shared state.
  // Never emits empty/null resets on remount so accepted observations survive route changes.
  useEffect(() => {
    if (!onSharedObservationChange || !telemetry) return;
    const activeTrackedCount = telemetry.activeTracks.filter((t) => t.missedFrames === 0).length;
    onSharedObservationChange({
      sessionId: demoSessionIdRef.current,
      intersectionId: targetIntersectionId,
      approachDirection: targetApproachDirection,
      videoSourceKind:
        activeSourceKind === 'browser_webcam'
          ? 'browser_webcam'
          : videoUrl
            ? 'uploaded_video'
            : 'none',
      videoFileName: videoMeta?.fileName ?? null,
      activeProfileId: presentationProfileId,
      modelReady: modelState.status === 'ready',
      confidenceThreshold,
      processingStatus,
      measuredAtIso: telemetry.measuredAtIso,
      vehicleClassCounts: { ...telemetry.classCounts },
      directionCounts: { ...telemetry.directionCounts },
      activeTrackedVehicleCount: activeTrackedCount,
      rawDetectionCount: telemetry.detections.length,
      totalCrossings: telemetry.totalCrossings,
      estimatedQueueCount: telemetry.estimatedQueueCount,
      calibrated: calibrationEval.valid,
      calibrationReason: calibrationEval.reason,
      calibratedAvgSpeedKmh: calibrationEval.valid ? telemetry.calibratedAvgSpeedKmh : null,
      estimatedQueueLengthMeters: computeQueueMetersIfCalibrated(
        telemetry.estimatedQueueCount,
        calibrationEval.valid,
      ),
      meanConfidence: telemetry.meanConfidence,
      congestionLevel: telemetry.congestionLevel,
      flowVehPerHr: telemetry.flowVehPerHr,
      telemetrySyncState,
      lastTelemetryMessage,
    });
  }, [
    activeSourceKind,
    calibrationEval.reason,
    calibrationEval.valid,
    confidenceThreshold,
    lastTelemetryMessage,
    modelState.status,
    onSharedObservationChange,
    presentationProfileId,
    processingStatus,
    targetApproachDirection,
    targetIntersectionId,
    telemetry,
    telemetrySyncState,
    videoMeta?.fileName,
    videoUrl,
  ]);

  return (
    <div className="space-y-5">
      {onReturnToPresentation && (
        <div
          role="region"
          aria-label="Presentation Mode navigation"
          className="rounded-lg border border-[#001428]/20 bg-[#FFFFFF] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 shadow-xs"
        >
          <div className="text-xs text-[#0F2942]">
            <span className="font-semibold text-[#001428]">Presentation Mode · Live Video Stage:</span>{' '}
            Upload or play a traffic video here. Observed counts sync into Stages 1–4 when you return.
          </div>
          <button
            type="button"
            onClick={onReturnToPresentation}
            className="inline-flex items-center gap-1.5 rounded border border-[#001428] bg-[#001428] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0F2942] transition-colors shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Return to Presentation Mode</span>
          </button>
        </div>
      )}
      <PageHeader
        meta={
          <>
            <span>Edge Vision</span>
            <span aria-hidden="true">·</span>
            <span>On-Device Video Analysis</span>
          </>
        }
        title="Camera Intelligence"
        description="Upload a traffic video, press Play, and monitor live vehicle counts and congestion status."
        badges={
          <ProvenanceChip
            kind={activeSourceKind === 'simulation_only' ? 'SIMULATED' : 'CAMERA'}
            labelOverride={simpleSourceLabel}
          />
        }
        actions={
          <div className="relative" ref={exportMenuRef}>
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={exportMenuOpen}
              onClick={() => setExportMenuOpen((prev) => !prev)}
              className={BUTTON_SECONDARY}
            >
              <MoreHorizontal className="w-4 h-4 text-[var(--uf-text-secondary)]" />
              <span>More / Export</span>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--uf-text-muted)]" />
            </button>
            {exportMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 mt-1.5 w-48 rounded-lg border border-[var(--uf-border)] bg-[var(--uf-surface)] shadow-lg py-1 z-30 text-xs"
              >
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canExportReport}
                  onClick={() => {
                    setExportMenuOpen(false);
                    handleDownloadDemoReport('json');
                  }}
                  className="w-full px-3 py-2 flex items-center gap-2 text-left text-[var(--uf-text-primary)] hover:bg-[var(--uf-bg)] disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Download className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
                  <span>Export JSON</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canExportReport}
                  onClick={() => {
                    setExportMenuOpen(false);
                    handleDownloadDemoReport('txt');
                  }}
                  className="w-full px-3 py-2 flex items-center gap-2 text-left text-[var(--uf-text-primary)] hover:bg-[var(--uf-bg)] disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <FileText className="w-3.5 h-3.5 text-[var(--uf-good-fg)]" />
                  <span>Export TXT</span>
                </button>
              </div>
            )}
          </div>
        }
      />

      {/* Concise Honest Disclaimer */}
      <NoticeBanner tone="warning">
        Demo / Uploaded Video — Live municipal CCTV not connected.
      </NoticeBanner>

      {/* PRIMARY VIEW: Clean 2-Column Layout (~70% Video Stage / ~30% Live Summary Card) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* LEFT / MAIN (~70%): Video Detection Stage ONLY + clean control bar underneath */}
        <div className="xl:col-span-8 min-w-0">
          <SectionCard>
            {videoError && (
              <NoticeBanner tone="error">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <span>{videoError}</span>
                  {isDecodeError && (videoUrl || selectedFileRef.current) && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleReloadVideo}
                        className={BUTTON_SECONDARY}
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Reload Video</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleEnterSmoothPresentationMode}
                        className={BUTTON_SECONDARY}
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>Switch to Smooth Video</span>
                      </button>
                    </div>
                  )}
                </div>
              </NoticeBanner>
            )}
            {isRecoveringDecoder && !videoError && (
              <NoticeBanner tone="info">
                Rebuilding video decoder from your uploaded file... Waiting for a valid decoded frame before resuming playback or detection.
              </NoticeBanner>
            )}
            {processingError && <NoticeBanner tone="warning">{processingError}</NoticeBanner>}

            <div
              className={`relative rounded-lg border border-[var(--uf-border)] bg-black min-h-[360px] lg:min-h-[430px] flex items-center justify-center ${
                diagnosticMode === 'video_only' ? '' : 'overflow-hidden'
              }`}
            >
              {videoUrl || activeSourceKind === 'browser_webcam' ? (
                <PersistentVideoStage
                  key={videoStageKey}
                  videoUrl={videoUrl}
                  isSmoothMode={diagnosticMode === 'video_only'}
                  videoRef={videoRef}
                  overlayCanvasRef={overlayCanvasRef}
                  onLoadedMetadata={stableOnLoadedMetadata}
                  onLoadedData={stableOnLoadedData}
                  onError={stableOnVideoError}
                  onEnded={stableOnVideoEnded}
                  onStageLifecycle={stableOnStageLifecycle}
                />
              ) : (
                <div className="p-10 text-center space-y-3 max-w-md">
                  <Video className="w-10 h-10 text-[var(--uf-text-muted)] mx-auto" />
                  <div className="text-base font-semibold text-[var(--uf-text-primary)]">
                    No Traffic Video Loaded
                  </div>
                  <p className="text-sm text-[var(--uf-text-secondary)]">
                    Click <strong>Upload Traffic Video</strong> below to begin playback or run live vehicle detection.
                  </p>
                </div>
              )}
            </div>

            {/* Clean Control Bar directly beneath the Video Stage */}
            <div className="pt-3 border-t border-[var(--uf-border)] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <label className={`${BUTTON_PRIMARY} cursor-pointer min-h-[40px] px-4 text-sm`}>
                  <Upload className="w-4 h-4 shrink-0" />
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

                <button
                  type="button"
                  disabled={!videoUrl}
                  onClick={handlePrimaryPlayPause}
                  className={`${BUTTON_SECONDARY} min-h-[40px] px-3.5 text-sm`}
                >
                  {diagnosticMode !== 'video_only' && processingStatus === 'processing' ? (
                    <>
                      <Pause className="w-4 h-4 shrink-0" />
                      <span>Pause</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-4 h-4 shrink-0" />
                      <span>
                        {diagnosticMode === 'video_only'
                          ? 'Play / Pause'
                          : processingStatus === 'paused'
                            ? 'Resume'
                            : 'Play'}
                      </span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={!videoUrl}
                  onClick={handleResetAnalysis}
                  className={`${BUTTON_SECONDARY} min-h-[40px] px-3.5 text-sm`}
                >
                  <RotateCcw className="w-4 h-4 shrink-0" />
                  <span>Reset</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <StatusBadge tone={activeSourceKind === 'browser_webcam' ? 'info' : videoUrl ? 'good' : 'neutral'}>
                  {simpleSourceLabel}
                </StatusBadge>

                <div
                  role="group"
                  aria-label="Video playback mode"
                  className="inline-flex rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg)] p-0.5"
                >
                  <button
                    type="button"
                    aria-pressed={diagnosticMode === 'video_only'}
                    onClick={() => handleEnterSmoothPresentationMode()}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      diagnosticMode === 'video_only'
                        ? 'bg-[var(--uf-primary)] text-white'
                        : 'text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)]'
                    }`}
                  >
                    Smooth Video
                  </button>
                  <button
                    type="button"
                    aria-pressed={diagnosticMode === 'yolo'}
                    onClick={() => {
                      if (modelState.status === 'loading') return;
                      if (modelState.status !== 'ready') {
                        if (!autoLoadAttemptedRef.current) {
                          autoLoadAttemptedRef.current = true;
                          void handleLoadPretrainedModel().then((loaded) => {
                            if (loaded) {
                              diagnosticModeRef.current = 'yolo';
                              setDiagnosticMode('yolo');
                              const meta = videoMetaRef.current;
                              if (!isProcessingRef.current && meta && meta.width > 0) {
                                drawOverlay(meta.width, meta.height, telemetryRef.current, linesRef.current);
                              }
                            }
                          });
                        } else {
                          setAdvancedOpen(true);
                        }
                        return;
                      }
                      diagnosticModeRef.current = 'yolo';
                      setDiagnosticMode('yolo');
                      if (!isProcessingRef.current && videoMeta && videoMeta.width > 0) {
                        drawOverlay(videoMeta.width, videoMeta.height, telemetryRef.current, countingLines);
                      }
                    }}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      diagnosticMode === 'yolo'
                        ? 'bg-[var(--uf-primary)] text-white'
                        : 'text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)]'
                    }`}
                  >
                    AI Detection
                  </button>
                </div>
              </div>
            </div>

            {videoMeta && videoMeta.width > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--uf-text-secondary)]">
                <span className="truncate font-medium text-[var(--uf-text-primary)]">
                  {videoMeta.fileName}
                </span>
                <span className="font-mono tabular-nums text-[var(--uf-text-muted)]">
                  {videoMeta.width}×{videoMeta.height} · {videoMeta.durationSeconds}s
                </span>
              </div>
            )}
          </SectionCard>
        </div>

        {/* RIGHT (~30%): High-Contrast Live Summary Card */}
        <div className="xl:col-span-4 min-w-0">
          <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-surface)] shadow-sm p-5 space-y-5">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--uf-border)] pb-3">
              <h2 className="text-base font-semibold text-[var(--uf-text-primary)]">
                Live Summary
              </h2>
              <StatusBadge tone={hasRetainedObservation ? 'warning' : summaryStatusTone}>
                {hasRetainedObservation ? 'Retained' : summaryStatusLabel}
              </StatusBadge>
            </div>

            {hasRetainedObservation && telemetry && (
              <NoticeBanner tone="warning">
                {retainedObservationReason ??
                  'Retained observations from before decoder interruption — NOT newly processed.'}
              </NoticeBanner>
            )}

            <div className="rounded-lg bg-[var(--uf-primary)] text-white p-4">
              <div className="text-xs font-medium text-white/75 uppercase tracking-wide">
                {hasRetainedObservation ? 'Retained Vehicles Counted' : 'Total Vehicles Counted'}
              </div>
              <div className="mt-1 text-4xl font-bold font-mono tabular-nums leading-none">
                {telemetry?.totalCrossings ?? 0}
              </div>
              <div className="mt-2 text-xs text-white/75">
                {hasRetainedObservation && telemetry
                  ? `Last valid frame at ${new Date(telemetry.measuredAtIso).toLocaleTimeString()} · Resume after recovery for fresh counts`
                  : telemetry
                    ? `${activeVehicleCount} in current frame · Cumulative line crossings shown above`
                    : diagnosticMode === 'video_only' && videoUrl
                      ? 'Switch to AI Detection to count vehicles'
                      : 'Waiting for detection data'}
              </div>
              <div className="mt-1 text-[11px] text-white/60">
                Single camera/video view only — not citywide Bhopal coverage. Tracking IDs may reset after occlusions.
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {[
                { label: 'Cars / Autos', value: carsAndAutosCount },
                { label: 'Two-Wheelers', value: twoWheelersCount },
                { label: 'Buses', value: busesCount },
                { label: 'Trucks', value: trucksCount },
              ].map((item) => (
                <div
                  key={item.label}
                  className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg)] px-3 py-2.5"
                >
                  <div className="text-xs text-[var(--uf-text-secondary)]">{item.label}</div>
                  <div className="mt-0.5 text-xl font-semibold font-mono tabular-nums text-[var(--uf-text-primary)]">
                    {item.value}
                  </div>
                </div>
              ))}
            </div>

            {incidentAlerts.length > 0 && (
              <button
                type="button"
                onClick={handleOpenAlertsInAdvanced}
                className="w-full rounded-lg border border-[var(--uf-warning-border)] bg-[var(--uf-warning-bg)] px-3 py-2 flex items-center justify-between text-xs font-medium text-[var(--uf-warning-fg)] hover:opacity-90 transition-opacity"
              >
                <span className="inline-flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  <span>
                    {incidentAlerts.length} Alert{incidentAlerts.length === 1 ? '' : 's'}
                  </span>
                </span>
                <span className="underline">View</span>
              </button>
            )}

            {telemetry && (() => {
              const qBreakdown = computeCameraQueueBreakdown({
                tracks: telemetry.activeTracks,
                calibration: calibrationEval,
                source:
                  activeSourceKind === 'browser_webcam'
                    ? 'Local Camera Observation'
                    : 'Uploaded Video Observation',
              });
              const mappedRoads = mapCameraToRoadSegments({
                network,
                intersectionId: targetIntersectionId,
                approachDirection: targetApproachDirection,
              });
              const mappedNode = network.intersections.find((n) => n.id === targetIntersectionId);
              return (
                <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg)] p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2 font-medium text-[var(--uf-text-primary)]">
                    <span>Queue Breakdown (In Frame)</span>
                    <span className="text-[10px] text-[var(--uf-text-muted)]">
                      {qBreakdown.calibrationAvailable ? 'Calibrated' : 'Uncalibrated'}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 font-mono tabular-nums text-center">
                    <div className="rounded bg-[var(--uf-surface)] border border-[var(--uf-border)] py-1.5">
                      <div className="font-sans text-[10px] text-[var(--uf-text-muted)]">Moving</div>
                      <div className="font-semibold text-[var(--uf-text-primary)]">{qBreakdown.movingCount}</div>
                    </div>
                    <div className="rounded bg-[var(--uf-surface)] border border-[var(--uf-border)] py-1.5">
                      <div className="font-sans text-[10px] text-[var(--uf-text-muted)]">Stopped/Slow</div>
                      <div className="font-semibold text-[var(--uf-text-primary)]">{qBreakdown.stoppedOrSlowCount}</div>
                    </div>
                    <div className="rounded bg-[var(--uf-surface)] border border-[var(--uf-border)] py-1.5">
                      <div className="font-sans text-[10px] text-[var(--uf-text-muted)]">Queue Est.</div>
                      <div className="font-semibold text-[var(--uf-warning-fg)]">{qBreakdown.estimatedQueueVehicles}</div>
                    </div>
                  </div>
                  <div className="text-[11px] text-[var(--uf-text-secondary)]">
                    Queue length:{' '}
                    <strong className="font-mono text-[var(--uf-text-primary)]">
                      {qBreakdown.estimatedQueueLengthMeters !== null
                        ? `${qBreakdown.estimatedQueueLengthMeters} m`
                        : 'Unavailable'}
                    </strong>
                    {!qBreakdown.calibrationAvailable && ' — camera calibration required'}
                  </div>
                  <div className="pt-1.5 border-t border-[var(--uf-border)]/70 text-[11px] text-[var(--uf-text-secondary)]">
                    <span className="font-medium text-[var(--uf-text-primary)]">Mapped to:</span>{' '}
                    {mappedNode?.name ?? targetIntersectionId} ({targetApproachDirection} approach) ·{' '}
                    {mappedRoads.length > 0
                      ? mappedRoads.map((r) => r.name).join(', ')
                      : 'No matching road segment'}
                  </div>
                </div>
              );
            })()}

            <div className="space-y-2 pt-1 border-t border-[var(--uf-border)]">
              <button
                type="button"
                disabled={!telemetry || syncingTelemetry}
                onClick={() => void handlePushToIntersection()}
                className={`${BUTTON_PRIMARY} w-full min-h-[42px] text-sm`}
              >
                <Send className="w-4 h-4 shrink-0" />
                <span>{syncingTelemetry ? 'Sending...' : 'Send Counts to Traffic System'}</span>
              </button>

              {telemetryFeedback && (
                <NoticeBanner tone={telemetryFeedback.type === 'error' ? 'error' : 'info'}>
                  {telemetryFeedback.text}
                </NoticeBanner>
              )}

              {modelState.status !== 'ready' && (
                <div className="space-y-1.5">
                  {defaultModelMissing && (
                    <NoticeBanner tone="info">
                      Default model <span className="font-mono">{DEFAULT_BHOPAL_MODEL_URL}</span> is
                      not hosted yet. Open Advanced Settings below and click{' '}
                      <span className="font-semibold">Upload Local .onnx</span> to load your{' '}
                      <span className="font-mono">best.onnx</span> file.
                    </NoticeBanner>
                  )}
                  <button
                    type="button"
                    onClick={() => setAdvancedOpen(true)}
                    className="w-full text-center text-xs text-[var(--uf-text-secondary)] hover:text-[var(--uf-primary)] underline py-1"
                  >
                    {defaultModelMissing
                      ? 'Open Advanced Settings to Upload Local .onnx'
                      : 'Load AI model in Advanced Settings to enable vehicle counting'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* COLLAPSED PRESENTATION / RUN BRIEFING (MP Nagar Zone-II context, run notes & judge guide) */}
      <PresentationRunBriefing
        activeProfileId={
          modelState.status === 'ready'
            ? (modelState.info.profileId ?? selectedModelProfile)
            : selectedModelProfile
        }
        modelReady={modelState.status === 'ready'}
        videoFileName={videoMeta?.fileName ?? null}
        confidenceThreshold={confidenceThreshold}
        calibrated={calibrationEval.valid}
        totalCrossings={telemetry?.totalCrossings ?? null}
        activeTrackCount={
          telemetry ? telemetry.activeTracks.filter((t) => t.missedFrames === 0).length : null
        }
        directionCounts={telemetry?.directionCounts ?? null}
        meanConfidence={telemetry?.meanConfidence ?? null}
        estimatedQueueCount={telemetry?.estimatedQueueCount ?? null}
        targetIntersectionName={
          network.intersections.find((n) => n.id === targetIntersectionId)?.name ??
          targetIntersectionId
        }
      />

      {/* COLLAPSED ADVANCED SETTINGS ACCORDION (all technical features preserved verbatim) */}
      <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-surface)] overflow-hidden">
        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
          className="w-full px-5 py-3.5 flex items-center justify-between gap-4 text-left hover:bg-[var(--uf-bg)] transition-colors"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Settings2 className="w-4 h-4 text-[var(--uf-accent-bright)] shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-semibold text-[var(--uf-text-primary)]">
                Advanced Settings
              </div>
              <div className="text-xs text-[var(--uf-text-secondary)] truncate">
                AI model &amp; profiles (incl. Bhopal 5-class), webcam, calibration, diagnostics, tracks, alerts &amp; analytics
              </div>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--uf-text-secondary)] shrink-0">
            <span>{advancedOpen ? 'Hide' : 'Show'}</span>
            {advancedOpen ? (
              <ChevronUp className="w-4 h-4" />
            ) : (
              <ChevronDown className="w-4 h-4" />
            )}
          </span>
        </button>

        {advancedOpen && (
          <div className="border-t border-[var(--uf-border)] bg-[var(--uf-bg)]/40 p-5 space-y-5">
            {/* Observable 7-Stage End-to-End Pipeline Status Panel */}
            <CvPipelineStatusPanel
              stages={pipelineStages}
              autoStreamActive={autoStreamControl}
              dataSourceBadge={displaySourceBadge}
            />

            {/* Model Loader & Technical Playback / Overlay Controls */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
              {/* Model Loader */}
              <div className="xl:col-span-5">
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
                        : selectedModelProfile === 'bhopal_5class'
                          ? `Default: ${DEFAULT_BHOPAL_MODEL_URL} or upload local .onnx.`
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
                          ? 'Reload Model'
                          : modelState.status === 'loading'
                            ? `Loading ${modelState.progressPct}%`
                            : selectedModelProfile === 'bhopal_5class'
                              ? 'Load Bhopal 5-Class Model'
                              : selectedModelProfile === 'coco80_yolov8n'
                                ? 'Load YOLOv8n (12.2 MB)'
                                : 'Upload Local .onnx Below'}
                      </span>
                    </button>
                    {defaultModelMissing && modelState.status !== 'ready' && (
                      <NoticeBanner tone="info">
                        {selectedModelProfile === 'indian_traffic_custom' ? (
                          <span>
                            No bundled Indian-traffic weights are available. Use{' '}
                            <span className="font-semibold">Upload Local .onnx</span> below to load
                            your weights.
                          </span>
                        ) : (
                          <span>
                            <span className="font-mono">{DEFAULT_BHOPAL_MODEL_URL}</span> was not
                            found (404). Use{' '}
                            <span className="font-semibold">Upload Local .onnx</span> below to load
                            your <span className="font-mono">best.onnx</span> file, or switch to
                            COCO-80.
                          </span>
                        )}
                      </NoticeBanner>
                    )}
                    <label className="space-y-1 block text-[11px]">
                      <span className="text-[var(--uf-text-secondary)]">Model Class Profile</span>
                      <select
                        aria-label="ONNX Model Class Profile"
                        value={selectedModelProfile}
                        onChange={(e) => {
                          setSelectedModelProfile(e.target.value as ModelClassProfile['id']);
                          setDefaultModelMissing(false);
                        }}
                        className={SELECT_CLS}
                      >
                        <option value="bhopal_5class">
                          {MODEL_CLASS_PROFILES.bhopal_5class.name}
                        </option>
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
                      ) : selectedModelProfile === 'bhopal_5class' ? (
                        <p className="text-[10px] text-[var(--uf-warning-fg)]">
                          Auto-loads {DEFAULT_BHOPAL_MODEL_URL} when present, or upload your fine-tuned 5-class best.onnx (output [1, 9, 8400]: bicycle, bus, car, motorcycle, truck). Auto-rickshaws are grouped under car.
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
              </div>

              {/* Camera Target, Detection Controls & Overlay Options */}
              <div className="xl:col-span-7 space-y-4">
                <SectionCard
                  title="Detection & Overlay Controls"
                  subtitle="Intersection assignment, overlay toggles, confidence, sampling rate, and frame stepping."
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
                  <div className="space-y-3 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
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
                          onChange={(e) =>
                            setTargetApproachDirection(e.target.value as CardinalDirection)
                          }
                          className={SELECT_CLS}
                        >
                          <option value="N">North (N)</option>
                          <option value="S">South (S)</option>
                          <option value="E">East (E)</option>
                          <option value="W">West (W)</option>
                        </select>
                      </label>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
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
                      <div className="text-[11px] text-[var(--uf-text-secondary)]">
                        {pipelineReadiness.blockingReason}
                      </div>
                    )}

                    <div className="space-y-1.5 pt-2 border-t border-[var(--uf-border)]">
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

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-[var(--uf-border)]">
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
                          {(['auto', 'low_load', 'balanced'] as CvPerformanceMode[]).map(
                            (modeKey) => (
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
                            ),
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Presentation Mode Switcher: A (Smooth Native HTML5 Video) vs B (Real AI Detection Demo) */}
                    {videoUrl && (
                      <div className="rounded border border-[var(--uf-border)] bg-[var(--uf-bg)] px-2.5 py-2 space-y-1.5 text-[11px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-[var(--uf-text-secondary)]">
                              Playback Mode:
                            </span>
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
                                diagnosticModeRef.current = 'yolo';
                                setDiagnosticMode('yolo');
                                if (!isProcessingRef.current && videoMeta && videoMeta.width > 0) {
                                  drawOverlay(
                                    videoMeta.width,
                                    videoMeta.height,
                                    telemetryRef.current,
                                    countingLines,
                                  );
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
                  </div>
                </SectionCard>
              </div>
            </div>

            {/* Technical Video Playback Metrics & Temporary Smooth Video Media Diagnostics */}
            <SectionCard
              title="Video Diagnostics & Inference Telemetry"
              subtitle="Decoupled native playback quality, worker timing, and live HTML5 media event log."
            >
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
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono tabular-nums">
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

            {/* Active Tracks + Direction Counts / Calibration / Mounts Tabs */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
              <div className="xl:col-span-6">
                <SectionCard
                  title="Active Anonymous Tracks"
                  right={
                    <span className="text-xs font-mono tabular-nums text-[var(--uf-text-secondary)]">
                      {activeVehicleCount} active
                    </span>
                  }
                >
                  {!telemetry || activeVehicleCount === 0 ? (
                    <EmptyState
                      title="No active vehicles in frame"
                      description="Run or step video inference to inspect anonymous tracked detections."
                    />
                  ) : (
                    <DataTableContainer className="max-h-72 overflow-y-auto">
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

              <div className="xl:col-span-6">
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
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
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

            {/* AI Video Anomaly Alerts */}
            <div ref={alertsSectionRef}>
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
            </div>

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
                  recentCrossings={currentAggregates?.recentCrossings ?? []}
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
          </div>
        )}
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
