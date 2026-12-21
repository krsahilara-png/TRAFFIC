# UrbanFlow — National Multi-City Expansion Readiness Architecture

**Baseline Architecture Preserved:** React 19 + TypeScript + Vite + Tailwind CSS · Leaflet + Recharts · Node.js + Express + WebSocket (`/ws/traffic` `2.0-delta`) · Cloud SQL PostgreSQL + Drizzle ORM (`27` tables, `67` indexes) · Firebase Authentication.  
**Infrastructure Scope Discipline:** Zero unrequested infrastructure dependencies (no Redis, Kafka, Kubernetes, or secondary databases added). All expansion capabilities below build cleanly atop the validated immutable `CityRegistry` and existing Express + Cloud SQL foundation.

---

## 1. City Onboarding & Configuration Lifecycle

Onboarding a new Indian city (e.g., Indore, Jaipur, Pune, Nagpur) follows a strict four-stage promotion pipeline without altering Bhopal runtime defaults:
1. **City Definition Authoring (`src/cities/`):** Define canonical `CityNetworkDefinition` containing `cityId` (`^[a-z0-9-]{2,32}$`), geographic `center` & `defaultZoom`, intersections (`approaches`, camera mount flags), bidirectional/directional `segments` with OSM waypoints, `corridors`, and `zones`.
2. **Pre-Registration Staging (`SAMPLE_TEST_MODE`):** Initially set `metadata.isOperational = false` and `metadata.dataSource = 'SAMPLE_TEST_MODE'` so the city can be stress-tested via unit/benchmark suites while remaining hidden from `/api/v1/cities`.
3. **Calibration & Shadow Validation:** Ingest municipal road counts/speeds via Digital Twin (`IMPORTED_DATASET`) and validate corridor timing convergence without impacting active operational cities.
4. **Operational Promotion:** Flip `metadata.isOperational = true` after GIS geometry accuracy, emergency routing reachability, and municipal authority sign-off complete.

---

## 2. Automated Network & Schema Validation

Every city registered into `CityRegistry` must pass `validateCityNetworkDefinition` at boot:
- **Topology Integrity:** No orphan segments, duplicate intersection/segment/corridor IDs, or broken `fromId`/`toId` graph references.
- **Coordinate Bounds:** Valid `[lat, lng]` pairs within Indian municipal bounds and realistic non-zero segment lengths (`lengthMeters >= 50`).
- **Corridor Connectivity:** Every corridor's ordered `intersectionIds` must traverse valid `segmentIds` to prevent silent failures in green-wave offset optimization.
- **Runtime Immutability:** `CityRegistry` freezes registered `CityNetworkDefinition` structures so runtime requests cannot mutate shared topology across cities.

---

## 3. Multi-Tenant RBAC & City-Scoped Administration

- **Current State:** `users.role` (`admin` | `operator`) enforces route-level permissions in `server.ts`, while persisted Cloud SQL tables scope operator data by `user_id`.
- **National Expansion Step (Incremental Drizzle Migration):** Add nullable/defaulted `city_id VARCHAR(32) DEFAULT 'bhopal'` and `allowed_cities JSONB` attributes on `users`, `pilot_configs`, `traffic_incidents`, `operational_alerts`, and `audit_logs` so municipal commissioners for City A cannot modify or view pilot configurations belonging to City B, while National Operations Super-Admins retain cross-city audit visibility.

---

## 4. Strict Runtime Isolation Guarantees

Verified in Phase 14D across concurrent `bhopal`, `indore-test`, and `jaipur-test` engines:
- **Engine Isolation:** Each `SandboxSession` holds an independent `UrbanFlowSimulationEngine` bound to its target `CityNetworkDefinition`.
- **WebSocket Delta Isolation:** `sessionDeltaStates` uses composite keys `${sessionKey}:${cityId}` and `broadcastSessionSnapshot` enforces strict `meta.cityId === sessionCityId` matching before emitting `simulation_delta` frames.
- **Route & Validation Isolation:** City-scoped endpoints (`/api/v1/cities/:cityId/*`) validate parameters via `validateCityIdParam`, reject non-operational or unknown cities (`400`/`404`, WS `CITY_NOT_FOUND`), and resolve routing graphs strictly from that city's lookup tables.

---

## 5. Indian GIS, Corridor & Traffic Signal Standards

- **Coordinate System & Geometry:** WGS84 (`EPSG:4326`) GeoJSON/OpenStreetMap polylines rendered in Leaflet (`BhopalMap.tsx` — ready to rename/parameterize cleanly by `network.center`, `defaultZoom`, and bounds padding).
- **Metric Standards:** Distances in meters/kilometers (`m`, `km`), speeds in `km/h`, queue densities in `veh/km`, and heterogeneous Indian fleet classes (`private` cars/autos, `two_wheeler`, `transit` buses, `emergency`).
- **Safety Interlocks:** Mandatory `YELLOW` -> `ALL_RED` clearance intervals and starvation prevention bounds enforced inside signal phase planners regardless of city size.

