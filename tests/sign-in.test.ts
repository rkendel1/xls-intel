/**
 * How a generated application's page signs people in, in a real browser: the page is built from a workbook as SI
 * builds it, and a small server answers as the application's runtime would, so each kind of session can be shown.
 * Needs Playwright (NODE_PATH or installed); without it the test says it was skipped.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { understand } from "../engine/macro-evidence.ts";
import { planMigration } from "../engine/migrate.ts";
import { buildSpec } from "../engine/spec.ts";
import { build, GENERATOR, generate, writeProject } from "../factory/pipeline.ts";

let playwright: any = null;
try { playwright = createRequire(import.meta.url)("playwright"); } catch { /* skipped below */ }
const options = { skip: playwright ? false : "Playwright is not installed", timeout: 120_000 };

const KEY = "abs_a-good-key", COOKIE = "person=ann";
/** What the hosting in front of the application does with a request that has no cookie, and who the cookie is. */
let world: { gate: boolean; provider: boolean; roles: string[]; signedIn: boolean; down: boolean };
let seen: { path: string; key: string | undefined; cookie: string | undefined }[] = [];
/** Errors the page itself threw: none is expected. */
const broken: string[] = [];
let root = "", web = "", origin = "", server: Server, browser: any;

function find(dir: string): string | null {
  if (existsSync(join(dir, "index.html"))) return dir;
  for (const d of readdirSync(dir, { withFileTypes: true })) if (d.isDirectory()) { const f = find(join(dir, d.name)); if (f) return f; }
  return null;
}
function who(req: IncomingMessage) {
  const key = req.headers.authorization?.replace("Bearer ", "");
  if (key) return key === KEY ? { id: "vera", type: "user", displayName: "Vera", roles: ["owner"] } : null;
  return world.signedIn && req.headers.cookie?.includes(COOKIE) ? { id: "person-1", type: "user", displayName: "Ann", roles: world.roles } : null;
}

