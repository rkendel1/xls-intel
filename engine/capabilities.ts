/**
 * The business capability library: the standard building blocks every generated application is assembled from, and
 * their contracts. A capability is a business operation (a parent total, a required field, an approval step), not a
 * widget. Each one is implemented once, in code every generated application embeds unchanged (engine/runtime.ts,
 * engine/rules.ts, factory/templates/main.tsx) or in the generator's fixed function set, and configured per
 * application by the specification.
 *
 * `compose(spec)` reads a specification and names the capabilities it uses, with each one's configuration and the
 * specification path it comes from. The composition is stored in the specification (so it is approved with it) and
 * the generator refuses a specification whose stored composition differs from what its content implies: the
 * composition describes the specification, it never overrides it.
 *
 * This is a catalogue of what exists, with its status. Capabilities marked "planned" are not implemented; they are
 * listed so that a workbook needing one can say so instead of approximating it.
 */
import type { ProcessSpec, SpecEntity } from "./spec.ts";
import type { SpecExpr } from "./model.ts";
import { stepsOf } from "./rules.ts";

export type Family = "calculation" | "data" | "rule" | "workflow" | "operational";
export interface Contract {
  id: string;
  family: Family;
  name: string;
  purpose: string;
  inputs: string;
  outputs: string;
  data: string;
  config: string;
  behaviour: string;
  errors: string;
  permissions: string;
  audit: string;
  ui: string;
  /** Where the one implementation lives. */
  implementation: string[];
  /** Tests that exercise the contract directly (tests/capabilities.test.ts) and through built applications. */
  tests: string[];
  status: "implemented" | "planned";
}

