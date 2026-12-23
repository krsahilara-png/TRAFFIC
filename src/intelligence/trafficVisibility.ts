import {
  MAX_GREEN_SECONDS,
  MIN_GREEN_SECONDS,
  YELLOW_CLEARANCE_SECONDS,
  ALL_RED_CLEARANCE_SECONDS,
} from '../simulation/algorithms.ts';
import type {
  AnonymousVehicleTrack,
  CalibrationEvaluation,
  LineCrossingEvent,
} from '../cv/types.ts';
import type {
  BhopalNetworkGraph,
  CardinalDirection,
  CongestionLevel,
  RoadSegment,
  SignalPhase,
  SimulationSnapshot,
  VehicleClass,
} from '../types/traffic.ts';
import {
  classifyStandardRoadStatus,
  isObservationStale,
  isValidFiniteNumber,
  isValidTimestampIso,
  STALE_OBSERVATION_THRESHOLD_SEC,
  type StandardProvenance,
  type StandardizedRoadStatus,
} from './dataQuality.ts';

/**
 * Average physical spacing (vehicle length + stopped headway gap) used for queue-length
 * estimation ONLY when valid camera calibration exists. Never used to invent uncalibrated meters.
 */
export const DEFAULT_QUEUED_VEHICLE_SPACING_M = 6.5;

const SIM_VEHICLE_LENGTH_M: Record<VehicleClass, number> = {
  two_wheeler: 2.5,
  car: 4.5,
  auto: 3.2,
  bus: 11.0,
  ambulance: 6.0,
  fire_tender: 9.0,
};

const SIM_STOPPED_GAP_M = 2.0;

/**
 * Differentiates detected vehicles, moving vehicles, stopped/slow vehicles,
 * queued vehicles, and physical queue length in metres.
 */
export interface QueueBreakdown {
  detectedCount: number;
  confirmedCount: number;
  tentativeCount: number;
  movingCount: number;
  stoppedOrSlowCount: number;
  estimatedQueueVehicles: number;
  estimatedQueueLengthMeters: number | null;
  calibrationAvailable: boolean;
  lengthStatusNote: string;
  source: StandardProvenance;
}

/**
 * Computes honest queue breakdown from camera-tracked anonymous vehicles.
 * When camera calibration is missing/invalid, estimatedQueueLengthMeters MUST be null.
 */
export function computeCameraQueueBreakdown(params: {
  tracks: AnonymousVehicleTrack[];
  calibration: CalibrationEvaluation;
  source?: StandardProvenance;
}): QueueBreakdown {
  const visible = params.tracks.filter((t) => t.missedFrames === 0);
  const tentativeCount = visible.filter((t) => t.trackState === 'tentative').length;
  const confirmedCount = visible.length - tentativeCount;
  const queued = visible.filter((t) => t.isQueued);
  const stoppedOrSlow = visible.filter((t) => {
    if (t.isQueued) return true;
    if (t.direction === 'STATIONARY') return true;
    if (t.estimatedSpeedKmh !== null && t.estimatedSpeedKmh < 8) return true;
    return false;
  });
  const movingCount = Math.max(0, visible.length - stoppedOrSlow.length);
  const queueCount = queued.length;

  const calValid = Boolean(params.calibration.valid && params.calibration.metersPerPixel);
  const estimatedQueueLengthMeters =
    calValid && queueCount > 0
      ? Number((queueCount * DEFAULT_QUEUED_VEHICLE_SPACING_M).toFixed(1))
      : calValid
        ? 0
        : null;

  const lengthStatusNote = calValid
    ? `Estimated using ${DEFAULT_QUEUED_VEHICLE_SPACING_M}m avg stopped spacing (calibrated monocular view; occlusion may undercount).`
    : 'Camera calibration required to estimate queue length in metres.';

  return {
    detectedCount: visible.length,
    confirmedCount,
    tentativeCount,
    movingCount,
    stoppedOrSlowCount: stoppedOrSlow.length,
    estimatedQueueVehicles: queueCount,
    estimatedQueueLengthMeters,
    calibrationAvailable: calValid,
    lengthStatusNote,
    source: params.source ?? 'Local Camera Observation',
  };
}

