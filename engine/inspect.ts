/**
 * Deterministic workbook inspection: bytes in, an Inventory out. Never executes macros or external content, never
 * modifies the source, and records where every fact came from (sheet and cell or range).
 */
import { unzipSync } from "fflate";
import { googleExport } from "./google.ts";
import { compare, criteria, evaluate, isErr, evaluateCell, serialFromMs, SUPPORTED_FUNCTIONS, UnsupportedFunction, type CellFact, type Node, type Resolver, type Scalar, type Value } from "./calc.ts";
import { facts, isExternal, parseFormula, r1c1, shift, walk, type Expr } from "./formula.ts";
import { NameProblem, Names, type Host } from "./names.ts";
import { rewriteStructured, type TableDef } from "./structured.ts";
import { cellRef, colToNum, numToCol, parseCell, parseRange, parseSqref, rangeRef, type RangeAddr } from "./refs.ts";
import { sha256 } from "./sha256.ts";
import { dateFromText, numberFromText } from "./textvalues.ts";
import type { CellInv, ColumnProfile, DefinedName, FormFieldInv, FormatKind, Inventory, RegionInv, SheetInv, ValidationInv } from "./types.ts";
import { child, kids, local, parseXml, textOf, type XmlNode } from "./xml.ts";
import { readVbaProject } from "./vba.ts";
import { analyzeMacros, type MacroButton } from "./macros.ts";

export const LIMITS = { bytes: 25 * 1024 * 1024, uncompressed: 200 * 1024 * 1024, entries: 5000, cells: 2_000_000, sheets: 200 };

export class WorkbookRejected extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

