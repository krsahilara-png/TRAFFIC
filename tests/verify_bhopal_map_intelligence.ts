import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BHOPAL_CITY_DEFINITION } from '../src/cities/cityRegistry.ts';
import {
  CONGESTION_HEX_COLORS,
  PLACE_COVERAGE_DISCLAIMER,
  UNMATCHED_LOCATION_MESSAGE,
  buildBhopalPlaceCatalog,
  buildCitywidePlaceEntry,
  compareBhopalAreas,
  searchBhopalPlaces,
  summarizeNetworkCongestionCounts,
  summarizePlaceTraffic,
  summarizeRoadSegmentTraffic,
} from '../src/map/bhopalPlaceIntelligence.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import { classifyCongestion } from '../src/simulation/algorithms.ts';
import type { SimulationSnapshot } from '../src/types/traffic.ts';

function runCheck(name: string, fn: () => void): void {
  fn();
  console.log(`PASS | ${name}`);
}

async function main() {
  console.log('=== UrbanFlow Bhopal Geospatial & Place-Wise Map Intelligence Verification ===\n');

  const catalog = buildBhopalPlaceCatalog(BHOPAL_CITY_DEFINITION);

  runCheck('1. Preserves all 14 Bhopal intersections, 20 road segments & 5 corridors with valid coordinates', () => {
    assert.equal(BHOPAL_CITY_DEFINITION.intersections.length, 14);
    assert.equal(BHOPAL_CITY_DEFINITION.segments.length, 20);
    assert.equal(BHOPAL_CITY_DEFINITION.corridors.length, 5);
    assert.equal(BHOPAL_CITY_DEFINITION.zones.length, 5);

    const segPlaces = catalog.filter((p) => p.kind === 'segment');
    const intPlaces = catalog.filter((p) => p.kind === 'intersection');
    const corrPlaces = catalog.filter((p) => p.kind === 'corridor');
    const zonePlaces = catalog.filter((p) => p.kind === 'zone');

    assert.equal(segPlaces.length, 20);
    assert.equal(intPlaces.length, 14);
    assert.equal(corrPlaces.length, 5);
    assert.equal(zonePlaces.length, 5);

    // Every segment has >=2 valid waypoints inside Bhopal bounds
    for (const seg of BHOPAL_CITY_DEFINITION.segments) {
      assert.ok(seg.waypoints.length >= 2, `Segment ${seg.id} must have >=2 waypoints`);
      for (const [lat, lng] of seg.waypoints) {
        assert.ok(
          lat >= BHOPAL_CITY_DEFINITION.bounds.minLat &&
            lat <= BHOPAL_CITY_DEFINITION.bounds.maxLat &&
            lng >= BHOPAL_CITY_DEFINITION.bounds.minLng &&
            lng <= BHOPAL_CITY_DEFINITION.bounds.maxLng,
          `Segment ${seg.id} waypoint (${lat}, ${lng}) must stay inside Bhopal bounds`,
        );
      }
    }
  });

  runCheck('2. Place search finds verified Bhopal localities and honestly rejects unmonitored/non-Bhopal names', () => {
    const mpNagar = searchBhopalPlaces('MP Nagar', catalog);
    assert.ok(mpNagar.length > 0 && mpNagar[0].name.includes('MP Nagar'));

    const arera = searchBhopalPlaces('Arera Colony', catalog);
    assert.ok(arera.length > 0 && arera[0].name.includes('Arera Colony'));

    const kolar = searchBhopalPlaces('Kolar Road', catalog);
    assert.ok(kolar.length > 0 && kolar[0].name.includes('Kolar Road'));

    const newMarket = searchBhopalPlaces('New Market', catalog);
    assert.ok(newMarket.length > 0 && newMarket[0].name.includes('New Market'));

    const ttNagar = searchBhopalPlaces('TT Nagar', catalog);
    assert.ok(ttNagar.length > 0 && ttNagar[0].name.includes('TT Nagar'));

    const shahpura = searchBhopalPlaces('Shahpura', catalog);
    assert.ok(shahpura.length > 0 && shahpura[0].name.includes('Shahpura'));

    // Unmonitored localities and non-Bhopal cities must NOT return fake coordinates
    assert.equal(searchBhopalPlaces('Bittan Market', catalog).length, 0);
    assert.equal(searchBhopalPlaces('Indore', catalog).length, 0);
    assert.equal(searchBhopalPlaces('Jaipur', catalog).length, 0);
    assert.equal(
      UNMATCHED_LOCATION_MESSAGE,
      'Location not available in current Bhopal network coverage.',
    );
  });

  runCheck('3. Congestion colors and simulation thresholds match specification', () => {
    assert.equal(CONGESTION_HEX_COLORS.free, '#22C55E');
    assert.equal(CONGESTION_HEX_COLORS.moderate, '#EAB308');
    assert.equal(CONGESTION_HEX_COLORS.heavy, '#F97316');
    assert.equal(CONGESTION_HEX_COLORS.gridlock, '#DC2626');

    assert.equal(classifyCongestion(48, 50, 10), 'free');
    assert.equal(classifyCongestion(32, 50, 35), 'moderate');
    assert.equal(classifyCongestion(20, 50, 62), 'heavy');
    assert.equal(classifyCongestion(8, 50, 88), 'gridlock');
  });

  runCheck('4. Area aggregation deduplicates vehicles strictly and distinguishes unavailable vs zero', () => {
    const eng = new UrbanFlowSimulationEngine(202604, 'coordinated', undefined, 1_770_000_000_000);
    for (let i = 0; i < 15; i++) eng.step(1);
    const snap = eng.getSnapshot();

    const mpNagar = searchBhopalPlaces('MP Nagar', catalog)[0];
    assert.ok(mpNagar);

    // Inject a duplicate vehicle ID reference across snapshot.vehicles to prove Set<id> deduplication
    const targetSegId = mpNagar.segmentIds[0];
    const clonedSnap: SimulationSnapshot = {
      ...snap,
      vehicles: [
        ...snap.vehicles,
        {
          id: 'veh-dedup-probe',
          vehicleClass: 'car',
          pcuWeight: 1,
          segmentId: targetSegId,
          direction: 'forward',
          progress: 0.5,
          speedKmh: 28,
          maxSpeedKmh: 50,
          waitSeconds: 0,
          travelSeconds: 5,
          routeNodeIds: ['board-office', 'mp-nagar'],
          routeIndex: 0,
          lat: 23.231,
          lng: 77.433,
          headingDeg: 135,
          isEmergency: false,
        },
        {
          id: 'veh-dedup-probe',
          vehicleClass: 'car',
          pcuWeight: 1,
          segmentId: mpNagar.segmentIds[1] ?? targetSegId,
          direction: 'reverse',
          progress: 0.4,
          speedKmh: 25,
          maxSpeedKmh: 50,
          waitSeconds: 0,
          travelSeconds: 6,
          routeNodeIds: ['mp-nagar', 'board-office'],
          routeIndex: 0,
          lat: 23.232,
          lng: 77.434,
          headingDeg: 315,
          isEmergency: false,
        },
      ],
    };

    const summary = summarizePlaceTraffic({
      place: mpNagar,
      city: BHOPAL_CITY_DEFINITION,
      snapshot: clonedSnap,
      lastTelemetryAtIso: clonedSnap.timestampIso,
      telemetryAgeSec: 1,
      isTelemetryStale: false,
    });

    const expectedUniqueVehicles = new Set(
      clonedSnap.vehicles
        .filter((v) => mpNagar.segmentIds.includes(v.segmentId))
        .map((v) => v.id),
    ).size;

    assert.equal(summary.totalVehicles, expectedUniqueVehicles);
    assert.equal(summary.vehicleDeduplicationMethod, 'vehicle_id_set');
    assert.equal(summary.disclaimer, PLACE_COVERAGE_DISCLAIMER);
    assert.ok(summary.speedDisplayLabel.includes('Estimated (uncalibrated)'));
    assert.equal(summary.confidencePct, null);

    // Unavailable snapshot must produce null metrics, NOT fake zeros
    const unavailable = summarizePlaceTraffic({
      place: mpNagar,
      city: BHOPAL_CITY_DEFINITION,
      snapshot: null,
      lastTelemetryAtIso: null,
      telemetryAgeSec: 0,
      isTelemetryStale: false,
    });
    assert.equal(unavailable.overallCongestion, null);
    assert.equal(unavailable.totalVehicles, null);
    assert.equal(unavailable.averageQueueVehicles, null);
    assert.equal(unavailable.speedDisplayLabel, 'Unavailable');

    // Network-wide summary covers all 20 segments
    const counts = summarizeNetworkCongestionCounts(BHOPAL_CITY_DEFINITION, snap);
    assert.equal(counts.total, 20);
    assert.equal(counts.free + counts.moderate + counts.heavy + counts.gridlock + counts.unavailable, 20);
  });

  runCheck('5. Road detail summary respects uncalibrated speed rules and stale telemetry flags', () => {
    const eng = new UrbanFlowSimulationEngine(202604, 'adaptive', undefined, 1_770_000_000_000);
    eng.step(5);
    const snap = eng.getSnapshot();
    const seg = BHOPAL_CITY_DEFINITION.segments[0];

    const detail = summarizeRoadSegmentTraffic({
      segment: seg,
      city: BHOPAL_CITY_DEFINITION,
      snapshot: snap,
      lastTelemetryAtIso: snap.timestampIso,
      telemetryAgeSec: 18,
      isTelemetryStale: true,
    });

    assert.equal(detail.isStale, true);
    assert.equal(detail.calibratedAvgSpeedKmh, null);
    assert.ok(detail.speedDisplayLabel.includes('Estimated (uncalibrated)'));
    assert.equal(detail.dataSource, 'SIMULATED');
    assert.equal(detail.confidencePct, null);
    assert.ok(Array.isArray(detail.connectedCorridors));
  });

  runCheck('6. Area comparison emits explicit coverage disparity & stale warnings', () => {
    const eng = new UrbanFlowSimulationEngine(202604, 'coordinated', undefined, 1_770_000_000_000);
    eng.step(5);
    const snap = eng.getSnapshot();

    const mpNagar = searchBhopalPlaces('MP Nagar', catalog)[0];
    const kolar = searchBhopalPlaces('Kolar Road', catalog)[0];

    const sumA = summarizePlaceTraffic({
      place: mpNagar,
      city: BHOPAL_CITY_DEFINITION,
      snapshot: snap,
      lastTelemetryAtIso: snap.timestampIso,
      telemetryAgeSec: 15,
      isTelemetryStale: true,
    });
    const sumB = summarizePlaceTraffic({
      place: kolar,
      city: BHOPAL_CITY_DEFINITION,
      snapshot: snap,
      lastTelemetryAtIso: snap.timestampIso,
      telemetryAgeSec: 15,
      isTelemetryStale: true,
    });

    assert.ok(sumA.mostCongestedRoads.length > 0 && sumA.mostCongestedRoads.length <= 4);
    assert.ok(sumA.nearbyIntersections.length > 0);

    const citywide = summarizePlaceTraffic({
      place: buildCitywidePlaceEntry(BHOPAL_CITY_DEFINITION),
      city: BHOPAL_CITY_DEFINITION,
      snapshot: snap,
      lastTelemetryAtIso: snap.timestampIso,
      telemetryAgeSec: 1,
      isTelemetryStale: false,
    });
    assert.equal(citywide.monitoredRoadCount, 20);
    assert.equal(citywide.monitoredIntersectionCount, 14);
    assert.equal(citywide.mostCongestedRoads.length, 4);

    const cmp = compareBhopalAreas(sumA, sumB);
    assert.equal(cmp.coverageDiffers, true);
    assert.equal(cmp.anyStale, true);
    assert.ok(cmp.warnings.some((w) => w.includes('Monitored coverage differs')));
    assert.ok(cmp.warnings.some((w) => w.toLowerCase().includes('stale')));
  });

  // 7. Source-level invariants across MapPage & BhopalMap
  const root = process.cwd();
  const [bhopalMapSrc, mapPageSrc] = await Promise.all([
    fs.readFile(path.join(root, 'src/map/BhopalMap.tsx'), 'utf8'),
    fs.readFile(path.join(root, 'src/pages/MapPage.tsx'), 'utf8'),
  ]);

  runCheck('7. BhopalMap & MapPage maintain Bhopal-only scope, Phase 14 rules, tile safety, and redesigned UX', () => {
    assert.ok(bhopalMapSrc.includes('maxBounds'));
    assert.ok(bhopalMapSrc.includes('minZoom: 11'));
    assert.ok(!/cartocdn\.com|basemaps\.cartocdn/i.test(bhopalMapSrc));
    assert.ok(bhopalMapSrc.includes('STALE TELEMETRY'));
    assert.ok(bhopalMapSrc.includes('selectedAreaLabel'));

    // Phase 14 D5 dynamic registry guard & Bhopal-only operational scope
    assert.ok(mapPageSrc.includes('CITY_REGISTRY'));
    assert.ok(!mapPageSrc.includes('BHOPAL_CORRIDORS'));
    assert.ok(!mapPageSrc.includes('CORRIDOR_BY_ID'));
    assert.ok(!mapPageSrc.includes('includeNonOperational: true'));
    assert.ok(!bhopalMapSrc.includes('includeNonOperational: true'));

    // Redesigned GIS command-center layout & interaction flow
    assert.ok(mapPageSrc.includes("useState<InspectorTab>('place')"));
    assert.ok(mapPageSrc.includes('placeholder="Search Bhopal locality, road or junction..."'));
    assert.ok(mapPageSrc.includes('Back to Bhopal Network'));
    assert.ok(mapPageSrc.includes('md:col-span-7 lg:col-span-8'));
    assert.ok(mapPageSrc.includes('md:col-span-5 lg:col-span-4'));
    assert.ok(mapPageSrc.includes('1. Congestion Distribution'));
    assert.ok(mapPageSrc.includes('2. Most Congested Monitored Roads'));
    assert.ok(mapPageSrc.includes('3. Road-Wise Traffic List'));
    assert.ok(mapPageSrc.includes('4. Nearby Monitored Intersections'));
  });

  console.log('\nPassed all 7 Bhopal geospatial & place-wise map intelligence checks.');
}

main().catch((err) => {
  console.error('Verification failed:', err);
  process.exitCode = 1;
});
