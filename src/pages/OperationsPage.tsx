import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Activity,
  Database,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  CHART_THEME,
  CollapsibleDetails,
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
  StatusBadge,
  TABLE_HEAD_CLS,
  TABLE_TD_CLS,
  TABLE_TH_CLS,
  TABLE_TR_CLS,
  type StatusTone,
} from '../components/ui/ControlRoomPrimitives.tsx';
import { useToast } from '../components/ui/ToastProvider.tsx';
import {
  acknowledgeAlertApi,
  fetchAuditLogsApi,
  fetchBackupReadinessApi,
  fetchCentralSystemHealthApi,
  fetchOperationalAlertsApi,
  fetchOperationalErrorsApi,
  fetchOperationalMetricsApi,
  fetchOperationalThresholdsApi,
  resolveAlertApi,
  resolveOperationalErrorApi,
  updateOperationalThresholdsApi,
  verifyAdminAccessApi,
  verifyAuthSessionApi,
} from '../services/api.ts';
import type {
  AlertThresholdConfig,
  AuditLogRecord,
  AuthSessionVerificationDto,
  BackupReadinessReport,
  CentralSystemHealthReport,
  OperationalAlertRecord,
  OperationalErrorRecord,
  PerformanceMetricsSummary,
  ProductionReadinessStatusTag,
} from '../operations/types.ts';

import {
  evaluateNetworkDataQuality,
  type HealthCheckStatus,
} from '../intelligence/dataQuality.ts';
import type { BhopalNetworkGraph, SimulationSnapshot } from '../types/traffic.ts';

interface OperationsPageProps {
  user: User | null;
  userRole?: 'admin' | 'operator';
  network?: BhopalNetworkGraph | null;
  snapshot?: SimulationSnapshot | null;
  wsConnected?: boolean;
  telemetryAgeSec?: number;
  isTelemetryStale?: boolean;
  historyLength?: number;
}

type OpsTab = 'health' | 'data_quality' | 'trends' | 'alerts_errors' | 'audit' | 'backup';

function dqTone(status: HealthCheckStatus): StatusTone {
  if (status === 'Healthy') return 'good';
  if (status === 'Warning') return 'warning';
  return 'neutral';
}

function statusTone(status: string): StatusTone {
  if (status === 'healthy' || status === 'resolved') return 'good';
  if (status === 'degraded' || status === 'acknowledged' || status === 'warning') {
    return 'warning';
  }
  return 'critical';
}

function readinessTone(tag: ProductionReadinessStatusTag): StatusTone {
  if (tag === 'VERIFIED') return 'good';
  if (tag === 'SIMULATED' || tag === 'MANUAL VERIFICATION REQUIRED') return 'warning';
  if (tag === 'IMPORTED_DATASET' || tag === 'BLOCKED FOR SAFETY') return 'info';
  if (tag === 'NOT RUN') return 'neutral';
  return 'critical';
}

const HUMAN_AUTH_CHECKLIST_ITEMS = [
  {
    id: 'oauth-signin',
    label: 'Google OAuth Sign-In popup completes without cross-origin or popup-blocked errors',
  },
  {
    id: 'session-reload',
    label: 'Reloading browser retains Firebase session and fetches user role from Cloud SQL',
  },
  {
    id: 'rbac-boundary',
    label: 'Operator vs Admin RBAC check enforces 403 on admin-only routes for non-admin accounts',
  },
  {
    id: 'signout-revoke',
    label: 'Signing out clears protected state and returns 401 on subsequent /api/db/* requests',
  },
] as const;

const RESPONSIVE_VIEWPORT_CHECKLIST_ITEMS = [
  { id: 'vp-390', label: '390×844 (Mobile): Navigation drawer, map fit, and tables scroll cleanly without overflow' },
  { id: 'vp-768', label: '768×1024 (Tablet): Split map/inspector stacks cleanly without clipped controls' },
  { id: 'vp-1024', label: '1024×768 (Compact Desktop): Sidebar, charts, and Pilot review panels remain legible' },
  { id: 'vp-1440', label: '1440×900 (Standard Command): Leaflet tiles fill map panel with aligned traffic overlays' },
  { id: 'vp-1920', label: '1920×1080 (Large Wallboard): High-density KPIs and readiness matrix maintain hierarchy' },
] as const;

const CHECKLIST_STORAGE_KEY = 'urbanflow_phase14_human_checklist_v1';

