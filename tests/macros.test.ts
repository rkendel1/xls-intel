/**
 * Macros as evidence (engine/vba.ts, macros.ts, macro-evidence.ts; docs/MACROS.md): read as text, never run, never
 * described as more than SI understood, and never left out of the application without a person deciding so.
 * fixtures/macros/job-approval.xlsm is synthetic; the other project was made by Excel (fixtures/vba/NOTICE.txt).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTestApp } from "@feltdb/feltkit/testing";
import { strToU8, unzipSync, zipSync } from "fflate";
import { answersFor, decisions } from "../assist/decisions.ts";
import { wordingInput } from "../assist/wording.ts";
import { redact, understand } from "../engine/macro-evidence.ts";
import { analyzeMacros } from "../engine/macros.ts";
import { buildSpec } from "../engine/spec.ts";
import { decompress, readVbaProject, VbaUnreadable, type VbaModule } from "../engine/vba.ts";
import { api } from "../feltkit/_generated/api.js";

const read = (p: string) => new Uint8Array(readFileSync(new URL(`../fixtures/${p}`, import.meta.url)));
const BOOK = read("macros/job-approval.xlsm"), EXCEL = read("vba/xlsxwriter-example-vbaProject.bin");
/** The fixture with some of its parts replaced, added or (null) removed. */
const withParts = (parts: Record<string, Uint8Array | null>) => zipSync(Object.fromEntries(Object.entries({ ...unzipSync(BOOK), ...parts }).filter((e): e is [string, Uint8Array] => e[1] !== null)));
const code = (source: string, kind: VbaModule["type"] = "procedural") => analyzeMacros([{ name: "M", stream: "M", type: kind, source }]).procedures;
const one = (body: string) => code(`Sub T()\n${body}\nEnd Sub`)[0];
const macroQuestion = (r: ReturnType<typeof understand>) => r.rec.unknowns.find((u) => u.affects === "macros");

test("a project made by Excel is read: every module, its source, and what it does", () => {
  const p = readVbaProject(EXCEL);
  assert.ok(p.modules.length >= 3);
  const [hello] = analyzeMacros(p.modules).procedures;
  assert.equal(hello.name, "say_hello");
  assert.equal(hello.understanding, "direct");
  assert.match(hello.explanation, /shows "Hello from Python!"/);
});

test("macros become evidence and findings, tied to the buttons and events that start them", () => {
  const { inv, rec } = understand(BOOK, "job-approval.xlsm");
  const macros = rec.findings.filter((f) => f.category === "macro");
  assert.equal(macros.length, 8, "one finding per procedure");
  const ids = new Set(rec.evidence.map((e) => e.id));
  assert.ok(macros.every((f) => f.classification === "OBSERVED" && f.evidence.length === 1 && ids.has(f.evidence[0]) && /did not run it/.test(f.statement)));
  const said = (t: string) => macros.find((f) => f.title.startsWith(`Macro: ${t}`))!.statement;
  assert.match(said("Approve job"), /^When the "Approve" button on Approval is pressed, ApproveJob stops with "Enter the customer first" if Approval!B3 is empty, then stops with .+ if Approval!B5 > 40, then writes "Approved" in Approval!B7, then puts today's date in Approval!B8, then runs LogApproval\. SI/);
  assert.match(said("Worksheet change"), /^Jobs: whenever a cell on the sheet is changed/, "the tab's name, not the module's code name");
  assert.match(said("Worksheet change"), /line 2\), so this description is incomplete/, "the condition it writes under is not claimed");
  assert.match(macros.find((f) => /Send jobs/.test(f.title))!.title, /reaches outside the workbook/);
  assert.deepEqual(inv.workbook.warnings, ["The workbook contains macros. Their source was read as text and analysed; none of it was run."]);
  assert.deepEqual(rec.stats.observed, rec.findings.filter((f) => f.classification === "OBSERVED").length);
  assert.equal(rec.stats.unknowns, rec.unknowns.length);
});