export interface ObservationWindowSummary {
  windowSeconds: number;
  totalCrossings: number;
  uniqueTrackCount: number;
  duplicateCrossingsIgnored: number;
  directionCounts: Record<CardinalDirection, number>;
  classCounts: Record<string, number>;
  estimatedFlowVehPerHr: number;
}

/**
 * Aggregates line-crossing events inside a rolling observation window (default 60s),
 * deduplicating strictly by (trackId, lineId) so no tracked vehicle can be double-counted.
 */
export function aggregateObservationWindow(params: {
  events: LineCrossingEvent[];
  referenceTimeSec: number;
  windowSeconds?: number;
}): ObservationWindowSummary {
  const windowSeconds = Math.max(5, params.windowSeconds ?? 60);
  const cutoffSec = params.referenceTimeSec - windowSeconds;
  const seenTrackLines = new Set<string>();
  const uniqueTracks = new Set<string>();
  const directionCounts: Record<CardinalDirection, number> = { N: 0, S: 0, E: 0, W: 0 };
  const classCounts: Record<string, number> = {};
  let totalCrossings = 0;
  let duplicateCrossingsIgnored = 0;

  for (const ev of params.events) {
    if (!isValidFiniteNumber(ev.videoTimestampSec)) continue;
    if (ev.videoTimestampSec < cutoffSec || ev.videoTimestampSec > params.referenceTimeSec + 0.5) {
      continue;
    }
    const trackId = ev.trackId?.trim();
    const lineId = ev.lineId?.trim();
    if (!trackId || !lineId) continue;
    const dedupKey = `${trackId}::${lineId}`;
    if (seenTrackLines.has(dedupKey)) {
      duplicateCrossingsIgnored += 1;
      continue;
    }
    seenTrackLines.add(dedupKey);
    uniqueTracks.add(trackId);
    totalCrossings += 1;
    directionCounts[ev.direction] = (directionCounts[ev.direction] ?? 0) + 1;
    classCounts[ev.vehicleClass] = (classCounts[ev.vehicleClass] ?? 0) + 1;
  }

  const estimatedFlowVehPerHr = Math.round((totalCrossings / windowSeconds) * 3600);
  return {
    windowSeconds,
    totalCrossings,
    uniqueTrackCount: uniqueTracks.size,
    duplicateCrossingsIgnored,
    directionCounts,
    classCounts,
    estimatedFlowVehPerHr,
  };
}

export type SignalSafetyValidationStatus =
  | 'SAFE_ADVISORY'
  | 'SAFETY_BLOCK_SPILLBACK'
  | 'SAFETY_BLOCK_BOUNDS'
  | 'EMERGENCY_PREEMPT'
  | 'SHADOW_MODE_LOCKED';

export interface SignalRecommendation {
  intersectionId: string;
  intersectionName: string;
  currentPhase: SignalPhase | null;
  activeAxis: 'NS' | 'EW' | null;
  remainingSeconds: number | null;
  nsDemandScore: number;
  ewDemandScore: number;
  nsQueueVehicles: number;
  ewQueueVehicles: number;
  recommendedAxis: 'NS' | 'EW' | 'HOLD';
  suggestedDeltaSeconds: number;
  suggestedGreenSeconds: number | null;
  headline: string;
  reason: string;
  safetyStatus: SignalSafetyValidationStatus;
  safetyLabel: string;
  constraintsNote: string;
  shadowModeOnly: true;
  dataSource: StandardProvenance;
  sourceSummary?: string;
}

/**
 * Generates a dynamic, safety-bounded advisory signal recommendation (Shadow Mode only).
 * Never hardcodes advice and never bypasses MIN/MAX green, yellow/all-red, spillback, or EMERGENCY locks.
 */
