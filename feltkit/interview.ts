/**
 * The owner's interview: SI's open questions as decisions, one per root cause (assist/decisions.ts), and what the
 * owner decided. Deterministic, and complete without a model.
 *
 * The environment's model may be asked to reword the decisions (`reword`), when a person asks for it. What it returns
 * is checked inside the transaction that stores it (assist/wording.ts); anything that fails is dropped and SI's words
 * stand. It never supplies a choice, a consequence or an answer, and nothing here waits for it: with no model, a model
 * that fails, or one that returns nonsense, every decision can still be read and made.
 *
 * A decision answers the SI questions it covers, on the same records and by the same rules as answering them one by one
 * (analysis.ts `answer`), and records what was asked, in whose words, and which choice was made.
 */
import { fail, s } from "@feltdb/feltkit";
import { ref } from "@feltdb/feltkit/client";
import { answersFor, decisions, standing, type Decision } from "../assist/decisions.ts";
import { checkWording, parseWording, wordingInput, wordingRequest, type Wording } from "../assist/wording.ts";
import type { Reconstruction } from "../engine/model.ts";
import { analyses, app, questions, wordings } from "./app.js";
import { actorOf, getBlob, must, refreshSpec, remember, requireProject } from "./_si.js";

async function load(ctx: any, projectId: string) {
  const p = await requireProject(ctx, projectId);
  if (!p.analysisId) fail("FAILED_PRECONDITION", "This project has no analysis yet.");
  const analysis: any = must(await ctx.db.get(analyses, p.analysisId), "Analysis");
  const rec = await getBlob<Reconstruction>(ctx, projectId, analysis.reconstructionDigest);
  const records = (await ctx.db.find(questions, { analysisId: p.analysisId }, { limit: 1000 })) as any[];
  const runs = (await ctx.db.find(wordings, { analysisId: p.analysisId }, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 50 })) as any[];
  const worded = runs.find((r) => r.status === "worded");
  return { analysisId: p.analysisId as string, rec, ds: decisions(rec), records: new Map(records.map((q) => [q.key as string, q])), latest: runs[0] ?? null, worded: worded ?? null };
}

/** The words shown for a decision: a checked rewording if there is one, else SI's. */
function shown(d: Decision, run: any | null) {
  const w = (run?.accepted as Wording[] | undefined)?.find((x) => x.id === d.id);
  return w ? { observed: w.observed, ask: w.ask, matters: w.matters, wordedBy: `model:${run.model.provider}/${run.model.model}` } : { observed: d.observed, ask: d.ask, matters: d.matters, wordedBy: "si" };
}

export const get = app.query({
  access: "si.read",
  args: { projectId: s.string() },
  handler: async (ctx, { projectId }) => {
    const { ds, records, latest, worded } = await load(ctx, projectId);
    return {
      decisions: ds.map((d) => {
        const at = standing(d, (id) => records.get(id)?.answer);
        const last = d.covers.map((id) => records.get(id)?.answer).filter(Boolean).sort((a: any, b: any) => b.at - a.at)[0];
        return {
          id: d.id, kind: d.kind, level: d.level, ...shown(d, worded), own: { observed: d.observed, ask: d.ask, matters: d.matters },
          choices: d.choices.map(({ answers: _a, ...c }) => c), ifUnanswered: d.ifUnanswered, evidence: d.evidence,
          standing: { ...at, ...(at.state !== "open" && last ? { by: last.by, at: last.at, ...(last.via?.note ? { note: last.via.note } : {}) } : {}) },
          findings: d.covers.map((id) => records.get(id)).filter(Boolean),
        };
      }),
      wording: latest ? { status: latest.status, model: latest.model, proposed: latest.proposed, accepted: (latest.accepted as unknown[]).length, rejected: latest.rejected, ...(latest.error ? { error: latest.error } : {}), at: latest.createdAt } : null,
    };
  },
});

/** Make a decision: one of its choices, with the owner's words where the choice asks for them. */
export const decide = app.mutation({
  access: "si.write",
  args: { projectId: s.string(), decisionId: s.string({ maxLength: 300 }), choiceId: s.string({ maxLength: 60 }), note: s.optional(s.string({ maxLength: 1500 })) },
  handler: async (ctx, { projectId, decisionId, choiceId, note }) => {
    const { ds, records, worded } = await load(ctx, projectId);
    const d = must(ds.find((x) => x.id === decisionId), "Decision");
    const c = d.choices.find((x) => x.id === choiceId);
    if (!c) fail("INVALID_ARGUMENT", "That is not one of the choices.");
    if (c.note && !note?.trim()) fail("INVALID_ARGUMENT", `Say it in your words first: ${c.note}`);
    if (!c.note && note?.trim()) fail("INVALID_ARGUMENT", "This choice does not take a note.");
    const words = shown(d, worded), now = Date.now(), by = actorOf(ctx);
    const via = { decision: d.id, asked: words.ask, wordedBy: words.wordedBy, chose: c.label, effect: c.effect, ...(note?.trim() ? { note: note.trim() } : {}) };
    for (const [key, a] of Object.entries(answersFor(c, note))) {
      const q: any = must(records.get(key), "Question");
      await ctx.db.patch(questions, q.id, { answer: { ...a, by, at: now, via } });
    }
    await remember(ctx, projectId, "decision.made", { ...via, consequence: c.consequence, questions: d.covers, evidence: d.evidence });
    return refreshSpec(ctx, projectId);
  },
});

