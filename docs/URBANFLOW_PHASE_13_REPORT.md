# UrbanFlow — Phase 13 Production Reliability, Multi-City Validation & Operational Readiness Report

**Report Timestamp:** 2026-12-17  
**Platform Baseline:** React 19 + TypeScript + Vite + Tailwind CSS · Leaflet + Recharts · Node.js + Express · WebSocket `/ws/traffic` (`2.0-delta`) · Cloud SQL PostgreSQL (27 tables, 67 B-tree indexes via Drizzle ORM) · Firebase Authentication  
**Operational Network Preserved:** Bhopal (`bhopal`, `14` intersections, `20` road segments, `5` arterial corridors, `5` regional zones)  
**Target Environment Context:**
- Development URL: `https://ais-dev-js7xlrw7nuu6qmfl4s2pff-337432683639.asia-southeast1.run.app`
- Shared Preview URL: `https://ais-pre-js7xlrw7nuu6qmfl4s2pff-337432683639.asia-southeast1.run.app`
- Configured Operator Account Reference: `krsahilara@gmail.com`

---

## 1. Executive Summary & Readiness Verdict

Phase 13 hardened UrbanFlow across client fetch timeouts, Firebase ID token expiration/revocation handling, WebSocket `2.0-delta` reconnect jitter and out-of-order/duplicate/gap protection, explicit stale-telemetry UI warnings, multi-city isolation validation across three independent cities, Cloud SQL pool & rollback resilience, repeatable multi-scale performance benchmarks (`14`, `50`, `100`, `250` intersections), and centralized Phase 13G production readiness reporting.

**Overall Readiness Verdict:**
- **Software Platform & Real-Time Pipeline:** `VERIFIED` for controlled Bhopal shadow-mode and simulation pilot demonstrations, with strict physical hardware safety locks (`SAFETY_BLOCK`) preserved across all routes, validators, database schemas, and operator interfaces.
- **Traffic & Sensor Feeds:** `SIMULATED` (and `IMPORTED_DATASET` / `SAMPLE_TEST_MODE` where explicitly labeled); live municipal CCTV and ATC/SCATS/UTMC street controller hardware remain intentionally unconfigured (`BLOCKED FOR SAFETY`).
- **Items Requiring Operator Action / External Infrastructure:** Interactive browser Google OAuth popup flow (`MANUAL VERIFICATION REQUIRED`), non-production `pg_dump`/`pg_restore` staging restore drill (`NOT RUN` — `pg_dump` binary not installed in runtime container), and headless browser pixel-layout verification (`NOT RUN` — Chromium/Playwright binaries not installed in runtime container).

---

## 2. Phase 13 Scope & Non-Negotiable Preservation Checklist

| Baseline Asset | Status | Measured Verification |
|---|---|---|
| Modules 1–12 Functionality | Preserved | All 11 TypeScript suites + Python `unittest` passed (`0` regressions) |
| Bhopal Operational Topology | Preserved | `bhopal` remains sole operational city (`14` nodes, `20` segments, `5` corridors, `5` zones) |
| Cloud SQL PostgreSQL Schema | Preserved | `27` public tables, `67` B-tree indexes verified live; zero destructive DDL executed |
| Firebase Authentication Layer | Preserved | No auth bypasses; ID tokens verified server-side via Firebase Admin SDK |
| Physical Hardware Safety Lock | Preserved | `SAFETY_BLOCK:` enforced (`403`) on any attempt to actuate physical roadside signals |
| Backwards-Compatible Health Shape | Preserved | `/api/operations/health` maintains `subsystems.length === 9` with additive `operationalReadiness` |

---

## 3. System-Wide Reliability Audit & Hardening (Phase 13A)

Key reliability hardening implemented and verified in this phase:
1. **Bounded Request Timeouts (`src/lib/firebase.ts`, `src/services/api.ts`):**
   - `authFetch` now wraps `fetch(...)` with an `AbortController` timer (`15,000 ms` default, `30,000 ms` for pilot report generation), forwarding caller abort signals and always clearing timers in `finally`.
   - Added `fetchWithTimeout` (`DEFAULT_API_TIMEOUT_MS = 15_000`, `HEAVY_COMPUTE_TIMEOUT_MS = 60_000`) and routed unauthenticated `src/services/api.ts` HTTP requests through it.
