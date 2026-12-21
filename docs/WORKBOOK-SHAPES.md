# Workbook-shape matrix

Spreadsheet Intelligence (SI) has to read the layouts people actually use, not one workbook. This matrix holds one
small workbook per layout. It also holds negative and ambiguous cases, where the right answer is to say "not enough
evidence" or to ask.

- **Fixtures.** Every fixture is synthetic and invented: no customer data and no real names. They are built by
  `fixtures/build_shapes.py` (openpyxl, then recalculated and saved by LibreOffice, so the saved values come from an
  independent spreadsheet engine) and live in `fixtures/shapes/`.
- **What each fixture states.** A correct reading, written down before the fix and checked by `scripts/shape-matrix.ts`.
- **What every buildable fixture goes through.** Generated → built → the generated behaviour tests run → started on
  the local AppBoundry runtime → the workbook's records migrated through the app's own import → the running app
  verified against the workbook's saved values.
- **Where the results are.** Raw results are in `docs/evaluation/shapes.json`. Engine-level assertions for the new
  behaviour are in `tests/engine.test.ts`.

Run the matrix:

```bash
python3 fixtures/build_shapes.py
```

```bash
node scripts/shape-matrix.ts
```

Use `--no-factory` to check readings only; that run takes seconds.

## Results (last run)

"Unknowns" counts SI's open questions on the workbook, excluding the "who may do what" question every workbook gets.
Every verification also has one "unverified" item: roles are an approved assumption, not something the workbook
shows.

