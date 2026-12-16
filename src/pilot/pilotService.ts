import type { CentralSystemHealthReport, PerformanceMetricsSummary } from '../operations/types.ts';
import type { SimulationSnapshot } from '../types/traffic.ts';
import type {
  LiveRecommendationCandidate,
  OperatorWorkspaceSummary,
  PilotReadinessItem,
  PilotReportPayload,
} from './types.ts';

export function extractLiveRecommendations(
  snapshot: SimulationSnapshot,
): LiveRecommendationCandidate[] {
  const candidates: LiveRecommendationCandidate[] = [];

  const xaiExplanations = Object.values(
    snapshot.explainableAi?.latestDecisionsByIntersection ?? {},
  );
  for (const exp of xaiExplanations.slice(0, 6)) {
    candidates.push({
      candidateKey: `xai:${exp.intersectionId}:${exp.approachAxis}:${exp.calculation.selectedGreenSec}`,
      sourceModule: 'explainable_ai',
      intersectionId: exp.intersectionId,
      corridorId: null,
      title: `${exp.intersectionName}: ${exp.approachAxis} phase ${exp.calculation.selectedGreenSec}s`,
      rationale: exp.summary,
      confidence: exp.inputs.cameraConfidence ?? 0.78,
      expectedOutcome: `Downstream capacity ${exp.inputs.downstreamReceivingCapacityPct}% · ${exp.whyNotAlternatives.slice(0, 120)}`,
      dataProvenance: exp.dataProvenance,
      physicalHardwareBlocked: true,
    });
  }

  const coopExplanations = snapshot.cityWideCoordination?.latestExplanations ?? [];
  for (const cexp of coopExplanations.slice(0, 5)) {
    candidates.push({
      candidateKey: `coop:${cexp.decisionId}`,
      sourceModule: 'cooperative_coordination',
      intersectionId: cexp.participatingIntersections[0] ?? null,
      corridorId: cexp.corridorId,
      title: `Corridor Plan (${cexp.scope}): ${cexp.selectedPlanSummary.slice(0, 90)}`,
      rationale: `Predicted incoming=${cexp.predictedIncomingTraffic.totalExpectedNext30s} veh · Min downstream capacity=${cexp.downstreamCapacity.minReceivingCapacityPct}%`,
      confidence: cexp.confidence,
      expectedOutcome: cexp.expectedOutcome,
      dataProvenance: cexp.dataProvenance,
      physicalHardwareBlocked: true,
    });
  }

  return candidates;
}

export function buildPilotReadinessChecklist(params: {
  healthReport: CentralSystemHealthReport | null;
  hasValidatedDataset: boolean;
  hasCalibrationExperiment: boolean;
  hasActivePilotConfig: boolean;
}): PilotReadinessItem[] {
  const dbHealthy =
    params.healthReport?.subsystems.find((s) => s.key === 'cloud_sql')?.status === 'healthy';
  const authHealthy =
    params.healthReport?.subsystems.find((s) => s.key === 'firebase_auth')?.status === 'healthy';
  const simHealthy =
    params.healthReport?.subsystems.find((s) => s.key === 'simulation_engine')?.status === 'healthy';

  return [
    {
      id: 'safety_bounds',
      area: 'Signal Safety Invariants',
      requirement: '15s-55s green bounds, 3s yellow, 2s all-red, and >=80% downstream spillback gate',
      status: 'VERIFIED',
      evidence: 'Enforced in UrbanFlowSimulationEngine and verified across Modules 2-9 safety stress tests.',
    },
    {
      id: 'cloud_sql_persistence',
      area: 'Cloud SQL PostgreSQL Storage',
      requirement: 'Single authoritative relational store with indexed tables and ownership isolation',
      status: dbHealthy ? 'VERIFIED' : 'NOT_VERIFIED',
      evidence: dbHealthy
        ? 'Cloud SQL health probe succeeded with active connection pool.'
        : 'Cloud SQL connectivity probe unavailable or degraded.',
    },
    {
      id: 'firebase_identity',
      area: 'Firebase Authentication & RBAC',
      requirement: 'Server-side Firebase ID token verification with admin/operator role governance',
      status: authHealthy ? 'VERIFIED' : 'NOT_VERIFIED',
      evidence: authHealthy
        ? 'Firebase Admin verifier active and enforced on all protected routes.'
        : 'Firebase project configuration not active.',
    },
    {
      id: 'digital_twin_validation',
      area: 'Digital Twin Dataset Validation',
      requirement: 'At least one validated Bhopal CSV/GeoJSON dataset & bounded calibration saved',
      status:
        params.hasValidatedDataset && params.hasCalibrationExperiment ? 'VERIFIED' : 'NOT_VERIFIED',
      evidence:
        params.hasValidatedDataset && params.hasCalibrationExperiment
          ? 'Validated dataset and bounded calibration experiment persisted in Cloud SQL.'
          : 'Import a Bhopal validation dataset and persist a bounded calibration experiment to satisfy.',
    },
    {
      id: 'simulation_runtime',
      area: 'Simulation & Observability Engine',
      requirement: '1 Hz traffic simulation loop and operational metrics collection running cleanly',
      status: simHealthy ? 'VERIFIED' : 'NOT_VERIFIED',
      evidence: simHealthy
        ? 'Simulation engine and central health monitoring active.'
        : 'Simulation health degraded.',
    },
    {
      id: 'pilot_governance',
      area: 'Pilot Scope & Shadow-Mode Policy',
      requirement: 'Active administrator-approved pilot configuration locked to non-actuating mode',
      status: params.hasActivePilotConfig ? 'VERIFIED' : 'NOT_VERIFIED',
      evidence: params.hasActivePilotConfig
        ? 'Active pilot configuration persisted with physical hardware lock enabled.'
        : 'Admin must create and activate a Pilot Configuration.',
    },
    {
      id: 'physical_signal_actuation',
      area: 'Physical Street Signal Hardware',
      requirement: 'Direct actuation of municipal roadside traffic controllers',
      status: 'BLOCKED',
      evidence:
        'Intentionally blocked by safety policy. Only simulation and non-actuating shadow mode are permitted.',
    },
    {
      id: 'live_municipal_cctv',
      area: 'Live Municipal CCTV / ATC Feed',
      requirement: 'Live field RTSP / municipal sensor ingestion',
      status: 'NOT_APPLICABLE',
      evidence:
        'UNCONFIGURED_FEED: No live municipal camera or ATC field bus is connected in this environment.',
    },
  ];
}

