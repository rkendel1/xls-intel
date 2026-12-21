// Drives the real SI UI end to end in Chromium (Playwright): sign in as the dev user Ada, create an organization,
// upload fixtures/order-tracker.xlsx, walk all seven screens, approve, generate and deploy on AppBoundry, request a
// change, approve version 2 and upgrade. Screenshots go to $SI_SHOTS (default ./.feltkit/ui-shots).
// Start SI first:  SI_DEPLOY_ROOT=<dir> npx feltkit dev --port 3311   (with FELTDB_* unset)
// Then:            NODE_PATH=$(npm root -g) node scripts/ui-walk.mjs
import { createRequire } from "node:module"; const { chromium } = createRequire(import.meta.url)("playwright");
const B = process.env.SI_URL ?? "http://localhost:3311", OUT = process.env.SI_SHOTS ?? ".feltkit/ui-shots";
import("node:fs").then((fs) => fs.mkdirSync(OUT, { recursive: true }));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && !/401/.test(m.text()) && errors.push(m.text()));
const shot = async (n) => { await page.waitForTimeout(700); await page.screenshot({ path: `${OUT}/${n}.png`, fullPage: true }); console.log("shot", n); };
const text = async () => (await page.locator("main").innerText().catch(() => page.locator("body").innerText()));
const screen = async (label) => { await page.locator("nav.steps button", { hasText: label }).click(); await page.waitForTimeout(1200); };
try {
  await page.goto(B); await page.getByText("Ada Lovelace").click();
  await page.getByLabel("Name").fill("Acme Trading"); await page.getByRole("button", { name: "Create" }).click();
  await page.getByText("Start with the spreadsheet").waitFor({ timeout: 15000 });
  await page.setInputFiles('input[type="file"]', new URL("../fixtures/order-tracker.xlsx", import.meta.url).pathname);
  await shot("01-upload");
  await page.getByRole("button", { name: "Upload and analyse" }).click();
  await page.getByText("See what it does").waitFor({ timeout: 60000 });
  await shot("02-uploaded");
  await screen("Understanding");
  await page.getByText("Show evidence").first().click(); await page.waitForTimeout(800);
  await shot("03-understanding");
  // answer critical questions with their first option (or text)
  for (let i = 0; i < 10; i++) {
    const q = page.locator(".finding", { has: page.locator(".badge", { hasText: /^critical$/ }) }).filter({ hasNot: page.getByText("Answered by") }).first();
    if (!(await q.count())) break;
    const opt = q.locator("button.btn.small").first();
    const label = await opt.innerText();
    if (label === "Answer") { await q.locator("input").fill("As in the workbook."); await q.getByRole("button", { name: "Answer" }).click(); }
    else await opt.click();
    await page.waitForTimeout(1200);
  }
  await screen("Proposed process"); await shot("04-process");
  await screen("Approval");
  const cb = page.locator('input[type="checkbox"]'); if (await cb.count()) await cb.check();
  await shot("05-approval-before");
  await page.getByRole("button", { name: /^Approve version/ }).click();
  await page.getByRole("heading", { name: "Approved" }).waitFor({ timeout: 15000 });
  await shot("05-approval-after");
  await screen("Generation");
  await page.getByRole("button", { name: /^Generate version/ }).click();
  await page.getByText(/Running at|Not deployed/).waitFor({ timeout: 300000 });
  await shot("06-generation");
  await screen("Deployment");
  await page.getByRole("button", { name: "Check it now" }).click(); await page.waitForTimeout(2500);
  await page.locator(".btn.small", { hasText: /^verified/ }).first().click();
  await shot("07-deployment");
  await screen("Evolution");
  await page.getByLabel("Field name").fill("PO number");
  await page.getByLabel("Why (kept with the change)").fill("Customers now send purchase order numbers.");
  await page.getByRole("button", { name: "Make a new version" }).click();
  await page.waitForTimeout(2000);
  const cb2 = page.locator('input[type="checkbox"]'); if (await cb2.count()) await cb2.check();
  await shot("08-change-approval");
  await page.getByRole("button", { name: /^Approve version 2/ }).click();
  await page.getByRole("heading", { name: "Approved" }).waitFor({ timeout: 15000 });
  await screen("Generation");
  await page.getByRole("button", { name: /^Upgrade to version 2/ }).click();
  await page.getByText(/Running at|Not deployed/).waitFor({ timeout: 300000 });
  await shot("09-upgrade");
  await screen("Deployment"); await shot("10-deployments");
  await screen("Evolution"); await shot("11-evolution");
  console.log((await text()).slice(0, 600));
} catch (e) { console.log("FAILED", e.message); await shot("zz-failure"); console.log((await text()).slice(0, 2500)); }
console.log("ERRORS", errors);
await browser.close();
