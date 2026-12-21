import type { CityNetworkDefinition } from '../cities/types.ts';
import type {
  CongestionLevel,
  IntersectionNode,
  RoadSegment,
  SimulationSnapshot,
} from '../types/traffic.ts';

export const PLACE_COVERAGE_DISCLAIMER =
  'Area traffic summary is calculated from monitored network coverage. It does not represent every road in the locality.';

export const UNMATCHED_LOCATION_MESSAGE =
  'Location not available in current Bhopal network coverage.';

export const CONGESTION_HEX_COLORS: Record<CongestionLevel, string> = {
  free: '#22C55E',
  moderate: '#EAB308',
  heavy: '#F97316',
  gridlock: '#DC2626',
};

export const CONGESTION_LABELS: Record<CongestionLevel, string> = {
  free: 'Free flow',
  moderate: 'Moderate',
  heavy: 'Heavy',
  gridlock: 'Severe / Jammed',
};

export type BhopalPlaceKind =
  | 'locality'
  | 'zone'
  | 'corridor'
  | 'intersection'
  | 'segment';

export type TelemetrySourceKind =
  | 'SIMULATED'
  | 'CAMERA'
  | 'MANUAL'
  | 'MIXED_CAMERA_SIM'
  | 'MIXED_MANUAL_SIM'
  | 'UNAVAILABLE';

export interface BhopalPlaceEntry {
  id: string;
  name: string;
  subtitle: string;
  kind: BhopalPlaceKind;
  aliases: string[];
  intersectionIds: string[];
  segmentIds: string[];
  bounds: [[number, number], [number, number]];
  center: [number, number];
  corridorId?: string;
  zoneId?: string;
  primaryIntersectionId?: string;
  primarySegmentId?: string;
}

export interface PlaceTrafficSummary {
  place: BhopalPlaceEntry;
  overallCongestion: CongestionLevel | null;
  monitoredRoadCount: number;
  monitoredIntersectionCount: number;
  totalNetworkRoads: number;
  totalNetworkIntersections: number;
  roadCounts: {
    free: number;
    moderate: number;
    heavy: number;
    gridlock: number;
    unavailable: number;
  };
  totalVehicles: number | null;
  vehicleDeduplicationMethod: 'vehicle_id_set' | 'segment_set_fallback' | 'unavailable';
  averageQueueVehicles: number | null;
  affectedIntersectionsCount: number | null;
  primarySource: TelemetrySourceKind;
  simulatedAvgSpeedKmh: number | null;
  calibratedAvgSpeedKmh: number | null;
  speedDisplayLabel: string;
  confidencePct: number | null;
  lastTelemetryAtIso: string | null;
  telemetryAgeSec: number | null;
  isStale: boolean;
  disclaimer: string;
  roadItems: RoadSegmentDetailSummary[];
  mostCongestedRoads: RoadSegmentDetailSummary[];
  nearbyIntersections: IntersectionNode[];
}

export interface RoadSegmentDetailSummary {
  segment: RoadSegment;
  fromIntersection: IntersectionNode | null;
  toIntersection: IntersectionNode | null;
  connectedCorridors: Array<{ id: string; name: string }>;
  congestionLevel: CongestionLevel | null;
  vehicleCount: number | null;
  pcuLoad: number | null;
  densityVehPerKm: number | null;
  occupancyPct: number | null;
  endpointQueueEstimate: number | null;
  simulatedAvgSpeedKmh: number | null;
  calibratedAvgSpeedKmh: number | null;
  speedDisplayLabel: string;
  dataSource: TelemetrySourceKind;
  confidencePct: number | null;
  lastTelemetryAtIso: string | null;
  telemetryAgeSec: number | null;
  isStale: boolean;
  closed: boolean;
  closureSeverity?: 'full' | 'partial';
  closureReason?: string;
}

export interface AreaComparisonResult {
  areaA: PlaceTrafficSummary;
  areaB: PlaceTrafficSummary;
  coverageDiffers: boolean;
  sourceDiffers: boolean;
  anyStale: boolean;
  warnings: string[];
}

interface VerifiedLocalitySpec {
  id: string;
  name: string;
  subtitle: string;
  aliases: string[];
  intersectionIds: string[];
  extraSegmentIds?: string[];
}

/**
 * Verified Bhopal localities derived strictly from BHOPAL_NETWORK intersections & road segments.
 * Only locations with actual monitored Bhopal geometry are included.
 */