export function generateSignalRecommendation(params: {
  intersectionId: string;
  intersectionName: string;
  signal: SimulationSnapshot['signals'][string] | null | undefined;
  nsFlowDemand?: number;
  ewFlowDemand?: number;
  cameraDirectionCounts?: Record<CardinalDirection, number> | null;
  cameraQueueCount?: number | null;
  cameraActive?: boolean;
  dataSource?: StandardProvenance;
}): SignalRecommendation {
  const { intersectionId, intersectionName, signal } = params;
  const constraintsNote = `Advisory only (Shadow Mode · SAFETY_BLOCK active). Bounds: ${MIN_GREEN_SECONDS}s–${MAX_GREEN_SECONDS}s green, ${YELLOW_CLEARANCE_SECONDS}s yellow, ${ALL_RED_CLEARANCE_SECONDS}s all-red. No direct roadside signal actuation.`;
  const src: StandardProvenance = params.dataSource ?? 'Simulated Traffic';

  if (!signal) {
    return {
      intersectionId,
      intersectionName,
      currentPhase: null,
      activeAxis: null,
      remainingSeconds: null,
      nsDemandScore: 0,
      ewDemandScore: 0,
      nsQueueVehicles: 0,
      ewQueueVehicles: 0,
      recommendedAxis: 'HOLD',
      suggestedDeltaSeconds: 0,
      suggestedGreenSeconds: null,
      headline: 'Signal data unavailable — hold advisory',
      reason: 'No signal phase or queue telemetry is currently available for this junction.',
      safetyStatus: 'SHADOW_MODE_LOCKED',
      safetyLabel: 'Unavailable · Locked',
      constraintsNote,
      shadowModeOnly: true,
      dataSource: 'Unavailable',
      sourceSummary: 'No signal telemetry available',
    };
  }

  const nsQueue = Math.max(0, Math.round(signal.queueByAxis.NS));
  const ewQueue = Math.max(0, Math.round(signal.queueByAxis.EW));
  const useCamDir = Boolean(
    params.cameraActive &&
      params.cameraDirectionCounts &&
      params.cameraDirectionCounts.N +
        params.cameraDirectionCounts.S +
        params.cameraDirectionCounts.E +
        params.cameraDirectionCounts.W >
        0,
  );
  const camNs = useCamDir && params.cameraDirectionCounts
    ? params.cameraDirectionCounts.N + params.cameraDirectionCounts.S
    : 0;
  const camEw = useCamDir && params.cameraDirectionCounts
    ? params.cameraDirectionCounts.E + params.cameraDirectionCounts.W
    : 0;
  const nsDir = signal.directionalCounts.N + signal.directionalCounts.S;
  const ewDir = signal.directionalCounts.E + signal.directionalCounts.W;
  const nsDemand = Number(
    (nsQueue * 2.2 + (params.nsFlowDemand ?? nsDir * 0.05) + (useCamDir ? camNs * 0.15 : 0)).toFixed(1),
  );
  const ewDemand = Number(
    (ewQueue * 2.2 + (params.ewFlowDemand ?? ewDir * 0.05) + (useCamDir ? camEw * 0.15 : 0)).toFixed(1),
  );
  const camQueueNote =
    useCamDir && isValidFiniteNumber(params.cameraQueueCount)
      ? ` (incl. active local camera: N=${params.cameraDirectionCounts!.N}, S=${params.cameraDirectionCounts!.S}, E=${params.cameraDirectionCounts!.E}, W=${params.cameraDirectionCounts!.W}, Q~${params.cameraQueueCount})`
      : '';
  const sourceSummary = useCamDir
    ? `Inputs: NS/EW queue, downstream occupancy (${Math.round(signal.occupancyPct)}%), ${signal.activeAxis} ${signal.phase} phase, and fresh local camera directional counts.`
    : `Inputs: NS/EW queue, downstream occupancy (${Math.round(signal.occupancyPct)}%), and ${signal.activeAxis} ${signal.phase} phase (${src}).`;

  // Hard priority 1: Emergency preemption active
  if (signal.emergencyPreempted) {
    return {
      intersectionId,
      intersectionName,
      currentPhase: signal.phase,
      activeAxis: signal.activeAxis,
      remainingSeconds: signal.remainingSeconds,
      nsDemandScore: nsDemand,
      ewDemandScore: ewDemand,
      nsQueueVehicles: nsQueue,
      ewQueueVehicles: ewQueue,
      recommendedAxis: signal.activeAxis,
      suggestedDeltaSeconds: 0,
      suggestedGreenSeconds:
        signal.activeAxis === 'NS' ? signal.greenNsSeconds : signal.greenEwSeconds,
      headline: 'Maintain emergency corridor clearance',
      reason: 'Emergency preemption is active. Normal demand-based timing recommendations are suspended until clearance finishes.',
      safetyStatus: 'EMERGENCY_PREEMPT',
      safetyLabel: 'Emergency Priority',
      constraintsNote,
      shadowModeOnly: true,
      dataSource: src,
    };
  }

  // Hard priority 2: Downstream spillback protection (SAFETY_BLOCK)
  if (signal.spillbackGated || signal.occupancyPct >= 80) {
    const gatedGreen = MIN_GREEN_SECONDS;
    return {
      intersectionId,
      intersectionName,
      currentPhase: signal.phase,
      activeAxis: signal.activeAxis,
      remainingSeconds: signal.remainingSeconds,
      nsDemandScore: nsDemand,
      ewDemandScore: ewDemand,
      nsQueueVehicles: nsQueue,
      ewQueueVehicles: ewQueue,
      recommendedAxis: 'HOLD',
      suggestedDeltaSeconds: 0,
      suggestedGreenSeconds: gatedGreen,
      headline: `SAFETY_BLOCK active — keep green capped at ${gatedGreen}s floor`,
      reason: `Downstream road occupancy is ${Math.round(signal.occupancyPct)}%. Extending green would worsen gridlock spillback into the next junction.`,
      safetyStatus: 'SAFETY_BLOCK_SPILLBACK',
      safetyLabel: 'SAFETY_BLOCK · Spillback Guard',
      constraintsNote,
      shadowModeOnly: true,
      dataSource: src,
    };
  }

  const diff = Math.abs(ewDemand - nsDemand);
  const higherAxis: 'NS' | 'EW' = ewDemand > nsDemand ? 'EW' : 'NS';
  const higherLabel = higherAxis === 'EW' ? 'East–West' : 'North–South';
  const lowerLabel = higherAxis === 'EW' ? 'North–South' : 'East–West';
  const currentGreen =
    higherAxis === 'EW' ? signal.greenEwSeconds : signal.greenNsSeconds;

  if (diff < 1.2 && nsQueue === ewQueue) {
    return {
      intersectionId,
      intersectionName,
      currentPhase: signal.phase,
      activeAxis: signal.activeAxis,
      remainingSeconds: signal.remainingSeconds,
      nsDemandScore: nsDemand,
      ewDemandScore: ewDemand,
      nsQueueVehicles: nsQueue,
      ewQueueVehicles: ewQueue,
      recommendedAxis: 'HOLD',
      suggestedDeltaSeconds: 0,
      suggestedGreenSeconds: currentGreen,
      headline: 'Demand is balanced — maintain current timing',
      reason: `North–South (queue ${nsQueue}) and East–West (queue ${ewQueue}) demand are close. No green extension is recommended right now.`,
      safetyStatus: 'SAFE_ADVISORY',
      safetyLabel: 'Safe Advisory · Shadow Mode',
      constraintsNote,
      shadowModeOnly: true,
      dataSource: src,
    };
  }

  // Scale extension strictly between 2s and 10s, clamped to [MIN_GREEN_SECONDS, MAX_GREEN_SECONDS]
  const rawExt = Math.min(10, Math.max(2, Math.round(diff * 1.4)));
  const clampedGreen = Math.max(
    MIN_GREEN_SECONDS,
    Math.min(MAX_GREEN_SECONDS, currentGreen + rawExt),
  );
  const effectiveDelta = clampedGreen - currentGreen;

  if (effectiveDelta <= 0) {
    return {
      intersectionId,
      intersectionName,
      currentPhase: signal.phase,
      activeAxis: signal.activeAxis,
      remainingSeconds: signal.remainingSeconds,
      nsDemandScore: nsDemand,
      ewDemandScore: ewDemand,
      nsQueueVehicles: nsQueue,
      ewQueueVehicles: ewQueue,
      recommendedAxis: higherAxis,
      suggestedDeltaSeconds: 0,
      suggestedGreenSeconds: MAX_GREEN_SECONDS,
      headline: `${higherLabel} at maximum safe green (${MAX_GREEN_SECONDS}s ceiling)`,
      reason: `${higherLabel} demand exceeds ${lowerLabel}, but green time is already at the ${MAX_GREEN_SECONDS}s pedestrian-safe ceiling.`,
      safetyStatus: 'SAFETY_BLOCK_BOUNDS',
      safetyLabel: 'SAFETY_BLOCK · Max Green Ceiling',
      constraintsNote,
      shadowModeOnly: true,
      dataSource: src,
    };
  }

  return {
    intersectionId,
    intersectionName,
    currentPhase: signal.phase,
    activeAxis: signal.activeAxis,
    remainingSeconds: signal.remainingSeconds,
    nsDemandScore: nsDemand,
    ewDemandScore: ewDemand,
    nsQueueVehicles: nsQueue,
    ewQueueVehicles: ewQueue,
    recommendedAxis: higherAxis,
    suggestedDeltaSeconds: effectiveDelta,
    suggestedGreenSeconds: clampedGreen,
    headline: `${higherLabel} demand is higher than ${lowerLabel}. Consider a ${effectiveDelta}-second green extension (to ${clampedGreen}s), subject to safety constraints.`,
    reason: `Queue comparison: ${higherLabel} has ${higherAxis === 'EW' ? ewQueue : nsQueue} waiting vehicles vs ${higherAxis === 'EW' ? nsQueue : ewQueue} on ${lowerLabel} (demand score ${higherAxis === 'EW' ? ewDemand : nsDemand} vs ${higherAxis === 'EW' ? nsDemand : ewDemand})${camQueueNote}.`,
    safetyStatus: 'SAFE_ADVISORY',
    safetyLabel: 'Safe Advisory · Shadow Mode',
    constraintsNote,
    shadowModeOnly: true,
    dataSource: src,
    sourceSummary,
  };
}

