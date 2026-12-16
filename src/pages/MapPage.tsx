import { useState } from 'react';
import { AlertTriangle, FastForward, RotateCcw, SkipForward, X } from 'lucide-react';
import { BhopalMap, type VehicleCategoryFilter } from '../map/BhopalMap.tsx';
import { DataProvenanceLine } from '../components/DataProvenanceLine.tsx';
import { BHOPAL_CORRIDORS, CORRIDOR_BY_ID } from '../coordination/corridors.ts';
import { updateSimulationControl } from '../services/api.ts';
import type {
  BhopalNetworkGraph,
  RoutePrediction,
  SimulationSnapshot,
} from '../types/traffic.ts';

interface MapPageProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  onSnapshotUpdate: (snap: SimulationSnapshot) => void;
  routeOverlay: RoutePrediction | null;
  onClearRouteOverlay: () => void;
}

export function MapPage({
  network,
  snapshot,
  onSnapshotUpdate,
  routeOverlay,
  onClearRouteOverlay,
}: MapPageProps) {
  const [selectedId, setSelectedId] = useState<string>(
    network.intersections[6]?.id ?? 'board-office',
  );
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null);
  const [selectedCorridorId, setSelectedCorridorId] = useState<string | null>(null);

  const [showTraffic, setShowTraffic] = useState(true);
  const [showSignals, setShowSignals] = useState(true);
  const [showVehicles, setShowVehicles] = useState(true);
  const [showCoordination, setShowCoordination] = useState(true);
  const [showCongestion, setShowCongestion] = useState(true);
  const [vehicleCategoryFilter, setVehicleCategoryFilter] =
    useState<VehicleCategoryFilter>('all');
  const [busy, setBusy] = useState(false);
  const [controlError, setControlError] = useState<string | null>(null);

  const selectedNode =
    network.intersections.find((n) => n.id === selectedId) ?? network.intersections[0];
  const selectedSignal = snapshot?.signals[selectedNode.id];
  const selectedTrafficState = snapshot?.predictiveControl?.trafficStates[selectedNode.id];
  const outboundForecasts =
    snapshot?.predictiveControl?.downstreamForecasts.filter(
      (f) => f.fromIntersectionId === selectedNode.id,
    ) ?? [];

  const selectedSegment = selectedSegmentId
    ? network.segments.find((s) => s.id === selectedSegmentId) ?? null
    : null;
  const selectedSegmentMetrics = selectedSegment
    ? snapshot?.segmentMetrics[selectedSegment.id]
    : undefined;

  const selectedCorridor = selectedCorridorId
    ? CORRIDOR_BY_ID.get(selectedCorridorId) ?? null
    : null;
  const selectedCorridorPlan = selectedCorridorId
    ? snapshot?.cityWideCoordination?.corridorPlans.find(
        (p) => p.corridorId === selectedCorridorId,
      ) ?? null
    : null;

  const handleStep = async () => {
    setBusy(true);
    setControlError(null);
    try {
      const snap = await updateSimulationControl({ action: 'step' });
      onSnapshotUpdate(snap);
    } catch (err) {
      setControlError(err instanceof Error ? err.message : 'Failed to step simulation.');
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    setBusy(true);
    setControlError(null);
    try {
      const snap = await updateSimulationControl({ action: 'reset', seed: 202604 });
      onSnapshotUpdate(snap);
    } catch (err) {
      setControlError(err instanceof Error ? err.message : 'Failed to reset simulation.');
    } finally {
      setBusy(false);
    }
  };

  const handleSpeedChange = async (speed: number) => {
    setBusy(true);
    setControlError(null);
    try {
      const snap = await updateSimulationControl({ speedMultiplier: speed });
      onSnapshotUpdate(snap);
    } catch (err) {
      setControlError(err instanceof Error ? err.message : 'Failed to change simulation speed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCorridorChange = (corridorId: string) => {
    const next = corridorId || null;
    setSelectedCorridorId(next);
    if (next) {
      const corr = CORRIDOR_BY_ID.get(next);
      if (corr && corr.intersectionIds.length > 0 && !corr.intersectionIds.includes(selectedId)) {
        setSelectedId(corr.intersectionIds[0]);
      }
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-50">
            Bhopal Geospatial Traffic Network
          </h2>
          <DataProvenanceLine
            source="REAL_OSM_GEOMETRY"
            details={[
              `${network.intersections.length} intersections · ${network.segments.length} road segments · ${BHOPAL_CORRIDORS.length} corridors · 5 zones`,
              `Overlay: SIMULATION${
                (snapshot?.predictiveControl?.activeCameraIntersections.length ?? 0) > 0
                  ? ` + REAL_CV_INFERENCE (${snapshot?.predictiveControl?.activeCameraIntersections.length})`
                  : ''
              } (Live municipal CCTV/ATC unconfigured)`,
              `Tick ${snapshot?.tick ?? 0} · ${snapshot?.summary.totalVehicles ?? 0} sim vehicles`,
            ]}
            className="mt-1"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-md border border-slate-800 bg-[#111827] p-0.5 text-xs">
            {[1, 2, 4].map((spd) => (
              <button
                key={spd}
                type="button"
                disabled={busy}
                onClick={() => void handleSpeedChange(spd)}
                className={`px-2.5 py-1.5 rounded font-mono tabular-nums transition-colors disabled:opacity-50 ${
                  (snapshot?.speedMultiplier ?? 1) === spd
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleStep()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-700 bg-[#111827] hover:bg-slate-800 text-xs font-medium text-slate-200 transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <SkipForward className="w-3.5 h-3.5" />
            <span>Step +1s</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleReset()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-slate-700 bg-[#111827] hover:bg-slate-800 text-xs font-medium text-slate-200 transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {controlError && (
        <div className="rounded-md bg-red-950/50 border border-red-800/70 px-4 py-2.5 text-xs text-red-200 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
            <span>{controlError}</span>
          </span>
          <button
            type="button"
            onClick={() => setControlError(null)}
            className="text-red-300 hover:text-red-100 text-[11px]"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Map + Right Inspector Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-8 min-w-0 space-y-3">
          {/* Independent GIS Layer Toggles, Vehicle Category Filter & Corridor Focus */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-slate-800/90 bg-[#111827]/70 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showTraffic}
                  onChange={(e) => setShowTraffic(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-900 accent-blue-600"
                />
                <span>Traffic</span>
              </label>

              <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showSignals}
                  onChange={(e) => setShowSignals(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-900 accent-blue-600"
                />
                <span>Signals</span>
              </label>

              <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showVehicles}
                  onChange={(e) => setShowVehicles(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-900 accent-blue-600"
                />
                <span>Vehicles</span>
              </label>

              {showVehicles && (
                <select
                  aria-label="Vehicle category filter"
                  value={vehicleCategoryFilter}
                  onChange={(e) =>
                    setVehicleCategoryFilter(e.target.value as VehicleCategoryFilter)
                  }
                  className="rounded border border-slate-700 bg-[#0B1120] px-2 py-1 text-[11px] text-slate-200 focus:outline-none focus:border-blue-500"
                >
                  <option value="all">All Classes</option>
                  <option value="private">Cars &amp; Autos</option>
                  <option value="two_wheeler">Two-Wheelers</option>
                  <option value="transit">Buses</option>
                  <option value="emergency">Emergency Only</option>
                </select>
              )}

              <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showCoordination}
                  onChange={(e) => setShowCoordination(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-900 accent-blue-600"
                />
                <span>Coordination</span>
              </label>

              <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showCongestion}
                  onChange={(e) => setShowCongestion(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-900 accent-blue-600"
                />
                <span>Propagation</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Corridor highlight"
                value={selectedCorridorId ?? ''}
                onChange={(e) => handleCorridorChange(e.target.value)}
                className="rounded border border-slate-700 bg-[#0B1120] px-2.5 py-1 text-[11px] text-slate-200 focus:outline-none focus:border-blue-500"
              >
                <option value="">All 5 Corridors</option>
                {BHOPAL_CORRIDORS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>

              {routeOverlay && (
                <div className="flex items-center gap-2 text-blue-300 text-[11px]">
                  <span>
                    Route ({(routeOverlay.totalDistanceMeters / 1000).toFixed(2)} km ·{' '}
                    {routeOverlay.predictedEtaSeconds}s)
                  </span>
                  <button
                    type="button"
                    onClick={onClearRouteOverlay}
                    className="text-slate-400 hover:text-slate-100 underline"
                  >
                    Clear
                  </button>
                </div>
              )}
            </div>
          </div>

          <BhopalMap
            network={network}
            snapshot={snapshot}
            selectedIntersectionId={selectedNode.id}
            onSelectIntersection={setSelectedId}
            selectedSegmentId={selectedSegmentId}
            onSelectSegment={setSelectedSegmentId}
            selectedCorridorId={selectedCorridorId}
            routeOverlay={routeOverlay}
            showTraffic={showTraffic}
            showVehicles={showVehicles}
            showSignals={showSignals}
            showCoordination={showCoordination}
            showCongestion={showCongestion}
            vehicleCategoryFilter={vehicleCategoryFilter}
            heightClass="h-[580px]"
          />
        </div>

        {/* Contextual GIS Intelligence Inspector */}
        <div className="xl:col-span-4 min-w-0 rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-5">
          {selectedCorridor && (
            <div className="rounded-md bg-[#0B1120] border border-cyan-800/60 p-3.5 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[11px] text-cyan-400 font-medium">
                    Highlighted Corridor ({selectedCorridor.primaryAxis})
                  </div>
                  <div className="text-sm font-semibold text-slate-100">
                    {selectedCorridor.name}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedCorridorId(null)}
                  className="p-1 text-slate-400 hover:text-slate-100 rounded"
                  aria-label="Clear corridor highlight"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="text-[11px] text-slate-400">
                {(selectedCorridor.totalLengthMeters / 1000).toFixed(2)} km ·{' '}
                {selectedCorridor.intersectionIds.length} intersections ·{' '}
                {selectedCorridor.segmentIds.length} road segments
              </div>
              {selectedCorridorPlan && (
                <div className="grid grid-cols-2 gap-2 pt-1 text-[11px] font-mono">
                  <div className="rounded bg-[#111827] border border-slate-800 p-2">
                    <div className="font-sans text-slate-500">Green Wave Prog. (Sim)</div>
                    <div className="text-emerald-400 font-semibold">
                      {selectedCorridorPlan.effectiveness.progressionIndexPct}%
                    </div>
                  </div>
                  <div className="rounded bg-[#111827] border border-slate-800 p-2">
                    <div className="font-sans text-slate-500">Corridor Speed (Sim)</div>
                    <div className="text-slate-200 font-semibold">
                      {selectedCorridorPlan.effectiveness.corridorAvgSpeedKmh} km/h
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {selectedSegment && (
            <div className="rounded-md bg-[#0B1120] border border-blue-800/60 p-3.5 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[11px] text-blue-400 font-medium">
                    Selected Road Segment · <span className="font-mono">{selectedSegment.id}</span>
                  </div>
                  <div className="text-sm font-semibold text-slate-100">
                    {selectedSegment.name}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedSegmentId(null)}
                  className="p-1 text-slate-400 hover:text-slate-100 rounded"
                  aria-label="Close road segment inspector"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="text-[11px] text-slate-400">
                {(selectedSegment.lengthMeters / 1000).toFixed(2)} km · {selectedSegment.lanes}{' '}
                lanes · Limit {selectedSegment.speedLimitKmh} km/h · {selectedSegment.roadClass}
              </div>
              <div className="grid grid-cols-3 gap-2 text-[11px] font-mono">
                <div className="rounded bg-[#111827] border border-slate-800 p-2">
                  <div className="font-sans text-slate-500">Sim Avg Speed</div>
                  <div className="text-slate-100 font-semibold">
                    {selectedSegmentMetrics?.avgSpeedKmh ?? selectedSegment.speedLimitKmh} km/h
                  </div>
                </div>
                <div className="rounded bg-[#111827] border border-slate-800 p-2">
                  <div className="font-sans text-slate-500">Sim Density</div>
                  <div className="text-slate-100 font-semibold">
                    {selectedSegmentMetrics?.densityVehPerKm ?? 0} v/km
                  </div>
                </div>
                <div className="rounded bg-[#111827] border border-slate-800 p-2">
                  <div className="font-sans text-slate-500">Sim Vehicles</div>
                  <div className="text-slate-100 font-semibold">
                    {selectedSegmentMetrics?.vehicleCount ?? 0}
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>
                  Sim Congestion:{' '}
                  <span className="text-slate-200 font-medium uppercase">
                    {selectedSegmentMetrics?.closed
                      ? selectedSegmentMetrics.closureSeverity === 'partial'
                        ? 'Partial Closure (50% Cap)'
                        : 'Full Closure'
                      : selectedSegmentMetrics?.congestionLevel ?? 'free'}
                  </span>
                </span>
                <span className="font-mono">
                  Sim Flow {selectedSegmentMetrics?.flowVehPerHour ?? 0} v/h
                </span>
              </div>
              <div className="text-[10px] text-slate-500">
                Geometry: Real OSM · Speed, congestion &amp; flow: Simulated Engine
              </div>
            </div>
          )}

          <div>
            <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
              <span>Selected Junction</span>
              <span className="font-mono text-[11px] text-slate-500">{selectedNode.id}</span>
            </div>
            <h3 className="mt-1 text-lg font-semibold text-slate-50">{selectedNode.name}</h3>
            <div className="mt-0.5 text-xs text-slate-400">
              {selectedNode.area} · {selectedNode.corridor}
            </div>
            <div className="mt-1 font-mono tabular-nums text-xs text-slate-500">
              {selectedNode.lat.toFixed(4)}° N, {selectedNode.lng.toFixed(4)}° E
            </div>
          </div>

          <div className="border-t border-slate-800 pt-4 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Signal Timing (Simulated)</span>
              <span
                className={`font-semibold font-mono ${
                  selectedSignal?.phase === 'ALL_RED'
                    ? 'text-rose-400'
                    : selectedSignal?.emergencyPreempted
                      ? 'text-red-400'
                      : selectedSignal?.phase === 'YELLOW'
                        ? 'text-amber-400'
                        : 'text-emerald-400'
                }`}
              >
                {selectedSignal
                  ? `${selectedSignal.activeAxis} ${selectedSignal.phase} · ${selectedSignal.remainingSeconds}s`
                  : 'Loading'}
              </span>
            </div>

            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Controller Mode</span>
              <span className="text-slate-200 capitalize">
                {selectedSignal?.controlMode.replace('_', ' ') ?? 'adaptive'}
              </span>
            </div>

            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Control Data Source</span>
              <span
                className={`font-mono text-[11px] ${
                  (selectedTrafficState?.activeControlSource ?? selectedSignal?.activeControlSource) ===
                  'REAL_CV_INFERENCE'
                    ? 'text-cyan-300'
                    : (selectedTrafficState?.activeControlSource ?? selectedSignal?.activeControlSource) ===
                        'MANUAL'
                      ? 'text-violet-300'
                      : 'text-sky-300'
                }`}
              >
                {selectedTrafficState?.activeControlSource ??
                  selectedSignal?.activeControlSource ??
                  'SIMULATION'}{' '}
                <span className="text-slate-500">(No live ATC)</span>
              </span>
            </div>

            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Sim Occupancy / Density</span>
              <span
                className={`font-mono tabular-nums font-medium ${
                  (selectedSignal?.occupancyPct ?? 0) >= 80
                    ? 'text-red-400'
                    : (selectedSignal?.occupancyPct ?? 0) >= 50
                      ? 'text-amber-400'
                      : 'text-slate-200'
                }`}
              >
                {selectedSignal?.occupancyPct ?? 0}%
              </span>
            </div>

            <div className="text-xs text-slate-400 bg-[#0B1120] border border-slate-800/80 rounded-md p-3">
              <div className="text-slate-300 font-medium mb-1">Latest Controller Decision</div>
              <div>{selectedSignal?.lastDecisionReason ?? 'Waiting for simulation tick'}</div>
            </div>
          </div>

          <div className="border-t border-slate-800 pt-4">
            <div className="text-xs font-medium text-slate-300 mb-2.5">
              Simulated Queue Length &amp; Crossings
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="bg-[#0B1120] border border-slate-800/80 rounded-md p-3">
                <div className="text-slate-400">N-S Queue</div>
                <div className="mt-1 text-lg font-mono tabular-nums font-semibold text-slate-100">
                  {selectedSignal?.queueByAxis.NS ?? 0}
                </div>
                <div className="mt-1 text-[11px] font-mono tabular-nums text-slate-500">
                  N: {selectedSignal?.directionalCounts.N ?? 0} · S:{' '}
                  {selectedSignal?.directionalCounts.S ?? 0}
                </div>
              </div>
              <div className="bg-[#0B1120] border border-slate-800/80 rounded-md p-3">
                <div className="text-slate-400">E-W Queue</div>
                <div className="mt-1 text-lg font-mono tabular-nums font-semibold text-slate-100">
                  {selectedSignal?.queueByAxis.EW ?? 0}
                </div>
                <div className="mt-1 text-[11px] font-mono tabular-nums text-slate-500">
                  E: {selectedSignal?.directionalCounts.E ?? 0} · W:{' '}
                  {selectedSignal?.directionalCounts.W ?? 0}
                </div>
              </div>
            </div>
          </div>

          {outboundForecasts.length > 0 && (
            <div className="border-t border-slate-800 pt-4 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-medium text-slate-300">
                  Downstream Prediction &amp; Model ETA
                </span>
                <span className="text-[11px] font-mono text-slate-500">
                  {outboundForecasts[0].speedSourceUsed === 'CALIBRATED_CV'
                    ? 'Calibrated CV'
                    : 'BPR Simulated'}
                </span>
              </div>
              <div className="space-y-1.5">
                {outboundForecasts.slice(0, 3).map((fc) => {
                  const targetNode = network.intersections.find(
                    (n) => n.id === fc.toIntersectionId,
                  );
                  return (
                    <div
                      key={fc.segmentId}
                      className="flex items-center justify-between rounded bg-[#0B1120] border border-slate-800 px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="text-slate-300 truncate pr-2">
                        → {targetNode?.name ?? fc.toIntersectionId}
                      </span>
                      <span className="font-mono tabular-nums text-cyan-300 shrink-0">
                        ETA {Math.round(fc.estimatedTravelTimeSec)}s ±{' '}
                        {Math.round(fc.travelTimeUncertaintySec)}s ({fc.expectedVehiclesNext30s} sim v/30s)
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {snapshot?.cityWideCoordination?.nodeStates[selectedNode.id] && (() => {
            const cNode = snapshot.cityWideCoordination.nodeStates[selectedNode.id];
            const cEdges = snapshot.cityWideCoordination.congestionPropagation.propagationEdges.filter(
              (e) =>
                e.fromIntersectionId === selectedNode.id ||
                e.toIntersectionId === selectedNode.id,
            );
            return (
              <div className="border-t border-slate-800 pt-4 text-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-300">Cooperative Coordination (Sim)</span>
                  <span
                    className={`font-mono text-[11px] capitalize ${
                      cNode.coordinationStatus === 'coordinated_active'
                        ? 'text-emerald-400'
                        : cNode.coordinationStatus === 'degraded_partial'
                          ? 'text-amber-400'
                          : 'text-rose-400'
                    }`}
                  >
                    {cNode.coordinationStatus.replace(/_/g, ' ')}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                  <div className="rounded bg-[#0B1120] border border-slate-800 p-2">
                    <div className="font-sans text-slate-500">Offset / Cycle</div>
                    <div className="text-cyan-300 font-semibold">
                      +{cNode.recommendedOffsetSec}s / {cNode.recommendedCycleSec}s
                    </div>
                  </div>
                  <div className="rounded bg-[#0B1120] border border-slate-800 p-2">
                    <div className="font-sans text-slate-500">Fresh Links</div>
                    <div className="text-slate-200 font-semibold">
                      {cNode.freshNeighborCount}/{cNode.connectedNeighborIds.length} · Cap{' '}
                      {cNode.downstreamCapacityPct}%
                    </div>
                  </div>
                </div>
                {cEdges.length > 0 && (
                  <div className="text-[11px] text-amber-300 font-mono">
                    Propagation alert: {cEdges[0].segmentName} ({cEdges[0].riskLevel}, score{' '}
                    {cEdges[0].propagationRiskScore})
                  </div>
                )}
              </div>
            );
          })()}

          <div className="border-t border-slate-800 pt-4">
            <div className="text-xs font-medium text-slate-300 mb-2">
              Connected Neighbor Intersections ({selectedNode.neighborIds.length})
            </div>
            <div className="flex flex-wrap gap-2">
              {selectedNode.neighborIds.map((nId) => {
                const neighbor = network.intersections.find((n) => n.id === nId);
                if (!neighbor) return null;
                return (
                  <button
                    key={nId}
                    type="button"
                    onClick={() => setSelectedId(nId)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-700 bg-[#0B1120] hover:border-blue-500 text-xs text-slate-300 hover:text-white transition-colors"
                  >
                    <FastForward className="w-3 h-3 text-slate-500" />
                    <span>{neighbor.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