const VERIFIED_LOCALITY_SPECS: VerifiedLocalitySpec[] = [
  {
    id: 'loc-mp-nagar',
    name: 'MP Nagar (Maharana Pratap Nagar)',
    subtitle: 'Board Office & MP Nagar Zone-II',
    aliases: ['mp nagar', 'maharana pratap nagar', 'jyoti', 'zone ii', 'zone 2', 'board office'],
    intersectionIds: ['board-office', 'mp-nagar'],
  },
  {
    id: 'loc-arera-colony',
    name: 'Arera Colony & 10 No. Market',
    subtitle: '10 No. Market Square & Shivaji/Tulsi Nagar links',
    aliases: ['arera colony', '10 no market', '10 no.', '10 number', 'shivaji nagar', 'tulsi nagar'],
    intersectionIds: ['arera-10no'],
    extraSegmentIds: ['seg-board-arera', 'seg-roshanpura-arera', 'seg-rkmp-arera', 'seg-arera-kolar'],
  },
  {
    id: 'loc-new-market',
    name: 'New Market & Malviya Nagar',
    subtitle: 'Roshanpura Square & Central Arterial',
    aliases: ['new market', 'malviya nagar', 'roshanpura', 'main road 1'],
    intersectionIds: ['roshanpura'],
  },
  {
    id: 'loc-tt-nagar',
    name: 'TT Nagar & Shyamla Hills',
    subtitle: 'Polytechnic Square & Western Feeder',
    aliases: ['tt nagar', 'shyamla hills', 'polytechnic'],
    intersectionIds: ['polytechnic'],
  },
  {
    id: 'loc-kolar-road',
    name: 'Kolar Road, Chunabhatti & Shahpura',
    subtitle: 'Southern Kolar Corridor & Shahpura Link',
    aliases: ['kolar road', 'kolar', 'chunabhatti', 'shahpura'],
    intersectionIds: ['kolar-chunabhatti'],
    extraSegmentIds: ['seg-roshanpura-kolar', 'seg-arera-kolar'],
  },
  {
    id: 'loc-habibganj-rkmp',
    name: 'Habibganj & Rani Kamlapati Station',
    subtitle: 'Metro Rail Hub & Hoshangabad Spine',
    aliases: ['habibganj', 'rani kamlapati', 'rkmp', 'metro hub'],
    intersectionIds: ['rani-kamlapati'],
    extraSegmentIds: ['seg-mpnagar-rkmp', 'seg-rkmp-arera', 'seg-rkmp-aiims'],
  },
  {
    id: 'loc-isbt-chetak',
    name: 'ISBT Bhopal & Chetak Bridge',
    subtitle: 'Habibganj Naka & Chetak Interchange',
    aliases: ['isbt', 'chetak bridge', 'habibganj naka'],
    intersectionIds: ['isbt'],
  },
  {
    id: 'loc-aiims-saket',
    name: 'AIIMS Bhopal & Saket Nagar',
    subtitle: 'AIIMS Gate, Saket Nagar & Bagh Swaniya',
    aliases: ['aiims', 'aiims bhopal', 'saket nagar', 'bagh swaniya'],
    intersectionIds: ['aiims-bhopal'],
  },
  {
    id: 'loc-bhel-govindpura',
    name: 'Govindpura & BHEL Industrial Area',
    subtitle: 'BHEL Square & Raisen Road Corridor',
    aliases: ['govindpura', 'bhel', 'raisen road', 'industrial area'],
    intersectionIds: ['bhel-govindpura'],
  },
  {
    id: 'loc-lalghati',
    name: 'Lalghati, Airport Road & Kohefiza',
    subtitle: 'Western Gateway & Airport Corridor',
    aliases: ['lalghati', 'airport road', 'kohefiza'],
    intersectionIds: ['lalghati'],
  },
  {
    id: 'loc-upper-lake-vip',
    name: 'VIP Road, Upper Lake & Kamla Park',
    subtitle: 'Retghat Waterfront Spine',
    aliases: ['vip road', 'upper lake', 'kamla park', 'retghat'],
    intersectionIds: ['vip-retghat'],
  },
  {
    id: 'loc-old-bhopal-nadra',
    name: 'Hamidia Road, Nadra & Old Bhopal',
    subtitle: 'Nadra Bus Stand & Subhash Nagar Feeder',
    aliases: ['old bhopal', 'hamidia road', 'nadra', 'nadra bus stand', 'pul bogda', 'subhash nagar'],
    intersectionIds: ['nadra-bus'],
  },
  {
    id: 'loc-bhopal-junction',
    name: 'Bhopal Junction, Station Road & Bajaria',
    subtitle: 'Railway Station Approach Corridor',
    aliases: ['bhopal junction', 'station road', 'bajaria', 'railway'],
    intersectionIds: ['bhopal-jn'],
  },
  {
    id: 'loc-arera-hills',
    name: 'Arera Hills & Link Road 1',
    subtitle: 'Board Office & Jail Road Connector',
    aliases: ['arera hills', 'link road 1', 'jail road'],
    intersectionIds: ['board-office'],
    extraSegmentIds: ['seg-roshanpura-board'],
  },
];

