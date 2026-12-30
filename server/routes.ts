import express, { type Express, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { categorySchema, connectionInputSchema, settingsSchema, MAX_UPLOAD_BYTES, MAX_UPLOAD_FILES, USER_ROLES, type CurrentUser, type UploadResponse, type UserRole } from "@shared/schema";
import { finishAudit, listAudit, recordAudit } from "./audit";
import { getCategories, replaceCategories } from "./categories";
import { ConnectionStore } from "./connection";
import { ENCRYPTION_KEY_ENV, SecretStorageError } from "./crypto";
import type { Database } from "./db";
import { HttpError } from "./errors";
import { concurrencyLimit, csrfProtection, limiter } from "./security";
import { isMfaRequired, setMfaRequired } from "./settings";
import { listUsers, resolveUser, setUserRole, type LookupIdentity } from "./users";
import { buildEndpoint, fetchWorkdayCategories, testConnection, uploadDocuments, uploadFileSchema, type FetchLike } from "./workday";

export interface AppDependencies {
  db: Database;
  /** The signed-in user and whether this session passed a second factor, or null. */
  authenticate: (req: Request) => { userId: string; secondFactorVerified: boolean } | null | undefined;
  lookupIdentity: LookupIdentity;
  fetchImpl: FetchLike;
  getEnv: (name: string) => string | undefined;
  production: boolean;
}

function parse<T extends z.ZodTypeAny>(schema: T, body: unknown): z.output<T> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    // Report the field and rule only, never the submitted value.
    const issue = parsed.error.issues[0];
    const field = issue.path.join(".");
    throw new HttpError(400, issue.code === "invalid_value" ? `Invalid value for ${field}` : `Invalid request${field ? ` (${field})` : ""}: ${issue.message}`);
  }
  return parsed.data;
}

const uploadRequestSchema = z.object({
  files: z.array(uploadFileSchema).min(1).max(MAX_UPLOAD_FILES)
    .refine(
      (files) => files.reduce((total, f) => total + Buffer.byteLength(f.base64Data, "base64"), 0) <= MAX_UPLOAD_BYTES,
      `Files in one request may total at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`,
    ),
});

/**
 * Parsing allocates far more than the body's size when it holds millions of tiny values, so
 * count the characters that start one before parsing. The largest valid upload is well under this.
 */
function limitJsonValues(_req: unknown, _res: unknown, body: Buffer) {
  let count = 0;
  for (let i = 0; i < body.length; i++) {
    // "," "[" "{"
    if ((body[i] === 0x2c || body[i] === 0x5b || body[i] === 0x7b) && ++count > 250_000) {
      throw new HttpError(413, "The request has too many values.");
    }
  }
}

/** Compressed bodies are refused: the client never sends them. */
const jsonBody = (limit: string) => express.json({ limit, inflate: false, verify: limitJsonValues });
const roleSchema = z.object({ role: z.enum(USER_ROLES).nullable() });
const categoriesSchema = z.object({
  categories: z.array(categorySchema).max(5000)
    .refine((list) => new Set(list.map((c) => c.id)).size === list.length, "Category IDs must be unique"),
});
const auditQuerySchema = z.object({
  before: z.coerce.number().int().positive().optional(),
  action: z.string().max(64).optional(),
});

const me = (res: Response) => res.locals.user as CurrentUser;

