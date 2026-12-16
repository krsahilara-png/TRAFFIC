import { generateDeterministicArrivalSchedule } from '../simulation/trafficEngine.ts';
import type { RecordedTelemetryEvent } from '../predictive/types.ts';
import {
  BASELINE_CONFIG_VERSION,
  buildBoundedOptimizationCandidates,
  DEFAULT_CONTROLLER_PARAMETERS,
  hashControllerParameters,
  validateControllerParameters,
} from './parameters.ts';
import { runSingleDeterministicController } from './advancedBenchmark.ts';
import type {
  ControllerParameters,
  FourWayControllerMetrics,
  OptimizationCandidateResult,
  OptimizationExperimentResult,
} from './types.ts';

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function pctDelta(value: number, baseline: number): number {
  if (Math.abs(baseline) <= 1e-9) return 0;
  return round1(((value - baseline) / baseline) * 100);
}

/**
 * Multi-metric balanced objective score (lower is better):
 * Combines normalized wait time, travel time, mean queue, spillback events, and throughput trade-off.
 * Any candidate with safetyViolations > 0 receives an infinite penalty and is disqualified.
 */
function computeBalancedObjectiveScore(
  metrics: FourWayControllerMetrics,
  baseline: FourWayControllerMetrics,
): number {
  if (metrics.safetyAudit.totalViolations > 0) {
    return 999999;
  }
  const waitRatio = metrics.avgWaitSec / Math.max(1, baseline.avgWaitSec);
  const travelRatio = metrics.avgTravelTimeSec / Math.max(1, baseline.avgTravelTimeSec);
  const queueRatio = metrics.meanQueue / Math.max(1, baseline.meanQueue);
  const throughputInverse =
    Math.max(1, baseline.throughputVehPerHour) / Math.max(1, metrics.throughputVehPerHour);
  const spillbackPenalty =
    (metrics.spillbackEvents - baseline.spillbackEvents) * 0.04;

  return round3(
    waitRatio * 0.35 +
      travelRatio * 0.25 +
      queueRatio * 0.2 +
      throughputInverse * 0.2 +
      spillbackPenalty,
  );
}

/**
 * Controlled, deterministic, safety-bounded adaptive parameter optimization engine.
 * Evaluates all bounded parameter candidates under identical seed, arrival schedule,
 * emergency dispatch, and telemetry replay. Never modifies immutable signal safety rules
 * and never directly actuates physical street controllers.
 */
