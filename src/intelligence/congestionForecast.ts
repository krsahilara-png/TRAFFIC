import { BHOPAL_CORRIDORS } from '../coordination/corridors.ts';
import type {
  BhopalNetworkGraph,
  CongestionLevel,
  IntersectionNode,
  RoadSegment,
  SimulationSnapshot,
} from '../types/traffic.ts';

export type ForecastHorizonMinutes = 15 | 30 | 60;

export type ForecastProvenance =
  | 'CAMERA_INFORMED_MODEL'
  | 'SIMULATED_DIURNAL_MODEL';

export interface HistorySample {
  tick: number;
  avgSpeedKmh: number;
  avgWaitSec: number;
  totalQueued: number;
  totalVehicles: number;
}

export interface SegmentForecast {
  segmentId: string;
  segmentName: string;
  corridorId: string | null;
  corridorName: string;
  currentScore: number; // 0-100 congestion index
  predictedScore: number; // 0-100 congestion index
  currentLevel: CongestionLevel;
  predictedLevel: CongestionLevel;
  currentSpeedKmh: number;
  predictedSpeedKmh: number;
  deltaPts: number;
  trend: 'increasing' | 'decreasing' | 'stable';
  confidencePct: number;
  closed: boolean;
  closureSeverity?: 'full' | 'partial';
  factors: string[];
  dataSource: ForecastProvenance;
}

export interface IntersectionForecast {
  intersectionId: string;
  intersectionName: string;
  area: string;
  corridor: string;
  currentScore: number;
  predictedScore: number;
  currentLevel: CongestionLevel;
  predictedLevel: CongestionLevel;
  currentQueue: number;
  predictedQueue: number;
  deltaPts: number;
  trend: 'increasing' | 'decreasing' | 'stable';
  confidencePct: number;
  spillbackRisk: boolean;
  hasCvCamera: boolean;
  factors: string[];
  dataSource: ForecastProvenance;
}

export interface CorridorForecast {
  corridorId: string;
  corridorName: string;
  currentScore: number;
  predictedScore: number;
  currentLevel: CongestionLevel;
  predictedLevel: CongestionLevel;
  deltaPts: number;
  trend: 'increasing' | 'decreasing' | 'stable';
  confidencePct: number;
  segmentCount: number;
  closedSegmentCount: number;
  dataSource: ForecastProvenance;
}

export interface ForecastTrendPoint {
  label: string;
  minutesAhead: number;
  networkScore: number;
  avgQueue: number;
  avgSpeedKmh: number;
  confidencePct: number;
  kind: 'observed_sim' | 'predicted';
}

export interface CongestionForecastReport {
  horizonMinutes: ForecastHorizonMinutes;
  generatedAtIso: string;
  simulationTick: number;
  referenceHourLocal: number;
  predictedHourLocal: number;
  diurnalPhaseLabel: string;
  currentNetworkScore: number;
  predictedNetworkScore: number;
  networkDeltaPts: number;
  networkTrend: 'increasing' | 'decreasing' | 'stable';
  overallConfidencePct: number;
  dataSource: ForecastProvenance;
  disclaimer: string;
  segments: SegmentForecast[];
  intersections: IntersectionForecast[];
  corridors: CorridorForecast[];
  trendSeries: ForecastTrendPoint[];
  risingHotspots: SegmentForecast[];
  easingHotspots: SegmentForecast[];
}

export const BHOPAL_FORECAST_DISCLAIMER =
  'Modeled forecast based on simulated Bhopal network state and a synthetic diurnal demand profile — NOT verified real-world municipal sensor measurements.';

/**
 * Modeled Bhopal urban arterial demand multipliers by hour of day (IST).
 * Explicitly synthetic planning baseline used only when live municipal counts are unavailable.
 */