/** What a file is, from its bytes (never from its name alone). */
export function sniff(bytes: Uint8Array, name: string): "xlsx" | "xls" | "csv" | "pdf" | "drive-shortcut" | "unknown" {
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return "pdf"; // %PDF
  // A Google Drive desktop ".gsheet" file is a small JSON pointer ({"url": …, "doc_id": …}), not the sheet's data.
  if (bytes.length < 4096 && /^\s*\{[\s\S]*"doc_id"\s*:/.test(new TextDecoder("utf-8", { fatal: false }).decode(bytes))) return "drive-shortcut";
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return "xlsx";
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return "xls";
  const head = bytes.subarray(0, 4096);
  let printable = 0;
  for (const b of head) if (b === 9 || b === 10 || b === 13 || (b >= 32 && b !== 127)) printable++;
  if (head.length && printable / head.length > 0.97 && /\.(csv|tsv|txt)$/i.test(name)) return "csv";
  return "unknown";
}

export function inspect(bytes: Uint8Array, name: string, opts: { now?: number } = {}): Inventory {
  if (bytes.length > LIMITS.bytes) throw new WorkbookRejected("TOO_LARGE", `The file is ${bytes.length} bytes; the limit is ${LIMITS.bytes}.`);
  if (!bytes.length) throw new WorkbookRejected("EMPTY", "The file is empty (0 bytes): nothing reached SI. A .gsheet file synced by Google Drive can arrive empty because the sheet itself lives online. In Google Sheets use File → Download → Microsoft Excel (.xlsx) and upload that, or paste the sheet's link.");
  const kind = sniff(bytes, name);
  if (kind === "xlsx") return inspectXlsx(bytes, name, opts);
  if (kind === "csv") return inspectCsv(new TextDecoder("utf-8", { fatal: false }).decode(bytes), name, bytes, opts);
  if (kind === "pdf") throw new WorkbookRejected("UNSUPPORTED_FORMAT", "This is a PDF, not a spreadsheet" + (/\/Creator\s*\(\s*(\xfe\xff)?[^)]*G\x00?o\x00?o\x00?g\x00?l\x00?e/.test(new TextDecoder("latin1").decode(bytes.subarray(0, 4096))) ? " (Google Sheets printed it)" : "") + ". A printout keeps the values but not the formulas, so the calculations cannot be recovered from it. In Google Sheets use File → Download → Microsoft Excel (.xlsx) and upload that, or paste the sheet's link.");
  if (kind === "drive-shortcut") throw new WorkbookRejected("UNSUPPORTED_FORMAT", "This .gsheet file is a Google Drive shortcut: it points to the sheet but holds none of its data. Paste the sheet's link instead, or in Google Sheets use File → Download → Microsoft Excel (.xlsx) and upload that.");
  if (kind === "xls") throw new WorkbookRejected("UNSUPPORTED_FORMAT", "This is a legacy .xls (BIFF) workbook. Save it as .xlsx (File → Save As → Excel Workbook) and upload that; .xls is not read yet.");
  throw new WorkbookRejected("UNSUPPORTED_FORMAT", "This is not an XLSX workbook or a CSV file.");
}

// ---------------------------------------------------------------------------------------------------------------
// XLSX

const BUILTIN_FORMATS: Record<number, string> = {
  0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 5: '"$"#,##0_);("$"#,##0)', 6: '"$"#,##0_);[Red]("$"#,##0)', 7: '"$"#,##0.00_);("$"#,##0.00)', 8: '"$"#,##0.00_);[Red]("$"#,##0.00)',
  9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??", 14: "mm-dd-yy", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM",
  20: "h:mm", 21: "h:mm:ss", 22: "m/d/yy h:mm", 37: "#,##0 ;(#,##0)", 38: "#,##0 ;[Red](#,##0)", 39: "#,##0.00;(#,##0.00)", 40: "#,##0.00;[Red](#,##0.00)", 44: '_("$"* #,##0.00_)',
  45: "mm:ss", 46: "[h]:mm:ss", 47: "mmss.0", 48: "##0.0E+0", 49: "@",
};

export function formatKind(fmt: string | undefined): FormatKind {
  if (!fmt || fmt === "General") return "general";
  if (fmt === "@") return "text";
  const stripped = fmt.replace(/"[^"]*"/g, (m) => (/[$€£¥]/.test(m) ? "$" : "")).replace(/\\./g, "").replace(/\[\$([^\]-]*)[^\]]*\]/g, (_, symbol) => (symbol ? "$" : "")).replace(/\[[^\]]*\]/g, "");
  if (/[$€£¥]/.test(stripped)) return "currency";
  if (/%/.test(stripped)) return "percent";
  // A time of day or a duration on its own ("h:mm", "[h]:mm") is no date: the number is kept, not read as a day in 1899.
  if (/[hs]/i.test(fmt.replace(/"[^"]*"/g, "")) && !/[yd]/i.test(stripped) && !/m{3}/i.test(stripped)) return "general";
  if (/[ymdhs]/i.test(stripped.replace(/E[+-]/g, ""))) return "date";
  if (/[0#?]/.test(stripped)) return "number";
  return "general";
}

function readZip(bytes: Uint8Array): Record<string, Uint8Array> {
  let entries = 0;
  let total = 0;
  try {
    return unzipSync(bytes, {
      filter: (f) => {
        if (++entries > LIMITS.entries) throw new WorkbookRejected("TOO_MANY_PARTS", "The workbook has too many parts.");
        total += f.originalSize;
        if (total > LIMITS.uncompressed) throw new WorkbookRejected("TOO_LARGE", "The workbook expands to more than the allowed size.");
        if (f.compression !== 0 && f.compression !== 8) throw new WorkbookRejected("UNSUPPORTED_FORMAT", "The workbook uses an unsupported compression method.");
        if (f.originalSize > 0 && f.size > 0 && f.originalSize / f.size > 1000) throw new WorkbookRejected("SUSPICIOUS", "A workbook part has an implausible compression ratio.");
        // Only parts we read. The macro project is read as data (its source text), never run; other binary payloads
        // (embeddings, ActiveX) are noted, never inflated.
        return /^(\[Content_Types\]\.xml|xl\/[^/]+\.xml|xl\/_rels\/.*|xl\/worksheets\/[^/]+\.xml|xl\/worksheets\/_rels\/.*|xl\/tables\/[^/]+\.xml|docProps\/core\.xml|xl\/vbaProject\.bin|xl\/drawings\/[^/]+\.(vml|xml)|xl\/charts\/chart[^/]*\.xml|xl\/drawings\/_rels\/.*|xl\/ctrlProps\/[^/]+\.xml)$/.test(slashes(f.name));
      },
    });
  } catch (e) {
    if (e instanceof WorkbookRejected) throw e;
    throw new WorkbookRejected("CORRUPT", `The workbook could not be opened as a zip package: ${(e as Error).message}`);
  }
}

/** Some programs write part names with "\\" for "/"; Excel opens those workbooks, so SI does. */
const slashes = (name: string) => name.replace(/\\/g, "/");

function listZipNames(bytes: Uint8Array): string[] {
  const names: string[] = [];
  try { unzipSync(bytes, { filter: (f) => { names.push(f.name); return false; } }); } catch { /* already validated */ }
  return names;
}

const dec = new TextDecoder("utf-8");
const xmlOf = (files: Record<string, Uint8Array>, path: string): XmlNode | undefined => (files[path] ? parseXml(dec.decode(files[path])) : undefined);

function rels(files: Record<string, Uint8Array>, path: string): Record<string, { target: string; type: string; external: boolean }> {
  const dir = path.slice(0, path.lastIndexOf("/") + 1);
  const file = path.slice(path.lastIndexOf("/") + 1);
  const doc = xmlOf(files, `${dir}_rels/${file}.rels`);
  const out: Record<string, { target: string; type: string; external: boolean }> = {};
  for (const r of kids(child(doc, "Relationships"), "Relationship")) {
    const external = r.attrs.TargetMode === "External";
    let target = r.attrs.Target;
    if (!external) target = target.startsWith("/") ? target.slice(1) : normalizePath(dir + target);
    out[r.attrs.Id] = { target, type: r.attrs.Type ?? "", external };
  }
  return out;
}
function normalizePath(p: string): string {
  const out: string[] = [];
  for (const seg of p.split("/")) { if (seg === "..") out.pop(); else if (seg !== ".") out.push(seg); }
  return out.join("/");
}

export function inspectXlsx(bytes: Uint8Array, name: string, opts: { now?: number } = {}): Inventory {
  const all = listZipNames(bytes).map(slashes);
  const files = Object.fromEntries(Object.entries(readZip(bytes)).map(([n, b]) => [slashes(n), b]));
  const warnings: string[] = [];
  const macros = all.some((n) => /vbaProject\.bin$/i.test(n));
  if (macros) warnings.push("The workbook contains a VBA macro project. Its source was read as text and analysed; none of it was run.");
  const externalLinks = all.filter((n) => /^xl\/externalLinks\//.test(n) && n.endsWith(".xml")).length;
  if (externalLinks) warnings.push(`The workbook links to ${externalLinks} external workbook(s). Their values are not fetched; formulas that use them are evaluated from cached values only.`);
  if (all.some((n) => /^xl\/(embeddings|activeX)\//.test(n))) warnings.push("The workbook has embedded objects or ActiveX controls; they were not opened.");

  const wbPath = "xl/workbook.xml";
  const wbDoc = child(xmlOf(files, wbPath), "workbook");
  if (!wbDoc) throw new WorkbookRejected("CORRUPT", "The package has no xl/workbook.xml.");
  const date1904 = child(wbDoc, "workbookPr")?.attrs.date1904 === "1" || child(wbDoc, "workbookPr")?.attrs.date1904 === "true";
  const wbRels = rels(files, wbPath);

  const shared: string[] = kids(child(xmlOf(files, "xl/sharedStrings.xml"), "sst"), "si").map(textOf);

  const styles = child(xmlOf(files, "xl/styles.xml"), "styleSheet");
  const custom: Record<number, string> = {};
  for (const f of kids(child(styles, "numFmts"), "numFmt")) custom[Number(f.attrs.numFmtId)] = f.attrs.formatCode;
  const xfFormats: string[] = kids(child(styles, "cellXfs"), "xf").map((xf) => { const id = Number(xf.attrs.numFmtId ?? 0); return custom[id] ?? BUILTIN_FORMATS[id] ?? "General"; });

  const sheetDefs = kids(child(wbDoc, "sheets"), "sheet");
  if (sheetDefs.length > LIMITS.sheets) throw new WorkbookRejected("TOO_LARGE", "The workbook has too many sheets.");
  const sheetNames = sheetDefs.map((s) => s.attrs.name);
  const definedNames = kids(child(wbDoc, "definedNames"), "definedName").map((d) => {
    const ref = d.text.trim();
    const m = /^(?:'((?:[^']|'')+)'|([^!]+))!(\$[A-Z]{1,3}\$\d+(?::\$[A-Z]{1,3}\$\d+)?)$/.exec(ref);
    const scope = d.attrs.localSheetId !== undefined ? sheetNames[Number(d.attrs.localSheetId)] : undefined;
    return { name: d.attrs.name, ref, ...(m ? { sheet: (m[1] ?? m[2]).replace(/''/g, "'"), range: m[3].replace(/\$/g, "") } : {}), hidden: d.attrs.hidden === "1" || d.attrs.hidden === "true", ...(scope ? { scope } : {}) } as DefinedName;
  }).filter((d) => !d.name.startsWith("_xlnm."));

  const tableFilters: { sheet: string; node: XmlNode; last: number }[] = [];
  // Every table in the workbook first: a formula on one sheet may use a table on another.
  const tableDefs: TableDef[] = sheetDefs.flatMap((def) => {
    const rid = def.attrs["r:id"] ?? Object.entries(def.attrs).find(([k]) => local(k) === "id")?.[1];
    const target = rid ? wbRels[rid]?.target : undefined;
    const doc = target ? child(xmlOf(files, target), "worksheet") : undefined;
    const sheetRels = target ? rels(files, target) : {};
    return kids(child(doc, "tableParts"), "tablePart").flatMap((tp) => {
      const id = Object.entries(tp.attrs).find(([k]) => local(k) === "id")?.[1];
      const tdoc = id && sheetRels[id] ? child(xmlOf(files, sheetRels[id].target), "table") : undefined;
      if (!tdoc) return [];
      const filter = child(tdoc, "autoFilter");
      if (filter && tdoc.attrs.ref) tableFilters.push({ sheet: def.attrs.name, node: filter, last: parseRange(tdoc.attrs.ref).end.row - Number(tdoc.attrs.totalsRowCount ?? 0) });
      return [{ name: tdoc.attrs.displayName ?? tdoc.attrs.name ?? "Table", sheet: def.attrs.name, ref: tdoc.attrs.ref ?? "", columns: kids(child(tdoc, "tableColumns"), "tableColumn").map((c) => c.attrs.name), totalsRowCount: Number(tdoc.attrs.totalsRowCount ?? 0), ...(tdoc.attrs.headerRowCount === "0" ? { headless: true as const } : {}) }];
    });
  });

  let totalCells = 0;
  const sheets: SheetInv[] = sheetDefs.map((def, index) => {
    const rid = def.attrs["r:id"] ?? Object.entries(def.attrs).find(([k]) => local(k) === "id")?.[1];
    const target = rid ? wbRels[rid]?.target : undefined;
    const doc = target ? child(xmlOf(files, target), "worksheet") : undefined;
    const state = (def.attrs.state ?? "visible") as SheetInv["state"];
    const cells: CellInv[] = [];
    const sharedMasters = new Map<string, { expr: Expr; row: number; col: number }>();
    for (const row of kids(child(doc, "sheetData"), "row")) {
      for (const c of kids(row, "c")) {
        const ref = c.attrs.r;
        if (!ref) continue;
        const { row: r, col } = parseCell(ref);
        const t = c.attrs.t ?? "n";
        const vNode = child(c, "v");
        const fNode = child(c, "f");
        let formula: string | undefined;
        let written: string | undefined;
        let google: CellInv["google"];
        let googleWritten: string | undefined;
        let arrayRef: string | undefined, whole = false;
        if (fNode) {
          if (fNode.text.trim()) formula = fNode.text.trim();
          const g = formula ? googleExport(formula) : null;
          if (g) { googleWritten = formula; google = g.kind; formula = g.kind === "anchor" ? g.original : undefined; }
          if (formula && tableDefs.length) {
            written = formula;
            try { formula = rewriteStructured(formula, tableDefs, { sheet: def.attrs.name, row: r, col }); } catch { /* left as written: reported as a parse error */ }
            if (formula === written) written = undefined;
          }
          if (fNode.attrs.t === "shared" && fNode.attrs.si !== undefined) {
            const key = fNode.attrs.si;
            if (formula) {
              try { sharedMasters.set(key, { expr: parseFormula(formula), row: r, col }); } catch { /* recorded at analysis */ }
            } else {
              const m = sharedMasters.get(key);
              if (m) formula = printShared(m.expr, r - m.row, col - m.col);
            }
          }
          if (fNode.attrs.t === "array" && formula) whole = true;
          if (whole && fNode.attrs.ref && fNode.attrs.ref !== ref) arrayRef = fNode.attrs.ref;
        }
        let value: Scalar = null;
        let type: CellInv["type"] = "n";
        const raw = vNode?.text;
        if (t === "s") { type = "s"; value = raw !== undefined && raw !== "" ? shared[Number(raw)] ?? "" : null; }
        else if (t === "inlineStr") { type = "s"; const is = child(c, "is"); value = is ? textOf(is) : ""; }
        // A formula's result saved as text that is exactly an error code: Google Sheets writes its errors this way
        // (Excel writes t="e"); read as the error it is, or every formula after it would compute with the text.
        else if (t === "str" && formula && /^#(REF!|N\/A|VALUE!|DIV\/0!|NAME\?|NUM!|NULL!|ERROR!)$/.test(raw ?? "")) { type = "e"; value = { err: raw! }; }
        else if (t === "str") { type = "s"; value = raw ?? ""; }
        else if (t === "b") { type = "b"; value = raw === "1"; }
        else if (t === "e") { type = "e"; value = { err: raw ?? "#VALUE!" }; }
        else { type = "n"; value = raw !== undefined && raw !== "" ? Number(raw) : null; }
        if (value === null && !formula) continue; // a styled but empty cell
        const numFmt = xfFormats[Number(c.attrs.s ?? 0)];
        const format = formatKind(numFmt);
        if (date1904 && format === "date" && typeof value === "number") value = value + 1462;
        cells.push({ ref, row: r, col, type, value: value ?? (formula ? "" : null), ...(formula ? { formula } : {}), ...(googleWritten ? { asWritten: googleWritten } : written ? { asWritten: written } : {}), ...(google ? { google } : {}), ...(arrayRef ? { array: arrayRef } : {}), ...(whole ? { whole: true as const } : {}), format, ...(numFmt && numFmt !== "General" ? { numFmt } : {}) });
      }
    }
    totalCells += cells.length;
    if (totalCells > LIMITS.cells) throw new WorkbookRejected("TOO_LARGE", "The workbook has too many populated cells for one inspection.");
    const validations: ValidationInv[] = kids(child(doc, "dataValidations"), "dataValidation").map((v) => {
      const f1 = child(v, "formula1")?.text;
      const list = v.attrs.type === "list" && f1 && /^".*"$/s.test(f1) ? f1.slice(1, -1).split(",").map((x) => x.trim()) : undefined;
      return { sqref: v.attrs.sqref, type: v.attrs.type ?? "any", ...(v.attrs.operator ? { operator: v.attrs.operator } : {}), ...(f1 !== undefined ? { formula1: f1 } : {}), ...(child(v, "formula2") && v.attrs.type !== "list" && ["between", "notBetween"].includes(v.attrs.operator ?? "between") ? { formula2: child(v, "formula2")!.text } : {}), ...(list ? { list } : {}), allowBlank: v.attrs.allowBlank === "1" || v.attrs.allowBlank === "true" };
    });
    if (kids(child(doc, "extLst"), "ext").some((e) => JSON.stringify(e).includes("dataValidation"))) warnings.push(`${def.attrs.name} has data validation stored in an extension (x14); it is not read.`);
    const conditionalFormats = kids(doc, "conditionalFormatting").map((cf) => ({
      sqref: cf.attrs.sqref,
      rules: kids(cf, "cfRule").map((r) => ({ type: r.attrs.type, ...(r.attrs.operator ? { operator: r.attrs.operator } : {}), formulas: kids(r, "formula").map((f) => f.text) })),
    }));
    const merged = kids(child(doc, "mergeCells"), "mergeCell").map((m) => m.attrs.ref);
    const sheetRels = target ? rels(files, target) : {};
    const tables = tableDefs.filter((t) => t.sheet === def.attrs.name).map(({ name, ref, columns, totalsRowCount, headless }) => ({ name, ref, columns, ...(totalsRowCount ? { totalsRowCount } : {}), ...(headless ? { headless } : {}) }));
    cells.sort((a, b) => a.row - b.row || a.col - b.col);
    const used = cells.length ? rangeRef({ start: { row: Math.min(...cells.map((c) => c.row)), col: Math.min(...cells.map((c) => c.col)) }, end: { row: Math.max(...cells.map((c) => c.row)), col: Math.max(...cells.map((c) => c.col)) } }) : undefined;
    return {
      name: def.attrs.name, index, state, ...(child(doc, "dimension") ? { dimension: child(doc, "dimension")!.attrs.ref } : {}), ...(used ? { usedRange: used } : {}),
      cellCount: cells.length, formulaCount: cells.filter((c) => c.formula).length, cells, merged, validations, conditionalFormats, tables, ...unseen(doc, cells, tableFilters.filter((f) => f.sheet === def.attrs.name)), regions: [], labelled: [], blankRows: [],
    };
  });
  const names = new Names(definedNames, sheets);
  for (const d of definedNames) Object.assign(d, names.describe(d));

  // When the workbook was last saved: its cached TODAY()/NOW() results were calculated about then.
  const modifiedNode = child(child(xmlOf(files, "docProps/core.xml"), "coreProperties"), "modified");
  const modified = modifiedNode ? textOf(modifiedNode).trim() : "";
  const savedAt = /^\d{4}-\d{2}-\d{2}T/.test(modified) && Number.isFinite(Date.parse(modified)) ? Date.parse(modified) : undefined;
  const anchors = sheets.flatMap((sh) => sh.cells.filter((c) => c.google === "anchor"));
  const spills = sheets.reduce((n, sh) => n + sh.cells.filter((c) => c.google === "spill").length, 0);
  if (anchors.length || spills) {
    const fns = [...new Set(anchors.map((c) => /^\s*([A-Za-z_][\w.]*)\s*\(/.exec(c.formula ?? "")?.[1]?.toUpperCase()).filter(Boolean))];
    warnings.push(`Exported from Google Sheets: ${anchors.length} formula(s) use Google Sheets functions Excel lacks${fns.length ? ` (${fns.join(", ")})` : ""}, and ${spills} cell(s) hold their spilled results. These cells' values are what Google showed when the file was exported.`);
  }
  // A Google Sheets export without wrapped formulas (an uploaded .xlsx edited in Sheets, then downloaded) is still
  // recognised, from three signs together: formulas keep the lower-case function names people typed (Excel always
  // stores them in capitals), the workbook declares the Mac VML namespace Google's exporter writes, and the package
  // has no docProps/app.xml (Excel and LibreOffice always write one).
  const lowerFn = sheets.flatMap((sh) => sh.cells.filter((c) => c.formula && !c.google && /(^|[^A-Za-z0-9_."!'$])[a-z][a-z0-9]*\(/.test(c.formula.replace(/"[^"]*"/g, '""')))).length;
  const signature = lowerFn > 0 && /xmlns:mv="urn:schemas-microsoft-com:mac:vml"/.test(dec.decode(files[wbPath] ?? new Uint8Array())) && !all.includes("docProps/app.xml");
  if (signature && !anchors.length && !spills) warnings.push(`Exported from Google Sheets: recognised by Google's export signature (${lowerFn} formula(s) keep lower-case function names, which Excel never writes; Google's workbook namespaces; no application properties). Google's function semantics are used where they differ from Excel's.`);
  resolveListRanges(sheets, names);
  // What a chart shows may be worked out on another sheet, often a hidden one.
  const charts = new Map<string, { on: string; sheet: string; range: string }>();
  for (const def of sheetDefs) {
    const rid = def.attrs["r:id"] ?? Object.entries(def.attrs).find(([k]) => local(k) === "id")?.[1], target = rid ? wbRels[rid]?.target : undefined, on = def.attrs.name;
    const drawings = Object.values(target ? rels(files, target) : {}).filter((x) => /\/drawings\/[^/]+\.xml$/.test(x.target));
    for (const chart of drawings.flatMap((x) => Object.values(rels(files, x.target))).filter((x) => /\/charts\/chart\w*\.xml$/.test(x.target))) {
      for (const [, text] of dec.decode(files[chart.target] ?? new Uint8Array()).matchAll(/<(?:\w+:)?f(?:\s[^>]*)?>([^<]+)<\//g)) {
        const plain = text.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
        let e: Expr; try { e = parseFormula(plain); } catch { continue; }
        for (const x of [e, ...names.through(e, { sheet: on, row: 1, col: 1 }).exprs.map((y) => y.expr)]) for (const ref of facts(x).refs) { const c = { on, sheet: canonicalSheet(sheets, ref.sheet ?? on), range: ref.range }; charts.set(JSON.stringify(c), c); }
      }
    }
  }
  return finish({ name, format: "xlsx", sha256: sha256(bytes), bytes: bytes.length }, { date1904, ...(anchors.length || spills || signature ? { producer: "google-sheets" as const } : {}), macros, definedNames, externalLinks, warnings, ...(savedAt ? { savedAt } : {}) }, sheets, opts, [...charts.values()]);
}

/**
 * The rows and columns of a sheet that people do not see. Excel marks a row a filter leaves out and a row hidden by hand
 * the same way, so a hidden row inside a filtered list is "filtered" only when its own value fails the filter, and
 * "unclear" otherwise: SUBTOTAL treats the two differently.
 */
function unseen(doc: XmlNode | undefined, cells: CellInv[], tables: { node: XmlNode; last: number }[]): Pick<SheetInv, "hiddenRows" | "hiddenColumns"> {
  const on = (v: string | undefined) => v === "1" || v === "true";
  const rows = kids(child(doc, "sheetData"), "row").filter((r) => on(r.attrs.hidden)).map((r) => Number(r.attrs.r)).filter((n) => n > 0);
  const used = cells.reduce((n, c) => Math.max(n, c.col), 0);
  const hiddenColumns = kids(child(doc, "cols"), "col").filter((c) => on(c.attrs.hidden)).flatMap((c) => { const out: number[] = []; for (let n = Number(c.attrs.min); n <= Math.min(Number(c.attrs.max), used); n++) out.push(n); return out; });
  const own = child(doc, "autoFilter");
  const filters = [...(own?.attrs.ref ? [{ node: own, last: Infinity }] : []), ...tables].map(({ node, last }) => ({ at: parseRange(node.attrs.ref.replace(/\$/g, "")), last, columns: kids(node, "filterColumn").filter((c) => c.children.length > 0) })).filter((f) => f.columns.length);
  const advanced = on(child(doc, "sheetPr")?.attrs.filterMode) && !filters.length;
  const valueAt = new Map(rows.length && filters.length ? cells.map((c) => [`${c.row}:${c.col}`, c.value]) : []);
  /** Whether a cell certainly fails one column's filter. Displayed numbers and dates are not compared: not certain. */
  const fails = (v: Scalar, column: XmlNode): boolean => {
    const list = child(column, "filters"), custom = child(column, "customFilters");
    if (list) return v === null || v === "" ? !on(list.attrs.blank) : typeof v === "string" && !kids(list, "dateGroupItem").length && !kids(list, "filter").some((f) => (f.attrs.val ?? "").toLowerCase() === v.toLowerCase());
    if (!custom || isErr(v)) return false;
    const tests = kids(custom, "customFilter").map((f) => criteria(`${({ notEqual: "<>", greaterThan: ">", greaterThanOrEqual: ">=", lessThan: "<", lessThanOrEqual: "<=" } as Record<string, string>)[f.attrs.operator ?? ""] ?? "="}${f.attrs.val ?? ""}`)(v));
    return tests.length > 0 && (on(custom.attrs.and) ? !tests.every(Boolean) : !tests.some(Boolean));
  };
  const hiddenRows = rows.map((row) => {
    const f = filters.find((x) => row > x.at.start.row && row <= Math.min(x.at.end.row, x.last));
    if (!f) return { row, why: advanced ? "unclear" as const : "hidden" as const };
    return { row, why: f.columns.some((c) => fails(valueAt.get(`${row}:${f.at.start.col + Number(c.attrs.colId ?? 0)}`) ?? null, c)) ? "filtered" as const : "unclear" as const };
  });
  return { ...(hiddenRows.length ? { hiddenRows } : {}), ...(hiddenColumns.length ? { hiddenColumns } : {}) };
}

function printShared(master: Expr, dRow: number, dCol: number): string {
  // Printed back to A1 text so the inventory shows each cell's own formula, as Excel displays it.
  const shifted = shift(master, dRow, dCol);
  return printA1(shifted);
}
function printA1(e: Expr): string {
  // print() from formula.ts keeps $ markers; import lazily to avoid a cycle-free duplicate.
  return printExpr(e);
}
import { print as printExpr } from "./formula.ts";

// ---------------------------------------------------------------------------------------------------------------
// CSV

export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const firstLine = src.slice(0, src.indexOf("\n") < 0 ? src.length : src.indexOf("\n"));
  const delim = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') { if (src[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"' && field === "") q = true;
    else if (c === delim) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((x) => x !== ""));
}

export function inspectCsv(text: string, name: string, bytes: Uint8Array, opts: { now?: number } = {}): Inventory {
  const rows = parseCsv(text);
  const warnings: string[] = [];
  const cells: CellInv[] = [];
  rows.forEach((r, ri) => r.forEach((raw, ci) => {
    if (raw === "") return;
    const ref = cellRef({ row: ri + 1, col: ci + 1 });
    let value: Scalar = raw;
    let format: FormatKind = "general";
    let type: CellInv["type"] = "s";
    if (/^[=+\-@]/.test(raw) && !/^[-+]?\d/.test(raw)) {
      warnings.push(`${ref} starts with ${raw[0]}: kept as text, never evaluated (formula injection guard).`);
    } else if (/^-?\$?\d{1,3}(,\d{3})*(\.\d+)?$|^-?\$?\d+(\.\d+)?$/.test(raw.trim())) {
      value = Number(raw.trim().replace(/[$,]/g, "")); type = "n"; format = raw.includes("$") ? "currency" : "general";
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
      const ms = Date.parse(`${raw.trim()}T00:00:00Z`);
      if (Number.isFinite(ms)) { value = serialFromMs(ms); type = "n"; format = "date"; }
    } else if (/^(true|false)$/i.test(raw.trim())) { value = raw.trim().toLowerCase() === "true"; type = "b"; }
    cells.push({ ref, row: ri + 1, col: ci + 1, type, value, format });
  }));
  const sheetName = name.replace(/\.[^.]+$/, "") || "Sheet1";
  const used = cells.length ? rangeRef({ start: { row: 1, col: 1 }, end: { row: Math.max(...cells.map((c) => c.row)), col: Math.max(...cells.map((c) => c.col)) } }) : undefined;
  const sheet: SheetInv = { name: sheetName, index: 0, state: "visible", ...(used ? { usedRange: used } : {}), cellCount: cells.length, formulaCount: 0, cells, merged: [], validations: [], conditionalFormats: [], tables: [], regions: [], labelled: [], blankRows: [] };
  warnings.push("CSV carries values only: no formulas, formats, validation or sheets. Calculations cannot be observed, only values.");
  return finish({ name, format: "csv", sha256: sha256(bytes), bytes: bytes.length }, { date1904: false, macros: false, definedNames: [], externalLinks: 0, warnings }, [sheet], opts);
}

// ---------------------------------------------------------------------------------------------------------------
// Shared analysis: formulas, dependencies, regions, recomputation.

export class Grid {
  private bySheet = new Map<string, Map<string, CellInv>>();
  private bounds = new Map<string, { rows: number; cols: number }>();
  private byRow = new Map<string, { cells: CellInv[]; unseen: Map<number, "hidden" | "filtered" | "unclear"> }>();
  constructor(sheets: SheetInv[]) {
    for (const s of sheets) {
      this.byRow.set(s.name.toLowerCase(), { cells: s.cells, unseen: new Map(s.hiddenRows?.map((r) => [r.row, r.why])) });
      const m = new Map<string, CellInv>();
      let rows = 0, cols = 0;
      for (const c of s.cells) { m.set(`${c.row},${c.col}`, c); rows = Math.max(rows, c.row); cols = Math.max(cols, c.col); }
      this.bySheet.set(s.name.toLowerCase(), m);
      this.bounds.set(s.name.toLowerCase(), { rows, cols });
    }
  }
  has(sheet: string) { return this.bySheet.has(sheet.toLowerCase()); }
  get(sheet: string, row: number, col: number): CellInv | undefined { return this.bySheet.get(sheet.toLowerCase())?.get(`${row},${col}`); }
  value(sheet: string, row: number, col: number): Scalar { const c = this.get(sheet, row, col); return c ? c.value : null; }
  /** The populated cells of a range, row by row, with what SUBTOTAL asks about them. */
  facts(sheet: string, r: RangeAddr): CellFact[] {
    const { cells, unseen } = this.byRow.get(sheet.toLowerCase())!, out: CellFact[] = [];
    let lo = 0, hi = cells.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cells[mid].row < r.start.row) lo = mid + 1; else hi = mid; }
    for (; lo < cells.length && cells[lo].row <= r.end.row; lo++) {
      const c = cells[lo];
      if (c.col < r.start.col || c.col > r.end.col) continue;
      const row = unseen.get(c.row);
      out.push({ v: c.value, ...(c.formula && usesSubtotal(c.formula) ? { subtotal: true as const } : {}), ...(row ? { row } : {}) });
    }
    return out;
  }
  range(sheet: string, r: RangeAddr): Scalar[][] {
    const b = this.bounds.get(sheet.toLowerCase()) ?? { rows: 0, cols: 0 };
    const endRow = Math.min(r.end.row, Math.max(b.rows, r.start.row));
    const endCol = Math.min(r.end.col, Math.max(b.cols, r.start.col));
    const out: Scalar[][] = [];
    for (let row = r.start.row; row <= endRow; row++) {
      const line: Scalar[] = [];
      for (let col = r.start.col; col <= endCol; col++) line.push(this.value(sheet, row, col));
      out.push(line);
    }
    return out;
  }
}

/** Whether a formula works something out with SUBTOTAL or AGGREGATE, anywhere in it: other subtotals leave its cell out. */
export const usesSubtotal = (formula: string) => /(?<![\w.])(?:_xlfn\.)?(?:SUBTOTAL|AGGREGATE)\(/i.test(formula.replace(/"[^"]*"/g, '""'));

/** A resolver that reads referenced cells' cached values: each formula is checked on its own inputs. What it cannot
 *  resolve is unknown (UnsupportedFunction), not an error value: Excel may well have worked it out. */
export function workbookResolver(grid: Grid, host: Host, names: Names, now: number, producer?: Inventory["workbook"]["producer"], whole?: boolean): Resolver {
  const elsewhere = (sheet: string) => { if (isExternal(sheet)) throw new UnsupportedFunction(`cells of another workbook (${sheet})`); };
  const named = (node: Node): Expr | null => {
    try { const d = names.find(node.name, host.sheet, node.sheet); return d ? names.expr(d, host) : null; }
    catch (e) { if (e instanceof NameProblem) throw new UnsupportedFunction(e.message); throw e; }
  };
  return {
    now: () => now,
    at: { row: host.row, col: host.col },
    // Google Sheets shows the values of a range beside the formula; Excel's ordinary formulas read one cell of it.
    ...(whole || producer === "google-sheets" ? { whole: true as const } : {}),
    ...(producer === "google-sheets" ? { dialect: "google-sheets" as const } : {}),
    resolve(node: Node, ev: (n: Node) => Value): Value {
      if (node.k === "ref") {
        const sheet = node.sheet ?? host.sheet;
        elsewhere(sheet);
        if (!grid.has(sheet)) { if (sheet.includes(":")) throw new UnsupportedFunction("the same cells on several sheets"); return { err: "#REF!" }; }
        if (!node.end) return grid.value(sheet, node.start.row, node.start.col);
        return grid.range(sheet, { start: node.start, end: node.end });
      }
      if (node.k === "name") { const e = named(node); return e ? ev(e as Node) : { err: "#NAME?" }; }
      return { err: "#VALUE!" };
    },
    refer(what: Node | string): Node | null {
      let e: Expr;
      if (typeof what === "string") { try { e = parseFormula(what); } catch { return null; } if (e.k !== "ref" && e.k !== "name") return null; }
      else e = what as Expr;
      return (e.k === "name" ? named(e as Node) : e) as Node | null;
    },
    cells(ref: Node) {
      const sheet = ref.sheet ?? host.sheet;
      elsewhere(sheet);
      return grid.has(sheet) ? grid.facts(sheet, { start: ref.start, end: ref.end ?? ref.start }) : { err: "#REF!" };
    },
  };
}

function sameValue(a: Scalar, b: Scalar): boolean {
  if (isErr(a) || isErr(b)) return isErr(a) && isErr(b) && a.err === b.err;
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  if ((a === null || a === "") && (b === null || b === "")) return true;
  if (a === null && b === 0) return true;
  return a === b || (typeof a === "string" && typeof b === "string" && a === b);
}

function finish(source: Inventory["source"], workbook: Inventory["workbook"], sheets: SheetInv[], opts: { now?: number }, charts: NonNullable<Inventory["charts"]> = []): Inventory {
  const grid = new Grid(sheets);
  const formulas: Inventory["formulas"] = [];
  const recompute: Inventory["recompute"] = { checked: 0, matched: 0, mismatched: [], volatile: [], unsupported: [] };
  const deps = new Map<string, number>(), names = new Names(workbook.definedNames, sheets);
  const now = opts.now ?? Date.now();
  for (const s of sheets) {
    for (const c of s.cells) {
      if (!c.formula) continue;
      let expr: Expr | undefined;
      let parseError: string | undefined;
      try { expr = parseFormula(c.formula); } catch (e) { parseError = (e as Error).message; }
      const f = expr ? facts(expr) : { refs: [], names: [], functions: [], volatile: false, constants: [] };
      const host = { sheet: s.name, row: c.row, col: c.col };
      const unresolved: string[] = [];
      // What a name reads, uses and depends on, its formula does too.
      if (expr && f.names.length) {
        const t = names.through(expr, host);
        unresolved.push(...t.problems);
        for (const x of t.exprs) {
          const g = facts(x.expr);
          f.refs.push(...g.refs); f.volatile ||= g.volatile;
          f.functions = [...new Set([...f.functions, ...g.functions])];
          if (x.def.problem) unresolved.push(x.def.problem);
        }
      }
      for (const r of f.refs) if (isExternal(r.sheet)) unresolved.push(`cells of another workbook (${r.sheet}!${r.range})`);
      const refs = [...new Map(f.refs.map((r) => ({ sheet: canonicalSheet(sheets, r.sheet ?? s.name), range: r.range })).map((r) => [`${r.sheet}!${r.range}`, r])).values()];
      const unsupported = f.functions.filter((fn) => !SUPPORTED_FUNCTIONS.has(fn) && !["IF", "IFS", "IFERROR", "IFNA"].includes(fn));
      for (const r of refs) if (r.sheet !== s.name) deps.set(`${s.name}\u0000${r.sheet}`, (deps.get(`${s.name}\u0000${r.sheet}`) ?? 0) + 1);
      formulas.push({ sheet: s.name, ref: c.ref, formula: c.formula, ...(c.asWritten ? { asWritten: c.asWritten } : {}), ...(expr ? { r1c1: r1c1(expr, c) } : {}), refs, names: f.names, ...(unresolved.length ? { unresolved: [...new Set(unresolved)] } : {}), functions: f.functions, unsupported, volatile: f.volatile, constants: f.constants, cached: c.value, ...(parseError ? { parseError } : {}) });
      if (!expr) continue;
      if (f.volatile) {
        recompute.volatile.push({ sheet: s.name, ref: c.ref });
        // Checked separately, as of the save date, and never counted with the strict check: a match is evidence the
        // rule is right, a difference may only mean the file was recalculated on another day.
        if (workbook.savedAt !== undefined && !unsupported.length) {
          const asOf = recompute.asOfSave ??= { savedAt: workbook.savedAt, checked: 0, matched: 0, differ: [] };
          asOf.checked++;
          try {
            const v = evaluateCell(expr as Node, workbookResolver(grid, host, names, workbook.savedAt, workbook.producer, c.whole));
            if (sameValue(v, c.value)) asOf.matched++; else asOf.differ.push({ sheet: s.name, ref: c.ref, cached: c.value, computed: v });
          } catch (e) { asOf.checked--; if (e instanceof UnsupportedFunction) recompute.unsupported.push({ sheet: s.name, ref: c.ref, fn: e.fn }); }
        }
        continue;
      }
      if (unsupported.length) { recompute.unsupported.push({ sheet: s.name, ref: c.ref, fn: unsupported[0] }); continue; }
      recompute.checked++;
      try {
        const reader = workbookResolver(grid, host, names, now, workbook.producer, c.whole), full = evaluate(expr as Node, reader);
        const v = Array.isArray(full) ? evaluateCell(expr as Node, reader) : full;
        if (sameValue(v, c.value)) recompute.matched++;
        else recompute.mismatched.push({ sheet: s.name, ref: c.ref, cached: c.value, computed: v });
        // A Google Sheets formula that spills: its other results were exported as plain values beside it, so each is
        // checked against the computed array (they are the inputs every reader of the spilled range depends on).
        // The same for an array formula (its results fill the range it names) and, in a Google Sheets workbook, for any
        // formula that returns several values (Google spills it; when something is in the way it shows #REF!).
        if (Array.isArray(full) && full.flat().length > 1 && (c.google === "anchor" || c.array || workbook.producer === "google-sheets")) checkSpill(recompute, grid, s.name, c, full);
      } catch (e) {
        if (e instanceof UnsupportedFunction) { recompute.checked--; recompute.unsupported.push({ sheet: s.name, ref: c.ref, fn: e.fn }); }
        else recompute.mismatched.push({ sheet: s.name, ref: c.ref, cached: c.value, computed: { err: (e as Error).message } });
      }
    }
    detectRegions(s);
  }
  const dependencies = [...deps].map(([k, n]) => { const [from, to] = k.split("\u0000"); return { from, to, formulas: n }; });
  return { version: 1, source, workbook, sheets, ...(charts.length ? { charts } : {}), formulas, dependencies, recompute };
}

function checkSpill(recompute: Inventory["recompute"], grid: Grid, sheet: string, anchor: CellInv, out: Scalar[][]) {
  const sp = recompute.spills ??= { anchors: 0, checked: 0, matched: 0, differ: [] };
  sp.anchors++;
  for (let i = 0; i < out.length; i++) for (let j = 0; j < (out[i]?.length ?? 0); j++) {
    if (i === 0 && j === 0) continue;
    const cell = grid.get(sheet, anchor.row + i, anchor.col + j);
    const ref = cellRef({ row: anchor.row + i, col: anchor.col + j });
    const saved = cell?.value ?? null;
    const computed = out[i][j] ?? null;
    // A cell in the way: in a wrapped Google export, anything not marked as a spilled result; otherwise, when the
    // formula itself saved #REF!, any cell that holds something (an array formula's own range is never in the way).
    const refused = isErr(anchor.value) ? anchor.value.err === "#REF!" : anchor.value === "#REF!";
    const blocked = !!cell && (anchor.google === "anchor" ? cell.google !== "spill" : !anchor.array && refused && cell.value !== null && cell.value !== "");
    sp.checked++;
    if (blocked) { sp.blocked ??= []; const b = sp.blocked.find((x) => x.sheet === sheet && x.anchor === anchor.ref); if (b) b.cells++; else sp.blocked.push({ sheet, anchor: anchor.ref, cells: 1 }); }
    if (sameValue(computed, saved)) sp.matched++;
    else sp.differ.push({ sheet, ref, anchor: anchor.ref, cached: saved, computed, ...(blocked ? { blocked: true } : {}) });
  }
}

const canonicalSheet = (sheets: SheetInv[], name: string) => sheets.find((s) => s.name.toLowerCase() === name.toLowerCase())?.name ?? name;

export function fieldName(header: string, used: Set<string>): string {
  const words = header.replace(/[^A-Za-z0-9 ]+/g, " ").trim().split(/\s+/).filter(Boolean);
  const split = words.flatMap((w) => w.split(/(?<=[a-z0-9])(?=[A-Z])/));
  let base = split.map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join("") || "field";
  if (/^\d/.test(base)) base = `f${base}`;
  if (["id", "__version"].includes(base)) base = `${base}Value`;
  let n = base, i = 2;
  while (used.has(n)) n = `${base}${i++}`;
  used.add(n);
  return n;
}

const AGGREGATES = new Set(["SUM", "SUBTOTAL", "AVERAGE", "COUNT", "COUNTA", "MIN", "MAX"]);
/**
 * A totals row: every formula is one aggregate over its own column ending on the row above (at least one is) or combines
 * only cells of the same row (a ratio of two totals), and
 * every other cell is blank or text (the "Total" label). Such a row summarises the records; it is not one.
 */
function isTotalsRow(row: CellInv[], start: number, end: number, first: number, above: number): boolean {
  const inSpan = row.filter((c) => c.col >= start && c.col <= end);
  const formulas = inSpan.filter((c) => c.formula);
  if (!formulas.length) return false;
  if (inSpan.some((c) => !c.formula && c.value !== null && c.value !== "" && typeof c.value !== "string")) return false;
  const sameRowOnly = (c: CellInv) => {
    let e: Expr;
    try { e = parseFormula(c.formula!); } catch { return false; }
    let ok = true;
    walk(e, (x) => { if (x.k === "ref" && (x.sheet || x.end || x.start.row !== c.row)) ok = false; if (x.k === "name") ok = false; });
    return ok;
  };
  let aggregates = 0;
  return formulas.every((c) => {
    if (sameRowOnly(c)) return true; // a ratio or difference of the row's own totals
    aggregates++;
    const m = /^\s*(?:'[^']+'!|[A-Za-z0-9_.]+!)?([A-Z]+)\(\s*\$?([A-Z]+)\$?(\d+)\s*:\s*\$?([A-Z]+)\$?(\d+)\s*\)\s*$/i.exec((c.formula ?? "").replace(/^SUBTOTAL\(\s*\d+\s*,/i, "SUM("));
    if (!m || !AGGREGATES.has(m[1].toUpperCase())) return false;
    const col = colToNum(m[2].toUpperCase());
    return col === c.col && colToNum(m[4].toUpperCase()) === c.col && Number(m[3]) <= first && Number(m[5]) === above;
  }) && aggregates > 0;
}

/** A formula somewhere in which rows of its own column, from the table's first row on and all above it, are aggregated. */
function sumsOwnColumn(c: CellInv, first: number, sheet: string): boolean {
  if (!c.formula) return false;
  let found = false;
  try {
    walk(parseFormula(c.formula), (x) => {
      if (x.k !== "fn" || !AGGREGATES.has(x.name.toUpperCase())) return;
      for (const a of x.args) if (a.k === "ref" && (!a.sheet || a.sheet === sheet) && a.end && a.start.col === c.col && a.end.col === c.col && a.start.row >= first && a.end.row > a.start.row && a.end.row < c.row) found = true;
    });
  } catch { return false; }
  return found;
}

/**
 * Where a table's records stop, when what follows them is not a record: the totals row Excel itself keeps for a table,
 * a row that adds up its own column (an invoice's subtotal, with the tax and total under it), or the headings of the
 * next section. Decided from the workbook's own table definitions and formulas, never from words such as "Total".
 *
 * Only what ends the table is cut off. When rows that look like records follow the totals (subtotals between groups),
 * the table is left as it is, and engine/coverage.ts asks the owner: cutting there would lose records.
 */
function recordsEnd(s: SheetInv, byRow: Map<number, CellInv[]>, heads: CellInv[], header: number, last: number): number {
  const start = heads[0].col, end = heads[heads.length - 1].col, first = header + 1;
  const at = (row: number) => (byRow.get(row) ?? []).filter((c) => c.col >= start && c.col <= end && (c.formula || (c.value !== null && c.value !== "")));
  const native = s.tables.map((t) => ({ at: parseRange(t.ref), totals: t.totalsRowCount ?? 0 })).find((t) => t.at.start.row === header && t.at.start.col <= end && t.at.end.col >= start);
  const nativeEnd = native ? native.at.end.row - native.totals : undefined;
  const repeats = (row: number) => at(row).filter((c) => heads.some((h) => h.col === c.col && String(h.value).trim().toLowerCase() === String(c.value).trim().toLowerCase())).length >= 2;
  const shape = (c: CellInv | undefined) => { try { return c?.formula ? r1c1(parseFormula(c.formula), c) : null; } catch { return null; } };
  // A column that adds up the rows above on every row is a running total: that is its rule, not the end of the table.
  const totals = (row: number) => at(row).some((c) => sumsOwnColumn(c, first, s.name) && shape(at(row - 1).find((x) => x.col === c.col)) !== shape(c));
  let stop: number | undefined;
  for (let row = first + 1; row <= last && stop === undefined; row++) if ((native?.totals && row === nativeEnd! + 1) || totals(row) || repeats(row)) stop = row;
  if (stop === undefined) return last;
  // Typed by hand like a record: half the columns filled in, and not a label with its value in the last of several
  // columns ("Tax rate | 5%").
  const record = (row: number) => {
    const typed = at(row).filter((c) => !c.formula), [label, value] = typed;
    const labelled = heads.length > 2 && typed.length === 2 && typeof label.value === "string" && typeof value.value === "number" && value.col === label.col + 1 && value.col === end;
    return typed.length >= Math.max(2, Math.ceil(heads.length / 2)) && !labelled;
  };
  // Below the end of Excel's own table, Excel has already said these are not its records. Otherwise the total is only the
  // end when no record follows it, and no later total adds up just the rows after it.
  if (!repeats(stop) && (nativeEnd === undefined || stop <= nativeEnd)) {
    for (let row = stop + 1; row <= (nativeEnd ?? last) && !repeats(row); row++) {
      if (record(row) || at(row).some((c) => sumsOwnColumn(c, stop! + 1, s.name))) return native?.totals ? Math.min(last, nativeEnd!) : last;
    }
  }
  let cut = stop - 1;
  if (nativeEnd !== undefined && nativeEnd < stop && nativeEnd >= first) {
    // Rows typed under Excel's table without extending it are records too.
    cut = nativeEnd;
    for (let row = nativeEnd + 1; row < stop; row++) if (record(row)) cut = row;
  }
  // A section's title sits alone on the row above its headings.
  if (repeats(stop) && cut === stop - 1 && cut > first && at(cut).length === 1 && typeof at(cut)[0].value === "string") cut--;
  return cut;
}

/** "Resource Name:" or "Resource Name: (Please Type)": a form label with its value elsewhere. */
const FORM_LABEL = /^\s*([A-Za-z][^:]{0,79}?)\s*:\s*(?:\([^)]*\)\s*)?$/;
/** "Manager: Sam Sample": a label with its value typed into the same cell. */
const FORM_INLINE = /^\s*([A-Za-z][^:]{0,59}?)\s*:\s*(?!\/\/)(\S.*?)\s*$/;
const SIGNOFF = /signature|signed|sign[- ]?off|approv/i;
export const formLabelText = (label: string) => label.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();

/**
 * A form's label rows: the row's first cell is a "Label:" (value beside it, or typed after the colon), and the row holds
 * at most four cells, alternating label and value. Two such rows are needed before a sheet is read as a form: one
 * "Note: …" line is not a form. Such rows are never a table's header row.
 */
function formRows(byRow: Map<number, CellInv[]>, edge: Edge): Map<number, FormFieldInv[]> {
  const out = new Map<number, FormFieldInv[]>();
  for (const [r, cells] of byRow) {
    const row = cells.filter((c) => c.value !== null && c.value !== "" || c.formula).sort((a, b) => a.col - b.col);
    if (!row.length || row.length > 4) continue;
    const fields: FormFieldInv[] = [];
    let ok = true;
    for (let i = 0; i < row.length; i++) {
      const c = row[i];
      const text = typeof c.value === "string" && !c.formula ? c.value : null;
      const label = text !== null ? FORM_LABEL.exec(text) : null;
      const inline = text !== null && !label && words(text) ? FORM_INLINE.exec(text) : null;
      if (label) {
        const next = row[i + 1];
        const isLabel = next && typeof next.value === "string" && !next.formula && (FORM_LABEL.test(next.value) || (FORM_INLINE.test(next.value) && words(next.value)));
        const value = next && next.col <= edge(c) + 3 && !isLabel ? next : undefined;
        if (value) i++;
        fields.push({ label: formLabelText(label[1]), labelRef: c.ref, ref: value?.ref ?? cellRef({ row: c.row, col: edge(c) + 1 }), value: value?.value ?? null, ...(value?.formula ? { formula: value.formula } : {}), ...(SIGNOFF.test(label[1]) ? { signoff: true } : {}) });
      } else if (inline) {
        fields.push({ label: formLabelText(inline[1]), labelRef: c.ref, ref: c.ref, value: inline[2], inline: true, ...(SIGNOFF.test(inline[1]) ? { signoff: true } : {}) });
      } else { ok = false; break; }
    }
    if (ok && fields.length && (fields[0].labelRef === row[0].ref)) out.set(r, fields);
  }
  return out;
}
/** The last column a cell takes up on the sheet: its own, or that of the merged range it starts. */
type Edge = (c: CellInv) => number;
function edges(s: SheetInv): Edge {
  const wide = new Map(s.merged.map((m) => parseRange(m)).filter((m) => m.end.col > m.start.col).map((m) => [`${m.start.row}:${m.start.col}`, m.end.col]));
  for (const m of s.merged.map((x) => parseRange(x))) if (m.end.col > m.start.col) wide.set(`${m.end.row}:${m.start.col}`, m.end.col); // a tall heading, read on its last row
  return (c) => wide.get(`${c.row}:${c.col}`) ?? c.col;
}

/**
 * Labels with their value right beside them, whatever else is on the row: "TERMS | | DISCOUNT | 0". The value is a
 * number, a formula, or a cell some formula reads by itself (a tax rate not filled in yet); beside "Label:" it may also
 * be text, or nothing. Text beside text without a colon stays unread: either could be the label.
 *
 * They describe one document only when something says so: two labels with colons, or a labelled formula that adds up a
 * table on the same sheet ("Subtotal | =SUM(F15:F23)"), with one label more.
 */
function besideLabels(s: SheetInv, byRow: Map<number, CellInv[]>, taken: (row: number, col: number) => boolean, edge: Edge): FormFieldInv[] {
  const out: FormFieldInv[] = [], filled = (c: CellInv) => Boolean(c.formula) || (c.value !== null && c.value !== "");
  const title = (t: string) => t.trim().toLowerCase() === s.name.trim().toLowerCase(); // the sheet's own heading, with a date beside it
  const label = (c: CellInv) => typeof c.value === "string" && !c.formula && !title(c.value) && /[A-Za-z]/.test(c.value) && c.value.trim().split(/\s+/).length <= 8 && c.value.trim().length <= 60 && !/[.!?]$/.test(c.value.trim().replace(/\b(no|nos|ref|acct|dept|qty)\.$/i, "$1"));
  const single = new Set<string>();
  let sums = false;
  const ranges: { row: number; col: number; to: number }[] = [];
  for (const c of s.cells) if (c.formula) try { walk(parseFormula(c.formula), (x) => { if (x.k !== "ref" || (x.sheet && x.sheet !== s.name)) return; if (!x.end) single.add(`${x.start.row}:${x.start.col}`); }); } catch { /* reported with the formula */ }
  for (const row of byRow.values()) {
    const cells = row.filter(filled).sort((a, b) => a.col - b.col);
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      if (!label(c) || taken(c.row, c.col)) continue;
      const colon = FORM_LABEL.exec(String(c.value)), at = edge(c) + 1, next = cells[i + 1]?.col === at ? cells[i + 1] : undefined;
      if (taken(c.row, at)) continue;
      const number = next && (next.formula || typeof next.value === "number" || typeof next.value === "boolean");
      if (!(number || (colon && (!next || !label(next) || !FORM_LABEL.test(String(next.value)))) || (!next && single.has(`${c.row}:${at}`)))) continue;
      const text = formLabelText(colon ? colon[1] : String(c.value).trim());
      if (!text) continue;
      out.push({ label: text, labelRef: c.ref, ref: next?.ref ?? cellRef({ row: c.row, col: at }), value: next?.value ?? null, ...(next?.formula ? { formula: next.formula } : {}), ...(colon && SIGNOFF.test(text) ? { signoff: true } : {}) });
      if (next) i++;
      if (next?.formula) try { walk(parseFormula(next.formula), (x) => { if (x.k === "ref" && x.end && (!x.sheet || x.sheet === s.name)) ranges.push({ row: x.start.row, col: x.start.col, to: x.end.row }); }); } catch { /* reported with the formula */ }
    }
  }
  sums = ranges.some((g) => s.regions.some((t) => g.row >= t.firstDataRow && g.to <= t.lastDataRow && g.col >= t.columns[0].col && g.col <= t.columns[t.columns.length - 1].col));
  const colons = out.filter((f) => /:\s*$/.test(String(s.cells.find((c) => c.ref === f.labelRef)!.value))).length;
  return colons >= 2 || (sums && out.length >= 2) || (s.form && out.length) ? out : [];
}
/** A label is a few words, not a sentence. */
const words = (t: string) => (t.split(":")[0].trim().split(/\s+/).length <= 8);

const within = (c: CellInv, r: { start: { row: number; col: number }; end: { row: number; col: number } }) => c.row >= r.start.row && c.row <= r.end.row && c.col >= r.start.col && c.col <= r.end.col;
/** Tables Excel marks on the sheet that hold entries and that SI did not read as they are marked: headings, first to last column. */
export function unreadTables(s: SheetInv): SheetInv["tables"] {
  return s.tables.filter((t) => {
    const at = parseRange(t.ref);
    if (!s.cells.some((c) => c.row > at.start.row && within(c, at) && !c.formula && c.value !== null && c.value !== "")) return false;
    return !s.regions.some((r) => r.headerRow === at.start.row && r.columns[0].col <= at.start.col && r.columns[r.columns.length - 1].col >= at.end.col);
  });
}

function detectRegions(s: SheetInv) {
  scanRegions(s, []);
  // Excel says where these tables are. The rest of the sheet is read again without them.
  const headed = (t: SheetInv["tables"][number]) => { const at = parseRange(t.ref), heads = s.cells.filter((c) => c.row === at.start.row && within(c, at) && !c.formula && typeof c.value === "string" && c.value.trim()); return !t.headless && at.end.col > at.start.col && heads.length === at.end.col - at.start.col + 1; };
  const marked = unreadTables(s).filter(headed);
  if (!marked.length) return;
  s.regions = []; s.labelled = []; s.blankRows = []; delete s.form; delete s.formCopies;
  scanRegions(s, marked);
}

function scanRegions(s: SheetInv, marked: SheetInv["tables"]) {
  const apart = marked.map((t) => parseRange(t.ref));
  const all = new Set(s.cells.map((c) => c.row));
  const byRow = new Map<number, CellInv[]>();
  for (const c of s.cells) if (!apart.some((a) => within(c, a))) { if (!byRow.has(c.row)) byRow.set(c.row, []); byRow.get(c.row)!.push(c); }
  const maxRow = Math.max(0, ...byRow.keys());
  const consumed = new Set<number>();
  // A heading merged across columns is one column when nothing sits under its covered part; otherwise it groups several.
  const hollow = (h: CellInv) => [1, 2, 3].every((k) => !(byRow.get(h.row + k) ?? []).some((c) => c.col > h.col && c.col <= edge(h) && (c.formula || (c.value !== null && c.value !== ""))));
  const isHeaderCell = (c: CellInv) => c.type === "s" && !c.formula && typeof c.value === "string" && c.value.trim() !== "";
  const edge = edges(s);
  for (const [i, a] of apart.entries()) {
    const heads = s.cells.filter((c) => c.row === a.start.row && within(c, a)), totals = marked[i].totalsRowCount ?? 0;
    // Rows left empty at the end of the table are room for more records.
    const last = Math.max(...s.cells.filter((c) => c.row > a.start.row && c.row <= a.end.row - totals && within(c, a) && (c.formula || (c.value !== null && c.value !== ""))).map((c) => c.row));
    if (!Number.isFinite(last)) continue;
    const used = new Set<string>();
    s.regions.push({ id: `${s.name}!${cellRef(a.start)}`, sheet: s.name, range: rangeRef({ start: a.start, end: { row: last, col: a.end.col } }), headerRow: a.start.row, firstDataRow: a.start.row + 1, lastDataRow: last, rowCount: last - a.start.row, columns: heads.sort((x, y) => x.col - y.col).map((h) => profileColumn(s, h, a.start.row + 1, last, used)), ...(totals ? { totalsRow: a.end.row } : {}) });
  }
  // Cells merged down over several rows. A heading is read on the last row it covers, beside the headings under a group.
  const tall = s.merged.map((m) => parseRange(m)).filter((m) => m.end.row > m.start.row).map((m) => ({ ...m, cell: byRow.get(m.start.row)?.find((c) => c.col === m.start.col) })).filter((m) => m.cell && m.cell.value !== null && m.cell.value !== "");
  const headsAt = (r: number) => {
    const own = (byRow.get(r) ?? []).filter((c) => !tall.some((m) => m.start.row === r && m.start.col === c.col && isHeaderCell(c)));
    return [...own, ...tall.filter((m) => m.end.row === r && isHeaderCell(m.cell!) && !consumed.has(m.start.row) && !own.some((c) => c.col === m.start.col)).map((m) => ({ ...m.cell!, row: r }))];
  };
  /** The heading merged over a column and its neighbours, one row up: "Q1" over "Plan" and "Actual". */
  const group = (h: CellInv, heads: CellInv[]) => {
    const g = (byRow.get(h.row - 1) ?? []).find((c) => isHeaderCell(c) && c.col <= h.col && edge(c) >= h.col && edge(c) > c.col);
    return g && !heads.every((x) => x.col >= g.col && x.col <= edge(g)) ? String(g.value).trim() : null;
  };
  const formed = formRows(byRow, edge);
  const form = formed.size >= 2 ? formed : new Map<number, FormFieldInv[]>();
  for (let r = 1; r <= maxRow; r++) {
    if (form.has(r)) continue;
    if (consumed.has(r)) continue;
    let row = headsAt(r);
    // Headings two rows tall, with other cells (a timeline's day numbers) beside their lower half: the headings stand alone.
    const high = row.filter((c) => tall.some((m) => m.end.row === r && m.start.col === c.col && m.cell!.value === c.value)).map((c) => c.col);
    if (high.length > 1) row = row.filter((c) => isHeaderCell(c) || (c.col >= Math.min(...high) && c.col <= Math.max(...high)));
    const allHeads = row.filter(isHeaderCell);
    if (allHeads.length < 2 || allHeads.length < row.length) continue;
    // Each contiguous run of headers is a candidate: a calculator puts its input table and its results side by side
    // on one row, separated by an empty column. A run beside another must have at least two rows of data.
    const sorted = [...allHeads].sort((a, b) => a.col - b.col);
    const runs: CellInv[][] = [];
    for (const h of sorted) { const last = runs[runs.length - 1]; if (last && (h.col === last[last.length - 1].col + 1 || (h.col === edge(last[last.length - 1]) + 1 && hollow(last[last.length - 1])))) last.push(h); else runs.push([h]); }
    let regionLast = r;
    for (const heads of runs) {
      if (heads.length < 2) continue;
      const cols = heads.map((h) => h.col);
      const start = cols[0], end = cols[cols.length - 1];
      // Data below: the first rows may be sparse (a timesheet's Sunday has a day and a date, no hours), so the fullest
      // of the next three rows decides, as long as the row right below is not empty.
      const below = [1, 2, 3].map((k) => (byRow.get(r + k) ?? []).filter((c) => c.col >= start && c.col <= end).length);
      if (!below[0]) continue;
      if (Math.max(...below.slice(0, below.findIndex((n) => !n) < 0 ? 3 : below.findIndex((n) => !n))) < Math.ceil(cols.length / 2)) continue;
      let last = r;
      for (let rr = r + 1; rr <= maxRow; rr++) {
        const inSpan = (byRow.get(rr) ?? []).filter((c) => c.col >= start && c.col <= end);
        if (form.get(rr)?.some((f) => f.signoff)) break;
        // An empty row under cells merged down from a record above belongs to that record.
        if (!inSpan.length) { if (tall.some((m) => m.start.row > r && m.start.row < rr && m.end.row >= rr && m.start.col >= start && m.start.col <= end)) continue; break; }
        last = rr;
      }
      if (runs.length > 1 && last - r < 2) continue;
      const records = recordsEnd(s, byRow, heads, r, last);
      if (records < last) last = isTotalsRow(byRow.get(records + 1) ?? [], start, end, r + 1, records) ? records + 1 : records;
      regionLast = Math.max(regionLast, last);
      const totalsRow = last - r >= 2 && isTotalsRow(byRow.get(last) ?? [], start, end, r + 1, last - 1) ? last : undefined;
      if (totalsRow) last -= 1;
      const used = new Set<string>();
      // Two columns with one name under different group headings carry the group's name: "Q1 Actual", "Q2 Actual".
      const plain = (h: CellInv) => String(h.value).trim().toLowerCase();
      const named = heads.map((h) => { const g = heads.some((x) => x !== h && plain(x) === plain(h)) ? group(h, heads) : null; return g ? { ...h, value: `${g} ${String(h.value).trim()}` } : h; });
      const spans = tall.filter((m) => m.start.row > r && m.start.row <= last && cols.includes(m.start.col) && s.cells.some((c) => c.row > m.start.row && c.row <= Math.min(m.end.row, last) && cols.includes(c.col) && (c.formula || (c.value !== null && c.value !== "")))).map((m) => ({ col: m.start.col, range: rangeRef({ start: m.start, end: m.end }), value: m.cell!.value }));
      const columns: ColumnProfile[] = named.sort((a, b) => a.col - b.col).map((h) => profileColumn(s, h, r + 1, last, used));
      s.regions.push({ id: `${s.name}!${cellRef({ row: r, col: start })}`, sheet: s.name, range: rangeRef({ start: { row: r, col: start }, end: { row: last, col: end } }), headerRow: r, firstDataRow: r + 1, lastDataRow: last, rowCount: last - r, columns, ...(totalsRow ? { totalsRow } : {}), ...(spans.length ? { spans } : {}) });
    }
    for (let rr = r; rr <= regionLast && regionLast > r; rr++) consumed.add(rr);
  }
  // Labelled values: a text label immediately left of a value or formula, outside every region.
  if (form.size) s.form = [...form].filter(([r]) => !consumed.has(r)).sort((a, b) => a[0] - b[0]).flatMap(([, f]) => f);
  if (s.form && s.form.length < 2) delete s.form;
  const inTable = (row: number, col: number) => s.regions.some((t) => row >= t.headerRow && row <= (t.totalsRow ?? t.lastDataRow) && col >= t.columns[0].col && col <= t.columns[t.columns.length - 1].col);
  const known = new Set((s.form ?? []).flatMap((f) => [f.labelRef, f.ref]));
  const beside = besideLabels(s, byRow, (row, col) => inTable(row, col) || known.has(cellRef({ row, col })), edge);
  if (beside.length) s.form = [...(s.form ?? []), ...beside].map((f) => ({ f, at: parseCell(f.labelRef) })).sort((a, b) => a.at.row - b.at.row || a.at.col - b.at.col).map((x) => x.f);
  // The same form filled in more than once down one sheet: every copy starts with the first label and repeats the
  // labels at the same offsets. Only then is it one form repeated; otherwise the labels stay one form.
  if (s.form) {
    const rowOf = (f: FormFieldInv) => parseCell(f.labelRef).row;
    const starts = s.form.filter((f) => f.label === s.form![0].label && f.labelRef.replace(/\d+$/, "") === s.form![0].labelRef.replace(/\d+$/, "")).map(rowOf);
    if (starts.length > 1) {
      const blocks = starts.map((st, i) => ({ firstRow: st, lastRow: (starts[i + 1] ?? maxRow + 1) - 1 }));
      const shape = (bl: { firstRow: number; lastRow: number }) => s.form!.filter((f) => rowOf(f) >= bl.firstRow && rowOf(f) <= bl.lastRow).map((f) => `${rowOf(f) - bl.firstRow}:${f.labelRef.replace(/\d+$/, "")}:${f.label}`).join("|");
      if (blocks.every((bl) => shape(bl) === shape(blocks[0]))) s.formCopies = blocks;
    }
  }
  for (const [r, row] of byRow) {
    if (consumed.has(r) || (s.form && form.has(r))) continue;
    for (const c of row) {
      if (!isHeaderCell(c)) continue;
      const right = row.filter((x) => x.col > c.col && x.col <= edge(c) + 3 && !isHeaderCell(x)).sort((a, b) => a.col - b.col)[0];
      if (right) s.labelled.push({ label: String(c.value), labelRef: c.ref, ref: right.ref, ...(right.formula ? { formula: right.formula } : {}), value: right.value });
    }
  }
  for (let r = 1; r < Math.max(0, ...all); r++) if (!all.has(r)) s.blankRows.push(r);
  // Several tables on one sheet: the text alone above each one says which is which.
  if (s.regions.length > 1) for (const t of s.regions) {
    const first = t.columns[0].col, last = t.columns[t.columns.length - 1].col;
    for (const row of [t.headerRow - 1, t.headerRow - 2]) {
      const over = s.cells.filter((c) => c.row === row && (c.formula || (c.value !== null && c.value !== "")) && c.col <= last && edge(c) >= first);
      if (!over.length) continue;
      const c = over[0], text = String(c.value).trim().replace(/\s+/g, " ");
      const taken = s.regions.some((o) => o !== t && row >= o.headerRow && row <= (o.totalsRow ?? o.lastDataRow) && c.col >= o.columns[0].col && c.col <= o.columns[o.columns.length - 1].col);
      if (over.length === 1 && !c.formula && typeof c.value === "string" && /[A-Za-z]/.test(text) && !/:\s*$/.test(text) && text.length <= 40 && words(text) && !taken && !s.form?.some((f) => f.labelRef === c.ref || f.ref === c.ref)) t.title = { ref: c.ref, text };
      break;
    }
  }
  if (marked.length) s.regions.sort((a, b) => a.headerRow - b.headerRow || a.columns[0].col - b.columns[0].col);
}

/**
 * A list validation whose choices are a range ('Lists'!$A$2:$A$9, or a defined name for one) offers the values in that
 * range, as the workbook saved them. They are read here, once every sheet is loaded; nothing is evaluated.
 */
function resolveListRanges(sheets: SheetInv[], names: Names) {
  for (const s of sheets) for (const v of s.validations) {
    if (v.type !== "list" || v.list || !v.formula1) continue;
    let text = v.formula1.trim().replace(/^=/, "");
    // A name may point at the list, or at a table's column that holds it.
    if (/^[A-Za-z_\\][\w.\\]*$/.test(text)) try {
      const named = names.find(text, s.name), e = named && names.expr(named, { sheet: s.name, row: 1, col: 1 });
      if (e?.k === "ref" && e.sheet && e.start.rowAbs) text = printExpr(e);
    } catch (e) { if (!(e instanceof NameProblem)) throw e; }
    const m = /^(?:'((?:[^']|'')+)'|([^'!]+))?!?(\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?)$/.exec(text.includes("!") ? text : `!${text}`);
    if (!m) continue;
    const sheetName = (m[1]?.replace(/''/g, "'") ?? m[2] ?? s.name) || s.name;
    const target = sheets.find((x) => x.name === sheetName);
    if (!target) continue;
    let rg; try { rg = parseRange(m[3].replace(/\$/g, "")); } catch { continue; }
    if ((rg.end.row - rg.start.row + 1) * (rg.end.col - rg.start.col + 1) > 1000) continue;
    const values: string[] = [];
    for (const c of target.cells) if (c.row >= rg.start.row && c.row <= rg.end.row && c.col >= rg.start.col && c.col <= rg.end.col && c.value !== null && c.value !== "" && !isErr(c.value)) values.push(String(c.value));
    if (!values.length) continue;
    v.list = [...new Set(values)];
    v.listFrom = `${sheetName}!${rangeRef(rg)}`;
  }
}

