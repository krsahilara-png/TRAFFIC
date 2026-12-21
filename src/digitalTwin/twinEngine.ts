import { CITY_REGISTRY, createLookupMapsForCity } from '../cities/cityRegistry.ts';
import type { CityLookupMaps } from '../cities/types.ts';
import { buildSignalDecisionExplanation } from '../explainability/decisionExplainer.ts';
import {
  BASELINE_CONFIG_VERSION,
  DEFAULT_CONTROLLER_PARAMETERS,
  hashControllerParameters,
  validateControllerParameters,
} from '../explainability/parameters.ts';
import { computeAccuracyMetrics } from '../explainability/predictionAccuracy.ts';
import type {
  ControllerParameters,
  MatchedPredictionObservation,
  PredictionHorizonSec,
} from '../explainability/types.ts';
import { UrbanFlowSimulationEngine } from '../simulation/trafficEngine.ts';
import type { SimulationSnapshot } from '../types/traffic.ts';
import type {
  CalibrationCandidateEvaluation,
  CalibrationExperimentResult,
  CalibrationMetricSnapshot,
  CorridorTwinComparison,
  DigitalTwinComparisonReport,
  ExternalTrafficObservation,
  HorizonValidationSummary,
  IntersectionTwinComparison,
  ModelDriftIndicator,
  SegmentTwinComparison,
  ShadowModeEvaluationResult,
  ShadowModeRecommendation,
  TwinCalibrationParameters,
} from './types.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export const DEFAULT_TWIN_CALIBRATION_PARAMETERS: TwinCalibrationParameters = {
  demandScaleFactor: 1.0,
  queueSensitivity: 1.0,
  bprCongestionScale: 1.0,
  controllerParameters: { ...DEFAULT_CONTROLLER_PARAMETERS },
};

export function validateTwinCalibrationParameters(
  raw: Partial<TwinCalibrationParameters> | null | undefined,
): { ok: true; value: TwinCalibrationParameters } | { ok: false; error: string } {
  const demandScaleFactor = Number(
    raw?.demandScaleFactor ?? DEFAULT_TWIN_CALIBRATION_PARAMETERS.demandScaleFactor,
  );
  const queueSensitivity = Number(
    raw?.queueSensitivity ?? DEFAULT_TWIN_CALIBRATION_PARAMETERS.queueSensitivity,
  );
  const bprCongestionScale = Number(
    raw?.bprCongestionScale ?? DEFAULT_TWIN_CALIBRATION_PARAMETERS.bprCongestionScale,
  );

  if (!Number.isFinite(demandScaleFactor) || demandScaleFactor < 0.6 || demandScaleFactor > 1.6) {
    return { ok: false, error: 'demandScaleFactor must be within [0.60, 1.60].' };
  }
  if (!Number.isFinite(queueSensitivity) || queueSensitivity < 0.5 || queueSensitivity > 1.5) {
    return { ok: false, error: 'queueSensitivity must be within [0.50, 1.50].' };
  }
  if (!Number.isFinite(bprCongestionScale) || bprCongestionScale < 0.7 || bprCongestionScale > 1.4) {
    return { ok: false, error: 'bprCongestionScale must be within [0.70, 1.40].' };
  }

  const ctrlCheck = validateControllerParameters(raw?.controllerParameters, { strict: true });
  if (!ctrlCheck.valid) {
    return { ok: false, error: ctrlCheck.errors.join(' ') };
  }

  return {
    ok: true,
    value: {
      demandScaleFactor: round2(demandScaleFactor),
      queueSensitivity: round2(queueSensitivity),
      bprCongestionScale: round2(bprCongestionScale),
      controllerParameters: ctrlCheck.parameters,
    },
  };
}

