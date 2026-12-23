import { useMemo, useState } from 'react';
import { ArrowRight, Map as MapIcon } from 'lucide-react';
import {
  buildStandardRoadMetrics,
  type StandardRoadMetricRow,
  type StandardizedRoadStatus,
} from '../../intelligence/dataQuality.ts';
import {
  CONTROLLED_DEMO_ACTIVE_JUNCTION_ID,
  TRAFFIC_COLOR_SPECS,
  ZERO_OBSERVATIONS_LABEL,
  resolveSharedJunctionState,
  resolveSharedSegmentState,
  type CanonicalCameraObservation,
} from '../../intelligence/sharedTrafficObservation.ts';
import type { JunctionVisibilitySummary } from '../../intelligence/trafficVisibility.ts';
import type { BhopalNetworkGraph, SimulationSnapshot } from '../../types/traffic.ts';

interface OverviewSchematicMapProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  selectedIntersectionId: string;
  onSelectIntersection: (id: string) => void;
  junctionSummaries: JunctionVisibilitySummary[];
  selectedSummary: JunctionVisibilitySummary | null;
  onInspect: () => void;
  onOpenFullMap: () => void;
  isTelemetryStale?: boolean;
  telemetryAgeSec?: number;
  controlledDemoMode?: boolean;
  sharedObservation?: CanonicalCameraObservation | null;
}

const VIEWBOX_WIDTH = 800;
const VIEWBOX_HEIGHT = 470;
const PAD_X = 116;
const PAD_Y = 48;

interface LabelPlacement {
  dx: number;
  dy: number;
  anchor: 'start' | 'middle' | 'end';
}

/**
 * Deterministic label offsets per known Bhopal junction id so labels sit cleanly
 * beside their circular markers without colliding in dense central corridors.
 */
const LABEL_PLACEMENTS: Record<string, LabelPlacement> = {
  lalghati: { dx: -12, dy: 4, anchor: 'end' },
  'vip-retghat': { dx: -12, dy: 4, anchor: 'end' },
  'nadra-bus': { dx: -12, dy: -8, anchor: 'end' },
  'bhopal-jn': { dx: 12, dy: -2, anchor: 'start' },
  polytechnic: { dx: -12, dy: 4, anchor: 'end' },
  roshanpura: { dx: -12, dy: 12, anchor: 'end' },
  'board-office': { dx: -12, dy: -12, anchor: 'end' },
  isbt: { dx: 12, dy: -6, anchor: 'start' },
  'mp-nagar': { dx: 13, dy: 5, anchor: 'start' },
  'bhel-govindpura': { dx: 12, dy: 4, anchor: 'start' },
  'rani-kamlapati': { dx: 12, dy: 6, anchor: 'start' },
  'arera-10no': { dx: -12, dy: 5, anchor: 'end' },
  'aiims-bhopal': { dx: 12, dy: 4, anchor: 'start' },
  'kolar-chunabhatti': { dx: 0, dy: 20, anchor: 'middle' },
};

function statusStrokeColor(status: StandardizedRoadStatus): string {
  switch (status) {
    case 'Smooth':
      return '#0D9488'; // Green/teal — crisp contrast on #FAF9FB
    case 'Moderate':
      return '#974800'; // Civic amber token
    case 'Heavy':
    case 'Severe':
    case 'Closed':
      return '#C93B2B'; // Red/coral
    case 'Unavailable':
    default:
      return '#94A3B8'; // Neutral slate grey
  }
}

function statusTextColor(status: StandardizedRoadStatus): string {
  switch (status) {
    case 'Smooth':
      return '#0F766E';
    case 'Moderate':
      return '#974800';
    case 'Heavy':
    case 'Severe':
    case 'Closed':
      return '#B91C1C';
    case 'Unavailable':
    default:
      return '#475569';
  }
}

function statusBadgeClasses(status: StandardizedRoadStatus): string {
  switch (status) {
    case 'Smooth':
      return 'bg-[#CCFBF1] text-[#0F766E] border-[#5EEAD4]';
    case 'Moderate':
      return 'bg-[var(--uf-warning-bg)] text-[var(--uf-warning-fg)] border-[var(--uf-warning-border)]/50';
    case 'Heavy':
    case 'Severe':
    case 'Closed':
      return 'bg-[var(--uf-error-bg)] text-[var(--uf-error-fg)] border-[var(--uf-error-border)]/45';
    case 'Unavailable':
    default:
      return 'bg-[var(--uf-neutral-bg)] text-[var(--uf-neutral-fg)] border-[var(--uf-border)]';
  }
}