| Layout | Fixture | A correct reading | What SI built | Records migrated | Build / generated tests | Verification of the running app | Unknowns | Reading |
|---|---|---|---|---|---|---|---|---|
| Flat table | `flat-table.xlsx` | One list of customers keyed by Customer ID; the TRUE/FALSE column is data, not a rule. | Customers: 5 fields | 5 | built / 5 passed, 0 failed | 8 verified, 0 differences | 0 | ✔ |
| Form | `form.xlsx` | One expense-claim document type with its labelled fields and a Draft → Submitted → Approved lifecycle from the signature lines. | Expense Claim (document): 7 fields | 1 | built / 5 passed, 0 failed | 8 verified, 0 differences | 1 | ✔ |
| Form + grid | `form-grid.xlsx` | A timesheet document with lines (date, project, hours) that refer to Projects; Total Hours sums this timesheet's lines. | Timesheet (document): 5 fields, 1 calculated; Timesheet lines (lines): 5 fields; Projects: 3 fields | 9 | built / 5 passed, 0 failed | 13 verified, 0 differences | 1 | ✔ |
| Transaction register | `register.xlsx` | One list of payments, one record per row, dates as dates and amounts as numbers. | Payments: 5 fields | 6 | built / 5 passed, 0 failed | 8 verified, 0 differences | 1 | ✔ |
| Header + detail (invoice) | `header-detail.xlsx` | An invoice with lines; line total = quantity × unit price; subtotal over this invoice's lines; tax and total due from the subtotal. | Invoice (document): 8 fields, 3 calculated; Invoice lines (lines): 5 fields, 1 calculated | 4 | built / 5 passed, 0 failed | 16 verified, 0 differences | 2 | ✔ |
| Cross-sheet lookup | `cross-sheet-lookup.xlsx` | Orders refer to Products; Unit Price is looked up from the product; Order Value = Quantity × Unit Price. | Orders: 5 fields, 2 calculated; Products: 3 fields | 8 | built / 5 passed, 0 failed | 20 verified, 0 differences | 0 | ✔ |
| Summary + detail | `summary-detail.xlsx` | Sales records, and a live report totalling sales and counting deals by region. | Sales: 4 fields | 6 | built / 5 passed, 0 failed | 12 verified, 0 differences | 1 | ✔ |
| Repeated forms (one per sheet) | `repeated-forms.xlsx` | Week 1–3 are three documents of one kind, not three kinds: one document type, three records, 15 lines. | Week (document): 4 fields, 1 calculated; Week lines (lines): 3 fields | 18 | built / 5 passed, 0 failed | 13 verified, 0 differences | 1 | ✔ |
| Repeated forms (stacked on one sheet) | `repeated-forms-one-sheet.xlsx` | Two copies of the same form down one sheet are two documents of one kind, with their own lines. | Timesheets (document): 4 fields, 1 calculated; Timesheet lines (lines): 3 fields | 8 | built / 5 passed, 0 failed | 12 verified, 0 differences | 1 | ✔ |
| Horizontal grid (days across columns) | `horizontal-grid.xlsx` | A timesheet whose lines have one field per day; each line's total is the sum of its days; the days-across layout is reported and offered as a question. | Timesheet (document): 11 fields, 8 calculated; Timesheet lines (lines): 10 fields, 1 calculated | 4 | built / 5 passed, 0 failed | 21 verified, 0 differences | 2 | ✔ |
| Sparse grid | `sparse-grid.xlsx` | A log whose blank cells stay blank; rows with only a date are still records. | Log: 4 fields | 6 | built / 5 passed, 0 failed | 8 verified, 0 differences | 1 | ✔ |
| Mixed workbook | `mixed.xlsx` | Timesheet (form + lines), Projects, Rates (looked up), and a By Project report, in one workbook. | Timesheet (document): 6 fields, 2 calculated; Timesheet lines (lines): 7 fields, 2 calculated; Projects: 3 fields; Rates: 2 fields | 12 | built / 5 passed, 0 failed | 32 verified, 0 differences | 1 | ✔ |
| Negative: prose only | `neg-notes-only.xlsx` | Insufficient evidence: SI says so and refuses to build. | none | 0 | — / — | not built: SI refused (insufficient evidence or a blocking question) | 1 | ✔ |
| Negative: numbers without headers | `neg-numbers-only.xlsx` | Insufficient evidence: a block of numbers with no headers is not a table. | none | 0 | — / — | not built: SI refused (insufficient evidence or a blocking question) | 1 | ✔ |
| Negative: one note above a table | `neg-one-note-and-table.xlsx` | A single "Note:" line does not make a form: one stock list. | Stock: 4 fields | 4 | built / 5 passed, 0 failed | 8 verified, 0 differences | 0 | ✔ |
| Ambiguous: label/value pairs | `amb-key-value-list.xlsx` | Could be records or settings: SI asks instead of deciding, and says which reading it assumed. | Info: 2 fields | 4 | built / 5 passed, 0 failed | 8 verified, 0 differences | 1 | ✔ |

**Result: 16 of 16 readings as expected.**
- 14 buildable fixtures were built, tested, deployed on the local runtime and verified, each with 0 differences.
- 2 negative fixtures were refused as insufficient evidence: nothing was built and approval is blocked.

## What the first run found, and what changed

The first run, before any fix, read six layouts wrongly. Each fix is a general rule; none names a fixture, sheet or
header.

| Layout | Wrong before | General rule now |
|---|---|---|
| Repeated forms, one per sheet (`Week 1..3`) | Three unrelated entity types (`week1`, `week2`, `week3`), each with its own lines | **Copies of one form.** Form sheets whose labels and line grids sit at the same cells are one document type. Each copy is one document, referenced by its sheet name. The type is named after what the sheet names share ("Week"). Migration reads each copy at its own cells. |
| Repeated forms, stacked on one sheet | Second copy's labels became extra fields (`employee2`, `weekEnding2`) and a second line type | **Repeated block.** A form whose first label recurs, with the same labels at the same offsets, is repeated down the sheet (`formCopies` in the inventory). Each block is one document, and its line grid is matched at the same offset. |
| Workbooks with nothing to build from (prose, unlabelled numbers) | "Holds tabular records." with an empty model, which could still be approved | **Insufficient evidence.** No table, form or settings gives an OBSERVED "No records, form or table found" finding, a critical question and `model.insufficient`. The specification is blocked, so it cannot be approved or built, and no answer turns an empty model into an app. |
| Flat table with TRUE/FALSE | `=TRUE()` cells (as LibreOffice saves booleans) became a calculated column "= TRUE()" | **Constants are values.** A formula that reads no cell and is not volatile is profiled as its value, not as a rule. Recomputation still checks it. |
| Horizontal grid (days across) | Each line's `=SUM(B5:H5)` could not be translated; Sunday (empty) was typed as text | **Row totals.** A range across one row of the same table is that row's own fields (`SUM(Mon, …, Sun)`). An empty column added up by a totals row is numeric. The days-across layout is reported (OBSERVED) and offered as a question (keep the grid, or one record per day) rather than silently reshaped. |
| Every workbook without calculations | Purpose read "Tracks customers, calculating ." | The purpose sentence names calculations only when there are some. |