function getSimulatedIntersectionSummary(
  snapshot: SimulationSnapshot,
  intersectionId: string,
  lookup: CityLookupMaps,
) {
  const sig = snapshot.signals[intersectionId];
  const adjacentSegments = lookup.city.segments.filter(
    (s) => s.fromId === intersectionId || s.toId === intersectionId,
  );
  const segMetrics = adjacentSegments
    .map((s) => snapshot.segmentMetrics[s.id])
    .filter((m): m is NonNullable<typeof m> => Boolean(m));

  const vehicleCount = sig
    ? sig.directionalCounts.N + sig.directionalCounts.S + sig.directionalCounts.E + sig.directionalCounts.W
    : 0;
  const queueTotal = sig ? sig.queueByAxis.NS + sig.queueByAxis.EW : 0;
  const meanDensity = segMetrics.length > 0 ? mean(segMetrics.map((m) => m.densityVehPerKm)) : 0;
  const meanSpeed = segMetrics.length > 0 ? mean(segMetrics.map((m) => m.avgSpeedKmh)) : 35;

  return {
    vehicleCount,
    queueTotal,
    meanDensity,
    meanSpeed,
  };
}

/**
 * Compares externally supplied traffic observations against the Digital Twin simulation snapshot
 * at intersection, segment, and corridor granularity, including model drift detection.
 */
