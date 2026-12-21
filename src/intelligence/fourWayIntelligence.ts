import type {
  BhopalNetworkGraph,
  CardinalDirection,
  CongestionLevel,
  SignalPhase,
  SimulationSnapshot,
} from '../types/traffic.ts';
import type { CvVehicleClass } from '../cv/types.ts';
import { MAX_GREEN_SECONDS, MIN_GREEN_SECONDS } from '../simulation/algorithms.ts';

export type ApproachDataSource = 'SIMULATION' | 'UPLOADED_VIDEO' | 'MIXED' | 'STALE_DATA';

export interface ApproachMetrics {
  direction: CardinalDirection;
  label: string;
  axis: 'NS' | 'EW';
  vehicleCount: number;
  classDistribution: Record<CvVehicleClass, number>;
  estimatedQueueLength: number;
  queueType: 'simulated' | 'monocular_estimated' | 'mixed';
  trafficDensityPct: number;
  arrivalRateVehPerMin: number;
  avgSpeedKmh: number | null;
  speedProvenance: 'calibrated_cv' | 'simulated' | 'uncalibrated';
  congestionLevel: CongestionLevel;
  confidencePct: number;
  demandScore: number;
  dataSource: ApproachDataSource;
  lastTelemetryAtIso: string | null;
  freshnessSec: number | null;
}

export interface FourWaySignalRecommendation {
  intersectionId: string;
  intersectionName: string;
  recommendedApproach: CardinalDirection;
  recommendedAxis: 'NS' | 'EW';
  recommendedGreenSec: number;
  currentPhase: SignalPhase;
  currentAxis: 'NS' | 'EW';
  nextPhase: string;
  clearanceConstraints: 'YELLOW 3s + ALL_RED 2s';
  reason: string;
  demandComparison: Record<CardinalDirection, number>;
  confidencePct: number;
  dataSource: ApproachDataSource;
  spillbackRisk: boolean;
  emergencyPriorityActive: boolean;
  safetyLock: 'SAFETY_BLOCK_ENFORCED';
  controlModeNote: string;
}

export interface FourWayJunctionIntelligence {
  intersectionId: string;
  intersectionName: string;
  area: string;
  approaches: Record<CardinalDirection, ApproachMetrics>;
  recommendation: FourWaySignalRecommendation;
  overallDataSource: ApproachDataSource;
  hasActiveCvTelemetry: boolean;
  staleCameraDetected: boolean;
  disclaimer: string;
}

const DIR_LABELS: Record<CardinalDirection, string> = {
  N: 'North Approach',
  S: 'South Approach',
  E: 'East Approach',
  W: 'West Approach',
};

function scoreToLevel(densityPct: number): CongestionLevel {
  if (densityPct >= 80) return 'gridlock';
  if (densityPct >= 55) return 'heavy';
  if (densityPct >= 30) return 'moderate';
  return 'free';
}

function emptyClassMap(): Record<CvVehicleClass, number> {
  return { car: 0, motorcycle: 0, bus: 0, truck: 0, bicycle: 0 };
}

/**
 * Computes independent North / South / East / West approach intelligence and an explainable,
 * safety-bounded adaptive signal recommendation for any Bhopal intersection.
 * Preserves full backward compatibility with the existing NS/EW simulation snapshot.
 */