function constantFormula(f: string): boolean {
  try { const x = facts(parseFormula(f)); return !x.refs.length && !x.names.length && !x.volatile; } catch { return false; }
}
function profileColumn(s: SheetInv, h: CellInv, first: number, last: number, used: Set<string>): ColumnProfile {
  const cells: (CellInv | undefined)[] = [];
  const byKey = new Map(s.cells.filter((c) => c.col === h.col).map((c) => [c.row, c]));
  for (let r = first; r <= last; r++) cells.push(byKey.get(r));
  const counts = { number: 0, string: 0, boolean: 0, date: 0, error: 0, blank: 0, formula: 0 };
  const formulas = new Map<string, { count: number; example: string; ref: string; refs: string[] }>();
  const seen = new Map<string, string[]>();
  const original = new Map<string, string>();
  const nums: number[] = [];
  const formats = new Map<FormatKind, number>();
  for (const c of cells) {
    if (!c || c.value === null || c.value === "") { counts.blank++; if (!c?.formula) continue; }
    // A formula that reads no cell (=TRUE(), =12*4) is a typed constant, not a rule: profiled as its value.
    if (c.formula && !constantFormula(c.formula)) {
      counts.formula++;
      try {
        const key = r1c1(parseFormula(c.formula), c);
        const f = formulas.get(key) ?? { count: 0, example: c.formula, ref: c.ref, refs: [] };
        f.count++; f.refs.push(c.ref); formulas.set(key, f);
      } catch { /* parse errors are reported with the formula */ }
    }
    if (c.value === null || c.value === "") continue;
    if (isErr(c.value)) counts.error++;
    else if (typeof c.value === "boolean") counts.boolean++;
    else if (typeof c.value === "number") { if (c.format === "date") counts.date++; else counts.number++; nums.push(c.value); }
    else counts.string++;
    formats.set(c.format, (formats.get(c.format) ?? 0) + 1);
    const k = typeof c.value === "string" ? c.value.trim().toLowerCase() : JSON.stringify(c.value);
    seen.set(k, [...(seen.get(k) ?? []), c.ref]);
    if (!original.has(k)) original.set(k, typeof c.value === "string" ? c.value.trim() : String(c.value));
  }
  const dominant = [...formulas.entries()].sort((a, b) => b[1].count - a[1].count)[0];
  const populated = cells.filter((c) => c && c.value !== null && c.value !== "");
  const constantsInFormulaColumn = dominant && dominant[1].count >= Math.max(2, populated.length * 0.6) ? populated.filter((c) => !c!.formula).map((c) => c!.ref) : [];
  const numericish = counts.number + counts.date;
  const numericText = counts.number > counts.string ? populated.filter((c) => !c!.formula && typeof c!.value === "string" && Number.isFinite(numberFromText(c!.value))).map((c) => c!.ref) : [];
  const dateText = counts.date > counts.string ? populated.filter((c) => typeof c!.value === "string" && !c!.formula).map((c) => ({ ref: c!.ref, text: String(c!.value), reads: dateFromText(String(c!.value)) })) : [];
  // Spelling variants: only in a column of categories (few distinct values, mostly text), where they change grouping.
  const texts = populated.filter((c) => typeof c!.value === "string" && !c!.formula);
  const spellings: ColumnProfile["spellings"] = [];
  if (texts.length >= 4 && texts.length >= populated.length * 0.8) {
    const groups = new Map<string, Map<string, string[]>>();
    for (const c of texts) {
      const raw = String(c!.value);
      const key = raw.trim().replace(/\s+/g, " ").replace(/\.$/, "").toLowerCase();
      const g = groups.get(key) ?? new Map<string, string[]>();
      g.set(raw, [...(g.get(raw) ?? []), c!.ref]);
      groups.set(key, g);
    }
    if (groups.size <= Math.max(8, texts.length * 0.3)) for (const g of groups.values()) if (g.size > 1) {
      const ranked = [...g.entries()].sort((a, b) => b[1].length - a[1].length);
      spellings.push({ value: ranked[0][0], variants: ranked.slice(1).map(([text, refs]) => ({ text, refs })) });
    }
  }
  const typeName = (c: CellInv) => (isErr(c.value) ? "error" : typeof c.value === "number" ? (c.format === "date" ? "date" : "number") : typeof c.value);
  const typeCounts = new Map<string, number>();
  for (const c of populated) typeCounts.set(typeName(c!), (typeCounts.get(typeName(c!)) ?? 0) + 1);
  const domType = [...typeCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const typeOutliers = populated.filter((c) => typeName(c!) !== domType).map((c) => c!.ref);
  const duplicates = populated.length >= 3 && seen.size >= populated.length * 0.8 ? [...seen].filter(([, refs]) => refs.length > 1).map(([key, refs]) => ({ value: original.get(key) ?? key, refs })) : [];
  const validation = s.validations.find((v) => parseSqref(v.sqref).some((rg) => rg.start.col <= h.col && rg.end.col >= h.col && rg.start.row <= first && rg.end.row >= Math.min(last, first)));
  const fmt = [...formats.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "general";
  return {
    col: h.col, letter: numToCol(h.col), header: String(h.value).trim(), field: fieldName(String(h.value), used),
    cells: { first: cellRef({ row: first, col: h.col }), last: cellRef({ row: last, col: h.col }) },
    counts, distinct: seen.size, duplicates,
    ...(dominant ? { dominantFormula: { r1c1: dominant[0], example: dominant[1].example, exampleRef: dominant[1].ref, count: dominant[1].count } } : {}),
    ...(formulas.size > 1 ? { otherFormulas: [...formulas].filter(([k]) => k !== dominant[0]).map(([k, f]) => ({ r1c1: k, example: f.example, refs: f.refs })) } : {}),
    constantsInFormulaColumn, numericText, dateText, spellings, typeOutliers, format: fmt, ...(validation ? { validation } : {}),
    samples: populated.slice(0, 5).map((c) => c!.value),
    ...(nums.length ? { min: Math.min(...nums), max: Math.max(...nums) } : {}),
  };
}

export { colToNum, parseRange, walk, compare };
