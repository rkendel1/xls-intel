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
  /** The reference a name, or a reference given as text (INDIRECT), stands for; null when it stands for something else.
   *  Only a workbook check provides it; elsewhere there are no references. */
  refer?(what: Node | string): Node | { err: string } | null;
  /** The populated cells of a reference, row by row, with what SUBTOTAL and AGGREGATE need to know about each. */
  cells?(ref: Node): CellFact[] | { err: string };
  /** The cell being worked out, for ROW() and COLUMN(). */
  at?: { row: number; col: number };
  /** An array formula, or an argument that takes arrays: a range stays a range instead of meaning the cell of it that
   *  is in the formula's own row or column. */
  whole?: true;
  /**
   * Whose function semantics apply where Excel and Google Sheets differ (SORT's arguments). A Google Sheets export
   * keeps Google's own formulas, so its cells are evaluated with Google's semantics; everything else is Excel's.
   */
  dialect?: "google-sheets";
}

/** `subtotal`: its formula uses SUBTOTAL or AGGREGATE. `row`: hidden by hand, left out by a filter, or one of the two. */
export interface CellFact { v: Scalar; subtotal?: true; row?: "hidden" | "filtered" | "unclear" }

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
  if (t === "") return VAL();
  const n = Number(t.replace(/^\$/, "").replace(/,/g, ""));
  if (Number.isFinite(n)) return n;
  // Excel reads "Jan 1" or "9:30" as a date or time, in the workbook's language and year: that is not worked out here.
  if (/\d/.test(t) && (/^\W*(\d+\W*)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\W*(\d+\W*){0,2}$/i.test(t) || /^(\d{4}|0?\d|1[0-2])([/\-.])\d{1,2}(\2\d{1,4})?$/.test(t) || /^\d{1,2}:\d{2}(:\d{2})?(\s*[ap]m)?$/i.test(t))) throw new UnsupportedFunction("text read as a date or time");
  return VAL();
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
  // Excel compares what it shows of a number, 15 significant digits: 0.1+0.2 equals 0.3.
  if (typeof a === "number" && typeof b === "number") return a === b || Number(a.toPrecision(15)) === Number(b.toPrecision(15)) ? 0 : a < b ? -1 : 1;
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
    if (raw === "") return false;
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
  // Empty text is something in a cell: Excel counts it (a formula that shows nothing).
  COUNTA: (a) => a.flatMap(flat).filter((x) => x !== null).length,
  PRODUCT: (a) => stat(a, (n) => (n.length ? n.reduce((x, y) => x * y, 1) : 0)),
  STDEV: (a) => stat(a, (n) => (n.length > 1 ? Math.sqrt(squares(n) / (n.length - 1)) : DIV0())),
  "STDEV.S": (a, r) => FUNCTIONS.STDEV(a, r),
  STDEVP: (a) => stat(a, (n) => (n.length ? Math.sqrt(squares(n) / n.length) : DIV0())),
  "STDEV.P": (a, r) => FUNCTIONS.STDEVP(a, r),
  VAR: (a) => stat(a, (n) => (n.length > 1 ? squares(n) / (n.length - 1) : DIV0())),
  "VAR.S": (a, r) => FUNCTIONS.VAR(a, r),
  VARP: (a) => stat(a, (n) => (n.length ? squares(n) / n.length : DIV0())),
  "VAR.P": (a, r) => FUNCTIONS.VARP(a, r),
  MEDIAN: (a) => stat(a, (n) => { const x = [...n].sort((p, q) => p - q), m = x.length >> 1; return !x.length ? err("#NUM!") : x.length % 2 ? x[m] : (x[m - 1] + x[m]) / 2; }),
  // The value that occurs most often; #N/A when none occurs twice. Of several, Excel shows the one that comes first and
  // LibreOffice the lowest: when those differ, which one it is stays unknown.
  MODE: (a) => stat(a, (n) => { const uses = new Map<number, number>(); for (const x of n) uses.set(x, (uses.get(x) ?? 0) + 1); const most = Math.max(0, ...uses.values()), top = [...uses].filter(([, c]) => c === most).map(([x]) => x); if (most < 2) return NA(); if (Math.min(...top) !== top[0]) throw new UnsupportedFunction("MODE where several values are equally frequent"); return top[0]; }),
  "MODE.SNGL": (a, r) => FUNCTIONS.MODE(a, r),
  PERCENTILE: (a) => percentile(a, false),
  "PERCENTILE.INC": (a) => percentile(a, false),
  "PERCENTILE.EXC": (a) => percentile(a, true),
  QUARTILE: (a) => quartile(a, false),
  "QUARTILE.INC": (a) => quartile(a, false),
  "QUARTILE.EXC": (a) => quartile(a, true),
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
    // -1: the list goes from high to low, and the last value that is not below the key counts.
    if (type < 0) { let at = 0; for (const [i, v] of arr.entries()) { if (v === null || isErr(v) || typeof v !== typeof key) continue; if (compare(v, key) < 0) break; at = i + 1; } return at || NA(); }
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
  DATEDIF: (a) => {
    const s0 = toNum(first(a[0])), e0 = toNum(first(a[1])), u = toStr(first(a[2]));
    if (isErr(s0)) return s0; if (isErr(e0)) return e0; if (isErr(u)) return u;
    if (s0 > e0) return err("#NUM!");
    const s = new Date(msFromSerial(Math.floor(s0))), e = new Date(msFromSerial(Math.floor(e0)));
    let months = (e.getUTCFullYear() - s.getUTCFullYear()) * 12 + e.getUTCMonth() - s.getUTCMonth();
    if (e.getUTCDate() < s.getUTCDate()) months--;
    switch (u.toUpperCase()) {
      case "Y": return Math.floor(months / 12);
      case "M": return months;
      case "D": return Math.floor(e0) - Math.floor(s0);
      case "YM": return months % 12;
      case "MD": { const back = new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() - (e.getUTCDate() < s.getUTCDate() ? 1 : 0), s.getUTCDate())); return Math.round((e.getTime() - back.getTime()) / 86_400_000); }
      case "YD": { let ann = Date.UTC(e.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()); if (ann > e.getTime()) ann = Date.UTC(e.getUTCFullYear() - 1, s.getUTCMonth(), s.getUTCDate()); return Math.round((e.getTime() - ann) / 86_400_000); }
    }
    return err("#NUM!");
  },
  CEILING: (a) => multiple(a, Math.ceil),
  FLOOR: (a) => multiple(a, Math.floor),
  EOMONTH: (a) => { const d = toNum(first(a[0])), m = toNum(first(a[1])); if (isErr(d)) return d; if (isErr(m)) return m; const t = new Date(msFromSerial(Math.floor(d))); return serialFromMs(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + Math.trunc(m) + 1, 0)); },
  EDATE: (a) => { const d = toNum(first(a[0])), m = toNum(first(a[1])); if (isErr(d)) return d; if (isErr(m)) return m; const t = new Date(msFromSerial(Math.floor(d))); const y = t.getUTCFullYear(), mo = t.getUTCMonth() + Math.trunc(m); const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate(); return serialFromMs(Date.UTC(y, mo, Math.min(t.getUTCDate(), last))); },
  WEEKDAY: (a) => {
    const d = toNum(first(a[0])), type = a.length > 1 ? toNum(first(a[1])) : 1; if (isErr(d)) return d; if (isErr(type)) return type;
    const dow = new Date(msFromSerial(Math.floor(d))).getUTCDay(); // 0 = Sunday
    if (type === 1 || type === 17) return dow + 1;
    if (type === 2 || type === 11) return ((dow + 6) % 7) + 1;
    if (type === 3) return (dow + 6) % 7;
    if (type >= 12 && type <= 16) return ((dow - (type - 10) + 7) % 7) + 1;
    return err("#NUM!");
  },
  WORKDAY: (a) => {
    const start = toNum(first(a[0])), days = toNum(first(a[1])); if (isErr(start)) return start; if (isErr(days)) return days;
    const hol = holidays(a[2]); if (isErr(hol)) return hol;
    let d = Math.floor(start), left = Math.trunc(days); const step = left < 0 ? -1 : 1;
    while (left !== 0) { d += step; if (isWorkday(d, hol)) left -= step; }
    return d;
  },
  NETWORKDAYS: (a) => {
    const s0 = toNum(first(a[0])), e0 = toNum(first(a[1])); if (isErr(s0)) return s0; if (isErr(e0)) return e0;
    const hol = holidays(a[2]); if (isErr(hol)) return hol;
    const [lo, hi, sign] = s0 <= e0 ? [Math.floor(s0), Math.floor(e0), 1] : [Math.floor(e0), Math.floor(s0), -1];
    let n = 0; for (let d = lo; d <= hi; d++) if (isWorkday(d, hol)) n++;
    return sign * n;
  },
  AVERAGEIFS: (a) => { const v = flat(a[0]); const p = ifsPairs(a, 1); const n = v.filter((x, i) => typeof x === "number" && p.every((q) => q.test(q.range[i] ?? null))) as number[]; return n.length ? n.reduce((x, y) => x + y, 0) / n.length : DIV0(); },
  SORT: (a, r) => (r?.dialect === "google-sheets" ? googleSort(a) : excelSort(a)),
  SORTBY: (a) => sortBy(a),
  SMALL: (a) => kth(a, (x, y) => x - y),
  LARGE: (a) => kth(a, (x, y) => y - x),
  FIND: (a) => findText(a, true),
  SEARCH: (a) => findText(a, false),
  SUBSTITUTE: (a) => {
    const t = toStr(first(a[0])), o = toStr(first(a[1])), n = toStr(first(a[2])); if (isErr(t)) return t; if (isErr(o)) return o; if (isErr(n)) return n;
    if (a.length > 3) { const k = toNum(first(a[3])); if (isErr(k)) return k; let i = -1; for (let c = 0; c < k; c++) { i = t.indexOf(o, i + 1); if (i < 0) return t; } return t.slice(0, i) + n + t.slice(i + o.length); }
    return o === "" ? t : t.split(o).join(n);
  },
  TEXT: (a) => { const v = first(a[0]), f = toStr(first(a[1])); if (isErr(v)) return v; if (isErr(f)) return f; return formatText(v, f); },
  FREQUENCY: (a) => {
    // Each value counts in the smallest bin at or above it; values above every bin count in one extra element.
    const data = numbersOf([a[0]]), bins = numbersOf([a[1]]); if (isErr(data)) return data; if (isErr(bins)) return bins;
    const order = bins.map((b, i) => ({ b, i })).sort((x, y) => x.b - y.b);
    const out = new Array(bins.length + 1).fill(0);
    for (const x of data) { const hit = order.find((o) => x <= o.b); out[hit ? hit.i : bins.length]++; }
    return out.map((n) => [n]);
  },
  XLOOKUP: (a) => {
    const key = first(a[0]); const look = flat(a[1]); const ret = flat(a[2]);
    const idx = lookupIndex(key, look, false);
    return idx < 0 ? (a.length > 3 ? first(a[3]) : NA()) : ret[idx] ?? null;
  },
};

