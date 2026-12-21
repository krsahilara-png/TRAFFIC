import { generateCongestionForecast } from './congestionForecast.ts';
import { computeEmergencyRouteOptions } from './emergencyIntelligence.ts';
import { buildAllFourWayIntelligence } from './fourWayIntelligence.ts';
import type {
  BhopalNetworkGraph,
  SimulationSnapshot,
} from '../types/traffic.ts';

export interface CopilotGroundingContext {
  city: string;
  generatedAtIso: string;
  simulationTick: number;
  running: boolean;
  controlMode: string;
  safetyLock: 'SAFETY_BLOCK_ENFORCED';
  dataProvenanceNotice: string;
  networkSummary: {
    totalVehicles: number;
    avgSpeedKmh: number;
    avgWaitSec: number;
    avgTravelTimeSec: number;
    totalQueued: number;
    completedTrips: number;
    spillbackIntersections: number;
    activeClosures: number;
    activeEmergencies: number;
  };
  corridors: Array<{
    corridorId: string;
    name: string;
    currentScore: number;
    predicted30mScore: number;
    delta30mPts: number;
    trend: string;
    closedSegmentCount: number;
  }>;
  topIntersectionsNeedingAttention: Array<{
    id: string;
    name: string;
    area: string;
    queue: number;
    occupancyPct: number;
    predicted30mScore: number;
    spillbackGated: boolean;
    emergencyPreempted: boolean;
    phase: string;
    source: string;
  }>;
  topCongestedSegments: Array<{
    id: string;
    name: string;
    currentScore: number;
    predicted30mScore: number;
    currentSpeedKmh: number;
    congestionLevel: string;
    closed: boolean;
    closureReason?: string;
  }>;
  forecasts: {
    horizon15mNetworkScore: number;
    horizon30mNetworkScore: number;
    horizon60mNetworkScore: number;
    confidence30mPct: number;
    risingHotspots30m: Array<{ segmentName: string; deltaPts: number; predictedScore: number }>;
    easingHotspots30m: Array<{ segmentName: string; deltaPts: number; predictedScore: number }>;
    diurnalPhase30m: string;
  };
  activeClosures: Array<{
    segmentId: string;
    segmentName: string;
    severity: string;
    reason: string;
  }>;
  activeEmergencies: Array<{
    unitCode: string;
    vehicleType: string;
    origin: string;
    destination: string;
    etaSeconds: number;
    status: string;
    routeNodes: string[];
  }>;
  sampleEmergencyRouteRecommendation: {
    origin: string;
    destination: string;
    primaryEtaSec: number | null;
    primaryRoute: string[];
    alternateEtaSec: number | null;
    alternateRoute: string[];
    note: string;
  };
  unavailableDataSources: string[];
  fourWayTopJunctions: Array<{
    intersectionId: string;
    name: string;
    recommendedApproach: string;
    recommendedGreenSec: number;
    reason: string;
    approachDemand: { N: number; S: number; E: number; W: number };
    dataSource: string;
    staleCameraDetected: boolean;
  }>;
  cameraTelemetryHealth: {
    activeCameraIntersections: string[];
    staleOrFallbackIntersections: string[];
    rtspMunicipalCctv: 'UNCONFIGURED_NOT_CONNECTED';
  };
  activeOperationalAlertsCount: number | null;
  activeOperationalAlertSummaries: string[];
}

