/**
 * Customers: the boundary between an organization and its customers (both ways), entitlements, triage, and the
 * release workflow (a durable job, separate from the release, that tells each follower once).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";

type T = Awaited<ReturnType<typeof createTestApp>>;
const person = (id: string, name = id) => ({ id, roles: ["person"], displayName: name });

/** An organization with a published page and two public features. */
async function published(t: T, name: string, owner: string | ReturnType<typeof person>, slug: string) {
  const ownerId = typeof owner === "string" ? owner : owner.id;
  const { id: tenant } = await t.provisionTenant(name, { id: ownerId, roles: ["person"] });
  const o = t.as(owner, { tenant });
  await o.mutation(api.product.setup, { name: `${name} app` });
  await o.mutation(api.site.setSlug, { slug });
  const ids: string[] = [];
  for (const title of ["Dark mode", "CSV export"]) {
    const { id } = (await o.mutation(api.features.create, { title, status: "planned" })) as { id: string };
    await o.mutation(api.site.showFeature, { id, public: true });
    ids.push(id);
  }
  const { id: hidden } = (await o.mutation(api.features.create, { title: "Internal tooling" })) as { id: string };
  await o.mutation(api.site.publish, {});
  return { tenant, owner: o, features: ids, hidden };
}

async function inbox(t: T, who: ReturnType<typeof person> | string) {
  return (await t.as(who).query(api.activity.inbox, {})) as any[];
}

test("a customer joins through the public page, follows public features, and asks within their access level", async () => {
  const t = await createTestApp();
  try {
    const acme = await published(t, "Acme", "ada", "acme");
    const cam = t.as("cam");
    const before = (await cam.query(api.customers.portal, { slug: "acme" })) as any;
    assert.equal(before.customer, null, "not a customer until they join");
    await assert.rejects(cam.mutation(api.customers.submit, { slug: "acme", title: "Hi" }), (e: any) => e.code === "FORBIDDEN");
    await cam.mutation(api.customers.join, { slug: "acme" });
    await cam.mutation(api.customers.join, { slug: "acme" });

    await cam.mutation(api.customers.follow, { slug: "acme", featureId: acme.features[0]!, on: true });
    await assert.rejects(cam.mutation(api.customers.follow, { slug: "acme", featureId: acme.hidden, on: true }), { code: "NOT_FOUND" }, "only public features");
    for (const title of ["Keyboard shortcuts", "Offline mode", "Bigger fonts"]) await cam.mutation(api.customers.submit, { slug: "acme", title });
    await assert.rejects(cam.mutation(api.customers.submit, { slug: "acme", title: "One more" }), (e: any) => e.code === "FAILED_PRECONDITION" && /free access/.test(e.message));

    // The team raises Cam to Pro: the server lets them ask more.
    const list = (await acme.owner.query(api.customers.list, {})) as any[];
    assert.deepEqual(list.map((c) => [c.name, c.access, c.requests]), [["Cam Rivera", "free", 3]]);
    await assert.rejects(t.as("lin", { tenant: acme.tenant }).mutation(api.customers.setAccess, { accountId: "cam", access: "pro" }), (e: any) => ["FORBIDDEN", "FAILED_PRECONDITION"].includes(e.code));
    await acme.owner.mutation(api.customers.setAccess, { accountId: "cam", access: "pro" });
    await cam.mutation(api.customers.submit, { slug: "acme", title: "One more", featureId: acme.features[1] });
    const portal = (await cam.query(api.customers.portal, { slug: "acme" })) as any;
    assert.equal(portal.customer.access, "pro");
    assert.deepEqual(portal.follows, [acme.features[0]]);
    assert.equal(portal.feedback.length, 4);
    assert.ok(!JSON.stringify(portal).includes(acme.tenant), "a customer never sees the organization's id");

    // The team's feed shows what customers did.
    const feed = (await acme.owner.query(api.activity.feed, {})) as any[];
    assert.ok(feed.some((e) => e.type === "customer.joined" && e.data.name === "Cam Rivera"));
    assert.ok(feed.some((e) => e.type === "feedback.new" && e.data.title === "One more"));
  } finally {
    await t.close();
  }
});

