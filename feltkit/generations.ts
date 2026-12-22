/**
 * Generation and deployment. A generation is requested for one approved specification version (and refused for any
 * other); the factory then generates the FeltKit application, builds its AppBoundry artifact, runs its behaviour
 * tests against that artifact, deploys it on the AppBoundry runtime, migrates the workbook and verifies the running
 * application. Nothing is reported live without the runtime's own evidence, and an application that fails
 * verification is stopped and marked rejected.
 *
 * The factory runs in this server process (`run` is an action: it waits on builds and the runtime, outside any
 * transaction) and records every step through mutations, as the person who asked.
 */
import { fail, s } from "@feltdb/feltkit";
import { ref } from "@feltdb/feltkit/client";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { planMigration } from "../engine/migrate.ts";
import type { Reconstruction } from "../engine/model.ts";
import type { ProcessSpec } from "../engine/spec.ts";
import type { Inventory } from "../engine/types.ts";
import { appId } from "../factory/generate.ts";
import { alive, build, call, deploy, generate, GENERATOR, issueSession, migrate, stage, stop, testArtifact, verify, writeProject, type StepEvidence } from "../factory/pipeline.ts";
import { analyses, app, approvals, deployments, generations, isStaleGeneration, projects, specs } from "./app.js";
import { actorOf, getBlob, hostRoot, must, remember, requireProject } from "./_si.js";

const env: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
export const DEPLOY_ROOT = () => resolve(hostRoot());
const HOST = () => env.SI_APPBOUNDRY_HOST ?? "local AppBoundry runtime (this host)";

export const request = app.mutation({
  access: "si.deploy",
  args: { projectId: s.string(), specVersion: s.integer() },
  handler: async (ctx, { projectId, specVersion }) => {
    const p = await requireProject(ctx, projectId);
    const [spec] = await ctx.db.find(specs, { projectId, version: specVersion }, { limit: 1 });
    if (!spec) fail("NOT_FOUND", "No such specification version.");
    const [approval] = await ctx.db.find(approvals, { projectId, specVersion }, { limit: 1 });
    if (!approval || approval.specDigest !== spec.digest) fail("FAILED_PRECONDITION", `Version ${specVersion} is not approved. Approve it before generating.`);
    const now = Date.now();
    const earlier = await ctx.db.find(generations, { projectId }, { orderBy: [{ field: "requestedAt", direction: "desc" }], limit: 50 });
    for (const g of earlier.filter((x: any) => isStaleGeneration(x, now))) {
      await ctx.db.patch(generations, g.id, { status: "failed", error: "Interrupted: no progress for 30 minutes (the service restarted or the run was abandoned). Check the running app's health before trying again.", finishedAt: now, updatedAt: now });
      await remember(ctx, projectId, "generation.interrupted", { generationId: g.id, lastStatus: g.status });
    }
    if (earlier.some((g: any) => !isStaleGeneration(g, now) && !["live", "rejected", "failed"].includes(g.status))) fail("CONFLICT", "A generation is already in progress for this project.");
    const full = await getBlob<ProcessSpec>(ctx, projectId, spec.blobDigest);
    const id = await ctx.db.insert(generations, { projectId, approvalId: approval.id, specVersion, specDigest: spec.digest, appName: appId(full.app.name), status: "queued", steps: [], requestedBy: actorOf(ctx), requestedAt: Date.now(), updatedAt: Date.now() });
    await ctx.db.patch(projects, projectId, { status: "generating", statusDetail: `Generating version ${specVersion}`, updatedAt: Date.now() });
    await remember(ctx, projectId, "generation.requested", { generationId: id, specVersion });
    void p;
    return id;
  },
});

/** What the factory needs, read once: the approved specification, the inventory and the reconstruction. */
export const inputs = app.query({
  access: "si.deploy",
  visibility: "internal",
  args: { generationId: s.string() },
  handler: async (ctx, { generationId }) => {
    const g = await ctx.db.get(generations, generationId);
    if (!g) fail("NOT_FOUND", "No such generation.");
    const p = await requireProject(ctx, g.projectId);
    const [spec] = await ctx.db.find(specs, { projectId: g.projectId, version: g.specVersion }, { limit: 1 });
    const [approval] = await ctx.db.find(approvals, { projectId: g.projectId, specVersion: g.specVersion }, { limit: 1 });
    if (!approval || approval.specDigest !== g.specDigest || spec.digest !== g.specDigest) fail("FAILED_PRECONDITION", "The approved specification does not match this generation.");
    const analysis = must(await ctx.db.get(analyses, p.analysisId), "Analysis");
    const live = p.liveDeploymentId ? await ctx.db.get(deployments, p.liveDeploymentId) : null;
    return {
      generation: g, project: { id: p.id, name: p.name },
      spec: await getBlob(ctx, g.projectId, spec.blobDigest), inventory: await getBlob(ctx, g.projectId, analysis.inventoryDigest), reconstruction: await getBlob(ctx, g.projectId, analysis.reconstructionDigest),
      live: live && live.status === "running" ? { id: live.id, pid: live.pid, appName: live.appName, runtime: live.runtime } : null,
      approvedBy: approval.approvedBy.id,
    };
  },
});