export function compareDatasetWithDigitalTwin(params: {
  datasetName: string;
  versionLabel: string;
  sourceAttribution: string;
  observations: ExternalTrafficObservation[];
  snapshot: SimulationSnapshot;
  calibrationParams?: TwinCalibrationParameters;
  cityId?: string;
}): DigitalTwinComparisonReport {
  const {
    datasetName,
    versionLabel,
    sourceAttribution,
    observations,
    snapshot,
    calibrationParams = DEFAULT_TWIN_CALIBRATION_PARAMETERS,
    cityId,
  } = params;
  const city = cityId ? CITY_REGISTRY.requireCity(cityId) : CITY_REGISTRY.getDefaultCity();
  const lookup = CITY_REGISTRY.getLookup(city.cityId) ?? createLookupMapsForCity(city);

  const sortedObs = [...observations].sort((a, b) => a.observedAtMs - b.observedAtMs);
  const queuePairs: MatchedPredictionObservation[] = [];
  const countAbsErrors: number[] = [];
  const densityAbsErrors: number[] = [];
  const speedAbsErrors: number[] = [];
  let uncalibratedSpeedExcluded = 0;

  sortedObs.forEach((obs, idx) => {
    const sim = getSimulatedIntersectionSummary(snapshot, obs.intersectionId, lookup);
    const scaledSimQueue = round2(sim.queueTotal * calibrationParams.queueSensitivity);
    const scaledSimCount = round2(sim.vehicleCount * calibrationParams.demandScaleFactor);
    const scaledSimDensity = round2(sim.meanDensity * calibrationParams.demandScaleFactor);
    const scaledSimSpeed = round2(
      Math.max(5, sim.meanSpeed / calibrationParams.bprCongestionScale),
    );

    const signedErr = round3(scaledSimQueue - obs.queueEstimate);
    const absErr = round3(Math.abs(signedErr));
    const sqErr = round3(signedErr * signedErr);
    const isZero = obs.queueEstimate <= 1e-9;

    queuePairs.push({
      id: `twin-cmp-${idx + 1}`,
      intersectionId: obs.intersectionId,
      approachAxis: obs.approach === 'N' || obs.approach === 'S' ? 'NS' : 'EW',
      horizonSec: 30,
      issuedTick: snapshot.tick,
      targetTick: snapshot.tick,
      issuedAtIso: snapshot.timestampIso,
      targetAtIso: obs.observedAtIso,
      predictedValue: scaledSimQueue,
      metricKind: 'queue_vehicles',
      dataSource: 'SIMULATION',
      confidence: obs.calibrated ? 0.85 : 0.55,
      actualValue: obs.queueEstimate,
      observedTick: idx,
      observedAtIso: obs.observedAtIso,
      signedError: signedErr,
      absError: absErr,
      squaredError: sqErr,
      absPctError: isZero ? null : round3(absErr / obs.queueEstimate),
      isZeroActual: isZero,
    });

    countAbsErrors.push(Math.abs(scaledSimCount - obs.vehicleCount));
    densityAbsErrors.push(Math.abs(scaledSimDensity - obs.densityVehPerKm));

    if (obs.calibrated && obs.avgSpeedKmh !== null) {
      speedAbsErrors.push(Math.abs(scaledSimSpeed - obs.avgSpeedKmh));
    } else {
      uncalibratedSpeedExcluded += 1;
    }
  });

  const queueMetrics = computeAccuracyMetrics(queuePairs, 0, 0);

  // Intersection-level aggregation
  const byIntMap = new Map<string, ExternalTrafficObservation[]>();
  for (const obs of sortedObs) {
    const arr = byIntMap.get(obs.intersectionId) ?? [];
    arr.push(obs);
    byIntMap.set(obs.intersectionId, arr);
  }

  const byIntersection: IntersectionTwinComparison[] = Array.from(byIntMap.entries()).map(
    ([intersectionId, group]) => {
      const node = lookup.intersectionById.get(intersectionId);
      const sim = getSimulatedIntersectionSummary(snapshot, intersectionId, lookup);
      const simQueue = round2(sim.queueTotal * calibrationParams.queueSensitivity);
      const simCount = round2(sim.vehicleCount * calibrationParams.demandScaleFactor);
      const simDensity = round2(sim.meanDensity * calibrationParams.demandScaleFactor);
      const simSpeed = round2(Math.max(5, sim.meanSpeed / calibrationParams.bprCongestionScale));

      const obsCountMean = round2(mean(group.map((g) => g.vehicleCount)));
      const obsQueueMean = round2(mean(group.map((g) => g.queueEstimate)));
      const obsDensityMean = round2(mean(group.map((g) => g.densityVehPerKm)));
      const calibratedSpeeds = group
        .filter((g) => g.calibrated && g.avgSpeedKmh !== null)
        .map((g) => g.avgSpeedKmh as number);
      const obsSpeedMean = calibratedSpeeds.length > 0 ? round2(mean(calibratedSpeeds)) : null;

      const qAbs = group.map((g) => Math.abs(simQueue - g.queueEstimate));
      const qSq = group.map((g) => Math.pow(simQueue - g.queueEstimate, 2));

      return {
        intersectionId,
        intersectionName: node?.name ?? intersectionId,
        corridorName: node?.corridor ?? 'Unknown',
        sampleCount: group.length,
        calibratedSampleCount: calibratedSpeeds.length,
        observedVehicleCountMean: obsCountMean,
        simulatedVehicleCount: simCount,
        vehicleCountDelta: round2(simCount - obsCountMean),
        observedQueueMean: obsQueueMean,
        simulatedQueue: simQueue,
        queueDelta: round2(simQueue - obsQueueMean),
        observedDensityMean: obsDensityMean,
        simulatedDensity: simDensity,
        densityDelta: round2(simDensity - obsDensityMean),
        observedSpeedMeanKmh: obsSpeedMean,
        simulatedSpeedKmh: simSpeed,
        speedDeltaKmh: obsSpeedMean !== null ? round2(simSpeed - obsSpeedMean) : null,
        maeQueue: round3(mean(qAbs)),
        rmseQueue: round3(Math.sqrt(mean(qSq))),
        dataProvenanceObserved: 'IMPORTED_DATASET',
        dataProvenanceSimulated: 'SIMULATED',
      };
    },
  );

  // Segment-level comparison
  const bySegMap = new Map<string, ExternalTrafficObservation[]>();
  for (const obs of sortedObs) {
    if (!obs.segmentId) continue;
    const arr = bySegMap.get(obs.segmentId) ?? [];
    arr.push(obs);
    bySegMap.set(obs.segmentId, arr);
  }
  const bySegment: SegmentTwinComparison[] = Array.from(bySegMap.entries()).map(
    ([segmentId, group]) => {
      const seg = lookup.segmentById.get(segmentId);
      const sm = snapshot.segmentMetrics[segmentId];
      const simDensity = round2((sm?.densityVehPerKm ?? 0) * calibrationParams.demandScaleFactor);
      const simSpeed = round2(
        Math.max(5, (sm?.avgSpeedKmh ?? 35) / calibrationParams.bprCongestionScale),
      );
      const simCount = round2((sm?.vehicleCount ?? 0) * calibrationParams.demandScaleFactor);
      const calSpeeds = group
        .filter((g) => g.calibrated && g.avgSpeedKmh !== null)
        .map((g) => g.avgSpeedKmh as number);

      return {
        segmentId,
        segmentName: seg?.name ?? segmentId,
        sampleCount: group.length,
        observedDensityMean: round2(mean(group.map((g) => g.densityVehPerKm))),
        simulatedDensity: simDensity,
        densityDelta: round2(simDensity - mean(group.map((g) => g.densityVehPerKm))),
        observedSpeedMeanKmh: calSpeeds.length > 0 ? round2(mean(calSpeeds)) : null,
        simulatedSpeedKmh: simSpeed,
        observedVehicleCountMean: round2(mean(group.map((g) => g.vehicleCount))),
        simulatedVehicleCount: simCount,
      };
    },
  );

  // Corridor-level comparison
  const byCorridor: CorridorTwinComparison[] = lookup.city.corridors.map((corridor) => {
    const corrObs = sortedObs.filter(
      (o) => o.corridorId === corridor.id || corridor.intersectionIds.includes(o.intersectionId),
    );
    const simDensities = corridor.segmentIds.map(
      (id) => (snapshot.segmentMetrics[id]?.densityVehPerKm ?? 0) * calibrationParams.demandScaleFactor,
    );
    const simQueues = corridor.intersectionIds.map(
      (id) =>
        ((snapshot.signals[id]?.queueByAxis.NS ?? 0) +
          (snapshot.signals[id]?.queueByAxis.EW ?? 0)) *
        calibrationParams.queueSensitivity,
    );
    const simVehicles = corridor.segmentIds.reduce(
      (sum, id) =>
        sum + (snapshot.segmentMetrics[id]?.vehicleCount ?? 0) * calibrationParams.demandScaleFactor,
      0,
    );
    const simTravelSec = corridor.segmentIds.reduce((sum, id) => {
      const seg = lookup.segmentById.get(id);
      const spd = Math.max(
        6,
        (snapshot.segmentMetrics[id]?.avgSpeedKmh ?? seg?.speedLimitKmh ?? 35) /
          calibrationParams.bprCongestionScale,
      );
      return sum + (seg ? seg.lengthMeters / (spd / 3.6) : 0);
    }, 0);

    const calSpeeds = corrObs
      .filter((o) => o.calibrated && o.avgSpeedKmh !== null && o.avgSpeedKmh > 0)
      .map((o) => o.avgSpeedKmh as number);
    const obsTravelSec =
      calSpeeds.length > 0
        ? round2(corridor.totalLengthMeters / (mean(calSpeeds) / 3.6))
        : null;

    return {
      corridorId: corridor.id,
      corridorName: corridor.name,
      sampleCount: corrObs.length,
      observedMeanDensity: round2(mean(corrObs.map((o) => o.densityVehPerKm))),
      simulatedMeanDensity: round2(mean(simDensities)),
      observedMeanQueue: round2(mean(corrObs.map((o) => o.queueEstimate))),
      simulatedMeanQueue: round2(mean(simQueues)),
      observedTotalVehiclesMean: round2(
        corrObs.length > 0 ? mean(corrObs.map((o) => o.vehicleCount)) * corridor.intersectionIds.length : 0,
      ),
      simulatedTotalVehicles: round2(simVehicles),
      observedEstimatedTravelSec: obsTravelSec,
      simulatedTravelSec: round2(simTravelSec),
      travelTimeDeltaSec: obsTravelSec !== null ? round2(simTravelSec - obsTravelSec) : null,
    };
  });

  // Model drift indicator (early window vs recent window)
  let driftIndicator: ModelDriftIndicator;
  if (queuePairs.length < 4) {
    driftIndicator = {
      driftStatus: 'insufficient_data',
      earlyWindowMae: queueMetrics.mae,
      recentWindowMae: null,
      maeDelta: null,
      biasTrend: queueMetrics.biasDirection,
      summary: 'Need at least 4 timestamped observations to compare early vs recent error windows.',
      flaggedIntersectionIds: [],
    };
  } else {
    const mid = Math.floor(queuePairs.length / 2);
    const earlyMae = round3(mean(queuePairs.slice(0, mid).map((p) => p.absError)));
    const recentMae = round3(mean(queuePairs.slice(mid).map((p) => p.absError)));
    const maeDelta = round3(recentMae - earlyMae);
    const flagged = byIntersection
      .filter((i) => i.maeQueue >= 4.0)
      .map((i) => i.intersectionId);

    const driftStatus: ModelDriftIndicator['driftStatus'] =
      maeDelta >= 2.0 || recentMae >= 6.0
        ? 'drift_detected'
        : maeDelta >= 0.75 || flagged.length > 0
          ? 'watch'
          : 'stable';

    driftIndicator = {
      driftStatus,
      earlyWindowMae: earlyMae,
      recentWindowMae: recentMae,
      maeDelta,
      biasTrend: queueMetrics.biasDirection,
      summary:
        driftStatus === 'drift_detected'
          ? `Model drift detected: recent window queue MAE (${recentMae}) exceeded early window (${earlyMae}) by ${maeDelta > 0 ? `+${maeDelta}` : maeDelta}. Calibration recommended.`
          : driftStatus === 'watch'
            ? `Watch status: minor accuracy shift (${earlyMae} -> ${recentMae} MAE) or elevated error at ${flagged.length} junction(s).`
            : `Model aligned cleanly within tolerance (early MAE ${earlyMae}, recent MAE ${recentMae}).`,
      flaggedIntersectionIds: flagged,
    };
  }

  // Horizon prediction validation derived from live tracker + matched pairs
  const horizons: PredictionHorizonSec[] = [15, 30, 60];
  const reportFromEngine = snapshot.explainableAi?.predictionAccuracy;
  const horizonValidation: HorizonValidationSummary[] = horizons.map((horizonSec) => {
    const matchedHorizon = reportFromEngine?.byHorizon.find((h) => h.horizonSec === horizonSec);
    const metrics =
      matchedHorizon && matchedHorizon.metrics.matchedSamples > 0
        ? matchedHorizon.metrics
        : horizonSec === 30
          ? queueMetrics
          : computeAccuracyMetrics([], 0, 0);
    const degrading =
      metrics.mae !== null &&
      ((horizonSec === 60 && metrics.mae > 5.0) || Math.abs(metrics.bias ?? 0) > 2.5);
    const confidenceLabel: 'high' | 'moderate' | 'low' =
      metrics.matchedSamples === 0
        ? 'low'
        : (metrics.mae ?? 99) <= 2.5
          ? 'high'
          : (metrics.mae ?? 99) <= 5.0
            ? 'moderate'
            : 'low';
    return { horizonSec, metrics, degrading, confidenceLabel };
  });

  return {
    datasetName,
    versionLabel,
    sourceAttribution,
    comparedAtIso: new Date().toISOString(),
    overallMetrics: {
      queueMetrics,
      vehicleCountMae: countAbsErrors.length > 0 ? round3(mean(countAbsErrors)) : null,
      densityMae: densityAbsErrors.length > 0 ? round3(mean(densityAbsErrors)) : null,
      calibratedSpeedMaeKmh: speedAbsErrors.length > 0 ? round3(mean(speedAbsErrors)) : null,
      uncalibratedObservationsExcludedFromSpeed: uncalibratedSpeedExcluded,
    },
    horizonValidation,
    driftIndicator,
    byIntersection,
    bySegment,
    byCorridor,
    provenanceNotice:
      'Observed values originate strictly from IMPORTED_DATASET records; simulated baselines come from UrbanFlow SIMULATED state. Live municipal sensors are UNCONFIGURED_LIVE_FEED.',
  };
}

