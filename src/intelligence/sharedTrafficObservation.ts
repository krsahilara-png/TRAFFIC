import type { CvVehicleClass } from '../cv/types.ts';
import type {
  BhopalNetworkGraph,
  CardinalDirection,
  CongestionLevel,
  SimulationSnapshot,
} from '../types/traffic.ts';
import {
  CONGESTION_RULE_THRESHOLDS,
  isObservationStale,
  isValidFiniteNumber,
  isValidTimestampIso,
  STALE_OBSERVATION_THRESHOLD_SEC,
} from './dataQuality.ts';
import {
  DEFAULT_QUEUED_VEHICLE_SPACING_M,
  generateSignalRecommendation,
  mapCameraToRoadSegments,
  type SignalRecommendation,
} from './trafficVisibility.ts';

/**
 * Isolated browser storage key for the active demo/presentation camera observation.
 * Clearing this NEVER modifies PostgreSQL / Cloud SQL operational history.
 */
export const DEMO_OBSERVATION_STORAGE_KEY = 'urbanflow_demo_camera_observation_v1';

/**
 * Sole active camera observation target in Controlled Demonstration Mode.
 */
export const CONTROLLED_DEMO_ACTIVE_JUNCTION_ID = 'mp-nagar';

/**
 * Clear operator status wording for locations with zero accepted camera observations.
 */
export const ZERO_OBSERVATIONS_LABEL = 'ZERO OBSERVATIONS / AWAITING CAMERA DATA';

/**
 * Canonical 4-colour operator traffic classification shared by Presentation Mode,
 * Bhopal Map roads/junctions, and operational summary panels.
 *
 * - GREEN: Low traffic
 * - ORANGE: Moderate traffic
 * - RED: High traffic
 * - GREY: Unavailable, stale, or insufficient observations
 */
export type OperatorTrafficColorKey = 'GREEN' | 'ORANGE' | 'RED' | 'GREY';

export interface OperatorTrafficClassification {
  key: OperatorTrafficColorKey;
  label: string;
  shortLabel: string;
  hex: string;
  bgHex: string;
  borderHex: string;
  textHex: string;
  derivedNote: string;
}

export const TRAFFIC_COLOR_SPECS: Record<OperatorTrafficColorKey, OperatorTrafficClassification> = {
  GREEN: {
    key: 'GREEN',
    label: 'Low Traffic',
    shortLabel: 'Low',
    hex: '#15803D',
    bgHex: '#DCFCE7',
    borderHex: '#86EFAC',
    textHex: '#166534',
    derivedNote: 'Derived classification (not official municipal measurement).',
  },
  ORANGE: {
    key: 'ORANGE',
    label: 'Moderate Traffic',
    shortLabel: 'Moderate',
    hex: '#EA580C',
    bgHex: '#FFEDD5',
    borderHex: '#FDBA74',
    textHex: '#9A3412',
    derivedNote: 'Derived classification (not official municipal measurement).',
  },
  RED: {
    key: 'RED',
    label: 'High Traffic',
    shortLabel: 'High',
    hex: '#BA1A1A',
    bgHex: '#FEE2E2',
    borderHex: '#FCA5A5',
    textHex: '#991B1B',
    derivedNote: 'Derived classification (not official municipal measurement).',
  },
  GREY: {
    key: 'GREY',
    label: 'Data Unavailable',
    shortLabel: 'Unavailable',
    hex: '#64748B',
    bgHex: '#F1F5F9',
    borderHex: '#CBD5E1',
    textHex: '#475569',
    derivedNote: 'Missing, stale, or insufficient observations.',
  },
};

/**
 * Documented, configurable camera-demand thresholds used to classify accepted
 * video/camera observations into Low (GREEN) / Moderate (ORANGE) / High (RED).
 * Clearly identified as derived traffic classifications, NOT official municipal measurements.
 */
export const CAMERA_DEMAND_THRESHOLDS = {
  minCrossingsForClassification: 2,
  moderateQueueCount: 3,
  highQueueCount: 6,
  moderateFlowVehPerHr: 220,
  highFlowVehPerHr: 480,
  moderateCrossings: 8,
  highCrossings: 20,
} as const;

