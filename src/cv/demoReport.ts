import type { CardinalDirection } from '../types/traffic.ts';
import type {
  CalibrationEvaluation,
  CvVehicleClass,
  MovementType,
  VideoMetadata,
} from './types.ts';
import type { CameraDisplayBadge } from './cameraSources.ts';
import type { FourWayJunctionIntelligence } from '../intelligence/fourWayIntelligence.ts';

export interface SignalRecommendationHistoryEntry {
  id: string;
  recordedAtIso: string;
  trigger: 'manual_push' | 'auto_stream' | 'fallback' | 'telemetry_error';
  sequenceNumber: number | null;
  intersectionId: string;
  intersectionName: string;
  cameraId: string;
  dataSource: string;
  appliedToControl: boolean;
  recommendedApproach: CardinalDirection;
  recommendedGreenSec: number;
  demandComparison: Record<CardinalDirection, number>;
  reason: string;
  safetyLock: 'SAFETY_BLOCK_ENFORCED';
}

export interface SessionErrorEntry {
  timestampIso: string;
  stage: 'video' | 'model' | 'inference' | 'telemetry' | 'storage';
  message: string;
}

export interface DemoSessionReport {
  reportVersion: '1.0';
  generatedAtIso: string;
  dataProvenance: {
    city: 'Bhopal';
    sourceBadge: CameraDisplayBadge;
    sourceNote: string;
    controlMode: 'SHADOW_MODE_ONLY';
    municipalCctvConnected: false;
    physicalSignalActuation: false;
  };
  session: {
    intersectionId: string;
    intersectionName: string;
    cameraId: string;
    assignedApproach: CardinalDirection;
    videoFileName: string | null;
    videoMimeType: string | null;
    videoResolution: string | null;
    videoDurationSec: number | null;
    videoFileSizeBytes: number | null;
    processingDurationSec: number;
    processedFrames: number;
    avgProcessingFps: number;
    meanConfidencePct: number;
    totalDetections: number;
    totalCrossings: number;
    maxQueueCount: number;
  };
  model: {
    name: string | null;
    profileId: string | null;
    executionProvider: string | null;
    supportsAutoRickshaw: boolean;
    limitations: string[];
  };
  calibration: {
    valid: boolean;
    metersPerPixel: number | null;
    reason: string;
  };
  counts: {
    byClass: Record<CvVehicleClass, number>;
    byDirection: Record<CardinalDirection, number>;
    directionClassMatrix: Record<CardinalDirection, Record<CvVehicleClass, number>>;
    estimatedMovements: Record<MovementType, number>;
  };
  approachDemand: FourWayJunctionIntelligence['approaches'] | null;
  latestRecommendation: FourWayJunctionIntelligence['recommendation'] | null;
  recommendationHistory: SignalRecommendationHistoryEntry[];
  errors: SessionErrorEntry[];
}

