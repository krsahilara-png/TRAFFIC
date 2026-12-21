import { findCorridorForSegment } from '../coordination/corridors.ts';
import { computeRoute } from '../simulation/algorithms.ts';
import type {
  ActiveClosureInfo,
  BhopalNetworkGraph,
  ClosureSeverity,
  RoadClosureRecord,
  RoutePrediction,
  SimulationSnapshot,
} from '../types/traffic.ts';

export type RoadIssueCategory =
  | 'pothole_surface'
  | 'scheduled_maintenance'
  | 'waterlogging'
  | 'utility_work'
  | 'construction_barricade';

export interface ManualRoadIssue {
  id: string;
  segmentId: string;
  category: RoadIssueCategory;
  description: string;
  severity: 'low' | 'medium' | 'high';
  reportedAtIso: string;
  source: 'MANUAL';
}

export interface RoadHealthSegmentReport {
  segmentId: string;
  segmentName: string;
  corridorName: string;
  fromId: string;
  toId: string;
  lengthMeters: number;
  status: 'open' | 'partial_closure' | 'full_closure' | 'reported_issue';
  closureSeverity?: ClosureSeverity;
  closureReason?: string;
  persistedInDb: boolean;
  dataSource: 'SIMULATED' | 'PERSISTED_DB' | 'MANUAL';
  capacityReductionPct: number;
  currentSpeedKmh: number;
  congestionLevel: string;
  alternativeRoute: RoutePrediction | null;
  alternativeEtaDeltaSec: number | null;
  issues: ManualRoadIssue[];
}

export interface RoadHealthSummary {
  totalSegments: number;
  openCount: number;
  partialClosuresCount: number;
  fullClosuresCount: number;
  reportedIssuesCount: number;
  affectedCorridorNames: string[];
  municipalFeedStatus: 'UNCONFIGURED_FEED';
  items: RoadHealthSegmentReport[];
}

const ROAD_ISSUES_STORAGE_KEY = 'urbanflow_manual_road_issues_v1';

export function loadManualRoadIssues(): ManualRoadIssue[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(ROAD_ISSUES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ManualRoadIssue =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.segmentId === 'string' &&
        typeof item.description === 'string',
    );
  } catch {
    return [];
  }
}

export function saveManualRoadIssues(issues: ManualRoadIssue[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ROAD_ISSUES_STORAGE_KEY, JSON.stringify(issues.slice(0, 100)));
  } catch {
    // ignore storage errors
  }
}

/**
 * Builds an honest Road Health & Maintenance view strictly from:
 * - active simulation closures
 * - persisted Cloud SQL closures (when authenticated)
 * - operator-entered manual road issues (localStorage)
 * Never invents municipal PWD / BMC maintenance records.
 */
export function buildRoadHealthSummary(params: {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  persistedClosures: RoadClosureRecord[];
  manualIssues: ManualRoadIssue[];
}): RoadHealthSummary {
  const { network, snapshot, persistedClosures, manualIssues } = params;

  const activeClosureMap = new Map<string, ActiveClosureInfo>();
  for (const c of snapshot?.activeClosures ?? []) {
    activeClosureMap.set(c.segmentId, c);
  }

  const persistedActiveSet = new Set(
    persistedClosures.filter((c) => c.active).map((c) => c.segmentId),
  );

  const issuesBySeg = new Map<string, ManualRoadIssue[]>();
  for (const issue of manualIssues) {
    const list = issuesBySeg.get(issue.segmentId) ?? [];
    list.push(issue);
    issuesBySeg.set(issue.segmentId, list);
  }

  const affectedCorridors = new Set<string>();
  let fullClosuresCount = 0;
  let partialClosuresCount = 0;
  let reportedIssuesCount = 0;

  const items: RoadHealthSegmentReport[] = network.segments.map((seg) => {
    const closure = activeClosureMap.get(seg.id);
    const metrics = snapshot?.segmentMetrics[seg.id];
    const corridor = findCorridorForSegment(seg.id);
    const corridorName = corridor?.name ?? 'Connector Link';
    const segIssues = issuesBySeg.get(seg.id) ?? [];
    const persistedInDb = persistedActiveSet.has(seg.id);

    let status: RoadHealthSegmentReport['status'] = 'open';
    let capacityReductionPct = 0;
    let alternativeRoute: RoutePrediction | null = null;
    let alternativeEtaDeltaSec: number | null = null;

    if (closure) {
      if (closure.severity === 'full') {
        status = 'full_closure';
        capacityReductionPct = 100;
        fullClosuresCount += 1;
      } else {
        status = 'partial_closure';
        capacityReductionPct = 50;
        partialClosuresCount += 1;
      }
      affectedCorridors.add(corridorName);

      if (snapshot) {
        const closedSet = new Set(snapshot.closedSegmentIds);
        closedSet.add(seg.id);
        const closuresMap = new Map(activeClosureMap);
        closuresMap.set(seg.id, { ...closure, severity: 'full' });
        const alt = computeRoute({
          originId: seg.fromId,
          destinationId: seg.toId,
          algorithm: 'astar',
          segmentMetrics: snapshot.segmentMetrics,
          signals: snapshot.signals,
          closedSegmentIds: closedSet,
          closuresBySegment: closuresMap,
          graph: network,
        });
        if (alt.reachable) {
          alternativeRoute = alt;
          const freeFlowDirect = Math.round(seg.lengthMeters / (Math.max(10, seg.speedLimitKmh) / 3.6));
          alternativeEtaDeltaSec = Math.max(0, alt.predictedEtaSeconds - freeFlowDirect);
        }
      }
    } else if (segIssues.length > 0) {
      status = 'reported_issue';
      reportedIssuesCount += segIssues.length;
      affectedCorridors.add(corridorName);
    }

    const dataSource: RoadHealthSegmentReport['dataSource'] = persistedInDb
      ? 'PERSISTED_DB'
      : segIssues.length > 0 && !closure
        ? 'MANUAL'
        : 'SIMULATED';

    return {
      segmentId: seg.id,
      segmentName: seg.name,
      corridorName,
      fromId: seg.fromId,
      toId: seg.toId,
      lengthMeters: seg.lengthMeters,
      status,
      closureSeverity: closure?.severity,
      closureReason: closure?.reason,
      persistedInDb,
      dataSource,
      capacityReductionPct,
      currentSpeedKmh: metrics?.avgSpeedKmh ?? seg.speedLimitKmh,
      congestionLevel: metrics?.congestionLevel ?? 'free',
      alternativeRoute,
      alternativeEtaDeltaSec,
      issues: segIssues,
    };
  });

  // Sort impacted roads first for rapid operator triage
  const orderRank = (s: RoadHealthSegmentReport['status']) =>
    s === 'full_closure' ? 0 : s === 'partial_closure' ? 1 : s === 'reported_issue' ? 2 : 3;
  items.sort((a, b) => orderRank(a.status) - orderRank(b.status) || a.segmentName.localeCompare(b.segmentName));

  return {
    totalSegments: network.segments.length,
    openCount: network.segments.length - fullClosuresCount - partialClosuresCount,
    partialClosuresCount,
    fullClosuresCount,
    reportedIssuesCount,
    affectedCorridorNames: Array.from(affectedCorridors),
    municipalFeedStatus: 'UNCONFIGURED_FEED',
    items,
  };
}
