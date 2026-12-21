import {
  BHOPAL_NETWORK,
  INTERSECTION_BY_ID,
  haversineMeters,
} from '../traffic/bhopalNetwork.ts';
import type {
  ActiveClosureInfo,
  BhopalNetworkGraph,
  CongestionLevel,
  RoadSegment,
  RoutePrediction,
  SegmentMetrics,
  SignalControlMode,
  SignalState,
} from '../types/traffic.ts';
import type {
  DownstreamArrivalForecast,
  IntersectionTrafficStateEstimate,
} from '../predictive/types.ts';
import {
  BASELINE_CONFIG_VERSION,
  DEFAULT_CONTROLLER_PARAMETERS,
  validateControllerParameters,
} from '../explainability/parameters.ts';
import { buildSignalDecisionExplanation } from '../explainability/decisionExplainer.ts';
import type {
  ControllerParameters,
  SignalDecisionExplanation,
} from '../explainability/types.ts';

export const MIN_GREEN_SECONDS = 15; // Includes 7s Walk + 8s Pedestrian Clearance
export const MAX_GREEN_SECONDS = 55;
export const YELLOW_CLEARANCE_SECONDS = 3;
export const ALL_RED_CLEARANCE_SECONDS = 2;
export const PEDESTRIAN_MIN_CLEARANCE_SEC = 15;
export const REFERENCE_CYCLE_SECONDS = 64;

/**
 * Mulberry32 deterministic PRNG for reproducible arrival schedules and benchmarks.
 */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Calibrated PCU capacity per lane per km for Bhopal macro-corridor simulation.
 * Partial closures halve both effective lanes and effective speed limit.
 */
export function getEffectiveSegmentCapacity(
  segment: RoadSegment,
  closure?: ActiveClosureInfo,
): { effectiveLanes: number; effectiveSpeedLimitKmh: number; capacityPcuPerKm: number; jamPcuPerKm: number } {
  const factor = closure?.severity === 'partial' ? 0.5 : 1.0;
  const effectiveLanes = Math.max(0.5, segment.lanes * factor);
  const effectiveSpeedLimitKmh = Math.max(12, segment.speedLimitKmh * factor);
  // Calibrated so high-demand urban platoons cross 0.7-1.2 V/C and >80% occupancy realistically
  const capacityPcuPerKm = effectiveLanes * 6.0;
  const jamPcuPerKm = effectiveLanes * 9.0;
  return {
    effectiveLanes,
    effectiveSpeedLimitKmh,
    capacityPcuPerKm,
    jamPcuPerKm,
  };
}

/**
 * Bureau of Public Roads (BPR) volume-delay travel time function.
 * t = t0 * (1 + alpha * (density / capacity)^beta)
 */
export function estimateSegmentTravelTime(
  segment: RoadSegment,
  metrics?: SegmentMetrics,
  closure?: ActiveClosureInfo,
  cvEndpointState?: IntersectionTrafficStateEstimate,
): { freeFlowSec: number; congestionDelaySec: number; totalSec: number } {
  const { effectiveSpeedLimitKmh, capacityPcuPerKm } = getEffectiveSegmentCapacity(
    segment,
    closure,
  );
  const baseFreeFlowMs = (segment.speedLimitKmh * 1000) / 3600;
  const effectiveFreeFlowMs = (effectiveSpeedLimitKmh * 1000) / 3600;
  const baseFreeFlowSec = segment.lengthMeters / Math.max(baseFreeFlowMs, 1);
  const effectiveFreeFlowSec = segment.lengthMeters / Math.max(effectiveFreeFlowMs, 1);

  // Any speed penalty from a partial closure is counted as congestion/work-zone delay above nominal free flow
  const partialClosureDelay = Math.max(0, effectiveFreeFlowSec - baseFreeFlowSec);

  // Camera-informed delay contribution ONLY when fresh, high-confidence REAL_CV_INFERENCE is active
  let cvExtraDelaySec = 0;
  if (
    cvEndpointState &&
    cvEndpointState.activeControlSource === 'REAL_CV_INFERENCE' &&
    !cvEndpointState.fallbackActive &&
    cvEndpointState.cameraDerived
  ) {
    // Use calibrated speed ONLY when valid calibration exists; NEVER use uncalibrated speed!
    if (
      cvEndpointState.calibrationAvailable &&
      cvEndpointState.calibratedSpeedKmh !== null &&
      cvEndpointState.calibratedSpeedKmh >= 5 &&
      cvEndpointState.calibratedSpeedKmh < effectiveSpeedLimitKmh
    ) {
      const calibratedMs = (cvEndpointState.calibratedSpeedKmh * 1000) / 3600;
      const cvTravelSec = segment.lengthMeters / Math.max(calibratedMs, 1);
      // Weight calibrated CV speed penalty by measurement confidence
      const weight = Math.max(0.25, Math.min(0.75, cvEndpointState.confidence * 0.75));
      cvExtraDelaySec = Math.max(0, (cvTravelSec - effectiveFreeFlowSec) * weight);
    } else if (
      cvEndpointState.cameraDerived.approxCongestionLevel === 'heavy' ||
      cvEndpointState.cameraDerived.approxCongestionLevel === 'gridlock'
    ) {
      // Uncalibrated congestion still informs conservative delay floor without fabricating speed
      const factor = cvEndpointState.cameraDerived.approxCongestionLevel === 'gridlock' ? 0.35 : 0.18;
      cvExtraDelaySec = effectiveFreeFlowSec * factor * cvEndpointState.confidence;
    }
  }

  if (!metrics) {
    return {
      freeFlowSec: baseFreeFlowSec,
      congestionDelaySec: partialClosureDelay + cvExtraDelaySec,
      totalSec: baseFreeFlowSec + partialClosureDelay + cvExtraDelaySec,
    };
  }

  const pcuDensityPerKm = metrics.pcuLoad / Math.max(0.2, segment.lengthMeters / 1000);
  const vcRatio = Math.min(2.5, pcuDensityPerKm / Math.max(capacityPcuPerKm, 0.5));
  // Standard BPR parameters (alpha = 0.45 for urban signalized arterials, beta = 2.6)
  const bprDelay = effectiveFreeFlowSec * (0.45 * Math.pow(vcRatio, 2.6));
  const congestionDelaySec = partialClosureDelay + Math.max(bprDelay, cvExtraDelaySec);

  return {
    freeFlowSec: baseFreeFlowSec,
    congestionDelaySec,
    totalSec: baseFreeFlowSec + congestionDelaySec,
  };
}

