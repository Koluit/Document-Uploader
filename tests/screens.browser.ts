// Clicks through the signed-in screens in Chromium: the production client build and the
// real API, with a throwaway database schema, a mocked Workday and a stand-in for Clerk.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright-core";
import * as XLSX from "xlsx";
import * as schema from "../shared/schema";
import { createApp, errorHandler } from "../server/app";
import { createDatabase } from "../server/db";

const { generateDrizzleJson, generateMigration } = createRequire(import.meta.url)("drizzle-kit/api");
const project = path.resolve(import.meta.dirname, "..");

const SCHEMA = `browser_${randomBytes(6).toString("hex")}`;
const PASSWORD = `pw-${randomBytes(12).toString("hex")}`;
const CLIENT_SECRET = `cs-${randomBytes(12).toString("hex")}`;
const REFRESH = `rt-${randomBytes(12).toString("hex")}`;
const SECRETS = [PASSWORD, CLIENT_SECRET, REFRESH];

const env: Record<string, string | undefined> = {
  INITIAL_ADMIN_EMAIL: "boss@example.com",
  WORKDAY_ENCRYPTION_KEY: `v1:${randomBytes(32).toString("base64")}`,
};
const emails: Record<string, string> = {
  admin: "boss@example.com",
  newcomer: "new@example.com",
  colleague: "colleague@example.com",
  uploader: "up@example.com",
};

/** Accepts everything except files whose name contains "rejected". Echoes no secrets. */
const fakeWorkday = (async (url: string, init: RequestInit) => {
  if (url.endsWith("/token")) return Response.json({ access_token: "tok-browser" });
  return String(init.body).includes("rejected")
    ? new Response("<faultstring>Worker not found</faultstring>", { status: 500 })
    : new Response("<env:Envelope></env:Envelope>");
}) as typeof fetch;

let root: pg.Client;
let pool: pg.Pool;
let server: Server;
let browser: Browser;
let base: string;
let buildDir: string;

const contexts: BrowserContext[] = [];
const problems: string[] = [];
/** Everything the API sent to any browser, to prove secrets never leave the server. */
const received: Promise<string>[] = [];

/** A separate browser for one person, or for nobody if no user is given. */
async function open(user: string | null, route = "/"): Promise<Page> {
  const context = await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } });
  contexts.push(context);
  context.setDefaultTimeout(10_000);
  // Web fonts are the only outside requests; keep the checks offline.
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ contentType: "text/css", body: "" }));
  if (user) await context.addCookies([{ name: "test-user", value: user, url: base }]);
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(`${user}: ${error.message}`));
  page.on("console", (message) => {
    // Refused requests are expected in places; the screens' handling of them is asserted directly.
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) {
      problems.push(`${user}: ${message.text()}`);
    }
  });
  page.on("response", (response) => {
    if (response.url().includes("/api/")) received.push(response.text().catch(() => ""));
    if (response.status() === 500) problems.push(`${user}: HTTP 500 from ${response.url()}`);
  });
  await page.goto(route);
  return page;
}

/** A tiny workbook that keeps the spreadsheet library busy: it expands every hyperlink cell by cell. */
function endlessWorkbook(): Buffer {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Name", "ID"]]), "Categories");
  const zip = XLSX.CFB.read(XLSX.write(book, { type: "buffer", bookType: "xlsx" }), { type: "buffer" });
  const sheet = XLSX.CFB.find(zip, "/xl/worksheets/sheet1.xml")!;
  sheet.content = Buffer.from(Buffer.from(sheet.content as Uint8Array).toString().replace(
    "</worksheet>",
    `<hyperlinks>${'<hyperlink ref="A1:A100000" location="A1"/>'.repeat(2000)}</hyperlinks></worksheet>`,
  ));
  return XLSX.CFB.write(zip, { fileType: "zip", type: "buffer" }) as Buffer;
}

const visible = (locator: Locator) => locator.first().waitFor({ state: "visible" });
const gone = (locator: Locator) => locator.first().waitFor({ state: "hidden" });
const id = (page: Page, testId: string) => page.getByTestId(testId);

