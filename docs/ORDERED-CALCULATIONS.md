# Calculations that depend on the order of records

Status: **proposal plus a first, bounded implementation** (branch `claude/ordered-calculations`, from `450ddf8`).
This document answers the engineering brief "SI / Nebius N1". It says what is implemented and tested here, what is
only proposed, and what could not be checked and why. Nothing in it is a claim that the VA Calculator works.

The VA Calculator workbook was measured in this session from a temporary copy outside the repository (the Google
Sheets link the owner gave, exported as .xlsx). Nothing from it is committed: this document records structure, counts,
cell roles and match results, never the ratings, combined values or sentences it holds. The copy measured here has
1,973 formulas, against 1,963 in the earlier session's report, so it is not the same file as that report's, and the two
sets of numbers are kept apart below. The historical PDF of earlier results was **not seen** and is not used as
evidence for anything here.

---

## 1. Calculation gap report

### What SI computes today

A specification entity computes each record from its own fields, named settings, exact lookups into another table, and
totals over a table filtered by tests (`engine/runtime.ts`: `field`, `param`, `lookup`, `agg`). Reports compute cells
from those. Each record is computed **independently of every other record's position**. Nothing carries a value from
one record to the next, and nothing orders records.

### The VA workbook, measured (OBSERVED unless marked)

Three sheets: *Disability and Rating* (visible; 44 formulas; an input table of 9 conditions), *Math (No Touchy)*
(hidden; 1,875 formulas) and *Tables (No Touchy)* (hidden; 54 formulas; a combined-ratings table).

**The export.** It is a Google Sheets export of an uploaded .xlsx, a form SI did not recognise before this session: no
`DUMMYFUNCTION` wrappers, function names in lower case, a Mac VML namespace on the workbook and no `docProps/app.xml`.
Spills that succeeded are stored as array formulas (`<f t="array" ref="J3:J51">`). Spills that were blocked are plain
formulas whose saved value is the text `#REF!`, with typed constants in the area the spill would cover.
Before the fixes below, SI read it as an Excel file. `SORT(…, -1)` then gave `#VALUE!` (Excel rejects that
`is_ascending` value; Google treats -1 as TRUE), and errors saved as text were compared as text. The result: 1,636 of
1,973 formulas matched, and **no blocking question was raised**. SI would have generated a four-field data-entry
application with no calculation at all, which is the silent, incomplete app the brief forbids.

| Measure (this branch) | Result |
|---|---|
| Producer | Google Sheets, from its export signature (75 lower-case formulas) |
| Formulas reproduced | **1,965 of 1,973** |
| The 8 that differ | `Math!AF3…AM3`: saved `#REF!`; the formula gives a sorted list |
| Spilled values reproduced (10 sorting anchors) | **477 of 477** |
| Blocked spills | AF3 (47 cells), AG3 (46), AH3 (45), AI3 (44), AJ3 (8), AK3 (9), AL3 (10), AM3 (11). The typed values in each area equal what the formula would spill |
| The 327 differences in the earlier report | the dependents of these blocked spills, misread while errors were compared as text |
| Questions | 4: one **critical** (below), the blocked spill (material), two conditions with no bilateral value (material), roles (material) |
| Approval through the real backend | refused while the critical question is open; still refused after the answer "Hold" (`tests/ordered.test.ts`, run on the local copy with `SI_LOCAL_WORKBOOK`) |

The critical question: *Disability and Rating* shows 44 results the application would not calculate: G2 (Upper
Extremities Eligible For Bilateral Factor?), H2, I2 (Bilateral Factor), J2, K2, G6 (Overall Rating), H6 (Rounded
Rating), G10 and 36 more. SI traces them to values carried from row to row in *Math* (columns M, O, S, AN–AU),
n-th-largest lists (G, W), sorting (J, Q, AF–AM) and a row-to-row column in *Tables* (C).

**The calculation, as the formulas show it** (OBSERVED from the formulas; the business meaning is INFERRED):

