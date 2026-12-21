/**
 * The public page. The team edits a draft (each change saved to FeltDB as it is made) and sees it in a live preview;
 * publishing copies the draft to the public page at /p/<slug>. Public features and releases reach it as they change.
 */
import { fail, s } from "@feltdb/feltkit";
import { announcements, app, features, pages, releases, sites } from "./app.js";
import { actorOf, notify, PAGE_FIELDS, pick, refreshSite, remember, requireFeature, requireProduct, siteContent } from "./model.js";

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const RESERVED = new Set(["admin", "api", "app", "p", "www", "_feltkit"]);

function slugFrom(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "product";
}

/** The page record; before its first save, the product's details as a starting draft (saved by the first change). */
async function pageOf(ctx: any, save: boolean) {
  const [page] = await ctx.db.find(pages, {}, { limit: 1 });
  if (page) return page;
  const product = await requireProduct(ctx);
  const draft = {
    headline: product.name,
    subheadline: product.tagline,
    about: product.description,
    ctaLabel: "Get started",
    ctaUrl: "",
    accent: "#2f5d50",
    showRoadmap: true,
    showChangelog: true,
    slug: slugFrom(product.name),
    updatedAt: Date.now(),
    updatedBy: actorOf(ctx),
    live: false,
  };
  if (!save) return { id: null, ...draft };
  const id = await ctx.db.insert(pages, draft);
  return { id, ...draft };
}

/** The draft as the public page would show it, plus whether it differs from what is published. */
export const draft = app.query({
  access: "product.read",
  args: {},
  handler: async (ctx) => {
    const page = await pageOf(ctx, false);
    const content = await siteContent(ctx, page);
    const changed = !page.published || PAGE_FIELDS.some((k) => page.published[k] !== page[k]);
    return { ...content, slug: page.slug, live: page.live, publishedAt: page.publishedAt ?? null, unpublishedChanges: changed, updatedAt: page.updatedAt, updatedBy: page.updatedBy };
  },
});

