/**
 * Calculations that depend on the order of records (docs/ORDERED-CALCULATIONS.md): sorting (SORT, SORTBY) in both
 * spreadsheets' semantics, the check of values a Google Sheets formula spilled, and the refusal to translate a
 * calculation that carries results from one record to the next. Every workbook here is synthetic and built in the test.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import { evaluate, type Node, type Scalar, type Value } from "../engine/calc.ts";
import { parseFormula } from "../engine/formula.ts";
import { inspect } from "../engine/inspect.ts";
import { reconstruct, ORDERED_HOLD } from "../engine/reconstruct.ts";
import { buildSpec } from "../engine/spec.ts";
import { numToCol } from "../engine/refs.ts";

const NOW = Date.UTC(2026, 11, 1);

type Cell = string | number | null | { f: string; v: string | number };
function xlsx(sheets: Record<string, Cell[][]>, states: Record<string, string> = {}): Uint8Array {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const names = Object.keys(sheets);
  const sheetXml = (rows: Cell[][]) => `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((row, r) => `<row r="${r + 1}">${row.map((c, i) => {
    const ref = `${numToCol(i + 1)}${r + 1}`;
    if (c === null) return "";
    if (typeof c === "number") return `<c r="${ref}"><v>${c}</v></c>`;
    if (typeof c === "string") return `<c r="${ref}" t="inlineStr"><is><t>${esc(c)}</t></is></c>`;
    return typeof c.v === "number" ? `<c r="${ref}"><f>${esc(c.f)}</f><v>${c.v}</v></c>` : `<c r="${ref}" t="str"><f>${esc(c.f)}</f><v>${esc(c.v)}</v></c>`;
  }).join("")}</row>`).join("")}</sheetData></worksheet>`;
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`),
    "xl/workbook.xml": strToU8(`<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"${states[n] ? ` state="${states[n]}"` : ""}/>`).join("")}</sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`),
  };
  names.forEach((n, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(sheets[n])); });
  return zipSync(files);
}
/** A cell as Google Sheets exports a formula Excel lacks: wrapped so Excel shows the saved value. */
const google = (formula: string, v: string | number): Cell => ({ f: `IFERROR(__xludf.DUMMYFUNCTION("${formula.replace(/"/g, '""')}"),${typeof v === "number" ? v : `"${v}"`})`, v });
const spill = (v: string | number): Cell => ({ f: `IFERROR(__xludf.DUMMYFUNCTION("""COMPUTED_VALUE"""),${typeof v === "number" ? v : `"${v}"`})`, v });

// Evaluate a formula over named arrays, in one spreadsheet's semantics.
function calc(formula: string, names: Record<string, Value>, dialect?: "google-sheets"): Value {
  return evaluate(parseFormula(formula) as Node, { now: () => NOW, ...(dialect ? { dialect } : {}), resolve: (n) => (n.k === "name" ? names[n.name] ?? { err: "#NAME?" } : { err: "#REF!" }) });
}
const col = (v: Value, j = 0) => (v as Scalar[][]).map((r) => r[j]);

