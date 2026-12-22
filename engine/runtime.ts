/**
 * Evaluates a process specification's calculations over records. Imports only calc.ts, so a generated application
 * embeds both files unchanged: the application computes exactly what Spreadsheet Intelligence verified.
 */
import { UnsupportedFunction, compare, criteria, evaluate, isErr, scalarOf, serialFromMs, type Node, type Scalar, type Value } from "./calc.ts";

export interface RuntimeField { name: string; type: string; calc?: { expr: Node }; overridable?: boolean }
export interface RuntimeEntity { name: string; idField?: string; fields: RuntimeField[] }
export interface RuntimeSpec { entities: RuntimeEntity[]; parameters: { name: string; value: Scalar }[] }
export type Rec = Record<string, unknown>;

/** ISO date "2026-01-05" → spreadsheet serial (what formulas compute with). */
export function dateToSerial(v: unknown): Scalar {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(v)) return (v ?? null) as Scalar;
  const ms = Date.parse(`${v.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(ms) ? serialFromMs(ms) : null;
}

export class Computer {
  private cache = new Map<string, Map<Rec, Scalar>>();
  private active = new Set<string>();
  private spec: RuntimeSpec;
  private data: Record<string, Rec[]>;
  private params: Record<string, Scalar>;
  private nowMs: number;
  constructor(spec: RuntimeSpec, data: Record<string, Rec[]>, params: Record<string, Scalar>, nowMs: number) {
    this.spec = spec; this.data = data; this.params = params; this.nowMs = nowMs;
  }
  entity(name: string): RuntimeEntity {
    const e = this.spec.entities.find((x) => x.name === name);
    if (!e) throw new Error(`Unknown entity ${name}`);
    return e;
  }
  /** A field's value for a record: stored input, or calculated (an override wins when the field allows one). */
  value(entity: string, rec: Rec, field: string): Scalar {
    const ent = this.entity(entity);
    const f = ent.fields.find((x) => x.name === field);
    if (!f) return { err: "#REF!" };
    if (!f.calc) {
      const raw = rec[field];
      if (f.type === "date") return dateToSerial(raw);
      if (raw === undefined) return null;
      return raw as Scalar;
    }
    if (f.overridable && rec[`${field}Override`] !== undefined && rec[`${field}Override`] !== null) return rec[`${field}Override`] as Scalar;
    let byRec = this.cache.get(`${entity}.${field}`);
    if (!byRec) { byRec = new Map(); this.cache.set(`${entity}.${field}`, byRec); }
    if (byRec.has(rec)) return byRec.get(rec)!;
    const key = `${entity}.${field}#${String(rec.id ?? "")}`;
    if (this.active.has(key)) return { err: "#CIRCULAR!" };
    this.active.add(key);
    let v: Scalar;
    try { v = scalarOf(evaluate(f.calc.expr, this.resolver(entity, rec))); }
    // Not something this calculation can work out from what was typed (a date written as text): shown as such, never guessed.
    catch (e) { if (!(e instanceof UnsupportedFunction)) throw e; v = { err: "#UNKNOWN!" }; }
    finally { this.active.delete(key); }
    if (v === null) v = 0;
    byRec.set(rec, v);
    return v;
  }
  /** Every field of a record, calculated ones included. */
  row(entity: string, rec: Rec): Rec {
    const out: Rec = { ...rec };
    for (const f of this.entity(entity).fields) if (f.calc) out[f.name] = this.value(entity, rec, f.name);
    return out;
  }
  evaluate(expr: Node, entity?: string, rec?: Rec): Scalar {
    try { return scalarOf(evaluate(expr, this.resolver(entity, rec))); }
    catch (e) { if (!(e instanceof UnsupportedFunction)) throw e; return { err: "#UNKNOWN!" }; }
  }
  private resolver(entity: string | undefined, rec: Rec | undefined) {
    return {
      now: () => this.nowMs,
      resolve: (node: Node, ev: (n: Node) => Value): Value => {
        switch (node.k) {
          case "field": return entity && rec ? this.value(entity, rec, node.field) : { err: "#REF!" };
          case "param": return node.name in this.params ? this.params[node.name] : { err: "#NAME?" };
          case "lookup": {
            const key = scalarOf(ev(node.key));
            if (isErr(key)) return key;
            const hit = (this.data[node.entity] ?? []).find((r) => { const v = this.value(node.entity, r, node.keyField); return v !== null && !isErr(v) && compare(v, key) === 0; });
            return hit ? this.value(node.entity, hit, node.field) : { err: "#N/A" };
          }
          case "agg": {
            const tests = (node.where as { field: string; test: Node }[]).map((w) => ({ field: w.field, test: criteria(scalarOf(ev(w.test))) }));
            const rows = (this.data[node.entity] ?? []).filter((r) => tests.every((t) => t.test(this.value(node.entity, r, t.field))));
            if (node.fn === "count") return rows.length;
            let values = rows.map((r) => this.value(node.entity, r, node.field));
            if (node.fn === "countFilled") return values.filter((x) => x !== null && x !== undefined).length;
            // As in the workbook: a value that could not be worked out makes a total of it one that cannot either.
            if (node.skipErrors) values = values.filter((x) => !isErr(x));
            else if (node.fn !== "countNumbers") { const failed = values.find(isErr); if (failed) return failed; }
            const nums = values.filter((x): x is number => typeof x === "number");
            if (node.fn === "countNumbers") return nums.length;
            if (node.fn === "sum") return nums.reduce((a, b) => a + b, 0);
            if (node.fn === "average") return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : { err: "#DIV/0!" };
            if (node.fn === "max") return nums.length ? Math.max(...nums) : 0;
            if (node.fn === "min") return nums.length ? Math.min(...nums) : 0;
            // The other statistics are the spreadsheet functions themselves, over this column of records.
            return ev({ k: "fn", name: node.fn, args: [{ k: "array", v: values.map((v) => [v]) }, ...(node.arg ? [node.arg] : [])] });
          }
          default: return { err: "#VALUE!" };
        }
      },
    };
  }
}
