/**
 * Uploading a workbook and inspecting it. The file is validated by its bytes (never its name alone), stored once,
 * and never modified. Inspection runs as a durable job: retried if the process stops, run once.
 */
import { fail, s } from "@feltdb/feltkit";
import { inspect as inspectWorkbook, LIMITS, sniff, WorkbookRejected } from "../engine/inspect.ts";
import { reconstruct } from "../engine/reconstruct.ts";
import { sha256 } from "../engine/sha256.ts";
import { analyses, app, evidence, findings, projects, questions, workbooks } from "./app.js";
import { actorOf, ENGINE_VERSION, must, putBlob, refreshSpec, remember, requireProject } from "./_si.js";

const NAME = /\.(xlsx|xlsm|csv|tsv|txt|xls)$/i;

async function accept(ctx: any, projectId: string, fileId: string, name: string) {
  const project = await requireProject(ctx, projectId);
  if (project.workbookId) fail("FAILED_PRECONDITION", "This project already has its workbook. Start a new project for another workbook.");
  const { bytes, file } = await ctx.services.files.read(fileId);
  const format = sniff(bytes, name);
  const now = Date.now();
  const base = { projectId, fileId, name, size: bytes.length, sha256: sha256(bytes), format, uploadedBy: actorOf(ctx), uploadedAt: now };
  const reject = async (code: string, message: string) => {
    const id = await ctx.db.insert(workbooks, { ...base, status: "rejected", rejection: { code, message } });
    await ctx.db.patch(projects, projectId, { workbookId: id, status: "rejected", statusDetail: message, updatedAt: now });
    await remember(ctx, projectId, "workbook.rejected", { name, code, message });
    return { workbookId: id, status: "rejected", message };
  };
  void file;
  if (bytes.length > LIMITS.bytes) return reject("TOO_LARGE", `The file is larger than ${LIMITS.bytes / 1024 / 1024} MB.`);
  if (format === "xls") return reject("UNSUPPORTED_FORMAT", "This is a legacy .xls workbook. Save it as .xlsx and upload that; .xls is not read yet.");
  if (format === "unknown") return reject("UNSUPPORTED_FORMAT", "This is not an XLSX workbook or a CSV file.");
  const id = await ctx.db.insert(workbooks, { ...base, status: "received" });
  await ctx.db.patch(projects, projectId, { workbookId: id, status: "analyzing", statusDetail: "Reading the workbook", updatedAt: now });
  await remember(ctx, projectId, "workbook.uploaded", { name, size: bytes.length, sha256: base.sha256 });
  ctx.afterCommit.jobs.enqueue("workbook.inspect", { workbookId: id });
  return { workbookId: id, status: "received" };
}

/** Upload in one request (the browser sends the bytes as base64). For larger files use uploadLink + register. */
export const upload = app.mutation({
  access: "si.write",
  args: { projectId: s.string(), name: s.string({ minLength: 1, maxLength: 260 }), base64: s.string({ maxLength: 12_000_000 }) },
  handler: async (ctx, { projectId, name, base64 }) => {
    if (!NAME.test(name)) fail("INVALID_ARGUMENT", "Upload an .xlsx or .csv file.");
    await requireProject(ctx, projectId);
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const file = await ctx.services.files.upload({ name, contentType: "application/octet-stream", content: bytes, metadata: { projectId } });
    return accept(ctx, projectId, file.id, name);
  },
});

export const uploadLink = app.mutation({
  access: "si.write",
  args: { projectId: s.string(), name: s.string({ minLength: 1, maxLength: 260 }) },
  handler: async (ctx, { projectId, name }) => {
    if (!NAME.test(name)) fail("INVALID_ARGUMENT", "Upload an .xlsx or .csv file.");
    await requireProject(ctx, projectId);
    return ctx.services.files.uploadLink({ name, contentType: "application/octet-stream", metadata: { projectId }, maxBytes: LIMITS.bytes, expiresInSeconds: 600 });
  },
});

export const register = app.mutation({
  access: "si.write",
  args: { projectId: s.string(), fileId: s.string() },
  handler: async (ctx, { projectId, fileId }) => {
    const file = await ctx.services.files.get(fileId).catch(() => null);
    if (!file || file.owner !== ctx.auth.requirePrincipal().id || file.metadata.projectId !== projectId) fail("FORBIDDEN", "That upload is not yours to use here.");
    return accept(ctx, projectId, fileId, file.name);
  },
});

