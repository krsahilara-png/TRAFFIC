import { useEffect, useState, type ReactNode } from 'react';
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

export type NavGroupId =
  | 'OVERVIEW'
  | 'TRAFFIC NETWORK'
  | 'AI INTELLIGENCE'
  | 'SIMULATION'
  | 'ANALYTICS'
  | 'SYSTEM';

export interface NavItem {
  id: NavSectionId;
  label: string;
  group: NavGroupId;
  icon: typeof LayoutDashboard;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'Command Center', group: 'OVERVIEW', icon: LayoutDashboard },

  { id: 'map', label: 'Bhopal Traffic Map', group: 'TRAFFIC NETWORK', icon: MapIcon },
  { id: 'intersections', label: 'Junctions', group: 'TRAFFIC NETWORK', icon: GitBranch },
  { id: 'signals', label: 'Signal Control', group: 'TRAFFIC NETWORK', icon: SlidersHorizontal },
  { id: 'coordination', label: 'Green Waves', group: 'TRAFFIC NETWORK', icon: Network },
  { id: 'routes', label: 'Routes & Closures', group: 'TRAFFIC NETWORK', icon: Route },

  { id: 'cameras', label: 'Video & Cameras', group: 'AI INTELLIGENCE', icon: Camera },
  { id: 'network_intel', label: 'Forecasts & Accuracy', group: 'AI INTELLIGENCE', icon: Activity },
  { id: 'emergency', label: 'Emergency Corridors', group: 'AI INTELLIGENCE', icon: Siren },

  { id: 'digital_twin', label: 'Digital Twin & Strategies', group: 'SIMULATION', icon: GitCompare },
  { id: 'simulation', label: 'Simulation Lab', group: 'SIMULATION', icon: Sliders },

  { id: 'analytics', label: 'Reports & Benchmarks', group: 'ANALYTICS', icon: BarChart3 },

  { id: 'command_shell', label: 'Command Shell', group: 'SYSTEM', icon: Terminal },
  { id: 'operations', label: 'System Health', group: 'SYSTEM', icon: Server },
  { id: 'pilot_ops', label: 'Pilot & Safety', group: 'SYSTEM', icon: ClipboardCheck },
  { id: 'cities', label: 'Cities', group: 'SYSTEM', icon: Building2 },
  { id: 'settings', label: 'Settings', group: 'SYSTEM', icon: Settings },
];

