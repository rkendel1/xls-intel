/**
 * Run with `npm test` (`feltkit test`). Each test app gets its own FeltDB instance in a temporary directory: real
 * storage, real authorization, nothing shared with development.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";

type T = Awaited<ReturnType<typeof createTestApp>>;

async function organization(t: T, name = "Acme", owner = "ada") {
  const { id } = await t.provisionTenant(name, { id: owner, roles: ["person"] });
  await t.as(owner === "ada" ? owner : person(owner), { tenant: id }).mutation(api.product.setup, { name: "Acme Notes", tagline: "Notes your team keeps", starter: false });
  return id;
}

/** A person who is not one of the app's dev users. */
const person = (id: string) => ({ id, roles: ["person"], displayName: id });

async function join(t: T, tenantId: string, who: string, role: string, owner = "ada") {
  const tenancy = t.runtime.tenancy!;
  const ctx = await tenancy.context(tenantId, owner);
  const { token } = await tenancy.invite({ ...ctx!, principalId: owner }, { email: `${who}@example.com`, role });
  await tenancy.accept(token, { id: who, type: "user", roles: ["person"], displayName: who } as never, { allowAnyAddress: true });
}

async function inbox(t: T, who: string, tenant: string) {
  for (let i = 0; i < 50; i++) {
    const list = (await t.as(who === "ada" || who === "lin" ? who : person(who), { tenant }).query(api.activity.inbox, {})) as any[];
    if (list.length) return list;
    await new Promise((r) => setTimeout(r, 50));
  }
  return [];
}

test("onboarding: an organization sets up its product once; members see it, the starter features are optional", async () => {
  const t = await createTestApp();
  try {
    const { id: tenant } = await t.provisionTenant("Acme", { id: "ada", roles: ["person"] });
    const ada = t.as("ada", { tenant });
    assert.equal(await ada.query(api.product.overview, {}), null, "no product before setup");
    await ada.mutation(api.product.setup, { name: "Acme Notes", starter: true });
    await assert.rejects(ada.mutation(api.product.setup, { name: "Again" }), { code: "CONFLICT" });
    const o = (await ada.query(api.product.overview, {})) as any;
    assert.equal(o.product.name, "Acme Notes");
    assert.deepEqual(o.counts, { idea: 1, planned: 1, building: 1, released: 0 });
    await join(t, tenant, "lin", "member");
    await assert.rejects(t.as("lin", { tenant }).mutation(api.product.update, { name: "Mine" }), { code: "FORBIDDEN" }, "only owners and admins manage the product");
    assert.equal(((await t.as("lin", { tenant }).query(api.product.overview, {})) as any).product.name, "Acme Notes");
  } finally {
    await t.close();
  }
});

test("roles are enforced by the functions: viewers discuss but do not edit; members do not decide; nobody outside sees anything", async () => {
  const t = await createTestApp();
  try {
    const tenant = await organization(t);
    await join(t, tenant, "lin", "member");
    await join(t, tenant, "sam", "viewer");
    const lin = t.as("lin", { tenant });
    const sam = t.as(person("sam"), { tenant });
    const { id } = (await lin.mutation(api.features.create, { title: "Dark mode", description: "Follow the system setting." })) as { id: string };
    await assert.rejects(sam.mutation(api.features.create, { title: "Nope" }), { code: "FORBIDDEN" });
    await assert.rejects(sam.mutation(api.features.update, { id, revision: 1, title: "Changed" }), { code: "FORBIDDEN" });
    await sam.mutation(api.discussion.comment, { featureId: id, body: "Yes please, my eyes." });
    await assert.rejects(lin.mutation(api.discussion.decide, { featureId: id, decision: "Ship it" }), { code: "FORBIDDEN" });
    await t.as("ada", { tenant }).mutation(api.discussion.decide, { featureId: id, decision: "Ship it in March", rationale: "Most requested." });
    await assert.rejects(lin.mutation(api.features.remove, { id }), { code: "FORBIDDEN" });

    // Another organization: its own product, and nothing of Acme's.
    const other = await organization(t, "Globex", "gil");
    const gil = t.as(person("gil"), { tenant: other });
    assert.equal(((await gil.query(api.features.list, {})) as any[]).length, 0);
    await assert.rejects(gil.query(api.features.get, { id }), { code: "NOT_FOUND" });
    await assert.rejects(gil.mutation(api.discussion.comment, { featureId: id, body: "hi" }), { code: "NOT_FOUND" });
    // Someone with no membership in Acme cannot reach it by naming it.
    await assert.rejects(t.as(person("gil"), { tenant }).query(api.features.list, {}), (e: any) => ["FORBIDDEN", "NOT_FOUND", "FAILED_PRECONDITION"].includes(e.code));
  } finally {
    await t.close();
  }
});

