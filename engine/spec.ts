/**
 * The business-process specification: the contract application generation works from. It is built only from the
 * reconstruction, the customer's decisions on proposals, their answers, and explicit change requests; nothing is
 * invented. It is versioned by content: `digest` is the SHA-256 of its canonical JSON.
 */
import type { EntityModel, FieldModel, Reconstruction, SpecExpr, Trace, Unknown } from "./model.ts";
import { explain, TYPED } from "./reconstruct.ts";
import { canonicalJson, sha256 } from "./sha256.ts";
import type { Scalar } from "./calc.ts";
import type { Step } from "./rules.ts";
import { compose, type Use } from "./capabilities.ts";
import { deriveProcess, invariantsOf, type Invariant, type ProcessModel } from "./process.ts";

export interface SpecField {
  name: string;
  label: string;
  type: FieldModel["type"];
  enum?: string[];
  enforceEnum?: boolean;
  required: boolean;
  identifier?: boolean;
  reference?: { entity: string; field: string; enforce: boolean };
  calc?: { expr: SpecExpr; formula: string; explain: string; volatile: boolean; trace?: Trace };
  overridable?: boolean;
  source?: FieldModel["source"];
  addedBy?: string;
}
export interface SpecEntity { name: string; collection: string; label: string; idField?: string; uniqueId: boolean; fields: SpecField[]; source: EntityModel["source"]; hidden?: true; copies?: EntityModel["copies"]; form?: true; partOf?: EntityModel["partOf"] }
export interface ProcessSpec {
  format: "si.process-spec/1";
  app: { name: string; title: string; purpose: string };
  source: { workbook: string; sha256: string };
  entities: SpecEntity[];
  parameters: { name: string; label: string; value: Scalar; source?: { sheet: string; ref: string }; hidden?: true }[];
  workflows: { entity: string; field: string; states: string[]; transitions: "forward-one" | "any"; stamps: { field: string; state: string }[]; steps?: Step[]; lockedIn?: string[]; actors?: { submit?: string; approve?: string } }[];
  reports: { name: string; label: string; rows: { label: string; metrics: { name: string; label: string; expr: SpecExpr }[] }[]; outputs: { label: string; expr: SpecExpr; type?: "date" | "currency" | "percent"; explain?: string; trace?: Trace }[] }[];
  roles: { name: string; label: string; may: string[] }[];
  rules: { text: string; kind: string; findings: string[] }[];
  preserved: string[];
  changes: string[];
  added: string[];
  migration: { entities: { entity: string; sheet: string; range: string; rows: number }[]; decisions: { unknown: string; decision: string }[] };
  assumptions: { unknown: string; question: string; resolution: string; by: "answer" | "assumption" }[];
  unresolved: { unknown: string; question: string; impact: Unknown["impact"] }[];
  proposals: { key: string; title: string; accepted: boolean }[];
  changeRequests: ChangeOp[];
  lineage?: { forkedFrom?: { project: string; specVersion: number; digest: string } };
  /** The business capabilities this specification uses (engine/capabilities.ts compose): a description of it, checked
   *  against it before generation, never a second source of truth. */
  composition?: Use[];
  /** The business process the application serves: who does what, in which order, and what completes it. */
  process?: ProcessModel;
  /** What the business relies on that no accepted proposal may change, checked against the faithful translation. */
  invariants?: Invariant[];
}

export type ChangeOp =
  | { op: "addField"; entity: string; field: { name: string; label: string; type: SpecField["type"]; enum?: string[]; required?: boolean } }
  | { op: "setParameter"; name: string; value: Scalar }
  | { op: "addState"; entity: string; state: string; after?: string }
  | { op: "renameApp"; title: string }
  /** A new kind of record no sheet holds (nothing to migrate). With `partOf`, each one belongs to a document of that
   *  entity, as a form's lines do: shown on the document, and filtered to it in the document's totals. */
  | { op: "addEntity"; entity: { name: string; label: string; partOf?: string; fields: { name: string; label: string; type: SpecField["type"]; enum?: string[]; required?: boolean }[] } }
  /** A calculated field on a document: the sum (or count) of a field over its own lines of `of.entity`, optionally only
   *  the lines whose `where.field` equals `where.equals` (e.g. only Approved mileage). */
  | { op: "addTotal"; entity: string; field: { name: string; label: string }; fn: "sum" | "count"; of: { entity: string; field?: string }; where?: { field: string; equals: string } }
  /** A status that moves one step at a time through `states`, on an entity that has none. */
  | { op: "addWorkflow"; entity: string; field: { name: string; label: string }; states: string[] };

