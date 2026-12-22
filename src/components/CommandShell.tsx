import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { User } from 'firebase/auth';
import {
  Activity,
  BarChart3,
  Building2,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  GitBranch,
  GitCompare,
  HelpCircle,
  Landmark,
  LayoutDashboard,
  Lock,
  LogIn,
  LogOut,
  Map as MapIcon,
  Menu,
  Network,
  Route,
  Server,
  Settings,
  Shield,
  Siren,
  Sliders,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import type { BhopalNetworkGraph, NavSectionId, SimulationSnapshot } from '../types/traffic.ts';

export type PortalTheme = 'dark' | 'light';

/**
 * Unified Government Portal Light Civic theme applied consistently across all 17 routes
 * per the UrbanFlow Government Portal Design System (#001428 / #0F2942 / #974800 / #FAF9FB / #FFFFFF).
 */
export const PORTAL_THEME_BY_SECTION: Record<NavSectionId, PortalTheme> = {
  overview: 'light',
  map: 'light',
  intersections: 'light',
  cameras: 'light',
  signals: 'light',
  coordination: 'light',
  network_intel: 'light',
  emergency: 'light',
  routes: 'light',
  digital_twin: 'light',
  simulation: 'light',
  analytics: 'light',
  operations: 'light',
  pilot_ops: 'light',
  command_shell: 'light',
  cities: 'light',
  settings: 'light',
};

export type NavGroupId =
  | 'OVERVIEW'
  | 'TRAFFIC NETWORK'
  | 'AI INTELLIGENCE'
  | 'SIMULATION & TWIN'
  | 'ANALYTICS & REPORTS'
  | 'SYSTEM & OPERATIONS';

export interface NavItem {
  id: NavSectionId;
  label: string;
  group: NavGroupId;
  icon: typeof LayoutDashboard;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'Overview Command Center', group: 'OVERVIEW', icon: LayoutDashboard },

  { id: 'map', label: 'Traffic Map', group: 'TRAFFIC NETWORK', icon: MapIcon },
  { id: 'intersections', label: 'Intersections', group: 'TRAFFIC NETWORK', icon: GitBranch },
  { id: 'cameras', label: 'Traffic Cameras', group: 'TRAFFIC NETWORK', icon: Camera },
  { id: 'signals', label: 'Signal Intelligence', group: 'TRAFFIC NETWORK', icon: SlidersHorizontal },
  { id: 'coordination', label: 'Corridor Coordination', group: 'TRAFFIC NETWORK', icon: Network },

  { id: 'network_intel', label: 'Network Intelligence', group: 'AI INTELLIGENCE', icon: Activity },
  { id: 'emergency', label: 'Emergency Intelligence', group: 'AI INTELLIGENCE', icon: Siren },
  { id: 'routes', label: 'Route Planner', group: 'AI INTELLIGENCE', icon: Route },

  { id: 'digital_twin', label: 'Digital Twin', group: 'SIMULATION & TWIN', icon: GitCompare },
  { id: 'simulation', label: 'Simulation', group: 'SIMULATION & TWIN', icon: Sliders },

  { id: 'analytics', label: 'Executive Analytics', group: 'ANALYTICS & REPORTS', icon: BarChart3 },

  { id: 'operations', label: 'Operations', group: 'SYSTEM & OPERATIONS', icon: Server },
  { id: 'pilot_ops', label: 'Pilot Operations', group: 'SYSTEM & OPERATIONS', icon: ClipboardCheck },
  { id: 'command_shell', label: 'Command Shell', group: 'SYSTEM & OPERATIONS', icon: Terminal },
  { id: 'cities', label: 'Cities', group: 'SYSTEM & OPERATIONS', icon: Building2 },
  { id: 'settings', label: 'Settings', group: 'SYSTEM & OPERATIONS', icon: Settings },
];

const NAV_GROUP_ORDER: NavGroupId[] = [
  'OVERVIEW',
  'TRAFFIC NETWORK',
  'AI INTELLIGENCE',
  'SIMULATION & TWIN',
  'ANALYTICS & REPORTS',
  'SYSTEM & OPERATIONS',
];

export type CitySwitcherId = 'bhopal' | 'indore-test' | 'jaipur-test';