export function isObservationSufficientForColor(
  obs: CanonicalCameraObservation | null | undefined,
): { sufficient: boolean; reason: string } {
  if (!obs || !hasAcceptedObservations(obs)) {
    return {
      sufficient: false,
      reason: 'Zero accepted camera observations. Road stays grey until video detections arrive.',
    };
  }
  const hasMinCrossings = obs.totalCrossings >= CAMERA_DEMAND_THRESHOLDS.minCrossingsForClassification;
  const hasStableActiveQueue = obs.activeTrackedVehicleCount >= 2 && obs.estimatedQueueCount >= 1;
  if (!hasMinCrossings && !hasStableActiveQueue) {
    return {
      sufficient: false,
      reason: `Insufficient observations (${obs.totalCrossings} crossing${obs.totalCrossings === 1 ? '' : 's'}; minimum ${CAMERA_DEMAND_THRESHOLDS.minCrossingsForClassification} required before colouring).`,
    };
  }
  return {
    sufficient: true,
    reason: 'Sufficient accepted camera observations for derived traffic classification.',
  };
}

export type CanonicalSourceBadge =
  | 'CAMERA OBSERVED'
  | 'SIMULATED'
  | 'UNAVAILABLE'
  | 'STALE'
  | 'UNCALIBRATED';

export interface CanonicalCameraObservation {
  sessionId: string;
  intersectionId: string;
  approachDirection: CardinalDirection;
  videoSourceKind: 'uploaded_video' | 'browser_webcam' | 'none';
  videoFileName: string | null;
  activeProfileId: string;
  modelReady: boolean;
  confidenceThreshold: number;
  processingStatus: string;
  measuredAtIso: string | null;
  vehicleClassCounts: Record<CvVehicleClass, number>;
  directionCounts: Record<CardinalDirection, number>;
  activeTrackedVehicleCount: number;
  rawDetectionCount: number;
  totalCrossings: number;
  estimatedQueueCount: number;
  calibrated: boolean;
  calibrationReason: string;
  calibratedAvgSpeedKmh: number | null;
  estimatedQueueLengthMeters: number | null;
  meanConfidence: number | null;
  congestionLevel: CongestionLevel | null;
  flowVehPerHr: number | null;
  telemetrySyncState: string;
  lastTelemetryMessage: string | null;
}

export function createEmptyVehicleClassCounts(): Record<CvVehicleClass, number> {
  return { car: 0, motorcycle: 0, bus: 0, truck: 0, bicycle: 0 };
}

export function createEmptyDirectionCounts(): Record<CardinalDirection, number> {
  return { N: 0, S: 0, E: 0, W: 0 };
}

export function hasAcceptedObservations(obs: CanonicalCameraObservation | null | undefined): boolean {
  if (!obs) return false;
  if (!obs.measuredAtIso || !isValidTimestampIso(obs.measuredAtIso)) return false;
  const dirSum =
    (obs.directionCounts.N ?? 0) +
    (obs.directionCounts.S ?? 0) +
    (obs.directionCounts.E ?? 0) +
    (obs.directionCounts.W ?? 0);
  return obs.totalCrossings > 0 || obs.activeTrackedVehicleCount > 0 || dirSum > 0;
}

/**
 * Timestamp-aware reconciliation for canonical shared camera observations.
 * Prevents an older persisted localStorage snapshot or out-of-order frame from
 * overwriting a newer in-memory observation. Never refreshes measuredAtIso.
 */
export function reconcileCanonicalCameraObservation(
  current: CanonicalCameraObservation | null | undefined,
  incoming: CanonicalCameraObservation | null | undefined,
  options?: { controlledDemoMode?: boolean },
): CanonicalCameraObservation | null {
  const safeCurrent = current ?? null;
  if (
    !incoming ||
    typeof incoming !== 'object' ||
    typeof incoming.intersectionId !== 'string' ||
    !incoming.intersectionId.trim()
  ) {
    return safeCurrent;
  }

  if (
    options?.controlledDemoMode &&
    incoming.intersectionId !== CONTROLLED_DEMO_ACTIVE_JUNCTION_ID
  ) {
    return safeCurrent;
  }

  const incomingHasValidTs = Boolean(
    incoming.measuredAtIso && isValidTimestampIso(incoming.measuredAtIso),
  );
  const currentHasValidTs = Boolean(
    safeCurrent?.measuredAtIso && isValidTimestampIso(safeCurrent.measuredAtIso),
  );

  // Never let an untimestamped payload replace a timestamped observation
  if (!incomingHasValidTs) {
    return currentHasValidTs ? safeCurrent : incoming;
  }

  if (safeCurrent && currentHasValidTs && incomingHasValidTs) {
    const incomingMs = Date.parse(incoming.measuredAtIso as string);
    const currentMs = Date.parse(safeCurrent.measuredAtIso as string);
    if (incomingMs < currentMs) {
      return safeCurrent;
    }
    if (incomingMs === currentMs && incoming.sessionId !== safeCurrent.sessionId) {
      const incomingScore =
        (incoming.totalCrossings ?? 0) + (incoming.activeTrackedVehicleCount ?? 0);
      const currentScore =
        (safeCurrent.totalCrossings ?? 0) + (safeCurrent.activeTrackedVehicleCount ?? 0);
      if (incomingScore <= currentScore) {
        return safeCurrent;
      }
    }
  }

  return incoming;
}

