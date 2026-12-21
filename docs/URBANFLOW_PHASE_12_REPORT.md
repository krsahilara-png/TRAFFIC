# UrbanFlow Phase 12 — Multi-City Foundation & WebSocket Scalability Engineering Report

**Report Date:** December 17, 2026  
**Baseline:** `docs/URBANFLOW_MASTER_EXECUTION_REPORT.md` (Modules 1–11 Verified)  
**Operational Scope:** Bhopal (`bhopal`, 14 monitored intersections, 20 road segments, 5 arterial corridors, 5 regional zones)  
**Live Verification Target:** `http://127.0.0.1:3000` (Express + Vite + WebSocket `/ws/traffic` + Cloud SQL PostgreSQL)  

---

## 1. Executive Summary

Phase 12 evolves UrbanFlow from a single-city Bhopal-hardcoded codebase into a parameterized **multi-city intelligent traffic foundation** and adds a **versioned WebSocket differential delta streaming protocol (`2.0-delta`)**, while preserving 100% of Modules 1–11 functionality, Bhopal operational behavior, Cloud SQL PostgreSQL schema (27 tables, 67 indexes untouched), Firebase Authentication, OpenStreetMap/Leaflet rendering, and `SAFETY_BLOCK` hardware safety locks.

Key verified outcomes:
- **`CityRegistry` & Topology Isolation (`src/cities/*`):** Strongly typed, deep-frozen `CityNetworkDefinition` registry with structural, geographic bounds, hub, segment endpoint, corridor, and zone validation. Bhopal (`bhopal`) is registered as the sole operational city; synthetic grid fixtures (`SAMPLE_TEST_MODE`) are strictly flagged `isOperational: false` and excluded from operational APIs.
- **Bit-for-Bit Bhopal Equivalence:** A 35-step coordinated simulation with partial road closure and emergency dispatch produces exact identical vehicles, queues, signal timings, routing decisions, and safety metrics whether initialized via the legacy default constructor or `CITY_REGISTRY.getCity('bhopal')`.
- **Zero Hardcoding Verification:** Parameterized simulation, A*/Dijkstra routing, predictive telemetry, explainable AI, green-wave corridor coordination, and Digital Twin engines executed cleanly on a non-operational 50-intersection synthetic fixture (`safetyPassed: true`, `0` signal violations).
- **WebSocket Delta Protocol (`2.0-delta`):** Slashed steady-state and live 1 Hz WebSocket payload sizes by **76.6%–86.1%** (e.g., `279,289 B -> 65,367 B` avg steady-state; `158,839 B -> 29,655 B` avg live step; `2,405,374 B -> 333,447 B` at 250 intersections) with monotonic sequence enforcement, exact client-side snapshot reconstruction (`assert.deepStrictEqual`), `request_resync` recovery, and full backward compatibility for legacy `?protocol` clients.
- **Backward-Compatible City-Scoped APIs (`/api/v1/cities*`):** Added read-only city registry, network, corridors, zones, simulation state, city-scoped route computation, and realtime delta telemetry endpoints with clean `400`/`404` error handling and untouched `/api/*` legacy routes.
- **Zero Regression Across Modules 1–11:** All 10 TypeScript verification suites (`7/7` new Phase 12 checks + all 9 existing module suites), all `7/7` Python unit tests, `tsc --noEmit`, and `vite build` passed.

---

## 2. Phase 12A — `CityRegistry` Architecture

Implemented in `src/cities/types.ts`, `src/cities/cityRegistry.ts`, and `src/cities/syntheticCityFixture.ts`:

