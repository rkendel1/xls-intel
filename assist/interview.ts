/**
 * The owner interview: SI's open questions, grouped and worded for a business owner by a model, then checked.
 *
 * Nothing here decides anything. The model only rewords and groups questions SI has already raised, each citing
 * evidence SI already holds; `validate` rejects anything that is not traceable to that input. Answers still resolve
 * the original questions, through the same decisions, change requests and approvals as before.
 *
 * Provider-neutral: `request` returns AppPort generation messages, which FeltKit's `ctx.model.generate` and
 * AppPort Services' `streamGeneration` both take.
 */
import type { Reconstruction } from "../engine/model.ts";

export interface InterviewInput {
  /** `facts`: more that SI itself states about the question (its own plain wording, counts), which may be repeated. */
  questions: { id: string; impact: string; question: string; why: string; assumption?: string; evidence: string[]; facts?: string }[];
  evidence: { id: string; where: string; detail: string }[];
}
export interface InterviewQuestion { ask: string; covers: string[]; evidence: string[] }
export interface Checked {
  accepted: InterviewQuestion[];
  rejected: { question: InterviewQuestion | null; reasons: string[] }[];
  /** SI question ids no accepted interview question covers; and those covered more than once. */
  uncovered: string[];
  duplicated: string[];
}

export function input(rec: Reconstruction): InterviewInput {
  const used = new Set(rec.unknowns.flatMap((u) => u.evidence));
  return {
    questions: rec.unknowns.map((u) => ({ id: u.id, impact: u.impact, question: u.question, why: u.why, ...(u.assumption ? { assumption: u.assumption } : {}), evidence: u.evidence })),
    evidence: rec.evidence.filter((e) => used.has(e.id)).map((e) => ({ id: e.id, where: [e.sheet, e.range].filter(Boolean).join("!"), detail: e.detail })),
  };
}

const SYSTEM = `You help a small-business owner confirm how their spreadsheet works before it becomes an application.
You are given the open questions a deterministic analysis raised about the workbook, each with the evidence it cites.

Write a short interview: as few questions as a busy owner can answer in a few minutes, in plain business language, no
spreadsheet jargon beyond naming a sheet or a cell where that helps them find it.

Rules, which a program checks:
- Every input question id must be covered by exactly one interview question ("covers").
- Only group questions that one answer can settle. Keep "critical" questions on their own or with closely related ones.
- "evidence" lists ids taken only from the evidence of the questions it covers.
- Quote no number, cell, value or name that does not appear in the covered questions or their evidence. Do not add
  facts, causes or recommendations of your own.

Reply with JSON only, no prose and no code fence:
{"questions":[{"ask":"...","covers":["<question id>",...],"evidence":["<evidence id>",...]}]}`;

export function request(inp: InterviewInput) {
  return [
    { role: "system" as const, content: SYSTEM },
    { role: "user" as const, content: JSON.stringify(inp) },
  ];
}

/** Numbers, cell references and quoted text in a string: the specifics that must be traceable to the input. */
function claims(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/"([^"]{2,})"|“([^”]{2,})”/g)) out.push((m[1] ?? m[2]).trim());
  for (const m of text.matchAll(/\b[A-Z]{1,3}\d{1,7}\b|\d[\d,]*(?:\.\d+)?%?/g)) out.push(m[0]);
  return out;
}
const norm = (s: string) => s.replace(/\$(?=[A-Z]{0,3}\$?\d)/gi, "").toLowerCase().replace(/[,\s]+/g, " ").replace(/%/g, "").trim();

const REF = /\b[A-Z]{1,3}\d{1,7}\b/g;
const numbers = (s: string) => new Set([...s.replace(/\$/g, "").replace(REF, " ").replace(/(\d),(?=\d{3}\b)/g, "$1").matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0])));
/**
 * Whether the source states a claim. Numbers and references are compared whole: "5" is not in "1850", nor E2 in E26.
 * A percentage may be written either way round (0.22, 22%), and a row number may come from a reference to that row.
 */
function stated(claim: string, text: string, source: string): boolean {
  if (/^[A-Z]{1,3}\d{1,7}$/.test(claim)) return new RegExp(`\\b${claim}\\b`).test(source.replace(/\$/g, ""));
  if (/^\d[\d,]*(?:\.\d+)?%?$/.test(claim)) {
    const n = Number(claim.replace(/[,%]/g, "")), known = numbers(source);
    if (known.has(n) || (claim.endsWith("%") && [...known].some((k) => Math.abs(k * 100 - n) < 1e-9))) return true;
    return !claim.endsWith("%") && /\brows?\b/i.test(text) && [...source.replace(/\$/g, "").matchAll(REF)].some((m) => m[0].endsWith(claim) && m[0].replace(/^[A-Z]+/, "") === claim);
  }
  return norm(source).includes(norm(claim));
}