export function buildDemoSessionReport(params: {
  sourceBadge: CameraDisplayBadge;
  intersectionId: string;
  intersectionName: string;
  cameraId: string;
  assignedApproach: CardinalDirection;
  videoMeta: VideoMetadata | null;
  processingDurationSec: number;
  aggregates: {
    processedFrames: number;
    totalDetections: number;
    avgProcessingFps: number;
    meanConfidence: number;
    totalCrossings: number;
    maxQueueCount: number;
    classCounts: Record<CvVehicleClass, number>;
    directionCounts: Record<CardinalDirection, number>;
    directionClassCounts: Record<CardinalDirection, Record<CvVehicleClass, number>>;
    movementCounts: Record<MovementType, number>;
  };
  model: {
    name: string | null;
    profileId: string | null;
    executionProvider: string | null;
    supportsAutoRickshaw: boolean;
    limitations: string[];
  };
  calibrationEval: CalibrationEvaluation;
  fourWayIntel: FourWayJunctionIntelligence | null;
  recommendationHistory: SignalRecommendationHistoryEntry[];
  errors: SessionErrorEntry[];
}): DemoSessionReport {
  const { videoMeta, aggregates, calibrationEval, fourWayIntel } = params;

  return {
    reportVersion: '1.0',
    generatedAtIso: new Date().toISOString(),
    dataProvenance: {
      city: 'Bhopal',
      sourceBadge: params.sourceBadge,
      sourceNote:
        params.sourceBadge === 'LIVE CAMERA'
          ? 'Local permission-based browser webcam stream — NOT municipal CCTV.'
          : params.sourceBadge === 'UPLOADED VIDEO'
            ? 'Client-side inference over an operator-uploaded video file — NOT live municipal CCTV.'
            : 'UrbanFlow Bhopal simulation / fallback telemetry — NOT live municipal sensors.',
      controlMode: 'SHADOW_MODE_ONLY',
      municipalCctvConnected: false,
      physicalSignalActuation: false,
    },
    session: {
      intersectionId: params.intersectionId,
      intersectionName: params.intersectionName,
      cameraId: params.cameraId,
      assignedApproach: params.assignedApproach,
      videoFileName: videoMeta?.fileName ?? null,
      videoMimeType: videoMeta?.mimeType ?? null,
      videoResolution:
        videoMeta && videoMeta.width > 0 && videoMeta.height > 0
          ? `${videoMeta.width}x${videoMeta.height}`
          : null,
      videoDurationSec: videoMeta ? videoMeta.durationSeconds : null,
      videoFileSizeBytes: videoMeta ? videoMeta.fileSizeBytes : null,
      processingDurationSec: Number(Math.max(0, params.processingDurationSec).toFixed(1)),
      processedFrames: aggregates.processedFrames,
      avgProcessingFps: aggregates.avgProcessingFps,
      meanConfidencePct: Number((aggregates.meanConfidence * 100).toFixed(1)),
      totalDetections: aggregates.totalDetections,
      totalCrossings: aggregates.totalCrossings,
      maxQueueCount: aggregates.maxQueueCount,
    },
    model: params.model,
    calibration: {
      valid: calibrationEval.valid,
      metersPerPixel: calibrationEval.metersPerPixel,
      reason: calibrationEval.reason,
    },
    counts: {
      byClass: { ...aggregates.classCounts },
      byDirection: { ...aggregates.directionCounts },
      directionClassMatrix: {
        N: { ...aggregates.directionClassCounts.N },
        S: { ...aggregates.directionClassCounts.S },
        E: { ...aggregates.directionClassCounts.E },
        W: { ...aggregates.directionClassCounts.W },
      },
      estimatedMovements: { ...aggregates.movementCounts },
    },
    approachDemand: fourWayIntel ? fourWayIntel.approaches : null,
    latestRecommendation: fourWayIntel ? fourWayIntel.recommendation : null,
    recommendationHistory: [...params.recommendationHistory],
    errors: [...params.errors],
  };
}