export function buildFourWayJunctionIntelligence(params: {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot;
  intersectionId: string;
  customApproachNames?: Partial<Record<CardinalDirection, string>>;
  cvDirectionClassCounts?: Record<CardinalDirection, Record<CvVehicleClass, number>>;
  staleThresholdSec?: number;
}): FourWayJunctionIntelligence | null {
  const {
    network,
    snapshot,
    intersectionId,
    customApproachNames,
    cvDirectionClassCounts,
    staleThresholdSec = 15,
  } = params;

  const node = network.intersections.find((n) => n.id === intersectionId);
  const sig = snapshot.signals[intersectionId];
  if (!node || !sig) return null;

  const trafficState = snapshot.predictiveControl?.trafficStates[intersectionId];
  const cv = sig.cvTelemetry;
  const ageSec = trafficState?.telemetryAgeSec ?? null;
  const isStale = Boolean(
    trafficState?.fallbackActive &&
      (trafficState.cameraHealth === 'stale' ||
        trafficState.cameraHealth === 'disconnected' ||
        (ageSec !== null && ageSec > staleThresholdSec)),
  );
  const hasFreshCv = Boolean(
    cv &&
      trafficState &&
      trafficState.activeControlSource === 'REAL_CV_INFERENCE' &&
      !trafficState.fallbackActive,
  );

  // Split incident segment metrics loosely by axis bearing (real network geometry, no fake sensors)
  const incidentSegs = network.segments.filter(
    (s) => s.fromId === intersectionId || (s.bidirectional && s.toId === intersectionId),
  );
  const segMetrics = incidentSegs
    .map((s) => snapshot.segmentMetrics[s.id])
    .filter((m): m is NonNullable<typeof m> => Boolean(m));
  const avgSimSpeed =
    segMetrics.length > 0
      ? Math.round((segMetrics.reduce((s, m) => s + m.avgSpeedKmh, 0) / segMetrics.length) * 10) / 10
      : null;

  const dirs: CardinalDirection[] = ['N', 'S', 'E', 'W'];
  const simDirCounts = sig.directionalCounts;
  const cvTotal = cv
    ? cv.directionCounts.N + cv.directionCounts.S + cv.directionCounts.E + cv.directionCounts.W
    : 0;

  const approaches = {} as Record<CardinalDirection, ApproachMetrics>;
  for (const dir of dirs) {
    const axis: 'NS' | 'EW' = dir === 'N' || dir === 'S' ? 'NS' : 'EW';
    const opposite: CardinalDirection =
      dir === 'N' ? 'S' : dir === 'S' ? 'N' : dir === 'E' ? 'W' : 'E';

    const axisSimQueue = sig.queueByAxis[axis];
    const pairTotal = Math.max(1, (simDirCounts[dir] ?? 0) + (simDirCounts[opposite] ?? 0));
    const simDirShare =
      (simDirCounts[dir] ?? 0) + (simDirCounts[opposite] ?? 0) > 0
        ? (simDirCounts[dir] ?? 0) / pairTotal
        : 0.5;
    const simApproachQueue = axisSimQueue * simDirShare;

    const cvDirCount = cv ? cv.directionCounts[dir] : 0;
    const cvShare = cvTotal > 0 ? cvDirCount / cvTotal : 0;
    const cvQueueEst = hasFreshCv && cv ? cv.estimatedQueueCount * cvShare : 0;

    let dataSource: ApproachDataSource = 'SIMULATION';
    let queueType: ApproachMetrics['queueType'] = 'simulated';
    let vehicleCount = simDirCounts[dir] ?? 0;
    let estimatedQueueLength = Number(simApproachQueue.toFixed(1));
    let confidencePct = 62;

    if (isStale) {
      dataSource = 'STALE_DATA';
      queueType = 'simulated';
      confidencePct = 42;
    } else if (hasFreshCv && cvDirCount > 0) {
      dataSource = 'MIXED';
      queueType = 'mixed';
      vehicleCount = Math.max(vehicleCount, cvDirCount);
      estimatedQueueLength = Number(Math.max(simApproachQueue, cvQueueEst).toFixed(1));
      confidencePct = Math.round(
        Math.max(40, Math.min(92, (trafficState?.confidence ?? 0.65) * 100)),
      );
    } else if (hasFreshCv && cv) {
      dataSource = 'UPLOADED_VIDEO';
      queueType = 'monocular_estimated';
      confidencePct = Math.round(Math.max(35, Math.min(85, cv.meanConfidence * 100)));
    }

    const cvFlow =
      hasFreshCv && trafficState?.cameraDerived
        ? trafficState.cameraDerived.directionalFlowVehPerHr[dir] / 60
        : 0;
    const simArrivalRate = Number(((vehicleCount + simApproachQueue * 1.4) * 0.45).toFixed(1));
    const arrivalRateVehPerMin = Number(Math.max(simArrivalRate, cvFlow).toFixed(1));

    const trafficDensityPct = Math.round(
      Math.min(
        100,
        Math.max(
          estimatedQueueLength * 9 + arrivalRateVehPerMin * 2.2,
          sig.occupancyPct * (0.6 + simDirShare * 0.55),
        ),
      ),
    );

    let avgSpeedKmh: number | null = avgSimSpeed;
    let speedProvenance: ApproachMetrics['speedProvenance'] = 'simulated';
    if (hasFreshCv && cv) {
      if (cv.calibrated && cv.calibratedAvgSpeedKmh !== null) {
        avgSpeedKmh = cv.calibratedAvgSpeedKmh;
        speedProvenance = 'calibrated_cv';
      } else if (avgSimSpeed === null) {
        avgSpeedKmh = null;
        speedProvenance = 'uncalibrated';
      }
    }

    const classDistribution = cvDirectionClassCounts?.[dir]
      ? { ...cvDirectionClassCounts[dir] }
      : emptyClassMap();

    const demandScore = Number(
      (estimatedQueueLength * 1.6 + arrivalRateVehPerMin * 0.8 + trafficDensityPct * 0.12).toFixed(1),
    );

    approaches[dir] = {
      direction: dir,
      label: customApproachNames?.[dir]?.trim() || DIR_LABELS[dir],
      axis,
      vehicleCount,
      classDistribution,
      estimatedQueueLength,
      queueType,
      trafficDensityPct,
      arrivalRateVehPerMin,
      avgSpeedKmh,
      speedProvenance,
      congestionLevel: scoreToLevel(trafficDensityPct),
      confidencePct,
      demandScore,
      dataSource,
      lastTelemetryAtIso: cv?.measuredAtIso ?? null,
      freshnessSec: ageSec,
    };
  }

  // Rank independent 4-way approach demand
  const demandComparison: Record<CardinalDirection, number> = {
    N: approaches.N.demandScore,
    S: approaches.S.demandScore,
    E: approaches.E.demandScore,
    W: approaches.W.demandScore,
  };
  const rankedDirs = [...dirs].sort((a, b) => demandComparison[b] - demandComparison[a]);
  const recommendedApproach = rankedDirs[0];
  const recommendedAxis: 'NS' | 'EW' =
    recommendedApproach === 'N' || recommendedApproach === 'S' ? 'NS' : 'EW';
  const opposingAxis: 'NS' | 'EW' = recommendedAxis === 'NS' ? 'EW' : 'NS';

  const recAxisDemand =
    recommendedAxis === 'NS'
      ? Math.max(demandComparison.N, demandComparison.S) + (demandComparison.N + demandComparison.S) * 0.25
      : Math.max(demandComparison.E, demandComparison.W) + (demandComparison.E + demandComparison.W) * 0.25;
  const oppAxisDemand =
    opposingAxis === 'NS'
      ? Math.max(demandComparison.N, demandComparison.S) + (demandComparison.N + demandComparison.S) * 0.25
      : Math.max(demandComparison.E, demandComparison.W) + (demandComparison.E + demandComparison.W) * 0.25;

  const emergencyPriorityActive = Boolean(sig.emergencyPreempted);
  const spillbackRisk = Boolean(sig.spillbackGated || sig.occupancyPct >= 80);

  let rawGreen = 16 + (recAxisDemand / Math.max(1, recAxisDemand + oppAxisDemand)) * 34;
  if (emergencyPriorityActive) rawGreen = Math.max(rawGreen, 28);
  if (spillbackRisk && !emergencyPriorityActive) rawGreen = MIN_GREEN_SECONDS;
  const recommendedGreenSec = Math.max(MIN_GREEN_SECONDS, Math.min(MAX_GREEN_SECONDS, Math.round(rawGreen)));

  const overallDataSource: ApproachDataSource = isStale
    ? 'STALE_DATA'
    : hasFreshCv
      ? 'MIXED'
      : 'SIMULATION';

  const reasonParts: string[] = [];
  if (emergencyPriorityActive) {
    reasonParts.push('Active simulated emergency preemption prioritizes this corridor');
  } else if (spillbackRisk) {
    reasonParts.push('Downstream spillback guard caps green at 15s pedestrian minimum floor');
  } else {
    reasonParts.push(
      `${approaches[recommendedApproach].label} (${recommendedApproach}) leads demand (${demandComparison[recommendedApproach].toFixed(1)} vs opposing ${oppAxisDemand.toFixed(1)})`,
    );
  }
  if (isStale) reasonParts.push('CV telemetry stale/disconnected — safely fell back to simulation');
  else if (hasFreshCv) reasonParts.push('blends uploaded-video CV counts with simulated baseline');

  const controlModeNote =
    sig.controlMode === 'drl_experimental'
      ? 'Experimental Heuristic (NOT trained RL)'
      : `Mode: ${sig.controlMode}`;

  return {
    intersectionId,
    intersectionName: node.name,
    area: node.area,
    approaches,
    recommendation: {
      intersectionId,
      intersectionName: node.name,
      recommendedApproach,
      recommendedAxis,
      recommendedGreenSec,
      currentPhase: sig.phase,
      currentAxis: sig.activeAxis,
      nextPhase: `${recommendedAxis}:GREEN (${recommendedGreenSec}s)`,
      clearanceConstraints: 'YELLOW 3s + ALL_RED 2s',
      reason: reasonParts.join(' · '),
      demandComparison,
      confidencePct: Math.round(
        (approaches.N.confidencePct +
          approaches.S.confidencePct +
          approaches.E.confidencePct +
          approaches.W.confidencePct) /
          4,
      ),
      dataSource: overallDataSource,
      spillbackRisk,
      emergencyPriorityActive,
      safetyLock: 'SAFETY_BLOCK_ENFORCED',
      controlModeNote,
    },
    overallDataSource,
    hasActiveCvTelemetry: hasFreshCv,
    staleCameraDetected: isStale,
    disclaimer:
      'Approach-level queues, densities, and timing recommendations are simulated or monocular video estimates — NOT verified municipal loop-detector counts. SAFETY_BLOCK blocks real controller actuation.',
  };
}

export function buildAllFourWayIntelligence(
  network: BhopalNetworkGraph,
  snapshot: SimulationSnapshot,
): FourWayJunctionIntelligence[] {
  return network.intersections
    .map((n) =>
      buildFourWayJunctionIntelligence({
        network,
        snapshot,
        intersectionId: n.id,
      }),
    )
    .filter((item): item is FourWayJunctionIntelligence => Boolean(item));
}
