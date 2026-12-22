# SUBTOTAL, named formulas and hidden sheets

Measured 2026-12-22 at commit `402140d`, evaluator 2, against the state recorded in `benchmark/baseline-3646c68.json`
(commit `3646c68`, evaluator 1). Earlier results and reports are unchanged. This run is in
`benchmark/{accounting,spreadsheet,synthetic}/results-402140d.json`, and per workbook in
[accounting](evaluation/accounting-results-402140d.md) and [spreadsheet](evaluation/spreadsheet-results-402140d.md).

## The answer

SI now works out `SUBTOTAL` and named formulas as Excel does. They were among the reasons for refusing 159
workbooks, and 8 of those now build. Six more build because results that stand alone on a sheet are now carried over
with their steps. Most of the 159 also need something else, so they are still refused.

| | Accounting (80) | Broader (298) |
|---|---:|---:|
| Built | 21 → **25** | 23 → **31** |
| …calculate, and are right with changed inputs | 18 → **22** | 2 → **11** |
| …only keep records | 3 → 3 | 21 → 19 |
| …calculate only today's date, so nothing could be tested | 0 | 0 → 1 (230) |
| …wrong with changed inputs | 0 | 0 |
| Refused | 59 → 55 | 275 → 267 |
| Formula cells the application would calculate (visible sheets) | 1,046 → **2,713** of 5,201 | 5,432 → **7,207** of 54,503 |
| Formula cells neither calculated nor mentioned | 0 | 3 → 0, and 12,910 on hidden sheets → 0 |

On hidden sheets the broader set has 14,754 more formula cells: 1,064 are calculated, 11,871 hold their workbook,
and the owner is told about the other 1,819, which nothing visible reads.

**Newly built** because of `SUBTOTAL` or names: accounting 02, 34; broader 012, 032, 048, 220, 237, 296. Because of
single results: accounting 37, 46; broader 004, 091, 206, 230.

**No longer built.** 079 and 158. Their charts are drawn from calculations on a hidden sheet, which SI used to drop
without a word. It now asks.

## Do SI's formulas give Excel's results?

| Formula cells on every sheet | Accounting | Broader |
|---|---:|---:|
| Could not be read as a formula | 841 → 0 | 995 → 170 |
| Compared with the value Excel saved | 4,775 (was 3,208) | 54,593 (was 58,615) |
| Same | 4,774 | 54,592 |
| Different | 1 (was 141) | 1 (was 18,690) |
| Declared unknown or unsupported | 41 (was 767) | 12,083 (was 7,449) |

The two that differ are a stale saved value (accounting 38, H16) and a day in February 1900 (broader 187, J6). Fewer
cells of the broader set are compared because results SI used to get wrong are now declared unknown.

## What is supported

- **`SUBTOTAL`** 1–11 and 101–111: sum, average, count, counta, max, min, product, stdev, stdevp, var, varp. Other
  subtotals inside the range are left out. Rows hidden by hand count for 1–11 and not for 101–111; filtered rows never count.
- **`MEDIAN`, `MODE`, `LARGE` and `SMALL` are not `SUBTOTAL` functions in Excel.** They belong to `AGGREGATE` (12–15), so
  they are supported there, with its options for hidden rows, errors and nested subtotals.
- **Names**: constants, ranges, formulas, names of names, relative references, workbook and sheet scope, names in tables.
- **Refused, naming the definition**: circular names, names whose cells are gone, names in another workbook, and names
  that mean one thing on this sheet and another elsewhere.
- **Unknown, so refused**: rows hidden while a filter is on (the file does not say which hid them), `MODE` with a
  tie, text that only looks like a date, the same cells on several sheets.

In an application, a `SUBTOTAL` counts every record. That is the same figure when the file hides no rows, and SI asks
the owner to confirm it. When the file does hide rows that the total leaves out, SI refuses.

## How is this worked out?

While translating a formula SI records its steps: the formula as written, each name with its scope and definition, each
cell worked out along the way with the value the file showed, the records read and where they are, and what the function
means. The application shows that record under each result. No model writes it. The values are those of the file when it
was read; the application does not show live values for the steps between.

