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
