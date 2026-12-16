import { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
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
import { DataProvenanceLine } from '../components/DataProvenanceLine.tsx';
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
} from '../services/api.ts';
import type {
  AlertThresholdConfig,
  AuditLogRecord,
  BackupReadinessReport,
  CentralSystemHealthReport,
  OperationalAlertRecord,
  OperationalErrorRecord,
  PerformanceMetricsSummary,
} from '../operations/types.ts';

interface OperationsPageProps {
  user: User | null;
  userRole?: 'admin' | 'operator';
}

type OpsTab = 'health' | 'trends' | 'alerts_errors' | 'audit' | 'backup';

function statusColor(status: string) {
  if (status === 'healthy' || status === 'resolved') return 'text-emerald-400';
  if (status === 'degraded' || status === 'acknowledged' || status === 'warning')
    return 'text-amber-300';
  return 'text-red-400';
}

export function OperationsPage({ user, userRole = 'operator' }: OperationsPageProps) {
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
      setFeedback(`Alert #${id} acknowledged and logged in audit trail.`);
      await loadAll();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to acknowledge alert');
    } finally {
      setBusyAction(null);
    }
  };

  const handleResolveAlert = async (id: number) => {
    setBusyAction(`resolve-${id}`);
    setErrorMsg(null);
    try {
      await resolveAlertApi(id);
      setFeedback(`Alert #${id} resolved and logged in audit trail.`);
      await loadAll();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to resolve alert');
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
      await loadAll();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to resolve error');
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
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save thresholds');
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
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div>
          <h2 className="text-xl font-semibold text-slate-50">
            Operations, Observability &amp; Reliability
          </h2>
          <p className="text-sm text-slate-400 mt-1">
            Central measured subsystem health, latency trends, scrubbed error tracking, alerts, audit activity, and backup readiness.
          </p>
          <DataProvenanceLine
            source="SYSTEM_TELEMETRY"
            details={[
              `Status: ${healthReport?.overallStatus?.toUpperCase() ?? 'CHECKING'}`,
              `Uptime: ${healthReport?.uptimeSeconds ?? 0}s`,
              `Role: ${user ? userRole.toUpperCase() : 'UNAUTHENTICATED'}`,
            ]}
            className="mt-2"
          />
        </div>

        <button
          type="button"
          onClick={() => void loadAll(false)}
          disabled={loading}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md border border-slate-700 bg-[#111827] hover:bg-slate-800 text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Telemetry</span>
        </button>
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

      {/* Top KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
          <div className="text-xs text-slate-400">Overall Health</div>
          <div className={`text-lg font-bold mt-1 uppercase ${statusColor(healthReport?.overallStatus ?? 'healthy')}`}>
            {healthReport?.overallStatus ?? '—'}
          </div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
            {healthReport?.subsystems.filter((s) => s.status === 'healthy').length ?? 0}/
            {healthReport?.subsystems.length ?? 9} healthy
          </div>
        </div>

        <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
          <div className="text-xs text-slate-400">API P95 Latency</div>
          <div className="text-lg font-bold text-slate-100 mt-1 font-mono tabular-nums">
            {metricsSummary?.aggregates.apiP95LatencyMs ?? 0} ms
          </div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
            {metricsSummary?.aggregates.totalApiRequests ?? 0} req · {metricsSummary?.aggregates.apiErrorRatePct ?? 0}% 5xx
          </div>
        </div>

        <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
          <div className="text-xs text-slate-400">Cloud SQL Pool & Probe</div>
          <div className="text-lg font-bold text-slate-100 mt-1 font-mono tabular-nums">
            {metricsSummary?.latest.dbQueryLatencyMs !== null &&
            metricsSummary?.latest.dbQueryLatencyMs !== undefined
              ? `${metricsSummary.latest.dbQueryLatencyMs} ms`
              : '—'}
          </div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
            Pool {metricsSummary?.latest.dbPoolTotal ?? 0} total / {metricsSummary?.latest.dbPoolIdle ?? 0} idle
          </div>
        </div>

        <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
          <div className="text-xs text-slate-400">Sim Tick & Memory</div>
          <div className="text-lg font-bold text-slate-100 mt-1 font-mono tabular-nums">
            {metricsSummary?.aggregates.avgSimTickDurationMs ?? 0} ms
          </div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
            RSS {metricsSummary?.aggregates.currentRssMb ?? 0} MB · CPU {metricsSummary?.aggregates.currentCpuPct ?? 0}%
          </div>
        </div>

        <div className="rounded-lg bg-[#111827] border border-slate-800 p-4">
          <div className="text-xs text-slate-400">Alerts & Scrubbed Errors</div>
          <div className="text-lg font-bold text-slate-100 mt-1 font-mono tabular-nums">
            {user ? `${openAlertsCount} / ${unresolvedErrorsCount}` : 'Sign in'}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            {user ? 'Open alerts / unresolved errors' : 'Auth required for alert/error records'}
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-2">
        {(
          [
            ['health', 'System Health'],
            ['trends', 'Performance Trends'],
            ['alerts_errors', `Alerts & Errors (${openAlertsCount + unresolvedErrorsCount})`],
            ['audit', 'Audit Log'],
            ['backup', 'Backup & Recovery'],
          ] as Array<[OpsTab, string]>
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

      {/* Tab 1: Central Subsystem Health */}
      {activeTab === 'health' && (
        <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Server className="w-4 h-4 text-sky-400" />
              <span>Measured Subsystem Health Matrix</span>
            </h2>
            <span className="text-[11px] font-mono text-slate-400">
              {healthReport?.measuredAtIso ?? ''}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {(healthReport?.subsystems ?? []).map((sub) => (
              <div
                key={sub.key}
                className="rounded-md bg-[#0B1120] border border-slate-800/90 p-4 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-200">{sub.label}</span>
                  <span className={`text-[11px] font-mono uppercase font-semibold ${statusColor(sub.status)}`}>
                    {sub.status}
                  </span>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">{sub.detail}</p>
                {sub.latencyMs !== null && (
                  <div className="text-[11px] font-mono tabular-nums text-slate-500">
                    Measured latency: {sub.latencyMs} ms
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tab 2: Historical Performance Trends */}
      {activeTab === 'trends' && (
        <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Activity className="w-4 h-4 text-sky-400" />
              <span>Runtime Latency & Memory Telemetry (5s Sampling Ring Buffer)</span>
            </h2>
            <div className="text-xs font-mono tabular-nums text-slate-400">
              WS connections: {metricsSummary?.aggregates.wsTotalConnections ?? 0} · Reconnects:{' '}
              {metricsSummary?.aggregates.wsTotalReconnects ?? 0}
            </div>
          </div>

          {trendData.length === 0 ? (
            <p className="text-xs text-slate-400 py-8 text-center">
              Collecting initial 5-second server telemetry samples. Refresh in a few seconds.
            </p>
          ) : (
            <div className="h-72 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={trendData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                  <XAxis dataKey="time" stroke="#64748B" tick={{ fontSize: 11 }} />
                  <YAxis stroke="#64748B" tick={{ fontSize: 11 }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0B1120',
                      borderColor: '#334155',
                      fontSize: 12,
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Line type="monotone" dataKey="apiP95" name="API P95 (ms)" stroke="#38BDF8" dot={false} />
                  <Line type="monotone" dataKey="simTick" name="Sim Tick (ms)" stroke="#34D399" dot={false} />
                  <Line type="monotone" dataKey="dbLatency" name="DB Probe (ms)" stroke="#FBBF24" dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Alerts, Thresholds & Scrubbed Errors */}
      {activeTab === 'alerts_errors' && (
        <div className="space-y-6">
          {!user ? (
            <div className="rounded-lg bg-[#111827] border border-slate-800 p-6 text-xs text-slate-400">
              Sign in via Firebase Authentication in the sidebar to inspect Cloud SQL operational alerts, threshold policies, and scrubbed error records.
            </div>
          ) : (
            <>
              <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-slate-100">
                    Active & Historical Operational Alerts
                  </h2>
                  <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                    {alerts.length} alert record(s)
                  </span>
                </div>
                {alerts.length === 0 ? (
                  <p className="text-xs text-slate-400">
                    No threshold breaches detected under current operating parameters.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-800 text-slate-400">
                          <th className="py-2 pr-3">Rule / Component</th>
                          <th className="py-2 pr-3">Severity</th>
                          <th className="py-2 pr-3">Status</th>
                          <th className="py-2 pr-3">Measured vs Threshold</th>
                          <th className="py-2 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {alerts.map((al) => (
                          <tr key={al.id}>
                            <td className="py-2.5 pr-3">
                              <div className="font-medium text-slate-200">{al.title}</div>
                              <div className="text-[11px] text-slate-400">{al.message}</div>
                            </td>
                            <td className={`py-2.5 pr-3 font-mono uppercase ${statusColor(al.severity)}`}>
                              {al.severity}
                            </td>
                            <td className={`py-2.5 pr-3 font-mono uppercase ${statusColor(al.status)}`}>
                              {al.status}
                            </td>
                            <td className="py-2.5 pr-3 font-mono tabular-nums text-slate-300">
                              {al.measuredValue ?? '—'} / {al.thresholdValue ?? '—'}
                            </td>
                            <td className="py-2.5 text-right space-x-2 whitespace-nowrap">
                              {al.status === 'open' && (
                                <button
                                  type="button"
                                  disabled={busyAction === `ack-${al.id}`}
                                  onClick={() => void handleAckAlert(al.id)}
                                  className="px-2.5 py-1 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 text-[11px]"
                                >
                                  Acknowledge
                                </button>
                              )}
                              {al.status !== 'resolved' && (
                                <button
                                  type="button"
                                  disabled={busyAction === `resolve-${al.id}`}
                                  onClick={() => void handleResolveAlert(al.id)}
                                  className="px-2.5 py-1 rounded border border-emerald-700/60 bg-emerald-950/40 hover:bg-emerald-900/40 text-emerald-200 text-[11px]"
                                >
                                  Resolve
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {thresholds && (
                <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-slate-100">
                      Configurable Alert Thresholds
                    </h2>
                    <span className="text-[11px] text-slate-400">
                      {userRole === 'admin'
                        ? 'Administrator edit enabled'
                        : 'Read-only (admin role required to modify)'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                    <label className="space-y-1">
                      <span className="text-slate-400 block">Max DB Latency (ms)</span>
                      <input
                        type="number"
                        disabled={userRole !== 'admin'}
                        value={thresholds.maxDbLatencyMs}
                        onChange={(e) => {
                          dirtyThresholdsRef.current = true;
                          setThresholds({ ...thresholds, maxDbLatencyMs: Number(e.target.value) });
                        }}
                        className="w-full rounded bg-[#0B1120] border border-slate-700 px-2.5 py-1.5 text-slate-100 font-mono tabular-nums"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-slate-400 block">Max WS Disconnects/min</span>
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
                        className="w-full rounded bg-[#0B1120] border border-slate-700 px-2.5 py-1.5 text-slate-100 font-mono tabular-nums"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-slate-400 block">Max Prediction MAE</span>
                      <input
                        type="number"
                        step="0.5"
                        disabled={userRole !== 'admin'}
                        value={thresholds.maxPredictionMae}
                        onChange={(e) => {
                          dirtyThresholdsRef.current = true;
                          setThresholds({ ...thresholds, maxPredictionMae: Number(e.target.value) });
                        }}
                        className="w-full rounded bg-[#0B1120] border border-slate-700 px-2.5 py-1.5 text-slate-100 font-mono tabular-nums"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-slate-400 block">Max Sim Tick (ms)</span>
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
                        className="w-full rounded bg-[#0B1120] border border-slate-700 px-2.5 py-1.5 text-slate-100 font-mono tabular-nums"
                      />
                    </label>
                  </div>
                  {userRole === 'admin' && (
                    <button
                      type="button"
                      disabled={busyAction === 'save-thresholds'}
                      onClick={() => void handleSaveThresholds()}
                      className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white"
                    >
                      Save Threshold Policy
                    </button>
                  )}
                </div>
              )}

              <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
                <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-amber-300" />
                  <span>Structured Error Tracker (Credentials & Tokens Scrubbed)</span>
                </h2>
                {errors.length === 0 ? (
                  <p className="text-xs text-slate-400">No scrubbed operational errors recorded.</p>
                ) : (
                  <div className="space-y-2">
                    {errors.map((err) => (
                      <div
                        key={err.id}
                        className="rounded-md bg-[#0B1120] border border-slate-800/90 p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="flex items-center gap-2 font-mono">
                            <span className={statusColor(err.severity)}>{err.severity.toUpperCase()}</span>
                            <span className="text-slate-300">{err.component}</span>
                            <span className="text-slate-500">{err.errorCode}</span>
                            <span className="text-slate-500 tabular-nums">×{err.occurrenceCount}</span>
                          </div>
                          <div className="text-slate-200 break-words">{err.message}</div>
                          <div className="text-[11px] font-mono text-slate-500">
                            {err.endpoint ? `${err.httpMethod ?? 'REQ'} ${err.endpoint} · ` : ''}
                            Last: {new Date(err.lastOccurredAt).toLocaleString()}
                          </div>
                        </div>
                        {!err.resolved ? (
                          <button
                            type="button"
                            disabled={busyAction === `err-${err.id}`}
                            onClick={() => void handleResolveError(err.id)}
                            className="px-3 py-1.5 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 text-[11px]"
                          >
                            Mark Resolved
                          </button>
                        ) : (
                          <span className="text-[11px] font-mono text-emerald-400">RESOLVED</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Tab 4: Role-Scoped Cloud SQL Audit Log */}
      {activeTab === 'audit' && (
        <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span>Cloud SQL Audit Log ({userRole === 'admin' ? 'All Operators' : 'My Operator Scope'})</span>
            </h2>
            <div className="flex flex-wrap items-center gap-3">
              {user && auditLogs.length > 0 && (
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={auditQuery}
                    onChange={(e) => setAuditQuery(e.target.value)}
                    placeholder="Filter actor, action, entity..."
                    className="pl-8 pr-3 py-1.5 rounded-md bg-[#0B1120] border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500 w-52"
                  />
                </div>
              )}
              <span className="text-[11px] font-mono text-slate-400">
                {filteredAuditLogs.length} / {auditLogs.length} event(s)
              </span>
            </div>
          </div>
          {!user ? (
            <p className="text-xs text-slate-400">
              Sign in to inspect your role-scoped Cloud SQL audit trail.
            </p>
          ) : auditLogs.length === 0 ? (
            <p className="text-xs text-slate-400">
              No persisted operational or governance audit events recorded yet.
            </p>
          ) : filteredAuditLogs.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400 space-y-2">
              <div>No audit events match "{auditQuery}".</div>
              <button
                type="button"
                onClick={() => setAuditQuery('')}
                className="text-blue-400 hover:text-blue-300 underline"
              >
                Clear search
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-2 pr-3">Timestamp</th>
                    <th className="py-2 pr-3">Actor</th>
                    <th className="py-2 pr-3">Action</th>
                    <th className="py-2 pr-3">Entity</th>
                    <th className="py-2">Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {filteredAuditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="py-2 pr-3 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                      <td className="py-2 pr-3 text-slate-300">
                        {log.actorEmail}{' '}
                        <span className="font-mono text-[11px] text-slate-500">({log.actorRole})</span>
                      </td>
                      <td className="py-2 pr-3 font-mono text-sky-300">{log.action}</td>
                      <td className="py-2 pr-3 font-mono text-slate-400">
                        {log.entityType}
                        {log.entityId ? `#${log.entityId}` : ''}
                      </td>
                      <td className="py-2 text-slate-200">{log.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Tab 5: Backup & Recovery Readiness */}
      {activeTab === 'backup' && (
        <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Database className="w-4 h-4 text-emerald-400" />
              <span>Cloud SQL PostgreSQL Backup & Recovery Readiness (Read-Only Probe)</span>
            </h2>
            <span className="text-[11px] font-mono text-slate-400">
              {backupReport?.checkedAtIso ?? ''}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="rounded-md bg-[#0B1120] border border-slate-800 p-4 space-y-1">
              <div className="text-slate-400">Database & Engine</div>
              <div className="font-mono text-slate-100 font-semibold">
                {backupReport?.databaseName ?? 'Unavailable'}
              </div>
              <div className="text-[11px] text-slate-500 truncate">
                {backupReport?.postgresVersion ?? backupReport?.probeWarning ?? ''}
              </div>
            </div>
            <div className="rounded-md bg-[#0B1120] border border-slate-800 p-4 space-y-1">
              <div className="text-slate-400">Size & Recovery State</div>
              <div className="font-mono tabular-nums text-slate-100 font-semibold">
                {backupReport?.databaseSizeBytes !== null &&
                backupReport?.databaseSizeBytes !== undefined
                  ? `${(backupReport.databaseSizeBytes / (1024 * 1024)).toFixed(2)} MB`
                  : '—'}
              </div>
              <div className="text-[11px] text-slate-400">
                Standby recovery: {String(backupReport?.inRecoveryMode ?? 'unknown')} · WAL:{' '}
                {backupReport?.walLevel ?? 'restricted'}
              </div>
            </div>
            <div className="rounded-md bg-[#0B1120] border border-slate-800 p-4 space-y-1">
              <div className="text-slate-400">Policy Targets (Not Guarantees)</div>
              <div className="font-mono tabular-nums text-amber-300 font-semibold">
                RPO ≤ {backupReport?.rpoTargetMinutes ?? 15}m · RTO ≤{' '}
                {backupReport?.rtoTargetMinutes ?? 30}m
              </div>
              <div className="text-[11px] text-slate-400">
                {backupReport?.cadenceDescription ?? ''}
              </div>
            </div>
          </div>

          <div className="rounded-md bg-amber-950/30 border border-amber-800/50 p-3.5 text-xs text-amber-200">
            {backupReport?.targetCaveat}
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-slate-200">
              Safe Non-Production Restore Verification Runbook
            </h3>
            <ul className="space-y-1.5 text-xs text-slate-400 font-mono">
              {(backupReport?.nonProductionRestoreRunbook ?? []).map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
