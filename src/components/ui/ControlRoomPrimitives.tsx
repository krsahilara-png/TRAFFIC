import { useEffect, type CSSProperties, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, RefreshCw, X } from 'lucide-react';

export const CHART_THEME = {
  gridStroke: 'rgba(148, 163, 184, 0.14)',
  axisStroke: '#64748B',
  axisTick: { fill: '#94A3B8', fontSize: 11 },
  tooltipStyle: {
    backgroundColor: '#0F172A',
    border: '1px solid #22304D',
    borderRadius: '8px',
    fontSize: '12px',
    color: '#E6EDF7',
    boxShadow: '0 10px 25px rgba(0, 0, 0, 0.45)',
  } satisfies CSSProperties,
  colors: {
    cyan: '#22D3EE',
    blue: '#3B82F6',
    green: '#22C55E',
    amber: '#F59E0B',
    yellow: '#EAB308',
    orange: '#F97316',
    red: '#EF4444',
    muted: '#64748B',
  },
} as const;

export type ProvenanceChipKind =
  | 'SIMULATED'
  | 'CAMERA'
  | 'MANUAL'
  | 'SHADOW'
  | 'OSM'
  | 'TELEMETRY'
  | 'DB'
  | 'TEST_FIXTURE';

const PROVENANCE_STYLES: Record<ProvenanceChipKind, { label: string; cls: string }> = {
  SIMULATED: {
    label: 'Simulated',
    cls: 'border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#F59E0B]',
  },
  CAMERA: {
    label: 'Camera CV',
    cls: 'border-[#22D3EE]/35 bg-[#22D3EE]/10 text-[#22D3EE]',
  },
  MANUAL: {
    label: 'Manual',
    cls: 'border-[#3B82F6]/35 bg-[#3B82F6]/10 text-[#60A5FA]',
  },
  SHADOW: {
    label: 'Shadow Mode',
    cls: 'border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#F59E0B]',
  },
  OSM: {
    label: 'OSM Basemap',
    cls: 'border-[#22C55E]/35 bg-[#22C55E]/10 text-[#4ADE80]',
  },
  TELEMETRY: {
    label: 'Stream',
    cls: 'border-[#3B82F6]/35 bg-[#3B82F6]/10 text-[#60A5FA]',
  },
  DB: {
    label: 'Cloud SQL',
    cls: 'border-[#22C55E]/35 bg-[#22C55E]/10 text-[#4ADE80]',
  },
  TEST_FIXTURE: {
    label: 'Test Fixture — Not Operational',
    cls: 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#F59E0B]',
  },
};

