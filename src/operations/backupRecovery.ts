import { pool } from '../db/index.ts';
import type { BackupReadinessReport } from './types.ts';

/**
 * Performs a safe, strictly READ-ONLY Cloud SQL PostgreSQL metadata probe.
 * Never mutates, truncates, or resets production data.
 */
export async function getBackupReadinessReport(): Promise<BackupReadinessReport> {
  const checkedAtIso = new Date().toISOString();
  const databaseConfigured = Boolean(process.env['SQL_HOST'] && process.env['SQL_DB_NAME']);

  const baseDocs = {
    rpoTargetMinutes: 15,
    rtoTargetMinutes: 30,
    cadenceDescription:
      'Target operational policy: Automated daily Cloud SQL full snapshot + continuous WAL Point-in-Time Recovery (PITR) retention >= 7 days.',
    targetCaveat:
      'RPO <= 15m and RTO <= 30m are architectural operational targets — NOT guarantees until a Cloud SQL backup schedule and non-production restore drill have been verified in your target GCP project.',
    nonProductionRestoreRunbook: [
      '1. Never execute restore/reset drills against the live production database.',
      '2. Export a read-only consistent snapshot via pg_dump --format=custom --no-owner -f urbanflow_verify.dump.',
      '3. Provision an isolated staging Cloud SQL instance or temporary database (e.g., urbanflow_restore_drill).',
      '4. Run pg_restore --dbname=urbanflow_restore_drill urbanflow_verify.dump and verify row counts on users, traffic_datasets, calibration_experiments, operational_alerts, and audit_logs.',
      '5. Verify Drizzle schema parity and drop only the isolated restore-drill database upon sign-off.',
    ],
  };

  if (!databaseConfigured) {
    return {
      checkedAtIso,
      databaseConfigured: false,
      readOnlyProbeSucceeded: false,
      databaseName: null,
      postgresVersion: null,
      databaseSizeBytes: null,
      inRecoveryMode: null,
      activeConnections: null,
      commitsTotal: null,
      rollbacksTotal: null,
      walLevel: null,
      walLevelNotice: 'Database environment variables are not configured.',
      probeWarning: 'SQL_HOST or SQL_DB_NAME not set.',
      ...baseDocs,
    };
  }

  try {
    const dbMeta = await pool.query<{
      db_name: string;
      pg_version: string;
      db_size_bytes: string;
      in_recovery: boolean;
    }>(`
      SELECT
        current_database() AS db_name,
        version() AS pg_version,
        pg_database_size(current_database())::text AS db_size_bytes,
        pg_is_in_recovery() AS in_recovery
    `);

    const statRes = await pool.query<{
      numbackends: number;
      xact_commit: string;
      xact_rollback: string;
    }>(`
      SELECT numbackends, xact_commit::text, xact_rollback::text
      FROM pg_stat_database
      WHERE datname = current_database()
      LIMIT 1
    `);

    let walLevel: string | null = null;
    let walLevelNotice = 'WAL replication status queried read-only.';
    try {
      const walRes = await pool.query<{ wal_level: string }>('SHOW wal_level');
      walLevel = walRes.rows[0]?.wal_level ?? null;
    } catch {
      walLevelNotice =
        'SHOW wal_level requires elevated Cloud SQL role; PITR must be verified via GCP Cloud SQL console.';
    }

    const row = dbMeta.rows[0];
    const stats = statRes.rows[0];

    return {
      checkedAtIso,
      databaseConfigured: true,
      readOnlyProbeSucceeded: true,
      databaseName: row?.db_name ?? null,
      postgresVersion: row?.pg_version ? row.pg_version.split(' on ')[0] : null,
      databaseSizeBytes: row?.db_size_bytes ? Number(row.db_size_bytes) : null,
      inRecoveryMode: row?.in_recovery ?? null,
      activeConnections: stats ? Number(stats.numbackends) : null,
      commitsTotal: stats ? Number(stats.xact_commit) : null,
      rollbacksTotal: stats ? Number(stats.xact_rollback) : null,
      walLevel,
      walLevelNotice,
      probeWarning: null,
      ...baseDocs,
    };
  } catch (error: unknown) {
    return {
      checkedAtIso,
      databaseConfigured: true,
      readOnlyProbeSucceeded: false,
      databaseName: process.env['SQL_DB_NAME'] ?? null,
      postgresVersion: null,
      databaseSizeBytes: null,
      inRecoveryMode: null,
      activeConnections: null,
      commitsTotal: null,
      rollbacksTotal: null,
      walLevel: null,
      walLevelNotice: 'Read-only backup readiness probe could not query PostgreSQL catalog.',
      probeWarning: error instanceof Error ? error.message : 'Database probe failed',
      ...baseDocs,
    };
  }
}