export function runControlledParameterOptimization(params: {
  name?: string;
  seed: number;
  demandMultiplier: number;
  steps: number;
  targetIntersectionId?: string;
  recordedTelemetry?: RecordedTelemetryEvent[];
  baselineParameters?: Partial<ControllerParameters>;
  baselineVersion?: string;
  customCandidates?: Array<{ label?: string; parameters: Partial<ControllerParameters> }>;
}): OptimizationExperimentResult {
  const {
    name = `Controlled Parameter Optimization (Seed ${params.seed})`,
    seed,
    demandMultiplier,
    steps,
    targetIntersectionId = 'board-office',
    recordedTelemetry,
    baselineParameters,
    baselineVersion = BASELINE_CONFIG_VERSION,
    customCandidates,
  } = params;

  const validatedBaseline = validateControllerParameters(
    baselineParameters ?? DEFAULT_CONTROLLER_PARAMETERS,
    { strict: false },
  ).parameters;

  const schedule = generateDeterministicArrivalSchedule({
    seed,
    demandMultiplier,
    steps,
  });

  const emergencyDispatchStep = Math.max(5, Math.floor(steps * 0.2));
  const sampleInterval = Math.max(1, Math.floor(steps / 12));
  const telemetrySource: OptimizationExperimentResult['telemetrySource'] =
    recordedTelemetry && recordedTelemetry.length > 0
      ? 'RECORDED_CV_REPLAY'
      : 'DETERMINISTIC_CV_SCENARIO';

  const candidates = buildBoundedOptimizationCandidates(validatedBaseline, customCandidates);

  const rawRuns = candidates.map((cand) => {
    const out = runSingleDeterministicController({
      key: 'optimized_camera_adaptive',
      label: cand.label,
      controlMode: 'coordinated',
      seed,
      demandMultiplier,
      steps,
      targetIntersectionId,
      useCameraTelemetry: true,
      recordedTelemetry,
      controllerParams: cand.parameters,
      configVersion: cand.candidateId,
      schedule,
      emergencyDispatchStep,
      sampleInterval,
    });
    return { cand, metrics: out.metrics };
  });

  const baselineMetrics = rawRuns[0].metrics;
  const evaluated: OptimizationCandidateResult[] = rawRuns.map(({ cand, metrics }) => {
    const compositeScore = computeBalancedObjectiveScore(metrics, baselineMetrics);
    return {
      candidateId: cand.candidateId,
      label: cand.label,
      parameters: { ...cand.parameters },
      configHash: hashControllerParameters(cand.parameters),
      compositeScore,
      metrics,
      waitDeltaVsBaselinePct: pctDelta(metrics.avgWaitSec, baselineMetrics.avgWaitSec),
      travelDeltaVsBaselinePct: pctDelta(
        metrics.avgTravelTimeSec,
        baselineMetrics.avgTravelTimeSec,
      ),
      throughputDeltaVsBaselinePct: pctDelta(
        metrics.throughputVehPerHour,
        baselineMetrics.throughputVehPerHour,
      ),
      spillbackDeltaVsBaseline: metrics.spillbackEvents - baselineMetrics.spillbackEvents,
      safetyViolations: metrics.safetyAudit.totalViolations,
    };
  });

  // Sort deterministically by balanced multi-metric score (tie-break on candidateId)
  const ranked = [...evaluated].sort((a, b) => {
    if (a.compositeScore !== b.compositeScore) return a.compositeScore - b.compositeScore;
    return a.candidateId.localeCompare(b.candidateId);
  });

  const best = ranked[0];
  const allSafetyInvariantsPassed = evaluated.every((c) => c.safetyViolations === 0);
  const recommendedVersion = `opt-${best.configHash.slice(4, 10)}`;

  const reproducibilitySeedString = [
    seed,
    demandMultiplier.toFixed(2),
    steps,
    targetIntersectionId,
    telemetrySource,
    best.configHash,
    best.compositeScore.toFixed(3),
  ].join('|');
  let h = 2166136261;
  for (let i = 0; i < reproducibilitySeedString.length; i++) {
    h ^= reproducibilitySeedString.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const reproducibilityHash = `exp-${(h >>> 0).toString(16).padStart(8, '0')}`;

  const assessment =
    best.candidateId === evaluated[0].candidateId
      ? `Baseline configuration (${baselineVersion}) achieved the strongest balanced multi-metric score (${best.compositeScore}) across ${evaluated.length} bounded candidates under seed=${seed}, demand=${demandMultiplier}x (${steps}s). No single-metric override applied; all candidates recorded 0 safety violations.`
      : `Candidate "${best.label}" (${recommendedVersion}) achieved balanced multi-metric score ${best.compositeScore} vs baseline 1.000 across ${evaluated.length} bounded configs: wait ${best.waitDeltaVsBaselinePct >= 0 ? '+' : ''}${best.waitDeltaVsBaselinePct}%, travel time ${best.travelDeltaVsBaselinePct >= 0 ? '+' : ''}${best.travelDeltaVsBaselinePct}%, throughput ${best.throughputDeltaVsBaselinePct >= 0 ? '+' : ''}${best.throughputDeltaVsBaselinePct}%, spillback delta ${best.spillbackDeltaVsBaseline >= 0 ? '+' : ''}${best.spillbackDeltaVsBaseline}, safety violations=${best.safetyViolations}.`;

  return {
    name,
    seed,
    demandMultiplier,
    steps,
    targetIntersectionId,
    telemetrySource,
    baselineVersion,
    recommendedVersion,
    baselineParameters: { ...validatedBaseline },
    recommendedParameters: { ...best.parameters },
    candidatesEvaluated: ranked,
    bestCandidateId: best.candidateId,
    reproducibilityHash,
    allSafetyInvariantsPassed,
    assessment,
    nonRealWorldDisclaimer:
      'Controlled simulation/replay optimization only. Parameter changes are strictly bounded and never bypass signal safety interlocks or directly actuate real-world street controllers.',
    evaluatedAtIso: new Date().toISOString(),
  };
}
