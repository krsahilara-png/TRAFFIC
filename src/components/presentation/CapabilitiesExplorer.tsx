import { ArrowRight } from 'lucide-react';
import { StatusBadge } from '../ui/ControlRoomPrimitives.tsx';
import type { NavSectionId } from '../../types/traffic.ts';

export type CapabilityStatus = 'Implemented' | 'Partial / Exp.' | 'Test Mode' | 'Planned';

interface CapabilityItem {
  name: string;
  description: string;
  status: CapabilityStatus;
  section?: NavSectionId;
}

interface CapabilityGroup {
  letter: string;
  title: string;
  subtitle: string;
  items: CapabilityItem[];
}

const CAPABILITY_GROUPS: CapabilityGroup[] = [
  {
    letter: 'A',
    title: 'Traffic Intelligence',
    subtitle: 'Monitor citywide flow, junctions, congestion, and short-horizon trends.',
    items: [
      {
        name: 'Live traffic network monitoring',
        description: 'View speed, waiting times, and busy junctions across the Bhopal network.',
        status: 'Implemented',
        section: 'overview',
      },
      {
        name: 'Bhopal junction monitoring',
        description: 'Inspect waiting queues, approaching vehicles, and signal timing per junction.',
        status: 'Implemented',
        section: 'intersections',
      },
      {
        name: 'Road congestion intelligence',
        description: 'Standardized Smooth, Moderate, Heavy, Severe, and Closed road status.',
        status: 'Implemented',
        section: 'network_intel',
      },
      {
        name: 'Directional traffic analysis',
        description: 'Break down vehicle movement across North, South, East, and West approaches.',
        status: 'Implemented',
        section: 'intersections',
      },
      {
        name: 'Traffic forecasting',
        description: 'Short-horizon simulated forecasts clearly separated from real observations.',
        status: 'Partial / Exp.',
        section: 'network_intel',
      },
    ],
  },
  {
    letter: 'B',
    title: 'Computer Vision',
    subtitle: 'Browser-side video analysis with strict privacy and honest calibration rules.',
    items: [
      {
        name: 'YOLO vehicle detection',
        description: 'In-browser YOLOv8n ONNX detection including the custom bhopal_5class profile.',
        status: 'Implemented',
        section: 'cameras',
      },
      {
        name: 'Anonymous vehicle tracking',
        description: 'Assigns temporary tracking IDs across frames without storing identities or plates.',
        status: 'Implemented',
        section: 'cameras',
      },
      {
        name: 'Directional line crossing',
        description: 'Counts each tracked vehicle once as it crosses configured approach lines.',
        status: 'Implemented',
        section: 'cameras',
      },
      {
        name: 'Vehicle classification',
        description: 'Groups road classes (autos/e-rickshaws grouped under car in bhopal_5class).',
        status: 'Implemented',
        section: 'cameras',
      },
      {
        name: 'Queue estimation',
        description: 'Estimates slow or stopped vehicles inside the frame; notes occlusion limits.',
        status: 'Partial / Exp.',
        section: 'cameras',
      },
      {
        name: 'Calibration-gated speed estimation',
        description: 'Reports speed and queue metres only when a ground reference is calibrated.',
        status: 'Partial / Exp.',
        section: 'cameras',
      },
    ],
  },
  {
    letter: 'C',
    title: 'Smart Signal Intelligence',
    subtitle: 'Safety-bounded advisory signal control with no physical roadside actuation.',
    items: [
      {
        name: 'Fixed-Time mode',
        description: 'Baseline fixed green split schedule for predictable comparison.',
        status: 'Implemented',
        section: 'signals',
      },
      {
        name: 'Adaptive Queue mode',
        description: 'Adjusts simulated green timing based on approach queues within safe bounds.',
        status: 'Implemented',
        section: 'signals',
      },
      {
        name: 'Coordinated Green Wave',
        description: 'Corridor progression offsets aligned across connected junctions.',
        status: 'Implemented',
        section: 'coordination',
      },
      {
        name: 'Experimental DRL mode',
        description: 'Research policy sandbox kept strictly isolated in simulation.',
        status: 'Test Mode',
        section: 'simulation',
      },
      {
        name: 'Emergency priority',
        description: 'Suspends normal splits for active simulated emergency corridor clearance.',
        status: 'Implemented',
        section: 'emergency',
      },
      {
        name: 'Spillback protection',
        description: 'SAFETY_BLOCK caps green duration when downstream occupancy reaches 80%+.',
        status: 'Implemented',
        section: 'signals',
      },
      {
        name: 'Shadow Mode recommendations',
        description: 'Advisory-only timing recommendations — physical signal hardware is locked.',
        status: 'Implemented',
        section: 'signals',
      },
    ],
  },
  {
    letter: 'D',
    title: 'Smart City Operations',
    subtitle: 'Evaluate scenarios, coordinate corridors, and track system reliability.',
    items: [
      {
        name: 'Digital Twin',
        description: 'Test demand scenarios in a safe virtual copy before operational review.',
        status: 'Implemented',
        section: 'digital_twin',
      },
      {
        name: 'Corridor monitoring',
        description: 'Review coordinated arterial timing plans and diversions across Bhopal.',
        status: 'Implemented',
        section: 'coordination',
      },
      {
        name: 'Network analytics',
        description: 'Review delay, queue trends, and comparative fixed-vs-adaptive reports.',
        status: 'Implemented',
        section: 'analytics',
      },
      {
        name: 'Operations and reliability',
        description: 'Monitor service health, WebSocket freshness, and fallback readiness.',
        status: 'Implemented',
        section: 'operations',
      },
      {
        name: 'Pilot governance',
        description: 'Track municipal pilot readiness, checklists, and hardware safety sign-off.',
        status: 'Partial / Exp.',
        section: 'pilot_ops',
      },
      {
        name: 'Data quality monitoring',
        description: 'Checks coordinates, timestamps, stale feeds, and provenance separation.',
        status: 'Implemented',
        section: 'operations',
      },
    ],
  },
];

