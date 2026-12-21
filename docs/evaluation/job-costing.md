# job-costing

**What it is (answer key):** A building contractor tracks each job's contract value, approved change orders, labour, materials and overhead costs against budget to see margin and which jobs are over budget.

**What SI said it is:** Tracks jobs from Bid to Invoiced, calculating approved cos, revised contract, labour cost, materials cost, overhead, total cost, cost variance, margin $, margin %, health, working days, and summarises them in Dashboard.

## Compatibility

| | |
|---|---|
| Format, size | xlsx, 31 KB |
| Sheets | 6 |
| Formulas | 424; 199 refer to another sheet; 11 volatile |
| Recalculation coverage | 413 of 424 formula cells could be checked (97.4%); the rest: 0 not parsed, 0 use unsupported functions, 11 depend on today's date |
| Recalculation agreement | 413 of 413 checked cells recompute to the cached value (100.0%); 413 of all 424 formulas (97.4%) are proven |
| Date-dependent cells | 11 of 11 agree when computed as of the file's last save (2026-12-21); kept apart from the strict check |
| Differences | 0 different values, 0 where SI gets an error, 0 where the *saved* value is an error and SI computes one |
| Not evaluated | 0 cells |
| Named ranges, tables | 3 names, 2 tables |
| Validations, conditional formats | 4, 4 |
| Hand-typed values in formula columns | 3 |
| Macros, external links | none, 0 |


## Reconstruction against the answer key

Rules: an entity matches when SI found a record type on the same sheet with its header within one row. A relationship
matches when that entity's field with the same header refers to the expected entity, fully when the referenced field
matches too. A calculation scores fully when its cell recomputes to the cached value *and* SI modelled it (as a rule on a
record type or a report output). A data issue is surfaced when a finding or open question cites evidence on that cell
or a narrow range overlapping it.

### Entities — 4/5 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✖ | LabourRate (Settings, header row 3, 7 records) | not found |
| ✔ | TimesheetEntry (Timesheets, header row 1, 40 records) | found as "timesheet", 40 rows |
| ✔ | MaterialPurchase (Materials, header row 1, 28 records) | found as "material", 28 rows |
| ✔ | ChangeOrder (Change Orders, header row 1, 10 records) | found as "changeOrder", 10 rows |
| ✔ | Job (Jobs, header row 1, 12 records) | found as "job", 12 rows |

No extra record types.

### Relationships — 3/4 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | TimesheetEntry.Job → Job.Job ID | timesheet.job → job.jobId |
| ✖ | TimesheetEntry.Role → LabourRate.Role | timesheet.role not recognised as a reference |
| ✔ | MaterialPurchase.Job → Job.Job ID | material.job → job.jobId |
| ✔ | ChangeOrder.Job → Job.Job ID | changeOrder.job → job.jobId |

### Calculations — 29/33 fully, 4 partly