- **Canonical Definition (`CityNetworkDefinition`):** Encapsulates `cityId`, `displayName`, `stateName`, `country`, `timezone`, `center`, `defaultZoom`, `bounds` (`minLat`, `maxLat`, `minLng`, `maxLng`), `referenceHubIntersectionId`, `highDemandHubIds`, `intersections`, `segments`, `corridors`, `zones`, and `metadata` (`isOperational`, `dataSource`, `telemetrySourceStatus`, `version`).
- **Immutability & Validation (`validateCityNetworkDefinition`):**
  - Enforces valid slug `cityId` (`^[a-z0-9][a-z0-9_-]{1,47}$`), valid center coordinates, `minLat < maxLat`, `minLng < maxLng`, and checks every intersection lies inside `bounds`.
  - Rejects duplicate intersection/segment/corridor/zone IDs, missing `referenceHubIntersectionId`, invalid `highDemandHubIds`, segments with unknown endpoints or non-positive lengths/speeds, and corridors/zones referencing unknown nodes or segments.
  - Deep-freezes (`Object.freeze` recursively) every registered city definition at registration time so runtime code cannot mutate canonical topology.
- **Synthetic Benchmark Fixture Generator (`buildSyntheticCityFixture`):** Deterministically builds `N`-junction (`4..500`) road grids with `isOperational: false`, `dataSource: 'SAMPLE_TEST_MODE'`, and `telemetrySourceStatus: 'non_operational_fixture'`. Never registered into operational APIs.

---

## 3. Phase 12B — Decoupling Bhopal-Specific Logic

Core engines were refactored to resolve graph topology, coordinates, corridors, and zones dynamically from `CityNetworkDefinition` / `CityRegistry` (defaulting to `'bhopal'` so all existing callers continue working unchanged):

| Layer | File(s) | Parameterization Applied |
| :--- | :--- | :--- |
| **Routing Algorithms** | `src/simulation/algorithms.ts` | `computeRoute` builds intersection lookup map from passed `graph.intersections`; `computeNextPhaseDuration` accepts `intersectionNameOverride`. |
| **Simulation Engine** | `src/simulation/trafficEngine.ts` | `UrbanFlowSimulationEngine` accepts optional `city?: CityNetworkDefinition`; stores city lookup maps & corridor offsets; scales vehicle population/spawn target cleanly for networks `!= 14` junctions while preserving exact `14`-junction Bhopal (`64` seed / `130` target / `1.6` spawn rate). `generateDeterministicArrivalSchedule` accepts optional `city`. |
| **Predictive Telemetry** | `src/predictive/telemetryPipeline.ts` | `CameraTelemetryManager` resolves intersections, segments, and city display name from injected `CityNetworkDefinition`. |
| **Explainable AI** | `src/explainability/predictionAccuracy.ts`, `src/explainability/rootCauseAnalyzer.ts` | Accepts `intersectionNameLookup`, `intersectionNameOverride`, and `networkSegments` dynamically. |
| **Cooperative Coordination** | `src/coordination/neighborCoordinator.ts`, `congestionPropagation.ts`, `dynamicRerouting.ts`, `emergencyCorridor.ts` | All neighbor exchange, green-wave corridor planning, propagation edges, regional demand balance, dynamic rerouting, `computeCorridorTravelTimeSec`, and emergency corridor replanning accept `city?: CityNetworkDefinition` / `segmentById`. |
| **Digital Twin** | `src/digitalTwin/datasetIngestor.ts`, `src/digitalTwin/twinEngine.ts` | `parseTrafficDataset`, `compareDatasetWithDigitalTwin`, and `evaluateShadowModeDecisions` resolve city bounds, intersections, segments, and corridors via `CITY_REGISTRY` (`cityId` defaulting to `'bhopal'`). |
| **Validation & UI** | `src/validation/schemas.ts`, `src/map/BhopalMap.tsx`, `src/pages/MapPage.tsx`, `src/components/CommandShell.tsx`, `src/App.tsx` | Added `validateCityIdParam` & `validateRoutePayloadForCity`; map/shell headers dynamically display active `network.city` coordinates, corridor counts, and zone counts. |

---

## 4. Phase 12C — Versioned WebSocket Delta Protocol (`2.0-delta`)

Implemented in `src/realtime/deltaProtocol.ts`, integrated on the server (`server.ts`) and browser client (`src/hooks/useUrbanFlow.ts`):

