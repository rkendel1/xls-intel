# Evaluation corpus: real-world-style business workbooks

These five workbooks are an independent test corpus for measuring how well the product understands spreadsheets it has never seen. Each one models a small business process the way it tends to look after a few years of use. They include cross-sheet lookups, rate tables, a summary sheet and the usual mess: typed overrides, hard-coded constants, inconsistent statuses, numbers stored as text, orphans, duplicates, bad dates, hidden rows, columns and sheets, and free-text notes. All companies and people are fictional.

Each `<slug>.xlsx` has an answer key in `<slug>.expected.json`. The key was written from the workbook design, not by any analysis tool. It lists:

- entities, relationships, calculated columns (one example cell each) and summary cells
- parameters, workflows, overrides, data issues, hidden items, named ranges and tables
- advanced features
- open questions a careful analyst would have to ask the owner

`build-check.txt` records the result of building and checking each workbook.

## Workbooks

**job-costing.xlsx: Ridgeline Builders (building contractor).**
- **Sheets:**
  - Dashboard: KPIs, an array formula for the largest overrun, a SUMPRODUCT of active-job cost, and monthly labour built with EOMONTH.
  - Jobs: 12 jobs with change orders, labour, materials, overhead, budget variance, margin, a health flag and NETWORKDAYS.
  - Timesheets: Excel table `tblTime`, weekly labour by role, with rates from `tblRates` by VLOOKUP and INDEX/MATCH and an overtime multiplier.
  - Materials: dockets with a charge-out price.
  - Change Orders: pending, approved and rejected.
  - Settings: named parameters OverheadRate, TargetMargin and OTMultiplier, plus the rate table `tblRates`.
- **Deliberate imperfections:**
  - Overrides typed over formulas: overhead, margin %, and a materials cost that includes delivery.
  - Hard-coded constants: `*0.12` in one row's overhead, and `*1.1` for markup where Settings has an unused markup %.
  - An approved change order with a trailing space (`"Approved "`), so it is silently excluded from the job's contract value.
  - A lower-case role name.
  - Hours stored as text.
  - A duplicate timesheet row.
  - An orphan job `J-1021`.
  - An impossible text date, `31/04/2026`, which produces the workbook's only `#VALUE!`.
  - A hidden cancelled-job row whose status is outside the validation list.
  - A hidden estimating-reference column.
  - Bid and cancelled jobs counted in the dashboard totals.

**inventory-purchasing.xlsx: Harbour Lane Coffee Supply Co. (cafe-supplies wholesaler).**
- **Sheets:**
  - Stock Summary: stock value, reorder count, and open PO value using SUMPRODUCT over three conditions. Also slow movers (SUMPRODUCT over COUNTIFS with an array criterion), the last movement (INDEX/COUNTA), the last 10 movements (OFFSET) and a category table.
  - Items: Excel table `tblItems`. On hand is summed from movements and on order from PO lines. It also has a reorder flag, a suggested order using CEILING, a stock value and MAXIFS for the last receipt. Formulas use `[#This Row]` structured references.
  - Purchase Orders: one row per line, with the PO status repeated on each line. Description uses XLOOKUP. Expected date uses WORKDAY with supplier lead time. There is a late flag.
  - Movements: opening balances, receipts, issues, adjustments, write-offs and returns, with a signed-quantity formula.
  - Suppliers.
  - Lists (hidden): validation lists, the `DefaultLeadTime` parameter, and the dynamic OFFSET named range `SKUList`.
- **Deliberate imperfections:**
  - A duplicate SKU (an old-price inactive line), which double-counts stock value.
  - A supplier name with a trailing full stop.
  - A blank supplier.
  - A receipt quantity stored as text. On hand is still right, but the PO line still shows the quantity outstanding.
  - An orphan movement SKU `MLK-OAT-1L`.
  - A duplicate issue row.
  - A text date, `2026-11-31`.
  - Statuses `received` and `Sent` on POs that have already arrived.
  - A typed promotional unit cost.
  - A hard-coded 90-day slow-mover window.

**service-scheduling.xlsx: BrightPath Pool & Spa Care (recurring pool/spa servicing).**
- **Sheets:**
  - Dashboard:
    - Overdue and due-soon counts, missed visits, completion rate and revenue this month.
    - Average visit length.
    - NETWORKDAYS with a holiday list.
    - An array formula using FREQUENCY/MATCH to count distinct clients.
    - A per-technician table using SUMPRODUCT.
    - A "next 5 due" list using SMALL with INDEX/MATCH.
  - Schedule: one row per client, mirroring Clients by row position. It has the last completed visit (MAXIFS) and the next due date (EDATE for monthly plans or +7×n for weekly, then WORKDAY with `Holidays`). Due status uses IFS with the `GraceDays` parameter. It also has missed visits (COUNTIFS `"Missed*"`), visits and revenue YTD, tenure (DATEDIF) and the technician name.
  - Clients: 20 clients.
  - Visits: a visit log with a nested-VLOOKUP charge and a TEXT month.
  - Setup: named parameters, `PlanTable`, the technician table `tblTechs` and the `Holidays` list.