const DIURNAL_FACTOR_BY_HOUR: readonly number[] = [
  0.34, // 00:00
  0.28, // 01:00
  0.24, // 02:00
  0.22, // 03:00
  0.25, // 04:00
  0.35, // 05:00
  0.52, // 06:00
  0.72, // 07:00
  0.96, // 08:00
  1.16, // 09:00 AM peak build
  1.24, // 10:00 AM peak
  1.08, // 11:00
  0.95, // 12:00
  0.98, // 13:00
  0.92, // 14:00
  0.96, // 15:00
  1.10, // 16:00
  1.28, // 17:00 PM peak build
  1.34, // 18:00 PM peak
  1.26, // 19:00
  1.05, // 20:00
  0.84, // 21:00
  0.62, // 22:00
  0.46, // 23:00
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function getDiurnalFactor(fractionalHour: number): number {
  const normalized = ((fractionalHour % 24) + 24) % 24;
  const h0 = Math.floor(normalized);
  const h1 = (h0 + 1) % 24;
  const frac = normalized - h0;
  return DIURNAL_FACTOR_BY_HOUR[h0] * (1 - frac) + DIURNAL_FACTOR_BY_HOUR[h1] * frac;
}

export function getDiurnalPhaseLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  if (h >= 8 && h < 11.5) return 'Morning Peak Window';
  if (h >= 16.5 && h < 20.5) return 'Evening Peak Window';
  if (h >= 11.5 && h < 16.5) return 'Midday Inter-Peak';
  if (h >= 20.5 || h < 6) return 'Night Off-Peak';
  return 'Early Commute Ramp';
}

export function scoreToCongestionLevel(score: number): CongestionLevel {
  if (score >= 80) return 'gridlock';
  if (score >= 58) return 'heavy';
  if (score >= 34) return 'moderate';
  return 'free';
}

function levelTrend(delta: number): 'increasing' | 'decreasing' | 'stable' {
  if (delta >= 3.5) return 'increasing';
  if (delta <= -3.5) return 'decreasing';
  return 'stable';
}

function computeMomentumSlope(historySeries: HistorySample[]): number {
  if (historySeries.length < 4) return 0;
  const recent = historySeries.slice(-6);
  const first = recent[0];
  const last = recent[recent.length - 1];
  const baseQueue = Math.max(1, first.totalQueued);
  const relChange = (last.totalQueued - first.totalQueued) / baseQueue;
  return clamp(relChange, -0.25, 0.25);
}

function getLocalFractionalHour(iso: string | undefined): number {
  const d = iso ? new Date(iso) : new Date();
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  // Convert to IST (UTC+5:30) for Bhopal diurnal curve alignment
  const utcHours = safe.getUTCHours() + safe.getUTCMinutes() / 60;
  return ((utcHours + 5.5) % 24 + 24) % 24;
}

function computeSegmentBaseScore(
  seg: RoadSegment,
  snapshot: SimulationSnapshot,
): { score: number; speedKmh: number; occPct: number } {
  const m = snapshot.segmentMetrics[seg.id];
  if (!m) return { score: 12, speedKmh: seg.speedLimitKmh, occPct: 0 };
  if (m.closed && m.closureSeverity !== 'partial') {
    return { score: 100, speedKmh: 0, occPct: 100 };
  }
  const occPct = Math.max(m.forwardOccupancyPct, m.reverseOccupancyPct);
  const speedRatio = clamp(m.avgSpeedKmh / Math.max(1, seg.speedLimitKmh), 0, 1);
  const speedPenalty = (1 - speedRatio) * 100;
  let score = occPct * 0.65 + speedPenalty * 0.35;
  if (m.closureSeverity === 'partial') {
    score = Math.max(score, 58) + 8;
  }
  return {
    score: Math.round(clamp(score, 0, 100) * 10) / 10,
    speedKmh: Math.round(m.avgSpeedKmh * 10) / 10,
    occPct,
  };
}

