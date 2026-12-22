import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { CommandShell, type CitySwitcherId } from './components/CommandShell.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { BUTTON_PRIMARY } from './components/ui/ControlRoomPrimitives.tsx';
import { ToastProvider } from './components/ui/ToastProvider.tsx';
import { useUrbanFlow } from './hooks/useUrbanFlow.ts';
import { updateSimulationControl } from './services/api.ts';
import { BhopalNetworkTour, type TourHandoffAction } from './tour/BhopalNetworkTour.tsx';
import { AiCopilotDrawer } from './components/intelligence/AiCopilotDrawer.tsx';
import {
  markTourCompleted,
  markTourDismissed,
  saveTourProgress,
  shouldAutoLaunchTour,
} from './tour/tourStorage.ts';
import { OverviewPage } from './pages/OverviewPage.tsx';
import { MapPage } from './pages/MapPage.tsx';
import { CameraIntelligencePage } from './pages/CameraIntelligencePage.tsx';
import { IntersectionsPage } from './pages/IntersectionsPage.tsx';
import { SignalControlPage } from './pages/SignalControlPage.tsx';
import { EmergencyPage } from './pages/EmergencyPage.tsx';
import { RouteManagementPage } from './pages/RouteManagementPage.tsx';
import { AnalyticsPage } from './pages/AnalyticsPage.tsx';
import { SimulationLabPage } from './pages/SimulationLabPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { CoordinationPage } from './pages/CoordinationPage.tsx';
import { DigitalTwinPage } from './pages/DigitalTwinPage.tsx';
import { OperationsPage } from './pages/OperationsPage.tsx';
import { PilotOperationsPage } from './pages/PilotOperationsPage.tsx';
import { NetworkIntelligencePage } from './pages/NetworkIntelligencePage.tsx';
import { CommandShellConsolePage } from './pages/CommandShellConsolePage.tsx';
import { CitiesPage } from './pages/CitiesPage.tsx';
import type { NavSectionId } from './types/traffic.ts';
import type { RecordedTelemetryEvent } from './predictive/types.ts';

