import type { BhopalZoneDefinition, CorridorDefinition } from '../coordination/types.ts';
import type { IntersectionNode, RoadSegment } from '../types/traffic.ts';

export type CityTelemetryStatus =
  | 'simulated_only'
  | 'hybrid_cv_and_simulation'
  | 'non_operational_fixture';

export interface CityGeoBounds {
  readonly minLat: number;
  readonly maxLat: number;
  readonly minLng: number;
  readonly maxLng: number;
}

export interface CityDefinitionMetadata {
  readonly isOperational: boolean;
  readonly dataSource: 'REAL_OSM_GEOMETRY' | 'SIMULATED' | 'SAMPLE_TEST_MODE';
  readonly telemetrySourceStatus: CityTelemetryStatus;
  readonly description: string;
  readonly version: string;
}

export interface CityNetworkDefinition {
  readonly cityId: string;
  readonly displayName: string;
  readonly stateName: string;
  readonly country: string;
  readonly timezone: string;
  readonly center: readonly [number, number];
  readonly defaultZoom: number;
  readonly bounds: CityGeoBounds;
  readonly referenceHubIntersectionId: string;
  readonly highDemandHubIds: readonly string[];
  readonly intersections: readonly IntersectionNode[];
  readonly segments: readonly RoadSegment[];
  readonly corridors: readonly CorridorDefinition[];
  readonly zones: readonly BhopalZoneDefinition[];
  readonly metadata: CityDefinitionMetadata;
}

export interface CityLookupMaps {
  readonly city: CityNetworkDefinition;
  readonly intersectionById: ReadonlyMap<string, IntersectionNode>;
  readonly segmentById: ReadonlyMap<string, RoadSegment>;
  readonly corridorById: ReadonlyMap<string, CorridorDefinition>;
  readonly zoneById: ReadonlyMap<string, BhopalZoneDefinition>;
}

export interface CityValidationResult {
  ok: boolean;
  errors: string[];
}

export interface CitySummaryDto {
  cityId: string;
  displayName: string;
  stateName: string;
  country: string;
  timezone: string;
  center: [number, number];
  defaultZoom: number;
  bounds: CityGeoBounds;
  referenceHubIntersectionId: string;
  counts: {
    intersections: number;
    segments: number;
    corridors: number;
    zones: number;
  };
  metadata: CityDefinitionMetadata;
}