| Stage | Where | What the formulas do |
|---|---|---|
| Split | Math F, I | conditions eligible for the bilateral factor vs the rest |
| Order | Math G (`LARGE` by row), J (`SORT`, descending) | each list in descending order |
| Combine the bilateral list | Math M | a fold down the rows: each step looks the accumulator and the next rating up in the combined-ratings table (`VLOOKUP` with column `rating/10+1`) |
| Bilateral factor | Math O3 | the folded value plus `ROUND(value × 0.1, 0)`, with a cap |
| Combine the rest | Math O | a second fold over the other list, **starting from** the bilateral result |
| Result and rounding | Disability and Rating G6, H6 | `MAX` of the fold; `ROUND(…, -1)` |
| Without the factor | Math Q–S | the same fold over all conditions, for comparison |
| "Should the factor be disabled?" | Math T/U, AF–AU, BF/BH | for k = 1…4: take the k smallest bilateral items out, move them into the other list, re-sort both (AF–AM), fold again with arithmetic steps `ROUND(acc + (100 − acc) × r / 100, 0)` (AN–AU), compare |
| Explanation text | Disability and Rating G10, I13… | sentences assembled from each fold step |

The workbook uses two different combining implementations: the table lookup (M, O, S) and rounded arithmetic (AN–AU).
The sheet itself records a known error: two bilateral conditions on the same side (both upper or both lower) do not
activate the factor.

**Four kinds of evidence, kept apart**

| Kind | What it says here | Used as |
|---|---|---|
| The current, broken state | AF3…AM3 saved `#REF!`; J2 and K2 (which read them) show `#REF!` | OBSERVED. Not repaired by SI |
| Intended behaviour | If the spill areas were clear, the formulas reach a fixed point after 7 passes. Only J2 and K2 change (to "No" and "None"); G6, H6, I2, G10 and the explanation text are unchanged | INFERRED (a what-if recomputation outside the repository). Offered to the owner as a question, never applied |
| The historical PDF | not seen | not used |
| SI's independent values | 1,965 of 1,973 formulas and 477 of 477 spilled values reproduced | OBSERVED by recomputation |