export function classifyCongestion(
  avgSpeedKmh: number,
  speedLimitKmh: number,
  occupancyPct: number,
): CongestionLevel {
  const speedRatio = avgSpeedKmh / Math.max(speedLimitKmh, 1);
  if (occupancyPct >= 80 || speedRatio < 0.28) return 'gridlock';
  if (occupancyPct >= 55 || speedRatio < 0.52) return 'heavy';
  if (occupancyPct >= 28 || speedRatio < 0.78) return 'moderate';
  return 'free';
}

interface AdjacencyEdge {
  toId: string;
  segment: RoadSegment;
  direction: 'forward' | 'reverse';
}

export function buildAdjacencyList(
  graph: BhopalNetworkGraph = BHOPAL_NETWORK,
): Map<string, AdjacencyEdge[]> {
  const adj = new Map<string, AdjacencyEdge[]>();
  for (const node of graph.intersections) {
    adj.set(node.id, []);
  }
  for (const seg of graph.segments) {
    adj.get(seg.fromId)?.push({ toId: seg.toId, segment: seg, direction: 'forward' });
    if (seg.bidirectional) {
      adj.get(seg.toId)?.push({ toId: seg.fromId, segment: seg, direction: 'reverse' });
    }
  }
  return adj;
}

/**
 * Computes true arterial progression offsets from a central reference hub (board-office)
 * using shortest free-flow travel times modulo REFERENCE_CYCLE_SECONDS.
 */
export function computeCorridorProgressionOffsets(
  graph: BhopalNetworkGraph = BHOPAL_NETWORK,
  hubId = 'board-office',
): Record<string, number> {
  const adj = buildAdjacencyList(graph);
  const distSec = new Map<string, number>();
  for (const n of graph.intersections) distSec.set(n.id, Infinity);
  distSec.set(hubId, 0);

  const unvisited = new Set(graph.intersections.map((n) => n.id));
  while (unvisited.size > 0) {
    let cur: string | null = null;
    let best = Infinity;
    for (const id of unvisited) {
      const d = distSec.get(id) ?? Infinity;
      if (d < best) {
        best = d;
        cur = id;
      }
    }
    if (!cur || best === Infinity) break;
    unvisited.delete(cur);

    for (const edge of adj.get(cur) ?? []) {
      const progSpeedMs = (edge.segment.speedLimitKmh * 0.85 * 1000) / 3600;
      const travelSec = edge.segment.lengthMeters / Math.max(progSpeedMs, 1);
      const nextDist = best + travelSec;
      if (nextDist < (distSec.get(edge.toId) ?? Infinity)) {
        distSec.set(edge.toId, nextDist);
      }
    }
  }

  const offsets: Record<string, number> = {};
  for (const n of graph.intersections) {
    const t = distSec.get(n.id) ?? 0;
    offsets[n.id] = Number.isFinite(t) ? Math.round(t) % REFERENCE_CYCLE_SECONDS : 0;
  }
  return offsets;
}

/**
 * Shortest / fastest path routing using Dijkstra or A* (admissible Haversine heuristic).
 * Avoids 'full' closures and applies 50% capacity/speed penalty to 'partial' closures.
 */