const stat = (a: Value[], f: (n: number[]) => Value): Value => { const n = numbersOf(a); return isErr(n) ? n : f(n); };
/** The sum of squared distances from the average. */
const squares = (n: number[]) => { const mean = n.reduce((x, y) => x + y, 0) / n.length; return n.reduce((x, y) => x + (y - mean) ** 2, 0); };
function percentile(a: Value[], exclusive: boolean, share = toNum(first(a[1] ?? null))): Value {
  const n = numbersOf([a[0]]); if (isErr(n)) return n; if (isErr(share)) return share;
  if (!n.length || share < 0 || share > 1) return err("#NUM!");
  n.sort((x, y) => x - y);
  const at = exclusive ? share * (n.length + 1) - 1 : share * (n.length - 1);
  if (at < 0 || at > n.length - 1) return err("#NUM!");
  const lo = Math.floor(at);
  return lo === at ? n[lo] : n[lo] + (at - lo) * (n[lo + 1] - n[lo]);
}
function quartile(a: Value[], exclusive: boolean): Value {
  const q = toNum(first(a[1] ?? null)); if (isErr(q)) return q;
  const k = Math.trunc(q);
  return k < (exclusive ? 1 : 0) || k > (exclusive ? 3 : 4) ? err("#NUM!") : percentile(a, exclusive, k / 4);
}