const tail = (e: StepEvidence) => ({ step: e.step, exitCode: e.exitCode, ms: e.ms, at: Date.now(), command: e.command.slice(0, 500), tail: e.output.slice(-3500) });

export const progress = app.mutation({
  access: "si.deploy",
  visibility: "internal",
  args: { generationId: s.string(), status: s.enum(["generating", "building", "testing", "deploying", "verifying", "live", "rejected", "failed"]), steps: s.optional(s.array(s.unknown())), patch: s.optional(s.unknown()), error: s.optional(s.string({ maxLength: 4000 })) },
  handler: async (ctx, { generationId, status, steps, patch, error }) => {
    const g = must(await ctx.db.get(generations, generationId), "Generation");
    const done = ["live", "rejected", "failed"].includes(status);
    await ctx.db.patch(generations, generationId, { status, steps: [...g.steps, ...((steps as any[]) ?? [])].slice(-60), ...((patch as object) ?? {}), ...(error ? { error } : {}), updatedAt: Date.now(), ...(done ? { finishedAt: Date.now() } : {}) });
    if (done) {
      await ctx.db.patch(projects, g.projectId, { status: status === "live" ? "live" : "failed", statusDetail: error ?? "", updatedAt: Date.now() });
      await remember(ctx, g.projectId, `generation.${status}`, { generationId, specVersion: g.specVersion, ...(error ? { error } : {}) });
    }
  },
});

export const recordDeployment = app.mutation({
  access: "si.deploy",
  visibility: "internal",
  args: { generationId: s.string(), deployment: s.unknown(), supersede: s.optional(s.string()) },
  handler: async (ctx, { generationId, deployment, supersede }) => {
    const g = must(await ctx.db.get(generations, generationId), "Generation");
    const d = deployment as any;
    const id = await ctx.db.insert(deployments, { projectId: g.projectId, generationId, appName: g.appName, specVersion: g.specVersion, ...d, startedAt: Date.now() });
    if (supersede) await ctx.db.patch(deployments, supersede, { status: "superseded", stoppedAt: Date.now() });
    if (d.status === "running") await ctx.db.patch(projects, g.projectId, { liveDeploymentId: id, updatedAt: Date.now() });
    await remember(ctx, g.projectId, d.status === "running" ? "deployment.running" : "deployment.rejected", { deploymentId: id, url: d.url, specVersion: g.specVersion, verified: d.verified });
    return id;
  },
});

