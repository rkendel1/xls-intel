// A real-browser walk of a generated application, driven by what the application says it is (meta:about), not by
// one spreadsheet. Usage (Playwright on NODE_PATH):
//   APP_URL=http://127.0.0.1:PORT APP_TOKENS=tokens.json APP_SHOTS=docs/screenshots/app node scripts/app-walk.mjs
// tokens.json: { "owner": "<session token>", "viewer": "<session token>" }
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const URL_ = process.env.APP_URL;
const tokens = JSON.parse(readFileSync(process.env.APP_TOKENS, "utf8"));
const SHOTS = process.env.APP_SHOTS ?? "app-shots";
mkdirSync(SHOTS, { recursive: true });
const errors = [];
const checks = [];
const check = (name, ok, detail = "") => { checks.push({ name, ok, detail }); console.log(`${ok ? "✔" : "✖"} ${name}${detail ? ` — ${detail}` : ""}`); };

const res = await fetch(`${URL_}/api/query/${encodeURIComponent("meta:about")}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.owner}` }, body: JSON.stringify({ args: {} }) });
const about = (await res.json()).value;
if (!about?.entities) throw new Error("meta:about did not answer");
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));
const shot = (name, p = page) => p.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
const settle = () => page.waitForTimeout(600);

// One-time sign-in: the key in the fragment is stored and removed from the address bar.
await page.goto(`${URL_}/#session=${tokens.owner}`);
await page.getByRole("heading", { level: 1 }).first().waitFor();
await settle();
check("signed in with the one-time link; key removed from the address bar", !page.url().includes("session="), page.url());
const title = await page.getByRole("heading", { level: 1 }).first().textContent();
check("home shows the application's own name", Boolean(title && title !== "Sign in"), title ?? "");
check("home answers what needs attention", await page.getByRole("heading", { name: "Needs your attention" }).isVisible());
await shot("01-home");

// What needs attention → a filtered list.
const firstAttention = page.locator(".attention a").first();
if (await firstAttention.count()) {
  const text = await firstAttention.textContent();
  await firstAttention.click(); await settle();
  const rows = await page.locator("tbody tr").count();
  check("an attention item opens the matching records", rows > 0, `${text?.replace("Review →", "").trim()} → ${rows} rows`);
  await shot("02-attention-list");
}

// The main list, its status filter and search.
const nav = page.getByRole("navigation", { name: "Main" });
const navLinks = await nav.locator("a").allTextContents();
await nav.locator("a").nth(1).click(); await settle();
const listTitle = await page.getByRole("heading", { level: 1 }).textContent();
const total = await page.locator("tbody tr").count();
check("a list shows its records", total > 0, `${listTitle}: ${total}`);
await shot("03-list");
// Pick the record type with statuses, if any, for the workflow checks.
const wf = about?.workflows?.[0];
const wfEntity = wf ? about.entities.find((e) => e.name === wf.entity) : null;
if (wfEntity) {
  await page.goto(`${URL_}/#/r/${wfEntity.name}`); await settle();
  const chip = page.locator(".chips a").nth(1);
  const chipText = await chip.textContent();
  await chip.click(); await settle();
  const filtered = await page.locator("tbody tr").count();
  check("status filter narrows the list", Number(/(\d+)\s*$/.exec(chipText ?? "")?.[1]) === filtered, `${chipText} → ${filtered}`);
  await page.goto(`${URL_}/#/r/${wfEntity.name}`); await settle();
}
const firstCell = await page.locator("tbody tr").first().locator("td").first().textContent();
await page.getByRole("searchbox").fill(firstCell ?? "");
await settle();
check("search finds a record", (await page.locator("tbody tr").count()) >= 1, `"${firstCell}"`);
await page.getByRole("searchbox").fill("zz-no-such-thing-zz"); await settle();
check("search with no match explains itself", await page.getByText("Nothing matches").isVisible());
await page.getByRole("searchbox").fill("");

// A record: details, what is worked out, related records, history; the next workflow step.
if (wfEntity) { await page.goto(`${URL_}/#/r/${wfEntity.name}?f=${encodeURIComponent(`status:${wf.states[0]}`)}`); await settle(); }
await page.locator("tbody tr").first().click(); await settle();
check("a record opens with its details", await page.getByRole("heading", { name: "Details" }).isVisible());
await shot("04-record");
const move = page.getByRole("button", { name: /^Move to / });
if (await move.count()) {
  const label = await move.textContent();
  await move.click(); await page.locator(".toast").waitFor();
  check("the next step is one click, with confirmation", (await page.locator(".toast").textContent())?.includes("moved to") ?? false, label ?? "");
  await page.locator("summary", { hasText: "History" }).click(); await page.waitForTimeout(800);
  check("history records the step", (await page.locator(".history li").count()) > 0);
  await shot("05-record-moved");
}

// Create: the form refuses incomplete input in plain words, then saves and the record persists after a reload.
const target = wfEntity ?? about.entities[0];
await page.goto(`${URL_}/#/r/${target.name}/new`); await settle();
await page.getByRole("button", { name: /^Add / }).click(); await settle();
const formError = await page.locator(".callout.error").textContent().catch(() => "");
check("an incomplete form says what is missing", /Fill in/.test(formError ?? ""), formError ?? "");
await shot("06-form-missing");
const stamp = `W${Date.now().toString().slice(-6)}`;
for (const field of await page.locator(".form-grid .field").all()) {
  const select = field.locator("select");
  const input = field.locator("input");
  if (await select.count()) { const opts = await select.locator("option").count(); if (opts > 1) await select.selectOption({ index: 1 }); continue; }
  const type = await input.getAttribute("type");
  const mode = await input.getAttribute("inputmode");
  if (type === "checkbox") continue;
  if (type === "date") await input.fill("2026-12-01");
  else if (mode === "decimal") await input.fill("3");
  else await input.fill(`${stamp}`);
}
await page.getByRole("button", { name: /^Add / }).click();
await page.locator(".toast").waitFor(); await settle();
const created = await page.getByRole("heading", { level: 1 }).textContent();
check("a new record saves and opens", (created ?? "").includes(stamp) || (await page.locator(".toast").textContent())?.includes("added"), created ?? "");
await shot("07-created");
const createdUrl = page.url();
await page.reload(); await settle();
check("the new record is still there after a reload", (await page.getByRole("heading", { level: 1 }).textContent())?.includes(stamp) ?? false);