- **Deliberate imperfections:**
  - An orphan plan code `PREM`.
  - A duplicate household entered under two client IDs.
  - A blank technician.
  - A text start date, `15th March 2026`.
  - Outcome spelled `completed`, `MISSED - NO ACCESS`, and `No-show`. `No-show` is not in the list and is not counted as missed.
  - A text visit date that makes one client's next-due date a week early.
  - A duplicate visit.
  - Hidden test rows for a non-existent client. They are still counted on the dashboard.
  - A typed next-due override.
  - A hard-coded 7-day "due soon" window.
  - A hidden phone column.

**sales-commission.xlsx: Northfield Office Systems (office-equipment dealer).**
- **Sheets:**
  - Summary:
    - A period selector with a per-rep quota, bookings, attainment and payable for the period and year to date.
    - An array formula (INDEX/MATCH/MAX/IF) that finds the top rep.
    - Won-deal statistics using COUNTIFS, AVERAGEIFS and MAXIFS on table columns.
    - Team totals using SUMPRODUCT over `tblDeals` columns.
    - An INDIRECT-built range for one rep's YTD payable.
  - Deals: Excel table `tblDeals`. Rep name uses XLOOKUP. The quarter label is built from ROUNDUP and MONTH. It has credited value (renewals at `RenewalCredit`), a product SPIFF, a clawback inside `ClawbackDays`, and the team via INDEX/MATCH.
  - Reps: tenure via DATEDIF, an email built with LEFT/MID/FIND, and a hidden salary column.
  - Commission Calc: a rep × quarter grid with dates parsed from `Q3-2026` and EOMONTH. The tier rate uses approximate-match VLOOKUP on the named range `Tiers`. It also has an accelerator (`AccelMult`), SPIFFs, clawbacks, a manual adjustment and reason, a total floored at zero, and the tier name via MATCH type 1.
  - Plan Rates: the tier table, parameters and SPIFFs.
  - 2025 Plan (hidden): last year's tier table.
- **Deliberate imperfections:**
  - A deal value stored as text. SUMIFS drops it, so the rep's bookings are understated, but SUMPRODUCT still counts it.
  - Status `Closed-Won`, which earns nothing, and `closed won`, which still counts.
  - An orphan rep `R08`.
  - A duplicate deal.
  - A blank deal type.
  - One row with renewal credit hard-coded as 0.5.
  - Clawback rate 0.06 and quota ÷4 hard-coded, although both exist as parameters.
  - A typed tier rate and a typed exit payout.
  - A split deal handled by offsetting manual adjustments.

**ar-payments.xlsx: Copperfield Print & Signage (accounts receivable).**
- **Sheets:**
  - Aging Summary:
    - Aging buckets with counts, amounts and %.
    - Total receivables versus the aged total.
    - Overdue amount, DSO, average days to pay and average open age.
    - Balance-weighted age as an array formula.
    - The largest debtor via INDEX/MATCH/MAX.
    - Unapplied cash, collections this month and the dispute count.
    - A "status says paid but balance open" check using SUMPRODUCT with UPPER.
    - Customers per collections stage.
  - Customers: open balance, oldest invoice age (MAXIFS), over-limit flag, and a collections stage from MAXIFS inside an approximate VLOOKUP on the `Dunning` ladder.
  - Invoices: Excel table `tblInvoices`. Due date uses terms looked up through the customer, with EOMONTH for "30 EOM" terms. It also has paid from payments, balance, a manually typed status, days outstanding and overdue from TODAY(), an aging bucket and a TEXT month.
  - Payments: days to pay via INDEX/MATCH.
  - Settings: `GSTRate`, `AsAt` (=TODAY()), `SmallBalance`, `TermsTable` and `Dunning`.
- **Deliberate imperfections:**
  - GST hard-coded as 0.1 and fallback terms hard-coded as 30.
  - A customer with blank terms.
  - A duplicate customer (same email under two IDs).
  - An orphan customer `C015` on an open invoice.
  - Status casing `paid` and `PAID`.
  - A payment stored as text `7,001.50`, so an invoice marked Paid still shows the full balance.
  - A duplicate payment with the same bank reference, which overpays an invoice.
  - An unapplied payment.
  - A payment to a pre-system invoice.
  - A text date `15/13/2026`.
  - A typed zero balance for unbanked cash.
  - A typed extended due date.
  - A voided invoice hidden rather than deleted, which still counts in aging.
  - A hidden email column.

## Rebuild

```bash
python3 -I corpus/build_corpus.py
```

Requirements:
- `openpyxl`
- `soffice`, for LibreOffice headless

How the build works:
- The script writes each workbook with openpyxl, then recalculates and re-saves it through LibreOffice headless, the same technique as `fixtures/build_order_tracker.py`.
- It then checks the saved XML: every formula cell must carry a cached value, and every calculation and override cell in the answer key must exist as described. The results go to `build-check.txt`.
- The data dates are fixed (2026). Formulas using TODAY() take their cached values from the build date, so aging, due status, tenure and similar values change if you rebuild on another day.

Known LibreOffice effects:
- LibreOffice 24.2 does not implement XLOOKUP. The XLOOKUP columns (`Purchase Orders!E` and `Deals!D`) keep their formulas but carry cached `#NAME?` values. Nothing depends on them.
- `Timesheets!K41` shows `#VALUE!` by design, because of the bad text date.
- No other formula cell has an error or a missing cached value.