test("SORT and SORTBY: stable, blanks last, Excel's and Google's arguments kept apart", () => {
  const D: Scalar[][] = [[3, "c"], [1, "a"], [2, "b"], [null, "z"], [1, "A2"], ["x", "t"], [true, "l"]];
  // Excel: SORT(array, [index], [order 1|-1], [by_col]).
  assert.deepEqual(col(calc("SORT(D)", { D })), [1, 1, 2, 3, "x", true, null], "numbers, text, logicals; ties keep their order; blanks last");
  assert.deepEqual(col(calc("SORT(D)", { D }), 1), ["a", "A2", "b", "c", "t", "l", "z"]);
  assert.deepEqual(col(calc("SORT(D,1,-1)", { D })), [true, "x", 3, 2, 1, 1, null], "descending reverses the order, blanks stay last");
  assert.deepEqual(calc("SORT(D,1,0)", { D }), { err: "#VALUE!" }, "Excel accepts only 1 or -1");
  assert.deepEqual(calc("SORT(D,3)", { D }), { err: "#VALUE!" }, "no third column");
  assert.deepEqual(calc("SORT(R,1,1,TRUE)", { R: [[3, 1, 2], ["c", "a", "b"]] }), [[1, 2, 3], ["a", "b", "c"]], "by_col sorts columns");
  // Google Sheets: SORT(range, column, is_ascending, …): -1 is a TRUE value there, so it sorts ascending.
  assert.deepEqual(col(calc("SORT(D,1,-1)", { D }, "google-sheets")), [1, 1, 2, 3, "x", true, null]);
  assert.deepEqual(col(calc("SORT(D,1,FALSE)", { D }, "google-sheets")), [true, "x", 3, 2, 1, 1, null]);
  assert.deepEqual(col(calc("SORT(D,1,TRUE,2,FALSE)", { D }, "google-sheets"), 1), ["A2", "a", "b", "c", "t", "l", "z"], "a second key breaks ties");
  assert.deepEqual(col(calc("SORT(D,K,TRUE)", { D, K: [[7], [6], [5], [4], [3], [2], [1]] }, "google-sheets"), 1), ["l", "t", "A2", "z", "b", "a", "c"], "a key range beside the data");
  // SORTBY (Excel).
  assert.deepEqual(col(calc("SORTBY(D,K,-1)", { D, K: [[1], [2], [3], [4], [5], [6], [7]] }), 1), ["l", "t", "A2", "z", "b", "a", "c"]);
  assert.deepEqual(calc("SORTBY(D,K)", { D, K: [[1], [2]] }), { err: "#VALUE!" }, "keys must match the rows");
  // What a sorted list is used for: the n-th value of it, as INDEX reads a spilled range.
  assert.equal(calc("INDEX(SORT(K,1,-1),2)", { K: [[10], [40], [20]] }), 20);
});

const RATINGS: Cell[][] = [["Condition", "Rating"], ["Knee", 10], ["Back", 40], ["Ear", 20]];

test("a Google Sheets SORT is recomputed and every value it spilled is checked", () => {
  const Sorted: Cell[][] = [[google("SORT(Ratings!B2:B4, 1, FALSE)", 40), { f: "A1*2", v: 80 }], [spill(20)], [spill(10)]];
  const inv = inspect(xlsx({ Ratings: RATINGS, Sorted }, { Sorted: "hidden" }), "g.xlsx", { now: NOW });
  assert.equal(inv.workbook.producer, "google-sheets");
  assert.deepEqual(inv.recompute.unsupported, [], "SORT is evaluated");
  assert.deepEqual(inv.recompute.mismatched, []);
  assert.deepEqual(inv.recompute.spills, { anchors: 1, checked: 2, matched: 2, differ: [] });
  const rec = reconstruct(inv, { now: NOW });
  assert.ok(rec.findings.some((f) => f.title === "Spilled results recomputed" && /^2 of 2 values/.test(f.statement)));
  assert.ok(!rec.unknowns.some((u) => /SI cannot compute/.test(u.question)), "a formula SI computes is not asked about as uncomputable");
});

test("a SORT whose spill is blocked: the saved #REF! is the sheet's broken state, kept apart from what the formula gives", () => {
  const Sorted: Cell[][] = [[google("SORT(Ratings!B2:B4, 1, FALSE)", "#REF!")], ["typed over"], [null]];
  const inv = inspect(xlsx({ Ratings: RATINGS, Sorted }), "b.xlsx", { now: NOW });
  assert.deepEqual(inv.recompute.mismatched, [{ sheet: "Sorted", ref: "A1", cached: { err: "#REF!" }, computed: 40 }], "Google saves an error as text; it is read as the error");
  assert.deepEqual(inv.recompute.spills?.differ, [
    { sheet: "Sorted", ref: "A2", anchor: "A1", cached: "typed over", computed: 20, blocked: true },
    { sheet: "Sorted", ref: "A3", anchor: "A1", cached: null, computed: 10 },
  ]);
  const rec = reconstruct(inv, { now: NOW });
  assert.ok(rec.findings.some((f) => f.title === "Spilled results recomputed" && /Google could not spill there/.test(f.statement)));
});

