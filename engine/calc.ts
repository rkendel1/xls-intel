/**
 * The calculation runtime: spreadsheet values, coercion and functions, and an evaluator over an expression tree whose
 * references are resolved by the caller. It imports nothing, so a generated application embeds this file unchanged and
 * computes with exactly the semantics Spreadsheet Intelligence verified against the workbook.
 *
 * Expression nodes: num, str, bool, err, missing, fn, bin, un, pct, plus whatever the resolver understands
 * (workbook refs and names here; fields, lookups and aggregates in a generated application).
 */
export type Scalar = number | string | boolean | null | { err: string };
export type Value = Scalar | Scalar[][];
export interface Node { k: string; [key: string]: any }
export interface Resolver {
  /** Resolve any node kind the core does not know (ref, name, field, lookup, aggregate…). */
  resolve(node: Node, ev: (n: Node) => Value): Value;
  /** Milliseconds since the epoch for TODAY()/NOW(). */
  now(): number;
}

export const isErr = (v: unknown): v is { err: string } => typeof v === "object" && v !== null && !Array.isArray(v) && "err" in (v as object);
export const err = (e: string): { err: string } => ({ err: e });
const NA = () => err("#N/A");
const VAL = () => err("#VALUE!");
const DIV0 = () => err("#DIV/0!");

export class UnsupportedFunction extends Error {
  fn: string;
  constructor(fn: string) { super(`Unsupported function ${fn}`); this.fn = fn; }
}

function first(v: Value): Scalar {
  if (Array.isArray(v)) return v[0]?.[0] ?? null;
  return v;
}
function flat(v: Value): Scalar[] { return Array.isArray(v) ? v.flat() : [v]; }

export function toNum(v: Scalar): number | { err: string } {
  if (isErr(v)) return v;
  if (v === null) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const t = v.trim();
  if (t === "") return 0;
  const n = Number(t.replace(/^\$/, "").replace(/,/g, ""));
  return Number.isFinite(n) ? n : VAL();
}
export function toStr(v: Scalar): string | { err: string } {
  if (isErr(v)) return v;
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") return fmtNum(v);
  return v;
}
function fmtNum(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toPrecision(15)));
}
function toBool(v: Scalar): boolean | { err: string } {
  if (isErr(v)) return v;
  if (v === null) return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const u = v.toUpperCase();
  if (u === "TRUE") return true;
  if (u === "FALSE") return false;
  return VAL();
}
/** Excel's comparison: numbers < text < booleans; text case-insensitively; blank equals 0, "" and FALSE. */
export function compare(a: Scalar, b: Scalar): number {
  const rank = (x: Scalar) => (typeof x === "number" ? 0 : typeof x === "string" ? 1 : typeof x === "boolean" ? 2 : -1);
  if (a === null) a = typeof b === "string" ? "" : typeof b === "boolean" ? false : 0;
  if (b === null) b = typeof a === "string" ? "" : typeof a === "boolean" ? false : 0;
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === "number" && typeof b === "number") return a === b ? 0 : a < b ? -1 : 1;
  if (typeof a === "string" && typeof b === "string") { const x = a.toLowerCase(), y = b.toLowerCase(); return x === y ? 0 : x < y ? -1 : 1; }
  return a === b ? 0 : a ? 1 : -1;
}
/** Excel rounds to 15 significant digits before rounding half away from zero. */
export function round(x: number, d: number, mode: "half" | "up" | "down" = "half"): number {
  const f = Math.pow(10, d);
  const v = Number((Math.abs(x) * f).toPrecision(15));
  const r = mode === "half" ? Math.floor(v + 0.5) : mode === "up" ? Math.ceil(v) : Math.floor(v);
  return Math.sign(x) * r / f;
}
/** Days since 1899-12-30 (the 1900 date system, as Excel serials). */
export const serialFromMs = (ms: number) => ms / 86_400_000 + 25569;
export const msFromSerial = (serial: number) => Math.round((serial - 25569) * 86_400_000);

