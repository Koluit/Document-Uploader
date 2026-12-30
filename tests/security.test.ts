// Runs the real API against a throwaway database schema and a mocked Workday.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import * as schema from "../shared/schema";
import { createApp, errorHandler } from "../server/app";
import { createDatabase } from "../server/db";
import { hasSecondFactor } from "../server/security";
import { gzipSync } from "node:zlib";
import express from "express";
import { concurrencyLimit, guardSignIn } from "../server/security";
import { escapeXml, uploadDocuments } from "../server/workday";

const { generateDrizzleJson, generateMigration } = createRequire(import.meta.url)("drizzle-kit/api");

const SCHEMA = `test_${randomBytes(6).toString("hex")}`;
const PASSWORD = `pw-<&"'>-${randomBytes(8).toString("hex")}`;
const DOCUMENT = Buffer.from("TOP SECRET PAYSLIP ".repeat(10)).toString("base64");
const REFRESH = `rt-${randomBytes(12).toString("hex")}`;
const KEY1 = randomBytes(32).toString("base64");
const KEY2 = randomBytes(32).toString("base64");

const env: Record<string, string | undefined> = {
  INITIAL_ADMIN_EMAIL: "boss@example.com",
  WORKDAY_ENCRYPTION_KEY: `v1:${KEY1}`,
};

const identities: Record<string, { email: string | null; verifiedEmails: string[] }> = {
  admin: { email: "boss@example.com", verifiedEmails: ["boss@example.com"] },
  impostor: { email: null, verifiedEmails: [] }, // unverified claim to the admin address
  uploader: { email: "up@example.com", verifiedEmails: ["up@example.com"] },
  stranger: { email: "who@example.com", verifiedEmails: ["who@example.com"] },
};

const calls: { url: string; init: RequestInit }[] = [];
let workday: (url: string) => Response;
const ok = () => new Response("<env:Envelope></env:Envelope>", { status: 200 });

let server: Server;
let base: string;
let root: pg.Client;
let pool: pg.Pool;
const output: string[] = [];
const responses: string[] = [];
const originalLog = console.log;
const originalError = console.error;

async function api(user: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: {
      ...(user ? { "x-test-user": user } : {}),
      "x-requested-with": "document-uploader",
      ...(body ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  responses.push(text);
  return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
}

const connection = {
  authType: "basic", tenantUrl: "https://wd5-impl-services1.workday.com/", tenantName: "acme",
  apiVersion: "v43.1", username: "isu", clientId: "",
};

const file = {
  filename: "123_<pay>.pdf", contentType: "application/pdf", base64Data: DOCUMENT, workerId: "123&4",
  workerIdType: "Employee_ID", documentCategoryId: "DC_PAYSTUB", documentCategoryIdType: "Document_Category_ID",
};

const storedConnection = async () => (await root.query(`select * from ${SCHEMA}.workday_connection`)).rows[0];

before(async () => {
  root = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await root.connect();
  await root.query(`create schema ${SCHEMA}`);
  await root.query(`set search_path to ${SCHEMA}`);
  for (const statement of await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema))) {
    await root.query(statement.replaceAll('"public".', ""));
  }

  // The access tests run with the two-step requirement turned on.
  await root.query("insert into app_settings (id, require_mfa) values (1, true)");

  console.log = (...args) => { output.push(args.join(" ")); };
  console.error = (...args) => { output.push(args.join(" ")); };

  const database = createDatabase({ options: `-c search_path=${SCHEMA}` });
  pool = database.pool;
  const app = createApp({
    db: database.db,
    production: true,
    getEnv: (name) => env[name],
    authenticate: (req) => {
      const userId = req.get("x-test-user");
      return userId ? { userId, secondFactorVerified: hasSecondFactor(JSON.parse(req.get("x-test-fva") ?? "[0,0]")) } : null;
    },
    lookupIdentity: async (id) => identities[id],
    fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return workday(url);
    }) as typeof fetch,
  });
  app.use(errorHandler);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  console.log = originalLog;
  console.error = originalError;
  server?.close();
  await pool?.end();
  await root.query(`drop schema ${SCHEMA} cascade`);
  await root.end();
});

