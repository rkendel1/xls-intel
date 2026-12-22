/**
 * The deterministic engine, on the fixture workbook (made by fixtures/build_order_tracker.py and recalculated by
 * LibreOffice, so its cached values are an independent spreadsheet's results) and on hostile input.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";
import { inspect, sniff, WorkbookRejected } from "../engine/inspect.ts";
import { parseXml } from "../engine/xml.ts";
import { reconstruct } from "../engine/reconstruct.ts";
import { buildSpec, applyChange } from "../engine/spec.ts";
import { planMigration } from "../engine/migrate.ts";
import { Computer } from "../engine/runtime.ts";

const BYTES = new Uint8Array(readFileSync(new URL("../fixtures/order-tracker.xlsx", import.meta.url)));
const NOW = Date.UTC(2026, 11, 1);

test("inspection is complete, deterministic, and recomputes every non-volatile formula to the cached value", () => {
  const a = inspect(BYTES, "order-tracker.xlsx", { now: NOW });
  const b = inspect(BYTES, "order-tracker.xlsx", { now: NOW });
  assert.deepEqual(a, b, "same bytes, same inventory");
  assert.deepEqual(a.sheets.map((s) => [s.name, s.state ?? "visible"]).find(([n]) => n === "Settings"), ["Settings", "hidden"]);
  assert.ok(a.workbook.definedNames.some((n: any) => n.name === "TaxRate"));
  assert.equal(a.recompute.mismatched.length, 0, JSON.stringify(a.recompute.mismatched.slice(0, 3)));
  assert.equal(a.recompute.unsupported.length, 0);
  assert.ok(a.recompute.checked >= 100 && a.recompute.matched === a.recompute.checked);
  assert.ok(a.recompute.volatile.length > 0, "TODAY() is recognised as volatile, not compared");
  const orders = a.sheets.find((s) => s.name === "Orders")!;
  assert.ok((orders as any).validations?.length > 0, "data validation lists are read");
  assert.ok(a.sheets.some((s: any) => s.conditionalFormats?.length > 0), "conditional formatting is read");
  assert.ok(a.sheets.some((s: any) => s.merged?.length > 0), "merged cells are read");
});

test("reconstruction classifies findings, cites evidence, and finds the seeded anomalies", () => {
  const rec = reconstruct(inspect(BYTES, "order-tracker.xlsx", { now: NOW }), { now: NOW });
  const by = (c: string) => rec.findings.filter((f) => f.classification === c);
  assert.ok(by("OBSERVED").length > 0 && by("INFERRED").length > 0 && by("PROPOSED").length > 0);
  const ids = new Set(rec.evidence.map((e) => e.id));
  for (const f of rec.findings) for (const e of f.evidence) assert.ok(ids.has(e), `${f.title} cites ${e}, which exists`);
  assert.ok(by("OBSERVED").every((f) => f.source.startsWith("deterministic:")), "no model output is called observed");
  const all = rec.findings.map((f) => `${f.title} ${f.statement}`).join("\n");
  for (const [what, re] of [["duplicate id", /SO-1012/], ["orphan reference", /C099/], ["manual override", /override|hard-?coded|typed over/i], ["number stored as text", /text/i], ["missing status", /blank|empty|missing/i]] as const) assert.match(all, re, what);
  assert.ok(rec.unknowns.length > 0);
  assert.ok(rec.unknowns.every((u) => u.why && u.impact), "each unknown says why it matters");
  assert.ok(rec.unknowns.filter((u) => u.impact === "critical").every((u) => !u.assumption), "nothing is assumed for a critical unknown");
});

test("the specification is content-addressed; decisions change it; the runtime reproduces the workbook", () => {
  const inv = inspect(BYTES, "order-tracker.xlsx", { now: NOW });
  const rec = reconstruct(inv, { now: NOW });
  const one = buildSpec(rec), two = buildSpec(rec);
  assert.equal(one.digest, two.digest);
  const changed = buildSpec(rec, { changes: [{ op: "renameApp", title: "Orders" }] });
  assert.notEqual(changed.digest, one.digest);
  assert.throws(() => applyChange(one.spec, { op: "addField", entity: "nope", field: { name: "x", label: "X", type: "string" } } as any));
  const plan = planMigration(inv, rec, one.spec);
  let checked = 0;
  const data: Record<string, any[]> = {};
  for (const r of plan.records) (data[r.entity] ??= []).push({ id: `${r.entity}:${r.sourceRow}`, ...r.values });
  const params = Object.fromEntries(one.spec.parameters.map((p) => [p.name, p.value]));
  const c = new Computer(one.spec, data as any, params, NOW);
  for (const x of plan.expectations) {
    if (x.volatile || x.overridden) continue;
    const got = c.value(x.entity, data[x.entity]!.find((r) => r.id === `${x.entity}:${x.sourceRow}`), x.field);
    assert.ok(typeof x.workbook === "number" ? Math.abs(Number(got) - x.workbook) < 1e-9 : got === x.workbook, `${x.entity} row ${x.sourceRow} ${x.field}: ${got} vs ${x.workbook}`);
    checked++;
  }
  assert.ok(checked >= 90, `${checked} values checked`);
});

test("hostile and unsupported input is refused, never executed", () => {
  assert.equal(sniff(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), "a.xlsx"), "xls");
  const pdf = strToU8("%PDF-1.4\n4 0 obj << /Creator (Google Sheets) /Title () >> endobj\n");
  assert.equal(sniff(pdf, "x.gsheet"), "pdf");
  assert.throws(() => inspect(new Uint8Array(0), "x.gsheet"), (e: any) => e instanceof WorkbookRejected && e.code === "EMPTY" && /empty/.test(e.message));
  assert.throws(() => inspect(pdf, "x.gsheet"), (e: any) => e instanceof WorkbookRejected && /PDF/.test(e.message) && /Google Sheets printed it/.test(e.message) && /formulas/.test(e.message));
  const shortcut = strToU8('{"url": "https://docs.google.com/spreadsheets/d/EXAMPLE/edit", "doc_id": "EXAMPLE", "resource_key": ""}');
  assert.equal(sniff(shortcut, "x.gsheet"), "drive-shortcut");
  assert.throws(() => inspect(shortcut, "x.gsheet"), (e: any) => e instanceof WorkbookRejected && /shortcut/.test(e.message));
  assert.throws(() => parseXml('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><x>&a;</x>'), /DOCTYPE|ENTITY/i, "no XML entities (billion laughs / XXE)");
  const bomb = zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "xl/workbook.xml": new Uint8Array(LIMIT_PLUS()) }, { level: 9 });
  assert.throws(() => inspect(bomb, "bomb.xlsx"), (e: any) => e instanceof WorkbookRejected);
  const macro = zipSync({ "[Content_Types].xml": strToU8("<Types/>") });
  assert.throws(() => inspect(macro, "m.xlsm"), (e: any) => e instanceof WorkbookRejected, "a zip without a workbook is rejected");
  const inv = inspect(strToU8("Name,Formula\nA,=1+1\nB,@SUM(1)\nC,-2+3\n"), "x.csv");
  assert.equal(inv.formulas.length, 0, "nothing in a CSV becomes a formula");
  assert.ok(inv.workbook.warnings.some((w) => /formula|inject/i.test(w)), inv.workbook.warnings.join(" | "));
});
function LIMIT_PLUS() { return 210 * 1024 * 1024; }

// ---- Formula semantics, against Excel's documented behaviour (independent of any workbook) ---------------------------
import { evaluate, scalarOf, type Node, type Value } from "../engine/calc.ts";
import { parseFormula } from "../engine/formula.ts";
import { rewriteStructured } from "../engine/structured.ts";

/** A tiny grid: A1:C4 with a header row, for evaluating formulas the way a workbook check does. */
const GRID: Record<string, unknown[][]> = { S: [["Name", "Status", "Amount"], ["a", "Paid", 10], ["b", "Open", 20], ["c", "paid", 5]] };
const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 86_400_000 + 25569;
function calc(formula: string, now = Date.UTC(2026, 0, 15)): Value {
  const resolver = {
    now: () => now,
    resolve(n: Node, ev: (n: Node) => Value): Value {
      if (n.k !== "ref") return { err: "#NAME?" };
      const cell = (r: number, c: number) => (GRID.S[r - 1]?.[c - 1] ?? null) as any;
      if (!n.end) return cell(n.start.row, n.start.col);
      const out = [];
      for (let r = n.start.row; r <= n.end.row; r++) { const row = []; for (let c = n.start.col; c <= n.end.col; c++) row.push(cell(r, c)); out.push(row); }
      void ev; return out;
    },
    refer: (what: Node | string) => (typeof what === "string" ? parseFormula(what) as Node : what),
  };
  return evaluate(parseFormula(formula) as Node, resolver);
}

