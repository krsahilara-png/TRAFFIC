import { BHOPAL_NETWORK } from '../traffic/bhopalNetwork.ts';
import type { CityNetworkDefinition } from '../cities/types.ts';
import type {
  ActiveClosureInfo,
  CardinalDirection,
  CongestionLevel,
  IntersectionNode,
  RoadSegment,
  SegmentMetrics,
  SignalState,
} from '../types/traffic.ts';
import type {
  CameraDerivedTrafficEstimate,
  CameraProcessingStatus,
  CameraTelemetryPacket,
  ControlDataSource,
  DownstreamArrivalForecast,
  IntersectionTrafficStateEstimate,
  TelemetryIngestionResult,
} from './types.ts';

export const DEFAULT_STALE_TELEMETRY_SEC = 15;
export const MIN_USABLE_CONFIDENCE = 0.45;
export const MAX_FUTURE_CLOCK_SKEW_SEC = 5;

export const PERSPECTIVE_LIMITATION_NOTE =
  'Monocular bounding-box counts are perspective-foreshortened estimates, not exact physical queue lengths; occlusion and camera angle introduce bounded uncertainty.';

interface StoredCameraRecord {
  packet: CameraTelemetryPacket;
  receivedAtMs: number;
  measuredAtMs: number;
  lastSequenceNumber: number | null;
  lastSignature: string;
  health: CameraProcessingStatus;
  fallbackActive: boolean;
  fallbackReason: string | null;
}

function congestionToOccupancyFloor(level: CongestionLevel): number {
  switch (level) {
    case 'gridlock':
      return 88;
    case 'heavy':
      return 68;
    case 'moderate':
      return 42;
    case 'free':
    default:
      return 15;
  }
}

function directionToAxis(dir: CardinalDirection): 'NS' | 'EW' {
  return dir === 'N' || dir === 'S' ? 'NS' : 'EW';
}

function computePayloadSignature(packet: CameraTelemetryPacket): string {
  const dc = packet.directionCounts;
  return [
    packet.cameraId,
    packet.intersectionId,
    packet.measuredAtIso,
    packet.totalCrossings,
    packet.estimatedQueueCount,
    dc.N,
    dc.S,
    dc.E,
    dc.W,
  ].join('|');
}

/**
 * Stateful per-session Camera Telemetry Pipeline, Traffic State Estimator, and
 * Predictive Downstream Arrival Forecaster.
 *
 * Guarantees:
 * - Rejects invalid, duplicate, stale, future-dated, or error-status telemetry.
 * - Low-confidence measurements never override safe simulation control.
 * - Missing or failed camera telemetry automatically falls back to SIMULATION
 *   and is NEVER interpreted as an empty road.
 * - Uncalibrated cameras strictly suppress speed values (null) and never feed speed into ETA/arrivals.
 */
export class CameraTelemetryManager {
  private records = new Map<string, StoredCameraRecord>();
  private staleThresholdSec: number;
  private rejectedCount = 0;
  private lastRejectionReason: string | null = null;
  private cityIntersectionsById: Map<string, IntersectionNode>;
  private citySegments: readonly RoadSegment[];
  private cityName: string;

  constructor(staleThresholdSec = DEFAULT_STALE_TELEMETRY_SEC, city?: CityNetworkDefinition) {
    this.staleThresholdSec = staleThresholdSec;
    const intersections = city?.intersections ?? BHOPAL_NETWORK.intersections;
    this.cityIntersectionsById = new Map(intersections.map((n) => [n.id, n]));
    this.citySegments = city?.segments ?? BHOPAL_NETWORK.segments;
    this.cityName = city?.displayName ?? 'Bhopal';
  }

  public getStaleThresholdSec(): number {
    return this.staleThresholdSec;
  }

  public getRejectedCount(): number {
    return this.rejectedCount;
  }

  public getLastRejectionReason(): string | null {
    return this.lastRejectionReason;
  }

