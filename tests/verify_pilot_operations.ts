import assert from 'node:assert/strict';
import * as dotenv from 'dotenv';
import { eq } from 'drizzle-orm';
import { db, pool } from '../src/db/index.ts';
import {
  createPilotConfig,
  createPilotReport,
  createRecommendationReview,
  createTrafficIncident,
  deletePilotReport,
  deleteTrafficIncident,
  getOrCreateUser,
  listPilotConfigs,
  listPilotReports,
  listRecommendationReviews,
  listTrafficIncidents,
  updateTrafficIncident,
} from '../src/db/queries.ts';
import {
  pilotConfigs,
  pilotReports,
  recommendationReviews,
  trafficIncidents,
  users,
} from '../src/db/schema.ts';
import {
  buildAutomatedPilotReport,
  buildOperatorWorkspaceSummary,
} from '../src/pilot/pilotService.ts';
import type { OperatorWorkspaceSummary } from '../src/pilot/types.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import {
  validatePilotConfigPayload,
  validateRecommendationReviewPayload,
} from '../src/validation/schemas.ts';

dotenv.config({ override: true });

const API_BASE = 'http://127.0.0.1:3000';

let passed = 0;
let failed = 0;

async function runCheck(name: string, fn: () => Promise<string>) {
  try {
    const detail = await fn();
    passed++;
    console.log(`PASS | ${name} — ${detail}`);
  } catch (err) {
    failed++;
    console.error(`FAIL | ${name} — ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function main() {
  console.log('=== UrbanFlow Module 11: Pilot Operations, Governance & Readiness Verification ===');

  await runCheck('1. Operator Workspace Endpoint & Evidence-Based Readiness Matrix', async () => {
    const res = await fetch(`${API_BASE}/api/pilot/workspace`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { workspace: OperatorWorkspaceSummary; dataSource: string };
    assert.equal(body.workspace.physicalHardwareControlBlocked, true);
    const hwItem = body.workspace.readinessChecklist.find((i) => i.id === 'physical_signal_actuation');
    const cctvItem = body.workspace.readinessChecklist.find((i) => i.id === 'live_municipal_cctv');
    assert.equal(hwItem?.status, 'BLOCKED');
    assert.equal(cctvItem?.status, 'NOT_APPLICABLE');
    return `Readiness checklist (${body.workspace.readinessChecklist.length} items) verified; physical control=BLOCKED, live CCTV=NOT_APPLICABLE`;
  });

  await runCheck('2. Strict Safety Lock Blocks Physical Street Signal Actuation', async () => {
    const revBlocked = validateRecommendationReviewPayload({
      sourceModule: 'explainable_ai',
      candidateKey: 'xai:board-office:NS:35',
      recommendationTitle: 'Extend NS Green',
      rationale: 'Queue pressure rising on MP Nagar approach.',
      decision: 'physical_hardware',
      actuatePhysicalSignal: true,
    });
    assert.equal(revBlocked.ok, false);
    assert.ok(revBlocked.error.includes('SAFETY_BLOCK'));

    const cfgBlocked = validatePilotConfigPayload({
      pilotName: 'Unsafe Live Test',
      corridorIds: ['corridor-hoshangabad'],
      intersectionIds: ['board-office'],
      operatingMode: 'physical_live',
      physicalHardwareLocked: false,
    });
    assert.equal(cfgBlocked.ok, false);
    assert.ok(cfgBlocked.error.includes('SAFETY_BLOCK'));
    return 'Physical hardware actuation attempts rejected cleanly with SAFETY_BLOCK';
  });

  await runCheck('3. Traffic Incident Lifecycle & Cross-Operator Isolation in Cloud SQL', async () => {
    const suffix = Date.now().toString(36);
    const opA = await getOrCreateUser(`verify-m11-a-${suffix}`, `verify-m11-a-${suffix}@urbanflow.test`, 'Op A');
    const opB = await getOrCreateUser(`verify-m11-b-${suffix}`, `verify-m11-b-${suffix}@urbanflow.test`, 'Op B');

    let incId: number | null = null;
    try {
      const created = await createTrafficIncident(opA, {
        title: 'Habibganj Spillback Alert',
        description: 'Downstream capacity fell below 85% during evening peak simulation.',
        category: 'spillback_risk',
        severity: 'high',
        intersectionId: 'rani-kamlapati',
        corridorId: 'corridor-hoshangabad',
        assignedToEmail: opA.email,
      });
      incId = created.id;
      assert.equal(created.status, 'open');

      // Cross-operator isolation check
      assert.equal((await listTrafficIncidents(opB, 20)).some((i) => i.id === created.id), false);
      assert.equal(
        await updateTrafficIncident(created.id, opB, { status: 'resolved' }),
        null,
        'Operator B must not update Operator A incident',
      );
      assert.equal(
        await deleteTrafficIncident(created.id, opB),
        null,
        'Operator B must not delete Operator A incident',
      );

      const inv = await updateTrafficIncident(created.id, opA, { status: 'investigating' });
      assert.equal(inv?.status, 'investigating');
      const resv = await updateTrafficIncident(created.id, opA, {
        status: 'resolved',
        resolutionNotes: 'Shadow timing adjustment validated.',
      });
      assert.equal(resv?.status, 'resolved');
      assert.ok(resv?.resolvedAt !== null);

      return 'Incident open -> investigating -> resolved lifecycle & cross-operator isolation verified';
    } finally {
      if (incId) await db.delete(trafficIncidents).where(eq(trafficIncidents.id, incId));
      await db.delete(users).where(eq(users.id, opA.id));
      await db.delete(users).where(eq(users.id, opB.id));
    }
  });

  await runCheck('4. Recommendation Review, Pilot Config, Provenance-Separated Reports & Cleanup', async () => {
    const suffix = Date.now().toString(36);
    const adminActor = await getOrCreateUser(
      `verify-m11-adm-${suffix}`,
      `verify-m11-adm-${suffix}@urbanflow.test`,
      'Admin M11',
    );

    let revId: number | null = null;
    let cfgId: number | null = null;
    let repId: number | null = null;

    try {
      const engine = new UrbanFlowSimulationEngine(
        202611,
        'coordinated',
        undefined,
        undefined,
        undefined,
        undefined,
        'm11',
        true,
      );
      engine.step(25);
      const snap = engine.getSnapshot();
      const ws = buildOperatorWorkspaceSummary({
        snapshot: snap,
        healthReport: null,
        hasValidatedDataset: true,
        hasCalibrationExperiment: true,
        hasActivePilotConfig: true,
      });
      assert.ok(ws.recommendations.length > 0, 'Expected explainable/cooperative recommendations');

      const firstRec = ws.recommendations[0];
      const savedReview = await createRecommendationReview(adminActor, {
        sourceModule: firstRec.sourceModule,
        candidateKey: firstRec.candidateKey,
        intersectionId: firstRec.intersectionId,
        corridorId: firstRec.corridorId,
        recommendationTitle: firstRec.title,
        rationale: firstRec.rationale,
        decision: 'approved_shadow_mode',
        reviewerNotes: 'Verified for shadow evaluation only.',
      });
      revId = savedReview.id;
      assert.equal(savedReview.physicalControlBlocked, true);
      assert.equal((await listRecommendationReviews(adminActor, 20)).some((r) => r.id === savedReview.id), true);

      const savedCfg = await createPilotConfig(adminActor, {
        pilotName: `Bhopal Verification Pilot ${suffix}`,
        corridorIds: ['corridor-hoshangabad'],
        intersectionIds: ['board-office', 'rani-kamlapati'],
        operatingMode: 'shadow_mode',
        startDateIso: '2026-12-16',
        endDateIso: '2026-12-30',
        notes: 'Module 11 verification config',
        isActive: false,
      });
      cfgId = savedCfg.id;
      assert.equal(savedCfg.physicalHardwareLocked, true);
      assert.equal((await listPilotConfigs()).some((c) => c.id === savedCfg.id), true);

      const generated = buildAutomatedPilotReport({
        title: `Automated Pilot Report ${suffix}`,
        periodLabel: '24h Verification Cycle',
        pilotName: savedCfg.pilotName,
        snapshot: snap,
        healthReport: null,
        metricsSummary: null,
        incidents: [{ status: 'resolved' }],
        reviews: [{ decision: savedReview.decision }],
        alerts: [],
      });
      assert.equal(generated.payload.trafficPerformanceSimulated.provenance, 'SIMULATED');
      assert.equal(generated.payload.predictionAccuracy.provenance, 'PREDICTED');
      assert.equal(generated.payload.systemAvailabilityTelemetry.provenance, 'SYSTEM_TELEMETRY');
      assert.equal(generated.payload.operationsGovernanceDb.provenance, 'PERSISTED_DB');
      assert.equal(generated.payload.unconfiguredRealWorldFeeds.provenance, 'UNCONFIGURED_FEED');
      assert.equal(generated.payload.unconfiguredRealWorldFeeds.liveMunicipalSignalsControlled, false);

      const savedReport = await createPilotReport(adminActor, {
        pilotConfigId: savedCfg.id,
        title: generated.payload.title,
        periodLabel: generated.payload.periodLabel,
        reportData: generated.payload as unknown as Record<string, unknown>,
        markdownSummary: generated.markdownSummary,
      });
      repId = savedReport.id;
      assert.equal((await listPilotReports(adminActor, 20)).some((r) => r.id === savedReport.id), true);
      await deletePilotReport(savedReport.id, adminActor);
      repId = null;

      return 'Shadow-mode review, locked pilot config, and 5-provenance automated report persisted cleanly';
    } finally {
      if (repId) await db.delete(pilotReports).where(eq(pilotReports.id, repId));
      if (cfgId) await db.delete(pilotConfigs).where(eq(pilotConfigs.id, cfgId));
      if (revId) await db.delete(recommendationReviews).where(eq(recommendationReviews.id, revId));
      await db.delete(users).where(eq(users.id, adminActor.id));
    }
  });

  await runCheck('5. Protected Module 11 APIs Enforce 401 Without Firebase Token', async () => {
    for (const [method, endpoint] of [
      ['GET', '/api/pilot/incidents'],
      ['POST', '/api/pilot/incidents'],
      ['GET', '/api/pilot/reviews'],
      ['POST', '/api/pilot/reviews'],
      ['GET', '/api/pilot/configs'],
      ['POST', '/api/pilot/configs'],
      ['GET', '/api/pilot/reports'],
      ['POST', '/api/pilot/reports/generate'],
    ] as const) {
      const r = await fetch(`${API_BASE}${endpoint}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({}) : undefined,
      });
      assert.equal(r.status, 401, `Expected 401 on ${method} ${endpoint}, got ${r.status}`);
    }
    return 'All 8 protected Module 11 endpoints enforce 401 authentication';
  });

  console.log(`\nSUMMARY: ${passed}/${passed + failed} Module 11 checks passed.`);
  await pool.end();
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Module 11 verification fatal error:', err);
  process.exit(1);
});