function evaluateTwinCandidate(params: {
  observations: ExternalTrafficObservation[];
  seed: number;
  steps: number;
  twinParams: TwinCalibrationParameters;
}): CalibrationMetricSnapshot {
  const engine = new UrbanFlowSimulationEngine(
    params.seed,
    'coordinated',
    undefined,
    undefined,
    undefined,
    params.twinParams.controllerParameters,
    'twin-cal',
    true,
  );
  engine.demandMultiplier = params.twinParams.demandScaleFactor;
  engine.step(params.steps);
  const snap = engine.getSnapshot();
  const cmp = compareDatasetWithDigitalTwin({
    datasetName: 'Calibration Eval',
    versionLabel: 'cal',
    sourceAttribution: 'calibration',
    observations: params.observations,
    snapshot: snap,
    calibrationParams: params.twinParams,
  });
  const audit = engine.getSafetyAudit();

  return {
    queueMae: cmp.overallMetrics.queueMetrics.mae ?? 0,
    queueRmse: cmp.overallMetrics.queueMetrics.rmse ?? 0,
    vehicleCountMae: cmp.overallMetrics.vehicleCountMae ?? 0,
    densityMae: cmp.overallMetrics.densityMae ?? 0,
    avgWaitSec: snap.summary.avgWaitSec,
    avgTravelTimeSec: snap.summary.avgTravelTimeSec,
    throughputVehicles: snap.summary.completedTrips,
    safetyViolations: audit.totalViolations,
  };
}