/** The model a rewording would run on, so a person knows before asking for it. FeltKit tells an action the provider and
 *  model; the endpoint is in the receipt afterwards, and in FeltKit's generation record for a call that failed. */
export const provider = app.action({
  access: "si.write",
  args: {},
  handler: async (ctx) => {
    const st = await ctx.model.status();
    return { ready: st.ready, provider: st.provider ?? null, model: st.model ?? null, ...(st.ready ? {} : { problem: st.problems.map((p) => p.message).join("; ") || "No model is configured." }) };
  },
});

export const basis = app.query({
  access: "si.write",
  visibility: "internal",
  args: { projectId: s.string() },
  handler: async (ctx, { projectId }) => { const { analysisId, rec, ds } = await load(ctx, projectId); return { analysisId, input: wordingInput(rec, ds) }; },
});

/** Ask the environment's model to reword the decisions. Always records the outcome, a failure included. */
export const reword = app.action({
  access: "si.write",
  args: { projectId: s.string() },
  handler: async (ctx, { projectId }) => {
    const b: any = await ctx.runQuery(ref<"query">("interview:basis"), { projectId });
    const st = await ctx.model.status();
    if (!st.ready) fail("FAILED_PRECONDITION", `No model is configured, so SI's own words stand: ${st.problems.map((p) => p.message).join("; ") || "set one with feltkit model set"}.`);
    let text = "", error: string | undefined;
    let model: Record<string, unknown> = { provider: st.provider ?? "unknown", model: st.model ?? "unknown" };
    try {
      const g = await ctx.model.generate({ messages: wordingRequest(b.input) as never, maxTokens: 24_000 });
      text = g.text ?? "";
      const r = g.receipt;
      model = { provider: r.provider, model: r.model, endpoint: r.endpoint, protocol: r.protocol, generationId: g.generationId, inputDigest: r.inputDigest, durationMs: r.durationMs, ...(r.usage.inputTokens !== null ? { inputTokens: r.usage.inputTokens } : {}), ...(r.usage.outputTokens !== null ? { outputTokens: r.usage.outputTokens } : {}) };
      if (g.finish !== "stop") error = `The model did not finish its answer (${g.finish}).`;
    } catch (e) {
      const x = e as Error & { details?: { generationId?: string } };
      error = x.message.slice(0, 1000);
      if (x.details?.generationId) model.generationId = x.details.generationId;
    }
    return ctx.runMutation(ref<"mutation">("interview:record"), { projectId, analysisId: b.analysisId, text: error ? "" : text.slice(0, 200_000), model: model as never, ...(error ? { error } : {}) });
  },
});

const modelRun = s.object({ provider: s.string(), model: s.string(), endpoint: s.optional(s.string()), protocol: s.optional(s.string()), generationId: s.optional(s.string()), inputDigest: s.optional(s.string()), durationMs: s.optional(s.number()), inputTokens: s.optional(s.number()), outputTokens: s.optional(s.number()) });

export const record = app.mutation({
  access: "si.write",
  visibility: "internal",
  args: { projectId: s.string(), analysisId: s.string(), text: s.string(), model: modelRun, error: s.optional(s.string()) },
  handler: async (ctx, { projectId, analysisId, text, model, error }) => {
    const { rec, ds, analysisId: current } = await load(ctx, projectId);
    if (current !== analysisId) fail("CONFLICT", "The workbook was analysed again meanwhile. Ask again.");
    const out = error ? null : parseWording(text);
    const checked = error ? { accepted: [], rejected: [], missing: [] } : checkWording(rec, ds, out);
    const why = error ?? (out ? (checked.accepted.length ? undefined : "None of what the model returned could be checked against the evidence.") : "The model's answer could not be read.");
    const id = await ctx.db.insert(wordings, { projectId, analysisId, status: why ? "failed" : "worded", proposed: out?.decisions.length ?? 0, accepted: checked.accepted, rejected: checked.rejected.map((r) => ({ id: r.id, reasons: r.reasons })), model, ...(why ? { error: why } : {}), createdBy: actorOf(ctx), createdAt: Date.now() });
    await remember(ctx, projectId, "interview.reworded", { wordingId: id, status: why ? "failed" : "worded", accepted: checked.accepted.length, rejected: checked.rejected.length, model, ...(why ? { error: why } : {}) });
    return { status: why ? "failed" : "worded", accepted: checked.accepted.length, rejected: checked.rejected.length, of: ds.length, ...(why ? { error: why } : {}) };
  },
});
