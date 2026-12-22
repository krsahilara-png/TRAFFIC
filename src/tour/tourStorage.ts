import type { CorridorDefinition } from '../coordination/types.ts';
import type { BhopalNetworkGraph } from '../types/traffic.ts';

export type TourStepKey =
  | 'arrival'
  | 'map'
  | 'intersection'
  | 'signal'
  | 'corridor'
  | 'emergency'
  | 'handoff';

export interface TourStepMeta {
  index: number;
  key: TourStepKey;
  kicker: string;
  label: string;
}

export const TOUR_STEPS: readonly TourStepMeta[] = [
  { index: 0, key: 'arrival', kicker: '01 · ARRIVAL', label: 'Arrival' },
  { index: 1, key: 'map', kicker: '02 · THE MAP', label: 'The Map' },
  { index: 2, key: 'intersection', kicker: '03 · THE INTERSECTION', label: 'The Intersection' },
  { index: 3, key: 'signal', kicker: '04 · THE SIGNAL', label: 'The Signal' },
  { index: 4, key: 'corridor', kicker: '05 · THE CORRIDOR', label: 'The Corridor' },
  { index: 5, key: 'emergency', kicker: '06 · THE EMERGENCY LANE', label: 'The Emergency Lane' },
  { index: 6, key: 'handoff', kicker: '07 · HANDOFF', label: 'Handoff' },
] as const;

export const TOUR_STEP_COUNT = TOUR_STEPS.length;

export interface TourProgressState {
  completed: boolean;
  dismissed: boolean;
  lastStep: number;
  updatedAtIso: string;
}

export const TOUR_STORAGE_PREFIX = 'urbanflow_bhopal_tour_v1';

export function getTourStorageKey(userId?: string | null): string {
  const scope = userId && userId.trim().length > 0 ? userId.trim() : 'guest';
  return `${TOUR_STORAGE_PREFIX}:${scope}`;
}

export function readTourProgress(userId?: string | null): TourProgressState | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(getTourStorageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TourProgressState>;
    if (typeof parsed !== 'object' || parsed === null) return null;
    return {
      completed: Boolean(parsed.completed),
      dismissed: Boolean(parsed.dismissed),
      lastStep:
        typeof parsed.lastStep === 'number' && Number.isFinite(parsed.lastStep)
          ? Math.max(0, Math.min(TOUR_STEP_COUNT - 1, Math.floor(parsed.lastStep)))
          : 0,
      updatedAtIso:
        typeof parsed.updatedAtIso === 'string'
          ? parsed.updatedAtIso
          : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveTourProgress(
  userId: string | null | undefined,
  patch: Partial<TourProgressState>,
): TourProgressState {
  const existing = readTourProgress(userId);
  const next: TourProgressState = {
    completed: patch.completed ?? existing?.completed ?? false,
    dismissed: patch.dismissed ?? existing?.dismissed ?? false,
    lastStep:
      typeof patch.lastStep === 'number' && Number.isFinite(patch.lastStep)
        ? Math.max(0, Math.min(TOUR_STEP_COUNT - 1, Math.floor(patch.lastStep)))
        : existing?.lastStep ?? 0,
    updatedAtIso: patch.updatedAtIso ?? new Date().toISOString(),
  };

  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(getTourStorageKey(userId), JSON.stringify(next));
    } catch {
      // Ignore storage quota or private browsing write failures cleanly.
    }
  }
  return next;
}

export function markTourDismissed(
  userId: string | null | undefined,
  lastStep: number,
): TourProgressState {
  return saveTourProgress(userId, { dismissed: true, lastStep });
}

export function markTourCompleted(
  userId: string | null | undefined,
  lastStep = TOUR_STEP_COUNT - 1,
): TourProgressState {
  return saveTourProgress(userId, { completed: true, dismissed: false, lastStep });
}

export function shouldAutoLaunchTour(userId?: string | null): boolean {
  const progress = readTourProgress(userId);
  if (!progress) return true;
  return !progress.completed && !progress.dismissed;
}

export interface CongestionBandMeta {
  label: 'Free' | 'Moderate' | 'Heavy' | 'Severe';
  colorHex: '#22C55E' | '#EAB308' | '#F97316' | '#DC2626';
  badgeStyleClass: string;
}

export function getCongestionBandMeta(occupancyPct: number): CongestionBandMeta {
  if (occupancyPct >= 85) {
    return {
      label: 'Severe',
      colorHex: '#DC2626',
      badgeStyleClass: 'border-[var(--uf-error-border)] bg-[var(--uf-error-bg)] text-[var(--uf-error-fg)]',
    };
  }
  if (occupancyPct >= 65) {
    return {
      label: 'Heavy',
      colorHex: '#F97316',
      badgeStyleClass: 'border-[#EA580C]/50 bg-[#FFEDE4] text-[#652E00]',
    };
  }
  if (occupancyPct >= 40) {
    return {
      label: 'Moderate',
      colorHex: '#EAB308',
      badgeStyleClass: 'border-[var(--uf-warning-border)] bg-[var(--uf-warning-bg)] text-[var(--uf-warning-fg)]',
    };
  }
  return {
    label: 'Free',
    colorHex: '#22C55E',
    badgeStyleClass: 'border-[var(--uf-good-border)] bg-[var(--uf-good-bg)] text-[var(--uf-good-fg)]',
  };
}

export function computeBoundsForPoints(
  points: ReadonlyArray<[number, number]>,
  padRatio = 0.14,
): [[number, number], [number, number]] | undefined {
  if (points.length === 0) return undefined;
  let minLat = points[0][0];
  let maxLat = points[0][0];
  let minLng = points[0][1];
  let maxLng = points[0][1];
  for (const [lat, lng] of points) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }
  const latPad = Math.max(0.004, (maxLat - minLat) * padRatio);
  const lngPad = Math.max(0.004, (maxLng - minLng) * padRatio);
  return [
    [minLat - latPad, minLng - lngPad],
    [maxLat + latPad, maxLng + lngPad],
  ];
}

export function computeCorridorFocusBounds(
  corridor: CorridorDefinition,
  network: BhopalNetworkGraph,
): [[number, number], [number, number]] | undefined {
  const nodeMap = new Map(network.intersections.map((n) => [n.id, n]));
  const points: [number, number][] = [];
  for (const intId of corridor.intersectionIds) {
    const node = nodeMap.get(intId);
    if (node) points.push([node.lat, node.lng]);
  }
  return computeBoundsForPoints(points, 0.16);
}