| | Expected | Engine |
|---|---|---|
| ◐ | Timesheets!G2 Cost Rate | recomputes to the cached value; not modelled |
| ◐ | Timesheets!H2 Charge Rate | recomputes to the cached value; not modelled |
| ✔ | Timesheets!I2 Labour Cost | recomputes to the cached value; rule on timesheet.labourCost |
| ✔ | Timesheets!J2 Charge Value | recomputes to the cached value; rule on timesheet.chargeValue |
| ✔ | Timesheets!K2 Week Ending | recomputes to the cached value; rule on timesheet.weekEnding |
| ✔ | Materials!H2 Cost | recomputes to the cached value; rule on material.cost |
| ✔ | Materials!I2 Charge Out | recomputes to the cached value; rule on material.chargeOut |
| ✔ | Change Orders!I2 Days Open | date-dependent; recomputes to the cached value as of the file's save date; rule on changeOrder.daysOpen |
| ✔ | Jobs!H2 Approved COs | recomputes to the cached value; rule on job.approvedCos |
| ✔ | Jobs!I2 Revised Contract | recomputes to the cached value; rule on job.revisedContract |
| ✔ | Jobs!J2 Labour Cost | recomputes to the cached value; rule on job.labourCost |
| ✔ | Jobs!K2 Materials Cost | recomputes to the cached value; rule on job.materialsCost |
| ✔ | Jobs!L2 Overhead | recomputes to the cached value; rule on job.overhead |
| ✔ | Jobs!M2 Total Cost | recomputes to the cached value; rule on job.totalCost |
| ✔ | Jobs!O2 Cost Variance | recomputes to the cached value; rule on job.costVariance |
| ✔ | Jobs!P2 Margin $ | recomputes to the cached value; rule on job.margin |
| ✔ | Jobs!Q2 Margin % | recomputes to the cached value; rule on job.margin2 |
| ✔ | Jobs!R2 Health | recomputes to the cached value; rule on job.health |
| ✔ | Jobs!S2 Working Days | recomputes to the cached value; rule on job.workingDays |
| ✔ | Dashboard!B2 | date-dependent; recomputes to the cached value as of the file's save date; report output |
| ✔ | Dashboard!B4 Active jobs | recomputes to the cached value; report output |
| ✔ | Dashboard!B5 Contract value incl. approved COs | recomputes to the cached value; report output |
| ✔ | Dashboard!B6 Total cost to date | recomputes to the cached value; report output |
| ◐ | Dashboard!B7 Overall margin % | recomputes to the cached value; not modelled |
| ✔ | Dashboard!B8 Jobs over budget | recomputes to the cached value; report output |
| ✔ | Dashboard!B9 Cost on active jobs | recomputes to the cached value; report output |
| ✔ | Dashboard!B10 Largest overrun (active job) | recomputes to the cached value; report output |
| ✔ | Dashboard!B11 Best margin job | recomputes to the cached value; report output |
| ✔ | Dashboard!B12 Pending change orders | recomputes to the cached value; report output |
| ◐ | Dashboard!B13 Labour hours this FY | recomputes to the cached value; not modelled |
| ✔ | Dashboard!B16 Month label | recomputes to the cached value; report output |
| ✔ | Dashboard!C16 Labour hours (month) | recomputes to the cached value; report output |
| ✔ | Dashboard!D16 Labour cost (month) | recomputes to the cached value; report output |

### Parameters — 3/5 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Overhead allocation % (Settings!B3, OverheadRate) | found as overheadRate = 0.12 |
| ✔ | Target margin % (Settings!B4, TargetMargin) | found as targetMargin = 0.18 |
| ✔ | Overtime multiplier (Settings!B5, OTMultiplier) | found as otmultiplier = 1.5 |
| ✖ | Materials markup % (Settings!B6) | not found |
| ✖ | Financial year start (Settings!B7) | not found |

### Workflows — 2/2 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Job.Status: Bid / Active / On Hold / Complete / Invoiced | found: Bid / Active / On Hold / Complete / Invoiced |
| ✔ | ChangeOrder.Status: Pending / Approved / Rejected | found: Pending / Approved / Rejected |

### Hand-typed overrides — 3/3 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Materials!H23: typed total including an $85 delivery fee instead of Qty x Unit Cost | found on material.cost |
| ✔ | Jobs!L3: overhead typed as a fixed amount (agreed with accountant) instead of the allocation formula | found on job.overhead |
| ✔ | Jobs!Q11: Margin % typed as 22% (figure from the final invoice) over the formula | found on job.margin2 |