export function formatDemoReportText(report: DemoSessionReport): string {
  const lines: string[] = [
    'URBANFLOW — BHOPAL CV & ADAPTIVE SIGNAL DEMONSTRATION REPORT',
    '============================================================',
    `Generated: ${report.generatedAtIso}`,
    `Source Badge: ${report.dataProvenance.sourceBadge}`,
    `Provenance: ${report.dataProvenance.sourceNote}`,
    `Control Mode: ${report.dataProvenance.controlMode} (SAFETY_BLOCK_ENFORCED)`,
    `Municipal CCTV Connected: NO`,
    '',
    '1. SESSION METADATA',
    `   Intersection: ${report.session.intersectionName} (${report.session.intersectionId})`,
    `   Camera ID: ${report.session.cameraId} | Assigned Approach: ${report.session.assignedApproach}`,
    `   Video File: ${report.session.videoFileName ?? 'None'}`,
    `   Resolution: ${report.session.videoResolution ?? 'N/A'} | Duration: ${report.session.videoDurationSec ?? 0}s`,
    `   Processing Duration: ${report.session.processingDurationSec}s`,
    `   Frames Processed: ${report.session.processedFrames} | Avg FPS: ${report.session.avgProcessingFps}`,
    `   Total Detections: ${report.session.totalDetections} | Unique Line Crossings: ${report.session.totalCrossings}`,
    `   Mean Confidence: ${report.session.meanConfidencePct}% | Peak Queue Proxy: ${report.session.maxQueueCount}`,
    '',
    '2. MODEL & CALIBRATION',
    `   Model: ${report.model.name ?? 'Not loaded'} (${report.model.executionProvider ?? 'unloaded'})`,
    `   Profile: ${report.model.profileId ?? 'N/A'} | Auto-Rickshaw Native: ${report.model.supportsAutoRickshaw ? 'YES' : 'NO'}`,
    `   Calibration Valid: ${report.calibration.valid ? 'YES' : 'NO'} (${report.calibration.reason})`,
    '',
    '3. VEHICLE-CLASS CROSSING TOTALS',
    `   car=${report.counts.byClass.car}, motorcycle=${report.counts.byClass.motorcycle}, bus=${report.counts.byClass.bus}, truck=${report.counts.byClass.truck}, bicycle=${report.counts.byClass.bicycle}`,
    '',
    '4. DIRECTION-WISE CROSSING COUNTS',
    `   N=${report.counts.byDirection.N}, S=${report.counts.byDirection.S}, E=${report.counts.byDirection.E}, W=${report.counts.byDirection.W}`,
    '',
    '5. APPROACH DEMAND SNAPSHOT',
  ];

  if (report.approachDemand) {
    for (const dir of ['N', 'S', 'E', 'W'] as const) {
      const a = report.approachDemand[dir];
      lines.push(
        `   ${dir} (${a.label}): count=${a.vehicleCount}, queue=${a.estimatedQueueLength}, density=${a.trafficDensityPct}%, demand=${a.demandScore}, src=${a.dataSource}`,
      );
    }
  } else {
    lines.push('   No approach demand snapshot available.');
  }

  lines.push('', '6. LATEST SIGNAL RECOMMENDATION');
  if (report.latestRecommendation) {
    const r = report.latestRecommendation;
    lines.push(
      `   Next Phase: ${r.nextPhase} (${r.recommendedApproach} Priority, ${r.recommendedGreenSec}s)`,
      `   Reason: ${r.reason}`,
      `   Clearance: ${r.clearanceConstraints} | Lock: ${r.safetyLock}`,
    );
  } else {
    lines.push('   None recorded.');
  }

  lines.push('', `7. RECOMMENDATION HISTORY (${report.recommendationHistory.length} events)`);
  if (report.recommendationHistory.length === 0) {
    lines.push('   No telemetry-driven recommendations recorded in this session.');
  } else {
    for (const entry of report.recommendationHistory.slice(0, 20)) {
      lines.push(
        `   [${entry.recordedAtIso}] ${entry.trigger} seq=${entry.sequenceNumber ?? '—'} src=${entry.dataSource} -> ${entry.recommendedApproach} ${entry.recommendedGreenSec}s (${entry.reason})`,
      );
    }
  }

  lines.push('', `8. PROCESSING ERRORS (${report.errors.length})`);
  if (report.errors.length === 0) {
    lines.push('   None.');
  } else {
    for (const err of report.errors) {
      lines.push(`   [${err.timestampIso}] (${err.stage}) ${err.message}`);
    }
  }

  lines.push(
    '',
    'DISCLAIMER: Genuine session telemetry only. Uncalibrated speeds are suppressed.',
    'Do not interpret uploaded-video detections as live municipal CCTV.',
  );

  return lines.join('\n');
}

export function triggerTextDownload(content: string, fileName: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
