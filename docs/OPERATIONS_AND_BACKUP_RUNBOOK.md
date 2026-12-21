# UrbanFlow Operations, Observability & Cloud SQL Backup/Recovery Runbook

## 1. Architecture & Persistence Boundary
- **Database:** Google Cloud SQL for PostgreSQL via Drizzle ORM (`src/db/schema.ts`) is the sole authoritative relational datastore (`27` indexed tables).
- **Identity & RBAC:** Firebase Authentication (`src/middleware/auth.ts`) verifies ID tokens on every protected route; Cloud SQL `users.role` (`admin` | `operator`) enforces administrative boundaries on alert thresholds, pilot scope configuration, and cross-operator audit visibility.
- **Physical Signal Hardware Safety Lock:** All operator recommendation reviews and pilot configurations remain strictly locked to `shadow_mode` or `simulation_only`. Physical municipal traffic controller actuation is blocked in validation (`src/validation/schemas.ts`), persistence (`src/db/queries.ts`), and UI (`src/pages/PilotOperationsPage.tsx`).

## 2. Central Telemetry, Scrubbed Error Tracking & Alerting
- **System Health (`GET /api/operations/health`):** Live measured checks across Node.js/Express, Cloud SQL pool/probe, Firebase Auth verifier, WebSocket server, Simulation engine, CV pipeline, Prediction engine, Cooperative coordination, and background timers.
- **Performance Trends (`GET /api/operations/metrics`):** 5-second circular ring buffer (120 samples) recording API P50/P95 latency, 5xx error rate, WebSocket connections/disconnects/reconnects, Cloud SQL latency/pool utilization, simulation tick duration, memory RSS, and CPU %.
- **Secret Scrubbing (`src/operations/telemetryMonitor.ts`):** `sanitizeOperationalText` and `sanitizeOperationalMetadata` strip `Bearer` tokens, JWT strings, `password`/`secret`/`apiKey`/`cookie` fields, private keys, and PostgreSQL connection passwords before persisting to `operational_errors` or `audit_logs`.

## 3. Cloud SQL Backup & Recovery Policy (Targets — Not Guarantees)
> **Important Caveat:** The RPO and RTO figures below represent **architectural operational targets**, **not guarantees**, until an automated GCP Cloud SQL backup schedule, WAL Point-in-Time Recovery (PITR), and a scheduled non-production restore drill have been verified in your target GCP environment.

- **RPO Target:** `<= 15 minutes` (via Cloud SQL automated daily full snapshots + continuous WAL archiving / PITR).
- **RTO Target:** `<= 30 minutes` (via Cloud SQL point-in-time clone or non-destructive restore to an isolated recovery instance).
- **Read-Only Health Probe (`GET /api/operations/backup-readiness`):** Queries PostgreSQL catalog read-only (`current_database()`, `version()`, `pg_database_size`, `pg_is_in_recovery()`, `pg_stat_database`, and `SHOW wal_level` when permitted). **Never deletes, truncates, or mutates production tables.**

### Non-Production Restore Verification Procedure
1. Never run restore or schema-reset drills against the live production database.
2. Take a consistent logical snapshot in read-only mode:
   `pg_dump --format=custom --no-owner -h $SQL_HOST -U $SQL_USER -d $SQL_DB_NAME -f urbanflow_verify.dump`
3. Provision an isolated non-production recovery database (e.g., `urbanflow_restore_drill`).
4. Restore into the isolated database:
   `pg_restore --dbname=urbanflow_restore_drill urbanflow_verify.dump`
5. Verify table parity across all `27` tables, inspect row counts (`users`, `traffic_datasets`, `calibration_experiments`, `operational_alerts`, `audit_logs`, `traffic_incidents`, `pilot_reports`), and validate Drizzle read queries before retiring the drill database.

### Downtime Expectations, Data-Loss Limitations & Human Approval Gates (Phase 13E)
- **Expected Cutover / Recovery Downtime:** Point-in-time recovery or instance promotion typically incurs `2–5 minutes` of connection cutover downtime (plus WAL replay duration proportional to write backlog) when repointing Cloud Run / Express `DATABASE_URL` or `SQL_HOST` to the recovered instance.
- **Data-Loss Limitations:**
  - Any in-memory simulation ticks, active WebSocket delta buffers, `telemetryMonitor` 5-second ring buffer samples, and transient rate-limiter counters not yet flushed to Cloud SQL will reset on process restart or DB cutover.
  - Transactions committed after the chosen Cloud SQL PITR timestamp are lost upon point-in-time rollback and must be reconciled from audit logs if required.
- **Explicit Human Approval Prerequisites:**
  - Production database failover, PITR clone promotion, or destructive SQL schema operations require **two-person sign-off** (Platform/DBA Lead + UrbanFlow Operations Admin) recorded in `audit_logs` or external change management ticket before execution.
  - Physical traffic controller actuation remains hard-locked (`SAFETY_BLOCK`) and is never restored or enabled by database recovery procedures.
- **Runtime Container Precondition:** In containers lacking PostgreSQL client binaries (`pg_dump` / `pg_restore`), `/api/operations/backup-readiness` explicitly reports `pgDumpBinaryAvailable: false` and `nonProdRestoreDrillStatus: 'NOT RUN'` rather than simulating a restore drill.

### Phase 14 Backup Configuration vs Verified Evidence Distinction
- **`backupConfigurationStatus`:** Reports `'POLICY_DEFINED_ONLY'` when DB env vars exist (policy targets are documented, not GCP-verified).
- **`lastVerifiedBackupStatus` & `pitrConfigurationStatus`:** Strictly report `'UNAVAILABLE'` (`lastVerifiedBackupAtIso: null`, `pitrRetentionDays: null`) because GCP Cloud SQL Admin API credentials are not bound inside the application container runtime.
- **`providerPermissionsStatus`:** Explains explicitly why completed GCP backups and PITR retention windows must be verified by a GCP Project Owner in the Cloud SQL Console.
- **`nonProductionRestoreChecklist`:** Surfaces the 5-step gate (GCP backup/PITR check, two-person approval gate, Cloud Shell `pg_dump`, isolated `urbanflow_restore_drill` restore, and 27-table parity check) as `'NOT RUN'` / `'MANUAL VERIFICATION REQUIRED'` until executed externally.

## 4. Phase 14 Human-Assisted Auth, RBAC & Multi-Viewport Verification
- **Server Auth & RBAC Endpoints (`Phase 14B`):**
  - `GET /api/operations/auth-session` (requires Firebase Bearer ID token via `requireAuth`): returns verified `uid`, `email`, Cloud SQL `role`, token `authTimeIso` / `expiresAtIso`, without echoing raw JWTs.
  - `GET /api/operations/admin-check` (requires `requireAuth`): returns `200` for `admin` accounts and `403` for `operator` accounts.
  - Operators can trigger **"Verify Server Auth & RBAC"** directly inside `Operations -> System Health` after completing interactive Google OAuth Sign-In (`MANUAL VERIFICATION REQUIRED`).
- **Multi-Viewport Browser Pass (`Phase 14F`):** Because headless Chromium/Playwright binaries are absent from the runtime container, operators perform and track visual layout checks (`390×844`, `768×1024`, `1024×768`, `1440×900`, `1920×1080`) using the persistent checklist in `Operations -> System Health`.


