# 80 accounting workbooks: what SI can turn into software, and what stops it

> A later run, with `SUBTOTAL`, named formulas and hidden sheets, is in [SUBTOTAL-AND-NAMES.md](SUBTOTAL-AND-NAMES.md).
> The figures below are the run they name, kept as published.

Measured 2026-12-22, after labelled values became fields. Earlier runs are kept: `results-653686f.json` (first) and
`results-340ace1.json` (after records were told apart from totals), in `benchmark/accounting/`. Every number is in
[evaluation/accounting-results.md](evaluation/accounting-results.md), one row per workbook. A second, broader set of 298
templates is in [SPREADSHEET-BENCHMARK.md](SPREADSHEET-BENCHMARK.md).

## The answer

Of 80 real accounting templates published by Microsoft, SI now builds **21** (was 4). **18** of them calculate, and all
18 give the workbook's figures when their inputs are changed: none is wrong. The other 3 only keep records. SI refuses
**59** and says why.

Seventeen of the 18 are invoices; the other is a credit note. SI built 17 of the 27 invoicing templates and none of the
ledgers, statements, budgets or payroll sheets. Where it builds, the calculations are right but the application is not
complete: names and addresses typed as plain text are not brought over. SI says so, in a question that does not block.

| Step | Workbooks |
|---|---:|
| Discovered | 80 |
| Accessible, each a different file | 80 (76 distinct designs) |
| Read without error | 80 |
| Structure read, with nothing SI knows it misread or left behind | 50 |
| Reconstructable: no calculation lost, no blocking question | 21 |
| Generated and passing their own tests | 21 |
| Match the workbook by measurement | 21 |
| …and calculate something, right with changed inputs | 18 |
| Carry everything, by inspection (5 inspected) | 2 |

These are templates with sample data, by one publisher, that share a house style (74 of 80 use Excel tables, 28 use
`SUBTOTAL`, none has macros). They are real workbooks but not customer workbooks, and no owner has judged the results.
The search also returned 12 that are not accounting at all; they are kept, and labelled.

## What went wrong before, and is now refused

- **802 formulas in 17 workbooks were neither calculated nor mentioned.** Named results such as net income were read as
  *settings*: a calculated figure became a number anyone could type over. Now 0.
- **Totals were read as records in 40 workbooks.** Subtotal, tax and total rows sit directly under the lines, so SI took
  them for lines. First refused, now fixed: see the next section.
- **Numbers people typed were dropped**, among them the invoice number on 13 invoices.
- **An application passed SI's own verification and was wrong** (ms-acct-27). Its totals were blank, and verification
  excused the difference because migration had blanked a value they read. Only the changed-inputs test exposed it.
  It now builds and is right with changed inputs. But the excuse in `factory/pipeline.ts` is still too broad: it applies to a column, not
  to the record that was converted.
- No file whose name starts with a digit could be built, and a sheet with a column called "Credit note" crashed the
  migration. Calculated dates were shown as day numbers (46,377). All fixed.

The new checks are in `engine/coverage.ts`. They only add questions; they never change what SI modelled. On SI's own
five test workbooks they find dashboard columns that earlier reports did not mention as missing; each gets one more
question. Its scores for what it finds there are unchanged.

## First fix: records told apart from totals

SI read past the end of a table until the next empty row. It now stops where the workbook says the records stop: at the
end of Excel's own table and its totals row (a marker SI read and then dropped), at the first row that adds up its own
column, or at the headings of the next section. The rule is `recordsEnd` in `engine/inspect.ts`. It uses table
definitions and formulas, never words such as "Total".

**No workbook became buildable from this alone.** All 40 moved from "totals read as records" to a narrower refusal:
01, 03, 04, 05, 06, 08, 09, 10, 11, 12, 13, 14, 15, 16, 18, 20, 24, 26, 27, 32, 34, 35, 36, 38, 39, 45, 46, 47, 49, 53, 54, 56, 58, 65, 66, 67, 68, 72, 75, 78.

- 180 rows in 41 workbooks are no longer records. Those holding typed entries were read one by one: all are totals, tax,
  discount or footer lines. No record was cut off, and SI's own five test workbooks are read exactly as before.
- Questions that block fell from 709 to 427.
- **ms-acct-27, checked with changed inputs** by answering its one question as an owner might. Before: 13 records, 2 of 11
  figures wrong (subtotal and total). After: 10 records, 0 of 11 wrong. It is not counted as built: without that answer
  SI still refused it, because the invoice number would be lost. (The second fix resolved that.)
- Still refused on purpose: a subtotal with more records below it, and two-column lists, where "Fuel, 90" after a
  subtotal looks just like "Tax, 5%".
- One gate became stricter: amounts typed as text ("$550.00") now count as numbers that must not be lost.

## Second fix: labelled values are fields of their document

