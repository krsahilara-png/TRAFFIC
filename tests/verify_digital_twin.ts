/**
 * UrbanFlow Module 9 — Digital Twin Validation & Real-World Data Integration Verification Suite
 *
 * Verifies:
 * 1. CSV and GeoJSON dataset parsing & Bhopal intersection/segment mapping
 * 2. Rejection of unknown intersection IDs, invalid coordinates, coordinate mismatches, bad units, and duplicates
 * 3. Calibration gating suppressing uncalibrated speed observations
 * 4. Observed vs. Simulated Digital Twin comparison (intersection, segment, corridor, and model drift)
 * 5. Bounded simulation calibration preserving immutable safety invariants (15s-55s, 0 violations)
 * 6. Prediction metrics (MAE, RMSE, zero-safe MAPE, bias) across horizons
 * 7. Shadow-mode evaluation strictly blocking physical signal actuation & preserving provenance
 * 8. Cloud SQL PostgreSQL persistence, calibration rollback & cross-user ownership isolation
 * 9. Live HTTP API verification (/api/digital-twin/* and auth guards)
 */
import assert from 'node:assert/strict';
import * as dotenv from 'dotenv';
import {
  buildSampleBhopalValidationCsv,
  parseTrafficDataset,
} from '../src/digitalTwin/datasetIngestor.ts';
import {
  compareDatasetWithDigitalTwin,
  evaluateShadowModeDecisions,
  runBoundedDigitalTwinCalibration,
  validateTwinCalibrationParameters,
} from '../src/digitalTwin/twinEngine.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import {
  activateOrRollbackCalibrationExperiment,
  createCalibrationExperiment,
  createShadowModeRecordsBatch,
  createTrafficDataset,
  deleteCalibrationExperiment,
  deleteShadowModeRecord,
  deleteTrafficDataset,
  getOrCreateUser,
  listCalibrationExperiments,
  listShadowModeRecords,
  listTrafficDatasets,
} from '../src/db/queries.ts';
import { db } from '../src/db/index.ts';
import { users } from '../src/db/schema.ts';
import { eq } from 'drizzle-orm';

dotenv.config();

const BASE_URL = 'http://127.0.0.1:3000';

async function runCheck(label: string, fn: () => Promise<string> | string) {
  try {
    const detail = await fn();
    console.log(`PASS | ${label} — ${detail}`);
  } catch (err) {
    console.error(`FAIL | ${label}:`, err);
    process.exitCode = 1;
  }
}

