import { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Info,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  StatusBadge,
} from '../ui/ControlRoomPrimitives.tsx';

export const MP_NAGAR_BRIEFING = {
  intersectionId: 'mp-nagar',
  intersectionName: 'MP Nagar Zone-II (Jyoti)',
  corridorContext: 'Hoshangabad Road / MP Nagar – RKMP (Rani Kamlapati) corridor',
  roadConditionNote:
    'Dense urban mixed-traffic arterial serving commercial, transit, and inter-city feeder flows.',
  modelProfileLabel: 'bhopal_5class (YOLOv8n ONNX · [1, 9, 8400])',
  mixedTrafficNote:
    'In bhopal_5class (bicycle, bus, car, motorcycle, truck), auto-rickshaws and e-rickshaws are grouped under car. Monocular perspective and occlusion can undercount distant queued vehicles.',
  calibrationNote:
    'Uncalibrated by default — speed (km/h) and queue length (m) remain Unavailable until a real road-plane pixel-to-meter reference is supplied.',
  provenanceItems: [
    {
      label: 'Verified Real',
      tone: 'good' as const,
      detail: 'Uploaded video or local webcam processed in-browser by best.onnx.',
    },
    {
      label: 'Simulation',
      tone: 'warning' as const,
      detail: 'Bhopal traffic network baseline and automatic fallback when camera input is unavailable.',
    },
    {
      label: 'Unavailable',
      tone: 'neutral' as const,
      detail: 'Uncalibrated speed / queue length in metres and disconnected municipal CCTV feeds.',
    },
  ],
  judgeTalkingPoints: [
    'Real browser-side ONNX vehicle detection with custom bhopal_5class profile (no raw video uploaded to server).',
    'Anonymous tracking IDs with single-count virtual crossing lines preventing duplicate directional counts.',
    'Strict data honesty: Verified Real, Simulation, and Unavailable are always separated; uncalibrated metrics are never fabricated.',
    'Shadow Mode and SAFETY_BLOCK keep signal recommendations advisory-only (15–55s bounds, spillback guard, no physical actuation).',
  ],
} as const;

const STORAGE_KEY = 'urbanflow_mp_nagar_run_briefing_v1';

interface SavedRunNotes {
  observedCounts: string;
  confidenceNotes: string;
  roadNotes: string;
  syncedAtIso: string | null;
}

const DEFAULT_NOTES: SavedRunNotes = {
  observedCounts: '',
  confidenceNotes: '',
  roadNotes:
    'MP Nagar Zone-II (Jyoti) — Hoshangabad Rd / RKMP corridor; mixed urban traffic (autos grouped under car in bhopal_5class).',
  syncedAtIso: null,
};

function loadSavedNotes(): SavedRunNotes {
  if (typeof window === 'undefined') return DEFAULT_NOTES;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_NOTES;
    const parsed = JSON.parse(raw) as Partial<SavedRunNotes>;
    return {
      observedCounts: typeof parsed.observedCounts === 'string' ? parsed.observedCounts : '',
      confidenceNotes: typeof parsed.confidenceNotes === 'string' ? parsed.confidenceNotes : '',
      roadNotes: typeof parsed.roadNotes === 'string' ? parsed.roadNotes : DEFAULT_NOTES.roadNotes,
      syncedAtIso: typeof parsed.syncedAtIso === 'string' ? parsed.syncedAtIso : null,
    };
  } catch {
    return DEFAULT_NOTES;
  }
}