/** A criteria test as SUMIF/COUNTIF read it: "Paid", ">5", "<>x", "a*" (wildcards), or a value. */
export function criteria(c: Scalar): (v: Scalar) => boolean {
  if (typeof c !== "string") return (v) => !isErr(v) && v !== null && compare(v, c) === 0;
  const m = /^(<=|>=|<>|<|>|=)?(.*)$/s.exec(c)!;
  const op = m[1] ?? "=";
  const raw = m[2];
  const asNum = raw.trim() !== "" && Number.isFinite(Number(raw)) ? Number(raw) : null;
  const target: Scalar = asNum ?? raw;
  if ((op === "=" || op === "<>") && typeof target === "string" && /[*?]/.test(target)) {
    const re = new RegExp(`^${target.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/~\*/g, "\u0001").replace(/~\?/g, "\u0002").replace(/\*/g, ".*").replace(/\?/g, ".").replace(/\u0001/g, "\\*").replace(/\u0002/g, "\\?")}$`, "is");
    return (v) => { const hit = typeof v === "string" && re.test(v); return op === "=" ? hit : !hit; };
  }
  return (v) => {
    if (isErr(v)) return false;
    if (op === "=" && raw === "") return v === null || v === "";
    if (op === "<>" && raw === "") return !(v === null || v === "");
    if (v === null) return op === "<>";
    if (typeof target === "number" && typeof v === "string") {
      const n = Number(v);
      if (!Number.isFinite(n) || v.trim() === "") return op === "<>";
      v = n;
    }
    if (typeof target === "number" && typeof v !== "number") return op === "<>";
    if (typeof target === "string" && typeof v !== "string") return op === "<>";
    const c2 = compare(v, target);
    switch (op) {
      case "=": return c2 === 0;
      case "<>": return c2 !== 0;
      case "<": return c2 < 0;
      case ">": return c2 > 0;
      case "<=": return c2 <= 0;
      default: return c2 >= 0;
    }
  };
}

function numbersOf(vals: Value[], countText = false): number[] | { err: string } {
  const out: number[] = [];
  for (const v of vals) {
    if (Array.isArray(v)) {
      for (const x of v.flat()) { if (isErr(x)) return x; if (typeof x === "number") out.push(x); }
    } else {
      if (isErr(v)) return v;
      const n = countText ? toNum(v) : typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : toNum(v);
      if (isErr(n)) return n;
      if (v !== null) out.push(n);
    }
  }
  return out;
}

function ifsPairs(args: Value[], startAt: number): { range: Scalar[]; test: (v: Scalar) => boolean }[] {
  const out = [];
  for (let i = startAt; i + 1 < args.length; i += 2) out.push({ range: flat(args[i]), test: criteria(first(args[i + 1])) });
  return out;
}