  public reset(): void {
    this.records.clear();
    this.rejectedCount = 0;
    this.lastRejectionReason = null;
  }

  private recordRejection(reason: string): void {
    this.rejectedCount += 1;
    this.lastRejectionReason = reason;
  }

  /**
   * Validates and ingests a camera telemetry packet from Module 4.
   */
  public ingest(
    rawPacket: CameraTelemetryPacket,
    nowMs = Date.now(),
  ): TelemetryIngestionResult {
    if (!this.cityIntersectionsById.has(rawPacket.intersectionId)) {
      const msg = `Rejected telemetry: unknown ${this.cityName} intersection "${rawPacket.intersectionId}".`;
      this.recordRejection(msg);
      return {
        accepted: false,
        appliedToControl: false,
        reason: 'INVALID_INTERSECTION',
        message: msg,
        activeSource: 'SIMULATION',
      };
    }

    // Strictly suppress speed whenever camera calibration is unavailable
    const packet: CameraTelemetryPacket = {
      ...rawPacket,
      directionCounts: { ...rawPacket.directionCounts },
      calibrated: Boolean(rawPacket.calibrated),
      calibratedAvgSpeedKmh:
        rawPacket.calibrated &&
        rawPacket.calibratedAvgSpeedKmh !== null &&
        Number.isFinite(rawPacket.calibratedAvgSpeedKmh) &&
        rawPacket.calibratedAvgSpeedKmh >= 0
          ? Number(rawPacket.calibratedAvgSpeedKmh.toFixed(1))
          : null,
      dataSource: 'REAL_CV_INFERENCE',
    };

    const existing = this.records.get(packet.intersectionId);

    // Camera-reported error or disconnection immediately triggers safe SIMULATION fallback
    if (
      packet.processingStatus === 'disconnected' ||
      packet.processingStatus === 'inference_error'
    ) {
      const fallbackReason =
        packet.processingStatus === 'disconnected'
          ? `Camera ${packet.cameraId} disconnected — reverted to safe SIMULATION baseline (not treated as empty road).`
          : `Camera ${packet.cameraId} reported inference error — reverted to safe SIMULATION baseline.`;
      this.records.set(packet.intersectionId, {
        packet,
        receivedAtMs: nowMs,
        measuredAtMs: nowMs,
        lastSequenceNumber: packet.sequenceNumber ?? existing?.lastSequenceNumber ?? null,
        lastSignature: computePayloadSignature(packet),
        health: packet.processingStatus,
        fallbackActive: true,
        fallbackReason,
      });
      this.recordRejection(fallbackReason);
      return {
        accepted: true,
        appliedToControl: false,
        reason: 'CAMERA_ERROR_STATUS',
        message: fallbackReason,
        activeSource: 'SIMULATION',
      };
    }

    const measuredAtMs = Date.parse(packet.measuredAtIso);
    if (!Number.isFinite(measuredAtMs)) {
      const msg = `Rejected telemetry from ${packet.cameraId}: invalid measuredAtIso timestamp.`;
      this.recordRejection(msg);
      return {
        accepted: false,
        appliedToControl: false,
        reason: 'INVALID_SCHEMA',
        message: msg,
        activeSource: 'SIMULATION',
      };
    }

    const ageSec = (nowMs - measuredAtMs) / 1000;
    if (ageSec < -MAX_FUTURE_CLOCK_SKEW_SEC) {
      const msg = `Rejected telemetry from ${packet.cameraId}: timestamp is ${Math.abs(ageSec).toFixed(1)}s in the future.`;
      this.recordRejection(msg);
      return {
        accepted: false,
        appliedToControl: false,
        reason: 'FUTURE_TIMESTAMP',
        message: msg,
        activeSource: existing && !existing.fallbackActive ? 'REAL_CV_INFERENCE' : 'SIMULATION',
      };
    }

    if (ageSec > this.staleThresholdSec) {
      const msg = `Rejected stale telemetry from ${packet.cameraId} (age ${ageSec.toFixed(1)}s > ${this.staleThresholdSec}s limit).`;
      this.recordRejection(msg);
      if (existing) {
        existing.health = 'stale';
        existing.fallbackActive = true;
        existing.fallbackReason = msg;
      }
      return {
        accepted: false,
        appliedToControl: false,
        reason: 'STALE_TELEMETRY',
        message: msg,
        activeSource: 'SIMULATION',
      };
    }

    const signature = computePayloadSignature(packet);
    if (existing && existing.packet.cameraId === packet.cameraId) {
      if (
        packet.sequenceNumber !== undefined &&
        existing.lastSequenceNumber !== null &&
        packet.sequenceNumber <= existing.lastSequenceNumber
      ) {
        const msg = `Rejected duplicate or out-of-order telemetry from ${packet.cameraId} (seq ${packet.sequenceNumber} <= ${existing.lastSequenceNumber}).`;
        this.recordRejection(msg);
        return {
          accepted: false,
          appliedToControl: false,
          reason: 'DUPLICATE_TELEMETRY',
          message: msg,
          activeSource: existing.fallbackActive ? 'SIMULATION' : 'REAL_CV_INFERENCE',
        };
      }
      if (packet.sequenceNumber === undefined && existing.lastSignature === signature) {
        const msg = `Rejected duplicate telemetry payload from ${packet.cameraId} at ${packet.measuredAtIso}.`;
        this.recordRejection(msg);
        return {
          accepted: false,
          appliedToControl: false,
          reason: 'DUPLICATE_TELEMETRY',
          message: msg,
          activeSource: existing.fallbackActive ? 'SIMULATION' : 'REAL_CV_INFERENCE',
        };
      }
    }

    // Low-confidence measurement check: store diagnostic state but DO NOT apply to signal control
    if (packet.meanConfidence < MIN_USABLE_CONFIDENCE) {
      const reason = `Low CV detection confidence (${(packet.meanConfidence * 100).toFixed(0)}% < ${(MIN_USABLE_CONFIDENCE * 100).toFixed(0)}%) — safe fallback to SIMULATION baseline.`;
      this.records.set(packet.intersectionId, {
        packet,
        receivedAtMs: nowMs,
        measuredAtMs,
        lastSequenceNumber: packet.sequenceNumber ?? existing?.lastSequenceNumber ?? null,
        lastSignature: signature,
        health: 'degraded',
        fallbackActive: true,
        fallbackReason: reason,
      });
      this.recordRejection(reason);
      return {
        accepted: true,
        appliedToControl: false,
        reason: 'LOW_CONFIDENCE',
        message: reason,
        activeSource: 'SIMULATION',
      };
    }

    this.records.set(packet.intersectionId, {
      packet,
      receivedAtMs: nowMs,
      measuredAtMs,
      lastSequenceNumber: packet.sequenceNumber ?? existing?.lastSequenceNumber ?? null,
      lastSignature: signature,
      health: 'active',
      fallbackActive: false,
      fallbackReason: null,
    });

    return {
      accepted: true,
      appliedToControl: true,
      message: `Validated REAL_CV_INFERENCE telemetry from ${packet.cameraId} applied to ${packet.intersectionId}.`,
      activeSource: 'REAL_CV_INFERENCE',
    };
  }