export function ProvenanceChip({
  kind,
  labelOverride,
  className = '',
}: {
  kind: ProvenanceChipKind;
  labelOverride?: string;
  className?: string;
}) {
  const meta = PROVENANCE_STYLES[kind];
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-md border font-mono text-[10px] font-semibold tracking-wide uppercase whitespace-nowrap ${meta.cls} ${className}`}
    >
      {labelOverride ?? meta.label}
    </span>
  );
}

export type StatusTone = 'good' | 'warning' | 'critical' | 'info' | 'neutral';

const STATUS_BADGE_CLS: Record<StatusTone, string> = {
  good: 'border-[#22C55E]/35 bg-[#22C55E]/10 text-[#4ADE80]',
  warning: 'border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#FBBF24]',
  critical: 'border-[#EF4444]/40 bg-[#EF4444]/12 text-[#FCA5A5]',
  info: 'border-[#3B82F6]/35 bg-[#3B82F6]/10 text-[#93C5FD]',
  neutral: 'border-[#22304D] bg-[#16213A]/70 text-[#94A3B8]',
};

export function StatusBadge({
  tone = 'neutral',
  children,
  className = '',
}: {
  tone?: StatusTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-medium whitespace-nowrap ${STATUS_BADGE_CLS[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function PageHeader({
  title,
  description,
  badges,
  actions,
  meta,
}: {
  title: string;
  description: string;
  badges?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <header className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-[var(--uf-border)] pb-4">
      <div className="space-y-1.5 min-w-0">
        {meta && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--uf-text-secondary)]">
            {meta}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-[22px] leading-tight font-semibold tracking-tight text-[var(--uf-text-primary)] text-balance">
            {title}
          </h2>
          {badges}
        </div>
        <p className="text-[13px] text-[var(--uf-text-secondary)] max-w-3xl leading-relaxed">
          {description}
        </p>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </header>
  );
}

export function SectionCard({
  title,
  subtitle,
  right,
  children,
  className = '',
  noPadding = false,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  noPadding?: boolean;
}) {
  return (
    <section
      className={`rounded-xl bg-[var(--uf-card)] border border-[var(--uf-border)] ${
        noPadding ? 'overflow-hidden' : 'p-4 sm:p-5 space-y-4'
      } min-w-0 ${className}`}
    >
      {(title || subtitle || right) && (
        <div
          className={`flex flex-wrap items-start justify-between gap-3 ${
            noPadding ? 'px-4 sm:px-5 pt-4 sm:pt-5 pb-3 border-b border-[var(--uf-border)]' : ''
          }`}
        >
          <div className="min-w-0">
            {title && (
              <h3 className="text-[15px] font-semibold text-[var(--uf-text-primary)] leading-snug">
                {title}
              </h3>
            )}
            {subtitle && (
              <div className="text-xs text-[var(--uf-text-secondary)] mt-0.5 leading-snug">
                {subtitle}
              </div>
            )}
          </div>
          {right && <div className="flex flex-wrap items-center gap-2 shrink-0">{right}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export type KpiTone = 'default' | 'accent' | 'good' | 'warning' | 'critical' | 'info';

const KPI_TONE_CLASSES: Record<KpiTone, string> = {
  default: 'text-[#E6EDF7]',
  accent: 'text-[#22D3EE]',
  good: 'text-[#22C55E]',
  warning: 'text-[#F59E0B]',
  critical: 'text-[#EF4444]',
  info: 'text-[#3B82F6]',
};

export function KpiCard({
  label,
  value,
  unit,
  subtext,
  footer,
  icon,
  tone = 'default',
  className = '',
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  subtext?: ReactNode;
  footer?: ReactNode;
  icon?: ReactNode;
  tone?: KpiTone;
  className?: string;
}) {
  return (
    <div
      className={`rounded-xl bg-[var(--uf-card)] border border-[var(--uf-border)] p-4 flex flex-col justify-between min-w-0 ${className}`}
    >
      <div className="flex items-center justify-between gap-2 text-xs text-[var(--uf-text-secondary)]">
        <span className="truncate font-medium">{label}</span>
        {icon && <span className="shrink-0 text-[var(--uf-text-muted)]">{icon}</span>}
      </div>
      <div className="mt-2 flex items-baseline gap-1.5 min-w-0">
        <span
          className={`text-2xl font-semibold font-mono tabular-nums tracking-tight leading-none ${KPI_TONE_CLASSES[tone]}`}
        >
          {value}
        </span>
        {unit && (
          <span className="text-xs font-mono text-[var(--uf-text-muted)]">{unit}</span>
        )}
      </div>
      {(subtext || footer) && (
        <div
          title={typeof subtext === 'string' ? subtext : undefined}
          className="mt-2 text-[11px] font-mono text-[var(--uf-text-muted)] truncate"
        >
          {subtext ?? footer}
        </div>
      )}
    </div>
  );
}

export function DataTableContainer({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`overflow-x-auto rounded-lg border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)]/50 ${className}`}
    >
      {children}
    </div>
  );
}

export const TABLE_HEAD_CLS =
  'border-b border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] text-[11px] font-medium uppercase tracking-wider text-[var(--uf-text-secondary)]';
export const TABLE_TH_CLS = 'px-3.5 py-2.5 text-left whitespace-nowrap';
export const TABLE_TR_CLS =
  'border-b border-[var(--uf-border)]/70 last:border-b-0 hover:bg-[var(--uf-raised)]/45 transition-colors duration-150';
export const TABLE_TD_CLS = 'px-3.5 py-2.5 text-xs text-[var(--uf-text-primary)]';

export interface SegmentedTabItem<T extends string = string> {
  id: T;
  label: string;
  icon?: ReactNode;
}

export function SegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel = 'View tabs',
  className = '',
}: {
  items: ReadonlyArray<SegmentedTabItem<T>>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] ${className}`}
    >
      {items.map((tab) => {
        const active = value === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className={`inline-flex items-center gap-1.5 min-h-[32px] px-3 py-1.5 rounded-md text-xs transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE] ${
              active
                ? 'bg-[#22D3EE] text-[#0B1220] font-semibold'
                : 'text-[#94A3B8] hover:text-[#E6EDF7] hover:bg-[#16213A]/70 font-medium'
            }`}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function NoticeBanner({
  tone = 'info',
  children,
  className = '',
}: {
  tone?: 'info' | 'success' | 'warning' | 'error';
  children: ReactNode;
  className?: string;
}) {
  const styles =
    tone === 'error'
      ? 'border-[#EF4444]/40 bg-[#EF4444]/12 text-[#FCA5A5]'
      : tone === 'success'
        ? 'border-[#22C55E]/35 bg-[#22C55E]/12 text-[#4ADE80]'
        : tone === 'warning'
          ? 'border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#FBBF24]'
          : 'border-[#3B82F6]/35 bg-[#3B82F6]/10 text-[#93C5FD]';

  const Icon =
    tone === 'success' ? CheckCircle2 : tone === 'info' ? Info : AlertTriangle;

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`rounded-lg border px-3.5 py-2.5 text-xs flex items-start gap-2.5 ${styles} ${className}`}
    >
      <Icon className="w-4 h-4 shrink-0 mt-0.5" />
      <div className="min-w-0 flex-1 leading-relaxed">{children}</div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'destructive',
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'destructive' | 'primary';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="uf-confirm-dialog-title"
      className="fixed inset-0 z-[1250] flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-black/75 backdrop-blur-xs"
        onClick={() => {
          if (!busy) onCancel();
        }}
        aria-hidden="true"
      />
      <div className="relative z-10 w-full max-w-md rounded-xl bg-[var(--uf-card)] border border-[var(--uf-border)] shadow-2xl p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle
              className={`w-5 h-5 shrink-0 mt-0.5 ${
                tone === 'destructive' ? 'text-[#EF4444]' : 'text-[#22D3EE]'
              }`}
            />
            <div className="min-w-0">
              <h3
                id="uf-confirm-dialog-title"
                className="text-sm font-semibold text-[var(--uf-text-primary)]"
              >
                {title}
              </h3>
              <div className="mt-1 text-xs text-[var(--uf-text-secondary)] leading-relaxed">
                {description}
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close confirmation dialog"
            className="p-1 rounded-md text-[#64748B] hover:text-[#E6EDF7] hover:bg-[#16213A]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--uf-border)]">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className={BUTTON_SECONDARY}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={tone === 'destructive' ? BUTTON_DESTRUCTIVE : BUTTON_PRIMARY}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function SkeletonBlock({ className = 'h-24 w-full' }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`rounded-lg bg-[#16213A]/70 border border-[#22304D]/60 animate-pulse ${className}`}
    />
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-dashed border-[var(--uf-border)] bg-[var(--uf-bg)]/60 px-6 py-8 text-center space-y-2">
      <div className="text-sm font-medium text-[var(--uf-text-primary)]">{title}</div>
      <p className="text-xs text-[var(--uf-text-secondary)] max-w-md mx-auto leading-relaxed">
        {description}
      </p>
      {action && <div className="pt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({
  title = 'Unable to load data',
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="rounded-xl border border-[#EF4444]/40 bg-[var(--uf-card)] p-4 flex flex-wrap items-center justify-between gap-3 text-xs"
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
        <div className="min-w-0">
          <div className="font-semibold text-[var(--uf-text-primary)]">{title}</div>
          <div className="text-[var(--uf-text-secondary)] mt-0.5 break-words">{message}</div>
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className={BUTTON_SECONDARY}
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Retry</span>
        </button>
      )}
    </div>
  );
}

