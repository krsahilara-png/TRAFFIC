const rawApiBaseUrl =
  typeof import.meta !== 'undefined' &&
  typeof import.meta.env !== 'undefined' &&
  typeof import.meta.env.VITE_API_BASE_URL === 'string'
    ? import.meta.env.VITE_API_BASE_URL.trim().replace(/\/+$/, '')
    : '';

export function getApiBaseUrl(): string {
  return rawApiBaseUrl;
}

export function resolveApiUrl(pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return pathOrUrl;
  }
  const normalizedPath = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
  if (!rawApiBaseUrl) {
    return normalizedPath;
  }
  return `${rawApiBaseUrl}${normalizedPath}`;
}

export function resolveWsUrl(pathAndQuery: string): string {
  const normalizedPath = pathAndQuery.startsWith('/') ? pathAndQuery : `/${pathAndQuery}`;
  if (rawApiBaseUrl) {
    if (rawApiBaseUrl.startsWith('https://')) {
      return `wss://${rawApiBaseUrl.slice('https://'.length)}${normalizedPath}`;
    }
    if (rawApiBaseUrl.startsWith('http://')) {
      return `ws://${rawApiBaseUrl.slice('http://'.length)}${normalizedPath}`;
    }
  }
  const protocol =
    typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const host = typeof window !== 'undefined' ? window.location.host : 'localhost:3000';
  return `${protocol}//${host}${normalizedPath}`;
}
