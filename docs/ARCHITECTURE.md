# Architecture

## 1. Shape: modular monolith
One Next.js application, one PostgreSQL database, clear module boundaries. No microservices until a measured need exists.

```
Browser / PWA ──HTTPS──▶ Reverse proxy (TLS, X-Forwarded-For) ──▶ Next.js (App Router)
                                                                   ├─ src/proxy.ts        CSP nonce, headers (no authz here)
                                                                   ├─ src/app/**          pages + server actions (thin)
                                                                   └─ src/server/**       domain services (authz, rules, transactions)
                                                                          ├─ appDb      → role itopmed_app       (RLS enforced)
                                                                          ├─ platformDb → role itopmed_platform  (no clinical grants)
                                                                          └─ portalDb   → role itopmed_portal    (patient: own released data only)
                                                                   PostgreSQL ◀── migrations as itopmed_owner
Worker: `npm run worker` (scripts/worker.ts) delivers the notification outbox per clinic under the clinic role.
Health probe: `GET /api/health`. Deployment and operations: docs/DEPLOYMENT.md.
Future: object storage (documents), native apps via the same service layer exposed as a versioned API.
```

### Layers
| Layer | Location | Responsibility |
|---|---|---|
| Presentation | `src/app`, `src/components` | Rendering, forms, i18n. No business rules. |
| Actions | `src/app/**/actions.ts` | Parse `FormData`, call one service, map errors to `FormState`. |
| Domain services | `src/server/**` | Authorization, validation (Zod), transactions, audit. Framework-free → testable and reusable by a future REST API for mobile apps. |
| Data | Prisma + SQL migrations | Schema, RLS policies, grants, triggers. |

## 2. Multi-tenancy
* Shared database, shared schema, `tenantId` column on every clinic-owned row.
* **Row-Level Security** is the isolation boundary, not application code. `withAppContext({tenantId,userId,sessionId})` opens a transaction and calls `set_config('app.tenant_id', …, true)`; policies compare rows against `app_current_tenant()`. Transaction-local settings cannot leak across pooled connections (tested).
* Clinic URL: `/c/{slug}` (path-based). Subdomains (`{slug}.itopmed.uz`) can be added at the proxy later without changing the data model.
* Tenant status (TRIAL/ACTIVE usable; SUSPENDED/ARCHIVED blocked) is checked on every clinic request in `resolveClinic`.
* Modules: `resolveClinic` loads the clinic's enabled modules and removes the permissions of disabled optional modules (`MODULE_PERMISSIONS` in `src/server/modules/catalog.ts`). Core modules (patients, appointments, queue, EMR) are always on. One codebase serves a solo office, a dental clinic and a multi-branch hospital; the practice type only chooses presets.

### Database roles
| Role | Used by | Can do |
|---|---|---|
| `itopmed_owner` | migrations only | owns schema; not used at runtime |
| `itopmed_app` | clinic workspaces | RLS-scoped access to tenant tables; reads `User` only for self/co-members; login via `SECURITY DEFINER` lookup; cannot read patient portal password hashes |
| `itopmed_platform` | ITop Med console | tenants, plans, subscriptions, modules, invitations; column-limited `User` read; **no** sessions, password hashes, Telegram links or clinical tables; can request but not approve support access |
| `itopmed_portal` | patient portal (`withPortal()`) | column-level grants on the few tables a patient needs; every policy derives the patient from the presented session hash inside PostgreSQL (`portal_current_patient()`), so application code cannot widen what a patient sees. No grants on notes, diagnoses, allergies, vitals, encounters, staff accounts or audit reads. Unreleased lab results and draft invoices are filtered by policy. One deliberate exception: `PatientPaper` holds PDF copies of the papers the clinic printed for the patient (visit paper, prescription, study and lab reports, so they include the diagnosis the patient was handed on paper); the clinic role writes them after a print (`src/server/papers/keep.ts`, only with the patient portal module on), the portal role reads only its own rows (`portal_own`) and never the `refKey`; the platform role has no grant. |

