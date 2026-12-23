import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Grid,
  LogOut,
  Map as MapIcon,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import type { CvFrameTelemetry } from '../../cv/types.ts';
import {
  isObservationStale,
  STALE_OBSERVATION_THRESHOLD_SEC,
} from '../../intelligence/dataQuality.ts';
import {
  buildJunctionVisibilitySummaries,
  computeCameraQueueBreakdown,
} from '../../intelligence/trafficVisibility.ts';
import {
  evaluateCameraObservationFreshness,
  formatVehicleClassBreakdown,
  generateSynchronizedSignalRecommendation,
  hasAcceptedObservations,
  type CanonicalCameraObservation,
} from '../../intelligence/sharedTrafficObservation.ts';
import { evaluateCameraCalibration } from '../../cv/trafficMetrics.ts';
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  CHART_THEME,
  StatusBadge,
} from '../ui/ControlRoomPrimitives.tsx';
import { CapabilitiesExplorer } from './CapabilitiesExplorer.tsx';
import type { BhopalNetworkGraph, NavSectionId, SimulationSnapshot } from '../../types/traffic.ts';

export interface PresentationCameraContext {
  videoFileName: string | null;
  videoReady: boolean;
  activeSourceKind: 'uploaded_video' | 'browser_webcam' | 'none';
  activeProfileId: string;
  modelReady: boolean;
  confidenceThreshold: number;
  processingStatus: string;
  calibrated: boolean;
  calibrationReason: string;
  targetIntersectionId: string;
  targetApproachDirection: 'N' | 'S' | 'E' | 'W';
  telemetrySyncState: string;
  lastTelemetryMessage: string | null;
  telemetry: CvFrameTelemetry | null;
}

interface PresentationModeViewProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  telemetryAgeSec: number;
  isTelemetryStale: boolean;
  cameraContext: PresentationCameraContext | null;
  sharedObservation?: CanonicalCameraObservation | null;
  controlledDemoMode?: boolean;
  onResetDemoSession?: () => void;
  onExit: () => void;
  onOpenSection: (section: NavSectionId) => void;
  onOpenLiveCameraStage: () => void;
}

type StageId = 1 | 2 | 3 | 4;

const STAGES: Array<{ id: StageId; short: string; title: string; subtitle: string }> = [
  {
    id: 1,
    short: 'Observe Traffic',
    title: 'Stage 1 — Traffic Observation',
    subtitle: 'See the active traffic video session, vehicle detection, and anonymous tracking.',
  },
  {
    id: 2,
    short: 'AI Counts',
    title: 'Stage 2 — Traffic Intelligence',
    subtitle: 'Review actual vehicle classes, directional counts, flow, queue, and calibration.',
  },
  {
    id: 3,
    short: 'Smart Signal',
    title: 'Stage 3 — Smart Signal Control',
    subtitle: 'Understand the demand-based, safety-checked signal recommendation.',
  },
  {
    id: 4,
    short: 'System Response',
    title: 'Stage 4 — System Response',
    subtitle: 'Review the before-and-after explanation with honest source attribution.',
  },
];

function SignalLamp({
  phase,
  axis,
  remainingSec,
}: {
  phase: 'GREEN' | 'YELLOW' | 'ALL_RED' | null;
  axis: 'NS' | 'EW' | null;
  remainingSec: number | null;
}) {
  const redOn = phase === 'ALL_RED' || !phase;
  const yellowOn = phase === 'YELLOW';
  const greenOn = phase === 'GREEN';

  return (
    <div className="inline-flex items-center gap-3 rounded-xl border border-[var(--uf-border)] bg-[var(--uf-bg)] px-4 py-3">
      <div
        className="flex flex-col gap-1.5 rounded-lg bg-[#0F2942] p-2"
        aria-hidden="true"
      >
        <span
          className={`h-4 w-4 rounded-full ${redOn ? 'bg-[#EF4444]' : 'bg-white/20'}`}
        />
        <span
          className={`h-4 w-4 rounded-full ${yellowOn ? 'bg-[#F59E0B]' : 'bg-white/20'}`}
        />
        <span
          className={`h-4 w-4 rounded-full ${greenOn ? 'bg-[#10B981]' : 'bg-white/20'}`}
        />
      </div>
      <div className="space-y-0.5">
        <div className="text-[11px] font-medium uppercase tracking-wide text-[var(--uf-text-muted)]">
          Current Signal
        </div>
        <div className="text-lg font-semibold text-[var(--uf-primary)] tabular-nums">
          {axis && phase ? `${axis} · ${phase}` : 'Unavailable'}
        </div>
        <div className="text-xs text-[var(--uf-text-secondary)] tabular-nums">
          {remainingSec !== null ? `${remainingSec}s remaining` : 'Timing unavailable'}
        </div>
      </div>
    </div>
  );
}

