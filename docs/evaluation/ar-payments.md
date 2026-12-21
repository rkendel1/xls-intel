# ar-payments

**What it is (answer key):** A print and signage business tracks customer invoices, applies payments, and ages unpaid balances to decide who to chase and how hard.

**What SI said it is:** Tracks invoices from Open to Written Off for customers, calculating customer, gst, total, paid, balance, days outstanding, days overdue, aging bucket, month, and summarises them in Aging Summary, Aging Summary: Collections stage.

## Compatibility

| | |
|---|---|
| Format, size | xlsx, 31 KB |
| Sheets | 5 |
| Formulas | 499; 330 refer to another sheet; 75 volatile |
| Recalculation coverage | 424 of 499 formula cells could be checked (85.0%); the rest: 0 not parsed, 0 use unsupported functions, 75 depend on today's date |
| Recalculation agreement | 424 of 424 checked cells recompute to the cached value (100.0%); 424 of all 499 formulas (85.0%) are proven |
| Date-dependent cells | 75 of 75 agree when computed as of the file's last save (2026-12-21); kept apart from the strict check |
| Differences | 0 different values, 0 where SI gets an error, 0 where the *saved* value is an error and SI computes one |
| Not evaluated | 0 cells |
| Named ranges, tables | 5 names, 1 tables |
| Validations, conditional formats | 4, 4 |
| Hand-typed values in formula columns | 1 |
| Macros, external links | none, 0 |


## Reconstruction against the answer key

Rules: an entity matches when SI found a record type on the same sheet with its header within one row. A relationship
matches when that entity's field with the same header refers to the expected entity, fully when the referenced field
matches too. A calculation scores fully when its cell recomputes to the cached value *and* SI modelled it (as a rule on a
record type or a report output). A data issue is surfaced when a finding or open question cites evidence on that cell
or a narrow range overlapping it.

### Entities — 5/5 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | PaymentTerms (Settings, header row 8, 5 records) | found as "settingsTerm", 5 rows |
| ✔ | DunningStage (Settings, header row 8, 6 records) | found as "settingsDaysOverdueFrom", 6 rows |
| ✔ | Customer (Customers, header row 1, 14 records) | found as "customer", 14 rows |
| ✔ | Invoice (Invoices, header row 1, 37 records) | found as "invoice", 37 rows |
| ✔ | Payment (Payments, header row 1, 33 records) | found as "payment", 33 rows |

No extra record types.

### Relationships — 4/4 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Invoice.Cust ID → Customer.Cust ID | invoice.custId → customer.custId |
| ✔ | Payment.Invoice No → Invoice.Invoice No | payment.invoiceNo → invoice.invoiceNo |
| ✔ | Payment.Cust ID → Customer.Cust ID | payment.custId → customer.custId |
| ✔ | Customer.Terms → PaymentTerms.Terms | customer.terms → settingsTerm.terms |

