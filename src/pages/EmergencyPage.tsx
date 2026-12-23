import { useState } from 'react';
import type { User } from 'firebase/auth';
import { CheckCircle2, Map as MapIcon, Save, Siren, XCircle } from 'lucide-react';
import {
  BUTTON_GHOST,
  BUTTON_SECONDARY,
  ConfirmDialog,
  EmptyState,
  INPUT_CLS,
  NoticeBanner,
  OperatorSummaryBar,
  PageHeader,
  SectionCard,
  SegmentedTabs,
} from '../components/ui/ControlRoomPrimitives.tsx';
import { EmergencyIntelligencePanel } from '../components/intelligence/EmergencyIntelligencePanel.tsx';
import { useToast } from '../components/ui/ToastProvider.tsx';
import {
  clearSimulationEmergency,
  dispatchSimulationEmergency,
  persistEmergencyCorridorPlan,
  persistEmergencyDispatch,
} from '../services/api.ts';
import type {
  EmergencyCorridorPlan,
  EmergencyCorridorPlanRecord,
} from '../coordination/types.ts';
import type {
  BhopalNetworkGraph,
  EmergencyDispatchRecord,
  NavSectionId,
  RoutePrediction,
  SimulationSnapshot,
} from '../types/traffic.ts';

interface EmergencyPageProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  onSnapshotUpdate: (snap: SimulationSnapshot) => void;
  user: User | null;
  persistedDispatches: EmergencyDispatchRecord[];
  persistedCorridorPlans?: EmergencyCorridorPlanRecord[];
  onRefreshDb: () => Promise<void>;
  onShowRouteOnMap?: (route: RoutePrediction) => void;
  onNavigate: (section: NavSectionId) => void;
}

