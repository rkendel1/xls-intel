/**
 * The owner's interview through SI's real backend, with a real HTTP provider standing in for the model (this process, an
 * OpenAI-compatible stream): what a rewording may and may not do, that a failing provider costs the owner nothing, and
 * that every decision is traceable. No outside service is contacted; the real endpoint is scripts/provider-check.ts.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { createTestApp } from "@feltdb/feltkit/testing";
import { decisions, type Decision } from "../assist/decisions.ts";
import { validate } from "../assist/interview.ts";
import { checkWording, parseWording, wordingInput, type Wording } from "../assist/wording.ts";
import { inspect } from "../engine/inspect.ts";
import { understand } from "../engine/macro-evidence.ts";
import { numToCol } from "../engine/refs.ts";
import { api } from "../feltkit/_generated/api.js";

process.env.SI_DEPLOY_ROOT ??= mkdtempSync(join(tmpdir(), "si-test-"));
const KEY = "stand-in-credential-not-real";
process.env.FELTKIT_CREDENTIAL_STANDIN = KEY;

const read = (f: string) => new Uint8Array(readFileSync(new URL(`../${f}`, import.meta.url)));
const COMMISSION = read("corpus/sales-commission.xlsx");
const { rec } = understand(COMMISSION, "sales-commission.xlsx");
const ds = decisions(rec);
const asIs = (d: Decision): Wording => ({ id: d.id, observed: d.observed, ask: d.ask, matters: d.matters, evidence: [d.evidence[0]] });

type Cell = string | number | { f: string; v: number };
/** A small workbook, invented here: a rating list combined row by row, and a visible result that depends on it. */
function calculator(): Uint8Array {
  const chain = [40, 30, 20, 10, 10].reduce<{ rows: Cell[][]; acc: number }>((x, r, i) => {
    const acc = i ? x.acc + (r * (100 - x.acc)) / 100 : r;
    x.rows.push([`Item ${i + 1}`, r, i ? { f: `C${i + 1}+B${i + 2}*(100-C${i + 1})/100`, v: acc } : { f: "B2", v: acc }]);
    return { rows: x.rows, acc };
  }, { rows: [["Condition", "Rating", "Combined"]], acc: 0 });
  const sheets: Record<string, Cell[][]> = { Steps: chain.rows, Result: [["Overall", { f: "Steps!C6", v: chain.acc }], ["Rounded", { f: "ROUND(B1,-1)", v: Math.round(chain.acc / 10) * 10 }]] };
  const cell = (c: Cell, ref: string) => (typeof c === "string" ? `<c r="${ref}" t="inlineStr"><is><t>${c}</t></is></c>` : typeof c === "number" ? `<c r="${ref}"><v>${c}</v></c>` : `<c r="${ref}"><f>${c.f}</f><v>${c.v}</v></c>`);
  const names = Object.keys(sheets), ns = "http://schemas.openxmlformats.org";
  const out: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<Types xmlns="${ns}/package/2006/content-types"/>`),
    "xl/workbook.xml": strToU8(`<workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<Relationships xmlns="${ns}/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`),
  };
  names.forEach((n, i) => { out[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(`<worksheet xmlns="${ns}/spreadsheetml/2006/main"><sheetData>${sheets[n].map((row, r) => `<row r="${r + 1}">${row.map((c, k) => cell(c, `${numToCol(k + 1)}${r + 1}`)).join("")}</row>`).join("")}</sheetData></worksheet>`); });
  return zipSync(out);
}

// ---- The checker ------------------------------------------------------------------------------------------------------

test("the checker compares numbers and cells whole: part of a longer one is not evidence", () => {
  const inp = { questions: [{ id: "q", impact: "material", question: "Jobs!L30: was 1850 typed over the calculated Overhead (0.22)?", why: "x", evidence: ["e"] }], evidence: [{ id: "e", where: "Jobs!L30", detail: "typed 7,001.50" }] };
  const says = (ask: string) => validate(inp, { questions: [{ ask, covers: ["q"], evidence: ["e"] }] }).rejected.flatMap((r) => r.reasons);
  assert.deepEqual(says("Is 1,850 right, or 22%, or 7001.5 on row 30?"), []);
  for (const bad of ["Is 5 right?", "Is 185 right?", "Is L3 right?", "Is 30 right?", "Is 22 right?", "Is 30% on this row?"]) assert.equal(says(bad).length, 1, bad);
});