const NAV_GROUP_ORDER: NavGroupId[] = [
  'OVERVIEW',
  'TRAFFIC NETWORK',
  'AI INTELLIGENCE',
  'SIMULATION',
  'ANALYTICS',
  'SYSTEM',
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
  const currentGroup = tourActive ? 'GUIDED WALKTHROUGH' : matchedNav.group;
  const highlightedNavId = tourActive ? null : matchedNav.id;

  const wsStatusLabel = wsConnected
    ? 'Live'
    : telemetryAgeSec !== null && telemetryAgeSec < 12
      ? 'Reconnecting'
      : 'Offline';
  const lastUpdateTime = lastTelemetryAtIso
    ? new Date(lastTelemetryAtIso).toLocaleTimeString([], { hour12: false })
    : '—';

  const showTooltipForTarget = (label: string, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    setCollapsedTooltip({ label, top: rect.top + rect.height / 2 });
  };

  const renderSidebarContent = (isMobile = false) => {
    const isCollapsed = collapsed && !isMobile;

    return (
      <div className="flex h-full flex-col bg-[var(--uf-bg)] border-r border-[var(--uf-border)] select-none">
        {/* Brand bar */}
        <div
          className={`flex items-center h-14 border-b border-[var(--uf-border)] shrink-0 ${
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
              className="flex items-center gap-2.5 min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE] rounded-md"
            >
              <span
                className="w-7 h-7 rounded-lg bg-[#22D3EE]/15 border border-[#22D3EE]/40 flex items-center justify-center shrink-0"
                aria-hidden="true"
              >
                <Activity className="w-4 h-4 text-[#22D3EE]" />
              </span>
              <div className="min-w-0">
                <div className="text-[15px] font-semibold tracking-tight text-[var(--uf-text-primary)] whitespace-nowrap">
                  UrbanFlow
                </div>
                <div className="text-[10px] font-mono tracking-wide text-[var(--uf-text-muted)] whitespace-nowrap">
                  Traffic Command
                </div>
              </div>
            </button>
          )}

          {isMobile ? (
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="p-1.5 text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]"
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
              className="p-1.5 text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)] rounded-lg transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]"
            >
              {isCollapsed ? (
                <ChevronRight className="w-4 h-4" />
              ) : (
                <ChevronLeft className="w-4 h-4" />
              )}
            </button>
          )}
        </div>

        {/* Navigation groups (17 modules across 6 clear sections) */}
        <nav
          className="flex-1 overflow-y-auto px-2.5 py-3 space-y-4"
          aria-label="Primary navigation"
          onScroll={() => setCollapsedTooltip(null)}
        >
          {NAV_GROUP_ORDER.map((group) => {
            const items = NAV_ITEMS.filter((i) => i.group === group);
            return (
              <div key={group} className="space-y-0.5">
                {!isCollapsed ? (
                  <div className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.09em] text-[var(--uf-text-muted)]">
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
                        isCollapsed ? 'justify-center px-2 py-2' : 'gap-2.5 px-3 py-1.5 min-h-[34px]'
                      } rounded-lg text-[13px] font-medium transition-colors duration-150 whitespace-nowrap text-left border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE] ${
                        active
                          ? 'bg-[var(--uf-raised)] border-[#22D3EE]/35 text-[var(--uf-text-primary)]'
                          : 'border-transparent text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-card)]'
                      }`}
                    >
                      <Icon
                        className={`w-[16px] h-[16px] shrink-0 ${
                          active ? 'text-[#22D3EE]' : 'text-[var(--uf-text-muted)]'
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

        {/* Bottom network & simulation status summary */}
        <div className="px-3 py-3 border-t border-[var(--uf-border)] text-xs shrink-0">
          {!isCollapsed ? (
            <div className="rounded-lg bg-[var(--uf-card)] border border-[var(--uf-border)] px-3 py-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] gap-2">
                <span className="font-medium text-[var(--uf-text-primary)] truncate">
                  {selectedCityId === 'bhopal'
                    ? `${network?.city ?? 'Bhopal'} · 14J / 20S`
                    : selectedCityId === 'indore-test'
                      ? 'Indore · Test Fixture'
                      : 'Jaipur · Test Fixture'}
                </span>
                <span className="font-mono text-[var(--uf-text-secondary)] tabular-nums shrink-0">
                  Tick {snapshot?.tick ?? 0}
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px] text-[var(--uf-text-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className={`w-1.5 h-1.5 rounded-full ${
                      snapshot?.running ? 'bg-[#22C55E]' : 'bg-[#F59E0B]'
                    }`}
                  />
                  <span>Sim {snapshot?.running ? 'Running' : 'Paused'}</span>
                </span>
                <span className="font-mono text-[10px] uppercase text-[#F59E0B]">Simulated</span>
              </div>
            </div>
          ) : (
            <div
              title={`Tick ${snapshot?.tick ?? 0} · Sim ${snapshot?.running ? 'Running' : 'Paused'}`}
              className="flex flex-col items-center gap-1 py-1"
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  snapshot?.running ? 'bg-[#22C55E]' : 'bg-[#F59E0B]'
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
    <div className="min-h-screen flex bg-[var(--uf-bg)] text-[var(--uf-text-primary)] overflow-x-clip">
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
          className="hidden lg:block fixed left-[72px] -translate-y-1/2 z-[1200] pointer-events-none px-2.5 py-1.5 rounded-md bg-[var(--uf-raised)] border border-[#22D3EE]/50 text-xs font-medium text-[var(--uf-text-primary)] shadow-xl whitespace-nowrap"
        >
          {collapsedTooltip.label}
        </div>
      )}

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-[1100] lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/75"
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
        {/* 56px Top Command Bar */}
        <header className="sticky top-0 z-30 h-14 bg-[var(--uf-bg)]/95 backdrop-blur border-b border-[var(--uf-border)] px-3 sm:px-5 flex items-center justify-between gap-2 sm:gap-3">
          {/* Left: Mobile trigger + Breadcrumb */}
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-1.5 -ml-1 text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] rounded-lg shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>

            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs min-w-0">
              <span className="text-[var(--uf-text-muted)] hidden xl:inline whitespace-nowrap">
                UrbanFlow
              </span>
              <span className="text-[var(--uf-text-muted)] hidden xl:inline" aria-hidden="true">
                /
              </span>
              <span className="text-[var(--uf-text-secondary)] hidden 2xl:inline font-mono text-[10px] tracking-wider whitespace-nowrap">
                {currentGroup}
              </span>
              <span className="text-[var(--uf-text-muted)] hidden 2xl:inline" aria-hidden="true">
                /
              </span>
              <h1 className="text-[14px] font-semibold text-[var(--uf-text-primary)] truncate">
                {currentTitle}
              </h1>
            </nav>
          </div>

          {/* Right: City Scope · Shadow Mode · Telemetry Status · Operator Account */}
          <div className="flex items-center gap-2 shrink-0">
            {/* City Selection */}
            <label className="hidden sm:inline-flex items-center gap-1.5 min-h-[34px] rounded-lg border border-[var(--uf-border)] bg-[var(--uf-card)] px-2.5 py-1 text-xs focus-within:border-[#22D3EE]">
              <Building2 className="w-3.5 h-3.5 text-[#22D3EE] shrink-0" />
              <select
                aria-label="Select city scope"
                value={selectedCityId}
                onChange={(e) => onSelectCityId(e.target.value as CitySwitcherId)}
                className="bg-transparent text-[var(--uf-text-primary)] text-xs font-medium focus:outline-none cursor-pointer max-w-[140px] xl:max-w-none"
              >
                <option value="bhopal" className="bg-[#111A2E] text-[#E6EDF7]">
                  Bhopal (Operational)
                </option>
                <option value="indore-test" className="bg-[#111A2E] text-[#E6EDF7]">
                  Indore — Test fixture (not operational)
                </option>
                <option value="jaipur-test" className="bg-[#111A2E] text-[#E6EDF7]">
                  Jaipur — Test fixture (not operational)
                </option>
              </select>
            </label>

            {/* Simulation Safe Mode Indicator */}
            <button
              type="button"
              onClick={() => onSelectSection('signals')}
              title="Physical traffic controller actuation is permanently blocked (SAFETY_BLOCK_ENFORCED)"
              className="hidden md:inline-flex items-center gap-1.5 min-h-[34px] rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 hover:bg-[#F59E0B]/15 px-2.5 py-1 text-[11px] font-medium text-[#F59E0B] whitespace-nowrap transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]"
            >
              <Lock className="w-3 h-3 shrink-0" />
              <span className="xl:hidden">Safe Mode</span>
              <span className="hidden xl:inline">Simulation Safe Mode</span>
            </button>

            {/* Stale Telemetry Role=Status Alert */}
            {isTelemetryStale && (
              <span
                role="status"
                aria-live="polite"
                title="STALE TELEMETRY — Live data updates paused or delayed. Showing last known state."
                className="inline-flex items-center rounded-lg border border-[#EF4444]/60 bg-[#EF4444]/15 px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wide text-[#FCA5A5] whitespace-nowrap"
              >
                Data Not Updating{telemetryAgeSec !== null ? ` (${telemetryAgeSec}s)` : ''}
              </span>
            )}

            {/* WebSocket Stream State + Last Telemetry Update */}
            <div
              title={`Stream (${wsProtocolVersion}) · Reconnects: ${wsReconnectCount} · Last update: ${lastUpdateTime}`}
              className="inline-flex items-center gap-1.5 min-h-[34px] rounded-lg border border-[var(--uf-border)] bg-[var(--uf-card)] px-2.5 py-1 text-[11px] font-mono text-[var(--uf-text-primary)] whitespace-nowrap"
            >
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full ${
                  wsConnected
                    ? 'bg-[#22C55E] animate-pulse'
                    : wsStatusLabel === 'Reconnecting'
                      ? 'bg-[#F59E0B]'
                      : 'bg-[#EF4444]'
                }`}
              />
              <span>{wsStatusLabel}</span>
              <span className="text-[var(--uf-border)] hidden sm:inline" aria-hidden="true">
                |
              </span>
              <span className="text-[var(--uf-text-secondary)] hidden sm:inline tabular-nums">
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
                className={`inline-flex items-center gap-1.5 min-h-[34px] px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors duration-150 shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE] ${
                  copilotOpen
                    ? 'border-[#22D3EE]/70 bg-[#22D3EE]/20 text-[#22D3EE]'
                    : 'border-[#22D3EE]/35 bg-[#22D3EE]/10 hover:bg-[#22D3EE]/20 text-[#22D3EE]'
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
                className={`inline-flex items-center justify-center w-[34px] h-[34px] rounded-lg border text-xs font-semibold transition-colors duration-150 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE] ${
                  tourActive
                    ? 'border-[#22D3EE]/60 bg-[#22D3EE]/15 text-[#22D3EE]'
                    : 'border-[var(--uf-border)] bg-[var(--uf-card)] hover:bg-[var(--uf-raised)] text-[var(--uf-text-secondary)] hover:text-[#22D3EE]'
                }`}
              >
                <HelpCircle className="w-4 h-4" />
              </button>
            )}

            <div className="h-5 w-px bg-[var(--uf-border)] shrink-0" aria-hidden="true" />

            {/* Authenticated User State / Guest Sign In */}
            {authLoading ? (
              <div className="px-2.5 py-1 min-h-[34px] inline-flex items-center rounded-lg border border-[var(--uf-border)] bg-[var(--uf-card)] text-[11px] text-[var(--uf-text-secondary)]">
                Auth...
              </div>
            ) : user ? (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setUserMenuOpen((prev) => !prev)}
                  aria-expanded={userMenuOpen}
                  aria-label="Operator account menu"
                  className="inline-flex items-center gap-2 min-h-[34px] rounded-lg border border-[#22C55E]/35 bg-[var(--uf-card)] hover:bg-[var(--uf-raised)] px-2.5 py-1 text-xs transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]"
                >
                  <span className="w-5 h-5 rounded-full bg-[#22D3EE]/20 border border-[#22D3EE]/50 text-[#22D3EE] font-mono text-[10px] font-semibold flex items-center justify-center uppercase">
                    {(user.displayName || user.email || 'U').slice(0, 1)}
                  </span>
                  <span className="hidden sm:inline text-[var(--uf-text-primary)] font-medium max-w-[110px] truncate">
                    {user.displayName || user.email}
                  </span>
                  <span className="hidden xl:inline font-mono text-[10px] uppercase text-[#4ADE80]">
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
                    <div className="absolute right-0 mt-1.5 w-64 z-50 rounded-xl bg-[var(--uf-card)] border border-[var(--uf-border)] shadow-2xl py-1.5 text-xs">
                      <div className="px-3.5 py-2.5 border-b border-[var(--uf-border)]">
                        <div className="font-medium text-[var(--uf-text-primary)] truncate">
                          {user.displayName || 'Authenticated Operator'}
                        </div>
                        <div className="text-[11px] font-mono text-[var(--uf-text-secondary)] truncate">
                          {user.email}
                        </div>
                        <div className="mt-1 inline-flex items-center gap-1 text-[10px] font-mono uppercase text-[#4ADE80]">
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
                        className="w-full text-left px-3.5 py-2 text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#22D3EE]"
                      >
                        Multi-City &amp; Session Diagnostics
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setUserMenuOpen(false);
                          onSelectSection('operations');
                        }}
                        className="w-full text-left px-3.5 py-2 text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#22D3EE]"
                      >
                        System Operations &amp; Audit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setUserMenuOpen(false);
                          onSelectSection('settings');
                        }}
                        className="w-full text-left px-3.5 py-2 text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#22D3EE]"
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
                          className="w-full flex items-center gap-2 px-3.5 py-2 text-[#FCA5A5] hover:bg-[#EF4444]/15 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#EF4444]"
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
                <span className="hidden xl:inline-flex items-center text-[11px] font-mono text-[var(--uf-text-secondary)] px-2.5 py-1 min-h-[34px] rounded-lg border border-[var(--uf-border)] bg-[var(--uf-card)]">
                  Guest (Sandbox)
                </span>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1 rounded-lg bg-[#22D3EE] hover:bg-[#06B6D4] text-[#0B1220] text-xs font-semibold transition-colors duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Sign In</span>
                </button>
              </div>
            )}
          </div>
        </header>

        {/* Mobile Secondary Context Strip (<640px) */}
        <div className="sm:hidden border-b border-[var(--uf-border)] bg-[var(--uf-bg-secondary)]/90 px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]">
          <label className="inline-flex items-center gap-1.5 rounded border border-[var(--uf-border)] bg-[var(--uf-card)] px-2 py-0.5 min-w-0">
            <Building2 className="w-3 h-3 text-[#22D3EE] shrink-0" />
            <select
              aria-label="Mobile city scope"
              value={selectedCityId}
              onChange={(e) => onSelectCityId(e.target.value as CitySwitcherId)}
              className="bg-transparent text-[var(--uf-text-primary)] text-[11px] font-medium focus:outline-none truncate max-w-[140px]"
            >
              <option value="bhopal" className="bg-[#111A2E] text-[#E6EDF7]">
                Bhopal (Op.)
              </option>
              <option value="indore-test" className="bg-[#111A2E] text-[#E6EDF7]">
                Indore (Test)
              </option>
              <option value="jaipur-test" className="bg-[#111A2E] text-[#E6EDF7]">
                Jaipur (Test)
              </option>
            </select>
          </label>
          <span className="inline-flex items-center gap-1 text-[#F59E0B] font-medium shrink-0">
            <Lock className="w-3 h-3" />
            <span>Shadow · Locked</span>
          </span>
          <span className="font-mono text-[var(--uf-text-secondary)] tabular-nums shrink-0">
            {lastUpdateTime}
          </span>
        </div>

        {/* Non-operational City Test Fixture Read-Only Notice */}
        {selectedCityId !== 'bhopal' && (
          <div className="bg-[#F59E0B]/10 border-b border-[#F59E0B]/30 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[#FBBF24]">
            <span>
              <strong>Test fixture — not operational:</strong>{' '}
              {selectedCityId === 'indore-test' ? 'Indore (indore-test)' : 'Jaipur (jaipur-test)'} is an isolated non-operational validation topology. Live simulation and Cloud SQL operations remain strictly scoped to Bhopal.
            </span>
            <button
              type="button"
              onClick={() => onSelectCityId('bhopal')}
              className="px-2.5 py-1 rounded-lg border border-[#F59E0B]/45 bg-[var(--uf-bg)] hover:bg-[var(--uf-card)] text-[var(--uf-text-primary)] font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]"
            >
              Return to Bhopal (Operational)
            </button>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-5 lg:p-6 max-w-[1640px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
