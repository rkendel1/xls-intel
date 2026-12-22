/**
 * What SI makes of a folder of real workbooks, measured without an answer key (docs/ACCOUNTING-BENCHMARK.md):
 *
 *   node scripts/benchmark-workbooks.ts <folder> <outdir> [--jobs=4] [--only=<text>] [--no-build] [--si=<commit>]
 *
 * Every workbook goes through the product's own path: inspect, reconstruct, macros, coverage, specification, refusal.
 * One SI will not build without an owner's decision stops there: this script answers nothing for an owner. One it will
 * build goes through the whole factory, is verified against the workbook's saved values, and is then tested with
 * changed inputs: the numbers people type are changed in a copy of the workbook, LibreOffice (which shares no code with
 * SI) recalculates it, the same numbers are put into a fresh installation of the generated application, and every
 * calculated value is compared. A cell LibreOffice does not agree with Excel about before the change is left out.
 *
 * Keep the folder and <outdir> outside the repository. results.json holds counts, sheet names, cell addresses and
 * function names; details.json also holds questions and headings, which quote the workbooks.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { decisions } from "../assist/decisions.ts";
import { formulaFates, hiddenNeeds, lostNumbers, unusedHidden, type FormulaFate } from "../engine/coverage.ts";
import { inspect } from "../engine/inspect.ts";
import { understand } from "../engine/macro-evidence.ts";
import { planMigration } from "../engine/migrate.ts";
import { numToCol, parseCell, parseRange } from "../engine/refs.ts";
import { buildSpec, type ProcessSpec } from "../engine/spec.ts";
import type { Inventory } from "../engine/types.ts";
import { build, deploy, generate, GENERATOR, migrate, stop, testArtifact, verify, writeProject } from "../factory/pipeline.ts";

const FAMILY: Record<string, RegExp> = {
  aggregation: /^(SUM|SUBTOTAL|AVERAGE|COUNT|COUNTA|COUNTBLANK|MIN|MAX|LARGE|SMALL|AGGREGATE|PRODUCT|MEDIAN|RANK.*)$/,
  "conditional aggregation": /^(SUMIFS?|COUNTIFS?|AVERAGEIFS?|MAXIFS|MINIFS|SUMPRODUCT)$/,
  lookup: /^(VLOOKUP|HLOOKUP|XLOOKUP|LOOKUP|INDEX|MATCH|XMATCH|CHOOSE)$/, logic: /^(IF|IFS|AND|OR|NOT|SWITCH|IFERROR|IFNA|ISBLANK|ISNUMBER|ISERROR|ISTEXT)$/,
  rounding: /^(ROUND|ROUNDUP|ROUNDDOWN|MROUND|CEILING.*|FLOOR.*|INT|TRUNC)$/, date: /^(TODAY|NOW|DATE|YEAR|MONTH|DAY|EDATE|EOMONTH|WEEKDAY|WORKDAY|NETWORKDAYS|DAYS|DAYS360|DATEDIF|WEEKNUM|TIME)$/,
  text: /^(TEXT|CONCAT.*|TEXTJOIN|LEFT|RIGHT|MID|UPPER|LOWER|PROPER|TRIM|LEN|FIND|SEARCH|SUBSTITUTE|VALUE|REPT)$/, financial: /^(PMT|IPMT|PPMT|FV|PV|NPER|RATE|NPV|IRR|SLN|DB|DDB|SYD)$/, position: /^(ROW|COLUMN|ROWS|COLUMNS|OFFSET|INDIRECT|ADDRESS|HYPERLINK)$/,
};
const fn = (x: string) => x.replace(/^_xlfn\.(_xlws\.)?/i, "").toUpperCase();
/** What stopped a calculation, without quoting the workbook. */
const lacks = (x: string) => (/^[A-Z][A-Z0-9.]*$/.test(fn(x)) ? fn(x) : /^TEXT format/i.test(x) ? "a TEXT format" : /rows hidden while a filter/.test(x) ? "rows hidden while a filter is on" : /equally frequent/.test(x) ? "MODE with a tie" : /several sheets/.test(x) ? "the same cells on several sheets" : /date or time/.test(x) ? "text read as a date or time" : /name|refers|defined/.test(x) ? "a name that cannot be followed" : /another workbook/.test(x) ? "cells of another workbook" : "other");
const DYNAMIC = /^(FILTER|SORT|SORTBY|UNIQUE|SEQUENCE|LET|LAMBDA|VSTACK|HSTACK|TAKE|DROP|MAP|REDUCE|SCAN|BYROW|BYCOL|RANDARRAY|TOCOL|TOROW)$/;