export function buildCopilotGroundingContext(params: {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot;
  operationalAlerts?: Array<{ severity: string; title: string; component: string }>;
}): CopilotGroundingContext {
  const { network, snapshot, operationalAlerts } = params;

  const forecast15 = generateCongestionForecast({ network, snapshot, horizonMinutes: 15 });
  const forecast30 = generateCongestionForecast({ network, snapshot, horizonMinutes: 30 });
  const forecast60 = generateCongestionForecast({ network, snapshot, horizonMinutes: 60 });

  const nameOf = (id: string) =>
    network.intersections.find((n) => n.id === id)?.name ?? id;
  const segNameOf = (id: string) =>
    network.segments.find((s) => s.id === id)?.name ?? id;

  const topIntersectionsNeedingAttention = [...forecast30.intersections]
    .sort((a, b) => {
      const aPri = (a.spillbackRisk ? 20 : 0) + a.currentScore;
      const bPri = (b.spillbackRisk ? 20 : 0) + b.currentScore;
      return bPri - aPri;
    })
    .slice(0, 6)
    .map((n) => {
      const sig = snapshot.signals[n.intersectionId];
      return {
        id: n.intersectionId,
        name: n.intersectionName,
        area: n.area,
        queue: n.currentQueue,
        occupancyPct: n.currentScore,
        predicted30mScore: n.predictedScore,
        spillbackGated: Boolean(sig?.spillbackGated),
        emergencyPreempted: Boolean(sig?.emergencyPreempted),
        phase: sig ? `${sig.activeAxis}:${sig.phase}` : 'unknown',
        source: n.hasCvCamera ? 'CAMERA_CV_AND_SIM' : 'SIMULATED',
      };
    });

  const topCongestedSegments = [...forecast30.segments]
    .sort((a, b) => b.currentScore - a.currentScore)
    .slice(0, 6)
    .map((s) => ({
      id: s.segmentId,
      name: s.segmentName,
      currentScore: s.currentScore,
      predicted30mScore: s.predictedScore,
      currentSpeedKmh: s.currentSpeedKmh,
      congestionLevel: s.currentLevel,
      closed: s.closed,
      closureReason: snapshot.activeClosures.find((c) => c.segmentId === s.segmentId)?.reason,
    }));

  const sampleEmg = computeEmergencyRouteOptions({
    graph: network,
    snapshot,
    originId: 'aiims-bhopal',
    destinationId: 'roshanpura',
    algorithm: 'astar',
    vehicleType: 'ambulance',
  });

  const primaryCand = sampleEmg.candidates[0];
  const altCand = sampleEmg.candidates[1];

  const fourWayAll = buildAllFourWayIntelligence(network, snapshot);
  const fourWayTopJunctions = [...fourWayAll]
    .sort((a, b) => {
      const aMax = Math.max(...Object.values(a.recommendation.demandComparison));
      const bMax = Math.max(...Object.values(b.recommendation.demandComparison));
      return bMax - aMax;
    })
    .slice(0, 5)
    .map((j) => ({
      intersectionId: j.intersectionId,
      name: j.intersectionName,
      recommendedApproach: j.recommendation.recommendedApproach,
      recommendedGreenSec: j.recommendation.recommendedGreenSec,
      reason: j.recommendation.reason,
      approachDemand: j.recommendation.demandComparison,
      dataSource: j.overallDataSource,
      staleCameraDetected: j.staleCameraDetected,
    }));

  const cameraTelemetryHealth = {
    activeCameraIntersections: snapshot.predictiveControl?.activeCameraIntersections ?? [],
    staleOrFallbackIntersections: snapshot.predictiveControl?.fallbackIntersections ?? [],
    rtspMunicipalCctv: 'UNCONFIGURED_NOT_CONNECTED' as const,
  };

  return {
    city: network.city,
    generatedAtIso: new Date().toISOString(),
    simulationTick: snapshot.tick,
    running: snapshot.running,
    controlMode: snapshot.networkControlMode,
    safetyLock: 'SAFETY_BLOCK_ENFORCED',
    dataProvenanceNotice:
      'Traffic flow, speeds, queues, and 15/30/60m forecasts come from the UrbanFlow Bhopal simulation engine and synthetic diurnal model (plus uploaded-video CV telemetry when active). Live municipal loop sensors and PWD feeds are NOT connected.',
    networkSummary: {
      totalVehicles: snapshot.summary.totalVehicles,
      avgSpeedKmh: Math.round(snapshot.summary.avgSpeedKmh * 10) / 10,
      avgWaitSec: Math.round(snapshot.summary.avgWaitSec * 10) / 10,
      avgTravelTimeSec: Math.round(snapshot.summary.avgTravelTimeSec * 10) / 10,
      totalQueued: snapshot.summary.totalQueued,
      completedTrips: snapshot.summary.completedTrips,
      spillbackIntersections: snapshot.summary.spillbackIntersections,
      activeClosures: snapshot.summary.activeClosures,
      activeEmergencies: snapshot.summary.activeEmergencies,
    },
    corridors: forecast30.corridors.map((c) => ({
      corridorId: c.corridorId,
      name: c.corridorName,
      currentScore: c.currentScore,
      predicted30mScore: c.predictedScore,
      delta30mPts: c.deltaPts,
      trend: c.trend,
      closedSegmentCount: c.closedSegmentCount,
    })),
    topIntersectionsNeedingAttention,
    topCongestedSegments,
    forecasts: {
      horizon15mNetworkScore: forecast15.predictedNetworkScore,
      horizon30mNetworkScore: forecast30.predictedNetworkScore,
      horizon60mNetworkScore: forecast60.predictedNetworkScore,
      confidence30mPct: forecast30.overallConfidencePct,
      risingHotspots30m: forecast30.risingHotspots.slice(0, 4).map((h) => ({
        segmentName: h.segmentName,
        deltaPts: h.deltaPts,
        predictedScore: h.predictedScore,
      })),
      easingHotspots30m: forecast30.easingHotspots.slice(0, 4).map((h) => ({
        segmentName: h.segmentName,
        deltaPts: h.deltaPts,
        predictedScore: h.predictedScore,
      })),
      diurnalPhase30m: forecast30.diurnalPhaseLabel,
    },
    activeClosures: snapshot.activeClosures.map((c) => ({
      segmentId: c.segmentId,
      segmentName: segNameOf(c.segmentId),
      severity: c.severity,
      reason: c.reason,
    })),
    activeEmergencies: snapshot.activeEmergencies.map((e) => ({
      unitCode: e.unitCode,
      vehicleType: e.vehicleType,
      origin: nameOf(e.originId),
      destination: nameOf(e.destinationId),
      etaSeconds: e.etaSeconds,
      status: e.status,
      routeNodes: e.routeNodeIds.map(nameOf),
    })),
    sampleEmergencyRouteRecommendation: {
      origin: 'AIIMS Bhopal Gate',
      destination: 'Roshanpura Square',
      primaryEtaSec: primaryCand?.route.predictedEtaSeconds ?? null,
      primaryRoute: primaryCand ? primaryCand.route.nodeIds.map(nameOf) : [],
      alternateEtaSec: altCand?.route.predictedEtaSeconds ?? null,
      alternateRoute: altCand ? altCand.route.nodeIds.map(nameOf) : [],
      note: 'Calculated on demand via A* over current simulated network; operators can query any pair in Emergency Management.',
    },
    unavailableDataSources: [
      'Live municipal loop/SCATS traffic sensor feed (not connected)',
      'Live Bhopal Smart City CCTV RTSP streams (not configured)',
      'Municipal PWD / BMC road maintenance API (not configured)',
      'Verified historical multi-month real-world emissions/fuel logs (not available)',
    ],
    fourWayTopJunctions,
    cameraTelemetryHealth,
    activeOperationalAlertsCount: operationalAlerts ? operationalAlerts.length : null,
    activeOperationalAlertSummaries: operationalAlerts
      ? operationalAlerts.slice(0, 5).map((a) => `[${a.severity}] ${a.title} (${a.component})`)
      : [],
  };
}
