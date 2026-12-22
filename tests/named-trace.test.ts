/**
 * From a formula to the application: SUBTOTAL, named formulas and hidden sheets are calculated with their provenance
 * kept, or the application is held. Invented workbooks throughout.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8, unzipSync, zipSync } from "fflate";
import { decisions, kindOf } from "../assist/decisions.ts";
import { formulaFates, hiddenNeeds } from "../engine/coverage.ts";
import { understand } from "../engine/macro-evidence.ts";
import { Computer } from "../engine/runtime.ts";
import { buildSpec, traceSteps } from "../engine/spec.ts";
import { book, type Cell, type Extra } from "./book.ts";

const orders = (last?: Cell[]): Cell[][] => [["Order", "Item", "Qty", "Total"], ["O1", "Tea", 2, { f: "C2*4", v: 8 }], ["O2", "Cup", 3, { f: "C3*4", v: 12 }], ["O3", "Pot", 1, { f: "C4*4", v: 4 }], ["O4", "Mug", 5, { f: "C5*4", v: 20 }], ...(last ? [last] : [])];
const read = (b: Uint8Array) => { const { inv, rec } = understand(b, "invented.xlsx"), built = buildSpec(rec); return { inv, rec, built, fates: formulaFates(inv, rec), outputs: built.spec.reports.flatMap((r) => r.outputs), asked: rec.unknowns.filter((u) => /^hidden/.test(u.affects)) }; };
const HIDDEN: Extra = { state: "hidden" }, VERY: Extra = { state: "veryHidden" };
/** A report result with these quantities in the orders, as the application works it out. */
const withQty = (x: ReturnType<typeof read>, qty: number[], at = 0) => {
  const data = Object.fromEntries(x.built.spec.entities.map((e) => [e.name, e.label === "Orders" ? qty.map((q, i) => ({ id: `o${i}`, order: `O${i + 1}`, item: "x", qty: q })) : []]));
  return new Computer(x.built.spec as never, data as never, Object.fromEntries(x.built.spec.parameters.map((p) => [p.name, p.value])), 0).evaluate(x.outputs[at].expr);
};

test("a SUBTOTAL under a table becomes a result over every record, and says what it was", () => {
  const x = read(book({ Orders: orders([null, null, "Total", { f: "SUBTOTAL(109,D2:D5)", v: 44 }]) }));
  assert.deepEqual(x.built.blocking, []);
  assert.equal(withQty(x, [2, 3, 1, 5]), 44);
  assert.equal(withQty(x, [10, 0, 1]), 44, "4 × 11");
  assert.equal(withQty(x, [1, 1, 1, 1, 7]), 44, "a record more than the workbook had counts too");
  const t = x.outputs[0].trace!;
  assert.equal(`${t.sheet}!${t.ref}=${t.formula}`, "Orders!D6=SUBTOTAL(109,D2:D5)");
  assert.equal(t.saved, 44);
  assert.ok(t.steps.some((s) => s.kind === "records" && s.range === "D2:D5"));
  assert.match(traceSteps(t).join("\n"), /follows the filter.*the application always counts them all/);
});

test("a SUBTOTAL that leaves out rows hidden in the file holds the application", () => {
  const b = (code: number) => read(book({ Orders: orders([null, null, "Total", { f: `SUBTOTAL(${code},D2:D5)`, v: code > 100 ? 32 : 44 }]) }, {}, {}, {}, { Orders: { hiddenRows: [3] } }));
  assert.ok(b(109).built.blocking.length, "109 leaves the hidden row out: the application would total it");
  assert.equal(b(109).outputs.length, 0);
});

test("a named formula is calculated, with the way from the name to the records kept", () => {
  const x = read(book({ Orders: orders(), Summary: [["Doubled", { f: "Twice+Extra", v: 98 }]] }, { Twice: "Total*2", Total: "SUM(Orders!$D$2:$D$5)", Extra: "10" }));
  assert.deepEqual(x.built.blocking, []);
  assert.equal(withQty(x, [2, 3, 1, 5]), 98);
  assert.equal(withQty(x, [1, 1, 1]), 34);
  assert.deepEqual(x.outputs[0].trace!.steps.flatMap((s) => (s.kind === "name" ? [`${s.name}=${s.definition}`] : [])).sort(), ["Extra=10", "Total=SUM(Orders!$D$2:$D$5)", "Twice=Total*2"]);
  assert.equal(x.built.spec.parameters.length, 0, "no name became a setting");
});

test("a name keeps the scope it is defined in", () => {
  const x = read(book({ Orders: orders(), Summary: [["Scaled", { f: "SUM(Orders!D2:D5)*Rate", v: 132 }]] }, [{ name: "Rate", ref: "2" }, { name: "Rate", ref: "3", scope: "Summary" }]));
  assert.equal(withQty(x, [2, 3, 1, 5]), 132, "the sheet's own Rate, not the workbook's");
  assert.ok(x.outputs[0].trace!.steps.some((s) => s.kind === "name" && s.scope === "Summary"));
});

