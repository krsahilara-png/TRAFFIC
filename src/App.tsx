import { useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { CommandShell } from './components/CommandShell.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { useUrbanFlow } from './hooks/useUrbanFlow.ts';
import { updateSimulationControl } from './services/api.ts';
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
import type { NavSectionId } from './types/traffic.ts';
import type { RecordedTelemetryEvent } from './predictive/types.ts';

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSectionId>('overview');
  const [recordedCvTrace, setRecordedCvTrace] = useState<RecordedTelemetryEvent[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [dismissedDbError, setDismissedDbError] = useState<string | null>(null);

  const {
    network,
    modules,
    snapshot,
    setSnapshot,
    health,
    refreshHealth,
    wsConnected,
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
      <div className="min-h-screen bg-[#090D16] text-slate-200 flex items-center justify-center p-6">
        <div className="max-w-sm w-full rounded-lg bg-[#111827] border border-slate-800 p-6 space-y-3">
          <div className="text-base font-semibold text-slate-100">Loading UrbanFlow</div>
          <p className="text-xs text-slate-400">
            Initializing Bhopal OpenStreetMap road graph, simulation engine, and backend API...
          </p>
          <div className="h-1.5 w-full bg-slate-800 rounded overflow-hidden">
            <div className="h-full w-1/2 bg-blue-600 animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !network) {
    return (
      <div className="min-h-screen bg-[#090D16] text-slate-200 flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-lg bg-[#111827] border border-slate-800 p-6 space-y-4">
          <div className="flex items-center gap-2 text-red-400 text-sm font-semibold">
            <AlertTriangle className="w-4 h-4" />
            <span>Failed to connect to UrbanFlow API</span>
          </div>
          <p className="text-xs text-slate-400">{error ?? 'Bhopal road network could not be loaded.'}</p>
          <button
            type="button"
            onClick={() => void reload()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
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
      onSelectSection={setActiveSection}
      snapshot={snapshot}
      wsConnected={wsConnected}
      onToggleSimulation={handleToggleSimulation}
      user={user}
      authLoading={authLoading}
      onSignIn={() => {
        setDismissedDbError(null);
        void handleSignIn();
      }}
      onSignOut={handleSignOut}
    >
      {visibleGlobalError && (
        <div
          role="alert"
          className="mb-4 rounded-md bg-red-950/50 border border-red-800/80 px-4 py-2.5 text-xs text-red-200 flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
            <span className="break-words">{visibleGlobalError}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              if (actionError) setActionError(null);
              if (dbError) setDismissedDbError(dbError);
            }}
            className="text-red-300 hover:text-white underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}
      <ErrorBoundary sectionName={activeSection}>
        {activeSection === 'overview' && (
        <OverviewPage
          network={network}
          modules={modules}
          snapshot={snapshot}
          health={health}
          onNavigate={setActiveSection}
        />
      )}

      {activeSection === 'map' && (
        <MapPage
          network={network}
          snapshot={snapshot}
          onSnapshotUpdate={setSnapshot}
          routeOverlay={activeRouteOverlay}
          onClearRouteOverlay={() => setActiveRouteOverlay(null)}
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
        <IntersectionsPage network={network} snapshot={snapshot} />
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

      {activeSection === 'digital_twin' && (
        <DigitalTwinPage
          network={network}
          snapshot={snapshot}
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
          onSignIn={handleSignIn}
          onSignOut={handleSignOut}
          dbError={dbError}
          dbStateLoaded={Boolean(dbState)}
        />
      )}
      </ErrorBoundary>
    </CommandShell>
  );
}