/**
 * Runs a deterministic, safety-bounded Digital Twin calibration experiment comparing
 * baseline parameters against bounded calibration candidates while preserving all signal safety bounds.
 */
export function runBoundedDigitalTwinCalibration(input: {
  name?: string;
  datasetName: string;
  observations: ExternalTrafficObservation[];
  baselineParameters?: Partial<TwinCalibrationParameters>;
  baselineConfigVersion?: string;
  seed?: number;
  steps?: number;
}): CalibrationExperimentResult {
  const seed = input.seed ?? 202609;
  const steps = Math.max(20, Math.min(180, input.steps ?? 60));
  const baseChecked = validateTwinCalibrationParameters(input.baselineParameters);
  const baselineParameters = baseChecked.ok
    ? baseChecked.value
    : DEFAULT_TWIN_CALIBRATION_PARAMETERS;
  const baselineVersion = input.baselineConfigVersion?.trim() || BASELINE_CONFIG_VERSION;

  const candidateSpecs: Array<{ id: string; label: string; params: TwinCalibrationParameters }> = [
    {
      id: 'twin-baseline',
      label: 'Baseline Uncalibrated Twin',
      params: baselineParameters,
    },
    {
      id: 'twin-demand-115',
      label: 'Demand +15% & Queue Gain 1.1x',
      params: {
        demandScaleFactor: 1.15,
        queueSensitivity: 1.1,
        bprCongestionScale: 1.05,
        controllerParameters: {
          ...baselineParameters.controllerParameters,
          queuePressureWeight: 1.2,
          arrivalPressureWeight: 0.9,
        },
      },
    },
    {
      id: 'twin-demand-085',
      label: 'Off-Peak Demand 0.85x & Queue 0.9x',
      params: {
        demandScaleFactor: 0.85,
        queueSensitivity: 0.9,
        bprCongestionScale: 0.95,
        controllerParameters: {
          ...baselineParameters.controllerParameters,
          queuePressureWeight: 0.9,
          downstreamCapacityWeight: 0.7,
        },
      },
    },
    {
      id: 'twin-peak-congestion',
      label: 'Peak Corridor Calibration (1.3x / BPR 1.2x)',
      params: {
        demandScaleFactor: 1.3,
        queueSensitivity: 1.25,
        bprCongestionScale: 1.2,
        controllerParameters: {
          ...baselineParameters.controllerParameters,
          queuePressureWeight: 1.3,
          downstreamCapacityWeight: 1.0,
          congestionPenaltyWeight: 0.75,
        },
      },
    },
    {
      id: 'twin-balanced-bpr',
      label: 'Balanced Arrival + BPR 1.1x',
      params: {
        demandScaleFactor: 1.05,
        queueSensitivity: 1.15,
        bprCongestionScale: 1.1,
        controllerParameters: {
          ...baselineParameters.controllerParameters,
          predictionHorizonSec: 45,
          arrivalPressureWeight: 1.1,
          queuePressureWeight: 1.15,
        },
      },
    },
  ];

  const baselineMetrics = evaluateTwinCandidate({
    observations: input.observations,
    seed,
    steps,
    twinParams: baselineParameters,
  });

  const candidates: CalibrationCandidateEvaluation[] = candidateSpecs.map((spec) => {
    const validated = validateTwinCalibrationParameters(spec.params);
    const safeParams = validated.ok ? validated.value : baselineParameters;
    const metrics = evaluateTwinCandidate({
      observations: input.observations,
      seed,
      steps,
      twinParams: safeParams,
    });
    const baseLoss = baselineMetrics.queueMae + baselineMetrics.densityMae * 0.1;
    const candLoss = metrics.queueMae + metrics.densityMae * 0.1;
    const improvement =
      baseLoss > 0 ? round2(((baseLoss - candLoss) / baseLoss) * 100) : 0;
    return {
      candidateId: spec.id,
      label: spec.label,
      parameters: safeParams,
      metrics,
      improvementOverBaselinePct: improvement,
    };
  });

  const safeCandidates = candidates.filter((c) => c.metrics.safetyViolations === 0);
  const best = [...safeCandidates].sort(
    (a, b) =>
      a.metrics.queueMae +
      a.metrics.densityMae * 0.1 -
      (b.metrics.queueMae + b.metrics.densityMae * 0.1),
  )[0] ?? candidates[0];

  const totalSafetyViolations = candidates.reduce((s, c) => s + c.metrics.safetyViolations, 0);
  const configVersion = `twin-${hashControllerParameters(best.parameters.controllerParameters).replace('cfg-', '')}`;
  const driftDetected = baselineMetrics.queueMae >= 6.0;

  return {
    name: input.name?.trim() || `Twin Calibration (${input.datasetName})`,
    datasetName: input.datasetName,
    configVersion,
    baselineConfigVersion: baselineVersion,
    seed,
    steps,
    baselineParameters,
    calibratedParameters: best.parameters,
    baselineMetrics,
    calibratedMetrics: best.metrics,
    candidates,
    driftDetected,
    safetyViolations: totalSafetyViolations,
    immutableSafetyConfirmed: totalSafetyViolations === 0,
    assessment:
      `Evaluated ${candidates.length} bounded calibration configurations on ${input.observations.length} imported observations ` +
      `(seed=${seed}, steps=${steps}). Best candidate "${best.label}" achieved queue MAE ${best.metrics.queueMae} ` +
      `(vs baseline ${baselineMetrics.queueMae}; ${best.improvementOverBaselinePct > 0 ? '+' : ''}${best.improvementOverBaselinePct}% error reduction) ` +
      `with ${totalSafetyViolations} safety violations. Immutable 15s–55s green, 3s yellow, 2s all-red, and >=80% spillback constraints preserved.`,
    evaluatedAtIso: new Date().toISOString(),
    dataProvenance: 'CALIBRATED_MODEL',
  };
}