"Subtotal | 1,650" or "Tax rate | 5%" beside a table is now a field of the invoice, typed or calculated, when the sheet
shows it is a document: a labelled formula there adds up one of its tables, or two labels end in a colon. No word list
is used. The rule is `besideLabels` in `engine/inspect.ts`.

What happened to the 22 workbooks this was meant for:

| Result | Workbooks |
|---|---|
| Built, every figure right with changed inputs (16) | 06, 07, 08, 10, 11, 15, 25, 27, 30, 35, 39, 40, 47, 49, 57, 80 |
| Refused: the total (F25) has no label | 46 |
| Refused: a row of labels and entries SI finds no place for | 56, 65 |
| Refused: the rows of a date or balance column hold different formulas | 19 |
| The same, and a total SI cannot place (C4) | 69 |
| Refused: subtotal and total cost over a table with no entries (C16, C19) | 71 |

68, not one of the 22, now builds too. 41, 43, 50 and 73 moved from "no records found" to a specific question.

Three checks were added, and they block. Each closes a way SI could have built something wrong without saying so:

- **A column whose rows hold different formulas.** SI used to take one for all. It now asks which holds for a new record.
- **An Excel table SI did not read as one**, and **rows of three or more texts with no place** in the application.
- **A value merged over several rows**: does it belong to each? See the other benchmark.

One or two loose texts are listed in a question that does not block. All 21 applications carry that question.

Acceptance, checked: no test workbook scores lower. Two score higher, which is a change: job costing now has all 5 of
its tables (was 4) and 31 of 33 calculations (was 29), and the new column check finds one more planted error in it and
one in sales commission. "Nothing that is not a label beside a value becomes a field" is tested with fixtures; it has
not been checked by eye across all the templates.

## What is missing

Counted over the 59 not built; most need several.

| Capability | Workbooks |
|---|---:|
| Work out single results: totals, balance due, dates, the same value shown again | 51 |
| Compute `SUBTOTAL`, and names that hold a formula | 32 |
| Find the tables, blocks and labelled values it misses | 30 |
| An owner's answer: which formula holds for a mixed column | 19 |
| Running balances and other ordered steps | 12 |
| Other functions (`PMT`, `RANK.EQ`, `MROUND`, `DAYS360`) | 4 |
| Lookups | 3 |
| An owner's answer: does a merged value belong to each row | 2 |

The first three together free **up to 34** of the 59. These are upper bounds: fixing one thing can uncover another.

**Next: `SUBTOTAL` and named formulas.** They stand in the way of 32 workbooks here and 127 of the broader 298, and what
they must compute is defined exactly. Single results need more workbooks but are several problems, not one. Ordered
calculations ([ORDERED-CALCULATIONS.md](ORDERED-CALCULATIONS.md)) matter to 12 here and 16 there, and free none alone.

Known faults in what is built: an invoice number is shown as 1,234,567; empty invoice lines become blank records; a
second list's button reads "Add … line 2"; times are shown as numbers; a bill's stored password is shown to everyone who
can read it.

## How it was measured

- SI's normal path, with no code for any single workbook. No blocking question was answered on an owner's behalf.
- **Saved values**: the generated application's figures against those Excel saved.
- **Changed inputs**: every number (not date or text) a person types is changed in a copy; LibreOffice, which shares no code with SI,
  recalculates it; the same numbers go into a new installation of the application; every figure is compared. A cell on
  which LibreOffice disagrees with Excel *before* the change is left out. Figures that depend on today's date are compared
  too, since both work them out today.
- **Inspection**: five applications were opened in a browser and compared with their workbooks by the engineer: 10 and
  23 on this version, 17, 62 and 63 on the first. The other 16 were measured only.
- "Structure read with nothing SI knows it misread" is SI's own view. The 29 workbooks in it that were not built have not
  been checked by hand.

Repeat it (Node 26, LibreOffice; about a minute), with a folder outside the repository:

```bash
node scripts/benchmark-fetch.ts benchmark/accounting/manifest.json ~/si-benchmark/files
```
```bash
node scripts/benchmark-workbooks.ts ~/si-benchmark/files ~/si-benchmark/out
```

Pass `--si=<commit>` to record the version. To publish new figures, copy `out/results.json` to
`benchmark/accounting/results-<commit>.json` beside the earlier runs, then:

```bash
node scripts/benchmark-report.ts benchmark/accounting docs/evaluation/accounting-results-<commit>.md <commit>
```

The same command measures any folder, including a customer's. Its `details.json` quotes the workbooks (questions,
headings, formulas) and must not be shared; `results.json` holds counts, sheet names and cell addresses.

## Licence

The templates are not in this repository, nor is any formula or entry from one; sheet and file names are. No page we
read names them. [Microsoft's terms of use](https://www.microsoft.com/en-us/legal/terms-of-use) limit site content to
personal, non-commercial use and forbid copying or distributing it. Whether they may be used in commercial evaluation,
or shown in a public demonstration, is **not settled**: ask before showing one on video.
