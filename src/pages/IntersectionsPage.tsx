import { useMemo, useState } from 'react';
import { ArrowUpDown, ExternalLink, Search } from 'lucide-react';
import {
  BUTTON_SECONDARY,
  DataTableContainer,
  EmptyState,
  INPUT_CLS,
  OperatorSummaryBar,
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
import {
  buildStandardJunctionMetrics,
  statusLabelToTone,
} from '../intelligence/dataQuality.ts';
import { buildJunctionVisibilitySummaries } from '../intelligence/trafficVisibility.ts';
import { MpNagarContextCard } from '../components/briefing/PresentationRunBriefing.tsx';
import { CameraObservationCard } from '../components/intelligence/CameraObservationCard.tsx';
import {
  CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
  TRAFFIC_COLOR_SPECS,
  ZERO_OBSERVATIONS_LABEL,
  getMappedSegmentIdsForObservation,
  hasAcceptedObservations,
  resolveSharedJunctionState,
  type CanonicalCameraObservation,
} from '../intelligence/sharedTrafficObservation.ts';
import type { BhopalNetworkGraph, NavSectionId, SimulationSnapshot } from '../types/traffic.ts';

interface IntersectionsPageProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  sharedObservation?: CanonicalCameraObservation | null;
  controlledDemoMode?: boolean;
  onResetDemoSession?: () => void;
  onNavigate?: (section: NavSectionId) => void;
  onNavigateToSignals?: (intersectionId: string) => void;
}

type SortKey = 'name' | 'occupancy' | 'queue' | 'vehicles';
type InspectorTab = 'live' | 'signal' | 'neighbors' | 'telemetry';