const ROUTES: [string, string][] = [
  ["GET", "/me"], ["GET", "/connection/status"], ["GET", "/connection"], ["PUT", "/connection"],
  ["DELETE", "/connection/secret"], ["POST", "/test-connection"], ["GET", "/categories"],
  ["PUT", "/categories"], ["POST", "/upload"], ["GET", "/users"], ["PUT", "/users/admin/role"],
  ["GET", "/audit"], ["GET", "/settings"], ["PUT", "/settings"], ["POST", "/check-categories"], ["GET", "/nope"],
];
const ADMIN_ONLY = ROUTES.filter(([, path]) => /^\/(connection($|\/secret)|test-connection|check-categories|users|audit|settings)/.test(path))
  .concat([["PUT", "/categories"]]);

describe("access control", () => {
  it("refuses every route without sign-in", async () => {
    for (const [method, path] of ROUTES) {
      assert.equal((await api(null, method, path)).status, 401, `${method} ${path}`);
    }
  });

  it("does not make an unverified address the first admin", async () => {
    assert.equal((await api("impostor", "GET", "/me")).body.role, null);
  });

  it("gives new accounts nothing", async () => {
    assert.equal((await api("stranger", "GET", "/me")).body.role, null);
    for (const [method, path] of ROUTES.filter(([, p]) => p !== "/me" && p !== "/nope")) {
      assert.equal((await api("stranger", method, path)).status, 403, `${method} ${path}`);
    }
  });

  it("reads the second factor from Clerk's fva claim", () => {
    assert.ok(hasSecondFactor([0, 0]) && hasSecondFactor([90, 90]));
    for (const fva of [[0, -1], null, undefined, []]) assert.equal(hasSecondFactor(fva), false, JSON.stringify(fva));
  });

  it("does not let a password-only session claim the first admin role", async () => {
    const me = await api("admin", "GET", "/me", undefined, { "x-test-fva": "[0,-1]" });
    assert.equal(me.body.role, null);
    assert.equal(me.body.secondFactorVerified, false);
  });

  it("sets up the first admin from the verified configured email", async () => {
    assert.equal((await api("admin", "GET", "/me")).body.role, "admin");
  });

  it("lets only admins grant roles, and keeps the last admin", async () => {
    await api("uploader", "GET", "/me");
    assert.equal((await api("admin", "PUT", "/users/uploader/role", { role: "uploader" })).status, 200);
    assert.equal((await api("uploader", "PUT", "/users/uploader/role", { role: "admin" })).status, 403);
    assert.equal((await api("admin", "PUT", "/users/admin/role", { role: null })).status, 409);
    assert.equal((await api("admin", "PUT", "/users/admin/role", { role: "uploader" })).status, 409);
    assert.equal((await api("admin", "PUT", "/users/impostor/role", { role: "uploader" })).status, 409);
  });

  it("refuses Uploaders on admin routes", async () => {
    for (const [method, path] of ADMIN_ONLY) {
      assert.equal((await api("uploader", method, path)).status, 403, `${method} ${path}`);
    }
  });

  it("refuses sessions without a second factor, whatever the role", async () => {
    calls.length = 0;
    for (const user of ["admin", "uploader"]) {
      for (const [method, path] of ROUTES.filter(([, p]) => p !== "/me" && p !== "/nope")) {
        for (const fva of ["[0,-1]", "null"]) {
          const result = await api(user, method, path, undefined, { "x-test-fva": fva });
          assert.equal(result.status, 403, `${user} ${method} ${path}`);
          assert.match(result.body.message, /Two-step verification/);
        }
      }
    }
    assert.equal(calls.length, 0);
  });

  it("does not require two-step until an admin turns it on", async () => {
    await root.query(`delete from ${SCHEMA}.app_settings`);
    const passwordOnly = { "x-test-fva": "[0,-1]" };
    assert.equal((await api("admin", "GET", "/me", undefined, passwordOnly)).body.mfaRequired, false);
    assert.equal((await api("admin", "GET", "/users", undefined, passwordOnly)).status, 200);
    await root.query(`insert into ${SCHEMA}.app_settings (id, require_mfa) values (1, true)`);
  });

  it("lets an admin turn the two-step requirement off and on", async () => {
    const passwordOnly = { "x-test-fva": "[0,-1]" };
    assert.equal((await api("admin", "GET", "/me")).body.mfaRequired, true);
    assert.equal((await api("admin", "PUT", "/settings", { requireMfa: false })).status, 200);
    assert.equal((await api("admin", "GET", "/users", undefined, passwordOnly)).status, 200);
    assert.equal((await api("stranger", "GET", "/users", undefined, passwordOnly)).status, 403);
    assert.equal((await api("admin", "PUT", "/settings", { requireMfa: true }, passwordOnly)).status, 409);
    assert.equal((await api("admin", "PUT", "/settings", { requireMfa: true })).status, 200);
    assert.equal((await api("admin", "GET", "/users", undefined, passwordOnly)).status, 403);
  });

  it("requires the CSRF header and a same-site origin", async () => {
    assert.equal((await api("admin", "PUT", "/categories", { categories: [] }, { "x-requested-with": "" })).status, 403);
    assert.equal((await api("admin", "PUT", "/categories", { categories: [] }, { origin: "https://evil.example" })).status, 403);
  });

  it("sends security headers", async () => {
    const { headers } = await api("admin", "GET", "/me");
    assert.match(headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
    assert.equal(headers.get("cache-control"), "no-store");
    assert.ok(headers.get("strict-transport-security"));
  });
});

describe("connection storage", () => {
  it("fails closed without a key", async () => {
    const key = env.WORKDAY_ENCRYPTION_KEY;
    env.WORKDAY_ENCRYPTION_KEY = undefined;
    assert.equal((await api("admin", "PUT", "/connection", { ...connection, secret: PASSWORD })).status, 503);
    assert.equal(await storedConnection(), undefined);
    env.WORKDAY_ENCRYPTION_KEY = key;
  });

  it("rejects unsafe tenant settings", async () => {
    for (const change of [
      { tenantUrl: "http://acme.workday.com" }, { tenantUrl: "https://localhost" }, { tenantUrl: "https://workday.com.evil.example" },
      { tenantUrl: "https://acme.workday.com/path" }, { tenantUrl: "https://u:p@acme.workday.com" },
      { tenantName: "../x" }, { apiVersion: 'v43.1"><x/>' },
    ]) {
      const result = await api("admin", "PUT", "/connection", { ...connection, ...change, secret: PASSWORD });
      assert.equal(result.status, 400, JSON.stringify(change));
    }
  });

  it("encrypts the secret at rest and never returns it", async () => {
    const saved = await api("admin", "PUT", "/connection", { ...connection, secret: PASSWORD });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.connection.secretSet, true);
    assert.equal("secret" in saved.body.connection, false);
    const row = await storedConnection();
    assert.equal(row.key_version, "v1");
    assert.ok(!JSON.stringify(row).includes(PASSWORD));
    assert.ok(!Buffer.from(row.secret_ciphertext, "base64").toString().includes(PASSWORD));
  });

  it("requires the secret again when the identity changes", async () => {
    for (const change of [
      { tenantUrl: "https://other.workday.com" }, { tenantName: "other" }, { username: "other" },
      { authType: "oauth", clientId: "client" },
    ]) {
      assert.equal((await api("admin", "PUT", "/connection", { ...connection, ...change })).status, 400, JSON.stringify(change));
    }
    assert.equal((await api("admin", "PUT", "/connection", { ...connection, apiVersion: "v42.0" })).status, 200);
    assert.equal((await api("admin", "PUT", "/connection", connection)).status, 200);
  });

  it("fails closed if the database row is tampered with", async () => {
    await root.query(`update ${SCHEMA}.workday_connection set tenant_url = 'https://attacker.workday.com'`);
    calls.length = 0;
    assert.equal((await api("uploader", "POST", "/upload", { files: [file] })).status, 503);
    assert.equal(calls.length, 0);
    await root.query(`update ${SCHEMA}.workday_connection set tenant_url = 'https://wd5-impl-services1.workday.com'`);
  });

  it("rotates to a new key", async () => {
    env.WORKDAY_ENCRYPTION_KEY = `v2:${KEY2},v1:${KEY1}`;
    assert.equal((await api("admin", "GET", "/connection")).body.connection.secretProblem, null);
    assert.equal((await storedConnection()).key_version, "v2");
    env.WORKDAY_ENCRYPTION_KEY = `v1:${KEY1}`;
    assert.equal((await api("admin", "POST", "/test-connection")).status, 503);
    env.WORKDAY_ENCRYPTION_KEY = `v2:${KEY2}`;
  });
});

