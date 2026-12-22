/**
 * Every calculation is accounted for, or nothing is built.
 *
 * A formula on a visible sheet must end up calculated by the application, or an owner must have been asked about losing
 * it. This module checks the finished reconstruction, whatever produced it, and adds a blocking question where that is
 * not so. Three ways a calculation used to slip through:
 *
 *   - a named formula cell ("Net income") read as a setting: a result became a number anyone could type over;
 *   - a formula inside a table's area that the table does not calculate, such as its totals row;
 *   - a column whose formula SI cannot translate: it became a field typed by hand unless someone objected.
 *
 * It also stops when a table's own totals or repeated headings were read as records, and when numbers people typed would
 * not be brought over. Words left behind are not detected: a heading, an instruction and an entry look alike.
 *
 * It only adds questions, or makes one blocking. It never changes the model, and never answers for the owner.
 */
import { unreadTables } from "./inspect.ts";
import type { Evidence, FieldModel, Finding, Reconstruction, Unknown } from "./model.ts";
import { inRange, numToCol, parseCell, parseRange } from "./refs.ts";
import { sha256 } from "./sha256.ts";
import type { Inventory } from "./types.ts";

export const COVERAGE_HOLD = "Hold the application until these can be reproduced";
/** SI's question about a column formula it could not translate (engine/reconstruct.ts). */
const UNTRANSLATED = /^What does .+? \(=.+\) mean in business terms\? It could not be mapped/s;

export type Fate = "calculated" | "blocking" | "asked" | "silent";
export interface FormulaFate { sheet: string; ref: string; row: number; col: number; formula: string; hidden: boolean; fate: Fate; setting?: string }