function legendCategory(status: StandardizedRoadStatus): 'Smooth' | 'Moderate' | 'Heavy' | 'Unavailable' {
  if (status === 'Smooth') return 'Smooth';
  if (status === 'Moderate') return 'Moderate';
  if (status === 'Heavy' || status === 'Severe' || status === 'Closed') return 'Heavy';
  return 'Unavailable';
}

export function OverviewSchematicMap({
  network,
  snapshot,
  selectedIntersectionId,
  onSelectIntersection,
  junctionSummaries,
  selectedSummary,
  onInspect,
  onOpenFullMap,
  isTelemetryStale = false,
  telemetryAgeSec,
  controlledDemoMode = false,
  sharedObservation = null,
}: OverviewSchematicMapProps) {
  const [hoveredSegmentId, setHoveredSegmentId] = useState<string | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  const roadRows = useMemo(
    () =>
      buildStandardRoadMetrics(network, snapshot, {
        telemetryAgeSec,
        isTelemetryStale,
      }),
    [network, snapshot, telemetryAgeSec, isTelemetryStale],
  );

  const roadById = useMemo(
    () => new Map<string, StandardRoadMetricRow>(roadRows.map((r) => [r.segmentId, r])),
    [roadRows],
  );

  const summaryById = useMemo(
    () => new Map<string, JunctionVisibilitySummary>(junctionSummaries.map((j) => [j.intersectionId, j])),
    [junctionSummaries],
  );

  const demoSegmentStates = useMemo(() => {
    const map = new Map<string, ReturnType<typeof resolveSharedSegmentState>>();
    if (!controlledDemoMode) return map;
    for (const seg of network.segments) {
      map.set(
        seg.id,
        resolveSharedSegmentState({
          network,
          segmentId: seg.id,
          snapshot,
          sharedObservation,
          controlledDemoMode: true,
          isTelemetryStale,
        }),
      );
    }
    return map;
  }, [controlledDemoMode, isTelemetryStale, network, sharedObservation, snapshot]);

  const demoJunctionStates = useMemo(() => {
    const map = new Map<string, ReturnType<typeof resolveSharedJunctionState>>();
    if (!controlledDemoMode) return map;
    for (const node of network.intersections) {
      map.set(
        node.id,
        resolveSharedJunctionState({
          network,
          intersectionId: node.id,
          snapshot,
          sharedObservation,
          controlledDemoMode: true,
          isTelemetryStale,
        }),
      );
    }
    return map;
  }, [controlledDemoMode, isTelemetryStale, network, sharedObservation, snapshot]);

  // Aspect-preserving geographic projection derived solely from network coordinates.
  const project = useMemo(() => {
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;

    for (const node of network.intersections) {
      if (node.lat < minLat) minLat = node.lat;
      if (node.lat > maxLat) maxLat = node.lat;
      if (node.lng < minLng) minLng = node.lng;
      if (node.lng > maxLng) maxLng = node.lng;
    }
    for (const seg of network.segments) {
      for (const [lat, lng] of seg.waypoints) {
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
      }
    }

    if (!Number.isFinite(minLat) || !Number.isFinite(minLng)) {
      return () => ({ x: VIEWBOX_WIDTH / 2, y: VIEWBOX_HEIGHT / 2 });
    }

    const meanLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
    const cosLat = Math.cos(meanLatRad);
    const spanLat = Math.max(0.001, maxLat - minLat);
    const spanLngScaled = Math.max(0.001, (maxLng - minLng) * cosLat);

    const innerW = VIEWBOX_WIDTH - PAD_X * 2;
    const innerH = VIEWBOX_HEIGHT - PAD_Y * 2;
    const scale = Math.min(innerW / spanLngScaled, innerH / spanLat);

    const midLng = (minLng + maxLng) / 2;
    const midLat = (minLat + maxLat) / 2;

    return (lat: number, lng: number) => ({
      x: VIEWBOX_WIDTH / 2 + (lng - midLng) * cosLat * scale,
      y: VIEWBOX_HEIGHT / 2 - (lat - midLat) * scale,
    });
  }, [network.intersections, network.segments]);

  const nodePositions = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>();
    for (const node of network.intersections) {
      map.set(node.id, project(node.lat, node.lng));
    }
    return map;
  }, [network.intersections, project]);

  const segmentPolylines = useMemo(() => {
    const nodeLookup = new Map(network.intersections.map((n) => [n.id, n]));
    return network.segments.map((seg) => {
      const pts: [number, number][] =
        seg.waypoints.length >= 2
          ? seg.waypoints
          : (() => {
              const from = nodeLookup.get(seg.fromId);
              const to = nodeLookup.get(seg.toId);
              if (!from || !to) return [];
              return [
                [from.lat, from.lng],
                [to.lat, to.lng],
              ];
            })();

      const pointsAttr = pts
        .map(([lat, lng]) => {
          const p = project(lat, lng);
          return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
        })
        .join(' ');

      const row = roadById.get(seg.id);
      const status: StandardizedRoadStatus = row?.status ?? 'Unavailable';
      const strokeWidth = seg.roadClass === 'arterial' ? 4.2 : seg.roadClass === 'primary' ? 3.2 : 2.5;

      return {
        seg,
        row,
        status,
        pointsAttr,
        strokeWidth,
      };
    });
  }, [network.intersections, network.segments, project, roadById]);

  const hoveredRoad = hoveredSegmentId ? roadById.get(hoveredSegmentId) ?? null : null;
  const hoveredNode = hoveredNodeId ? summaryById.get(hoveredNodeId) ?? null : null;

  const hasAnyRealCamera = controlledDemoMode
    ? Array.from(demoJunctionStates.values()).some((j) => j.usesCameraObservation)
    : junctionSummaries.some((j) => j.cameraObservation?.active);
  const networkSourceLabel = controlledDemoMode
    ? hasAnyRealCamera
      ? 'MP Nagar Camera Observed'
      : 'Awaiting Camera Data'
    : !snapshot
      ? 'Unavailable'
      : hasAnyRealCamera
        ? 'Simulated + Local Camera'
        : 'Simulated Traffic';

  const statusCounts = useMemo(() => {
    if (controlledDemoMode) {
      const counts = { Smooth: 0, Moderate: 0, Heavy: 0, Unavailable: 0 };
      for (const state of demoSegmentStates.values()) {
        if (state.trafficColor.key === 'GREEN') counts.Smooth += 1;
        else if (state.trafficColor.key === 'ORANGE') counts.Moderate += 1;
        else if (state.trafficColor.key === 'RED') counts.Heavy += 1;
        else counts.Unavailable += 1;
      }
      return counts;
    }
    const counts = { Smooth: 0, Moderate: 0, Heavy: 0, Unavailable: 0 };
    for (const row of roadRows) {
      counts[legendCategory(row.status)] += 1;
    }
    return counts;
  }, [controlledDemoMode, demoSegmentStates, roadRows]);

  return (
    <section
      aria-label="Bhopal traffic network schematic map"
      className="flex flex-col flex-1 rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] text-[var(--uf-text-primary)] overflow-hidden shadow-[var(--uf-shadow-card)]"
    >
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[var(--uf-border)] bg-[var(--uf-card)]">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold tracking-tight text-[var(--uf-primary)]">
            Bhopal Traffic Network
          </h2>
          <p className="text-[12px] text-[var(--uf-text-secondary)]">
            Schematic view from network coordinates · Click any junction to inspect
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
              controlledDemoMode
                ? hasAnyRealCamera
                  ? 'border-[#86EFAC] bg-[#DCFCE7] text-[#166534]'
                  : 'border-[var(--uf-border)] bg-[var(--uf-neutral-bg)] text-[var(--uf-neutral-fg)]'
                : !snapshot
                  ? 'border-[var(--uf-border)] bg-[var(--uf-neutral-bg)] text-[var(--uf-neutral-fg)]'
                  : isTelemetryStale
                    ? 'border-[var(--uf-warning-border)]/50 bg-[var(--uf-warning-bg)] text-[var(--uf-warning-fg)]'
                    : 'border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] text-[var(--uf-primary-hover)]'
            }`}
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${
                controlledDemoMode
                  ? hasAnyRealCamera
                    ? 'bg-[#15803D]'
                    : 'bg-[#64748B]'
                  : !snapshot
                    ? 'bg-[#94A3B8]'
                    : isTelemetryStale
                      ? 'bg-[var(--uf-amber)]'
                      : 'bg-[#0D9488]'
              }`}
            />
            {!controlledDemoMode && isTelemetryStale && snapshot
              ? `Stale · ${networkSourceLabel}`
              : networkSourceLabel}
          </span>

          <button
            type="button"
            onClick={onOpenFullMap}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--uf-border)] bg-[var(--uf-card)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--uf-primary)] hover:bg-[var(--uf-bg-secondary)] hover:border-[var(--uf-border-strong)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--uf-primary-hover)] transition-colors"
          >
            <MapIcon className="w-3.5 h-3.5 text-[var(--uf-secondary)]" aria-hidden="true" />
            <span>Full Map</span>
          </button>
        </div>
      </div>

      {/* Light Civic SVG Schematic Map Canvas */}
      <div className="relative flex-1 min-h-[370px] sm:min-h-[410px] lg:min-h-[430px] bg-[var(--uf-bg)]">
        <svg
          viewBox={`0 0 ${VIEWBOX_WIDTH} ${VIEWBOX_HEIGHT}`}
          className="w-full h-full block"
          role="img"
          aria-label="Schematic map of Bhopal road segments and 14 monitored traffic junctions"
        >
          <defs>
            <pattern id="uf-light-grid-minor" width="40" height="40" patternUnits="userSpaceOnUse">
              <path
                d="M 40 0 L 0 0 0 40"
                fill="none"
                stroke="rgba(0, 20, 40, 0.032)"
                strokeWidth="1"
              />
            </pattern>
            <pattern id="uf-light-grid-major" width="160" height="160" patternUnits="userSpaceOnUse">
              <rect width="160" height="160" fill="url(#uf-light-grid-minor)" />
              <path
                d="M 160 0 L 0 0 0 160"
                fill="none"
                stroke="rgba(0, 20, 40, 0.058)"
                strokeWidth="1"
              />
            </pattern>
          </defs>

          {/* Main light background (#FAF9FB) + extremely subtle grid */}
          <rect x="0" y="0" width={VIEWBOX_WIDTH} height={VIEWBOX_HEIGHT} fill="#FAF9FB" />
          <rect x="0" y="0" width={VIEWBOX_WIDTH} height={VIEWBOX_HEIGHT} fill="url(#uf-light-grid-major)" />

          {/* Subtle North compass cue */}
          <g transform={`translate(${VIEWBOX_WIDTH - 34}, 30)`} aria-hidden="true">
            <circle r="14" fill="#FFFFFF" stroke="#C3C6CE" strokeWidth="1" />
            <path d="M 0 -8 L 3.5 3 L 0 0.5 L -3.5 3 Z" fill="#0F2942" />
            <text
              y="10.5"
              textAnchor="middle"
              fontSize="7"
              fontWeight="600"
              fill="#0F2942"
              className="select-none"
            >
              N
            </text>
          </g>

          {/* Neutral Slate/Grey Road Casings */}
          <g fill="none" strokeLinecap="round" strokeLinejoin="round">
            {segmentPolylines.map(({ seg, pointsAttr, strokeWidth }) => {
              if (!pointsAttr) return null;
              return (
                <polyline
                  key={`casing-${seg.id}`}
                  points={pointsAttr}
                  stroke="#CBD5E1"
                  strokeWidth={strokeWidth + 3.2}
                  strokeOpacity="0.9"
                />
              );
            })}
          </g>

          {/* Road Condition Lines */}
          <g fill="none" strokeLinecap="round" strokeLinejoin="round">
            {segmentPolylines.map(({ seg, row, status, pointsAttr, strokeWidth }) => {
              if (!pointsAttr) return null;
              const isHovered = hoveredSegmentId === seg.id;
              const demoState = demoSegmentStates.get(seg.id);
              const color = controlledDemoMode
                ? demoState?.trafficColor.hex ?? TRAFFIC_COLOR_SPECS.GREY.hex
                : statusStrokeColor(status);
              const isDashed = controlledDemoMode
                ? !demoState?.usesCameraObservation
                : status === 'Closed' || status === 'Unavailable';
              const isConnectedToSelected =
                seg.fromId === selectedIntersectionId || seg.toId === selectedIntersectionId;
              const tooltipTitle = controlledDemoMode
                ? demoState?.usesCameraObservation && demoState.cameraObservation
                  ? `${seg.name} · ${demoState.trafficColor.label} (${demoState.sourceLabel}) · ${demoState.cameraObservation.totalCrossings} crossings`
                  : `${seg.name} · ${ZERO_OBSERVATIONS_LABEL}`
                : `${seg.name} · ${status} · Speed: ${
                    row?.avgSpeedKmh !== null && row?.avgSpeedKmh !== undefined
                      ? `${row.avgSpeedKmh} km/h`
                      : 'Unavailable'
                  } · Volume: ${
                    row?.flowVehPerHour !== null && row?.flowVehPerHour !== undefined
                      ? `${row.flowVehPerHour} veh/hr`
                      : 'Unavailable'
                  } · ${row?.provenance ?? 'Unavailable'}`;

              return (
                <polyline
                  key={seg.id}
                  points={pointsAttr}
                  stroke={color}
                  strokeWidth={
                    isHovered
                      ? strokeWidth + 2
                      : controlledDemoMode && demoState?.usesCameraObservation
                        ? strokeWidth + 1.4
                        : isConnectedToSelected
                          ? strokeWidth + 0.7
                          : strokeWidth
                  }
                  strokeOpacity={
                    isHovered
                      ? 1
                      : controlledDemoMode
                        ? demoState?.usesCameraObservation
                          ? 0.98
                          : 0.72
                        : isConnectedToSelected
                          ? 0.96
                          : 0.86
                  }
                  strokeDasharray={isDashed ? '6 5' : undefined}
                  className="cursor-pointer transition-[stroke-width,stroke-opacity] duration-150"
                  onMouseEnter={() => setHoveredSegmentId(seg.id)}
                  onMouseLeave={() => setHoveredSegmentId((cur) => (cur === seg.id ? null : cur))}
                >
                  <title>{tooltipTitle}</title>
                </polyline>
              );
            })}
          </g>

          {/* Junction Circular Markers & Dark Navy Labels */}
          <g>
            {network.intersections.map((node) => {
              const pos = nodePositions.get(node.id);
              if (!pos) return null;
              const vis = summaryById.get(node.id);
              const demoNode = demoJunctionStates.get(node.id);
              const status: StandardizedRoadStatus = vis?.status ?? 'Unavailable';
              const markerColor = controlledDemoMode
                ? demoNode?.trafficColor.hex ?? TRAFFIC_COLOR_SPECS.GREY.hex
                : statusStrokeColor(status);
              const isSelected = node.id === selectedIntersectionId;
              const isHovered = node.id === hoveredNodeId;
              const isDemoTarget = controlledDemoMode && node.id === CONTROLLED_DEMO_ACTIVE_JUNCTION_ID;
              const placement = LABEL_PLACEMENTS[node.id] ?? { dx: 12, dy: 4, anchor: 'start' as const };
              const ariaText = controlledDemoMode
                ? demoNode?.usesCameraObservation && demoNode.cameraObservation
                  ? `${node.name}: ${demoNode.trafficColor.label}, ${demoNode.cameraObservation.totalCrossings} crossings`
                  : `${node.name}: ${ZERO_OBSERVATIONS_LABEL}`
                : `${node.name}: ${status}, ${
                    vis?.waitingQueueVehicles !== null && vis?.waitingQueueVehicles !== undefined
                      ? `${vis.waitingQueueVehicles} waiting`
                      : 'Queue unavailable'
                  }, ${
                    vis?.downstreamOccupancyPct !== null && vis?.downstreamOccupancyPct !== undefined
                      ? `${vis.downstreamOccupancyPct}% occ.`
                      : 'Occ. unavailable'
                  }`;

              return (
                <g
                  key={node.id}
                  transform={`translate(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)})`}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  aria-label={ariaText}
                  onClick={() => onSelectIntersection(node.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectIntersection(node.id);
                    }
                  }}
                  onMouseEnter={() => setHoveredNodeId(node.id)}
                  onMouseLeave={() => setHoveredNodeId((cur) => (cur === node.id ? null : cur))}
                  className="cursor-pointer focus:outline-none group"
                >
                  <title>{ariaText}</title>

                  {/* Selected focus ring (subtle civic amber + navy, static) */}
                  {(isSelected || isDemoTarget) && (
                    <>
                      <circle
                        r={isSelected ? '15.5' : '13.5'}
                        fill="rgba(151, 72, 0, 0.09)"
                        stroke="#974800"
                        strokeWidth={isSelected ? '1.5' : '1.1'}
                        strokeOpacity={isSelected ? '0.85' : '0.55'}
                      />
                      {isSelected && (
                        <circle r="11" fill="none" stroke="#001428" strokeWidth="1" strokeOpacity="0.35" />
                      )}
                    </>
                  )}

                  {/* Subtle hover ring */}
                  {!isSelected && isHovered && (
                    <circle
                      r="12"
                      fill="rgba(15, 41, 66, 0.06)"
                      stroke="rgba(15, 41, 66, 0.45)"
                      strokeWidth="1.2"
                    />
                  )}

                  {/* Keyboard focus ring */}
                  <circle
                    r="14"
                    fill="none"
                    stroke="#0F2942"
                    strokeWidth="2"
                    className="opacity-0 group-focus-visible:opacity-100"
                  />

                  {/* Hit area */}
                  <circle r="13" fill="transparent" />

                  {/* White/light junction surface */}
                  <circle
                    r={isSelected ? 8 : 6.5}
                    fill="#FFFFFF"
                    stroke={isSelected ? '#001428' : '#0F2942'}
                    strokeWidth={isSelected ? 2.2 : 1.5}
                  />

                  {/* Coloured status indicator dot */}
                  <circle
                    r={isSelected ? 4 : 3.2}
                    fill={markerColor}
                  />

                  {/* Junction name label (dark navy with crisp light halo) */}
                  <text
                    x={placement.dx}
                    y={placement.dy}
                    textAnchor={placement.anchor}
                    fontSize={isSelected ? 11.5 : 10.5}
                    fontWeight={isSelected ? 700 : 500}
                    fill={isSelected ? '#001428' : '#0F2942'}
                    stroke="#FAF9FB"
                    strokeWidth="3.6"
                    paintOrder="stroke fill"
                    className="select-none pointer-events-none"
                  >
                    {node.name}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>

        {/* Subtle Hover Readout Chip (light surface, visible only on hover) */}
        {(hoveredRoad || hoveredNode) && (
          <div
            className="pointer-events-none absolute top-3 left-3 max-w-[280px] rounded-md border border-[var(--uf-border)] bg-[var(--uf-card)]/95 px-3 py-2 text-[11px] text-[var(--uf-text-primary)] shadow-sm backdrop-blur-sm"
            aria-live="polite"
          >
            {hoveredNode ? (() => {
              const demoNode = demoJunctionStates.get(hoveredNode.intersectionId);
              if (controlledDemoMode) {
                return (
                  <div className="space-y-0.5">
                    <div className="font-semibold text-[var(--uf-primary)] truncate">{hoveredNode.name}</div>
                    {demoNode?.usesCameraObservation && demoNode.cameraObservation ? (
                      <>
                        <div className="flex items-center gap-2 text-[var(--uf-text-secondary)] tabular-nums">
                          <span style={{ color: demoNode.trafficColor.hex }} className="font-semibold">
                            {demoNode.trafficColor.label}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{demoNode.cameraObservation.totalCrossings} crossings</span>
                        </div>
                        <div className="text-[10px] text-[var(--uf-text-muted)]">{demoNode.sourceLabel}</div>
                      </>
                    ) : (
                      <div className="text-[10.5px] text-[var(--uf-text-muted)]">{ZERO_OBSERVATIONS_LABEL}</div>
                    )}
                  </div>
                );
              }
              return (
                <div className="space-y-0.5">
                  <div className="font-semibold text-[var(--uf-primary)] truncate">{hoveredNode.name}</div>
                  <div className="flex items-center gap-2 text-[var(--uf-text-secondary)] tabular-nums">
                    <span style={{ color: statusTextColor(hoveredNode.status) }} className="font-semibold">
                      {hoveredNode.status}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {hoveredNode.waitingQueueVehicles !== null
                        ? `${hoveredNode.waitingQueueVehicles} waiting`
                        : 'Unavailable'}
                    </span>
                  </div>
                  <div className="text-[10px] text-[var(--uf-text-muted)]">{hoveredNode.provenance}</div>
                </div>
              );
            })() : hoveredRoad ? (() => {
              const demoSeg = demoSegmentStates.get(hoveredRoad.segmentId);
              if (controlledDemoMode) {
                return (
                  <div className="space-y-0.5">
                    <div className="font-semibold text-[var(--uf-primary)] truncate">{hoveredRoad.name}</div>
                    {demoSeg?.usesCameraObservation && demoSeg.cameraObservation ? (
                      <>
                        <div className="flex items-center gap-2 text-[var(--uf-text-secondary)] tabular-nums">
                          <span style={{ color: demoSeg.trafficColor.hex }} className="font-semibold">
                            {demoSeg.trafficColor.label}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{demoSeg.cameraObservation.totalCrossings} crossings</span>
                        </div>
                        <div className="text-[10px] text-[var(--uf-text-muted)]">{demoSeg.sourceLabel}</div>
                      </>
                    ) : (
                      <div className="text-[10.5px] text-[var(--uf-text-muted)]">{ZERO_OBSERVATIONS_LABEL}</div>
                    )}
                  </div>
                );
              }
              return (
                <div className="space-y-0.5">
                  <div className="font-semibold text-[var(--uf-primary)] truncate">{hoveredRoad.name}</div>
                  <div className="flex flex-wrap items-center gap-x-2 text-[var(--uf-text-secondary)] tabular-nums">
                    <span style={{ color: statusTextColor(hoveredRoad.status) }} className="font-semibold">
                      {hoveredRoad.status}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {hoveredRoad.avgSpeedKmh !== null ? `${hoveredRoad.avgSpeedKmh} km/h` : 'Unavailable'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {hoveredRoad.flowVehPerHour !== null
                        ? `${hoveredRoad.flowVehPerHour} veh/hr`
                        : 'Unavailable'}
                    </span>
                  </div>
                  <div className="text-[10px] text-[var(--uf-text-muted)]">{hoveredRoad.provenance}</div>
                </div>
              );
            })() : null}
          </div>
        )}
      </div>

      {/* Bottom Selected Junction Summary & Legend Panel (White Surface) */}
      <div className="border-t border-[var(--uf-border)] bg-[var(--uf-card)] px-4 py-3 space-y-3">
        {/* Selected Junction Summary + Inspect Action */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          {controlledDemoMode ? (() => {
            const selNode = network.intersections.find((n) => n.id === selectedIntersectionId);
            const demoSel = demoJunctionStates.get(selectedIntersectionId);
            const observed = demoSel?.usesCameraObservation && demoSel.cameraObservation;
            return (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: demoSel?.trafficColor.hex ?? TRAFFIC_COLOR_SPECS.GREY.hex,
                    }}
                  />
                  <span className="font-semibold text-[13px] text-[var(--uf-primary)] truncate">
                    {selNode?.name ?? selectedIntersectionId}
                  </span>
                  <span
                    className="inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-semibold whitespace-nowrap"
                    style={{
                      backgroundColor: demoSel?.trafficColor.bgHex ?? TRAFFIC_COLOR_SPECS.GREY.bgHex,
                      borderColor: demoSel?.trafficColor.borderHex ?? TRAFFIC_COLOR_SPECS.GREY.borderHex,
                      color: demoSel?.trafficColor.textHex ?? TRAFFIC_COLOR_SPECS.GREY.textHex,
                    }}
                  >
                    {observed ? demoSel.trafficColor.label : 'Awaiting Camera Data'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--uf-text-secondary)] tabular-nums">
                  {observed && demoSel.cameraObservation ? (
                    <>
                      <span>
                        <span className="text-[var(--uf-text-muted)]">Crossings:</span>{' '}
                        <strong className="font-mono text-[var(--uf-primary)]">
                          {demoSel.cameraObservation.totalCrossings}
                        </strong>
                      </span>
                      <span>
                        <span className="text-[var(--uf-text-muted)]">In frame:</span>{' '}
                        <strong className="font-mono text-[var(--uf-primary)]">
                          {demoSel.cameraObservation.activeTrackedVehicleCount}
                        </strong>
                      </span>
                      <span>
                        <span className="text-[var(--uf-text-muted)]">Source:</span>{' '}
                        <strong className="font-mono text-[var(--uf-primary)]">
                          {demoSel.sourceLabel}
                        </strong>
                      </span>
                    </>
                  ) : (
                    <span className="text-[var(--uf-text-muted)]">{ZERO_OBSERVATIONS_LABEL}</span>
                  )}
                </div>
              </div>
            );
          })() : selectedSummary ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: statusStrokeColor(selectedSummary.status) }}
                />
                <span className="font-semibold text-[13px] text-[var(--uf-primary)] truncate">
                  {selectedSummary.name}
                </span>
                <span
                  className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-semibold whitespace-nowrap ${statusBadgeClasses(
                    selectedSummary.status,
                  )}`}
                >
                  {selectedSummary.status}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--uf-text-secondary)] tabular-nums">
                <span>
                  <span className="text-[var(--uf-text-muted)]">Queue:</span>{' '}
                  <strong className="font-mono text-[var(--uf-primary)]">
                    {selectedSummary.waitingQueueVehicles !== null
                      ? `${selectedSummary.waitingQueueVehicles} veh`
                      : 'Unavailable'}
                  </strong>
                </span>
                <span>
                  <span className="text-[var(--uf-text-muted)]">Approaches:</span>{' '}
                  <strong className="font-mono text-[var(--uf-primary)]">
                    {selectedSummary.vehiclesOnApproaches !== null
                      ? `${selectedSummary.vehiclesOnApproaches} veh`
                      : 'Unavailable'}
                  </strong>
                </span>
                <span>
                  <span className="text-[var(--uf-text-muted)]">Signal:</span>{' '}
                  <strong className="font-mono text-[var(--uf-primary)]">
                    {selectedSummary.activeAxis && selectedSummary.signalPhase
                      ? `${selectedSummary.activeAxis} ${selectedSummary.signalPhase}${
                          selectedSummary.remainingSeconds !== null
                            ? ` (${selectedSummary.remainingSeconds}s)`
                            : ''
                        }`
                      : 'Unavailable'}
                  </strong>
                </span>
              </div>
            </div>
          ) : (
            <div className="text-[12px] text-[var(--uf-text-muted)]">
              Selected junction data unavailable
            </div>
          )}

          <button
            type="button"
            onClick={onInspect}
            className="inline-flex items-center gap-1.5 rounded-md bg-[var(--uf-primary)] px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-[var(--uf-primary-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--uf-primary-hover)] transition-colors shrink-0"
          >
            <span>Inspect</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>

        {/* Bottom Legend Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[var(--uf-border)]/70 text-[11px] text-[var(--uf-text-secondary)]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5" aria-label="Traffic condition legend">
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-2 w-4 rounded-full"
                style={{ backgroundColor: controlledDemoMode ? TRAFFIC_COLOR_SPECS.GREEN.hex : '#0D9488' }}
              />
              <span className="text-[var(--uf-primary)] font-medium">
                {controlledDemoMode ? 'Low' : 'Smooth'}
              </span>
              <span className="font-mono text-[var(--uf-text-muted)]">({statusCounts.Smooth})</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-2 w-4 rounded-full"
                style={{ backgroundColor: controlledDemoMode ? TRAFFIC_COLOR_SPECS.ORANGE.hex : '#974800' }}
              />
              <span className="text-[var(--uf-primary)] font-medium">Moderate</span>
              <span className="font-mono text-[var(--uf-text-muted)]">({statusCounts.Moderate})</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-2 w-4 rounded-full"
                style={{ backgroundColor: controlledDemoMode ? TRAFFIC_COLOR_SPECS.RED.hex : '#C93B2B' }}
              />
              <span className="text-[var(--uf-primary)] font-medium">
                {controlledDemoMode ? 'High' : 'Heavy'}
              </span>
              <span className="font-mono text-[var(--uf-text-muted)]">({statusCounts.Heavy})</span>
            </span>
            {(statusCounts.Unavailable > 0 || controlledDemoMode) && (
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="h-0 w-4 border-t-2 border-dashed border-[#64748B]"
                />
                <span className="text-[var(--uf-text-secondary)] font-medium">
                  {controlledDemoMode ? 'Awaiting Camera' : 'Unavailable'}
                </span>
                <span className="font-mono text-[var(--uf-text-muted)]">({statusCounts.Unavailable})</span>
              </span>
            )}
          </div>

          <div className="text-[10.5px] text-[var(--uf-text-muted)] tabular-nums">
            {controlledDemoMode ? networkSourceLabel : (selectedSummary?.provenance ?? networkSourceLabel)} · Real Coordinates ({network.intersections.length} junctions, {network.segments.length} roads)
          </div>
        </div>
      </div>
    </section>
  );
}
