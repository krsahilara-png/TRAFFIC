import { useState } from 'react';
import type { User } from 'firebase/auth';
import { AlertTriangle, Ban, CheckCircle2, Map as MapIcon, Navigation, Unlock } from 'lucide-react';
import { DataProvenanceLine } from '../components/DataProvenanceLine.tsx';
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
      setRouteError(err instanceof Error ? err.message : 'Failed to compute predictive route.');
    } finally {
      setRouteLoading(false);
    }
  };

  const handleAddClosure = async (e: React.FormEvent) => {
    e.preventDefault();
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
        setClosureNotice('Road closure persisted to PostgreSQL and active vehicles updated.');
      } else {
        setClosureNotice('Road closure active in isolated sandbox session (sign in to persist).');
      }
    } catch (err) {
      setClosureError(err instanceof Error ? err.message : 'Failed to close segment.');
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
      setClosureNotice(`Reopened road segment "${segName}" and updated network routing.`);
    } catch (err) {
      setClosureError(err instanceof Error ? err.message : 'Failed to reopen road segment.');
    } finally {
      setReopeningId(null);
    }
  };

  const activeClosures = snapshot?.activeClosures ?? [];

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-800 pb-5">
        <h2 className="text-xl font-semibold text-slate-50">
          Dynamic Routing, Predictive ETA &amp; Road Closures
        </h2>
        <DataProvenanceLine
          source="PREDICTED"
          details={[
            'Algorithms: Dijkstra & A* (Haversine heuristic)',
            'Delay Model: BPR Congestion + Downstream Signal Wait',
            `${activeClosures.length} active road closures · ${snapshot?.summary.reroutedTrips ?? 0} rerouted trips`,
          ]}
          className="mt-1"
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Route & Predictive ETA Calculator */}
        <div className="xl:col-span-6 rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-5">
          <form onSubmit={handleComputeRoute} className="space-y-4">
            <h3 className="text-sm font-semibold text-slate-100">
              Shortest-Time Route &amp; Predictive ETA Engine
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1 block">
                <span className="text-slate-400">Origin Junction</span>
                <select
                  value={originId}
                  onChange={(e) => setOriginId(e.target.value)}
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                >
                  {network.intersections.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 block">
                <span className="text-slate-400">Destination Junction</span>
                <select
                  value={destinationId}
                  onChange={(e) => setDestinationId(e.target.value)}
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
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
              <div className="inline-flex items-center p-0.5 rounded-md bg-[#0B1120] border border-slate-800 text-xs">
                {(['astar', 'dijkstra'] as const).map((alg) => (
                  <button
                    key={alg}
                    type="button"
                    onClick={() => setAlgorithm(alg)}
                    className={`px-3 py-1.5 rounded transition-colors ${
                      algorithm === alg
                        ? 'bg-blue-600 text-white font-medium'
                        : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    {alg === 'astar' ? 'A* (Heuristic)' : 'Dijkstra'}
                  </button>
                ))}
              </div>

              <button
                type="submit"
                disabled={routeLoading}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium whitespace-nowrap disabled:opacity-50"
              >
                <Navigation className="w-3.5 h-3.5" />
                <span>{routeLoading ? 'Computing...' : 'Compute Predictive Route'}</span>
              </button>
            </div>
          </form>

          {routeError && (
            <div className="rounded-md bg-red-950/50 border border-red-800/70 px-3 py-2 text-xs text-red-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
              <span>{routeError}</span>
            </div>
          )}

          {route && (
            <div className="border-t border-slate-800 pt-4 space-y-4">
              {!route.reachable ? (
                <div className="text-xs text-red-400">
                  No reachable path found between these junctions with the current active road
                  closures. Reopen a road segment on the right to restore connectivity.
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                      <div className="text-slate-400">Predicted ETA</div>
                      <div className="mt-1 text-base font-mono tabular-nums font-semibold text-blue-400">
                        {Math.floor(route.predictedEtaSeconds / 60)}m {route.predictedEtaSeconds % 60}s
                      </div>
                    </div>
                    <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                      <div className="text-slate-400">Distance</div>
                      <div className="mt-1 text-base font-mono tabular-nums font-semibold text-slate-100">
                        {(route.totalDistanceMeters / 1000).toFixed(2)} km
                      </div>
                    </div>
                    <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                      <div className="text-slate-400">BPR Delay</div>
                      <div className="mt-1 text-base font-mono tabular-nums font-semibold text-amber-400">
                        +{route.congestionDelaySeconds}s
                      </div>
                    </div>
                    <div className="bg-[#0B1120] border border-slate-800 rounded-md p-3">
                      <div className="text-slate-400">Signal Delay</div>
                      <div className="mt-1 text-base font-mono tabular-nums font-semibold text-slate-200">
                        +{route.signalDelaySeconds}s
                      </div>
                    </div>
                  </div>

                  <div className="text-xs space-y-1.5">
                    <div className="text-slate-400 font-medium">
                      Corridor Sequence ({route.nodeIds.length} junctions · {route.algorithm.toUpperCase()})
                    </div>
                    <div className="text-slate-200 leading-relaxed">
                      {route.nodeIds.map(nameOfNode).join(' → ')}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      onShowRouteOnMap(route);
                      onNavigate('map');
                    }}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-xs font-medium text-slate-200"
                  >
                    <MapIcon className="w-3.5 h-3.5 text-blue-400" />
                    <span>Overlay Route on Bhopal Map</span>
                  </button>

                  {/* Module 7: Balanced Multi-Corridor Redistribution & Hysteresis Guard */}
                  {balancedPlan && balancedPlan.alternatives.length > 0 && (
                    <div className="border-t border-slate-800 pt-4 space-y-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-100">
                          Cooperative Corridor Load Redistribution
                        </span>
                        <span className="font-mono text-[11px] text-cyan-400">
                          Hysteresis: ≥{balancedPlan.hysteresisThresholdPct}% /{' '}
                          {balancedPlan.hysteresisCooldownTicks}-tick guard
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 leading-relaxed">
                        {balancedPlan.summary}
                      </p>
                      <div className="space-y-2">
                        {balancedPlan.alternatives.map((alt) => (
                          <div
                            key={alt.routeIndex}
                            className="rounded-md bg-[#0B1120] border border-slate-800 p-3 space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-mono font-semibold text-slate-100">
                                Route Option #{alt.routeIndex + 1} · Share {alt.assignedSharePct}%
                                {alt.recommended ? ' [PRIMARY]' : ''}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  onShowRouteOnMap(alt.route);
                                  onNavigate('map');
                                }}
                                className="text-[11px] text-blue-400 hover:text-blue-300 underline"
                              >
                                Show on Map
                              </button>
                            </div>
                            <div className="font-mono text-[11px] text-slate-400">
                              ETA {alt.predictedEtaSec}s · Cap-Adj Cost {alt.capacityAdjustedCostSec}s ·
                              Mean Occ {alt.meanOccupancyPct}% · Min Recv Cap{' '}
                              {alt.minDownstreamCapacityPct}%
                            </div>
                            <div className="text-[11px] text-slate-300">
                              {alt.route.nodeIds.map(nameOfNode).join(' → ')}
                            </div>
                            <div className="text-[11px] text-slate-500">{alt.rationale}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Road Closure & Dynamic Rerouting Panel */}
        <div className="xl:col-span-6 rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-5">
          <form onSubmit={handleAddClosure} className="space-y-4">
            <h3 className="text-sm font-semibold text-slate-100">
              Road Closure &amp; Dynamic Diversion Manager
            </h3>
            <div className="space-y-3 text-xs">
              <label className="space-y-1 block">
                <span className="text-slate-400">Bhopal Road Segment</span>
                <select
                  value={closureSegmentId}
                  onChange={(e) => setClosureSegmentId(e.target.value)}
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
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
                  <span className="text-slate-400">Closure Severity</span>
                  <select
                    value={closureSeverity}
                    onChange={(e) => setClosureSeverity(e.target.value as 'full' | 'partial')}
                    className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                  >
                    <option value="full">Full Closure (Impassable)</option>
                    <option value="partial">Partial Closure (50% Cap &amp; Speed)</option>
                  </select>
                </label>

                <label className="space-y-1 block">
                  <span className="text-slate-400">Closure Reason</span>
                  <input
                    type="text"
                    required
                    maxLength={180}
                    value={closureReason}
                    onChange={(e) => setClosureReason(e.target.value)}
                    className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                  />
                </label>
              </div>
            </div>

            {closureError && (
              <div className="rounded-md bg-red-950/50 border border-red-800/70 px-3 py-2 text-xs text-red-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
                <span>{closureError}</span>
              </div>
            )}
            {closureNotice && (
              <div className="rounded-md bg-emerald-950/40 border border-emerald-800/60 px-3 py-2 text-xs text-emerald-200 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                <span>{closureNotice}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={closureBusy}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-amber-600 hover:bg-amber-500 text-white text-xs font-medium disabled:opacity-50"
            >
              <Ban className="w-3.5 h-3.5" />
              <span>{closureBusy ? 'Applying...' : 'Apply Closure & Reroute'}</span>
            </button>
          </form>

          <div className="border-t border-slate-800 pt-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-200">Active Closures</span>
              <span className="font-mono tabular-nums text-slate-400">
                {activeClosures.length} active
              </span>
            </div>

            {activeClosures.length === 0 ? (
              <div className="py-5 text-xs text-slate-500">
                No road segments are currently closed. Full closures divert vehicles onto alternate
                road segments; partial closures halve lane capacity and speed limits.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70 text-xs">
                {activeClosures.map((c) => {
                  const seg = network.segments.find((s) => s.id === c.segmentId);
                  return (
                    <div key={c.segmentId} className="py-2.5 flex items-center justify-between gap-3">
                      <div>
                        <div className={c.severity === 'full' ? 'font-medium text-red-400' : 'font-medium text-amber-400'}>
                          {seg?.name ?? c.segmentId} · {c.severity === 'full' ? 'Full' : 'Partial 50%'}
                        </div>
                        <div className="text-slate-400">{c.reason || 'Active diversion'}</div>
                      </div>
                      {confirmReopenId === c.segmentId ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={reopeningId === c.segmentId}
                            onClick={() => void handleReopenSegment(c.segmentId)}
                            className="px-2.5 py-1.5 rounded border border-emerald-700/70 bg-emerald-950/50 hover:bg-emerald-900/50 text-emerald-200 whitespace-nowrap disabled:opacity-50"
                          >
                            {reopeningId === c.segmentId ? 'Reopening...' : 'Confirm Reopen'}
                          </button>
                          <button
                            type="button"
                            disabled={reopeningId === c.segmentId}
                            onClick={() => setConfirmReopenId(null)}
                            className="px-2 py-1.5 rounded border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-slate-300"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={reopeningId !== null}
                          onClick={() => setConfirmReopenId(c.segmentId)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-slate-200 whitespace-nowrap disabled:opacity-50"
                        >
                          <Unlock className="w-3.5 h-3.5 text-emerald-400" />
                          <span>Reopen</span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
