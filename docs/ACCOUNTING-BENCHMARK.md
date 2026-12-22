# 80 accounting workbooks: what SI can turn into software, and what stops it

Measured 2026-12-22, after records were told apart from totals; the first run (2026-12-21) is kept as
`benchmark/accounting/results-653686f.json`. Every number is in [evaluation/accounting-results.md](evaluation/accounting-results.md), with one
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
| Structure read, with nothing SI knows it misread or left behind | 36 |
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
  them for lines. First refused, now fixed: see the next section.
- **Numbers people typed were dropped**, among them the invoice number on 13 invoices.
- **An application passed SI's own verification and was wrong** (ms-acct-27). Its totals were blank, and verification
  excused the difference because migration had blanked a value they read. Only the changed-inputs test exposed it.
  That workbook is refused, for its invoice number only; its totals are now right (below). But the excuse in `factory/pipeline.ts` is still too broad: it applies to a column, not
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
  SI still refuses it, because the invoice number would be lost.
- Still refused on purpose: a subtotal with more records below it, and two-column lists, where "Fuel, 90" after a
  subtotal looks just like "Tax, 5%".
- One gate became stricter: amounts typed as text ("$550.00") now count as numbers that must not be lost.

## What is missing

Counted over the 76 not built; most need several.

| Capability | Workbooks |
|---|---:|
| Work out single results: totals, tax, balance due, dates, the same value shown again | 69 |
| Find the tables, blocks and labelled values it misses | 44 |
| Compute `SUBTOTAL`, and names that hold a formula | 32 |
| Running balances and other ordered steps | 12 |
| Other functions (`PMT`, `RANK.EQ`, `MROUND`, `DAYS360`…) | 4 |
| Lookups | 3 |

The first two together free **up to 37** of the 76, and the first three **up to 61**. These are upper bounds: fixing one
thing can uncover another. More workbooks need "labelled values" than before (44, was 34) because tax rates and discounts
were hidden among the lines.

**Next: labelled values as fields of their document.** In 22 of the 76, every cell still open has its label right beside
it, already found by SI: "Subtotal", "Tax rate", "Discount", "Invoice #". SI turns such cells into fields, and calculates
them, only when enough labels on the sheet end in a colon. That is why ms-acct-27 and 63 work and their siblings do not.
The machinery exists; what it accepts as a label is too narrow. The 22: 06, 07, 08, 10, 11, 15, 19, 25, 27, 30, 35, 39,
40, 46, 47, 49, 56, 57, 65, 69, 71, 80.

Acceptance: those 22 raise no question about these cells or say exactly why; every one that builds is right with changed
inputs; no test workbook changes; nothing that is not a label beside a value becomes a field. After it, `SUBTOTAL` and
named formulas, then measure again. Ordered calculations ([ORDERED-CALCULATIONS.md](ORDERED-CALCULATIONS.md)) matter to 12
workbooks and free none alone, so they are not next.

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
- "Structure read with nothing SI knows it misread" is SI's own view. The 32 workbooks in it that were not built have not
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