const NAME = /^[a-z][A-Za-z0-9]{0,40}$/;
const TYPES = new Set(["string", "number", "integer", "currency", "percent", "date", "boolean", "enum"]);
function checkField(f: { name: string; label: string; type: string; enum?: string[] }, where: string) {
  if (!NAME.test(f.name)) throw new Error(`${where}: field names are camelCase letters and digits (${f.name})`);
  if (!f.label?.trim() || f.label.length > 80) throw new Error(`${where}: ${f.name} needs a label`);
  if (!TYPES.has(f.type)) throw new Error(`${where}: ${f.name} has an unknown type ${f.type}`);
  if (f.type === "enum" && !(f.enum?.length && f.enum.length <= 30)) throw new Error(`${where}: ${f.name} lists no choices`);
}

export interface Decisions {
  proposals?: Record<string, boolean>;
  answers?: Record<string, { choice?: string; text?: string }>;
  changes?: ChangeOp[];
  title?: string;
  lineage?: ProcessSpec["lineage"];
}

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "app";
}

export function buildSpec(rec: Reconstruction, d: Decisions = {}): { spec: ProcessSpec; digest: string; blocking: string[] } {
  const accepted = (key: string, dflt: boolean) => d.proposals?.[key] ?? dflt;
  const proposals = rec.findings.filter((f) => f.proposal).map((f) => ({ key: f.proposal!.key, title: f.title, accepted: accepted(f.proposal!.key, f.proposal!.defaultAccepted) }));
  const isOn = (key: string) => proposals.find((p) => p.key === key)?.accepted ?? false;
  const answer = (u: Unknown) => d.answers?.[u.id];
  const title = d.title ?? `${rec.inventory.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}`;

  const entities: SpecEntity[] = rec.model.entities.map((e) => ({
    name: e.name, collection: e.collection, label: e.label, ...(e.idField ? { idField: e.idField } : {}), uniqueId: Boolean(e.idField) && isOn(`unique:${e.name}`), source: e.source, ...(e.hidden ? { hidden: true as const } : {}), ...(e.copies ? { copies: e.copies.map((c) => ({ ...c })) } : {}), ...(e.form ? { form: true as const } : {}), ...(e.partOf ? { partOf: { ...e.partOf } } : {}),
    fields: e.fields.map((f) => {
      const overrideKey = `override:${e.name}.${f.name}`;
      let expr = f.calc?.expr, trace = f.calc?.trace;
      if (expr) for (const p of proposals) {
        const m = /^parameterize:([^.]+)\.([^:]+):(.+)$/.exec(p.key);
        if (p.accepted && m && m[1] === e.name && m[2] === f.name) {
          const param = rec.model.parameters.find((x) => x.value === Number(m[3]));
          if (param) {
            expr = replaceNum(expr, Number(m[3]), param.name);
            // The rule is no longer only the workbook's formula, and its explanation says what was changed.
            if (trace) trace = { ...trace, steps: [...trace.steps, { kind: "meaning", text: `The typed ${m[3]} in the formula is now the setting "${param.label}", as approved.` }] };
          }
        }
      }
      const sf: SpecField = {
        name: f.name, label: f.label, type: f.type, required: f.required && !f.calc, source: f.source,
        ...(f.enum ? { enum: f.enum, enforceEnum: isOn(`enum:${e.name}.${f.name}`) } : {}),
        ...(f.identifier ? { identifier: true } : {}),
        ...(f.reference ? { reference: { ...f.reference, enforce: isOn(`ref:${e.name}.${f.name}`) } } : {}),
        ...(f.calc && expr ? { calc: { expr, formula: f.calc.formula, explain: explain(expr, e, rec.model.entities), volatile: f.calc.volatile, ...(trace ? { trace } : {}) } } : {}),
        ...(f.overrides?.length && isOn(overrideKey) ? { overridable: true } : {}),
      };
      return sf;
    }),
  }));

  const workflows: ProcessSpec["workflows"] = rec.model.workflows.map((w) => {
    const ent = rec.model.entities.find((e) => e.name === w.entity);
    const signoff = ent?.fields.find((f) => f.source.fill === "signoff")?.source.signoff ?? [];
    const who = (state: string) => actorOf(signoff.find((x) => x.state === state)?.label);
    const actors = { ...(who("Submitted") ? { submit: who("Submitted") } : {}), ...(who("Approved") ? { approve: who("Approved") } : {}) };
    const base = { entity: w.entity, field: w.field, states: [...w.states], transitions: (isOn(`workflow:${w.entity}`) ? "forward-one" : "any") as "forward-one" | "any", stamps: isOn(`workflow:${w.entity}`) ? w.stamps.filter((s) => s.consistent).map((s) => ({ field: s.field, state: s.state })) : [], ...(Object.keys(actors).length ? { actors } : {}) };
    return { ...base, ...approvalSteps(base, entities, { approver: isOn(`approver:${w.entity}`), returns: isOn(`return:${w.entity}`), complete: isOn(`complete:${w.entity}`), lock: isOn(`lock:${w.entity}`) }) };
  });
  const parameters = rec.model.parameters.map((p) => ({ name: p.name, label: p.label, value: p.value, source: { sheet: p.source.sheet, ref: p.source.ref }, ...(p.source.hidden ? { hidden: true as const } : {}) }));
  const reports = rec.model.reports.map((r) => ({ name: r.name, label: r.label, rows: r.rows.map((row) => ({ label: row.label, metrics: row.metrics.map((m) => ({ name: m.name, label: m.label, expr: m.expr })) })), outputs: r.outputs.map((o) => ({ label: o.label, expr: o.expr, ...(o.type ? { type: o.type } : {}), explain: explain(o.expr, undefined, rec.model.entities), ...(o.trace ? { trace: o.trace } : {}) })) }));

  const assumptions: ProcessSpec["assumptions"] = [];
  const unresolved: ProcessSpec["unresolved"] = [];
  const decisions: ProcessSpec["migration"]["decisions"] = [];
  for (const u of rec.unknowns) {
    const a = answer(u);
    if (a && (a.choice || a.text) && !(a.choice && u.holds?.includes(a.choice))) {
      assumptions.push({ unknown: u.id, question: u.question, resolution: [a.choice, a.text].filter(Boolean).join(": "), by: "answer" });
      if (u.affects.startsWith("migration:")) decisions.push({ unknown: u.id, decision: a.choice ?? a.text! });
    } else if (u.assumption && u.impact !== "critical") {
      assumptions.push({ unknown: u.id, question: u.question, resolution: u.assumption, by: "assumption" });
      if (u.affects.startsWith("migration:")) decisions.push({ unknown: u.id, decision: u.options?.[u.options.length - 1] && /flag|suffix|import/i.test(u.assumption) ? u.assumption : u.assumption });
    } else unresolved.push({ unknown: u.id, question: u.question, impact: u.impact });
  }
  // An override question answered "Recalculate" turns the explicit override off for that field.
  for (const u of rec.unknowns) {
    const a = answer(u);
    if (a?.choice && /recalculate/i.test(a.choice) && u.affects.includes(".")) {
      const [en, fn] = u.affects.split(".");
      const f = entities.find((e) => e.name === en)?.fields.find((x) => x.name === fn);
      if (f) delete f.overridable;
    }
    // Formulas that only filled in sample values: the field is entered, starting with the values the workbook holds.
    if (a?.choice === TYPED && u.affects.includes(".")) {
      const [en, fn] = u.affects.split(".");
      const f = entities.find((e) => e.name === en)?.fields.find((x) => x.name === fn);
      if (f) { delete f.calc; delete f.overridable; }
    }
  }

  const spec: ProcessSpec = {
    format: "si.process-spec/1",
    app: { name: slug(title), title, purpose: rec.model.purpose },
    source: { workbook: rec.inventory.name, sha256: rec.inventory.sha256 },
    entities, parameters, workflows, reports,
    roles: rolesFor(workflows),
    rules: rec.findings.filter((f) => (f.category === "rule" || f.category === "workflow" || f.category === "relationship") && f.classification !== "PROPOSED").map((f) => ({ text: `${f.title}: ${f.statement}`, kind: f.category, findings: [f.id] })),
    preserved: [
      ...entities.flatMap((e) => e.fields.filter((f) => f.calc).map((f) => `${e.label} ${f.label} = ${f.calc!.explain}`)),
      ...reports.map((r) => `${r.label}: the same figures, from the same formulas`),
      "Every record in the workbook, with its values",
    ],
    changes: proposals.filter((p) => p.accepted).map((p) => p.title),
    added: ["Accounts, roles and per-record history", "Everyone sees the same records; screens refresh on their own (every 10 seconds, and when you return to them)", "Settings changed in one place, with history"],
    migration: { entities: entities.map((e) => ({ entity: e.name, sheet: e.source.sheet, range: e.source.range, rows: rec.model.entities.find((x) => x.name === e.name)!.rowCount })), decisions },
    assumptions, unresolved, proposals, changeRequests: [],
    ...(d.lineage ? { lineage: d.lineage } : {}),
  };
  for (const c of d.changes ?? []) applyChange(spec, c);
  finish(spec);
  const blocking = unresolved.filter((u) => u.impact === "critical").map((u) => u.question);
  // A proposal never changes what the business relies on: every invariant of the faithful translation (the same
  // workbook, answers and change requests, with no proposal accepted) must still hold.
  if (proposals.some((p) => p.accepted)) {
    const faithful = buildSpec(rec, { ...d, proposals: Object.fromEntries(proposals.map((p) => [p.key, false])) }).spec;
    const now = new Set((spec.invariants ?? []).filter((i) => i.holds).map((i) => i.id));
    for (const inv of faithful.invariants ?? []) if (inv.holds && !now.has(inv.id)) blocking.push(`An accepted proposal would break a business rule the workbook relies on: ${inv.text}`);
  }
  // Nothing to build from: no answer turns an empty model into an application.
  if (!entities.length && !blocking.length) blocking.push(rec.model.insufficient ?? "The workbook shows no records, form or table to build an application from.");
  return { spec, digest: specDigest(spec), blocking };
}

