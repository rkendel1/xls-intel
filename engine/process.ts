/**
 * The business process behind a specification, and the invariants it must keep. Both are derived deterministically
 * from the specification (never from a conversation), so they are versioned with it and change only when it does.
 *
 * Every statement says how it is known: OBSERVED (in the workbook), INFERRED (from the workbook's structure),
 * PROPOSED (an improvement or change the customer accepted), or UNKNOWN (the workbook does not say; nothing is made up:
 * people are named only by the workbook's own words, such as the label of a signature line, or by role).
 */
import type { ProcessSpec, SpecEntity } from "./spec.ts";
import { canonicalJson, sha256 } from "./sha256.ts";
import { stepsOf } from "./rules.ts";

export type Known = "OBSERVED" | "INFERRED" | "PROPOSED" | "UNKNOWN";
export interface Item { text: string; known: Known; basis: string }
export interface ProcessStep { order: number; actor: string; role: string; action: string; screen: string; known: Known; basis: string }
export interface Process {
  name: string;
  entity: string;
  kind: "document" | "records" | "reference";
  actors: { role: string; label: string; does: string; known: Known; basis: string }[];
  trigger: Item;
  needs: Item[];
  enters: Item[];
  calculates: Item[];
  decisions: Item[];
  steps: ProcessStep[];
  completion: Item;
  exceptions: Item[];
  outputs: Item[];
}
export interface ProcessModel { processes: Process[] }
export interface Invariant { id: string; text: string; holds: boolean }

const one = (e: SpecEntity) => e.label.replace(/ies$/, "y").replace(/s$/, "").toLowerCase();