// ---- SUBTOTAL and AGGREGATE ------------------------------------------------------------------------------------------
/** What each function number works out. SUBTOTAL has 1 to 11 (and 101 to 111); AGGREGATE has all of them. */
export const SUBTOTALS = ["AVERAGE", "COUNT", "COUNTA", "MAX", "MIN", "PRODUCT", "STDEV", "STDEVP", "SUM", "VAR", "VARP", "MEDIAN", "MODE", "LARGE", "SMALL", "PERCENTILE.INC", "QUARTILE.INC", "PERCENTILE.EXC", "QUARTILE.EXC"];
/** What one call works out and leaves out, read from its first arguments; null when Excel gives #VALUE! for them. */
export function subtotalOf(name: string, code: number, option = 0): { fn: string; skipsHidden: boolean; skipsErrors: boolean; skipsSubtotals: boolean } | null {
  code = Math.trunc(code); option = Math.trunc(option);
  if (name === "SUBTOTAL") {
    const n = code > 100 ? code - 100 : code;
    return n >= 1 && n <= 11 ? { fn: SUBTOTALS[n - 1], skipsHidden: code > 100, skipsErrors: false, skipsSubtotals: true } : null;
  }
  if (code < 1 || code > 19 || option < 0 || option > 7) return null;
  return { fn: SUBTOTALS[code - 1], skipsHidden: option % 2 === 1, skipsErrors: option % 4 >= 2, skipsSubtotals: option < 4 };
}
/**
 * SUBTOTAL(number, range, …) and AGGREGATE(number, option, range, …), as Excel works them out:
 *   - cells that are themselves worked out with either function are left out, so a grand total does not count twice;
 *   - rows a filter leaves out never count; rows hidden by hand count for 1 to 11 and not for 101 to 111;
 *   - hidden columns make no difference.
 * A saved workbook does not always say whether a row was hidden by hand or by a filter. Where that decides the result,
 * it is not worked out: UnsupportedFunction says so, and the result stays unknown.
 */
