# The owner's interview

SI finds more questions than an owner should have to read. The Understanding screen shows them as decisions. Each has
what SI saw, one question, why it matters, the choices, and what each choice does. The cells and formulas are behind
"Where this comes from".

| Step | Who | Where |
|---|---|---|
| Find questions, with evidence | engine, deterministic | `engine/reconstruct.ts` |
| One decision per cause; choices and their consequences | deterministic | `assist/decisions.ts` |
| Plainer wording (optional) | a model, when a person asks for it | `assist/wording.ts`, `feltkit/interview.ts` |
| Check that wording against the evidence | deterministic | `checkWording`, `assist/interview.ts` `validate` |
| Decide | the owner | `interview.decide`: one new specification version, answering every question the decision covers |

A model may reword three sentences. It cannot add, drop, answer or merge a decision, or touch a choice or a
consequence. What it returns is checked; what fails is dropped, with its reasons, and SI's own words stand. The screen
marks AI wording and keeps SI's words beside it. Without a model everything works.

Consequences say what SI does today, including where it only records an answer. `tests/decisions.test.ts` applies every
choice, on every workbook in the repository, to the real specification and migration.

## Results (2026-12-21, five synthetic workbooks)

Full figures, rejections and examples: [evaluation/interview.md](evaluation/interview.md). To repeat, see the header of
`scripts/evaluate-wording.ts`.

**Without a model:** 97 questions become 66 decisions, 22 of which need the owner. Every one of SI's questions is
covered, none twice. Decisions showing cells or formulas fall from 72 to 3 (customer codes). A model changes none of
this; it only rewords.

| Model | Rewordings accepted | Per workbook | Notes |
|---|---|---|---|
| `claude-opus-5-5` (the existing configuration) | 63 of 66 | 31–37 s | |
| **Nebius `zai-org/GLM-5.4`** | **62 of 66** | 30–38 s | the one to use on Nebius |
| Nebius `openai/gpt-oss-120b` | 33 of 66 | 9–11 s | fast; often drops the subject or says what the application will do |
| Nebius `Qwen/Qwen3-30B-A3B-Instruct-2507` | 20 of 66 | 10–37 s | whole workbooks refused for unusable evidence references |
| Nebius `nvidia/Nemotron-3_5-Lightning` | 0 of 66 | 99–120 s | three timeouts, one cut off, one not JSON |

> **Five runs of each model have since been measured**, with cost: [INFERENCE-COST.md](INFERENCE-COST.md). They show a gap
> this single run hid. On the decisions that need the owner, GLM-5.4 is accepted 80% of the time and the existing model 97%.
> The checker has since been corrected and both measured again: [INFERENCE-COST-FOLLOWUP.md](INFERENCE-COST-FOLLOWUP.md).

One run each, with the same prompt; results vary between runs (`gpt-oss-120b` gave 38 and 33, GLM-5.4 61 and 62, with a
slightly stricter check the second time). Nemotron was run once, before that change. The prompt was not tuned for any
model.

All accepted rewordings from the existing model (one run) and GLM-5.4 (two runs) were read against SI's drafts. This is
an engineering assessment; **no owner has been asked**:

- **The grouping does the main work.** It needs no model.
- **The model adds context.** It names what a row is ("one invoice", "one stock movement"), and brings in the row's own
  note, such as "paid cash at counter - not banked yet" beside a balance typed as 0. SI's draft does not show that note.
- **It exposed a mistake in SI.** SI's draft said "that record" of client C999; the model said "some visits". The
  workbook has two. SI's draft was wrong, and is fixed and tested.
- **The check is stricter than it needs to be.** The rejections were true statements with a count SI had not written
  ("three roles"), and one question with a column named "Late?". That costs plainer wording, not correctness.
- **Reading found a hole in the check.** `gpt-oss-120b` asked "How should the system handle J-1021?" and "stay fixed, or
  might they need to change?" above choices that begin "Yes" and "No". Such questions are now refused, with a test.
- **The check cannot catch a paraphrase that shifts the meaning** without adding a number, name or promise. One small
  slip remains in GLM-5.4's accepted wording: "those Movements entries", where there is one.

**Against the answer keys, the interview falls short.** The keys list 43 questions a person would ask. Read by hand, SI's
decisions raise about 5 of them (a duplicated SKU, a mistyped SKU, an unknown rep, status spellings, a customer without
terms) and touch 2 more (the 10% markup, plan PREM). The rest are about policy, such as "should overhead apply to
subcontractors?" or "are aging buckets measured from the invoice date or the due date?". Rewording cannot add them: SI
does not find them. "Covered: 100%" above means SI's own questions, not everything worth asking.

## Using Nebius Token Factory

Token Factory is a FeltKit provider configuration. No SI code names it.

```bash
npx feltkit model set --provider custom --model zai-org/GLM-5.4 --endpoint https://api.tokenfactory.nebius.com/v1 --credential credential-ref:nebius
```

Give the server the key in its environment as `FELTKIT_CREDENTIAL_NEBIUS`, or store it with
`npx feltkit credential set credential-ref:nebius`. It is never written to SI's records; only the reference is.

| Checked | Against | Result |
|---|---|---|
| list models | **real** endpoint | HTTP 200, 24 models: the key is accepted |
| no key; wrong key | **real** endpoint | HTTP 401 |
| unknown model | **real** endpoint | HTTP 404 |
| generate, from the scripts | **real** endpoint | works: GLM-5.4 and `gpt-oss-120b` answer the live check |
| reword, from SI's own screen in a browser | **real** endpoint | GLM-5.4: 13 of 13 accepted; earlier answers untouched |
| generate with no credit on the account | **real** endpoint | HTTP 402: recorded, explained to the owner, decisions untouched |
| unreachable host | `*.invalid` | refused as unavailable |
| malformed, dropped, cut off, timed out, prose instead of JSON | local stand-in | refused; SI's words stand |

`node scripts/provider-check.ts --live` repeats the endpoint checks. It passes a generation only if the model finished
and said something.

## Before real customers' data

Rewording sends the decisions, and the cell contents they quote, to the configured provider. Nothing is sent until a
person confirms. Whether customers' data may go to a given provider is a decision still to be made.

## Known limits

- These answers are recorded but not carried out, and the screen says so: adding a missing entry to a list, supplying a
  rule SI could not translate, removing an exact repeat that has no identifier.
- "Entered twice" for one repeated identifier applies to every repeated identifier in the workbook, so it is one decision.
- A calculated column SI cannot translate becomes a typed field. That is asked, but does not block approval.
- Decisions are matched to engine questions by their text, because an `Unknown` has no kind. A question that is not
  recognised is shown in SI's own words.