export const specDigest = (spec: ProcessSpec) => sha256(canonicalJson(spec));

/** Recomputes what the specification's content implies: its capability composition, process and invariants. */
export function finish(spec: ProcessSpec): ProcessSpec {
  spec.composition = compose(spec);
  spec.process = deriveProcess(spec);
  spec.invariants = invariantsOf(spec);
  return spec;
}

/** "Employee signature" → "Employee", "Approved by (manager)" → "Manager": the workbook's own word for who signs. */
export function actorOf(label: string | undefined): string | undefined {
  if (!label) return undefined;
  const words = label.replace(/[:()]/g, " ").replace(/\b(signature|signed|sign[- ]?off|approval|approved|approve|by|date|initials?)\b/gi, " ").replace(/\s+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1).toLowerCase() : undefined;
}

const VERB: Record<string, string> = { Submitted: "Submit", Approved: "Approve", Closed: "Close", Completed: "Complete", Paid: "Mark as paid", Received: "Mark as received", Ordered: "Place order", Shipped: "Mark as shipped" };

/** Explicit steps for a workflow with an approval status, from the accepted approval proposals. Without any of them,
 *  nothing is added and the workflow keeps its plain transition style. */
export function approvalSteps(w: { states: string[]; transitions: "forward-one" | "any"; entity: string }, entities: SpecEntity[], on: { approver: boolean; returns: boolean; complete: boolean; lock: boolean }): { steps?: Step[]; lockedIn?: string[] } {
  const ai = w.states.findIndex((st) => /approv/i.test(st));
  if (ai < 1 || w.transitions !== "forward-one" || !(on.approver || on.returns || on.complete || on.lock)) return {};
  const doc = entities.find((e) => e.name === w.entity);
  const must = (doc?.fields ?? []).filter((f) => f.source?.cell && !f.calc && f.source.fill !== "signoff" && !/note|comment|remark|signature/i.test(f.label)).map((f) => f.name);
  const lines = entities.filter((e) => e.partOf?.entity === w.entity).map((e) => e.name);
  const steps: Step[] = w.states.slice(0, -1).map((from, i) => {
    const to = w.states[i + 1];
    return { from, to, label: VERB[to] ?? `Move to ${to}`, kind: "forward" as const, ...(on.approver && i + 1 === ai ? { may: "approve" } : {}), ...(on.complete && i === Math.max(0, ai - 2) ? { ...(must.length ? { requires: must } : {}), ...(lines.length ? { requiresLines: lines } : {}) } : {}) };
  });
  if (on.returns) for (let i = 1; i < ai; i++) steps.push({ from: w.states[i], to: w.states[0], label: "Return for correction", kind: "return", ...(on.approver ? { may: "approve" } : {}) });
  return { steps, ...(on.lock ? { lockedIn: w.states.slice(Math.max(1, ai - 1)) } : {}) };
}

