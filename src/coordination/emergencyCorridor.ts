import { BHOPAL_NETWORK, INTERSECTION_BY_ID, SEGMENT_BY_ID } from '../traffic/bhopalNetwork.ts';
import type { CityNetworkDefinition } from '../cities/types.ts';
import {
  ALL_RED_CLEARANCE_SECONDS,
  YELLOW_CLEARANCE_SECONDS,
  computeRoute,
  estimateSegmentTravelTime,
} from '../simulation/algorithms.ts';
import type {
  ActiveClosureInfo,
  EmergencyCorridor,
  IntersectionNode,
  RoadSegment,
  SegmentMetrics,
  SignalState,
  SimulatedVehicle,
} from '../types/traffic.ts';
import type { IntersectionTrafficStateEstimate } from '../predictive/types.ts';
import type { NeighborLinkFault } from './neighborCoordinator.ts';
import type {
  EmergencyConflictResolution,
  EmergencyCorridorPlan,
  EmergencySignalScheduleStep,
} from './types.ts';

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

const VEHICLE_PRIORITY_WEIGHT: Record<EmergencyCorridor['vehicleType'], number> = {
  ambulance: 3,
  fire_tender: 3,
  police_escort: 2,
};

/**
 * Checks whether an active emergency route requires replanning due to a newly added
 * full road closure or an unavailable/disconnected intersection along remaining hops.
 */
export function evaluateEmergencyReplanning(params: {
  corridor: EmergencyCorridor;
  vehicle: SimulatedVehicle;
  segmentMetrics: Record<string, SegmentMetrics>;
  signals: Record<string, SignalState>;
  closures: Map<string, ActiveClosureInfo>;
  trafficStates: Record<string, IntersectionTrafficStateEstimate>;
  faultsByIntersection?: Map<string, NeighborLinkFault>;
  city?: CityNetworkDefinition;
}): {
  needsReplan: boolean;
  reason: string | null;
  newRouteNodeIds?: string[];
  newRouteSegmentIds?: string[];
} {
  const { corridor, vehicle, segmentMetrics, signals, closures, trafficStates, faultsByIntersection, city } = params;
  const citySegmentMap: ReadonlyMap<string, RoadSegment> = city
    ? new Map(city.segments.map((s) => [s.id, s]))
    : SEGMENT_BY_ID;
  const cityIntersectionMap: ReadonlyMap<string, IntersectionNode> = city
    ? new Map(city.intersections.map((n) => [n.id, n]))
    : INTERSECTION_BY_ID;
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

  const remainingSegments = corridor.routeSegmentIds.slice(vehicle.routeIndex);
  const remainingNodes = corridor.routeNodeIds.slice(vehicle.routeIndex + 1);

  let blockedSeg: string | null = null;
  for (const segId of remainingSegments) {
    if (closures.get(segId)?.severity === 'full') {
      blockedSeg = segId;
      break;
    }
  }

  let unavailableNode: string | null = null;
  for (const nodeId of remainingNodes.slice(0, -1)) {
    const fault = faultsByIntersection?.get(nodeId);
    if (fault?.status === 'disconnected') {
      unavailableNode = nodeId;
      break;
    }
  }

  if (!blockedSeg && !unavailableNode) {
    return { needsReplan: false, reason: null };
  }

  // Recompute closure-aware A* route from the next intersection ahead to destination
  const nextNodeId = corridor.routeNodeIds[vehicle.routeIndex + 1] ?? corridor.originId;
  if (nextNodeId === corridor.destinationId) {
    return { needsReplan: false, reason: null };
  }

  // Temporarily treat disconnected node's incident segments as full closures when replanning
  const augmentedClosures = new Map(closures);
  if (unavailableNode) {
    for (const seg of citySegmentMap.values()) {
      if (seg.fromId === unavailableNode || seg.toId === unavailableNode) {
        augmentedClosures.set(seg.id, {
          segmentId: seg.id,
          reason: `Intersection ${unavailableNode} unavailable`,
          severity: 'full',
        });
      }
    }
  }

  const replan = computeRoute({
    originId: nextNodeId,
    destinationId: corridor.destinationId,
    algorithm: 'astar',
    segmentMetrics,
    signals,
    closuresBySegment: augmentedClosures,
    trafficStates,
    graph: cityGraph,
  });

  if (!replan.reachable || replan.nodeIds.length < 2) {
    return {
      needsReplan: false,
      reason: blockedSeg
        ? `Segment ${blockedSeg} closed, but no alternate detour exists.`
        : `Intersection ${unavailableNode} unavailable, keeping current route under local safety.`,
    };
  }

  const currentStartNode = corridor.routeNodeIds[vehicle.routeIndex];
  const currentSegId = corridor.routeSegmentIds[vehicle.routeIndex];
  const mergedNodes = [currentStartNode, ...replan.nodeIds];
  const mergedSegments = [currentSegId, ...replan.segmentIds];

  return {
    needsReplan: true,
    reason: blockedSeg
      ? `Replanned corridor around newly closed segment ${citySegmentMap.get(blockedSeg)?.name ?? blockedSeg}.`
      : `Replanned corridor around unavailable intersection ${cityIntersectionMap.get(unavailableNode!)?.name ?? unavailableNode}.`,
    newRouteNodeIds: mergedNodes,
    newRouteSegmentIds: mergedSegments,
  };
}