function dedupeStrings(items: string[]): string[] {
  return Array.from(new Set(items));
}

function computeBoundsFromEntities(
  intersections: readonly IntersectionNode[],
  segments: readonly RoadSegment[],
  fallbackCenter: readonly [number, number],
): { bounds: [[number, number], [number, number]]; center: [number, number] } {
  const lats: number[] = [];
  const lngs: number[] = [];

  for (const node of intersections) {
    lats.push(node.lat);
    lngs.push(node.lng);
  }
  for (const seg of segments) {
    for (const pt of seg.waypoints) {
      lats.push(pt[0]);
      lngs.push(pt[1]);
    }
  }

  if (lats.length === 0 || lngs.length === 0) {
    return {
      bounds: [
        [fallbackCenter[0] - 0.01, fallbackCenter[1] - 0.01],
        [fallbackCenter[0] + 0.01, fallbackCenter[1] + 0.01],
      ],
      center: [fallbackCenter[0], fallbackCenter[1]],
    };
  }

  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);

  return {
    bounds: [
      [minLat, minLng],
      [maxLat, maxLng],
    ],
    center: [(minLat + maxLat) / 2, (minLng + maxLng) / 2],
  };
}

function incidentSegmentIdsForIntersections(
  intersectionIds: Set<string>,
  segments: readonly RoadSegment[],
): string[] {
  const ids: string[] = [];
  for (const seg of segments) {
    if (intersectionIds.has(seg.fromId) || intersectionIds.has(seg.toId)) {
      ids.push(seg.id);
    }
  }
  return ids;
}

