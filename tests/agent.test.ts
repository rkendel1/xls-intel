/**
 * The product agent's capabilities, called the way the agent calls them: as a principal of type "agent" that is a
 * member of the organization with the agent role. (The agent runtime itself, its sessions and the approval flow in the
 * browser are exercised by the browser walkthrough, against `feltkit dev` with SAASKIT_AGENT_MODEL=deterministic.)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";

test("the agent reads what its role allows, never customers' names, and cannot add to the roadmap without an approval", async () => {
  const t = await createTestApp();
  try {
    const { id: tenant } = await t.provisionTenant("Acme", { id: "ada", roles: ["person"] });
    const ada = t.as("ada", { tenant });
    await ada.mutation(api.product.setup, { name: "Acme Notes" });
    await ada.mutation(api.site.publish, {});
    const slug = ((await ada.query(api.site.draft, {})) as any).slug;
    const cam = t.as("cam");
    await cam.mutation(api.customers.join, { slug });
    await cam.mutation(api.customers.submit, { slug, title: "Dark mode", body: "My eyes at night" });

    const tenancy = t.runtime.tenancy!;
    const owner = await tenancy.context(tenant, "ada");
    await tenancy.addPrincipal({ ...owner!, principalId: "ada" }, { id: "agent-1", type: "agent", displayName: "Product agent" }, "agent");
    const agent = t.as({ id: "agent-1", type: "agent", roles: [], displayName: "Product agent" } as never, { tenant });

    const overview = (await agent.query(api.assistant.overview, {})) as any;
    assert.equal(overview.name, "Acme Notes");
    assert.equal(overview.customers, 1);
    const requests = (await agent.query(api.assistant.requests, {})) as any[];
    assert.deepEqual(requests.map((r) => r.title), ["Dark mode"]);
    assert.ok(!JSON.stringify(requests).includes("Cam"), "the agent never sees who asked");

    // Its role is narrow: no publishing, no access levels, no internal edits.
    await assert.rejects(agent.mutation(api.site.publish, {}), { code: "FORBIDDEN" });
    await assert.rejects(agent.mutation(api.customers.setAccess, { accountId: "cam", access: "pro" }), { code: "FORBIDDEN" });
    await assert.rejects(agent.mutation(api.features.create, { title: "Sneaky" }), { code: "FORBIDDEN" });
    // Proposing is approval-required: an agent cannot run it without a person's approval of the exact call.
    await assert.rejects(agent.mutation(api.assistant.propose, { title: "Dark mode", description: "x", requestIds: [requests[0].id] }), (e: any) => e.code === "FORBIDDEN" && /approval/.test(e.message));
    assert.equal(((await ada.query(api.features.list, {})) as any[]).length, 0, "nothing was added");

    // A person may call the same function directly (no approval needed for their own action).
    const { id } = (await t.as("lin", { tenant: (await join(t, tenant)) }).mutation(api.assistant.propose, { title: "Dark mode", description: "From requests", requestIds: [requests[0].id] })) as { id: string };
    assert.equal(((await ada.query(api.customers.inbox, {})) as any[])[0].featureId, id);
  } finally {
    await t.close();
  }
});

async function join(t: Awaited<ReturnType<typeof createTestApp>>, tenantId: string) {
  const tenancy = t.runtime.tenancy!;
  const ctx = await tenancy.context(tenantId, "ada");
  const { token } = await tenancy.invite({ ...ctx!, principalId: "ada" }, { email: "lin@example.com", role: "member" });
  await tenancy.accept(token, { id: "lin", type: "user", roles: ["person"] } as never, { allowAnyAddress: true });
  return tenantId;
}
