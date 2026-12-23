import assert from 'node:assert/strict';
import { BHOPAL_NETWORK } from '../src/traffic/bhopalNetwork.ts';
import { classifyCongestion } from '../src/simulation/algorithms.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import {
  buildStandardJunctionMetrics,
  buildStandardRoadMetrics,
  classifyStandardRoadStatus,
  computeEstimatedTravelTimeSec,
  congestionLevelToStatusLabel,
  evaluateNetworkDataQuality,
  formatTravelTimeSec,
  isObservationStale,
  isValidCoordinate,
  isValidFiniteNumber,
  isValidTimestampIso,
} from '../src/intelligence/dataQuality.ts';
import { summarizeRoadSegmentTraffic } from '../src/map/bhopalPlaceIntelligence.ts';
import { CITY_REGISTRY } from '../src/cities/cityRegistry.ts';

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    failed += 1;
  }
}

// 1. Basic validation primitives
test('validates finite numbers, coordinates, and timestamps', () => {
  assert.equal(isValidFiniteNumber(42), true);
  assert.equal(isValidFiniteNumber(NaN), false);
  assert.equal(isValidFiniteNumber(Infinity), false);
  assert.equal(isValidFiniteNumber('42'), false);

  assert.equal(isValidCoordinate(23.2599, 77.4126), true);
  assert.equal(isValidCoordinate(91, 77.4126), false);
  assert.equal(isValidCoordinate(23.2599, -181), false);
  assert.equal(isValidCoordinate(NaN, 77.4126), false);

  assert.equal(isValidTimestampIso('2026-12-22T10:00:00.000Z'), true);
  assert.equal(isValidTimestampIso('not-a-date'), false);
  assert.equal(isValidTimestampIso(null), false);
});

// 2. Stale observation detection
test('detects stale observations by age and timestamp', () => {
  const now = Date.parse('2026-12-22T10:01:00.000Z');
  assert.equal(
    isObservationStale({
      timestampIso: '2026-12-22T10:00:55.000Z',
      nowMs: now,
      thresholdSec: 15,
    }),
    false,
  );
  assert.equal(
    isObservationStale({
      timestampIso: '2026-12-22T10:00:30.000Z',
      nowMs: now,
      thresholdSec: 15,
    }),
    true,
  );
  assert.equal(isObservationStale({ telemetryAgeSec: 20, thresholdSec: 15 }), true);
  assert.equal(isObservationStale({ telemetryAgeSec: 5, thresholdSec: 15 }), false);
  assert.equal(isObservationStale({ timestampIso: null }), true);
});

// 3. Travel time & unit consistency
test('computes travel time strictly from meters and km/h without fabricating closed/invalid values', () => {
  // 1000m at 36 km/h (= 10 m/s) => 100s
  assert.equal(
    computeEstimatedTravelTimeSec({ lengthMeters: 1000, avgSpeedKmh: 36 }),
    100,
  );
  assert.equal(
    computeEstimatedTravelTimeSec({ lengthMeters: 1000, avgSpeedKmh: 0 }),
    null,
  );
  assert.equal(
    computeEstimatedTravelTimeSec({
      lengthMeters: 1000,
      avgSpeedKmh: 20,
      closed: true,
      closureSeverity: 'full',
    }),
    null,
  );
  assert.equal(
    computeEstimatedTravelTimeSec({
      lengthMeters: 1000,
      avgSpeedKmh: 20,
      closed: true,
      closureSeverity: 'partial',
    }),
    180,
  );
  assert.equal(formatTravelTimeSec(45), '45 s');
  assert.equal(formatTravelTimeSec(125), '2m 5s');
  assert.equal(formatTravelTimeSec(null), 'Unavailable');
});

// 4. Zero fabrication for missing segment metrics
test('missing segment metrics return Unavailable, never Smooth or speed limit', () => {
  const res = classifyStandardRoadStatus({ metrics: undefined, speedLimitKmh: 50 });
  assert.equal(res.status, 'Unavailable');
  assert.equal(res.level, null);
  assert.equal(res.occupancyPct, null);
  assert.equal(res.avgSpeedKmh, null);
});

// 5. Closed vs Severe distinction
test('distinguishes full closure from severe congestion', () => {
  assert.equal(
    congestionLevelToStatusLabel('gridlock', { closed: true, closureSeverity: 'full' }),
    'Closed',
  );
  assert.equal(
    congestionLevelToStatusLabel('gridlock', { closed: false }),
    'Severe',
  );
  assert.equal(congestionLevelToStatusLabel('heavy'), 'Heavy');
  assert.equal(congestionLevelToStatusLabel('moderate'), 'Moderate');
  assert.equal(congestionLevelToStatusLabel('free'), 'Smooth');
});

