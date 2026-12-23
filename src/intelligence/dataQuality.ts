import { classifyCongestion } from '../simulation/algorithms.ts';
import type {
  BhopalNetworkGraph,
  CongestionLevel,
  RoadSegment,
  SegmentMetrics,
  SignalState,
  SimulationSnapshot,
} from '../types/traffic.ts';

/**
 * Standardized Data Source Provenance categories across UrbanFlow.
 * Never collapse simulated, predicted, camera-observed, and unavailable data.
 */
export type StandardProvenance =
  | 'Real OSM Geometry'
  | 'Local Camera Observation'
  | 'Uploaded Video Observation'
  | 'Simulated Traffic'
  | 'Forecast / Prediction'
  | 'Unavailable';

export type HealthCheckStatus = 'Healthy' | 'Warning' | 'Unavailable';

export type StandardizedRoadStatus =
  | 'Smooth'
  | 'Moderate'
  | 'Heavy'
  | 'Severe'
  | 'Closed'
  | 'Unavailable';

/**
 * Documented congestion classification rules mirroring src/simulation/algorithms.ts#classifyCongestion.
 * Every page (Overview, Map, Road Traffic Status, Junctions, Analytics) must derive status from this rule.
 */
export const CONGESTION_RULE_THRESHOLDS = {
  severeOccupancyPct: 80,
  severeSpeedRatioMax: 0.28,
  heavyOccupancyPct: 55,
  heavySpeedRatioMax: 0.52,
  moderateOccupancyPct: 28,
  moderateSpeedRatioMax: 0.78,
} as const;

export const CONGESTION_RULE_SUMMARY =
  'Smooth: <28% occ & >=78% speed limit · Moderate: 28–54% occ or 52–77% speed · Heavy: 55–79% occ or 28–51% speed · Severe: >=80% occ or <28% speed · Closed: full road closure.';

export const MAX_PLAUSIBLE_SPEED_KMH = 140;
export const STALE_OBSERVATION_THRESHOLD_SEC = 15;

export function congestionLevelToStatusLabel(
  level: CongestionLevel | null | undefined,
  options?: { closed?: boolean; closureSeverity?: 'full' | 'partial' },
): StandardizedRoadStatus {
  if (options?.closed && options.closureSeverity !== 'partial') {
    return 'Closed';
  }
  if (!level) return 'Unavailable';
  switch (level) {
    case 'free':
      return 'Smooth';
    case 'moderate':
      return 'Moderate';
    case 'heavy':
      return 'Heavy';
    case 'gridlock':
      return 'Severe';
    default:
      return 'Unavailable';
  }
}

export function statusLabelToTone(
  status: StandardizedRoadStatus,
): 'good' | 'warning' | 'critical' | 'neutral' {
  switch (status) {
    case 'Smooth':
      return 'good';
    case 'Moderate':
      return 'warning';
    case 'Heavy':
    case 'Severe':
    case 'Closed':
      return 'critical';
    case 'Unavailable':
      return 'neutral';
  }
}

/**
 * Classifies standardized congestion strictly via algorithms.ts classifyCongestion.
 * Returns null if required measurements are missing or invalid (never silently defaults to Smooth).
 */
