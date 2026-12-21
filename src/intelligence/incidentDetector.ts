import type { CvFrameTelemetry } from '../cv/types.ts';

export type IncidentAlertType =
  | 'unusual_buildup'
  | 'potential_blockage'
  | 'sudden_density_increase'
  | 'abnormal_queue_growth'
  | 'possible_spillback'
  | 'camera_feed_degraded';

export type IncidentAlertStatus = 'open' | 'acknowledged' | 'dismissed' | 'escalated';

export interface VideoIncidentAlert {
  id: string;
  type: IncidentAlertType;
  title: string;
  description: string;
  evidence: string;
  recommendedAction: string;
  severity: 'medium' | 'high';
  intersectionId: string;
  intersectionName: string;
  cameraId: string;
  approachDirection: string;
  confidencePct: number;
  detectedAtIso: string;
  frameIndex: number;
  status: IncidentAlertStatus;
  provenance: 'CAMERA_CV_HEURISTIC';
  dataSource: 'UPLOADED_VIDEO_CV' | 'BROWSER_CV_TELEMETRY';
  disclaimer: string;
}

export const CV_INCIDENT_DISCLAIMER =
  'YOLOv8n detects vehicle bounding boxes and tracks only — these alerts flag statistical buildup, queue growth, density jumps, or blockage patterns for operator review and are NOT verified crash or accident detections.';

/**
 * Stateful sliding-window heuristic detector operating strictly on real CV frame telemetry
 * emitted by the browser YOLOv8n ONNX + tracker pipeline.
 */
export class VideoIncidentAnalyzer {
  private history: CvFrameTelemetry[] = [];
  private lastAlertTickByType = new Map<IncidentAlertType, number>();
  private static readonly MAX_HISTORY = 45;
  private static readonly COOLDOWN_FRAMES = 18;

  reset(): void {
    this.history = [];
    this.lastAlertTickByType.clear();
  }