export const BUTTON_PRIMARY =
  'inline-flex items-center justify-center gap-1.5 min-h-[36px] px-4 py-1.5 rounded-lg bg-[#22D3EE] hover:bg-[#06B6D4] text-[#0B1220] text-xs font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]';

export const BUTTON_SECONDARY =
  'inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-lg border border-[#22304D] bg-[#16213A] hover:bg-[#1E293B] text-[#E6EDF7] text-xs font-medium transition-colors duration-150 whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]';

export const BUTTON_GHOST =
  'inline-flex items-center justify-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded-lg text-[#94A3B8] hover:text-[#E6EDF7] hover:bg-[#16213A] text-xs font-medium transition-colors duration-150 whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]';

export const BUTTON_DESTRUCTIVE =
  'inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-lg border border-[#EF4444]/50 bg-[#EF4444]/15 hover:bg-[#EF4444]/25 text-[#FCA5A5] text-xs font-medium transition-colors duration-150 whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EF4444]';

export const INPUT_CLS =
  'w-full min-h-[36px] rounded-lg bg-[#0B1220] border border-[#22304D] px-3 py-1.5 text-xs text-[#E6EDF7] placeholder:text-[#64748B] focus:outline-none focus:border-[#22D3EE] focus-visible:ring-2 focus-visible:ring-[#22D3EE]/50 transition-colors duration-150';

export const SELECT_CLS =
  'w-full min-h-[36px] rounded-lg bg-[#0B1220] border border-[#22304D] px-3 py-1.5 text-xs text-[#E6EDF7] focus:outline-none focus:border-[#22D3EE] focus-visible:ring-2 focus-visible:ring-[#22D3EE]/50 transition-colors duration-150';
