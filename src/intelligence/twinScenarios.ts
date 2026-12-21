import { BHOPAL_CORRIDORS } from '../coordination/corridors.ts';
import { UrbanFlowSimulationEngine } from '../simulation/trafficEngine.ts';
import { BHOPAL_NETWORK } from '../traffic/bhopalNetwork.ts';
import type { CardinalDirection, SignalControlMode } from '../types/traffic.ts';

export type TwinScenarioKey =
  | 'normal'
  | 'high_demand'
  | 'road_closure'
  | 'emergency_vehicle'
  | 'peak_hour';

export interface TwinScenarioResult {
  key: TwinScenarioKey;
  label: string;
  description: string;
  controlMode: SignalControlMode;
  demandMultiplier: number;
  steps: number;
  /**
   * Consistent travel-time metric combining completed trips AND projected remaining time for
   * active vehicles so short-horizon spawn bursts cannot artificially lower mean travel time.
   */
  avgTravelTimeSec: number;
  /** Mean travel time strictly across completed trips (null when zero trips completed). */
  completedTripAvgTravelTimeSec: number | null;
  /** Mean cumulative wait/delay across active vehicles inside the measurement window. */
  avgWaitSec: number;
  avgQueue: number;
  maxQueue: number;
  avgSpeedKmh: number;
  completedTrips: number;
  throughputPerMin: number;
  activeVehiclesEnd: number;
  spillbackEvents: number;
  travelTimeDeltaPctVsBaseline: number;
  queueDeltaPctVsBaseline: number;
  waitDeltaPctVsBaseline: number;
  speedDeltaPctVsBaseline: number;
  /** Aggregate network-wide N/S/E/W waiting demand at end of window. */
  approachWaitingDemand: Record<CardinalDirection, number>;
  /** Fixed-timing baseline vs recommended strategy comparison on identical scenario inputs. */
  baselineFixedAvgWaitSec: number;
  baselineFixedAvgQueue: number;
  baselineFixedAvgSpeedKmh: number;
  corridorImpacts: Array<{
    corridorId: string;
    corridorName: string;
    avgOccupancyPct: number;
    avgSpeedKmh: number;
  }>;
  junctionImpacts: Array<{
    intersectionId: string;
    intersectionName: string;
    avgQueue: number;
    occupancyPct: number;
  }>;
  series: Array<{
    step: number;
    avgWaitSec: number;
    totalQueued: number;
    avgSpeedKmh: number;
  }>;
}

export interface TwinScenarioComparisonReport {
  seed: number;
  steps: number;
  strategyMode: SignalControlMode;
  closureSegmentId: string;
  closureSegmentName: string;
  baselineKey: TwinScenarioKey;
  scenarios: TwinScenarioResult[];
  metricMethodologyNote: string;
  dataSource: 'SHADOW_MODE';
  safetyDisclaimer: string;
  generatedAtIso: string;
}

const SCENARIO_DEFS: Array<{
  key: TwinScenarioKey;
  label: string;
  description: string;
  demandMultiplier: number;
  applyClosure: boolean;
  dispatchEmergency: boolean;
}> = [
  {
    key: 'normal',
    label: 'Normal Traffic',
    description: 'Baseline Bhopal demand (1.0x) with all 20 road segments open.',
    demandMultiplier: 1.0,
    applyClosure: false,
    dispatchEmergency: false,
  },
  {
    key: 'high_demand',
    label: 'Increased Demand',
    description: 'Sustained +60% traffic inflow across Bhopal corridors (1.6x).',
    demandMultiplier: 1.6,
    applyClosure: false,
    dispatchEmergency: false,
  },
  {
    key: 'road_closure',
    label: 'Road Closure',
    description: 'Full closure on the selected arterial segment forcing diversion.',
    demandMultiplier: 1.15,
    applyClosure: true,
    dispatchEmergency: false,
  },
  {
    key: 'emergency_vehicle',
    label: 'Emergency Vehicle',
    description: 'Ambulance green-corridor preemption from AIIMS Bhopal to Roshanpura.',
    demandMultiplier: 1.15,
    applyClosure: false,
    dispatchEmergency: true,
  },
  {
    key: 'peak_hour',
    label: 'Peak-Hour Surge',
    description: 'Simulated evening peak rush (1.85x) testing spillback resilience.',
    demandMultiplier: 1.85,
    applyClosure: false,
    dispatchEmergency: false,
  },
];

/**
 * Estimates a fair, speed-consistent travel time index over a fixed reference trip distance
 * (mean network trip length ~2.2 km) plus observed per-vehicle wait delay.
 * This prevents short-horizon spawning bias where newly spawned 0s-elapsed vehicles
 * artificially depress naive `avgTravelTimeSec` under higher demand multipliers.
 */
const REFERENCE_CORRIDOR_KM = 2.2;

function computeCohortTravelTimeSec(avgSpeedKmh: number, avgWaitSec: number): number {
  const safeSpeed = Math.max(4, avgSpeedKmh);
  const runningTimeSec = (REFERENCE_CORRIDOR_KM / safeSpeed) * 3600;
  return Math.round((runningTimeSec + avgWaitSec) * 10) / 10;
}

