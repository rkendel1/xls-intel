/**
 * The tables of a workbook benchmark, from what was measured:
 *   node scripts/benchmark-report.ts benchmark/accounting docs/evaluation/accounting-results.md
 * reads manifest.json, results.json, before.json and review.json. The reading of them is docs/ACCOUNTING-BENCHMARK.md.
 *   node scripts/benchmark-report.ts <dir> <report.md> <run>
 * reads results-<run>.json and review-<run>.json instead, and compares with results.json: an earlier run is never replaced.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [dir, out, tag] = process.argv.slice(2), load = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8"));
const manifest = load("manifest.json"), about = load(tag ? `results-${tag}.json` : "results.json"), rows: any[] = about.workbooks, reviewFile = tag ? `review-${tag}.json` : "review.json", review = existsSync(join(dir, reviewFile)) ? load(reviewFile) : null;
const count = (xs: any[], f: (r: any) => boolean) => xs.filter(f).length;
const summary = (x: any) => ({
  note: `the run of ${x.at} at SI ${x.si} (\`${dir}/results.json\`).`, wouldBuild: count(x.workbooks, (r) => r.stage === "would build"), ownVerificationRefused: count(x.workbooks, (r) => r.application && !r.application.saved?.ok), ownVerificationAccepted: count(x.workbooks, (r) => Boolean(r.application?.saved?.ok)),
  acceptedButWrong: count(x.workbooks, (r) => r.application?.saved?.ok && r.application.outcome === "wrong when inputs change"), silent: x.workbooks.reduce((a: number, r: any) => a + (r.calculation?.silent ?? 0), 0), workbooksWithSilent: count(x.workbooks, (r) => r.calculation?.silent > 0),
});
const before = tag ? summary(load("results.json")) : load("before.json");
const by = new Map(rows.map((r) => [r.name, r])), all = manifest.entries.map((e: any) => ({ e, r: by.get(e.file)! }));
const missing = manifest.entries.filter((e: any) => !by.has(e.file)); if (missing.length) throw new Error(`${missing.length} workbooks in the manifest have no result`);
const n = (f: (x: any) => boolean) => all.filter(f).length, sum = (f: (r: any) => number) => rows.reduce((a, r) => a + f(r), 0);
const table = (head: string[], body: (string | number)[][]) => [`| ${head.join(" | ")} |`, `|${head.map((_, i) => (i ? "---:" : "---")).join("|")}|`, ...body.map((b) => `| ${b.join(" | ")} |`)].join("\n");

/** What stands between a workbook and an application, by capability. Read from its results; nothing is per workbook. */
const TOTALS = "keep totals and repeated headings apart from records", LAYOUT = "find the tables, blocks and labelled values it misses";
// These two only an owner can settle: the workbook does not say.
const MIXED = "an owner's answer: which rule holds for a column whose rows have several", MERGED = "an owner's answer: whether a value merged over several rows belongs to each";
export const blockers = (r: any): string[] => [...new Set([
  ...(r.process.blockedBy.includes("not-records") ? [TOTALS] : []), ...(["left-behind", "left-rows", "unread-table", "insufficient"].some((k) => r.process.blockedBy.includes(k)) ? [LAYOUT] : []),
  ...(r.process.blockedBy.includes("mixed-rule") ? [MIXED] : []), ...(r.process.blockedBy.includes("merged-rows") ? [MERGED] : []),
  ...Object.keys(r.calculation.needs), ...(r.calculation.differ_by["names that hold a formula"] ? ["names that hold a formula"] : []),
])];
const open = rows.filter((r) => r.reconstruction?.approval === "blocked" || r.stage === "no records found");
const needsOf = new Map(open.map((r) => [r.name, blockers(r)])), kinds = [...new Set([...needsOf.values()].flat())];
const cellsOf = (k: string) => sum((r) => r.calculation.needs[k] ?? 0);
const affects = kinds.map((k) => ({ k, w: open.filter((r) => needsOf.get(r.name)!.includes(k)).length, only: open.filter((r) => needsOf.get(r.name)!.length === 1 && needsOf.get(r.name)![0] === k).length, cells: cellsOf(k) })).sort((a, b) => b.w - a.w);
// Kinds of single result differ in formula, not in what SI would have to do: work a value out from records or other results.
const SINGLE = "work out single results: totals, tax, balances due, dates, and the same value shown again";
const GROUP: Record<string, string> = Object.fromEntries(["arithmetic between single results", "total of a column or section", "total across a row", "today and calendar dates", "a value shown again elsewhere", "grouped total"].map((k) => [k, SINGLE]));
const EVALUATE = "compute SUBTOTAL and names that hold a formula";
GROUP.SUBTOTAL = GROUP["names that hold a formula"] = EVALUATE;
const grouped = new Map([...needsOf].map(([w, ks]) => [w, [...new Set(ks.map((k) => GROUP[k] ?? k))]])), groups = [...new Set([...grouped.values()].flat())];
// Every combination is tried, so each row is the best set of its size, not a greedy guess.
const best: { size: number; set: string[]; freed: number }[] = [];
for (let mask = 1; mask < 1 << groups.length; mask++) {
  const set = groups.filter((_, i) => mask & (1 << i)), freed = [...grouped.values()].filter((ks) => ks.every((k) => set.includes(k))).length;
  if (!best[set.length] || freed > best[set.length].freed) best[set.length] = { size: set.length, set, freed };
}
const stage: Record<string, string> = { "not read": "not read", crashed: "crashed", "no records found": "refused: no records found", misread: "refused: totals read as records", "waits for an owner": "refused: cannot reproduce it all", "would build": "built" };
const app = (r: any) => (r.application ? r.application.outcome ?? `failed at ${r.application.failedAt}` : "—");
const families = [...new Set(manifest.entries.map((e: any) => e.family))] as string[];
const lines = [
  `# ${manifest.name}: benchmark results`, ``, ...(manifest.gap ? [manifest.gap, ``] : []),
  `Generated by \`scripts/benchmark-report.ts\` from \`${dir}\`. Measured ${about.at} at SI ${about.si}. What it means: [${manifest.doc ?? "ACCOUNTING-BENCHMARK.md"}](../${manifest.doc ?? "ACCOUNTING-BENCHMARK.md"}).`, ``,
  `## Funnel`, ``, table(["Step", "Workbooks"], [
    ["Discovered in the catalogue's search", manifest.discovered], ["Accessible, with a distinct file", new Set(manifest.entries.map((e: any) => e.sha256)).size], ["Read without error", n(({ r }) => r.ingestion.accepted)],
    ["Structure read with nothing SI knows it misread or left behind", n(({ r }) => r.ingestion.accepted && !r.process.blockedBy.some((k: string) => ["not-records", "left-behind", "left-rows", "unread-table", "insufficient"].includes(k)))],
    ["Reconstructable: every calculation reproduced, no blocking question", n(({ r }) => r.reconstruction?.approval === "may be approved")], ["Generated: built, own tests passing", n(({ r }) => r.application?.generated && r.application.tests.failed === 0)],
    ["Matches the workbook, by measurement", n(({ r }) => Boolean(r.application?.verified))], ["…of which it calculates something, tested with changed inputs", n(({ r }) => r.application?.outcome === "verified with changed inputs")],
    [`Carries everything in the workbook, by inspection${review ? ` (${Object.keys(review.applications).length} inspected)` : ""}`, review ? Object.values(review.applications).filter((x: any) => x.verdict === "faithful").length : "not inspected"],
  ]), ``,
  `## Before and after this work`, ``, `Before: ${before.note}`, ``, table(["", "Before", "After"], [
    ["SI would build without asking", before.wouldBuild, n(({ r }) => r.stage === "would build")], ["…and SI's own verification refused the result", before.ownVerificationRefused, n(({ r }) => r.application && !r.application.saved?.ok)],
    ["…and SI's own verification accepted it", before.ownVerificationAccepted, n(({ r }) => Boolean(r.application?.saved?.ok))], ["Accepted, but wrong when inputs change", before.acceptedButWrong, n(({ r }) => r.application?.saved?.ok && r.application.outcome === "wrong when inputs change")],
    ["Formula cells neither calculated nor mentioned", before.silent, sum((r) => r.calculation.silent)], ["Workbooks with such cells", before.workbooksWithSilent, n(({ r }) => r.calculation.silent > 0)],
  ]), ``,
  `## By family`, ``, manifest.families ?? `Families were assigned by reading each workbook's sheets and headings.`, ``,
  table(["Family", "Workbooks", "No records found", "Totals read as records", "Other refusal", "Built", "Matches"], families.map((f) => { const x = all.filter((y: any) => y.e.family === f), c = (g: (r: any) => boolean) => x.filter((y: any) => g(y.r)).length; return [f, x.length, c((r) => r.stage === "no records found"), c((r) => r.stage === "misread"), c((r) => r.stage === "waits for an owner"), c((r) => r.stage === "would build"), c((r) => Boolean(r.application?.verified))]; })), ``,
  `## Calculations`, ``, `${sum((r) => r.structure.formulas)} formula cells. ${sum((r) => r.calculation.compared)} could be recalculated and compared with the value Excel saved: ${sum((r) => r.calculation.matched)} match, ${sum((r) => r.calculation.differ)} differ. ${sum((r) => r.calculation.volatile)} depend on today's date and ${sum((r) => r.calculation.unsupportedCells)} use a function SI lacks. On visible sheets, ${sum((r) => r.calculation.calculated)} are calculated by the application SI specifies and ${sum((r) => r.calculation.blocking + r.calculation.asked)} are asked about.`, ``,
  table(["Formula family", "Formulas", "Workbooks"], Object.entries(rows.reduce((a: any, r) => { for (const [k, v] of Object.entries(r.structure.families)) { a[k] ??= [0, 0]; a[k][0] += v; a[k][1]++; } return a; }, {})).map(([k, [a, b]]: any) => [k, a, b]).sort((a: any, b: any) => b[2] - a[2])), ``,
  table(["Structure", "Workbooks"], ([["Excel tables", "tables"], ["Named ranges", "names"], ["Names that hold a formula, used by a cell", "namedFormulasUsed"], ["Formulas across sheets", "crossSheet"], ["Validation rules", "validations"], ["Conditional formats", "conditionalFormats"], ["Charts", "charts"], ["Pivot tables", "pivots"], ["Hidden sheets", "hidden"], ["Dynamic arrays", "dynamicArrays"], ["Links to other workbooks", "externalLinks"], ["Macros", "macros"]] as const).map(([l, k]) => [l, rows.filter((r) => r.structure[k]).length])), ``,
  `Functions SI lacks: ${Object.entries(rows.reduce((a: any, r) => { for (const f of r.calculation.unsupported) a[f] = (a[f] ?? 0) + 1; return a; }, {})).sort((a: any, b: any) => b[1] - a[1]).map(([k, v]) => `${k} (${v})`).join(", ")}. Values that differ, by what the formula needs: ${Object.entries(rows.reduce((a: any, r) => { for (const k of Object.keys(r.calculation.differ_by)) a[k] = (a[k] ?? 0) + 1; return a; }, {})).sort((a: any, b: any) => b[1] - a[1]).map(([k, v]) => `${k} (${v} workbooks)`).join(", ")}.`, ``,
  `## What SI is missing`, ``, `For the ${open.length} workbooks not built. A workbook usually needs several.`, ``, table(["Capability", "Workbooks that need it", "Need nothing else", "Formula cells"], affects.map((a) => [a.k, a.w, a.only, a.cells || "—"])), ``, `Grouped by what SI would have to learn:`, ``, table(["Capability", "Workbooks that need it"], groups.map((g) => [g, [...grouped.values()].filter((ks) => ks.includes(g)).length] as [string, number]).sort((a, b) => b[1] - a[1])), ``,
  `The best set of each size, over every combination. "Freed" means nothing listed above would still stand in the way: an upper bound, not a prediction, because fixing one thing can uncover another.`, ``,
  table(["Capabilities", "Freed at most"], best.filter((b) => b && b.size <= 8).map((b) => [`${b.size}: ${b.set.join("; ")}`, b.freed])), ``,
  `## The applications`, ``, table(["Workbook", "Values compared", "Inputs changed", "Values that moved", "Wrong", "By measurement", "By inspection"], all.filter(({ r }: any) => r.application).map(({ e, r }: any) => [`${e.id} ${e.title}`, r.application.changed?.compared ?? 0, r.application.changed?.inputs ?? 0, r.application.changed?.moved ?? 0, r.application.changed?.wrong ?? 0, app(r), `${review?.applications[e.id] ? `${review.applications[e.id].verdict}: ${review.applications[e.id].why}` : "not inspected"}`])), ``,
  `## Every workbook`, ``, `Formulas: total, calculated, and asked about. Questions: decisions that block, and all decisions. Inputs and outputs are what SI modelled.`, ``,
  table(["Workbook", "Family", "Sheets", "Formulas", "Calculated", "Asked", "Differ", "Inputs", "Outputs", "Blocking / all decisions", "Numbers with no place", "Result"], all.map(({ e, r }: any) => r.ingestion.accepted ? [`[${e.id}](${e.download}) ${e.title}`, e.family, r.structure.sheets, r.structure.formulas, r.calculation.calculated, r.calculation.blocking + r.calculation.asked, r.calculation.differ, r.process.inputs, r.process.outputs, `${r.process.decisions.blocks} / ${r.process.decisions.blocks + r.process.decisions.decide + r.process.decisions.confirm}`, r.process.numbersLost, r.application ? `built: ${app(r)}` : stage[r.stage]] : [`${e.id} ${e.title}`, e.family, "", "", "", "", "", "", "", "", "", `not read: ${r.ingestion.reason}`])), ``,
];
writeFileSync(out, lines.join("\n"));
console.log(lines.slice(0, 400).join("\n").split("## Every workbook")[0]);
