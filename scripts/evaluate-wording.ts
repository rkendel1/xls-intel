/**
 * What a model adds to the owner's interview, measured the same way every time on the five synthetic workbooks:
 *   raw        SI's questions, one per finding
 *   si         SI's decisions, grouped and worded without a model (assist/decisions.ts)
 *   <label>    the same decisions reworded by a model and checked (assist/wording.ts), one run per configuration
 *
 *   SI_ASSIST_LABEL=nebius SI_ASSIST_PROTOCOL=openai SI_ASSIST_ENDPOINT=<base url> SI_ASSIST_MODEL=<id> \
 *   SI_ASSIST_KEY=… node scripts/evaluate-wording.ts
 *
 * Without SI_ASSIST_LABEL only the first two are measured, and no network is used. Generation is AppPort Services'
 * `streamGeneration`, what FeltKit's ctx.model.generate runs. A failed call is a result and is written down as one.
 * Each label is kept in docs/evaluation/interview.json (or SI_EVAL_OUT) until it is run again; interview.md is
 * rewritten from it. Corpus only: invented data.
 *
 * The reading measures (words per question, spreadsheet terms) are counts, not a study: no owner took part.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { streamGeneration } from "@appport/services";
import { decisions, type Decision } from "../assist/decisions.ts";
import { checkWording, parseWording, wordingInput, wordingRequest } from "../assist/wording.ts";
import { inspect } from "../engine/inspect.ts";
import { reconstruct } from "../engine/reconstruct.ts";

const ROOT = join(import.meta.dirname, "..");
const OUT = process.env.SI_EVAL_OUT ?? join(ROOT, "docs", "evaluation");
const BOOKS = ["job-costing", "inventory-purchasing", "service-scheduling", "sales-commission", "ar-payments"];
const env = process.env, label = env.SI_ASSIST_LABEL;

const books = BOOKS.map((slug) => {
  const rec = reconstruct(inspect(new Uint8Array(readFileSync(join(ROOT, "corpus", `${slug}.xlsx`))), `${slug}.xlsx`));
  return { slug, rec, ds: decisions(rec) };
});
const TECH = /\b[A-Z]{1,3}\$?\d{1,5}\b|=\s*[A-Z]+\(|\b[A-Z]{3,}\(|#[A-Z]+[!?]/;
const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
const avg = (xs: number[]) => (xs.length ? Math.round((10 * xs.reduce((a, b) => a + b, 0)) / xs.length) / 10 : 0);
const reading = (texts: { observed: string; ask: string; matters: string }[]) => ({
  wordsPerQuestion: avg(texts.map((t) => words(t.ask))),
  wordsInAll: avg(texts.map((t) => words(`${t.observed} ${t.ask} ${t.matters}`))),
  withSpreadsheetTerms: texts.filter((t) => TECH.test(`${t.observed} ${t.ask} ${t.matters}`)).length,
});

const baseline = books.map(({ slug, rec, ds }) => {
  const covered = ds.flatMap((d) => d.covers), material = rec.unknowns.filter((u) => u.impact !== "minor");
  return {
    slug,
    raw: { questions: rec.unknowns.length, critical: rec.unknowns.filter((u) => u.impact === "critical").length, ...reading(rec.unknowns.map((u) => ({ observed: "", ask: u.question, matters: u.why }))) },
    si: {
      decisions: ds.length, needOwner: ds.filter((d) => d.level !== "confirm").length, blocking: ds.filter((d) => d.level === "blocks").length,
      coverage: new Set(covered).size / rec.unknowns.length, materialCovered: material.filter((u) => covered.includes(u.id)).length / Math.max(1, material.length),
      duplicated: covered.length - new Set(covered).size, ...reading(ds),
    },
  };
});

async function one({ slug, rec, ds }: (typeof books)[number]) {
  const t0 = Date.now();
  let text = "", finish = "", usage: unknown = null, error: string | null = null;
  try {
    const target = { provider: label!, model: env.SI_ASSIST_MODEL!, endpoint: env.SI_ASSIST_ENDPOINT!, credential: env.SI_ASSIST_KEY!, timeoutMs: 120_000 };
    const g = await streamGeneration(env.SI_ASSIST_PROTOCOL ?? "openai", target, { messages: wordingRequest(wordingInput(rec, ds)), maxTokens: 24_000 });
    ({ text, finish, usage } = g);
    if (finish !== "stop") error = `did not finish (${finish})`;
  } catch (e) { error = (e as Error).message; }
  const out = error ? null : parseWording(text);
  if (!error && !out) error = "the reply was not the JSON asked for";
  const c = out ? checkWording(rec, ds, out) : { accepted: [], rejected: [], missing: ds.map((d: Decision) => d.id) };
  return { slug, ms: Date.now() - t0, finish, usage, error, proposed: out?.decisions.length ?? 0, accepted: c.accepted.length, missing: c.missing.length, rejected: c.rejected.map((r) => ({ id: r.id, reasons: r.reasons, wording: r.wording })), ...reading(c.accepted), wordings: c.accepted };
}

const file = join(OUT, "interview.json");
const runs: Record<string, any> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).runs : {};
if (label) {
  for (const k of ["SI_ASSIST_ENDPOINT", "SI_ASSIST_MODEL", "SI_ASSIST_KEY"]) if (!env[k]) { console.error(`${k} is not set`); process.exit(2); }
  const results = await Promise.all(books.map(one));
  runs[label] = { protocol: env.SI_ASSIST_PROTOCOL ?? "openai", endpoint: env.SI_ASSIST_ENDPOINT, model: env.SI_ASSIST_MODEL, at: new Date().toISOString(), results };
  for (const r of results) console.log(`${label} ${r.slug}: ${r.accepted}/${r.proposed} accepted, ${r.rejected.length} rejected, ${r.missing} missing, ${r.ms} ms${r.error ? ` ERROR ${r.error}` : ""}`);
}
writeFileSync(file, `${JSON.stringify({ baseline, runs }, null, 2)}\n`);

const esc = (t: unknown) => String(t).replace(/\|/g, "\\|").replace(/\n/g, " ");
const sum = (f: (b: (typeof baseline)[number]) => number) => baseline.reduce((n, b) => n + f(b), 0);
const pct = (n: number) => `${Math.floor(100 * n)}%`;
const runSection = ([name, r]: [string, any]) => `### ${name}: \`${r.model}\` at \`${r.endpoint}\` (${r.at.slice(0, 10)})

| Workbook | Returned | Accepted | Rejected | Missing | Words per question | Time | Tokens in / out | Failure |
|---|---|---|---|---|---|---|---|---|
${r.results.map((x: any) => `| ${x.slug} | ${x.proposed} | ${x.accepted} | ${x.rejected.length} | ${x.missing} | ${x.accepted ? x.wordsPerQuestion : "—"} | ${(x.ms / 1000).toFixed(1)} s | ${x.usage?.inputTokens ?? "—"} / ${x.usage?.outputTokens ?? "—"} | ${x.error ? esc(x.error) : "none"} |`).join("\n")}
${r.results.some((x: any) => x.rejected.length) ? `\nRejected:\n\n${r.results.flatMap((x: any) => x.rejected.map((y: any) => `- ${x.slug}, \`${y.id}\`: ${esc(y.reasons.join("; "))}`)).join("\n")}\n` : ""}`;

const sideBySide = books.flatMap(({ slug, rec, ds }) => ds.filter((d) => d.level !== "confirm").slice(0, 3).map((d) => {
  const more = d.covers.length > 1 ? ` *(and ${d.covers.length - 1} more)*` : "";
  const reworded = Object.entries(runs).flatMap(([name, r]) => { const w = r.results.find((x: any) => x.slug === slug)?.wordings.find((x: any) => x.id === d.id); return w ? [`- ${name}: ${esc(`${w.observed} ${w.ask}`)}`] : []; });
  return [`**${slug}**, \`${d.kind}\`\n`, `- SI's finding: ${esc(rec.unknowns.find((u) => u.id === d.covers[0])!.question)}${more}`, `- Without a model: ${esc(`${d.observed} ${d.ask}`)}`, ...reworded, ""].join("\n");
})).join("\n");

const md = `# The owner's interview: with and without a model

Generated by \`scripts/evaluate-wording.ts\`. Five synthetic workbooks. No owner took part: the reading columns are
counts, an engineering measure and not a usability result.

## Without a model

| Workbook | SI's questions (critical) | Decisions | Need the owner (block) | Questions covered | Critical and material covered | Asked twice | Words per question, before → after | With cells or formulas, before → after |
|---|---|---|---|---|---|---|---|---|
${baseline.map((b) => `| ${b.slug} | ${b.raw.questions} (${b.raw.critical}) | ${b.si.decisions} | ${b.si.needOwner} (${b.si.blocking}) | ${pct(b.si.coverage)} | ${pct(b.si.materialCovered)} | ${b.si.duplicated} | ${b.raw.wordsPerQuestion} → ${b.si.wordsPerQuestion} | ${b.raw.withSpreadsheetTerms} → ${b.si.withSpreadsheetTerms} |`).join("\n")}
| **Total** | **${sum((b) => b.raw.questions)} (${sum((b) => b.raw.critical)})** | **${sum((b) => b.si.decisions)}** | **${sum((b) => b.si.needOwner)} (${sum((b) => b.si.blocking)})** | | | **${sum((b) => b.si.duplicated)}** | | **${sum((b) => b.raw.withSpreadsheetTerms)} → ${sum((b) => b.si.withSpreadsheetTerms)}** |

"Cells" is a pattern match, so it also counts codes in the data that look like a cell address (a customer C015).

## Reworded by a model, then checked

A model may only reword. The number of decisions, what they cover, their choices and consequences are the same as above
in every run. A rejected or missing rewording is shown in SI's own words.

${Object.entries(runs).map(runSection).join("\n") || "No model has been run.\n"}
## The same decisions, side by side

${sideBySide}`;
writeFileSync(join(OUT, "interview.md"), md);
console.log(`${sum((b) => b.raw.questions)} questions → ${sum((b) => b.si.decisions)} decisions, ${sum((b) => b.si.needOwner)} need the owner; wrote ${OUT}/interview.{json,md}`);
