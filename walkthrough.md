# Security Summary

**Reviewed Files**: 23
**Issues Resolved**: 6

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Privilege Escalation | `src/server/routes/users.ts` | 190, 279, 293 | A non-Owner account granted `users.manage` could create or promote a user into a role (or multi-role set) whose default permissions exceed the actor's own effective permissions, or modify a peer account with higher permissions. | High | Fixed | Added `actorCoversPermissions` and `collectDefaultPermissionsForRoles` checks across user creation, role/multi-role updates, and granular permission updates so non-Owner actors can only manage accounts strictly within their own granted permissions. |
| Session Invalidation | `src/server/routes/users.ts`, `src/server/routes/auth.ts` | 353, 240 | Active sessions remained valid when passwords were reset or roles changed, and users lacked a self-service password rotation flow. | Medium | Fixed | Revoked all user sessions on deactivation, password reset, or role changes in `PATCH /api/users/:id`, and added `POST /api/auth/change-password` which verifies the current password and terminates other active sessions. |
| Cookie Session & CSRF Protection | `src/server/authMiddleware.ts`, `src/server/routes/auth.ts`, `server.ts` | 46, 20, 17 | Page reloads dropped JS memory tokens, whereas naive cookies would be exposed to cross-site requests or iframe cookie blocking. | Medium | Fixed | Enabled `trust proxy`, emitted `HttpOnly; Secure; SameSite=None; Partitioned` session cookies, and enforced `X-Requested-With: GaviiApp` plus matching `Origin`/`Host` validation on cookie-authenticated mutations. |
| Restore Validation & Snapshots | `src/db/database.ts`, `src/server/routes/settings.ts` | 283, 184 | Backup upload/restore needed strict validation so malformed or non-Owner databases cannot overwrite live state or crash SQLite. | Medium | Fixed | Added `restoreDatabaseFromBuffer` to verify SQLite magic headers, `PRAGMA integrity_check`, required tables, and at least one active Owner before taking a pre-restore snapshot and replacing the database atomically. |
| Brute-Force Protection | `src/server/routes/auth.ts` | 140 | `POST /api/auth/login` accepted unlimited failed login attempts without throttling, allowing password guessing and audit log flooding. | Medium | Fixed | Added a sliding-window `LoginRateLimiter` (max 5 failed attempts per 5 minutes per IP + identifier, returning HTTP `429` with `Retry-After`) and pruned expired sessions when issuing new tokens. |
| Temp Backup Collision & Headers | `src/server/routes/settings.ts`, `server.ts` | 152, 18 | Concurrent backup downloads shared a millisecond `Date.now()` temp path, and Express omitted `X-Content-Type-Options: nosniff`. | Low | Fixed | Switched temp backup filenames to `crypto.randomUUID()` and added `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer` headers. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Password Storage | `src/lib/security.ts` | Passwords are hashed with `crypto.scryptSync` using a unique 16-byte random salt per user and verified with `crypto.timingSafeEqual`. |
| Session Tokens | `src/server/routes/auth.ts`, `src/server/authMiddleware.ts`, `src/api/client.ts` | Opaque 32-byte random tokens are stored as SHA-256 digests in SQLite and issued via `HttpOnly; Secure; SameSite=None; Partitioned` cookies (never `localStorage` or `sessionStorage`). |
| Database Queries | `src/db/database.ts`, `src/server/routes/*.ts` | All SQL statements use parameterized `?` bindings via `node:sqlite` prepared statements, wrapped in `BEGIN IMMEDIATE` ACID transactions for multi-step mutations. |
| Access Control | `src/server/authMiddleware.ts`, `src/App.tsx` | Every protected API route enforces `requireAuth` and `requirePermission` dynamically from `user_roles` and `user_permissions`, backed by client-side route guards. |
| Audit Trail | `src/server/audit.ts`, `src/server/routes/audit.ts` | Sensitive actions write immutable before/after snapshots to `audit_logs`, which exposes read-only paginated/sorted query routes without update or delete endpoints. |
| Dependency Audit | `bun.lock` | `bun audit` checked 261 packages with zero known vulnerabilities found. |

