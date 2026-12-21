import type { PredictiveControlSummary } from '../predictive/types.ts';
import { BHOPAL_NETWORK, INTERSECTION_BY_ID } from '../traffic/bhopalNetwork.ts';
import type {
  ActiveClosureInfo,
  EmergencyCorridor,
  SegmentMetrics,
  SignalState,
} from '../types/traffic.ts';
import type {
  CongestionContributingFactor,
  IntersectionRootCauseAnalysis,
} from './types.ts';

export interface RootCauseAnalysisInput {
  intersectionId: string;
  signal: SignalState;
  segmentMetrics: Record<string, SegmentMetrics>;
  activeClosures: ActiveClosureInfo[];
  activeEmergencies: EmergencyCorridor[];
  predictiveControl?: PredictiveControlSummary;
  previousTotalQueue: number;
  analyzedAtIso: string;
  intersectionNameOverride?: string;
  networkSegments?: readonly import('../types/traffic.ts').RoadSegment[];
}

const NON_CAUSAL_DISCLAIMER =
  'Observed contributing factor / correlation from live state — not claimed as proven singular causation.';

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, Math.round(v * 100) / 100));
}

/**
 * Analyzes actual intersection state, adjacent segments, closures, emergencies,
 * downstream capacity, queue growth, and camera telemetry health to rank
 * contributing congestion factors with explicit non-causal framing.
 */
