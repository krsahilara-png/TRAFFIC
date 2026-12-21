import { BHOPAL_NETWORK, INTERSECTION_BY_ID, SEGMENT_BY_ID } from '../traffic/bhopalNetwork.ts';
import type { CityNetworkDefinition } from '../cities/types.ts';
import { computeRoute, estimateSegmentTravelTime } from '../simulation/algorithms.ts';
import type {
  ActiveClosureInfo,
  IntersectionNode,
  RoadSegment,
  RoutePrediction,
  SegmentMetrics,
  SignalState,
} from '../types/traffic.ts';
import type { IntersectionTrafficStateEstimate } from '../predictive/types.ts';
import type {
  BalancedRoutePlan,
  RouteAlternativeEvaluation,
} from './types.ts';

export const REROUTE_HYSTERESIS_THRESHOLD_PCT = 15;
export const REROUTE_HYSTERESIS_COOLDOWN_TICKS = 12;

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/**
 * Evaluates a candidate route's downstream capacity, occupancy, spillback risk, and
 * congestion-aware capacity-adjusted cost (incorporating existing diversion load).
 */
function scoreCandidateRoute(params: {
  route: RoutePrediction;
  segmentMetrics: Record<string, SegmentMetrics>;
  signals: Record<string, SignalState>;
  closures: Map<string, ActiveClosureInfo>;
  divertedLoadBySegment?: Map<string, number>;
  segmentById?: ReadonlyMap<string, RoadSegment>;
}): {
  meanOccupancyPct: number;
  minDownstreamCapacityPct: number;
  spillbackRiskCount: number;
  capacityAdjustedCostSec: number;
} {
  const {
    route,
    segmentMetrics,
    signals,
    closures,
    divertedLoadBySegment,
    segmentById = SEGMENT_BY_ID,
  } = params;
  if (!route.reachable || route.segmentIds.length === 0) {
    return {
      meanOccupancyPct: 100,
      minDownstreamCapacityPct: 0,
      spillbackRiskCount: 1,
      capacityAdjustedCostSec: Number.POSITIVE_INFINITY,
    };
  }

  let occSum = 0;
  let minCap = 100;
  let spillbackRiskCount = 0;
  let redistributionPenaltySec = 0;

  for (let i = 0; i < route.segmentIds.length; i++) {
    const segId = route.segmentIds[i];
    const seg = segmentById.get(segId);
    const m = segmentMetrics[segId];
    const peakOcc = Math.max(m?.forwardOccupancyPct ?? 0, m?.reverseOccupancyPct ?? 0);
    const cap = Math.max(0, 100 - peakOcc);
    occSum += peakOcc;
    if (cap < minCap) minCap = cap;

    const toNodeId = route.nodeIds[i + 1];
    const toSig = toNodeId ? signals[toNodeId] : undefined;
    if (peakOcc >= 75 || toSig?.spillbackGated) {
      spillbackRiskCount += 1;
      redistributionPenaltySec += 24;
    }

    if (closures.get(segId)?.severity === 'partial') {
      redistributionPenaltySec += 18;
    }

    // Penalize corridors already absorbing diverted traffic so vehicles spread across alternatives
    const divertedCount = divertedLoadBySegment?.get(segId) ?? 0;
    const lanes = seg?.lanes ?? 3;
    redistributionPenaltySec += (divertedCount / Math.max(1, lanes)) * 4.5;
  }

  const meanOccupancyPct = round1(occSum / route.segmentIds.length);
  const capacityAdjustedCostSec = round1(route.predictedEtaSeconds + redistributionPenaltySec);

  return {
    meanOccupancyPct,
    minDownstreamCapacityPct: Math.round(minCap),
    spillbackRiskCount,
    capacityAdjustedCostSec,
  };
}

/**
 * Discovers up to 3 distinct loopless Bhopal corridors between originId and destinationId
 * using Dijkstra or A*, scores them for capacity and spillback risk, and computes
 * congestion-aware route redistribution shares + hysteresis protection.
 */
