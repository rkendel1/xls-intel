/** Specifications: every version, the current one, and change requests (which make new versions). */
import { fail, s } from "@feltdb/feltkit";
import { applyChange, type ChangeOp, type ProcessSpec } from "../engine/spec.ts";
import { app, approvals, changes, specs } from "./app.js";
import { actorOf, getBlob, latestSpec, refreshSpec, remember, requireProject } from "./_si.js";

export const versions = app.query({
  access: "si.read",
  args: { projectId: s.string() },
  handler: async (ctx, { projectId }) => {
    await requireProject(ctx, projectId);
    return ctx.db.find(specs, { projectId }, { orderBy: [{ field: "version", direction: "desc" }], limit: 200 });
  },
});

/** One version's full specification (the latest when no version is given), with its approval if any. */
export const get = app.query({
  access: "si.read",
  args: { projectId: s.string(), version: s.optional(s.integer()) },
  handler: async (ctx, { projectId, version }) => {
    await requireProject(ctx, projectId);
    const rec = version ? (await ctx.db.find(specs, { projectId, version }, { limit: 1 }))[0] : await latestSpec(ctx, projectId);
    if (!rec) return null;
    const spec = await getBlob<ProcessSpec>(ctx, projectId, rec.blobDigest);
    const [approval] = await ctx.db.find(approvals, { projectId, specVersion: rec.version }, { limit: 1 });
    return { record: rec, spec, approval: approval ?? null };
  },
});

export const refresh = app.mutation({
  access: "si.write",
  args: { projectId: s.string() },
  handler: (ctx, { projectId }) => refreshSpec(ctx, projectId),
});

const newField = s.object({ name: s.string({ maxLength: 40 }), label: s.string({ maxLength: 80 }), type: s.enum(["string", "number", "integer", "currency", "percent", "date", "boolean", "enum"]), enum: s.optional(s.array(s.string({ maxLength: 60 }), { maxItems: 30 })), required: s.optional(s.boolean()) });
const op = s.union([
  s.object({ op: s.literal("addField"), entity: s.string(), field: s.object({ name: s.string({ maxLength: 40 }), label: s.string({ maxLength: 80 }), type: s.enum(["string", "number", "integer", "currency", "percent", "date", "boolean", "enum"]), enum: s.optional(s.array(s.string({ maxLength: 60 }), { maxItems: 50 })), required: s.optional(s.boolean()) }) }),
  s.object({ op: s.literal("setParameter"), name: s.string(), value: s.union([s.number(), s.string({ maxLength: 500 })]) }),
  s.object({ op: s.literal("addState"), entity: s.string(), state: s.string({ minLength: 1, maxLength: 60 }), after: s.optional(s.string()) }),
  s.object({ op: s.literal("renameApp"), title: s.string({ minLength: 1, maxLength: 120 }) }),
  s.object({ op: s.literal("addEntity"), entity: s.object({ name: s.string({ maxLength: 40 }), label: s.string({ maxLength: 80 }), partOf: s.optional(s.string({ maxLength: 40 })), fields: s.array(newField, { minItems: 1, maxItems: 40 }) }) }),
  s.object({ op: s.literal("addTotal"), entity: s.string({ maxLength: 40 }), field: s.object({ name: s.string({ maxLength: 40 }), label: s.string({ maxLength: 80 }) }), fn: s.enum(["sum", "count"]), of: s.object({ entity: s.string({ maxLength: 40 }), field: s.optional(s.string({ maxLength: 40 })) }), where: s.optional(s.object({ field: s.string({ maxLength: 40 }), equals: s.string({ maxLength: 60 }) })) }),
  s.object({ op: s.literal("addWorkflow"), entity: s.string({ maxLength: 40 }), field: s.object({ name: s.string({ maxLength: 40 }), label: s.string({ maxLength: 80 }) }), states: s.array(s.string({ minLength: 1, maxLength: 60 }), { minItems: 2, maxItems: 10 }) }),
]);

/**
 * Request a change to the application: explicit operations on its specification. They are checked against the
 * current specification first; the result is a new draft version that needs approval before it is generated.
 */
export const requestChange = app.mutation({
  access: "si.write",
  args: { projectId: s.string(), ops: s.array(op, { minItems: 1, maxItems: 20 }), note: s.string({ maxLength: 2000 }) },
  handler: (ctx, { projectId, ops, note }) => recordChange(ctx, projectId, ops as ChangeOp[], note),
});

/** Check operations against the latest specification, record them, and write the next draft version. */
export async function recordChange(ctx: any, projectId: string, ops: ChangeOp[], note: string) {
  await requireProject(ctx, projectId);
  const cur = await latestSpec(ctx, projectId);
  if (!cur) fail("FAILED_PRECONDITION", "There is no specification to change yet.");
  const trial: ProcessSpec = structuredClone(await getBlob<ProcessSpec>(ctx, projectId, cur.blobDigest));
  for (const o of ops) { try { applyChange(trial, structuredClone(o)); } catch (e) { fail("INVALID_ARGUMENT", (e as Error).message); } }
  await ctx.db.insert(changes, { projectId, ops, note, specVersion: cur.version + 1, requestedBy: actorOf(ctx), requestedAt: Date.now() });
  await remember(ctx, projectId, "change.requested", { ops, note });
  return refreshSpec(ctx, projectId);
}