test("a name that cannot be followed holds the application and is named", () => {
  for (const [names, says] of [[{ A: "B1x*2", B1x: "A+1" }, /A|B1x/], [{ A: "Orders!#REF!" }, /A/], [{ A: "[1]Prices!$A$1" }, /A|workbook/]] as [Record<string, string>, RegExp][]) {
    const x = read(book({ Orders: orders(), Summary: [["Result", { f: "A*1", v: 5 }]] }, names));
    assert.ok(x.built.blocking.some((q) => /Summary/.test(q)), JSON.stringify(names));
    assert.equal(x.outputs.length, 0);
    const f = x.inv.formulas.find((y) => y.sheet === "Summary")!;
    assert.match((f.unresolved ?? []).join(" "), says);
  }
});

test("a hidden sheet a result passes through is calculated, and its contents are not shown", () => {
  const x = read(book({ Orders: orders(), Summary: [["Grand total", { f: "Calc!B1*2", v: 88 }]], Calc: [["Secret margin", { f: "SUM(Orders!D2:D5)", v: 44 }]] }, {}, {}, {}, { Calc: HIDDEN }));
  assert.deepEqual(x.built.blocking, []);
  assert.deepEqual(x.asked, []);
  assert.equal(withQty(x, [1, 2]), 24);
  assert.ok(x.fates.every((f) => f.fate === "calculated"));
  const shown = traceSteps(x.outputs[0].trace!).join("\n");
  assert.match(shown, /Calc!B1, a hidden sheet, is worked out as part of this/);
  assert.doesNotMatch(shown, /44|Secret|=SUM/);
});

test("a hidden sheet a result needs and SI cannot calculate holds the application, however well it is hidden", () => {
  for (const state of [HIDDEN, VERY]) {
    const x = read(book({ Orders: orders(), Summary: [["Grand total", { f: "Calc!B1*2", v: 88 }]], Calc: [["Sum", { f: "B2", v: 44 }], ["Deep", { f: "SUM(OFFSET(Orders!D2,0,0,4,1))", v: 44 }]] }, {}, {}, {}, { Calc: state }));
    const [u] = x.asked;
    assert.equal(u.impact, "critical");
    assert.ok(x.built.blocking.includes(u.question));
    assert.equal(buildSpec(x.rec, { answers: { [u.id]: { choice: u.holds![0] } } }).blocking.includes(u.question), true);
    assert.deepEqual(hiddenNeeds(x.inv, x.rec).map((h) => [h.state, h.missing.sort()]), [[state.state, ["B1", "B2"]]], "the cell read directly, and the one behind it");
    assert.equal(kindOf(u), "hidden-results");
    assert.equal(decisions(x.rec).find((d) => d.kind === "hidden-results")!.level, "blocks");
  }
});

test("what only a chart shows from a hidden sheet is asked about", () => {
  const plain = book({ Orders: orders(), Calc: [["Sum", { f: "SUM(Orders!D2:D5)", v: 44 }]] }, {}, {}, {}, { Calc: HIDDEN }), files = unzipSync(plain);
  const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", rel = (type: string, target: string) => strToU8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="${R}/${type}" Target="${target}"/></Relationships>`);
  files["xl/worksheets/_rels/sheet1.xml.rels"] = rel("drawing", "../drawings/drawing1.xml");
  files["xl/drawings/drawing1.xml"] = strToU8("<x/>");
  files["xl/drawings/_rels/drawing1.xml.rels"] = rel("chart", "../charts/chart1.xml");
  files["xl/charts/chart1.xml"] = strToU8(`<c:chart xmlns:c="c"><c:val><c:numRef><c:f>Calc!$B$1</c:f></c:numRef></c:val></c:chart>`);
  assert.match(read(plain).asked[0].question, /not used by anything people see/);
  const x = read(zipSync(files));
  assert.deepEqual(x.inv.charts, [{ on: "Orders", sheet: "Calc", range: "B1" }]);
  assert.match(x.asked[0].question, /^Calc is hidden, and a chart on Orders depends on 1 calculation/);
  assert.ok(x.built.blocking.includes(x.asked[0].question));
});

test("a hidden sheet nothing visible reads stays behind, and that is said", () => {
  const old: Cell[][] = [["Name", "Pay", "Tax"], ["A", 1, { f: "B2*2", v: 2 }], ["B", 2, { f: "B3*2", v: 4 }], ["C", 3, { f: "B4*2", v: 6 }]];
  const x = read(book({ Orders: orders(), Old: old }, {}, {}, {}, { Old: HIDDEN }));
  assert.deepEqual(x.built.blocking, []);
  assert.deepEqual(x.built.spec.entities.map((e) => e.label), ["Orders"]);
  assert.equal(kindOf(x.asked[0]), "hidden-unused");
  assert.ok(x.fates.every((f) => f.fate !== "silent"));
  // A formula that builds its reference from text may read any sheet: nothing is called unused then.
  const y = read(book({ Orders: orders(), Summary: [["Any", { f: 'INDIRECT("Old!B2")', v: 1 }]], Old: old }, {}, {}, {}, { Old: HIDDEN }));
  assert.ok(!y.rec.unknowns.some((u) => u.affects === "hidden-unused"));
  assert.ok(y.built.blocking.length);
});