// A table whose last column combines each record with the result of the record above (C3 = C2 + …): the order of
// the rows is part of the calculation.
const CHAIN: Cell[][] = [
  ["Condition", "Rating", "Combined"],
  ["Back", 40, { f: "B2", v: 40 }],
  ["Ear", 20, { f: "C2+B3*(100-C2)/100", v: 52 }],
  ["Knee", 10, { f: "C3+B4*(100-C3)/100", v: 56.8 }],
  ["Hip", 10, { f: "C4+B5*(100-C4)/100", v: 61.12 }],
];

test("a column that carries a result from the record above is refused, not kept as typed values", () => {
  const rec = reconstruct(inspect(xlsx({ Conditions: CHAIN }), "c.xlsx", { now: NOW }), { now: NOW });
  const q = rec.unknowns.find((u) => /^Combined \(=C2\+B3/.test(u.question));
  assert.ok(q, rec.unknowns.map((u) => u.question).join("\n"));
  assert.equal(q.impact, "critical");
  assert.equal(q.assumption, undefined, "no assumption is ever applied to it");
  assert.match(q.question, /it reads C2, 1 row\(s\) above in the same table/);
  assert.ok(!rec.model.entities[0].fields.find((f) => f.label === "Combined")?.calc, "no rule is invented for it");
  // It blocks approval until the owner answers; holding keeps it blocking; keeping the values is a recorded decision.
  assert.ok(buildSpec(rec).blocking.includes(q.question));
  assert.ok(buildSpec(rec, { answers: { [q.id]: { choice: ORDERED_HOLD } } }).blocking.includes(q.question));
  const kept = buildSpec(rec, { answers: { [q.id]: { choice: "Keep the values as they are; they are not recalculated" } } });
  assert.ok(!kept.blocking.includes(q.question));
  assert.ok(kept.spec.assumptions.some((a) => a.unknown === q.id && a.by === "answer" && /not recalculated/.test(a.resolution)));
});

test("running totals and n-th-largest lists are order-dependent too; an ordinary row formula is not", () => {
  const RUN: Cell[][] = [
    ["Item", "Amount", "Running", "Rank", "Double"],
    ["a", 5, { f: "SUM($B$2:B2)", v: 5 }, { f: "LARGE($B$2:$B$5,ROW()-1)", v: 9 }, { f: "B2*2", v: 10 }],
    ["b", 9, { f: "SUM($B$2:B3)", v: 14 }, { f: "LARGE($B$2:$B$5,ROW()-1)", v: 7 }, { f: "B3*2", v: 18 }],
    ["c", 7, { f: "SUM($B$2:B4)", v: 21 }, { f: "LARGE($B$2:$B$5,ROW()-1)", v: 5 }, { f: "B4*2", v: 14 }],
    ["d", 1, { f: "SUM($B$2:B5)", v: 22 }, { f: "LARGE($B$2:$B$5,ROW()-1)", v: 1 }, { f: "B5*2", v: 2 }],
  ];
  const inv = inspect(xlsx({ Items: RUN }), "r.xlsx", { now: NOW });
  assert.equal(inv.recompute.matched, inv.recompute.checked, "the workbook's own values reproduce");
  const rec = reconstruct(inv, { now: NOW });
  const ordered = rec.unknowns.filter((u) => /worked out in order/.test(u.question));
  assert.ok(ordered.some((u) => /^Running .*grows or shrinks with each row/.test(u.question)), ordered.map((u) => u.question).join("\n"));
  assert.ok(ordered.some((u) => /^Rank .*n-th largest/.test(u.question)), ordered.map((u) => u.question).join("\n"));
  assert.ok(!ordered.some((u) => /^Double/.test(u.question)));
  assert.ok(rec.model.entities[0].fields.find((f) => f.label === "Double")?.calc, "a row's own formula is still translated");
});

// ---- A calculator: inputs on a visible sheet, an ordered chain on a hidden one, the result shown beside the inputs ----
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";

const CALCULATOR = () => xlsx({
  Inputs: [
    ["Item", "Rating", null, "Combined"],
    ["a", 40, null, { f: "Calc!B5", v: 69 }],
    ["b", 30],
    ["c", 20],
    ["d", 10],
  ],
  Calc: [
    ["Sorted", "Running"],
    [{ f: "LARGE(Inputs!$B$2:$B$5,ROW()-1)", v: 40 }, { f: "A2", v: 40 }],
    [{ f: "LARGE(Inputs!$B$2:$B$5,ROW()-1)", v: 30 }, { f: "ROUND(B2+(100-B2)*A3/100,0)", v: 58 }],
    [{ f: "LARGE(Inputs!$B$2:$B$5,ROW()-1)", v: 20 }, { f: "ROUND(B3+(100-B3)*A4/100,0)", v: 66 }],
    [{ f: "LARGE(Inputs!$B$2:$B$5,ROW()-1)", v: 10 }, { f: "ROUND(B4+(100-B4)*A5/100,0)", v: 69 }],
  ],
}, { Calc: "hidden" });

test("a result shown to people that SI cannot model blocks approval; it is never dropped silently", () => {
  const inv = inspect(CALCULATOR(), "calc.xlsx", { now: NOW });
  assert.equal(inv.recompute.matched, inv.recompute.checked);
  const rec = reconstruct(inv, { now: NOW });
  const q = rec.unknowns.find((u) => /^Inputs shows results the application would not calculate: D2 \(Combined\)/.test(u.question));
  assert.ok(q, rec.unknowns.map((u) => u.question).join("\n"));
  assert.equal(q.impact, "critical");
  assert.match(q.question, /an n-th largest or smallest list in Calc \(column A\)/);
  assert.match(q.question, /values carried from row to row in Calc \(column B\)/);
  assert.ok(buildSpec(rec).blocking.includes(q.question));
});

/** Through SI's own backend: upload, the blocking question, approval refused, then each answer. A local workbook can be
 * run the same way (SI_LOCAL_WORKBOOK=/path/to.xlsx); nothing of it is written outside the temporary database. */
test("the backend refuses approval until the owner decides; holding keeps it refused", async () => {
  process.env.SI_DEPLOY_ROOT ??= mkdtempSync(join(tmpdir(), "si-test-"));
  const bytes = process.env.SI_LOCAL_WORKBOOK ? new Uint8Array(readFileSync(process.env.SI_LOCAL_WORKBOOK)) : CALCULATOR();
  const t = await createTestApp();
  try {
    const { id: tenant } = await t.provisionTenant("Acme", { id: "ada", roles: ["person"] });
    const ada = t.as({ id: "ada", roles: ["person"], displayName: "ada" }, { tenant });
    const projectId = (await ada.mutation(api.projects.create, { name: "Calculator" })) as string;
    await ada.mutation(api.workbooks.upload, { projectId, name: "calculator.xlsx", base64: Buffer.from(bytes).toString("base64") });
    await t.runtime.runServices();
    const spec = async () => ((await ada.query(api.projects.get, { id: projectId })) as any).spec;
    const qs = (await ada.query(api.analysis.questionsOf, { projectId })) as any[];
    const q = qs.find((x) => /shows results the application would not calculate/.test(x.question));
    assert.ok(q, qs.map((x) => x.question).join("\n"));
    if (process.env.SI_LOCAL_WORKBOOK) console.log(`[local workbook] ${qs.length} questions; blocking: ${(await spec()).blocking.length}\n${qs.map((x) => `- (${x.impact}) ${x.question}`).join("\n")}`);
    let s = await spec();
    await assert.rejects(ada.mutation(api.approvals.approve, { projectId, specVersion: s.version, specDigest: s.digest, acceptAssumptions: true }), { code: "FAILED_PRECONDITION" });
    await ada.mutation(api.analysis.answer, { projectId, questionId: q.id, choice: ORDERED_HOLD });
    s = await spec();
    assert.ok(s.blocking.includes(q.question), "holding keeps approval refused");
    await assert.rejects(ada.mutation(api.approvals.approve, { projectId, specVersion: s.version, specDigest: s.digest, acceptAssumptions: true }), { code: "FAILED_PRECONDITION" });
    await ada.mutation(api.analysis.answer, { projectId, questionId: q.id, choice: q.options[0] });
    s = await spec();
    assert.ok(!s.blocking.includes(q.question), "building without the results is the owner's recorded decision");
  } finally { await t.close(); }
});