const CT = "tests/capabilities.test.ts";
export const CATALOG: Contract[] = [
  // ---- Calculations and aggregation ---------------------------------------------------------------------------------
  { id: "parent-total", family: "calculation", name: "Total over a document's own lines", purpose: "A document's figure that adds up (or counts, averages, takes the largest or smallest of) its own lines: a timesheet's hours, an invoice's subtotal, a purchase order's ordered quantity.", inputs: "The document; its lines (records whose link field names it).", outputs: "One number on the document, recomputed whenever a line changes.", data: "A line entity with `partOf` naming the document and a link field holding the document's identifier.", config: "`{ lines, fn: sum|count|average|min|max, field }`", behaviour: "Only lines whose link equals this document's identifier are included. Blank and text values are ignored by sum/average/min/max, as in a spreadsheet. No lines: sum and count are 0, average is #DIV/0!.", errors: "A missing line field gives #REF!; a circular reference gives #CIRCULAR!; neither stops other fields.", permissions: "Read with the document (data.read). Never written directly: a write naming it is refused.", audit: "Not stored, so not audited itself; every line change that moves it is.", ui: "Shown under \"Worked out for you\" with \"How is this worked out?\" in words.", implementation: ["engine/runtime.ts Computer agg", "engine/spec.ts addTotal", "engine/reconstruct.ts form totals"], tests: [`${CT}: parent-total`, "generated behavior.test.ts: calculations match the workbook"], status: "implemented" },
  { id: "conditional-total", family: "calculation", name: "Total over the lines that meet a condition", purpose: "A document's total over only some of its lines: approved mileage, billable hours, open items.", inputs: "The document, its lines, the condition.", outputs: "One number on the document.", data: "As parent-total, plus the field the condition tests.", config: "`{ lines, fn, field, where: [{ field, equals }] }`", behaviour: "As parent-total; a line counts only when every condition holds (criteria as in SUMIFS: =, <>, <, >, wildcards).", errors: "As parent-total.", permissions: "As parent-total.", audit: "As parent-total.", ui: "As parent-total; the explanation names the condition.", implementation: ["engine/runtime.ts Computer agg (where)", "engine/spec.ts addTotal where"], tests: [`${CT}: conditional-total`], status: "implemented" },
  { id: "group-aggregate", family: "calculation", name: "Sum, count or average by group", purpose: "A figure over every record that matches a value: sales by region, hours by project (SUMIF/COUNTIFS/AVERAGEIFS).", inputs: "A table and one or more criteria.", outputs: "A number per record or per report row.", data: "The table being summarised.", config: "`{ entity, fn, field, where }`", behaviour: "SUMIFS semantics, over current records.", errors: "Unsupported criteria are not translated: the formula stays an input and is asked about.", permissions: "data.read.", audit: "Computed, not stored.", ui: "A calculated column, or a report row.", implementation: ["engine/runtime.ts Computer agg", "engine/reconstruct.ts SUMIF/COUNTIF/SUMIFS translation"], tests: [`${CT}: group-aggregate`, "corpus evaluation"], status: "implemented" },
  { id: "lookup", family: "data", name: "Look up a value from another table", purpose: "Bring a value across by key: a product's price, a customer's terms (VLOOKUP, XLOOKUP, INDEX/MATCH, exact match).", inputs: "A key on this record; the other table.", outputs: "The matching record's value, or #N/A.", data: "A key column that identifies the other table's records.", config: "`{ entity, keyField, field }`", behaviour: "Exact match on the current value of the key; the first match wins, as in VLOOKUP.", errors: "No match gives #N/A (IFNA/IFERROR handled when the workbook used them). Approximate lookups are not translated.", permissions: "data.read.", audit: "Computed, not stored.", ui: "A calculated field; the explanation names the table.", implementation: ["engine/runtime.ts Computer lookup"], tests: [`${CT}: lookup`, "shape matrix cross-sheet-lookup"], status: "implemented" },
  { id: "derived-field", family: "calculation", name: "Calculated field", purpose: "A value worked out from the record's own fields and settings with the workbook's formula: line total = quantity × price, tax = subtotal × rate.", inputs: "Fields of the record, settings, other calculated values.", outputs: "One value.", data: "The fields the formula reads.", config: "`{ expr }` (the translated formula) and the original formula text.", behaviour: "The same formula engine Spreadsheet Intelligence verified the workbook with; errors propagate as in a spreadsheet.", errors: "#DIV/0!, #VALUE!, #N/A as in the workbook.", permissions: "data.read; written only through recorded-override.", audit: "Computed, not stored.", ui: "\"Worked out for you\", with the formula in words.", implementation: ["engine/calc.ts", "engine/runtime.ts"], tests: [`${CT}: derived-field`, "generated behavior.test.ts"], status: "implemented" },
  { id: "running-total", family: "calculation", name: "Running total / balance", purpose: "A balance carried from one record to the next (a ledger's running balance).", inputs: "An ordered list.", outputs: "A balance per record.", data: "An ordering field.", config: "`{ entity, orderBy, field }`", behaviour: "Not implemented: a running balance in a workbook (=F2+D3-E3) is kept as an input and asked about.", errors: "—", permissions: "—", audit: "—", ui: "—", implementation: [], tests: [], status: "planned" },
  // ---- Data operations ---------------------------------------------------------------------------------------------
  { id: "search-filter-sort", family: "data", name: "Search, filter and sort a list", purpose: "Find records: by text, by status, by what needs attention.", inputs: "The list and what the person types or picks.", outputs: "The matching records.", data: "Any entity.", config: "None: derived from the fields (status chips from the workflow, attention items from flags).", behaviour: "Search matches every shown field; status chips count each status.", errors: "None.", permissions: "data.read.", audit: "Not audited (reads).", ui: "List screen: search box and status chips (no column sort yet).", implementation: ["factory/templates/main.tsx ListScreen"], tests: ["scripts/journeys.mjs"], status: "implemented" },
  { id: "export", family: "data", name: "Export to CSV", purpose: "Take the records out: to a spreadsheet, an accountant, a payroll system.", inputs: "The list as filtered.", outputs: "A CSV file with every field, calculated ones included.", data: "Any entity.", config: "None.", behaviour: "Exports what the person can see, as shown (calculated values included).", errors: "None.", permissions: "data.read.", audit: "Not audited (a read).", ui: "\"Export CSV\" on each list.", implementation: ["factory/templates/main.tsx toCsv"], tests: [`${CT}: export`, "scripts/journeys.mjs"], status: "implemented" },
  { id: "import", family: "data", name: "Import records", purpose: "Bring the workbook's records in, once, without duplicates.", inputs: "Rows read from the workbook, with flags for what needs checking.", outputs: "Records, each tied to its source row.", data: "Any entity with a sheet.", config: "The migration plan.", behaviour: "Idempotent by source row: a retried import adds nothing twice. Flagged rows are imported and shown as \"to double-check\".", errors: "A row the rules refuse is reported, not dropped silently.", permissions: "import.run (owners).", audit: "Each imported record is recorded with its source row.", ui: "Records show their flags.", implementation: ["factory/generate.ts importRows", "engine/migrate.ts"], tests: ["generated behavior.test.ts: migration", "verification"], status: "implemented" },
  { id: "reference-check", family: "data", name: "Must match a known record", purpose: "A value that names another record must name one that exists: a known customer, project, product.", inputs: "The value written; the other table.", outputs: "Accepted or refused.", data: "A reference field and the identifier of the other table.", config: "`{ entity, field, enforce }`", behaviour: "Checked on create and update when enforced; existing mismatches are imported and flagged.", errors: "FAILED_PRECONDITION \"<value> is not a known <thing>\".", permissions: "data.write.", audit: "Refusals are not stored; accepted writes are.", ui: "A link to the record; a pick list in forms.", implementation: ["factory/generate.ts _logic validate"], tests: [`${CT}: reference-check`, "generated behavior.test.ts"], status: "implemented" },
  { id: "duplicate-prevention", family: "rule", name: "No duplicate identifiers", purpose: "Two records may not share an identifier (an order number, an invoice number).", inputs: "The identifier written.", outputs: "Accepted or refused.", data: "An identifier field.", config: "`{ entity, idField }`", behaviour: "Enforced by a unique index and checked before writing; duplicates in the workbook are resolved at migration.", errors: "CONFLICT \"<id> already exists\".", permissions: "data.write.", audit: "As writes.", ui: "The error names the identifier.", implementation: ["factory/generate.ts collection unique index, _logic validate"], tests: [`${CT}: duplicate-prevention`], status: "implemented" },
  { id: "reconcile", family: "data", name: "Reconcile two lists", purpose: "Match payments to invoices, stock counts to records.", inputs: "Two lists and a matching rule.", outputs: "Matched, unmatched and differing items.", data: "—", config: "—", behaviour: "Not implemented.", errors: "—", permissions: "—", audit: "—", ui: "—", implementation: [], tests: [], status: "planned" },
  // ---- Business rules ----------------------------------------------------------------------------------------------
  { id: "required-field", family: "rule", name: "Required field", purpose: "A record cannot be saved without this value.", inputs: "The record as it would be saved.", outputs: "Accepted or refused.", data: "The field.", config: "`{ entity, field }`", behaviour: "Blank (empty, missing) is refused on create and update.", errors: "INVALID_ARGUMENT \"<Field> is required\".", permissions: "—", audit: "—", ui: "Marked required in the form.", implementation: ["engine/rules.ts fieldProblem"], tests: [`${CT}: required-field`], status: "implemented" },
  { id: "allowed-values", family: "rule", name: "Only listed values", purpose: "A value chosen from a list (status, category, region) is one of the list.", inputs: "The value written.", outputs: "Accepted or refused.", data: "The field's list.", config: "`{ entity, field, values }`", behaviour: "Enforced when the customer accepts it; otherwise the list is offered but not enforced, as in the workbook.", errors: "INVALID_ARGUMENT \"<Field> must be one of …\".", permissions: "—", audit: "—", ui: "A pick list.", implementation: ["engine/rules.ts fieldProblem"], tests: [`${CT}: allowed-values`], status: "implemented" },
  { id: "field-type", family: "rule", name: "Numbers, whole numbers and dates", purpose: "A number is a number, a date is a date.", inputs: "The value written.", outputs: "Accepted or refused.", data: "The field's type.", config: "The field's type.", behaviour: "Checked on every write.", errors: "INVALID_ARGUMENT \"<Field> must be a number/date\".", permissions: "—", audit: "—", ui: "The right input for each type.", implementation: ["engine/rules.ts fieldProblem"], tests: [`${CT}: field-type`], status: "implemented" },
  { id: "configurable-parameter", family: "rule", name: "Setting", purpose: "A value the rules read (tax rate, threshold) that the owner can change in one place.", inputs: "The setting's name and value.", outputs: "Every rule that reads it uses the new value.", data: "A named or labelled value in the workbook.", config: "`{ name, value }`", behaviour: "A stored value replaces the specification's starting value.", errors: "A number setting refuses text.", permissions: "settings.write (owners).", audit: "Every change recorded with who and when.", ui: "Settings screen.", implementation: ["factory/generate.ts settings"], tests: [`${CT}: configurable-parameter`], status: "implemented" },
  { id: "recorded-override", family: "rule", name: "Override with a reason", purpose: "A calculated value set by hand where the business needs it (an agreed payout), visibly and with a reason, without breaking the rule for everyone else.", inputs: "The value and the reason.", outputs: "The record shows the override; the rule still applies elsewhere.", data: "A calculated field the workbook overrode by typing over its formula.", config: "`{ entity, field }`", behaviour: "A reason is required; clearing the override returns the field to its rule.", errors: "INVALID_ARGUMENT without a reason.", permissions: "override.write (owners).", audit: "Recorded with value and reason.", ui: "\"Set by hand\" / \"Use the rule again\".", implementation: ["factory/generate.ts override", "engine/runtime.ts override"], tests: ["generated behavior.test.ts"], status: "implemented" },
  { id: "threshold", family: "rule", name: "Threshold check", purpose: "Flag or refuse a value beyond a limit (an expense over the approval limit).", inputs: "—", outputs: "—", data: "—", config: "—", behaviour: "Not implemented as a rule: a workbook's IF(x>limit, …) is translated as a calculated value, not enforced.", errors: "—", permissions: "—", audit: "—", ui: "—", implementation: [], tests: [], status: "planned" },
  // ---- Workflow ----------------------------------------------------------------------------------------------------
  { id: "status-workflow", family: "workflow", name: "Status workflow", purpose: "A record moves through the statuses the business uses (Draft → Submitted → Approved; Open → Shipped → Closed).", inputs: "The record and the status asked for.", outputs: "The new status, or a refusal saying why.", data: "A status field and its states.", config: "`{ entity, field, states, transitions: forward-one|any, steps? }`", behaviour: "forward-one: one step forward at a time; any: as the workbook allowed. Explicit steps replace both.", errors: "FAILED_PRECONDITION naming the next allowed status.", permissions: "data.write to take a step; status.any (owners) to set any status as a correction.", audit: "Every change recorded with from, to and who.", ui: "One button per step the person may take, and what is still missing for the others.", implementation: ["engine/rules.ts actions, checkTransition", "factory/generate.ts advance"], tests: [`${CT}: status-workflow`], status: "implemented" },
  { id: "approval-step", family: "workflow", name: "Approval by a permitted role", purpose: "Only someone allowed to approve can approve: a manager approves a timesheet, the employee cannot approve their own.", inputs: "The step and the person's role.", outputs: "Allowed or refused.", data: "A workflow with an approval state.", config: "`{ step: from → to, may: \"approve\" }`", behaviour: "The step needs the approve permission, held by the Approver and Owner roles.", errors: "FAILED_PRECONDITION \"Only someone who may approve can do this.\"", permissions: "workflow.approve.", audit: "Recorded as a status change with who approved.", ui: "The Approve button appears only for people who may approve; others see who must act.", implementation: ["engine/rules.ts actions (may)", "factory/generate.ts roles"], tests: [`${CT}: approval-step`], status: "implemented" },
  { id: "return-for-correction", family: "workflow", name: "Return for correction", purpose: "A reviewer sends work back to be fixed instead of approving it, so a mistake is never a dead end.", inputs: "The submitted record.", outputs: "The record back at its first status, editable again.", data: "A workflow with a step after the first.", config: "`{ from, to: first status, may }`", behaviour: "A return step; stamps are kept, the history shows the return.", errors: "As other steps.", permissions: "As the approval step it returns from.", audit: "Recorded as a status change.", ui: "\"Return for correction\" beside Approve.", implementation: ["engine/rules.ts stepsOf (kind return)"], tests: [`${CT}: return-for-correction`], status: "implemented" },
  { id: "complete-before-step", family: "workflow", name: "Complete before submitting", purpose: "Show what is missing before work moves on (an empty timesheet cannot be submitted), not during review.", inputs: "The record and its lines.", outputs: "Allowed, or the list of what is missing.", data: "The fields and line types that must be filled.", config: "`{ step, requires: fields, requiresLines: line entities }`", behaviour: "The step is offered but disabled, with what is missing in words.", errors: "FAILED_PRECONDITION \"First fill in …\".", permissions: "—", audit: "—", ui: "The disabled button says what to fill in.", implementation: ["engine/rules.ts missingFor"], tests: [`${CT}: complete-before-step`], status: "implemented" },
  { id: "lock-after-step", family: "workflow", name: "Lock finished work", purpose: "Once submitted or approved, a record and its lines stay as they were approved unless returned.", inputs: "The record's status.", outputs: "Edits allowed or refused.", data: "A workflow.", config: "`{ lockedIn: states }`", behaviour: "Updates, line changes and removals are refused in a locked status; owners can still return the record or correct its status.", errors: "FAILED_PRECONDITION \"It is Approved, so it can no longer be changed …\".", permissions: "—", audit: "—", ui: "No Edit or Add line buttons; a note says why.", implementation: ["engine/rules.ts lockedReason", "factory/generate.ts update/remove/lines"], tests: [`${CT}: lock-after-step`], status: "implemented" },
  { id: "status-date-stamp", family: "workflow", name: "Date stamped on a status", purpose: "The date a record reached a status is recorded for it (shipped date when Shipped).", inputs: "The status change.", outputs: "The date field filled, once.", data: "A date field that the workbook fills exactly at that status.", config: "`{ field, state }`", behaviour: "Filled on entering the state if blank; never overwritten.", errors: "—", permissions: "—", audit: "Part of the status change record.", ui: "Shown with the record.", implementation: ["engine/rules.ts checkTransition"], tests: [`${CT}: status-workflow`], status: "implemented" },
  { id: "assign", family: "workflow", name: "Assign and reassign", purpose: "Work goes to a named person.", inputs: "—", outputs: "—", data: "—", config: "—", behaviour: "Not implemented: generated applications do not know their people's accounts yet.", errors: "—", permissions: "—", audit: "—", ui: "—", implementation: [], tests: [], status: "planned" },
  { id: "escalate", family: "workflow", name: "Escalate", purpose: "Work waiting too long goes to someone else.", inputs: "—", outputs: "—", data: "—", config: "—", behaviour: "Not implemented.", errors: "—", permissions: "—", audit: "—", ui: "—", implementation: [], tests: [], status: "planned" },
  // ---- Operational -------------------------------------------------------------------------------------------------
  { id: "audit-trail", family: "operational", name: "Audit trail and record history", purpose: "Every change, in order, with who made it.", inputs: "Every write.", outputs: "The history of each record.", data: "—", config: "None: always on.", behaviour: "Recorded in the same transaction as the change (FeltKit auditTrail).", errors: "A change that cannot be recorded is not made.", permissions: "data.read to see it.", audit: "This is the audit.", ui: "History on every record.", implementation: ["factory/generate.ts history (app.auditTrail)"], tests: ["generated behavior.test.ts"], status: "implemented" },
  { id: "summary-report", family: "operational", name: "Live report", purpose: "The workbook's summary sheet, computed from current records whenever it is opened.", inputs: "Current records and settings.", outputs: "The report's rows and totals.", data: "A sheet whose cells only summarise others.", config: "`{ rows, metrics, outputs }`", behaviour: "The workbook's own formulas.", errors: "As derived-field.", permissions: "data.read.", audit: "Computed, not stored.", ui: "Reports screen.", implementation: ["factory/generate.ts reports"], tests: ["verification"], status: "implemented" },
  { id: "notification", family: "operational", name: "Notifications and reminders", purpose: "Tell the approver there is work waiting; remind people of a deadline.", inputs: "—", outputs: "—", data: "—", config: "—", behaviour: "Not implemented. FeltKit's notification service exists (AppPort Services); generated applications do not configure it yet.", errors: "—", permissions: "—", audit: "—", ui: "—", implementation: [], tests: [], status: "planned" },
  { id: "recurring-document", family: "operational", name: "New document per period", purpose: "Start this week's timesheet, this month's report, from the same layout.", inputs: "The document type.", outputs: "A new document at its first status.", data: "A form entity.", config: "None today: \"New <document>\" opens an empty form. Prefilling from the previous period is planned.", behaviour: "Create at the first status.", errors: "As create.", permissions: "data.write.", audit: "Recorded as created.", ui: "\"New <document>\" on home and list.", implementation: ["factory/generate.ts create", "factory/templates/main.tsx"], tests: ["scripts/journeys.mjs"], status: "implemented" },
];
export const contract = (id: string) => CATALOG.find((c) => c.id === id);

