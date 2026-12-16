import { ArrowRight, FlaskConical, Map as MapIcon, Siren } from 'lucide-react';
import { DataProvenanceLine } from '../components/DataProvenanceLine.tsx';
import type {
  BhopalNetworkGraph,
  HealthStatus,
  ModuleStatusItem,
  NavSectionId,
  SimulationSnapshot,
} from '../types/traffic.ts';

interface OverviewPageProps {
  network: BhopalNetworkGraph;
  modules: ModuleStatusItem[];
  snapshot: SimulationSnapshot | null;
  health: HealthStatus | null;
  onNavigate: (section: NavSectionId) => void;
}

const STATUS_STYLE: Record<ModuleStatusItem['status'], { label: string; cls: string }> = {
  implemented: { label: 'Implemented', cls: 'text-emerald-400' },
  partial: { label: 'Partial / Experimental', cls: 'text-amber-400' },
  test_mode: { label: 'Test Mode Only', cls: 'text-amber-300' },
  planned: { label: 'Planned', cls: 'text-slate-400' },
};

export function OverviewPage({
  network,
  modules,
  snapshot,
  health,
  onNavigate,
}: OverviewPageProps) {
  const implementedCount = modules.filter((m) => m.status === 'implemented').length;
  const totalRoadKm = (
    network.segments.reduce((acc, s) => acc + s.lengthMeters, 0) / 1000
  ).toFixed(1);

  return (
    <div className="space-y-8">
      {/* Header & Honest Scope Banner */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-800/90 pb-6">
        <div className="space-y-2 max-w-3xl">
          <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-50 [text-wrap:balance]">
            Bhopal Traffic Intelligence Command Center
          </h2>
          <p className="text-sm text-slate-400 leading-relaxed">
            Modular smart-city simulation, adaptive signal coordination, Dijkstra/A* predictive ETA,
            and emergency corridor preemption built on real OpenStreetMap Bhopal junctions. All
            traffic counts and speeds below come from the discrete-time simulator unless explicitly
            marked as persisted database records or OSM geometry.
          </p>
          <DataProvenanceLine
            source="SIMULATED"
            details={[
              `OSM Graph: ${network.intersections.length} intersections · ${network.segments.length} road segments · 5 corridors · 5 zones`,
              `Backend API: ${health?.status === 'ok' ? 'Healthy' : 'Unavailable'}`,
              `PostgreSQL: ${
                health?.databaseStatus === 'connected'
                  ? 'Connected (Verified)'
                  : health?.databaseStatus === 'configured'
                    ? 'Configured'
                    : 'Unconfigured'
              }`,
            ]}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('map')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors whitespace-nowrap"
          >
            <MapIcon className="w-4 h-4" />
            <span>Open Bhopal Map</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('emergency')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md border border-slate-700 bg-[#111827] hover:bg-slate-800 text-slate-200 text-xs font-medium transition-colors whitespace-nowrap"
          >
            <Siren className="w-4 h-4 text-red-400" />
            <span>Dispatch Emergency</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('simulation')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md border border-slate-700 bg-[#111827] hover:bg-slate-800 text-slate-200 text-xs font-medium transition-colors whitespace-nowrap"
          >
            <FlaskConical className="w-4 h-4 text-sky-400" />
            <span>Run Benchmark</span>
          </button>
        </div>
      </div>

      {/* Primary KPI Strip (flat 1-elevation hairline cells) */}
      <section aria-label="Network and simulation metrics">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="rounded-lg bg-[#111827] border border-slate-800 p-5">
            <div className="text-xs text-slate-400">Real OSM Network Coverage</div>
            <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-50">
              {totalRoadKm} km
            </div>
            <div className="mt-1.5 text-xs text-emerald-400">
              {network.intersections.length} intersections · {network.segments.length} road segments · 5 corridors · 5 zones
            </div>
          </div>

          <div className="rounded-lg bg-[#111827] border border-slate-800 p-5">
            <div className="text-xs text-slate-400">Simulated Active Fleet</div>
            <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-50">
              {snapshot?.summary.totalVehicles ?? 0}
            </div>
            <div className="mt-1.5 text-xs text-sky-400 tabular-nums">
              Avg speed {snapshot?.summary.avgSpeedKmh ?? 0} km/h · {snapshot?.summary.completedTrips ?? 0} trips finished
            </div>
          </div>

          <div className="rounded-lg bg-[#111827] border border-slate-800 p-5">
            <div className="text-xs text-slate-400">Simulated Queue &amp; Delay</div>
            <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-50">
              {snapshot?.summary.totalQueued ?? 0} queued
            </div>
            <div className="mt-1.5 text-xs text-slate-400 tabular-nums">
              Mean wait {snapshot?.summary.avgWaitSec ?? 0}s · {snapshot?.summary.spillbackIntersections ?? 0} spillback alerts
            </div>
          </div>

          <div className="rounded-lg bg-[#111827] border border-slate-800 p-5">
            <div className="text-xs text-slate-400">Platform Implementation Progress</div>
            <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-50">
              {implementedCount} / {modules.length}
            </div>
            <div className="mt-1.5 text-xs text-slate-400">
              Remaining modules in explicit test mode (CCTV / DRL)
            </div>
          </div>
        </div>
      </section>

      {/* Active Operational Alerts & Quick Shortcuts */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 flex flex-col justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">Active Road Closures</h3>
            <p className="mt-1 text-xs text-slate-400">
              {snapshot?.summary.activeClosures
                ? `${snapshot.summary.activeClosures} Bhopal road segment(s) currently closed; Dijkstra/A* routing is actively diverting traffic.`
                : 'All 20 monitored Bhopal road segments are currently open to traffic.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('routes')}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300 w-fit"
          >
            <span>Manage closures &amp; routes</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 flex flex-col justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Signal Strategy &amp; City-Wide Coordination
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              Controller mode:{' '}
              <span className="text-slate-200 font-medium capitalize">
                {snapshot?.networkControlMode.replace('_', ' ') ?? 'adaptive'}
              </span>{' '}
              · Spillback guard:{' '}
              <span className={snapshot?.spillbackGuardEnabled ? 'text-emerald-400' : 'text-amber-400'}>
                {snapshot?.spillbackGuardEnabled ? 'Enabled' : 'Disabled'}
              </span>
              {snapshot?.cityWideCoordination && (
                <>
                  {' · '}Corridors:{' '}
                  <span className="text-cyan-400 font-mono">
                    {snapshot.cityWideCoordination.corridorPlans.length}
                  </span>{' '}
                  · Risk:{' '}
                  <span className="text-slate-200 uppercase font-mono">
                    {snapshot.cityWideCoordination.congestionPropagation.networkRiskLevel}
                  </span>
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => onNavigate('signals')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300 w-fit"
            >
              <span>Signal phases</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('coordination')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-cyan-400 hover:text-cyan-300 w-fit"
            >
              <span>City-Wide Coordination</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 flex flex-col justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Camera Vision &amp; Predictive Control
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              Active CV-driven junctions:{' '}
              <span className="font-mono text-cyan-400 font-medium">
                {snapshot?.predictiveControl?.activeCameraIntersections.length ?? 0}
              </span>{' '}
              · Automatic fallbacks:{' '}
              <span className="font-mono text-amber-400 font-medium">
                {snapshot?.predictiveControl?.fallbackIntersections.length ?? 0}
              </span>{' '}
              · Downstream forecasts:{' '}
              <span className="font-mono text-slate-200 font-medium">
                {snapshot?.predictiveControl?.downstreamForecasts.length ?? 0}
              </span>
              . Browser ONNX YOLOv8n uploaded-video telemetry feeds predictive signal control with
              safe fallback to simulation. Live municipal RTSP CCTV streams are not connected.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('cameras')}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300 w-fit"
          >
            <span>Open Camera Intelligence</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </section>

      {/* Honest 17-Module Implementation Status Registry */}
      <section className="rounded-lg bg-[#111827] border border-slate-800 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-slate-100">
              Module Implementation Tracker
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Mirrors IMPLEMENTATION_STATUS.md — distinguishes working algorithms from hardware-gated test modes.
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            {modules.length} Tracked Capabilities
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-800 text-xs text-slate-400 bg-[#0D1424]">
                <th className="py-2.5 px-4 font-medium w-12">#</th>
                <th className="py-2.5 px-4 font-medium">Module</th>
                <th className="py-2.5 px-4 font-medium w-44">Status</th>
                <th className="py-2.5 px-4 font-medium">Engineering Scope &amp; Real-World Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {modules.map((mod) => {
                const st = STATUS_STYLE[mod.status];
                return (
                  <tr key={mod.number} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-slate-500">
                      {String(mod.number).padStart(2, '0')}
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-200">{mod.title}</td>
                    <td className={`py-3 px-4 text-xs font-medium whitespace-nowrap ${st.cls}`}>
                      {st.label}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-400 leading-relaxed">
                      <div>{mod.summary}</div>
                      {mod.realWorldRequirement && (
                        <div className="mt-1 text-amber-300/90">
                          Deployment requirement: {mod.realWorldRequirement}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
