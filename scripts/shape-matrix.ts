// The workbook-shape matrix: every fixture in fixtures/shapes (built by fixtures/build_shapes.py, invented data only) is
// read, reconstructed, specified and, unless SI refuses to build it, generated, built, tested, run on a local AppBoundry
// runtime, migrated and verified against the workbook. Each shape states what a correct reading is; the matrix checks
// it. Writes docs/evaluation/shapes.json and docs/WORKBOOK-SHAPES.md (results section).
// Run: node scripts/shape-matrix.ts [--no-factory] [name ...]
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "../engine/inspect.ts";
import { reconstruct } from "../engine/reconstruct.ts";
import { buildSpec, type ProcessSpec } from "../engine/spec.ts";
import { planMigration, type MigrationPlan } from "../engine/migrate.ts";
import type { Reconstruction } from "../engine/model.ts";
import { build, deploy, generate, GENERATOR, migrate, stop, testArtifact, verify, writeProject } from "../factory/pipeline.ts";

type Check = (r: { rec: Reconstruction; spec: ProcessSpec; plan: MigrationPlan; blocking: string[] }) => string | true;
const ent = (spec: ProcessSpec, label: RegExp) => spec.entities.find((e) => label.test(e.label));
const records = (plan: MigrationPlan, name?: string) => plan.records.filter((r) => r.entity === name).length;
const unknown = (rec: Reconstruction, q: RegExp) => rec.unknowns.some((u) => q.test(u.question));
const need = (ok: boolean, why: string) => ok || why;