/**
 * Computes cooperative, route-aware sequential priority plans for all active emergency corridors
 * with predicted arrival windows, mandatory safety clearance, and deterministic conflict resolution
 * when two emergency corridors overlap at the same intersection.
 */
export function planCooperativeEmergencyCorridors(params: {
  nowIso: string;
  activeEmergencies: EmergencyCorridor[];
  vehicles: SimulatedVehicle[];
  signals: Record<string, SignalState>;
  segmentMetrics: Record<string, SegmentMetrics>;
  closures: Map<string, ActiveClosureInfo>;
  trafficStates: Record<string, IntersectionTrafficStateEstimate>;
  replannedByCorridorId?: Map<string, string>;
  city?: CityNetworkDefinition;
}): {
  plans: EmergencyCorridorPlan[];
  conflicts: EmergencyConflictResolution[];
  preemptionOverrides: Map<
    string,
    { axis: 'NS' | 'EW'; unitCode: string; corridorId: string; expectedArrivalSec: number }
  >;
} {
  const {
    nowIso,
    activeEmergencies,
    vehicles,
    signals,
    segmentMetrics,
    closures,
    trafficStates,
    replannedByCorridorId,
    city,
  } = params;
  const citySegmentMap: ReadonlyMap<string, RoadSegment> = city
    ? new Map(city.segments.map((s) => [s.id, s]))
    : SEGMENT_BY_ID;
  const cityIntersectionMap: ReadonlyMap<string, IntersectionNode> = city
    ? new Map(city.intersections.map((n) => [n.id, n]))
    : INTERSECTION_BY_ID;

  interface CandidateRequest {
    corridorId: string;
    unitCode: string;
    vehicleType: EmergencyCorridor['vehicleType'];
    intersectionId: string;
    axis: 'NS' | 'EW';
    hopIndex: number;
    expectedArrivalSec: number;
    earliestArrivalSec: number;
    latestArrivalSec: number;
  }

  const allCandidates: CandidateRequest[] = [];
  const draftPlans: EmergencyCorridorPlan[] = [];

  for (const corridor of activeEmergencies) {
    const veh = vehicles.find((v) => v.id === corridor.vehicleId);
    const steps: EmergencySignalScheduleStep[] = [];
    let cumulativeSec = 0;

    for (let i = 0; i < corridor.routeSegmentIds.length; i++) {
      const segId = corridor.routeSegmentIds[i];
      const targetNodeId = corridor.routeNodeIds[i + 1];
      const seg = citySegmentMap.get(segId);
      if (!seg || !targetNodeId) continue;

      const targetName = cityIntersectionMap.get(targetNodeId)?.name ?? targetNodeId;
      const sig = signals[targetNodeId];
      const closure = closures.get(segId);
      const metrics = segmentMetrics[segId];

      const isPassed = veh ? i < veh.routeIndex : corridor.status !== 'active';
      if (isPassed) {
        steps.push({
          intersectionId: targetNodeId,
          intersectionName: targetName,
          incomingSegmentId: segId,
          requiredAxis: seg.axis,
          earliestArrivalSec: 0,
          expectedArrivalSec: 0,
          latestArrivalSec: 0,
          preemptionLeadSec: 0,
          clearanceRequiredSec: 0,
          status: sig?.recoveryPending ? 'recovering' : 'passed',
          safetyConstraints: ['POST_PASSAGE_RECOVERY_ACTIVE'],
        });
        continue;
      }

      const timing = estimateSegmentTravelTime(seg, metrics, closure, trafficStates[targetNodeId]);
      // Emergency vehicles move ~15% faster than normal flow where lanes permit
      const legFullSec = Math.max(6, timing.totalSec * 0.85);
      const remainingFraction = veh && i === veh.routeIndex ? Math.max(0.05, 1 - veh.progress) : 1.0;
      const legSec = legFullSec * remainingFraction;
      cumulativeSec += legSec;

      const uncertainty = Math.max(3, Math.min(20, cumulativeSec * 0.16));
      const earliestArrivalSec = round1(Math.max(1, cumulativeSec - uncertainty));
      const expectedArrivalSec = round1(cumulativeSec);
      const latestArrivalSec = round1(cumulativeSec + uncertainty);

      const needsClearance =
        sig && sig.phase === 'GREEN' && sig.activeAxis !== seg.axis
          ? YELLOW_CLEARANCE_SECONDS + ALL_RED_CLEARANCE_SECONDS
          : 0;

      const hopAhead = veh ? i - veh.routeIndex : i;
      const isImmediateWindow = hopAhead < 2 || expectedArrivalSec <= 38;

      const safetyConstraints = [
        'MANDATORY_YELLOW_3S_ALL_RED_2S_CLEARANCE',
        'NO_CONFLICTING_GREEN_PHASES',
        'PEDESTRIAN_RECOVERY_AFTER_PASSAGE',
      ];

      steps.push({
        intersectionId: targetNodeId,
        intersectionName: targetName,
        incomingSegmentId: segId,
        requiredAxis: seg.axis,
        earliestArrivalSec,
        expectedArrivalSec,
        latestArrivalSec,
        preemptionLeadSec: Math.min(18, Math.max(6, Math.round(needsClearance + 8))),
        clearanceRequiredSec: needsClearance,
        status: isImmediateWindow ? 'preempting_now' : 'scheduled_ahead',
        safetyConstraints,
      });

      if (corridor.status === 'active' && isImmediateWindow) {
        allCandidates.push({
          corridorId: corridor.id,
          unitCode: corridor.unitCode,
          vehicleType: corridor.vehicleType,
          intersectionId: targetNodeId,
          axis: seg.axis,
          hopIndex: hopAhead,
          expectedArrivalSec,
          earliestArrivalSec,
          latestArrivalSec,
        });
      }
    }

    const replanReason = replannedByCorridorId?.get(corridor.id) ?? null;
    draftPlans.push({
      corridorId: corridor.id,
      unitCode: corridor.unitCode,
      vehicleType: corridor.vehicleType,
      originId: corridor.originId,
      destinationId: corridor.destinationId,
      status: corridor.status,
      replannedDueToDisruption: Boolean(replanReason),
      replanReason,
      totalRemainingEtaSec: round1(cumulativeSec),
      scheduleSteps: steps,
      activePreemptionIds: steps
        .filter((s) => s.status === 'preempting_now')
        .map((s) => s.intersectionId),
      recoveryIntersectionIds: steps
        .filter((s) => s.status === 'recovering')
        .map((s) => s.intersectionId),
      conflictsResolved: [],
      safetyVerified: true,
      updatedAtIso: nowIso,
    });
  }

  // Conflict prevention: group immediate preemption candidates by intersectionId
  const byIntersection = new Map<string, CandidateRequest[]>();
  for (const c of allCandidates) {
    const arr = byIntersection.get(c.intersectionId);
    if (arr) arr.push(c);
    else byIntersection.set(c.intersectionId, [c]);
  }

  const conflicts: EmergencyConflictResolution[] = [];
  const preemptionOverrides = new Map<
    string,
    { axis: 'NS' | 'EW'; unitCode: string; corridorId: string; expectedArrivalSec: number }
  >();

  for (const [intersectionId, list] of byIntersection.entries()) {
    // Sort deterministically: closest ETA first, then vehicle priority, then corridorId
    list.sort((a, b) => {
      if (Math.abs(a.expectedArrivalSec - b.expectedArrivalSec) > 4) {
        return a.expectedArrivalSec - b.expectedArrivalSec;
      }
      const pDiff = VEHICLE_PRIORITY_WEIGHT[b.vehicleType] - VEHICLE_PRIORITY_WEIGHT[a.vehicleType];
      if (pDiff !== 0) return pDiff;
      return a.corridorId.localeCompare(b.corridorId);
    });

    const winner = list[0];
    preemptionOverrides.set(intersectionId, {
      axis: winner.axis,
      unitCode: winner.unitCode,
      corridorId: winner.corridorId,
      expectedArrivalSec: winner.expectedArrivalSec,
    });

    if (list.length > 1) {
      const nodeName = cityIntersectionMap.get(intersectionId)?.name ?? intersectionId;
      for (let i = 1; i < list.length; i++) {
        const loser = list[i];
        const conflictingAxes = loser.axis !== winner.axis;
        const staggerDelaySec = conflictingAxes
          ? Math.max(8, Math.round(winner.expectedArrivalSec + YELLOW_CLEARANCE_SECONDS + ALL_RED_CLEARANCE_SECONDS))
          : 4;

        const resolution: EmergencyConflictResolution = {
          intersectionId,
          intersectionName: nodeName,
          competingCorridorIds: list.map((c) => c.corridorId),
          winningCorridorId: winner.corridorId,
          winningUnitCode: winner.unitCode,
          deferredCorridorId: loser.corridorId,
          deferredUnitCode: loser.unitCode,
          reason: conflictingAxes
            ? `Conflicting ${winner.axis} vs ${loser.axis} emergency preemption at ${nodeName}; granted priority to closer unit ${winner.unitCode} (ETA ${winner.expectedArrivalSec}s) and deferred ${loser.unitCode} behind mandatory 5s clearance.`
            : `Overlapping same-axis (${winner.axis}) priority at ${nodeName}; sequenced ${winner.unitCode} ahead of ${loser.unitCode}.`,
          staggerDelaySec,
        };
        conflicts.push(resolution);

        // Mark deferred step cleanly on the secondary corridor plan
        const loserPlan = draftPlans.find((p) => p.corridorId === loser.corridorId);
        if (loserPlan) {
          loserPlan.conflictsResolved.push(resolution);
          for (const st of loserPlan.scheduleSteps) {
            if (st.intersectionId === intersectionId && conflictingAxes) {
              st.status = 'conflict_deferred';
              st.safetyConstraints.push('CONFLICT_PREVENTED_STAGGERED_CLEARANCE');
            }
          }
          loserPlan.activePreemptionIds = loserPlan.scheduleSteps
            .filter((s) => s.status === 'preempting_now')
            .map((s) => s.intersectionId);
        }

        const winnerPlan = draftPlans.find((p) => p.corridorId === winner.corridorId);
        if (winnerPlan) {
          winnerPlan.conflictsResolved.push(resolution);
        }
      }
    }
  }

  return {
    plans: draftPlans,
    conflicts,
    preemptionOverrides,
  };
}