/** What becomes of each formula cell: calculated by the application, asked about, or neither. */
export function formulaFates(inv: Inventory, rec: Reconstruction): FormulaFate[] {
  const { entities, reports, parameters } = rec.model;
  const calculated = new Set<string>(), typed = new Map<string, string>(); // cell → entity.field
  const mark = (f: FieldModel, cell: string, entity: string) => { if (f.calc) { if (!f.calc.except?.includes(cell.slice(cell.lastIndexOf("!") + 1))) calculated.add(cell); } else typed.set(cell, `${entity}.${f.name}`); };
  // A row is brought over for what was typed on it: a table of formulas alone has no records to calculate them on.
  const typedOn = (e: (typeof entities)[number]) => e.form || e.fields.some((f) => !f.calc);
  for (const e of entities) if (typedOn(e)) for (const f of e.fields) {
    if (f.source.fill) continue;
    for (const c of e.copies?.length ? e.copies : [{ sheet: f.source.sheet, rowOffset: 0, firstDataRow: undefined, lastDataRow: undefined }]) {
      if (f.source.cell) { const p = parseCell(f.source.cell); mark(f, `${c.sheet}!${numToCol(p.col)}${p.row + c.rowOffset}`, e.name); continue; }
      const last = c.lastDataRow ?? e.source.lastDataRow + c.rowOffset;
      for (let r = c.firstDataRow ?? e.source.firstDataRow + c.rowOffset; r <= last; r++) mark(f, `${c.sheet}!${f.source.column}${r}`, e.name);
    }
  }
  for (const r of reports) for (const m of [...r.rows.flatMap((x) => x.metrics), ...r.outputs]) calculated.add(m.ref.includes("!") ? m.ref : `${r.source.sheet}!${m.ref}`);
  // Worked out inside another calculation, whose trace says so.
  for (const t of [...entities.flatMap((e) => e.fields.map((f) => f.calc?.trace)), ...reports.flatMap((x) => x.outputs.map((o) => o.trace))]) for (const s of t?.steps ?? []) if (s.kind === "cell") calculated.add(`${s.sheet}!${s.ref}`);
  const settings = new Map(parameters.map((p) => [`${p.source.sheet}!${p.source.ref.replace(/\$/g, "")}`, p.label]));
  const evidence = new Map(rec.evidence.map((e) => [e.id, e]));
  const questions = rec.unknowns.map((u) => ({
    affects: u.affects, critical: u.impact === "critical",
    ranges: u.evidence.flatMap((id) => {
      const e = evidence.get(id);
      if (!e?.sheet || !e.range) return [];
      return e.range.replace(/\$/g, "").split(/[,;\s]+/).filter((x) => /^[A-Z]{1,3}\d+(:[A-Z]{1,3}\d+)?$/.test(x)).map((x) => ({ sheet: e.sheet!, at: parseRange(x) }));
    }),
  }));
  const hidden = new Set(inv.sheets.filter((s) => s.state !== "visible").map((s) => s.name));
  return inv.formulas.map((f) => {
    const cell = `${f.sheet}!${f.ref}`, at = parseCell(f.ref), field = typed.get(cell);
    const about = questions.filter((q) => (field && q.affects === field) || q.ranges.some((r) => r.sheet === f.sheet && inRange(at, r.at)));
    const fate: Fate = calculated.has(cell) ? "calculated" : about.some((q) => q.critical) ? "blocking" : about.length ? "asked" : "silent";
    return { sheet: f.sheet, ref: f.ref, row: at.row, col: at.col, formula: f.formula, hidden: hidden.has(f.sheet), fate, setting: settings.get(cell) };
  });
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
/** "3–5, 9" */
const runs = (rows: number[]) => {
  const out: string[] = [];
  for (let i = 0; i < rows.length; ) { let j = i; while (rows[j + 1] === rows[j] + 1) j++; out.push(i === j ? `${rows[i]}` : `${rows[i]}–${rows[j]}`); i = j + 1; }
  return out.join(", ");
};

/** Rows of a table that total or re-head the rows around them: not records, although they sit where records do. */
function notRecords(inv: Inventory, e: Reconstruction["model"]["entities"][number]): number[] {
  const sheet = inv.sheets.find((s) => s.name === e.source.sheet);
  if (!sheet || e.form || e.copies?.length) return [];
  const { firstDataRow: first, lastDataRow: last } = e.source;
  const columns = e.fields.filter((f) => f.source.column && !f.source.fill).map((f) => ({ col: parseCell(`${f.source.column}1`).col, header: f.source.header.trim().toLowerCase() }));
  const rows = new Set<number>(), heads = new Map<number, number>();
  for (const c of sheet.cells) {
    if (c.row < first || c.row > last) continue;
    const column = columns.find((x) => x.col === c.col);
    if (!column) continue;
    // =SUM(E5:E9), =SUBTOTAL(109,E5:E9) of rows of this same table and column
    const total = c.formula && /^\s*(?:SUM|SUBTOTAL)\(\s*(?:\d+\s*,\s*)?(?:(?:'[^']+'|[\w.]+)!)?\$?([A-Z]{1,3})\$?(\d+):\$?([A-Z]{1,3})\$?(\d+)\s*\)\s*$/i.exec(c.formula);
    if (total && total[1].toUpperCase() === numToCol(c.col) && total[3].toUpperCase() === numToCol(c.col) && +total[4] < c.row && +total[4] >= first && +total[4] > +total[2]) rows.add(c.row);
    if (column.header && typeof c.value === "string" && c.value.trim().toLowerCase() === column.header) heads.set(c.row, (heads.get(c.row) ?? 0) + 1);
  }
  for (const [row, n] of heads) if (n >= 2) rows.add(row);
  // In a column every record calculates the same way, a different formula that reads other rows of the column sums
  // records up; it is not one (=IFERROR(SUM(F18:F27),0), and below it =F28*F29). A running balance reads the row
  // above too, but there that is the column's own formula.
  for (const { col } of columns) {
    const own = inv.formulas.map((f) => ({ f, at: parseCell(f.ref) })).filter(({ f, at }) => f.sheet === sheet.name && f.r1c1 && at.col === col && at.row >= first && at.row <= last);
    const uses = new Map<string, number>();
    for (const { f } of own) uses.set(f.r1c1!, (uses.get(f.r1c1!) ?? 0) + 1);
    const [usual, n] = [...uses].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
    const readsColumn = ({ f, at }: (typeof own)[number]) => f.refs.some((r) => { if (r.sheet !== sheet.name) return false; const x = parseRange(r.range); return x.start.col === col && x.end.col === col && x.start.row >= first && x.start.row < at.row && x.end.row < at.row; });
    if (n < 2 || own.some((o) => o.f.r1c1 === usual && readsColumn(o))) continue;
    for (const o of own) if (o.f.r1c1 !== usual && readsColumn(o)) rows.add(o.at.row);
  }
  return [...rows].sort((a, b) => a - b);
}

/** An amount typed as text: "$550.00", "(1,200)", "5%". Not a phone number, a code or a date. */
const AMOUNT = /^\s*(?=.*[$€£%.,(])[-(]?\s*[$€£]?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*%?\)?\s*$/;
/** Numbers and dates typed on visible sheets, as numbers or as text, that end up nowhere in the application. */
/** Whether a cell is where a record, form, setting or report of the model is read from. */
function placed(rec: Reconstruction) {
  const { entities, parameters, reports } = rec.model;
  return (sheet: string, at: { row: number; col: number }) =>
    entities.some((e) => (e.copies ?? [{ sheet: e.source.sheet, rowOffset: 0 }]).some((k) => k.sheet === sheet && e.fields.some((f) => !f.source.fill && (f.source.cell ? parseCell(f.source.cell).row + k.rowOffset === at.row && parseCell(f.source.cell).col === at.col : at.col === parseCell(`${f.source.column}1`).col && at.row >= e.source.firstDataRow + k.rowOffset && at.row <= e.source.lastDataRow + k.rowOffset))))
    || parameters.some((p) => p.source.sheet === sheet && inRange(at, parseRange(p.source.ref.replace(/\$/g, ""))))
    || reports.some((r) => r.source.sheet === sheet && r.source.range && inRange(at, parseRange(r.source.range)));
}
/** Rows of text that nothing in the application holds. Three or more side by side are entries, or headings that group them. */
export function lostRows(inv: Inventory, rec: Reconstruction): { sheet: string; row: number; refs: string[]; texts: string[] }[] {
  const inside = placed(rec);
  return inv.sheets.filter((s) => s.state === "visible").flatMap((s) => {
    const used = new Set([...(s.form ?? []).flatMap((f) => [f.labelRef, f.ref]), ...s.labelled.flatMap((l) => [l.labelRef, l.ref])]), rows = new Map<number, typeof s.cells>();
    // A table's headings, and those merged above them that its columns are named with ("Q1" in "Q1 Actual").
    const heading = (row: number, col: number, text: string) => s.regions.some((r) => (r.title && r.title.ref === `${numToCol(col)}${row}`) || (row === r.headerRow && col >= r.columns[0].col && col <= r.columns[r.columns.length - 1].col) || (row === r.headerRow - 1 && r.columns.some((c) => c.col === col && c.header.startsWith(`${text} `))) || (row < r.headerRow && s.merged.some((m) => { const at = parseRange(m); return at.start.row === row && at.start.col === col && at.end.row === r.headerRow; })));
    for (const c of s.cells) if (typeof c.value === "string" && c.value.trim() && !c.formula && !used.has(c.ref) && !heading(c.row, c.col, c.value.trim()) && !inside(s.name, c)) rows.set(c.row, [...(rows.get(c.row) ?? []), c]);
    return [...rows].map(([row, cells]) => ({ sheet: s.name, row, refs: cells.map((c) => c.ref), texts: cells.map((c) => String(c.value).trim().replace(/\s+/g, " ").slice(0, 40)) }));
  });
}
export function lostNumbers(inv: Inventory, rec: Reconstruction): { sheet: string; ref: string }[] {
  const inside = placed(rec);
  return inv.sheets.filter((s) => s.state === "visible").flatMap((s) => s.cells.filter((c) => (typeof c.value === "number" || (typeof c.value === "string" && AMOUNT.test(c.value))) && !c.formula && !inside(s.name, c)).map((c) => ({ sheet: s.name, ref: c.ref })));
}

/** What visible formulas, lists and charts read on hidden sheets, directly and through the formulas there. */
function hiddenReads(inv: Inventory) {
  const off = new Set(inv.sheets.filter((s) => s.state !== "visible").map((s) => s.name)), byCell = new Map(inv.formulas.map((f) => [`${f.sheet}!${f.ref}`, f]));
  const cells = new Map([...off].map((s) => [s, inv.formulas.filter((f) => f.sheet === s).map((f) => ({ f, at: parseCell(f.ref) }))]));
  /** Hidden formula cell → what first led to it. Sheet → everything visible that leads to it. Sheet → charts. */
  const needed = new Map<string, string>(), touched = new Map<string, Set<string>>(), todo: string[] = [];
  const span = (range: string) => {
    const one = (t: string) => { const m = /^([A-Z]{0,3})(\d*)$/i.exec(t); return m && (m[1] || m[2]) ? { col: m[1] ? parseCell(`${m[1]}1`).col : null, row: m[2] ? +m[2] : null } : null; };
    const [a, b = a] = range.replace(/\$/g, "").split(":"), p = one(a), q = one(b);
    return p && q ? { c1: p.col ?? 1, c2: q.col ?? Infinity, r1: p.row ?? 1, r2: q.row ?? Infinity } : null;
  };
  const read = (sheet: string, range: string, by: string) => {
    if (!off.has(sheet)) return;
    (touched.get(sheet) ?? touched.set(sheet, new Set()).get(sheet)!).add(by);
    const x = span(range); if (!x) return;
    for (const { f, at } of cells.get(sheet)!) {
      const k = `${sheet}!${f.ref}`;
      if (at.col >= x.c1 && at.col <= x.c2 && at.row >= x.r1 && at.row <= x.r2 && !needed.has(k)) { needed.set(k, by); todo.push(k); }
    }
  };
  const follow = () => { while (todo.length) { const k = todo.pop()!; for (const ref of byCell.get(k)!.refs) read(ref.sheet, ref.range, needed.get(k)!); } };
  for (const f of inv.formulas) if (!off.has(f.sheet)) for (const ref of f.refs) read(ref.sheet, ref.range, `${f.sheet}!${f.ref}`);
  for (const s of inv.sheets) if (!off.has(s.name)) for (const v of s.validations) { const m = v.listFrom && /^(.+)!([^!]+)$/.exec(v.listFrom); if (m) read(m[1].replace(/^'|'$/g, ""), m[2], `${LIST} on ${s.name}`); }
  follow();
  // Charts last: what only a chart leads to is known as such.
  for (const c of inv.charts ?? []) if (!off.has(c.on)) read(c.sheet, c.range, `${CHART} on ${c.on}`);
  follow();
  return { needed, touched };
}
const CHART = "a chart", LIST = "a list";
/** Hidden sheets nothing people see reads. Text turned into references (INDIRECT) and macros can read a sheet without
 *  saying which, so with either of them no sheet is called unused. */
export function unusedHidden(inv: Inventory): string[] {
  const hidden = inv.sheets.filter((s) => s.state !== "visible").map((s) => s.name);
  if (!hidden.length || inv.workbook.macros || inv.formulas.some((f) => !hidden.includes(f.sheet) && (f.functions.includes("INDIRECT") || f.parseError || f.unresolved?.length))) return [];
  const { touched } = hiddenReads(inv);
  return hidden.filter((s) => !touched.has(s));
}
/** What the sheets people see need from the hidden ones and the application would not calculate, per hidden sheet. A
 *  hidden sheet is not assumed to be irrelevant, whether Excel's menu lists it ("hidden") or not ("veryHidden"). */
export function hiddenNeeds(inv: Inventory, rec: Reconstruction): { sheet: string; state: "hidden" | "veryHidden"; missing: string[]; readBy: string[] }[] {
  const concealed = inv.sheets.filter((s) => s.state !== "visible");
  if (!concealed.length) return [];
  const { needed, touched } = hiddenReads(inv);
  const fates = new Map(formulaFates(inv, rec).map((f) => [`${f.sheet}!${f.ref}`, f.fate]));
  return concealed.map((s) => ({
    sheet: s.name, state: s.state as "hidden" | "veryHidden", readBy: [...(touched.get(s.name) ?? [])],
    // The application draws no charts, so what only a chart shows is not in it either.
    missing: [...needed].filter(([k, by]) => k.startsWith(`${s.name}!`) && (fates.get(k) !== "calculated" || by.startsWith(CHART))).map(([k]) => k.slice(s.name.length + 1)),
  }));
}

export function withCoverage(rec: Reconstruction, inv: Inventory): Reconstruction {
  const evidence: Evidence[] = [...rec.evidence], findings: Finding[] = [...rec.findings];
  const id = (prefix: string, key: string) => `${prefix}_${sha256(`${inv.source.sha256}|coverage|${key}`).slice(0, 16)}`;
  const ev = (key: string, e: Omit<Evidence, "id">) => { const x = { id: id("ev", key), ...e }; evidence.push(x); return x.id; };

  // A calculation is not turned into typing without the owner's word.
  const unknowns: Unknown[] = rec.unknowns.map((u) => {
    if (u.impact === "critical" || !UNTRANSLATED.test(u.question)) return u;
    const { assumption: _, ...rest } = u;
    return { ...rest, impact: "critical", options: ["Keep today's values; people type new ones in", COVERAGE_HOLD], holds: [COVERAGE_HOLD] };
  });
  const checked = { ...rec, unknowns };

  for (const e of rec.model.entities) {
    const rows = notRecords(inv, e);
    if (!rows.length) continue;
    const cite = ev(`rows:${e.name}`, { kind: "cell", sheet: e.source.sheet, range: rows.map((r) => `${e.source.range.replace(/\d+:.*$/, "")}${r}`).join(","), detail: `Rows ${runs(rows)} of ${e.source.sheet} repeat the headings of ${e.label} or total the rows above them` });
    findings.push({ id: id("fd", `rows:${e.name}`), classification: "OBSERVED", category: "missing", title: `Totals or headings read as ${e.label} records`, statement: `Rows ${runs(rows)} of ${e.source.sheet} sit inside the table but total it or repeat its headings.`, evidence: [cite], source: "deterministic:coverage" });
    unknowns.push({
      id: id("uq", `rows:${e.name}`), question: `${e.source.sheet} rows ${runs(rows)} look like totals or repeated headings, but SI read them, and what follows them, as ${e.label} records. Are they records?`,
      why: "Totals kept as records are counted again in every new total, and the application would not work the totals out.",
      impact: "critical", evidence: [cite], options: ["They are records; bring them over", COVERAGE_HOLD], holds: [COVERAGE_HOLD], affects: `rows:${e.name}`,
    });
  }

  // =TRUE() works nothing out: it is a value written as a formula.
  const constant = (f: string) => /^\s*(TRUE|FALSE)\(\)\s*$/i.test(f);
  // Google's own functions have their own question, with the values Google saved (engine/google.ts).
  const googles = new Set(inv.sheets.flatMap((s) => s.cells.filter((c) => c.google).map((c) => `${s.name}!${c.ref}`)));
  const lost = formulaFates(inv, checked).filter((f) => !f.hidden && !constant(f.formula) && f.fate !== "calculated" && f.fate !== "blocking" && !googles.has(`${f.sheet}!${f.ref}`));
  for (const sheet of new Set(lost.map((f) => f.sheet))) {
    const cells = lost.filter((f) => f.sheet === sheet);
    const at = new Map(inv.sheets.find((s) => s.name === sheet)!.cells.map((c) => [`${c.row}:${c.col}`, c]));
    const text = (row: number, col: number) => { const c = at.get(`${row}:${col}`); return typeof c?.value === "string" && !c.formula && c.value.trim() ? c.value.trim().replace(/\s+/g, " ").slice(0, 60) : null; };
    const label = (f: FormulaFate) => { if (f.setting) return f.setting; for (let col = f.col - 1; col > 0 && col >= f.col - 6; col--) { const t = text(f.row, col); if (t) return t; } return text(f.row - 1, f.col); };
    // In a column of results the heading says what they are; the row label says whose.
    const heading = (f: FormulaFate) => { for (let row = f.row - 1; row > 0 && row >= f.row - 40; row--) { const t = text(row, f.col); if (t) return t; } return null; };
    const called = (f: FormulaFate) => (!f.setting && cells.filter((x) => x.col === f.col).length > 1 && heading(f)) || label(f);
    const names = cells.map((f) => { const l = label(f); return l ? `${f.ref} (${l})` : f.ref; });
    const settings = cells.filter((f) => f.setting).length;
    const cite = ev(`lost:${sheet}`, { kind: "formula", sheet, range: cells.map((f) => f.ref).join(","), values: [...new Set(cells.map(called).filter((x) => x !== null))].slice(0, 12), detail: `${plural(cells.length, "formula cell")} on ${sheet} ${cells.length === 1 ? "is" : "are"} not calculated by the application${settings ? `; ${settings} would become ${settings === 1 ? "a setting" : "settings"} someone types` : ""}: ${cells.slice(0, 12).map((f) => `${f.ref} =${f.formula}`).join("; ")}${cells.length > 12 ? "; …" : ""}` });
    findings.push({ id: id("fd", `lost:${sheet}`), classification: "OBSERVED", category: "missing", title: `${sheet} works out results the application would not`, statement: `${names.slice(0, 12).join(", ")}${names.length > 12 ? `, and ${names.length - 12} more` : ""}.`, evidence: [cite], source: "deterministic:coverage" });
    unknowns.push({
      id: id("uq", `lost:${sheet}`), question: `${sheet} works out ${plural(cells.length, "result")} the application would leave out or keep as a fixed value: ${names.slice(0, 8).join(", ")}${names.length > 8 ? `, and ${names.length - 8} more` : ""}. Build the application without calculating ${cells.length === 1 ? "it" : "them"}, or hold it?`,
      why: "The application would look complete while these results no longer follow from the entries behind them.",
      impact: "critical", evidence: [cite], options: ["Build without calculating these results", COVERAGE_HOLD], holds: [COVERAGE_HOLD], affects: `uncalculated:${sheet}`,
    });
  }

  // Hidden sheets: what the visible ones need from them is calculated, or an owner is asked; the rest is left alone,
  // and that is said. Nothing on a hidden sheet is quoted here beyond its name.
  for (const h of hiddenNeeds(inv, checked)) {
    if (!h.missing.length) continue;
    const kind = h.state === "veryHidden" ? "a sheet hidden so that Excel's menu does not list it" : "a hidden sheet";
    const cellsAndCharts = h.readBy.filter((x) => !x.startsWith(LIST)), by = cellsAndCharts.length ? cellsAndCharts : h.readBy, cite = ev(`hidden:${h.sheet}`, { kind: "formula", sheet: h.sheet, range: h.missing.slice(0, 400).join(","), detail: `${plural(h.missing.length, "formula cell")} on ${h.sheet}, ${kind}, ${h.missing.length === 1 ? "is" : "are"} read by ${by.slice(0, 8).join(", ")}${by.length > 8 ? ` and ${by.length - 8} more` : ""}` });
    findings.push({ id: id("fd", `hidden:${h.sheet}`), classification: "OBSERVED", category: "missing", title: `What people see depends on the hidden sheet ${h.sheet}`, statement: `${plural(h.missing.length, "calculation")} there ${h.missing.length === 1 ? "feeds" : "feed"} ${by.slice(0, 8).join(", ")}${by.length > 8 ? ", …" : ""}.`, evidence: [cite], source: "deterministic:coverage" });
    unknowns.push({
      id: id("uq", `hidden:${h.sheet}`), question: `${h.sheet} is hidden, and ${by.slice(0, 3).join(", ")}${by.length > 3 ? `, and ${by.length - 3} more` : ""} ${by.length === 1 ? "depends" : "depend"} on ${plural(h.missing.length, "calculation")} there that the application would not work out. Build the application without them, or hold it?`,
      why: "What people see would no longer follow from the entries behind it, and the reason would be on a sheet nobody looks at.",
      impact: "critical", evidence: [cite], options: ["Build without these calculations", COVERAGE_HOLD], holds: [COVERAGE_HOLD], affects: `hidden:${h.sheet}`,
    });
  }
  const unused = unusedHidden(inv);
  // Beside what is read, a hidden sheet can hold calculations nothing visible reads. They are not needed, and not hidden from the owner.
  if (!rec.model.insufficient) {
    const said = new Set([...unused, ...hiddenNeeds(inv, checked).flatMap((h) => h.missing.map((ref) => `${h.sheet}!${ref}`))]);
    const rest = formulaFates(inv, checked).filter((f) => f.hidden && f.fate !== "calculated" && f.fate !== "blocking" && !said.has(f.sheet) && !said.has(`${f.sheet}!${f.ref}`)), on = [...new Set(rest.map((f) => f.sheet))];
    if (rest.length) unknowns.push({
      id: id("uq", "hidden-rest"), question: `${plural(rest.length, "calculation")} on hidden sheets (${on.join(", ")}) ${rest.length === 1 ? "is" : "are"} not read by anything people see. ${rest.length === 1 ? "It" : "They"} would stay in the spreadsheet. Is that right?`,
      why: "SI found no formula, list or chart on a visible sheet that leads to them.", impact: "minor", evidence: on.map((sheet) => ev(`rest:${sheet}`, { kind: "formula", sheet, range: rest.filter((f) => f.sheet === sheet).map((f) => f.ref).join(","), detail: `${plural(rest.filter((f) => f.sheet === sheet).length, "formula cell")} on ${sheet}, which is hidden, that nothing on a visible sheet reads` })), assumption: "Left out of the application; the spreadsheet keeps them.", affects: "hidden-rest",
    });
  }
  if (unused.length && !rec.model.insufficient) unknowns.push({
    id: id("uq", "hidden-unused"), question: `${unused.length === 1 ? `The hidden sheet ${unused[0]} is` : `${unused.length} hidden sheets (${unused.join(", ")}) are`} not used by anything people see. ${unused.length === 1 ? "It" : "They"} would stay in the spreadsheet. Is that right?`,
    why: "No formula, list or chart on a visible sheet reads it, directly or through other cells.", impact: "minor", evidence: unused.map((sheet) => ev(`unused:${sheet}`, { kind: "structure", sheet, range: inv.sheets.find((s) => s.name === sheet)!.usedRange, detail: `${sheet} is hidden, and nothing on a visible sheet reads it` })), assumption: "Left out of the application; the spreadsheet keeps it.", affects: "hidden-unused",
  });

  if (!rec.model.insufficient) for (const sheet of inv.sheets.filter((s) => s.state === "visible")) {
    // A one-column table that only feeds a drop-down is in the application as that list.
    const lists = inv.sheets.flatMap((s) => s.validations.map((v) => v.listFrom)).filter((x): x is string => !!x && x.startsWith(`${sheet.name}!`)).map((x) => parseRange(x.slice(sheet.name.length + 1)));
    const missing = unreadTables(sheet).filter((t) => { const at = parseRange(t.ref); return !(at.start.col === at.end.col && lists.some((l) => l.start.col === at.start.col && l.start.row <= at.end.row && l.end.row >= at.start.row)); });
    if (!missing.length) continue;
    const cite = ev(`tables:${sheet.name}`, { kind: "structure", sheet: sheet.name, range: missing.map((t) => t.ref).join(","), values: missing.map((t) => t.columns.map((c) => c.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 4).join(", ")).slice(0, 12), detail: `Excel marks ${plural(missing.length, "table")} here that SI did not read as marked: ${missing.map((t) => `${t.name} ${t.ref} (${t.columns.slice(0, 8).join(", ")})`).join("; ")}` });
    findings.push({ id: id("fd", `tables:${sheet.name}`), classification: "OBSERVED", category: "missing", title: `${plural(missing.length, "table")} on ${sheet.name} SI did not read`, statement: missing.map((t) => `${t.ref}: ${t.columns.slice(0, 8).join(", ")}`).join("; "), evidence: [cite], source: "deterministic:coverage" });
    unknowns.push({
      id: id("uq", `tables:${sheet.name}`), question: `${sheet.name} has ${plural(missing.length, "table")} (${missing.map((t) => t.ref).join(", ")}) whose entries would not be brought into the application as they stand: SI could not read ${missing.length === 1 ? "it" : "them"} as Excel marks ${missing.length === 1 ? "it" : "them"}. Build without, or hold it?`,
      why: "Entries people rely on would be missing or misplaced, and nothing would say so.",
      impact: "critical", evidence: [cite], options: ["Build without these tables", COVERAGE_HOLD], holds: [COVERAGE_HOLD], affects: `tables:${sheet.name}`,
    });
  }

  const texts = rec.model.insufficient ? [] : lostRows(inv, rec);
  // A sheet with headings and nothing else has no entries to lose.
  const bare = new Set(inv.sheets.filter((x) => new Set(x.cells.filter((c) => c.formula || (c.value !== null && c.value !== "")).map((c) => c.row)).size === 1).map((x) => x.name));
  for (const sheet of inv.sheets) {
    const rows = texts.filter((r) => r.sheet === sheet.name && r.refs.length >= 3 && !bare.has(sheet.name));
    if (!rows.length) continue;
    const cite = ev(`text:${sheet.name}`, { kind: "cell", sheet: sheet.name, range: rows.flatMap((r) => r.refs).slice(0, 200).join(","), values: rows.slice(0, 6).map((r) => r.texts.slice(0, 3).join(", ")), detail: `Rows of text on ${sheet.name} outside every record, form and setting: ${runs(rows.map((r) => r.row))}` });
    findings.push({ id: id("fd", `text:${sheet.name}`), classification: "OBSERVED", category: "missing", title: `Rows of ${sheet.name} SI found no place for`, statement: rows.slice(0, 12).map((r) => `row ${r.row}: ${r.texts.slice(0, 6).join(", ")}`).join("; "), evidence: [cite], source: "deterministic:coverage" });
    unknowns.push({
      id: id("uq", `text:${sheet.name}`), question: `${plural(rows.length, "row")} of text on ${sheet.name} (${runs(rows.map((r) => r.row))}) would not be brought into the application: SI found no record, form or setting they belong to. Build it without them, or hold it?`,
      why: "They may be entries, or headings that say what the columns below them mean.",
      impact: "critical", evidence: [cite], options: ["Build without these rows", COVERAGE_HOLD], holds: [COVERAGE_HOLD], affects: `text:${sheet.name}`,
    });
  }

  // Titles, addresses, instructions: said once, without holding anything up.
  const loose = texts.filter((r) => r.refs.length < 3 || bare.has(r.sheet));
  if (loose.length) {
    const on = [...new Set(loose.map((r) => r.sheet))], count = loose.reduce((n, r) => n + r.refs.length, 0);
    const cites = on.map((sheet) => { const rows = loose.filter((r) => r.sheet === sheet); return ev(`loose:${sheet}`, { kind: "cell", sheet, range: rows.flatMap((r) => r.refs).slice(0, 200).join(","), values: rows.flatMap((r) => r.texts).slice(0, 12), detail: `Text on ${sheet} outside every table, form and setting` }); });
    unknowns.push({
      id: id("uq", "loose"), question: `${plural(count, "text")} on ${on.join(", ")} (titles, addresses, notes) would stay in the spreadsheet: ${loose.flatMap((r) => r.texts).slice(0, 6).map((t) => `"${t}"`).join(", ")}${count > 6 ? ", …" : ""}. Is anything among them needed in the application?`,
      why: "SI found no label, table or setting that says what they are.", impact: "minor", evidence: cites, assumption: "They are left out of the application and stay in the workbook.", affects: "loose-text",
    });
  }

  if (!rec.model.insufficient) {
    const left = lostNumbers(inv, rec), sheets = [...new Set(left.map((x) => x.sheet))];
    if (left.length) {
      const cites = sheets.map((sheet) => { const refs = left.filter((x) => x.sheet === sheet).map((x) => x.ref); const cells = inv.sheets.find((s) => s.name === sheet)!.cells;
        const beside = (ref: string) => { const at = parseCell(ref), c = cells.filter((x) => x.row === at.row && x.col < at.col && x.col >= at.col - 3 && x.value !== null && x.value !== "").at(-1); return typeof c?.value === "string" && !c.formula && c.value.trim().length <= 60 ? c.value.trim().replace(/\s+/g, " ").replace(/:$/, "") : null; };
        return ev(`left:${sheet}`, { kind: "cell", sheet, range: refs.slice(0, 200).join(","), values: [...new Set(refs.map(beside).filter((x) => x !== null))].slice(0, 12), detail: `${plural(refs.length, "number")} typed on ${sheet} ${refs.length === 1 ? "is" : "are"} in no record, form, setting or report SI found: ${refs.slice(0, 12).join(", ")}${refs.length > 12 ? ", …" : ""}` }); });
      findings.push({ id: id("fd", "left"), classification: "OBSERVED", category: "missing", title: "Numbers in the workbook SI found no place for", statement: sheets.map((x) => `${x}: ${left.filter((y) => y.sheet === x).length}`).join("; "), evidence: cites, source: "deterministic:coverage" });
      unknowns.push({
        id: id("uq", "left"), question: `${plural(left.length, "number")} typed on ${sheets.join(", ")} would not be brought into the application: SI found no record, form or setting they belong to. Build it without them, or hold it?`,
        why: "Entries people rely on would be missing from the application, and nothing would say so.",
        impact: "critical", evidence: cites, options: ["Build without these numbers", COVERAGE_HOLD], holds: [COVERAGE_HOLD], affects: "left-behind",
      });
    }
  }
  const stats = { ...rec.stats, observed: findings.filter((f) => f.classification === "OBSERVED").length, unknowns: unknowns.length };
  return { ...rec, evidence, findings, unknowns, stats };
}