### Calculations — 26/37 fully, 11 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Customers!G2 Open Balance | recomputes to the cached value; rule on customer.openBalance |
| ✔ | Customers!H2 Oldest Invoice (days) | recomputes to the cached value; rule on customer.oldestInvoiceDays |
| ✔ | Customers!I2 Over Limit | recomputes to the cached value; rule on customer.overLimit |
| ◐ | Customers!J2 Collections Stage | recomputes to the cached value; not modelled |
| ✔ | Invoices!D2 Customer | recomputes to the cached value; rule on invoice.customer |
| ✔ | Invoices!G2 GST | recomputes to the cached value; rule on invoice.gst |
| ✔ | Invoices!H2 Total | recomputes to the cached value; rule on invoice.total |
| ◐ | Invoices!I2 Due Date | recomputes to the cached value; not modelled |
| ✔ | Invoices!J2 Paid | recomputes to the cached value; rule on invoice.paid |
| ✔ | Invoices!L2 Balance | recomputes to the cached value; rule on invoice.balance |
| ✔ | Invoices!N2 Days Outstanding | date-dependent; recomputes to the cached value as of the file's save date; rule on invoice.daysOutstanding |
| ✔ | Invoices!O2 Days Overdue | date-dependent; recomputes to the cached value as of the file's save date; rule on invoice.daysOverdue |
| ✔ | Invoices!P2 Aging Bucket | recomputes to the cached value; rule on invoice.agingBucket |
| ✔ | Invoices!Q2 Month | recomputes to the cached value; rule on invoice.month |
| ✔ | Payments!H2 Days to Pay | recomputes to the cached value; rule on payment.daysToPay |
| ✔ | Aging Summary!B2 | recomputes to the cached value; report output |
| ✔ | Aging Summary!B5 Invoices in bucket | recomputes to the cached value; report output |
| ✔ | Aging Summary!C5 Amount in bucket | recomputes to the cached value; report output |
| ◐ | Aging Summary!D5 % of AR in bucket | recomputes to the cached value; not modelled |
| ◐ | Aging Summary!B9 Total invoices aged | recomputes to the cached value; not modelled |
| ◐ | Aging Summary!C9 Total aged balance | recomputes to the cached value; not modelled |
| ◐ | Aging Summary!D9 Total % | recomputes to the cached value; not modelled |
| ✔ | Aging Summary!B11 Total receivables (all balances) | recomputes to the cached value; report output |
| ✔ | Aging Summary!B12 Overdue amount | recomputes to the cached value; report output |
| ◐ | Aging Summary!B13 DSO (90-day) | recomputes to the cached value; not modelled |
| ✔ | Aging Summary!B14 Average days to pay | recomputes to the cached value; report output |
| ✔ | Aging Summary!B15 Average age of open invoices | recomputes to the cached value; report output |
| ✔ | Aging Summary!B16 Balance-weighted age (days) | recomputes to the cached value; report output |
| ✔ | Aging Summary!B17 Largest debtor | recomputes to the cached value; report output |
| ◐ | Aging Summary!C17 Largest debtor balance | recomputes to the cached value; not modelled |
| ✔ | Aging Summary!B18 Customers over credit limit | recomputes to the cached value; report output |
| ✔ | Aging Summary!B19 Unapplied cash | recomputes to the cached value; report output |
| ✔ | Aging Summary!B20 Collected this month | recomputes to the cached value; report output |
| ✔ | Aging Summary!B21 Invoices in dispute | recomputes to the cached value; report output |
| ◐ | Aging Summary!B22 Marked Paid but balance open | recomputes to the cached value; not modelled |
| ◐ | Aging Summary!A25 Collections stage (row) | recomputes to the cached value; not modelled |
| ◐ | Aging Summary!B25 Customers at stage | recomputes to the cached value; not modelled |

### Parameters — 3/4 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | GST rate (Settings!B3, GSTRate) | found as gstrate = 0.1 |
| ✔ | As at date (Settings!B4, AsAt) | found as asAt = 46377 |
| ✔ | Small balance threshold (Settings!B5, SmallBalance) | found as smallBalance = 5 |
| ✖ | Default terms (days) (Settings!B6) | not found |

### Workflows — 1/2 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Invoice.Status (derived): Open / Part Paid / Paid / Disputed / Written Off | found: Open / Part Paid / Paid / Disputed / Written Off |
| ✖ | Customer (derived).Collections Stage (derived): Current / Reminder email / Phone call / Final notice / Stop supply / Refer to agency / Clear | not found (a derived status: computed, not a workflow people move through) |

### Hand-typed overrides — 1/2 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✖ | Invoices!I27: due date typed (extended terms agreed) instead of the terms formula | not found |
| ✔ | Invoices!L37: balance typed as 0 (cash received but no payment recorded) instead of the formula | found on invoice.balance |

