import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { decisions } from "../assist/decisions.ts";
import { COVERAGE_HOLD, formulaFates } from "../engine/coverage.ts";
import { formatKind } from "../engine/inspect.ts";
import { understand } from "../engine/macro-evidence.ts";
import { planMigration } from "../engine/migrate.ts";
import { numToCol } from "../engine/refs.ts";
import { buildSpec } from "../engine/spec.ts";
import { appId } from "../factory/generate.ts";

type Cell = string | number | null | { f: string; v: number | string };
/** A small workbook, invented here. Names are workbook-wide defined names. */
function book(sheets: Record<string, Cell[][]>, names: Record<string, string> = {}, tables: Record<string, { ref: string; totals?: number }> = {}, merges: Record<string, string[]> = {}): Uint8Array {
  const ns = "http://schemas.openxmlformats.org", esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"), titles = Object.keys(sheets);
  const cell = (c: Cell, ref: string) => c === null ? "" : typeof c === "string" ? `<c r="${ref}" t="inlineStr"><is><t>${esc(c)}</t></is></c>` : typeof c === "number" ? `<c r="${ref}"><v>${c}</v></c>`
    : `<c r="${ref}"${typeof c.v === "string" ? ' t="str"' : ""}><f>${esc(c.f)}</f><v>${c.v}</v></c>`;
  const out: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<Types xmlns="${ns}/package/2006/content-types"/>`),
    "xl/workbook.xml": strToU8(`<workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets>${titles.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><definedNames>${Object.entries(names).map(([k, v]) => `<definedName name="${k}">${v}</definedName>`).join("")}</definedNames></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<Relationships xmlns="${ns}/package/2006/relationships">${titles.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`),
  };
  titles.forEach((n, i) => { out[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(`<worksheet xmlns="${ns}/spreadsheetml/2006/main"><sheetData>${sheets[n].map((row, r) => `<row r="${r + 1}">${row.map((c, k) => cell(c, `${numToCol(k + 1)}${r + 1}`)).join("")}</row>`).join("")}</sheetData>${merges[n] ? `<mergeCells>${merges[n].map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : ""}${tables[n] ? `<tableParts count="1"><tablePart r:id="t1"/></tableParts>` : ""}</worksheet>`.replace("<worksheet ", `<worksheet xmlns:r="${ns}/officeDocument/2006/relationships" `));
    if (!tables[n]) return;
    out[`xl/worksheets/_rels/sheet${i + 1}.xml.rels`] = strToU8(`<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="t1" Type="${ns}/officeDocument/2006/relationships/table" Target="../tables/table${i + 1}.xml"/></Relationships>`);
    out[`xl/tables/table${i + 1}.xml`] = strToU8(`<table xmlns="${ns}/spreadsheetml/2006/main" id="1" name="T${i}" displayName="T${i}" ref="${tables[n].ref}"${tables[n].totals ? ` totalsRowCount="${tables[n].totals}"` : ""}><tableColumns>${sheets[n][0].map((h, k) => `<tableColumn id="${k + 1}" name="${esc(String(h))}"/>`).join("")}</tableColumns></table>`);
  });
  return zipSync(out);
}
const orders: Cell[][] = [["Item", "Quantity", "Price", "Amount"], ...[[2, 10], [3, 5], [1, 40], [4, 2]].map(([q, p], i): Cell[] => [`Item ${i + 1}`, q, p, { f: `B${i + 2}*C${i + 2}`, v: q * p }])];
const read = (b: Uint8Array, name = "invented.xlsx") => { const { inv, rec } = understand(b, name); return { inv, rec, built: buildSpec(rec), fates: formulaFates(inv, rec) }; };

test("a workbook whose calculations are all reproduced is asked nothing more", () => {
  const { rec, built, fates } = read(book({ Orders: orders }));
  assert.deepEqual(built.blocking, []);
  assert.ok(fates.length === 4 && fates.every((f) => f.fate === "calculated"));
  assert.ok(!rec.unknowns.some((u) => /^(uncalculated|rows):/.test(u.affects)));
});