2. **Firebase Token Expiry & Revocation Differentiation (`src/middleware/auth.ts`, `src/lib/firebase.ts`, `server.ts`):**
   - `requireAuth` distinguishes `auth/id-token-expired` (`code: 'TOKEN_EXPIRED'`), `auth/id-token-revoked` (`code: 'TOKEN_REVOKED'`), and invalid tokens (`code: 'TOKEN_INVALID'`) while avoiding raw JWT logging.
   - WebSocket `authenticate` frame handler in `server.ts` maps expired/revoked tokens to structured `auth_result` errors (`TOKEN_EXPIRED` / `TOKEN_REVOKED`).
3. **Graceful Server Cleanup (`server.ts`):**
   - `gracefulShutdown` stops the 1 Hz simulation ticker and WS heartbeat timer, closes active sockets cleanly, and clears `sessions`, `sessionDeltaStates`, `wsSessionMap`, `wsClientMetaMap`, and `wsAliveMap` before draining the PostgreSQL pool.
4. **Dynamic City Corridor Binding (`src/pages/PilotOperationsPage.tsx`, `server.ts`):**
   - `SandboxSession` and `broadcastSessionSnapshot` in `server.ts` are parameterized by `session.cityId` instead of hardcoded `'bhopal'`.
   - `PilotOperationsPage` resolves corridors dynamically through `CITY_REGISTRY` rather than importing static `BHOPAL_CORRIDORS`.

---

## 4. WebSocket `2.0-delta` Protocol & Reconnection Lifecycle (Phase 13B)

- **Jittered Exponential Backoff (`src/hooks/useUrbanFlow.ts`):**
  - `computeReconnectDelayMs(attempt)` preserves deterministic base exponential steps (`1000 -> 2000 -> 4000 -> 8000 -> 15000 -> 15000 ms`) when called without jitter (preserving Module 8/1 contract tests) and applies symmetric `±25%` jitter (`computeReconnectDelayMs(attempt, Math.random())`) in live browser reconnect scheduling bounded within `[500 ms, 15,000 ms]`.
- **Distinct Delta Failure Taxonomy (`src/realtime/deltaProtocol.ts`, `src/hooks/useUrbanFlow.ts`):**
  - Extended `DeltaApplyResult` with `kind?: 'no_base' | 'version_mismatch' | 'city_mismatch' | 'duplicate' | 'out_of_order' | 'gap' | 'tick_mismatch'`.
  - Duplicate deltas confirm liveness without triggering resync storms; stale out-of-order frames are discarded cleanly without corrupting state; sequence gaps (`gap`), base loss (`no_base`), city mismatches (`city_mismatch`), or version mismatches immediately issue `request_resync`.
- **Monotonic HTTP Fallback & Stale Telemetry Guard (`src/hooks/useUrbanFlow.ts`, `src/components/CommandShell.tsx`):**
  - HTTP polling fallback ignores backward simulation ticks when WebSocket drops, while a 1-second freshness monitor flags `isTelemetryStale` after `6.5s` without fresh updates (`STALE TELEMETRY ({age}s)` `role="status"` indicator in `CommandShell`).
- **Live Port 3000 Verification:**
  - 5 concurrent `2.0-delta` subscribers measured `284,588 B` initial snapshot -> `17,676 B` live delta (`-93.79%` bandwidth savings in live tick run; `271,743 B -> 86,914 B` `-68.02%` in earlier load run), `request_resync` recovery verified, reconnect latency `11.84–28.3 ms`, legacy `snapshot` protocol compatibility verified, invalid `cityId` rejected with WebSocket close `1008`, `>64 KB` payload rejected with close `1009`, and malformed auth tokens rejected cleanly.

---

## 5. Multi-City Isolation & Validation (Phase 13C)

To verify multi-city isolation without modifying Bhopal production behavior or leaking synthetic test cities into public APIs:
- Created `/src/cities/syntheticTestCities.ts` containing:
  - **`indore-test`** (`Indore (Synthetic Validation Fixture)`, 6 connected intersections, 7 segments, 2 corridors, 2 regional zones, `isOperational: false`, `dataSource: 'SAMPLE_TEST_MODE'`).
  - **`jaipur-test`** (`Jaipur (Synthetic Validation Fixture)`, 6 connected intersections, 7 segments, 2 corridors, 2 regional zones, `isOperational: false`, `dataSource: 'SAMPLE_TEST_MODE'`).