### Protocol Lifecycle
1. **Negotiation:** Clients connect to `/ws/traffic?cityId=bhopal&protocol=delta&sandboxId=<id>`. Invalid/non-operational `cityId` connections receive `{ type: 'error', code: 'CITY_NOT_FOUND' }` and close code `1008`. Legacy clients omitting `protocol` continue receiving `simulation_snapshot` frames unchanged.
2. **Initial Baseline (`simulation_snapshot`):** Server assigns monotonic session sequence `seq` and emits `WsSnapshotEnvelope` (`protocolVersion: '2.0-delta'`, `cityId`, `seq`, `tick`, `timestampIso`, `data`).
3. **Incremental Tick Updates (`simulation_delta`):** On subsequent 1 Hz ticks or control mutations, `server.ts` computes one `WsDeltaEnvelope` (`seq = baseSeq + 1`, `baseTick`, `tick`, `patch`) per session and broadcasts to all synchronized `delta` clients:
   - **Vehicles:** Sparse per-field patch (`vehiclesPatch`) omitting unchanged properties (`routeNodeIds`, `vehicleClass`, `pcuWeight`, `maxSpeedKmh`, `isEmergency`) + `vehiclesAdd` / `vehiclesRemoved` + `vehiclesOrder` only when car-following sort order changes.
   - **Signals & Segments:** Sparse field patches (`signalsPatch`) and changed-key upserts (`segmentMetricsUpsert`).
   - **Analytical Subsystems (`predictiveControl`, `explainableAi`, `cityWideCoordination`):** Keyed record diffs (`trafficStates`, `latestDecisionsByIntersection`, `rootCauseByIntersection`, `nodeStates`), per-edge `congestionPropagationPatch`, equality-guarded heavy historical arrays (`recentDecisions`, `corridorPlans`, `latestExplanations`, `neighborMessages`), and nested timestamp-only sync tokens so unchanged trees are never resent.
4. **Automatic Fallback & Resync Recovery:**
   - If `deltaBytes >= fullBytes * 0.9` or a client's `lastSeq` is out of sync, the server falls back to sending `WsSnapshotEnvelope`.
   - On the client (`useUrbanFlow.ts` + `applySimulationDelta`), any sequence gap, `baseTick` mismatch, or `cityId` mismatch immediately sends `{ type: 'request_resync', cityId, lastSeq, reason }`, and the server replies immediately with a fresh authoritative `WsSnapshotEnvelope`.
   - Existing `64 KB` incoming WS payload limit, `256 KB` backpressure buffer limit, heartbeat reaping, and first-frame Firebase token authentication remain enforced.

### Measured Full Snapshot vs. Delta Comparison

| Scenario / Measurement Context | Full Snapshot Size | Avg Delta Payload | Bandwidth Savings | Delta CPU (Compute + Apply) | Reconstruction Exactness |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Bhopal Steady-State (Tick 80 -> 95, 24 decision trees accumulated)** | **279,289 B** (272.7 KB) | **65,367 B** (63.8 KB) | **-76.6%** | ~2.5 ms | `15/15` steps `deepStrictEqual` |
| **Bhopal Live Server WS Flow (5 stepped ticks + resync)** | **158,839 B** (155.1 KB) | **29,655 B** (29.0 KB) | **-81.3%** | **2.56 ms** (server compute) | Exact tick & state match |
| **Live Server Cumulative Telemetry (`/realtime/metrics`)** | **158,643 B** (baseline) | **23,265 B** (latest) | **-80.1%** avg (`315,521 B / 1,587,950 B`) | **2.56 ms** | `0` fallback snapshots needed |
| **Synthetic 14J Grid (15 steps)** | **158,268 B** | **30,486 B** | **-80.7%** | **3.19 ms** | `15/15` exact |
| **Synthetic 50J Grid (15 steps)** | **505,804 B** | **79,153 B** | **-84.4%** | **2.99 ms** | `15/15` exact |
| **Synthetic 100J Grid (15 steps)** | **968,859 B** | **137,892 B** | **-85.8%** | **5.58 ms** | `15/15` exact |
| **Synthetic 250J Grid (15 steps)** | **2,405,374 B** | **333,447 B** | **-86.1%** | **16.64 ms** | `15/15` exact |

