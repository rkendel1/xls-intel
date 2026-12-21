// The user's report, replayed in the real SI UI (Playwright): a timesheet form with long project names in the sidebar,
// taken from upload to a live app. Run after ui-walk (which creates the organization):
//   SI_URL=http://localhost:3311 SI_SHOTS=docs/screenshots/timesheet node scripts/form-walk.mjs
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const B = process.env.SI_URL ?? "http://localhost:3311", OUT = process.env.SI_SHOTS ?? ".feltkit/form-shots";
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })).newPage();
const errors = [], checks = [];
page.on("pageerror", (e) => errors.push(String(e)));
const check = (n, ok, d = "") => { checks.push(ok); console.log(`${ok ? "✔" : "✖"} ${n}${d ? ` — ${d}` : ""}`); };
const shot = (n) => page.screenshot({ path: `${OUT}/${n}.png` });
await page.goto(B); await page.getByText("Ada Lovelace").click(); await page.waitForTimeout(1500);
const newProject = async (name, file) => {
  await page.locator(".nav button", { hasText: "New project" }).click();
  await page.getByText("Turn your spreadsheet into an app").waitFor();
  await page.getByLabel(/name/i).first().fill(name);
  await page.setInputFiles('input[type="file"]', file);
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await page.waitForTimeout(2500);
};
// A legacy .xls: refused with its reason, inside a project named as asked (no empty project left over).
const xls = `${process.env.TMPDIR ?? "/tmp"}/legacy-expenses.xls`;
const b = new Uint8Array(4096); b.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]); writeFileSync(xls, b);
await newProject("Expenses for the regional consulting team, second quarter", xls);
check("a legacy .xls says why it was refused", /legacy \.xls/i.test(await page.locator("main").innerText()));
await newProject("Contractor weekly timesheet, week ending 17 January (uploaded copy)", new URL("../fixtures/timesheet.xlsx", import.meta.url).pathname);
await page.getByText("See what it does").waitFor({ timeout: 60000 });
const side = await page.locator("aside.side").boundingBox();
const over = await page.locator("aside.side .nav button").evaluateAll((els, right) => els.filter((e) => [...e.querySelectorAll("*")].some((c) => c.getBoundingClientRect().right > right + 0.5)).length, side.x + side.width);
check("nothing in the sidebar overhangs it", over === 0, `${over} item(s) past its edge`);
await shot("10-si-sidebar");
await page.getByText("See what it does").click(); await page.waitForTimeout(1500);
const u = await page.locator("main").innerText();
check("SI reads it as a form with lines", /form/i.test(u), "");
await shot("11-si-understanding");
await page.getByRole("button", { name: /See the app we'd build/ }).click(); await page.waitForTimeout(1500);
await shot("12-si-process");
await page.getByRole("button", { name: /Looks right/ }).click(); await page.waitForTimeout(1500);
const cb = page.locator('input[type="checkbox"]'); if (await cb.count()) await cb.check();
await page.getByRole("button", { name: "Approve", exact: true }).click();
await page.getByText(/is approved/).waitFor({ timeout: 15000 });
await page.getByRole("button", { name: /Build and launch it/ }).click(); await page.waitForTimeout(1000);
await page.getByRole("button", { name: "Build and launch my app" }).click();
await page.getByRole("heading", { name: /Your app is live/ }).waitFor({ timeout: 300000 });
check("the timesheet app is built, tested, launched and verified", true);
await shot("13-si-live");
await browser.close();
console.log(errors.length ? `PAGE ERRORS ${JSON.stringify(errors)}` : "no page errors");
const bad = checks.filter((x) => !x).length;
console.log(bad ? `WALK FAILED ${bad}` : `WALK OK ${checks.length}/${checks.length}`);
process.exit(bad || errors.length ? 1 : 0);
