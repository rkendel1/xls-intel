/**
 * Customers: ordinary accounts that joined a product through its public page, and what they do there (follow public
 * features, send feedback, hear about releases); and the team's side of it (who the customers are, their access,
 * triaging feedback, announcing releases).
 *
 * The boundary, enforced here and nowhere else:
 *   - a customer function finds the organization from a published page's address, acts only on the caller's own
 *     records there, and sees only what that organization published;
 *   - a team function reads only its own organization's customers (the tenant the server resolved for the caller).
 */
import { fail, s } from "@feltdb/feltkit";
import { ACCESS, announcements, app, customers, FEEDBACK_STATUS, feedback, follows, releases, sites } from "./app.js";
import { remember, requireFeature } from "./model.js";

/** How many requests a customer may have open at once, by access level (entitlements, enforced by the server). */
export const OPEN_FEEDBACK_LIMIT: Record<(typeof ACCESS)[number], number> = { free: 3, pro: 50 };
const OPEN = new Set(["new", "reviewed", "planned"]);

// ---- the boundary ---------------------------------------------------------------------------------------------

/** The published product at this address (a customer only ever deals with a published product). */
async function siteAt(ctx: any, slug: string) {
  const [site] = await ctx.db.find(sites, { slug: slug.toLowerCase() }, { limit: 1 });
  if (!site) fail("NOT_FOUND", "There is no product at this address.");
  return site;
}

/** The caller as a customer of this product, or a refusal. */
async function customerAt(ctx: any, slug: string) {
  const site = await siteAt(ctx, slug);
  const accountId = ctx.auth.requirePrincipal().id;
  const [me] = await ctx.db.find(customers, { tenantId: site.tenantId, accountId }, { limit: 1 });
  if (!me) fail("FORBIDDEN", "Join this product first.", { hint: "NOT_A_CUSTOMER" } as never);
  return { site, me, accountId };
}

/** The organization the team member works in (never from the request). */
function ownTenant(ctx: any): string {
  const tenant = app.tenant(ctx);
  if (!tenant) fail("FAILED_PRECONDITION", "Choose an organization first.");
  return tenant.id;
}

function publicFeature(site: any, featureId: string) {
  const f = site.roadmap.find((x: any) => x.id === featureId);
  if (!f) fail("NOT_FOUND", "That feature is not on this product's public roadmap.");
  return f;
}

// ---- customer side ----------------------------------------------------------------------------------------------

/**
 * The customer portal: the published product, and the caller's own follows, feedback and limits. With `preview`, a
 * member of the organization sees it as a brand-new customer would (no records, free access), read-only.
 */
export const portal = app.query({
  access: "authenticated",
  args: { slug: s.string({ maxLength: 40 }), preview: s.optional(s.boolean()) },
  handler: async (ctx, { slug, preview }) => {
    const site = await siteAt(ctx, slug);
    const { tenantId: _t, ...published } = site;
    if (preview) {
      if (app.tenant(ctx)?.id !== site.tenantId || !ctx.auth.has("product.read")) fail("FORBIDDEN", "Only this product's team previews its customer portal.");
      return { site: published, customer: { name: "New customer", access: "free" as const, joinedAt: Date.now() }, preview: true, follows: [] as string[], feedback: [] as any[], limit: OPEN_FEEDBACK_LIMIT.free, open: 0 };
    }
    const accountId = ctx.auth.requirePrincipal().id;
    const [me] = await ctx.db.find(customers, { tenantId: site.tenantId, accountId }, { limit: 1 });
    if (!me) return { site: published, customer: null, preview: false, follows: [] as string[], feedback: [] as any[], limit: 0, open: 0 };
    const mine = await ctx.db.find(feedback, { tenantId: site.tenantId, accountId }, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 200 });
    const followed = await ctx.db.find(follows, { tenantId: site.tenantId, accountId }, { limit: 500 });
    return {
      site: published,
      customer: { name: me.name, access: me.access, joinedAt: me.joinedAt },
      preview: false,
      follows: followed.map((f) => f.featureId),
      feedback: mine.map(({ tenantId: _x, accountId: _y, ...f }) => f),
      limit: OPEN_FEEDBACK_LIMIT[me.access],
      open: mine.filter((f) => OPEN.has(f.status)).length,
    };
  },
});

/** Become a customer of a published product (once; free access to start). */
export const join = app.mutation({
  access: "authenticated",
  args: { slug: s.string({ maxLength: 40 }) },
  handler: async (ctx, { slug }) => {
    const site = await siteAt(ctx, slug);
    const p = ctx.auth.requirePrincipal();
    if (p.type !== "user") fail("FORBIDDEN", "A person joins a product.");
    const [me] = await ctx.db.find(customers, { tenantId: site.tenantId, accountId: p.id }, { limit: 1 });
    if (me) return;
    await ctx.db.insert(customers, { tenantId: site.tenantId, accountId: p.id, name: p.displayName ?? "Customer", access: "free", joinedAt: Date.now() });
  },
});

