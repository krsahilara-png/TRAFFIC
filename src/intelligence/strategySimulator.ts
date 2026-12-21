import { UrbanFlowSimulationEngine } from '../simulation/trafficEngine.ts';
import { BHOPAL_NETWORK } from '../traffic/bhopalNetwork.ts';
import type { CardinalDirection, SignalControlMode } from '../types/traffic.ts';
import type { TwinScenarioKey } from './twinScenarios.ts';

export interface StrategyComparisonItem {
  mode: SignalControlMode;
  label: string;
  honestSubtitle: string;
  avgWaitSec: number;
  avgQueue: number;
  maxQueue: number;
  avgSpeedKmh: number;
  avgTravelTimeSec: number;
  completedTrips: number;
  throughputPerMin: number;
  spillbackEvents: number;
  congestionPct: number;
  approachWaitingDemand: Record<CardinalDirection, number>;
  signalTimingSummary: string;
  deltaVsFixedWaitPct: number;
  deltaVsFixedQueuePct: number;
  explanation: string;
}

export interface FourStrategyComparisonReport {
  scenarioKey: TwinScenarioKey;
  scenarioLabel: string;
  demandMultiplier: number;
  closureSegmentId: string | null;
  closureSegmentName: string | null;
  seed: number;
  steps: number;
  strategies: StrategyComparisonItem[];
  bestWaitMode: SignalControlMode;
  dataSource: 'SHADOW_MODE';
  methodologyNote: string;
  safetyDisclaimer: string;
  generatedAtIso: string;
}

const REFERENCE_CORRIDOR_KM = 2.2;

const STRATEGY_META: Array<{
  mode: SignalControlMode;
  label: string;
  honestSubtitle: string;
  signalTimingSummary: string;
}> = [
  {
    mode: 'fixed',
    label: 'Fixed-Time Baseline',
    honestSubtitle: 'Pre-timed alternating cycle without queue feedback',
    signalTimingSummary: 'Fixed 30s green / YELLOW 3s / ALL_RED 2s',
  },
  {
    mode: 'adaptive',
    label: 'Adaptive Queue Control',
    honestSubtitle: 'Adjusts green splits dynamically from live queue demand',
    signalTimingSummary: '15–55s bounded green / YELLOW 3s / ALL_RED 2s',
  },
  {
    mode: 'coordinated',
    label: 'Coordinated Green Wave',
    honestSubtitle: 'Synchronizes offsets along Bhopal corridors with spillback guard',
    signalTimingSummary: '15–55s coordinated offsets / spillback floor 15s',
  },
  {
    mode: 'drl_experimental',
    label: 'Experimental DRL Heuristic',
    honestSubtitle: 'Research heuristic ONLY — NOT a trained reinforcement learning policy',
    signalTimingSummary: '15–55s experimental policy proxy (Shadow Mode)',
  },
];

const SCENARIO_PARAMS: Record<
  TwinScenarioKey,
  { label: string; demandMultiplier: number; applyClosure: boolean; dispatchEmergency: boolean }
> = {
  normal: { label: 'Normal Traffic', demandMultiplier: 1.0, applyClosure: false, dispatchEmergency: false },
  high_demand: { label: 'High Demand (1.6x)', demandMultiplier: 1.6, applyClosure: false, dispatchEmergency: false },
  peak_hour: { label: 'Peak-Hour Surge (1.85x)', demandMultiplier: 1.85, applyClosure: false, dispatchEmergency: false },
  road_closure: { label: 'Road Closure', demandMultiplier: 1.15, applyClosure: true, dispatchEmergency: false },
  emergency_vehicle: { label: 'Emergency Vehicle', demandMultiplier: 1.15, applyClosure: false, dispatchEmergency: true },
};

function pctDelta(val: number, base: number): number {
  if (base <= 0.01) return 0;
  return Math.round(((val - base) / base) * 1000) / 10;
}

/**
 * Compares all 4 signal control strategies on strictly identical seed, steps, demand, and closures
 * inside isolated in-memory Shadow Mode engines. Never hides negative outcomes.
 */