type Fn = (args: Value[], r: Resolver) => Value;
const FUNCTIONS: Record<string, Fn> = {
  TRUE: () => true,
  FALSE: () => false,
  SUM: (a) => { const n = numbersOf(a); return isErr(n) ? n : n.reduce((x, y) => x + y, 0); },
  MIN: (a) => { const n = numbersOf(a); return isErr(n) ? n : n.length ? Math.min(...n) : 0; },
  MAX: (a) => { const n = numbersOf(a); return isErr(n) ? n : n.length ? Math.max(...n) : 0; },
  AVERAGE: (a) => { const n = numbersOf(a); return isErr(n) ? n : n.length ? n.reduce((x, y) => x + y, 0) / n.length : DIV0(); },
  COUNT: (a) => a.flatMap(flat).filter((x) => typeof x === "number").length,
  COUNTA: (a) => a.flatMap(flat).filter((x) => x !== null && x !== "").length,
  COUNTBLANK: (a) => a.flatMap(flat).filter((x) => x === null || x === "").length,
  ABS: (a) => { const n = toNum(first(a[0])); return isErr(n) ? n : Math.abs(n); },
  INT: (a) => { const n = toNum(first(a[0])); return isErr(n) ? n : Math.floor(n); },
  MOD: (a) => { const n = toNum(first(a[0])), d = toNum(first(a[1])); if (isErr(n)) return n; if (isErr(d)) return d; return d === 0 ? DIV0() : n - d * Math.floor(n / d); },
  ROUND: (a) => rnd(a, "half"),
  ROUNDUP: (a) => rnd(a, "up"),
  ROUNDDOWN: (a) => rnd(a, "down"),
  IF: () => { throw new Error("IF is evaluated lazily"); },
  IFERROR: () => { throw new Error("IFERROR is evaluated lazily"); },
  IFNA: () => { throw new Error("IFNA is evaluated lazily"); },
  AND: (a) => { let r = true; for (const v of a.flatMap(flat)) { if (v === null) continue; const b = toBool(v); if (isErr(b)) return b; r = r && b; } return r; },
  OR: (a) => { let r = false; for (const v of a.flatMap(flat)) { if (v === null) continue; const b = toBool(v); if (isErr(b)) return b; r = r || b; } return r; },
  NOT: (a) => { const b = toBool(first(a[0])); return isErr(b) ? b : !b; },
  ISBLANK: (a) => first(a[0]) === null,
  ISNUMBER: (a) => typeof first(a[0]) === "number",
  ISTEXT: (a) => typeof first(a[0]) === "string",
  ISERROR: (a) => isErr(first(a[0])),
  ISNA: (a) => { const v = first(a[0]); return isErr(v) && v.err === "#N/A"; },
  CONCATENATE: (a) => { let s = ""; for (const v of a.flatMap(flat)) { const t = toStr(v); if (isErr(t)) return t; s += t; } return s; },
  CONCAT: (a) => FUNCTIONS.CONCATENATE(a, null as never),
  LEN: (a) => { const t = toStr(first(a[0])); return isErr(t) ? t : t.length; },
  UPPER: (a) => { const t = toStr(first(a[0])); return isErr(t) ? t : t.toUpperCase(); },
  LOWER: (a) => { const t = toStr(first(a[0])); return isErr(t) ? t : t.toLowerCase(); },
  TRIM: (a) => { const t = toStr(first(a[0])); return isErr(t) ? t : t.trim().replace(/ +/g, " "); },
  LEFT: (a) => { const t = toStr(first(a[0])); const n = a.length > 1 ? toNum(first(a[1])) : 1; if (isErr(t)) return t; if (isErr(n)) return n; return t.slice(0, n); },
  RIGHT: (a) => { const t = toStr(first(a[0])); const n = a.length > 1 ? toNum(first(a[1])) : 1; if (isErr(t)) return t; if (isErr(n)) return n; return n <= 0 ? "" : t.slice(-n); },
  MID: (a) => { const t = toStr(first(a[0])); const s = toNum(first(a[1])); const n = toNum(first(a[2])); if (isErr(t)) return t; if (isErr(s)) return s; if (isErr(n)) return n; return t.slice(s - 1, s - 1 + n); },
  VALUE: (a) => toNum(first(a[0])),
  TODAY: (_a, r) => Math.floor(serialFromMs(r.now())),
  NOW: (_a, r) => serialFromMs(r.now()),
  DATE: (a) => { const [y, m, d] = a.map((x) => toNum(first(x))); if (isErr(y)) return y; if (isErr(m)) return m; if (isErr(d)) return d; return serialFromMs(Date.UTC(y, m - 1, d)); },
  YEAR: (a) => datePart(a, (d) => d.getUTCFullYear()),
  MONTH: (a) => datePart(a, (d) => d.getUTCMonth() + 1),
  DAY: (a) => datePart(a, (d) => d.getUTCDate()),
  SUMIF: (a) => {
    const range = flat(a[0]); const test = criteria(first(a[1])); const sum = a.length > 2 ? flat(a[2]) : range;
    let s = 0; range.forEach((v, i) => { const x = sum[i]; if (test(v) && typeof x === "number") s += x; }); return s;
  },
  SUMIFS: (a) => {
    const sum = flat(a[0]); const pairs = ifsPairs(a, 1);
    let s = 0; sum.forEach((x, i) => { if (pairs.every((p) => p.test(p.range[i] ?? null)) && typeof x === "number") s += x; }); return s;
  },
  COUNTIF: (a) => flat(a[0]).filter(criteria(first(a[1]))).length,
  COUNTIFS: (a) => { const pairs = ifsPairs(a, 0); const n = pairs[0]?.range.length ?? 0; let c = 0; for (let i = 0; i < n; i++) if (pairs.every((p) => p.test(p.range[i] ?? null))) c++; return c; },
  AVERAGEIF: (a) => {
    const range = flat(a[0]); const test = criteria(first(a[1])); const vals = a.length > 2 ? flat(a[2]) : range;
    const n: number[] = []; range.forEach((v, i) => { const x = vals[i]; if (test(v) && typeof x === "number") n.push(x); });
    return n.length ? n.reduce((x, y) => x + y, 0) / n.length : DIV0();
  },
  MAXIFS: (a) => { const v = flat(a[0]); const p = ifsPairs(a, 1); const n = v.filter((x, i) => typeof x === "number" && p.every((q) => q.test(q.range[i] ?? null))) as number[]; return n.length ? Math.max(...n) : 0; },
  MINIFS: (a) => { const v = flat(a[0]); const p = ifsPairs(a, 1); const n = v.filter((x, i) => typeof x === "number" && p.every((q) => q.test(q.range[i] ?? null))) as number[]; return n.length ? Math.min(...n) : 0; },
  SUMPRODUCT: (a) => { const arrs = a.map(flat); const n = arrs[0]?.length ?? 0; let s = 0; for (let i = 0; i < n; i++) { let p = 1; for (const arr of arrs) { const x = arr[i]; p *= typeof x === "number" ? x : 0; } s += p; } return s; },
  VLOOKUP: (a) => {
    const key = first(a[0]); const table = a[1]; const col = toNum(first(a[2])); const approx = a.length > 3 ? toBool(first(a[3])) : true;
    if (isErr(key)) return key; if (isErr(col)) return col; if (isErr(approx)) return approx;
    if (!Array.isArray(table)) return NA();
    if (col < 1 || col > (table[0]?.length ?? 0)) return err("#REF!");
    const idx = lookupIndex(key, table.map((r) => r[0] ?? null), approx);
    return idx < 0 ? NA() : table[idx][col - 1] ?? null;
  },
  HLOOKUP: (a) => {
    const key = first(a[0]); const table = a[1]; const row = toNum(first(a[2])); const approx = a.length > 3 ? toBool(first(a[3])) : true;
    if (isErr(key)) return key; if (isErr(row)) return row; if (isErr(approx)) return approx;
    if (!Array.isArray(table)) return NA();
    const idx = lookupIndex(key, table[0] ?? [], approx);
    return idx < 0 ? NA() : table[row - 1]?.[idx] ?? null;
  },
  MATCH: (a) => {
    const key = first(a[0]); const arr = flat(a[1]); const type = a.length > 2 ? toNum(first(a[2])) : 1;
    if (isErr(key)) return key; if (isErr(type)) return type;
    const idx = type === 0 ? lookupIndex(key, arr, false) : lookupIndex(key, arr, true);
    return idx < 0 ? NA() : idx + 1;
  },
  INDEX: (a) => {
    const t = a[0]; const r = toNum(first(a[1] ?? 0)); const c = a.length > 2 ? toNum(first(a[2])) : 1;
    if (isErr(r)) return r; if (isErr(c)) return c;
    if (!Array.isArray(t)) return r <= 1 && c <= 1 ? t : err("#REF!");
    const rows = t.length === 1 && a.length === 2 ? t[0].map((x) => [x]) : t;
    const v = rows[(r || 1) - 1]?.[(c || 1) - 1];
    return v === undefined ? err("#REF!") : v;
  },
  XLOOKUP: (a) => {
    const key = first(a[0]); const look = flat(a[1]); const ret = flat(a[2]);
    const idx = lookupIndex(key, look, false);
    return idx < 0 ? (a.length > 3 ? first(a[3]) : NA()) : ret[idx] ?? null;
  },
};