test("SI's own words pass the check a model's must; the model is sent decisions and their evidence, not the workbook", () => {
  const r = checkWording(rec, ds, { decisions: ds.map(asIs) });
  assert.deepEqual(r.rejected.map((x) => [x.id, x.reasons]), []);
  assert.deepEqual(r.missing, []);
  const sent = JSON.stringify(wordingInput(rec, ds));
  const inv = inspect(COMMISSION, "sales-commission.xlsx");
  const emails = inv.sheets.flatMap((sh) => sh.cells).filter((c) => typeof c.value === "string" && /@/.test(c.value));
  assert.ok(emails.length > 3 && emails.every((c) => !sent.includes(String(c.value))), "records the decisions do not quote are not sent");
});

test("a rewording that invents, promises, steers, drops the subject or turns technical is refused, and says why", () => {
  const d = ds.find((x) => x.kind === "typed-over")!, ok = asIs(d);
  const why = (w: Partial<Wording>) => checkWording(rec, ds, { decisions: [{ ...ok, ...w }] }).rejected.flatMap((r) => r.reasons).join("; ");
  assert.equal(why({ observed: "Someone typed 2500 as the Total Payable for one record, where the usual sum gives 10572.5." }), "");
  assert.match(why({ observed: `${d.observed} That is a 40% cut.` }), /"40%"/);
  assert.match(why({ observed: `${d.observed} It was typed by Margaret.` }), /names "Margaret"/);
  assert.match(why({ observed: `${d.observed} This happened seven times.` }), /"seven"/);
  assert.match(why({ matters: "The application will recalculate it every night." }), /only SI states that/);
  assert.match(why({ matters: "We recommend keeping it." }), /steers/);
  assert.match(why({ observed: "Someone typed 2500 over a calculated figure.", ask: "Should the typed number stand?" }), /drops "Total Payable"/);
  assert.match(why({ observed: `${d.observed} See P19.` }), /P19/);
  assert.match(why({ observed: `${d.observed} It uses a VLOOKUP.` }), /VLOOKUP/);
  assert.match(why({ ask: "Should Total Payable stand? And who typed it?" }), /exactly one question/);
  assert.match(why({ ask: "How should the typed Total Payable be handled?" }), /choices do not answer/);
  assert.match(why({ ask: "Should the typed Total Payable stand, or be replaced?" }), /choices do not answer/);
  assert.match(why({ evidence: [ds.find((x) => x.kind === "duplicate-id")!.evidence[0]] }), /none of its questions cite/);
  assert.match(why({ evidence: [] }), /cites no evidence/);
  assert.match(why({ id: "made:up" }), /not a decision SI asked about/);
  assert.equal(checkWording(rec, ds, { decisions: [ok, ok] }).rejected.length, 1, "twice is refused");
  assert.equal(checkWording(rec, ds, null).missing.length, ds.length);
  assert.equal(parseWording("Here you go: {"), null);
  assert.equal(parseWording(`<think>hm {"a":1}</think>\n\`\`\`json\n{"decisions":[]}\n\`\`\``)?.decisions.length, 0, "a reasoning model's preamble and a fence are tolerated");
});

test("the same statement in other words passes, whoever wrote it; a changed meaning does not", () => {
  const d = ds.find((x) => x.kind === "not-calculated")!, about = d.about.join(" and "), typed = ds.find((x) => x.kind === "typed-over")!;
  const why = (w: Partial<Wording>, of = d) => checkWording(rec, ds, { decisions: [{ ...asIs(of), ...w }] }).rejected.flatMap((r) => r.reasons).join("; ");
  const says = (s: string) => why({ observed: `${about}: worked out by the spreadsheet itself, but ${s}` });
  for (const s of [
    "that could not be turned into rules the application can follow.", "SI could not translate this into instructions that the system could carry out.",
    "SI was unable to make this a rule the program can use.", "it couldn’t be captured as steps the new application can repeat.", "it can't be expressed as a calculation the app can run; it needs you.",
  ]) assert.equal(says(s), "", s);
  for (const [s, reason] of [
    ["this could not be kept, but it is now a rule the application can follow.", /only SI states that/],
    ["this could not be kept. It has become a rule the application can follow.", /only SI states that/],
    ["this could not be made a rule the application can follow yet.", /only SI states that/],
    ["this could not be turned into a rule the application can follow, so the application will ask you.", /only SI states that/],
    ["this was turned into a rule the application can follow.", /only SI states that/],
    ["this could not be read, though these will be turned into rules soon.", /promises what comes next/],
  ] as const) assert.match(says(s), reason, s);
  assert.match(why({ observed: `${typed.observed} It could not be turned into a rule the application can follow.` }, typed), /only SI states that/, "only where SI's draft says so itself");
  assert.match(why({ observed: `The spreadsheet works out ${about} by itself.` }), /leaves out what SI could not do/);
  assert.match(why({ ask: `You have agreed to fill in ${about} by hand: is that right?` }), /treats the decision as made/);
  assert.match(why({ matters: "If you say yes, nothing changes." }), /what an answer does/);
  assert.match(why({ matters: "The application will calculate them for you." }), /only SI states that/);
  assert.match(why({ observed: `${d.observed} This affects 40 people.` }), /"40"/);
  assert.match(why({ ask: `Should ${about} be typed by hand, calculated, or removed?` }), /choices do not answer/);
});