export function buildBhopalPlaceCatalog(
  city: CityNetworkDefinition,
): BhopalPlaceEntry[] {
  const nodeById = new Map(city.intersections.map((n) => [n.id, n]));
  const segById = new Map(city.segments.map((s) => [s.id, s]));
  const entries: BhopalPlaceEntry[] = [];

  // 1. Verified Localities
  for (const spec of VERIFIED_LOCALITY_SPECS) {
    const validIntIds = dedupeStrings(
      spec.intersectionIds.filter((id) => nodeById.has(id)),
    );
    if (validIntIds.length === 0) continue;
    const intSet = new Set(validIntIds);
    const incidentSegs = incidentSegmentIdsForIntersections(intSet, city.segments);
    const validSegIds = dedupeStrings([
      ...incidentSegs,
      ...(spec.extraSegmentIds ?? []).filter((id) => segById.has(id)),
    ]);

    const nodes = validIntIds.map((id) => nodeById.get(id)!);
    const segs = validSegIds.map((id) => segById.get(id)!);
    const geo = computeBoundsFromEntities(nodes, segs, city.center);

    entries.push({
      id: spec.id,
      name: spec.name,
      subtitle: spec.subtitle,
      kind: 'locality',
      aliases: spec.aliases,
      intersectionIds: validIntIds,
      segmentIds: validSegIds,
      bounds: geo.bounds,
      center: geo.center,
      primaryIntersectionId: validIntIds[0],
    });
  }

  // 2. 5 Regional Zones
  for (const zone of city.zones) {
    const validIntIds = dedupeStrings(
      zone.intersectionIds.filter((id) => nodeById.has(id)),
    );
    const intSet = new Set(validIntIds);
    const validSegIds = dedupeStrings(
      incidentSegmentIdsForIntersections(intSet, city.segments),
    );
    const nodes = validIntIds.map((id) => nodeById.get(id)!);
    const segs = validSegIds.map((id) => segById.get(id)!);
    const geo = computeBoundsFromEntities(nodes, segs, city.center);

    entries.push({
      id: zone.id,
      name: zone.name,
      subtitle: `Regional Zone · ${zone.description}`,
      kind: 'zone',
      aliases: [zone.name.toLowerCase(), zone.description.toLowerCase()],
      intersectionIds: validIntIds,
      segmentIds: validSegIds,
      bounds: geo.bounds,
      center: geo.center,
      zoneId: zone.id,
      primaryIntersectionId: validIntIds[0],
    });
  }

  // 3. 5 Arterial Corridors
  for (const corridor of city.corridors) {
    const validIntIds = dedupeStrings(
      corridor.intersectionIds.filter((id) => nodeById.has(id)),
    );
    const validSegIds = dedupeStrings(
      corridor.segmentIds.filter((id) => segById.has(id)),
    );
    const nodes = validIntIds.map((id) => nodeById.get(id)!);
    const segs = validSegIds.map((id) => segById.get(id)!);
    const geo = computeBoundsFromEntities(nodes, segs, city.center);

    entries.push({
      id: corridor.id,
      name: corridor.name,
      subtitle: `Arterial Corridor · ${corridor.description}`,
      kind: 'corridor',
      aliases: [corridor.name.toLowerCase(), corridor.description.toLowerCase()],
      intersectionIds: validIntIds,
      segmentIds: validSegIds,
      bounds: geo.bounds,
      center: geo.center,
      corridorId: corridor.id,
      primaryIntersectionId: validIntIds[0],
    });
  }

  // 4. 20 Monitored Road Segments
  for (const seg of city.segments) {
    const fromNode = nodeById.get(seg.fromId);
    const toNode = nodeById.get(seg.toId);
    const relatedInts = [fromNode, toNode].filter(
      (n): n is IntersectionNode => Boolean(n),
    );
    const geo = computeBoundsFromEntities(relatedInts, [seg], city.center);

    entries.push({
      id: `seg-place-${seg.id}`,
      name: seg.name,
      subtitle: `Road Segment · ${fromNode?.name ?? seg.fromId} ↔ ${toNode?.name ?? seg.toId}`,
      kind: 'segment',
      aliases: [
        seg.name.toLowerCase(),
        seg.id.toLowerCase(),
        fromNode?.name.toLowerCase() ?? '',
        toNode?.name.toLowerCase() ?? '',
      ].filter(Boolean),
      intersectionIds: relatedInts.map((n) => n.id),
      segmentIds: [seg.id],
      bounds: geo.bounds,
      center: geo.center,
      primarySegmentId: seg.id,
      primaryIntersectionId: seg.fromId,
    });
  }

  // 5. 14 Monitored Intersections
  for (const node of city.intersections) {
    const incidentSegs = city.segments.filter(
      (s) => s.fromId === node.id || s.toId === node.id,
    );
    const geo = computeBoundsFromEntities([node], [], city.center);
    entries.push({
      id: `int-place-${node.id}`,
      name: node.name,
      subtitle: `Intersection · ${node.area}`,
      kind: 'intersection',
      aliases: [
        node.name.toLowerCase(),
        node.area.toLowerCase(),
        node.corridor.toLowerCase(),
        node.id.toLowerCase(),
      ],
      intersectionIds: [node.id],
      segmentIds: incidentSegs.map((s) => s.id),
      bounds: geo.bounds,
      center: [node.lat, node.lng],
      primaryIntersectionId: node.id,
    });
  }

  return entries;
}

const KIND_PRIORITY: Record<BhopalPlaceKind, number> = {
  locality: 5,
  zone: 4,
  corridor: 3,
  intersection: 2,
  segment: 1,
};

export function searchBhopalPlaces(
  query: string,
  catalog: BhopalPlaceEntry[],
  limit = 12,
): BhopalPlaceEntry[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return catalog.filter((p) => p.kind === 'locality').slice(0, limit);
  }

  const tokens = normalized.split(/\s+/).filter(Boolean);
  const scored: Array<{ entry: BhopalPlaceEntry; score: number }> = [];

  for (const entry of catalog) {
    const nameLower = entry.name.toLowerCase();
    const subtitleLower = entry.subtitle.toLowerCase();
    const haystack = [nameLower, subtitleLower, ...entry.aliases].join(' ');

    const allTokensMatch = tokens.every((tok) => haystack.includes(tok));
    if (!allTokensMatch) continue;

    let score = KIND_PRIORITY[entry.kind] * 10;
    if (nameLower === normalized || entry.aliases.includes(normalized)) {
      score += 100;
    } else if (
      nameLower.startsWith(normalized) ||
      entry.aliases.some((a) => a.startsWith(normalized))
    ) {
      score += 55;
    } else if (nameLower.includes(normalized)) {
      score += 30;
    } else if (entry.aliases.some((a) => a.includes(normalized))) {
      score += 20;
    }

    scored.push({ entry, score });
  }

  scored.sort(
    (a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name),
  );
  return scored.slice(0, limit).map((item) => item.entry);
}

