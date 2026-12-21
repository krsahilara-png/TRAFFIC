import { CITY_REGISTRY, createLookupMapsForCity } from '../cities/cityRegistry.ts';
import type { CityLookupMaps } from '../cities/types.ts';
import {
  INTERSECTION_BY_ID,
  haversineMeters,
} from '../traffic/bhopalNetwork.ts';
import type { CardinalDirection } from '../types/traffic.ts';
import type {
  DatasetFormat,
  DatasetImportError,
  ExternalTrafficObservation,
  ParsedTrafficDatasetResult,
} from './types.ts';

const MAX_NODE_DISTANCE_METERS = 2500;
const MAX_DATASET_RECORDS = 1000;
const MAX_ERROR_LOG = 100;

const ALLOWED_DIRECTIONS: readonly CardinalDirection[] = ['N', 'S', 'E', 'W'];

function findCorridorIdForIntersection(
  intersectionId: string,
  lookup: CityLookupMaps,
): string | null {
  return (
    lookup.city.corridors.find((c) => c.intersectionIds.includes(intersectionId))?.id ?? null
  );
}

function findNearestAdjacentSegment(
  intersectionId: string,
  lookup: CityLookupMaps,
): string | null {
  const seg = lookup.city.segments.find(
    (s) => s.fromId === intersectionId || s.toId === intersectionId,
  );
  return seg?.id ?? null;
}

/**
 * RFC-4180 compliant CSV splitter supporting quoted fields and escaped quotes.
 */
