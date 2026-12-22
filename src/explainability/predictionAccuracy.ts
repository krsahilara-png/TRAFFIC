import { INTERSECTION_BY_ID } from '../traffic/bhopalNetwork.ts';
import type {
  AccuracyMetricSet,
  HorizonAccuracyBreakdown,
  IntersectionAccuracyBreakdown,
  MatchedPredictionObservation,
  PredictionAccuracyReport,
  PredictionHorizonSec,
  PredictionSourceType,
  StoredPredictionRecord,
} from './types.ts';

const SUPPORTED_HORIZONS: PredictionHorizonSec[] = [15, 30, 60];
const MAX_MATCHED_HISTORY = 1200;
const MAX_PENDING_QUEUE = 1200;

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Computes MAE, RMSE, zero-safe MAPE, and signed Prediction Bias strictly from
 * matched (predicted, observed actual) pairs. Never estimates accuracy from predictions alone.
 */
export function computeAccuracyMetrics(
  matched: MatchedPredictionObservation[],
  pendingCount = 0,
  expiredCount = 0,
): AccuracyMetricSet {
  const n = matched.length;
  if (n === 0) {
    return {
      matchedSamples: 0,
      pendingPredictions: pendingCount,
      unmatchedExpired: expiredCount,
      mae: null,
      rmse: null,
      mapePct: null,
      mapeSampleCount: 0,
      excludedZeroActuals: 0,
      mapeNote: 'Unavailable: no predictions have been matched against subsequent actual observations yet.',
      bias: null,
      biasDirection: 'unavailable',
    };
  }

  let absErrSum = 0;
  let sqErrSum = 0;
  let signedErrSum = 0;
  let pctErrSum = 0;
  let mapeValidCount = 0;
  let excludedZeroActuals = 0;

  for (const row of matched) {
    absErrSum += row.absError;
    sqErrSum += row.squaredError;
    signedErrSum += row.signedError;
    if (row.isZeroActual || row.absPctError === null) {
      excludedZeroActuals += 1;
    } else {
      pctErrSum += row.absPctError;
      mapeValidCount += 1;
    }
  }

  const mae = round3(absErrSum / n);
  const rmse = round3(Math.sqrt(sqErrSum / n));
  const bias = round3(signedErrSum / n);
  const mapePct = mapeValidCount > 0 ? round3((pctErrSum / mapeValidCount) * 100) : null;

  let mapeNote: string | null = null;
  if (mapeValidCount === 0) {
    mapeNote = `MAPE unavailable: all ${excludedZeroActuals} matched actual observations were 0 (division by zero excluded).`;
  } else if (excludedZeroActuals > 0) {
    mapeNote = `MAPE computed over ${mapeValidCount} non-zero actual samples (${excludedZeroActuals} zero-actual samples safely excluded).`;
  }

  const biasDirection: AccuracyMetricSet['biasDirection'] =
    bias > 0.15 ? 'over_predicting' : bias < -0.15 ? 'under_predicting' : 'balanced';

  return {
    matchedSamples: n,
    pendingPredictions: pendingCount,
    unmatchedExpired: expiredCount,
    mae,
    rmse,
    mapePct,
    mapeSampleCount: mapeValidCount,
    excludedZeroActuals,
    mapeNote,
    bias,
    biasDirection,
  };
}

/**
 * Tracks issued traffic predictions and matches them strictly against subsequent
 * ground-truth observations by intersection, approach axis, horizon, and target timestamp/tick.
 */
export class PredictionAccuracyTracker {
  private pending: StoredPredictionRecord[] = [];
  private matched: MatchedPredictionObservation[] = [];
  private expiredCount = 0;
  private seq = 1;
  private readonly matchToleranceTicks: number;

  constructor(matchToleranceTicks = 1) {
    this.matchToleranceTicks = Math.max(0, matchToleranceTicks);
  }

  public reset(): void {
    this.pending = [];
    this.matched = [];
    this.expiredCount = 0;
    this.seq = 1;
  }