export function analyzeIntersectionCongestionRootCauses(
  input: RootCauseAnalysisInput,
): IntersectionRootCauseAnalysis {
  const node = INTERSECTION_BY_ID.get(input.intersectionId);
  const intersectionName = input.intersectionNameOverride ?? node?.name ?? input.intersectionId;
  const sig = input.signal;
  const totalQueued = sig.queueByAxis.NS + sig.queueByAxis.EW;
  const queueDelta = totalQueued - input.previousTotalQueue;

  const segmentsSource = input.networkSegments ?? BHOPAL_NETWORK.segments;
  const connectedSegments = segmentsSource.filter(
    (s) => s.fromId === input.intersectionId || s.toId === input.intersectionId,
  );
  const connectedIds = new Set(connectedSegments.map((s) => s.id));
  const adjacentClosures = input.activeClosures.filter((c) => connectedIds.has(c.segmentId));

  // Measure incoming & outgoing segment occupancy
  let maxIncomingOcc = 0;
  let maxOutgoingOcc = 0;
  for (const seg of connectedSegments) {
    const m = input.segmentMetrics[seg.id];
    if (!m) continue;
    if (seg.toId === input.intersectionId) {
      maxIncomingOcc = Math.max(maxIncomingOcc, m.forwardOccupancyPct);
      if (seg.bidirectional) maxOutgoingOcc = Math.max(maxOutgoingOcc, m.reverseOccupancyPct);
    } else if (seg.fromId === input.intersectionId) {
      maxOutgoingOcc = Math.max(maxOutgoingOcc, m.forwardOccupancyPct);
      if (seg.bidirectional) maxIncomingOcc = Math.max(maxIncomingOcc, m.reverseOccupancyPct);
    }
  }

  const trafficState = input.predictiveControl?.trafficStates[input.intersectionId];
  const incomingForecasts = (input.predictiveControl?.downstreamForecasts ?? []).filter(
    (f) => f.toIntersectionId === input.intersectionId,
  );
  const predictedArrivalsTotal = incomingForecasts.reduce(
    (sum, f) => sum + f.expectedVehiclesNext30s,
    0,
  );
  const arrivalRateVehPerMin = trafficState?.cameraDerived
    ? trafficState.cameraDerived.arrivalRateVehPerMin.NS +
      trafficState.cameraDerived.arrivalRateVehPerMin.EW
    : incomingForecasts.reduce((sum, f) => sum + f.predictedArrivalRateVehPerMin, 0);

  const factors: Omit<CongestionContributingFactor, 'rank'>[] = [];

  // 1. High incoming demand
  if (maxIncomingOcc >= 45 || arrivalRateVehPerMin >= 8 || predictedArrivalsTotal >= 4) {
    const score = Math.min(
      100,
      Math.round(maxIncomingOcc * 0.55 + arrivalRateVehPerMin * 2.1 + predictedArrivalsTotal * 3.5),
    );
    factors.push({
      category: 'high_incoming_demand',
      label: 'Elevated Incoming Approach Demand',
      contributionScore: score,
      confidence: clamp01(0.65 + Math.min(0.28, maxIncomingOcc / 300)),
      evidence: `Peak incoming link occupancy ${maxIncomingOcc}%, estimated arrival rate ${arrivalRateVehPerMin.toFixed(1)} veh/min, and ${predictedArrivalsTotal.toFixed(1)} predicted arrivals over next 30s.`,
      nonCausalNote: NON_CAUSAL_DISCLAIMER,
    });
  }

  // 2. Downstream receiving capacity deficit
  if (sig.occupancyPct >= 55 || maxOutgoingOcc >= 55) {
    const occ = Math.max(sig.occupancyPct, maxOutgoingOcc);
    const receivingCap = Math.max(0, 100 - occ);
    const score = Math.min(100, Math.round(occ * 0.95));
    factors.push({
      category: 'downstream_capacity_deficit',
      label: 'Limited Downstream Receiving Capacity',
      contributionScore: score,
      confidence: clamp01(0.72 + Math.min(0.23, (occ - 50) / 200)),
      evidence: `Downstream receiving links at ${occ}% occupancy (${receivingCap}% free capacity remaining).`,
      nonCausalNote: NON_CAUSAL_DISCLAIMER,
    });
  }

  // 3. Spillback propagation & protective gating
  if (sig.spillbackGated || sig.occupancyPct >= 80) {
    const score = Math.min(100, 82 + Math.round(Math.max(0, sig.occupancyPct - 80) * 0.9));
    factors.push({
      category: 'spillback_propagation',
      label: 'Downstream Spillback Risk & Protective Gating',
      contributionScore: score,
      confidence: 0.9,
      evidence: `Spillback guard ${sig.spillbackGated ? 'actively clamping green to 15s floor' : 'near 80% threshold'} at ${sig.occupancyPct}% downstream occupancy.`,
      nonCausalNote: NON_CAUSAL_DISCLAIMER,
    });
  }

  // 4. Queue growth
  if (totalQueued >= 5 || queueDelta >= 2) {
    const score = Math.min(100, Math.round(totalQueued * 4.5 + Math.max(0, queueDelta) * 8));
    factors.push({
      category: 'queue_growth',
      label: queueDelta > 0 ? 'Active Stop-Line Queue Accumulation' : 'Sustained Stop-Line Queue Backlog',
      contributionScore: score,
      confidence: clamp01(0.7 + Math.min(0.25, totalQueued / 40)),
      evidence: `Total stop-line queue ${totalQueued} vehicles (NS=${sig.queueByAxis.NS}, EW=${sig.queueByAxis.EW}), change vs prior window: ${queueDelta >= 0 ? '+' : ''}${queueDelta}.`,
      nonCausalNote: NON_CAUSAL_DISCLAIMER,
    });
  }

  // 5. Signal allocation constraints (fixed, manual, or severe imbalance)
  const axisDiff = Math.abs(sig.queueByAxis.NS - sig.queueByAxis.EW);
  if (
    sig.controlMode === 'fixed' ||
    sig.controlMode === 'manual' ||
    (axisDiff >= 5 && sig.remainingSeconds > 0)
  ) {
    const isRigid = sig.controlMode === 'fixed' || sig.controlMode === 'manual';
    const score = Math.min(95, (isRigid ? 48 : 26) + axisDiff * 4);
    factors.push({
      category: 'signal_constraint',
      label: isRigid ? `Non-Adaptive Signal Constraint (${sig.controlMode.toUpperCase()})` : 'Directional Queue Imbalance Under Phase Bounds',
      contributionScore: score,
      confidence: isRigid ? 0.84 : 0.68,
      evidence: `Mode=${sig.controlMode}, active=${sig.activeAxis} (${sig.phase}), NS/EW queue gap=${axisDiff} vehicles, bounds=[${sig.minGreenSeconds}s, ${sig.maxGreenSeconds}s].`,
      nonCausalNote: NON_CAUSAL_DISCLAIMER,
    });
  }

  // 6. Road closures affecting connected segments
  if (adjacentClosures.length > 0) {
    const hasFull = adjacentClosures.some((c) => c.severity === 'full');
    const score = hasFull ? 88 : 62;
    factors.push({
      category: 'road_closure',
      label: hasFull ? 'Adjacent Full Road Closure Disruption' : 'Adjacent Partial Lane Closure Restriction',
      contributionScore: score,
      confidence: 0.94,
      evidence: `${adjacentClosures.length} active closure(s) connected to ${intersectionName}: ${adjacentClosures.map((c) => `${c.segmentId} (${c.severity}: ${c.reason})`).join('; ')}.`,
      nonCausalNote: NON_CAUSAL_DISCLAIMER,
    });
  }

  // 7. Emergency preemption or recovery disruption
  const affectingEmergencies = input.activeEmergencies.filter((e) =>
    e.routeNodeIds.includes(input.intersectionId),
  );
  if (sig.emergencyPreempted || sig.recoveryPending || sig.emergencyRecoverySec > 0 || affectingEmergencies.length > 0) {
    const score = sig.emergencyPreempted ? 76 : 52;
    factors.push({
      category: 'emergency_preemption',
      label: sig.emergencyPreempted ? 'Active Emergency Corridor Preemption' : 'Post-Emergency Signal Recovery Phase',
      contributionScore: score,
      confidence: 0.92,
      evidence: sig.emergencyPreempted
        ? `Preempted for ${sig.emergencyTargetAxis ?? sig.activeAxis} corridor (${affectingEmergencies.map((e) => e.unitCode).join(', ') || 'active dispatch'}); cross-axis queued temporarily.`
        : `Cross-axis recovery active (${Math.round(sig.emergencyRecoverySec)}s remaining) after emergency clearance.`,
      nonCausalNote: NON_CAUSAL_DISCLAIMER,
    });
  }

  // 8. Missing, stale, or uncertain camera telemetry
  if (
    trafficState &&
    (trafficState.fallbackActive ||
      trafficState.cameraHealth === 'stale' ||
      trafficState.cameraHealth === 'degraded' ||
      trafficState.cameraHealth === 'inference_error' ||
      trafficState.cameraHealth === 'disconnected' ||
      (trafficState.activeControlSource === 'REAL_CV_INFERENCE' && trafficState.uncertaintyPct >= 45))
  ) {
    const isDegraded =
      trafficState.fallbackActive ||
      trafficState.cameraHealth === 'stale' ||
      trafficState.cameraHealth === 'inference_error' ||
      trafficState.cameraHealth === 'disconnected';
    factors.push({
      category: 'telemetry_uncertainty',
      label: isDegraded
        ? `Camera Telemetry Fallback / Degradation (${trafficState.cameraHealth.replace('_', ' ')})`
        : `Elevated Camera Estimation Uncertainty (${trafficState.uncertaintyPct}%)`,
      contributionScore: trafficState.cameraHealth === 'stale' ? 42 : 34,
      confidence: 0.78,
      evidence: `Camera health=${trafficState.cameraHealth}, uncertainty=${trafficState.uncertaintyPct}%${trafficState.fallbackReason ? ` (${trafficState.fallbackReason})` : ''}; controller uses ${trafficState.activeControlSource}.`,
      nonCausalNote: NON_CAUSAL_DISCLAIMER,
    });
  }

  factors.sort((a, b) => b.contributionScore - a.contributionScore);
  const ranked: CongestionContributingFactor[] = factors.map((f, index) => ({
    ...f,
    rank: index + 1,
  }));

  const severityIndex = Math.max(
    sig.occupancyPct,
    maxIncomingOcc,
    Math.min(100, totalQueued * 7),
  );
  const congestionSeverity: IntersectionRootCauseAnalysis['congestionSeverity'] =
    severityIndex >= 80
      ? 'severe'
      : severityIndex >= 60
        ? 'high'
        : severityIndex >= 35
          ? 'moderate'
          : 'low';

  const summary =
    ranked.length === 0
      ? `${intersectionName} is currently operating under low congestion (${sig.occupancyPct}% downstream occupancy, ${totalQueued} queued vehicles) with no elevated stress factors detected.`
      : `${intersectionName} (${congestionSeverity.toUpperCase()} stress: ${sig.occupancyPct}% downstream occupancy, ${totalQueued} queued) is most strongly associated with: ${ranked
          .slice(0, 2)
          .map((f) => `${f.label} (score ${f.contributionScore})`)
          .join(' and ')}.`;

  return {
    intersectionId: input.intersectionId,
    intersectionName,
    congestionSeverity,
    observedOccupancyPct: sig.occupancyPct,
    totalQueuedVehicles: totalQueued,
    queueDeltaVehicles: queueDelta,
    factors: ranked,
    summary,
    methodologyNote:
      'Factors are ranked heuristically from observed queues, link occupancy, closures, preemption, and telemetry health as contributing associations rather than proven causal inference.',
    analyzedAtIso: input.analyzedAtIso,
  };
}
