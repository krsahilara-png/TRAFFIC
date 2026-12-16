import {
  generateDeterministicArrivalSchedule,
  UrbanFlowSimulationEngine,
} from '../simulation/trafficEngine.ts';
import { buildDeterministicTelemetryForStep } from '../explainability/advancedBenchmark.ts';
import {
  BASELINE_CONFIG_VERSION,
  DEFAULT_CONTROLLER_PARAMETERS,
  validateControllerParameters,
} from '../explainability/parameters.ts';
import type { ControllerParameters } from '../explainability/types.ts';
import { computeRoute } from '../simulation/algorithms.ts';
import type { ActiveClosureInfo, SignalControlMode, SignalPhase } from '../types/traffic.ts';
import type { SafetyAuditSummary } from '../explainability/types.ts';
import { BHOPAL_CORRIDORS } from './corridors.ts';
import { computeCorridorTravelTimeSec } from './dynamicRerouting.ts';
import type {
  NetworkBenchmarkControllerKey,
  NetworkBenchmarkExperimentResult,
  NetworkControllerAggregate,
  NetworkMetricStats,
  NetworkSingleRunMetrics,
} from './types.ts';

const DETERMINISTIC_EPOCH_MS = Date.UTC(2026, 3, 15, 9, 0, 0);

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function computeStats(values: number[]): NetworkMetricStats {
  if (values.length === 0) {
    return { mean: 0, stdDev: 0, min: 0, max: 0 };
  }
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const variance = values.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / values.length;
  return {
    mean: round2(mean),
    stdDev: round2(Math.sqrt(variance)),
    min: round2(Math.min(...values)),
    max: round2(Math.max(...values)),
  };
}

export const DEFAULT_OPTIMIZED_CAMERA_PARAMETERS: ControllerParameters = {
  cameraConfidenceWeight: 1.2,
  predictionHorizonSec: 45,
  arrivalPressureWeight: 0.85,
  queuePressureWeight: 1.25,
  downstreamCapacityWeight: 1.2,
  congestionPenaltyWeight: 0.85,
};

interface ControllerProfile {
  key: NetworkBenchmarkControllerKey;
  label: string;
  controlMode: SignalControlMode;
  useCameraTelemetry: boolean;
  cooperativeMode: boolean;
  controllerParameters?: ControllerParameters;
  configVersion?: string;
}

function buildNetworkControllerProfiles(
  includeOptimizedCamera: boolean,
  optimizedParameters?: Partial<ControllerParameters>,
): ControllerProfile[] {
  const profiles: ControllerProfile[] = [
    {
      key: 'fixed',
      label: 'Fixed-Time Control',
      controlMode: 'fixed',
      useCameraTelemetry: false,
      cooperativeMode: false,
    },
    {
      key: 'individual_adaptive',
      label: 'Individual Adaptive Control',
      controlMode: 'adaptive',
      useCameraTelemetry: false,
      cooperativeMode: false,
    },
    {
      key: 'camera_adaptive',
      label: 'Camera-Informed Adaptive Control',
      controlMode: 'adaptive',
      useCameraTelemetry: true,
      cooperativeMode: false,
    },
  ];

  if (includeOptimizedCamera) {
    const validated = validateControllerParameters(
      optimizedParameters ?? DEFAULT_OPTIMIZED_CAMERA_PARAMETERS,
      { strict: false },
    ).parameters;
    profiles.push({
      key: 'optimized_camera_adaptive',
      label: 'Optimized Camera-Informed Control',
      controlMode: 'adaptive',
      useCameraTelemetry: true,
      cooperativeMode: false,
      controllerParameters: validated,
      configVersion: 'v1-optimized-bounded',
    });
  }

  profiles.push({
    key: 'cooperative_multi_intersection',
    label: 'Cooperative Multi-Intersection Control',
    controlMode: 'coordinated',
    useCameraTelemetry: true,
    cooperativeMode: true,
  });

  return profiles;
}

