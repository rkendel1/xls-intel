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
function book(sheets: Record<string, Cell[][]>, names: Record<string, string> = {}): Uint8Array {
  const ns = "http://schemas.openxmlformats.org", esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"), titles = Object.keys(sheets);
  const cell = (c: Cell, ref: string) => c === null ? "" : typeof c === "string" ? `<c r="${ref}" t="inlineStr"><is><t>${esc(c)}</t></is></c>` : typeof c === "number" ? `<c r="${ref}"><v>${c}</v></c>`
    : `<c r="${ref}"${typeof c.v === "string" ? ' t="str"' : ""}><f>${esc(c.f)}</f><v>${c.v}</v></c>`;
  const out: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<Types xmlns="${ns}/package/2006/content-types"/>`),
    "xl/workbook.xml": strToU8(`<workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets>${titles.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><definedNames>${Object.entries(names).map(([k, v]) => `<definedName name="${k}">${v}</definedName>`).join("")}</definedNames></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<Relationships xmlns="${ns}/package/2006/relationships">${titles.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`),
  };
  titles.forEach((n, i) => { out[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(`<worksheet xmlns="${ns}/spreadsheetml/2006/main"><sheetData>${sheets[n].map((row, r) => `<row r="${r + 1}">${row.map((c, k) => cell(c, `${numToCol(k + 1)}${r + 1}`)).join("")}</row>`).join("")}</sheetData></worksheet>`); });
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

test("totals and repeated headings read as records stop the application, and say which rows", () => {
  const rows: Cell[][] = [...orders, ["Subtotal", null, null, { f: "SUM(D2:D5)", v: 83 }], ["Item", "Quantity", "Price", "Amount"], ["Item 5", 1, 9, { f: "B8*C8", v: 9 }]];
  const { rec, built } = read(book({ Orders: rows }));
  const u = rec.unknowns.find((x) => x.affects.startsWith("rows:"));
  if (rec.model.entities.some((e) => e.source.lastDataRow >= 6)) {
    assert.match(u!.question, /^Orders rows 6–7 look like totals or repeated headings/);
    assert.ok(built.blocking.includes(u!.question));
  } else assert.equal(u, undefined);
  // The totals of most real invoices are wrapped or worked out from one another.
  const wrapped = read(book({ Invoice: [...orders, [null, null, "Subtotal", { f: 'IFERROR(SUM(D2:D5),"0")', v: 83 }], [null, null, "Tax", { f: "D6*0.05", v: 4.15 }], [null, null, "Total", { f: "D6+D7", v: 87.15 }]] }));
  const w = wrapped.rec.unknowns.find((x) => x.affects.startsWith("rows:"));
  assert.match(w!.question, /^Invoice rows 6–8 look like totals/);
  // A running balance reads the row above as every row does: those are records.
  const register = read(book({ Register: [["Item", "In", "Balance"], ["Opening", 5, { f: "B2", v: 5 }], ...[3, 4, 5].map((r): Cell[] => [`Entry ${r}`, 1, { f: `C${r - 1}+B${r}`, v: r + 3 }])] }));
  assert.ok(!register.rec.unknowns.some((x) => x.affects.startsWith("rows:")));
  // A running or per-row SUM across a record is not a total of the rows above it.
  const across = read(book({ Orders: [["Item", "Jan", "Feb", "Total"], ...[1, 2, 3].map((n): Cell[] => [`Item ${n}`, n, n, { f: `SUM(B${n + 1}:C${n + 1})`, v: 2 * n }])] }));
  assert.ok(!across.rec.unknowns.some((x) => x.affects.startsWith("rows:")));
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