export function computeBalancedCorridorRoutes(params: {
  originId: string;
  destinationId: string;
  algorithm: 'dijkstra' | 'astar';
  segmentMetrics: Record<string, SegmentMetrics>;
  signals: Record<string, SignalState>;
  closures: Map<string, ActiveClosureInfo>;
  trafficStates?: Record<string, IntersectionTrafficStateEstimate>;
  divertedLoadBySegment?: Map<string, number>;
  currentRouteSegmentIds?: string[];
  nowIso?: string;
  city?: CityNetworkDefinition;
}): BalancedRoutePlan {
  const {
    originId,
    destinationId,
    algorithm,
    segmentMetrics,
    signals,
    closures,
    trafficStates = {},
    divertedLoadBySegment,
    currentRouteSegmentIds,
    nowIso = new Date().toISOString(),
    city,
  } = params;

  const cityGraph = city
    ? {
        city: city.displayName,
        center: [city.center[0], city.center[1]] as [number, number],
        defaultZoom: city.defaultZoom,
        dataSource: city.metadata.dataSource,
        intersections: [...city.intersections],
        segments: [...city.segments],
      }
    : BHOPAL_NETWORK;
  const citySegmentMap: ReadonlyMap<string, RoadSegment> = city
    ? new Map(city.segments.map((s) => [s.id, s]))
    : SEGMENT_BY_ID;
  const cityIntersectionMap: ReadonlyMap<string, IntersectionNode> = city
    ? new Map(city.intersections.map((n) => [n.id, n]))
    : INTERSECTION_BY_ID;
  const cityName = city?.displayName ?? 'Bhopal';

  const primary = computeRoute({
    originId,
    destinationId,
    algorithm,
    segmentMetrics,
    signals,
    closuresBySegment: closures,
    trafficStates,
    graph: cityGraph,
  });

  if (!primary.reachable || primary.segmentIds.length === 0) {
    return {
      originId,
      destinationId,
      algorithm,
      primaryRoute: primary,
      alternatives: [],
      redistributionActive: false,
      hysteresisThresholdPct: REROUTE_HYSTERESIS_THRESHOLD_PCT,
      hysteresisCooldownTicks: REROUTE_HYSTERESIS_COOLDOWN_TICKS,
      summary: `No reachable corridor between selected ${cityName} junctions under current closures.`,
      dataSource: 'PREDICTED',
      computedAtIso: nowIso,
    };
  }

  // Collect distinct alternative paths by temporarily blocking individual segments of the primary route
  const uniqueRoutes: RoutePrediction[] = [primary];
  const seenKeys = new Set<string>([primary.segmentIds.join('>')]);

  for (const segToAvoid of primary.segmentIds) {
    if (uniqueRoutes.length >= 3) break;
    const altClosures = new Map(closures);
    altClosures.set(segToAvoid, {
      segmentId: segToAvoid,
      reason: 'Alternative corridor discovery probe',
      severity: 'full',
    });

    const alt = computeRoute({
      originId,
      destinationId,
      algorithm,
      segmentMetrics,
      signals,
      closuresBySegment: altClosures,
      trafficStates,
      graph: cityGraph,
    });

    if (alt.reachable && alt.segmentIds.length > 0) {
      const key = alt.segmentIds.join('>');
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        // Re-evaluate true closedSegmentsAvoided against real closures (not our probe closure)
        uniqueRoutes.push({
          ...alt,
          closedSegmentsAvoided: primary.closedSegmentsAvoided,
        });
      }
    }
  }

  // Score all candidate routes
  const scored = uniqueRoutes.map((route) => ({
    route,
    ...scoreCandidateRoute({
      route,
      segmentMetrics,
      signals,
      closures,
      divertedLoadBySegment,
      segmentById: citySegmentMap,
    }),
  }));

  scored.sort((a, b) => a.capacityAdjustedCostSec - b.capacityAdjustedCostSec);

  // Softmax / inverse-cost traffic split across viable alternatives (within 40% of best cost)
  const bestCost = Math.max(10, scored[0].capacityAdjustedCostSec);
  const viable = scored.filter((s) => s.capacityAdjustedCostSec <= bestCost * 1.45);
  const inverseWeights = scored.map((s) => {
    if (!viable.includes(s)) return 0;
    const rel = s.capacityAdjustedCostSec / bestCost;
    const capBoost = Math.max(0.2, s.minDownstreamCapacityPct / 100);
    return Math.exp(-2.2 * (rel - 1)) * (0.65 + 0.35 * capBoost);
  });
  const totalWeight = inverseWeights.reduce((sum, w) => sum + w, 0) || 1;

  const currentKey = currentRouteSegmentIds?.join('>') ?? null;
  const currentCandidate = currentKey
    ? scored.find((s) => s.route.segmentIds.join('>') === currentKey)
    : undefined;

  const alternatives: RouteAlternativeEvaluation[] = scored.map((item, idx) => {
    const rawShare = (inverseWeights[idx] / totalWeight) * 100;
    const assignedSharePct = Math.round(rawShare);

    let hysteresisProtected = false;
    if (currentCandidate && item === currentCandidate && idx > 0) {
      const improvementPct =
        ((currentCandidate.capacityAdjustedCostSec - scored[0].capacityAdjustedCostSec) /
          Math.max(1, currentCandidate.capacityAdjustedCostSec)) *
        100;
      if (improvementPct < REROUTE_HYSTERESIS_THRESHOLD_PCT && currentCandidate.spillbackRiskCount === 0) {
        hysteresisProtected = true;
      }
    }

    const rationale =
      idx === 0
        ? `Lowest capacity-adjusted cost (${item.capacityAdjustedCostSec}s, min receiving cap ${item.minDownstreamCapacityPct}%).`
        : hysteresisProtected
          ? `Current route retained by ${REROUTE_HYSTERESIS_THRESHOLD_PCT}% hysteresis stability guard to prevent ping-pong rerouting.`
          : assignedSharePct >= 15
            ? `Viable relief corridor absorbing ${assignedSharePct}% share to prevent single-corridor overload (mean occ ${item.meanOccupancyPct}%).`
            : `Backup corridor (+${round1(item.capacityAdjustedCostSec - bestCost)}s adjusted cost; mean occ ${item.meanOccupancyPct}%).`;

    return {
      routeIndex: idx,
      route: item.route,
      predictedEtaSec: item.route.predictedEtaSeconds,
      capacityAdjustedCostSec: item.capacityAdjustedCostSec,
      meanOccupancyPct: item.meanOccupancyPct,
      minDownstreamCapacityPct: item.minDownstreamCapacityPct,
      spillbackRiskCount: item.spillbackRiskCount,
      assignedSharePct,
      recommended: idx === 0,
      hysteresisProtected,
      rationale,
    };
  });

  // Normalize shares to sum to 100% cleanly
  const shareSum = alternatives.reduce((s, a) => s + a.assignedSharePct, 0);
  if (alternatives.length > 0 && shareSum !== 100) {
    alternatives[0].assignedSharePct = Math.max(0, alternatives[0].assignedSharePct + (100 - shareSum));
  }

  const redistributionActive =
    alternatives.length > 1 && alternatives.slice(1).some((a) => a.assignedSharePct >= 15);

  const originName = cityIntersectionMap.get(originId)?.name ?? originId;
  const destName = cityIntersectionMap.get(destinationId)?.name ?? destinationId;
  const summary = redistributionActive
    ? `Redistributing flow across ${alternatives.filter((a) => a.assignedSharePct >= 15).length} ${cityName} corridors from ${originName} to ${destName} (${alternatives.map((a) => `${a.assignedSharePct}%`).join(' / ')}) with ${REROUTE_HYSTERESIS_THRESHOLD_PCT}% hysteresis stability.`
    : `Single primary corridor optimal from ${originName} to ${destName} (${alternatives[0]?.predictedEtaSec ?? 0}s ETA; alternatives exceed capacity-adjusted threshold).`;

  return {
    originId,
    destinationId,
    algorithm,
    primaryRoute: alternatives[0]?.route ?? primary,
    alternatives,
    redistributionActive,
    hysteresisThresholdPct: REROUTE_HYSTERESIS_THRESHOLD_PCT,
    hysteresisCooldownTicks: REROUTE_HYSTERESIS_COOLDOWN_TICKS,
    summary,
    dataSource: 'PREDICTED',
    computedAtIso: nowIso,
  };
}

