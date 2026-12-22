/**
 * A workbook's macros as evidence: what they are, how they start, what SI could read of them, and the question that has
 * to be answered because the application will not do what they do.
 *
 * The source is read as text (vba.ts) and matched against known patterns (macros.ts). Nothing here runs, loads or
 * translates a macro, and nothing a macro does is added to the application: SI reports it and asks. A macro that
 * changes anything, that SI does not fully understand, or that cannot be read at all blocks the application until a
 * person decides (docs/MACROS.md).
 */
import { unzipSync } from "fflate";
import { withCoverage } from "./coverage.ts";
import { inspect } from "./inspect.ts";
import { analyzeMacros, type MacroAction, type MacroAnalysis, type MacroButton, type Procedure } from "./macros.ts";
import type { Evidence, Finding, Reconstruction, Unknown } from "./model.ts";
import { reconstruct } from "./reconstruct.ts";
import { sha256 } from "./sha256.ts";
import type { Inventory } from "./types.ts";
import { readVbaProject, VbaUnreadable } from "./vba.ts";
import { parseXml, type XmlNode } from "./xml.ts";

export type MacroProject = NonNullable<Inventory["workbook"]["macroProject"]>;

/** Answers that keep the application unbuilt. */
export const MACRO_HOLD = "Hold the application until these steps can be reproduced";
const MAX_FINDINGS = 200;

/** The workbook, understood: its inventory and reconstruction, with its macros as evidence and every formula accounted for. */
export function understand(bytes: Uint8Array, name: string): { inv: Inventory; rec: Reconstruction } {
  const inv = inspect(bytes, name);
  const project = readMacros(bytes, inv);
  // The inventory's own note claims the source was read and analysed. It is replaced by what actually happened.
  if (project) inv.workbook.warnings = inv.workbook.warnings.filter((w) => !/VBA macro project/.test(w));
  const rec = reconstruct(inv);
  if (project) {
    inv.workbook.macros = true;
    inv.workbook.macroProject = project;
    inv.workbook.warnings = [...inv.workbook.warnings, project.readable
      ? "The workbook contains macros. Their source was read as text and analysed; none of it was run."
      : `The workbook contains macros that could not be read (${project.reason}) None of them was run.`];
  }
  return { inv, rec: withCoverage(project ? withMacros(rec, inv, project) : rec, inv) };
}

/**
 * The macro project of a workbook `inspect` has already accepted (so its zip is within SI's limits), or null when it
 * has none. Anything unexpected makes it unreadable, with the reason: never a partial reading passed off as a whole.
 */
export function readMacros(bytes: Uint8Array, inv: Inventory): MacroProject | null {
  if (inv.source.format !== "xlsx") return null;
  const names: string[] = [];
  const files = unzipSync(bytes, { filter: (f) => { names.push(f.name); return /(^|\/)vbaProject\.bin$/i.test(f.name) || /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|worksheets\/(_rels\/)?[^/]+|drawings\/[^/]+\.(vml|xml))$/.test(f.name); } });
  const projects = names.filter((n) => /(^|\/)vbaProject\.bin$/i.test(n));
  const old = names.some((n) => /^xl\/macrosheets\//i.test(n));
  if (!projects.length && !old) return null;
  const { buttons, tabs } = controls(files);
  const no = (reason: string): MacroProject => ({ readable: false, reason, buttons: redacted(buttons) });
  if (old) return no("It has Excel 4.0 macro sheets, an old kind of macro SI does not read.");
  if (projects.length > 1) return no("It holds more than one macro project.");
  try {
    const { modules } = readVbaProject(files[projects[0]]);
    if (modules.reduce((n, m) => n + m.source.split("\n").length, 0) > 100_000) return no("It has more than 100,000 lines.");
    return { readable: true, analysis: redacted(analyzeMacros(modules, buttons, tabs)) };
  } catch (e) {
    return no(e instanceof VbaUnreadable ? e.message : "The macro project is damaged.");
  }
}