test("a named result is not turned into a setting someone can type over without the owner being asked", () => {
  const { rec, built, inv } = read(book({ Orders: orders, Summary: [["Income", 500], ["Costs", 120], ["Net income", { f: "B1-B2", v: 380 }]] }, { NetIncome: "Summary!$B$3" }));
  assert.ok(rec.model.parameters.some((p) => p.source.ref.replace(/\$/g, "") === "B3"), "SI reads the named cell as a setting");
  const u = rec.unknowns.find((x) => x.affects === "uncalculated:Summary")!;
  assert.equal(u.impact, "critical");
  assert.equal(u.assumption, undefined, "nothing is assumed for the owner");
  assert.ok(built.blocking.includes(u.question));
  const answer = (choice: string) => buildSpec(rec, { answers: { [u.id]: { choice } } }).blocking.includes(u.question);
  assert.equal(answer(COVERAGE_HOLD), true, "waiting keeps it blocked");
  assert.equal(answer(u.options![0]), false, "the owner can decide to go without it");
  assert.ok(formulaFates(inv, rec).every((f) => f.fate === "calculated" || f.fate === "blocking"), "every formula is calculated or blocks");
  assert.equal(decisions(rec).filter((d) => d.about.includes("Summary") && d.kind === "missing-results").length, 1, "one decision about the sheet");
});

const footer: Cell[][] = [[null, null, "Subtotal", { f: 'IFERROR(SUM(D2:D5),"0")', v: 83 }], [null, null, "Tax rate", 0.05], [null, null, "Tax", { f: "D6*D7", v: 4.15 }], [null, null, "Total", { f: "D6+D8", v: 87.15 }]];
const ends = (b: Uint8Array) => { const x = read(b); return { ...x, tables: x.inv.sheets[0].regions.map((r) => [r.firstDataRow, r.lastDataRow]), asked: x.rec.unknowns.find((u) => u.affects.startsWith("rows:")) }; };

test("an invoice's subtotal, tax and total are not lines of it, and are not lost either", () => {
  const { tables, asked, rec, built } = ends(book({ Invoice: [...orders, ...footer] }));
  assert.deepEqual(tables, [[2, 5]]);
  assert.equal(asked, undefined);
  assert.deepEqual(built.blocking, []);
  const doc = rec.model.entities.find((e) => e.form)!;
  assert.deepEqual(doc.fields.filter((f) => f.source.cell).map((f) => [f.label, f.source.cell, Boolean(f.calc)]), [["Subtotal", "D6", true], ["Tax rate", "D7", false], ["Tax", "D8", true], ["Total", "D9", true]]);
});

test("Excel's own totals row ends its table, whatever it holds", () => {
  // The totals row adds nothing up here: only Excel's marker says what it is.
  const counted = ends(book({ Orders: [...orders, ["Closed", null, null, { f: "ROUND(SUMPRODUCT(B2:B5,C2:C5),0)", v: 83 }]] }, {}, { Orders: { ref: "A1:D6", totals: 1 } }));
  assert.deepEqual(counted.tables, [[2, 5]]);
  // An entry typed into it, even as text, is not dropped in silence.
  const typed = ends(book({ Orders: [...orders, ["Other income", null, null, "$550.00"]] }, {}, { Orders: { ref: "A1:D6", totals: 1 } }));
  assert.deepEqual(typed.tables, [[2, 5]]);
  assert.match(typed.built.blocking.join(), /1 number typed on Orders would not be brought/);
});

test("rows typed under Excel's table without extending it stay records", () => {
  const { tables } = ends(book({ Orders: [...orders, ["Total", null, null, { f: "SUM(D2:D5)", v: 83 }]] }, {}, { Orders: { ref: "A1:D3" } }));
  assert.deepEqual(tables, [[2, 5]]);
});

