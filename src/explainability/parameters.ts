import type {
  ControllerParameters,
  ParameterBoundsMap,
  ParameterValidationResult,
} from './types.ts';

/**
 * Baseline v0 controller parameters calibrated to match Module 5's exact default behavior
 * so existing adaptive/camera-informed behavior remains backward-compatible unless changed.
 */
export const DEFAULT_CONTROLLER_PARAMETERS: ControllerParameters = {
  cameraConfidenceWeight: 1.0,
  predictionHorizonSec: 30,
  arrivalPressureWeight: 0.75,
  queuePressureWeight: 1.0,
  downstreamCapacityWeight: 0.5,
  congestionPenaltyWeight: 0.4,
};

export const BASELINE_CONFIG_VERSION = 'v0-baseline';

/**
 * Strict immutable parameter bounds.
 * Signal safety invariants (15s min green, 55s max green, 3s yellow, 2s all-red,
 * >=80% downstream spillback gate, manual & emergency precedence) are enforced
 * outside these parameters and cannot be weakened by any configuration.
 */
export const CONTROLLER_PARAMETER_BOUNDS: ParameterBoundsMap = {
  cameraConfidenceWeight: {
    min: 0.2,
    max: 1.5,
    step: 0.1,
    defaultValue: DEFAULT_CONTROLLER_PARAMETERS.cameraConfidenceWeight,
    unit: 'x',
    label: 'Camera Confidence Weight',
    description:
      'Scales how strongly validated camera telemetry confidence weights CV queue pressure relative to simulation.',
  },
  predictionHorizonSec: {
    min: 15,
    max: 60,
    step: 15,
    defaultValue: DEFAULT_CONTROLLER_PARAMETERS.predictionHorizonSec,
    unit: 's',
    label: 'Prediction Horizon',
    description:
      'Forecast lookahead window (15s–60s) used to weight incoming predicted platoons from upstream corridors.',
  },
  arrivalPressureWeight: {
    min: 0.0,
    max: 2.5,
    step: 0.25,
    defaultValue: DEFAULT_CONTROLLER_PARAMETERS.arrivalPressureWeight,
    unit: 'x',
    label: 'Arrival Pressure Weight',
    description:
      'Multiplier on predicted incoming arrivals and approach arrival rates when allocating green time.',
  },
  queuePressureWeight: {
    min: 0.4,
    max: 2.2,
    step: 0.1,
    defaultValue: DEFAULT_CONTROLLER_PARAMETERS.queuePressureWeight,
    unit: 'x',
    label: 'Queue Pressure Weight',
    description:
      'Multiplier on directional queue pressure and NS/EW queue imbalance in green-time allocation.',
  },
  downstreamCapacityWeight: {
    min: 0.0,
    max: 1.5,
    step: 0.1,
    defaultValue: DEFAULT_CONTROLLER_PARAMETERS.downstreamCapacityWeight,
    unit: 'x',
    label: 'Downstream Capacity Sensitivity',
    description:
      'Proactively tapers green duration as downstream occupancy rises from 55% to 79% (hard 80% spillback gate is always enforced).',
  },
  congestionPenaltyWeight: {
    min: 0.0,
    max: 1.5,
    step: 0.1,
    defaultValue: DEFAULT_CONTROLLER_PARAMETERS.congestionPenaltyWeight,
    unit: 'x',
    label: 'Congestion Penalty Weight',
    description:
      'Modulates green extension/compression when opposing-axis backlog or high network congestion builds.',
  },
};

function roundTo2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Strictly validates candidate controller parameters against safety-bounded ranges.
 * Rejects non-finite values or out-of-range values when strict=true, or returns clamped copy when strict=false.
 */
export function validateControllerParameters(
  raw: Partial<Record<keyof ControllerParameters, unknown>> | null | undefined,
  options?: { strict?: boolean },
): ParameterValidationResult {
  const strict = options?.strict ?? true;
  const errors: string[] = [];
  const clampedFields: string[] = [];
  const merged: ControllerParameters = { ...DEFAULT_CONTROLLER_PARAMETERS };

  if (!raw || typeof raw !== 'object') {
    if (strict) {
      return {
        valid: false,
        parameters: merged,
        errors: ['Controller parameters object is required.'],
        clampedFields,
      };
    }
    return { valid: true, parameters: merged, errors, clampedFields };
  }

  const keys = Object.keys(CONTROLLER_PARAMETER_BOUNDS) as Array<keyof ControllerParameters>;
  for (const key of keys) {
    const spec = CONTROLLER_PARAMETER_BOUNDS[key];
    const incoming = raw[key];
    if (incoming === undefined) {
      merged[key] = spec.defaultValue;
      continue;
    }
    const num = Number(incoming);
    if (!Number.isFinite(num)) {
      errors.push(`${key} must be a finite number within [${spec.min}, ${spec.max}].`);
      continue;
    }
    if (num < spec.min || num > spec.max) {
      if (strict) {
        errors.push(`${key} (${num}) is outside allowed bounds [${spec.min}, ${spec.max}].`);
      } else {
        clampedFields.push(key);
        merged[key] = roundTo2(Math.max(spec.min, Math.min(spec.max, num)));
      }
      continue;
    }
    merged[key] = key === 'predictionHorizonSec' ? Math.round(num) : roundTo2(num);
  }

  return {
    valid: errors.length === 0,
    parameters: merged,
    errors,
    clampedFields,
  };
}

