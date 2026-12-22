/**
 * Migration plan: the workbook's rows as records for the generated application, with every decision applied visibly
 * (suffixes for duplicate identifiers, numbers stored as text, overrides, unlinked references), and, for each
 * calculated field, the value the workbook holds: the expectation behavioral verification checks.
 */
import { isErr, msFromSerial, type Scalar } from "./calc.ts";
import type { Reconstruction } from "./model.ts";
import { cellRef, parseCell, parseRange } from "./refs.ts";
import { readsToday, SPREAD } from "./reconstruct.ts";
import type { ProcessSpec } from "./spec.ts";
import type { Inventory } from "./types.ts";
import { dateFromText, numberFromText } from "./textvalues.ts";

export interface MigrationRecord { entity: string; sourceRow: string; values: Record<string, unknown>; flags: string[] }
export interface Expectation {
  entity: string; key: string; sourceRow: string; field: string; ref: string; workbook: Scalar; volatile: boolean; overridden: boolean; formula?: string;
  /** The rule reads (directly or through other rules) a value migration had to convert or blank: the workbook computed
   *  with the original text, so the application may legitimately differ. A difference here needs the customer's review. */
  inputConverted?: string[];
  /** The owner decided the application works this out by the rule, where the workbook holds something else. */
  decided?: true;
  /** The file's saved value is an error (the program that last saved it could not compute the formula), while SI's own
   *  recomputation of the workbook gives a value. That value is what the application should show; a person reviews it. */
  savedError?: { recomputed: Scalar };
}
export interface MigrationPlan { records: MigrationRecord[]; expectations: Expectation[]; reportExpectations: { report: string; label: string; metric: string; ref: string; workbook: Scalar; /** Depends on today's date. */ volatile?: true; inputConverted?: string[]; savedError?: { recomputed: Scalar } }[]; notes: string[] }

const errorValue = (v: unknown) => typeof v === "object" && v !== null && "err" in v;

export const isoDate = (serial: number) => new Date(msFromSerial(serial)).toISOString().slice(0, 10);