test("array semantics: operators and one-value functions apply element by element, as in SUMPRODUCT and array formulas", () => {
  assert.equal(scalarOf(calc('SUMPRODUCT((B2:B4="Paid")*C2:C4)')), 15, "comparison is case-insensitive; booleans multiply as 1/0");
  assert.equal(scalarOf(calc('SUMPRODUCT((UPPER(B2:B4)="PAID")*(C2:C4>6))')), 1, "UPPER over a range");
  assert.equal(scalarOf(calc("MAX(IF(B2:B4=\"Open\",C2:C4))")), 20, "an array IF");
  assert.equal(scalarOf(calc("SUMPRODUCT(COUNTIF(B2:B4,B2:B3))")), 3, "COUNTIF with several criteria: Paid (2, any case) + Open (1)");
  assert.equal(scalarOf(calc("SUM(OFFSET(C1,1,0,2,1))")), 30, "OFFSET of a reference");
  assert.equal(scalarOf(calc('SUM(INDIRECT("C"&2&":C"&4))')), 35, "INDIRECT of a text reference");
  assert.deepEqual(calc("ROW(C2:C4)-ROW(C2)+1"), [[1], [2], [3]]);
});

test("date and text functions follow Excel", () => {
  assert.equal(scalarOf(calc("EOMONTH(DATE(2026,1,31),1)")), day(2026, 2, 28));
  assert.equal(scalarOf(calc("EDATE(DATE(2026,1,31),1)")), day(2026, 2, 28), "EDATE clamps to the month's last day");
  assert.equal(scalarOf(calc("WEEKDAY(DATE(2026,1,4))")), 1, "4 Jan 2026 is a Sunday: 1 in the default system");
  assert.equal(scalarOf(calc("WEEKDAY(DATE(2026,1,4),2)")), 7);
  assert.equal(scalarOf(calc("WORKDAY(DATE(2026,1,2),3)")), day(2026, 1, 7), "Friday + 3 working days is Wednesday");
  assert.equal(scalarOf(calc("NETWORKDAYS(DATE(2026,1,1),DATE(2026,1,31))")), 22);
  assert.equal(scalarOf(calc('DATEDIF(DATE(2020,5,15),DATE(2026,1,14),"y")')), 5);
  assert.equal(scalarOf(calc('DATEDIF(DATE(2026,1,31),DATE(2026,3,1),"m")')), 1);
  assert.equal(scalarOf(calc('TEXT(DATE(2026,3,9),"yyyy-mm")')), "2026-03");
  assert.equal(scalarOf(calc('TEXT(DATE(2026,3,9),"mmm yy")')), "Mar 26");
  assert.equal(scalarOf(calc('TEXT(1234.5,"#,##0.00")')), "1,234.50");
  assert.equal(scalarOf(calc('TEXT(0.256,"0.0%")')), "25.6%");
  assert.equal(scalarOf(calc('TEXT("18/12/2026","yyyy-mm")')), "18/12/2026", "text that is not a number is returned as it is");
  assert.equal(scalarOf(calc('FIND("b","abcb",3)')), 4);
  assert.deepEqual(scalarOf(calc('FIND("B","abc")')), { err: "#VALUE!" }, "FIND is case-sensitive");
  assert.equal(scalarOf(calc('SEARCH("B*","aBcd")')), 2);
  assert.equal(scalarOf(calc("CEILING(7.1,0.5)")), 7.5);
  assert.equal(scalarOf(calc("FLOOR(7.9,2)")), 6);
  assert.equal(scalarOf(calc("SMALL(C2:C4,2)")), 10);
  assert.equal(scalarOf(calc("LARGE(C2:C4,1)")), 20);
  assert.deepEqual(calc("FREQUENCY(C2:C4,C2)"), [[2], [1]], "values at or below 10 (C2), then above");
});

