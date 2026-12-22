import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { decisions } from "../assist/decisions.ts";
import { COVERAGE_HOLD, formulaFates } from "../engine/coverage.ts";
import { understand } from "../engine/macro-evidence.ts";
import { planMigration } from "../engine/migrate.ts";
import { numToCol } from "../engine/refs.ts";
import { buildSpec } from "../engine/spec.ts";
import { appId } from "../factory/generate.ts";

type Cell = string | number | null | { f: string; v: number | string };
/** A small workbook, invented here. Names are workbook-wide defined names. */
function book(sheets: Record<string, Cell[][]>, names: Record<string, string> = {}, tables: Record<string, { ref: string; totals?: number }> = {}): Uint8Array {
  const ns = "http://schemas.openxmlformats.org", esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"), titles = Object.keys(sheets);
  const cell = (c: Cell, ref: string) => c === null ? "" : typeof c === "string" ? `<c r="${ref}" t="inlineStr"><is><t>${esc(c)}</t></is></c>` : typeof c === "number" ? `<c r="${ref}"><v>${c}</v></c>`
    : `<c r="${ref}"${typeof c.v === "string" ? ' t="str"' : ""}><f>${esc(c.f)}</f><v>${c.v}</v></c>`;
  const out: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<Types xmlns="${ns}/package/2006/content-types"/>`),
    "xl/workbook.xml": strToU8(`<workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets>${titles.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><definedNames>${Object.entries(names).map(([k, v]) => `<definedName name="${k}">${v}</definedName>`).join("")}</definedNames></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<Relationships xmlns="${ns}/package/2006/relationships">${titles.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`),
  };
  titles.forEach((n, i) => { out[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(`<worksheet xmlns="${ns}/spreadsheetml/2006/main"><sheetData>${sheets[n].map((row, r) => `<row r="${r + 1}">${row.map((c, k) => cell(c, `${numToCol(k + 1)}${r + 1}`)).join("")}</row>`).join("")}</sheetData>${tables[n] ? `<tableParts count="1"><tablePart r:id="t1"/></tableParts>` : ""}</worksheet>`.replace("<worksheet ", `<worksheet xmlns:r="${ns}/officeDocument/2006/relationships" `));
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
  assert.ok(built.blocking.length > 0, "SI does not calculate them yet, so it does not build");
  const cited = rec.unknowns.filter((u) => u.impact === "critical").flatMap((u) => u.evidence).map((id) => rec.evidence.find((e) => e.id === id)!.range).join(",");
  for (const ref of ["D6", "D7", "D8", "D9"]) assert.match(cited, new RegExp(`\\b${ref}\\b`), `${ref} is accounted for`);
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