export function planMigration(inv: Inventory, rec: Reconstruction, spec: ProcessSpec): MigrationPlan {
  const records: MigrationRecord[] = [];
  const expectations: Expectation[] = [];
  const notes: string[] = [];
  /** "entity.field" values migration converted from text or left blank (with a flag on the record). */
  const converted = new Set<string>();
  const suffixDuplicates = !spec.assumptions.some((a) => /keep the first row only/i.test(a.resolution));
  // A form is one document; the workbook's own copy is named after the file (the reconstruction's stated assumption).
  const documentRef = inv.source.name.replace(/\.[^.]+$/, "");
  const spread = (entity: string) => { const u = rec.unknowns.find((x) => x.affects === `merged:${entity}`); return u !== undefined && spec.assumptions.some((a) => a.unknown === u.id && a.resolution === SPREAD); };
  for (const ent of spec.entities) {
    if (!ent.source.sheet) continue; // added by a change request: no sheet holds it, nothing to migrate
    const model = rec.model.entities.find((e) => e.name === ent.name)!;
    const seen = new Map<string, number>();
    // A form filled in several times is read once per copy: the same cells, moved down by the copy's offset.
    const copies = ent.copies ?? [{ sheet: ent.source.sheet, rowOffset: 0, reference: documentRef }];
    for (const copy of copies) {
    const sheet = inv.sheets.find((s) => s.name === copy.sheet)!;
    const formField = (ref: string) => sheet.form?.find((x) => x.ref === ref);
    const at = (ref: string) => copy.rowOffset ? cellRef({ row: parseCell(ref).row + copy.rowOffset, col: parseCell(ref).col }) : ref;
    // The owner said a value merged down applies to every row it covers.
    const over = spread(ent.name) ? sheet.regions.flatMap((r) => r.spans ?? []).map((x) => ({ value: x.value, at: parseRange(x.range) })) : [];
    const from = copy.firstDataRow ?? ent.source.firstDataRow + copy.rowOffset;
    const to = copy.lastDataRow ?? ent.source.lastDataRow + copy.rowOffset;
    for (let row = from; row <= to; row++) {
      const cell = (col: string) => sheet.cells.find((c) => c.row === row && c.col === parseCell(`${col}1`).col);
      const flags: string[] = [];
      const values: Record<string, unknown> = {};
      for (const f of ent.fields) {
        if (!f.source) continue;
        if (f.source.fill === "document" || f.source.fill === "partOf") { values[f.name] = copy.reference; continue; }
        if (f.source.fill === "signoff") {
          // The furthest step whose signature or approval line is filled in; none filled: the first step.
          const reached = (f.source.signoff ?? []).filter((x) => { const v = formField(at(x.ref))?.value; return v !== null && v !== undefined && v !== ""; }).map((x) => x.state);
          values[f.name] = [...(f.enum ?? [])].reverse().find((st) => reached.includes(st)) ?? f.enum?.[0] ?? null;
          continue;
        }
        const fixed = f.source.cell ? at(f.source.cell) : undefined;
        const c = fixed ? (f.source.inline ? { value: formField(fixed)?.value ?? null, formula: undefined } : sheet.cells.find((x) => x.ref === fixed)) : cell(f.source.column);
        const ref = fixed ? `${sheet.name}!${fixed}` : `${sheet.name}!${f.source.column}${row}`;
        const mf = model.fields.find((x) => x.name === f.name);
        const typedOver = Boolean(mf?.overrides?.includes(`${f.source.column}${row}`)), otherRule = Boolean(mf?.calc?.except?.includes(`${f.source.column}${row}`));
        const overridden = typedOver || otherRule;
        if (f.calc) {
          expectations.push({ entity: ent.name, key: "", sourceRow: `${sheet.name}!${row}`, field: f.name, ref, workbook: c?.value ?? null, volatile: f.calc.volatile, overridden, ...(overridden && (otherRule || !f.overridable) ? { decided: true as const } : {}), formula: c?.formula });
          if (otherRule) { flags.push(`${f.label} at ${ref} had a rule of its own (=${c?.formula}); worked out like the others, as decided`); continue; }
          if (overridden && f.overridable && typeof c?.value !== "number" && c?.value !== null && c?.value !== undefined) {
            flags.push(`"${String(c.value)}" at ${ref} was typed over the calculated ${f.label} and is not a number; the application calculates it instead`);
          } else if (overridden && f.overridable) {
            values[`${f.name}Override`] = c?.value ?? null;
            const note = ent.fields.find((x) => x.source?.column && /note|comment|remark/i.test(x.label)); // one a column holds, not a filled-in reference to a "Credit note"
            const reason = note?.source ? cell(note.source.column)?.value : null;
            values[`${f.name}OverrideReason`] = typeof reason === "string" && reason ? `Migrated from ${ref}: ${reason}` : `Migrated from ${ref}: typed over the formula`;
            flags.push(`${f.label} override kept from ${ref}`);
          } else if (overridden) flags.push(`${f.label} at ${ref} was typed over the formula; recalculated by the rule as decided`);
          continue;
        }
        let v: unknown = c?.value ?? null;
        if ((v === null || v === "") && !fixed) { const col = parseCell(`${f.source.column}1`).col; v = over.find((x) => x.at.start.col === col && row > x.at.start.row && row <= x.at.end.row)?.value ?? null; }
        if (v === "" ) v = null;
        if (isErr(v as Scalar)) { flags.push(`${f.label} held an error value at ${ref}`); v = null; }
        if (v !== null && f.type === "date" && typeof v === "number") v = isoDate(v);
        else if (v !== null && f.type === "date" && typeof v === "string") {
          const d = dateFromText(v);
          converted.add(`${ent.name}.${f.name}`);
          if (d) { flags.push(`${f.label} "${v}" stored as text at ${ref}, migrated as ${d}`); v = d; }
          else { flags.push(`${f.label} "${v}" at ${ref} is not a date that can be read without guessing; left blank for review`); v = null; }
        } else if (v !== null && f.type === "date" && typeof v !== "string") { flags.push(`${f.label} at ${ref} is not a date; left blank for review`); v = null; converted.add(`${ent.name}.${f.name}`); }
        if (v !== null && (f.type === "number" || f.type === "integer" || f.type === "currency" || f.type === "percent") && typeof v !== "number") {
          const n = typeof v === "string" ? numberFromText(v) : NaN;
          converted.add(`${ent.name}.${f.name}`);
          if (Number.isFinite(n)) { flags.push(`${f.label} "${v}" stored as text at ${ref}, migrated as ${n}`); v = n; }
          else { flags.push(`${f.label} "${String(v)}" at ${ref} is not a number; left blank for review`); v = null; }
        }
        if (v !== null && f.type === "integer" && typeof v === "number" && !Number.isInteger(v)) { flags.push(`${f.label} ${v} at ${ref} is not a whole number; kept as ${v}`); }
        if (typeof v === "number" && f.type === "string") v = String(v); // a column of both: the field holds text
        if (v === null && f.required) flags.push(`${f.label} missing at ${ref}`);
        if (v === null && f.type === "enum") flags.push(`${f.label} blank at ${ref}: review`);
        if (v !== null) values[f.name] = v;
      }
      if (Object.keys(values).length === 0) {
        // Nothing typed on the row and nothing worked out on it (today's date aside): a prepared empty row, not a record.
        const here = expectations.filter((x) => x.sourceRow === `${sheet.name}!${row}` && x.entity === ent.name);
        if (here.every((x) => x.volatile || x.workbook === null || x.workbook === "" || x.workbook === 0)) for (const x of here) expectations.splice(expectations.indexOf(x), 1);
        continue;
      }
      if (ent.idField && typeof values[ent.idField] === "string") {
        const id = values[ent.idField] as string;
        const n = (seen.get(id.toLowerCase()) ?? 0) + 1;
        seen.set(id.toLowerCase(), n);
        if (n > 1) {
          if (!suffixDuplicates) { notes.push(`${sheet.name} row ${row}: duplicate ${id} skipped, as decided`); continue; }
          values[ent.idField] = `${id}-${n}`;
          flags.push(`Duplicate ${id} at ${sheet.name} row ${row}: migrated as ${id}-${n}`);
        }
      }
      for (const f of ent.fields) {
        if (f.reference && values[f.name] !== undefined && !f.source?.fill) {
          const target = spec.entities.find((e) => e.name === f.reference!.entity)!;
          const tSheet = inv.sheets.find((s) => s.name === target.source.sheet)!;
          const tField = target.fields.find((x) => x.name === f.reference!.field)!;
          const tCol = parseCell(`${tField.source!.column}1`).col;
          const exists = tSheet.cells.some((c) => c.col === tCol && c.row >= target.source.firstDataRow && c.row <= target.source.lastDataRow && String(c.value).toLowerCase() === String(values[f.name]).toLowerCase());
          if (!exists) flags.push(`${f.label} ${String(values[f.name])} is not a known ${target.label.toLowerCase()} (unlinked)`);
        }
      }
      const key = ent.idField ? String(values[ent.idField]) : `${sheet.name}!${row}`;
      for (const x of expectations) if (x.sourceRow === `${sheet.name}!${row}` && x.entity === ent.name) x.key = key;
      records.push({ entity: ent.name, sourceRow: `${sheet.name}!${cellRef({ row, col: 1 }).replace(/^A/, "")}`, values, flags });
    }
    }
  }
  const reportExpectations: MigrationPlan["reportExpectations"] = [];
  const dated = new Set(spec.entities.flatMap((e) => e.fields.filter((f) => f.calc?.volatile).map((f) => `${e.name}.${f.name}`)));
  const daily = (expr: unknown) => (readsToday(expr, "", dated) ? { volatile: true as const } : {});
  for (const r of rec.model.reports) {
    for (const row of r.rows) for (const m of row.metrics) reportExpectations.push({ report: r.name, label: row.label, metric: m.name, ref: `${r.source.sheet}!${m.ref}`, workbook: m.cached, ...daily(m.expr) });
    for (const o of r.outputs) reportExpectations.push({ report: r.name, label: o.label, metric: "value", ref: `${r.source.sheet}!${o.ref}`, workbook: o.cached, ...daily(o.expr) });
  }
  if (converted.size) {
    const reads = dependencies(spec);
    for (const x of expectations) { const hit = [...reads(x.entity, x.field)].filter((k) => converted.has(k)); if (hit.length) x.inputConverted = hit; }
    for (const r of rec.model.reports) for (const x of reportExpectations.filter((y) => y.report === r.name)) {
      const expr = x.metric === "value" ? r.outputs.find((o) => o.label === x.label)?.expr : r.rows.find((row) => row.label === x.label)?.metrics.find((m) => m.name === x.metric)?.expr;
      const hit = [...readsOf(expr, null, reads)].filter((k) => converted.has(k));
      if (hit.length) x.inputConverted = hit;
    }
  }
  const recomputed = new Map(inv.recompute.mismatched.filter((m) => errorValue(m.cached) && !errorValue(m.computed)).map((m) => [`${m.sheet}!${m.ref}`, m.computed]));
  for (const x of [...expectations, ...reportExpectations]) if (recomputed.has(x.ref)) x.savedError = { recomputed: recomputed.get(x.ref)! };
  return { records, expectations, reportExpectations, notes };
}

