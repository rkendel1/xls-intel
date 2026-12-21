/**
 * Shared rules for SaaSKit's functions: who did something, the organization's product, its history, and who to tell.
 * Not functions themselves (nothing here is callable from a client).
 */
import { fail } from "@feltdb/feltkit";
import { app, features, pages, products, releases, sites, trail } from "./app.js";

export type Actor = { id: string; type: string; name?: string };

/** The verified caller as an actor. */
export function actorOf(ctx: any): Actor {
  const p = ctx.auth.requirePrincipal();
  return { id: p.id, type: p.type === "user" ? "person" : p.type, ...(p.displayName ? { name: p.displayName } : {}) };
}

/** The organization's product, or a precise refusal before it exists. */
export async function requireProduct(ctx: any) {
  const [product] = await ctx.db.find(products, {}, { limit: 1 });
  if (!product) fail("FAILED_PRECONDITION", "This organization has no product yet: set it up first.");
  return product;
}

export async function requireFeature(ctx: any, id: string) {
  const feature = await ctx.db.get(features, id);
  if (!feature) fail("NOT_FOUND", "No such feature.");
  return feature;
}

/** One entry in the product's history: what happened, with references. FeltKit records who and when. */
export async function remember(ctx: any, type: string, data: Record<string, unknown>) {
  const product = await requireProduct(ctx);
  await trail.record(ctx, { subject: "product", id: product.id, type, data });
}

/**
 * Tell people about a change, only if it commits, never the person who made it, and once per change
 * (the key makes a retried mutation send nothing twice).
 */
export function notify(ctx: any, recipients: Iterable<string | undefined>, n: { type: string; title: string; body?: string; data: Record<string, unknown>; key: string }) {
  const self = ctx.auth.requirePrincipal().id;
  for (const recipient of new Set(recipients)) {
    if (!recipient || recipient === self) continue;
    ctx.afterCommit.notifications.send({ recipient, type: n.type, title: n.title, ...(n.body ? { body: n.body } : {}), data: n.data, idempotencyKey: `${n.key}:${recipient}` });
  }
}

/** The public page's content as shown: the product, its public features, and its releases. */
export async function siteContent(ctx: any, page: Record<string, any>) {
  const product = await requireProduct(ctx);
  const shown = (await ctx.db.find(features, {}, { orderBy: [{ field: "updatedAt", direction: "desc" }], limit: 1000 })).filter((f: any) => f.public);
  const titles = new Map(shown.map((f: any) => [f.id, f.title]));
  const all = await ctx.db.find(releases, {}, { orderBy: [{ field: "releasedAt", direction: "desc" }], limit: 200 });
  return {
    product: { name: product.name, tagline: product.tagline },
    page: pick(page),
    roadmap: shown.filter((f: any) => f.status !== "released").map((f: any) => ({ id: f.id, title: f.title, description: f.description, status: f.status })),
    changelog: all.map((r: any) => ({ id: r.id, title: r.title, notes: r.notes, releasedAt: r.releasedAt, features: r.featureIds.map((id: string) => titles.get(id)).filter(Boolean) })),
  };
}

export const PAGE_FIELDS = ["headline", "subheadline", "about", "ctaLabel", "ctaUrl", "accent", "showRoadmap", "showChangelog"] as const;
export function pick(page: Record<string, any>) {
  return Object.fromEntries(PAGE_FIELDS.map((k) => [k, page[k]]));
}

/**
 * Rewrite the public projection from the authoritative records, in the caller's transaction. Called by every
 * function that changes what the public page shows; a page that is not live has no projection.
 */
export async function refreshSite(ctx: any) {
  const tenantId = app.tenant(ctx)!.id;
  const [page] = await ctx.db.find(pages, {}, { limit: 1 });
  const [existing] = await ctx.db.find(sites, { tenantId }, { limit: 1 });
  if (!page?.live || !page.published) {
    if (existing) await ctx.db.delete(sites, existing.id);
    return;
  }
  const content = await siteContent(ctx, page.published);
  const record = { tenantId, slug: page.slug, ...content, publishedAt: page.publishedAt, updatedAt: Date.now() };
  if (existing) await ctx.db.replace(sites, existing.id, record);
  else await ctx.db.insert(sites, record);
}