const SHAPES: { name: string; pattern: string; expect: string; checks: Check[] }[] = [
  { name: "flat-table", pattern: "Flat table", expect: "One list of customers keyed by Customer ID; the TRUE/FALSE column is data, not a rule.", checks: [
    ({ spec }) => need(spec.entities.length === 1 && spec.entities[0].idField === "customerId", "one entity keyed by Customer ID"),
    ({ spec }) => need(!spec.entities[0].fields.find((f) => f.name === "active")?.calc, "Active is a value, not a calculation"),
  ] },
  { name: "form", pattern: "Form", expect: "One expense-claim document type with its labelled fields and a Draft → Submitted → Approved lifecycle from the signature lines.", checks: [
    ({ spec }) => need(Boolean(ent(spec, /expense claim/i)?.form), "a form document"),
    ({ spec }) => need(spec.workflows.some((w) => /expenseClaim/.test(w.entity)), "a lifecycle from the sign-off lines"),
    ({ plan, spec }) => need(records(plan, ent(spec, /expense claim/i)?.name) === 1, "one document migrated"),
  ] },
  { name: "form-grid", pattern: "Form + grid", expect: "A timesheet document with lines (date, project, hours) that refer to Projects; Total Hours sums this timesheet's lines.", checks: [
    ({ spec }) => need(Boolean(ent(spec, /timesheet lines/i)?.partOf), "lines belong to the timesheet"),
    ({ spec }) => need(ent(spec, /timesheet lines/i)!.fields.some((f) => f.reference?.entity === "project"), "lines refer to projects"),
    ({ spec }) => need(/sum of Hours over this timesheet's lines/.test(JSON.stringify(ent(spec, /^Timesheet$/)?.fields.map((f) => f.calc?.explain))), "Total Hours over this timesheet's lines"),
  ] },
  { name: "register", pattern: "Transaction register", expect: "One list of payments, one record per row, dates as dates and amounts as numbers.", checks: [
    ({ spec }) => need(spec.entities.length === 1, "one entity"),
    ({ plan }) => need(plan.records.length === 6, "six payments migrated"),
    ({ spec }) => need(spec.entities[0].fields.find((f) => f.name === "date")?.type === "date", "Date is a date"),
  ] },
  { name: "header-detail", pattern: "Header + detail (invoice)", expect: "An invoice with lines; line total = quantity × unit price; subtotal over this invoice's lines; tax and total due from the subtotal.", checks: [
    ({ spec }) => need(Boolean(ent(spec, /invoice lines/i)?.partOf), "lines belong to the invoice"),
    ({ spec }) => need(Boolean(ent(spec, /^Invoice$/)?.fields.find((f) => f.name === "totalDue")?.calc), "Total Due is calculated"),
  ] },
  { name: "cross-sheet-lookup", pattern: "Cross-sheet lookup", expect: "Orders refer to Products; Unit Price is looked up from the product; Order Value = Quantity × Unit Price.", checks: [
    ({ spec }) => need(ent(spec, /orders/i)!.fields.some((f) => f.reference?.entity === "product"), "orders refer to products"),
    ({ spec }) => need(ent(spec, /orders/i)!.fields.find((f) => f.name === "unitPrice")?.calc?.expr.k === "lookup", "Unit Price is a lookup"),
  ] },
  { name: "summary-detail", pattern: "Summary + detail", expect: "Sales records, and a live report totalling sales and counting deals by region.", checks: [
    ({ spec }) => need(spec.entities.length === 1 && spec.reports.length === 1, "one entity and one report"),
    ({ spec }) => need(spec.reports[0].rows.length === 2, "a row per region"),
  ] },
  { name: "repeated-forms", pattern: "Repeated forms (one per sheet)", expect: "Week 1–3 are three documents of one kind, not three kinds: one document type, three records, 15 lines.", checks: [
    ({ spec }) => need(spec.entities.filter((e) => e.form).length === 1, "one document type"),
    ({ plan, spec }) => need(records(plan, spec.entities.find((e) => e.form)?.name) === 3, "three documents"),
    ({ plan, spec }) => need(records(plan, spec.entities.find((e) => e.partOf)?.name) === 15, "fifteen lines"),
  ] },
  { name: "repeated-forms-one-sheet", pattern: "Repeated forms (stacked on one sheet)", expect: "Two copies of the same form down one sheet are two documents of one kind, with their own lines.", checks: [
    ({ spec }) => need(spec.entities.filter((e) => e.form).length === 1 && !spec.entities.some((e) => /2$/.test(e.name)), "one document type, no duplicated fields"),
    ({ plan, spec }) => need(records(plan, spec.entities.find((e) => e.form)?.name) === 2, "two documents"),
    ({ plan, spec }) => need(records(plan, spec.entities.find((e) => e.partOf)?.name) === 6, "six lines"),
  ] },
  { name: "horizontal-grid", pattern: "Horizontal grid (days across columns)", expect: "A timesheet whose lines have one field per day; each line's total is the sum of its days; the days-across layout is reported and offered as a question.", checks: [
    ({ spec }) => need(ent(spec, /timesheet lines/i)?.fields.find((f) => f.name === "total")?.calc?.expr.k === "fn", "row total = sum of the day fields"),
    ({ spec }) => need(ent(spec, /timesheet lines/i)?.fields.find((f) => f.name === "sun")?.type === "number", "an empty day column is still a number"),
    ({ rec }) => need(unknown(rec, /across the columns/), "the layout is questioned, not silently reshaped"),
  ] },
  { name: "sparse-grid", pattern: "Sparse grid", expect: "A log whose blank cells stay blank; rows with only a date are still records.", checks: [
    ({ plan }) => need(plan.records.length === 6, "six records, blanks kept"),
  ] },
  { name: "mixed", pattern: "Mixed workbook", expect: "Timesheet (form + lines), Projects, Rates (looked up), and a By Project report, in one workbook.", checks: [
    ({ spec }) => need(spec.entities.length === 4 && spec.reports.length === 1, "four entities and one report"),
    ({ spec }) => need(ent(spec, /timesheet lines/i)?.fields.find((f) => f.name === "rate")?.calc?.expr.k === "lookup", "Rate is looked up"),
  ] },
  { name: "neg-notes-only", pattern: "Negative: prose only", expect: "Insufficient evidence: SI says so and refuses to build.", checks: [
    ({ blocking, rec }) => need(blocking.length > 0 && Boolean(rec.model.insufficient), "blocked as insufficient evidence"),
  ] },
  { name: "neg-numbers-only", pattern: "Negative: numbers without headers", expect: "Insufficient evidence: a block of numbers with no headers is not a table.", checks: [
    ({ blocking, rec }) => need(blocking.length > 0 && Boolean(rec.model.insufficient), "blocked as insufficient evidence"),
  ] },
  { name: "neg-one-note-and-table", pattern: "Negative: one note above a table", expect: "A single \"Note:\" line does not make a form: one stock list.", checks: [
    ({ spec }) => need(spec.entities.length === 1 && !spec.entities[0].form, "one list, not a form"),
  ] },
  { name: "amb-key-value-list", pattern: "Ambiguous: label/value pairs", expect: "Could be records or settings: SI asks instead of deciding, and says which reading it assumed.", checks: [
    ({ rec }) => need(unknown(rec, /list of records .* or one set of settings/), "asks records-or-settings"),
  ] },
];

const args = process.argv.slice(2);
const noFactory = args.includes("--no-factory");
const only = args.filter((a) => !a.startsWith("--"));
const results: unknown[] = [];
for (const shape of SHAPES.filter((s) => !only.length || only.includes(s.name))) {
  const file = `fixtures/shapes/${shape.name}.xlsx`;
  const inv = inspect(new Uint8Array(readFileSync(file)), `${shape.name}.xlsx`);
  const rec = reconstruct(inv, { now: 0 });
  const { spec, digest, blocking } = buildSpec(rec);
  const plan = planMigration(inv, rec, spec);
  const failed = shape.checks.map((c) => c({ rec, spec, plan, blocking })).filter((x): x is string => x !== true);
  const row: Record<string, unknown> = {
    name: shape.name, pattern: shape.pattern, expect: shape.expect, reading: failed.length ? "wrong" : "as expected", failed,
    purpose: rec.model.purpose, stats: rec.stats,
    entities: spec.entities.map((e) => `${e.label}${e.form ? " (document)" : e.partOf ? " (lines)" : ""}: ${e.fields.length} fields${e.fields.some((f) => f.calc) ? `, ${e.fields.filter((f) => f.calc).length} calculated` : ""}`),
    workflows: spec.workflows.map((w) => `${w.entity}: ${w.states.join(" → ")}`), reports: spec.reports.map((r) => r.label),
    unknowns: rec.unknowns.map((u) => `${u.impact}: ${u.question}`), blocking,
    migrated: plan.records.length, expectations: plan.expectations.length,
  };
  if (!blocking.length && !noFactory) {
    const out = mkdtempSync(join(tmpdir(), `shape-${shape.name}-`));
    try {
      const gen = generate(spec, plan, { specVersion: 1, specDigest: digest, generator: GENERATOR });
      const dir = join(out, "source");
      writeProject(gen, dir);
      const b = build(dir, gen.appName);
      row.build = b.ok;
      if (b.ok) {
        const t = testArtifact(dir);
        row.tests = `${t.passed} passed, ${t.failed} failed`;
        const dep = await deploy(b.artifact!, join(out, "state"), { owner: "owner" });
        try {
          const m = await migrate(dep, spec, plan);
          row.imported = m.map((x) => `${x.entity} ${x.added}${x.skipped ? ` (+${x.skipped} skipped)` : ""}`).join(", ");
          const rep = await verify(dep, spec, plan, t);
          row.verification = { ok: rep.ok, ...rep.summary, critical: rep.critical };
        } finally { stop(dep.pid); }
      } else row.buildError = b.evidence.at(-1)!.output.slice(-800);
    } catch (e) { row.factoryError = (e as Error).message; }
    finally { rmSync(out, { recursive: true, force: true }); }
  } else row.factory = blocking.length ? "not built: SI refused (insufficient evidence or a blocking question)" : "skipped (--no-factory)";
  results.push(row);
  console.log(shape.name.padEnd(26), row.reading, failed.join("; "), row.verification ? JSON.stringify(row.verification) : row.factory ?? row.buildError ?? row.factoryError ?? "");
}
if (!only.length) writeFileSync("docs/evaluation/shapes.json", JSON.stringify(results, null, 2) + "\n");
const bad = (results as { reading: string; verification?: { ok: boolean }; build?: boolean }[]).filter((r) => r.reading !== "as expected" || r.build === false || (r.verification && !r.verification.ok));
console.log(bad.length ? `MATRIX: ${bad.length} problem(s)` : "MATRIX OK");
process.exitCode = bad.length ? 1 : 0;
