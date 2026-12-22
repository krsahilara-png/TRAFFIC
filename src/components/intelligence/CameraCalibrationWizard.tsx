import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Compass,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import {
  BUTTON_GHOST,
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  INPUT_CLS,
  NoticeBanner,
  SELECT_CLS,
  StatusBadge,
} from '../ui/ControlRoomPrimitives.tsx';
import {
  DEFAULT_APPROACH_NAMES,
  deleteCalibrationProfile,
  listCalibrationProfiles,
  saveCalibrationProfile,
  type CameraCalibrationProfile,
} from '../../cv/calibrationStore.ts';
import type { CardinalDirection } from '../../types/traffic.ts';
import type {
  CameraCalibration,
  LineCrossingEvent,
  VirtualCountingLine,
} from '../../cv/types.ts';

interface CameraCalibrationWizardProps {
  open: boolean;
  onClose: () => void;
  intersectionId: string;
  intersectionName: string;
  cameraId: string;
  videoMeta: { fileName: string; width: number; height: number } | null;
  countingLines: VirtualCountingLine[];
  calibration: CameraCalibration;
  recentCrossings: LineCrossingEvent[];
  onApply: (payload: {
    countingLines: VirtualCountingLine[];
    calibration: CameraCalibration;
    approachNames: Record<CardinalDirection, string>;
  }) => void;
}

