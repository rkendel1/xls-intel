/**
 * SUBTOTAL, AGGREGATE and defined names, on small workbooks made here. The expected values are worked out by hand from
 * Excel's rules, and wherever LibreOffice is installed the same workbooks are also recalculated by it: it shares no
 * code with SI. Where the two are known to differ, the test says which rule SI follows.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateCell, type Node, type Scalar } from "../engine/calc.ts";
import { FormulaSyntaxError, parseFormula } from "../engine/formula.ts";
import { Grid, inspect, workbookResolver } from "../engine/inspect.ts";
import { Names } from "../engine/names.ts";
import type { Inventory } from "../engine/types.ts";
import { book, hasLibreOffice, recalculated, type Cell } from "./book.ts";

const near = (a: unknown, b: unknown) => typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b)) : JSON.stringify(a) === JSON.stringify(b);
/** Work a workbook's formulas out in order, each reading the results of those before it; a failure reads "unknown: …". */
function results(bytes: Uint8Array): { inv: Inventory; at: (ref: string) => Scalar | string } {
  const inv = inspect(bytes, "made-here.xlsx"), names = new Names(inv.workbook.definedNames, inv.sheets), out = new Map<string, Scalar | string>();
  for (const s of inv.sheets) for (const c of s.cells) {
    if (!c.formula) continue;
    let v: Scalar | string;
    try { v = evaluateCell(parseFormula(c.formula) as Node, workbookResolver(new Grid(inv.sheets), { sheet: s.name, row: c.row, col: c.col }, names, 0, undefined, c.whole)); c.value = v; }
    catch (e) { if (e instanceof FormulaSyntaxError || !("fn" in (e as object))) throw e; v = `unknown: ${(e as { fn: string }).fn}`; }
    out.set(`${s.name}!${c.ref}`, v);
  }
  return { inv, at: (ref) => out.get(ref) ?? null };
}
/** Formulas on a sheet "Out" and what each gives; `apart`: LibreOffice is known to do something else there, and why. */
type Case = [formula: string, expected: Scalar | string, apart?: string];
function check(make: (out: Cell[][]) => Uint8Array, cases: Case[]) {
  const bytes = make(cases.map(([f]) => [{ f }])), { at } = results(bytes), second = hasLibreOffice ? recalculated(bytes) : null;
  cases.forEach(([f, want, apart], i) => {
    assert.ok(near(at(`Out!A${i + 1}`), want), `${f}: ${JSON.stringify(at(`Out!A${i + 1}`))}, expected ${JSON.stringify(want)}`);
    if (second && !apart) assert.ok(near(second.get(`Out!A${i + 1}`), want), `${f}: LibreOffice gives ${JSON.stringify(second.get(`Out!A${i + 1}`))}, expected ${JSON.stringify(want)}`);
  });
}

// Amounts 10 20 20 [part 50] 7 "n/a" blank [part 7] 30; row 3 (the first 20) can be hidden.
const data = (): Cell[][] => [["Item", "Amount", "Note", null, { f: "1/0" }], ["a", 10, "x", null, 5], ["b", 20, null, null, 6], ["c", 20, "text"], ["Part", { f: "SUBTOTAL(9,B2:B4)" }], ["d", 7, { f: 'IF(1=1,"","")' }], ["e", "n/a", 4], ["f"], ["Part", { f: "SUBTOTAL(109,B6:B8)+0" }], ["g", 30, 1]];
const R = "Data!B2:B10";

test("SUBTOTAL: all eleven functions, leaving out nested subtotals, text and blanks", () => {
  const n = [10, 20, 20, 7, 30], mean = 87 / 5, squares = n.reduce((s, x) => s + (x - mean) ** 2, 0);
  const each: [number, number][] = [[1, mean], [2, 5], [3, 6], [4, 30], [5, 7], [6, 10 * 20 * 20 * 7 * 30], [7, Math.sqrt(squares / 4)], [8, Math.sqrt(squares / 5)], [9, 87], [10, squares / 4], [11, squares / 5]];
  check((Out) => book({ Data: data(), Out }), each.flatMap(([k, v]): Case[] => [[`SUBTOTAL(${k},${R})`, v], [`SUBTOTAL(${k + 100},${R})`, v]]));
});