/** Buttons and shapes that start a macro, and each sheet's tab name by the code name its module has. */
function controls(files: Record<string, Uint8Array>): { buttons: MacroButton[]; tabs: Map<string, string> } {
  const buttons: MacroButton[] = [], tabs = new Map<string, string>();
  const text = (p: string) => (files[p] ? new TextDecoder().decode(files[p]) : "");
  const xml = (p: string): XmlNode | undefined => { try { return files[p] ? parseXml(text(p)) : undefined; } catch { return undefined; } };
  const all = (n: XmlNode | undefined, name: string): XmlNode[] => (n ? n.children.flatMap((c) => [...(c.name === name ? [c] : []), ...all(c, name)]) : []);
  const words = (n: XmlNode): string => [n.text, ...n.children.map(words)].join(" ").replace(/\s+/g, " ").trim();
  const targets = (part: string) => {
    const at = part.lastIndexOf("/") + 1, dir = part.slice(0, at);
    return all(xml(`${dir}_rels/${part.slice(at)}.rels`), "Relationship").filter((r) => r.attrs.TargetMode !== "External").map((r) => {
      const out: string[] = [];
      for (const s of (r.attrs.Target?.startsWith("/") ? r.attrs.Target.slice(1) : dir + r.attrs.Target).split("/")) { if (s === "..") out.pop(); else if (s !== ".") out.push(s); }
      return { id: r.attrs.Id, path: out.join("/") };
    });
  };
  const parts = new Map(targets("xl/workbook.xml").map((t) => [t.id, t.path]));
  for (const s of all(xml("xl/workbook.xml"), "sheet")) {
    const part = parts.get(s.attrs["r:id"]), sheet = s.attrs.name;
    if (!part || !files[part]) continue;
    const code = /<sheetPr[^>]*\scodeName="([^"]*)"/.exec(text(part).slice(0, 4096))?.[1];
    if (code) tabs.set(code.toLowerCase(), sheet);
    for (const { path } of targets(part)) {
      if (/\.vml$/i.test(path)) for (const shape of all(xml(path), "v:shape")) {
        const macro = all(shape, "x:FmlaMacro")[0]?.text.trim();
        const caption = all(shape, "v:textbox").map(words).join(" ").trim();
        if (macro) buttons.push({ sheet, macro, ...(caption ? { caption } : {}), source: path });
      } else if (/drawings\/[^/]+\.xml$/i.test(path)) for (const kind of ["xdr:sp", "xdr:pic"]) for (const shape of all(xml(path), kind)) {
        const caption = all(shape, "a:t").map((t) => t.text).join("").trim();
        if (shape.attrs.macro) buttons.push({ sheet, macro: shape.attrs.macro, ...(caption ? { caption } : {}), source: path });
      }
    }
  }
  return { buttons, tabs };
}

/** Passwords and keys written into macro code are not repeated in SI's records, on screen, or to a model. */
export function redact(t: string): string {
  return t
    .replace(/(\.(?:un)?protect\b)(.*)/gi, (_m, a: string, b: string) => a + b.replace(/"[^"]*"/g, '"[hidden]"'))
    .replace(/(\b\w*(?:password|passwd|pwd|passphrase|secret|token|api_?key)\w*\s*:?=\s*)"(?:[^"]|"")*"/gi, '$1"[hidden]"')
    .replace(/(\b(?:password|passwd|pwd|passphrase|secret|token|api_?key|accountkey|sig)\s*=\s*)[^;"&\s[]+/gi, "$1[hidden]")
    .replace(/\b(bearer|basic)\s+[\w+/=.~-]{8,}/gi, "$1 [hidden]");
}
function redacted<T>(v: T): T {
  if (typeof v === "string") return redact(v) as T;
  if (Array.isArray(v)) return v.map(redacted) as T;
  return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redacted(x)])) as T : v;
}