export function CameraCalibrationWizard({
  open,
  onClose,
  intersectionId,
  intersectionName,
  cameraId,
  videoMeta,
  countingLines,
  calibration,
  recentCrossings,
  onApply,
}: CameraCalibrationWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [draftLines, setDraftLines] = useState<VirtualCountingLine[]>(countingLines);
  const [draftCal, setDraftCal] = useState<CameraCalibration>(calibration);
  const [approachNames, setApproachNames] = useState<Record<CardinalDirection, string>>(
    DEFAULT_APPROACH_NAMES,
  );
  const [savedProfiles, setSavedProfiles] = useState<CameraCalibrationProfile[]>([]);
  const [notes, setNotes] = useState('');
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraftLines(countingLines.map((l) => ({ ...l })));
    setDraftCal({ ...calibration });
    setSavedProfiles(listCalibrationProfiles());
    setSavedMsg(null);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, countingLines, calibration, onClose]);

  if (!open) return null;

  const updateLine = (idx: number, patch: Partial<VirtualCountingLine>) => {
    setDraftLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  };

  const addLine = () => {
    const id = `line-${Date.now()}`;
    setDraftLines((prev) => [
      ...prev,
      {
        id,
        label: `Counting Line ${prev.length + 1}`,
        x1: 0.15,
        y1: Math.min(0.85, 0.35 + prev.length * 0.15),
        x2: 0.85,
        y2: Math.min(0.85, 0.35 + prev.length * 0.15),
        positiveDirection: 'E',
        negativeDirection: 'W',
        approachDirection: 'E',
        approachName: approachNames.E,
      },
    ]);
  };

  const handleSaveAndApply = () => {
    saveCalibrationProfile({
      intersectionId,
      cameraId,
      cameraLabel: videoMeta?.fileName ?? cameraId,
      approachNames,
      countingLines: draftLines,
      calibration: draftCal,
      notes: notes.trim() || undefined,
    });
    setSavedProfiles(listCalibrationProfiles());
    onApply({
      countingLines: draftLines,
      calibration: draftCal,
      approachNames,
    });
    setSavedMsg('Calibration saved to local browser storage (normalized [0..1] coordinates).');
  };

  const handleLoadProfile = (profile: CameraCalibrationProfile) => {
    setDraftLines(profile.countingLines.map((l) => ({ ...l })));
    setDraftCal({ ...profile.calibration });
    setApproachNames({ ...DEFAULT_APPROACH_NAMES, ...profile.approachNames });
    setNotes(profile.notes ?? '');
    setSavedMsg(`Loaded profile: ${profile.cameraLabel}`);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Camera Calibration Wizard"
      className="fixed inset-0 z-[1250] flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-[var(--uf-backdrop)] backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative z-10 w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl bg-[var(--uf-bg)] border border-[var(--uf-border)] shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--uf-border)] bg-[var(--uf-card)] flex items-center justify-between gap-3 sticky top-0 z-10">
          <div className="flex items-center gap-2.5 min-w-0">
            <Compass className="w-5 h-5 text-[var(--uf-accent-bright)] shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-semibold text-[var(--uf-text-primary)] truncate">
                Camera Calibration Wizard
              </div>
              <div className="text-[11px] font-mono text-[var(--uf-text-secondary)] truncate">
                {intersectionName} · {cameraId}
                {videoMeta ? ` · ${videoMeta.width}×${videoMeta.height}` : ''}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close calibration wizard"
            className={BUTTON_GHOST}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Stepper */}
        <div className="px-5 py-3 border-b border-[var(--uf-border)] flex flex-wrap items-center gap-2 text-xs">
          {[
            { id: 1 as const, label: '1. Approach Names & Reference' },
            { id: 2 as const, label: '2. Counting Lines & N/S/E/W' },
            { id: 3 as const, label: '3. Preview, Save & Reuse' },
          ].map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setStep(s.id)}
              className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                step === s.id
                  ? 'border-[var(--uf-accent-bright)]/60 bg-[var(--uf-primary)]/15 text-[var(--uf-accent-bright)]'
                  : 'border-[var(--uf-border)] bg-[var(--uf-card)] text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)]'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        <div className="p-5 space-y-4 text-xs">
          <NoticeBanner tone="info">
            Compass directions (<strong>N / S / E / W</strong>) are <strong>NEVER</strong> inferred automatically from screen pixels. Assign real-world road directions below using normalized <code>[0..1]</code> coordinates so calibration stays valid across video resolutions.
          </NoticeBanner>

          {step === 1 && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {(['N', 'S', 'E', 'W'] as const).map((dir) => (
                  <label key={dir} className="space-y-1 block">
                    <span className="text-[var(--uf-text-secondary)]">
                      {dir} Approach Name
                    </span>
                    <input
                      type="text"
                      value={approachNames[dir]}
                      onChange={(e) =>
                        setApproachNames((prev) => ({ ...prev, [dir]: e.target.value }))
                      }
                      className={INPUT_CLS}
                    />
                  </label>
                ))}
              </div>

              <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--uf-text-primary)]">
                    Optional Ground-Plane Speed Calibration
                  </span>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draftCal.enabled}
                      onChange={(e) =>
                        setDraftCal((prev) => ({ ...prev, enabled: e.target.checked }))
                      }
                    />
                    <span className="text-[var(--uf-text-secondary)]">Enable Speed Estimation</span>
                  </label>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1 block">
                    <span className="text-[var(--uf-text-secondary)]">Reference Distance (meters)</span>
                    <input
                      type="number"
                      min={0.5}
                      step={0.5}
                      disabled={!draftCal.enabled}
                      value={draftCal.referenceMeters}
                      onChange={(e) =>
                        setDraftCal((prev) => ({
                          ...prev,
                          referenceMeters: Number(e.target.value),
                        }))
                      }
                      className={INPUT_CLS}
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[var(--uf-text-secondary)]">Image Span (pixels)</span>
                    <input
                      type="number"
                      min={10}
                      step={1}
                      disabled={!draftCal.enabled}
                      value={draftCal.referencePixels}
                      onChange={(e) =>
                        setDraftCal((prev) => ({
                          ...prev,
                          referencePixels: Number(e.target.value),
                        }))
                      }
                      className={INPUT_CLS}
                    />
                  </label>
                </div>
                <p className="text-[11px] text-[var(--uf-text-muted)]">
                  Leave disabled if road-plane reference distance is unknown — speed will honestly display as Uncalibrated (<code>null</code>).
                </p>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--uf-text-primary)]">
                  Virtual Counting Lines ({draftLines.length})
                </span>
                <button type="button" onClick={addLine} className={BUTTON_SECONDARY}>
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Counting Line</span>
                </button>
              </div>

              {draftLines.map((line, idx) => (
                <div
                  key={line.id}
                  className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-3.5 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <input
                      type="text"
                      value={line.label}
                      onChange={(e) => updateLine(idx, { label: e.target.value })}
                      className={`${INPUT_CLS} max-w-[260px]`}
                    />
                    {draftLines.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setDraftLines((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className={BUTTON_GHOST}
                        aria-label="Remove counting line"
                      >
                        <Trash2 className="w-3.5 h-3.5 text-[var(--uf-error-fg)]" />
                      </button>
                    )}
                  </div>

                  {/* Normalized coordinate preview bar */}
                  <div className="relative h-24 rounded-lg bg-[#001428] border border-[var(--uf-border)] overflow-hidden">
                    <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="w-full h-full">
                      <line
                        x1={line.x1 * 100}
                        y1={line.y1 * 100}
                        x2={line.x2 * 100}
                        y2={line.y2 * 100}
                        stroke="#13B8A6"
                        strokeWidth="2.5"
                        strokeDasharray="4 2"
                      />
                    </svg>
                    <span className="absolute bottom-1.5 right-2 text-[10px] font-mono text-[var(--uf-text-secondary)]">
                      Normalized ROI [0..1] · +dir:{line.positiveDirection} / -dir:{line.negativeDirection}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {(['x1', 'y1', 'x2', 'y2'] as const).map((coord) => (
                      <label key={coord} className="space-y-1 block">
                        <span className="text-[10px] font-mono uppercase text-[var(--uf-text-muted)]">
                          {coord}
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={1}
                          step={0.02}
                          value={line[coord]}
                          onChange={(e) =>
                            updateLine(idx, {
                              [coord]: Math.max(0, Math.min(1, Number(e.target.value))),
                            })
                          }
                          className={INPUT_CLS}
                        />
                      </label>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    <label className="space-y-1 block">
                      <span className="text-[11px] text-[var(--uf-text-secondary)]">+ Crossing Dir</span>
                      <select
                        value={line.positiveDirection}
                        onChange={(e) =>
                          updateLine(idx, {
                            positiveDirection: e.target.value as CardinalDirection,
                          })
                        }
                        className={SELECT_CLS}
                      >
                        <option value="N">North (N)</option>
                        <option value="S">South (S)</option>
                        <option value="E">East (E)</option>
                        <option value="W">West (W)</option>
                      </select>
                    </label>
                    <label className="space-y-1 block">
                      <span className="text-[11px] text-[var(--uf-text-secondary)]">- Crossing Dir</span>
                      <select
                        value={line.negativeDirection}
                        onChange={(e) =>
                          updateLine(idx, {
                            negativeDirection: e.target.value as CardinalDirection,
                          })
                        }
                        className={SELECT_CLS}
                      >
                        <option value="N">North (N)</option>
                        <option value="S">South (S)</option>
                        <option value="E">East (E)</option>
                        <option value="W">West (W)</option>
                      </select>
                    </label>
                    <label className="space-y-1 block col-span-2 sm:col-span-1">
                      <span className="text-[11px] text-[var(--uf-text-secondary)]">Approach Label</span>
                      <select
                        value={line.approachDirection ?? line.positiveDirection}
                        onChange={(e) => {
                          const d = e.target.value as CardinalDirection;
                          updateLine(idx, {
                            approachDirection: d,
                            approachName: approachNames[d],
                          });
                        }}
                        className={SELECT_CLS}
                      >
                        <option value="N">{approachNames.N}</option>
                        <option value="S">{approachNames.S}</option>
                        <option value="E">{approachNames.E}</option>
                        <option value="W">{approachNames.W}</option>
                      </select>
                    </label>
                  </div>
                </div>
              ))}
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <label className="space-y-1 block">
                <span className="text-[var(--uf-text-secondary)]">Calibration Notes (optional)</span>
                <input
                  type="text"
                  placeholder="e.g., Mounted facing MP Nagar flyover eastbound"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className={INPUT_CLS}
                />
              </label>

              <div className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-3.5 space-y-2">
                <div className="font-semibold text-[var(--uf-text-primary)]">
                  Recent Crossing Events Preview ({recentCrossings.length})
                </div>
                {recentCrossings.length === 0 ? (
                  <p className="text-[11px] text-[var(--uf-text-muted)]">
                    No crossings observed yet — process an uploaded video to preview live direction-wise crossings.
                  </p>
                ) : (
                  <div className="space-y-1 max-h-36 overflow-y-auto font-mono text-[11px]">
                    {recentCrossings.slice(0, 10).map((ev, i) => (
                      <div
                        key={`${ev.trackId}-${ev.lineId}-${i}`}
                        className="flex flex-wrap items-center justify-between gap-2 py-1 border-b border-[var(--uf-border)]/50"
                      >
                        <span>
                          {ev.trackId} · {ev.vehicleClass}
                          {ev.rawLabel && ev.rawLabel !== ev.vehicleClass ? ` (${ev.rawLabel})` : ''}
                        </span>
                        <span className="text-[var(--uf-accent-bright)]">
                          {ev.direction} · {ev.estimatedMovement ?? 'unknown'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {savedProfiles.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--uf-text-muted)]">
                    Saved Reusable Profiles (localStorage)
                  </div>
                  <div className="space-y-1.5">
                    {savedProfiles.map((p) => (
                      <div
                        key={p.profileId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--uf-border)] bg-[var(--uf-card)] px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-[var(--uf-text-primary)] truncate">
                            {p.cameraLabel} ({p.countingLines.length} lines)
                          </div>
                          <div className="text-[10px] font-mono text-[var(--uf-text-muted)]">
                            {p.intersectionId} · {new Date(p.savedAtIso).toLocaleString()}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleLoadProfile(p)}
                            className={BUTTON_SECONDARY}
                          >
                            Load
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              deleteCalibrationProfile(p.profileId);
                              setSavedProfiles(listCalibrationProfiles());
                            }}
                            className={BUTTON_GHOST}
                            aria-label="Delete saved profile"
                          >
                            <Trash2 className="w-3.5 h-3.5 text-[var(--uf-error-fg)]" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {savedMsg && (
                <div className="flex items-center gap-2 text-[var(--uf-good-fg)] text-xs font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{savedMsg}</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[var(--uf-border)] bg-[var(--uf-card)] flex flex-wrap items-center justify-between gap-2 sticky bottom-0">
          <StatusBadge tone="neutral">
            {draftLines.length} line{draftLines.length === 1 ? '' : 's'} configured
          </StatusBadge>
          <div className="flex flex-wrap items-center gap-2">
            {step > 1 && (
              <button
                type="button"
                onClick={() => setStep((step - 1) as 1 | 2 | 3)}
                className={BUTTON_SECONDARY}
              >
                Back
              </button>
            )}
            {step < 3 ? (
              <button
                type="button"
                onClick={() => setStep((step + 1) as 1 | 2 | 3)}
                className={BUTTON_PRIMARY}
              >
                Next Step
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSaveAndApply}
                className={BUTTON_PRIMARY}
              >
                <Save className="w-3.5 h-3.5" />
                <span>Save &amp; Apply Calibration</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
