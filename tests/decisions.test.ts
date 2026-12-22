/**
 * The owner's decisions (assist/decisions.ts), against the real engine and every workbook in the repository: nothing SI
 * asked is lost or asked twice, an owner is never shown a cell address or a formula, and every choice does exactly what
 * it says it does.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { answersFor, decisions, kindOf, standing, type Decision } from "../assist/decisions.ts";
import { understand } from "../engine/macro-evidence.ts";
import { planMigration } from "../engine/migrate.ts";
import { buildSpec } from "../engine/spec.ts";
import type { Unknown } from "../engine/model.ts";

const root = new URL("../", import.meta.url);
const files = ["corpus", "fixtures", "fixtures/shapes", "fixtures/macros"].flatMap((d) => readdirSync(new URL(`${d}/`, root)).filter((f) => /\.xls[xm]$/.test(f)).map((f) => `${d}/${f}`));
const books = files.map((f) => {
  const { inv, rec } = understand(new Uint8Array(readFileSync(new URL(f, root))), f.split("/").pop()!);
  return { f, inv, rec, ds: decisions(rec) };
});
const own = (d: Decision) => `${d.observed} ${d.ask} ${d.matters} ${d.choices.map((c) => `${c.label} ${c.consequence}`).join(" ")} ${d.ifUnanswered}`;

test("every SI question is in exactly one decision, and every kind of question the engine asks is known", () => {
  assert.ok(books.length > 15, "the corpus, the fixtures and the shapes");
  for (const { f, rec, ds } of books) {
    assert.deepEqual(ds.flatMap((d) => d.covers).sort(), rec.unknowns.map((u) => u.id).sort(), f);
    assert.deepEqual(rec.unknowns.filter((u) => !kindOf(u)).map((u) => u.question), [], `${f}: the engine asks something the decisions have no words for`);
    const ev = new Set(rec.evidence.map((e) => e.id));
    for (const d of ds) {
      assert.ok(d.evidence.length && d.evidence.every((e) => ev.has(e)), `${f} ${d.id} cites evidence that exists`);
      const critical = d.covers.some((id) => rec.unknowns.find((u) => u.id === id)!.impact === "critical");
      assert.equal(d.level === "blocks", critical, `${f} ${d.id}: a decision blocks exactly when a question it covers does`);
      if (critical && !["missing-results", "not-calculated", "not-records"].includes(d.kind)) assert.equal(d.covers.length, 1, "critical questions stand alone, but for one sheet's results and one table's formulas");
    }
  }
});

test("an owner reads no cell address, formula, function or engine term, and one question at a time", () => {
  for (const { f, ds, inv } of books) {
    // Codes from the data itself (C015, a customer) look like cells and are allowed; addresses SI cites are not.
    const data = new Set(inv.sheets.flatMap((sh) => sh.cells.map((c) => String(c.value))));
    for (const d of ds) {
      const text = own(d);
      const cells = (text.match(/\b[A-Z]{1,3}\d{1,5}\b/g) ?? []).filter((x) => ![...data].some((v) => v.includes(x)));
      assert.deepEqual(cells, [], `${f} ${d.id}: ${text}`);
      assert.doesNotMatch(text, /!\$?[A-Z]+\$?\d|=\s*[A-Z]+\(|VLOOKUP|R1C1|#REF|#NAME|undefined|NaN|\[object|\u0000/, `${f} ${d.id}: ${text}`);
      assert.ok(d.ask.endsWith("?") && (d.ask.match(/\?(?:\s|$)/g) ?? []).length === 1, d.ask);
      assert.ok(d.ask.length <= 200, d.ask);
    }
  }
});

test("every choice does what it claims: checked by applying it to the engine and the migration", () => {
  const seen = new Map<string, number>();
  for (const { f, inv, rec, ds } of books) {
    const run = (answers: Record<string, { choice?: string; text?: string }>) => {
      const b = buildSpec(rec, { answers });
      const { assumptions: _a, unresolved: _u, process: _p, migration: { decisions: _d, ...migration }, ...spec } = b.spec;
      const plan = planMigration(inv, rec, b.spec);
      return { spec: JSON.stringify({ ...spec, migration }), records: JSON.stringify(plan.records.map((r) => r.values)), flags: plan.records.flatMap((r) => r.flags), blocking: b.blocking, rows: plan.records.length, assumptions: b.spec.assumptions };
    };
    const base = run({});
    for (const d of ds) for (const c of d.choices) {
      const at = `${f} ${d.id} → ${c.id}`;
      const answers = answersFor(c, "In my own words");
      const got = run(answers);
      const differs = got.spec !== base.spec || got.records !== base.records || JSON.stringify(got.blocking) !== JSON.stringify(base.blocking);
      if (c.effect === "holds") assert.ok(got.blocking.length > 0, `${at} keeps the application unbuildable`);
      else assert.equal(differs, c.effect === "changes", `${at} says "${c.effect}"`);
      if (c.effect !== "holds") for (const id of d.covers) assert.ok(got.assumptions.some((x) => x.unknown === id && x.by === "answer"), `${at} is recorded on ${id}`);
      if (/flagged/.test(c.consequence)) assert.ok(got.flags.length > 0, `${at} promises a flag`);
      assert.equal(Boolean(c.note), Object.values(c.answers).some((a) => a.text?.includes("\u0000")), `${at} asks for words exactly when it uses them`);
      const st = standing(d, (id) => answers[id]);
      assert.deepEqual(st, { state: c.effect === "holds" ? "held" : "decided", choice: c.id }, `${at} reads back as itself`);
      seen.set(`${d.kind}/${c.id}`, (seen.get(`${d.kind}/${c.id}`) ?? 0) + 1);
    }
    assert.ok(ds.every((d) => standing(d, () => undefined).state === "open"));
  }
  for (const k of ["missing-results/hold", "typed-over/recalculate", "duplicate-id/same", "not-calculated/explain", "saved-differs/formula", "unlinked/mistake", "macros/hold", "macros/without", "macro-function/keep"]) assert.ok(seen.has(k), `${k} was exercised`);
});

test("one cause is one decision: a code missing from a list, a repeated identifier, several formulas in one table", () => {
  const of = (f: string) => books.find((b) => b.f === `corpus/${f}.xlsx`)!.ds;
  const prem = of("service-scheduling").filter((d) => d.kind === "unlinked" && /PREM/.test(d.observed));
  assert.equal(prem.length, 1);
  assert.equal(prem[0].covers.length, 2, "PREM is missing from Setup once, though two sheets use it");
  // Two visits are for C999: one finding, two records. A model reworded this correctly where SI's draft said "that record".
  assert.match(of("service-scheduling").find((d) => /C999/.test(d.observed))!.matters, /those records cannot/);
  assert.match(of("ar-payments").find((d) => /C015/.test(d.observed))!.matters, /that record cannot/);
  const dup = of("sales-commission").filter((d) => d.kind === "duplicate-id" || d.kind === "repeated-row");
  assert.equal(dup.length, 1, "rows that share an identifier and are identical are one question");
  assert.equal(dup[0].covers.length, 2);
  assert.equal(of("service-scheduling").find((d) => d.id === "not-calculated:schedule")!.covers.length, 7, "Interval and Unit are looked up through the name PlanTable, and are calculated");
});

test("a question this version has no words for is asked in SI's own, and a critical one is never settled by a remark", () => {
  const { rec } = books[0];
  const u: Unknown = { id: "uq_new", question: "Something new?", why: "Because.", impact: "critical", evidence: [rec.evidence[0].id], options: ["Go", "Wait"], holds: ["Wait"], affects: "x" };
  const d = decisions({ ...rec, unknowns: [u, { ...u, id: "uq_free", options: undefined, holds: undefined, impact: "material" }] });
  assert.deepEqual(d.map((x) => [x.ask, x.level]), [["Something new?", "blocks"], ["Something new?", "decide"]]);
  assert.deepEqual(d[0].choices.map((c) => [c.label, c.effect, Boolean(c.note)]), [["Go", "changes", false], ["Wait", "holds", false]]);
});
