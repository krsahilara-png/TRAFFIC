import type { Request, Response, NextFunction } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
}

const JWT_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const EXPECTED_TOKEN_REJECTION_CODES = new Set([
  'auth/argument-error',
  'auth/id-token-expired',
  'auth/id-token-revoked',
  'auth/user-disabled',
  'auth/user-not-found',
]);

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: Missing authentication token' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token || token.length < 50 || !JWT_PATTERN.test(token)) {
    res.status(401).json({ error: 'Unauthorized: Malformed authentication token' });
    return;
  }

  try {
    req.user = await adminAuth.verifyIdToken(token);
    next();
    return;
  } catch (error: unknown) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : 'unknown';
    if (!EXPECTED_TOKEN_REJECTION_CODES.has(code)) {
      console.warn(`Unexpected Firebase ID token verification failure (${code})`);
    }
    if (code === 'auth/id-token-expired') {
      res.status(401).json({
        error: 'Unauthorized: Authentication token expired. Please refresh or sign in again.',
        code: 'TOKEN_EXPIRED',
      });
      return;
    }
    if (code === 'auth/id-token-revoked') {
      res.status(401).json({
        error: 'Unauthorized: Authentication session revoked. Please sign in again.',
        code: 'TOKEN_REVOKED',
      });
      return;
    }
    res.status(401).json({
      error: 'Unauthorized: Invalid authentication token',
      code: 'TOKEN_INVALID',
    });
    return;
  }
};