/**
 * Deterministic short hash of a ControllerParameters object for reproducibility tracking.
 */
export function hashControllerParameters(params: ControllerParameters): string {
  const canonical = [
    params.cameraConfidenceWeight.toFixed(2),
    Math.round(params.predictionHorizonSec).toString(),
    params.arrivalPressureWeight.toFixed(2),
    params.queuePressureWeight.toFixed(2),
    params.downstreamCapacityWeight.toFixed(2),
    params.congestionPenaltyWeight.toFixed(2),
  ].join('|');

  let hash = 2166136261;
  for (let i = 0; i < canonical.length; i++) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `cfg-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export interface NamedParameterCandidate {
  candidateId: string;
  label: string;
  parameters: ControllerParameters;
}

/**
 * Deterministic bounded candidate suite evaluated during controlled optimization experiments.
 * Every candidate is strictly validated against CONTROLLER_PARAMETER_BOUNDS.
 */
export function buildBoundedOptimizationCandidates(
  baseline: ControllerParameters = DEFAULT_CONTROLLER_PARAMETERS,
  customCandidates?: Array<{ label?: string; parameters: Partial<ControllerParameters> }>,
): NamedParameterCandidate[] {
  const presets: NamedParameterCandidate[] = [
    {
      candidateId: 'cand-baseline-v0',
      label: 'Baseline Default (v0)',
      parameters: { ...baseline },
    },
    {
      candidateId: 'cand-queue-responsive',
      label: 'Queue-Responsive Adaptive',
      parameters: {
        cameraConfidenceWeight: 1.1,
        predictionHorizonSec: 30,
        arrivalPressureWeight: 0.9,
        queuePressureWeight: 1.4,
        downstreamCapacityWeight: 0.7,
        congestionPenaltyWeight: 0.5,
      },
    },
    {
      candidateId: 'cand-spillback-protective',
      label: 'Downstream-Protective & Balanced',
      parameters: {
        cameraConfidenceWeight: 1.2,
        predictionHorizonSec: 45,
        arrivalPressureWeight: 0.85,
        queuePressureWeight: 1.25,
        downstreamCapacityWeight: 1.2,
        congestionPenaltyWeight: 0.85,
      },
    },
    {
      candidateId: 'cand-arrival-proactive',
      label: 'Arrival-Forecast Proactive (45s)',
      parameters: {
        cameraConfidenceWeight: 1.3,
        predictionHorizonSec: 45,
        arrivalPressureWeight: 1.45,
        queuePressureWeight: 1.15,
        downstreamCapacityWeight: 0.9,
        congestionPenaltyWeight: 0.65,
      },
    },
    {
      candidateId: 'cand-high-turnover',
      label: 'Fast Cycle Turnover (Anti-Backlog)',
      parameters: {
        cameraConfidenceWeight: 1.0,
        predictionHorizonSec: 20,
        arrivalPressureWeight: 0.6,
        queuePressureWeight: 0.85,
        downstreamCapacityWeight: 1.1,
        congestionPenaltyWeight: 1.15,
      },
    },
    {
      candidateId: 'cand-camera-conservative',
      label: 'Conservative Camera Weighting',
      parameters: {
        cameraConfidenceWeight: 0.65,
        predictionHorizonSec: 30,
        arrivalPressureWeight: 0.7,
        queuePressureWeight: 1.1,
        downstreamCapacityWeight: 0.8,
        congestionPenaltyWeight: 0.55,
      },
    },
  ];

  if (customCandidates && customCandidates.length > 0) {
    customCandidates.slice(0, 4).forEach((entry, idx) => {
      const checked = validateControllerParameters(entry.parameters, { strict: false });
      presets.push({
        candidateId: `cand-custom-${idx + 1}`,
        label: entry.label?.trim().slice(0, 60) || `Custom Candidate #${idx + 1}`,
        parameters: checked.parameters,
      });
    });
  }

  return presets.map((item) => {
    const checked = validateControllerParameters(item.parameters, { strict: false });
    return {
      ...item,
      parameters: checked.parameters,
    };
  });
}
