import type {
  BhopalNetworkGraph,
  CardinalDirection,
  SimulationSnapshot,
} from '../types/traffic.ts';
import { buildFourWayJunctionIntelligence, type ApproachDataSource } from './fourWayIntelligence.ts';

export type QueueRelativeLevel = 'Clear' | 'Light' | 'Moderate' | 'Heavy' | 'Critical';
export type QueueGrowthTrend = 'rising' | 'falling' | 'stable' | 'insufficient_data';
export type SpillbackRiskLevel = 'low' | 'medium' | 'high';

export interface ApproachQueueIntelligence {
  direction: CardinalDirection;
  label: string;
  queuedVehicleCount: number;
  /** Strictly null when physical camera calibration is absent — NEVER fabricates meters. */
  estimatedQueueMeters: number | null;
  queueLengthDisplay: string;
  relativeQueueLevel: QueueRelativeLevel;
  queueDensityPct: number;
  queueGrowthTrend: QueueGrowthTrend;
  queueDeltaVehicles: number | null;
  queueConfidencePct: number;
  spillbackRisk: SpillbackRiskLevel;
  lastUpdatedIso: string;
  dataSource: ApproachDataSource;
  signalImpactNote: string;
}

export interface JunctionQueueSpillbackReport {
  intersectionId: string;
  intersectionName: string;
  area: string;
  calibratedGeometryAvailable: boolean;
  assumedVehicleSpacingMeters: number | null;
  approaches: Record<CardinalDirection, ApproachQueueIntelligence>;
  highestRiskApproach: CardinalDirection;
  overallSpillbackRisk: SpillbackRiskLevel;
  recommendedGreenSec: number;
  safetyLock: 'SAFETY_BLOCK_ENFORCED';
  provenanceNote: string;
  generatedAtIso: string;
}

/** Conservative urban mixed-traffic average spacing per queued vehicle (bumper-to-bumper + gap). */
const ASSUMED_VEHICLE_SPACING_M = 6.0;

function toRelativeLevel(vehCount: number, densityPct: number): QueueRelativeLevel {
  if (vehCount >= 10 || densityPct >= 82) return 'Critical';
  if (vehCount >= 6 || densityPct >= 62) return 'Heavy';
  if (vehCount >= 3 || densityPct >= 38) return 'Moderate';
  if (vehCount >= 1 || densityPct >= 18) return 'Light';
  return 'Clear';
}

function toSpillbackRisk(level: QueueRelativeLevel, spillbackFlag: boolean): SpillbackRiskLevel {
  if (spillbackFlag || level === 'Critical') return 'high';
  if (level === 'Heavy') return 'medium';
  return 'low';
}

/**
 * Computes approach-level AI queue length and spillback intelligence for any Bhopal intersection.
 * Never fabricates physical meters when road-plane camera calibration is missing.
 */
