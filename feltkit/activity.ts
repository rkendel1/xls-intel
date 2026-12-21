/**
 * The activity feed and the caller's notifications. The feed is the product's history (app.auditTrail), read newest
 * first: there is no second store of "what happened".
 */
import { s } from "@feltdb/feltkit";
import { app, customers, feedback, products, trail } from "./app.js";

export const feed = app.query({
  access: "product.read",
  args: { limit: s.optional(s.integer({ minimum: 1, maximum: 200 })) },
  handler: async (ctx, { limit }) => {
    const [product] = await ctx.db.find(products, {}, { limit: 1 });
    if (!product) return [];
    const entries = (await trail.history(ctx, "product", product.id, { limit: limit ?? 60 })) as Array<{ type: string; actor: string; actorType: string; at: string | number; seq: number; data?: Record<string, unknown> }>;
    const own = entries.map((e) => ({ id: String(e.seq), type: e.type, at: typeof e.at === "number" ? e.at : Date.parse(e.at), actor: e.actor, data: e.data ?? {} }));
    // What customers did is in their own records (they are not in the organization, so they write no history here).
    const tenantId = app.tenant(ctx)!.id;
    const joined = (await ctx.db.find(customers, { tenantId }, { orderBy: [{ field: "joinedAt", direction: "desc" }], limit: limit ?? 60 })).map((c) => ({ id: `c${c.id}`, type: "customer.joined", at: c.joinedAt, actor: c.accountId, data: { name: c.name } }));
    const asked = (await ctx.db.find(feedback, { tenantId }, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: limit ?? 60 })).map((f) => ({ id: `f${f.id}`, type: "feedback.new", at: f.createdAt, actor: f.accountId, data: { name: f.customerName, title: f.title, ...(f.featureId ? { id: f.featureId } : {}) } }));
    return [...own, ...joined, ...asked].sort((a, b) => b.at - a.at).slice(0, limit ?? 60);
  },
});

/** The caller's own notifications (the service only ever returns the caller's). */
export const inbox = app.query({
  access: "notifications.read",
  args: { unread: s.optional(s.boolean()) },
  handler: async (ctx, { unread }) =>
    (await ctx.services.notifications.list(unread ? { unread: true } : {})).map((n) => ({ id: n.id, type: n.type, title: n.title, body: n.body ?? null, data: n.data ?? null, createdAt: n.createdAt, read: Boolean(n.readAt) })),
});

export const markRead = app.mutation({
  access: "notifications.update",
  args: { id: s.optional(s.string()) },
  handler: async (ctx, { id }) => {
    const ids = id ? [id] : (await ctx.services.notifications.list({ unread: true })).map((n) => n.id);
    for (const one of ids) await ctx.services.notifications.markRead(one);
  },
});
