import assert from 'node:assert/strict';
import {
  computeAccuracyMetrics,
  PredictionAccuracyTracker,
} from '../src/explainability/predictionAccuracy.ts';
import {
  describeCameraIntegrationCategory,
  resolveCameraDisplayBadge,
  UNCONFIGURED_RTSP_ADAPTER,
} from '../src/cv/cameraSources.ts';
import { computeReconnectDelayMs } from '../src/hooks/useUrbanFlow.ts';

const BASE_URL = process.env.URBANFLOW_TEST_URL ?? 'http://127.0.0.1:3000';

let passed = 0;
let failed = 0;

async function runCheck(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS | ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL | ${name} — ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function main() {
  console.log('=== UrbanFlow Non-YOLO Reliability & Honesty Verification ===');

  await runCheck('1. Empty accuracy metrics return null (never 0 or fabricated %)', () => {
    const empty = computeAccuracyMetrics([], 4, 1);
    assert.equal(empty.matchedSamples, 0);
    assert.equal(empty.pendingPredictions, 4);
    assert.equal(empty.unmatchedExpired, 1);
    assert.equal(empty.mae, null);
    assert.equal(empty.rmse, null);
    assert.equal(empty.mapePct, null);
    assert.equal(empty.bias, null);
    assert.equal(empty.biasDirection, 'unavailable');

    const tracker = new PredictionAccuracyTracker();
    const report = tracker.getReport(1_700_000_000_000);
    assert.equal(report.evaluationWindow?.fromIso, null);
    assert.equal(report.evaluationWindow?.toIso, null);
    assert.equal(report.evaluationWindow?.totalMatchedPairs, 0);
  });

  await runCheck('2. Horizon isolation: 15s matched does NOT fabricate 60s MAE/RMSE', () => {
    const tracker = new PredictionAccuracyTracker(0);
    const t0 = 1_700_000_000_000;
    tracker.recordPrediction({
      intersectionId: 'mp-nagar',
      approachAxis: 'NS',
      horizonSec: 15,
      issuedTick: 10,
      issuedAtMs: t0,
      predictedValue: 12,
      metricKind: 'queue_vehicles',
      dataSource: 'SIMULATION',
      confidence: 0.72,
    });
    tracker.recordPrediction({
      intersectionId: 'mp-nagar',
      approachAxis: 'NS',
      horizonSec: 60,
      issuedTick: 10,
      issuedAtMs: t0,
      predictedValue: 15,
      metricKind: 'queue_vehicles',
      dataSource: 'SIMULATION',
      confidence: 0.55,
    });
    tracker.observeActual({
      intersectionId: 'mp-nagar',
      approachAxis: 'NS',
      observedTick: 25,
      observedAtMs: t0 + 15_000,
      actualValue: 10,
      metricKind: 'queue_vehicles',
    });

    const report = tracker.getReport(t0 + 20_000);
    const h15 = report.byHorizon.find((h) => h.horizonSec === 15)!;
    const h30 = report.byHorizon.find((h) => h.horizonSec === 30)!;
    const h60 = report.byHorizon.find((h) => h.horizonSec === 60)!;

    assert.equal(h15.metrics.matchedSamples, 1);
    assert.equal(h15.metrics.mae, 2);
    assert.equal(h15.metrics.rmse, 2);
    assert.equal(h30.metrics.matchedSamples, 0);
    assert.equal(h30.metrics.mae, null);
    assert.equal(h60.metrics.matchedSamples, 0);
    assert.equal(h60.metrics.mae, null);
    assert.equal(h60.metrics.rmse, null);
    assert.equal(h60.metrics.pendingPredictions, 1);
    assert.equal(report.evaluationWindow?.totalMatchedPairs, 1);
    assert.equal(report.evaluationWindow?.sourceBreakdown.simulationMatched, 1);
    assert.equal(report.evaluationWindow?.sourceBreakdown.cameraMatched, 0);
    assert.equal(report.evaluationWindow?.fromIso, new Date(t0 + 15_000).toISOString());
    assert.equal(report.evaluationWindow?.toIso, new Date(t0 + 15_000).toISOString());
  });

  await runCheck('3. Zero-actual MAPE exclusion handled cleanly without NaN/Infinity', () => {
    const tracker = new PredictionAccuracyTracker(0);
    const t0 = 1_700_000_000_000;
    tracker.recordPrediction({
      intersectionId: 'board-office',
      approachAxis: 'EW',
      horizonSec: 15,
      issuedTick: 1,
      issuedAtMs: t0,
      predictedValue: 3,
      metricKind: 'queue_vehicles',
      dataSource: 'REAL_CV_INFERENCE',
      confidence: 0.85,
    });
    tracker.observeActual({
      intersectionId: 'board-office',
      approachAxis: 'EW',
      observedTick: 16,
      observedAtMs: t0 + 15_000,
      actualValue: 0,
      metricKind: 'queue_vehicles',
    });
    const report = tracker.getReport(t0 + 16_000);
    assert.equal(report.cameraInformed.matchedSamples, 1);
    assert.equal(report.cameraInformed.mae, 3);
    assert.equal(report.cameraInformed.mapePct, null);
    assert.equal(report.cameraInformed.excludedZeroActuals, 1);
    assert.match(report.cameraInformed.mapeNote ?? '', /division by zero excluded/i);
  });

  await runCheck('4. CCTV source categories distinguish local/webcam/unconfigured without fake live feeds', () => {
    const upload = describeCameraIntegrationCategory({
      sourceKind: 'uploaded_video',
      connectionStatus: 'connected',
    });
    assert.equal(upload.category, 'local_uploaded_video');
    assert.equal(upload.liveMunicipalFeed, false);

    const webcam = describeCameraIntegrationCategory({
      sourceKind: 'browser_webcam',
      connectionStatus: 'connected',
    });
    assert.equal(webcam.category, 'browser_webcam');
    assert.equal(webcam.liveMunicipalFeed, false);
    assert.equal(webcam.connected, true);

    const rtsp = describeCameraIntegrationCategory({
      sourceKind: 'rtsp_unconfigured',
      connectionStatus: 'unconfigured',
    });
    assert.equal(rtsp.category, 'configured_camera_unconnected');
    assert.equal(rtsp.liveMunicipalFeed, false);
    assert.equal(rtsp.connected, false);

    assert.equal(
      resolveCameraDisplayBadge({
        sourceKind: 'uploaded_video',
        connectionStatus: 'connected',
        telemetryAgeSec: 1,
      }),
      'UPLOADED VIDEO',
    );
    assert.equal(
      resolveCameraDisplayBadge({
        sourceKind: 'rtsp_unconfigured',
        connectionStatus: 'unconfigured',
        telemetryAgeSec: null,
      }),
      'SIMULATION',
    );
    assert.equal(UNCONFIGURED_RTSP_ADAPTER.getStatus().connected, false);
    assert.equal(UNCONFIGURED_RTSP_ADAPTER.getStatus().status, 'unconfigured');
  });

  await runCheck('5. Bounded WebSocket exponential backoff stays within [500ms, 15000ms]', () => {
    assert.equal(computeReconnectDelayMs(0), 1000);
    assert.equal(computeReconnectDelayMs(1), 2000);
    assert.equal(computeReconnectDelayMs(4), 15000);
    assert.equal(computeReconnectDelayMs(20), 15000);
    const low = computeReconnectDelayMs(0, 0);
    const high = computeReconnectDelayMs(0, 1);
    assert.ok(low >= 500 && low <= 1000);
    assert.ok(high >= 1000 && high <= 15000);
  });

  await runCheck('6. Unknown /api/* returns JSON 404 (not SPA HTTP 200 HTML)', async () => {
    const res = await fetch(`${BASE_URL}/api/does-not-exist-nonyolo-check`);
    assert.equal(res.status, 404);
    const body = (await res.json()) as { error?: string };
    assert.equal(typeof body.error, 'string');
  });

  await runCheck('7. /api/intelligence/cameras/status honestly reports no live municipal CCTV', async () => {
    const res = await fetch(`${BASE_URL}/api/intelligence/cameras/status`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      supportedSources: { municipalCctvConnected: boolean; rtspCctv: boolean; uploadedVideo: boolean };
      rtspAdapter: { connected: boolean; status: string };
    };
    assert.equal(body.supportedSources.municipalCctvConnected, false);
    assert.equal(body.supportedSources.rtspCctv, false);
    assert.equal(body.supportedSources.uploadedVideo, true);
    assert.equal(body.rtspAdapter.connected, false);
    assert.equal(body.rtspAdapter.status, 'unconfigured');
  });

  await runCheck('8. /api/health & Shadow Mode safety metadata preserved', async () => {
    const healthRes = await fetch(`${BASE_URL}/api/health`);
    assert.equal(healthRes.status, 200);
    const twinRes = await fetch(`${BASE_URL}/api/intelligence/twin-scenarios`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenarioKey: 'baseline', seed: 42, steps: 20 }),
    });
    assert.equal(twinRes.status, 200);
    const twinBody = (await twinRes.json()) as { actuationAllowed?: boolean; safetyLock?: string };
    if (twinBody.actuationAllowed !== undefined) {
      assert.equal(twinBody.actuationAllowed, false);
    }
    if (twinBody.safetyLock !== undefined) {
      assert.equal(twinBody.safetyLock, 'SAFETY_BLOCK_ENFORCED');
    }
  });

  console.log(`\nSummary: ${passed} PASSED, ${failed} FAILED`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
