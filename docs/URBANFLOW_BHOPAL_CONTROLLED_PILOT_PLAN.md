# UrbanFlow — Bhopal Controlled Shadow-Mode Pilot Deployment Plan

**Document Status:** Pilot Governance Specification (Non-Actuating Shadow Mode)  
**Target City & Network:** Bhopal (`bhopal` — `14` intersections, `20` road segments, `5` arterial corridors, `5` regional zones)  
**Hardware Safety Policy:** `SAFETY_BLOCK` permanently active — roadside traffic signal hardware actuation is prohibited (`BLOCKED FOR SAFETY`).

---

## 1. Pilot Scope & Mode Separation (Modes A–E)

To eliminate ambiguity between simulation, historical dataset replay, and municipal field hardware control, UrbanFlow enforces five strictly separated operating modes:

| Mode | Name | Data Source | Controller Target | Pilot Status |
|---|---|---|---|---|
| **Mode A** | **Simulation Sandbox** | Deterministic Poisson + BPR traffic engine (`SIMULATED`) | Virtual sandbox session (`X-UrbanFlow-Sandbox-Id`) | **Active / Ready** |
| **Mode B** | **Imported Dataset Digital Twin** | Validated CSV / GeoJSON operator uploads (`IMPORTED_DATASET`) | Historical calibration & drift evaluation | **Active / Ready** |
| **Mode C** | **Non-Actuating Shadow Mode** | Operator-approved Bhopal corridor configs + advisory telemetry | Logs recommendations & counterfactual metrics to Cloud SQL | **Primary Controlled Pilot Mode** |
| **Mode D** | **Offline Computer Vision Replay** | Uploaded/local corridor video frames via CV inference pipeline (`REAL_CV_INFERENCE`) | Junction count/queue estimation with automatic stale fallback | **Optional / Opt-In Validation** |
| **Mode E** | **Physical Roadside ATC Actuation** | Direct write commands to SCATS/UTMC/local signal cabinets | Live street signal relays | **BLOCKED FOR SAFETY (`403 SAFETY_BLOCK`)** |

**Controlled Bhopal Pilot Geographic Scope:**
- **Primary Shadow Corridor:** Hoshangabad Road / Board Office Spine (`board-office`, `mp-nagar-zone1`, `habibganj-naka`, `bittan-market`, `aiims-bhopal`).
- **Secondary Monitoring Network:** Remaining `9` intersections across New Market, VIP Road / Upper Lake, Link Road-1, Hamidia Road, and BHEL corridors (`14` total junctions).

---

## 2. Operator & Municipal Stakeholder Roles

| Role | Identity Mapping | Responsibilities & Boundaries |
|---|---|---|
| **Platform Admin (`admin`)** | Cloud SQL `users.role = 'admin'` | Manages `pilot_configs`, alert threshold policies (`/api/operations/thresholds`), cross-operator audit inspection, and backup/restore change approvals. |
| **Traffic Operations Engineer (`operator`)** | Cloud SQL `users.role = 'operator'` | Reviews live Map/Twin/XAI recommendations, logs `traffic_incidents`, submits shadow-mode `recommendation_reviews`, generates pilot summary reports. |
| **Municipal Traffic Observer (Read-Only)** | Unauthenticated preview or read-only briefing | Inspects Bhopal GIS map, telemetry provenance banners, and exported PDF/Markdown pilot reports; cannot mutate Cloud SQL records or configs. |
| **Two-Person Infrastructure Gate** | Platform Admin + Municipal Supervisor | Mandatory two-person sign-off prior to any non-production backup restore drill, database failover, or pilot window extension. |

---

## 3. Data Provenance & Integrity Rules

1. Every UI card, API response, and pilot report must disclose its exact provenance tag (`VERIFIED`, `SIMULATED`, `IMPORTED_DATASET`, `MANUAL VERIFICATION REQUIRED`, `NOT RUN`, `UNAVAILABLE`, `BLOCKED FOR SAFETY`).
2. `REAL_CV_INFERENCE` packets older than the configured staleness threshold are automatically rejected (`totalRejectedPackets`) and seamlessly fall back to simulation (`SIMULATED`) without dropping intersection control stability.
3. No unvalidated municipal feed or synthetic fixture (`indore-test`, `jaipur-test`) may be registered into the operational `CITY_REGISTRY` during the Bhopal pilot.

---

## 4. Network, Infrastructure & Hosting Baseline

- **Runtime:** Single-instance Node.js 22 + Express + WebSocket (`/ws/traffic`, `2.0-delta`) on port `3000` (Cloud Run with sticky sessions enabled if scaled behind HTTPS load balancer).
- **Database:** Google Cloud SQL for PostgreSQL via Drizzle ORM (`27` tables, `67` B-tree indexes), parameterized queries only, strict server-side `user_id` isolation.
- **Identity:** Firebase Authentication (Google OAuth Sign-In) with Admin SDK server-side token validation on every `/api/db/*`, `/api/operations/*` (admin/operator), and `/api/pilot/*` route.
- **Python CV Sidecar (Optional Mode D):** `backend/` FastAPI / YOLOv8 service isolated behind explicit operator uploads; unavailable CV workers gracefully degrade without impacting Express uptime.

---

## 5. Pre-Pilot Onboarding & Human Verification Gates