describe("uploads", () => {
  it("uses only the stored connection", async () => {
    calls.length = 0;
    workday = ok;
    const result = await api("uploader", "POST", "/upload", {
      files: [file],
      config: { tenantUrl: "https://attacker.workday.com", tenantName: "evil", password: "x" },
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.totalSuccess, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://wd5-impl-services1.workday.com/ccx/service/acme/Staffing/v43.1");
    assert.equal(calls[0].init.redirect, "manual");
    const xml = String(calls[0].init.body);
    assert.ok(xml.includes(escapeXml(PASSWORD)));
    assert.ok(xml.includes("123_&lt;pay&gt;.pdf") && xml.includes("123&amp;4"));
  });

  it("does not echo secrets or document content from Workday faults", async () => {
    workday = () => new Response(`<faultstring>bad ${escapeXml(PASSWORD)} ${PASSWORD} ${DOCUMENT}</faultstring>`, { status: 500 });
    const result = await api("uploader", "POST", "/upload", { files: [file] });
    assert.equal(result.body.totalFailed, 1);
    assert.match(result.body.results[0].message, /^HTTP 500: bad \[redacted\]/);
  });

  it("does not follow redirects", async () => {
    calls.length = 0;
    workday = () => new Response(null, { status: 302, headers: { location: "https://evil.example" } });
    const result = await api("uploader", "POST", "/upload", { files: [file] });
    assert.match(result.body.results[0].message, /redirect/);
    assert.equal(calls.length, 1);
  });

  it("does not report success unless Workday sends a SOAP reply without a fault", async () => {
    for (const body of ["<html>Scheduled maintenance</html>", "", "<env:Envelope><env:Fault>no</env:Fault></env:Envelope>"]) {
      workday = () => new Response(body, { status: 200 });
      const { results, totalSuccess } = (await api("uploader", "POST", "/upload", { files: [file] })).body;
      assert.equal(totalSuccess, 0);
      assert.match(results[0].message, /did not confirm/);
    }
  });

  it("uses the stored secret for OAuth and connection tests", async () => {
    const oauth = { ...connection, authType: "oauth", clientId: "cid" };
    assert.equal((await api("admin", "PUT", "/connection", { ...oauth, secret: PASSWORD })).status, 400);
    assert.equal((await api("admin", "PUT", "/connection", { ...oauth, secret: "old", refreshToken: REFRESH })).status, 200);
    // Replacing one secret keeps the other.
    assert.equal((await api("admin", "PUT", "/connection", { ...oauth, secret: PASSWORD })).status, 200);
    assert.ok(!JSON.stringify(await storedConnection()).includes(REFRESH));
    calls.length = 0;
    workday = (url) => url.endsWith("/token") ? Response.json({ access_token: "tok-123" }) : ok();
    assert.equal((await api("admin", "POST", "/test-connection", { config: { tenantUrl: "https://x.workday.com" } })).status, 200);
    assert.equal(calls[0].url, "https://wd5-impl-services1.workday.com/ccx/oauth2/acme/token");
    assert.equal((calls[1].init.headers as any).Authorization, "Bearer tok-123");
    assert.equal(String(calls[0].init.body), `grant_type=refresh_token&refresh_token=${REFRESH}`);
    workday = () => Response.json({ error: "invalid_client", error_description: PASSWORD }, { status: 401 });
    assert.equal((await api("admin", "POST", "/test-connection")).status, 502);
  });

  it("syncs categories for admins through the stored connection", async () => {
    calls.length = 0;
    workday = (url) => url.endsWith("/token")
      ? Response.json({ access_token: "tok-123" })
      : new Response('<Get_References_Response><Reference_ID Descriptor="Visa"><Reference_ID_Data><ID>DC_VISA</ID></Reference_ID_Data></Reference_ID></Get_References_Response>');
    const result = await api("admin", "POST", "/check-categories");
    assert.deepEqual(result.body.types[0].items, [{ name: "Visa", id: "DC_VISA" }]);
    assert.equal(calls[1].url, "https://wd5-impl-services1.workday.com/ccx/service/acme/Integrations/v43.1");
    assert.equal((await api("uploader", "POST", "/check-categories")).status, 403);
    workday = (url) => url.endsWith("/token")
      ? Response.json({ access_token: "tok-123" })
      : new Response(`<faultstring>denied ${REFRESH} tok-123</faultstring>`, { status: 500 });
    assert.match((await api("admin", "POST", "/check-categories")).body.types[0].error, /denied \[redacted\] \[redacted\]/);
  });

  it("refuses compressed, oversized and value-stuffed bodies without calling Workday", async () => {
    calls.length = 0;
    const compressed = await fetch(`${base}/api/upload`, {
      method: "POST",
      headers: { "x-test-user": "uploader", "x-requested-with": "document-uploader", "content-type": "application/json", "content-encoding": "gzip" },
      body: Buffer.concat([gzipSync('{"a":1}'), Buffer.alloc(100_000)]),
    });
    assert.equal(compressed.status, 415);
    assert.equal((await api("uploader", "POST", "/upload", { files: Array(51).fill(file) })).status, 400);
    const big = { ...file, base64Data: "A".repeat(21 * 1024 * 1024) };
    assert.equal((await api("uploader", "POST", "/upload", { files: [big, big] })).status, 400);
    assert.equal((await api("uploader", "POST", "/upload", `{"files":[${"{},".repeat(300_000)}{}]}`)).status, 413);
    assert.equal(calls.length, 0);
  });

  it("runs one upload at a time for each user, and frees the slot afterwards", async () => {
    let finish!: () => void;
    let started!: () => void;
    const reached = new Promise<void>((resolve) => { started = resolve; });
    const held = new Promise<void>((resolve) => { finish = resolve; });
    const token = () => Response.json({ access_token: "tok-123" });
    workday = (url) => {
      if (url.endsWith("/token")) return token();
      started();
      return held.then(ok) as unknown as Response;
    };
    const first = api("uploader", "POST", "/upload", { files: [file] });
    await reached;
    const second = await api("uploader", "POST", "/upload", { files: [file] });
    assert.equal(second.status, 429);
    assert.equal(second.headers.get("retry-after"), "15");
    finish();
    assert.equal((await first).status, 200);
    workday = (url) => url.endsWith("/token") ? token() : ok();
    assert.equal((await api("uploader", "POST", "/upload", { files: [file] })).status, 200);
  });

  it("stops calling Workday when the batch runs out of time", async () => {
    const deadline = new AbortController();
    let sent = 0;
    const results = await uploadDocuments(
      (async () => { sent++; deadline.abort(); throw new Error("aborted"); }) as typeof fetch,
      { ...connection, authType: "basic", secret: "x" },
      [file, file, file],
      deadline.signal,
    );
    assert.equal(sent, 1);
    assert.match(results[0].message, /Check Workday/);
    assert.match(results[2].message, /Not sent/);
  });

  it("stops after the secret is deleted or access is revoked", async () => {
    assert.equal((await api("admin", "DELETE", "/connection/secret")).body.connection.secretSet, false);
    assert.equal((await api("uploader", "POST", "/upload", { files: [file] })).status, 409);
    await api("admin", "PUT", "/users/uploader/role", { role: null });
    assert.equal((await api("uploader", "POST", "/upload", { files: [file] })).status, 403);
  });
});

describe("sign-in guard", () => {
  async function serve(signIn: express.RequestHandler, options: Parameters<typeof guardSignIn>[1]) {
    const app = express();
    app.use(...guardSignIn(signIn, options), (_req: express.Request, res: express.Response) => { res.json({}); });
    const guarded = createServer(app);
    await new Promise<void>((resolve) => guarded.listen(0, resolve));
    const url = `http://127.0.0.1:${(guarded.address() as AddressInfo).port}`;
    return { status: async () => (await fetch(url)).status, close: () => guarded.close() };
  }

  it("rate limits before sign-in is checked", async () => {
    let checks = 0;
    const app = await serve((_req, _res, next) => { checks++; next(); }, { perMinute: 2 });
    assert.deepEqual([await app.status(), await app.status(), await app.status()], [200, 200, 429]);
    assert.equal(checks, 2);
    app.close();
  });

  it("caps checks in progress and gives up on slow ones", async () => {
    const waiting: (() => void)[] = [];
    const app = await serve((_req, _res, next) => { waiting.push(() => next()); }, { perIp: 1, timeoutMs: 100 });
    const first = app.status();
    while (!waiting.length) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(await app.status(), 429);
    assert.equal(await first, 503);
    // Still working, so still counted; finishing late frees the slot without answering twice.
    assert.equal(await app.status(), 429);
    waiting[0]();
    assert.equal(await app.status(), 503);
    assert.equal(waiting.length, 2);
    waiting[1]();
    app.close();
  });
});

describe("upload slots", () => {
  it("are not lost when the caller leaves during an earlier step", async () => {
    const limit = concurrencyLimit(1, 1);
    let arrived!: () => void;
    let passed!: () => void;
    const waiting = new Promise<void>((resolve) => { arrived = resolve; });
    const earlierStepDone = new Promise<void>((resolve) => { passed = resolve; });
    let first = true;
    const app = express();
    app.post("/", async (_req, res, next) => {
      res.locals.user = { id: "u" };
      if (first) {
        first = false;
        const closed = new Promise((resolve) => res.once("close", resolve));
        arrived();
        await closed;
        next();
        passed();
      } else next();
    }, limit.gate, express.json(), (_req, res) => limit.run(res, async () => { res.json({}); }));
    const slots = createServer(app);
    await new Promise<void>((resolve) => slots.listen(0, resolve));
    const url = `http://127.0.0.1:${(slots.address() as AddressInfo).port}`;
    const post = (signal?: AbortSignal) =>
      fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal });

    const caller = new AbortController();
    const abandoned = post(caller.signal).catch(() => "aborted");
    await waiting;
    caller.abort();
    assert.equal(await abandoned, "aborted");
    await earlierStepDone;
    assert.equal((await post()).status, 200);
    slots.close();
  });
});

describe("history and logs", () => {
  it("records who did what, without secrets or document content", async () => {
    const { entries } = (await api("admin", "GET", "/audit")).body;
    const actions = new Set(entries.map((e: any) => e.action));
    for (const action of ["access.first_admin", "access.changed", "connection.saved", "connection.tested",
      "connection.key_rotated", "connection.secret_deleted", "upload"]) {
      assert.ok(actions.has(action), action);
    }
    assert.ok(entries.every((e: any) => e.actor && e.at));
    const stored = JSON.stringify((await root.query(`select * from ${SCHEMA}.audit_events`)).rows);
    for (const value of [PASSWORD, REFRESH, DOCUMENT, "tok-123", KEY1, KEY2]) assert.ok(!stored.includes(value));
  });

  it("keeps secrets and content out of responses and server logs", async () => {
    await api("admin", "PUT", "/connection", `{"secret": "${DOCUMENT}" broken`);
    const everything = [...responses, ...output].join("\n");
    for (const value of [PASSWORD, escapeXml(PASSWORD), REFRESH, DOCUMENT, "tok-123", KEY1, KEY2]) {
      assert.ok(!everything.includes(value));
    }
  });
});