function parseCsvRows(rawCsv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const text = rawCsv.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((v) => v.length > 0)) {
        rows.push(row);
      }
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((v) => v.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function parseBooleanFlag(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw === 1;
  if (typeof raw !== 'string') return false;
  const lower = raw.trim().toLowerCase();
  return lower === 'true' || lower === '1' || lower === 'yes' || lower === 'calibrated';
}

function normalizeSpeedToKmh(
  rawSpeed: unknown,
  rawUnit: unknown,
): { ok: true; kmh: number | null; unitLabel: string } | { ok: false; error: string } {
  if (rawSpeed === undefined || rawSpeed === null || String(rawSpeed).trim() === '') {
    return { ok: true, kmh: null, unitLabel: 'km/h' };
  }
  const value = Number(rawSpeed);
  if (!Number.isFinite(value) || value < 0 || value > 180) {
    return { ok: false, error: `Speed value "${rawSpeed}" must be finite and within 0..180.` };
  }
  const unit =
    typeof rawUnit === 'string' && rawUnit.trim().length > 0
      ? rawUnit.trim().toLowerCase()
      : 'km/h';

  if (unit === 'km/h' || unit === 'kmh' || unit === 'kph') {
    return { ok: true, kmh: Math.round(value * 10) / 10, unitLabel: 'km/h' };
  }
  if (unit === 'mph') {
    return { ok: true, kmh: Math.round(value * 1.60934 * 10) / 10, unitLabel: 'km/h (from mph)' };
  }
  if (unit === 'm/s' || unit === 'mps') {
    return { ok: true, kmh: Math.round(value * 3.6 * 10) / 10, unitLabel: 'km/h (from m/s)' };
  }
  return { ok: false, error: `Unsupported speed unit "${rawUnit}". Use km/h, mph, or m/s.` };
}

function normalizeDensityToVehPerKm(
  rawDensity: unknown,
  rawUnit: unknown,
): { ok: true; vehPerKm: number; unitLabel: string } | { ok: false; error: string } {
  if (rawDensity === undefined || rawDensity === null || String(rawDensity).trim() === '') {
    return { ok: false, error: 'density_veh_per_km is required.' };
  }
  const value = Number(rawDensity);
  if (!Number.isFinite(value) || value < 0 || value > 1200) {
    return { ok: false, error: `Density "${rawDensity}" must be finite and within 0..1200.` };
  }
  const unit =
    typeof rawUnit === 'string' && rawUnit.trim().length > 0
      ? rawUnit.trim().toLowerCase()
      : 'veh/km';

  if (unit === 'veh/km' || unit === 'v/km') {
    return { ok: true, vehPerKm: Math.round(value * 10) / 10, unitLabel: 'veh/km' };
  }
  if (unit === 'veh/100m') {
    return {
      ok: true,
      vehPerKm: Math.round(value * 10 * 10) / 10,
      unitLabel: 'veh/km (from veh/100m)',
    };
  }
  if (unit === 'veh/m') {
    return {
      ok: true,
      vehPerKm: Math.round(value * 1000 * 10) / 10,
      unitLabel: 'veh/km (from veh/m)',
    };
  }
  return { ok: false, error: `Unsupported density unit "${rawUnit}". Use veh/km or veh/100m.` };
}

function validateAndNormalizeRow(
  raw: Record<string, unknown>,
  rowIndex: number,
  defaultSource: string,
  seenKeys: Set<string>,
  errors: DatasetImportError[],
  lookup: CityLookupMaps,
): { observation: ExternalTrafficObservation | null; duplicate: boolean } {
  const pushErr = (
    field: string,
    code: DatasetImportError['code'],
    message: string,
  ) => {
    if (errors.length < MAX_ERROR_LOG) {
      errors.push({ rowIndex, field, code, message });
    }
  };
  const cityName = lookup.city.displayName;
  const bounds = lookup.city.bounds;

  const rawIntersection =
    raw.intersectionId ?? raw.intersection_id ?? raw.junction_id ?? raw.node_id;
  if (typeof rawIntersection !== 'string' || rawIntersection.trim().length === 0) {
    pushErr('intersection_id', 'MISSING_FIELD', 'Missing intersection_id.');
    return { observation: null, duplicate: false };
  }
  const intersectionId = rawIntersection.trim();
  const node = lookup.intersectionById.get(intersectionId);
  if (!node) {
    pushErr(
      'intersection_id',
      'UNKNOWN_INTERSECTION',
      `Unknown ${cityName} intersection ID "${intersectionId}".`,
    );
    return { observation: null, duplicate: false };
  }

  const rawTimestamp = raw.observedAtIso ?? raw.timestamp ?? raw.observed_at ?? raw.time;
  if (typeof rawTimestamp !== 'string' || rawTimestamp.trim().length === 0) {
    pushErr('timestamp', 'MISSING_FIELD', 'Missing ISO-8601 timestamp.');
    return { observation: null, duplicate: false };
  }
  const parsedTimeMs = Date.parse(rawTimestamp.trim());
  if (!Number.isFinite(parsedTimeMs)) {
    pushErr('timestamp', 'INVALID_TIMESTAMP', `Invalid timestamp "${rawTimestamp}".`);
    return { observation: null, duplicate: false };
  }
  // Reject implausible future-dated timestamps (> 24 hours ahead)
  if (parsedTimeMs > Date.now() + 24 * 60 * 60 * 1000) {
    pushErr(
      'timestamp',
      'INVALID_TIMESTAMP',
      `Timestamp "${rawTimestamp}" is more than 24h in the future.`,
    );
    return { observation: null, duplicate: false };
  }
  const observedAtIso = new Date(parsedTimeMs).toISOString();

  // Optional segment validation & fallback to nearest connected segment
  const rawSeg = raw.segmentId ?? raw.segment_id;
  let segmentId: string | null = null;
  if (rawSeg !== undefined && rawSeg !== null && String(rawSeg).trim().length > 0) {
    const segCandidate = String(rawSeg).trim();
    const seg = lookup.segmentById.get(segCandidate);
    if (!seg) {
      pushErr('segment_id', 'UNKNOWN_SEGMENT', `Unknown ${cityName} segment ID "${segCandidate}".`);
      return { observation: null, duplicate: false };
    }
    if (seg.fromId !== intersectionId && seg.toId !== intersectionId) {
      pushErr(
        'segment_id',
        'UNKNOWN_SEGMENT',
        `Segment "${segCandidate}" is not connected to intersection "${intersectionId}".`,
      );
      return { observation: null, duplicate: false };
    }
    segmentId = segCandidate;
  } else {
    segmentId = findNearestAdjacentSegment(intersectionId, lookup);
  }

  // Approach direction
  const rawDir = String(raw.approach ?? raw.direction ?? 'N').trim().toUpperCase();
  if (!ALLOWED_DIRECTIONS.includes(rawDir as CardinalDirection)) {
    pushErr('approach', 'MISSING_FIELD', `Invalid approach "${rawDir}" (expected N/S/E/W).`);
    return { observation: null, duplicate: false };
  }
  const approach = rawDir as CardinalDirection;

  // Coordinates: validate if provided; fallback to mapped node coordinates when omitted
  let lat = node.lat;
  let lng = node.lng;
  const hasLat = raw.lat !== undefined && raw.lat !== null && String(raw.lat).trim() !== '';
  const hasLng = raw.lng !== undefined && raw.lng !== null && String(raw.lng).trim() !== '';
  if (hasLat || hasLng) {
    const parsedLat = Number(raw.lat);
    const parsedLng = Number(raw.lng);
    if (
      !Number.isFinite(parsedLat) ||
      !Number.isFinite(parsedLng) ||
      parsedLat < bounds.minLat ||
      parsedLat > bounds.maxLat ||
      parsedLng < bounds.minLng ||
      parsedLng > bounds.maxLng
    ) {
      pushErr(
        'coordinates',
        'INVALID_COORDINATES',
        `Coordinates (${raw.lat}, ${raw.lng}) fall outside the ${cityName} bounding box.`,
      );
      return { observation: null, duplicate: false };
    }
    const dist = haversineMeters(parsedLat, parsedLng, node.lat, node.lng);
    if (dist > MAX_NODE_DISTANCE_METERS) {
      pushErr(
        'coordinates',
        'COORDINATE_MISMATCH',
        `Coordinates (${parsedLat.toFixed(4)}, ${parsedLng.toFixed(4)}) are ${Math.round(dist)}m from ${node.name} (max ${MAX_NODE_DISTANCE_METERS}m).`,
      );
      return { observation: null, duplicate: false };
    }
    lat = Math.round(parsedLat * 100000) / 100000;
    lng = Math.round(parsedLng * 100000) / 100000;
  }

  const rawCount = raw.vehicleCount ?? raw.vehicle_count ?? raw.count;
  if (rawCount === undefined || rawCount === null || String(rawCount).trim() === '') {
    pushErr('vehicle_count', 'MISSING_FIELD', 'vehicle_count is required.');
    return { observation: null, duplicate: false };
  }
  const vehicleCount = Number(rawCount);
  if (!Number.isFinite(vehicleCount) || vehicleCount < 0 || vehicleCount > 5000) {
    pushErr(
      'vehicle_count',
      'INVALID_NUMBER',
      `vehicle_count "${rawCount}" must be finite and within 0..5000.`,
    );
    return { observation: null, duplicate: false };
  }

  const densityNorm = normalizeDensityToVehPerKm(
    raw.densityVehPerKm ?? raw.density_veh_per_km ?? raw.density,
    raw.densityUnit ?? raw.density_unit,
  );
  if (!densityNorm.ok) {
    pushErr(
      'density_veh_per_km',
      densityNorm.error.includes('unit') ? 'INVALID_UNIT' : 'INVALID_NUMBER',
      densityNorm.error,
    );
    return { observation: null, duplicate: false };
  }

  const rawQueue = raw.queueEstimate ?? raw.queue_length ?? raw.queue_estimate ?? raw.queue;
  if (rawQueue === undefined || rawQueue === null || String(rawQueue).trim() === '') {
    pushErr('queue_length', 'MISSING_FIELD', 'queue_length is required.');
    return { observation: null, duplicate: false };
  }
  const queueEstimate = Number(rawQueue);
  if (!Number.isFinite(queueEstimate) || queueEstimate < 0 || queueEstimate > 500) {
    pushErr(
      'queue_length',
      'INVALID_NUMBER',
      `queue_length "${rawQueue}" must be finite and within 0..500.`,
    );
    return { observation: null, duplicate: false };
  }

  const calibrated = parseBooleanFlag(raw.calibrated);
  const speedNorm = normalizeSpeedToKmh(
    raw.avgSpeedKmh ?? raw.avg_speed_kmh ?? raw.speed_kmh ?? raw.speed,
    raw.speedUnit ?? raw.speed_unit,
  );
  if (!speedNorm.ok) {
    pushErr(
      'avg_speed_kmh',
      speedNorm.error.includes('unit') ? 'INVALID_UNIT' : 'INVALID_NUMBER',
      speedNorm.error,
    );
    return { observation: null, duplicate: false };
  }

  // Strictly suppress uncalibrated speed values so missing/uncalibrated data cannot masquerade as reliable speed
  const avgSpeedKmh = calibrated ? speedNorm.kmh : null;

  const recordKey = `${intersectionId}|${approach}|${observedAtIso}`;
  if (seenKeys.has(recordKey)) {
    pushErr(
      'record',
      'DUPLICATE_RECORD',
      `Duplicate observation for ${intersectionId} (${approach}) at ${observedAtIso}.`,
    );
    return { observation: null, duplicate: true };
  }
  seenKeys.add(recordKey);

  const sourceAttribution =
    typeof raw.sourceAttribution === 'string' && raw.sourceAttribution.trim().length > 0
      ? raw.sourceAttribution.trim().slice(0, 120)
      : typeof raw.source === 'string' && raw.source.trim().length > 0
        ? raw.source.trim().slice(0, 120)
        : defaultSource;

  return {
    duplicate: false,
    observation: {
      recordKey,
      intersectionId,
      intersectionName: node.name,
      segmentId,
      corridorId: findCorridorIdForIntersection(intersectionId, lookup),
      approach,
      observedAtIso,
      observedAtMs: parsedTimeMs,
      vehicleCount: Math.round(vehicleCount * 10) / 10,
      densityVehPerKm: densityNorm.vehPerKm,
      queueEstimate: Math.round(queueEstimate * 10) / 10,
      avgSpeedKmh,
      calibrated,
      lat,
      lng,
      sourceAttribution,
      speedUnitNormalized: speedNorm.unitLabel,
      densityUnitNormalized: densityNorm.unitLabel,
      dataProvenance: 'IMPORTED_DATASET',
    },
  };
}

/**
 * Parses and rigorously validates an external CSV or GeoJSON traffic dataset against
 * a registered CityNetworkDefinition (defaulting to Bhopal).
 */
export function parseTrafficDataset(input: {
  name: string;
  format: DatasetFormat;
  content: string;
  sourceAttribution?: string;
  versionLabel?: string;
  cityId?: string;
}): ParsedTrafficDatasetResult {
  const city = input.cityId
    ? CITY_REGISTRY.requireCity(input.cityId)
    : CITY_REGISTRY.getDefaultCity();
  const lookup = CITY_REGISTRY.getLookup(city.cityId) ?? createLookupMapsForCity(city);
  const cleanName = input.name.trim().slice(0, 120) || `Imported ${city.displayName} Dataset`;
  const defaultSource =
    input.sourceAttribution?.trim().slice(0, 120) || 'External CSV/GeoJSON Upload';
  const versionLabel = input.versionLabel?.trim().slice(0, 40) || 'v1.0';

  const errors: DatasetImportError[] = [];
  const warnings: string[] = [];
  const observations: ExternalTrafficObservation[] = [];
  const seenKeys = new Set<string>();
  let totalRows = 0;
  let duplicateCount = 0;
  let uncalibratedCount = 0;

  if (input.format === 'csv') {
    const rows = parseCsvRows(input.content);
    if (rows.length < 2) {
      errors.push({
        rowIndex: 0,
        field: 'csv',
        code: 'MISSING_FIELD',
        message: 'CSV dataset must include a header row and at least one observation row.',
      });
    } else {
      const headers = rows[0].map((h) => h.trim());
      const dataRows = rows.slice(1, MAX_DATASET_RECORDS + 1);
      if (rows.length - 1 > MAX_DATASET_RECORDS) {
        warnings.push(`Dataset truncated to first ${MAX_DATASET_RECORDS} rows.`);
      }
      totalRows = dataRows.length;

      dataRows.forEach((cells, idx) => {
        const obj: Record<string, unknown> = {};
        headers.forEach((header, colIdx) => {
          obj[header] = cells[colIdx] ?? '';
        });
        const res = validateAndNormalizeRow(obj, idx + 2, defaultSource, seenKeys, errors, lookup);
        if (res.duplicate) duplicateCount += 1;
        if (res.observation) {
          if (!res.observation.calibrated) uncalibratedCount += 1;
          observations.push(res.observation);
        }
      });
    }
  } else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(input.content);
    } catch {
      errors.push({
        rowIndex: 0,
        field: 'geojson',
        code: 'MISSING_FIELD',
        message: 'Invalid JSON syntax in GeoJSON payload.',
      });
      parsed = null;
    }

    if (
      parsed &&
      typeof parsed === 'object' &&
      (parsed as { type?: unknown }).type === 'FeatureCollection' &&
      Array.isArray((parsed as { features?: unknown[] }).features)
    ) {
      const features = (parsed as { features: unknown[] }).features.slice(0, MAX_DATASET_RECORDS);
      totalRows = features.length;
      features.forEach((feat, idx) => {
        if (!feat || typeof feat !== 'object') {
          errors.push({
            rowIndex: idx + 1,
            field: 'feature',
            code: 'MISSING_FIELD',
            message: 'GeoJSON feature must be an object.',
          });
          return;
        }
        const f = feat as {
          geometry?: { type?: unknown; coordinates?: unknown };
          properties?: Record<string, unknown>;
        };
        const props = f.properties && typeof f.properties === 'object' ? { ...f.properties } : {};
        if (f.geometry?.type === 'Point' && Array.isArray(f.geometry.coordinates)) {
          const coords = f.geometry.coordinates;
          if (coords.length >= 2) {
            props.lng = coords[0];
            props.lat = coords[1];
          }
        } else if (
          f.geometry?.type === 'LineString' &&
          Array.isArray(f.geometry.coordinates) &&
          Array.isArray(f.geometry.coordinates[0])
        ) {
          const first = f.geometry.coordinates[0] as unknown[];
          if (first.length >= 2) {
            props.lng = first[0];
            props.lat = first[1];
          }
        } else {
          errors.push({
            rowIndex: idx + 1,
            field: 'geometry',
            code: 'INVALID_COORDINATES',
            message: 'GeoJSON feature must contain Point or LineString geometry.',
          });
          return;
        }

        const res = validateAndNormalizeRow(props, idx + 1, defaultSource, seenKeys, errors, lookup);
        if (res.duplicate) duplicateCount += 1;
        if (res.observation) {
          if (!res.observation.calibrated) uncalibratedCount += 1;
          observations.push(res.observation);
        }
      });
    } else if (parsed !== null) {
      errors.push({
        rowIndex: 0,
        field: 'geojson',
        code: 'MISSING_FIELD',
        message: 'GeoJSON root must be a FeatureCollection with a features array.',
      });
    }
  }

  observations.sort((a, b) => a.observedAtMs - b.observedAtMs);

  const rejectedCount = Math.max(0, totalRows - observations.length);
  const acceptanceRatio = totalRows > 0 ? observations.length / totalRows : 0;
  const calibratedRatio = observations.length > 0 ? (observations.length - uncalibratedCount) / observations.length : 0;
  const qualityScore = Math.round((acceptanceRatio * 75 + calibratedRatio * 25) * 10) / 10;
  const dataQualityGrade: 'high' | 'moderate' | 'low' =
    qualityScore >= 85 ? 'high' : qualityScore >= 60 ? 'moderate' : 'low';

  if (uncalibratedCount > 0) {
    warnings.push(
      `${uncalibratedCount} observation(s) lacked verified speed calibration; speed values were suppressed to null.`,
    );
  }
  if (duplicateCount > 0) {
    warnings.push(`${duplicateCount} duplicate record(s) were rejected.`);
  }

  const mappedIntersectionIds = Array.from(new Set(observations.map((o) => o.intersectionId)));
  const mappedSegmentIds = Array.from(
    new Set(observations.map((o) => o.segmentId).filter((s): s is string => s !== null)),
  );
  const mappedCorridorIds = Array.from(
    new Set(observations.map((o) => o.corridorId).filter((c): c is string => c !== null)),
  );

  return {
    ok: observations.length > 0,
    name: cleanName,
    format: input.format,
    sourceAttribution: defaultSource,
    versionLabel,
    observations,
    previewRows: observations.slice(0, 15),
    validationSummary: {
      format: input.format,
      totalRows,
      acceptedCount: observations.length,
      rejectedCount,
      duplicateCount,
      uncalibratedCount,
      qualityScore,
      dataQualityGrade,
      mappedIntersectionIds,
      mappedSegmentIds,
      mappedCorridorIds,
      timeRangeStartIso: observations[0]?.observedAtIso ?? null,
      timeRangeEndIso: observations[observations.length - 1]?.observedAtIso ?? null,
      errors,
      warnings,
      dataProvenance: 'IMPORTED_DATASET',
    },
  };
}