---

## 5. Phase 12D — City-Scoped Read-Only API Foundation

Added read-only, rate-limited (`readRateLimiter` / `writeRateLimiter`) versioned endpoints in `server.ts`, preserving all existing `/api/*` endpoints verbatim:

- `GET /api/v1/cities` — Returns `defaultCityId: 'bhopal'` and registered operational `CitySummaryDto[]`.
- `GET /api/v1/cities/:cityId` — Returns city summary, module status list, and WebSocket delta endpoint metadata (`404` for unknown/non-operational cities, `400` for invalid slug).
- `GET /api/v1/cities/:cityId/network` — Returns normalized `network` graph, `corridors`, `zones`, `modules`, and `metadata`.
- `GET /api/v1/cities/:cityId/corridors` — Returns city arterial corridor definitions (`5` for Bhopal).
- `GET /api/v1/cities/:cityId/zones` — Returns city regional zones (`5` for Bhopal).
- `GET /api/v1/cities/:cityId/simulation/state` — Returns session-isolated snapshot annotated with `cityId`.
- `POST /api/v1/cities/:cityId/routes/compute` — Computes Dijkstra/A* routes validated against the target city's `CityLookupMaps`.
- `GET /api/v1/cities/:cityId/realtime/metrics` — Exposes live snapshot vs. delta byte counts, resync count, compute latency, and bandwidth savings %.

---

## 6. Phase 12E — Database Migration Plan (Design Only — Not Applied)

**Live Database Verification:** Cloud SQL PostgreSQL (`public` schema) was verified untouched at **`27` tables** and **`67` B-tree indexes** (`drizzle-kit push` and SQL DDL were **not** executed in Phase 12).

### 6.1 Proposed New Multi-City Tables
1. **`cities`**: `city_id TEXT PRIMARY KEY`, `display_name TEXT NOT NULL`, `state_name TEXT NOT NULL`, `country TEXT NOT NULL DEFAULT 'India'`, `timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata'`, `is_operational BOOLEAN NOT NULL DEFAULT false`, `data_source TEXT NOT NULL`, `active_version_id INTEGER`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`. Seeded first with `'bhopal'` (`is_operational = true`).
2. **`city_network_versions`**: `id SERIAL PRIMARY KEY`, `city_id TEXT NOT NULL REFERENCES cities(city_id)`, `version_tag TEXT NOT NULL`, `topology_json JSONB NOT NULL`, `checksum_sha256 TEXT NOT NULL`, `published_by_user_id INTEGER REFERENCES users(id)`, `is_active BOOLEAN NOT NULL DEFAULT false`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (city_id, version_tag)`.
3. **`user_city_memberships`**: `id SERIAL PRIMARY KEY`, `user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE`, `city_id TEXT NOT NULL REFERENCES cities(city_id) ON DELETE CASCADE`, `city_role TEXT NOT NULL` (`'city_operator' | 'city_admin' | 'national_admin'`), `granted_by_user_id INTEGER REFERENCES users(id)`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `UNIQUE (user_id, city_id)`.

### 6.2 Scoping Classification Across All 27 Existing PostgreSQL Tables

- **Platform-Global / Cross-City Tables (4 tables):**
  1. `users` — Global Firebase identity (`firebase_uid`, `email`, platform `role`).
  2. `alert_threshold_configs` — Add nullable `city_id TEXT REFERENCES cities(city_id)` (`NULL` = national cluster default; non-null = per-city override).
  3. `operational_errors` — Add nullable `city_id TEXT REFERENCES cities(city_id)` so infrastructure-wide errors and city-scoped ingestion errors coexist.
  4. `audit_logs` — Add nullable `city_id TEXT REFERENCES cities(city_id)` (`NULL` = global admin action; non-null = city audit trail).

