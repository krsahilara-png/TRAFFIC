import type { CityNetworkDefinition } from './types.ts';
import type { IntersectionNode, RoadSegment } from '../types/traffic.ts';
import type { BhopalZoneDefinition, CorridorDefinition } from '../coordination/types.ts';
import { haversineMeters } from '../traffic/bhopalNetwork.ts';

function buildCitySegmentsAndNeighbors(
  rawNodes: Array<Omit<IntersectionNode, 'neighborIds'>>,
  rawSegs: Array<{
    id: string;
    name: string;
    fromId: string;
    toId: string;
    speedLimitKmh: number;
    lanes: number;
    roadClass: 'arterial' | 'primary' | 'connector';
  }>,
): { intersections: IntersectionNode[]; segments: RoadSegment[] } {
  const nodeMap = new Map(rawNodes.map((n) => [n.id, n]));
  const neighbors = new Map<string, Set<string>>();
  for (const n of rawNodes) neighbors.set(n.id, new Set());

  const segments: RoadSegment[] = rawSegs.map((s) => {
    const from = nodeMap.get(s.fromId);
    const to = nodeMap.get(s.toId);
    if (!from || !to) {
      throw new Error(`Synthetic fixture invalid edge ${s.fromId} -> ${s.toId}`);
    }
    neighbors.get(s.fromId)?.add(s.toId);
    neighbors.get(s.toId)?.add(s.fromId);
    const dLat = Math.abs(to.lat - from.lat);
    const dLng = Math.abs(to.lng - from.lng);
    return {
      id: s.id,
      name: s.name,
      fromId: s.fromId,
      toId: s.toId,
      bidirectional: true,
      lengthMeters: Math.max(250, Math.round(haversineMeters(from.lat, from.lng, to.lat, to.lng))),
      speedLimitKmh: s.speedLimitKmh,
      lanes: s.lanes,
      roadClass: s.roadClass,
      axis: dLat >= dLng ? 'NS' : 'EW',
      waypoints: [
        [from.lat, from.lng],
        [
          Math.round(((from.lat + to.lat) / 2) * 100000) / 100000,
          Math.round(((from.lng + to.lng) / 2) * 100000) / 100000,
        ],
        [to.lat, to.lng],
      ],
    };
  });

  const intersections: IntersectionNode[] = rawNodes.map((n) => ({
    ...n,
    neighborIds: Array.from(neighbors.get(n.id) ?? []),
  }));

  return { intersections, segments };
}

/**
 * Non-operational synthetic test fixture for Indore (Phase 13C multi-city isolation validation).
 * Never registered into production CITY_REGISTRY on startup; strictly marked SAMPLE_TEST_MODE.
 */
