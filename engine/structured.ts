/**
 * Excel structured references (table formulas) rewritten to the ordinary references they denote, using the
 * workbook's own table definitions: `tblItems[SKU]`, `tblItems[[#This Row],[SKU]]`, `[@SKU]`, `tblRates`,
 * `tblItems[[#Headers],[SKU]:[UOM]]`, `tblItems[#All]`. The formula as written is kept for provenance; the rewrite
 * is what is parsed and evaluated, so a table formula is checked like any other. Deterministic; imports nothing.
 */
export interface TableDef { name: string; sheet: string; ref: string; columns: string[]; totalsRowCount?: number; headless?: true }

const colLetters = (n: number) => { let s = ""; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const colNum = (s: string) => [...s.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
function bounds(ref: string) {
  const m = /^\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/i.exec(ref.trim());
  if (!m) return null;
  return { c1: colNum(m[1]), r1: Number(m[2]), c2: colNum(m[3] ?? m[1]), r2: Number(m[4] ?? m[2]) };
}
const quote = (sheet: string) => `'${sheet.replace(/'/g, "''")}'`;
/** Column names in a specifier escape [ ] # ' with a leading '. */
const unescape = (s: string) => s.replace(/'([\[\]#'])/g, "$1");

export class StructuredRefError extends Error {}
/** A column's position by its name. "Actual" and "Actual " can both exist, so the exact name comes first; line breaks and
 *  runs of spaces are stored differently in the table and in the formula, so a loose match counts when only one fits. */
function columnOf(t: TableDef, name: string): number {
  const exact = (s: string) => s.replace(/_x000[ad]_/gi, "\n").replace(/\r\n?/g, "\n").toLowerCase(), loose = (s: string) => exact(s).replace(/\s+/g, " ").trim();
  const want = unescape(name), i = t.columns.findIndex((c) => exact(c) === exact(want));
  if (i >= 0) return i;
  const near = t.columns.flatMap((c, k) => (loose(c) === loose(want) ? [k] : []));
  if (near.length !== 1) throw new StructuredRefError(`Table ${t.name} has ${near.length ? `${near.length} columns called` : "no column"} ${want}`);
  return near[0];
}

