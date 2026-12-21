/**
 * The business-process specification: the contract application generation works from. It is built only from the
 * reconstruction, the customer's decisions on proposals, their answers, and explicit change requests; nothing is
 * invented. It is versioned by content: `digest` is the SHA-256 of its canonical JSON.
 */
import type { EntityModel, FieldModel, Reconstruction, SpecExpr, Unknown } from "./model.ts";
import { explain } from "./reconstruct.ts";
import { canonicalJson, sha256 } from "./sha256.ts";
import type { Scalar } from "./calc.ts";

export interface SpecField {
  name: string;
  label: string;
  type: FieldModel["type"];
  enum?: string[];
  enforceEnum?: boolean;
  required: boolean;
  identifier?: boolean;
  reference?: { entity: string; field: string; enforce: boolean };
  calc?: { expr: SpecExpr; formula: string; explain: string; volatile: boolean };
  overridable?: boolean;
  source?: FieldModel["source"];
  addedBy?: string;
}
export interface SpecEntity { name: string; collection: string; label: string; idField?: string; uniqueId: boolean; fields: SpecField[]; source: EntityModel["source"]; form?: true; partOf?: EntityModel["partOf"] }
export interface ProcessSpec {
  format: "si.process-spec/1";
  app: { name: string; title: string; purpose: string };
  source: { workbook: string; sha256: string };
  entities: SpecEntity[];
  parameters: { name: string; label: string; value: Scalar; source?: { sheet: string; ref: string } }[];
  workflows: { entity: string; field: string; states: string[]; transitions: "forward-one" | "any"; stamps: { field: string; state: string }[] }[];
  reports: { name: string; label: string; rows: { label: string; metrics: { name: string; label: string; expr: SpecExpr }[] }[]; outputs: { label: string; expr: SpecExpr }[] }[];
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
}

export type ChangeOp =
  | { op: "addField"; entity: string; field: { name: string; label: string; type: SpecField["type"]; enum?: string[]; required?: boolean } }
  | { op: "setParameter"; name: string; value: Scalar }
  | { op: "addState"; entity: string; state: string; after?: string }
  | { op: "renameApp"; title: string };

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
    name: e.name, collection: e.collection, label: e.label, ...(e.idField ? { idField: e.idField } : {}), uniqueId: Boolean(e.idField) && isOn(`unique:${e.name}`), source: e.source, ...(e.form ? { form: true as const } : {}), ...(e.partOf ? { partOf: { ...e.partOf } } : {}),
    fields: e.fields.map((f) => {
      const overrideKey = `override:${e.name}.${f.name}`;
      let expr = f.calc?.expr;
      if (expr) for (const p of proposals) {
        const m = /^parameterize:([^.]+)\.([^:]+):(.+)$/.exec(p.key);
        if (p.accepted && m && m[1] === e.name && m[2] === f.name) {
          const param = rec.model.parameters.find((x) => x.value === Number(m[3]));
          if (param) expr = replaceNum(expr, Number(m[3]), param.name);
        }
      }
      const sf: SpecField = {
        name: f.name, label: f.label, type: f.type, required: f.required && !f.calc, source: f.source,
        ...(f.enum ? { enum: f.enum, enforceEnum: isOn(`enum:${e.name}.${f.name}`) } : {}),
        ...(f.identifier ? { identifier: true } : {}),
        ...(f.reference ? { reference: { ...f.reference, enforce: isOn(`ref:${e.name}.${f.name}`) } } : {}),
        ...(f.calc && expr ? { calc: { expr, formula: f.calc.formula, explain: explain(expr, e, rec.model.entities), volatile: f.calc.volatile } } : {}),
        ...(f.overrides?.length && isOn(overrideKey) ? { overridable: true } : {}),
      };
      return sf;
    }),
  }));

  const workflows = rec.model.workflows.map((w) => ({ entity: w.entity, field: w.field, states: [...w.states], transitions: (isOn(`workflow:${w.entity}`) ? "forward-one" : "any") as "forward-one" | "any", stamps: isOn(`workflow:${w.entity}`) ? w.stamps.filter((s) => s.consistent).map((s) => ({ field: s.field, state: s.state })) : [] }));
  const parameters = rec.model.parameters.map((p) => ({ name: p.name, label: p.label, value: p.value, source: { sheet: p.source.sheet, ref: p.source.ref } }));
  const reports = rec.model.reports.map((r) => ({ name: r.name, label: r.label, rows: r.rows.map((row) => ({ label: row.label, metrics: row.metrics.map((m) => ({ name: m.name, label: m.label, expr: m.expr })) })), outputs: r.outputs.map((o) => ({ label: o.label, expr: o.expr })) }));

  const assumptions: ProcessSpec["assumptions"] = [];
  const unresolved: ProcessSpec["unresolved"] = [];
  const decisions: ProcessSpec["migration"]["decisions"] = [];
  for (const u of rec.unknowns) {
    const a = answer(u);
    if (a && (a.choice || a.text)) {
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
  }

  const spec: ProcessSpec = {
    format: "si.process-spec/1",
    app: { name: slug(title), title, purpose: rec.model.purpose },
    source: { workbook: rec.inventory.name, sha256: rec.inventory.sha256 },
    entities, parameters, workflows, reports,
    roles: [
      { name: "owner", label: "Owner", may: ["read", "write", "settings", "override", "setAnyStatus", "import"] },
      { name: "editor", label: "Editor", may: ["read", "write"] },
      { name: "viewer", label: "Viewer", may: ["read"] },
    ],
    rules: rec.findings.filter((f) => (f.category === "rule" || f.category === "workflow" || f.category === "relationship") && f.classification !== "PROPOSED").map((f) => ({ text: `${f.title}: ${f.statement}`, kind: f.category, findings: [f.id] })),
    preserved: [
      ...entities.flatMap((e) => e.fields.filter((f) => f.calc).map((f) => `${e.label} ${f.label} = ${f.calc!.explain}`)),
      ...reports.map((r) => `${r.label}: the same figures, from the same formulas`),
      "Every record in the workbook, with its values",
    ],
    changes: proposals.filter((p) => p.accepted).map((p) => p.title),
    added: ["Accounts, roles and per-record history", "Live updates for everyone using the application", "Settings changed in one place, with history"],
    migration: { entities: entities.map((e) => ({ entity: e.name, sheet: e.source.sheet, range: e.source.range, rows: rec.model.entities.find((x) => x.name === e.name)!.rowCount })), decisions },
    assumptions, unresolved, proposals, changeRequests: [],
    ...(d.lineage ? { lineage: d.lineage } : {}),
  };
  for (const c of d.changes ?? []) applyChange(spec, c);
  const blocking = unresolved.filter((u) => u.impact === "critical").map((u) => u.question);
  return { spec, digest: specDigest(spec), blocking };
}

export const specDigest = (spec: ProcessSpec) => sha256(canonicalJson(spec));

export function applyChange(spec: ProcessSpec, c: ChangeOp) {
  spec.changeRequests.push(c);
  if (c.op === "addField") {
    const e = spec.entities.find((x) => x.name === c.entity);
    if (!e) throw new Error(`No entity ${c.entity}`);
    if (!/^[a-z][A-Za-z0-9]{0,40}$/.test(c.field.name)) throw new Error("Field names are camelCase letters and digits");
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
    spec.changes.push(`${c.entity} gains the status ${c.state}`);
  } else if (c.op === "renameApp") {
    spec.app.title = c.title;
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