- Both synthetic fixtures are strictly validated via `validateCityNetworkDefinition` and are **not** registered in the production `CITY_REGISTRY` singleton.
- **Measured Isolation Results (`verify_phase13_production_reliability.ts` Check 3):**
  - `GET /api/v1/cities` returned strictly `['bhopal']`; `/api/v1/cities/indore-test/network` and `/api/v1/cities/jaipur-test/network` returned `404`.
  - Three independent `UrbanFlowSimulationEngine` instances (`bhopal` 14J, `indore-test` 6J, `jaipur-test` 6J) executed 25 concurrent ticks with a full segment closure (`seg-ind-lig-palasia`) and emergency dispatch (`INDORE-AMB-01`) injected into `indore-test` only.
  - `bhopal` snapshot matched a parallel reference `bhopal` simulation (`0` behavioral drift; `0` closures/emergencies leaked), `jaipur-test` recorded `0` closures/emergencies, and A* routing rerouted cleanly around `seg-ind-lig-palasia` inside `indore-test` only.

---

## 6. Firebase Authentication & RBAC Audit (Phase 13D)

- **Automated Verification (`VERIFIED`):**
  - Missing Authorization header and malformed/invalid Bearer JWTs returned HTTP `401` across all protected persistence, operations, and pilot routes (`/api/db/state`, `/api/operations/alerts`, `/api/operations/audit`, `/api/operations/thresholds`, `/api/pilot/incidents`, `/api/pilot/reviews`, `/api/pilot/configs`).
  - Cross-operator IDOR ownership (`WHERE user_id = actor.id`) and `admin`-only restrictions (`/api/operations/thresholds` `PUT`, `/api/pilot/configs` `POST`) verified in `verify_urbanflow.ts`, `verify_operations.ts`, and `verify_pilot_operations.ts`.
  - `requireAuth` error differentiation (`TOKEN_EXPIRED`, `TOKEN_REVOKED`, `TOKEN_INVALID`) verified statically and on malformed tokens.
- **Interactive Browser Auth (`MANUAL VERIFICATION REQUIRED`):**
  - Interactive Google OAuth popup sign-in/sign-out for `krsahilara@gmail.com` against live Google identity servers cannot be executed inside a headless container without user browser interaction and is explicitly tagged `MANUAL VERIFICATION REQUIRED` in the Operations UI readiness matrix and this report.

---

## 7. Cloud SQL PostgreSQL Backup & Recovery Readiness (Phase 13E)

- **Live Database Resilience (`VERIFIED`):**
  - Read-only connectivity probe succeeded (`27` public tables, `67` B-tree indexes, `WAL = replica`, DB size `~10.33 MB`).
  - `10` parallel concurrent read probes completed in `76.23–112.52 ms` with `0` errors.
  - Explicit `BEGIN -> INSERT INTO audit_logs -> ROLLBACK` transactional test verified zero leaked rows after rollback (`count = 0`).
  - Intentional SQL syntax/missing-table error recovered cleanly on the very next pooled query (`SELECT 1 AS ok`).
- **Non-Production Restore Drill (`NOT RUN` — Honest Runtime Disclosure):**
  - Runtime probe `pg_dump --version` in `src/operations/backupRecovery.ts` accurately detected `pgDumpBinaryAvailable: false` (`pg_dump`/`pg_restore` PostgreSQL client binaries are absent from this application runtime container, and provisioning/dropping temporary Cloud SQL instances requires external GCP privileges).
  - Consequently, `/api/operations/backup-readiness` and `OperationsPage` report `nonProdRestoreDrillStatus: 'NOT RUN'` with the exact reason rather than faking a restore verification.
- **Runbook Additions (`docs/OPERATIONS_AND_BACKUP_RUNBOOK.md` & `OperationsPage.tsx`):**
  - Documented `2–5 minute` cutover downtime expectation, ephemeral in-memory simulation state loss caveats, and mandatory two-person human approval gates prior to any failover or restoration.

---

## 8. Deterministic Multi-Scale & Concurrency Benchmarks (Phase 13F)

### 8.1 Multi-Scale Simulation & `2.0-delta` Benchmark (14, 50, 100, 250 Intersections)

*(Executed identically in `tests/verify_phase13_production_reliability.ts` across 15 simulation ticks per scale tier using real Bhopal `14`-node topology and synthetic grid fixtures `50`/`100`/`250`)*

| Intersections | Segments | Avg Vehicles | Phase 12 Tick Avg / P95 (ms) | Phase 13 Tick Avg / P95 (ms) | Full Snapshot (Bytes) | Avg Delta (Bytes) | Bandwidth Savings (%) | Process RSS (MB) | Safety Violations |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **14 (Bhopal)** | 20 | 72 | 8.23 / 69.64 | **1.17 / 5.22** | 158,586 | 31,129 | **80.37%** | 260.64 | 0 |
| **50 (Synthetic)** | 85 | 247 | 8.41 / 23.38 | **3.30 / 8.78** | 472,607 | 70,986 | **84.98%** | 256.18 | 0 |
| **100 (Synthetic)** | 180 | 499 | 20.44 / 49.85 | **21.34 / 77.02** | 903,114 | 134,634 | **85.09%** | 268.32 | 0 |
| **250 (Synthetic)** | 468 | 1,237 | 87.99 / 134.58 | **75.97 / 118.18** | 2,249,625 | 294,252 | **86.92%** | 298.89 | 0 |