- **Strictly City-Scoped Operational Tables (23 tables — backfill `'bhopal'`, then enforce `NOT NULL REFERENCES cities(city_id)`):**
  `road_closures`, `signal_overrides`, `emergency_dispatches`, `benchmark_runs`, `camera_sources`, `cv_analysis_sessions`, `optimization_parameter_configs`, `optimization_experiments`, `prediction_evaluations`, `signal_decision_explanations`, `coordination_plans`, `corridor_optimizations`, `network_state_snapshots`, `emergency_corridor_plans`, `network_optimization_experiments`, `traffic_datasets`, `calibration_experiments`, `shadow_mode_records`, `operational_alerts`, `traffic_incidents`, `recommendation_reviews`, `pilot_configs`, `pilot_reports`.

### 6.3 Zero-Downtime Rollout & Rollback Plan
1. **Stage 1 (Expand — Additive DDL):** Create `cities`, `city_network_versions`, `user_city_memberships`; insert `'bhopal'` seed row; add `city_id TEXT DEFAULT 'bhopal'` (nullable first) to the 27 existing tables where applicable without table rewrites (`ADD COLUMN ... DEFAULT 'bhopal'` is metadata-only in PostgreSQL 11+).
2. **Stage 2 (Backfill & Concurrent Indexing):** Backfill any legacy `NULL` rows in batched transactions (`SET city_id = 'bhopal' WHERE city_id IS NULL`) on the 23 strictly city-scoped tables; create `CREATE INDEX CONCURRENTLY` composite B-tree indexes `(city_id, created_at DESC)`, `(city_id, intersection_id)`, `(city_id, segment_id)`, `(city_id, user_id)` matching existing query patterns.
3. **Stage 3 (Application Dual-Read/Write):** Deploy server queries passing explicit `city_id` filter on reads and writes (defaulting to `'bhopal'`).
4. **Stage 4 (Contract — Enforce Constraints):** Add `NOT VALID` foreign keys to `cities(city_id)`, run `VALIDATE CONSTRAINT` (non-blocking ShareUpdateExclusive lock), and set `NOT NULL` on the 23 city-scoped tables.
5. **Rollback Procedure:** Before Stage 4, rollback requires only deploying previous application code (additive nullable columns remain harmless). Post-Stage 4 rollback drops the `FK`/`NOT NULL` constraints cleanly without data loss.

---

## 7. Phase 12F — Multi-Scale Scalability Benchmark (`SAMPLE_TEST_MODE` Synthetic Fixtures)

> **Transparency Note:** The 14/50/100/250 benchmarks below were executed against **non-operational synthetic grid fixtures** (`buildSyntheticCityFixture`, `dataSource: 'SAMPLE_TEST_MODE'`), NOT real Indian municipal networks. Each scale ran 15 simulation ticks with full snapshot vs. `2.0-delta` reconstruction verification and safety invariants verified (`conflictingGreenViolations === 0`).

| Junctions | Road Segments | Avg Active Vehicles | Tick Avg (ms) | Tick P95 (ms) | Full Snapshot (KB) | Avg Delta (KB) | Bandwidth Savings | Delta Compute+Apply (ms) | Node RSS (MB) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **14** | 20 | 70 | **1.27 ms** | **3.45 ms** | 154.6 KB | 29.8 KB | **-80.7%** | 3.19 ms | 209.1 MB |
| **50** | 85 | 250 | **5.15 ms** | **8.89 ms** | 493.9 KB | 77.3 KB | **-84.4%** | 2.99 ms | 217.4 MB |
| **100** | 180 | 501 | **13.95 ms** | **23.41 ms** | 946.2 KB | 134.7 KB | **-85.8%** | 5.58 ms | 226.1 MB |
| **250** | 468 | 1,252 | **68.48 ms** | **92.06 ms** | 2,349.0 KB | 325.6 KB | **-86.1%** | 16.64 ms | 258.6 MB |

