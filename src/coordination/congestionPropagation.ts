import { BHOPAL_NETWORK, SEGMENT_BY_ID } from '../traffic/bhopalNetwork.ts';
import type { CityNetworkDefinition } from '../cities/types.ts';
import { estimateSegmentTravelTime, getEffectiveSegmentCapacity } from '../simulation/algorithms.ts';
import type {
  ActiveClosureInfo,
  EmergencyCorridor,
  SegmentMetrics,
  SignalState,
  SimulatedVehicle,
} from '../types/traffic.ts';
import type {
  ControlDataSource,
  DownstreamArrivalForecast,
  IntersectionTrafficStateEstimate,
} from '../predictive/types.ts';
import {
  BHOPAL_CORRIDORS,
  BHOPAL_REGIONAL_ZONES,
  findCorridorForSegment,
} from './corridors.ts';
import type {
  CongestionPropagationEdge,
  CongestionPropagationReport,
  CorridorBottleneck,
  RegionalDemandBalanceReport,
  RegionalZoneState,
  RiskLevel,
} from './types.ts';

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function classifyRisk(score: number): RiskLevel {
  if (score >= 78) return 'critical';
  if (score >= 56) return 'high';
  if (score >= 32) return 'moderate';
  return 'low';
}

/**
 * Analyzes network-wide congestion propagation across all directed Bhopal road links.
 * Explicitly separates measured values, predicted values, and inferred (non-causal) contributing factors.
 */