### Data issues — 11/16 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | [blank] Customers!C11: C010 has no payment terms; invoice due dates fall back to a hard-coded 30 days | cited by: Terms is blank in 1 row(s) \| Customers!C11 has no Terms. What should it be? |
| ✖ | [duplicate] Customers!A15: C014 'Riverside Dental Group' is the same customer as C006 'Riverside Dental' (same email); balances split across two IDs | not surfaced |
| ✔ | [inconsistent] Invoices!G2:G38: hard-coded constant: GST computed with 0.1 typed into the formula, duplicating Settings!B3 (GSTRate) | cited by: GST is calculated \| Rule: GST |
| ✔ | [inconsistent] Invoices!I2:I38: hard-coded constant: fallback terms of 30 days (and EOM + 30) typed into the formula, duplicating Settings!B6 | cited by: Due Date is calculated \| What does Due Date (=IFERROR(IF(VLOOKUP(INDEX(Customers!$C$2:$C$50,MATCH(C2,Customers!$A$2:$A$50,0)),TermsTable,3,FALSE())="EOM",EOMONTH(B2,0)+30,B2+VLOOKUP(INDEX(Customers!$C$2:$C$50,MATCH(C2,Customers!$A$2:$A$50,0)),TermsTable,2,FALSE())),B2+30)) mean in business terms? It could not be mapped to the table's fields. |
| ✔ | [inconsistent] Invoices!M4: status 'paid' in lower case | cited by: Status "Paid" is typed 3 ways \| Are "Paid", "paid", "PAID" in Invoices Status the same thing? |
| ✔ | [inconsistent] Invoices!M16: status 'PAID' in upper case | cited by: Status "Paid" is typed 3 ways \| Are "Paid", "paid", "PAID" in Invoices Status the same thing? |
| ✖ | [inconsistent] Invoices!M6: status says Paid but Balance shows the full amount outstanding because the payment amount was stored as text | not surfaced |
| ✔ | [inconsistent] Invoices!L37: balance typed 0 and status Paid, but no payment exists (cash not yet banked) | cited by: Balance overridden by hand in L37 \| Make Balance overrides explicit |
| ✔ | [orphan] Invoices!C35: customer C015 does not exist; Customer shows UNKNOWN, due date falls back to 30 days, and the balance is in no customer's total | cited by: Cust ID C015 is not in Customers \| C015 (C35) is not a known customer. Is it a new customer that should be added, or a mistake? |
| ✔ | [duplicate] Invoices!A33: invoice number INV-2431 appears twice: the voided original (hidden row 32) still carries a balance and is counted in aging; any payment would be counted against both | cited by: Duplicate Invoice No INV-2431 \| 2 rows share Invoice No "INV-2431" (Invoices rows 32, 33). Are they different invoices, or one entered twice? |
| ✖ | [blank] Invoices!K: Credits blank on most rows (treated as zero) | not surfaced |
| ✔ | [text-number] Payments!E3: amount stored as text '7,001.50' (with thousands separator); Invoices Paid SUMIFS ignores it so INV-2405 looks unpaid | cited by: Amount in E3 is a number stored as text \| Payments!E3 stores Amount as text ("7,001.50"). Migrate it as the number 7001.5? |
| ✖ | [duplicate] Payments!A15: payment for INV-2413 entered twice with the same bank reference; invoice shows a negative balance (overpaid) | not surfaced |
| ✖ | [blank] Payments!D28: unapplied payment (no invoice number); counted as unapplied cash, not against any invoice | not surfaced |
| ✔ | [orphan] Payments!D19: payment against INV-2399, which is not in Invoices (pre-system invoice) | cited by: Invoice No INV-2399 is not in Invoices \| INV-2399 (D19) is not a known invoice. Is it a new invoice that should be added, or a mistake? |
| ✔ | [malformed-date] Payments!B32: '15/13/2026' is text and not a valid date (month 13); Days to Pay is blank | cited by: Date in B32 is a date stored as text \| Payments!B32 holds "15/13/2026" as Date. What date was meant? |

### Hidden content — 0/2 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✖ | hidden column Customers!F:F | hidden rows and columns are not read by the inspection |
| ✖ | hidden row Invoices!32:32 | hidden rows and columns are not read by the inspection |

### Named ranges — 5/5 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | GSTRate | read |
| ✔ | AsAt | read |
| ✔ | SmallBalance | read |
| ✔ | TermsTable | read |
| ✔ | Dunning | read |

### Tables — 1/1 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | tblInvoices | read |

### Advanced formulas — 6/6 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | MAXIFS inside VLOOKUP approximate match at Customers!J2 | recomputes to the cached value |
| ✔ | EOMONTH + nested INDEX/MATCH inside VLOOKUP at Invoices!I2 | recomputes to the cached value |
| ✔ | TODAY() in row formulas at Invoices!N2:O2 | date-dependent; recomputes to the cached value as of the file's save date |
| ✔ | array formula (CSE) at Aging Summary!B16 | recomputes to the cached value |
| ✔ | SUMPRODUCT at Aging Summary!B22 | recomputes to the cached value |
| ✔ | INDEX/MATCH on MAX at Aging Summary!B17 | recomputes to the cached value |

### Ambiguities