test("sections stacked on one sheet are separate tables, without their titles", () => {
  const { tables, asked } = ends(book({ Orders: [...orders, ["Materials"], ["Item", "Quantity", "Price", "Amount"], ["Steel", 1, 9, { f: "B8*C8", v: 9 }], ["Glass", 2, 9, { f: "B9*C9", v: 18 }]] }));
  assert.deepEqual(tables, [[2, 5], [8, 9]]);
  assert.equal(asked, undefined);
});

test("subtotals between groups of records: no record is cut off, and the application is not built", () => {
  const groups = ends(book({ Orders: [...orders, ["Subtotal", null, null, { f: "SUM(D2:D5)", v: 83 }], ["Item 5", 1, 9, { f: "B7*C7", v: 9 }], ["Item 6", 2, 9, { f: "B8*C8", v: 18 }], ["Subtotal", null, null, { f: "SUM(D7:D8)", v: 27 }]] }));
  assert.deepEqual(groups.tables, [[2, 9]]);
  assert.match(groups.asked!.question, /^Orders rows 6, 9 look like totals or repeated headings/);
  assert.ok(groups.built.blocking.includes(groups.asked!.question));
  // Two columns: "Fuel | 90" after a subtotal looks just like "Tax | 5%", so nothing is assumed.
  const list = ends(book({ Costs: [["Cost", "Amount"], ["Rent", 500], ["Power", 80], ["Subtotal", { f: "SUM(B2:B3)", v: 580 }], ["Fuel", 90], ["Tolls", 5], ["Subtotal", { f: "SUM(B5:B6)", v: 95 }]] }));
  assert.deepEqual(list.tables, [[2, 7]]);
  assert.ok(list.built.blocking.length > 0);
});

test("a column that adds up other rows as its rule is not a total", () => {
  const plain = (b: Uint8Array, rows: number[]) => { const x = ends(b); assert.deepEqual(x.tables, [rows]); assert.equal(x.asked, undefined); };
  plain(book({ Register: [["Item", "In", "Balance"], ["Opening", 5, { f: "B2", v: 5 }], ...[3, 4, 5].map((r): Cell[] => [`Entry ${r}`, 1, { f: `C${r - 1}+B${r}`, v: r + 3 }])] }), [2, 5]);
  plain(book({ Register: [["Item", "In", "To date"], ...[2, 3, 4, 5].map((r): Cell[] => [`Entry ${r}`, 1, { f: `SUM(B$2:B${r})`, v: r - 1 }])] }), [2, 5]);
  plain(book({ Orders: [["Item", "Jan", "Feb", "Total"], ...[1, 2, 3].map((n): Cell[] => [`Item ${n}`, n, n, { f: `SUM(B${n + 1}:C${n + 1})`, v: 2 * n }])] }), [2, 4]);
});

test("a column of numbers and text is migrated as the text it is, and a workbook named after a year can be built", () => {
  const { inv, rec, built } = read(book({ Parts: [["Code", "Name"], ["B-2", "Bolt"], ["A-7", "Nut"], ["C-9", "Clip"], [1003, "Washer"]] }), "2026 parts.xlsx");
  const values = planMigration(inv, rec, built.spec).records.map((r) => Object.values(r.values)[0]);
  assert.deepEqual(values, ["B-2", "A-7", "C-9", "1003"]);
  assert.equal(appId("2026-parts"), "app-2026-parts");
  assert.equal(appId("parts"), "parts");
});

test("numbers people typed that no part of the application would hold are not dropped in silence", () => {
  const { rec, built } = read(book({ Orders: orders, Notes: [["Budget agreed with the board"], ["Agreed budget:", 4200], [null, null, null, 77]] }));
  const u = rec.unknowns.find((x) => x.affects === "left-behind")!;
  assert.match(u.question, /^2 numbers typed on Notes would not be brought into the application/);
  assert.ok(built.blocking.includes(u.question));
  assert.match(decisions(rec).find((d) => d.kind === "left-behind")!.observed, /beside “Agreed budget”/, "the owner is told which");
  assert.ok(!read(book({ Orders: orders })).rec.unknowns.some((x) => x.affects === "left-behind"));
});

