/**
 * A change described in plain words, turned into a change set someone can review: the model interprets the owner's
 * sentence against the current specification and proposes operations; this module checks every operation against a
 * trial copy of that specification and says, from the trial itself (not from the model's prose), what would change.
 *
 * Nothing here changes anything. An accepted proposal goes through the same path as any change request: a new draft
 * specification version that the owner approves, then generation, tests, a rehearsal on a copy of the live data, and
 * verification before it replaces the running application (feltkit/changes.ts, feltkit/generations.ts).
 *
 * What the model sees: the specification's entities, fields, calculations (in words), lifecycles and reports, and the
 * owner's sentence. Never the workbook, its values or its records.
 */
import { applyChange, materialDiff, type ChangeOp, type ProcessSpec } from "../engine/spec.ts";

export interface ChangeInput {
  app: string;
  entities: { name: string; label: string; kind: "document" | "lines" | "records"; partOf?: string; fields: { name: string; label: string; type: string; choices?: string[]; calculated?: string }[] }[];
  lifecycles: { entity: string; field: string; states: string[] }[];
  reports: string[];
  roles: string[];
}
export interface ChangeQuestion { ask: string; options?: string[]; assumed: string }
export interface ChangeProposal {
  interpretation: string;
  impact: string[];
  questions: ChangeQuestion[];
  ops: ChangeOp[];
  cannot: string[];
}
export interface CheckedChange {
  /** Operations that apply, in order, to the current specification. */
  ops: ChangeOp[];
  rejected: { op: unknown; reason: string }[];
  /** What the trial specification gains, written by SI from the trial (never by the model). */
  changeSet: string[];
  /** Specification sections the change touches. */
  touches: string[];
  questions: ChangeQuestion[];
  cannot: string[];
  interpretation: string;
  impact: string[];
  /** The proposal could be read and every operation applies. */
  complete: boolean;
}

export function changeInput(spec: ProcessSpec): ChangeInput {
  return {
    app: spec.app.title,
    entities: spec.entities.map((e) => ({
      name: e.name, label: e.label, kind: e.form ? "document" : e.partOf ? "lines" : "records", ...(e.partOf ? { partOf: e.partOf.entity } : {}),
      fields: e.fields.map((f) => ({ name: f.name, label: f.label, type: f.type, ...(f.enum ? { choices: f.enum } : {}), ...(f.calc ? { calculated: f.calc.explain } : {}) })),
    })),
    lifecycles: spec.workflows.map((w) => ({ entity: w.entity, field: w.field, states: w.states })),
    reports: spec.reports.map((r) => r.label),
    roles: spec.roles.map((r) => `${r.label}: ${r.may.join(", ")}`),
  };
}

const SYSTEM = `You turn a business owner's description of a change into a change set for their application.
You are given the application's current specification (its records, fields, calculations, lifecycles, reports and
roles) and the owner's description. Return only JSON:

{"interpretation": "one or two sentences: what you understood, in the owner's words",
 "impact": ["each existing thing the change touches or must leave alone, by its label"],
 "questions": [{"ask": "a question only the owner can answer", "options": ["..."], "assumed": "what the change set assumes until they answer"}],
 "ops": [ ...operations... ],
 "cannot": ["each part of the request these operations cannot express, said plainly"]}

Operations (the only ones that exist; names are camelCase; never invent another):
- {"op":"addEntity","entity":{"name":"mileage","label":"Mileage","partOf":"<document entity name, optional>","fields":[{"name":"miles","label":"Miles driven","type":"number","required":true}]}}
  A new kind of record. With partOf, each record belongs to one document of that entity (like a timesheet's lines) and
  gets a link field named after the document entity automatically; do not add that field yourself.
- {"op":"addField","entity":"<entity>","field":{"name":"...","label":"...","type":"...","enum":["..."],"required":false}}
- {"op":"addWorkflow","entity":"<entity>","field":{"name":"approval","label":"Approval"},"states":["Submitted","Approved"]}
  A status that moves one step at a time, on an entity that has no lifecycle yet.
- {"op":"addState","entity":"<entity>","state":"...","after":"<existing state, optional>"}
- {"op":"addTotal","entity":"<document entity>","field":{"name":"...","label":"..."},"fn":"sum"|"count","of":{"entity":"<its lines entity>","field":"<number field, for sum>"},"where":{"field":"<field of the lines>","equals":"<value>"}}
  A calculated field on a document over its own lines; "where" keeps only lines whose field equals the value.
- {"op":"setParameter","name":"<setting>","value":...}
- {"op":"renameApp","title":"..."}
Field types: string, number, integer, currency, percent, date, boolean, enum (enum needs "enum": [choices]).

Rules, which a program checks:
- Change only what the description asks. Never remove, rename or recalculate an existing field, record or rule.
- Refer to existing entities and fields by the names in the specification.
- Where the description is ambiguous, or names something the specification does not have (a report, a role, a
  person), ask in "questions" and say what the operations assume meanwhile. Do not invent it.
- What no operation can express (for example: who is allowed to approve, notifications, a printed report layout) goes
  in "cannot", not into an operation that approximates it.`;