export interface Use { capability: string; at: string; config: Record<string, unknown> }

const linkTest = (w: any, lines: SpecEntity, doc: SpecEntity) => w.field === lines.partOf?.field && w.test?.k === "field" && w.test.field === doc.idField;

function exprUses(expr: SpecExpr, e: SpecEntity, spec: ProcessSpec, at: string, out: Use[]) {
  const walk = (x: any) => {
    if (!x || typeof x !== "object") return;
    if (x.k === "agg") {
      const lines = spec.entities.find((o) => o.name === x.entity);
      const where = (x.where ?? []) as any[];
      const own = lines && lines.partOf?.entity === e.name && where.some((w) => linkTest(w, lines, e));
      const rest = own ? where.filter((w) => !linkTest(w, lines!, e)) : where;
      const conds = rest.map((w) => ({ field: w.field, test: w.test?.k === "str" ? w.test.v : w.test?.k === "num" ? w.test.v : "(expression)" }));
      if (own) out.push({ capability: conds.length ? "conditional-total" : "parent-total", at, config: { lines: x.entity, fn: x.fn, ...(x.field ? { field: x.field } : {}), ...(conds.length ? { where: conds } : {}) } });
      else out.push({ capability: "group-aggregate", at, config: { entity: x.entity, fn: x.fn, ...(x.field ? { field: x.field } : {}), where: conds } });
    } else if (x.k === "lookup") out.push({ capability: "lookup", at, config: { entity: x.entity, keyField: x.keyField, field: x.field } });
    for (const v of Object.values(x)) if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") walk(v);
  };
  walk(expr);
  const aggregateOnly = expr.k === "agg" || expr.k === "lookup";
  if (!aggregateOnly) out.push({ capability: "derived-field", at, config: {} });
}