export interface ObservationFreshnessResult {
  hasObservation: boolean;
  isFresh: boolean;
  isStale: boolean;
  ageSec: number | null;
  sourceBadge: CanonicalSourceBadge;
  explanation: string;
}

export function evaluateCameraObservationFreshness(
  obs: CanonicalCameraObservation | null | undefined,
  options?: { thresholdSec?: number; nowMs?: number },
): ObservationFreshnessResult {
  if (!obs || !hasAcceptedObservations(obs)) {
    return {
      hasObservation: false,
      isFresh: false,
      isStale: false,
      ageSec: null,
      sourceBadge: 'UNAVAILABLE',
      explanation: 'No accepted camera/video observations in the active demo session yet.',
    };
  }
  const thresholdSec = options?.thresholdSec ?? STALE_OBSERVATION_THRESHOLD_SEC;
  const nowMs = options?.nowMs ?? Date.now();
  const parsedMs = Date.parse(obs.measuredAtIso as string);
  const ageSec = Number.isFinite(parsedMs) ? Math.max(0, Math.round((nowMs - parsedMs) / 1000)) : null;
  const stale = isObservationStale({
    timestampIso: obs.measuredAtIso,
    thresholdSec,
    nowMs,
  });

  if (stale) {
    return {
      hasObservation: true,
      isFresh: false,
      isStale: true,
      ageSec,
      sourceBadge: 'STALE',
      explanation: `Last accepted camera observation is ${ageSec ?? '?'}s old (>${thresholdSec}s threshold). Using safe fallback where live signal guidance is needed.`,
    };
  }

  return {
    hasObservation: true,
    isFresh: true,
    isStale: false,
    ageSec,
    sourceBadge: 'CAMERA OBSERVED',
    explanation:
      obs.videoSourceKind === 'browser_webcam'
        ? 'Fresh observations from local browser webcam (not municipal CCTV).'
        : 'Fresh observations from uploaded local traffic video (not live municipal CCTV).',
  };
}

/**
 * Classifies a simulation CongestionLevel or occupancy % into the unified 4-colour operator scale.
 * Reuses CONGESTION_RULE_THRESHOLDS from src/intelligence/dataQuality.ts.
 */
export function classifyTrafficColorFromSim(params: {
  congestionLevel?: CongestionLevel | null;
  occupancyPct?: number | null;
  closed?: boolean;
  closureSeverity?: 'full' | 'partial';
  isStale?: boolean;
}): OperatorTrafficClassification {
  if (params.isStale) return TRAFFIC_COLOR_SPECS.GREY;
  if (params.closed && params.closureSeverity !== 'partial') return TRAFFIC_COLOR_SPECS.RED;
  if (params.congestionLevel === 'gridlock' || params.congestionLevel === 'heavy') {
    return TRAFFIC_COLOR_SPECS.RED;
  }
  if (params.congestionLevel === 'moderate') return TRAFFIC_COLOR_SPECS.ORANGE;
  if (params.congestionLevel === 'free') return TRAFFIC_COLOR_SPECS.GREEN;

  if (isValidFiniteNumber(params.occupancyPct)) {
    if (params.occupancyPct >= CONGESTION_RULE_THRESHOLDS.heavyOccupancyPct) {
      return TRAFFIC_COLOR_SPECS.RED;
    }
    if (params.occupancyPct >= CONGESTION_RULE_THRESHOLDS.moderateOccupancyPct) {
      return TRAFFIC_COLOR_SPECS.ORANGE;
    }
    return TRAFFIC_COLOR_SPECS.GREEN;
  }
  return TRAFFIC_COLOR_SPECS.GREY;
}

