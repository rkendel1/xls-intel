/**
 * Excel formula language: tokenizer, parser (to an AST), references, R1C1 normalization and printing.
 * Parsing never executes anything; unknown functions parse fine and are reported, not run.
 */
import { colToNum, numToCol } from "./refs.ts";

export interface RefPart { row: number; col: number; rowAbs: boolean; colAbs: boolean }
export type Expr =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "bool"; v: boolean }
  | { k: "err"; v: string }
  | { k: "missing" }
  | { k: "ref"; sheet?: string; start: RefPart; end?: RefPart }
  /** `sheet`: written with a sheet's name (Loan!Rate), which looks there first. */
  | { k: "name"; name: string; sheet?: string }
  /** {1,2;3,4}: rows of constants. */
  | { k: "array"; v: (number | string | boolean | { err: string })[][] }
  | { k: "fn"; name: string; args: Expr[] }
  | { k: "bin"; op: string; l: Expr; r: Expr }
  /** Two references joined with ":" when either is worked out: INDEX(A2:A9,1):A5. */
  | { k: "range"; l: Expr; r: Expr }
  | { k: "un"; op: string; e: Expr }
  | { k: "pct"; e: Expr };

type Tok =
  | { t: "num"; v: number } | { t: "str"; v: string } | { t: "bool"; v: boolean } | { t: "err"; v: string }
  | { t: "ref"; sheet?: string; v: string } | { t: "name"; v: string; sheet?: string } | { t: "array"; v: Extract<Expr, { k: "array" }>["v"] } | { t: "fn"; v: string }
  | { t: "op"; v: string } | { t: "("} | { t: ")" } | { t: "," } | { t: ":" };

const ERRORS = ["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A", "#GETTING_DATA"];
const MAX_ROW = 1048576;
const MAX_COL = 16384;

export class FormulaSyntaxError extends Error {}