test("structured table references become the ranges they denote", () => {
  const tables = [{ name: "tblItems", sheet: "Items", ref: "A1:D19", columns: ["SKU", "Description", "Unit Cost", "On Hand"] }, { name: "tblTot", sheet: "T", ref: "A1:B6", columns: ["K", "V"], totalsRowCount: 1 }];
  const at = { sheet: "Items", row: 5, col: 4 };
  assert.equal(rewriteStructured("SUM(tblItems[Unit Cost])", tables, at), "SUM('Items'!$C$2:$C$19)");
  assert.equal(rewriteStructured("tblItems[[#This Row],[SKU]]&\"x\"", tables, at), "'Items'!$A5&\"x\"");
  assert.equal(rewriteStructured("[@[Unit Cost]]*[@SKU]", tables, at), "'Items'!$C5*'Items'!$A5", "bare references use the table the formula is in");
  assert.equal(rewriteStructured("VLOOKUP(X1,tblItems,3,FALSE)", tables, { sheet: "Other", row: 1, col: 1 }), "VLOOKUP(X1,'Items'!$A$2:$D$19,3,FALSE)");
  assert.equal(rewriteStructured("COUNTA(tblItems[#All])", tables, at), "COUNTA('Items'!$A$1:$D$19)");
  assert.equal(rewriteStructured("tblItems[[#Headers],[SKU]:[Unit Cost]]", tables, at), "'Items'!$A$1:$C$1");
  assert.equal(rewriteStructured("SUM(tblTot[V])", tables, at), "SUM('T'!$B$2:$B$5)", "a totals row is not data");
  assert.equal(rewriteStructured('"tblItems[SKU]"&A1', tables, at), '"tblItems[SKU]"&A1', "text inside quotes is left alone");
  assert.throws(() => rewriteStructured("tblItems[Nope]", tables, at), /no column Nope/);
});

// ---- Reconstruction rules found by the corpus evaluation (docs/evaluation), each on a workbook built here ------------
import { numToCol } from "../engine/refs.ts";

/** A minimal .xlsx: each sheet is rows of cells; a string starting with "=" is a formula, given with its cached value. */
type Cell = string | number | null | { f: string; v: string | number };
function xlsx(sheets: Record<string, Cell[][]>, after: Record<string, string> = {}): Uint8Array {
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
    "xl/workbook.xml": strToU8(`<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`),
  };
  names.forEach((n, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(sheets[n]).replace("</worksheet>", `${after[n] ?? ""}</worksheet>`)); });
  return zipSync(files);
}