  /**
   * Explicitly records camera disconnection or inference failure and falls back to safe SIMULATION control.
   */
  public reportCameraFailure(params: {
    intersectionId: string;
    cameraId: string;
    status: 'disconnected' | 'inference_error' | 'stale' | 'idle';
    reason?: string;
    nowMs?: number;
  }): TelemetryIngestionResult {
    const nowMs = params.nowMs ?? Date.now();
    if (!this.cityIntersectionsById.has(params.intersectionId)) {
      return {
        accepted: false,
        appliedToControl: false,
        reason: 'INVALID_INTERSECTION',
        message: `Unknown ${this.cityName} intersectionId: ${params.intersectionId}`,
        activeSource: 'SIMULATION',
      };
    }

    const existing = this.records.get(params.intersectionId);
    const fallbackReason =
      params.reason ??
      `Camera ${params.cameraId} status=${params.status} — automatic fallback to SIMULATION (missing detections are not treated as empty road).`;

    if (existing) {
      existing.health = params.status;
      existing.fallbackActive = true;
      existing.fallbackReason = fallbackReason;
    } else {
      this.records.set(params.intersectionId, {
        packet: {
          cameraId: params.cameraId,
          intersectionId: params.intersectionId,
          approachDirection: 'N',
          sourceModel: 'Unavailable',
          videoFileName: 'none',
          processingStatus: params.status,
          directionCounts: { N: 0, S: 0, E: 0, W: 0 },
          flowVehPerHr: 0,
          totalCrossings: 0,
          estimatedQueueCount: 0,
          activeVehicleCount: 0,
          congestionLevel: 'free',
          meanConfidence: 0,
          calibrated: false,
          calibratedAvgSpeedKmh: null,
          measuredAtIso: new Date(nowMs).toISOString(),
          dataSource: 'REAL_CV_INFERENCE',
        },
        receivedAtMs: nowMs,
        measuredAtMs: nowMs,
        lastSequenceNumber: null,
        lastSignature: `${params.cameraId}|failure|${nowMs}`,
        health: params.status,
        fallbackActive: true,
        fallbackReason,
      });
    }

    return {
      accepted: true,
      appliedToControl: false,
      reason: 'CAMERA_ERROR_STATUS',
      message: fallbackReason,
      activeSource: 'SIMULATION',
    };
  }