// Edit and persist.
await page.getByRole("link", { name: "Edit" }).click(); await settle();
const textField = page.locator(".form-grid input[type=text]:not([inputmode])").last();
await textField.fill(`${stamp}-edited`);
await page.getByRole("button", { name: "Save changes" }).click();
await page.locator(".toast").waitFor(); await settle();
await page.reload(); await settle();
check("an edit is saved and persists", (await page.locator("main").textContent())?.includes(`${stamp}-edited`) ?? false);

// Set a calculated value by hand, with a reason, and give it back to its rule.
const setByHand = page.getByRole("button", { name: "Set by hand" }).first();
if (await setByHand.count()) {
  await setByHand.click();
  await page.getByLabel("Value").fill("42");
  await page.getByLabel("Reason").fill("Agreed with the customer");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.locator(".toast").waitFor(); await settle();
  check("a value set by hand shows as such, with its reason", (await page.locator("main").textContent())?.includes("Set by hand: Agreed with the customer") ?? false);
  await shot("08-set-by-hand");
  await page.getByRole("button", { name: "Use the rule again" }).first().click(); await settle();
  check("the rule can take the value back", !((await page.locator("main").textContent())?.includes("Set by hand: Agreed") ?? true));
}

// Reports reflect the records.
if (navLinks.some((t) => /Report|Summary/i.test(t)) || (about?.entities && (await page.goto(`${URL_}/#/reports`), true))) {
  await page.goto(`${URL_}/#/reports`); await settle();
  check("reports show figures worked out from current records", (await page.locator(".tile, tbody tr").count()) > 0);
  await shot("09-reports");
}

// Settings: owners change a value; everything that uses it follows.
await page.goto(`${URL_}/#/settings`); await settle();
const change = page.getByRole("button", { name: "Change" }).first();
if (await change.count()) {
  await shot("10-settings");
  await change.click();
  const box = page.locator(".settings form input");
  const before = await box.inputValue();
  await box.fill("not a number");
  await page.getByRole("button", { name: "Save", exact: true }).click(); await settle();
  check("a bad setting is refused in plain words", /must be a number/.test((await page.locator(".toast").textContent().catch(() => "")) ?? ""));
  await box.fill(before);
  await page.getByRole("button", { name: "Save", exact: true }).click(); await page.locator(".toast", { hasText: "updated" }).waitFor();
  check("an owner can change a setting", true, `kept at ${before}`);
}

// Error and empty states.
await page.goto(`${URL_}/#/r/${about.entities[0].name}/no-such-record`); await settle();
check("a missing record is explained", await page.getByText(/isn't here/).isVisible());
await shot("11-missing");

// Phone.
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const mp = await phone.newPage();
mp.on("pageerror", (e) => errors.push(String(e)));
await mp.goto(`${URL_}/#session=${tokens.owner}`); await mp.getByRole("heading", { level: 1 }).first().waitFor(); await mp.waitForTimeout(600);
const overflow = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
check("phone: home fits the screen", overflow <= 1, `horizontal overflow ${overflow}px`);
await shot("12-phone-home", mp);
await mp.getByRole("button", { name: "Menu" }).click();
await mp.getByRole("navigation", { name: "Main" }).locator("a").nth(1).click(); await mp.waitForTimeout(600);
check("phone: the menu reaches a list", (await mp.locator("tbody tr").count()) > 0);
await shot("13-phone-list", mp);
await mp.locator("tbody tr").first().click(); await mp.waitForTimeout(600);
await shot("14-phone-record", mp);
await mp.goto(createdUrl); await mp.waitForTimeout(600);
const overflowRecord = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
check("phone: a record fits the screen", overflowRecord <= 1, `horizontal overflow ${overflowRecord}px`);

// A viewer reads but cannot change.
const v = await browser.newContext({ viewport: { width: 1280, height: 860 } });
const vp = await v.newPage();
await vp.goto(`${URL_}/#session=${tokens.viewer}`); await vp.getByRole("heading", { level: 1 }).first().waitFor(); await vp.waitForTimeout(600);
check("viewer: no create button", (await vp.getByRole("link", { name: /^New / }).count()) === 0);
await vp.goto(`${URL_}/#/settings`); await vp.waitForTimeout(600);
check("viewer: settings are read-only", (await vp.getByRole("button", { name: "Change" }).count()) === 0 && (await vp.getByText("Only an owner can change these").isVisible()));

// Signed out: the sign-in page names the app and refuses a wrong key plainly.
const anon = await browser.newContext({ viewport: { width: 1280, height: 860 } });
const ap = await anon.newPage();
await ap.goto(URL_); await ap.getByLabel("Access key").waitFor();
await ap.getByLabel("Access key").fill("not-a-real-key");
await ap.getByRole("button", { name: "Sign in" }).click(); await ap.waitForTimeout(800);
check("sign-in refuses a wrong key in plain words", await ap.locator(".callout.error").isVisible());
await shot("15-sign-in", ap);

await browser.close();
const failed = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
console.log("PAGE ERRORS", JSON.stringify(errors));
process.exit(failed.length || errors.length ? 1 : 0);
