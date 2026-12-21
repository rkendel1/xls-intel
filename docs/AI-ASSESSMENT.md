# AI and EVE in Spreadsheet Intelligence: an evidence-based assessment

> **Update, 2026-12-21.** The step this document calls next has been taken: the deterministic grouping is now worded and
> on the Understanding screen. A model may reword those decisions, only when a person asks, and only through a check.
> It decides nothing. See [OWNER-INTERVIEW.md](OWNER-INTERVIEW.md). The question counts below predate SI's current
> grouping of causes. What follows is the assessment as it was written.

**Conclusion: no model is in SI's product path. One bounded experiment was run, on the synthetic corpus only (the
owner interview, below). The model cuts SI's 151 open questions to 61. A plain deterministic grouping cuts them to 35.
So the model's contribution is wording, not fewer questions, and that has not yet been tested with a real owner. It is
not wired into SI.**

On the five-workbook corpus (`docs/evaluation/`), every miss falls into one of three groups:

- Most misses have a deterministic cause and a deterministic fix. This round fixed many of them with rules, not
  models. Data issues surfaced rose from 27 to 44 of 62, and modelled calculations from 41 to 113 of 170.
- A small residue needs judgement. Examples: are two customers with different names the same business? Is a blank
  "Approved by" on a pending order normal?
- One measured gap is about customer experience: SI asks too many questions (15–57 per workbook, against 8–9 in the
  answer keys). That is where a language model could help.

None of these is a reason to put a model in the path that produces the specification, the migration or the
verification.

## What stays deterministic, and why

These carry the product's correctness claims, and each has evidence behind it:

- parsing and safe reading;
- formula evaluation and recalculation;
- validation;
- provenance (evidence IDs on every finding);
- the approval of an exact specification version;
- versioning and change requests;
- migration;
- generation, type-checking, building and testing;
- deployment;
- verification.

On the corpus:

- **Recalculation:** 2,039 of the 2,101 formula cells that could be checked agree with the saved values. 233 more cells depend on
  today's date and agree as of the file's save time. The remaining 62 are cells where the saved value is LibreOffice's
  `#NAME?` for `XLOOKUP` (see `compatibility-matrix.md`).
- **Generated applications:** all five pass the factory's own verification. Every difference is named and has a
  reason.

A model in any of these steps would replace a checkable result with one that has to be checked. The verification step
exists because "the application computes what the workbook computed" must be provable, and it is.

## The misses, by cause

Figures are from `docs/evaluation/results.json` after this round's changes. A "miss" is an answer-key item scored ✖ or
◐.

| Area | Misses | Cause | Deterministic fix? | Would a model help? |
|---|---|---|---|---|
| Calculations | 57 | 48 recompute correctly but are single cells outside any record table or report (dashboard figures, cells reading `Setup` tables not yet recognised as tables); 7 are date-dependent; 2 are `XLOOKUP` cells whose saved value is LibreOffice's `#NAME?` | Yes: model labelled figures that reference recognised tables; recognise side-by-side lookup tables (below) | No: the formula already says exactly what the figure is |
| Parameters | 12 | Labelled values that are neither named ranges nor in a key/value block SI recognises (for example, `Plan Rates!F7:F9` beside a table) | Yes: labelled cells beside a table | No |
| Hidden content | 8 | Inspection does not read row and column `hidden` attributes | Yes: read them from the sheet XML | No |
| Relationships | 8 | Most point at tables SI did not find (below). Others are references through a text name with a stray full stop, or a "Reference" column that can point at several tables | Mostly yes; the multi-target "Reference" column needs a person | Marginally: a model could *suggest* the target; the owner must confirm |
| Entities | 6 | Lookup tables sharing a sheet with settings, or two tables side by side on one sheet (`Settings`, `Setup`, `Plan Rates`) | Yes: split regions at blank columns, and treat a header row below key/value rows as a table | No |
| Workflows | 5 | Status columns with no validation list, so the order of steps is unknown. Two are derived statuses, correctly not workflows | Order: no. The workbook does not record it | It could *propose* an order from the words ("Draft, Sent, Received"); a person confirms |
| Overrides | 4 | One value typed in a lookup column, or one row with a different formula | Yes: per-row formula comparison | No |
| Data issues | 18 | Near-duplicates under different names (same email or address); conventional blanks ("Approved by" blank on pending orders); a constant typed in place of a named setting; consequences that span two sheets | Partly: same email or address is a deterministic candidate rule; constant-equals-setting is deterministic | Yes, narrowly: judging whether candidates are the same business, and explaining a blank convention, as *questions* for the owner |
| Questions asked | 15–57 per workbook (keys list 8–9) | One question per instance: every text number, text date, spelling and constant is asked separately | Partly: group by rule and sheet | Yes: turning many evidence-backed questions into a short, plain-language interview |

