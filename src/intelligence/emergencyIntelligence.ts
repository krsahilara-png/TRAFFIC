import { computeRoute } from '../simulation/algorithms.ts';
import type {
  ActiveClosureInfo,
  BhopalNetworkGraph,
  RoutePrediction,
  SegmentMetrics,
  SimulationSnapshot,
} from '../types/traffic.ts';

export interface EmergencyRouteCandidate {
  id: string;
  label: string;
  rank: number;
  recommended: boolean;
  algorithm: 'astar' | 'dijkstra';
  route: RoutePrediction;
  congestedSegmentIds: string[];
  congestedSegmentNames: string[];
  partialClosureSegmentNames: string[];
  avoidedClosureSegmentNames: string[];
  etaDeltaVsPrimarySec: number;
  riskScore: number; // 0 (clear) - 100 (high congestion / closures)
  rationale: string;
}

export interface EmergencyRouteComparison {
  originId: string;
  destinationId: string;
  vehicleType: 'ambulance' | 'fire_tender' | 'police_escort';
  algorithm: 'astar' | 'dijkstra';
  reachable: boolean;
  candidates: EmergencyRouteCandidate[];
  estimatedTimeSavedVsSlowestSec: number;
  activeClosuresCount: number;
  dataSource: 'SIMULATED';
  safetyDisclaimer: string;
  generatedAtIso: string;
  corridorCoordination?: {
    affectedJunctions: Array<{ id: string; name: string; currentOccPct: number; recommendation: string }>;
    baselineTravelTimeSec: number;
    simulatedPreemptedTravelTimeSec: number;
    estimatedSavingSec: number;
    decisionSupportSummary: string;
    safetyLock: 'SAFETY_BLOCK_ENFORCED';
  };
}

export const EMERGENCY_DECISION_SUPPORT_NOTE =
  'Decision-support & simulation estimate only. SAFETY_BLOCK prevents automated actuation of real roadside traffic controllers.';

function segName(graph: BhopalNetworkGraph, id: string): string {
  return graph.segments.find((s) => s.id === id)?.name ?? id;
}

function nodeName(graph: BhopalNetworkGraph, id: string): string {
  return graph.intersections.find((n) => n.id === id)?.name ?? id;
}

function samePath(a: RoutePrediction, b: RoutePrediction): boolean {
  if (a.segmentIds.length !== b.segmentIds.length) return false;
  return a.segmentIds.every((id, idx) => id === b.segmentIds[idx]);
}

/**
 * Computes up to 3 distinct emergency response routes by reusing the existing
 * closure-aware Dijkstra / A* engine with controlled link penalty perturbations.
 */