  ingestFrame(params: {
    frame: CvFrameTelemetry;
    intersectionId: string;
    intersectionName: string;
    cameraId: string;
    approachDirection: string;
  }): VideoIncidentAlert[] {
    const { frame, intersectionId, intersectionName, cameraId, approachDirection } = params;
    this.history.push(frame);
    if (this.history.length > VideoIncidentAnalyzer.MAX_HISTORY) {
      this.history.shift();
    }

    const alerts: VideoIncidentAlert[] = [];
    const nowIso = new Date().toISOString();

    const canEmit = (type: IncidentAlertType): boolean => {
      const prev = this.lastAlertTickByType.get(type);
      return prev === undefined || frame.frameIndex - prev >= VideoIncidentAnalyzer.COOLDOWN_FRAMES;
    };

    const recordEmit = (type: IncidentAlertType) => {
      this.lastAlertTickByType.set(type, frame.frameIndex);
    };

    const makeBase = (
      type: IncidentAlertType,
      severity: 'medium' | 'high',
      confidencePct: number,
    ) => ({
      id: `cv-${type}-${frame.frameIndex}-${Date.now()}`,
      type,
      severity,
      intersectionId,
      intersectionName,
      cameraId,
      approachDirection,
      confidencePct,
      detectedAtIso: nowIso,
      frameIndex: frame.frameIndex,
      status: 'open' as const,
      provenance: 'CAMERA_CV_HEURISTIC' as const,
      dataSource: 'UPLOADED_VIDEO_CV' as const,
      disclaimer: CV_INCIDENT_DISCLAIMER,
    });

    // 1. Unusual traffic buildup: active tracks jump sharply above rolling baseline
    if (this.history.length >= 10 && canEmit('unusual_buildup')) {
      const baselineSlice = this.history.slice(0, -4);
      const recentSlice = this.history.slice(-4);
      const baseAvg =
        baselineSlice.reduce((s, f) => s + f.activeTracks.length, 0) / baselineSlice.length;
      const recentAvg =
        recentSlice.reduce((s, f) => s + f.activeTracks.length, 0) / recentSlice.length;
      const spike = recentAvg - baseAvg;
      const pctJump = baseAvg >= 1 ? (spike / baseAvg) * 100 : spike >= 4 ? 100 : 0;

      if (recentAvg >= 6 && (pctJump >= 55 || spike >= 5)) {
        recordEmit('unusual_buildup');
        const conf = Math.min(86, Math.round(52 + Math.min(34, spike * 5)));
        alerts.push({
          ...makeBase('unusual_buildup', recentAvg >= 12 ? 'high' : 'medium', conf),
          title: 'Unusual Vehicle Buildup Pattern',
          description: `Tracked vehicle count rose from baseline ~${baseAvg.toFixed(1)} to ~${recentAvg.toFixed(1)} (+${Math.round(pctJump)}%) on ${intersectionName} (${approachDirection} approach).`,
          evidence: `Baseline mean ${baseAvg.toFixed(1)} tracks vs recent 4-frame mean ${recentAvg.toFixed(1)} tracks (frame #${frame.frameIndex}).`,
          recommendedAction: 'Verify camera preview for platoon surge or lane obstruction before escalating to Incident Log.',
        });
      }
    }

    // 2. Potential road blockage pattern: sustained heavy occupancy with near-zero crossings
    if (this.history.length >= 14 && canEmit('potential_blockage')) {
      const window = this.history.slice(-10);
      const avgTracks = window.reduce((s, f) => s + f.activeTracks.length, 0) / window.length;
      const avgQueueProxy =
        window.reduce((s, f) => s + f.estimatedQueueCount, 0) / window.length;
      const crossingDelta =
        window[window.length - 1].totalCrossings - window[0].totalCrossings;
      const avgSpeed =
        window.reduce((s, f) => s + (f.calibratedAvgSpeedKmh ?? -1), 0) / window.length;
      const slowMoving = avgSpeed >= 0 ? avgSpeed <= 8 : crossingDelta <= 1;

      if (avgTracks >= 5 && avgQueueProxy >= 4 && crossingDelta <= 1 && slowMoving) {
        recordEmit('potential_blockage');
        const conf = Math.min(78, Math.round(48 + Math.min(30, avgQueueProxy * 3)));
        alerts.push({
          ...makeBase('potential_blockage', 'high', conf),
          title: 'Potential Blockage / Stalled Flow Pattern',
          description: `Persistent tracked queue proxy (~${avgQueueProxy.toFixed(1)} veh) with only ${crossingDelta} line crossing${crossingDelta === 1 ? '' : 's'} across 10 frames. Manual verification required.`,
          evidence: `10-frame avg tracks: ${avgTracks.toFixed(1)}, avg queue: ${avgQueueProxy.toFixed(1)}, crossing delta: ${crossingDelta}.`,
          recommendedAction: 'Inspect video feed manually for stalled vehicles or downstream red-back; check alternate routes in Route Planning.',
        });
      }
    }

    // 3. Sudden traffic density increase: detections double between consecutive short windows
    if (this.history.length >= 6 && canEmit('sudden_density_increase')) {
      const prevWin = this.history.slice(-6, -3);
      const currWin = this.history.slice(-3);
      const prevDet = prevWin.reduce((s, f) => s + f.detections.length, 0) / prevWin.length;
      const currDet = currWin.reduce((s, f) => s + f.detections.length, 0) / currWin.length;
      if (currDet >= 8 && currDet >= Math.max(prevDet * 1.9, prevDet + 5)) {
        recordEmit('sudden_density_increase');
        alerts.push({
          ...makeBase('sudden_density_increase', 'medium', 72),
          title: 'Sudden Traffic Density Increase',
          description: `Visible vehicle detections jumped sharply from ~${prevDet.toFixed(1)} to ~${currDet.toFixed(1)} per frame at ${intersectionName}.`,
          evidence: `3-frame detection avg jumped +${Math.round(currDet - prevDet)} vehicles/frame.`,
          recommendedAction: 'Monitor approaching corridor congestion forecast (+15m / +30m) and evaluate adaptive green demand.',
        });
      }
    }

    // 4. Abnormal queue growth: monocular queue rises steadily over 8 frames
    if (this.history.length >= 8 && canEmit('abnormal_queue_growth')) {
      const qStart = this.history[this.history.length - 8].estimatedQueueCount;
      const qEnd = frame.estimatedQueueCount;
      if (qEnd >= 6 && qEnd - qStart >= 4) {
        recordEmit('abnormal_queue_growth');
        alerts.push({
          ...makeBase('abnormal_queue_growth', qEnd >= 10 ? 'high' : 'medium', 70),
          title: 'Abnormal Queue Growth',
          description: `Estimated monocular queue grew from ${qStart} to ${qEnd} vehicles (+${qEnd - qStart}) on ${approachDirection} approach.`,
          evidence: `Queue proxy delta +${qEnd - qStart} over 8 processed frames (latest frame #${frame.frameIndex}).`,
          recommendedAction: 'Review 4-way approach balance and consider escalating if queue persists across two signal cycles.',
        });
      }
    }

    // 5. Possible spillback risk: sustained gridlock-level queue proxy
    if (this.history.length >= 6 && canEmit('possible_spillback')) {
      const recent = this.history.slice(-6);
      const gridlockFrames = recent.filter((f) => f.estimatedQueueCount >= 9).length;
      if (gridlockFrames >= 4) {
        recordEmit('possible_spillback');
        alerts.push({
          ...makeBase('possible_spillback', 'high', 76),
          title: 'Possible Spillback Risk',
          description: `Sustained high queue proxy (>=9 slow/stopped vehicles in ${gridlockFrames}/6 frames) at ${intersectionName}.`,
          evidence: `${gridlockFrames} of last 6 frames exceeded 9 queued tracks.`,
          recommendedAction: 'Verify downstream receiving link occupancy; ensure spillback guard remains active.',
        });
      }
    }

    // 6. Camera feed degradation heuristic (very slow FPS / processing bottleneck)
    if (this.history.length >= 8 && canEmit('camera_feed_degraded')) {
      const recent = this.history.slice(-6);
      const avgProcMs = recent.reduce((s, f) => s + f.inferenceMs, 0) / recent.length;
      if (avgProcMs >= 1200) {
        recordEmit('camera_feed_degraded');
        alerts.push({
          ...makeBase('camera_feed_degraded', 'medium', 92),
          title: 'CV Processing Latency Elevated',
          description: `Browser ONNX inference averaged ${Math.round(avgProcMs)}ms/frame. Lower target FPS or resolution for smoother monitoring.`,
          evidence: `6-frame mean inference latency: ${Math.round(avgProcMs)} ms.`,
          recommendedAction: 'Reduce target processing FPS or close heavy tabs; simulation fallback remains safe.',
          disclaimer: 'Browser performance telemetry from local YOLOv8n ONNX runtime.',
        });
      }
    }

    return alerts;
  }
}