export const follow = app.mutation({
  access: "authenticated",
  args: { slug: s.string({ maxLength: 40 }), featureId: s.string(), on: s.boolean() },
  handler: async (ctx, { slug, featureId, on }) => {
    const { site, accountId } = await customerAt(ctx, slug);
    publicFeature(site, featureId);
    const [existing] = await ctx.db.find(follows, { tenantId: site.tenantId, featureId, accountId }, { limit: 1 });
    if (on && !existing) await ctx.db.insert(follows, { tenantId: site.tenantId, featureId, accountId, at: Date.now() });
    if (!on && existing) await ctx.db.delete(follows, existing.id);
  },
});

export const submit = app.mutation({
  access: "authenticated",
  args: { slug: s.string({ maxLength: 40 }), title: s.string({ minLength: 1, maxLength: 140 }), body: s.optional(s.string({ maxLength: 4000 })), featureId: s.optional(s.string()) },
  returns: s.object({ id: s.string() }),
  handler: async (ctx, { slug, title, body, featureId }) => {
    const { site, me, accountId } = await customerAt(ctx, slug);
    if (featureId) publicFeature(site, featureId);
    const open = (await ctx.db.find(feedback, { tenantId: site.tenantId, accountId }, { limit: 500 })).filter((f) => OPEN.has(f.status)).length;
    const limit = OPEN_FEEDBACK_LIMIT[me.access as (typeof ACCESS)[number]];
    if (open >= limit) fail("FAILED_PRECONDITION", `You have ${open} open requests, the most your ${me.access} access allows. One must be answered first${me.access === "free" ? ", or ask for Pro access" : ""}.`, { hint: "ENTITLEMENT" } as never);
    const now = Date.now();
    const id = await ctx.db.insert(feedback, { tenantId: site.tenantId, accountId, customerName: me.name, title: title.trim(), body: body?.trim() ?? "", status: "new", ...(featureId ? { featureId } : {}), createdAt: now, updatedAt: now });
    return { id };
  },
});

// ---- team side ----------------------------------------------------------------------------------------------------

export const list = app.query({
  access: "product.read",
  args: {},
  handler: async (ctx) => {
    const tenantId = ownTenant(ctx);
    const all = await ctx.db.find(customers, { tenantId }, { orderBy: [{ field: "joinedAt", direction: "desc" }], limit: 1000 });
    const requests = await ctx.db.find(feedback, { tenantId }, { limit: 5000 });
    return all.map((c) => ({ accountId: c.accountId, name: c.name, access: c.access, joinedAt: c.joinedAt, requests: requests.filter((f) => f.accountId === c.accountId).length }));
  },
});

/** A customer's access level (what entitlements they get). Only owners and admins change it. */
export const setAccess = app.mutation({
  access: "product.manage",
  args: { accountId: s.string(), access: s.enum(ACCESS) },
  handler: async (ctx, { accountId, access }) => {
    const tenantId = ownTenant(ctx);
    const [c] = await ctx.db.find(customers, { tenantId, accountId }, { limit: 1 });
    if (!c) fail("NOT_FOUND", "No such customer.");
    await ctx.db.patch(customers, c.id, { access });
    await remember(ctx, "customer.access", { name: c.name, access });
  },
});

/** Feedback from customers, newest first, with what it is linked to. */
export const inbox = app.query({
  access: "product.read",
  args: { status: s.optional(s.enum(FEEDBACK_STATUS)), featureId: s.optional(s.string()) },
  handler: async (ctx, { status, featureId }) => {
    const tenantId = ownTenant(ctx);
    const all = await ctx.db.find(feedback, { tenantId, ...(status ? { status } : {}), ...(featureId ? { featureId } : {}) }, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 500 });
    return all.map(({ tenantId: _t, ...f }) => f);
  },
});