export function classifyStandardRoadStatus(params: {
  metrics: SegmentMetrics | null | undefined;
  speedLimitKmh: number;
}): {
  level: CongestionLevel | null;
  status: StandardizedRoadStatus;
  occupancyPct: number | null;
  avgSpeedKmh: number | null;
} {
  const { metrics, speedLimitKmh } = params;
  if (!metrics) {
    return { level: null, status: 'Unavailable', occupancyPct: null, avgSpeedKmh: null };
  }
  if (metrics.closed && metrics.closureSeverity !== 'partial') {
    return {
      level: 'gridlock',
      status: 'Closed',
      occupancyPct: isValidFiniteNumber(metrics.forwardOccupancyPct)
        ? clampPct(Math.max(metrics.forwardOccupancyPct, metrics.reverseOccupancyPct))
        : 100,
      avgSpeedKmh: 0,
    };
  }
  const hasOcc =
    isValidFiniteNumber(metrics.forwardOccupancyPct) &&
    isValidFiniteNumber(metrics.reverseOccupancyPct);
  const hasSpeed = isValidFiniteNumber(metrics.avgSpeedKmh) && metrics.avgSpeedKmh >= 0;
  if (!hasOcc || !hasSpeed) {
    return { level: null, status: 'Unavailable', occupancyPct: null, avgSpeedKmh: null };
  }
  const occ = Math.max(metrics.forwardOccupancyPct, metrics.reverseOccupancyPct);
  const level =
    metrics.congestionLevel ??
    classifyCongestion(metrics.avgSpeedKmh, Math.max(1, speedLimitKmh), occ);
  return {
    level,
    status: congestionLevelToStatusLabel(level, {
      closed: metrics.closed,
      closureSeverity: metrics.closureSeverity,
    }),
    occupancyPct: clampPct(occ),
    avgSpeedKmh: Number(metrics.avgSpeedKmh.toFixed(1)),
  };
}