/** The durable job: inspect, reconstruct, record evidence, findings and questions, and write specification version 1. */
export const inspect = app.mutation({
  access: "si.write",
  visibility: "internal",
  args: { workbookId: s.string() },
  handler: async (ctx, { workbookId }) => runInspection(ctx, workbookId),
});

async function runInspection(ctx: any, workbookId: string) {
  const wb = await ctx.db.get(workbooks, workbookId);
  if (!wb || wb.status !== "received") return { skipped: true };
  const { bytes } = await ctx.services.files.read(wb.fileId);
  if (sha256(bytes) !== wb.sha256) fail("FAILED_PRECONDITION", "The stored workbook no longer matches what was uploaded.");
  let inv;
  try { inv = inspectWorkbook(bytes, wb.name); } catch (e) {
    const code = e instanceof WorkbookRejected ? e.code : "UNREADABLE";
    const message = (e as Error).message;
    await ctx.db.patch(workbooks, workbookId, { status: "rejected", rejection: { code, message } });
    await ctx.db.patch(projects, wb.projectId, { status: "rejected", statusDetail: message, updatedAt: Date.now() });
    await remember(ctx, wb.projectId, "workbook.rejected", { code, message });
    return { rejected: code };
  }
  const rec = reconstruct(inv);
  const inventoryDigest = await putBlob(ctx, wb.projectId, "inventory", inv);
  const reconstructionDigest = await putBlob(ctx, wb.projectId, "reconstruction", rec);
  const analysisId = await ctx.db.insert(analyses, {
    projectId: wb.projectId, workbookId, engine: ENGINE_VERSION, inventoryDigest, reconstructionDigest, purpose: rec.model.purpose,
    stats: { ...rec.stats, formulas: inv.formulas.length, recomputed: inv.recompute.checked, matched: inv.recompute.matched, sheets: inv.sheets.length },
    createdAt: Date.now(),
  });
  for (const e of rec.evidence) await ctx.db.insert(evidence, { projectId: wb.projectId, analysisId, key: e.id, kind: e.kind, ...(e.sheet ? { sheet: e.sheet } : {}), ...(e.range ? { range: e.range.slice(0, 4000) } : {}), detail: e.detail.slice(0, 4000), ...(e.formula ? { formula: e.formula.slice(0, 4000) } : {}), ...(e.values ? { values: e.values } : {}) });
  for (const f of rec.findings) await ctx.db.insert(findings, { projectId: wb.projectId, analysisId, key: f.id, classification: f.classification, category: f.category, title: f.title.slice(0, 400), statement: f.statement.slice(0, 4000), evidence: f.evidence.slice(0, 50), ...(f.confidence ? { confidence: f.confidence } : {}), ...(f.basis ? { basis: f.basis } : {}), source: f.source, ...(f.proposal ? { proposal: f.proposal } : {}) });
  for (const u of rec.unknowns) await ctx.db.insert(questions, { projectId: wb.projectId, analysisId, key: u.id, question: u.question.slice(0, 2000), why: u.why, impact: u.impact, evidence: u.evidence, ...(u.options ? { options: u.options } : {}), ...(u.assumption ? { assumption: u.assumption } : {}), affects: u.affects });
  await ctx.db.patch(workbooks, workbookId, { status: "inspected", inventoryDigest });
  await ctx.db.patch(projects, wb.projectId, { analysisId, status: "ready", statusDetail: "", updatedAt: Date.now() });
  await remember(ctx, wb.projectId, "analysis.completed", { analysisId, ...rec.stats, recomputed: inv.recompute.checked, matched: inv.recompute.matched });
  await refreshSpec(ctx, wb.projectId);
  ctx.afterCommit.notifications.send({ recipient: wb.uploadedBy.id, type: "analysis.ready", title: `${wb.name} is understood`, body: rec.model.purpose }, { as: "application" });
  return { analysisId };
}

/** A short-lived link to download the original workbook, exactly as uploaded. */
export const download = app.query({
  access: "si.read",
  args: { projectId: s.string() },
  handler: async (ctx, { projectId }) => {
    const p = await requireProject(ctx, projectId);
    if (!p.workbookId) fail("NOT_FOUND", "No workbook yet.");
    const wb = must(await ctx.db.get(workbooks, p.workbookId), "Workbook");
    return ctx.services.files.link(wb.fileId, { expiresInSeconds: 300, disposition: "attachment" });
  },
});