## PoC Verification

### 1. Non-Owner Privilege Escalation via Role Assignment
#### Summary
| Field | Value |
|---|---|
| Issue Type | Vertical/Horizontal Privilege Escalation |
| Impact | High |
| Affected File | `src/server/routes/users.ts:193` |
| Test Scenario | A restricted `Admin` (with `users.manage` granted but `finance.manage` denied) sends `POST /api/users` with `roleCode: "admin"` or `PATCH /api/users/:id` to promote a `kasir` to `admin`. |

#### How It Was Fixed
Added `actorCoversPermissions` to verify that every default permission of the target role (and every effective permission of an existing target user) is already held by a non-Owner actor before creation or modification proceeds.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Restricted Admin submits `POST /api/users` with `roleCode: "admin"` | Enters `usersRouter.post('/')` after `requireAuth` and `requirePermission('users.manage')` |
| 2 | Reaches `actorCoversPermissions(actor.roleCode, actor.permissions, DEFAULT_ROLE_PERMISSIONS['admin'])` at `src/server/routes/users.ts:193` | Detects `finance.manage` is in `DEFAULT_ROLE_PERMISSIONS.admin` but missing from `actor.permissions` |
| 3 | Route returns HTTP `403` JSON error before touching the database | **Handled Safely** |

#### Conclusion
**Fix Verified** - Non-Owner managers/admins cannot escalate privileges by creating or promoting accounts with permissions they do not possess.

### 2. Stale Session Reuse After Password Reset
#### Summary
| Field | Value |
|---|---|
| Issue Type | Improper Session Invalidation |
| Impact | Medium |
| Affected File | `src/server/routes/users.ts:348` |
| Test Scenario | An active session token exists for user `#2`; Owner submits `PATCH /api/users/2` with a new `newPassword`, and the old session token attempts to call `GET /api/auth/me`. |

#### How It Was Fixed
Extended the session deletion condition inside `PATCH /api/users/:id`'s database transaction to purge all rows in `sessions` for `target.id` whenever `newPassword` is set or `roleCode` changes, not just when `isActive` becomes `false`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Owner sends `PATCH /api/users/2` with `newPassword` | Enters transaction at `src/server/routes/users.ts:340` |
| 2 | Condition `if (!nextActive \|\| nextPasswordHash !== null \|\| nextRoleCode !== target.role_code)` executes at line `348` | Deletes all session hashes for `user_id = 2` |
| 3 | Subsequent request with old Bearer token hits `requireAuth` at `src/server/authMiddleware.ts:124` | Returns HTTP `401` (`Sesi sudah berakhir atau tidak valid`) |

#### Conclusion
**Fix Verified** - Password resets and role changes immediately invalidate all previously issued sessions for that user.

### 3. Brute-Force Login Attempts
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Rate Limiting on Authentication |
| Impact | Medium |
| Affected File | `src/server/routes/auth.ts:143` |
| Test Scenario | A client sends 6 consecutive `POST /api/auth/login` requests with incorrect passwords for `owner.gavii`. |

#### How It Was Fixed
Added `LoginRateLimiter` (`src/lib/rateLimit.ts`) tracking failed attempts per `${ip}:${identifier}` over a 5-minute sliding window, returning HTTP `429` with a `Retry-After` header starting on the 6th attempt.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Attempts 1–5 fail `verifyPassword` at `src/server/routes/auth.ts:163` | `loginLimiter.recordFailure(rateKey)` records each timestamp |
| 2 | Attempt 6 hits `loginLimiter.check(rateKey)` at line `144` | Returns `{ allowed: false, retryAfterSeconds: ... }` |
| 3 | Handler sets `Retry-After` header and responds with HTTP `429` before password hashing or DB logging | **Handled Safely** |

#### Conclusion
**Fix Verified** - Repeated invalid login attempts are throttled and cannot flood CPU or `audit_logs`.
