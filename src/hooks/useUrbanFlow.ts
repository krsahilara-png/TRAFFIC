import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { auth, logOut, signInWithGoogle } from '../lib/firebase.ts';
import { resolveWsUrl } from '../lib/runtimeConfig.ts';
import {
  fetchHealth,
  fetchNetworkAndModules,
  fetchPersistedDbState,
  fetchSimulationState,
  getSandboxId,
  type PersistedDbState,
} from '../services/api.ts';
import {
  applySimulationDelta,
  WS_PROTOCOL_VERSION,
  type WsDeltaEnvelope,
} from '../realtime/deltaProtocol.ts';
import type {
  BenchmarkResult,
  BhopalNetworkGraph,
  HealthStatus,
  ModuleStatusItem,
  RoutePrediction,
  SimulationSnapshot,
} from '../types/traffic.ts';

const MAX_WS_RECONNECT_ATTEMPTS = 8;
const BASE_RECONNECT_DELAY_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 15000;
const STALE_TELEMETRY_THRESHOLD_MS = 6500;

export function computeReconnectDelayMs(
  attempt: number,
  jitterRandom?: number,
): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const exp = Math.min(MAX_RECONNECT_DELAY_MS, BASE_RECONNECT_DELAY_MS * Math.pow(2, safeAttempt));
  if (jitterRandom === undefined) {
    return exp;
  }
  const clampedRand = Math.max(0, Math.min(1, jitterRandom));
  const jitterFactor = 0.75 + clampedRand * 0.5; // +/- 25% symmetric jitter
  return Math.max(500, Math.min(MAX_RECONNECT_DELAY_MS, Math.round(exp * jitterFactor)));
}

export interface UseUrbanFlowOptions {
  cityId?: string;
}

