import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Lock,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  BUTTON_GHOST,
  BUTTON_PRIMARY,
  NoticeBanner,
  ProvenanceChip,
} from '../ui/ControlRoomPrimitives.tsx';
import {
  askCopilotApi,
  fetchCopilotStatusApi,
  type CopilotAskResponse,
  type CopilotStatusResponse,
} from '../../services/api.ts';
import type { NavSectionId } from '../../types/traffic.ts';

interface ChatItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestampIso: string;
  meta?: {
    model: string;
    referencedCorridors: CopilotAskResponse['referencedCorridors'];
    referencedIntersections: CopilotAskResponse['referencedIntersections'];
    activeClosuresCount: number;
    activeEmergenciesCount: number;
    safetyNotice: string;
  };
  error?: boolean;
}

const SUGGESTED_QUESTIONS: string[] = [
  'Which Bhopal corridor currently has the highest congestion?',
  'What traffic changes are expected in the next 30 minutes?',
  'Which intersections need operator attention?',
  'Suggest an alternative route for an emergency vehicle.',
  "Summarise today's simulated traffic performance.",
  'Identify unusual congestion patterns or spillback risks.',
  'Explain what live data sources are unavailable right now.',
];

interface AiCopilotDrawerProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (section: NavSectionId) => void;
}

