# AI and EVE in Spreadsheet Intelligence: an evidence-based assessment

**Conclusion: no model was added in this round. No model has been called on any workbook, the synthetic corpus
included.**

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

## What was not done, and why

- **No experiment with a model was run.** The measured gaps that block correctness are deterministic, and this round
  closed many of them that way. The one gap where a model would help (too many questions) needs the interview design
  above before it can be measured fairly.
- **Provider credentials are present in this environment, but SI does not use them.** Sending even
  synthetic-workbook evidence to a third-party provider is a decision for the product owner. For customer workbooks,
  it is also a customer data-processing decision.
- The experiment protocol is defined above, and the harness (`scripts/evaluate-corpus.ts`) provides the baseline to
  compare against.
