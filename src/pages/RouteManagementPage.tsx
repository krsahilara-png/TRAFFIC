import { useState } from 'react';
import type { User } from 'firebase/auth';
import { Ban, Map as MapIcon, Navigation, Unlock } from 'lucide-react';
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  ConfirmDialog,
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
} from '../components/ui/ControlRoomPrimitives.tsx';
import { RoadHealthPanel } from '../components/intelligence/RoadHealthPanel.tsx';
import { useToast } from '../components/ui/ToastProvider.tsx';
import {
  applySessionClosure,
  computeBalancedRouteApi,
  computeRouteApi,
  deletePersistedRoadClosure,
  persistRoadClosure,
} from '../services/api.ts';
import type { BalancedRoutePlan } from '../coordination/types.ts';
import type {
  BhopalNetworkGraph,
  NavSectionId,
  RoadClosureRecord,
  RoutePrediction,
  SimulationSnapshot,
} from '../types/traffic.ts';

interface RouteManagementPageProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  onSnapshotUpdate: (snap: SimulationSnapshot) => void;
  user: User | null;
  persistedClosures: RoadClosureRecord[];
  onRefreshDb: () => Promise<void>;
  onShowRouteOnMap: (route: RoutePrediction) => void;
  onNavigate: (section: NavSectionId) => void;
}