function buildHorizonForecast(params: {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot;
  horizonMinutes: ForecastHorizonMinutes;
  historySeries: HistorySample[];
  overrideReferenceHour?: number;
}): {
  segments: SegmentForecast[];
  intersections: IntersectionForecast[];
  corridors: CorridorForecast[];
  currentNetworkScore: number;
  predictedNetworkScore: number;
  overallConfidencePct: number;
  referenceHourLocal: number;
  predictedHourLocal: number;
  diurnalPhaseLabel: string;
  dataSource: ForecastProvenance;
} {
  const {
    network,
    snapshot,
    horizonMinutes,
    historySeries,
    overrideReferenceHour,
  } = params;

  const refHour =
    overrideReferenceHour !== undefined
      ? overrideReferenceHour
      : getLocalFractionalHour(snapshot.timestampIso);
  const predHour = (refHour + horizonMinutes / 60) % 24;
  const fNow = getDiurnalFactor(refHour);
  const fFuture = getDiurnalFactor(predHour);
  const diurnalRatio = clamp(fFuture / Math.max(0.22, fNow), 0.55, 1.85);
  const momentum = computeMomentumSlope(historySeries);
  const horizonWeight = horizonMinutes === 15 ? 0.45 : horizonMinutes === 30 ? 0.72 : 1.0;

  const activeCvIds = new Set(
    snapshot.predictiveControl?.activeCameraIntersections ?? [],
  );
  const hasAnyCv = activeCvIds.size > 0;
  const globalSource: ForecastProvenance = hasAnyCv
    ? 'CAMERA_INFORMED_MODEL'
    : 'SIMULATED_DIURNAL_MODEL';

  // Base horizon confidence decays honestly as forecast horizon lengthens
  const baseHorizonConfidence =
    horizonMinutes === 15 ? 76 : horizonMinutes === 30 ? 64 : 51;
  const historyBoost = historySeries.length >= 10 ? 4 : historySeries.length >= 4 ? 2 : 0;

  // Map segment -> corridor
  const segToCorridor = new Map<string, { id: string; name: string }>();
  for (const c of BHOPAL_CORRIDORS) {
    for (const segId of c.segmentIds) {
      if (!segToCorridor.has(segId)) {
        segToCorridor.set(segId, { id: c.id, name: c.name });
      }
    }
  }

  // Forecast segments
  const segments: SegmentForecast[] = network.segments.map((seg) => {
    const metrics = snapshot.segmentMetrics[seg.id];
    const base = computeSegmentBaseScore(seg, snapshot);
    const corr = segToCorridor.get(seg.id) ?? null;
    const fromSig = snapshot.signals[seg.fromId];
    const toSig = snapshot.signals[seg.toId];
    const spillbackPressure =
      (fromSig?.spillbackGated ? 9 : 0) + (toSig?.spillbackGated ? 9 : 0);
    const emergencyBoost = snapshot.activeEmergencies.some(
      (e) => e.status === 'active' && e.routeSegmentIds.includes(seg.id),
    )
      ? 6
      : 0;
    const hasCvAdj = activeCvIds.has(seg.fromId) || activeCvIds.has(seg.toId);
    const segSource: ForecastProvenance = hasCvAdj
      ? 'CAMERA_INFORMED_MODEL'
      : 'SIMULATED_DIURNAL_MODEL';

    const factors: string[] = [];
    let predictedScore = base.score;

    if (metrics?.closed && metrics.closureSeverity !== 'partial') {
      predictedScore = 100;
      factors.push('Full road closure active (impassable)');
    } else {
      const diurnalDelta = (diurnalRatio - 1) * 32 * horizonWeight;
      const momentumDelta = momentum * 22 * horizonWeight;
      // Diversion spillover onto open parallel segments when closures exist
      const closureSpillover =
        snapshot.activeClosures.length > 0 && !metrics?.closed
          ? Math.min(10, snapshot.activeClosures.length * 3.5 * horizonWeight)
          : 0;
      const arterialMultiplier =
        seg.roadClass === 'arterial' ? 1.08 : seg.roadClass === 'primary' ? 1.0 : 0.9;
      // Slight regression toward moderate urban equilibrium at longer horizons
      const equilibriumPull = (36 - base.score) * 0.08 * horizonWeight;

      predictedScore = clamp(
        base.score +
          (diurnalDelta + momentumDelta) * arterialMultiplier +
          spillbackPressure * horizonWeight * 0.7 +
          closureSpillover +
          emergencyBoost +
          equilibriumPull,
        4,
        98,
      );

      if (Math.abs(diurnalDelta) >= 2.5) {
        factors.push(
          diurnalDelta > 0
            ? `Modeled demand ramp (+${Math.round(diurnalDelta)} pts)`
            : `Modeled demand easing (${Math.round(diurnalDelta)} pts)`,
        );
      }
      if (Math.abs(momentumDelta) >= 2) {
        factors.push(
          momentumDelta > 0
            ? `Recent queue momentum rising`
            : `Recent queue momentum easing`,
        );
      }
      if (metrics?.closureSeverity === 'partial') {
        factors.push('Partial closure (50% capacity & speed)');
      } else if (closureSpillover >= 2) {
        factors.push(`Diversion spillover (${snapshot.activeClosures.length} active closure${snapshot.activeClosures.length > 1 ? 's' : ''})`);
      }
      if (spillbackPressure > 0) {
        factors.push('Downstream spillback gating active');
      }
      if (emergencyBoost > 0) {
        factors.push('Emergency preemption corridor impact');
      }
      if (factors.length === 0) {
        factors.push('Steady modeled flow along segment');
      }
    }

    const roundedPred = Math.round(predictedScore * 10) / 10;
    const deltaPts = Math.round((roundedPred - base.score) * 10) / 10;
    const predSpeed =
      metrics?.closed && metrics.closureSeverity !== 'partial'
        ? 0
        : Math.round(
            clamp(
              seg.speedLimitKmh * (1 - (roundedPred / 100) * 0.78),
              5,
              seg.speedLimitKmh,
            ) * 10,
          ) / 10;

    const confidence = clamp(
      baseHorizonConfidence +
        historyBoost +
        (hasCvAdj ? 8 : 0) -
        (snapshot.activeClosures.length > 2 ? 4 : 0),
      35,
      88,
    );

    return {
      segmentId: seg.id,
      segmentName: seg.name,
      corridorId: corr?.id ?? null,
      corridorName: corr?.name ?? 'Connector Link',
      currentScore: base.score,
      predictedScore: roundedPred,
      currentLevel: scoreToCongestionLevel(base.score),
      predictedLevel: scoreToCongestionLevel(roundedPred),
      currentSpeedKmh: base.speedKmh,
      predictedSpeedKmh: predSpeed,
      deltaPts,
      trend: levelTrend(deltaPts),
      confidencePct: Math.round(confidence),
      closed: Boolean(metrics?.closed),
      closureSeverity: metrics?.closureSeverity,
      factors,
      dataSource: segSource,
    };
  });

  const segForecastById = new Map(segments.map((s) => [s.segmentId, s]));

  // Forecast intersections
  const intersections: IntersectionForecast[] = network.intersections.map(
    (node: IntersectionNode) => {
      const sig = snapshot.signals[node.id];
      const currentQueue = sig ? sig.queueByAxis.NS + sig.queueByAxis.EW : 0;
      const currentScore = Math.round(clamp(sig?.occupancyPct ?? 0, 0, 100) * 10) / 10;

      const incidentSegs = network.segments
        .filter((s) => s.fromId === node.id || s.toId === node.id)
        .map((s) => segForecastById.get(s.id))
        .filter((s): s is SegmentForecast => Boolean(s));

      const avgIncidentDelta =
        incidentSegs.length > 0
          ? incidentSegs.reduce((sum, s) => sum + s.deltaPts, 0) / incidentSegs.length
          : 0;

      const spillbackAdd = sig?.spillbackGated ? 8 * horizonWeight : 0;
      const adaptiveRelief =
        snapshot.networkControlMode === 'coordinated'
          ? -3.5 * horizonWeight
          : snapshot.networkControlMode === 'adaptive'
            ? -2.0 * horizonWeight
            : 0;

      const predictedScore = Math.round(
        clamp(currentScore + avgIncidentDelta * 0.85 + spillbackAdd + adaptiveRelief, 5, 99) * 10,
      ) / 10;
      const deltaPts = Math.round((predictedScore - currentScore) * 10) / 10;
      const scaleFactor =
        currentScore > 5 ? clamp(predictedScore / currentScore, 0.5, 2.2) : diurnalRatio;
      const predictedQueue = Math.max(
        0,
        Math.round(currentQueue * scaleFactor * 10) / 10,
      );
      const hasCv = activeCvIds.has(node.id);
      const confidence = clamp(
        baseHorizonConfidence + historyBoost + (hasCv ? 9 : 0),
        35,
        89,
      );

      const factors: string[] = [];
      if (sig?.spillbackGated) factors.push('Spillback gating active');
      if (sig?.emergencyPreempted) factors.push('Emergency preemption active');
      if (hasCv) factors.push('Camera CV count calibrated');
      if (adaptiveRelief < 0) factors.push(`Modeled ${snapshot.networkControlMode} signal relief`);
      if (factors.length === 0) factors.push('Projected from incident approach links');

      return {
        intersectionId: node.id,
        intersectionName: node.name,
        area: node.area,
        corridor: node.corridor,
        currentScore,
        predictedScore,
        currentLevel: scoreToCongestionLevel(currentScore),
        predictedLevel: scoreToCongestionLevel(predictedScore),
        currentQueue,
        predictedQueue,
        deltaPts,
        trend: levelTrend(deltaPts),
        confidencePct: Math.round(confidence),
        spillbackRisk: predictedScore >= 72 || Boolean(sig?.spillbackGated),
        hasCvCamera: hasCv,
        factors,
        dataSource: hasCv ? 'CAMERA_INFORMED_MODEL' : 'SIMULATED_DIURNAL_MODEL',
      };
    },
  );

  // Aggregate corridor forecasts
  const corridors: CorridorForecast[] = BHOPAL_CORRIDORS.map((c) => {
    const segItems = c.segmentIds
      .map((id) => segForecastById.get(id))
      .filter((s): s is SegmentForecast => Boolean(s));
    const currentScore =
      segItems.length > 0
        ? Math.round((segItems.reduce((s, x) => s + x.currentScore, 0) / segItems.length) * 10) / 10
        : 0;
    const predictedScore =
      segItems.length > 0
        ? Math.round((segItems.reduce((s, x) => s + x.predictedScore, 0) / segItems.length) * 10) / 10
        : 0;
    const deltaPts = Math.round((predictedScore - currentScore) * 10) / 10;
    const confidencePct =
      segItems.length > 0
        ? Math.round(segItems.reduce((s, x) => s + x.confidencePct, 0) / segItems.length)
        : baseHorizonConfidence;
    const hasCv = segItems.some((s) => s.dataSource === 'CAMERA_INFORMED_MODEL');
    const dataSource: ForecastProvenance = hasCv
      ? 'CAMERA_INFORMED_MODEL'
      : 'SIMULATED_DIURNAL_MODEL';

    return {
      corridorId: c.id,
      corridorName: c.name,
      currentScore,
      predictedScore,
      currentLevel: scoreToCongestionLevel(currentScore),
      predictedLevel: scoreToCongestionLevel(predictedScore),
      deltaPts,
      trend: levelTrend(deltaPts),
      confidencePct,
      segmentCount: segItems.length,
      closedSegmentCount: segItems.filter((s) => s.closed).length,
      dataSource,
    };
  }).sort((a, b) => b.predictedScore - a.predictedScore);

  const openSegs = segments.filter((s) => !(s.closed && s.closureSeverity !== 'partial'));
  const avgSegSet = openSegs.length > 0 ? openSegs : segments;
  const currentNetworkScore =
    avgSegSet.length > 0
      ? Math.round((avgSegSet.reduce((s, x) => s + x.currentScore, 0) / avgSegSet.length) * 10) / 10
      : 0;
  const predictedNetworkScore =
    avgSegSet.length > 0
      ? Math.round((avgSegSet.reduce((s, x) => s + x.predictedScore, 0) / avgSegSet.length) * 10) / 10
      : 0;
  const overallConfidencePct =
    avgSegSet.length > 0
      ? Math.round(avgSegSet.reduce((s, x) => s + x.confidencePct, 0) / avgSegSet.length)
      : baseHorizonConfidence;

  return {
    segments,
    intersections,
    corridors,
    currentNetworkScore,
    predictedNetworkScore,
    overallConfidencePct,
    referenceHourLocal: Math.round(refHour * 10) / 10,
    predictedHourLocal: Math.round(predHour * 10) / 10,
    diurnalPhaseLabel: getDiurnalPhaseLabel(predHour),
    dataSource: globalSource,
  };
}