test("what the macros do blocks the application until a person decides; what loses nothing is not asked about", () => {
  const r = understand(BOOK, "job-approval.xlsm");
  const q = macroQuestion(r)!;
  assert.equal(q.impact, "critical");
  assert.equal(q.assumption, undefined, "nothing is assumed");
  for (const s of ["the “Approve” button on Approval", "the “Archive closed jobs” button on Jobs", "the “Send to office” button on Jobs", "runs by itself"]) assert.ok(q.question.includes(s), s);
  assert.doesNotMatch(q.question, /Print|Log approval|Old rate/, "printing, a step of another macro, and a function nothing uses");

  const d = decisions(r.rec).find((x) => x.kind === "macros")!;
  const fn = decisions(r.rec).find((x) => x.kind === "macro-function")!;
  assert.deepEqual([d.level, fn.level], ["blocks", "blocks"]);
  const pick = (x: typeof d, id: string) => answersFor(x.choices.find((c) => c.id === id)!);
  const blocking = (answers: Record<string, { choice?: string }>) => buildSpec(r.rec, { answers }).blocking.length;
  assert.equal(blocking({}), 2);
  assert.equal(blocking({ ...pick(d, "hold"), ...pick(fn, "keep") }), 1);
  assert.equal(blocking({ ...pick(d, "without"), ...pick(fn, "hold") }), 1);
  assert.equal(blocking({ ...pick(d, "without"), ...pick(fn, "keep") }), 0);
  for (const x of [d, fn]) assert.doesNotMatch(`${x.observed} ${x.ask} ${x.matters}`, /\b[A-Z]{1,3}\d+\b|VBA|procedure|Sub\b/, "plain words for an owner");
});

test("a function the formulas use is one blocking question about a calculation, not three smaller ones", () => {
  const { rec } = understand(BOOK, "job-approval.xlsm");
  const about = rec.unknowns.filter((u) => /CallOutFee|Call-out/i.test(u.question));
  assert.equal(about.length, 1, about.map((u) => u.question).join("\n"));
  assert.equal(about[0].impact, "critical");
  assert.match(about[0].question, /^6 formulas on Jobs use CallOutFee/);
  const ids = new Set(rec.evidence.map((e) => e.id));
  assert.ok(about[0].evidence.length > 1 && about[0].evidence.every((e) => ids.has(e)), "with the evidence of the questions it replaces");
});

test("macros that change nothing are reported and do not block", () => {
  const r = understand(withParts({ "xl/vbaProject.bin": EXCEL, "xl/drawings/vmlDrawing1.vml": null, "xl/drawings/vmlDrawing2.vml": null }), "hello.xlsm");
  assert.ok(r.rec.findings.some((f) => f.title === "Macro: Say hello"));
  assert.equal(macroQuestion(r), undefined);
});

test("a button whose macro is not in the workbook is asked about", () => {
  const r = understand(withParts({ "xl/vbaProject.bin": EXCEL }), "missing.xlsm");
  assert.match(macroQuestion(r)!.question, /“Approve” button on Approval, whose macro is not in this workbook/);
});

test("a project that cannot be read blocks and is never reported as read", () => {
  const cut = EXCEL.slice(0, 6000);
  const loops = EXCEL.slice(); new DataView(loops.buffer).setUint32(44, 0x7fffffff, true); // claims billions of table sectors
  const cases: Record<string, Uint8Array> = {
    damaged: withParts({ "xl/vbaProject.bin": strToU8("not a macro project") }), empty: withParts({ "xl/vbaProject.bin": new Uint8Array() }),
    cut: withParts({ "xl/vbaProject.bin": cut }), loops: withParts({ "xl/vbaProject.bin": loops }),
    "two projects": withParts({ "xl/other/vbaProject.bin": EXCEL }), "Excel 4.0": withParts({ "xl/macrosheets/sheet1.xml": strToU8("<x/>") }),
  };
  for (const [name, bytes] of Object.entries(cases)) {
    const started = Date.now(), r = understand(bytes, "x.xlsm");
    assert.ok(Date.now() - started < 3000, `${name} is refused quickly`);
    const p = r.inv.workbook.macroProject!;
    assert.equal(p.readable, false, name);
    assert.match(macroQuestion(r)!.question, /has macros SI could not read/, name);
    assert.ok(!r.inv.workbook.warnings.some((w) => /read as text and analysed/.test(w)), name);
    assert.ok(r.rec.findings.some((f) => /macros SI could not read/.test(f.title)), name);
    assert.ok(buildSpec(r.rec).blocking.length > 0, name);
  }
});