/** Split "[#This Row],[A]:[B]" into its top-level bracketed items, keeping ":" ranges together. */
function items(spec: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (let i = 0; i < spec.length; i++) {
    const ch = spec[i];
    if (ch === "'" && i + 1 < spec.length) { cur += ch + spec[++i]; continue; }
    if (ch === "[") depth++;
    if (ch === "]") depth--;
    if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
const inner = (s: string) => (s.startsWith("[") && s.endsWith("]") ? s.slice(1, -1) : s);

/** The reference a table and a specifier denote, for a formula in `host`. */
function resolve(t: TableDef, spec: string | null, host: { sheet: string; row: number; fixed?: boolean }): string {
  const b = bounds(t.ref);
  if (!b) throw new StructuredRefError(`Table ${t.name} has no range`);
  const totals = t.totalsRowCount ?? 0;
  const dataR1 = b.r1 + (t.headless ? 0 : 1), dataR2 = b.r2 - totals;
  let rows: [number, number] | "this" = [dataR1, dataR2];
  let cols: [number, number] = [b.c1, b.c2];
  const colIndex = (name: string) => b.c1 + columnOf(t, name);
  if (spec !== null) {
    let parts = items(spec);
    // [@Col] / [@[Col]] / [@] : this row.
    if (parts.length === 1 && parts[0].startsWith("@")) { rows = "this"; parts = parts[0].length > 1 ? [parts[0].slice(1)] : []; }
    const special: string[] = [];
    for (const p of parts) {
      const body = inner(p);
      if (/^#(all|data|headers|totals|this row)$/i.test(body)) { special.push(body.toLowerCase()); continue; }
      const range = /^(\[.*?\]|[^:]+):(\[.*?\]|[^:]+)$/.exec(p);
      if (range && p.includes(":")) { cols = [colIndex(inner(range[1])), colIndex(inner(range[2]))]; continue; }
      const c = colIndex(body); cols = [c, c];
    }
    if (special.includes("#this row")) rows = "this";
    else if (special.includes("#all")) rows = [b.r1, b.r2];
    else if (special.includes("#headers") && special.includes("#data")) rows = [b.r1, dataR2];
    else if (special.includes("#data") && special.includes("#totals")) rows = [dataR1, b.r2];
    else if (special.includes("#headers")) rows = [b.r1, b.r1];
    else if (special.includes("#totals")) { if (!totals) throw new StructuredRefError(`Table ${t.name} has no totals row`); rows = [dataR2 + 1, b.r2]; }
  }
  const sheet = quote(t.sheet);
  if (rows === "this") {
    if (host.sheet.toLowerCase() !== t.sheet.toLowerCase() && !(host.row >= dataR1 && host.row <= dataR2)) throw new StructuredRefError(`${t.name}[#This Row] used outside the table's rows`);
    // `fixed`: written as $5 for a defined name, whose other references are still to be moved to the cell that uses it.
    const row = `${host.fixed ? "$" : ""}${host.row}`;
    return cols[0] === cols[1] ? `${sheet}!$${colLetters(cols[0])}${row}` : `${sheet}!$${colLetters(cols[0])}${row}:$${colLetters(cols[1])}${row}`;
  }
  return `${sheet}!$${colLetters(cols[0])}$${rows[0]}:$${colLetters(cols[1])}$${rows[1]}`;
}

/**
 * Rewrite every structured reference in a formula. Returns the formula unchanged when it has none.
 * Throws StructuredRefError for a table or column the workbook does not define.
 */
export function rewriteStructured(formula: string, tables: TableDef[], host: { sheet: string; row: number; col: number; fixed?: boolean }): string {
  if (!formula.includes("[") && !tables.some((t) => new RegExp(`\\b${t.name}\\b`, "i").test(formula))) return formula;
  const byName = new Map(tables.map((t) => [t.name.toLowerCase(), t]));
  const own = tables.find((t) => { const b = bounds(t.ref); return b && t.sheet.toLowerCase() === host.sheet.toLowerCase() && host.row >= b.r1 && host.row <= b.r2 && host.col >= b.c1 && host.col <= b.c2; });
  let out = "";
  let i = 0;
  const s = formula;
  const bracketEnd = (from: number) => {
    let depth = 0;
    for (let j = from; j < s.length; j++) {
      if (s[j] === "'" ) { j++; continue; }
      if (s[j] === "[") depth++;
      else if (s[j] === "]") { depth--; if (depth === 0) return j; }
    }
    throw new StructuredRefError("Unbalanced [ in a structured reference");
  };
  while (i < s.length) {
    const ch = s[i];
    if (ch === '"') { const j = s.indexOf('"', i + 1); let k = j; while (k >= 0 && s[k + 1] === '"') k = s.indexOf('"', k + 2); const end = k < 0 ? s.length - 1 : k; out += s.slice(i, end + 1); i = end + 1; continue; }
    if (ch === "'") { let j = i + 1; while (j < s.length && !(s[j] === "'" && s[j + 1] !== "'")) j += s[j] === "'" ? 2 : 1; out += s.slice(i, j + 1); i = j + 1; continue; }
    // "[1]Sheet1!A1", "[0]!Name": a workbook, not a table's column.
    const book = ch === "[" ? /^\[\d+\][^!'"(),\[\]]*!/.exec(s.slice(i)) : null;
    if (book) { out += book[0]; i += book[0].length; continue; }
    const word = /^[A-Za-z_\\][A-Za-z0-9_.\\]*/.exec(s.slice(i));
    if (word) {
      const name = word[0];
      const after = s[i + name.length];
      const prev = out.trimEnd().slice(-1);
      const t = byName.get(name.toLowerCase());
      if (t && after === "[" && prev !== "!") {
        const end = bracketEnd(i + name.length);
        out += resolve(t, s.slice(i + name.length + 1, end), host);
        i = end + 1; continue;
      }
      if (t && after !== "(" && after !== "!" && prev !== "!") { out += resolve(t, null, host); i += name.length; continue; }
      out += name; i += name.length; continue;
    }
    if (ch === "[") {
      // A bare [Col] or [@Col] refers to the table the formula sits in.
      if (!own) throw new StructuredRefError("A table reference without a table name, outside any table");
      const end = bracketEnd(i);
      out += resolve(own, s.slice(i + 1, end), host);
      i = end + 1; continue;
    }
    out += ch; i++;
  }
  return out;
}
