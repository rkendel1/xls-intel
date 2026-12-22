/** Small invented workbooks for the tests, as .xlsx bytes that SI and LibreOffice both read. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import type { Scalar } from "../engine/calc.ts";
import { inspect } from "../engine/inspect.ts";
import { numToCol, parseRange } from "../engine/refs.ts";

export type Cell = string | number | null | { f: string; v?: number | string | { err: string } };
/** A defined name that belongs to one sheet, or is hidden. */
export type Name = { name: string; ref: string; scope?: string; hidden?: true };
export interface Extra { state?: "hidden" | "veryHidden"; hiddenRows?: number[]; hiddenColumns?: string[]; /** Inside <autoFilter>. */ filter?: { ref: string; columns?: string }; /** The filter is a table's own. */ tableFilter?: string }

/** `names`: workbook-wide names by definition, or a list with scopes. A formula without `v` has no saved result. */
export function book(sheets: Record<string, Cell[][]>, names: Record<string, string> | Name[] = {}, tables: Record<string, { ref: string; totals?: number; name?: string }> = {}, merges: Record<string, string[]> = {}, extra: Record<string, Extra> = {}): Uint8Array {
  const ns = "http://schemas.openxmlformats.org", esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"), titles = Object.keys(sheets), list: Name[] = Array.isArray(names) ? names : Object.entries(names).map(([name, ref]) => ({ name, ref }));
  const cell = (c: Cell, ref: string) => c === null ? "" : typeof c === "string" ? `<c r="${ref}" t="inlineStr"><is><t>${esc(c)}</t></is></c>` : typeof c === "number" ? `<c r="${ref}"><v>${c}</v></c>`
    : `<c r="${ref}"${typeof c.v === "string" ? ' t="str"' : typeof c.v === "object" ? ' t="e"' : ""}><f>${esc(c.f)}</f>${c.v === undefined ? "" : `<v>${typeof c.v === "object" ? c.v.err : c.v}</v>`}</c>`;
  const type = (path: string, t: string) => `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${t}+xml"/>`;
  const out: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${type("xl/workbook.xml", "sheet.main")}${titles.map((n, i) => type(`xl/worksheets/sheet${i + 1}.xml`, "worksheet") + (tables[n] ? type(`xl/tables/table${i + 1}.xml`, "table") : "")).join("")}</Types>`),
    "_rels/.rels": strToU8(`<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    "xl/workbook.xml": strToU8(`<workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets>${titles.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}"${extra[n]?.state ? ` state="${extra[n].state}"` : ""} r:id="rId${i + 1}"/>`).join("")}</sheets>${list.length ? `<definedNames>${list.map((d) => `<definedName name="${d.name}"${d.scope ? ` localSheetId="${titles.indexOf(d.scope)}"` : ""}${d.hidden ? ' hidden="1"' : ""}>${esc(d.ref)}</definedName>`).join("")}</definedNames>` : ""}</workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<Relationships xmlns="${ns}/package/2006/relationships">${titles.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`),
  };
  titles.forEach((n, i) => {
    const x = extra[n] ?? {}, t = tables[n];
    out[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(`<worksheet xmlns:r="${ns}/officeDocument/2006/relationships" xmlns="${ns}/spreadsheetml/2006/main">${x.hiddenColumns ? `<cols>${x.hiddenColumns.map((c) => { const k = parseRange(`${c}1`).start.col; return `<col min="${k}" max="${k}" width="9" hidden="1"/>`; }).join("")}</cols>` : ""}<sheetData>${sheets[n].map((row, r) => `<row r="${r + 1}"${x.hiddenRows?.includes(r + 1) ? ' hidden="1"' : ""}>${row.map((c, k) => cell(c, `${numToCol(k + 1)}${r + 1}`)).join("")}</row>`).join("")}</sheetData>${x.filter ? `<autoFilter ref="${x.filter.ref}">${x.filter.columns ?? ""}</autoFilter>` : ""}${merges[n] ? `<mergeCells>${merges[n].map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : ""}${t ? `<tableParts count="1"><tablePart r:id="t1"/></tableParts>` : ""}</worksheet>`);
    if (!t) return;
    const at = parseRange(t.ref), head = sheets[n][at.start.row - 1].slice(at.start.col - 1, at.end.col), name = t.name ?? `T${i}`;
    out[`xl/worksheets/_rels/sheet${i + 1}.xml.rels`] = strToU8(`<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="t1" Type="${ns}/officeDocument/2006/relationships/table" Target="../tables/table${i + 1}.xml"/></Relationships>`);
    out[`xl/tables/table${i + 1}.xml`] = strToU8(`<table xmlns="${ns}/spreadsheetml/2006/main" id="${i + 1}" name="${name}" displayName="${name}" ref="${t.ref}"${t.totals ? ` totalsRowCount="${t.totals}"` : ""}>${x.tableFilter !== undefined ? `<autoFilter ref="${t.ref.replace(/\d+$/, String(at.end.row - (t.totals ?? 0)))}">${x.tableFilter}</autoFilter>` : ""}<tableColumns count="${head.length}">${head.map((h, k) => `<tableColumn id="${k + 1}" name="${esc(String(h))}"/>`).join("")}</tableColumns></table>`);
  });
  return zipSync(out);
}

export const hasLibreOffice = spawnSync("soffice", ["--version"], { encoding: "utf8" }).status === 0;
/** Every cell of a workbook as LibreOffice works it out: a second opinion that shares no code with SI. */
export function recalculated(bytes: Uint8Array): Map<string, Scalar> {
  const dir = mkdtempSync(join(tmpdir(), "si-recalc-"));
  try {
    writeFileSync(join(dir, "in.xlsx"), bytes);
    const r = spawnSync("soffice", [`-env:UserInstallation=file://${join(dir, "profile")}`, "--headless", "--convert-to", "xlsx", "--outdir", join(dir, "out"), join(dir, "in.xlsx")], { encoding: "utf8", timeout: 90_000 });
    if (r.status !== 0) throw new Error(r.stderr);
    return new Map(inspect(new Uint8Array(readFileSync(join(dir, "out", "in.xlsx"))), "out.xlsx").sheets.flatMap((s) => s.cells.map((c) => [`${s.name}!${c.ref}`, c.value] as const)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