export function IntersectionsPage({
  network,
  snapshot,
  sharedObservation = null,
  controlledDemoMode = false,
  onResetDemoSession,
  onNavigate,
  onNavigateToSignals,
}: IntersectionsPageProps) {
  const [query, setQuery] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'high_occupancy' | 'preempted'>('all');
  const [sortKey, setSortKey] = useState<SortKey>('occupancy');
  const [sortAsc, setSortAsc] = useState(false);
  const [selectedId, setSelectedId] = useState<string>(
    network.intersections.find((n) => n.id === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID)?.id ??
      network.intersections[0]?.id ??
      '',
  );
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('live');

  const sharedById = useMemo(() => {
    const map = new Map<string, ReturnType<typeof resolveSharedJunctionState>>();
    for (const node of network.intersections) {
      map.set(
        node.id,
        resolveSharedJunctionState({
          network,
          intersectionId: node.id,
          snapshot,
          sharedObservation,
          controlledDemoMode,
        }),
      );
    }
    return map;
  }, [controlledDemoMode, network, sharedObservation, snapshot]);

  const standardJunctions = useMemo(
    () => buildStandardJunctionMetrics(network, snapshot),
    [network, snapshot],
  );
  const standardById = useMemo(
    () => new Map(standardJunctions.map((j) => [j.intersectionId, j])),
    [standardJunctions],
  );
  const visibilityById = useMemo(
    () =>
      new Map(
        buildJunctionVisibilitySummaries(network, snapshot).map((v) => [v.intersectionId, v]),
      ),
    [network, snapshot],
  );

  const rows = useMemo(() => {
    const filtered = network.intersections.filter((node) => {
      const std = standardById.get(node.id);
      const shared = sharedById.get(node.id);
      if (controlledDemoMode) {
        if (filterMode === 'high_occupancy' && shared?.trafficColor.key !== 'RED' && shared?.trafficColor.key !== 'ORANGE') {
          return false;
        }
        if (filterMode === 'preempted') return false;
      } else {
        if (filterMode === 'high_occupancy' && (std?.occupancyPct ?? 0) < 55) return false;
        if (filterMode === 'preempted' && !std?.emergencyPreempted) return false;
      }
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
        const std = standardById.get(node.id);
        const shared = sharedById.get(node.id);
        const queue = controlledDemoMode
          ? (shared?.usesCameraObservation && shared.cameraObservation ? shared.cameraObservation.estimatedQueueCount : 0)
          : (std?.queueLength ?? 0);
        const occ = controlledDemoMode
          ? (shared?.usesCameraObservation && shared.cameraObservation ? shared.cameraObservation.totalCrossings : 0)
          : (std?.occupancyPct ?? 0);
        const vehs = controlledDemoMode
          ? (shared?.usesCameraObservation && shared.cameraObservation ? shared.cameraObservation.activeTrackedVehicleCount : 0)
          : (std?.incomingVehicleCount ?? 0);
        return { node, sig, std, shared, queue, occ, vehs };
      })
      .sort((a, b) => {
        if (controlledDemoMode) {
          if (a.node.id === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID) return -1;
          if (b.node.id === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID) return 1;
        }
        const mul = sortAsc ? 1 : -1;
        if (sortKey === 'name') return mul * a.node.name.localeCompare(b.node.name);
        if (sortKey === 'queue') return mul * (a.queue - b.queue);
        if (sortKey === 'vehicles') return mul * (a.vehs - b.vehs);
        return mul * (a.occ - b.occ);
      });
  }, [controlledDemoMode, network.intersections, snapshot, standardById, sharedById, query, filterMode, sortKey, sortAsc]);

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
  const selectedStd = selectedNode ? standardById.get(selectedNode.id) : undefined;
  const selectedVis = selectedNode ? visibilityById.get(selectedNode.id) : undefined;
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
        title="Junctions"
        description={
          controlledDemoMode
            ? 'Controlled MP Nagar-only demo — only MP Nagar Zone-II receives accepted camera observations; all other locations remain zero awaiting camera data.'
            : 'View all 14 monitored Bhopal junctions, search by area, and click any row to see lights, waiting vehicles, and nearby roads.'
        }
        meta={
          controlledDemoMode ? (
            <>
              <span className="text-[var(--uf-text-secondary)] font-medium">Real road map</span>
              <span aria-hidden="true">·</span>
              <span className="text-[var(--uf-primary)] font-medium">Controlled demo · MP Nagar only</span>
            </>
          ) : (
            <>
              <span className="text-[var(--uf-text-secondary)] font-medium">Real road map</span>
              <span aria-hidden="true">·</span>
              <span className="text-[var(--uf-warning-fg)] font-medium">Simulated traffic</span>
            </>
          )
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--uf-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search junction or road..."
                aria-label="Search junctions"
                className={`${INPUT_CLS} pl-8 w-56`}
              />
            </div>

            <SegmentedTabs
              ariaLabel="Filter junctions"
              value={filterMode}
              onChange={setFilterMode}
              items={[
                { id: 'all', label: `All (${network.intersections.length})` },
                { id: 'high_occupancy', label: 'Busy Only' },
                { id: 'preempted', label: 'Emergency Active' },
              ]}
            />
          </div>
        }
      />

      {controlledDemoMode ? (() => {
        const mpState = sharedById.get(CONTROLLED_DEMO_ACTIVE_JUNCTION_ID);
        const mpObs = mpState?.usesCameraObservation ? mpState.cameraObservation : null;
        return (
          <OperatorSummaryBar
            tone={mpObs ? 'good' : 'neutral'}
            happening={
              mpObs
                ? `MP Nagar Zone-II camera recorded ${mpObs.totalCrossings} crossings (${mpObs.activeTrackedVehicleCount} in frame). All other locations remain zero.`
                : ZERO_OBSERVATIONS_LABEL
            }
            where="MP Nagar Zone-II (Jyoti) is the sole active camera target in Controlled Demo Mode."
            nextStep="Click MP Nagar Zone-II to inspect accepted observations, or switch Overview to Simulation View to view simulated traffic."
          />
        );
      })() : (() => {
        const busyCount = rows.filter((r) => r.occ >= 55).length;
        const busiest = [...rows].sort((a, b) => b.occ - a.occ)[0];
        return (
          <OperatorSummaryBar
            tone={busyCount >= 4 ? 'warning' : busyCount > 0 ? 'neutral' : 'good'}
            happening={`${busyCount} of ${rows.length} shown junctions currently have elevated traffic.`}
            where={busiest ? `${busiest.node.name} (${busiest.occ}% full, ${busiest.queue} waiting)` : 'No matching junctions'}
            nextStep="Click a junction row on the left to inspect its green light timing and waiting lines."
          />
        );
      })()}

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
                          <span>Junction</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th className={TABLE_TH_CLS}>Main Road</th>
                      <th className={`${TABLE_TH_CLS} text-right`}>
                        <button
                          type="button"
                          onClick={() => toggleSort('occupancy')}
                          className="inline-flex items-center gap-1 hover:text-[var(--uf-text-primary)]"
                        >
                          <span>Traffic Level</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th className={`${TABLE_TH_CLS} text-right`}>
                        <button
                          type="button"
                          onClick={() => toggleSort('queue')}
                          className="inline-flex items-center gap-1 hover:text-[var(--uf-text-primary)]"
                        >
                          <span>Waiting</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th className={`${TABLE_TH_CLS} text-right`}>
                        <button
                          type="button"
                          onClick={() => toggleSort('vehicles')}
                          className="inline-flex items-center gap-1 hover:text-[var(--uf-text-primary)]"
                        >
                          <span>Vehicles</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th className={TABLE_TH_CLS}>Light Now</th>
                      <th className={TABLE_TH_CLS}>Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(({ node, sig, std, shared, queue, occ, vehs }) => {
                      const active = node.id === selectedNode?.id;
                      const src = sig?.activeControlSource;
                      const colorSpec = shared?.trafficColor ?? TRAFFIC_COLOR_SPECS.GREY;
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
                            {controlledDemoMode ? (
                              <span
                                className="inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums"
                                style={{
                                  backgroundColor: colorSpec.bgHex,
                                  borderColor: colorSpec.borderHex,
                                  color: colorSpec.textHex,
                                }}
                              >
                                {shared?.usesCameraObservation
                                  ? `${colorSpec.shortLabel} · ${occ}x`
                                  : 'Awaiting'}
                              </span>
                            ) : (
                              <StatusBadge
                                tone={std ? statusLabelToTone(std.status) : 'neutral'}
                                className="font-mono font-semibold tabular-nums"
                              >
                                {std && std.occupancyPct !== null ? `${std.status} · ${occ}%` : 'Unavailable'}
                              </StatusBadge>
                            )}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                            {controlledDemoMode
                              ? (shared?.usesCameraObservation ? queue : 0)
                              : (std?.queueLength !== null && std?.queueLength !== undefined ? queue : '—')}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums text-[var(--uf-text-secondary)]`}>
                            {controlledDemoMode
                              ? (shared?.usesCameraObservation ? vehs : 0)
                              : (std?.incomingVehicleCount !== null && std?.incomingVehicleCount !== undefined ? vehs : '—')}
                          </td>
                          <td className={`${TABLE_TD_CLS} font-mono whitespace-nowrap tabular-nums`}>
                            {controlledDemoMode
                              ? 'Shadow Only'
                              : (sig ? `${sig.activeAxis} ${sig.phase} ${sig.remainingSeconds}s` : '—')}
                          </td>
                          <td className={`${TABLE_TD_CLS} text-[11px] whitespace-nowrap`}>
                            {controlledDemoMode ? (
                              <span className={shared?.usesCameraObservation ? 'text-[var(--uf-good-fg)] font-semibold' : 'text-[var(--uf-text-muted)]'}>
                                {shared?.usesCameraObservation ? shared.sourceLabel : 'Awaiting'}
                              </span>
                            ) : (
                              <span
                                className={
                                  src === 'REAL_CV_INFERENCE'
                                    ? 'text-[var(--uf-accent-bright)] font-medium'
                                    : 'text-[var(--uf-text-secondary)]'
                                }
                              >
                                {std?.provenance === 'Local Camera Observation'
                                  ? 'Local Camera'
                                  : std?.provenance === 'Simulated Traffic'
                                    ? 'Simulated'
                                    : 'Unavailable'}
                              </span>
                            )}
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
                (onNavigateToSignals || onNavigate) && (
                  <button
                    type="button"
                    onClick={() => {
                      if (onNavigateToSignals) {
                        onNavigateToSignals(selectedNode.id);
                      } else {
                        onNavigate?.('signals');
                      }
                    }}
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
                    { id: 'live', label: 'Current Traffic' },
                    { id: 'signal', label: 'Signal Light' },
                    { id: 'neighbors', label: 'Nearby Roads' },
                    { id: 'telemetry', label: 'Data Source' },
                  ]}
                />
              </div>

              {inspectorTab === 'live' && controlledDemoMode && selectedNode.id !== CONTROLLED_DEMO_ACTIVE_JUNCTION_ID && (
                <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-4 text-center space-y-1.5 text-xs">
                  <div className="font-semibold text-[#64748B]">{ZERO_OBSERVATIONS_LABEL}</div>
                  <p className="text-[var(--uf-text-secondary)] leading-relaxed">
                    In Controlled Demo Mode, only <strong>MP Nagar Zone-II (Jyoti)</strong> receives accepted camera observations. No simulated queue, occupancy, or directional values are displayed here.
                  </p>
                </div>
              )}

              {inspectorTab === 'live' && (!controlledDemoMode || selectedNode.id === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID) && (
                <div className="space-y-3 text-xs">
                  {controlledDemoMode && !sharedById.get(selectedNode.id)?.usesCameraObservation && (
                    <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3 text-xs text-[#64748B]">
                      <strong>{ZERO_OBSERVATIONS_LABEL}.</strong> Open Traffic Cameras or Presentation Mode to run MP Nagar video analysis.
                    </div>
                  )}
                  {!controlledDemoMode && (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <StatusBadge tone={selectedStd ? statusLabelToTone(selectedStd.status) : 'neutral'}>
                          {selectedStd?.status ?? 'Unavailable'}
                        </StatusBadge>
                        <span className="text-[11px] text-[var(--uf-text-muted)] tabular-nums">
                          Updated:{' '}
                          {selectedStd?.lastUpdatedIso
                            ? new Date(selectedStd.lastUpdatedIso).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                              })
                            : 'Unavailable'}{' '}
                          · {selectedStd?.provenance ?? 'Unavailable'}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3">
                          <div className="text-[var(--uf-text-secondary)]">Waiting Queue (Stopped)</div>
                          <div className="mt-1 font-mono tabular-nums text-base font-semibold text-[var(--uf-text-primary)]">
                            {selectedSignal?.queueByAxis.NS ?? 0} NS / {selectedSignal?.queueByAxis.EW ?? 0} EW
                          </div>
                          <div className="text-[10px] text-[var(--uf-text-muted)]">
                            Est. length:{' '}
                            {selectedVis?.queueLengthMeters !== null && selectedVis?.queueLengthMeters !== undefined
                              ? `${selectedVis.queueLengthMeters} m (Sim)`
                              : 'Unavailable'}
                          </div>
                        </div>
                        <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3">
                          <div className="text-[var(--uf-text-secondary)]">Downstream Occupancy</div>
                          <div className="mt-1 font-mono tabular-nums text-base font-semibold text-[var(--uf-accent-bright)]">
                            {selectedStd?.occupancyPct !== null && selectedStd?.occupancyPct !== undefined
                              ? `${selectedStd.occupancyPct}%`
                              : 'Unavailable'}
                          </div>
                          <div className="text-[10px] text-[var(--uf-text-muted)]">
                            Leaving-road PCU load
                          </div>
                        </div>
                        <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3">
                          <div className="text-[var(--uf-text-secondary)]">On Approaches Now</div>
                          <div className="mt-1 font-mono tabular-nums text-base font-semibold text-[var(--uf-text-primary)]">
                            {selectedVis?.vehiclesOnApproaches ?? 'Unavailable'} veh
                          </div>
                          <div className="text-[10px] text-[var(--uf-text-muted)]">
                            {selectedVis?.movingVehicles ?? 0} moving ·{' '}
                            {selectedVis?.approachFlowVehPerHr ?? '—'} veh/hr
                          </div>
                        </div>
                        <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3">
                          <div className="text-[var(--uf-text-secondary)]">Session Crossings</div>
                          <div className="mt-1 font-mono tabular-nums text-base font-semibold text-[var(--uf-text-primary)]">
                            {selectedVis?.cumulativeCrossings ?? 'Unavailable'}
                          </div>
                          <div className="text-[10px] text-[var(--uf-text-muted)]">
                            Per-junction wait: Unavailable
                          </div>
                        </div>
                      </div>
                      {selectedVis?.metricExplanation && (
                        <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-card)] px-3 py-2 text-[11px] text-[var(--uf-text-secondary)]">
                          {selectedVis.metricExplanation}
                        </div>
                      )}
                    </>
                  )}
                  {selectedNode.id === 'mp-nagar' && (
                    <MpNagarContextCard
                      calibrated={Boolean(selectedVis?.cameraObservation?.calibrated)}
                      compact
                    />
                  )}
                  {selectedVis?.recommendation && (
                    <div className="rounded-lg border border-[var(--uf-primary)]/30 bg-[var(--uf-primary)]/5 p-3 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--uf-text-primary)]">
                          Advisory Signal Recommendation
                        </span>
                        <StatusBadge
                          tone={
                            selectedVis.recommendation.safetyStatus === 'EMERGENCY_PREEMPT' ||
                            selectedVis.recommendation.safetyStatus === 'SAFETY_BLOCK_SPILLBACK'
                              ? 'critical'
                              : selectedVis.recommendation.safetyStatus === 'SAFETY_BLOCK_BOUNDS'
                                ? 'warning'
                                : 'info'
                          }
                        >
                          {selectedVis.recommendation.safetyLabel}
                        </StatusBadge>
                      </div>
                      <p className="text-[var(--uf-text-primary)] leading-snug">
                        {selectedVis.recommendation.headline}
                      </p>
                      <p className="text-[11px] text-[var(--uf-text-secondary)]">
                        {selectedVis.recommendation.reason}
                      </p>
                    </div>
                  )}
                  {sharedObservation &&
                    hasAcceptedObservations(sharedObservation) &&
                    sharedObservation.intersectionId === selectedNode.id && (
                      <CameraObservationCard
                        observation={sharedObservation}
                        junctionName={selectedNode.name}
                        mappedSegmentNames={Array.from(
                          getMappedSegmentIdsForObservation(network, sharedObservation),
                        ).map((id) => network.segments.find((s) => s.id === id)?.name ?? id)}
                        onResetDemo={onResetDemoSession}
                      />
                    )}
                  {selectedVis?.cameraObservation && (
                    <div className="rounded-lg border border-[var(--uf-accent-bright)]/40 bg-[var(--uf-bg-secondary)] p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--uf-text-primary)]">
                          Local Camera Observation (Separate from Sim)
                        </span>
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] text-[var(--uf-text-muted)] tabular-nums">
                            {selectedVis.cameraObservation.ageSec !== null
                              ? `${selectedVis.cameraObservation.ageSec}s ago`
                              : 'Time unavailable'}
                          </span>
                          <StatusBadge
                            tone={
                              selectedVis.cameraObservation.active
                                ? 'good'
                                : selectedVis.cameraObservation.isStale
                                  ? 'warning'
                                  : 'neutral'
                            }
                          >
                            {selectedVis.cameraObservation.active
                              ? 'Active'
                              : selectedVis.cameraObservation.isStale
                                ? 'Stale · Fallback'
                                : 'Fallback'}
                          </StatusBadge>
                        </div>
                      </div>
                      <div className="text-[11px] text-[var(--uf-text-secondary)] font-mono tabular-nums">
                        {selectedVis.cameraObservation.totalCrossings} crossings · Q~
                        {selectedVis.cameraObservation.estimatedQueueCount} veh ·{' '}
                        <span className="capitalize">{selectedVis.cameraObservation.congestionLevel}</span> · Speed:{' '}
                        {selectedVis.cameraObservation.calibratedSpeedKmh !== null
                          ? `${selectedVis.cameraObservation.calibratedSpeedKmh} km/h`
                          : 'Unavailable'}
                      </div>
                      <div className="text-[11px] text-[var(--uf-text-secondary)] font-mono tabular-nums">
                        N:{selectedVis.cameraObservation.directionCounts.N} · S:
                        {selectedVis.cameraObservation.directionCounts.S} · E:
                        {selectedVis.cameraObservation.directionCounts.E} · W:
                        {selectedVis.cameraObservation.directionCounts.W} · Mean conf.:{' '}
                        {Math.round(selectedVis.cameraObservation.meanConfidence * 100)}%
                      </div>
                      <div className="text-[10.5px] text-[var(--uf-text-muted)]">
                        Queue length:{' '}
                        <strong className="font-mono text-[var(--uf-text-primary)]">
                          {selectedVis.cameraObservation.estimatedQueueLengthMeters !== null
                            ? `~${selectedVis.cameraObservation.estimatedQueueLengthMeters} m (est.)`
                            : 'Unavailable (calibration required)'}
                        </strong>
                        {selectedVis.cameraObservation.mappedSegmentNames.length > 0
                          ? ` · Mapped: ${selectedVis.cameraObservation.mappedSegmentNames.join(', ')}`
                          : ''}
                      </div>
                    </div>
                  )}
                  {!controlledDemoMode && (
                    <div className="rounded-lg bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] p-3 space-y-2">
                      <div className="text-[var(--uf-text-secondary)] font-medium">
                        Direction-Wise Distribution (veh)
                      </div>
                      {(() => {
                        const dc = selectedStd?.directionCounts;
                        const maxVal = Math.max(1, dc?.N ?? 0, dc?.S ?? 0, dc?.E ?? 0, dc?.W ?? 0);
                        return (
                          <div className="space-y-2">
                            {(['N', 'S', 'E', 'W'] as const).map((dir) => {
                              const count = dc?.[dir] ?? 0;
                              const pct = Math.round((count / maxVal) * 100);
                              const label =
                                dir === 'N' ? 'North' : dir === 'S' ? 'South' : dir === 'E' ? 'East' : 'West';
                              return (
                                <div key={dir} className="flex items-center gap-2">
                                  <span className="w-11 text-[11px] font-medium text-[var(--uf-text-secondary)]">
                                    {label}
                                  </span>
                                  <div className="flex-1 h-2.5 rounded-full bg-[var(--uf-card)] border border-[var(--uf-border)] overflow-hidden">
                                    <div
                                      className="h-full bg-[var(--uf-secondary)] transition-all"
                                      style={{ width: `${pct}%` }}
                                    />
                                  </div>
                                  <span className="w-8 text-right font-mono tabular-nums font-semibold text-[var(--uf-text-primary)]">
                                    {dc ? count : '—'}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })()}
                    </div>
                  )}
                  {!controlledDemoMode && selectedRootCause && (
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
                    <div className="text-[var(--uf-text-secondary)]">Why this signal timing is set</div>
                    <p className="text-[var(--uf-text-primary)] leading-relaxed">
                      {selectedSignal.lastDecisionReason}
                    </p>
                  </div>
                  <div className="text-[11px] font-mono text-[var(--uf-text-muted)]">
                    Green limits: {selectedSignal.minGreenSeconds}s–{selectedSignal.maxGreenSeconds}s ·
                    Queue block guard: {selectedSignal.spillbackGated ? 'Blocked' : 'Clear'} · Safe mode active
                  </div>
                </div>
              )}

              {inspectorTab === 'neighbors' && (
                <div className="space-y-3 text-xs">
                  <div className="space-y-1.5">
                    <div className="text-[var(--uf-text-secondary)]">
                      Nearby Junctions ({selectedNode.neighborIds.length})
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
                              → {network.intersections.find((n) => n.id === fc.toIntersectionId)?.name ?? fc.toIntersectionId}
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
                      Forecast Error (lower is more accurate)
                    </div>
                    <div className="font-sans text-[11px] text-[var(--uf-text-muted)]">
                      Avg Error (MAE) = typical miss in vehicles · Error Spread (RMSE) = larger misses weighted more.
                    </div>
                    {selectedAccuracyRows.length === 0 ? (
                      <div className="text-[var(--uf-text-muted)]">
                        No approach forecast rows recorded yet.
                      </div>
                    ) : (
                      selectedAccuracyRows.map((row) => (
                        <div
                          key={`${row.intersectionId}-${row.approachAxis}`}
                          className="flex items-center justify-between text-[var(--uf-text-primary)]"
                        >
                          <span>Approach {row.approachAxis}</span>
                          <span>
                            Avg {row.metrics.mae !== null ? row.metrics.mae : '—'} · Spread{' '}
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
