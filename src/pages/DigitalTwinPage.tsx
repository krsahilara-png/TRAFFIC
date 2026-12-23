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
  CheckCircle2,
  Database,
  FileSpreadsheet,
  GitCompare,
  Pause,
  Play,
  RotateCcw,
  Save,
  ShieldCheck,
  SkipForward,
  Sliders,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  BUTTON_GHOST,
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  CHART_THEME,
  ConfirmDialog,
  DataTableContainer,
  EmptyState,
  INPUT_CLS,
  NoticeBanner,
  OperatorSummaryBar,
  PageHeader,
  ProvenanceChip,
  SectionCard,
  SegmentedTabs,
  SELECT_CLS,
  StatusBadge,
  TABLE_HEAD_CLS,
  TABLE_TD_CLS,
  TABLE_TH_CLS,
  TABLE_TR_CLS,
} from '../components/ui/ControlRoomPrimitives.tsx';
import { TwinScenarioLab } from '../components/intelligence/TwinScenarioLab.tsx';
import { StrategyComparisonPanel } from '../components/intelligence/StrategyComparisonPanel.tsx';
import { useToast } from '../components/ui/ToastProvider.tsx';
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
  updateSimulationControl,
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
  onSnapshotUpdate?: (snap: SimulationSnapshot) => void;
  user: User | null;
  savedDatasets: TrafficDatasetRecord[];
  savedCalibrations: CalibrationExperimentDbRecord[];
  savedShadowRecords: ShadowModeDbRecord[];
  onRefreshDb: () => Promise<void>;
}

type TwinTab = 'import' | 'comparison' | 'calibration' | 'shadow' | 'scenarios';

