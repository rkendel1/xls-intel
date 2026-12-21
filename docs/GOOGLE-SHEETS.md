# Google Sheets

SI takes a Google Sheet in two ways:

- **Paste its link.** This works for a sheet shared as "Anyone with the link" (Viewer).
- **Upload the .xlsx Google gives you** (File → Download → Microsoft Excel).

Both end up as the same thing: the sheet's .xlsx export, stored unchanged and analysed like any upload. SI takes a
**copy at that moment**. It does not write to the sheet, watch it, or keep in step with later edits.

Screenshots of the journey are in `screenshots/google/`.

## Importing by link

`workbooks:importGoogleSheet` (`feltkit/workbooks.ts`), an `app.action`:

1. **Reads only the spreadsheet ID from the link** (`parseSheetLink`, `engine/google.ts`).
   - Accepted: `https://docs.google.com/spreadsheets/d/<id>/…`.
   - Refused, each with what to do instead: any other host or scheme, a "Publish to the web" link, a Docs link, or
     text that is not a link.
2. **Builds the export address itself** from the ID: `https://docs.google.com/spreadsheets/d/<id>/export?format=xlsx`.
   A link can never point SI at another host or path.
3. **Fetches it with FeltKit's `ctx.fetch`.** This refuses private and metadata addresses, re-checks every redirect
   (Google answers 307 to a `*.googleusercontent.com` host), caps the body at SI's 25 MB workbook limit and has one
   60-second deadline.
4. **Accepts the response only if its bytes are an .xlsx.**
   - A 404 or anything else is refused with: share it as "Anyone with the link" or download and upload it.
   - Nothing is stored for a refused import.
   - From the new-project screen, the project is created only after Google has given the sheet, and is named after
     the sheet.
5. **Stores the bytes exactly as received** and records `source: { kind: "google-sheets", spreadsheetId, fetchedAt }`
   on the workbook and a `workbook.imported` activity.
   - From here, the inspection job, tenant isolation, retention and deletion are the upload's own.

## Reading Google's export format

Google writes a function Excel lacks as `IFERROR(__xludf.DUMMYFUNCTION("<formula>"), <value shown>)`. The other
cells of a spilled result are written as `IFERROR(__xludf.DUMMYFUNCTION("""COMPUTED_VALUE"""), <value>)`.

This format is documented by third parties, not by Google:

- [Grid: Google Sheets Dummy Values](https://docs.grid.is/apiary/explain/gsdv/)
- [SpreadsheetWeb: DUMMYFUNCTION](https://spreadsheetweb.com/google-sheets-excel-dummyfunction/)
- the [`formulas` library](https://formulas.readthedocs.io/en/stable/_modules/formulas/functions/google.html)

Which functions Google wraps is not predictable from their names.

**Why it matters.** Evaluated as written, such a cell always recomputes to its saved value through IFERROR's
fallback. That proves nothing, and a generated app would freeze the value into a "formula".

**What SI now does** (`engine/google.ts`, `inspect.ts`, `reconstruct.ts`):

- **Unwraps the formula.** The cell keeps Google's own formula (for example `=FILTER(…)` or `=REGEXMATCH(…)`), with
  the wrapper kept as `asWritten`.
- **Marks spilled cells.** A `COMPUTED_VALUE` cell is a result, not typed data.
- **Recomputes honestly.** A Google formula whose functions SI evaluates is checked like any formula. Otherwise it
  is reported under its real function name, never counted as proven.
- **Says where the file came from:** a "Made in Google Sheets" finding. It also asks **one question per Google
  formula column**, not one per cell. The default is to bring its results over as the values Google showed, not
  recalculated.
- **States it in verification.** Each such formula is an *unverified* item, with that reason, and the Deployment
  headline says how many were brought over as values.

**A general fix found on the way:** formula translation used to accept a function the generated application cannot
compute. It now refuses it, so such a column falls back to "kept as entered, migrated as is" with a question.
The five corpus workbooks give identical results before and after.

## What is proven, and how

| Claim | Evidence |
|---|---|
| Google's export endpoint returns the .xlsx for a public sheet without credentials; an unknown ID returns 404 | `curl` through this environment's proxy, 2026-12-21, on Google's public API sample sheet: 307 → 200 with `content-disposition: attachment; filename="ExampleSpreadsheet.xlsx"; filename*=UTF-8''Example%20Spreadsheet.xlsx` |
| SI reads a file Google exported | Google's sample export, imported through SI's UI (`scripts/google-walk.mjs`, with `GOOGLE_SAMPLE`) |
| The action follows the redirect, names, stores and inspects; refuses foreign links, unknown and unshared sheets, other organizations and second imports; leaves no project behind on refusal | `tests/google.test.ts`, against a local server replaying Google's recorded answers |
| The export format's formulas are unwrapped, not proven by their fallback, asked about once per column | `tests/engine.test.ts`, "Google Sheets exports" |
| A Google-format workbook becomes a running application whose verification names each Google formula as not recalculated | `fixtures/google-orders.xlsx` through the factory, and through SI's UI: import → approve → build → AppBoundry → open the app → deployment report (`scripts/google-walk.mjs`: 11 of 11 checks, no page errors) |

**Not proven here:**

- **SI's server fetching from Google itself.** `ctx.fetch` connects directly and ignores HTTP proxies, by design.
  This environment's only route out is a proxy, so the action was proven against a local replay of Google's answer
  and the Google side with `curl`. A deployment with direct outbound HTTPS needs nothing more. One whose only route
  out is a proxy cannot use this import; uploading the downloaded .xlsx still works there.
- **Google's answer for a sheet that exists but is not shared.** It was not observed, because no such sheet was
  available. SI does not depend on it: anything that is not an .xlsx is refused with the same instructions.
- **A real Google export that contains Google-only functions.** None was available, and one cannot be made without
  a Google account. `fixtures/google-orders.xlsx` is built in the documented format (its builder says so).

## Limits

- **Snapshot only.** Re-importing makes a new file. Google's export differs byte for byte between downloads of an
  unchanged sheet, so the SHA-256 fingerprint changes even when the content does not.
- **Private sheets are not supported by link.** SI holds no Google account, and FeltKit's Google sign-in proves
  identity only (no Drive or Sheets scopes). The path, not built, would be:
  - a person-owned OAuth integration (FeltKit `docs/CONNECTIONS.md`, `credential.owner: "person"`; marked
    "reference implementation");
  - Google's Drive `files.export` with a read-only scope;
  - a Google OAuth client registered by the operator, possibly subject to Google's verification for that scope.

  Until then, owners of private sheets download the .xlsx and upload it.
- **Google functions SI does not evaluate stay as values.** Examples: `QUERY`, `FILTER`, `REGEXMATCH`, `ARRAYFORMULA`,
  `IMPORTRANGE`, `GOOGLEFINANCE`. The owner is told, and can answer otherwise; implementing them in the evaluator
  is the way to turn them into live rules.
- **Only the export is read.** Apps Script, Google's version history and comments are not part of an .xlsx export.
