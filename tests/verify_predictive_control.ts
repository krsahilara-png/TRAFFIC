/**
 * Module 5 Automated Verification Suite — Camera-Driven Predictive Traffic Control
 *
 * Reproducibly verifies:
 * 1. Valid CV telemetry influencing traffic state, bounded monocular queue range, and adaptive green time.
 * 2. Directional vehicle flows (NS-heavy vs EW-heavy) shifting adaptive signal green allocation.
 * 3. Stale telemetry rejection (ingestion + automatic expiry >15s), future-timestamp rejection, and duplicate rejection.
 * 4. Low-confidence telemetry (<0.45) prevented from overriding control -> safe SIMULATION fallback.
 * 5. Missing camera calibration strictly suppresses speed (null / POSTED_SPEED_BPR_FALLBACK) in state, forecasts & ETA; valid calibration enables CALIBRATED_CV.
 * 6. Camera failure fallback (disconnected / inference_error) reverts to SIMULATION without treating missing detections as an empty road.
 * 7. Downstream congestion (simulated >=80% and downstream camera gridlock) enforces 15s spillback gating even under heavy upstream CV demand.
 * 8. Safe signal state transitions under rapidly changing CV demand (GREEN -> YELLOW 3s -> ALL_RED 2s -> NEXT_GREEN, 15s–55s bounds, manual override & emergency preemption safety).
 * 9. Zero conflicting green phases across all intersections and all ticks.
 * 10. Authoritative data provenance (REAL_CV_INFERENCE, SIMULATION, MANUAL) with separate cameraDerived vs simulatedBaseline metrics.
 * 11. Deterministic replay of recorded telemetry + live HTTP API checks (/api/cv/telemetry, /api/cv/telemetry/failure, /api/benchmarks/camera-control).
 */

import assert from 'node:assert/strict';
import {
  CameraTelemetryManager,
  DEFAULT_STALE_TELEMETRY_SEC,
  MIN_USABLE_CONFIDENCE,
} from '../src/predictive/telemetryPipeline.ts';
import { runCameraVsSimAdaptiveBenchmark } from '../src/predictive/benchmark.ts';
import type { CameraTelemetryPacket, RecordedTelemetryEvent } from '../src/predictive/types.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import { computeNextPhaseDuration, computeRoute } from '../src/simulation/algorithms.ts';
import { BHOPAL_NETWORK } from '../src/traffic/bhopalNetwork.ts';
import type { SignalPhase } from '../src/types/traffic.ts';

const BASE_EPOCH_MS = Date.UTC(2026, 4, 15, 9, 30, 0);

function makePacket(overrides: Partial<CameraTelemetryPacket> = {}): CameraTelemetryPacket {
  return {
    cameraId: 'CAM-BPL-MPN-01',
    intersectionId: 'mp-nagar',
    approachDirection: 'N',
    sequenceNumber: 1,
    sourceModel: 'YOLOv8n (COCO-80 ONNX)',
    videoFileName: 'mp_nagar_morning.mp4',
    processingStatus: 'active',
    directionCounts: { N: 14, S: 10, E: 2, W: 2 },
    flowVehPerHr: 780,
    totalCrossings: 28,
    estimatedQueueCount: 9,
    activeVehicleCount: 15,
    congestionLevel: 'heavy',
    meanConfidence: 0.82,
    calibrated: true,
    calibratedAvgSpeedKmh: 24.5,
    measuredAtIso: new Date(BASE_EPOCH_MS).toISOString(),
    dataSource: 'REAL_CV_INFERENCE',
    ...overrides,
  };
}

let passed = 0;
async function runTest(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`PASS [${passed}]: ${name}`);
}