export function analyzeCongestionPropagation(params: {
  nowIso: string;
  signals: Record<string, SignalState>;
  segmentMetrics: Record<string, SegmentMetrics>;
  closures: Map<string, ActiveClosureInfo>;
  activeEmergencies: EmergencyCorridor[];
  trafficStates: Record<string, IntersectionTrafficStateEstimate>;
  downstreamForecasts: DownstreamArrivalForecast[];
  previousQueueByIntersection: Record<string, number>;
  city?: CityNetworkDefinition;
}): CongestionPropagationReport {
  const {
    nowIso,
    signals,
    segmentMetrics,
    closures,
    activeEmergencies,
    trafficStates,
    downstreamForecasts,
    previousQueueByIntersection,
    city,
  } = params;

  const emergencySegSet = new Set<string>();
  for (const em of activeEmergencies) {
    if (em.status === 'active') {
      for (const segId of em.routeSegmentIds) emergencySegSet.add(segId);
    }
  }

  const propagationEdges: CongestionPropagationEdge[] = [];
  const bottlenecks: CorridorBottleneck[] = [];
  const citySegments = city?.segments ?? BHOPAL_NETWORK.segments;
  const cityCorridors = city?.corridors ?? BHOPAL_CORRIDORS;

  for (const seg of citySegments) {
    const metrics = segmentMetrics[seg.id];
    const closure = closures.get(seg.id);
    const emergencyAffected = emergencySegSet.has(seg.id);
    const corridor = city
      ? (cityCorridors.find((c) => c.segmentIds.includes(seg.id)) ?? null)
      : findCorridorForSegment(seg.id);

    const pairs: Array<{ fromId: string; toId: string; direction: 'forward' | 'reverse' }> = [
      { fromId: seg.fromId, toId: seg.toId, direction: 'forward' },
    ];
    if (seg.bidirectional) {
      pairs.push({ fromId: seg.toId, toId: seg.fromId, direction: 'reverse' });
    }

    let maxSegOcc = 0;

    for (const pair of pairs) {
      const fromSig = signals[pair.fromId];
      const toSig = signals[pair.toId];
      if (!fromSig || !toSig) continue;

      const linkOccPct =
        pair.direction === 'forward'
          ? (metrics?.forwardOccupancyPct ?? 0)
          : (metrics?.reverseOccupancyPct ?? 0);
      maxSegOcc = Math.max(maxSegOcc, linkOccPct);

      const downstreamReceivingCapacityPct = clamp(100 - linkOccPct, 0, 100);
      const upstreamQueue = fromSig.queueByAxis[seg.axis];
      const downstreamQueue = toSig.queueByAxis[seg.axis];
      const avgSpeedKmh = metrics?.avgSpeedKmh ?? seg.speedLimitKmh;

      const toTs = trafficStates[pair.toId];
      const fromTs = trafficStates[pair.fromId];
      const cvActive =
        (toTs?.activeControlSource === 'REAL_CV_INFERENCE' && !toTs.fallbackActive) ||
        (fromTs?.activeControlSource === 'REAL_CV_INFERENCE' && !fromTs.fallbackActive);
      const source: ControlDataSource = cvActive
        ? 'REAL_CV_INFERENCE'
        : toSig.controlMode === 'manual'
          ? 'MANUAL'
          : 'SIMULATION';

      const timing = estimateSegmentTravelTime(seg, metrics, closure, cvActive ? toTs : undefined);
      const matchingForecast = downstreamForecasts.find(
        (f) => f.fromIntersectionId === pair.fromId && f.toIntersectionId === pair.toId,
      );

      const prevDownTotal = previousQueueByIntersection[pair.toId] ?? 0;
      const curDownTotal = toSig.queueByAxis.NS + toSig.queueByAxis.EW;
      const queueGrowthDelta = Math.max(0, curDownTotal - prevDownTotal);
      const expectedIncoming30s = matchingForecast?.expectedVehiclesNext30s ?? 0;

      // Estimate queue growth next 30s and spillback ETA if link is filling
      const expectedQueueGrowthNext30s = round1(
        Math.max(0, expectedIncoming30s * 0.45 + queueGrowthDelta * 0.35 - (downstreamReceivingCapacityPct / 100) * 1.6),
      );
      const spillbackEtaSec =
        linkOccPct >= 80
          ? 0
          : linkOccPct >= 48 && expectedQueueGrowthNext30s > 0.4
            ? Math.round(clamp(((80 - linkOccPct) / Math.max(0.5, expectedQueueGrowthNext30s * 3.5)) * 30, 10, 180))
            : null;

      // Compute propagation risk score (0..100)
      let riskScore =
        linkOccPct * 0.52 +
        Math.min(24, downstreamQueue * 2.1) +
        Math.min(14, upstreamQueue * 1.1) +
        Math.min(12, expectedQueueGrowthNext30s * 2.2);
      if (closure?.severity === 'full') riskScore = Math.max(riskScore, 92);
      else if (closure?.severity === 'partial') riskScore += 18;
      if (toSig.spillbackGated) riskScore += 14;
      if (emergencyAffected) riskScore += 6;
      riskScore = round1(clamp(riskScore, 0, 100));

      const inferredContributingFactors: CongestionPropagationEdge['inferredContributingFactors'] = [];

      if (closure) {
        inferredContributingFactors.push({
          factor: closure.severity === 'full' ? 'Full Road Closure' : 'Partial Road Closure (50% Capacity)',
          weight: closure.severity === 'full' ? 0.95 : 0.72,
          evidence: `${seg.name} marked ${closure.severity} closure (${closure.reason}).`,
          nonCausalNote: 'Observed disruption associated with local capacity loss; not claimed as sole cause.',
        });
      }
      if (downstreamReceivingCapacityPct <= 35) {
        inferredContributingFactors.push({
          factor: 'Downstream Receiving Capacity Deficit',
          weight: round2(clamp((100 - downstreamReceivingCapacityPct) / 100, 0.3, 0.95)),
          evidence: `Link occupancy ${linkOccPct}% leaves only ${downstreamReceivingCapacityPct}% receiving capacity toward ${pair.toId}.`,
          nonCausalNote: 'Associated with spillback propagation risk; observational link indicator rather than formal causal proof.',
        });
      }
      if (downstreamQueue >= 4 || queueGrowthDelta >= 2) {
        inferredContributingFactors.push({
          factor: 'Downstream Queue Growth',
          weight: round2(clamp((downstreamQueue * 0.08) + (queueGrowthDelta * 0.06), 0.2, 0.85)),
          evidence: `Downstream ${seg.axis} queue is ${downstreamQueue} veh (recent delta +${queueGrowthDelta}).`,
          nonCausalNote: 'Queue accumulation correlated with corridor delay; not claimed as proven causal root.',
        });
      }
      if (emergencyAffected) {
        inferredContributingFactors.push({
          factor: 'Active Emergency Preemption Disruption',
          weight: 0.45,
          evidence: `Active emergency corridor traversing ${seg.name}, temporarily re-prioritizing cross-street clearance.`,
          nonCausalNote: 'Associated temporary cross-axis delay during mandatory emergency clearance.',
        });
      }
      if (inferredContributingFactors.length === 0) {
        inferredContributingFactors.push({
          factor: 'Baseline Arterial Flow',
          weight: 0.15,
          evidence: `Link operating at ${avgSpeedKmh} km/h with ${downstreamReceivingCapacityPct}% receiving capacity.`,
          nonCausalNote: 'Normal operating association with no active bottleneck indicator.',
        });
      }

      inferredContributingFactors.sort((a, b) => b.weight - a.weight);

      const uncertaintyPct = toTs ? toTs.uncertaintyPct : 18;
      const confidence = round2(clamp(1 - uncertaintyPct / 115, 0.25, 0.94));

      propagationEdges.push({
        fromIntersectionId: pair.fromId,
        toIntersectionId: pair.toId,
        segmentId: seg.id,
        segmentName: seg.name,
        direction: pair.direction,
        riskLevel: classifyRisk(riskScore),
        propagationRiskScore: riskScore,
        measuredValues: {
          linkOccupancyPct: linkOccPct,
          downstreamReceivingCapacityPct,
          upstreamQueueVehicles: upstreamQueue,
          downstreamQueueVehicles: downstreamQueue,
          avgSpeedKmh,
          source,
        },
        predictedValues: {
          expectedQueueGrowthNext30s,
          estimatedSpillbackEtaSec: spillbackEtaSec,
          predictedDelaySec: round1(timing.congestionDelaySec),
        },
        inferredContributingFactors,
        confidence,
        timestampIso: nowIso,
      });
    }

    if (maxSegOcc >= 48 || closure) {
      bottlenecks.push({
        segmentId: seg.id,
        segmentName: seg.name,
        corridorId: corridor?.id ?? null,
        occupancyPct: maxSegOcc,
        receivingCapacityPct: Math.max(0, 100 - maxSegOcc),
        severity: classifyRisk(closure?.severity === 'full' ? 92 : maxSegOcc),
        hasClosure: Boolean(closure),
        closureSeverity: closure?.severity,
        emergencyAffected,
      });
    }
  }

  propagationEdges.sort((a, b) => b.propagationRiskScore - a.propagationRiskScore);
  bottlenecks.sort((a, b) => b.occupancyPct - a.occupancyPct);

  const propagatingEdges = propagationEdges.filter((e) => e.propagationRiskScore >= 45);
  const topEdges = propagationEdges.slice(0, 8);
  const networkRiskScore =
    topEdges.length > 0
      ? round1(topEdges.reduce((s, e) => s + e.propagationRiskScore, 0) / topEdges.length)
      : 0;

  let fullClosures = 0;
  let partialClosures = 0;
  for (const c of closures.values()) {
    if (c.severity === 'full') fullClosures += 1;
    else partialClosures += 1;
  }

  return {
    timestampIso: nowIso,
    networkRiskLevel: classifyRisk(networkRiskScore),
    networkRiskScore,
    propagatingEdgeCount: propagatingEdges.length,
    activeBottlenecks: bottlenecks.slice(0, 8),
    propagationEdges: propagationEdges.slice(0, 20),
    activeDisruptions: {
      fullClosures,
      partialClosures,
      activeEmergencies: activeEmergencies.filter((e) => e.status === 'active').length,
    },
    methodologyNote:
      'Propagation scores combine measured link occupancy, stop-line queues, and predicted 30s arrivals across the 14-junction Bhopal graph. Listed contributing factors are ranked observational associations rather than proven causal inference.',
  };
}