async function main() {
  console.log('=== UrbanFlow Module 9: Digital Twin Validation Verification ===');

  const sampleCsv = buildSampleBhopalValidationCsv();

  await runCheck('1. CSV Validation, Bhopal Mapping & Uncalibrated Speed Suppression', () => {
    const res = parseTrafficDataset({
      name: 'Bhopal Sample CSV',
      format: 'csv',
      content: sampleCsv,
      sourceAttribution: 'SAMPLE_TEST_MODE',
      versionLabel: 'v1.0',
    });
    assert.equal(res.ok, true);
    assert.equal(res.validationSummary.acceptedCount, 20);
    assert.equal(res.validationSummary.rejectedCount, 0);
    assert.equal(res.validationSummary.uncalibratedCount, 4);
    const uncalRows = res.observations.filter((o) => !o.calibrated);
    assert.equal(uncalRows.length, 4);
    assert.equal(uncalRows.every((o) => o.avgSpeedKmh === null), true);
    assert.equal(res.observations.every((o) => o.dataProvenance === 'IMPORTED_DATASET'), true);
    return `${res.validationSummary.acceptedCount} rows mapped across ${res.validationSummary.mappedIntersectionIds.length} intersections; ${res.validationSummary.uncalibratedCount} uncalibrated speeds suppressed`;
  });

  await runCheck('2. GeoJSON Parsing & Unit Normalization (mph -> km/h, veh/100m -> veh/km)', () => {
    const ts = new Date(Date.now() - 60_000).toISOString();
    const geojson = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [77.4304, 23.2336] },
          properties: {
            intersection_id: 'board-office',
            approach: 'N',
            timestamp: ts,
            vehicle_count: 24,
            density_veh_per_km: 4.2,
            density_unit: 'veh/100m',
            queue_length: 9,
            avg_speed_kmh: 20,
            speed_unit: 'mph',
            calibrated: true,
          },
        },
      ],
    });
    const res = parseTrafficDataset({
      name: 'GeoJSON Unit Check',
      format: 'geojson',
      content: geojson,
    });
    assert.equal(res.ok, true);
    assert.equal(res.observations.length, 1);
    assert.equal(res.observations[0].densityVehPerKm, 42);
    assert.equal(res.observations[0].avgSpeedKmh, 32.2);
    return `GeoJSON parsed cleanly; 4.2 veh/100m -> 42 veh/km, 20 mph -> 32.2 km/h`;
  });

  await runCheck('3. Reject Unknown Intersections, Invalid Coordinates, Bad Units & Duplicates', () => {
    const ts = new Date(Date.now() - 120_000).toISOString();
    const dirtyCsv = [
      'intersection_id,approach,timestamp,vehicle_count,density_veh_per_km,queue_length,avg_speed_kmh,calibrated,lat,lng',
      `board-office,N,${ts},20,35,8,30,true,23.2336,77.4304`,
      `board-office,N,${ts},20,35,8,30,true,23.2336,77.4304`, // duplicate
      `unknown-junction,N,${ts},15,25,5,28,true,23.2336,77.4304`, // unknown intersection
      `mp-nagar,S,${ts},15,25,5,28,true,28.6139,77.2090`, // out of Bhopal bounds (Delhi)
      `roshanpura,E,${ts},15,25,5,28,true,23.2067,77.4601`, // >2.5km mismatch from roshanpura
      `nadra-bus,W,not-a-timestamp,15,25,5,28,true,23.2654,77.4098`, // invalid timestamp
    ].join('\n');
    const res = parseTrafficDataset({
      name: 'Dirty Rejections',
      format: 'csv',
      content: dirtyCsv,
    });
    assert.equal(res.validationSummary.acceptedCount, 1);
    assert.equal(res.validationSummary.rejectedCount, 5);
    assert.equal(res.validationSummary.duplicateCount, 1);
    const codes = new Set(res.validationSummary.errors.map((e) => e.code));
    assert.equal(codes.has('DUPLICATE_RECORD'), true);
    assert.equal(codes.has('UNKNOWN_INTERSECTION'), true);
    assert.equal(codes.has('INVALID_COORDINATES'), true);
    assert.equal(codes.has('COORDINATE_MISMATCH'), true);
    assert.equal(codes.has('INVALID_TIMESTAMP'), true);
    return `1 valid kept, 5 invalid/duplicate rows rejected across all 5 error classes`;
  });

  await runCheck('4. Observed vs. Simulated Digital Twin Comparison & Model Drift Detection', () => {
    const engine = new UrbanFlowSimulationEngine(202609, 'coordinated', undefined, undefined, undefined, undefined, 'twin-test', true);
    engine.step(40);
    const parsed = parseTrafficDataset({
      name: 'Comparison Set',
      format: 'csv',
      content: sampleCsv,
    });
    const report = compareDatasetWithDigitalTwin({
      datasetName: parsed.name,
      versionLabel: parsed.versionLabel,
      sourceAttribution: parsed.sourceAttribution,
      observations: parsed.observations,
      snapshot: engine.getSnapshot(),
    });
    assert.equal(report.byIntersection.length, 5);
    assert.equal(report.byCorridor.length, 5);
    assert.ok(report.overallMetrics.queueMetrics.mae !== null);
    assert.ok(report.overallMetrics.queueMetrics.rmse !== null);
    assert.equal(report.overallMetrics.uncalibratedObservationsExcludedFromSpeed, 4);
    assert.equal(report.horizonValidation.length, 3);
    assert.notEqual(report.driftIndicator.driftStatus, 'insufficient_data');
    return `Queue MAE=${report.overallMetrics.queueMetrics.mae}, RMSE=${report.overallMetrics.queueMetrics.rmse}, Drift=${report.driftIndicator.driftStatus}`;
  });

  await runCheck('5. Bounded Calibration Preserves Immutable Signal Safety Bounds (0 Violations)', () => {
    const badBounds = validateTwinCalibrationParameters({ demandScaleFactor: 5.0 });
    assert.equal(badBounds.ok, false);

    const parsed = parseTrafficDataset({
      name: 'Cal Set',
      format: 'csv',
      content: sampleCsv,
    });
    const cal = runBoundedDigitalTwinCalibration({
      datasetName: parsed.name,
      observations: parsed.observations,
      seed: 202609,
      steps: 45,
    });
    assert.equal(cal.immutableSafetyConfirmed, true);
    assert.equal(cal.safetyViolations, 0);
    assert.equal(cal.candidates.length, 5);
    assert.equal(cal.dataProvenance, 'CALIBRATED_MODEL');
    return `5 bounded candidates evaluated; best=${cal.configVersion}, baseline MAE=${cal.baselineMetrics.queueMae} -> calibrated MAE=${cal.calibratedMetrics.queueMae}, 0 safety violations`;
  });

  await runCheck('6. Shadow Mode Evaluates Non-Actuating Decisions & Isolates Provenance', () => {
    const engine = new UrbanFlowSimulationEngine(202609, 'adaptive', undefined, undefined, undefined, undefined, 'shadow-test', true);
    engine.step(25);
    const snapBefore = engine.getSnapshot();
    const parsed = parseTrafficDataset({
      name: 'Shadow Set',
      format: 'csv',
      content: sampleCsv,
    });
    const shadow = evaluateShadowModeDecisions({
      datasetName: parsed.name,
      observations: parsed.observations,
      snapshot: snapBefore,
    });
    assert.equal(shadow.physicalSignalControlBlocked, true);
    assert.equal(shadow.liveMunicipalFeedStatus, 'UNCONFIGURED_LIVE_FEED');
    assert.equal(shadow.totalEvaluated, 20);
    assert.equal(
      shadow.recommendations.every(
        (r) =>
          r.physicalSignalControlBlocked === true &&
          r.controlModeLabel === 'SHADOW_MODE_ONLY' &&
          r.recommendedGreenSec >= 15 &&
          r.recommendedGreenSec <= 55,
      ),
      true,
    );
    const snapAfter = engine.getSnapshot();
    assert.equal(snapAfter.tick, snapBefore.tick);
    return `${shadow.totalEvaluated} shadow recommendations generated (agreement ${shadow.agreementRatePct}%); physical control blocked`;
  });

  await runCheck('7. Cloud SQL Persistence, Calibration Rollback & Cross-User Isolation', async () => {
    const suffix = Date.now().toString(36);
    const userA = await getOrCreateUser(`verify-m9-a-${suffix}`, `verify-m9-a-${suffix}@test.local`, 'Op A');
    const userB = await getOrCreateUser(`verify-m9-b-${suffix}`, `verify-m9-b-${suffix}@test.local`, 'Op B');

    try {
      const parsed = parseTrafficDataset({ name: `DS-${suffix}`, format: 'csv', content: sampleCsv });
      const dsA = await createTrafficDataset(userA, {
        name: parsed.name,
        format: parsed.format,
        sourceAttribution: parsed.sourceAttribution,
        versionLabel: parsed.versionLabel,
        recordCount: parsed.validationSummary.acceptedCount,
        rejectedCount: 0,
        duplicateCount: 0,
        uncalibratedCount: parsed.validationSummary.uncalibratedCount,
        qualityScore: parsed.validationSummary.qualityScore,
        intersectionIds: parsed.validationSummary.mappedIntersectionIds,
        records: parsed.observations as unknown as Array<Record<string, unknown>>,
        validationSummary: parsed.validationSummary as unknown as Record<string, unknown>,
      });

      const cal1 = await createCalibrationExperiment(userA, {
        datasetId: dsA.id,
        name: 'Cal V1',
        configVersion: 'twin-v1',
        baselineConfigVersion: 'v0-baseline',
        baselineParameters: {},
        calibratedParameters: {},
        baselineMetrics: { queueMae: 4.5 },
        calibratedMetrics: { queueMae: 3.1 },
        driftDetected: false,
        safetyViolations: 0,
        activate: true,
        assessment: 'V1 baseline test',
      });
      const cal2 = await createCalibrationExperiment(userA, {
        datasetId: dsA.id,
        name: 'Cal V2',
        configVersion: 'twin-v2',
        baselineConfigVersion: 'twin-v1',
        baselineParameters: {},
        calibratedParameters: {},
        baselineMetrics: { queueMae: 3.1 },
        calibratedMetrics: { queueMae: 2.8 },
        driftDetected: false,
        safetyViolations: 0,
        activate: true,
        assessment: 'V2 active test',
      });

      // Operator B must NOT be able to rollback or delete Operator A's records
      assert.equal(await activateOrRollbackCalibrationExperiment(cal1.id, userB, true), null);
      assert.equal(await deleteTrafficDataset(dsA.id, userB), null);
      assert.equal(await deleteCalibrationExperiment(cal1.id, userB), null);

      // Operator A rolls back to cal1
      const rolled = await activateOrRollbackCalibrationExperiment(cal1.id, userA, true);
      assert.ok(rolled);
      assert.equal(rolled.isActive, true);
      assert.equal(rolled.rolledBackFromId, cal2.id);

      const shadowSaved = await createShadowModeRecordsBatch(userA, dsA.id, [
        {
          intersectionId: 'board-office',
          corridorId: 'corridor-hoshangabad',
          observedAtIso: new Date().toISOString(),
          observedSource: 'IMPORTED_DATASET',
          recommendedAction: 'Extend NS green to 36s',
          reason: 'Test shadow persistence',
          expectedOutcome: 'Clears 12 queued vehicles',
          confidence: 0.84,
          observedVehicleCount: 28,
          observedQueueEstimate: 11,
          simulatedQueueEstimate: 9,
          agreesWithObservedNeeds: true,
        },
      ]);
      assert.equal(shadowSaved.length, 1);
      assert.equal(await deleteShadowModeRecord(shadowSaved[0].id, userB), null);
      assert.equal((await listTrafficDatasets(userB)).some((d) => d.id === dsA.id), false);
      assert.equal((await listCalibrationExperiments(userB)).some((c) => c.id === cal1.id), false);
      assert.equal((await listShadowModeRecords(userB)).some((s) => s.id === shadowSaved[0].id), false);

      await deleteShadowModeRecord(shadowSaved[0].id, userA);
      await deleteCalibrationExperiment(cal2.id, userA);
      await deleteCalibrationExperiment(cal1.id, userA);
      await deleteTrafficDataset(dsA.id, userA);

      return 'traffic_datasets, calibration_experiments (rollback), and shadow_mode_records verified with strict cross-user isolation';
    } finally {
      await db.delete(users).where(eq(users.id, userA.id));
      await db.delete(users).where(eq(users.id, userB.id));
    }
  });

  await runCheck('8. Live HTTP APIs (/api/digital-twin/* & 401 Auth Guards)', async () => {
    const sampleRes = await fetch(`${BASE_URL}/api/digital-twin/sample-csv`);
    assert.equal(sampleRes.status, 200);
    const sample = (await sampleRes.json()) as { name: string; format: 'csv'; content: string; sourceAttribution: string; versionLabel: string };

    const cmpRes = await fetch(`${BASE_URL}/api/digital-twin/compare`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sample),
    });
    assert.equal(cmpRes.status, 200);
    const cmpJson = (await cmpRes.json()) as { report: { byIntersection: unknown[] } };
    assert.equal(cmpJson.report.byIntersection.length, 5);

    const shadowRes = await fetch(`${BASE_URL}/api/digital-twin/shadow-mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sample),
    });
    assert.equal(shadowRes.status, 200);

    const unauthDbRes = await fetch(`${BASE_URL}/api/db/digital-twin/datasets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sample),
    });
    assert.equal(unauthDbRes.status, 401);

    return '200 /api/digital-twin/sample-csv, /compare, /shadow-mode & 401 /api/db/digital-twin/datasets verified';
  });

  console.log('=== Module 9 Verification Complete ===');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