function resolveIntersectionTelemetrySource(
  intersectionIds: string[],
  snapshot: SimulationSnapshot | null,
): {
  primarySource: TelemetrySourceKind;
  confidencePct: number | null;
  calibratedAvgSpeedKmh: number | null;
  cameraMeasuredAtIso: string | null;
} {
  if (!snapshot) {
    return {
      primarySource: 'UNAVAILABLE',
      confidencePct: null,
      calibratedAvgSpeedKmh: null,
      cameraMeasuredAtIso: null,
    };
  }

  let hasCamera = false;
  let hasManual = false;
  let hasSim = false;
  const confidences: number[] = [];
  const calibratedSpeeds: number[] = [];
  let latestCamIso: string | null = null;

  for (const intId of dedupeStrings(intersectionIds)) {
    const sig = snapshot.signals[intId];
    const ts = snapshot.predictiveControl?.trafficStates[intId];
    const src = ts?.activeControlSource ?? sig?.activeControlSource ?? 'SIMULATION';

    if (src === 'REAL_CV_INFERENCE' && !ts?.fallbackActive) {
      hasCamera = true;
      if (typeof ts?.confidence === 'number') {
        confidences.push(ts.confidence * 100);
      }
      if (ts?.calibrationAvailable && ts.calibratedSpeedKmh !== null) {
        calibratedSpeeds.push(ts.calibratedSpeedKmh);
      } else if (sig?.cvTelemetry?.calibrated && sig.cvTelemetry.calibratedAvgSpeedKmh !== null) {
        calibratedSpeeds.push(sig.cvTelemetry.calibratedAvgSpeedKmh);
      }
      const iso = ts?.lastCameraMeasuredAtIso ?? sig?.cvTelemetry?.measuredAtIso ?? null;
      if (iso && (!latestCamIso || iso > latestCamIso)) {
        latestCamIso = iso;
      }
    } else if (src === 'MANUAL') {
      hasManual = true;
    } else {
      hasSim = true;
    }
  }

  let primarySource: TelemetrySourceKind = 'SIMULATED';
  if (hasCamera && !hasSim && !hasManual) {
    primarySource = 'CAMERA';
  } else if (hasCamera) {
    primarySource = 'MIXED_CAMERA_SIM';
  } else if (hasManual && !hasSim) {
    primarySource = 'MANUAL';
  } else if (hasManual) {
    primarySource = 'MIXED_MANUAL_SIM';
  }

  const confidencePct =
    confidences.length > 0
      ? Math.round(confidences.reduce((a, b) => a + b, 0) / confidences.length)
      : null;
  const calibratedAvgSpeedKmh =
    calibratedSpeeds.length > 0
      ? Number(
          (
            calibratedSpeeds.reduce((a, b) => a + b, 0) / calibratedSpeeds.length
          ).toFixed(1),
        )
      : null;

  return {
    primarySource,
    confidencePct,
    calibratedAvgSpeedKmh,
    cameraMeasuredAtIso: latestCamIso,
  };
}

