import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  LogIn,
  LogOut,
  Map as MapIcon,
  Radio,
  RefreshCw,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { DataProvenanceLine } from '../components/DataProvenanceLine.tsx';
import type { HealthStatus } from '../types/traffic.ts';

interface SettingsPageProps {
  health: HealthStatus | null;
  onRefreshHealth: (probeDb?: boolean) => Promise<void>;
  wsConnected: boolean;
  user: User | null;
  authLoading: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  dbError: string | null;
  dbStateLoaded: boolean;
}

type DiagnosticBadge = {
  label: string;
  tone: 'emerald' | 'amber' | 'rose' | 'slate';
};

const TONE_CLASSES: Record<DiagnosticBadge['tone'], string> = {
  emerald: 'text-emerald-300 bg-emerald-950/50 border-emerald-700/60',
  amber: 'text-amber-300 bg-amber-950/50 border-amber-700/60',
  rose: 'text-rose-300 bg-rose-950/50 border-rose-700/60',
  slate: 'text-slate-300 bg-slate-900 border-slate-700',
};

export function SettingsPage({
  health,
  onRefreshHealth,
  wsConnected,
  user,
  authLoading,
  onSignIn,
  onSignOut,
  dbError,
  dbStateLoaded,
}: SettingsPageProps) {
  const [probing, setProbing] = useState(false);

  // Automatically run a verified DB probe when opening Backend Diagnostics
  useEffect(() => {
    let active = true;
    setProbing(true);
    void onRefreshHealth(true).finally(() => {
      if (active) setProbing(false);
    });
    return () => {
      active = false;
    };
  }, [onRefreshHealth]);

  const handleManualProbe = async (probeDb: boolean) => {
    setProbing(true);
    try {
      await onRefreshHealth(probeDb);
    } finally {
      setProbing(false);
    }
  };

  const apiBadge: DiagnosticBadge =
    !health
      ? { label: 'Checking API...', tone: 'slate' }
      : health.status === 'ok'
        ? { label: 'Healthy (HTTP 200)', tone: 'emerald' }
        : { label: 'Degraded (DB Probe Failed)', tone: 'amber' };

  const wsBadge: DiagnosticBadge = wsConnected
    ? { label: 'Connected (/ws/traffic)', tone: 'emerald' }
    : { label: 'Reconnecting / HTTP Fallback', tone: 'amber' };

  const dbBadge: DiagnosticBadge =
    !health || probing
      ? { label: 'Probing Cloud SQL...', tone: 'slate' }
      : !health.databaseConfigured || health.databaseStatus === 'unconfigured'
        ? { label: 'Missing Configuration', tone: 'rose' }
        : health.databaseStatus === 'connected'
          ? {
              label:
                health.databaseLatencyMs !== null && health.databaseLatencyMs !== undefined
                  ? `Connected (Verified ${health.databaseLatencyMs} ms)`
                  : 'Connected (Verified)',
              tone: 'emerald',
            }
          : health.databaseStatus === 'configured'
            ? { label: 'Configured (Not Yet Probed)', tone: 'amber' }
            : { label: 'Connection Failure', tone: 'rose' };

  const firebaseConfigured = health?.firebaseConfigured ?? true;
  const authBadge: DiagnosticBadge = !firebaseConfigured
    ? { label: 'Missing Configuration', tone: 'rose' }
    : authLoading
      ? { label: 'Checking Auth Session...', tone: 'slate' }
      : user
        ? dbError
          ? { label: 'Signed In · Sync Error', tone: 'amber' }
          : {
              label: dbStateLoaded ? 'Authorized & Verified' : 'Signed In (Syncing...)',
              tone: 'emerald',
            }
        : { label: 'Configured · Signed Out (401 on Private DB)', tone: 'amber' };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="border-b border-slate-800 pb-5">
        <h2 className="text-xl font-semibold text-slate-50">
          Platform Settings &amp; Backend Diagnostics
        </h2>
        <DataProvenanceLine
          source="PERSISTED_DB"
          details={[
            'Auth: Firebase Google Sign-In',
            'DB: Cloud SQL PostgreSQL (Drizzle ORM)',
            'Map: Keyless OpenStreetMap Standard Tiles',
          ]}
          className="mt-1"
        />
      </div>

      {/* Authoritative Stack & Live 4-Layer Diagnostics */}
      <section className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Live Backend Status &amp; Verification
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Real-time status reported by Express (<code className="text-slate-300">/api/health</code>
              ), WebSocket stream, Cloud SQL PostgreSQL, and Firebase Authentication.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={probing}
              onClick={() => void handleManualProbe(false)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-xs text-slate-200 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${probing ? 'animate-spin' : ''}`} />
              <span>Check API</span>
            </button>
            <button
              type="button"
              disabled={probing}
              onClick={() => void handleManualProbe(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-blue-700/70 bg-blue-950/40 hover:bg-blue-950/70 text-xs text-blue-300 disabled:opacity-50"
            >
              <Database className="w-3.5 h-3.5" />
              <span>{probing ? 'Probing...' : 'Probe Cloud SQL'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          {/* 1. Express API */}
          <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-slate-300 font-medium">
                <Server className="w-3.5 h-3.5 text-blue-400" />
                <span>Express Backend API</span>
              </span>
              <span className={`px-2 py-0.5 rounded border font-mono text-[11px] ${TONE_CLASSES[apiBadge.tone]}`}>
                {apiBadge.label}
              </span>
            </div>
            <div className="font-mono text-[11px] text-slate-400">
              Runtime: {health?.runtime ?? '—'} · Sim Tick #{health?.simulationTick ?? 0}
            </div>
          </div>

          {/* 2. WebSocket */}
          <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-slate-300 font-medium">
                <Radio className="w-3.5 h-3.5 text-cyan-400" />
                <span>WebSocket Telemetry</span>
              </span>
              <span className={`px-2 py-0.5 rounded border font-mono text-[11px] ${TONE_CLASSES[wsBadge.tone]}`}>
                {wsBadge.label}
              </span>
            </div>
            <div className="font-mono text-[11px] text-slate-400 tabular-nums">
              Endpoint: {health?.websocketPath ?? '/ws/traffic'} · {health?.activeWsClients ?? 0} active client(s) · {health?.activeSandboxSessions ?? 0} sandbox(es)
            </div>
          </div>

          {/* 3. Cloud SQL PostgreSQL */}
          <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-slate-300 font-medium">
                <Database className="w-3.5 h-3.5 text-emerald-400" />
                <span>Cloud SQL PostgreSQL</span>
              </span>
              <span className={`px-2 py-0.5 rounded border font-mono text-[11px] ${TONE_CLASSES[dbBadge.tone]}`}>
                {dbBadge.label}
              </span>
            </div>
            <div className="font-mono text-[11px] text-slate-400">
              {health?.databaseProvider ?? 'Cloud SQL PostgreSQL (Drizzle ORM)'} ·{' '}
              {health?.schemaTableCount ?? 27} tables
              {health?.databaseError ? (
                <span className="text-rose-400 block mt-1">{health.databaseError}</span>
              ) : null}
            </div>
          </div>

          {/* 4. Firebase Authentication */}
          <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-slate-300 font-medium">
                <ShieldCheck className="w-3.5 h-3.5 text-violet-400" />
                <span>Firebase Authentication</span>
              </span>
              <span className={`px-2 py-0.5 rounded border font-mono text-[11px] ${TONE_CLASSES[authBadge.tone]}`}>
                {authBadge.label}
              </span>
            </div>
            <div className="font-mono text-[11px] text-slate-400">
              Project ID: {health?.firebaseProjectId ?? 'Configured via firebase-applet-config.json'}
            </div>
          </div>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs pt-1">
          <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
            <dt className="text-slate-400">Python FastAPI Module</dt>
            <dd className="mt-1 font-mono text-slate-200 truncate">
              {health?.pythonFastApiReferencePath ?? 'backend/app/main.py'}
            </dd>
          </div>
          <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
            <dt className="text-slate-400">Runtime Uptime &amp; Memory</dt>
            <dd className="mt-1 font-mono tabular-nums text-slate-300">
              {health?.uptimeSeconds !== undefined ? `${health.uptimeSeconds}s` : '—'}
              {health?.memoryRssMb !== undefined ? ` · ${health.memoryRssMb} MB RSS` : ''}
            </dd>
          </div>
          <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
            <dt className="text-slate-400">Last Verified</dt>
            <dd className="mt-1 font-mono tabular-nums text-slate-300">
              {health?.timestampIso ? new Date(health.timestampIso).toLocaleTimeString() : '—'}
            </dd>
          </div>
        </dl>
      </section>

      {/* Operator Auth & Persistence */}
      <section className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Operator Session &amp; Cloud SQL Persistence
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              Anonymous visitors run safely in isolated per-tab simulation sandboxes. Sign in via
              Firebase Authentication (Google) to authorize private{' '}
              <code className="text-slate-300">/api/db/*</code> writes and persist operational records
              to Cloud SQL PostgreSQL.
            </p>
          </div>
          {user ? (
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium whitespace-nowrap shrink-0"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign In with Google</span>
            </button>
          )}
        </div>

        {user ? (
          <div className="text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-800/60 rounded-md p-3.5 font-mono flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              Verified Firebase session: {user.email} · UID {user.uid}
            </span>
          </div>
        ) : (
          <div className="text-xs text-amber-200 bg-amber-950/30 border border-amber-800/60 rounded-md p-3.5 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              Operator is signed out. Simulation, CV video inference, and Bhopal map run normally,
              while private PostgreSQL endpoints return HTTP 401 until signed in.
            </span>
          </div>
        )}
        {dbError && <div className="text-xs text-red-400">{dbError}</div>}
      </section>

      {/* Authoritative Architecture & Map Provenance */}
      <section className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3 text-xs text-slate-300 leading-relaxed">
        <div className="flex items-center gap-2">
          <MapIcon className="w-4 h-4 text-blue-400 shrink-0" />
          <h3 className="text-sm font-semibold text-slate-100">
            Authoritative Stack: Cloud SQL PostgreSQL + Firebase Auth + Keyless OSM Map
          </h3>
        </div>
        <p className="text-slate-400">
          UrbanFlow serves its authoritative full-stack API via Express + WebSocket backed solely by
          Cloud SQL PostgreSQL (27 indexed tables via Drizzle ORM) and Firebase Authentication as
          its sole database and identity layers. Geospatial mapping renders Bhopal&apos;s 14 monitored intersections, 20 road segments,
          5 arterial corridors, and 5 regional zones via Leaflet with keyless OpenStreetMap Standard raster tiles
          (tile.openstreetmap.org) and vector fallback — no Map API key is needed. A standalone Python FastAPI
          reference implementation is maintained in{' '}
          <code className="text-slate-200">backend/app/</code>.
        </p>
        <pre className="bg-[#0B1120] border border-slate-800 rounded-md p-3.5 overflow-x-auto text-slate-200 font-mono text-[11px]">
{`# Run Python backend unit tests
python3 -m unittest discover -s backend/tests -v

# Start standalone FastAPI reference service locally (requires backend/requirements.txt)
uvicorn app.main:app --app-dir backend --reload --port 8000

# Build & run production Node.js + Cloud SQL PostgreSQL server
npm run build && NODE_ENV=production npm start`}
        </pre>
      </section>
    </div>
  );
}

