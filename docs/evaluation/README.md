# Evaluating SI on business workbooks

This folder holds the results of running Spreadsheet Intelligence on the evaluation corpus. The process that produced
them can be run again, unchanged, on any workbook that has an answer key.

- `compatibility-matrix.md`: all workbooks on one page, with figures now and at the baseline.
- `<slug>.md`: one report per workbook, covering compatibility, reconstruction against the answer key, and what
  happened to the generated application.
- `results.json`: every figure in those reports, machine-readable.
- `interview.md`, `interview.json`: the owner's interview with and without a model (`scripts/evaluate-wording.ts`).
- `cost.md`, `cost.json`, `pricing.json`: what the model call costs, by provider (`scripts/benchmark-cost.ts`). See
  [../INFERENCE-COST.md](../INFERENCE-COST.md).
- `followup/`: the same comparison with the corrected wording checker, scored both ways (`scores.json`), with every owner
  decision reviewed for meaning (`review.json`). It is the current evaluation: see [../INFERENCE-COST-FOLLOWUP.md](../INFERENCE-COST-FOLLOWUP.md).
- `results-baseline.json`: the first run, before any change made because of the corpus. It is kept so that every later
  figure can be compared with it.

## What the corpus is, and what it is not

`corpus/` holds five workbooks: job costing, inventory and purchasing, recurring-service scheduling, sales commission,
and accounts receivable with payments. Each has an answer key (`<slug>.expected.json`) written from the workbook's
design, not by SI. They are **synthetic**:

- The companies and people are fictional.
- `corpus/build_corpus.py` writes the workbooks.
- LibreOffice 24.2 recalculated them, so the cached values are another spreadsheet program's results.

They were built to look like real workbooks after years of use. That means cross-sheet lookups, tables, structured
references, named ranges, dynamic ranges, array formulas, hidden rows, columns and sheets, overrides, text numbers,
bad dates, duplicates and orphans.

They are **not** customer workbooks. A result here is evidence about these five files, and about the kinds of
construction they contain. It is not a measured success rate on real customers' files. Two consequences follow:

- **Excel versus LibreOffice.** "Agrees with the saved value" means agreement with LibreOffice's results, not
  Excel's. LibreOffice 24.2 could not compute `XLOOKUP` and saved `#NAME?` for those 62 cells. SI computes the
  value, and the reports list those cells separately.
- **The answer keys are a person's reading.** Where SI found something the key does not list, the per-workbook report
  says so. The key was not edited to match SI. One example is job-costing Timesheets rows 12 and 13: they are
  identical, and the key lists only rows 20 and 21.

## Running it

```bash
node scripts/evaluate-corpus.ts                # all five, including the generated application
node scripts/evaluate-corpus.ts --no-deploy    # analysis only: inspection, reconstruction, scoring
node scripts/evaluate-corpus.ts ar-payments    # one workbook
```

Use Node 26, as for the rest of the project. Each workbook's generated application is written, built, tested and run
under `.feltkit/evaluation/<slug>/`, which git ignores. The application is deployed on a **local** AppBoundry host,
the same one `npm run dev` uses, and is stopped afterwards. Nothing is sent to any other service. The compatibility
matrix is rewritten only by a full run.

## What is measured

**Compatibility, read from the file:**
- format and size
- sheets, and which are hidden
- formulas, cross-sheet references, volatile functions and unsupported functions
- named ranges, tables, validations and conditional formats
- values typed over formulas
- macros and external links. Macros are never opened.

**Recalculation.** SI recomputes every formula from the file's own inputs and compares the result with the saved
value.
- *Coverage* is the share of formulas that could be checked.
- *Agreement* is the share of checked cells that match.
- Cells that depend on today's date are checked separately, as of the file's last-saved time.
- Each difference is classed as one of three kinds:
  - a different value;
  - SI gets an error;
  - the saved value is an error and SI computes a value.

**Reconstruction against the answer key.** These are deterministic rules, written in the per-workbook reports:
- **Entities:** right sheet, header row within one row.
- **Relationships:** the referring field points at the right entity.
- **Calculations:** the cell both recomputes correctly and is modelled as a rule or a report figure.
- **Parameters, workflows, overrides.**
- **Data issues:** a finding or open question cites evidence on that cell.
- **Hidden content, named ranges, tables, advanced formulas.**
- **Ambiguities:** counted, not matched, because they are free text.

**The generated application.** Each workbook goes through the full factory:
- generate a FeltKit application from the specification;
- type-check;
- build for AppBoundry;
- run the generated behaviour tests;
- deploy;
- migrate the workbook's rows;
- verify.

Every comparison verification makes falls into one of five categories:

| Category | Meaning |
|---|---|
| Verified | The application computes what the workbook saved. |
| Partially verified | Same formula, but it depends on today's date, so the saved value was only true on the day it was saved. |
| Unverified | Nothing in the workbook can confirm it. For example, who may do what: the workbook holds no users. |
| Difference requiring customer review | The application differs for a reason SI can name and check. Either migration converted a value from text (and the workbook computed with the text), or the saved value is an error that the workbook's own formula does not produce. Every other difference blocks the release. |
| Change under the default decisions | A change that SI's default answers to its open questions make. For example, a value typed over a formula is recalculated, or a duplicate ID gets a suffix. **In this evaluation, the harness accepted the defaults on the customer's behalf.** In the product, a person approves them. |

Each report lists where every count in these categories comes from: the reason given, and examples.

## Adding a real workbook

Real customer workbooks must not be committed, and they must not appear in a log or fixture. To evaluate one:

1. Keep the file and its answer key outside the repository.
2. Copy `scripts/evaluate-corpus.ts`, point its `corpus` path at that folder, and write the outputs outside the
   repository.
3. Write the answer key before running SI, from the workbook and its owner's explanation. A key written after seeing
   SI's output measures agreement with SI, not correctness.
4. Delete the generated application's state (`.feltkit/evaluation/<slug>/state`) when finished. It holds a migrated
   copy of the workbook's data.