const fields = (x: ReturnType<typeof read>) => (x.rec.model.entities.find((e) => e.form)?.fields ?? []).filter((f) => f.source.cell).map((f) => [f.label, f.source.cell, Boolean(f.calc)]);

test("a labelled value is a field of its document wherever its label sits on the row, merged or not", () => {
  // Beside unrelated text on the left; the label merged over two columns; the tax rate not filled in, but read by the tax.
  const rows: Cell[][] = [["Terms", null, "SUBTOTAL", { f: "SUM(D2:D5)", v: 83 }], ["Due on receipt", null, "TAX RATE", null], [null, "TAX", null, { f: "D7*D8", v: 0 }], [null, "TOTAL", null, { f: "D7+D9", v: 83 }]];
  const x = read(book({ Invoice: [...orders, [], ...rows] }, {}, {}, { Invoice: ["B9:C9", "B10:C10"] }));
  assert.deepEqual(fields(x), [["SUBTOTAL", "D7", true], ["TAX RATE", "D8", false], ["TAX", "D9", true], ["TOTAL", "D10", true]]);
  assert.deepEqual(x.built.blocking, []);
  assert.ok(x.fates.every((f) => f.fate === "calculated"));
});

test("text, headings and instructions beside each other do not become fields", () => {
  const x = read(book({ Invoice: [...orders, [], [null, null, "Subtotal", { f: "SUM(D2:D5)", v: 83 }], [null, null, "Tax", { f: "D7*0.05", v: 4.15 }], [], ["Make all payments to the account shown above within thirty days of this invoice", 30], [], ["Thank you for your business!", 1], [], ["Invoice", { f: "TODAY()", v: 45000 }]] }));
  assert.deepEqual(fields(x).map((f) => f[0]), ["Subtotal", "Tax"]);
  assert.match(x.built.blocking.join(), /2 numbers typed on Invoice would not be brought/, "and what was typed there is asked about");
});

test("two labelled numbers with nothing to belong to are not made into a document", () => {
  const x = read(book({ Orders: orders, Notes: [["Ratio", 3], ["Count", 4]] }));
  assert.ok(!x.rec.model.entities.some((e) => e.form));
});

test("a column whose rows hold different formulas is not given one rule for all of them", () => {
  const lines: Cell[][] = [["Account", "Budget", "Actual", "Difference"], ["Income", 100, 90, { f: "C2-B2", v: -10 }], ["Fees", 40, 50, { f: "C3-B3", v: 10 }], ["Costs", 70, 60, { f: "B4-C4", v: 10 }]];
  const x = read(book({ Budget: lines })), u = x.rec.unknowns.find((y) => /worked out differently/.test(y.question))!;
  assert.equal(u.impact, "critical");
  assert.equal(x.fates.find((f) => f.ref === "D4")!.fate, "blocking");
  const entered = buildSpec(x.rec, { answers: { [u.id]: { choice: "A person enters it on each record" } } });
  assert.deepEqual(entered.blocking, []);
  assert.ok(!entered.spec.entities[0].fields.find((f) => f.label === "Difference")!.calc);
  assert.deepEqual(planMigration(x.inv, x.rec, entered.spec).records.map((r) => r.values.difference), [-10, 10, 10]);
  // The other answer: the rule everywhere. The rows it changes are the owner's decision, not a wrong result.
  const always = buildSpec(x.rec, { answers: { [u.id]: { choice: u.options![0] } } });
  assert.deepEqual(planMigration(x.inv, x.rec, always.spec).expectations.map((e) => [e.ref, Boolean(e.decided)]), [["Budget!D2", false], ["Budget!D3", false], ["Budget!D4", true]]);
  assert.deepEqual(decisions(x.rec).filter((d) => d.kind === "mixed-rule").map((d) => d.choices.map((c) => c.id)), [["always", "entered", "hold"]]);
  // Written differently, meaning the same: one rule.
  assert.ok(!read(book({ Budget: [lines[0], lines[1], lines[2], ["Costs", 70, 60, { f: "$C4-$B4", v: -10 }]] })).rec.unknowns.some((y) => /worked out differently/.test(y.question)));
});

