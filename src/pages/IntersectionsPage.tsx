import { useMemo, useState } from 'react';
import { ArrowUpDown, ExternalLink, Search } from 'lucide-react';
import {
  BUTTON_SECONDARY,
  DataTableContainer,
  EmptyState,
  INPUT_CLS,
  PageHeader,
  ProvenanceChip,
  SectionCard,
  SegmentedTabs,
  StatusBadge,
  TABLE_HEAD_CLS,
  TABLE_TD_CLS,
  TABLE_TH_CLS,
  TABLE_TR_CLS,
} from '../components/ui/ControlRoomPrimitives.tsx';
import type { BhopalNetworkGraph, NavSectionId, SimulationSnapshot } from '../types/traffic.ts';

interface IntersectionsPageProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  onNavigate?: (section: NavSectionId) => void;
}

type SortKey = 'name' | 'occupancy' | 'queue' | 'vehicles';
type InspectorTab = 'live' | 'signal' | 'neighbors' | 'telemetry';

export function IntersectionsPage({
  network,
  snapshot,
  onNavigate,
}: IntersectionsPageProps) {
  const [query, setQuery] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'high_occupancy' | 'preempted'>('all');
  const [sortKey, setSortKey] = useState<SortKey>('occupancy');
  const [sortAsc, setSortAsc] = useState(false);
  const [selectedId, setSelectedId] = useState<string>(network.intersections[0]?.id ?? '');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('live');

  const rows = useMemo(() => {
    const filtered = network.intersections.filter((node) => {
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

    return filtered
      .map((node) => {
        const sig = snapshot?.signals[node.id];
        const queue = sig ? sig.queueByAxis.NS + sig.queueByAxis.EW : 0;
        const occ = Math.round(sig?.occupancyPct ?? 0);
        const vehs = sig
          ? sig.directionalCounts.N +
            sig.directionalCounts.S +
            sig.directionalCounts.E +
            sig.directionalCounts.W
          : 0;
        return { node, sig, queue, occ, vehs };
      })
      .sort((a, b) => {
        const mul = sortAsc ? 1 : -1;
        if (sortKey === 'name') return mul * a.node.name.localeCompare(b.node.name);
        if (sortKey === 'queue') return mul * (a.queue - b.queue);
        if (sortKey === 'vehicles') return mul * (a.vehs - b.vehs);
        return mul * (a.occ - b.occ);
      });
  }, [network.intersections, snapshot, query, filterMode, sortKey, sortAsc]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc((p) => !p);
    else {
      setSortKey(key);
      setSortAsc(key === 'name');
    }
  };

  const selectedNode =
    network.intersections.find((n) => n.id === selectedId) ??
    rows[0]?.node ??
    network.intersections[0];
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
    <div className="space-y-5">
      <PageHeader
        title="Bhopal Intersections Directory"
        description="Searchable, sortable inventory across all 14 monitored junctions with live signal phase, queues, and neighbor links."
        meta={
          <>
            <span className="font-mono text-[var(--uf-text-secondary)]">OSM BASEMAP</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-[var(--uf-warning-fg)]">SIMULATED TELEMETRY</span>
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--uf-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search junction or corridor..."
                aria-label="Search intersections"
                className={`${INPUT_CLS} pl-8 w-56`}
              />
            </div>

            <SegmentedTabs
              ariaLabel="Filter intersections"
              value={filterMode}
              onChange={setFilterMode}
              items={[
                { id: 'all', label: 'All (14)' },
                { id: 'high_occupancy', label: 'High Occupancy' },
                { id: 'preempted', label: 'Preempted' },
              ]}
            />
          </div>
        }
      />

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Left: Sortable 14-Row Table */}
        <div className="xl:col-span-7">
          <SectionCard>
            {rows.length === 0 ? (
              <EmptyState
                title="No matching intersections"
                description="Clear the search filter to inspect all 14 monitored Bhopal junctions."
                action={
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      setFilterMode('all');
                    }}
                    className={BUTTON_SECONDARY}
                  >
                    Reset Filters
                  </button>
                }
              />
            ) : (
              <DataTableContainer>
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className={TABLE_HEAD_CLS}>
                      <th className={TABLE_TH_CLS}>
                        <button
                          type="button"
                          onClick={() => toggleSort('name')}
                          className="inline-flex items-center gap-1 hover:text-[var(--uf-text-primary)]"
                        >
                          <span>Intersection</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th className={TABLE_TH_CLS}>Corridor</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>
                        <button
                          type="button"
                          onClick={() => toggleSort('occupancy')}
                          className="inline-flex items-center gap-1 hover:text-[var(--uf-text-primary)]"
                        >
                          <span>Congestion</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th className={`${TABLE_TH_CLS} text-right`}>
                        <button
                          type="button"
                          onClick={() => toggleSort('queue')}
                          className="inline-flex items-center gap-1 hover:text-[var(--uf-text-primary)]"
                        >
                          <span>Queue</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th className={`${TABLE_TH_CLS} text-right`}>
                        <button
                          type="button"
                          onClick={() => toggleSort('vehicles')}
                          className="inline-flex items-center gap-1 hover:text-[var(--uf-text-primary)]"
                        >
                          <span>Veh</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th className={TABLE_TH_CLS}>Phase</th>
                      <th className={TABLE_TH_CLS}>Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(({ node, sig, queue, occ, vehs }) => {
                      const active = node.id === selectedNode?.id;
                      const src = sig?.activeControlSource;
                      return (
                        <tr
                          key={node.id}
                          tabIndex={0}
                          aria-selected={active}
                          onClick={() => setSelectedId(node.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedId(node.id);
                            }
                          }}
                          className={`${TABLE_TR_CLS} cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--uf-focus)] ${
                            active ? 'bg-[var(--uf-raised)]' : ''
                          }`}
                        >
                          <td className={TABLE_TD_CLS}>
                            <div className="font-medium text-[var(--uf-text-primary)]">
                              {node.name}
                            </div>
                            <div className="text-[11px] text-[var(--uf-text-muted)]">
                              {node.area}
                            </div>
                          </td>
                          <td className={`${TABLE_TD_CLS} text-[var(--uf-text-secondary)] max-w-[140px] truncate`}>
                            {node.corridor}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right`}>
                            <StatusBadge
                              tone={occ >= 75 ? 'critical' : occ >= 50 ? 'warning' : 'good'}
                              className="font-mono font-semibold tabular-nums"
                            >
                              {occ}%
                            </StatusBadge>
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                            {queue}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-text-secondary)]`}>
                            {vehs}
                          </td>
                          <td className={`${TABLE_TD_CLS} font-mono whitespace-nowrap tabular-nums`}>
                            {sig ? `${sig.activeAxis} ${sig.phase} ${sig.remainingSeconds}s` : '—'}
                          </td>
                          <td className={`${TABLE_TD_CLS} font-mono text-[11px] whitespace-nowrap`}>
                            <span
                              className={
                                src === 'REAL_CV_INFERENCE'
                                  ? 'text-[var(--uf-accent-bright)]'
                                  : src === 'MANUAL'
                                    ? 'text-[var(--uf-info-fg)]'
                                    : 'text-[var(--uf-warning-fg)]'
                              }
                            >
                              {src === 'REAL_CV_INFERENCE'
                                ? 'CAMERA'
                                : src === 'MANUAL'
                                  ? 'MANUAL'
                                  : 'SIMULATED'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </DataTableContainer>
            )}
          </SectionCard>
        </div>

        {/* Right: Tabbed Detail Inspector */}
        <div className="xl:col-span-5">
          {selectedNode && (
            <SectionCard
              title={selectedNode.name}
              subtitle={`${selectedNode.area} · ${selectedNode.corridor} · ${selectedNode.lat.toFixed(4)}°N, ${selectedNode.lng.toFixed(4)}°E`}
              right={
                onNavigate && (
                  <button
                    type="button"
                    onClick={() => onNavigate('signals')}
                    className={BUTTON_SECONDARY}
                  >
                    <ExternalLink className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
                    <span>Signals</span>
                  </button>
                )
              }
            >
              <div className="border-b border-[var(--uf-border)] pb-3">
                <SegmentedTabs
                  ariaLabel="Intersection inspector sections"
                  value={inspectorTab}
                  onChange={setInspectorTab}
                  items={[
                    { id: 'live', label: 'Live State' },
                    { id: 'signal', label: 'Signal' },
                    { id: 'neighbors', label: 'Neighbors' },
                    { id: 'telemetry', label: 'Telemetry & XAI' },
                  ]}
                />
              </div>

              {inspectorTab === 'live' && (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3">
                      <div className="text-[var(--uf-text-secondary)]">NS / EW Queues (Sim)</div>
                      <div className="mt-1 font-mono tabular-nums text-base font-semibold text-[var(--uf-text-primary)]">
                        {selectedSignal?.queueByAxis.NS ?? 0} / {selectedSignal?.queueByAxis.EW ?? 0} veh
                      </div>
                    </div>
                    <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3">
                      <div className="text-[var(--uf-text-secondary)]">Occupancy (Sim)</div>
                      <div className="mt-1 font-mono tabular-nums text-base font-semibold text-[var(--uf-accent-bright)]">
                        {Math.round(selectedSignal?.occupancyPct ?? 0)}%
                      </div>
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3 space-y-2">
                    <div className="text-[var(--uf-text-secondary)] font-medium">
                      Directional Approach Counts
                    </div>
                    <div className="grid grid-cols-4 gap-2 font-mono tabular-nums text-center">
                      {(['N', 'S', 'E', 'W'] as const).map((dir) => (
                        <div
                          key={dir}
                          className="rounded-md bg-[var(--uf-card)] border border-[var(--uf-border)] py-2"
                        >
                          <div className="text-[var(--uf-text-muted)] text-[10px]">{dir}</div>
                          <div className="text-[var(--uf-text-primary)] font-semibold mt-0.5">
                            {selectedSignal?.directionalCounts[dir] ?? 0}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  {selectedRootCause && (
                    <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3 space-y-1">
                      <div className="text-[var(--uf-accent-bright)] font-medium">Root Cause Summary</div>
                      <p className="text-[var(--uf-text-secondary)] leading-relaxed">
                        {selectedRootCause.summary}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {inspectorTab === 'signal' && selectedSignal && (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 gap-3 font-mono tabular-nums">
                    <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3">
                      <div className="font-sans text-[var(--uf-text-secondary)]">Active Phase</div>
                      <div className="mt-1 text-base font-semibold text-[var(--uf-good-fg)]">
                        {selectedSignal.activeAxis} {selectedSignal.phase} ({selectedSignal.remainingSeconds}s)
                      </div>
                    </div>
                    <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3">
                      <div className="font-sans text-[var(--uf-text-secondary)]">Green Split NS / EW</div>
                      <div className="mt-1 text-base font-semibold text-[var(--uf-text-primary)]">
                        {selectedSignal.greenNsSeconds}s / {selectedSignal.greenEwSeconds}s
                      </div>
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3 space-y-1">
                    <div className="text-[var(--uf-text-secondary)]">Controller Rationale</div>
                    <p className="text-[var(--uf-text-primary)] leading-relaxed">
                      {selectedSignal.lastDecisionReason}
                    </p>
                  </div>
                  <div className="text-[11px] font-mono text-[var(--uf-text-muted)]">
                    Bounds: {selectedSignal.minGreenSeconds}s–{selectedSignal.maxGreenSeconds}s ·
                    Spillback guard: {selectedSignal.spillbackGated ? 'GATED' : 'Clear'} · Shadow mode enforced
                  </div>
                </div>
              )}

              {inspectorTab === 'neighbors' && (
                <div className="space-y-3 text-xs">
                  <div className="space-y-1.5">
                    <div className="text-[var(--uf-text-secondary)]">
                      Connected Adjacency ({selectedNode.neighborIds.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedNode.neighborIds.map((nid) => {
                        const n = network.intersections.find((x) => x.id === nid);
                        return (
                          <button
                            key={nid}
                            type="button"
                            onClick={() => setSelectedId(nid)}
                            className="px-2.5 py-1 rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] hover:border-[var(--uf-accent-bright)] text-[var(--uf-text-primary)] transition-colors"
                          >
                            {n?.name ?? nid}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[var(--uf-text-secondary)]">
                      Downstream Arrival Forecasts
                    </div>
                    {selectedForecasts.length === 0 ? (
                      <div className="text-[var(--uf-text-muted)]">
                        No downstream forecasts available for this junction.
                      </div>
                    ) : (
                      <div className="divide-y divide-[var(--uf-border)] rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)]">
                        {selectedForecasts.map((fc) => (
                          <div
                            key={`${fc.segmentId}-${fc.toIntersectionId}`}
                            className="px-3 py-2 flex items-center justify-between font-mono tabular-nums"
                          >
                            <span className="text-[var(--uf-text-primary)] font-sans">
                              → {fc.toIntersectionId}
                            </span>
                            <span className="text-[var(--uf-accent-bright)]">
                              ~{fc.expectedVehiclesNext30s} veh/30s ({fc.estimatedTravelTimeSec}s)
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {inspectorTab === 'telemetry' && (
                <div className="space-y-3 text-xs">
                  <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3 flex items-center justify-between">
                    <span className="text-[var(--uf-text-secondary)]">Active Control Source</span>
                    <ProvenanceChip
                      kind={
                        selectedPredictive?.activeControlSource === 'REAL_CV_INFERENCE'
                          ? 'CAMERA'
                          : selectedPredictive?.activeControlSource === 'MANUAL'
                            ? 'MANUAL'
                            : 'SIMULATED'
                      }
                    />
                  </div>
                  {selectedPredictive?.fallbackActive && (
                    <div className="rounded-lg bg-[#F59E0B]/10 border border-[#F59E0B]/35 p-2.5 text-[var(--uf-warning-fg)]">
                      {selectedPredictive.fallbackReason ?? 'Fallback to simulation active.'}
                    </div>
                  )}
                  <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3 space-y-1.5 font-mono tabular-nums">
                    <div className="font-sans text-[var(--uf-text-secondary)]">
                      Prediction Accuracy Metrics
                    </div>
                    {selectedAccuracyRows.length === 0 ? (
                      <div className="text-[var(--uf-text-muted)]">
                        No approach prediction rows recorded yet.
                      </div>
                    ) : (
                      selectedAccuracyRows.map((row) => (
                        <div
                          key={`${row.intersectionId}-${row.approachAxis}`}
                          className="flex items-center justify-between text-[var(--uf-text-primary)]"
                        >
                          <span>Approach {row.approachAxis}</span>
                          <span>
                            MAE {row.metrics.mae !== null ? row.metrics.mae : '—'} · RMSE{' '}
                            {row.metrics.rmse !== null ? row.metrics.rmse : '—'}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </SectionCard>
          )}
        </div>
      </div>
    </div>
  );
}