export function runFourStrategyComparison(params: {
  scenarioKey?: TwinScenarioKey;
  seed?: number;
  steps?: number;
  closureSegmentId?: string;
}): FourStrategyComparisonReport {
  const scenarioKey: TwinScenarioKey =
    params.scenarioKey && params.scenarioKey in SCENARIO_PARAMS
      ? params.scenarioKey
      : 'normal';
  const sc = SCENARIO_PARAMS[scenarioKey];
  const seed = Number.isFinite(params.seed) ? Math.floor(params.seed!) : 202612;
  const steps = Math.max(20, Math.min(120, Math.floor(params.steps ?? 60)));

  const closureSegId =
    sc.applyClosure
      ? params.closureSegmentId && BHOPAL_NETWORK.segments.some((s) => s.id === params.closureSegmentId)
        ? params.closureSegmentId
        : 'seg-board-mpnagar'
      : null;
  const closureSegmentName = closureSegId
    ? BHOPAL_NETWORK.segments.find((s) => s.id === closureSegId)?.name ?? closureSegId
    : null;

  const rawRuns = STRATEGY_META.map((meta) => {
    const engine = new UrbanFlowSimulationEngine(seed);
    engine.setControlMode(meta.mode);
    engine.demandMultiplier = sc.demandMultiplier;
    if (closureSegId) {
      engine.setClosedSegments([
        { segmentId: closureSegId, reason: 'Strategy comparison closure', severity: 'full' },
      ]);
    }
    if (sc.dispatchEmergency) {
      engine.dispatchEmergency({
        unitCode: 'AMB-STRAT-108',
        vehicleType: 'ambulance',
        originId: 'aiims-bhopal',
        destinationId: 'roshanpura',
      });
    }

    let waitSum = 0;
    let queueSum = 0;
    let maxQueue = 0;
    let speedSum = 0;
    let occSum = 0;

    for (let i = 0; i < steps; i++) {
      engine.step(1);
      const snap = engine.getSnapshot();
      waitSum += snap.summary.avgWaitSec;
      queueSum += snap.summary.totalQueued;
      if (snap.summary.totalQueued > maxQueue) maxQueue = snap.summary.totalQueued;
      speedSum += snap.summary.avgSpeedKmh;
      const sigVals = Object.values(snap.signals);
      occSum +=
        sigVals.length > 0
          ? sigVals.reduce((a, b) => a + b.occupancyPct, 0) / sigVals.length
          : 0;
    }

    const finalSnap = engine.getSnapshot();
    const avgWaitSec = Math.round((waitSum / steps) * 10) / 10;
    const avgQueue = Math.round((queueSum / steps) * 10) / 10;
    const avgSpeedKmh = Math.round((speedSum / steps) * 10) / 10;
    const congestionPct = Math.round(occSum / steps);
    const avgTravelTimeSec =
      Math.round((((REFERENCE_CORRIDOR_KM / Math.max(4, avgSpeedKmh)) * 3600) + avgWaitSec) * 10) / 10;
    const throughputPerMin =
      Math.round((finalSnap.summary.completedTrips / Math.max(1, steps / 60)) * 10) / 10;

    const approachWaitingDemand: Record<CardinalDirection, number> = { N: 0, S: 0, E: 0, W: 0 };
    for (const sig of Object.values(finalSnap.signals)) {
      approachWaitingDemand.N += sig.directionalCounts.N;
      approachWaitingDemand.S += sig.directionalCounts.S;
      approachWaitingDemand.E += sig.directionalCounts.E;
      approachWaitingDemand.W += sig.directionalCounts.W;
    }

    return {
      ...meta,
      avgWaitSec,
      avgQueue,
      maxQueue,
      avgSpeedKmh,
      avgTravelTimeSec,
      completedTrips: finalSnap.summary.completedTrips,
      throughputPerMin,
      spillbackEvents: finalSnap.summary.spillbackEvents,
      congestionPct,
      approachWaitingDemand,
    };
  });

  const fixed = rawRuns[0];
  const strategies: StrategyComparisonItem[] = rawRuns.map((r) => {
    const deltaWait = pctDelta(r.avgWaitSec, fixed.avgWaitSec);
    const deltaQueue = pctDelta(r.avgQueue, fixed.avgQueue);

    let explanation: string;
    if (r.mode === 'fixed') {
      explanation = 'Reference baseline with rigid cycle splits regardless of queue imbalance.';
    } else if (deltaWait < -2) {
      explanation = `Reduced average wait by ${Math.abs(deltaWait)}% vs Fixed-Time under identical ${sc.label} conditions.`;
    } else if (deltaWait > 2) {
      explanation = `Increased average wait by +${deltaWait}% vs Fixed-Time — short-window clearance overhead or phasing offsets outweighed gains here.`;
    } else {
      explanation = `Within ±2% of Fixed-Time (${deltaWait >= 0 ? '+' : ''}${deltaWait}% wait); run longer horizon (90–120 steps) to separate steady-state performance.`;
    }
    if (r.mode === 'drl_experimental') {
      explanation += ' Note: experimental heuristic proxy, not trained RL.';
    }

    return {
      ...r,
      deltaVsFixedWaitPct: deltaWait,
      deltaVsFixedQueuePct: deltaQueue,
      explanation,
    };
  });

  const bestWaitMode = [...strategies].sort(
    (a, b) => a.avgWaitSec - b.avgWaitSec || a.avgQueue - b.avgQueue,
  )[0].mode;

  return {
    scenarioKey,
    scenarioLabel: sc.label,
    demandMultiplier: sc.demandMultiplier,
    closureSegmentId: closureSegId,
    closureSegmentName,
    seed,
    steps,
    strategies,
    bestWaitMode,
    dataSource: 'SHADOW_MODE',
    methodologyNote: `Identical seed (${seed}), horizon (${steps} steps), demand (${sc.demandMultiplier}x), and standardized ${REFERENCE_CORRIDOR_KM} km travel-time index across all 4 strategies.`,
    safetyDisclaimer:
      'Shadow Mode simulation comparison only. Outcomes are not manufactured and negative deltas are shown explicitly. SAFETY_BLOCK prohibits physical controller actuation.',
    generatedAtIso: new Date().toISOString(),
  };
}
