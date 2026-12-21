/**
 * Importing a Google Sheet by link. Google itself is not reachable from the test (and must not be depended on): a
 * local server replays the response Google gave for a public sheet on 2026-12-21 (a 307 to a content host, then the
 * .xlsx with this Content-Disposition), and the 404 it gives for an unknown ID. The bytes are SI's own fixture.
 * What Google does for a private sheet was not observed; the "not an .xlsx" case below stands for any such answer.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";
import { exportName, parseSheetLink } from "../engine/google.ts";

process.env.SI_DEPLOY_ROOT = mkdtempSync(join(tmpdir(), "si-test-"));
const FIXTURE = readFileSync(new URL("../fixtures/order-tracker.xlsx", import.meta.url));
const PUBLIC = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abc";
const PRIVATE = "1PrivateSheetPrivateSheetPrivateSheet0000";
const GOOGLE_DISPOSITION = "attachment; filename=\"ExampleSpreadsheet.xlsx\"; filename*=UTF-8''Example%20Spreadsheet.xlsx";

test("a share link yields only its spreadsheet ID; anything else is refused with what to do", () => {
  assert.deepEqual(parseSheetLink(`https://docs.google.com/spreadsheets/d/${PUBLIC}/edit?usp=sharing#gid=0`), { id: PUBLIC });
  assert.deepEqual(parseSheetLink(`  https://docs.google.com/spreadsheets/d/${PUBLIC}  `), { id: PUBLIC });
  for (const bad of [
    "not a link",
    `http://docs.google.com/spreadsheets/d/${PUBLIC}/edit`,
    `https://docs.google.com.evil.example/spreadsheets/d/${PUBLIC}/edit`,
    `https://evil.example/spreadsheets/d/${PUBLIC}`,
    `https://docs.google.com/document/d/${PUBLIC}/edit`,
    "https://docs.google.com/spreadsheets/d/e/2PACX-1vSomething/pubhtml",
    "https://docs.google.com/spreadsheets/d/short/edit",
  ]) assert.ok("error" in parseSheetLink(bad), bad);
  assert.equal(exportName(GOOGLE_DISPOSITION, PUBLIC), "Example Spreadsheet.xlsx");
  assert.equal(exportName(null, PUBLIC), "Google Sheet 1AbCdEfG.xlsx");
  assert.equal(exportName("attachment; filename=\"../../etc/pass:wd\"", PUBLIC), ".. .. etc pass wd.xlsx");
});

test("import by link: fetched through egress, stored with its source, inspected like an upload; failures explain themselves", async () => {
  const hits: string[] = [];
  const server: Server = createServer((req, res) => {
    hits.push(req.url ?? "");
    if (req.url === `/spreadsheets/d/${PUBLIC}/export?format=xlsx`) { res.writeHead(307, { location: `/content/${PUBLIC}`, "content-type": "application/binary", "content-length": "0" }); return res.end(); }
    if (req.url === `/content/${PUBLIC}`) { res.writeHead(200, { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": GOOGLE_DISPOSITION }); return res.end(FIXTURE); }
    if (req.url === `/spreadsheets/d/${PRIVATE}/export?format=xlsx`) { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end("<html><body>Sign in</body></html>"); }
    res.writeHead(404, { "content-type": "text/html; charset=utf-8" }); res.end("<html>Not found</html>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.SI_GOOGLE_EXPORT_ORIGIN = `http://127.0.0.1:${(server.address() as any).port}`;
  const t = await createTestApp();
  try {
    const { id: tenant } = await t.provisionTenant("Acme", { id: "ada", roles: ["person"] });
    const ada = t.as({ id: "ada", roles: ["person"], displayName: "ada" }, { tenant });
    const { id: other } = await t.provisionTenant("Other", { id: "bo", roles: ["person"] });
    const bo = t.as({ id: "bo", roles: ["person"], displayName: "bo" }, { tenant: other });
    const link = (id: string) => `https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`;

    const projectId = (await ada.mutation(api.projects.create, { name: "Orders" })) as string;
    // Another organization cannot import into this project, and nothing is fetched for it.
    await assert.rejects(bo.action(api.workbooks.importGoogleSheet, { projectId, link: link(PUBLIC) }));
    assert.equal(hits.length, 0);
    // A link to anywhere else is refused before any request.
    await assert.rejects(ada.action(api.workbooks.importGoogleSheet, { projectId, link: "https://evil.example/spreadsheets/d/x" }), /not a Google Sheets link/);
    assert.equal(hits.length, 0);
    // Unknown and unshared sheets: refused with how to share or download, and the project stays empty.
    await assert.rejects(ada.action(api.workbooks.importGoogleSheet, { projectId, link: link("1UnknownUnknownUnknownUnknown00") }), /Anyone with the link/);
    await assert.rejects(ada.action(api.workbooks.importGoogleSheet, { projectId, link: link(PRIVATE) }), /Anyone with the link/);
    assert.equal(((await ada.query(api.projects.get, { id: projectId })) as any).workbook, null);

    const r = (await ada.action(api.workbooks.importGoogleSheet, { projectId, link: link(PUBLIC) })) as any;
    assert.equal(r.status, "received");
    assert.deepEqual(hits.slice(-2), [`/spreadsheets/d/${PUBLIC}/export?format=xlsx`, `/content/${PUBLIC}`], "the redirect was followed");
    await t.runtime.runServices();
    const view = (await ada.query(api.projects.get, { id: projectId })) as any;
    assert.equal(view.project.status, "ready", view.project.statusDetail);
    assert.equal(view.workbook.name, "Example Spreadsheet.xlsx");
    assert.equal(view.workbook.source.kind, "google-sheets");
    assert.equal(view.workbook.source.spreadsheetId, PUBLIC);
    assert.equal(view.workbook.sha256, (await import("../engine/sha256.ts")).sha256(new Uint8Array(FIXTURE)), "stored exactly as received");
    assert.ok(view.analysis.stats.formulas > 100);
    // A second import into the same project is refused, as a second upload is.
    await assert.rejects(ada.action(api.workbooks.importGoogleSheet, { projectId, link: link(PUBLIC) }), /already has its workbook/);
    // The other organization cannot see it.
    await assert.rejects(bo.query(api.projects.get, { id: projectId }));

    // From the new-project screen: no project exists until Google has given the sheet, and it is named after it.
    const before = ((await ada.query(api.projects.list, {})) as any[]).length;
    await assert.rejects(ada.action(api.workbooks.importGoogleSheet, { link: link(PRIVATE) }), /Anyone with the link/);
    assert.equal(((await ada.query(api.projects.list, {})) as any[]).length, before, "a refused import leaves no empty project");
    const fresh = (await ada.action(api.workbooks.importGoogleSheet, { link: link(PUBLIC) })) as any;
    await t.runtime.runServices();
    const v2 = (await ada.query(api.projects.get, { id: fresh.projectId })) as any;
    assert.equal(v2.project.name, "Example Spreadsheet");
    assert.equal(v2.project.status, "ready");
  } finally {
    await t.close();
    server.close();
    delete process.env.SI_GOOGLE_EXPORT_ORIGIN;
  }
});