  /**
   * Periodic staleness sweep executed on every simulation step.
   * Automatically reverts expired CV feeds to safe SIMULATION without zeroing simulated queues.
   */
  public evaluateFreshness(nowMs = Date.now()): void {
    for (const rec of this.records.values()) {
      if (rec.health === 'active') {
        const ageSec = Math.max(0, (nowMs - rec.measuredAtMs) / 1000);
        if (ageSec > this.staleThresholdSec) {
          rec.health = 'stale';
          rec.fallbackActive = true;
          rec.fallbackReason = `Camera ${rec.packet.cameraId} telemetry stale (${ageSec.toFixed(1)}s > ${this.staleThresholdSec}s) — safe fallback to SIMULATION.`;
        }
      }
    }
  }

  public getActivePacket(intersectionId: string): CameraTelemetryPacket | null {
    const rec = this.records.get(intersectionId);
    if (!rec || rec.fallbackActive || rec.health !== 'active') return null;
    return rec.packet;
  }

  /**
   * Computes a downstream receiving-occupancy override floor when a downstream neighbor
   * has fresh, high-confidence CV congestion measurements.
   */
  public getCameraInformedDownstreamOccupancy(
    intersectionId: string,
    axis: 'NS' | 'EW',
    simulatedDownstreamOcc: number,
  ): { occupancyPct: number; cameraContributed: boolean } {
    let maxOcc = simulatedDownstreamOcc;
    let cameraContributed = false;

    for (const seg of this.citySegments) {
      if (seg.axis !== axis) continue;
      let neighborId: string | null = null;
      if (seg.fromId === intersectionId) neighborId = seg.toId;
      else if (seg.bidirectional && seg.toId === intersectionId) neighborId = seg.fromId;
      if (!neighborId) continue;

      const downstreamRec = this.records.get(neighborId);
      if (downstreamRec && !downstreamRec.fallbackActive && downstreamRec.health === 'active') {
        const cvFloor = congestionToOccupancyFloor(downstreamRec.packet.congestionLevel);
        // Scale downstream camera occupancy by confidence so low-certainty readings don't over-gate
        const confidenceAdjustedOcc = Math.round(
          cvFloor * (0.65 + 0.35 * downstreamRec.packet.meanConfidence),
        );
        if (confidenceAdjustedOcc > maxOcc) {
          maxOcc = Math.min(100, confidenceAdjustedOcc);
          cameraContributed = true;
        }
      }
    }

    return { occupancyPct: maxOcc, cameraContributed };
  }