export function useUrbanFlow(options: UseUrbanFlowOptions = {}) {
  const activeCityId = options.cityId?.trim() || 'bhopal';

  const [network, setNetwork] = useState<BhopalNetworkGraph | null>(null);
  const [modules, setModules] = useState<ModuleStatusItem[]>([]);
  const [snapshot, setSnapshot] = useState<SimulationSnapshot | null>(null);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [wsReconnectCount, setWsReconnectCount] = useState(0);
  const [lastTelemetryAtIso, setLastTelemetryAtIso] = useState<string | null>(null);
  const [telemetryAgeSec, setTelemetryAgeSec] = useState(0);
  const [isTelemetryStale, setIsTelemetryStale] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [dbState, setDbState] = useState<PersistedDbState | null>(null);
  const [dbError, setDbError] = useState<string | null>(null);

  const [latestBenchmark, setLatestBenchmark] = useState<BenchmarkResult | null>(null);
  const [activeRouteOverlay, setActiveRouteOverlay] = useState<RoutePrediction | null>(null);
  const [historySeries, setHistorySeries] = useState<
    { tick: number; avgSpeedKmh: number; avgWaitSec: number; totalQueued: number; totalVehicles: number }[]
  >([]);

  const wsRef = useRef<WebSocket | null>(null);
  const wsBaseSnapshotRef = useRef<SimulationSnapshot | null>(null);
  const wsLastSeqRef = useRef<number | null>(null);
  const lastTelemetryMsRef = useRef<number | null>(null);
  const latestTickRef = useRef<number>(-1);

  const appendHistory = useCallback((snap: SimulationSnapshot) => {
    setHistorySeries((prev) => {
      if (prev.length > 0 && prev[prev.length - 1].tick === snap.tick) {
        return prev;
      }
      const next = [
        ...prev,
        {
          tick: snap.tick,
          avgSpeedKmh: snap.summary.avgSpeedKmh,
          avgWaitSec: snap.summary.avgWaitSec,
          totalQueued: snap.summary.totalQueued,
          totalVehicles: snap.summary.totalVehicles,
        },
      ];
      return next.slice(-60);
    });
  }, []);

  const recordSnapshotArrival = useCallback(
    (snap: SimulationSnapshot, options?: { allowBackwardTick?: boolean }) => {
      if (!options?.allowBackwardTick && snap.tick < latestTickRef.current) {
        return false;
      }
      latestTickRef.current = snap.tick;
      const nowMs = Date.now();
      lastTelemetryMsRef.current = nowMs;
      setLastTelemetryAtIso(new Date(nowMs).toISOString());
      setTelemetryAgeSec(0);
      setIsTelemetryStale(false);
      setSnapshot(snap);
      appendHistory(snap);
      return true;
    },
    [appendHistory],
  );

  const loadInitialData = useCallback(async () => {
    setLoading(true);
    setError(null);
    latestTickRef.current = -1;
    try {
      const [netRes, simRes, healthRes] = await Promise.all([
        fetchNetworkAndModules(),
        fetchSimulationState(),
        fetchHealth(false),
      ]);
      setNetwork(netRes.network);
      setModules(netRes.modules);
      setHealth(healthRes);
      recordSnapshotArrival(simRes, { allowBackwardTick: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to initialize UrbanFlow API.');
    } finally {
      setLoading(false);
    }
  }, [recordSnapshotArrival]);

  const refreshHealth = useCallback(async (probeDb = false) => {
    try {
      const h = await fetchHealth(probeDb);
      setHealth(h);
      setHealthError(null);
    } catch (err) {
      setHealthError(err instanceof Error ? err.message : 'Health probe failed.');
    }
  }, []);

  const refreshDbState = useCallback(async () => {
    if (!auth.currentUser) {
      setDbState(null);
      return;
    }
    setDbError(null);
    try {
      const state = await fetchPersistedDbState();
      setDbState(state);
    } catch (err) {
      setDbError(err instanceof Error ? err.message : 'Failed to sync persisted database records.');
    }
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthLoading(false);
      if (currentUser) {
        void refreshDbState();
      } else {
        setDbState(null);
        setDbError(null);
      }
    });
    return () => unsub();
  }, [refreshDbState]);

  // Monitor telemetry freshness so UI never silently presents stale state as live
  useEffect(() => {
    const freshnessTimer = window.setInterval(() => {
      const lastMs = lastTelemetryMsRef.current;
      if (lastMs === null) return;
      const ageMs = Math.max(0, Date.now() - lastMs);
      setTelemetryAgeSec(Math.floor(ageMs / 1000));
      const running = snapshot?.running ?? true;
      setIsTelemetryStale(
        (!wsConnected && ageMs > STALE_TELEMETRY_THRESHOLD_MS) ||
          (running && ageMs > STALE_TELEMETRY_THRESHOLD_MS * 2),
      );
    }, 1000);
    return () => window.clearInterval(freshnessTimer);
  }, [wsConnected, snapshot?.running]);

  // Initial load + WebSocket (delta protocol) with jittered bounded reconnection + resync + monotonic HTTP fallback
  useEffect(() => {
    void loadInitialData();

    let disposed = false;
    let reconnectAttempt = 0;
    let hasConnectedOnce = false;
    let reconnectTimer: number | null = null;
    let pollTimer: number | null = null;

    wsBaseSnapshotRef.current = null;
    wsLastSeqRef.current = null;

    const wsUrl = resolveWsUrl(
      `/ws/traffic?cityId=${encodeURIComponent(activeCityId)}&protocol=delta&sandboxId=${encodeURIComponent(getSandboxId())}`,
    );

    const requestResync = (ws: WebSocket, reason: string) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const prevSeq = wsLastSeqRef.current ?? -1;
      wsBaseSnapshotRef.current = null;
      wsLastSeqRef.current = null;
      ws.send(
        JSON.stringify({
          type: 'request_resync',
          cityId: activeCityId,
          lastSeq: prevSeq,
          reason,
        }),
      );
    };

    const scheduleReconnect = () => {
      if (disposed || reconnectAttempt >= MAX_WS_RECONNECT_ATTEMPTS) return;
      const delay = computeReconnectDelayMs(reconnectAttempt, Math.random());
      reconnectAttempt += 1;
      reconnectTimer = window.setTimeout(() => {
        if (!disposed) connectWs();
      }, delay);
    };

    const connectWs = () => {
      if (disposed) return;
      try {
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onopen = () => {
          reconnectAttempt = 0;
          wsBaseSnapshotRef.current = null;
          wsLastSeqRef.current = null;
          setWsConnected(true);
          if (hasConnectedOnce) {
            setWsReconnectCount((c) => c + 1);
          }
          hasConnectedOnce = true;
        };

        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data);
            if (msg?.type === 'simulation_snapshot' && msg.data) {
              const snap = msg.data as SimulationSnapshot;
              wsBaseSnapshotRef.current = snap;
              wsLastSeqRef.current = typeof msg.seq === 'number' ? msg.seq : null;
              recordSnapshotArrival(snap, { allowBackwardTick: true });
            } else if (
              msg?.type === 'simulation_delta' &&
              msg.protocolVersion === WS_PROTOCOL_VERSION
            ) {
              const applied = applySimulationDelta({
                currentSnapshot: wsBaseSnapshotRef.current,
                expectedBaseSeq: wsLastSeqRef.current,
                expectedCityId: activeCityId,
                envelope: msg as WsDeltaEnvelope,
              });
              if (applied.ok) {
                wsBaseSnapshotRef.current = applied.snapshot;
                wsLastSeqRef.current = (msg as WsDeltaEnvelope).seq;
                recordSnapshotArrival(applied.snapshot);
              } else if (applied.kind === 'duplicate') {
                // Idempotent duplicate delta: confirm connection liveness without resync storm
                const nowMs = Date.now();
                lastTelemetryMsRef.current = nowMs;
                setTelemetryAgeSec(0);
                setIsTelemetryStale(false);
              } else if (applied.kind === 'out_of_order') {
                // Ignore stale earlier delta frame cleanly without corrupting state
              } else {
                requestResync(ws, applied.reason);
              }
            }
          } catch {
            // ignore malformed frames
          }
        };

        ws.onclose = () => {
          setWsConnected(false);
          scheduleReconnect();
        };

        ws.onerror = () => {
          setWsConnected(false);
        };
      } catch {
        setWsConnected(false);
        scheduleReconnect();
      }
    };

    const tryImmediateReconnect = () => {
      if (disposed) return;
      const ws = wsRef.current;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        return;
      }
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      reconnectAttempt = 0;
      connectWs();
    };

    const onOnline = () => {
      tryImmediateReconnect();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        tryImmediateReconnect();
      }
    };

    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibilityChange);

    connectWs();

    pollTimer = window.setInterval(() => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        fetchSimulationState()
          .then((snap) => {
            recordSnapshotArrival(snap);
          })
          .catch(() => {
            // keep last snapshot; freshness timer surfaces stale warning automatically
          });
      }
    }, 2000);

    return () => {
      disposed = true;
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (pollTimer !== null) window.clearInterval(pollTimer);
      wsBaseSnapshotRef.current = null;
      wsLastSeqRef.current = null;
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [activeCityId, loadInitialData, recordSnapshotArrival]);

  const handleSignIn = useCallback(async () => {
    setDbError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setDbError(err instanceof Error ? err.message : 'Sign-in cancelled or failed.');
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    setDbError(null);
    try {
      await logOut();
      setDbState(null);
    } catch (err) {
      setDbError(err instanceof Error ? err.message : 'Sign-out failed.');
    }
  }, []);

  return {
    activeCityId,
    network,
    modules,
    snapshot,
    setSnapshot,
    health,
    healthError,
    refreshHealth,
    wsConnected,
    wsReconnectCount,
    wsProtocolVersion: wsConnected ? WS_PROTOCOL_VERSION : 'http-fallback',
    lastTelemetryAtIso,
    telemetryAgeSec,
    isTelemetryStale,
    loading,
    error,
    reload: loadInitialData,
    user,
    authLoading,
    handleSignIn,
    handleSignOut,
    dbState,
    dbError,
    refreshDbState,
    latestBenchmark,
    setLatestBenchmark,
    activeRouteOverlay,
    setActiveRouteOverlay,
    historySeries,
  };
}