export function computeEmergencyRouteOptions(params: {
  graph: BhopalNetworkGraph;
  snapshot: SimulationSnapshot;
  originId: string;
  destinationId: string;
  algorithm?: 'astar' | 'dijkstra';
  vehicleType?: 'ambulance' | 'fire_tender' | 'police_escort';
}): EmergencyRouteComparison {
  const {
    graph,
    snapshot,
    originId,
    destinationId,
    algorithm = 'astar',
    vehicleType = 'ambulance',
  } = params;

  const closuresBySegment = new Map<string, ActiveClosureInfo>();
  for (const c of snapshot.activeClosures) {
    closuresBySegment.set(c.segmentId, c);
  }
  const closedSegmentIds = new Set(snapshot.closedSegmentIds);

  const primary = computeRoute({
    originId,
    destinationId,
    algorithm,
    segmentMetrics: snapshot.segmentMetrics,
    signals: snapshot.signals,
    closedSegmentIds,
    closuresBySegment,
    trafficStates: snapshot.predictiveControl?.trafficStates,
    graph,
  });

  if (!primary.reachable || primary.segmentIds.length === 0) {
    return {
      originId,
      destinationId,
      vehicleType,
      algorithm,
      reachable: primary.reachable,
      candidates: primary.reachable
        ? [
            {
              id: 'primary',
              label: 'Same Origin & Destination',
              rank: 1,
              recommended: true,
              algorithm,
              route: primary,
              congestedSegmentIds: [],
              congestedSegmentNames: [],
              partialClosureSegmentNames: [],
              avoidedClosureSegmentNames: primary.closedSegmentsAvoided.map((id) =>
                segName(graph, id),
              ),
              etaDeltaVsPrimarySec: 0,
              riskScore: 0,
              rationale: 'Origin and destination match — no transit corridor needed.',
            },
          ]
        : [],
      estimatedTimeSavedVsSlowestSec: 0,
      activeClosuresCount: snapshot.activeClosures.length,
      dataSource: 'SIMULATED',
      safetyDisclaimer: EMERGENCY_DECISION_SUPPORT_NOTE,
      generatedAtIso: new Date().toISOString(),
    };
  }

  const distinctRoutes: RoutePrediction[] = [primary];

  // Try excluding individual primary segments or applying heavy synthetic detour penalties
  // to discover genuinely distinct Bhopal alternate corridors without modifying real state.
  for (let i = 0; i < primary.segmentIds.length && distinctRoutes.length < 3; i++) {
    const blockedId = primary.segmentIds[i];
    const altClosures = new Map(closuresBySegment);
    altClosures.set(blockedId, {
      segmentId: blockedId,
      reason: 'Alternate search exclusion',
      severity: 'full',
    });
    const altClosedSet = new Set(closedSegmentIds);
    altClosedSet.add(blockedId);

    const candidate = computeRoute({
      originId,
      destinationId,
      algorithm,
      segmentMetrics: snapshot.segmentMetrics,
      signals: snapshot.signals,
      closedSegmentIds: altClosedSet,
      closuresBySegment: altClosures,
      trafficStates: snapshot.predictiveControl?.trafficStates,
      graph,
    });

    if (
      candidate.reachable &&
      candidate.segmentIds.length > 0 &&
      !distinctRoutes.some((r) => samePath(r, candidate))
    ) {
      // Re-score true ETA on unperturbed live metrics so comparison is strictly honest!
      const rescored = rescoreRouteOnMetrics(candidate, graph, snapshot);
      distinctRoutes.push(rescored);
    }
  }

  // Secondary pass: try penalizing congested segments on the primary path
  if (distinctRoutes.length < 3) {
    const congestedMetrics: Record<string, SegmentMetrics> = {};
    for (const [id, m] of Object.entries(snapshot.segmentMetrics)) {
      if (primary.segmentIds.includes(id)) {
        congestedMetrics[id] = {
          ...m,
          forwardOccupancyPct: Math.min(99, m.forwardOccupancyPct + 45),
          reverseOccupancyPct: Math.min(99, m.reverseOccupancyPct + 45),
          avgSpeedKmh: Math.max(8, m.avgSpeedKmh * 0.45),
        };
      } else {
        congestedMetrics[id] = m;
      }
    }
    const detour = computeRoute({
      originId,
      destinationId,
      algorithm: algorithm === 'astar' ? 'dijkstra' : 'astar',
      segmentMetrics: congestedMetrics,
      signals: snapshot.signals,
      closedSegmentIds,
      closuresBySegment,
      trafficStates: snapshot.predictiveControl?.trafficStates,
      graph,
    });
    if (
      detour.reachable &&
      detour.segmentIds.length > 0 &&
      !distinctRoutes.some((r) => samePath(r, detour))
    ) {
      distinctRoutes.push(rescoreRouteOnMetrics(detour, graph, snapshot));
    }
  }

  // Rank strictly by predicted ETA then distance
  distinctRoutes.sort(
    (a, b) =>
      a.predictedEtaSeconds - b.predictedEtaSeconds ||
      a.totalDistanceMeters - b.totalDistanceMeters,
  );

  const primaryEta = distinctRoutes[0].predictedEtaSeconds;
  const maxEta = distinctRoutes[distinctRoutes.length - 1].predictedEtaSeconds;

  const candidates: EmergencyRouteCandidate[] = distinctRoutes.map((route, idx) => {
    const congestedIds = route.segmentIds.filter((id) => {
      const lvl = snapshot.segmentMetrics[id]?.congestionLevel;
      return lvl === 'heavy' || lvl === 'gridlock';
    });
    const partialUsed = route.partialClosureSegmentsUsed.map((id) => segName(graph, id));
    const avoidedNames = route.closedSegmentsAvoided.map((id) => segName(graph, id));
    const avgCongPenalty =
      route.segmentIds.length > 0
        ? (congestedIds.length / route.segmentIds.length) * 65
        : 0;
    const partialPenalty = partialUsed.length * 18;
    const delayPenalty = Math.min(20, (route.congestionDelaySeconds / 60) * 10);
    const riskScore = Math.round(Math.min(100, avgCongPenalty + partialPenalty + delayPenalty));
    const etaDelta = route.predictedEtaSeconds - primaryEta;

    const viaNames =
      route.nodeIds.length > 2
        ? route.nodeIds.slice(1, -1).map((id) => nodeName(graph, id)).join(' → ')
        : 'Direct corridor';

    let rationale = '';
    if (idx === 0) {
      rationale = `Fastest closure-aware ${algorithm.toUpperCase()} path via ${viaNames} (${route.predictedEtaSeconds}s est., ${route.congestionDelaySeconds}s BPR delay, ${congestedIds.length} heavy/gridlock link${congestedIds.length === 1 ? '' : 's'}).`;
    } else {
      const diffLabel = etaDelta > 0 ? `+${etaDelta}s slower` : `${etaDelta}s diff`;
      rationale = `Backup corridor via ${viaNames} (${diffLabel} vs primary; ${(route.totalDistanceMeters / 1000).toFixed(2)} km). Useful if primary link degrades.`;
    }
    if (partialUsed.length > 0) {
      rationale += ` Passes partial closure: ${partialUsed.join(', ')}.`;
    }

    return {
      id: idx === 0 ? 'primary' : `alt-${idx}`,
      label: idx === 0 ? 'Primary Recommended' : `Alternative Corridor ${idx}`,
      rank: idx + 1,
      recommended: idx === 0,
      algorithm: route.algorithm,
      route,
      congestedSegmentIds: congestedIds,
      congestedSegmentNames: congestedIds.map((id) => segName(graph, id)),
      partialClosureSegmentNames: partialUsed,
      avoidedClosureSegmentNames: avoidedNames,
      etaDeltaVsPrimarySec: etaDelta,
      riskScore,
      rationale,
    };
  });

  const primaryRoute = candidates[0]?.route;
  const affectedJunctions = primaryRoute
    ? primaryRoute.nodeIds.map((nid, i) => {
        const sig = snapshot.signals[nid];
        const occ = Math.round(sig?.occupancyPct ?? 0);
        const recommendation =
          i === 0
            ? 'Clear departure lane; log simulated dispatch start'
            : i === primaryRoute.nodeIds.length - 1
              ? 'Hold receiving approach clear for arrival window'
              : occ >= 65
                ? `High queue (${occ}%) — recommend simulated priority green window`
                : `Coordinate arrival offset (${occ}% occ) with YELLOW 3s + ALL_RED 2s clearance`;
        return {
          id: nid,
          name: nodeName(graph, nid),
          currentOccPct: occ,
          recommendation,
        };
      })
    : [];
  const baselineTravelTimeSec = primaryRoute?.predictedEtaSeconds ?? 0;
  // Conservative simulated signal-delay reduction estimate (up to 70% of intersection signal delay, never claims physical actuation)
  const signalSavings = Math.round((primaryRoute?.signalDelaySeconds ?? 0) * 0.65);
  const simulatedPreemptedTravelTimeSec = Math.max(
    primaryRoute?.freeFlowSeconds ?? 0,
    baselineTravelTimeSec - signalSavings,
  );

  return {
    originId,
    destinationId,
    vehicleType,
    algorithm,
    reachable: true,
    candidates,
    estimatedTimeSavedVsSlowestSec: Math.max(0, maxEta - primaryEta),
    activeClosuresCount: snapshot.activeClosures.length,
    dataSource: 'SIMULATED',
    safetyDisclaimer: EMERGENCY_DECISION_SUPPORT_NOTE,
    generatedAtIso: new Date().toISOString(),
    corridorCoordination: {
      affectedJunctions,
      baselineTravelTimeSec,
      simulatedPreemptedTravelTimeSec,
      estimatedSavingSec: Math.max(0, baselineTravelTimeSec - simulatedPreemptedTravelTimeSec),
      decisionSupportSummary: `Simulated green-corridor coordination covers ${affectedJunctions.length} Bhopal junction(s) (${signalSavings}s modeled signal-delay saving). Advisory only — NO physical green corridor has been activated.`,
      safetyLock: 'SAFETY_BLOCK_ENFORCED',
    },
  };
}