function statusTone(status: CapabilityStatus): 'good' | 'warning' | 'neutral' {
  if (status === 'Implemented') return 'good';
  if (status === 'Partial / Exp.' || status === 'Test Mode') return 'warning';
  return 'neutral';
}

interface CapabilitiesExplorerProps {
  onOpenSection: (section: NavSectionId) => void;
}

export function CapabilitiesExplorer({ onOpenSection }: CapabilitiesExplorerProps) {
  return (
    <section aria-label="Explore UrbanFlow Capabilities" className="space-y-6">
      <div className="space-y-1">
        <h2 className="text-xl font-semibold text-[var(--uf-primary)]">
          Explore UrbanFlow Capabilities
        </h2>
        <p className="text-sm text-[var(--uf-text-secondary)]">
          A plain-language directory of what is built today, what is experimental, and where to open each page. Live municipal CCTV and physical signal actuation are not connected.
        </p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {CAPABILITY_GROUPS.map((group) => (
          <div
            key={group.letter}
            className="rounded-xl border border-[var(--uf-border)] bg-[var(--uf-card)] p-5 space-y-4 shadow-[var(--uf-shadow-card)]"
          >
            <div className="flex items-start gap-3">
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--uf-primary)] text-sm font-semibold text-white">
                {group.letter}
              </span>
              <div>
                <h3 className="text-base font-semibold text-[var(--uf-primary)]">{group.title}</h3>
                <p className="text-xs text-[var(--uf-text-secondary)]">{group.subtitle}</p>
              </div>
            </div>

            <div className="divide-y divide-[var(--uf-border)]/70">
              {group.items.map((item) => (
                <div
                  key={item.name}
                  className="py-2.5 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-[var(--uf-primary)]">
                        {item.name}
                      </span>
                      <StatusBadge tone={statusTone(item.status)}>{item.status}</StatusBadge>
                    </div>
                    <p className="text-xs text-[var(--uf-text-secondary)] leading-snug">
                      {item.description}
                    </p>
                  </div>

                  {item.section && (
                    <button
                      type="button"
                      onClick={() => onOpenSection(item.section!)}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--uf-border)] bg-[var(--uf-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--uf-primary)] hover:bg-[var(--uf-bg-secondary)] transition-colors shrink-0 whitespace-nowrap"
                    >
                      <span>Open</span>
                      <ArrowRight className="w-3 h-3" aria-hidden="true" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