export function OperationsPage({
  user,
  userRole = 'operator',
  network = null,
  snapshot = null,
  wsConnected = false,
  telemetryAgeSec = 0,
  isTelemetryStale = false,
  historyLength = 0,
}: OperationsPageProps) {
  const { pushToast } = useToast();
  const dataQualityReport = useMemo(
    () =>
      evaluateNetworkDataQuality(network, snapshot, {
        wsConnected,
        telemetryAgeSec,
        isTelemetryStale,
        historyLength,
      }),
    [network, snapshot, wsConnected, telemetryAgeSec, isTelemetryStale, historyLength],
  );
  const [activeTab, setActiveTab] = useState<OpsTab>('health');
  const [healthReport, setHealthReport] = useState<CentralSystemHealthReport | null>(null);
  const [metricsSummary, setMetricsSummary] = useState<PerformanceMetricsSummary | null>(null);
  const [backupReport, setBackupReport] = useState<BackupReadinessReport | null>(null);
  const [alerts, setAlerts] = useState<OperationalAlertRecord[]>([]);
  const [errors, setErrors] = useState<OperationalErrorRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [thresholds, setThresholds] = useState<AlertThresholdConfig | null>(null);
  const dirtyThresholdsRef = useRef(false);
  const [auditQuery, setAuditQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [authProbe, setAuthProbe] = useState<AuthSessionVerificationDto | null>(null);
  const [adminCheckSummary, setAdminCheckSummary] = useState<string | null>(null);
  const [humanChecks, setHumanChecks] = useState<Record<string, boolean>>(() => {
    try {
      const raw = window.localStorage.getItem(CHECKLIST_STORAGE_KEY);
      if (raw) return JSON.parse(raw) as Record<string, boolean>;
    } catch {
      // ignore storage failure
    }
    return {};
  });

  const toggleHumanCheck = (id: string) => {
    setHumanChecks((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        window.localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage failure
      }
      return next;
    });
  };

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setErrorMsg(null);
      }
      try {
        const [h, m, b] = await Promise.all([
          fetchCentralSystemHealthApi(),
          fetchOperationalMetricsApi(),
          fetchBackupReadinessApi(),
        ]);
        setHealthReport(h);
        setMetricsSummary(m);
        setBackupReport(b);

        if (user) {
          const [al, er, au, th] = await Promise.all([
            fetchOperationalAlertsApi(),
            fetchOperationalErrorsApi(),
            fetchAuditLogsApi(),
            fetchOperationalThresholdsApi(),
          ]);
          setAlerts(al.alerts);
          setErrors(er.errors);
          setAuditLogs(au.logs);
          if (!dirtyThresholdsRef.current || !silent) {
            setThresholds(th.thresholds);
            if (!silent) dirtyThresholdsRef.current = false;
          }
        }
      } catch (err: unknown) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load operations telemetry');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [user],
  );

  useEffect(() => {
    void loadAll(false);
    const timer = window.setInterval(() => {
      void loadAll(true);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [loadAll]);

  const handleAckAlert = async (id: number) => {
    setBusyAction(`ack-${id}`);
    setErrorMsg(null);
    try {
      await acknowledgeAlertApi(id);
      const msg = `Alert #${id} acknowledged and logged in audit trail.`;
      setFeedback(msg);
      pushToast({ tone: 'success', title: `Alert #${id} acknowledged` });
      await loadAll();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to acknowledge alert';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Acknowledge failed', detail: msg });
    } finally {
      setBusyAction(null);
    }
  };

  const handleResolveAlert = async (id: number) => {
    setBusyAction(`resolve-${id}`);
    setErrorMsg(null);
    try {
      await resolveAlertApi(id);
      const msg = `Alert #${id} resolved and logged in audit trail.`;
      setFeedback(msg);
      pushToast({ tone: 'success', title: `Alert #${id} resolved` });
      await loadAll();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to resolve alert';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Resolve failed', detail: msg });
    } finally {
      setBusyAction(null);
    }
  };

  const handleResolveError = async (id: number) => {
    setBusyAction(`err-${id}`);
    setErrorMsg(null);
    try {
      await resolveOperationalErrorApi(id);
      setFeedback(`Operational error #${id} marked resolved.`);
      pushToast({ tone: 'success', title: `Error #${id} resolved` });
      await loadAll();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to resolve error';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Error update failed', detail: msg });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveThresholds = async () => {
    if (!thresholds) return;
    setBusyAction('save-thresholds');
    setErrorMsg(null);
    setFeedback(null);
    try {
      const res = await updateOperationalThresholdsApi(thresholds);
      setThresholds(res.thresholds);
      dirtyThresholdsRef.current = false;
      setFeedback('Alert threshold policy updated in Cloud SQL.');
      pushToast({ tone: 'success', title: 'Alert thresholds saved to Cloud SQL' });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save thresholds';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Save failed', detail: msg });
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyServerAuth = async () => {
    setBusyAction('verify-auth');
    setErrorMsg(null);
    setFeedback(null);
    try {
      const sessionRes = await verifyAuthSessionApi();
      setAuthProbe(sessionRes);
      try {
        const adminRes = await verifyAdminAccessApi();
        setAdminCheckSummary(
          `HTTP 200 Allowed (${adminRes.role.toUpperCase()} verified at ${new Date(adminRes.checkedAtIso).toLocaleTimeString()})`,
        );
      } catch (adminErr: unknown) {
        setAdminCheckSummary(
          adminErr instanceof Error
            ? `RBAC Denied for role "${sessionRes.role}": ${adminErr.message}`
            : 'RBAC Denied (403)',
        );
      }
      const msg = `Server verified Firebase ID token for ${sessionRes.email ?? sessionRes.uid} (${sessionRes.role}).`;
      setFeedback(msg);
      pushToast({ tone: 'success', title: 'Firebase & RBAC verified', detail: `${sessionRes.role.toUpperCase()} role` });
    } catch (err: unknown) {
      setAuthProbe(null);
      setAdminCheckSummary(null);
      const msg = err instanceof Error ? err.message : 'Server auth verification failed';
      setErrorMsg(msg);
      pushToast({ tone: 'error', title: 'Auth verification failed', detail: msg });
    } finally {
      setBusyAction(null);
    }
  };

  const trendData = (metricsSummary?.trends ?? []).map((t) => ({
    time: new Date(t.timestampIso).toLocaleTimeString([], {
      minute: '2-digit',
      second: '2-digit',
    }),
    apiP95: t.apiP95LatencyMs,
    simTick: t.simTickDurationMs,
    dbLatency: t.dbQueryLatencyMs ?? 0,
    rssMb: t.memoryRssMb,
    wsClients: t.wsActiveClients,
  }));

  const openAlertsCount = alerts.filter((a) => a.status !== 'resolved').length;
  const unresolvedErrorsCount = errors.filter((e) => !e.resolved).length;

  const filteredAuditLogs = auditQuery.trim()
    ? auditLogs.filter((log) => {
        const q = auditQuery.trim().toLowerCase();
        return (
          log.actorEmail.toLowerCase().includes(q) ||
          log.action.toLowerCase().includes(q) ||
          log.entityType.toLowerCase().includes(q) ||
          log.summary.toLowerCase().includes(q)
        );
      })
    : auditLogs;

  return (
    <div className="space-y-6">
      <PageHeader
        title="System Health"
        description="Check whether the server, live traffic stream, and database are working normally, and review recent alerts or errors."
        meta={
          <>
            <span>Running {healthReport?.uptimeSeconds ?? 0}s</span>
            <span aria-hidden="true">·</span>
            <span>Access: {user ? (userRole === 'admin' ? 'Admin' : 'Operator') : 'View Only'}</span>
            <span aria-hidden="true">·</span>
            <span>{healthReport?.subsystems.filter((s) => s.status === 'healthy').length ?? 0}/{healthReport?.subsystems.length ?? 9} services healthy</span>
          </>
        }
        badges={<ProvenanceChip kind="DB" labelOverride="System Monitor" />}
        actions={
          <button
            type="button"
            onClick={() => void loadAll(false)}
            disabled={loading}
            className={BUTTON_SECONDARY}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Status</span>
          </button>
        }
      />

      <OperatorSummaryBar
        tone={
          healthReport?.overallStatus === 'unavailable'
            ? 'critical'
            : healthReport?.overallStatus === 'degraded' || (user && (openAlertsCount > 0 || unresolvedErrorsCount > 0))
              ? 'warning'
              : 'good'
        }
        happening={
          healthReport?.overallStatus === 'healthy'
            ? 'All monitored system services are healthy.'
            : healthReport?.overallStatus === 'degraded'
              ? 'One or more services are running slower than usual.'
              : healthReport?.overallStatus === 'unavailable'
                ? 'One or more critical services are offline.'
                : 'Checking system status...'
        }
        where={`${healthReport?.subsystems.filter((s) => s.status === 'healthy').length ?? 0} of ${healthReport?.subsystems.length ?? 9} services report Healthy.${user ? ` ${openAlertsCount} open alert(s).` : ''}`}
        nextStep={
          user && openAlertsCount > 0
            ? 'Open the Alerts & Errors tab to review and clear open items.'
            : 'No action needed unless a service card below turns Warning or Offline.'
        }
      />

      {errorMsg && <NoticeBanner tone="error">{errorMsg}</NoticeBanner>}

      {feedback && <NoticeBanner tone="success">{feedback}</NoticeBanner>}

      {/* Top KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
        <KpiCard
          label="Overall Status"
          value={
            healthReport?.overallStatus === 'healthy'
              ? 'Healthy'
              : healthReport?.overallStatus === 'degraded'
                ? 'Warning'
                : healthReport?.overallStatus === 'unavailable'
                  ? 'Offline'
                  : '—'
          }
          tone={
            healthReport?.overallStatus === 'degraded'
              ? 'warning'
              : healthReport?.overallStatus === 'unavailable'
                ? 'critical'
                : 'good'
          }
          subtext={`${healthReport?.subsystems.filter((s) => s.status === 'healthy').length ?? 0}/${healthReport?.subsystems.length ?? 9} healthy`}
        />

        <KpiCard
          label="Response Time"
          value={`${metricsSummary?.aggregates.apiP95LatencyMs ?? 0} ms`}
          subtext={`${metricsSummary?.aggregates.totalApiRequests ?? 0} requests · ${metricsSummary?.aggregates.apiErrorRatePct ?? 0}% errors`}
        />

        <KpiCard
          label="Database Speed"
          value={
            metricsSummary?.latest.dbQueryLatencyMs !== null &&
            metricsSummary?.latest.dbQueryLatencyMs !== undefined
              ? `${metricsSummary.latest.dbQueryLatencyMs} ms`
              : '—'
          }
          subtext={`${metricsSummary?.latest.dbPoolTotal ?? 0} connections`}
        />

        <KpiCard
          label="Processing Time"
          value={`${metricsSummary?.aggregates.avgSimTickDurationMs ?? 0} ms`}
          subtext={`Memory ${metricsSummary?.aggregates.currentRssMb ?? 0} MB · CPU ${metricsSummary?.aggregates.currentCpuPct ?? 0}%`}
        />

        <KpiCard
          label="Open Alerts / Errors"
          value={user ? `${openAlertsCount} / ${unresolvedErrorsCount}` : 'Sign in'}
          tone={user && (openAlertsCount > 0 || unresolvedErrorsCount > 0) ? 'warning' : 'default'}
          subtext={user ? 'Open alerts / errors to fix' : 'Sign in to view alerts'}
        />
      </div>

      {/* Navigation Tabs */}
      <SegmentedTabs<OpsTab>
        ariaLabel="System Health sections"
        value={activeTab}
        onChange={setActiveTab}
        items={[
          { id: 'health', label: 'Service Status' },
          { id: 'data_quality', label: `Data Quality (${dataQualityReport.overallStatus})` },
          { id: 'trends', label: 'Speed Trends' },
          { id: 'alerts_errors', label: `Alerts & Errors (${openAlertsCount + unresolvedErrorsCount})` },
          { id: 'audit', label: 'Activity Log' },
          { id: 'backup', label: 'Backup Status' },
        ]}
      />

      {/* Tab 1: Central Subsystem Health */}
      {activeTab === 'health' && (
        <div className="space-y-5">
          <SectionCard
            title={
              <span className="inline-flex items-center gap-2">
                <Server className="w-4 h-4 text-[var(--uf-accent-bright)]" />
                <span>Measured Subsystem Health Matrix</span>
              </span>
            }
            right={
              <span className="text-[11px] font-mono text-[var(--uf-text-muted)]">
                {healthReport?.measuredAtIso ?? ''}
              </span>
            }
          >
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {(healthReport?.subsystems ?? []).map((sub) => (
                <div
                  key={sub.key}
                  className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--uf-text-primary)]">{sub.label}</span>
                    <StatusBadge tone={statusTone(sub.status)} className="text-[11px]">
                      {sub.status === 'healthy' ? 'Healthy' : sub.status === 'degraded' ? 'Warning' : 'Offline'}
                    </StatusBadge>
                  </div>
                  <p className="text-xs text-[var(--uf-text-secondary)] leading-relaxed">{sub.detail}</p>
                  {sub.latencyMs !== null && (
                    <div className="text-[11px] font-mono tabular-nums text-[var(--uf-text-muted)]">
                      Response time: {sub.latencyMs} ms
                    </div>
                  )}
                </div>
              ))}
            </div>
          </SectionCard>

          {healthReport?.operationalReadiness && (
            <CollapsibleDetails
              title="Advanced Readiness & Technical Verification Matrix"
              subtitle={`City: ${healthReport.operationalReadiness.activeCityId} · Data age: ${healthReport.operationalReadiness.dataFreshnessSec}s`}
              defaultOpen={false}
            >
              <DataTableContainer>
                <table className="w-full text-left text-xs">
                  <thead className={TABLE_HEAD_CLS}>
                    <tr>
                      <th className={TABLE_TH_CLS}>Capability &amp; Limitation</th>
                      <th className={TABLE_TH_CLS}>Status</th>
                      <th className={TABLE_TH_CLS}>Verification Method &amp; Evidence</th>
                      <th className={TABLE_TH_CLS}>Last Verified</th>
                      <th className={TABLE_TH_CLS}>Required Next Action</th>
                    </tr>
                  </thead>
                  <tbody className="align-top">
                    {healthReport.operationalReadiness.checks.map((item) => (
                      <tr key={item.key} className={TABLE_TR_CLS}>
                        <td className={`${TABLE_TD_CLS} min-w-[220px]`}>
                          <div className="font-semibold text-[var(--uf-text-primary)]">{item.label}</div>
                          <div className="text-[11px] text-[var(--uf-text-secondary)] mt-0.5">{item.detail}</div>
                          <div className="text-[11px] text-[var(--uf-text-muted)] mt-1">
                            Limitation: {item.knownLimitation}
                          </div>
                        </td>
                        <td className={`${TABLE_TD_CLS} whitespace-nowrap`}>
                          <StatusBadge tone={readinessTone(item.statusTag)} className="font-mono text-[10px] font-semibold">
                            {item.statusTag}
                          </StatusBadge>
                        </td>
                        <td className={`${TABLE_TD_CLS} min-w-[200px]`}>
                          <div className="text-[var(--uf-text-primary)]">{item.verificationMethod}</div>
                          <div className="text-[11px] font-mono text-[var(--uf-text-muted)] mt-0.5">
                            {item.evidenceReference}
                          </div>
                        </td>
                        <td className={`${TABLE_TD_CLS} font-mono text-[11px] text-[var(--uf-text-secondary)] tabular-nums whitespace-nowrap`}>
                          {item.lastVerifiedAtIso
                            ? new Date(item.lastVerifiedAtIso).toLocaleTimeString()
                            : 'Not executed'}
                        </td>
                        <td className={`${TABLE_TD_CLS} text-[11px] text-[var(--uf-text-secondary)] min-w-[180px]`}>
                          {item.requiredNextAction}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableContainer>
            </CollapsibleDetails>
          )}

          {/* Human-Assisted Auth, RBAC & Multi-Viewport Verification Checklists */}
          <CollapsibleDetails
            title="Manual Sign-In & Screen Size Checklists"
            subtitle="Optional sign-off checklists saved in your browser"
            defaultOpen={false}
          >
            <div className="flex justify-end">
              <button
                type="button"
                disabled={!user || busyAction === 'verify-auth'}
                onClick={() => void handleVerifyServerAuth()}
                className={BUTTON_PRIMARY}
              >
                {busyAction === 'verify-auth'
                  ? 'Checking...'
                  : user
                    ? 'Check My Account & Role'
                    : 'Sign In to Check Account'}
              </button>
            </div>
            {authProbe && (
              <div className="rounded-lg bg-[var(--uf-bg)] border border-[#22C55E]/40 p-3 text-xs grid grid-cols-1 md:grid-cols-3 gap-2 font-mono">
                <div>
                  <span className="text-[var(--uf-text-secondary)]">Account: </span>
                  <span className="text-[var(--uf-good-fg)]">{authProbe.email ?? authProbe.uid}</span>
                </div>
                <div>
                  <span className="text-[var(--uf-text-secondary)]">Resolved DB Role: </span>
                  <span className="text-[var(--uf-text-primary)] uppercase">{authProbe.role}</span>
                </div>
                <div>
                  <span className="text-[var(--uf-text-secondary)]">Admin Gate: </span>
                  <span className="text-[var(--uf-text-primary)]">{adminCheckSummary ?? 'Checked'}</span>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
              <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--uf-text-primary)]">
                    Firebase OAuth &amp; RBAC Lifecycle
                  </span>
                  <span className="font-mono text-[10px] text-[var(--uf-warning-fg)]">
                    MANUAL VERIFICATION REQUIRED
                  </span>
                </div>
                <div className="space-y-2">
                  {HUMAN_AUTH_CHECKLIST_ITEMS.map((item) => (
                    <label
                      key={item.id}
                      className="flex items-start gap-2.5 text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(humanChecks[item.id])}
                        onChange={() => toggleHumanCheck(item.id)}
                        className="mt-0.5 rounded border-[var(--uf-border)] bg-[var(--uf-raised)] accent-[var(--uf-primary)]"
                      />
                      <span>{item.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--uf-text-primary)]">
                    Multi-Viewport Responsive UI Audit
                  </span>
                  <span className="font-mono text-[10px] text-[var(--uf-text-muted)]">NOT RUN (Automated)</span>
                </div>
                <div className="space-y-2">
                  {RESPONSIVE_VIEWPORT_CHECKLIST_ITEMS.map((item) => (
                    <label
                      key={item.id}
                      className="flex items-start gap-2.5 text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(humanChecks[item.id])}
                        onChange={() => toggleHumanCheck(item.id)}
                        className="mt-0.5 rounded border-[var(--uf-border)] bg-[var(--uf-raised)] accent-[var(--uf-primary)]"
                      />
                      <span>{item.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          </CollapsibleDetails>
        </div>
      )}

      {/* Tab 2: Historical Performance Trends */}
      {activeTab === 'trends' && (
        <SectionCard
          title={
            <span className="inline-flex items-center gap-2">
              <Activity className="w-4 h-4 text-[var(--uf-accent-bright)]" />
              <span>Runtime Latency &amp; Memory Telemetry (5s Sampling Ring Buffer)</span>
            </span>
          }
          right={
            <div className="text-xs font-mono tabular-nums text-[var(--uf-text-secondary)]">
              WS connections: {metricsSummary?.aggregates.wsTotalConnections ?? 0} · Reconnects:{' '}
              {metricsSummary?.aggregates.wsTotalReconnects ?? 0}
            </div>
          }
        >
          {trendData.length === 0 ? (
            <EmptyState
              title="Collecting speed samples"
              description="Initial 5-second server speed and memory samples are being recorded. Click Refresh Status shortly."
            />
          ) : (
            <div className="h-72 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={trendData}>
                  <CartesianGrid strokeDasharray="3 3" stroke={CHART_THEME.gridStroke} />
                  <XAxis dataKey="time" stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                  <YAxis stroke={CHART_THEME.axisStroke} tick={CHART_THEME.axisTick} />
                  <Tooltip contentStyle={CHART_THEME.tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Line type="monotone" dataKey="apiP95" name="API P95 (ms)" stroke={CHART_THEME.colors.cyan} strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="simTick" name="Sim Tick (ms)" stroke={CHART_THEME.colors.green} strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="dbLatency" name="DB Probe (ms)" stroke={CHART_THEME.colors.amber} strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </SectionCard>
      )}

      {/* Tab 3: Alerts, Thresholds & Scrubbed Errors */}
      {activeTab === 'alerts_errors' && (
        <div className="space-y-6">
          {!user ? (
            <SectionCard>
              <p className="text-xs text-[var(--uf-text-secondary)]">
                Sign in via Firebase Authentication in the top bar to inspect Cloud SQL operational alerts, threshold policies, and scrubbed error records.
              </p>
            </SectionCard>
          ) : (
            <>
              <SectionCard
                title="Active & Historical Operational Alerts"
                right={
                  <span className="text-[11px] text-[var(--uf-text-secondary)] font-mono tabular-nums">
                    {alerts.length} alert record(s)
                  </span>
                }
              >
                {alerts.length === 0 ? (
                  <EmptyState
                    title="No operational threshold breaches"
                    description="All monitored API latency, WebSocket disconnect, and Cloud SQL probe thresholds are within configured bounds."
                  />
                ) : (
                  <DataTableContainer>
                    <table className="w-full text-left text-xs">
                      <thead className={TABLE_HEAD_CLS}>
                        <tr>
                          <th className={TABLE_TH_CLS}>Rule / Component</th>
                          <th className={TABLE_TH_CLS}>Severity</th>
                          <th className={TABLE_TH_CLS}>Status</th>
                          <th className={TABLE_TH_CLS}>Measured vs Threshold</th>
                          <th className={`${TABLE_TH_CLS} text-right`}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {alerts.map((al) => (
                          <tr key={al.id} className={TABLE_TR_CLS}>
                            <td className={TABLE_TD_CLS}>
                              <div className="font-medium text-[var(--uf-text-primary)]">{al.title}</div>
                              <div className="text-[11px] text-[var(--uf-text-secondary)]">{al.message}</div>
                            </td>
                            <td className={TABLE_TD_CLS}>
                              <StatusBadge tone={statusTone(al.severity)} className="font-mono uppercase text-[10px]">
                                {al.severity}
                              </StatusBadge>
                            </td>
                            <td className={TABLE_TD_CLS}>
                              <StatusBadge tone={statusTone(al.status)} className="font-mono uppercase text-[10px]">
                                {al.status}
                              </StatusBadge>
                            </td>
                            <td className={`${TABLE_TD_CLS} font-mono tabular-nums`}>
                              {al.measuredValue ?? '—'} / {al.thresholdValue ?? '—'}
                            </td>
                            <td className={`${TABLE_TD_CLS} text-right space-x-2 whitespace-nowrap`}>
                              {al.status === 'open' && (
                                <button
                                  type="button"
                                  disabled={busyAction === `ack-${al.id}`}
                                  onClick={() => void handleAckAlert(al.id)}
                                  className={BUTTON_SECONDARY}
                                >
                                  Acknowledge
                                </button>
                              )}
                              {al.status !== 'resolved' && (
                                <button
                                  type="button"
                                  disabled={busyAction === `resolve-${al.id}`}
                                  onClick={() => void handleResolveAlert(al.id)}
                                  className="inline-flex items-center justify-center gap-1.5 min-h-[34px] px-3 py-1.5 rounded-lg border border-[#22C55E]/50 bg-[#22C55E]/15 hover:bg-[#22C55E]/25 text-[var(--uf-good-fg)] text-xs font-medium transition-colors duration-150 whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22C55E]"
                                >
                                  Resolve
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

              {thresholds && (
                <SectionCard
                  title="Configurable Alert Thresholds"
                  right={
                    <span className="text-[11px] text-[var(--uf-text-secondary)]">
                      {userRole === 'admin'
                        ? 'Administrator edit enabled'
                        : 'Read-only (admin role required to modify)'}
                    </span>
                  }
                >
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                    <label className="space-y-1">
                      <span className="text-[var(--uf-text-secondary)] block">Max DB Latency (ms)</span>
                      <input
                        type="number"
                        disabled={userRole !== 'admin'}
                        value={thresholds.maxDbLatencyMs}
                        onChange={(e) => {
                          dirtyThresholdsRef.current = true;
                          setThresholds({ ...thresholds, maxDbLatencyMs: Number(e.target.value) });
                        }}
                        className={`${INPUT_CLS} font-mono tabular-nums`}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[var(--uf-text-secondary)] block">Max WS Disconnects/min</span>
                      <input
                        type="number"
                        disabled={userRole !== 'admin'}
                        value={thresholds.maxWsDisconnectsPerMinute}
                        onChange={(e) => {
                          dirtyThresholdsRef.current = true;
                          setThresholds({
                            ...thresholds,
                            maxWsDisconnectsPerMinute: Number(e.target.value),
                          });
                        }}
                        className={`${INPUT_CLS} font-mono tabular-nums`}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[var(--uf-text-secondary)] block">Max Prediction MAE</span>
                      <input
                        type="number"
                        step="0.5"
                        disabled={userRole !== 'admin'}
                        value={thresholds.maxPredictionMae}
                        onChange={(e) => {
                          dirtyThresholdsRef.current = true;
                          setThresholds({ ...thresholds, maxPredictionMae: Number(e.target.value) });
                        }}
                        className={`${INPUT_CLS} font-mono tabular-nums`}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[var(--uf-text-secondary)] block">Max Sim Tick (ms)</span>
                      <input
                        type="number"
                        disabled={userRole !== 'admin'}
                        value={thresholds.maxSimTickDurationMs}
                        onChange={(e) => {
                          dirtyThresholdsRef.current = true;
                          setThresholds({
                            ...thresholds,
                            maxSimTickDurationMs: Number(e.target.value),
                          });
                        }}
                        className={`${INPUT_CLS} font-mono tabular-nums`}
                      />
                    </label>
                  </div>
                  {userRole === 'admin' && (
                    <button
                      type="button"
                      disabled={busyAction === 'save-thresholds'}
                      onClick={() => void handleSaveThresholds()}
                      className={BUTTON_PRIMARY}
                    >
                      Save Threshold Policy
                    </button>
                  )}
                </SectionCard>
              )}

              <SectionCard
                title={
                  <span className="inline-flex items-center gap-2">
                    <Terminal className="w-4 h-4 text-[var(--uf-warning-fg)]" />
                    <span>Structured Error Tracker (Credentials &amp; Tokens Scrubbed)</span>
                  </span>
                }
              >
                {errors.length === 0 ? (
                  <p className="text-xs text-[var(--uf-text-secondary)]">No scrubbed operational errors recorded.</p>
                ) : (
                  <div className="space-y-2">
                    {errors.map((err) => (
                      <div
                        key={err.id}
                        className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 font-mono">
                            <StatusBadge tone={statusTone(err.severity)} className="uppercase text-[10px]">
                              {err.severity}
                            </StatusBadge>
                            <span className="text-[var(--uf-text-primary)]">{err.component}</span>
                            <span className="text-[var(--uf-text-muted)]">{err.errorCode}</span>
                            <span className="text-[var(--uf-text-muted)] tabular-nums">×{err.occurrenceCount}</span>
                          </div>
                          <div className="text-[var(--uf-text-primary)] break-words">{err.message}</div>
                          <div className="text-[11px] font-mono text-[var(--uf-text-muted)] tabular-nums">
                            {err.endpoint ? `${err.httpMethod ?? 'REQ'} ${err.endpoint} · ` : ''}
                            Last: {new Date(err.lastOccurredAt).toLocaleString()}
                          </div>
                        </div>
                        {!err.resolved ? (
                          <button
                            type="button"
                            disabled={busyAction === `err-${err.id}`}
                            onClick={() => void handleResolveError(err.id)}
                            className={BUTTON_SECONDARY}
                          >
                            Mark Resolved
                          </button>
                        ) : (
                          <StatusBadge tone="good" className="font-mono text-[10px]">
                            RESOLVED
                          </StatusBadge>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </SectionCard>
            </>
          )}
        </div>
      )}

      {/* Tab 4: Role-Scoped Cloud SQL Audit Log */}
      {activeTab === 'audit' && (
        <SectionCard
          title={
            <span className="inline-flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[var(--uf-good-fg)]" />
              <span>Cloud SQL Audit Log ({userRole === 'admin' ? 'All Operators' : 'My Operator Scope'})</span>
            </span>
          }
          right={
            <div className="flex flex-wrap items-center gap-3">
              {user && auditLogs.length > 0 && (
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[var(--uf-text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={auditQuery}
                    onChange={(e) => setAuditQuery(e.target.value)}
                    placeholder="Filter actor, action, entity..."
                    className={`${INPUT_CLS} pl-8 w-full sm:w-56`}
                  />
                </div>
              )}
              <span className="text-[11px] font-mono text-[var(--uf-text-secondary)]">
                {filteredAuditLogs.length} / {auditLogs.length} event(s)
              </span>
            </div>
          }
        >
          {!user ? (
            <p className="text-xs text-[var(--uf-text-secondary)]">
              Sign in to inspect your role-scoped Cloud SQL audit trail.
            </p>
          ) : auditLogs.length === 0 ? (
            <p className="text-xs text-[var(--uf-text-secondary)]">
              No persisted operational or governance audit events recorded yet.
            </p>
          ) : filteredAuditLogs.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--uf-text-secondary)] space-y-2">
              <div>No audit events match "{auditQuery}".</div>
              <button
                type="button"
                onClick={() => setAuditQuery('')}
                className="text-[var(--uf-accent-bright)] hover:underline"
              >
                Clear search
              </button>
            </div>
          ) : (
            <DataTableContainer>
              <table className="w-full text-left text-xs">
                <thead className={TABLE_HEAD_CLS}>
                  <tr>
                    <th className={TABLE_TH_CLS}>Timestamp</th>
                    <th className={TABLE_TH_CLS}>Actor</th>
                    <th className={TABLE_TH_CLS}>Action</th>
                    <th className={TABLE_TH_CLS}>Entity</th>
                    <th className={TABLE_TH_CLS}>Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAuditLogs.map((log) => (
                    <tr key={log.id} className={TABLE_TR_CLS}>
                      <td className={`${TABLE_TD_CLS} font-mono tabular-nums text-[var(--uf-text-secondary)] whitespace-nowrap`}>
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                      <td className={TABLE_TD_CLS}>
                        {log.actorEmail}{' '}
                        <span className="font-mono text-[11px] text-[var(--uf-text-muted)]">({log.actorRole})</span>
                      </td>
                      <td className={`${TABLE_TD_CLS} font-mono text-[var(--uf-accent-bright)]`}>{log.action}</td>
                      <td className={`${TABLE_TD_CLS} font-mono text-[var(--uf-text-secondary)]`}>
                        {log.entityType}
                        {log.entityId ? `#${log.entityId}` : ''}
                      </td>
                      <td className={TABLE_TD_CLS}>{log.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableContainer>
          )}
        </SectionCard>
      )}

      {/* Tab 5: Backup & Recovery Readiness */}
      {activeTab === 'backup' && (
        <SectionCard
          title={
            <span className="inline-flex items-center gap-2">
              <Database className="w-4 h-4 text-[var(--uf-good-fg)]" />
              <span>Cloud SQL PostgreSQL Backup &amp; Recovery Readiness (Read-Only Probe)</span>
            </span>
          }
          right={
            <span className="text-[11px] font-mono tabular-nums text-[var(--uf-text-muted)]">
              {backupReport?.checkedAtIso ?? ''}
            </span>
          }
        >
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-xs">
            <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-4 space-y-1">
              <div className="text-[var(--uf-text-secondary)]">Database &amp; Engine</div>
              <div className="font-mono text-[var(--uf-text-primary)] font-semibold">
                {backupReport?.databaseName ?? 'Unavailable'}
              </div>
              <div className="text-[11px] text-[var(--uf-text-muted)] truncate">
                {backupReport?.postgresVersion ?? backupReport?.probeWarning ?? ''}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-4 space-y-1">
              <div className="text-[var(--uf-text-secondary)]">Size &amp; WAL State</div>
              <div className="font-mono tabular-nums text-[var(--uf-text-primary)] font-semibold">
                {backupReport?.databaseSizeBytes !== null &&
                backupReport?.databaseSizeBytes !== undefined
                  ? `${(backupReport.databaseSizeBytes / (1024 * 1024)).toFixed(2)} MB`
                  : '—'}
              </div>
              <div className="text-[11px] text-[var(--uf-text-secondary)]">
                Standby: {String(backupReport?.inRecoveryMode ?? 'unknown')} · WAL:{' '}
                {backupReport?.walLevel ?? 'restricted'}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-4 space-y-1">
              <div className="text-[var(--uf-text-secondary)]">Backup &amp; PITR Evidence</div>
              <div className="font-mono text-[var(--uf-error-fg)] font-semibold">
                Backup: {backupReport?.lastVerifiedBackupStatus ?? 'UNAVAILABLE'}
              </div>
              <div className="text-[11px] text-[var(--uf-text-secondary)]">
                Config: {backupReport?.backupConfigurationStatus ?? 'POLICY_DEFINED_ONLY'} · PITR:{' '}
                {backupReport?.pitrConfigurationStatus ?? 'UNAVAILABLE'}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-4 space-y-1">
              <div className="text-[var(--uf-text-secondary)]">Policy Targets (Not Guarantees)</div>
              <div className="font-mono tabular-nums text-[var(--uf-warning-fg)] font-semibold">
                RPO ≤ {backupReport?.rpoTargetMinutes ?? 15}m · RTO ≤{' '}
                {backupReport?.rtoTargetMinutes ?? 30}m
              </div>
              <div className="text-[11px] text-[var(--uf-text-secondary)]">
                {backupReport?.cadenceDescription ?? ''}
              </div>
            </div>
          </div>

          <NoticeBanner tone="warning">
            <div className="space-y-1">
              <div>{backupReport?.targetCaveat}</div>
              {backupReport?.providerPermissionsStatus && (
                <div className="text-[11px] opacity-90">
                  Provider Visibility: {backupReport.providerPermissionsStatus}
                </div>
              )}
              {backupReport?.nonProdRestoreDrillStatus && (
                <div className="font-mono text-[11px]">
                  Non-Prod Restore Drill:{' '}
                  <span className="font-semibold">{backupReport.nonProdRestoreDrillStatus}</span>
                  {backupReport.nonProdRestoreDrillReason
                    ? ` — ${backupReport.nonProdRestoreDrillReason}`
                    : ''}
                </div>
              )}
            </div>
          </NoticeBanner>

          {backupReport?.nonProductionRestoreChecklist &&
            backupReport.nonProductionRestoreChecklist.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-[var(--uf-text-primary)]">
                  Pre-Pilot Non-Production Restore Verification Gate
                </h4>
                <DataTableContainer>
                  <table className="w-full text-left text-xs">
                    <thead className={TABLE_HEAD_CLS}>
                      <tr>
                        <th className={TABLE_TH_CLS}>Verification Step</th>
                        <th className={TABLE_TH_CLS}>Approval Gate</th>
                        <th className={TABLE_TH_CLS}>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {backupReport.nonProductionRestoreChecklist.map((step) => (
                        <tr key={step.id} className={TABLE_TR_CLS}>
                          <td className={TABLE_TD_CLS}>{step.label}</td>
                          <td className={`${TABLE_TD_CLS} font-mono text-[11px] text-[var(--uf-text-secondary)]`}>
                            {step.requiresTwoPersonApproval ? 'Two-Person Sign-Off' : 'Operator Check'}
                          </td>
                          <td className={TABLE_TD_CLS}>
                            <StatusBadge tone="warning" className="font-mono text-[10px]">
                              {step.status}
                            </StatusBadge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableContainer>
              </div>
            )}

          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-[var(--uf-text-primary)]">
              Safe Non-Production Restore Verification Runbook
            </h4>
            <ul className="space-y-1.5 text-xs text-[var(--uf-text-secondary)] font-mono">
              {(backupReport?.nonProductionRestoreRunbook ?? []).map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ul>
          </div>

          {(backupReport?.downtimeConsiderations?.length ||
            backupReport?.dataLossLimitations?.length ||
            backupReport?.humanApprovalPrerequisites?.length) && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs pt-2 border-t border-[var(--uf-border)]">
              <div className="space-y-1.5">
                <h4 className="font-semibold text-[var(--uf-text-primary)]">Downtime Expectations</h4>
                <ul className="space-y-1 text-[var(--uf-text-secondary)] list-disc pl-4">
                  {(backupReport?.downtimeConsiderations ?? []).map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
              <div className="space-y-1.5">
                <h4 className="font-semibold text-[var(--uf-text-primary)]">Data-Loss Limitations</h4>
                <ul className="space-y-1 text-[var(--uf-text-secondary)] list-disc pl-4">
                  {(backupReport?.dataLossLimitations ?? []).map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
              <div className="space-y-1.5">
                <h4 className="font-semibold text-[var(--uf-text-primary)]">Human Approval Gates</h4>
                <ul className="space-y-1 text-[var(--uf-text-secondary)] list-disc pl-4">
                  {(backupReport?.humanApprovalPrerequisites ?? []).map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </SectionCard>
      )}

      {activeTab === 'data_quality' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <KpiCard
              label="Overall Data Status"
              value={dataQualityReport.overallStatus}
              tone={
                dataQualityReport.overallStatus === 'Healthy'
                  ? 'good'
                  : dataQualityReport.overallStatus === 'Warning'
                    ? 'warning'
                    : 'default'
              }
              subtext={`${dataQualityReport.issues.length} active warning/error record(s)`}
            />
            <KpiCard
              label="Monitored Road Coverage"
              value={`${dataQualityReport.roadsWithMetrics} / ${dataQualityReport.monitoredRoads}`}
              unit="roads"
              subtext={`${dataQualityReport.roadsClosed} currently fully closed`}
            />
            <KpiCard
              label="Junction Signal Coverage"
              value={`${dataQualityReport.junctionsWithSignals} / ${dataQualityReport.monitoredJunctions}`}
              unit="junctions"
              subtext={`${dataQualityReport.junctionsWithActiveCamera} fed by local camera`}
            />
            <KpiCard
              label="Simulation vs Observation"
              value={`${dataQualityReport.junctionsWithActiveCamera} cam`}
              subtext={`${dataQualityReport.simulatedVehiclesCount} simulated vehicles active`}
            />
          </div>

          <NoticeBanner tone="info">
            No fabricated quality percentage is displayed. Every status below reflects live validation counts across loaded OSM geometry, active simulation snapshots, local browser camera inputs, and historical archive availability.
          </NoticeBanner>

          <SectionCard
            title="Active & Available Data Sources"
            subtitle="Source provenance, freshness, and monitored Bhopal coverage"
          >
            <DataTableContainer>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className={TABLE_HEAD_CLS}>
                    <th className={TABLE_TH_CLS}>Data Source</th>
                    <th className={TABLE_TH_CLS}>Provenance</th>
                    <th className={TABLE_TH_CLS}>Status</th>
                    <th className={TABLE_TH_CLS}>Freshness</th>
                    <th className={TABLE_TH_CLS}>Coverage</th>
                    <th className={TABLE_TH_CLS}>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {dataQualityReport.sources.map((src) => (
                    <tr key={src.id} className={TABLE_TR_CLS}>
                      <td className={`${TABLE_TD_CLS} font-semibold whitespace-nowrap`}>{src.name}</td>
                      <td className={`${TABLE_TD_CLS} whitespace-nowrap`}>{src.provenance}</td>
                      <td className={TABLE_TD_CLS}>
                        <StatusBadge tone={dqTone(src.status)}>{src.status}</StatusBadge>
                      </td>
                      <td className={`${TABLE_TD_CLS} text-[var(--uf-text-secondary)] whitespace-nowrap`}>
                        {src.freshnessLabel}
                      </td>
                      <td className={`${TABLE_TD_CLS} font-mono tabular-nums whitespace-nowrap`}>
                        {src.coverageLabel}
                      </td>
                      <td className={`${TABLE_TD_CLS} text-[var(--uf-text-secondary)]`}>{src.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableContainer>
          </SectionCard>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
            <SectionCard
              title="Automated Validation Checks"
              subtitle="Exact passed / total entity counts (zero synthetic scores)"
            >
              <DataTableContainer>
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className={TABLE_HEAD_CLS}>
                      <th className={TABLE_TH_CLS}>Check</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>Result</th>
                      <th className={TABLE_TH_CLS}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dataQualityReport.checks.map((chk) => (
                      <tr key={chk.id} className={TABLE_TR_CLS}>
                        <td className={TABLE_TD_CLS}>
                          <div className="font-medium text-[var(--uf-text-primary)]">{chk.label}</div>
                          <div className="text-[11px] text-[var(--uf-text-muted)]">{chk.detail}</div>
                        </td>
                        <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums whitespace-nowrap`}>
                          {chk.passed} / {chk.total} {chk.unit}
                        </td>
                        <td className={TABLE_TD_CLS}>
                          <StatusBadge tone={dqTone(chk.status)}>{chk.status}</StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableContainer>
            </SectionCard>

            <SectionCard
              title="Missing Data & Invalid Record Warnings"
              subtitle="Detected anomalies across roads, junctions, timestamps, and speeds"
            >
              {dataQualityReport.issues.length === 0 ? (
                <EmptyState
                  title="No validation issues detected"
                  description="All monitored roads, junctions, coordinates, speeds, counts, and timestamps passed current validation rules."
                />
              ) : (
                <div className="space-y-2 max-h-80 overflow-y-auto text-xs">
                  {dataQualityReport.issues.map((issue) => (
                    <div
                      key={issue.id}
                      className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] p-3 flex items-start justify-between gap-3"
                    >
                      <div className="space-y-0.5">
                        <div className="font-semibold text-[var(--uf-text-primary)]">{issue.entity}</div>
                        <div className="text-[var(--uf-text-secondary)]">{issue.message}</div>
                      </div>
                      <StatusBadge tone={issue.severity === 'error' ? 'critical' : 'warning'}>
                        {issue.severity === 'error' ? 'Error' : 'Warning'}
                      </StatusBadge>
                    </div>
                  ))}
                </div>
              )}
            </SectionCard>
          </div>
        </div>
      )}
    </div>
  );
}
