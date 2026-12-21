/**
 * The check that stands between a model's interview and the owner. Deterministic: no model is called here; the
 * corpus run (scripts/evaluate-assist.ts) is where a real model is measured.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ifUnanswered, parse, validate, type InterviewInput } from "../assist/interview.ts";

const inp: InterviewInput = {
  questions: [
    { id: "uq_a", impact: "material", question: "What does Tech Name mean?", why: "It could not be mapped.", evidence: ["ev_1"] },
    { id: "uq_b", impact: "minor", question: "Is 1.1 a fixed markup?", why: "A constant in a formula.", assumption: "Kept fixed at 1.1.", evidence: ["ev_2"] },
  ],
  evidence: [
    { id: "ev_1", where: "Schedule!N2:N21", detail: "=IFERROR(INDEX(Setup!$I$8:$I$11,MATCH(H2,Setup!$H$8:$H$11,0)),\"Unassigned\")" },
    { id: "ev_2", where: "Materials!I2", detail: "=H2*1.1" },
  ],
};

test("grounded questions pass; absolute and relative references name the same cell", () => {
  const r = validate(inp, { questions: [
    { ask: "Tech Name is looked up from Setup H8:I11 and shows \"Unassigned\" otherwise. What is it?", covers: ["uq_a"], evidence: ["ev_1"] },
    { ask: "Is the 1.1 on Materials a fixed markup?", covers: ["uq_b"], evidence: ["ev_2"] },
  ] });
  assert.equal(r.rejected.length, 0, JSON.stringify(r.rejected));
  assert.deepEqual(r.uncovered, []);
});

test("invented numbers, values, cells and ids are rejected, and what they covered stays uncovered", () => {
  const r = validate(inp, { questions: [
    { ask: "Is the 1.15 markup right?", covers: ["uq_b"], evidence: ["ev_2"] },
    { ask: "Should \"Pending\" techs show?", covers: ["uq_a"], evidence: ["ev_1"] },
    { ask: "What is in Setup Z99?", covers: ["uq_a"], evidence: ["ev_1"] },
    { ask: "Anything else?", covers: ["uq_zzz"], evidence: [] },
    { ask: "Tech Name?", covers: ["uq_a"], evidence: ["ev_2"] },
  ] });
  assert.equal(r.accepted.length, 0);
  const reasons = r.rejected.map((x) => x.reasons.join("; "));
  assert.match(reasons[0], /1\.15/);
  assert.match(reasons[1], /Pending/);
  assert.match(reasons[2], /Z99/);
  assert.match(reasons[3], /SI did not ask/);
  assert.match(reasons[4], /none of its questions cite/);
  assert.deepEqual(r.uncovered.sort(), ["uq_a", "uq_b"]);
  assert.equal(parse("not json"), null);
  assert.equal(validate(inp, null).uncovered.length, 2);
});

test("what happens if unanswered comes from SI's assumptions, not the model", () => {
  assert.equal(ifUnanswered(inp, { ask: "", covers: ["uq_b"], evidence: [] }), "Kept fixed at 1.1.");
  assert.equal(ifUnanswered(inp, { ask: "", covers: ["uq_a"], evidence: [] }), "Left open, and listed as an exception when you approve.");
  assert.match(ifUnanswered(inp, { ask: "", covers: ["uq_a", "uq_b"], evidence: [] }), /^Kept fixed at 1\.1\. 1 of these 2 are left open/);
});
