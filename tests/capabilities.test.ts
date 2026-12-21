/**
 * Capability contracts (engine/capabilities.ts), tested directly against the one implementation every generated
 * application embeds (engine/runtime.ts, engine/rules.ts), each with four unrelated business configurations: a
 * timesheet, an invoice, a purchase order and an expense report. The same code, configured differently.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Computer, type RuntimeSpec } from "../engine/runtime.ts";
import { actions, checkTransition, fieldProblem, lockedReason, missingFor, stepsOf, toCsv, type RuleEntity, type RuleWorkflow } from "../engine/rules.ts";
import { CATALOG, compose, summarize } from "../engine/capabilities.ts";

// ---- Four businesses: a document with lines, a total over its own lines, a conditional total ------------------------
interface Pattern { doc: string; lines: string; amount: string; flag: string; flagValue: string; docs: Record<string, unknown>[]; rows: Record<string, unknown>[]; total: number; conditional: number }
const link = (doc: string) => [{ field: doc, test: { k: "field", field: "ref" } }];
const PATTERNS: Pattern[] = [
  { doc: "timesheet", lines: "timesheetLine", amount: "hours", flag: "billable", flagValue: "Yes", docs: [{ id: "a", ref: "W1" }, { id: "b", ref: "W2" }], rows: [{ timesheet: "W1", hours: 8, billable: "Yes" }, { timesheet: "W1", hours: 7.5, billable: "No" }, { timesheet: "W2", hours: 4, billable: "Yes" }], total: 15.5, conditional: 8 },
  { doc: "invoice", lines: "invoiceLine", amount: "lineTotal", flag: "taxable", flagValue: "Y", docs: [{ id: "a", ref: "INV-1" }, { id: "b", ref: "INV-2" }], rows: [{ invoice: "INV-1", lineTotal: 120, taxable: "Y" }, { invoice: "INV-1", lineTotal: 30, taxable: "N" }, { invoice: "INV-2", lineTotal: 99, taxable: "Y" }], total: 150, conditional: 120 },
  { doc: "purchaseOrder", lines: "poItem", amount: "quantity", flag: "received", flagValue: "Received", docs: [{ id: "a", ref: "PO-7" }, { id: "b", ref: "PO-8" }], rows: [{ purchaseOrder: "PO-7", quantity: 10, received: "Received" }, { purchaseOrder: "PO-7", quantity: 5, received: "Open" }, { purchaseOrder: "PO-8", quantity: 1, received: "Received" }], total: 15, conditional: 10 },
  { doc: "expenseReport", lines: "expense", amount: "amount", flag: "category", flagValue: "Mileage", docs: [{ id: "a", ref: "EXP-1" }, { id: "b", ref: "EXP-2" }], rows: [{ expenseReport: "EXP-1", amount: 42.5, category: "Mileage" }, { expenseReport: "EXP-1", amount: 18, category: "Meals" }, { expenseReport: "EXP-2", amount: 7, category: "Mileage" }], total: 60.5, conditional: 42.5 },
];
function computerFor(p: Pattern) {
  const spec: RuntimeSpec = {
    entities: [
      { name: p.doc, idField: "ref", fields: [
        { name: "ref", type: "string" },
        { name: "total", type: "number", calc: { expr: { k: "agg", fn: "sum", entity: p.lines, field: p.amount, where: link(p.doc) } as never } },
        { name: "flagged", type: "number", calc: { expr: { k: "agg", fn: "sum", entity: p.lines, field: p.amount, where: [...link(p.doc), { field: p.flag, test: { k: "str", v: p.flagValue } }] } as never } },
        { name: "lineCount", type: "number", calc: { expr: { k: "agg", fn: "count", entity: p.lines, where: link(p.doc) } as never } },
      ] },
      { name: p.lines, fields: [{ name: p.doc, type: "string" }, { name: p.amount, type: "number" }, { name: p.flag, type: "string" }] },
    ],
    parameters: [],
  };
  return new Computer(spec, { [p.doc]: p.docs, [p.lines]: p.rows }, {}, Date.UTC(2026, 0, 5));
}

for (const p of PATTERNS) {
  test(`parent-total: ${p.doc} sums only its own ${p.lines} lines`, () => {
    const c = computerFor(p);
    assert.equal(c.value(p.doc, p.docs[0], "total"), p.total);
    assert.equal(c.value(p.doc, p.docs[0], "lineCount"), 2);
    assert.equal(c.value(p.doc, { id: "z", ref: "NONE" }, "total"), 0, "no lines: 0");
  });
  test(`conditional-total: ${p.doc} sums only lines whose ${p.flag} is ${p.flagValue}`, () => {
    const c = computerFor(p);
    assert.equal(c.value(p.doc, p.docs[0], "flagged"), p.conditional);
  });
}

test("lookup and derived-field: price looked up by key, line total = quantity × price, #N/A when missing", () => {
  const spec: RuntimeSpec = {
    entities: [
      { name: "product", idField: "sku", fields: [{ name: "sku", type: "string" }, { name: "price", type: "number" }] },
      { name: "line", fields: [
        { name: "sku", type: "string" }, { name: "qty", type: "number" },
        { name: "price", type: "number", calc: { expr: { k: "lookup", entity: "product", keyField: "sku", field: "price", key: { k: "field", field: "sku" } } as never } },
        { name: "total", type: "number", calc: { expr: { k: "bin", op: "*", l: { k: "field", field: "qty" }, r: { k: "field", field: "price" } } as never } },
      ] },
    ],
    parameters: [],
  };
  const c = new Computer(spec, { product: [{ sku: "A", price: 2.5 }], line: [] }, {}, 0);
  assert.equal(c.value("line", { sku: "A", qty: 4 }, "total"), 10);
  assert.deepEqual(c.value("line", { sku: "Q", qty: 4 }, "price"), { err: "#N/A" });
});

test("group-aggregate: hours by project across every timesheet line (SUMIF semantics)", () => {
  const spec: RuntimeSpec = { entities: [{ name: "line", fields: [{ name: "project", type: "string" }, { name: "hours", type: "number" }] }], parameters: [] };
  const c = new Computer(spec, { line: [{ project: "P1", hours: 3 }, { project: "P2", hours: 5 }, { project: "P1", hours: 2 }] }, {}, 0);
  assert.equal(c.evaluate({ k: "agg", fn: "sum", entity: "line", field: "hours", where: [{ field: "project", test: { k: "str", v: "P1" } }] } as never), 5);
});

// ---- Rules -----------------------------------------------------------------------------------------------------------
const expense: RuleEntity = { name: "expense", label: "Expenses", fields: [
  { name: "date", label: "Date", type: "date", required: true },
  { name: "amount", label: "Amount", type: "currency", required: true },
  { name: "category", label: "Category", type: "enum", enum: ["Mileage", "Meals"], enforceEnum: true },
  { name: "units", label: "Units", type: "integer" },
  { name: "total", label: "Total", type: "number", calc: {} },
] };
test("required-field, field-type, allowed-values: one function, refusals in words", () => {
  const ok = { date: "2026-01-05", amount: 12, category: "Meals" };
  assert.equal(fieldProblem(expense, ok, ok), null);
  assert.equal(fieldProblem(expense, { ...ok, amount: "" }, { amount: "" }), "Amount is required");
  assert.equal(fieldProblem(expense, { ...ok, amount: "12" }, { amount: "12" }), "Amount must be a number");
  assert.equal(fieldProblem(expense, { ...ok, units: 1.5 }, { units: 1.5 }), "Units must be a whole number");
  assert.equal(fieldProblem(expense, { ...ok, date: "5/1/26" }, { date: "5/1/26" }), "Date must be a date (YYYY-MM-DD)");
  assert.equal(fieldProblem(expense, { ...ok, category: "Gifts" }, { category: "Gifts" }), "Category must be one of Mileage, Meals");
  assert.equal(fieldProblem(expense, { ...ok, total: 3 }, { total: 3 }), "Total is calculated; it cannot be set");
});

// ---- Workflow: the same approval machinery, four documents -------------------------------------------------------------
function approvalFlow(entity: string, lines: string, requires: string[], locked: boolean): RuleWorkflow {
  return { entity, field: "status", states: ["Draft", "Submitted", "Approved"], transitions: "forward-one", stamps: [{ field: "approvedOn", state: "Approved" }], steps: [
    { from: "Draft", to: "Submitted", label: "Submit", kind: "forward", requires, requiresLines: [lines] },
    { from: "Submitted", to: "Approved", label: "Approve", kind: "forward", may: "approve" },
    { from: "Submitted", to: "Draft", label: "Return for correction", kind: "return", may: "approve" },
  ], ...(locked ? { lockedIn: ["Submitted", "Approved"] } : {}) };
}
const editor = (p: string) => p === "write";
const approver = (p: string) => p === "write" || p === "approve";
const owner = () => true;
for (const p of PATTERNS) {
  const wf = approvalFlow(p.doc, p.lines, ["ref"], true);
  const ent: RuleEntity = { name: p.doc, label: p.doc, idField: "ref", fields: [{ name: "ref", label: "Reference", type: "string" }, { name: "status", label: "Status", type: "enum" }] };
  test(`complete-before-step, approval-step, return-for-correction, lock-after-step, status-date-stamp: ${p.doc}`, () => {
    const draft = { ref: p.docs[0].ref, status: "Draft" };
    // Not complete: no lines.
    const empty = actions(wf, ent, draft, editor, { [p.lines]: 0 }, { [p.lines]: "line" });
    assert.equal(empty[0].allowed, false);
    assert.match(empty[0].why!, /at least one line/);
    assert.deepEqual(missingFor(wf.steps![0], ent, { status: "Draft" }, { [p.lines]: 1 }), ["Reference"]);
    // Complete: the editor may submit.
    const sub = checkTransition(wf, ent, draft, "Submitted", editor, { [p.lines]: 2 });
    assert.ok(sub.ok);
    const submitted = { ...draft, status: "Submitted" };
    // The editor may not approve or return; the approver may do both.
    const asEditor = actions(wf, ent, submitted, editor, { [p.lines]: 2 });
    assert.deepEqual(asEditor.map((a) => [a.step.label, a.allowed]), [["Approve", false], ["Return for correction", false]]);
    assert.match(asEditor[0].why!, /may approve/);
    const appr = checkTransition(wf, ent, submitted, "Approved", approver, {}, {}, "2026-01-09");
    assert.ok(appr.ok && appr.set.approvedOn === "2026-01-09", "approval date stamped");
    assert.ok(checkTransition(wf, ent, submitted, "Draft", approver).ok, "returned for correction");
    // Skipping is refused for everyone but an owner's correction.
    assert.equal(checkTransition(wf, ent, draft, "Approved", approver).ok, false);
    assert.ok(checkTransition(wf, ent, draft, "Approved", owner).ok);
    // Locked once submitted; editable again when returned.
    assert.match(lockedReason(wf, submitted)!, /Submitted, so it can no longer be changed unless it is returned \(Return for correction\)/);
    assert.equal(lockedReason(wf, draft), null);
  });
}

test("status-workflow without explicit steps: forward-one and any", () => {
  const fwd: RuleWorkflow = { entity: "order", field: "status", states: ["Open", "Shipped", "Closed"], transitions: "forward-one", stamps: [] };
  assert.deepEqual(stepsOf(fwd).map((s) => `${s.from}>${s.to}`), ["Open>Shipped", "Shipped>Closed"]);
  assert.equal(checkTransition(fwd, { name: "order", label: "Orders", fields: [] }, { status: "Open" }, "Closed", editor).ok, false);
  const any: RuleWorkflow = { ...fwd, transitions: "any" };
  assert.ok(checkTransition(any, { name: "order", label: "Orders", fields: [] }, { status: "Closed" }, "Open", editor).ok, "any: as the workbook allowed");
});

test("export: CSV with labels, calculated values, quoting, and text that would run as a formula kept as text", () => {
  const csv = toCsv({ fields: [{ name: "a", label: "Name" }, { name: "b", label: "Total, net" }] }, [{ a: 'Acme "Ltd"', b: 12.5 }, { a: "=HYPERLINK(1)", b: -3 }, { a: null, b: { err: "#N/A" } }]);
  assert.equal(csv, 'Name,"Total, net"\n"Acme ""Ltd""",12.5\n\'=HYPERLINK(1),-3\n,\n');
});

test("catalog: every capability has a complete contract; implemented ones name their implementation and tests", () => {
  const ids = new Set<string>();
  for (const c of CATALOG) {
    assert.ok(!ids.has(c.id), `${c.id} once`); ids.add(c.id);
    for (const k of ["purpose", "inputs", "outputs", "data", "config", "behaviour", "errors", "permissions", "audit", "ui"] as const) assert.ok(c[k].length > 0, `${c.id}.${k}`);
    if (c.status === "implemented") { assert.ok(c.implementation.length, `${c.id} implementation`); assert.ok(c.tests.length, `${c.id} tests`); }
  }
  for (const fam of ["calculation", "data", "rule", "workflow", "operational"]) assert.ok(CATALOG.some((c) => c.family === fam && c.status === "implemented"), fam);
});

test("compose: names only catalogued capabilities, deterministically", () => {
  const spec: any = { entities: [{ name: "invoice", label: "Invoices", idField: "ref", uniqueId: true, source: { sheet: "Invoice" }, form: true, fields: [{ name: "ref", label: "Ref", type: "string", required: true }, { name: "subtotal", label: "Subtotal", type: "currency", required: false, calc: { expr: { k: "agg", fn: "sum", entity: "invoiceLine", field: "amount", where: [{ field: "invoice", entity: "invoiceLine", test: { k: "field", field: "ref" } }] }, explain: "", formula: "", volatile: false } }] }, { name: "invoiceLine", label: "Invoice lines", partOf: { entity: "invoice", field: "invoice" }, source: { sheet: "Invoice" }, fields: [{ name: "invoice", label: "Invoice", type: "string", required: true }, { name: "amount", label: "Amount", type: "currency", required: true }] }], workflows: [approvalFlow("invoice", "invoiceLine", ["ref"], false)], parameters: [], reports: [] };
  const uses = compose(spec);
  assert.deepEqual(compose(spec), uses);
  for (const u of uses) assert.ok(CATALOG.some((c) => c.id === u.capability && c.status === "implemented"), u.capability);
  const sum = summarize(uses);
  assert.equal(sum["parent-total"], 1);
  assert.equal(sum["approval-step"], 1);
  assert.equal(sum["return-for-correction"], 1);
  assert.equal(sum["complete-before-step"], 1);
});