export function isValidFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isValidCoordinate(lat: unknown, lng: unknown): boolean {
  return (
    isValidFiniteNumber(lat) &&
    isValidFiniteNumber(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export function isValidTimestampIso(iso: string | null | undefined): boolean {
  if (!iso || typeof iso !== 'string') return false;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed);
}

export function isObservationStale(params: {
  timestampIso?: string | null;
  telemetryAgeSec?: number | null;
  thresholdSec?: number;
  nowMs?: number;
}): boolean {
  const threshold = params.thresholdSec ?? STALE_OBSERVATION_THRESHOLD_SEC;
  if (isValidFiniteNumber(params.telemetryAgeSec)) {
    return params.telemetryAgeSec > threshold;
  }
  if (!isValidTimestampIso(params.timestampIso)) return true;
  const now = params.nowMs ?? Date.now();
  const ageSec = (now - Date.parse(params.timestampIso as string)) / 1000;
  return ageSec > threshold;
}

function clampPct(val: number): number {
  return Math.max(0, Math.min(100, Math.round(val)));
}

/**
 * Computes estimated travel time in seconds strictly from lengthMeters and avgSpeedKmh.
 * Returns null if road is fully closed, speed is missing, or speed is <= 0.
 */
export function computeEstimatedTravelTimeSec(params: {
  lengthMeters: number;
  avgSpeedKmh: number | null;
  closed?: boolean;
  closureSeverity?: 'full' | 'partial';
}): number | null {
  if (params.closed && params.closureSeverity !== 'partial') return null;
  if (!isValidFiniteNumber(params.lengthMeters) || params.lengthMeters <= 0) return null;
  if (!isValidFiniteNumber(params.avgSpeedKmh) || params.avgSpeedKmh <= 0) return null;
  const speedMs = (params.avgSpeedKmh * 1000) / 3600;
  return Math.round(params.lengthMeters / speedMs);
}

export function formatTravelTimeSec(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return 'Unavailable';
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const mins = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

export interface StandardRoadMetricRow {
  segmentId: string;
  name: string;
  areaLabel: string;
  roadClass: RoadSegment['roadClass'];
  lengthMeters: number;
  speedLimitKmh: number;
  fromName: string;
  toName: string;
  status: StandardizedRoadStatus;
  congestionLevel: CongestionLevel | null;
  avgSpeedKmh: number | null;
  flowVehPerHour: number | null;
  vehicleCount: number | null;
  occupancyPct: number | null;
  forwardOccupancyPct: number | null;
  reverseOccupancyPct: number | null;
  estimatedTravelTimeSec: number | null;
  freeFlowTravelTimeSec: number | null;
  delaySec: number | null;
  closed: boolean;
  closureSeverity: 'full' | 'partial' | undefined;
  closureReason: string | undefined;
  lastUpdatedIso: string | null;
  isStale: boolean;
  provenance: StandardProvenance;
  hasRealCvEndpoint: boolean;
}

export function buildStandardRoadMetrics(
  network: BhopalNetworkGraph,
  snapshot: SimulationSnapshot | null,
  options?: { telemetryAgeSec?: number; isTelemetryStale?: boolean; nowMs?: number },
): StandardRoadMetricRow[] {
  const nodeById = new Map(network.intersections.map((n) => [n.id, n]));
  const lastUpdatedIso = snapshot?.timestampIso ?? null;
  const isStale =
    options?.isTelemetryStale ??
    (snapshot
      ? isObservationStale({
          timestampIso: snapshot.timestampIso,
          telemetryAgeSec: options?.telemetryAgeSec,
          nowMs: options?.nowMs,
        })
      : true);

  return network.segments.map((seg) => {
    const fromNode = nodeById.get(seg.fromId);
    const toNode = nodeById.get(seg.toId);
    const metrics = snapshot?.segmentMetrics[seg.id];
    const fromSig = snapshot?.signals[seg.fromId];
    const toSig = snapshot?.signals[seg.toId];
    const fromPred = snapshot?.predictiveControl?.trafficStates[seg.fromId];
    const toPred = snapshot?.predictiveControl?.trafficStates[seg.toId];

    const hasRealCvEndpoint = Boolean(
      (fromSig?.activeControlSource === 'REAL_CV_INFERENCE' && !fromPred?.fallbackActive) ||
        (toSig?.activeControlSource === 'REAL_CV_INFERENCE' && !toPred?.fallbackActive),
    );

    const classified = classifyStandardRoadStatus({
      metrics,
      speedLimitKmh: seg.speedLimitKmh,
    });

    const vehicleCount =
      metrics && isValidFiniteNumber(metrics.vehicleCount) && metrics.vehicleCount >= 0
        ? metrics.vehicleCount
        : null;
    const flowVehPerHour =
      metrics && isValidFiniteNumber(metrics.flowVehPerHour) && metrics.flowVehPerHour >= 0
        ? Math.round(metrics.flowVehPerHour)
        : null;
    const forwardOccupancyPct =
      metrics && isValidFiniteNumber(metrics.forwardOccupancyPct)
        ? clampPct(metrics.forwardOccupancyPct)
        : null;
    const reverseOccupancyPct =
      metrics && isValidFiniteNumber(metrics.reverseOccupancyPct)
        ? clampPct(metrics.reverseOccupancyPct)
        : null;

    const freeFlowTravelTimeSec = computeEstimatedTravelTimeSec({
      lengthMeters: seg.lengthMeters,
      avgSpeedKmh: seg.speedLimitKmh,
    });
    const estimatedTravelTimeSec = computeEstimatedTravelTimeSec({
      lengthMeters: seg.lengthMeters,
      avgSpeedKmh: classified.avgSpeedKmh,
      closed: metrics?.closed,
      closureSeverity: metrics?.closureSeverity,
    });
    const delaySec =
      estimatedTravelTimeSec !== null && freeFlowTravelTimeSec !== null
        ? Math.max(0, estimatedTravelTimeSec - freeFlowTravelTimeSec)
        : null;

    const provenance: StandardProvenance = !metrics
      ? 'Unavailable'
      : hasRealCvEndpoint
        ? 'Local Camera Observation'
        : 'Simulated Traffic';

    const areaLabel = fromNode
      ? toNode && toNode.area !== fromNode.area
        ? `${fromNode.area} – ${toNode.area}`
        : fromNode.area
      : 'Bhopal';

    return {
      segmentId: seg.id,
      name: seg.name,
      areaLabel,
      roadClass: seg.roadClass,
      lengthMeters: seg.lengthMeters,
      speedLimitKmh: seg.speedLimitKmh,
      fromName: fromNode?.name ?? 'Unknown',
      toName: toNode?.name ?? 'Unknown',
      status: classified.status,
      congestionLevel: classified.level,
      avgSpeedKmh: classified.avgSpeedKmh,
      flowVehPerHour,
      vehicleCount,
      occupancyPct: classified.occupancyPct,
      forwardOccupancyPct,
      reverseOccupancyPct,
      estimatedTravelTimeSec,
      freeFlowTravelTimeSec,
      delaySec,
      closed: Boolean(metrics?.closed),
      closureSeverity: metrics?.closureSeverity,
      closureReason: metrics?.closureReason,
      lastUpdatedIso,
      isStale,
      provenance,
      hasRealCvEndpoint,
    };
  });
}

export interface StandardJunctionMetricRow {
  intersectionId: string;
  name: string;
  area: string;
  corridor: string;
  status: StandardizedRoadStatus;
  occupancyPct: number | null;
  queueLength: number | null;
  incomingVehicleCount: number | null;
  directionCounts: { N: number; S: number; E: number; W: number } | null;
  avgWaitTimeSec: number | null; // Engine only tracks network-wide avgWaitSec, never fabricated per-junction
  signalPhase: SignalState['phase'] | null;
  activeAxis: SignalState['activeAxis'] | null;
  remainingSeconds: number | null;
  controlMode: SignalState['controlMode'] | null;
  spillbackGated: boolean;
  emergencyPreempted: boolean;
  lastUpdatedIso: string | null;
  isStale: boolean;
  provenance: StandardProvenance;
}

export function buildStandardJunctionMetrics(
  network: BhopalNetworkGraph,
  snapshot: SimulationSnapshot | null,
  options?: { telemetryAgeSec?: number; isTelemetryStale?: boolean; nowMs?: number },
): StandardJunctionMetricRow[] {
  const lastUpdatedIso = snapshot?.timestampIso ?? null;
  const isStale =
    options?.isTelemetryStale ??
    (snapshot
      ? isObservationStale({
          timestampIso: snapshot.timestampIso,
          telemetryAgeSec: options?.telemetryAgeSec,
          nowMs: options?.nowMs,
        })
      : true);

  return network.intersections.map((node) => {
    const sig = snapshot?.signals[node.id];
    const pred = snapshot?.predictiveControl?.trafficStates[node.id];
    if (!sig) {
      return {
        intersectionId: node.id,
        name: node.name,
        area: node.area,
        corridor: node.corridor,
        status: 'Unavailable',
        occupancyPct: null,
        queueLength: null,
        incomingVehicleCount: null,
        directionCounts: null,
        avgWaitTimeSec: null,
        signalPhase: null,
        activeAxis: null,
        remainingSeconds: null,
        controlMode: null,
        spillbackGated: false,
        emergencyPreempted: false,
        lastUpdatedIso,
        isStale,
        provenance: 'Unavailable',
      };
    }

    const occ = isValidFiniteNumber(sig.occupancyPct) ? clampPct(sig.occupancyPct) : null;
    const status: StandardizedRoadStatus =
      occ === null
        ? 'Unavailable'
        : occ >= CONGESTION_RULE_THRESHOLDS.severeOccupancyPct
          ? 'Severe'
          : occ >= CONGESTION_RULE_THRESHOLDS.heavyOccupancyPct
            ? 'Heavy'
            : occ >= CONGESTION_RULE_THRESHOLDS.moderateOccupancyPct
              ? 'Moderate'
              : 'Smooth';

    const queueLength =
      isValidFiniteNumber(sig.queueByAxis.NS) && isValidFiniteNumber(sig.queueByAxis.EW)
        ? Math.max(0, Math.round(sig.queueByAxis.NS + sig.queueByAxis.EW))
        : null;

    const dir = sig.directionalCounts;
    const dirValid =
      isValidFiniteNumber(dir.N) &&
      isValidFiniteNumber(dir.S) &&
      isValidFiniteNumber(dir.E) &&
      isValidFiniteNumber(dir.W);
    const directionCounts = dirValid
      ? {
          N: Math.max(0, Math.round(dir.N)),
          S: Math.max(0, Math.round(dir.S)),
          E: Math.max(0, Math.round(dir.E)),
          W: Math.max(0, Math.round(dir.W)),
        }
      : null;
    const incomingVehicleCount = directionCounts
      ? directionCounts.N + directionCounts.S + directionCounts.E + directionCounts.W
      : null;

    const hasRealCv =
      sig.activeControlSource === 'REAL_CV_INFERENCE' && !pred?.fallbackActive;
    const provenance: StandardProvenance = hasRealCv
      ? 'Local Camera Observation'
      : 'Simulated Traffic';

    return {
      intersectionId: node.id,
      name: node.name,
      area: node.area,
      corridor: node.corridor,
      status,
      occupancyPct: occ,
      queueLength,
      incomingVehicleCount,
      directionCounts,
      avgWaitTimeSec: null, // Not individually tracked by engine — never fabricated
      signalPhase: sig.phase,
      activeAxis: sig.activeAxis,
      remainingSeconds: isValidFiniteNumber(sig.remainingSeconds)
        ? Math.max(0, Math.round(sig.remainingSeconds))
        : null,
      controlMode: sig.controlMode,
      spillbackGated: Boolean(sig.spillbackGated),
      emergencyPreempted: Boolean(sig.emergencyPreempted),
      lastUpdatedIso,
      isStale,
      provenance,
    };
  });
}

export interface DataValidationIssue {
  id: string;
  severity: 'error' | 'warning';
  category:
    | 'invalid_number'
    | 'negative_count'
    | 'impossible_speed'
    | 'invalid_coords'
    | 'missing_timestamp'
    | 'duplicate_id'
    | 'stale_observation'
    | 'invalid_junction_ref'
    | 'missing_source'
    | 'missing_metrics';
  entity: string;
  message: string;
}

export interface DataSourceInventoryItem {
  id: string;
  name: string;
  provenance: StandardProvenance;
  status: HealthCheckStatus;
  lastUpdatedIso: string | null;
  freshnessLabel: string;
  coverageLabel: string;
  note: string;
}

export interface DataQualityCheckRow {
  id: string;
  label: string;
  passed: number;
  total: number;
  unit: string;
  status: HealthCheckStatus;
  detail: string;
}

export interface NetworkDataQualityReport {
  overallStatus: HealthCheckStatus;
  checkedAtIso: string;
  monitoredRoads: number;
  roadsWithMetrics: number;
  roadsClosed: number;
  monitoredJunctions: number;
  junctionsWithSignals: number;
  junctionsWithActiveCamera: number;
  simulatedVehiclesCount: number;
  issues: DataValidationIssue[];
  sources: DataSourceInventoryItem[];
  checks: DataQualityCheckRow[];
}

/**
 * Validates network geometry, simulation snapshot, and metadata without fabricating quality percentages.
 */
export function evaluateNetworkDataQuality(
  network: BhopalNetworkGraph | null,
  snapshot: SimulationSnapshot | null,
  options?: {
    wsConnected?: boolean;
    telemetryAgeSec?: number;
    isTelemetryStale?: boolean;
    historyLength?: number;
    nowMs?: number;
  },
): NetworkDataQualityReport {
  const checkedAtIso = new Date(options?.nowMs ?? Date.now()).toISOString();
  const issues: DataValidationIssue[] = [];

  if (!network) {
    return {
      overallStatus: 'Unavailable',
      checkedAtIso,
      monitoredRoads: 0,
      roadsWithMetrics: 0,
      roadsClosed: 0,
      monitoredJunctions: 0,
      junctionsWithSignals: 0,
      junctionsWithActiveCamera: 0,
      simulatedVehiclesCount: 0,
      issues: [
        {
          id: 'no-network',
          severity: 'error',
          category: 'missing_metrics',
          entity: 'Network Graph',
          message: 'Bhopal road network graph is not loaded yet.',
        },
      ],
      sources: [],
      checks: [],
    };
  }

  // 1. Duplicate IDs & coordinate validation
  const intersectionIds = new Set<string>();
  let dupJunctions = 0;
  let validCoords = 0;
  for (const node of network.intersections) {
    if (intersectionIds.has(node.id)) {
      dupJunctions += 1;
      issues.push({
        id: `dup-j-${node.id}`,
        severity: 'error',
        category: 'duplicate_id',
        entity: node.name,
        message: `Duplicate junction identifier detected (${node.id}).`,
      });
    }
    intersectionIds.add(node.id);
    if (isValidCoordinate(node.lat, node.lng)) {
      validCoords += 1;
    } else {
      issues.push({
        id: `coord-j-${node.id}`,
        severity: 'error',
        category: 'invalid_coords',
        entity: node.name,
        message: `Invalid geographic coordinates (${String(node.lat)}, ${String(node.lng)}).`,
      });
    }
  }

  // 2. Segment duplicate IDs & junction references
  const segmentIds = new Set<string>();
  let dupSegments = 0;
  let validRefs = 0;
  for (const seg of network.segments) {
    if (segmentIds.has(seg.id)) {
      dupSegments += 1;
      issues.push({
        id: `dup-s-${seg.id}`,
        severity: 'error',
        category: 'duplicate_id',
        entity: seg.name,
        message: `Duplicate road segment identifier (${seg.id}).`,
      });
    }
    segmentIds.add(seg.id);
    const fromOk = intersectionIds.has(seg.fromId);
    const toOk = intersectionIds.has(seg.toId);
    if (fromOk && toOk) {
      validRefs += 1;
    } else {
      issues.push({
        id: `ref-s-${seg.id}`,
        severity: 'error',
        category: 'invalid_junction_ref',
        entity: seg.name,
        message: `Road segment references missing junction (${seg.fromId} -> ${seg.toId}).`,
      });
    }
    if (!isValidFiniteNumber(seg.lengthMeters) || seg.lengthMeters <= 0) {
      issues.push({
        id: `len-s-${seg.id}`,
        severity: 'error',
        category: 'invalid_number',
        entity: seg.name,
        message: `Invalid road length (${String(seg.lengthMeters)} m).`,
      });
    }
  }

  // 3. Snapshot validation
  const timestampValid = snapshot ? isValidTimestampIso(snapshot.timestampIso) : false;
  const stale = snapshot
    ? options?.isTelemetryStale ??
      isObservationStale({
        timestampIso: snapshot.timestampIso,
        telemetryAgeSec: options?.telemetryAgeSec,
        nowMs: options?.nowMs,
      })
    : true;

  if (snapshot && !timestampValid) {
    issues.push({
      id: 'missing-ts',
      severity: 'error',
      category: 'missing_timestamp',
      entity: 'Traffic Snapshot',
      message: 'Snapshot is missing a valid ISO timestamp.',
    });
  } else if (snapshot && stale) {
    issues.push({
      id: 'stale-obs',
      severity: 'warning',
      category: 'stale_observation',
      entity: 'Traffic Snapshot',
      message: `Traffic telemetry is stale (${options?.telemetryAgeSec ?? '>15'}s since last update).`,
    });
  }

  if (snapshot && !snapshot.dataSource) {
    issues.push({
      id: 'missing-source',
      severity: 'warning',
      category: 'missing_source',
      entity: 'Traffic Snapshot',
      message: 'Snapshot is missing data provenance metadata.',
    });
  }

  let roadsWithMetrics = 0;
  let roadsClosed = 0;
  let validRoadNumbers = 0;
  let validRoadSpeeds = 0;

  if (snapshot) {
    for (const seg of network.segments) {
      const m = snapshot.segmentMetrics[seg.id];
      if (!m) {
        issues.push({
          id: `missing-m-${seg.id}`,
          severity: 'warning',
          category: 'missing_metrics',
          entity: seg.name,
          message: 'No live segment metrics available (shown as Unavailable, never defaulted to Smooth).',
        });
        continue;
      }
      roadsWithMetrics += 1;
      if (m.closed && m.closureSeverity !== 'partial') roadsClosed += 1;

      const countsOk =
        isValidFiniteNumber(m.vehicleCount) &&
        m.vehicleCount >= 0 &&
        isValidFiniteNumber(m.flowVehPerHour) &&
        m.flowVehPerHour >= 0 &&
        isValidFiniteNumber(m.forwardOccupancyPct) &&
        isValidFiniteNumber(m.reverseOccupancyPct);
      if (countsOk) {
        validRoadNumbers += 1;
      } else {
        issues.push({
          id: `num-m-${seg.id}`,
          severity: 'error',
          category:
            m.vehicleCount < 0 || m.flowVehPerHour < 0 ? 'negative_count' : 'invalid_number',
          entity: seg.name,
          message: `Invalid count/occupancy reading (veh=${String(m.vehicleCount)}, flow=${String(m.flowVehPerHour)}).`,
        });
      }

      const speedOk =
        isValidFiniteNumber(m.avgSpeedKmh) &&
        m.avgSpeedKmh >= 0 &&
        m.avgSpeedKmh <= MAX_PLAUSIBLE_SPEED_KMH;
      if (speedOk) {
        validRoadSpeeds += 1;
      } else {
        issues.push({
          id: `spd-m-${seg.id}`,
          severity: 'error',
          category: 'impossible_speed',
          entity: seg.name,
          message: `Speed reading out of plausible bounds 0–${MAX_PLAUSIBLE_SPEED_KMH} km/h (${String(m.avgSpeedKmh)}).`,
        });
      }
    }
  }

  let junctionsWithSignals = 0;
  let junctionsWithActiveCamera = 0;
  if (snapshot) {
    for (const node of network.intersections) {
      const sig = snapshot.signals[node.id];
      if (!sig) {
        issues.push({
          id: `missing-sig-${node.id}`,
          severity: 'warning',
          category: 'missing_metrics',
          entity: node.name,
          message: 'No signal state available for this junction.',
        });
        continue;
      }
      junctionsWithSignals += 1;
      const pred = snapshot.predictiveControl?.trafficStates[node.id];
      if (sig.activeControlSource === 'REAL_CV_INFERENCE' && !pred?.fallbackActive) {
        junctionsWithActiveCamera += 1;
      }
      if (sig.queueByAxis.NS < 0 || sig.queueByAxis.EW < 0) {
        issues.push({
          id: `neg-q-${node.id}`,
          severity: 'error',
          category: 'negative_count',
          entity: node.name,
          message: `Negative queue length detected (NS=${sig.queueByAxis.NS}, EW=${sig.queueByAxis.EW}).`,
        });
      }
    }
  }

  const ageLabel =
    !snapshot
      ? 'No snapshot yet'
      : options?.telemetryAgeSec !== undefined
        ? `${options.telemetryAgeSec}s ago`
        : timestampValid
          ? 'Timestamp present'
          : 'Missing timestamp';

  const hasErrors = issues.some((i) => i.severity === 'error');
  const hasWarnings = issues.some((i) => i.severity === 'warning');
  const overallStatus: HealthCheckStatus = !snapshot
    ? 'Unavailable'
    : hasErrors || stale
      ? 'Warning'
      : hasWarnings
        ? 'Warning'
        : 'Healthy';

  const sources: DataSourceInventoryItem[] = [
    {
      id: 'osm-geometry',
      name: 'Bhopal Road Map Geometry (OpenStreetMap)',
      provenance: 'Real OSM Geometry',
      status: dupJunctions === 0 && dupSegments === 0 && validCoords === network.intersections.length
        ? 'Healthy'
        : 'Warning',
      lastUpdatedIso: null,
      freshnessLabel: 'Static verified map',
      coverageLabel: `${network.intersections.length} junctions · ${network.segments.length} roads`,
      note: 'Real road centerlines and coordinates separated from traffic counts.',
    },
    {
      id: 'sim-stream',
      name: 'Bhopal Traffic Simulation Stream',
      provenance: 'Simulated Traffic',
      status: !snapshot ? 'Unavailable' : stale ? 'Warning' : 'Healthy',
      lastUpdatedIso: snapshot?.timestampIso ?? null,
      freshnessLabel: ageLabel,
      coverageLabel: `${roadsWithMetrics} / ${network.segments.length} roads · ${junctionsWithSignals} / ${network.intersections.length} junctions`,
      note: snapshot?.running
        ? `Active WebSocket/HTTP simulation (tick ${snapshot.tick}).`
        : snapshot
          ? `Paused simulation snapshot (tick ${snapshot.tick}).`
          : 'Awaiting initial simulation snapshot.',
    },
    {
      id: 'local-camera',
      name: 'Local Browser Camera / Video Observations',
      provenance: 'Local Camera Observation',
      status: junctionsWithActiveCamera > 0 ? 'Healthy' : 'Unavailable',
      lastUpdatedIso: null,
      freshnessLabel: junctionsWithActiveCamera > 0 ? 'Active telemetry feed' : 'Not feeding signals',
      coverageLabel: `${junctionsWithActiveCamera} / ${network.intersections.length} junctions`,
      note: 'Populated only when an operator runs AI Detection and pushes counts from Traffic Cameras.',
    },
    {
      id: 'forecast-model',
      name: 'Short-Term Congestion Forecast',
      provenance: 'Forecast / Prediction',
      status: snapshot ? 'Healthy' : 'Unavailable',
      lastUpdatedIso: snapshot?.timestampIso ?? null,
      freshnessLabel: snapshot ? 'Computed on demand (+15m/+30m/+60m)' : 'Awaiting state',
      coverageLabel: `${network.segments.length} roads · 5 corridors`,
      note: 'Uses synthetic Bhopal diurnal demand curve — not municipal historical sensors.',
    },
    {
      id: 'historical-archive',
      name: 'Multi-Day Municipal Historical Archive',
      provenance: 'Unavailable',
      status: 'Unavailable',
      lastUpdatedIso: null,
      freshnessLabel: 'No external feed connected',
      coverageLabel:
        options?.historyLength && options.historyLength > 0
          ? `Session buffer only (${options.historyLength} ticks)`
          : '0 days archived',
      note: 'Daily/Weekly/Monthly real traffic history requires continuous municipal sensor ingestion.',
    },
  ];

  const checks: DataQualityCheckRow[] = [
    {
      id: 'coords',
      label: 'Valid Geographic Coordinates',
      passed: validCoords,
      total: network.intersections.length,
      unit: 'junctions',
      status: validCoords === network.intersections.length ? 'Healthy' : 'Warning',
      detail: 'Latitude within [-90, 90] and longitude within [-180, 180].',
    },
    {
      id: 'refs',
      label: 'Valid Road-to-Junction References',
      passed: validRefs,
      total: network.segments.length,
      unit: 'roads',
      status: validRefs === network.segments.length ? 'Healthy' : 'Warning',
      detail: 'Every road segment connects two existing Bhopal junctions.',
    },
    {
      id: 'dups',
      label: 'Unique Entity Identifiers',
      passed:
        network.intersections.length -
        dupJunctions +
        (network.segments.length - dupSegments),
      total: network.intersections.length + network.segments.length,
      unit: 'entities',
      status: dupJunctions === 0 && dupSegments === 0 ? 'Healthy' : 'Warning',
      detail: 'No duplicate junction or road IDs.',
    },
    {
      id: 'road-counts',
      label: 'Valid Non-Negative Counts & Occupancy',
      passed: validRoadNumbers,
      total: network.segments.length,
      unit: 'roads',
      status: !snapshot
        ? 'Unavailable'
        : validRoadNumbers === network.segments.length
          ? 'Healthy'
          : 'Warning',
      detail: 'Finite vehicle counts, veh/hr volumes, and directional occupancy values.',
    },
    {
      id: 'road-speeds',
      label: `Plausible Speeds (0–${MAX_PLAUSIBLE_SPEED_KMH} km/h)`,
      passed: validRoadSpeeds,
      total: network.segments.length,
      unit: 'roads',
      status: !snapshot
        ? 'Unavailable'
        : validRoadSpeeds === network.segments.length
          ? 'Healthy'
          : 'Warning',
      detail: 'Rejects negative, NaN, or physically impossible vehicle speeds.',
    },
    {
      id: 'timestamp',
      label: 'Snapshot Timestamp & Freshness',
      passed: snapshot && timestampValid && !stale ? 1 : 0,
      total: 1,
      unit: 'stream',
      status: !snapshot ? 'Unavailable' : timestampValid && !stale ? 'Healthy' : 'Warning',
      detail: `Fresh when updated within ${STALE_OBSERVATION_THRESHOLD_SEC} seconds.`,
    },
  ];

  return {
    overallStatus,
    checkedAtIso,
    monitoredRoads: network.segments.length,
    roadsWithMetrics,
    roadsClosed,
    monitoredJunctions: network.intersections.length,
    junctionsWithSignals,
    junctionsWithActiveCamera,
    simulatedVehiclesCount: snapshot?.vehicles.length ?? 0,
    issues,
    sources,
    checks,
  };
}