test("example dates (=TODAY()-3, =TODAY()+5) are not a rule; a rule built on today's date is known to change daily", () => {
  const rows = [-3, 5, 1].map((n, i): Cell[] => [`Task ${i + 1}`, { f: `TODAY()${n < 0 ? n : `+${n}`}`, v: 45000 + n }]);
  const u = read(book({ Tasks: [["Task", "Due"], ...rows] })).rec.unknowns.find((y) => /worked out differently/.test(y.question))!;
  assert.equal(u.options![0], "A person enters it on each record");
  const x = read(book({ Bids: [["Bid", "Client", "Value", "Received", "Deadline"], ...[1, 2, 3].map((n, i): Cell[] => [`Bid ${n}`, `Client ${n}`, n * 100, { f: "TODAY()", v: 45000 }, { f: `D${i + 2}+30`, v: 45030 }])] }));
  assert.equal(x.rec.model.entities[0].fields.find((f) => f.label === "Deadline")!.calc!.volatile, true);
});

test("headings merged over columns and rows are read as the reader sees them", () => {
  const rows: Cell[][] = [["Region", "Q1", null, "Q2", null], [null, "Plan", "Actual", "Plan", "Actual"], ["North", 10, 12, 11, 9], ["South", 20, 18, 21, 25], ["West", 5, 6, 7, 8]];
  const x = read(book({ Sales: rows }, {}, {}, { Sales: ["A1:A2", "B1:C1", "D1:E1"] }));
  assert.deepEqual(x.rec.model.entities.map((e) => e.fields.map((f) => f.label)), [["Region", "Q1 Plan", "Q1 Actual", "Q2 Plan", "Q2 Actual"]]);
  assert.equal(x.rec.model.entities[0].rowCount, 3);
  assert.deepEqual(x.built.blocking, []);
  // Headings two rows tall with a timeline's numbers beside their lower half.
  const plan = read(book({ Plan: [["Activity", "Start", "Days", "Periods"], [null, null, null, 1, 2, 3], ["A", 1, 5], ["B", 2, 4], ["C", 4, 2]] }, {}, {}, { Plan: ["A1:A2", "B1:B2", "C1:C2"] }));
  assert.deepEqual(plan.inv.sheets[0].regions.map((r) => r.range), ["A2:C5"]);
  // One heading merged over the two columns its values are merged over is one column.
  const wide = read(book({ Jobs: [["Job", "Description", null, "Hours"], ["J1", "Paint", null, 4], ["J2", "Sand", null, 3], ["J3", "Clean", null, 1]] }, {}, {}, { Jobs: ["B1:C1", "B2:C2", "B3:C3", "B4:C4"] }));
  assert.deepEqual(wide.rec.model.entities.map((e) => e.fields.map((f) => f.label)), [["Job", "Description", "Hours"]]);
});