export function EmergencyPage({
  network,
  snapshot,
  onSnapshotUpdate,
  user,
  persistedDispatches,
  persistedCorridorPlans = [],
  onRefreshDb,
  onShowRouteOnMap,
  onNavigate,
}: EmergencyPageProps) {
  const { pushToast } = useToast();
  const [activeTab, setActiveTab] = useState<'dispatch' | 'intelligence'>('dispatch');
  const [unitCode, setUnitCode] = useState('AMB-108-AIIMS');
  const [vehicleType, setVehicleType] = useState<'ambulance' | 'fire_tender' | 'police_escort'>('ambulance');
  const [originId, setOriginId] = useState('aiims-bhopal');
  const [destinationId, setDestinationId] = useState('roshanpura');
  const [busy, setBusy] = useState(false);
  const [clearingId, setClearingId] = useState<string | null>(null);
  const [confirmClearId, setConfirmClearId] = useState<string | null>(null);
  const [confirmDispatchOpen, setConfirmDispatchOpen] = useState(false);
  const [savingPlanId, setSavingPlanId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const nameOf = (id: string) =>
    network.intersections.find((n) => n.id === id)?.name ?? id;

  const handleDispatch = async () => {
    setConfirmDispatchOpen(false);
    if (originId === destinationId) {
      setError('Start and destination must be different Bhopal junctions.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await dispatchSimulationEmergency({
        unitCode,
        vehicleType,
        originId,
        destinationId,
      });
      onSnapshotUpdate(res.snapshot);

      if (user) {
        await persistEmergencyDispatch({
          unitCode: res.corridor.unitCode,
          vehicleType: res.corridor.vehicleType,
          originId: res.corridor.originId,
          destinationId: res.corridor.destinationId,
          routeIntersectionIds: res.corridor.routeNodeIds,
          estimatedEtaSeconds: res.corridor.etaSeconds,
        });
        await onRefreshDb();
        const msg = `Green corridor dispatched for ${res.corridor.unitCode} and logged to Cloud SQL.`;
        setNotice(msg);
        pushToast({ tone: 'success', title: 'Emergency corridor dispatched', detail: msg });
      } else {
        const msg = `Green corridor dispatched in live simulation for ${res.corridor.unitCode}.`;
        setNotice(msg);
        pushToast({ tone: 'success', title: 'Green corridor dispatched (Sandbox)', detail: msg });
      }
      setUnitCode(`AMB-108-${Math.floor(100 + Math.random() * 899)}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to dispatch emergency corridor.';
      setError(msg);
      pushToast({ tone: 'error', title: 'Dispatch failed', detail: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async (id: string) => {
    setClearingId(id);
    setError(null);
    setNotice(null);
    try {
      const res = await clearSimulationEmergency(id);
      onSnapshotUpdate(res.snapshot);
      setConfirmClearId(null);
      const msg = 'Emergency preemption corridor cleared and downstream signals returned to adaptive recovery.';
      setNotice(msg);
      pushToast({ tone: 'info', title: 'Corridor cleared', detail: msg });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to clear emergency corridor.';
      setError(msg);
      pushToast({ tone: 'error', title: 'Clear failed', detail: msg });
    } finally {
      setClearingId(null);
    }
  };

  const handleSaveCorridorPlan = async (plan: EmergencyCorridorPlan) => {
    if (!user) return;
    setSavingPlanId(plan.corridorId);
    setError(null);
    try {
      await persistEmergencyCorridorPlan({
        unitCode: plan.unitCode,
        vehicleType: plan.vehicleType,
        originId: plan.originId,
        destinationId: plan.destinationId,
        replanned: plan.replannedDueToDisruption,
        conflictsResolvedCount: plan.conflictsResolved.length,
        totalRemainingEtaSec: plan.totalRemainingEtaSec,
        safetyVerified: plan.safetyVerified,
        scheduleSteps: plan.scheduleSteps.map((s) => ({ ...s })),
        recordedAtIso: plan.updatedAtIso,
      });
      await onRefreshDb();
      const msg = `Cooperative emergency corridor plan for ${plan.unitCode} archived to Cloud SQL.`;
      setNotice(msg);
      pushToast({ tone: 'success', title: 'Corridor plan archived', detail: msg });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save emergency corridor plan.';
      setError(msg);
      pushToast({ tone: 'error', title: 'Save failed', detail: msg });
    } finally {
      setSavingPlanId(null);
    }
  };

  const activeEmergencies = snapshot?.activeEmergencies ?? [];
  const coopPlans = snapshot?.cityWideCoordination?.emergencyCorridorPlans ?? [];
  const coopConflicts = snapshot?.cityWideCoordination?.emergencyConflicts ?? [];

  return (
    <div className="space-y-5">
      <ConfirmDialog
        open={confirmDispatchOpen}
        title="Activate Emergency Green Corridor?"
        tone="primary"
        description={
          <span>
            Start priority green lights for <strong>{unitCode}</strong> from{' '}
            <strong>{nameOf(originId)}</strong> to <strong>{nameOf(destinationId)}</strong> in Safe Mode simulation.
          </span>
        }
        confirmLabel={busy ? 'Activating...' : 'Activate Corridor'}
        busy={busy}
        onConfirm={() => void handleDispatch()}
        onCancel={() => setConfirmDispatchOpen(false)}
      />
      <ConfirmDialog
        open={confirmClearId !== null}
        title="Clear Emergency Green Corridor?"
        description="This stops emergency signal priority along the route and returns junctions back to normal traffic timing."
        confirmLabel={clearingId ? 'Clearing...' : 'Clear Corridor'}
        busy={clearingId !== null}
        onConfirm={() => {
          if (confirmClearId) void handleClear(confirmClearId);
        }}
        onCancel={() => setConfirmClearId(null)}
      />
      <PageHeader
        title="Emergency Response"
        description="Plan the fastest open route for ambulances, fire tenders, or police escorts and clear green lights ahead of them."
        meta={
          <>
            <span className="text-[var(--uf-warning-fg)] font-medium">Simulated traffic</span>
            <span aria-hidden="true">·</span>
            <span className="text-[var(--uf-warning-fg)] font-medium">Safe Mode active — no real road lights changed</span>
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedTabs
              ariaLabel="Emergency view"
              value={activeTab}
              onChange={setActiveTab}
              items={[
                { id: 'dispatch', label: 'Active & Dispatch' },
                { id: 'intelligence', label: 'Route Helper' },
              ]}
            />
            <button
              type="button"
              onClick={() => onNavigate('map')}
              className={BUTTON_SECONDARY}
            >
              <MapIcon className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
              <span>Track on Map</span>
            </button>
          </div>
        }
      />

      <OperatorSummaryBar
        tone={activeEmergencies.length > 0 ? 'critical' : 'good'}
        happening={
          activeEmergencies.length > 0
            ? `${activeEmergencies.length} active emergency route${activeEmergencies.length === 1 ? '' : 's'} currently receiving priority.`
            : 'No active emergency routes right now.'
        }
        where={
          activeEmergencies[0]
            ? `${activeEmergencies[0].unitCode}: ${nameOf(activeEmergencies[0].originId)} → ${nameOf(activeEmergencies[0].destinationId)} (~${activeEmergencies[0].etaSeconds}s left)`
            : 'All Bhopal routes on normal signal timing'
        }
        nextStep={
          activeEmergencies.length > 0
            ? 'Track the vehicle on the map and clear the route once it arrives.'
            : 'Use the form below to test a priority route when an emergency occurs.'
        }
      />

      {activeTab === 'intelligence' ? (
        <EmergencyIntelligencePanel
          network={network}
          onShowRouteOnMap={onShowRouteOnMap}
          onNavigate={onNavigate}
        />
      ) : (
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Dispatch Form */}
        <SectionCard
          className="xl:col-span-5"
          title="Start Emergency Green Route"
          subtitle="Automatically avoids closed roads and clears lights ahead."
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (originId === destinationId) {
                setError('Start and destination must be different Bhopal junctions.');
                return;
              }
              setConfirmDispatchOpen(true);
            }}
            className="space-y-4"
          >
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 block">
                  <span className="text-[var(--uf-text-secondary)]">Unit Callsign</span>
                  <input
                    type="text"
                    required
                    value={unitCode}
                    onChange={(e) => setUnitCode(e.target.value)}
                    className={`${INPUT_CLS} font-mono`}
                  />
                </label>
                <label className="space-y-1 block">
                  <span className="text-[var(--uf-text-secondary)]">Vehicle Class</span>
                  <select
                    value={vehicleType}
                    onChange={(e) =>
                      setVehicleType(e.target.value as 'ambulance' | 'fire_tender' | 'police_escort')
                    }
                    className={INPUT_CLS}
                  >
                    <option value="ambulance">Ambulance (108)</option>
                    <option value="fire_tender">Fire Tender (101)</option>
                    <option value="police_escort">Police Escort (100)</option>
                  </select>
                </label>
              </div>

              <label className="space-y-1 block">
                <span className="text-[var(--uf-text-secondary)]">Origin Junction</span>
                <select
                  value={originId}
                  onChange={(e) => setOriginId(e.target.value)}
                  className={INPUT_CLS}
                >
                  {network.intersections.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name} ({n.area})
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 block">
                <span className="text-[var(--uf-text-secondary)]">Destination Junction</span>
                <select
                  value={destinationId}
                  onChange={(e) => setDestinationId(e.target.value)}
                  className={INPUT_CLS}
                >
                  {network.intersections.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name} ({n.area})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {error && <NoticeBanner tone="error">{error}</NoticeBanner>}
            {notice && <NoticeBanner tone="success">{notice}</NoticeBanner>}

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="submit"
                disabled={busy}
                className="flex-1 min-h-[34px] inline-flex items-center justify-center gap-2 px-4 py-1.5 rounded-lg bg-[#EF4444] hover:bg-[#DC2626] text-white text-xs font-semibold transition-colors disabled:opacity-50"
              >
                <Siren className="w-4 h-4" />
                <span>{busy ? 'Starting...' : 'Start Emergency Route'}</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('map')}
                className={BUTTON_SECONDARY}
              >
                Track on Map
              </button>
            </div>
          </form>
        </SectionCard>

        {/* Active Corridors & Persisted Dispatch Log */}
        <div className="xl:col-span-7 space-y-5">
          <SectionCard
            title="Active Emergency Routes"
            right={
              <span className="text-xs font-mono tabular-nums text-[var(--uf-text-secondary)]">
                {activeEmergencies.length} active
              </span>
            }
          >
            {activeEmergencies.length === 0 ? (
              <EmptyState
                title="No active emergency routes"
                description="Start an emergency route on the left to test priority green signals and automatic return to normal timing."
              />
            ) : (
              <div className="space-y-3">
                {activeEmergencies.map((corridor) => (
                  <div
                    key={corridor.id}
                    className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-4 space-y-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-[var(--uf-error-fg)]">
                          {corridor.unitCode}
                        </span>
                        <span className="text-[var(--uf-text-muted)]">·</span>
                        <span className="text-[var(--uf-text-primary)] capitalize">
                          {corridor.vehicleType.replace('_', ' ')}
                        </span>
                        <span className="text-[var(--uf-text-muted)]">·</span>
                        <span
                          className={
                            corridor.status === 'completed' ? 'text-[var(--uf-good-fg)]' : 'text-[var(--uf-warning-fg)]'
                          }
                        >
                          {corridor.status === 'completed' ? 'Arrived / Recovering' : 'Priority Active'}
                        </span>
                      </div>

                      <button
                        type="button"
                        disabled={clearingId !== null}
                        onClick={() => setConfirmClearId(corridor.id)}
                        className={BUTTON_GHOST}
                      >
                        <XCircle className="w-3.5 h-3.5 text-[var(--uf-error-fg)]" />
                        <span>Clear</span>
                      </button>
                    </div>

                    <div className="text-[var(--uf-text-secondary)]">
                      Route: {corridor.routeNodeIds.map(nameOf).join(' → ')}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--uf-text-secondary)] font-mono tabular-nums">
                      <span>
                        Preempted ahead:{' '}
                        {corridor.preemptedIntersectionIds.length > 0
                          ? corridor.preemptedIntersectionIds.map(nameOf).join(', ')
                          : 'Final approach'}
                      </span>
                      <span className="text-[var(--uf-accent-bright)]">ETA ~{corridor.etaSeconds}s</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </SectionCard>

          {/* Module 7: Cooperative Sequential Emergency Schedule & Conflict Resolution */}
          {coopPlans.length > 0 && (
            <SectionCard
              title="Cooperative Route-Aware Signal Schedule & Conflict Resolution"
              right={
                <span className="font-mono text-xs text-[var(--uf-text-secondary)]">
                  {coopConflicts.length} conflicts resolved · {persistedCorridorPlans.length} archived
                </span>
              }
            >
              <div className="space-y-3 text-xs">
                {coopConflicts.map((c, idx) => (
                  <div
                    key={`${c.intersectionId}-${idx}`}
                    className="rounded-lg bg-[#F59E0B]/10 border border-[#F59E0B]/40 p-2.5 text-[var(--uf-warning-fg)]"
                  >
                    Conflict at {c.intersectionName}: {c.winningUnitCode} prioritized over{' '}
                    {c.deferredUnitCode} (+{c.staggerDelaySec}s stagger). {c.reason}
                  </div>
                ))}

                <div className="space-y-2.5">
                  {coopPlans.map((plan) => (
                    <div
                      key={plan.corridorId}
                      className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-[var(--uf-error-fg)]">
                          {plan.unitCode} · Remaining ETA {plan.totalRemainingEtaSec}s
                          {plan.replannedDueToDisruption ? ' [Replanned]' : ''}
                        </span>
                        {user && (
                          <button
                            type="button"
                            disabled={savingPlanId === plan.corridorId}
                            onClick={() => void handleSaveCorridorPlan(plan)}
                            className={BUTTON_SECONDARY}
                          >
                            <Save className="w-3 h-3 text-[var(--uf-good-fg)]" />
                            <span>Save Plan</span>
                          </button>
                        )}
                      </div>
                      <div className="space-y-1 font-mono text-[11px]">
                        {plan.scheduleSteps.map((step) => (
                          <div key={step.intersectionId} className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 text-[var(--uf-text-secondary)]">
                            <span className="font-sans text-[var(--uf-text-primary)]">
                              {step.intersectionName} ({step.requiredAxis})
                            </span>
                            <span>
                              {step.status} · t+{step.expectedArrivalSec}s [{step.earliestArrivalSec}–
                              {step.latestArrivalSec}s] · Clr {step.clearanceRequiredSec}s
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </SectionCard>
          )}

          <SectionCard
            title="Saved Emergency Dispatch History"
            right={
              <span className="text-xs font-mono text-[var(--uf-text-secondary)]">
                {user ? `${persistedDispatches.length} records` : 'Sign in to view saved logs'}
              </span>
            }
          >
            {persistedDispatches.length === 0 ? (
              <EmptyState
                title={user ? 'No archived dispatches' : 'Operator sign-in required'}
                description={
                  user
                    ? 'No emergency corridors logged to Cloud SQL yet.'
                    : 'Sign in with Google to persist and audit historical dispatches in Cloud SQL.'
                }
              />
            ) : (
              <div className="divide-y divide-[var(--uf-border)]/60 text-xs">
                {persistedDispatches.map((d) => (
                  <div key={d.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-mono text-[var(--uf-text-primary)] font-medium">{d.unitCode}</div>
                      <div className="text-[var(--uf-text-secondary)]">
                        {nameOf(d.originId)} → {nameOf(d.destinationId)}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums text-[var(--uf-text-secondary)]">
                      <div className="inline-flex items-center gap-1 text-[var(--uf-good-fg)]">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>{Math.round(d.estimatedEtaSeconds)}s ETA (Saved log)</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </SectionCard>
        </div>
      </div>
      )}
    </div>
  );
}
