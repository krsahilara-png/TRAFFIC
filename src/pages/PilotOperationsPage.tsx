import { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Building2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Download,
  FileText,
  Plus,
  RefreshCw,
  Shield,
  ShieldAlert,
} from 'lucide-react';
import {
  BUTTON_DESTRUCTIVE,
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  ConfirmDialog,
  DataTableContainer,
  EmptyState,
  INPUT_CLS,
  KpiCard,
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
  type StatusTone,
} from '../components/ui/ControlRoomPrimitives.tsx';
import { useToast } from '../components/ui/ToastProvider.tsx';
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
import { CITY_REGISTRY } from '../cities/cityRegistry.ts';
import {
  buildIndoreTestCityDefinition,
  buildJaipurTestCityDefinition,
} from '../cities/syntheticTestCities.ts';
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

const PILOT_RUNBOOK_STEPS = [
  {
    id: 'step-1',
    title: '1. Verify Non-Actuating Shadow Lock & Bhopal Scope',
    detail:
      'Confirm SAFETY_BLOCK physical actuation lock is active and runtime city isolation serves only Bhopal (14 intersections, 20 segments, 5 corridors).',
  },
  {
    id: 'step-2',
    title: '2. Validate Auth, RBAC & Cloud SQL Persistence',
    detail:
      'Sign in via Firebase Google OAuth, check operator vs admin role gating in System Operations, and verify Cloud SQL PostgreSQL write audit trail.',
  },
  {
    id: 'step-3',
    title: '3. Execute Digital Twin Replay & Bounded Calibration',
    detail:
      'Upload or load sample CSV observations, confirm uncalibrated speed rows remain suppressed, and run bounded calibration keeping green minimums >= 15s.',
  },
  {
    id: 'step-4',
    title: '4. Log Incidents, Endorse Shadow Recommendations & Export Report',
    detail:
      'Record shadow-mode endorsements in Cloud SQL, resolve open operator incidents, and export the provenance-separated Pilot Evaluation Report.',
  },
] as const;

function readinessStatusTone(status: string): StatusTone {
  if (status === 'VERIFIED') return 'good';
  if (status === 'BLOCKED') return 'warning';
  if (status === 'NOT_APPLICABLE') return 'neutral';
  return 'critical';
}