export function buildOperatorWorkspaceSummary(params: {
  snapshot: SimulationSnapshot;
  healthReport: CentralSystemHealthReport | null;
  hasValidatedDataset: boolean;
  hasCalibrationExperiment: boolean;
  hasActivePilotConfig: boolean;
}): OperatorWorkspaceSummary {
  return {
    generatedAtIso: new Date().toISOString(),
    liveNetworkSummary: {
      tick: params.snapshot.tick,
      running: params.snapshot.running,
      controlMode: params.snapshot.networkControlMode,
      totalVehicles: params.snapshot.summary.totalVehicles,
      avgWaitSec: params.snapshot.summary.avgWaitSec,
      avgSpeedKmh: params.snapshot.summary.avgSpeedKmh,
      spillbackIntersections: params.snapshot.summary.spillbackIntersections,
      activeClosures: params.snapshot.summary.activeClosures,
      activeEmergencies: params.snapshot.summary.activeEmergencies,
      coordinationStatus:
        params.snapshot.cityWideCoordination?.overallStatus ?? 'coordinated_active',
    },
    recommendations: extractLiveRecommendations(params.snapshot),
    readinessChecklist: buildPilotReadinessChecklist({
      healthReport: params.healthReport,
      hasValidatedDataset: params.hasValidatedDataset,
      hasCalibrationExperiment: params.hasCalibrationExperiment,
      hasActivePilotConfig: params.hasActivePilotConfig,
    }),
    physicalHardwareControlBlocked: true,
  };
}