/**
 * Processes external observations strictly in non-actuating Shadow Mode.
 * Computes what UrbanFlow's signal intelligence recommends without controlling any physical street controller.
 */
export function evaluateShadowModeDecisions(params: {
  datasetName: string;
  observations: ExternalTrafficObservation[];
  snapshot: SimulationSnapshot;
  cityId?: string;
}): ShadowModeEvaluationResult {
  const { datasetName, observations, snapshot, cityId } = params;
  const city = cityId ? CITY_REGISTRY.requireCity(cityId) : CITY_REGISTRY.getDefaultCity();
  const lookup = CITY_REGISTRY.getLookup(city.cityId) ?? createLookupMapsForCity(city);
  const recommendations: ShadowModeRecommendation[] = [];

  for (const obs of observations.slice(0, 50)) {
    const node = lookup.intersectionById.get(obs.intersectionId);
    const sig = snapshot.signals[obs.intersectionId];
    const axis: 'NS' | 'EW' = obs.approach === 'N' || obs.approach === 'S' ? 'NS' : 'EW';
    const simQueue = sig ? sig.queueByAxis.NS + sig.queueByAxis.EW : 0;

    // Derive recommended safe green duration inside [15s, 55s] from observed queue & density
    const downstreamRiskHigh = obs.densityVehPerKm >= 75;
    const rawTarget = Math.round(18 + obs.queueEstimate * 1.45 + obs.densityVehPerKm * 0.12);
    const recommendedGreenSec = downstreamRiskHigh
      ? 15
      : Math.max(15, Math.min(55, rawTarget));

    const constraints: string[] = [
      'SHADOW_MODE_NON_ACTUATING',
      'PEDESTRIAN_MIN_15S_ENFORCED',
      'MAX_GREEN_55S_ENFORCED',
      'YELLOW_3S_ALL_RED_2S_LOCKED',
    ];
    if (downstreamRiskHigh) {
      constraints.push('DOWNSTREAM_HIGH_DENSITY_SPILLBACK_GUARD');
    }

    const explanation = buildSignalDecisionExplanation({
      intersectionId: obs.intersectionId,
      intersectionName: node?.name ?? obs.intersectionId,
      approachAxis: axis,
      signalPhase: 'GREEN',
      controlMode: 'adaptive',
      activeSource: 'SIMULATION',
      tick: snapshot.tick,
      recordedAtIso: obs.observedAtIso,
      configVersion: 'shadow-eval',
      queueOnSelectedAxis: Math.round(obs.queueEstimate),
      queueOnOpposingAxis: sig ? (axis === 'NS' ? sig.queueByAxis.EW : sig.queueByAxis.NS) : 0,
      estimatedQueuePressure: obs.queueEstimate,
      currentArrivalRateVehPerMin: Math.round(obs.vehicleCount * 1.2),
      predictedArrivalsInHorizon: Math.round(obs.vehicleCount * 0.6),
      downstreamOccupancyPct: Math.min(100, Math.round(obs.densityVehPerKm)),
      cameraConfidence: obs.calibrated ? 0.82 : 0.52,
      telemetryFreshnessSec: 0,
      telemetryStatus: 'IMPORTED_DATASET',
      activeParameters: DEFAULT_CONTROLLER_PARAMETERS,
      baseGreenSec: 25,
      queuePressureAdjustmentSec: recommendedGreenSec - 25,
      arrivalPressureAdjustmentSec: 0,
      downstreamCapacityAdjustmentSec: downstreamRiskHigh ? -10 : 0,
      congestionAdjustmentSec: 0,
      coordinationAdjustmentSec: 0,
      unclampedTargetSec: rawTarget,
      selectedGreenSec: recommendedGreenSec,
      minGreenFloorSec: 15,
      maxGreenCeilingSec: 55,
      constraintsApplied: constraints,
      fixedBaselineSec: 30,
      spillbackGated: downstreamRiskHigh,
      reasonText: `Shadow recommendation for ${node?.name ?? obs.intersectionId}`,
    });

    const recommendedAction = downstreamRiskHigh
      ? `Hold ${axis} green at 15s floor (spillback protection at ${obs.densityVehPerKm} veh/km)`
      : obs.queueEstimate >= 12
        ? `Extend ${axis} green to ${recommendedGreenSec}s for elevated observed queue (${obs.queueEstimate})`
        : `Maintain balanced ${axis} green at ${recommendedGreenSec}s`;

    const expectedOutcome = downstreamRiskHigh
      ? 'Prevents downstream queue spillback into adjacent junction; preserves 15s pedestrian minimum.'
      : `Clears ~${Math.min(Math.round(obs.queueEstimate), Math.round(recommendedGreenSec * 0.45))} queued vehicles on ${axis} approach within 1 signal cycle.`;

    const corridor = obs.corridorId ? lookup.corridorById.get(obs.corridorId) : null;
    const agreesWithObservedNeeds =
      (obs.queueEstimate >= 12 && recommendedGreenSec >= 32) ||
      (downstreamRiskHigh && recommendedGreenSec === 15) ||
      (obs.queueEstimate < 12 && !downstreamRiskHigh && recommendedGreenSec <= 40);

    recommendations.push({
      intersectionId: obs.intersectionId,
      intersectionName: node?.name ?? obs.intersectionId,
      corridorId: corridor?.id ?? obs.corridorId,
      observedAtIso: obs.observedAtIso,
      observedSource: 'IMPORTED_DATASET',
      physicalSignalControlBlocked: true,
      controlModeLabel: 'SHADOW_MODE_ONLY',
      recommendedAction,
      recommendedAxis: axis,
      recommendedGreenSec,
      reason: explanation.summary,
      expectedOutcome,
      confidence: obs.calibrated ? 0.84 : 0.61,
      observedVehicleCount: obs.vehicleCount,
      observedQueueEstimate: obs.queueEstimate,
      simulatedQueueEstimate: simQueue,
      agreesWithObservedNeeds,
      safetyConstraintsChecked: constraints,
    });
  }

  const agreed = recommendations.filter((r) => r.agreesWithObservedNeeds).length;
  const agreementRatePct =
    recommendations.length > 0 ? round2((agreed / recommendations.length) * 100) : 0;

  return {
    datasetName,
    evaluatedAtIso: new Date().toISOString(),
    physicalSignalControlBlocked: true,
    liveMunicipalFeedStatus: 'UNCONFIGURED_LIVE_FEED',
    totalEvaluated: recommendations.length,
    agreementRatePct,
    recommendations,
  };
}
