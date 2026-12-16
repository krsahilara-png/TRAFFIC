export type IncidentCategory =
  | 'congestion_surge'
  | 'camera_outage'
  | 'road_closure'
  | 'emergency_corridor'
  | 'spillback_risk'
  | 'manual_override';

export type IncidentSeverity = 'low' | 'medium' | 'high' | 'critical';
export type IncidentStatus = 'open' | 'investigating' | 'resolved';

export type RecommendationDecision =
  | 'approved_shadow_mode'
  | 'approved_simulation'
  | 'rejected'
  | 'deferred';

export type ReadinessStatus = 'VERIFIED' | 'NOT_VERIFIED' | 'BLOCKED' | 'NOT_APPLICABLE';

export interface LiveRecommendationCandidate {
  candidateKey: string;
  sourceModule: 'explainable_ai' | 'cooperative_coordination';
  intersectionId: string | null;
  corridorId: string | null;
  title: string;
  rationale: string;
  confidence: number;
  expectedOutcome: string;
  dataProvenance: string;
  physicalHardwareBlocked: true;
}

export interface TrafficIncidentRecord {
  id: number;
  userId: number;
  title: string;
  description: string;
  category: IncidentCategory;
  severity: IncidentSeverity;
  status: IncidentStatus;
  intersectionId: string | null;
  corridorId: string | null;
  assignedToEmail: string | null;
  resolutionNotes: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RecommendationReviewRecord {
  id: number;
  userId: number;
  sourceModule: string;
  candidateKey: string;
  intersectionId: string | null;
  corridorId: string | null;
  recommendationTitle: string;
  rationale: string;
  decision: RecommendationDecision;
  reviewerEmail: string;
  reviewerNotes: string | null;
  physicalControlBlocked: boolean;
  createdAt: string;
}

export interface PilotConfigRecord {
  id: number;
  createdByUserId: number;
  pilotName: string;
  corridorIds: string[];
  intersectionIds: string[];
  operatingMode: 'shadow_mode' | 'simulation_only';
  physicalHardwareLocked: boolean;
  startDateIso: string;
  endDateIso: string;
  notes: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PilotReportPayload {
  title: string;
  periodLabel: string;
  generatedAtIso: string;
  pilotName: string;
  trafficPerformanceSimulated: {
    provenance: 'SIMULATED';
    tick: number;
    avgWaitSec: number;
    avgTravelTimeSec: number;
    avgSpeedKmh: number;
    completedTrips: number;
    totalQueued: number;
    spillbackEvents: number;
  };
  predictionAccuracy: {
    provenance: 'PREDICTED';
    matchedPredictions: number;
    overallMae: number | null;
    overallRmse: number | null;
  };
  systemAvailabilityTelemetry: {
    provenance: 'SYSTEM_TELEMETRY';
    uptimeSeconds: number;
    apiRequests: number;
    apiErrorRatePct: number;
    dbStatus: string;
    wsActiveClients: number;
  };
  operationsGovernanceDb: {
    provenance: 'PERSISTED_DB';
    totalIncidents: number;
    resolvedIncidents: number;
    openIncidents: number;
    totalRecommendationReviews: number;
    approvedShadowCount: number;
    rejectedCount: number;
    openAlertsCount: number;
  };
  unconfiguredRealWorldFeeds: {
    provenance: 'UNCONFIGURED_FEED';
    liveMunicipalSignalsControlled: false;
    liveCctvHardwareConnected: false;
    summary: string;
  };
  knownLimitations: string[];
}

export interface PilotReportRecord {
  id: number;
  userId: number;
  pilotConfigId: number | null;
  title: string;
  periodLabel: string;
  reportData: PilotReportPayload;
  markdownSummary: string;
  createdAt: string;
}

export interface PilotReadinessItem {
  id: string;
  area: string;
  requirement: string;
  status: ReadinessStatus;
  evidence: string;
}

export interface OperatorWorkspaceSummary {
  generatedAtIso: string;
  liveNetworkSummary: {
    tick: number;
    running: boolean;
    controlMode: string;
    totalVehicles: number;
    avgWaitSec: number;
    avgSpeedKmh: number;
    spillbackIntersections: number;
    activeClosures: number;
    activeEmergencies: number;
    coordinationStatus: string;
  };
  recommendations: LiveRecommendationCandidate[];
  readinessChecklist: PilotReadinessItem[];
  physicalHardwareControlBlocked: true;
}