export function computeRoute(params: {
  originId: string;
  destinationId: string;
  algorithm: 'dijkstra' | 'astar';
  segmentMetrics?: Record<string, SegmentMetrics>;
  signals?: Record<string, SignalState>;
  closedSegmentIds?: Set<string>;
  closuresBySegment?: Map<string, ActiveClosureInfo>;
  trafficStates?: Record<string, IntersectionTrafficStateEstimate>;
  graph?: BhopalNetworkGraph;
}): RoutePrediction {
  const {
    originId,
    destinationId,
    algorithm,
    segmentMetrics = {},
    signals = {},
    closedSegmentIds = new Set<string>(),
    closuresBySegment = new Map<string, ActiveClosureInfo>(),
    trafficStates = {},
    graph = BHOPAL_NETWORK,
  } = params;

  // Build unified closure lookup (closedSegmentIds treated as 'full' for backward compatibility)
  const effectiveClosures = new Map<string, ActiveClosureInfo>(closuresBySegment);
  for (const id of closedSegmentIds) {
    if (!effectiveClosures.has(id)) {
      effectiveClosures.set(id, { segmentId: id, reason: 'Closed', severity: 'full' });
    }
  }

  const fullClosedIds = Array.from(effectiveClosures.values())
    .filter((c) => c.severity === 'full')
    .map((c) => c.segmentId);
  const fullClosedSet = new Set(fullClosedIds);

  const intersectionMap = new Map(graph.intersections.map((n) => [n.id, n]));
  const destinationNode = intersectionMap.get(destinationId);
  if (!intersectionMap.has(originId) || !destinationNode) {
    return {
      algorithm,
      originId,
      destinationId,
      nodeIds: [],
      segmentIds: [],
      waypoints: [],
      totalDistanceMeters: 0,
      freeFlowSeconds: 0,
      congestionDelaySeconds: 0,
      signalDelaySeconds: 0,
      predictedEtaSeconds: 0,
      closedSegmentsAvoided: fullClosedIds,
      partialClosureSegmentsUsed: [],
      reachable: false,
      dataSource: 'PREDICTED',
    };
  }

  if (originId === destinationId) {
    return {
      algorithm,
      originId,
      destinationId,
      nodeIds: [originId],
      segmentIds: [],
      waypoints: [[destinationNode.lat, destinationNode.lng]],
      totalDistanceMeters: 0,
      freeFlowSeconds: 0,
      congestionDelaySeconds: 0,
      signalDelaySeconds: 0,
      predictedEtaSeconds: 0,
      closedSegmentsAvoided: fullClosedIds,
      partialClosureSegmentsUsed: [],
      reachable: true,
      dataSource: 'PREDICTED',
    };
  }

  const adj = buildAdjacencyList(graph);
  const gScore = new Map<string, number>();
  const fScore = new Map<string, number>();
  const prevNode = new Map<string, string>();
  const prevEdge = new Map<string, AdjacencyEdge>();
  const visited = new Set<string>();
  const openSet = new Set<string>([originId]);

  // Admissible heuristic: straight-line distance at 65 km/h max corridor speed
  const maxSpeedMs = (65 * 1000) / 3600;
  const heuristic = (nodeId: string): number => {
    if (algorithm === 'dijkstra') return 0;
    const node = intersectionMap.get(nodeId);
    if (!node) return 0;
    return haversineMeters(node.lat, node.lng, destinationNode.lat, destinationNode.lng) / maxSpeedMs;
  };

  for (const node of graph.intersections) {
    gScore.set(node.id, Infinity);
    fScore.set(node.id, Infinity);
  }
  gScore.set(originId, 0);
  fScore.set(originId, heuristic(originId));

  const selectActiveCvEndpoint = (
    toId: string,
    fromId: string,
  ): IntersectionTrafficStateEstimate | undefined => {
    const toState = trafficStates[toId];
    if (toState && toState.activeControlSource === 'REAL_CV_INFERENCE' && !toState.fallbackActive) {
      return toState;
    }
    const fromState = trafficStates[fromId];
    if (
      fromState &&
      fromState.activeControlSource === 'REAL_CV_INFERENCE' &&
      !fromState.fallbackActive
    ) {
      return fromState;
    }
    return undefined;
  };

  while (openSet.size > 0) {
    let current: string | null = null;
    let bestF = Infinity;
    for (const candidate of openSet) {
      const score = fScore.get(candidate) ?? Infinity;
      if (score < bestF) {
        bestF = score;
        current = candidate;
      }
    }

    if (!current || current === destinationId) break;

    openSet.delete(current);
    visited.add(current);

    for (const edge of adj.get(current) ?? []) {
      if (visited.has(edge.toId)) continue;
      if (fullClosedSet.has(edge.segment.id)) continue;

      const closure = effectiveClosures.get(edge.segment.id);
      const metrics = segmentMetrics[edge.segment.id];
      const cvEndpoint = selectActiveCvEndpoint(edge.toId, current);
      const { totalSec } = estimateSegmentTravelTime(edge.segment, metrics, closure, cvEndpoint);
      const signal = signals[edge.toId];
      const signalPenalty = computeExpectedSignalDelay(signal, edge.segment.axis);

      const tentativeG = (gScore.get(current) ?? Infinity) + totalSec + signalPenalty;
      if (tentativeG < (gScore.get(edge.toId) ?? Infinity)) {
        prevNode.set(edge.toId, current);
        prevEdge.set(edge.toId, edge);
        gScore.set(edge.toId, tentativeG);
        fScore.set(edge.toId, tentativeG + heuristic(edge.toId));
        openSet.add(edge.toId);
      }
    }
  }

  if (!prevNode.has(destinationId)) {
    return {
      algorithm,
      originId,
      destinationId,
      nodeIds: [],
      segmentIds: [],
      waypoints: [],
      totalDistanceMeters: 0,
      freeFlowSeconds: 0,
      congestionDelaySeconds: 0,
      signalDelaySeconds: 0,
      predictedEtaSeconds: 0,
      closedSegmentsAvoided: fullClosedIds,
      partialClosureSegmentsUsed: [],
      reachable: false,
      dataSource: 'PREDICTED',
    };
  }

  const nodeIds: string[] = [];
  const edges: AdjacencyEdge[] = [];
  let cursor: string | undefined = destinationId;
  while (cursor) {
    nodeIds.unshift(cursor);
    const edge = prevEdge.get(cursor);
    if (edge) edges.unshift(edge);
    cursor = prevNode.get(cursor);
  }

  const segmentIds: string[] = [];
  const partialClosureSegmentsUsed: string[] = [];
  const waypoints: [number, number][] = [];
  let totalDistanceMeters = 0;
  let freeFlowSeconds = 0;
  let congestionDelaySeconds = 0;
  let signalDelaySeconds = 0;

  for (const edge of edges) {
    segmentIds.push(edge.segment.id);
    const closure = effectiveClosures.get(edge.segment.id);
    if (closure?.severity === 'partial') {
      partialClosureSegmentsUsed.push(edge.segment.id);
    }
    totalDistanceMeters += edge.segment.lengthMeters;
    const edgeFromId = edge.direction === 'forward' ? edge.segment.fromId : edge.segment.toId;
    const timing = estimateSegmentTravelTime(
      edge.segment,
      segmentMetrics[edge.segment.id],
      closure,
      selectActiveCvEndpoint(edge.toId, edgeFromId),
    );
    freeFlowSeconds += timing.freeFlowSec;
    congestionDelaySeconds += timing.congestionDelaySec;
    signalDelaySeconds += computeExpectedSignalDelay(signals[edge.toId], edge.segment.axis);

    const pts =
      edge.direction === 'forward'
        ? edge.segment.waypoints
        : [...edge.segment.waypoints].reverse();
    for (let i = 0; i < pts.length; i++) {
      if (waypoints.length > 0 && i === 0) continue;
      waypoints.push(pts[i]);
    }
  }

  return {
    algorithm,
    originId,
    destinationId,
    nodeIds,
    segmentIds,
    waypoints,
    totalDistanceMeters: Math.round(totalDistanceMeters),
    freeFlowSeconds: Math.round(freeFlowSeconds),
    congestionDelaySeconds: Math.round(congestionDelaySeconds),
    signalDelaySeconds: Math.round(signalDelaySeconds),
    predictedEtaSeconds: Math.round(freeFlowSeconds + congestionDelaySeconds + signalDelaySeconds),
    closedSegmentsAvoided: fullClosedIds,
    partialClosureSegmentsUsed,
    reachable: true,
    dataSource: 'PREDICTED',
  };
}