- At **250 intersections (~1,252 concurrent vehicles)**, P95 tick latency is **92.06 ms** — keeping over **10x headroom** inside a 1,000 ms (1 Hz) simulation tick budget in single-process Node.js, while RSS memory grows only **+49.5 MB** (`209.1 MB -> 258.6 MB`).

---

## 8. Phase 12G — Verification & Regression Results

| Verification Check | Result | Measured Details |
| :--- | :--- | :--- |
| **TypeScript Typecheck (`npm run lint`)** | **PASS** | `tsc --noEmit` exited `0` with zero errors |
| **Production Bundle (`npm run build`)** | **PASS** | `vite build` succeeded cleanly |
| **Phase 12 Suite (`tests/verify_phase12_multicity_delta.ts`)** | **PASS (7/7)** | `CityRegistry`, Bhopal bit-for-bit equivalence, 50J synthetic sim, delta exactness, live WS delta+resync, `/api/v1/cities*`, 14–250J scale benchmarks |
| **Module 1–3 (`tests/verify_urbanflow.ts`)** | **PASS** | Routing, closures, adaptive signals, benchmarks |
| **Module 4 (`tests/verify_cv_pipeline.ts`)** | **PASS (7/7)** | YOLOv8n decoding, tracker, virtual-line crossing, calibration |
| **Module 5 (`tests/verify_predictive_control.ts`)** | **PASS (11/11)** | Telemetry fusion, staleness fallback, spillback safety |
| **Module 6 (`tests/verify_explainable_optimization.ts`)** | **PASS (10/10)** | MAE/RMSE/MAPE, XAI counterfactuals, parameter rollback |
| **Module 7 (`tests/verify_cooperative_coordination.ts`)** | **PASS (13/13)** | 5 Bhopal corridors/zones, neighbor exchange, green-wave, DB CRUD |
| **Module 8 (`tests/verify_production_readiness.ts`)** | **PASS (8/8)** | Security headers, rate limiting, WS auth/64KB cap, 50×180s benchmark |
| **Module 9 (`tests/verify_digital_twin.ts`)** | **PASS (8/8)** | CSV/GeoJSON ingest, calibration safety, shadow mode |
| **Module 10 (`tests/verify_operations.ts`)** | **PASS (7/7)** | Secret scrubbing, Cloud SQL latency, backup readiness, alerts |
| **Module 11 (`tests/verify_pilot_operations.ts`)** | **PASS (5/5)** | Readiness matrix, `SAFETY_BLOCK`, incidents, pilot reports |
| **Python FastAPI Reference (`backend/tests`)** | **PASS (7/7)** | `unittest` suite passed in `0.002s` |
| **Live Server & DB Check** | **PASS** | `/api/health?probe=db` = `ok`, `27` PostgreSQL tables, `67` indexes, `/api/v1/cities/bhopal/realtime/metrics` = `-80.1%` avg WS bandwidth |

---

## 9. Honest Operational Boundaries & Next Steps

1. **Single Operational City Today:** Only `bhopal` is operational (`isOperational: true`). Onboarding a second Indian city requires validated OSM road geometry, real intersection phase/approach metadata, and municipal calibration — never synthetic placeholders.
2. **Database Schema Unchanged:** PostgreSQL remains single-tenant Bhopal (`27` tables, `67` indexes) until a planned maintenance window executes Stage 1–4 of the Section 6 migration design.
3. **Recommended Next Steps Before City #2 Onboarding:**
   - Provision per-city isolated `UrbanFlowSimulationEngine` instances keyed by `cityId` inside `server.ts` session pools when a second operational city is registered.
   - Execute Stage 1–2 of the PostgreSQL `city_id` migration on staging and verify composite `(city_id, ...)` query plans via `EXPLAIN ANALYZE`.
   - Enforce `user_city_memberships` RBAC checks inside protected `/api/db/*` and `/api/pilot/*` routes once multi-city persistence is enabled.