### Data issues — 10/13 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | [text-number] Timesheets!E19: Hours stored as text; Labour Cost coerces it, but the Dashboard SUMIFS of hours ignores it | cited by: Hours in E19 is a number stored as text \| Timesheets!E19 stores Hours as text ("15.5"). Migrate it as the number 15.5? |
| ✔ | [inconsistent] Timesheets!D32: role typed in lower case ('carpenter'); lookups are case-insensitive so it still resolves | cited by: Role "Carpenter" is typed 2 ways \| Are "Carpenter", "carpenter" in Timesheets Role the same thing? |
| ✔ | [duplicate] Timesheets!A21:L21: exact duplicate of row 20; labour cost for J-1008 is double-counted | cited by: Timesheets row 21 repeats row 20 \| Timesheets rows 20 and 21 are identical. Was the same thing entered twice? |
| ✔ | [orphan] Timesheets!B40: job J-1021 does not exist in Jobs (probably a typo for J-1012); its cost is not attributed to any job | cited by: Job J-1021 is not in Jobs \| J-1021 (B40) is not a known job. Is it a new job that should be added, or a mistake? |
| ✔ | [malformed-date] Timesheets!A41: '31/04/2026' is text and not a real date (April has 30 days); Week Ending shows #VALUE! | cited by: Date in A41 is a date stored as text \| Timesheets!A41 holds "31/04/2026" as Date. What date was meant? |
| ✔ | [blank] Timesheets!F: OT Hours is blank on most rows; blank is treated as zero | cited by: Timesheets row 13 repeats row 12 \| Timesheets row 21 repeats row 20 |
| ✔ | [inconsistent] Materials!I2:I29: hard-coded constant: Charge Out multiplies by 1.1, duplicating Settings!B6 (Materials markup %) which no formula uses | cited by: Charge Out is calculated \| Rule: Charge Out |
| ✔ | [inconsistent] Change Orders!F6: status 'Approved ' has a trailing space, so the Approved COs SUMIFS on Jobs does not count this $3,450 for J-1006 | cited by: Status has values outside its list \| Status "Approved" is typed 3 ways |
| ✔ | [inconsistent] Change Orders!F8: status typed in lower case ('approved'); SUMIFS is case-insensitive so it is still counted | cited by: Status "Approved" is typed 3 ways \| Are "Approved", "Approved ", "approved" in Change Orders Status the same thing? |
| ✖ | [blank] Change Orders!G4: Approved By / Approved Date blank on pending and rejected change orders | not surfaced |
| ✖ | [inconsistent] Jobs!L9: hard-coded constant: overhead uses 0.12 typed into the formula instead of the OverheadRate named range | not surfaced |
| ✔ | [inconsistent] Jobs!D12: status 'Cancelled' is not in the Status validation list (Bid, Active, On Hold, Complete, Invoiced); row is hidden | cited by: Status has values outside its list |
| ✖ | [blank] Jobs!E8:F8: bid job has no start/finish dates; active jobs have no finish date | not surfaced |

### Hidden content — 0/2 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✖ | hidden row Jobs!12:12 | hidden rows and columns are not read by the inspection |
| ✖ | hidden column Jobs!U:U | hidden rows and columns are not read by the inspection |

### Named ranges — 3/3 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | OverheadRate | read |
| ✔ | TargetMargin | read |
| ✔ | OTMultiplier | read |

### Tables — 2/2 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | tblRates | read |
| ✔ | tblTime | read |

### Advanced formulas — 9/9 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | SUMPRODUCT at Dashboard!B9 | recomputes to the cached value |
| ✔ | array formula (CSE) at Dashboard!B10 | recomputes to the cached value |
| ✔ | INDEX/MATCH at Dashboard!B11 | recomputes to the cached value |
| ✔ | VLOOKUP against an Excel table name at Timesheets!G2 | recomputes to the cached value |
| ✔ | INDEX/MATCH at Timesheets!H2 | recomputes to the cached value |
| ✔ | WEEKDAY date arithmetic at Timesheets!K2 | recomputes to the cached value |
| ✔ | NETWORKDAYS at Jobs!S2 | recomputes to the cached value |
| ✔ | EOMONTH / TEXT date bucketing at Dashboard!B16:D21 | recomputes to the cached value |
| ✔ | named ranges used in formulas at Jobs!L2, Jobs!R2, Timesheets!I2 | recomputes to the cached value |

