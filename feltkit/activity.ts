/** The caller's notifications. A project's own history is projects:history (the audit trail). */
import { s } from "@feltdb/feltkit";
import { app } from "./app.js";

export const inbox = app.query({
  access: "notifications.read",
  args: { unread: s.optional(s.boolean()) },
  handler: async (ctx, { unread }) =>
    (await ctx.services.notifications.list(unread ? { unread: true } : {})).map((n) => ({ id: n.id, type: n.type, title: n.title, body: n.body ?? null, createdAt: n.createdAt, read: Boolean(n.readAt) })),
});
