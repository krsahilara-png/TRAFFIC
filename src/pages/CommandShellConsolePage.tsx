import { useEffect, useRef, useState } from 'react';
import { Eraser, Play, Terminal } from 'lucide-react';
import type { CitySwitcherId } from '../components/CommandShell.tsx';
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  OperatorSummaryBar,
  PageHeader,
  ProvenanceChip,
  SectionCard,
} from '../components/ui/ControlRoomPrimitives.tsx';
import { useToast } from '../components/ui/ToastProvider.tsx';
import { CITY_REGISTRY } from '../cities/cityRegistry.ts';
import {
  buildIndoreTestCityDefinition,
  buildJaipurTestCityDefinition,
} from '../cities/syntheticTestCities.ts';
import {
  computeRouteApi,
  fetchHealth,
  updateSimulationControl,
} from '../services/api.ts';
import type {
  BhopalNetworkGraph,
  NavSectionId,
  RoutePrediction,
  SimulationSnapshot,
} from '../types/traffic.ts';

interface CommandShellConsolePageProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  onSnapshotUpdate: (snap: SimulationSnapshot) => void;
  selectedCityId: CitySwitcherId;
  onSelectCityId: (cityId: CitySwitcherId) => void;
  onNavigate: (section: NavSectionId) => void;
  onShowRouteOnMap: (route: RoutePrediction) => void;
}

interface ConsoleEntry {
  id: number;
  ts: string;
  command: string;
  lines: string[];
  tone: 'info' | 'success' | 'warn' | 'error';
}

const VALID_SECTIONS: NavSectionId[] = [
  'overview',
  'map',
  'intersections',
  'cameras',
  'signals',
  'coordination',
  'network_intel',
  'command_shell',
  'analytics',
  'digital_twin',
  'operations',
  'pilot_ops',
  'cities',
  'emergency',
  'routes',
  'simulation',
  'settings',
];

const QUICK_COMMANDS = [
  'help',
  'status',
  'city list',
  'intersections',
  'signal board-office',
  'route lalghati aiims-bhopal astar',
  'sim step',
  'health',
  'alerts',
];

