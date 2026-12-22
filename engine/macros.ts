/**
 * Static analysis of a workbook's VBA: what each procedure does, in terms of the workbook's cells, sheets and names,
 * without running any of it. Statements are matched against the patterns recorded and hand-written business macros
 * use (checks before a step, writing a status or a signature, stamping a date, copying a template sheet for a new
 * period, copying approved rows to an archive, sorting, printing, e-mailing). Anything else is kept as "not
 * understood" with its line, never guessed at. Anything that reaches outside the workbook (files, programs, the
 * network, other applications) is flagged as unsafe or external and is never translated.
 */
import type { VbaModule } from "./vba.ts";

export type MacroAction =
  | { type: "require"; refs: Ref[]; test: "blank" | "zero-sum" | "count-zero"; message?: string; when?: string; line: number }
  | { type: "threshold"; ref: Ref; op: string; limit: string; message?: string; when?: string; line: number }
  | { type: "row-require"; when: string; message?: string; line: number }
  | { type: "set-value"; ref: Ref; value: string; line: number }
  | { type: "copy-value"; from: Ref; to: Ref; line: number }
  | { type: "stamp-date"; ref: Ref; line: number }
  | { type: "set-formula"; ref: Ref; formula: string; line: number }
  | { type: "compute"; ref: Ref; expr: string; line: number }
  | { type: "copy-sheet"; sheet: string; line: number }
  | { type: "add-sheet"; line: number }
  | { type: "name-sheet"; expr: string; line: number }
  | { type: "clear"; ref: Ref; line: number }
  | { type: "copy-rows"; to?: string; when?: { column: string; equals: string }; line: number }
  | { type: "delete-rows"; line: number }
  | { type: "sort"; line: number }
  | { type: "filter"; line: number }
  | { type: "print"; line: number }
  | { type: "pdf"; line: number }
  | { type: "file"; detail: string; line: number }
  | { type: "email"; line: number }
  | { type: "message"; text: string; line: number }
  | { type: "prompt"; text: string; line: number }
  | { type: "calls"; name: string; line: number }
  | { type: "unsafe"; what: string; line: number };
/** `sheet` is absent when the code does not say which sheet: whichever is open, or one held in a variable. */
export interface Ref { sheet?: string; range: string }

export interface Procedure {
  module: string;
  name: string;
  kind: "Sub" | "Function" | "Property";
  firstLine: number;
  lastLine: number;
  entry: { kind: "button" | "event" | "macro-list" | "internal"; detail: string }[];
  actions: MacroAction[];
  /** Statements nothing above explains, with their line numbers. */
  notUnderstood: { line: number; text: string }[];
  understanding: "direct" | "partial" | "unsupported";
  unsafe: boolean;
  external: boolean;
  explanation: string;
}
export interface MacroButton { sheet: string; macro: string; caption?: string; source: string }
export interface MacroAnalysis { modules: { name: string; type: VbaModule["type"]; lines: number }[]; procedures: Procedure[]; buttons: MacroButton[] }