### Ambiguities

The key lists 8 questions a person would need to answer; SI raised 18 open questions. These are free text and are not matched automatically.

## Generated application

- Steps: typecheck=0, build=0; behaviour tests 5 passed, 0 failed.
- Migration: job 12, timesheet 40, material 28, changeOrder 10 records (6 flagged for a person to check).
- Verification: **passed** — verified 342, partial 10, unverified 1, difference 4, approved-change 9.

Where each category comes from (in this evaluation SI's default decisions were accepted on the customer's behalf, so
"approved-change" means *a change the default decisions make*, not one a customer approved):

| Category | Kind | Reason | Count | Examples |
|---|---|---|---|---|
| Change under the default decisions | migration | migrated as the approved assumptions say | 6 | Jobs Jobs!3: Overhead override kept from Jobs!L3; Jobs Jobs!11: Margin % override kept from Jobs!Q11; Timesheets Timesheets!19: Hours "15.5" stored as text at Timesheets!E19, migrated as 15.5 |
| Change under the default decisions | calculation | kept as a recorded override | 3 | Jobs J-1002 overhead; Jobs J-1010 margin2; Materials DK4637 cost |
| Difference requiring customer review | report | needs your review: migration converted a value from text, and the workbook computed with the text | 2 | Dashboard: Cost on active jobs; Dashboard: Largest overrun (active job) |
| Difference requiring customer review | calculation | needs your review: migration converted a value from text, and the workbook computed with the text; the application applies the approved rule to the converted value | 1 | Timesheets Timesheets!41 weekEnding |
| Difference requiring customer review | report | needs your review: migration converted timesheet.hours, timesheet.date from text, and the workbook computed with the text | 1 | Dashboard: 46266 labourHours |
| Partially verified | calculation | depends on today's date: the workbook's value was true on the day it was saved; the formula is the same | 10 | Change Orders CO-01 daysOpen; Change Orders CO-02 daysOpen; Change Orders CO-03 daysOpen |
| Unverified | behaviour | the workbook holds no users; owner/editor/viewer were approved as an assumption | 1 | Who may do what in your business (roles were assumed, not observed) |
| Verified | calculation | matches the workbook | 304 | Jobs J-1001 approvedCos; Jobs J-1001 revisedContract; Jobs J-1001 labourCost |
| Verified | report | matches the workbook | 24 | Dashboard: 46204 label; Dashboard: 46204 labourHours; Dashboard: 46204 labourCost |
| Verified | behaviour | generated behaviour test, run against the artifact | 5 | migrated records compute what the workbook computed; roles: viewers read only; editors write but do not remove or import; rules hold for new records: required, lists, references and unique identifiers |
| Verified | migration | matches the workbook | 4 | Jobs: 12 of 12 workbook rows present; Timesheets: 40 of 40 workbook rows present; Materials: 28 of 28 workbook rows present |
| Verified | calculation | independent evaluation by Spreadsheet Intelligence's engine over the application's current records | 4 | Jobs: application computes what the approved specification computes (132 values, 12 records); Timesheets: application computes what the approved specification computes (120 values, 40 records); Materials: application computes what the approved specification computes (56 values, 28 records) |
| Verified | runtime | module sha256 d3e133e0c7db3c6f…, environment production | 1 | Application answers on AppBoundry |

Differences requiring customer review (first 4):

| Subject | Expected | App |
|---|---|---|
| Timesheets Timesheets!41 weekEnding (Timesheets!K41) | {"err":"#VALUE!"} | 1 |
| Dashboard: 46266 labourHours (Dashboard!C18) | 76 | 91.5 |
| Dashboard: Cost on active jobs (Dashboard!B9) | 49110.21 | 0 |
| Dashboard: Largest overrun (active job) (Dashboard!B10) | 2283.84 | {"err":"#VALUE!"} |