/** Run the factory for a requested generation. Long-running; returns the outcome with its evidence. */
export const run = app.action({
  access: "si.deploy",
  args: { generationId: s.string() },
  handler: async (ctx, { generationId }) => {
    const input: any = await ctx.runQuery(ref<"query">("generations:inputs"), { generationId });
    const g = input.generation;
    if (g.status !== "queued") fail("FAILED_PRECONDITION", `This generation is ${g.status}.`);
    const spec = input.spec as ProcessSpec;
    const progress = (status: string, steps: StepEvidence[] = [], patch?: object, error?: string) => ctx.runMutation(ref<"mutation">("generations:progress"), { generationId, status, steps: steps.map(tail), ...(patch ? { patch } : {}), ...(error ? { error } : {}) });
    const base = join(DEPLOY_ROOT(), g.projectId);
    const source = join(base, `source-v${g.specVersion}-${generationId}`);
    try {
      await progress("generating");
      const plan = planMigration(input.inventory as Inventory, input.reconstruction as Reconstruction, spec);
      const gen = generate(spec, plan, { specVersion: g.specVersion, specDigest: g.specDigest, generator: GENERATOR });
      writeProject(gen, source);
      await progress("building", [], { sourceDigest: gen.digest, files: gen.files.map((f) => ({ path: f.path, sha256: f.sha256 })), runtimeDigests: gen.runtime });
      const b = build(source, gen.appName);
      if (!b.ok) { await progress("failed", b.evidence, undefined, "The application did not build."); return { status: "failed", reason: "build" }; }
      await progress("testing", b.evidence, { artifact: { manifestSha256: b.manifestSha256, moduleSha256: b.moduleSha256 } });
      const t = testArtifact(source);
      await progress(t.ok ? "deploying" : "rejected", [t.evidence], { tests: { passed: t.passed, failed: t.failed, names: t.tests.map((x) => `${x.ok ? "✔" : "✖"} ${x.name}`) } }, t.ok ? undefined : `${t.failed} behaviour test(s) failed against the artifact; not deployed.`);
      if (!t.ok) return { status: "rejected", reason: "tests" };

      const stateDir = join(base, "state");
      const steps: StepEvidence[] = [];
      let supersede: string | undefined;
      if (input.live && alive(input.live.pid) && existsSync(stateDir)) {
        // A new version of a running application: rehearse it on a copy of the live data first.
        const stagingDir = join(base, `staging-${generationId}`);
        steps.push(...stage(stateDir, stagingDir, b.artifact!));
        if (steps.some((x) => x.exitCode !== 0)) { await progress("failed", steps, undefined, "Could not copy the live data to rehearse the new version."); return { status: "failed", reason: "staging" }; }
        const staging = await deploy(b.artifact!, stagingDir, { owner: input.approvedBy });
        steps.push(...staging.evidence);
        await progress("verifying", steps.splice(0).map((e) => ({ ...e, step: `rehearsal:${e.step}` })));
        const rehearsal = await verify(staging, spec, plan, t);
        stop(staging.pid);
        for (let i = 0; i < 50 && alive(staging.pid); i++) await new Promise((r) => setTimeout(r, 100));
        rmSync(stagingDir, { recursive: true, force: true }); // the rehearsal's copy of the live data
        if (!rehearsal.ok) {
          await ctx.runMutation(ref<"mutation">("generations:recordDeployment"), { generationId, deployment: { status: "rejected", url: staging.url, pid: staging.pid, host: HOST(), environment: "production (rehearsal)", runtime: staging.status, verification: rehearsal, verified: false } });
          await progress("rejected", [], undefined, `The new version failed verification on a copy of the live data: ${rehearsal.critical.slice(0, 5).join(" · ")}. The running version is unchanged.`);
          return { status: "rejected", reason: "verification", critical: rehearsal.critical };
        }
        stop(input.live.pid);
        for (let i = 0; i < 50 && alive(input.live.pid); i++) await new Promise((r) => setTimeout(r, 100));
        supersede = input.live.id;
      }
      await progress("deploying", steps.splice(0));
      const dep = await deploy(b.artifact!, stateDir, { owner: input.approvedBy });
      writeFileSync(join(base, "access.json"), JSON.stringify({ url: dep.url, verifierToken: dep.verifierToken, owner: input.approvedBy }), { mode: 0o600 });
      await progress("verifying", dep.evidence);
      const migration = await migrate(dep, spec, plan);
      const report = await verify(dep, spec, plan, t);
      if (!report.ok) {
        stop(dep.pid);
        await ctx.runMutation(ref<"mutation">("generations:recordDeployment"), { generationId, deployment: { status: "rejected", url: dep.url, pid: dep.pid, host: HOST(), environment: "production", runtime: dep.status, migration, verification: report, verified: false } });
        await progress("rejected", [], undefined, `Verification found critical differences; the application was stopped: ${report.critical.slice(0, 5).join(" · ")}`);
        return { status: "rejected", reason: "verification", critical: report.critical };
      }
      const deploymentId = await ctx.runMutation(ref<"mutation">("generations:recordDeployment"), { generationId, supersede, deployment: { status: "running", url: dep.url, pid: dep.pid, host: HOST(), environment: "production", runtime: dep.status, migration, verification: report, verified: true } });
      await progress("live");
      // The owner's session for their own application: shown once, here, and never stored by Spreadsheet Intelligence.
      return { status: "live", deploymentId, url: dep.url, ownerSession: dep.ownerToken, summary: report.summary };
    } catch (e) {
      const ev = ((e as any).evidence ?? []) as StepEvidence[];
      await progress("failed", ev, undefined, (e as Error).message.slice(0, 3000));
      return { status: "failed", reason: (e as Error).message };
    }
  },
});

/** Ask the running application and the runtime whether it is alive, and record the answer. */
export const check = app.action({
  access: "si.read",
  args: { deploymentId: s.string() },
  handler: async (ctx, { deploymentId }) => {
    const d: any = await ctx.runQuery(ref<"query">("generations:deployment"), { deploymentId });
    const isAlive = alive(d.pid);
    let answered = false, detail = "";
    try {
      const access = JSON.parse(readFileSync(join(DEPLOY_ROOT(), d.projectId, "access.json"), "utf8"));
      const about = await call(d.url, access.verifierToken, "query", "meta:about");
      answered = true; detail = `answered as ${about.title}, specification version ${about.specVersion}`;
    } catch (e) { detail = (e as Error).message; }
    await ctx.runMutation(ref<"mutation">("generations:noteCheck"), { deploymentId, alive: isAlive, answered, detail });
    return { alive: isAlive, answered, detail };
  },
});

