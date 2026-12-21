/**
 * What the product agent can do. The agent itself is declared in app.ts (`eve.assistant`) and lives in `agent/`.
 *
 * It reaches the product only through the capabilities below (the same authorization as every caller: its role in the
 * organization, intersected with the work grant of the person working with it). It reads, comments, and proposes
 * features; a proposal waits for a person to approve that exact call.
 */
import { fail, s } from "@feltdb/feltkit";
import { app, comments, customers, feedback, features, products } from "./app.js";
import { actorOf, notify, remember, requireFeature } from "./model.js";

const brief = s.object({ id: s.string(), title: s.string(), status: s.string(), public: s.boolean() });

export const overview = app.query({
  access: "product.read",
  args: {},
  returns: s.object({ name: s.string(), tagline: s.string(), features: s.array(brief), customers: s.integer() }),
  capability: { name: "product.overview", description: "The product: its name, its features with their stage (idea, planned, building, released) and whether each is public, and how many customers it has." },
  handler: async (ctx) => {
    const [product] = await ctx.db.find(products, {}, { limit: 1 });
    if (!product) fail("FAILED_PRECONDITION", "This organization has no product yet.");
    const all = await ctx.db.find(features, {}, { orderBy: [{ field: "updatedAt", direction: "desc" }], limit: 500 });
    const tenantId = app.tenant(ctx)!.id;
    return { name: product.name, tagline: product.tagline, features: all.map((f) => ({ id: f.id, title: f.title, status: f.status, public: Boolean(f.public) })), customers: await ctx.db.count(customers, { tenantId }) };
  },
});

export const requests = app.query({
  access: "product.read",
  args: { status: s.optional(s.enum(["new", "reviewed", "planned", "declined", "shipped"])) },
  returns: s.array(s.object({ id: s.string(), title: s.string(), body: s.string(), status: s.string(), featureId: s.optional(s.string()) })),
  capability: { name: "product.requests.list", description: "Requests customers sent (title, details, status, the feature it is linked to). Customers' names are not included." },
  handler: async (ctx, { status }) => {
    const tenantId = app.tenant(ctx)!.id;
    const all = await ctx.db.find(feedback, { tenantId, ...(status ? { status } : {}) }, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 200 });
    return all.map((f) => ({ id: f.id, title: f.title, body: f.body.slice(0, 1000), status: f.status, ...(f.featureId ? { featureId: f.featureId } : {}) }));
  },
});

export const discussion = app.query({
  access: "product.read",
  args: { featureId: s.string() },
  returns: s.object({ title: s.string(), description: s.string(), status: s.string(), comments: s.array(s.object({ by: s.string(), body: s.string() })) }),
  capability: { name: "product.discussion.read", description: "A feature's description and its team discussion, oldest first." },
  handler: async (ctx, { featureId }) => {
    const f = await requireFeature(ctx, featureId);
    const thread = await ctx.db.find(comments, { featureId }, { orderBy: [{ field: "createdAt", direction: "asc" }], limit: 200 });
    return { title: f.title, description: f.description, status: f.status, comments: thread.map((c) => ({ by: c.author.name ?? c.author.id, body: c.body.slice(0, 2000) })) };
  },
});

export const comment = app.mutation({
  access: "product.discuss",
  args: { featureId: s.string(), body: s.string({ minLength: 1, maxLength: 4000 }) },
  returns: s.object({ id: s.string() }),
  capability: { name: "product.discussion.comment", description: "Post a comment on a feature (a summary, a question, a recommendation). The team sees it as yours." },
  handler: async (ctx, { featureId, body }) => {
    const f = await requireFeature(ctx, featureId);
    const id = await ctx.db.insert(comments, { featureId, body: body.trim(), author: actorOf(ctx), createdAt: Date.now() });
    await remember(ctx, "feature.comment", { id: featureId, title: f.title, commentId: id });
    notify(ctx, [f.owner, f.createdBy.id], { type: "feature.comment", title: `The product agent commented on “${f.title}”`, body: body.trim().slice(0, 200), data: { featureId, commentId: id }, key: `comment:${id}` });
    return { id };
  },
});

export const propose = app.mutation({
  access: "product.propose",
  args: { title: s.string({ minLength: 1, maxLength: 140 }), description: s.string({ maxLength: 4000 }), requestIds: s.optional(s.array(s.string(), { maxItems: 50 })) },
  returns: s.object({ id: s.string() }),
  approval: "required",
  capability: { name: "product.features.propose", description: "Add a feature to the roadmap as an idea, linking the customer requests it answers. A person approves this exact proposal before it happens." },
  handler: async (ctx, { title, description, requestIds }) => {
    const tenantId = app.tenant(ctx)!.id;
    const by = actorOf(ctx);
    const now = Date.now();
    const id = await ctx.db.insert(features, { title: title.trim(), description: description.trim(), status: "idea", createdBy: by, createdAt: now, updatedAt: now, updatedBy: by, revision: 1 });
    for (const requestId of requestIds ?? []) {
      const r = await ctx.db.get(feedback, requestId);
      if (!r || r.tenantId !== tenantId) fail("NOT_FOUND", `No request ${requestId}.`);
      await ctx.db.patch(feedback, requestId, { featureId: id, status: r.status === "new" ? "reviewed" : r.status, updatedAt: now });
    }
    await remember(ctx, "feature.created", { id, title: title.trim(), proposedBy: "agent", requests: (requestIds ?? []).length });
    return { id };
  },
});