## Where a model would genuinely add value

All three uses below are interpretation and wording over evidence SI has already extracted. None of them is new
fact-finding.

1. **The owner interview.** Group and word open questions so a business owner answers a handful, not 57. Each
   answer still resolves the underlying, deterministic questions.
2. **Business language.** A purpose statement and names for record types and fields ("Commission Calc" →
   "Quarterly commission"), offered as suggestions.
3. **Proposals where the workbook is silent.** The order of a status list, or whether two near-duplicate customers are
   one business. These are offered as INFERRED or PROPOSED, never OBSERVED.

These are the conditions under which it would be built:

- **Input** is evidence records (IDs, cell references, values already shown to the user), never the raw file.
- **Output** is a list of suggestions, each citing evidence IDs.
- **Deterministic validation rejects** any suggestion that:
  - cites an ID that does not exist;
  - quotes a number, value or name that is not in the cited evidence;
  - claims OBSERVED.
- **Nothing a model says changes the specification.** A suggestion becomes a change only when a person accepts it,
  and that goes through the same change request and version approval as any other.
- **Recorded.** Every generation's provider, model and outcome is kept with the project and deleted with it.
- **Evaluated before release.** The run is repeated on the corpus against the deterministic baseline in this folder.
  It must cut the number of questions while still covering the answer keys' ambiguities, and the validator must reject
  0 claims.

## The real FeltKit and EVE interfaces (investigated, not assumed)

| Interface | What it is (source) | Fit for SI |
|---|---|---|
| `app.action` plus `ctx.model.generate` | A server-side function that may call the environment's model. Each generation is a durable chain in FeltDB (requested → running → completed / failed / cancelled / interrupted). The provider comes from AppPort Services Intelligence or a Resolver reference. OpenAI-compatible and Anthropic protocols. (`@feltdb/feltkit` `docs/GENERATION.md`) | **The right seam** for the three uses above. SI already declares `services.intelligence: true` (`feltkit/app.ts`) but calls no model. Actions are refused by `feltkit build --target appboundry`; that does not matter here, because the suggestions belong to SI (which runs on the FeltKit server), not to generated applications |
| `app.agent(name, { handler \| instructions + tools \| project })` | Native agents: a deterministic handler, an in-process reasoning agent whose tool calls become proposals a person approves, or a `project` agent on the agent runtime. (`docs/NATIVE-AGENTS.md`) | Not needed for suggestions. It becomes relevant if an agent ever operates SI's lifecycle on someone's behalf, and then only through proposals and approvals |
| EVE (`eve` = `@appport/eve` 2.2.0) and `@appport/eve-world-feltdb` 0.3.0 | A framework for durable backend agents, plus its workflow "World" stored in FeltDB. FeltKit's `docs/EVE-COMPOSITION.md`: "Status: Phase 0 (investigation) … nothing here is implemented yet" | Do not build on it yet. `project` agents are FeltKit's stated direction for new reasoning agents, so the evidence-in, suggestions-out contract above should move onto it unchanged once composition ships |
| "Org EVE" | Nothing by that name exists in the installed packages or their documentation | Not assessed. Naming it as an interface would be inventing one |

## The experiment: the owner interview

Run on 2026-12-21 with `claude-opus-5-5` (the Bench Anthropic key the user supplied), through AppPort Services'
`streamGeneration`, the code FeltKit's `ctx.model.generate` uses. To repeat it:

```bash
NODE_USE_ENV_PROXY=1 node scripts/evaluate-assist.ts
```

The key is read from `BENCH_API_KEY` and never written. Outputs: `docs/evaluation/assist-interview.md` (every interview
question, every rejection) and `assist-results.json`.

