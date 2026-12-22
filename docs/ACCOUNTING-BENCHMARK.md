# 80 accounting workbooks: what SI can turn into software, and what stops it

Measured 2026-12-21. Every number is in [evaluation/accounting-results.md](evaluation/accounting-results.md), with one
row per workbook; the files behind it are in `benchmark/accounting/`.

## The answer

Of 80 real accounting templates published by Microsoft, SI turns **1** into an application that carries the whole
process (a bill list, which calculates nothing). For **1** more, an invoice, it reproduces every calculation, checked
with changed inputs, but loses the address lines. It builds 2 others that match their data and are not worth having.
It refuses the other **76** and says why.

SI is not ready to be offered for accounting spreadsheets in general. What it now does reliably is refuse. Before this
work it would have built 25 of the 80; its own verification rejected 14 of those, and accepted at least one that was
wrong.

| Step | Workbooks |
|---|---:|
| Discovered | 80 |
| Accessible, each a different file | 80 (76 distinct designs) |
| Read without error | 80 |
| Structure read, with nothing SI knows it misread or left behind | 17 |
| Reconstructable: no calculation lost, no blocking question | 4 |
| Generated and passing their own tests | 4 |
| Match the workbook by measurement | 4 |
| …and calculate something | 1 |
| Carry the whole process, by inspection | 1 |

These are templates with sample data, by one publisher, that share a house style (74 of 80 use Excel tables, 28 use
`SUBTOTAL`, none has macros). They are real workbooks but not customer workbooks, and no owner has judged the results.
The search also returned 12 that are not accounting at all; they are kept, and labelled.

## What went wrong before, and is now refused

- **802 formulas in 17 workbooks were neither calculated nor mentioned.** Named results such as net income were read as
  *settings*: a calculated figure became a number anyone could type over. Now 0.
- **Totals were read as records in 40 workbooks.** Subtotal, tax and total rows sit directly under the lines, so SI took
  them for lines. All 40 were checked by eye: every flagged row is a total or a repeated heading.
- **Numbers people typed were dropped**, among them the invoice number on 13 invoices.
- **An application passed SI's own verification and was wrong** (ms-acct-27). Its totals were blank, and verification
  excused the difference because migration had blanked a value they read. Only the changed-inputs test exposed it.
  That workbook is now refused, but the excuse in `factory/pipeline.ts` is still too broad: it applies to a column, not
  to the record that was converted.
- No file whose name starts with a digit could be built, and a sheet with a column called "Credit note" crashed the
  migration. Calculated dates were shown as day numbers (46,377). All fixed.

The new checks are in `engine/coverage.ts`. They only add questions; they never change what SI modelled. On SI's own
five test workbooks they find dashboard columns that earlier reports did not mention as missing; each gets one more
question. Its scores for what it finds there are unchanged.

## What is missing

Counted over the 76 not built; most need several.

| Capability | Workbooks |
|---|---:|
| Work out single results: totals, tax, balance due, dates, the same value shown again | 69 |
| Keep totals and repeated headings apart from records | 40 |
| Find the tables, blocks and labelled values it misses | 34 |
| Compute `SUBTOTAL`, and names that hold a formula | 32 |
| Running balances and other ordered steps | 12 |
| Other functions (`PMT`, `RANK.EQ`, `MROUND`, `DAYS360`…) | 4 |
| Lookups | 3 |

The first four together remove every obstacle we can see for **up to 61** of the 76. No smaller set comes close (three:
37; two: 21). This is an upper bound: fixing one thing can uncover another.

**This changes the order of work.** Ordered calculations ([ORDERED-CALCULATIONS.md](ORDERED-CALCULATIONS.md)) were next.
They matter to 12 of these workbooks, mostly check registers, and free none alone. They remain right for the calculators
they were designed for, but for accounting the four above come first:

1. **Totals.** End a table at its first totals row, and model those rows as results. Decided from the formulas, not
   from words like "Total". Acceptance: the 40 workbooks no longer raise the question, and no record is lost.
2. **Single results.** A result worked out from records or from other results becomes a calculated field of its document
   or a report figure. Acceptance: subtotal, tax and total of ms-acct-27, 40 and 57 match with changed inputs.
3. **`SUBTOTAL` and named formulas** in the calculator, compared with Excel's saved values. Acceptance: 0 differences
   caused by names (now 11 workbooks).
4. **Labelled values and tables it misses.** Why SI reads "Invoice #" on some invoices and not others was not traced. Acceptance: "Invoice #" is kept on every invoice.

All four change files another session has reserved (`inspect.ts`, `reconstruct.ts`, `calc.ts`), so none was started.

Layout matters more than it should: ms-acct-30 and 63 are 87% the same workbook, and SI builds one and refuses the
other.

SI cannot yet notice **words** left behind (the address lines above, a to-do list beside a shopping list): a heading, an
instruction and an entry look alike. Two of the four applications lose text this way without a warning. An invoice
number is shown as 123,456,789, and a bill's stored password is shown to everyone who can read it.

## How it was measured

- SI's normal path, with no code for any single workbook. No blocking question was answered on an owner's behalf.
- **Saved values**: the generated application's figures against those Excel saved.
- **Changed inputs**: every number a person types is changed in a copy; LibreOffice, which shares no code with SI,
  recalculates it; the same numbers go into a new installation of the application; every figure is compared. A cell on
  which LibreOffice disagrees with Excel *before* the change is left out, as are figures that depend on today's date.
- **Inspection**: the four applications were opened in a browser and compared with their workbooks by the engineer.
- "Structure read with nothing SI knows it misread" is SI's own view. The 13 workbooks in it that were not built have not
  been checked by hand.

Repeat it (Node 26, LibreOffice; about a minute), with a folder outside the repository:

```bash
node scripts/benchmark-fetch.ts benchmark/accounting/manifest.json ~/si-benchmark/files
```
```bash
node scripts/benchmark-workbooks.ts ~/si-benchmark/files ~/si-benchmark/out
```

To publish new figures, put the contents of `out/results.json` under `workbooks` in `benchmark/accounting/results.json`,
then:

```bash
node scripts/benchmark-report.ts benchmark/accounting docs/evaluation/accounting-results.md
```

The same command measures any folder, including a customer's. Its `details.json` quotes the workbooks (questions,
headings, formulas) and must not be shared; `results.json` holds counts, sheet names and cell addresses.

## Licence

The templates are not in this repository, nor is any formula or entry from one; sheet and file names are. No page we
read names them. [Microsoft's terms of use](https://www.microsoft.com/en-us/legal/terms-of-use) limit site content to
personal, non-commercial use and forbid copying or distributing it. Whether they may be used in commercial evaluation,
or shown in a public demonstration, is **not settled**: ask before showing one on video.
