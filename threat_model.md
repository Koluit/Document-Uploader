# Threat Model

## Project Overview
Document Uploader is a single-company internal web app that uploads employee documents into Workday worker profiles through the Staffing `Put_Worker_Document` SOAP API. It uses a React/Vite browser client, an Express 5 API, PostgreSQL via Drizzle, Replit-managed Clerk for sign-in, and one shared Workday connection (ISU password or OAuth refresh token). It is deployed on Replit Autoscale. There are no payments or multi-tenant customer accounts.

## Assets
- **Employee documents and identifiers** — files, worker IDs, document categories, comments, and audit history. Files may contain payslips, tax forms, identification, and other sensitive identity data. They must not be disclosed to unauthorized users or logged.
- **Workday credentials** — the shared ISU password or OAuth client secret/refresh token. They are encrypted at rest with AES-256-GCM and must never be returned to browsers, logged, or sent to an unapproved host.
- **User accounts and roles** — Clerk identities plus app roles (`admin`, `uploader`, or no access). Role assignment controls who can upload documents and administer the integration.
- **Application secrets** — `WORKDAY_ENCRYPTION_KEY`, Clerk secret key, and database connection. These must not appear in the client bundle or logs.
- **Availability of the shared integration** — the single app instance pool and shared Workday tenant must not be monopolized by one caller.

## Trust Boundaries
- **Browser to API** — every `/api` route except the Clerk proxy must authenticate a Clerk session and authorize a role server-side. The browser is untrusted; route guards are only UX.
- **API to PostgreSQL** — Drizzle queries must remain parameterized and role/secret changes must be serialized where concurrent requests could bypass a check.
- **API to Workday** — outbound hosts and redirects are constrained to approved HTTPS Workday tenant origins; credentials must not leak into responses, logs, or audit records.
- **Public to authenticated/admin** — static assets and Clerk sign-in/proxy endpoints are public; document upload requires `admin` or `uploader`; connection, categories, users, and audit administration require `admin`.
- **Server to Clerk** — session verification and identity lookup rely on Clerk. The app must not let caller-controlled hosts or tokens cause unbounded backend work or bypass role checks.

## Scan Anchors
- Production entry: `server/index.ts` (Clerk + DB + static wiring) and `server/app.ts` (app factory); API routes in `server/routes.ts`.
- Highest-risk code: `server/index.ts`/`server/middlewares/clerkProxyMiddleware.ts` (public auth boundary), `server/workday.ts` (SSRF/XML/outbound requests), `server/connection.ts` + `server/crypto.ts` (secret handling), `server/users.ts` (bootstrap/roles), `client/src/lib/config.ts` (CSV/XLSX parsing).
- Public surface: static client, Clerk sign-in/up, `/api/__clerk`. Authenticated surface: `/api/me`. Role-gated surface: all other `/api` routes. Admin-only surface: connection, categories write/sync, users, audit.
- Dev/test-only unless proven reachable: `server/vite.ts`, `tests/`, `script/build.ts`, browser test Clerk stub. Tests instantiate a fake auth provider; production uses Clerk.
- Deployment is Autoscale; no user files or DB files are written to local disk. Rate-limit counters are per instance. Documents are not persisted by the app.

## Threat Categories

### Spoofing
Clerk must authenticate every API request before data is returned or actions occur. The server requires a second factor when the admin-controlled setting is on (off by default). Where it is off, a password-only compromised staff account can use its assigned role. First-admin bootstrap must rely only on verified email addresses and must remain race-safe; role changes must re-check the actor under a database lock.

### Tampering
Connection settings and categories are admin-only and validated with Zod. Workday secrets must be bound to the tenant/auth identity so a tampered database row cannot redirect them. State-changing requests must carry the custom CSRF header and a same-site Origin; CORS is not enabled. Upload metadata must not be interpreted as XML or SQL.

### Repudiation
Security-relevant actions (uploads, connection changes/tests, category changes, role changes, first-admin setup) must be recorded in append-only audit events with actor and timestamp. Audit details must not contain secrets, tokens, document content, or raw Workday responses. The app has no audit edit/delete route.

### Information Disclosure
API responses must not expose Workday passwords, client secrets, refresh tokens, or document contents. Connection views are metadata-only; Workday error text is redacted and length-limited; logs record method/path/status only. The client bundle must contain only public Clerk identifiers. Admin-only user and audit endpoints must enforce roles server-side.

### Denial of Service
Unauthenticated Clerk token verification must not allow unlimited attacker-triggered JWKS refreshes before the app's rate limiter. Request parsers and validators must reject oversized/compressed inputs without crashing the process or exhausting memory; `.max()` on a Zod array is not sufficient if the installed validator still visits every element. Upload batches must have aggregate file/byte/time/concurrency bounds, not just per-request limits. Admin-side file parsing must not accept unbounded workbooks/CSV.

### Elevation of Privilege
Role checks must be enforced on the server for every sensitive route; frontend route guards are not controls. Admin management of the connection, categories, users, and audit history must deny uploaders and role-less accounts. SQL identifiers and paths must not be built from caller input. Workday tenant URLs must remain restricted to HTTPS Workday hosts with no credentials, port, path, query, or fragment, and redirects must not be followed.