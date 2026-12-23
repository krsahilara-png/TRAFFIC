import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Info, RefreshCw, X } from 'lucide-react';

export const CHART_THEME = {
  gridStroke: 'var(--uf-chart-grid)',
  axisStroke: 'var(--uf-chart-axis)',
  axisTick: { fill: 'var(--uf-chart-tick)', fontSize: 11 },
  tooltipStyle: {
    backgroundColor: 'var(--uf-tooltip-bg)',
    border: '1px solid var(--uf-tooltip-border)',
    borderRadius: '8px',
    fontSize: '12px',
    color: 'var(--uf-tooltip-fg)',
    boxShadow: '0 4px 12px rgba(0, 20, 40, 0.12)',
  } satisfies CSSProperties,
  colors: {
    cyan: '#0F766E',
    blue: '#0F2942',
    navy: '#001428',
    green: '#15803D',
    amber: '#974800',
    yellow: '#B45309',
    orange: '#974800',
    red: '#BA1A1A',
    muted: '#74777E',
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
    cls: 'border-[var(--uf-warning-border)] bg-[var(--uf-warning-bg)] text-[var(--uf-warning-fg)]',
  },
  CAMERA: {
    label: 'Camera CV',
    cls: 'border-[var(--uf-info-border)] bg-[var(--uf-secondary-container)] text-[var(--uf-on-secondary-container)]',
  },
  MANUAL: {
    label: 'Manual',
    cls: 'border-[var(--uf-info-border)] bg-[var(--uf-info-bg)] text-[var(--uf-info-fg)]',
  },
  SHADOW: {
    label: 'Shadow Mode',
    cls: 'border-[var(--uf-warning-border)] bg-[var(--uf-warning-bg)] text-[var(--uf-warning-fg)]',
  },
  OSM: {
    label: 'OSM Basemap',
    cls: 'border-[var(--uf-good-border)] bg-[var(--uf-good-bg)] text-[var(--uf-good-fg)]',
  },
  TELEMETRY: {
    label: 'Stream',
    cls: 'border-[var(--uf-info-border)] bg-[var(--uf-info-bg)] text-[var(--uf-info-fg)]',
  },
  DB: {
    label: 'Cloud SQL',
    cls: 'border-[var(--uf-good-border)] bg-[var(--uf-good-bg)] text-[var(--uf-good-fg)]',
  },
  TEST_FIXTURE: {
    label: 'Test Fixture — Not Operational',
    cls: 'border-[var(--uf-warning-border)] bg-[var(--uf-warning-bg)] text-[var(--uf-warning-fg)]',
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
      className={`inline-flex items-center px-2 py-0.5 rounded-md border font-mono text-[11px] font-medium tracking-wide uppercase whitespace-nowrap ${meta.cls} ${className}`}
    >
      {labelOverride ?? meta.label}
    </span>
  );
}

export type StatusTone = 'good' | 'warning' | 'critical' | 'info' | 'neutral';