test("SUBTOTAL: rows hidden by hand count for 1-11 and not for 101-111", () => {
  const seen = [10, 20, 7, 30], mean = 67 / 4, squares = seen.reduce((s, x) => s + (x - mean) ** 2, 0);
  check((Out) => book({ Data: data(), Out }, {}, {}, {}, { Data: { hiddenRows: [3] } }), [
    [`SUBTOTAL(9,${R})`, 87], [`SUBTOTAL(109,${R})`, 67], [`SUBTOTAL(1,${R})`, 87 / 5], [`SUBTOTAL(101,${R})`, mean], [`SUBTOTAL(2,${R})`, 5], [`SUBTOTAL(102,${R})`, 4], [`SUBTOTAL(103,${R})`, 5],
    [`SUBTOTAL(106,${R})`, 10 * 20 * 7 * 30], [`SUBTOTAL(107,${R})`, Math.sqrt(squares / 3)], [`SUBTOTAL(108,${R})`, Math.sqrt(squares / 4)], [`SUBTOTAL(110,${R})`, squares / 3], [`SUBTOTAL(111,${R})`, squares / 4],
    [`_xlfn.AGGREGATE(9,0,${R})`, 87], [`_xlfn.AGGREGATE(9,1,${R})`, 67], [`_xlfn.AGGREGATE(9,5,${R})`, 124], [`_xlfn.AGGREGATE(9,7,${R})`, 124],
  ]);
});

test("SUBTOTAL: several ranges, text, errors, empty ranges, unknown function numbers, and ranges that are worked out", () => {
  const names = { Amounts: "Data!$B$2:$B$10", Grow: "OFFSET(Data!$B$2,0,0,COUNT(Data!$B$2:$B$4),1)" };
  check((Out) => book({ Data: data(), Out }, names), [
    ["SUBTOTAL(9,Data!B2:B4,Data!B6:B10)", 87], ["SUBTOTAL(9,Data!B2,Data!C2:C10)", 15], ["SUBTOTAL(103,Data!C2:C10)", 5], ["SUBTOTAL(102,Data!C2:C10)", 2],
    ["SUBTOTAL(9,Data!E1:E3)", { err: "#DIV/0!" }], ["SUBTOTAL(2,Data!E1:E3)", 2], ["SUBTOTAL(3,Data!E1:E3)", 3], ["SUBTOTAL(1,Data!E5:E6)", { err: "#DIV/0!" }], ["SUBTOTAL(4,Data!E5:E6)", 0],
    ["SUBTOTAL(12,Data!B2:B10)", { err: "#VALUE!" }], ["SUBTOTAL(0,Data!B2:B10)", { err: "#VALUE!" }], ["SUBTOTAL(112,Data!B2:B10)", { err: "#VALUE!" }],
    ["SUBTOTAL(9,Amounts)", 87], ["SUBTOTAL(9,Grow)", 50], ["SUBTOTAL(9,OFFSET(Data!B2,0,0,3,1))", 50], ['SUBTOTAL(9,INDIRECT("Data!B2:B4"))', 50], ["SUBTOTAL(9,INDEX(Data!B2:B10,1):INDEX(Data!B2:B10,3))", 50],
    ['"Total: "&SUBTOTAL(103,Data!A2:A4)', "Total: 3"],
  ]);
});

test("AGGREGATE has MEDIAN, MODE, LARGE, SMALL, percentiles, and options for errors and nested subtotals", () => {
  check((Out) => book({ Data: data(), Out }), ([
    [`(12,0,${R})`, 20], [`(13,0,${R})`, 20], [`(14,0,${R},2)`, 20], [`(15,0,${R},2)`, 10], [`(14,4,${R},2)`, 30], [`(16,0,${R},0.5)`, 20], [`(17,0,${R},1)`, 10], [`(18,0,${R},0.5)`, 20], [`(19,0,${R},2)`, 20],
    [`(9,4,${R})`, 144], ["(9,6,Data!E1:E3)", 11], ["(9,4,Data!E1:E3)", { err: "#DIV/0!" }], ["(15,6,Data!B2:B4/(Data!B2:B4>10),1)", 20], [`(20,0,${R})`, { err: "#VALUE!" }],
  ] as Case[]).map(([f, v]) => [`_xlfn.AGGREGATE${f}`, v]));
});