export function registerRoutes(app: Express, deps: AppDependencies) {
  const { db, fetchImpl } = deps;
  const connections = new ConnectionStore(db, () => deps.getEnv(ENCRYPTION_KEY_ENV), !deps.production);
  const api = express.Router();

  // Everything under /api is authenticated here, before any request body is read.
  api.use(limiter(600));
  api.use(async (req, res, next) => {
    const session = deps.authenticate(req);
    if (!session) {
      res.status(401).json({ message: "Sign in required." });
      return;
    }
    const { userId, secondFactorVerified } = session;
    res.locals.secondFactorVerified = secondFactorVerified;
    res.locals.mfaRequired = await isMfaRequired(db);
    res.locals.mfaSatisfied = secondFactorVerified || !res.locals.mfaRequired;
    // Where two-step is required, a password-only session must not claim the first admin role either.
    const initialAdminEmail = res.locals.mfaSatisfied ? deps.getEnv("INITIAL_ADMIN_EMAIL") : undefined;
    res.locals.user = await resolveUser(db, userId, deps.lookupIdentity, initialAdminEmail);
    next();
  });
  api.use(csrfProtection);

  // The one route a user without access or without a required second factor can call.
  api.get("/me", (_req, res) => {
    const { id, email, role } = me(res);
    res.json({
      id, email, role,
      secondFactorVerified: res.locals.secondFactorVerified === true,
      mfaRequired: res.locals.mfaRequired !== false,
    });
  });

  // Deny by default: every route below needs a role, and a second factor where required.
  const allow = (...roles: UserRole[]): RequestHandler => (_req, res, next) => {
    if (res.locals.mfaSatisfied !== true) {
      res.status(403).json({ message: "Two-step verification is required. Set it up, then sign out and sign in again." });
      return;
    }
    const role = me(res).role;
    if (!role || !roles.includes(role)) {
      res.status(403).json({ message: "You do not have access to this." });
      return;
    }
    next();
  };
  const anyRole = allow("admin", "uploader");
  const adminOnly = allow("admin");
  const smallBody = jsonBody("64kb");
  // Each running upload holds its files in memory and calls Workday one file at a time.
  const uploads = concurrencyLimit(4, 1);

  api.get("/connection/status", anyRole, async (_req, res) => {
    res.json({ configured: await connections.isConfigured() });
  });

  api.get("/connection", adminOnly, async (_req, res) => {
    res.json({ connection: await connections.view(me(res)) });
  });

  api.put("/connection", adminOnly, limiter(20), smallBody, async (req, res) => {
    await connections.save(me(res), parse(connectionInputSchema, req.body));
    res.json({ connection: await connections.view(me(res)) });
  });

  api.delete("/connection/secret", adminOnly, limiter(20), async (_req, res) => {
    await connections.deleteSecret(me(res));
    res.json({ connection: await connections.view(me(res)) });
  });

  api.post("/test-connection", adminOnly, limiter(10), async (_req, res) => {
    const actor = me(res);
    try {
      const connection = await connections.load(actor);
      const message = await testConnection(fetchImpl, connection);
      await recordAudit(db, actor, "connection.tested", "success", { endpoint: buildEndpoint(connection) });
      res.json({ success: true, message });
    } catch (error) {
      const message = error instanceof HttpError || error instanceof SecretStorageError
        ? error.message
        : "Connection test failed unexpectedly.";
      await recordAudit(db, actor, "connection.tested", "failed", { message });
      throw error;
    }
  });

  // Uploaders need the list to label their documents; only admins can change it.
  api.get("/categories", anyRole, async (_req, res) => {
    res.json(await getCategories(db));
  });

  api.put("/categories", adminOnly, limiter(30), jsonBody("5mb"), async (req, res) => {
    await replaceCategories(db, me(res), parse(categoriesSchema, req.body).categories);
    res.json(await getCategories(db));
  });

  api.post("/check-categories", adminOnly, limiter(10), async (_req, res) => {
    const actor = me(res);
    const types = await fetchWorkdayCategories(fetchImpl, await connections.load(actor));
    await recordAudit(db, actor, "categories.checked", types.some((t) => t.error) ? "failed" : "success", {
      count: types.reduce((total, t) => total + t.items.length, 0),
    });
    res.json({ types });
  });

  // 45 MB holds MAX_UPLOAD_BYTES as base64 plus the file details.
  api.post("/upload", anyRole, limiter(20), uploads.gate, jsonBody("45mb"), (req, res) => uploads.run(res, async () => {
    // Any connection details sent by the client are dropped by the schema.
    const { files } = parse(uploadRequestSchema, req.body);
    const actor = me(res);
    const connection = await connections.load(actor);
    const { categories } = await getCategories(db);
    const categoryNames = new Map(categories.map((c) => [c.id, c.name]));

    const details = {
      tenantName: connection.tenantName,
      endpoint: buildEndpoint(connection),
      totalFiles: files.length,
      files: files.map((f) => ({
        filename: f.filename,
        workerId: f.workerId,
        category: categoryNames.get(f.documentCategoryId) || f.documentCategoryId,
      })),
    };
    // Written first: if the history cannot be recorded, nothing is sent.
    const auditId = await recordAudit(db, actor, "upload", "started", details);

    let results;
    try {
      results = await uploadDocuments(fetchImpl, connection, files);
    } catch (error) {
      await finishAudit(db, auditId, "failed", {
        ...details, message: error instanceof HttpError ? error.message : "Upload failed",
      });
      throw error;
    }

    const response: UploadResponse = {
      results,
      totalSuccess: results.filter((r) => r.success).length,
      totalFailed: results.filter((r) => !r.success).length,
    };
    const outcome = response.totalFailed === 0 ? "success" : response.totalSuccess === 0 ? "failed" : "partial";
    await finishAudit(db, auditId, outcome, {
      ...details,
      totalSuccess: response.totalSuccess,
      totalFailed: response.totalFailed,
      files: details.files.map((file, i) => ({ ...file, success: results[i].success, message: results[i].message })),
    });
    res.json(response);
  }));

  api.get("/users", adminOnly, async (_req, res) => {
    res.json({ users: await listUsers(db) });
  });

  api.put("/users/:id/role", adminOnly, limiter(60), smallBody, async (req, res) => {
    const { role } = parse(roleSchema, req.body);
    await setUserRole(db, me(res), String(req.params.id), role);
    res.json({ users: await listUsers(db) });
  });

  api.get("/settings", adminOnly, (_req, res) => {
    res.json({ requireMfa: res.locals.mfaRequired });
  });

  api.put("/settings", adminOnly, limiter(20), smallBody, async (req, res) => {
    const { requireMfa } = parse(settingsSchema, req.body);
    if (requireMfa && res.locals.secondFactorVerified !== true) {
      throw new HttpError(409, "Sign in with two-step verification before requiring it, so you are not locked out.");
    }
    await setMfaRequired(db, me(res), requireMfa);
    res.json({ requireMfa });
  });

  api.get("/audit", adminOnly, async (req, res) => {
    const query = parse(auditQuerySchema, req.query);
    res.json({ entries: await listAudit(db, { ...query, limit: 50 }) });
  });

  api.use((_req, res) => {
    res.status(404).json({ message: "Not found." });
  });

  app.use("/api", api);
}