const PEOPLE: Cell[][] = [["Person ID", "Name", "Team"], ["P1", "Ada", "East"], ["P2", "Ben", "West"], ["P3", "Cy", "East"]];
const WORK: Cell[][] = [
  ["Person ID", "Quarter", "Hours", "Name", "Name again"],
  ["P1", "Q1", 10, { f: "_xlfn.XLOOKUP(A2,People!$A$2:$A$4,People!$B$2:$B$4,\"?\")", v: "Ada" }, { f: "INDEX(People!$B$2:$B$4,MATCH(A2,People!$A$2:$A$4,0))", v: "Ada" }],
  ["P1", "Q2", 12, { f: "_xlfn.XLOOKUP(A3,People!$A$2:$A$4,People!$B$2:$B$4,\"?\")", v: "Ada" }, { f: "INDEX(People!$B$2:$B$4,MATCH(A3,People!$A$2:$A$4,0))", v: "Ada" }],
  ["P2", "Q1", 7, { f: "_xlfn.XLOOKUP(A4,People!$A$2:$A$4,People!$B$2:$B$4,\"?\")", v: "Ben" }, { f: "INDEX(People!$B$2:$B$4,MATCH(A4,People!$A$2:$A$4,0))", v: "Ben" }],
  ["P2", "Q2", 9, { f: "_xlfn.XLOOKUP(A5,People!$A$2:$A$4,People!$B$2:$B$4,\"?\")", v: "Ben" }, { f: "INDEX(People!$B$2:$B$4,MATCH(A5,People!$A$2:$A$4,0))", v: "Ben" }],
  ["P2", "Q2", 9, { f: "_xlfn.XLOOKUP(A6,People!$A$2:$A$4,People!$B$2:$B$4,\"?\")", v: "Ben" }, { f: "INDEX(People!$B$2:$B$4,MATCH(A6,People!$A$2:$A$4,0))", v: "Ben" }],
];
const SUMMARY: Cell[][] = [
  ["Quarter", "Hours", "Share"],
  ["Q1", { f: "SUMIFS(Work!$C$2:$C$6,Work!$B$2:$B$6,A2)", v: 17 }, { f: "IFERROR(B2/$B$4,0)", v: 17 / 47 }],
  ["Q2", { f: "SUMIFS(Work!$C$2:$C$6,Work!$B$2:$B$6,A3)", v: 30 }, { f: "IFERROR(B3/$B$4,0)", v: 30 / 47 }],
  ["Total", { f: "SUM(B2:B3)", v: 47 }, { f: "IFERROR(B4/B4,0)", v: 1 }],
];

test("a trailing totals row is not a record; a grid computed from other sheets is a report", () => {
  const inv = inspect(xlsx({ People: PEOPLE, Work: WORK, Summary: SUMMARY }), "t.xlsx", { now: NOW });
  const region = inv.sheets.find((s) => s.name === "Summary")!.regions[0];
  assert.equal(region.totalsRow, 4, "SUM of the column above plus a ratio of the row's own totals: a totals row");
  assert.equal(region.lastDataRow, 3);
  const rec = reconstruct(inv, { now: NOW });
  assert.ok(!rec.model.entities.some((e) => e.source.sheet === "Summary"), "the summary grid is not a record type");
  const rep = rec.model.reports.find((r) => r.source.sheet === "Summary")!;
  assert.deepEqual(rep.rows.map((r) => r.label), ["Q1", "Q2"], "a share of the grand total keeps the grid a report");
});

test("a repeated ID column is not an identifier; XLOOKUP and INDEX/MATCH become lookups; identical rows are questioned", () => {
  const inv = inspect(xlsx({ People: PEOPLE, Work: WORK }), "t.xlsx", { now: NOW });
  const rec = reconstruct(inv, { now: NOW });
  const work = rec.model.entities.find((e) => e.source.sheet === "Work")!;
  assert.equal(work.idField, undefined, "Person ID repeats once per quarter: it refers to a person, it does not name the row");
  assert.equal(work.fields.find((f) => f.name === "personId")?.reference?.entity, rec.model.entities.find((e) => e.source.sheet === "People")!.name);
  const name = work.fields.find((f) => f.label === "Name")!, again = work.fields.find((f) => f.label === "Name again")!;
  assert.equal((name.calc?.expr as any)?.k, "fn", "XLOOKUP with an if-not-found value: IFNA around a lookup");
  assert.equal((name.calc?.expr as any)?.args?.[0]?.k, "lookup");
  assert.equal((again.calc?.expr as any)?.k, "lookup", "INDEX/MATCH exact: a lookup");
  assert.ok(rec.findings.some((f) => f.title === "Work row 6 repeats row 5"), rec.findings.map((f) => f.title).join(" | "));
  assert.ok(rec.unknowns.some((u) => /rows 5 and 6 are identical/.test(u.question)));
});

