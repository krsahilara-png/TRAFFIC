import { useState, type ReactNode } from 'react';
import type { User } from 'firebase/auth';
import {
  Activity,
  BarChart3,
  Camera,
  ClipboardCheck,
  FlaskConical,
  GitBranch,
  GitCompare,
  LayoutDashboard,
  LogIn,
  LogOut,
  Map as MapIcon,
  Menu,
  Network,
  Pause,
  Play,
  Route,
  Server,
  Settings,
  Siren,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { NavSectionId, SimulationSnapshot } from '../types/traffic.ts';

interface NavItem {
  id: NavSectionId;
  label: string;
  icon: typeof LayoutDashboard;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'map', label: 'Bhopal Traffic Map', icon: MapIcon },
  { id: 'cameras', label: 'Camera Intelligence', icon: Camera },
  { id: 'intersections', label: 'Intersections', icon: GitBranch },
  { id: 'signals', label: 'Signal Control', icon: SlidersHorizontal },
  { id: 'coordination', label: 'City-Wide Coordination', icon: Network },
  { id: 'digital_twin', label: 'Digital Twin', icon: GitCompare },
  { id: 'emergency', label: 'Emergency Management', icon: Siren },
  { id: 'routes', label: 'Route Management', icon: Route },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'operations', label: 'System Operations', icon: Server },
  { id: 'pilot_ops', label: 'Pilot Operations', icon: ClipboardCheck },
  { id: 'simulation', label: 'Simulation Lab', icon: FlaskConical },
  { id: 'settings', label: 'Settings', icon: Settings },
];

interface NavGroup {
  label: string;
  itemIds: NavSectionId[];
}

const NAV_GROUPS: NavGroup[] = [
  { label: 'Network & GIS', itemIds: ['overview', 'map', 'intersections'] },
  { label: 'Traffic Control', itemIds: ['signals', 'coordination', 'emergency', 'routes'] },
  { label: 'AI, Vision & Twin', itemIds: ['cameras', 'digital_twin', 'analytics', 'simulation'] },
  { label: 'Operations & Governance', itemIds: ['operations', 'pilot_ops', 'settings'] },
];

interface CommandShellProps {
  activeSection: NavSectionId;
  onSelectSection: (id: NavSectionId) => void;
  snapshot: SimulationSnapshot | null;
  wsConnected: boolean;
  onToggleSimulation: () => void;
  user: User | null;
  authLoading: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  children: ReactNode;
}

export function CommandShell({
  activeSection,
  onSelectSection,
  snapshot,
  wsConnected,
  onToggleSimulation,
  user,
  authLoading,
  onSignIn,
  onSignOut,
  children,
}: CommandShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const currentNav = NAV_ITEMS.find((item) => item.id === activeSection) ?? NAV_ITEMS[0];
  const navMap = new Map(NAV_ITEMS.map((item) => [item.id, item]));

  const renderSidebarContent = () => (
    <div className="flex h-full flex-col bg-[#0C1220] border-r border-slate-800/90">
      <div className="flex items-center justify-between h-14 px-5 border-b border-slate-800/90 shrink-0">
        <span className="text-base font-bold tracking-tight text-slate-50 whitespace-nowrap">
          UrbanFlow
        </span>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="lg:hidden p-1.5 text-slate-400 hover:text-slate-100 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          aria-label="Close navigation"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="px-5 py-3 border-b border-slate-800/60 text-xs text-slate-400">
        <div className="font-medium text-slate-300">Bhopal Command Network</div>
        <div className="mt-0.5 tabular-nums font-mono text-[11px] text-slate-500">
          23.2599° N · 77.4126° E
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-4" aria-label="Primary navigation">
        {NAV_GROUPS.map((group) => (
          <div key={group.label} className="space-y-0.5">
            <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">
              {group.label}
            </div>
            {group.itemIds.map((id) => {
              const item = navMap.get(id);
              if (!item) return null;
              const Icon = item.icon;
              const active = item.id === activeSection;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => {
                    onSelectSection(item.id);
                    setMobileOpen(false);
                  }}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-md text-[13px] font-medium transition-colors whitespace-nowrap text-left border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                    active
                      ? 'bg-blue-600/15 text-blue-300 border-blue-500/30'
                      : 'text-slate-400 border-transparent hover:text-slate-100 hover:bg-slate-800/60'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="px-4 py-3.5 border-t border-slate-800/90 text-xs space-y-2.5 shrink-0">
        <div className="flex items-center justify-between text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <Activity className="w-3.5 h-3.5 text-slate-400" />
            <span>{wsConnected ? 'Live stream' : 'HTTP polling'}</span>
          </span>
          <span className="font-mono tabular-nums text-slate-300">
            Tick {snapshot?.tick ?? 0}
          </span>
        </div>

        <div className="pt-2 border-t border-slate-800/70">
          {authLoading ? (
            <div className="text-slate-500">Checking session...</div>
          ) : user ? (
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-slate-200 font-medium truncate">
                  {user.displayName || user.email}
                </div>
                <div className="text-[11px] text-emerald-400">PostgreSQL sync active</div>
              </div>
              <button
                type="button"
                onClick={onSignOut}
                className="p-2 text-slate-400 hover:text-slate-100 hover:bg-slate-800 rounded-md shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 text-xs font-medium transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Operator Sign In</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#090D16] text-slate-100">
      {/* Desktop sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        {renderSidebarContent()}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/70"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-64 max-w-[82vw] h-full z-10">
            {renderSidebarContent()}
          </div>
        </div>
      )}

      {/* Main workspace column */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-14 bg-[#090D16]/95 backdrop-blur border-b border-slate-800/90 px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-2 -ml-1.5 text-slate-300 hover:text-white rounded-md shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden xl:inline whitespace-nowrap">UrbanFlow</span>
              <span className="text-slate-600 hidden xl:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-slate-100 truncate">{currentNav.label}</h1>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {snapshot && (
              <span
                title="Live municipal CCTV and ATC controllers are not connected; traffic metrics and vehicle probes are generated by the UrbanFlow simulation engine."
                className="inline-flex items-center rounded border border-amber-700/50 bg-amber-950/35 px-1.5 sm:px-2 py-0.5 font-mono text-[10px] font-medium tracking-wide text-amber-300 whitespace-nowrap"
              >
                <span className="sm:hidden">SIMULATED</span>
                <span className="hidden sm:inline">SIMULATED DATA</span>
              </span>
            )}
            <div className="hidden xl:flex items-center gap-2 text-xs text-slate-400">
              <span>Mode:</span>
              <span className="text-slate-200 font-medium capitalize">
                {snapshot?.networkControlMode.replace('_', ' ') ?? 'adaptive'}
              </span>
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <span className="font-mono tabular-nums text-slate-300">
                {snapshot?.summary.totalVehicles ?? 0} sim vehicles
              </span>
            </div>

            <button
              type="button"
              onClick={onToggleSimulation}
              className="inline-flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3.5 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              {snapshot?.running ? (
                <>
                  <Pause className="w-3.5 h-3.5" />
                  <span>
                    Pause<span className="hidden sm:inline"> Simulation</span>
                  </span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  <span>
                    Resume<span className="hidden sm:inline"> Simulation</span>
                  </span>
                </>
              )}
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1600px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
