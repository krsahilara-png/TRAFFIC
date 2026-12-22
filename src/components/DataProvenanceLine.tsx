import type { DataSourceTag } from '../types/traffic.ts';

const LABELS: Record<DataSourceTag, { text: string; tone: string }> = {
  REAL_OSM_GEOMETRY: { text: 'REAL OSM GEOMETRY', tone: 'text-[var(--uf-good-fg)]' },
  REAL_CV_INFERENCE: { text: 'CAMERA · ONNX CV', tone: 'text-[var(--uf-accent-bright)]' },
  IMPORTED_DATASET: { text: 'IMPORTED DATASET', tone: 'text-[var(--uf-accent-bright)]' },
  CALIBRATED_MODEL: { text: 'CALIBRATED MODEL', tone: 'text-[var(--uf-info-fg)]' },
  SHADOW_MODE: { text: 'SHADOW MODE — NO ACTUATION', tone: 'text-[var(--uf-warning-fg)]' },
  SIMULATED: { text: 'SIMULATED', tone: 'text-[var(--uf-warning-fg)]' },
  MANUAL: { text: 'MANUAL', tone: 'text-[var(--uf-info-fg)]' },
  PREDICTED: { text: 'PREDICTED (SIM)', tone: 'text-[var(--uf-warning-fg)]' },
  SAMPLE_TEST_MODE: { text: 'TEST FIXTURE — NOT OPERATIONAL', tone: 'text-[var(--uf-warning-fg)]' },
  PERSISTED_DB: { text: 'CLOUD SQL POSTGRESQL', tone: 'text-[var(--uf-good-fg)]' },
  SYSTEM_TELEMETRY: { text: 'SYSTEM TELEMETRY', tone: 'text-[var(--uf-accent-bright)]' },
  UNCONFIGURED_FEED: { text: 'NOT CONNECTED — REQUIRES AUTH', tone: 'text-[var(--uf-text-secondary)]' },
};

interface DataProvenanceLineProps {
  source: DataSourceTag;
  details?: string[];
  className?: string;
}

export function DataProvenanceLine({
  source,
  details = [],
  className = '',
}: DataProvenanceLineProps) {
  const meta = LABELS[source];
  return (
    <div
      className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--uf-text-secondary)] ${className}`}
    >
      <span className={`font-mono text-[11px] font-semibold tracking-wide ${meta.tone}`}>
        {meta.text}
      </span>
      {details.map((item, idx) => (
        <span key={idx} className="inline-flex items-center gap-2">
          <span aria-hidden="true" className="text-[var(--uf-text-muted)]">
            ·
          </span>
          <span className="tabular-nums">{item}</span>
        </span>
      ))}
    </div>
  );
}
