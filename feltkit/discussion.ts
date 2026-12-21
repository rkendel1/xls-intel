/**
 * Talking about a feature: comments, reactions, decisions, and being there (presence).
 */
import { fail, s } from "@feltdb/feltkit";
import { app, comments, decisions, REACTIONS, reactions, viewing } from "./app.js";
import { actorOf, notify, remember, requireFeature } from "./model.js";

export const comment = app.mutation({
  access: "product.discuss",
  args: { featureId: s.string(), body: s.string({ minLength: 1, maxLength: 4000 }) },
  returns: s.object({ id: s.string() }),
  handler: async (ctx, { featureId, body }) => {
    const f = await requireFeature(ctx, featureId);
    const by = actorOf(ctx);
    const id = await ctx.db.insert(comments, { featureId, body: body.trim(), author: by, createdAt: Date.now() });
    await remember(ctx, "feature.comment", { id: featureId, title: f.title, commentId: id });
    const earlier = await ctx.db.find(comments, { featureId }, { limit: 500 });
    notify(ctx, [f.owner, f.createdBy.id, ...earlier.map((c) => c.author.id)], {
      type: "feature.comment",
      title: `${by.name ?? "Someone"} commented on “${f.title}”`,
      body: body.trim().slice(0, 200),
      data: { featureId, commentId: id },
      key: `comment:${id}`,
    });
    return { id };
  },
});

/** Its author changes their own comment; nobody else can. */
export const editComment = app.mutation({
  access: "product.discuss",
  args: { id: s.string(), body: s.string({ minLength: 1, maxLength: 4000 }) },
  handler: async (ctx, { id, body }) => {
    const c = await ctx.db.get(comments, id);
    if (!c) fail("NOT_FOUND", "No such comment.");
    if (c.author.id !== ctx.auth.requirePrincipal().id) fail("FORBIDDEN", "Only its author can edit a comment.");
    await ctx.db.patch(comments, id, { body: body.trim(), editedAt: Date.now() });
  },
});

/** Its author, or someone who manages the product, deletes a comment. */
export const deleteComment = app.mutation({
  access: "product.discuss",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const c = await ctx.db.get(comments, id);
    if (!c) fail("NOT_FOUND", "No such comment.");
    if (c.author.id !== ctx.auth.requirePrincipal().id && !ctx.auth.has("product.manage")) fail("FORBIDDEN", "Only its author or an admin can delete a comment.");
    await ctx.db.delete(comments, id);
    await remember(ctx, "feature.comment-deleted", { id: c.featureId, commentId: id });
  },
});

/** Add the caller's reaction to a feature or comment, or take it back if it is there. */
export const react = app.mutation({
  access: "product.discuss",
  args: { subject: s.string(), emoji: s.enum(REACTIONS) },
  returns: s.object({ on: s.boolean() }),
  handler: async (ctx, { subject, emoji }) => {
    if (!(await ctx.db.get(comments, subject)) && !(await requireFeature(ctx, subject))) fail("NOT_FOUND", "Nothing to react to.");
    const by = ctx.auth.requirePrincipal().id;
    const [mine] = await ctx.db.find(reactions, { subject, emoji, by }, { limit: 1 });
    if (mine) {
      await ctx.db.delete(reactions, mine.id);
      return { on: false };
    }
    await ctx.db.insert(reactions, { subject, emoji, by, at: Date.now() });
    return { on: true };
  },
});

/** Record what was decided about a feature, and why. A later decision supersedes the earlier; both stay. */
export const decide = app.mutation({
  access: "product.decide",
  args: { featureId: s.string(), decision: s.string({ minLength: 1, maxLength: 2000 }), rationale: s.optional(s.string({ maxLength: 4000 })) },
  returns: s.object({ id: s.string() }),
  handler: async (ctx, { featureId, decision, rationale }) => {
    const f = await requireFeature(ctx, featureId);
    const by = actorOf(ctx);
    const [latest] = await ctx.db.find(decisions, { featureId }, { orderBy: [{ field: "decidedAt", direction: "desc" }], limit: 1 });
    const id = await ctx.db.insert(decisions, { featureId, decision: decision.trim(), rationale: rationale?.trim() ?? "", decidedBy: by, decidedAt: Date.now(), ...(latest ? { supersedes: latest.id } : {}) });
    await remember(ctx, "feature.decision", { id: featureId, title: f.title, decisionId: id, decision: decision.trim() });
    const discussed = await ctx.db.find(comments, { featureId }, { limit: 500 });
    notify(ctx, [f.owner, f.createdBy.id, ...discussed.map((c) => c.author.id)], { type: "feature.decision", title: `Decision on “${f.title}”: ${decision.trim().slice(0, 120)}`, data: { featureId, decisionId: id }, key: `decision:${id}` });
    return { id };
  },
});

/** I have this feature open: hold (or renew) a lease that ends on its own about 30 s after the page closes. */
export const here = app.mutation({
  access: "product.read",
  args: { featureId: s.string() },
  returns: s.object({ id: s.string() }),
  handler: async (ctx, { featureId }) => {
    await requireFeature(ctx, featureId);
    const p = ctx.auth.requirePrincipal();
    const { id } = await ctx.presence.join(viewing, { featureId, name: p.displayName ?? p.id }, { key: "viewing" });
    return { id };
  },
});

export const away = app.mutation({
  access: "product.read",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    await ctx.presence.end(viewing, id).catch(() => undefined);
  },
});
