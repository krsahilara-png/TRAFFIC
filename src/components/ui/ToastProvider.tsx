import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, Loader2, X } from 'lucide-react';

export type ToastTone = 'loading' | 'success' | 'error' | 'info';

export interface ToastItem {
  id: string;
  tone: ToastTone;
  title: string;
  detail?: string;
}

interface ToastContextValue {
  pushToast: (toast: Omit<ToastItem, 'id'> & { durationMs?: number }) => string;
  updateToast: (id: string, patch: Partial<Omit<ToastItem, 'id'>> & { durationMs?: number }) => void;
  dismissToast: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    ({ durationMs = 4500, ...rest }: Omit<ToastItem, 'id'> & { durationMs?: number }) => {
      const id = `uf_toast_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, ...rest }]);
      if (rest.tone !== 'loading' && durationMs > 0) {
        window.setTimeout(() => {
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }, durationMs);
      }
      return id;
    },
    [],
  );

  const updateToast = useCallback(
    (id: string, { durationMs = 4500, ...patch }: Partial<Omit<ToastItem, 'id'>> & { durationMs?: number }) => {
      setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
      if (patch.tone && patch.tone !== 'loading' && durationMs > 0) {
        window.setTimeout(() => {
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }, durationMs);
      }
    },
    [],
  );

  return (
    <ToastContext.Provider value={{ pushToast, updateToast, dismissToast }}>
      {children}
      <div
        aria-live="polite"
        aria-label="Action notifications"
        className="fixed bottom-4 right-4 z-[950] flex flex-col gap-2 w-80 max-w-[calc(100vw-2rem)] pointer-events-none"
      >
        {toasts.map((toast) => {
          const borderCls =
            toast.tone === 'success'
              ? 'border-[#22C55E]/40'
              : toast.tone === 'error'
                ? 'border-[#EF4444]/50'
                : 'border-[var(--uf-border)]';
          const Icon =
            toast.tone === 'loading'
              ? Loader2
              : toast.tone === 'success'
                ? CheckCircle2
                : toast.tone === 'error'
                  ? AlertTriangle
                  : Info;
          const iconCls =
            toast.tone === 'loading'
              ? 'text-[var(--uf-accent-bright)] animate-spin'
              : toast.tone === 'success'
                ? 'text-[var(--uf-good-fg)]'
                : toast.tone === 'error'
                  ? 'text-[var(--uf-error-fg)]'
                  : 'text-[var(--uf-info-fg)]';

          return (
            <div
              key={toast.id}
              role="status"
              className={`pointer-events-auto rounded-xl bg-[var(--uf-card)] border ${borderCls} px-3.5 py-3 shadow-2xl flex items-start gap-2.5 text-xs transition-all duration-150`}
            >
              <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${iconCls}`} />
              <div className="min-w-0 flex-1">
                <div className="font-medium text-[var(--uf-text-primary)]">{toast.title}</div>
                {toast.detail && (
                  <div className="mt-0.5 text-[11px] text-[var(--uf-text-secondary)] break-words">
                    {toast.detail}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                aria-label="Dismiss notification"
                className="p-1 rounded-md text-[var(--uf-text-muted)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return {
      pushToast: () => '',
      updateToast: () => {},
      dismissToast: () => {},
    };
  }
  return ctx;
}