const STATUS_BADGE_CLS: Record<StatusTone, string> = {
  good: 'border-[var(--uf-good-border)] bg-[var(--uf-good-bg)] text-[var(--uf-good-fg)]',
  warning: 'border-[var(--uf-warning-border)] bg-[var(--uf-warning-bg)] text-[var(--uf-warning-fg)]',
  critical: 'border-[var(--uf-error-border)] bg-[var(--uf-error-bg)] text-[var(--uf-error-fg)]',
  info: 'border-[var(--uf-info-border)] bg-[var(--uf-info-bg)] text-[var(--uf-info-fg)]',
  neutral: 'border-[var(--uf-neutral-border)] bg-[var(--uf-neutral-bg)] text-[var(--uf-neutral-fg)]',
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
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-semibold whitespace-nowrap ${STATUS_BADGE_CLS[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export type DataSourceKind = 'verified_real' | 'simulation' | 'unavailable';

const DATA_SOURCE_META: Record<DataSourceKind, { label: string; cls: string; dotCls: string }> = {
  verified_real: {
    label: 'Verified Real',
    cls: 'text-[var(--uf-good-fg)]',
    dotCls: 'bg-[var(--uf-good)]',
  },
  simulation: {
    label: 'Simulation',
    cls: 'text-[var(--uf-warning-fg)]',
    dotCls: 'bg-[var(--uf-secondary)]',
  },
  unavailable: {
    label: 'Unavailable',
    cls: 'text-[var(--uf-text-muted)]',
    dotCls: 'bg-[var(--uf-border-strong)]',
  },
};

export function DataSourceBadge({
  source,
  labelOverride,
  className = '',
}: {
  source: DataSourceKind;
  labelOverride?: string;
  className?: string;
}) {
  const meta = DATA_SOURCE_META[source];
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-[11px] font-medium whitespace-nowrap ${meta.cls} ${className}`}
    >
      <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full shrink-0 ${meta.dotCls}`} />
      <span>{labelOverride ?? meta.label}</span>
    </span>
  );
}

const STATUS_DOT_CLS: Record<StatusTone, string> = {
  good: 'bg-[var(--uf-good)]',
  warning: 'bg-[var(--uf-warning)]',
  critical: 'bg-[var(--uf-critical)]',
  info: 'bg-[var(--uf-info)]',
  neutral: 'bg-[var(--uf-border-strong)]',
};

const STATUS_TEXT_CLS: Record<StatusTone, string> = {
  good: 'text-[var(--uf-good-fg)]',
  warning: 'text-[var(--uf-warning-fg)]',
  critical: 'text-[var(--uf-error-fg)]',
  info: 'text-[var(--uf-info-fg)]',
  neutral: 'text-[var(--uf-text-secondary)]',
};

export function StatusIndicator({
  tone = 'neutral',
  label,
  className = '',
}: {
  tone?: StatusTone;
  label: string;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-[12px] font-semibold whitespace-nowrap ${STATUS_TEXT_CLS[tone]} ${className}`}
    >
      <span aria-hidden="true" className={`w-2 h-2 rounded-full shrink-0 ${STATUS_DOT_CLS[tone]}`} />
      <span>{label}</span>
    </span>
  );
}

export function SectionHeader({
  title,
  subtitle,
  actions,
  className = '',
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex flex-wrap items-start justify-between gap-3 ${className}`}>
      <div className="min-w-0">
        <h3 className="font-headline text-[16px] font-semibold text-[var(--uf-text-primary)] leading-snug">
          {title}
        </h3>
        {subtitle && (
          <div className="text-[13px] text-[var(--uf-text-secondary)] mt-0.5 leading-snug">
            {subtitle}
          </div>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

export function FilterBar({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`flex flex-wrap items-center gap-2 rounded-md border border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] px-3 py-2 text-xs ${className}`}
    >
      {children}
    </div>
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
          <h2 className="font-headline text-[24px] leading-[32px] font-bold tracking-[-0.2px] text-[var(--uf-text-primary)] text-balance">
            {title}
          </h2>
          {badges}
        </div>
        <p className="text-[14px] text-[var(--uf-text-secondary)] max-w-3xl leading-[21px]">
          {description}
        </p>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </header>
  );
}

export function OperatorSummaryBar({
  happening,
  where,
  nextStep,
  tone = 'neutral',
  className = '',
}: {
  happening: ReactNode;
  where: ReactNode;
  nextStep: ReactNode;
  tone?: 'neutral' | 'good' | 'warning' | 'critical';
  className?: string;
}) {
  const accentBorder =
    tone === 'critical'
      ? 'border-l-[var(--uf-critical)]'
      : tone === 'warning'
        ? 'border-l-[var(--uf-warning)]'
        : tone === 'good'
          ? 'border-l-[var(--uf-good)]'
          : 'border-l-[var(--uf-primary)]';

  return (
    <div
      className={`rounded-md border border-[var(--uf-border)] border-l-4 ${accentBorder} bg-[var(--uf-card)] px-4 py-3 grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-4 ${className}`}
    >
      <div className="min-w-0">
        <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--uf-text-muted)]">
          What is happening
        </div>
        <div className="text-[13px] font-medium text-[var(--uf-text-primary)] mt-0.5 leading-snug">
          {happening}
        </div>
      </div>
      <div className="min-w-0 md:border-l md:border-[var(--uf-border)]/70 md:pl-4">
        <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--uf-text-muted)]">
          Where to look
        </div>
        <div className="text-[13px] font-medium text-[var(--uf-text-primary)] mt-0.5 leading-snug">
          {where}
        </div>
      </div>
      <div className="min-w-0 md:border-l md:border-[var(--uf-border)]/70 md:pl-4">
        <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--uf-text-muted)]">
          What to do next
        </div>
        <div className="text-[13px] font-medium text-[var(--uf-text-primary)] mt-0.5 leading-snug">
          {nextStep}
        </div>
      </div>
    </div>
  );
}

