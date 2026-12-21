/**
 * Spreadsheet Intelligence's own backend, through its real functions on a real (temporary) FeltDB: upload, the
 * inspection job, reconstruction records, questions, version-specific approval, change requests, forking, tenant
 * isolation, rejection of unsafe or unsupported files, and deletion.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as pjoin } from "node:path";

process.env.SI_DEPLOY_ROOT = mkdtempSync(pjoin(tmpdir(), "si-test-"));

type T = Awaited<ReturnType<typeof createTestApp>>;
const FIXTURE = readFileSync(new URL("../fixtures/order-tracker.xlsx", import.meta.url));
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

async function org(t: T, name: string, owner: string) {
  const { id: tenant } = await t.provisionTenant(name, { id: owner, roles: ["person"] });
  return { tenant, owner: t.as({ id: owner, roles: ["person"], displayName: owner }, { tenant }) };
}

async function analysed(t: T, o: { owner: any }, name = "Orders") {
  const projectId = (await o.owner.mutation(api.projects.create, { name })) as string;
  const up = (await o.owner.mutation(api.workbooks.upload, { projectId, name: "order-tracker.xlsx", base64: b64(FIXTURE) })) as any;
  assert.equal(up.status, "received");
  await t.runtime.runServices();
  return projectId;
}

test("upload → inspection job → evidence-backed reconstruction and a first specification", async () => {
  const t = await createTestApp();
  try {
    const a = await org(t, "Acme", "ada");
    const projectId = await analysed(t, a);
    const view = (await a.owner.query(api.projects.get, { id: projectId })) as any;
    assert.equal(view.project.status, "ready", view.project.statusDetail);
    assert.equal(view.workbook.sha256, (await import("../engine/sha256.ts")).sha256(new Uint8Array(FIXTURE)), "the stored workbook is the uploaded bytes");
    assert.equal(view.analysis.stats.formulas > 100, true);
    const inv = (await a.owner.query(api.analysis.inventory, { projectId })) as any;
    assert.equal(inv.recompute.mismatched.length, 0, "every non-volatile formula recomputes to the workbook's cached value");
    for (const c of ["OBSERVED", "INFERRED", "PROPOSED"] as const) {
      const f = (await a.owner.query(api.analysis.findingsOf, { projectId, classification: c })) as any[];
      assert.ok(f.length > 0, `${c} findings`);
      assert.ok(f.every((x) => x.classification === c));
    }
    const all = (await a.owner.query(api.analysis.findingsOf, { projectId })) as any[];
    const observed = all.filter((f) => f.classification === "OBSERVED");
    assert.ok(observed.every((f) => f.evidence.length > 0), "every OBSERVED finding cites evidence");
    const ev = (await a.owner.query(api.analysis.evidenceFor, { projectId, keys: observed[0].evidence.slice(0, 3) })) as any[];
    assert.ok(ev.length > 0 && ev.every((e) => e.sheet || e.kind), "evidence resolves to workbook locations");
    const text = all.map((f) => f.statement).join("\n");
    assert.match(text, /SO-1012/, "duplicate order id found");
    assert.match(text, /C099/, "orphan customer reference found");
    assert.ok(view.spec && view.spec.version === 1, "a first draft specification");
    const qs = (await a.owner.query(api.analysis.questionsOf, { projectId })) as any[];
    assert.ok(qs.length > 0, "material unknowns become questions");
    const hist = (await a.owner.query(api.projects.history, { id: projectId })) as any;
    const types = (hist.events ?? hist).map((e: any) => e.type);
    assert.ok(types.includes("workbook.uploaded") && types.includes("analysis.completed"), JSON.stringify(types));
  } finally { await t.close(); }
});

test("approval is explicit, by an approver, of the exact current version; a change needs a new approval", async () => {
  const t = await createTestApp();
  try {
    const a = await org(t, "Acme", "ada");
    const projectId = await analysed(t, a);
    let spec = ((await a.owner.query(api.projects.get, { id: projectId })) as any).spec;
    // Answer what blocks approval (critical questions), if anything.
    for (const q of (await a.owner.query(api.analysis.questionsOf, { projectId })) as any[]) {
      if (q.impact === "critical") await a.owner.mutation(api.analysis.answer, { projectId, questionId: q.id, choice: q.options?.[0] ?? undefined, text: q.options?.length ? undefined : "As in the workbook." });
    }
    spec = ((await a.owner.query(api.projects.get, { id: projectId })) as any).spec;
    assert.deepEqual(spec.blocking, []);

    // A member can work on the project but not approve it.
    await t.tenancy!.provision({ tenantId: a.tenant, principal: { id: "lin", type: "user" }, role: "member" }, "test");
    const lin = t.as({ id: "lin", roles: ["person"] }, { tenant: a.tenant });
    assert.equal(((await lin.query(api.projects.get, { id: projectId })) as any).project.id, projectId, "a member works on the project");
    await assert.rejects(lin.mutation(api.approvals.approve, { projectId, specVersion: spec.version, specDigest: spec.digest, acceptAssumptions: true }), { code: "FORBIDDEN" }, "but cannot approve it");
    await assert.rejects(lin.mutation(api.generations.request, { projectId, specVersion: spec.version }), { code: "FORBIDDEN" }, "nor deploy it");

    await assert.rejects(a.owner.mutation(api.approvals.approve, { projectId, specVersion: spec.version, specDigest: "0".repeat(64), acceptAssumptions: true }), { code: "FAILED_PRECONDITION" }, "a different digest is not what was reviewed");
    await assert.rejects(a.owner.mutation(api.approvals.approve, { projectId, specVersion: spec.version + 1, specDigest: spec.digest, acceptAssumptions: true }), { code: "FAILED_PRECONDITION" });
    await assert.rejects(a.owner.mutation(api.generations.request, { projectId, specVersion: spec.version }), { code: "FAILED_PRECONDITION" }, "no generation before approval");

    const approvalId = await a.owner.mutation(api.approvals.approve, { projectId, specVersion: spec.version, specDigest: spec.digest, acceptAssumptions: true, statement: "Approved for the pilot." });
    assert.ok(approvalId);
    const view = (await a.owner.query(api.projects.get, { id: projectId })) as any;
    assert.equal(view.approval.specVersion, spec.version);
    assert.equal(view.approval.specDigest, spec.digest);
    assert.equal(view.approval.approvedBy.id, "ada");
    assert.ok(view.approval.approvedAt > 0 && Array.isArray(view.approval.assumptions));
    await assert.rejects(a.owner.mutation(api.approvals.approve, { projectId, specVersion: spec.version, specDigest: spec.digest, acceptAssumptions: true }), { code: "CONFLICT" });

    // A change request produces a new version that is not approved.
    const entity = (await a.owner.query(api.specs.get, { projectId })) as any;
    const ent = (entity.spec ?? entity).entities[0].name;
    await a.owner.mutation(api.specs.requestChange, { projectId, ops: [{ op: "addField", entity: ent, field: { name: "notes", label: "Notes", type: "string" } }], note: "We need notes." });
    const v2 = ((await a.owner.query(api.projects.get, { id: projectId })) as any).spec;
    assert.equal(v2.version, spec.version + 1);
    assert.notEqual(v2.digest, spec.digest);
    assert.ok(v2.material.length > 0, "the material difference is shown");
    await assert.rejects(a.owner.mutation(api.generations.request, { projectId, specVersion: v2.version }), { code: "FAILED_PRECONDITION" }, "the new version needs its own approval");
    const gen = await a.owner.mutation(api.generations.request, { projectId, specVersion: spec.version });
    assert.ok(gen, "the approved version can still be generated");
    await assert.rejects(a.owner.mutation(api.generations.request, { projectId, specVersion: spec.version }), { code: "CONFLICT" }, "one generation at a time");
  } finally { await t.close(); }
});

test("one organization cannot see or touch another's workbook, evidence or specifications", async () => {
  const t = await createTestApp();
  try {
    const a = await org(t, "Acme", "ada");
    const b = await org(t, "Bolt", "bea");
    const projectId = await analysed(t, a);
    assert.deepEqual(await b.owner.query(api.projects.list, {}), []);
    for (const call of [
      () => b.owner.query(api.projects.get, { id: projectId }),
      () => b.owner.query(api.analysis.findingsOf, { projectId }),
      () => b.owner.query(api.analysis.inventory, { projectId }),
      () => b.owner.query(api.workbooks.download, { projectId }),
      () => b.owner.query(api.specs.get, { projectId }),
      () => b.owner.mutation(api.projects.remove, { id: projectId, confirm: "Orders" }),
      () => b.owner.mutation(api.projects.fork, { id: projectId, name: "stolen" }),
    ]) await assert.rejects(call(), (e: any) => ["NOT_FOUND", "FORBIDDEN"].includes(e.code));
    // Someone signed in but outside any organization reaches nothing.
    await assert.rejects(t.as({ id: "zed", roles: ["person"] }).query(api.projects.list, {}), (e: any) => ["FORBIDDEN", "FAILED_PRECONDITION", "UNAUTHENTICATED"].includes(e.code));
  } finally { await t.close(); }
});

test("unsupported and unsafe files are rejected with a reason; CSV formula injection is kept as text", async () => {
  const t = await createTestApp();
  try {
    const a = await org(t, "Acme", "ada");
    const xls = new Uint8Array(4096); xls.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    const p1 = (await a.owner.mutation(api.projects.create, { name: "Legacy" })) as string;
    const r1 = (await a.owner.mutation(api.workbooks.upload, { projectId: p1, name: "old.xls", base64: b64(xls) })) as any;
    assert.equal(r1.status, "rejected"); assert.match(r1.message, /\.xlsx/);
    const p2 = (await a.owner.mutation(api.projects.create, { name: "Junk" })) as string;
    const r2 = (await a.owner.mutation(api.workbooks.upload, { projectId: p2, name: "x.xlsx", base64: b64(new TextEncoder().encode("\u0000\u0001not a workbook")) })) as any;
    assert.equal(r2.status, "rejected");
    // A Google Sheets printout saved under a .gsheet name: refused, saying what it is and what to upload instead.
    const pdf = new TextEncoder().encode("%PDF-1.4\n4 0 obj << /Creator (Google Sheets) >> endobj\n");
    const r6 = (await a.owner.mutation(api.workbooks.upload, { projectName: "Printout", name: "Calculator.gsheet", base64: b64(pdf) })) as any;
    const r7 = (await a.owner.mutation(api.workbooks.upload, { projectName: "Empty", name: "To-do list.gsheet", base64: "" })) as any;
    assert.equal(r7.status, "rejected"); assert.match(r7.message, /empty/);
    assert.equal(r6.status, "rejected"); assert.match(r6.message, /PDF/); assert.match(r6.message, /File → Download → Microsoft Excel/);
    await assert.rejects(a.owner.mutation(api.workbooks.upload, { projectId: p2, name: "x.exe", base64: "AAAA" }), { code: "INVALID_ARGUMENT" });

    // Without a project, the upload makes one in the same transaction: a refused file leaves no empty project behind.
    const before = ((await a.owner.query(api.projects.list, {})) as any[]).length;
    await assert.rejects(a.owner.mutation(api.workbooks.upload, { projectName: "Nothing", name: "x.exe", base64: "AAAA" }), { code: "INVALID_ARGUMENT" });
    assert.equal(((await a.owner.query(api.projects.list, {})) as any[]).length, before, "no orphan project");
    const r5 = (await a.owner.mutation(api.workbooks.upload, { projectName: "Made with the upload", name: "old.xls", base64: b64(xls) })) as any;
    assert.equal(((await a.owner.query(api.projects.get, { id: r5.projectId })) as any).project.name, "Made with the upload");

    // A zip bomb-shaped XLSX: a valid zip whose content is not a workbook is rejected by the job, not crashed on.
    const { zipSync } = await import("fflate");
    const p3 = (await a.owner.mutation(api.projects.create, { name: "Not a workbook" })) as string;
    await a.owner.mutation(api.workbooks.upload, { projectId: p3, name: "fake.xlsx", base64: b64(zipSync({ "hello.txt": new TextEncoder().encode("hi") })) });
    await t.runtime.runServices();
    const v3 = (await a.owner.query(api.projects.get, { id: p3 })) as any;
    assert.equal(v3.project.status, "rejected", JSON.stringify(v3.project));

    const csv = "Order,Customer,Amount\nA1,=HYPERLINK(\"http://evil\"),10\nA2,+cmd|' /C calc'!A0,20\nA3,Bolt,30\n";
    const p4 = (await a.owner.mutation(api.projects.create, { name: "CSV" })) as string;
    await a.owner.mutation(api.workbooks.upload, { projectId: p4, name: "orders.csv", base64: b64(new TextEncoder().encode(csv)) });
    await t.runtime.runServices();
    const v4 = (await a.owner.query(api.projects.get, { id: p4 })) as any;
    assert.equal(v4.project.status, "ready", v4.project.statusDetail);
    const inv = (await a.owner.query(api.analysis.inventory, { projectId: p4 })) as any;
    assert.equal(inv.workbook.formulaCount ?? 0, 0, "nothing in a CSV is treated as a formula");
    const warnings = JSON.stringify(inv);
    assert.match(warnings, /formula|injection/i, "the dangerous cells are flagged");
  } finally { await t.close(); }
});

test("fork copies the evidence into an independent project; delete removes everything SI holds", async () => {
  const t = await createTestApp();
  try {
    const a = await org(t, "Acme", "ada");
    const projectId = await analysed(t, a);
    const spec = ((await a.owner.query(api.projects.get, { id: projectId })) as any).spec;
    for (const q of (await a.owner.query(api.analysis.questionsOf, { projectId })) as any[]) if (q.impact === "critical") await a.owner.mutation(api.analysis.answer, { projectId, questionId: q.id, choice: q.options?.[0], text: q.options?.length ? undefined : "As in the workbook." });
    const cur = ((await a.owner.query(api.projects.get, { id: projectId })) as any).spec;
    void spec;
    await a.owner.mutation(api.approvals.approve, { projectId, specVersion: cur.version, specDigest: cur.digest, acceptAssumptions: true });
    const forkId = (await a.owner.mutation(api.projects.fork, { id: projectId, name: "Orders (EU)" })) as string;
    const f = (await a.owner.query(api.projects.get, { id: forkId })) as any;
    assert.equal(f.project.forkedFrom.projectId, projectId);
    const orig = ((await a.owner.query(api.specs.get, { projectId })) as any);
    const forked = ((await a.owner.query(api.specs.get, { projectId: forkId })) as any);
    const body = (x: any) => x.spec ?? x;
    assert.deepEqual(body(forked).entities, body(orig).entities, "the fork starts from the same decisions, so the same process");
    assert.deepEqual(body(forked).parameters, body(orig).parameters);
    assert.deepEqual(body(forked).lineage?.forkedFrom, { project: projectId, specVersion: cur.version, digest: cur.digest }, "and records where it came from");
    assert.equal(f.approval, null, "but it is not approved: the fork is a new project");

    await assert.rejects(a.owner.mutation(api.projects.remove, { id: projectId, confirm: "wrong" }), { code: "INVALID_ARGUMENT" });
    const wbFile = ((await a.owner.query(api.projects.get, { id: projectId })) as any).workbook.fileId;
    await a.owner.mutation(api.projects.remove, { id: projectId, confirm: "Orders" });
    await assert.rejects(a.owner.query(api.projects.get, { id: projectId }), { code: "NOT_FOUND" });
    const left = (await a.owner.query(api.projects.list, {})) as any[];
    assert.deepEqual(left.map((p) => p.id), [forkId], "the fork is independent and survives");
    assert.ok((await a.owner.query(api.analysis.findingsOf, { projectId: forkId }) as any[]).length > 0);
    void wbFile;

    // destroy: the records and this project's files on the host.
    const { mkdirSync, writeFileSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = process.env.SI_DEPLOY_ROOT!;
    mkdirSync(join(root, forkId, "source-v1"), { recursive: true });
    writeFileSync(join(root, forkId, "source-v1", "migration.json"), "[]");
    await assert.rejects(a.owner.action(api.projects.destroy, { id: "../../etc", confirm: "x" }), (e: any) => ["NOT_FOUND", "INVALID_ARGUMENT"].includes(e.code));
    const out = (await a.owner.action(api.projects.destroy, { id: forkId, confirm: "Orders (EU)" })) as any;
    assert.deepEqual(out, { removed: true, hostFiles: true });
    assert.equal(existsSync(join(root, forkId)), false);
    assert.deepEqual(await a.owner.query(api.projects.list, {}), []);
  } finally { await t.close(); }
});

test("a generation interrupted mid-run (no progress for 30 minutes) no longer blocks the project", async (ctx) => {
  const t = await createTestApp();
  try {
    const a = await org(t, "Acme", "ada");
    const projectId = await analysed(t, a);
    for (const q of (await a.owner.query(api.analysis.questionsOf, { projectId })) as any[]) {
      if (q.impact === "critical") await a.owner.mutation(api.analysis.answer, { projectId, questionId: q.id, choice: q.options?.[0] ?? undefined, text: q.options?.length ? undefined : "As in the workbook." });
    }
    const spec = ((await a.owner.query(api.projects.get, { id: projectId })) as any).spec;
    await a.owner.mutation(api.approvals.approve, { projectId, specVersion: spec.version, specDigest: spec.digest, acceptAssumptions: true });
    const first = (await a.owner.mutation(api.generations.request, { projectId, specVersion: spec.version })) as string;
    // Its run never happens (as if the server restarted): a second request is refused while it could still be running…
    await assert.rejects(a.owner.mutation(api.generations.request, { projectId, specVersion: spec.version }), { code: "CONFLICT" });
    // …and accepted once it has been silent for longer than any step can take; the silent one is recorded as interrupted.
    const realNow = Date.now;
    ctx.after(() => { Date.now = realNow; });
    Date.now = () => realNow() + 31 * 60_000;
    const second = (await a.owner.mutation(api.generations.request, { projectId, specVersion: spec.version })) as string;
    assert.notEqual(second, first);
    const list = ((await a.owner.query(api.generations.list, { projectId })) as any).generations as any[];
    const old = list.find((g) => g.id === first);
    assert.equal(old.status, "failed");
    assert.match(old.error, /Interrupted/);
    const hist = (await a.owner.query(api.projects.history, { id: projectId })) as any[];
    assert.ok(hist.some((h) => h.type === "generation.interrupted"), "the interruption is in the project's history");
  } finally {
    await t.close();
  }
});