test("a table's totals row: the column by name, across a total within it", () => {
  const { at } = results(book({ Sales: [["Item", "Amount", "Amount "], ["a", 1, 100], ["b", 2, 200], ["Total", { f: "SUBTOTAL(109,Sales[Amount])" }, { f: "SUBTOTAL(109,Sales[[Amount ]])" }]] }, {}, { Sales: { ref: "A1:C4", totals: 1, name: "Sales" } }));
  assert.deepEqual([at("Sales!B4"), at("Sales!C4")], [3, 300], "names that differ only by a space are two columns");
});

test("filtered rows are always left out; when a hidden row could be either, the result is unknown", () => {
  const rows: Cell[][] = [["Item", "Amount"], ["a", 10], ["b", 20], ["a", 40], ["c", 80], ["a", 160]], columns = '<filterColumn colId="0"><filters><filter val="a"/></filters></filterColumn>';
  const out: Cell[][] = [[{ f: "SUBTOTAL(9,Data!B2:B6)" }], [{ f: "SUBTOTAL(109,Data!B2:B6)" }], [{ f: "_xlfn.AGGREGATE(9,0,Data!B2:B6)" }], [{ f: "SUM(Data!B2:B6)" }]];
  const filtered = results(book({ Data: rows, Out: out }, {}, {}, {}, { Data: { hiddenRows: [3, 5], filter: { ref: "A1:B6", columns } } }));
  // LibreOffice reads these rows from an .xlsx file as hidden by hand and gives 310 for the first; Microsoft documents
  // that SUBTOTAL ignores filtered-out rows whichever function number is used.
  assert.deepEqual([filtered.at("Out!A1"), filtered.at("Out!A2"), filtered.at("Out!A4")], [210, 210, 310]);
  assert.match(String(filtered.at("Out!A3")), /^unknown: AGGREGATE over rows hidden while a filter is on/);
  assert.deepEqual(filtered.inv.sheets[0].hiddenRows, [{ row: 3, why: "filtered" }, { row: 5, why: "filtered" }]);
  // Row 4 passes the filter and is hidden all the same.
  const both = results(book({ Data: rows, Out: out }, {}, {}, {}, { Data: { hiddenRows: [3, 4, 5], filter: { ref: "A1:B6", columns } } }));
  assert.match(String(both.at("Out!A1")), /^unknown: SUBTOTAL over rows hidden while a filter is on/);
  assert.equal(both.at("Out!A2"), 170, "109 leaves out both kinds");
});

const nameList = [
  { name: "Rate", ref: "0.1" }, { name: "Rate", ref: "0.2", scope: "Loan" }, { name: "Local", ref: "7", scope: "Loan" }, { name: "Twice", ref: "Rate*2" }, { name: "Total", ref: "SUM(Sales[Amount])" }, { name: "Grand", ref: "Total*(1+Rate)" },
  { name: "Amounts", ref: "Sales!$B$2:$B$4" }, { name: "Half", ref: "Sales!$B1*0.5" }, { name: "Above", ref: "Sales!$B1048576" }, { name: "RowTax", ref: "Sales[[#This Row],[Amount]]*0.5" }, { name: "Dyn", ref: "OFFSET(Sales!$B$2,0,0,COUNT(Sales!$B$2:$B$4),1)" },
  { name: "Grid", ref: "{1,2;3,4}" }, { name: "Label", ref: '"Due: "' }, { name: "Loop", ref: "Loop2+1" }, { name: "Loop2", ref: "Loop+1" }, { name: "Gone", ref: "#REF!*2" }, { name: "Elsewhere", ref: "[1]Prices!$A$1" }, { name: "Double", ref: "1" }, { name: "Double", ref: "2" },
];
const withNames = (Out: Cell[][]) => book({ Sales: [["Item", "Amount", "Tax", "Before", "Tax again", "One"], ...([["a", 10], ["b", 20], ["c", 30]] as Cell[][]).map((r) => [...r, { f: "Half" }, { f: "Above" }, { f: "RowTax" }, { f: "Amounts*2" }])], Loan: [[{ f: "Rate" }, { f: "Rate*2" }, { f: "Local" }, { f: "Twice" }]], Out }, nameList, { Sales: { ref: "A1:F4", name: "Sales" } });