export function AiCopilotDrawer({ open, onClose, onNavigate }: AiCopilotDrawerProps) {
  const [status, setStatus] = useState<CopilotStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [messages, setMessages] = useState<ChatItem[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [lastQuestion, setLastQuestion] = useState<string | null>(null);

  const listEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setStatusLoading(true);
    fetchCopilotStatusApi()
      .then((res) => {
        if (!cancelled) setStatus(res);
      })
      .catch(() => {
        if (!cancelled) setStatus(null);
      })
      .finally(() => {
        if (!cancelled) setStatusLoading(false);
      });

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 120);
    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKeyDown);
      window.clearTimeout(focusTimer);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (open) {
      listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, sending, open]);

  const sendQuestion = async (rawQuestion: string) => {
    const question = rawQuestion.trim();
    if (!question || sending) return;

    setLastError(null);
    setLastQuestion(question);
    setInput('');

    const userMsg: ChatItem = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: question,
      timestampIso: new Date().toISOString(),
    };
    const historyPayload = messages
      .filter((m) => !m.error)
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMsg]);
    setSending(true);

    try {
      const res = await askCopilotApi({ question, history: historyPayload });
      const assistantMsg: ChatItem = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: res.answer,
        timestampIso: res.generatedAtIso,
        meta: {
          model: res.model,
          referencedCorridors: res.referencedCorridors,
          referencedIntersections: res.referencedIntersections,
          activeClosuresCount: res.activeClosuresCount,
          activeEmergenciesCount: res.activeEmergenciesCount,
          safetyNotice: res.safetyNotice,
        },
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to reach UrbanFlow AI Copilot.';
      setLastError(msg);
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          content: msg,
          timestampIso: new Date().toISOString(),
          error: true,
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="UrbanFlow AI Command Copilot"
      className="fixed inset-0 z-[1200] flex justify-end"
    >
      <div
        className="fixed inset-0 bg-[var(--uf-backdrop)] backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside className="relative z-10 w-full sm:w-[460px] max-w-full h-full bg-[var(--uf-bg)] border-l border-[var(--uf-border)] shadow-2xl flex flex-col">
        {/* Header */}
        <div className="h-14 px-4 border-b border-[var(--uf-border)] flex items-center justify-between gap-2 shrink-0 bg-[var(--uf-card)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-lg bg-[var(--uf-primary)]/15 border border-[var(--uf-accent-bright)]/40 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-[var(--uf-accent-bright)]" />
            </span>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-[var(--uf-text-primary)] truncate">
                UrbanFlow AI Copilot
              </div>
              <div className="text-[10px] font-mono text-[var(--uf-text-secondary)] truncate">
                {statusLoading
                  ? 'Checking AI provider...'
                  : status?.configured
                    ? `Gemini (${status.model}) · Grounded Advisory`
                    : 'AI Provider Unconfigured'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setMessages([]);
                  setLastError(null);
                }}
                title="Clear conversation"
                aria-label="Clear conversation"
                className={BUTTON_GHOST}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close AI Copilot"
              className="p-2 rounded-lg text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)] hover:bg-[var(--uf-raised)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--uf-focus)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Safety & Provenance Strip */}
        <div className="px-4 py-2 border-b border-[var(--uf-border)] bg-[var(--uf-bg)] flex flex-wrap items-center justify-between gap-2 text-[11px] shrink-0">
          <span className="inline-flex items-center gap-1.5 text-[var(--uf-warning-fg)] font-medium">
            <Lock className="w-3 h-3 shrink-0" />
            <span>Advisory only · SAFETY_BLOCK active</span>
          </span>
          <ProvenanceChip kind="SIMULATED" labelOverride="Sim-Grounded" />
        </div>

        {/* Provider Unconfigured Banner */}
        {status && !status.configured && (
          <div className="px-4 pt-3 shrink-0">
            <NoticeBanner tone="warning">
              {status.requiresConfigurationMessage}
            </NoticeBanner>
          </div>
        )}

        {/* Messages Area */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
          {messages.length === 0 ? (
            <div className="space-y-4">
              <div className="rounded-xl bg-[var(--uf-card)] border border-[var(--uf-border)] p-4 space-y-1.5 text-xs">
                <div className="font-semibold text-[var(--uf-text-primary)]">
                  Ask about Bhopal network traffic &amp; forecasts
                </div>
                <p className="text-[var(--uf-text-secondary)] leading-relaxed">
                  Responses are grounded in the active UrbanFlow simulation snapshot, 15/30/60-minute congestion forecasts, road closures, and A* emergency routing. Live municipal loop sensors and direct signal actuation remain disconnected.
                </p>
              </div>

              <div className="space-y-2">
                <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--uf-text-muted)]">
                  Suggested operator questions
                </div>
                <div className="grid grid-cols-1 gap-1.5">
                  {SUGGESTED_QUESTIONS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      disabled={sending || (status !== null && !status.configured)}
                      onClick={() => void sendQuestion(q)}
                      className="text-left px-3 py-2.5 rounded-lg border border-[var(--uf-border)] bg-[var(--uf-card)] hover:bg-[var(--uf-raised)] hover:border-[var(--uf-accent-bright)]/45 text-xs text-[var(--uf-text-primary)] transition-colors disabled:opacity-50"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            messages.map((item) => (
              <div
                key={item.id}
                className={`flex flex-col ${item.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[92%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed border ${
                    item.role === 'user'
                      ? 'bg-[var(--uf-primary)]/12 border-[var(--uf-accent-bright)]/40 text-[var(--uf-text-primary)]'
                      : item.error
                        ? 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[var(--uf-error-fg)]'
                        : 'bg-[var(--uf-card)] border-[var(--uf-border)] text-[var(--uf-text-primary)]'
                  }`}
                >
                  {item.error && (
                    <div className="flex items-center gap-1.5 font-semibold mb-1 text-[var(--uf-error-fg)]">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>Copilot request failed</span>
                    </div>
                  )}
                  <div className="whitespace-pre-wrap break-words">{item.content}</div>

                  {item.meta && (
                    <div className="mt-3 pt-2.5 border-t border-[var(--uf-border)]/70 space-y-2">
                      {item.meta.referencedCorridors.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[10px] font-mono uppercase text-[var(--uf-text-muted)]">
                            Referenced Corridors (Now → +30m est.)
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {item.meta.referencedCorridors.map((c) => (
                              <button
                                key={c.corridorId}
                                type="button"
                                onClick={() => {
                                  onNavigate('map');
                                  onClose();
                                }}
                                className="px-2 py-0.5 rounded bg-[var(--uf-bg)] border border-[var(--uf-border)] hover:border-[var(--uf-accent-bright)]/50 font-mono text-[10px] text-[var(--uf-text-secondary)] hover:text-[var(--uf-accent-bright)] transition-colors"
                              >
                                {c.name.split(' ')[0]} {Math.round(c.currentScore)}→
                                {Math.round(c.predicted30mScore)}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {item.meta.referencedIntersections.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[10px] font-mono uppercase text-[var(--uf-text-muted)]">
                            Key Junctions
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {item.meta.referencedIntersections.map((n) => (
                              <button
                                key={n.id}
                                type="button"
                                onClick={() => {
                                  onNavigate('intersections');
                                  onClose();
                                }}
                                className={`px-2 py-0.5 rounded bg-[var(--uf-bg)] border font-mono text-[10px] transition-colors ${
                                  n.spillbackGated
                                    ? 'border-[#F59E0B]/50 text-[var(--uf-warning-fg)]'
                                    : 'border-[var(--uf-border)] text-[var(--uf-text-secondary)] hover:text-[var(--uf-text-primary)]'
                                }`}
                              >
                                {n.name} · Q:{n.queue} ({Math.round(n.occupancyPct)}%)
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-[var(--uf-text-muted)]">
                        <span>
                          Closures: {item.meta.activeClosuresCount} · Emergencies:{' '}
                          {item.meta.activeEmergenciesCount}
                        </span>
                        <span>Model: {item.meta.model}</span>
                      </div>
                    </div>
                  )}
                </div>
                <span className="mt-1 text-[10px] font-mono text-[var(--uf-text-muted)]">
                  {new Date(item.timestampIso).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
            ))
          )}

          {sending && (
            <div className="flex items-center gap-2 text-xs text-[var(--uf-text-secondary)] px-3 py-2 rounded-lg bg-[var(--uf-card)] border border-[var(--uf-border)] w-fit">
              <RefreshCw className="w-3.5 h-3.5 text-[var(--uf-accent-bright)] animate-spin" />
              <span>Analyzing live Bhopal network context...</span>
            </div>
          )}

          {lastError && lastQuestion && !sending && (
            <button
              type="button"
              onClick={() => void sendQuestion(lastQuestion)}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--uf-accent-bright)] hover:underline"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Retry last question</span>
            </button>
          )}
          <div ref={listEndRef} />
        </div>

        {/* Input Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendQuestion(input);
          }}
          className="p-3 border-t border-[var(--uf-border)] bg-[var(--uf-card)] space-y-2 shrink-0"
        >
          <div className="flex items-end gap-2">
            <textarea
              ref={inputRef}
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendQuestion(input);
                }
              }}
              placeholder="Ask about congestion, +30m forecast, closures, or emergency routes..."
              maxLength={1000}
              disabled={sending}
              className="flex-1 resize-none rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] px-3 py-2 text-xs text-[var(--uf-text-primary)] placeholder:text-[var(--uf-text-muted)] focus:outline-none focus:border-[var(--uf-focus)] disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={sending || input.trim().length < 2}
              className={`${BUTTON_PRIMARY} h-[56px] px-3.5`}
              aria-label="Send message to AI Copilot"
            >
              <Send className="w-4 h-4" />
            </button>
          </div>
          <div className="flex items-center justify-between text-[10px] font-mono text-[var(--uf-text-muted)]">
            <span>Enter to send · Shift+Enter newline</span>
            <span>Read-only advisory · No signal control</span>
          </div>
        </form>
      </aside>
    </div>
  );
}
