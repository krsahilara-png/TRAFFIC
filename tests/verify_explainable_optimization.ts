import assert from 'node:assert/strict';
import 'dotenv/config';

import {
  DEFAULT_CONTROLLER_PARAMETERS,
  validateControllerParameters,
} from '../src/explainability/parameters.ts';
import { PredictionAccuracyTracker } from '../src/explainability/predictionAccuracy.ts';
import { analyzeIntersectionCongestionRootCauses } from '../src/explainability/rootCauseAnalyzer.ts';
import { runControlledParameterOptimization } from '../src/explainability/optimizer.ts';
import { runFourWayTrafficBenchmark } from '../src/explainability/advancedBenchmark.ts';
import {
  computeNextPhaseDuration,
  MAX_GREEN_SECONDS,
  MIN_GREEN_SECONDS,
} from '../src/simulation/algorithms.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import {
  activateOrRollbackParameterConfig,
  createOptimizationExperiment,
  createParameterConfig,
  createPredictionEvaluation,
  createSignalDecisionExplanation,
  deleteOptimizationExperiment,
  deleteParameterConfig,
  deletePredictionEvaluation,
  deleteSignalDecisionExplanation,
  getOrCreateUser,
  listOptimizationExperiments,
  listParameterConfigs,
  listPredictionEvaluations,
  listSignalDecisionExplanations,
} from '../src/db/queries.ts';
import { db } from '../src/db/index.ts';
import { users } from '../src/db/schema.ts';
import { eq } from 'drizzle-orm';

const BASE_URL = 'http://127.0.0.1:3000';
const EPOCH_MS = Date.UTC(2026, 3, 15, 10, 0, 0);

async function runTest(name: string, fn: () => Promise<void> | void): Promise<boolean> {
  try {
    await fn();
    console.log(`PASS | ${name}`);
    return true;
  } catch (err) {
    console.error(`FAIL | ${name}:`, err instanceof Error ? err.message : err);
    return false;
  }
}