- **Sent:** SI's open questions and the evidence records they cite, for the five synthetic workbooks. Never a workbook,
  never customer data.
- **Asked:** group the questions into a short interview in business language. Each SI question is covered exactly
  once. Cite only the covered questions' evidence. Add no number, cell, value or fact.
- **Checked deterministically** (`assist/interview.ts` `validate`, `tests/assist.test.ts`). An interview question is
  rejected if it:
  - covers a question SI did not ask;
  - cites evidence that does not exist or does not belong to the questions it covers;
  - quotes a number, cell reference or quoted value that is not in them.

  A rejected question is not shown, and the SI questions it covered are asked in SI's own words.

Final run, after the two fixes described below:

| Workbook | SI questions | Deterministic grouping | Model interview (accepted / proposed) | SI questions covered | Time |
|---|---|---|---|---|---|
| job-costing | 18 | 8 | 14 / 14 | 18 of 18 | 20 s |
| inventory-purchasing | 39 | 9 | 12 / 13 | 38 of 39 | 20 s |
| service-scheduling | 22 | 6 | 12 / 12 | 22 of 22 | 21 s |
| sales-commission | 57 | 7 | 14 / 14 | 57 of 57 | 30 s |
| ar-payments | 15 | 5 | 9 / 9 | 15 of 15 | 12 s |
| **Total** | **151** | **35** | **61 / 62** | **150 of 151** | |

**Cost:** about 36,000 input and 11,000 output tokens for the five workbooks, roughly $0.37 at list price.

**What the evidence shows:**

- **Fewer questions: the model is not the best tool.** A deterministic rule (one question per table, record type or
  sheet) gives 35 questions. The model gives 61. The model's questions are concrete and readable, for example: "Deals
  rows 24 and 25 are identical, both with Deal ID "D-26023". Is this one deal entered twice?". The deterministic
  groups are only counted; they are not yet worded as questions. That comparison is the honest next step, not a
  model.
- **It does not find the answer keys' deeper questions,** and is not meant to. Questions such as "should overhead apply to
  subcontractors?" or "is Date week-commencing?" are not among SI's questions, so no interview built from SI's
  questions contains them. Coverage of the keys is exactly SI's.
- **It is not stable run to run.** The same input gave job-costing interviews of 12, 15, 12 and 14 questions in four
  runs. Any product use needs the output stored with its version, not regenerated.
- **The validator caught real problems:**
  - one correct rejection: "November has only 30 days". True, but not in the evidence, so it was rejected.
  - one false rejection, which was fixed: the model wrote `H8:I11` where the evidence said `$H$8:$H$11`, the same cells.
    References are now compared without `$`, with a test.
- **The validator missed one real problem, found by reading the output.** The model's "if unanswered" line for the
  question covering 25 `#NAME?` cells said "the item names are left unresolved". SI records no default for those
  questions, and the generated app actually computes the lookup and marks the difference for review. That is a wrong
  statement with no number or cell in it, so it could not be caught by grounding. It was 1 of 62 lines.

  The fix is in the design, not the check: the model no longer writes that line. It is now SI's recorded assumption for
  the covered questions, or "left open, and listed as an exception when you approve" (`ifUnanswered`, tested). This is
  the general lesson: anything that states what the system will do must come from the system's state, not from a
  model.
- **What remains unchecked:** a paraphrase can still change a question's meaning without adding a number or value.
  Only a person reading it, or the owner answering it, catches that.

**Decision: not wired into SI.** Wiring it in would be an `app.action` calling `ctx.model.generate`, storing the
accepted interview with the reconstruction version, and showing it on the Understanding screen instead of the raw
list. Three things should come first:

1. Word the deterministic grouping (35 questions) and compare the two with real owners.
2. Decide on the data-processing terms for sending customer evidence to a provider.
3. Repeat this run on real, consented workbooks.

The harness, validator and design are ready for that.

## What was not done, and why

- **No model in the specification, migration or verification path,** for the reasons above.
- **No experiment on customer data.** Sending evidence from a customer's workbook to a third-party provider is a
  customer data-processing decision. The experiment used only the synthetic corpus.
- Business-language naming and proposals where the workbook is silent (uses 2 and 3 above) were not tried. The
  interview was the use with a measured gap and a baseline to compare against.
