import { useState } from 'react';
import type { User } from 'firebase/auth';
import { CheckCircle2, Save, Siren, XCircle } from 'lucide-react';
import { DataProvenanceLine } from '../components/DataProvenanceLine.tsx';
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
  onNavigate,
}: EmergencyPageProps) {
  const [unitCode, setUnitCode] = useState('AMB-108-AIIMS');
  const [vehicleType, setVehicleType] = useState<'ambulance' | 'fire_tender' | 'police_escort'>('ambulance');
  const [originId, setOriginId] = useState('aiims-bhopal');
  const [destinationId, setDestinationId] = useState('roshanpura');
  const [busy, setBusy] = useState(false);
  const [clearingId, setClearingId] = useState<string | null>(null);
  const [confirmClearId, setConfirmClearId] = useState<string | null>(null);
  const [savingPlanId, setSavingPlanId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const nameOf = (id: string) =>
    network.intersections.find((n) => n.id === id)?.name ?? id;

  const handleDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (originId === destinationId) {
      setError('Origin and destination must be different Bhopal intersections.');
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
        setNotice(`Green corridor dispatched for ${res.corridor.unitCode} and logged to PostgreSQL.`);
      } else {
        setNotice(`Green corridor dispatched in live simulation for ${res.corridor.unitCode}.`);
      }
      setUnitCode(`AMB-108-${Math.floor(100 + Math.random() * 899)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to dispatch emergency corridor.');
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
      setNotice('Emergency preemption corridor cleared and downstream signals returned to adaptive recovery.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear emergency corridor.');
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
      setNotice(`Cooperative emergency corridor plan for ${plan.unitCode} archived to PostgreSQL.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save emergency corridor plan.');
    } finally {
      setSavingPlanId(null);
    }
  };

  const activeEmergencies = snapshot?.activeEmergencies ?? [];
  const coopPlans = snapshot?.cityWideCoordination?.emergencyCorridorPlans ?? [];
  const coopConflicts = snapshot?.cityWideCoordination?.emergencyConflicts ?? [];

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-800 pb-5">
        <h2 className="text-xl font-semibold text-slate-50">
          Emergency Vehicle Preemption &amp; Recovery
        </h2>
        <p className="mt-1 text-sm text-slate-400 max-w-3xl">
          Computes the fastest closure-aware A* corridor across Bhopal, preempts the next two
          downstream junctions to GREEN along the approach axis, and transitions signals into a
          controlled recovery window after passage.
        </p>
        <DataProvenanceLine
          source="SIMULATED"
          details={[
            'Routing: A* Fastest Corridor',
            `${activeEmergencies.filter((c) => c.status === 'active').length} active green corridors`,
          ]}
          className="mt-2"
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Dispatch Form */}
        <form
          onSubmit={handleDispatch}
          className="xl:col-span-5 rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-slate-100">Dispatch Green Corridor</h3>

          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="text-slate-400">Unit Callsign</span>
                <input
                  type="text"
                  required
                  value={unitCode}
                  onChange={(e) => setUnitCode(e.target.value)}
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100 font-mono"
                />
              </label>
              <label className="space-y-1 block">
                <span className="text-slate-400">Vehicle Class</span>
                <select
                  value={vehicleType}
                  onChange={(e) =>
                    setVehicleType(e.target.value as 'ambulance' | 'fire_tender' | 'police_escort')
                  }
                  className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
                >
                  <option value="ambulance">Ambulance (108)</option>
                  <option value="fire_tender">Fire Tender (101)</option>
                  <option value="police_escort">Police Escort (100)</option>
                </select>
              </label>
            </div>

            <label className="space-y-1 block">
              <span className="text-slate-400">Origin Junction</span>
              <select
                value={originId}
                onChange={(e) => setOriginId(e.target.value)}
                className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
              >
                {network.intersections.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name} ({n.area})
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 block">
              <span className="text-slate-400">Destination Junction</span>
              <select
                value={destinationId}
                onChange={(e) => setDestinationId(e.target.value)}
                className="w-full rounded-md bg-[#0B1120] border border-slate-700 px-3 py-2 text-slate-100"
              >
                {network.intersections.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name} ({n.area})
                  </option>
                ))}
              </select>
            </label>
          </div>

          {error && <div className="text-xs text-red-400">{error}</div>}
          {notice && <div className="text-xs text-emerald-400">{notice}</div>}

          <div className="flex items-center gap-2.5">
            <button
              type="submit"
              disabled={busy}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-red-600 hover:bg-red-500 text-white text-xs font-medium transition-colors disabled:opacity-50"
            >
              <Siren className="w-4 h-4" />
              <span>{busy ? 'Preempting...' : 'Activate Green Corridor'}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('map')}
              className="px-3.5 py-2.5 rounded-md border border-slate-700 bg-[#0B1120] hover:bg-slate-800 text-xs text-slate-200 whitespace-nowrap"
            >
              Track on Map
            </button>
          </div>
        </form>

        {/* Active Corridors & Persisted Dispatch Log */}
        <div className="xl:col-span-7 space-y-5">
          <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">Active Preempted Corridors</h3>
              <span className="text-xs font-mono tabular-nums text-slate-400">
                {activeEmergencies.length} active
              </span>
            </div>

            {activeEmergencies.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">
                No emergency vehicles are currently preempting Bhopal signals. Dispatch a unit on the
                left to test look-ahead green preemption and recovery.
              </div>
            ) : (
              <div className="space-y-3">
                {activeEmergencies.map((corridor) => (
                  <div
                    key={corridor.id}
                    className="rounded-md bg-[#0B1120] border border-slate-800 p-4 space-y-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-red-400">
                          {corridor.unitCode}
                        </span>
                        <span className="text-slate-500">·</span>
                        <span className="text-slate-300 capitalize">
                          {corridor.vehicleType.replace('_', ' ')}
                        </span>
                        <span className="text-slate-500">·</span>
                        <span
                          className={
                            corridor.status === 'completed' ? 'text-emerald-400' : 'text-amber-400'
                          }
                        >
                          {corridor.status === 'completed' ? 'Arrived / Recovering' : 'Preempting'}
                        </span>
                      </div>

                      {confirmClearId === corridor.id ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={clearingId === corridor.id}
                            onClick={() => void handleClear(corridor.id)}
                            className="px-2 py-1 rounded border border-red-800/70 bg-red-950/50 hover:bg-red-900/50 text-red-200 text-[11px] disabled:opacity-50"
                          >
                            {clearingId === corridor.id ? 'Clearing...' : 'Confirm Clear'}
                          </button>
                          <button
                            type="button"
                            disabled={clearingId === corridor.id}
                            onClick={() => setConfirmClearId(null)}
                            className="px-2 py-1 rounded border border-slate-700 bg-[#111827] hover:bg-slate-800 text-slate-300 text-[11px]"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={clearingId !== null}
                          onClick={() => setConfirmClearId(corridor.id)}
                          className="inline-flex items-center gap-1 text-slate-400 hover:text-slate-100 disabled:opacity-50"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Clear</span>
                        </button>
                      )}
                    </div>

                    <div className="text-slate-300">
                      Route: {corridor.routeNodeIds.map(nameOf).join(' → ')}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-slate-400 font-mono tabular-nums">
                      <span>
                        Preempted ahead:{' '}
                        {corridor.preemptedIntersectionIds.length > 0
                          ? corridor.preemptedIntersectionIds.map(nameOf).join(', ')
                          : 'Final approach'}
                      </span>
                      <span className="text-slate-200">ETA ~{corridor.etaSeconds}s</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Module 7: Cooperative Sequential Emergency Schedule & Conflict Resolution */}
          {coopPlans.length > 0 && (
            <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-100">
                  Cooperative Route-Aware Signal Schedule &amp; Conflict Resolution
                </h3>
                <span className="font-mono text-slate-400">
                  {coopConflicts.length} conflicts resolved · {persistedCorridorPlans.length} plans archived
                </span>
              </div>

              {coopConflicts.map((c, idx) => (
                <div
                  key={`${c.intersectionId}-${idx}`}
                  className="rounded-md bg-amber-950/40 border border-amber-800/70 p-2.5 text-amber-200"
                >
                  Conflict at {c.intersectionName}: {c.winningUnitCode} prioritized over{' '}
                  {c.deferredUnitCode} (+{c.staggerDelaySec}s stagger). {c.reason}
                </div>
              ))}

              <div className="space-y-2.5">
                {coopPlans.map((plan) => (
                  <div
                    key={plan.corridorId}
                    className="rounded-md bg-[#0B1120] border border-slate-800 p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-red-400">
                        {plan.unitCode} · Remaining ETA {plan.totalRemainingEtaSec}s
                        {plan.replannedDueToDisruption ? ' [Replanned]' : ''}
                      </span>
                      {user && (
                        <button
                          type="button"
                          disabled={savingPlanId === plan.corridorId}
                          onClick={() => void handleSaveCorridorPlan(plan)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 bg-[#111827] hover:bg-slate-800 text-[11px] text-slate-200 disabled:opacity-50"
                        >
                          <Save className="w-3 h-3 text-emerald-400" />
                          <span>Save Plan</span>
                        </button>
                      )}
                    </div>
                    <div className="space-y-1 font-mono text-[11px]">
                      {plan.scheduleSteps.map((step) => (
                        <div key={step.intersectionId} className="flex justify-between gap-2 text-slate-400">
                          <span className="font-sans text-slate-200">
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
          )}

          <div className="rounded-lg bg-[#111827] border border-slate-800 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">
                Persisted Dispatch History (PostgreSQL)
              </h3>
              <span className="text-xs text-slate-400">
                {user ? `${persistedDispatches.length} records` : 'Sign in to view saved logs'}
              </span>
            </div>

            {persistedDispatches.length === 0 ? (
              <div className="py-5 text-xs text-slate-500">
                {user
                  ? 'No emergency corridors logged to PostgreSQL yet.'
                  : 'Operator sign-in is required to persist and audit historical dispatches in PostgreSQL.'}
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70 text-xs">
                {persistedDispatches.map((d) => (
                  <div key={d.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-mono text-slate-200 font-medium">{d.unitCode}</div>
                      <div className="text-slate-400">
                        {nameOf(d.originId)} → {nameOf(d.destinationId)}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums text-slate-400">
                      <div className="inline-flex items-center gap-1 text-emerald-400">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>{Math.round(d.estimatedEtaSeconds)}s ETA</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