test("one category typed several ways and numbers typed with separators are reported, with honest consequences", () => {
  const rows: Cell[][] = [["Invoice", "Status", "Amount"], ["I1", "Paid", 100], ["I2", "paid", 200], ["I3", "Open", "7,001.50"], ["I4", "Paid ", 50], ["I5", "Open", 75]];
  const inv = inspect(xlsx({ Invoices: rows }), "t.xlsx", { now: NOW });
  const cols = inv.sheets[0].regions[0].columns;
  assert.deepEqual(cols.find((c) => c.header === "Amount")!.numericText, ["C4"], "thousands separators are read as a number");
  assert.deepEqual(cols.find((c) => c.header === "Status")!.spellings, [{ value: "Paid", variants: [{ text: "paid", refs: ["B3"] }, { text: "Paid ", refs: ["B5"] }] }]);
  const rec = reconstruct(inv, { now: NOW });
  const text = rec.findings.find((f) => f.title === "Amount in C4 is a number stored as text")!;
  assert.match(text.statement, /skip text/, "SUMIFS ignores text: the finding must not claim formulas still use it");
  assert.ok(rec.findings.some((f) => f.title === 'Status "Paid" is typed 3 ways'));
});

test("Google Sheets exports: the wrapper is removed, Google's own formula is kept, and nothing is proven by the fallback", () => {
  const wrap = (orig: string, v: string) => ({ f: `IFERROR(__xludf.DUMMYFUNCTION("${orig.replace(/"/g, '""')}"),"${v}")`, v });
  const rows: Cell[][] = [
    ["Order", "Qty", "Price", "Total", "Big", "Starts A"],
    ["A1", 2, 10, { f: "B2*C2", v: 20 }, wrap("FILTER(A2:A4, D2:D4>25)", "A2"), wrap('REGEXMATCH(A2, "^A")', "yes")],
    ["A2", 3, 10, { f: "B3*C3", v: 30 }, wrap('"COMPUTED_VALUE"', "A3"), wrap('REGEXMATCH(A3, "^A")', "yes")],
    ["A3", 4, 10, { f: "B4*C4", v: 40 }, null, wrap('REGEXMATCH(A4, "^A")', "yes")],
  ];
  const inv = inspect(xlsx({ Orders: rows }), "orders.xlsx");
  assert.equal(inv.workbook.producer, "google-sheets");
  const cell = (ref: string) => inv.sheets[0].cells.find((c) => c.ref === ref)!;
  assert.equal(cell("E2").formula, "FILTER(A2:A4, D2:D4>25)");
  assert.equal(cell("F2").formula, 'REGEXMATCH(A2, "^A")');
  assert.match(cell("F2").asWritten!, /__xludf\.DUMMYFUNCTION/);
  assert.equal(cell("E3").google, "spill");
  assert.equal(cell("E3").formula, undefined);
  assert.equal(cell("E3").value, "A3");
  // Only the three ordinary formulas are checked and proven; the Google ones are reported by their real function.
  assert.equal(inv.recompute.checked, 3);
  assert.equal(inv.recompute.matched, 3);
  assert.deepEqual([...new Set(inv.recompute.unsupported.map((u) => u.fn))].sort(), ["FILTER", "REGEXMATCH"]);
  const rec = reconstruct(inv);
  const google = rec.unknowns.filter((u) => /Google Sheets formula/.test(u.question));
  assert.equal(google.length, 2, "one question per Google formula column, not per cell");
  assert.ok(!rec.unknowns.some((u) => /__xludf|could not be mapped/i.test(u.question)));
  assert.ok(!rec.findings.some((f) => /^(Big|Starts A) is calculated$/.test(f.title)));
  assert.ok(rec.findings.some((f) => f.title === "Made in Google Sheets" && /2 formula\(s\)|4 formula\(s\)/.test(f.statement)));
  const orders = rec.model.entities.find((e) => /order/i.test(e.name))!;
  for (const label of ["Big", "Starts A"]) assert.ok(!orders.fields.find((f) => f.label === label)?.calc, `${label} is not given a rule the application cannot run`);
  // An ordinary workbook is not marked as Google's.
  assert.equal(inspect(xlsx({ Orders: [["A", "B"], [1, { f: "A2*2", v: 2 }]] }), "x.xlsx").workbook.producer, undefined);
});

