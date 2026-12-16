import type { ControlDataSource } from '../predictive/types.ts';
import type { SignalControlMode, SignalPhase } from '../types/traffic.ts';
import { DEFAULT_CONTROLLER_PARAMETERS } from './parameters.ts';
import type {
  ControllerParameters,
  DecisionAlternativeComparison,
  SignalDecisionExplanation,
} from './types.ts';

export interface BuildDecisionExplanationInput {
  intersectionId: string;
  intersectionName: string;
  approachAxis: 'NS' | 'EW';
  signalPhase: SignalPhase;
  controlMode: SignalControlMode;
  activeSource: ControlDataSource;
  tick: number;
  recordedAtIso: string;
  configVersion: string;
  queueOnSelectedAxis: number;
  queueOnOpposingAxis: number;
  estimatedQueuePressure: number;
  currentArrivalRateVehPerMin: number;
  predictedArrivalsInHorizon: number;
  downstreamOccupancyPct: number;
  cameraConfidence: number | null;
  telemetryFreshnessSec: number | null;
  telemetryStatus: string;
  activeParameters: ControllerParameters;
  baseGreenSec: number;
  queuePressureAdjustmentSec: number;
  arrivalPressureAdjustmentSec: number;
  downstreamCapacityAdjustmentSec: number;
  congestionAdjustmentSec: number;
  coordinationAdjustmentSec: number;
  unclampedTargetSec: number;
  selectedGreenSec: number;
  minGreenFloorSec: number;
  maxGreenCeilingSec: number;
  constraintsApplied: string[];
  fixedBaselineSec: number;
  spillbackGated: boolean;
  reasonText: string;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Generates a transparent, controller-faithful explanation directly from actual signal
 * calculation inputs, active constraints, and counterfactual alternative durations.
 */
export function buildSignalDecisionExplanation(
  input: BuildDecisionExplanationInput,
): SignalDecisionExplanation {
  const receivingCapacityPct = Math.max(0, Math.min(100, Math.round(100 - input.downstreamOccupancyPct)));
  const spillbackRiskLevel: 'low' | 'moderate' | 'high' =
    input.downstreamOccupancyPct >= 80
      ? 'high'
      : input.downstreamOccupancyPct >= 60
        ? 'moderate'
        : 'low';

  const dataProvenance: 'REAL_CV_INFERENCE' | 'SIMULATION' | 'MANUAL' =
    input.controlMode === 'manual'
      ? 'MANUAL'
      : input.activeSource === 'REAL_CV_INFERENCE'
        ? 'REAL_CV_INFERENCE'
        : 'SIMULATION';

  // Counterfactual 1: Fixed-time baseline duration
  const fixedDelta = input.selectedGreenSec - input.fixedBaselineSec;
  const fixedReason =
    input.controlMode === 'fixed'
      ? 'Fixed-time mode is actively locked on this intersection.'
      : fixedDelta === 0
        ? `Adaptive calculation converged to the same ${input.fixedBaselineSec}s duration as fixed timing under current balanced demand.`
        : fixedDelta > 0
          ? `Fixed ${input.fixedBaselineSec}s would under-serve the observed ${input.approachAxis} queue pressure (${round2(input.estimatedQueuePressure)}) and ${round2(input.predictedArrivalsInHorizon)} predicted arrivals by ${fixedDelta}s.`
          : input.spillbackGated
            ? `Fixed ${input.fixedBaselineSec}s would release traffic into a ${Math.round(input.downstreamOccupancyPct)}% full downstream link, elevating spillback risk.`
            : `Fixed ${input.fixedBaselineSec}s would hold green ${Math.abs(fixedDelta)}s longer than needed for low ${input.approachAxis} demand while delaying the opposing axis (${input.queueOnOpposingAxis} queued).`;

  // Counterfactual 2: Unclamped demand-only target (ignoring safety bounds & spillback gate)
  const roundedUnclamped = Math.round(input.unclampedTargetSec);
  const unclampedReason = input.spillbackGated
    ? `Un-gated demand duration (${roundedUnclamped}s) was overridden by the mandatory >=80% downstream spillback gate to hold at the ${input.minGreenFloorSec}s pedestrian-safe floor.`
    : roundedUnclamped < input.minGreenFloorSec
      ? `Raw demand target (${roundedUnclamped}s) fell below the mandatory ${input.minGreenFloorSec}s pedestrian clearance floor and was clamped upward.`
      : roundedUnclamped > input.maxGreenCeilingSec
        ? `Raw demand target (${roundedUnclamped}s) exceeded the ${input.maxGreenCeilingSec}s safety ceiling and was capped to prevent opposing-axis starvation.`
        : `Raw demand target (${roundedUnclamped}s) was already inside [${input.minGreenFloorSec}s, ${input.maxGreenCeilingSec}s] safety bounds with no clamping override required.`;

  // Counterfactual 3: Baseline v0 default weights comparison (only meaningful for adaptive/coordinated)
  const baselineDiff =
    Math.abs(input.activeParameters.queuePressureWeight - DEFAULT_CONTROLLER_PARAMETERS.queuePressureWeight) +
    Math.abs(input.activeParameters.arrivalPressureWeight - DEFAULT_CONTROLLER_PARAMETERS.arrivalPressureWeight) +
    Math.abs(input.activeParameters.downstreamCapacityWeight - DEFAULT_CONTROLLER_PARAMETERS.downstreamCapacityWeight) +
    Math.abs(input.activeParameters.congestionPenaltyWeight - DEFAULT_CONTROLLER_PARAMETERS.congestionPenaltyWeight);

  const baselineApproxGreen = Math.max(
    input.minGreenFloorSec,
    Math.min(
      input.maxGreenCeilingSec,
      Math.round(
        input.baseGreenSec +
          (input.activeParameters.queuePressureWeight > 0
            ? (input.queuePressureAdjustmentSec / input.activeParameters.queuePressureWeight) *
              DEFAULT_CONTROLLER_PARAMETERS.queuePressureWeight
            : 0) +
          (input.activeParameters.arrivalPressureWeight > 0
            ? (input.arrivalPressureAdjustmentSec / input.activeParameters.arrivalPressureWeight) *
              DEFAULT_CONTROLLER_PARAMETERS.arrivalPressureWeight
            : 0) +
          input.coordinationAdjustmentSec,
      ),
    ),
  );

  const alternativesConsidered: DecisionAlternativeComparison[] = [
    {
      optionId: 'fixed_30s',
      label: `Fixed-Time Plan (${input.fixedBaselineSec}s)`,
      alternativeGreenSec: input.fixedBaselineSec,
      deltaFromSelectedSec: input.selectedGreenSec - input.fixedBaselineSec,
      reasonNotSelected: fixedReason,
    },
    {
      optionId: 'unconstrained_demand',
      label: `Unconstrained Demand Target (${roundedUnclamped}s)`,
      alternativeGreenSec: roundedUnclamped,
      deltaFromSelectedSec: input.selectedGreenSec - roundedUnclamped,
      reasonNotSelected: unclampedReason,
    },
  ];

  if (baselineDiff > 0.01 && input.controlMode !== 'fixed' && input.controlMode !== 'manual') {
    alternativesConsidered.push({
      optionId: 'baseline_v0',
      label: `Baseline v0 Weights (${baselineApproxGreen}s)`,
      alternativeGreenSec: baselineApproxGreen,
      deltaFromSelectedSec: input.selectedGreenSec - baselineApproxGreen,
      reasonNotSelected:
        baselineApproxGreen === input.selectedGreenSec
          ? `Active config ${input.configVersion} produced the same bounded duration as baseline v0 on this cycle.`
          : `Active config ${input.configVersion} adjusted duration by ${input.selectedGreenSec - baselineApproxGreen > 0 ? '+' : ''}${input.selectedGreenSec - baselineApproxGreen}s based on tuned queue/arrival/downstream weights.`,
    });
  }

  const telemetrySnippet =
    input.activeSource === 'REAL_CV_INFERENCE' && input.cameraConfidence !== null
      ? `Validated camera telemetry (confidence ${Math.round(input.cameraConfidence * 100)}%, age ${input.telemetryFreshnessSec ?? 0}s)`
      : `Simulation state (${input.telemetryStatus})`;

  const constraintSnippet =
    input.constraintsApplied.length > 0
      ? `Constraints active: ${input.constraintsApplied.join(', ')}.`
      : 'No override constraints triggered.';

  const summary =
    `${input.intersectionName} (${input.approachAxis}) allocated ${input.selectedGreenSec}s GREEN via ${input.controlMode} mode ` +
    `[${telemetrySnippet}]. Queue=${input.queueOnSelectedAxis} vs opposing=${input.queueOnOpposingAxis}, ` +
    `pressure=${round2(input.estimatedQueuePressure)}, predicted arrivals=${round2(input.predictedArrivalsInHorizon)} (${input.activeParameters.predictionHorizonSec}s), ` +
    `downstream capacity=${receivingCapacityPct}%. ${constraintSnippet}`;

  const whyNotAlternatives = alternativesConsidered
    .map((alt) => `${alt.label}: ${alt.reasonNotSelected}`)
    .join(' ');

  return {
    id: `dec-${input.intersectionId}-${input.tick}-${input.approachAxis}`,
    intersectionId: input.intersectionId,
    intersectionName: input.intersectionName,
    approachAxis: input.approachAxis,
    signalPhase: input.signalPhase,
    controlMode: input.controlMode,
    activeSource: input.activeSource,
    dataProvenance,
    tick: input.tick,
    recordedAtIso: input.recordedAtIso,
    configVersion: input.configVersion,
    inputs: {
      queueOnSelectedAxis: input.queueOnSelectedAxis,
      queueOnOpposingAxis: input.queueOnOpposingAxis,
      estimatedQueuePressure: round2(input.estimatedQueuePressure),
      currentArrivalRateVehPerMin: round2(input.currentArrivalRateVehPerMin),
      predictedArrivalsInHorizon: round2(input.predictedArrivalsInHorizon),
      predictionHorizonSec: input.activeParameters.predictionHorizonSec,
      downstreamOccupancyPct: Math.round(input.downstreamOccupancyPct),
      downstreamReceivingCapacityPct: receivingCapacityPct,
      spillbackRiskLevel,
      cameraConfidence: input.cameraConfidence !== null ? round2(input.cameraConfidence) : null,
      telemetryFreshnessSec:
        input.telemetryFreshnessSec !== null ? round2(input.telemetryFreshnessSec) : null,
      telemetryStatus: input.telemetryStatus,
      activeParameters: { ...input.activeParameters },
    },
    calculation: {
      baseGreenSec: round2(input.baseGreenSec),
      queuePressureAdjustmentSec: round2(input.queuePressureAdjustmentSec),
      arrivalPressureAdjustmentSec: round2(input.arrivalPressureAdjustmentSec),
      downstreamCapacityAdjustmentSec: round2(input.downstreamCapacityAdjustmentSec),
      congestionAdjustmentSec: round2(input.congestionAdjustmentSec),
      coordinationAdjustmentSec: round2(input.coordinationAdjustmentSec),
      unclampedTargetSec: round2(input.unclampedTargetSec),
      selectedGreenSec: input.selectedGreenSec,
      minGreenFloorSec: input.minGreenFloorSec,
      maxGreenCeilingSec: input.maxGreenCeilingSec,
    },
    constraintsApplied: [...input.constraintsApplied],
    alternativesConsidered,
    summary,
    whyNotAlternatives,
  };
}