export function summarizeRoadSegmentTraffic(params: {
  segment: RoadSegment;
  city: CityNetworkDefinition;
  snapshot: SimulationSnapshot | null;
  lastTelemetryAtIso: string | null;
  telemetryAgeSec: number;
  isTelemetryStale: boolean;
}): RoadSegmentDetailSummary {
  const { segment, city, snapshot, lastTelemetryAtIso, telemetryAgeSec, isTelemetryStale } = params;
  const fromIntersection =
    city.intersections.find((n) => n.id === segment.fromId) ?? null;
  const toIntersection =
    city.intersections.find((n) => n.id === segment.toId) ?? null;

  const metrics = snapshot?.segmentMetrics[segment.id];
  const srcMeta = resolveIntersectionTelemetrySource(
    [segment.fromId, segment.toId],
    snapshot,
  );

  // Estimate approach queue from endpoint signals on the matching road axis (NS or EW)
  let endpointQueueEstimate: number | null = null;
  if (snapshot) {
    const qVals: number[] = [];
    const fromSig = snapshot.signals[segment.fromId];
    const toSig = snapshot.signals[segment.toId];
    if (fromSig) qVals.push(fromSig.queueByAxis[segment.axis]);
    if (toSig) qVals.push(toSig.queueByAxis[segment.axis]);
    if (qVals.length > 0) {
      endpointQueueEstimate = Math.round(
        qVals.reduce((a, b) => a + b, 0) / qVals.length,
      );
    }
  }

  const simulatedAvgSpeedKmh = metrics ? metrics.avgSpeedKmh : null;
  let speedDisplayLabel = 'Unavailable';
  if (srcMeta.calibratedAvgSpeedKmh !== null) {
    speedDisplayLabel = `${srcMeta.calibratedAvgSpeedKmh} km/h (Calibrated CV)`;
  } else if (simulatedAvgSpeedKmh !== null) {
    speedDisplayLabel = `${simulatedAvgSpeedKmh} km/h · Estimated (uncalibrated)`;
  }

  const occupancyPct = metrics
    ? Math.max(metrics.forwardOccupancyPct, metrics.reverseOccupancyPct)
    : null;

  const connectedCorridors = city.corridors
    .filter((c) => c.segmentIds.includes(segment.id))
    .map((c) => ({ id: c.id, name: c.name }));

  return {
    segment,
    fromIntersection,
    toIntersection,
    connectedCorridors,
    congestionLevel: metrics ? metrics.congestionLevel : null,
    vehicleCount: metrics ? metrics.vehicleCount : null,
    pcuLoad: metrics ? metrics.pcuLoad : null,
    densityVehPerKm: metrics ? metrics.densityVehPerKm : null,
    occupancyPct,
    endpointQueueEstimate,
    simulatedAvgSpeedKmh,
    calibratedAvgSpeedKmh: srcMeta.calibratedAvgSpeedKmh,
    speedDisplayLabel,
    dataSource: srcMeta.primarySource,
    confidencePct: srcMeta.confidencePct,
    lastTelemetryAtIso: srcMeta.cameraMeasuredAtIso ?? lastTelemetryAtIso ?? snapshot?.timestampIso ?? null,
    telemetryAgeSec: snapshot ? telemetryAgeSec : null,
    isStale: snapshot ? isTelemetryStale : false,
    closed: Boolean(metrics?.closed),
    closureSeverity: metrics?.closureSeverity,
    closureReason: metrics?.closureReason,
  };
}

function deriveOverallCongestion(counts: {
  free: number;
  moderate: number;
  heavy: number;
  gridlock: number;
}): CongestionLevel | null {
  const rated = counts.free + counts.moderate + counts.heavy + counts.gridlock;
  if (rated === 0) return null;
  const weightedScore =
    (counts.moderate * 1 + counts.heavy * 2 + counts.gridlock * 3) / rated;
  if (weightedScore >= 2.25 || counts.gridlock / rated >= 0.5) return 'gridlock';
  if (weightedScore >= 1.35 || (counts.gridlock + counts.heavy) / rated >= 0.4) {
    return 'heavy';
  }
  if (
    weightedScore >= 0.45 ||
    (counts.moderate + counts.heavy + counts.gridlock) / rated >= 0.35
  ) {
    return 'moderate';
  }
  return 'free';
}