/**
 * Computes Regional Traffic Demand Balancing intelligence across the 5 Bhopal zones
 * defined strictly from the existing 14 monitored intersections, 20 road segments, 5 arterial corridors, and 5 regional zones.
 */
export function computeRegionalDemandBalance(params: {
  nowIso: string;
  signals: Record<string, SignalState>;
  segmentMetrics: Record<string, SegmentMetrics>;
  vehicles: SimulatedVehicle[];
  closures: Map<string, ActiveClosureInfo>;
  previousZoneUtilization: Record<string, number>;
  city?: CityNetworkDefinition;
}): RegionalDemandBalanceReport {
  const {
    nowIso,
    signals,
    segmentMetrics,
    vehicles,
    closures,
    previousZoneUtilization,
    city,
  } = params;

  const cityCorridors = city?.corridors ?? BHOPAL_CORRIDORS;
  const cityZones = city?.zones ?? BHOPAL_REGIONAL_ZONES;
  const citySegments = city?.segments ?? BHOPAL_NETWORK.segments;
  const cityName = city?.displayName ?? 'Bhopal';
  const intersectionCount = city?.intersections.length ?? BHOPAL_NETWORK.intersections.length;

  // Precompute spare capacity for each corridor
  const corridorSpareCap = new Map<string, number>();
  for (const c of cityCorridors) {
    let closedFull = false;
    let occSum = 0;
    for (const segId of c.segmentIds) {
      if (closures.get(segId)?.severity === 'full') closedFull = true;
      const m = segmentMetrics[segId];
      occSum += Math.max(m?.forwardOccupancyPct ?? 0, m?.reverseOccupancyPct ?? 0);
    }
    const meanOcc = occSum / Math.max(1, c.segmentIds.length);
    corridorSpareCap.set(c.id, closedFull ? 0 : round1(clamp(100 - meanOcc, 0, 100)));
  }

  const zones: RegionalZoneState[] = [];
  let totalNetworkPcu = 0;
  let totalNetworkCap = 0;

  for (const zone of cityZones) {
    const nodeSet = new Set(zone.intersectionIds);
    const zoneSegments = citySegments.filter(
      (s) => nodeSet.has(s.fromId) || nodeSet.has(s.toId),
    );
    const zoneSegSet = new Set(zoneSegments.map((s) => s.id));

    const activeVehicles = vehicles.filter((v) => zoneSegSet.has(v.segmentId)).length;
    let totalPcuLoad = 0;
    let effectiveCapacityPcu = 0;
    let occSum = 0;

    for (const seg of zoneSegments) {
      const m = segmentMetrics[seg.id];
      const closure = closures.get(seg.id);
      const lengthKm = Math.max(0.25, seg.lengthMeters / 1000);
      const { capacityPcuPerKm } = getEffectiveSegmentCapacity(seg, closure);
      const segCap = closure?.severity === 'full' ? 0 : capacityPcuPerKm * lengthKm;
      effectiveCapacityPcu += segCap;
      totalPcuLoad += m?.pcuLoad ?? 0;
      occSum += Math.max(m?.forwardOccupancyPct ?? 0, m?.reverseOccupancyPct ?? 0);
    }

    const totalQueuedVehicles = zone.intersectionIds.reduce((sum, id) => {
      const sig = signals[id];
      return sum + (sig ? sig.queueByAxis.NS + sig.queueByAxis.EW : 0);
    }, 0);

    const avgOccupancyPct = round1(occSum / Math.max(1, zoneSegments.length));
    const utilizationPct =
      effectiveCapacityPcu > 0
        ? round1(clamp((totalPcuLoad / effectiveCapacityPcu) * 100, 0, 150))
        : 100;

    totalNetworkPcu += totalPcuLoad;
    totalNetworkCap += effectiveCapacityPcu;

    const prevUtil = previousZoneUtilization[zone.id] ?? utilizationPct;
    const utilDelta = utilizationPct - prevUtil;
    const trend: 'rising' | 'stable' | 'easing' =
      utilDelta >= 4 ? 'rising' : utilDelta <= -4 ? 'easing' : 'stable';

    const availableReliefCorridors = zone.reliefCorridorIds
      .map((cid) => {
        const c = cityCorridors.find((item) => item.id === cid);
        return {
          corridorId: cid,
          corridorName: c?.name ?? cid,
          spareCapacityPct: corridorSpareCap.get(cid) ?? 0,
        };
      })
      .filter((c) => c.spareCapacityPct >= 25)
      .sort((a, b) => b.spareCapacityPct - a.spareCapacityPct);

    zones.push({
      zoneId: zone.id,
      zoneName: zone.name,
      intersectionIds: [...zone.intersectionIds],
      activeVehicles,
      totalPcuLoad: round1(totalPcuLoad),
      effectiveCapacityPcu: round1(effectiveCapacityPcu),
      utilizationPct,
      totalQueuedVehicles,
      avgOccupancyPct,
      congestionLevel: classifyRisk(Math.max(avgOccupancyPct, utilizationPct * 0.85)),
      trend,
      predictedDemandImbalancePct: 0, // populated below relative to network mean
      availableReliefCorridors,
    });
  }

  const networkDemandUtilizationPct =
    totalNetworkCap > 0
      ? round1(clamp((totalNetworkPcu / totalNetworkCap) * 100, 0, 150))
      : 0;

  const meanZoneUtil =
    zones.reduce((sum, z) => sum + z.utilizationPct, 0) / Math.max(1, zones.length);
  const variance =
    zones.reduce((sum, z) => sum + Math.pow(z.utilizationPct - meanZoneUtil, 2), 0) /
    Math.max(1, zones.length);
  const spatialImbalanceIndexPct = round1(Math.sqrt(variance));

  for (const z of zones) {
    z.predictedDemandImbalancePct = round1(z.utilizationPct - meanZoneUtil);
  }

  const highCongestionZoneIds = zones
    .filter((z) => z.congestionLevel === 'high' || z.congestionLevel === 'critical')
    .map((z) => z.zoneId);

  const recommendedRedistributionActions: string[] = [];
  for (const z of zones) {
    if (z.utilizationPct >= 62 || z.avgOccupancyPct >= 55) {
      const bestRelief = z.availableReliefCorridors[0];
      if (bestRelief) {
        recommendedRedistributionActions.push(
          `Shift overflow demand from ${z.zoneName} (${z.utilizationPct}% util) toward ${bestRelief.corridorName} (${bestRelief.spareCapacityPct}% spare capacity).`,
        );
      } else {
        recommendedRedistributionActions.push(
          `${z.zoneName} at ${z.utilizationPct}% utilization with limited relief corridor spare capacity; apply upstream inflow metering.`,
        );
      }
    }
  }
  if (recommendedRedistributionActions.length === 0) {
    recommendedRedistributionActions.push(
      `All ${cityZones.length} modeled ${cityName} zones remain balanced (spatial imbalance ${spatialImbalanceIndexPct}%); maintain standard cooperative green-wave progression.`,
    );
  }

  return {
    timestampIso: nowIso,
    coverageDisclaimer: `Regional demand analysis covers strictly the ${intersectionCount} monitored ${cityName} intersections, ${citySegments.length} road segments, ${cityCorridors.length} arterial corridors, and ${cityZones.length} regional zones; it does not claim complete ${cityName} city-wide coverage.`,
    networkDemandUtilizationPct,
    spatialImbalanceIndexPct,
    highCongestionZoneIds,
    zones,
    recommendedRedistributionActions,
  };
}
