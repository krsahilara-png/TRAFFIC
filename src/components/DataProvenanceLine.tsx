import type { DataSourceTag } from '../types/traffic.ts';

const LABELS: Record<DataSourceTag, { text: string; tone: string }> = {
  REAL_OSM_GEOMETRY: { text: 'Real OSM Geometry', tone: 'text-emerald-400' },
  REAL_CV_INFERENCE: { text: 'Real CV Model Inference (ONNX YOLOv8n)', tone: 'text-cyan-400' },
  IMPORTED_DATASET: { text: 'Imported External Dataset', tone: 'text-teal-400' },
  CALIBRATED_MODEL: { text: 'Bounded Calibrated Model', tone: 'text-indigo-400' },
  SHADOW_MODE: { text: 'Shadow Mode (Non-Actuating)', tone: 'text-amber-300' },
  SIMULATED: { text: 'Simulated Traffic Engine', tone: 'text-sky-400' },
  MANUAL: { text: 'Manual Operator Control', tone: 'text-violet-400' },
  PREDICTED: { text: 'Predicted Model Output', tone: 'text-amber-400' },
  SAMPLE_TEST_MODE: { text: 'Test Mode / No Live Hardware', tone: 'text-amber-300' },
  PERSISTED_DB: { text: 'Persisted PostgreSQL', tone: 'text-emerald-400' },
  SYSTEM_TELEMETRY: { text: 'Measured System Telemetry', tone: 'text-sky-400' },
  UNCONFIGURED_FEED: { text: 'External Feed Unconfigured', tone: 'text-slate-400' },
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
      className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 ${className}`}
    >
      <span className={`font-medium ${meta.tone}`}>{meta.text}</span>
      {details.map((item, idx) => (
        <span key={idx} className="inline-flex items-center gap-2">
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span className="tabular-nums">{item}</span>
        </span>
      ))}
    </div>
  );
}
