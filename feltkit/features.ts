/**
 * Features and the roadmap: create, describe, assign, move through idea → planned → building → released.
 * Every change names the revision it started from; a stale one is refused with CONFLICT, so two people editing the
 * same feature never overwrite each other silently.
 */
import { fail, s } from "@feltdb/feltkit";
import { app, comments, decisions, FEATURE_STATUS, features, reactions, viewing } from "./app.js";
import { actorOf, notify, refreshSite, remember, requireFeature, requireProduct } from "./model.js";

const STATUS_LABEL: Record<string, string> = { idea: "Idea", planned: "Planned", building: "Building", released: "Released" };

export const list = app.query({
  access: "product.read",
  args: { status: s.optional(s.enum(FEATURE_STATUS)), search: s.optional(s.string({ maxLength: 100 })) },
  handler: async (ctx, { status, search }) => {
    const found = search?.trim()
      ? await ctx.db.search(features, { text: search.trim(), limit: 100 })
      : await ctx.db.find(features, status ? { status } : {}, { orderBy: [{ field: "updatedAt", direction: "desc" }], limit: 1000 });
    return status ? found.filter((f: any) => f.status === status) : found;
  },
});

/** A feature with its discussion, reactions, decisions and who has it open now. */
export const get = app.query({
  access: "product.read",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const feature = await requireFeature(ctx, id);
    const thread = await ctx.db.find(comments, { featureId: id }, { orderBy: [{ field: "createdAt", direction: "asc" }], limit: 500 });
    const subjects = new Set([id, ...thread.map((c) => c.id)]);
    const all = [];
    for (const subject of subjects) all.push(...(await ctx.db.find(reactions, { subject }, { limit: 500 })));
    const log = await ctx.db.find(decisions, { featureId: id }, { orderBy: [{ field: "decidedAt", direction: "desc" }], limit: 100 });
    const here = await ctx.db.find(viewing, { featureId: id }, { limit: 50 });
    return {
      feature,
      comments: thread,
      reactions: all.map((r) => ({ subject: r.subject, emoji: r.emoji, by: r.by })),
      decisions: log,
      viewers: [...new Map(here.map((v: any) => [v.holder, { id: v.holder, name: v.name }])).values()],
    };
  },
});

export const create = app.mutation({
  access: "product.write",
  args: { title: s.string({ minLength: 1, maxLength: 140 }), description: s.optional(s.string({ maxLength: 8000 })), status: s.optional(s.enum(FEATURE_STATUS)), owner: s.optional(s.string()) },
  returns: s.object({ id: s.string() }),
  handler: async (ctx, { title, description, status, owner }) => {
    await requireProduct(ctx);
    if (owner) await requireMember(ctx, owner);
    const by = actorOf(ctx);
    const now = Date.now();
    const id = await ctx.db.insert(features, { title: title.trim(), description: description?.trim() ?? "", status: status ?? "idea", ...(owner ? { owner } : {}), createdBy: by, createdAt: now, updatedAt: now, updatedBy: by, revision: 1 });
    await remember(ctx, "feature.created", { id, title: title.trim() });
    if (owner) notify(ctx, [owner], { type: "feature.assigned", title: `${by.name ?? "Someone"} assigned you “${title.trim()}”`, data: { featureId: id }, key: `assigned:${id}:1` });
    return { id };
  },
});

/** Change a feature's title, description, status or owner, starting from `revision`. */
export const update = app.mutation({
  access: "product.write",
  args: {
    id: s.string(),
    revision: s.integer(),
    title: s.optional(s.string({ minLength: 1, maxLength: 140 })),
    description: s.optional(s.string({ maxLength: 8000 })),
    status: s.optional(s.enum(FEATURE_STATUS)),
    owner: s.optional(s.nullable(s.string())),
  },
  returns: s.object({ revision: s.integer() }),
  handler: async (ctx, { id, revision, title, description, status, owner }) => {
    const f = await requireFeature(ctx, id);
    if (f.revision !== revision) fail("CONFLICT", `“${f.title}” was changed by ${f.updatedBy.name ?? "someone else"} while you were editing. Look at their change, then try again.`);
    if (owner) await requireMember(ctx, owner);
    const by = actorOf(ctx);
    const next = revision + 1;
    const patch: Record<string, unknown> = { updatedAt: Date.now(), updatedBy: by, revision: next };
    if (title !== undefined) patch.title = title.trim();
    if (description !== undefined) patch.description = description.trim();
    if (status !== undefined) patch.status = status;
    if (owner !== undefined) patch.owner = owner ?? undefined;
    await ctx.db.patch(features, id, patch);
    const name = (patch.title as string | undefined) ?? f.title;
    if (status !== undefined && status !== f.status) {
      await remember(ctx, "feature.status", { id, title: name, from: f.status, to: status });
      notify(ctx, [f.owner, f.createdBy.id], { type: "feature.status", title: `“${name}” moved to ${STATUS_LABEL[status]}`, data: { featureId: id }, key: `status:${id}:${next}` });
    }
    if (owner !== undefined && (owner ?? undefined) !== f.owner) {
      await remember(ctx, "feature.assigned", { id, title: name, owner: owner ?? null });
      if (owner) notify(ctx, [owner], { type: "feature.assigned", title: `${by.name ?? "Someone"} assigned you “${name}”`, data: { featureId: id }, key: `assigned:${id}:${next}` });
    }
    if (title !== undefined || description !== undefined) await remember(ctx, "feature.edited", { id, title: name });
    if (f.public) await refreshSite(ctx);
    return { revision: next };
  },
});

export const remove = app.mutation({
  access: "product.manage",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const f = await requireFeature(ctx, id);
    for (const c of await ctx.db.find(comments, { featureId: id }, { limit: 1000 })) await ctx.db.delete(comments, c.id);
    await ctx.db.delete(features, id);
    await remember(ctx, "feature.removed", { id, title: f.title });
    if (f.public) await refreshSite(ctx);
  },
});

async function requireMember(ctx: any, principalId: string) {
  const members = await ctx.tenancy.members();
  if (!members.some((m: any) => m.principalId === principalId)) fail("INVALID_ARGUMENT", "Assign a feature to a member of this organization.");
}