### 8.2 Live Concurrent API & WebSocket Telemetry Measurements

- **Concurrent HTTP API Load (`30` mixed requests across `/api/health`, `/api/v1/cities*`, `/api/operations/*`):**
  - P50: `54.55–101.76 ms` | P95: `88.34–194.85 ms` | P99: `88.76–196.63 ms` | 5xx Error Rate: `0%` (`0/30`).
- **Live Server WebSocket `2.0-delta` (`5` concurrent subscribers on port 3000):**
  - Snapshot -> Delta Reduction: `284,588 B -> 17,676 B` (`-93.79%`) | Reconnect Time: `11.84–28.3 ms`.
- **Cloud SQL Parallel Read Probe (`10` concurrent queries):** `76.23–86.08 ms` total batch latency (`0` errors).

### 8.3 Phase 12 vs Phase 13 Comparison Summary
- **Observability:** Added `apiP99LatencyMs` across sampling ring buffer, `aggregates`, `node_runtime` subsystem metrics, and `OperationsPage` KPI strip; added `operationalReadiness` provenance matrix (`6` explicit status checks).
- **WebSocket Reliability:** Added duplicate/out-of-order/gap discrimination, monotonic HTTP fallback guard, explicit stale telemetry UI warning (`STALE TELEMETRY ({age}s)`), and runtime jittered backoff (`±25%`) without breaking deterministic base backoff tests.
- **250-Node Performance:** `75.97 ms` avg / `118.18 ms` P95 tick execution (well under the `1,000 ms` 1 Hz tick budget), `86.92%` WS payload compression, `0` safety violations across all scale tiers.

---

## 9. Operations UI Production Readiness Matrix (Phase 13G)

Updated `/src/pages/OperationsPage.tsx` and `/src/operations/telemetryMonitor.ts` while preserving existing page structure:
- Added **Production Readiness & Provenance Matrix** inside the `System Health` tab displaying active city (`bhopal`), active WS protocol (`2.0-delta`), deltas sent, bandwidth savings %, data freshness (s), and color-coded status tags (`VERIFIED`, `SIMULATED`, `MANUAL VERIFICATION REQUIRED`, `UNAVAILABLE`, `BLOCKED FOR SAFETY`).
- Upgraded top KPI card to show **API P95 / P99 Latency**.
- Upgraded `Backup & Recovery` tab to display `nonProdRestoreDrillStatus` (`NOT RUN` + exact container reason), downtime windows, data-loss limitations, and human approval prerequisites.

---

## 10. Security, Secret Scrubbing & Safety Lock Verification (Phase 13H)