  /**
   * Builds the per-intersection Traffic State Estimate (Requirement 2), explicitly
   * separating camera-derived measurements from the simulated baseline and propagating
   * perspective + confidence uncertainty.
   */
  public estimateTrafficState(params: {
    signal: SignalState;
    simulatedDownstreamNsOcc: number;
    simulatedDownstreamEwOcc: number;
    nowMs?: number;
  }): IntersectionTrafficStateEstimate {
    const { signal, simulatedDownstreamNsOcc, simulatedDownstreamEwOcc, nowMs = Date.now() } = params;
    const rec = this.records.get(signal.intersectionId);

    const nsDown = this.getCameraInformedDownstreamOccupancy(
      signal.intersectionId,
      'NS',
      simulatedDownstreamNsOcc,
    );
    const ewDown = this.getCameraInformedDownstreamOccupancy(
      signal.intersectionId,
      'EW',
      simulatedDownstreamEwOcc,
    );

    const simulatedBaseline = {
      queueByAxis: { ...signal.queueByAxis },
      downstreamReceivingCapacityPct: {
        NS: Math.max(0, Math.round(100 - simulatedDownstreamNsOcc)),
        EW: Math.max(0, Math.round(100 - simulatedDownstreamEwOcc)),
      },
      occupancyPct: signal.occupancyPct,
    };

    const fusedReceivingCapacity = {
      NS: Math.max(0, Math.round(100 - nsDown.occupancyPct)),
      EW: Math.max(0, Math.round(100 - ewDown.occupancyPct)),
    };

    const isManual = signal.controlMode === 'manual';

    if (!rec) {
      const sourceUsed: ControlDataSource = isManual ? 'MANUAL' : 'SIMULATION';
      return {
        intersectionId: signal.intersectionId,
        cameraId: null,
        approachDirection: null,
        activeControlSource: sourceUsed,
        cameraHealth: 'idle',
        fallbackActive: false,
        fallbackReason: null,
        lastCameraMeasuredAtIso: null,
        telemetryAgeSec: null,
        confidence: 0,
        uncertaintyPct: 0,
        perspectiveLimitationNote: PERSPECTIVE_LIMITATION_NOTE,
        calibrationAvailable: false,
        calibratedSpeedKmh: null,
        cameraDerived: null,
        simulatedBaseline,
        fusedControlDemand: {
          NS: signal.queueByAxis.NS,
          EW: signal.queueByAxis.EW,
          downstreamReceivingCapacityPct: fusedReceivingCapacity,
          sourceUsed,
        },
      };
    }

    const ageSec = Number(Math.max(0, (nowMs - rec.measuredAtMs) / 1000).toFixed(1));
    const staleNow = rec.health === 'active' && ageSec > this.staleThresholdSec;
    const effectiveHealth: CameraProcessingStatus = staleNow ? 'stale' : rec.health;
    const fallbackActive = rec.fallbackActive || staleNow || effectiveHealth !== 'active';
    const fallbackReason = staleNow
      ? `Camera ${rec.packet.cameraId} telemetry stale (${ageSec}s > ${this.staleThresholdSec}s) — safe fallback to SIMULATION.`
      : rec.fallbackReason;

    const p = rec.packet;
    const totalDirCounts = p.directionCounts.N + p.directionCounts.S + p.directionCounts.E + p.directionCounts.W;
    const totalFlow = Math.max(0, p.flowVehPerHr);

    // Distribute observed flow across N/S/E/W proportionally to directional line crossings
    // (or primary camera approach direction when crossings haven't accumulated yet)
    const dirFlow: Record<CardinalDirection, number> = { N: 0, S: 0, E: 0, W: 0 };
    if (totalDirCounts > 0) {
      for (const dir of ['N', 'S', 'E', 'W'] as const) {
        dirFlow[dir] = Math.round((p.directionCounts[dir] / totalDirCounts) * totalFlow);
      }
    } else if (totalFlow > 0) {
      dirFlow[p.approachDirection] = Math.round(totalFlow);
    }

    const nsFlowHr = dirFlow.N + dirFlow.S;
    const ewFlowHr = dirFlow.E + dirFlow.W;
    const nsArrivalMin = Number((nsFlowHr / 60).toFixed(2));
    const ewArrivalMin = Number((ewFlowHr / 60).toFixed(2));

    // Propagate monocular perspective & confidence uncertainty (never claim 0% uncertainty for CV!)
    const confidenceUncertainty = (1 - p.meanConfidence) * 45;
    const ageUncertainty = Math.min(20, (ageSec / Math.max(1, this.staleThresholdSec)) * 18);
    const calibrationPenalty = p.calibrated ? 0 : 12;
    const monocularPerspectiveFloor = 15;
    const uncertaintyPct = Math.min(
      85,
      Math.round(monocularPerspectiveFloor + confidenceUncertainty + ageUncertainty + calibrationPenalty),
    );

    // Bounded physical queue range reflecting perspective foreshortening & rear-vehicle occlusion
    const rawQ = p.estimatedQueueCount;
    const lowerQ = Math.max(0, Math.floor(rawQ * (1 - uncertaintyPct / 200)));
    const upperQ = Math.ceil(rawQ * (1 + uncertaintyPct / 115));

    // Attribute queue pressure across axes using observed crossings (or camera approach axis)
    const nsShare =
      totalDirCounts > 0
        ? (p.directionCounts.N + p.directionCounts.S) / totalDirCounts
        : directionToAxis(p.approachDirection) === 'NS'
          ? 1
          : 0;
    const ewShare = 1 - nsShare;

    // Confidence-discounted queue pressure index (includes arrival rate pressure)
    const certaintyScale = Math.max(0.35, 1 - uncertaintyPct / 150);
    const nsQueuePressure = Number(
      ((rawQ * nsShare + nsArrivalMin * 0.45) * certaintyScale).toFixed(2),
    );
    const ewQueuePressure = Number(
      ((rawQ * ewShare + ewArrivalMin * 0.45) * certaintyScale).toFixed(2),
    );

    const nsDemandScore = Number((nsQueuePressure + nsArrivalMin * 0.6).toFixed(2));
    const ewDemandScore = Number((ewQueuePressure + ewArrivalMin * 0.6).toFixed(2));

    const cameraDerived: CameraDerivedTrafficEstimate | null =
      effectiveHealth === 'disconnected' || effectiveHealth === 'inference_error'
        ? null
        : {
            directionalFlowVehPerHr: dirFlow,
            arrivalRateVehPerMin: { NS: nsArrivalMin, EW: ewArrivalMin },
            queuePressureIndex: { NS: nsQueuePressure, EW: ewQueuePressure },
            perspectiveAdjustedQueueRange: [lowerQ, upperQ],
            rawBoxQueueCount: rawQ,
            approachDemandScore: { NS: nsDemandScore, EW: ewDemandScore },
            approxCongestionLevel: p.congestionLevel,
            activeVehicleCount: p.activeVehicleCount,
            totalCrossings: p.totalCrossings,
          };

    // Determine authoritative active source & fused demand for the adaptive signal controller
    let activeControlSource: ControlDataSource;
    let fusedNS = signal.queueByAxis.NS;
    let fusedEW = signal.queueByAxis.EW;

    if (isManual) {
      activeControlSource = 'MANUAL';
    } else if (!fallbackActive && cameraDerived) {
      activeControlSource = 'REAL_CV_INFERENCE';
      // Blend confidence-weighted CV demand while preserving simulated floor so
      // partial camera occlusion or single-approach FOV never makes an occupied cross-axis look empty!
      const freshnessFactor = Math.max(0.35, 1 - ageSec / (this.staleThresholdSec * 1.4));
      const cvWeight = Math.max(0.35, Math.min(0.8, p.meanConfidence * freshnessFactor));
      const primaryAxis = directionToAxis(p.approachDirection);

      const cvAxisContributionNs = cameraDerived.approachDemandScore.NS;
      const cvAxisContributionEw = cameraDerived.approachDemandScore.EW;

      if (nsShare > 0 || primaryAxis === 'NS') {
        fusedNS = Number(
          Math.max(
            signal.queueByAxis.NS * 0.6,
            signal.queueByAxis.NS * (1 - cvWeight * 0.4) + cvAxisContributionNs * cvWeight,
          ).toFixed(2),
        );
      }
      if (ewShare > 0 || primaryAxis === 'EW') {
        fusedEW = Number(
          Math.max(
            signal.queueByAxis.EW * 0.6,
            signal.queueByAxis.EW * (1 - cvWeight * 0.4) + cvAxisContributionEw * cvWeight,
          ).toFixed(2),
        );
      }
    } else {
      activeControlSource = 'SIMULATION';
    }

    return {
      intersectionId: signal.intersectionId,
      cameraId: p.cameraId,
      approachDirection: p.approachDirection,
      activeControlSource,
      cameraHealth: effectiveHealth,
      fallbackActive,
      fallbackReason,
      lastCameraMeasuredAtIso: p.measuredAtIso,
      telemetryAgeSec: ageSec,
      confidence: p.meanConfidence,
      uncertaintyPct,
      perspectiveLimitationNote: PERSPECTIVE_LIMITATION_NOTE,
      calibrationAvailable: p.calibrated && p.calibratedAvgSpeedKmh !== null,
      calibratedSpeedKmh: p.calibrated ? p.calibratedAvgSpeedKmh : null,
      cameraDerived,
      simulatedBaseline,
      fusedControlDemand: {
        NS: fusedNS,
        EW: fusedEW,
        downstreamReceivingCapacityPct: fusedReceivingCapacity,
        sourceUsed: activeControlSource,
      },
    };
  }