test("a form (timesheet) is one document with lines, a total over its own lines, and a sign-off lifecycle", () => {
  const bytes = new Uint8Array(readFileSync(new URL("../fixtures/timesheet.xlsx", import.meta.url)));
  const inv = inspect(bytes, "timesheet.xlsx", { now: NOW });
  const sheet = inv.sheets[0];
  assert.deepEqual(sheet.regions.map((r) => r.range), ["A8:E15"], "the label rows are not a table; the sparse first line does not hide the grid");
  assert.deepEqual(sheet.form!.map((f) => [f.label, f.inline ?? false, f.signoff ?? false]), [["Resource Name", false, false], ["Resource ID", false, false], ["Hiring Manager Name", true, false], ["Week Ending", false, false], ["Employee Signature", false, true], ["Manager Approval", false, true]]);
  const rec = reconstruct(inv, { now: NOW });
  const [doc, lines] = rec.model.entities;
  assert.equal(doc.form, true);
  assert.deepEqual(doc.fields.map((f) => f.name), ["reference", "resourceName", "resourceId", "hiringManagerName", "weekEnding", "totalHours", "status"]);
  assert.deepEqual(lines.partOf, { entity: doc.name, field: "timesheet" });
  assert.equal(lines.idField, undefined, "a weekday is not an identifier across timesheets");
  assert.deepEqual(rec.model.workflows[0].states, ["Draft", "Submitted", "Approved"]);
  const { spec } = buildSpec(rec);
  const plan = planMigration(inv, rec, spec);
  assert.deepEqual(plan.records.filter((r) => r.entity === doc.name).map((r) => r.values), [{ reference: "timesheet", resourceName: "Alex Example", hiringManagerName: "Sam Sample", weekEnding: "2026-01-17", status: "Draft" }]);
  assert.equal(plan.records.filter((r) => r.entity === lines.name && r.values.timesheet === "timesheet").length, 7);
  const data: Record<string, any[]> = {};
  for (const r of plan.records) (data[r.entity] ??= []).push({ id: `${r.entity}:${r.sourceRow}`, ...r.values });
  // A second timesheet's lines must not count towards the first one's total.
  data[lines.name].push({ id: "other", timesheet: "another week", day: "Monday", hours: 99 });
  const c = new Computer(spec, data as any, {}, NOW);
  const [x] = plan.expectations;
  assert.equal(x.workbook, 37.5);
  assert.equal(c.value(doc.name, data[doc.name][0], "totalHours"), 37.5);
});

const shape = (name: string) => {
  const inv = inspect(new Uint8Array(readFileSync(new URL(`../fixtures/shapes/${name}.xlsx`, import.meta.url))), `${name}.xlsx`, { now: NOW });
  const rec = reconstruct(inv, { now: NOW });
  const built = buildSpec(rec);
  return { inv, rec, ...built, plan: planMigration(inv, rec, built.spec) };
};

test("the same form filled in several times is one kind of document with several documents, each with its own lines", () => {
  for (const [name, docs, lines, refs] of [["repeated-forms", 3, 15, ["Week 1", "Week 2", "Week 3"]], ["repeated-forms-one-sheet", 2, 6, ["repeated-forms-one-sheet 1", "repeated-forms-one-sheet 2"]]] as const) {
    const { spec, plan } = shape(name);
    const doc = spec.entities.filter((e) => e.form);
    assert.equal(doc.length, 1, `${name}: one document type`);
    const line = spec.entities.find((e) => e.partOf)!;
    assert.deepEqual(plan.records.filter((r) => r.entity === doc[0].name).map((r) => r.values.reference), [...refs]);
    assert.equal(plan.records.filter((r) => r.entity === line.name).length, lines);
    assert.ok(!doc[0].fields.some((f) => /2$/.test(f.name)), `${name}: a second copy's labels are not new fields`);
    // Each document's total is over its own lines, and matches the copy's own saved total.
    const data: Record<string, any[]> = {};
    for (const r of plan.records) (data[r.entity] ??= []).push({ id: r.sourceRow, ...r.values });
    const c = new Computer(spec, data as any, {}, NOW);
    for (const x of plan.expectations) {
      const rec = data[x.entity].find((d) => d.id === x.sourceRow)!;
      assert.equal(c.value(x.entity, rec, x.field), x.workbook, `${name} ${x.ref}`);
    }
    assert.equal(plan.expectations.length, docs);
  }
});

test("a workbook without records, a form or a table is reported as insufficient evidence and blocks approval", () => {
  for (const name of ["neg-notes-only", "neg-numbers-only"]) {
    const { rec, spec, blocking } = shape(name);
    assert.equal(spec.entities.length, 0);
    assert.ok(rec.model.insufficient, name);
    assert.ok(blocking.length > 0, `${name}: nothing to approve`);
    assert.ok(rec.findings.some((f) => f.classification === "OBSERVED" && f.title === "No records, form or table found"));
  }
  // A single "Note:" line above a table is not a form.
  assert.equal(shape("neg-one-note-and-table").spec.entities.filter((e) => e.form).length, 0);
});

test("horizontal grids, constant formulas and label/value lists are read for what they are, and ambiguity is asked", () => {
  const h = shape("horizontal-grid");
  const line = h.spec.entities.find((e) => e.partOf)!;
  assert.equal(line.fields.find((f) => f.name === "sun")!.type, "number", "an empty day column added up below is numeric");
  assert.equal(line.fields.find((f) => f.name === "total")!.calc!.explain, "SUM(Mon, Tue, Wed, Thu, Fri, Sat, Sun)");
  assert.ok(h.rec.unknowns.some((u) => /across the columns/.test(u.question)));
  const data: Record<string, any[]> = {};
  for (const r of h.plan.records) (data[r.entity] ??= []).push({ id: r.sourceRow, ...r.values });
  const c = new Computer(h.spec, data as any, {}, NOW);
  for (const x of h.plan.expectations) assert.equal(c.value(x.entity, data[x.entity].find((d) => d.id === x.sourceRow)!, x.field), x.workbook, x.ref);
  // =TRUE() typed in a column reads no cell: a value, not a rule.
  assert.equal(shape("flat-table").spec.entities[0].fields.find((f) => f.name === "active")!.calc, undefined);
  const kv = shape("amb-key-value-list");
  assert.ok(kv.rec.unknowns.some((u) => u.impact === "material" && /or one set of settings/.test(u.question)));
  assert.ok(kv.rec.findings.some((f) => f.classification === "INFERRED" && f.confidence === "low"));
});

