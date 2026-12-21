import {
  BHOPAL_NETWORK,
  INTERSECTION_BY_ID,
  SEGMENT_BY_ID,
} from '../traffic/bhopalNetwork.ts';
import type { CityNetworkDefinition } from '../cities/types.ts';
import {
  MAX_GREEN_SECONDS,
  MIN_GREEN_SECONDS,
  estimateSegmentTravelTime,
} from '../simulation/algorithms.ts';
import type {
  ActiveClosureInfo,
  IntersectionNode,
  RoadSegment,
  SegmentMetrics,
  SignalState,
  SimulatedVehicle,
} from '../types/traffic.ts';
import type {
  ControlDataSource,
  DownstreamArrivalForecast,
  IntersectionTrafficStateEstimate,
} from '../predictive/types.ts';
import { BHOPAL_CORRIDORS } from './corridors.ts';
import type {
  CoordinationHealthStatus,
  CooperativeDecisionExplanation,
  CooperativeNodeState,
  CorridorDefinition,
  CorridorGreenWavePlan,
  CorridorSignalTiming,
  GreenWaveArrivalWindow,
  NeighborStateMessage,
} from './types.ts';

export const MAX_NEIGHBOR_STATE_AGE_SEC = 15;
export const MIN_SHARED_CYCLE_SEC = 54;
export const MAX_SHARED_CYCLE_SEC = 76;

