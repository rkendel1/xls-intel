/**
 * End to end, with nothing mocked: a workbook goes into Spreadsheet Intelligence; its approved specification is
 * generated into a FeltKit application by SI's own generations:run action, which builds the AppBoundry artifact, runs
 * the generated behaviour tests against it, starts it on the real AppBoundry runtime (production environment),
 * migrates the workbook's records and verifies the running application against the workbook. Then a change request
 * is approved and rolled out as an upgrade (rehearsed on a copy of the live data first), and the application keeps
 * answering after Spreadsheet Intelligence is closed.
 *
 * Slow (two builds, two deployments): about a minute. SI_E2E=0 skips it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";
import { alive, call, stop } from "../factory/pipeline.ts";

const FIXTURE = readFileSync(new URL("../fixtures/order-tracker.xlsx", import.meta.url));

test("workbook → approved spec → generated app live on AppBoundry → verified → changed → upgraded → independent of SI", { skip: process.env.SI_E2E === "0", timeout: 600_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "si-e2e-"));
  process.env.SI_DEPLOY_ROOT = root;
  const pids: number[] = [];
  const t = await createTestApp();
  let closed = false;
  try {
    const { id: tenant } = await t.provisionTenant("Acme", { id: "ada", roles: ["person"] });
    const ada = t.as({ id: "ada", roles: ["person"], displayName: "Ada" }, { tenant });
    const projectId = (await ada.mutation(api.projects.create, { name: "Order Tracker" })) as string;
    await ada.mutation(api.workbooks.upload, { projectId, name: "order-tracker.xlsx", base64: Buffer.from(FIXTURE).toString("base64") });
    await t.runtime.runServices();
    for (const q of (await ada.query(api.analysis.questionsOf, { projectId })) as any[]) if (q.impact === "critical") await ada.mutation(api.analysis.answer, { projectId, questionId: q.id, choice: q.options?.[0], text: q.options?.length ? undefined : "As in the workbook." });
    const v1 = ((await ada.query(api.projects.get, { id: projectId })) as any).spec;
    await ada.mutation(api.approvals.approve, { projectId, specVersion: v1.version, specDigest: v1.digest, acceptAssumptions: true });

    // Generate, build, test, deploy, migrate, verify — through SI's action.
    const g1 = (await ada.mutation(api.generations.request, { projectId, specVersion: v1.version })) as string;
    const r1 = (await ada.action(api.generations.run, { generationId: g1 })) as any;
    const view1 = (await ada.query(api.projects.get, { id: projectId })) as any;
    const gen1 = view1.generations.find((g: any) => g.id === g1);
    assert.equal(r1.status, "live", JSON.stringify({ r1, error: gen1.error, steps: gen1.steps?.slice(-3) }, null, 1).slice(0, 4000));
    const d1 = view1.deployments.find((d: any) => d.id === r1.deploymentId);
    pids.push(d1.pid);
    assert.equal(view1.project.status, "live");
    assert.equal(d1.status, "running");
    assert.equal(d1.verified, true);
    assert.equal(d1.verification.ok, true);
    assert.equal(d1.verification.summary.difference, 0);
    assert.ok(d1.verification.summary.verified > 100, JSON.stringify(d1.verification.summary));
    assert.equal(d1.runtime.state.environment, "production", "AppBoundry reports the state in production");
    assert.equal(d1.runtime.identity.devSignIn, false, "no development sign-in in production");
    assert.match(String(d1.runtime.artifact.moduleSha256), /^[0-9a-f]{64}$/);
    assert.equal(d1.runtime.artifact.moduleSha256, gen1.artifact.moduleSha256, "the running module is the artifact that was built and tested");
    assert.ok(gen1.tests.passed >= 5 && gen1.tests.failed === 0);
    assert.ok(gen1.files.length > 10 && gen1.files.every((f: any) => /^[0-9a-f]{64}$/.test(f.sha256)));

    // The running application, over HTTP, as its owner.
    const about = await call(d1.url, r1.ownerSession, "query", "meta:about");
    assert.equal(about.specVersion, v1.version);
    assert.equal(about.specDigest, v1.digest);
    const spec1 = ((await ada.query(api.specs.get, { projectId, version: v1.version })) as any);
    const entities = (spec1.spec ?? spec1).entities as any[];
    const orders = entities.find((e) => /order/i.test(e.name))!;
    const rows1 = await call(d1.url, r1.ownerSession, "query", `${orders.collection}:list`);
    assert.equal(rows1.length, 14, "every order row was migrated");
    const checked = (await ada.action(api.generations.check, { deploymentId: d1.id })) as any;
    assert.deepEqual([checked.alive, checked.answered], [true, true], checked.detail);

    // Evolve: a change request (a new field), approved as version 2, rolled out as an upgrade.
    await ada.mutation(api.specs.requestChange, { projectId, ops: [{ op: "addField", entity: orders.name, field: { name: "poNumber", label: "PO number", type: "string" } }], note: "Customers now send purchase order numbers." });
    const v2 = ((await ada.query(api.projects.get, { id: projectId })) as any).spec;
    assert.equal(v2.version, v1.version + 1);
    await ada.mutation(api.approvals.approve, { projectId, specVersion: v2.version, specDigest: v2.digest, acceptAssumptions: true });
    const g2 = (await ada.mutation(api.generations.request, { projectId, specVersion: v2.version })) as string;
    const r2 = (await ada.action(api.generations.run, { generationId: g2 })) as any;
    const view2 = (await ada.query(api.projects.get, { id: projectId })) as any;
    const gen2 = view2.generations.find((g: any) => g.id === g2);
    assert.equal(r2.status, "live", JSON.stringify({ r2, error: gen2.error, steps: gen2.steps?.slice(-4) }, null, 1).slice(0, 4000));
    const d2 = view2.deployments.find((d: any) => d.id === r2.deploymentId);
    pids.push(d2.pid);
    assert.ok(gen2.steps.some((s: any) => /export|restore/.test(s.step)), "the upgrade was rehearsed on a copy of the live data");
    assert.equal(gen2.steps.filter((s: any) => s.step === "rehearsal:export").length, 1, "each step is recorded once");
    assert.equal(gen2.steps.filter((s: any) => s.step === "run").length, 1, "one production start");
    assert.equal(view2.deployments.find((d: any) => d.id === d1.id).status, "superseded");
    assert.equal(alive(d1.pid), false, "the previous version was stopped");
    const about2 = await call(d2.url, r2.ownerSession, "query", "meta:about");
    assert.equal(about2.specVersion, v2.version);
    const rows2 = await call(d2.url, r2.ownerSession, "query", `${orders.collection}:list`);
    assert.equal(rows2.length, 14, "the data carried over, not duplicated");
    const one = rows2[0];
    await call(d2.url, r2.ownerSession, "mutation", `${orders.collection}:update`, { id: one.id, revision: one.revision, values: { poNumber: "PO-77" } });
    assert.equal((await call(d2.url, r2.ownerSession, "query", `${orders.collection}:get`, { id: one.id })).poNumber, "PO-77", "the approved new field works");

    // An owner or admin of the organization can open the application later: AppBoundry issues them a session.
    const opened = (await ada.action(api.generations.openSession, { deploymentId: d2.id })) as any;
    assert.equal(opened.url, d2.url);
    assert.equal((await call(d2.url, opened.token, "query", `${orders.collection}:list`)).length, 14);
    const hist = (await ada.query(api.projects.history, { id: projectId })) as any;
    const types = (hist.events ?? hist).map((e: any) => e.type);
    for (const ty of ["spec.approved", "generation.requested", "deployment.running", "generation.live", "deployment.session"]) assert.ok(types.includes(ty), `history records ${ty}`);
    assert.ok(!JSON.stringify(hist).includes(opened.token) && !JSON.stringify(view2).includes(r2.ownerSession), "session tokens are never stored in SI's records");

    // Independence: SI closes; the application keeps answering.
    await t.close(); closed = true;
    const after = await call(d2.url, r2.ownerSession, "query", "meta:about");
    assert.equal(after.specVersion, v2.version);
    assert.equal((await call(d2.url, r2.ownerSession, "query", `${orders.collection}:list`)).length, 14);
  } finally {
    for (const p of pids) if (alive(p)) stop(p);
    if (!closed) await t.close();
    if (process.env.SI_E2E_KEEP !== "1") rmSync(root, { recursive: true, force: true });
  }
});

test("verification refuses an application that computes differently from the workbook (tampered rounding)", { skip: process.env.SI_E2E === "0", timeout: 300_000 }, async () => {
  const { inspect } = await import("../engine/inspect.ts");
  const { reconstruct } = await import("../engine/reconstruct.ts");
  const { buildSpec } = await import("../engine/spec.ts");
  const { planMigration } = await import("../engine/migrate.ts");
  const { build, deploy, generate, GENERATOR, migrate, verify, writeProject } = await import("../factory/pipeline.ts");
  const { readFileSync: read, writeFileSync } = await import("node:fs");
  const root = mkdtempSync(join(tmpdir(), "si-gate-"));
  let pid = 0;
  try {
    const inv = inspect(new Uint8Array(FIXTURE), "order-tracker.xlsx");
    const rec = reconstruct(inv);
    const { spec, digest } = buildSpec(rec);
    const plan = planMigration(inv, rec, spec);
    const gen = generate(spec, plan, { specVersion: 1, specDigest: digest, generator: GENERATOR });
    const dir = join(root, "source");
    writeProject(gen, dir);
    const calc = join(dir, "feltkit/_calc.ts");
    const src = read(calc, "utf8");
    assert.ok(src.includes('ROUND: (a) => rnd(a, "half"),'));
    writeFileSync(calc, src.replace('ROUND: (a) => rnd(a, "half"),', 'ROUND: (a) => rnd(a, "down"),'));
    const b = build(dir, gen.appName);
    assert.ok(b.ok, b.evidence.map((e) => e.output).join("\n").slice(-2000));
    const dep = await deploy(b.artifact!, join(root, "state"), { owner: "owner" });
    pid = dep.pid;
    await migrate(dep, spec, plan);
    const report = await verify(dep, spec, plan);
    assert.equal(report.ok, false, "a wrong application must not pass");
    assert.ok(report.summary.difference > 0, JSON.stringify(report.summary));
    assert.ok(report.critical.some((c) => /workbook|specification/.test(c)), report.critical.slice(0, 3).join(" | "));
  } finally {
    if (pid && alive(pid)) stop(pid);
    rmSync(root, { recursive: true, force: true });
  }
});