/**
 * Maps a configured camera (junctionId + approachDirection) strictly to matching incoming road segments.
 * Never returns unrelated segments across the network.
 */
export function mapCameraToRoadSegments(params: {
  network: BhopalNetworkGraph;
  intersectionId: string;
  approachDirection: CardinalDirection;
}): RoadSegment[] {
  const { network, intersectionId, approachDirection } = params;
  const targetAxis: 'NS' | 'EW' =
    approachDirection === 'N' || approachDirection === 'S' ? 'NS' : 'EW';

  return network.segments.filter((seg) => {
    const connects =
      seg.toId === intersectionId || (seg.bidirectional && seg.fromId === intersectionId);
    return connects && seg.axis === targetAxis;
  });
}

export interface CameraObservationValidation {
  valid: boolean;
  warnings: string[];
  errors: string[];
  deduplicatedCrossings: LineCrossingEvent[];
  duplicateCrossingCount: number;
  invalidTrackIdCount: number;
  mappedSegmentIds: string[];
}

/**
 * Validates camera mapping, tracking IDs, duplicate line crossings, timestamps,
 * freshness, and calibration before integrating camera telemetry into traffic intelligence.
 */
export function validateCameraObservationMapping(params: {
  network: BhopalNetworkGraph;
  intersectionId: string | null | undefined;
  approachDirection: CardinalDirection | null | undefined;
  crossings?: LineCrossingEvent[];
  measuredAtIso?: string | null;
  calibration?: CalibrationEvaluation | null;
  nowMs?: number;
}): CameraObservationValidation {
  const warnings: string[] = [];
  const errors: string[] = [];

  if (!params.intersectionId) {
    errors.push('Missing camera-to-junction mapping.');
    return {
      valid: false,
      warnings,
      errors,
      deduplicatedCrossings: [],
      duplicateCrossingCount: 0,
      invalidTrackIdCount: 0,
      mappedSegmentIds: [],
    };
  }

  const nodeExists = params.network.intersections.some(
    (n) => n.id === params.intersectionId,
  );
  if (!nodeExists) {
    errors.push(`Mapped junction "${params.intersectionId}" does not exist in Bhopal network.`);
  }

  if (!params.approachDirection) {
    warnings.push('Missing camera approach direction (N/S/E/W); directional mapping unavailable.');
  }

  const mappedSegments =
    nodeExists && params.approachDirection
      ? mapCameraToRoadSegments({
          network: params.network,
          intersectionId: params.intersectionId,
          approachDirection: params.approachDirection,
        })
      : [];

  if (nodeExists && params.approachDirection && mappedSegments.length === 0) {
    warnings.push(
      `No ${params.approachDirection} approach road segment matches this junction orientation.`,
    );
  }

  if (params.measuredAtIso !== undefined) {
    if (!isValidTimestampIso(params.measuredAtIso)) {
      errors.push('Invalid or missing observation timestamp.');
    } else if (
      isObservationStale({
        timestampIso: params.measuredAtIso,
        thresholdSec: 20,
        nowMs: params.nowMs,
      })
    ) {
      warnings.push('Camera observation is stale (>20s old).');
    }
  }

  if (params.calibration && !params.calibration.valid) {
    warnings.push('Missing camera calibration — queue length (m) and speed (km/h) remain unavailable.');
  }

  const seenKeys = new Set<string>();
  const deduplicatedCrossings: LineCrossingEvent[] = [];
  let duplicateCrossingCount = 0;
  let invalidTrackIdCount = 0;

  for (const ev of params.crossings ?? []) {
    if (!ev.trackId || typeof ev.trackId !== 'string' || !ev.trackId.trim()) {
      invalidTrackIdCount += 1;
      continue;
    }
    const key = `${ev.trackId}:${ev.lineId}`;
    if (seenKeys.has(key)) {
      duplicateCrossingCount += 1;
      continue;
    }
    seenKeys.add(key);
    deduplicatedCrossings.push(ev);
  }

  if (invalidTrackIdCount > 0) {
    errors.push(`Rejected ${invalidTrackIdCount} crossing event(s) with invalid tracking IDs.`);
  }
  if (duplicateCrossingCount > 0) {
    warnings.push(`Deduplicated ${duplicateCrossingCount} repeated line-crossing event(s).`);
  }

  return {
    valid: errors.length === 0,
    warnings,
    errors,
    deduplicatedCrossings,
    duplicateCrossingCount,
    invalidTrackIdCount,
    mappedSegmentIds: mappedSegments.map((s) => s.id),
  };
}

