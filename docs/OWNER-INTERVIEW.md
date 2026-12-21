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

| | SI's questions | Decisions, no model | Existing model (`claude-opus-5-5`) | Nebius (`openai/gpt-oss-120b`) |
|---|---|---|---|---|
| Shown | 97 | 66, of which 22 need the owner | the same 66 | the same 66 |
| SI's questions covered | – | 97 of 97, none twice | unchanged by design | unchanged by design |
| Rewordings accepted | – | – | 63 of 66 | **none: HTTP 402, account out of credit** |
| Showing cells or formulas | 72 | 3 (customer codes) | 3 rejected rewordings fall back to SI's words | – |
| Time per workbook | – | under a second | 32–35 s | 0.7–0.9 s to the refusal |

Reading all 63 rewordings of an earlier run of the same configuration against SI's drafts (an engineering assessment;
**no owner has been asked**):

- **The grouping does the main work.** It needs no model.
- **The model adds context.** It names what a row is ("one invoice", "one stock movement"), and brings in the row's own
  note, such as "paid cash at counter - not banked yet" beside a balance typed as 0. SI's draft does not show that note.
- **It exposed a mistake in SI.** SI's draft said "that record" of client C999; the model said "some visits". The
  workbook has two. SI's draft was wrong, and is fixed and tested.
- **The check is stricter than it needs to be.** The rejections were true statements with a count SI had not written
  ("three roles"), and one question with a column named "Late?". That costs plainer wording, not correctness.
- **The check cannot catch a paraphrase that shifts the meaning** without adding a number, name or promise.

**Against the answer keys, the interview falls short.** The keys list 43 questions a person would ask. Read by hand, SI's
decisions raise about 5 of them (a duplicated SKU, a mistyped SKU, an unknown rep, status spellings, a customer without
terms) and touch 2 more (the 10% markup, plan PREM). The rest are about policy, such as "should overhead apply to
subcontractors?" or "are aging buckets measured from the invoice date or the due date?". Rewording cannot add them: SI
does not find them. "Covered: 100%" above means SI's own questions, not everything worth asking.

## Using Nebius Token Factory

Token Factory is a FeltKit provider configuration. No SI code names it.

```bash
npx feltkit model set --provider custom --model openai/gpt-oss-120b --endpoint https://api.tokenfactory.nebius.com/v1 --credential credential-ref:nebius
```

Give the server the key in its environment as `FELTKIT_CREDENTIAL_NEBIUS`, or store it with
`npx feltkit credential set credential-ref:nebius`. It is never written to SI's records; only the reference is.

| Checked | Against | Result |
|---|---|---|
| list models | **real** endpoint | HTTP 200, 24 models: the key is accepted |
| no key; wrong key | **real** endpoint | HTTP 401 |
| unknown model | **real** endpoint | HTTP 404 |
| generate, from the script and from SI's screen | **real** endpoint | **HTTP 402 `credit_balance_exhausted`.** Recorded; the owner's decisions are untouched |
| unreachable host | `*.invalid` | refused as unavailable |
| malformed, dropped, cut off, timed out, prose instead of JSON | local stand-in | refused; SI's words stand |

**No Nebius model has generated anything for SI yet.** Every SI step before and after the generation is exercised, with
another provider. Once the account has credit, run `scripts/provider-check.ts --live`, then `scripts/evaluate-wording.ts`.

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