  /**
   * Predicts vehicle arrival patterns at neighboring downstream intersections (Requirement 3).
   * - Uses calibrated CV speed ONLY when valid calibration is available.
   * - Falls back cleanly to segment posted/simulated speed when uncalibrated or stale.
   * - Propagates travel-time uncertainty from confidence, calibration, and signal phases.
   */
  public predictDownstreamArrivals(params: {
    trafficStates: Record<string, IntersectionTrafficStateEstimate>;
    signals: Record<string, SignalState>;
    segmentMetrics: Record<string, SegmentMetrics>;
    closures: Map<string, ActiveClosureInfo>;
  }): DownstreamArrivalForecast[] {
    const { trafficStates, signals, segmentMetrics, closures } = params;
    const forecasts: DownstreamArrivalForecast[] = [];

    for (const state of Object.values(trafficStates)) {
      // Produce predictive arrival forecasts for every intersection that has camera state (active or fallback)
      if (!state.cameraId) continue;
      const originSignal = signals[state.intersectionId];
      if (!originSignal) continue;

      const outgoingEdges: Array<{ seg: RoadSegment; toId: string }> = [];
      for (const seg of this.citySegments) {
        if (closures.get(seg.id)?.severity === 'full') continue;
        if (seg.fromId === state.intersectionId) {
          outgoingEdges.push({ seg, toId: seg.toId });
        } else if (seg.bidirectional && seg.toId === state.intersectionId) {
          outgoingEdges.push({ seg, toId: seg.fromId });
        }
      }

      for (const { seg, toId } of outgoingEdges) {
        const targetSignal = signals[toId];
        if (!targetSignal) continue;
        const segMetric = segmentMetrics[seg.id];
        const partialFactor = closures.get(seg.id)?.severity === 'partial' ? 0.5 : 1.0;

        const useCv =
          state.activeControlSource === 'REAL_CV_INFERENCE' &&
          !state.fallbackActive &&
          state.cameraDerived !== null;

        // STRICT CALIBRATION GATE: NEVER use uncalibrated speed!
        const hasCalibratedSpeed =
          useCv &&
          state.calibrationAvailable &&
          state.calibratedSpeedKmh !== null &&
          state.calibratedSpeedKmh >= 5;

        const fallbackSpeedKmh = Math.max(
          10,
          (segMetric?.avgSpeedKmh && segMetric.avgSpeedKmh > 0
            ? segMetric.avgSpeedKmh
            : seg.speedLimitKmh) * partialFactor,
        );

        const speedSourceUsed: DownstreamArrivalForecast['speedSourceUsed'] = hasCalibratedSpeed
          ? 'CALIBRATED_CV'
          : 'POSTED_SPEED_BPR_FALLBACK';
        const speedUsedKmh = Number(
          (hasCalibratedSpeed
            ? Math.min(seg.speedLimitKmh * 1.15, Math.max(8, state.calibratedSpeedKmh!))
            : fallbackSpeedKmh
          ).toFixed(1),
        );

        // Origin release gate factor based on current signal phase on this segment's axis
        const originReleaseFactor =
          originSignal.phase === 'GREEN' && originSignal.activeAxis === seg.axis
            ? 1.0
            : originSignal.phase === 'YELLOW' && originSignal.activeAxis === seg.axis
              ? 0.45
              : 0.25;

        // Observed arrival rate from CV (if active) or simulated segment flow (if fallback)
        const baseRatePerMin = useCv
          ? state.cameraDerived!.arrivalRateVehPerMin[seg.axis]
          : Number(((segMetric?.flowVehPerHour ?? 0) / 60).toFixed(2));

        const predictedArrivalRateVehPerMin = Number(
          (baseRatePerMin * originReleaseFactor).toFixed(2),
        );
        const expectedVehiclesNext30s = Number((predictedArrivalRateVehPerMin * 0.5).toFixed(1));

        const baseTravelSec = seg.lengthMeters / Math.max(1, (speedUsedKmh * 1000) / 3600);
        // Add expected downstream signal wait contribution
        const targetWaitFactor =
          targetSignal.phase === 'GREEN' && targetSignal.activeAxis === seg.axis ? 0.15 : 0.45;
        const estimatedTravelTimeSec = Math.round(
          baseTravelSec + targetSignal.remainingSeconds * targetWaitFactor,
        );

        // Propagate uncertainty: base signal dispersion + CV uncertainty + extra uncertainty when uncalibrated
        const relativeUncertainty =
          (hasCalibratedSpeed ? 0.12 : 0.28) +
          (useCv ? (state.uncertaintyPct / 100) * 0.35 : 0.25);
        const travelTimeUncertaintySec = Math.max(
          4,
          Math.round(estimatedTravelTimeSec * relativeUncertainty),
        );

        forecasts.push({
          fromIntersectionId: state.intersectionId,
          toIntersectionId: toId,
          segmentId: seg.id,
          axis: seg.axis,
          distanceMeters: seg.lengthMeters,
          speedSourceUsed,
          speedUsedKmh,
          predictedArrivalRateVehPerMin,
          expectedVehiclesNext30s,
          estimatedTravelTimeSec,
          travelTimeUncertaintySec,
          signalPhaseAtOrigin: originSignal.phase,
          signalPhaseAtTarget: targetSignal.phase,
          dataSource: useCv ? 'REAL_CV_INFERENCE' : 'SIMULATION',
          staleOrFallback: !useCv,
        });
      }
    }

    return forecasts;
  }
}