- Verified `sanitizeOperationalText` and `sanitizeOperationalMetadata` strip `Bearer` tokens, JWT strings, PostgreSQL URI passwords, `password`, `cookie`, and `apiKey` fields cleanly.
- Verified malformed city parameters and SQLi payloads (`bhopal' OR 1=1--`) return `400` without database error leakage.
- Verified `validatePilotConfigPayload` and `validateRecommendationReviewPayload` reject physical hardware actuation (`operatingMode: 'physical_live'`, `physicalHardwareLocked: false`, `decision: 'physical_hardware'`, `actuatePhysicalSignal: true`) with `SAFETY_BLOCK:` (`403`).
- Verified security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`), `64 KB` WS payload cap (`1009`), and sliding-window rate limiting (`429` + `Retry-After`).

---

## 11. UI, Accessibility, Error States & Responsive Verification (Phase 13I)

- **Code & Static Verification (`VERIFIED`):**
  - `CommandShell.tsx` surfaces explicit `STALE TELEMETRY ({age}s)` (`role="status"`, `aria-live="polite"`) when live updates pause, uses `overflow-x-clip` to avoid horizontal scrollbars while keeping sticky desktop navigation intact down to `390px` viewports, and maintains `aria-current="page"` and focus-visible rings on nav items.
  - Zero `window.alert(...)` or `window.open(...)` calls across modified React modules; `ErrorBoundary` isolates every section in `App.tsx`.
  - All TypeScript (`npx tsc --noEmit`), Vite production build (`compile_applet`), and ESLint (`lint_applet`) gates verified clean.
- **Visual Headless Browser Check (`NOT RUN` — Honest Disclosure):**
  - Verified via container inspection (`which chromium chromium-browser google-chrome`) that headless Chromium/Playwright binaries are not installed in this environment. Visual pixel inspection across `390×844`–`1920×1080` in a real browser remains `NOT RUN` in headless automation and should be confirmed interactively via the Dev Preview URL.

---

## 12. Full Regression Suite Results (Phase 13J)

| Test Suite | Result | Checks Passed |
|---|---|---|
| `tests/verify_urbanflow.ts` | PASS | `13 / 13` |
| `tests/verify_cv_pipeline.ts` | PASS | `7 / 7` |
| `tests/verify_predictive_control.ts` | PASS | `11 / 11` |
| `tests/verify_explainable_optimization.ts` | PASS | `10 / 10` |
| `tests/verify_cooperative_coordination.ts` | PASS | `13 / 13` |
| `tests/verify_digital_twin.ts` | PASS | `8 / 8` |
| `tests/verify_operations.ts` | PASS | `7 / 7` |
| `tests/verify_pilot_operations.ts` | PASS | `5 / 5` |
| `tests/verify_production_readiness.ts` | PASS | `8 / 8` |
| `tests/verify_phase12_multicity_delta.ts` | PASS | `7 / 7` |
| `tests/verify_phase13_production_reliability.ts` | PASS | `7 / 7` |
| `python3 -m unittest discover -s backend/tests -v` | PASS | `7 / 7` |
| **Total Automated Checks** | **PASS** | **`103 / 103`** |

---

## 13. Honest Classification & Known Limitations

| Area | Tag | Detail |
|---|---|---|
| Multi-City Registry, Delta Protocol, Bhopal Engine, Security, DB Pool & Rollback | `VERIFIED` | Backed by 103 automated assertions, live port 3000 HTTP/WS probes, and live PostgreSQL probes |
| Traffic Flows, Vehicle Probes, Green-Wave & Queue Metrics | `SIMULATED` | Generated by UrbanFlow simulation engine (or `SAMPLE_TEST_MODE` for non-operational synthetic benchmarks) |
| Interactive Google OAuth Sign-In (`krsahilara@gmail.com`) | `MANUAL VERIFICATION REQUIRED` | Requires human browser OAuth popup flow against Google Identity services |
| Non-Production `pg_dump` / `pg_restore` Drill | `NOT RUN` | `pg_dump`/`pg_restore` binaries unavailable inside application runtime container; staging DB provisioning external |
| Headless Chromium Visual Layout Audit | `NOT RUN` | Chromium/Playwright binaries unavailable in container; static JSX/CSS/a11y checks verified |
| Physical Street Signal Controller Actuation | `BLOCKED FOR SAFETY` | Hard-locked (`SAFETY_BLOCK`) pending municipal ATC/SCATS/UTMC hardware integration & field certification |

---

## 14. Operational & Deployment Checklist Before Real Bhopal Pilot

1. Verify automated Cloud SQL daily backups and continuous WAL PITR retention (`>= 7 days`) in the target GCP project and execute one non-production `pg_dump` -> `pg_restore` staging drill using Cloud Shell.
2. Perform interactive Google OAuth sign-in verification in browser on both Dev and Shared URLs (`krsahilara@gmail.com`) and verify `admin` vs `operator` role assignments in `users`.
3. Visually verify responsive layout and Leaflet Bhopal map rendering across `390×844`, `768×1024`, and `1440×900` viewports in Chrome/Edge.
4. Keep `operatingMode` locked to `shadow_mode` or `simulation_only` until external CCTV feeds and certified municipal ATC hardware interfaces are integrated.

---

## 15–18. Changed Artifacts & Architectural Summary

- **Backend & Real-Time:** `server.ts`, `src/middleware/auth.ts`, `src/realtime/deltaProtocol.ts`, `src/operations/types.ts`, `src/operations/telemetryMonitor.ts`, `src/operations/backupRecovery.ts`
- **Multi-City Test Fixtures:** `src/cities/syntheticTestCities.ts` (`indore-test`, `jaipur-test`, `buildScaledSyntheticCityDefinition` — strictly non-operational)
- **Frontend & Client Reliability:** `src/lib/firebase.ts`, `src/services/api.ts`, `src/hooks/useUrbanFlow.ts`, `src/components/CommandShell.tsx`, `src/App.tsx`, `src/pages/PilotOperationsPage.tsx`, `src/pages/OperationsPage.tsx`
- **Documentation & Verification:** `docs/OPERATIONS_AND_BACKUP_RUNBOOK.md`, `docs/URBANFLOW_PHASE_13_REPORT.md`, `tests/verify_phase13_production_reliability.ts`
