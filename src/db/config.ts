import fs from 'node:fs';
import path from 'node:path';
import type { ConnectionOptions } from 'node:tls';

export interface PostgresConnectionConfig {
  host: string | undefined;
  port: number | undefined;
  user: string | undefined;
  password: string | undefined;
  database: string | undefined;
  ssl: false | ConnectionOptions;
  isUnixSocket: boolean;
  isSupabaseHost: boolean;
}

const DEFAULT_PG_PORT = 5432;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function parsePort(raw: string | undefined): number {
  if (!raw || raw.trim() === '') return DEFAULT_PG_PORT;
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error('SQL_PORT must be a valid TCP port between 1 and 65535.');
  }
  return parsed;
}

function loadCaCertificate(rawCa: string | undefined): string | undefined {
  if (!rawCa || rawCa.trim() === '') return undefined;
  const trimmed = rawCa.trim();
  if (trimmed.includes('BEGIN CERTIFICATE')) {
    return trimmed.replace(/\\n/g, '\n');
  }
  const resolved = path.resolve(trimmed);
  if (!fs.existsSync(resolved)) {
    throw new Error('SQL_SSL_CA file path does not exist.');
  }
  return fs.readFileSync(resolved, 'utf8');
}

function resolveSslConfig(
  host: string | undefined,
  env: NodeJS.ProcessEnv,
): false | ConnectionOptions {
  if (!host || host.startsWith('/')) {
    return false;
  }

  const normalizedHost = host.trim().toLowerCase();
  const isLocal = LOOPBACK_HOSTS.has(normalizedHost);
  const rawSsl = (env['SQL_SSL'] ?? 'auto').trim().toLowerCase();

  let sslEnabled: boolean;
  if (rawSsl === 'false' || rawSsl === '0' || rawSsl === 'disable' || rawSsl === 'off') {
    sslEnabled = false;
  } else if (
    rawSsl === 'true' ||
    rawSsl === '1' ||
    rawSsl === 'require' ||
    rawSsl === 'verify-full' ||
    rawSsl === 'on'
  ) {
    sslEnabled = true;
  } else if (rawSsl === 'auto' || rawSsl === '') {
    sslEnabled = !isLocal;
  } else {
    throw new Error('SQL_SSL must be one of: auto, true, false, require, disable.');
  }

  if (!sslEnabled) {
    return false;
  }

  const rejectUnauthorizedRaw = (env['SQL_SSL_REJECT_UNAUTHORIZED'] ?? 'true')
    .trim()
    .toLowerCase();
  const rejectUnauthorized = !(
    rejectUnauthorizedRaw === 'false' ||
    rejectUnauthorizedRaw === '0' ||
    rejectUnauthorizedRaw === 'no'
  );

  const ca = loadCaCertificate(env['SQL_SSL_CA']);
  const options: ConnectionOptions = {
    rejectUnauthorized,
    servername: host.trim(),
  };
  if (ca) {
    options.ca = ca;
  }
  return options;
}

/**
 * Resolves unified PostgreSQL connection options from environment variables.
 * Supports both local/Cloud SQL Unix sockets (SSL off) and remote TCP poolers
 * such as Supabase Session Pooler (SSL enabled automatically).
 */
export function resolvePostgresConfig(
  env: NodeJS.ProcessEnv = process.env,
  options?: { preferAdminCredentials?: boolean },
): PostgresConnectionConfig {
  const host = env['SQL_HOST']?.trim() || undefined;
  const database = env['SQL_DB_NAME']?.trim() || undefined;
  const user = options?.preferAdminCredentials
    ? env['SQL_ADMIN_USER']?.trim() || env['SQL_USER']?.trim() || undefined
    : env['SQL_USER']?.trim() || undefined;
  const password = options?.preferAdminCredentials
    ? env['SQL_ADMIN_PASSWORD'] ?? env['SQL_PASSWORD'] ?? undefined
    : env['SQL_PASSWORD'] ?? undefined;

  const isUnixSocket = Boolean(host && host.startsWith('/'));
  const isSupabaseHost = Boolean(
    host && host.toLowerCase().includes('.supabase.'),
  );
  const port = isUnixSocket ? undefined : parsePort(env['SQL_PORT']);
  const ssl = resolveSslConfig(host, env);

  return {
    host,
    port,
    user,
    password: password && password.length > 0 ? password : undefined,
    database,
    ssl,
    isUnixSocket,
    isSupabaseHost,
  };
}

export function getSafePostgresErrorSummary(error: unknown): string {
  if (!error || typeof error !== 'object') {
    return 'Unknown database error';
  }
  const code =
    'code' in error && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const message =
    'message' in error && typeof (error as { message?: unknown }).message === 'string'
      ? (error as { message: string }).message
      : 'Database operation failed';

  // Strip any URI-like credential segments defensively before logging.
  const scrubbed = message.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[redacted-db-uri]');
  return code ? `[${code}] ${scrubbed}` : scrubbed;
}
