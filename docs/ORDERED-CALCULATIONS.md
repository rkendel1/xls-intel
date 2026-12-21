# Calculations that depend on the order of records

Status: **proposal plus a first, bounded implementation** (branch `claude/ordered-calculations`, from `450ddf8`).
This document answers the engineering brief "SI / Nebius N1". It says what is implemented and tested here, what is
only proposed, and what could not be checked and why. Nothing in it is a claim that the VA Calculator works.

The VA Calculator workbook was **not available in this session**. It was a temporary upload in another session and was
never committed, as it must not be. Everything said about it below comes from that session's report (450ddf8,
REPORT.md) or from public rules. It is labelled as such and has **not** been re-observed.

---

## 1. Calculation gap report

### What SI computes today

A specification entity computes each record from its own fields, named settings, exact lookups into another table, and
totals over a table filtered by tests (`engine/runtime.ts`: `field`, `param`, `lookup`, `agg`). Reports compute cells
from those. Each record is computed **independently of every other record's position**. Nothing carries a value from
one record to the next, and nothing orders records.

### The VA chain, as reported (not re-observed here)

| Stage | Reported by 450ddf8 | Representable in the spec today? |
|---|---|---|
| Inputs and validation (9 conditions, lists from ranges or hidden sheets) | entered in the generated app | yes |
| Intermediates per condition | reproduced among the 1,636 of 1,963 formulas | mostly yes |
| Ordering: 10 Google Sheets `SORT` formulas in a hidden sheet | not evaluated before this branch; the live sheet shows `#REF!` | **no** |
| Sequential combination of the sorted ratings | not reproduced | **no** |
| Bilateral factor (paired limbs combined first, plus a factor) | not reproduced | **no** |
| Final rounding | not reproduced | **no** (ROUND exists; the chain it applies to does not) |
| Outputs | 327 differences, grouped into 4 owner questions | n/a |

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

**Recommendation:** A, implemented only after the VA workbook has been analysed against it. Option C stays what it is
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
- Not done: running the interview on the VA questions. That needs the workbook (for its questions) and a provider
  credential.

## 5. Nebius integration report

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
| Regression: full suite | `npm test` | 56/56 |
| Regression: corpus analysis | `scripts/evaluate-corpus.ts --no-deploy` | 5 workbooks, results identical to `450ddf8` apart from timing |
| Regression: shape matrix (generate, build, deploy locally, verify) | `scripts/shape-matrix.ts` | MATRIX OK |
| Provider failure handling | `scripts/provider-check.ts` | 7/7 |
| SORT against an independent engine | — | **not run**: LibreOffice here is 24.2 (SORT arrived in 24.8); no Excel, no Google access. Excel's blank and mixed-type ordering is implemented from documentation and is INFERRED |
| VA workbook: SORT residue re-measured; four-way distinction (broken state / intended / PDF historical / SI) | — | **not run**: workbook unavailable |
| Fold representation (A) | — | not implemented |

## 7. Branch and change report

- Branch `claude/ordered-calculations`, from `450ddf8`, the default branch's head (`claude/jolly-carson-yfo8i5`).
  It does not rebase or revert anything.
- Files: `engine/calc.ts`, `engine/inspect.ts`, `engine/types.ts`, `engine/reconstruct.ts`, `engine/model.ts`,
  `engine/spec.ts`, `tests/ordered.test.ts` (new), `tests/engine.test.ts` (one test now uses FILTER as its "function SI
  does not evaluate", since SORT is evaluated), `scripts/provider-check.ts` (new), `scripts/evaluate-assist.ts`
  (provider from configuration), and this document.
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
| Refusal of order-dependent formulas | yes | yes (synthetic) | shape matrix unaffected | no | no |
| Running-total mistranslation fix | yes | yes | — | no | no |
| Ordered fold representation | **no** (proposal) | no | no | no | no |
| VA Calculator as a working application | **no** | no | no | no | no |
| Nebius as an interview provider | configuration path yes | failure modes yes; authenticated **no** | no | no | no |
| Macro recovery | reader exists, not wired | no | no | no | no |

Not claimed: that the VA Calculator is reconstructed; Excel compatibility (the VA results came from a Google Sheets
export); real-world generalisation (the corpus and the fixtures here are synthetic); Nebius integration.
