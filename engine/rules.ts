/**
 * Business rules shared by every generated application: field validation, status workflows (steps, who may take them,
 * what must be complete first, returning work for correction) and locking finished work. Pure functions over the
 * specification and a record, with no imports, so a generated application embeds this file unchanged in its backend
 * (which enforces the rules) and its screens (which offer only the actions the rules allow), and Spreadsheet
 * Intelligence's process walkthrough simulates the same code before anything is built.
 *
 * Permissions are the specification's role words ("write", "approve", "setAnyStatus"); the caller says which the
 * current person holds.
 */

export type Rec = Record<string, unknown>;
export type Can = (permission: string) => boolean;

export interface RuleField { name: string; label: string; type: string; required?: boolean; enum?: string[]; enforceEnum?: boolean; calc?: unknown }
export interface RuleEntity { name: string; label: string; idField?: string; fields: RuleField[]; partOf?: { entity: string; field: string } }

/** One way a status may change. `may` names the permission it needs beyond "write"; `requires` lists fields that must be
 *  filled first; `requiresLines` lists line types of which at least one must exist. */
export interface Step { from: string; to: string; label: string; kind: "forward" | "return"; may?: string; requires?: string[]; requiresLines?: string[] }
export interface RuleWorkflow {
  entity: string;
  field: string;
  states: string[];
  transitions: "forward-one" | "any";
  stamps: { field: string; state: string }[];
  /** Explicit steps. Absent: one step forward at a time ("forward-one") or any change ("any"). */
  steps?: Step[];
  /** Statuses in which the record (and its lines) cannot be edited; it must be returned first. */
  lockedIn?: string[];
}

const NUMERIC = new Set(["number", "integer", "currency", "percent"]);
export const blank = (v: unknown) => v === undefined || v === null || v === "";

/** The steps a workflow allows, explicit or implied by its transition style. */
export function stepsOf(wf: RuleWorkflow): Step[] {
  if (wf.steps) return wf.steps;
  if (wf.transitions === "forward-one") return wf.states.slice(0, -1).map((s, i) => ({ from: s, to: wf.states[i + 1], label: `Move to ${wf.states[i + 1]}`, kind: "forward" as const }));
  return wf.states.flatMap((a) => wf.states.filter((b) => b !== a).map((b) => ({ from: a, to: b, label: `Move to ${b}`, kind: (wf.states.indexOf(b) > wf.states.indexOf(a) ? "forward" : "return") as Step["kind"] })));
}

/** What must be done before a step can be taken: the labels of blank required fields and empty line types. */
export function missingFor(step: Step, entity: RuleEntity, rec: Rec, lineCounts: Record<string, number> = {}, lineLabels: Record<string, string> = {}): string[] {
  const out: string[] = [];
  for (const f of step.requires ?? []) if (blank(rec[f])) out.push(entity.fields.find((x) => x.name === f)?.label ?? f);
  for (const l of step.requiresLines ?? []) if (!(lineCounts[l] > 0)) out.push(`at least one ${lineLabels[l] ?? l}`);
  return out;
}

export interface Action { step: Step; allowed: boolean; why?: string }
/** The status changes offered from a record's current status, each allowed or not, and why not. Owners holding
 *  "setAnyStatus" may still set any status directly; that is a correction, not a step, and is not listed here. */
export function actions(wf: RuleWorkflow, entity: RuleEntity, rec: Rec, can: Can, lineCounts: Record<string, number> = {}, lineLabels: Record<string, string> = {}): Action[] {
  const cur = String(rec[wf.field] ?? wf.states[0]);
  return stepsOf(wf).filter((s) => s.from === cur).map((step) => {
    if (!can("write")) return { step, allowed: false, why: "You can only view records." };
    if (step.may && !can(step.may)) return { step, allowed: false, why: `Only someone who may ${step.may} can do this.` };
    const missing = missingFor(step, entity, rec, lineCounts, lineLabels);
    if (missing.length) return { step, allowed: false, why: `First fill in ${missing.join(", ")}.` };
    return { step, allowed: true };
  });
}

/** Whether a status change is allowed; on success, the date fields to stamp. */
export function checkTransition(wf: RuleWorkflow, entity: RuleEntity, rec: Rec, to: string, can: Can, lineCounts: Record<string, number> = {}, lineLabels: Record<string, string> = {}, today = ""): { ok: true; set: Rec; step?: Step } | { ok: false; message: string } {
  if (!wf.states.includes(to)) return { ok: false, message: `${to} is not a status` };
  const cur = String(rec[wf.field] ?? "");
  const stampsFor = (): Rec => { const set: Rec = { [wf.field]: to }; for (const s of wf.stamps) if (s.state === to && blank(rec[s.field])) set[s.field] = today; return set; };
  const offered = actions(wf, entity, { ...rec, [wf.field]: cur || wf.states[0] }, can, lineCounts, lineLabels).find((a) => a.step.to === to);
  if (offered?.allowed) return { ok: true, set: stampsFor(), step: offered.step };
  if (can("setAnyStatus")) return { ok: true, set: stampsFor() };
  if (offered) return { ok: false, message: offered.why ?? "Not allowed" };
  const next = stepsOf(wf).filter((s) => s.from === (cur || wf.states[0])).map((s) => s.to);
  return { ok: false, message: next.length ? `From ${cur || wf.states[0]} the next status is ${next.join(" or ")}` : `${cur} is the last status` };
}

/** Why a record cannot be edited now (its status is locked), or null when it can. */
export function lockedReason(wf: RuleWorkflow | undefined, rec: Rec | null | undefined): string | null {
  if (!wf || !rec || !wf.lockedIn?.length) return null;
  const st = String(rec[wf.field] ?? "");
  if (!wf.lockedIn.includes(st)) return null;
  const back = stepsOf(wf).find((s) => s.from === st && s.kind === "return");
  return `It is ${st}, so it can no longer be changed${back ? ` unless it is returned (${back.label})` : ""}.`;
}

/** Field-level checks for a create or update: required, number, whole number, date, listed values. Returns the first
 *  problem in words, or null. `changed` holds only the fields being written; `merged` the record as it would be. */
export function fieldProblem(entity: RuleEntity, merged: Rec, changed: Rec): string | null {
  for (const f of entity.fields) {
    if (f.calc) { if (f.name in changed) return `${f.label} is calculated; it cannot be set`; continue; }
    const v = merged[f.name];
    if (blank(v)) { if (f.required) return `${f.label} is required`; continue; }
    if (!(f.name in changed)) continue;
    if (NUMERIC.has(f.type) && typeof v !== "number") return `${f.label} must be a number`;
    if (f.type === "integer" && !Number.isInteger(v)) return `${f.label} must be a whole number`;
    if (f.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return `${f.label} must be a date (YYYY-MM-DD)`;
    if (f.enum && f.enforceEnum && !f.enum.includes(v as string)) return `${f.label} must be one of ${f.enum.join(", ")}`;
  }
  return null;
}

/** Records as CSV with a header of field labels, calculated values included; errors and blanks are empty cells. */
export function toCsv(entity: { fields: { name: string; label: string }[] }, rows: Rec[]): string {
  const cell = (v: unknown) => {
    let t = v === null || v === undefined || (typeof v === "object" && "err" in (v as object)) ? "" : String(v);
    // Text that a spreadsheet would run as a formula when the file is opened is written as text.
    if (typeof v === "string" && /^[=+\-@]/.test(t)) t = `'${t}`;
    return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  return [entity.fields.map((f) => cell(f.label)).join(","), ...rows.map((r) => entity.fields.map((f) => cell(r[f.name])).join(","))].join("\n") + "\n";
}