/** The roles: owner, editor (fills in and submits), viewer, and an approver when a step needs one. */
export function rolesFor(workflows: ProcessSpec["workflows"]): ProcessSpec["roles"] {
  const approval = workflows.some((w) => w.steps?.some((s) => s.may === "approve"));
  return [
    { name: "owner", label: "Owner", may: ["read", "write", "settings", "override", "setAnyStatus", "import", ...(approval ? ["approve"] : [])] },
    ...(approval ? [{ name: "approver", label: "Approver", may: ["read", "write", "approve"] }] : []),
    { name: "editor", label: "Editor", may: ["read", "write"] },
    { name: "viewer", label: "Viewer", may: ["read"] },
  ];
}

export function applyChange(spec: ProcessSpec, c: ChangeOp) {
  applyOne(spec, c);
  if (spec.composition) finish(spec);
}

function applyOne(spec: ProcessSpec, c: ChangeOp) {
  spec.changeRequests.push(c);
  if (c.op === "addField") {
    const e = spec.entities.find((x) => x.name === c.entity);
    if (!e) throw new Error(`No entity ${c.entity}`);
    if (!NAME.test(c.field.name)) throw new Error("Field names are camelCase letters and digits");
    if (e.fields.some((f) => f.name === c.field.name)) throw new Error(`${c.entity} already has ${c.field.name}`);
    e.fields.push({ name: c.field.name, label: c.field.label, type: c.field.type, required: Boolean(c.field.required), ...(c.field.enum ? { enum: c.field.enum, enforceEnum: true } : {}), addedBy: "change-request" });
    spec.added.push(`${e.label}: new field ${c.field.label}`);
  } else if (c.op === "setParameter") {
    const p = spec.parameters.find((x) => x.name === c.name);
    if (!p) throw new Error(`No setting ${c.name}`);
    spec.changes.push(`Setting ${p.label}: ${String(p.value)} → ${String(c.value)}`);
    p.value = c.value;
  } else if (c.op === "addState") {
    const w = spec.workflows.find((x) => x.entity === c.entity);
    if (!w) throw new Error(`No workflow on ${c.entity}`);
    if (w.states.includes(c.state)) throw new Error(`${c.state} exists`);
    const at = c.after ? w.states.indexOf(c.after) + 1 : w.states.length;
    w.states.splice(at, 0, c.state);
    const f = spec.entities.find((e) => e.name === c.entity)?.fields.find((x) => x.name === w.field);
    if (f?.enum) f.enum = [...w.states];
    if (w.steps) {
      const on = { approver: w.steps.some((x) => x.may === "approve"), returns: w.steps.some((x) => x.kind === "return"), complete: w.steps.some((x) => x.requires?.length || x.requiresLines?.length), lock: Boolean(w.lockedIn?.length) };
      const again = approvalSteps(w, spec.entities, on);
      if (again.steps) w.steps = again.steps; else delete w.steps;
      if (again.lockedIn) w.lockedIn = again.lockedIn; else delete w.lockedIn;
    }
    spec.changes.push(`${c.entity} gains the status ${c.state}`);
  } else if (c.op === "renameApp") {
    spec.app.title = c.title;
  } else if (c.op === "addEntity") {
    const d = c.entity;
    if (!NAME.test(d.name)) throw new Error(`Entity names are camelCase letters and digits (${d.name})`);
    if (spec.entities.some((e) => e.name === d.name || e.collection === `${d.name}s`)) throw new Error(`There is already an entity ${d.name}`);
    if (!d.label?.trim()) throw new Error(`${d.name} needs a label`);
    if (!d.fields.length || d.fields.length > 40) throw new Error(`${d.label} needs between 1 and 40 fields`);
    const names = new Set<string>();
    for (const f of d.fields) { checkField(f, d.label); if (names.has(f.name)) throw new Error(`${d.label} has ${f.name} twice`); names.add(f.name); }
    const fields: SpecField[] = [];
    let partOf: SpecEntity["partOf"];
    if (d.partOf) {
      const doc = spec.entities.find((e) => e.name === d.partOf);
      if (!doc?.idField) throw new Error(`${d.partOf} is not an entity with an identifier to belong to`);
      const link = doc.name;
      if (names.has(link)) throw new Error(`${d.label} already has a field ${link}`);
      fields.push({ name: link, label: doc.label.replace(/s$/, ""), type: "string", required: true, reference: { entity: doc.name, field: doc.idField, enforce: true }, source: { sheet: "", column: "", header: doc.label, range: "", fill: "partOf" }, addedBy: "change-request" });
      partOf = { entity: doc.name, field: link };
    }
    for (const f of d.fields) fields.push({ name: f.name, label: f.label, type: f.type, required: Boolean(f.required), ...(f.enum ? { enum: [...f.enum], enforceEnum: true } : {}), addedBy: "change-request" });
    spec.entities.push({ name: d.name, collection: `${d.name}s`, label: d.label, uniqueId: false, fields, source: { sheet: "", range: "", headerRow: 0, firstDataRow: 1, lastDataRow: 0 }, ...(partOf ? { partOf } : {}) });
    spec.added.push(`${d.label}${partOf ? ` on each ${spec.entities.find((e) => e.name === partOf!.entity)!.label.toLowerCase()}` : ""}: ${d.fields.map((f) => f.label).join(", ")}`);
  } else if (c.op === "addTotal") {
    const doc = spec.entities.find((e) => e.name === c.entity);
    const lines = spec.entities.find((e) => e.name === c.of.entity);
    if (!doc || !lines) throw new Error(`No entity ${!doc ? c.entity : c.of.entity}`);
    if (lines.partOf?.entity !== doc.name) throw new Error(`${lines.label} are not part of ${doc.label}`);
    checkField({ ...c.field, type: "number" }, doc.label);
    if (doc.fields.some((f) => f.name === c.field.name)) throw new Error(`${doc.label} already has ${c.field.name}`);
    const of = c.of.field ? lines.fields.find((f) => f.name === c.of.field) : undefined;
    if (c.fn === "sum" && !(of && ["number", "integer", "currency", "percent"].includes(of.type))) throw new Error(`A sum needs a number field of ${lines.label}`);
    const where = [{ field: lines.partOf.field, entity: lines.name, test: { k: "field", field: doc.idField } }];
    if (c.where) {
      const wf = lines.fields.find((f) => f.name === c.where!.field);
      if (!wf) throw new Error(`${lines.label} has no field ${c.where.field}`);
      if (wf.enum && !wf.enum.includes(c.where.equals)) throw new Error(`${wf.label} is never ${c.where.equals}`);
      where.push({ field: wf.name, entity: lines.name, test: { k: "str", v: c.where.equals } as never });
    }
    const expr: SpecExpr = { k: "agg", fn: c.fn, entity: lines.name, ...(c.fn === "sum" ? { field: of!.name } : {}), where };
    doc.fields.push({ name: c.field.name, label: c.field.label, type: "number", required: false, calc: { expr, formula: "", explain: explain(expr, doc as never, spec.entities as never), volatile: false }, addedBy: "change-request" });
    spec.added.push(`${doc.label}: ${c.field.label} = ${explain(expr, doc as never, spec.entities as never)}`);
  } else if (c.op === "addWorkflow") {
    const e = spec.entities.find((x) => x.name === c.entity);
    if (!e) throw new Error(`No entity ${c.entity}`);
    if (spec.workflows.some((w) => w.entity === e.name)) throw new Error(`${e.label} already has a lifecycle`);
    if (c.states.length < 2 || c.states.length > 10 || new Set(c.states).size !== c.states.length) throw new Error("A lifecycle needs 2 to 10 different states");
    checkField({ ...c.field, type: "enum", enum: c.states }, e.label);
    if (e.fields.some((f) => f.name === c.field.name)) throw new Error(`${e.label} already has ${c.field.name}`);
    e.fields.push({ name: c.field.name, label: c.field.label, type: "enum", enum: [...c.states], enforceEnum: true, required: true, addedBy: "change-request" });
    spec.workflows.push({ entity: e.name, field: c.field.name, states: [...c.states], transitions: "forward-one", stamps: [] });
    spec.roles = rolesFor(spec.workflows);
    spec.added.push(`${e.label} moves through ${c.states.join(" → ")}`);
  }
}