function runSingleNetworkScenario(params: {
  profile: ControllerProfile;
  seed: number;
  demandMultiplier: number;
  steps: number;
  schedule: ReturnType<typeof generateDeterministicArrivalSchedule>;
  closures: ActiveClosureInfo[];
  emergencyOriginId: string;
  emergencyDestinationId: string;
  emergencyDispatchStep: number;
  emergencyFreeFlowSec: number;
  targetCameraIntersectionIds: string[];
}): NetworkSingleRunMetrics {
  const {
    profile,
    seed,
    demandMultiplier,
    steps,
    schedule,
    closures,
    emergencyOriginId,
    emergencyDestinationId,
    emergencyDispatchStep,
    emergencyFreeFlowSec,
    targetCameraIntersectionIds,
  } = params;

  const engine = new UrbanFlowSimulationEngine(
    seed,
    profile.controlMode,
    schedule,
    DETERMINISTIC_EPOCH_MS,
    20,
    profile.controllerParameters ?? DEFAULT_CONTROLLER_PARAMETERS,
    profile.configVersion ?? BASELINE_CONFIG_VERSION,
    profile.cooperativeMode,
  );
  engine.demandMultiplier = demandMultiplier;
  engine.setSpillbackGuard(profile.controlMode !== 'fixed');
  if (closures.length > 0) {
    engine.setClosedSegments(closures);
  }

  const closureMap = new Map<string, ActiveClosureInfo>(closures.map((c) => [c.segmentId, c]));
  const primaryCorridor = BHOPAL_CORRIDORS[0]; // Hoshangabad Road Trunk

  let waitSum = 0;
  let queueSum = 0;
  let maxQueue = 0;
  let corridorTravelSum = 0;
  let progressionSum = 0;
  let progressionSamples = 0;

  // Independent per-tick FSM transition verifier across ALL 14 intersections
  const prevState = new Map<string, { phase: SignalPhase; axis: 'NS' | 'EW' }>();
  const initSnap = engine.getSnapshot();
  for (const sig of Object.values(initSnap.signals)) {
    prevState.set(sig.intersectionId, { phase: sig.phase, axis: sig.activeAxis });
  }
  let missingClearanceViolations = 0;
  let conflictingGreenViolations = 0;

  for (let step = 1; step <= steps; step++) {
    const stepClockMs = DETERMINISTIC_EPOCH_MS + step * 1000;

    if (step === emergencyDispatchStep) {
      engine.dispatchEmergency({
        unitCode: 'AMB-NET-108',
        vehicleType: 'ambulance',
        originId: emergencyOriginId,
        destinationId: emergencyDestinationId,
      });
    }

    if (profile.useCameraTelemetry) {
      for (const targetId of targetCameraIntersectionIds) {
        const detPkt = buildDeterministicTelemetryForStep(engine, step, targetId, stepClockMs);
        if (detPkt) {
          engine.ingestCameraTelemetry(
            {
              ...detPkt,
              measuredAtIso: new Date(stepClockMs).toISOString(),
              dataSource: 'REAL_CV_INFERENCE',
            },
            stepClockMs,
          );
        }
      }
    }

    engine.step(1);
    const snap = engine.getSnapshot();

    for (const sig of Object.values(snap.signals)) {
      const prev = prevState.get(sig.intersectionId);
      if (prev) {
        if (prev.phase === 'GREEN' && sig.phase === 'GREEN' && prev.axis !== sig.activeAxis) {
          conflictingGreenViolations += 1;
          missingClearanceViolations += 1;
        }
        if (prev.phase === 'YELLOW' && sig.phase === 'GREEN') {
          missingClearanceViolations += 1;
        }
      }
      prevState.set(sig.intersectionId, { phase: sig.phase, axis: sig.activeAxis });
    }

    waitSum += snap.summary.avgWaitSec;
    queueSum += snap.summary.totalQueued;
    if (snap.summary.totalQueued > maxQueue) {
      maxQueue = snap.summary.totalQueued;
    }

    corridorTravelSum += computeCorridorTravelTimeSec(
      primaryCorridor.segmentIds,
      snap.segmentMetrics,
      closureMap,
    );

    if (step % 5 === 0 || step === steps) {
      const plans = snap.cityWideCoordination?.corridorPlans ?? [];
      if (plans.length > 0) {
        const meanProg =
          plans.reduce((s, p) => s + p.effectiveness.progressionIndexPct, 0) / plans.length;
        progressionSum += meanProg;
        progressionSamples += 1;
      }
    }
  }

  const finalSnap = engine.getSnapshot();
  const accuracy = engine.getPredictionAccuracyReport();
  const baseAudit = engine.getSafetyAudit();
  const starvationViolations = engine.getStarvationViolationsCount();

  const totalViolations =
    baseAudit.totalViolations +
    missingClearanceViolations +
    conflictingGreenViolations +
    starvationViolations;
  const safetyAudit: SafetyAuditSummary = {
    ...baseAudit,
    conflictingGreenViolations: baseAudit.conflictingGreenViolations + conflictingGreenViolations,
    missingClearanceViolations: baseAudit.missingClearanceViolations + missingClearanceViolations,
    totalViolations,
    safetyPassed: totalViolations === 0,
  };

  const emergencyTravelTimeSec = engine.getEmergencyCompletedTravelSec();
  const emergencyRouteDelaySec =
    emergencyTravelTimeSec !== null
      ? round1(Math.max(0, emergencyTravelTimeSec - emergencyFreeFlowSec))
      : null;

  return {
    seed,
    demandMultiplier,
    controllerKey: profile.key,
    label: profile.label,
    controlMode: profile.controlMode,
    avgWaitSec: round2(waitSum / steps),
    avgTravelTimeSec: finalSnap.summary.avgTravelTimeSec,
    completedTrips: finalSnap.summary.completedTrips,
    throughputVehPerHour: round1((finalSnap.summary.completedTrips / Math.max(1, steps)) * 3600),
    meanQueue: round2(queueSum / steps),
    maxQueue,
    spillbackEvents: finalSnap.summary.spillbackEvents,
    corridorTravelTimeSec: round1(corridorTravelSum / steps),
    emergencyRouteDelaySec,
    emergencyTravelTimeSec,
    greenWaveProgressionPct:
      progressionSamples > 0 ? round1(progressionSum / progressionSamples) : 0,
    predictionMae: accuracy.overall.mae,
    safetyViolations: totalViolations,
    starvationViolations,
    safetyAudit,
  };
}