export function generateCongestionForecast(params: {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot;
  horizonMinutes: ForecastHorizonMinutes;
  historySeries?: HistorySample[];
  overrideReferenceHour?: number;
}): CongestionForecastReport {
  const {
    network,
    snapshot,
    horizonMinutes,
    historySeries = [],
    overrideReferenceHour,
  } = params;

  const selected = buildHorizonForecast({
    network,
    snapshot,
    horizonMinutes,
    historySeries,
    overrideReferenceHour,
  });

  // Always build 15, 30, 60 points for the interactive trend curve
  const f15 =
    horizonMinutes === 15
      ? selected
      : buildHorizonForecast({
          network,
          snapshot,
          horizonMinutes: 15,
          historySeries,
          overrideReferenceHour,
        });
  const f30 =
    horizonMinutes === 30
      ? selected
      : buildHorizonForecast({
          network,
          snapshot,
          horizonMinutes: 30,
          historySeries,
          overrideReferenceHour,
        });
  const f60 =
    horizonMinutes === 60
      ? selected
      : buildHorizonForecast({
          network,
          snapshot,
          horizonMinutes: 60,
          historySeries,
          overrideReferenceHour,
        });

  const avgQNow =
    network.intersections.length > 0
      ? Math.round((snapshot.summary.totalQueued / network.intersections.length) * 10) / 10
      : 0;
  const avgSpeedOf = (segs: SegmentForecast[]) => {
    const open = segs.filter((s) => !(s.closed && s.closureSeverity !== 'partial'));
    if (open.length === 0) return snapshot.summary.avgSpeedKmh;
    return Math.round((open.reduce((sum, s) => sum + s.predictedSpeedKmh, 0) / open.length) * 10) / 10;
  };
  const avgQueueOf = (nodes: IntersectionForecast[]) => {
    if (nodes.length === 0) return avgQNow;
    return Math.round((nodes.reduce((sum, n) => sum + n.predictedQueue, 0) / nodes.length) * 10) / 10;
  };

  const trendSeries: ForecastTrendPoint[] = [
    {
      label: 'Now',
      minutesAhead: 0,
      networkScore: selected.currentNetworkScore,
      avgQueue: avgQNow,
      avgSpeedKmh: Math.round(snapshot.summary.avgSpeedKmh * 10) / 10,
      confidencePct: 95,
      kind: 'observed_sim',
    },
    {
      label: '+15m',
      minutesAhead: 15,
      networkScore: f15.predictedNetworkScore,
      avgQueue: avgQueueOf(f15.intersections),
      avgSpeedKmh: avgSpeedOf(f15.segments),
      confidencePct: f15.overallConfidencePct,
      kind: 'predicted',
    },
    {
      label: '+30m',
      minutesAhead: 30,
      networkScore: f30.predictedNetworkScore,
      avgQueue: avgQueueOf(f30.intersections),
      avgSpeedKmh: avgSpeedOf(f30.segments),
      confidencePct: f30.overallConfidencePct,
      kind: 'predicted',
    },
    {
      label: '+60m',
      minutesAhead: 60,
      networkScore: f60.predictedNetworkScore,
      avgQueue: avgQueueOf(f60.intersections),
      avgSpeedKmh: avgSpeedOf(f60.segments),
      confidencePct: f60.overallConfidencePct,
      kind: 'predicted',
    },
  ];

  const networkDeltaPts =
    Math.round((selected.predictedNetworkScore - selected.currentNetworkScore) * 10) / 10;

  const risingHotspots = [...selected.segments]
    .filter((s) => !s.closed && s.deltaPts > 0)
    .sort((a, b) => b.deltaPts - a.deltaPts)
    .slice(0, 5);

  const easingHotspots = [...selected.segments]
    .filter((s) => !s.closed && s.deltaPts < 0)
    .sort((a, b) => a.deltaPts - b.deltaPts)
    .slice(0, 5);

  return {
    horizonMinutes,
    generatedAtIso: new Date().toISOString(),
    simulationTick: snapshot.tick,
    referenceHourLocal: selected.referenceHourLocal,
    predictedHourLocal: selected.predictedHourLocal,
    diurnalPhaseLabel: selected.diurnalPhaseLabel,
    currentNetworkScore: selected.currentNetworkScore,
    predictedNetworkScore: selected.predictedNetworkScore,
    networkDeltaPts,
    networkTrend: levelTrend(networkDeltaPts),
    overallConfidencePct: selected.overallConfidencePct,
    dataSource: selected.dataSource,
    disclaimer: BHOPAL_FORECAST_DISCLAIMER,
    segments: selected.segments,
    intersections: selected.intersections,
    corridors: selected.corridors,
    trendSeries,
    risingHotspots,
    easingHotspots,
  };
}