/**
 * Selects a balanced route deterministically for a vehicle using its deterministic hash key
 * (avoiding herding every vehicle onto the same corridor while respecting hysteresis).
 */
export function selectDistributedVehicleRoute(params: {
  vehicleSeqHash: number;
  originId: string;
  destinationId: string;
  segmentMetrics: Record<string, SegmentMetrics>;
  signals: Record<string, SignalState>;
  closures: Map<string, ActiveClosureInfo>;
  trafficStates: Record<string, IntersectionTrafficStateEstimate>;
  divertedLoadBySegment: Map<string, number>;
  currentRouteSegmentIds?: string[];
  ticksSinceLastReroute?: number;
  city?: CityNetworkDefinition;
}): {
  selectedRoute: RoutePrediction;
  rerouted: boolean;
  suppressedByHysteresis: boolean;
} {
  const {
    vehicleSeqHash,
    originId,
    destinationId,
    segmentMetrics,
    signals,
    closures,
    trafficStates,
    divertedLoadBySegment,
    currentRouteSegmentIds,
    ticksSinceLastReroute = 999,
    city,
  } = params;

  const plan = computeBalancedCorridorRoutes({
    originId,
    destinationId,
    algorithm: 'astar',
    segmentMetrics,
    signals,
    closures,
    trafficStates,
    divertedLoadBySegment,
    currentRouteSegmentIds,
    city,
  });

  if (!plan.primaryRoute.reachable || plan.alternatives.length === 0) {
    return {
      selectedRoute: plan.primaryRoute,
      rerouted: false,
      suppressedByHysteresis: false,
    };
  }

  // Enforce hysteresis cooldown when vehicle already has a valid unblocked route
  if (currentRouteSegmentIds && currentRouteSegmentIds.length > 0) {
    const currentBlocked = currentRouteSegmentIds.some(
      (id) => closures.get(id)?.severity === 'full',
    );
    if (!currentBlocked) {
      if (ticksSinceLastReroute < REROUTE_HYSTERESIS_COOLDOWN_TICKS) {
        return {
          selectedRoute: plan.primaryRoute,
          rerouted: false,
          suppressedByHysteresis: true,
        };
      }
      const currentAlt = plan.alternatives.find((a) => a.hysteresisProtected);
      if (currentAlt) {
        return {
          selectedRoute: currentAlt.route,
          rerouted: false,
          suppressedByHysteresis: true,
        };
      }
    }
  }

  // Deterministically distribute across viable corridor alternatives using assignedSharePct
  const bucket = Math.abs(vehicleSeqHash) % 100;
  let acc = 0;
  let chosen = plan.alternatives[0];
  for (const alt of plan.alternatives) {
    acc += alt.assignedSharePct;
    if (bucket < acc) {
      chosen = alt;
      break;
    }
  }

  const changed =
    currentRouteSegmentIds !== undefined &&
    chosen.route.segmentIds.join('>') !== currentRouteSegmentIds.join('>');

  return {
    selectedRoute: chosen.route,
    rerouted: changed,
    suppressedByHysteresis: false,
  };
}

