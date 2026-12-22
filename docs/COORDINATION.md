# Coordinating the calculation-model work

Status: **superseded on 2026-12-22.** The owner decided that `claude/nifty-sagan-tu5qws` owns all six engine files
(`reconstruct.ts`, `spec.ts`, `runtime.ts`, `calc.ts`, `inspect.ts`, `types.ts`). The ordered-calculation increment is no
longer the priority: separating totals from records comes first (40 of 80 workbooks in its benchmark, against 12 for
ordered steps), and the order is then reassessed against that benchmark. `claude/ordered-calculations` makes no further
changes to those files and had no unpushed edits to them at the handover. The fold design stays in
`docs/ORDERED-CALCULATIONS.md` for whoever takes it up. The rest of this document is the record as it stood before.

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

`claude/ordered-calculations` (`5916f99`, `c0aaf4e`) is merged into the default branch `claude/jolly-carson-yfo8i5`
(pull requests #1 and #2). The default branch has since taken the interview, provider and cost work from
`claude/nifty-sagan-tu5qws` (#3–#6). That work adds scripts, tests and documents and **changes no file in `engine/`
or `factory/`**, so nothing in the calculation model conflicts today. Neither line of work has uncommitted changes.

What the merged ordered-calculations work adds:

- Google and Excel `SORT`/`SORTBY` semantics
- spill checks
- recognition of a Google export of an uploaded .xlsx
- errors saved as text read as errors
- refusal of order-dependent formulas
- a critical question for any shown result SI cannot model

With these, SI refuses to build the VA Calculator without its combining calculation.

### Correction

An earlier version of this document said the default-branch work held about 430 uncommitted lines in 16 files and that
an application built from it lacked the combining calculation. The first part was a misreading: those lines are commit
`450ddf8`, which was already pushed. The `va-calculator.app` was built on `450ddf8`, before the refusal above existed.
That build shows why the refusal was needed; it is not a sign of competing work.

## Coordination so far

- 2026-12-21: a note proposing the ownership above was sent to the default-branch session. It asked that session to commit
  its work (it already had) and to report its engine changes.
- 2026-12-21: the session on `claude/nifty-sagan-tu5qws` asked who owns the fold increment. It is staying out of the six
  files and is not pushing to `claude/ordered-calculations`. It may add new engine modules that only import from them.
  Answered: the fold has not been started; its design is `docs/ORDERED-CALCULATIONS.md`; the owner decides between
  keeping the increment on `claude/ordered-calculations` and handing it over.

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