/** Actions that neither change the workbook's data nor check anything. Everything else is part of the process. */
const HARMLESS = new Set<MacroAction["type"]>(["message", "print", "pdf", "filter", "calls"]);
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** ApproveJob, approve_job → "Approve job": the name a person gave it, readable. */
const words = (name: string) => { const w = name.replace(/_+/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").trim(); return w.charAt(0).toUpperCase() + w.slice(1).replace(/\b[A-Z](?=[a-z])/g, (c) => c.toLowerCase()); };

/** What a person would call it: the button they press, else the macro's own name. */
function title(p: Procedure, buttons: MacroButton[]): string {
  const b = buttons.find((x) => target(x).toLowerCase() === p.name.toLowerCase());
  if (b) return `the “${b.caption ?? words(p.name)}” button on ${b.sheet}`;
  const event = p.entry.find((e) => e.kind === "event");
  if (p.name === "(module level)") return `code in ${p.module}`;
  return event ? `a macro that runs by itself ${event.detail.replace(/^(.+?): (.+)$/, "$2 ($1)")}` : `the macro “${words(p.name)}”`;
}
const target = (b: MacroButton) => b.macro.replace(/^.*!/, "").replace(/'/g, "").split(".").pop() ?? "";

export function withMacros(rec: Reconstruction, inv: Inventory, project: MacroProject): Reconstruction {
  const evidence: Evidence[] = [...rec.evidence], findings: Finding[] = [...rec.findings];
  let unknowns: Unknown[] = [...rec.unknowns];
  const id = (prefix: string, key: string) => `${prefix}_${sha256(`${inv.source.sha256}|macro|${key}`).slice(0, 16)}`;
  const ev = (key: string, e: Omit<Evidence, "id">) => { const x = { id: id("ev", key), ...e }; evidence.push(x); return x.id; };
  const find = (key: string, heading: string, statement: string, cites: string[]) => findings.push({ id: id("fd", key), classification: "OBSERVED", category: "macro", title: heading, statement, evidence: cites, source: "deterministic:macro" });
  // A question cites the summary, never the macros' own text: what a question cites is sent to the wording model when
  // someone asks for it, and the code is one click away in the findings.
  const ask = (steps: string[], opening: string) => unknowns.push({
    id: id("uq", "steps"), question: `${opening} Build the application without what they do, or hold it until it can be reproduced?`,
    why: "Macros do part of the work today. The application would look complete while leaving that work undone.",
    impact: "critical", evidence: [ev("steps", { kind: "macro", detail: opening, values: steps })],
    options: ["Build without the macros; people do these steps themselves", MACRO_HOLD], holds: [MACRO_HOLD], affects: "macros",
  });

  if (!project.readable) {
    const e = ev("unreadable", { kind: "macro", detail: `The macros could not be read: ${project.reason}` });
    find("unreadable", "The workbook has macros SI could not read", `${project.reason} SI does not know what they do. They were not run.`, [e]);
    ask([], "The workbook has macros SI could not read, so it does not know what they do.");
  } else {
    const { procedures, buttons } = project.analysis;
    if (!procedures.length) find("empty", "The workbook can hold macros, but has none", "Its macro project has no procedures in it.", [ev("empty", { kind: "macro", detail: `A macro project of ${plural(project.analysis.modules.length, "module")} with no procedures` })]);

    // A function written in the macros can be used by the sheet's own formulas: then it is a calculation, not a step.
    const formulas = [...inv.formulas.map((f) => ({ at: `${f.sheet}!${f.ref}`, sheet: f.sheet, text: f.formula })), ...inv.workbook.definedNames.map((n) => ({ at: `the name ${n.name}`, sheet: "", text: n.ref })),
      ...inv.sheets.flatMap((s) => [...s.validations, ...s.conditionalFormats].map((r) => ({ at: `a rule on ${s.name}`, sheet: s.name, text: JSON.stringify(r) })))];
    const usedBy = (p: Procedure) => { const re = new RegExp(`(?<![\\w.])${escaped(p.name)}\\s*\\(`, "i"); return p.kind === "Function" ? formulas.filter((f) => re.test(f.text)) : []; };

    procedures.forEach((p, i) => {
      if (i >= MAX_FINDINGS) return;
      const where = `${p.module}, ${p.firstLine === p.lastLine ? `line ${p.firstLine}` : `lines ${p.firstLine}–${p.lastLine}`}`;
      const unread = p.notUnderstood.slice(0, 20).map((n) => `line ${n.line}: ${n.text}`).join("; ");
      const e = ev(`${p.module}|${p.name}|${p.firstLine}`, { kind: "macro", detail: `${where}. ${p.explanation}${unread ? ` Not understood: ${unread}${p.notUnderstood.length > 20 ? "; …" : ""}` : ""}`.slice(0, 3900) });
      const outside = [...new Set(p.actions.flatMap((a) => (a.type === "unsafe" ? [a.what] : a.type === "email" ? ["sends e-mail"] : a.type === "file" ? ["opens or saves files"] : [])))];
      find(`${p.module}|${p.name}|${p.firstLine}`, `Macro: ${p.name === "(module level)" ? `code in ${p.module}` : words(p.name)}${outside.length ? " (reaches outside the workbook)" : ""}`,
        `${p.explanation}${outside.length ? ` It ${outside.join(", ")}.` : ""} SI read this and did not run it. The application does not do it.`.slice(0, 3900), [e]);
    });
    if (procedures.length > MAX_FINDINGS) find("more", `${procedures.length - MAX_FINDINGS} more macros`, `SI lists the first ${MAX_FINDINGS} of ${procedures.length}. All of them were read, and all count towards the decision about macros.`, [ev("more", { kind: "macro", detail: `${procedures.length} procedures` })]);

    for (const p of procedures) {
      const cells = usedBy(p);
      if (!cells.length) continue;
      const sheets = [...new Set(cells.map((c) => c.sheet).filter(Boolean))];
      const e = ev(`function|${p.name}`, { kind: "macro", ...(sheets.length === 1 ? { sheet: sheets[0], range: cells.map((c) => c.at.split("!")[1]).filter(Boolean).slice(0, 200).join(",") } : {}), detail: `${plural(cells.length, "formula")} use ${p.name}, a function written in the workbook's macros: ${cells.slice(0, 12).map((c) => c.at).join(", ")}${cells.length > 12 ? ", …" : ""}`, values: [words(p.name), ...sheets] });
      // SI already asks, in up to three ways, about formulas whose function it does not know. Those are one cause, and
      // SI now knows what it is: one question, and it blocks.
      const same = (u: Unknown) => u.impact !== "critical" && new RegExp(`(?:\\buses? ${escaped(p.name)},|(?<![\\w.])${escaped(p.name)}\\()`, "i").test(u.question);
      const merged = unknowns.filter(same).flatMap((u) => u.evidence);
      unknowns = unknowns.filter((u) => !same(u));
      unknowns.push({
        id: id("uq", `function|${p.name}`), question: `${plural(cells.length, "formula")} on ${sheets.join(", ") || "the workbook"} use ${p.name}, a calculation written in the workbook's macros. SI does not reproduce it, so the application would not calculate these results. Keep the workbook's values as they are (nothing recalculates them), or hold the application until this calculation can be reproduced?`,
        why: "The results would stop following from the entries behind them, and nothing on screen would say so.",
        impact: "critical", evidence: [e, ...merged],
        options: ["Keep the workbook's values, not recalculated", MACRO_HOLD], holds: [MACRO_HOLD], affects: `macro-function:${p.name}`,
      });
    }

    // The steps people would lose: each macro that can start, with everything it calls.
    const byName = new Map(procedures.map((p) => [p.name.toLowerCase(), p]));
    const reach = (p: Procedure, seen = new Set<Procedure>()): Set<Procedure> => {
      if (!seen.has(p)) { seen.add(p); for (const a of p.actions) if (a.type === "calls") { const q = byName.get(a.name.toLowerCase()); if (q) reach(q, seen); } }
      return seen;
    };
    const works = (p: Procedure) => p.notUnderstood.length > 0 || p.actions.some((a) => !HARMLESS.has(a.type));
    const mentioned = (p: Procedure) => procedures.some((q) => q !== p && [...q.actions.map((a) => JSON.stringify(a)), ...q.notUnderstood.map((n) => n.text)].some((t) => new RegExp(`\\b${escaped(p.name)}\\b`, "i").test(t)));
    // A function no formula and no other macro uses does nothing. One that only formulas use has its own question.
    const live = procedures.filter((p) => p.kind !== "Function" || mentioned(p));
    const called = new Set(live.flatMap((p) => [...reach(p)].filter((q) => q !== p)));
    const roots = live.filter((p) => !called.has(p) && [...reach(p)].some(works));
    const covered = new Set(roots.flatMap((p) => [...reach(p)]));
    for (const p of live) if (works(p) && !covered.has(p)) { roots.push(p); for (const q of reach(p)) covered.add(q); } // macros that call each other
    // A button whose macro is not in this workbook starts something SI cannot see.
    const lost = buttons.filter((b) => !byName.has(target(b).toLowerCase()));
    const steps = [...new Set([...roots.map((p) => title(p, buttons)), ...lost.map((b) => `the “${b.caption ?? words(target(b))}” button on ${b.sheet}, whose macro is not in this workbook`)])];
    if (steps.length) ask(steps, `The workbook's macros do ${plural(steps.length, "thing")} the application would not do: ${steps.slice(0, 8).join("; ")}${steps.length > 8 ? `; and ${steps.length - 8} more` : ""}.`);
  }
  const count = (c: Finding["classification"]) => findings.filter((f) => f.classification === c).length;
  return { ...rec, evidence, findings, unknowns, stats: { observed: count("OBSERVED"), inferred: count("INFERRED"), proposed: count("PROPOSED"), unknowns: unknowns.length } };
}
