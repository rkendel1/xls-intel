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
  await page.getByText("Turn your spreadsheet into an app").waitFor({ timeout: 15000 });
  await page.setInputFiles('input[type="file"]', new URL("../fixtures/order-tracker.xlsx", import.meta.url).pathname);
  await shot("01-upload");
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await page.getByText("See what it does").waitFor({ timeout: 60000 });
  await shot("02-uploaded");
  await page.getByText("See what it does").click(); await page.waitForTimeout(1500);
  await shot("03-understanding");
  await page.getByRole("button", { name: /See the app we'd build/ }).click(); await page.waitForTimeout(1500);
  await shot("04-process");
  await page.getByRole("button", { name: /Looks right/ }).click(); await page.waitForTimeout(1500);
  const cb = page.locator('input[type="checkbox"]'); if (await cb.count()) await cb.check();
  await shot("05-approval");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByText(/is approved/).waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: /Build and launch it/ }).click(); await page.waitForTimeout(1000);
  await page.getByRole("button", { name: "Build and launch my app" }).click();
  await page.waitForTimeout(4000); await shot("06-launching");
  await page.getByRole("heading", { name: /Your app is live/ }).waitFor({ timeout: 300000 });
  await shot("07-live");
  // One click: the generated app opens signed in.
  const [app] = await Promise.all([page.context().waitForEvent("page"), page.getByRole("button", { name: /Open your app/ }).click()]);
  await app.waitForLoadState(); await app.waitForTimeout(3000);
  const appText = await app.locator("body").innerText();
  console.log("APP signed in:", !/Access key/.test(appText), "| url:", app.url(), "| first line:", appText.split("\n")[0]);
  await app.screenshot({ path: `${OUT}/08-generated-app.png` }); await app.close();
  await page.getByRole("button", { name: "Manage it" }).click(); await page.waitForTimeout(1200);
  await page.getByRole("button", { name: "Check it's healthy" }).click();
  await page.getByText(/Healthy|Not answering/).waitFor({ timeout: 15000 });
  await shot("09-running");
  await screen("Evolution");
  await page.getByText("Make a specific change yourself").click();
  await page.getByLabel("Field name").fill("PO number");
  await shot("10-change");
  await page.getByRole("button", { name: /Continue to approval/ }).click(); await page.waitForTimeout(2000);
  const cb2 = page.locator('input[type="checkbox"]'); if (await cb2.count()) await cb2.check();
  await shot("11-approve-change");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByText(/is approved/).waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: /Build and launch it/ }).click(); await page.waitForTimeout(1000);
  await page.getByRole("button", { name: "Update my app" }).click();
  await page.waitForTimeout(4000); await shot("12-updating");
  await page.getByRole("heading", { name: /Your app is live/ }).waitFor({ timeout: 300000 });
  await shot("13-updated");
  console.log("WALK OK");
} catch (e) { console.log("FAILED", e.message); await shot("zz-failure"); console.log((await text()).slice(0, 2500)); }
console.log("ERRORS", errors);
await browser.close();