export function PilotOperationsPage({
  network,
  snapshot,
  user,
  userRole = 'operator',
}: PilotOperationsPageProps) {
  const { pushToast } = useToast();
  const [activeTab, setActiveTab] = useState<PilotTab>('workspace');
  const cityCorridors = useMemo(() => {
    const matched = CITY_REGISTRY.listCities().find(
      (c) => c.displayName.toLowerCase() === network.city.toLowerCase(),
    );
    return (matched ?? CITY_REGISTRY.getDefaultCity()).corridors;
  }, [network.city]);

  const expansionCities = useMemo(() => {
    const bhopal = CITY_REGISTRY.getCity('bhopal') ?? CITY_REGISTRY.getDefaultCity();
    const indore = buildIndoreTestCityDefinition();
    const jaipur = buildJaipurTestCityDefinition();
    return [
      {
        city: bhopal,
        stage: 'Operational Shadow Pilot',
        readyPct: 92,
        isOperational: true,
        note: 'Primary calibrated topology with verified OpenStreetMap coordinates and WebSocket 2.0-delta telemetry.',
      },
      {
        city: indore,
        stage: 'Test fixture — not operational',
        readyPct: 35,
        isOperational: false,
        note: 'Synthetic 6-intersection validation topology only. Blocked from live execution until municipal approval.',
      },
      {
        city: jaipur,
        stage: 'Test fixture — not operational',
        readyPct: 35,
        isOperational: false,
        note: 'Synthetic 6-intersection validation topology only. Requires OSM geometry validation and municipal partner.',
      },
    ];
  }, []);

  const [workspace, setWorkspace] = useState<OperatorWorkspaceSummary | null>(null);
  const [incidents, setIncidents] = useState<TrafficIncidentRecord[]>([]);
  const [reviews, setReviews] = useState<RecommendationReviewRecord[]>([]);
  const [pilotConfigs, setPilotConfigs] = useState<PilotConfigRecord[]>([]);
  const [reports, setReports] = useState<PilotReportRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDeleteReportId, setConfirmDeleteReportId] = useState<number | null>(null);
  const [incidentFilter, setIncidentFilter] = useState<'all' | 'open' | 'investigating' | 'resolved'>('all');
  const [expandedRunbookId, setExpandedRunbookId] = useState<string | null>('step-1');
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
      pushToast({ tone: 'success', title: 'Incident logged to Cloud SQL' });
      await loadPilotData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to create incident';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Incident creation failed', detail: msg });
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
      pushToast({ tone: 'success', title: `Incident #${id} → ${nextStatus}` });
      await loadPilotData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update incident';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Incident update failed', detail: msg });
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
      pushToast({ tone: 'success', title: `Recommendation ${decision}` });
      await loadPilotData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to record review decision';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Review failed', detail: msg });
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
        corridorIds: cityCorridors.slice(0, 2).map((c) => c.id),
        intersectionIds: network.intersections.slice(0, 5).map((i) => i.id),
        operatingMode: pilotMode,
        startDateIso: new Date().toISOString().slice(0, 10),
        endDateIso: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
        notes: 'Configured via Pilot Operations & Governance center.',
        isActive: true,
      });
      setFeedback('Pilot configuration saved with physical hardware lock enforced.');
      pushToast({ tone: 'success', title: 'Pilot configuration activated' });
      await loadPilotData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save pilot config';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Config save failed', detail: msg });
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
      pushToast({ tone: 'success', title: 'Pilot report generated' });
      await loadPilotData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to generate report';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Report generation failed', detail: msg });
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
      pushToast({ tone: 'info', title: `Pilot report #${id} deleted` });
      await loadPilotData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to delete pilot report';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Delete failed', detail: msg });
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

  const verifiedCount = workspace?.readinessChecklist.filter((c) => c.status === 'VERIFIED').length ?? 0;
  const totalChecklist = workspace?.readinessChecklist.length ?? 0;
  const readinessPct = totalChecklist > 0 ? Math.round((verifiedCount / totalChecklist) * 100) : 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Pilot Checklist"
        description="Track traffic problems, review suggested actions safely, create reports, and follow the Bhopal pilot readiness checklist."
        meta={
          <>
            <span>Safe Mode Locked</span>
            <span aria-hidden="true">·</span>
            <span>Access: {user ? (userRole === 'admin' ? 'Admin' : 'Operator') : 'View Only'}</span>
            <span aria-hidden="true">·</span>
            <span>Step #{snapshot?.tick ?? workspace?.liveNetworkSummary.tick ?? 0}</span>
          </>
        }
        badges={<ProvenanceChip kind="SHADOW" labelOverride="Safe Mode" />}
        actions={
          <button
            type="button"
            onClick={() => void loadPilotData()}
            disabled={loading}
            className={BUTTON_SECONDARY}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        }
      />

      <OperatorSummaryBar
        tone={openIncidentsCount > 0 ? 'warning' : 'good'}
        happening={`${openIncidentsCount} open traffic problem(s) and ${workspace?.recommendations.length ?? 0} suggestion(s) waiting for review.`}
        where={`Pilot checklist progress: ${verifiedCount} of ${totalChecklist} items verified (${readinessPct}%).`}
        nextStep={
          openIncidentsCount > 0
            ? 'Open "Traffic Problems" to investigate and close open items.'
            : 'Review suggestions in "Daily Desk" or open "Checklist" for pilot sign-off steps.'
        }
      />

      {/* Physical Actuation Safety Lock Notice */}
      <NoticeBanner tone="warning">
        <strong>Safe Mode Active:</strong> Approving a suggestion saves your review only. It does <strong>not</strong> change real street traffic lights.
      </NoticeBanner>

      {errorMsg && <NoticeBanner tone="error">{errorMsg}</NoticeBanner>}

      {feedback && <NoticeBanner tone="success">{feedback}</NoticeBanner>}

      {/* Navigation Tabs */}
      <SegmentedTabs<PilotTab>
        ariaLabel="Pilot Checklist sections"
        value={activeTab}
        onChange={setActiveTab}
        items={[
          { id: 'workspace', label: 'Daily Desk' },
          { id: 'incidents', label: `Traffic Problems (${openIncidentsCount})` },
          { id: 'reviews', label: `Review Suggestions (${workspace?.recommendations.length ?? 0})` },
          { id: 'reports', label: `Reports (${reports.length})` },
          { id: 'readiness', label: 'Checklist' },
        ]}
      />

      {/* Tab 1: Operator Workspace */}
      {activeTab === 'workspace' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <KpiCard
              label="Live Vehicles / Wait"
              value={`${workspace?.liveNetworkSummary.totalVehicles ?? 0} veh · ${workspace?.liveNetworkSummary.avgWaitSec ?? 0}s`}
              subtext={`Mode: ${workspace?.liveNetworkSummary.controlMode ?? 'coordinated'}`}
            />

            <KpiCard
              label="Coordination & Closures"
              value={`${workspace?.liveNetworkSummary.activeClosures ?? 0} closures`}
              subtext={`Status: ${workspace?.liveNetworkSummary.coordinationStatus ?? '—'}`}
            />

            <KpiCard
              label="Active Incidents"
              value={user ? openIncidentsCount : 'Sign in'}
              tone={user && openIncidentsCount > 0 ? 'warning' : 'default'}
              subtext={`${incidents.length} total tracked incidents`}
            />

            <KpiCard
              label="Active Pilot Scope"
              value={
                <span className="text-sm font-sans font-semibold block truncate">
                  {activeConfig ? activeConfig.pilotName : 'Default Shadow Evaluation'}
                </span>
              }
              tone="good"
              subtext={activeConfig ? activeConfig.operatingMode : 'shadow_mode (locked)'}
            />
          </div>

          <SectionCard
            title="Pending Explainable AI & Cooperative Recommendations"
            right={<ProvenanceChip kind="SHADOW" />}
          >
            {(workspace?.recommendations ?? []).length === 0 ? (
              <EmptyState
                title="No pending recommendations"
                description="Run or resume simulation to generate explainable signal and corridor recommendations."
              />
            ) : (
              <div className="space-y-2.5">
                {(workspace?.recommendations ?? []).slice(0, 5).map((rec) => (
                  <div
                    key={rec.candidateKey}
                    className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-1 flex-1 min-w-0">
                      <div className="font-medium text-[var(--uf-text-primary)]">{rec.title}</div>
                      <div className="text-[var(--uf-text-secondary)]">{rec.rationale}</div>
                      <div className="text-[11px] font-mono text-[var(--uf-text-muted)]">
                        Source: {rec.sourceModule} · Confidence: {Math.round(rec.confidence * 100)}% · {rec.dataProvenance}
                      </div>
                    </div>
                    {user && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busy === `rev-${rec.candidateKey}`}
                          onClick={() => void handleReviewCandidate(rec, 'approved_shadow_mode')}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[34px] px-3 py-1.5 rounded-lg bg-[#22C55E]/20 hover:bg-[#22C55E]/30 border border-[#22C55E]/40 text-[var(--uf-good-fg)] text-xs font-medium transition-colors duration-150 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22C55E]"
                        >
                          Approve Shadow
                        </button>
                        <button
                          type="button"
                          disabled={busy === `rev-${rec.candidateKey}`}
                          onClick={() => void handleReviewCandidate(rec, 'rejected')}
                          className={BUTTON_SECONDARY}
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </SectionCard>
        </div>
      )}

      {/* Tab 2: Incident Management */}
      {activeTab === 'incidents' && (
        <div className="space-y-6">
          {!user ? (
            <SectionCard>
              <p className="text-xs text-[var(--uf-text-secondary)]">
                Sign in via Firebase Authentication to create, assign, investigate, and resolve operational traffic incidents.
              </p>
            </SectionCard>
          ) : (
            <>
              <SectionCard
                title={
                  <span className="inline-flex items-center gap-2">
                    <Plus className="w-4 h-4 text-[var(--uf-accent-bright)]" />
                    <span>Log Operational Traffic Incident</span>
                  </span>
                }
              >
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  <input
                    type="text"
                    placeholder="Incident title (e.g., Habibganj Junction Spillback Surge)"
                    value={incTitle}
                    onChange={(e) => setIncTitle(e.target.value)}
                    className={INPUT_CLS}
                  />
                  <select
                    value={incCategory}
                    onChange={(e) => setIncCategory(e.target.value as IncidentCategory)}
                    className={SELECT_CLS}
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
                    className={SELECT_CLS}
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
                    className={SELECT_CLS}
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
                    aria-label="Corridor selection"
                    className={SELECT_CLS}
                  >
                    <option value="">Corridor (optional)</option>
                    {cityCorridors.map((c) => (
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
                  className={INPUT_CLS}
                />
                <button
                  type="button"
                  disabled={busy === 'create-inc' || !incTitle.trim() || !incDesc.trim()}
                  onClick={() => void handleCreateIncident()}
                  className={BUTTON_PRIMARY}
                >
                  Create Incident
                </button>
              </SectionCard>

              <SectionCard
                title={
                  <span className="inline-flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-[var(--uf-warning-fg)]" />
                    <span>Tracked Operational Incidents ({filteredIncidents.length})</span>
                  </span>
                }
                right={
                  <SegmentedTabs<'all' | 'open' | 'investigating' | 'resolved'>
                    ariaLabel="Filter incidents by status"
                    value={incidentFilter}
                    onChange={setIncidentFilter}
                    items={[
                      { id: 'all', label: 'All' },
                      { id: 'open', label: 'Open' },
                      { id: 'investigating', label: 'Investigating' },
                      { id: 'resolved', label: 'Resolved' },
                    ]}
                  />
                }
              >
                {filteredIncidents.length === 0 ? (
                  <p className="text-xs text-[var(--uf-text-secondary)]">
                    {incidents.length === 0
                      ? 'No traffic incidents logged yet.'
                      : `No ${incidentFilter} incidents found.`}
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {filteredIncidents.map((inc) => (
                      <div
                        key={inc.id}
                        className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-1 flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2 font-mono">
                            <StatusBadge
                              tone={
                                inc.severity === 'critical'
                                  ? 'critical'
                                  : inc.severity === 'high' || inc.severity === 'medium'
                                    ? 'warning'
                                    : 'neutral'
                              }
                              className="uppercase text-[10px]"
                            >
                              {inc.severity}
                            </StatusBadge>
                            <span className="text-[var(--uf-text-secondary)]">{inc.category}</span>
                            <StatusBadge
                              tone={inc.status === 'resolved' ? 'good' : 'info'}
                              className="uppercase text-[10px]"
                            >
                              {inc.status}
                            </StatusBadge>
                          </div>
                          <div className="font-medium text-[var(--uf-text-primary)]">{inc.title}</div>
                          <div className="text-[var(--uf-text-secondary)]">{inc.description}</div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {inc.status === 'open' && (
                            <button
                              type="button"
                              disabled={busy === `inc-${inc.id}`}
                              onClick={() => void handleTransitionIncident(inc.id, 'investigating')}
                              className={BUTTON_SECONDARY}
                            >
                              Investigate
                            </button>
                          )}
                          {inc.status !== 'resolved' && (
                            <button
                              type="button"
                              disabled={busy === `inc-${inc.id}`}
                              onClick={() => void handleTransitionIncident(inc.id, 'resolved')}
                              className="inline-flex items-center justify-center gap-1.5 min-h-[34px] px-3 py-1.5 rounded-lg border border-[#22C55E]/40 bg-[#22C55E]/15 hover:bg-[#22C55E]/25 text-[var(--uf-good-fg)] text-xs font-medium transition-colors duration-150 whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22C55E]"
                            >
                              Resolve
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </SectionCard>
            </>
          )}
        </div>
      )}

      {/* Tab 3: Recommendation Review History */}
      {activeTab === 'reviews' && (
        <div className="space-y-5">
          <SectionCard
            title="Live Recommendations Queue (Shadow / Simulation Approval Only)"
            right={<ProvenanceChip kind="SHADOW" />}
          >
            <div className="space-y-2.5">
              {(workspace?.recommendations ?? []).map((rec) => (
                <div
                  key={rec.candidateKey}
                  className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-1 flex-1 min-w-0">
                    <div className="font-medium text-[var(--uf-text-primary)]">{rec.title}</div>
                    <div className="text-[var(--uf-text-secondary)]">{rec.rationale}</div>
                    <div className="text-[11px] font-mono text-[var(--uf-text-muted)]">
                      Expected: {rec.expectedOutcome}
                    </div>
                  </div>
                  {user ? (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void handleReviewCandidate(rec, 'approved_shadow_mode')}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[34px] px-3 py-1.5 rounded-lg bg-[#22C55E]/20 hover:bg-[#22C55E]/30 border border-[#22C55E]/40 text-[var(--uf-good-fg)] text-xs font-medium transition-colors duration-150 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22C55E]"
                      >
                        Approve Shadow
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleReviewCandidate(rec, 'approved_simulation')}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[34px] px-3 py-1.5 rounded-lg bg-[#3B82F6]/20 hover:bg-[#3B82F6]/30 border border-[#3B82F6]/40 text-[var(--uf-info-fg)] text-xs font-medium transition-colors duration-150 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3B82F6]"
                      >
                        Approve Sim
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleReviewCandidate(rec, 'deferred')}
                        className={BUTTON_SECONDARY}
                      >
                        Defer
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleReviewCandidate(rec, 'rejected')}
                        className={BUTTON_DESTRUCTIVE}
                      >
                        Reject
                      </button>
                    </div>
                  ) : (
                    <span className="text-[11px] text-[var(--uf-text-muted)]">Sign in to review</span>
                  )}
                </div>
              ))}
            </div>
          </SectionCard>

          {user && (
            <SectionCard title="Persisted Operator Review Log">
              {reviews.length === 0 ? (
                <p className="text-xs text-[var(--uf-text-secondary)]">No operator review decisions recorded yet.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {reviews.map((rev) => (
                    <div
                      key={rev.id}
                      className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div>
                        <div className="text-[var(--uf-text-primary)] font-medium">{rev.recommendationTitle}</div>
                        <div className="text-[11px] text-[var(--uf-text-secondary)] font-mono">
                          {rev.reviewerEmail} · {rev.decision} · Hardware Locked:{' '}
                          {String(rev.physicalControlBlocked)}
                        </div>
                      </div>
                      <span className="text-[11px] font-mono text-[var(--uf-text-muted)]">
                        {new Date(rev.createdAt).toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </SectionCard>
          )}
        </div>
      )}

      {/* Tab 4: Pilot Config & Automated Reports */}
      {activeTab === 'reports' && (
        <div className="space-y-6">
          {!user ? (
            <SectionCard>
              <p className="text-xs text-[var(--uf-text-secondary)]">
                Sign in via Firebase Authentication to configure pilot scope and generate provenance-separated evaluation reports.
              </p>
            </SectionCard>
          ) : (
            <>
              <SectionCard
                title={
                  <span className="inline-flex items-center gap-2">
                    <Shield className="w-4 h-4 text-[var(--uf-good-fg)]" />
                    <span>Pilot Scope Configuration (Admin Governed)</span>
                  </span>
                }
                right={
                  <span className="text-[11px] text-[var(--uf-text-secondary)]">
                    {userRole === 'admin' ? 'Admin edit enabled' : 'Read-only (admin role required)'}
                  </span>
                }
              >
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <input
                    type="text"
                    disabled={userRole !== 'admin'}
                    value={pilotName}
                    onChange={(e) => setPilotName(e.target.value)}
                    className={INPUT_CLS}
                  />
                  <select
                    disabled={userRole !== 'admin'}
                    value={pilotMode}
                    onChange={(e) =>
                      setPilotMode(e.target.value as 'shadow_mode' | 'simulation_only')
                    }
                    className={SELECT_CLS}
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
                    className={BUTTON_PRIMARY}
                  >
                    Activate Pilot Configuration
                  </button>
                )}
              </SectionCard>

              <SectionCard
                title={
                  <span className="inline-flex items-center gap-2">
                    <FileText className="w-4 h-4 text-[var(--uf-accent-bright)]" />
                    <span>Generate Automated Provenance-Separated Pilot Report</span>
                  </span>
                }
              >
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <input
                    type="text"
                    value={reportTitle}
                    onChange={(e) => setReportTitle(e.target.value)}
                    className={INPUT_CLS}
                  />
                  <input
                    type="text"
                    value={reportPeriod}
                    onChange={(e) => setReportPeriod(e.target.value)}
                    className={INPUT_CLS}
                  />
                </div>
                <button
                  type="button"
                  disabled={busy === 'gen-report'}
                  onClick={() => void handleGenerateReport()}
                  className={BUTTON_PRIMARY}
                >
                  Generate &amp; Persist Pilot Report
                </button>

                {reports.length > 0 && (
                  <div className="space-y-3 pt-2">
                    {reports.map((rep) => (
                      <div
                        key={rep.id}
                        className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-4 space-y-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="font-semibold text-[var(--uf-text-primary)]">{rep.title}</div>
                            <div className="text-[11px] font-mono text-[var(--uf-text-secondary)]">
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
                              className={BUTTON_SECONDARY}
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
                              className={BUTTON_SECONDARY}
                            >
                              <Download className="w-3 h-3" />
                              <span>Markdown</span>
                            </button>
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() => setConfirmDeleteReportId(rep.id)}
                              className={BUTTON_DESTRUCTIVE}
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </SectionCard>
            </>
          )}
        </div>
      )}

      {/* Tab 5: Evidence-Based Pilot Readiness Center */}
      {activeTab === 'readiness' && (
        <div className="space-y-5">
          {/* Visual Readiness Progress Bar */}
          <SectionCard
            title={
              <span className="inline-flex items-center gap-2">
                <ClipboardCheck className="w-4 h-4 text-[var(--uf-good-fg)]" />
                <span>Evidence-Based Pilot Readiness Checklist</span>
              </span>
            }
            right={
              <span className="text-[11px] font-mono tabular-nums text-[var(--uf-accent-bright)]">
                {verifiedCount}/{totalChecklist} VERIFIED ({readinessPct}%)
              </span>
            }
          >
            <div className="space-y-1.5">
              <div className="h-2.5 w-full rounded-full bg-[var(--uf-bg)] border border-[var(--uf-border)] overflow-hidden">
                <div
                  className="h-full bg-[#22C55E] transition-all duration-300"
                  style={{ width: `${readinessPct}%` }}
                />
              </div>
              <div className="text-[11px] text-[var(--uf-text-secondary)]">
                Controlled Bhopal shadow-mode readiness based on live runtime probes, safety blocks, and persistence evidence.
              </div>
            </div>

            <DataTableContainer>
              <table className="w-full text-left text-xs">
                <thead className={TABLE_HEAD_CLS}>
                  <tr>
                    <th className={TABLE_TH_CLS}>Area</th>
                    <th className={TABLE_TH_CLS}>Requirement</th>
                    <th className={TABLE_TH_CLS}>Status</th>
                    <th className={TABLE_TH_CLS}>Measured Evidence</th>
                  </tr>
                </thead>
                <tbody>
                  {(workspace?.readinessChecklist ?? []).map((item) => (
                    <tr key={item.id} className={TABLE_TR_CLS}>
                      <td className={`${TABLE_TD_CLS} font-medium`}>{item.area}</td>
                      <td className={`${TABLE_TD_CLS} text-[var(--uf-text-secondary)]`}>{item.requirement}</td>
                      <td className={TABLE_TD_CLS}>
                        <StatusBadge tone={readinessStatusTone(item.status)} className="font-mono text-[10px] font-semibold">
                          {item.status}
                        </StatusBadge>
                      </td>
                      <td className={TABLE_TD_CLS}>{item.evidence}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableContainer>
          </SectionCard>

          {/* Collapsible Accordion Pilot Runbook + Per-City Expansion Cards */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <SectionCard
              title="Shadow-Mode Pilot Execution Runbook"
              subtitle="Step-by-step SOP for Bhopal Smart City control room operators."
            >
              <div className="space-y-2">
                {PILOT_RUNBOOK_STEPS.map((step) => {
                  const open = expandedRunbookId === step.id;
                  return (
                    <div
                      key={step.id}
                      className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] overflow-hidden"
                    >
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => setExpandedRunbookId(open ? null : step.id)}
                        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-xs font-medium text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--uf-focus)]"
                      >
                        <span>{step.title}</span>
                        {open ? (
                          <ChevronDown className="w-4 h-4 text-[var(--uf-accent-bright)] shrink-0" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-[var(--uf-text-muted)] shrink-0" />
                        )}
                      </button>
                      {open && (
                        <div className="px-3.5 pb-3 pt-1 text-xs text-[var(--uf-text-secondary)] border-t border-[var(--uf-border)]/60">
                          {step.detail}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </SectionCard>

            <SectionCard
              title={
                <span className="inline-flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-[var(--uf-accent-bright)]" />
                  <span>Per-City Multi-City Expansion Readiness</span>
                </span>
              }
              subtitle="Only Bhopal is operationally active; Indore and Jaipur remain isolated test fixtures."
            >
              <div className="space-y-2.5">
                {expansionCities.map(({ city, stage, readyPct, isOperational, note }) => (
                  <div
                    key={city.cityId}
                    className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-semibold text-[var(--uf-text-primary)]">
                        {city.displayName}{' '}
                        <span className="font-mono text-[11px] text-[var(--uf-text-muted)]">({city.cityId})</span>
                      </div>
                      <ProvenanceChip
                        kind={isOperational ? 'OSM' : 'TEST_FIXTURE'}
                        labelOverride={stage}
                      />
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-[var(--uf-card)] overflow-hidden">
                      <div
                        className={`h-full ${isOperational ? 'bg-[#22C55E]' : 'bg-[#F59E0B]'}`}
                        style={{ width: `${readyPct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] font-mono text-[var(--uf-text-secondary)]">
                      <span>
                        {city.intersections.length} junctions · {city.segments.length} segments · {city.corridors.length} corridors
                      </span>
                      <span>{readyPct}% gate</span>
                    </div>
                    <p className="text-[11px] text-[var(--uf-text-secondary)]">{note}</p>
                  </div>
                ))}
              </div>
            </SectionCard>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmDeleteReportId !== null}
        title="Delete Pilot Evaluation Report"
        description={`Remove pilot evaluation report #${confirmDeleteReportId ?? ''} from Cloud SQL? This audit-logged deletion cannot be undone.`}
        confirmLabel={busy?.startsWith('del-rep-') ? 'Deleting...' : 'Delete Report'}
        busy={busy?.startsWith('del-rep-') ?? false}
        onCancel={() => setConfirmDeleteReportId(null)}
        onConfirm={() => {
          if (confirmDeleteReportId !== null) {
            void handleDeleteReport(confirmDeleteReportId);
          }
        }}
      />
    </div>
  );
}