## 3. Identity and sessions
* Three separate realms: `PlatformUser` (ITop Med staff), `User` (clinic staff) and `PatientAccount` (patients, one per patient per clinic) — separate tables, cookies (`itm_admin` SameSite=Strict, `itm_session` Lax, `itm_patient` Lax; `__Host-` prefix in production), session tables and database roles. No session can be elevated into another realm.
* Patient portal accounts are created by the front desk with a one-time activation code (12 characters, ~59 bits, 72 h, hash-only, handed over in person). The patient proves identity with the code plus date of birth and chooses their own login phone and password; activation runs atomically in `portal_activate()`. Patient sessions: 8 h absolute / 30 min idle. Lockout after 5 failures; 5 wrong birth dates burn the code.
* Opaque 160-bit session tokens; only SHA-256 hashes stored. Absolute + idle expiry (platform 8 h / 30 min, clinic 12 h / 60 min), revocation.
* Passwords: argon2id (OWASP parameters). Lockout after 5 failures (15 min) + per-IP/per-login rate limits.
* Sign-in: login name (`username`, lowercase, unique per realm) + password only (at least 8 characters). No email and no Telegram sign-in for staff or the console (2026-11-21); a forgotten password is replaced by the clinic's Administrator. Patients may open the portal from their clinic's bot (Mini App, Telegram-verified phone).
* No email anywhere (2026-11-21): accounts are created by an administrator with a login and a first password (an internal single-use invitation, hash-only, accepted on the server at once). Passwords are reset only through the clinic's Telegram bot (or by an administrator). The `email` columns are legacy, nullable and no longer written or shown.

*Decision:* sessions are implemented on maintained primitives (Oslo, argon2) following the Lucia v3 reference design, because packaged auth libraries did not fit two realms + RLS context + break-glass. WebAuthn/passkeys or SSO (OIDC) would be added through this same session layer.

## 4. Authorization
* RBAC: permission catalog + 12 role templates (`src/server/authz/permissions.ts`) copied into every clinic; clinics may customise their copies (UI pending).
* ABAC (Phases 5–6): care-relationship checks for EMR, branch scoping (`Membership.allBranches` + `MembershipBranch`), head-doctor oversight with audited reason.
* Administrative roles do **not** include `emr.read`.

### Speed under row-level security
* **Write `"tenantId" = …` in the query as well**, in Prisma `where`s and raw SQL. RLS alone is correct but slow: the policy is worked out for every row and the planner guesses badly. The explicit condition uses the index and stays inside what the policy allows.
* Under RLS PostgreSQL cannot use a trigram index for `LIKE`/similarity. Patient names are searched on the generated column `Patient.nameKey` (`itm_name_key()`; its twin in the program is `personNameKey()` in `src/lib/name-key.ts`: letter case, alphabet and usual spellings fold to one key, words match in any order).
* Under RLS PostgreSQL also expects very few rows: a query that joins whole tables (the patient base and its figures, `src/server/patients/base.ts`) sets `SET LOCAL enable_nestloop = off`, or it compares every row with every row (27 s instead of 0.1 s on the benchmark clinic).
* Sums and top-N lists are worked out in SQL, not by loading bills into Node. Next numbers come from `lastNumber()` (`src/server/clinic/numbering.ts`).
* `npm run bench` measures the busiest screens on a throw-away database with a large synthetic clinic (15 000 patients, 60 000 visits). Run it before and after a change to these queries.
* Never Prisma's `distinct` on a table that grows: it loads every row and sorts out the doubles in Node. Use `GROUP BY` / `DISTINCT` with a `LIMIT` in SQL.
* Independent services of one page run side by side (`Promise.all`, each its own transaction), never one after another.
* Generated columns are left out of a backup restore and computed again (`scripts/lib/backup.ts`).