before(async () => {
  if (!playwright) return;
  root = mkdtempSync(join(tmpdir(), "si-sign-in-"));
  const { inv, rec } = understand(new Uint8Array(readFileSync(new URL("../fixtures/order-tracker.xlsx", import.meta.url))), "order-tracker.xlsx");
  const { spec, digest } = buildSpec(rec);
  const made = generate(spec, planMigration(inv, rec, spec), { specVersion: 1, specDigest: digest, generator: GENERATOR });
  writeProject(made, join(root, "app"));
  const built = build(join(root, "app"), made.appName);
  assert.ok(built.ok, built.evidence.map((e) => e.output).join("\n").slice(-2000));
  web = find(built.artifact!)!;
  assert.ok(web, "the artifact holds a page");
  server = createServer((req, res) => {
    const path = new URL(req.url!, "http://x").pathname, principal = who(req);
    const json = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (path.startsWith("/api/")) {
      seen.push({ path, key: req.headers.authorization, cookie: req.headers.cookie });
      if (world.down && req.headers.authorization) return void req.socket.destroy();
      if (path.endsWith("/start")) { world.signedIn = true; res.writeHead(302, { location: "/#feltkit-signed-in=1" }); return res.end(); }
      if (world.gate && !req.headers.cookie) return json(401, { error: "Sign in to open this application." });
      if (path === "/api/session") return json(200, { principal, permissions: principal?.roles.length ? ["data.read", "data.write"] : [], environment: { name: "production" }, ...(principal && !req.headers.authorization ? { csrf: "c" } : {}), ...(world.provider ? { accounts: { providers: [{ id: "boundry", name: "Boundry" }] } } : {}) });
      if (path === "/api/auth/signout") { if (!req.headers.authorization) world.signedIn = false; return json(200, { ok: true }); }
      if (path.includes("about")) return json(200, { ok: true, value: { title: "Order Tracker" } });
      return principal?.roles.length ? json(200, { ok: true, value: path.includes("reports") ? { rows: [], outputs: [] } : [] }) : json(401, { ok: false, error: { code: "UNAUTHORIZED", message: "Sign in to do this." } });
    }
    const file = join(web, path === "/" ? "index.html" : path);
    if (!existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": ({ ".js": "text/javascript", ".css": "text/css", ".html": "text/html" } as Record<string, string>)[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  browser = await playwright.chromium.launch();
});
after(async () => { await browser?.close(); server?.closeAllConnections(); server?.close(); if (root) rmSync(root, { recursive: true, force: true }); });

/** A new browser, with or without the hosting's cookie, and with a stored key if there is one. */
async function open(w: Partial<typeof world>, at = "/", o: { cookie?: boolean; stored?: string } = {}) {
  world = { gate: false, provider: false, roles: ["editor"], signedIn: true, down: false, ...w };
  seen = [];
  const context = await browser.newContext();
  context.setDefaultTimeout(10_000);
  if (o.cookie) await context.addCookies([{ name: "person", value: "ann", url: origin }]);
  if (o.stored) await context.addInitScript((k: string) => { if (!sessionStorage.getItem("set")) { sessionStorage.setItem("set", "1"); localStorage.setItem("app-session", k); } }, o.stored);
  const page = await context.newPage();
  page.on("pageerror", (e: Error) => { broken.push(String(e)); });
  await page.goto(origin + at);
  return { page, key: () => page.evaluate(() => localStorage.getItem("app-session")) as Promise<string | null>, close: () => context.close() };
}

test("a key in the address signs in with the key alone, and leaves the address", options, async () => {
  const a = await open({}, `/#session=${KEY}`, { cookie: true });
  await a.page.getByText("Vera · owner").waitFor();
  assert.ok(!a.page.url().includes(KEY));
  assert.ok(seen.every((r) => r.key === `Bearer ${KEY}` && !r.cookie), "the key is sent, and no cookies");
  await a.page.reload(); await a.page.getByText("Vera · owner").waitFor();
  world.signedIn = false; // no sign-in of the browser's own to fall back on
  await a.page.getByRole("button", { name: "Sign out" }).click(); await a.page.getByLabel("Access key").waitFor();
  assert.equal(await a.key(), null);
  await a.close();
});

test("without a key or a provider the key field is offered; a refused key is said to be, and a good one signs in", options, async () => {
  const a = await open({ signedIn: false });
  await a.page.getByLabel("Access key").fill("wrong"); await a.page.getByRole("button", { name: "Sign in", exact: true }).click();
  assert.match(await a.page.getByRole("alert").innerText(), /not accepted/);
  assert.equal(await a.key(), null);
  await a.page.getByLabel("Access key").fill(KEY); await a.page.getByRole("button", { name: "Sign in", exact: true }).click();
  await a.page.getByText("Vera · owner").waitFor();
  await a.page.reload(); await a.page.getByText("Vera · owner").waitFor();
  await a.close();
});

test("hosted: whoever opened it is signed in; after signing out the provider is offered and signs in again", options, async () => {
  const a = await open({ gate: true, provider: true }, "/", { cookie: true });
  await a.page.getByText("Ann · editor").waitFor();
  await a.page.getByRole("button", { name: "Sign out" }).click();
  await a.page.getByRole("button", { name: "Continue with Boundry" }).waitFor();
  assert.equal(await a.page.getByLabel("Access key").count(), 0);
  await a.page.getByRole("button", { name: "Continue with Boundry" }).click();
  await a.page.getByText("Ann · editor").waitFor();
  assert.ok(!a.page.url().includes("feltkit"), "nothing of the sign-in stays in the address");
  await a.close();
});

test("a sign-in that failed at the provider says why", options, async () => {
  const a = await open({ provider: true, signedIn: false }, "/#feltkit-error=Sign-in%20was%20cancelled.");
  await a.page.getByRole("alert").filter({ hasText: "Sign-in was cancelled." }).waitFor();
  await a.close();
});

test("an old key does not keep someone out of a hosted application", options, async () => {
  for (const gate of [true, false]) {
    const a = await open({ gate, provider: true }, "/", { cookie: true, stored: "abs_expired" });
    await a.page.getByText("Ann · editor").waitFor();
    assert.equal(await a.key(), null);
    await a.close();
  }
});

test("a key that could not be checked is kept", options, async () => {
  const a = await open({ down: true, signedIn: false }, "/", { stored: KEY });
  await a.page.getByLabel("Access key").waitFor();
  assert.equal(await a.key(), KEY);
  world.down = false; await a.page.reload(); await a.page.getByText("Vera · owner").waitFor();
  await a.close();
});

test("signed in without a role: told so, and nothing of the application is asked for", options, async () => {
  const a = await open({ gate: true, provider: true, roles: [] }, "/", { cookie: true });
  await a.page.getByRole("heading", { name: "You don't have access yet" }).waitFor();
  assert.match(await a.page.locator("body").innerText(), /signed in as Ann.*no role in Order Tracker/s);
  assert.equal(await a.page.getByRole("link").count(), 0);
  assert.deepEqual([...new Set(seen.map((r) => decodeURIComponent(r.path)))].sort(), ["/api/query/meta:about", "/api/session"]);
  await a.close();
});

test("the page threw no error in any of these", options, () => assert.deepEqual(broken, []));