test("two people on one feature: comments, reactions, presence, a stale edit refused, notifications to the right people", async () => {
  const t = await createTestApp();
  try {
    const tenant = await organization(t);
    await join(t, tenant, "lin", "member");
    const ada = t.as("ada", { tenant });
    const lin = t.as("lin", { tenant });
    const { id } = (await ada.mutation(api.features.create, { title: "CSV export", owner: "lin" })) as { id: string };
    const assigned = await inbox(t, "lin", tenant);
    assert.ok(assigned.some((n) => n.type === "feature.assigned" && n.data.featureId === id), "the owner is told");

    // Both have it open: each sees the other.
    await ada.mutation(api.discussion.here, { featureId: id });
    const linLease = (await lin.mutation(api.discussion.here, { featureId: id })) as { id: string };
    let view = (await ada.query(api.features.get, { id })) as any;
    assert.deepEqual(view.viewers.map((v: any) => v.id).sort(), ["ada", "lin"]);
    await lin.mutation(api.discussion.away, { id: linLease.id });
    view = (await ada.query(api.features.get, { id })) as any;
    assert.deepEqual(view.viewers.map((v: any) => v.id), ["ada"], "leaving ends the lease at once");

    // Both edit from revision 1: the first wins, the second is told instead of overwriting.
    const first = (await lin.mutation(api.features.update, { id, revision: 1, description: "Columns: title, status, owner." })) as { revision: number };
    assert.equal(first.revision, 2);
    await assert.rejects(ada.mutation(api.features.update, { id, revision: 1, description: "Just titles." }), (e: any) => e.code === "CONFLICT" && /changed by Lin/.test(e.message));
    assert.equal(((await ada.query(api.features.get, { id })) as any).feature.description, "Columns: title, status, owner.");

    // Discussion and reactions.
    const { id: commentId } = (await ada.mutation(api.discussion.comment, { featureId: id, body: "Can we include dates?" })) as { id: string };
    await lin.mutation(api.discussion.comment, { featureId: id, body: "Yes, ISO dates." });
    assert.deepEqual(await lin.mutation(api.discussion.react, { subject: commentId, emoji: "👍" }), { on: true });
    assert.deepEqual(await ada.mutation(api.discussion.react, { subject: id, emoji: "🚀" }), { on: true });
    assert.deepEqual(await ada.mutation(api.discussion.react, { subject: id, emoji: "🚀" }), { on: false }, "reacting again takes it back");
    await assert.rejects(lin.mutation(api.discussion.editComment, { id: commentId, body: "edited by lin" }), { code: "FORBIDDEN" });
    view = (await ada.query(api.features.get, { id })) as any;
    assert.deepEqual(view.comments.map((c: any) => c.body), ["Can we include dates?", "Yes, ISO dates."]);
    assert.deepEqual(view.reactions, [{ subject: commentId, emoji: "👍", by: "lin" }]);

    // Moving it notifies its owner, not the person who moved it.
    await ada.mutation(api.features.update, { id, revision: 2, status: "building" });
    const linInbox = await inbox(t, "lin", tenant);
    assert.ok(linInbox.some((n) => n.type === "feature.comment" && n.data.commentId === commentId));
    assert.ok(linInbox.some((n) => n.type === "feature.status"));
    const adaInbox = (await ada.query(api.activity.inbox, {})) as any[];
    assert.ok(adaInbox.every((n) => n.type !== "feature.status"), "nobody is told about their own change");
    assert.ok(adaInbox.some((n) => n.type === "feature.comment" && /Lin Chen commented/.test(n.title)), "earlier commenters hear about replies");
    await lin.mutation(api.activity.markRead, {});
    assert.equal(((await lin.query(api.activity.inbox, { unread: true })) as any[]).length, 0);

    // One history, in order.
    const feed = (await lin.query(api.activity.feed, {})) as any[];
    const types = feed.map((e) => e.type);
    for (const type of ["product.created", "feature.created", "feature.edited", "feature.comment", "feature.status"]) assert.ok(types.includes(type), type);
    assert.equal(feed.find((e) => e.type === "feature.status").actor, "ada");
  } finally {
    await t.close();
  }
});

test("assigning outside the organization is refused; removing a feature removes its discussion", async () => {
  const t = await createTestApp();
  try {
    const tenant = await organization(t);
    const ada = t.as("ada", { tenant });
    await assert.rejects(ada.mutation(api.features.create, { title: "X", owner: "mallory" }), { code: "INVALID_ARGUMENT" });
    const { id } = (await ada.mutation(api.features.create, { title: "X" })) as { id: string };
    await ada.mutation(api.discussion.comment, { featureId: id, body: "first" });
    await ada.mutation(api.features.remove, { id });
    await assert.rejects(ada.query(api.features.get, { id }), { code: "NOT_FOUND" });
    assert.ok(((await ada.query(api.activity.feed, {})) as any[]).some((e) => e.type === "feature.removed"));
  } finally {
    await t.close();
  }
});