### Speed on a slow line
Every round trip to the server costs ~200 ms, so what counts is how many there are and how much travels. `npm run speed` measures it on a synthetic clinic behind an artificial line (200 ms, 1.6 Mbit/s) and fails when a limit is passed; `tests/speed-rules.test.ts` keeps the rules below.
* **Compression.** Next.js flushes gzip after every row of a page and Node's default flush forgets what was compressed before: navigation data travelled 5-6 times larger than needed. `src/server/gentle-flush.ts` (installed by `src/instrumentation.ts`) corrects this in every installation.
* **Links** are `IntentLink` (ESLint refuses `next/link`): the next screen is prepared when the pointer, finger or focus is on the link, not for every visible link.
* **Coming back to a list is instant.** List screens export `unstable_dynamicStaleTime` and contain `<Fresh />` (or `<LiveFresh />` on live screens), which brings the data up to date behind the shown copy: after 30 s, after any sent form, or when the clinic's fingerprint moved. Always both together, and never on a record, payment or settings screen, where an old copy could be typed over newer data.
* **After a sign-in** the server redirects straight to the person's first screen (`staffHome()`); each redirect in between is one more round trip.
* A clinic page's frame costs one statement: whatever every page needs belongs in `resolveClinic`.

## 5. Modules / feature flags
`src/server/modules/catalog.ts` lists modules; `TenantModule` rows enable them per clinic (seeded from the plan). New module = folder in `src/server/<module>`, routes under `/c/[slug]/<module>`, migration with RLS, catalog entry. No forks per clinic.

## 6. Localization
next-intl without a locale in the URL. Resolution: account preference → language chosen in this browser → clinic default → `uz-Latn`. Catalog parity enforced by `npm run i18n:check` and a test. Dates/numbers via `Intl` (Node full-ICU supports `uz-Cyrl`).

## 7. PWA and devices
Manifest + service worker (`public/sw.js`). Static assets (hashed bundles, fonts, icons, clinic logos) are cached. Clinic workspace pages (`/c/<slug>/…`) are **network-first**; each page that arrives is also kept on the device **encrypted** (AES-GCM, non-extractable device key, IndexedDB `pages`) so the installed app keeps working offline: when the server cannot be reached (tried twice) the last copy opens, marked with when it was saved; when it is only slow (4 s) the copy is shown meanwhile, marked "slow", until the live answer is there. The main screens of the signed-in user are fetched in the background (at most every 2 hours, only while the person asks for nothing, with their bundles; screens whose opening is audited are excluded). Copies are bound to the user + clinic (`<meta name="itm-owner">`), expire after 3 days (max 150) and are all deleted on sign-out or when a sign-in page is requested. Actions, API responses and documents (files, PDFs) are never cached. Pages still send `Cache-Control: no-store` (the browser HTTP cache keeps nothing). Offline: a clinic form submitted without internet is captured at the `fetch` level (`Form` → `runOfflineAware`), kept encrypted in an IndexedDB outbox and replayed (same server action, same session) when `/api/health` answers again; each record is deleted as soon as the server accepts it. Validation/rule errors on replay, ended sessions and app updates are shown to the user in the outbox panel instead of being retried blindly (see SECURITY-AND-PRIVACY.md, “Offline outbox”). Install instructions for every platform live at `/install`. The PWA is not a native app; native iOS/Android clients will call a versioned API wrapping the same domain services (Phase 8+).

## 8. Rate limiting, jobs, storage
* Rate limiter: counters in PostgreSQL (UNLOGGED `RateLimitBucket`, atomic `rate_limit_hit()`, hashed keys), shared by every app instance; fails closed if the database is unreachable. `RATE_LIMIT_STORE=memory` exists only for special set-ups. The worker sweeps expired buckets.
* Background jobs (reminders, Telegram/SMS retries, integration sync): Redis-backed queue in a separate worker, outbox table for at-least-once delivery.
* Medical files: S3-compatible storage hosted per the data-residency decision, encryption, short-lived signed URLs, audited access.

## 9. Observability
Structured JSON logs with key-based redaction. Production: centralised logs, metrics, alerts on lockouts/RLS errors, scheduled audit-chain verification, error tracking with PHI scrubbing.