/** Save one or more fields of the draft. Each keystroke's save is its own change; nothing reaches the public yet. */
export const edit = app.mutation({
  access: "product.manage",
  args: {
    headline: s.optional(s.string({ maxLength: 120 })),
    subheadline: s.optional(s.string({ maxLength: 300 })),
    about: s.optional(s.string({ maxLength: 6000 })),
    ctaLabel: s.optional(s.string({ maxLength: 40 })),
    ctaUrl: s.optional(s.string({ maxLength: 500 })),
    accent: s.optional(s.string({ maxLength: 7 })),
    showRoadmap: s.optional(s.boolean()),
    showChangelog: s.optional(s.boolean()),
  },
  handler: async (ctx, patch) => {
    if (patch.accent !== undefined && !/^#[0-9a-f]{6}$/i.test(patch.accent)) fail("INVALID_ARGUMENT", "The accent is a color like #2f5d50.");
    if (patch.ctaUrl && !/^https:\/\/\S+$/.test(patch.ctaUrl)) fail("INVALID_ARGUMENT", "The button's link is an https:// address.");
    const page = await pageOf(ctx, true);
    const changes = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    await ctx.db.patch(pages, page.id, { ...changes, updatedAt: Date.now(), updatedBy: actorOf(ctx) });
  },
});

/** The address of the public page, /p/<slug>: unique across every organization. */
export const setSlug = app.mutation({
  access: "product.manage",
  args: { slug: s.string({ minLength: 1, maxLength: 40 }) },
  handler: async (ctx, { slug }) => {
    const next = slug.trim().toLowerCase();
    if (!SLUG.test(next) || RESERVED.has(next)) fail("INVALID_ARGUMENT", "An address is 1–40 lowercase letters, digits and dashes, not starting or ending with a dash.");
    const [taken] = await ctx.db.find(sites, { slug: next }, { limit: 1 });
    if (taken && taken.tenantId !== app.tenant(ctx)!.id) fail("CONFLICT", `/p/${next} is taken. Choose another address.`);
    const page = await pageOf(ctx, true);
    await ctx.db.patch(pages, page.id, { slug: next, updatedAt: Date.now(), updatedBy: actorOf(ctx) });
    await refreshSite(ctx);
  },
});

/** Make the draft public (or update the public page to it). */
export const publish = app.mutation({
  access: "product.manage",
  args: {},
  returns: s.object({ slug: s.string() }),
  handler: async (ctx) => {
    const page = await pageOf(ctx, true);
    const [taken] = await ctx.db.find(sites, { slug: page.slug }, { limit: 1 });
    if (taken && taken.tenantId !== app.tenant(ctx)!.id) fail("CONFLICT", `/p/${page.slug} is taken. Choose another address before publishing.`);
    const by = actorOf(ctx);
    await ctx.db.patch(pages, page.id, { published: pick(page) as never, publishedAt: Date.now(), publishedBy: by, live: true });
    await refreshSite(ctx);
    await remember(ctx, "page.published", { slug: page.slug });
    return { slug: page.slug };
  },
});

export const unpublish = app.mutation({
  access: "product.manage",
  args: {},
  handler: async (ctx) => {
    const page = await pageOf(ctx, true);
    await ctx.db.patch(pages, page.id, { live: false });
    await refreshSite(ctx);
    await remember(ctx, "page.unpublished", { slug: page.slug });
  },
});

/** What anyone, signed in or not, sees at /p/<slug>: only what was published. */
export const view = app.query({
  access: "public",
  args: { slug: s.string({ maxLength: 40 }) },
  handler: async (ctx, { slug }) => {
    const [site] = await ctx.db.find(sites, { slug: slug.toLowerCase() }, { limit: 1 });
    if (!site) fail("NOT_FOUND", "There is no public page at this address.");
    const { tenantId: _tenant, ...shown } = site;
    return shown;
  },
});

/** Show a feature on the public roadmap, or take it off. */
export const showFeature = app.mutation({
  access: "product.manage",
  args: { id: s.string(), public: s.boolean() },
  handler: async (ctx, { id, public: shown }) => {
    const f = await requireFeature(ctx, id);
    await ctx.db.patch(features, id, { public: shown, revision: f.revision + 1, updatedAt: Date.now(), updatedBy: actorOf(ctx) });
    await remember(ctx, shown ? "feature.published" : "feature.unpublished", { id, title: f.title });
    await refreshSite(ctx);
  },
});

/** Ship features: they move to Released, and the release is added to the changelog. */
export const release = app.mutation({
  access: "product.manage",
  args: { title: s.string({ minLength: 1, maxLength: 140 }), notes: s.optional(s.string({ maxLength: 6000 })), featureIds: s.array(s.string(), { minItems: 1, maxItems: 50 }) },
  returns: s.object({ id: s.string() }),
  handler: async (ctx, { title, notes, featureIds }) => {
    const by = actorOf(ctx);
    const now = Date.now();
    const shipped = [];
    for (const id of new Set(featureIds)) {
      const f = await requireFeature(ctx, id);
      if (f.status !== "released") await ctx.db.patch(features, id, { status: "released", revision: f.revision + 1, updatedAt: now, updatedBy: by });
      shipped.push(f);
    }
    const id = await ctx.db.insert(releases, { title: title.trim(), notes: notes?.trim() ?? "", featureIds: shipped.map((f) => f.id), releasedAt: now, releasedBy: by });
    await remember(ctx, "release.published", { releaseId: id, title: title.trim(), features: shipped.map((f) => f.title) });
    // Telling customers is its own durable job: the release is public the moment this commits, whatever happens to it.
    await ctx.db.insert(announcements, { releaseId: id, state: "queued", recipients: 0, attempts: [], queuedAt: now });
    ctx.afterCommit.jobs.enqueue("release.announce", { releaseId: id }, { maxAttempts: 5 });
    for (const f of shipped) notify(ctx, [f.owner, f.createdBy.id], { type: "feature.status", title: `“${f.title}” shipped in ${title.trim()}`, data: { featureId: f.id, releaseId: id }, key: `release:${id}:${f.id}` });
    await refreshSite(ctx);
    return { id };
  },
});

export const releaseList = app.query({
  access: "product.read",
  args: {},
  handler: async (ctx) => ctx.db.find(releases, {}, { orderBy: [{ field: "releasedAt", direction: "desc" }], limit: 200 }),
});