## Hidden sheets

Hidden and very hidden sheets are followed from every visible formula, dropdown list and chart.

- Needed and calculable: calculated. The steps name the hidden sheet and leave out what is on it.
- Needed and not calculable: the application is held. This blocks 26 of the 298 workbooks.
- Not needed: left behind, and the owner is told.
- A hidden table that calculations look things up in is kept, and listed for the owner only, under Settings. This is a
  matter of display: its records are still readable through the application's interface by anyone who can read records.
- Hidden rows and columns come over; hidden columns are shown folded away.

## Faults found on the way

Changed inputs, not saved values, exposed most of these.

- **Four figures in our own test workbooks were wrong and had been ticked as right.** The check that
  compares results listed job costing's as differences, but blamed converted text. For example "Cost on active jobs"
  gave 0 where the workbook has 49,110.21. They read whole columns where one value was meant. They are now refused.
- **A named cell on a form was kept twice**, as a field and as a setting, so changing one left results that read the
  other as they were (34, 012).
- **Empty amount columns were taken for text**, so amounts typed into a blank budget were never added up (296). The
  evaluator now also types into empty amounts.
- **A named result could become a setting** someone types over. It no longer can.
- Single values from ranges, empty text in arithmetic and comparison of close decimals now follow Excel. These go
  beyond `SUBTOTAL` and names, which could not be right without them.

## Two older tests changed

- One expected a named result to become a setting. It now expects a question that blocks.
- One expected nine unresolved items in the service-scheduling workbook. Two of them are now calculated, so it expects seven.

## The five test workbooks

All five still build once their questions are answered, and pass SI's own verification.

| Calculations matched against the answer key | Before | After |
|---|---:|---:|
| Job costing | 31 of 33 | 30 of 33 |
| Inventory and purchasing | 22 of 27 | 22 of 27 |
| Service scheduling | 15 of 33 | 19 of 33 |
| Sales commission | 22 of 40 | 22 of 40 |
| Accounts receivable | 26 of 37 | 27 of 37 |

The earlier figures include the four wrong results above: two in job costing, one each in inventory and receivables.

## What still blocks the rest

A workbook usually has several.

| Reason | Accounting (55) | Broader (267) |
|---|---:|---:|
| Results SI cannot connect to records, forms or reports | 41 | 191 |
| A column whose rows hold different formulas: the owner must say which holds | 23 | 71 |
| Rows of text, or tables, with no place in the application | 44 | 138 |
| A column's formula SI cannot translate | 15 | 89 |
| Results carried from one row to the next | 11 | 35 |
| No records found | 4 | 29 |
| Calculations on a hidden sheet | 0 | 26 |
| A value merged over several rows: the owner must say whether it covers each | 2 | 10 |
| Totals read as records | 0 | 5 |

The third row adds up three questions, so a workbook can be counted there more than once.

**Refused although SI understands every formula** (accounting 20, a balance sheet): its second year of totals has no
label of its own, so SI does not know what to call them. 09 is held for one sentence, "Make all checks payable to …".
71's subtotal and total sit under a table with no entries. 13 needs month headings that are themselves formulas.

**Built, but less than the whole process.** 46 is an invoice whose number, date and customer stay behind, and a second
invoice's lines would be added to the same total. 004, 032, 034, 048 and 091 are right in every figure but read part of
a heading or address as a table or setting. In 012 the event's name stays behind and SI does not say so.

## How far each claim goes

| | |
|---|---|
| Implemented | Everything under "What is supported" and "Hidden sheets" |
| Tested | 142 tests, 26 of them new. `SUBTOTAL` and `AGGREGATE` cases are also recalculated by LibreOffice; where the two differ, the test says why |
| Verified with changed inputs, against LibreOffice | 22 accounting and 11 broader applications. Numbers were changed, not dates or text |
| Opened in a browser | The 14 newly built ones, by the engineer who made the change |
| Reviewed by anyone else | None. No owner has seen these applications |