test("a value merged down over several rows is asked about, then given to the rows the owner says it covers", () => {
  const x = read(book({ Rota: [["Room", "Shift", "Hours"], ["Kitchen", "Early", 4], [null, "Late", 5], ["Hall", "Early", 3], [null, "Late", 2]] }, {}, {}, { Rota: ["A2:A3", "A4:A5"] }));
  const u = x.rec.unknowns.find((y) => y.affects.startsWith("merged:"))!;
  assert.equal(u.impact, "critical");
  assert.ok(x.built.blocking.includes(u.question));
  const rooms = (choice: string) => planMigration(x.inv, x.rec, buildSpec(x.rec, { answers: { [u.id]: { choice } } }).spec).records.map((r) => r.values.room);
  assert.deepEqual(rooms(u.options![0]), ["Kitchen", "Kitchen", "Hall", "Hall"]);
  assert.deepEqual(rooms(u.options![1]), ["Kitchen", undefined, "Hall", undefined]);
  assert.ok(decisions(x.rec).some((d) => d.kind === "merged-rows" && d.level === "blocks"));
  // Every record simply two rows tall: nothing to ask, and no record lost after the first.
  const tall = read(book({ Rota: [["Room", "Hours"], ["Kitchen", 4], [null, null], ["Hall", 3], [null, null], ["Attic", 1], [null, null]] }, {}, {}, { Rota: ["A2:A3", "B2:B3", "A4:A5", "B4:B5", "A6:A7", "B6:B7"] }));
  assert.deepEqual(tall.built.blocking, []);
  assert.deepEqual(planMigration(tall.inv, tall.rec, tall.built.spec).records.map((r) => r.values.room), ["Kitchen", "Hall", "Attic"]);
});

test("formats: a language tag is no currency, and a time of day is no date", () => {
  assert.deepEqual(["[$-409]mmmm d, yyyy", "[$-409]h:mm AM/PM", "h:mm", "[h]:mm", "[$€-407]#,##0", "m/d/yy h:mm", '"$"#,##0'].map(formatKind), ["date", "general", "general", "general", "currency", "date", "currency"]);
});

