import { useState, type ChangeEvent } from 'react';
import type { User } from 'firebase/auth';
import {
  BarChart,
  Bar,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  FileSpreadsheet,
  GitCompare,
  Play,
  RotateCcw,
  Save,
  ShieldCheck,
  Sliders,
  Trash2,
  Upload,
} from 'lucide-react';
import { DataProvenanceLine } from '../components/DataProvenanceLine.tsx';
import {
  activateOrRollbackCalibrationApi,
  compareDigitalTwinDatasetApi,
  deletePersistedTrafficDataset,
  evaluateShadowModeApi,
  fetchSampleDigitalTwinCsv,
  persistCalibrationExperiment,
  persistShadowModeRecords,
  persistTrafficDataset,
  runDigitalTwinCalibrationApi,
  validateDigitalTwinDatasetApi,
} from '../services/api.ts';
import type {
  CalibrationExperimentDbRecord,
  CalibrationExperimentResult,
  DatasetFormat,
  DigitalTwinComparisonReport,
  ParsedTrafficDatasetResult,
  ShadowModeDbRecord,
  ShadowModeEvaluationResult,
  TrafficDatasetRecord,
} from '../digitalTwin/types.ts';
import type { BhopalNetworkGraph, SimulationSnapshot } from '../types/traffic.ts';

interface DigitalTwinPageProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  user: User | null;
  savedDatasets: TrafficDatasetRecord[];
  savedCalibrations: CalibrationExperimentDbRecord[];
  savedShadowRecords: ShadowModeDbRecord[];
  onRefreshDb: () => Promise<void>;
}

type TwinTab = 'import' | 'comparison' | 'calibration' | 'shadow';