test("change sets add a kind of line, a filtered total and a lifecycle, validated against the specification", () => {
  const { spec } = shape("form-grid");
  const doc = spec.entities.find((e) => e.form)!;
  const trial = structuredClone(spec);
  const mileage = [
    { op: "addEntity", entity: { name: "mileage", label: "Mileage", partOf: doc.name, fields: [{ name: "date", label: "Date", type: "date", required: true }, { name: "destination", label: "Destination", type: "string", required: true }, { name: "purpose", label: "Business purpose", type: "string", required: true }, { name: "miles", label: "Miles driven", type: "number", required: true }] } },
    { op: "addWorkflow", entity: "mileage", field: { name: "approval", label: "Approval" }, states: ["Submitted", "Approved"] },
    { op: "addTotal", entity: doc.name, field: { name: "totalMiles", label: "Total miles" }, fn: "sum", of: { entity: "mileage", field: "miles" } },
    { op: "addTotal", entity: doc.name, field: { name: "approvedMiles", label: "Approved miles" }, fn: "sum", of: { entity: "mileage", field: "miles" }, where: { field: "approval", equals: "Approved" } },
  ] as const;
  for (const c of mileage) applyChange(trial, structuredClone(c) as any);
  const m = trial.entities.find((e) => e.name === "mileage")!;
  assert.deepEqual(m.partOf, { entity: doc.name, field: doc.name });
  assert.equal(trial.entities.find((e) => e.form)!.fields.find((f) => f.name === "approvedMiles")!.calc!.explain.includes("Approved"), true);
  // Billable hours are untouched.
  assert.deepEqual(trial.entities.find((e) => e.form)!.fields.find((f) => f.name === "totalHours"), doc.fields.find((f) => f.name === "totalHours"));
  const c = new Computer(trial, { [doc.name]: [{ id: "d1", reference: "W1" }], mileage: [
    { id: "m1", [doc.name]: "W1", miles: 12, approval: "Approved" }, { id: "m2", [doc.name]: "W1", miles: 30, approval: "Submitted" }, { id: "m3", [doc.name]: "W2", miles: 99, approval: "Approved" },
  ], timesheetLine: [] } as any, {}, NOW);
  assert.equal(c.value(doc.name, { id: "d1", reference: "W1" }, "totalMiles"), 42);
  assert.equal(c.value(doc.name, { id: "d1", reference: "W1" }, "approvedMiles"), 12, "only approved mileage, only this timesheet's");
  // Invalid change sets are refused, and nothing is half-applied to the real spec.
  const bad: any[] = [
    { op: "addEntity", entity: { name: "Mileage", label: "x", fields: [{ name: "a", label: "A", type: "string" }] } },
    { op: "addEntity", entity: { name: "trips", label: "Trips", partOf: "nothing", fields: [{ name: "a", label: "A", type: "string" }] } },
    { op: "addTotal", entity: doc.name, field: { name: "x", label: "X" }, fn: "sum", of: { entity: "project", field: "client" } },
    { op: "addTotal", entity: doc.name, field: { name: "y", label: "Y" }, fn: "sum", of: { entity: "mileage", field: "destination" } },
    { op: "addTotal", entity: doc.name, field: { name: "z", label: "Z" }, fn: "sum", of: { entity: "mileage", field: "miles" }, where: { field: "approval", equals: "Paid" } },
    { op: "addWorkflow", entity: doc.name, field: { name: "state", label: "State" }, states: ["A", "B"] },
  ];
  for (const b of bad) assert.throws(() => applyChange(structuredClone(trial), b), Error, JSON.stringify(b));
  assert.equal(spec.entities.some((e) => e.name === "mileage"), false);
});

