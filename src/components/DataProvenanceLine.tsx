import type { DataSourceTag } from '../types/traffic.ts';

const LABELS: Record<DataSourceTag, { text: string; tone: string }> = {
  REAL_OSM_GEOMETRY: { text: 'REAL OSM GEOMETRY', tone: 'text-[#22C55E]' },
  REAL_CV_INFERENCE: { text: 'CAMERA · ONNX CV', tone: 'text-[#22D3EE]' },
  IMPORTED_DATASET: { text: 'IMPORTED DATASET', tone: 'text-[#22D3EE]' },
  CALIBRATED_MODEL: { text: 'CALIBRATED MODEL', tone: 'text-[#3B82F6]' },
  SHADOW_MODE: { text: 'SHADOW MODE — NO ACTUATION', tone: 'text-[#F59E0B]' },
  SIMULATED: { text: 'SIMULATED', tone: 'text-[#F59E0B]' },
  MANUAL: { text: 'MANUAL', tone: 'text-[#3B82F6]' },
  PREDICTED: { text: 'PREDICTED (SIM)', tone: 'text-[#F59E0B]' },
  SAMPLE_TEST_MODE: { text: 'TEST FIXTURE — NOT OPERATIONAL', tone: 'text-[#F59E0B]' },
  PERSISTED_DB: { text: 'CLOUD SQL POSTGRESQL', tone: 'text-[#22C55E]' },
  SYSTEM_TELEMETRY: { text: 'SYSTEM TELEMETRY', tone: 'text-[#22D3EE]' },
  UNCONFIGURED_FEED: { text: 'NOT CONNECTED — REQUIRES AUTH', tone: 'text-[#94A3B8]' },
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
      className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#94A3B8] ${className}`}
    >
      <span className={`font-mono text-[11px] font-semibold tracking-wide ${meta.tone}`}>
        {meta.text}
      </span>
      {details.map((item, idx) => (
        <span key={idx} className="inline-flex items-center gap-2">
          <span aria-hidden="true" className="text-[#64748B]">
            ·
          </span>
          <span className="tabular-nums">{item}</span>
        </span>
      ))}
    </div>
  );
}