function replaceNum(e: SpecExpr, n: number, param: string): SpecExpr {
  if (!e || typeof e !== "object") return e;
  if (e.k === "num" && e.v === n) return { k: "param", name: param };
  const out: SpecExpr = { ...e };
  for (const [k, v] of Object.entries(e)) {
    if (Array.isArray(v)) out[k] = v.map((x) => (x && typeof x === "object" ? replaceNum(x, n, param) : x));
    else if (v && typeof v === "object") out[k] = replaceNum(v as SpecExpr, n, param);
  }
  return out;
}

/** Whether a later spec differs from an approved one in a way that needs approval again (it always does if the digest differs). */
export function materialDiff(a: ProcessSpec, b: ProcessSpec): string[] {
  const out: string[] = [];
  const ja = (x: unknown) => canonicalJson(x);
  for (const k of ["entities", "parameters", "workflows", "reports", "roles", "migration", "assumptions", "unresolved", "proposals", "changeRequests"] as const) if (ja(a[k]) !== ja(b[k])) out.push(k);
  return out;
}

/**
 * The steps of a calculation in the owner's words, read off its trace. Where a step lies on a sheet the workbook hides,
 * it is named and its contents are left out: knowing that a result depends on it does not mean showing it.
 */
export function traceSteps(t: Trace): string[] {
  const hides = (x: { hidden?: true }) => (x.hidden ? ", a hidden sheet" : ""), value = (v: Scalar) => (v === null || v === "" ? "nothing" : typeof v === "object" ? v.err : typeof v === "string" ? `"${v}"` : String(typeof v === "number" ? Number(v.toPrecision(12)) : v));
  return [
    `In the spreadsheet: ${t.sheet}!${t.ref} =${t.formula}`,
    ...t.steps.map((s) => {
      switch (s.kind) {
        case "name": return `${s.name} is a name the spreadsheet defines${s.scope ? ` on ${s.scope}` : ""}: =${s.definition}`;
        case "cell": return s.hidden ? `${s.sheet}!${s.ref}${hides(s)}, is worked out as part of this` : `${s.sheet}!${s.ref} is worked out as part of this: =${s.formula} (the spreadsheet showed ${value(s.saved)})`;
        case "records": return `${s.field}: ${s.of ? `the ${s.label.toLowerCase()} of this ${s.of}` : `every record of ${s.label}`} (${s.sheet}!${s.range}${hides(s)})`;
        case "setting": return `${s.label} is a setting (${s.sheet}!${s.ref}${hides(s)})`;
        case "meaning": return s.text;
      }
    }),
  ];
}
