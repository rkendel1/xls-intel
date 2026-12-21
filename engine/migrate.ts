/**
 * Migration plan: the workbook's rows as records for the generated application, with every decision applied visibly
 * (suffixes for duplicate identifiers, numbers stored as text, overrides, unlinked references), and, for each
 * calculated field, the value the workbook holds: the expectation behavioral verification checks.
 */
import { isErr, msFromSerial, type Scalar } from "./calc.ts";
import type { Reconstruction } from "./model.ts";
import { cellRef, parseCell } from "./refs.ts";
import type { ProcessSpec } from "./spec.ts";
import type { Inventory } from "./types.ts";

export interface MigrationRecord { entity: string; sourceRow: string; values: Record<string, unknown>; flags: string[] }
export interface Expectation { entity: string; key: string; sourceRow: string; field: string; ref: string; workbook: Scalar; volatile: boolean; overridden: boolean; formula?: string }
export interface MigrationPlan { records: MigrationRecord[]; expectations: Expectation[]; reportExpectations: { report: string; label: string; metric: string; ref: string; workbook: Scalar }[]; notes: string[] }

export const isoDate = (serial: number) => new Date(msFromSerial(serial)).toISOString().slice(0, 10);

export function planMigration(inv: Inventory, rec: Reconstruction, spec: ProcessSpec): MigrationPlan {
  const records: MigrationRecord[] = [];
  const expectations: Expectation[] = [];
  const notes: string[] = [];
  const suffixDuplicates = !spec.assumptions.some((a) => /keep the first row only/i.test(a.resolution));
  for (const ent of spec.entities) {
    const sheet = inv.sheets.find((s) => s.name === ent.source.sheet)!;
    const model = rec.model.entities.find((e) => e.name === ent.name)!;
    const seen = new Map<string, number>();
    for (let row = ent.source.firstDataRow; row <= ent.source.lastDataRow; row++) {
      const cell = (col: string) => sheet.cells.find((c) => c.row === row && c.col === parseCell(`${col}1`).col);
      const flags: string[] = [];
      const values: Record<string, unknown> = {};
      for (const f of ent.fields) {
        if (!f.source) continue;
        const c = cell(f.source.column);
        const ref = `${sheet.name}!${f.source.column}${row}`;
        const mf = model.fields.find((x) => x.name === f.name);
        const overridden = Boolean(mf?.overrides?.includes(`${f.source.column}${row}`));
        if (f.calc) {
          expectations.push({ entity: ent.name, key: "", sourceRow: `${sheet.name}!${row}`, field: f.name, ref, workbook: c?.value ?? null, volatile: f.calc.volatile, overridden, formula: c?.formula });
          if (overridden && f.overridable) {
            values[`${f.name}Override`] = c?.value ?? null;
            const note = ent.fields.find((x) => /note|comment|remark/i.test(x.label));
            const reason = note?.source ? cell(note.source.column)?.value : null;
            values[`${f.name}OverrideReason`] = typeof reason === "string" && reason ? `Migrated from ${ref}: ${reason}` : `Migrated from ${ref}: typed over the formula`;
            flags.push(`${f.label} override kept from ${ref}`);
          } else if (overridden) flags.push(`${f.label} at ${ref} was typed over the formula; recalculated by the rule as decided`);
          continue;
        }
        let v: unknown = c?.value ?? null;
        if (v === "" ) v = null;
        if (isErr(v as Scalar)) { flags.push(`${f.label} held an error value at ${ref}`); v = null; }
        if (v !== null && f.type === "date" && typeof v === "number") v = isoDate(v);
        if (v !== null && (f.type === "number" || f.type === "integer" || f.type === "currency" || f.type === "percent") && typeof v === "string") {
          const n = Number(v.trim());
          if (Number.isFinite(n)) { flags.push(`${f.label} "${v}" stored as text at ${ref}, migrated as ${n}`); v = n; }
        }
        if (v === null && f.required) flags.push(`${f.label} missing at ${ref}`);
        if (v === null && f.type === "enum") flags.push(`${f.label} blank at ${ref}: review`);
        if (v !== null) values[f.name] = v;
      }
      if (Object.keys(values).length === 0) continue;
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
        if (f.reference && values[f.name] !== undefined) {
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
  const reportExpectations: MigrationPlan["reportExpectations"] = [];
  for (const r of rec.model.reports) {
    for (const row of r.rows) for (const m of row.metrics) reportExpectations.push({ report: r.name, label: row.label, metric: m.name, ref: `${r.source.sheet}!${m.ref}`, workbook: m.cached });
    for (const o of r.outputs) reportExpectations.push({ report: r.name, label: o.label, metric: "value", ref: `${r.source.sheet}!${o.ref}`, workbook: o.cached });
  }
  return { records, expectations, reportExpectations, notes };
}