/**
 * Classifies an accepted camera observation into GREEN / ORANGE / RED / GREY using
 * documented, configurable demand thresholds (never silent simulation substitution).
 */
export function classifyTrafficColorFromCamera(
  obs: CanonicalCameraObservation | null | undefined,
  options?: { thresholdSec?: number; nowMs?: number },
): OperatorTrafficClassification {
  if (!obs || !hasAcceptedObservations(obs)) {
    return TRAFFIC_COLOR_SPECS.GREY;
  }
  const freshness = evaluateCameraObservationFreshness(obs, options);
  if (freshness.isStale) {
    return TRAFFIC_COLOR_SPECS.GREY;
  }

  const sufficiency = isObservationSufficientForColor(obs);
  if (!sufficiency.sufficient) {
    return TRAFFIC_COLOR_SPECS.GREY;
  }

  const queue = obs.estimatedQueueCount;
  const flow = obs.flowVehPerHr ?? 0;
  const crossings = obs.totalCrossings;

  if (
    obs.congestionLevel === 'heavy' ||
    obs.congestionLevel === 'gridlock' ||
    queue >= CAMERA_DEMAND_THRESHOLDS.highQueueCount ||
    flow >= CAMERA_DEMAND_THRESHOLDS.highFlowVehPerHr ||
    crossings >= CAMERA_DEMAND_THRESHOLDS.highCrossings
  ) {
    return TRAFFIC_COLOR_SPECS.RED;
  }

  if (
    obs.congestionLevel === 'moderate' ||
    queue >= CAMERA_DEMAND_THRESHOLDS.moderateQueueCount ||
    flow >= CAMERA_DEMAND_THRESHOLDS.moderateFlowVehPerHr ||
    crossings >= CAMERA_DEMAND_THRESHOLDS.moderateCrossings
  ) {
    return TRAFFIC_COLOR_SPECS.ORANGE;
  }

  return TRAFFIC_COLOR_SPECS.GREEN;
}

/**
 * Returns the exact set of road segment IDs mapped to a camera observation using the
 * project's canonical axis-aligned mapCameraToRoadSegments() utility.
 */
export function getMappedSegmentIdsForObservation(
  network: BhopalNetworkGraph,
  obs: CanonicalCameraObservation | null | undefined,
): Set<string> {
  if (!obs || !hasAcceptedObservations(obs)) return new Set();
  const mapped = mapCameraToRoadSegments({
    network,
    intersectionId: obs.intersectionId,
    approachDirection: obs.approachDirection,
  });
  return new Set(mapped.map((s) => s.id));
}

export interface SharedJunctionState {
  intersectionId: string;
  usesCameraObservation: boolean;
  cameraFreshness: ObservationFreshnessResult;
  trafficColor: OperatorTrafficClassification;
  sourceLabel: CanonicalSourceBadge;
  cameraObservation: CanonicalCameraObservation | null;
  mappedSegmentIds: string[];
}

/**
 * Resolves the canonical display state for a single junction without mixing
 * camera observations and simulation silently.
 * Unrelated junctions never receive another junction's camera observation.
 */
