import { BHOPAL_NETWORK, SEGMENT_BY_ID } from '../traffic/bhopalNetwork.ts';
import type { BhopalZoneDefinition, CorridorDefinition } from './types.ts';

function computeCorridorLength(segmentIds: string[]): number {
  return segmentIds.reduce((sum, id) => sum + (SEGMENT_BY_ID.get(id)?.lengthMeters ?? 0), 0);
}

/**
 * Connected Bhopal arterial corridors constructed strictly from existing BHOPAL_NETWORK segments.
 * No synthetic or invented real-world roads are added.
 */
export const BHOPAL_CORRIDORS: CorridorDefinition[] = [
  {
    id: 'corridor-hoshangabad',
    name: 'Hoshangabad Road / AIIMS Trunk',
    description: 'Board Office Square -> MP Nagar Zone-II -> Rani Kamlapati -> AIIMS Bhopal Gate',
    primaryAxis: 'NS',
    intersectionIds: ['board-office', 'mp-nagar', 'rani-kamlapati', 'aiims-bhopal'],
    segmentIds: ['seg-board-mpnagar', 'seg-mpnagar-rkmp', 'seg-rkmp-aiims'],
    totalLengthMeters: computeCorridorLength([
      'seg-board-mpnagar',
      'seg-mpnagar-rkmp',
      'seg-rkmp-aiims',
    ]),
  },
  {
    id: 'corridor-central-ew',
    name: 'Central East-West Arterial (TT Nagar - BHEL)',
    description: 'Polytechnic Square -> Roshanpura -> Board Office -> ISBT -> BHEL Govindpura',
    primaryAxis: 'EW',
    intersectionIds: ['polytechnic', 'roshanpura', 'board-office', 'isbt', 'bhel-govindpura'],
    segmentIds: [
      'seg-polytechnic-roshanpura',
      'seg-roshanpura-board',
      'seg-board-isbt',
      'seg-isbt-bhel',
    ],
    totalLengthMeters: computeCorridorLength([
      'seg-polytechnic-roshanpura',
      'seg-roshanpura-board',
      'seg-board-isbt',
      'seg-isbt-bhel',
    ]),
  },
  {
    id: 'corridor-vip-hamidia',
    name: 'VIP Road & Hamidia Spine',
    description: 'Lalghati Square -> VIP Road/Retghat -> Nadra Bus Stand -> Bhopal Junction',
    primaryAxis: 'EW',
    intersectionIds: ['lalghati', 'vip-retghat', 'nadra-bus', 'bhopal-jn'],
    segmentIds: ['seg-lalghati-vip', 'seg-vip-nadra', 'seg-nadra-bhopaljn'],
    totalLengthMeters: computeCorridorLength([
      'seg-lalghati-vip',
      'seg-vip-nadra',
      'seg-nadra-bhopaljn',
    ]),
  },
  {
    id: 'corridor-old-new-ns',
    name: 'Old Bhopal - Arera Colony North-South Link',
    description: 'Nadra Bus Stand -> Board Office Square -> 10 No. Market -> Chunabhatti/Kolar',
    primaryAxis: 'NS',
    intersectionIds: ['nadra-bus', 'board-office', 'arera-10no', 'kolar-chunabhatti'],
    segmentIds: ['seg-nadra-board', 'seg-board-arera', 'seg-arera-kolar'],
    totalLengthMeters: computeCorridorLength([
      'seg-nadra-board',
      'seg-board-arera',
      'seg-arera-kolar',
    ]),
  },
  {
    id: 'corridor-west-bypass',
    name: 'Western Lake & Kolar Bypass',
    description: 'VIP Road/Retghat -> Polytechnic -> Roshanpura -> Chunabhatti/Kolar',
    primaryAxis: 'NS',
    intersectionIds: ['vip-retghat', 'polytechnic', 'roshanpura', 'kolar-chunabhatti'],
    segmentIds: ['seg-vip-polytechnic', 'seg-polytechnic-roshanpura', 'seg-roshanpura-kolar'],
    totalLengthMeters: computeCorridorLength([
      'seg-vip-polytechnic',
      'seg-polytechnic-roshanpura',
      'seg-roshanpura-kolar',
    ]),
  },
];

export const CORRIDOR_BY_ID = new Map(BHOPAL_CORRIDORS.map((c) => [c.id, c]));

/**
 * Regional traffic zones partitioned strictly across the 14 modeled Bhopal intersections.
 * Coverage is explicitly scoped to these 14 monitored intersections, 20 road segments, 5 arterial corridors, and 5 regional zones.
 */
export const BHOPAL_REGIONAL_ZONES: BhopalZoneDefinition[] = [
  {
    id: 'zone-central-mpnagar',
    name: 'Central Business & MP Nagar',
    description: 'Board Office, MP Nagar Zone-II, and ISBT Chetak Hub',
    intersectionIds: ['board-office', 'mp-nagar', 'isbt'],
    reliefCorridorIds: ['corridor-old-new-ns', 'corridor-west-bypass'],
  },
  {
    id: 'zone-old-bhopal-west',
    name: 'Old Bhopal & VIP Gateway',
    description: 'Lalghati, VIP Road/Retghat, Nadra Bus Stand, and Bhopal Junction',
    intersectionIds: ['lalghati', 'vip-retghat', 'nadra-bus', 'bhopal-jn'],
    reliefCorridorIds: ['corridor-west-bypass', 'corridor-central-ew'],
  },
  {
    id: 'zone-new-market-west',
    name: 'New Market & Shyamla Hills',
    description: 'Roshanpura Square and Polytechnic Square',
    intersectionIds: ['roshanpura', 'polytechnic'],
    reliefCorridorIds: ['corridor-vip-hamidia', 'corridor-old-new-ns'],
  },
  {
    id: 'zone-south-residential',
    name: 'Arera Colony & Kolar South',
    description: '10 No. Market and Chunabhatti / Kolar Road',
    intersectionIds: ['arera-10no', 'kolar-chunabhatti'],
    reliefCorridorIds: ['corridor-hoshangabad', 'corridor-west-bypass'],
  },
  {
    id: 'zone-southeast-hub',
    name: 'Habibganj, AIIMS & BHEL East',
    description: 'Rani Kamlapati Station, AIIMS Bhopal Gate, and BHEL Govindpura',
    intersectionIds: ['rani-kamlapati', 'aiims-bhopal', 'bhel-govindpura'],
    reliefCorridorIds: ['corridor-central-ew', 'corridor-old-new-ns'],
  },
];

export function findCorridorForSegment(segmentId: string): CorridorDefinition | null {
  return BHOPAL_CORRIDORS.find((c) => c.segmentIds.includes(segmentId)) ?? null;
}

export function getBhopalNetworkCoverageSummary(): {
  intersectionCount: number;
  segmentCount: number;
  corridorCount: number;
  zoneCount: number;
} {
  return {
    intersectionCount: BHOPAL_NETWORK.intersections.length,
    segmentCount: BHOPAL_NETWORK.segments.length,
    corridorCount: BHOPAL_CORRIDORS.length,
    zoneCount: BHOPAL_REGIONAL_ZONES.length,
  };
}