async function main() {
  const results: boolean[] = [];

  // 1. Prediction Accuracy Metrics & Zero-Value MAPE Handling
  results.push(
    await runTest('1. Prediction accuracy math (MAE, RMSE, zero-safe MAPE, Bias)', () => {
      const tracker = new PredictionAccuracyTracker(0);
      // Record 3 predictions at tick 0 targeting tick 15
      tracker.recordPrediction({
        intersectionId: 'board-office',
        approachAxis: 'NS',
        horizonSec: 15,
        issuedTick: 0,
        issuedAtMs: EPOCH_MS,
        predictedValue: 10,
        metricKind: 'queue_vehicles',
        dataSource: 'REAL_CV_INFERENCE',
        confidence: 0.85,
      });
      tracker.recordPrediction({
        intersectionId: 'board-office',
        approachAxis: 'EW',
        horizonSec: 15,
        issuedTick: 0,
        issuedAtMs: EPOCH_MS,
        predictedValue: 4,
        metricKind: 'queue_vehicles',
        dataSource: 'REAL_CV_INFERENCE',
        confidence: 0.82,
      });
      tracker.recordPrediction({
        intersectionId: 'mp-nagar',
        approachAxis: 'NS',
        horizonSec: 15,
        issuedTick: 0,
        issuedAtMs: EPOCH_MS,
        predictedValue: 2,
        metricKind: 'queue_vehicles',
        dataSource: 'SIMULATION',
        confidence: null,
      });

      // Before target tick -> must refuse to fabricate accuracy
      const premature = tracker.getReport(EPOCH_MS + 5000);
      assert.equal(premature.overall.matchedSamples, 0);
      assert.equal(premature.overall.mae, null);
      assert.equal(premature.overall.rmse, null);
      assert.equal(premature.overall.mapePct, null);

      // Observe actuals at tick 15:
      // board-office NS: pred=10, actual=8 -> err=+2, abs=2, sq=4, pct=0.25
      // board-office EW: pred=4, actual=6  -> err=-2, abs=2, sq=4, pct=0.333
      // mp-nagar NS:     pred=2, actual=0  -> err=+2, abs=2, sq=4, zero-actual excluded from MAPE!
      tracker.observeActual({
        intersectionId: 'board-office',
        approachAxis: 'NS',
        observedTick: 15,
        observedAtMs: EPOCH_MS + 15000,
        actualValue: 8,
        metricKind: 'queue_vehicles',
      });
      tracker.observeActual({
        intersectionId: 'board-office',
        approachAxis: 'EW',
        observedTick: 15,
        observedAtMs: EPOCH_MS + 15000,
        actualValue: 6,
        metricKind: 'queue_vehicles',
      });
      tracker.observeActual({
        intersectionId: 'mp-nagar',
        approachAxis: 'NS',
        observedTick: 15,
        observedAtMs: EPOCH_MS + 15000,
        actualValue: 0,
        metricKind: 'queue_vehicles',
      });

      const report = tracker.getReport(EPOCH_MS + 15000);
      assert.equal(report.overall.matchedSamples, 3);
      assert.equal(report.overall.mae, 2);
      assert.equal(report.overall.rmse, 2);
      assert.equal(report.overall.excludedZeroActuals, 1);
      assert.equal(report.overall.mapeSampleCount, 2);
      assert.ok(report.overall.mapePct !== null && Number.isFinite(report.overall.mapePct));
      assert.ok(Math.abs(report.overall.mapePct - 29.15) < 0.2, `Unexpected MAPE ${report.overall.mapePct}`);
      assert.ok(Math.abs((report.overall.bias ?? 0) - 0.667) < 0.01);

      // All-zero actuals subset (mp-nagar Simulation-only) must return null MAPE safely
      assert.equal(report.simulationOnly.matchedSamples, 1);
      assert.equal(report.simulationOnly.mapePct, null);
      assert.equal(report.simulationOnly.excludedZeroActuals, 1);
      assert.ok(report.simulationOnly.mapeNote?.includes('division by zero excluded'));
      assert.equal(report.cameraInformed.matchedSamples, 2);
    }),
  );

  // 2. Prediction-to-observation horizon expiration & timestamp alignment
  results.push(
    await runTest('2. Prediction matching rejects mismatched ticks and expires missed horizons', () => {
      const tracker = new PredictionAccuracyTracker(1);
      tracker.recordPrediction({
        intersectionId: 'roshanpura',
        approachAxis: 'NS',
        horizonSec: 30,
        issuedTick: 10,
        issuedAtMs: EPOCH_MS,
        predictedValue: 5,
        metricKind: 'queue_vehicles',
        dataSource: 'SIMULATION',
        confidence: null,
      });

      // Wrong tick (25 != 40) -> no match
      const early = tracker.observeActual({
        intersectionId: 'roshanpura',
        approachAxis: 'NS',
        observedTick: 25,
        observedAtMs: EPOCH_MS + 25000,
        actualValue: 5,
        metricKind: 'queue_vehicles',
      });
      assert.equal(early.length, 0);

      // Past tolerance tick (45 > 40 + 1) -> expires cleanly without matching
      const late = tracker.observeActual({
        intersectionId: 'roshanpura',
        approachAxis: 'NS',
        observedTick: 45,
        observedAtMs: EPOCH_MS + 45000,
        actualValue: 5,
        metricKind: 'queue_vehicles',
      });
      assert.equal(late.length, 0);
      const report = tracker.getReport(EPOCH_MS + 45000);
      assert.equal(report.overall.matchedSamples, 0);
      assert.equal(report.overall.unmatchedExpired, 1);
    }),
  );

  // 3. Signal Decision Explanation Correctness against Actual Controller Inputs
  results.push(
    await runTest('3. Explainable signal decision reflects exact inputs, constraints & counterfactuals', () => {
      const engine = new UrbanFlowSimulationEngine(202604, 'coordinated', undefined, EPOCH_MS);
      const snap = engine.getSnapshot();
      const sig = { ...snap.signals['board-office'] };
      sig.queueByAxis = { NS: 12, EW: 3 };
      sig.spillbackGuard = true;

      // Case A: Spillback >= 80% must clamp to 15s floor and explain gate + counterfactual
      const gatedPlan = computeNextPhaseDuration({
        signal: sig,
        nextAxis: 'NS',
        downstreamMaxOccupancy: 86,
        simClockSec: 120,
        mode: 'coordinated',
        configVersion: 'v1-test',
        recordedAtIso: new Date(EPOCH_MS).toISOString(),
      });
      assert.equal(gatedPlan.greenSeconds, MIN_GREEN_SECONDS);
      assert.equal(gatedPlan.gated, true);
      assert.equal(gatedPlan.explanation.calculation.selectedGreenSec, MIN_GREEN_SECONDS);
      assert.equal(gatedPlan.explanation.inputs.downstreamOccupancyPct, 86);
      assert.equal(gatedPlan.explanation.inputs.downstreamReceivingCapacityPct, 14);
      assert.equal(gatedPlan.explanation.inputs.spillbackRiskLevel, 'high');
      assert.ok(gatedPlan.explanation.constraintsApplied.includes('SPILLBACK_DOWNSTREAM_GATE_80PCT'));
      assert.ok(gatedPlan.explanation.alternativesConsidered.some((a) => a.optionId === 'fixed_30s'));
      assert.ok(gatedPlan.explanation.alternativesConsidered.some((a) => a.optionId === 'unconstrained_demand'));

      // Case B: Manual override must report MANUAL_OVERRIDE_PRECEDENCE
      const manualPlan = computeNextPhaseDuration({
        signal: { ...sig, greenNsSeconds: 42 },
        nextAxis: 'NS',
        downstreamMaxOccupancy: 20,
        simClockSec: 120,
        mode: 'manual',
        configVersion: 'v1-test',
      });
      assert.equal(manualPlan.greenSeconds, 42);
      assert.equal(manualPlan.explanation.dataProvenance, 'MANUAL');
      assert.ok(manualPlan.explanation.constraintsApplied.includes('MANUAL_OVERRIDE_PRECEDENCE'));
    }),
  );

  // 4. Congestion Root-Cause Analysis Ranking & Non-Causal Framing
  results.push(
    await runTest('4. Congestion root-cause analysis ranks contributing factors with non-causal framing', () => {
      const engine = new UrbanFlowSimulationEngine(202604, 'adaptive', undefined, EPOCH_MS);
      engine.setClosedSegments([
        { segmentId: 'seg-board-mpnagar', reason: 'Waterline maintenance', severity: 'full' },
      ]);
      const snap = engine.getSnapshot();
      const sig = {
        ...snap.signals['board-office'],
        occupancyPct: 84,
        spillbackGated: true,
        queueByAxis: { NS: 11, EW: 6 },
      };

      const analysis = analyzeIntersectionCongestionRootCauses({
        intersectionId: 'board-office',
        signal: sig,
        segmentMetrics: snap.segmentMetrics,
        activeClosures: snap.activeClosures,
        activeEmergencies: snap.activeEmergencies,
        predictiveControl: snap.predictiveControl,
        previousTotalQueue: 8,
        analyzedAtIso: new Date(EPOCH_MS).toISOString(),
      });

      assert.equal(analysis.congestionSeverity, 'severe');
      assert.ok(analysis.factors.length >= 3, 'Expected multiple ranked contributing factors');
      // Verify strictly non-increasing scores
      for (let i = 1; i < analysis.factors.length; i++) {
        assert.ok(
          analysis.factors[i - 1].contributionScore >= analysis.factors[i].contributionScore,
          'Factors must be ranked by descending contribution score',
        );
      }
      assert.ok(analysis.factors.some((f) => f.category === 'road_closure'));
      assert.ok(analysis.factors.some((f) => f.category === 'spillback_propagation'));
      assert.ok(analysis.factors.some((f) => f.category === 'queue_growth'));
      // Verify honest non-causal language
      assert.ok(
        analysis.methodologyNote.toLowerCase().includes('rather than proven causal') ||
          analysis.methodologyNote.toLowerCase().includes('not proven'),
      );
      assert.ok(analysis.factors.every((f) => f.nonCausalNote.toLowerCase().includes('not claimed as proven')));
    }),
  );

  // 5. Parameter Bounds Validation & Live Rollback
  results.push(
    await runTest('5. Parameter bounds strictly enforced and rollback restores baseline v0', () => {
      const outOfBounds = validateControllerParameters(
        {
          cameraConfidenceWeight: 9.5,
          predictionHorizonSec: 300,
          queuePressureWeight: -2,
        },
        { strict: true },
      );
      assert.equal(outOfBounds.valid, false);
      assert.ok(outOfBounds.errors.length >= 3);

      const clamped = validateControllerParameters(
        { cameraConfidenceWeight: 9.5, predictionHorizonSec: 5 },
        { strict: false },
      );
      assert.equal(clamped.parameters.cameraConfidenceWeight, 1.5);
      assert.equal(clamped.parameters.predictionHorizonSec, 15);

      const engine = new UrbanFlowSimulationEngine(202604, 'coordinated', undefined, EPOCH_MS);
      engine.setControllerParameters(
        { queuePressureWeight: 1.4, downstreamCapacityWeight: 1.1 },
        'v2-candidate',
      );
      assert.equal(engine.getControllerParameters().versionLabel, 'v2-candidate');
      assert.equal(engine.getControllerParameters().parameters.queuePressureWeight, 1.4);

      engine.resetControllerParameters();
      assert.equal(engine.getControllerParameters().versionLabel, 'v0-baseline');
      assert.deepEqual(engine.getControllerParameters().parameters, DEFAULT_CONTROLLER_PARAMETERS);
    }),
  );

  // 6. Controlled Parameter Optimization Reproducibility & 0 Safety Violations
  let optResultSnapshot: ReturnType<typeof runControlledParameterOptimization> | null = null;
  results.push(
    await runTest('6. Controlled optimization is bit-for-bit reproducible with 0 safety violations', () => {
      const runA = runControlledParameterOptimization({
        name: 'Verify Reproducibility A',
        seed: 202604,
        demandMultiplier: 1.35,
        steps: 60,
        targetIntersectionId: 'board-office',
      });
      const runB = runControlledParameterOptimization({
        name: 'Verify Reproducibility B',
        seed: 202604,
        demandMultiplier: 1.35,
        steps: 60,
        targetIntersectionId: 'board-office',
      });
      optResultSnapshot = runA;

      assert.equal(runA.reproducibilityHash, runB.reproducibilityHash);
      assert.equal(runA.bestCandidateId, runB.bestCandidateId);
      assert.deepEqual(runA.recommendedParameters, runB.recommendedParameters);
      assert.equal(runA.allSafetyInvariantsPassed, true);
      assert.ok(runA.candidatesEvaluated.length >= 6);
      for (const c of runA.candidatesEvaluated) {
        assert.equal(c.safetyViolations, 0, `Candidate ${c.candidateId} had safety violations!`);
        assert.equal(c.metrics.safetyAudit.totalViolations, 0);
        assert.equal(c.metrics.safetyAudit.safetyPassed, true);
      }
    }),
  );

  // 7. Identical 4-Way Benchmark Comparison & Safety Audit
  results.push(
    await runTest('7. 4-Way Benchmark executes identical scenario across all 4 controllers with 0 safety violations', () => {
      const bench = runFourWayTrafficBenchmark({
        name: 'Bhopal Verification 4-Way Benchmark',
        seed: 202604,
        demandMultiplier: 1.35,
        steps: 90,
        targetIntersectionId: 'board-office',
        optimizedParameters: optResultSnapshot?.recommendedParameters,
        optimizedConfigVersion: optResultSnapshot?.recommendedVersion ?? 'opt-v1',
      });

      assert.equal(bench.identicalScenarioGuaranteed, true);
      assert.equal(bench.steps, 90);
      assert.ok(bench.scheduledArrivals > 0);
      assert.equal(bench.comparisonsVsFixed.length, 4);
      assert.ok(bench.timeSeries.length > 0);
      assert.ok(bench.nonRealWorldDisclaimer.toLowerCase().includes('simulation'));

      for (const key of [
        'fixed',
        'sim_adaptive',
        'camera_adaptive',
        'optimized_camera_adaptive',
      ] as const) {
        const m = bench.controllers[key];
        assert.equal(m.safetyAudit.totalViolations, 0, `${key} had safety violations`);
        assert.equal(m.safetyAudit.conflictingGreenViolations, 0);
        assert.equal(m.safetyAudit.missingClearanceViolations, 0);
        assert.equal(m.safetyAudit.minGreenViolations, 0);
        assert.equal(m.safetyAudit.maxGreenViolations, 0);
        assert.equal(m.safetyAudit.spillbackGateViolations, 0);
      }

      assert.ok(
        bench.controllers.camera_adaptive.cameraControlledPhaseDecisions > 0 ||
          bench.controllers.camera_adaptive.matchedPredictions > 0,
      );

      // Print exact benchmark metrics for transparent reporting
      console.log('   4-WAY BENCHMARK EXACT RESULTS (seed=202604, demand=1.35x, steps=90, target=board-office):');
      for (const key of [
        'fixed',
        'sim_adaptive',
        'camera_adaptive',
        'optimized_camera_adaptive',
      ] as const) {
        const m = bench.controllers[key];
        console.log(
          `     - ${m.label} [${m.configVersion}]: wait=${m.avgWaitSec}s, travel=${m.avgTravelTimeSec}s, trips=${m.completedTrips}, throughput=${m.throughputVehPerHour} veh/hr, spillback=${m.spillbackEvents}, meanQ=${m.meanQueue}, maxQ=${m.maxQueue}, mae=${m.predictionMae}, safetyViol=${m.safetyAudit.totalViolations}`,
        );
      }
    }),
  );

  // 8. Invalid & Incomplete Telemetry Safety Handling
  results.push(
    await runTest('8. Invalid, stale, and incomplete telemetry safely rejected with simulation fallback', () => {
      const engine = new UrbanFlowSimulationEngine(202604, 'coordinated', undefined, EPOCH_MS, 15);
      // Stale telemetry (120s old)
      const staleRes = engine.ingestCameraTelemetry(
        {
          cameraId: 'cam-stale',
          intersectionId: 'board-office',
          approachDirection: 'N',
          sourceModel: 'YOLOv8n',
          videoFileName: 'test.mp4',
          processingStatus: 'active',
          directionCounts: { N: 5, S: 2, E: 1, W: 1 },
          flowVehPerHr: 420,
          totalCrossings: 9,
          estimatedQueueCount: 6,
          activeVehicleCount: 8,
          congestionLevel: 'moderate',
          meanConfidence: 0.8,
          calibrated: false,
          calibratedAvgSpeedKmh: null,
          measuredAtIso: new Date(EPOCH_MS - 120_000).toISOString(),
          dataSource: 'REAL_CV_INFERENCE',
        },
        EPOCH_MS,
      );
      assert.equal(staleRes.accepted, false);
      assert.equal(staleRes.activeSource, 'SIMULATION');

      // Advance 25 ticks and confirm explanations and safety remain valid
      for (let i = 0; i < 25; i++) engine.step(1);
      const xai = engine.getExplainableAiSnapshot();
      const boardDec = xai.latestDecisionsByIntersection['board-office'];
      assert.ok(boardDec);
      assert.ok(
        boardDec.calculation.selectedGreenSec >= MIN_GREEN_SECONDS &&
          boardDec.calculation.selectedGreenSec <= MAX_GREEN_SECONDS,
      );
      assert.equal(engine.getSafetyAudit().totalViolations, 0);
    }),
  );

  // 9. Cloud SQL PostgreSQL Persistence & SQL Ownership Isolation (4 New Tables)
  results.push(
    await runTest('9. Cloud SQL PostgreSQL persistence, config rollback & strict cross-user ownership isolation', async () => {
      const suffix = Date.now();
      const actorA = await getOrCreateUser(
        `verify-m6-a-${suffix}`,
        `verify-m6-a-${suffix}@urbanflow.local`,
        'Verify M6 Operator A',
      );
      const actorB = await getOrCreateUser(
        `verify-m6-b-${suffix}`,
        `verify-m6-b-${suffix}@urbanflow.local`,
        'Verify M6 Operator B',
      );

      try {
        // Create 2 parameter config versions for Actor A
        const cfgV1 = await createParameterConfig(actorA, {
          versionLabel: 'v1-verify',
          name: 'Verify Config V1',
          parameters: DEFAULT_CONTROLLER_PARAMETERS,
          activate: true,
          notes: 'Baseline test config',
        });
        const cfgV2 = await createParameterConfig(actorA, {
          versionLabel: 'v2-verify',
          name: 'Verify Config V2',
          parameters: { ...DEFAULT_CONTROLLER_PARAMETERS, queuePressureWeight: 1.35 },
          activate: true,
          notes: 'Tuned test config',
        });

        // Actor B must NOT see or mutate/rollback/delete Actor A's configs
        const listB = await listParameterConfigs(actorB);
        assert.equal(
          listB.some((r) => r.id === cfgV1.id || r.id === cfgV2.id),
          false,
          'Actor B must not read Actor A parameter configs',
        );
        assert.equal(
          await activateOrRollbackParameterConfig(cfgV1.id, actorB, true),
          null,
          'Actor B must not activate/rollback Actor A config',
        );
        assert.equal(
          await deleteParameterConfig(cfgV1.id, actorB),
          null,
          'Actor B must not delete Actor A config',
        );

        // Actor A rolls back from V2 to V1 -> audit trail records rolledBackFromId === cfgV2.id
        const rolledBack = await activateOrRollbackParameterConfig(cfgV1.id, actorA, true);
        assert.ok(rolledBack);
        assert.equal(rolledBack.isActive, true);
        assert.equal(rolledBack.rolledBackFromId, cfgV2.id);

        // Create optimization experiment, prediction evaluation, and decision explanation for Actor A
        const expA = await createOptimizationExperiment(actorA, {
          name: 'Verify Opt Experiment',
          seed: 202604,
          demandMultiplier: 1.25,
          steps: 60,
          telemetrySource: 'DETERMINISTIC_CV_SCENARIO',
          configVersion: 'v2-verify',
          baselineConfigVersion: 'v0-baseline',
          bestParameters: { ...DEFAULT_CONTROLLER_PARAMETERS, queuePressureWeight: 1.35 },
          fourWayResults: null,
          candidateSummaries: [],
          safetyViolations: 0,
          assessment: 'Verification experiment passed with 0 safety violations.',
        });
        assert.equal((await listOptimizationExperiments(actorB)).some((r) => r.id === expA.id), false);
        assert.equal(await deleteOptimizationExperiment(expA.id, actorB), null);

        const evalA = await createPredictionEvaluation(actorA, {
          experimentId: expA.id,
          intersectionId: 'board-office',
          approach: 'NS',
          horizonSec: 30,
          dataSource: 'REAL_CV_INFERENCE',
          matchedSamples: 12,
          mae: 1.25,
          rmse: 1.5,
          mapePct: 18.4,
          bias: 0.2,
          excludedZeroActuals: 2,
          evaluatedAtIso: new Date(EPOCH_MS).toISOString(),
        });
        assert.equal((await listPredictionEvaluations(actorB)).some((r) => r.id === evalA.id), false);
        assert.equal(await deletePredictionEvaluation(evalA.id, actorB), null);

        const engine = new UrbanFlowSimulationEngine(202604, 'coordinated', undefined, EPOCH_MS);
        const sampleDec = engine.getExplainableAiSnapshot().latestDecisionsByIntersection['board-office'];
        const decA = await createSignalDecisionExplanation(actorA, sampleDec);
        assert.equal((await listSignalDecisionExplanations(actorB)).some((r) => r.id === decA.id), false);
        assert.equal(await deleteSignalDecisionExplanation(decA.id, actorB), null);

        // Clean up Actor A's test records
        assert.ok(await deleteSignalDecisionExplanation(decA.id, actorA));
        assert.ok(await deletePredictionEvaluation(evalA.id, actorA));
        assert.ok(await deleteOptimizationExperiment(expA.id, actorA));
        assert.ok(await deleteParameterConfig(cfgV1.id, actorA));
        assert.ok(await deleteParameterConfig(cfgV2.id, actorA));
      } finally {
        await db.delete(users).where(eq(users.id, actorA.id));
        await db.delete(users).where(eq(users.id, actorB.id));
      }
    }),
  );

  // 10. Live HTTP Endpoint Validation & Authentication Enforcement
  results.push(
    await runTest('10. Live HTTP APIs enforce 401 auth, 400 strict bounds/no-video-frames, and 200 valid execution', async () => {
      // Unauthenticated DB writes must return 401
      for (const path of [
        '/api/db/parameter-configs',
        '/api/db/optimization-experiments',
        '/api/db/prediction-evaluations',
        '/api/db/decision-explanations',
      ]) {
        const res = await fetch(`${BASE_URL}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        assert.equal(res.status, 401, `${path} should require Firebase Auth (expected 401, got ${res.status})`);
      }

      // Out-of-bounds parameter apply must return 400
      const badParams = await fetch(`${BASE_URL}/api/simulation/parameters`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-urbanflow-sandbox-id': 'verify-m6-sandbox',
        },
        body: JSON.stringify({
          parameters: { cameraConfidenceWeight: 99, queuePressureWeight: -5 },
        }),
      });
      assert.equal(badParams.status, 400);

      // Raw video frames must be rejected with 400
      const badFrames = await fetch(`${BASE_URL}/api/optimization/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seed: 202604, steps: 45, frames: ['raw-frame-data'] }),
      });
      assert.equal(badFrames.status, 400);

      // Valid live explainability endpoint
      const liveRes = await fetch(`${BASE_URL}/api/explainability/live`, {
        headers: { 'x-urbanflow-sandbox-id': 'verify-m6-sandbox' },
      });
      assert.equal(liveRes.status, 200);
      const liveJson = (await liveRes.json()) as { explainableAi?: { activeConfigVersion?: string }; safetyAudit?: { totalViolations: number } };
      assert.equal(liveJson.explainableAi?.activeConfigVersion, 'v0-baseline');
      assert.equal(liveJson.safetyAudit?.totalViolations, 0);

      // Valid 4-way benchmark endpoint
      const benchRes = await fetch(`${BASE_URL}/api/benchmarks/four-way`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          seed: 202604,
          demandMultiplier: 1.25,
          steps: 45,
          targetIntersectionId: 'board-office',
        }),
      });
      assert.equal(benchRes.status, 200);
      const benchJson = (await benchRes.json()) as { identicalScenarioGuaranteed?: boolean; controllers?: Record<string, { safetyAudit: { totalViolations: number } }> };
      assert.equal(benchJson.identicalScenarioGuaranteed, true);
      assert.equal(benchJson.controllers?.optimized_camera_adaptive.safetyAudit.totalViolations, 0);
    }),
  );

  const passed = results.filter(Boolean).length;
  console.log(`\nSUMMARY: ${passed}/${results.length} Module 6 Explainable AI & Optimization checks passed.`);
  if (passed !== results.length) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Fatal verification error:', err);
  process.exit(1);
});