test("a module whose source is missing makes the whole project unreadable", () => {
  // Rename the stream of Module1 in the directory: the project still lists the module, but its source cannot be found.
  const bin = EXCEL.slice(), name = [..."Module1"].flatMap((c) => [c.charCodeAt(0), 0]);
  let hits = 0;
  for (let i = 0; i + name.length <= bin.length; i++) if (name.every((x, k) => bin[i + k] === x) && bin[i + 64] === (name.length + 2)) { bin[i] = 88; hits++; }
  assert.equal(hits, 1);
  assert.throws(() => readVbaProject(bin), (e: unknown) => e instanceof VbaUnreadable && /Module1 is missing/.test(e.message));
});

test("decompression refuses what is not a VBA container", () => {
  assert.throws(() => decompress(Uint8Array.of(2, 0, 0)), VbaUnreadable);
  assert.throws(() => decompress(Uint8Array.of(1, 1, 0xb0, 1, 0xff, 0xff)), VbaUnreadable, "a copy from before the start");
});

test("a statement under a condition, in a loop or in a branch is not described as simply happening", () => {
  for (const body of [
    'If Range("A1").Value > 5 Then\nRange("B1").Value = 1\nEnd If',
    'If Range("A1").Value > 5 Then Range("B1").Value = 1',
    'If Range("A1").Value = "" Then\nRange("B1").Value = "x"\nExit Sub\nEnd If',
    'If Range("A1").Value = "" Then\nMsgBox "ok"\nElse\nExit Sub\nEnd If',
    'For i = 1 To 10\nRange("A1").Value = Range("A1").Value + 1\nNext i',
    'Select Case x\nCase 1\nRange("A1").Value = "one"\nEnd Select',
    'If Cells(r, 5).Value = "Closed" And Cells(r, 6).Value = "x" Then\nRows(r).Copy Sheets("Archive").Rows(2)\nEnd If',
  ]) assert.notEqual(one(body).understanding, "direct", body);
  assert.equal(one('Range("A1").Value = "x"').understanding, "direct");
  assert.equal(one('If Range("A1").Value = "" Then\nMsgBox "Fill it in"\nExit Sub\nEnd If').understanding, "direct");
  assert.match(code("Function Fee(h)\nFee = h + 5\nEnd Function")[0].explanation, /not understood \(line 2\)/, "a function's result is not housekeeping");
});

test("a cell is tied to a sheet only when the code names the sheet", () => {
  const sheet = (body: string) => (one(body).actions[0] as { ref: { sheet?: string } }).ref.sheet;
  assert.equal(sheet('Sheets("Jobs").Range("A1").Value = "x"'), "Jobs");
  assert.equal(sheet('With Sheets("Jobs")\n.Range("A1").Value = "x"\nEnd With'), "Jobs");
  assert.equal(sheet('With Sheets("Jobs")\nRange("A1").Value = "x"\nEnd With'), undefined, "without the dot it is the open sheet");
  assert.equal(sheet('Sheets("Jobs").Select\nws.Range("A1").Value = "x"'), undefined, "a sheet held in a variable");
  assert.match(one('Range("A1").Value = "x"').explanation, /on a sheet the code does not name/);
});