/** A sheet as Excel stores it for another workbook: "[1]Sheet1". SI reads one workbook, so such cells are unknown. */
export const isExternal = (sheet: string | undefined) => !!sheet && /\[[^\]]*\]/.test(sheet);

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const s = src;
  const refRe = /^(\$?[A-Za-z]{1,3}\$?\d+|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?\d+:\$?\d+)/;
  /** What follows "Sheet!": a reference, or a name looked up on that sheet. */
  const onSheet = (sheet: string | undefined, shown: string) => {
    const rest = s.slice(i), m = refRe.exec(rest), word = /^[A-Za-z_\\][A-Za-z0-9_.\\]*/.exec(rest)?.[0] ?? "";
    if (rest.startsWith("#REF!")) { out.push({ t: "err", v: "#REF!" }); i += 5; }
    else if (m && m[1].replace(/\$/g, "").length >= word.length) { out.push({ t: "ref", ...(sheet ? { sheet } : {}), v: m[1] }); i += m[1].length; }
    else if (word && rest[word.length] !== "(") { out.push({ t: "name", v: word, ...(sheet ? { sheet } : {}) }); i += word.length; }
    else throw new FormulaSyntaxError(`Expected a reference after ${shown}!`);
  };
  while (i < s.length) {
    const c = s[i];
    // "[0]!Name" is this workbook's own name; "[1]Sheet1!A1" and "[1]!Name" are another workbook's. "!A1" is the sheet the formula is on.
    const book = c === "[" ? /^\[(\d+)\]([^!'"(),]*)!/.exec(s.slice(i)) : null;
    if (book) { i += book[0].length; onSheet(book[1] === "0" ? book[2] || undefined : `[${book[1]}]${book[2]}`, book[0].slice(0, -1)); continue; }
    if (c === "!") { i++; onSheet(undefined, ""); continue; }
    if (c === "{") {
      const at = i++, rows: Extract<Expr, { k: "array" }>["v"] = [[]];
      for (;;) {
        const m = /^\s*(?:"((?:[^"]|"")*)"|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)|(TRUE|FALSE)|(#[A-Z\/0!?]+))\s*([,;}])/i.exec(s.slice(i));
        if (!m) throw new FormulaSyntaxError(`Bad array constant at ${at}`);
        rows[rows.length - 1].push(m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2] !== undefined ? Number(m[2]) : m[3] !== undefined ? m[3].toUpperCase() === "TRUE" : { err: m[4].toUpperCase() });
        i += m[0].length;
        if (m[5] === "}") break;
        if (m[5] === ";") rows.push([]);
      }
      if (rows.some((r) => r.length !== rows[0].length)) throw new FormulaSyntaxError("An array constant's rows differ in length");
      out.push({ t: "array", v: rows }); continue;
    }
    if (c === " " || c === "\n" || c === "\r" || c === "\t") { i++; continue; }
    if (c === '"') {
      let j = i + 1, v = "";
      for (;;) {
        if (j >= s.length) throw new FormulaSyntaxError("Unterminated string");
        if (s[j] === '"') { if (s[j + 1] === '"') { v += '"'; j += 2; continue; } break; }
        v += s[j++];
      }
      out.push({ t: "str", v }); i = j + 1; continue;
    }
    if (c === "#") {
      const e = ERRORS.find((x) => s.toUpperCase().startsWith(x, i));
      if (!e) throw new FormulaSyntaxError(`Unknown error literal at ${i}`);
      out.push({ t: "err", v: e }); i += e.length; continue;
    }
    if (c === "'") {
      let j = i + 1, v = "";
      for (;;) {
        if (j >= s.length) throw new FormulaSyntaxError("Unterminated sheet name");
        if (s[j] === "'") { if (s[j + 1] === "'") { v += "'"; j += 2; continue; } break; }
        v += s[j++];
      }
      if (s[j + 1] !== "!") throw new FormulaSyntaxError("Quoted sheet name must be followed by !");
      i = j + 2;
      onSheet(v, `'${v}'`); continue;
    }
    if (/[0-9.]/.test(c)) {
      // A row range like 2:5 is a reference; otherwise a number.
      const rm = /^\$?\d+:\$?\d+/.exec(s.slice(i));
      const prev = out[out.length - 1];
      if (rm && !(prev && (prev.t === "num"))) { out.push({ t: "ref", v: rm[0] }); i += rm[0].length; continue; }
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(s.slice(i));
      if (!m) throw new FormulaSyntaxError(`Bad number at ${i}`);
      out.push({ t: "num", v: Number(m[0]) }); i += m[0].length; continue;
    }
    if (/[A-Za-z_\\$]/.test(c)) {
      const m = /^[A-Za-z_\\$][A-Za-z0-9_.\\$]*/.exec(s.slice(i))!;
      const word = m[0];
      const after = s[i + word.length];
      if (after === "!") {
        i += word.length + 1;
        onSheet(word, word); continue;
      }
      if (after === "(") { out.push({ t: "fn", v: word.toUpperCase().replace(/^(?:_XLFN\.|_XLWS\.)+/, "") }); i += word.length; continue; }
      const rm = refRe.exec(s.slice(i));
      if (rm && rm[1].length >= word.length) {
        // A cell ("B12"), or a column range ("A:A"); but not a defined name that merely starts like one.
        out.push({ t: "ref", v: rm[1] }); i += rm[1].length; continue;
      }
      const up = word.toUpperCase();
      if (up === "TRUE" || up === "FALSE") { out.push({ t: "bool", v: up === "TRUE" }); i += word.length; continue; }
      out.push({ t: "name", v: word }); i += word.length; continue;
    }
    const two = s.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "<>") { out.push({ t: "op", v: two }); i += 2; continue; }
    if ("+-*/^&=<>%".includes(c)) { out.push({ t: "op", v: c }); i++; continue; }
    if (c === "(") { out.push({ t: "(" }); i++; continue; }
    if (c === ")") { out.push({ t: ")" }); i++; continue; }
    if (c === "," || c === ";") { out.push({ t: "," }); i++; continue; }
    if (c === ":") { out.push({ t: ":" }); i++; continue; }
    throw new FormulaSyntaxError(`Unexpected character ${JSON.stringify(c)} at ${i}`);
  }
  return out;
}

function refPart(text: string): { start: RefPart; end?: RefPart } {
  const cell = /^(\$?)([A-Za-z]{1,3})(\$?)(\d+)$/;
  const parse = (t: string): RefPart => {
    const m = cell.exec(t);
    if (!m) throw new FormulaSyntaxError(`Bad cell ${t}`);
    return { colAbs: m[1] === "$", col: colToNum(m[2]), rowAbs: m[3] === "$", row: Number(m[4]) };
  };
  if (text.includes(":")) {
    const [a, b] = text.split(":");
    if (/^\$?[A-Za-z]{1,3}$/.test(a)) {
      const ca = colToNum(a.replace("$", "")), cb = colToNum(b.replace("$", ""));
      return { start: { col: ca, row: 1, colAbs: a.startsWith("$"), rowAbs: true }, end: { col: cb, row: MAX_ROW, colAbs: b.startsWith("$"), rowAbs: true } };
    }
    if (/^\$?\d+$/.test(a)) {
      return { start: { col: 1, row: Number(a.replace("$", "")), colAbs: true, rowAbs: a.startsWith("$") }, end: { col: MAX_COL, row: Number(b.replace("$", "")), colAbs: true, rowAbs: b.startsWith("$") } };
    }
    return { start: parse(a), end: parse(b) };
  }
  return { start: parse(text) };
}