  public recordPrediction(input: {
    intersectionId: string;
    approachAxis: 'NS' | 'EW';
    horizonSec: PredictionHorizonSec;
    issuedTick: number;
    issuedAtMs: number;
    predictedValue: number;
    metricKind: 'queue_vehicles' | 'incoming_arrivals';
    dataSource: PredictionSourceType;
    confidence: number | null;
  }): StoredPredictionRecord | null {
    if (!Number.isFinite(input.predictedValue) || input.predictedValue < 0) {
      return null;
    }
    const targetTick = input.issuedTick + input.horizonSec;
    const record: StoredPredictionRecord = {
      id: `pred-${this.seq++}`,
      intersectionId: input.intersectionId,
      approachAxis: input.approachAxis,
      horizonSec: input.horizonSec,
      issuedTick: input.issuedTick,
      targetTick,
      issuedAtIso: new Date(input.issuedAtMs).toISOString(),
      targetAtIso: new Date(input.issuedAtMs + input.horizonSec * 1000).toISOString(),
      predictedValue: round3(input.predictedValue),
      metricKind: input.metricKind,
      dataSource: input.dataSource,
      confidence: input.confidence !== null ? round3(input.confidence) : null,
    };
    this.pending.push(record);
    if (this.pending.length > MAX_PENDING_QUEUE) {
      const overflow = this.pending.length - MAX_PENDING_QUEUE;
      this.pending.splice(0, overflow);
      this.expiredCount += overflow;
    }
    return record;
  }

  /**
   * Matches any pending predictions whose targetTick aligns with observedTick (within tolerance)
   * against the actual observed measurement for the exact same intersection & approach axis.
   * Predictions whose targetTick passed without a matching observation are expired rather than guessed.
   */
  public observeActual(input: {
    intersectionId: string;
    approachAxis: 'NS' | 'EW';
    observedTick: number;
    observedAtMs: number;
    actualValue: number;
    metricKind: 'queue_vehicles' | 'incoming_arrivals';
  }): MatchedPredictionObservation[] {
    if (!Number.isFinite(input.actualValue) || input.actualValue < 0) {
      return [];
    }

    const newlyMatched: MatchedPredictionObservation[] = [];
    const stillPending: StoredPredictionRecord[] = [];

    for (const pred of this.pending) {
      const sameKey =
        pred.intersectionId === input.intersectionId &&
        pred.approachAxis === input.approachAxis &&
        pred.metricKind === input.metricKind;

      if (sameKey && Math.abs(pred.targetTick - input.observedTick) <= this.matchToleranceTicks) {
        const signedError = round3(pred.predictedValue - input.actualValue);
        const absError = round3(Math.abs(signedError));
        const squaredError = round3(signedError * signedError);
        const isZeroActual = input.actualValue <= 1e-9;
        const absPctError = isZeroActual ? null : round3(absError / input.actualValue);

        const match: MatchedPredictionObservation = {
          ...pred,
          actualValue: round3(input.actualValue),
          observedTick: input.observedTick,
          observedAtIso: new Date(input.observedAtMs).toISOString(),
          signedError,
          absError,
          squaredError,
          absPctError,
          isZeroActual,
        };
        newlyMatched.push(match);
        this.matched.push(match);
      } else if (pred.targetTick + this.matchToleranceTicks < input.observedTick && sameKey) {
        // Target horizon passed without matching observation -> expire cleanly
        this.expiredCount += 1;
      } else {
        stillPending.push(pred);
      }
    }

    this.pending = stillPending;
    if (this.matched.length > MAX_MATCHED_HISTORY) {
      this.matched.splice(0, this.matched.length - MAX_MATCHED_HISTORY);
    }
    return newlyMatched;
  }

  public getMatchedObservations(): MatchedPredictionObservation[] {
    return this.matched.map((m) => ({ ...m }));
  }

  public getPendingCount(): number {
    return this.pending.length;
  }

