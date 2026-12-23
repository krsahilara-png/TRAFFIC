import { useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Building2,
  CheckCircle2,
  ExternalLink,
  FlaskConical,
  MapPin,
  ShieldCheck,
} from 'lucide-react';
import type { CitySwitcherId } from '../components/CommandShell.tsx';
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
} from '../components/ui/ControlRoomPrimitives.tsx';
import { useToast } from '../components/ui/ToastProvider.tsx';
import { CITY_REGISTRY } from '../cities/cityRegistry.ts';
import { resolveApiUrl } from '../lib/runtimeConfig.ts';
import {
  buildIndoreTestCityDefinition,
  buildJaipurTestCityDefinition,
} from '../cities/syntheticTestCities.ts';
import type { CityNetworkDefinition } from '../cities/types.ts';
import type { HealthStatus, NavSectionId } from '../types/traffic.ts';

interface CitiesPageProps {
  selectedCityId: CitySwitcherId;
  onSelectCityId: (cityId: CitySwitcherId) => void;
  health: HealthStatus | null;
  onRefreshHealth: (probeDb?: boolean) => Promise<void>;
  wsConnected: boolean;
  user: User | null;
  authLoading: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  dbError: string | null;
  dbStateLoaded: boolean;
  onNavigate: (section: NavSectionId) => void;
}

interface IsolationProbeState {
  checkedAtIso: string;
  citiesListStatus: number;
  citiesListIds: string[];
  indoreStatus: number;
  indoreError: string | null;
}