interface CommandShellProps {
  activeSection: NavSectionId;
  onSelectSection: (id: NavSectionId) => void;
  selectedCityId: CitySwitcherId;
  onSelectCityId: (cityId: CitySwitcherId) => void;
  network?: BhopalNetworkGraph | null;
  snapshot: SimulationSnapshot | null;
  wsConnected: boolean;
  wsReconnectCount?: number;
  wsProtocolVersion?: string;
  lastTelemetryAtIso?: string | null;
  telemetryAgeSec?: number | null;
  isTelemetryStale?: boolean;
  onToggleSimulation?: () => void;
  user: User | null;
  userRole?: 'admin' | 'operator';
  authLoading: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  onOpenTour?: () => void;
  tourActive?: boolean;
  onOpenCopilot?: () => void;
  copilotOpen?: boolean;
  children: ReactNode;
}

export function CommandShell({
  activeSection,
  onSelectSection,
  selectedCityId,
  onSelectCityId,
  network = null,
  snapshot,
  wsConnected,
  wsReconnectCount = 0,
  wsProtocolVersion = '2.0-delta',
  lastTelemetryAtIso = null,
  telemetryAgeSec = null,
  isTelemetryStale = false,
  user,
  userRole = 'operator',
  authLoading,
  onSignIn,
  onSignOut,
  onOpenTour,
  tourActive = false,
  onOpenCopilot,
  copilotOpen = false,
  children,
}: CommandShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [collapsedTooltip, setCollapsedTooltip] = useState<{ label: string; top: number } | null>(null);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.setAttribute('data-portal-theme', 'light');
    document.documentElement.classList.remove('dark');
  }, []);

  useEffect(() => {
    if (!mobileOpen && !userMenuOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setMobileOpen(false);
        setUserMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen, userMenuOpen]);

  const matchedNav = NAV_ITEMS.find((item) => item.id === activeSection) ?? NAV_ITEMS[0];
  const currentTitle = tourActive ? 'Bhopal Network Tour' : matchedNav.label;
  const highlightedNavId = tourActive ? null : matchedNav.id;

  const wsStatusLabel = wsConnected
    ? 'Live Telemetry'
    : telemetryAgeSec !== null && telemetryAgeSec < 12
      ? 'Reconnecting'
      : 'Offline';
  const lastUpdateTime = lastTelemetryAtIso
    ? new Date(lastTelemetryAtIso).toLocaleTimeString([], { hour12: false })
    : '—';

  const cityPulse = useMemo(() => {
    if (!snapshot || !network) return null;
    const ranked = network.intersections
      .map((node) => {
        const sig = snapshot.signals[node.id];
        return {
          name: node.name,
          corridor: node.corridor,
          occ: Math.round(sig?.occupancyPct ?? 0),
          queue: sig ? sig.queueByAxis.NS + sig.queueByAxis.EW : 0,
        };
      })
      .sort((a, b) => b.occ - a.occ || b.queue - a.queue);
    const busiest = ranked[0] ?? null;
    const avgSpeed = snapshot.summary.avgSpeedKmh;
    const avgWait = snapshot.summary.avgWaitSec;
    return {
      busiest,
      avgSpeed,
      avgWait,
      junctionCount: network.intersections.length,
      segmentCount: network.segments.length,
    };
  }, [snapshot, network]);

  const showTooltipForTarget = (label: string, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    setCollapsedTooltip({ label, top: rect.top + rect.height / 2 });
  };

  const renderSidebarContent = (isMobile = false) => {
    const isCollapsed = collapsed && !isMobile;

    return (
      <div className="flex h-full flex-col bg-[var(--uf-sidebar-bg)] border-r border-[var(--uf-border)] select-none transition-colors duration-[120ms]">
        {/* Brand bar (h-16 matching Stitch Government Portal spec) */}
        <div
          className={`flex items-center h-16 border-b border-[var(--uf-border)] shrink-0 ${
            isCollapsed ? 'justify-center px-2' : 'justify-between px-4'
          }`}
        >
          {!isCollapsed && (
            <button
              type="button"
              onClick={() => {
                onSelectSection('overview');
                setMobileOpen(false);
              }}
              className="flex items-center gap-2.5 min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)] rounded-md"
            >
              <span
                className="w-9 h-9 rounded flex items-center justify-center shrink-0 bg-[var(--uf-primary)] text-[var(--uf-on-primary)]"
                aria-hidden="true"
              >
                <Landmark className="w-[18px] h-[18px]" />
              </span>
              <div className="min-w-0">
                <div className="font-headline text-[15px] font-semibold tracking-tight text-[var(--uf-text-primary)] leading-tight whitespace-nowrap">
                  UrbanFlow
                </div>
                <div className="text-[12px] font-medium text-[var(--uf-text-secondary)] leading-tight whitespace-nowrap">
                  Bhopal Traffic Portal
                </div>
              </div>
            </button>
          )}

          {isMobile ? (
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="p-1.5 text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)]"
              aria-label="Close navigation menu"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setCollapsedTooltip(null);
                setCollapsed((prev) => !prev);
              }}
              aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="p-1.5 text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)] rounded transition-colors duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)]"
            >
              {isCollapsed ? (
                <ChevronRight className="w-4 h-4" />
              ) : (
                <ChevronLeft className="w-4 h-4" />
              )}
            </button>
          )}
        </div>

        {/* Navigation groups (17 modules across 6 Stitch Government Portal groups) */}
        <nav
          className="flex-1 overflow-y-auto px-2 py-4 space-y-4"
          aria-label="Primary navigation"
          onScroll={() => setCollapsedTooltip(null)}
        >
          {NAV_GROUP_ORDER.map((group) => {
            const items = NAV_ITEMS.filter((i) => i.group === group);
            return (
              <div key={group} className="space-y-1">
                {!isCollapsed ? (
                  <div className="px-2.5 pb-0.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--uf-text-secondary)]">
                    {group}
                  </div>
                ) : (
                  <div className="h-px bg-[var(--uf-border)]/70 mx-2 my-2" aria-hidden="true" />
                )}
                {items.map((item) => {
                  const Icon = item.icon;
                  const active = item.id === highlightedNavId;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      aria-label={item.label}
                      title={isCollapsed ? item.label : undefined}
                      onMouseEnter={(e) => {
                        if (isCollapsed) showTooltipForTarget(item.label, e.currentTarget);
                      }}
                      onMouseLeave={() => {
                        if (isCollapsed) setCollapsedTooltip(null);
                      }}
                      onFocus={(e) => {
                        if (isCollapsed) showTooltipForTarget(item.label, e.currentTarget);
                      }}
                      onBlur={() => {
                        if (isCollapsed) setCollapsedTooltip(null);
                      }}
                      onClick={() => {
                        setCollapsedTooltip(null);
                        onSelectSection(item.id);
                        setMobileOpen(false);
                      }}
                      className={`w-full flex items-center ${
                        isCollapsed ? 'justify-center px-2 py-2' : 'gap-2.5 px-2.5 py-2 min-h-[36px]'
                      } rounded text-[13px] transition-colors duration-[120ms] whitespace-nowrap text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)] ${
                        active
                          ? 'bg-[var(--uf-active-nav-bg)] text-[var(--uf-active-nav-fg)] font-semibold'
                          : 'text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)] font-medium'
                      }`}
                    >
                      <Icon
                        className={`w-[17px] h-[17px] shrink-0 ${
                          active ? 'text-[var(--uf-active-nav-icon)]' : 'text-[var(--uf-text-secondary)]'
                        }`}
                      />
                      {!isCollapsed && <span className="truncate">{item.label}</span>}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        {/* Bottom network summary block (matching Stitch reference) */}
        <div className="p-4 border-t border-[var(--uf-border)] bg-[var(--uf-raised)] shrink-0">
          {!isCollapsed ? (
            <div className="space-y-1">
              <div className="text-[12px] font-semibold text-[var(--uf-text-primary)] truncate">
                {selectedCityId === 'bhopal'
                  ? `${network?.city ?? 'Bhopal'} City Network`
                  : selectedCityId === 'indore-test'
                    ? 'Indore · Test Fixture'
                    : 'Jaipur · Test Fixture'}
              </div>
              <div className="text-[12px] text-[var(--uf-text-secondary)] leading-snug">
                {network?.intersections.length ?? 14} Intersections · {network?.segments.length ?? 20} Segments · 5 Zones
              </div>
              <div className="flex items-center justify-between pt-1 text-[11px] font-mono tabular-nums text-[var(--uf-text-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className={`w-1.5 h-1.5 rounded-full ${
                      snapshot?.running ? 'bg-[var(--uf-good)]' : 'bg-[var(--uf-warning)]'
                    }`}
                  />
                  <span>{snapshot?.running ? 'Sim Running' : 'Sim Paused'}</span>
                </span>
                <span className="text-[var(--uf-warning)] font-semibold uppercase">Simulated</span>
              </div>
            </div>
          ) : (
            <div
              title={`Tick ${snapshot?.tick ?? 0} · Sim ${snapshot?.running ? 'Running' : 'Paused'}`}
              className="flex flex-col items-center gap-1 py-0.5"
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  snapshot?.running ? 'bg-[var(--uf-good)]' : 'bg-[var(--uf-warning)]'
                }`}
              />
              <span className="font-mono text-[10px] text-[var(--uf-text-secondary)] tabular-nums">
                {snapshot?.tick ?? 0}
              </span>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      data-portal-theme="light"
      className="min-h-screen flex bg-[var(--uf-bg)] text-[var(--uf-text-primary)] overflow-x-clip transition-colors duration-[120ms]"
    >
      {/* Desktop sidebar */}
      <aside
        className={`hidden lg:block shrink-0 sticky top-0 h-screen transition-[width] duration-200 ease-out ${
          collapsed ? 'w-16' : 'w-64'
        }`}
      >
        {renderSidebarContent(false)}
      </aside>

      {/* Instant tooltip for collapsed sidebar */}
      {collapsed && collapsedTooltip && (
        <div
          role="tooltip"
          style={{ top: `${collapsedTooltip.top}px` }}
          className="hidden lg:block fixed left-[72px] -translate-y-1/2 z-[1200] pointer-events-none px-2.5 py-1.5 rounded-md bg-[var(--uf-card)] border border-[var(--uf-border-strong)] text-xs font-semibold text-[var(--uf-text-primary)] shadow-lg whitespace-nowrap"
        >
          {collapsedTooltip.label}
        </div>
      )}

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-[1100] lg:hidden flex">
          <div
            className="fixed inset-0 bg-[var(--uf-backdrop)]"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-72 max-w-[86vw] h-full z-10">
            {renderSidebarContent(true)}
          </div>
        </div>
      )}

      {/* Main workspace column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* 64px Clean Government Header Bar */}
        <header className="sticky top-0 z-30 h-16 bg-[var(--uf-header-bg)] backdrop-blur-sm border-b border-[var(--uf-border)] px-4 sm:px-6 flex items-center justify-between gap-2 sm:gap-3">
          {/* Left: Mobile trigger + Breadcrumb */}
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden inline-flex items-center justify-center w-9 h-9 -ml-1 rounded border border-[var(--uf-border)] bg-[var(--uf-raised)] text-[var(--uf-text-primary)] shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)]"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>

            <nav aria-label="Breadcrumb" className="flex items-center gap-2 min-w-0">
              <span className="text-[13px] text-[var(--uf-text-secondary)] hidden md:inline whitespace-nowrap">
                Bhopal Smart City
              </span>
              <span className="text-[var(--uf-border-strong)] hidden md:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-headline text-[15px] font-semibold text-[var(--uf-text-primary)] truncate">
                {currentTitle}
              </h1>
            </nav>
          </div>

          {/* Right: City Scope · Shadow Mode · Telemetry Status · AI Copilot · Tour · Auth */}
          <div className="flex items-center gap-2 shrink-0">
            {/* City Selection */}
            <label className="hidden sm:inline-flex items-center gap-1.5 min-h-[34px] rounded border border-[var(--uf-border)] bg-[var(--uf-raised)] px-2.5 py-1 text-[13px] focus-within:border-[var(--uf-focus)]">
              <Building2 className="w-4 h-4 text-[var(--uf-secondary)] shrink-0" />
              <select
                aria-label="Select city scope"
                value={selectedCityId}
                onChange={(e) => onSelectCityId(e.target.value as CitySwitcherId)}
                className="bg-transparent text-[var(--uf-text-primary)] text-[13px] font-semibold focus:outline-none cursor-pointer max-w-[140px] xl:max-w-none"
              >
                <option value="bhopal" className="bg-[var(--uf-card)] text-[var(--uf-text-primary)]">
                  Bhopal (Operational)
                </option>
                <option value="indore-test" className="bg-[var(--uf-card)] text-[var(--uf-text-primary)]">
                  Indore — Test fixture
                </option>
                <option value="jaipur-test" className="bg-[var(--uf-card)] text-[var(--uf-text-primary)]">
                  Jaipur — Test fixture
                </option>
              </select>
            </label>

            {/* Simulation Safe Mode Indicator (Shadow Mode) */}
            <button
              type="button"
              onClick={() => onSelectSection('signals')}
              title="Physical traffic controller actuation is permanently blocked (SAFETY_BLOCK_ENFORCED)"
              className="hidden md:inline-flex items-center gap-1.5 min-h-[30px] rounded-full bg-[var(--uf-advisory-bg)] border border-[var(--uf-advisory-border)]/40 hover:opacity-90 px-3 py-1 text-[12px] font-semibold text-[var(--uf-advisory-fg)] whitespace-nowrap transition-opacity duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)]"
            >
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span className="xl:hidden">Safe Mode</span>
              <span className="hidden xl:inline">Simulation Safe Mode</span>
            </button>

            {/* Stale Telemetry Role=Status Alert */}
            {isTelemetryStale && (
              <span
                role="status"
                aria-live="polite"
                title="STALE TELEMETRY — Live data updates paused or delayed. Showing last known state."
                className="inline-flex items-center rounded-full border border-[var(--uf-error-border)] bg-[var(--uf-error-bg)] px-3 py-1 font-mono text-[11px] font-semibold tracking-wide text-[var(--uf-error-fg)] whitespace-nowrap"
              >
                Data Not Updating{telemetryAgeSec !== null ? ` (${telemetryAgeSec}s)` : ''}
              </span>
            )}

            {/* WebSocket Stream State */}
            <div
              title={`Stream (${wsProtocolVersion}) · Reconnects: ${wsReconnectCount} · Last update: ${lastUpdateTime}`}
              className={`inline-flex items-center gap-1.5 min-h-[30px] rounded-full px-3 py-1 text-[12px] font-semibold whitespace-nowrap ${
                wsConnected
                  ? 'bg-[var(--uf-good-bg)] text-[var(--uf-good-fg)]'
                  : 'bg-[var(--uf-raised)] border border-[var(--uf-border)] text-[var(--uf-text-secondary)]'
              }`}
            >
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full ${
                  wsConnected
                    ? 'bg-[var(--uf-good)]'
                    : wsStatusLabel === 'Reconnecting'
                      ? 'bg-[var(--uf-warning)]'
                      : 'bg-[var(--uf-critical)]'
                }`}
              />
              <span className="hidden sm:inline">{wsStatusLabel}</span>
              <span className="sm:hidden">{wsConnected ? 'Live' : wsStatusLabel}</span>
              <span className="opacity-45 hidden xl:inline" aria-hidden="true">
                |
              </span>
              <span className="font-mono text-[11px] hidden xl:inline tabular-nums">
                {lastUpdateTime}
              </span>
            </div>

            {onOpenCopilot && (
              <button
                type="button"
                onClick={onOpenCopilot}
                aria-label="Open UrbanFlow AI Copilot"
                aria-pressed={copilotOpen}
                title="UrbanFlow AI Copilot (Advisory Only)"
                className={`inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1 rounded border text-[12px] font-semibold transition-colors duration-[120ms] shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)] ${
                  copilotOpen
                    ? 'bg-[var(--uf-primary)] border-[var(--uf-primary)] text-[var(--uf-on-primary)]'
                    : 'border-[var(--uf-border)] bg-[var(--uf-card)] hover:bg-[var(--uf-raised)] text-[var(--uf-text-primary)]'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">AI Copilot</span>
              </button>
            )}

            {onOpenTour && (
              <button
                type="button"
                onClick={onOpenTour}
                aria-label="Open Bhopal Network Tour"
                aria-pressed={tourActive}
                title="Bhopal Network Tour"
                className={`inline-flex items-center justify-center w-[34px] h-[34px] rounded border text-xs font-semibold transition-colors duration-[120ms] shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)] ${
                  tourActive
                    ? 'bg-[var(--uf-primary)] border-[var(--uf-primary)] text-[var(--uf-on-primary)]'
                    : 'border-[var(--uf-border)] bg-[var(--uf-card)] hover:bg-[var(--uf-raised)] text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)]'
                }`}
              >
                <HelpCircle className="w-4 h-4" />
              </button>
            )}

            <div className="h-5 w-px bg-[var(--uf-border)] shrink-0" aria-hidden="true" />

            {/* Authenticated User State / Guest Sign In */}
            {authLoading ? (
              <div className="px-2.5 py-1 min-h-[34px] inline-flex items-center rounded border border-[var(--uf-border)] bg-[var(--uf-raised)] text-[12px] text-[var(--uf-text-secondary)]">
                Auth...
              </div>
            ) : user ? (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setUserMenuOpen((prev) => !prev)}
                  aria-expanded={userMenuOpen}
                  aria-label="Operator account menu"
                  className="inline-flex items-center gap-2 min-h-[34px] rounded border border-[var(--uf-border)] bg-[var(--uf-card)] hover:bg-[var(--uf-raised)] px-2.5 py-1 text-[12px] transition-colors duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)]"
                >
                  <span className="w-5 h-5 rounded-full bg-[var(--uf-primary-container)] text-[var(--uf-on-primary-container)] font-mono text-[10px] font-semibold flex items-center justify-center uppercase">
                    {(user.displayName || user.email || 'U').slice(0, 1)}
                  </span>
                  <span className="hidden sm:inline text-[var(--uf-text-primary)] font-semibold max-w-[110px] truncate">
                    {user.displayName || user.email}
                  </span>
                  <span className="hidden xl:inline font-mono text-[10px] uppercase text-[var(--uf-good)]">
                    {userRole}
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-[var(--uf-text-muted)]" />
                </button>

                {userMenuOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-40"
                      onClick={() => setUserMenuOpen(false)}
                      aria-hidden="true"
                    />
                    <div className="absolute right-0 mt-1.5 w-64 z-50 rounded-lg bg-[var(--uf-card)] border border-[var(--uf-border)] shadow-xl py-1.5 text-xs">
                      <div className="px-3.5 py-2.5 border-b border-[var(--uf-border)]">
                        <div className="font-semibold text-[var(--uf-text-primary)] truncate">
                          {user.displayName || 'Authenticated Operator'}
                        </div>
                        <div className="text-[11px] font-mono text-[var(--uf-text-secondary)] truncate">
                          {user.email}
                        </div>
                        <div className="mt-1 inline-flex items-center gap-1 text-[10px] font-mono uppercase text-[var(--uf-good)]">
                          <Shield className="w-3 h-3" />
                          <span>Signed In · Role: {userRole}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setUserMenuOpen(false);
                          onSelectSection('cities');
                        }}
                        className="w-full text-left px-3.5 py-2 text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)] transition-colors"
                      >
                        Multi-City &amp; Session Diagnostics
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setUserMenuOpen(false);
                          onSelectSection('operations');
                        }}
                        className="w-full text-left px-3.5 py-2 text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)] transition-colors"
                      >
                        System Operations &amp; Audit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setUserMenuOpen(false);
                          onSelectSection('settings');
                        }}
                        className="w-full text-left px-3.5 py-2 text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)] transition-colors"
                      >
                        Platform Settings &amp; Auth
                      </button>
                      <div className="border-t border-[var(--uf-border)] mt-1 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setUserMenuOpen(false);
                            onSignOut();
                          }}
                          className="w-full flex items-center gap-2 px-3.5 py-2 text-[var(--uf-error-fg)] hover:bg-[var(--uf-error-bg)] transition-colors"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                          <span>Sign out</span>
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="inline-flex items-center gap-1.5">
                <span className="hidden xl:inline-flex items-center text-[11px] font-mono text-[var(--uf-text-secondary)] px-2.5 py-1 min-h-[34px] rounded border border-[var(--uf-border)] bg-[var(--uf-raised)]">
                  Guest (Sandbox)
                </span>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1 rounded bg-[var(--uf-primary)] hover:bg-[var(--uf-primary-hover)] text-[var(--uf-on-primary)] text-[12px] font-semibold transition-colors duration-[120ms] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)]"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Sign In</span>
                </button>
              </div>
            )}
          </div>
        </header>

        {/* Live City Pulse Strip (strictly computed from active simulation snapshot) */}
        {cityPulse && (
          <div className="bg-[var(--uf-pulse-bg)] border-b border-[var(--uf-border)] px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="font-semibold uppercase tracking-[0.04em] text-[var(--uf-secondary)] shrink-0">
                City Pulse
              </span>
              <span className="text-[var(--uf-border-strong)] shrink-0" aria-hidden="true">
                |
              </span>
              <span className="text-[var(--uf-text-secondary)] truncate tabular-nums">
                <span className="font-semibold text-[var(--uf-text-primary)]">Network Avg:</span>{' '}
                {cityPulse.avgSpeed} km/h ·{' '}
                <span className="font-semibold text-[var(--uf-text-primary)]">Wait Time:</span>{' '}
                {cityPulse.avgWait} sec
                {cityPulse.busiest ? (
                  <>
                    {' '}·{' '}
                    <span className="font-semibold text-[var(--uf-text-primary)]">
                      Busiest Junction:
                    </span>{' '}
                    {cityPulse.busiest.name} ({cityPulse.busiest.occ}% occ, {cityPulse.busiest.queue} queued)
                  </>
                ) : null}
              </span>
            </div>
            <span className="font-mono text-[11px] text-[var(--uf-text-secondary)] tabular-nums shrink-0">
              Data: Simulation Data · {cityPulse.junctionCount} Intersections
            </span>
          </div>
        )}

        {/* Mobile Secondary Context Strip (<640px) */}
        <div className="sm:hidden border-b border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]">
          <label className="inline-flex items-center gap-1.5 rounded border border-[var(--uf-border)] bg-[var(--uf-card)] px-2 py-0.5 min-w-0">
            <Building2 className="w-3 h-3 text-[var(--uf-secondary)] shrink-0" />
            <select
              aria-label="Mobile city scope"
              value={selectedCityId}
              onChange={(e) => onSelectCityId(e.target.value as CitySwitcherId)}
              className="bg-transparent text-[var(--uf-text-primary)] text-[11px] font-semibold focus:outline-none truncate max-w-[140px]"
            >
              <option value="bhopal" className="bg-[var(--uf-card)] text-[var(--uf-text-primary)]">
                Bhopal (Op.)
              </option>
              <option value="indore-test" className="bg-[var(--uf-card)] text-[var(--uf-text-primary)]">
                Indore (Test)
              </option>
              <option value="jaipur-test" className="bg-[var(--uf-card)] text-[var(--uf-text-primary)]">
                Jaipur (Test)
              </option>
            </select>
          </label>
          <span className="inline-flex items-center gap-1 text-[var(--uf-warning)] font-semibold shrink-0">
            <Lock className="w-3 h-3" />
            <span>Shadow · Locked</span>
          </span>
          <span className="font-mono text-[var(--uf-text-secondary)] tabular-nums shrink-0">
            {lastUpdateTime}
          </span>
        </div>

        {/* Non-operational City Test Fixture Read-Only Notice */}
        {selectedCityId !== 'bhopal' && (
          <div className="bg-[var(--uf-advisory-bg)] border-b border-[var(--uf-advisory-border)]/40 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-[13px] text-[var(--uf-advisory-fg)]">
            <span>
              <strong>Test fixture — not operational:</strong>{' '}
              {selectedCityId === 'indore-test' ? 'Indore (indore-test)' : 'Jaipur (jaipur-test)'} is an isolated non-operational validation topology. Live simulation and Cloud SQL operations remain strictly scoped to Bhopal.
            </span>
            <button
              type="button"
              onClick={() => onSelectCityId('bhopal')}
              className="px-2.5 py-1 rounded border border-[var(--uf-advisory-border)]/50 bg-[var(--uf-card)] hover:bg-[var(--uf-raised)] text-[var(--uf-text-primary)] font-semibold whitespace-nowrap transition-colors"
            >
              Return to Bhopal (Operational)
            </button>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