/** Changes when the same engine would be described differently. 1: SUBTOTAL and named formulas are their own reasons. 2: SI
 *  computes both, so a formula is described by what it does through its names; hidden sheets are told apart by use. */
const EVALUATOR = 2;

/** Why one formula is not calculated: the first of these that applies. Read from the formula alone. */
function need(inv: Inventory, f: FormulaFate): string {
  const x = inv.formulas.find((y) => y.sheet === f.sheet && y.ref === f.ref)!, fns = x.functions.map(fn), written = x.asWritten ?? x.formula;
  if (fns.some((n) => DYNAMIC.test(n))) return "dynamic arrays";
  if (x.unresolved?.length) return "names and cells that cannot be followed";
  if (x.unsupported.length) return "other functions SI lacks";
  if (running(inv, x)) return "running balance or ordered steps";
  if (fns.some((n) => FAMILY.lookup.test(n))) return "lookup";
  if (fns.some((n) => FAMILY["conditional aggregation"].test(n))) return "grouped total";
  if (fns.some((n) => FAMILY.aggregation.test(n))) {
    const here = x.refs.filter((r) => r.sheet === f.sheet).map((r) => parseRange(r.range));
    return here.length && here.every((r) => r.start.row === f.row && r.end.row === f.row) ? "total across a row" : "total of a column or section";
  }
  if (fns.some((n) => FAMILY.date.test(n))) return "today and calendar dates";
  if (/^\s*[+(]*(?:(?:'[^']+'|[\w.]+)!)?\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?\)*\s*$/.test(x.formula) || /^\w+$/.test(written)) return "a value shown again elsewhere";
  return "arithmetic between single results";
}
/** A formula repeated down a column that reads that column in the row before it (or, in a table, does so by position). */
function running(inv: Inventory, x: Inventory["formulas"][number]) {
  const { row, col } = parseCell(x.ref), shape = (f: typeof x) => (f.asWritten ?? f.r1c1 ?? f.formula);
  const reads = x.refs.some((r) => { if (r.sheet !== x.sheet || r.range.includes(":")) return false; const a = parseCell(r.range); return a.row === row - 1 && a.col === col; }) || (x.functions.map(fn).some((n) => /^(ROW|OFFSET)$/.test(n)) && /\[|OFFSET/.test(x.asWritten ?? x.formula));
  return reads && inv.formulas.filter((f) => f.sheet === x.sheet && parseCell(f.ref).col === col && (f.r1c1 === x.r1c1 || shape(f) === shape(x))).length > 1;
}

function analyse(file: string) {
  const name = file.split("/").pop()!, bytes = new Uint8Array(readFileSync(file)), started = Date.now();
  let inv: Inventory, rec: ReturnType<typeof understand>["rec"];
  try { ({ inv, rec } = understand(bytes, name)); } catch (e) { return { row: { name, stage: "not read", ingestion: { accepted: false, bytes: bytes.length, reason: `${(e as Error).name}: ${(e as Error).message}`.slice(0, 300) } } }; }
  const { spec, digest, blocking } = buildSpec(rec), ds = decisions(rec), misread = rec.unknowns.filter((u) => u.affects.startsWith("rows:")), parts = Object.keys(unzipSync(bytes, { filter: (f) => !/\.(png|jpe?g|emf)$/i.test(f.name) }));
  // A total read as a record is not calculated, whatever its column does.
  const totals = new Set(misread.flatMap((u) => rec.evidence.filter((e) => u.evidence.includes(e.id)).flatMap((e) => e.range!.split(",").map((r) => `${e.sheet}!${parseCell(r).row}`))));
  const cells = formulaFates(inv, rec).map((c) => (totals.has(`${c.sheet}!${c.row}`) ? { ...c, fate: "blocking" as const } : c));
  const count = (f: (x: FormulaFate) => boolean) => cells.filter(f).length, uses = inv.formulas.flatMap((f) => [...new Set(f.functions.map(fn))]);
  const visible = cells.filter((c) => !c.hidden), missing = visible.filter((c) => c.fate !== "calculated" && !/^\s*(TRUE|FALSE)\(\)\s*$/i.test(c.formula));
  const needs: Record<string, number> = {};
  for (const c of missing) { const n = need(inv, c); needs[n] = (needs[n] ?? 0) + 1; }
  // Why a value SI works out differs from the one Excel saved.
  const differ: Record<string, number> = {};
  for (const x of inv.recompute.mismatched) { const c = cells.find((y) => y.sheet === x.sheet && y.ref === x.ref)!, n = need(inv, c); differ[n] = (differ[n] ?? 0) + 1; }
  const unused = new Set(unusedHidden(inv));
  const m = rec.model, rc = inv.recompute, lost = lostNumbers(inv, rec);
  const calcFields = m.entities.flatMap((e) => e.fields.filter((f) => f.calc)), named = inv.workbook.definedNames.filter((n) => !n.hidden && !/^_xlnm/.test(n.name));
  const byName = new Set(inv.formulas.flatMap((f) => f.names.map((n) => n.toLowerCase())));
  const row: any = {
    name, stage: m.insufficient ? "no records found" : misread.length ? "misread" : blocking.length ? "waits for an owner" : "would build",
    ingestion: { accepted: true, format: inv.source.format, bytes: bytes.length, ms: Date.now() - started, warnings: inv.workbook.warnings.length, parseErrors: inv.formulas.filter((f) => f.parseError).length },
    structure: {
      sheets: inv.sheets.length, hidden: inv.sheets.filter((s) => s.state !== "visible").length, tables: inv.sheets.reduce((n, s) => n + s.tables.length, 0), names: named.length, namesHoldingFormulas: named.filter((n) => !n.range).length, namedFormulasUsed: named.filter((n) => !n.range && byName.has(n.name.toLowerCase())).length,
      formulas: inv.formulas.length, families: Object.fromEntries(Object.entries(FAMILY).map(([k, re]) => [k, uses.filter((x) => re.test(x)).length]).filter(([, n]) => n)), crossSheet: inv.formulas.filter((f) => f.refs.some((r) => r.sheet !== f.sheet)).length,
      dynamicArrays: inv.formulas.filter((f) => f.functions.some((x) => DYNAMIC.test(fn(x)))).length, arrayFormulas: inv.sheets.reduce((n, s) => n + s.cells.filter((c) => c.array).length, 0), macros: inv.workbook.macros, externalLinks: inv.workbook.externalLinks,
      validations: inv.sheets.reduce((n, s) => n + s.validations.length, 0), conditionalFormats: inv.sheets.reduce((n, s) => n + s.conditionalFormats.length, 0), charts: parts.filter((p) => /^xl\/charts\/chart[^/]*\.xml$/.test(p)).length, pivots: parts.filter((p) => /^xl\/pivotTables\/pivotTable\d+\.xml$/.test(p)).length,
    },
    calculation: {
      compared: rc.checked, matched: rc.matched, differ: rc.mismatched.length, volatile: rc.volatile.length, unsupported: [...new Set(rc.unsupported.map((u) => lacks(u.fn)))].sort(), unsupportedCells: rc.unsupported.length,
      ordered: inv.formulas.filter((f) => running(inv, f)).length, savedErrors: inv.formulas.filter((f) => typeof f.cached === "object" && f.cached !== null).length,
      calculated: count((c) => !c.hidden && c.fate === "calculated"), blocking: count((c) => !c.hidden && c.fate === "blocking"), asked: count((c) => !c.hidden && c.fate === "asked"), silent: count((c) => !c.hidden && c.fate === "silent" && missing.includes(c)), hiddenNotCalculated: count((c) => c.hidden && c.fate !== "calculated"), hiddenNeeded: hiddenNeeds(inv, rec).reduce((n, h) => n + h.missing.length, 0), hiddenUnused: count((c) => unused.has(c.sheet)),
      needs, differ_by: differ, differs: rc.mismatched.slice(0, 5).map((x) => `${x.sheet}!${x.ref}`),
    },
    process: {
      records: m.entities.length, forms: m.entities.filter((e) => e.form).length, inputs: m.entities.flatMap((e) => e.fields.filter((f) => !f.calc)).length, settings: m.parameters.length, outputs: calcFields.length + m.reports.reduce((n, r) => n + r.outputs.length + r.rows.reduce((k, x) => k + x.metrics.length, 0), 0), reports: m.reports.length,
      workflows: m.workflows.length, dependencies: inv.dependencies.length, observed: rec.findings.filter((f) => f.classification === "OBSERVED").length, inferred: rec.findings.filter((f) => f.classification === "INFERRED").length, proposed: rec.findings.filter((f) => f.classification === "PROPOSED").length, numbersLost: lost.length,
      questions: rec.unknowns.length, critical: rec.unknowns.filter((u) => u.impact === "critical").length, decisions: { blocks: ds.filter((d) => d.level === "blocks").length, decide: ds.filter((d) => d.level === "decide").length, confirm: ds.filter((d) => d.level === "confirm").length }, blockedBy: [...new Set(ds.filter((d) => d.level === "blocks").map((d) => d.kind))],
    },
    reconstruction: { specification: !m.insufficient, approval: blocking.length ? "blocked" : "may be approved" },
  };
  const detail = { name, entities: spec.entities.map((e) => ({ label: e.label, sheet: e.source.sheet, rows: [e.source.firstDataRow, e.source.lastDataRow], form: Boolean(e.form), fields: e.fields.map((f) => `${f.label}:${f.type}${f.calc ? "=calc" : ""}`) })), reports: m.reports.map((r) => r.label), decisions: ds.map((d) => ({ kind: d.kind, level: d.level, observed: d.observed, ask: d.ask })), missing: missing.slice(0, 80).map((c) => `${c.sheet}!${c.ref} =${c.formula.slice(0, 120)} [${c.fate}] ${need(inv, c)}`), numbersLost: lost.slice(0, 40).map((x) => `${x.sheet}!${x.ref}`) };
  return { row, detail, inv, rec, spec, digest, blocking };
}

// ---- Changed inputs, recalculated by LibreOffice --------------------------------------------------------------------

/** Every number an application built from `spec` lets people type, with a different value for each. */
function changedInputs(inv: Inventory, spec: ProcessSpec): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of spec.entities) for (const f of e.fields) {
    if (f.calc || !f.source || f.source.fill || f.source.inline || f.enum || f.reference || f.name === e.idField || !["number", "integer", "currency", "percent"].includes(f.type)) continue;
    for (const k of e.copies ?? [{ sheet: e.source.sheet, rowOffset: 0 }]) for (const c of inv.sheets.find((s) => s.name === k.sheet)?.cells ?? []) {
      if (c.formula || typeof c.value !== "number") continue;
      const here = f.source.cell ? c.ref === `${numToCol(parseCell(f.source.cell).col)}${parseCell(f.source.cell).row + k.rowOffset}` : numToCol(c.col) === f.source.column && c.row >= e.source.firstDataRow + k.rowOffset && c.row <= e.source.lastDataRow + k.rowOffset;
      if (here) out.set(`${k.sheet}!${c.ref}`, f.type === "percent" ? c.value / 2 + 0.01 : Number.isInteger(c.value) ? c.value + 3 : Math.round(c.value * 1.1 * 1e4) / 1e4);
    }
    // A template's amounts are often empty: a number is typed into every record, or nothing would test their totals.
    const s = inv.sheets.find((x) => x.name === e.source.sheet)!, at = f.source.cell ? parseCell(f.source.cell) : null, col = at?.col ?? parseCell(`${f.source.column}1`).col, typed = (c: { row: number; col: number; value: unknown; formula?: string }) => c.value !== null && c.value !== "" && !c.formula;
    const within = (row: number) => (at ? row === at.row : row >= e.source.firstDataRow && row <= e.source.lastDataRow);
    if (e.copies || s.cells.some((c) => c.col === col && within(c.row) && c.value !== null && c.value !== "")) continue;
    const rows = at ? [at.row] : [...new Set(s.cells.filter((c) => within(c.row) && typed(c) && e.fields.some((x) => x.source && !x.source.fill && parseCell(`${x.source.column}1`).col === c.col)).map((c) => c.row))];
    for (const row of rows) out.set(`${s.name}!${numToCol(col)}${row}`, f.type === "percent" ? 0.1 + row / 1000 : 10 + row);
  }
  return out;
}

/** A copy with other inputs and no saved results, so whatever opens it has to calculate them. */
function withInputs(bytes: Uint8Array, inputs: Map<string, number>): Uint8Array {
  const zip = unzipSync(bytes), text = (p: string) => strFromU8(zip[p]);
  const rels = new Map([...text("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g)].map(([r]) => [/\bId="([^"]+)"/.exec(r)![1], /\bTarget="([^"]+)"/.exec(r)![1].replace(/^\/?(xl\/)?/, "xl/")]));
  const plain = (x: string) => x.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  for (const [tag] of text("xl/workbook.xml").matchAll(/<sheet\b[^>]*>/g)) {
    const sheet = plain(/\bname="([^"]*)"/.exec(tag)![1]), path = rels.get(/\br:id="([^"]+)"/.exec(tag)![1])!;
    if (!zip[path]) continue;
    zip[path] = strToU8(text(path).replace(/<c\b([^>]*?)(?<!\/)>([\s\S]*?)<\/c>/g, (all, attrs, body) => {
      if (/<f[\s>\/]/.test(body)) return `<c${attrs}>${body.replace(/<v>[\s\S]*?<\/v>/, "")}</c>`;
      const v = inputs.get(`${sheet}!${/\br="([^"]+)"/.exec(attrs)?.[1]}`);
      return v === undefined ? all : `<c${attrs}><v>${v}</v></c>`;
    }).replace(/<c\b([^>]*?)\/>/g, (all, attrs) => { const v = inputs.get(`${sheet}!${/\br="([^"]+)"/.exec(attrs)?.[1]}`); return v === undefined ? all : `<c${attrs.replace(/\bt="[^"]*"/, "")}><v>${v}</v></c>`; }));
  }
  return zipSync(zip);
}

function libreOffice(dir: string, files: string[]) {
  const out = join(dir, "calculated");
  const r = spawnSync("soffice", [`-env:UserInstallation=file://${join(dir, "profile")}`, "--headless", "--convert-to", "xlsx", "--outdir", out, ...files], { encoding: "utf8", timeout: 240_000 });
  if (r.status !== 0 || !existsSync(out)) throw new Error(`LibreOffice could not recalculate: ${(r.stderr || r.error?.message || "").slice(0, 300)}`);
}
const cellsOf = (file: string) => new Map<string, unknown>(inspect(new Uint8Array(readFileSync(file)), "calculated.xlsx").sheets.flatMap((s) => s.cells.map((c) => [`${s.name}!${c.ref}`, c.value] as const)));
const same = (a: unknown, b: unknown) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(b)) : (a ?? "") === (b ?? ""));

/** The error itself, not the stack under it. */
const reason = (out: string) => { const ls = out.split("\n"); return (ls.filter((l) => /error|cannot|failed|not allowed|invalid|must/i.test(l) && !/^\s*at /.test(l)).slice(0, 4).join("\n") || ls.slice(-8).join("\n")).slice(0, 700); };

async function factory(file: string, recalculated: string) {
  const { inv, rec, spec, digest } = analyse(file) as Required<ReturnType<typeof analyse>>;
  const out = mkdtempSync(join(tmpdir(), "si-bench-")), result: any = { generated: false, verified: false };
  try {
    const plan = planMigration(inv, rec, spec), dir = join(out, "source");
    const gen = generate(spec, plan, { specVersion: 1, specDigest: digest, generator: GENERATOR });
    writeProject(gen, dir);
    const b = build(dir, gen.appName);
    if (!b.ok) return { ...result, failedAt: "build", why: reason(b.evidence.at(-1)!.output) };
    const t = testArtifact(dir);
    result.tests = { passed: t.passed, failed: t.failed, failing: t.tests.filter((x) => !x.ok).map((x) => x.name) };
    result.generated = true;
    const run = async (p: typeof plan, state: string, tests?: typeof t) => { const dep = await deploy(b.artifact!, join(out, state), { owner: "owner" }); try { await migrate(dep, spec, p); return await verify(dep, spec, p, tests); } finally { stop(dep.pid); } };
    const rep = await run(plan, "saved", t);
    result.records = plan.records.length;
    result.saved = { ok: rep.ok, values: rep.items.filter((i) => i.ref && (i.kind === "calculation" || i.kind === "report")).length, ...rep.summary, critical: rep.critical.length, refs: rep.items.filter((i) => i.status === "difference" && i.ref).slice(0, 6).map((i) => i.ref) };
    result.why = rep.critical.slice(0, 4);

    // The same application, other numbers.
    const inputs = changedInputs(inv, spec), base = file.split("/").pop()!.replace(/\.[^.]+$/, "");
    const control = cellsOf(join(recalculated, `${base}.control.xlsx`)), changed = cellsOf(join(recalculated, `${base}.changed.xlsx`));
    // An empty cell the file does not store could not be typed into: neither side is given a value there.
    for (const [at, v] of inputs) if (!same(changed.get(at), v)) inputs.delete(at);
    const inv2 = structuredClone(inv);
    for (const at of inputs.keys()) { const [sheet, ref] = [at.slice(0, at.lastIndexOf("!")), at.slice(at.lastIndexOf("!") + 1)], s = inv2.sheets.find((x) => x.name === sheet)!; if (!s.cells.some((c) => c.ref === ref)) s.cells.push({ ref, ...parseCell(ref), value: null, format: "general" } as never); }
    for (const s of inv2.sheets) { for (const c of s.cells) { const at = `${s.name}!${c.ref}`; if (inputs.has(at)) c.value = inputs.get(at)!; else if (c.formula) c.value = (changed.get(at) ?? null) as typeof c.value; } for (const f of s.form ?? []) if (inputs.has(`${s.name}!${f.ref}`)) f.value = inputs.get(`${s.name}!${f.ref}`)!; }
    const plan2 = planMigration(inv2, rec, spec), was = new Map<string, unknown>(inv.formulas.map((f) => [`${f.sheet}!${f.ref}`, f.cached]));
    // A rule that depends on today's date cannot match the day the file was saved; LibreOffice and the application both work it out today.
    const daily = (ref: string) => !/\b(RAND|RANDBETWEEN|OFFSET|INDIRECT|NOW)\(/i.test(inv.formulas.find((f) => `${f.sheet}!${f.ref}` === ref)?.formula ?? "RAND()");
    const comparable = (x: { ref: string; volatile?: boolean; overridden?: boolean }) => !x.overridden && was.has(x.ref) && (x.volatile ? daily(x.ref) && control.has(x.ref) : same(control.get(x.ref), was.get(x.ref)));
    const all = plan2.expectations.length + plan2.reportExpectations.length;
    plan2.expectations = plan2.expectations.filter(comparable).map((x) => ({ ...x, volatile: false }));
    plan2.reportExpectations = plan2.reportExpectations.filter(comparable).map((x) => ({ ...x, volatile: undefined, workbook: changed.get(x.ref) as never }));
    const refs = [...plan2.expectations, ...plan2.reportExpectations].map((x) => x.ref);
    const moved = refs.filter((r) => !same(changed.get(r), control.get(r))).length;
    if (!inputs.size || !refs.length) result.changed = { inputs: inputs.size, compared: 0, notComparable: all, ok: null };
    else {
      const rep2 = await run(plan2, "changed"), items = rep2.items.filter((i) => i.ref && (i.kind === "calculation" || i.kind === "report"));
      const wrong = items.filter((i) => i.status !== "verified" && !same(i.actual, i.expected));
      result.changed = { inputs: inputs.size, compared: items.length, moved, wrong: wrong.length, notComparable: all - items.length, ok: rep2.ok && !wrong.length, refs: wrong.slice(0, 6).map((i) => i.ref) };
    }
    // Nothing calculated: records are kept, and that is all there was to check. Calculated but not comparable: not verified.
    const calculates = spec.entities.some((e) => e.fields.some((f) => f.calc)) || spec.reports.length > 0;
    result.outcome = !rep.ok || !t.ok ? "differs from the workbook" : !calculates ? "records only" : result.changed.ok === null ? "calculations could not be tested" : result.changed.ok ? "verified with changed inputs" : "wrong when inputs change";
    result.verified = result.outcome === "verified with changed inputs" || result.outcome === "records only";
  } catch (e) { result.failedAt = result.saved ? "changed inputs" : result.generated ? "import" : "generate"; result.why = (e as Error).message.slice(0, 500); } finally { rmSync(out, { recursive: true, force: true }); }
  return result;
}

const [folder, outdir, ...flags] = process.argv.slice(2);
const flag = (n: string) => flags.find((f) => f.startsWith(`--${n}=`))?.split("=")[1];
const say = async (x: unknown) => { await new Promise((sent) => process.stdout.write(`\u0001${JSON.stringify(x)}\n`, sent)); process.exit(0); };
if (folder === "--analyse") { const { row, detail } = analyse(outdir); await say({ row, detail }); }
if (folder === "--factory") await say(await factory(outdir, flags[0]));
if (!folder || !outdir) { console.error("usage: node scripts/benchmark-workbooks.ts <folder> <outdir> [--jobs=4] [--only=<text>] [--no-build]"); process.exit(2); }

const jobs = Number(flag("jobs") ?? 4);
async function each<T>(items: string[], args: (x: string) => string[], limit: number, lost: (why: string) => T): Promise<T[]> {
  const out: T[] = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: jobs }, async () => { for (let i = next++; i < items.length; i = next++) out[i] = await new Promise<T>((done) => {
    // One process each, with a time limit: a workbook that hangs or crashes costs only itself.
    const p = spawn(process.execPath, [import.meta.filename, ...args(items[i])], { timeout: limit }); let o = "", err = "";
    p.stdout.on("data", (d) => (o += d)); p.stderr.on("data", (d) => (err += d));
    p.on("close", (status, signal) => { const at = o.lastIndexOf("\u0001"); done(at >= 0 ? JSON.parse(o.slice(at + 1)) : lost(signal ? `stopped (${signal})` : `exit ${status}: ${err.slice(-400)}`)); });
  }); }));
  return out;
}
mkdirSync(outdir, { recursive: true });
const files = readdirSync(folder).filter((f) => /\.(xls[xm]|csv)$/i.test(f) && f.includes(flag("only") ?? "")).sort();
const read = await each(files, (f) => ["--analyse", join(folder, f)], 60_000, (why) => ({ row: { name: "", stage: "crashed", ingestion: { accepted: false, reason: why } } as any, detail: null as any }));
read.forEach((r, i) => (r.row.name = files[i]));
const ready = files.filter((_, i) => read[i].row.stage === "would build");
if (ready.length && !flags.includes("--no-build")) {
  const work = mkdtempSync(join(tmpdir(), "si-lo-"));
  try {
    const made = ready.flatMap((f) => { const bytes = new Uint8Array(readFileSync(join(folder, f))), a = analyse(join(folder, f)) as Required<ReturnType<typeof analyse>>, base = f.replace(/\.[^.]+$/, "");
      return ([["control", new Map()], ["changed", changedInputs(a.inv, a.spec)]] as const).map(([k, m]) => { const p = join(work, `${base}.${k}.xlsx`); writeFileSync(p, withInputs(bytes, m as Map<string, number>)); return p; }); });
    libreOffice(work, made);
    const built = await each(ready, (f) => ["--factory", join(folder, f), join(work, "calculated")], 300_000, (why) => ({ generated: false, verified: false, failedAt: "crashed", why }));
    ready.forEach((f, i) => { read[files.indexOf(f)].row.application = built[i]; });
  } finally { rmSync(work, { recursive: true, force: true }); }
}
writeFileSync(join(outdir, "results.json"), `{"at":${JSON.stringify(new Date().toISOString().slice(0, 10))},"si":${JSON.stringify(flag("si") ?? "not given")},"evaluator":${EVALUATOR},"workbooks":[\n${read.map((r) => JSON.stringify(r.row)).join(",\n")}\n]}\n`);
writeFileSync(join(outdir, "details.json"), JSON.stringify(read.map((r) => r.detail), null, 1) + "\n");
const by: Record<string, number> = {}; for (const r of read) by[r.row.stage] = (by[r.row.stage] ?? 0) + 1;
console.log({ workbooks: files.length, stages: by, generated: read.filter((r) => r.row.application?.generated).length, verified: read.filter((r) => r.row.application?.verified).length });