/**
 * Estimates current corridor travel time along an arbitrary list of Bhopal segment IDs
 * for benchmarking and corridor performance measurement.
 */
export function computeCorridorTravelTimeSec(
  segmentIds: string[],
  segmentMetrics: Record<string, SegmentMetrics>,
  closures: Map<string, ActiveClosureInfo>,
  segmentById?: ReadonlyMap<string, RoadSegment>,
): number {
  const segLookup = segmentById ?? SEGMENT_BY_ID;
  let total = 0;
  for (const segId of segmentIds) {
    const seg = segLookup.get(segId);
    if (!seg) continue;
    const timing = estimateSegmentTravelTime(seg, segmentMetrics[segId], closures.get(segId));
    total += timing.totalSec;
  }
  return round1(total);
}

/**
 * Builds top congested / diverted segment metrics for dashboard redistribution telemetry.
 */
export function summarizeRouteRedistribution(params: {
  segmentMetrics: Record<string, SegmentMetrics>;
  divertedLoadBySegment: Map<string, number>;
  activeDiversionsCount: number;
  hysteresisSuppressedCount: number;
  city?: CityNetworkDefinition;
}): {
  activeDiversionsCount: number;
  hysteresisSuppressedCount: number;
  balancedCorridorSpreadPct: number;
  topDivertedSegments: Array<{
    segmentId: string;
    segmentName: string;
    occupancyPct: number;
    reroutePressurePct: number;
  }>;
} {
  const {
    segmentMetrics,
    divertedLoadBySegment,
    activeDiversionsCount,
    hysteresisSuppressedCount,
    city,
  } = params;
  const citySegments = city?.segments ?? BHOPAL_NETWORK.segments;

  const entries = citySegments.map((seg) => {
    const m = segmentMetrics[seg.id];
    const occ = Math.max(m?.forwardOccupancyPct ?? 0, m?.reverseOccupancyPct ?? 0);
    const diverted = divertedLoadBySegment.get(seg.id) ?? 0;
    const reroutePressurePct = Math.min(100, Math.round((diverted / Math.max(2, seg.lanes * 2)) * 100));
    return {
      segmentId: seg.id,
      segmentName: seg.name,
      occupancyPct: occ,
      reroutePressurePct,
    };
  });

  entries.sort((a, b) => b.reroutePressurePct - a.reroutePressurePct || b.occupancyPct - a.occupancyPct);

  // Corridor spread measures how evenly load is distributed across the 20 links (higher = more balanced)
  const occs = entries.map((e) => e.occupancyPct);
  const meanOcc = occs.reduce((s, v) => s + v, 0) / Math.max(1, occs.length);
  const stdOcc = Math.sqrt(
    occs.reduce((s, v) => s + Math.pow(v - meanOcc, 2), 0) / Math.max(1, occs.length),
  );
  const balancedCorridorSpreadPct = round1(Math.max(0, Math.min(100, 100 - stdOcc * 1.8)));

  return {
    activeDiversionsCount,
    hysteresisSuppressedCount,
    balancedCorridorSpreadPct,
    topDivertedSegments: entries.slice(0, 6),
  };
}
