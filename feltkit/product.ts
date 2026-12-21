/**
 * The organization's product: set it up once, describe it, and see where it stands.
 */
import { fail, s } from "@feltdb/feltkit";
import { app, FEATURE_STATUS, features, products } from "./app.js";
import { actorOf, refreshSite, remember } from "./model.js";

const STARTER_FEATURES = [
  { title: "Sign in with Google", description: "Let people sign in with their Google account instead of a password.", status: "planned" },
  { title: "Weekly summary e-mail", description: "A Monday e-mail with what changed last week.", status: "idea" },
  { title: "Public roadmap", description: "Show customers what we are planning and building.", status: "building" },
] as const;

/** Create the organization's product. Once per organization; `starter` adds three example features to edit or delete. */
export const setup = app.mutation({
  access: "product.manage",
  args: { name: s.string({ minLength: 1, maxLength: 80 }), tagline: s.optional(s.string({ maxLength: 160 })), description: s.optional(s.string({ maxLength: 4000 })), starter: s.optional(s.boolean()) },
  returns: s.object({ id: s.string() }),
  handler: async (ctx, { name, tagline, description, starter }) => {
    if ((await ctx.db.find(products, {}, { limit: 1 })).length) fail("CONFLICT", "This organization already has its product.");
    const by = actorOf(ctx);
    const now = Date.now();
    const id = await ctx.db.insert(products, { name: name.trim(), tagline: tagline?.trim() ?? "", description: description?.trim() ?? "", createdBy: by, createdAt: now, updatedAt: now });
    await remember(ctx, "product.created", { name: name.trim() });
    if (starter) {
      for (const f of STARTER_FEATURES) {
        const fid = await ctx.db.insert(features, { ...f, createdBy: by, createdAt: now, updatedAt: now, updatedBy: by, revision: 1 });
        await remember(ctx, "feature.created", { id: fid, title: f.title, example: true });
      }
    }
    return { id };
  },
});

export const update = app.mutation({
  access: "product.manage",
  args: { name: s.optional(s.string({ minLength: 1, maxLength: 80 })), tagline: s.optional(s.string({ maxLength: 160 })), description: s.optional(s.string({ maxLength: 4000 })) },
  handler: async (ctx, patch) => {
    const [product] = await ctx.db.find(products, {}, { limit: 1 });
    if (!product) fail("FAILED_PRECONDITION", "Set up the product first.");
    const changes = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v).trim()]));
    await ctx.db.patch(products, product.id, { ...changes, updatedAt: Date.now() });
    await remember(ctx, "product.updated", { fields: Object.keys(changes) });
    await refreshSite(ctx);
  },
});

/** The product, how many features are in each stage, and what is assigned to the caller. Null before setup. */
export const overview = app.query({
  access: "product.read",
  args: {},
  handler: async (ctx) => {
    const [product] = await ctx.db.find(products, {}, { limit: 1 });
    if (!product) return null;
    const me = ctx.auth.requirePrincipal().id;
    const all = await ctx.db.find(features, {}, { orderBy: [{ field: "updatedAt", direction: "desc" }], limit: 1000 });
    const counts = Object.fromEntries(FEATURE_STATUS.map((st) => [st, all.filter((f) => f.status === st).length]));
    return {
      product,
      counts,
      mine: all.filter((f) => f.owner === me && f.status !== "released").slice(0, 10),
      recent: all.slice(0, 6),
    };
  },
});