function computeExpectedSignalDelay(
  signal: SignalState | undefined,
  approachAxis: 'NS' | 'EW',
): number {
  if (!signal) return 8;
  if (signal.phase === 'ALL_RED') {
    return signal.nextAxis === approachAxis ? signal.remainingSeconds : 18;
  }
  if (signal.activeAxis !== approachAxis) {
    return Math.min(30, signal.remainingSeconds + YELLOW_CLEARANCE_SECONDS + ALL_RED_CLEARANCE_SECONDS);
  }
  return signal.phase === 'YELLOW' ? 20 : 4;
}

/**
 * Safety-bounded Adaptive, Coordinated Green-Wave, Spillback-Guarded, and Experimental DRL Signal Timing Planner.
 * Strictly enforces MIN_GREEN_SECONDS (15s pedestrian minimum) <= greenSeconds <= MAX_GREEN_SECONDS (55s).
 * Accepts optional bounded ControllerParameters (defaulting to Module 5 baseline v0) and emits a
 * transparent SignalDecisionExplanation directly from actual controller inputs & constraints.
 */
export function computeNextPhaseDuration(params: {
  signal: SignalState;
  nextAxis: 'NS' | 'EW';
  downstreamMaxOccupancy: number;
  simClockSec: number;
  mode: SignalControlMode;
  trafficState?: IntersectionTrafficStateEstimate;
  incomingForecasts?: DownstreamArrivalForecast[];
  controllerParams?: ControllerParameters;
  configVersion?: string;
  recordedAtIso?: string;
  cooperativeCycleSec?: number;
  cooperativeOffsetSec?: number;
  cooperativeGreenAdjustmentSec?: number;
  intersectionNameOverride?: string;
}): {
  greenSeconds: number;
  gated: boolean;
  reason: string;
  sourceUsed: 'REAL_CV_INFERENCE' | 'SIMULATION' | 'MANUAL';
  explanation: SignalDecisionExplanation;
} {
  const {
    signal,
    nextAxis,
    downstreamMaxOccupancy,
    simClockSec,
    mode,
    trafficState,
    incomingForecasts = [],
    controllerParams,
    configVersion = BASELINE_CONFIG_VERSION,
    recordedAtIso = new Date().toISOString(),
    cooperativeCycleSec,
    cooperativeOffsetSec,
    cooperativeGreenAdjustmentSec = 0,
    intersectionNameOverride,
  } = params;

  // Always enforce parameter bounds defensively even if called programmatically
  const activeParams: ControllerParameters = controllerParams
    ? validateControllerParameters(controllerParams, { strict: false }).parameters
    : DEFAULT_CONTROLLER_PARAMETERS;

  const isDefaultParams =
    activeParams.cameraConfidenceWeight === DEFAULT_CONTROLLER_PARAMETERS.cameraConfidenceWeight &&
    activeParams.predictionHorizonSec === DEFAULT_CONTROLLER_PARAMETERS.predictionHorizonSec &&
    activeParams.arrivalPressureWeight === DEFAULT_CONTROLLER_PARAMETERS.arrivalPressureWeight &&
    activeParams.queuePressureWeight === DEFAULT_CONTROLLER_PARAMETERS.queuePressureWeight &&
    activeParams.downstreamCapacityWeight === DEFAULT_CONTROLLER_PARAMETERS.downstreamCapacityWeight &&
    activeParams.congestionPenaltyWeight === DEFAULT_CONTROLLER_PARAMETERS.congestionPenaltyWeight;

  const intersectionName =
    intersectionNameOverride ??
    INTERSECTION_BY_ID.get(signal.intersectionId)?.name ??
    signal.intersectionId;
  const fixedBaselineSec = nextAxis === 'NS' ? signal.greenNsSeconds : signal.greenEwSeconds;
  const crossAxis: 'NS' | 'EW' = nextAxis === 'NS' ? 'EW' : 'NS';
  const simQueueSelected = nextAxis === 'NS' ? signal.queueByAxis.NS : signal.queueByAxis.EW;
  const simQueueOpposing = crossAxis === 'NS' ? signal.queueByAxis.NS : signal.queueByAxis.EW;

  const clampSafe = (sec: number) =>
    Math.max(MIN_GREEN_SECONDS, Math.min(MAX_GREEN_SECONDS, Math.round(sec)));

  const useCv =
    trafficState?.activeControlSource === 'REAL_CV_INFERENCE' &&
    !trafficState.fallbackActive &&
    trafficState.cameraDerived !== null;

  const receivingCapPct = trafficState?.fusedControlDemand.downstreamReceivingCapacityPct[nextAxis];
  const effectiveDownstreamOcc =
    receivingCapPct !== undefined
      ? Math.max(downstreamMaxOccupancy, 100 - receivingCapPct)
      : downstreamMaxOccupancy;

  const telemetryStatus = trafficState
    ? trafficState.fallbackActive
      ? `fallback (${trafficState.fallbackReason ?? trafficState.cameraHealth})`
      : trafficState.activeControlSource === 'REAL_CV_INFERENCE'
        ? `active (${trafficState.cameraHealth}, unc ${trafficState.uncertaintyPct}%)`
        : 'simulation-only'
    : 'simulation-only';

  const currentArrivalRateVehPerMin = trafficState?.cameraDerived
    ? trafficState.cameraDerived.arrivalRateVehPerMin[nextAxis]
    : incomingForecasts
        .filter((f) => f.axis === nextAxis)
        .reduce((sum, f) => sum + f.predictedArrivalRateVehPerMin, 0);

  // Scale 30s forecasts proportionally to the configured prediction horizon [15s..60s]
  const horizonScale = activeParams.predictionHorizonSec / 30;
  let incomingPlatoonActive = 0;
  let incomingPlatoonCross = 0;
  let predictedArrivalsActiveRaw = 0;
  for (const f of incomingForecasts) {
    const scaledExpected = f.expectedVehiclesNext30s * horizonScale;
    if (f.axis === nextAxis) {
      predictedArrivalsActiveRaw += scaledExpected;
    }
    if (f.staleOrFallback || f.dataSource !== 'REAL_CV_INFERENCE') continue;
    const certainty = Math.max(
      0.25,
      1 - f.travelTimeUncertaintySec / Math.max(20, f.estimatedTravelTimeSec * 1.5),
    );
    const weighted = scaledExpected * certainty * 0.45 * (activeParams.arrivalPressureWeight / 0.75);
    if (f.axis === nextAxis) incomingPlatoonActive += weighted;
    else incomingPlatoonCross += weighted;
  }

  // Fixed or Manual operator plan (safety-clamped, immutable precedence)
  if (mode === 'fixed' || mode === 'manual') {
    const greenSeconds = clampSafe(fixedBaselineSec);
    const sourceUsed: 'MANUAL' | 'SIMULATION' = mode === 'manual' ? 'MANUAL' : 'SIMULATION';
    const constraintsApplied = [
      mode === 'manual' ? 'MANUAL_OVERRIDE_PRECEDENCE' : 'FIXED_TIMING_LOCK',
      'MANDATORY_YELLOW_3S_ALL_RED_2S_CLEARANCE',
    ];
    if (fixedBaselineSec < MIN_GREEN_SECONDS) constraintsApplied.push('PEDESTRIAN_MIN_GREEN_15S');
    if (fixedBaselineSec > MAX_GREEN_SECONDS) constraintsApplied.push('MAX_GREEN_CEILING_55S');

    const reason =
      mode === 'manual'
        ? '[MANUAL] Operator timing override (safety-clamped 15s–55s)'
        : '[SIMULATION] Fixed-time cycle plan';

    const explanation = buildSignalDecisionExplanation({
      intersectionId: signal.intersectionId,
      intersectionName,
      approachAxis: nextAxis,
      signalPhase: 'GREEN',
      controlMode: mode,
      activeSource: sourceUsed,
      tick: simClockSec,
      recordedAtIso,
      configVersion,
      queueOnSelectedAxis: simQueueSelected,
      queueOnOpposingAxis: simQueueOpposing,
      estimatedQueuePressure: simQueueSelected,
      currentArrivalRateVehPerMin,
      predictedArrivalsInHorizon: predictedArrivalsActiveRaw,
      downstreamOccupancyPct: effectiveDownstreamOcc,
      cameraConfidence: useCv && trafficState ? trafficState.confidence : null,
      telemetryFreshnessSec: trafficState?.telemetryAgeSec ?? null,
      telemetryStatus,
      activeParameters: activeParams,
      baseGreenSec: fixedBaselineSec,
      queuePressureAdjustmentSec: 0,
      arrivalPressureAdjustmentSec: 0,
      downstreamCapacityAdjustmentSec: 0,
      congestionAdjustmentSec: 0,
      coordinationAdjustmentSec: 0,
      unclampedTargetSec: fixedBaselineSec,
      selectedGreenSec: greenSeconds,
      minGreenFloorSec: MIN_GREEN_SECONDS,
      maxGreenCeilingSec: MAX_GREEN_SECONDS,
      constraintsApplied,
      fixedBaselineSec,
      spillbackGated: false,
      reasonText: reason,
    });

    return { greenSeconds, gated: false, sourceUsed, reason, explanation };
  }

  const sourceUsed: 'REAL_CV_INFERENCE' | 'SIMULATION' = useCv ? 'REAL_CV_INFERENCE' : 'SIMULATION';

  // Camera confidence scaling (when tuned away from default 1.0, smoothly re-weights CV vs Sim pressure)
  const rawActiveCvOrSim = useCv
    ? (() => {
        const cvVal = trafficState!.cameraDerived!.queuePressureIndex[nextAxis];
        const fused = trafficState!.fusedControlDemand[nextAxis];
        if (isDefaultParams) return fused;
        const alpha = Math.max(0.15, Math.min(0.9, trafficState!.confidence * 0.72 * activeParams.cameraConfidenceWeight));
        return alpha * cvVal + (1 - alpha) * simQueueSelected;
      })()
    : simQueueSelected;

  const rawCrossCvOrSim = useCv
    ? (() => {
        const cvVal = trafficState!.cameraDerived!.queuePressureIndex[crossAxis];
        const fused = trafficState!.fusedControlDemand[crossAxis];
        if (isDefaultParams) return fused;
        const alpha = Math.max(0.15, Math.min(0.9, trafficState!.confidence * 0.72 * activeParams.cameraConfidenceWeight));
        return alpha * cvVal + (1 - alpha) * simQueueOpposing;
      })()
    : simQueueOpposing;

  // HARD SAFETY INTERLOCK: Downstream receiving-link spillback prevention (>=80% occupancy)
  // Always gates upstream inflow to pedestrian-safe 15s floor — CV telemetry & optimization can NEVER bypass this!
  if (signal.spillbackGuard && effectiveDownstreamOcc >= 80) {
    const reason = `[${sourceUsed}] Spillback guard gated to ${MIN_GREEN_SECONDS}s floor (downstream occ ${Math.round(effectiveDownstreamOcc)}%)`;
    const explanation = buildSignalDecisionExplanation({
      intersectionId: signal.intersectionId,
      intersectionName,
      approachAxis: nextAxis,
      signalPhase: 'GREEN',
      controlMode: mode,
      activeSource: sourceUsed,
      tick: simClockSec,
      recordedAtIso,
      configVersion,
      queueOnSelectedAxis: simQueueSelected,
      queueOnOpposingAxis: simQueueOpposing,
      estimatedQueuePressure: rawActiveCvOrSim,
      currentArrivalRateVehPerMin,
      predictedArrivalsInHorizon: predictedArrivalsActiveRaw,
      downstreamOccupancyPct: effectiveDownstreamOcc,
      cameraConfidence: useCv && trafficState ? trafficState.confidence : null,
      telemetryFreshnessSec: trafficState?.telemetryAgeSec ?? null,
      telemetryStatus,
      activeParameters: activeParams,
      baseGreenSec: 16,
      queuePressureAdjustmentSec: 0,
      arrivalPressureAdjustmentSec: 0,
      downstreamCapacityAdjustmentSec: -(fixedBaselineSec - MIN_GREEN_SECONDS),
      congestionAdjustmentSec: 0,
      coordinationAdjustmentSec: 0,
      unclampedTargetSec: fixedBaselineSec,
      selectedGreenSec: MIN_GREEN_SECONDS,
      minGreenFloorSec: MIN_GREEN_SECONDS,
      maxGreenCeilingSec: MAX_GREEN_SECONDS,
      constraintsApplied: [
        'SPILLBACK_DOWNSTREAM_GATE_80PCT',
        'PEDESTRIAN_MIN_GREEN_15S',
        'MANDATORY_YELLOW_3S_ALL_RED_2S_CLEARANCE',
      ],
      fixedBaselineSec,
      spillbackGated: true,
      reasonText: reason,
    });

    return {
      greenSeconds: MIN_GREEN_SECONDS,
      gated: true,
      sourceUsed,
      reason,
      explanation,
    };
  }

  const qActive = rawActiveCvOrSim + incomingPlatoonActive;
  const qCross = rawCrossCvOrSim + incomingPlatoonCross;
  const totalQ = Math.max(1, qActive + qCross);
  const fallbackNote = !useCv && trafficState?.fallbackActive ? ' (CV fallback active)' : '';

  if (mode === 'drl_experimental') {
    const pressure =
      qActive * activeParams.queuePressureWeight -
      0.65 * qCross -
      0.12 * effectiveDownstreamOcc * (activeParams.downstreamCapacityWeight / 0.5);
    const unclamped = 24 + pressure * 2.0;
    const greenSeconds = clampSafe(unclamped);
    const constraintsApplied = ['MANDATORY_YELLOW_3S_ALL_RED_2S_CLEARANCE'];
    if (unclamped < MIN_GREEN_SECONDS) constraintsApplied.push('PEDESTRIAN_MIN_GREEN_15S');
    if (unclamped > MAX_GREEN_SECONDS) constraintsApplied.push('MAX_GREEN_CEILING_55S');
    const reason = `[${sourceUsed}] Experimental RL heuristic (pressure=${pressure.toFixed(1)}, demand=${qActive.toFixed(1)})${fallbackNote}`;
    const explanation = buildSignalDecisionExplanation({
      intersectionId: signal.intersectionId,
      intersectionName,
      approachAxis: nextAxis,
      signalPhase: 'GREEN',
      controlMode: mode,
      activeSource: sourceUsed,
      tick: simClockSec,
      recordedAtIso,
      configVersion,
      queueOnSelectedAxis: simQueueSelected,
      queueOnOpposingAxis: simQueueOpposing,
      estimatedQueuePressure: qActive,
      currentArrivalRateVehPerMin,
      predictedArrivalsInHorizon: predictedArrivalsActiveRaw,
      downstreamOccupancyPct: effectiveDownstreamOcc,
      cameraConfidence: useCv && trafficState ? trafficState.confidence : null,
      telemetryFreshnessSec: trafficState?.telemetryAgeSec ?? null,
      telemetryStatus,
      activeParameters: activeParams,
      baseGreenSec: 24,
      queuePressureAdjustmentSec: qActive * activeParams.queuePressureWeight * 2.0 - 1.3 * qCross,
      arrivalPressureAdjustmentSec: incomingPlatoonActive * 2.0,
      downstreamCapacityAdjustmentSec: -0.24 * effectiveDownstreamOcc * (activeParams.downstreamCapacityWeight / 0.5),
      congestionAdjustmentSec: 0,
      coordinationAdjustmentSec: 0,
      unclampedTargetSec: unclamped,
      selectedGreenSec: greenSeconds,
      minGreenFloorSec: MIN_GREEN_SECONDS,
      maxGreenCeilingSec: MAX_GREEN_SECONDS,
      constraintsApplied,
      fixedBaselineSec,
      spillbackGated: false,
      reasonText: reason,
    });
    return { greenSeconds, gated: false, sourceUsed, reason, explanation };
  }

  // Adaptive max-pressure / demand-weighted split
  // When activeParams === DEFAULT_CONTROLLER_PARAMETERS, this evaluates to the EXACT Module 5 formula!
  const baseGreen = 16;
  const ratio = qActive / totalQ;
  const queueSplitTerm = ratio * 32;
  const queuePressureTerm = Math.min(10, rawActiveCvOrSim * 1.15 * activeParams.queuePressureWeight);
  const arrivalTerm = Math.min(
    8,
    incomingPlatoonActive * 1.15 +
      (!isDefaultParams ? Math.min(4, (currentArrivalRateVehPerMin / 12) * activeParams.arrivalPressureWeight) : 0),
  );

  // Proactive downstream tapering (only active when downstreamCapacityWeight diverges from baseline or high occ >= 55% with tuned params)
  const downstreamExcess = Math.max(0, effectiveDownstreamOcc - 55);
  const downstreamTaperSec = isDefaultParams
    ? 0
    : -Math.min(12, (downstreamExcess / 25) * 8 * activeParams.downstreamCapacityWeight);

  // Congestion penalty prevents over-holding green when opposing axis backlog is elevated
  const opposingBacklogRatio = qCross / Math.max(1, qActive + qCross);
  const congestionAdjSec = isDefaultParams
    ? 0
    : -(opposingBacklogRatio > 0.45 ? (opposingBacklogRatio - 0.45) * 14 * activeParams.congestionPenaltyWeight : 0);

  let unclamped = isDefaultParams
    ? baseGreen + queueSplitTerm + Math.min(10, qActive * 1.15)
    : baseGreen + queueSplitTerm + queuePressureTerm + arrivalTerm + downstreamTaperSec + congestionAdjSec;

  let offsetDelta = 0;
  if (mode === 'coordinated') {
    const activeCycleSec =
      cooperativeCycleSec !== undefined &&
      Number.isFinite(cooperativeCycleSec) &&
      cooperativeCycleSec >= 45 &&
      cooperativeCycleSec <= 90
        ? Math.round(cooperativeCycleSec)
        : REFERENCE_CYCLE_SECONDS;
    const activeOffsetSec =
      cooperativeOffsetSec !== undefined && Number.isFinite(cooperativeOffsetSec)
        ? Math.round(cooperativeOffsetSec)
        : signal.offsetSeconds;
    const halfCycle = activeCycleSec / 2;
    const targetPhasePos =
      (((simClockSec - activeOffsetSec) % activeCycleSec) + activeCycleSec) % activeCycleSec;
    const expectedAxis: 'NS' | 'EW' = targetPhasePos < halfCycle ? 'NS' : 'EW';
    const remainingWindow =
      expectedAxis === 'NS' ? halfCycle - targetPhasePos : activeCycleSec - targetPhasePos;

    const boundedCoopAdj = Math.max(-6, Math.min(8, Math.round(cooperativeGreenAdjustmentSec)));
    offsetDelta =
      (expectedAxis === nextAxis
        ? Math.min(8, Math.max(-6, remainingWindow - unclamped * 0.5))
        : -4) + boundedCoopAdj;
    unclamped = unclamped + offsetDelta;
  }

  const greenSeconds = clampSafe(unclamped);
  const constraintsApplied = ['MANDATORY_YELLOW_3S_ALL_RED_2S_CLEARANCE'];
  if (unclamped < MIN_GREEN_SECONDS) constraintsApplied.push('PEDESTRIAN_MIN_GREEN_15S');
  if (unclamped > MAX_GREEN_SECONDS) constraintsApplied.push('MAX_GREEN_CEILING_55S');
  if (downstreamTaperSec < -0.5) constraintsApplied.push('PROACTIVE_DOWNSTREAM_CAPACITY_TAPER');
  if (!useCv && trafficState?.fallbackActive) constraintsApplied.push('CV_FALLBACK_TO_SIMULATION');
  if (mode === 'coordinated' && cooperativeCycleSec !== undefined) {
    constraintsApplied.push('COOPERATIVE_GREEN_WAVE_BOUNDED_BY_LOCAL_SAFETY');
  }

  const reason =
    mode === 'coordinated'
      ? `[${sourceUsed}] Coordinated green wave (offset=${cooperativeOffsetSec ?? signal.offsetSeconds}s, cycle=${cooperativeCycleSec ?? REFERENCE_CYCLE_SECONDS}s, demand=${qActive.toFixed(1)}, adj=${offsetDelta >= 0 ? '+' : ''}${Math.round(offsetDelta)}s)${fallbackNote}`
      : `[${sourceUsed}] Adaptive demand split (active=${qActive.toFixed(1)}, cross=${qCross.toFixed(1)})${fallbackNote}`;

  const explanation = buildSignalDecisionExplanation({
    intersectionId: signal.intersectionId,
    intersectionName,
    approachAxis: nextAxis,
    signalPhase: 'GREEN',
    controlMode: mode,
    activeSource: sourceUsed,
    tick: simClockSec,
    recordedAtIso,
    configVersion,
    queueOnSelectedAxis: simQueueSelected,
    queueOnOpposingAxis: simQueueOpposing,
    estimatedQueuePressure: qActive,
    currentArrivalRateVehPerMin,
    predictedArrivalsInHorizon: predictedArrivalsActiveRaw,
    downstreamOccupancyPct: effectiveDownstreamOcc,
    cameraConfidence: useCv && trafficState ? trafficState.confidence : null,
    telemetryFreshnessSec: trafficState?.telemetryAgeSec ?? null,
    telemetryStatus,
    activeParameters: activeParams,
    baseGreenSec: baseGreen,
    queuePressureAdjustmentSec: queueSplitTerm + queuePressureTerm,
    arrivalPressureAdjustmentSec: arrivalTerm,
    downstreamCapacityAdjustmentSec: downstreamTaperSec,
    congestionAdjustmentSec: congestionAdjSec,
    coordinationAdjustmentSec: offsetDelta,
    unclampedTargetSec: unclamped,
    selectedGreenSec: greenSeconds,
    minGreenFloorSec: MIN_GREEN_SECONDS,
    maxGreenCeilingSec: MAX_GREEN_SECONDS,
    constraintsApplied,
    fixedBaselineSec,
    spillbackGated: false,
    reasonText: reason,
  });

  return {
    greenSeconds,
    gated: false,
    sourceUsed,
    reason,
    explanation,
  };
}
