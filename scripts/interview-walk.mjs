// Drives the owner's interview on the Understanding screen in Chromium: upload corpus/sales-commission.xlsx as the dev
// user Ada, read the decisions, open the evidence, hold the build, see approval refuse, go ahead, answer with a note,
// change an answer, reload, and (SI_REWORD=1) ask the configured model for plainer wording. Every step is asserted.
// Start SI first:  SI_DEPLOY_ROOT=<dir> npx feltkit dev --port 3311   (with FELTDB_* unset)
// Then:            node scripts/interview-walk.mjs        Screenshots go to $SI_SHOTS (default ./.feltkit/ui-shots).
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module"; const { chromium } = createRequire(import.meta.url)("playwright");
const B = process.env.SI_URL ?? "http://localhost:3311", OUT = process.env.SI_SHOTS ?? ".feltkit/ui-shots";
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 2 });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && !/401/.test(m.text()) && errors.push(m.text()));
const shot = async (n) => { await page.waitForTimeout(500); await page.screenshot({ path: `${OUT}/${n}.png`, fullPage: true }); console.log("shot", n); };
const main = () => page.locator("main").innerText();
const screen = (label) => page.locator("nav.steps button", { hasText: label }).click();
const card = (id) => page.locator(`[data-decision^="${id}"]`).first();
const state = (id, s) => page.locator(`[data-decision^="${id}"][data-state="${s}"]`).first().waitFor({ timeout: 15000 });
let ok = false;
try {
  await page.goto(B); await page.getByText("Ada Lovelace").click();
  const create = page.getByRole("button", { name: "Create" }), upload = page.getByText("Turn your spreadsheet into an app");
  await create.or(upload).first().waitFor({ timeout: 15000 });
  if (await create.isVisible()) { await page.getByLabel("Name").fill("Acme Trading"); await create.click(); }
  await upload.waitFor({ timeout: 15000 });
  await page.setInputFiles('input[type="file"]', new URL("../corpus/sales-commission.xlsx", import.meta.url).pathname);
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await page.getByText("See what it does").click({ timeout: 60000 });
  await card("missing-results").waitFor({ timeout: 20000 });
  await shot("i1-decisions");

  // What the owner sees first: one question per decision, no formula and no cell.
  const cards = page.locator("[data-decision]"), n = await cards.count();
  console.log("decisions on screen:", n);
  for (let i = 0; i < n; i++) {
    const t = await cards.nth(i).evaluate((el) => { const c = el.cloneNode(true); c.querySelectorAll("details").forEach((d) => d.remove()); return c.innerText ?? c.textContent; });
    assert.ok(!/=[A-Z]+\(|\b[A-Z]{1,2}\d{1,3}\b(?!["-])/.test(t.replace(/\bR0\d\b|D-\d+/g, "")), `technical text before the detail: ${t}`);
  }
  assert.match(await card("missing-results").innerText(), /Needed before anything is built/);

  // The evidence is one click away.
  await card("typed-over").locator("summary").first().click();
  await page.waitForTimeout(300);
  assert.match(await card("typed-over").innerText(), /Commission Calc!P\d+/, "the finding and its cell are behind the detail");
  await shot("i2-evidence");

  await card("missing-results").getByRole("button", { name: "Wait until they can be included" }).click();
  await state("missing-results", "held");
  await screen("Approval"); await page.waitForTimeout(1500);
  assert.match(await main(), /On hold, as you chose/);
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  assert.ok(!(await approve.count()) || (await approve.isDisabled()), "nothing can be approved while the owner holds it");
  await shot("i3-held");

  await screen("Understanding");
  await card("missing-results").getByRole("button", { name: "Change" }).click();
  await card("missing-results").getByRole("button", { name: "Go ahead without them" }).click();
  await state("missing-results", "decided");
  const calc = card("not-calculated");
  await calc.getByRole("button", { name: "No, it must be calculated" }).click();
  await calc.locator(".note input").fill("The tier is the highest one whose attainment they reached");
  await calc.locator(".note").getByRole("button", { name: "Save" }).click();
  await state("not-calculated", "held");
  await card("typed-over").getByRole("button", { name: "No, use the calculation" }).click();
  await state("typed-over", "decided");
  await page.reload(); await card("typed-over").waitFor({ timeout: 20000 });
  await state("typed-over", "decided"); await state("not-calculated", "held"); await state("missing-results", "decided");
  assert.match(await calc.innerText(), /highest one whose attainment/);
  await screen("Approval"); await page.waitForTimeout(1500);
  assert.match(await main(), /On hold, as you chose/, "explaining how it is calculated does not build an application that does not calculate it");
  await screen("Understanding");
  await calc.getByRole("button", { name: "Change" }).click();
  await calc.getByRole("button", { name: "Yes, by hand is fine" }).click();
  await state("not-calculated", "decided");
  await shot("i4-decided");

  if (process.env.SI_REWORD) {
    await page.getByRole("button", { name: /Word these more plainly/ }).click();
    await page.getByText(/not your workbook/).waitFor({ timeout: 15000 });
    console.log("asks first:", (await page.locator(".rewording").innerText()).replace(/\s+/g, " "));
    await shot("i5-consent");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByText(/worded more plainly by|did not work/).waitFor({ timeout: 180000 });
    console.log("result:", (await page.locator(".rewording").innerText()).replace(/\s+/g, " "));
    assert.equal(await cards.count(), n, "the same decisions, whatever the model said");
    await state("typed-over", "decided");
    await shot("i6-reworded");
  }

  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(500);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "no sideways scrolling on a phone");
  await shot("i7-phone");
  await page.setViewportSize({ width: 1360, height: 900 });
  await screen("Approval"); await page.waitForTimeout(1500);
  assert.ok(!/First decide|On hold/.test(await main()), "nothing blocks approval any more");
  assert.deepEqual(errors, []);
  ok = true; console.log("INTERVIEW WALK OK");
} catch (e) { console.log("FAILED", e.message); await shot("iz-failure"); console.log((await main().catch(() => "")).slice(0, 2500)); }
console.log("ERRORS", errors);
await browser.close();
process.exit(ok ? 0 : 1);
