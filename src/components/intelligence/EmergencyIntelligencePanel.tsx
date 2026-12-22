import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Map as MapIcon, Navigation, Shield } from 'lucide-react';
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  EmptyState,
  NoticeBanner,
  ProvenanceChip,
  SectionCard,
  SegmentedTabs,
  SELECT_CLS,
  StatusBadge,
} from '../ui/ControlRoomPrimitives.tsx';
import { useToast } from '../ui/ToastProvider.tsx';
import { fetchEmergencyRouteOptionsApi } from '../../services/api.ts';
import type { EmergencyRouteComparison } from '../../intelligence/emergencyIntelligence.ts';
import type {
  BhopalNetworkGraph,
  NavSectionId,
  RoutePrediction,
} from '../../types/traffic.ts';

interface EmergencyIntelligencePanelProps {
  network: BhopalNetworkGraph;
  onShowRouteOnMap?: (route: RoutePrediction) => void;
  onNavigate: (section: NavSectionId) => void;
}

export function EmergencyIntelligencePanel({
  network,
  onShowRouteOnMap,
  onNavigate,
}: EmergencyIntelligencePanelProps) {
  const { pushToast } = useToast();
  const [originId, setOriginId] = useState('aiims-bhopal');
  const [destinationId, setDestinationId] = useState('roshanpura');
  const [vehicleType, setVehicleType] = useState<'ambulance' | 'fire_tender' | 'police_escort'>(
    'ambulance',
  );
  const [algorithm, setAlgorithm] = useState<'astar' | 'dijkstra'>('astar');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<EmergencyRouteComparison | null>(null);

  const nameOf = (id: string) =>
    network.intersections.find((n) => n.id === id)?.name ?? id;

  const handleAnalyze = async (e: React.FormEvent) => {
    e.preventDefault();
    if (originId === destinationId) {
      setError('Select two different Bhopal intersections for route comparison.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const comparison = await fetchEmergencyRouteOptionsApi({
        originId,
        destinationId,
        algorithm,
        vehicleType,
      });
      setResult(comparison);
      pushToast({
        tone: 'success',
        title: `Analyzed ${comparison.candidates.length} emergency route option${comparison.candidates.length === 1 ? '' : 's'}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Emergency route analysis failed.';
      setError(msg);
      pushToast({ tone: 'error', title: 'Route analysis failed', detail: msg });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <NoticeBanner tone="warning">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <Shield className="w-3.5 h-3.5 shrink-0" />
          <span>
            Decision-support simulation only — reuses Dijkstra &amp; A* over current simulated Bhopal congestion and active closures. SAFETY_BLOCK prohibits roadside signal actuation.
          </span>
        </span>
      </NoticeBanner>

      <SectionCard
        title="Emergency Corridor Route Comparison"
        subtitle="Compare primary and alternate ambulance, fire tender, or police escort paths with congestion and closure impact."
        right={<ProvenanceChip kind="SIMULATED" labelOverride="Simulated ETA" />}
      >
        <form onSubmit={handleAnalyze} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <label className="space-y-1 block">
              <span className="text-[var(--uf-text-secondary)]">Vehicle Class</span>
              <select
                value={vehicleType}
                onChange={(e) =>
                  setVehicleType(e.target.value as 'ambulance' | 'fire_tender' | 'police_escort')
                }
                className={SELECT_CLS}
              >
                <option value="ambulance">Ambulance (108)</option>
                <option value="fire_tender">Fire Tender (101)</option>
                <option value="police_escort">Police Escort (100)</option>
              </select>
            </label>

            <label className="space-y-1 block">
              <span className="text-[var(--uf-text-secondary)]">Origin Junction</span>
              <select
                value={originId}
                onChange={(e) => setOriginId(e.target.value)}
                className={SELECT_CLS}
              >
                {network.intersections.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 block">
              <span className="text-[var(--uf-text-secondary)]">Destination Junction</span>
              <select
                value={destinationId}
                onChange={(e) => setDestinationId(e.target.value)}
                className={SELECT_CLS}
              >
                {network.intersections.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedTabs
              ariaLabel="Emergency routing algorithm"
              value={algorithm}
              onChange={setAlgorithm}
              items={[
                { id: 'astar', label: 'A* Heuristic' },
                { id: 'dijkstra', label: 'Dijkstra' },
              ]}
            />
            <button type="submit" disabled={busy} className={BUTTON_PRIMARY}>
              <Navigation className="w-3.5 h-3.5" />
              <span>{busy ? 'Evaluating Paths...' : 'Compare Emergency Routes'}</span>
            </button>
          </div>
        </form>

        {error && <NoticeBanner tone="error">{error}</NoticeBanner>}
      </SectionCard>

      {!result ? (
        <EmptyState
          title="No route comparison computed yet"
          description="Select origin, destination, and emergency vehicle class above to compare primary and backup corridors with closure-aware ETAs."
        />
      ) : !result.reachable ? (
        <NoticeBanner tone="error">
          No reachable emergency corridor exists under the current active road closures. Reopen a blocked segment in Route Planning to restore access.
        </NoticeBanner>
      ) : (
        <div className="space-y-3">
          {result.estimatedTimeSavedVsSlowestSec > 0 && (
            <div className="text-xs font-mono text-[var(--uf-good-fg)]">
              Estimated simulated ETA advantage vs. slowest backup route: -
              {result.estimatedTimeSavedVsSlowestSec}s (SIMULATED ESTIMATE)
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {result.candidates.map((cand) => (
              <div
                key={cand.id}
                className={`rounded-xl border p-4 space-y-3 text-xs flex flex-col justify-between ${
                  cand.recommended
                    ? 'bg-[var(--uf-bg)] border-[var(--uf-accent-bright)]/55'
                    : 'bg-[var(--uf-card)] border-[var(--uf-border)]'
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--uf-text-primary)]">
                      {cand.label}
                    </span>
                    <StatusBadge tone={cand.recommended ? 'good' : 'neutral'}>
                      {cand.recommended ? 'Fastest' : `+${cand.etaDeltaVsPrimarySec}s`}
                    </StatusBadge>
                  </div>

                  <div className="grid grid-cols-2 gap-2 font-mono tabular-nums">
                    <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2">
                      <div className="text-[10px] text-[var(--uf-text-muted)]">Est. ETA</div>
                      <div className="text-sm font-semibold text-[var(--uf-accent-bright)]">
                        {Math.floor(cand.route.predictedEtaSeconds / 60)}m{' '}
                        {cand.route.predictedEtaSeconds % 60}s
                      </div>
                    </div>
                    <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2">
                      <div className="text-[10px] text-[var(--uf-text-muted)]">Risk Score</div>
                      <div
                        className={`text-sm font-semibold ${
                          cand.riskScore >= 55
                            ? 'text-[var(--uf-error-fg)]'
                            : cand.riskScore >= 25
                              ? 'text-[var(--uf-warning-fg)]'
                              : 'text-[var(--uf-good-fg)]'
                        }`}
                      >
                        {cand.riskScore}/100
                      </div>
                    </div>
                  </div>

                  <div className="text-[11px] text-[var(--uf-text-secondary)]">
                    {(cand.route.totalDistanceMeters / 1000).toFixed(2)} km · BPR delay +
                    {cand.route.congestionDelaySeconds}s · Signal +{cand.route.signalDelaySeconds}s
                  </div>

                  <div className="text-[11px] text-[var(--uf-text-primary)] leading-relaxed">
                    {cand.route.nodeIds.map(nameOf).join(' → ')}
                  </div>

                  <p className="text-[11px] text-[var(--uf-text-secondary)] leading-relaxed">
                    {cand.rationale}
                  </p>

                  {cand.congestedSegmentNames.length > 0 && (
                    <div className="flex items-start gap-1.5 text-[11px] text-[var(--uf-warning-fg)]">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>Heavy congestion: {cand.congestedSegmentNames.join(', ')}</span>
                    </div>
                  )}

                  {cand.avoidedClosureSegmentNames.length > 0 && (
                    <div className="flex items-start gap-1.5 text-[11px] text-[var(--uf-good-fg)]">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>Avoids closure: {cand.avoidedClosureSegmentNames.join(', ')}</span>
                    </div>
                  )}
                </div>

                {onShowRouteOnMap && (
                  <button
                    type="button"
                    onClick={() => {
                      onShowRouteOnMap(cand.route);
                      onNavigate('map');
                    }}
                    className={`${BUTTON_SECONDARY} w-full`}
                  >
                    <MapIcon className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
                    <span>Show on Bhopal Map</span>
                  </button>
                )}
              </div>
            ))}
          </div>

          {result.corridorCoordination && (
            <SectionCard
              title="Emergency Green Corridor Coordination (Advisory)"
              subtitle={result.corridorCoordination.decisionSupportSummary}
              right={<StatusBadge tone="warning">Shadow Mode · Locked</StatusBadge>}
            >
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 font-mono tabular-nums">
                  <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                    <div className="text-[10px] font-sans text-[var(--uf-text-muted)]">
                      Baseline Simulated ETA
                    </div>
                    <div className="text-base font-semibold text-[var(--uf-text-primary)] mt-0.5">
                      {result.corridorCoordination.baselineTravelTimeSec}s
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                    <div className="text-[10px] font-sans text-[var(--uf-text-muted)]">
                      With Green Wave (Simulated)
                    </div>
                    <div className="text-base font-semibold text-[var(--uf-accent-bright)] mt-0.5">
                      {result.corridorCoordination.simulatedPreemptedTravelTimeSec}s
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3">
                    <div className="text-[10px] font-sans text-[var(--uf-text-muted)]">
                      Est. Time Saving (Sim)
                    </div>
                    <div className="text-base font-semibold text-[var(--uf-good-fg)] mt-0.5">
                      -{result.corridorCoordination.estimatedSavingSec}s
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-[var(--uf-text-secondary)]">
                    Affected Junctions ({result.corridorCoordination.affectedJunctions.length})
                  </div>
                  <div className="divide-y divide-[var(--uf-border)]/70 rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg)]">
                    {result.corridorCoordination.affectedJunctions.map((j) => (
                      <div
                        key={j.id}
                        className="px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-[var(--uf-text-primary)]">{j.name}</span>
                          <span className="ml-2 text-[11px] font-mono text-[var(--uf-text-muted)]">
                            {j.currentOccPct}% occ
                          </span>
                        </div>
                        <span className="text-[11px] text-[var(--uf-accent-bright)]">{j.recommendation}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div
                  className="text-[11px] text-[var(--uf-text-muted)]"
                  title={`Safety lock active: ${result.corridorCoordination.safetyLock}`}
                >
                  Simulation Safe Mode — roadside traffic controller preemption is permanently locked ({result.corridorCoordination.safetyLock}).
                </div>
              </div>
            </SectionCard>
          )}
        </div>
      )}
    </div>
  );
}