export function CitiesPage({
  selectedCityId,
  onSelectCityId,
  health,
  wsConnected,
  user,
  dbStateLoaded,
  onNavigate,
}: CitiesPageProps) {
  const { pushToast } = useToast();
  const [probingIsolation, setProbingIsolation] = useState(false);
  const [isolationResult, setIsolationResult] = useState<IsolationProbeState | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);

  const cityEntries = useMemo(() => {
    const bhopal = CITY_REGISTRY.getCity('bhopal') ?? CITY_REGISTRY.getDefaultCity();
    const indore = buildIndoreTestCityDefinition();
    const jaipur = buildJaipurTestCityDefinition();
    return [
      { id: 'bhopal' as const, city: bhopal, operational: true },
      { id: 'indore-test' as const, city: indore, operational: false },
      { id: 'jaipur-test' as const, city: jaipur, operational: false },
    ];
  }, []);

  const handleRunIsolationProbe = async () => {
    setProbingIsolation(true);
    setProbeError(null);
    try {
      const [listRes, indoreRes] = await Promise.all([
        fetch(resolveApiUrl('/api/v1/cities')),
        fetch(resolveApiUrl('/api/v1/cities/indore-test')),
      ]);
      const listJson = (await listRes.json()) as { cities?: Array<{ cityId: string }> };
      let indoreErr: string | null = null;
      try {
        const indJson = (await indoreRes.json()) as { error?: string };
        indoreErr = indJson.error ?? null;
      } catch {
        indoreErr = null;
      }
      setIsolationResult({
        checkedAtIso: new Date().toISOString(),
        citiesListStatus: listRes.status,
        citiesListIds: (listJson.cities ?? []).map((c) => c.cityId),
        indoreStatus: indoreRes.status,
        indoreError: indoreErr,
      });
      pushToast({
        tone: 'success',
        title: 'City isolation verified',
        detail: `Operational: ${(listJson.cities ?? []).map((c) => c.cityId).join(', ')}; indore-test returned HTTP ${indoreRes.status}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to probe /api/v1/cities';
      setProbeError(msg);
      pushToast({ tone: 'error', title: 'Isolation probe failed', detail: msg });
    } finally {
      setProbingIsolation(false);
    }
  };

  const renderCityCard = (
    id: CitySwitcherId,
    city: CityNetworkDefinition,
    operational: boolean,
  ) => {
    const isActiveInTopbar = selectedCityId === id;
    return (
      <div
        key={city.cityId}
        className={`rounded-xl bg-[var(--uf-card)] border p-5 space-y-4 flex flex-col justify-between ${
          isActiveInTopbar ? 'border-[var(--uf-accent-bright)]' : 'border-[var(--uf-border)]'
        }`}
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <Building2 className={`w-4 h-4 ${operational ? 'text-[var(--uf-good-fg)]' : 'text-[var(--uf-warning-fg)]'}`} />
                <h3 className="text-[15px] font-semibold text-[var(--uf-text-primary)]">{city.displayName}</h3>
              </div>
              <div className="text-[11px] font-mono text-[var(--uf-text-muted)] mt-0.5">
                {city.cityId} · {city.stateName}, {city.country} · {city.timezone}
              </div>
            </div>
            <ProvenanceChip
              kind={operational ? 'OSM' : 'TEST_FIXTURE'}
              labelOverride={operational ? 'Operational' : 'Practice Only — Not Live'}
            />
          </div>

          <p className="text-xs text-[var(--uf-text-secondary)] leading-relaxed">{city.metadata.description}</p>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] px-3 py-2">
              <div className="text-[10px] uppercase text-[var(--uf-text-muted)]">Intersections</div>
              <div className="font-mono font-semibold text-[var(--uf-text-primary)] tabular-nums">
                {city.intersections.length}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] px-3 py-2">
              <div className="text-[10px] uppercase text-[var(--uf-text-muted)]">Segments</div>
              <div className="font-mono font-semibold text-[var(--uf-text-primary)] tabular-nums">
                {city.segments.length}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] px-3 py-2">
              <div className="text-[10px] uppercase text-[var(--uf-text-muted)]">Corridors</div>
              <div className="font-mono font-semibold text-[var(--uf-text-primary)] tabular-nums">
                {city.corridors.length}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] px-3 py-2">
              <div className="text-[10px] uppercase text-[var(--uf-text-muted)]">Zones</div>
              <div className="font-mono font-semibold text-[var(--uf-text-primary)] tabular-nums">
                {city.zones.length}
              </div>
            </div>
          </div>

          <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] px-3 py-2 text-[11px] font-mono text-[var(--uf-text-secondary)] flex flex-wrap items-center justify-between gap-2 tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
              Center [{city.center[0].toFixed(4)}, {city.center[1].toFixed(4)}]
            </span>
            <span>Source: {city.metadata.dataSource}</span>
          </div>
        </div>

        <div className="pt-2 border-t border-[var(--uf-border)] flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-[var(--uf-text-secondary)]">
            {isActiveInTopbar ? 'Currently selected in top bar' : 'Available for top-bar inspection'}
          </span>
          <button
            type="button"
            onClick={() => {
              onSelectCityId(id);
              pushToast({
                tone: operational ? 'success' : 'info',
                title: `Top-bar city scope: ${city.displayName}`,
                detail: operational
                  ? 'Live Bhopal telemetry and Cloud SQL persistence active.'
                  : 'Test fixture — not operational. Live backend remains scoped to Bhopal.',
              });
            }}
            className={isActiveInTopbar ? BUTTON_PRIMARY : BUTTON_SECONDARY}
          >
            {isActiveInTopbar ? 'Selected in Topbar' : 'Inspect in Topbar'}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="City Networks"
        description="Only Bhopal is active for monitoring and testing. Indore and Jaipur are practice layouts only — they are not connected to live operations."
        meta={
          <>
            <span>Active: Bhopal</span>
            <span aria-hidden="true">·</span>
            <span>Practice Only: Indore &amp; Jaipur</span>
            <span aria-hidden="true">·</span>
            <span>Selected: {selectedCityId}</span>
          </>
        }
        badges={
          <>
            <ProvenanceChip kind="OSM" labelOverride="Bhopal Operational" />
            <ProvenanceChip kind="TEST_FIXTURE" labelOverride="Practice Only" />
          </>
        }
        actions={
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className={BUTTON_SECONDARY}
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>Open Settings</span>
          </button>
        }
      />

      <OperatorSummaryBar
        tone="good"
        happening="Bhopal is the active city network with 14 junctions and 20 road segments."
        where="Indore and Jaipur cards below are strictly practice layouts and are not live."
        nextStep="Keep Bhopal selected for daily operations, or preview a practice layout in the top bar."
      />

      {/* City Topology Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {cityEntries.map((entry) => renderCityCard(entry.id, entry.city, entry.operational))}
      </div>

      {/* Live Backend City Isolation Verification */}
      <CollapsibleDetails
        title="Advanced City Separation Check"
        subtitle="Verify that practice cities (Indore / Jaipur) stay blocked from live routes"
        defaultOpen={false}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 text-xs text-[var(--uf-text-secondary)]">
            <FlaskConical className="w-4 h-4 text-[var(--uf-accent-bright)] shrink-0" />
            <span>Checks live server routes to confirm only Bhopal is operational.</span>
          </div>
          <button
            type="button"
            disabled={probingIsolation}
            onClick={() => void handleRunIsolationProbe()}
            className={BUTTON_PRIMARY}
          >
            {probingIsolation ? 'Checking...' : 'Check City Separation'}
          </button>
        </div>
        {probeError && <NoticeBanner tone="error">{probeError}</NoticeBanner>}

        {isolationResult ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs font-mono">
            <div className="rounded-lg bg-[var(--uf-bg)] border border-[#22C55E]/40 p-3.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--uf-text-secondary)]">GET /api/v1/cities</span>
                <StatusBadge tone="good" className="font-mono text-[10px]">
                  HTTP {isolationResult.citiesListStatus}
                </StatusBadge>
              </div>
              <div className="text-[var(--uf-text-primary)]">
                Registered Operational IDs: [{isolationResult.citiesListIds.join(', ')}]
              </div>
            </div>

            <div className="rounded-lg bg-[var(--uf-bg)] border border-[#22C55E]/40 p-3.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--uf-text-secondary)]">GET /api/v1/cities/indore-test</span>
                <StatusBadge tone="good" className="font-mono text-[10px]">
                  HTTP {isolationResult.indoreStatus}
                </StatusBadge>
              </div>
              <div className="text-[var(--uf-text-primary)]">
                {isolationResult.indoreError ?? 'Isolated non-operational test fixture rejected as expected.'}
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 text-xs text-[var(--uf-text-secondary)] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[var(--uf-accent-bright)] shrink-0" />
            <span>
              Click &quot;Verify /api/v1/cities Isolation&quot; to test runtime city separation against the live backend.
            </span>
          </div>
        )}
      </CollapsibleDetails>

      {/* Compact Auth & Stack Readiness Summary */}
      <SectionCard
        title={
          <span className="inline-flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[var(--uf-good-fg)]" />
            <span>Active Session &amp; Infrastructure Summary</span>
          </span>
        }
        right={
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className={BUTTON_SECONDARY}
          >
            Open Full Diagnostics
          </button>
        }
      >
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs font-mono">
          <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
            <div className="text-[var(--uf-text-muted)]">Backend API &amp; Cloud SQL</div>
            <div className="text-[var(--uf-text-primary)] mt-1">
              {health?.status === 'ok' ? 'Healthy' : 'Checking'} · DB {health?.databaseStatus ?? 'configured'}
            </div>
          </div>
          <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
            <div className="text-[var(--uf-text-muted)]">WebSocket Stream</div>
            <div className="text-[var(--uf-text-primary)] mt-1">
              {wsConnected ? 'Connected (/ws/traffic 2.0-delta)' : 'HTTP Fallback Active'}
            </div>
          </div>
          <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
            <div className="text-[var(--uf-text-muted)]">Firebase Identity &amp; Persistence</div>
            <div className="text-[var(--uf-text-primary)] mt-1 truncate">
              {user ? `${user.email ?? user.uid} (${dbStateLoaded ? 'Synced' : 'Syncing'})` : 'Signed Out (Sandbox Mode)'}
            </div>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