export function buildQueueSpillbackReport(params: {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot;
  intersectionId: string;
  customApproachNames?: Partial<Record<CardinalDirection, string>>;
  calibratedMetersPerPixel?: number | null;
  previousQueues?: Partial<Record<CardinalDirection, number>> | null;
}): JunctionQueueSpillbackReport | null {
  const {
    network,
    snapshot,
    intersectionId,
    customApproachNames,
    calibratedMetersPerPixel = null,
    previousQueues = null,
  } = params;

  const fourWay = buildFourWayJunctionIntelligence({
    network,
    snapshot,
    intersectionId,
    customApproachNames,
  });
  const sig = snapshot.signals[intersectionId];
  if (!fourWay || !sig) return null;

  const hasCalibration =
    typeof calibratedMetersPerPixel === 'number' &&
    Number.isFinite(calibratedMetersPerPixel) &&
    calibratedMetersPerPixel >= 0.002 &&
    calibratedMetersPerPixel <= 0.6;

  const nowIso = new Date().toISOString();
  const dirs: CardinalDirection[] = ['N', 'S', 'E', 'W'];
  const approaches = {} as Record<CardinalDirection, ApproachQueueIntelligence>;

  for (const dir of dirs) {
    const ap = fourWay.approaches[dir];
    const vehCount = Math.max(0, Number(ap.estimatedQueueLength.toFixed(1)));
    const estimatedQueueMeters = hasCalibration
      ? Number((vehCount * ASSUMED_VEHICLE_SPACING_M).toFixed(1))
      : null;

    const relativeQueueLevel = toRelativeLevel(vehCount, ap.trafficDensityPct);
    const spillbackRisk = toSpillbackRisk(relativeQueueLevel, Boolean(sig.spillbackGated));

    let queueGrowthTrend: QueueGrowthTrend = 'insufficient_data';
    let queueDeltaVehicles: number | null = null;
    if (previousQueues && typeof previousQueues[dir] === 'number') {
      queueDeltaVehicles = Number((vehCount - previousQueues[dir]!).toFixed(1));
      if (queueDeltaVehicles >= 0.8) queueGrowthTrend = 'rising';
      else if (queueDeltaVehicles <= -0.8) queueGrowthTrend = 'falling';
      else queueGrowthTrend = 'stable';
    }

    const isPriority = fourWay.recommendation.recommendedApproach === dir;
    let signalImpactNote: string;
    if (spillbackRisk === 'high') {
      signalImpactNote = 'Spillback guard limits green duration to 15s floor to prevent downstream gridlock.';
    } else if (isPriority) {
      signalImpactNote = `Highest queue demand — prioritized for ${fourWay.recommendation.recommendedGreenSec}s green phase (${fourWay.recommendation.clearanceConstraints}).`;
    } else {
      signalImpactNote = 'Monitored below primary priority; served on alternating cycle within 15–55s bounds.';
    }

    approaches[dir] = {
      direction: dir,
      label: ap.label,
      queuedVehicleCount: vehCount,
      estimatedQueueMeters,
      queueLengthDisplay:
        estimatedQueueMeters !== null
          ? `~${estimatedQueueMeters} m (${vehCount} veh est.)`
          : `${vehCount} veh (${relativeQueueLevel} · uncalibrated)`,
      relativeQueueLevel,
      queueDensityPct: ap.trafficDensityPct,
      queueGrowthTrend,
      queueDeltaVehicles,
      queueConfidencePct: ap.confidencePct,
      spillbackRisk,
      lastUpdatedIso: ap.lastTelemetryAtIso ?? nowIso,
      dataSource: ap.dataSource,
      signalImpactNote,
    };
  }

  const riskScore = (r: SpillbackRiskLevel) => (r === 'high' ? 3 : r === 'medium' ? 2 : 1);
  const ranked = [...dirs].sort(
    (a, b) =>
      riskScore(approaches[b].spillbackRisk) - riskScore(approaches[a].spillbackRisk) ||
      approaches[b].queuedVehicleCount - approaches[a].queuedVehicleCount,
  );
  const highestRiskApproach = ranked[0];

  return {
    intersectionId,
    intersectionName: fourWay.intersectionName,
    area: fourWay.area,
    calibratedGeometryAvailable: hasCalibration,
    assumedVehicleSpacingMeters: hasCalibration ? ASSUMED_VEHICLE_SPACING_M : null,
    approaches,
    highestRiskApproach,
    overallSpillbackRisk: approaches[highestRiskApproach].spillbackRisk,
    recommendedGreenSec: fourWay.recommendation.recommendedGreenSec,
    safetyLock: 'SAFETY_BLOCK_ENFORCED',
    provenanceNote: hasCalibration
      ? `Physical queue estimates use calibrated geometry and ${ASSUMED_VEHICLE_SPACING_M} m/vehicle urban spacing assumption (monocular estimate).`
      : 'Camera distance calibration is unavailable — showing vehicle counts and relative queue levels instead of physical metres.',
    generatedAtIso: nowIso,
  };
}