/** Triage a request: its status, and the feature it belongs to. The customer is told. */
export const triage = app.mutation({
  access: "product.write",
  args: { id: s.string(), status: s.optional(s.enum(FEEDBACK_STATUS)), featureId: s.optional(s.nullable(s.string())) },
  handler: async (ctx, { id, status, featureId }) => {
    const tenantId = ownTenant(ctx);
    const f = await ctx.db.get(feedback, id);
    if (!f || f.tenantId !== tenantId) fail("NOT_FOUND", "No such request.");
    const feature = featureId ? await requireFeature(ctx, featureId) : null;
    await ctx.db.patch(feedback, id, { ...(status ? { status } : {}), ...(featureId !== undefined ? { featureId: featureId ?? undefined } : {}), updatedAt: Date.now() });
    await remember(ctx, "feedback.triaged", { title: f.title, status: status ?? f.status, ...(feature ? { id: feature.id, feature: feature.title } : {}) });
    if (status && status !== f.status && status !== "new") {
      const [site] = await ctx.db.find(sites, { tenantId }, { limit: 1 });
      const words: Record<string, string> = { reviewed: "was reviewed", planned: "is planned", declined: "was declined", shipped: "shipped" };
      ctx.afterCommit.notifications.send({ recipient: f.accountId, type: "feedback.status", title: `Your request “${f.title}” ${words[status]}`, data: { tenantId, slug: site?.slug ?? null, feedbackId: id }, idempotencyKey: `feedback:${id}:${status}` });
    }
  },
});

/** Customer demand for a feature: who follows it, and the requests linked to it. */
export const demand = app.query({
  access: "product.read",
  args: { featureId: s.string() },
  handler: async (ctx, { featureId }) => {
    const tenantId = ownTenant(ctx);
    const followers = await ctx.db.find(follows, { tenantId, featureId }, { limit: 5000 });
    const linked = await ctx.db.find(feedback, { tenantId, featureId }, { limit: 500 });
    return { followers: followers.length, requests: linked.map((f) => ({ id: f.id, title: f.title, customerName: f.customerName, status: f.status })) };
  },
});

// ---- the release workflow ---------------------------------------------------------------------------------------

/**
 * The job (`services.jobs.handlers["release.announce"]`): tell everyone following a shipped feature, and mark their
 * linked requests shipped. Runs after the release committed, as the person who shipped it, retried until it
 * succeeds; each customer is told once however many times it runs (one notification key per release and customer).
 */
export const announce = app.mutation({
  access: "product.manage",
  visibility: "internal",
  args: { releaseId: s.string() },
  returns: s.object({ recipients: s.integer() }),
  handler: async (ctx, { releaseId }) => {
    const tenantId = ownTenant(ctx);
    const release = await ctx.db.get(releases, releaseId);
    if (!release) fail("NOT_FOUND", "No such release.");
    const [site] = await ctx.db.find(sites, { tenantId }, { limit: 1 });
    const recipients = new Set<string>();
    for (const featureId of release.featureIds) for (const f of await ctx.db.find(follows, { tenantId, featureId }, { limit: 5000 })) recipients.add(f.accountId);
    for (const recipient of recipients) {
      ctx.afterCommit.notifications.send({ recipient, type: "release.shipped", title: `${release.title}: a feature you follow shipped`, body: release.notes.slice(0, 300), data: { tenantId, slug: site?.slug ?? null, releaseId }, idempotencyKey: `release:${releaseId}:${recipient}` });
    }
    for (const featureId of release.featureIds) {
      for (const f of await ctx.db.find(feedback, { tenantId, featureId }, { limit: 500 })) {
        if (f.status === "shipped" || f.status === "declined") continue;
        await ctx.db.patch(feedback, f.id, { status: "shipped", updatedAt: Date.now() });
        ctx.afterCommit.notifications.send({ recipient: f.accountId, type: "feedback.status", title: `Your request “${f.title}” shipped in ${release.title}`, data: { tenantId, slug: site?.slug ?? null, feedbackId: f.id }, idempotencyKey: `feedback:${f.id}:shipped` });
      }
    }
    const [a] = await ctx.db.find(announcements, { releaseId }, { limit: 1 });
    const attempt = { at: Date.now(), outcome: "sent", detail: `${recipients.size} customer${recipients.size === 1 ? "" : "s"}` };
    if (a) await ctx.db.patch(announcements, a.id, { state: "sent", recipients: recipients.size, sentAt: Date.now(), attempts: [...a.attempts, attempt].slice(-50) });
    return { recipients: recipients.size };
  },
});

export const announcementsList = app.query({
  access: "product.read",
  args: {},
  handler: async (ctx) => ctx.db.find(announcements, {}, { orderBy: [{ field: "queuedAt", direction: "desc" }], limit: 100 }),
});

/** Run a release's announcement again (it tells nobody twice). */
export const retryAnnouncement = app.mutation({
  access: "product.manage",
  args: { releaseId: s.string() },
  handler: async (ctx, { releaseId }) => {
    const [a] = await ctx.db.find(announcements, { releaseId }, { limit: 1 });
    if (!a) fail("NOT_FOUND", "No announcement for this release.");
    await ctx.db.patch(announcements, a.id, { state: "queued", attempts: [...a.attempts, { at: Date.now(), outcome: "retried" }].slice(-50) });
    ctx.afterCommit.jobs.enqueue("release.announce", { releaseId }, { maxAttempts: 5 });
  },
});