export function summarizePlaceTraffic(params: {
  place: BhopalPlaceEntry;
  city: CityNetworkDefinition;
  snapshot: SimulationSnapshot | null;
  lastTelemetryAtIso: string | null;
  telemetryAgeSec: number;
  isTelemetryStale: boolean;
}): PlaceTrafficSummary {
  const { place, city, snapshot, lastTelemetryAtIso, telemetryAgeSec, isTelemetryStale } = params;
  const segById = new Map(city.segments.map((s) => [s.id, s]));
  const uniqueSegIds = dedupeStrings(place.segmentIds).filter((id) => segById.has(id));
  const uniqueIntIds = dedupeStrings(place.intersectionIds);
  const segIdSet = new Set(uniqueSegIds);

  const roadCounts = {
    free: 0,
    moderate: 0,
    heavy: 0,
    gridlock: 0,
    unavailable: 0,
  };

  const roadItems: RoadSegmentDetailSummary[] = [];
  const simSpeeds: number[] = [];

  for (const segId of uniqueSegIds) {
    const seg = segById.get(segId)!;
    const detail = summarizeRoadSegmentTraffic({
      segment: seg,
      city,
      snapshot,
      lastTelemetryAtIso,
      telemetryAgeSec,
      isTelemetryStale,
    });
    roadItems.push(detail);

    if (detail.congestionLevel === null) {
      roadCounts.unavailable += 1;
    } else {
      roadCounts[detail.congestionLevel] += 1;
    }
    if (detail.simulatedAvgSpeedKmh !== null && !detail.closed) {
      simSpeeds.push(detail.simulatedAvgSpeedKmh);
    }
  }

  // Strict vehicle deduplication by vehicle ID (never double-count across overlapping segments)
  let totalVehicles: number | null = null;
  let vehicleDeduplicationMethod: PlaceTrafficSummary['vehicleDeduplicationMethod'] =
    'unavailable';
  if (snapshot) {
    if (snapshot.vehicles.length > 0) {
      const seenVehIds = new Set<string>();
      for (const veh of snapshot.vehicles) {
        if (segIdSet.has(veh.segmentId)) {
          seenVehIds.add(veh.id);
        }
      }
      totalVehicles = seenVehIds.size;
      vehicleDeduplicationMethod = 'vehicle_id_set';
    } else {
      let sum = 0;
      let hasAny = false;
      for (const segId of uniqueSegIds) {
        const m = snapshot.segmentMetrics[segId];
        if (m) {
          sum += m.vehicleCount;
          hasAny = true;
        }
      }
      if (hasAny) {
        totalVehicles = sum;
        vehicleDeduplicationMethod = 'segment_set_fallback';
      }
    }
  }

  // Queue & affected intersections across monitored nodes in this area
  let queueSum = 0;
  let queueCount = 0;
  let affectedCount = 0;

  if (snapshot) {
    for (const intId of uniqueIntIds) {
      const sig = snapshot.signals[intId];
      if (!sig) continue;
      const q = sig.queueByAxis.NS + sig.queueByAxis.EW;
      queueSum += q;
      queueCount += 1;

      const hasCongestedApproach = roadItems.some(
        (r) =>
          (r.segment.fromId === intId || r.segment.toId === intId) &&
          (r.congestionLevel === 'heavy' || r.congestionLevel === 'gridlock'),
      );
      if (
        sig.spillbackGated ||
        sig.emergencyPreempted ||
        sig.occupancyPct >= 45 ||
        q >= 6 ||
        hasCongestedApproach
      ) {
        affectedCount += 1;
      }
    }
  }

  const srcMeta = resolveIntersectionTelemetrySource(uniqueIntIds, snapshot);
  const simulatedAvgSpeedKmh =
    simSpeeds.length > 0
      ? Number(
          (simSpeeds.reduce((a, b) => a + b, 0) / simSpeeds.length).toFixed(1),
        )
      : null;

  let speedDisplayLabel = 'Unavailable';
  if (srcMeta.calibratedAvgSpeedKmh !== null) {
    speedDisplayLabel = `${srcMeta.calibratedAvgSpeedKmh} km/h (Calibrated CV)`;
  } else if (simulatedAvgSpeedKmh !== null) {
    speedDisplayLabel = `${simulatedAvgSpeedKmh} km/h · Estimated (uncalibrated)`;
  }

  const overallCongestion = deriveOverallCongestion(roadCounts);

  const severityRank: Record<CongestionLevel, number> = {
    gridlock: 4,
    heavy: 3,
    moderate: 2,
    free: 1,
  };
  const mostCongestedRoads = [...roadItems]
    .sort((a, b) => {
      const ra = a.congestionLevel ? severityRank[a.congestionLevel] : 0;
      const rb = b.congestionLevel ? severityRank[b.congestionLevel] : 0;
      if (rb !== ra) return rb - ra;
      return (b.occupancyPct ?? -1) - (a.occupancyPct ?? -1);
    })
    .slice(0, 4);

  const nodeById = new Map(city.intersections.map((n) => [n.id, n]));
  const nearbyIds = new Set<string>(uniqueIntIds);
  for (const r of roadItems) {
    nearbyIds.add(r.segment.fromId);
    nearbyIds.add(r.segment.toId);
  }
  const nearbyIntersections = Array.from(nearbyIds)
    .map((id) => nodeById.get(id))
    .filter((n): n is IntersectionNode => Boolean(n));

  return {
    place,
    overallCongestion,
    monitoredRoadCount: uniqueSegIds.length,
    monitoredIntersectionCount: uniqueIntIds.length,
    totalNetworkRoads: city.segments.length,
    totalNetworkIntersections: city.intersections.length,
    roadCounts,
    totalVehicles,
    vehicleDeduplicationMethod,
    averageQueueVehicles:
      queueCount > 0 ? Number((queueSum / queueCount).toFixed(1)) : null,
    affectedIntersectionsCount: snapshot ? affectedCount : null,
    primarySource: srcMeta.primarySource,
    simulatedAvgSpeedKmh,
    calibratedAvgSpeedKmh: srcMeta.calibratedAvgSpeedKmh,
    speedDisplayLabel,
    confidencePct: srcMeta.confidencePct,
    lastTelemetryAtIso:
      srcMeta.cameraMeasuredAtIso ??
      lastTelemetryAtIso ??
      snapshot?.timestampIso ??
      null,
    telemetryAgeSec: snapshot ? telemetryAgeSec : null,
    isStale: snapshot ? isTelemetryStale : false,
    disclaimer: PLACE_COVERAGE_DISCLAIMER,
    roadItems,
    mostCongestedRoads,
    nearbyIntersections,
  };
}

