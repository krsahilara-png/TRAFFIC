export type MapTileProviderId =
  | 'osm_standard'
  | 'osm_hot'
  | 'vector_only';

export interface MapTileProviderSpec {
  id: MapTileProviderId;
  label: string;
  shortLabel: string;
  urlTemplate: string | null;
  subdomains?: string;
  attribution: string;
  maxZoom: number;
  requiresApiKey: false;
}

/**
 * Genuinely keyless OpenStreetMap basemap providers + offline vector geometry fallback.
 * Commercial third-party basemaps that inject API-key watermarks on external referrers are excluded.
 */
export const MAP_TILE_PROVIDERS: Record<MapTileProviderId, MapTileProviderSpec> = {
  osm_standard: {
    id: 'osm_standard',
    label: 'OpenStreetMap Standard (Keyless)',
    shortLabel: 'OSM Standard',
    urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    subdomains: '',
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    maxZoom: 19,
    requiresApiKey: false,
  },
  osm_hot: {
    id: 'osm_hot',
    label: 'OpenStreetMap Humanitarian (Keyless Fallback)',
    shortLabel: 'OSM HOT',
    urlTemplate: 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png',
    subdomains: 'abc',
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors, Tiles style by Humanitarian OpenStreetMap Team',
    maxZoom: 19,
    requiresApiKey: false,
  },
  vector_only: {
    id: 'vector_only',
    label: 'Bhopal Vector Geometry Only (Offline Fallback)',
    shortLabel: 'Vector Only',
    urlTemplate: null,
    attribution: 'OSM Bhopal Network Coordinates (Vector Overlay)',
    maxZoom: 19,
    requiresApiKey: false,
  },
};

export const DEFAULT_MAP_TILE_PROVIDER: MapTileProviderId = 'osm_standard';

export const TILE_PROVIDER_FALLBACK_ORDER: MapTileProviderId[] = [
  'osm_standard',
  'osm_hot',
  'vector_only',
];

export function getNextFallbackTileProvider(
  current: MapTileProviderId,
): MapTileProviderId | null {
  const idx = TILE_PROVIDER_FALLBACK_ORDER.indexOf(current);
  if (idx < 0 || idx >= TILE_PROVIDER_FALLBACK_ORDER.length - 1) {
    return null;
  }
  return TILE_PROVIDER_FALLBACK_ORDER[idx + 1];
}
