/**
 * The understanding: findings by classification, the evidence behind each (down to cells), the open questions,
 * and the customer's decisions on proposals and answers. Every decision writes a new specification draft when it
 * changes the specification.
 */
import { fail, s } from "@feltdb/feltkit";
import { analyses, app, evidence, findings, questions } from "./app.js";
import { actorOf, getBlob, must, refreshSpec, remember, requireProject } from "./_si.js";

export const findingsOf = app.query({
  access: "si.read",
  args: { projectId: s.string(), classification: s.optional(s.enum(["OBSERVED", "INFERRED", "PROPOSED"])) },
  handler: async (ctx, { projectId, classification }) => {
    const p = await requireProject(ctx, projectId);
    if (!p.analysisId) return [];
    return ctx.db.find(findings, { analysisId: p.analysisId, ...(classification ? { classification } : {}) }, { limit: 2000 });
  },
});

export const evidenceFor = app.query({
  access: "si.read",
  args: { projectId: s.string(), keys: s.array(s.string(), { maxItems: 100 }) },
  handler: async (ctx, { projectId, keys }) => {
    const p = await requireProject(ctx, projectId);
    if (!p.analysisId) return [];
    const out = [];
    for (const key of keys) out.push(...(await ctx.db.find(evidence, { analysisId: p.analysisId, key }, { limit: 1 })));
    return out;
  },
});

export const questionsOf = app.query({
  access: "si.read",
  args: { projectId: s.string() },
  handler: async (ctx, { projectId }) => {
    const p = await requireProject(ctx, projectId);
    if (!p.analysisId) return [];
    const order = { critical: 0, material: 1, minor: 2 } as const;
    return (await ctx.db.find(questions, { analysisId: p.analysisId }, { limit: 1000 })).sort((a: any, b: any) => order[a.impact as keyof typeof order] - order[b.impact as keyof typeof order]);
  },
});

/** The workbook inventory (structure, formulas, recomputation): inspectable independently of any conclusion. */
export const inventory = app.query({
  access: "si.read",
  args: { projectId: s.string() },
  handler: async (ctx, { projectId }) => {
    const p = await requireProject(ctx, projectId);
    if (!p.analysisId) fail("FAILED_PRECONDITION", "No analysis yet.");
    const a = must(await ctx.db.get(analyses, p.analysisId), "Analysis");
    const inv: any = await getBlob(ctx, projectId, a.inventoryDigest);
    return {
      source: inv.source, workbook: inv.workbook, dependencies: inv.dependencies, recompute: inv.recompute,
      sheets: inv.sheets.map((s: any) => ({ name: s.name, state: s.state, usedRange: s.usedRange, cellCount: s.cellCount, formulaCount: s.formulaCount, merged: s.merged, validations: s.validations, conditionalFormats: s.conditionalFormats, tables: s.tables, regions: s.regions.map((r: any) => ({ range: r.range, rowCount: r.rowCount, columns: r.columns.map((c: any) => ({ letter: c.letter, header: c.header, format: c.format, counts: c.counts, formula: c.dominantFormula?.example ?? null })) })), labelled: s.labelled })),
      formulas: inv.formulas.slice(0, 2000).map((f: any) => ({ sheet: f.sheet, ref: f.ref, formula: f.formula, volatile: f.volatile, cached: f.cached })),
    };
  },
});

/** Accept or decline a proposed change. */
export const decide = app.mutation({
  access: "si.write",
  args: { projectId: s.string(), findingId: s.string(), accepted: s.boolean() },
  handler: async (ctx, { projectId, findingId, accepted }) => {
    await requireProject(ctx, projectId);
    const f = await ctx.db.get(findings, findingId);
    if (!f || f.projectId !== projectId || !f.proposal) fail("NOT_FOUND", "No such proposal.");
    await ctx.db.patch(findings, findingId, { decision: { accepted, by: actorOf(ctx), at: Date.now() } });
    await remember(ctx, projectId, accepted ? "proposal.accepted" : "proposal.declined", { title: f.title, key: f.proposal.key });
    return refreshSpec(ctx, projectId);
  },
});

/** Answer an open question (a choice it offers, free text, or both). */
export const answer = app.mutation({
  access: "si.write",
  args: { projectId: s.string(), questionId: s.string(), choice: s.optional(s.string({ maxLength: 500 })), text: s.optional(s.string({ maxLength: 2000 })) },
  handler: async (ctx, { projectId, questionId, choice, text }) => {
    await requireProject(ctx, projectId);
    const q = await ctx.db.get(questions, questionId);
    if (!q || q.projectId !== projectId) fail("NOT_FOUND", "No such question.");
    if (!choice && !text?.trim()) fail("INVALID_ARGUMENT", "Choose an option or write an answer.");
    if (choice && q.options && !q.options.includes(choice)) fail("INVALID_ARGUMENT", "That is not one of the options.");
    // A critical question decides whether anything may be built: only one of its options settles it, never a remark.
    if (!choice && q.impact === "critical" && q.options?.length) fail("INVALID_ARGUMENT", "This decides whether the application can be built: choose one of the options. You can add a remark to your choice.");
    await ctx.db.patch(questions, questionId, { answer: { ...(choice ? { choice } : {}), ...(text?.trim() ? { text: text.trim() } : {}), by: actorOf(ctx), at: Date.now() } });
    await remember(ctx, projectId, "question.answered", { question: q.question, choice: choice ?? null, text: text ?? null });
    return refreshSpec(ctx, projectId);
  },
});