export function changeRequest(inp: ChangeInput, description: string, answers: { ask: string; answer: string }[] = []) {
  return [
    { role: "system" as const, content: SYSTEM },
    { role: "user" as const, content: JSON.stringify({ specification: inp, description, ...(answers.length ? { answers } : {}) }) },
  ];
}

export function parseChange(text: string): ChangeProposal | null {
  const body = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = body.indexOf("{"), end = body.lastIndexOf("}");
  if (start < 0 || end < start) return null;
  try {
    const v = JSON.parse(body.slice(start, end + 1));
    if (!v || typeof v !== "object" || !Array.isArray(v.ops)) return null;
    const strings = (x: unknown) => (Array.isArray(x) ? x.filter((s) => typeof s === "string").map((s) => s.slice(0, 500)) : []);
    return {
      interpretation: typeof v.interpretation === "string" ? v.interpretation.slice(0, 1000) : "",
      impact: strings(v.impact).slice(0, 20),
      questions: (Array.isArray(v.questions) ? v.questions : []).filter((q: any) => q && typeof q.ask === "string").slice(0, 10).map((q: any) => ({ ask: q.ask.slice(0, 500), ...(Array.isArray(q.options) ? { options: strings(q.options).slice(0, 6) } : {}), assumed: typeof q.assumed === "string" ? q.assumed.slice(0, 500) : "" })),
      ops: v.ops.slice(0, 20),
      cannot: strings(v.cannot).slice(0, 10),
    };
  } catch { return null; }
}

const KNOWN = new Set(["addField", "setParameter", "addState", "renameApp", "addEntity", "addTotal", "addWorkflow"]);

/** Apply each proposed operation to a trial copy, in order; keep those that apply, refuse the rest with SI's reason. */
export function checkChange(spec: ProcessSpec, proposal: ChangeProposal | null): CheckedChange {
  const out: CheckedChange = { ops: [], rejected: [], changeSet: [], touches: [], questions: proposal?.questions ?? [], cannot: proposal?.cannot ?? [], interpretation: proposal?.interpretation ?? "", impact: proposal?.impact ?? [], complete: false };
  if (!proposal) { out.rejected.push({ op: null, reason: "The model's answer could not be read as a change set." }); return out; }
  const trial: ProcessSpec = structuredClone(spec);
  const before = { added: trial.added.length, changes: trial.changes.length };
  for (const op of proposal.ops) {
    if (!op || typeof op !== "object" || !KNOWN.has((op as ChangeOp).op)) { out.rejected.push({ op, reason: `Not an operation SI has: ${JSON.stringify((op as any)?.op ?? op)}` }); continue; }
    const attempt: ProcessSpec = structuredClone(trial);
    try { applyChange(attempt, structuredClone(op)); } catch (e) { out.rejected.push({ op, reason: (e as Error).message }); continue; }
    applyChange(trial, structuredClone(op));
    out.ops.push(op);
  }
  out.changeSet = [...trial.added.slice(before.added), ...trial.changes.slice(before.changes)];
  out.touches = materialDiff(spec, trial);
  out.complete = out.ops.length > 0 && out.rejected.length === 0;
  return out;
}
