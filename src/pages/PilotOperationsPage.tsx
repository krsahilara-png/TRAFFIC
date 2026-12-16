import { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileText,
  Lock,
  Plus,
  RefreshCw,
  Shield,
  ShieldAlert,
} from 'lucide-react';
import { DataProvenanceLine } from '../components/DataProvenanceLine.tsx';
import {
  createPilotConfigApi,
  createTrafficIncidentApi,
  deletePilotReportApi,
  fetchOperatorWorkspaceApi,
  fetchPilotConfigsApi,
  fetchPilotReportsApi,
  fetchRecommendationReviewsApi,
  fetchTrafficIncidentsApi,
  generatePilotReportApi,
  submitRecommendationReviewApi,
  updateTrafficIncidentApi,
} from '../services/api.ts';
import { BHOPAL_CORRIDORS } from '../coordination/corridors.ts';
import type { BhopalNetworkGraph, SimulationSnapshot } from '../types/traffic.ts';
import type {
  IncidentCategory,
  IncidentSeverity,
  LiveRecommendationCandidate,
  OperatorWorkspaceSummary,
  PilotConfigRecord,
  PilotReportRecord,
  RecommendationDecision,
  RecommendationReviewRecord,
  TrafficIncidentRecord,
} from '../pilot/types.ts';

interface PilotOperationsPageProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  user: User | null;
  userRole?: 'admin' | 'operator';
}

type PilotTab = 'workspace' | 'incidents' | 'reviews' | 'reports' | 'readiness';

function readinessTone(status: string) {
  if (status === 'VERIFIED') return 'text-emerald-400';
  if (status === 'BLOCKED') return 'text-amber-300';
  if (status === 'NOT_APPLICABLE') return 'text-slate-400';
  return 'text-red-400';
}