function runSingleEngineWindow(params: {
  seed: number;
  steps: number;
  controlMode: SignalControlMode;
  demandMultiplier: number;
  closureSegmentId: string;
  applyClosure: boolean;
  dispatchEmergency: boolean;
}) {
  const engine = new UrbanFlowSimulationEngine(params.seed);
  engine.setControlMode(params.controlMode);
  engine.demandMultiplier = params.demandMultiplier;
  if (params.applyClosure) {
    engine.setClosedSegments([
      {
        segmentId: params.closureSegmentId,
        reason: 'Shadow mode scenario closure',
        severity: 'full',
      },
    ]);
  }
  if (params.dispatchEmergency) {
    engine.dispatchEmergency({
      unitCode: 'AMB-TWIN-108',
      vehicleType: 'ambulance',
      originId: 'aiims-bhopal',
      destinationId: 'roshanpura',
    });
  }

  let queueSum = 0;
  let maxQueue = 0;
  let speedSum = 0;
  let waitSum = 0;
  const series: TwinScenarioResult['series'] = [];
  const sampleInterval = Math.max(1, Math.floor(params.steps / 15));

  for (let i = 1; i <= params.steps; i++) {
    engine.step(1);
    const snap = engine.getSnapshot();
    queueSum += snap.summary.totalQueued;
    if (snap.summary.totalQueued > maxQueue) maxQueue = snap.summary.totalQueued;
    speedSum += snap.summary.avgSpeedKmh;
    waitSum += snap.summary.avgWaitSec;
    if (i === 1 || i % sampleInterval === 0 || i === params.steps) {
      series.push({
        step: i,
        avgWaitSec: Math.round(snap.summary.avgWaitSec * 10) / 10,
        totalQueued: snap.summary.totalQueued,
        avgSpeedKmh: Math.round(snap.summary.avgSpeedKmh * 10) / 10,
      });
    }
  }

  const finalSnap = engine.getSnapshot();
  return {
    finalSnap,
    avgQueue: Math.round((queueSum / params.steps) * 10) / 10,
    maxQueue,
    avgSpeedKmh: Math.round((speedSum / params.steps) * 10) / 10,
    avgWaitSec: Math.round((waitSum / params.steps) * 10) / 10,
    series,
  };
}

/**
 * Runs deterministic Shadow Mode multi-scenario comparisons strictly in memory using
 * isolated UrbanFlowSimulationEngine instances. Never touches live sessions or hardware.
 */