test("the boundary holds both ways: customers see only their own and what was published; teams only their own customers", async () => {
  const t = await createTestApp();
  try {
    const acme = await published(t, "Acme", "ada", "acme");
    const globex = await published(t, "Globex", person("gil", "Gil"), "globex");
    const cam = t.as("cam");
    const dee = t.as(person("dee", "Dee"));
    await cam.mutation(api.customers.join, { slug: "acme" });
    await dee.mutation(api.customers.join, { slug: "acme" });
    await dee.mutation(api.customers.join, { slug: "globex" });
    await cam.mutation(api.customers.submit, { slug: "acme", title: "Cam's private request" });
    await dee.mutation(api.customers.submit, { slug: "globex", title: "Dee at Globex" });

    // A customer sees only their own requests.
    const deeAtAcme = (await dee.query(api.customers.portal, { slug: "acme" })) as any;
    assert.equal(deeAtAcme.feedback.length, 0);
    assert.ok(!JSON.stringify(deeAtAcme).includes("Cam's private request"));
    // A customer of Acme cannot reach Acme's internal functions, even knowing a feature's id.
    await assert.rejects(cam.query(api.features.get, { id: acme.hidden }), (e: any) => ["FORBIDDEN", "FAILED_PRECONDITION", "NOT_FOUND"].includes(e.code));
    await assert.rejects(cam.query(api.customers.inbox, {}), (e: any) => ["FORBIDDEN", "FAILED_PRECONDITION"].includes(e.code));
    await assert.rejects(cam.query(api.attachments.list, { featureId: acme.features[0]! }), (e: any) => ["FORBIDDEN", "FAILED_PRECONDITION"].includes(e.code), "customers never reach the team's files");

    // Each team sees only its own customers and requests, and cannot triage another's.
    const acmeInbox = (await acme.owner.query(api.customers.inbox, {})) as any[];
    assert.deepEqual(acmeInbox.map((f) => f.title), ["Cam's private request"]);
    assert.deepEqual(((await globex.owner.query(api.customers.list, {})) as any[]).map((c) => c.name), ["Dee"]);
    await assert.rejects(globex.owner.mutation(api.customers.triage, { id: acmeInbox[0].id, status: "declined" }), { code: "NOT_FOUND" });
    await assert.rejects(globex.owner.mutation(api.customers.setAccess, { accountId: "cam", access: "pro" }), { code: "NOT_FOUND" });

    // Previewing the portal as a new customer: only the product's own team.
    const preview = (await acme.owner.query(api.customers.portal, { slug: "acme", preview: true })) as any;
    assert.equal(preview.preview, true);
    assert.equal(preview.feedback.length, 0);
    await assert.rejects(globex.owner.query(api.customers.portal, { slug: "acme", preview: true }), { code: "FORBIDDEN" });
    await assert.rejects(cam.query(api.customers.portal, { slug: "acme", preview: true }), { code: "FORBIDDEN" });
  } finally {
    await t.close();
  }
});

test("triage links a request to a feature and tells the customer", async () => {
  const t = await createTestApp();
  try {
    const acme = await published(t, "Acme", "ada", "acme");
    const cam = t.as("cam");
    await cam.mutation(api.customers.join, { slug: "acme" });
    const { id } = (await cam.mutation(api.customers.submit, { slug: "acme", title: "Export my notes" })) as { id: string };
    await acme.owner.mutation(api.customers.triage, { id, status: "planned", featureId: acme.features[1] });
    const demand = (await acme.owner.query(api.customers.demand, { featureId: acme.features[1]! })) as any;
    assert.deepEqual(demand.requests.map((r: any) => [r.title, r.status]), [["Export my notes", "planned"]]);
    await t.runtime.runServices();
    assert.ok((await inbox(t, "cam")).some((n) => n.type === "feedback.status" && /is planned/.test(n.title)));
  } finally {
    await t.close();
  }
});

test("shipping a release: public at once; the announcement is its own durable job, telling each follower exactly once", async () => {
  const t = await createTestApp();
  try {
    const acme = await published(t, "Acme", "ada", "acme");
    const cam = t.as("cam");
    const dee = t.as(person("dee", "Dee"));
    for (const c of [cam, dee]) await c.mutation(api.customers.join, { slug: "acme" });
    await cam.mutation(api.customers.follow, { slug: "acme", featureId: acme.features[0]!, on: true });
    await dee.mutation(api.customers.follow, { slug: "acme", featureId: acme.features[1]!, on: true });
    const { id: request } = (await cam.mutation(api.customers.submit, { slug: "acme", title: "Dark mode please", featureId: acme.features[0] })) as { id: string };

    const { id: releaseId } = (await acme.owner.mutation(api.site.release, { title: "June release", notes: "Dark mode is here.", featureIds: [acme.features[0]!] })) as { id: string };
    // Committed: public, and the announcement queued, before any job has run.
    assert.equal(((await t.query(api.site.view, { slug: "acme" })) as any).changelog[0].title, "June release");
    const queued = ((await acme.owner.query(api.customers.announcementsList, {})) as any[])[0];
    assert.deepEqual([queued.releaseId, queued.state], [releaseId, "queued"]);
    assert.equal((await inbox(t, "cam")).filter((n) => n.type === "release.shipped").length, 0);

    const ran = (await t.runtime.runServices()) as any;
    assert.equal(ran.failed.jobs, 0);
    const sent = ((await acme.owner.query(api.customers.announcementsList, {})) as any[])[0];
    assert.deepEqual([sent.state, sent.recipients], ["sent", 1]);
    assert.equal((await inbox(t, "cam")).filter((n) => n.type === "release.shipped").length, 1, "the follower is told");
    assert.equal((await inbox(t, person("dee", "Dee"))).filter((n) => n.type === "release.shipped").length, 0, "someone following another feature is not");
    assert.equal(((await cam.query(api.customers.portal, { slug: "acme" })) as any).feedback.find((f: any) => f.id === request).status, "shipped");

    // Run it again (a person retries it): nobody is told twice.
    await acme.owner.mutation(api.customers.retryAnnouncement, { releaseId });
    await t.runtime.runServices();
    assert.equal((await inbox(t, "cam")).filter((n) => n.type === "release.shipped").length, 1);
    const again = ((await acme.owner.query(api.customers.announcementsList, {})) as any[])[0];
    assert.deepEqual(again.attempts.map((a: any) => a.outcome), ["sent", "retried", "sent"]);
  } finally {
    await t.close();
  }
});
