# 298 more workbooks of every kind, and merged cells

> A later run, with `SUBTOTAL`, named formulas and hidden sheets, is in [SUBTOTAL-AND-NAMES.md](SUBTOTAL-AND-NAMES.md).
> The figures below are the run they name, kept as published.

Measured 2026-12-22. One row per workbook is in
[evaluation/spreadsheet-results.md](evaluation/spreadsheet-results.md); the files behind it are in
`benchmark/spreadsheet/`. The method, its limits and the licence question are those of
[ACCOUNTING-BENCHMARK.md](ACCOUNTING-BENCHMARK.md).

A search for "spreadsheet" on Microsoft's template site says 1,500 match but stopped loading at 378; the other 1,122
were not seen. 80 of the 378 are the accounting set, so 298 are new: budgets, trackers, calendars, planners, lists,
invoices, timesheets. All 298 match the checksums Microsoft publishes, and no two are the same file.

## The answer

SI builds **23** of the 298. **2** calculate and are right when their inputs are changed (an invoice, 018, and a
quarterly sales report, 038). The other **21** only keep records. It refuses 275 and says why. It does not yet handle
budgets (1 of 82 built), trackers (1 of 45) or calendars (3 of 25).

| | Before | After |
|---|---:|---:|
| Built | 40 | 23 |
| …right with changed inputs | 2 | 2 |
| …keep records only | 26 | 21 |
| …calculations that could not be tested | 8 | 0 |
| …different from the workbook, or failed at import | 4 | 0 |
| Refused: no records found | 55 | 29 |
| Could not be read, or timed out | 3 | 0 |
| Formula cells neither calculated nor mentioned | 3 | 3 |

**SI builds fewer of these than before, on purpose.** 20 that it used to build are now asked about. Twelve have a column
whose rows hold different formulas, where SI had picked one (008, 010, 017, 019, 034, 070, 080, 135, 172, 214, 261, 273).
The other eight would have lost tables, rows of text or the meaning of a merged value (042, 050, 066, 081, 169, 213,
215, 244). 017 was right with changed inputs and is now refused too: one of its dates is ten days out where the others
are seven, and it would have lost a row of text. Three are new: 018, 129 and 203.

The three formulas not mentioned are in 014, which is refused because SI finds no records in it.

## Merged cells

313 of the 378 templates have merged cells. What SI now does with each use:

| A cell merged over… | is read as |
|---|---|
| several columns, holding a label or value | one cell as wide as the merge, so the value beside it is found |
| two rows, as a heading | the heading of the table below, even with other cells beside its lower half |
| several headings ("Q1" over Plan and Actual) | a group; its name is added only where two headings would be the same |
| several rows, as a value ("North" beside three rows) | **a question**: does it apply to every row it covers? Then it is filled in, or not |
| a whole section, as its title | the title, which names the table ("Checklist: To buy") or the repeated label ("Return: Airline") |

The value merged over several rows is never decided by SI: 10 of the 298 are asked. Two rows that look merged can mean
"both" or be decoration, and the workbook does not say which.

SI now reads 640 of the 733 Excel tables on visible sheets as they are marked, up from 466, and asks about the rest if
they hold entries. Four very large workbooks (139, 160, 256, 292) are left out of that count, not of the results.

## What is missing

Over the 275 not built; most need several.

| Capability | Workbooks |
|---|---:|
| Work out single results: totals, balances, dates, the same value shown again | 237 |
| Find the tables, blocks and labelled values it misses | 135 |
| Compute `SUBTOTAL`, and names that hold a formula | 127 |
| An owner's answer: which formula holds for a mixed column | 57 |
| Other functions | 45 |
| Lookups | 18 |
| Running balances and other ordered steps | 16 |
| An owner's answer: does a merged value belong to each row | 10 |
| Keep totals and repeated headings apart from records | 6 |

The first three together free up to 168 of the 275: an upper bound, not a forecast.

## What this does not show

- Three of the 23 applications were opened in a browser (038, 129, 148). The rest were measured, not inspected.
- "Records only" means the entries match. Several of these templates are blank, so there was little to compare.
- Charts are not rebuilt, and formulas on hidden sheets are neither calculated nor asked about. 079 and 158 are
  built and have such sheets.
- These are templates by one publisher, not customers' files. No owner has judged an application.
