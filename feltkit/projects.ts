/** Projects: create, list, read, delete (with everything Spreadsheet Intelligence holds for it), and fork. */
import { fail, s } from "@feltdb/feltkit";
import { ref } from "@feltdb/feltkit/client";
import { existsSync, rmSync } from "node:fs";
import { resolve, sep } from "node:path";
import { analyses, app, approvals, blobs, changeProposals, changes, deployments, evidence, findings, generations, projects, questions, specs, trail, workbooks, wordings } from "./app.js";
import { actorOf, hostRoot, latestSpec, must, refreshSpec, remember, requireProject } from "./_si.js";

export const create = app.mutation({
  access: "si.write",
  args: { name: s.string({ minLength: 1, maxLength: 120 }) },
  handler: async (ctx, { name }) => {
    const now = Date.now();
    const id = await ctx.db.insert(projects, { name: name.trim(), status: "new", createdBy: actorOf(ctx), createdAt: now, updatedAt: now });
    await remember(ctx, id, "project.created", { name });
    return id;
  },
});

export const list = app.query({
  access: "si.read",
  handler: (ctx) => ctx.db.find(projects, {}, { orderBy: [{ field: "updatedAt", direction: "desc" }], limit: 200 }),
});

export const get = app.query({
  access: "si.read",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const project = await requireProject(ctx, id);
    const workbook = project.workbookId ? await ctx.db.get(workbooks, project.workbookId) : null;
    const analysis = project.analysisId ? await ctx.db.get(analyses, project.analysisId) : null;
    const spec = await latestSpec(ctx, id);
    const approval = spec ? (await ctx.db.find(approvals, { projectId: id, specVersion: spec.version }, { limit: 1 }))[0] ?? null : null;
    const gens = await ctx.db.find(generations, { projectId: id }, { orderBy: [{ field: "requestedAt", direction: "desc" }], limit: 20 });
    const deps = await ctx.db.find(deployments, { projectId: id }, { orderBy: [{ field: "startedAt", direction: "desc" }], limit: 20 });
    return { project, workbook, analysis, spec, approval, generations: gens, deployments: deps };
  },
});

export const history = app.query({
  access: "si.read",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    await requireProject(ctx, id);
    return trail.history(ctx, "project", id, { limit: 500 });
  },
});

/**
 * Delete what Spreadsheet Intelligence holds for a project: the uploaded workbook's bytes, its analysis, findings,
 * evidence, questions, specifications, approvals and generation records. A deployed application is the customer's own
 * and keeps running; stop it first if it should not. The history entry of the deletion remains.
 */
export const remove = app.mutation({
  access: "si.delete",
  args: { id: s.string(), confirm: s.string() },
  handler: async (ctx, { id, confirm }) => {
    const project = await requireProject(ctx, id);
    if (confirm !== project.name) fail("INVALID_ARGUMENT", "Type the project's name to confirm.");
    const running = await ctx.db.find(deployments, { projectId: id, status: "running" }, { limit: 1 });
    if (running.length) fail("FAILED_PRECONDITION", "Stop the project's running application first; it is not deleted with the project.");
    let removed = 0;
    for (const coll of [workbooks, blobs, analyses, evidence, findings, questions, specs, approvals, generations, deployments, changes, changeProposals, wordings]) {
      for (;;) {
        const rows = await ctx.db.find(coll, { projectId: id }, { limit: 200 });
        if (!rows.length) break;
        for (const r of rows) {
          if (coll === workbooks) await ctx.services.files.remove((r as { fileId: string }).fileId).catch(() => undefined);
          await ctx.db.delete(coll, r.id);
          removed++;
        }
      }
    }
    await ctx.db.delete(projects, id);
    await remember(ctx, id, "project.deleted", { name: project.name, records: removed });
    return { removed };
  },
});

/**
 * Fork: a new, independent project from this one's approved specification. It carries the workbook (a copy of its
 * bytes), the analysis and every decision, and records its lineage; from here on the two evolve separately and each
 * generates and deploys its own application.
 */
export const fork = app.mutation({
  access: "si.write",
  args: { id: s.string(), name: s.string({ minLength: 1, maxLength: 120 }) },
  handler: async (ctx, { id, name }) => {
    const src = await requireProject(ctx, id);
    if (!src.approvedSpec || !src.analysisId || !src.workbookId) fail("FAILED_PRECONDITION", "Only a project with an approved specification can be forked.");
    const [approved] = await ctx.db.find(specs, { projectId: id, version: src.approvedSpec }, { limit: 1 });
    const now = Date.now();
    const me = actorOf(ctx);
    const pid = await ctx.db.insert(projects, { name: name.trim(), status: "analyzing", forkedFrom: { projectId: id, name: src.name, specVersion: approved.version, digest: approved.digest }, createdBy: me, createdAt: now, updatedAt: now });
    const wb = must(await ctx.db.get(workbooks, src.workbookId), "Workbook");
    const bytes = await ctx.services.files.read(wb.fileId);
    const file = await ctx.services.files.upload({ name: wb.name, contentType: "application/octet-stream", content: bytes.bytes, metadata: { projectId: pid } });
    const { id: _w, __version: _wv, ...wbFields } = wb;
    const workbookId = await ctx.db.insert(workbooks, { ...wbFields, projectId: pid, fileId: file.id });
    for (const b of await ctx.db.find(blobs, { projectId: id }, { limit: 2000 })) { const { id: _i, __version: _v, ...rest } = b; await ctx.db.insert(blobs, { ...rest, projectId: pid }); }
    const an = must(await ctx.db.get(analyses, src.analysisId), "Analysis");
    const { id: _a, __version: _av, ...anFields } = an;
    const analysisId = await ctx.db.insert(analyses, { ...anFields, projectId: pid, workbookId });
    for (const coll of [evidence, findings, questions, wordings]) {
      for (const r of await ctx.db.find(coll, { analysisId: src.analysisId }, { limit: 5000 })) { const { id: _i, __version: _v, ...rest } = r; await ctx.db.insert(coll, { ...rest, projectId: pid, analysisId }); }
    }
    for (const c of await ctx.db.find(changes, { projectId: id }, { limit: 500 })) if (c.specVersion <= approved.version) { const { id: _i, __version: _v, ...rest } = c; await ctx.db.insert(changes, { ...rest, projectId: pid }); }
    await ctx.db.patch(projects, pid, { workbookId, analysisId, status: "ready", updatedAt: Date.now() });
    await remember(ctx, pid, "project.forked", { from: id, fromName: src.name, specVersion: approved.version, digest: approved.digest });
    await remember(ctx, id, "project.fork-created", { fork: pid, name });
    await refreshSpec(ctx, pid);
    return pid;
  },
});

/**
 * Delete a project and everything Spreadsheet Intelligence holds for it, including its files on this host (generated
 * sources, which carry the migrated records, and a stopped application's state). Refused while it runs.
 */
export const destroy = app.action({
  access: "si.delete",
  args: { id: s.string(), confirm: s.string() },
  handler: async (ctx, { id, confirm }) => {
    await ctx.runMutation(ref<"mutation">("projects:remove"), { id, confirm });
    const root = resolve(hostRoot());
    const dir = resolve(root, id);
    if (!dir.startsWith(root + sep) || !/^[A-Za-z0-9_-]+$/.test(id)) fail("INVALID_ARGUMENT", "Bad project id.");
    const had = existsSync(dir);
    rmSync(dir, { recursive: true, force: true });
    return { removed: true, hostFiles: had };
  },
});