A hand check against the public rule (38 CFR 4.25–4.26, applied step by step with the table's rounding) agrees with
the workbook's result for this workbook's inputs. That is INFERRED and not authority. Combining without stepwise
rounding gives a different rounded result for the same inputs, so the step rounding is part of the calculation, not a
detail.

Public context (INFERRED from 38 CFR 4.25–4.26, **not** from the workbook): ratings are combined in descending
order as `combined = c + r × (100 − c) / 100`. Paired extremities are combined first, 10% of that value is added, and the
result enters the list as one rating. The final value is rounded to the nearest 10. This is listed only to show the
*shape* of the calculation. SI must not encode it: per the brief, no VA rules are hard-coded, and nothing in this
branch does.

### What this branch changes

| Change | Where | Status |
|---|---|---|
| `SORT` (Excel and Google Sheets argument semantics) and `SORTBY` (Excel) | `engine/calc.ts` | implemented, unit-tested |
| The evaluator knows the producer: a Google Sheets export is evaluated with Google's `SORT` arguments (`is_ascending`, so `-1` is TRUE there and descending in Excel) | `Resolver.dialect`, `workbookResolver` | implemented, tested |
| Every value a Google formula spilled is checked against the recomputed array; a cell that blocks the spill is marked (`#REF!` is the sheet's broken state, kept apart from what the formula gives) | `inspect.ts` `checkSpill`, `recompute.spills` | implemented, tested |
| Order-dependent formulas are refused with a **critical** question, never kept silently as typed values: a value read from another row of the same table, a range anchored at one end (`SUM($B$2:B2)`), SORT/SORTBY/SORTN/RANK, LARGE/SMALL with a row-varying position, a read of a sorted spill | `reconstruct.ts` `orderedDependency` | implemented, tested |
| **Bug fixed:** a running total `SUM($B$2:B2)` was translated as the row's own field (`SUM(Amount)`), because at the example row the range is one cell. It is now refused as a running calculation | `reconstruct.ts` `tr` | fixed, tested |
| Answering "Hold the application…" keeps the question blocking (`Unknown.holds`); answering "Keep the values" resolves it as a recorded decision | `model.ts`, `spec.ts` | implemented, tested |

Before this branch, a column like `Combined = C2 + B3*(100-C2)/100` became a **material** unknown with the assumption
"Kept as an input field". Material assumptions are applied automatically, so the application was generated with the
column as plain stored numbers that nothing recalculates. That is the silent, incomplete app the brief forbids.

---

## 2. Capability proposal (not implemented)

**The smallest general representation** that covers running totals, sequential combination, ranking and a
pre-combined subgroup is an *ordered fold over a filtered, ordered set of records*:

```
{ k: "fold",
  entity, where: [tests],                // which records (as agg.where)
  orderBy: [{ expr, desc }],             // stable; blanks last (the SORT semantics above)
  init: expr,                            // the accumulator's starting value
  step: expr over { acc, record fields },// one record at a time
  result?: expr over { acc } }           // e.g. ROUND(acc, -1)
```

plus one composition: a fold's result may **enter another fold's input as one item** (the bilateral subgroup). This
covers a running total (step `acc + amount`), a sequential combine (`acc + r*(100-acc)/100`), "n-th largest"
(an ordered list, read by position) and a subgroup combined first.

Alternatives compared:

| Option | What it is | For | Against |
|---|---|---|---|
| A. Ordered fold (above) | one new spec node and runtime resolver | small; owner-readable ("in descending order, combine each into the total"); verifiable by recomputation | the subgroup needs the composition rule |
| B. Table pipeline (filter → map → sort → fold) | a small transformation algebra | general | larger contract; more than the evidence asks for |
| C. Cell-graph replay | embed the workbook's cells and evaluate them as a grid | exact by construction; `calc.ts` already does it for verification | not a business rule; ties the app to the sheet layout; nobody can change it |
| D. Hard-coded VA calculator | — | — | forbidden by the brief; not general |

**Is A sufficient for the VA workbook? Partly, and not without three additions** (determined from the measurements
above):

| VA stage | A as proposed | Needed |
|---|---|---|
| Combine a sorted list (M, O, S) | yes: order by rating descending, step over `acc` and the record | the step must look up a **2-D table with a computed column** (`VLOOKUP(acc, table, rating/10+1)`); the translator does not translate a variable column index today |
| Bilateral result entering the second chain | the proposal said "enters as one item" | simpler and exact: the second fold's **`init` is another fold's result** (O starts from O3) |
| Bilateral factor and final rounding | `result` expression | yes: `result` over `acc` (`acc + ROUND(acc×0.1,0)`, cap; `ROUND(…,-1)`) |
| Ordering | `orderBy` | yes; `LARGE`-by-row and `SORT` both reduce to "descending, stable" |
| "Should the factor be disabled?" (T/U, AF–AU) | **no** | list operations: filter, drop the k smallest, concatenate, re-sort; then fold. That is option B in a small form (B-lite) |
| Explanation text (G10, I13…) | **no** | read access to a fold's steps (the intermediate accumulators), not just its result |
| The sheet's noted error (same-side pairs) | not a representation question | an owner decision; SI must not repair it silently |

**Recommendation:** A with `init` from another fold, a table-lookup step and `result`. That is enough for the overall
rating, the bilateral factor and the rounded rating, each with every intermediate compared against the workbook's.
The disable-the-factor scenarios and the explanation text need B-lite and step access. Until they exist they stay
behind the critical question ("Build without these results" or "Hold"), never as typed values. Option C stays what it is
today: the *verification oracle* (SI's recompute), never the application's calculation.

**What SI can represent, and what it refuses:**

- Represents (today): per-record rules, lookups, filtered totals, report cells, and now SORT/SORTBY *for verification
  of the workbook*. Sorted arrays are **not** a spec value: SORT does not reach a generated application, because the
  translator refuses functions over ranges.
- Refuses with a critical question (today): every order-dependent pattern listed above.
- Must refuse even after A exists: a fold whose order the workbook does not determine (ties with no rule, a manual
  sort the sheet only records as typed order); a step that reads more than the accumulator and the current record;
  approximate or iterative calculation (circular references with iteration on); anything only a macro does.

## 3. Evidence plan

Each value in an ordered calculation is labelled the way SI labels everything else:

- **OBSERVED**: the formula text, the saved values, the spilled values Google exported, and which cells block a spill
  (`recompute.spills.differ[].blocked`).
- **INFERRED** (with confidence and basis): that a column is a fold; its order key and step, derived from the formula
  and confirmed by recomputing *every* intermediate row against the saved values.
- **PROPOSED** (owner approval): any repair. "The SORT in Hidden!A1 cannot spill; clear B5 and the chain computes X" is
  a proposal, never applied by default.
- **Unknown**: a critical question until the representation exists *and* every intermediate reproduces.

A fold is accepted only if all intermediates match the workbook (or match the recomputation when the workbook's own
state is broken, which is then shown as such). A final total that matches is not enough.

## 4. Owner interview proposal

- Keep the 413 → 4 grouping (`differenceGroups`, one question per cause). The new order question is one per
  column, not per cell.
- The interview model (`assist/interview.ts`) only rewords and groups questions SI has already raised. `validate`
  rejects any interview question that covers unknown ids, cites evidence the questions do not, or quotes a number or
  cell that is not in them. Its output never resolves a question: answers still go through `buildSpec` answers,
  change requests and approvals.
- A critical order question has two answers. "Keep the values as they are; they are not recalculated" becomes a
  recorded decision. "Hold the application until this calculation is reproduced" keeps approval blocked. There is no
  model in the specification, calculation, migration or verification path, and this branch adds none.
- Not done: running the interview on the VA questions. The workbook's questions now exist (four, above); a provider
  credential does not.

## 5. Nebius integration report

> **Update, 2026-12-21.** A key is now configured. The real endpoint accepts it (24 models listed) and returns 404 for an
> unknown model, but refuses to generate: HTTP 402, the account is out of credit. So a real generation is still
> unverified, and Nebius integration still must not be claimed. Current status and setup:
> [OWNER-INTERVIEW.md](OWNER-INTERVIEW.md#using-nebius-token-factory).

Nebius Token Factory is treated as **a provider configuration, not a dependency**. SI calls models only through
AppPort Services' `streamGeneration`, the code FeltKit's `ctx.model.generate` runs. That path takes a protocol (OpenAI
chat completions or Anthropic), an endpoint, a model and a credential. Token Factory is OpenAI-compatible
(`https://api.tokenfactory.nebius.com/v1`). No code names Nebius. It is selected by `SI_ASSIST_PROTOCOL=openai`,
`SI_ASSIST_ENDPOINT` and `ASSIST_MODEL`.

Verified in this session (`node scripts/provider-check.ts`, 7/7):

| Check | Against | Result |
|---|---|---|
| no credential | the **real** Token Factory endpoint | `credential_refused` (HTTP 401) |
| wrong credential | the **real** Token Factory endpoint | `credential_refused` (HTTP 401) |
| unreachable host | `*.invalid` | `unavailable` (ENOTFOUND) |
| a stream that is not JSON | local stand-in | `malformed` |
| no answer within the timeout | local stand-in | `timeout` |
| unknown model | local stand-in returning 404 | `provider_error` |
| unknown protocol | — | `unknown_protocol` |

Each line records protocol, endpoint and model. `scripts/evaluate-assist.ts` now takes the same configuration and
writes protocol, endpoint and model into every result.

**Not verified, and why:** an authenticated generation, the real response to an unknown model, model compatibility,
and the interview's quality on Token Factory models. No credential was available. The key that was pasted into the
conversation was not used and must be revoked. Once a key is saved as a network secret for
`api.tokenfactory.nebius.com` (Authorization: Bearer), run:

```bash
SI_ASSIST_MODEL=<model id> SI_ASSIST_KEY=placeholder node scripts/provider-check.ts --live
```

Then run `evaluate-assist.ts` with the same configuration. **Nebius integration must not be claimed until that has run.**

When no provider works, SI keeps working. The full test suite (56/56), the corpus analysis and the shape matrix ran in
this session with no model configured. The interview is optional: without it, SI's own questions stand as they are.

## 6. Test plan

| Test | Where | Status |
|---|---|---|
| SORT/SORTBY semantics: stability, blanks last, both dialects, key ranges, by_col, errors | `tests/ordered.test.ts` | passing |
| Google SORT recomputed; spilled values checked | `tests/ordered.test.ts` | passing |
| Blocked spill: saved `#REF!` vs computed, blocking cells marked | `tests/ordered.test.ts` | passing |
| Sequential chain refused as critical; Hold keeps blocking; Keep is a recorded decision | `tests/ordered.test.ts` | passing |
| Running total and n-th-largest refused; ordinary row formula still translated | `tests/ordered.test.ts` | passing |
| Google export signature; array formulas; errors saved as text read as errors | `tests/ordered.test.ts` | passing |
| A shown result SI cannot model blocks approval (engine and real backend; Hold keeps it blocked) | `tests/ordered.test.ts` | passing |
| Regression: full suite | `npm test` | 58/58 |
| Regression: corpus analysis | `scripts/evaluate-corpus.ts --no-deploy` | proven counts unchanged; **each workbook now raises one more question, and it is critical** (see below) |
| Regression: shape matrix (generate, build, deploy locally, verify) | `scripts/shape-matrix.ts` | MATRIX OK; `shapes.json` identical to `450ddf8` |
| Provider failure handling | `scripts/provider-check.ts` | 7/7 |
| SORT against an independent engine | — | **not run**: LibreOffice here is 24.2 (SORT arrived in 24.8); no Excel, no Google access. Excel's blank and mixed-type ordering is implemented from documentation and is INFERRED |
| VA workbook: matches, SORT and spills, blocking questions, four-way distinction | local copy, outside the repository | run: see section 1 |
| Fold representation (A) | — | not implemented |

**The corpus change.** The new rule ("results the application would not calculate") finds, in every corpus workbook,
dashboard cells SI never modelled, for example `(B5-B6)/B5`, `SUM` of a block of KPI cells, `OFFSET`/`COUNTA` windows
and `MAX` over a column. Before this branch those cells were dropped from the generated application without a word.
They are now one critical question per sheet. This also exposed a bug in the evaluation script: it read
`spec.blocking`, which does not exist, so it had always recorded no blocking questions. The script now records SI's
refusal. To keep exercising the factory, it answers each critical question with its non-holding option and says so in
the report ("no customer made this decision"). The committed `docs/evaluation` files are from the last full deploy run
(`450ddf8`) and do not yet show this; a full run is needed to update them.

The shape matrix printed "as expected" even while one shape was wrongly refused during this work (copies of a form were
not mapped back to the form; fixed). Its build expectation is looser than its name suggests.

## 7. Branch and change report

- Branch `claude/ordered-calculations`, from `450ddf8`, the default branch's head (`claude/jolly-carson-yfo8i5`).
  It does not rebase or revert anything.
- Files: `engine/calc.ts`, `engine/inspect.ts`, `engine/types.ts`, `engine/reconstruct.ts`, `engine/model.ts`,
  `engine/spec.ts`, `tests/ordered.test.ts` (new), `tests/engine.test.ts` (one test now uses FILTER as its "function SI
  does not evaluate", since SORT is evaluated; its dependents now hold stale numbers, because a saved `#REF!` is now
  read as an error and matches), `scripts/provider-check.ts` (new), `scripts/evaluate-assist.ts` (provider from
  configuration), `scripts/evaluate-corpus.ts` (records refusals), and this document.
- Overlap risk: the parallel SI session works in the same engine files. Merge this branch first, or rebase the other
  work onto it. Do not edit `reconstruct.ts` and `calc.ts` in both places at once.
- No workbook data is committed. All fixtures are synthetic and built inside the tests.

Macro recovery (separate, future): `engine/vba.ts` reads the VBA project statically (compound file, MS-OVBA
decompression, module source). `engine/macros.ts` matches statements against known business patterns and keeps
everything else as "not understood". Both are imported by `inspect.ts` but **never called**. The inventory records
only that a VBA project exists, and there are no tests for either. Nothing executes macros. Wiring them in is its own
piece of work, with its own tests, and is not part of this branch.

## 8. Readiness assessment

| Item | Implemented | Tested | Locally deployed | Hosted | Publicly verified |
|---|---|---|---|---|---|
| SORT / SORTBY in the engine | yes | yes (unit; no independent engine) | in generated apps via `calc.ts`, unused by their specs | no | no |
| Spill verification | yes | yes (synthetic) | n/a (analysis) | no | no |
| Refusal of order-dependent formulas | yes | yes (synthetic; the VA workbook) | shape matrix unaffected | no | no |
| Google export without wrappers (VA's form) | yes | yes (synthetic; the VA workbook) | n/a | no | no |
| Refusal of shown results SI cannot model | yes | yes (synthetic; VA; corpus) | shape matrix unaffected | no | no |
| Running-total mistranslation fix | yes | yes | — | no | no |
| Ordered fold representation | **no** (proposal) | no | no | no | no |
| VA Calculator as a working application | **no** | no | no | no | no |
| Nebius as an interview provider | yes, on the Understanding screen | failure modes yes; key accepted; generation **no** (HTTP 402) | no | no | no |
| Macro recovery | reader exists, not wired | no | no | no | no |

Not claimed: that the VA Calculator is reconstructed; Excel compatibility (the VA results came from a Google Sheets
export); real-world generalisation (the corpus and the fixtures here are synthetic); Nebius integration.