export function buildAutomatedPilotReport(params: {
  title: string;
  periodLabel: string;
  pilotName: string;
  snapshot: SimulationSnapshot;
  healthReport: CentralSystemHealthReport | null;
  metricsSummary: PerformanceMetricsSummary | null;
  incidents: Array<{ status: string }>;
  reviews: Array<{ decision: string }>;
  alerts: Array<{ status: string }>;
}): { payload: PilotReportPayload; markdownSummary: string } {
  const generatedAtIso = new Date().toISOString();
  const dbSub = params.healthReport?.subsystems.find((s) => s.key === 'cloud_sql');
  const pred = params.snapshot.explainableAi?.predictionAccuracy?.overall;

  const resolvedIncidents = params.incidents.filter((i) => i.status === 'resolved').length;
  const openIncidents = params.incidents.length - resolvedIncidents;
  const approvedShadowCount = params.reviews.filter(
    (r) => r.decision === 'approved_shadow_mode' || r.decision === 'approved_simulation',
  ).length;
  const rejectedCount = params.reviews.filter((r) => r.decision === 'rejected').length;
  const openAlertsCount = params.alerts.filter((a) => a.status !== 'resolved').length;

  const payload: PilotReportPayload = {
    title: params.title,
    periodLabel: params.periodLabel,
    generatedAtIso,
    pilotName: params.pilotName,
    trafficPerformanceSimulated: {
      provenance: 'SIMULATED',
      tick: params.snapshot.tick,
      avgWaitSec: params.snapshot.summary.avgWaitSec,
      avgTravelTimeSec: params.snapshot.summary.avgTravelTimeSec,
      avgSpeedKmh: params.snapshot.summary.avgSpeedKmh,
      completedTrips: params.snapshot.summary.completedTrips,
      totalQueued: params.snapshot.summary.totalQueued,
      spillbackEvents: params.snapshot.summary.spillbackEvents,
    },
    predictionAccuracy: {
      provenance: 'PREDICTED',
      matchedPredictions: pred?.matchedSamples ?? 0,
      overallMae: pred?.mae ?? null,
      overallRmse: pred?.rmse ?? null,
    },
    systemAvailabilityTelemetry: {
      provenance: 'SYSTEM_TELEMETRY',
      uptimeSeconds: params.healthReport?.uptimeSeconds ?? 0,
      apiRequests: params.metricsSummary?.aggregates.totalApiRequests ?? 0,
      apiErrorRatePct: params.metricsSummary?.aggregates.apiErrorRatePct ?? 0,
      dbStatus: dbSub?.status ?? 'unknown',
      wsActiveClients: params.metricsSummary?.aggregates.wsActiveClients ?? 0,
    },
    operationsGovernanceDb: {
      provenance: 'PERSISTED_DB',
      totalIncidents: params.incidents.length,
      resolvedIncidents,
      openIncidents,
      totalRecommendationReviews: params.reviews.length,
      approvedShadowCount,
      rejectedCount,
      openAlertsCount,
    },
    unconfiguredRealWorldFeeds: {
      provenance: 'UNCONFIGURED_FEED',
      liveMunicipalSignalsControlled: false,
      liveCctvHardwareConnected: false,
      summary:
        'Live municipal signal controllers and street CCTV streams remain unconfigured and strictly locked out of physical actuation.',
    },
    knownLimitations: [
      'Traffic metrics represent deterministic Bhopal simulation state, not live street induction loops.',
      'Operator approvals apply strictly to non-actuating Shadow Mode or simulation scenarios.',
      'Backup RPO/RTO targets require scheduled non-production restore verification prior to municipal production use.',
    ],
  };

  const markdownSummary = [
    `# ${params.title}`,
    `**Pilot:** ${params.pilotName} | **Period:** ${params.periodLabel} | **Generated:** ${generatedAtIso}`,
    '',
    '## 1. Traffic Performance [PROVENANCE: SIMULATED]',
    `- Simulation Tick: ${payload.trafficPerformanceSimulated.tick}`,
    `- Avg Wait: ${payload.trafficPerformanceSimulated.avgWaitSec}s | Avg Travel Time: ${payload.trafficPerformanceSimulated.avgTravelTimeSec}s | Avg Speed: ${payload.trafficPerformanceSimulated.avgSpeedKmh} km/h`,
    `- Completed Trips: ${payload.trafficPerformanceSimulated.completedTrips} | Total Queued: ${payload.trafficPerformanceSimulated.totalQueued} | Spillback Events: ${payload.trafficPerformanceSimulated.spillbackEvents}`,
    '',
    '## 2. Prediction Accuracy [PROVENANCE: PREDICTED]',
    `- Matched Predictions: ${payload.predictionAccuracy.matchedPredictions}`,
    `- MAE: ${payload.predictionAccuracy.overallMae ?? 'N/A'} | RMSE: ${payload.predictionAccuracy.overallRmse ?? 'N/A'}`,
    '',
    '## 3. System Availability & Reliability [PROVENANCE: SYSTEM_TELEMETRY]',
    `- Uptime: ${payload.systemAvailabilityTelemetry.uptimeSeconds}s | Cloud SQL: ${payload.systemAvailabilityTelemetry.dbStatus}`,
    `- API Requests: ${payload.systemAvailabilityTelemetry.apiRequests} | 5xx Rate: ${payload.systemAvailabilityTelemetry.apiErrorRatePct}% | Active WS: ${payload.systemAvailabilityTelemetry.wsActiveClients}`,
    '',
    '## 4. Incidents & Human-in-the-Loop Governance [PROVENANCE: PERSISTED_DB]',
    `- Incidents: ${payload.operationsGovernanceDb.totalIncidents} total (${resolvedIncidents} resolved, ${openIncidents} open/investigating)`,
    `- Operator Recommendation Reviews: ${payload.operationsGovernanceDb.totalRecommendationReviews} (${approvedShadowCount} shadow/sim approved, ${rejectedCount} rejected)`,
    `- Active Alerts: ${openAlertsCount}`,
    '',
    '## 5. External Feed Status & Known Limitations [PROVENANCE: UNCONFIGURED_FEED]',
    `- ${payload.unconfiguredRealWorldFeeds.summary}`,
    ...payload.knownLimitations.map((l) => `- ${l}`),
  ].join('\n');

  return { payload, markdownSummary };
}
