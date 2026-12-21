# Coordinating the calculation-model work

Status: **proposed, awaiting the parallel work's reply**. Recorded 2026-12-21.

Two lines of work change the same engine files. This document records who owns which files for the next increment,
what each line holds today, and the rules for bringing them together. It is not a merge plan: nothing is merged or
rebased automatically.

## Ownership (proposed by the owner)

`claude/ordered-calculations` owns the next calculation-model increment in:

- `engine/reconstruct.ts`
- `engine/spec.ts`
- `engine/runtime.ts`

Also suggested, because both lines of work edit them: `engine/calc.ts`, `engine/inspect.ts`, `engine/types.ts`.

Other work holds changes to these files, and to any calculation-model work that depends on them, until this is agreed.

## The increment

A reusable **ordered fold**. It must be general-purpose, evidence-backed, deterministic and independently testable,
with no VA-specific rules and no hardcoded thresholds.

| # | Capability | Scope |
|---|---|---|
| 1 | A fold whose initial value can come from another fold's result | this increment |
| 2 | Table lookup by row and column | this increment |
| 3 | Explicit rounding semantics | this increment |
| 4 | List transformations: filter, drop the N smallest, re-sort | later |
| 5 | Access to intermediate fold steps, for explanations | later |

The immediate scope is the smallest primitive that reproduces the main VA calculation chain, with every intermediate
value compared against the workbook's. The bilateral-disable scenarios (needing 4) and the explanatory text (needing 5)
stay **explicitly unsupported**. Until they exist, SI raises a critical question for them and never builds them as
typed values. See `docs/ORDERED-CALCULATIONS.md` for the measurements and the gap analysis behind this scope.

## State of each line of work

| | `claude/ordered-calculations` | `claude/jolly-carson-yfo8i5` (default branch) |
|---|---|---|
| Pushed head | `5916f99` (from `450ddf8`) | `450ddf8` |
| Uncommitted work | none | about 430 lines in 16 files, as its session last reported. It was not committed when this was written, so it is at risk if that container is reclaimed |
| Engine files changed | `calc.ts`, `inspect.ts`, `model.ts`, `reconstruct.ts`, `spec.ts` (two lines), `types.ts` | `calc.ts`, `formula.ts`, `inspect.ts`, `reconstruct.ts`, `types.ts` |
| Other files changed | `tests/engine.test.ts`, `tests/ordered.test.ts`, `scripts/evaluate-corpus.ts`, `scripts/evaluate-assist.ts`, `scripts/provider-check.ts`, docs | `factory/generate.ts`, `factory/pipeline.ts`, `tests/engine.test.ts`, `docs/evaluation/*` |

Files changed in both, so a merge will conflict: `engine/calc.ts`, `engine/inspect.ts`, `engine/reconstruct.ts`,
`engine/types.ts`, `tests/engine.test.ts`.

What `5916f99` already adds:

- Google and Excel `SORT`/`SORTBY` semantics
- spill checks
- recognition of a Google export of an uploaded .xlsx
- errors saved as text read as errors
- refusal of order-dependent formulas
- a critical question for any shown result SI cannot model

On `5916f99`, SI refuses to build the VA Calculator without its combining calculation. The parallel work's last run
generated a `va-calculator.app` (9 records, "verify true"). From its log, that appears to be a data-entry app without
the combining calculation; this has not been inspected. Changes that let SI build that app without the critical
question must not land.

## Requests to the parallel work (sent 2026-12-21)

1. Commit the uncommitted work to a branch of its own and push it. Do not merge, rebase or force-push, and do not touch
   `claude/ordered-calculations`.
2. Reply with that branch's name and what the changes do in `calc.ts`, `inspect.ts`, `reconstruct.ts` and `formula.ts`.
   That includes any overlap with `5916f99`, for example SORT evaluation or `_XLFN._XLWS.` prefix handling.
3. Do not land changes that let SI build an application without the combining calculation and without asking.

Reply: **none yet.**

## Rules for bringing the work together

- No automatic merge or rebase, and no force-push, on either branch.
- Compare overlapping changes file by file. Keep each behaviour that has a test; where the two lines of work disagree,
  the owner decides.
- After any combination, run before anything lands:
  - the full suite (`npm test`);
  - the corpus analysis (`scripts/evaluate-corpus.ts --no-deploy`);
  - the shape matrix (`scripts/shape-matrix.ts`);
  - the VA measurement, on a local copy outside the repository.
- No workbook data in git.