const EVENTS: Record<string, string> = {
  workbook_open: "when the workbook is opened", auto_open: "when the workbook is opened", workbook_beforeclose: "before the workbook is closed", workbook_beforesave: "before the workbook is saved",
  worksheet_change: "whenever a cell on the sheet is changed", worksheet_selectionchange: "whenever the selection moves", worksheet_activate: "when the sheet is opened", worksheet_beforedoubleclick: "on a double-click", workbook_sheetchange: "whenever any cell is changed",
};
const UNSAFE: [RegExp, string][] = [
  [/\bShell\s*\(|\bShell\s+"/i, "runs a program (Shell)"], [/\bKill\b/i, "deletes files (Kill)"], [/\bFileCopy\b/i, "copies files"], [/\b(MkDir|RmDir|ChDir)\b/i, "changes folders"],
  [/^\s*Open\s+.+\s+For\s+(Input|Output|Append|Binary|Random)\b/i, "reads or writes files directly"], [/\bDeclare\s+(PtrSafe\s+)?(Function|Sub)\b/i, "calls Windows system functions (Declare)"],
  [/URLDownloadToFile|XMLHTTP|WinHttp|InternetOpen/i, "reaches the network"], [/\bSendKeys\b/i, "types keystrokes into other programs (SendKeys)"], [/WScript\.Shell|Scripting\.FileSystemObject|Shell\.Application/i, "uses Windows scripting objects"],
  [/ExecuteExcel4Macro/i, "runs Excel 4 macro code"], [/\.VBProject\b|VBComponents/i, "changes macro code"], [/\bCallByName\b|Application\.Run\b/i, "calls code by name, which cannot be followed statically"], [/\bEnviron\s*\(/i, "reads the computer's environment"], [/\bGetObject\s*\(/i, "attaches to another running program"],
];
const HOUSEKEEPING = /^(Application\.(ScreenUpdating|DisplayAlerts|EnableEvents|Calculation|Calculate|StatusBar|CutCopyMode)\b.*|Dim\b.*|Const\b.*|ReDim\b.*|Set\s+\w+\s*=\s*Nothing|On Error\b.*|Exit (Sub|Function)|End If|Else|ElseIf\b.*|Next\b.*|Loop\b.*|Do\b.*|Wend|End With|With\b.*|For\b.*|Select Case\b.*|Case\b.*|End Select|DoEvents|Calculate|(\w+\.)?(Activate|Select)\b.*|Sheets\("[^"]+"\)\.(Activate|Select)|Range\("[^"]+"\)\.Select|Set\s+\w+\s*=\s*(Active\w+|This\w+|Sheets\(.+\)|Worksheets\(.+\)|Range\(.+\))|\w+\s*=\s*[\w.]+\.(Row|Rows\.Count|Count|End\(.+\)\.Row)\b.*|\w+\s*=\s*\w+\s*[+-]\s*\d+|\w+\s*=\s*\d+)$/i;

/** Logical statements of a module: comments removed, continuation lines joined, ":"-separated statements split. */
function statements(source: string): { line: number; text: string }[] {
  const raw = source.split("\n");
  const out: { line: number; text: string }[] = [];
  let buf = "", start = 0;
  let hidden = 0; // attribute lines, which the VBA editor does not show: line numbers are the ones a person sees there
  for (let i = 0; i < raw.length; i++) {
    let l = raw[i];
    if (/^\s*Attribute\s+[\w.]*VB_/i.test(l)) { hidden++; continue; }
    // Strip a comment: ' outside a string, or Rem at the start.
    let inStr = false, cut = l.length;
    for (let k = 0; k < l.length; k++) { if (l[k] === '"') inStr = !inStr; else if (!inStr && l[k] === "'") { cut = k; break; } }
    l = l.slice(0, cut);
    if (/^\s*Rem\b/i.test(l)) l = "";
    if (!buf) start = i + 1 - hidden;
    if (/\s_\s*$/.test(l)) { buf += l.replace(/\s_\s*$/, " "); continue; }
    buf += l;
    // Split on ":" outside strings, except ":=" (named arguments).
    let part = "", q = false;
    const parts: string[] = [];
    for (let k = 0; k < buf.length; k++) {
      const c = buf[k];
      if (c === '"') q = !q;
      if (!q && c === ":" && buf[k + 1] !== "=") { parts.push(part); part = ""; continue; }
      part += c;
    }
    parts.push(part);
    // A one-line If keeps its statements together ("If x Then MsgBox …: Exit Sub").
    if (/^\s*If\s+.+\s+Then\s+\S/i.test(parts[0])) out.push({ line: start, text: parts.map((p) => p.trim()).filter(Boolean).join(" \u0001 ") });
    else for (const p of parts) if (p.trim()) out.push({ line: start, text: p.trim() });
    buf = "";
  }
  return out;
}

const RANGE = /(?:(?:Sheets|Worksheets)\("([^"]+)"\)\.)?Range\("([^"]+)"\)|\[([A-Z]{1,3}\d+(?::[A-Z]{1,3}\d+)?)\]/i;
/** Where the code points. `at` is the open sheet, if known; `within` the sheet of the enclosing With, for ".Range(…)". */
interface Where { at?: string; within?: string }
function refsOf(text: string, w: Where): Ref[] {
  const out: Ref[] = [];
  const re = new RegExp(RANGE.source, "gi");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const dotted = !m[1] && text[m.index - 1] === ".";
    // ".Range" belongs to the With; "ws.Range" to something the code holds in a variable, so its sheet is not known.
    const sheet = m[1] ?? (!dotted ? w.at : m.index === 1 || /[\s(,=&+*/<>-]/.test(text[m.index - 2]) ? w.within : undefined);
    out.push({ ...(sheet ? { sheet } : {}), range: (m[2] ?? m[3]).replace(/\$/g, "").toUpperCase() });
  }
  return out;
}
const refOf = (text: string, w: Where): Ref | undefined => refsOf(text, w)[0];
/** Longer statements than any person writes are not matched: the patterns below are not run on hostile input. */
const MAX_STATEMENT = 2000;
const strOf = (t: string) => /"((?:[^"]|"")*)"/.exec(t)?.[1].replace(/""/g, '"');
const show = (r: Ref) => (r.sheet ? `${r.sheet}!${r.range}` : `${r.range} (on a sheet the code does not name)`);
/** Actions that only show something. Everything else changes the workbook, leaves it, or starts something that may. */
const SHOWS = new Set<MacroAction["type"]>(["message"]);

/** `tabs`: the name on each sheet's tab, by the code name its module has. */
export function analyzeMacros(modules: VbaModule[], buttons: MacroButton[] = [], tabs: Map<string, string> = new Map()): MacroAnalysis {
  const procedures: Procedure[] = [];
  for (const mod of modules) {
    const docSheet = mod.type === "document" && !/^ThisWorkbook/i.test(mod.name) ? tabs.get(mod.name.toLowerCase()) ?? mod.name : undefined;
    const st = statements(mod.source);
    let cur: Procedure | undefined;
    let sheet: Where = {};
    const ifs: { cond: string; line: number; msg?: string; exits: boolean; branched: boolean; actionsAt: number }[] = [];
    // Loops and Select Case: what is inside does not simply happen once.
    const blocks: { text: string; line: number; actionsAt: number }[] = [];
    const withs: (string | undefined)[] = [];
    for (const s of st) {
      const head = /^(?:(Public|Private|Friend)\s+)?(?:Static\s+)?(Sub|Function|Property\s+(?:Get|Let|Set))\s+(\w+)/i.exec(s.text);
      if (head && !cur) {
        cur = { module: mod.name, name: head[3], kind: head[2].split(/\s/)[0] as Procedure["kind"], firstLine: s.line, lastLine: s.line, entry: [], actions: [], notUnderstood: [], understanding: "direct", unsafe: false, external: false, explanation: "" };
        const ev = EVENTS[head[3].toLowerCase()];
        if (ev) cur.entry.push({ kind: "event", detail: `${docSheet ? `${docSheet}: ` : ""}${ev}` });
        else if (mod.type === "procedural" && !/^Private$/i.test(head[1] ?? "") && /^Sub$/i.test(head[2]) && !/\(\s*\w/.test(s.text.slice(head[0].length))) cur.entry.push({ kind: "macro-list", detail: "can be run from the Macros list" });
        sheet = docSheet ? { at: docSheet } : {};
        withs.length = 0; blocks.length = 0; ifs.length = 0;
        continue;
      }
      if (!cur) {
        const u = UNSAFE.find(([re]) => re.test(s.text));
        if (u) procedures.push({ module: mod.name, name: "(module level)", kind: "Sub", firstLine: s.line, lastLine: s.line, entry: [], actions: [{ type: "unsafe", what: u[1], line: s.line }], notUnderstood: [], understanding: "unsupported", unsafe: true, external: true, explanation: "" });
        continue;
      }
      if (/^End\s+(Sub|Function|Property)\b/i.test(s.text)) { cur.lastLine = s.line; procedures.push(cur); cur = undefined; ifs.length = 0; continue; }
      const t = s.text;
      const A = cur.actions;
      const push = (a: MacroAction) => A.push(a);
      if (t.length > MAX_STATEMENT) { cur.notUnderstood.push({ line: s.line, text: `${t.slice(0, 160)}…` }); continue; }
      const unsafe = UNSAFE.find(([re]) => re.test(t));
      if (unsafe) { push({ type: "unsafe", what: unsafe[1], line: s.line }); continue; }
      // Sheet context.
      const ctxSheet = /^(With\s+)?(?:Sheets|Worksheets)\("([^"]+)"\)(\.(?:Activate|Select))?\s*$/i.exec(t);
      if (ctxSheet?.[3]) { sheet = { ...sheet, at: ctxSheet[2] }; continue; }
      if (/^With\b/i.test(t)) { withs.push(sheet.within); sheet = { ...sheet, within: ctxSheet?.[2] }; continue; }
      if (/^End With$/i.test(t)) { sheet = { ...sheet, within: withs.pop() }; continue; }
      if (/^(?:For|Do|While|Select Case)\b/i.test(t)) { blocks.push({ text: t, line: s.line, actionsAt: A.length }); continue; }
      if (/^(?:Next|Loop|Wend|End Select)\b/i.test(t)) {
        const b = blocks.pop();
        // Copying or deleting rows is what a loop over rows is for; anything else repeated or chosen by case is not
        // described by its actions alone.
        if (b && A.slice(b.actionsAt).some((a) => a.type !== "copy-rows" && a.type !== "delete-rows" && a.type !== "row-require" && !SHOWS.has(a.type))) cur.notUnderstood.push({ line: b.line, text: b.text.slice(0, 160) });
        continue;
      }
      // If … Then (block or single line).
      const iff = /^If\s+(.+?)\s+Then\s*(.*)$/i.exec(t);
      if (iff) {
        ifs.push({ cond: iff[1], line: s.line, exits: false, branched: / Else /i.test(` ${iff[2]} `), actionsAt: A.length });
        if (iff[2]) { for (const part of iff[2].split(" \u0001 ")) classify(part.trim(), s.line); closeIf(s.line); }
        continue;
      }
      if (/^End If$/i.test(t)) { closeIf(s.line); continue; }
      if (/^Else(?:If\b.*)?$/i.test(t)) { const top = ifs[ifs.length - 1]; if (top) top.branched = true; continue; }
      classify(t, s.line);

      function closeIf(line: number) {
        const b = ifs.pop();
        if (!b) return;
        const inside = A.slice(b.actionsAt).filter((a) => !SHOWS.has(a.type));
        const lost = () => cur!.notUnderstood.push({ line: b.line, text: `If ${b.cond} Then …`.slice(0, 160) });
        if (b.branched) { if (inside.length || b.exits) lost(); return; } // which branch does what is not recorded
        if (!b.exits) { // a condition that does not stop the macro: kept on row copies, the one action that carries it
          const eq = /^(?:(?:Sheets|Worksheets)\("[^"]+"\)|\w+)?\.?(?:Cells\(\s*\w+\s*,\s*(\d+|"[A-Z]+")\s*\)(?:\.Value)?\s*=\s*"([^"]*)"|Range\("([A-Z]+)"\s*&\s*\w+\)(?:\.Value)?\s*=\s*"([^"]*)")$/i.exec(b.cond.trim());
          if (eq) for (const a of inside) if (a.type === "copy-rows") a.when = { column: (eq[1] ?? eq[3]).replace(/"/g, ""), equals: eq[2] ?? eq[4] };
          if (inside.some((a) => a.type !== "copy-rows" || !eq)) lost();
          return;
        }
        if (inside.length) { lost(); return; } // it does something before it stops
        // A check that stops the macro: a requirement or a threshold.
        const c = b.cond;
        const blank = /^(?:IsEmpty\((.+)\)|Len\((?:Trim\()?(.+?)\)?\)\s*=\s*0|(?:Trim\()?(.+?)\)?\s*=\s*""|(.+?)\s*=\s*vbNullString)$/i.exec(c);
        const sum0 = /(?:WorksheetFunction|Application)\.(Sum|CountA|Count)\((.+)\)\s*(=\s*0|<\s*1)/i.exec(c);
        const cmp = /^(.+?)\s*(>=|<=|>|<)\s*(.+)$/.exec(c);
        const rowWise = /Cells\(\s*\w+\s*,/i.test(c) && / And /i.test(c);
        const parts = c.split(/\s+Or\s+/i);
        A.splice(b.actionsAt); // the message and exit inside the check are part of it
        const when = ifs.length ? ifs.map((x) => x.cond).join(" And ") : undefined;
        const w = when ? { when } : {};
        if (rowWise) A.push({ type: "row-require", when: c, ...(b.msg ? { message: b.msg } : {}), line: b.line });
        else if (sum0) { const refs = refsOf(sum0[2], sheet); if (refs.length) A.push({ type: "require", refs, test: /^count/i.test(sum0[1]) ? "count-zero" : "zero-sum", ...(b.msg ? { message: b.msg } : {}), ...w, line: b.line }); else cur!.notUnderstood.push({ line: b.line, text: `If ${c} Then …` }); }
        else if (parts.every((p) => /^(?:IsEmpty\(|Len\(|Trim\(|.+=\s*""|.+=\s*vbNullString)/i.test(p.trim()))) {
          const refs = parts.flatMap((p) => refsOf(p, sheet));
          if (refs.length && (blank || parts.length > 1)) A.push({ type: "require", refs, test: "blank", ...(b.msg ? { message: b.msg } : {}), ...w, line: b.line });
          else cur!.notUnderstood.push({ line: b.line, text: `If ${c} Then …` });
        } else if (cmp && refOf(cmp[1], sheet)) A.push({ type: "threshold", ref: refOf(cmp[1], sheet)!, op: cmp[2], limit: cmp[3].trim(), ...(b.msg ? { message: b.msg } : {}), ...w, line: b.line });
        else cur!.notUnderstood.push({ line: b.line, text: `If ${c} Then …` });
      }

      function classify(t: string, line: number) {
        const top = ifs[ifs.length - 1];
        if (/^Exit\s+(Sub|Function)$/i.test(t)) { if (top) top.exits = true; return; }
        const msg = /^MsgBox\s*\(?\s*(.+?)\)?\s*(?:,.*)?$/i.exec(t);
        if (msg) { const text = strOf(t) ?? msg[1]; if (top) top.msg = text; push({ type: "message", text, line }); return; }
        const input = /InputBox\s*\(\s*"([^"]*)"/i.exec(t);
        if (input) { push({ type: "prompt", text: input[1], line }); return; }
        if (/CreateObject\("Outlook\.Application"\)|\.Send\b|MailItem|\.SendMail\b/i.test(t)) { push({ type: "email", line }); return; }
        if (/ExportAsFixedFormat/i.test(t)) { push({ type: "pdf", line }); return; }
        if (/\.PrintOut\b|\.PrintPreview\b/i.test(t)) { push({ type: "print", line }); return; }
        const file = /(Workbooks\.(Open|Add)|\.SaveAs\b|\.SaveCopyAs\b|\.Save\b|\.Close\b)/i.exec(t);
        if (file) { push({ type: "file", detail: file[1], line }); return; }
        const copySheet = /(?:Sheets|Worksheets)\("([^"]+)"\)\.Copy\b/i.exec(t) ?? (/^ActiveSheet\.Copy\b/i.test(t) && sheet.at ? [t, sheet.at] : null);
        if (copySheet) { push({ type: "copy-sheet", sheet: copySheet[1], line }); return; }
        if (/^(?:Sheets|Worksheets)\.Add\b/i.test(t)) { push({ type: "add-sheet", line }); return; }
        const nameSheet = /^(?:ActiveSheet|Sheets\(.+\)|Worksheets\(.+\))\.Name\s*=\s*(.+)$/i.exec(t);
        if (nameSheet) { push({ type: "name-sheet", expr: nameSheet[1], line }); return; }
        if (/(Rows\(.+?\)|\.EntireRow|Range\(.+?\))\.Copy\b/i.test(t)) {
          const to = /(?:Sheets|Worksheets)\("([^"]+)"\)/i.exec(t.slice(t.search(/\.Copy\b/i)))?.[1];
          push({ type: "copy-rows", ...(to ? { to } : {}), line }); return;
        }
        if (/(Rows\(.+\)|\.EntireRow)\.Delete\b/i.test(t)) { push({ type: "delete-rows", line }); return; }
        if (/\.Sort\b|SortFields/i.test(t)) { push({ type: "sort", line }); return; }
        if (/\.AutoFilter\b/i.test(t)) { push({ type: "filter", line }); return; }
        const clear = /^(.+)\.(ClearContents|Clear)\s*$/i.exec(t);
        if (clear && refOf(clear[1], sheet)) { push({ type: "clear", ref: refOf(clear[1], sheet)!, line }); return; }
        const formula = /^(.+?)\.Formula(?:R1C1)?\s*=\s*"(=.+)"$/i.exec(t);
        if (formula && refOf(formula[1], sheet)) { push({ type: "set-formula", ref: refOf(formula[1], sheet)!, formula: formula[2].replace(/""/g, '"'), line }); return; }
        const assign = /^(?:Let\s+)?(.+?)(?:\.Value)?\s*=\s*(.+)$/i.exec(t);
        if (assign && refOf(assign[1], sheet) && !/^(If|For|Do|While|Set)\b/i.test(t)) {
          const to = refOf(assign[1], sheet)!;
          const v = assign[2].trim();
          if (/^"((?:[^"]|"")*)"$/.test(v)) push({ type: "set-value", ref: to, value: strOf(v) ?? "", line });
          else if (/^(Date|Now|Date\(\)|Now\(\))$/i.test(v)) push({ type: "stamp-date", ref: to, line });
          else if (refOf(v, sheet) && /^(?:(?:Sheets|Worksheets)\("[^"]+"\)\.)?Range\("[^"]+"\)(?:\.Value)?$|^\[[A-Z]+\d+\]$/i.test(v)) push({ type: "copy-value", from: refOf(v, sheet)!, to, line });
          else push({ type: "compute", ref: to, expr: v, line });
          return;
        }
        // What a function works out is its result, never housekeeping.
        if (cur!.kind !== "Sub" && t.toLowerCase().startsWith(cur!.name.toLowerCase()) && /^\w+\s*=/.test(t)) { cur!.notUnderstood.push({ line, text: t.slice(0, 160) }); return; }
        const call = /^(?:Call\s+)?(\w+)\s*(?:\(.*\))?$/i.exec(t);
        if (call && !HOUSEKEEPING.test(t) && !/^(End|Exit|Next|Loop|Wend|Else|DoEvents|Calculate)$/i.test(call[1])) { push({ type: "calls", name: call[1], line }); return; }
        if (HOUSEKEEPING.test(t)) return;
        cur!.notUnderstood.push({ line, text: t.slice(0, 160) });
      }
    }
  }
  // Calls to procedures that do not exist in the project are not understood; calls to ones that do are followed.
  const names = new Set(procedures.map((p) => p.name.toLowerCase()));
  for (const p of procedures) for (const a of [...p.actions]) if (a.type === "calls" && !names.has(a.name.toLowerCase())) { p.actions.splice(p.actions.indexOf(a), 1); p.notUnderstood.push({ line: a.line, text: `${a.name} (not a procedure in this workbook)` }); }
  for (const b of buttons) {
    const name = b.macro.replace(/^.*!/, "").replace(/^'|'$/g, "").split(".").pop()!;
    const p = procedures.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (p) p.entry.unshift({ kind: "button", detail: `the "${b.caption ?? name}" button on ${b.sheet}` });
  }
  const called = new Set(procedures.flatMap((p) => p.actions.flatMap((a) => (a.type === "calls" ? [a.name.toLowerCase()] : []))));
  for (const p of procedures) {
    p.unsafe = p.actions.some((a) => a.type === "unsafe");
    p.external = p.unsafe || p.actions.some((a) => a.type === "email" || a.type === "file" || a.type === "print" || a.type === "pdf");
    const meaningful = p.actions.filter((a) => a.type !== "message" && a.type !== "calls");
    p.understanding = p.unsafe ? "unsupported" : p.notUnderstood.length === 0 ? "direct" : meaningful.length ? "partial" : "unsupported";
    if (!p.entry.length) p.entry.push({ kind: "internal", detail: called.has(p.name.toLowerCase()) ? "called by other procedures" : "nothing that starts it was found" });
    p.explanation = explainProcedure(p);
  }
  return { modules: modules.map((m) => ({ name: m.name, type: m.type, lines: m.source.split("\n").filter((l) => l.trim() && !/^Attribute VB_/i.test(l)).length })), procedures, buttons };
}

/** What a procedure does, in plain words, from its recognised actions only. */
export function explainProcedure(p: Procedure): string {
  const parts: string[] = [];
  for (const a of p.actions) {
    switch (a.type) {
      case "require": parts.push(`${a.when ? `when ${a.when}, ` : ""}stops${a.message ? ` with "${a.message}"` : ""} if ${a.test === "blank" ? `${a.refs.map(show).join(" or ")} ${a.refs.length > 1 ? "are" : "is"} empty` : a.test === "zero-sum" ? `${a.refs.map(show).join(", ")} add${a.refs.length > 1 ? "" : "s"} up to zero` : `${a.refs.map(show).join(", ")} ${a.refs.length > 1 ? "have" : "has"} nothing in ${a.refs.length > 1 ? "them" : "it"}`}`); break;
      case "threshold": parts.push(`${a.when ? `when ${a.when}, ` : ""}stops${a.message ? ` with "${a.message}"` : ""} if ${show(a.ref)} ${a.op} ${a.limit}`); break;
      case "row-require": parts.push(`checks each row (${a.when})${a.message ? ` and says "${a.message}"` : ""}`); break;
      case "set-value": parts.push(`writes "${a.value}" in ${show(a.ref)}`); break;
      case "copy-value": parts.push(`copies ${show(a.from)} into ${show(a.to)}`); break;
      case "stamp-date": parts.push(`puts today's date in ${show(a.ref)}`); break;
      case "set-formula": parts.push(`puts the formula ${a.formula} in ${show(a.ref)}`); break;
      case "compute": parts.push(`sets ${show(a.ref)} to ${a.expr}`); break;
      case "copy-sheet": parts.push(`copies the sheet ${a.sheet}`); break;
      case "add-sheet": parts.push("adds a sheet"); break;
      case "name-sheet": parts.push(`names it ${a.expr}`); break;
      case "clear": parts.push(`clears ${show(a.ref)}`); break;
      case "copy-rows": parts.push(`copies rows${a.when ? ` whose column ${a.when.column} is "${a.when.equals}"` : ""}${a.to ? ` to ${a.to}` : ""}`); break;
      case "delete-rows": parts.push("deletes rows"); break;
      case "sort": parts.push("sorts a range"); break;
      case "filter": parts.push("filters a range"); break;
      case "print": parts.push("prints"); break;
      case "pdf": parts.push("saves a PDF"); break;
      case "file": parts.push(`opens or saves a file (${a.detail})`); break;
      case "email": parts.push("sends an e-mail through Outlook"); break;
      case "message": break;
      case "prompt": parts.push(`asks "${a.text}"`); break;
      case "calls": parts.push(`runs ${a.name}`); break;
      case "unsafe": parts.push(`${a.what} — not analysed further`); break;
    }
  }
  const msgs = p.actions.filter((a): a is Extract<MacroAction, { type: "message" }> => a.type === "message");
  if (msgs.length) parts.push(`shows ${msgs.map((m) => `"${m.text}"`).join(", ")}`);
  const said = parts.filter((x, i) => x !== parts[i - 1]);
  // Anything on the Macros list can be run from there; say so only when nothing else starts it.
  const starts = p.entry.some((e) => e.kind === "button") ? p.entry.filter((e) => e.kind !== "macro-list") : p.entry;
  const how = starts.map((e) => e.kind === "button" ? `When ${e.detail} is pressed` : e.kind === "event" ? cap(e.detail) : e.kind === "macro-list" ? "When run" : "When called").map((x, i) => (i ? x.charAt(0).toLowerCase() + x.slice(1) : x)).join(", or ");
  return `${how}, ${p.name} ${said.length ? said.join(", then ") : "does nothing SI recognises"}.${p.notUnderstood.length ? ` ${p.notUnderstood.length} statement${p.notUnderstood.length === 1 ? " was" : "s were"} not understood (line${p.notUnderstood.length === 1 ? "" : "s"} ${p.notUnderstood.slice(0, 12).map((n) => n.line).join(", ")}${p.notUnderstood.length > 12 ? ", …" : ""}), so this description is incomplete.` : ""}`;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
