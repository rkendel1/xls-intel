/**
 * Approval: explicit, by a person allowed to approve (owner or admin), of one exact specification version (its
 * digest). Approval records the assumptions the approver accepts. A later version needs its own approval.
 */
import { fail, s } from "@feltdb/feltkit";
import type { ProcessSpec } from "../engine/spec.ts";
import { app, approvals, projects, specs } from "./app.js";
import { actorOf, getBlob, latestSpec, remember, requireProject } from "./_si.js";

export const approve = app.mutation({
  access: "si.approve",
  args: { projectId: s.string(), specVersion: s.integer(), specDigest: s.string(), acceptAssumptions: s.boolean(), statement: s.optional(s.string({ maxLength: 2000 })) },
  handler: async (ctx, { projectId, specVersion, specDigest, acceptAssumptions, statement }) => {
    const p = await requireProject(ctx, projectId);
    const me = ctx.auth.requirePrincipal();
    if (me.type !== "user") fail("FORBIDDEN", "Only a person can approve a specification.");
    const cur = await latestSpec(ctx, projectId);
    if (!cur || cur.version !== specVersion) fail("FAILED_PRECONDITION", `Version ${specVersion} is not the current specification${cur ? ` (version ${cur.version} is)` : ""}. Review the current version.`);
    if (cur.digest !== specDigest) fail("FAILED_PRECONDITION", "The specification changed since you reviewed it. Review it again.");
    if (cur.blocking.length) fail("FAILED_PRECONDITION", `Answer these first: ${cur.blocking.join(" · ")}`);
    const spec = await getBlob<ProcessSpec>(ctx, projectId, cur.blobDigest);
    const assumed = spec.assumptions.filter((a) => a.by === "assumption");
    if (assumed.length && !acceptAssumptions) fail("FAILED_PRECONDITION", `This version relies on ${assumed.length} assumption(s); accept them explicitly or answer the questions.`);
    const existing = await ctx.db.find(approvals, { projectId, specVersion }, { limit: 1 });
    if (existing.length) fail("CONFLICT", "This version is already approved.");
    const id = await ctx.db.insert(approvals, {
      projectId, specVersion, specDigest, approvedBy: actorOf(ctx), approvedAt: Date.now(),
      assumptions: spec.assumptions.map((a) => ({ question: a.question, resolution: a.resolution, by: a.by })),
      exceptions: spec.unresolved.map((u) => `${u.impact}: ${u.question}`),
      statement: statement?.trim() || `I approve version ${specVersion} of the ${spec.app.title} specification, including its assumptions.`,
    });
    await ctx.db.patch(specs, cur.id, { status: "approved" });
    await ctx.db.patch(projects, projectId, { approvedSpec: specVersion, status: p.status === "live" ? "live" : "approved", updatedAt: Date.now() });
    await remember(ctx, projectId, "spec.approved", { version: specVersion, digest: specDigest, assumptions: assumed.length });
    return id;
  },
});
