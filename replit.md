# Document Uploader

## Overview
Document Uploader is a tool for bulk uploading documents into worker profiles in Workday using the Put_Worker_Document SOAP API from the Staffing web service.

## Architecture
- **Frontend**: React + TypeScript with Vite, using shadcn/ui components and Tailwind CSS
- **Backend**: Express.js server that builds SOAP XML requests and sends them to Workday's API
- **Database**: PostgreSQL via Drizzle (users and roles, one shared Workday connection, categories, audit history). `npm run db:push` applies the schema in development; Publish applies it to production
- **Sign-in**: Replit-managed Clerk; roles live in the app database, not in Clerk
- Single company, single shared Workday connection

## Security Model
- Every `/api` route requires sign-in. New accounts have no role and can only call `GET /api/me`
- Every route except `GET /api/me`, and first-admin setup, also requires a session that passed a second factor (Clerk's `fva` claim) when the admin setting "Require two-step verification" is on (Admin > People). Default: off everywhere. MFA must be enabled in the Clerk dashboard wherever it is required
- Roles: `admin` (everything) and `uploader` (upload, read categories and whether a connection exists). The last admin cannot be removed
- First admin: the account whose **verified** email equals `INITIAL_ADMIN_EMAIL`, only while no admin exists. Set it as a secret, never in `.replit`, so copies don't inherit it. Setup steps for a new copy are in `README.md`
- The password, or client secret and refresh token, are write-only, encrypted with AES-256-GCM and bound to tenant URL, tenant name, auth method, username and client ID; changing any of these requires re-entering it
- `WORKDAY_ENCRYPTION_KEY` (secret): `v1:<base64 32 bytes>`, e.g. from `openssl rand -base64 32`. Without it, saving, testing and uploading fail. Production needs its own value
- Key rotation: set `v2:<new>,v1:<old>`, restart, open Admin > Connection (re-encrypts), then remove `v1`. The History tab records the rotation
- State-changing requests need the `X-Requested-With: document-uploader` header and a same-site Origin; CORS is deliberately not enabled
- Rate limits are per server instance. CSP is applied in production only (Vite dev needs inline scripts)
- Request limits (`shared/schema.ts`, `server/security.ts`): 50 files and 30 MB per upload request (the client batches), 4 minutes of Workday time per batch, 4 uploads at once per instance and 1 per user; compressed JSON bodies are refused. Sign-in checks are rate limited and capped before Clerk runs, and calls to Clerk's API time out after 5s
- Never log or store secrets, tokens, document content or raw Workday response bodies
- Audit history has no edit or delete path in the app

## Key Features
- **Upload tab** (default): Drag & drop files or use file/folder picker; auto-detects Worker ID from filename (before first underscore)
- **Review tab**: Table showing all files with editable per-file Worker ID, ID Type, Document Category, and Comment. Bulk actions to apply category/comment to selected files.
- **Results tab**: Per-file success/failure dashboard after upload
- **Admin page** (`/admin`, admins only): Connection, Categories, People, History
  - **Categories**: Sync from Workday, or import CSV or Excel (.xlsx/.xls); replace or append; manual add/edit/delete. Shared by all users
- Automatic file-to-base64Binary conversion in the browser
- SOAP XML envelope construction matching Workday's Put_Worker_Document_Request schema
- Per-file metadata: each file can have different Worker ID, category, and comment

## File Structure
- `shared/schema.ts` — Drizzle tables, Zod schemas, shared types, default categories
- `server/index.ts` — Production wiring: Clerk, database, static files / Vite
- `server/app.ts`, `server/routes.ts` — App factory (testable with fake sign-in and fetch) and routes
- `server/workday.ts` — URL validation, SOAP XML, OAuth token, outbound requests
- `server/connection.ts`, `server/crypto.ts` — Encrypted connection storage and key ring
- `server/users.ts`, `server/audit.ts`, `server/categories.ts`, `server/security.ts`
- `client/src/pages/`, `client/src/components/admin/` — UI
- `tests/category-file.test.ts` — import limits (`npm test`)
- `tests/security.test.ts` — `npm test`; uses a throwaway database schema and a mocked Workday
- `tests/screens.browser.ts` — `npm run test:browser`; the signed-in screens in Chromium against the production client build, with a stand-in for Clerk (`tests/support/clerk-stub.tsx`), so Clerk's own sign-in is not covered

## Category Mapping
- Categories stored in the `document_categories` table as `{ name, id, idType?, description?, inactive?, usage? }[]`
- Import from CSV (.csv/.tsv/.txt) or Excel (.xlsx/.xls) — columns auto-detected by header names
- Imports are parsed in a web worker with limits: 5 MB file, 50 MB unpacked, 20,000 rows, 100 columns, 5,000 categories, 10 seconds (`client/src/lib/category-file.ts`)
- Excel parsing uses SheetJS vendored at `vendor/xlsx-*.tgz`. The npm registry's `xlsx` is stuck on a vulnerable 0.18.5; upgrade by downloading a newer tarball from https://cdn.sheetjs.com. `npm audit` may not flag future issues in the vendored copy, so check SheetJS releases
- Expected columns: Document Category Name, ID, ID Type, Description, Inactive, Usage (Name and ID required)
- ID Type determines the Workday reference type sent in the SOAP XML:
  - `Document_Category_ID` — Custom/tenant-defined categories (default)
  - `Document_Category__Workday_Owned__ID` — Workday built-in categories
  - `WID` — Workday internal ID
- Import modes: Replace existing categories or Append to existing list (deduplication by ID)
- Manual management: Add new category, inline edit existing, delete individual categories
- Inactive categories excluded from dropdowns on the upload Review tab
- Dropdown shows category Name; Workday API receives the ID with its correct ID Type
- Default categories provided; can reset to defaults at any time
- Categories customised in a browser before server storage are not migrated; re-import them

## API Endpoints
- Any signed-in user: `GET /api/me`
- Admin or Uploader: `GET /api/connection/status`, `GET /api/categories`, `POST /api/upload` (files only; the stored connection is used)
- Admin: `GET|PUT /api/connection`, `DELETE /api/connection/secret`, `POST /api/test-connection`, `PUT /api/categories`, `POST /api/check-categories` (read-only Get_References behind "Sync from Workday"), `GET /api/users`, `PUT /api/users/:id/role`, `GET|PUT /api/settings`, `GET /api/audit`

## Page Flow
1. `/` — Signed out: landing page. Signed in: Upload, Review, Results (or "Access pending")
2. `/admin` — Admins only
3. `/guide` — Step-by-step usage guide
4. `/sign-in`, `/sign-up`

## Workday Integration
- Uses Staffing WSDL Put_Worker_Document_Request operation
- ISU mode sends WS-Security username/password headers; OAuth mode exchanges the tenant API Client for Integrations refresh token and sends the access token as a Bearer token
- Each file uploaded as separate SOAP request with its own metadata
- Browser sends only documents and their metadata; the server adds the stored credentials. Documents are not stored
- Redirects from Workday are never followed
- File content encoded as base64Binary
- API version configurable (default v43.1)
- URL validation: HTTPS workday.com/myworkday.com hosts only, no path (localhost only outside production)