Before initiating a supervised Bhopal shadow-mode observation window, operators must complete all four mandatory pre-pilot gates:
1. **Interactive OAuth Check (`14B`):** Sign in via Google OAuth (`krsahilara@gmail.com` or designated municipal account) in Chrome/Edge on both Dev and Shared URLs, verify reload persistence, and trigger `Verify Server Auth & RBAC` in `Operations -> System Health`.
2. **Cloud SQL Backup & PITR Confirmation (`14C`):** Project Owner verifies automated daily backups and `>= 7 day` PITR retention in the GCP Cloud SQL Console, then executes one non-production `pg_dump` -> `urbanflow_restore_drill` restore from Cloud Shell with two-person sign-off.
3. **Browser Viewport Inspection (`14F`):** Visual inspection across `390×844`, `768×1024`, `1024×768`, `1440×900`, and `1920×1080` recorded in the `OperationsPage` checklist.
4. **Safety Lock Audit:** Confirm `POST /api/pilot/configs` rejects `physical_live` with HTTP `403 SAFETY_BLOCK`.

---

## 6. Monitoring, Telemetry & Alerting

- **5-Second Telemetry Ring Buffer:** Tracks API P50/P95/P99 latency, 5xx error rate, simulation tick duration, Cloud SQL pool & probe latency, RSS memory, CPU %, and WebSocket `2.0-delta` bandwidth savings.
- **Configurable Alert Rules (`operational_alerts`):** Alerts trigger automatically on `db_connectivity_failure`, `db_high_latency`, `ws_disconnect_spike`, `stale_telemetry`, `prediction_degradation`, `simulation_tick_delay`, `api_error_rate_spike`, and `cv_pipeline_error`.
- **Stale Stream Banner:** Browser automatically surfaces `STALE TELEMETRY ({age}s)` (`role="status"`) if WebSocket frames stall beyond `6.5s`.

---

## 7. Incident Response & Escalation Workflow

1. **Detection:** Operator receives alert in `Operations -> Alerts & Errors` or flags corridor anomaly in `Pilot Operations -> Traffic Incidents`.
2. **Triage & Ownership:** Operator creates/updates incident (`open` -> `investigating` -> `resolved`), assigns responsible engineer, and records resolution notes.
3. **Auditability:** All incident creations, status changes, alert acknowledgements, threshold updates, and shadow reviews write an immutable entry into Cloud SQL `audit_logs` with scrubbed payloads.
4. **Severity Escalation:** Critical DB connectivity loss or sustained >5% 5xx error rate requires pausing pilot shadow scoring and notifying Platform Admin immediately.

---

## 8. Data Retention, Backup & Recovery Controls

- **Target Policy (Requires GCP Verification):** Daily automated Cloud SQL full snapshot + continuous WAL PITR retention (`>= 7 days`); RPO target `<= 15m`, RTO target `<= 30m`.
- **Retention Hygiene:** Telemetry ring buffer keeps transient 10-minute in-memory trends; Cloud SQL retains `audit_logs`, `pilot_reports`, `traffic_incidents`, and `recommendation_reviews` across the pilot window.
- **Ephemeral Boundary:** Active simulation sandboxes exist in Express RAM (`MAX_SESSIONS = 32`, `20m` TTL) and do not survive server restarts.

---

## 9. Security Review & Abuse Boundaries

- Sliding-window rate limiting (`read`: 600/min, `write`: 240/min, `compute`: 30/min).
- WebSocket protections: `MAX_WS_CLIENTS = 64`, `MAX_WS_PER_SESSION = 8` (enforced both on initial handshake and `authenticate` upgrade), `64 KB` payload cap (`1009`), `256 KB` backpressure drop guard, and `30s` heartbeat reaper.
- Secret scrubbing strips Bearer JWTs, passwords, PostgreSQL connection strings, and API keys before persistence.
- No `window.alert`, no `window.open`, no SQL string concatenation.

---

## 10. Pilot Success Criteria vs Failure / Abort Criteria

| Category | Success Criteria (Pass Gate) | Failure / Immediate Pause Criteria |
|---|---|---|
| **Platform Stability** | Zero unhandled server crashes; 5xx API error rate `< 0.5%`; `2.0-delta` bandwidth savings `>= 60%`. | Sustained 5xx rate `>= 5%` or Cloud SQL outage `> 5 minutes`. |
| **Simulation & Twin Safety** | `0` conflicting green signal violations; `0` safety-lock bypasses. | Any signal conflict violation (`conflictingGreenViolations > 0`) or `SAFETY_BLOCK` regression. |
| **Operator Workflow** | Human operators successfully log incidents, review counterfactual timings, and export signed shadow reports. | Auth session loss preventing Cloud SQL writes or cross-operator data leakage. |
| **Honest Provenance** | Every report clearly marks simulated vs imported vs manual/unavailable states. | Any screen or export presenting simulated metrics as live municipal ATC data. |

---

## 11. Rollback & Safe Pause Procedure

1. Switch active `pilot_configs` record in `Pilot Operations` from `shadow_mode` to `simulation_only` (or deactivate pilot schedule).
2. Traffic engineers continue using existing municipal Bhopal fixed/local controller timings untouched — **zero field rollback needed because physical actuation is locked**.
3. If a software regression occurs on the Cloud Run deployment, roll back traffic 100% to the previous verified Cloud Run revision (`gcloud run services update-traffic`).
4. If Cloud SQL corruption occurs, halt writes and perform PITR clone recovery into a staging instance with two-person admin approval before DNS/env cutover.
