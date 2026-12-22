/**
 * Defined names: which definition a formula means, and the formula it stands for at one cell.
 *
 * A name belongs to the workbook or to one sheet. A formula sees its own sheet's names first, then the workbook's, and
 * never another sheet's unless it says so (Loan!Rate). A definition may be a constant, a range, or a formula that uses
 * other names, tables and references relative to the cell that uses the name. A name that cannot be resolved is a
 * NameProblem that says why; it is never replaced by a value.
 */
import { anchorName, FormulaSyntaxError, isExternal, mapRefs, parseFormula, walk, type Expr } from "./formula.ts";
import { rewriteStructured, type TableDef } from "./structured.ts";
import type { DefinedName } from "./types.ts";

export class NameProblem extends Error {
  /** The name whose definition is at fault, which may be one several definitions away from the formula. */
  at: string;
  constructor(at: string, why: string) { super(`the name ${at}, which ${why}`); this.at = at; }
}
export interface Host { sheet: string; row: number; col: number }
type NameNode = Extract<Expr, { k: "name" }>;
const same = (a: string | undefined, b: string | undefined) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
const tableText = (text: string) => text.replace(/"[^"]*"/g, '""');

export class Names {
  private defs: DefinedName[];
  private tables: TableDef[];
  private by = new Map<string, DefinedName[]>();
  private fixed = new Map<DefinedName, Expr>();
  constructor(defs: DefinedName[], sheets: { name: string; tables: Omit<TableDef, "sheet">[] }[]) {
    this.defs = defs;
    this.tables = sheets.flatMap((s) => s.tables.map((t) => ({ ...t, sheet: s.name })));
    for (const d of defs) { const k = d.name.toLowerCase(); this.by.set(k, [...(this.by.get(k) ?? []), d]); }
  }
  /** The definition a name means on a sheet. Undefined: Excel would show #NAME?. */
  find(name: string, host: string, qualifier?: string): DefinedName | undefined {
    if (isExternal(qualifier)) throw new NameProblem(name, "belongs to another workbook");
    const all = this.by.get(name.toLowerCase()) ?? [];
    for (const scope of [qualifier ?? host, undefined]) {
      const hits = all.filter((d) => same(d.scope, scope));
      if (hits.length > 1) throw new NameProblem(name, `is defined ${hits.length} times ${scope ? `on ${scope}` : "for the whole workbook"}`);
      if (hits.length) return hits[0];
    }
    return undefined;
  }
  /** What a definition stands for in the cell that uses it: references as that cell sees them, tables as ranges. */
  expr(d: DefinedName, host: Host, seen: DefinedName[] = []): Expr {
    if (seen.includes(d)) throw new NameProblem(d.name, `refers to itself${seen.length > 1 ? ` through ${seen.filter((x) => x !== d).map((x) => x.name).join(" and ")}` : ""}`);
    const known = this.fixed.get(d);
    if (known) return known;
    let e: Expr, text: string;
    try { text = rewriteStructured(d.ref, this.tables, { ...host, fixed: true }); } catch (x) { throw new NameProblem(d.name, `uses a table in a way SI cannot follow here (${(x as Error).message})`); }
    try { e = parseFormula(text); } catch (x) { if (!(x instanceof FormulaSyntaxError)) throw x; throw new NameProblem(d.name, `SI cannot read (=${d.ref}): ${x.message}`); }
    let moves = text !== d.ref && /#this row|\[\s*@|(^|[^\w\]])\[/i.test(tableText(d.ref));
    walk(e, (x) => {
      if ((x.k === "ref" || x.k === "name") && isExternal(x.sheet)) throw new NameProblem(d.name, `reads another workbook (${x.sheet})`);
      if (x.k === "ref" && (!x.sheet || !x.start.rowAbs || !x.start.colAbs || (x.end && (!x.end.rowAbs || !x.end.colAbs)))) moves = true;
    });
    // A name used by a definition is looked up from where the definition belongs, not from the cell.
    const scoped = mapRefs(anchorName(e, host), (x) => x, (x) => {
      if (x.sheet) return x;
      if (d.scope) return { ...x, sheet: d.scope };
      const all = this.by.get(x.name.toLowerCase()) ?? [], here = all.some((y) => y.scope && same(y.scope, host.sheet));
      if (here && all.some((y) => !y.scope)) throw new NameProblem(d.name, `uses ${x.name}, which means one thing on ${host.sheet} and another in the rest of the workbook`);
      if (here) moves = true;
      return x;
    });
    walk(scoped, (x) => { if (x.k === "name") { const next = this.find(x.name, host.sheet, x.sheet); if (next) this.expr(next, host, [...seen, d]); } });
    if (!moves && !this.uses(scoped, host).some((x) => !this.fixed.has(x))) this.fixed.set(d, scoped);
    return scoped;
  }
  private uses(e: Expr, host: Host): DefinedName[] {
    const out: DefinedName[] = [];
    walk(e, (x) => { if (x.k === "name") { const d = this.find(x.name, host.sheet, x.sheet); if (d) out.push(d); } });
    return out;
  }
  /** Everything a formula reads through its names, at any depth; and what stops it being read. */
  through(e: Expr, host: Host): { exprs: { def: DefinedName; expr: Expr }[]; problems: string[] } {
    const exprs = new Map<DefinedName, Expr>(), problems = new Set<string>();
    const go = (x: Expr) => walk(x, (n) => {
      if (n.k !== "name") return;
      try {
        const d = this.find(n.name, host.sheet, n.sheet);
        if (!d) problems.add(`the name ${n.name}, which ${this.by.has(n.name.toLowerCase()) ? `is defined only on ${this.by.get(n.name.toLowerCase())!.map((y) => y.scope).join(" and ")}` : "the workbook does not define"}`);
        else if (!exprs.has(d)) { const y = this.expr(d, host); exprs.set(d, y); go(y); }
      } catch (p) { if (!(p instanceof NameProblem)) throw p; problems.add(p.message); }
    });
    go(e);
    return { exprs: [...exprs].map(([def, expr]) => ({ def, expr })), problems: [...problems] };
  }
  /** What kind of thing each definition is, and why SI cannot use it when it cannot: for the inventory. */
  describe(d: DefinedName): Pick<DefinedName, "kind" | "problem"> {
    const host = { sheet: d.scope ?? d.sheet ?? "", row: 1, col: 1 };
    let e: Expr;
    try { this.find(d.name, d.scope ?? "", d.scope); e = this.expr(d, host); } catch (p) {
      if (!(p instanceof NameProblem)) throw p;
      // This row's cells of a table exist only where the name is used.
      if (/#this row|\[\s*@/i.test(d.ref) && /used outside|outside any table/.test(p.message)) return { kind: "formula" };
      return { kind: /another workbook/.test(p.message) ? "external" : "invalid", problem: p.message };
    }
    let broken = false, reads = false;
    walk(e, (x) => { if (x.k === "err" && x.v === "#REF!") broken = true; if (x.k === "ref" || x.k === "name" || x.k === "fn") reads = true; });
    if (broken) return { kind: "invalid", problem: `the name ${d.name}, which points at cells that no longer exist (${d.ref})` };
    return { kind: e.k === "ref" ? "range" : reads ? "formula" : "constant" };
  }
}
export type { NameNode };
