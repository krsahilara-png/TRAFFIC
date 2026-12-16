import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { DataProvenanceLine } from '../components/DataProvenanceLine.tsx';
import type { BhopalNetworkGraph, SimulationSnapshot } from '../types/traffic.ts';

interface IntersectionsPageProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
}

export function IntersectionsPage({ network, snapshot }: IntersectionsPageProps) {
  const [query, setQuery] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'high_occupancy' | 'preempted'>('all');
  const [selectedId, setSelectedId] = useState<string>(network.intersections[0]?.id ?? '');

  const rows = useMemo(() => {
    return network.intersections.filter((node) => {
      const sig = snapshot?.signals[node.id];
      if (filterMode === 'high_occupancy' && (sig?.occupancyPct ?? 0) < 55) return false;
      if (filterMode === 'preempted' && !sig?.emergencyPreempted) return false;
      if (!query.trim()) return true;
      const q = query.toLowerCase();
      return (
        node.name.toLowerCase().includes(q) ||
        node.area.toLowerCase().includes(q) ||
        node.corridor.toLowerCase().includes(q)
      );
    });
  }, [network.intersections, snapshot, query, filterMode]);

  const selectedNode =
    network.intersections.find((n) => n.id === selectedId) ?? rows[0] ?? network.intersections[0];
  const selectedSignal = selectedNode ? snapshot?.signals[selectedNode.id] : undefined;
  const selectedPredictive = selectedNode
    ? snapshot?.predictiveControl?.trafficStates[selectedNode.id]
    : undefined;
  const selectedForecasts = selectedNode
    ? (snapshot?.predictiveControl?.downstreamForecasts ?? []).filter(
        (f) => f.fromIntersectionId === selectedNode.id,
      )
    : [];
  const selectedRootCause = selectedNode
    ? snapshot?.explainableAi?.rootCauseByIntersection[selectedNode.id]
    : undefined;
  const selectedAccuracyRows = selectedNode
    ? (snapshot?.explainableAi?.predictionAccuracy.byIntersectionApproach ?? []).filter(
        (row) => row.intersectionId === selectedNode.id,
      )
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div>
          <h2 className="text-xl font-semibold text-slate-50">
            Bhopal Intersection &amp; Road Graph Directory
          </h2>
          <DataProvenanceLine
            source="REAL_OSM_GEOMETRY"
            details={[
              `${network.intersections.length} intersections`,
              'Queue & directional metrics: Simulated Engine',
            ]}
            className="mt-1"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search junction or corridor..."
              className="pl-9 pr-3 py-2 rounded-md bg-[#111827] border border-slate-800 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500 w-56"
            />
          </div>

          <div className="inline-flex items-center p-0.5 rounded-md bg-[#111827] border border-slate-800 text-xs">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'high_occupancy', label: 'High Occupancy' },
                { id: 'preempted', label: 'Preempted' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterMode(tab.id)}
                className={`px-3 py-1.5 rounded transition-colors whitespace-nowrap ${
                  filterMode === tab.id
                    ? 'bg-blue-600 text-white font-medium'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-8 rounded-lg bg-[#111827] border border-slate-800 overflow-hidden">
          {rows.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-400 space-y-2">
              <div>No Bhopal intersections match the current search or filter.</div>
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setFilterMode('all');
                }}
                className="text-xs text-blue-400 hover:text-blue-300 underline"
              >
                Reset filters
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-[#0D1424] text-slate-400">
                    <th className="py-2.5 px-4 font-medium">Intersection</th>
                    <th className="py-2.5 px-4 font-medium">Active Source</th>
                    <th className="py-2.5 px-4 font-medium">Active Phase</th>
                    <th className="py-2.5 px-4 font-medium text-right">NS / EW Queue</th>
                    <th className="py-2.5 px-4 font-medium text-right">Occupancy</th>
                    <th className="py-2.5 px-4 font-medium text-right">Neighbors</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {rows.map((node) => {
                    const sig = snapshot?.signals[node.id];
                    const pred = snapshot?.predictiveControl?.trafficStates[node.id];
                    const activeSrc = pred?.activeControlSource ?? sig?.activeControlSource ?? 'SIMULATION';
                    const selected = node.id === selectedNode?.id;
                    return (
                      <tr
                        key={node.id}
                        onClick={() => setSelectedId(node.id)}
                        className={`cursor-pointer transition-colors ${
                          selected ? 'bg-blue-600/15' : 'hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-100">{node.name}</div>
                          <div className="text-slate-400 text-[11px]">{node.area}</div>
                        </td>
                        <td className="py-3 px-4 font-mono text-[11px] whitespace-nowrap">
                          <span
                            className={
                              activeSrc === 'REAL_CV_INFERENCE'
                                ? 'text-cyan-400 font-semibold'
                                : activeSrc === 'MANUAL'
                                  ? 'text-violet-400 font-semibold'
                                  : pred?.fallbackActive
                                    ? 'text-amber-400 font-semibold'
                                    : 'text-sky-400'
                            }
                          >
                            {activeSrc === 'REAL_CV_INFERENCE'
                              ? 'REAL_CV'
                              : activeSrc === 'MANUAL'
                                ? 'MANUAL'
                                : pred?.fallbackActive
                                  ? 'SIM (FALLBACK)'
                                  : 'SIMULATION'}
                          </span>
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap">
                          <span
                            className={
                              sig?.emergencyPreempted
                                ? 'text-red-400 font-semibold'
                                : sig?.spillbackGated
                                  ? 'text-amber-400 font-semibold'
                                  : 'text-emerald-400'
                            }
                          >
                            {sig
                              ? `${sig.activeAxis} ${sig.phase} (${sig.remainingSeconds}s)`
                              : '—'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                          {sig ? `${sig.queueByAxis.NS} / ${sig.queueByAxis.EW}` : '0 / 0'}
                        </td>
                        <td
                          className={`py-3 px-4 text-right font-mono tabular-nums font-medium ${
                            (sig?.occupancyPct ?? 0) >= 80
                              ? 'text-red-400'
                              : (sig?.occupancyPct ?? 0) >= 50
                                ? 'text-amber-400'
                                : 'text-slate-300'
                          }`}
                        >
                          {sig?.occupancyPct ?? 0}%
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-400">
                          {node.neighborIds.length}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Right Graph Topology Detail */}
        {selectedNode && (
          <div className="xl:col-span-4 rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
            <div>
              <div className="text-xs text-slate-400">Graph Node Inspection</div>
              <h3 className="mt-1 text-base font-semibold text-slate-100">{selectedNode.name}</h3>
              <div className="text-xs text-slate-400 mt-0.5">{selectedNode.corridor}</div>
              <div className="mt-1 font-mono tabular-nums text-xs text-slate-500">
                ID: {selectedNode.id} · {selectedNode.lat.toFixed(4)}° N, {selectedNode.lng.toFixed(4)}° E
              </div>
            </div>

            <div className="border-t border-slate-800 pt-4 text-xs space-y-2">
              <div className="font-medium text-slate-300">Cumulative Directional Counts (Simulated)</div>
              <div className="grid grid-cols-4 gap-2 font-mono tabular-nums text-center">
                {(['N', 'S', 'E', 'W'] as const).map((dir) => (
                  <div key={dir} className="rounded bg-[#0B1120] border border-slate-800 py-2">
                    <div className="text-slate-500">{dir}</div>
                    <div className="text-slate-100 font-semibold mt-0.5">
                      {selectedSignal?.directionalCounts[dir] ?? 0}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {selectedPredictive && (
              <div className="border-t border-slate-800 pt-4 text-xs space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-200">
                    Camera-Derived vs. Simulated State
                  </span>
                  <span
                    className={`font-mono text-[11px] font-semibold ${
                      selectedPredictive.activeControlSource === 'REAL_CV_INFERENCE'
                        ? 'text-cyan-400'
                        : selectedPredictive.activeControlSource === 'MANUAL'
                          ? 'text-violet-400'
                          : 'text-sky-400'
                    }`}
                  >
                    {selectedPredictive.activeControlSource}
                  </span>
                </div>

                {selectedPredictive.fallbackActive && selectedPredictive.fallbackReason && (
                  <div className="rounded bg-amber-950/50 border border-amber-800/70 px-2.5 py-2 text-[11px] text-amber-200">
                    {selectedPredictive.fallbackReason}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                  <div className="rounded bg-[#0B1120] border border-cyan-900/50 p-2.5 space-y-1">
                    <div className="text-cyan-400 font-sans font-medium">Camera-Derived (CV)</div>
                    {selectedPredictive.cameraDerived ? (
                      <>
                        <div className="text-slate-200">
                          Demand NS/EW: {selectedPredictive.cameraDerived.approachDemandScore.NS} /{' '}
                          {selectedPredictive.cameraDerived.approachDemandScore.EW}
                        </div>
                        <div className="text-slate-300">
                          Queue Est: {selectedPredictive.cameraDerived.perspectiveAdjustedQueueRange[0]}–
                          {selectedPredictive.cameraDerived.perspectiveAdjustedQueueRange[1]} veh
                        </div>
                        <div className="text-slate-400">
                          Conf {(selectedPredictive.confidence * 100).toFixed(0)}% · ±
                          {selectedPredictive.uncertaintyPct}% unc
                        </div>
                        <div className="text-slate-400">
                          Speed:{' '}
                          {selectedPredictive.calibrationAvailable &&
                          selectedPredictive.calibratedSpeedKmh !== null
                            ? `${selectedPredictive.calibratedSpeedKmh} km/h`
                            : 'Uncalibrated'}
                        </div>
                      </>
                    ) : (
                      <div className="text-slate-500 font-sans">
                        No active camera feed (safe simulation fallback active).
                      </div>
                    )}
                  </div>

                  <div className="rounded bg-[#0B1120] border border-slate-800 p-2.5 space-y-1">
                    <div className="text-sky-400 font-sans font-medium">Simulated Baseline</div>
                    <div className="text-slate-200">
                      Queue NS/EW: {selectedPredictive.simulatedBaseline.queueByAxis.NS} /{' '}
                      {selectedPredictive.simulatedBaseline.queueByAxis.EW}
                    </div>
                    <div className="text-slate-300">
                      Recv Cap NS/EW:{' '}
                      {selectedPredictive.simulatedBaseline.downstreamReceivingCapacityPct.NS}% /{' '}
                      {selectedPredictive.simulatedBaseline.downstreamReceivingCapacityPct.EW}%
                    </div>
                    <div className="text-slate-400">
                      Occupancy: {selectedPredictive.simulatedBaseline.occupancyPct}%
                    </div>
                  </div>
                </div>

                {selectedPredictive.cameraDerived && (
                  <div className="text-[11px] text-slate-500 leading-relaxed">
                    {selectedPredictive.perspectiveLimitationNote}
                  </div>
                )}

                {selectedForecasts.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <div className="text-[11px] font-medium text-slate-300">
                      Predicted Downstream Arrivals (Next Junctions)
                    </div>
                    {selectedForecasts.map((f) => {
                      const targetNode = network.intersections.find((n) => n.id === f.toIntersectionId);
                      return (
                        <div
                          key={`${f.segmentId}-${f.toIntersectionId}`}
                          className="rounded bg-[#0B1120] border border-slate-800 px-2.5 py-2 font-mono text-[11px] space-y-0.5"
                        >
                          <div className="flex items-center justify-between text-slate-200">
                            <span className="truncate font-sans font-medium">
                              → {targetNode?.name ?? f.toIntersectionId} ({f.axis})
                            </span>
                            <span className="text-cyan-400 shrink-0">
                              ~{f.estimatedTravelTimeSec}s ±{f.travelTimeUncertaintySec}s
                            </span>
                          </div>
                          <div className="text-slate-400">
                            Rate: {f.predictedArrivalRateVehPerMin} v/m ({f.expectedVehiclesNext30s} in
                            30s) · {f.speedUsedKmh} km/h ({f.speedSourceUsed === 'CALIBRATED_CV' ? 'Calibrated CV' : 'BPR Fallback'})
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {selectedSignal?.cvTelemetry && (
              <div className="border-t border-slate-800 pt-4 text-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-cyan-400">
                    Latest CV Telemetry Packet ({selectedSignal.cvTelemetry.sourceModel})
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {(selectedSignal.cvTelemetry.meanConfidence * 100).toFixed(0)}% conf
                  </span>
                </div>
                <div className="rounded-md bg-[#0B1120] border border-cyan-900/60 p-3 space-y-1.5 font-mono text-[11px]">
                  <div className="text-slate-200 truncate">
                    Video: {selectedSignal.cvTelemetry.videoFileName}
                  </div>
                  <div className="text-slate-300">
                    Crossings: {selectedSignal.cvTelemetry.totalCrossings} (N:
                    {selectedSignal.cvTelemetry.directionCounts.N} S:
                    {selectedSignal.cvTelemetry.directionCounts.S} E:
                    {selectedSignal.cvTelemetry.directionCounts.E} W:
                    {selectedSignal.cvTelemetry.directionCounts.W})
                  </div>
                  <div className="text-slate-500">
                    Measured: {selectedSignal.cvTelemetry.measuredAtIso}
                  </div>
                </div>
              </div>
            )}

            <div className="border-t border-slate-800 pt-4 text-xs space-y-2">
              <div className="font-medium text-slate-300">Connected Road Segments</div>
              <div className="space-y-2">
                {network.segments
                  .filter((s) => s.fromId === selectedNode.id || s.toId === selectedNode.id)
                  .map((seg) => {
                    const m = snapshot?.segmentMetrics[seg.id];
                    return (
                      <div
                        key={seg.id}
                        className="rounded-md bg-[#0B1120] border border-slate-800 p-2.5 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-slate-200 font-medium truncate">{seg.name}</div>
                          <div className="text-slate-500 font-mono tabular-nums">
                            {(seg.lengthMeters / 1000).toFixed(2)} km · {seg.lanes} lanes ·{' '}
                            {seg.axis}
                          </div>
                        </div>
                        <div className="text-right font-mono tabular-nums shrink-0">
                          <div className="text-slate-200">{m?.avgSpeedKmh ?? seg.speedLimitKmh} km/h</div>
                          <div className="text-slate-400">{m?.densityVehPerKm ?? 0} v/km</div>
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>

            {/* Module 6: Congestion Root-Cause Analysis (Observed Contributing Factors) */}
            {selectedRootCause && (
              <div className="border-t border-slate-800 pt-4 text-xs space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-200">
                    Congestion Contributing Factors
                  </span>
                  <span
                    className={`font-mono text-[11px] uppercase font-semibold ${
                      selectedRootCause.congestionSeverity === 'severe'
                        ? 'text-red-400'
                        : selectedRootCause.congestionSeverity === 'high'
                          ? 'text-amber-400'
                          : selectedRootCause.congestionSeverity === 'moderate'
                            ? 'text-sky-400'
                            : 'text-emerald-400'
                    }`}
                  >
                    {selectedRootCause.congestionSeverity}
                  </span>
                </div>

                <p className="text-[11px] text-slate-300 leading-relaxed">
                  {selectedRootCause.summary}
                </p>

                {selectedRootCause.factors.length === 0 ? (
                  <div className="rounded bg-[#0B1120] border border-slate-800 p-2.5 text-[11px] text-slate-500">
                    No elevated congestion stress factors detected on this intersection.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {selectedRootCause.factors.slice(0, 4).map((f) => (
                      <div
                        key={f.category}
                        className="rounded bg-[#0B1120] border border-slate-800 p-2.5 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-slate-200">
                            #{f.rank} {f.label}
                          </span>
                          <span className="font-mono text-[11px] text-amber-300 shrink-0">
                            Score {f.contributionScore} · {Math.round(f.confidence * 100)}% conf
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 leading-relaxed">
                          {f.evidence}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="text-[10px] text-slate-500 leading-relaxed">
                  {selectedRootCause.methodologyNote}
                </div>
              </div>
            )}

            {/* Module 6: Per-Intersection Prediction Accuracy */}
            <div className="border-t border-slate-800 pt-4 text-xs space-y-2">
              <div className="font-medium text-slate-300">
                Observed Prediction Accuracy (Matched Horizon Pairs)
              </div>
              {selectedAccuracyRows.length === 0 ? (
                <div className="text-[11px] text-slate-500">
                  Awaiting matched observations past the 15s prediction horizon.
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                  {selectedAccuracyRows.map((row) => (
                    <div
                      key={`${row.intersectionId}-${row.approachAxis}`}
                      className="rounded bg-[#0B1120] border border-slate-800 p-2.5 space-y-0.5"
                    >
                      <div className="text-cyan-400 font-sans font-medium">
                        {row.approachAxis} Approach ({row.metrics.matchedSamples} pairs)
                      </div>
                      <div className="text-slate-200">
                        MAE: {row.metrics.mae !== null ? row.metrics.mae : 'N/A'} · RMSE:{' '}
                        {row.metrics.rmse !== null ? row.metrics.rmse : 'N/A'}
                      </div>
                      <div className="text-slate-400">
                        MAPE: {row.metrics.mapePct !== null ? `${row.metrics.mapePct}%` : 'N/A'} · Bias:{' '}
                        {row.metrics.bias !== null ? row.metrics.bias : 'N/A'}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Module 7: Cooperative Neighbor State & Regional Zone */}
            {snapshot?.cityWideCoordination?.nodeStates[selectedNode.id] && (() => {
              const cNode = snapshot.cityWideCoordination.nodeStates[selectedNode.id];
              const zone = snapshot.cityWideCoordination.regionalBalance.zones.find((z) =>
                z.intersectionIds.includes(selectedNode.id),
              );
              return (
                <div className="border-t border-slate-800 pt-4 text-xs space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-200">
                      Neighbor Exchange &amp; Regional Zone
                    </span>
                    <span className="font-mono text-[11px] text-cyan-400 capitalize">
                      {cNode.coordinationStatus.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <div className="rounded bg-[#0B1120] border border-slate-800 p-2.5 font-mono text-[11px] space-y-1">
                    <div className="text-slate-200">
                      Fresh Links: {cNode.freshNeighborCount}/{cNode.connectedNeighborIds.length} ·
                      Offset +{cNode.recommendedOffsetSec}s · Adj{' '}
                      {cNode.recommendedGreenAdjustmentSec >= 0 ? '+' : ''}
                      {cNode.recommendedGreenAdjustmentSec}s
                    </div>
                    {zone && (
                      <div className="text-slate-400">
                        Zone: {zone.zoneName} ({zone.utilizationPct}% util · {zone.trend})
                      </div>
                    )}
                    {cNode.fallbackReason && (
                      <div className="text-amber-300 font-sans">Fallback: {cNode.fallbackReason}</div>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>
        )}
      </div>
    </div>
  );
}