export function buildIndoreTestCityDefinition(): CityNetworkDefinition {
  const rawNodes: Array<Omit<IntersectionNode, 'neighborIds'>> = [
    {
      id: 'ind-vijay-nagar',
      name: 'Vijay Nagar Square (Synthetic)',
      area: 'Vijay Nagar',
      lat: 22.7533,
      lng: 75.8937,
      corridor: 'AB Road Trunk',
      approaches: ['N', 'S', 'E', 'W'],
      hasCameraMount: true,
    },
    {
      id: 'ind-lig',
      name: 'LIG Square (Synthetic)',
      area: 'LIG Colony',
      lat: 22.7351,
      lng: 75.8902,
      corridor: 'AB Road Trunk',
      approaches: ['N', 'S', 'E', 'W'],
      hasCameraMount: true,
    },
    {
      id: 'ind-palasia',
      name: 'Palasia Square (Synthetic)',
      area: 'New Palasia',
      lat: 22.7244,
      lng: 75.8839,
      corridor: 'MG Road Central',
      approaches: ['N', 'S', 'E', 'W'],
      hasCameraMount: true,
    },
    {
      id: 'ind-geeta-bhawan',
      name: 'Geeta Bhawan Square (Synthetic)',
      area: 'South Tukoganj',
      lat: 22.7176,
      lng: 75.8842,
      corridor: 'AB Road Trunk',
      approaches: ['N', 'S', 'E', 'W'],
      hasCameraMount: false,
    },
    {
      id: 'ind-rajwada',
      name: 'Rajwada Heritage Chowk (Synthetic)',
      area: 'Old Indore',
      lat: 22.7186,
      lng: 75.8551,
      corridor: 'MG Road Central',
      approaches: ['N', 'S', 'E', 'W'],
      hasCameraMount: true,
    },
    {
      id: 'ind-bhawarkua',
      name: 'Bhawarkua Square (Synthetic)',
      area: 'Bhawarkua',
      lat: 22.6929,
      lng: 75.8676,
      corridor: 'AB Road South',
      approaches: ['N', 'S', 'E', 'W'],
      hasCameraMount: false,
    },
  ];

  const { intersections, segments } = buildCitySegmentsAndNeighbors(rawNodes, [
    {
      id: 'seg-ind-vijay-lig',
      name: 'AB Road North',
      fromId: 'ind-vijay-nagar',
      toId: 'ind-lig',
      speedLimitKmh: 50,
      lanes: 3,
      roadClass: 'arterial',
    },
    {
      id: 'seg-ind-lig-palasia',
      name: 'AB Road Central',
      fromId: 'ind-lig',
      toId: 'ind-palasia',
      speedLimitKmh: 45,
      lanes: 3,
      roadClass: 'arterial',
    },
    {
      id: 'seg-ind-palasia-geeta',
      name: 'AB Road Geeta Link',
      fromId: 'ind-palasia',
      toId: 'ind-geeta-bhawan',
      speedLimitKmh: 45,
      lanes: 3,
      roadClass: 'arterial',
    },
    {
      id: 'seg-ind-geeta-bhawarkua',
      name: 'AB Road South',
      fromId: 'ind-geeta-bhawan',
      toId: 'ind-bhawarkua',
      speedLimitKmh: 50,
      lanes: 3,
      roadClass: 'arterial',
    },
    {
      id: 'seg-ind-rajwada-palasia',
      name: 'MG Road Spine',
      fromId: 'ind-rajwada',
      toId: 'ind-palasia',
      speedLimitKmh: 40,
      lanes: 2,
      roadClass: 'primary',
    },
    {
      id: 'seg-ind-rajwada-bhawarkua',
      name: 'Sapna Sangeeta Bypass',
      fromId: 'ind-rajwada',
      toId: 'ind-bhawarkua',
      speedLimitKmh: 45,
      lanes: 2,
      roadClass: 'primary',
    },
    {
      id: 'seg-ind-vijay-rajwada',
      name: 'MR-10 West Connector',
      fromId: 'ind-vijay-nagar',
      toId: 'ind-rajwada',
      speedLimitKmh: 45,
      lanes: 2,
      roadClass: 'connector',
    },
  ]);

  const segMap = new Map(segments.map((s) => [s.id, s]));
  const corridors: CorridorDefinition[] = [
    {
      id: 'corridor-ind-ab-road',
      name: 'Indore AB Road Synthetic Spine',
      description: 'Vijay Nagar -> LIG -> Palasia -> Geeta Bhawan -> Bhawarkua',
      primaryAxis: 'NS',
      intersectionIds: [
        'ind-vijay-nagar',
        'ind-lig',
        'ind-palasia',
        'ind-geeta-bhawan',
        'ind-bhawarkua',
      ],
      segmentIds: [
        'seg-ind-vijay-lig',
        'seg-ind-lig-palasia',
        'seg-ind-palasia-geeta',
        'seg-ind-geeta-bhawarkua',
      ],
      totalLengthMeters: [
        'seg-ind-vijay-lig',
        'seg-ind-lig-palasia',
        'seg-ind-palasia-geeta',
        'seg-ind-geeta-bhawarkua',
      ].reduce((sum, id) => sum + (segMap.get(id)?.lengthMeters ?? 0), 0),
    },
    {
      id: 'corridor-ind-mg-road',
      name: 'Indore MG Road Synthetic Link',
      description: 'Rajwada -> Palasia -> LIG',
      primaryAxis: 'EW',
      intersectionIds: ['ind-rajwada', 'ind-palasia', 'ind-lig'],
      segmentIds: ['seg-ind-rajwada-palasia', 'seg-ind-lig-palasia'],
      totalLengthMeters: ['seg-ind-rajwada-palasia', 'seg-ind-lig-palasia'].reduce(
        (sum, id) => sum + (segMap.get(id)?.lengthMeters ?? 0),
        0,
      ),
    },
  ];

  const zones: BhopalZoneDefinition[] = [
    {
      id: 'zone-ind-east',
      name: 'Indore East Business Zone (Synthetic)',
      description: 'Vijay Nagar, LIG, and Palasia',
      intersectionIds: ['ind-vijay-nagar', 'ind-lig', 'ind-palasia'],
      reliefCorridorIds: ['corridor-ind-mg-road'],
    },
    {
      id: 'zone-ind-central',
      name: 'Indore Central & South Zone (Synthetic)',
      description: 'Geeta Bhawan, Rajwada, and Bhawarkua',
      intersectionIds: ['ind-geeta-bhawan', 'ind-rajwada', 'ind-bhawarkua'],
      reliefCorridorIds: ['corridor-ind-ab-road'],
    },
  ];

  return {
    cityId: 'indore-test',
    displayName: 'Indore (Synthetic Validation Fixture)',
    stateName: 'Madhya Pradesh',
    country: 'India',
    timezone: 'Asia/Kolkata',
    center: [22.7196, 75.8577],
    defaultZoom: 13,
    bounds: {
      minLat: 22.65,
      maxLat: 22.8,
      minLng: 75.78,
      maxLng: 75.94,
    },
    referenceHubIntersectionId: 'ind-palasia',
    highDemandHubIds: ['ind-vijay-nagar', 'ind-palasia', 'ind-rajwada'],
    intersections,
    segments,
    corridors,
    zones,
    metadata: {
      isOperational: false,
      dataSource: 'SAMPLE_TEST_MODE',
      telemetrySourceStatus: 'non_operational_fixture',
      description:
        'Non-operational Indore synthetic network fixture strictly for Phase 13C multi-city isolation validation.',
      version: '1.0.0-test',
    },
  };
}