export interface JunctionVisibilitySummary {
  intersectionId: string;
  name: string;
  area: string;
  corridor: string;
  status: StandardizedRoadStatus;
  /** Downstream receiving-link occupancy (%) — explicitly distinct from waiting queue count! */
  downstreamOccupancyPct: number | null;
  /** Vehicles currently inside incoming road segments approaching this junction. */
  vehiclesOnApproaches: number | null;
  /** Vehicles currently moving on incoming approaches. */
  movingVehicles: number | null;
  /** Vehicles currently stopped/queued at the junction stop-line or behind a leader. */
  waitingQueueVehicles: number | null;
  /** Estimated queue length in metres (computed from actual sim vehicle lengths or calibrated camera). */
  queueLengthMeters: number | null;
  /** Cumulative crossings observed during the current session window (directionalCounts sum). */
  cumulativeCrossings: number | null;
  /** Total estimated incoming flow volume (veh/hr) from connected segments. */
  approachFlowVehPerHr: number | null;
  directionCounts: { N: number; S: number; E: number; W: number } | null;
  /** Why occupancy can be high while waiting vehicle count is low (transparent explanation). */
  metricExplanation: string;
  signalPhase: SignalPhase | null;
  activeAxis: 'NS' | 'EW' | null;
  remainingSeconds: number | null;
  recommendation: SignalRecommendation;
  /** Separate local camera observation when CV telemetry exists for this junction. */
  cameraObservation: {
    active: boolean;
    isStale: boolean;
    ageSec: number | null;
    sourceModel: string;
    videoFileName: string;
    totalCrossings: number;
    directionCounts: Record<CardinalDirection, number>;
    congestionLevel: CongestionLevel;
    meanConfidence: number;
    estimatedQueueCount: number;
    calibrated: boolean;
    calibratedSpeedKmh: number | null;
    estimatedQueueLengthMeters: number | null;
    queueLengthIsEstimated: boolean;
    mappedSegmentNames: string[];
    measuredAtIso: string;
  } | null;
  lastUpdatedIso: string | null;
  isStale: boolean;
  provenance: StandardProvenance;
}