The key lists 9 questions a person would need to answer; SI raised 16 open questions. These are free text and are not matched automatically.

## Generated application

- Steps: typecheck=0, build=0; behaviour tests 5 passed, 0 failed.
- Migration: customer 14, invoice 37, payment 33, settingsTerm 5, settingsDaysOverdueFrom 6 records (7 flagged for a person to check).
- Verification: **passed** — verified 352, partial 74, unverified 1, difference 16, approved-change 8.

Where each category comes from (in this evaluation SI's default decisions were accepted on the customer's behalf, so
"approved-change" means *a change the default decisions make*, not one a customer approved):

| Category | Kind | Reason | Count | Examples |
|---|---|---|---|---|
| Change under the default decisions | migration | migrated as the approved assumptions say | 7 | Customers Customers!11: Terms blank at Customers!C11: review; Invoices Invoices!33: Duplicate INV-2431 at Invoices row 33: migrated as INV-2431-2; Invoices Invoices!35: Cust ID C015 is not a known customers (unlinked) |
| Change under the default decisions | calculation | kept as a recorded override | 1 | Invoices INV-2435 balance |
| Difference requiring customer review | report | needs your review: migration converted a value from text, and the workbook computed with the text | 9 | Aging Summary: 90+ invoices; Aging Summary: 90+ amount; Aging Summary: Total receivables (all balances) |
| Difference requiring customer review | calculation | needs your review: migration converted a value from text, and the workbook computed with the text; the application applies the approved rule to the converted value | 7 | Customers C001 openBalance; Customers C001 oldestInvoiceDays; Customers C001 overLimit |
| Partially verified | calculation | depends on today's date: the workbook's value was true on the day it was saved; the formula is the same | 74 | Invoices INV-2401 daysOutstanding; Invoices INV-2401 daysOverdue; Invoices INV-2402 daysOutstanding |
| Unverified | behaviour | the workbook holds no users; owner/editor/viewer were approved as an assumption | 1 | Who may do what in your business (roles were assumed, not observed) |
| Verified | calculation | matches the workbook | 326 | Customers C002 openBalance; Customers C002 oldestInvoiceDays; Customers C002 overLimit |
| Verified | report | matches the workbook | 10 | Aging Summary: 0-30 invoices; Aging Summary: 0-30 amount; Aging Summary: 31-60 invoices |
| Verified | migration | matches the workbook | 5 | Customers: 14 of 14 workbook rows present; Invoices: 37 of 37 workbook rows present; Payments: 33 of 33 workbook rows present |
| Verified | calculation | independent evaluation by Spreadsheet Intelligence's engine over the application's current records | 5 | Customers: application computes what the approved specification computes (42 values, 14 records); Invoices: application computes what the approved specification computes (333 values, 37 records); Payments: application computes what the approved specification computes (33 values, 33 records) |
| Verified | behaviour | generated behaviour test, run against the artifact | 5 | migrated records compute what the workbook computed; roles: viewers read only; editors write but do not remove or import; rules hold for new records: required, lists, references and unique identifiers |
| Verified | runtime | module sha256 419611a7475af2b3…, environment production | 1 | Application answers on AppBoundry |

Differences requiring customer review (first 12):

| Subject | Expected | App |
|---|---|---|
| Customers C001 openBalance (Customers!G2) | 7141.75 | 140.25 |
| Customers C001 oldestInvoiceDays (Customers!H2) | 178 | 43 |
| Customers C001 overLimit (Customers!I2) | "OVER" | "" |
| Invoices INV-2405 paid (Invoices!J6) | 0 | 7001.5 |
| Invoices INV-2405 balance (Invoices!L6) | 7001.5 | 0 |
| Invoices INV-2405 agingBucket (Invoices!P6) | "90+" | "Paid" |
| Payments PMT-7730 daysToPay (Payments!H32) | "" | -46215 |
| Aging Summary: 90+ invoices (Aging Summary!B8) | 5 | 4 |
| Aging Summary: 90+ amount (Aging Summary!C8) | 15730.75 | 8729.25 |
| Aging Summary: Total receivables (all balances) (Aging Summary!B11) | 27921.5 | 20920 |
| Aging Summary: Overdue amount (Aging Summary!B12) | 16789.5 | 9788 |
| Aging Summary: Average days to pay (Aging Summary!B14) | 25.4 | -1466.2 |