export const deployment = app.query({
  access: "si.read",
  args: { deploymentId: s.string() },
  handler: async (ctx, { deploymentId }) => {
    const d = await ctx.db.get(deployments, deploymentId);
    if (!d) fail("NOT_FOUND", "No such deployment.");
    return d;
  },
});

export const noteCheck = app.mutation({
  access: "si.read",
  visibility: "internal",
  args: { deploymentId: s.string(), alive: s.boolean(), answered: s.boolean(), detail: s.string({ maxLength: 2000 }) },
  handler: async (ctx, { deploymentId, alive: a, answered, detail }) => {
    await ctx.db.patch(deployments, deploymentId, { lastCheck: { at: Date.now(), alive: a, answered, detail } });
  },
});

/** Stop a running application (its data stays in its own state directory). */
export const stopDeployment = app.action({
  access: "si.deploy",
  args: { deploymentId: s.string() },
  handler: async (ctx, { deploymentId }) => {
    const d: any = await ctx.runQuery(ref<"query">("generations:deployment"), { deploymentId });
    if (d.status !== "running") fail("FAILED_PRECONDITION", "It is not running.");
    const stopped = stop(d.pid);
    await ctx.runMutation(ref<"mutation">("generations:markStopped"), { deploymentId });
    return { stopped };
  },
});

export const markStopped = app.mutation({
  access: "si.deploy",
  visibility: "internal",
  args: { deploymentId: s.string() },
  handler: async (ctx, { deploymentId }) => {
    const d = must(await ctx.db.get(deployments, deploymentId), "Deployment");
    await ctx.db.patch(deployments, deploymentId, { status: "stopped", stoppedAt: Date.now() });
    const p = await ctx.db.get(projects, d.projectId);
    if (p?.liveDeploymentId === deploymentId) await ctx.db.patch(projects, d.projectId, { liveDeploymentId: undefined, status: "approved", updatedAt: Date.now() });
    await remember(ctx, d.projectId, "deployment.stopped", { deploymentId });
  },
});

export const list = app.query({
  access: "si.read",
  args: { projectId: s.string() },
  handler: async (ctx, { projectId }) => {
    await requireProject(ctx, projectId);
    return { generations: await ctx.db.find(generations, { projectId }, { orderBy: [{ field: "requestedAt", direction: "desc" }], limit: 50 }), deployments: await ctx.db.find(deployments, { projectId }, { orderBy: [{ field: "startedAt", direction: "desc" }], limit: 50 }) };
  },
});

/** The generated application's source, file by file: the customer's to keep, change and run anywhere. */
export const source = app.query({
  access: "si.read",
  args: { generationId: s.string(), path: s.optional(s.string()) },
  handler: async (ctx, { generationId, path }) => {
    const g = await ctx.db.get(generations, generationId);
    if (!g) fail("NOT_FOUND", "No such generation.");
    const dir = join(DEPLOY_ROOT(), g.projectId, `source-v${g.specVersion}-${generationId}`);
    if (!path) return g.files ?? [];
    const f = (g.files ?? []).find((x: any) => x.path === path);
    if (!f) fail("NOT_FOUND", "No such file in this generation.");
    return { path, sha256: f.sha256, content: readFileSync(join(dir, path), "utf8") };
  },
});

/**
 * A session for the caller in their organization's running application, as its owner (SI's owners and admins hold
 * si.deploy). The application's own AppBoundry admin issues it; the token goes to the caller and is not stored here.
 */
export const openSession = app.action({
  access: "si.deploy",
  args: { deploymentId: s.string() },
  handler: async (ctx, { deploymentId }) => {
    const d: any = await ctx.runQuery(ref<"query">("generations:deployment"), { deploymentId });
    if (d.status !== "running") fail("FAILED_PRECONDITION", "This version is not running.");
    const me = ctx.auth.requirePrincipal();
    if (me.type !== "user") fail("FORBIDDEN", "Only a person can open the application.");
    const { token } = issueSession(join(DEPLOY_ROOT(), d.projectId, "state"), me.id, "owner");
    await ctx.runMutation(ref<"mutation">("generations:noteSession"), { deploymentId });
    return { url: d.url, token };
  },
});

export const noteSession = app.mutation({
  access: "si.deploy",
  visibility: "internal",
  args: { deploymentId: s.string() },
  handler: async (ctx, { deploymentId }) => {
    const d = must(await ctx.db.get(deployments, deploymentId), "Deployment");
    await remember(ctx, d.projectId, "deployment.session", { deploymentId });
  },
});