export function PresentationModeView({
  network,
  snapshot,
  telemetryAgeSec,
  isTelemetryStale,
  cameraContext,
  sharedObservation = null,
  controlledDemoMode = false,
  onResetDemoSession,
  onExit,
  onOpenSection,
  onOpenLiveCameraStage,
}: PresentationModeViewProps) {
  const [stage, setStage] = useState<StageId>(1);
  const [showCapabilities, setShowCapabilities] = useState(false);
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(false);

  const defaultJunctionId =
    sharedObservation?.intersectionId ||
    cameraContext?.targetIntersectionId ||
    network.intersections.find((n) => n.id === 'mp-nagar')?.id ||
    network.intersections[0]?.id ||
    'mp-nagar';

  const [selectedJunctionId, setSelectedJunctionId] = useState<string>(defaultJunctionId);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const junctionSummaries = useMemo(
    () =>
      buildJunctionVisibilitySummaries(network, snapshot, {
        telemetryAgeSec,
        isTelemetryStale,
      }),
    [network, snapshot, telemetryAgeSec, isTelemetryStale],
  );

  const selectedSummary = useMemo(
    () =>
      junctionSummaries.find((j) => j.intersectionId === selectedJunctionId) ??
      junctionSummaries[0] ??
      null,
    [junctionSummaries, selectedJunctionId],
  );

  const camTelem = cameraContext?.telemetry ?? null;
  const activeTracks = useMemo(
    () => (camTelem ? camTelem.activeTracks.filter((t) => t.missedFrames === 0) : []),
    [camTelem],
  );

  const queueBreakdown = useMemo(() => {
    if (!camTelem) return null;
    const cal = cameraContext?.calibrated
      ? evaluateCameraCalibration({
          enabled: true,
          referenceMeters: 10,
          referencePixels: 200,
        })
      : evaluateCameraCalibration(null);
    return computeCameraQueueBreakdown({
      tracks: camTelem.activeTracks,
      calibration: cameraContext?.calibrated ? camTelem.calibrationStatus : cal,
      source:
        cameraContext?.activeSourceKind === 'browser_webcam'
          ? 'Local Camera Observation'
          : 'Uploaded Video Observation',
    });
  }, [camTelem, cameraContext?.activeSourceKind, cameraContext?.calibrated]);

  const classChartData = useMemo(() => {
    if (sharedObservation && hasAcceptedObservations(sharedObservation)) {
      return formatVehicleClassBreakdown(sharedObservation).map((item) => ({
        label: item.label,
        count: item.count,
      }));
    }
    if (!camTelem) return [];
    const cc = camTelem.classCounts;
    const isBhopal5 = cameraContext?.activeProfileId === 'bhopal_5class';
    return [
      {
        label: isBhopal5 ? 'Cars & Autos' : 'Cars',
        count: cc.car ?? 0,
      },
      { label: 'Motorcycles', count: cc.motorcycle ?? 0 },
      { label: 'Buses', count: cc.bus ?? 0 },
      { label: 'Trucks', count: cc.truck ?? 0 },
      { label: 'Bicycles', count: cc.bicycle ?? 0 },
    ];
  }, [camTelem, cameraContext?.activeProfileId, sharedObservation]);

  const directionChartData = useMemo(() => {
    const dc =
      sharedObservation && hasAcceptedObservations(sharedObservation)
        ? sharedObservation.directionCounts
        : camTelem?.directionCounts;
    if (!dc) return [];
    return [
      { dir: 'North', count: dc.N ?? 0 },
      { dir: 'South', count: dc.S ?? 0 },
      { dir: 'East', count: dc.E ?? 0 },
      { dir: 'West', count: dc.W ?? 0 },
    ];
  }, [camTelem, sharedObservation]);

  const syncedRecBundle = useMemo(() => {
    if (!selectedSummary) return null;
    return generateSynchronizedSignalRecommendation({
      network,
      intersectionId: selectedSummary.intersectionId,
      intersectionName: selectedSummary.name,
      snapshot,
      sharedObservation,
      controlledDemoMode,
      nowMs,
    });
  }, [controlledDemoMode, network, nowMs, selectedSummary, sharedObservation, snapshot]);

  const canonicalAccepted = hasAcceptedObservations(sharedObservation) ? sharedObservation : null;
  const stage2HasData = Boolean(canonicalAccepted || camTelem);
  const stage2Crossings = canonicalAccepted
    ? canonicalAccepted.totalCrossings
    : camTelem
      ? camTelem.totalCrossings
      : null;
  const stage2Flow = canonicalAccepted
    ? canonicalAccepted.flowVehPerHr
    : camTelem
      ? camTelem.flowVehPerHr
      : null;
  const stage2QueueCount = canonicalAccepted
    ? canonicalAccepted.estimatedQueueCount
    : queueBreakdown
      ? queueBreakdown.estimatedQueueVehicles
      : null;
  const stage2QueueMeters = canonicalAccepted
    ? canonicalAccepted.estimatedQueueLengthMeters
    : queueBreakdown?.estimatedQueueLengthMeters ?? null;
  const stage2MeanConfidence = canonicalAccepted
    ? canonicalAccepted.meanConfidence
    : camTelem
      ? camTelem.meanConfidence
      : null;
  const stage2Calibrated = canonicalAccepted
    ? canonicalAccepted.calibrated
    : Boolean(cameraContext?.calibrated);
  const stage2SourceLabel = canonicalAccepted
    ? canonicalAccepted.videoSourceKind === 'browser_webcam'
      ? 'Verified Real (Local Webcam)'
      : 'Verified Real (Uploaded Video)'
    : camTelem
      ? cameraContext?.activeSourceKind === 'browser_webcam'
        ? 'Verified Real (Local Webcam)'
        : 'Verified Real (Uploaded Video)'
      : 'Awaiting video analysis';
  const stage2MeasuredAtIso = canonicalAccepted?.measuredAtIso ?? camTelem?.measuredAtIso ?? null;

  const sharedFreshness = useMemo(
    () => evaluateCameraObservationFreshness(canonicalAccepted, { nowMs }),
    [canonicalAccepted, nowMs],
  );
  const camFreshOnSelected = Boolean(
    syncedRecBundle?.cameraUsed || selectedSummary?.cameraObservation?.active,
  );
  const localSessionAgeSec = useMemo(() => {
    if (canonicalAccepted) return sharedFreshness.ageSec;
    if (!stage2MeasuredAtIso) return null;
    const ms = Date.parse(stage2MeasuredAtIso);
    if (!Number.isFinite(ms)) return null;
    return Math.max(0, Math.round((nowMs - ms) / 1000));
  }, [canonicalAccepted, nowMs, sharedFreshness.ageSec, stage2MeasuredAtIso]);
  const localSessionStale = canonicalAccepted
    ? !sharedFreshness.isFresh
    : camTelem
      ? isObservationStale({
          timestampIso: camTelem.measuredAtIso,
          thresholdSec: STALE_OBSERVATION_THRESHOLD_SEC,
          nowMs,
        })
      : true;

  const rec = syncedRecBundle?.recommendation ?? selectedSummary?.recommendation ?? null;
  const fallbackReason = (() => {
    if (camFreshOnSelected) return null;
    if (syncedRecBundle?.fallbackReason) return syncedRecBundle.fallbackReason;
    const obs = selectedSummary?.cameraObservation;
    if (obs?.isStale) {
      return `Camera observation is stale (${obs.ageSec ?? '?'}s old, >${STALE_OBSERVATION_THRESHOLD_SEC}s limit). Switched safely to Simulation Fallback.`;
    }
    if (cameraContext?.telemetrySyncState === 'fallback' && cameraContext.lastTelemetryMessage) {
      return cameraContext.lastTelemetryMessage;
    }
    if (obs && !obs.active) {
      return 'Camera observation was rejected or placed in fallback (e.g., confidence threshold or disconnect). Using Simulation Fallback.';
    }
    return 'No fresh camera observation is currently connected to this junction. Showing Simulation Fallback so the recommendation stays transparent.';
  })();

  const currentStageMeta = STAGES.find((s) => s.id === stage) ?? STAGES[0];
  const nsDemandPct = rec
    ? Math.round((rec.nsDemandScore / Math.max(1, rec.nsDemandScore + rec.ewDemandScore)) * 100)
    : 50;
  const ewDemandPct = 100 - nsDemandPct;

  return (
    <div className="min-h-screen bg-[var(--uf-bg)] text-[var(--uf-text-primary)] flex flex-col">
      {/* Clean Presentation Header */}
      <header className="sticky top-0 z-30 border-b border-[var(--uf-border)] bg-[var(--uf-card)]/95 backdrop-blur-sm">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-2.5 w-2.5 rounded-sm bg-[var(--uf-primary)] shrink-0" aria-hidden="true" />
              <span className="font-headline text-base font-semibold text-[var(--uf-primary)]">
                UrbanFlow · Presentation Mode
              </span>
              <StatusBadge tone="warning">Shadow Mode · Advisory Only</StatusBadge>
            </div>
            <p className="text-xs text-[var(--uf-text-secondary)] truncate mt-0.5">
              UrbanFlow observes traffic, understands vehicle movement, evaluates traffic demand and recommends safer, smarter signal decisions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onResetDemoSession && (
              <button
                type="button"
                onClick={() => {
                  onResetDemoSession();
                  setStage(1);
                }}
                title="Clears only the isolated demo session (never production history)"
                className={BUTTON_SECONDARY}
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Reset Demo</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowCapabilities((prev) => !prev)}
              aria-pressed={showCapabilities}
              className={showCapabilities ? BUTTON_PRIMARY : BUTTON_SECONDARY}
            >
              <Grid className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{showCapabilities ? 'Back to Guided Flow' : 'Explore Capabilities'}</span>
            </button>
            <button
              type="button"
              onClick={onExit}
              className={BUTTON_SECONDARY}
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Exit Presentation Mode</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1320px] w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {showCapabilities ? (
          <CapabilitiesExplorer
            onOpenSection={(section) => {
              onOpenSection(section);
            }}
          />
        ) : (
          <>
            {/* 4-Stage Guided Stepper */}
            <nav aria-label="Presentation workflow stages" className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
              {STAGES.map((s) => {
                const isActive = stage === s.id;
                const isDone = stage > s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    aria-current={isActive ? 'step' : undefined}
                    onClick={() => setStage(s.id)}
                    className={`rounded-xl border px-3.5 py-3 text-left transition-colors ${
                      isActive
                        ? 'border-[var(--uf-primary)] bg-[var(--uf-primary)] text-white shadow-sm'
                        : isDone
                          ? 'border-[var(--uf-good-border)] bg-[var(--uf-good-bg)]/50 text-[var(--uf-primary)] hover:bg-[var(--uf-good-bg)]'
                          : 'border-[var(--uf-border)] bg-[var(--uf-card)] text-[var(--uf-primary)] hover:bg-[var(--uf-bg-secondary)]'
                    }`}
                  >
                    <div
                      className={`text-[10.5px] font-semibold uppercase tracking-wider ${
                        isActive ? 'text-white/80' : 'text-[var(--uf-text-muted)]'
                      }`}
                    >
                      Stage {s.id}
                    </div>
                    <div className="text-sm font-semibold mt-0.5 truncate">{s.short}</div>
                  </button>
                );
              })}
            </nav>

            {/* Stage Title Banner */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] px-5 py-4 shadow-[var(--uf-shadow-card)]">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight text-[var(--uf-primary)]">
                  {currentStageMeta.title}
                </h1>
                <p className="text-sm text-[var(--uf-text-secondary)] mt-0.5">
                  {currentStageMeta.subtitle}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <StatusBadge tone="good">Verified Real</StatusBadge>
                <StatusBadge tone="warning">Simulation</StatusBadge>
                <StatusBadge tone="neutral">Unavailable / Uncalibrated</StatusBadge>
              </div>
            </div>

            {/* STAGE 1 — TRAFFIC OBSERVATION */}
            {stage === 1 && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <div className="lg:col-span-7 rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-6 space-y-5 shadow-[var(--uf-shadow-card)]">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-lg font-semibold text-[var(--uf-primary)]">
                        Active Camera Video &amp; Detection Session
                      </h2>
                      <p className="text-xs text-[var(--uf-text-secondary)] mt-0.5">
                        Demo / Uploaded Video — Live municipal CCTV is not connected.
                      </p>
                    </div>
                    <StatusBadge tone={camTelem ? 'good' : 'neutral'}>
                      {camTelem ? 'Verified Real (Local Video)' : 'No Session Yet'}
                    </StatusBadge>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
                    <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg)] p-3.5">
                      <div className="text-[11px] text-[var(--uf-text-muted)]">Video Source</div>
                      <div className="text-sm font-semibold text-[var(--uf-primary)] truncate mt-1">
                        {cameraContext?.videoFileName ?? 'Not loaded'}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg)] p-3.5">
                      <div className="text-[11px] text-[var(--uf-text-muted)]">Status</div>
                      <div className="text-sm font-semibold text-[var(--uf-primary)] capitalize mt-1">
                        {cameraContext?.processingStatus ?? 'Idle'}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg)] p-3.5">
                      <div className="text-[11px] text-[var(--uf-text-muted)]">Active Tracked</div>
                      <div className="text-2xl font-semibold text-[var(--uf-primary)] mt-0.5">
                        {camTelem ? activeTracks.length : '—'}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg)] p-3.5">
                      <div className="text-[11px] text-[var(--uf-text-muted)]">Raw Detections</div>
                      <div className="text-2xl font-semibold text-[var(--uf-text-secondary)] mt-0.5">
                        {camTelem ? camTelem.detections.length : '—'}
                      </div>
                    </div>
                  </div>

                  <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-4 flex flex-wrap items-center justify-between gap-4">
                    <div className="space-y-1 max-w-md">
                      <div className="text-sm font-semibold text-[var(--uf-primary)]">
                        Watch Live Video &amp; YOLO Bounding Boxes
                      </div>
                      <p className="text-xs text-[var(--uf-text-secondary)] leading-relaxed">
                        Open the single shared Camera Intelligence video stage to upload traffic video, run {cameraContext?.activeProfileId ?? 'bhopal_5class'} detection, inspect bounding boxes, and return straight to this guided flow.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={onOpenLiveCameraStage}
                      className={BUTTON_PRIMARY}
                    >
                      <Camera className="w-4 h-4" aria-hidden="true" />
                      <span>Open Live Video Stage</span>
                    </button>
                  </div>

                  <div className="text-[11px] text-[var(--uf-text-muted)]">
                    Note: Active Tracked counts unique vehicles currently visible across frames; Raw Detections counts per-frame boxes before tracking. They are never mixed together.
                  </div>
                </div>

                <div className="lg:col-span-5 rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-6 space-y-4 shadow-[var(--uf-shadow-card)]">
                  <div>
                    <h2 className="text-lg font-semibold text-[var(--uf-primary)]">
                      Active Anonymous Vehicle Tracks
                    </h2>
                    <p className="text-xs text-[var(--uf-text-secondary)]">
                      Temporary tracking IDs only — no license plates or personal data.
                    </p>
                  </div>

                  {activeTracks.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-[var(--uf-border)] bg-[var(--uf-bg)] p-6 text-center text-xs text-[var(--uf-text-secondary)]">
                      No active tracked vehicles in frame yet. Open the Live Video Stage to upload a video and start detection.
                    </div>
                  ) : (
                    <div className="max-h-[290px] overflow-auto rounded-lg border border-[var(--uf-border)]">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead className="bg-[var(--uf-bg-secondary)] sticky top-0">
                          <tr className="border-b border-[var(--uf-border)] text-[10.5px] uppercase tracking-wider text-[var(--uf-text-muted)]">
                            <th className="px-3 py-2 font-semibold">Track ID</th>
                            <th className="px-3 py-2 font-semibold">Class</th>
                            <th className="px-3 py-2 font-semibold">Direction</th>
                            <th className="px-3 py-2 font-semibold text-right">Score</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--uf-border)]/70 font-mono tabular-nums">
                          {activeTracks.slice(0, 12).map((tr) => (
                            <tr key={tr.trackId} className="bg-[var(--uf-card)]">
                              <td className="px-3 py-2 font-semibold text-[var(--uf-primary)]">
                                {tr.trackId}
                              </td>
                              <td className="px-3 py-2 font-sans capitalize text-[var(--uf-text-primary)]">
                                {tr.vehicleClass}
                              </td>
                              <td className="px-3 py-2 text-[var(--uf-text-secondary)]">
                                {tr.direction}
                              </td>
                              <td className="px-3 py-2 text-right text-[var(--uf-text-secondary)]">
                                {Math.round(tr.confidence * 100)}%
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <div className="text-[11px] text-[var(--uf-text-muted)]">
                    Model profile: <strong className="font-mono text-[var(--uf-primary)]">{cameraContext?.activeProfileId ?? 'bhopal_5class'}</strong> · Model{' '}
                    {cameraContext?.modelReady ? 'loaded' : 'not loaded'}.
                  </div>
                </div>
              </div>
            )}

            {/* STAGE 2 — TRAFFIC INTELLIGENCE */}
            {stage === 2 && (
              <div className="space-y-5">
                <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 tabular-nums">
                  <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-4 shadow-[var(--uf-shadow-card)]">
                    <div className="text-xs text-[var(--uf-text-secondary)]">Line Crossings</div>
                    <div className="text-3xl font-semibold text-[var(--uf-primary)] mt-1">
                      {stage2Crossings !== null ? stage2Crossings : 'Unavailable'}
                    </div>
                    <div className="text-[10.5px] text-[var(--uf-text-muted)] mt-1">
                      {stage2HasData ? 'Cumulative unique crossings' : 'Run Stage 1 video first'}
                    </div>
                  </div>

                  <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-4 shadow-[var(--uf-shadow-card)]">
                    <div className="text-xs text-[var(--uf-text-secondary)]">Traffic Flow</div>
                    <div className="text-3xl font-semibold text-[var(--uf-primary)] mt-1">
                      {stage2Flow !== null ? `${stage2Flow}` : 'Unavailable'}
                    </div>
                    <div className="text-[10.5px] text-[var(--uf-text-muted)] mt-1">
                      {stage2HasData ? 'Estimated veh/hr (session)' : 'No camera session'}
                    </div>
                  </div>

                  <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-4 shadow-[var(--uf-shadow-card)]">
                    <div className="text-xs text-[var(--uf-text-secondary)]">Queue Estimate</div>
                    <div className="text-3xl font-semibold text-[var(--uf-secondary)] mt-1">
                      {stage2QueueCount !== null ? `${stage2QueueCount} veh` : 'Unavailable'}
                    </div>
                    <div className="text-[10.5px] text-[var(--uf-text-muted)] mt-1">
                      {stage2QueueMeters !== null
                        ? `~${stage2QueueMeters} m (est., calibrated)`
                        : 'Length: Unavailable (uncalibrated)'}
                    </div>
                  </div>

                  <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-4 shadow-[var(--uf-shadow-card)]">
                    <div className="text-xs text-[var(--uf-text-secondary)]">Raw Confidence</div>
                    <div className="text-3xl font-semibold text-[var(--uf-primary)] mt-1">
                      {stage2MeanConfidence !== null
                        ? `${Math.round(stage2MeanConfidence * 100)}%`
                        : 'Unavailable'}
                    </div>
                    <div className="text-[10.5px] text-[var(--uf-text-muted)] mt-1">
                      Model score (not accuracy %)
                    </div>
                  </div>

                  <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-4 shadow-[var(--uf-shadow-card)]">
                    <div className="text-xs text-[var(--uf-text-secondary)]">Freshness / Calibration</div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      <StatusBadge tone={!stage2HasData ? 'neutral' : localSessionStale ? 'warning' : 'good'}>
                        {!stage2HasData
                          ? 'Unavailable'
                          : localSessionStale
                            ? `Stale (${localSessionAgeSec ?? '?'}s)`
                            : `Fresh (${localSessionAgeSec ?? 0}s)`}
                      </StatusBadge>
                      <StatusBadge tone={stage2Calibrated ? 'good' : 'neutral'}>
                        {stage2Calibrated ? 'Calibrated' : 'Uncalibrated'}
                      </StatusBadge>
                    </div>
                    <div className="text-[10.5px] text-[var(--uf-text-muted)] mt-1.5">
                      {stage2SourceLabel}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                  <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-5 space-y-3 shadow-[var(--uf-shadow-card)]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-base font-semibold text-[var(--uf-primary)]">
                          Detected Vehicle Classes
                        </h2>
                        <p className="text-xs text-[var(--uf-text-secondary)]">
                          {cameraContext?.activeProfileId === 'bhopal_5class'
                            ? 'In bhopal_5class, auto-rickshaws & e-rickshaws are grouped under Cars.'
                            : 'Grouped strictly by the active model class profile.'}
                        </p>
                      </div>
                      <StatusBadge tone={!stage2HasData ? 'neutral' : localSessionStale ? 'warning' : 'good'}>
                        {!stage2HasData
                          ? 'Unavailable'
                          : localSessionStale
                            ? 'Retained (Stale)'
                            : 'Verified Real'}
                      </StatusBadge>
                    </div>
                    {!stage2HasData ? (
                      <div className="h-56 flex items-center justify-center rounded-lg border border-dashed border-[var(--uf-border)] bg-[var(--uf-bg)] text-xs text-[var(--uf-text-secondary)]">
                        No camera vehicle counts available yet.
                      </div>
                    ) : (
                      <div className="h-56 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={classChartData} margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                            <XAxis dataKey="label" tick={CHART_THEME.axisTick} stroke={CHART_THEME.axisStroke} />
                            <YAxis allowDecimals={false} tick={CHART_THEME.axisTick} stroke={CHART_THEME.axisStroke} width={36} />
                            <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                            <Bar dataKey="count" name="Crossings" fill="#0F2942" radius={[6, 6, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-5 space-y-3 shadow-[var(--uf-shadow-card)]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-base font-semibold text-[var(--uf-primary)]">
                          Direction-Wise Counts (N / S / E / W)
                        </h2>
                        <p className="text-xs text-[var(--uf-text-secondary)]">
                          Cumulative single-count crossings across configured virtual lines.
                        </p>
                      </div>
                      <StatusBadge tone={!stage2HasData ? 'neutral' : localSessionStale ? 'warning' : 'good'}>
                        {!stage2HasData
                          ? 'Unavailable'
                          : localSessionStale
                            ? 'Retained (Stale)'
                            : 'Verified Real'}
                      </StatusBadge>
                    </div>
                    {!stage2HasData ? (
                      <div className="h-56 flex items-center justify-center rounded-lg border border-dashed border-[var(--uf-border)] bg-[var(--uf-bg)] text-xs text-[var(--uf-text-secondary)]">
                        No directional line-crossing counts available yet.
                      </div>
                    ) : (
                      <div className="h-56 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={directionChartData} margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                            <XAxis dataKey="dir" tick={CHART_THEME.axisTick} stroke={CHART_THEME.axisStroke} />
                            <YAxis allowDecimals={false} tick={CHART_THEME.axisTick} stroke={CHART_THEME.axisStroke} width={36} />
                            <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                            <Bar dataKey="count" name="Vehicles" fill="#974800" radius={[6, 6, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* STAGE 3 — SMART SIGNAL CONTROL (Hero Stage) */}
            {stage === 3 && (
              <div className="space-y-5">
                <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-5 sm:p-6 space-y-5 shadow-[var(--uf-shadow-card)]">
                  <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--uf-border)] pb-4">
                    <div className="space-y-1">
                      <label htmlFor="pres-junction-select" className="text-xs font-medium text-[var(--uf-text-muted)]">
                        1. Selected Junction
                      </label>
                      <div>
                        <select
                          id="pres-junction-select"
                          value={selectedSummary?.intersectionId ?? selectedJunctionId}
                          onChange={(e) => setSelectedJunctionId(e.target.value)}
                          className="rounded-md border border-[var(--uf-border)] bg-[var(--uf-input-bg)] px-3 py-1.5 text-base font-semibold text-[var(--uf-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--uf-primary-hover)]"
                        >
                          {network.intersections.map((node) => (
                            <option key={node.id} value={node.id}>
                              {node.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-[var(--uf-text-muted)]">Recommendation Source:</span>
                      <StatusBadge tone={camFreshOnSelected ? 'good' : 'warning'}>
                        {camFreshOnSelected
                          ? 'Camera Observation'
                          : controlledDemoMode
                            ? 'Awaiting Camera Data'
                            : 'Simulation Fallback'}
                      </StatusBadge>
                    </div>
                  </div>

                  {fallbackReason && (
                    <div className="rounded-lg border border-[var(--uf-warning-border)]/45 bg-[var(--uf-warning-bg)] px-4 py-2.5 text-xs text-[var(--uf-warning-fg)]">
                      <strong>Source notice:</strong> {fallbackReason}
                    </div>
                  )}

                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                    {/* Approach Demand & Signal Lamp */}
                    <div className="lg:col-span-5 space-y-4">
                      <SignalLamp
                        phase={selectedSummary?.signalPhase ?? null}
                        axis={selectedSummary?.activeAxis ?? null}
                        remainingSec={selectedSummary?.remainingSeconds ?? null}
                      />

                      <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-bg)] p-4 space-y-3">
                        <div className="text-xs font-semibold text-[var(--uf-primary)]">
                          2. Traffic Demand by Approach
                        </div>
                        <div className="space-y-2.5 text-xs tabular-nums">
                          <div className="space-y-1">
                            <div className="flex justify-between">
                              <span className="font-medium text-[var(--uf-primary)]">North–South (NS)</span>
                              <span className="font-mono text-[var(--uf-text-secondary)]">
                                Queue {syncedRecBundle?.directionalQueueAvailable ? (rec?.nsQueueVehicles ?? '—') : 'n/a'} · Score {rec?.nsDemandScore ?? '—'}
                              </span>
                            </div>
                            <div className="h-3 rounded-full bg-[var(--uf-elevated)] overflow-hidden">
                              <div className="h-full bg-[#0F2942] rounded-full" style={{ width: `${nsDemandPct}%` }} />
                            </div>
                          </div>

                          <div className="space-y-1">
                            <div className="flex justify-between">
                              <span className="font-medium text-[var(--uf-primary)]">East–West (EW)</span>
                              <span className="font-mono text-[var(--uf-text-secondary)]">
                                Queue {syncedRecBundle?.directionalQueueAvailable ? (rec?.ewQueueVehicles ?? '—') : 'n/a'} · Score {rec?.ewDemandScore ?? '—'}
                              </span>
                            </div>
                            <div className="h-3 rounded-full bg-[var(--uf-elevated)] overflow-hidden">
                              <div className="h-full bg-[#974800] rounded-full" style={{ width: `${ewDemandPct}%` }} />
                            </div>
                          </div>
                        </div>

                        {syncedRecBundle?.canonicalObservation && (
                          <div className="pt-2 border-t border-[var(--uf-border)] text-[11px] font-mono text-[var(--uf-text-secondary)] space-y-0.5">
                            <div>
                              Camera crossings: N:{syncedRecBundle.canonicalObservation.directionCounts.N} · S:{syncedRecBundle.canonicalObservation.directionCounts.S} · E:{syncedRecBundle.canonicalObservation.directionCounts.E} · W:{syncedRecBundle.canonicalObservation.directionCounts.W}
                            </div>
                            <div>
                              Camera queue est. (total): {syncedRecBundle.canonicalObservation.estimatedQueueCount} veh · Directional NS/EW queue: Unavailable
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Recommendation + Explanation + Safety Checks */}
                    <div className="lg:col-span-7 space-y-4">
                      <div className="rounded-xl border border-[var(--uf-primary)]/25 bg-[var(--uf-bg-secondary)] p-5 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold uppercase tracking-wider text-[var(--uf-secondary)]">
                            Recommended Next Decision
                          </span>
                          <StatusBadge
                            tone={
                              rec?.safetyStatus === 'EMERGENCY_PREEMPT' ||
                              rec?.safetyStatus === 'SAFETY_BLOCK_SPILLBACK'
                                ? 'critical'
                                : rec?.safetyStatus === 'SAFETY_BLOCK_BOUNDS'
                                  ? 'warning'
                                  : 'info'
                            }
                          >
                            {rec?.safetyLabel ?? 'Unavailable'}
                          </StatusBadge>
                        </div>

                        <div className="grid grid-cols-2 gap-3 tabular-nums">
                          <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-card)] p-3.5">
                            <div className="text-[11px] text-[var(--uf-text-muted)]">Recommended Phase</div>
                            <div className="text-xl font-semibold text-[var(--uf-primary)] mt-0.5">
                              {rec?.recommendedAxis === 'HOLD'
                                ? 'Hold Current'
                                : rec?.recommendedAxis
                                  ? `${rec.recommendedAxis} Green`
                                  : 'Unavailable'}
                            </div>
                          </div>
                          <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-card)] p-3.5">
                            <div className="text-[11px] text-[var(--uf-text-muted)]">Recommended Green Duration</div>
                            <div className="text-xl font-semibold text-[var(--uf-primary)] mt-0.5">
                              {rec?.suggestedGreenSeconds !== null && rec?.suggestedGreenSeconds !== undefined
                                ? `${rec.suggestedGreenSeconds}s`
                                : 'Unavailable'}
                            </div>
                          </div>
                        </div>

                        <div className="space-y-1">
                          <div className="text-xs font-semibold text-[var(--uf-primary)]">
                            Reason for Recommendation
                          </div>
                          <p className="text-sm font-medium text-[var(--uf-primary)] leading-snug">
                            {rec?.headline ?? 'Unavailable'}
                          </p>
                          <p className="text-xs text-[var(--uf-text-secondary)] leading-relaxed">
                            {rec?.reason ?? 'No signal telemetry available.'}
                          </p>
                        </div>
                      </div>

                      <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-4 space-y-2.5">
                        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--uf-primary)]">
                          <ShieldCheck className="w-4 h-4 text-[#0D9488]" aria-hidden="true" />
                          <span>Mandatory Safety Checks (Always Enforced)</span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-[var(--uf-text-secondary)]">
                          {[
                            'Shadow Mode active (advisory only)',
                            'Green duration clamped to 15s–55s',
                            '3s Yellow + 2s All-Red clearance',
                            rec?.safetyStatus === 'SAFETY_BLOCK_SPILLBACK'
                              ? 'SAFETY_BLOCK active (downstream full)'
                              : 'Spillback guard monitoring (>=80%)',
                            rec?.safetyStatus === 'EMERGENCY_PREEMPT'
                              ? 'EMERGENCY_PREEMPT active'
                              : 'Emergency priority ready',
                            'No physical roadside signal actuation',
                          ].map((label) => (
                            <div key={label} className="flex items-center gap-2">
                              <CheckCircle2 className="w-3.5 h-3.5 text-[#0D9488] shrink-0" aria-hidden="true" />
                              <span>{label}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* STAGE 4 — SYSTEM RESPONSE */}
            {stage === 4 && (
              <div className="space-y-5">
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                  <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-5 space-y-3 shadow-[var(--uf-shadow-card)]">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--uf-text-muted)]">
                      Before · Current Demand
                    </div>
                    <div className="text-lg font-semibold text-[var(--uf-primary)]">
                      {selectedSummary?.name ?? 'Unavailable'}
                    </div>
                    <div className="space-y-2 text-xs text-[var(--uf-text-secondary)] tabular-nums">
                      <div className="flex justify-between">
                        <span>NS waiting queue</span>
                        <strong className="font-mono text-[var(--uf-primary)]">
                          {rec ? `${rec.nsQueueVehicles} veh` : 'Unavailable'}
                        </strong>
                      </div>
                      <div className="flex justify-between">
                        <span>EW waiting queue</span>
                        <strong className="font-mono text-[var(--uf-primary)]">
                          {rec ? `${rec.ewQueueVehicles} veh` : 'Unavailable'}
                        </strong>
                      </div>
                      <div className="flex justify-between">
                        <span>Downstream occupancy</span>
                        <strong className="font-mono text-[var(--uf-primary)]">
                          {selectedSummary?.downstreamOccupancyPct !== null &&
                          selectedSummary?.downstreamOccupancyPct !== undefined
                            ? `${selectedSummary.downstreamOccupancyPct}%`
                            : 'Unavailable'}
                        </strong>
                      </div>
                      <div className="flex justify-between">
                        <span>Current phase</span>
                        <strong className="font-mono text-[var(--uf-primary)]">
                          {selectedSummary?.activeAxis && selectedSummary?.signalPhase
                            ? `${selectedSummary.activeAxis} ${selectedSummary.signalPhase}`
                            : 'Unavailable'}
                        </strong>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-[var(--uf-primary)]/30 bg-[var(--uf-bg-secondary)] p-5 space-y-3 shadow-[var(--uf-shadow-card)]">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--uf-secondary)]">
                      Decision · Advisory Output
                    </div>
                    <div className="text-lg font-semibold text-[var(--uf-primary)]">
                      {rec?.recommendedAxis === 'HOLD'
                        ? 'Hold Current Timing'
                        : rec?.recommendedAxis
                          ? `Prioritize ${rec.recommendedAxis === 'NS' ? 'North–South' : 'East–West'}`
                          : 'Unavailable'}
                    </div>
                    <div className="space-y-2 text-xs text-[var(--uf-text-secondary)] tabular-nums">
                      <div className="flex justify-between">
                        <span>Recommended green</span>
                        <strong className="font-mono text-[var(--uf-primary)]">
                          {rec?.suggestedGreenSeconds !== null && rec?.suggestedGreenSeconds !== undefined
                            ? `${rec.suggestedGreenSeconds}s`
                            : 'Unavailable'}
                        </strong>
                      </div>
                      <div className="flex justify-between">
                        <span>Safety status</span>
                        <strong className="text-[var(--uf-primary)]">
                          {rec?.safetyLabel ?? 'Unavailable'}
                        </strong>
                      </div>
                      <div className="flex justify-between">
                        <span>Data source</span>
                        <strong className="text-[var(--uf-primary)]">
                          {camFreshOnSelected ? 'Camera Observation' : 'Simulation Fallback'}
                        </strong>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-[var(--uf-warning-border)]/50 bg-[var(--uf-warning-bg)]/45 p-5 space-y-3 shadow-[var(--uf-shadow-card)]">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--uf-warning-fg)]">
                      Expected Response · Estimated / Simulated
                    </div>
                    <p className="text-sm font-medium text-[var(--uf-primary)] leading-snug">
                      {rec?.safetyStatus === 'SAFETY_BLOCK_SPILLBACK'
                        ? 'Capping green duration protects the downstream road from worsening spillback.'
                        : rec?.safetyStatus === 'EMERGENCY_PREEMPT'
                          ? 'Holding emergency priority preserves a clear corridor until the vehicle passes.'
                          : rec?.recommendedAxis === 'HOLD'
                            ? 'Demand is balanced; holding current timing avoids unnecessary phase churn.'
                            : `Granting ${rec?.suggestedDeltaSeconds ?? 0}s more green to ${rec?.recommendedAxis === 'NS' ? 'North–South' : 'East–West'} is projected to relieve higher queued demand within safety bounds.`}
                    </p>
                    <p className="text-xs text-[var(--uf-text-secondary)] leading-relaxed">
                      <strong>Important:</strong> Projected outcomes are analytical / simulated estimates only. UrbanFlow does not claim vehicles actually moved or congestion decreased until measured and verified.
                    </p>
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-5 flex flex-wrap items-center justify-between gap-4 shadow-[var(--uf-shadow-card)]">
                  <div className="space-y-0.5">
                    <div className="text-sm font-semibold text-[var(--uf-primary)]">
                      Want to inspect full operational pages?
                    </div>
                    <p className="text-xs text-[var(--uf-text-secondary)]">
                      Jump directly to Signal Control, Bhopal Map, or explore every capability.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenSection('map')}
                      className={BUTTON_SECONDARY}
                    >
                      <MapIcon className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>View on Bhopal Map</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenSection('signals')}
                      className={BUTTON_SECONDARY}
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Open Signal Control</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowCapabilities(true)}
                      className={BUTTON_PRIMARY}
                    >
                      <Compass className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Explore Capabilities</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Stage Navigation Controls */}
            <div className="flex items-center justify-between gap-3 pt-2">
              <button
                type="button"
                disabled={stage === 1}
                onClick={() => setStage((s) => (s > 1 ? ((s - 1) as StageId) : 1))}
                className={`${BUTTON_SECONDARY} disabled:opacity-45`}
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                <span>Previous Stage</span>
              </button>

              {stage < 4 ? (
                <button
                  type="button"
                  onClick={() => setStage((s) => (s < 4 ? ((s + 1) as StageId) : 4))}
                  className={BUTTON_PRIMARY}
                >
                  <span>Next: {STAGES[stage].short}</span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowCapabilities(true)}
                  className={BUTTON_PRIMARY}
                >
                  <span>Explore UrbanFlow Capabilities</span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
            </div>

            {/* Collapsed Technical Details */}
            <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] overflow-hidden">
              <button
                type="button"
                aria-expanded={showTechnicalDetails}
                onClick={() => setShowTechnicalDetails((p) => !p)}
                className="w-full px-5 py-3 flex items-center justify-between text-left text-xs font-medium text-[var(--uf-text-secondary)] hover:bg-[var(--uf-bg)] transition-colors"
              >
                <span>Technical Telemetry &amp; Model Details (Collapsed by default)</span>
                {showTechnicalDetails ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
              {showTechnicalDetails && (
                <div className="border-t border-[var(--uf-border)] bg-[var(--uf-bg)] px-5 py-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-[11px] font-mono text-[var(--uf-text-secondary)]">
                  <div>Model profile: {canonicalAccepted?.activeProfileId ?? cameraContext?.activeProfileId ?? 'bhopal_5class'}</div>
                  <div>Session ID: {canonicalAccepted?.sessionId ?? '—'}</div>
                  <div>Observed at: {stage2MeasuredAtIso ?? '—'}</div>
                  <div>Threshold: {canonicalAccepted ? canonicalAccepted.confidenceThreshold.toFixed(2) : cameraContext ? cameraContext.confidenceThreshold.toFixed(2) : '0.35'}</div>
                  <div>Calibration: {canonicalAccepted?.calibrationReason ?? cameraContext?.calibrationReason ?? 'Uncalibrated'}</div>
                  <div>Mapped junction: {selectedSummary?.intersectionId ?? '—'}</div>
                  <div>Recommendation inputs: {rec?.sourceSummary ?? 'Unavailable'}</div>
                  <div>Safety lock: shadowModeOnly=true · WS 2.0-delta</div>
                </div>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
