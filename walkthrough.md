# Security Summary

**Reviewed Files**: 92
**Issues Resolved**: 4

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Multi-Operator Alert Isolation | `src/db/queries.ts` | 1555 | `upsertOperationalAlert` queried open or acknowledged alerts by `ruleKey` alone without scoping to `userId`, allowing a second operator triggering the same rule to overwrite the first operator's alert record instead of keeping isolated per-operator alert rows. | Medium | Fixed | Added explicit user-scoping (`eq(operationalAlerts.userId, input.userId)` or `isNull(operationalAlerts.userId)`) to the lookup predicate and verified cross-operator alert separation in `tests/verify_operations.ts`. |
| Calibration Activation & Session Reload Parity | `server.ts` | 1475, 2595 | Persisting a Digital Twin calibration with `activate: true` updated Cloud SQL without applying the calibrated controller parameters to the active sandbox engine or recording an audit entry, and `GET /api/db/state` only rehydrated `optimizationParameterConfigs`. | Low | Fixed | Applied `calibratedParameters.controllerParameters` to the caller's live sandbox engine on activation, recorded a `calibration_activated` audit log entry, and hydrated active calibration parameters on reload in `GET /api/db/state`. |
| Unthrottled Shortest-Path & Read Endpoints | `server.ts` | 402 | `POST /api/routes/compute`, `POST /api/routes/balanced`, `GET /api/network`, and `GET /api/explainability/live` were omitted from the Express sliding-window rate-limiter mounts while peer routes (`/api/v1/cities`, `/api/benchmarks`, `/api/coordination`) were protected. | Medium | Fixed | Attached `writeRateLimiter` (`240 req/min`) to `/api/routes` and `readRateLimiter` (`600 req/min`) to `/api/network` and `/api/explainability`; verified live `X-RateLimit-Limit: 240` headers on `/api/routes/compute`. |
| ONNX Inference Tensor Retention | `src/cv/yoloDetector.ts` | 482 | `detectFrame` allocated per-frame `onnxruntime-web` input and output tensors without explicit `.dispose()` calls, letting WASM linear memory accumulate during multi-minute uploaded video processing. | Low | Fixed | Wrapped inference and output decoding in `try ... finally` and explicitly invoked `.dispose?.()` on both `inputTensor` and all returned result tensors after decoding detections. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Authentication & Role Boundaries | `src/middleware/auth.ts`, `src/lib/firebase-admin.ts`, `server.ts` | All `/api/db/*`, `/api/pilot/*` write routes, and `/api/operations/*` private routes verify Firebase ID tokens server-side (`requireAuth`, explicit admin checks on thresholds & pilot configs) with strict JWT pattern validation and least-privilege `operator` default role; `TOKEN_EXPIRED` and `TOKEN_REVOKED` branches verified. |
| SQL Ownership & Parameterization | `src/db/queries.ts`, `src/db/schema.ts` | All 27 PostgreSQL tables (67 B-tree indexes) use parameterized Drizzle ORM queries with `userId` ownership predicates (`actor.role === 'admin'` exception only), transactional updates (`db.transaction`) for config activation/rollback and deduplication, and `15s` statement timeouts. |
| Secret Scrubbing & Error Masking | `src/operations/telemetryMonitor.ts`, `server.ts` | Regex credential scrubbing strips JWTs, Bearer headers, passwords, API keys, and PostgreSQL URI credentials prior to error persistence or logging; API handlers return clean JSON errors without stack traces. |
| API Rate Limiting & HTTP Headers | `src/middleware/rateLimit.ts`, `server.ts` | Enforces sliding-window per-route rate limits (`30/240/600 req/min`) across all API groups including `/api/routes`, `/api/network`, and `/api/explainability`; sets `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, disables `X-Powered-By`, and builds Leaflet popups with DOM `textContent` (zero raw HTML injection or `eval`). |
| WebSocket Session Hardening | `server.ts`, `src/realtime/deltaProtocol.ts` | Enforces `64 KB` max payload size (`1009` close code), `64` global / `8` per-session connection caps (`1013` close code), `256 KB` backpressure protection, 30s ping/pong reaper, composite `sessionKey:cityId` delta isolation, operational city allowlisting (`1008` close on non-operational cities), and first-frame Firebase JWT authentication (`auth_result`). |
| Physical Hardware & Safety Interlocks | `server.ts`, `src/pilot/pilotService.ts`, `src/simulation/trafficEngine.ts` | Rejects physical street-signal actuation with `403 SAFETY_BLOCK`; enforces `15s–55s` green bounds, mandatory `3s` Yellow + `2s` All-Red clearances, `>=80%` downstream spillback gating, and manual override precedence. |
| Dependency Audit | `package.json`, `bun.lock` | `bun audit` confirms `0` production runtime vulnerabilities and `1` moderate dev-tooling transitive advisory (`esbuild <= 0.24.2` inside `drizzle-kit`, affecting only local dev-server builds). |

## PoC Verification

### Multi-Operator Operational Alert Scoping

#### Summary
| Field | Value |
|---|---|
| Issue Type | Cross-Operator Database Record Overwrite |
| Impact | Medium |
| Affected File | `src/db/queries.ts:1555-1575` |
| Test Scenario | Operator A and Operator B independently trigger `upsertOperationalAlert` with the identical `ruleKey` (`test_rule_<suffix>`) and inspect each other's alerts. |

#### How It Was Fixed
Added a `userFilter` predicate matching `input.userId` (or `IS NULL` when unowned) into the `WHERE` clause of `upsertOperationalAlert` before matching open/acknowledged alerts by `ruleKey`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Operator A triggers `upsertOperationalAlert({ userId: opA.id, ruleKey: sharedRuleKey, ... })` | Inserts isolated alert row for `opA` |
| 2 | Operator B triggers `upsertOperationalAlert({ userId: opB.id, ruleKey: sharedRuleKey, ... })` | `userFilter` scopes query to `opB.id`, finds no match for `opB`, and inserts a separate row for `opB` |
| 3 | Operator A calls `listOperationalAlerts(opA)` and Operator B attempts `transitionOperationalAlert(alertA.id, opB, 'acknowledged')` | Neither operator sees the other's row and cross-operator ack returns `null` (**Handled Safely**) |

#### Conclusion
**Fix Verified** — Two operators experiencing the same alert rule maintain independent Cloud SQL alert records without overwriting or leaking across operator sessions.

### Live Sandbox Parity on Digital Twin Calibration Activation

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Live State Synchronization & Audit Trail on Activated Persistence |
| Impact | Low |
| Affected File | `server.ts:1475-1509`, `server.ts:2595-2615` |
| Test Scenario | Authenticated operator posts `POST /api/db/digital-twin/calibrations` with `activate: true` and `X-UrbanFlow-Sandbox-Id`, then reloads via `GET /api/db/state`. |

#### How It Was Fixed
Extended `POST /api/db/digital-twin/calibrations` to apply calibrated `controllerParameters` to the active sandbox engine, broadcast the updated snapshot, and log `calibration_activated` in `audit_logs`, while updating `GET /api/db/state` to rehydrate active calibration configurations on session reload.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Operator submits validated calibration payload with `activate: true` | Transaction marks prior calibrations inactive and stores new active row |
| 2 | Handler checks `isValidSandboxId(req.headers['x-urbanflow-sandbox-id'])` and applies `calibratedParameters.controllerParameters` | Live sandbox engine adopts calibrated config version and broadcasts WS update |
| 3 | `recordAuditLog` persists `calibration_activated`; later `GET /api/db/state` checks `calibrationExperiments.find(cal => cal.isActive)` | Audit log recorded and controller parameters persist across page reloads (**Handled Safely**) |

#### Conclusion
**Fix Verified** — Activating a calibrated parameter set during creation now matches the explicit activation endpoint and preserves state across browser refreshes.

### Shortest-Path Route Computation Rate-Limiting Coverage

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Request Rate Throttling on Graph-Search Routes |
| Impact | Medium |
| Affected File | `server.ts:402-404` |
| Test Scenario | Repeated `POST /api/routes/compute` requests hit the Express routing handler. |

#### How It Was Fixed
Mounted `writeRateLimiter.middleware` (`240 req/min`) on `/api/routes` and `readRateLimiter.middleware` (`600 req/min`) on `/api/network` and `/api/explainability` before route handlers execute.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Client sends `POST /api/routes/compute` with valid origin/destination IDs | Request enters `writeRateLimiter.middleware` scoped by route key and client IP |
| 2 | Rate limiter evaluates sliding 60s request window | Sets `X-RateLimit-Limit: 240` and decrements `X-RateLimit-Remaining` (**Handled Safely**) |
| 3 | Excessive burst exceeding 240 req/min hits limiter | Request rejected with `429 Too Many Requests` and `Retry-After` prior to Dijkstra/A* execution (**Handled Safely**) |

#### Conclusion
**Fix Verified** — Confirmed live response headers (`HTTP/1.1 200 OK`, `X-RateLimit-Limit: 240`, `X-RateLimit-Remaining: 222`) against `POST /api/routes/compute`.

### ONNX Tensor Memory Cleanup in Video Inference Loop

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unbounded Native Tensor Allocation Across Video Frames |
| Impact | Low |
| Affected File | `src/cv/yoloDetector.ts:482-507` |
| Test Scenario | Repeated calls to `YoloVehicleDetector.detectFrame()` across multi-minute uploaded video playback. |

#### How It Was Fixed
Moved `this.session.run(feeds)` and `decodeYoloV8Output(...)` inside a `try ... finally` block that explicitly calls `.dispose?.()` on `inputTensor` and all returned output tensors after decoding bounding boxes.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `detectFrame` allocates `inputTensor` and invokes `this.session.run(feeds)` | Produces `results` tensor map on WASM/WebGPU backend |
| 2 | `decodeYoloV8Output` extracts JS bounding-box coordinates from `Float32Array` | Bounding boxes copied into plain JS objects before cleanup |
| 3 | `finally` block executes unconditionally (success or error) | `inputTensor.dispose?.()` and every result tensor `.dispose?.()` free backend buffers immediately (**Handled Safely**) |

#### Conclusion
**Fix Verified** — TypeScript check, production build, and `tests/verify_cv_pipeline.ts` (`7/7`) pass with deterministic per-frame tensor disposal.
