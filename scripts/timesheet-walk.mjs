// A real-browser walk of the application generated from fixtures/timesheet.xlsx (a form: labels, a grid of lines, a
// total, signature lines). It proves the things a timesheet has to do: hours can be entered on a timesheet, the total
// follows, it can be submitted, and a new week can be started. Usage (Playwright on NODE_PATH):
//   APP_URL=http://127.0.0.1:PORT APP_TOKEN=<owner session> APP_SHOTS=docs/screenshots/timesheet node scripts/timesheet-walk.mjs
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const URL_ = process.env.APP_URL, SHOTS = process.env.APP_SHOTS ?? "timesheet-shots";
mkdirSync(SHOTS, { recursive: true });
const errors = [], checks = [];
const check = (name, ok, detail = "") => { checks.push({ name, ok }); console.log(`${ok ? "✔" : "✖"} ${name}${detail ? ` — ${detail}` : ""}`); };
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 })).newPage();
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));
const shot = (n) => page.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true });
const settle = () => page.waitForTimeout(700);
const fact = async (label) => (await page.locator(".facts div").filter({ has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }) }).locator("dd").first().textContent())?.split("How is this worked out?")[0].trim();

await page.goto(`${URL_}/#session=${process.env.APP_TOKEN}`);
await page.getByRole("heading", { level: 1 }).first().waitFor(); await settle();
await shot("01-home");

// The workbook's timesheet, with its lines and total.
await page.goto(`${URL_}/#/r/timesheet`); await settle();
await page.locator("tbody tr").first().click(); await settle();
check("the workbook's timesheet opens", await page.getByText("Timesheet lines for this timesheet").isVisible());
check("its seven lines are listed under it", (await page.locator("section.panel tbody tr").count()) === 7);
check("total hours as the workbook computed", (await fact("Total hours")) === "37.5", await fact("Total hours"));
await shot("02-timesheet");

// Enter hours: the line form opens already tied to this timesheet, and saving comes back to it.
await page.getByRole("link", { name: "Add timesheet line" }).click(); await settle();
check("the new line is already tied to the timesheet", (await page.locator("#f-timesheet").inputValue()) === "timesheet");
await page.locator("#f-day").fill("Saturday");
await page.locator("#f-date").fill("2026-01-17");
await page.locator("#f-project").fill("Inventory audit");
await page.locator("#f-hours").fill("2.5");
await shot("03-add-line");
await page.getByRole("button", { name: "Add timesheet line" }).click(); await settle();
check("saving returns to the timesheet", await page.getByText("Timesheet lines for this timesheet").isVisible());
check("the total follows the new hours", (await fact("Total hours")) === "40", await fact("Total hours"));

// Submit, then approve.
await page.getByRole("button", { name: "Move to Submitted" }).click(); await settle();
check("the timesheet is submitted", (await page.locator("h1 .badge").textContent())?.trim() === "Submitted");
await shot("04-submitted");
await page.getByRole("button", { name: "Move to Approved" }).click(); await settle();
check("and approved", (await page.locator("h1 .badge").textContent())?.trim() === "Approved");

// A new week: a timesheet starts as a draft with no lines, and its first line can be added from it.
await page.goto(`${URL_}/#/r/timesheet/new`); await settle();
await page.locator("#f-reference").fill("Week ending 24 Jan 2026");
await page.locator("#f-resourceName").fill("Pat Placeholder");
await page.locator("#f-weekEnding").fill("2026-01-24");
await page.getByRole("button", { name: "Add timesheet" }).click(); await settle();
check("a new timesheet starts as Draft", (await page.locator("h1 .badge").textContent())?.trim() === "Draft");
check("with no lines, and a way to add the first", await page.getByRole("link", { name: "Add the first one" }).isVisible());
await shot("05-new-week");
await page.getByRole("link", { name: "Add the first one" }).click(); await settle();
await page.locator("#f-day").fill("Monday");
await page.locator("#f-date").fill("2026-01-19");
await page.locator("#f-hours").fill("8");
await page.getByRole("button", { name: "Add timesheet line" }).click(); await settle();
check("its total is its own lines only", (await fact("Total hours")) === "8", await fact("Total hours"));
await shot("06-new-week-line");

await browser.close();
console.log(errors.length ? `PAGE ERRORS ${JSON.stringify(errors)}` : "no page errors");
const failed = checks.filter((c) => !c.ok).length;
console.log(failed ? `WALK FAILED ${failed}/${checks.length}` : `WALK OK ${checks.length}/${checks.length}`);
process.exit(failed || errors.length ? 1 : 0);