export function CommandShellConsolePage({
  network,
  snapshot,
  onSnapshotUpdate,
  selectedCityId,
  onSelectCityId,
  onNavigate,
  onShowRouteOnMap,
}: CommandShellConsolePageProps) {
  const { pushToast } = useToast();
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const [entries, setEntries] = useState<ConsoleEntry[]>([
    {
      id: 1,
      ts: new Date().toLocaleTimeString([], { hour12: false }),
      command: 'boot --urbanflow-shell',
      tone: 'info',
      lines: [
        `UrbanFlow Interactive Control Console ready (active city scope: ${selectedCityId}).`,
        'Physical roadside signal actuation is permanently locked (SAFETY_BLOCK / Shadow mode).',
        'Type "help" or click a preset below to inspect live telemetry, routes, or city isolation.',
      ],
    },
  ]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const nextIdRef = useRef(2);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [entries]);

  const appendEntry = (command: string, lines: string[], tone: ConsoleEntry['tone'] = 'info') => {
    const id = nextIdRef.current++;
    setEntries((prev) => [
      ...prev.slice(-80),
      {
        id,
        ts: new Date().toLocaleTimeString([], { hour12: false }),
        command,
        lines,
        tone,
      },
    ]);
  };

  const executeCommand = async (rawCmd: string) => {
    const trimmed = rawCmd.trim();
    if (!trimmed) return;

    setCmdHistory((prev) => [trimmed, ...prev.filter((c) => c !== trimmed)].slice(0, 40));
    setHistoryIdx(-1);
    setInput('');

    const parts = trimmed.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const arg1 = parts[1]?.toLowerCase() ?? '';
    const arg2 = parts[2]?.toLowerCase() ?? '';
    const arg3 = parts[3]?.toLowerCase() ?? '';

    if (cmd === 'clear') {
      setEntries([]);
      return;
    }

    if (cmd === 'help') {
      appendEntry(trimmed, [
        'Available commands:',
        '  status                              Show active city scope, tick, delay, queues & coordination',
        '  city list                           List operational Bhopal & synthetic test fixtures',
        '  city switch <bhopal|indore-test|jaipur-test>  Switch UI city view scope',
        '  intersections                       List all 14 Bhopal junctions with live queue/phase',
        '  signal <intersectionId>             Inspect signal split, queue, and decision reason',
        '  route <originId> <destId> [astar|dijkstra]    Compute closure-aware route & overlay on map',
        '  sim <pause|resume|step|reset>       Control isolated sandbox simulation engine',
        '  health                              Probe /api/health?probe=db and WS diagnostics',
        '  alerts                              List active closures, emergency preemptions & spillback gates',
        '  goto <section>                      Navigate to any console section (e.g. map, signals, cities)',
        '  clear                               Clear console transcript',
      ]);
      return;
    }

    if (cmd === 'status') {
      if (!snapshot) {
        appendEntry(trimmed, ['Simulation snapshot not yet available.'], 'warn');
        return;
      }
      appendEntry(
        trimmed,
        [
          `City Scope: ${selectedCityId} (${selectedCityId === 'bhopal' ? 'OPERATIONAL' : 'TEST FIXTURE — NOT OPERATIONAL'})`,
          `Tick: #${snapshot.tick} | State: ${snapshot.running ? 'RUNNING' : 'PAUSED'} | Speed: ${snapshot.speedMultiplier}x | Demand: ${snapshot.demandMultiplier}x`,
          `Control Mode: ${snapshot.networkControlMode} | Cooperative: ${snapshot.cityWideCoordination?.cooperativeModeEnabled ? 'ON' : 'OFF'} | Spillback Guard: ${snapshot.spillbackGuardEnabled ? 'ON' : 'OFF'}`,
          `Network Metrics (SIMULATED): Avg Delay ${snapshot.summary.avgWaitSec}s | Avg Speed ${snapshot.summary.avgSpeedKmh} km/h | Active Veh ${snapshot.summary.totalVehicles} | Queued ${snapshot.summary.totalQueued}`,
          `Active Disruptions: ${snapshot.activeClosures.length} closures | ${snapshot.activeEmergencies.length} emergency corridors | ${snapshot.summary.spillbackIntersections} spillback gates`,
        ],
        'success',
      );
      return;
    }

    if (cmd === 'city') {
      if (arg1 === 'list') {
        const opCities = CITY_REGISTRY.listCitySummaries();
        const indore = buildIndoreTestCityDefinition();
        const jaipur = buildJaipurTestCityDefinition();
        const lines = [
          'Registered City Topologies:',
          ...opCities.map(
            (c) =>
              `  [OPERATIONAL]   ${c.cityId.padEnd(14)} ${c.displayName} (${c.counts.intersections}J / ${c.counts.segments}S / ${c.counts.corridors}C / ${c.counts.zones}Z)`,
          ),
          `  [TEST FIXTURE]  ${indore.cityId.padEnd(14)} ${indore.displayName} (${indore.intersections.length}J / ${indore.segments.length}S / ${indore.corridors.length}C / ${indore.zones.length}Z) — NOT OPERATIONAL`,
          `  [TEST FIXTURE]  ${jaipur.cityId.padEnd(14)} ${jaipur.displayName} (${jaipur.intersections.length}J / ${jaipur.segments.length}S / ${jaipur.corridors.length}C / ${jaipur.zones.length}Z) — NOT OPERATIONAL`,
        ];
        appendEntry(trimmed, lines, 'info');
        return;
      }

      if (arg1 === 'switch') {
        if (arg2 === 'bhopal' || arg2 === 'indore-test' || arg2 === 'jaipur-test') {
          onSelectCityId(arg2);
          pushToast({
            tone: arg2 === 'bhopal' ? 'success' : 'info',
            title: `City scope switched to ${arg2}`,
            detail: arg2 === 'bhopal' ? 'Operational Bhopal network' : 'Test fixture — not operational',
          });
          appendEntry(
            trimmed,
            [
              `Switched UI view scope to "${arg2}".`,
              arg2 === 'bhopal'
                ? 'Live simulation and Cloud SQL operations active on Bhopal.'
                : 'Notice: Test fixture only (not operational). Backend /api/v1/cities remains strictly scoped to Bhopal.',
            ],
            arg2 === 'bhopal' ? 'success' : 'warn',
          );
        } else {
          appendEntry(
            trimmed,
            ['Invalid cityId. Usage: city switch <bhopal|indore-test|jaipur-test>'],
            'error',
          );
        }
        return;
      }

      appendEntry(trimmed, ['Usage: city <list|switch <bhopal|indore-test|jaipur-test>>'], 'warn');
      return;
    }

    if (cmd === 'intersections') {
      const lines = network.intersections.map((node) => {
        const sig = snapshot?.signals[node.id];
        const q = sig ? sig.queueByAxis.NS + sig.queueByAxis.EW : 0;
        const occ = Math.round(sig?.occupancyPct ?? 0);
        const phase = sig ? `${sig.activeAxis}-${sig.phase}(${sig.remainingSeconds}s)` : 'N/A';
        return `  ${node.id.padEnd(18)} ${node.name.padEnd(28)} occ=${String(occ).padStart(3)}%  q=${String(q).padStart(3)}  ${phase}`;
      });
      appendEntry(trimmed, [`Monitored Intersections (${network.intersections.length}):`, ...lines]);
      return;
    }

    if (cmd === 'signal') {
      if (!arg1) {
        appendEntry(
          trimmed,
          [`Usage: signal <intersectionId>. Example IDs: ${network.intersections.slice(0, 5).map((n) => n.id).join(', ')}`],
          'warn',
        );
        return;
      }
      const node = network.intersections.find((n) => n.id.toLowerCase() === arg1);
      if (!node) {
        appendEntry(trimmed, [`Unknown intersection ID "${arg1}". Run "intersections" to list valid IDs.`], 'error');
        return;
      }
      const sig = snapshot?.signals[node.id];
      const pred = snapshot?.predictiveControl?.trafficStates[node.id];
      appendEntry(trimmed, [
        `${node.name} (${node.id}) · ${node.area} · ${node.corridor}`,
        sig
          ? `Phase: ${sig.activeAxis} ${sig.phase} (${sig.remainingSeconds}s remaining) | Mode: ${sig.controlMode} | Split NS/EW: ${sig.greenNsSeconds}s / ${sig.greenEwSeconds}s`
          : 'Signal state unavailable.',
        sig
          ? `Queue NS/EW: ${sig.queueByAxis.NS} / ${sig.queueByAxis.EW} veh | Occupancy: ${Math.round(sig.occupancyPct)}% | Spillback Gate: ${sig.spillbackGated ? 'ACTIVE' : 'CLEAR'}`
          : '',
        `Source: ${pred?.activeControlSource ?? sig?.activeControlSource ?? 'SIMULATION'} | Rationale: ${sig?.lastDecisionReason ?? '—'}`,
      ].filter(Boolean));
      return;
    }

    if (cmd === 'alerts') {
      if (!snapshot) {
        appendEntry(trimmed, ['No snapshot available.'], 'warn');
        return;
      }
      const spillbacks = Object.values(snapshot.signals).filter((s) => s.spillbackGated);
      const lines: string[] = [];
      if (snapshot.activeClosures.length === 0) {
        lines.push('Road Closures: 0 active (all 20 Bhopal segments open)');
      } else {
        lines.push(`Road Closures (${snapshot.activeClosures.length}):`);
        for (const c of snapshot.activeClosures) {
          lines.push(`  [CLOSURE:${c.severity.toUpperCase()}] ${c.segmentId} — ${c.reason}`);
        }
      }
      if (snapshot.activeEmergencies.length === 0) {
        lines.push('Emergency Preemptions: 0 active corridors');
      } else {
        lines.push(`Emergency Preemptions (${snapshot.activeEmergencies.length}):`);
        for (const e of snapshot.activeEmergencies) {
          lines.push(`  [EMERGENCY:${e.status.toUpperCase()}] ${e.unitCode} (${e.vehicleType}) ${e.originId} -> ${e.destinationId} (ETA ${e.etaSeconds}s)`);
        }
      }
      lines.push(
        `Spillback Gating (>=80% downstream): ${spillbacks.length > 0 ? spillbacks.map((s) => s.intersectionId).join(', ') : 'None'}`,
      );
      appendEntry(
        trimmed,
        lines,
        snapshot.activeEmergencies.length > 0 || spillbacks.length > 0 ? 'warn' : 'success',
      );
      return;
    }

    if (cmd === 'goto') {
      const target = arg1 as NavSectionId;
      if (!VALID_SECTIONS.includes(target)) {
        appendEntry(trimmed, [`Unknown section "${arg1}". Valid: ${VALID_SECTIONS.join(', ')}`], 'error');
        return;
      }
      onNavigate(target);
      appendEntry(trimmed, [`Navigated workspace to "${target}".`], 'success');
      return;
    }

    // Async API commands
    setBusy(true);
    try {
      if (cmd === 'route') {
        if (!arg1 || !arg2) {
          appendEntry(trimmed, ['Usage: route <originId> <destinationId> [astar|dijkstra]'], 'warn');
          return;
        }
        const algorithm = arg3 === 'dijkstra' ? 'dijkstra' : 'astar';
        const res = await computeRouteApi({
          originId: arg1,
          destinationId: arg2,
          algorithm,
        });
        if (!res.reachable) {
          appendEntry(
            trimmed,
            [`No reachable path from ${arg1} to ${arg2} under active road closures.`],
            'warn',
          );
          return;
        }
        onShowRouteOnMap(res);
        appendEntry(
          trimmed,
          [
            `Route computed via ${res.algorithm.toUpperCase()} and overlaid on Traffic Map:`,
            `  Path: ${res.nodeIds.join(' -> ')}`,
            `  Distance: ${(res.totalDistanceMeters / 1000).toFixed(2)} km | Predicted ETA: ${res.predictedEtaSeconds}s (BPR +${res.congestionDelaySeconds}s, Signal +${res.signalDelaySeconds}s)`,
          ],
          'success',
        );
        pushToast({
          tone: 'success',
          title: 'Route overlaid on map',
          detail: `${res.predictedEtaSeconds}s ETA (${res.algorithm.toUpperCase()})`,
        });
        return;
      }

      if (cmd === 'sim') {
        if (arg1 === 'pause') {
          const snap = await updateSimulationControl({ running: false });
          onSnapshotUpdate(snap);
          appendEntry(trimmed, [`Simulation paused at tick #${snap.tick}.`], 'success');
          return;
        }
        if (arg1 === 'resume' || arg1 === 'play' || arg1 === 'start') {
          const snap = await updateSimulationControl({ running: true });
          onSnapshotUpdate(snap);
          appendEntry(trimmed, [`Simulation resumed at tick #${snap.tick}.`], 'success');
          return;
        }
        if (arg1 === 'step') {
          const snap = await updateSimulationControl({ action: 'step' });
          onSnapshotUpdate(snap);
          appendEntry(
            trimmed,
            [`Simulation stepped +1s -> tick #${snap.tick} (avgWait=${snap.summary.avgWaitSec}s, queued=${snap.summary.totalQueued}).`],
            'success',
          );
          return;
        }
        if (arg1 === 'reset') {
          const snap = await updateSimulationControl({ action: 'reset', seed: 202604 });
          onSnapshotUpdate(snap);
          appendEntry(trimmed, [`Simulation reset deterministically (Seed 202604) -> tick #${snap.tick}.`], 'success');
          return;
        }
        appendEntry(trimmed, ['Usage: sim <pause|resume|step|reset>'], 'warn');
        return;
      }

      if (cmd === 'health') {
        const h = await fetchHealth(true);
        appendEntry(
          trimmed,
          [
            `API Status: ${h.status.toUpperCase()} | Runtime: ${h.runtime} | Uptime: ${h.uptimeSeconds}s`,
            `Cloud SQL PostgreSQL: ${h.databaseStatus} (${h.databaseLatencyMs ?? '—'} ms) | Tables: ${h.schemaTableCount}`,
            `WebSocket: ${h.websocketPath} (${h.activeWsClients} clients, ${h.activeSandboxSessions} sandboxes) | Sim Tick #${h.simulationTick}`,
            `Firebase Auth Project: ${h.firebaseProjectId ?? 'configured'}`,
          ],
          h.status === 'ok' ? 'success' : 'warn',
        );
        return;
      }

      appendEntry(trimmed, [`Unknown command "${cmd}". Type "help" for available commands.`], 'error');
    } catch (err) {
      appendEntry(
        trimmed,
        [`Error executing "${trimmed}": ${err instanceof Error ? err.message : 'Request failed'}`],
        'error',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (cmdHistory.length === 0) return;
      const nextIdx = Math.min(cmdHistory.length - 1, historyIdx + 1);
      setHistoryIdx(nextIdx);
      setInput(cmdHistory[nextIdx]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIdx <= 0) {
        setHistoryIdx(-1);
        setInput('');
      } else {
        const nextIdx = historyIdx - 1;
        setHistoryIdx(nextIdx);
        setInput(cmdHistory[nextIdx]);
      }
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Quick Commands"
        description="Click any shortcut button below to quickly check traffic status, list junctions, test a route, or check system health — no typing required."
        meta={
          <>
            <span>City: {selectedCityId === 'bhopal' ? 'Bhopal (Active)' : `${selectedCityId} (Practice Only)`}</span>
            <span aria-hidden="true">·</span>
            <span>Safe Mode Locked</span>
            <span aria-hidden="true">·</span>
            <span>{cmdHistory.length} command(s) run</span>
          </>
        }
        badges={
          <>
            <ProvenanceChip kind="SIMULATED" labelOverride="Practice Data" />
            <ProvenanceChip kind="SHADOW" labelOverride="Safe Mode" />
          </>
        }
        actions={
          <button
            type="button"
            onClick={() => setEntries([])}
            className={BUTTON_SECONDARY}
          >
            <Eraser className="w-3.5 h-3.5" />
            <span>Clear Output</span>
          </button>
        }
      />

      <OperatorSummaryBar
        tone="neutral"
        happening="Ready to run read-only status checks and practice simulation commands."
        where="All command outputs appear in the window below. Real street signals cannot be changed here."
        nextStep='Click "status", "alerts", or "health" below to inspect the system right away.'
      />

      <SectionCard
        title={
          <span className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-[var(--uf-accent-bright)]" />
            <span>Shortcut Buttons &amp; Command Box</span>
          </span>
        }
        subtitle="Click any button to run immediately, or type a command below (↑ / ↓ shows previous commands)."
      >
        {/* Quick command presets */}
        <div className="flex flex-wrap gap-1.5">
          {QUICK_COMMANDS.map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={busy}
              onClick={() => void executeCommand(preset)}
              className="px-2.5 py-1 rounded-md border border-[var(--uf-border)] bg-[var(--uf-bg)] hover:border-[var(--uf-accent-bright)] hover:text-[var(--uf-accent-bright)] font-mono text-[11px] text-[var(--uf-text-secondary)] transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {preset}
            </button>
          ))}
        </div>

        {/* Transcript Log */}
        <div
          ref={scrollRef}
          className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3.5 sm:p-4 h-[340px] sm:h-[420px] overflow-y-auto font-mono text-xs space-y-3"
        >
          {entries.length === 0 ? (
            <div className="text-[var(--uf-text-muted)]">Console cleared. Type &quot;help&quot; to begin.</div>
          ) : (
            entries.map((entry) => (
              <div key={entry.id} className="space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-[11px] tabular-nums">
                  <span className="text-[var(--uf-text-muted)]">[{entry.ts}]</span>
                  <span className="text-[var(--uf-accent-bright)]">urbanflow@{selectedCityId}:$</span>
                  <span className="text-[var(--uf-text-primary)] font-semibold">{entry.command}</span>
                </div>
                <div
                  className={`pl-3 sm:pl-4 space-y-0.5 whitespace-pre-wrap break-words ${
                    entry.tone === 'error'
                      ? 'text-[var(--uf-error-fg)]'
                      : entry.tone === 'warn'
                        ? 'text-[var(--uf-warning-fg)]'
                        : entry.tone === 'success'
                          ? 'text-[var(--uf-good-fg)]'
                          : 'text-[var(--uf-text-secondary)]'
                  }`}
                >
                  {entry.lines.map((line, i) => (
                    <div key={i}>{line}</div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Input Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeCommand(input);
          }}
          className="flex flex-col sm:flex-row sm:items-center gap-2"
        >
          <div className="flex-1 min-h-[36px] flex items-center gap-2 rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] focus-within:border-[var(--uf-accent-bright)] px-3 py-1.5">
            <span className="font-mono text-xs text-[var(--uf-accent-bright)] shrink-0">
              {selectedCityId}&gt;
            </span>
            <input
              type="text"
              value={input}
              disabled={busy}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder='Enter command (e.g., "status", "signal board-office", "route lalghati aiims-bhopal")...'
              aria-label="Command shell input"
              className="w-full bg-transparent text-xs font-mono text-[var(--uf-text-primary)] placeholder:text-[var(--uf-text-muted)] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={busy || !input.trim()}
            className={BUTTON_PRIMARY}
          >
            <Play className="w-3.5 h-3.5" />
            <span>{busy ? 'Running...' : 'Execute'}</span>
          </button>
        </form>
      </SectionCard>
    </div>
  );
}