export function buildCitywidePlaceEntry(
  city: CityNetworkDefinition,
): BhopalPlaceEntry {
  const geo = computeBoundsFromEntities(city.intersections, city.segments, city.center);
  return {
    id: `city-${city.cityId}`,
    name: `${city.displayName} Monitored Network`,
    subtitle: `${city.intersections.length} intersections · ${city.segments.length} road segments · ${city.corridors.length} corridors`,
    kind: 'zone',
    aliases: [city.displayName.toLowerCase()],
    intersectionIds: city.intersections.map((n) => n.id),
    segmentIds: city.segments.map((s) => s.id),
    bounds: geo.bounds,
    center: geo.center,
  };
}

export function compareBhopalAreas(
  areaA: PlaceTrafficSummary,
  areaB: PlaceTrafficSummary,
): AreaComparisonResult {
  const minRoads = Math.min(areaA.monitoredRoadCount, areaB.monitoredRoadCount);
  const maxRoads = Math.max(areaA.monitoredRoadCount, areaB.monitoredRoadCount);
  const roadDiff = Math.abs(areaA.monitoredRoadCount - areaB.monitoredRoadCount);
  const intDiff = Math.abs(
    areaA.monitoredIntersectionCount - areaB.monitoredIntersectionCount,
  );

  const coverageDiffers =
    roadDiff >= 2 || intDiff >= 2 || (minRoads > 0 && maxRoads / minRoads >= 1.5);
  const sourceDiffers = areaA.primarySource !== areaB.primarySource;
  const anyStale = areaA.isStale || areaB.isStale;

  const warnings: string[] = [];
  if (coverageDiffers) {
    warnings.push(
      `Monitored coverage differs (${areaA.place.name}: ${areaA.monitoredRoadCount} roads / ${areaA.monitoredIntersectionCount} junctions vs ${areaB.place.name}: ${areaB.monitoredRoadCount} roads / ${areaB.monitoredIntersectionCount} junctions). Compare congestion share rather than raw vehicle totals alone.`,
    );
  }
  if (sourceDiffers) {
    warnings.push(
      `Telemetry sources differ (${areaA.primarySource} vs ${areaB.primarySource}); metrics may not be directly equivalent.`,
    );
  }
  if (anyStale) {
    warnings.push(
      'Telemetry is currently stale; displayed metrics reflect last received snapshot rather than live conditions.',
    );
  }

  return {
    areaA,
    areaB,
    coverageDiffers,
    sourceDiffers,
    anyStale,
    warnings,
  };
}

export function summarizeNetworkCongestionCounts(
  city: CityNetworkDefinition,
  snapshot: SimulationSnapshot | null,
): {
  free: number;
  moderate: number;
  heavy: number;
  gridlock: number;
  unavailable: number;
  total: number;
} {
  const counts = {
    free: 0,
    moderate: 0,
    heavy: 0,
    gridlock: 0,
    unavailable: 0,
    total: city.segments.length,
  };

  for (const seg of city.segments) {
    const level = snapshot?.segmentMetrics[seg.id]?.congestionLevel;
    if (!level) {
      counts.unavailable += 1;
    } else {
      counts[level] += 1;
    }
  }
  return counts;
}
