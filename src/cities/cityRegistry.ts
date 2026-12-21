import { BHOPAL_CORRIDORS, BHOPAL_REGIONAL_ZONES } from '../coordination/corridors.ts';
import { BHOPAL_NETWORK } from '../traffic/bhopalNetwork.ts';
import type {
  CityLookupMaps,
  CityNetworkDefinition,
  CitySummaryDto,
  CityValidationResult,
} from './types.ts';

const CITY_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,47}$/;

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item);
    }
    return Object.freeze(value);
  }
  for (const key of Object.keys(value)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return Object.freeze(value);
}

/**
 * Validates structural, geometric, topological, and referential integrity of a CityNetworkDefinition.
 */
export function validateCityNetworkDefinition(def: CityNetworkDefinition): CityValidationResult {
  const errors: string[] = [];

  if (!CITY_ID_PATTERN.test(def.cityId)) {
    errors.push(`Invalid cityId "${def.cityId}". Must match ${CITY_ID_PATTERN.source}.`);
  }
  if (!def.displayName || def.displayName.trim().length < 2) {
    errors.push('displayName must be at least 2 characters.');
  }
  if (!def.timezone || def.timezone.trim().length < 3) {
    errors.push('timezone is required.');
  }
  if (
    !Array.isArray(def.center) ||
    def.center.length !== 2 ||
    !Number.isFinite(def.center[0]) ||
    !Number.isFinite(def.center[1]) ||
    def.center[0] < -90 ||
    def.center[0] > 90 ||
    def.center[1] < -180 ||
    def.center[1] > 180
  ) {
    errors.push('center must be a valid [lat, lng] pair.');
  }
  if (!Number.isFinite(def.defaultZoom) || def.defaultZoom < 4 || def.defaultZoom > 20) {
    errors.push('defaultZoom must be between 4 and 20.');
  }
  if (
    !def.bounds ||
    !Number.isFinite(def.bounds.minLat) ||
    !Number.isFinite(def.bounds.maxLat) ||
    !Number.isFinite(def.bounds.minLng) ||
    !Number.isFinite(def.bounds.maxLng) ||
    def.bounds.minLat >= def.bounds.maxLat ||
    def.bounds.minLng >= def.bounds.maxLng
  ) {
    errors.push('bounds must satisfy minLat < maxLat and minLng < maxLng with finite numbers.');
  }

  if (!Array.isArray(def.intersections) || def.intersections.length < 2) {
    errors.push('At least 2 intersections are required.');
  }
  if (!Array.isArray(def.segments) || def.segments.length < 1) {
    errors.push('At least 1 road segment is required.');
  }

  const intersectionIds = new Set<string>();
  for (const node of def.intersections ?? []) {
    if (!node.id || intersectionIds.has(node.id)) {
      errors.push(`Duplicate or empty intersection id "${node.id}".`);
    }
    intersectionIds.add(node.id);
    if (
      !Number.isFinite(node.lat) ||
      !Number.isFinite(node.lng) ||
      (def.bounds &&
        (node.lat < def.bounds.minLat ||
          node.lat > def.bounds.maxLat ||
          node.lng < def.bounds.minLng ||
          node.lng > def.bounds.maxLng))
    ) {
      errors.push(`Intersection "${node.id}" coordinates (${node.lat}, ${node.lng}) lie outside city bounds.`);
    }
  }

  if (!intersectionIds.has(def.referenceHubIntersectionId)) {
    errors.push(`referenceHubIntersectionId "${def.referenceHubIntersectionId}" is not in intersections.`);
  }
  if (!Array.isArray(def.highDemandHubIds) || def.highDemandHubIds.length === 0) {
    errors.push('highDemandHubIds must contain at least one valid intersection ID.');
  } else {
    for (const hubId of def.highDemandHubIds) {
      if (!intersectionIds.has(hubId)) {
        errors.push(`highDemandHubId "${hubId}" is not in intersections.`);
      }
    }
  }

  const segmentIds = new Set<string>();
  for (const seg of def.segments ?? []) {
    if (!seg.id || segmentIds.has(seg.id)) {
      errors.push(`Duplicate or empty segment id "${seg.id}".`);
    }
    segmentIds.add(seg.id);
    if (!intersectionIds.has(seg.fromId) || !intersectionIds.has(seg.toId)) {
      errors.push(`Segment "${seg.id}" references unknown intersection endpoints (${seg.fromId} -> ${seg.toId}).`);
    }
    if (!Number.isFinite(seg.lengthMeters) || seg.lengthMeters <= 0) {
      errors.push(`Segment "${seg.id}" lengthMeters must be positive.`);
    }
    if (!Number.isFinite(seg.speedLimitKmh) || seg.speedLimitKmh <= 0) {
      errors.push(`Segment "${seg.id}" speedLimitKmh must be positive.`);
    }
    if (!Array.isArray(seg.waypoints) || seg.waypoints.length < 2) {
      errors.push(`Segment "${seg.id}" must have at least 2 waypoints.`);
    }
  }

  const corridorIds = new Set<string>();
  for (const corr of def.corridors ?? []) {
    if (!corr.id || corridorIds.has(corr.id)) {
      errors.push(`Duplicate or empty corridor id "${corr.id}".`);
    }
    corridorIds.add(corr.id);
    for (const intId of corr.intersectionIds) {
      if (!intersectionIds.has(intId)) {
        errors.push(`Corridor "${corr.id}" references unknown intersection "${intId}".`);
      }
    }
    for (const segId of corr.segmentIds) {
      if (!segmentIds.has(segId)) {
        errors.push(`Corridor "${corr.id}" references unknown segment "${segId}".`);
      }
    }
  }

  const zoneIds = new Set<string>();
  for (const zone of def.zones ?? []) {
    if (!zone.id || zoneIds.has(zone.id)) {
      errors.push(`Duplicate or empty zone id "${zone.id}".`);
    }
    zoneIds.add(zone.id);
    for (const intId of zone.intersectionIds) {
      if (!intersectionIds.has(intId)) {
        errors.push(`Zone "${zone.id}" references unknown intersection "${intId}".`);
      }
    }
    for (const cId of zone.reliefCorridorIds) {
      if (!corridorIds.has(cId)) {
        errors.push(`Zone "${zone.id}" references unknown relief corridor "${cId}".`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
  };
}

export class CityRegistry {
  private readonly cities = new Map<string, CityLookupMaps>();
  private defaultCityId: string | null = null;

  public registerCity(
    definition: CityNetworkDefinition,
    options?: { setAsDefault?: boolean; replace?: boolean },
  ): CityNetworkDefinition {
    const validation = validateCityNetworkDefinition(definition);
    if (!validation.ok) {
      throw new Error(
        `Invalid CityNetworkDefinition "${definition.cityId}": ${validation.errors.join(' | ')}`,
      );
    }
    if (this.cities.has(definition.cityId) && !options?.replace) {
      throw new Error(`City "${definition.cityId}" is already registered.`);
    }

    const cloned: CityNetworkDefinition = deepFreeze({
      ...definition,
      center: [...definition.center] as [number, number],
      bounds: { ...definition.bounds },
      highDemandHubIds: [...definition.highDemandHubIds],
      intersections: definition.intersections.map((n) => ({ ...n })),
      segments: definition.segments.map((s) => ({
        ...s,
        waypoints: s.waypoints.map((w) => [w[0], w[1]] as [number, number]),
      })),
      corridors: definition.corridors.map((c) => ({
        ...c,
        intersectionIds: [...c.intersectionIds],
        segmentIds: [...c.segmentIds],
      })),
      zones: definition.zones.map((z) => ({
        ...z,
        intersectionIds: [...z.intersectionIds],
        reliefCorridorIds: [...z.reliefCorridorIds],
      })),
      metadata: { ...definition.metadata },
    });

    const lookup: CityLookupMaps = {
      city: cloned,
      intersectionById: new Map(cloned.intersections.map((n) => [n.id, n])),
      segmentById: new Map(cloned.segments.map((s) => [s.id, s])),
      corridorById: new Map(cloned.corridors.map((c) => [c.id, c])),
      zoneById: new Map(cloned.zones.map((z) => [z.id, z])),
    };

    this.cities.set(cloned.cityId, lookup);
    if (options?.setAsDefault || this.defaultCityId === null) {
      this.defaultCityId = cloned.cityId;
    }
    return cloned;
  }

  public hasCity(cityId: string): boolean {
    return this.cities.has(cityId);
  }

  public getCity(cityId: string): CityNetworkDefinition | null {
    return this.cities.get(cityId)?.city ?? null;
  }

  public getLookup(cityId: string): CityLookupMaps | null {
    return this.cities.get(cityId) ?? null;
  }

  public requireCity(cityId: string): CityNetworkDefinition {
    const city = this.getCity(cityId);
    if (!city) {
      throw new Error(`Unknown cityId "${cityId}".`);
    }
    return city;
  }

  public getDefaultCity(): CityNetworkDefinition {
    if (!this.defaultCityId) {
      throw new Error('No default city registered in CityRegistry.');
    }
    return this.requireCity(this.defaultCityId);
  }

  public listCities(options?: { includeNonOperational?: boolean }): CityNetworkDefinition[] {
    const includeNonOp = options?.includeNonOperational ?? false;
    return Array.from(this.cities.values())
      .map((entry) => entry.city)
      .filter((c) => includeNonOp || c.metadata.isOperational);
  }

  public listCitySummaries(options?: { includeNonOperational?: boolean }): CitySummaryDto[] {
    return this.listCities(options).map((c) => toCitySummaryDto(c));
  }
}

export function toCitySummaryDto(city: CityNetworkDefinition): CitySummaryDto {
  return {
    cityId: city.cityId,
    displayName: city.displayName,
    stateName: city.stateName,
    country: city.country,
    timezone: city.timezone,
    center: [city.center[0], city.center[1]],
    defaultZoom: city.defaultZoom,
    bounds: { ...city.bounds },
    referenceHubIntersectionId: city.referenceHubIntersectionId,
    counts: {
      intersections: city.intersections.length,
      segments: city.segments.length,
      corridors: city.corridors.length,
      zones: city.zones.length,
    },
    metadata: { ...city.metadata },
  };
}

/**
 * Default operational city definition for Bhopal, built from the canonical OSM road graph.
 */
export const BHOPAL_CITY_DEFINITION: CityNetworkDefinition = {
  cityId: 'bhopal',
  displayName: 'Bhopal',
  stateName: 'Madhya Pradesh',
  country: 'India',
  timezone: 'Asia/Kolkata',
  center: [...BHOPAL_NETWORK.center] as [number, number],
  defaultZoom: BHOPAL_NETWORK.defaultZoom,
  bounds: {
    minLat: 23.10,
    maxLat: 23.38,
    minLng: 77.28,
    maxLng: 77.56,
  },
  referenceHubIntersectionId: 'board-office',
  highDemandHubIds: [
    'board-office',
    'mp-nagar',
    'rani-kamlapati',
    'roshanpura',
    'isbt',
    'nadra-bus',
  ],
  intersections: BHOPAL_NETWORK.intersections,
  segments: BHOPAL_NETWORK.segments,
  corridors: BHOPAL_CORRIDORS,
  zones: BHOPAL_REGIONAL_ZONES,
  metadata: {
    isOperational: true,
    dataSource: 'REAL_OSM_GEOMETRY',
    telemetrySourceStatus: 'hybrid_cv_and_simulation',
    description:
      'Bhopal monitored arterial network covering 14 intersections, 20 road segments, 5 arterial corridors, and 5 regional zones.',
    version: '1.0.0',
  },
};

export const CITY_REGISTRY = new CityRegistry();
CITY_REGISTRY.registerCity(BHOPAL_CITY_DEFINITION, { setAsDefault: true });

export function createLookupMapsForCity(city: CityNetworkDefinition): CityLookupMaps {
  return {
    city,
    intersectionById: new Map(city.intersections.map((n) => [n.id, n])),
    segmentById: new Map(city.segments.map((s) => [s.id, s])),
    corridorById: new Map(city.corridors.map((c) => [c.id, c])),
    zoneById: new Map(city.zones.map((z) => [z.id, z])),
  };
}