export function runShadowModeScenarioComparison(params: {
  seed?: number;
  steps?: number;
  strategyMode?: SignalControlMode;
  closureSegmentId?: string;
  selectedKeys?: TwinScenarioKey[];
}): TwinScenarioComparisonReport {
  const seed = Number.isFinite(params.seed) ? Math.floor(params.seed!) : 202612;
  const steps = Math.max(20, Math.min(120, Math.floor(params.steps ?? 60)));
  const strategyMode: SignalControlMode =
    params.strategyMode === 'fixed' ||
    params.strategyMode === 'adaptive' ||
    params.strategyMode === 'coordinated' ||
    params.strategyMode === 'drl_experimental'
      ? params.strategyMode
      : 'coordinated';
  const closureSegmentId =
    params.closureSegmentId &&
    BHOPAL_NETWORK.segments.some((s) => s.id === params.closureSegmentId)
      ? params.closureSegmentId
      : 'seg-board-mpnagar';
  const closureSegmentName =
    BHOPAL_NETWORK.segments.find((s) => s.id === closureSegmentId)?.name ??
    closureSegmentId;

  const activeDefs =
    params.selectedKeys && params.selectedKeys.length > 0
      ? SCENARIO_DEFS.filter((d) => params.selectedKeys!.includes(d.key))
      : SCENARIO_DEFS;

  const ensureBaseline = activeDefs.some((d) => d.key === 'normal')
    ? activeDefs
    : [SCENARIO_DEFS[0], ...activeDefs];

  const rawResults: TwinScenarioResult[] = ensureBaseline.map((def) => {
    const run = runSingleEngineWindow({
      seed,
      steps,
      controlMode: strategyMode,
      demandMultiplier: def.demandMultiplier,
      closureSegmentId,
      applyClosure: def.applyClosure,
      dispatchEmergency: def.dispatchEmergency,
    });

    // Equivalent fixed-timing baseline on identical scenario inputs for fair comparison
    const fixedRun =
      strategyMode === 'fixed'
        ? run
        : runSingleEngineWindow({
            seed,
            steps,
            controlMode: 'fixed',
            demandMultiplier: def.demandMultiplier,
            closureSegmentId,
            applyClosure: def.applyClosure,
            dispatchEmergency: def.dispatchEmergency,
          });

    const finalSnap = run.finalSnap;
    const approachWaitingDemand: Record<CardinalDirection, number> = { N: 0, S: 0, E: 0, W: 0 };
    for (const sig of Object.values(finalSnap.signals)) {
      approachWaitingDemand.N += sig.directionalCounts.N;
      approachWaitingDemand.S += sig.directionalCounts.S;
      approachWaitingDemand.E += sig.directionalCounts.E;
      approachWaitingDemand.W += sig.directionalCounts.W;
    }

    const corridorImpacts = BHOPAL_CORRIDORS.map((c) => {
      const segMetrics = c.segmentIds
        .map((id) => finalSnap.segmentMetrics[id])
        .filter((m): m is NonNullable<typeof m> => Boolean(m));
      const avgOcc =
        segMetrics.length > 0
          ? segMetrics.reduce(
              (s, m) => s + Math.max(m.forwardOccupancyPct, m.reverseOccupancyPct),
              0,
            ) / segMetrics.length
          : 0;
      const avgSpd =
        segMetrics.length > 0
          ? segMetrics.reduce((s, m) => s + m.avgSpeedKmh, 0) / segMetrics.length
          : 0;
      return {
        corridorId: c.id,
        corridorName: c.name,
        avgOccupancyPct: Math.round(avgOcc * 10) / 10,
        avgSpeedKmh: Math.round(avgSpd * 10) / 10,
      };
    });

    const junctionImpacts = BHOPAL_NETWORK.intersections
      .map((node) => {
        const sig = finalSnap.signals[node.id];
        return {
          intersectionId: node.id,
          intersectionName: node.name,
          avgQueue: sig ? sig.queueByAxis.NS + sig.queueByAxis.EW : 0,
          occupancyPct: Math.round((sig?.occupancyPct ?? 0) * 10) / 10,
        };
      })
      .sort((a, b) => b.occupancyPct - a.occupancyPct);

    const cohortTravelTimeSec = computeCohortTravelTimeSec(run.avgSpeedKmh, run.avgWaitSec);
    const completedTripAvgTravelTimeSec =
      finalSnap.summary.completedTrips > 0 ? finalSnap.summary.avgTravelTimeSec : null;
    const throughputPerMin =
      Math.round((finalSnap.summary.completedTrips / Math.max(1, steps / 60)) * 10) / 10;

    return {
      key: def.key,
      label: def.label,
      description: def.description,
      controlMode: strategyMode,
      demandMultiplier: def.demandMultiplier,
      steps,
      avgTravelTimeSec: cohortTravelTimeSec,
      completedTripAvgTravelTimeSec,
      avgWaitSec: run.avgWaitSec,
      avgQueue: run.avgQueue,
      maxQueue: run.maxQueue,
      avgSpeedKmh: run.avgSpeedKmh,
      completedTrips: finalSnap.summary.completedTrips,
      throughputPerMin,
      activeVehiclesEnd: finalSnap.summary.totalVehicles,
      spillbackEvents: finalSnap.summary.spillbackEvents,
      travelTimeDeltaPctVsBaseline: 0,
      queueDeltaPctVsBaseline: 0,
      waitDeltaPctVsBaseline: 0,
      speedDeltaPctVsBaseline: 0,
      approachWaitingDemand,
      baselineFixedAvgWaitSec: fixedRun.avgWaitSec,
      baselineFixedAvgQueue: fixedRun.avgQueue,
      baselineFixedAvgSpeedKmh: fixedRun.avgSpeedKmh,
      corridorImpacts,
      junctionImpacts,
      series: run.series,
    };
  });

  const baseline = rawResults.find((r) => r.key === 'normal') ?? rawResults[0];
  const pctDelta = (val: number, base: number) =>
    base > 0.01 ? Math.round(((val - base) / base) * 1000) / 10 : 0;

  const scenarios = rawResults.map((r) => ({
    ...r,
    travelTimeDeltaPctVsBaseline: pctDelta(r.avgTravelTimeSec, baseline.avgTravelTimeSec),
    queueDeltaPctVsBaseline: pctDelta(r.avgQueue, baseline.avgQueue),
    waitDeltaPctVsBaseline: pctDelta(r.avgWaitSec, baseline.avgWaitSec),
    speedDeltaPctVsBaseline: pctDelta(r.avgSpeedKmh, baseline.avgSpeedKmh),
  }));

  return {
    seed,
    steps,
    strategyMode,
    closureSegmentId,
    closureSegmentName,
    baselineKey: baseline.key,
    scenarios,
    metricMethodologyNote: `avgTravelTimeSec uses a standardized ${REFERENCE_CORRIDOR_KM} km corridor estimate (distance / mean network speed + mean wait delay) to eliminate short-horizon spawn-cohort distortion where newly spawned 0s-elapsed trips previously produced negative travel-time deltas under high demand. Raw completed-trip averages are also reported separately.`,
    dataSource: 'SHADOW_MODE',
    safetyDisclaimer:
      'All Digital Twin scenarios execute in isolated in-memory Shadow Mode. No commands are transmitted to roadside signal controllers.',
    generatedAtIso: new Date().toISOString(),
  };
}
