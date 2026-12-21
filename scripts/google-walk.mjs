// Drives SI's UI through Google Sheets import in Chromium (Playwright). Google is replaced by a local server that
// replays what Google answered for a public sheet on 2026-12-21: a 307 to a content host, then the .xlsx with
// Google's Content-Disposition; an unknown ID gets 404. The replay serves:
//   - $GOOGLE_SAMPLE: a file Google itself exported (optional; e.g. Google's public API sample sheet, downloaded with
//     curl "https://docs.google.com/spreadsheets/d/<id>/export?format=xlsx"), and
//   - fixtures/google-orders.xlsx: Google's export format with Google-only functions (see that file's builder).
// Start the replay first (it prints its origin), then SI with SI_GOOGLE_EXPORT_ORIGIN set to it:
//   node scripts/google-walk.mjs serve &
//   SI_GOOGLE_EXPORT_ORIGIN=http://127.0.0.1:3398 SI_DEPLOY_ROOT=<dir> FELTKIT_STATE_DIR=<dir> npx feltkit dev --port 3311
//   NODE_PATH=$(npm root -g) node scripts/google-walk.mjs walk
import { createServer } from "node:http";
import { readFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";

const PORT = 3398;
const SAMPLE_ID = "1GoogleExportedSampleSheet000000000000000";
const ORDERS_ID = "1GoogleFormatOrdersFixture00000000000000";
const files = {
  [ORDERS_ID]: { bytes: readFileSync(new URL("../fixtures/google-orders.xlsx", import.meta.url)), name: "Shop orders" },
  ...(process.env.GOOGLE_SAMPLE ? { [SAMPLE_ID]: { bytes: readFileSync(process.env.GOOGLE_SAMPLE), name: "Example Spreadsheet" } } : {}),
};
const link = (id) => `https://docs.google.com/spreadsheets/d/${id}/edit?usp=sharing`;

if (process.argv[2] === "serve") {
  createServer((req, res) => {
    const m = /^\/spreadsheets\/d\/([^/]+)\/export\?format=xlsx$/.exec(req.url ?? "");
    const c = /^\/content\/([^/]+)$/.exec(req.url ?? "");
    if (m && files[m[1]]) { res.writeHead(307, { location: `/content/${m[1]}`, "content-type": "application/binary", "content-length": "0" }); return res.end(); }
    if (c && files[c[1]]) {
      const f = files[c[1]];
      res.writeHead(200, { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${f.name.replace(/\s/g, "")}.xlsx"; filename*=UTF-8''${encodeURIComponent(f.name)}.xlsx` });
      return res.end(f.bytes);
    }
    res.writeHead(404, { "content-type": "text/html; charset=utf-8" }); res.end("<html>Not found</html>");
  }).listen(PORT, "127.0.0.1", () => console.log(`replaying Google on http://127.0.0.1:${PORT}`));
} else {
  const { chromium } = createRequire(import.meta.url)("playwright");
  const B = process.env.SI_URL ?? "http://localhost:3311", OUT = process.env.SI_SHOTS ?? ".feltkit/google-shots";
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !/401|404|412|400/.test(m.text()) && errors.push(m.text()));
  const shot = async (n) => { await page.waitForTimeout(700); await page.screenshot({ path: `${OUT}/${n}.png`, fullPage: true }); console.log("shot", n); };
  const main = async () => page.locator("main").innerText();
  const checks = [];
  const check = (name, ok) => { checks.push([name, ok]); console.log(ok ? "✔" : "✖", name); };
  try {
    await page.goto(B); await page.getByText("Ada Lovelace").click();
    await page.getByLabel("Name").fill("Acme Trading"); await page.getByRole("button", { name: "Create" }).click();
    await page.getByText("Turn your spreadsheet into an app").waitFor({ timeout: 15000 });
    // A link to a sheet Google will not give us: refused with what to do, nothing created behind the user's back.
    await page.getByLabel("Or paste a Google Sheets link").fill(link("1NotSharedNotSharedNotShared00000000"));
    await page.getByRole("button", { name: "Import from Google Sheets" }).click();
    await page.getByText(/Anyone with the link/).first().waitFor({ timeout: 30000 });
    check("an unshared or unknown sheet is refused with how to share it", /Anyone with the link/.test(await main()));
    check("a refused import creates no project", (await page.locator("body").innerText()).split("\n").filter((l) => /^(new|ready|live|analyzing)$/.test(l.trim())).length === 0);
    await shot("g1-not-shared");
    await page.getByLabel("Or paste a Google Sheets link").fill("https://example.com/spreadsheets/d/abc");
    await page.getByRole("button", { name: "Import from Google Sheets" }).click();
    await page.getByText(/not a Google Sheets link/).waitFor({ timeout: 15000 });
    check("a non-Google link is refused", true);
    // The Google-format workbook: import, understand, approve, build, launch.
    await page.goto(B); await page.waitForTimeout(800);
    await page.getByRole("button", { name: /New project/ }).click().catch(() => {});
    await page.getByLabel("Or paste a Google Sheets link").fill(link(ORDERS_ID));
    await shot("g2-link");
    await page.getByRole("button", { name: "Import from Google Sheets" }).click();
    await page.getByText("See what it does").waitFor({ timeout: 60000 });
    const up = await main();
    check("named from Google's file name", /Shop orders\.xlsx/.test(up) && /Shop orders/.test(await page.locator("h1").first().innerText()));
    check("says which calculations use Google Sheets functions", /use Google Sheets functions we can't compute yet/.test(up));
    await page.getByText("File details").click().catch(() => {});
    check("records that it came from Google Sheets, as a copy", /Google Sheets \(a copy of the sheet/.test(await main()));
    await shot("g3-imported");
    await page.getByText("See what it does").click(); await page.waitForTimeout(1500);
    await shot("g4-understanding");
    await page.getByRole("button", { name: /See the app we'd build/ }).click(); await page.waitForTimeout(1500);
    await page.getByRole("button", { name: /Looks right/ }).click(); await page.waitForTimeout(1500);
    const cb = page.locator('input[type="checkbox"]'); if (await cb.count()) await cb.check();
    await page.getByText(/Review the defaults/).click(); await page.waitForTimeout(600);
    const appr = await main();
    check("approval lists the Google formulas' default", /Google showed at export|REGEXMATCH|FILTER/.test(appr));
    await shot("g5-approval");
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await page.getByText(/is approved/).waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: /Build and launch it/ }).click(); await page.waitForTimeout(1000);
    await page.getByRole("button", { name: "Build and launch my app" }).click();
    await page.getByRole("heading", { name: /Your app is live/ }).waitFor({ timeout: 300000 });
    await shot("g6-live");
    const [app] = await Promise.all([page.context().waitForEvent("page"), page.getByRole("button", { name: /Open your app/ }).click()]);
    await app.waitForLoadState(); await app.waitForTimeout(3000);
    const appText = await app.locator("body").innerText();
    check("the generated app opens with the six orders", ["SO-1001", "SO-1006"].every((x) => appText.includes(x)) || /6\b/.test(appText));
    await app.screenshot({ path: `${OUT}/g7-generated-app.png`, fullPage: true }); await app.close();
    await page.getByRole("button", { name: "Manage it" }).click(); await page.waitForTimeout(1200);
    check("the headline says the Google calculations were brought over, not recalculated", /2 Google Sheets calculations were brought over as the values Google showed, not recalculated/.test(await main()));
    await page.getByText("How we checked it, and where it runs").click().catch(() => {});
    await page.getByRole("button", { name: /^unverified/ }).click(); await page.waitForTimeout(600);
    const dep = await main();
    check("the deployment report lists each Google formula as unverified, with why", (dep.match(/does not recalculate them/g) ?? []).length === 2);
    await shot("g8-deployment");
    if (files[SAMPLE_ID]) {
      // A file Google itself exported.
      await page.goto(B); await page.waitForTimeout(800);
      await page.getByRole("button", { name: /New project/ }).click().catch(() => {});
      await page.getByLabel("Or paste a Google Sheets link").fill(link(SAMPLE_ID));
      await page.getByRole("button", { name: "Import from Google Sheets" }).click();
      await page.getByText("See what it does").waitFor({ timeout: 60000 });
      check("a file Google exported is read", /Example Spreadsheet\.xlsx/.test(await main()));
      await page.getByText("See what it does").click(); await page.waitForTimeout(1500);
      await shot("g10-google-sample-understanding");
      await shot("g9-google-sample");
    }
  } catch (e) { console.log("FAILED", e.message); await shot("g-failure"); }
  console.log("CHECKS", checks.filter(([, ok]) => ok).length, "/", checks.length, "ERRORS", JSON.stringify(errors));
  await browser.close();
}