export function DigitalTwinPage({
  network,
  snapshot,
  onSnapshotUpdate,
  user,
  savedDatasets,
  savedCalibrations,
  savedShadowRecords,
  onRefreshDb,
}: DigitalTwinPageProps) {
  const { pushToast } = useToast();
  const [activeTab, setActiveTab] = useState<TwinTab>('import');
  const [scenarioView, setScenarioView] = useState<'scenarios' | 'strategies'>('scenarios');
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

  const handlePlayback = async (payload: Parameters<typeof updateSimulationControl>[0], label: string) => {
    setBusy('playback');
    try {
      const updated = await updateSimulationControl(payload);
      onSnapshotUpdate?.(updated);
      pushToast({ tone: 'success', title: label, detail: `Twin tick #${updated.tick}` });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Playback control failed',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(null);
    }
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
      const msg = `Loaded sample test CSV (${validated.validationSummary.acceptedCount} valid rows, ${validated.validationSummary.uncalibratedCount} uncalibrated speed rows suppressed).`;
      setFeedback(msg);
      pushToast({ tone: 'success', title: 'Sample CSV loaded & validated' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load sample CSV.';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Load failed', detail: msg });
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
      pushToast({ tone: 'success', title: 'Dataset validated' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Dataset validation failed.';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Validation failed', detail: msg });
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
      pushToast({ tone: 'success', title: 'Digital Twin comparison ready' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Comparison failed.';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Comparison failed', detail: msg });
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
      pushToast({ tone: 'success', title: 'Bounded calibration finished' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Calibration experiment failed.';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Calibration failed', detail: msg });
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
      pushToast({ tone: 'success', title: 'Shadow Mode evaluated' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Shadow Mode evaluation failed.';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Shadow Mode failed', detail: msg });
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
      pushToast({ tone: 'success', title: 'Dataset saved to Cloud SQL' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to persist dataset.';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Save failed', detail: msg });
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
      pushToast({ tone: 'info', title: 'Dataset deleted' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to delete dataset.';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Delete failed', detail: msg });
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
      pushToast({ tone: 'success', title: 'Calibration activated in Cloud SQL' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save calibration.';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Save failed', detail: msg });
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
      const msg = rollback
        ? 'Rolled back to selected calibration config.'
        : 'Activated calibration config.';
      setFeedback(msg);
      pushToast({ tone: 'success', title: msg });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to switch calibration config.';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Action failed', detail: msg });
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
      pushToast({ tone: 'success', title: 'Shadow log saved' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to persist shadow records.';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Save failed', detail: msg });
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

  const activeConfirmDataset =
    confirmDeleteId !== null ? savedDatasets.find((d) => d.id === confirmDeleteId) ?? null : null;

  return (
    <div className="space-y-5">
      <PageHeader
        meta={
          <>
            <span>Bhopal Practice Environment</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">Step #{snapshot?.tick ?? 0}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{savedDatasets.length} Saved Files</span>
          </>
        }
        title="Traffic Scenario Simulator"
        description={`Upload traffic count files to compare against the Bhopal simulation. Results are practice/imported data only — live municipal feeds are not connected.`}
        badges={
          <>
            <ProvenanceChip kind="SIMULATED" labelOverride="Practice Data" />
            <ProvenanceChip kind="SHADOW" labelOverride="Safe Mode" />
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {onSnapshotUpdate && snapshot && (
              <>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    void handlePlayback(
                      { running: !snapshot.running },
                      snapshot.running ? 'Simulator paused' : 'Simulator resumed',
                    )
                  }
                  className={BUTTON_SECONDARY}
                >
                  {snapshot.running ? (
                    <Pause className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
                  ) : (
                    <Play className="w-3.5 h-3.5 text-[var(--uf-good-fg)]" />
                  )}
                  <span>{snapshot.running ? 'Pause' : 'Play'}</span>
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handlePlayback({ action: 'step' }, 'Stepped +1s')}
                  className={BUTTON_SECONDARY}
                >
                  <SkipForward className="w-3.5 h-3.5" />
                  <span>Step +1s</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => void handleLoadSample()}
              disabled={busy !== null}
              className={BUTTON_PRIMARY}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{busy === 'sample' ? 'Loading...' : 'Load Sample File'}</span>
            </button>
          </div>
        }
      />

      <OperatorSummaryBar
        tone="neutral"
        happening={
          parsedDataset
            ? `Loaded "${parsedDataset.name}" (${parsedDataset.validationSummary.acceptedCount} valid rows) against the Bhopal simulator.`
            : 'No traffic file loaded yet. Simulator is running on practice traffic.'
        }
        where="All 14 Bhopal junctions are shown below with their current simulated queue and traffic level."
        nextStep={
          parsedDataset
            ? 'Click "Compare with Simulation" or open "Test Scenarios" to see what-if results.'
            : 'Click "Load Sample File" above or upload a CSV/GeoJSON traffic count file.'
        }
      />

      {/* Interactive Digital Twin Network State Matrix */}
      <SectionCard
        title="Bhopal Junctions Overview (14 Locations)"
        subtitle="Current simulated queue vs. uploaded file count across monitored junctions"
        right={
          <SegmentedTabs<TwinTab>
            ariaLabel="Simulator sections"
            value={activeTab}
            onChange={setActiveTab}
            items={[
              { id: 'import', label: 'Import Data', icon: <FileSpreadsheet className="w-3.5 h-3.5" /> },
              { id: 'comparison', label: 'Compare with Simulation', icon: <GitCompare className="w-3.5 h-3.5" /> },
              { id: 'calibration', label: 'Auto-Adjust Settings', icon: <Sliders className="w-3.5 h-3.5" /> },
              { id: 'shadow', label: 'Safe Mode Test', icon: <ShieldCheck className="w-3.5 h-3.5" /> },
              { id: 'scenarios', label: 'Test Scenarios', icon: <GitCompare className="w-3.5 h-3.5" /> },
            ]}
          />
        }
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-[11px]">
          {network.intersections.map((node) => {
            const sig = snapshot?.signals[node.id];
            const simQ = sig ? sig.queueByAxis.NS + sig.queueByAxis.EW : 0;
            const occ = Math.round(sig?.occupancyPct ?? 0);
            const matchedObs = comparison?.byIntersection.find(
              (r) => r.intersectionId === node.id,
            );
            return (
              <div
                key={node.id}
                className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2.5 space-y-1"
              >
                <div className="font-medium text-[var(--uf-text-primary)] truncate" title={node.name}>
                  {node.name}
                </div>
                <div className="font-mono flex items-center justify-between text-[var(--uf-text-secondary)]">
                  <span>Sim: {simQ}</span>
                  <span
                    className={
                      occ >= 75
                        ? 'text-[var(--uf-error-fg)]'
                        : occ >= 50
                          ? 'text-[var(--uf-warning-fg)]'
                          : 'text-[var(--uf-good-fg)]'
                    }
                  >
                    {occ}%
                  </span>
                </div>
                <div className="font-mono text-[10px] text-[var(--uf-accent-bright)] truncate">
                  {matchedObs
                    ? `File: ${matchedObs.observedQueueMean} (Avg err ${matchedObs.maeQueue})`
                    : 'No file loaded'}
                </div>
              </div>
            );
          })}
        </div>
      </SectionCard>

      {feedback && <NoticeBanner tone="success">{feedback}</NoticeBanner>}
      {errorMsg && <NoticeBanner tone="error">{errorMsg}</NoticeBanner>}

      {/* TAB 1: DATASET INGESTION */}
      {activeTab === 'import' && (
        <div className="space-y-5">
          <SectionCard
            title="Import Validated CSV / GeoJSON Traffic Dataset"
            subtitle="Maps records to Bhopal's 14 intersections & 20 segments, suppresses uncalibrated speeds, and rejects invalid coordinates."
            right={
              <label className={BUTTON_SECONDARY + ' cursor-pointer'}>
                <Upload className="w-3.5 h-3.5" />
                <span>Choose File (.csv / .geojson)</span>
                <input
                  type="file"
                  accept=".csv,.geojson,.json"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </label>
            }
          >
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="block text-[var(--uf-text-secondary)] mb-1">Dataset Name</label>
                <input
                  value={datasetName}
                  onChange={(e) => setDatasetName(e.target.value)}
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className="block text-[var(--uf-text-secondary)] mb-1">Format</label>
                <select
                  value={format}
                  onChange={(e) => setFormat(e.target.value as DatasetFormat)}
                  className={SELECT_CLS}
                >
                  <option value="csv">CSV</option>
                  <option value="geojson">GeoJSON FeatureCollection</option>
                </select>
              </div>
              <div>
                <label className="block text-[var(--uf-text-secondary)] mb-1">Source Attribution</label>
                <input
                  value={sourceAttribution}
                  onChange={(e) => setSourceAttribution(e.target.value)}
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className="block text-[var(--uf-text-secondary)] mb-1">Dataset Version</label>
                <input
                  value={versionLabel}
                  onChange={(e) => setVersionLabel(e.target.value)}
                  className={`${INPUT_CLS} font-mono`}
                />
              </div>
            </div>

            <div>
              <label className="block text-xs text-[var(--uf-text-secondary)] mb-1">
                Dataset Content (CSV or GeoJSON)
              </label>
              <textarea
                rows={7}
                value={rawContent}
                onChange={(e) => setRawContent(e.target.value)}
                placeholder="Paste CSV rows or GeoJSON FeatureCollection, or click 'Load Sample Bhopal CSV' above."
                className={`${INPUT_CLS} font-mono`}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => void handleValidate()}
                disabled={busy !== null || rawContent.trim().length < 10}
                className={BUTTON_SECONDARY}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Validate Preview</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCompare()}
                disabled={busy !== null || rawContent.trim().length < 10}
                className={BUTTON_PRIMARY}
              >
                <GitCompare className="w-3.5 h-3.5" />
                <span>Compare with Digital Twin</span>
              </button>
              <button
                type="button"
                onClick={() => void handleRunCalibration()}
                disabled={busy !== null || rawContent.trim().length < 10}
                className={BUTTON_SECONDARY}
              >
                <Play className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
                <span>Run Bounded Calibration</span>
              </button>
              <button
                type="button"
                onClick={() => void handleRunShadowMode()}
                disabled={busy !== null || rawContent.trim().length < 10}
                className={BUTTON_SECONDARY}
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[var(--uf-warning-fg)]" />
                <span>Evaluate Shadow Mode</span>
              </button>
              {user && (
                <button
                  type="button"
                  onClick={() => void handleSaveDataset()}
                  disabled={busy !== null || rawContent.trim().length < 10}
                  className={BUTTON_SECONDARY}
                >
                  <Save className="w-3.5 h-3.5 text-[var(--uf-good-fg)]" />
                  <span>Save Dataset to Cloud SQL</span>
                </button>
              )}
            </div>
          </SectionCard>

          {parsedDataset && (
            <SectionCard
              title="Data Quality & Validation Summary"
              right={
                <span className="text-xs font-mono tabular-nums text-[var(--uf-text-secondary)]">
                  {parsedDataset.sourceAttribution} · {parsedDataset.versionLabel}
                </span>
              }
            >
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs font-mono tabular-nums">
                <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                  <div className="font-sans text-[var(--uf-text-secondary)]">Accepted</div>
                  <div className="mt-1 text-lg text-[var(--uf-good-fg)]">
                    {parsedDataset.validationSummary.acceptedCount}
                  </div>
                </div>
                <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                  <div className="font-sans text-[var(--uf-text-secondary)]">Rejected</div>
                  <div className="mt-1 text-lg text-[var(--uf-error-fg)]">
                    {parsedDataset.validationSummary.rejectedCount}
                  </div>
                </div>
                <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                  <div className="font-sans text-[var(--uf-text-secondary)]">Duplicates</div>
                  <div className="mt-1 text-lg text-[var(--uf-warning-fg)]">
                    {parsedDataset.validationSummary.duplicateCount}
                  </div>
                </div>
                <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                  <div className="font-sans text-[var(--uf-text-secondary)]">Uncalibrated Speed</div>
                  <div className="mt-1 text-lg text-[var(--uf-text-primary)]">
                    {parsedDataset.validationSummary.uncalibratedCount}
                  </div>
                </div>
                <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                  <div className="font-sans text-[var(--uf-text-secondary)]">Quality Score</div>
                  <div className="mt-1 text-lg text-[var(--uf-accent-bright)]">
                    {parsedDataset.validationSummary.qualityScore}/100
                  </div>
                </div>
              </div>

              {parsedDataset.validationSummary.warnings.length > 0 && (
                <NoticeBanner tone="warning">
                  <div className="space-y-1">
                    {parsedDataset.validationSummary.warnings.map((w, i) => (
                      <div key={i}>Warning: {w}</div>
                    ))}
                  </div>
                </NoticeBanner>
              )}

              {parsedDataset.previewRows.length > 0 && (
                <DataTableContainer>
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className={TABLE_HEAD_CLS}>
                      <tr>
                        <th className={TABLE_TH_CLS}>Intersection</th>
                        <th className={TABLE_TH_CLS}>Dir</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Count</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Density</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Queue</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Speed</th>
                        <th className={TABLE_TH_CLS}>Timestamp</th>
                      </tr>
                    </thead>
                    <tbody>
                      {parsedDataset.previewRows.slice(0, 8).map((r) => (
                        <tr key={r.recordKey} className={TABLE_TR_CLS}>
                          <td className={TABLE_TD_CLS}>{r.intersectionName}</td>
                          <td className={`${TABLE_TD_CLS} font-mono text-[var(--uf-text-secondary)]`}>{r.approach}</td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                            {r.vehicleCount}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                            {r.densityVehPerKm} veh/km
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                            {r.queueEstimate}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-text-secondary)]`}>
                            {r.avgSpeedKmh !== null ? `${r.avgSpeedKmh} km/h` : 'Suppressed (Uncalibrated)'}
                          </td>
                          <td className={`${TABLE_TD_CLS} font-mono tabular-nums text-[var(--uf-text-muted)]`}>
                            {new Date(r.observedAtIso).toLocaleTimeString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableContainer>
              )}
            </SectionCard>
          )}

          {/* Cloud SQL Saved Datasets */}
          <SectionCard
            title={
              <span className="flex items-center gap-2">
                <Database className="w-4 h-4 text-[var(--uf-accent-bright)]" />
                <span>Saved Traffic Files</span>
              </span>
            }
            right={
              <span className="text-xs font-mono tabular-nums text-[var(--uf-text-secondary)]">
                {savedDatasets.length} saved
              </span>
            }
          >
            {!user ? (
              <EmptyState
                title="Operator sign-in required"
                description="Sign in with Google to save and manage versioned validation datasets in Cloud SQL."
              />
            ) : savedDatasets.length === 0 ? (
              <EmptyState
                title="No persisted datasets yet"
                description="Validate a CSV or GeoJSON observation dataset above and save it to Cloud SQL."
              />
            ) : (
              <DataTableContainer>
                <table className="w-full text-left text-xs border-collapse">
                  <thead className={TABLE_HEAD_CLS}>
                    <tr>
                      <th className={TABLE_TH_CLS}>Name</th>
                      <th className={TABLE_TH_CLS}>Format</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Records</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Quality</th>
                      <th className={TABLE_TH_CLS}>Version</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {savedDatasets.map((ds) => (
                      <tr key={ds.id} className={TABLE_TR_CLS}>
                        <td className={TABLE_TD_CLS}>{ds.name}</td>
                        <td className={`${TABLE_TD_CLS} font-mono uppercase text-[var(--uf-text-secondary)]`}>
                          {ds.format}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                          {ds.recordCount}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-good-fg)]`}>
                          {ds.qualityScore}/100
                        </td>
                        <td className={`${TABLE_TD_CLS} font-mono text-[var(--uf-text-secondary)]`}>
                          {ds.versionLabel}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right whitespace-nowrap`}>
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => setConfirmDeleteId(ds.id)}
                            className={`${BUTTON_GHOST} hover:text-[var(--uf-error-fg)]`}
                            title="Delete dataset"
                            aria-label={`Delete dataset ${ds.name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableContainer>
            )}
          </SectionCard>
        </div>
      )}

      {/* TAB 2: COMPARISON & DRIFT */}
      {activeTab === 'comparison' && (
        <div className="space-y-5">
          {!comparison ? (
            <SectionCard>
              <EmptyState
                title="No Digital Twin comparison run yet"
                description='Load or paste a dataset in Data Ingestion and click "Compare with Digital Twin" to inspect intersection, corridor, and drift metrics.'
              />
            </SectionCard>
          ) : (
            <>
              <section className="grid grid-cols-1 sm:grid-cols-4 gap-4 text-xs">
                <div className="rounded-lg bg-[var(--uf-card)] border border-[var(--uf-border)] p-4">
                  <div className="text-[var(--uf-text-secondary)]">Queue MAE / RMSE</div>
                  <div className="mt-1 text-lg font-mono tabular-nums text-[var(--uf-text-primary)]">
                    {comparison.overallMetrics.queueMetrics.mae ?? '—'} /{' '}
                    {comparison.overallMetrics.queueMetrics.rmse ?? '—'}
                  </div>
                  <div className="mt-1 text-[var(--uf-text-muted)]">
                    Bias: {comparison.overallMetrics.queueMetrics.bias ?? '—'}
                  </div>
                </div>
                <div className="rounded-lg bg-[var(--uf-card)] border border-[var(--uf-border)] p-4">
                  <div className="text-[var(--uf-text-secondary)]">Density MAE</div>
                  <div className="mt-1 text-lg font-mono tabular-nums text-[var(--uf-text-primary)]">
                    {comparison.overallMetrics.densityMae ?? '—'} veh/km
                  </div>
                  <div className="mt-1 text-[var(--uf-text-muted)]">
                    Count MAE: {comparison.overallMetrics.vehicleCountMae ?? '—'}
                  </div>
                </div>
                <div className="rounded-lg bg-[var(--uf-card)] border border-[var(--uf-border)] p-4">
                  <div className="text-[var(--uf-text-secondary)]">Calibrated Speed MAE</div>
                  <div className="mt-1 text-lg font-mono tabular-nums text-[var(--uf-text-primary)]">
                    {comparison.overallMetrics.calibratedSpeedMaeKmh !== null
                      ? `${comparison.overallMetrics.calibratedSpeedMaeKmh} km/h`
                      : 'Unavailable'}
                  </div>
                  <div className="mt-1 text-[var(--uf-text-muted)]">
                    Excluded uncalibrated:{' '}
                    {comparison.overallMetrics.uncalibratedObservationsExcludedFromSpeed}
                  </div>
                </div>
                <div className="rounded-lg bg-[var(--uf-card)] border border-[var(--uf-border)] p-4">
                  <div className="text-[var(--uf-text-secondary)]">Model Drift Indicator</div>
                  <div
                    className={`mt-1 text-lg font-mono uppercase ${
                      comparison.driftIndicator.driftStatus === 'drift_detected'
                        ? 'text-[var(--uf-error-fg)]'
                        : comparison.driftIndicator.driftStatus === 'watch'
                          ? 'text-[var(--uf-warning-fg)]'
                          : 'text-[var(--uf-good-fg)]'
                    }`}
                  >
                    {comparison.driftIndicator.driftStatus.replace('_', ' ')}
                  </div>
                  <div className="mt-1 text-[var(--uf-text-muted)] truncate" title={comparison.driftIndicator.summary}>
                    {comparison.driftIndicator.summary}
                  </div>
                </div>
              </section>

              <SectionCard
                title="Observed (Imported) vs. Simulated Queue Length"
                subtitle="Vehicles queued per intersection (imported dataset vs. digital twin simulation)"
              >
                <div className="h-64 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={comparisonChartData} margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                      <XAxis dataKey="name" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                      <YAxis
                        stroke={CHART_THEME.axisStroke}
                        tick={CHART_THEME.axisTick}
                        width={42}
                        label={{ value: 'veh', angle: -90, position: 'insideLeft', fontSize: 11, fill: 'var(--uf-chart-tick)' }}
                      />
                      <Tooltip
                        contentStyle={CHART_THEME.tooltipStyle}
                        formatter={(val: unknown, name: unknown) => [`${val} veh`, String(name)]}
                      />
                      <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '6px' }} />
                      <Bar dataKey="ObservedQueue" name="Observed Queue (veh)" fill={CHART_THEME.colors.amber} radius={[4, 4, 0, 0]} />
                      <Bar dataKey="SimulatedQueue" name="Simulated Queue (veh)" fill={CHART_THEME.colors.blue} radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </SectionCard>

              <SectionCard title="Intersection-Level Digital Twin Accuracy">
                <DataTableContainer>
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className={TABLE_HEAD_CLS}>
                      <tr>
                        <th className={TABLE_TH_CLS}>Intersection</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Obs / Sim Queue</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Obs / Sim Density</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Obs / Sim Speed</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Queue MAE / RMSE</th>
                      </tr>
                    </thead>
                    <tbody>
                      {comparison.byIntersection.map((row) => (
                        <tr key={row.intersectionId} className={TABLE_TR_CLS}>
                          <td className={TABLE_TD_CLS}>{row.intersectionName}</td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                            {row.observedQueueMean} / {row.simulatedQueue}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                            {row.observedDensityMean} / {row.simulatedDensity}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-text-secondary)]`}>
                            {row.observedSpeedMeanKmh !== null ? `${row.observedSpeedMeanKmh}` : 'N/A'} /{' '}
                            {row.simulatedSpeedKmh} km/h
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-accent)]`}>
                            {row.maeQueue} / {row.rmseQueue}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableContainer>
              </SectionCard>

              <SectionCard title="Corridor-Level Validation & Multi-Horizon Accuracy">
                <DataTableContainer>
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className={TABLE_HEAD_CLS}>
                      <tr>
                        <th className={TABLE_TH_CLS}>Corridor</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Samples</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Obs / Sim Mean Density</th>
                        <th className={`${TABLE_TH_CLS} text-right`}>Obs / Sim Travel Time</th>
                      </tr>
                    </thead>
                    <tbody>
                      {comparison.byCorridor.map((c) => (
                        <tr key={c.corridorId} className={TABLE_TR_CLS}>
                          <td className={TABLE_TD_CLS}>{c.corridorName}</td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-text-secondary)]`}>
                            {c.sampleCount}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                            {c.observedMeanDensity} / {c.simulatedMeanDensity} veh/km
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                            {c.observedEstimatedTravelSec !== null ? `${c.observedEstimatedTravelSec}s` : 'N/A'} /{' '}
                            {c.simulatedTravelSec}s
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableContainer>

                <div className="pt-3 border-t border-[var(--uf-border)] grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  {comparison.horizonValidation.map((h) => (
                    <div key={h.horizonSec} className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                      <div className="flex justify-between text-[var(--uf-text-secondary)]">
                        <span>Horizon {h.horizonSec}s</span>
                        <span className="uppercase font-mono text-[var(--uf-text-primary)]">
                          conf: {h.confidenceLabel}
                        </span>
                      </div>
                      <div className="mt-1 font-mono tabular-nums text-[var(--uf-accent-bright)]">
                        MAE {h.metrics.mae ?? '—'} · RMSE {h.metrics.rmse ?? '—'} · Bias{' '}
                        {h.metrics.bias ?? '—'}
                      </div>
                    </div>
                  ))}
                </div>
              </SectionCard>
            </>
          )}
        </div>
      )}

      {/* TAB 3: BOUNDED CALIBRATION */}
      {activeTab === 'calibration' && (
        <div className="space-y-5">
          {calibration ? (
            <SectionCard
              title={calibration.name}
              subtitle={calibration.assessment}
              right={
                user && (
                  <button
                    type="button"
                    onClick={() => void handleSaveCalibration()}
                    disabled={busy !== null}
                    className={BUTTON_PRIMARY}
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Save &amp; Activate in Cloud SQL</span>
                  </button>
                )
              }
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                  <div className="text-[var(--uf-text-secondary)]">Baseline vs Calibrated Queue MAE</div>
                  <div className="mt-1 font-mono tabular-nums text-base text-[var(--uf-text-primary)]">
                    {calibration.baselineMetrics.queueMae} →{' '}
                    <span className="text-[var(--uf-good-fg)]">{calibration.calibratedMetrics.queueMae}</span>
                  </div>
                </div>
                <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                  <div className="text-[var(--uf-text-secondary)]">Demand / BPR Scale Factors</div>
                  <div className="mt-1 font-mono tabular-nums text-base text-[var(--uf-text-primary)]">
                    {calibration.calibratedParameters.demandScaleFactor}x ·{' '}
                    {calibration.calibratedParameters.bprCongestionScale}x
                  </div>
                </div>
                <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
                  <div className="text-[var(--uf-text-secondary)]">Signal Safety Verification</div>
                  <div className="mt-1 font-mono text-base text-[var(--uf-good-fg)]">
                    {calibration.safetyViolations} violations (15s–55s intact)
                  </div>
                </div>
              </div>

              <DataTableContainer>
                <table className="w-full text-left text-xs border-collapse">
                  <thead className={TABLE_HEAD_CLS}>
                    <tr>
                      <th className={TABLE_TH_CLS}>Candidate</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Demand / Queue</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Queue MAE</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Density MAE</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Delta</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Safety Viol</th>
                    </tr>
                  </thead>
                  <tbody>
                    {calibration.candidates.map((c) => (
                      <tr key={c.candidateId} className={TABLE_TR_CLS}>
                        <td className={TABLE_TD_CLS}>{c.label}</td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-text-secondary)]`}>
                          {c.parameters.demandScaleFactor}x / {c.parameters.queueSensitivity}x
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                          {c.metrics.queueMae}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-text-secondary)]`}>
                          {c.metrics.densityMae}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-accent)]`}>
                          {c.improvementOverBaselinePct > 0 ? '+' : ''}
                          {c.improvementOverBaselinePct}%
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                          <StatusBadge tone={c.metrics.safetyViolations === 0 ? 'good' : 'critical'}>
                            {c.metrics.safetyViolations}
                          </StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableContainer>
            </SectionCard>
          ) : (
            <SectionCard>
              <EmptyState
                title="No calibration experiment executed yet"
                description='Click "Run Bounded Calibration" in Data Ingestion to evaluate calibrated Digital Twin parameters.'
              />
            </SectionCard>
          )}

          <SectionCard title="Calibration Configuration History & Rollback (Cloud SQL)">
            {savedCalibrations.length === 0 ? (
              <EmptyState
                title="No saved calibration experiments yet"
                description="Run a bounded calibration and save it to Cloud SQL to manage active configurations and rollback."
              />
            ) : (
              <DataTableContainer>
                <table className="w-full text-left text-xs border-collapse">
                  <thead className={TABLE_HEAD_CLS}>
                    <tr>
                      <th className={TABLE_TH_CLS}>Name</th>
                      <th className={TABLE_TH_CLS}>Version</th>
                      <th className={TABLE_TH_CLS}>Status</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {savedCalibrations.map((cal) => (
                      <tr key={cal.id} className={TABLE_TR_CLS}>
                        <td className={TABLE_TD_CLS}>{cal.name}</td>
                        <td className={`${TABLE_TD_CLS} font-mono text-[var(--uf-text-secondary)]`}>
                          {cal.configVersion}
                        </td>
                        <td className={TABLE_TD_CLS}>
                          <StatusBadge tone={cal.isActive ? 'good' : 'neutral'}>
                            {cal.isActive ? 'Active' : 'Standby'}
                          </StatusBadge>
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right`}>
                          {!cal.isActive && (
                            <button
                              type="button"
                              onClick={() => void handleActivateOrRollback(cal.id, true)}
                              disabled={busy !== null}
                              className={BUTTON_SECONDARY}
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
              </DataTableContainer>
            )}
          </SectionCard>
        </div>
      )}

      {/* TAB 4: SHADOW MODE */}
      {activeTab === 'shadow' && (
        <div className="space-y-5">
          {shadowResult ? (
            <SectionCard
              title={`Non-Actuating Shadow Mode Evaluation (${shadowResult.datasetName})`}
              subtitle={`Physical street control: BLOCKED · Live municipal feed: ${shadowResult.liveMunicipalFeedStatus} · Agreement rate: ${shadowResult.agreementRatePct}%`}
              right={
                user && (
                  <button
                    type="button"
                    onClick={() => void handleSaveShadowRecords()}
                    disabled={busy !== null}
                    className={BUTTON_PRIMARY}
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Persist Shadow Log</span>
                  </button>
                )
              }
            >
              <DataTableContainer>
                <table className="w-full text-left text-xs border-collapse">
                  <thead className={TABLE_HEAD_CLS}>
                    <tr>
                      <th className={TABLE_TH_CLS}>Intersection</th>
                      <th className={TABLE_TH_CLS}>Recommended Action (Shadow)</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Obs / Sim Queue</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Confidence</th>
                      <th className={TABLE_TH_CLS}>Expected Outcome</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shadowResult.recommendations.slice(0, 15).map((rec, idx) => (
                      <tr key={idx} className={TABLE_TR_CLS}>
                        <td className={TABLE_TD_CLS}>{rec.intersectionName}</td>
                        <td className={`${TABLE_TD_CLS} text-[var(--uf-warning-fg)]`}>{rec.recommendedAction}</td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                          {rec.observedQueueEstimate} / {rec.simulatedQueueEstimate}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-text-secondary)]`}>
                          {Math.round(rec.confidence * 100)}%
                        </td>
                        <td className={`${TABLE_TD_CLS} text-[var(--uf-text-secondary)]`}>{rec.expectedOutcome}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableContainer>
            </SectionCard>
          ) : (
            <SectionCard>
              <EmptyState
                title="No shadow-mode recommendations evaluated yet"
                description='Click "Evaluate Shadow Mode" in Data Ingestion to generate non-actuating recommendations from external observations.'
              />
            </SectionCard>
          )}

          {savedShadowRecords.length > 0 && (
            <SectionCard title={`Persisted Shadow Mode Activity Log (${savedShadowRecords.length})`}>
              <DataTableContainer>
                <table className="w-full text-left text-xs border-collapse">
                  <thead className={TABLE_HEAD_CLS}>
                    <tr>
                      <th className={TABLE_TH_CLS}>Intersection</th>
                      <th className={TABLE_TH_CLS}>Action</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Conf</th>
                      <th className={TABLE_TH_CLS}>Observed At</th>
                    </tr>
                  </thead>
                  <tbody>
                    {savedShadowRecords.slice(0, 12).map((row) => (
                      <tr key={row.id} className={TABLE_TR_CLS}>
                        <td className={`${TABLE_TD_CLS} font-mono`}>{row.intersectionId}</td>
                        <td className={`${TABLE_TD_CLS} text-[var(--uf-text-secondary)]`}>{row.recommendedAction}</td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-text-secondary)]`}>
                          {Math.round(row.confidence * 100)}%
                        </td>
                        <td className={`${TABLE_TD_CLS} font-mono tabular-nums text-[var(--uf-text-muted)]`}>
                          {new Date(row.observedAtIso).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableContainer>
            </SectionCard>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmDeleteId !== null}
        title="Delete saved validation dataset?"
        description={
          activeConfirmDataset
            ? `Remove "${activeConfirmDataset.name}" (${activeConfirmDataset.recordCount} rows) from Cloud SQL PostgreSQL?`
            : 'Remove this validation dataset from Cloud SQL PostgreSQL?'
        }
        confirmLabel={busy === `del-${confirmDeleteId}` ? 'Deleting...' : 'Delete Dataset'}
        busy={busy === `del-${confirmDeleteId}`}
        onConfirm={() => {
          if (confirmDeleteId !== null) {
            void handleDeleteDataset(confirmDeleteId);
          }
        }}
        onCancel={() => {
          if (busy === null) setConfirmDeleteId(null);
        }}
      />
      {activeTab === 'scenarios' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedTabs<'scenarios' | 'strategies'>
              ariaLabel="Simulation lab view"
              value={scenarioView}
              onChange={setScenarioView}
              items={[
                { id: 'scenarios', label: 'Multi-Scenario Comparison' },
                { id: 'strategies', label: '4-Strategy Comparison' },
              ]}
            />
            <span className="text-[11px] text-[var(--uf-text-muted)]">
              Identical seed &amp; steps · Honest Shadow Mode metrics
            </span>
          </div>
          {scenarioView === 'scenarios' ? (
            <TwinScenarioLab network={network} />
          ) : (
            <StrategyComparisonPanel network={network} />
          )}
        </div>
      )}
    </div>
  );
}