export function parseFormula(formula: string): Expr {
  const src = formula.startsWith("=") ? formula.slice(1) : formula;
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => { const t = peek(); return t && t.t === "op" && t.v === v; };
  const expect = (t: Tok["t"]) => { const x = toks[p++]; if (!x || x.t !== t) throw new FormulaSyntaxError(`Expected ${t}`); return x; };

  const levels: string[][] = [["=", "<>", "<", ">", "<=", ">="], ["&"], ["+", "-"], ["*", "/"], ["^"]];
  function bin(level: number): Expr {
    if (level === levels.length) return unary();
    let l = bin(level + 1);
    for (;;) {
      const t = peek();
      if (t && t.t === "op" && levels[level].includes(t.v)) { p++; const r = bin(level + 1); l = { k: "bin", op: t.v, l, r }; }
      else return l;
    }
  }
  function unary(): Expr {
    if (isOp("-") || isOp("+")) { const op = (toks[p++] as { v: string }).v; return { k: "un", op, e: unary() }; }
    return postfix();
  }
  function postfix(): Expr {
    let e = rangeExpr();
    while (isOp("%")) { p++; e = { k: "pct", e }; }
    return e;
  }
  function rangeExpr(): Expr {
    let e = primary();
    while (peek()?.t === ":") {
      p++;
      const r = primary(), usable = (x: Expr) => x.k === "ref" || x.k === "name" || x.k === "range" || (x.k === "fn" && ["INDEX", "OFFSET", "INDIRECT"].includes(x.name));
      if (!usable(e) || !usable(r)) throw new FormulaSyntaxError("Expected the end of a range");
      e = e.k === "ref" && r.k === "ref" && !e.end && !r.end && !r.sheet ? { ...e, end: r.start } : { k: "range", l: e, r };
    }
    return e;
  }
  function primary(): Expr {
    const t = toks[p++];
    if (!t) throw new FormulaSyntaxError("Unexpected end of formula");
    switch (t.t) {
      case "num": return { k: "num", v: t.v };
      case "str": return { k: "str", v: t.v };
      case "bool": return { k: "bool", v: t.v };
      case "err": return { k: "err", v: t.v };
      case "ref": { const r = refPart(t.v); return { k: "ref", ...(t.sheet ? { sheet: t.sheet } : {}), ...r }; }
      case "name": return { k: "name", name: t.v, ...(t.sheet ? { sheet: t.sheet } : {}) };
      case "array": return { k: "array", v: t.v };
      case "(": { const e = bin(0); expect(")"); return e; }
      case "fn": {
        expect("(");
        const args: Expr[] = [];
        if (peek()?.t === ")") { p++; return { k: "fn", name: t.v, args }; }
        for (;;) {
          const nt = peek();
          if (nt && (nt.t === "," || nt.t === ")")) args.push({ k: "missing" });
          else args.push(bin(0));
          const sep = toks[p++];
          if (!sep) throw new FormulaSyntaxError("Unclosed function call");
          if (sep.t === ")") break;
          if (sep.t !== ",") throw new FormulaSyntaxError("Expected , or )");
        }
        return { k: "fn", name: t.v, args };
      }
      default: throw new FormulaSyntaxError(`Unexpected token ${t.t}`);
    }
  }
  const e = bin(0);
  if (p !== toks.length) throw new FormulaSyntaxError("Unexpected trailing input");
  return e;
}

export const VOLATILE = new Set(["TODAY", "NOW", "RAND", "RANDBETWEEN", "OFFSET", "INDIRECT", "CELL", "INFO"]);

export interface FormulaFacts {
  refs: { sheet?: string; range: string }[];
  names: string[];
  functions: string[];
  volatile: boolean;
  constants: number[];
}

export function walk(e: Expr, f: (e: Expr) => void) {
  f(e);
  if (e.k === "fn") e.args.forEach((a) => walk(a, f));
  else if (e.k === "bin" || e.k === "range") { walk(e.l, f); walk(e.r, f); }
  else if (e.k === "un" || e.k === "pct") walk(e.e, f);
}

const a1 = (r: RefPart) => `${numToCol(r.col)}${r.row}`;
export const refText = (e: Extract<Expr, { k: "ref" }>) => (e.end ? `${a1(e.start)}:${a1(e.end)}` : a1(e.start));

export function facts(e: Expr): FormulaFacts {
  const out: FormulaFacts = { refs: [], names: [], functions: [], volatile: false, constants: [] };
  walk(e, (x) => {
    if (x.k === "ref") out.refs.push({ ...(x.sheet ? { sheet: x.sheet } : {}), range: refText(x) });
    else if (x.k === "name") out.names.push(x.name);
    else if (x.k === "fn") { out.functions.push(x.name); if (VOLATILE.has(x.name)) out.volatile = true; }
    else if (x.k === "num") out.constants.push(x.v);
  });
  out.functions = [...new Set(out.functions)];
  out.names = [...new Set(out.names)];
  return out;
}