test("code that reaches outside the workbook is flagged, never followed", () => {
  for (const [body, what] of [['Shell "cmd /c del x"', /runs a program/], ['Kill "C:\\x"', /deletes files/], ['Set h = CreateObject("MSXML2.XMLHTTP")', /network/], ['Application.Run "Other"', /cannot be followed/]] as const) {
    const p = one(body);
    assert.deepEqual([p.unsafe, p.understanding], [true, "unsupported"], body);
    assert.match(p.explanation, what);
  }
});

test("hostile source is bounded", () => {
  const started = Date.now();
  const p = one(`x${" ".repeat(400_000)}y`);
  assert.equal(p.notUnderstood.length, 1);
  assert.ok(Date.now() - started < 2000);
});

test("passwords in macro code are not kept, and macro code is not sent to a model", () => {
  const { inv, rec } = understand(BOOK, "job-approval.xlsm");
  assert.doesNotMatch(JSON.stringify([inv, rec]), /hunter2/);
  assert.match(JSON.stringify(rec), /\[hidden\]/);
  assert.doesNotMatch(JSON.stringify(wordingInput(rec, decisions(rec))), /Unprotect|CreateObject|Cells\(|hidden|Enter the customer/);
  assert.equal(redact('ws.Protect Password:="abc", UserInterfaceOnly:=True'), 'ws.Protect Password:="[hidden]", UserInterfaceOnly:=True');
  assert.equal(redact('c = "Server=x;Pwd=abc;Db=y"'), 'c = "Server=x;Pwd=[hidden];Db=y"');
  assert.equal(redact('apiKey = "abc"'), 'apiKey = "[hidden]"');
  assert.equal(redact('Range("A1").Value = "Approved"'), 'Range("A1").Value = "Approved"');
});

test("a workbook without macros is understood exactly as before", () => {
  const { inv, rec } = understand(read("order-tracker.xlsx"), "order-tracker.xlsx");
  assert.equal(inv.workbook.macroProject, undefined);
  assert.ok(!rec.findings.some((f) => f.category === "macro") && !rec.unknowns.some((u) => /macro/i.test(u.question)));
});

test("in SI: uploaded, blocked from approval by what its macros do, and approved once a person decides", async () => {
  const t = await createTestApp();
  try {
    const { id: tenant } = await t.provisionTenant("Acme", { id: "ada", roles: ["person"] });
    const ada = t.as({ id: "ada", roles: ["person"] }, { tenant });
    const { projectId } = (await ada.mutation(api.workbooks.upload, { name: "job-approval.xlsm", base64: Buffer.from(BOOK).toString("base64") })) as { projectId: string };
    await t.runtime.runServices();
    const approve = async () => { const s = ((await ada.query(api.projects.get, { id: projectId })) as any).spec; return ada.mutation(api.approvals.approve, { projectId, specVersion: s.version, specDigest: s.digest, acceptAssumptions: true }); };
    await assert.rejects(approve(), { code: "FAILED_PRECONDITION" });
    const ds = ((await ada.query(api.interview.get, { projectId })) as any).decisions as any[];
    const d = ds.find((x) => x.kind === "macros"), fn = ds.find((x) => x.kind === "macro-function");
    await ada.mutation(api.interview.decide, { projectId, decisionId: fn.id, choiceId: "keep" });
    await ada.mutation(api.interview.decide, { projectId, decisionId: d.id, choiceId: "hold" });
    await assert.rejects(approve(), { code: "FAILED_PRECONDITION" }, "on hold");
    await ada.mutation(api.interview.decide, { projectId, decisionId: d.id, choiceId: "without" });
    assert.ok(await approve());
    const fs = (await ada.query(api.analysis.findingsOf, { projectId })) as any[];
    assert.equal(fs.filter((f) => f.category === "macro").length, 8, "every macro stays on the record");
  } finally { await t.close(); }
});