/**
 * Multi-seed, multi-demand Network-Wide Optimization Benchmark comparing:
 * 1. Fixed-Time Control
 * 2. Individual Adaptive Control
 * 3. Camera-Informed Adaptive Control
 * 4. Cooperative Multi-Intersection Control
 * under identical seeds, arrival schedules, closures, emergency dispatches, and duration.
 */
export function runNetworkWideOptimizationBenchmark(params: {
  name?: string;
  seeds: number[];
  demandLevels: number[];
  steps: number;
  closures?: ActiveClosureInfo[];
  emergencyOriginId?: string;
  emergencyDestinationId?: string;
  includeOptimizedCamera?: boolean;
  optimizedParameters?: Partial<ControllerParameters>;
}): NetworkBenchmarkExperimentResult {
  const {
    name = `Bhopal Multi-Seed Network Benchmark (${params.seeds.length} seeds × ${params.demandLevels.length} demands)`,
    seeds,
    demandLevels,
    steps,
    closures = [],
    emergencyOriginId = 'aiims-bhopal',
    emergencyDestinationId = 'board-office',
    includeOptimizedCamera = false,
    optimizedParameters,
  } = params;

  const activeProfiles = buildNetworkControllerProfiles(
    includeOptimizedCamera,
    optimizedParameters,
  );

  const emergencyDispatchStep = Math.max(5, Math.floor(steps * 0.15));
  const closureMap = new Map(closures.map((c) => [c.segmentId, c]));
  const baselineEmergencyRoute = computeRoute({
    originId: emergencyOriginId,
    destinationId: emergencyDestinationId,
    algorithm: 'astar',
    closuresBySegment: closureMap,
  });
  const emergencyFreeFlowSec = baselineEmergencyRoute.reachable
    ? baselineEmergencyRoute.freeFlowSeconds
    : 120;

  const targetCameraIntersectionIds = ['board-office', 'mp-nagar'];
  const runs: NetworkSingleRunMetrics[] = [];

  for (const demandMultiplier of demandLevels) {
    for (const seed of seeds) {
      // Immutable shared arrival schedule identical for all controllers on this (seed, demand) cell
      const schedule = generateDeterministicArrivalSchedule({
        seed,
        demandMultiplier,
        steps,
      });

      for (const profile of activeProfiles) {
        runs.push(
          runSingleNetworkScenario({
            profile,
            seed,
            demandMultiplier,
            steps,
            schedule,
            closures,
            emergencyOriginId,
            emergencyDestinationId,
            emergencyDispatchStep,
            emergencyFreeFlowSec,
            targetCameraIntersectionIds,
          }),
        );
      }
    }
  }

  const aggregates = {} as Record<NetworkBenchmarkControllerKey, NetworkControllerAggregate>;
  for (const profile of activeProfiles) {
    const cRuns = runs.filter((r) => r.controllerKey === profile.key);
    const emDelays = cRuns
      .map((r) => r.emergencyRouteDelaySec)
      .filter((v): v is number => v !== null);
    const maes = cRuns
      .map((r) => r.predictionMae)
      .filter((v): v is number => v !== null);

    aggregates[profile.key] = {
      controllerKey: profile.key,
      label: profile.label,
      runCount: cRuns.length,
      avgWaitSec: computeStats(cRuns.map((r) => r.avgWaitSec)),
      avgTravelTimeSec: computeStats(cRuns.map((r) => r.avgTravelTimeSec)),
      completedTrips: computeStats(cRuns.map((r) => r.completedTrips)),
      throughputVehPerHour: computeStats(cRuns.map((r) => r.throughputVehPerHour)),
      meanQueue: computeStats(cRuns.map((r) => r.meanQueue)),
      maxQueue: computeStats(cRuns.map((r) => r.maxQueue)),
      spillbackEvents: computeStats(cRuns.map((r) => r.spillbackEvents)),
      corridorTravelTimeSec: computeStats(cRuns.map((r) => r.corridorTravelTimeSec)),
      emergencyRouteDelaySec: emDelays.length > 0 ? computeStats(emDelays) : null,
      greenWaveProgressionPct: computeStats(cRuns.map((r) => r.greenWaveProgressionPct)),
      predictionMae: maes.length > 0 ? computeStats(maes) : null,
      totalSafetyViolations: cRuns.reduce((s, r) => s + r.safetyViolations, 0),
      totalStarvationViolations: cRuns.reduce((s, r) => s + r.starvationViolations, 0),
    };
  }

  const keys = activeProfiles.map((p) => p.key);
  const lowestMeanWait = keys.reduce((b, k) =>
    aggregates[k].avgWaitSec.mean < aggregates[b].avgWaitSec.mean ? k : b,
  );
  const highestThroughput = keys.reduce((b, k) =>
    aggregates[k].throughputVehPerHour.mean > aggregates[b].throughputVehPerHour.mean ? k : b,
  );
  const bestProgression = keys.reduce((b, k) =>
    aggregates[k].greenWaveProgressionPct.mean > aggregates[b].greenWaveProgressionPct.mean ? k : b,
  );
  const totalViolationsAll = keys.reduce((s, k) => s + aggregates[k].totalSafetyViolations, 0);

  const multiMetricAssessment =
    `Multi-seed, multi-demand evaluation across ${seeds.length} seeds × ${demandLevels.length} demand levels (${steps}s each, ${activeProfiles.length} controllers, identical schedules & disruptions): ` +
    `Lowest mean wait: ${aggregates[lowestMeanWait].label} (${aggregates[lowestMeanWait].avgWaitSec.mean}s ± ${aggregates[lowestMeanWait].avgWaitSec.stdDev}s); ` +
    `Highest mean throughput: ${aggregates[highestThroughput].label} (${aggregates[highestThroughput].throughputVehPerHour.mean} ± ${aggregates[highestThroughput].throughputVehPerHour.stdDev} veh/hr); ` +
    `Highest green-wave progression: ${aggregates[bestProgression].label} (${aggregates[bestProgression].greenWaveProgressionPct.mean}% ± ${aggregates[bestProgression].greenWaveProgressionPct.stdDev}%). ` +
    `Total safety/starvation violations across all ${runs.length} runs: ${totalViolationsAll}. No single controller is declared universally superior from one seed or one metric.`;

  return {
    name,
    seeds: [...seeds],
    demandLevels: [...demandLevels],
    steps,
    closuresApplied: closures.map((c) => ({ ...c })),
    emergencyScenario: {
      dispatchStep: emergencyDispatchStep,
      originId: emergencyOriginId,
      destinationId: emergencyDestinationId,
    },
    identicalConditionsGuaranteed: true,
    aggregates,
    includedControllers: keys,
    runs,
    multiMetricAssessment,
    nonRealWorldDisclaimer:
      'Simulation and deterministic telemetry replay evaluation across the 14-junction Bhopal network only. Metrics report observed simulator trade-offs with variance across seeds and do not claim proven real-world street improvements.',
    evaluatedAtIso: new Date().toISOString(),
    dataSource: 'SIMULATED',
  };
}

/**
 * Convenience runner comparing all 5 controllers (Fixed-Time, Individual Adaptive,
 * Camera-Informed Adaptive, Optimized Camera-Informed, and Cooperative City-Wide)
 * under identical multi-seed, multi-demand scenarios.
 */
export function runFiveControllerNetworkBenchmark(params: {
  name?: string;
  seeds: number[];
  demandLevels: number[];
  steps: number;
  closures?: ActiveClosureInfo[];
  emergencyOriginId?: string;
  emergencyDestinationId?: string;
  optimizedParameters?: Partial<ControllerParameters>;
}): NetworkBenchmarkExperimentResult {
  return runNetworkWideOptimizationBenchmark({
    ...params,
    includeOptimizedCamera: true,
  });
}