export function deriveProcess(spec: ProcessSpec): ProcessModel {
  const processes: Process[] = [];
  const referenced = new Set(spec.entities.flatMap((e) => e.fields.filter((f) => f.reference && f.source?.fill !== "partOf").map((f) => f.reference!.entity)));
  for (const e of spec.entities) {
    if (e.partOf) continue;
    const wf = spec.workflows.find((w) => w.entity === e.name);
    const lines = spec.entities.filter((l) => l.partOf?.entity === e.name);
    const kind: Process["kind"] = e.form || wf ? "document" : referenced.has(e.name) && !e.fields.some((f) => f.reference) ? "reference" : "records";
    const fromSheet = Boolean(e.source.sheet);
    const src = fromSheet ? `${e.source.sheet}!${e.source.range}` : "an approved change request";
    const doc = one(e);
    const submitter = wf?.actors?.submit, approver = wf?.actors?.approve;
    const actors: Process["actors"] = [];
    if (kind === "reference") actors.push({ role: "owner", label: "Owner", does: `keeps the ${e.label.toLowerCase()} list up to date`, known: "PROPOSED", basis: "the workbook does not say who maintains it; owners do by default" });
    else actors.push({ role: "editor", label: submitter ?? "Editor", does: `fills in ${e.form ? `the ${doc}` : `${e.label.toLowerCase()}`}${wf ? ` and moves it to ${wf.states[1] ?? "its next status"}` : ""}`, known: submitter ? "OBSERVED" : "PROPOSED", basis: submitter ? `the form's line "${submitter}…"` : "the workbook names nobody; the Editor role is the default" });
    const approveStep = wf ? stepsOf(wf).find((s) => s.may === "approve") : undefined;
    if (approveStep) actors.push({ role: "approver", label: approver ?? "Approver", does: `approves or returns ${e.label.toLowerCase()} that are ${approveStep.from}`, known: approver ? "OBSERVED" : "PROPOSED", basis: approver ? `the form's approval line ("${approver}…"), with the accepted approval proposal` : "the accepted approval proposal" });
    else if (wf && wf.states.some((s) => /approv/i.test(s))) actors.push({ role: "editor", label: approver ?? "Anyone who can edit", does: `sets ${wf.states.find((s) => /approv/i.test(s))}`, known: approver ? "OBSERVED" : "UNKNOWN", basis: "no approval role was accepted, so anyone who can edit may approve, as in the workbook" });
    actors.push({ role: "owner", label: "Owner", does: "changes settings, corrects statuses, overrides calculated values with a reason", known: "PROPOSED", basis: "the generated application's owner role" });

    const copies = e.copies?.length ?? 0;
    const trigger: Item = e.form
      ? (copies > 1 ? { text: `A new ${doc} is started for each period or case: the workbook holds ${copies} of them (${e.copies!.map((c) => c.reference).join(", ")}).`, known: "OBSERVED", basis: "repeated copies of the same form" } : { text: `A ${doc} is started when the work it records begins; the workbook holds one, so how often is not shown.`, known: "INFERRED", basis: "a form filled in once" })
      : kind === "reference" ? { text: `A ${doc} is added when the business starts dealing with a new one.`, known: "INFERRED", basis: "a list other records refer to" }
      : { text: `What starts a new ${doc} is not shown in the workbook.`, known: "UNKNOWN", basis: "a list of records" };
    const needs: Item[] = [
      ...e.fields.filter((f) => f.reference && f.source?.fill !== "partOf").map((f) => ({ text: `the ${f.reference!.entity} list, to choose ${f.label}`, known: "OBSERVED" as Known, basis: `values of ${f.label} match it` })),
      ...lines.flatMap((l) => l.fields.filter((f) => f.reference && f.source?.fill !== "partOf").map((f) => ({ text: `the ${f.reference!.entity} list, for each ${one(l)}'s ${f.label}`, known: "OBSERVED" as Known, basis: `values of ${f.label} match it` }))),
      ...spec.parameters.filter((p) => JSON.stringify(e.fields.map((f) => f.calc?.expr ?? null)).includes(`"name":"${p.name}"`)).map((p) => ({ text: `the setting ${p.label}`, known: "OBSERVED" as Known, basis: "a formula reads it" })),
    ];
    const inputOf = (x: SpecEntity) => x.fields.filter((f) => !f.calc && f.source?.fill !== "partOf" && f.source?.fill !== "signoff" && !(wf && f.name === wf.field) && !wf?.stamps.some((s) => s.field === f.name));
    const enters: Item[] = [
      ...inputOf(e).map((f) => ({ text: `${f.label}${f.required ? " (required)" : ""}`, known: (f.addedBy ? "PROPOSED" : "OBSERVED") as Known, basis: f.addedBy ? "added by an approved change request" : `${f.source?.sheet ?? ""}${f.source?.cell ? `!${f.source.cell}` : ` column ${f.source?.header ?? ""}`}` })),
      ...lines.map((l) => ({ text: `${l.label}: ${inputOf(l).map((f) => f.label).join(", ")}`, known: (l.source.sheet ? "OBSERVED" : "PROPOSED") as Known, basis: l.source.sheet ? `${l.source.sheet}!${l.source.range}` : "added by an approved change request" })),
    ];
    const calculates: Item[] = [e, ...lines].flatMap((x) => x.fields.filter((f) => f.calc).map((f) => ({ text: `${x === e ? "" : `${x.label}: `}${f.label} = ${f.calc!.explain}`, known: (f.addedBy ? "PROPOSED" : "OBSERVED") as Known, basis: f.addedBy ? "added by an approved change request" : f.calc!.formula ? `=${f.calc!.formula}` : "the workbook's formula" })));
    const decisions: Item[] = wf ? stepsOf(wf).filter((s) => s.may === "approve" || s.kind === "return").map((s) => ({ text: `${s.label}: ${s.from} → ${s.to}`, known: "PROPOSED" as Known, basis: s.kind === "return" ? "the accepted return-for-correction proposal" : "the accepted approval proposal" })) : [];
    if (wf && !decisions.length && wf.states.some((s) => /approv/i.test(s))) decisions.push({ text: `Whether to approve: setting ${wf.states.find((s) => /approv/i.test(s))}`, known: "INFERRED", basis: "the approval status" });

    const steps: ProcessStep[] = [];
    const add = (actor: string, role: string, action: string, screen: string, known: Known, basis: string) => steps.push({ order: steps.length + 1, actor, role, action, screen, known, basis });
    const sub = actors[0];
    add(sub.label, sub.role, e.form ? `starts a new ${doc}` : `adds a ${doc}`, `New ${doc}`, trigger.known === "UNKNOWN" ? "INFERRED" : trigger.known, "creating a record");
    if (enters.length) add(sub.label, sub.role, `enters ${inputOf(e).map((f) => f.label).join(", ") || "its details"}`, `${doc} form`, "OBSERVED", src);
    for (const l of lines) add(sub.label, sub.role, `adds ${l.label.toLowerCase()}`, `${doc} detail → add ${one(l)}`, l.source.sheet ? "OBSERVED" : "PROPOSED", l.source.sheet ? `${l.source.sheet}!${l.source.range}` : "an approved change request");
    if (calculates.length) add("The application", "system", `works out ${[e, ...lines].flatMap((x) => x.fields.filter((f) => f.calc).map((f) => f.label)).slice(0, 6).join(", ")}`, `${doc} detail`, "OBSERVED", "the workbook's formulas");
    if (wf) for (const s of stepsOf(wf).filter((x) => x.kind === "forward")) {
      const byApprover = s.may === "approve";
      const a = byApprover ? actors.find((x) => x.role === "approver")! : sub;
      add(a.label, a.role, `${s.label.toLowerCase()}s (${s.from} → ${s.to})${s.requires?.length || s.requiresLines?.length ? " once it is complete" : ""}`, `${doc} detail`, wf.steps ? "PROPOSED" : wf.transitions === "forward-one" ? "PROPOSED" : "INFERRED", wf.steps ? "accepted workflow proposals" : "the lifecycle");
      if (byApprover && stepsOf(wf).some((x) => x.kind === "return")) add(a.label, a.role, `returns it for correction instead, when something is wrong (${s.from} → ${wf.states[0]})`, `${doc} detail`, "PROPOSED", "the accepted return-for-correction proposal");
    }
    if (spec.reports.length) add(actors.find((x) => x.role === "owner")!.label, "owner", `reads ${spec.reports.map((r) => r.label).join(", ")}`, "Reports", "OBSERVED", "the workbook's summary sheets");

    const completion: Item = wf ? { text: `${cap(doc)} is done when it reaches ${wf.states[wf.states.length - 1]}.`, known: wf.steps || wf.transitions === "forward-one" ? "INFERRED" : "INFERRED", basis: "the last status" } : { text: `A ${doc} is complete once saved; the workbook shows no further step.`, known: "INFERRED", basis: "no status" };
    const exceptions: Item[] = [
      ...e.fields.filter((f) => f.overridable).map((f) => ({ text: `${f.label} is sometimes set by hand instead of by its formula (recorded with a reason)`, known: "OBSERVED" as Known, basis: "typed values in a calculated column" })),
      ...(wf && stepsOf(wf).some((s) => s.kind === "return") ? [{ text: `A ${doc} with a mistake is returned for correction`, known: "PROPOSED" as Known, basis: "accepted proposal" }] : []),
      ...spec.unresolved.filter((u) => u.impact !== "minor").map((u) => ({ text: u.question, known: "UNKNOWN" as Known, basis: "an open question" })),
    ];
    const outputs: Item[] = [
      ...e.fields.filter((f) => f.calc && f.calc.expr.k === "agg").map((f) => ({ text: `${f.label} per ${doc}`, known: (f.addedBy ? "PROPOSED" : "OBSERVED") as Known, basis: f.addedBy ? "approved change request" : "a total in the workbook" })),
      ...spec.reports.map((r) => ({ text: r.label, known: "OBSERVED" as Known, basis: "a summary sheet" })),
      { text: `${e.label} exported as CSV`, known: "PROPOSED", basis: "every list can be exported" },
    ];
    processes.push({ name: kind === "reference" ? `Keep ${e.label.toLowerCase()}` : e.form || wf ? `${cap(doc)} process` : `Record ${e.label.toLowerCase()}`, entity: e.name, kind, actors, trigger, needs, enters, calculates, decisions, steps, completion, exceptions, outputs });
  }
  return { processes };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const h = (x: unknown) => sha256(canonicalJson(x)).slice(0, 12);

/** Settings are compared by value: reading the setting that holds 0.08 is the same rule as a typed 0.08. */
function byValue(expr: unknown, params: Record<string, unknown>): unknown {
  if (Array.isArray(expr)) return expr.map((x) => byValue(x, params));
  if (!expr || typeof expr !== "object") return expr;
  const e = expr as Record<string, unknown>;
  if (e.k === "param" && typeof e.name === "string" && typeof params[e.name] === "number") return { k: "num", v: params[e.name] };
  return Object.fromEntries(Object.entries(e).map(([k, v]) => [k, byValue(v, params)]));
}

/**
 * What the business relies on, as checkable statements: every calculation and report gives the same result by the
 * same rule; every field the workbook had is kept; each kind of record stays its own; relationships stay; each
 * lifecycle keeps its statuses in order and every status stays reachable. Ids carry the content, so a changed rule
 * is a missing invariant.
 */
export function invariantsOf(spec: ProcessSpec): Invariant[] {
  const params = Object.fromEntries(spec.parameters.map((p) => [p.name, p.value]));
  const out: Invariant[] = [];
  for (const e of spec.entities) {
    out.push({ id: `entity:${e.name}`, text: `${e.label} stay a kind of record of their own${e.partOf ? `, each belonging to one ${e.partOf.entity}` : ""}`, holds: true });
    for (const f of e.fields) {
      if (f.calc) out.push({ id: `calc:${e.name}.${f.name}:${h(byValue(f.calc.expr, params))}`, text: `${e.label} ${f.label} = ${f.calc.explain}`, holds: true });
      else if (f.source?.sheet) out.push({ id: `field:${e.name}.${f.name}`, text: `${e.label} keep ${f.label}`, holds: true });
      if (f.reference) out.push({ id: `ref:${e.name}.${f.name}->${f.reference.entity}`, text: `${e.label} ${f.label} refers to ${f.reference.entity}`, holds: true });
    }
  }
  for (const r of spec.reports) out.push({ id: `report:${r.name}:${h(byValue(r.rows.map((x) => x.metrics.map((m) => m.expr)).concat([r.outputs.map((o) => o.expr)]), params))}`, text: `${r.label} gives the same figures by the same formulas`, holds: true });
  for (const w of spec.workflows) {
    out.push({ id: `lifecycle:${w.entity}:${w.states.join(">")}`, text: `${w.entity} moves through ${w.states.join(" → ")}`, holds: true });
    const steps = stepsOf(w);
    const reach = new Set([w.states[0]]);
    for (let changed = true; changed;) { changed = false; for (const s of steps) if (reach.has(s.from) && !reach.has(s.to)) { reach.add(s.to); changed = true; } }
    for (const st of w.states) out.push({ id: `reachable:${w.entity}:${st}`, text: `A ${w.entity} can reach ${st}`, holds: reach.has(st) });
  }
  return out;
}