/**
 * Non-operational synthetic test fixture for Jaipur (Phase 13C third independent city validation).
 * Never registered into production CITY_REGISTRY on startup; strictly marked SAMPLE_TEST_MODE.
 */
export function buildJaipurTestCityDefinition(): CityNetworkDefinition {
  const rawNodes: Array<Omit<IntersectionNode, 'neighborIds'>> = [
    {
      id: 'jpr-sindhi-camp',
      name: 'Sindhi Camp Junction (Synthetic)',
      area: 'Station Road',
      lat: 26.9225,
      lng: 75.7989,
      corridor: 'MI Road East-West',
      approaches: ['N', 'S', 'E', 'W'],
      hasCameraMount: true,
    },
    {
      id: 'jpr-mi-road',
      name: 'Panch Batti MI Road (Synthetic)',
      area: 'MI Road',
      lat: 26.9154,
      lng: 75.8096,
      corridor: 'MI Road East-West',
      approaches: ['N', 'S', 'E', 'W'],
      hasCameraMount: true,
    },
    {
      id: 'jpr-ajmeri-gate',
      name: 'Ajmeri Gate Chowk (Synthetic)',
      area: 'Walled City South',
      lat: 26.9163,
      lng: 75.8184,
      corridor: 'Tonk Road Trunk',
      approaches: ['N', 'S', 'E', 'W'],
      hasCameraMount: true,
    },
    {
      id: 'jpr-badi-chaupar',
      name: 'Badi Chaupar (Synthetic)',
      area: 'Pink City Core',
      lat: 26.9234,
      lng: 75.8267,
      corridor: 'Walled City Axis',
      approaches: ['N', 'S', 'E', 'W'],
      hasCameraMount: false,
    },
    {
      id: 'jpr-rambagh',
      name: 'Rambagh Circle (Synthetic)',
      area: 'Bhawani Singh Rd',
      lat: 26.8982,
      lng: 75.8081,
      corridor: 'Tonk Road Trunk',
      approaches: ['N', 'S', 'E', 'W'],
      hasCameraMount: true,
    },
    {
      id: 'jpr-tonk-phatak',
      name: 'Tonk Phatak (Synthetic)',
      area: 'Tonk Road South',
      lat: 26.8794,
      lng: 75.7985,
      corridor: 'Tonk Road Trunk',
      approaches: ['N', 'S', 'E', 'W'],
      hasCameraMount: false,
    },
  ];

  const { intersections, segments } = buildCitySegmentsAndNeighbors(rawNodes, [
    {
      id: 'seg-jpr-sindhi-mi',
      name: 'Station Rd - Panch Batti',
      fromId: 'jpr-sindhi-camp',
      toId: 'jpr-mi-road',
      speedLimitKmh: 45,
      lanes: 3,
      roadClass: 'arterial',
    },
    {
      id: 'seg-jpr-mi-ajmeri',
      name: 'MI Road East',
      fromId: 'jpr-mi-road',
      toId: 'jpr-ajmeri-gate',
      speedLimitKmh: 40,
      lanes: 3,
      roadClass: 'arterial',
    },
    {
      id: 'seg-jpr-ajmeri-chaupar',
      name: 'Johari Bazar Link',
      fromId: 'jpr-ajmeri-gate',
      toId: 'jpr-badi-chaupar',
      speedLimitKmh: 35,
      lanes: 2,
      roadClass: 'primary',
    },
    {
      id: 'seg-jpr-ajmeri-rambagh',
      name: 'Tonk Road North',
      fromId: 'jpr-ajmeri-gate',
      toId: 'jpr-rambagh',
      speedLimitKmh: 50,
      lanes: 3,
      roadClass: 'arterial',
    },
    {
      id: 'seg-jpr-rambagh-tonk',
      name: 'Tonk Road South',
      fromId: 'jpr-rambagh',
      toId: 'jpr-tonk-phatak',
      speedLimitKmh: 50,
      lanes: 3,
      roadClass: 'arterial',
    },
    {
      id: 'seg-jpr-mi-rambagh',
      name: 'Bhagwan Das Bypass',
      fromId: 'jpr-mi-road',
      toId: 'jpr-rambagh',
      speedLimitKmh: 45,
      lanes: 2,
      roadClass: 'primary',
    },
    {
      id: 'seg-jpr-sindhi-tonk',
      name: 'Sahakar Marg Connector',
      fromId: 'jpr-sindhi-camp',
      toId: 'jpr-tonk-phatak',
      speedLimitKmh: 45,
      lanes: 2,
      roadClass: 'connector',
    },
  ]);

  const segMap = new Map(segments.map((s) => [s.id, s]));
  const corridors: CorridorDefinition[] = [
    {
      id: 'corridor-jpr-mi-road',
      name: 'Jaipur MI Road Synthetic Spine',
      description: 'Sindhi Camp -> Panch Batti -> Ajmeri Gate -> Badi Chaupar',
      primaryAxis: 'EW',
      intersectionIds: ['jpr-sindhi-camp', 'jpr-mi-road', 'jpr-ajmeri-gate', 'jpr-badi-chaupar'],
      segmentIds: ['seg-jpr-sindhi-mi', 'seg-jpr-mi-ajmeri', 'seg-jpr-ajmeri-chaupar'],
      totalLengthMeters: ['seg-jpr-sindhi-mi', 'seg-jpr-mi-ajmeri', 'seg-jpr-ajmeri-chaupar'].reduce(
        (sum, id) => sum + (segMap.get(id)?.lengthMeters ?? 0),
        0,
      ),
    },
    {
      id: 'corridor-jpr-tonk',
      name: 'Jaipur Tonk Road Synthetic Trunk',
      description: 'Ajmeri Gate -> Rambagh Circle -> Tonk Phatak',
      primaryAxis: 'NS',
      intersectionIds: ['jpr-ajmeri-gate', 'jpr-rambagh', 'jpr-tonk-phatak'],
      segmentIds: ['seg-jpr-ajmeri-rambagh', 'seg-jpr-rambagh-tonk'],
      totalLengthMeters: ['seg-jpr-ajmeri-rambagh', 'seg-jpr-rambagh-tonk'].reduce(
        (sum, id) => sum + (segMap.get(id)?.lengthMeters ?? 0),
        0,
      ),
    },
  ];

  const zones: BhopalZoneDefinition[] = [
    {
      id: 'zone-jpr-walled',
      name: 'Jaipur Walled City & MI Zone (Synthetic)',
      description: 'Sindhi Camp, MI Road, Ajmeri Gate, and Badi Chaupar',
      intersectionIds: ['jpr-sindhi-camp', 'jpr-mi-road', 'jpr-ajmeri-gate', 'jpr-badi-chaupar'],
      reliefCorridorIds: ['corridor-jpr-tonk'],
    },
    {
      id: 'zone-jpr-south',
      name: 'Jaipur Rambagh & Tonk South Zone (Synthetic)',
      description: 'Rambagh Circle and Tonk Phatak',
      intersectionIds: ['jpr-rambagh', 'jpr-tonk-phatak'],
      reliefCorridorIds: ['corridor-jpr-mi-road'],
    },
  ];

  return {
    cityId: 'jaipur-test',
    displayName: 'Jaipur (Synthetic Validation Fixture)',
    stateName: 'Rajasthan',
    country: 'India',
    timezone: 'Asia/Kolkata',
    center: [26.9124, 75.7873],
    defaultZoom: 13,
    bounds: {
      minLat: 26.85,
      maxLat: 26.98,
      minLng: 75.72,
      maxLng: 75.86,
    },
    referenceHubIntersectionId: 'jpr-ajmeri-gate',
    highDemandHubIds: ['jpr-sindhi-camp', 'jpr-mi-road', 'jpr-rambagh'],
    intersections,
    segments,
    corridors,
    zones,
    metadata: {
      isOperational: false,
      dataSource: 'SAMPLE_TEST_MODE',
      telemetrySourceStatus: 'non_operational_fixture',
      description:
        'Non-operational Jaipur synthetic network fixture strictly for Phase 13C multi-city isolation validation.',
      version: '1.0.0-test',
    },
  };
}