export function resolveSharedJunctionState(params: {
  network: BhopalNetworkGraph;
  intersectionId: string;
  snapshot: SimulationSnapshot | null;
  sharedObservation: CanonicalCameraObservation | null | undefined;
  controlledDemoMode?: boolean;
  isTelemetryStale?: boolean;
  nowMs?: number;
}): SharedJunctionState {
  const {
    network,
    intersectionId,
    snapshot,
    sharedObservation,
    controlledDemoMode = false,
    nowMs,
  } = params;
  const sig = snapshot?.signals[intersectionId];

  const allowedJunction = !controlledDemoMode || intersectionId === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID;
  const matchesThisJunction = Boolean(
    allowedJunction &&
      sharedObservation &&
      sharedObservation.intersectionId === intersectionId &&
      hasAcceptedObservations(sharedObservation),
  );

  if (matchesThisJunction && sharedObservation) {
    const freshness = evaluateCameraObservationFreshness(sharedObservation, { nowMs });
    const mappedSegmentIds = Array.from(
      getMappedSegmentIdsForObservation(network, sharedObservation),
    );
    const trafficColor = classifyTrafficColorFromCamera(sharedObservation, { nowMs });
    return {
      intersectionId,
      usesCameraObservation: true,
      cameraFreshness: freshness,
      trafficColor,
      sourceLabel: freshness.sourceBadge,
      cameraObservation: sharedObservation,
      mappedSegmentIds,
    };
  }

  if (controlledDemoMode) {
    return {
      intersectionId,
      usesCameraObservation: false,
      cameraFreshness: {
        hasObservation: false,
        isFresh: false,
        isStale: false,
        ageSec: null,
        sourceBadge: 'UNAVAILABLE',
        explanation:
          intersectionId === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID
            ? ZERO_OBSERVATIONS_LABEL
            : 'Controlled demo mode (MP Nagar only) — zero observations / awaiting camera data.',
      },
      trafficColor: TRAFFIC_COLOR_SPECS.GREY,
      sourceLabel: 'UNAVAILABLE',
      cameraObservation: null,
      mappedSegmentIds: [],
    };
  }

  const trafficColor = sig
    ? classifyTrafficColorFromSim({
        occupancyPct: sig.occupancyPct,
        isStale: params.isTelemetryStale,
      })
    : TRAFFIC_COLOR_SPECS.GREY;

  return {
    intersectionId,
    usesCameraObservation: false,
    cameraFreshness: {
      hasObservation: false,
      isFresh: false,
      isStale: false,
      ageSec: null,
      sourceBadge: sig ? 'SIMULATED' : 'UNAVAILABLE',
      explanation: sig
        ? 'No camera observation assigned to this junction. Displaying simulation state.'
        : 'No signal data available.',
    },
    trafficColor,
    sourceLabel: sig ? 'SIMULATED' : 'UNAVAILABLE',
    cameraObservation: null,
    mappedSegmentIds: [],
  };
}

export interface SharedSegmentState {
  segmentId: string;
  usesCameraObservation: boolean;
  cameraFreshness: ObservationFreshnessResult;
  trafficColor: OperatorTrafficClassification;
  sourceLabel: CanonicalSourceBadge;
  cameraObservation: CanonicalCameraObservation | null;
}

/**
 * Resolves canonical colour & provenance for a single road segment.
 * Camera observation colours apply STRICTLY to segments mapped to that observation's
 * junction & approach axis. All other roads remain separately labelled SIMULATED.
 */
export function resolveSharedSegmentState(params: {
  network: BhopalNetworkGraph;
  segmentId: string;
  snapshot: SimulationSnapshot | null;
  sharedObservation: CanonicalCameraObservation | null | undefined;
  controlledDemoMode?: boolean;
  isTelemetryStale?: boolean;
  nowMs?: number;
}): SharedSegmentState {
  const {
    network,
    segmentId,
    snapshot,
    sharedObservation,
    controlledDemoMode = false,
    nowMs,
  } = params;
  const metrics = snapshot?.segmentMetrics[segmentId];
  const obsEligible =
    sharedObservation &&
    (!controlledDemoMode ||
      sharedObservation.intersectionId === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID);
  const mappedIds = obsEligible
    ? getMappedSegmentIdsForObservation(network, sharedObservation)
    : new Set<string>();

  if (obsEligible && sharedObservation && mappedIds.has(segmentId)) {
    const freshness = evaluateCameraObservationFreshness(sharedObservation, { nowMs });
    return {
      segmentId,
      usesCameraObservation: true,
      cameraFreshness: freshness,
      trafficColor: classifyTrafficColorFromCamera(sharedObservation, { nowMs }),
      sourceLabel: freshness.sourceBadge,
      cameraObservation: sharedObservation,
    };
  }

  if (controlledDemoMode) {
    return {
      segmentId,
      usesCameraObservation: false,
      cameraFreshness: {
        hasObservation: false,
        isFresh: false,
        isStale: false,
        ageSec: null,
        sourceBadge: 'UNAVAILABLE',
        explanation: ZERO_OBSERVATIONS_LABEL,
      },
      trafficColor: TRAFFIC_COLOR_SPECS.GREY,
      sourceLabel: 'UNAVAILABLE',
      cameraObservation: null,
    };
  }

  const maxOcc = metrics
    ? Math.max(metrics.forwardOccupancyPct, metrics.reverseOccupancyPct)
    : null;
  const trafficColor = metrics
    ? classifyTrafficColorFromSim({
        congestionLevel: metrics.congestionLevel,
        occupancyPct: maxOcc,
        closed: metrics.closed,
        closureSeverity: metrics.closureSeverity,
        isStale: params.isTelemetryStale,
      })
    : TRAFFIC_COLOR_SPECS.GREY;

  return {
    segmentId,
    usesCameraObservation: false,
    cameraFreshness: {
      hasObservation: false,
      isFresh: false,
      isStale: false,
      ageSec: null,
      sourceBadge: metrics ? 'SIMULATED' : 'UNAVAILABLE',
      explanation: metrics
        ? 'No camera observation mapped to this road segment. Displaying simulation.'
        : 'No traffic data available for this road segment.',
    },
    trafficColor,
    sourceLabel: metrics ? 'SIMULATED' : 'UNAVAILABLE',
    cameraObservation: null,
  };
}

