import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Database,
  LogIn,
  LogOut,
  Map as MapIcon,
  Radio,
  RefreshCw,
  Server,
  ShieldCheck,
} from 'lucide-react';
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  CollapsibleDetails,
  NoticeBanner,
  OperatorSummaryBar,
  PageHeader,
  ProvenanceChip,
  SectionCard,
  StatusBadge,
  type StatusTone,
} from '../components/ui/ControlRoomPrimitives.tsx';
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
  tone: StatusTone;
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
      ? { label: 'Checking API...', tone: 'neutral' }
      : health.status === 'ok'
        ? { label: 'Healthy (HTTP 200)', tone: 'good' }
        : { label: 'Degraded (DB Probe Failed)', tone: 'warning' };

  const wsBadge: DiagnosticBadge = wsConnected
    ? { label: 'Connected (/ws/traffic)', tone: 'good' }
    : { label: 'Reconnecting / HTTP Fallback', tone: 'warning' };

  const dbBadge: DiagnosticBadge =
    !health || probing
      ? { label: 'Probing Cloud SQL...', tone: 'neutral' }
      : !health.databaseConfigured || health.databaseStatus === 'unconfigured'
        ? { label: 'Missing Configuration', tone: 'critical' }
        : health.databaseStatus === 'connected'
          ? {
              label:
                health.databaseLatencyMs !== null && health.databaseLatencyMs !== undefined
                  ? `Connected (Verified ${health.databaseLatencyMs} ms)`
                  : 'Connected (Verified)',
              tone: 'good',
            }
          : health.databaseStatus === 'configured'
            ? { label: 'Configured (Not Yet Probed)', tone: 'warning' }
            : { label: 'Connection Failure', tone: 'critical' };

  const firebaseConfigured = health?.firebaseConfigured ?? true;
  const authBadge: DiagnosticBadge = !firebaseConfigured
    ? { label: 'Missing Configuration', tone: 'critical' }
    : authLoading
      ? { label: 'Checking Auth Session...', tone: 'neutral' }
      : user
        ? dbError
          ? { label: 'Signed In · Sync Error', tone: 'warning' }
          : {
              label: dbStateLoaded ? 'Authorized & Verified' : 'Signed In (Syncing...)',
              tone: 'good',
            }
        : { label: 'Configured · Signed Out (401 on Private DB)', tone: 'warning' };

  return (
    <div className="space-y-6 max-w-4xl">
      <PageHeader
        title="Settings"
        description="Manage your account sign-in and check whether core UrbanFlow services are connected."
        meta={
          <>
            <span>Database Connected: {health?.databaseStatus === 'connected' ? 'Yes' : 'Checking'}</span>
            <span aria-hidden="true">·</span>
            <span>Real Road Map (OpenStreetMap)</span>
            <span aria-hidden="true">·</span>
            <span>Google Sign-In</span>
          </>
        }
        badges={<ProvenanceChip kind="DB" labelOverride="System Settings" />}
      />

      <OperatorSummaryBar
        tone={
          !health || health.status !== 'ok' || !wsConnected
            ? 'warning'
            : 'good'
        }
        happening={
          user
            ? `Signed in as ${user.email ?? 'Operator'}. Saving reports and logs is enabled.`
            : 'Viewing in safe guest mode (practice data works; saving requires sign-in).'
        }
        where={`Server: ${health?.status === 'ok' ? 'Healthy' : 'Checking'} · Live Updates: ${wsConnected ? 'Connected' : 'Reconnecting'} · Database: ${health?.databaseStatus === 'connected' ? 'Connected' : 'Checking'}.`}
        nextStep={
          user
            ? 'No action needed. Open Advanced Diagnostics below only if troubleshooting.'
            : 'Sign in with Google below if you need to save reports or logs.'
        }
      />

      {/* Operator Auth & Persistence */}
      <SectionCard
        title="Your Account"
        subtitle="Guests can safely explore the map, simulation, and camera viewer. Sign in with Google to save reports, closures, and incidents."
        right={
          user ? (
            <button type="button" onClick={onSignOut} className={BUTTON_SECONDARY}>
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          ) : (
            <button type="button" onClick={onSignIn} className={BUTTON_PRIMARY}>
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign In with Google</span>
            </button>
          )
        }
      >
        {user ? (
          <NoticeBanner tone="success">
            <span className="font-mono">
              Signed in: {user.email}
            </span>
          </NoticeBanner>
        ) : (
          <NoticeBanner tone="warning">
            You are viewing in read-only mode. Traffic map, simulation, and camera tools work normally; sign in to save records.
          </NoticeBanner>
        )}
        {dbError && <NoticeBanner tone="error">{dbError}</NoticeBanner>}
      </SectionCard>

      {/* Authoritative Stack & Live 4-Layer Diagnostics */}
      <CollapsibleDetails
        title="Advanced Backend Diagnostics (4 Layers)"
        subtitle="Check API server, live update stream, database connection, and sign-in status"
        defaultOpen={false}
      >
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={probing}
            onClick={() => void handleManualProbe(false)}
            className={BUTTON_SECONDARY}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${probing ? 'animate-spin' : ''}`} />
            <span>Check Server</span>
          </button>
          <button
            type="button"
            disabled={probing}
            onClick={() => void handleManualProbe(true)}
            className={BUTTON_PRIMARY}
          >
            <Database className="w-3.5 h-3.5" />
            <span>{probing ? 'Checking...' : 'Check Database'}</span>
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          {/* 1. Express API */}
          <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[var(--uf-text-primary)] font-medium">
                <Server className="w-3.5 h-3.5 text-[var(--uf-info-fg)]" />
                <span>Express Backend API</span>
              </span>
              <StatusBadge tone={apiBadge.tone} className="font-mono text-[10px]">
                {apiBadge.label}
              </StatusBadge>
            </div>
            <div className="font-mono text-[11px] text-[var(--uf-text-secondary)] tabular-nums">
              Runtime: {health?.runtime ?? '—'} · Sim Tick #{health?.simulationTick ?? 0}
            </div>
          </div>

          {/* 2. WebSocket */}
          <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[var(--uf-text-primary)] font-medium">
                <Radio className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
                <span>WebSocket Telemetry</span>
              </span>
              <StatusBadge tone={wsBadge.tone} className="font-mono text-[10px]">
                {wsBadge.label}
              </StatusBadge>
            </div>
            <div className="font-mono text-[11px] text-[var(--uf-text-secondary)] tabular-nums">
              Endpoint: {health?.websocketPath ?? '/ws/traffic'} · {health?.activeWsClients ?? 0} active client(s) · {health?.activeSandboxSessions ?? 0} sandbox(es)
            </div>
          </div>

          {/* 3. Cloud SQL PostgreSQL */}
          <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[var(--uf-text-primary)] font-medium">
                <Database className="w-3.5 h-3.5 text-[var(--uf-good-fg)]" />
                <span>Cloud SQL PostgreSQL</span>
              </span>
              <StatusBadge tone={dbBadge.tone} className="font-mono text-[10px]">
                {dbBadge.label}
              </StatusBadge>
            </div>
            <div className="font-mono text-[11px] text-[var(--uf-text-secondary)]">
              {health?.databaseProvider ?? 'Cloud SQL PostgreSQL (Drizzle ORM)'} ·{' '}
              {health?.schemaTableCount ?? 27} tables
              {health?.databaseError ? (
                <span className="text-[var(--uf-error-fg)] block mt-1">{health.databaseError}</span>
              ) : null}
            </div>
          </div>

          {/* 4. Firebase Authentication */}
          <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[var(--uf-text-primary)] font-medium">
                <ShieldCheck className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
                <span>Firebase Authentication</span>
              </span>
              <StatusBadge tone={authBadge.tone} className="font-mono text-[10px]">
                {authBadge.label}
              </StatusBadge>
            </div>
            <div className="font-mono text-[11px] text-[var(--uf-text-secondary)]">
              Project ID: {health?.firebaseProjectId ?? 'Configured via firebase-applet-config.json'}
            </div>
          </div>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs pt-1">
          <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
            <dt className="text-[var(--uf-text-secondary)]">Python FastAPI Module</dt>
            <dd className="mt-1 font-mono text-[var(--uf-text-primary)] truncate">
              {health?.pythonFastApiReferencePath ?? 'backend/app/main.py'}
            </dd>
          </div>
          <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
            <dt className="text-[var(--uf-text-secondary)]">Runtime Uptime &amp; Memory</dt>
            <dd className="mt-1 font-mono tabular-nums text-[var(--uf-text-primary)]">
              {health?.uptimeSeconds !== undefined ? `${health.uptimeSeconds}s` : '—'}
              {health?.memoryRssMb !== undefined ? ` · ${health.memoryRssMb} MB RSS` : ''}
            </dd>
          </div>
          <div className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3">
            <dt className="text-[var(--uf-text-secondary)]">Last Verified</dt>
            <dd className="mt-1 font-mono tabular-nums text-[var(--uf-text-primary)]">
              {health?.timestampIso ? new Date(health.timestampIso).toLocaleTimeString() : '—'}
            </dd>
          </div>
        </dl>
      </CollapsibleDetails>

      {/* Authoritative Architecture & Map Provenance */}
      <CollapsibleDetails
        title="Technical Stack & Developer Info"
        subtitle="Cloud SQL PostgreSQL, Firebase Auth, OpenStreetMap, and backend commands"
        defaultOpen={false}
      >
        <div className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--uf-text-primary)]">
          <MapIcon className="w-4 h-4 text-[var(--uf-accent-bright)] shrink-0" />
          <span>Authoritative Stack: Cloud SQL PostgreSQL + Firebase Auth + Keyless OSM Map</span>
        </div>
        <p className="text-xs text-[var(--uf-text-secondary)] leading-relaxed">
          UrbanFlow serves its authoritative full-stack API via Express + WebSocket backed solely by
          Cloud SQL PostgreSQL (27 indexed tables via Drizzle ORM) and Firebase Authentication as
          its sole database and identity layers. Geospatial mapping renders Bhopal&apos;s 14 monitored intersections, 20 road segments,
          5 arterial corridors, and 5 regional zones via Leaflet with keyless OpenStreetMap Standard raster tiles
          (tile.openstreetmap.org) and vector fallback — no Map API key is needed. A standalone Python FastAPI
          reference implementation is maintained in{' '}
          <code className="text-[var(--uf-text-primary)]">backend/app/</code>.
        </p>
        <pre className="bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg p-3.5 overflow-x-auto text-[var(--uf-text-primary)] font-mono text-[11px]">
{`# Run Python backend unit tests
python3 -m unittest discover -s backend/tests -v

# Start standalone FastAPI reference service locally (requires backend/requirements.txt)
uvicorn app.main:app --app-dir backend --reload --port 8000

# Build & run production Node.js + Cloud SQL PostgreSQL server
npm run build && NODE_ENV=production npm start`}
        </pre>
      </CollapsibleDetails>
    </div>
  );
}
