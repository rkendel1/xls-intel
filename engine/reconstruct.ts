/**
 * Deterministic reconstruction: from an Inventory to evidence-backed findings, explicit unknowns, and a structured
 * business model. Every finding cites evidence (sheet + cell/range). OBSERVED is what the workbook states; INFERRED is
 * an interpretation with its basis and confidence; PROPOSED is a change the customer decides on.
 */
import { unusedHidden } from "./coverage.ts";
import { GOOGLE_KEPT } from "./google.ts";
import { evaluateCell, isErr, subtotalOf, SUPPORTED_FUNCTIONS, type Node, type Scalar } from "./calc.ts";
import { parseFormula, refText, shift, walk, type Expr } from "./formula.ts";
import { fieldName, Grid, usesSubtotal, workbookResolver } from "./inspect.ts";
import { Names } from "./names.ts";
import type { BusinessModel, Category, Classification, EntityModel, Evidence, FieldModel, Finding, ParameterModel, Reconstruction, ReportModel, SpecExpr, Trace, TraceStep, Unknown, WorkflowModel } from "./model.ts";
import { cellRef, numToCol, parseCell, parseRange } from "./refs.ts";
import { sha256 } from "./sha256.ts";
import { numberFromText } from "./textvalues.ts";
import type { CellInv, ColumnProfile, FormFieldInv, Inventory, RegionInv, SheetInv } from "./types.ts";

const AGG_FUNCTIONS = new Set(["SUMIF", "SUMIFS", "COUNTIF", "COUNTIFS", "AVERAGEIF", "MAXIFS", "MINIFS", "SUM", "COUNT", "COUNTA", "AVERAGE", "MAX", "MIN"]);

export function camel(s: string): string {
  const w = s.replace(/[^A-Za-z0-9 ]+/g, " ").trim().split(/\s+/).flatMap((x) => x.split(/(?<=[a-z0-9])(?=[A-Z])/)).filter(Boolean);
  const out = w.map((x, i) => (i ? x[0].toUpperCase() + x.slice(1).toLowerCase() : x.toLowerCase())).join("");
  return /^\d/.test(out) ? `x${out}` : out || "item";
}
export function singular(s: string): string {
  if (/ies$/i.test(s)) return s.replace(/ies$/i, "y");
  if (/(ss|us)$/i.test(s)) return s;
  if (/(ches|shes|xes|ses)$/i.test(s)) return s.replace(/es$/i, "");
  return s.replace(/s$/i, "");
}

class Builder {
  evidence = new Map<string, Evidence>();
  findings: Finding[] = [];
  unknowns: Unknown[] = [];
  inv: Inventory;
  constructor(inv: Inventory) { this.inv = inv; }
  ev(e: Omit<Evidence, "id">): string {
    const id = `ev_${sha256(`${this.inv.source.sha256}|${e.kind}|${e.sheet ?? ""}|${e.range ?? ""}|${e.detail}`).slice(0, 16)}`;
    if (!this.evidence.has(id)) this.evidence.set(id, { id, ...e });
    return id;
  }
  find(classification: Classification, category: Category, title: string, statement: string, evidence: string[], extra: Partial<Finding> & { rule: string }): Finding {
    const { rule, ...rest } = extra;
    if (!evidence.length) throw new Error(`Finding without evidence: ${title}`);
    const id = `fd_${sha256(`${classification}|${category}|${title}|${evidence.join(",")}`).slice(0, 16)}`;
    const f: Finding = { id, classification, category, title, statement, evidence, source: `deterministic:${rule}`, ...rest };
    if (!this.findings.some((x) => x.id === id)) this.findings.push(f);
    return f;
  }
  unknown(u: Omit<Unknown, "id"> & { key: string }): Unknown {
    const { key, ...rest } = u;
    const id = `uq_${sha256(`${this.inv.source.sha256}|${key}`).slice(0, 16)}`;
    const x: Unknown = { id, ...rest };
    if (!this.unknowns.some((y) => y.id === id)) this.unknowns.push(x);
    return x;
  }
}

/**
 * True when a column's formula reads nothing the row's people type in: only other sheets, defined names, fixed cells
 * outside the grid, and same-row cells of the grid's other computed columns (a share of a total, a lookup keyed on a
 * neighbouring computed cell). Such a column is worked out from elsewhere; the grid is a summary, not a list of records.
 */
/** The application's own pages: a table or report by one of these names would be a second entry of that name in the menu. */
const PAGES = ["home", "reports", "settings"];

/** Tables that would share a name with each other, or with a page, each take their first column heading as well. */
function tellApart(entities: EntityModel[], taken: string[], headers: (e: EntityModel) => string[]) {
  const key = (l: string) => l.trim().toLowerCase(), pages = new Set(taken.map(key));
  const shared = entities.filter((e) => pages.has(key(e.label)) || entities.some((x) => x !== e && key(x.label) === key(e.label)));
  const used = new Set([...pages, ...entities.filter((e) => !shared.includes(e)).map((e) => key(e.label))]);
  for (const e of shared) {
    const heading = headers(e).map((h) => h.replace(/\s+/g, " ").replace(/[\s:]+$/, "").trim()).find((h) => /[a-z]{2}/i.test(h) && key(h) !== key(e.label));
    const base = heading ? `${e.label}${e.label.includes(": ") ? ", " : ": "}${heading.length > 40 ? `${heading.slice(0, 39).trimEnd()}…` : heading}` : e.label;
    let label = base;
    for (let k = 2; used.has(key(label)); k++) label = `${base} ${k}`;
    used.add(key(label));
    e.label = label;
  }
}

function derivedOnly(col: ColumnProfile, computed: ColumnProfile[], region: RegionInv, sheet: string, label: ColumnProfile): boolean {
  let e: Expr;
  try { e = parseFormula(col.dominantFormula!.example); } catch { return false; }
  const host = parseCell(col.dominantFormula!.exampleRef);
  let ok = true;
  walk(e, (x) => {
    if (x.k !== "ref") return;
    if (x.sheet && x.sheet !== sheet) return;
    const r0 = x.start.row, r1 = x.end?.row ?? r0;
    const touchesGrid = r1 >= region.firstDataRow && r0 <= region.lastDataRow;
    if (!touchesGrid && x.start.rowAbs && x.start.colAbs) return;
    if (!x.end && !x.start.rowAbs && x.start.row === host.row && (x.start.col === label.col || computed.some((c) => c.col === x.start.col))) return;
    ok = false;
  });
  return ok;
}

interface RegionRole { region: RegionInv; sheet: SheetInv; role: "entity" | "parameters" | "report" }

/** Whether an expression works something out from today's date, itself or through one of the `dated` fields ("entity.field"). */
export function readsToday(x: unknown, own: string, dated: Set<string>): boolean {
  if (!x || typeof x !== "object") return false;
  const n = x as Record<string, unknown>, at = typeof n.entity === "string" ? n.entity : own;
  return (n.k === "fn" && /^(TODAY|NOW)$/i.test(String(n.name))) || ["field", "keyField"].some((k) => typeof n[k] === "string" && dated.has(`${at}.${n[k]}`)) || Object.values(n).some((v) => readsToday(v, own, dated));
}

/** The owner's answer about a value merged down over several rows. */
export const SPREAD = "It applies to every row it covers";
/** The owner's answer that a column's formulas only filled in sample values: a person enters it. */
export const TYPED = "A person enters it on each record";

/** The workbook without the contents of hidden sheets nothing people see reads: they are no part of what it is used for,
 *  and are not brought into the application. engine/coverage.ts says so to the owner. */
function withoutUnused(inv: Inventory): Inventory {
  const unused = new Set(unusedHidden(inv)), kept = (x: { sheet: string }) => !unused.has(x.sheet);
  if (!unused.size) return inv;
  return {
    ...inv, formulas: inv.formulas.filter(kept), recompute: { ...inv.recompute, mismatched: inv.recompute.mismatched.filter(kept), unsupported: inv.recompute.unsupported.filter(kept) },
    sheets: inv.sheets.map((s) => { if (!unused.has(s.name)) return s; const { form: _f, formCopies: _c, ...rest } = s; return { ...rest, cells: [], regions: [], labelled: [], merged: [], validations: [], conditionalFormats: [], tables: [] }; }),
  };
}

