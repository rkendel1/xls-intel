// The full application lifecycle, driven through the real SI UI (Playwright) against a running SI (`feltkit dev`) whose
// environment has a model configured (feltkit model set), with nothing mocked:
//   A. a timesheet workbook becomes a live app (built, tested, run on the local AppBoundry runtime, verified);
//   B. it is forked: a separate project and app, with its own identity and data; the original is untouched;
//   C. the fork is changed through SI's change form (a field), approved and upgraded with its data kept;
//   D. the fork is changed by describing it in plain words (mileage): the model proposes, SI checks, the owner reviews
//      the exact change set and its questions, accepts, approves the new version; the app is upgraded and exercised;
//   E. a second described change (a task on each line), the same way;
//   and the refusals: a vague request yields questions and no change; a discarded proposal changes nothing; a proposal
//   made on an older version is refused once the specification moved on; one app's session cannot reach another app.
//   SI_URL=http://localhost:3311 SI_SHOTS=docs/screenshots/lifecycle node scripts/lifecycle-walk.mjs
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const B = process.env.SI_URL ?? "http://localhost:3311", OUT = process.env.SI_SHOTS ?? ".feltkit/lifecycle-shots";
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
// The app takes #session=<token> from its address and removes it; read it as the page receives it (before its scripts).
await ctx.addInitScript(() => { const m = /[#&]session=([A-Za-z0-9_-]+)/.exec(location.hash); if (m) window.__siSession = m[1]; });
const page = await ctx.newPage();
const errors = [], checks = [], log = [];
page.on("pageerror", (e) => errors.push(String(e)));
const check = (n, ok, d = "") => { checks.push({ n, ok, d }); console.log(`${ok ? "✔" : "✖"} ${n}${d ? ` — ${d}` : ""}`); };
const shot = async (n) => { await page.waitForTimeout(500); await page.screenshot({ path: `${OUT}/${n}.png`, fullPage: true }); };
const main = () => page.locator("main").innerText();
const step = async (label) => { await page.locator("nav.steps button", { hasText: label }).click(); await page.waitForTimeout(1200); };
const call = async (url, token, kind, name, args = {}) => {
  const r = await fetch(`${url}/api/${kind}/${encodeURIComponent(name)}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ args }) });
  const body = await r.json().catch(() => ({}));
  if (!body.ok) throw Object.assign(new Error(body.error?.message ?? `HTTP ${r.status}`), { code: body.error?.code, status: r.status });
  return body.value;
};

async function approveAndLaunch(name, update = false) {
  await step("Approval");
  const cb = page.locator('input[type="checkbox"]'); if (await cb.count()) await cb.first().check();
  await shot(`${name}-approval`);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByText(/is approved/).waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: /Build and launch it/ }).click(); await page.waitForTimeout(1000);
  await page.getByRole("button", { name: update ? "Update my app" : "Build and launch my app" }).click();
  await page.getByRole("heading", { name: /Your app is live/ }).waitFor({ timeout: 420000 });
  await page.waitForTimeout(1500);
  await shot(`${name}-live`);
  const t = await main();
  const same = /(\d+) values checked, (\d+) differences/.exec(t);
  return { verified: Number(same?.[1] ?? 0), differences: Number(same?.[2] ?? -1) };
}
async function openApp() {
  await step("Deployment");
  const [popup] = await Promise.all([ctx.waitForEvent("page"), page.getByRole("button", { name: /Open your app/ }).click()]);
  await popup.waitForURL(/^http:\/\/127|^http:\/\/localhost/, { timeout: 30000 });
  await popup.waitForFunction(() => window.__siSession, null, { timeout: 30000 });
  const token = await popup.evaluate(() => window.__siSession);
  const u = new URL(popup.url());
  await popup.waitForTimeout(1500);
  return { url: u.origin, token, popup };
}
async function newProject(name, file) {
  await page.locator(".nav button", { hasText: "New project" }).click();
  await page.getByText("Turn your spreadsheet into an app").waitFor();
  await page.getByLabel(/name/i).first().fill(name);
  await page.setInputFiles('input[type="file"]', file);
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await page.getByText("See what it does").waitFor({ timeout: 60000 });
  await page.getByText("See what it does").click(); await page.waitForTimeout(1200);
  await page.getByRole("button", { name: /See the app we'd build/ }).click(); await page.waitForTimeout(1200);
  await page.getByRole("button", { name: /Looks right/ }).click(); await page.waitForTimeout(1200);
}
async function describe(text, name) {
  await step("Evolution");
  await page.getByLabel("Describe the change").fill(text);
  await shot(`${name}-describe`);
  await page.getByRole("button", { name: "Show me what would change" }).click();
  await page.locator("[data-proposal]", { hasText: text.slice(0, 40) }).first().waitFor({ timeout: 180000 });
  await page.waitForTimeout(800);
  await shot(`${name}-proposal`);
  return page.locator("[data-proposal]").first().innerText();
}
// The latest specification version, from the versions table on the Approval screen.
const specVersion = async () => { await step("Approval"); return Number(await page.locator("table.t tbody tr td").first().textContent({ timeout: 10000 })); };

try {
  await page.goto(B); await page.getByText("Ada Lovelace").click();
  await page.getByLabel("Name").fill("Example Services"); await page.getByRole("button", { name: "Create" }).click();
  await page.getByText("Turn your spreadsheet into an app").waitFor({ timeout: 15000 });

  // ---- A. The original ----------------------------------------------------------------------------------------------
  await newProject("Weekly timesheets", new URL("../fixtures/timesheet.xlsx", import.meta.url).pathname);
  const vA = await approveAndLaunch("A1");
  check("A: the timesheet app is live and matches the workbook", vA.verified > 0 && vA.differences === 0, JSON.stringify(vA));
  const A = await openApp(); await A.popup.screenshot({ path: `${OUT}/A2-app.png`, fullPage: true }); await A.popup.close();
  const aBefore = await call(A.url, A.token, "query", "timesheets:list");
  await call(A.url, A.token, "mutation", "timesheets:create", { values: { reference: "Original team, week 2" } });
  const aAbout = await call(A.url, A.token, "query", "meta:about");
  log.push({ A: { url: A.url, specVersion: aAbout.specVersion, specDigest: aAbout.specDigest, timesheets: aBefore.length + 1 } });

  // ---- B. The fork --------------------------------------------------------------------------------------------------
  await step("Evolution");
  await page.getByText("Start a variation of this app (fork)").click();
  await page.getByLabel("Name of the new project").fill("Weekly timesheets — field team");
  await shot("B1-fork");
  await page.getByRole("button", { name: "Create the variation" }).click(); await page.waitForTimeout(2500);
  check("B: the fork is a project of its own, shown as a fork", /field team/.test(await page.locator("aside.side").innerText()));
  await page.getByRole("button", { name: /Looks right/ }).click().catch(() => {}); await page.waitForTimeout(1000);
  const vB = await approveAndLaunch("B2");
  check("B: the fork's app is live and matches the workbook", vB.verified > 0 && vB.differences === 0, JSON.stringify(vB));
  const Bf = await openApp(); await Bf.popup.close();
  check("B: the fork runs at its own address", Bf.url !== A.url, `${A.url} vs ${Bf.url}`);
  const bList = await call(Bf.url, Bf.token, "query", "timesheets:list");
  check("B: the fork starts from the workbook's records, not the original's live data", bList.length === aBefore.length && !bList.some((t) => t.reference === "Original team, week 2"), `${bList.length} timesheet(s)`);
  await call(Bf.url, Bf.token, "mutation", "timesheets:create", { values: { reference: "Field team, week 2" } });
  let refused = null; try { await call(Bf.url, A.token, "query", "timesheets:list"); } catch (e) { refused = e; }
  check("isolation: the original app's session cannot read the fork's data", refused !== null, refused ? `${refused.code ?? ""} ${refused.status ?? ""}` : "it could");
  const aAfterFork = await call(A.url, A.token, "query", "timesheets:list");
  check("the original keeps its own data after the fork", aAfterFork.length === aBefore.length + 1 && !aAfterFork.some((t) => t.reference === "Field team, week 2"));

  // ---- C. A change through SI's change form ------------------------------------------------------------------------
  await step("Evolution");
  await page.getByText("Make a specific change yourself").click();
  await page.getByLabel("Field name").fill("Cost center");
  await shot("C1-change-form");
  await page.getByRole("button", { name: "Continue to approval →" }).click(); await page.waitForTimeout(1500);
  check("C: the change makes a new version to approve, listing exactly what changes", /What changes in version 2[\s\S]*Cost center/.test(await main()));
  const vC = await approveAndLaunch("C2", true);
  check("C: the upgraded fork is live and still matches the workbook", vC.differences === 0 && vC.verified > 0, JSON.stringify(vC));
  const Bc = await openApp(); await Bc.popup.close();
  const bC = await call(Bc.url, Bc.token, "query", "meta:about");
  check("C: the fork now has Cost center", bC.entities.find((e) => e.name === "timesheet").fields.some((f) => f.name === "costCenter"));
  check("C: the fork's data survived the upgrade", (await call(Bc.url, Bc.token, "query", "timesheets:list")).some((t) => t.reference === "Field team, week 2"));

  // ---- Refusals before the described change ------------------------------------------------------------------------
  const vague = await describe("Make it better for the team.", "N1");
  check("a vague request: questions, and nothing to accept", /Please confirm/.test(vague) && !/Exactly what would change/.test(vague) && await page.getByRole("button", { name: /Use this change/ }).isDisabled(), vague.slice(0, 200).replace(/\n/g, " "));
  if (await page.getByRole("button", { name: "Discard" }).count()) await page.getByRole("button", { name: "Discard" }).click();
  const before = await specVersion();
  await describe("Add a field for the client's phone number on each timesheet.", "N2");
  await page.getByRole("button", { name: "Discard" }).click(); await page.waitForTimeout(1000);
  check("a discarded proposal changes nothing", (await specVersion()) === before, `still version ${before}`);

  // ---- D. The described change: mileage ----------------------------------------------------------------------------
  const mileage = "Add a mileage section to the timesheet. Employees should enter the date, destination, business purpose, and miles driven. Include mileage in the weekly summary, but keep it separate from billable hours. Managers must approve mileage before it appears in the final report.";
  const p = await describe(mileage, "D1");
  check("D: SI shows what it understood, the exact change set, its questions and what it cannot do", /What we understood/.test(p) && /Exactly what would change/.test(p) && /Please confirm/.test(p), "");
  check("D: nothing changed before acceptance", (await specVersion()) === before);
  await step("Evolution");
  await page.getByRole("button", { name: /Use this change/ }).click(); await page.waitForTimeout(1500);
  check("D: accepting makes the next version, which lists the mileage change", new RegExp(`What changes in version ${before + 1}[\\s\\S]*Mileage`).test(await main()));
  const vD = await approveAndLaunch("D2", true);
  check("D: the upgraded fork is live and still matches the workbook", vD.differences === 0, JSON.stringify(vD));
  const Bd = await openApp();
  const about = await call(Bd.url, Bd.token, "query", "meta:about");
  const tsFields = about.entities.find((e) => e.name === "timesheet").fields.map((f) => f.name);
  const mEntity = about.entities.find((e) => /mileage/i.test(e.name));
  check("D: the fork has mileage, and timesheet totals for it", Boolean(mEntity) && tsFields.some((f) => /mile/i.test(f)), `${mEntity?.name}; ${tsFields.join(",")}`);
  const ts = (await call(Bd.url, Bd.token, "query", "timesheets:list")).find((t) => t.reference !== "Field team, week 2");
  const mc = `${mEntity.name}s`;
  const wf = about.workflows.find((w) => w.entity === mEntity.name);
  const numField = mEntity.fields.find((f) => f.type === "number" && !f.calc).name;
  const values = { timesheet: ts.reference };
  for (const f of mEntity.fields) if (!f.calc && f.name !== "timesheet" && f.name !== wf?.field) values[f.name] = f.type === "number" ? 0 : f.type === "date" ? "2026-01-14" : "Client visit";
  const id1 = await call(Bd.url, Bd.token, "mutation", `${mc}:create`, { values: { ...values, [numField]: 42 } });
  await call(Bd.url, Bd.token, "mutation", `${mc}:create`, { values: { ...values, [numField]: 18 } });
  let t1 = (await call(Bd.url, Bd.token, "query", "timesheets:list")).find((t) => t.id === ts.id);
  const totals = Object.entries(t1).filter(([k]) => /mile/i.test(k));
  check("D: mileage is totalled on the timesheet, apart from hours", totals.some(([, v]) => v === 60) && t1.totalHours === ts.totalHours, JSON.stringify(Object.fromEntries(totals)) + ` hours ${t1.totalHours}`);
  if (wf) {
    await call(Bd.url, Bd.token, "mutation", `${mc}:advance`, { id: id1, to: wf.states[1] });
    t1 = (await call(Bd.url, Bd.token, "query", "timesheets:list")).find((t) => t.id === ts.id);
    check(`D: approved mileage counts only once approved (${wf.states.join(" → ")})`, Object.entries(t1).some(([k, v]) => /approved/i.test(k) && v === 42), JSON.stringify(Object.fromEntries(Object.entries(t1).filter(([k]) => /mile/i.test(k)))));
  }
  // The app was opened before the mileage was entered (through its API, as another person would): it must show it
  // without a reload.
  await Bd.popup.goto(`${Bd.url}/#/r/timesheet`); await Bd.popup.waitForTimeout(1200);
  await Bd.popup.locator("tbody tr", { hasText: ts.resourceName ?? "" }).first().click(); await Bd.popup.waitForTimeout(11000);
  const shown = await Bd.popup.locator("main").innerText();
  check("D: the open app shows mileage entered elsewhere, without a reload", /Total miles\s+60/.test(shown) && /Approved miles\s+42/.test(shown), (shown.match(/Total miles\s+\S+|Approved miles\s+\S+/g) ?? []).join("; "));
  await Bd.popup.screenshot({ path: `${OUT}/D3-app-mileage.png`, fullPage: true }); await Bd.popup.close();
  const aStill = await call(A.url, A.token, "query", "meta:about");
  check("the original is untouched by the fork's changes", aStill.specDigest === aAbout.specDigest && !aStill.entities.some((e) => /mileage/i.test(e.name)));

  // ---- Stale proposal: refused once the specification moved on -----------------------------------------------------
  await describe("Each line of a timesheet should also say what task was worked on, in a few words.", "E0");
  await step("Evolution");
  await page.getByText("Make a specific change yourself").click();
  await page.getByLabel("Field name").fill("Region");
  await page.getByRole("button", { name: "Continue to approval →" }).click(); await page.waitForTimeout(1500);
  await step("Evolution");
  await page.getByRole("button", { name: /Use this change/ }).click(); await page.waitForTimeout(1200);
  check("a proposal made on an older version is refused", /specification changed since this proposal/i.test(await main()));
  await shot("N3-stale");
  await page.getByRole("button", { name: "Discard" }).click(); await page.waitForTimeout(800);

  // ---- E. A second described change ----------------------------------------------------------------------------------
  const e = await describe("Each line of a timesheet should also say what task was worked on, in a few words.", "E1");
  check("E: the second change is proposed", /Exactly what would change/.test(e));
  await step("Evolution");
  await page.getByRole("button", { name: /Use this change/ }).click(); await page.waitForTimeout(1500);
  const vE = await approveAndLaunch("E2", true);
  check("E: the fork is live after the second change and still matches the workbook", vE.differences === 0, JSON.stringify(vE));
  const Be = await openApp(); await Be.popup.close();
  const aboutE = await call(Be.url, Be.token, "query", "meta:about");
  check("E: timesheet lines have the new task field", aboutE.entities.find((x) => x.name === "timesheetLine").fields.some((f) => /task/i.test(f.name)));
  check("E: earlier mileage survived the second upgrade", (await call(Be.url, Be.token, "query", `${mc}:list`)).length === 2);
  await step("Evolution");
  await page.getByText("History of this project").click(); await page.waitForTimeout(800);
  await shot("F-history");
  log.push({ B: { url: Be.url, specVersion: aboutE.specVersion, specDigest: aboutE.specDigest }, A: { url: A.url, specVersion: aStill.specVersion, specDigest: aStill.specDigest } });
} catch (e) {
  check("walk finished", false, String(e).slice(0, 500));
  await shot("zz-failure").catch(() => {});
}
await browser.close();
writeFileSync(`${OUT}/walk.json`, JSON.stringify({ checks, log, errors }, null, 2) + "\n");
console.log(errors.length ? `PAGE ERRORS ${JSON.stringify(errors)}` : "no page errors");
const bad = checks.filter((c) => !c.ok).length;
console.log(bad ? `WALK FAILED ${bad}/${checks.length}` : `WALK OK ${checks.length}/${checks.length}`);
process.exit(bad || errors.length ? 1 : 0);