/**
 * Generates a synchronized signal recommendation consuming the same canonical
 * camera observation when it belongs to this junction and is fresh; otherwise
 * falls back safely to simulation with an explicit explanation.
 * All existing safety locks (Shadow Mode, SAFETY_BLOCK, spillback, emergency, bounds) stay intact.
 */
export function generateSynchronizedSignalRecommendation(params: {
  network: BhopalNetworkGraph;
  intersectionId: string;
  intersectionName: string;
  snapshot: SimulationSnapshot | null;
  sharedObservation: CanonicalCameraObservation | null | undefined;
  controlledDemoMode?: boolean;
  nowMs?: number;
}): {
  recommendation: SignalRecommendation;
  cameraUsed: boolean;
  fallbackReason: string | null;
  sourceLabel: CanonicalSourceBadge;
  freshness: ObservationFreshnessResult;
  canonicalObservation: CanonicalCameraObservation | null;
  cameraQueueEstimate: number | null;
  directionalQueueAvailable: boolean;
} {
  const {
    network,
    intersectionId,
    intersectionName,
    snapshot,
    sharedObservation,
    controlledDemoMode = false,
    nowMs,
  } = params;
  const sig = snapshot?.signals[intersectionId];

  const incident = network.segments.filter(
    (s) => s.toId === intersectionId || (s.bidirectional && s.fromId === intersectionId),
  );
  let nsFlow = 0;
  let ewFlow = 0;
  for (const seg of incident) {
    const m = snapshot?.segmentMetrics[seg.id];
    if (!m) continue;
    if (seg.axis === 'NS') nsFlow += m.flowVehPerHour;
    else ewFlow += m.flowVehPerHour;
  }

  // Prefer fresh canonical shared camera observation belonging to THIS junction.
  const junctionAllowed = !controlledDemoMode || intersectionId === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID;
  const sharedMatches = Boolean(
    junctionAllowed &&
      sharedObservation &&
      sharedObservation.intersectionId === intersectionId &&
      hasAcceptedObservations(sharedObservation),
  );
  const sharedFreshness = evaluateCameraObservationFreshness(
    sharedMatches ? sharedObservation : null,
    { nowMs },
  );
  const sharedSufficiency = sharedMatches
    ? isObservationSufficientForColor(sharedObservation)
    : null;

  if (
    sharedMatches &&
    sharedObservation &&
    sharedFreshness.isFresh &&
    sharedSufficiency?.sufficient
  ) {
    const recommendation = generateSignalRecommendation({
      intersectionId,
      intersectionName,
      signal: sig,
      nsFlowDemand: nsFlow / 60,
      ewFlowDemand: ewFlow / 60,
      cameraDirectionCounts: sharedObservation.directionCounts,
      cameraQueueCount: sharedObservation.estimatedQueueCount,
      cameraActive: true,
      dataSource: 'Local Camera Observation',
    });
    return {
      recommendation,
      cameraUsed: true,
      fallbackReason: null,
      sourceLabel: 'CAMERA OBSERVED',
      freshness: sharedFreshness,
      canonicalObservation: sharedObservation,
      cameraQueueEstimate: isValidFiniteNumber(sharedObservation.estimatedQueueCount)
        ? Math.max(0, Math.round(sharedObservation.estimatedQueueCount))
        : null,
      directionalQueueAvailable: false,
    };
  }

  // In controlled demo mode, never silently substitute simulation demand for missing/insufficient/stale camera data.
  if (controlledDemoMode) {
    const fallbackReason = sharedMatches && sharedFreshness.isStale
      ? `Camera observation is stale (${sharedFreshness.ageSec ?? '?'}s old, >${STALE_OBSERVATION_THRESHOLD_SEC}s limit). Holding safe advisory until fresh MP Nagar observations arrive.`
      : sharedMatches && sharedSufficiency && !sharedSufficiency.sufficient
        ? sharedSufficiency.reason
        : `${ZERO_OBSERVATIONS_LABEL}. Holding safe advisory — Shadow Mode & SAFETY_BLOCK remain active.`;

    // Preserve safety lock states (emergency preemption, spillback block) when present
    const recommendation = generateSignalRecommendation({
      intersectionId,
      intersectionName,
      signal: sig ? { ...sig, occupancyPct: sig.spillbackGated || sig.occupancyPct >= 80 ? sig.occupancyPct : 0, queueByAxis: { NS: 0, EW: 0 }, directionalCounts: { N: 0, S: 0, E: 0, W: 0 } } : null,
      nsFlowDemand: 0,
      ewFlowDemand: 0,
      cameraDirectionCounts: null,
      cameraQueueCount: null,
      cameraActive: false,
      dataSource: 'Unavailable',
    });
    return {
      recommendation: {
        ...recommendation,
        headline:
          recommendation.safetyStatus === 'EMERGENCY_PREEMPT' ||
          recommendation.safetyStatus === 'SAFETY_BLOCK_SPILLBACK'
            ? recommendation.headline
            : 'Awaiting eligible MP Nagar camera observations — hold advisory',
        reason: fallbackReason,
        sourceSummary: fallbackReason,
      },
      cameraUsed: false,
      fallbackReason,
      sourceLabel: sharedMatches && sharedFreshness.isStale ? 'STALE' : 'UNAVAILABLE',
      freshness: sharedFreshness,
      canonicalObservation: sharedMatches && sharedObservation ? sharedObservation : null,
      cameraQueueEstimate:
        sharedMatches &&
        sharedObservation &&
        isValidFiniteNumber(sharedObservation.estimatedQueueCount)
          ? Math.max(0, Math.round(sharedObservation.estimatedQueueCount))
          : null,
      directionalQueueAvailable: false,
    };
  }

  // Check snapshot-level real CV telemetry as secondary existing source (if fresh & not in fallback)
  const pred = snapshot?.predictiveControl?.trafficStates[intersectionId];
  const snapCv = sig?.cvTelemetry ?? null;
  const snapCvFresh = Boolean(
    snapCv &&
      sig?.activeControlSource === 'REAL_CV_INFERENCE' &&
      !pred?.fallbackActive &&
      !isObservationStale({
        timestampIso: snapCv.measuredAtIso,
        thresholdSec: STALE_OBSERVATION_THRESHOLD_SEC,
        nowMs,
      }),
  );

  if (snapCvFresh && snapCv) {
    const recommendation = generateSignalRecommendation({
      intersectionId,
      intersectionName,
      signal: sig,
      nsFlowDemand: nsFlow / 60,
      ewFlowDemand: ewFlow / 60,
      cameraDirectionCounts: snapCv.directionCounts,
      cameraQueueCount: snapCv.estimatedQueueCount,
      cameraActive: true,
      dataSource: 'Local Camera Observation',
    });
    const parsedSnapMs = Date.parse(snapCv.measuredAtIso);
    const snapAgeSec = Number.isFinite(parsedSnapMs)
      ? Math.max(0, Math.round(((nowMs ?? Date.now()) - parsedSnapMs) / 1000))
      : null;
    return {
      recommendation,
      cameraUsed: true,
      fallbackReason: null,
      sourceLabel: 'CAMERA OBSERVED',
      freshness: {
        hasObservation: true,
        isFresh: true,
        isStale: false,
        ageSec: snapAgeSec,
        sourceBadge: 'CAMERA OBSERVED',
        explanation: 'Fresh snapshot camera telemetry.',
      },
      canonicalObservation: null,
      cameraQueueEstimate: isValidFiniteNumber(snapCv.estimatedQueueCount)
        ? Math.max(0, Math.round(snapCv.estimatedQueueCount))
        : null,
      directionalQueueAvailable: false,
    };
  }

  const fallbackReason = sharedMatches && sharedFreshness.isStale
    ? `Camera observation is stale (${sharedFreshness.ageSec ?? '?'}s old, >${STALE_OBSERVATION_THRESHOLD_SEC}s limit). Switched safely to simulation fallback.`
    : pred?.fallbackActive
      ? 'Camera telemetry entered safe fallback mode. Using simulation state.'
      : 'No fresh camera observation is assigned to this junction. Using simulation fallback.';

  const recommendation = generateSignalRecommendation({
    intersectionId,
    intersectionName,
    signal: sig,
    nsFlowDemand: nsFlow / 60,
    ewFlowDemand: ewFlow / 60,
    cameraDirectionCounts: null,
    cameraQueueCount: null,
    cameraActive: false,
    dataSource: sig ? 'Simulated Traffic' : 'Unavailable',
  });

  return {
    recommendation,
    cameraUsed: false,
    fallbackReason,
    sourceLabel: sharedMatches && sharedFreshness.isStale
      ? 'STALE'
      : sig
        ? 'SIMULATED'
        : 'UNAVAILABLE',
    freshness: sharedFreshness,
    canonicalObservation: sharedMatches && sharedObservation ? sharedObservation : null,
    cameraQueueEstimate:
      sharedMatches &&
      sharedObservation &&
      isValidFiniteNumber(sharedObservation.estimatedQueueCount)
        ? Math.max(0, Math.round(sharedObservation.estimatedQueueCount))
        : null,
    directionalQueueAvailable: Boolean(sig),
  };
}