// Unit test on recorded model answers (docs/evaluation/ai-change.json, from scripts/evaluate-change.ts): SI's checks are
// deterministic whatever the model says. The end-to-end proof with a live model is scripts/lifecycle-walk.mjs.
import { checkChange, parseChange } from "../assist/change.ts";
test("a described change is only ever a checked proposal: invented, destructive or unreadable operations are refused", () => {
  const { spec } = shape("form-grid");
  const ts = buildSpec(reconstruct(inspect(new Uint8Array(readFileSync(new URL("../fixtures/timesheet.xlsx", import.meta.url))), "timesheet.xlsx", { now: NOW }), { now: NOW })).spec;
  const recorded = JSON.parse(readFileSync(new URL("../docs/evaluation/ai-change.json", import.meta.url), "utf8"));
  const mileage = recorded.find((r: any) => r.name === "mileage").checked;
  const again = checkChange(ts, { interpretation: "", impact: [], questions: [], cannot: [], ops: mileage.ops });
  assert.equal(again.complete, true);
  assert.deepEqual(again.changeSet, mileage.changeSet, "the change set is SI's, recomputed from the operations");
  assert.equal(recorded.find((r: any) => r.name === "ambiguous").checked.ops.length, 0);
  assert.equal(recorded.find((r: any) => r.name === "destructive").checked.ops.length, 0);
  // Whatever a model might answer instead:
  const bad = checkChange(spec, { interpretation: "x", impact: [], questions: [], cannot: [], ops: [{ op: "removeField", entity: "timesheet", field: "totalHours" } as any, { op: "addField", entity: "nothing", field: { name: "a", label: "A", type: "string" } } as any, { op: "addField", entity: "timesheet", field: { name: "totalHours", label: "Again", type: "number" } } as any] });
  assert.equal(bad.ops.length, 0);
  assert.equal(bad.rejected.length, 3);
  assert.equal(bad.complete, false);
  assert.equal(checkChange(spec, parseChange("I think you should add mileage.")).complete, false);
  assert.equal(parseChange("```json\n{\"ops\":[],\"questions\":[{\"ask\":\"What?\",\"assumed\":\"nothing\"}]}\n```")!.questions.length, 1);
  assert.equal(spec.entities.length, shape("form-grid").spec.entities.length, "the specification itself is never changed by a check");
});

test("a calculator: an input table beside its results, lists kept in another sheet, blanks passed through IF", () => {
  // Invented data. The input table (B:E) and the results (G:H) share row 1, separated by an empty column.
  const CALC: Cell[][] = [
    [null, "Item", "Score", "Kind", "Skip?", null, "Best", "Count"],
    [null, "Alpha", 40, "Left", null, null, { f: "MAX(C2:C20)", v: 40 }, { f: "COUNT(C2:C20)", v: 4 }],
    [null, "Beta", 20, "Right", null],
    [null, "Gamma", 20, "Left", null],
    [null, "Delta", 10, "No", "x"],
    [null, null, null, null, null, null, { f: 'IF(C2>0,J9,"")', v: "" }, { f: "IF(C2>0,J9)", v: 0 }],
  ];
  const LISTS: Cell[][] = [[10, "Left"], [20, "Right"], [30, "No"], [40], [50]];
  const dv = `<dataValidations count="2"><dataValidation type="list" sqref="C2:C20"><formula1>Lists!$A$1:$A$5</formula1></dataValidation><dataValidation type="list" sqref="D2:D20"><formula1>Lists!$B$1:$B$3</formula1></dataValidation></dataValidations>`;
  const inv = inspect(xlsx({ Calc: CALC, Lists: LISTS }, { Calc: dv }), "calc.xlsx", { now: NOW });
  const regions = inv.sheets[0].regions.map((r) => r.range);
  assert.deepEqual(regions, ["B1:E5"], "the input table is found; the one-row results beside it are not a table");
  assert.equal(inv.recompute.mismatched.length, 0, "IF returns a blank as blank: Google saves it as \"\", Excel as 0, both match");
  assert.deepEqual(inv.sheets[0].validations.map((v) => [v.list, v.listFrom]), [[["10", "20", "30", "40", "50"], "Lists!A1:A5"], [["Left", "Right", "No"], "Lists!B1:B3"]]);
  const rec = reconstruct(inv, { now: NOW });
  const ent = rec.model.entities[0];
  assert.equal(ent.fields.find((f) => f.label === "Score")!.type !== "enum", true, "a list of numbers keeps the number a number");
  assert.deepEqual(ent.fields.find((f) => f.label === "Kind")!.enum, ["Left", "Right", "No"]);
  assert.ok(rec.findings.some((f) => f.title === "Score is chosen from a list" && /10, 20, 30, 40, 50 \(listed in Lists!A1:A5\)/.test(f.statement)));
});

test("recompute differences are asked once per cause, not once per cell", () => {
  // A1 uses a function SI does not evaluate and the workbook saved an error there; C1 reads it and holds an older value
  // (C2 and C3 are checked against C1's saved value, so they agree);
  // E1 is an unrelated stale value.
  const S: Cell[][] = [
    [{ f: "_xlfn._xlws.FILTER(B1:B3,B1:B3>1)", v: "#REF!" }, 3, { f: "A1*2", v: 6 }, null, { f: "1+1", v: 3 }],
    [null, 1, { f: "C1+1", v: 7 }],
    [null, 2, { f: "C2+1", v: 8 }],
  ];
  const rec = reconstruct(inspect(xlsx({ S }), "d.xlsx", { now: NOW }), { now: NOW });
  const qs = rec.unknowns.filter((u) => /saved|SI does not evaluate/.test(u.question));
  assert.equal(qs.length, 2, qs.map((q) => q.question).join("\n"));
  assert.ok(qs.some((q) => /^S!A1 uses FILTER/.test(q.question) && /1 other cell\(s\)/.test(q.question) && /could not compute it/.test(q.question)));
  assert.ok(qs.some((q) => /^S!E1 saved 3 but its formula gives 2/.test(q.question)));
});
