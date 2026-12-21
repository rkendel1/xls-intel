/**
 * The public page: a draft saved as it is edited, a public projection that only publishing changes, and what a
 * signed-out visitor can and cannot see.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";

type T = Awaited<ReturnType<typeof createTestApp>>;
const person = (id: string) => ({ id, roles: ["person"], displayName: id });

async function organization(t: T, name: string, owner: string | ReturnType<typeof person>, product: string) {
  const id = typeof owner === "string" ? owner : owner.id;
  const { id: tenant } = await t.provisionTenant(name, { id, roles: ["person"] });
  await t.as(owner, { tenant }).mutation(api.product.setup, { name: product, tagline: `${product} for teams` });
  return tenant;
}

async function join(t: T, tenantId: string, who: string, role: string) {
  const tenancy = t.runtime.tenancy!;
  const ctx = await tenancy.context(tenantId, "ada");
  const { token } = await tenancy.invite({ ...ctx!, principalId: "ada" }, { email: `${who}@example.com`, role });
  await tenancy.accept(token, { id: who, type: "user", roles: ["person"] } as never, { allowAnyAddress: true });
}

test("the draft saves as it is edited; the public sees only what was published, and only public features", async () => {
  const t = await createTestApp();
  try {
    const tenant = await organization(t, "Acme", "ada", "Acme Notes");
    const ada = t.as("ada", { tenant });

    // Before publishing: a draft from the product's details, nothing public.
    const first = (await ada.query(api.site.draft, {})) as any;
    assert.equal(first.page.headline, "Acme Notes");
    assert.equal(first.slug, "acme-notes");
    assert.equal(first.live, false);
    await assert.rejects(t.query(api.site.view, { slug: "acme-notes" }), { code: "NOT_FOUND" });

    // Each change is saved, and the draft (the preview) shows it at once.
    await ada.mutation(api.site.edit, { headline: "Notes your whole team keeps" });
    await ada.mutation(api.site.edit, { subheadline: "One place for decisions and docs.", accent: "#5b4bb7" });
    const edited = (await ada.query(api.site.draft, {})) as any;
    assert.equal(edited.page.headline, "Notes your whole team keeps");
    assert.equal(edited.page.accent, "#5b4bb7");
    await assert.rejects(ada.mutation(api.site.edit, { accent: "purple" }), { code: "INVALID_ARGUMENT" });
    await assert.rejects(ada.mutation(api.site.edit, { ctaUrl: "javascript:alert(1)" }), { code: "INVALID_ARGUMENT" });

    // Features: only those marked public appear, and never their discussion.
    const { id: sso } = (await ada.mutation(api.features.create, { title: "SSO", description: "SAML sign-in", status: "planned" })) as { id: string };
    const { id: secret } = (await ada.mutation(api.features.create, { title: "Acquisition plan", description: "internal" })) as { id: string };
    await ada.mutation(api.discussion.comment, { featureId: sso, body: "Internal: Okta first, big customer asked." });
    await ada.mutation(api.site.showFeature, { id: sso, public: true });

    // Publish: anyone, signed in or not, now reads the page.
    assert.deepEqual(await ada.mutation(api.site.publish, {}), { slug: "acme-notes" });
    const shown = (await t.query(api.site.view, { slug: "acme-notes" })) as any;
    assert.equal(shown.page.headline, "Notes your whole team keeps");
    assert.deepEqual(shown.roadmap.map((f: any) => f.title), ["SSO"]);
    const raw = JSON.stringify(shown);
    for (const leak of ["Acquisition plan", "Okta", "tenantId", tenant]) assert.ok(!raw.includes(leak), `public page must not contain ${leak}`);

    // Editing the draft does not change the public page until it is published again.
    await ada.mutation(api.site.edit, { headline: "Draft headline" });
    assert.equal(((await t.query(api.site.view, { slug: "acme-notes" })) as any).page.headline, "Notes your whole team keeps");
    assert.equal(((await ada.query(api.site.draft, {})) as any).unpublishedChanges, true);
    await ada.mutation(api.site.publish, {});
    assert.equal(((await t.query(api.site.view, { slug: "acme-notes" })) as any).page.headline, "Draft headline");

    // A public feature's change reaches the page; a release adds to the changelog and leaves the roadmap.
    const f = (await ada.query(api.features.get, { id: sso })) as any;
    await ada.mutation(api.features.update, { id: sso, revision: f.feature.revision, status: "building" });
    assert.equal(((await t.query(api.site.view, { slug: "acme-notes" })) as any).roadmap[0].status, "building");
    await ada.mutation(api.site.release, { title: "March release", notes: "SAML sign-in for every plan.", featureIds: [sso] });
    const after = (await t.query(api.site.view, { slug: "acme-notes" })) as any;
    assert.deepEqual(after.roadmap, []);
    assert.equal(after.changelog[0].title, "March release");
    assert.deepEqual(after.changelog[0].features, ["SSO"]);
    assert.equal(((await ada.query(api.features.get, { id: sso })) as any).feature.status, "released");
    void secret;

    // Taken down: gone for everyone.
    await ada.mutation(api.site.unpublish, {});
    await assert.rejects(t.query(api.site.view, { slug: "acme-notes" }), { code: "NOT_FOUND" });
  } finally {
    await t.close();
  }
});

test("only owners and admins edit and publish; addresses are unique across organizations", async () => {
  const t = await createTestApp();
  try {
    const tenant = await organization(t, "Acme", "ada", "Notes");
    await join(t, tenant, "lin", "member");
    const lin = t.as("lin", { tenant });
    assert.equal(((await lin.query(api.site.draft, {})) as any).page.headline, "Notes", "members see the draft");
    await assert.rejects(lin.mutation(api.site.edit, { headline: "Mine" }), { code: "FORBIDDEN" });
    await assert.rejects(lin.mutation(api.site.publish, {}), { code: "FORBIDDEN" });
    await t.as("ada", { tenant }).mutation(api.site.publish, {});

    const other = await organization(t, "Globex", person("gil"), "Notes");
    const gil = t.as(person("gil"), { tenant: other });
    await assert.rejects(gil.mutation(api.site.publish, {}), (e: any) => e.code === "CONFLICT" && /taken/.test(e.message));
    await gil.mutation(api.site.setSlug, { slug: "globex-notes" });
    await gil.mutation(api.site.publish, {});
    assert.equal(((await t.query(api.site.view, { slug: "globex-notes" })) as any).product.name, "Notes");
    await assert.rejects(gil.mutation(api.site.setSlug, { slug: "notes" }), { code: "CONFLICT" });
    await assert.rejects(gil.mutation(api.site.setSlug, { slug: "Bad Slug!" }), { code: "INVALID_ARGUMENT" });
  } finally {
    await t.close();
  }
});