export function parse(text: string): { questions: InterviewQuestion[] } | null {
  const body = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    const v = JSON.parse(body);
    return v && Array.isArray(v.questions) ? v : null;
  } catch { return null; }
}

export function validate(inp: InterviewInput, out: { questions: InterviewQuestion[] } | null): Checked {
  const res: Checked = { accepted: [], rejected: [], uncovered: [], duplicated: [] };
  if (!out) { res.rejected.push({ question: null, reasons: ["not the JSON asked for"] }); res.uncovered = inp.questions.map((q) => q.id); return res; }
  const byId = new Map(inp.questions.map((q) => [q.id, q]));
  const ev = new Map(inp.evidence.map((e) => [e.id, e]));
  const seen = new Map<string, number>();
  for (const q of out.questions) {
    const reasons: string[] = [];
    if (typeof q?.ask !== "string" || !q.ask.trim()) reasons.push("no question text");
    const covers = Array.isArray(q?.covers) ? q.covers : [];
    const cites = Array.isArray(q?.evidence) ? q.evidence : [];
    if (!covers.length) reasons.push("covers no SI question");
    for (const id of covers) if (!byId.has(id)) reasons.push(`covers ${id}, which SI did not ask`);
    const allowed = new Set(covers.flatMap((id) => byId.get(id)?.evidence ?? []));
    for (const id of cites) if (!ev.has(id)) reasons.push(`cites ${id}, which does not exist`); else if (!allowed.has(id)) reasons.push(`cites ${id}, which none of its questions cite`);
    // Grounding: everything specific it says must appear in what it covers.
    const source = (covers.map((id) => byId.get(id)).filter(Boolean).flatMap((u) => [u!.question, u!.why, u!.assumption ?? "", u!.facts ?? "", ...u!.evidence.map((e) => `${ev.get(e)?.where ?? ""} ${ev.get(e)?.detail ?? ""}`)]).join(" \n "));
    for (const c of claims(q?.ask ?? "")) if (!stated(c, q.ask, source)) reasons.push(`says "${c}", which its questions and evidence do not`);
    if (reasons.length) { res.rejected.push({ question: q, reasons }); continue; }
    res.accepted.push(q);
    for (const id of covers) seen.set(id, (seen.get(id) ?? 0) + 1);
  }
  res.uncovered = inp.questions.map((q) => q.id).filter((id) => !seen.has(id));
  res.duplicated = [...seen].filter(([, n]) => n > 1).map(([id]) => id);
  return res;
}

/**
 * What happens if the owner does not answer is SI's state, not the model's prose: the covered questions' recorded
 * assumptions, or (with none) that the question stays open and is listed as an exception on the approval
 * (engine/spec.ts unresolved, feltkit/approvals.ts). A model-written version invented a default once in 62.
 */
export function ifUnanswered(inp: InterviewInput, q: InterviewQuestion): string {
  const by = new Map(inp.questions.map((u) => [u.id, u]));
  const covered = q.covers.map((id) => by.get(id)).filter((u): u is InterviewInput["questions"][number] => !!u);
  const assumed = [...new Set(covered.filter((u) => u.impact !== "critical" && u.assumption).map((u) => u.assumption!))];
  const open = covered.filter((u) => u.impact === "critical" || !u.assumption).length;
  const parts = [...assumed];
  if (open) parts.push(open === covered.length ? "Left open, and listed as an exception when you approve." : `${open} of these ${covered.length} are left open, and listed as exceptions when you approve.`);
  return parts.join(" ");
}

/**
 * The deterministic alternative to the model: one question per thing the answers change (a table's migration, a
 * record type, a sheet), critical questions kept on their own. This is what the interview has to beat.
 */
export function groupedWithoutModel(rec: Reconstruction): number {
  const subject = (affects: string) => (/^(migration|entity):/.test(affects) ? affects.split(":").slice(0, 2).join(":") : affects.split(/[.!:]/)[0]);
  return new Set(rec.unknowns.map((u) => (u.impact === "critical" ? u.id : subject(u.affects)))).size;
}