/**
 * Generates a realistic, explicitly-labeled sample CSV dataset mapped to real Bhopal corridors
 * for offline testing when municipal feeds are unavailable.
 */
export function buildSampleBhopalValidationCsv(): string {
  const baseMs = Date.now() - 15 * 60 * 1000;
  const rows = [
    'intersection_id,segment_id,approach,timestamp,vehicle_count,density_veh_per_km,queue_length,avg_speed_kmh,calibrated,lat,lng,source',
  ];
  const targets = [
    { id: 'board-office', seg: 'seg-board-mpnagar', dir: 'N', baseCount: 28, density: 44, queue: 11, speed: 29.4, cal: true },
    { id: 'mp-nagar', seg: 'seg-mpnagar-rkmp', dir: 'S', baseCount: 34, density: 52, queue: 14, speed: 24.8, cal: true },
    { id: 'rani-kamlapati', seg: 'seg-rkmp-aiims', dir: 'N', baseCount: 22, density: 35, queue: 8, speed: 34.2, cal: true },
    { id: 'roshanpura', seg: 'seg-roshanpura-board', dir: 'E', baseCount: 25, density: 41, queue: 10, speed: 31.0, cal: true },
    { id: 'nadra-bus', seg: 'seg-nadra-board', dir: 'W', baseCount: 31, density: 58, queue: 15, speed: 21.5, cal: false },
  ];

  for (let w = 0; w < 4; w++) {
    const ts = new Date(baseMs + w * 180 * 1000).toISOString();
    for (const t of targets) {
      const node = INTERSECTION_BY_ID.get(t.id)!;
      const count = t.baseCount + w * 2;
      const density = t.density + w * 3;
      const queue = t.queue + w;
      const speed = Math.max(14, Math.round((t.speed - w * 1.1) * 10) / 10);
      rows.push(
        `${t.id},${t.seg},${t.dir},${ts},${count},${density},${queue},${speed},${t.cal},${node.lat},${node.lng},SAMPLE_BHOPAL_TEST_CSV`,
      );
    }
  }
  return rows.join('\n');
}