// ---- Through the backend ----------------------------------------------------------------------------------------------

let mode = "good", base = "", asked: { auth?: string; body: any }[] = [];
const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  let raw = ""; req.on("data", (c) => (raw += c)); req.on("end", () => {
    const body = JSON.parse(raw || "{}"); asked.push({ auth: req.headers.authorization, body });
    const error = (status: number, e: object) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify({ error: e })); };
    // What Token Factory answered on 2026-12-21, for these three.
    if (mode === "refused") return error(401, { message: `bad key ${KEY}` });
    if (mode === "no-credit") return error(402, { type: "insufficient_quota", message: "Payment Required: You have exhausted your budget.", code: "credit_balance_exhausted" });
    if (mode === "no-model") return error(404, { type: "invalid_request_error", message: `The model \`${body.model}\` does not exist.`, param: "model" });
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (x: unknown) => res.write(`data: ${typeof x === "string" ? x : JSON.stringify(x)}\n\n`);
    if (mode === "garbage-stream") { send("this is not json"); return res.end(); }
    if (mode === "dropped") { send({ choices: [{ delta: { content: "{\"dec" } }] }); return setTimeout(() => res.destroy(), 20); }
    const sent = JSON.parse(body.messages[1].content).decisions as any[];
    const text = mode === "prose" ? "Sure! Here are your questions." : JSON.stringify({ decisions: sent.map((d) => ({ id: d.id, observed: d.observed, ask: mode === "invents" ? "Is the 99.5% discount right?" : d.ask, matters: mode === "one-bad" && d.id.startsWith("typed-over") ? "The application will fix this for you." : `${d.matters} Please check.`, evidence: [d.evidence[0].id] })) });
    for (let i = 0; i < text.length; i += 4000) send({ choices: [{ delta: { content: text.slice(i, i + 4000) } }] });
    send({ choices: [{ delta: {}, finish_reason: mode === "cut-off" ? "length" : "stop" }] }); send({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 50 } }); send("[DONE]"); res.end();
  });
});
before(async () => { await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`; });
after(() => { server.close(); server.closeAllConnections(); });

async function project(bytes: Uint8Array) {
  const t = await createTestApp();
  const { id: tenant } = await t.provisionTenant("Acme", { id: "ada", roles: ["person"] });
  const ada = t.as({ id: "ada", roles: ["person"], displayName: "Ada" }, { tenant });
  const projectId = (await ada.mutation(api.projects.create, { name: "Book" })) as string;
  await ada.mutation(api.workbooks.upload, { projectId, name: "book.xlsx", base64: Buffer.from(bytes).toString("base64") });
  await t.runtime.runServices();
  const interview = async () => (await ada.query(api.interview.get, { projectId })) as any;
  const spec = async () => ((await ada.query(api.projects.get, { id: projectId })) as any).spec;
  const decide = (decisionId: string, choiceId: string, note?: string) => ada.mutation(api.interview.decide, { projectId, decisionId, choiceId, ...(note ? { note } : {}) });
  return { t, tenant, ada, projectId, interview, spec, decide };
}

test("a calculator SI cannot reproduce: two blocking decisions in plain words; waiting keeps it blocked, and so does a remark", async () => {
  const { t, ada, projectId, interview, spec, decide } = await project(calculator());
  try {
    const blocks = (await interview()).decisions.filter((d: any) => d.level === "blocks");
    assert.deepEqual(blocks.map((d: any) => d.kind).sort(), ["missing-results", "ordered"]);
    for (const d of blocks) assert.doesNotMatch(`${d.observed} ${d.ask} ${d.matters}`, /\b[A-Z]\d+\b|=|ROUND/);
    const shown = blocks.find((d: any) => d.kind === "missing-results"), chain = blocks.find((d: any) => d.kind === "ordered");
    assert.match(shown.observed, /Result works out 2 results .*including Overall/);
    assert.match(shown.observed, /build up from one row to the next/);
    const approve = async () => { const s = await spec(); return ada.mutation(api.approvals.approve, { projectId, specVersion: s.version, specDigest: s.digest, acceptAssumptions: true }); };
    await assert.rejects(approve(), { code: "FAILED_PRECONDITION" });
    // A remark on a blocking question used to clear it, whatever it said.
    await assert.rejects(ada.mutation(api.analysis.answer, { projectId, questionId: shown.findings[0].id, text: "not sure yet" }), { code: "INVALID_ARGUMENT" });
    await assert.rejects(decide(shown.id, "without", "not sure"), { code: "INVALID_ARGUMENT" });
    assert.equal((await spec()).blocking.length, 2);
    await decide(shown.id, "hold"); await decide(chain.id, "keep");
    assert.equal((await interview()).decisions.find((d: any) => d.id === shown.id).standing.state, "held");
    await assert.rejects(approve(), { code: "FAILED_PRECONDITION" }, "waiting is not an approval");
    await decide(shown.id, "without");
    assert.deepEqual((await spec()).blocking, []);
    assert.ok(await approve(), "both are now the owner's recorded decisions");
  } finally { await t.close(); }
});

test("a decision answers every finding behind it, once, and keeps what was asked, by whom, and on what evidence", async () => {
  const { t, tenant, ada, projectId, interview, spec, decide } = await project(COMMISSION);
  try {
    const before = await interview();
    assert.equal(before.wording, null);
    assert.ok(before.decisions.every((d: any) => d.wordedBy === "si" && d.standing.state === "open"));
    const dup = before.decisions.find((d: any) => d.kind === "duplicate-id");
    const v = (await spec()).version;
    await decide(dup.id, "same");
    assert.equal((await spec()).version, v + 1, "one decision, one new version");
    const now = (await interview()).decisions.find((d: any) => d.id === dup.id);
    assert.deepEqual([now.standing.state, now.standing.choice, now.standing.by.id], ["decided", "same", "ada"]);
    assert.equal(now.findings.length, 2);
    for (const q of now.findings) assert.deepEqual([q.answer.via.decision, q.answer.via.asked, q.answer.via.wordedBy, q.answer.via.chose], [dup.id, dup.ask, "si", "Entered twice"]);
    const hist = (await ada.query(api.projects.history, { id: projectId })) as any;
    const made = (hist.events ?? hist).find((e: any) => e.type === "decision.made");
    assert.deepEqual(made.data.evidence, dup.evidence);
    assert.equal(made.data.questions.length, 2);
    const rule = before.decisions.find((d: any) => d.kind === "not-calculated");
    await assert.rejects(decide(rule.id, "explain"), { code: "INVALID_ARGUMENT" }, "it needs the owner's words");
    await decide(rule.id, "explain", "Tier comes from attainment");
    const held = (await interview()).decisions.find((d: any) => d.id === rule.id);
    assert.deepEqual([held.standing.state, held.standing.choice, held.findings.length], ["held", "explain", 2]);
    for (const q of held.findings) assert.equal(q.answer.text, "Must be calculated: Tier comes from attainment", "the owner's explanation is kept, and the application waits");
    await assert.rejects(decide(dup.id, "nope"), { code: "INVALID_ARGUMENT" });
    await assert.rejects(decide("made:up", "same"), { code: "NOT_FOUND" });
    await t.tenancy!.provision({ tenantId: tenant, principal: { id: "vic", type: "user" }, role: "viewer" }, "test");
    const vic = t.as({ id: "vic", roles: ["person"] }, { tenant });
    assert.ok(await vic.query(api.interview.get, { projectId }));
    await assert.rejects(vic.mutation(api.interview.decide, { projectId, decisionId: dup.id, choiceId: "separate" }), { code: "FORBIDDEN" });
    await assert.rejects(vic.action(api.interview.reword, { projectId }), { code: "FORBIDDEN" }, "nor send anything to a model");
    await assert.rejects(ada.mutation({ __ref: "interview:record", name: "interview:record", kind: "mutation" } as never, {} as never), "a wording cannot be stored from outside");
  } finally { await t.close(); }
});

test("a model rewords, SI checks: the endpoint is on record, choices stay SI's, and any failure leaves SI's words usable", async () => {
  const { t, ada, projectId, interview, spec, decide } = await project(COMMISSION);
  try {
    await assert.rejects(ada.action(api.interview.reword, { projectId }), { code: "FAILED_PRECONDITION" }, "no model configured");
    assert.equal(((await ada.action(api.interview.provider, {})) as any).ready, false);
    const use = (endpoint: string) => t.runtime.models.select({ provider: "custom", model: "stand-in/model-1", endpoint, credentialRef: "credential-ref:standin" });
    await use(base);
    const own = (await interview()).decisions, digest = (await spec()).digest;

    // Every failure is recorded and named, and changes nothing.
    for (const [m, says] of [["refused", /refused the credential/], ["no-credit", /402|exhausted/], ["no-model", /does not exist/], ["garbage-stream", /not JSON/], ["dropped", /ended before/], ["cut-off", /did not finish/], ["prose", /could not be read/], ["invents", /None of what the model returned/]] as const) {
      mode = m;
      const r = (await ada.action(api.interview.reword, { projectId })) as any;
      assert.equal(r.status, "failed", m); assert.match(r.error, says, m);
      const at = await interview();
      assert.equal(at.wording.status, "failed");
      assert.ok(at.wording.model.generationId, `${m}: FeltKit's record of the attempt is named`);
      assert.deepEqual(at.decisions, own, `${m}: SI's own words, all of them`);
    }
    await use("http://127.0.0.1:1/v1");
    assert.match(((await ada.action(api.interview.reword, { projectId })) as any).error, /could not be reached/);
    await use(base);

    mode = "one-bad"; asked = [];
    const r = (await ada.action(api.interview.reword, { projectId })) as any;
    assert.deepEqual([r.status, r.accepted, r.rejected], ["worded", own.length - 1, 1]);
    const at = await interview();
    assert.equal(at.wording.model.endpoint, base, "the endpoint that answered");
    assert.deepEqual([at.wording.model.provider, at.wording.model.model, at.wording.model.inputTokens], ["custom", "stand-in/model-1", 100]);
    assert.match(at.wording.rejected[0].reasons.join(), /only SI states that/);
    for (const [i, d] of at.decisions.entries()) {
      assert.equal(d.wordedBy, d.kind === "typed-over" ? "si" : "model:custom/stand-in/model-1");
      assert.deepEqual([d.choices, d.ifUnanswered, d.evidence, d.own, d.level], [own[i].choices, own[i].ifUnanswered, own[i].evidence, own[i].own, own[i].level]);
    }
    assert.equal(asked[0].auth, `Bearer ${KEY}`);
    assert.equal((await spec()).digest, digest, "words change no specification");

    // The answer records whose words it was given to; a later failure does not take a good wording away.
    const d = at.decisions.find((x: any) => x.kind === "duplicate-id");
    await decide(d.id, "separate");
    mode = "no-credit"; await ada.action(api.interview.reword, { projectId });
    const after = (await interview()).decisions.find((x: any) => x.id === d.id);
    assert.equal(after.findings[0].answer.via.wordedBy, "model:custom/stand-in/model-1");
    assert.equal(after.wordedBy, "model:custom/stand-in/model-1");

    // The credential is nowhere SI keeps or shows anything, though the provider echoed it.
    const everything = JSON.stringify([await interview(), await ada.query(api.projects.history, { id: projectId })]);
    assert.ok(!everything.includes(KEY));
    // Deleting the project deletes the wordings with it.
    const removed = (await ada.mutation({ ...(api.projects as any).remove } as never, { id: projectId, confirm: "Book" } as never).catch(() => null)) as any;
    if (!removed) await ada.action(api.projects.destroy, { id: projectId, confirm: "Book" });
    await assert.rejects(interview(), { code: "NOT_FOUND" });
  } finally { await t.close(); }
});
