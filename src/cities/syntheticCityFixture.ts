import type { BhopalZoneDefinition, CorridorDefinition } from '../coordination/types.ts';
import { haversineMeters } from '../traffic/bhopalNetwork.ts';
import type { CardinalDirection, IntersectionNode, RoadSegment } from '../types/traffic.ts';
import type { CityNetworkDefinition } from './types.ts';

/**
 * Generates a deterministic, clearly labeled NON-OPERATIONAL synthetic grid network
 * for multi-scale throughput, tick latency, WebSocket payload, and memory stress benchmarks.
 *
 * IMPORTANT: Never exposed as an operational city in production APIs or UI selectors.
 */
export function buildSyntheticCityFixture(params: {
  intersectionCount: number;
  cityId?: string;
  displayName?: string;
  baseLat?: number;
  baseLng?: number;
}): CityNetworkDefinition {
  const count = Math.max(4, Math.min(500, Math.round(params.intersectionCount)));
  const cityId = params.cityId ?? `synthetic-grid-${count}`;
  const baseLat = params.baseLat ?? 22.0;
  const baseLng = params.baseLng ?? 78.0;

  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const latStep = 0.0065; // ~720m N-S spacing
  const lngStep = 0.0072; // ~740m E-W spacing

  const intersections: IntersectionNode[] = [];
  const gridIds: string[][] = [];
  const shortLabelById = new Map<string, string>();

  let created = 0;
  for (let r = 0; r < rows && created < count; r++) {
    gridIds[r] = [];
    for (let c = 0; c < cols && created < count; c++) {
      const id = `syn-j-${r}-${c}`;
      gridIds[r][c] = id;
      shortLabelById.set(id, `J${r + 1}-${c + 1}`);
      created += 1;
    }
  }

  for (let r = 0; r < gridIds.length; r++) {
    for (let c = 0; c < gridIds[r].length; c++) {
      const id = gridIds[r][c];
      const lat = Number((baseLat + (rows - 1 - r) * latStep).toFixed(6));
      const lng = Number((baseLng + c * lngStep).toFixed(6));
      const neighborIds: string[] = [];
      const approaches: CardinalDirection[] = [];
      if (r > 0 && gridIds[r - 1]?.[c]) {
        neighborIds.push(gridIds[r - 1][c]);
        approaches.push('N');
      }
      if (r + 1 < gridIds.length && gridIds[r + 1]?.[c]) {
        neighborIds.push(gridIds[r + 1][c]);
        approaches.push('S');
      }
      if (c + 1 < gridIds[r].length) {
        neighborIds.push(gridIds[r][c + 1]);
        approaches.push('E');
      }
      if (c > 0) {
        neighborIds.push(gridIds[r][c - 1]);
        approaches.push('W');
      }
      intersections.push({
        id,
        name: `Test Junction R${r + 1}C${c + 1}`,
        area: `Test Zone ${Math.floor(r / 2) + 1}`,
        lat,
        lng,
        corridor: r < Math.min(rows, 6) ? `syn-corridor-${r + 1}` : 'syn-grid',
        approaches: approaches.length > 0 ? approaches : ['N', 'S', 'E', 'W'],
        neighborIds,
        hasCameraMount: true,
      });
    }
  }

  const nodeMap = new Map(intersections.map((n) => [n.id, n]));
  const segments: RoadSegment[] = [];

  const addSeg = (fromId: string, toId: string, axis: 'NS' | 'EW') => {
    const a = nodeMap.get(fromId)!;
    const b = nodeMap.get(toId)!;
    const midLat = Number(((a.lat + b.lat) / 2).toFixed(6));
    const midLng = Number(((a.lng + b.lng) / 2).toFixed(6));
    const lengthMeters = Math.round(haversineMeters(a.lat, a.lng, b.lat, b.lng));
    segments.push({
      id: `syn-seg-${fromId}-${toId}`,
      name: `${shortLabelById.get(fromId) ?? fromId} - ${shortLabelById.get(toId) ?? toId} Link`,
      fromId,
      toId,
      lengthMeters: Math.max(250, lengthMeters),
      lanes: 3,
      speedLimitKmh: 50,
      roadClass: 'arterial',
      axis,
      bidirectional: true,
      waypoints: [
        [a.lat, a.lng],
        [midLat, midLng],
        [b.lat, b.lng],
      ],
    });
  };

  for (let r = 0; r < gridIds.length; r++) {
    for (let c = 0; c < gridIds[r].length; c++) {
      const id = gridIds[r][c];
      if (c + 1 < gridIds[r].length) {
        addSeg(id, gridIds[r][c + 1], 'EW');
      }
      if (r + 1 < gridIds.length && c < gridIds[r + 1].length) {
        addSeg(id, gridIds[r + 1][c], 'NS');
      }
    }
  }

  // Group rows into horizontal corridors (up to 6 corridors to keep corridor plan work representative)
  const corridors: CorridorDefinition[] = [];
  const maxCorridors = Math.min(rows, 6);
  for (let r = 0; r < maxCorridors; r++) {
    const rowIds = gridIds[r];
    if (rowIds.length < 2) continue;
    const segIds: string[] = [];
    let lenM = 0;
    for (let c = 0; c < rowIds.length - 1; c++) {
      const segId = `syn-seg-${rowIds[c]}-${rowIds[c + 1]}`;
      const seg = segments.find((s) => s.id === segId);
      if (seg) {
        segIds.push(seg.id);
        lenM += seg.lengthMeters;
      }
    }
    corridors.push({
      id: `syn-corridor-${r + 1}`,
      name: `Synthetic Test Corridor ${r + 1}`,
      description: `Non-operational scalability benchmark corridor row ${r + 1}`,
      primaryAxis: 'EW',
      intersectionIds: [...rowIds],
      segmentIds: segIds,
      totalLengthMeters: lenM,
    });
  }

  // Partition all intersections into up to 5 test zones
  const zoneBuckets: string[][] = Array.from({ length: Math.min(5, Math.max(1, rows)) }, () => []);
  intersections.forEach((node, idx) => {
    zoneBuckets[idx % zoneBuckets.length].push(node.id);
  });
  const zones: BhopalZoneDefinition[] = zoneBuckets
    .filter((b) => b.length > 0)
    .map((bucket, idx) => ({
      id: `syn-zone-${idx + 1}`,
      name: `Synthetic Benchmark Zone ${idx + 1}`,
      description: 'Non-operational synthetic partition for stress benchmarking',
      intersectionIds: bucket,
      reliefCorridorIds: corridors.length > 0 ? [corridors[idx % corridors.length].id] : [],
    }));

  const hubId = gridIds[Math.floor(rows / 2)]?.[Math.floor(cols / 2)];
  const hubNode =
    (hubId ? nodeMap.get(hubId) : undefined) ?? intersections[Math.floor(intersections.length / 2)];
  const highDemandHubIds = Array.from(
    new Set([
      hubNode.id,
      intersections[0].id,
      intersections[Math.min(intersections.length - 1, Math.floor(intersections.length / 3))].id,
      intersections[intersections.length - 1].id,
    ]),
  );

  const lats = intersections.map((n) => n.lat);
  const lngs = intersections.map((n) => n.lng);

  return {
    cityId,
    displayName: params.displayName ?? `Synthetic Benchmark Grid (${intersections.length}J)`,
    stateName: 'Benchmark Fixture',
    country: 'Test',
    timezone: 'Asia/Kolkata',
    center: [hubNode.lat, hubNode.lng],
    defaultZoom: count >= 100 ? 12 : 13,
    bounds: {
      minLat: Number((Math.min(...lats) - 0.02).toFixed(4)),
      maxLat: Number((Math.max(...lats) + 0.02).toFixed(4)),
      minLng: Number((Math.min(...lngs) - 0.02).toFixed(4)),
      maxLng: Number((Math.max(...lngs) + 0.02).toFixed(4)),
    },
    referenceHubIntersectionId: hubNode.id,
    highDemandHubIds,
    intersections,
    segments,
    corridors,
    zones,
    metadata: {
      isOperational: false,
      dataSource: 'SAMPLE_TEST_MODE',
      telemetrySourceStatus: 'non_operational_fixture',
      description: `Non-operational synthetic grid (${intersections.length} intersections, ${segments.length} segments) for Phase 12 scalability benchmarking.`,
      version: 'test-fixture-1.0',
    },
  };
}