/** Every "entity.field" an expression reads, following calculated fields to their inputs. */
function dependencies(spec: ProcessSpec) {
  const memo = new Map<string, Set<string>>();
  const reads = (entity: string, field: string): Set<string> => {
    const key = `${entity}.${field}`;
    const known = memo.get(key);
    if (known) return known;
    const out = new Set<string>([key]);
    memo.set(key, out); // cycles end here
    const f = spec.entities.find((e) => e.name === entity)?.fields.find((x) => x.name === field);
    if (f?.calc) for (const k of readsOf(f.calc.expr, entity, reads)) out.add(k);
    return out;
  };
  return reads;
}
function readsOf(expr: unknown, entity: string | null, reads: (e: string, f: string) => Set<string>): Set<string> {
  const out = new Set<string>();
  const walk = (n: unknown, ctx: string | null) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) { for (const x of n) walk(x, ctx); return; }
    const o = n as Record<string, unknown>;
    const here = typeof o.entity === "string" ? o.entity : ctx;
    for (const k of ["field", "keyField"]) if (typeof o[k] === "string" && here) for (const d of reads(here, o[k] as string)) out.add(d);
    for (const [k, v] of Object.entries(o)) if (k !== "entity") walk(v, here);
  };
  walk(expr, entity);
  return out;
}

export { dateFromText, numberFromText } from "./textvalues.ts";