export function MpNagarContextCard({
  calibrated = false,
  compact = false,
}: {
  calibrated?: boolean;
  compact?: boolean;
}) {
  return (
    <div
      className={`rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] ${
        compact ? 'px-3 py-2.5 text-[11.5px]' : 'p-3.5 text-xs'
      } space-y-2`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-[var(--uf-primary)]">
          <Info className="w-3.5 h-3.5 text-[var(--uf-secondary)] shrink-0" aria-hidden="true" />
          <span>MP Nagar Zone-II (Jyoti) · Corridor Briefing</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge tone="info">bhopal_5class</StatusBadge>
          <StatusBadge tone={calibrated ? 'good' : 'neutral'}>
            {calibrated ? 'Calibrated' : 'Uncalibrated · Queue m Unavailable'}
          </StatusBadge>
        </div>
      </div>

      <p className="text-[var(--uf-text-secondary)] leading-relaxed">
        <strong className="text-[var(--uf-text-primary)]">Approach context:</strong>{' '}
        {MP_NAGAR_BRIEFING.corridorContext}. {MP_NAGAR_BRIEFING.roadConditionNote}
      </p>

      <p className="text-[var(--uf-text-secondary)] leading-relaxed">
        <strong className="text-[var(--uf-text-primary)]">Mixed-traffic note:</strong>{' '}
        {MP_NAGAR_BRIEFING.mixedTrafficNote}
      </p>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1.5 border-t border-[var(--uf-border)]/70 text-[10.5px] text-[var(--uf-text-secondary)]">
        <span className="inline-flex items-center gap-1.5">
          <StatusBadge tone="good">Verified Real</StatusBadge>
          <span>Uploaded video + best.onnx</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <StatusBadge tone="warning">Simulation</StatusBadge>
          <span>Baseline / fallback</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <StatusBadge tone="neutral">Unavailable</StatusBadge>
          <span>{calibrated ? 'Municipal CCTV disconnected' : 'Uncalibrated metrics & CCTV'}</span>
        </span>
      </div>
    </div>
  );
}

interface PresentationRunBriefingProps {
  activeProfileId: string;
  modelReady: boolean;
  videoFileName: string | null;
  confidenceThreshold: number;
  calibrated: boolean;
  totalCrossings: number | null;
  activeTrackCount: number | null;
  directionCounts: { N: number; S: number; E: number; W: number } | null;
  meanConfidence: number | null;
  estimatedQueueCount: number | null;
  targetIntersectionName: string;
}

export function PresentationRunBriefing({
  activeProfileId,
  modelReady,
  videoFileName,
  confidenceThreshold,
  calibrated,
  totalCrossings,
  activeTrackCount,
  directionCounts,
  meanConfidence,
  estimatedQueueCount,
  targetIntersectionName,
}: PresentationRunBriefingProps) {
  // Collapsed by default so the 2-column command-center layout stays clean.
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<SavedRunNotes>(loadSavedNotes);
  const [savedFlag, setSavedFlag] = useState(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
    } catch {
      // ignore storage quota errors
    }
  }, [notes]);

  const handleSyncFromCurrentRun = () => {
    const dirStr = directionCounts
      ? `N:${directionCounts.N} S:${directionCounts.S} E:${directionCounts.E} W:${directionCounts.W}`
      : 'no crossings recorded yet';
    const observed =
      totalCrossings !== null
        ? `${videoFileName ?? 'Local video'} -> ${targetIntersectionName} · ${totalCrossings} crossings (${dirStr}), ${activeTrackCount ?? 0} in-frame tracks, Q~${estimatedQueueCount ?? 0} veh${calibrated ? ' (calibrated)' : ' (queue length unavailable — uncalibrated)'}.`
        : `No active inference telemetry yet for ${targetIntersectionName}. Run detection on an uploaded video and click Sync Current Run.`;
    const confStr =
      meanConfidence !== null
        ? `Threshold ${confidenceThreshold.toFixed(2)} · profile ${activeProfileId} · mean raw detection score ${(meanConfidence * 100).toFixed(0)}% (not an accuracy benchmark).`
        : `Threshold ${confidenceThreshold.toFixed(2)} · profile ${activeProfileId} · model ${modelReady ? 'loaded' : 'not loaded'}.`;
    setNotes((prev) => ({
      ...prev,
      observedCounts: observed,
      confidenceNotes: confStr,
      syncedAtIso: new Date().toISOString(),
    }));
    setSavedFlag(true);
    window.setTimeout(() => setSavedFlag(false), 1800);
  };

  const handleResetNotes = () => {
    setNotes(DEFAULT_NOTES);
    setSavedFlag(false);
  };

  return (
    <section
      aria-label="Presentation and Run Briefing"
      className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] overflow-hidden shadow-[var(--uf-shadow-card)]"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="w-full px-5 py-3.5 flex items-center justify-between gap-4 text-left hover:bg-[var(--uf-bg)] transition-colors"
      >
        <div className="flex items-center gap-3 min-w-0">
          <ClipboardCheck className="w-4 h-4 text-[var(--uf-secondary)] shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-[var(--uf-primary)]">
                Presentation / Run Briefing
              </span>
              <StatusBadge tone="info">{activeProfileId}</StatusBadge>
              <StatusBadge tone={calibrated ? 'good' : 'neutral'}>
                {calibrated ? 'Calibrated' : 'Uncalibrated'}
              </StatusBadge>
            </div>
            <div className="text-xs text-[var(--uf-text-secondary)] truncate">
              MP Nagar Zone-II (Jyoti) corridor notes, observed run summary, source legend &amp; judge talking points
            </div>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--uf-text-secondary)] shrink-0">
          <span>{open ? 'Hide' : 'Show'}</span>
          {open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </span>
      </button>

      {open && (
        <div className="border-t border-[var(--uf-border)] bg-[var(--uf-bg)] p-5 space-y-4 text-xs">
          <MpNagarContextCard calibrated={calibrated} />

          {/* Current Session Snapshot + Presenter Run Notes */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-card)] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--uf-primary)]">
                    Latest Run Notes (Saved Locally)
                  </h3>
                  <p className="text-[11px] text-[var(--uf-text-muted)]">
                    {notes.syncedAtIso
                      ? `Last synced ${new Date(notes.syncedAtIso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
                      : 'Not synced from a live run yet — enter notes or sync after running video inference.'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSyncFromCurrentRun}
                    className={BUTTON_PRIMARY}
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{savedFlag ? 'Synced' : 'Sync Current Run'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleResetNotes}
                    className={BUTTON_SECONDARY}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </button>
                </div>
              </div>

              <div className="space-y-2.5">
                <label className="block space-y-1">
                  <span className="font-medium text-[var(--uf-text-primary)]">Observed Counts</span>
                  <textarea
                    rows={2}
                    value={notes.observedCounts}
                    onChange={(e) =>
                      setNotes((prev) => ({ ...prev, observedCounts: e.target.value }))
                    }
                    placeholder="Click Sync Current Run after video detection, or record verified observations..."
                    className="w-full rounded-md border border-[var(--uf-border)] bg-[var(--uf-input-bg)] px-2.5 py-1.5 text-xs text-[var(--uf-text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--uf-primary-hover)]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="font-medium text-[var(--uf-text-primary)]">
                    Confidence Threshold &amp; Profile Behavior
                  </span>
                  <textarea
                    rows={2}
                    value={notes.confidenceNotes}
                    onChange={(e) =>
                      setNotes((prev) => ({ ...prev, confidenceNotes: e.target.value }))
                    }
                    placeholder={`Active profile: ${activeProfileId} · threshold ${confidenceThreshold.toFixed(2)} (raw confidence, not accuracy %)`}
                    className="w-full rounded-md border border-[var(--uf-border)] bg-[var(--uf-input-bg)] px-2.5 py-1.5 text-xs text-[var(--uf-text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--uf-primary-hover)]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="font-medium text-[var(--uf-text-primary)]">
                    Road-Condition &amp; Corridor Notes
                  </span>
                  <textarea
                    rows={2}
                    value={notes.roadNotes}
                    onChange={(e) =>
                      setNotes((prev) => ({ ...prev, roadNotes: e.target.value }))
                    }
                    className="w-full rounded-md border border-[var(--uf-border)] bg-[var(--uf-input-bg)] px-2.5 py-1.5 text-xs text-[var(--uf-text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--uf-primary-hover)]"
                  />
                </label>
              </div>
            </div>

            <div className="rounded-lg border border-[var(--uf-border)] bg-[var(--uf-card)] p-4 space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-[var(--uf-primary)]">
                  Key Features to Explain
                </h3>
                <p className="text-[11px] text-[var(--uf-text-muted)]">
                  Plain-language talking points for reviewers — safe mode remains enforced.
                </p>
              </div>

              <ul className="space-y-2 text-[var(--uf-text-secondary)]">
                {MP_NAGAR_BRIEFING.judgeTalkingPoints.map((pt, idx) => (
                  <li key={idx} className="flex items-start gap-2 leading-relaxed">
                    <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--uf-primary)] text-[10px] font-semibold text-white">
                      {idx + 1}
                    </span>
                    <span>{pt}</span>
                  </li>
                ))}
              </ul>

              <div className="rounded-md border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] px-3 py-2 text-[11px] text-[var(--uf-text-secondary)] space-y-1">
                <div className="font-semibold text-[var(--uf-primary)]">Active Session Status</div>
                <div className="font-mono tabular-nums text-[10.5px]">
                  Profile: {activeProfileId} · Threshold: {confidenceThreshold.toFixed(2)} · Model:{' '}
                  {modelReady ? 'Loaded' : 'Not loaded'} · Calibration:{' '}
                  {calibrated ? 'Calibrated' : 'Uncalibrated'}
                </div>
                <div className="text-[10.5px] text-[var(--uf-text-muted)]">
                  If browser decoding pauses with MEDIA_ERR_DECODE, use Reload Video or Switch to Smooth Video directly on the notice banner above the video stage.
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