/**
 * Formats vehicle class breakdown honoring bhopal_5class grouping
 * (auto-rickshaws & e-rickshaws are grouped under "Cars & Autos").
 */
export function formatVehicleClassBreakdown(obs: CanonicalCameraObservation): Array<{
  key: CvVehicleClass;
  label: string;
  count: number;
}> {
  const cc = obs.vehicleClassCounts;
  const isBhopal5 = obs.activeProfileId === 'bhopal_5class';
  return [
    { key: 'car', label: isBhopal5 ? 'Cars & Autos' : 'Cars', count: cc.car ?? 0 },
    { key: 'motorcycle', label: 'Motorcycles', count: cc.motorcycle ?? 0 },
    { key: 'bus', label: 'Buses', count: cc.bus ?? 0 },
    { key: 'truck', label: 'Trucks', count: cc.truck ?? 0 },
    { key: 'bicycle', label: 'Bicycles', count: cc.bicycle ?? 0 },
  ];
}

/**
 * Safe isolated storage helpers for demo observation persistence across
 * Presentation Mode exit and route navigation.
 */
export function persistDemoObservation(obs: CanonicalCameraObservation | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!obs) {
      window.localStorage.removeItem(DEMO_OBSERVATION_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(DEMO_OBSERVATION_STORAGE_KEY, JSON.stringify(obs));
  } catch {
    // Ignore storage quota or private-browsing errors cleanly
  }
}

export function loadDemoObservation(): CanonicalCameraObservation | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(DEMO_OBSERVATION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CanonicalCameraObservation;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.intersectionId !== 'string') {
      return null;
    }
    if (parsed.measuredAtIso !== null && parsed.measuredAtIso !== undefined && !isValidTimestampIso(parsed.measuredAtIso)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearDemoObservationStorage(): void {
  persistDemoObservation(null);
}

/**
 * Generates a lightweight unique session ID for an isolated demo video session.
 */
export function createDemoSessionId(prefix = 'demo-cam'): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 7);
  return `${prefix}-${ts}-${rand}`;
}

/**
 * Helper to compute calibrated queue length in metres ONLY when calibration is valid.
 */
export function computeQueueMetersIfCalibrated(
  queueCount: number,
  calibrated: boolean,
): number | null {
  if (!calibrated) return null;
  if (!isValidFiniteNumber(queueCount) || queueCount < 0) return null;
  return Number((queueCount * DEFAULT_QUEUED_VEHICLE_SPACING_M).toFixed(1));
}
