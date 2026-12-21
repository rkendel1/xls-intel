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
  | { k: "name"; name: string }
  | { k: "fn"; name: string; args: Expr[] }
  | { k: "bin"; op: string; l: Expr; r: Expr }
  | { k: "un"; op: string; e: Expr }
  | { k: "pct"; e: Expr };

type Tok =
  | { t: "num"; v: number } | { t: "str"; v: string } | { t: "bool"; v: boolean } | { t: "err"; v: string }
  | { t: "ref"; sheet?: string; v: string } | { t: "name"; v: string } | { t: "fn"; v: string }
  | { t: "op"; v: string } | { t: "("} | { t: ")" } | { t: "," } | { t: ":" };

const ERRORS = ["#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A", "#GETTING_DATA"];
const MAX_ROW = 1048576;
const MAX_COL = 16384;

export class FormulaSyntaxError extends Error {}

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const s = src;
  const refRe = /^(\$?[A-Za-z]{1,3}\$?\d+|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?\d+:\$?\d+)/;
  while (i < s.length) {
    const c = s[i];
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
      const m = refRe.exec(s.slice(i));
      if (!m) throw new FormulaSyntaxError(`Expected a reference after '${v}'!`);
      out.push({ t: "ref", sheet: v, v: m[1] }); i += m[1].length; continue;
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
        const r = refRe.exec(s.slice(i));
        if (!r) throw new FormulaSyntaxError(`Expected a reference after ${word}!`);
        out.push({ t: "ref", sheet: word, v: r[1] }); i += r[1].length; continue;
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
    if (c === "{") throw new FormulaSyntaxError("Array constants are not supported");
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
    const e = primary();
    if (peek()?.t === ":" && e.k === "ref" && !e.end) {
      p++;
      const t = toks[p++];
      if (!t || t.t !== "ref" || t.sheet) throw new FormulaSyntaxError("Expected the end of a range");
      const r = refPart(t.v);
      return { ...e, end: r.start };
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
      case "name": return { k: "name", name: t.v };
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
  else if (e.k === "bin") { walk(e.l, f); walk(e.r, f); }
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
      case "name": return x.name;
      case "fn": return `${x.name}(${x.args.map(pr).join(",")})`;
      case "bin": return `${wrap(x.l)}${x.op}${wrap(x.r)}`;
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
  const mv = (r: RefPart): RefPart => ({ ...r, row: r.rowAbs ? r.row : r.row + dRow, col: r.colAbs ? r.col : r.col + dCol });
  const go = (x: Expr): Expr => {
    switch (x.k) {
      case "ref": return { ...x, start: mv(x.start), ...(x.end ? { end: mv(x.end) } : {}) };
      case "fn": return { ...x, args: x.args.map(go) };
      case "bin": return { ...x, l: go(x.l), r: go(x.r) };
      case "un": return { ...x, e: go(x.e) };
      case "pct": return { ...x, e: go(x.e) };
      default: return x;
    }
  };
  return go(e);
}
