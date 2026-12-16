import type { Request, Response, NextFunction } from 'express';

export interface RateLimitOptions {
  name: string;
  windowMs: number;
  maxRequests: number;
  keyPrefix?: string;
}

interface BucketEntry {
  timestamps: number[];
  lastSeenMs: number;
}

const MAX_TRACKED_BUCKETS = 2000;

/**
 * Lightweight sliding-window API rate limiter for Express routes.
 * Enforces per-client request budgets with Retry-After and X-RateLimit-* headers,
 * while bounding in-memory bucket cardinality to prevent memory exhaustion.
 */
export function createRateLimiter(options: RateLimitOptions) {
  const { name, windowMs, maxRequests, keyPrefix = name } = options;
  const buckets = new Map<string, BucketEntry>();

  const pruneStaleBuckets = (now: number) => {
    for (const [k, entry] of buckets.entries()) {
      if (now - entry.lastSeenMs > windowMs) {
        buckets.delete(k);
      }
    }
    if (buckets.size > MAX_TRACKED_BUCKETS) {
      const entries = Array.from(buckets.entries()).sort((a, b) => a[1].lastSeenMs - b[1].lastSeenMs);
      const removeCount = buckets.size - MAX_TRACKED_BUCKETS;
      for (let i = 0; i < removeCount; i++) {
        buckets.delete(entries[i][0]);
      }
    }
  };

  const middleware = (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const sandboxHeader =
      typeof req.headers['x-urbanflow-sandbox-id'] === 'string'
        ? req.headers['x-urbanflow-sandbox-id'].trim().slice(0, 64)
        : '';
    const key = `${keyPrefix}:${ip}:${sandboxHeader || 'anon'}`;

    if (buckets.size >= MAX_TRACKED_BUCKETS) {
      pruneStaleBuckets(now);
    }

    let entry = buckets.get(key);
    if (!entry) {
      entry = { timestamps: [], lastSeenMs: now };
      buckets.set(key, entry);
    }

    const cutoff = now - windowMs;
    while (entry.timestamps.length > 0 && entry.timestamps[0] <= cutoff) {
      entry.timestamps.shift();
    }
    entry.lastSeenMs = now;

    if (entry.timestamps.length >= maxRequests) {
      const oldestTs = entry.timestamps[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldestTs + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.setHeader('X-RateLimit-Limit', String(maxRequests));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.status(429).json({
        error: `Rate limit exceeded for ${name}. Please retry after ${retryAfterSec}s.`,
        retryAfterSec,
      });
      return;
    }

    entry.timestamps.push(now);
    const remaining = Math.max(0, maxRequests - entry.timestamps.length);
    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    next();
  };

  return {
    middleware,
    reset: () => buckets.clear(),
    getTrackedCount: () => buckets.size,
  };
}