**Ambiguity is asked, not decided.**
- Example: a two-column label/value list (`Field` / `Value`) can be one set of settings or a list of records.
- SI records an INFERRED finding with **low** confidence and asks a material question: records or settings.
- It states its assumption ("kept as a list of records, as laid out").
- A single `Note:` line above a table is not a form (`neg-one-note-and-table`).

## The generalized model

These are the primitives the reconstruction now uses. Each is detected from structure, never from a sheet name or a
header word, except where a word is the evidence itself (a "Signature" line, weekday headers).

| Primitive | How it is recognised | Model |
|---|---|---|
| Records (list) | A header row with records under it | `EntityModel`, one row = one record. An identifier is used when the first column is unique and named like one. |
| Document | Label/value rows (`Label:` + value, or `Label: value`) outside every table, at least two | `EntityModel.form`, reference = the document's identity |
| Lines (one-to-many) | A table on the same sheet as a document's labels | `EntityModel.partOf` and a link field. Totals rows become document calculations over **this document's** lines. |
| Repeated instances | The same form on several sheets, or repeated down one sheet | `EntityModel.copies`: sheet, row offset, reference, and the line rows per copy |
| Cross-sheet references | A column whose values are another table's identifiers, or VLOOKUP/XLOOKUP/INDEX-MATCH into it | `reference` field, `lookup` calculation |
| Parent calculations | Totals rows under lines, or form cells whose formulas read the lines | `agg` over lines, filtered to the document |
| Horizontal grids | ≥4 period headers (weekdays/months) across a table | Kept as laid out, with row totals as field sums, reported and questioned |
| Summary / report | A table whose cells only aggregate other sheets | `ReportModel`, computed live |
| Workflows | List validation on a status-like column, or signature/approval lines on a form | `WorkflowModel` (states, forward one step at a time) |
| Shared configuration | Named cells, or a small label/value block that formulas read | `ParameterModel` |
| Insufficient evidence | None of the above | `model.insufficient`, blocking |
| Ambiguity | Structures that fit two readings | A question with options and the stated assumption |

## The user's real timesheet

The user's own timesheet (seen only as screenshots) is **not** in this repository and has not been run. Its names must
not be copied into fixtures.

**What the screenshots show, and SI reads.** `fixtures/timesheet.xlsx` reproduces that layout with invented names:
- labels with the value beside them, and a label with the value typed after the colon;
- a "Week Ending" date;
- a grid of days with dates and hours, sparse at the start;
- a totals row;
- signature and approval lines.

SI reads that fixture as a timesheet with lines, a total over its own lines, and a Draft → Submitted → Approved
lifecycle (timesheet-walk: 11/11).

**Compatibility with the real file is not claimed.** What would decide it:
- whether the real file has more than one week (sheets or blocks), and whether the copies sit at the same cells;
- whether its hours are typed or formulas, and whether totals are formulas or typed;
- merged cells across the label area;
- hidden columns or rows (pay codes, rates);
- whether projects or pay codes come from a list on another sheet;
- the file format (`.xls` is refused; `.xlsx`, `.csv` and Google Sheets are read).

Uploading the real file, or a copy with the names replaced, settles each of these in one run.