/**
 * Generates a deterministic synthetic grid city with `nodeCount` intersections (e.g., 50, 100, 250)
 * strictly for Phase 13F multi-scale repeatable performance benchmarking.
 */
export function buildScaledSyntheticCityDefinition(
  nodeCount: number,
  cityId = `scale-${nodeCount}-test`,
): CityNetworkDefinition {
  const count = Math.max(4, Math.floor(nodeCount));
  const cols = Math.ceil(Math.sqrt(count));
  const baseLat = 24.5;
  const baseLng = 76.5;
  const step = 0.006;

  const rawNodes: Array<Omit<IntersectionNode, 'neighborIds'>> = [];
  for (let i = 0; i < count; i++) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    rawNodes.push({
      id: `n-${i}`,
      name: `Junction ${i}`,
      area: `Sector ${r}`,
      lat: Math.round((baseLat + r * step) * 100000) / 100000,
      lng: Math.round((baseLng + c * step) * 100000) / 100000,
      corridor: `Row Corridor ${r}`,
      approaches: ['N', 'S', 'E', 'W'],
      hasCameraMount: i % 3 === 0,
    });
  }

  const rawSegs: Array<{
    id: string;
    name: string;
    fromId: string;
    toId: string;
    speedLimitKmh: number;
    lanes: number;
    roadClass: 'arterial' | 'primary' | 'connector';
  }> = [];

  for (let i = 0; i < count; i++) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    if (c + 1 < cols && i + 1 < count) {
      rawSegs.push({
        id: `seg-ew-${i}-${i + 1}`,
        name: `EW Link ${i}`,
        fromId: `n-${i}`,
        toId: `n-${i + 1}`,
        speedLimitKmh: 45,
        lanes: 3,
        roadClass: r % 2 === 0 ? 'arterial' : 'primary',
      });
    }
    if (i + cols < count) {
      rawSegs.push({
        id: `seg-ns-${i}-${i + cols}`,
        name: `NS Link ${i}`,
        fromId: `n-${i}`,
        toId: `n-${i + cols}`,
        speedLimitKmh: 45,
        lanes: 3,
        roadClass: c % 2 === 0 ? 'arterial' : 'primary',
      });
    }
  }

  const { intersections, segments } = buildCitySegmentsAndNeighbors(rawNodes, rawSegs);
  const segMap = new Map(segments.map((s) => [s.id, s]));

  // Build up to 5 corridors across rows
  const corridors: CorridorDefinition[] = [];
  const totalRows = Math.ceil(count / cols);
  for (let r = 0; r < Math.min(5, totalRows); r++) {
    const rowIds: string[] = [];
    const rowSegs: string[] = [];
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (idx >= count) break;
      rowIds.push(`n-${idx}`);
      if (c + 1 < cols && idx + 1 < count) {
        rowSegs.push(`seg-ew-${idx}-${idx + 1}`);
      }
    }
    if (rowIds.length >= 2 && rowSegs.length >= 1) {
      corridors.push({
        id: `corr-row-${r}`,
        name: `Scale Arterial Row ${r}`,
        description: `Synthetic benchmark corridor row ${r}`,
        primaryAxis: 'EW',
        intersectionIds: rowIds,
        segmentIds: rowSegs,
        totalLengthMeters: rowSegs.reduce((sum, id) => sum + (segMap.get(id)?.lengthMeters ?? 0), 0),
      });
    }
  }

  const zones: BhopalZoneDefinition[] = [
    {
      id: 'zone-scale-all',
      name: 'Scale Benchmark Zone',
      description: 'All nodes in synthetic scale grid',
      intersectionIds: intersections.map((n) => n.id),
      reliefCorridorIds: corridors.slice(0, 1).map((c) => c.id),
    },
  ];

  const maxRow = Math.ceil(count / cols);
  return {
    cityId,
    displayName: `Synthetic Scale Grid (${count} Nodes)`,
    stateName: 'Benchmark',
    country: 'India',
    timezone: 'Asia/Kolkata',
    center: [baseLat + (maxRow * step) / 2, baseLng + (cols * step) / 2],
    defaultZoom: 12,
    bounds: {
      minLat: baseLat - 0.05,
      maxLat: baseLat + maxRow * step + 0.05,
      minLng: baseLng - 0.05,
      maxLng: baseLng + cols * step + 0.05,
    },
    referenceHubIntersectionId: 'n-0',
    highDemandHubIds: [
      'n-0',
      `n-${Math.min(count - 1, Math.floor(count / 2))}`,
    ],
    intersections,
    segments,
    corridors,
    zones,
    metadata: {
      isOperational: false,
      dataSource: 'SAMPLE_TEST_MODE',
      telemetrySourceStatus: 'non_operational_fixture',
      description: `Synthetic ${count}-intersection scale benchmark fixture.`,
      version: '1.0.0-bench',
    },
  };
}