function subtotal(name: string, args: Node[], r: Resolver, ev: (n: Node) => Value): Value {
  if (!r.cells) throw new UnsupportedFunction(name);
  const lead = name === "SUBTOTAL" ? 1 : 2, codes: number[] = [];
  for (const a of args.slice(0, lead)) { const n = toNum(first(ev(a))); if (isErr(n)) return n; codes.push(n); }
  const how = subtotalOf(name, codes[0], codes[1]);
  if (!how || args.length <= lead) return VAL();
  const ranked = name === "AGGREGATE" && Math.trunc(codes[0]) >= 14, ranges = ranked ? args.slice(lead, lead + 1) : args.slice(lead), kept: Scalar[] = [];
  for (const a of ranges) {
    const ref = asRef(a, r, ev);
    if (isErr(ref)) return ref;
    // Only the numbered forms that take a k also take an array worked out on the spot; the others need cells.
    if (!ref) { if (!ranked) return VAL(); kept.push(...flat(evaluate(a, { ...r, whole: true }))); continue; }
    const cells = r.cells(ref);
    if (isErr(cells)) return cells;
    for (const c of cells) {
      if (how.skipsSubtotals && c.subtotal) continue;
      if (c.row && how.skipsHidden) continue;
      if (c.row === "filtered" && name === "SUBTOTAL") continue;
      if (c.row === "unclear" || (c.row === "filtered" && name === "AGGREGATE")) throw new UnsupportedFunction(`${name} over rows hidden while a filter is on`);
      kept.push(c.v);
    }
  }
  const values = [(how.skipsErrors ? kept.filter((v) => !isErr(v)) : kept).map((v) => [v])];
  if (!ranked) return FUNCTIONS[how.fn](values, r);
  const failed = kept.find(isErr); if (failed && !how.skipsErrors) return failed;
  return args.length < 4 ? VAL() : FUNCTIONS[how.fn]([...values, ev(args[3])], r);
}
/** The cells an expression stands for (Excel's functions of references), or null when it is a value. */
function asRef(e: Node, r: Resolver, ev: (n: Node) => Value): Node | { err: string } | null {
  if (e.k === "ref") return e;
  if (e.k === "name") { const x = r.refer?.(e) ?? null; return !x || isErr(x) ? x : asRef(x, r, ev); }
  if (e.k === "range") {
    // Everything between the two, whichever way round they are.
    const [a, b] = [asRef(e.l, r, ev), asRef(e.r, r, ev)];
    if (!a || !b) return err("#VALUE!");
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    if (a.sheet && b.sheet && a.sheet.toLowerCase() !== b.sheet.toLowerCase()) return err("#REF!");
    const ends = [a.start, a.end ?? a.start, b.start, b.end ?? b.start], part = (f: (...n: number[]) => number) => ({ row: f(...ends.map((x) => x.row)), col: f(...ends.map((x) => x.col)), rowAbs: true, colAbs: true });
    const sheet = a.sheet ?? b.sheet;
    return { k: "ref", ...(sheet ? { sheet } : {}), start: part(Math.min), end: part(Math.max) };
  }
  if (e.k === "fn" && e.name === "IF" && e.args.length > 1) {
    const c = first(ev(e.args[0])), yes = isErr(c) ? c : toBool(c), then = isErr(yes) ? null : yes ? e.args[1] : e.args[2];
    return then ? asRef(then, r, ev) : null;
  }
  if (e.k !== "fn") return null;
  const num = (a: Node | undefined, otherwise: number) => (!a || a.k === "missing" ? otherwise : toNum(first(ev(a))));
  const make = (of: Node, row: number, col: number, h: number, w: number): Node | { err: string } => {
    if (row < 1 || col < 1 || h < 1 || w < 1) return err("#REF!");
    const part = (rr: number, cc: number) => ({ row: rr, col: cc, rowAbs: true, colAbs: true });
    return { k: "ref", ...(of.sheet ? { sheet: of.sheet } : {}), start: part(row, col), ...(h > 1 || w > 1 ? { end: part(row + h - 1, col + w - 1) } : {}) };
  };
  if (e.name === "INDIRECT") {
    if (!r.refer) throw new UnsupportedFunction("INDIRECT");
    const t = toStr(first(ev(e.args[0]))); if (isErr(t)) return t;
    const x = r.refer(t); return x && !isErr(x) ? asRef(x, r, ev) ?? err("#REF!") : x ?? err("#REF!");
  }
  if (e.name !== "OFFSET" && e.name !== "INDEX") return null;
  const of = e.args[0] ? asRef(e.args[0], r, ev) : null;
  if (!of || isErr(of)) return of;
  const h0 = of.end ? of.end.row - of.start.row + 1 : 1, w0 = of.end ? of.end.col - of.start.col + 1 : 1;
  if (e.name === "OFFSET") {
    const [dr, dc, h, w] = [num(e.args[1], 0), num(e.args[2], 0), num(e.args[3], h0), num(e.args[4], w0)];
    for (const x of [dr, dc, h, w]) if (isErr(x)) return x;
    const [a, b, c, d] = [dr, dc, h, w].map((x) => Math.trunc(x as number));
    return make(of, of.start.row + a, of.start.col + b, c, d);
  }
  // INDEX(range, row, column): a 0 or an empty argument is the whole row or column. One line takes one position.
  let row = num(e.args[1], 0), col = num(e.args[2], 0);
  if (isErr(row)) return row; if (isErr(col)) return col;
  if (e.args.length === 2 && h0 === 1) [row, col] = [0, row];
  if (row > h0 || col > w0) return err("#REF!");
  return make(of, of.start.row + (row ? row - 1 : 0), of.start.col + (col ? col - 1 : 0), row ? 1 : h0, col ? 1 : w0);
}