// 6. Cross-page consistency against live engine snapshot & bhopalPlaceIntelligence
test('identical snapshot produces identical road status, speed, and occupancy across modules', () => {
  const engine = new UrbanFlowSimulationEngine();
  engine.step(5);
  const snap = engine.getSnapshot();
  const bhopalCity = CITY_REGISTRY.getCity('bhopal') ?? CITY_REGISTRY.getDefaultCity();

  const stdRoads = buildStandardRoadMetrics(BHOPAL_NETWORK, snap, {
    telemetryAgeSec: 1,
    isTelemetryStale: false,
  });
  assert.equal(stdRoads.length, BHOPAL_NETWORK.segments.length);

  for (const seg of BHOPAL_NETWORK.segments) {
    const std = stdRoads.find((r) => r.segmentId === seg.id)!;
    const raw = snap.segmentMetrics[seg.id]!;
    const expectedLevel = classifyCongestion(
      raw.avgSpeedKmh,
      seg.speedLimitKmh,
      Math.max(raw.forwardOccupancyPct, raw.reverseOccupancyPct),
    );
    const mapSummary = summarizeRoadSegmentTraffic({
      segment: seg,
      city: bhopalCity,
      snapshot: snap,
      lastTelemetryAtIso: snap.timestampIso,
      telemetryAgeSec: 1,
      isTelemetryStale: false,
    });

    if (!raw.closed || raw.closureSeverity === 'partial') {
      assert.equal(
        std.congestionLevel,
        expectedLevel,
        `Road ${seg.id} congestionLevel mismatch vs algorithms.ts`,
      );
      assert.equal(
        std.avgSpeedKmh,
        Number(raw.avgSpeedKmh.toFixed(1)),
        `Road ${seg.id} speed mismatch`,
      );
      assert.equal(
        std.occupancyPct,
        Math.round(Math.max(raw.forwardOccupancyPct, raw.reverseOccupancyPct)),
        `Road ${seg.id} occupancy mismatch`,
      );
      assert.equal(
        mapSummary.congestionLevel,
        std.congestionLevel,
        `Road ${seg.id} MapPage vs Road Status page mismatch`,
      );
    }
  }
});

// 7. Honest junction metrics (never fabricate per-junction wait time)
test('junction metrics never fabricate per-junction wait time and preserve provenance', () => {
  const engine = new UrbanFlowSimulationEngine();
  engine.step(3);
  const snap = engine.getSnapshot();
  const junctions = buildStandardJunctionMetrics(BHOPAL_NETWORK, snap, {
    telemetryAgeSec: 1,
    isTelemetryStale: false,
  });
  assert.equal(junctions.length, BHOPAL_NETWORK.intersections.length);
  for (const j of junctions) {
    assert.equal(j.avgWaitTimeSec, null);
    assert.equal(j.provenance, 'Simulated Traffic');
    assert.ok(j.occupancyPct !== null && j.occupancyPct >= 0 && j.occupancyPct <= 100);
  }
});

// 8. Data Quality Engine catches injected anomalies without fabricating % scores
test('data quality engine detects invalid coords, negative counts, impossible speed, duplicate IDs, missing refs, stale ts', () => {
  const engine = new UrbanFlowSimulationEngine();
  engine.step(2);
  const snap = engine.getSnapshot();

  const healthyReport = evaluateNetworkDataQuality(BHOPAL_NETWORK, snap, {
    wsConnected: true,
    telemetryAgeSec: 2,
    isTelemetryStale: false,
    historyLength: 3,
  });
  assert.equal(healthyReport.overallStatus, 'Healthy');
  assert.equal(healthyReport.roadsWithMetrics, BHOPAL_NETWORK.segments.length);
  assert.equal(healthyReport.junctionsWithSignals, BHOPAL_NETWORK.intersections.length);
  assert.equal(healthyReport.issues.length, 0);

  // Inject anomalies into a cloned snapshot + network
  const badNet = {
    ...BHOPAL_NETWORK,
    intersections: [
      ...BHOPAL_NETWORK.intersections,
      { ...BHOPAL_NETWORK.intersections[0], lat: 999 }, // duplicate ID + invalid lat
    ],
    segments: [
      ...BHOPAL_NETWORK.segments,
      {
        ...BHOPAL_NETWORK.segments[0],
        id: 'bad-seg-ref',
        fromId: 'non-existent-junction',
      },
    ],
  };
  const firstSegId = BHOPAL_NETWORK.segments[0].id;
  const badSnap = {
    ...snap,
    timestampIso: 'invalid-iso',
    segmentMetrics: {
      ...snap.segmentMetrics,
      [firstSegId]: {
        ...snap.segmentMetrics[firstSegId],
        vehicleCount: -5,
        avgSpeedKmh: 280,
      },
    },
  };

  const badReport = evaluateNetworkDataQuality(badNet, badSnap, {
    wsConnected: false,
    telemetryAgeSec: 30,
    isTelemetryStale: true,
  });
  assert.equal(badReport.overallStatus, 'Warning');
  const categories = new Set(badReport.issues.map((i) => i.category));
  assert.ok(categories.has('duplicate_id'));
  assert.ok(categories.has('invalid_coords'));
  assert.ok(categories.has('invalid_junction_ref'));
  assert.ok(categories.has('missing_timestamp'));
  assert.ok(categories.has('negative_count'));
  assert.ok(categories.has('impossible_speed'));
  assert.ok(categories.has('missing_metrics'));
});

console.log(`\nDATA INTELLIGENCE SUITE: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