/** Relative (R1C1-style) form of a formula for the cell it is in: equal for every cell of a filled-down column. */
export function r1c1(e: Expr, host: { row: number; col: number }): string {
  const part = (r: RefPart) => `R${r.rowAbs ? r.row : `[${r.row - host.row}]`}C${r.colAbs ? r.col : `[${r.col - host.col}]`}`;
  return print(e, (x) => `${x.sheet ? `${quoteSheet(x.sheet)}!` : ""}${part(x.start)}${x.end ? `:${part(x.end)}` : ""}`);
}

const quoteSheet = (s: string) => (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(s) ? s : `'${s.replace(/'/g, "''")}'`);

export function print(e: Expr, refFmt?: (r: Extract<Expr, { k: "ref" }>) => string): string {
  const pr = (x: Expr): string => {
    switch (x.k) {
      case "num": return String(x.v);
      case "str": return `"${x.v.replace(/"/g, '""')}"`;
      case "bool": return x.v ? "TRUE" : "FALSE";
      case "err": return x.v;
      case "missing": return "";
      case "ref": return refFmt ? refFmt(x) : `${x.sheet ? `${quoteSheet(x.sheet)}!` : ""}${fmtPart(x.start)}${x.end ? `:${fmtPart(x.end)}` : ""}`;
      case "name": return `${x.sheet ? `${quoteSheet(x.sheet)}!` : ""}${x.name}`;
      case "array": return `{${x.v.map((r) => r.map((v) => (typeof v === "string" ? `"${v.replace(/"/g, '""')}"` : typeof v === "object" ? v.err : typeof v === "boolean" ? String(v).toUpperCase() : String(v))).join(",")).join(";")}}`;
      case "fn": return `${x.name}(${x.args.map(pr).join(",")})`;
      case "bin": return `${wrap(x.l)}${x.op}${wrap(x.r)}`;
      case "range": return `${pr(x.l)}:${pr(x.r)}`;
      case "un": return `${x.op}${wrap(x.e)}`;
      case "pct": return `${wrap(x.e)}%`;
    }
  };
  const wrap = (x: Expr) => (x.k === "bin" ? `(${pr(x)})` : pr(x));
  return pr(e);
}
const fmtPart = (r: RefPart) => `${r.colAbs ? "$" : ""}${numToCol(r.col)}${r.rowAbs ? "$" : ""}${r.row}`;

/** Re-anchor a shared formula (Excel's <f t="shared">) from its master cell to another cell. */
export function shift(e: Expr, dRow: number, dCol: number): Expr {
  return mapRefs(e, (x) => { const mv = (r: RefPart): RefPart => ({ ...r, row: r.rowAbs ? r.row : r.row + dRow, col: r.colAbs ? r.col : r.col + dCol }); return { ...x, start: mv(x.start), ...(x.end ? { end: mv(x.end) } : {}) }; });
}
/**
 * A defined name's formula for the cell that uses it. Excel stores a name's relative references as they read from A1,
 * and they wrap around the sheet's edges: the cell above is stored as row 1048576.
 */
export function anchorName(e: Expr, host: { row: number; col: number }): Expr {
  const wrap = (n: number, max: number) => ((n - 1) % max + max) % max + 1;
  return mapRefs(e, (x) => {
    const mv = (r: RefPart): RefPart => ({ ...r, row: r.rowAbs ? r.row : wrap(r.row + host.row - 1, MAX_ROW), col: r.colAbs ? r.col : wrap(r.col + host.col - 1, MAX_COL) });
    const a = mv(x.start), b = x.end && mv(x.end);
    if (!b) return { ...x, start: a };
    return { ...x, start: { ...a, row: Math.min(a.row, b.row), col: Math.min(a.col, b.col) }, end: { ...b, row: Math.max(a.row, b.row), col: Math.max(a.col, b.col) } };
  });
}
/** An expression with each reference (and, when given, each name) replaced. */
export function mapRefs(e: Expr, ref: (x: Extract<Expr, { k: "ref" }>) => Expr, name?: (x: Extract<Expr, { k: "name" }>) => Expr): Expr {
  const go = (x: Expr): Expr => {
    switch (x.k) {
      case "ref": return ref(x);
      case "name": return name ? name(x) : x;
      case "fn": return { ...x, args: x.args.map(go) };
      case "bin": case "range": return { ...x, l: go(x.l), r: go(x.r) };
      case "un": return { ...x, e: go(x.e) };
      case "pct": return { ...x, e: go(x.e) };
      default: return x;
    }
  };
  return go(e);
}