/** The capabilities a specification uses, in a stable order. Deterministic: the same specification, the same list. */
export function compose(spec: ProcessSpec): Use[] {
  const out: Use[] = [];
  for (const e of spec.entities) {
    out.push({ capability: "search-filter-sort", at: e.name, config: {} });
    out.push({ capability: "export", at: e.name, config: {} });
    if (e.source.sheet) out.push({ capability: "import", at: e.name, config: { sheet: e.source.sheet } });
    if (e.idField && e.uniqueId) out.push({ capability: "duplicate-prevention", at: e.name, config: { idField: e.idField } });
    for (const f of e.fields) {
      const at = `${e.name}.${f.name}`;
      if (f.calc) exprUses(f.calc.expr, e, spec, at, out);
      if (f.required && !f.calc) out.push({ capability: "required-field", at, config: {} });
      if (!f.calc && ["number", "integer", "currency", "percent", "date"].includes(f.type)) out.push({ capability: "field-type", at, config: { type: f.type } });
      if (f.enum && f.enforceEnum) out.push({ capability: "allowed-values", at, config: { values: f.enum } });
      if (f.reference?.enforce) out.push({ capability: "reference-check", at, config: { entity: f.reference.entity, field: f.reference.field } });
      if (f.overridable) out.push({ capability: "recorded-override", at, config: {} });
    }
    if (e.form) out.push({ capability: "recurring-document", at: e.name, config: {} });
  }
  for (const w of spec.workflows) {
    const at = `${w.entity}.${w.field}`;
    out.push({ capability: "status-workflow", at, config: { states: w.states, transitions: w.transitions } });
    for (const s of w.steps ? stepsOf(w) : []) {
      const step = `${s.from} → ${s.to}`;
      if (s.may === "approve" && s.kind === "forward") out.push({ capability: "approval-step", at, config: { step, may: s.may } });
      if (s.kind === "return") out.push({ capability: "return-for-correction", at, config: { step, ...(s.may ? { may: s.may } : {}) } });
      if (s.requires?.length || s.requiresLines?.length) out.push({ capability: "complete-before-step", at, config: { step, requires: s.requires ?? [], requiresLines: s.requiresLines ?? [] } });
    }
    if (w.lockedIn?.length) out.push({ capability: "lock-after-step", at, config: { lockedIn: w.lockedIn } });
    for (const st of w.stamps) out.push({ capability: "status-date-stamp", at: `${w.entity}.${st.field}`, config: { state: st.state } });
  }
  for (const p of spec.parameters) out.push({ capability: "configurable-parameter", at: `settings.${p.name}`, config: {} });
  for (const r of spec.reports) out.push({ capability: "summary-report", at: `reports.${r.name}`, config: { rows: r.rows.length } });
  out.push({ capability: "audit-trail", at: "app", config: {} });
  return out;
}

/** "parent-total ×3, approval-step ×1 …": what an application is assembled from. */
export function summarize(uses: Use[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const u of uses) out[u.capability] = (out[u.capability] ?? 0) + 1;
  return out;
}