function rescoreRouteOnMetrics(
  alt: RoutePrediction,
  graph: BhopalNetworkGraph,
  snapshot: SimulationSnapshot,
): RoutePrediction {
  const realClosedAvoided = snapshot.activeClosures
    .filter((c) => c.severity === 'full' && !alt.segmentIds.includes(c.segmentId))
    .map((c) => c.segmentId);
  const partialUsed = alt.segmentIds.filter((id) =>
    snapshot.activeClosures.some((c) => c.segmentId === id && c.severity === 'partial'),
  );
  // Sum distance & BPR-aware travel times directly from current live snapshot metrics
  let dist = 0;
  let freeFlow = 0;
  let congestionDelay = 0;
  for (const id of alt.segmentIds) {
    const seg = graph.segments.find((s) => s.id === id);
    if (!seg) continue;
    dist += seg.lengthMeters;
    const isPartial = partialUsed.includes(id);
    const effLimit = isPartial ? Math.max(10, seg.speedLimitKmh * 0.5) : seg.speedLimitKmh;
    const ff = seg.lengthMeters / (effLimit / 3.6);
    freeFlow += ff;
    const m = snapshot.segmentMetrics[id];
    if (m && m.avgSpeedKmh > 1) {
      const actual = seg.lengthMeters / (m.avgSpeedKmh / 3.6);
      congestionDelay += Math.max(0, actual - ff);
    }
  }
  const signalDelay = Math.max(0, alt.nodeIds.length - 2) * 14;
  return {
    ...alt,
    totalDistanceMeters: Math.round(dist),
    freeFlowSeconds: Math.round(freeFlow),
    congestionDelaySeconds: Math.round(congestionDelay),
    signalDelaySeconds: Math.round(signalDelay),
    predictedEtaSeconds: Math.round(freeFlow + congestionDelay + signalDelay),
    closedSegmentsAvoided: realClosedAvoided,
    partialClosureSegmentsUsed: partialUsed,
    dataSource: 'SIMULATED',
  };
}