export interface NeighborLinkFault {
  intersectionId: string;
  status: 'stale' | 'disconnected';
  ageSec: number;
  reason: string;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function getDirectedSegmentMetrics(
  fromId: string,
  toId: string,
  segmentMetrics: Record<string, SegmentMetrics>,
  segments: readonly RoadSegment[] = BHOPAL_NETWORK.segments,
): {
  segmentId: string;
  direction: 'forward' | 'reverse';
  occupancyPct: number;
  avgSpeedKmh: number;
  flowVehPerHour: number;
  axis: 'NS' | 'EW';
} | null {
  for (const seg of segments) {
    const m = segmentMetrics[seg.id];
    if (seg.fromId === fromId && seg.toId === toId) {
      return {
        segmentId: seg.id,
        direction: 'forward',
        occupancyPct: m?.forwardOccupancyPct ?? 0,
        avgSpeedKmh: m?.avgSpeedKmh ?? seg.speedLimitKmh,
        flowVehPerHour: m?.flowVehPerHour ?? 0,
        axis: seg.axis,
      };
    }
    if (seg.bidirectional && seg.toId === fromId && seg.fromId === toId) {
      return {
        segmentId: seg.id,
        direction: 'reverse',
        occupancyPct: m?.reverseOccupancyPct ?? 0,
        avgSpeedKmh: m?.avgSpeedKmh ?? seg.speedLimitKmh,
        flowVehPerHour: m?.flowVehPerHour ?? 0,
        axis: seg.axis,
      };
    }
  }
  return null;
}

/**
 * Exchanges timestamped state messages across every directed connected intersection pair
 * in the Bhopal graph, honoring any injected staleness or disconnection faults.
 */
export function exchangeNeighborStates(params: {
  tick: number;
  nowIso: string;
  signals: Record<string, SignalState>;
  segmentMetrics: Record<string, SegmentMetrics>;
  trafficStates: Record<string, IntersectionTrafficStateEstimate>;
  faultsByIntersection?: Map<string, NeighborLinkFault>;
  city?: CityNetworkDefinition;
}): NeighborStateMessage[] {
  const { tick, nowIso, signals, segmentMetrics, trafficStates, faultsByIntersection, city } = params;
  const segments = city?.segments ?? BHOPAL_NETWORK.segments;
  const messages: NeighborStateMessage[] = [];

  for (const seg of segments) {
    const pairs: Array<{ fromId: string; toId: string; dir: 'forward' | 'reverse' }> = [
      { fromId: seg.fromId, toId: seg.toId, dir: 'forward' },
    ];
    if (seg.bidirectional) {
      pairs.push({ fromId: seg.toId, toId: seg.fromId, dir: 'reverse' });
    }

    const metrics = segmentMetrics[seg.id];

    for (const pair of pairs) {
      const fromSig = signals[pair.fromId];
      const toSig = signals[pair.toId];
      if (!fromSig || !toSig) continue;

      const fault = faultsByIntersection?.get(pair.fromId);
      const fromTs = trafficStates[pair.fromId];
      const ageSec = fault
        ? fault.ageSec
        : fromTs?.telemetryAgeSec !== null && fromTs?.telemetryAgeSec !== undefined
          ? fromTs.telemetryAgeSec
          : 0;
      const isDisconnected = fault?.status === 'disconnected';
      const isStale = fault?.status === 'stale' || ageSec > MAX_NEIGHBOR_STATE_AGE_SEC;

      const linkOcc =
        pair.dir === 'forward'
          ? (metrics?.forwardOccupancyPct ?? 0)
          : (metrics?.reverseOccupancyPct ?? 0);
      const downstreamReceivingCapacityPct = Math.max(0, Math.min(100, 100 - linkOcc));

      const outboundQueue = fromSig.queueByAxis[seg.axis];
      const baseFlowVehPerMin = (metrics?.flowVehPerHour ?? 0) / 60;
      const cvFlowVehPerMin =
        fromTs?.activeControlSource === 'REAL_CV_INFERENCE' &&
        !fromTs.fallbackActive &&
        fromTs.cameraDerived
          ? fromTs.cameraDerived.arrivalRateVehPerMin[seg.axis]
          : null;

      const dataSource: ControlDataSource =
        fromSig.controlMode === 'manual'
          ? 'MANUAL'
          : fromTs?.activeControlSource === 'REAL_CV_INFERENCE' && !fromTs.fallbackActive
            ? 'REAL_CV_INFERENCE'
            : 'SIMULATION';

      const uncertaintyPct = isDisconnected
        ? 100
        : isStale
          ? 75
          : fromTs
            ? fromTs.uncertaintyPct
            : 18;

      messages.push({
        fromIntersectionId: pair.fromId,
        toIntersectionId: pair.toId,
        corridorSegmentId: seg.id,
        axis: seg.axis,
        sentAtTick: Math.max(0, tick - Math.round(ageSec)),
        sentAtIso: nowIso,
        ageSec: round1(ageSec),
        isStale,
        isDisconnected,
        activePhase: fromSig.phase,
        activeAxis: fromSig.activeAxis,
        remainingSeconds: Math.max(0, Math.round(fromSig.remainingSeconds)),
        outboundQueue,
        downstreamReceivingCapacityPct,
        estimatedOutflowVehPerMin: round1(
          cvFlowVehPerMin !== null ? Math.max(baseFlowVehPerMin, cvFlowVehPerMin) : baseFlowVehPerMin,
        ),
        dataSource,
        uncertaintyPct: round1(uncertaintyPct),
      });
    }
  }

  return messages;
}

/**
 * Computes green-wave plans for every defined Bhopal arterial corridor with dynamic cycle,
 * uncertainty-aware arrival windows, downstream-capacity gating, and safe individual fallback.
 */
export function computeCorridorGreenWavePlans(params: {
  tick: number;
  nowIso: string;
  signals: Record<string, SignalState>;
  segmentMetrics: Record<string, SegmentMetrics>;
  vehicles: SimulatedVehicle[];
  closures: Map<string, ActiveClosureInfo>;
  trafficStates: Record<string, IntersectionTrafficStateEstimate>;
  neighborMessages: NeighborStateMessage[];
  faultsByIntersection?: Map<string, NeighborLinkFault>;
  city?: CityNetworkDefinition;
}): CorridorGreenWavePlan[] {
  const {
    nowIso,
    signals,
    segmentMetrics,
    vehicles,
    closures,
    trafficStates,
    neighborMessages,
    faultsByIntersection,
    city,
  } = params;

  const corridors = city?.corridors ?? BHOPAL_CORRIDORS;
  const plans: CorridorGreenWavePlan[] = [];

  for (const corridor of corridors) {
    plans.push(
      computeSingleCorridorGreenWave({
        corridor,
        nowIso,
        signals,
        segmentMetrics,
        vehicles,
        closures,
        trafficStates,
        neighborMessages,
        faultsByIntersection,
        city,
      }),
    );
  }

  return plans;
}

function computeSingleCorridorGreenWave(params: {
  corridor: CorridorDefinition;
  nowIso: string;
  signals: Record<string, SignalState>;
  segmentMetrics: Record<string, SegmentMetrics>;
  vehicles: SimulatedVehicle[];
  closures: Map<string, ActiveClosureInfo>;
  trafficStates: Record<string, IntersectionTrafficStateEstimate>;
  neighborMessages: NeighborStateMessage[];
  faultsByIntersection?: Map<string, NeighborLinkFault>;
  city?: CityNetworkDefinition;
}): CorridorGreenWavePlan {
  const {
    corridor,
    nowIso,
    signals,
    segmentMetrics,
    vehicles,
    closures,
    trafficStates,
    neighborMessages,
    faultsByIntersection,
    city,
  } = params;
  const citySegments = city?.segments ?? BHOPAL_NETWORK.segments;
  const citySegmentMap: ReadonlyMap<string, RoadSegment> = city
    ? new Map(city.segments.map((s) => [s.id, s]))
    : SEGMENT_BY_ID;
  const cityIntersectionMap: ReadonlyMap<string, IntersectionNode> = city
    ? new Map(city.intersections.map((n) => [n.id, n]))
    : INTERSECTION_BY_ID;

  const activeConstraints: string[] = [
    'LOCAL_SAFETY_INTERLOCK_PRECEDENCE',
    'PEDESTRIAN_GREEN_BOUNDS_15S_55S',
    'MANDATORY_YELLOW_3S_ALL_RED_2S',
  ];

  // Check corridor health: full closures, stale/disconnected nodes, manual overrides, or severe gridlock
  let fullClosureSegmentId: string | null = null;
  for (const segId of corridor.segmentIds) {
    if (closures.get(segId)?.severity === 'full') {
      fullClosureSegmentId = segId;
      break;
    }
  }

  const faultyNodes = corridor.intersectionIds.filter((id) => {
    const f = faultsByIntersection?.get(id);
    if (f && (f.status === 'disconnected' || f.status === 'stale' || f.ageSec > MAX_NEIGHBOR_STATE_AGE_SEC)) {
      return true;
    }
    return false;
  });

  const corridorNeighborMsgs = neighborMessages.filter(
    (m) =>
      corridor.intersectionIds.includes(m.fromIntersectionId) &&
      corridor.intersectionIds.includes(m.toIntersectionId),
  );
  const staleMsgCount = corridorNeighborMsgs.filter((m) => m.isStale || m.isDisconnected).length;

  // Directional flow analysis (forward vs reverse)
  let forwardDemandScore = 0;
  let reverseDemandScore = 0;
  let totalUncertainty = 0;
  let maxLinkOccupancy = 0;
  let minReceivingCap = 100;
  let hasCvData = false;

  for (let i = 0; i < corridor.intersectionIds.length - 1; i++) {
    const a = corridor.intersectionIds[i];
    const b = corridor.intersectionIds[i + 1];
    const fwd = getDirectedSegmentMetrics(a, b, segmentMetrics, citySegments);
    const rev = getDirectedSegmentMetrics(b, a, segmentMetrics, citySegments);
    const sigA = signals[a];
    const sigB = signals[b];
    const tsA = trafficStates[a];
    const tsB = trafficStates[b];

    if (
      (tsA?.activeControlSource === 'REAL_CV_INFERENCE' && !tsA.fallbackActive) ||
      (tsB?.activeControlSource === 'REAL_CV_INFERENCE' && !tsB.fallbackActive)
    ) {
      hasCvData = true;
    }

    const fwdOcc = fwd?.occupancyPct ?? 0;
    const revOcc = rev?.occupancyPct ?? 0;
    maxLinkOccupancy = Math.max(maxLinkOccupancy, fwdOcc, revOcc);
    minReceivingCap = Math.min(minReceivingCap, 100 - fwdOcc, 100 - revOcc);

    forwardDemandScore +=
      (sigA?.queueByAxis[corridor.primaryAxis] ?? 0) * 1.4 +
      fwdOcc * 0.15 +
      (fwd?.flowVehPerHour ?? 0) / 140;
    reverseDemandScore +=
      (sigB?.queueByAxis[corridor.primaryAxis] ?? 0) * 1.4 +
      revOcc * 0.15 +
      (rev?.flowVehPerHour ?? 0) / 140;

    totalUncertainty += (tsA?.uncertaintyPct ?? 16) + (tsB?.uncertaintyPct ?? 16);
  }

  forwardDemandScore = round1(forwardDemandScore);
  reverseDemandScore = round1(reverseDemandScore);

  const dominantDirection: 'forward' | 'reverse' | 'balanced' =
    forwardDemandScore > reverseDemandScore + 2.5
      ? 'forward'
      : reverseDemandScore > forwardDemandScore + 2.5
        ? 'reverse'
        : 'balanced';

  const orderedNodes =
    dominantDirection === 'reverse'
      ? [...corridor.intersectionIds].reverse()
      : [...corridor.intersectionIds];

  // Dynamic shared cycle length adapts smoothly to average corridor demand within [54s..76s]
  const meanDemand = (forwardDemandScore + reverseDemandScore) / Math.max(1, corridor.segmentIds.length * 2);
  const sharedCycleSec = Math.round(
    clamp(MIN_SHARED_CYCLE_SEC + meanDemand * 1.15, MIN_SHARED_CYCLE_SEC, MAX_SHARED_CYCLE_SEC),
  );

  // Determine fallback conditions
  let fallbackToIndividual = false;
  let fallbackReason: string | null = null;
  let status: CoordinationHealthStatus = 'coordinated_active';

  if (fullClosureSegmentId) {
    fallbackToIndividual = true;
    status = 'fallback_individual';
    fallbackReason = `Corridor broken by full road closure on ${citySegmentMap.get(fullClosureSegmentId)?.name ?? fullClosureSegmentId}; reverting junctions to individual adaptive control.`;
    activeConstraints.push('FULL_CLOSURE_CORRIDOR_FALLBACK');
  } else if (faultyNodes.length >= Math.ceil(corridor.intersectionIds.length / 2)) {
    fallbackToIndividual = true;
    status = 'fallback_individual';
    fallbackReason = `Stale or disconnected neighbor telemetry at ${faultyNodes.length}/${corridor.intersectionIds.length} junctions; falling back safely to individual adaptive control.`;
    activeConstraints.push('STALE_NETWORK_STATE_FALLBACK');
  } else if (minReceivingCap <= 20) {
    status = 'degraded_partial';
    fallbackReason = `Downstream receiving capacity dropped to ${Math.round(minReceivingCap)}% (spillback risk); capping upstream corridor offsets to protect junctions.`;
    activeConstraints.push('SPILLBACK_CAPACITY_CAP_80PCT');
  } else if (faultyNodes.length > 0 || staleMsgCount > 0) {
    status = 'degraded_partial';
    fallbackReason = `${faultyNodes.length} corridor node(s) have stale neighbor updates; running partial coordination with local adaptive fallback on affected nodes.`;
    activeConstraints.push('PARTIAL_STALE_NODE_DEGRADATION');
  }

  // Compute travel-time-based arrival windows and dynamic offsets along ordered corridor direction
  const arrivalWindows: GreenWaveArrivalWindow[] = [];
  const cumulativeOffsetByNode = new Map<string, number>();
  cumulativeOffsetByNode.set(orderedNodes[0], 0);

  let cumulativeTravelSec = 0;
  let corridorFreeFlowSec = 0;
  let corridorEstimatedTravelSec = 0;
  let speedSum = 0;
  let speedSamples = 0;

  for (let i = 0; i < orderedNodes.length - 1; i++) {
    const fromId = orderedNodes[i];
    const toId = orderedNodes[i + 1];
    const dirInfo = getDirectedSegmentMetrics(fromId, toId, segmentMetrics, citySegments);
    const seg = dirInfo ? citySegmentMap.get(dirInfo.segmentId) : undefined;
    if (!seg || !dirInfo) continue;

    const metrics = segmentMetrics[seg.id];
    const closure = closures.get(seg.id);
    const toTs = trafficStates[toId];
    const cvActive =
      toTs?.activeControlSource === 'REAL_CV_INFERENCE' &&
      !toTs.fallbackActive &&
      toTs.calibrationAvailable &&
      toTs.calibratedSpeedKmh !== null;

    const timing = estimateSegmentTravelTime(seg, metrics, closure, cvActive ? toTs : undefined);
    corridorFreeFlowSec += timing.freeFlowSec;
    corridorEstimatedTravelSec += timing.totalSec;
    speedSum += dirInfo.avgSpeedKmh;
    speedSamples += 1;

    // Arrival uncertainty increases with link occupancy, partial closures, and telemetry uncertainty
    const baseUncFactor =
      0.1 +
      (dirInfo.occupancyPct / 100) * 0.22 +
      (closure?.severity === 'partial' ? 0.12 : 0) +
      ((toTs?.uncertaintyPct ?? 16) / 100) * 0.14;
    const uncertaintySec = round1(Math.max(3, Math.min(35, timing.totalSec * baseUncFactor)));

    // Queue clearance advance: subtract small lead time when downstream queue exists so standing platoon clears before incoming platoon arrives
    const downstreamQueue = signals[toId]?.queueByAxis[seg.axis] ?? 0;
    const queueLeadAdvanceSec = Math.min(10, downstreamQueue * 1.4);
    const effectiveLinkOffsetSec = Math.max(4, timing.totalSec - queueLeadAdvanceSec);

    cumulativeTravelSec += effectiveLinkOffsetSec;
    cumulativeOffsetByNode.set(toId, Math.round(cumulativeTravelSec) % sharedCycleSec);

    arrivalWindows.push({
      fromIntersectionId: fromId,
      toIntersectionId: toId,
      segmentId: seg.id,
      estimatedTravelTimeSec: round1(timing.totalSec),
      earliestArrivalSec: round1(Math.max(2, timing.totalSec - uncertaintySec)),
      expectedArrivalSec: round1(timing.totalSec),
      latestArrivalSec: round1(timing.totalSec + uncertaintySec),
      uncertaintySec,
      speedSource: cvActive
        ? 'CALIBRATED_CV'
        : metrics && metrics.vehicleCount > 0
          ? 'SIMULATED_LINK_SPEED'
          : 'BPR_PREDICTED',
    });
  }

  // Build per-intersection signal timings with hard safety and capacity constraints
  const signalTimings: CorridorSignalTiming[] = orderedNodes.map((nodeId) => {
    const sig = signals[nodeId];
    const nodeName = cityIntersectionMap.get(nodeId)?.name ?? nodeId;
    const localQueue = sig ? sig.queueByAxis[corridor.primaryAxis] : 0;
    const opposingAxis: 'NS' | 'EW' = corridor.primaryAxis === 'NS' ? 'EW' : 'NS';
    const opposingQueue = sig ? sig.queueByAxis[opposingAxis] : 0;
    const downstreamCapacityPct = Math.max(0, 100 - (sig?.occupancyPct ?? 0));
    const nodeFaulty = faultyNodes.includes(nodeId);
    const isManualOrEmergency =
      sig?.controlMode === 'manual' || Boolean(sig?.emergencyPreempted);

    // Budget green inside sharedCycleSec reserving 10s clearance (2x(3s Yellow + 2s All-Red)) and >=15s for cross axis
    const maxCorridorGreenInCycle = Math.min(
      MAX_GREEN_SECONDS,
      Math.max(MIN_GREEN_SECONDS, sharedCycleSec - 10 - MIN_GREEN_SECONDS),
    );
    const ratio = (localQueue + 2) / Math.max(1, localQueue + opposingQueue + 4);
    let recommendedGreen = Math.round(
      MIN_GREEN_SECONDS + ratio * (maxCorridorGreenInCycle - MIN_GREEN_SECONDS),
    );
    let cappedBySafetyOrCapacity = false;

    if (downstreamCapacityPct <= 20) {
      recommendedGreen = MIN_GREEN_SECONDS;
      cappedBySafetyOrCapacity = true;
    } else if (recommendedGreen < MIN_GREEN_SECONDS || recommendedGreen > MAX_GREEN_SECONDS) {
      recommendedGreen = clamp(recommendedGreen, MIN_GREEN_SECONDS, MAX_GREEN_SECONDS);
      cappedBySafetyOrCapacity = true;
    }

    if (isManualOrEmergency) {
      cappedBySafetyOrCapacity = true;
    }

    return {
      intersectionId: nodeId,
      intersectionName: nodeName,
      corridorAxis: corridor.primaryAxis,
      offsetSeconds: fallbackToIndividual || nodeFaulty ? (sig?.offsetSeconds ?? 0) : (cumulativeOffsetByNode.get(nodeId) ?? 0),
      recommendedGreenSec: clamp(recommendedGreen, MIN_GREEN_SECONDS, MAX_GREEN_SECONDS),
      downstreamCapacityPct: Math.round(downstreamCapacityPct),
      localQueue,
      cappedBySafetyOrCapacity,
      fallbackToIndividual: fallbackToIndividual || nodeFaulty || isManualOrEmergency,
    };
  });

  // Measure actual green-wave effectiveness on corridor vehicles & signal alignment
  const corridorSegSet = new Set(corridor.segmentIds);
  const corridorVehicles = vehicles.filter((v) => corridorSegSet.has(v.segmentId));
  const movingVehicles = corridorVehicles.filter((v) => v.speedKmh > 6).length;
  const speedRatioPct =
    corridorFreeFlowSec > 0
      ? clamp((corridorFreeFlowSec / Math.max(corridorEstimatedTravelSec, 1)) * 100, 0, 100)
      : 100;

  // Check phase offset synchronization alignment across corridor junctions
  let alignedPairs = 0;
  let totalPairs = Math.max(1, arrivalWindows.length);
  for (const win of arrivalWindows) {
    const fromSig = signals[win.fromIntersectionId];
    const toSig = signals[win.toIntersectionId];
    if (!fromSig || !toSig) continue;
    const expectedOffsetDiff = Math.round(win.expectedArrivalSec) % sharedCycleSec;
    const actualOffsetDiff =
      (((toSig.offsetSeconds - fromSig.offsetSeconds) % sharedCycleSec) + sharedCycleSec) %
      sharedCycleSec;
    const delta = Math.min(
      Math.abs(actualOffsetDiff - expectedOffsetDiff),
      sharedCycleSec - Math.abs(actualOffsetDiff - expectedOffsetDiff),
    );
    if (delta <= Math.max(8, win.uncertaintySec)) {
      alignedPairs += 1;
    }
  }
  const arrivalWindowAlignmentPct = round1((alignedPairs / totalPairs) * 100);
  const vehicleProgressionPct =
    corridorVehicles.length > 0
      ? round1((movingVehicles / corridorVehicles.length) * 100)
      : round1(speedRatioPct);

  const progressionIndexPct = fallbackToIndividual
    ? round1(vehicleProgressionPct * 0.7)
    : round1(clamp(vehicleProgressionPct * 0.55 + arrivalWindowAlignmentPct * 0.45, 0, 100));

  const avgGreenSec =
    signalTimings.reduce((s, t) => s + t.recommendedGreenSec, 0) / Math.max(1, signalTimings.length);
  const bandwidthUtilizationPct = round1(
    clamp((avgGreenSec / Math.max(sharedCycleSec, 1)) * 100 * (speedRatioPct / 100), 0, 100),
  );

  const avgUncertaintyPct = round1(
    clamp(
      totalUncertainty / Math.max(1, corridor.segmentIds.length * 2) +
        (faultyNodes.length > 0 ? 22 : 0) +
        (fullClosureSegmentId ? 25 : 0),
      8,
      95,
    ),
  );
  const confidence = round2(clamp(1 - avgUncertaintyPct / 100, 0.1, 0.95));

  return {
    corridorId: corridor.id,
    corridorName: corridor.name,
    dominantDirection,
    forwardDemandScore,
    reverseDemandScore,
    sharedCycleSec,
    status,
    fallbackToIndividual,
    fallbackReason,
    participatingIntersections: orderedNodes,
    signalTimings,
    arrivalWindows,
    effectiveness: {
      progressionIndexPct,
      bandwidthUtilizationPct,
      arrivalWindowAlignmentPct,
      corridorAvgSpeedKmh: speedSamples > 0 ? round1(speedSum / speedSamples) : 0,
      corridorEstimatedTravelSec: round1(corridorEstimatedTravelSec),
      corridorFreeFlowSec: round1(corridorFreeFlowSec),
      delayAboveFreeFlowSec: round1(Math.max(0, corridorEstimatedTravelSec - corridorFreeFlowSec)),
      sampleVehiclesOnCorridor: corridorVehicles.length,
    },
    confidence,
    uncertaintyPct: avgUncertaintyPct,
    activeConstraints,
    dataSource: hasCvData ? 'REAL_CV_INFERENCE' : 'SIMULATED',
    computedAtIso: nowIso,
  };
}

/**
 * Computes per-intersection cooperative node states combining neighbor messages and corridor plans.
 */
export function buildCooperativeNodeStates(params: {
  signals: Record<string, SignalState>;
  neighborMessages: NeighborStateMessage[];
  corridorPlans: CorridorGreenWavePlan[];
  trafficStates: Record<string, IntersectionTrafficStateEstimate>;
  downstreamForecasts: DownstreamArrivalForecast[];
  faultsByIntersection?: Map<string, NeighborLinkFault>;
  city?: CityNetworkDefinition;
}): Record<string, CooperativeNodeState> {
  const {
    signals,
    neighborMessages,
    corridorPlans,
    trafficStates,
    downstreamForecasts,
    faultsByIntersection,
    city,
  } = params;

  const states: Record<string, CooperativeNodeState> = {};
  const intersections = city?.intersections ?? BHOPAL_NETWORK.intersections;

  for (const node of intersections) {
    const sig = signals[node.id];
    if (!sig) continue;
    const incomingMsgs = neighborMessages.filter((m) => m.toIntersectionId === node.id);
    const freshMsgs = incomingMsgs.filter((m) => !m.isStale && !m.isDisconnected);
    const staleNeighbors = incomingMsgs
      .filter((m) => m.isStale || m.isDisconnected)
      .map((m) => m.fromIntersectionId);

    const selfFault = faultsByIntersection?.get(node.id);
    const ts = trafficStates[node.id];

    // Pick highest-priority corridor plan containing this node (prefer active non-fallback)
    const matchingPlans = corridorPlans.filter((p) =>
      p.participatingIntersections.includes(node.id),
    );
    const activePlan =
      matchingPlans.find((p) => !p.fallbackToIndividual) ?? matchingPlans[0] ?? null;
    const timingEntry = activePlan?.signalTimings.find((t) => t.intersectionId === node.id);

    const forecastVehicles = downstreamForecasts
      .filter((f) => f.toIntersectionId === node.id)
      .reduce((sum, f) => sum + f.expectedVehiclesNext30s, 0);
    const neighborOutflow = freshMsgs.reduce((sum, m) => sum + m.estimatedOutflowVehPerMin, 0);

    const incomingDemandScore = round1(forecastVehicles + neighborOutflow * 0.5);
    const downstreamCapacityPct = Math.max(0, 100 - sig.occupancyPct);
    const queuePressureScore = round1(sig.queueByAxis.NS + sig.queueByAxis.EW + sig.occupancyPct * 0.08);

    let coordinationStatus: CoordinationHealthStatus = 'coordinated_active';
    let fallbackReason: string | null = null;

    if (selfFault) {
      coordinationStatus = 'fallback_individual';
      fallbackReason = selfFault.reason;
    } else if (freshMsgs.length === 0 && incomingMsgs.length > 0) {
      coordinationStatus = 'fallback_individual';
      fallbackReason = 'All connected neighbor states are stale or disconnected; using local adaptive control.';
    } else if (sig.controlMode === 'manual') {
      coordinationStatus = 'fallback_individual';
      fallbackReason = 'Manual operator override takes strict precedence over cooperative coordination.';
    } else if (sig.emergencyPreempted) {
      coordinationStatus = 'degraded_partial';
      fallbackReason = 'Emergency corridor preemption active; local clearance safety takes priority.';
    } else if (staleNeighbors.length > 0 || (activePlan && activePlan.status === 'degraded_partial')) {
      coordinationStatus = 'degraded_partial';
      fallbackReason =
        staleNeighbors.length > 0
          ? `${staleNeighbors.length} neighbor link(s) stale; weighting fresh neighbors only.`
          : activePlan?.fallbackReason ?? null;
    }

    // Cooperative green adjustment is strictly bounded to [-6s, +8s] and NEVER bypasses local safety bounds!
    const rawAdj =
      coordinationStatus === 'fallback_individual' || downstreamCapacityPct <= 20
        ? 0
        : clamp(
            Math.round((incomingDemandScore - 4) * 0.65 - Math.max(0, 40 - downstreamCapacityPct) * 0.15),
            -6,
            8,
          );

    const avgUnc = round1(
      clamp(
        ((ts?.uncertaintyPct ?? 16) +
          (freshMsgs.length > 0
            ? freshMsgs.reduce((s, m) => s + m.uncertaintyPct, 0) / freshMsgs.length
            : 65)) /
          2,
        10,
        95,
      ),
    );

    states[node.id] = {
      intersectionId: node.id,
      intersectionName: node.name,
      connectedNeighborIds: [...node.neighborIds],
      freshNeighborCount: freshMsgs.length,
      staleOrDisconnectedNeighborIds: staleNeighbors,
      coordinationStatus,
      fallbackReason,
      incomingDemandScore,
      downstreamCapacityPct: Math.round(downstreamCapacityPct),
      queuePressureScore,
      recommendedOffsetSec: timingEntry?.offsetSeconds ?? sig.offsetSeconds,
      recommendedCycleSec: activePlan?.sharedCycleSec ?? 64,
      recommendedGreenAdjustmentSec: rawAdj,
      confidence: round2(clamp(1 - avgUnc / 100, 0.1, 0.95)),
      uncertaintyPct: avgUnc,
      dataSource:
        sig.controlMode === 'manual'
          ? 'MANUAL'
          : ts?.activeControlSource === 'REAL_CV_INFERENCE' && !ts.fallbackActive
            ? 'REAL_CV_INFERENCE'
            : 'SIMULATION',
    };
  }

  return states;
}

/**
 * Generates an explainable cooperative coordination decision directly from actual computed corridor
 * plans, network conditions, rejected alternatives, and safety invariants.
 */
export function buildCooperativeDecisionExplanation(params: {
  tick: number;
  nowIso: string;
  corridorPlan: CorridorGreenWavePlan;
  networkMeanOccPct: number;
  totalQueuedVehicles: number;
  propagatingEdgesCount: number;
  activeClosuresCount: number;
  activeEmergenciesCount: number;
  totalPredictedIncoming30s: number;
  previousProgressionPct?: number | null;
}): CooperativeDecisionExplanation {
  const {
    tick,
    nowIso,
    corridorPlan,
    networkMeanOccPct,
    totalQueuedVehicles,
    propagatingEdgesCount,
    activeClosuresCount,
    activeEmergenciesCount,
    totalPredictedIncoming30s,
    previousProgressionPct = null,
  } = params;

  const minCap = Math.min(
    ...corridorPlan.signalTimings.map((t) => t.downstreamCapacityPct),
    100,
  );
  const meanCap = round1(
    corridorPlan.signalTimings.reduce((s, t) => s + t.downstreamCapacityPct, 0) /
      Math.max(1, corridorPlan.signalTimings.length),
  );

  const selectedOffsetsAndTimings = corridorPlan.signalTimings.map((t) => ({
    intersectionId: t.intersectionId,
    offsetSec: t.offsetSeconds,
    greenSec: t.recommendedGreenSec,
    axis: t.corridorAxis,
  }));

  const rejectedAlternatives = [
    {
      optionId: 'fixed_uncoordinated_60s',
      label: 'Fixed-Time Uncoordinated 30s/30s Cycle',
      summary: 'Static 60s cycle with zero travel-time offsets across corridor junctions.',
      reasonRejected:
        corridorPlan.fallbackToIndividual
          ? 'Cannot adapt to active corridor disruption or stale neighbor links.'
          : `Ignores directional demand split (fwd ${corridorPlan.forwardDemandScore} vs rev ${corridorPlan.reverseDemandScore}) and measured travel times (${corridorPlan.effectiveness.corridorEstimatedTravelSec}s).`,
    },
    {
      optionId: 'reverse_direction_wave',
      label:
        corridorPlan.dominantDirection === 'reverse'
          ? 'Forward-Biased Green Wave'
          : 'Reverse-Biased Green Wave',
      summary: 'Offset progression prioritized for the opposing corridor direction.',
      reasonRejected:
        corridorPlan.dominantDirection === 'balanced'
          ? 'Directional demands are balanced; symmetric progression minimizes opposing-queue bias.'
          : `Lower directional demand (${Math.min(corridorPlan.forwardDemandScore, corridorPlan.reverseDemandScore)} vs dominant ${Math.max(corridorPlan.forwardDemandScore, corridorPlan.reverseDemandScore)}).`,
    },
    {
      optionId: 'unconstrained_max_green_wave',
      label: 'Unconstrained Maximum Corridor Green (55s hold)',
      summary: 'Hold corridor arterial green at 55s regardless of cross-street or downstream capacity.',
      reasonRejected:
        minCap <= 25
          ? `Rejected by spillback safety interlock: downstream receiving capacity is only ${minCap}%.`
          : 'Risks cross-street starvation and violates balanced shared-cycle fairness.',
    },
  ];

  const expectedOutcome = corridorPlan.fallbackToIndividual
    ? `Maintain safe local adaptive stability while avoiding misaligned offsets during ${corridorPlan.fallbackReason ?? 'corridor disruption'}.`
    : `Target ${corridorPlan.sharedCycleSec}s shared cycle progression (${corridorPlan.dominantDirection}) with estimated corridor travel ${corridorPlan.effectiveness.corridorEstimatedTravelSec}s and ${corridorPlan.effectiveness.arrivalWindowAlignmentPct}% arrival-window alignment.`;

  const observedOutcome =
    previousProgressionPct !== null
      ? `Observed corridor progression ${corridorPlan.effectiveness.progressionIndexPct}% (delta ${round1(corridorPlan.effectiveness.progressionIndexPct - previousProgressionPct)}% vs prior window), avg speed ${corridorPlan.effectiveness.corridorAvgSpeedKmh} km/h across ${corridorPlan.effectiveness.sampleVehiclesOnCorridor} active corridor vehicles.`
      : `Current observed corridor progression ${corridorPlan.effectiveness.progressionIndexPct}%, avg speed ${corridorPlan.effectiveness.corridorAvgSpeedKmh} km/h (${corridorPlan.effectiveness.sampleVehiclesOnCorridor} corridor vehicles).`;

  return {
    decisionId: `coop-${corridorPlan.corridorId}-t${tick}`,
    tick,
    recordedAtIso: nowIso,
    scope: corridorPlan.fallbackToIndividual ? 'fallback_safety' : 'corridor_green_wave',
    corridorId: corridorPlan.corridorId,
    participatingIntersections: [...corridorPlan.participatingIntersections],
    connectingCorridors: [corridorPlan.corridorName],
    networkConditions: {
      meanOccupancyPct: round1(networkMeanOccPct),
      totalQueuedVehicles,
      propagatingEdges: propagatingEdgesCount,
      activeClosures: activeClosuresCount,
      activeEmergencies: activeEmergenciesCount,
    },
    predictedIncomingTraffic: {
      totalExpectedNext30s: round1(totalPredictedIncoming30s),
      dominantCorridorDirection: corridorPlan.dominantDirection,
    },
    downstreamCapacity: {
      minReceivingCapacityPct: Math.round(minCap),
      meanReceivingCapacityPct: meanCap,
    },
    selectedPlanSummary: corridorPlan.fallbackToIndividual
      ? `Fallback to Individual Adaptive Control on ${corridorPlan.corridorName}: ${corridorPlan.fallbackReason}`
      : `Active ${corridorPlan.sharedCycleSec}s Green Wave (${corridorPlan.dominantDirection}) on ${corridorPlan.corridorName} across ${corridorPlan.participatingIntersections.length} junctions.`,
    selectedOffsetsAndTimings,
    rejectedAlternatives,
    confidence: corridorPlan.confidence,
    uncertaintyPct: corridorPlan.uncertaintyPct,
    activeSafetyConstraints: [...corridorPlan.activeConstraints],
    expectedOutcome,
    observedOutcome,
    dataProvenance:
      corridorPlan.dataSource === 'REAL_CV_INFERENCE' ? 'REAL_CV_INFERENCE' : 'SIMULATION',
  };
}