test("defined names: constants, ranges, formulas, names of names, and the sheet a name belongs to", () => {
  check(withNames, [
    ["Rate", 0.1], ["Loan!Rate", 0.2], ["Twice", 0.2], ["Total", 60], ["Grand", 66], ["AVERAGE(Amounts)", 20], ["SUM(Dyn)", 60], ["ROWS(Dyn)", 3], ["SUBTOTAL(9,Dyn)", 60], ["SUM(Grid)", 10], ["INDEX(Grid,2,1)", 3], ['Label&"now"', "Due: now"],
    ["Local", { err: "#NAME?" }], // another sheet's name is not found, never borrowed
  ]);
  const { at, inv } = results(withNames([]));
  assert.deepEqual(["A1", "B1", "C1"].map((c) => at(`Loan!${c}`)), [0.2, 0.4, 7], "on its own sheet, the sheet's name comes first");
  assert.match(String(at("Loan!D1")), /the name Twice, which uses Rate, which means one thing on Loan and another/);
  const kind = (n: string, scope?: string) => inv.workbook.definedNames.find((d) => d.name === n && (d.scope ?? undefined) === scope)!.kind;
  assert.deepEqual([kind("Rate"), kind("Rate", "Loan"), kind("Amounts"), kind("Total"), kind("Elsewhere"), kind("Gone")], ["constant", "constant", "range", "formula", "external", "invalid"]);
});

test("defined names: relative references move with the cell, and a range means the cell in the same row", () => {
  const { at } = results(withNames([]));
  assert.deepEqual(["C2", "C3", "C4"].map((c) => at(`Sales!${c}`)), [5, 10, 15]);
  assert.deepEqual(["D2", "D3", "D4"].map((c) => at(`Sales!${c}`)), ["Amount", 10, 20], "stored from A1, the row above wraps round the sheet");
  assert.deepEqual(["E2", "E3", "E4"].map((c) => at(`Sales!${c}`)), [5, 10, 15], "this row of a table, inside a name");
  assert.deepEqual(["F2", "F3", "F4"].map((c) => at(`Sales!${c}`)), [20, 40, 60], "=Amounts*2 beside a list reads its own row");
});

test("defined names that cannot be followed are unknown, and say what they need", () => {
  const { at, inv } = results(withNames([[{ f: "Loop" }], [{ f: "Elsewhere*2" }], [{ f: "Double" }], [{ f: "Rate+Gone" }]]));
  assert.match(String(at("Out!A1")), /the name Loop, which refers to itself through Loop2/);
  assert.match(String(at("Out!A2")), /the name Elsewhere, which reads another workbook/);
  assert.match(String(at("Out!A3")), /^unknown: the name Double, which/);
  assert.deepEqual(at("Out!A4"), { err: "#REF!" });
  const f = (ref: string) => inv.formulas.find((x) => x.sheet === "Out" && x.ref === ref)!;
  assert.match(f("A1").unresolved![0], /Loop/); assert.match(f("A2").unresolved![0], /another workbook/); assert.match(f("A4").unresolved![0], /Gone/);
});

test("a formula lists every cell it reads, through the names it uses", () => {
  const { inv } = results(withNames([[{ f: "Grand" }]]));
  const f = inv.formulas.find((x) => x.sheet === "Out")!;
  assert.deepEqual(f.names, ["Grand"]);
  assert.ok(f.refs.some((r) => JSON.stringify(r).includes("Sales")), "Grand reads Total, which reads the table");
});

test("empty text is not zero, and close decimals are equal, as in Excel", () => {
  check((Out) => book({ Data: [[{ f: 'IF(1=1,"","")' }, 1, "x"]], Out }), [
    ['IFERROR(Data!A1+1,"none")', "none"], ["SUM(Data!A1,Data!B1,Data!C1)", 1], ["Data!Z9+1", 1], ["0.1+0.2=0.3", true], ["MATCH(5,{9,6,4},-1)", 2], ['COUNTIF(Data!A1:C1,"<="&Data!A1)', 0, "Excel's own saved results show 0; LibreOffice counts the empty text"],
  ]);
});
