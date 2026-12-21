import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pool } from '../db/index.ts';
import type { BackupReadinessReport } from './types.ts';

const execFileAsync = promisify(execFile);

async function probePgDumpAvailable(): Promise<boolean> {
  try {
    await execFileAsync('pg_dump', ['--version'], { timeout: 2000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Performs a safe, strictly READ-ONLY Cloud SQL PostgreSQL metadata probe.
 * Never mutates, truncates, or resets production data.
 */
export async function getBackupReadinessReport(): Promise<BackupReadinessReport> {
  const checkedAtIso = new Date().toISOString();
  const databaseConfigured = Boolean(process.env['SQL_HOST'] && process.env['SQL_DB_NAME']);
  const pgDumpAvailable = await probePgDumpAvailable();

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
    pgDumpBinaryAvailable: pgDumpAvailable,
    nonProdRestoreDrillStatus: 'NOT RUN' as const,
    nonProdRestoreDrillReason: pgDumpAvailable
      ? 'Requires explicit staging database provisioning and two-person human sign-off; read-only runtime probe does not create or drop Cloud SQL databases.'
      : 'pg_dump/pg_restore client binaries are unavailable in the application container runtime; execute backup export and non-production restore from Cloud Shell or GCP Cloud SQL Admin console.',
    backupConfigurationStatus: (databaseConfigured
      ? 'POLICY_DEFINED_ONLY'
      : 'UNCONFIGURED') as 'POLICY_DEFINED_ONLY' | 'UNCONFIGURED',
    lastVerifiedBackupStatus: 'UNAVAILABLE' as const,
    lastVerifiedBackupAtIso: null as string | null,
    pitrConfigurationStatus: 'UNAVAILABLE' as const,
    pitrRetentionDays: null as number | null,
    providerPermissionsStatus:
      'GCP Cloud SQL Admin API credentials are not bound in the runtime container; completed backup timestamps and automated PITR retention days cannot be verified from PostgreSQL SQL connections alone.',
    nonProductionRestoreChecklist: [
      {
        id: 'gcp-backup-check',
        label: 'Inspect GCP Cloud SQL automated backup schedule & 7-day PITR window in Cloud Console',
        requiresTwoPersonApproval: false,
        status: 'MANUAL VERIFICATION REQUIRED' as const,
      },
      {
        id: 'two-person-approval',
        label: 'Record two-person approval (Platform Admin + Traffic Control Supervisor) prior to drill',
        requiresTwoPersonApproval: true,
        status: 'MANUAL VERIFICATION REQUIRED' as const,
      },
      {
        id: 'pg-dump-export',
        label: 'Run read-only pg_dump --format=custom export from Cloud Shell',
        requiresTwoPersonApproval: false,
        status: 'NOT RUN' as const,
      },
      {
        id: 'staging-restore',
        label: 'Restore dump into isolated staging database (urbanflow_restore_drill) — never production',
        requiresTwoPersonApproval: true,
        status: 'NOT RUN' as const,
      },
      {
        id: 'row-count-parity',
        label: 'Verify 27-table Drizzle schema & row-count parity, then drop staging drill database',
        requiresTwoPersonApproval: false,
        status: 'NOT RUN' as const,
      },
    ],
    downtimeConsiderations: [
      'Full Cloud SQL instance clone or PITR restore provisions a separate standby instance first (zero impact on primary during clone), followed by DNS/connection cutover window (~2–5 min downtime).',
      'During cutover, write routes (/api/db/*, /api/pilot/*) pause briefly while read-only simulation sandbox state remains in Express memory.',
    ],
    dataLossLimitations: [
      'In-memory sandbox simulation state (active vehicle positions, unpersisted signal overrides) is ephemeral and NOT preserved across database failovers.',
      'Without verified GCP automated daily backups + PITR enabled in Cloud SQL Console, WAL point-in-time recovery window defaults to unverified.',
    ],
    humanApprovalPrerequisites: [
      'Require explicit two-person sign-off (Platform Admin + Traffic Control Supervisor) before promoting any staging restore or failing over primary SQL_HOST.',
      'Verify read-only count parity across all 27 tables before restoring operator write traffic.',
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
