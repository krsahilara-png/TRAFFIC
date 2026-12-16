# Security Summary

**Reviewed Files**: 39
**Issues Resolved**: 2

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Multi-Operator Alert Isolation | `src/db/queries.ts` | 1555 | `upsertOperationalAlert` queried open or acknowledged alerts by `ruleKey` alone without scoping to `userId`, allowing a second operator triggering the same rule to overwrite the first operator's alert record instead of keeping isolated per-operator alert rows. | Medium | Fixed | Added explicit user-scoping (`eq(operationalAlerts.userId, input.userId)` or `isNull(operationalAlerts.userId)`) to the lookup predicate and verified cross-operator alert separation in `tests/verify_operations.ts`. |
| Calibration Activation & Session Reload Parity | `server.ts` | 985, 2060 | Persisting a Digital Twin calibration with `activate: true` updated Cloud SQL without applying the calibrated controller parameters to the active sandbox engine or recording an audit entry, and `GET /api/db/state` only rehydrated `optimizationParameterConfigs`. | Low | Fixed | Applied `calibratedParameters.controllerParameters` to the caller's live sandbox engine on activation, recorded a `calibration_activated` audit log entry, and hydrated active calibration parameters on reload in `GET /api/db/state`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Authentication & Role Boundaries | `src/middleware/auth.ts`, `src/lib/firebase-admin.ts` | All `/api/db/*`, `/api/pilot/*` write routes, and `/api/operations/*` private routes verify Firebase ID tokens server-side (`requireAuth`, `requireAdmin`) with verified JWT checks and least-privilege `operator` default role. |
| SQL Ownership & Parameterization | `src/db/queries.ts`, `src/db/schema.ts` | All 27 PostgreSQL tables use parameterized Drizzle ORM queries with `userId` ownership predicates (`actor.role === 'admin'` exception only), transactional updates (`db.transaction`) for config activation/rollback and deduplication, and `15s` statement timeouts. |
| Secret Scrubbing & Error Masking | `src/operations/telemetryMonitor.ts`, `server.ts` | Regex credential scrubbing strips JWTs, Bearer headers, passwords, API keys, and PostgreSQL URI credentials prior to error persistence or logging; API handlers return clean JSON errors without stack traces. |
| API Rate Limiting & HTTP Headers | `src/middleware/rateLimit.ts`, `server.ts` | Enforces sliding-window per-route rate limits (`30/240/600 req/min`), sets `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, disables `X-Powered-By`, and uses safe DOM text popups (zero `dangerouslySetInnerHTML`/`innerHTML`/`eval`). |
| WebSocket Session Hardening | `server.ts` | Enforces `64 KB` max payload size (`1009` close code), `64` global / `8` per-session connection caps, `256 KB` backpressure protection, 30s ping/pong reaper, and first-frame Firebase JWT authentication (`auth_result`). |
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
| Affected File | `server.ts:985-999`, `server.ts:2060-2082` |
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