/** CEILING/FLOOR(number, significance): to a multiple of significance (Excel: a negative significance with a positive number is #NUM!). */
function multiple(a: Value[], f: (x: number) => number): Value {
  const n = toNum(first(a[0])), sig = a.length > 1 ? toNum(first(a[1])) : 1;
  if (isErr(n)) return n; if (isErr(sig)) return sig;
  if (sig === 0) return 0;
  if (n > 0 && sig < 0) return err("#NUM!");
  const q = Number((n / sig).toPrecision(15));
  return f(q) * sig;
}
function holidays(v: Value | undefined): Set<number> | { err: string } {
  const out = new Set<number>();
  if (v === undefined) return out;
  for (const x of flat(v)) { if (x === null || x === "") continue; const n = toNum(x); if (isErr(n)) return n; out.add(Math.floor(n)); }
  return out;
}
const isWorkday = (d: number, hol: Set<number>) => { const dow = new Date(msFromSerial(d)).getUTCDay(); return dow !== 0 && dow !== 6 && !hol.has(d); };
function kth(a: Value[], order: (x: number, y: number) => number): Value {
  const k = toNum(first(a[1])); if (isErr(k)) return k;
  const n = flat(a[0]).filter((x): x is number => typeof x === "number").sort(order);
  return k >= 1 && k <= n.length ? n[Math.trunc(k) - 1] : err("#NUM!");
}
// ---- Sorting (SORT, SORTBY) ----------------------------------------------------------------------------------------
// Rows are reordered by their keys in turn; equal keys keep their original order (both spreadsheets sort stably).
// Within one direction values order as the comparison operators do (numbers, then text without regard to case, then
// TRUE/FALSE); blanks and then errors go last in either direction, as both spreadsheets place them.
const matrix = (v: Value): Scalar[][] => (Array.isArray(v) ? v : [[v]]);
const transpose = (m: Scalar[][]): Scalar[][] => (m[0] ?? []).map((_, j) => m.map((row) => row[j] ?? null));
function sortOrder(a: Scalar, b: Scalar, desc: boolean): number {
  const tail = (x: Scalar) => (x === null || x === "" ? 2 : isErr(x) ? 1 : 0);
  const ta = tail(a), tb = tail(b);
  if (ta || tb) return ta - tb;
  const c = compare(a, b);
  return desc ? -c : c;
}
type SortKey = { values: Scalar[]; desc: boolean };
function sortRows(rows: Scalar[][], keys: SortKey[]): Scalar[][] {
  const idx = rows.map((_, i) => i);
  idx.sort((i, j) => { for (const k of keys) { const c = sortOrder(k.values[i] ?? null, k.values[j] ?? null, k.desc); if (c) return c; } return i - j; });
  return idx.map((i) => rows[i]);
}
/** A key given as a range or array beside the data: one value per row (a single column or a single row). */
function keyValues(v: Value, n: number): Scalar[] | null {
  const m = matrix(v);
  if (m.length === n && m.every((row) => row.length === 1)) return m.map((row) => row[0]);
  if (m.length === 1 && m[0].length === n) return m[0];
  return null;
}
/** Excel: SORT(array, [sort_index], [sort_order], [by_col]); sort_order is 1 (ascending) or -1 (descending). */
function excelSort(a: Value[]): Value {
  const byCol = a.length > 3 && a[3] !== null ? toBool(first(a[3])) : false; if (isErr(byCol)) return byCol;
  const data = byCol ? transpose(matrix(a[0])) : matrix(a[0]);
  const idx = a.length > 1 && a[1] !== null ? flat(a[1]) : [1];
  const ord = a.length > 2 && a[2] !== null ? flat(a[2]) : [1];
  const keys: SortKey[] = [];
  for (let i = 0; i < idx.length; i++) {
    const k = toNum(idx[i]); if (isErr(k)) return k;
    const o = toNum(ord[Math.min(i, ord.length - 1)] ?? 1); if (isErr(o)) return o;
    const col = Math.trunc(k);
    if (col < 1 || col > (data[0]?.length ?? 0) || (o !== 1 && o !== -1)) return VAL();
    keys.push({ values: data.map((row) => row[col - 1] ?? null), desc: o === -1 });
  }
  const out = sortRows(data, keys);
  return byCol ? transpose(out) : out;
}
/**
 * Google Sheets: SORT(range, sort_column, is_ascending, [sort_column2, is_ascending2, …]). A sort column is a column
 * number within range or a range of its own beside it; is_ascending is TRUE/FALSE (any non-zero number is TRUE).
 * With the range alone it sorts by the first column, ascending.
 */
function googleSort(a: Value[]): Value {
  const data = matrix(a[0]);
  const keys: SortKey[] = [];
  if (a.length === 1) keys.push({ values: data.map((row) => row[0] ?? null), desc: false });
  for (let i = 1; i < a.length; i += 2) {
    const asc = i + 1 < a.length && a[i + 1] !== null ? toBool(first(a[i + 1])) : true; if (isErr(asc)) return asc;
    const spec = a[i];
    if (Array.isArray(spec) && spec.flat().length > 1) {
      const values = keyValues(spec, data.length); if (!values) return VAL();
      keys.push({ values, desc: !asc });
      continue;
    }
    const k = toNum(first(spec)); if (isErr(k)) return k;
    const col = Math.trunc(k);
    if (col < 1 || col > (data[0]?.length ?? 0)) return VAL();
    keys.push({ values: data.map((row) => row[col - 1] ?? null), desc: !asc });
  }
  return sortRows(data, keys);
}
/** Excel: SORTBY(array, by_array1, [sort_order1], …): rows by keys of the same height, or columns by keys of the same width. */
function sortBy(a: Value[]): Value {
  const data = matrix(a[0]);
  if (a.length < 2) return VAL();
  const firstKey = matrix(a[1]);
  const byCol = firstKey.length === 1 && firstKey[0].length > 1 && firstKey[0].length === (data[0]?.length ?? 0) && data.length !== firstKey[0].length;
  const rows = byCol ? transpose(data) : data;
  const keys: SortKey[] = [];
  for (let i = 1; i < a.length; i += 2) {
    const values = keyValues(a[i], rows.length); if (!values) return VAL();
    const o = i + 1 < a.length && a[i + 1] !== null ? toNum(first(a[i + 1])) : 1; if (isErr(o)) return o;
    if (o !== 1 && o !== -1) return VAL();
    keys.push({ values, desc: o === -1 });
  }
  const out = sortRows(rows, keys);
  return byCol ? transpose(out) : out;
}
function findText(a: Value[], exact: boolean): Value {
  const needle = toStr(first(a[0])), hay = toStr(first(a[1])), start = a.length > 2 ? toNum(first(a[2])) : 1;
  if (isErr(needle)) return needle; if (isErr(hay)) return hay; if (isErr(start)) return start;
  if (start < 1 || start > hay.length + 1) return VAL();
  let i: number;
  if (exact) i = hay.indexOf(needle, start - 1);
  else {
    const re = new RegExp(needle.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/~\*/g, "\u0001").replace(/~\?/g, "\u0002").replace(/\*/g, ".*").replace(/\?/g, ".").replace(/\u0001/g, "\\*").replace(/\u0002/g, "\\?"), "is");
    const m = re.exec(hay.slice(start - 1)); i = m ? m.index + start - 1 : -1;
  }
  return i < 0 ? VAL() : i + 1;
}
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/**
 * TEXT for the formats business workbooks use: dates (d dd ddd dddd m mm mmm mmmm yy yyyy, with literals),
 * numbers (0, 0.00, #,##0, #,##0.00, 0%, 0.0%) and "@". Anything else is refused as unsupported rather than guessed.
 */
