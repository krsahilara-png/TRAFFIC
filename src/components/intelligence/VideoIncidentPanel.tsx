import { AlertTriangle, CheckCircle2, ShieldAlert, XCircle } from 'lucide-react';
import {
  BUTTON_GHOST,
  BUTTON_SECONDARY,
  EmptyState,
  NoticeBanner,
  ProvenanceChip,
  SectionCard,
  StatusBadge,
} from '../ui/ControlRoomPrimitives.tsx';
import {
  CV_INCIDENT_DISCLAIMER,
  type VideoIncidentAlert,
} from '../../intelligence/incidentDetector.ts';

interface VideoIncidentPanelProps {
  alerts: VideoIncidentAlert[];
  onAcknowledge: (id: string) => void;
  onDismiss: (id: string) => void;
  onEscalate?: (alert: VideoIncidentAlert) => void;
  canEscalate: boolean;
}

export function VideoIncidentPanel({
  alerts,
  onAcknowledge,
  onDismiss,
  onEscalate,
  canEscalate,
}: VideoIncidentPanelProps) {
  const openCount = alerts.filter((a) => a.status === 'open').length;

  return (
    <SectionCard
      title={
        <span className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-[var(--uf-warning-fg)]" />
          <span>AI Video Anomaly Alerts ({openCount} open)</span>
        </span>
      }
      subtitle="Monitors YOLOv8n tracked vehicle counts and line crossings for unusual buildup or potential blockage patterns."
      right={<ProvenanceChip kind="CAMERA" labelOverride="CV Heuristic" />}
    >
      <NoticeBanner tone="warning">{CV_INCIDENT_DISCLAIMER}</NoticeBanner>

      {alerts.length === 0 ? (
        <EmptyState
          title="No video-derived anomaly alerts detected"
          description="Upload and process a traffic video using YOLOv8n ONNX above. Alerts trigger automatically if sharp buildup spikes, persistent low-flow blockage patterns, or slow inference are observed."
        />
      ) : (
        <div className="space-y-2.5 text-xs">
          {alerts.map((alert) => (
            <div
              key={alert.id}
              className={`rounded-xl border p-3.5 space-y-2 ${
                alert.status === 'open' && alert.severity === 'high'
                  ? 'bg-[#EF4444]/8 border-[#EF4444]/40'
                  : 'bg-[var(--uf-bg)] border-[var(--uf-border)]'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <AlertTriangle
                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                      alert.severity === 'high' ? 'text-[var(--uf-error-fg)]' : 'text-[var(--uf-warning-fg)]'
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="font-semibold text-[var(--uf-text-primary)]">
                      {alert.title}
                    </div>
                    <div className="text-[11px] font-mono text-[var(--uf-text-secondary)]">
                      {alert.intersectionName} ({alert.approachDirection}) · {alert.cameraId} ·{' '}
                      {new Date(alert.detectedAtIso).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}{' '}
                      · Conf {alert.confidencePct}%
                    </div>
                  </div>
                </div>
                <StatusBadge
                  tone={
                    alert.status === 'acknowledged' || alert.status === 'escalated'
                      ? 'good'
                      : alert.status === 'dismissed'
                        ? 'neutral'
                        : alert.severity === 'high'
                          ? 'critical'
                          : 'warning'
                  }
                >
                  {alert.status}
                </StatusBadge>
              </div>

              <p className="text-[11px] text-[var(--uf-text-secondary)] leading-relaxed">
                {alert.description}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[10px] font-mono text-[var(--uf-text-muted)] pt-1 border-t border-[var(--uf-border)]/50">
                <div>
                  <span className="text-[var(--uf-text-secondary)]">Evidence: </span>
                  {alert.evidence}
                </div>
                <div>
                  <span className="text-[var(--uf-text-secondary)]">Recommended action: </span>
                  {alert.recommendedAction}
                </div>
              </div>

              {alert.status === 'open' && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onAcknowledge(alert.id)}
                    className={BUTTON_SECONDARY}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 text-[var(--uf-good-fg)]" />
                    <span>Acknowledge</span>
                  </button>
                  {canEscalate && onEscalate && (
                    <button
                      type="button"
                      onClick={() => onEscalate(alert)}
                      className={BUTTON_SECONDARY}
                    >
                      <ShieldAlert className="w-3.5 h-3.5 text-[var(--uf-accent-bright)]" />
                      <span>Escalate to Incident Log</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onDismiss(alert.id)}
                    className={BUTTON_GHOST}
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>Dismiss</span>
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  );
}
