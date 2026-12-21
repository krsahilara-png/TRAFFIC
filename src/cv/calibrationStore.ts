import type { CardinalDirection } from '../types/traffic.ts';
import type { CameraCalibration, VirtualCountingLine } from './types.ts';

export interface CameraCalibrationProfile {
  profileId: string;
  intersectionId: string;
  cameraId: string;
  cameraLabel: string;
  approachNames: Record<CardinalDirection, string>;
  countingLines: VirtualCountingLine[];
  calibration: CameraCalibration;
  savedAtIso: string;
  notes?: string;
}

const STORAGE_KEY = 'urbanflow_camera_calibration_profiles_v1';

function isBrowserStorageAvailable(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0.5;
  return Math.max(0, Math.min(1, Number(v.toFixed(4))));
}

export function normalizeCountingLine(line: VirtualCountingLine): VirtualCountingLine {
  return {
    ...line,
    x1: clamp01(line.x1),
    y1: clamp01(line.y1),
    x2: clamp01(line.x2),
    y2: clamp01(line.y2),
  };
}

export function listCalibrationProfiles(): CameraCalibrationProfile[] {
  if (!isBrowserStorageAvailable()) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is CameraCalibrationProfile =>
        Boolean(p) &&
        typeof p.profileId === 'string' &&
        typeof p.intersectionId === 'string' &&
        typeof p.cameraId === 'string' &&
        Array.isArray(p.countingLines),
    );
  } catch {
    return [];
  }
}

export function loadCalibrationProfile(
  intersectionId: string,
  cameraId?: string,
): CameraCalibrationProfile | null {
  const all = listCalibrationProfiles();
  if (cameraId) {
    const exact = all.find(
      (p) => p.intersectionId === intersectionId && p.cameraId === cameraId,
    );
    if (exact) return exact;
  }
  return all.find((p) => p.intersectionId === intersectionId) ?? null;
}

export function saveCalibrationProfile(
  input: Omit<CameraCalibrationProfile, 'profileId' | 'savedAtIso'>,
): CameraCalibrationProfile {
  const profileId = `${input.intersectionId}::${input.cameraId}`;
  const profile: CameraCalibrationProfile = {
    ...input,
    profileId,
    countingLines: input.countingLines.map(normalizeCountingLine),
    savedAtIso: new Date().toISOString(),
  };

  if (isBrowserStorageAvailable()) {
    try {
      const existing = listCalibrationProfiles().filter((p) => p.profileId !== profileId);
      const next = [profile, ...existing].slice(0, 30);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }
  return profile;
}

export function deleteCalibrationProfile(profileId: string): void {
  if (!isBrowserStorageAvailable()) return;
  try {
    const next = listCalibrationProfiles().filter((p) => p.profileId !== profileId);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

export const DEFAULT_APPROACH_NAMES: Record<CardinalDirection, string> = {
  N: 'North Approach',
  S: 'South Approach',
  E: 'East Approach',
  W: 'West Approach',
};
