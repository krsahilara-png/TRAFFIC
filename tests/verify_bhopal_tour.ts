import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BHOPAL_CITY_DEFINITION } from '../src/cities/cityRegistry.ts';
import { BHOPAL_NETWORK } from '../src/traffic/bhopalNetwork.ts';
import { computeRoute } from '../src/simulation/algorithms.ts';
import { UrbanFlowSimulationEngine } from '../src/simulation/trafficEngine.ts';
import {
  TOUR_STEPS,
  TOUR_STEP_COUNT,
  computeCorridorFocusBounds,
  getCongestionBandMeta,
  getTourStorageKey,
  markTourCompleted,
  markTourDismissed,
  readTourProgress,
  saveTourProgress,
  shouldAutoLaunchTour,
} from '../src/tour/tourStorage.ts';

function runCheck(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve(fn()).then(() => {
    console.log(`PASS | ${name}`);
  });
}

function installMockWindowStorage() {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
  };
  (globalThis as Record<string, unknown>).window = { localStorage: mockStorage };
  return store;
}

async function main() {
  console.log('=== UrbanFlow Bhopal Network Tour Verification ===\n');

  await runCheck('1. Defines exact 7 guided tour steps in canonical sequence', () => {
    assert.equal(TOUR_STEP_COUNT, 7);
    assert.deepEqual(
      TOUR_STEPS.map((s) => s.key),
      ['arrival', 'map', 'intersection', 'signal', 'corridor', 'emergency', 'handoff'],
    );
  });

  await runCheck('2. Persists first-run auto-launch, dismissal, and completion per user in localStorage', () => {
    const store = installMockWindowStorage();
    assert.equal(getTourStorageKey(null), 'urbanflow_bhopal_tour_v1:guest');
    assert.equal(getTourStorageKey('uid-op-01'), 'urbanflow_bhopal_tour_v1:uid-op-01');

    assert.equal(shouldAutoLaunchTour(null), true);
    assert.equal(shouldAutoLaunchTour('uid-op-01'), true);

    saveTourProgress('uid-op-01', { lastStep: 3 });
    assert.equal(readTourProgress('uid-op-01')?.lastStep, 3);
    assert.equal(shouldAutoLaunchTour('uid-op-01'), true);

    markTourDismissed('uid-op-01', 4);
    assert.equal(shouldAutoLaunchTour('uid-op-01'), false);
    assert.equal(shouldAutoLaunchTour('uid-op-02'), true);

    markTourCompleted(null);
    assert.equal(shouldAutoLaunchTour(null), false);
    assert.equal(readTourProgress(null)?.completed, true);

    store.clear();
    delete (globalThis as Record<string, unknown>).window;
  });

  await runCheck('3. Congestion band mapping enforces exact semantic colors', () => {
    assert.deepEqual(getCongestionBandMeta(20).colorHex, '#22C55E');
    assert.equal(getCongestionBandMeta(20).label, 'Free');
    assert.deepEqual(getCongestionBandMeta(55).colorHex, '#EAB308');
    assert.equal(getCongestionBandMeta(55).label, 'Moderate');
    assert.deepEqual(getCongestionBandMeta(72).colorHex, '#F97316');
    assert.equal(getCongestionBandMeta(72).label, 'Heavy');
    assert.deepEqual(getCongestionBandMeta(91).colorHex, '#DC2626');
    assert.equal(getCongestionBandMeta(91).label, 'Severe');
  });

  await runCheck('4. Computes valid Bhopal focus bounds for all 5 arterial corridors', () => {
    for (const corridor of BHOPAL_CITY_DEFINITION.corridors) {
      const bounds = computeCorridorFocusBounds(corridor, BHOPAL_NETWORK);
      assert.ok(bounds, `Expected bounds for corridor ${corridor.id}`);
      const [[minLat, minLng], [maxLat, maxLng]] = bounds;
      assert.ok(minLat < maxLat && minLng < maxLng);
      assert.ok(minLat >= BHOPAL_CITY_DEFINITION.bounds.minLat - 0.05);
      assert.ok(maxLat <= BHOPAL_CITY_DEFINITION.bounds.maxLat + 0.05);
    }
  });

  await runCheck('5. Computes real A* and Dijkstra emergency corridor routes across Bhopal nodes', () => {
    const engine = new UrbanFlowSimulationEngine(202604);
    for (let i = 0; i < 8; i += 1) engine.step();
    const snapshot = engine.getSnapshot();

    const pairs: [string, string][] = [
      ['lalghati', 'aiims-bhopal'],
      ['bhopal-jn', 'aiims-bhopal'],
      ['roshanpura', 'bhel-govindpura'],
    ];

    for (const [originId, destinationId] of pairs) {
      for (const algorithm of ['astar', 'dijkstra'] as const) {
        const route = computeRoute({
          originId,
          destinationId,
          algorithm,
          segmentMetrics: snapshot.segmentMetrics,
          signals: snapshot.signals,
          graph: BHOPAL_NETWORK,
        });
        assert.equal(route.reachable, true, `${algorithm} ${originId} -> ${destinationId}`);
        assert.ok(route.nodeIds.length >= 2);
        assert.ok(route.segmentIds.length >= 1);
        assert.ok(route.predictedEtaSeconds > 0);
      }
    }

    assert.ok((snapshot.cityWideCoordination?.corridorPlans.length ?? 0) >= 5);
  });

  await runCheck('6. Enforces Bhopal-only scope, safety invariants, and zero banned patterns', async () => {
    const root = process.cwd();
    const tourSrc = await fs.readFile(path.join(root, 'src/tour/BhopalNetworkTour.tsx'), 'utf8');
    const storageSrc = await fs.readFile(path.join(root, 'src/tour/tourStorage.ts'), 'utf8');
    const shellSrc = await fs.readFile(path.join(root, 'src/components/CommandShell.tsx'), 'utf8');
    const overviewSrc = await fs.readFile(path.join(root, 'src/pages/OverviewPage.tsx'), 'utf8');
    const appSrc = await fs.readFile(path.join(root, 'src/App.tsx'), 'utf8');

    for (const src of [tourSrc, storageSrc]) {
      assert.equal(/indore|jaipur/i.test(src), false, 'Tour modules must remain strictly Bhopal-only');
      assert.equal(/border-l-2|border-l-4/.test(src), false, 'No thick left accent stripes');
      assert.equal(/animate-pulse/.test(src), false, 'No decorative pulse animations in tour');
    }

    for (const src of [tourSrc, storageSrc, shellSrc, overviewSrc, appSrc]) {
      assert.equal(/window\.alert\(|window\.open\(/.test(src), false, 'Avoid window.alert/open');
    }

    assert.ok(tourSrc.includes('SAFETY_BLOCK'), 'Tour Step 4 must state SAFETY_BLOCK shadow lock');
    assert.ok(tourSrc.includes('prefers-reduced-motion'), 'Tour must respect prefers-reduced-motion');
    assert.ok(tourSrc.includes("removeEventListener('keydown'"), 'Tour must clean up keydown listener');
    assert.ok(tourSrc.includes("removeEventListener('wheel'"), 'Tour must clean up wheel listener');
    assert.ok(overviewSrc.includes('Take the tour'), 'OverviewPage must expose Take the tour button');
    assert.ok(shellSrc.includes('Open Bhopal Network Tour'), 'CommandShell must expose ? tour trigger');
    assert.ok(shellSrc.includes('STALE TELEMETRY'), 'Preserve existing CommandShell telemetry invariant');
    assert.ok(appSrc.includes("window.location.pathname === '/tour'"), 'App must support /tour route');
  });

  console.log('\nAll Bhopal Network Tour verification checks passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