  public getReport(
    evaluatedAtMs = Date.now(),
    intersectionNameLookup?: ReadonlyMap<string, { name: string }>,
  ): PredictionAccuracyReport {
    const overall = computeAccuracyMetrics(this.matched, this.pending.length, this.expiredCount);

    const byHorizon: HorizonAccuracyBreakdown[] = SUPPORTED_HORIZONS.map((horizonSec) => {
      const hMatched = this.matched.filter((m) => m.horizonSec === horizonSec);
      const hPending = this.pending.filter((p) => p.horizonSec === horizonSec).length;
      return {
        horizonSec,
        metrics: computeAccuracyMetrics(hMatched, hPending, 0),
      };
    });

    const pairKeys = new Map<string, { intersectionId: string; approachAxis: 'NS' | 'EW' }>();
    for (const m of this.matched) {
      pairKeys.set(`${m.intersectionId}:${m.approachAxis}`, {
        intersectionId: m.intersectionId,
        approachAxis: m.approachAxis,
      });
    }

    const byIntersectionApproach: IntersectionAccuracyBreakdown[] = Array.from(pairKeys.values())
      .map(({ intersectionId, approachAxis }) => {
        const subset = this.matched.filter(
          (m) => m.intersectionId === intersectionId && m.approachAxis === approachAxis,
        );
        const pendingSub = this.pending.filter(
          (p) => p.intersectionId === intersectionId && p.approachAxis === approachAxis,
        ).length;
        return {
          intersectionId,
          intersectionName:
            intersectionNameLookup?.get(intersectionId)?.name ??
            INTERSECTION_BY_ID.get(intersectionId)?.name ??
            intersectionId,
          approachAxis,
          metrics: computeAccuracyMetrics(subset, pendingSub, 0),
        };
      })
      .sort((a, b) => b.metrics.matchedSamples - a.metrics.matchedSamples);

    const camMatched = this.matched.filter((m) => m.dataSource === 'REAL_CV_INFERENCE');
    const camPending = this.pending.filter((p) => p.dataSource === 'REAL_CV_INFERENCE').length;
    const simMatched = this.matched.filter((m) => m.dataSource === 'SIMULATION');
    const simPending = this.pending.filter((p) => p.dataSource === 'SIMULATION').length;

    const cameraInformed = computeAccuracyMetrics(camMatched, camPending, 0);
    const simulationOnly = computeAccuracyMetrics(simMatched, simPending, 0);

    let comparisonSummary: string;
    if (cameraInformed.matchedSamples === 0 && simulationOnly.matchedSamples === 0) {
      comparisonSummary =
        'No matched prediction-to-observation pairs yet. Advance simulation beyond the 15s horizon to measure actual error.';
    } else if (cameraInformed.matchedSamples === 0) {
      comparisonSummary = `Simulation-only forecasts have ${simulationOnly.matchedSamples} matched samples (MAE ${simulationOnly.mae}, RMSE ${simulationOnly.rmse}). Camera-informed accuracy is unavailable until validated CV telemetry is active across a forecast horizon.`;
    } else if (simulationOnly.matchedSamples === 0) {
      comparisonSummary = `Camera-informed forecasts have ${cameraInformed.matchedSamples} matched samples (MAE ${cameraInformed.mae}, RMSE ${cameraInformed.rmse}). No simulation-only baseline pairs recorded in this window.`;
    } else {
      const maeDelta = round3((cameraInformed.mae ?? 0) - (simulationOnly.mae ?? 0));
      const direction =
        maeDelta < -0.05
          ? `lower MAE by ${Math.abs(maeDelta)}`
          : maeDelta > 0.05
            ? `higher MAE by ${maeDelta}`
            : 'comparable MAE';
      comparisonSummary =
        `Camera-informed (${cameraInformed.matchedSamples} pairs, MAE ${cameraInformed.mae}, RMSE ${cameraInformed.rmse}) shows ${direction} vs Simulation-only (${simulationOnly.matchedSamples} pairs, MAE ${simulationOnly.mae}, RMSE ${simulationOnly.rmse}).`;
    }

    let windowFromIso: string | null = null;
    let windowToIso: string | null = null;
    if (this.matched.length > 0) {
      let minMs = Infinity;
      let maxMs = -Infinity;
      for (const m of this.matched) {
        const ms = Date.parse(m.observedAtIso);
        if (Number.isFinite(ms)) {
          if (ms < minMs) minMs = ms;
          if (ms > maxMs) maxMs = ms;
        }
      }
      if (Number.isFinite(minMs)) windowFromIso = new Date(minMs).toISOString();
      if (Number.isFinite(maxMs)) windowToIso = new Date(maxMs).toISOString();
    }

    return {
      overall,
      byHorizon,
      byIntersectionApproach,
      cameraInformed,
      simulationOnly,
      comparisonSummary,
      evaluatedAtIso: new Date(evaluatedAtMs).toISOString(),
      dataProvenance: 'OBSERVED_VS_PREDICTED_MATCHED',
      evaluationWindow: {
        fromIso: windowFromIso,
        toIso: windowToIso,
        totalMatchedPairs: this.matched.length,
        sourceBreakdown: {
          cameraMatched: camMatched.length,
          simulationMatched: simMatched.length,
        },
      },
    };
  }
}