async function choose(page: Page, trigger: Locator, option: string) {
  await trigger.click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

/** Gives a person a role directly, for checks that are not about granting it. */
async function seedUser(user: string, role: "admin" | "uploader") {
  await root.query(
    "insert into app_users (id, email, role) values ($1, $2, $3) on conflict (id) do update set role = $3",
    [user, emails[user], role],
  );
}

async function assertNoSecretsOn(page: Page) {
  const shown = await page.evaluate(() => [
    document.documentElement.outerHTML,
    ...Array.from(document.querySelectorAll("input, textarea"), (el) => (el as HTMLInputElement).value),
    JSON.stringify(localStorage),
    JSON.stringify(sessionStorage),
    document.cookie,
  ].join("\n"));
  const everything = [shown, ...await Promise.all(received)].join("\n");
  for (const secret of SECRETS) assert.ok(!everything.includes(secret), "a saved secret reached the browser");
}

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

  // Build as for publishing, so the production Content-Security-Policy applies too.
  process.env.NODE_ENV = "production";
  buildDir = await mkdtemp(path.join(tmpdir(), "screens-"));
  const { build } = await import("vite");
  await build({
    configFile: path.join(project, "vite.config.ts"),
    logLevel: "error",
    resolve: {
      alias: [{ find: /^@clerk\/react(\/internal)?$/, replacement: path.join(project, "tests/support/clerk-stub.tsx") }],
    },
    build: { outDir: buildDir, emptyOutDir: true },
  });

  const database = createDatabase({ options: `-c search_path=${SCHEMA}` });
  pool = database.pool;
  const app = createApp({
    db: database.db,
    production: true,
    getEnv: (name) => env[name],
    // A "test-password-only" cookie stands for a session that never passed a second factor.
    authenticate: (req) => {
      const cookies = req.get("cookie") ?? "";
      const userId = cookies.match(/(?:^|; )test-user=([^;]+)/)?.[1];
      return userId ? { userId, secondFactorVerified: !/(?:^|; )test-password-only=/.test(cookies) } : null;
    },
    lookupIdentity: async (user) => ({ email: emails[user], verifiedEmails: [emails[user]] }),
    fetchImpl: fakeWorkday,
  });
  app.use(express.static(buildDir));
  app.use("/{*path}", (_req, res) => res.sendFile(path.join(buildDir, "index.html")));
  app.use(errorHandler);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // Keep the API's request log out of the test report.
  console.log = () => {};
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });
});

afterEach(async () => {
  await Promise.all(contexts.splice(0).map((context) => context.close()));
  assert.deepEqual(problems.splice(0), [], "errors in the browser");
});

after(async () => {
  await browser?.close();
  server?.closeAllConnections();
  server?.close();
  await pool?.end();
  await root.query(`drop schema ${SCHEMA} cascade`);
  await root.end();
  if (buildDir) await rm(buildDir, { recursive: true, force: true });
});

