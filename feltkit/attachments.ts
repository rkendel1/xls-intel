/**
 * Files on a feature. Uploading is two steps, so the server decides what a file may become: an upload link fixed to
 * one feature (the browser cannot change that), then `attach`, which checks the uploaded file is the caller's and was
 * meant for this feature. Downloads are short-lived links, issued only after the caller's access is checked.
 */
import { fail, s } from "@feltdb/feltkit";
import { app, attachments } from "./app.js";
import { actorOf, remember, requireFeature } from "./model.js";

const TYPES = /^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/(plain|markdown|csv))$/;
const MAX_BYTES = 5 * 1024 * 1024;

export const uploadLink = app.mutation({
  access: "product.write",
  args: { featureId: s.string(), name: s.string({ minLength: 1, maxLength: 200 }), contentType: s.string({ maxLength: 100 }) },
  handler: async (ctx, { featureId, name, contentType }) => {
    await requireFeature(ctx, featureId);
    if (!TYPES.test(contentType)) fail("INVALID_ARGUMENT", "Attach an image (PNG, JPEG, GIF, WebP), a PDF, or a text, Markdown or CSV file.");
    return ctx.services.files.uploadLink({ name, contentType, metadata: { featureId }, maxBytes: MAX_BYTES, expiresInSeconds: 600 });
  },
});

export const attach = app.mutation({
  access: "product.write",
  args: { featureId: s.string(), fileId: s.string() },
  returns: s.object({ id: s.string() }),
  handler: async (ctx, { featureId, fileId }) => {
    const f = await requireFeature(ctx, featureId);
    const file = await ctx.services.files.get(fileId).catch(() => null);
    const me = ctx.auth.requirePrincipal().id;
    if (!file || file.owner !== me || file.metadata.featureId !== featureId) fail("FORBIDDEN", "That upload is not yours to attach here.");
    const id = await ctx.db.insert(attachments, { featureId, fileId, name: file.name, contentType: file.contentType ?? "application/octet-stream", size: file.size, addedBy: actorOf(ctx), addedAt: Date.now() });
    await remember(ctx, "feature.attachment", { id: featureId, title: f.title, name: file.name });
    return { id };
  },
});

export const list = app.query({
  access: "product.read",
  args: { featureId: s.string() },
  handler: async (ctx, { featureId }) => ctx.db.find(attachments, { featureId }, { orderBy: [{ field: "addedAt", direction: "asc" }], limit: 100 }),
});

/** A link that downloads (or shows) the file for ten minutes; only for someone who can read the feature. */
export const open = app.query({
  access: "product.read",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const a = await ctx.db.get(attachments, id);
    if (!a) fail("NOT_FOUND", "No such attachment.");
    return ctx.services.files.link(a.fileId, { expiresInSeconds: 600, disposition: a.contentType.startsWith("image/") ? "inline" : "attachment" });
  },
});

/** Its uploader, or someone who manages the product, removes an attachment (and its file). */
export const remove = app.mutation({
  access: "product.write",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const a = await ctx.db.get(attachments, id);
    if (!a) fail("NOT_FOUND", "No such attachment.");
    if (a.addedBy.id !== ctx.auth.requirePrincipal().id && !ctx.auth.has("product.manage")) fail("FORBIDDEN", "Only its uploader or an admin removes an attachment.");
    await ctx.db.delete(attachments, id);
    await ctx.services.files.remove(a.fileId);
    await remember(ctx, "feature.attachment-removed", { id: a.featureId, name: a.name });
  },
});