---

## 6. Localization & Multi-City Metric Conventions

- **Current State:** UI copy and labels are English-first (`en-IN`) using metric units (`km/h`, `m`, `s`) and `Asia/Kolkata` (IST) operational scheduling awareness.
- **Expansion Readiness:** City metadata cleanly stores display name, state/region, and zone descriptions outside algorithm code; string catalogs can be externalized per state municipal deployment (e.g., Hindi/Marathi/Gujarati labels) without modifying simulation or Drizzle schemas.

---

## 7. Infrastructure Capacity & Vertical Scaling Envelope

Measured directly in Phase 14E (`verify_phase14_pilot_readiness.ts` on Node.js 22):
- **14 nodes (Bhopal):** `1.12 ms` avg tick (`4.18 ms` P95), `158 KB` initial snapshot -> `31 KB` delta (`80.4%` savings).
- **50 nodes:** `4.74 ms` avg tick (`10.69 ms` P95), `473 KB` snapshot -> `71 KB` delta (`85.0%` savings).
- **100 nodes:** `11.58 ms` avg tick (`27.21 ms` P95), `903 KB` snapshot -> `135 KB` delta (`85.1%` savings).
- **250 nodes:** `42.84 ms` avg tick (`63.72 ms` P95), `2.25 MB` snapshot -> `294 KB` delta (`86.9%` savings), `~285 MB` RSS.
- **Scaling Boundary:** A single Express + Cloud SQL instance comfortably hosts a 250-intersection city under the `1,000 ms` 1 Hz budget. Multi-city scale beyond ~2–3 large concurrent 250-node cities uses **one Cloud Run service per city region** (isolated CPU/RAM & WS fan-out) backed by regional Cloud SQL databases — avoiding premature Redis/Kafka complexity until inter-city cross-border routing requires distributed event streaming.

---

## 8. Municipal ATC / CCTV Integration Patterns

- **CCTV / Edge CV Pattern:** Roadside edge inference appliances or central ICCC video nodes POST bounded `CameraTelemetryPacket` payloads (`intersectionId`, `cameraId`, counts, queue estimate, `capturedAtIso`) over HTTPS/mTLS. Stale or malformed packets fail closed to simulation/historical baselines.
- **ATC / SCATS / UTMC Pattern (Read-Only Shadow First):** Phase 1 integrations ingest signal phase telemetry read-only via a municipal adapter microservice into `signal_states` / Digital Twin comparison tables. Direct write-back to roadside cabinets remains disabled (`SAFETY_BLOCK`) until independent municipal certification and hardware watchdog relays exist.

---

## 9. Centralized Observability & City-Scoped SLO Alerting

- **Service-Level Targets (Advisory):** API P95 `< 250 ms`, 5xx error rate `< 0.5%`, simulation tick duration `< 250 ms` (`14–100` nodes) / `< 500 ms` (`250` nodes), WebSocket stale-stream rate `< 1%`.
- **Multi-City Expansion:** Tag `operational_alerts`, `operational_errors`, and `performance_telemetry` metrics with `cityId` so per-city SRE dashboards isolate noisy camera feeds in one municipality from healthy cities.

---

## 10. Zero-Downtime Deployment, Migrations & Rollback

- **Schema Governance:** Backward-compatible additive Drizzle PostgreSQL migrations only (`ADD COLUMN ... DEFAULT`, `CREATE INDEX CONCURRENTLY`); zero destructive column drops during active pilot windows.
- **Canary & Rollback:** Deploy new city definitions or API releases to a tagged Cloud Run revision at `0%` traffic, verify `/api/operations/health` + `/api/v1/cities` parity, shift traffic gradually (`10% -> 100%`), and maintain instant `1-click` traffic rollback to the prior revision.

---

## 11. Governance, Privacy & Audit Retention

- **Privacy-by-Design Telemetry:** UrbanFlow ingests aggregate lane counts, speeds, and queue lengths — **zero license plate recognition (ANPR), facial biometrics, or personal commuter PII** is collected or stored.
- **Audit Immutability:** Every operator configuration change, alert transition, and recommendation decision writes an immutable Cloud SQL `audit_logs` record with actor UID, scrubbed metadata, and correlation ID.

---

## 12. Operational Support & Tiered Escalation Model

- **Tier 1 (City Traffic Control Desk):** Monitors Operations health KPIs, acknowledges stale telemetry/CV camera drop alerts, logs field incidents.
- **Tier 2 (UrbanFlow Platform Engineering):** Investigates P95/P99 regressions, WebSocket reconnect spikes, Digital Twin calibration drift, and Cloud SQL query latency.
- **Tier 3 (GCP Infrastructure & Municipal Hardware Liaison):** Handles Cloud SQL PITR clone drills, GCP IAM/VPC controls, and municipal ICCC network peering.