describe("signed-in screens", () => {
  it("shows signed-out visitors the landing page only", async () => {
    for (const route of ["/", "/admin", "/guide"]) {
      const page = await open(null, route);
      await visible(id(page, "button-sign-in"));
      assert.equal(new URL(page.url()).pathname, "/");
    }
  });

  it("holds a password-only session at two-step verification", async () => {
    await seedUser("admin", "admin");
    const page = await open(null);
    await page.context().addCookies(["test-user", "test-password-only"].map((name) => ({ name, value: "admin", url: base })));
    for (const route of ["/admin", "/guide", "/"]) {
      await page.goto(route);
      await visible(id(page, "text-mfa-required"));
      assert.equal(await id(page, "text-app-title").count(), 0);
      assert.equal(await id(page, "text-admin-title").count(), 0);
    }
    await id(page, "button-open-security").click();
    await visible(page.locator("body[data-user-profile=open]"));
    await root.query("delete from app_users where id = 'admin'");
  });

  it("holds a new account at Access pending until access is granted", async () => {
    for (const route of ["/admin", "/guide", "/"]) {
      const page = await open("newcomer", route);
      await visible(id(page, "text-access-pending"));
      await visible(page.getByText("You are signed in as new@example.com"));
      assert.equal(await id(page, "text-app-title").count(), 0);
      assert.equal(await id(page, "text-admin-title").count(), 0);
    }

    const page = await open("newcomer");
    await visible(id(page, "text-access-pending"));
    await seedUser("newcomer", "uploader");
    await id(page, "button-check-access").click();
    await visible(id(page, "text-app-title"));

    await id(page, "button-sign-out").click();
    await visible(id(page, "button-sign-in"));
  });

  it("lets an admin save the connection and never shows the secret again", async () => {
    const page = await open("admin", "/admin");
    const save = id(page, "button-save-config");

    await id(page, "input-tenant-url").fill("https://wd5-impl-services1.workday.com");
    await id(page, "input-tenant-name").fill("acme");
    await id(page, "input-username").fill("isu_user");
    assert.ok(await save.isDisabled(), "cannot save without a password");
    await id(page, "input-secret").fill(PASSWORD);
    assert.equal(await id(page, "input-secret").getAttribute("type"), "password");
    await save.click();
    await visible(id(page, "badge-secret-set"));
    assert.equal(await id(page, "input-secret").count(), 0);
    await assertNoSecretsOn(page);

    await page.reload();
    await visible(id(page, "badge-secret-set"));
    assert.equal(await id(page, "input-secret").count(), 0);
    await id(page, "button-replace-secret").click();
    assert.equal(await id(page, "input-secret").inputValue(), "");
    await assertNoSecretsOn(page);

    // Switching to OAuth asks for both secrets; neither comes back after saving.
    await choose(page, id(page, "select-auth-type"), "OAuth API Client");
    await id(page, "input-oauth-client-id").fill("client-123");
    await id(page, "input-secret").fill(CLIENT_SECRET);
    assert.ok(await save.isDisabled(), "cannot save without a refresh token");
    await id(page, "input-oauth-refresh-token").fill(REFRESH);
    await save.click();
    await visible(id(page, "badge-refresh-token-set"));
    await visible(id(page, "badge-secret-set"));
    assert.equal(await page.locator("input[type=password]").count(), 0);

    await id(page, "button-test-connection").click();
    await visible(id(page, "connection-test-result").getByText("Workday did not reject the sign-in"));
    await page.reload();
    await visible(id(page, "badge-refresh-token-set"));
    await assertNoSecretsOn(page);
  });

  it("applies role changes made on the People tab", async () => {
    await seedUser("admin", "admin");
    const colleague = await open("colleague");
    await visible(id(colleague, "text-access-pending"));

    const admin = await open("admin", "/admin");
    await id(admin, "admin-tab-users").click();
    const role = id(admin, "select-role-colleague@example.com");
    const setRole = async (label: string) => {
      const saved = admin.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith("/role"));
      await choose(admin, role, label);
      assert.equal((await saved).status(), 200);
      await visible(role.getByText(label));
    };

    await setRole("Uploader");
    await id(colleague, "button-check-access").click();
    await visible(id(colleague, "text-app-title"));
    assert.equal(await id(colleague, "link-admin").count(), 0);

    await setRole("Admin");
    await colleague.reload();
    await id(colleague, "link-admin").click();
    await visible(id(colleague, "text-admin-title"));

    // Losing Admin moves them off the Admin page on their next refused request.
    await setRole("Uploader");
    await id(colleague, "admin-tab-users").click();
    await visible(id(colleague, "text-app-title"));
    assert.equal(new URL(colleague.url()).pathname, "/");

    await setRole("No access");
    await colleague.reload();
    await visible(id(colleague, "text-access-pending"));

    // The only admin cannot remove themselves.
    await root.query("update app_users set role = null where role = 'admin' and id <> 'admin'");
    const own = id(admin, "select-role-boss@example.com");
    await choose(admin, own, "Uploader");
    await visible(admin.getByText("The last admin cannot be removed"));
    await visible(own.getByText("Admin"));
  });

  it("lets an admin turn off the two-step requirement", async () => {
    await seedUser("admin", "admin");
    const page = await open("admin", "/admin");
    await id(page, "admin-tab-users").click();
    const toggle = id(page, "switch-require-mfa");
    await page.locator('[data-testid="switch-require-mfa"][data-state=checked]').waitFor();
    page.once("dialog", (dialog) => dialog.accept());
    await toggle.click();
    await page.locator('[data-testid="switch-require-mfa"][data-state=unchecked]').waitFor();
    await page.screenshot({ path: "/tmp/security-card.png", fullPage: true });
    await toggle.click();
    await page.locator('[data-testid="switch-require-mfa"][data-state=checked]').waitFor();
  });

  it("lets an uploader upload but not reach Admin", async () => {
    await seedUser("uploader", "uploader");
    const page = await open("uploader", "/admin");
    await visible(id(page, "text-app-title"));
    assert.equal(new URL(page.url()).pathname, "/");
    assert.equal(await id(page, "text-admin-title").count(), 0);
    assert.equal(await id(page, "link-admin").count(), 0);

    for (const route of ["connection", "users", "audit"]) {
      assert.equal((await page.request.get(`/api/${route}`)).status(), 403, route);
    }

    // Uses the connection the admin saved above.
    await id(page, "input-file-multiple").setInputFiles(["1001_contract.pdf", "1002_rejected.pdf"].map((name) => (
      { name, mimeType: "application/pdf", buffer: Buffer.from("test document") }
    )));
    await id(page, "button-proceed-to-review").click();
    await choose(page, id(page, "select-bulk-category"), "Pay Stub");
    await id(page, "button-apply-bulk-category").click();
    await id(page, "button-upload").click();
    await visible(id(page, "text-total-success"));
    assert.equal(await id(page, "text-total-success").innerText(), "1");
    assert.equal(await id(page, "text-total-failed").innerText(), "1");
    await assertNoSecretsOn(page);
  });

  it("imports category files in the background and refuses oversized ones", async () => {
    await seedUser("admin", "admin");
    const page = await open("admin", "/admin");
    await id(page, "admin-tab-categories").click();
    const choose = (name: string, buffer: Buffer) =>
      id(page, "input-category-file").setInputFiles({ name, mimeType: "application/octet-stream", buffer });

    await choose("huge.csv", Buffer.alloc(5 * 1024 * 1024 + 1, "a"));
    await visible(page.getByText("The file is larger than 5 MB").first());
    await choose("broken.xlsx", Buffer.from("PK\u0003\u0004 not a workbook"));
    await visible(page.getByText("could not be read safely").first());

    // Gets past every size check, so only abandoning the worker stops it. The page stays usable.
    await choose("endless.xlsx", endlessWorkbook());
    await id(page, "admin-tab-users").click();
    await visible(id(page, "select-role-boss@example.com"));
    await id(page, "admin-tab-categories").click();
    assert.ok(await id(page, "button-add-category").isDisabled(), "no edits while a file is being read");
    await page.getByText("took too long to read").first().waitFor({ timeout: 20_000 });
    await visible(page.locator('[data-testid="button-add-category"]:enabled'));

    // Runs the worker under the production Content-Security-Policy.
    await choose("list.csv", Buffer.from("Name,ID\nImported Category,DC_IMPORTED\n"));
    await visible(id(page, "text-category-id-0").getByText("DC_IMPORTED"));
  });

  it("shows admins the history of what happened", async () => {
    await seedUser("admin", "admin");
    const page = await open("admin", "/admin");
    await id(page, "admin-tab-log").click();
    const rows = page.locator('[data-testid^="row-audit-"]');

    for (const text of [
      "First admin set up", "boss@example.com became admin",
      "Connection saved", "Connection tested",
      "Access changed", "colleague@example.com: none → uploader", "colleague@example.com: uploader → none",
    ]) {
      await visible(rows.getByText(text));
    }

    const upload = rows.filter({ hasText: "2 file(s) to acme: 1 succeeded, 1 failed" });
    await visible(upload.getByText("partial", { exact: true }));
    await visible(upload.getByText("up@example.com"));
    await upload.getByRole("button").click();
    const accepted = upload.getByRole("row").filter({ hasText: "1001_contract.pdf" });
    for (const cell of ["1001", "Pay Stub", "Document uploaded successfully"]) {
      await visible(accepted.getByRole("cell", { name: cell, exact: true }));
    }
    await visible(upload.getByRole("row").filter({ hasText: "1002_rejected.pdf" }).getByText("Worker not found"));
    await assertNoSecretsOn(page);

    // Older entries are reached page by page.
    await root.query(
      "insert into audit_events (actor_id, action, outcome, details) select 'admin', 'categories.reset', 'success', '{}' from generate_series(1, 50)",
    );
    await page.reload();
    await id(page, "admin-tab-log").click();
    await visible(rows.getByText("Categories reset"));
    assert.equal(await rows.count(), 50);
    assert.equal(await upload.count(), 0);
    await page.getByRole("button", { name: "Load older entries" }).click();
    await visible(upload);
    await gone(page.getByRole("button", { name: "Load older entries" }));
  });
});