export function formatText(v: Scalar, f: string): Scalar {
  const fmt = f.replace(/\\(.)/g, "\u0000$1");
  if (/h|s|am\/pm/i.test(fmt.replace(/"[^"]*"|\u0000./g, ""))) throw new UnsupportedFunction(`TEXT format "${f}"`);
  if (fmt === "@") { const t = toStr(v); return t; }
  // Text that is not a number is returned as it is (Excel and LibreOffice agree).
  if (typeof v === "string" && isErr(toNum(v))) return v;
  if (/[dmy]/i.test(fmt.replace(/"[^"]*"/g, "")) && !/[0#]/.test(fmt)) {
    const n = toNum(v); if (isErr(n)) return n;
    const d = new Date(msFromSerial(Math.floor(n)));
    const parts = { d: d.getUTCDate(), m: d.getUTCMonth(), y: d.getUTCFullYear(), w: d.getUTCDay() };
    return fmt.replace(/"([^"]*)"|\u0000(.)|yyyy|yy|mmmm|mmm|mm|m|dddd|ddd|dd|d/gi, (tok, lit, esc) => {
      if (lit !== undefined) return lit;
      if (esc !== undefined) return esc;
      switch (tok.toLowerCase()) {
        case "yyyy": return String(parts.y);
        case "yy": return String(parts.y % 100).padStart(2, "0");
        case "mmmm": return MONTH_NAMES[parts.m];
        case "mmm": return MONTH_NAMES[parts.m].slice(0, 3);
        case "mm": return String(parts.m + 1).padStart(2, "0");
        case "m": return String(parts.m + 1);
        case "dddd": return DAY_NAMES[parts.w];
        case "ddd": return DAY_NAMES[parts.w].slice(0, 3);
        case "dd": return String(parts.d).padStart(2, "0");
        default: return String(parts.d);
      }
    });
  }
  const m = /^(#,##)?0(?:\.(0+))?(%)?$/.exec(fmt);
  if (m) {
    let n = toNum(v); if (isErr(n)) return n;
    if (m[3]) n *= 100;
    const dp = m[2]?.length ?? 0;
    const r = round(n, dp);
    let [int, frac] = Math.abs(r).toFixed(dp).split(".");
    if (m[1]) int = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return `${r < 0 ? "-" : ""}${int}${frac ? `.${frac}` : ""}${m[3] ? "%" : ""}`;
  }
  throw new UnsupportedFunction(`TEXT format "${f}"`);
}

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

/** Functions of values (FUNCTIONS) and of references (evaluated from the reference itself). INDIRECT needs a resolver that reads references from text. */
export const SUPPORTED_FUNCTIONS = new Set([...Object.keys(FUNCTIONS), "ROW", "COLUMN", "ROWS", "COLUMNS", "OFFSET", "INDIRECT", "SUBTOTAL", "AGGREGATE"]);

const isArray = (v: Value): v is Scalar[][] => Array.isArray(v);
function binary(op: string, l: Scalar, rr: Scalar): Scalar {
  if (isErr(l)) return l; if (isErr(rr)) return rr;
  switch (op) {
    case "&": { const a = toStr(l), b = toStr(rr); if (isErr(a)) return a; if (isErr(b)) return b; return `${a}${b}`; }
    case "=": return compare(l, rr) === 0;
    case "<>": return compare(l, rr) !== 0;
    case "<": return compare(l, rr) < 0;
    case ">": return compare(l, rr) > 0;
    case "<=": return compare(l, rr) <= 0;
    case ">=": return compare(l, rr) >= 0;
  }
  const a = toNum(l), b = toNum(rr);
  if (isErr(a)) return a; if (isErr(b)) return b;
  switch (op) {
    case "+": return a + b;
    case "-": return a - b;
    case "*": return a * b;
    case "/": return b === 0 ? DIV0() : a / b;
    case "^": return Math.pow(a, b);
  }
  return VAL();
}
/** Functions of single values: applied element by element when an argument is a range. */
const ELEMENTWISE = new Set(["ABS", "INT", "MOD", "ROUND", "ROUNDUP", "ROUNDDOWN", "CEILING", "FLOOR", "NOT", "ISBLANK", "ISNUMBER", "ISTEXT", "ISERROR", "ISNA", "LEN", "UPPER", "LOWER", "TRIM", "LEFT", "RIGHT", "MID", "VALUE", "YEAR", "MONTH", "DAY", "WEEKDAY", "EOMONTH", "EDATE", "TEXT", "FIND", "SEARCH", "SUBSTITUTE", "DATE"]);
/** Functions that treat what a cell holds differently from a value typed into the formula, and the nodes that are cells. */
const OF_CELLS = new Set(["SUM", "AVERAGE", "MIN", "MAX", "PRODUCT", "COUNT", "MEDIAN", "MODE", "MODE.SNGL", "STDEV", "STDEV.S", "STDEVP", "STDEV.P", "VAR", "VAR.S", "VARP", "VAR.P", "AND", "OR"]), CELL_NODES = new Set(["ref", "name", "field", "param", "lookup"]);
/** Which arguments are single lookup values or criteria (lifted when given an array). */
const LIFT_ARGS: Record<string, (n: number) => number[]> = {
  MATCH: () => [0],
  VLOOKUP: () => [0],
  COUNTIF: () => [1],
  SUMIF: () => [1],
  AVERAGEIF: () => [1],
  COUNTIFS: (n) => Array.from({ length: Math.floor(n / 2) }, (_, k) => 2 * k + 1),
  SUMIFS: (n) => Array.from({ length: Math.floor((n - 1) / 2) }, (_, k) => 2 * k + 2),
};
function liftN(vals: Value[], f: (xs: Scalar[]) => Scalar): Value {
  const ms = vals.map((v) => (isArray(v) ? v : [[v]]));
  const rows = Math.max(...ms.map((m) => m.length)), cols = Math.max(...ms.map((m) => m[0]?.length ?? 0));
  const at = (M: Scalar[][], i: number, j: number): Scalar => { const r = M.length === 1 ? 0 : i, c = (M[0]?.length ?? 0) === 1 ? 0 : j; return r < M.length && c < (M[r]?.length ?? 0) ? M[r][c] : NA(); };
  const out: Scalar[][] = [];
  for (let i = 0; i < rows; i++) { const row: Scalar[] = []; for (let j = 0; j < cols; j++) row.push(f(ms.map((m) => at(m, i, j)))); out.push(row); }
  return out;
}
function lift1(v: Value, f: (x: Scalar) => Scalar): Value {
  return isArray(v) ? v.map((row) => row.map(f)) : f(v);
}
/** Element-wise over arrays of matching shape; a single value, row or column is repeated; outside both: #N/A. */
function lift2(a: Value, b: Value, f: (x: Scalar, y: Scalar) => Scalar, otherwise?: Value): Value {
  if (!isArray(a) && !isArray(b) && otherwise === undefined) return f(a, b);
  const A = isArray(a) ? a : [[a]], B = isArray(b) ? b : [[b]], C = otherwise === undefined ? null : isArray(otherwise) ? otherwise : [[otherwise]];
  const rows = Math.max(A.length, B.length, C?.length ?? 0), cols = Math.max(A[0]?.length ?? 0, B[0]?.length ?? 0, C?.[0]?.length ?? 0);
  const at = (M: Scalar[][], i: number, j: number): Scalar => {
    const r = M.length === 1 ? 0 : i, c = (M[0]?.length ?? 0) === 1 ? 0 : j;
    return r < M.length && c < (M[r]?.length ?? 0) ? M[r][c] : NA();
  };
  const out: Scalar[][] = [];
  for (let i = 0; i < rows; i++) {
    const row: Scalar[] = [];
    for (let j = 0; j < cols; j++) { const x = f(at(A, i, j), at(B, i, j)); row.push(C && x === null ? at(C, i, j) : x); }
    out.push(row);
  }
  return out;
}

/** Arguments of these are worked out as arrays even in an ordinary formula. */
const TAKES_ARRAYS = new Set(["SUMPRODUCT", "LOOKUP", "MMULT", "FREQUENCY", "TRANSPOSE", "SUBTOTAL", "AGGREGATE", "FILTER", "SORT", "UNIQUE"]);
/** What an ordinary formula reads where one value is meant and the cells of a range are given: the cell in the formula's
 *  own row or column ("implicit intersection"), or #VALUE! when it is beside neither. */
function oneOf(node: Node, v: Value, r: Resolver): Value {
  if (!r.at || r.whole || !Array.isArray(v) || (v.length === 1 && v[0].length === 1)) return v;
  const a = asRef(node, r, (n) => evaluate(n, r));
  if (!a || isErr(a) || !a.end) return v;
  const { row, col } = r.at, tall = a.end.row > a.start.row, wide = a.end.col > a.start.col;
  const inside = (x: number, lo: number, hi: number) => x >= lo && x <= hi;
  if (tall && wide ? !(inside(row, a.start.row, a.end.row) && inside(col, a.start.col, a.end.col)) : tall ? !inside(row, a.start.row, a.end.row) : !inside(col, a.start.col, a.end.col)) return VAL();
  const at = { row: tall ? row : a.start.row, col: wide ? col : a.start.col, rowAbs: true, colAbs: true };
  return r.resolve({ k: "ref", ...(a.sheet ? { sheet: a.sheet } : {}), start: at }, (n) => evaluate(n, r));
}
/** The one value a cell shows for its formula. */
export const evaluateCell = (node: Node, r: Resolver): Scalar => first(oneOf(node, evaluate(node, r), r));

export function evaluate(node: Node, r: Resolver): Value {
  const ev = (n: Node): Value => evaluate(n, r), one = (n: Node): Value => oneOf(n, ev(n), r);
  switch (node.k) {
    case "num": return node.v;
    case "str": return node.v;
    case "bool": return node.v;
    case "err": return err(node.v);
    case "missing": return null;
    case "array": return node.v;
    case "range": { const a = asRef(node, r, ev); if (!a) throw new UnsupportedFunction("a range worked out from its ends"); return isErr(a) ? a : r.resolve(a, ev); }
    case "pct": return lift1(one(node.e), (x) => { const v = toNum(x); return isErr(v) ? v : v / 100; });
    case "un": return lift1(one(node.e), (x) => { const v = toNum(x); return isErr(v) ? v : node.op === "-" ? -v : v; });
    // Operators work element by element over ranges and arrays (SUMPRODUCT((A2:A9="x")*B2:B9), array formulas),
    // broadcasting a single value, row or column as Excel does; elsewhere they read one value.
    case "bin": return lift2(one(node.l), one(node.r), (l, rr) => binary(node.op, l, rr));
    case "fn": {
      const name: string = node.name;
      const args: Node[] = node.args;
      if (name === "IF") {
        const cv = one(args[0]);
        if (isArray(cv) && cv.flat().length > 1) {
          // An array condition (in an array formula): IF chooses element by element.
          const yes = args.length > 1 ? ev(args[1]) : true, no = args.length > 2 ? ev(args[2]) : false;
          return lift2(cv, yes, (c, y) => { const b = toBool(c); return isErr(b) ? b : b ? (y === null ? 0 : y) : (null as Scalar); }, no);
        }
        const c = toBool(first(cv));
        if (isErr(c)) return c;
        // The chosen branch is returned as it is: a blank stays blank (Excel stores it as 0, Google Sheets as "";
        // both read it as blank), as =IF(TRUE,A1)&"" and ISBLANK(IF(TRUE,A1)) show.
        if (c) return args.length > 1 ? ev(args[1]) : true;
        return args.length > 2 ? ev(args[2]) : false;
      }
      if (name === "IFS") {
        for (let i = 0; i + 1 < args.length; i += 2) { const c = toBool(first(one(args[i]))); if (isErr(c)) return c; if (c) return ev(args[i + 1]); }
        return NA();
      }
      if (name === "IFERROR") { const v = one(args[0]); return isErr(first(v)) ? ev(args[1]) : v; }
      if (name === "IFNA") { const v = one(args[0]); const f = first(v); return isErr(f) && f.err === "#N/A" ? ev(args[1]) : v; }
      // Functions of references rather than values.
      if (name === "ROW" || name === "COLUMN") {
        const axis = name === "ROW" ? "row" as const : "col" as const;
        if (!args.length) { if (!r.at) throw new UnsupportedFunction(name); return r.at[axis]; }
        const a = asRef(args[0], r, ev);
        if (!a) throw new UnsupportedFunction(name);
        if (isErr(a)) return a;
        const lo = a.start[axis], hi = a.end ? a.end[axis] : lo;
        if (lo === hi || (r.at && !r.whole)) return lo;
        const seq = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
        return name === "ROW" ? seq.map((n) => [n]) : [seq];
      }
      if (name === "ROWS" || name === "COLUMNS") {
        const a = asRef(args[0], r, ev), axis = name === "ROWS" ? "row" : "col";
        if (a) return isErr(a) ? a : a.end ? a.end[axis] - a.start[axis] + 1 : 1;
        const v = ev(args[0]); return isArray(v) ? (name === "ROWS" ? v.length : v[0]?.length ?? 0) : 1;
      }
      if (name === "OFFSET" || name === "INDIRECT" || name === "INDEX") {
        const a = asRef(node, r, ev);
        if (a) return isErr(a) ? a : r.resolve(a, ev);
        if (name !== "INDEX") throw new UnsupportedFunction(name);
      }
      if (name === "SUBTOTAL" || name === "AGGREGATE") return subtotal(name, args, r, ev);
      const f = FUNCTIONS[name];
      if (!f) throw new UnsupportedFunction(name);
      // A definition's own ranges stay ranges, and so do these functions' arguments; a value argument reads one cell.
      const inArrays = TAKES_ARRAYS.has(name) && !r.whole ? { ...r, whole: true as const } : r, single = new Set(ELEMENTWISE.has(name) ? args.keys() : LIFT_ARGS[name]?.(args.length) ?? []);
      const vals = args.map((a, i) => single.has(i) ? one(a) : evaluate(a, inArrays));
      // Text and TRUE in a cell are left out of a total, but typed into the formula they are converted: SUM(A1) is not SUM("5").
      if (OF_CELLS.has(name)) args.forEach((a, i) => { if (CELL_NODES.has(a.k) && !isArray(vals[i])) vals[i] = [[vals[i] as Scalar]]; });
      // A one-value function given a range (inside SUMPRODUCT or an array formula) applies to each element.
      if (ELEMENTWISE.has(name) && vals.some((v) => isArray(v) && v.flat().length > 1)) return liftN(vals, (xs) => first(f(xs, r)));
      // Lookups and conditional counts given several lookup values or criteria at once return one result for each.
      const lifted = LIFT_ARGS[name]?.(vals.length).filter((i) => isArray(vals[i]) && (vals[i] as Scalar[][]).flat().length > 1) ?? [];
      if (lifted.length) {
        const sub = lifted.map((i) => vals[i]);
        return liftN(sub, (xs) => { const call = vals.slice(); lifted.forEach((i, k) => { call[i] = xs[k]; }); return first(f(call, r)); });
      }
      return f(vals, r);
    }
    // A name's definition is always worked out as an array formula.
    case "name": { const whole = r.whole ? r : { ...r, whole: true as const }; return r.resolve(node, (n) => evaluate(n, whole)); }
    default:
      return r.resolve(node, ev);
  }
}

/** A scalar result as it would be stored: blank results of a formula read as 0 or "". */
export const scalarOf = (v: Value): Scalar => first(v);