test("a workbook whose parts are named with backslashes, or that holds a formula SI cannot parse, is still read", () => {
  const zip = unzipSync(book({ Orders: orders }));
  const x = read(zipSync(Object.fromEntries(Object.entries(zip).map(([n, b]) => [n.replace(/\//g, "\\"), b]))));
  assert.equal(x.rec.model.entities[0].rowCount, 4);
  const y = read(book({ Invoice: [...orders, [null, null, "Subtotal", { f: "SUM(D2:D5)", v: 83 }], [null, null, "Count", { f: "SUBTOTAL(103,[Item])", v: 4 }]] }));
  assert.ok(y.built.blocking.length > 0);
});

test("a table Excel marks is read where Excel marks it, whatever sits around it", () => {
  // Two tables side by side under one heading row of the sheet, the first shorter than the second.
  const sheet: Cell[][] = [["Client", "Contoso", null, null], ["Item", "Price", "Task", "Owner"], ["Paper", 4, "Order", "Sam"], ["Ink", 9, "Print", "Ana"], [null, null, "Post", "Li"]];
  const x = read(book({ Plan: sheet }, {}, { Plan: { ref: "C2:D5" } }, {}));
  assert.ok(x.inv.sheets[0].regions.some((r) => r.range === "C2:D5"), JSON.stringify(x.inv.sheets[0].regions.map((r) => r.range)));
  // Excel's table has no headings SI can use: its entries are not dropped in silence.
  const bare = read(book({ Plan: [["Item", null, "Note"], ["Paper", "A4", "x"], ["Ink", "black", "y"]], Orders: orders }, {}, { Plan: { ref: "A1:C3" } }));
  assert.match(bare.built.blocking.join(), /Plan has 1 table \(A1:C3\) whose entries would not be brought/);
  assert.ok(decisions(bare.rec).some((d) => d.kind === "unread-table" && d.level === "blocks"));
});

test("a sum over several tables and single values is the sum of each", () => {
  const block = (at: number): Cell[][] => [["Service", "Hours", "Rate", "Amount"], ...[[1, 10], [2, 20]].map(([h, r], i): Cell[] => [`Task ${at + i}`, h, r, { f: `B${at + i}*C${at + i}`, v: h * r }])];
  const x = read(book({ Invoice: [...block(2), [], ...block(6), [], [null, null, "Shipping", null], [null, null, "Discount", 5], [null, null, "Total", { f: "SUM(D2:D3,D6:D7,D9)-D10", v: 95 }], [null, null, "Check", { f: "SUM(D9:D10)", v: 5 }]] }));
  assert.deepEqual(x.built.blocking, []);
  const doc = x.rec.model.entities.find((e) => e.form)!;
  assert.equal(doc.fields.find((f) => f.label === "Shipping")!.type, "number", "empty, but added up");
  assert.ok(x.fates.every((f) => f.fate === "calculated"));
});

test("rows of text nothing would hold are asked about; a title or an address is not", () => {
  const x = read(book({ Orders: [["Acme"], ["12 High Street", "Phone"], [], ...orders.map((r) => r.map((c) => (c && typeof c === "object" ? { f: c.f.replace(/\d+/g, (n) => String(Number(n) + 3)), v: c.v } : c))), [], ["January", null, "Theme", null, "Draft"]] }));
  assert.match(x.built.blocking.join(), /1 row of text on Orders \(10\) would not be brought/);
  assert.equal(x.built.blocking.length, 1);
  assert.ok(decisions(x.rec).some((d) => d.kind === "left-rows" && d.level === "blocks"));
  const loose = x.rec.unknowns.find((u) => u.affects === "loose-text")!;
  assert.match(loose.question, /^3 texts on Orders .*"Acme", "12 High Street", "Phone"/);
  assert.equal(loose.impact, "minor");
});

test("a name on a table's heading does not turn the table into a setting", () => {
  const x = read(book({ List: [["Done", "Task", null, "Done ", "Buy"], ["x", "Register", null, null, "Shoes"], ["x", "Call", null, "x", "Pens"], [null, "Pack", null, null, "Books"]] }, { ColumnTitle1: "List!$A$1" }));
  assert.deepEqual(x.rec.model.entities.map((e) => e.source.range), ["A1:B4", "D1:E4"]);
  assert.deepEqual(x.rec.model.parameters, []);
});

test("section titles, merged or not, tell tables and repeated labels apart", () => {
  const rows = (a: string): Cell[][] => [["Done", "Task", null, "Done", "Task"], ["x", `${a} 1`, null, null, `${a} 4`], [null, `${a} 2`, null, "x", `${a} 5`], ["x", `${a} 3`, null, null, `${a} 6`]];
  const x = read(book({ Checklist: [["School checklist"], [], ["To do", null, null, "To buy", null], ...rows("Item")] }, {}, {}, { Checklist: ["A1:E1", "A3:B3", "D3:E3"] }));
  assert.deepEqual(x.rec.model.entities.map((e) => e.label), ["Checklist: To do", "Checklist: To buy"]);
  const trip = read(book({ Trip: [["Departure"], ["Airline:", "Contoso Air"], ["Seat:", "4A"], [], ["Return"], ["Airline:", "Fabrikam Air"], ["Seat:", "9C"], ["Gate:", "B7"]] }));
  const doc = trip.rec.model.entities.find((e) => e.form)!;
  assert.deepEqual(doc.fields.filter((f) => f.source.cell).map((f) => f.label), ["Departure: Airline", "Departure: Seat", "Return: Airline", "Return: Seat", "Gate"]);
});

test("a table of results with nothing typed on it is not built as records that would be empty", () => {
  const sum: Cell[][] = [["Next review", "Days left", "Ordered"], [{ f: "TODAY()+30", v: 45030 }, { f: "A2-TODAY()", v: 30 }, { f: "SUM(Orders!B2:B5)", v: 10 }], [null, "  "]];
  const x = read(book({ Orders: orders, Overview: sum }));
  assert.ok(x.rec.model.entities.some((e) => e.source.sheet === "Overview"));
  assert.ok(x.fates.filter((f) => f.sheet === "Overview").every((f) => f.fate === "blocking"), JSON.stringify(x.fates.filter((f) => f.sheet === "Overview").map((f) => f.fate)));
});
