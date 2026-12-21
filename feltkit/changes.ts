/**
 * Changes described in plain words. The environment's model interprets the description against the current
 * specification and proposes operations; SI checks each against a trial copy and records the proposal. Nothing is
 * changed until the owner accepts a proposal, which becomes an ordinary change request: a new draft specification
 * version, approved on its own, then generated, tested, rehearsed on a copy of the live data and verified.
 */
import { fail, s } from "@feltdb/feltkit";
import { ref } from "@feltdb/feltkit/client";
import { changeInput, changeRequest, checkChange, parseChange } from "../assist/change.ts";
import type { ChangeOp, ProcessSpec } from "../engine/spec.ts";
import { app, changeProposals } from "./app.js";
import { actorOf, getBlob, latestSpec, remember, requireProject } from "./_si.js";
import { recordChange } from "./specs.js";

const answer = s.object({ ask: s.string({ maxLength: 500 }), answer: s.string({ maxLength: 1000 }) });

/** What the model is shown: the latest specification, summarised (never the workbook). */
export const basis = app.query({
  access: "si.write",
  visibility: "internal",
  args: { projectId: s.string() },
  handler: async (ctx, { projectId }) => {
    await requireProject(ctx, projectId);
    const cur = await latestSpec(ctx, projectId);
    if (!cur) fail("FAILED_PRECONDITION", "There is no specification to change yet.");
    const spec = await getBlob<ProcessSpec>(ctx, projectId, cur.blobDigest);
    return { version: cur.version, digest: cur.digest, spec };
  },
});

export const propose = app.action({
  access: "si.write",
  args: { projectId: s.string(), description: s.string({ minLength: 3, maxLength: 4000 }), answers: s.optional(s.array(answer, { maxItems: 10 })) },
  handler: async (ctx, { projectId, description, answers }) => {
    const b: any = await ctx.runQuery(ref<"query">("changes:basis"), { projectId });
    const status = await ctx.model.status();
    if (!status.ready) fail("FAILED_PRECONDITION", `No model is configured for this environment: ${status.problems.map((p) => p.message).join("; ") || "set one with feltkit model set"}.`);
    let text = "", model = { provider: status.provider ?? "unknown", model: status.model ?? "unknown" } as { provider: string; model: string; generationId?: string }, error: string | undefined;
    try {
      const g = await ctx.model.generate({ messages: changeRequest(changeInput(b.spec), description, answers ?? []) as never, maxTokens: 8000 });
      text = g.text ?? "";
      model = { provider: g.receipt.provider, model: g.receipt.model, generationId: g.generationId };
    } catch (e) { error = (e as Error).message.slice(0, 2000); }
    const checked = checkChange(b.spec, error ? null : parseChange(text));
    return ctx.runMutation(ref<"mutation">("changes:record"), {
      projectId, description, answers: answers ?? [], basedOn: { version: b.version, digest: b.digest },
      // Failed: no answer, or none that could be read. A readable answer with no operations (a vague request) is a proposal
      // with questions and nothing to accept.
      status: error || (!checked.ops.length && !checked.questions.length && !checked.cannot.length) ? "failed" : "proposed",
      interpretation: checked.interpretation, impact: checked.impact, questions: checked.questions, ops: checked.ops, rejected: checked.rejected,
      changeSet: checked.changeSet, touches: checked.touches, cannot: checked.cannot, complete: checked.complete, model, ...(error ? { error } : {}),
    });
  },
});

export const record = app.mutation({
  access: "si.write",
  visibility: "internal",
  args: { projectId: s.string(), description: s.string(), answers: s.array(answer), basedOn: s.object({ version: s.integer(), digest: s.string() }), status: s.enum(["proposed", "failed"]), interpretation: s.string(), impact: s.array(s.string()), questions: s.unknown(), ops: s.unknown(), rejected: s.unknown(), changeSet: s.array(s.string()), touches: s.array(s.string()), cannot: s.array(s.string()), complete: s.boolean(), model: s.object({ provider: s.string(), model: s.string(), generationId: s.optional(s.string()) }), error: s.optional(s.string()) },
  handler: async (ctx, a) => {
    await requireProject(ctx, a.projectId);
    const id = await ctx.db.insert(changeProposals, { ...a, questions: a.questions as never, createdBy: actorOf(ctx), createdAt: Date.now() });
    await remember(ctx, a.projectId, "change.proposed", { proposalId: id, basedOn: a.basedOn, ops: (a.ops as unknown[]).length, rejected: (a.rejected as unknown[]).length, model: a.model });
    return { proposalId: id, status: a.status };
  },
});

export const list = app.query({
  access: "si.read",
  args: { projectId: s.string() },
  handler: async (ctx, { projectId }) => {
    await requireProject(ctx, projectId);
    return ctx.db.find(changeProposals, { projectId }, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 50 });
  },
});

/**
 * The owner accepts a proposal: its checked operations become a change request on the version it was based on. If the
 * specification moved on since, the proposal is refused (propose again against the new version): nothing is merged blind.
 */
export const accept = app.mutation({
  access: "si.write",
  args: { proposalId: s.string() },
  handler: async (ctx, { proposalId }) => {
    const p = await ctx.db.get(changeProposals, proposalId);
    if (!p) fail("NOT_FOUND", "Proposal not found.");
    if (p.status !== "proposed") fail("FAILED_PRECONDITION", `This proposal is ${p.status}.`);
    if (!p.complete) fail("FAILED_PRECONDITION", "This proposal has nothing SI could apply as it stands; answer its questions or describe the change again.");
    const cur = await latestSpec(ctx, p.projectId);
    if (!cur || cur.version !== p.basedOn.version || cur.digest !== p.basedOn.digest) fail("CONFLICT", `The specification changed since this proposal (it was based on version ${p.basedOn.version}). Describe the change again.`);
    const r = await recordChange(ctx, p.projectId, p.ops as ChangeOp[], `Described: ${p.description}`);
    await ctx.db.patch(changeProposals, proposalId, { status: "accepted", specVersion: r.version, decidedBy: actorOf(ctx), decidedAt: Date.now() });
    await remember(ctx, p.projectId, "change.proposal.accepted", { proposalId, specVersion: r.version });
    return r;
  },
});

export const reject = app.mutation({
  access: "si.write",
  args: { proposalId: s.string() },
  handler: async (ctx, { proposalId }) => {
    const p = await ctx.db.get(changeProposals, proposalId);
    if (!p) fail("NOT_FOUND", "Proposal not found.");
    if (p.status !== "proposed") fail("FAILED_PRECONDITION", `This proposal is ${p.status}.`);
    await ctx.db.patch(changeProposals, proposalId, { status: "rejected", decidedBy: actorOf(ctx), decidedAt: Date.now() });
    await remember(ctx, p.projectId, "change.proposal.rejected", { proposalId });
    return { ok: true };
  },
});
