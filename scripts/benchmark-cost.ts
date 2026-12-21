/**
 * What SI's one model call costs, and what it gets for it. Same five synthetic workbooks, prompt, limits and checker for
 * every model; each workbook is one call, as in the application, and nothing is retried, as in the application.
 *
 *   SI_ASSIST_LABEL=… SI_ASSIST_PROTOCOL=… SI_ASSIST_ENDPOINT=… SI_ASSIST_MODEL=… SI_ASSIST_KEY=… \
 *   node scripts/benchmark-cost.ts run <dir> [repeats, default 3]      one file per call in <dir>; none is overwritten
 *   node scripts/benchmark-cost.ts report <dir> [out dir]              cost.json and cost.md; no network
 *   node scripts/benchmark-cost.ts rescore <dir | .jsonl> <new dir> [git ref]   the same replies judged by today's checker, or by
 *                                                                      the one at a commit; no network, <dir> is only read
 *
 * Prices come from docs/evaluation/pricing.json, with their source and date. Calls keep the provider's raw usage.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { streamGeneration } from "@appport/services";
import { decisions } from "../assist/decisions.ts";
import { checkWording, parseWording, wordingInput, wordingRequest } from "../assist/wording.ts";
import { inspect } from "../engine/inspect.ts";
import { reconstruct } from "../engine/reconstruct.ts";
import { cost, median, normalize, rawUsage, recording, type Price, type Usage } from "./cost.ts";

const ROOT = join(import.meta.dirname, ".."), BOOKS = ["job-costing", "inventory-purchasing", "service-scheduling", "sales-commission", "ar-payments"];
const MAX_TOKENS = 24_000, TIMEOUT_MS = 120_000;
const sha = (t: string) => createHash("sha256").update(t).digest("hex").slice(0, 16);
const [mode, dir, extra] = process.argv.slice(2);
if (!["run", "report", "rescore"].includes(mode) || !dir || (mode === "rescore" && !extra)) { console.error("usage: benchmark-cost.ts run|report|rescore <dir> [repeats | out dir | new dir [git ref]]"); process.exit(2); }

export interface Call {
  label: string; protocol: string; endpoint: string; model: string; servedModel: string | null; workbook: string; repeat: number;
  at: string; ms: number; httpCalls: number; retries: number; status: number | null; finish: string; error: string | null;
  rawUsage: Record<string, unknown> | null; usage: Usage; receipt: { inputTokens: number | null; outputTokens: number | null } | null;
  promptDigest: string; checkerDigest: string; decisions: number; needOwner: number; proposed: number; accepted: number; acceptedNeedOwner: number;
  rejected: { id: string; reasons: string[] }[]; missing: number; reply: string;
}

if (mode === "run") {
  const env = process.env, label = env.SI_ASSIST_LABEL, protocol = env.SI_ASSIST_PROTOCOL ?? "openai", endpoint = env.SI_ASSIST_ENDPOINT, model = env.SI_ASSIST_MODEL, key = env.SI_ASSIST_KEY;
  if (!label || !endpoint || !model || !key) { console.error("SI_ASSIST_LABEL, _ENDPOINT, _MODEL and _KEY are needed"); process.exit(2); }
  mkdirSync(dir, { recursive: true });
  const checkerDigest = sha(["wording", "interview", "decisions"].map((f) => readFileSync(join(ROOT, "assist", `${f}.ts`), "utf8")).join("\0"));
  const books = BOOKS.map((slug) => {
    const rec = reconstruct(inspect(new Uint8Array(readFileSync(join(ROOT, "corpus", `${slug}.xlsx`))), `${slug}.xlsx`)), ds = decisions(rec);
    return { slug, rec, ds, messages: wordingRequest(wordingInput(rec, ds)) };
  });
  for (let repeat = 1; repeat <= Number(extra ?? 3); repeat++) await Promise.all(books.map(async ({ slug, rec, ds, messages }) => {
    const wire = recording(), at = new Date().toISOString(), t0 = performance.now();
    let text = "", finish = "", error: string | null = null, receipt: Call["receipt"] = null;
    try {
      const g = await streamGeneration(protocol, { provider: label, model, endpoint, credential: key, timeoutMs: TIMEOUT_MS, fetch: wire.fetch }, { messages, maxTokens: MAX_TOKENS });
      text = g.text; finish = g.finish; receipt = { inputTokens: g.usage.inputTokens, outputTokens: g.usage.outputTokens };
      if (finish !== "stop") error = `did not finish (${finish})`;
    } catch (e) { error = (e as Error).message.slice(0, 400); }
    const ms = Math.round(performance.now() - t0);
    const seen = rawUsage(protocol, (await Promise.all(wire.calls.map((c) => c.seen))).join("\n"));
    const out = error ? null : parseWording(text); if (!error && !out) error = "the reply was not the JSON asked for";
    const c = out ? checkWording(rec, ds, out) : { accepted: [], rejected: [], missing: ds.map((d) => d.id) };
    const need = new Set(ds.filter((d) => d.level !== "confirm").map((d) => d.id));
    const call: Call = {
      label, protocol, endpoint, model, servedModel: seen.model, workbook: slug, repeat, at, ms, httpCalls: wire.calls.length, retries: Math.max(0, wire.calls.length - 1), status: wire.calls.at(-1)?.status ?? null, finish, error,
      rawUsage: seen.usage, usage: normalize(protocol, seen.usage), receipt, promptDigest: sha(JSON.stringify(messages)), checkerDigest,
      decisions: ds.length, needOwner: need.size, proposed: out?.decisions.length ?? 0, accepted: c.accepted.length, acceptedNeedOwner: c.accepted.filter((a) => need.has(a.id)).length,
      rejected: c.rejected.map((r) => ({ id: r.id, reasons: r.reasons })), missing: c.missing.length, reply: text,
    };
    writeFileSync(join(dir, `${label}.${slug}.${repeat}.json`), `${JSON.stringify(call, null, 2)}\n`, { flag: "wx" });
    console.log(`${label} #${repeat} ${slug}: ${call.accepted}/${ds.length} accepted, ${ms} ms, in ${call.usage.input} (cached ${call.usage.cachedInput}) out ${call.usage.output} (reasoning ${call.usage.reasoning})${error ? ` ERROR ${error}` : ""}`);
  }));
  process.exit(0);
}

if (mode === "rescore") {
  const ref = process.argv[5], parts = ["wording", "interview", "decisions"], at = (f: string) => (ref ? execFileSync("git", ["show", `${ref}:assist/${f}.ts`], { cwd: ROOT, encoding: "utf8" }) : readFileSync(join(ROOT, "assist", `${f}.ts`), "utf8"));
  const source = parts.map(at), old = join(ROOT, "assist", `.wording-${process.pid}.ts`);
  // Only the check of a rewording may differ: with other decisions, or another prompt, old replies would answer another question.
  if (source[1] !== readFileSync(join(ROOT, "assist", "interview.ts"), "utf8") || source[2] !== readFileSync(join(ROOT, "assist", "decisions.ts"), "utf8")) { console.error("the decisions or the basic checks differ at that commit"); process.exit(1); }
  mkdirSync(extra, { recursive: true }); writeFileSync(old, source[0]);
  try {
    const { checkWording: check, wordingRequest: request }: typeof import("../assist/wording.ts") = await import(old);
    // A folder of calls, or one file with a call on each line, as committed with a report.
    const saved: Call[] = (dir.endsWith(".jsonl") ? readFileSync(dir, "utf8").trim().split("\n") : readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "cost.json").map((f) => readFileSync(join(dir, f), "utf8"))).map((x) => JSON.parse(x));
    for (const c of saved) {
      const f = `${c.label}.${c.workbook}.${c.repeat}.json`;
      const rec = reconstruct(inspect(new Uint8Array(readFileSync(join(ROOT, "corpus", `${c.workbook}.xlsx`))), `${c.workbook}.xlsx`)), ds = decisions(rec), need = new Set(ds.filter((d) => d.level !== "confirm").map((d) => d.id));
      if (sha(JSON.stringify(request(wordingInput(rec, ds)))) !== c.promptDigest) throw new Error(`${f} answered another prompt`);
      const out = c.error ? null : parseWording(c.reply), k = out ? check(rec, ds, out) : { accepted: [], rejected: [], missing: ds.map((d) => d.id) };
      writeFileSync(join(extra, f), `${JSON.stringify({ ...c, checkerDigest: sha(source.join("\0")), accepted: k.accepted.length, acceptedNeedOwner: k.accepted.filter((a) => need.has(a.id)).length, rejected: k.rejected.map((x) => ({ id: x.id, reasons: x.reasons })), missing: k.missing.length }, null, 2)}\n`, { flag: "wx" });
    }
  } finally { rmSync(old); }
  process.exit(0);
}

const calls: Call[] = readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "cost.json").map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
const pricing: { models: Record<string, Price & { provider: string }>; sources: { what: string; url: string; retrieved: string }[] } = JSON.parse(readFileSync(join(ROOT, "docs", "evaluation", "pricing.json"), "utf8"));
const labels = [...new Set(calls.map((c) => c.label))], base = "existing";

// The comparison is only one if everything but the model was the same.
const stop = (m: string) => { console.error(`not comparable: ${m}`); process.exit(1); };
if (new Set(calls.map((c) => c.checkerDigest)).size !== 1) stop("the checker changed between calls");
for (const w of BOOKS) if (new Set(calls.filter((c) => c.workbook === w).map((c) => c.promptDigest)).size !== 1) stop(`${w} was sent differently`);
const reps = new Set(labels.flatMap((l) => BOOKS.map((w) => calls.filter((c) => c.label === l && c.workbook === w).length)));
if (reps.size !== 1) stop("not every model ran every workbook equally often");
const repeats = [...reps][0];
for (const c of calls) if (c.receipt && c.protocol !== "anthropic" && (c.receipt.inputTokens !== c.usage.input || c.receipt.outputTokens !== c.usage.output)) stop(`usage and receipt differ in ${c.label} ${c.workbook}`);

const total = (xs: (number | null)[]) => (xs.some((x) => x === null) ? null : (xs as number[]).reduce((a, b) => a + b, 0));
const rows = labels.map((label) => {
  const cs = calls.filter((c) => c.label === label), p = pricing.models[cs[0].model]; if (!p) stop(`no price recorded for ${cs[0].model}`);
  const priced = cs.map((c) => cost(c.usage, p)), billed = total(priced.map((x) => x.billed)), cold = total(priced.map((x) => x.cold));
  const sum = (f: (c: Call) => number) => cs.reduce((n, c) => n + f(c), 0), tok = (k: keyof Usage) => total(cs.map((c) => c.usage[k]));
  const accepted = sum((c) => c.accepted), per = (n: number) => (cold === null || !n ? null : cold / n);
  const worded = cs.filter((c) => c.accepted > 0).length, most = cs.filter((c) => c.accepted >= 0.9 * c.decisions).length;
  const byRun = Array.from({ length: repeats }, (_, i) => cs.filter((c) => c.repeat === i + 1));
  return {
    label, provider: p.provider, model: cs[0].model, servedModel: [...new Set(cs.map((c) => c.servedModel))], price: p, calls: cs.length, httpCalls: sum((c) => c.httpCalls), retries: sum((c) => c.retries), failedCalls: cs.filter((c) => c.error).length, emptyInterviews: cs.length - worded,
    tokens: { input: tok("input"), cachedInput: tok("cachedInput"), uncachedInput: tok("uncachedInput"), output: tok("output"), reasoning: tok("reasoning"), total: tok("total") },
    billed, cold, perWorkbook: per(cs.length), perFive: per(repeats), perAccepted: per(accepted), perWorded: per(worded), perMostlyAccepted: per(most),
    accepted, of: sum((c) => c.decisions), acceptedNeedOwner: sum((c) => c.acceptedNeedOwner), needOwner: sum((c) => c.needOwner), worded, mostlyAccepted: most,
    acceptedByRun: byRun.map((r) => r.reduce((n, c) => n + c.accepted, 0)), coldByRun: byRun.map((r) => total(r.map((c) => cost(c.usage, p).cold))),
    ms: { median: median(cs.map((c) => c.ms)), min: Math.min(...cs.map((c) => c.ms)), max: Math.max(...cs.map((c) => c.ms)) },
    byWorkbook: BOOKS.map((w) => { const x = cs.filter((c) => c.workbook === w); const t = total(x.map((c) => cost(c.usage, p).cold)); return { workbook: w, cold: t === null ? null : t / x.length, accepted: x.map((c) => c.accepted), of: x[0].decisions }; }),
  };
}).sort((a, b) => (a.label === base ? -1 : b.label === base ? 1 : (b.accepted - a.accepted)));

const ref = rows.find((r) => r.label === base)!;
const usd = (x: number | null, d = 4) => (x === null ? "unavailable" : `$${x.toFixed(d)}`), n = (x: number | null) => (x === null ? "not reported" : Math.round(x).toLocaleString("en-US")), pct = (x: number) => `${(100 * x).toFixed(1)}%`, sec = (x: number) => `${(x / 1000).toFixed(1)}`;
const versus = (r: (typeof rows)[number]) => (r === ref ? "–" : r.perWorkbook === null || ref.perWorkbook === null ? "unavailable" : `${pct(1 - r.perWorkbook / ref.perWorkbook)} less`.replace(/^-(.*) less$/, "$1 more"));
const table = (head: string[], body: string[][]) => `| ${head.join(" | ")} |\n|${head.map(() => "---").join("|")}|\n${body.map((b) => `| ${b.join(" | ")} |`).join("\n")}`;
const reasonOf = (r: string) => (/application will do/.test(r) ? "says what the application will do" : /what comes next|what an answer does/.test(r) ? "promises what comes next or what an answer does" : /decision as made/.test(r) ? "treats the decision as made" : /leaves out what SI/.test(r) ? "leaves out what SI could not do" : /^drops/.test(r) ? "drops what the decision is about" : /^cites|none of its questions cite/.test(r) ? "unusable evidence reference" : /exactly one question|second question/.test(r) ? "not exactly one question" : /choices do not answer/.test(r) ? "question does not fit the choices" : /did not count|do not$|SI did not/.test(r) ? "number or name SI did not state" : /should not need to know/.test(r) ? "jargon or cell address" : "other");
const why = (label: string) => { const m = new Map<string, number>(); for (const c of calls.filter((x) => x.label === label)) for (const x of c.rejected) for (const k of new Set(x.reasons.map(reasonOf))) m.set(k, (m.get(k) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} (${v})`).join(", ") || "none"; };

const md = `# What the model call costs

Generated by \`scripts/benchmark-cost.ts\` from ${calls.length} real calls made ${calls.map((c) => c.at).sort()[0].slice(0, 16).replace("T", " ")} to ${calls.map((c) => c.at).sort().at(-1)!.slice(0, 16).replace("T", " ")} UTC: ${rows.length} models, five
synthetic workbooks, ${repeats} runs each. The script refuses to report unless prompt, checker and number of runs were the same for
every model. Token counts are the providers' own. Costs are those counts at the prices below; they were not compared with an invoice.

SI makes one call per workbook, only when a person asks, and does not retry. Costs are **without cache discounts**: what
a first interview costs. What these repeated runs would be billed, with caching, is listed separately.

## Result

${table(["Model", "Accepted", "Of the decisions that need the owner", "Cost per workbook", "All five", "Versus existing", "Per accepted rewording", "Median seconds (range)"],
  rows.map((r) => [`\`${r.model}\`${r === ref ? " (existing)" : ""}`, `${r.accepted} of ${r.of} (${pct(r.accepted / r.of)})`, `${r.acceptedNeedOwner} of ${r.needOwner} (${pct(r.acceptedNeedOwner / r.needOwner)})`, usd(r.perWorkbook), usd(r.perFive), versus(r), usd(r.perAccepted, 5), `${sec(r.ms.median)} (${sec(r.ms.min)}–${sec(r.ms.max)})`]))}

Cost per API call is the cost per workbook: one call each.

## Reliability

${table(["Model", "Calls", "Retries", "Failed calls", "Workbooks with nothing accepted", "Workbooks with 90% or more accepted", "Cost per workbook with something accepted", "Cost per workbook with 90% accepted", "Accepted, by run"],
  rows.map((r) => [`\`${r.model}\``, String(r.httpCalls), String(r.retries), String(r.failedCalls), `${r.emptyInterviews} of ${r.calls}`, `${r.mostlyAccepted} of ${r.calls}`, usd(r.perWorded), r.perMostlyAccepted === null ? "never happened" : usd(r.perMostlyAccepted), r.acceptedByRun.join(", ")]))}

A failed call is one that errored, was cut off, or returned something unreadable. SI calls an interview worded when at
least one rewording is accepted; the 90% column is this report's stricter measure. Rejections, by reason:

${rows.map((r) => `- \`${r.model}\`: ${why(r.label)}`).join("\n")}

## Tokens, as reported (${repeats} runs of five workbooks)

${table(["Model", "Input", "of which cached", "Output", "of which reasoning", "Total", "Billed with caching", "Without caching"],
  rows.map((r) => [`\`${r.model}\``, n(r.tokens.input), n(r.tokens.cachedInput), n(r.tokens.output), n(r.tokens.reasoning), n(r.tokens.total), usd(r.billed), usd(r.cold)]))}

"Not reported": at least one response left the figure out; it is not assumed to be zero. Reasoning is part of output and is billed as output.
The same text is a different number of tokens in each model.

## Prices (USD per million tokens)

${table(["Model", "Provider", "Input", "Cached input", "Output"], rows.map((r) => [`\`${r.model}\``, r.price.provider, usd(r.price.input, 2), r.price.cachedInput === null ? "none" : usd(r.price.cachedInput, 2), usd(r.price.output, 2)]))}

${pricing.sources.map((s) => `- ${s.what}: ${s.url} (retrieved ${s.retrieved})`).join("\n")}

## By workbook (mean cost; accepted in each run)

${table(["Workbook", ...rows.map((r) => `\`${r.model}\``)], BOOKS.map((w, i) => [w, ...rows.map((r) => `${usd(r.byWorkbook[i].cold)}; ${r.byWorkbook[i].accepted.join(", ")} of ${r.byWorkbook[i].of}`)]))}

## Projections, not measurements

Mean cost per workbook times the number of interviews. Assumes workbooks like these five (12 to 14 decisions), one
rewording each, today's prices, no caching, no retries, no volume discount, no tax.

${table(["Model", "100 interviews", "1,000", "10,000", "Difference from existing at 10,000"], rows.map((r) => [`\`${r.model}\``, ...[100, 1000, 10000].map((k) => usd(r.perWorkbook === null ? null : r.perWorkbook * k, 2)), r === ref || r.perWorkbook === null || ref.perWorkbook === null ? "–" : usd((ref.perWorkbook - r.perWorkbook) * 10000, 2)]))}
`;
const out = extra ?? dir;
writeFileSync(join(out, "cost.md"), md);
writeFileSync(join(out, "cost.json"), `${JSON.stringify({ repeats, checkerDigest: calls[0].checkerDigest, rows, pricing, calls: calls.map(({ reply: _reply, ...c }) => c) }, null, 1)}\n`);
console.log(md);