export function CollapsibleDetails({
  title = 'Advanced Technical Details',
  subtitle,
  defaultOpen = false,
  children,
  className = '',
}: {
  title?: string;
  subtitle?: string;
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section
      className={`rounded-md border border-[var(--uf-border)] bg-[var(--uf-card)] overflow-hidden min-w-0 ${className}`}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[var(--uf-raised)]/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)]"
      >
        <div className="flex items-center gap-2 min-w-0">
          {open ? (
            <ChevronDown className="w-4 h-4 text-[var(--uf-text-secondary)] shrink-0" />
          ) : (
            <ChevronRight className="w-4 h-4 text-[var(--uf-text-secondary)] shrink-0" />
          )}
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-[var(--uf-text-primary)] truncate">
              {title}
            </div>
            {subtitle && (
              <div className="text-[12px] text-[var(--uf-text-secondary)] truncate">{subtitle}</div>
            )}
          </div>
        </div>
        <span className="text-[12px] font-medium text-[var(--uf-text-secondary)] shrink-0">
          {open ? 'Hide' : 'Show'}
        </span>
      </button>
      {open && (
        <div className="border-t border-[var(--uf-border)] p-4 sm:p-5 space-y-4 bg-[var(--uf-bg-secondary)]/40">
          {children}
        </div>
      )}
    </section>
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
      className={`rounded-md bg-[var(--uf-card)] border border-[var(--uf-border)] shadow-[var(--uf-shadow-card)] ${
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
              <h3 className="font-headline text-[16px] font-semibold text-[var(--uf-text-primary)] leading-snug">
                {title}
              </h3>
            )}
            {subtitle && (
              <div className="text-[13px] text-[var(--uf-text-secondary)] mt-0.5 leading-snug">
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
  default: 'text-[var(--uf-text-primary)]',
  accent: 'text-[var(--uf-primary)]',
  good: 'text-[var(--uf-good)]',
  warning: 'text-[var(--uf-warning)]',
  critical: 'text-[var(--uf-critical)]',
  info: 'text-[var(--uf-info)]',
};

export function KpiCard({
  label,
  value,
  unit,
  subtext,
  footer,
  icon,
  tone = 'default',
  dataSource,
  dataSourceLabel,
  className = '',
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  subtext?: ReactNode;
  footer?: ReactNode;
  icon?: ReactNode;
  tone?: KpiTone;
  dataSource?: DataSourceKind;
  dataSourceLabel?: string;
  className?: string;
}) {
  return (
    <div
      className={`rounded-md bg-[var(--uf-card)] border border-[var(--uf-border)] shadow-[var(--uf-shadow-card)] p-4 flex flex-col justify-between gap-2 min-w-0 ${className}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[13px] font-semibold text-[var(--uf-text-secondary)]">
          {label}
        </span>
        {icon && (
          <span className="w-8 h-8 rounded-md bg-[var(--uf-raised)] text-[var(--uf-accent-bright)] flex items-center justify-center shrink-0">
            {icon}
          </span>
        )}
      </div>
      <div className="flex items-baseline gap-1.5 min-w-0">
        <span
          className={`font-headline text-[30px] leading-[36px] font-bold tabular-nums tracking-[-0.4px] ${KPI_TONE_CLASSES[tone]}`}
        >
          {value}
        </span>
        {unit && (
          <span className="text-[13px] font-medium text-[var(--uf-text-secondary)]">{unit}</span>
        )}
      </div>
      {(subtext || footer || dataSource) && (
        <div className="pt-2 border-t border-[var(--uf-border)]/70 flex flex-col gap-1 text-[12px] text-[var(--uf-text-secondary)]">
          {(subtext || footer) && (
            <div title={typeof subtext === 'string' ? subtext : undefined} className="truncate">
              {subtext ?? footer}
            </div>
          )}
          {dataSource && (
            <DataSourceBadge source={dataSource} labelOverride={dataSourceLabel} />
          )}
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
      className={`overflow-x-auto rounded-md border border-[var(--uf-border)] bg-[var(--uf-card)] ${className}`}
    >
      {children}
    </div>
  );
}

export const TABLE_HEAD_CLS =
  'border-b border-[var(--uf-border)] bg-[var(--uf-raised)] text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--uf-text-secondary)]';
export const TABLE_TH_CLS = 'px-3.5 py-2.5 text-left whitespace-nowrap';
export const TABLE_TR_CLS =
  'border-b border-[var(--uf-border)]/70 last:border-b-0 hover:bg-[var(--uf-raised)]/60 transition-colors duration-[120ms]';
export const TABLE_TD_CLS = 'px-3.5 py-2.5 text-[13px] text-[var(--uf-text-primary)]';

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
      className={`inline-flex flex-wrap items-center gap-1 p-1 rounded-md bg-[var(--uf-bg-secondary)] border border-[var(--uf-border)] ${className}`}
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
            className={`inline-flex items-center gap-1.5 min-h-[32px] px-3 py-1.5 rounded text-[12px] transition-colors duration-[120ms] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)] ${
              active
                ? 'bg-[var(--uf-primary)] text-[var(--uf-on-primary)] font-semibold'
                : 'text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)] font-medium'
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
      ? 'border-[var(--uf-error-border)] bg-[var(--uf-error-bg)] text-[var(--uf-error-fg)]'
      : tone === 'success'
        ? 'border-[var(--uf-good-border)] bg-[var(--uf-good-bg)] text-[var(--uf-good-fg)]'
        : tone === 'warning'
          ? 'border-[var(--uf-warning-border)] bg-[var(--uf-warning-bg)] text-[var(--uf-warning-fg)]'
          : 'border-[var(--uf-info-border)] bg-[var(--uf-info-bg)] text-[var(--uf-info-fg)]';

  const Icon =
    tone === 'success' ? CheckCircle2 : tone === 'info' ? Info : AlertTriangle;

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`rounded-md border px-3.5 py-2.5 text-[13px] flex items-start gap-2.5 ${styles} ${className}`}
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
        className="fixed inset-0 bg-[var(--uf-backdrop)]"
        onClick={() => {
          if (!busy) onCancel();
        }}
        aria-hidden="true"
      />
      <div className="relative z-10 w-full max-w-md rounded-lg bg-[var(--uf-card)] border border-[var(--uf-border)] shadow-xl p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle
              className={`w-5 h-5 shrink-0 mt-0.5 ${
                tone === 'destructive' ? 'text-[var(--uf-critical)]' : 'text-[var(--uf-primary)]'
              }`}
            />
            <div className="min-w-0">
              <h3
                id="uf-confirm-dialog-title"
                className="font-headline text-[15px] font-semibold text-[var(--uf-text-primary)]"
              >
                {title}
              </h3>
              <div className="mt-1 text-[13px] text-[var(--uf-text-secondary)] leading-relaxed">
                {description}
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close confirmation dialog"
            className="p-1 rounded-md text-[var(--uf-text-muted)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)]"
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

export const ConfirmationDialog = ConfirmDialog;

export function SkeletonBlock({ className = 'h-24 w-full' }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`rounded-md bg-[var(--uf-skeleton)] border border-[var(--uf-border)]/50 animate-pulse ${className}`}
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
    <div className="rounded-md border border-dashed border-[var(--uf-border)] bg-[var(--uf-bg-secondary)] px-6 py-8 text-center space-y-2">
      <div className="font-headline text-[15px] font-semibold text-[var(--uf-text-primary)]">{title}</div>
      <p className="text-[13px] text-[var(--uf-text-secondary)] max-w-md mx-auto leading-relaxed">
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
      className="rounded-md border border-[var(--uf-error-border)] bg-[var(--uf-card)] p-4 flex flex-wrap items-center justify-between gap-3 text-[13px]"
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <AlertTriangle className="w-4 h-4 text-[var(--uf-critical)] shrink-0 mt-0.5" />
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
  'inline-flex items-center justify-center gap-1.5 min-h-[36px] px-4 py-1.5 rounded bg-[var(--uf-primary)] hover:bg-[var(--uf-primary-hover)] text-[var(--uf-on-primary)] text-[13px] font-semibold transition-colors duration-[120ms] whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)]';

export const BUTTON_SECONDARY =
  'inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded border border-[var(--uf-border)] bg-[var(--uf-card)] hover:bg-[var(--uf-raised)] text-[var(--uf-text-primary)] text-[13px] font-semibold transition-colors duration-[120ms] whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)]';

export const BUTTON_GHOST =
  'inline-flex items-center justify-center gap-1.5 min-h-[34px] px-2.5 py-1.5 rounded text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)] text-[13px] font-medium transition-colors duration-[120ms] whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)]';

export const BUTTON_DESTRUCTIVE =
  'inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded border border-[var(--uf-error-border)] bg-[var(--uf-error-bg)] hover:opacity-90 text-[var(--uf-error-fg)] text-[13px] font-semibold transition-colors duration-[120ms] whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-critical)]';

export const INPUT_CLS =
  'w-full min-h-[36px] rounded-md bg-[var(--uf-input-bg)] border border-[var(--uf-border)] px-3 py-1.5 text-[13px] text-[var(--uf-text-primary)] placeholder:text-[var(--uf-text-muted)] focus:outline-none focus:border-[var(--uf-focus)] focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)]/35 transition-colors duration-[120ms]';

export const SELECT_CLS =
  'w-full min-h-[36px] rounded-md bg-[var(--uf-input-bg)] border border-[var(--uf-border)] px-3 py-1.5 text-[13px] text-[var(--uf-text-primary)] focus:outline-none focus:border-[var(--uf-focus)] focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)]/35 transition-colors duration-[120ms]';