function AppShellInner() {
  const [activeSection, setActiveSection] = useState<NavSectionId>('overview');
  const [selectedCityId, setSelectedCityId] = useState<CitySwitcherId>('bhopal');
  const [recordedCvTrace, setRecordedCvTrace] = useState<RecordedTelemetryEvent[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [dismissedDbError, setDismissedDbError] = useState<string | null>(null);
  const [tourOpen, setTourOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.location.pathname === '/tour' : false,
  );
  const [tourInitialStep, setTourInitialStep] = useState<number>(0);
  const [copilotOpen, setCopilotOpen] = useState<boolean>(false);

  const autoLaunchCheckedRef = useRef<boolean>(false);
  const returnScrollYRef = useRef<number>(0);

  const {
    network,
    modules,
    snapshot,
    setSnapshot,
    health,
    refreshHealth,
    wsConnected,
    wsReconnectCount,
    wsProtocolVersion,
    lastTelemetryAtIso,
    telemetryAgeSec,
    isTelemetryStale,
    loading,
    error,
    reload,
    user,
    authLoading,
    handleSignIn,
    handleSignOut,
    dbState,
    dbError,
    refreshDbState,
    latestBenchmark,
    setLatestBenchmark,
    activeRouteOverlay,
    setActiveRouteOverlay,
    historySeries,
  } = useUrbanFlow();

  const openTour = useCallback(() => {
    if (typeof window !== 'undefined') {
      returnScrollYRef.current = window.scrollY;
      if (window.location.pathname !== '/tour') {
        window.history.pushState({ tour: true }, '', '/tour');
      }
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
    setSelectedCityId('bhopal');
    setTourInitialStep(0);
    setTourOpen(true);
  }, []);

  const restoreAppUrlAndScroll = useCallback((restoreScroll: boolean) => {
    if (typeof window === 'undefined') return;
    if (window.location.pathname === '/tour') {
      window.history.pushState({ tour: false }, '', '/');
    }
    if (restoreScroll) {
      const targetY = returnScrollYRef.current;
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: targetY, behavior: 'auto' });
      });
    } else {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, []);

  const handleTourSkip = useCallback(
    (stepIndex: number) => {
      markTourDismissed(user?.uid, stepIndex);
      setTourOpen(false);
      restoreAppUrlAndScroll(true);
    },
    [restoreAppUrlAndScroll, user?.uid],
  );

  const handleTourComplete = useCallback(
    (action: TourHandoffAction) => {
      markTourCompleted(user?.uid);
      setTourOpen(false);
      setActiveSection(action);
      restoreAppUrlAndScroll(false);
    },
    [restoreAppUrlAndScroll, user?.uid],
  );

  const handleSelectSection = useCallback(
    (section: NavSectionId) => {
      if (tourOpen) {
        markTourDismissed(user?.uid, tourInitialStep);
        setTourOpen(false);
        restoreAppUrlAndScroll(false);
      }
      setActiveSection(section);
    },
    [restoreAppUrlAndScroll, tourInitialStep, tourOpen, user?.uid],
  );

  // Sync browser history Back/Forward with /tour.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      const onTourPath = window.location.pathname === '/tour';
      setTourOpen(onTourPath);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Auto-launch once on first session when core Bhopal network + snapshot are ready.
  useEffect(() => {
    if (autoLaunchCheckedRef.current) return;
    if (loading || authLoading || error || !network || !snapshot) return;
    autoLaunchCheckedRef.current = true;
    const onTourPath = typeof window !== 'undefined' && window.location.pathname === '/tour';
    if (onTourPath || shouldAutoLaunchTour(user?.uid)) {
      if (typeof window !== 'undefined') {
        returnScrollYRef.current = window.scrollY;
      }
      setSelectedCityId('bhopal');
      setTourOpen(true);
    }
  }, [authLoading, error, loading, network, snapshot, user?.uid]);

  const handleToggleSimulation = async () => {
    if (!snapshot) return;
    setActionError(null);
    try {
      const updated = await updateSimulationControl({ running: !snapshot.running });
      setSnapshot(updated);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update simulation state.');
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[var(--uf-bg)] text-[var(--uf-text-primary)] flex items-center justify-center p-6">
        <div className="max-w-sm w-full rounded-xl bg-[var(--uf-card)] border border-[var(--uf-border)] p-6 space-y-3 shadow-2xl">
          <div className="flex items-center gap-2.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-[#22D3EE]" aria-hidden="true" />
            <div className="text-base font-semibold text-[var(--uf-text-primary)]">
              Loading UrbanFlow
            </div>
          </div>
          <p className="text-xs text-[var(--uf-text-secondary)] leading-relaxed">
            Initializing Bhopal OpenStreetMap road graph, simulation engine, and WebSocket stream...
          </p>
          <div className="h-1.5 w-full bg-[var(--uf-raised)] rounded-full overflow-hidden">
            <div className="h-full w-1/2 bg-[#22D3EE] animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !network) {
    return (
      <div className="min-h-screen bg-[var(--uf-bg)] text-[var(--uf-text-primary)] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-xl bg-[var(--uf-card)] border border-[var(--uf-border)] p-6 space-y-4 shadow-2xl">
          <div className="flex items-center gap-2 text-[#EF4444] text-sm font-semibold">
            <AlertTriangle className="w-4 h-4" />
            <span>Failed to connect to UrbanFlow API</span>
          </div>
          <p className="text-xs text-[var(--uf-text-secondary)] leading-relaxed">
            {error ?? 'Bhopal road network could not be loaded.'}
          </p>
          <button
            type="button"
            onClick={() => void reload()}
            className={BUTTON_PRIMARY}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry Connection</span>
          </button>
        </div>
      </div>
    );
  }

  const visibleGlobalError =
    actionError ?? (dbError && dbError !== dismissedDbError ? dbError : null);

  return (
    <CommandShell
      activeSection={activeSection}
      onSelectSection={handleSelectSection}
      selectedCityId={selectedCityId}
      onSelectCityId={setSelectedCityId}
      network={network}
      snapshot={snapshot}
      wsConnected={wsConnected}
      wsReconnectCount={wsReconnectCount}
      wsProtocolVersion={wsProtocolVersion}
      lastTelemetryAtIso={lastTelemetryAtIso}
      telemetryAgeSec={telemetryAgeSec}
      isTelemetryStale={isTelemetryStale}
      onToggleSimulation={handleToggleSimulation}
      user={user}
      userRole={dbState?.role ?? 'operator'}
      authLoading={authLoading}
      onSignIn={() => {
        setDismissedDbError(null);
        void handleSignIn();
      }}
      onSignOut={handleSignOut}
      onOpenTour={openTour}
      tourActive={tourOpen}
      onOpenCopilot={() => setCopilotOpen((prev) => !prev)}
      copilotOpen={copilotOpen}
    >
      {visibleGlobalError && (
        <div
          role="alert"
          className="mb-4 rounded-lg bg-[var(--uf-error-bg)] border border-[var(--uf-error-border)] px-4 py-2.5 text-xs text-[var(--uf-error-fg)] flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-[var(--uf-error-fg)] shrink-0" />
            <span className="break-words">{visibleGlobalError}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              if (actionError) setActionError(null);
              if (dbError) setDismissedDbError(dbError);
            }}
            className="text-[var(--uf-text-primary)] hover:underline font-medium shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {tourOpen ? (
        <ErrorBoundary sectionName="tour">
          <BhopalNetworkTour
            network={network}
            snapshot={snapshot}
            wsConnected={wsConnected}
            telemetryAgeSec={telemetryAgeSec}
            isTelemetryStale={isTelemetryStale}
            initialStep={tourInitialStep}
            onStepChange={(step) => saveTourProgress(user?.uid, { lastStep: step })}
            onSkip={handleTourSkip}
            onComplete={handleTourComplete}
          />
        </ErrorBoundary>
      ) : (
      <ErrorBoundary sectionName={activeSection}>
        {activeSection === 'overview' && (
          <OverviewPage
            network={network}
            modules={modules}
            snapshot={snapshot}
            onSnapshotUpdate={setSnapshot}
            historySeries={historySeries}
            telemetryAgeSec={telemetryAgeSec}
            isTelemetryStale={isTelemetryStale}
            health={health}
            onNavigate={handleSelectSection}
            onStartTour={openTour}
          />
        )}

        {activeSection === 'map' && (
          <MapPage
            network={network}
            snapshot={snapshot}
            onSnapshotUpdate={setSnapshot}
            routeOverlay={activeRouteOverlay}
            onSetRouteOverlay={setActiveRouteOverlay}
            onClearRouteOverlay={() => setActiveRouteOverlay(null)}
            onNavigate={setActiveSection}
            wsConnected={wsConnected}
            wsReconnectCount={wsReconnectCount}
            lastTelemetryAtIso={lastTelemetryAtIso}
            telemetryAgeSec={telemetryAgeSec}
            isTelemetryStale={isTelemetryStale}
          />
        )}

        {activeSection === 'cameras' && (
          <CameraIntelligencePage
            network={network}
            snapshot={snapshot}
            user={user}
            persistedCameras={dbState?.cameras ?? []}
            persistedCvSessions={dbState?.cvSessions ?? []}
            recordedCvTraceCount={recordedCvTrace.length}
            onRecordCvTelemetry={(ev) =>
              setRecordedCvTrace((prev) => [...prev.slice(-199), ev])
            }
            onClearRecordedCvTrace={() => setRecordedCvTrace([])}
            onRefreshDb={refreshDbState}
            onSnapshotUpdate={setSnapshot}
          />
        )}

        {activeSection === 'intersections' && (
          <IntersectionsPage
            network={network}
            snapshot={snapshot}
            onNavigate={setActiveSection}
          />
        )}

        {activeSection === 'signals' && (
          <SignalControlPage
            network={network}
            snapshot={snapshot}
            onSnapshotUpdate={setSnapshot}
            user={user}
            savedExplanations={dbState?.decisionExplanations ?? []}
            onRefreshDb={refreshDbState}
          />
        )}

        {activeSection === 'coordination' && (
          <CoordinationPage
            network={network}
            snapshot={snapshot}
            onSnapshotUpdate={setSnapshot}
            user={user}
            savedPlans={dbState?.coordinationPlans ?? []}
            savedCorridorOpts={dbState?.corridorOptimizations ?? []}
            savedNetworkSnapshots={dbState?.networkSnapshots ?? []}
            savedEmergencyPlans={dbState?.emergencyCorridorPlans ?? []}
            onRefreshDb={refreshDbState}
            onNavigate={setActiveSection}
          />
        )}

        {activeSection === 'network_intel' && (
          <NetworkIntelligencePage
            network={network}
            snapshot={snapshot}
            historySeries={historySeries}
            user={user}
            savedEvaluations={dbState?.predictionEvaluations ?? []}
            onRefreshDb={refreshDbState}
          />
        )}

        {activeSection === 'command_shell' && (
          <CommandShellConsolePage
            network={network}
            snapshot={snapshot}
            onSnapshotUpdate={setSnapshot}
            selectedCityId={selectedCityId}
            onSelectCityId={setSelectedCityId}
            onNavigate={setActiveSection}
            onShowRouteOnMap={setActiveRouteOverlay}
          />
        )}

        {activeSection === 'digital_twin' && (
          <DigitalTwinPage
            network={network}
            snapshot={snapshot}
            onSnapshotUpdate={setSnapshot}
            user={user}
            savedDatasets={dbState?.trafficDatasets ?? []}
            savedCalibrations={dbState?.calibrationExperiments ?? []}
            savedShadowRecords={dbState?.shadowModeRecords ?? []}
            onRefreshDb={refreshDbState}
          />
        )}

        {activeSection === 'emergency' && (
          <EmergencyPage
            network={network}
            snapshot={snapshot}
            onSnapshotUpdate={setSnapshot}
            user={user}
            persistedDispatches={dbState?.dispatches ?? []}
            persistedCorridorPlans={dbState?.emergencyCorridorPlans ?? []}
            onRefreshDb={refreshDbState}
            onShowRouteOnMap={setActiveRouteOverlay}
            onNavigate={setActiveSection}
          />
        )}

        {activeSection === 'routes' && (
          <RouteManagementPage
            network={network}
            snapshot={snapshot}
            onSnapshotUpdate={setSnapshot}
            user={user}
            persistedClosures={dbState?.closures ?? []}
            onRefreshDb={refreshDbState}
            onShowRouteOnMap={setActiveRouteOverlay}
            onNavigate={setActiveSection}
          />
        )}

        {activeSection === 'analytics' && (
          <AnalyticsPage
            network={network}
            snapshot={snapshot}
            historySeries={historySeries}
            latestBenchmark={latestBenchmark}
            onBenchmarkComplete={setLatestBenchmark}
            recordedCvTrace={recordedCvTrace}
            user={user}
            savedEvaluations={dbState?.predictionEvaluations ?? []}
            savedNetworkExperiments={dbState?.networkExperiments ?? []}
            onRefreshDb={refreshDbState}
            onNavigate={setActiveSection}
          />
        )}

        {activeSection === 'operations' && (
          <OperationsPage
            user={user}
            userRole={dbState?.role ?? 'operator'}
          />
        )}

        {activeSection === 'pilot_ops' && (
          <PilotOperationsPage
            network={network}
            snapshot={snapshot}
            user={user}
            userRole={dbState?.role ?? 'operator'}
          />
        )}

        {activeSection === 'cities' && (
          <CitiesPage
            selectedCityId={selectedCityId}
            onSelectCityId={setSelectedCityId}
            health={health}
            onRefreshHealth={refreshHealth}
            wsConnected={wsConnected}
            user={user}
            authLoading={authLoading}
            onSignIn={() => {
              setDismissedDbError(null);
              void handleSignIn();
            }}
            onSignOut={handleSignOut}
            dbError={dbError}
            dbStateLoaded={Boolean(dbState)}
            onNavigate={setActiveSection}
          />
        )}

        {activeSection === 'simulation' && (
          <SimulationLabPage
            network={network}
            snapshot={snapshot}
            onSnapshotUpdate={setSnapshot}
            latestBenchmark={latestBenchmark}
            onBenchmarkComplete={setLatestBenchmark}
            recordedCvTrace={recordedCvTrace}
            user={user}
            savedBenchmarks={dbState?.benchmarks ?? []}
            savedParameterConfigs={dbState?.parameterConfigs ?? []}
            savedExperiments={dbState?.optimizationExperiments ?? []}
            savedNetworkExperiments={dbState?.networkExperiments ?? []}
            onRefreshDb={refreshDbState}
          />
        )}

        {activeSection === 'settings' && (
          <SettingsPage
            health={health}
            onRefreshHealth={refreshHealth}
            wsConnected={wsConnected}
            user={user}
            authLoading={authLoading}
            onSignIn={() => {
              setDismissedDbError(null);
              void handleSignIn();
            }}
            onSignOut={handleSignOut}
            dbError={dbError}
            dbStateLoaded={Boolean(dbState)}
          />
        )}
      </ErrorBoundary>
      )}
      <AiCopilotDrawer
        open={copilotOpen}
        onClose={() => setCopilotOpen(false)}
        onNavigate={handleSelectSection}
      />
    </CommandShell>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <AppShellInner />
    </ToastProvider>
  );
}
