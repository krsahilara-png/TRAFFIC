import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { resolveApiUrl } from './runtimeConfig.ts';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();

export const signInWithGoogle = () => signInWithPopup(auth, googleAuthProvider);
export const logOut = () => signOut(auth);

const DEFAULT_AUTH_FETCH_TIMEOUT_MS = 15_000;

export interface AuthFetchInit extends RequestInit {
  timeoutMs?: number;
}

export async function authFetch(input: string, init: AuthFetchInit = {}): Promise<Response> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Operator sign-in is required to persist changes.');
  }

  const { timeoutMs = DEFAULT_AUTH_FETCH_TIMEOUT_MS, signal: callerSignal, ...restInit } = init;

  const sendWithToken = async (forceRefresh: boolean): Promise<Response> => {
    let token: string;
    try {
      token = await user.getIdToken(forceRefresh);
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (
        code.includes('token-expired') ||
        code.includes('user-token-expired') ||
        code.includes('user-disabled')
      ) {
        throw new Error('Authentication session expired or revoked. Please sign in again.');
      }
      throw new Error('Failed to obtain operator authentication token. Please sign in again.');
    }

    if (!token || token.split('.').length !== 3) {
      throw new Error('Authentication session expired. Please sign in again.');
    }

    const headers = new Headers(restInit.headers);
    headers.set('Authorization', `Bearer ${token}`);
    if (typeof restInit.body === 'string' && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const controller = new AbortController();
    let timedOut = false;
    const onCallerAbort = () => controller.abort();
    if (callerSignal) {
      if (callerSignal.aborted) {
        controller.abort();
      } else {
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }

    const timer =
      Number.isFinite(timeoutMs) && timeoutMs > 0
        ? globalThis.setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, timeoutMs)
        : null;

    try {
      return await fetch(resolveApiUrl(input), { ...restInit, headers, signal: controller.signal });
    } catch (err: unknown) {
      if (timedOut) {
        throw new Error(`Request timed out after ${timeoutMs}ms while contacting UrbanFlow API.`);
      }
      throw err;
    } finally {
      if (timer !== null) globalThis.clearTimeout(timer);
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
    }
  };

  const response = await sendWithToken(false);
  if (response.status === 401) {
    return sendWithToken(true);
  }
  return response;
}