export function RouteManagementPage({
  network,
  snapshot,
  onSnapshotUpdate,
  user,
  persistedClosures,
  onRefreshDb,
  onShowRouteOnMap,
  onNavigate,
}: RouteManagementPageProps) {
  const { pushToast } = useToast();
  const [activeTab, setActiveTab] = useState<'routing' | 'road_health'>('routing');
  const [originId, setOriginId] = useState('lalghati');
  const [destinationId, setDestinationId] = useState('aiims-bhopal');
  const [algorithm, setAlgorithm] = useState<'astar' | 'dijkstra'>('astar');
  const [route, setRoute] = useState<RoutePrediction | null>(null);
  const [balancedPlan, setBalancedPlan] = useState<BalancedRoutePlan | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);

  const [closureSegmentId, setClosureSegmentId] = useState('seg-board-mpnagar');
  const [closureReason, setClosureReason] = useState('Metro viaduct girder maintenance');
  const [closureSeverity, setClosureSeverity] = useState<'full' | 'partial'>('full');
  const [closureBusy, setClosureBusy] = useState(false);
  const [reopeningId, setReopeningId] = useState<string | null>(null);
  const [confirmReopenId, setConfirmReopenId] = useState<string | null>(null);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
  const [closureError, setClosureError] = useState<string | null>(null);
  const [closureNotice, setClosureNotice] = useState<string | null>(null);

  const nameOfNode = (id: string) =>
    network.intersections.find((n) => n.id === id)?.name ?? id;

  const handleComputeRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    setRouteLoading(true);
    setRouteError(null);
    try {
      const [res, balanced] = await Promise.all([
        computeRouteApi({ originId, destinationId, algorithm }),
        computeBalancedRouteApi({ originId, destinationId, algorithm }),
      ]);
      setRoute(res);
      setBalancedPlan(balanced);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to compute predictive route.';
      setRouteError(msg);
      pushToast({ tone: 'error', title: 'Routing failed', detail: msg });
    } finally {
      setRouteLoading(false);
    }
  };

  const handleAddClosure = (e: React.FormEvent) => {
    e.preventDefault();
    setConfirmCloseOpen(true);
  };

  const executeAddClosure = async () => {
    setConfirmCloseOpen(false);
    setClosureBusy(true);
    setClosureError(null);
    setClosureNotice(null);
    try {
      const res = await applySessionClosure({
        segmentId: closureSegmentId,
        reason: closureReason,
        severity: closureSeverity,
        active: true,
      });
      onSnapshotUpdate(res.snapshot);

      if (user) {
        await persistRoadClosure({
          segmentId: closureSegmentId,
          reason: closureReason,
          severity: closureSeverity,
        });
        await onRefreshDb();
        const msg = 'Road closure persisted to Cloud SQL and active vehicles updated.';
        setClosureNotice(msg);
        pushToast({ tone: 'success', title: 'Closure applied', detail: msg });
      } else {
        const msg = 'Road closure active in isolated sandbox session (sign in to persist).';
        setClosureNotice(msg);
        pushToast({ tone: 'info', title: 'Sandbox closure applied', detail: msg });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to close segment.';
      setClosureError(msg);
      pushToast({ tone: 'error', title: 'Closure failed', detail: msg });
    } finally {
      setClosureBusy(false);
    }
  };

  const handleReopenSegment = async (segmentId: string) => {
    setReopeningId(segmentId);
    setClosureError(null);
    setClosureNotice(null);
    try {
      const res = await applySessionClosure({
        segmentId,
        reason: '',
        active: false,
      });
      onSnapshotUpdate(res.snapshot);

      const dbMatch = persistedClosures.find((c) => c.segmentId === segmentId && c.active);
      if (user && dbMatch) {
        await deletePersistedRoadClosure(dbMatch.id);
        await onRefreshDb();
      }
      setConfirmReopenId(null);
      const segName = network.segments.find((s) => s.id === segmentId)?.name ?? segmentId;
      const msg = `Reopened road segment "${segName}" and updated network routing.`;
      setClosureNotice(msg);
      pushToast({ tone: 'success', title: 'Segment reopened', detail: msg });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to reopen road segment.';
      setClosureError(msg);
      pushToast({ tone: 'error', title: 'Reopen failed', detail: msg });
    } finally {
      setReopeningId(null);
    }
  };

  const activeClosures = snapshot?.activeClosures ?? [];

  const activeConfirmSegment = confirmReopenId
    ? network.segments.find((s) => s.id === confirmReopenId) ?? null
    : null;

  return (
    <div className="space-y-5">
      <PageHeader
        meta={
          <>
            <span>Bhopal Road Network</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{network.intersections.length} Junctions</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{activeClosures.length} Active Closures</span>
          </>
        }
        title="Route & Diversions"
        description={`Plan the fastest route around closed or busy Bhopal roads. ${activeClosures.length} road(s) closed · ${snapshot?.summary.reroutedTrips ?? 0} simulated trips diverted.`}
        badges={
          <>
            <ProvenanceChip kind="SIMULATED" labelOverride="Practice Data" />
            <ProvenanceChip kind="OSM" labelOverride="Real Map" />
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedTabs
              ariaLabel="Route module view"
              value={activeTab}
              onChange={setActiveTab}
              items={[
                { id: 'routing', label: 'Routes & Closures' },
                { id: 'road_health', label: 'Road Condition & Maintenance' },
              ]}
            />
            <button
              type="button"
              onClick={() => onNavigate('map')}
              className={BUTTON_SECONDARY}
            >
              <MapIcon className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
              <span>Open Traffic Map</span>
            </button>
          </div>
        }
      />

      <OperatorSummaryBar
        tone={activeClosures.length > 0 ? 'warning' : 'good'}
        happening={
          activeClosures.length > 0
            ? `${activeClosures.length} road closure(s) active; vehicles are diverting automatically.`
            : 'All 20 monitored Bhopal road segments are currently open.'
        }
        where={
          activeClosures.length > 0
            ? activeClosures
                .slice(0, 2)
                .map((c) => network.segments.find((s) => s.id === c.segmentId)?.name ?? c.segmentId)
                .join(', ')
            : 'Check any junction pair below to preview travel times.'
        }
        nextStep={
          activeClosures.length > 0
            ? 'Review active closures on the right or reopen cleared roads.'
            : 'Pick start and end junctions to test a route, or block a road for maintenance.'
        }
      />

      {activeTab === 'road_health' ? (
        <RoadHealthPanel
          network={network}
          snapshot={snapshot}
          persistedClosures={persistedClosures}
          onShowRouteOnMap={onShowRouteOnMap}
          onNavigate={onNavigate}
        />
      ) : (
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Route & Predictive ETA Calculator */}
        <SectionCard
          className="xl:col-span-6"
          title="Find Fastest Route & Travel Time"
          subtitle="Includes current traffic delay and signal wait estimates"
        >
          <form onSubmit={handleComputeRoute} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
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
                ariaLabel="Route preference"
                value={algorithm}
                onChange={setAlgorithm}
                items={[
                  { id: 'astar', label: 'Fastest Estimate' },
                  { id: 'dijkstra', label: 'Shortest Time' },
                ]}
              />

              <button type="submit" disabled={routeLoading} className={BUTTON_PRIMARY}>
                <Navigation className="w-3.5 h-3.5" />
                <span>{routeLoading ? 'Finding...' : 'Find Route'}</span>
              </button>
            </div>
          </form>

          {routeError && <NoticeBanner tone="error">{routeError}</NoticeBanner>}

          {route && (
            <div className="border-t border-[var(--uf-border)] pt-4 space-y-4">
              {!route.reachable ? (
                <div className="text-xs text-[var(--uf-error-fg)]">
                  No reachable path found between these junctions with the current active road
                  closures. Reopen a road segment on the right to restore connectivity.
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] rounded-lg p-3">
                      <div className="text-[var(--uf-text-secondary)]">Predicted ETA</div>
                      <div className="mt-1 text-base font-mono tabular-nums font-semibold text-[var(--uf-accent)]">
                        {Math.floor(route.predictedEtaSeconds / 60)}m {route.predictedEtaSeconds % 60}s
                      </div>
                    </div>
                    <div className="bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] rounded-lg p-3">
                      <div className="text-[var(--uf-text-secondary)]">Distance</div>
                      <div className="mt-1 text-base font-mono tabular-nums font-semibold text-[var(--uf-text-primary)]">
                        {(route.totalDistanceMeters / 1000).toFixed(2)} km
                      </div>
                    </div>
                    <div className="bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] rounded-lg p-3">
                      <div className="text-[var(--uf-text-secondary)]">Traffic Delay</div>
                      <div className="mt-1 text-base font-mono tabular-nums font-semibold text-[var(--uf-warning-fg)]">
                        +{route.congestionDelaySeconds}s
                      </div>
                    </div>
                    <div className="bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] rounded-lg p-3">
                      <div className="text-[var(--uf-text-secondary)]">Signal Delay</div>
                      <div className="mt-1 text-base font-mono tabular-nums font-semibold text-[var(--uf-text-primary)]">
                        +{route.signalDelaySeconds}s
                      </div>
                    </div>
                  </div>

                  <div className="text-xs space-y-1.5">
                    <div className="text-[var(--uf-text-secondary)] font-medium">
                      Corridor Sequence ({route.nodeIds.length} junctions · {route.algorithm === 'astar' ? 'Fastest Estimate' : 'Shortest Time'})
                    </div>
                    <div className="text-[var(--uf-text-primary)] leading-relaxed">
                      {route.nodeIds.map(nameOfNode).join(' → ')}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      onShowRouteOnMap(route);
                      onNavigate('map');
                    }}
                    className={BUTTON_SECONDARY}
                  >
                    <MapIcon className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
                    <span>Overlay Route on Bhopal Map</span>
                  </button>

                  {balancedPlan && balancedPlan.alternatives.length > 0 && (
                    <div className="border-t border-[var(--uf-border)] pt-4 space-y-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--uf-text-primary)]">
                          Alternate Route Suggestions
                        </span>
                        <span className="font-mono text-[11px] text-[var(--uf-text-muted)]" title="Minimum difference before switching recommended route">
                          Switch guard: ≥{balancedPlan.hysteresisThresholdPct}%
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--uf-text-secondary)] leading-relaxed">
                        {balancedPlan.summary}
                      </p>
                      <div className="space-y-2">
                        {balancedPlan.alternatives.map((alt) => (
                          <div
                            key={alt.routeIndex}
                            className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3 space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-mono font-semibold text-[var(--uf-text-primary)]">
                                Option #{alt.routeIndex + 1} · {alt.assignedSharePct}% traffic share
                                {alt.recommended ? ' (Recommended)' : ''}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  onShowRouteOnMap(alt.route);
                                  onNavigate('map');
                                }}
                                className="text-[11px] text-[var(--uf-accent)] hover:underline"
                              >
                                Show on Map
                              </button>
                            </div>
                            <div className="font-mono tabular-nums text-[11px] text-[var(--uf-text-secondary)]">
                              ETA {alt.predictedEtaSec}s · Adj. Time {alt.capacityAdjustedCostSec}s ·
                              Avg Load {alt.meanOccupancyPct}% · Road Space{' '}
                              {alt.minDownstreamCapacityPct}%
                            </div>
                            <div className="text-[11px] text-[var(--uf-text-primary)]">
                              {alt.route.nodeIds.map(nameOfNode).join(' → ')}
                            </div>
                            <div className="text-[11px] text-[var(--uf-text-muted)]">{alt.rationale}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </SectionCard>

        {/* Road Closure & Dynamic Rerouting Panel */}
        <SectionCard
          className="xl:col-span-6"
          title="Road Closures & Diversions"
          subtitle="Close or restrict a road segment to test diversion routes"
        >
          <form onSubmit={handleAddClosure} className="space-y-4">
            <div className="space-y-3 text-xs">
              <label className="space-y-1 block">
                <span className="text-[var(--uf-text-secondary)]">Bhopal Road Segment</span>
                <select
                  value={closureSegmentId}
                  onChange={(e) => setClosureSegmentId(e.target.value)}
                  className={SELECT_CLS}
                >
                  {network.segments.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({(s.lengthMeters / 1000).toFixed(2)} km)
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 block">
                  <span className="text-[var(--uf-text-secondary)]">Closure Severity</span>
                  <select
                    value={closureSeverity}
                    onChange={(e) => setClosureSeverity(e.target.value as 'full' | 'partial')}
                    className={SELECT_CLS}
                  >
                    <option value="full">Full Closure (Impassable)</option>
                    <option value="partial">Partial Closure (50% Cap &amp; Speed)</option>
                  </select>
                </label>

                <label className="space-y-1 block">
                  <span className="text-[var(--uf-text-secondary)]">Closure Reason</span>
                  <input
                    type="text"
                    required
                    maxLength={180}
                    value={closureReason}
                    onChange={(e) => setClosureReason(e.target.value)}
                    className={INPUT_CLS}
                  />
                </label>
              </div>
            </div>

            {closureError && <NoticeBanner tone="error">{closureError}</NoticeBanner>}
            {closureNotice && <NoticeBanner tone="success">{closureNotice}</NoticeBanner>}

            <button
              type="submit"
              disabled={closureBusy}
              className="inline-flex items-center justify-center gap-2 min-h-[36px] px-4 py-1.5 rounded-lg bg-[#B45309] hover:bg-[#92400E] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Ban className="w-3.5 h-3.5" />
              <span>{closureBusy ? 'Applying...' : 'Apply Closure & Reroute'}</span>
            </button>
          </form>

          <div className="border-t border-[var(--uf-border)] pt-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-[var(--uf-text-primary)]">Active Closures</span>
              <span className="font-mono tabular-nums text-[var(--uf-text-secondary)]">
                {activeClosures.length} active
              </span>
            </div>

            {activeClosures.length === 0 ? (
              <EmptyState
                title="All 20 road segments open"
                description="Full closures divert vehicles onto alternate corridors; partial closures halve lane capacity and speed limits."
              />
            ) : (
              <div className="divide-y divide-[var(--uf-border)]/70 text-xs">
                {activeClosures.map((c) => {
                  const seg = network.segments.find((s) => s.id === c.segmentId);
                  return (
                    <div key={c.segmentId} className="py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-[var(--uf-text-primary)]">
                            {seg?.name ?? c.segmentId}
                          </span>
                          <StatusBadge tone={c.severity === 'full' ? 'critical' : 'warning'}>
                            {c.severity === 'full' ? 'Full Closure' : 'Partial 50%'}
                          </StatusBadge>
                        </div>
                        <div className="text-[var(--uf-text-secondary)] truncate">
                          {c.reason || 'Active diversion'}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={reopeningId !== null}
                        onClick={() => setConfirmReopenId(c.segmentId)}
                        className={BUTTON_SECONDARY}
                      >
                        <Unlock className="w-3.5 h-3.5 text-[var(--uf-good-fg)]" />
                        <span>Reopen</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </SectionCard>
      </div>
      )}

      <ConfirmDialog
        open={confirmCloseOpen}
        title="Apply road closure?"
        description={`Mark "${network.segments.find((s) => s.id === closureSegmentId)?.name ?? closureSegmentId}" as ${closureSeverity === 'full' ? 'fully closed' : 'partially closed (50% capacity)'} for "${closureReason}"? Simulated vehicles will divert automatically.`}
        confirmLabel={closureBusy ? 'Applying...' : 'Apply Closure'}
        tone="destructive"
        busy={closureBusy}
        onConfirm={() => void executeAddClosure()}
        onCancel={() => {
          if (!closureBusy) setConfirmCloseOpen(false);
        }}
      />

      <ConfirmDialog
        open={confirmReopenId !== null}
        title="Reopen road segment?"
        description={
          activeConfirmSegment
            ? `Remove active diversion on "${activeConfirmSegment.name}" and restore standard Bhopal graph routing.`
            : 'Remove active diversion on this segment and restore standard Bhopal graph routing.'
        }
        confirmLabel={reopeningId !== null ? 'Reopening...' : 'Reopen Segment'}
        tone="primary"
        busy={reopeningId !== null}
        onConfirm={() => {
          if (confirmReopenId) {
            void handleReopenSegment(confirmReopenId);
          }
        }}
        onCancel={() => {
          if (reopeningId === null) setConfirmReopenId(null);
        }}
      />
    </div>
  );
}