export function reconstruct(all: Inventory, opts: { now?: number } = {}): Reconstruction {
  const inv = withoutUnused(all);
  const b = new Builder(inv);
  const now = opts.now ?? Date.now();
  const sheetOf = (name: string) => inv.sheets.find((s) => s.name.toLowerCase() === name.toLowerCase());
  const names = new Names(inv.workbook.definedNames, inv.sheets);

  // ---- Structure ------------------------------------------------------------------------------------------------
  for (const s of inv.sheets) {
    const e = b.ev({ kind: "structure", sheet: s.name, range: s.usedRange, detail: `Sheet "${s.name}" (${s.state}), ${s.cellCount} populated cells, ${s.formulaCount} formulas` });
    if (s.state !== "visible") b.find("OBSERVED", "structure", `${s.name} is a ${s.state} sheet`, `The sheet "${s.name}" is ${s.state}; people using the workbook do not see it.`, [e], { rule: "sheet-visibility" });
    for (const m of s.merged) b.ev({ kind: "range", sheet: s.name, range: m, detail: `Merged cells ${m}` });
  }
  for (const w of inv.workbook.warnings) b.find("OBSERVED", "missing", /^Exported from Google Sheets/.test(w) ? "Made in Google Sheets" : "Not inspected", w, [b.ev({ kind: "structure", detail: w })], { rule: "inspection-limit" });
  const rc = inv.recompute;
  const rcEv = b.ev({ kind: "recompute", detail: `Recomputed ${rc.checked} formulas from their inputs: ${rc.matched} match the workbook's saved values, ${rc.mismatched.length} differ; ${rc.volatile.length} are time-dependent; ${rc.unsupported.length} use unsupported functions` });
  if (!inv.formulas.length) b.find("OBSERVED", "calculation", "No formulas", "The workbook has no formulas: every value in it was typed or pasted in. There is no calculation to reconstruct; only its data and structure.", [rcEv], { rule: "recompute" });
  else b.find("OBSERVED", "calculation", "Formulas recomputed", `${rc.matched} of ${rc.checked} formulas reproduce the values saved in the workbook when recalculated from their inputs.`, [rcEv], { rule: "recompute" });
  if (rc.spills?.checked) {
    const sp = rc.spills;
    const blocked = sp.blocked ?? [];
    const blockedCells = blocked.reduce((n, x) => n + x.cells, 0);
    const e = b.ev({ kind: "recompute", detail: `${sp.anchors} Google Sheets formula(s) return several values; ${sp.checked} spilled value(s) were exported beside them. ${sp.matched} equal the recomputed results${sp.differ.length ? `; ${sp.differ.length} differ: ${sp.differ.slice(0, 20).map((d) => `${d.sheet}!${d.ref} (from ${d.anchor}) saved ${fmt(d.cached)}, computed ${fmt(d.computed)}${d.blocked ? ", not a spilled cell" : ""}`).join("; ")}${sp.differ.length > 20 ? "; …" : ""}` : ""}.`, values: [sp.matched, sp.checked] });
    b.find("OBSERVED", "calculation", "Spilled results recomputed", `${sp.matched} of ${sp.checked} values that Google Sheets spilled from ${sp.anchors} formula(s) reproduce when the formula is recalculated.${blocked.length ? ` ${blocked.map((x) => `${x.sheet}!${x.anchor}`).join(", ")} saved #REF!: ${blockedCells} cell(s) below or beside ${blocked.length > 1 ? "them" : "it"} hold typed values, so Google could not spill there. The recomputed values are what ${blocked.length > 1 ? "these formulas" : "the formula"} would give if the area were clear, not what the sheet showed${sp.differ.length ? "" : "; the typed values happen to equal them"}.` : ""}`, [e], { rule: "recompute-spill" });
  }
  // Differences are asked per cause, not per cell: a cell whose difference comes from another differing (or
  // uncomputed) cell it reads is part of that cell's question, and the same formula filled across cells is one rule.
  const anchors = new Set(inv.sheets.flatMap((sh) => sh.cells.filter((c) => c.google === "anchor").map((c) => `${sh.name}!${c.ref}`)));
  const covered = new Set<string>();
  const blockedAt = new Set((rc.spills?.blocked ?? []).map((x) => `${x.sheet}!${x.anchor}`));
  for (const g of differenceGroups(inv)) {
    // Google Sheets formulas Excel lacks are asked about below, per column.
    if (g.roots.every((r) => anchors.has(`${r.sheet}!${r.ref}`)) && !g.downstream.length) continue;
    for (const x of [...g.roots, ...g.downstream]) covered.add(`${x.sheet}!${x.ref}`);
    const head = g.roots[0];
    const rootRefs = g.roots.map((r) => r.ref);
    const span = rootRefs.length > 1 ? `${rootRefs[0]}…${rootRefs[rootRefs.length - 1]} (${rootRefs.length} cells, one formula)` : rootRefs[0];
    const rest = g.downstream.length;
    const restText = rest ? ` ${rest} other cell(s) that read ${rootRefs.length > 1 ? "them" : "it"}, directly or through others, differ as a result.` : "";
    const e = b.ev({ kind: "cell", sheet: head.sheet, range: rootRefs.slice(0, 50).join(","), detail: `Saved value ${fmt(head.cached)}${"fn" in head ? `; uses ${head.fn}, which SI does not evaluate` : `, recomputed ${fmt(head.computed)}`}.${rest ? ` Dependent cells that differ: ${g.downstream.slice(0, 40).map((d) => `${d.sheet}!${d.ref}`).join(", ")}${rest > 40 ? ", …" : ""}.` : ""}`, values: [head.cached, "fn" in head ? null : head.computed] });
    const savedError = isErr(head.cached) || (typeof head.cached === "string" && /^#[A-Z/0!?]+[!?]?$/.test(head.cached));
    const question = "fn" in head
      ? `${head.sheet}!${span} uses ${head.fn}, which SI does not evaluate, and the workbook saved ${fmt(head.cached)} there${savedError ? " — the spreadsheet itself could not compute it" : ""}.${restText} ${savedError ? "Should the spreadsheet be fixed first, or should the application work out what these cells were meant to show?" : "Should the application reproduce it?"}`
      : blockedAt.has(`${head.sheet}!${head.ref}`)
        ? `${head.sheet}!${span} saved ${fmt(head.cached)}: Google could not spill ${rootRefs.length > 1 ? "their results" : "its result"} because the cells below hold typed values${rc.spills?.differ.some((d) => d.blocked) ? "" : " (equal to what the formula would give)"}. The formula itself gives ${fmt(head.computed)}.${restText} Should the application compute what the formula gives (the sheet's typed values are then not needed), or keep the sheet as it is?`
        : `${head.sheet}!${span} saved ${fmt(head.cached)} but its formula gives ${fmt(head.computed)}.${restText} Which is right?`;
    b.unknown({ key: `mismatch:${head.sheet}!${head.ref}`, question, why: savedError ? "The saved workbook shows an error here, so neither it nor the cells that depend on it can be used to check the application." : "The workbook's saved value does not follow from its own formula (stale calculation, manual calculation mode, or a function we evaluate differently).", impact: "material", evidence: [e], affects: `${head.sheet}!${head.ref}` });
  }
  // Google Sheets formulas Excel lacks: one question per column (a formula filled down is one rule), never per cell.
  const googleAnchor = new Set<string>();
  const byColumn = new Map<string, { sheet: string; cells: CellInv[] }>();
  for (const sh of inv.sheets) for (const c of sh.cells) if (c.google === "anchor") {
    googleAnchor.add(`${sh.name}!${c.ref}`);
    const k = `${sh.name}\u0000${c.col}`;
    if (!byColumn.has(k)) byColumn.set(k, { sheet: sh.name, cells: [] });
    byColumn.get(k)!.cells.push(c);
  }
  for (const { sheet, cells } of byColumn.values()) {
    const first = cells[0];
    const spilled = inv.sheets.find((x) => x.name === sheet)!.cells.filter((c) => c.google === "spill" && c.col === first.col).length;
    const computable = inv.formulas.find((f) => f.sheet === sheet && f.ref === first.ref)?.unsupported.length === 0;
    const e = b.ev({ kind: "formula", sheet, range: cells.map((c) => c.ref).join(","), formula: first.formula, detail: `${cells.length} cell(s) hold the Google Sheets formula =${first.formula}${cells.length > 1 ? " (and the same in the rows below)" : ""}${spilled ? `; ${spilled} cell(s) in this column hold its spilled results` : ""}. Google saved the values it showed, and wrapped the formula so Excel would not compute it.` });
    b.find("OBSERVED", "calculation", `${sheet}!${first.ref} is a Google Sheets formula`, `=${first.formula}${spilled ? `, with ${spilled} spilled result(s)` : ""}.`, [e], { rule: "google-sheets-formula" });
    if (!computable) b.unknown({ key: `google:${sheet}!${first.ref}`, question: `${sheet}!${first.ref} uses the Google Sheets formula =${first.formula}, which SI cannot compute. Should the application work it out, or keep the values as they are?`, why: "Google exported only the values it showed for this formula, and SI does not evaluate it, so the application cannot be checked against it.", impact: "material", evidence: [e], assumption: GOOGLE_KEPT, affects: `${sheet}!${first.ref}` });
  }
  // Columns that hold a sorted Google Sheets result (SORT/SORTBY and what it spilled): reading them reads records in
  // an order the values decide.
  const sortedSpill = new Map<string, { ref: string; row: number }>();
  for (const { sheet, cells } of byColumn.values()) for (const c of cells) if (/^\s*(SORT|SORTBY|SORTN)\s*\(/i.test(c.formula ?? "")) sortedSpill.set(`${sheet.toLowerCase()}\u0000${c.col}`, { ref: `${sheet}!${c.ref}`, row: c.row });
  for (const u of rc.unsupported) {
    if (googleAnchor.has(`${u.sheet}!${u.ref}`)) continue;
    if (covered.has(`${u.sheet}!${u.ref}`)) continue;
    const e = b.ev({ kind: "formula", sheet: u.sheet, range: u.ref, detail: `Uses ${u.fn}, which is not evaluated` });
    b.unknown({ key: `unsupported:${u.fn}`, question: `Formulas use ${u.fn}, which this system cannot evaluate yet. Should the new application reproduce it?`, why: "Without evaluating it, the generated application cannot be verified against the workbook for these cells.", impact: "material", evidence: [e], affects: `${u.sheet}!${u.ref}` });
  }

  // ---- Parameters (named cells) -----------------------------------------------------------------------------------
  const parameters: ParameterModel[] = [];
  const paramCells = new Map<string, ParameterModel>();
  /** Named cells that hold a formula: results, which nobody types. They are worked out, or asked about, never settings. */
  const namedResults: { sheet: string; ref: string }[] = [];
  for (const d of inv.workbook.definedNames) {
    if (!d.sheet || !d.range || d.range.includes(":")) continue;
    const s = sheetOf(d.sheet);
    const a = parseCell(d.range);
    const cell = s?.cells.find((c) => c.row === a.row && c.col === a.col);
    if (!s || !cell) continue;
    // Names on a table's heading or a form's label (Microsoft's templates name them for screen readers) are no settings.
    if (s.regions.some((r) => r.headerRow === a.row && r.columns.some((c) => c.col === a.col)) || s.form?.some((f) => f.labelRef === cell.ref)) continue;
    const labelCell = s.cells.find((c) => c.row === a.row && c.col < a.col && typeof c.value === "string");
    if (cell.formula) {
      namedResults.push({ sheet: s.name, ref: d.range });
      const e = b.ev({ kind: "named-range", sheet: s.name, range: d.range, formula: cell.formula, detail: `Name ${d.name} = ${s.name}!${d.range}, which works out =${cell.formula}`, values: [cell.value] });
      b.find("OBSERVED", "calculation", `${d.name} is a named result`, `The name ${d.name} refers to ${s.name}!${d.range}, which holds =${cell.formula}, not a value someone types.`, [e], { rule: "named-result" });
      continue;
    }
    if (paramCells.has(`${s.name}!${d.range}`)) continue; // a second name for the same cell
    const p: ParameterModel = { name: camel(d.name), label: labelCell ? String(labelCell.value) : d.name, value: cell.value, source: { sheet: s.name, ref: d.range, definedName: d.name, ...(s.state !== "visible" ? { hidden: true as const } : {}) } };
    for (let k = 2; parameters.some((x) => x.name === p.name); k++) p.name = `${camel(d.name)}${k}`; // one name on two sheets
    parameters.push(p);
    paramCells.set(`${s.name}!${d.range}`, p);
    const e = b.ev({ kind: "named-range", sheet: s.name, range: d.range, detail: `Name ${d.name} = ${s.name}!${d.range} holds ${fmt(cell.value)}`, values: [cell.value] });
    b.find("OBSERVED", "parameter", `${d.name} is a named setting`, `The name ${d.name} refers to ${s.name}!${d.range}, which holds ${fmt(cell.value)}${labelCell ? ` (labelled "${labelCell.value}")` : ""}.`, [e], { rule: "named-range" });
  }

  // ---- Region roles -------------------------------------------------------------------------------------------------
  const roles: RegionRole[] = [];
  for (const s of inv.sheets) for (const r of s.regions) {
    const hasParam = [...[...paramCells.values()].map((p) => p.source), ...namedResults].some((p) => p.sheet === s.name && inRegion(r, p.ref));
    const formulaCols = r.columns.filter((c) => c.dominantFormula);
    const aggCols = formulaCols.filter((c) => { try { return AGG_FUNCTIONS.has(topFn(parseFormula(c.dominantFormula!.example))); } catch { return false; } });
    const label = r.columns[0];
    const labelFromElsewhere = !label.dominantFormula || derivedOnly(label, [], r, s.name, label);
    const valueCols = r.columns.slice(1);
    const summary = r.rowCount <= 50 && labelFromElsewhere && valueCols.length > 0 && valueCols.every((c) => c.dominantFormula && c.dominantFormula.count >= r.rowCount && derivedOnly(c, formulaCols, r, s.name, label));
    const role: RegionRole["role"] = hasParam && r.columns.length <= 3 ? "parameters" : summary || (aggCols.length && aggCols.length === formulaCols.length && formulaCols.length >= r.columns.length - 1 && r.rowCount <= 50 && !label.dominantFormula) ? "report" : "entity";
    roles.push({ region: r, sheet: s, role });
  }
  // Other key/value rows on a parameters sheet become parameters too (unnamed, so not referenced by name).
  for (const rr of roles.filter((x) => x.role === "parameters")) {
    const [labelCol, valueCol] = rr.region.columns;
    if (!valueCol) continue;
    for (let row = rr.region.firstDataRow; row <= rr.region.lastDataRow; row++) {
      const ref = cellRef({ row, col: valueCol.col });
      if (paramCells.has(`${rr.sheet.name}!${ref}`)) continue;
      const v = rr.sheet.cells.find((c) => c.row === row && c.col === valueCol.col);
      const l = rr.sheet.cells.find((c) => c.row === row && c.col === labelCol.col);
      if (!v || !l || v.formula) continue;
      const p: ParameterModel = { name: camel(String(l.value).replace(/\(.*\)/, "")), label: String(l.value), value: v.value, source: { sheet: rr.sheet.name, ref, ...(rr.sheet.state !== "visible" ? { hidden: true as const } : {}) } };
      parameters.push(p);
      paramCells.set(`${rr.sheet.name}!${ref}`, p);
      const e = b.ev({ kind: "cell", sheet: rr.sheet.name, range: ref, detail: `"${l.value}" = ${fmt(v.value)}`, values: [v.value] });
      b.find("OBSERVED", "parameter", `Setting "${l.value}"`, `${rr.sheet.name}!${ref} holds ${fmt(v.value)} labelled "${l.value}". No name refers to it.`, [e], { rule: "settings-row" });
    }
  }

  // ---- Entities and fields ---------------------------------------------------------------------------------------
  const entities: EntityModel[] = [];
  const entityRegions = roles.filter((r) => r.role === "entity");
  /** "Checklist: To buy" for one of several tables on Checklist that carry titles of their own; the sheet's name otherwise. */
  const titled = (sheet: SheetInv, r: RegionInv) => (r.title && r.title.text.toLowerCase() !== sheet.name.toLowerCase() && !sheet.regions.some((o) => o !== r && o.title?.ref === r.title!.ref) ? `${sheet.name}: ${r.title.text}` : sheet.name);
  const usedNames = new Set<string>();
  for (const { region, sheet } of entityRegions) {
    let base = camel(singular(sheet.name));
    if (sheet.regions.length > 1) base = camel(singular(`${sheet.name} ${region.columns[0].header}`));
    let name = base, i = 2;
    while (usedNames.has(name)) name = `${base}${i++}`;
    usedNames.add(name);
    const e = b.ev({ kind: "range", sheet: sheet.name, range: region.range, detail: `Table with header row ${region.headerRow}: ${region.columns.map((c) => c.header).join(", ")}; ${region.rowCount} data rows` });
    b.find("OBSERVED", "structure", `${sheet.name}!${region.range} is a table of ${region.rowCount} rows`, `Row ${region.headerRow} of ${sheet.name} has headers ${region.columns.map((c) => `"${c.header}"`).join(", ")}, with ${region.rowCount} rows of data below.`, [e], { rule: "region" });
    entities.push({ name, collection: `${name}s`.replace(/ys$/, "ies").replace(/ss$/, "sses"), label: titled(sheet, region), source: { sheet: sheet.name, range: region.range, headerRow: region.headerRow, firstDataRow: region.firstDataRow, lastDataRow: region.lastDataRow }, fields: [], rowCount: region.rowCount, ...(sheet.state !== "visible" ? { hidden: true as const } : {}) });
  }
  const entityOf = (r: RegionInv) => entities.find((e) => e.source.sheet === r.sheet && e.source.range === r.range)!;
  // Days (or months) across the columns: a horizontal grid. Kept as laid out, one value per day on each line, and said.
  const DAY = /^(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(day|nesday|sday|urday)?\.?$|^(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?$/i;
  for (const { region, sheet } of entityRegions) {
    const across = region.columns.filter((c) => DAY.test(c.header.trim()));
    if (across.length < 4) continue;
    const he = b.ev({ kind: "range", sheet: sheet.name, range: region.range, detail: `Columns ${across.map((c) => c.header).join(", ")} are periods, across the grid` });
    b.find("OBSERVED", "structure", `${sheet.name} runs ${across.length} periods across the columns`, `${sheet.name}!${region.range} has one column per period (${across.map((c) => c.header).join(", ")}), and one row per ${region.columns[0].header.toLowerCase()}: a horizontal grid.`, [he], { rule: "horizontal-grid" });
    b.unknown({ key: `across:${sheet.name}!${region.range}`, question: `${sheet.name} puts ${across.map((c) => c.header).join(", ")} across the columns. Keep one line per ${region.columns[0].header.toLowerCase()} with a value for each, as laid out?`, why: "The alternative is one record per period (a date and a value), which suits reports by date but changes how people fill it in.", impact: "minor", evidence: [he], options: ["Keep the grid as laid out", "One record per period"], assumption: "Kept as laid out: one line per row, one field per period.", affects: `entity:${entityOf(region).name}` });
  }

  // Forms: a sheet of "Label:" rows (with or without a grid of lines) is one document, filled in again for each week or
  // case, not a list. Its tables are the document's lines. A summary or settings sheet with labels is not a form.
  const formSheets = inv.sheets.filter((s) => s.form && !roles.some((r) => r.sheet === s && r.role !== "entity"));
  const formLines = new Set<EntityModel>();
  const formDocName = new Map<string, string>();
  // Repeated forms: the same form filled in several times, one copy per sheet or several down one sheet, is one kind of
  // document with several documents, never one kind per copy. Copies are grouped only when their labels and line grids
  // sit at the same places; anything less alike stays separate (and is reported as such).
  const fileStem = inv.source.name.replace(/\.[^.]+$/, "");
  const formFields = new Map<string, FormFieldInv[]>();
  const formTitle = new Map<string, string>();
  const docCopies = new Map<string, NonNullable<EntityModel["copies"]>>();
  const regionOfEnt = (e: EntityModel) => entityRegions.find((r) => entityOf(r.region) === e)?.region;
  const gridShape = (e: EntityModel, offset: number) => `${e.source.headerRow - offset}:${regionOfEnt(e)!.columns.map((c) => `${c.col}=${c.header}`).join(",")}`;
  const dropEntity = (e: EntityModel) => {
    entities.splice(entities.indexOf(e), 1);
    const i = entityRegions.findIndex((r) => r.region.sheet === e.source.sheet && r.region.range === e.source.range);
    if (i >= 0) entityRegions.splice(i, 1);
    usedNames.delete(e.name);
  };
  for (const s of [...formSheets]) {
    const blocks = s.formCopies;
    const b0 = blocks?.[0];
    formFields.set(s.name, b0 ? s.form!.filter((f) => parseCell(f.labelRef).row <= b0.lastRow) : s.form!);
    formTitle.set(s.name, s.name);
    if (!blocks || !b0) continue;
    const lines0 = entities.filter((e) => e.source.sheet === s.name && e.source.headerRow <= b0.lastRow);
    const grids = new Map(lines0.map((l) => [l, [] as EntityModel[]]));
    const ok = blocks.every((bl) => lines0.every((l) => {
      const off = bl.firstRow - b0.firstRow;
      const e = entities.find((x) => x.source.sheet === s.name && x.source.headerRow === l.source.headerRow + off && gridShape(x, off) === gridShape(l, 0));
      if (e) grids.get(l)!.push(e);
      return Boolean(e);
    }));
    if (!ok) continue; // copies whose grids differ: kept as one form; the extra labels and grids are reported as they are
    docCopies.set(s.name, blocks.map((bl, i) => ({ sheet: s.name, rowOffset: bl.firstRow - b0.firstRow, reference: `${fileStem} ${i + 1}` })));
    for (const [l, copies] of grids) {
      l.copies = copies.map((e, i) => ({ sheet: s.name, rowOffset: blocks[i].firstRow - b0.firstRow, reference: `${fileStem} ${i + 1}`, firstDataRow: e.source.firstDataRow, lastDataRow: e.source.lastDataRow }));
      l.rowCount = copies.reduce((n, e) => n + e.rowCount, 0);
      for (const e of copies.slice(1)) dropEntity(e);
    }
  }
  const signature = (s: SheetInv) => `${formFields.get(s.name)!.map((f) => `${f.labelRef}=${f.label}`).join("|")}#${entities.filter((e) => e.source.sheet === s.name).map((e) => gridShape(e, 0)).join("|")}`;
  const groups = new Map<string, SheetInv[]>();
  for (const s of formSheets) if (!docCopies.has(s.name)) groups.set(signature(s), [...(groups.get(signature(s)) ?? []), s]);
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [first, ...rest] = group;
    // Named for what the copies share: "Week 1", "Week 2" are copies of "Week".
    const common = group.map((s) => s.name).reduce((a, n) => { let i = 0; while (i < a.length && a[i] === n[i]) i++; return a.slice(0, i); });
    formTitle.set(first.name, common.replace(/[\s\d#_-]+$/, "").trim() || first.name);
    docCopies.set(first.name, group.map((s) => ({ sheet: s.name, rowOffset: 0, reference: s.name })));
    for (const l of entities.filter((e) => e.source.sheet === first.name)) {
      const copies = group.map((s) => entities.find((e) => e.source.sheet === s.name && gridShape(e, 0) === gridShape(l, 0))!);
      l.copies = copies.map((e) => ({ sheet: e.source.sheet, rowOffset: 0, reference: e.source.sheet, firstDataRow: e.source.firstDataRow, lastDataRow: e.source.lastDataRow }));
      l.rowCount = copies.reduce((n, e) => n + e.rowCount, 0);
      for (const e of copies.slice(1)) dropEntity(e);
    }
    for (const s of rest) formSheets.splice(formSheets.indexOf(s), 1);
  }
  for (const s of formSheets) {
    const title = formTitle.get(s.name)!;
    const own = camel(singular(s.name));
    const base = camel(singular(title));
    for (const l of entities.filter((e) => e.source.sheet === s.name)) {
      formLines.add(l);
      if (l.name !== own && !(l.name.startsWith(own) && sheetOf(s.name)!.regions.length > 1)) continue;
      let n = `${base}Line`, k = 2;
      while (usedNames.has(n)) n = `${base}Line${k++}`;
      usedNames.delete(l.name); usedNames.add(n);
      l.name = n; l.collection = `${n}s`; l.label = `${singular(title)} lines${l.label.startsWith(`${s.name}: `) ? `: ${l.label.slice(s.name.length + 2)}` : ""}`;
    }
    let name = base, k = 2;
    while (usedNames.has(name)) name = `${base}${k++}`;
    usedNames.add(name);
    formDocName.set(s.name, name);
  }
  tellApart(entities, [...PAGES, ...roles.filter((x) => x.role === "report").map((x) => x.sheet.name), ...formSheets.map((s) => formTitle.get(s.name)!)], (e) => regionOfEnt(e)?.columns.map((c) => c.header) ?? []);

  // Identifiers first (references need them).
  for (const { region, sheet } of entityRegions) {
    const ent = entityOf(region);
    if (formLines.has(ent)) continue; // a form's lines are told apart by their document and position, not by a column
    const c0 = region.columns[0];
    const textual = c0.counts.string >= region.rowCount * 0.8 && !c0.dominantFormula;
    const named = /(^id$|id$|#$|code$|sku$|number$|no\.?$|key$)/i.test(c0.header.replace(/\s+/g, ""));
    // A name like "ID" is not enough: a column whose values mostly repeat (one row per rep per quarter) points at records
    // elsewhere rather than naming these ones. A few duplicates are mistakes to resolve; many are the shape of the data.
    const filled = region.rowCount - c0.counts.blank;
    // Picked from a list: it says what kind of record this is, not which one.
    if (!c0.validation?.list && (textual || c0.counts.number === region.rowCount) && ((named && c0.distinct >= filled * 0.9) || c0.distinct >= region.rowCount - 1)) {
      ent.idField = c0.field;
      const e = b.ev({ kind: "column-profile", sheet: sheet.name, range: `${c0.cells.first}:${c0.cells.last}`, detail: `"${c0.header}": ${c0.distinct} distinct of ${region.rowCount - c0.counts.blank} values`, values: c0.samples });
      b.find("INFERRED", "identifier", `${c0.header} identifies each ${singular(sheet.name).toLowerCase()}`, `"${c0.header}" is the first column, ${named ? "is named like an identifier, " : ""}and its values are ${c0.duplicates.length ? "almost all" : "all"} distinct.`, [e], { rule: "identifier", confidence: c0.duplicates.length ? "medium" : "high", basis: "first column, identifier-like header and distinct values" });
      for (const d of c0.duplicates) {
        const de = b.ev({ kind: "cell", sheet: sheet.name, range: d.refs.join(","), detail: `"${d.value}" appears in ${d.refs.join(" and ")}`, values: [d.value] });
        b.find("OBSERVED", "duplicate", `Duplicate ${c0.header} ${d.value.toUpperCase()}`, `${c0.header} "${d.value}" appears ${d.refs.length} times (${d.refs.join(", ")}).`, [de], { rule: "duplicate-id" });
        const rows = d.refs.map((r) => parseCell(r).row);
        b.unknown({ key: `dup:${sheet.name}:${d.value}`, question: `${d.refs.length} rows share ${c0.header} "${d.value}" (${sheet.name} rows ${rows.join(", ")}). Are they different ${sheet.name.toLowerCase()}, or one entered twice?`, why: `The new application keeps ${c0.header} unique, so the migration must know what to do with the extra row.`, impact: "material", evidence: [de], options: ["Different records: give the later ones a suffix (-2, -3…)", "The same record: keep the first row only"], assumption: "Different records: the later rows get a suffix (-2, -3…), flagged for review.", affects: `migration:${ent.name}:${d.value}` });
      }
    } else {
      const e = b.ev({ kind: "column-profile", sheet: sheet.name, range: `${c0.cells.first}:${c0.cells.last}`, detail: `"${c0.header}": ${c0.distinct} distinct of ${region.rowCount} values` });
      b.unknown({ key: `noid:${ent.name}`, question: `What identifies a row of ${sheet.name}? No column holds a distinct value for every row.`, why: "Records need an identity for references, updates and migration.", impact: "minor", evidence: [e], assumption: "Each migrated row gets a generated id; its source row number is kept.", affects: `entity:${ent.name}` });
    }
  }

  // Rows typed twice: every value a person entered is the same as an earlier row's (formulas aside).
  for (const { region, sheet } of entityRegions) {
    const ent = entityOf(region);
    const typed = new Set(region.columns.filter((c) => !c.dominantFormula).map((c) => c.col));
    if (typed.size < 2) continue;
    const firstSeen = new Map<string, number>();
    for (let r = region.firstDataRow; r <= region.lastDataRow; r++) {
      const vals = sheet.cells.filter((c) => c.row === r && typed.has(c.col) && !c.formula && c.value !== null && c.value !== "");
      if (vals.length < 2) continue;
      const sig = JSON.stringify([...typed].sort((a, b2) => a - b2).map((col) => vals.find((c) => c.col === col)?.value ?? null));
      const earlier = firstSeen.get(sig);
      if (earlier === undefined) { firstSeen.set(sig, r); continue; }
      const range = `${cellRef({ row: r, col: region.columns[0].col })}:${cellRef({ row: r, col: region.columns[region.columns.length - 1].col })}`;
      const de = b.ev({ kind: "cell", sheet: sheet.name, range, detail: `Row ${r} repeats every typed value of row ${earlier}` });
      b.find("OBSERVED", "anomaly", `${sheet.name} row ${r} repeats row ${earlier}`, `Every value typed in ${sheet.name} row ${r} is the same as row ${earlier}; anything that adds up ${sheet.name.toLowerCase()} counts it twice.`, [de], { rule: "duplicate-row" });
      b.unknown({ key: `duprow:${sheet.name}:${r}`, question: `${sheet.name} rows ${earlier} and ${r} are identical. Was the same thing entered twice?`, why: "If it was, every total that includes it is overstated.", impact: "material", evidence: [de], assumption: "Both rows are migrated as they are, so totals still match the workbook.", affects: `migration:${ent.name}` });
    }
  }

  // A value merged down over several rows: Excel keeps it in the first row only, and formulas read the others as empty.
  for (const { region, sheet } of entityRegions) {
    if (!region.spans?.length) continue;
    const ent = entityOf(region), x = region.spans[0], more = region.spans.length - 1;
    const header = (col: number) => region.columns.find((c) => c.col === col)!.header;
    const me = b.ev({ kind: "structure", sheet: sheet.name, range: region.spans.map((s) => s.range).join(","), detail: `Merged over several rows: ${region.spans.slice(0, 8).map((s) => `${header(s.col)} ${fmt(s.value)} in ${s.range}`).join("; ")}${region.spans.length > 8 ? `; and ${region.spans.length - 8} more` : ""}` });
    b.find("OBSERVED", "structure", `${sheet.name} has values merged over several rows`, `${header(x.col)} ${fmt(x.value)} covers ${x.range}${more ? `, and ${more} more` : ""}. The workbook stores such a value in the first of its rows only.`, [me], { rule: "merged-rows" });
    b.unknown({ key: `merged:${ent.name}`, question: `On ${sheet.name}, ${header(x.col)} ${fmt(x.value)} is merged over ${x.range}${more ? ` (and ${more} more like it)` : ""}. Does it apply to every row it covers?`, why: "Each row becomes a record. The workbook stores the value for the first one only, so the others would lose it, or be given something no formula in the workbook saw.", impact: "critical", evidence: [me], options: [SPREAD, "Only to the first row", "Not decided: hold"], holds: ["Not decided: hold"], affects: `merged:${ent.name}` });
  }

  // A named cell people fill in on a form, or in a record, is that field. Were it a setting as well, one value would have
  // two homes, and changing one would leave the results that read the other as they were.
  for (const [cell, p] of [...paramCells]) {
    const { sheet, ref } = p.source, at = parseCell(ref.replace(/\$/g, ""));
    const filled = formSheets.some((f) => (docCopies.get(f.name) ?? [{ sheet: f.name, rowOffset: 0 }]).some((k) => k.sheet === sheet && formFields.get(f.name)!.some((x) => { const c = parseCell(x.ref); return c.col === at.col && c.row + k.rowOffset === at.row; })))
      || entityRegions.some((r) => r.sheet.name === sheet && at.row >= r.region.firstDataRow && at.row <= r.region.lastDataRow && r.region.columns.some((c) => c.col === at.col));
    if (!filled) continue;
    paramCells.delete(cell);
    parameters.splice(parameters.indexOf(p), 1);
    b.findings = b.findings.filter((f) => !(f.category === "parameter" && f.evidence.some((id) => { const e = b.evidence.get(id); return e?.sheet === sheet && e.range?.replace(/\$/g, "") === ref.replace(/\$/g, ""); })));
  }

  const formCells = new Map<string, string>();
  const { translate, filtered } = makeTranslator(inv, roles, entities, paramCells, names, formCells);

  for (const { region, sheet } of entityRegions) {
    const ent = entityOf(region);
    for (const col of region.columns) {
      const range = `${col.cells.first}:${col.cells.last}`;
      const pe = b.ev({ kind: "column-profile", sheet: sheet.name, range, detail: profileText(col), values: col.samples });
      const field: FieldModel = { name: col.field, label: col.header, type: fieldType(col), required: col.counts.blank === 0, ...(ent.idField === col.field ? { identifier: true } : {}), source: { sheet: sheet.name, column: col.letter, header: col.header, range, ...(sheet.hiddenColumns?.includes(col.col) ? { hidden: true as const } : {}) } };
      // A list of numbers on a number column (ratings 0, 10, … 100) constrains the number; it stays a number.
      const numericList = !!col.validation?.list && ["number", "integer", "currency", "percent"].includes(field.type) && col.validation.list.every((x) => /\d/.test(x) && Number.isFinite(Number(x.trim().replace(/%$/, ""))));
      if (col.validation?.list && numericList) {
        const ve = b.ev({ kind: "validation", sheet: sheet.name, range: col.validation.sqref, detail: `List validation${col.validation.listFrom ? ` from ${col.validation.listFrom}` : ""}: ${col.validation.list.join(", ")}`, values: col.validation.list });
        b.find("OBSERVED", "rule", `${col.header} is chosen from a list`, `${sheet.name}!${col.validation.sqref} only offers ${col.validation.list.join(", ")}${col.validation.listFrom ? ` (listed in ${col.validation.listFrom})` : ""}.`, [ve], { rule: "validation-list" });
      } else if (col.validation?.list) {
        field.type = "enum";
        field.enum = col.validation.list;
        const ve = b.ev({ kind: "validation", sheet: sheet.name, range: col.validation.sqref, detail: `List validation${col.validation.listFrom ? ` from ${col.validation.listFrom}` : ""}: ${col.validation.list.join(", ")}`, values: col.validation.list });
        b.find("OBSERVED", "rule", `${col.header} is chosen from a list`, `${sheet.name}!${col.validation.sqref} only offers ${col.validation.list.map((x) => `"${x}"`).join(", ")}${col.validation.listFrom ? ` (listed in ${col.validation.listFrom})` : ""}.`, [ve], { rule: "validation-list" });
        const outside = sheet.cells.filter((c) => c.col === col.col && c.row >= region.firstDataRow && c.row <= region.lastDataRow && typeof c.value === "string" && c.value !== "" && !col.validation!.list!.some((x) => x.toLowerCase() === String(c.value).toLowerCase()));
        if (outside.length) {
          const oe = b.ev({ kind: "cell", sheet: sheet.name, range: outside.map((c) => c.ref).join(","), detail: `Values outside the list: ${outside.map((c) => `${c.ref}=${c.value}`).join(", ")}` });
          b.find("OBSERVED", "anomaly", `${col.header} has values outside its list`, `${outside.length} cell(s) hold values the list does not offer.`, [oe], { rule: "validation-violation" });
        }
      } else if (col.validation) {
        const ve = b.ev({ kind: "validation", sheet: sheet.name, range: col.validation.sqref, detail: `${col.validation.type} validation ${col.validation.operator ?? ""} ${col.validation.formula1 ?? ""}`.trim() });
        if (col.validation.type === "whole") field.type = "integer";
        b.find("OBSERVED", "rule", `${col.header} is validated`, `${sheet.name}!${col.validation.sqref} accepts ${col.validation.type === "whole" ? "whole numbers" : col.validation.type} ${describeOperator(col.validation.operator, col.validation.formula1, col.validation.formula2)}.`, [ve], { rule: "validation" });
      }
      if (col.dominantFormula) {
        const df = col.dominantFormula;
        const fe = b.ev({ kind: "formula", sheet: sheet.name, range, formula: df.example, detail: `${df.count} of ${region.rowCount} cells hold the same formula (as in ${df.exampleRef}: =${df.example})` });
        let expr: SpecExpr | null = null, trace: Trace | undefined;
        let problem: string | null = null;
        try { ({ expr, trace } = translate(df.example, df.exampleRef, { sheet: sheet.name, region })); } catch (e) { problem = (e as Error).message; }
        const volatile = /\b(TODAY|NOW|RAND|RANDBETWEEN|OFFSET|INDIRECT)\(/i.test(df.example);
        // A Google Sheets formula SI cannot compute is described, and asked about, once (above); its values migrate.
        if (!expr && googleAnchor.has(`${sheet.name}!${df.exampleRef}`)) { /* covered by google-sheets-formula */ } else
        b.find("OBSERVED", "calculation", `${col.header} is calculated`, `Every ${singular(sheet.name).toLowerCase()} computes ${col.header} as =${df.example} (shown for ${df.exampleRef}).`, [fe], { rule: "column-formula" });
        if (expr) {
          field.calc = { expr, formula: df.example, exampleRef: df.exampleRef, volatile, explain: explain(expr, ent, entities), trace };
          // Rows whose formula says something else (written differently but meaning the same is the same rule).
          const same = JSON.stringify(expr);
          const other = (col.otherFormulas ?? []).filter((o) => { try { return JSON.stringify(translate(o.example, o.refs[0], { sheet: sheet.name, region }).expr) !== same; } catch { return true; } });
          if (other.length) {
            const refs = other.flatMap((o) => o.refs), one = singular(sheet.name).toLowerCase();
            field.calc.except = refs;
            // Formulas that read no cell (=TODAY()-3, =TODAY()+5) fill in example values; they are no rule about the record.
            const sample = [df, ...other].every((o) => { try { let reads = false; walk(parseFormula(o.example), (x) => { if (x.k === "ref" || x.k === "name") reads = true; }); return !reads; } catch { return false; } });
            const oe = b.ev({ kind: "formula", sheet: sheet.name, range: refs.join(","), formula: other[0].example, detail: `${refs.length} of ${col.counts.formula} formulas in ${col.header} differ from =${df.example}: ${other.slice(0, 6).map((o) => `${o.refs[0]} =${o.example}`).join("; ")}${other.length > 6 ? `; and ${other.length - 6} more` : ""}` });
            b.find("OBSERVED", "anomaly", `${col.header} is not worked out the same way on every row`, `${df.count} rows use =${df.example} (as in ${df.exampleRef}); ${refs.length} use something else, such as =${other[0].example} in ${other[0].refs[0]}.`, [fe, oe], { rule: "mixed-column-formula" });
            b.unknown({ key: `mixed:${ent.name}.${field.name}`, question: `${col.header} is worked out differently on ${refs.length} of ${col.counts.formula} rows of ${sheet.name} (=${df.example} in ${df.exampleRef}, but =${other[0].example} in ${other[0].refs[0]}). Which holds for a new ${one}?`, why: "The application would apply one rule to every record, and give those rows another value than the workbook does.", impact: "critical", evidence: [fe, oe], options: [...(sample ? [TYPED, `Always =${df.example}`] : [`Always =${df.example}`, TYPED]), "Not decided: hold"], holds: ["Not decided: hold"], affects: `${ent.name}.${field.name}` });
          }
          b.find("INFERRED", "rule", `Rule: ${col.header}`, `${col.header} = ${field.calc.explain}`, [fe], { rule: "formula-translation", confidence: "high", basis: "the formula's references map to columns of the same row, other tables and named settings" });
          if (volatile) {
            b.unknown({ key: `volatile:${ent.name}.${field.name}`, question: `${col.header} depends on today's date (=${df.example}). Should the application compute it live, as the workbook does?`, why: "Time-dependent values change without any edit; the workbook's saved values are only true for the day it was saved.", impact: "minor", evidence: [fe], assumption: "Computed live from the current date, as the workbook does.", affects: `${ent.name}.${field.name}` });
          }
        } else if (!googleAnchor.has(`${sheet.name}!${df.exampleRef}`)) {
          const ordered = orderedDependency(parseFormula(df.example), sheet.name, parseCell(df.exampleRef).row, region, sortedSpill);
          if (ordered) b.unknown(orderedUnknown(`${ent.name}.${field.name}`, col.header, df.example, ordered, fe));
          else b.unknown({ key: `untranslated:${ent.name}.${field.name}`, question: `What does ${col.header} (=${df.example}) mean in business terms? It could not be mapped to the table's fields.`, why: problem ?? "The formula references cells outside any recognised table.", impact: "material", evidence: [fe], assumption: "Kept as an input field; its values are migrated as they are.", affects: `${ent.name}.${field.name}` });
        }
        // Constants typed where the formula should be: manual overrides.
        if (col.constantsInFormulaColumn.length && expr) {
          field.overrides = col.constantsInFormulaColumn;
          const master = parseFormula(df.example);
          const m0 = parseCell(df.exampleRef);
          const host = sheet.cells;
          for (const ref of col.constantsInFormulaColumn) {
            const a = parseCell(ref);
            let would: Scalar = null;
            try { would = evaluateCell(shift(master, a.row - m0.row, a.col - m0.col) as Node, workbookResolver(gridFor(inv), { sheet: sheet.name, ...a }, names, now, inv.workbook.producer)); } catch { would = null; }
            const typed = host.find((c) => c.ref === ref)?.value ?? null;
            const notes = region.columns.filter((c) => /note|comment|remark/i.test(c.header)).map((c) => host.find((x) => x.row === a.row && x.col === c.col)?.value).filter((v) => v !== undefined && v !== null && v !== "");
            const oe = b.ev({ kind: "cell", sheet: sheet.name, range: ref, detail: `Typed ${fmt(typed)} where the column's formula would give ${fmt(would)}${notes.length ? `; the row's note says "${notes.join("; ")}"` : ""}`, values: [typed, would] });
            b.find("OBSERVED", "manual-step", `${col.header} overridden by hand in ${ref}`, `${sheet.name}!${ref} holds the typed value ${fmt(typed)} instead of the formula, which would give ${fmt(would)}${typeof typed === "number" && typeof would === "number" ? ` (a difference of ${fmt(round2(typed - would))})` : ""}.`, [oe, fe], { rule: "manual-override" });
            b.unknown({ key: `override:${sheet.name}!${ref}`, question: `${sheet.name}!${ref}: was ${fmt(typed)} typed over the calculated ${col.header} (${fmt(would)}) on purpose${notes.length ? ` ("${notes.join("; ")}")` : ""}?`, why: "A typed value replaces the business rule for this record. The new application can keep it as an explicit, recorded override, or recalculate it.", impact: "material", evidence: [oe], options: ["Keep it as a recorded override", "Recalculate it from the rule"], assumption: "Kept as a recorded override with the row's note as its reason.", affects: `${ent.name}.${field.name}` });
          }
        }
      }
      // Numbers typed as text in a numeric column.
      for (const ref of col.numericText) {
        const c = sheet.cells.find((x) => x.ref === ref)!;
        const n = numberFromText(String(c.value));
        const te = b.ev({ kind: "cell", sheet: sheet.name, range: ref, detail: `Text "${c.value}" in a numeric column`, values: [c.value] });
        b.find("OBSERVED", "anomaly", `${col.header} in ${ref} is a number stored as text`, `${sheet.name}!${ref} holds the text "${c.value}"; the column's other values are numbers. Functions that add up ranges (SUM, SUMIFS, AVERAGE…) skip text, so totals that include this cell may leave it out.`, [te], { rule: "numeric-text" });
        b.unknown({ key: `numtext:${sheet.name}!${ref}`, question: `${sheet.name}!${ref} stores ${col.header} as text ("${c.value}"). Migrate it as the number ${n}?`, why: "The new application stores numbers as numbers, so its totals will include this value where the workbook's may not.", impact: "minor", evidence: [te], assumption: `Migrated as ${n}; anything the workbook computed from it is shown for review.`, affects: `migration:${ent.name}` });
      }
      // Dates typed as text in a date column: unreadable ones (31/04, month 13, "15th March") are blanked at migration.
      for (const d of col.dateText) {
        const de = b.ev({ kind: "cell", sheet: sheet.name, range: d.ref, detail: `Text "${d.text}" in a date column`, values: [d.text] });
        b.find("OBSERVED", "anomaly", `${col.header} in ${d.ref} is a date stored as text`, `${sheet.name}!${d.ref} holds the text "${d.text}"${d.reads ? `, which can only mean ${d.reads}` : ", which is not a date that can be read without guessing (or is not a real date)"}. Date arithmetic and date conditions (MAXIFS, ">="&…) skip or fail on text.`, [de], { rule: "date-text" });
        b.unknown({ key: `datetext:${sheet.name}!${d.ref}`, question: d.reads ? `${sheet.name}!${d.ref} stores ${col.header} as text ("${d.text}"). Migrate it as ${d.reads}?` : `${sheet.name}!${d.ref} holds "${d.text}" as ${col.header}. What date was meant?`, why: "The new application stores dates as dates.", impact: d.reads ? "minor" : "material", evidence: [de], assumption: d.reads ? `Migrated as ${d.reads}; anything the workbook computed from it is shown for review.` : "Left blank at migration and flagged for review.", affects: `migration:${ent.name}` });
      }
      // One category typed several ways ("Paid", "paid", "PAID", "Approved "): grouping and lookups may split them.
      for (const sp of col.spellings) {
        const refs = sp.variants.flatMap((v) => v.refs);
        const se = b.ev({ kind: "cell", sheet: sheet.name, range: refs.join(","), detail: `${col.header} "${sp.value}" also typed as ${sp.variants.map((v) => `"${v.text}" (${v.refs.join(", ")})`).join(", ")}`, values: sp.variants.map((v) => v.text) });
        b.find("OBSERVED", "anomaly", `${col.header} "${sp.value.trim()}" is typed ${sp.variants.length + 1} ways`, `${sp.variants.map((v) => `"${v.text}" in ${v.refs.join(", ")}`).join("; ")}. Excel's comparisons ignore case but not spaces or punctuation, so some of these may be left out of totals and lookups.`, [se], { rule: "spelling-variant" });
        b.unknown({ key: `spelling:${sheet.name}:${col.field}:${sp.value.trim().toLowerCase()}`, question: `Are ${[sp.value, ...sp.variants.map((v) => v.text)].map((x) => `"${x}"`).join(", ")} in ${sheet.name} ${col.header} the same thing?`, why: "The application compares values exactly as the approved rules say; variants would be counted apart.", impact: "minor", evidence: [se], assumption: "Migrated as typed and flagged for review.", affects: `migration:${ent.name}` });
      }
      if (col.counts.blank && col.counts.blank < region.rowCount && (field.type === "enum" || field.identifier)) {
        const blanks: string[] = [];
        for (let r = region.firstDataRow; r <= region.lastDataRow; r++) if (!sheet.cells.some((c) => c.row === r && c.col === col.col && c.value !== null && c.value !== "")) blanks.push(cellRef({ row: r, col: col.col }));
        const be = b.ev({ kind: "cell", sheet: sheet.name, range: blanks.join(","), detail: `${col.header} is blank in ${blanks.join(", ")}` });
        b.find("OBSERVED", "anomaly", `${col.header} is blank in ${blanks.length} row(s)`, `${blanks.join(", ")} ${blanks.length === 1 ? "has" : "have"} no ${col.header}, unlike every other row.`, [be], { rule: "blank-in-required" });
        b.unknown({ key: `blank:${sheet.name}:${col.field}`, question: `${blanks.map((r) => `${sheet.name}!${r}`).join(", ")} ${blanks.length === 1 ? "has" : "have"} no ${col.header}. What should it be?`, why: `Every other row has a ${col.header}; the application cannot guess one.`, impact: "material", evidence: [be], assumption: `Migrated with no ${col.header}, flagged for review; ${col.header} stays optional.`, affects: `migration:${ent.name}` });
      }
      void pe;
      ent.fields.push(field);
    }
  }

  // ---- Forms: the document, its fields, its totals, its sign-off ------------------------------------------------------
  const formWorkflows: WorkflowModel[] = [];
  for (const s of formSheets) {
    const name = formDocName.get(s.name)!;
    const title = formTitle.get(s.name)!;
    const one = singular(title);
    const lines = entities.filter((e) => formLines.has(e) && e.source.sheet === s.name);
    const form = formFields.get(s.name)!;
    const copies = docCopies.get(s.name);
    const fileName = inv.source.name.replace(/\.[^.]+$/, "");
    const at = form.flatMap((f) => [parseCell(f.labelRef), parseCell(f.ref)]);
    const docRange = `${cellRef({ row: Math.min(...at.map((a) => a.row)), col: Math.min(...at.map((a) => a.col)) })}:${cellRef({ row: Math.max(...at.map((a) => a.row)), col: Math.max(...at.map((a) => a.col)) })}`;
    const firstRow = Math.min(...at.map((a) => a.row));
    const doc: EntityModel = { name, collection: `${name}s`, label: title, form: true, idField: "reference", rowCount: copies?.length ?? 1, fields: [], source: { sheet: s.name, range: docRange, headerRow: firstRow, firstDataRow: firstRow, lastDataRow: firstRow }, ...(copies ? { copies } : {}) };
    if (copies) {
      const ce = b.ev({ kind: "structure", sheet: s.name, range: docRange, detail: `The same labels${lines.length ? " and line grid" : ""} at the same places in ${copies.map((c) => c.rowOffset ? `${c.sheet} (${c.rowOffset} rows down)` : c.sheet).join(", ")}` });
      b.find("OBSERVED", "structure", `${title} is filled in ${copies.length} times`, `The workbook holds ${copies.length} copies of one form (${copies.map((c) => c.rowOffset ? `${c.sheet}, ${c.rowOffset} rows down` : c.sheet).join("; ")}), each with the same labels${lines.length ? " and the same grid of lines" : ""} in the same places.`, [ce], { rule: "form-copies" });
      b.find("INFERRED", "entity", `One kind of ${one.toLowerCase()}, ${copies.length} of them`, `Each copy is one ${one.toLowerCase()}; the application keeps them as ${copies.length} records of one kind rather than ${copies.length} different things.`, [ce], { rule: "form-copies", confidence: "high", basis: "identical labels and grids at identical positions" });
    }
    const signoffs = form.filter((f) => f.signoff);
    const filled = form.filter((f) => !f.signoff);
    const fe = b.ev({ kind: "structure", sheet: s.name, range: docRange, detail: `Labels: ${form.map((f) => `${f.labelRef} "${f.label}"${f.inline ? " (value typed after the colon)" : ` → ${f.ref} ${fmt(f.value)}`}`).join("; ")}${lines.length ? `; lines in ${lines.map((l) => l.source.range).join(", ")}` : ""}` });
    b.find("OBSERVED", "structure", `${s.name} is a form`, `${s.name} is laid out as a form: ${filled.map((f) => `"${f.label}"`).join(", ")} ${filled.length === 1 ? "is" : "are"} filled in beside ${filled.length === 1 ? "its label" : "their labels"}${lines.length ? `, above ${lines.map((l) => `a grid of ${l.rowCount} lines (${l.fields.map((f) => f.label).join(", ")})`).join(" and ")}` : ""}${signoffs.length ? `, and it ends with ${signoffs.map((f) => `"${f.label}"`).join(" and ")}` : ""}.`, [fe], { rule: "form" });
    b.find("INFERRED", "entity", `Each copy of ${s.name} is one ${one.toLowerCase()}`, `The workbook holds one ${one.toLowerCase()}. The application keeps many, each with its own ${lines.length ? "lines" : "values"}: a person starts a new ${one.toLowerCase()} instead of copying the sheet.`, [fe], { rule: "form-document", confidence: "medium", basis: "label/value rows filled in once, rather than a list of records" });
    // Identity: the form has no number, so each document gets a reference; the workbook's own one is named after the file.
    doc.fields.push({ name: "reference", label: "Reference", type: "string", required: true, identifier: true, source: { sheet: s.name, column: "", header: "(workbook name)", range: "", fill: "document" } });
    const refs = copies ? copies.map((c) => `"${c.reference}"`).join(", ") : `"${fileName}"`;
    const refBasis = copies ? (copies[0].rowOffset === 0 && copies.length > 1 && copies[1].sheet !== copies[0].sheet ? "their sheet names" : "the file name, numbered down the sheet") : "its file name";
    b.find("INFERRED", "identifier", `Reference identifies each ${one.toLowerCase()}`, `The form has no number of its own, so each ${one.toLowerCase()} gets a reference. ${copies ? `The ones in this workbook are ${refs}, from ${refBasis}.` : `The one in this workbook is "${fileName}", its file name.`}`, [fe], { rule: "form-reference", confidence: "medium", basis: "no label on the form identifies it" });
    b.unknown({ key: `formref:${name}`, question: `How are ${one.toLowerCase()}s told apart? The form has no number; ${copies ? `the ones in this workbook are called ${refs} after ${refBasis}` : `the one in this workbook is called "${fileName}" after its file`}.`, why: `Each ${one.toLowerCase()} needs a reference so its lines can belong to it.`, impact: "minor", evidence: [fe], assumption: `${copies ? `The workbook's ${one.toLowerCase()}s are ${refs}` : `The workbook's ${one.toLowerCase()} is "${fileName}"`}; whoever starts a new one names it.`, affects: `entity:${name}` });
    // Lines belong to their document.
    for (const l of lines) {
      let fname = camel(one), k = 2;
      while (l.fields.some((f) => f.name === fname)) fname = `${camel(one)}${k++}`;
      l.fields.unshift({ name: fname, label: one, type: "string", required: true, reference: { entity: name, field: "reference" }, source: { sheet: s.name, column: "", header: one, range: "", fill: "partOf" } });
      l.partOf = { entity: name, field: fname };
      const le = b.ev({ kind: "range", sheet: s.name, range: l.source.range, detail: `${l.rowCount} lines on the same sheet as the form's labels` });
      b.find("INFERRED", "relationship", `${l.label}.${one} matches ${s.name}.Reference`, `The grid at ${s.name}!${l.source.range} sits on the form, so its lines belong to that ${one.toLowerCase()}: each line records which ${one.toLowerCase()} it is part of.`, [le, fe], { rule: "form-lines", confidence: "high", basis: "the grid and the labels share one sheet" });
      b.find("INFERRED", "relationship", `Each ${singular(l.label).toLowerCase()} belongs to a ${one.toLowerCase()}`, `A ${one.toLowerCase()} has many ${l.label.toLowerCase()}; adding one means adding a line to a ${one.toLowerCase()}.`, [le, fe], { rule: "form-lines", confidence: "high", basis: "the grid and the labels share one sheet" });
    }
    const used = new Set<string>(["reference"]);
    // Not filled in yet, but calculated with: a number ("Tax rate", empty, in =Subtotal*TaxRate).
    const counted = new Set<string>();
    for (const c of s.cells) if (c.formula) try {
      walk(parseFormula(c.formula), (x) => {
        const operands = x.k === "bin" && ["+", "-", "*", "/", "^"].includes(x.op) ? [x.l, x.r] : x.k === "fn" && x.name === "SUM" ? x.args : [];
        for (const o of operands) if (o.k === "ref" && !o.end && (!o.sheet || o.sheet === s.name)) counted.add(cellRef({ row: o.start.row, col: o.start.col }));
      });
    } catch { /* reported with the formula */ }
    const typeOf = (f: FormFieldInv): FieldModel["type"] => {
      if (f.inline) return "string";
      const c = s.cells.find((x) => x.ref === f.ref);
      if (!c || c.value === null || c.value === "") return c?.format === "date" || c?.format === "currency" || c?.format === "percent" ? c.format : c?.format === "number" || counted.has(f.ref) ? "number" : "string";
      if (typeof c.value === "number") return c.format === "date" ? "date" : c.format === "currency" ? "currency" : c.format === "percent" ? "percent" : "number";
      if (typeof c.value === "boolean") return "boolean";
      return "string";
    };
    const pending: { field: FieldModel; formula: string; ref: string; region?: RegionInv }[] = [];
    for (const f of filled) {
      // Two fields with one label ("Airline", twice) carry the heading each stands under ("Return info: Airline").
      const at = parseCell(f.labelRef), twice = filled.some((x) => x !== f && x.label.toLowerCase() === f.label.toLowerCase());
      const over = twice ? s.cells.filter((c) => c.col === at.col && c.row < at.row && typeof c.value === "string" && !c.formula && c.value.trim() && !form.some((x) => x.labelRef === c.ref || x.ref === c.ref)).at(-1) : undefined;
      const under = over && !form.some((x) => { const a = parseCell(x.labelRef); return a.col === at.col && a.row > over.row && a.row < at.row && x.label.toLowerCase() === f.label.toLowerCase(); }) ? `${String(over.value).trim().replace(/\s+/g, " ").slice(0, 40)}: ` : "";
      const label = `${under}${f.label}`;
      const field: FieldModel = { name: fieldName(label, used), label, type: typeOf(f), required: false, source: { sheet: s.name, column: f.ref.replace(/\d+$/, ""), header: f.label, range: f.ref, cell: f.ref, ...(f.inline ? { inline: true } : {}) } };
      formCells.set(`${s.name}!${f.ref}`, field.name);
      doc.fields.push(field);
      if (f.formula) pending.push({ field, formula: f.formula, ref: f.ref });
    }
    // A totals row under the lines adds them up: one total per document.
    for (const l of lines) {
      const region = entityRegions.find((r) => entityOf(r.region) === l)!.region;
      if (!region.totalsRow) continue;
      const row = s.cells.filter((c) => c.row === region.totalsRow);
      const label = row.find((c) => typeof c.value === "string" && !c.formula)?.value as string | undefined;
      const sums = row.filter((c) => c.formula);
      for (const c of sums) {
        const header = region.columns.find((x) => x.col === c.col)?.header;
        const flabel = label && sums.length === 1 ? label.replace(/:\s*$/, "") : header && /^total\b/i.test(header) ? `${label ? label.replace(/:\s*$/, "") : "Total"} ${header}`.replace(/^total total$/i, "Grand total") : `Total ${header ?? c.ref}`;
        // A column left empty in this copy (no hours on Sunday) but added up under the lines holds numbers.
        const col = region.columns.find((x) => x.col === c.col);
        const lf = header ? l.fields.find((x) => x.label === header) : undefined;
        if (lf && col && lf.type === "string" && col.counts.blank === region.rowCount && /^SUM\(/i.test(c.formula ?? "")) lf.type = "number";
        const field: FieldModel = { name: fieldName(flabel, used), label: flabel, type: header ? (l.fields.find((x) => x.label === header)?.type ?? "number") : "number", required: false, source: { sheet: s.name, column: c.ref.replace(/\d+$/, ""), header: flabel, range: c.ref, cell: c.ref } };
        formCells.set(`${s.name}!${c.ref}`, field.name);
        doc.fields.push(field);
        pending.push({ field, formula: c.formula!, ref: c.ref, region });
      }
    }
    const own = (e: SpecExpr): SpecExpr => {
      if (!e || typeof e !== "object") return e;
      if (Array.isArray(e)) return e.map(own) as never;
      const out: SpecExpr = Object.fromEntries(Object.entries(e).map(([k, v]) => [k, v && typeof v === "object" ? own(v as SpecExpr) : v])) as SpecExpr;
      const line = out.k === "agg" ? lines.find((l) => l.name === out.entity) : undefined;
      if (line) out.where = [...out.where, { field: line.partOf!.field, entity: line.name, test: { k: "field", field: "reference" } }];
      if (out.k === "column" || out.k === "table") throw new Error("reads the lines one by one");
      return out;
    };
    for (const p of pending) {
      const pe = b.ev({ kind: "formula", sheet: s.name, range: p.ref, formula: p.formula, detail: `${s.name}!${p.ref} = ${p.formula}` });
      let expr: SpecExpr | null = null, problem = "", trace: Trace | undefined;
      try { const x = translate(p.formula, p.ref, { sheet: s.name, region: none }); expr = own(x.expr); trace = { ...x.trace, steps: x.trace.steps.map((q) => (q.kind === "records" && lines.some((l) => l.label === q.label && l.source.sheet === q.sheet) ? { ...q, of: one.toLowerCase() } : q)) }; } catch (e) { problem = (e as Error).message; }
      if (expr) {
        const volatile = /\b(TODAY|NOW|RAND|RANDBETWEEN|OFFSET|INDIRECT)\(/i.test(p.formula);
        p.field.calc = { expr, formula: p.formula, exampleRef: p.ref, volatile, explain: explain(expr, doc, [doc, ...entities]), trace };
        b.find("INFERRED", "rule", `Rule: ${p.field.label}`, `${p.field.label} = ${p.field.calc.explain}${p.region ? ` (the workbook's =${p.formula} under the lines)` : ""}`, [pe], { rule: "form-total", confidence: "high", basis: p.region ? "a totals row under the form's lines" : "the formula's references map to the form's fields and lines" });
      } else {
        let ordered: ReturnType<typeof orderedDependency> | null = null;
        try { ordered = orderedDependency(parseFormula(p.formula), s.name, parseCell(p.ref).row, null, sortedSpill); } catch { /* a formula SI cannot parse: asked about below */ }
        if (ordered) b.unknown(orderedUnknown(`${name}.${p.field.name}`, p.field.label, p.formula, ordered, pe));
        else b.unknown({ key: `untranslated:${name}.${p.field.name}`, question: `What does ${p.field.label} (=${p.formula}) mean in business terms? It could not be mapped to the ${one.toLowerCase()}'s fields.`, why: problem || "The formula references cells outside the form.", impact: "material", evidence: [pe], assumption: "Kept as an input field; its value is migrated as it is.", affects: `${name}.${p.field.name}` });
      }
    }
    // Signature and approval lines: a lifecycle the form already implies (filled in, signed, approved).
    if (signoffs.length) {
      const stateOf = (f: FormFieldInv) => (/approv/i.test(f.label) ? "Approved" : "Submitted");
      const states = ["Draft", ...["Submitted", "Approved"].filter((st) => signoffs.some((f) => stateOf(f) === st))];
      const se = b.ev({ kind: "cell", sheet: s.name, range: signoffs.map((f) => f.labelRef).join(","), detail: signoffs.map((f) => `${f.labelRef} "${f.label}": ${f.inline ? `"${f.value}"` : `${f.ref} ${fmt(f.value)}`}`).join("; "), values: signoffs.map((f) => f.value) });
      doc.fields.push({ name: fieldName("Status", used), label: "Status", type: "enum", enum: states, required: true, source: { sheet: s.name, column: "", header: "Status", range: signoffs.map((f) => f.labelRef).join(","), fill: "signoff", signoff: signoffs.map((f) => ({ ref: f.ref, state: stateOf(f), label: f.label })) } });
      formWorkflows.push({ entity: name, field: doc.fields[doc.fields.length - 1].name, states, stamps: [] });
      b.find("INFERRED", "workflow", `${one} lifecycle: ${states.join(" → ")}`, `The form ends with ${signoffs.map((f) => `"${f.label}"`).join(" and ")}: a ${one.toLowerCase()} is filled in, then ${states.slice(1).map((x) => x.toLowerCase()).join(", then ")}. The application records which step each ${one.toLowerCase()} has reached; one whose lines are blank in the workbook starts as ${states[0]}.`, [se, fe], { rule: "form-signoff", confidence: "medium", basis: "signature and approval lines on the form" });
    }
    entities.unshift(doc);
  }

  // ---- References between tables -----------------------------------------------------------------------------------
  for (const ent of entities) {
    if (ent.form) continue;
    const region = entityRegions.find((r) => entityOf(r.region) === ent)!.region;
    const sheet = sheetOf(ent.source.sheet)!;
    for (const f of ent.fields) {
      if (f.calc || f.identifier || f.source.fill) continue;
      const col = region.columns.find((c) => c.field === f.name)!;
      const values = columnValues(sheet, region, col.col).filter((v) => typeof v === "string" && v !== "") as string[];
      if (!values.length) continue;
      for (const target of entities) {
        if (target === ent || !target.idField || target.form) continue;
        const tRegion = entityRegions.find((r) => entityOf(r.region) === target)!.region;
        const tCol = tRegion.columns.find((c) => c.field === target.idField)!;
        const ids = new Set(columnValues(sheetOf(target.source.sheet)!, tRegion, tCol.col).filter((v) => v !== null).map((v) => String(v).toLowerCase()));
        const hits = values.filter((v) => ids.has(v.toLowerCase()));
        if (hits.length < Math.max(2, values.length * 0.6)) continue;
        f.reference = { entity: target.name, field: target.idField };
        const misses = [...new Set(values.filter((v) => !ids.has(v.toLowerCase())))];
        const lookups = inv.formulas.filter((x) => x.sheet === ent.source.sheet && /VLOOKUP|MATCH|XLOOKUP|SUMIFS?|COUNTIFS?/.test(x.formula) && x.refs.some((r) => r.sheet === target.source.sheet)).slice(0, 1);
        const re = b.ev({ kind: "column-profile", sheet: ent.source.sheet, range: f.source.range, detail: `${hits.length} of ${values.length} ${f.label} values are ${target.label} ${tCol.header}s` });
        const evs = [re, ...lookups.map((l) => b.ev({ kind: "formula", sheet: l.sheet, range: l.ref, formula: l.formula, detail: `=${l.formula} looks up ${target.label}` }))];
        b.find("OBSERVED", "relationship", `${ent.label}.${f.label} matches ${target.label}.${tCol.header}`, `${hits.length} of ${values.length} values of ${ent.label} ${f.label} are ${target.label} ${tCol.header} values${lookups.length ? `, and formulas look ${target.label} up by it` : ""}.`, evs, { rule: "value-containment" });
        b.find("INFERRED", "relationship", `Each ${singular(ent.label).toLowerCase()} belongs to a ${singular(target.label).toLowerCase()}`, `${ent.label}.${f.label} refers to a record of ${target.label} (many ${ent.label.toLowerCase()} per ${singular(target.label).toLowerCase()}).`, evs, { rule: "reference", confidence: misses.length ? "medium" : "high", basis: "value containment and lookups by this column" });
        if (misses.length) {
          const cells = sheet.cells.filter((c) => c.col === col.col && typeof c.value === "string" && misses.includes(c.value));
          const me = b.ev({ kind: "cell", sheet: sheet.name, range: cells.map((c) => c.ref).join(","), detail: `${misses.join(", ")} not found in ${target.label}`, values: misses });
          b.find("OBSERVED", "anomaly", `${f.label} ${misses.join(", ")} is not in ${target.label}`, `${cells.map((c) => `${sheet.name}!${c.ref}`).join(", ")} refers to ${misses.join(", ")}, which ${target.label} does not contain. Lookups for it fall back (e.g. IFERROR → 0).`, [me], { rule: "orphan-reference" });
          b.unknown({ key: `orphan:${ent.name}.${f.name}:${misses.join(",")}`, question: `${misses.join(", ")} (${cells.map((c) => c.ref).join(", ")}) is not a known ${singular(target.label).toLowerCase()}. Is it a new ${singular(target.label).toLowerCase()} that should be added, or a mistake?`, why: "The new application checks that references exist; this record cannot be linked.", impact: "material", evidence: [me], options: [`Add ${misses.join(", ")} to ${target.label}`, "Import as is, flagged as unlinked"], assumption: "Imported as is, flagged as unlinked; calculations treat it exactly as the workbook does.", affects: `migration:${ent.name}` });
        }
        break;
      }
    }
  }

  // ---- Workflow: a list-validated status with dates stamped along it ------------------------------------------------
  const workflows: WorkflowModel[] = [...formWorkflows];
  for (const ent of entities) {
    if (ent.form) continue;
    const sf = ent.fields.find((f) => f.type === "enum" && /status|stage|state|phase/i.test(f.label));
    if (!sf || !sf.enum) continue;
    const region = entityRegions.find((r) => entityOf(r.region) === ent)!.region;
    const sheet = sheetOf(ent.source.sheet)!;
    const statusCol = region.columns.find((c) => c.field === sf.name)!;
    const statusVals = columnValues(sheet, region, statusCol.col);
    const counts = sf.enum.map((st) => ({ st, n: statusVals.filter((v) => typeof v === "string" && v.toLowerCase() === st.toLowerCase()).length }));
    const wf: WorkflowModel = { entity: ent.name, field: sf.name, states: sf.enum, stamps: [] };
    const ve = b.ev({ kind: "column-profile", sheet: sheet.name, range: sf.source.range, detail: `Status counts: ${counts.map((c) => `${c.st} ${c.n}`).join(", ")}` });
    b.find("INFERRED", "workflow", `${singular(ent.label)} lifecycle: ${sf.enum.join(" → ")}`, `${ent.label} move through ${sf.enum.join(", ")}, in the order the list offers them. Today: ${counts.map((c) => `${c.n} ${c.st}`).join(", ")}.`, [ve, ...b.findings.filter((x) => x.title === `${sf.label} is chosen from a list` && x.evidence.length).flatMap((x) => x.evidence)], { rule: "status-workflow", confidence: "medium", basis: "a list-validated status column; the list's order read as the lifecycle, supported by the dates below" });
    for (const df of ent.fields.filter((f) => f.type === "date" && !f.calc)) {
      const dc = region.columns.find((c) => c.field === df.name)!;
      const dv = columnValues(sheet, region, dc.col);
      const idx = statusVals.map((v) => (typeof v === "string" ? sf.enum!.findIndex((x) => x.toLowerCase() === v.toLowerCase()) : -1));
      const filledAt = idx.filter((_, i) => dv[i] !== null && dv[i] !== "");
      if (!filledAt.length || filledAt.length === idx.length) continue;
      const first = Math.min(...filledAt.filter((x) => x >= 0));
      const exceptions: string[] = [];
      idx.forEach((s, i) => {
        const filled = dv[i] !== null && dv[i] !== "";
        if (s < 0) return;
        if ((s >= first) !== filled) exceptions.push(cellRef({ row: region.firstDataRow + i, col: dc.col }));
      });
      const state = sf.enum[first];
      wf.stamps.push({ field: df.name, state, consistent: exceptions.length === 0, exceptions });
      const de = b.ev({ kind: "column-profile", sheet: sheet.name, range: df.source.range, detail: `${df.label} is filled for statuses ${[...new Set(filledAt.filter((x) => x >= 0).map((x) => sf.enum![x]))].join(", ")} and empty before ${state}` });
      b.find(exceptions.length ? "INFERRED" : "INFERRED", "workflow", `${df.label} is recorded when ${article(singular(ent.label).toLowerCase())} reaches ${state}`, `${df.label} is filled exactly for ${ent.label.toLowerCase()} at ${state} or later${exceptions.length ? `, except ${exceptions.join(", ")}` : ""}.`, [de, ve], { rule: "date-stamp", confidence: exceptions.length ? "medium" : "high", basis: "which statuses have the date filled" });
    }
    workflows.push(wf);
  }

  // ---- Constants hard-coded in formulas ------------------------------------------------------------------------------
  for (const ent of entities) for (const f of ent.fields) {
    if (!f.calc) continue;
    const consts = collectNums(f.calc.expr).filter((n) => !(n === 0 || n === 1 || n === 2 && /ROUND/i.test(f.calc!.formula)));
    for (const n of new Set(consts)) {
      const match = parameters.find((p) => typeof p.value === "number" && p.value === n);
      const fe = b.ev({ kind: "formula", sheet: f.source.sheet, range: f.source.range, formula: f.calc.formula, detail: `=${f.calc.formula} contains the constant ${n}` });
      if (match) {
        const pe = b.ev({ kind: "cell", sheet: match.source.sheet, range: match.source.ref, detail: `"${match.label}" = ${fmt(match.value)}`, values: [match.value] });
        b.find("OBSERVED", "anomaly", `${f.label} hard-codes ${n}`, `The ${f.label} formula uses the number ${n} instead of the setting "${match.label}" (${match.source.sheet}!${match.source.ref}), which holds the same value. Changing the setting would not change ${f.label}.`, [fe, pe], { rule: "hardcoded-setting" });
        b.find("PROPOSED", "improvement", `Use the "${match.label}" setting in ${f.label}`, `Replace the hard-coded ${n} in ${f.label} with the setting "${match.label}", so changing the setting changes the rule. Values stay the same today.`, [fe, pe], { rule: "parameterize", confidence: "high", basis: "same value, and the setting's label names the rule", proposal: { key: `parameterize:${ent.name}.${f.name}:${n}`, defaultAccepted: true, changes: `${f.label} reads "${match.label}" instead of a typed ${n}`, preserves: "every current value", kind: "automation", today: `${f.label} uses a typed ${n}; when "${match.label}" changes, someone must remember to change the formula as well.`, proposed: `${f.label} reads the setting "${match.label}".`, eliminates: "keeping two copies of the same number in step", daily: "Nothing changes day to day; changing the setting changes the rule.", assumptions: `The typed ${n} means "${match.label}" (same value, and the label names the rule).` } });
      } else if (!(n > 0 && n < 1 && /discount|rate|pct|percent/i.test(f.label))) {
        b.unknown({ key: `const:${ent.name}.${f.name}:${n}`, question: `Why ${n} in ${f.label} (=${f.calc.formula})? Is it a fixed business rule or a setting someone should be able to change?`, why: "The workbook does not say what this number means.", impact: "minor", evidence: [fe], assumption: `Kept as the fixed value ${n}, exactly as the workbook computes it.`, affects: `${ent.name}.${f.name}` });
      }
    }
  }

  // ---- Reports --------------------------------------------------------------------------------------------------------
  const reports: ReportModel[] = [];
  const reportRoles = roles.filter((x) => x.role === "report");
  for (const rr of reportRoles) {
    const r = rr.region;
    // A sheet can hold several summary grids: each is its own report; the sheet's labelled figures belong to the first.
    const onSheet = reportRoles.filter((x) => x.sheet === rr.sheet);
    const nth = onSheet.indexOf(rr);
    const heading = r.columns.find((c) => /[a-z]/i.test(c.header))?.header ?? `${nth + 1}`;
    let name = camel(`${rr.sheet.name} ${nth ? `${heading} ` : ""}report`);
    for (let k = 2; reports.some((x) => x.name === name); k++) name = camel(`${rr.sheet.name} report ${k}`);
    const rep: ReportModel = { name, label: nth || PAGES.includes(rr.sheet.name.trim().toLowerCase()) ? `${rr.sheet.name}: ${heading}` : rr.sheet.name, source: { sheet: rr.sheet.name, range: r.range }, rows: [], outputs: [] };
    for (let row = r.firstDataRow; row <= r.lastDataRow; row++) {
      const labelCell = rr.sheet.cells.find((c) => c.row === row && c.col === r.columns[0].col);
      const metrics = [];
      for (const col of r.columns.slice(1)) {
        const c = rr.sheet.cells.find((x) => x.row === row && x.col === col.col);
        if (!c?.formula) continue;
        try { metrics.push({ name: col.field, label: col.header, expr: translate(c.formula, c.ref, { sheet: rr.sheet.name, region: r }).expr, ref: c.ref, cached: c.value }); } catch { /* reported below */ }
      }
      rep.rows.push({ label: String(labelCell?.value ?? row), metrics });
    }
    for (const l of nth ? [] : rr.sheet.labelled) {
      if (!l.formula) continue;
      try { rep.outputs.push({ label: l.label, ...translate(l.formula, l.ref, { sheet: rr.sheet.name, region: r }), ref: l.ref, cached: l.value }); } catch { /* skipped */ }
    }
    const e = b.ev({ kind: "range", sheet: rr.sheet.name, range: r.range, detail: `Summary table: ${r.columns.map((c) => c.header).join(", ")} by ${r.columns[0].header}` });
    b.find("OBSERVED", "report", `${rep.label} summarises other sheets`, `${rr.sheet.name}!${r.range} totals ${r.columns.slice(1).map((c) => c.header).join(" and ")} by ${r.columns[0].header} with ${[...new Set(r.columns.slice(1).map((c) => topFnSafe(c.dominantFormula?.example)))].join("/")} formulas${rep.outputs.length ? `, and reports ${rep.outputs.map((o) => `"${o.label}"`).join(", ")}` : ""}.`, [e], { rule: "report" });
    b.find("INFERRED", "output", `${rr.sheet.name} is the workbook's output`, `${rr.sheet.name} reads from the other sheets and nothing reads from it: it is what people look at.`, [e, rcEv], { rule: "report-output", confidence: "medium", basis: "only aggregate formulas; no formula elsewhere refers to it" });
    reports.push(rep);
  }
  // Aggregates in entity columns (e.g. a customer's open balance) are reports too: recorded as calculations above.

  // ---- Single results: a table's totals, a figure on its own -----------------------------------------------------------
  // Each becomes a figure on a report named after its sheet, when every part of it can be worked out from the records and
  // settings and something on the sheet says what it is. The rest are asked about (engine/coverage.ts).
  const inForm = new Set([...formSheets.map((s) => s.name), ...entities.flatMap((e) => (e.form || formLines.has(e) ? [e.source.sheet, ...(e.copies ?? []).map((c) => c.sheet)] : []))]);
  for (const s of inv.sheets) {
    if (s.state !== "visible" || inForm.has(s.name) || !s.cells.some((c) => c.formula)) continue;
    const rep = reports.find((x) => x.source.sheet === s.name), done = new Set(reports.filter((x) => x.source.sheet === s.name).flatMap((x) => [...x.rows.flatMap((q) => q.metrics), ...x.outputs].map((m) => m.ref)));
    const words = (c: CellInv | undefined) => (c && typeof c.value === "string" && !c.formula && /[a-z]/i.test(c.value) && c.value.trim().length <= 60 ? c.value.trim().replace(/\s+/g, " ").replace(/\s*[:=]$/, "") : null);
    const cellAt = new Map(s.cells.map((c) => [`${c.row}:${c.col}`, c]));
    const found: ReportModel["outputs"] = [];
    for (const c of s.cells) {
      if (!c.formula || c.google || done.has(c.ref) || (c.array && c.array !== c.ref)) continue;
      const table = s.regions.find((q) => c.col >= q.columns[0].col && c.col <= q.columns[q.columns.length - 1].col && c.row > q.headerRow && c.row <= (q.totalsRow ?? q.lastDataRow));
      if (table && table.totalsRow !== c.row) continue;
      let x: ReturnType<typeof translate>;
      try { x = translate(c.formula, c.ref, { sheet: s.name, region: none }); } catch { continue; }
      const reads = new Set<string>(); let answers = true;
      const look = (n: unknown): void => { if (!n || typeof n !== "object") return; const o = n as SpecExpr; if (typeof o.entity === "string") reads.add(o.entity); if (o.k === "column" || o.k === "table" || o.k === "field") answers = false; Object.values(o).forEach(look); };
      look(x.expr);
      // A total over a form's lines is one document's; a table without anything typed brings no records to total.
      if (!answers || (!reads.size && !/"param"|"(TODAY|NOW)"/.test(JSON.stringify(x.expr))) || [...reads].some((n) => { const e = entities.find((q) => q.name === n)!; return e.partOf || !e.fields.some((f) => !f.calc); })) continue;
      const left = (() => { for (let col = c.col - 1; col > 0 && col >= c.col - 6; col--) { const q = cellAt.get(`${c.row}:${col}`); const w = words(q); if (w) return w; if (!table && q && q.value !== null && q.value !== "") return null; } return null; })();
      const head = table ? table.columns.find((q) => q.col === c.col)?.header : left ? null : words(cellAt.get(`${c.row - 1}:${c.col}`));
      const said = x.expr.k === "bin" && x.expr.op === "&" ? (function first(n: SpecExpr): string | null { return n.k === "bin" && n.op === "&" ? first(n.l) : n.k === "str" ? words({ value: n.v } as CellInv) : null; })(x.expr) : null;
      const label = table ? `${left ?? "Total"}: ${head ?? c.ref}` : said ?? left ?? head;
      if (label) found.push({ label, ...x, ref: c.ref, cached: c.value });
    }
    // Two figures called the same are told apart by what stands above them, or not presented as if they were one.
    const times = (l: string) => [...(rep?.outputs ?? []), ...found].filter((q) => q.label.toLowerCase() === l.toLowerCase()).length;
    const titleOf = (ref: string) => { const a = parseCell(ref), q = s.regions.find((t) => t.totalsRow === a.row && a.col >= t.columns[0].col && a.col <= t.columns[t.columns.length - 1].col); return q?.title?.text ?? q?.columns[0].header ?? (() => { for (let row = a.row - 1; row > 0 && row > a.row - 40; row--) { const w = words(cellAt.get(`${row}:${a.col}`)); if (w) return w; } return null; })(); };
    const named = found.map((o) => (times(o.label) > 1 && titleOf(o.ref) ? { ...o, label: `${titleOf(o.ref)}, ${o.label}` } : o));
    const outputs = named.filter((o) => [...(rep?.outputs ?? []), ...named].filter((q) => q.label.toLowerCase() === o.label.toLowerCase()).length === 1);
    if (!outputs.length) continue;
    const e = b.ev({ kind: "formula", sheet: s.name, range: outputs.map((o) => o.ref).join(","), detail: `Results on ${s.name} worked out from the records and settings: ${outputs.slice(0, 12).map((o) => `${o.ref} ${o.label} =${o.trace!.formula}`).join("; ")}${outputs.length > 12 ? "; …" : ""}` });
    b.find("OBSERVED", "report", `${s.name} shows ${outputs.length === 1 ? "a result" : `${outputs.length} results`} of its own`, `${outputs.slice(0, 12).map((o) => `${o.label} (${o.ref})`).join(", ")}${outputs.length > 12 ? `, and ${outputs.length - 12} more` : ""}: worked out from the whole table or from settings, not one record.`, [e], { rule: "single-results" });
    if (rep) { rep.outputs.push(...outputs); continue; }
    let name = camel(`${s.name} totals`);
    for (let k = 2; reports.some((x) => x.name === name); k++) name = camel(`${s.name} totals ${k}`);
    reports.push({ name, label: `${s.name}: results`, source: { sheet: s.name, range: "" }, rows: [], outputs });
  }
  for (const r of reports) for (const o of r.outputs) { const f = sheetOf(r.source.sheet)?.cells.find((c) => c.ref === o.ref)?.format; if (f === "date" || f === "currency" || f === "percent") o.type = f; }
  // Totals that follow the sheet's filter have one meaning in an application that always counts every record: said once.
  const kept = [...entities.flatMap((e) => e.fields.flatMap((f) => (f.calc ? [f.calc.trace] : []))), ...reports.flatMap((x) => x.outputs.map((o) => o.trace))].filter((t): t is Trace => !!t && filtered.has(`${t.sheet}!${t.ref}`));
  if (kept.length) {
    const cites = [...new Set(kept.map((t) => t.sheet))].map((sheet) => b.ev({ kind: "formula", sheet, range: kept.filter((t) => t.sheet === sheet).map((t) => t.ref).join(","), formula: kept.find((t) => t.sheet === sheet)!.formula, detail: `Totals written with SUBTOTAL or AGGREGATE on ${sheet}; none of the rows they read is hidden or filtered out in this file` }));
    b.unknown({ key: "follows-filter", question: `${kept.length === 1 ? "One total is" : `${kept.length} totals are`} written to follow the filter in the spreadsheet (${kept.slice(0, 4).map((t) => `${t.sheet}!${t.ref} =${t.formula}`).join("; ")}${kept.length > 4 ? "; …" : ""}). The application would always total every record. Is that right?`, why: "In the spreadsheet these totals change while a filter hides rows; nothing is hidden in this file, so the values are the same today.", impact: "minor", evidence: cites, assumption: "They total every record, as the file shows them now.", affects: "follows-filter" });
  }

  // ---- Empty columns that are calculated with ---------------------------------------------------------------------------
  // A template's amounts are often blank. Kept as text, what people type there would never be totalled.
  const counted = new Map<string, Set<string>>();
  const NUMERIC = new Set(["sum", "average", "max", "min", "countNumbers", "PRODUCT", "STDEV", "STDEVP", "STDEV.S", "STDEV.P", "VAR", "VARP", "VAR.S", "VAR.P", "MEDIAN", "MODE", "MODE.SNGL", "LARGE", "SMALL"]);
  const numbersIn = (n: unknown, entity: string | null): void => {
    if (!n || typeof n !== "object") return;
    const x = n as SpecExpr, note = (e: string | null, field: unknown) => { if (e && typeof field === "string") (counted.get(e) ?? counted.set(e, new Set()).get(e)!).add(field); };
    if (x.k === "agg" && NUMERIC.has(x.fn)) note(x.entity, x.field);
    if (x.k === "bin") for (const [a, b2] of [[x.l, x.r], [x.r, x.l]]) if (a?.k === "field" && (/^[-+*/^]$/.test(x.op) || (/^[<>]=?$/.test(x.op) && b2?.k === "num"))) note(entity, a.field);
    if (x.k === "fn" && /^(SUM|PRODUCT|AVERAGE|ROUND|ROUNDUP|ROUNDDOWN|MIN|MAX)$/.test(x.name)) for (const a of x.args) if (a?.k === "field") note(entity, a.field);
    Object.values(x).forEach((y) => numbersIn(y, entity));
  };
  for (const e of entities) for (const f of e.fields) numbersIn(f.calc?.expr, e.name);
  for (const r of reports) for (const m of [...r.outputs, ...r.rows.flatMap((x) => x.metrics)]) numbersIn(m.expr, null);
  for (const e of entities) for (const f of e.fields) {
    if (f.calc || f.type !== "string" || f.source.fill || !counted.get(e.name)?.has(f.name)) continue;
    const s = sheetOf(f.source.sheet)!, at = f.source.cell ? parseCell(f.source.cell) : null, col = at?.col ?? parseCell(`${f.source.column}1`).col;
    if (s.cells.some((c) => c.col === col && (at ? c.row === at.row : c.row >= e.source.firstDataRow && c.row <= e.source.lastDataRow) && c.value !== null && c.value !== "")) continue;
    f.type = "number";
    b.find("INFERRED", "rule", `${f.label} holds numbers`, `${e.label} ${f.label} is empty in this file, and calculations add it up or calculate with it; the application takes numbers there.`, [b.ev({ kind: "column-profile", sheet: f.source.sheet, range: f.source.range, detail: `${f.label} is empty, and formulas calculate with it` })], { rule: "empty-amounts", confidence: "medium" });
  }

  // ---- Conditional formats: highlighted exceptions -----------------------------------------------------------------------
  for (const s of inv.sheets) for (const cf of s.conditionalFormats) {
    const e = b.ev({ kind: "conditional-format", sheet: s.name, range: cf.sqref, detail: cf.rules.map((r) => `${r.type} ${r.operator ?? ""} ${r.formulas.join(" ")}`.trim()).join("; ") });
    const col = parseRange(cf.sqref.split(" ")[0]).start.col;
    const region = s.regions.find((r) => r.columns.some((c) => c.col === col));
    const header = region?.columns.find((c) => c.col === col)?.header ?? numToCol(col);
    b.find("OBSERVED", "exception", `${header} is highlighted when ${cf.rules.map((r) => `${r.operator ?? r.type} ${r.formulas.join(" ")}`).join(" or ")}`, `${s.name}!${cf.sqref} is formatted to stand out when ${cf.rules.map((r) => `${r.operator ?? r.type} ${r.formulas.join(" ")}`).join(" or ")}: an exception someone is meant to notice.`, [e], { rule: "conditional-format" });
  }

  // ---- Ambiguous and insufficient evidence: said, never forced --------------------------------------------------------
  for (const ent of entities) {
    const region = regionOfEnt(ent);
    if (!region || region.columns.length !== 2 || ent.form || ent.partOf) continue;
    const [k, v] = region.columns;
    const textual = k.counts.string === region.rowCount && !k.dominantFormula;
    if (!textual || !(/^(value|values|setting|answer|detail|details)$/i.test(v.header.trim()) || /^(field|setting|property|key|attribute|parameter|item)s?$/i.test(k.header.trim()))) continue;
    const ae = b.ev({ kind: "range", sheet: ent.source.sheet, range: ent.source.range, detail: `Two columns, "${k.header}" and "${v.header}"; every ${k.header} is a different label` });
    b.find("INFERRED", "entity", `${ent.label} may be settings, not records`, `${ent.source.sheet}!${ent.source.range} pairs labels ("${k.header}") with values ("${v.header}"). That reads as one set of settings as easily as a list of records; the workbook does not say which.`, [ae], { rule: "label-value-list", confidence: "low", basis: "two columns of labels and values; no formula reads them" });
    b.unknown({ key: `kv:${ent.name}`, question: `Is ${ent.label} a list of records people add to, or one set of settings (${region.columns[0].header} → ${region.columns[1].header})?`, why: "A list becomes a table people add rows to; settings become single values the owner changes. The layout fits both.", impact: "material", evidence: [ae], options: ["A list of records", "One set of settings"], assumption: "Kept as a list of records, as laid out.", affects: `entity:${ent.name}` });
  }
  if (!entities.length) {
    const found = [`${inv.sheets.length} sheet(s)`, `${inv.sheets.reduce((n, s) => n + s.cellCount, 0)} populated cells`, `${inv.formulas.length} formulas`].join(", ");
    const ie = b.ev({ kind: "structure", detail: `${found}; no header row with records under it, no form of labelled values, no named settings` });
    b.find("OBSERVED", "missing", "No records, form or table found", `SI found ${found}, but no header row with records under it, no form of labelled values and no named settings: nothing that says what the application should keep.`, [ie], { rule: "insufficient-evidence" });
    b.unknown({ key: "insufficient", question: "SI could not find records, a form or a table in this workbook. What should the application keep track of?", why: "Without a table, a form or settings there is nothing to build from, and guessing would invent an application the workbook does not show.", impact: "critical", evidence: [ie], affects: "model" });
  }

  // ---- Results the application would not calculate ---------------------------------------------------------------------
  // Every formula a person sees must end up in the specification: as a calculated field, a form field, a report or a
  // setting. One that does not would silently disappear from the application, so it is a blocking question (one per
  // sheet), with what the result depends on when that is a calculation SI cannot represent.
  {
    const inside = (range: string, row: number, col: number) => { const r = spanOf(range); return !!r && row >= r.r1 && row <= r.r2 && col >= r.c1 && col <= r.c2; };
    // A copy of a form (one sheet per week, say) is modelled through the form it copies: its cells map back by row offset.
    const shown = (sheet: string, c: CellInv, depth = 0): boolean =>
      (depth < 2 && entities.some((e) => e.copies?.some((k) => k.sheet === sheet && shown(e.source.sheet, { ...c, row: c.row - k.rowOffset, ref: `${numToCol(c.col)}${c.row - k.rowOffset}` }, depth + 1)))) ||
      entities.some((e) => e.source.sheet === sheet && !e.form && inside(e.source.range, c.row, c.col)) ||
      entities.some((e) => e.fields.some((f) => f.source.sheet === sheet && f.source.cell === c.ref)) ||
      reports.some((r) => r.source.sheet === sheet && (inside(r.source.range, c.row, c.col) || r.outputs.some((o) => o.ref === c.ref))) ||
      parameters.some((p) => p.source.sheet === sheet && inside(p.source.ref, c.row, c.col));
    for (const sh of inv.sheets) {
      if (sh.state !== "visible") continue;
      const loose = sh.cells.filter((c) => c.formula && !googleAnchor.has(`${sh.name}!${c.ref}`) && !shown(sh.name, c));
      if (!loose.length) continue;
      const at = (row: number, col: number) => sh.cells.find((x) => x.row === row && x.col === col);
      const labelOf = (c: CellInv) => { const v = at(c.row - 1, c.col)?.value ?? at(c.row, c.col - 1)?.value; return typeof v === "string" && v.trim() && !at(c.row - 1, c.col)?.formula ? v.trim() : null; };
      const named = loose.map((c) => { const l = labelOf(c); return l ? `${c.ref} (${l})` : c.ref; });
      const why = orderedTrace(inv, loose.map((c) => `${sh.name}!${c.ref}`), sortedSpill);
      const e = b.ev({ kind: "formula", sheet: sh.name, range: loose.map((c) => c.ref).join(","), detail: `${loose.length} formula cell(s) on ${sh.name} are not part of any table, form, report or setting SI found: ${loose.slice(0, 12).map((c) => `${c.ref} =${c.formula}`).join("; ")}${loose.length > 12 ? "; …" : ""}.${why ? ` They depend on ${why}.` : ""}` });
      b.find("OBSERVED", "missing", `${sh.name} shows results SI did not model`, `${named.slice(0, 12).join(", ")}${named.length > 12 ? `, and ${named.length - 12} more` : ""}${why ? `, which depend on ${why}` : ""}.`, [e], { rule: "unmodelled-results" });
      b.unknown({
        key: `unmodelled:${sh.name}`,
        question: `${sh.name} shows results the application would not calculate: ${named.slice(0, 8).join(", ")}${named.length > 8 ? `, and ${named.length - 8} more` : ""}.${why ? ` They depend on ${why}, which SI cannot reproduce yet.` : " SI could not map them to the application's records, forms or reports."} Build the application without these results, or hold it until they can be reproduced?`,
        why: "The application would otherwise look complete while leaving out results people use the workbook for.",
        impact: "critical", evidence: [e],
        options: ["Build without these results; the application does not show them", ORDERED_HOLD],
        holds: [ORDERED_HOLD],
        affects: `results:${sh.name}`,
      });
    }
  }

  // ---- Who uses it ------------------------------------------------------------------------------------------------------
  b.unknown({ key: "roles", question: "Who works with this workbook, and who may change what?", why: "A workbook has no users or permissions; the application needs them.", impact: "material", evidence: [rcEv], assumption: "Three roles: owners manage everything and settings; editors create and update records; viewers read.", affects: "roles" });

  // ---- Purpose (an interpretation, never an observation) ------------------------------------------------------------
  const main = [...entities].sort((a, b2) => b2.fields.filter((f) => f.calc).length - a.fields.filter((f) => f.calc).length || b2.rowCount - a.rowCount)[0];
  const wf = workflows.find((w) => w.entity === main?.name);
  const purpose = main
    ? `Tracks ${main.label.toLowerCase()}${wf ? ` from ${wf.states[0]} to ${wf.states[wf.states.length - 1]}` : ""}${entities.filter((e) => e !== main && main.fields.some((f) => f.reference?.entity === e.name)).map((e) => ` for ${e.label.toLowerCase()}`).join(" and")}${main.fields.some((f) => f.calc) ? `, calculating ${main.fields.filter((f) => f.calc).map((f) => f.label.toLowerCase()).join(", ")}` : ""}${reports.length ? `, and summarises them in ${reports.map((r) => r.label).join(", ")}` : ""}.`
    : "Not enough evidence: no records, form or table were found.";
  b.find("INFERRED", "purpose", "What the workbook is for", purpose, main ? [b.ev({ kind: "range", sheet: main.source.sheet, range: main.source.range, detail: `Main table: ${main.label}, ${main.rowCount} rows, ${main.fields.filter((f) => f.calc).length} calculated columns` }), rcEv] : [rcEv], { rule: "purpose", confidence: "medium", basis: "the table with the most calculations, its status list, its references and the summary" });

  // ---- Proposals ----------------------------------------------------------------------------------------------------------
  for (const ent of entities) {
    for (const f of ent.fields) {
      if (f.enum) b.find("PROPOSED", "improvement", `Only allow listed ${f.label} values`, `The application accepts only ${f.enum.join(", ")} for ${ent.label} ${f.label}${f.source.fill === "signoff" ? "" : " (the workbook offers the list but does not stop other values)"}.`, findEv(b, `${f.label} is chosen from a list`), { rule: "enforce-list", confidence: "high", basis: "list validation", proposal: { key: `enum:${ent.name}.${f.name}`, defaultAccepted: true, changes: `${f.label} values outside the list are refused`, preserves: "every listed value", kind: "automation", today: `The workbook offers a list for ${f.label} but accepts anything typed.`, proposed: "Only listed values are accepted.", eliminates: "misspelt and unexpected values that break totals and filters", daily: "People pick from the list; anything else is refused, with the list shown.", assumptions: "The list is complete." } });
      if (f.overrides?.length) b.find("PROPOSED", "improvement", `Make ${f.label} overrides explicit`, `Instead of typing over the formula, a person records an override for ${f.label} with a reason; the rule still applies everywhere else, and the override is visible and audited.`, findEv(b, `${f.label} overridden by hand`), { rule: "explicit-override", confidence: "high", basis: "typed values in a calculated column", proposal: { key: `override:${ent.name}.${f.name}`, defaultAccepted: true, changes: `${f.label} can be overridden only through a recorded override with a reason`, preserves: `the typed value ${f.overrides.join(", ")} as a recorded override`, kind: "usability", today: "People type over the formula; nothing records that it was overridden, or why.", proposed: "An override is recorded with a reason; the rule still applies everywhere else.", eliminates: "silent overrides nobody can explain later", daily: "Setting a value by hand asks for a reason.", assumptions: "An override is a legitimate exception, not a mistake." } });
      if (f.reference) b.find("PROPOSED", "improvement", `Check ${ent.label} ${f.label} exists`, `A new or edited ${singular(ent.label).toLowerCase()} must name an existing ${f.reference.entity}. Existing records that do not are imported and flagged.`, findEv(b, `${ent.label}.${f.label} matches`), { rule: "reference-integrity", confidence: "high", basis: "relationship", proposal: { key: `ref:${ent.name}.${f.name}`, defaultAccepted: true, changes: `unknown ${f.label} values are refused for new records`, preserves: "existing records, flagged", kind: "automation", today: `A ${singular(ent.label).toLowerCase()} can name a ${f.label} that does not exist; lookups that depend on it fail quietly.`, proposed: "New and edited records must name an existing one.", eliminates: "orphan references found later", daily: "An unknown value is refused when it is typed.", assumptions: "Every valid value is in the referenced list." } });
    }
    if (ent.idField) b.find("PROPOSED", "improvement", `Keep ${ent.label} ${ent.fields.find((f) => f.name === ent.idField)!.label} unique`, `The application refuses a second ${singular(ent.label).toLowerCase()} with the same ${ent.fields.find((f) => f.name === ent.idField)!.label}.`, findEv(b, `identifies each ${singular(ent.label).toLowerCase()}`), { rule: "unique-id", confidence: "high", basis: "identifier", proposal: { key: `unique:${ent.name}`, defaultAccepted: true, changes: "duplicates are refused", preserves: "existing records (duplicates resolved at migration)", kind: "automation", today: "The workbook does not stop the same identifier being used twice.", proposed: "A second record with the same identifier is refused.", eliminates: "duplicates counted twice in totals", daily: "Saving a duplicate says it already exists.", assumptions: "The identifier is meant to be unique." } });
  }
  for (const w of workflows) {
    const ent = entities.find((e) => e.name === w.entity)!;
    b.find("PROPOSED", "improvement", `Guide ${ent.label.toLowerCase()} through ${w.states.join(" → ")}`, `${cap(article(singular(ent.label).toLowerCase()))} moves one step forward at a time (${w.states.join(" → ")})${w.stamps.length ? `, and ${w.stamps.map((s) => `${ent.fields.find((f) => f.name === s.field)!.label} is recorded when it reaches ${s.state}`).join("; ")}` : ""}. Owners can still set any status.`, findEv(b, "lifecycle"), { rule: "workflow-transitions", confidence: "medium", basis: "inferred lifecycle", proposal: { key: `workflow:${w.entity}`, defaultAccepted: true, changes: "statuses advance by explicit steps; dates are stamped automatically", preserves: "every existing status and date", kind: "automation", today: "The status is typed; it can skip a step or go backwards, and dates are typed by hand.", proposed: "The status moves one step at a time with a button; dates that belong to a status are filled in when it is reached.", eliminates: "typing statuses and dates", daily: "A button for the next step instead of a typed status.", assumptions: "The statuses are in the order the business uses them." } });
  }
  // Approval workflows: who approves, returning work, completeness before submitting, and locking approved work.
  for (const w of workflows) {
    const ent = entities.find((e) => e.name === w.entity)!;
    const ai = w.states.findIndex((st) => /approv/i.test(st));
    if (ai < 1) continue;
    const doc = singular(ent.label).toLowerCase();
    const first = w.states[0], before = w.states[ai - 1], approved = w.states[ai];
    const signoff = ent.fields.find((f) => f.source.fill === "signoff")?.source.signoff ?? [];
    const approverLabel = signoff.find((x) => x.state === approved)?.label;
    const ev = findEv(b, "lifecycle");
    b.find("PROPOSED", "improvement", `Only an approver approves ${ent.label.toLowerCase()}`, `Moving ${article(doc)} to ${approved} needs the Approver role (or Owner). The person who fills it in cannot approve it.`, ev, { rule: "approval-step", confidence: approverLabel ? "high" : "medium", basis: approverLabel ? `the form has its own approval line ("${approverLabel}")` : `the status ${approved}`, proposal: { key: `approver:${w.entity}`, defaultAccepted: true, kind: "automation", changes: `${approved} can be set only by an approver`, preserves: `the ${w.states.join(" → ")} lifecycle and every recorded status`, today: approverLabel ? `A separate line ("${approverLabel}") asks someone else to approve, but nothing stops anyone writing in it.` : `Anyone can type ${approved}.`, proposed: `Only people given the Approver role (and owners) see "Approve"; everyone else sees that it is waiting for approval.`, eliminates: "checking by hand who approved what", daily: "Approvers see what is waiting for them; others cannot approve by mistake.", assumptions: "The business decides who holds the Approver role; nobody is assigned by Spreadsheet Intelligence." } });
    b.find("PROPOSED", "improvement", `Return ${ent.label.toLowerCase()} for correction`, `An approver can send ${article(doc)} that is ${before} back to ${first}, so it can be corrected and submitted again.`, ev, { rule: "return-for-correction", confidence: "medium", basis: "a reviewed document can be wrong", proposal: { key: `return:${w.entity}`, defaultAccepted: true, kind: "usability", changes: `"Return for correction" moves ${article(doc)} from ${before} back to ${first}`, preserves: `approval still requires ${before} first; nothing is deleted`, today: `A wrong ${doc} is handed back informally, and the sheet is edited again.`, proposed: `The approver presses "Return for correction"; the ${doc} is editable again and the history shows the return.`, eliminates: "a dead end when a submitted document has a mistake", daily: `A returned ${doc} shows up again as ${first}.`, assumptions: "Corrections go back to the person who filled it in." } });
    const lineEnts = entities.filter((x) => x.partOf?.entity === ent.name);
    const must = ent.fields.filter((f) => f.source.cell && !f.calc && f.source.fill !== "signoff" && !/note|comment|remark|signature/i.test(f.label));
    if (ent.form && (must.length || lineEnts.length)) b.find("PROPOSED", "improvement", `Check ${ent.label.toLowerCase()} are complete before ${before.toLowerCase()}`, `${cap(article(doc))} can move to ${before} only when ${[...must.map((f) => f.label), ...lineEnts.map((l) => `at least one ${singular(l.label).toLowerCase()}`)].join(", ")} ${must.length + lineEnts.length === 1 ? "is" : "are"} filled in; until then the button says what is missing.`, ev, { rule: "complete-before-step", confidence: "medium", basis: "the form's labelled fields and lines", proposal: { key: `complete:${w.entity}`, defaultAccepted: true, kind: "usability", changes: `${article(doc)} without ${[...must.map((f) => f.label), ...lineEnts.map((l) => singular(l.label).toLowerCase())].join(" or ")} cannot be ${before.toLowerCase()}`, preserves: "every field and line the form has; nothing becomes required to save a draft", today: "Missing details are found by the reviewer, after submission.", proposed: "What is missing is shown before submitting.", eliminates: "round trips between the person submitting and the reviewer", daily: `The ${before === "Submitted" ? "Submit" : before} button stays disabled until the form is complete, and says why.`, assumptions: "A form with these left blank is not ready for review." } });
    b.find("PROPOSED", "improvement", `Lock ${ent.label.toLowerCase()} once ${before.toLowerCase()}`, `Once ${article(doc)} is ${before} or ${approved}, it and its lines can no longer be edited; it has to be returned for correction first.`, ev, { rule: "lock-after-step", confidence: "medium", basis: "approval of a document that can still change", proposal: { key: `lock:${w.entity}`, defaultAccepted: false, kind: "material", changes: `${ent.label} at ${w.states.slice(ai - 1).join(" or ")} cannot be edited`, preserves: "every value; changes are still possible after returning it", today: `An approved ${doc} can still be changed afterwards, as the workbook allows (every change is recorded in the history).`, proposed: `Submitted and approved ${ent.label.toLowerCase()} are read-only until returned.`, eliminates: "changes after approval that the approver never saw", daily: "Fixing a submitted document needs the approver to return it first.", assumptions: "Nobody needs to edit a document after submitting it without the approver knowing. This changes who may do what, so it is off unless you turn it on." } });
  }
  for (const rep of reports) b.find("PROPOSED", "improvement", `${rep.label} as a live report`, `${rep.label} is computed from current records whenever it is opened, with the same formulas, instead of being a sheet to keep in step.`, findEv(b, `${rep.label} summarises`), { rule: "live-report", confidence: "high", basis: "report", proposal: { key: `report:${rep.name}`, defaultAccepted: true, changes: "no copy to maintain", preserves: "the same figures", kind: "automation", today: `${rep.label} is a sheet that must be kept in step with the records.`, proposed: "It is computed from current records whenever it is opened.", eliminates: "refreshing or copying the summary", daily: "Open the report; it is current.", assumptions: "None beyond the workbook's own formulas." } });

  // A rule that reads a date-dependent rule depends on the date too.
  const calcs = entities.flatMap((e) => e.fields.filter((f) => f.calc).map((f) => ({ e, f })));
  const dated = new Set(calcs.filter((c) => c.f.calc!.volatile).map((c) => `${c.e.name}.${c.f.name}`));
  for (let more = true; more; ) { more = false; for (const c of calcs) if (!c.f.calc!.volatile && readsToday(c.f.calc!.expr, c.e.name, dated)) { c.f.calc!.volatile = more = true; dated.add(`${c.e.name}.${c.f.name}`); } }

  const findings = b.findings;
  return {
    version: 1,
    inventory: { sha256: inv.source.sha256, name: inv.source.name },
    evidence: [...b.evidence.values()],
    findings,
    unknowns: b.unknowns,
    model: { purpose, entities, parameters, workflows, reports, ...(entities.length ? {} : { insufficient: "No records, form or table were found in the workbook." }) },
    stats: { observed: findings.filter((f) => f.classification === "OBSERVED").length, inferred: findings.filter((f) => f.classification === "INFERRED").length, proposed: findings.filter((f) => f.classification === "PROPOSED").length, unknowns: b.unknowns.length },
  };
}

type Problem = { sheet: string; ref: string; cached: Scalar; computed: Scalar | { err: string } } | { sheet: string; ref: string; cached: Scalar; fn: string };
/**
 * Groups recompute problems (cells that differ from their saved value, and cells SI cannot compute) by cause. A problem
 * cell that reads another problem cell belongs to that cell's group; root cells with the same formula (filled across or
 * down) share a group. Deterministic; bounded by the number of problem cells.
 */
export function differenceGroups(inv: Inventory): { roots: Problem[]; downstream: Problem[] }[] {
  const rc = inv.recompute;
  const formulaOf = new Map(inv.formulas.map((f) => [`${f.sheet}!${f.ref}`, f]));
  const cachedOf = (sheet: string, ref: string) => formulaOf.get(`${sheet}!${ref}`)?.cached ?? null;
  const problems: Problem[] = [...rc.mismatched, ...rc.unsupported.map((u) => ({ sheet: u.sheet, ref: u.ref, fn: u.fn, cached: cachedOf(u.sheet, u.ref) }))];
  if (!problems.length) return [];
  const key = (p: { sheet: string; ref: string }) => `${p.sheet}!${p.ref}`;
  const bounds = (r: string) => {
    const [x, y = x] = r.replace(/\$/g, "").split(":");
    const one = (t: string) => { const m = /^([A-Za-z]{0,3})(\d*)$/.exec(t); return m ? { col: m[1] ? parseCell(`${m[1]}1`).col : null, row: m[2] ? Number(m[2]) : null } : null; };
    const p = one(x), q = one(y);
    if (!p || !q) return null;
    const open = (t: "col" | "row") => p[t] === null || q[t] === null;
    return { c1: Math.min(p.col ?? 1, q.col ?? 1), c2: open("col") ? 1e9 : Math.max(p.col!, q.col!), r1: Math.min(p.row ?? 1, q.row ?? 1), r2: open("row") ? 1e9 : Math.max(p.row!, q.row!) };
  };
  // The formula cells each formula reads, per sheet; a chain may pass through cells that reproduce their saved value
  // (a cell that only copies an error matches it), so problem ancestors are found through any formula cell.
  const formulaCells = new Map<string, Map<number, { k: string; row: number }[]>>(); // sheet → column → cells, by row
  for (const f of inv.formulas) {
    const a = parseCell(f.ref), cols = formulaCells.get(f.sheet) ?? formulaCells.set(f.sheet, new Map()).get(f.sheet)!;
    (cols.get(a.col) ?? cols.set(a.col, []).get(a.col)!).push({ k: `${f.sheet}!${f.ref}`, row: a.row });
  }
  for (const cols of formulaCells.values()) for (const cells of cols.values()) cells.sort((a, b) => a.row - b.row);
  const reads = (k: string): string[] => {
    const f = formulaOf.get(k); if (!f) return [];
    const out: string[] = [];
    for (const ref of f.refs) { const b = bounds(ref.range); if (!b) continue; for (const [col, cells] of formulaCells.get(ref.sheet ?? f.sheet) ?? []) {
      if (col < b.c1 || col > b.c2) continue;
      let lo = 0, hi = cells.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (cells[mid].row < b.r1) lo = mid + 1; else hi = mid; }
      for (; lo < cells.length && cells[lo].row <= b.r2; lo++) if (cells[lo].k !== k) out.push(cells[lo].k);
    } }
    return out;
  };
  const deep = inv.formulas.length <= 20_000;
  // Each problem cell's causes. A cell SI cannot compute is a cause of its own. Another problem cell is a cause of
  // the cells that read it when it differs, or when the workbook saved an error there; a cell SI cannot compute but
  // whose saved value is sound causes nothing downstream (its saved value is used). A difference with no cause
  // upstream is its own cause.
  const errText = (v: Scalar) => isErr(v) || (typeof v === "string" && /^#[A-Z/0!?]+[!?]?$/.test(v));
  const byKey = new Map(problems.map((p) => [key(p), p]));
  const causes = (q: Problem) => !("fn" in q) || errText(q.cached);
  // Roots with the same formula (R1C1) and the same kind of difference are one rule, asked once.
  const ruleOf = (p: Problem) => { const f = formulaOf.get(key(p)); return `${p.sheet}\u0000${f?.r1c1 ?? f?.formula ?? p.ref}\u0000${"fn" in p ? p.fn : typeof p.computed}\u0000${errText(p.cached) ? "error" : typeof p.cached}`; };
  // Rules, not cells, are carried up the chain: a long schedule has thousands of cells above its last row and few rules.
  const isRoot = new Set<string>(), above = new Map<string, Set<string>>(), roots = new Map<string, Set<string>>(), open = new Set<string>();
  /** The rules of the causes a cell reads, directly or through cells that reproduce their saved value. */
  const rulesAbove = (k: string): Set<string> => {
    const m = above.get(k); if (m) return m;
    const out = new Set<string>();
    if (open.has(`a${k}`)) return out;
    open.add(`a${k}`);
    for (const r of reads(k)) {
      const p = byKey.get(r);
      if (p ? causes(p) : deep) for (const x of p ? rootRules(p) : rulesAbove(r)) out.add(x);
    }
    open.delete(`a${k}`);
    above.set(k, out); return out;
  };
  const rootRules = (p: Problem): Set<string> => {
    const k = key(p), m = roots.get(k); if (m) return m;
    let out = new Set<string>();
    if (!("fn" in p) && !open.has(`r${k}`)) { open.add(`r${k}`); out = rulesAbove(k); open.delete(`r${k}`); }
    if (!out.size) { isRoot.add(k); out = new Set([ruleOf(p)]); }
    roots.set(k, out); return out;
  };
  const groups = new Map<string, { roots: Problem[]; downstream: Problem[] }>();
  for (const p of problems) rootRules(p);
  for (const p of problems) if (isRoot.has(key(p))) { const r = ruleOf(p); (groups.get(r) ?? groups.set(r, { roots: [], downstream: [] }).get(r)!).roots.push(p); }
  for (const p of problems) if (!isRoot.has(key(p))) for (const r of rootRules(p)) groups.get(r)?.downstream.push(p);
  const order = (x: Problem, y: Problem) => (x.sheet < y.sheet ? -1 : x.sheet > y.sheet ? 1 : parseCell(x.ref).row - parseCell(y.ref).row || parseCell(x.ref).col - parseCell(y.ref).col);
  return [...groups.values()].map((g) => ({ roots: g.roots.sort(order), downstream: g.downstream.sort(order) })).sort((x, y) => order(x.roots[0], y.roots[0]));
}

function findEv(b: Builder, titlePart: string): string[] {
  const f = b.findings.find((x) => x.title.includes(titlePart));
  return f ? f.evidence : [...b.evidence.keys()].slice(0, 1);
}

// ---- Formula → spec expression -----------------------------------------------------------------------------------------

/** Functions of one value, where a range means the cell of it in the formula's own row (engine/calc.ts oneOf). */
const ONE_VALUE = new Set(["IF", "IFERROR", "IFNA", "ISBLANK", "ISNUMBER", "ISTEXT", "ISERROR", "NOT", "ABS", "INT", "ROUND", "ROUNDUP", "ROUNDDOWN", "MOD", "TEXT", "LEN", "LEFT", "RIGHT", "MID", "UPPER", "LOWER", "TRIM", "YEAR", "MONTH", "DAY", "WEEKDAY", "EDATE", "EOMONTH"]);
/** Functions of where cells are, not of what they hold: an application has no rows and columns to count. */
const OF_PLACES = new Set(["ROW", "COLUMN", "ROWS", "COLUMNS", "OFFSET", "INDIRECT"]);
/** SUBTOTAL's function → the total an application keeps over records; the others are worked out by the function itself. */
const TOTALS: Record<string, string> = { SUM: "sum", COUNT: "countNumbers", COUNTA: "countFilled", AVERAGE: "average", MAX: "max", MIN: "min" };
const none: RegionInv = { id: "", sheet: "", range: "A1:A1", headerRow: 0, firstDataRow: 0, lastDataRow: 0, rowCount: 0, columns: [] };
type Place = { sheet: string; region: RegionInv; row: number; col: number };

function makeTranslator(inv: Inventory, roles: RegionRole[], entities: EntityModel[], params: Map<string, ParameterModel>, names: Names, cells = new Map<string, string>()) {
  const at = new Map<string, CellInv>(inv.sheets.flatMap((s) => s.cells.map((c) => [`${s.name}!${c.ref}`, c] as const)));
  let steps: TraceStep[] = [], home = "", whole = false, countsText = false;
  /** Cells and names being worked out: one that leads back to itself has no result. */
  const open = new Set<string>();
  const within = <T>(key: string, what: string, f: () => T): T => { if (open.has(key)) throw new Error(`${what} depends on itself`); open.add(key); try { return f(); } finally { open.delete(key); } };
  const hiddenSheets = new Set(inv.sheets.filter((s) => s.state !== "visible").map((s) => s.name));
  const step = (x: TraceStep) => { const s = "sheet" in x && hiddenSheets.has(x.sheet) ? { ...x, hidden: true as const } : x; const key = JSON.stringify(s); if (!said.has(key)) { said.add(key); steps.push(s); } };
  const said = new Set<string>();
  const entityRegion = (sheet: string, col: number, rowStart: number, rowEnd: number) => {
    for (const r of roles) {
      if (r.role !== "entity" || r.sheet.name.toLowerCase() !== sheet.toLowerCase()) continue;
      const c = r.region.columns.find((x) => x.col === col);
      if (!c) continue;
      if (rowStart <= r.region.firstDataRow && rowEnd >= r.region.lastDataRow) return { ent: entities.find((e) => e.source.sheet === r.sheet.name && e.source.range === r.region.range)!, col: c, region: r.region };
    }
    return null;
  };
  /** Everything a range holds is a record of the table, or the total would leave something out without saying so. */
  const records = (sheet: string, e: Extract<Expr, { k: "ref" }>, hit: NonNullable<ReturnType<typeof entityRegion>>, nested = false) => {
    const s = inv.sheets.find((x) => x.name === sheet)!, end = e.end ?? e.start;
    for (const c of s.cells) {
      if (c.col < e.start.col || c.col > end.col || c.row < e.start.row || c.row > end.row) continue;
      const inside = c.row >= hit.region.firstDataRow && c.row <= hit.region.lastDataRow, total = !!c.formula && usesSubtotal(c.formula);
      if (inside && nested && total) throw new Error(`${sheet}!${c.ref} is a subtotal among the records, which this total leaves out`);
      if (!inside && !(nested && total) && (typeof c.value === "number" || isErr(c.value) || (countsText && c.value !== null))) throw new Error(`it also reads ${sheet}!${c.ref}, which is not one of the ${hit.ent.label} records`);
    }
    step({ kind: "records", label: hit.ent.label, field: hit.col.header, sheet, range: `${hit.col.letter}${hit.region.firstDataRow}:${hit.col.letter}${hit.region.lastDataRow}` });
  };
  /** SUBTOTAL and AGGREGATE over columns of records. */
  const subtotal = (name: "SUBTOTAL" | "AGGREGATE", args: Expr[], ctx: Place): SpecExpr => {
    const code = args[0]?.k === "num" ? args[0].v : NaN, option = name === "AGGREGATE" ? (args[1]?.k === "num" ? args[1].v : NaN) : 0;
    const how = Number.isNaN(code) || Number.isNaN(option) ? null : subtotalOf(name, code, option);
    if (!how) throw new Error(`${name} is told which total to work out by something other than one of its numbers`);
    const ranked = name === "AGGREGATE" && code >= 14, given = name === "SUBTOTAL" ? args.slice(1) : ranked ? args.slice(2, 3) : args.slice(2);
    const columns = given.map((a): SpecExpr => {
      const { ref: e, sheet, from } = rangeOf(a, ctx);
      const end = e.end ?? e.start, s = inv.sheets.find((x) => x.name === sheet), hit = e.start.col === end.col ? entityRegion(sheet, e.start.col, e.start.row, end.row) : null;
      if (!s || !hit) throw new Error(`${from ?? `${sheet}!${refText(e)}`} is not a column of a recognised table`);
      // An application has every record in view. A total that leaves rows out because of how the sheet is shown now would
      // come out differently there, and nothing says which of the two people rely on.
      const unseen = (s.hiddenRows ?? []).filter((h) => h.row >= e.start.row && h.row <= end.row && (at.get(`${sheet}!${numToCol(e.start.col)}${h.row}`)?.value ?? "") !== "");
      const left = unseen.filter((h) => h.why === "filtered" || h.why === "unclear" || how.skipsHidden);
      if (left.length) throw new Error(`${name}(${code},…) leaves out rows of ${sheet} that are ${left.some((h) => h.why === "filtered") ? "filtered out" : "hidden"} (${left.slice(0, 6).map((h) => h.row).join(", ")}${left.length > 6 ? ", …" : ""}), and the application shows every record`);
      countsText = how.fn === "COUNTA";
      try { records(sheet, e, hit, how.skipsSubtotals); } finally { countsText = false; }
      return { k: "column", entity: hit.ent.name, field: hit.col.field };
    });
    step({ kind: "meaning", text: `${name}(${code}${name === "AGGREGATE" ? `,${option}` : ""},…) is ${how.fn}${how.skipsSubtotals ? ", leaving out other subtotals" : ""}${how.skipsErrors ? " and errors" : ""}. In the workbook it follows the filter${how.skipsHidden ? " and leaves out rows hidden by hand" : ""}; the application always counts them all.` });
    filtered.add(`${home}!${numToCol(ctx.col)}${ctx.row}`);
    const one = (c: SpecExpr): SpecExpr => ({ k: "agg", fn: TOTALS[how.fn] ?? how.fn, entity: c.entity, field: c.field, where: [], ...(how.skipsErrors ? { skipErrors: true } : {}), ...(ranked ? { arg: tr(args[3], ctx) } : {}) });
    if (columns.length === 1) return one(columns[0]);
    if (!["SUM", "COUNT", "COUNTA"].includes(how.fn)) throw new Error(`${name}(${code},…) over several ranges at once is not translated`);
    return { k: "fn", name: "SUM", args: columns.map(one) };
  };
  /** The range an argument is, through the names that stand for it. */
  const rangeOf = (e: Expr, ctx: Place): { ref: Extract<Expr, { k: "ref" }>; sheet: string; from?: string } => {
    if (e.k === "ref") return { ref: e, sheet: inv.sheets.find((s) => s.name.toLowerCase() === (e.sheet ?? ctx.sheet).toLowerCase())?.name ?? (e.sheet ?? ctx.sheet) };
    if (e.k === "name") { const { expr, key } = defined(e, ctx); return { ...within(key, `the name ${e.name}`, () => rangeOf(expr, ctx)), from: `the name ${e.name}` }; }
    throw new Error("it totals a range that is itself worked out, which is not translated");
  };
  /** What a name stands for in this cell. Throws, naming the definition, when that cannot be known. */
  const defined = (e: Extract<Expr, { k: "name" }>, ctx: Place) => {
    const d = names.find(e.name, ctx.sheet, e.sheet);
    if (!d) throw new Error(`the name ${e.name} is not defined in the workbook`);
    const expr = names.expr(d, { sheet: ctx.sheet, row: ctx.row, col: ctx.col });
    if (d.problem) throw new Error(d.problem);
    walk(expr, (x) => { if (x.k === "err") throw new Error(`the name ${d.name}, which holds ${x.v}`); });
    step({ kind: "name", name: d.name, ...(d.scope ? { scope: d.scope } : {}), definition: d.ref });
    return { d, expr, key: `name ${d.scope ?? ""}!${d.name}` };
  };
  /** One value where one is meant: a whole column stands for its cell in this row, as Excel reads it. */
  const single = (e: Expr, ctx: Place): SpecExpr => {
    const x = tr(e, ctx);
    if (x.k !== "column" && x.k !== "table") return x;
    const own = roles.find((q) => q.region === ctx.region && q.role === "entity");
    const ent = own && entities.find((q) => q.source.sheet === own.sheet.name && q.source.range === own.region.range);
    if (x.k === "column" && !whole && ent?.name === x.entity) return { k: "field", field: x.field };
    throw new Error("it reads a whole range where one value is meant");
  };
  const tr = (e: Expr, ctx: Place): SpecExpr => {
    switch (e.k) {
      case "num": case "str": case "bool": case "err": case "missing": return e;
      case "array": throw new Error("It uses a list of constants, which SI does not translate yet");
      case "range": throw new Error("It reads a range whose ends are worked out");
      case "pct": return { k: "pct", e: single(e.e, ctx) };
      case "un": return { k: "un", op: e.op, e: single(e.e, ctx) };
      case "bin": return { k: "bin", op: e.op, l: single(e.l, ctx), r: single(e.r, ctx) };
      case "name": {
        const { d, expr, key } = defined(e, ctx);
        const x = within(key, `the name ${d.name}`, () => tr(expr, ctx));
        // Inside a definition a range stays a range; there is no one cell of it to mean.
        return x;
      }
      case "ref": {
        const sheet = inv.sheets.find((s) => s.name.toLowerCase() === (e.sheet ?? ctx.sheet).toLowerCase())?.name ?? (e.sheet ?? ctx.sheet);
        // A range anchored at one end only ($B$2:B2) changes with each row of a column: a running total, not a value
        // of the row (it reads as one cell only at the first row).
        if (e.end && e.start.rowAbs !== e.end.rowAbs && ctx.region.columns.length && roleOf(ctx.region) !== "report") throw new Error(`${sheet}!${refText(e)} grows with each row (a running calculation)`);
        if (!e.end || (e.end.row === e.start.row && e.end.col === e.start.col)) {
          const p = params.get(`${sheet}!${numToCol(e.start.col)}${e.start.row}`);
          if (p) { step({ kind: "setting", label: p.label, sheet, ref: p.source.ref, saved: p.value }); return { k: "param", name: p.name }; }
          const own = cells.get(`${sheet}!${numToCol(e.start.col)}${e.start.row}`);
          if (own && sheet !== home) throw new Error(`${sheet}!${refText(e)} belongs to one filled-in form, and nothing says which`);
          if (own) return { k: "field", field: own }; // another field of the same form
          if (sheet === ctx.sheet && e.start.row === ctx.row) {
            const c = ctx.region.columns.find((x) => x.col === e.start.col);
            if (c) return roleOf(ctx.region) === "report" ? reportCell(c, ctx) : { k: "field", field: c.field };
          }
          // A cell of a report: substitute that cell's own expression.
          const rr = roles.find((r) => r.role === "report" && r.sheet.name === sheet && e.start.row >= r.region.firstDataRow && e.start.row <= r.region.lastDataRow);
          if (rr) {
            const cell = rr.sheet.cells.find((c) => c.row === e.start.row && c.col === e.start.col);
            if (cell?.formula) return cellOf(cell, { sheet, region: rr.region, row: cell.row, col: cell.col });
          }
          // Any other cell with a formula, such as a table's total or a result kept on another sheet: what it works out.
          const cell = at.get(`${sheet}!${numToCol(e.start.col)}${e.start.row}`);
          if (cell?.formula && !roles.some((x) => x.role === "entity" && x.sheet.name === sheet && cell.row >= x.region.firstDataRow && cell.row <= x.region.lastDataRow && x.region.columns.some((c) => c.col === cell.col))) return cellOf(cell, { sheet, region: none, row: cell.row, col: cell.col });
          throw new Error(`${sheet}!${refText(e)} is not a column of the same row, a setting or a report cell`);
        }
        // Across one row of the same table (a horizontal grid's row total): that row's own fields, one by one.
        if (sheet === ctx.sheet && e.start.row === ctx.row && e.end.row === ctx.row && roleOf(ctx.region) !== "report") {
          const cols = ctx.region.columns.filter((c) => c.col >= e.start.col && c.col <= e.end!.col);
          if (cols.length === e.end.col - e.start.col + 1) return { k: "rowcells", items: cols.map((c) => ({ k: "field", field: c.field })) };
        }
        // Labelled values of the form, one under the other: each of them, provided every cell of the range is one.
        if (e.start.col === e.end.col && e.end.row - e.start.row < 50) {
          const own = Array.from({ length: e.end.row - e.start.row + 1 }, (_, i) => cells.get(`${sheet}!${numToCol(e.start.col)}${e.start.row + i}`));
          if (own.every((f) => f !== undefined)) return { k: "rowcells", items: own.map((f) => ({ k: "field", field: f! })) };
        }
        const hit = entityRegion(sheet, e.start.col, e.start.row, e.end.row);
        if (hit) records(sheet, e, hit);
        if (hit && e.start.col === e.end.col) return { k: "column", entity: hit.ent.name, field: hit.col.field };
        if (hit) return { k: "table", entity: hit.ent.name, fields: hit.region.columns.filter((c) => c.col >= e.start.col && c.col <= e.end!.col).map((c) => c.field) };
        throw new Error(`${sheet}!${refText(e)} is not a column of a recognised table`);
      }
      case "fn": {
        const name = e.name;
        const isZero = (x: Expr | undefined) => x?.k === "num" && x.v === 0;
        if (name === "SUBTOTAL" || name === "AGGREGATE") return subtotal(name, e.args, ctx);
        if (OF_PLACES.has(name)) throw new Error(`${name} works with where cells are on the sheet, which an application does not have`);
        if (ONE_VALUE.has(name)) return { k: "fn", name, args: e.args.map((a) => single(a, ctx)) };
        // INDEX(result column, MATCH(key, key column, 0)): an exact lookup, written the long way.
        if (name === "INDEX" && e.args.length === 2 && e.args[1].k === "fn" && e.args[1].name === "MATCH" && e.args[1].args.length === 3 && isZero(e.args[1].args[2])) {
          const result = tr(e.args[0], ctx), keys = tr(e.args[1].args[1], ctx), key = tr(e.args[1].args[0], ctx);
          if (result.k !== "column" || keys.k !== "column" || result.entity !== keys.entity) throw new Error("INDEX/MATCH does not look up within one table");
          return { k: "lookup", entity: result.entity, keyField: keys.field, field: result.field, key };
        }
        countsText = name === "COUNTA";
        const args = e.args.flatMap((a) => { const x = tr(a, ctx); return x.k === "rowcells" ? x.items as SpecExpr[] : [x]; });
        if (name === "VLOOKUP" && args[1]?.k === "table") {
          const t = args[1];
          const n = args[2]?.k === "num" ? args[2].v : NaN;
          const exact = args.length > 3 && ((args[3].k === "bool" && args[3].v === false) || (args[3].k === "num" && args[3].v === 0) || (args[3].k === "fn" && args[3].name === "FALSE"));
          if (!exact) throw new Error("Approximate VLOOKUP is not translated");
          if (!(n >= 1 && n <= t.fields.length)) throw new Error("VLOOKUP column outside its table");
          return { k: "lookup", entity: t.entity, keyField: t.fields[0], field: t.fields[n - 1], key: args[0] };
        }
        // XLOOKUP(key, key column, result column, [if not found]): exact match only (the default match mode).
        if (name === "XLOOKUP" && args.length >= 3 && args.length <= 5) {
          const [key, keys, result, notFound, mode] = args;
          if (keys.k !== "column" || result.k !== "column" || keys.entity !== result.entity) throw new Error("XLOOKUP does not look up within one table");
          if (mode && !(mode.k === "num" && mode.v === 0)) throw new Error("Only exact-match XLOOKUP is translated");
          const lookup: SpecExpr = { k: "lookup", entity: result.entity, keyField: keys.field, field: result.field, key };
          return notFound && notFound.k !== "missing" ? { k: "fn", name: "IFNA", args: [lookup, notFound] } : lookup;
        }
        const crit = (pairs: SpecExpr[]) => {
          const where = [];
          for (let i = 0; i + 1 < pairs.length; i += 2) {
            if (pairs[i].k !== "column") throw new Error("Criteria range is not a table column");
            where.push({ field: pairs[i].field, entity: pairs[i].entity, test: pairs[i + 1] });
          }
          return where;
        };
        if (name === "SUMIF" || name === "COUNTIF" || name === "AVERAGEIF") {
          const range = args[0];
          if (range?.k !== "column") throw new Error(`${name} range is not a table column`);
          const sum = name === "COUNTIF" ? undefined : args[2] ?? range;
          if (sum && sum.k !== "column") throw new Error(`${name} sum range is not a table column`);
          return { k: "agg", fn: name === "SUMIF" ? "sum" : name === "COUNTIF" ? "count" : "average", entity: range.entity, ...(sum ? { field: sum.field } : {}), where: crit([range, args[1]]) };
        }
        if (name === "SUMIFS" || name === "AVERAGEIFS" || name === "MAXIFS" || name === "MINIFS") {
          if (args[0]?.k !== "column") throw new Error(`${name} range is not a table column`);
          return { k: "agg", fn: { SUMIFS: "sum", AVERAGEIFS: "average", MAXIFS: "max", MINIFS: "min" }[name], entity: args[0].entity, field: args[0].field, where: crit(args.slice(1)) };
        }
        if (name === "COUNTIFS") {
          if (args[0]?.k !== "column") throw new Error("COUNTIFS range is not a table column");
          return { k: "agg", fn: "count", entity: args[0].entity, where: crit(args) };
        }
        if ((name === "SUM" || name === "COUNT" || name === "COUNTA" || name === "AVERAGE" || name === "MAX" || name === "MIN") && args.length === 1 && args[0].k === "column") {
          return { k: "agg", fn: { SUM: "sum", COUNT: "countNumbers", COUNTA: "countFilled", AVERAGE: "average", MAX: "max", MIN: "min" }[name], entity: args[0].entity, field: args[0].field, where: [] };
        }
        // SUM over several tables, or a table and single values ("lines + shipping"): the sum of each one's sum.
        if (name === "SUM" && args.length > 1 && args.some((a) => a.k === "column") && args.every((a) => ["column", "field", "param", "num"].includes(a.k))) {
          return { k: "fn", name, args: args.map((a) => (a.k === "column" ? { k: "agg", fn: "sum", entity: a.entity, field: a.field, where: [] } : a)) };
        }
        if (args.some((a) => a.k === "table" || a.k === "column")) throw new Error(`${name} over a range is not translated`);
        // The generated application computes with the same evaluator; a function it lacks would be a rule it cannot run.
        if (!SUPPORTED_FUNCTIONS.has(name) && !["IF", "IFS", "IFERROR", "IFNA"].includes(name)) throw new Error(`${name} is not a function the application can compute`);
        return { k: "fn", name, args };
      }
    }
  };
  const roleOf = (r: RegionInv) => roles.find((x) => x.region === r)?.role;
  // Results that build on results that build on results: written out as one calculation, each doubles what it rests on.
  const FOLLOWED = 500, failed = new Map<string, Error>();
  let followed = 0;
  const cellOf = (cell: CellInv, ctx: Place): SpecExpr => {
    const known = failed.get(`${home}|${ctx.region.range}|${ctx.sheet}!${cell.ref}`);
    if (known) throw known;
    if (++followed > FOLLOWED) throw new Error(`it rests on more than ${FOLLOWED} other results, too many to follow as one calculation`);
    step({ kind: "cell", sheet: ctx.sheet, ref: cell.ref, formula: cell.asWritten ?? cell.formula!, saved: cell.value });
    return within(`${ctx.sheet}!${cell.ref}`, `${ctx.sheet}!${cell.ref}`, () => tr(parseFormula(cell.formula!), ctx));
  };
  const reportCell = (c: ColumnProfile, ctx: { sheet: string; row: number }): SpecExpr => {
    const s = inv.sheets.find((x) => x.name === ctx.sheet)!;
    const cell = s.cells.find((x) => x.row === ctx.row && x.col === c.col);
    if (cell?.formula) return cellOf(cell, { sheet: ctx.sheet, row: cell.row, col: cell.col, region: roles.find((r) => r.sheet.name === ctx.sheet && r.region.columns.includes(c))!.region });
    return typeof cell?.value === "number" ? { k: "num", v: cell.value } : { k: "str", v: String(cell?.value ?? "") };
  };
  /** Results that follow the workbook's filter and hidden rows, by the cell that shows them. */
  const filtered = new Set<string>();
  /** What a cell's formula means for the application, and how it was worked out. Throws when it cannot be translated. */
  const translate = (formula: string, ref: string, ctx: { sheet: string; region: RegionInv }): { expr: SpecExpr; trace: Trace } => {
    const cell = at.get(`${ctx.sheet}!${ref}`);
    steps = []; home = ctx.sheet; whole = !!cell?.whole; said.clear(); followed = 0; open.clear(); open.add(`${ctx.sheet}!${ref}`);
    let expr: SpecExpr;
    // What cannot be translated here cannot be where another result reads it.
    try { expr = single(parseFormula(formula), { ...ctx, ...parseCell(ref) }); } catch (e) { if (cell?.formula === formula) failed.set(`${home}|${ctx.region.range}|${ctx.sheet}!${ref}`, e as Error); throw e; }
    if (JSON.stringify(expr).includes('"rowcells"')) throw new Error("A range across a row is used outside a function");
    return { expr, trace: { sheet: ctx.sheet, ref, formula: cell?.asWritten ?? formula, steps, saved: cell?.value ?? null } };
  };
  return { translate, filtered };
}

// ---- Calculations that depend on the order of records --------------------------------------------------------------
// The specification computes each record from its own fields, settings, lookups and totals over a table. It has no
// representation for a result carried from one record to the next, so a formula that does that cannot be translated,
// and keeping its saved values in its place would give an application that silently stops calculating it. Such a
// formula is a blocking question, never an assumption.

const ORDER_FNS = new Set(["SORT", "SORTBY", "SORTN", "RANK", "RANK.EQ", "RANK.AVG", "PERCENTRANK"]);

/** Why a formula depends on the order of records, or null. */
export function orderedDependency(e: Expr, sheet: string, row: number, region: RegionInv | null, sortedSpill: Map<string, { ref: string; row: number }>): string | null {
  const reasons: string[] = [];
  const cols = region?.columns.map((c) => c.col) ?? [];
  const inTable = (col: number) => cols.length > 0 && col >= Math.min(...cols) && col <= Math.max(...cols);
  const here = (x: { sheet?: string }) => !x.sheet || x.sheet.toLowerCase() === sheet.toLowerCase();
  const rowVarying = (x: Expr): boolean => { let v = false; walk(x, (y) => { if ((y.k === "fn" && (y.name === "ROW" || y.name === "ROWS")) || (y.k === "ref" && (!y.start.rowAbs || (y.end && !y.end.rowAbs)))) v = true; }); return v; };
  walk(e, (x) => {
    if (x.k === "ref") {
      let sorted: { ref: string; row: number } | undefined;
      for (let c = x.start.col; c <= (x.end?.col ?? x.start.col) && !sorted; c++) { const hit = sortedSpill.get(`${(x.sheet ?? sheet).toLowerCase()}\u0000${c}`); if (hit && (x.end?.row ?? x.start.row) >= hit.row) sorted = hit; }
      if (sorted) reasons.push(`it reads ${x.sheet ? `${x.sheet}!` : ""}${refText(x)}, which holds the sorted result of ${sorted.ref}`);
      if (!region || !here(x)) return;
      if (!x.end) {
        if (!x.start.rowAbs && x.start.row !== row && inTable(x.start.col) && x.start.row >= region.headerRow && x.start.row <= region.lastDataRow) {
          reasons.push(`it reads ${refText(x)}, ${x.start.row < row ? `${row - x.start.row} row(s) above` : `${x.start.row - row} row(s) below`} in the same table`);
        }
      } else if (x.start.rowAbs !== x.end.rowAbs && inTable(x.start.col)) {
        reasons.push(`the range ${refText(x)} grows or shrinks with each row (a running total)`);
      }
    }
    if (x.k === "range") reasons.push("it reads a range whose ends are worked out, which grows or shrinks with the rows around it (a running total)");
    if (x.k === "fn" && ORDER_FNS.has(x.name)) reasons.push(`it uses ${x.name}, which orders records by their values`);
    if (x.k === "fn" && (x.name === "LARGE" || x.name === "SMALL") && x.args[1] && rowVarying(x.args[1])) reasons.push(`it takes the n-th ${x.name === "LARGE" ? "largest" : "smallest"} value with n changing from row to row (a sorted list)`);
  });
  return reasons.length ? [...new Set(reasons)].join("; ") : null;
}

/** The rows and columns a reference spans; whole columns (M:M) and rows (3:3) included. */
function spanOf(range: string): { r1: number; r2: number; c1: number; c2: number } | null {
  const [x, y = x] = range.replace(/\$/g, "").split(":");
  const one = (t: string) => { const m = /^([A-Za-z]{0,3})(\d*)$/.exec(t); return m && (m[1] || m[2]) ? { col: m[1] ? parseCell(`${m[1]}1`).col : null, row: m[2] ? Number(m[2]) : null } : null; };
  const p = one(x), q = one(y);
  if (!p || !q) return null;
  return { r1: Math.min(p.row ?? 1, q.row ?? 1), r2: p.row === null || q.row === null ? 1e9 : Math.max(p.row, q.row), c1: Math.min(p.col ?? 1, q.col ?? 1), c2: p.col === null || q.col === null ? 1e9 : Math.max(p.col, q.col) };
}

/**
 * What a set of cells depends on that is worked out in order: the order-dependent formulas among their precedents
 * (following references across sheets), summarised per sheet and column. Null when there are none.
 */
export function orderedTrace(inv: Inventory, start: string[], sortedSpill: Map<string, { ref: string; row: number }>): string | null {
  const formulaOf = new Map(inv.formulas.map((f) => [`${f.sheet}!${f.ref}`, f]));
  const bySheet = new Map<string, { k: string; row: number; col: number }[]>();
  for (const f of inv.formulas) { const a = parseCell(f.ref); (bySheet.get(f.sheet) ?? bySheet.set(f.sheet, []).get(f.sheet)!).push({ k: `${f.sheet}!${f.ref}`, row: a.row, col: a.col }); }
  const seen = new Set<string>(start), queue = [...start];
  const found = new Map<string, { sheet: string; cols: Set<string>; refs: string[] }>();
  while (queue.length && seen.size < 20_000) {
    const k = queue.shift()!;
    const f = formulaOf.get(k); if (!f) continue;
    const a = parseCell(f.ref);
    let expr: Expr | null = null; try { expr = parseFormula(f.formula); } catch { /* unparsed: nothing to follow */ }
    if (expr) {
      const column: RegionInv = { id: "", sheet: f.sheet, range: "", headerRow: 1, firstDataRow: 1, lastDataRow: 1_000_000, rowCount: 0, columns: [{ col: a.col } as ColumnProfile] };
      const reason = orderedDependency(expr, f.sheet, a.row, column, sortedSpill);
      // Row-to-row and running patterns are order-dependent only when the formula is filled down: a one-off cell
      // that reads the cells above it (a dashboard's B7 = (B5-B6)/B5) is an ordinary formula, not a chain.
      const filled = !!f.r1c1 && [a.row - 1, a.row + 1].some((r) => formulaOf.get(`${f.sheet}!${numToCol(a.col)}${r}`)?.r1c1 === f.r1c1);
      const chain = /row\(s\) (above|below)|running/.test(reason ?? "");
      if (reason && (!chain || filled)) {
        const kind = /SORT|RANK/.test(reason) ? "sorting" : /n-th/.test(reason) ? "an n-th largest or smallest list" : /row\(s\) (above|below)/.test(reason) ? "values carried from row to row" : /running/.test(reason) ? "a running calculation" : "a sorted range";
        const key = `${f.sheet}\u0000${kind}`;
        const g = found.get(key) ?? found.set(key, { sheet: f.sheet, cols: new Set(), refs: [] }).get(key)!;
        g.cols.add(numToCol(a.col)); if (g.refs.length < 3) g.refs.push(f.ref);
      }
    }
    for (const r of f.refs) {
      const rg = spanOf(r.range); if (!rg) continue;
      for (const c of bySheet.get(r.sheet) ?? []) if (c.row >= rg.r1 && c.row <= rg.r2 && c.col >= rg.c1 && c.col <= rg.c2 && !seen.has(c.k)) { seen.add(c.k); queue.push(c.k); }
    }
  }
  if (!found.size) return null;
  return [...found].map(([key, g]) => `${key.split("\u0000")[1]} in ${g.sheet} (column${g.cols.size > 1 ? "s" : ""} ${[...g.cols].slice(0, 10).join(", ")}${g.cols.size > 10 ? ", …" : ""})`).join("; ");
}

export const ORDERED_HOLD = "Hold the application until this calculation is reproduced";
function orderedUnknown(affects: string, label: string, formula: string, reason: string, evidence: string) {
  return {
    key: `ordered:${affects}`,
    question: `${label} (=${formula}) is worked out in order across records: ${reason}. SI cannot yet reproduce a calculation that carries results from one record to the next, so the application would not calculate ${label}. Keep the workbook's values as they are (nothing recalculates them), or hold the application until this calculation can be reproduced?`,
    why: "The application would otherwise show stored numbers where the workbook calculates, and nothing would tell the people using it that they no longer follow from the inputs.",
    impact: "critical" as const,
    evidence: [evidence],
    options: ["Keep the values as they are; they are not recalculated", ORDERED_HOLD],
    holds: [ORDERED_HOLD],
    affects,
  };
}

// ---- Helpers -----------------------------------------------------------------------------------------------------------

let gridCache: { inv: Inventory; grid: Grid } | null = null;
const gridFor = (inv: Inventory) => (gridCache?.inv === inv ? gridCache : (gridCache = { inv, grid: new Grid(inv.sheets) })).grid;

function columnValues(sheet: SheetInv, region: RegionInv, col: number): Scalar[] {
  const out: Scalar[] = [];
  for (let r = region.firstDataRow; r <= region.lastDataRow; r++) out.push(sheet.cells.find((c) => c.row === r && c.col === col)?.value ?? null);
  return out;
}
function inRegion(r: RegionInv, ref: string) { const a = parseCell(ref); const g = parseRange(r.range); return a.row >= g.start.row && a.row <= g.end.row && a.col >= g.start.col && a.col <= g.end.col; }
function topFn(e: Expr): string { return e.k === "fn" ? e.name : ""; }
function topFnSafe(f?: string) { try { return f ? topFn(parseFormula(f)) : ""; } catch { return ""; } }
function fieldType(c: ColumnProfile): FieldModel["type"] {
  if (c.counts.date > 0 && c.counts.date >= c.counts.number) return "date";
  if (c.counts.boolean > 0 && c.counts.boolean >= c.counts.number + c.counts.string) return "boolean";
  if (c.counts.number + c.counts.date >= Math.max(1, c.counts.string)) {
    if (c.format === "currency") return "currency";
    if (c.format === "percent") return "percent";
    return "number";
  }
  if (c.numericText.length && c.counts.number) return "number";
  return "string";
}
function profileText(c: ColumnProfile) {
  const k = Object.entries(c.counts).filter(([, n]) => n).map(([t, n]) => `${n} ${t}`).join(", ");
  return `"${c.header}" (${c.letter}): ${k}; ${c.distinct} distinct; format ${c.format}`;
}
function describeOperator(op?: string, f1?: string, f2?: string) {
  const m: Record<string, string> = { greaterThan: "greater than", lessThan: "less than", greaterThanOrEqual: "at least", lessThanOrEqual: "at most", equal: "equal to", notEqual: "other than", between: "between", notBetween: "outside" };
  return op ? `${m[op] ?? op} ${f1 ?? ""}${f2 && (op === "between" || op === "notBetween") ? ` and ${f2}` : ""}` : "";
}
function collectNums(e: SpecExpr, out: number[] = []): number[] {
  if (!e || typeof e !== "object") return out;
  if (e.k === "num") out.push(e.v);
  for (const v of Object.values(e)) {
    if (Array.isArray(v)) v.forEach((x) => typeof x === "object" && collectNums(x, out));
    else if (v && typeof v === "object") collectNums(v as SpecExpr, out);
  }
  return out;
}
const article = (w: string) => `${/^[aeiou]/i.test(w) ? "an" : "a"} ${w}`;
const cap = (w: string) => w[0].toUpperCase() + w.slice(1);
const round2 = (x: number) => Math.round(x * 100) / 100;
export function fmt(v: Scalar): string {
  if (v === null) return "(blank)";
  if (isErr(v)) return v.err;
  if (typeof v === "string") return `"${v}"`;
  return String(typeof v === "number" ? Number(v.toPrecision(12)) : v);
}

/** Plain-language rendering of a spec expression, for people. */
const FN_WORDS: Record<string, string> = { countNumbers: "count of numbers", countFilled: "count of filled-in values", PRODUCT: "product", MEDIAN: "median", STDEV: "standard deviation (of a sample)", STDEVP: "standard deviation", VAR: "variance (of a sample)", VARP: "variance", "STDEV.S": "standard deviation (of a sample)", "STDEV.P": "standard deviation", "VAR.S": "variance (of a sample)", "VAR.P": "variance", "MODE.SNGL": "most frequent value", MODE: "most frequent value" };
export function explain(e: SpecExpr, ent?: EntityModel, all: EntityModel[] = []): string {
  const fnWords = (x: SpecExpr) => `${FN_WORDS[x.fn] ?? x.fn}${x.arg ? ` (${ex(x.arg)})` : ""}${x.skipErrors ? ", leaving out errors," : ""}`;
  const label = (entName: string, field: string) => { const en = all.find((x) => x.name === entName) ?? ent; return en?.fields.find((f) => f.name === field)?.label ?? field; };
  const ex = (x: SpecExpr): string => {
    switch (x.k) {
      case "num": return String(x.v);
      case "str": return JSON.stringify(x.v);
      case "bool": return x.v ? "TRUE" : "FALSE";
      case "missing": return "";
      case "err": return x.v;
      case "field": return label(ent?.name ?? "", x.field);
      case "param": return `setting ${x.name}`;
      case "pct": return `${ex(x.e)}%`;
      case "un": return `${x.op}${ex(x.e)}`;
      case "bin": return `${wrap(x.l)} ${x.op === "&" ? "joined with" : x.op} ${wrap(x.r)}`;
      case "lookup": return `the ${label(x.entity, x.field)} of the ${singular(all.find((a) => a.name === x.entity)?.label ?? x.entity).toLowerCase()} whose ${label(x.entity, x.keyField)} is ${ex(x.key)}`;
      case "agg": {
        const lines = all.find((a) => a.name === x.entity);
        if (lines?.partOf && x.where.length >= 1 && x.where[0].field === lines.partOf.field) {
          const doc = singular(all.find((a) => a.name === lines.partOf!.entity)?.label ?? "document").toLowerCase();
          // A form's own grid reads "lines"; a kind of line added later reads by its own name ("this timesheet's mileage").
          const own = lines.source.sheet ? "lines" : lines.label.toLowerCase();
          const also = x.where.slice(1).map((w: any) => `${label(x.entity, w.field)} is ${ex(w.test)}`).join(" and ");
          return `${x.fn === "count" ? `the number of this ${doc}'s ${own}` : `the ${fnWords(x)} of ${label(x.entity, x.field)} over this ${doc}'s ${own}`}${also ? ` whose ${also}` : ""}`;
        }
        const what = x.fn === "count" ? `the number of ${all.find((a) => a.name === x.entity)?.label.toLowerCase() ?? x.entity}` : `the ${fnWords(x)} of ${label(x.entity, x.field)} over ${all.find((a) => a.name === x.entity)?.label.toLowerCase() ?? x.entity}`;
        return x.where.length ? `${what} where ${x.where.map((w: any) => `${label(x.entity, w.field)} is ${ex(w.test)}`).join(" and ")}` : what;
      }
      case "fn":
        if (x.name === "IF") return `if ${ex(x.args[0])} then ${ex(x.args[1])} else ${x.args[2] ? ex(x.args[2]) : "FALSE"}`;
        if (x.name === "IFERROR") return `${ex(x.args[0])} (or ${ex(x.args[1])} if that fails)`;
        if (x.name === "ROUND") return `${ex(x.args[0])} rounded to ${ex(x.args[1])} decimals`;
        if (x.name === "AND" || x.name === "OR") return x.args.map(ex).join(x.name === "AND" ? " and " : " or ");
        if (x.name === "TODAY") return "today";
        return `${x.name}(${x.args.map(ex).join(", ")})`;
      default: return x.k;
    }
  };
  const wrap = (x: SpecExpr) => (x.k === "bin" ? `(${ex(x)})` : ex(x));
  return ex(e);
}