export function PilotOperationsPage({
  network,
  snapshot,
  user,
  userRole = 'operator',
}: PilotOperationsPageProps) {
  const [activeTab, setActiveTab] = useState<PilotTab>('workspace');
  const [workspace, setWorkspace] = useState<OperatorWorkspaceSummary | null>(null);
  const [incidents, setIncidents] = useState<TrafficIncidentRecord[]>([]);
  const [reviews, setReviews] = useState<RecommendationReviewRecord[]>([]);
  const [pilotConfigs, setPilotConfigs] = useState<PilotConfigRecord[]>([]);
  const [reports, setReports] = useState<PilotReportRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDeleteReportId, setConfirmDeleteReportId] = useState<number | null>(null);
  const [incidentFilter, setIncidentFilter] = useState<'all' | 'open' | 'investigating' | 'resolved'>('all');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Create Incident form
  const [incTitle, setIncTitle] = useState('');
  const [incDesc, setIncDesc] = useState('');
  const [incCategory, setIncCategory] = useState<IncidentCategory>('congestion_surge');
  const [incSeverity, setIncSeverity] = useState<IncidentSeverity>('medium');
  const [incIntersection, setIncIntersection] = useState<string>('');
  const [incCorridor, setIncCorridor] = useState<string>('');

  // Pilot Config form (admin only)
  const [pilotName, setPilotName] = useState('Bhopal MP Nagar & Habibganj Shadow Pilot');
  const [pilotMode, setPilotMode] = useState<'shadow_mode' | 'simulation_only'>('shadow_mode');
  const [reportTitle, setReportTitle] = useState('Bhopal Pilot Weekly Evaluation Report');
  const [reportPeriod, setReportPeriod] = useState('Current Evaluation Cycle');

  const loadPilotData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const wsRes = await fetchOperatorWorkspaceApi(Boolean(user));
      setWorkspace(wsRes.workspace);
      if (user) {
        const [incRes, revRes, cfgRes, repRes] = await Promise.all([
          fetchTrafficIncidentsApi(),
          fetchRecommendationReviewsApi(),
          fetchPilotConfigsApi(),
          fetchPilotReportsApi(),
        ]);
        setIncidents(incRes.incidents);
        setReviews(revRes.reviews);
        setPilotConfigs(cfgRes.configs);
        setReports(repRes.reports);
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load pilot workspace');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void loadPilotData();
  }, [loadPilotData]);

  const handleCreateIncident = async () => {
    if (!incTitle.trim() || !incDesc.trim()) return;
    setBusy('create-inc');
    setErrorMsg(null);
    setFeedback(null);
    try {
      await createTrafficIncidentApi({
        title: incTitle.trim(),
        description: incDesc.trim(),
        category: incCategory,
        severity: incSeverity,
        intersectionId: incIntersection || null,
        corridorId: incCorridor || null,
      });
      setIncTitle('');
      setIncDesc('');
      setFeedback('Traffic incident created and recorded in Cloud SQL audit trail.');
      await loadPilotData();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create incident');
    } finally {
      setBusy(null);
    }
  };

  const handleTransitionIncident = async (
    id: number,
    nextStatus: 'investigating' | 'resolved',
  ) => {
    setBusy(`inc-${id}`);
    setErrorMsg(null);
    try {
      await updateTrafficIncidentApi(id, {
        status: nextStatus,
        assignedToEmail: user?.email ?? undefined,
        resolutionNotes:
          nextStatus === 'resolved' ? 'Resolved by operator via Pilot Operations desk.' : undefined,
      });
      setFeedback(`Incident #${id} updated to ${nextStatus}.`);
      await loadPilotData();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update incident');
    } finally {
      setBusy(null);
    }
  };

  const handleReviewCandidate = async (
    cand: LiveRecommendationCandidate,
    decision: RecommendationDecision,
  ) => {
    setBusy(`rev-${cand.candidateKey}`);
    setErrorMsg(null);
    setFeedback(null);
    try {
      await submitRecommendationReviewApi({
        sourceModule: cand.sourceModule,
        candidateKey: cand.candidateKey,
        intersectionId: cand.intersectionId,
        corridorId: cand.corridorId,
        recommendationTitle: cand.title,
        rationale: cand.rationale,
        decision,
      });
      setFeedback(
        `Decision "${decision}" saved. Physical roadside hardware actuation remains locked.`,
      );
      await loadPilotData();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to record review decision');
    } finally {
      setBusy(null);
    }
  };

  const handleSavePilotConfig = async () => {
    setBusy('save-pilot');
    setErrorMsg(null);
    setFeedback(null);
    try {
      await createPilotConfigApi({
        pilotName: pilotName.trim(),
        corridorIds: BHOPAL_CORRIDORS.slice(0, 2).map((c) => c.id),
        intersectionIds: network.intersections.slice(0, 5).map((i) => i.id),
        operatingMode: pilotMode,
        startDateIso: new Date().toISOString().slice(0, 10),
        endDateIso: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
        notes: 'Configured via Pilot Operations & Governance center.',
        isActive: true,
      });
      setFeedback('Pilot configuration saved with physical hardware lock enforced.');
      await loadPilotData();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save pilot config');
    } finally {
      setBusy(null);
    }
  };

  const handleGenerateReport = async () => {
    setBusy('gen-report');
    setErrorMsg(null);
    setFeedback(null);
    try {
      await generatePilotReportApi({
        title: reportTitle.trim() || undefined,
        periodLabel: reportPeriod.trim() || undefined,
      });
      setFeedback('Automated provenance-separated pilot report generated and persisted.');
      await loadPilotData();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to generate report');
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteReport = async (id: number) => {
    setBusy(`del-rep-${id}`);
    setErrorMsg(null);
    setFeedback(null);
    try {
      await deletePilotReportApi(id);
      setConfirmDeleteReportId(null);
      setFeedback(`Pilot report #${id} deleted from Cloud SQL.`);
      await loadPilotData();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete pilot report');
    } finally {
      setBusy(null);
    }
  };

  const downloadFile = (filename: string, content: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const openIncidentsCount = incidents.filter((i) => i.status !== 'resolved').length;
  const filteredIncidents =
    incidentFilter === 'all'
      ? incidents
      : incidents.filter((i) => i.status === incidentFilter);
  const activeConfig = pilotConfigs.find((c) => c.isActive) ?? pilotConfigs[0] ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div>
          <h2 className="text-xl font-semibold text-slate-50">
            Intelligent Traffic Operations &amp; Pilot Management
          </h2>
          <p className="text-sm text-slate-400 mt-1">
            Operator workspace, incident workflow, human-in-the-loop non-actuating recommendation review, pilot reports, and readiness verification.
          </p>
          <DataProvenanceLine
            source="SHADOW_MODE"
            details={[
              'Physical Street Signal Actuation: BLOCKED',
              `Role: ${user ? userRole.toUpperCase() : 'READ-ONLY'}`,
              `Tick: ${snapshot?.tick ?? workspace?.liveNetworkSummary.tick ?? 0}`,
            ]}
            className="mt-2"
          />
        </div>

        <button
          type="button"
          onClick={() => void loadPilotData()}
          disabled={loading}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md border border-slate-700 bg-[#111827] hover:bg-slate-800 text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Workspace</span>
        </button>
      </div>

      {/* Physical Actuation Safety Lock Notice */}
      <div className="rounded-md bg-amber-950/30 border border-amber-800/60 px-4 py-3 text-xs text-amber-200 flex items-center gap-2.5">
        <Lock className="w-4 h-4 shrink-0 text-amber-300" />
        <span>
          <strong>Safety Control Lock Active:</strong> Operator recommendation approvals record shadow-mode or simulation endorsements only. Direct actuation of physical municipal traffic signals is intentionally blocked.
        </span>
      </div>

      {errorMsg && (
        <div className="rounded-md bg-red-950/50 border border-red-800/70 px-4 py-3 text-xs text-red-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
          <span>{errorMsg}</span>
        </div>
      )}

      {feedback && (
        <div className="rounded-md bg-emerald-950/40 border border-emerald-800/60 px-4 py-3 text-xs text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
          <span>{feedback}</span>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-2">
        {(
          [
            ['workspace', 'Operator Workspace'],
            ['incidents', `Incidents (${openIncidentsCount})`],
            ['reviews', `Recommendation Review (${workspace?.recommendations.length ?? 0})`],
            ['reports', `Pilot Config & Reports (${reports.length})`],
            ['readiness', 'Pilot Readiness Center'],
          ] as Array<[PilotTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`px-3.5 py-2 rounded-md text-xs font-medium transition-colors ${
              activeTab === id
                ? 'bg-blue-600/20 text-blue-300 border border-blue-700/50'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60 border border-transparent'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Tab 1: Operator Workspace */}
      {activeTab === 'workspace' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
              <div className="text-xs text-slate-400">Live Vehicles / Wait</div>
              <div className="text-lg font-bold text-slate-100 mt-1 font-mono tabular-nums">
                {workspace?.liveNetworkSummary.totalVehicles ?? 0} veh ·{' '}
                {workspace?.liveNetworkSummary.avgWaitSec ?? 0}s
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                Mode: {workspace?.liveNetworkSummary.controlMode ?? 'coordinated'}
              </div>
            </div>

            <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
              <div className="text-xs text-slate-400">Coordination & Closures</div>
              <div className="text-lg font-bold text-slate-100 mt-1 font-mono tabular-nums">
                {workspace?.liveNetworkSummary.activeClosures ?? 0} closures
              </div>
              <div className="text-[11px] text-slate-400 mt-1">
                Status: {workspace?.liveNetworkSummary.coordinationStatus ?? '—'}
              </div>
            </div>

            <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
              <div className="text-xs text-slate-400">Active Incidents</div>
              <div className="text-lg font-bold text-slate-100 mt-1 font-mono tabular-nums">
                {user ? openIncidentsCount : 'Sign in'}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                {incidents.length} total tracked incidents
              </div>
            </div>

            <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
              <div className="text-xs text-slate-400">Active Pilot Scope</div>
              <div className="text-sm font-semibold text-slate-100 mt-1 truncate">
                {activeConfig ? activeConfig.pilotName : 'Default Shadow Evaluation'}
              </div>
              <div className="text-[11px] text-emerald-400 mt-1 font-mono">
                {activeConfig ? activeConfig.operatingMode : 'shadow_mode (locked)'}
              </div>
            </div>
          </div>

          <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-100">
              Pending Explainable AI & Cooperative Recommendations
            </h2>
            {(workspace?.recommendations ?? []).length === 0 ? (
              <p className="text-xs text-slate-400">
                Run or resume simulation to generate explainable signal & corridor recommendations.
              </p>
            ) : (
              <div className="space-y-2.5">
                {(workspace?.recommendations ?? []).slice(0, 5).map((rec) => (
                  <div
                    key={rec.candidateKey}
                    className="rounded-md bg-[#0B1120] border border-slate-800/90 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-1 flex-1 min-w-0">
                      <div className="font-medium text-slate-100">{rec.title}</div>
                      <div className="text-slate-400">{rec.rationale}</div>
                      <div className="text-[11px] font-mono text-slate-500">
                        Source: {rec.sourceModule} · Confidence: {Math.round(rec.confidence * 100)}% · {rec.dataProvenance}
                      </div>
                    </div>
                    {user && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busy === `rev-${rec.candidateKey}`}
                          onClick={() => void handleReviewCandidate(rec, 'approved_shadow_mode')}
                          className="px-2.5 py-1.5 rounded bg-emerald-700/80 hover:bg-emerald-600 text-white text-[11px] font-medium"
                        >
                          Approve Shadow
                        </button>
                        <button
                          type="button"
                          disabled={busy === `rev-${rec.candidateKey}`}
                          onClick={() => void handleReviewCandidate(rec, 'rejected')}
                          className="px-2.5 py-1.5 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 text-[11px]"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 2: Incident Management */}
      {activeTab === 'incidents' && (
        <div className="space-y-6">
          {!user ? (
            <div className="rounded-lg bg-[#111827] border border-slate-800 p-6 text-xs text-slate-400">
              Sign in via Firebase Authentication to create, assign, investigate, and resolve operational traffic incidents.
            </div>
          ) : (
            <>
              <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
                <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <Plus className="w-4 h-4 text-sky-400" />
                  <span>Log Operational Traffic Incident</span>
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  <input
                    type="text"
                    placeholder="Incident title (e.g., Habibganj Junction Spillback Surge)"
                    value={incTitle}
                    onChange={(e) => setIncTitle(e.target.value)}
                    className="rounded bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                  />
                  <select
                    value={incCategory}
                    onChange={(e) => setIncCategory(e.target.value as IncidentCategory)}
                    className="rounded bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                  >
                    <option value="congestion_surge">Congestion Surge</option>
                    <option value="camera_outage">Camera Outage / Stale Telemetry</option>
                    <option value="road_closure">Road Closure</option>
                    <option value="emergency_corridor">Emergency Corridor</option>
                    <option value="spillback_risk">Spillback Risk</option>
                    <option value="manual_override">Manual Override Event</option>
                  </select>
                  <select
                    value={incSeverity}
                    onChange={(e) => setIncSeverity(e.target.value as IncidentSeverity)}
                    className="rounded bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                  >
                    <option value="low">Low Severity</option>
                    <option value="medium">Medium Severity</option>
                    <option value="high">High Severity</option>
                    <option value="critical">Critical Severity</option>
                  </select>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <select
                    value={incIntersection}
                    onChange={(e) => setIncIntersection(e.target.value)}
                    className="rounded bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                  >
                    <option value="">Intersection (optional)</option>
                    {network.intersections.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={incCorridor}
                    onChange={(e) => setIncCorridor(e.target.value)}
                    className="rounded bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                  >
                    <option value="">Corridor (optional)</option>
                    {BHOPAL_CORRIDORS.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <textarea
                  rows={2}
                  placeholder="Operational description, observed evidence, and immediate mitigation context..."
                  value={incDesc}
                  onChange={(e) => setIncDesc(e.target.value)}
                  className="w-full rounded bg-[#0B1120] border border-slate-700 px-3 py-2 text-xs text-slate-100"
                />
                <button
                  type="button"
                  disabled={busy === 'create-inc' || !incTitle.trim() || !incDesc.trim()}
                  onClick={() => void handleCreateIncident()}
                  className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white"
                >
                  Create Incident
                </button>
              </div>

              <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-amber-300" />
                    <span>Tracked Operational Incidents ({filteredIncidents.length})</span>
                  </h2>
                  <div className="inline-flex items-center p-0.5 rounded-md bg-[#0B1120] border border-slate-800 text-[11px]">
                    {(['all', 'open', 'investigating', 'resolved'] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setIncidentFilter(st)}
                        className={`px-2.5 py-1 rounded capitalize transition-colors ${
                          incidentFilter === st
                            ? 'bg-blue-600 text-white font-medium'
                            : 'text-slate-400 hover:text-slate-100'
                        }`}
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                </div>
                {filteredIncidents.length === 0 ? (
                  <p className="text-xs text-slate-400">
                    {incidents.length === 0
                      ? 'No traffic incidents logged yet.'
                      : `No ${incidentFilter} incidents found.`}
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {filteredIncidents.map((inc) => (
                      <div
                        key={inc.id}
                        className="rounded-md bg-[#0B1120] border border-slate-800 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-1 flex-1 min-w-0">
                          <div className="flex items-center gap-2 font-mono">
                            <span className="uppercase text-amber-300">{inc.severity}</span>
                            <span className="text-slate-400">{inc.category}</span>
                            <span className={inc.status === 'resolved' ? 'text-emerald-400' : 'text-sky-400'}>
                              [{inc.status.toUpperCase()}]
                            </span>
                          </div>
                          <div className="font-medium text-slate-100">{inc.title}</div>
                          <div className="text-slate-400">{inc.description}</div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {inc.status === 'open' && (
                            <button
                              type="button"
                              disabled={busy === `inc-${inc.id}`}
                              onClick={() => void handleTransitionIncident(inc.id, 'investigating')}
                              className="px-2.5 py-1.5 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 text-[11px]"
                            >
                              Investigate
                            </button>
                          )}
                          {inc.status !== 'resolved' && (
                            <button
                              type="button"
                              disabled={busy === `inc-${inc.id}`}
                              onClick={() => void handleTransitionIncident(inc.id, 'resolved')}
                              className="px-2.5 py-1.5 rounded border border-emerald-700/60 bg-emerald-950/40 hover:bg-emerald-900/40 text-emerald-200 text-[11px]"
                            >
                              Resolve
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Tab 3: Recommendation Review History */}
      {activeTab === 'reviews' && (
        <div className="space-y-5">
          <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-100">
              Live Recommendations Queue (Shadow / Simulation Approval Only)
            </h2>
            {(workspace?.recommendations ?? []).map((rec) => (
              <div
                key={rec.candidateKey}
                className="rounded-md bg-[#0B1120] border border-slate-800 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-1 flex-1 min-w-0">
                  <div className="font-medium text-slate-100">{rec.title}</div>
                  <div className="text-slate-400">{rec.rationale}</div>
                  <div className="text-[11px] font-mono text-slate-500">
                    Expected: {rec.expectedOutcome}
                  </div>
                </div>
                {user ? (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void handleReviewCandidate(rec, 'approved_shadow_mode')}
                      className="px-2.5 py-1.5 rounded bg-emerald-700/80 hover:bg-emerald-600 text-white text-[11px]"
                    >
                      Approve Shadow
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleReviewCandidate(rec, 'approved_simulation')}
                      className="px-2.5 py-1.5 rounded bg-blue-700/80 hover:bg-blue-600 text-white text-[11px]"
                    >
                      Approve Sim
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleReviewCandidate(rec, 'deferred')}
                      className="px-2.5 py-1.5 rounded border border-slate-700 bg-slate-900 text-slate-300 text-[11px]"
                    >
                      Defer
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleReviewCandidate(rec, 'rejected')}
                      className="px-2.5 py-1.5 rounded border border-red-800/60 bg-red-950/30 text-red-200 text-[11px]"
                    >
                      Reject
                    </button>
                  </div>
                ) : (
                  <span className="text-[11px] text-slate-500">Sign in to review</span>
                )}
              </div>
            ))}
          </div>

          {user && (
            <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-100">
                Persisted Operator Review Log
              </h2>
              {reviews.length === 0 ? (
                <p className="text-xs text-slate-400">No operator review decisions recorded yet.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {reviews.map((rev) => (
                    <div
                      key={rev.id}
                      className="rounded bg-[#0B1120] border border-slate-800 p-3 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div>
                        <div className="text-slate-100 font-medium">{rev.recommendationTitle}</div>
                        <div className="text-[11px] text-slate-400 font-mono">
                          {rev.reviewerEmail} · {rev.decision} · Hardware Locked:{' '}
                          {String(rev.physicalControlBlocked)}
                        </div>
                      </div>
                      <span className="text-[11px] font-mono text-slate-500">
                        {new Date(rev.createdAt).toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab 4: Pilot Config & Automated Reports */}
      {activeTab === 'reports' && (
        <div className="space-y-6">
          {!user ? (
            <div className="rounded-lg bg-[#111827] border border-slate-800 p-6 text-xs text-slate-400">
              Sign in via Firebase Authentication to configure pilot scope and generate provenance-separated evaluation reports.
            </div>
          ) : (
            <>
              <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                    <Shield className="w-4 h-4 text-emerald-400" />
                    <span>Pilot Scope Configuration (Admin Governed)</span>
                  </h2>
                  <span className="text-[11px] text-slate-400">
                    {userRole === 'admin' ? 'Admin edit enabled' : 'Read-only (admin role required)'}
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <input
                    type="text"
                    disabled={userRole !== 'admin'}
                    value={pilotName}
                    onChange={(e) => setPilotName(e.target.value)}
                    className="rounded bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                  />
                  <select
                    disabled={userRole !== 'admin'}
                    value={pilotMode}
                    onChange={(e) =>
                      setPilotMode(e.target.value as 'shadow_mode' | 'simulation_only')
                    }
                    className="rounded bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                  >
                    <option value="shadow_mode">Shadow Mode (Non-Actuating)</option>
                    <option value="simulation_only">Simulation-Only Evaluation</option>
                  </select>
                </div>
                {userRole === 'admin' && (
                  <button
                    type="button"
                    disabled={busy === 'save-pilot'}
                    onClick={() => void handleSavePilotConfig()}
                    className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white"
                  >
                    Activate Pilot Configuration
                  </button>
                )}
              </div>

              <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
                <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <FileText className="w-4 h-4 text-sky-400" />
                  <span>Generate Automated Provenance-Separated Pilot Report</span>
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <input
                    type="text"
                    value={reportTitle}
                    onChange={(e) => setReportTitle(e.target.value)}
                    className="rounded bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                  />
                  <input
                    type="text"
                    value={reportPeriod}
                    onChange={(e) => setReportPeriod(e.target.value)}
                    className="rounded bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                  />
                </div>
                <button
                  type="button"
                  disabled={busy === 'gen-report'}
                  onClick={() => void handleGenerateReport()}
                  className="px-4 py-2 rounded-md bg-emerald-700 hover:bg-emerald-600 text-xs font-medium text-white"
                >
                  Generate & Persist Pilot Report
                </button>

                {reports.length > 0 && (
                  <div className="space-y-3 pt-2">
                    {reports.map((rep) => (
                      <div
                        key={rep.id}
                        className="rounded-md bg-[#0B1120] border border-slate-800 p-4 space-y-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="font-semibold text-slate-100">{rep.title}</div>
                            <div className="text-[11px] font-mono text-slate-400">
                              {rep.periodLabel} · {new Date(rep.createdAt).toLocaleString()}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                downloadFile(
                                  `urbanflow-pilot-report-${rep.id}.json`,
                                  JSON.stringify(rep.reportData, null, 2),
                                  'application/json',
                                )
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 text-[11px]"
                            >
                              <Download className="w-3 h-3" />
                              <span>JSON</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                downloadFile(
                                  `urbanflow-pilot-report-${rep.id}.md`,
                                  rep.markdownSummary,
                                  'text/markdown',
                                )
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 text-[11px]"
                            >
                              <Download className="w-3 h-3" />
                              <span>Markdown</span>
                            </button>
                            {confirmDeleteReportId === rep.id ? (
                              <span className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={busy !== null}
                                  onClick={() => void handleDeleteReport(rep.id)}
                                  className="px-2.5 py-1 rounded border border-red-800/70 bg-red-950/50 hover:bg-red-900/50 text-red-200 text-[11px] disabled:opacity-50"
                                >
                                  {busy === `del-rep-${rep.id}` ? 'Deleting...' : 'Confirm Delete'}
                                </button>
                                <button
                                  type="button"
                                  disabled={busy !== null}
                                  onClick={() => setConfirmDeleteReportId(null)}
                                  className="px-2 py-1 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-300 text-[11px]"
                                >
                                  Cancel
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() => setConfirmDeleteReportId(rep.id)}
                                className="px-2.5 py-1 rounded border border-red-900/60 hover:bg-red-950/40 text-red-300 text-[11px] disabled:opacity-50"
                              >
                                Delete
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Tab 5: Evidence-Based Pilot Readiness Center */}
      {activeTab === 'readiness' && (
        <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <ClipboardCheck className="w-4 h-4 text-emerald-400" />
              <span>Evidence-Based Pilot Readiness Checklist</span>
            </h2>
            <span className="text-[11px] font-mono text-slate-400">
              {workspace?.readinessChecklist.filter((c) => c.status === 'VERIFIED').length ?? 0}/
              {workspace?.readinessChecklist.length ?? 0} VERIFIED
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-3">Area</th>
                  <th className="py-2 pr-3">Requirement</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2">Measured Evidence</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {(workspace?.readinessChecklist ?? []).map((item) => (
                  <tr key={item.id}>
                    <td className="py-2.5 pr-3 font-medium text-slate-200">{item.area}</td>
                    <td className="py-2.5 pr-3 text-slate-400">{item.requirement}</td>
                    <td className={`py-2.5 pr-3 font-mono font-semibold ${readinessTone(item.status)}`}>
                      {item.status}
                    </td>
                    <td className="py-2.5 text-slate-300">{item.evidence}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