async function main() {
  console.log('=== UrbanFlow Module 5 Verification: Camera-Driven Predictive Traffic Control ===\n');

  // 1. Valid CV telemetry influencing traffic state & signal allocation
  await runTest('1. Valid CV telemetry updates traffic state with perspective bounds & influences adaptive signal', () => {
    const engine = new UrbanFlowSimulationEngine(42, 'adaptive', undefined, BASE_EPOCH_MS);
    for (let i = 0; i < 6; i++) engine.step();
    const nowMs = engine.getCurrentClockMs();

    const beforeState = engine.getTrafficStates()['mp-nagar'];
    assert.equal(beforeState.activeControlSource, 'SIMULATION');
    assert.equal(beforeState.cameraDerived, null);

    const res = engine.ingestCameraTelemetry(
      makePacket({
        sequenceNumber: 1,
        directionCounts: { N: 18, S: 14, E: 1, W: 1 },
        estimatedQueueCount: 11,
        activeVehicleCount: 18,
        congestionLevel: 'heavy',
        measuredAtIso: new Date(nowMs).toISOString(),
      }),
    );

    assert.equal(res.accepted, true);
    assert.equal(res.appliedToControl, true);
    assert.equal(res.activeSource, 'REAL_CV_INFERENCE');

    const afterState = engine.getTrafficStates()['mp-nagar'];
    assert.equal(afterState.activeControlSource, 'REAL_CV_INFERENCE');
    assert.equal(afterState.fallbackActive, false);
    assert.ok(afterState.cameraDerived !== null, 'cameraDerived must be populated separately');
    assert.ok(
      afterState.cameraDerived.perspectiveAdjustedQueueRange[0] <=
        afterState.cameraDerived.perspectiveAdjustedQueueRange[1],
      'Perspective-adjusted queue range must be ordered [min, max]',
    );
    assert.ok(
      afterState.cameraDerived.perspectiveAdjustedQueueRange[1] >
        afterState.cameraDerived.rawBoxQueueCount,
      'Upper perspective bound must account for monocular occlusion beyond raw bounding-box count',
    );
    assert.ok(afterState.uncertaintyPct > 0 && afterState.uncertaintyPct <= 95);
    assert.ok(
      afterState.cameraDerived.approachDemandScore.NS >
        afterState.cameraDerived.approachDemandScore.EW,
      'NS demand should exceed EW demand for NS-heavy CV packet',
    );
  });

  // 2. Different directional vehicle flows shift adaptive green allocation appropriately
  await runTest('2. Directional CV flows (NS-heavy vs EW-heavy) shift adaptive green allocation', () => {
    const engineNs = new UrbanFlowSimulationEngine(101, 'adaptive', undefined, BASE_EPOCH_MS);
    const engineEw = new UrbanFlowSimulationEngine(101, 'adaptive', undefined, BASE_EPOCH_MS);
    for (let i = 0; i < 5; i++) {
      engineNs.step();
      engineEw.step();
    }
    const clockMs = engineNs.getCurrentClockMs();

    engineNs.ingestCameraTelemetry(
      makePacket({
        cameraId: 'CAM-NS',
        approachDirection: 'N',
        sequenceNumber: 1,
        directionCounts: { N: 20, S: 16, E: 1, W: 1 },
        estimatedQueueCount: 12,
        activeVehicleCount: 20,
        flowVehPerHr: 960,
        measuredAtIso: new Date(clockMs).toISOString(),
      }),
    );

    engineEw.ingestCameraTelemetry(
      makePacket({
        cameraId: 'CAM-EW',
        approachDirection: 'E',
        sequenceNumber: 1,
        directionCounts: { N: 1, S: 1, E: 20, W: 16 },
        estimatedQueueCount: 12,
        activeVehicleCount: 20,
        flowVehPerHr: 960,
        measuredAtIso: new Date(clockMs).toISOString(),
      }),
    );

    const stateNs = engineNs.getTrafficStates()['mp-nagar'];
    const stateEw = engineEw.getTrafficStates()['mp-nagar'];
    const sigNs = engineNs.getSnapshot().signals['mp-nagar'];
    const sigEw = engineEw.getSnapshot().signals['mp-nagar'];

    const nsAllocNsHeavy = computeNextPhaseDuration({
      signal: sigNs,
      nextAxis: 'NS',
      downstreamMaxOccupancy: 25,
      simClockSec: 30,
      mode: 'adaptive',
      trafficState: stateNs,
    });
    const ewAllocNsHeavy = computeNextPhaseDuration({
      signal: sigNs,
      nextAxis: 'EW',
      downstreamMaxOccupancy: 25,
      simClockSec: 30,
      mode: 'adaptive',
      trafficState: stateNs,
    });

    const nsAllocEwHeavy = computeNextPhaseDuration({
      signal: sigEw,
      nextAxis: 'NS',
      downstreamMaxOccupancy: 25,
      simClockSec: 30,
      mode: 'adaptive',
      trafficState: stateEw,
    });
    const ewAllocEwHeavy = computeNextPhaseDuration({
      signal: sigEw,
      nextAxis: 'EW',
      downstreamMaxOccupancy: 25,
      simClockSec: 30,
      mode: 'adaptive',
      trafficState: stateEw,
    });

    assert.equal(nsAllocNsHeavy.sourceUsed, 'REAL_CV_INFERENCE');
    assert.equal(ewAllocEwHeavy.sourceUsed, 'REAL_CV_INFERENCE');
    assert.ok(
      nsAllocNsHeavy.greenSeconds > ewAllocNsHeavy.greenSeconds,
      `Expected NS green (${nsAllocNsHeavy.greenSeconds}s) > EW green (${ewAllocNsHeavy.greenSeconds}s) under NS-heavy CV flow`,
    );
    assert.ok(
      ewAllocEwHeavy.greenSeconds > nsAllocEwHeavy.greenSeconds,
      `Expected EW green (${ewAllocEwHeavy.greenSeconds}s) > NS green (${nsAllocEwHeavy.greenSeconds}s) under EW-heavy CV flow`,
    );
  });

  // 3. Stale, future-dated, and duplicate telemetry rejection + automatic staleness expiry
  await runTest('3. Stale, duplicate, and future-dated telemetry rejected; active CV auto-expires after 15s', () => {
    const mgr = new CameraTelemetryManager(DEFAULT_STALE_TELEMETRY_SEC);

    // 3a. Stale packet (> 15s old) rejected
    const staleRes = mgr.ingest(
      makePacket({
        sequenceNumber: 1,
        measuredAtIso: new Date(BASE_EPOCH_MS - 30_000).toISOString(),
      }),
      BASE_EPOCH_MS,
    );
    assert.equal(staleRes.accepted, false);
    assert.equal(staleRes.reason, 'STALE_TELEMETRY');
    assert.equal(staleRes.activeSource, 'SIMULATION');

    // 3b. Future-dated packet (> 5s in future) rejected
    const futureRes = mgr.ingest(
      makePacket({
        sequenceNumber: 2,
        measuredAtIso: new Date(BASE_EPOCH_MS + 20_000).toISOString(),
      }),
      BASE_EPOCH_MS,
    );
    assert.equal(futureRes.accepted, false);
    assert.equal(futureRes.reason, 'FUTURE_TIMESTAMP');

    // 3c. Valid packet accepted
    const okRes = mgr.ingest(
      makePacket({
        sequenceNumber: 5,
        measuredAtIso: new Date(BASE_EPOCH_MS).toISOString(),
      }),
      BASE_EPOCH_MS,
    );
    assert.equal(okRes.accepted, true);
    assert.equal(okRes.appliedToControl, true);

    // 3d. Duplicate / out-of-order sequence number rejected
    const dupSeqRes = mgr.ingest(
      makePacket({
        sequenceNumber: 5,
        measuredAtIso: new Date(BASE_EPOCH_MS + 1000).toISOString(),
      }),
      BASE_EPOCH_MS + 1000,
    );
    assert.equal(dupSeqRes.accepted, false);
    assert.equal(dupSeqRes.reason, 'DUPLICATE_TELEMETRY');

    // 3e. Automatic expiry after >15s inside simulation engine
    const engine = new UrbanFlowSimulationEngine(42, 'adaptive', undefined, BASE_EPOCH_MS);
    engine.ingestCameraTelemetry(
      makePacket({
        sequenceNumber: 1,
        measuredAtIso: new Date(engine.getCurrentClockMs()).toISOString(),
      }),
    );
    assert.equal(engine.getTrafficStates()['mp-nagar'].activeControlSource, 'REAL_CV_INFERENCE');

    for (let t = 0; t < DEFAULT_STALE_TELEMETRY_SEC + 3; t++) {
      engine.step();
    }
    const expiredState = engine.getTrafficStates()['mp-nagar'];
    assert.equal(expiredState.activeControlSource, 'SIMULATION');
    assert.equal(expiredState.fallbackActive, true);
    assert.equal(expiredState.cameraHealth, 'stale');
    assert.ok(
      expiredState.fallbackReason?.toLowerCase().includes('stale'),
      'Fallback reason must explain staleness',
    );
  });

  // 4. Low-confidence measurements rejected from overriding control -> SIMULATION fallback
  await runTest('4. Low-confidence CV telemetry (<0.45) does not override control and activates SIMULATION fallback', () => {
    const engine = new UrbanFlowSimulationEngine(42, 'adaptive', undefined, BASE_EPOCH_MS);
    const res = engine.ingestCameraTelemetry(
      makePacket({
        sequenceNumber: 1,
        meanConfidence: MIN_USABLE_CONFIDENCE - 0.12,
        estimatedQueueCount: 25,
        measuredAtIso: new Date(engine.getCurrentClockMs()).toISOString(),
      }),
    );
    assert.equal(res.appliedToControl, false);
    assert.equal(res.reason, 'LOW_CONFIDENCE');
    assert.equal(res.activeSource, 'SIMULATION');

    const st = engine.getTrafficStates()['mp-nagar'];
    assert.equal(st.activeControlSource, 'SIMULATION');
    assert.equal(st.fallbackActive, true);
    assert.equal(st.fusedControlDemand.sourceUsed, 'SIMULATION');
  });

  // 5. Missing camera calibration strictly suppresses speed in state, forecasts & ETA; valid calibration enables CALIBRATED_CV
  await runTest('5. Missing camera calibration suppresses speed (null / BPR fallback); valid calibration uses CALIBRATED_CV', () => {
    const engineUncal = new UrbanFlowSimulationEngine(42, 'adaptive', undefined, BASE_EPOCH_MS);
    const engineCal = new UrbanFlowSimulationEngine(42, 'adaptive', undefined, BASE_EPOCH_MS);
    for (let i = 0; i < 4; i++) {
      engineUncal.step();
      engineCal.step();
    }
    const nowMs = engineUncal.getCurrentClockMs();

    // Even if a buggy client sends calibratedAvgSpeedKmh=14 while calibrated=false, pipeline MUST suppress it to null
    engineUncal.ingestCameraTelemetry(
      makePacket({
        cameraId: 'CAM-UNCAL',
        sequenceNumber: 1,
        calibrated: false,
        calibratedAvgSpeedKmh: 14,
        congestionLevel: 'free',
        measuredAtIso: new Date(nowMs).toISOString(),
      }),
    );

    engineCal.ingestCameraTelemetry(
      makePacket({
        cameraId: 'CAM-CAL',
        sequenceNumber: 1,
        calibrated: true,
        calibratedAvgSpeedKmh: 14,
        congestionLevel: 'free',
        measuredAtIso: new Date(nowMs).toISOString(),
      }),
    );

    const stateUncal = engineUncal.getTrafficStates()['mp-nagar'];
    const stateCal = engineCal.getTrafficStates()['mp-nagar'];

    assert.equal(stateUncal.calibrationAvailable, false);
    assert.equal(stateUncal.calibratedSpeedKmh, null, 'Uncalibrated speed MUST be null');

    assert.equal(stateCal.calibrationAvailable, true);
    assert.equal(stateCal.calibratedSpeedKmh, 14);

    // Check downstream forecasts
    const uncalForecasts = engineUncal
      .getPredictiveSummary()
      .downstreamForecasts.filter((f) => f.fromIntersectionId === 'mp-nagar');
    const calForecasts = engineCal
      .getPredictiveSummary()
      .downstreamForecasts.filter((f) => f.fromIntersectionId === 'mp-nagar');

    assert.ok(uncalForecasts.length > 0, 'Expected outgoing forecasts from mp-nagar');
    assert.ok(
      uncalForecasts.every((f) => f.speedSourceUsed === 'POSTED_SPEED_BPR_FALLBACK'),
      'Uncalibrated camera forecasts MUST use POSTED_SPEED_BPR_FALLBACK',
    );
    assert.ok(
      calForecasts.every((f) => f.speedSourceUsed === 'CALIBRATED_CV' && f.speedUsedKmh === 14),
      'Calibrated camera forecasts MUST use CALIBRATED_CV with calibrated speed',
    );

    // Check ETA route calculation: calibrated slow speed (14 km/h) must increase ETA vs uncalibrated (which must ignore 14 km/h)
    const snapUncal = engineUncal.getSnapshot();
    const snapCal = engineCal.getSnapshot();
    const routeUncal = computeRoute({
      originId: 'mp-nagar',
      destinationId: 'board-office',
      algorithm: 'dijkstra',
      segmentMetrics: snapUncal.segmentMetrics,
      signals: snapUncal.signals,
      trafficStates: snapUncal.predictiveControl?.trafficStates,
    });
    const routeCal = computeRoute({
      originId: 'mp-nagar',
      destinationId: 'board-office',
      algorithm: 'dijkstra',
      segmentMetrics: snapCal.segmentMetrics,
      signals: snapCal.signals,
      trafficStates: snapCal.predictiveControl?.trafficStates,
    });

    assert.ok(
      routeCal.predictedEtaSeconds > routeUncal.predictedEtaSeconds,
      `Calibrated 14 km/h ETA (${routeCal.predictedEtaSeconds}s) must exceed uncalibrated BPR ETA (${routeUncal.predictedEtaSeconds}s)`,
    );
  });

  // 6. Camera failure fallback preserves simulated baseline (never treated as empty road)
  await runTest('6. Camera failure reverts to SIMULATION and never treats missing detections as an empty road', () => {
    const engine = new UrbanFlowSimulationEngine(42, 'adaptive', undefined, BASE_EPOCH_MS);
    engine.demandMultiplier = 1.5;
    for (let i = 0; i < 25; i++) engine.step();

    engine.ingestCameraTelemetry(
      makePacket({
        sequenceNumber: 1,
        estimatedQueueCount: 8,
        measuredAtIso: new Date(engine.getCurrentClockMs()).toISOString(),
      }),
    );
    assert.equal(engine.getTrafficStates()['mp-nagar'].activeControlSource, 'REAL_CV_INFERENCE');

    const failRes = engine.reportCameraFailure({
      intersectionId: 'mp-nagar',
      cameraId: 'CAM-BPL-MPN-01',
      status: 'disconnected',
      reason: 'RTSP stream lost heartbeat',
    });
    assert.equal(failRes.activeSource, 'SIMULATION');
    assert.equal(failRes.appliedToControl, false);

    const stateAfterFail = engine.getTrafficStates()['mp-nagar'];
    assert.equal(stateAfterFail.activeControlSource, 'SIMULATION');
    assert.equal(stateAfterFail.fallbackActive, true);
    assert.equal(stateAfterFail.cameraHealth, 'disconnected');
    assert.equal(stateAfterFail.cameraDerived, null, 'Failed camera must not emit fabricated cameraDerived counts');
    assert.equal(stateAfterFail.fusedControlDemand.sourceUsed, 'SIMULATION');
    assert.equal(
      stateAfterFail.fusedControlDemand.NS,
      stateAfterFail.simulatedBaseline.queueByAxis.NS,
      'Fused NS demand must equal pure simulatedBaseline (never zeroed to empty road)',
    );
    assert.equal(
      stateAfterFail.fusedControlDemand.EW,
      stateAfterFail.simulatedBaseline.queueByAxis.EW,
      'Fused EW demand must equal pure simulatedBaseline (never zeroed to empty road)',
    );
  });

  // 7. Downstream congestion gates upstream green to 15s floor (CV cannot bypass spillback interlock)
  await runTest('7. Downstream congestion (simulated >=80% & downstream camera gridlock) enforces 15s spillback floor', () => {
    const engine = new UrbanFlowSimulationEngine(42, 'adaptive', undefined, BASE_EPOCH_MS);
    const nowMs = engine.getCurrentClockMs();

    // Heavy upstream CV demand at mp-nagar
    engine.ingestCameraTelemetry(
      makePacket({
        cameraId: 'CAM-UP',
        intersectionId: 'mp-nagar',
        sequenceNumber: 1,
        directionCounts: { N: 30, S: 25, E: 2, W: 2 },
        estimatedQueueCount: 22,
        activeVehicleCount: 30,
        congestionLevel: 'gridlock',
        measuredAtIso: new Date(nowMs).toISOString(),
      }),
    );

    // Case A: Simulated downstream occupancy >= 80%
    const sig = engine.getSnapshot().signals['mp-nagar'];
    const st = engine.getTrafficStates()['mp-nagar'];
    const gatedBySim = computeNextPhaseDuration({
      signal: sig,
      nextAxis: 'NS',
      downstreamMaxOccupancy: 86,
      simClockSec: 30,
      mode: 'adaptive',
      trafficState: st,
    });
    assert.equal(gatedBySim.gated, true);
    assert.equal(gatedBySim.greenSeconds, 15, 'Spillback interlock must clamp green to 15s floor');

    // Case B: Downstream camera reports gridlock at rani-kamlapati (NS-connected neighbor of mp-nagar on Hoshangabad Rd)
    engine.ingestCameraTelemetry(
      makePacket({
        cameraId: 'CAM-DOWN',
        intersectionId: 'rani-kamlapati',
        sequenceNumber: 1,
        directionCounts: { N: 20, S: 18, E: 4, W: 4 },
        estimatedQueueCount: 16,
        activeVehicleCount: 24,
        congestionLevel: 'gridlock',
        measuredAtIso: new Date(nowMs).toISOString(),
      }),
    );
    const stAfterDownstreamCam = engine.getTrafficStates()['mp-nagar'];
    assert.ok(
      stAfterDownstreamCam.fusedControlDemand.downstreamReceivingCapacityPct.NS <= 20,
      `Downstream camera gridlock should reduce receiving capacity to <=20% (got ${stAfterDownstreamCam.fusedControlDemand.downstreamReceivingCapacityPct.NS}%)`,
    );
    const gatedByDownstreamCam = computeNextPhaseDuration({
      signal: sig,
      nextAxis: 'NS',
      downstreamMaxOccupancy: 25,
      simClockSec: 30,
      mode: 'adaptive',
      trafficState: stAfterDownstreamCam,
    });
    assert.equal(gatedByDownstreamCam.gated, true);
    assert.equal(gatedByDownstreamCam.greenSeconds, 15);
  });

  // 8 & 9. Safe signal state transitions & zero conflicting greens under rapidly changing CV demand + manual + emergency
  await runTest('8 & 9. Safe GREEN -> YELLOW (3s) -> ALL_RED (2s) -> NEXT_GREEN & zero conflicting greens under volatile CV demand', () => {
    const engine = new UrbanFlowSimulationEngine(77, 'adaptive', undefined, BASE_EPOCH_MS);
    engine.demandMultiplier = 1.3;

    // Put kolar-chunabhatti in manual override to confirm CV never overrides MANUAL mode
    engine.applyIntersectionOverride({
      intersectionId: 'kolar-chunabhatti',
      controlMode: 'manual',
      greenNsSeconds: 28,
      greenEwSeconds: 22,
      spillbackGuard: true,
    });

    type CompositePhase =
      | 'NS:GREEN'
      | 'NS:YELLOW'
      | 'NS:ALL_RED'
      | 'EW:GREEN'
      | 'EW:YELLOW'
      | 'EW:ALL_RED';

    const validTransitions: Record<CompositePhase, CompositePhase[]> = {
      'NS:GREEN': ['NS:GREEN', 'NS:YELLOW'],
      'NS:YELLOW': ['NS:YELLOW', 'NS:ALL_RED'],
      'NS:ALL_RED': ['NS:ALL_RED', 'EW:GREEN'],
      'EW:GREEN': ['EW:GREEN', 'EW:YELLOW'],
      'EW:YELLOW': ['EW:YELLOW', 'EW:ALL_RED'],
      'EW:ALL_RED': ['EW:ALL_RED', 'NS:GREEN'],
    };

    const initSnap = engine.getSnapshot();
    const prevPhases: Record<string, CompositePhase> = {};
    const yellowTicks: Record<string, number> = {};
    const allRedTicks: Record<string, number> = {};

    for (const node of BHOPAL_NETWORK.intersections) {
      const s = initSnap.signals[node.id];
      prevPhases[node.id] = `${s.activeAxis}:${s.phase}` as CompositePhase;
      yellowTicks[node.id] = 0;
      allRedTicks[node.id] = 0;
    }

    let seq = 1;
    let completeTransitions = 0;
    for (let step = 1; step <= 180; step++) {
      // Rapidly oscillate CV demand every 4 seconds between extreme NS and extreme EW
      if (step % 4 === 0) {
        const nsHeavy = (step / 4) % 2 === 0;
        const clockMs = engine.getCurrentClockMs();
        engine.ingestCameraTelemetry(
          makePacket({
            cameraId: 'CAM-VOLATILE',
            intersectionId: 'mp-nagar',
            sequenceNumber: seq++,
            directionCounts: nsHeavy ? { N: 22, S: 18, E: 1, W: 1 } : { N: 1, S: 1, E: 22, W: 18 },
            estimatedQueueCount: 14,
            activeVehicleCount: 22,
            congestionLevel: 'heavy',
            measuredAtIso: new Date(clockMs).toISOString(),
          }),
        );
        // Also send CV telemetry to manual intersection kolar-chunabhatti to verify MANUAL precedence
        engine.ingestCameraTelemetry(
          makePacket({
            cameraId: 'CAM-MANUAL-TEST',
            intersectionId: 'kolar-chunabhatti',
            sequenceNumber: seq++,
            directionCounts: { N: 20, S: 15, E: 1, W: 1 },
            estimatedQueueCount: 12,
            measuredAtIso: new Date(clockMs).toISOString(),
          }),
        );
      }

      // Trigger emergency preemption mid-run to verify safe clearance + recovery
      if (step === 60) {
        engine.dispatchEmergency({
          unitCode: 'AMB-M5-01',
          vehicleType: 'ambulance',
          originId: 'aiims-bhopal',
          destinationId: 'mp-nagar',
        });
        // dispatchEmergency() initiates YELLOW synchronously on conflicting GREEN approaches (second 1 of 3s YELLOW)
        const preSnap = engine.getSnapshot();
        for (const node of BHOPAL_NETWORK.intersections) {
          const sig = preSnap.signals[node.id];
          const cur = `${sig.activeAxis}:${sig.phase}` as CompositePhase;
          if (prevPhases[node.id].endsWith(':GREEN') && sig.phase === 'YELLOW') {
            assert.ok(
              validTransitions[prevPhases[node.id]].includes(cur),
              `Illegal emergency transition at ${node.id}: ${prevPhases[node.id]} -> ${cur}`,
            );
            yellowTicks[node.id] = 1;
            prevPhases[node.id] = cur;
          }
        }
      }

      engine.step();
      const snap = engine.getSnapshot();

      // Verify MANUAL provenance preserved on kolar-chunabhatti
      const kolarState = snap.predictiveControl?.trafficStates['kolar-chunabhatti'];
      assert.equal(kolarState?.activeControlSource, 'MANUAL');

      for (const node of BHOPAL_NETWORK.intersections) {
        const sig = snap.signals[node.id];
        const cur = `${sig.activeAxis}:${sig.phase}` as CompositePhase;
        const prev = prevPhases[node.id];

        // Strictly single activeAxis ('NS' or 'EW') -> zero conflicting green phases
        assert.ok(sig.activeAxis === 'NS' || sig.activeAxis === 'EW');

        // Strictly valid state machine transition
        assert.ok(
          validTransitions[prev].includes(cur),
          `Illegal phase transition at ${node.id} step ${step}: ${prev} -> ${cur}`,
        );

        // Bounds on green allocation (15s - 55s)
        assert.ok(
          sig.greenNsSeconds >= 15 && sig.greenNsSeconds <= 55,
          `NS green out of bounds at ${node.id}: ${sig.greenNsSeconds}`,
        );
        assert.ok(
          sig.greenEwSeconds >= 15 && sig.greenEwSeconds <= 55,
          `EW green out of bounds at ${node.id}: ${sig.greenEwSeconds}`,
        );

        // Verify YELLOW = 3s and ALL_RED = 2s before moving to next state
        if (sig.phase === 'YELLOW') {
          yellowTicks[node.id] += 1;
        } else if (prev.endsWith(':YELLOW')) {
          assert.equal(
            yellowTicks[node.id],
            3,
            `Yellow clearance at ${node.id} must be exactly 3s (got ${yellowTicks[node.id]}s)`,
          );
          yellowTicks[node.id] = 0;
        }

        if (sig.phase === 'ALL_RED') {
          allRedTicks[node.id] += 1;
        } else if (prev.endsWith(':ALL_RED')) {
          assert.equal(
            allRedTicks[node.id],
            2,
            `All-red clearance at ${node.id} must be exactly 2s (got ${allRedTicks[node.id]}s)`,
          );
          allRedTicks[node.id] = 0;
          completeTransitions += 1;
        }

        prevPhases[node.id] = cur;
      }
    }

    assert.ok(
      completeTransitions >= 30,
      `Expected >=30 full GREEN->YELLOW(3s)->ALL_RED(2s)->GREEN transitions, saw ${completeTransitions}`,
    );
  });

  // 10. Authoritative source provenance separation
  await runTest('10. Source provenance accurately distinguishes REAL_CV_INFERENCE, SIMULATION, and MANUAL', () => {
    const engine = new UrbanFlowSimulationEngine(42, 'adaptive', undefined, BASE_EPOCH_MS);
    engine.applyIntersectionOverride({
      intersectionId: 'arera-10no',
      controlMode: 'manual',
      greenNsSeconds: 30,
      greenEwSeconds: 25,
      spillbackGuard: true,
    });
    engine.ingestCameraTelemetry(
      makePacket({
        intersectionId: 'mp-nagar',
        sequenceNumber: 1,
        measuredAtIso: new Date(engine.getCurrentClockMs()).toISOString(),
      }),
    );

    const summary = engine.getPredictiveSummary();
    assert.ok(summary.activeCameraIntersections.includes('mp-nagar'));
    assert.ok(summary.manualIntersections.includes('arera-10no'));
    assert.equal(summary.trafficStates['mp-nagar'].activeControlSource, 'REAL_CV_INFERENCE');
    assert.equal(summary.trafficStates['arera-10no'].activeControlSource, 'MANUAL');
    assert.equal(summary.trafficStates['roshanpura'].activeControlSource, 'SIMULATION');
  });

  // 11. Deterministic replay of recorded telemetry & scientific benchmark reproducibility
  await runTest('11. Deterministic replay of recorded telemetry produces identical bit-for-bit benchmark results', () => {
    const recordedTrace: RecordedTelemetryEvent[] = [
      {
        step: 10,
        packet: makePacket({
          intersectionId: 'mp-nagar',
          sequenceNumber: 1,
          directionCounts: { N: 16, S: 14, E: 2, W: 2 },
          estimatedQueueCount: 10,
          activeVehicleCount: 16,
          calibrated: true,
          calibratedAvgSpeedKmh: 22.0,
        }),
      },
      {
        step: 35,
        packet: makePacket({
          intersectionId: 'board-office',
          cameraId: 'CAM-BPL-BO-01',
          sequenceNumber: 2,
          directionCounts: { N: 4, S: 3, E: 15, W: 12 },
          estimatedQueueCount: 9,
          activeVehicleCount: 15,
          calibrated: false,
          calibratedAvgSpeedKmh: null,
        }),
      },
      {
        step: 65,
        packet: makePacket({
          intersectionId: 'mp-nagar',
          sequenceNumber: 3,
          directionCounts: { N: 12, S: 11, E: 6, W: 5 },
          estimatedQueueCount: 7,
          activeVehicleCount: 12,
          calibrated: true,
          calibratedAvgSpeedKmh: 28.0,
        }),
      },
    ];

    const replayA = runCameraVsSimAdaptiveBenchmark({
      seed: 42,
      demandMultiplier: 1.3,
      steps: 120,
      adaptiveMode: 'adaptive',
      recordedTelemetry: recordedTrace,
    });
    const replayB = runCameraVsSimAdaptiveBenchmark({
      seed: 42,
      demandMultiplier: 1.3,
      steps: 120,
      adaptiveMode: 'adaptive',
      recordedTelemetry: recordedTrace,
    });

    assert.equal(replayA.telemetrySource, 'RECORDED_REPLAY');
    assert.equal(replayA.telemetryEventsReplayed, 3);
    assert.deepEqual(replayA.simulationOnlyAdaptive, replayB.simulationOnlyAdaptive);
    assert.deepEqual(replayA.cameraInformedAdaptive, replayB.cameraInformedAdaptive);
    assert.equal(replayA.waitDeltaPct, replayB.waitDeltaPct);
    assert.equal(replayA.throughputDeltaPct, replayB.throughputDeltaPct);

    // Also run the deterministic scenario benchmark and print honest measured metrics
    const detBench = runCameraVsSimAdaptiveBenchmark({
      seed: 42,
      demandMultiplier: 1.4,
      steps: 180,
      adaptiveMode: 'adaptive',
    });
    assert.equal(detBench.telemetrySource, 'DETERMINISTIC_SCENARIO');
    assert.ok(detBench.telemetryEventsReplayed > 0);
    assert.equal(detBench.dataSource, 'SIMULATED');
    console.log('\n  [Deterministic Scenario Benchmark (seed=42, demand=1.4x, steps=180)]');
    console.log(
      `  Sim-Only Adaptive : wait=${detBench.simulationOnlyAdaptive.avgWaitSec}s | travel=${detBench.simulationOnlyAdaptive.avgTravelTimeSec}s | throughput=${detBench.simulationOnlyAdaptive.completedTrips} | maxQ=${detBench.simulationOnlyAdaptive.maxQueue} | spillbacks=${detBench.simulationOnlyAdaptive.spillbackEvents}`,
    );
    console.log(
      `  Camera-Informed   : wait=${detBench.cameraInformedAdaptive.avgWaitSec}s | travel=${detBench.cameraInformedAdaptive.avgTravelTimeSec}s | throughput=${detBench.cameraInformedAdaptive.completedTrips} | maxQ=${detBench.cameraInformedAdaptive.maxQueue} | spillbacks=${detBench.cameraInformedAdaptive.spillbackEvents}`,
    );
    console.log(
      `  Measured Deltas   : waitDelta=${detBench.waitDeltaPct}% | travelDelta=${detBench.travelTimeDeltaPct}% | throughputDelta=${detBench.throughputDeltaPct}% | queueDelta=${detBench.queueDelta} | spillbackDelta=${detBench.spillbackDelta}`,
    );
    console.log(`  Honest Assessment : ${detBench.honestAssessment}\n`);
  });

  // 12. Live HTTP API verification against port 3000
  await runTest('12. Live HTTP endpoints (/api/cv/telemetry, /api/cv/telemetry/failure, /api/benchmarks/camera-control)', async () => {
    const baseUrl = 'http://127.0.0.1:3000';
    const sandboxHeaders = {
      'Content-Type': 'application/json',
      'X-UrbanFlow-Sandbox-Id': `sbx_m5_verify_${Date.now()}`,
    };

    // 12a-0. Unauthenticated request without sandbox header must be rejected (401)
    const unauthResp = await fetch(`${baseUrl}/api/cv/telemetry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makePacket({ measuredAtIso: new Date().toISOString() })),
    });
    assert.equal(unauthResp.status, 401, `Expected 401 without auth/sandbox header, got ${unauthResp.status}`);

    // 12a. Valid telemetry accepted -> HTTP 200
    const nowIso = new Date().toISOString();
    const okResp = await fetch(`${baseUrl}/api/cv/telemetry`, {
      method: 'POST',
      headers: sandboxHeaders,
      body: JSON.stringify(
        makePacket({
          cameraId: 'CAM-HTTP-01',
          intersectionId: 'mp-nagar',
          sequenceNumber: 101,
          measuredAtIso: nowIso,
        }),
      ),
    });
    assert.equal(okResp.status, 200, `Expected 200 for valid CV telemetry, got ${okResp.status}`);
    const okJson = (await okResp.json()) as {
      ingestion: { accepted: boolean; appliedToControl: boolean; activeSource: string };
      snapshot: { predictiveControl?: { activeCameraIntersections: string[] } };
    };
    assert.equal(okJson.ingestion.accepted, true);
    assert.equal(okJson.ingestion.appliedToControl, true);
    assert.equal(okJson.ingestion.activeSource, 'REAL_CV_INFERENCE');
    assert.ok(okJson.snapshot.predictiveControl?.activeCameraIntersections.includes('mp-nagar'));

    // 12b. Duplicate sequence rejected -> HTTP 422
    const dupResp = await fetch(`${baseUrl}/api/cv/telemetry`, {
      method: 'POST',
      headers: sandboxHeaders,
      body: JSON.stringify(
        makePacket({
          cameraId: 'CAM-HTTP-01',
          intersectionId: 'mp-nagar',
          sequenceNumber: 101,
          measuredAtIso: new Date().toISOString(),
        }),
      ),
    });
    assert.equal(dupResp.status, 422, `Expected 422 for duplicate sequence, got ${dupResp.status}`);

    // 12c. Stale telemetry rejected -> HTTP 422
    const staleResp = await fetch(`${baseUrl}/api/cv/telemetry`, {
      method: 'POST',
      headers: sandboxHeaders,
      body: JSON.stringify(
        makePacket({
          cameraId: 'CAM-HTTP-01',
          intersectionId: 'mp-nagar',
          sequenceNumber: 102,
          measuredAtIso: new Date(Date.now() - 45_000).toISOString(),
        }),
      ),
    });
    assert.equal(staleResp.status, 422, `Expected 422 for stale telemetry, got ${staleResp.status}`);

    // 12d. Camera failure fallback -> HTTP 200 & activeSource SIMULATION
    const failResp = await fetch(`${baseUrl}/api/cv/telemetry/failure`, {
      method: 'POST',
      headers: sandboxHeaders,
      body: JSON.stringify({
        intersectionId: 'mp-nagar',
        cameraId: 'CAM-HTTP-01',
        status: 'disconnected',
        reason: 'Automated HTTP fallback test',
      }),
    });
    assert.equal(failResp.status, 200, `Expected 200 for camera failure fallback, got ${failResp.status}`);
    const failJson = (await failResp.json()) as {
      ingestion: { activeSource: string };
      snapshot: { predictiveControl?: { fallbackIntersections: string[] } };
    };
    assert.equal(failJson.ingestion.activeSource, 'SIMULATION');
    assert.ok(failJson.snapshot.predictiveControl?.fallbackIntersections.includes('mp-nagar'));

    // 12e. Camera vs Simulation Adaptive benchmark API -> HTTP 200
    const benchResp = await fetch(`${baseUrl}/api/benchmarks/camera-control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        seed: 42,
        demandMultiplier: 1.3,
        steps: 120,
        adaptiveMode: 'adaptive',
      }),
    });
    assert.equal(benchResp.status, 200, `Expected 200 for camera-control benchmark, got ${benchResp.status}`);
    const benchJson = (await benchResp.json()) as {
      telemetrySource: string;
      honestAssessment: string;
      dataSource: string;
    };
    assert.equal(benchJson.telemetrySource, 'DETERMINISTIC_SCENARIO');
    assert.equal(benchJson.dataSource, 'SIMULATED');
    assert.ok(benchJson.honestAssessment.length > 10);
  });

  console.log(`\nALL ${passed} MODULE 5 PREDICTIVE CONTROL CHECKS PASSED.`);
}

main().catch((err) => {
  console.error('MODULE 5 VERIFICATION FAILED:', err);
  process.exit(1);
});
