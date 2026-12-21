/**
 * Shared rules for Spreadsheet Intelligence's functions (not functions themselves): who is acting, projects and
 * their history, content-addressed documents, and building the next specification version from durable decisions.
 */
import { fail } from "@feltdb/feltkit";
import { buildSpec, materialDiff, type ChangeOp, type Decisions, type ProcessSpec } from "../engine/spec.ts";
import type { Reconstruction } from "../engine/model.ts";
import { sha256 } from "../engine/sha256.ts";
import { analyses, blobs, changes, findings, projects, questions, specs, trail } from "./app.js";

export type Actor = { id: string; type: string; name?: string };
export const ENGINE_VERSION = "si-engine/1";

export function actorOf(ctx: any): Actor {
  const p = ctx.auth.requirePrincipal();
  return { id: p.id, type: p.type === "user" ? "person" : p.type, ...(p.displayName ? { name: p.displayName } : {}) };
}

export async function requireProject(ctx: any, id: string) {
  const p = await ctx.db.get(projects, id);
  if (!p) fail("NOT_FOUND", "No such project.");
  return p;
}

export async function remember(ctx: any, projectId: string, type: string, data: Record<string, unknown> = {}) {
  await trail.record(ctx, { subject: "project", id: projectId, type, data });
}

const PART = 250_000;

/** Store a JSON document once, by digest. Returns the digest. */
export async function putBlob(ctx: any, projectId: string, kind: string, value: unknown): Promise<string> {
  const text = JSON.stringify(value);
  const digest = sha256(text);
  const existing = await ctx.db.find(blobs, { digest, projectId }, { limit: 1 });
  if (existing.length) return digest;
  const parts = Math.max(1, Math.ceil(text.length / PART));
  for (let i = 0; i < parts; i++) await ctx.db.insert(blobs, { projectId, kind, digest, part: i, parts, data: text.slice(i * PART, (i + 1) * PART) });
  return digest;
}

export async function getBlob<T = any>(ctx: any, projectId: string, digest: string): Promise<T> {
  const rows = await ctx.db.find(blobs, { digest, projectId }, { limit: 1000 });
  if (!rows.length) fail("NOT_FOUND", `Document ${digest.slice(0, 12)} is missing.`);
  rows.sort((a: any, b: any) => a.part - b.part);
  if (rows.length !== rows[0].parts) fail("FAILED_PRECONDITION", "A stored document is incomplete.");
  const text = rows.map((r: any) => r.data).join("");
  if (sha256(text) !== digest) fail("FAILED_PRECONDITION", "A stored document does not match its digest.");
  return JSON.parse(text);
}

export async function latestSpec(ctx: any, projectId: string) {
  const [s] = await ctx.db.find(specs, { projectId }, { orderBy: [{ field: "version", direction: "desc" }], limit: 1 });
  return s ?? null;
}

/** The customer's decisions so far, read from the records that hold them. */
export async function decisionsOf(ctx: any, project: any): Promise<Decisions> {
  const fs = await ctx.db.find(findings, { analysisId: project.analysisId }, { limit: 2000 });
  const qs = await ctx.db.find(questions, { analysisId: project.analysisId }, { limit: 1000 });
  const cs = await ctx.db.find(changes, { projectId: project._id ?? project.id }, { orderBy: [{ field: "requestedAt", direction: "asc" }], limit: 500 });
  const proposals: Record<string, boolean> = {};
  for (const f of fs) if (f.proposal && f.decision) proposals[f.proposal.key] = f.decision.accepted;
  const answers: Record<string, { choice?: string; text?: string }> = {};
  for (const q of qs) if (q.answer) answers[q.key] = { ...(q.answer.choice ? { choice: q.answer.choice } : {}), ...(q.answer.text ? { text: q.answer.text } : {}) };
  return {
    proposals, answers,
    changes: cs.flatMap((c: any) => c.ops as ChangeOp[]),
    title: project.name,
    ...(project.forkedFrom ? { lineage: { forkedFrom: { project: project.forkedFrom.projectId, specVersion: project.forkedFrom.specVersion, digest: project.forkedFrom.digest } } } : {}),
  };
}

/**
 * Write the next specification version if the decisions changed it. Returns the latest version either way.
 * A version is never rewritten: a material change makes a new draft, which needs its own approval.
 */
export async function refreshSpec(ctx: any, projectId: string): Promise<{ version: number; digest: string; created: boolean; blocking: string[] }> {
  const project = await requireProject(ctx, projectId);
  if (!project.analysisId) fail("FAILED_PRECONDITION", "This project has no analysis yet.");
  const analysis = await ctx.db.get(analyses, project.analysisId);
  const rec = await getBlob<Reconstruction>(ctx, projectId, analysis.reconstructionDigest);
  const { spec, digest, blocking } = buildSpec(rec, await decisionsOf(ctx, { ...project, _id: projectId }));
  const last = await latestSpec(ctx, projectId);
  if (last && last.digest === digest) return { version: last.version, digest, created: false, blocking: last.blocking };
  const previous: ProcessSpec | null = last ? await getBlob(ctx, projectId, last.blobDigest) : null;
  const blobDigest = await putBlob(ctx, projectId, "spec", spec);
  const version = (last?.version ?? 0) + 1;
  await ctx.db.insert(specs, { projectId, version, digest, blobDigest, title: spec.app.title, status: "draft", blocking, material: previous ? materialDiff(previous, spec) : [], changeRequests: spec.changeRequests, createdBy: actorOf(ctx), createdAt: Date.now() });
  for (const old of await ctx.db.find(specs, { projectId, status: "draft" }, { limit: 100 })) if (old.version < version) await ctx.db.patch(specs, old.id, { status: "superseded" });
  const status = project.status === "new" || project.status === "analyzing" || project.status === "rejected" ? project.status : project.status === "live" || project.status === "failed" || project.status === "approved" ? project.status : "ready";
  await ctx.db.patch(projects, projectId, { latestSpec: version, status, updatedAt: Date.now() });
  await remember(ctx, projectId, "spec.version", { version, digest, material: previous ? materialDiff(previous, spec) : [] });
  return { version, digest, created: true, blocking };
}

/** A record that must exist: NOT_FOUND otherwise. */
export function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) fail("NOT_FOUND", `${what} not found.`);
  return value as T;
}

const env: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
/** Where this host keeps generated sources, artifacts and the generated applications' own state. */
export const hostRoot = () => env.SI_DEPLOY_ROOT ?? ".feltkit/si-apps";
