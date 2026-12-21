/**
 * The deterministic engine, on the fixture workbook (made by fixtures/build_order_tracker.py and recalculated by
 * LibreOffice, so its cached values are an independent spreadsheet's results) and on hostile input.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";
import { inspect, sniff, WorkbookRejected } from "../engine/inspect.ts";
import { parseXml } from "../engine/xml.ts";
import { reconstruct } from "../engine/reconstruct.ts";
import { buildSpec, applyChange } from "../engine/spec.ts";
import { planMigration } from "../engine/migrate.ts";
import { Computer } from "../engine/runtime.ts";

const BYTES = new Uint8Array(readFileSync(new URL("../fixtures/order-tracker.xlsx", import.meta.url)));
const NOW = Date.UTC(2026, 11, 1);

test("inspection is complete, deterministic, and recomputes every non-volatile formula to the cached value", () => {
  const a = inspect(BYTES, "order-tracker.xlsx", { now: NOW });
  const b = inspect(BYTES, "order-tracker.xlsx", { now: NOW });
  assert.deepEqual(a, b, "same bytes, same inventory");
  assert.deepEqual(a.sheets.map((s) => [s.name, s.state ?? "visible"]).find(([n]) => n === "Settings"), ["Settings", "hidden"]);
  assert.ok(a.workbook.definedNames.some((n: any) => n.name === "TaxRate"));
  assert.equal(a.recompute.mismatched.length, 0, JSON.stringify(a.recompute.mismatched.slice(0, 3)));
  assert.equal(a.recompute.unsupported.length, 0);
  assert.ok(a.recompute.checked >= 100 && a.recompute.matched === a.recompute.checked);
  assert.ok(a.recompute.volatile.length > 0, "TODAY() is recognised as volatile, not compared");
  const orders = a.sheets.find((s) => s.name === "Orders")!;
  assert.ok((orders as any).validations?.length > 0, "data validation lists are read");
  assert.ok(a.sheets.some((s: any) => s.conditionalFormats?.length > 0), "conditional formatting is read");
  assert.ok(a.sheets.some((s: any) => s.merged?.length > 0), "merged cells are read");
});

test("reconstruction classifies findings, cites evidence, and finds the seeded anomalies", () => {
  const rec = reconstruct(inspect(BYTES, "order-tracker.xlsx", { now: NOW }), { now: NOW });
  const by = (c: string) => rec.findings.filter((f) => f.classification === c);
  assert.ok(by("OBSERVED").length > 0 && by("INFERRED").length > 0 && by("PROPOSED").length > 0);
  const ids = new Set(rec.evidence.map((e) => e.id));
  for (const f of rec.findings) for (const e of f.evidence) assert.ok(ids.has(e), `${f.title} cites ${e}, which exists`);
  assert.ok(by("OBSERVED").every((f) => f.source.startsWith("deterministic:")), "no model output is called observed");
  const all = rec.findings.map((f) => `${f.title} ${f.statement}`).join("\n");
  for (const [what, re] of [["duplicate id", /SO-1012/], ["orphan reference", /C099/], ["manual override", /override|hard-?coded|typed over/i], ["number stored as text", /text/i], ["missing status", /blank|empty|missing/i]] as const) assert.match(all, re, what);
  assert.ok(rec.unknowns.length > 0);
  assert.ok(rec.unknowns.every((u) => u.why && u.impact), "each unknown says why it matters");
  assert.ok(rec.unknowns.filter((u) => u.impact === "critical").every((u) => !u.assumption), "nothing is assumed for a critical unknown");
});

test("the specification is content-addressed; decisions change it; the runtime reproduces the workbook", () => {
  const inv = inspect(BYTES, "order-tracker.xlsx", { now: NOW });
  const rec = reconstruct(inv, { now: NOW });
  const one = buildSpec(rec), two = buildSpec(rec);
  assert.equal(one.digest, two.digest);
  const changed = buildSpec(rec, { changes: [{ op: "renameApp", title: "Orders" }] });
  assert.notEqual(changed.digest, one.digest);
  assert.throws(() => applyChange(one.spec, { op: "addField", entity: "nope", field: { name: "x", label: "X", type: "string" } } as any));
  const plan = planMigration(inv, rec, one.spec);
  let checked = 0;
  const data: Record<string, any[]> = {};
  for (const r of plan.records) (data[r.entity] ??= []).push({ id: `${r.entity}:${r.sourceRow}`, ...r.values });
  const params = Object.fromEntries(one.spec.parameters.map((p) => [p.name, p.value]));
  const c = new Computer(one.spec, data as any, params, NOW);
  for (const x of plan.expectations) {
    if (x.volatile || x.overridden) continue;
    const got = c.value(x.entity, data[x.entity]!.find((r) => r.id === `${x.entity}:${x.sourceRow}`), x.field);
    assert.ok(typeof x.workbook === "number" ? Math.abs(Number(got) - x.workbook) < 1e-9 : got === x.workbook, `${x.entity} row ${x.sourceRow} ${x.field}: ${got} vs ${x.workbook}`);
    checked++;
  }
  assert.ok(checked >= 90, `${checked} values checked`);
});

test("hostile and unsupported input is refused, never executed", () => {
  assert.equal(sniff(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), "a.xlsx"), "xls");
  assert.throws(() => parseXml('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><x>&a;</x>'), /DOCTYPE|ENTITY/i, "no XML entities (billion laughs / XXE)");
  const bomb = zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "xl/workbook.xml": new Uint8Array(LIMIT_PLUS()) }, { level: 9 });
  assert.throws(() => inspect(bomb, "bomb.xlsx"), (e: any) => e instanceof WorkbookRejected);
  const macro = zipSync({ "[Content_Types].xml": strToU8("<Types/>") });
  assert.throws(() => inspect(macro, "m.xlsm"), (e: any) => e instanceof WorkbookRejected, "a zip without a workbook is rejected");
  const inv = inspect(strToU8("Name,Formula\nA,=1+1\nB,@SUM(1)\nC,-2+3\n"), "x.csv");
  assert.equal(inv.formulas.length, 0, "nothing in a CSV becomes a formula");
  assert.ok(inv.workbook.warnings.some((w) => /formula|inject/i.test(w)), inv.workbook.warnings.join(" | "));
});
function LIMIT_PLUS() { return 210 * 1024 * 1024; }