function rnd(a: Value[], mode: "half" | "up" | "down"): Value {
  const x = toNum(first(a[0])); const d = a.length > 1 ? toNum(first(a[1])) : 0;
  if (isErr(x)) return x; if (isErr(d)) return d;
  return round(x, Math.trunc(d), mode);
}
function datePart(a: Value[], f: (d: Date) => number): Value {
  const n = toNum(first(a[0]));
  return isErr(n) ? n : f(new Date(msFromSerial(Math.floor(n))));
}
function lookupIndex(key: Scalar, arr: Scalar[], approx: boolean): number {
  if (!approx) {
    const test = typeof key === "string" && /[*?]/.test(key) ? criteria(key) : (v: Scalar) => v !== null && !isErr(v) && compare(v, key) === 0;
    return arr.findIndex((v) => test(v));
  }
  let found = -1;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (v === null || isErr(v)) continue;
    if (typeof v !== typeof key) continue;
    if (compare(v, key) <= 0) found = i; else break;
  }
  return found;
}

export const SUPPORTED_FUNCTIONS = new Set(Object.keys(FUNCTIONS));

export function evaluate(node: Node, r: Resolver): Value {
  const ev = (n: Node): Value => evaluate(n, r);
  switch (node.k) {
    case "num": return node.v;
    case "str": return node.v;
    case "bool": return node.v;
    case "err": return err(node.v);
    case "missing": return null;
    case "pct": { const v = toNum(first(ev(node.e))); return isErr(v) ? v : v / 100; }
    case "un": { const v = toNum(first(ev(node.e))); return isErr(v) ? v : node.op === "-" ? -v : v; }
    case "bin": {
      const l = first(ev(node.l)), rr = first(ev(node.r));
      if (isErr(l)) return l; if (isErr(rr)) return rr;
      switch (node.op) {
        case "&": return `${toStr(l)}${toStr(rr)}`;
        case "=": return compare(l, rr) === 0;
        case "<>": return compare(l, rr) !== 0;
        case "<": return compare(l, rr) < 0;
        case ">": return compare(l, rr) > 0;
        case "<=": return compare(l, rr) <= 0;
        case ">=": return compare(l, rr) >= 0;
      }
      const a = toNum(l), b = toNum(rr);
      if (isErr(a)) return a; if (isErr(b)) return b;
      switch (node.op) {
        case "+": return a + b;
        case "-": return a - b;
        case "*": return a * b;
        case "/": return b === 0 ? DIV0() : a / b;
        case "^": return Math.pow(a, b);
      }
      return VAL();
    }
    case "fn": {
      const name: string = node.name;
      const args: Node[] = node.args;
      if (name === "IF") {
        const c = toBool(first(ev(args[0])));
        if (isErr(c)) return c;
        if (c) return args.length > 1 ? scalarOrEmpty(ev(args[1])) : true;
        return args.length > 2 ? scalarOrEmpty(ev(args[2])) : false;
      }
      if (name === "IFS") {
        for (let i = 0; i + 1 < args.length; i += 2) { const c = toBool(first(ev(args[i]))); if (isErr(c)) return c; if (c) return ev(args[i + 1]); }
        return NA();
      }
      if (name === "IFERROR") { const v = ev(args[0]); return isErr(first(v)) ? ev(args[1]) : v; }
      if (name === "IFNA") { const v = ev(args[0]); const f = first(v); return isErr(f) && f.err === "#N/A" ? ev(args[1]) : v; }
      const f = FUNCTIONS[name];
      if (!f) throw new UnsupportedFunction(name);
      return f(args.map(ev), r);
    }
    default:
      return r.resolve(node, ev);
  }
}
const scalarOrEmpty = (v: Value): Value => (v === null ? 0 : v);

/** A scalar result as it would be stored: blank results of a formula read as 0 or "". */
export const scalarOf = (v: Value): Scalar => first(v);