test("a hidden table that is looked up is kept for the calculation, and marked as hidden", () => {
  const sales: Cell[][] = [["Sale", "Code", "Qty", "Amount"], ...["A", "B", "A", "B"].map((c, i): Cell[] => [`S${i + 1}`, c, i + 1, { f: `C${i + 2}*VLOOKUP(B${i + 2},Prices!$A$2:$B$4,2,FALSE)`, v: (i + 1) * (c === "A" ? 3 : 5) }])];
  const x = read(book({ Sales: sales, Prices: [["Code", "Price"], ["A", 3], ["B", 5], ["C", 7]] }, {}, {}, {}, { Prices: HIDDEN }));
  assert.deepEqual(x.built.spec.entities.map((e) => [e.label, e.hidden ?? false]), [["Sales", false], ["Prices", true]]);
  const calc = x.built.spec.entities[0].fields.find((f) => f.calc)!.calc!;
  assert.match(traceSteps(calc.trace!).join("\n"), /Prices!.*a hidden sheet/);
});

test("a named cell people fill in on a form is that field, not a setting beside it", () => {
  const x = read(book({ Note: [["Debit note"], ["Number:", 77], ["Customer:", "Ann"], ["Paid:", 50], [], ["Item", "Amount"], ["Tea", 20], ["Cup", 30], ["Pot", 40], [], ["REMITTANCE"], ["Note number:", { f: "Note_Number", v: 77 }], ["Doubled:", { f: "Paid_Now*2", v: 100 }]] }, { Note_Number: "Note!$B$2", Paid_Now: "Note!$B$4" }));
  assert.equal(x.built.spec.parameters.length, 0);
  const form = x.built.spec.entities.find((e) => e.form)!, of = (cell: string) => form.fields.find((f) => f.source?.cell === cell)!;
  assert.deepEqual(of("B12").calc!.expr, { k: "field", field: of("B2").name });
  assert.ok(of("B12").calc!.trace!.steps.some((s) => s.kind === "name" && s.name === "Note_Number"));
  assert.match(JSON.stringify(of("B13").calc!.expr), new RegExp(`"field":"${of("B4").name}"`));
});

test("an empty column that is totalled takes numbers, so what people type there is counted", () => {
  const x = read(book({ Budget: [["Item", "Estimated", "Note"], ["Hall", null, null], ["Food", null, null], ["Band", null, null], ["Total", { f: "SUBTOTAL(109,B2:B4)", v: 0 }, null]] }, {}, { Budget: { ref: "A1:C5", totals: 1 } }));
  assert.deepEqual(x.built.blocking, []);
  const e = x.built.spec.entities[0], type = (label: string) => e.fields.find((f) => f.label === label)!.type;
  assert.deepEqual([type("Item"), type("Estimated"), type("Note")], ["string", "number", "string"]);
});

test("results that each build twice on the one before are held, not written out without end", () => {
  const chain: Cell[][] = Array.from({ length: 60 }, (_, i): Cell[] => [null, null, null, { f: i ? `D${i}+D${i}*0.5` : "SUM(Orders!D2:D5)", v: 1 }]);
  const started = Date.now(), x = read(book({ Orders: orders(), Chain: chain }));
  assert.ok(Date.now() - started < 10_000);
  assert.ok(x.built.blocking.some((q) => /Chain/.test(q)));
  assert.ok(x.fates.every((f) => f.fate !== "silent"));
});

test("a single result keeps the way the workbook shows it", () => {
  const files = unzipSync(book({ Orders: orders(), Summary: [["Share done", { f: "SUM(Orders!D2:D5)/100", v: 0.44 }]] })), at = "xl/worksheets/sheet2.xml";
  files["xl/styles.xml"] = strToU8(`<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs><xf numFmtId="0"/><xf numFmtId="9"/></cellXfs></styleSheet>`);
  files["xl/_rels/workbook.xml.rels"] = strToU8(new TextDecoder().decode(files["xl/_rels/workbook.xml.rels"]).replace("</Relationships>", '<Relationship Id="rS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'));
  files[at] = strToU8(new TextDecoder().decode(files[at]).replace('<c r="B1"', '<c r="B1" s="1"'));
  assert.equal(read(zipSync(files)).outputs[0].type, "percent");
});

test("calculations beside the ones that are needed on a hidden sheet are mentioned", () => {
  const x = read(book({ Orders: orders(), Summary: [["Grand total", { f: "Calc!B1*2", v: 88 }]], Calc: [["Sum", { f: "SUM(Orders!D2:D5)", v: 44 }], ["Spare", { f: "SUM(Orders!C2:C5)", v: 11 }]] }, {}, {}, {}, { Calc: HIDDEN }));
  assert.deepEqual(x.built.blocking, []);
  assert.equal(x.fates.find((f) => f.ref === "B2" && f.sheet === "Calc")!.fate, "asked");
  assert.equal(kindOf(x.asked[0]), "hidden-rest");
});