export function DigitalTwinPage({
  snapshot,
  user,
  savedDatasets,
  savedCalibrations,
  savedShadowRecords,
  onRefreshDb,
}: DigitalTwinPageProps) {
  const [activeTab, setActiveTab] = useState<TwinTab>('import');
  const [datasetName, setDatasetName] = useState('Bhopal Arterial Traffic Observation');
  const [format, setFormat] = useState<DatasetFormat>('csv');
  const [sourceAttribution, setSourceAttribution] = useState('External Roadside CSV Upload');
  const [versionLabel, setVersionLabel] = useState('v1.0');
  const [rawContent, setRawContent] = useState('');

  const [parsedDataset, setParsedDataset] = useState<ParsedTrafficDatasetResult | null>(null);
  const [comparison, setComparison] = useState<DigitalTwinComparisonReport | null>(null);
  const [calibration, setCalibration] = useState<CalibrationExperimentResult | null>(null);
  const [shadowResult, setShadowResult] = useState<ShadowModeEvaluationResult | null>(null);

  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const clearAlerts = () => {
    setFeedback(null);
    setErrorMsg(null);
  };

  const handleLoadSample = async () => {
    clearAlerts();
    setBusy('sample');
    try {
      const sample = await fetchSampleDigitalTwinCsv();
      setDatasetName(sample.name);
      setFormat('csv');
      setSourceAttribution(sample.sourceAttribution);
      setVersionLabel(sample.versionLabel);
      setRawContent(sample.content);
      const validated = await validateDigitalTwinDatasetApi({
        name: sample.name,
        format: 'csv',
        content: sample.content,
        sourceAttribution: sample.sourceAttribution,
        versionLabel: sample.versionLabel,
      });
      setParsedDataset(validated);
      setFeedback(
        `Loaded sample test CSV (${validated.validationSummary.acceptedCount} valid rows, ${validated.validationSummary.uncalibratedCount} uncalibrated speed rows suppressed).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load sample CSV.');
    } finally {
      setBusy(null);
    }
  };

  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    clearAlerts();
    if (file.size > 512 * 1024) {
      setErrorMsg('Dataset file exceeds 512 KB limit.');
      return;
    }
    const lower = file.name.toLowerCase();
    const detectedFormat: DatasetFormat =
      lower.endsWith('.geojson') || lower.endsWith('.json') ? 'geojson' : 'csv';
    setFormat(detectedFormat);
    setDatasetName(file.name.replace(/\.(csv|geojson|json)$/i, ''));
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setRawContent(reader.result);
      }
    };
    reader.readAsText(file);
  };

  const handleValidate = async () => {
    clearAlerts();
    setBusy('validate');
    try {
      const res = await validateDigitalTwinDatasetApi({
        name: datasetName,
        format,
        content: rawContent,
        sourceAttribution,
        versionLabel,
      });
      setParsedDataset(res);
      setFeedback(
        `Validation complete: ${res.validationSummary.acceptedCount} accepted, ${res.validationSummary.rejectedCount} rejected, quality ${res.validationSummary.qualityScore}/100.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Dataset validation failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleCompare = async () => {
    clearAlerts();
    setBusy('compare');
    try {
      const res = await compareDigitalTwinDatasetApi({
        name: datasetName,
        format,
        content: rawContent,
        sourceAttribution,
        versionLabel,
      });
      setParsedDataset(res.dataset);
      setComparison(res.report);
      setActiveTab('comparison');
      setFeedback('Digital Twin comparison completed against active simulation state.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Comparison failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleRunCalibration = async () => {
    clearAlerts();
    setBusy('calibrate');
    try {
      const res = await runDigitalTwinCalibrationApi({
        name: `Calibration · ${datasetName}`,
        format,
        content: rawContent,
        sourceAttribution,
        versionLabel,
        seed: 202609,
        steps: 60,
      });
      setCalibration(res);
      setActiveTab('calibration');
      setFeedback(
        `Bounded calibration complete: queue MAE ${res.baselineMetrics.queueMae} -> ${res.calibratedMetrics.queueMae} (${res.safetyViolations} safety violations).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Calibration experiment failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleRunShadowMode = async () => {
    clearAlerts();
    setBusy('shadow');
    try {
      const res = await evaluateShadowModeApi({
        name: datasetName,
        format,
        content: rawContent,
        sourceAttribution,
        versionLabel,
      });
      setShadowResult(res);
      setActiveTab('shadow');
      setFeedback(
        `Shadow Mode evaluated ${res.totalEvaluated} observations (physical signal actuation strictly blocked).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Shadow Mode evaluation failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveDataset = async () => {
    if (!user) return;
    clearAlerts();
    setBusy('save-ds');
    try {
      await persistTrafficDataset({
        name: datasetName,
        format,
        content: rawContent,
        sourceAttribution,
        versionLabel,
      });
      await onRefreshDb();
      setFeedback('Validated dataset saved to Cloud SQL PostgreSQL.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to persist dataset.');
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteDataset = async (id: number) => {
    clearAlerts();
    setBusy(`del-${id}`);
    try {
      await deletePersistedTrafficDataset(id);
      setConfirmDeleteId(null);
      await onRefreshDb();
      setFeedback('Dataset deleted from Cloud SQL.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete dataset.');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveCalibration = async () => {
    if (!user || !calibration) return;
    clearAlerts();
    setBusy('save-cal');
    try {
      await persistCalibrationExperiment({
        name: calibration.name,
        configVersion: calibration.configVersion,
        baselineConfigVersion: calibration.baselineConfigVersion,
        baselineParameters: calibration.baselineParameters,
        calibratedParameters: calibration.calibratedParameters,
        baselineMetrics: calibration.baselineMetrics as unknown as Record<string, unknown>,
        calibratedMetrics: calibration.calibratedMetrics as unknown as Record<string, unknown>,
        driftDetected: calibration.driftDetected,
        safetyViolations: calibration.safetyViolations,
        activate: true,
        assessment: calibration.assessment,
      });
      await onRefreshDb();
      setFeedback(`Calibration ${calibration.configVersion} persisted and activated in Cloud SQL.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save calibration.');
    } finally {
      setBusy(null);
    }
  };

  const handleActivateOrRollback = async (id: number, rollback: boolean) => {
    clearAlerts();
    setBusy(`cal-${id}`);
    try {
      await activateOrRollbackCalibrationApi(id, rollback);
      await onRefreshDb();
      setFeedback(rollback ? 'Rolled back to selected calibration config.' : 'Activated calibration config.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to switch calibration config.');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveShadowRecords = async () => {
    if (!user || !shadowResult || shadowResult.recommendations.length === 0) return;
    clearAlerts();
    setBusy('save-shadow');
    try {
      await persistShadowModeRecords({
        records: shadowResult.recommendations.slice(0, 25),
      });
      await onRefreshDb();
      setFeedback('Shadow-mode recommendation records persisted to Cloud SQL PostgreSQL.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to persist shadow records.');
    } finally {
      setBusy(null);
    }
  };

  const comparisonChartData =
    comparison?.byIntersection.map((row) => ({
      name: row.intersectionName.split(' ')[0],
      ObservedQueue: row.observedQueueMean,
      SimulatedQueue: row.simulatedQueue,
      ObservedDensity: row.observedDensityMean,
      SimulatedDensity: row.simulatedDensity,
    })) ?? [];

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-800 pb-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-50">
            Digital Twin Validation &amp; External Data Integration
          </h2>
          <DataProvenanceLine
            source="IMPORTED_DATASET"
            details={[
              `Live Municipal Feed: UNCONFIGURED_LIVE_FEED`,
              `Active Sim Tick: ${snapshot?.tick ?? 0}`,
              `Shadow Control: Non-Actuating Only`,
            ]}
            className="mt-1"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-[#111827] border border-slate-800 rounded-lg">
          {(
            [
              { id: 'import', label: 'Data Ingestion', icon: FileSpreadsheet },
              { id: 'comparison', label: 'Twin Comparison & Drift', icon: GitCompare },
              { id: 'calibration', label: 'Bounded Calibration', icon: Sliders },
              { id: 'shadow', label: 'Shadow Mode', icon: ShieldCheck },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Provenance & Safety Boundary Notice */}
      <div className="rounded-lg bg-[#111827] border border-slate-800 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
        <div className="text-slate-300 space-y-1">
          <div className="font-medium text-slate-100">
            Provenance &amp; Safety Isolation Boundary
          </div>
          <p className="text-slate-400">
            Imported CSV/GeoJSON records carry <span className="font-mono text-teal-300">IMPORTED_DATASET</span> provenance;
            engine outputs carry <span className="font-mono text-sky-300">SIMULATED</span>. Uncalibrated speed values are
            automatically suppressed. Shadow mode never controls physical street signals.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleLoadSample()}
          disabled={busy !== null}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0"
        >
          <Upload className="w-3.5 h-3.5" />
          <span>{busy === 'sample' ? 'Loading...' : 'Load Sample Bhopal CSV'}</span>
        </button>
      </div>

      {feedback && (
        <div className="rounded-md border border-emerald-800/70 bg-emerald-950/30 px-4 py-2.5 text-xs text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{feedback}</span>
        </div>
      )}
      {errorMsg && (
        <div className="rounded-md border border-red-800/70 bg-red-950/30 px-4 py-2.5 text-xs text-red-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* TAB 1: DATASET INGESTION & QUALITY OVERVIEW */}
      {activeTab === 'import' && (
        <div className="space-y-6">
          <section className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  Import Validated CSV / GeoJSON Traffic Dataset
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Maps records to Bhopal&apos;s 14 intersections &amp; 20 segments, rejects invalid coordinates, and blocks duplicates.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-xs text-slate-200 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>Choose File (.csv / .geojson)</span>
                <input
                  type="file"
                  accept=".csv,.geojson,.json"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Dataset Name</label>
                <input
                  value={datasetName}
                  onChange={(e) => setDatasetName(e.target.value)}
                  className="w-full px-3 py-2 rounded-md bg-[#0B1120] border border-slate-700 text-slate-100"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Format</label>
                <select
                  value={format}
                  onChange={(e) => setFormat(e.target.value as DatasetFormat)}
                  className="w-full px-3 py-2 rounded-md bg-[#0B1120] border border-slate-700 text-slate-100"
                >
                  <option value="csv">CSV</option>
                  <option value="geojson">GeoJSON FeatureCollection</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Source Attribution</label>
                <input
                  value={sourceAttribution}
                  onChange={(e) => setSourceAttribution(e.target.value)}
                  className="w-full px-3 py-2 rounded-md bg-[#0B1120] border border-slate-700 text-slate-100"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Dataset Version</label>
                <input
                  value={versionLabel}
                  onChange={(e) => setVersionLabel(e.target.value)}
                  className="w-full px-3 py-2 rounded-md bg-[#0B1120] border border-slate-700 text-slate-100"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Dataset Content (CSV or GeoJSON)
              </label>
              <textarea
                rows={7}
                value={rawContent}
                onChange={(e) => setRawContent(e.target.value)}
                placeholder="Paste CSV rows or GeoJSON FeatureCollection, or click 'Load Sample Bhopal CSV' above."
                className="w-full px-3 py-2 rounded-md bg-[#0B1120] border border-slate-700 text-xs font-mono text-slate-200"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => void handleValidate()}
                disabled={busy !== null || rawContent.trim().length < 10}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-xs font-medium text-slate-100 disabled:opacity-50"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Validate Preview</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCompare()}
                disabled={busy !== null || rawContent.trim().length < 10}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white disabled:opacity-50"
              >
                <GitCompare className="w-3.5 h-3.5" />
                <span>Compare with Digital Twin</span>
              </button>
              <button
                type="button"
                onClick={() => void handleRunCalibration()}
                disabled={busy !== null || rawContent.trim().length < 10}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-indigo-700/70 bg-indigo-950/40 hover:bg-indigo-950/70 text-xs font-medium text-indigo-200 disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Run Bounded Calibration</span>
              </button>
              <button
                type="button"
                onClick={() => void handleRunShadowMode()}
                disabled={busy !== null || rawContent.trim().length < 10}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-amber-700/70 bg-amber-950/30 hover:bg-amber-950/60 text-xs font-medium text-amber-200 disabled:opacity-50"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Evaluate Shadow Mode</span>
              </button>
              {user && (
                <button
                  type="button"
                  onClick={() => void handleSaveDataset()}
                  disabled={busy !== null || rawContent.trim().length < 10}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-emerald-700/70 bg-emerald-950/40 hover:bg-emerald-950/70 text-xs font-medium text-emerald-200 disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save Dataset to Cloud SQL</span>
                </button>
              )}
            </div>
          </section>

          {parsedDataset && (
            <section className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-100">
                  Data Quality &amp; Validation Summary
                </h3>
                <span className="text-xs font-mono tabular-nums text-slate-400">
                  {parsedDataset.sourceAttribution} · {parsedDataset.versionLabel}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                  <div className="text-slate-400">Accepted</div>
                  <div className="mt-1 text-lg font-mono tabular-nums text-emerald-400">
                    {parsedDataset.validationSummary.acceptedCount}
                  </div>
                </div>
                <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                  <div className="text-slate-400">Rejected</div>
                  <div className="mt-1 text-lg font-mono tabular-nums text-red-400">
                    {parsedDataset.validationSummary.rejectedCount}
                  </div>
                </div>
                <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                  <div className="text-slate-400">Duplicates</div>
                  <div className="mt-1 text-lg font-mono tabular-nums text-amber-400">
                    {parsedDataset.validationSummary.duplicateCount}
                  </div>
                </div>
                <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                  <div className="text-slate-400">Uncalibrated Speed</div>
                  <div className="mt-1 text-lg font-mono tabular-nums text-slate-200">
                    {parsedDataset.validationSummary.uncalibratedCount}
                  </div>
                </div>
                <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                  <div className="text-slate-400">Quality Score</div>
                  <div className="mt-1 text-lg font-mono tabular-nums text-blue-400">
                    {parsedDataset.validationSummary.qualityScore}/100
                  </div>
                </div>
              </div>

              {parsedDataset.validationSummary.warnings.length > 0 && (
                <div className="text-xs text-amber-300 space-y-1">
                  {parsedDataset.validationSummary.warnings.map((w, i) => (
                    <div key={i}>Warning: {w}</div>
                  ))}
                </div>
              )}

              {parsedDataset.validationSummary.errors.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-2 pr-3">Row</th>
                        <th className="py-2 pr-3">Code</th>
                        <th className="py-2 pr-3">Field</th>
                        <th className="py-2">Validation Error</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {parsedDataset.validationSummary.errors.slice(0, 10).map((err, idx) => (
                        <tr key={idx}>
                          <td className="py-2 pr-3 font-mono tabular-nums text-slate-300">
                            {err.rowIndex}
                          </td>
                          <td className="py-2 pr-3 font-mono text-red-400">{err.code}</td>
                          <td className="py-2 pr-3 font-mono text-slate-300">{err.field}</td>
                          <td className="py-2 text-slate-300">{err.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {parsedDataset.previewRows.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-2 pr-3">Intersection</th>
                        <th className="py-2 pr-3">Dir</th>
                        <th className="py-2 pr-3 text-right">Count</th>
                        <th className="py-2 pr-3 text-right">Density</th>
                        <th className="py-2 pr-3 text-right">Queue</th>
                        <th className="py-2 pr-3 text-right">Speed</th>
                        <th className="py-2">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {parsedDataset.previewRows.slice(0, 8).map((r) => (
                        <tr key={r.recordKey}>
                          <td className="py-2 pr-3 text-slate-200">{r.intersectionName}</td>
                          <td className="py-2 pr-3 font-mono text-slate-300">{r.approach}</td>
                          <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-200">
                            {r.vehicleCount}
                          </td>
                          <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-200">
                            {r.densityVehPerKm} veh/km
                          </td>
                          <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-200">
                            {r.queueEstimate}
                          </td>
                          <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-300">
                            {r.avgSpeedKmh !== null ? `${r.avgSpeedKmh} km/h` : 'Suppressed (Uncalibrated)'}
                          </td>
                          <td className="py-2 font-mono tabular-nums text-slate-400">
                            {new Date(r.observedAtIso).toLocaleTimeString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {/* Cloud SQL Saved Datasets */}
          <section className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Database className="w-4 h-4 text-slate-400" />
                <span>Saved Validation Datasets (Cloud SQL PostgreSQL)</span>
              </h3>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                {savedDatasets.length} saved
              </span>
            </div>
            {!user ? (
              <p className="text-xs text-slate-400">
                Sign in with Google to save and manage versioned validation datasets in PostgreSQL.
              </p>
            ) : savedDatasets.length === 0 ? (
              <p className="text-xs text-slate-400">No datasets persisted yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2 pr-3">Name</th>
                      <th className="py-2 pr-3">Format</th>
                      <th className="py-2 pr-3 text-right">Records</th>
                      <th className="py-2 pr-3 text-right">Quality</th>
                      <th className="py-2 pr-3">Version</th>
                      <th className="py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {savedDatasets.map((ds) => (
                      <tr key={ds.id}>
                        <td className="py-2 pr-3 text-slate-200">{ds.name}</td>
                        <td className="py-2 pr-3 font-mono uppercase text-slate-300">{ds.format}</td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-200">
                          {ds.recordCount}
                        </td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums text-emerald-400">
                          {ds.qualityScore}/100
                        </td>
                        <td className="py-2 pr-3 font-mono text-slate-400">{ds.versionLabel}</td>
                        <td className="py-2 text-right whitespace-nowrap">
                          {confirmDeleteId === ds.id ? (
                            <span className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() => void handleDeleteDataset(ds.id)}
                                className="px-2 py-1 rounded border border-red-800/70 bg-red-950/50 hover:bg-red-900/50 text-red-200 text-[11px] disabled:opacity-50"
                              >
                                {busy === `del-${ds.id}` ? 'Deleting...' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-1 rounded border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-slate-300 text-[11px]"
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() => setConfirmDeleteId(ds.id)}
                              className="p-1.5 text-slate-400 hover:text-red-400 disabled:opacity-50"
                              title="Delete dataset"
                              aria-label={`Delete dataset ${ds.name}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: OBSERVED VS SIMULATED COMPARISON & DRIFT */}
      {activeTab === 'comparison' && (
        <div className="space-y-6">
          {!comparison ? (
            <div className="rounded-lg bg-[#111827] border border-slate-800 p-6 text-xs text-slate-400">
              Load or paste a dataset in Data Ingestion and click &ldquo;Compare with Digital Twin&rdquo; to inspect intersection, corridor, and prediction-drift metrics.
            </div>
          ) : (
            <>
              <section className="grid grid-cols-1 sm:grid-cols-4 gap-4 text-xs">
                <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
                  <div className="text-slate-400">Queue MAE / RMSE</div>
                  <div className="mt-1 text-lg font-mono tabular-nums text-slate-100">
                    {comparison.overallMetrics.queueMetrics.mae ?? '—'} /{' '}
                    {comparison.overallMetrics.queueMetrics.rmse ?? '—'}
                  </div>
                  <div className="mt-1 text-slate-500">
                    Bias: {comparison.overallMetrics.queueMetrics.bias ?? '—'}
                  </div>
                </div>
                <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
                  <div className="text-slate-400">Density MAE</div>
                  <div className="mt-1 text-lg font-mono tabular-nums text-slate-100">
                    {comparison.overallMetrics.densityMae ?? '—'} veh/km
                  </div>
                  <div className="mt-1 text-slate-500">
                    Count MAE: {comparison.overallMetrics.vehicleCountMae ?? '—'}
                  </div>
                </div>
                <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
                  <div className="text-slate-400">Calibrated Speed MAE</div>
                  <div className="mt-1 text-lg font-mono tabular-nums text-slate-100">
                    {comparison.overallMetrics.calibratedSpeedMaeKmh !== null
                      ? `${comparison.overallMetrics.calibratedSpeedMaeKmh} km/h`
                      : 'Unavailable'}
                  </div>
                  <div className="mt-1 text-slate-500">
                    Excluded uncalibrated: {comparison.overallMetrics.uncalibratedObservationsExcludedFromSpeed}
                  </div>
                </div>
                <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
                  <div className="text-slate-400">Model Drift Indicator</div>
                  <div
                    className={`mt-1 text-lg font-mono uppercase ${
                      comparison.driftIndicator.driftStatus === 'drift_detected'
                        ? 'text-red-400'
                        : comparison.driftIndicator.driftStatus === 'watch'
                          ? 'text-amber-400'
                          : 'text-emerald-400'
                    }`}
                  >
                    {comparison.driftIndicator.driftStatus.replace('_', ' ')}
                  </div>
                  <div className="mt-1 text-slate-500 truncate" title={comparison.driftIndicator.summary}>
                    {comparison.driftIndicator.summary}
                  </div>
                </div>
              </section>

              <section className="min-w-0 rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3">
                <h3 className="text-sm font-semibold text-slate-100">
                  Observed (Imported) vs. Simulated Queue Length by Intersection
                </h3>
                <div className="h-64 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={comparisonChartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="name" stroke="#94a3b8" fontSize={11} />
                      <YAxis stroke="#94a3b8" fontSize={11} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0f172a',
                          borderColor: '#334155',
                          fontSize: '12px',
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: '12px' }} />
                      <Bar dataKey="ObservedQueue" name="Observed Queue (Imported)" fill="#14b8a6" />
                      <Bar dataKey="SimulatedQueue" name="Simulated Queue (Twin)" fill="#3b82f6" />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </section>

              <section className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3">
                <h3 className="text-sm font-semibold text-slate-100">
                  Intersection-Level Digital Twin Accuracy
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-2 pr-3">Intersection</th>
                        <th className="py-2 pr-3 text-right">Obs / Sim Queue</th>
                        <th className="py-2 pr-3 text-right">Obs / Sim Density</th>
                        <th className="py-2 pr-3 text-right">Obs / Sim Speed</th>
                        <th className="py-2 text-right">Queue MAE / RMSE</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {comparison.byIntersection.map((row) => (
                        <tr key={row.intersectionId}>
                          <td className="py-2 pr-3 text-slate-200">{row.intersectionName}</td>
                          <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-200">
                            {row.observedQueueMean} / {row.simulatedQueue}
                          </td>
                          <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-200">
                            {row.observedDensityMean} / {row.simulatedDensity}
                          </td>
                          <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-300">
                            {row.observedSpeedMeanKmh !== null ? `${row.observedSpeedMeanKmh}` : 'N/A'} /{' '}
                            {row.simulatedSpeedKmh} km/h
                          </td>
                          <td className="py-2 text-right font-mono tabular-nums text-blue-300">
                            {row.maeQueue} / {row.rmseQueue}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3">
                <h3 className="text-sm font-semibold text-slate-100">
                  Corridor-Level Validation &amp; Multi-Horizon Prediction Accuracy
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-2 pr-3">Corridor</th>
                        <th className="py-2 pr-3 text-right">Samples</th>
                        <th className="py-2 pr-3 text-right">Obs / Sim Mean Density</th>
                        <th className="py-2 pr-3 text-right">Obs / Sim Travel Time</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {comparison.byCorridor.map((c) => (
                        <tr key={c.corridorId}>
                          <td className="py-2 pr-3 text-slate-200">{c.corridorName}</td>
                          <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-300">
                            {c.sampleCount}
                          </td>
                          <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-200">
                            {c.observedMeanDensity} / {c.simulatedMeanDensity} veh/km
                          </td>
                          <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-200">
                            {c.observedEstimatedTravelSec !== null ? `${c.observedEstimatedTravelSec}s` : 'N/A'} /{' '}
                            {c.simulatedTravelSec}s
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="pt-3 border-t border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  {comparison.horizonValidation.map((h) => (
                    <div key={h.horizonSec} className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                      <div className="flex justify-between text-slate-400">
                        <span>Horizon {h.horizonSec}s</span>
                        <span className="uppercase font-mono text-slate-300">
                          conf: {h.confidenceLabel}
                        </span>
                      </div>
                      <div className="mt-1 font-mono tabular-nums text-slate-200">
                        MAE {h.metrics.mae ?? '—'} · RMSE {h.metrics.rmse ?? '—'} · Bias{' '}
                        {h.metrics.bias ?? '—'}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      )}

      {/* TAB 3: BOUNDED CALIBRATION */}
      {activeTab === 'calibration' && (
        <div className="space-y-6">
          {calibration ? (
            <section className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">{calibration.name}</h3>
                  <p className="text-xs text-slate-400 mt-0.5">{calibration.assessment}</p>
                </div>
                {user && (
                  <button
                    type="button"
                    onClick={() => void handleSaveCalibration()}
                    disabled={busy !== null}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Save &amp; Activate in Cloud SQL</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                  <div className="text-slate-400">Baseline vs Calibrated Queue MAE</div>
                  <div className="mt-1 font-mono tabular-nums text-base text-slate-100">
                    {calibration.baselineMetrics.queueMae} &rarr;{' '}
                    <span className="text-emerald-400">{calibration.calibratedMetrics.queueMae}</span>
                  </div>
                </div>
                <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                  <div className="text-slate-400">Demand / BPR Scale Factors</div>
                  <div className="mt-1 font-mono tabular-nums text-base text-slate-100">
                    {calibration.calibratedParameters.demandScaleFactor}x ·{' '}
                    {calibration.calibratedParameters.bprCongestionScale}x
                  </div>
                </div>
                <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                  <div className="text-slate-400">Signal Safety Verification</div>
                  <div className="mt-1 font-mono text-base text-emerald-400">
                    {calibration.safetyViolations} violations (15s–55s intact)
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2 pr-3">Candidate</th>
                      <th className="py-2 pr-3 text-right">Demand / Queue</th>
                      <th className="py-2 pr-3 text-right">Queue MAE</th>
                      <th className="py-2 pr-3 text-right">Density MAE</th>
                      <th className="py-2 pr-3 text-right">Delta</th>
                      <th className="py-2 text-right">Safety Viol</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {calibration.candidates.map((c) => (
                      <tr key={c.candidateId}>
                        <td className="py-2 pr-3 text-slate-200">{c.label}</td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-300">
                          {c.parameters.demandScaleFactor}x / {c.parameters.queueSensitivity}x
                        </td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-100">
                          {c.metrics.queueMae}
                        </td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-300">
                          {c.metrics.densityMae}
                        </td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums text-blue-300">
                          {c.improvementOverBaselinePct > 0 ? '+' : ''}
                          {c.improvementOverBaselinePct}%
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums text-emerald-400">
                          {c.metrics.safetyViolations}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : (
            <div className="rounded-lg bg-[#111827] border border-slate-800 p-6 text-xs text-slate-400">
              Click &ldquo;Run Bounded Calibration&rdquo; in Data Ingestion to compare baseline vs calibrated simulation configurations.
            </div>
          )}

          {/* Calibration History & Rollback */}
          <section className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3">
            <h3 className="text-sm font-semibold text-slate-100">
              Calibration Configuration History &amp; Rollback (Cloud SQL)
            </h3>
            {savedCalibrations.length === 0 ? (
              <p className="text-xs text-slate-400">No saved calibration experiments yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2 pr-3">Name</th>
                      <th className="py-2 pr-3">Version</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {savedCalibrations.map((cal) => (
                      <tr key={cal.id}>
                        <td className="py-2 pr-3 text-slate-200">{cal.name}</td>
                        <td className="py-2 pr-3 font-mono text-slate-300">{cal.configVersion}</td>
                        <td className="py-2 pr-3 font-mono">
                          {cal.isActive ? (
                            <span className="text-emerald-400">Active</span>
                          ) : (
                            <span className="text-slate-400">Standby</span>
                          )}
                        </td>
                        <td className="py-2 text-right space-x-2">
                          {!cal.isActive && (
                            <button
                              type="button"
                              onClick={() => void handleActivateOrRollback(cal.id, true)}
                              disabled={busy !== null}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-slate-200"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Rollback / Activate</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 4: SHADOW MODE */}
      {activeTab === 'shadow' && (
        <div className="space-y-6">
          {shadowResult ? (
            <section className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    Non-Actuating Shadow Mode Evaluation ({shadowResult.datasetName})
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Physical street control: BLOCKED · Live municipal feed: {shadowResult.liveMunicipalFeedStatus} · Agreement rate:{' '}
                    <span className="font-mono tabular-nums text-emerald-400">
                      {shadowResult.agreementRatePct}%
                    </span>
                  </p>
                </div>
                {user && (
                  <button
                    type="button"
                    onClick={() => void handleSaveShadowRecords()}
                    disabled={busy !== null}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Persist Shadow Log</span>
                  </button>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2 pr-3">Intersection</th>
                      <th className="py-2 pr-3">Recommended Action (Shadow)</th>
                      <th className="py-2 pr-3 text-right">Obs / Sim Queue</th>
                      <th className="py-2 pr-3 text-right">Confidence</th>
                      <th className="py-2">Expected Outcome</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {shadowResult.recommendations.slice(0, 15).map((rec, idx) => (
                      <tr key={idx}>
                        <td className="py-2 pr-3 text-slate-200">{rec.intersectionName}</td>
                        <td className="py-2 pr-3 text-amber-300">{rec.recommendedAction}</td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-200">
                          {rec.observedQueueEstimate} / {rec.simulatedQueueEstimate}
                        </td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-300">
                          {Math.round(rec.confidence * 100)}%
                        </td>
                        <td className="py-2 text-slate-400">{rec.expectedOutcome}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : (
            <div className="rounded-lg bg-[#111827] border border-slate-800 p-6 text-xs text-slate-400">
              Click &ldquo;Evaluate Shadow Mode&rdquo; in Data Ingestion to generate non-actuating recommendations from external observations.
            </div>
          )}

          {savedShadowRecords.length > 0 && (
            <section className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-100">
                Persisted Shadow Mode Activity Log ({savedShadowRecords.length})
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2 pr-3">Intersection</th>
                      <th className="py-2 pr-3">Action</th>
                      <th className="py-2 pr-3 text-right">Conf</th>
                      <th className="py-2">Observed At</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {savedShadowRecords.slice(0, 12).map((row) => (
                      <tr key={row.id}>
                        <td className="py-2 pr-3 font-mono text-slate-200">{row.intersectionId}</td>
                        <td className="py-2 pr-3 text-slate-300">{row.recommendedAction}</td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-300">
                          {Math.round(row.confidence * 100)}%
                        </td>
                        <td className="py-2 font-mono tabular-nums text-slate-400">
                          {new Date(row.observedAtIso).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