/**
 * Builds an unambiguous, operator-friendly visibility summary per junction,
 * preventing confusion between approaching vehicles, waiting queue, cumulative crossings,
 * and downstream link occupancy.
 */
export function buildJunctionVisibilitySummaries(
  network: BhopalNetworkGraph,
  snapshot: SimulationSnapshot | null,
  options?: { telemetryAgeSec?: number; isTelemetryStale?: boolean; nowMs?: number },
): JunctionVisibilitySummary[] {
  const isStale =
    options?.isTelemetryStale ??
    (snapshot
      ? isObservationStale({
          timestampIso: snapshot.timestampIso,
          telemetryAgeSec: options?.telemetryAgeSec,
          nowMs: options?.nowMs,
        })
      : true);

  return network.intersections.map((node) => {
    const sig = snapshot?.signals[node.id];
    const pred = snapshot?.predictiveControl?.trafficStates[node.id];

    // Connected incoming road segments
    const incidentSegments = network.segments.filter(
      (s) => s.toId === node.id || (s.bidirectional && s.fromId === node.id),
    );
    const incidentSegIds = new Set(incidentSegments.map((s) => s.id));

    let vehiclesOnApproaches: number | null = null;
    let movingVehicles: number | null = null;
    let queueLengthMeters: number | null = null;
    let approachFlowVehPerHr: number | null = null;
    let nsFlow = 0;
    let ewFlow = 0;

    if (snapshot) {
      const approachVehicles = snapshot.vehicles.filter((v) => {
        if (!incidentSegIds.has(v.segmentId)) return false;
        const seg = incidentSegments.find((s) => s.id === v.segmentId);
        if (!seg) return false;
        return v.direction === 'forward' ? seg.toId === node.id : seg.fromId === node.id;
      });
      vehiclesOnApproaches = approachVehicles.length;
      const queuedObjs = approachVehicles.filter((v) => v.speedKmh < 3);
      movingVehicles = Math.max(0, approachVehicles.length - queuedObjs.length);
      queueLengthMeters = Number(
        queuedObjs
          .reduce(
            (sum, v) => sum + (SIM_VEHICLE_LENGTH_M[v.vehicleClass] ?? 4.5) + SIM_STOPPED_GAP_M,
            0,
          )
          .toFixed(1),
      );

      let flowSum = 0;
      let anyFlow = false;
      for (const seg of incidentSegments) {
        const m = snapshot.segmentMetrics[seg.id];
        if (m && isValidFiniteNumber(m.flowVehPerHour)) {
          flowSum += m.flowVehPerHour;
          anyFlow = true;
          if (seg.axis === 'NS') nsFlow += m.flowVehPerHour;
          else ewFlow += m.flowVehPerHour;
        }
      }
      approachFlowVehPerHr = anyFlow ? Math.round(flowSum) : null;
    }

    const waitingQueueVehicles = sig
      ? Math.max(0, Math.round(sig.queueByAxis.NS + sig.queueByAxis.EW))
      : null;

    const downstreamOccupancyPct =
      sig && isValidFiniteNumber(sig.occupancyPct)
        ? Math.max(0, Math.min(100, Math.round(sig.occupancyPct)))
        : null;

    const directionCounts = sig
      ? {
          N: Math.max(0, Math.round(sig.directionalCounts.N)),
          S: Math.max(0, Math.round(sig.directionalCounts.S)),
          E: Math.max(0, Math.round(sig.directionalCounts.E)),
          W: Math.max(0, Math.round(sig.directionalCounts.W)),
        }
      : null;

    const cumulativeCrossings = directionCounts
      ? directionCounts.N + directionCounts.S + directionCounts.E + directionCounts.W
      : null;

    const worstSegStatus = incidentSegments
      .map((seg) =>
        classifyStandardRoadStatus({
          metrics: snapshot?.segmentMetrics[seg.id],
          speedLimitKmh: seg.speedLimitKmh,
        }),
      )
      .reduce<StandardizedRoadStatus>((worst, cur) => {
        const rank: Record<StandardizedRoadStatus, number> = {
          Unavailable: 0,
          Smooth: 1,
          Moderate: 2,
          Heavy: 3,
          Severe: 4,
          Closed: 5,
        };
        return rank[cur.status] > rank[worst] ? cur.status : worst;
      }, 'Unavailable');

    const status: StandardizedRoadStatus =
      downstreamOccupancyPct === null
        ? 'Unavailable'
        : downstreamOccupancyPct >= 80
          ? 'Severe'
          : downstreamOccupancyPct >= 55
            ? 'Heavy'
            : downstreamOccupancyPct >= 28
              ? 'Moderate'
              : worstSegStatus === 'Closed'
                ? 'Heavy'
                : 'Smooth';

    const cv = sig?.cvTelemetry ?? null;
    const nowMs = options?.nowMs ?? Date.now();
    const cvAgeSec =
      cv && isValidTimestampIso(cv.measuredAtIso)
        ? Math.max(0, Math.round((nowMs - Date.parse(cv.measuredAtIso)) / 1000))
        : null;
    const cvIsStale = cv
      ? isObservationStale({
          timestampIso: cv.measuredAtIso,
          thresholdSec: STALE_OBSERVATION_THRESHOLD_SEC,
          nowMs,
        })
      : true;
    const hasRealCv = Boolean(
      sig?.activeControlSource === 'REAL_CV_INFERENCE' && !pred?.fallbackActive && cv && !cvIsStale,
    );
    const provenance: StandardProvenance = !sig
      ? 'Unavailable'
      : hasRealCv
        ? 'Local Camera Observation'
        : 'Simulated Traffic';

    const dominantCamDir: CardinalDirection = cv
      ? (['N', 'S', 'E', 'W'] as const).reduce(
          (best, d) => (cv.directionCounts[d] > cv.directionCounts[best] ? d : best),
          'N' as CardinalDirection,
        )
      : 'N';
    const mappedSegmentNames = cv
      ? mapCameraToRoadSegments({
          network,
          intersectionId: node.id,
          approachDirection: dominantCamDir,
        }).map((s) => s.name)
      : [];

    const cameraObservation = cv
      ? {
          active: hasRealCv,
          isStale: cvIsStale,
          ageSec: cvAgeSec,
          sourceModel: cv.sourceModel,
          videoFileName: cv.videoFileName,
          totalCrossings: cv.totalCrossings,
          directionCounts: { ...cv.directionCounts },
          congestionLevel: cv.congestionLevel,
          meanConfidence: cv.meanConfidence,
          estimatedQueueCount: cv.estimatedQueueCount,
          calibrated: cv.calibrated,
          calibratedSpeedKmh: cv.calibrated ? cv.calibratedAvgSpeedKmh : null,
          estimatedQueueLengthMeters: cv.calibrated
            ? Number((cv.estimatedQueueCount * DEFAULT_QUEUED_VEHICLE_SPACING_M).toFixed(1))
            : null,
          queueLengthIsEstimated: true,
          mappedSegmentNames,
          measuredAtIso: cv.measuredAtIso,
        }
      : null;

    const metricExplanation =
      downstreamOccupancyPct !== null &&
      downstreamOccupancyPct >= 60 &&
      (waitingQueueVehicles ?? 0) <= 4
        ? `Occupancy (${downstreamOccupancyPct}%) reflects PCU fullness on the leaving road segment (where buses/autos carry higher weight), while only ${waitingQueueVehicles ?? 0} simulated vehicles are currently stopped at the stop-line.`
        : `Downstream occupancy measures leaving-road PCU load; Waiting Queue counts vehicles stopped at the signal right now; Crossings is the session total.`;

    const recommendation = generateSignalRecommendation({
      intersectionId: node.id,
      intersectionName: node.name,
      signal: sig,
      nsFlowDemand: nsFlow / 60,
      ewFlowDemand: ewFlow / 60,
      cameraDirectionCounts: hasRealCv && cv ? cv.directionCounts : null,
      cameraQueueCount: hasRealCv && cv ? cv.estimatedQueueCount : null,
      cameraActive: hasRealCv,
      dataSource: provenance,
    });

    return {
      intersectionId: node.id,
      name: node.name,
      area: node.area,
      corridor: node.corridor,
      status,
      downstreamOccupancyPct,
      vehiclesOnApproaches,
      movingVehicles,
      waitingQueueVehicles,
      queueLengthMeters,
      cumulativeCrossings,
      approachFlowVehPerHr,
      directionCounts,
      metricExplanation,
      signalPhase: sig?.phase ?? null,
      activeAxis: sig?.activeAxis ?? null,
      remainingSeconds: sig ? Math.max(0, Math.round(sig.remainingSeconds)) : null,
      recommendation,
      cameraObservation,
      lastUpdatedIso: snapshot?.timestampIso ?? null,
      isStale,
      provenance,
    };
  });
}
