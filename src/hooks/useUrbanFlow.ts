import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { auth, logOut, signInWithGoogle } from '../lib/firebase.ts';
import {
  fetchHealth,
  fetchNetworkAndModules,
  fetchPersistedDbState,
  fetchSimulationState,
  getSandboxId,
  type PersistedDbState,
} from '../services/api.ts';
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

export function computeReconnectDelayMs(attempt: number): number {
  const exp = Math.min(MAX_RECONNECT_DELAY_MS, BASE_RECONNECT_DELAY_MS * Math.pow(2, attempt));
  return exp;
}

export function useUrbanFlow() {
  const [network, setNetwork] = useState<BhopalNetworkGraph | null>(null);
  const [modules, setModules] = useState<ModuleStatusItem[]>([]);
  const [snapshot, setSnapshot] = useState<SimulationSnapshot | null>(null);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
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

  const loadInitialData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [netRes, simRes, healthRes] = await Promise.all([
        fetchNetworkAndModules(),
        fetchSimulationState(),
        fetchHealth(false),
      ]);
      setNetwork(netRes.network);
      setModules(netRes.modules);
      setSnapshot(simRes);
      setHealth(healthRes);
      appendHistory(simRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to initialize UrbanFlow API.');
    } finally {
      setLoading(false);
    }
  }, [appendHistory]);

  const refreshHealth = useCallback(async (probeDb = false) => {
    try {
      const h = await fetchHealth(probeDb);
      setHealth(h);
    } catch {
      // keep last known health state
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

  // Initial load + WebSocket with bounded exponential-backoff reconnection + HTTP fallback
  useEffect(() => {
    void loadInitialData();

    let disposed = false;
    let reconnectAttempt = 0;
    let reconnectTimer: number | null = null;
    let pollTimer: number | null = null;

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws/traffic?sandboxId=${encodeURIComponent(getSandboxId())}`;

    const scheduleReconnect = () => {
      if (disposed || reconnectAttempt >= MAX_WS_RECONNECT_ATTEMPTS) return;
      const delay = computeReconnectDelayMs(reconnectAttempt);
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
          setWsConnected(true);
        };

        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data);
            if (msg?.type === 'simulation_snapshot' && msg.data) {
              setSnapshot(msg.data);
              appendHistory(msg.data);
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

    connectWs();

    pollTimer = window.setInterval(() => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        fetchSimulationState()
          .then((snap) => {
            setSnapshot(snap);
            appendHistory(snap);
          })
          .catch(() => {
            // keep last snapshot
          });
      }
    }, 2000);

    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (pollTimer !== null) window.clearInterval(pollTimer);
      wsRef.current?.close();
    };
  }, [appendHistory, loadInitialData]);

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
    network,
    modules,
    snapshot,
    setSnapshot,
    health,
    refreshHealth,
    wsConnected,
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
