# service-scheduling

**What it is (answer key):** A pool and spa maintenance business schedules recurring service visits for clients on weekly to annual plans, logs each visit, and works out who is due or overdue.

**What SI said it is:** Tracks schedule for clients and for setup, calculating last completed, days until due, missed (90d), visits ytd, revenue ytd, and summarises them in Dashboard, Dashboard: Next due client.

## Compatibility

| | |
|---|---|
| Format, size | xlsx, 28 KB |
| Sheets | 5 |
| Formulas | 432; 372 refer to another sheet; 112 volatile |
| Recalculation coverage | 320 of 432 formula cells could be checked (74.1%); the rest: 0 not parsed, 0 use unsupported functions, 112 depend on today's date |
| Recalculation agreement | 320 of 320 checked cells recompute to the cached value (100.0%); 320 of all 432 formulas (74.1%) are proven |
| Date-dependent cells | 112 of 112 agree when computed as of the file's last save (2026-12-21); kept apart from the strict check |
| Differences | 0 different values, 0 where SI gets an error, 0 where the *saved* value is an error and SI computes one |
| Not evaluated | 0 cells |
| Named ranges, tables | 4 names, 1 tables |
| Validations, conditional formats | 6, 3 |
| Hand-typed values in formula columns | 0 |
| Macros, external links | none, 0 |


## Reconstruction against the answer key

Rules: an entity matches when SI found a record type on the same sheet with its header within one row. A relationship
matches when that entity's field with the same header refers to the expected entity, fully when the referenced field
matches too. A calculation scores fully when its cell recomputes to the cached value *and* SI modelled it (as a rule on a
record type or a report output). A data issue is surfaced when a finding or open question cites evidence on that cell
or a narrow range overlapping it.

### Entities — 4/4 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | ServicePlan (Setup, header row 7, 5 records) | found as "setupPlanCode", 5 rows |
| ✔ | Technician (Setup, header row 7, 4 records) | found as "setupTechId", 4 rows |
| ✔ | Client (Clients, header row 1, 20 records) | found as "client", 20 rows |
| ✔ | Visit (Visits, header row 1, 39 records) | found as "visit", 39 rows |

Record types SI found that the key does not have (false positives or summaries): schedule (Schedule A1:O21, 20 rows).

### Relationships — 4/4 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Client.Plan → ServicePlan.Plan Code | client.plan → setupPlanCode.planCode |
| ✔ | Client.Tech → Technician.Tech ID | client.tech → setupTechId.techId |
| ✔ | Visit.Client ID → Client.Client ID | visit.clientId → client.clientId |
| ✔ | Visit.Tech → Technician.Tech ID | visit.tech → setupTechId.techId |

### Calculations — 15/33 fully, 18 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Visits!D2 Client Name | recomputes to the cached value; rule on visit.clientName |
| ◐ | Visits!I2 Charge | recomputes to the cached value; not modelled |
| ✔ | Visits!J2 Month | recomputes to the cached value; rule on visit.month |
| ◐ | Schedule!A2 Client ID | recomputes to the cached value; not modelled |
| ✔ | Schedule!B2 Client Name | recomputes to the cached value; report output |
| ◐ | Schedule!C2 Plan | recomputes to the cached value; not modelled |
| ◐ | Schedule!D2 Interval | recomputes to the cached value; not modelled |
| ◐ | Schedule!E2 Unit | recomputes to the cached value; not modelled |
| ✔ | Schedule!F2 Last Completed | recomputes to the cached value; rule on schedule.lastCompleted |
| ◐ | Schedule!G2 Next Due | recomputes to the cached value; not modelled |
| ✔ | Schedule!H2 Days Until Due | date-dependent; recomputes to the cached value as of the file's save date; rule on schedule.daysUntilDue |
| ◐ | Schedule!I2 Due Status | recomputes to the cached value; not modelled |
| ✔ | Schedule!J2 Missed (90d) | date-dependent; recomputes to the cached value as of the file's save date; rule on schedule.missed90d |
| ✔ | Schedule!K2 Visits YTD | date-dependent; recomputes to the cached value as of the file's save date; rule on schedule.visitsYtd |
| ✔ | Schedule!L2 Revenue YTD | date-dependent; recomputes to the cached value as of the file's save date; rule on schedule.revenueYtd |
| ◐ | Schedule!M2 Tenure (months) | date-dependent; recomputes to the cached value as of the file's save date; not modelled |
| ◐ | Schedule!N2 Tech Name | recomputes to the cached value; not modelled |
| ✔ | Dashboard!B2 | date-dependent; recomputes to the cached value as of the file's save date; report output |
| ✔ | Dashboard!B4 Overdue clients | recomputes to the cached value; report output |
| ✔ | Dashboard!B5 Due in next 7 days | date-dependent; recomputes to the cached value as of the file's save date; report output |
| ✔ | Dashboard!B6 Missed visits (last 30 days) | date-dependent; recomputes to the cached value as of the file's save date; report output |
| ✔ | Dashboard!B7 Visits completed this month | date-dependent; recomputes to the cached value as of the file's save date; report output |
| ◐ | Dashboard!B8 Completion rate this month | date-dependent; recomputes to the cached value as of the file's save date; not modelled |
| ✔ | Dashboard!B9 Revenue this month | date-dependent; recomputes to the cached value as of the file's save date; report output |
| ✔ | Dashboard!B10 Avg minutes per completed visit | recomputes to the cached value; report output |
| ◐ | Dashboard!B11 Working days left this month | date-dependent; recomputes to the cached value as of the file's save date; not modelled |
| ◐ | Dashboard!B12 Distinct clients visited this month | date-dependent; recomputes to the cached value as of the file's save date; not modelled |
| ◐ | Dashboard!A15 Technician (row) | recomputes to the cached value; not modelled |
| ◐ | Dashboard!B15 Active clients (tech) | recomputes to the cached value; not modelled |
| ◐ | Dashboard!C15 Overdue (tech) | recomputes to the cached value; not modelled |
| ◐ | Dashboard!D15 Completed this month (tech) | date-dependent; recomputes to the cached value as of the file's save date; not modelled |
| ◐ | Dashboard!C21 Due date (k-th earliest) | recomputes to the cached value; not modelled |
| ◐ | Dashboard!B21 Next due client | recomputes to the cached value; not modelled |

### Parameters — 2/4 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Reminder window (days) (Setup!B3, ReminderDays) | found as reminderDays = 7 |
| ✔ | Overdue grace (days) (Setup!B4, GraceDays) | found as graceDays = 3 |
| ✖ | Standard visit minutes (Setup!B5) | not found |
| ✖ | Public holidays (Setup!M8:M14, Holidays) | not found |

### Workflows — 1/3 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Client.Status: Active / Paused / Cancelled | found: Active / Paused / Cancelled |
| ✖ | Visit.Outcome: Completed / Missed - No Access / Rescheduled / Cancelled by Client | not found |
| ✖ | Client (derived).Due Status (derived): Scheduled / Due soon / Due now / OVERDUE / Inactive / No plan | not found (a derived status: computed, not a workflow people move through) |

### Hand-typed overrides — 0/1 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✖ | Schedule!G21: next due date typed over the formula (client closed for renovation) | not found |

### Data issues — 8/12 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | [orphan] Clients!F18: plan code 'PREM' is not in the plan table; Schedule shows 'No plan' for this client | cited by: Plan has values outside its list \| Plan PREM is not in Setup |
| ✖ | [duplicate] Clients!A20: C119 'Harrow, J & P' is the same household as C104 'J & P Harrow' (same address) entered again | not surfaced |
| ✖ | [blank] Clients!H17: no technician assigned to C116 | not surfaced |
| ✔ | [malformed-date] Clients!G13: start date typed as text '15th March 2026'; Tenure shows blank via IFERROR | cited by: Start Date in G13 is a date stored as text \| Clients!G13 holds "15th March 2026" as Start Date. What date was meant? |
| ✔ | [inconsistent] Visits!F21: outcome 'No-show' is not in the validation list and does not match the 'Missed*' wildcard, so it is not counted as missed | cited by: Outcome has values outside its list |
| ✔ | [inconsistent] Visits!F17: outcome typed 'completed' (lower case); comparisons are case-insensitive so it still counts | cited by: Outcome "Completed" is typed 2 ways \| Are "Completed", "completed" in Visits Outcome the same thing? |
| ✔ | [inconsistent] Visits!F40: outcome typed 'MISSED - NO ACCESS' (upper case) | cited by: Outcome "Missed - No Access" is typed 2 ways \| Are "Missed - No Access", "MISSED - NO ACCESS" in Visits Outcome the same thing? |
| ✔ | [malformed-date] Visits!B38: visit date '18/12/2026' stored as text: MAXIFS ignores it, so C101's last completed visit and next due date are a week early; Month formula returns the text unchanged | cited by: Visit Date in B38 is a date stored as text \| Visits!B38 stores Visit Date as text ("18/12/2026"). Migrate it as 2026-12-18? |
| ✖ | [duplicate] Visits!A28: C108 visit on 8 Dec entered twice (rows 27 and 28, different Visit IDs); revenue double-counted | not surfaced |
| ✔ | [orphan] Visits!C23:C24: test entries for non-existent client C999 (rows hidden); Client Name shows '??'; they are still counted by the Dashboard visit counts, completion rate and missed-visit count | cited by: Visits.Client ID matches Clients.Client ID \| Each visit belongs to a client |
| ✖ | [blank] Visits!H: Chemicals $ blank on missed/rescheduled visits | not surfaced |
| ✔ | [inconsistent] Schedule!I2:I21: hard-coded constant: 'Due soon' window of 7 days typed into the formula, duplicating Setup!B3 (ReminderDays) | cited by: Due Status is calculated \| Due Status is highlighted when expression I2="OVERDUE" or expression I2="Due now" or expression I2="Due soon" |

### Hidden content — 0/3 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✖ | hidden column Clients!E:E | hidden rows and columns are not read by the inspection |
| ✖ | hidden row Visits!23:23 | hidden rows and columns are not read by the inspection |
| ✖ | hidden row Visits!24:24 | hidden rows and columns are not read by the inspection |

### Named ranges — 4/4 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | ReminderDays | read |
| ✔ | GraceDays | read |
| ✔ | PlanTable | read |
| ✔ | Holidays | read |

### Tables — 1/1 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | tblTechs | read |

### Advanced formulas — 11/11 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | EDATE + WORKDAY with holiday list at Schedule!G2 | recomputes to the cached value |
| ✔ | IFS at Schedule!I2 | recomputes to the cached value |
| ✔ | MAXIFS at Schedule!F2 | recomputes to the cached value |
| ✔ | COUNTIFS with wildcard criterion at Schedule!J2 | date-dependent; recomputes to the cached value as of the file's save date |
| ✔ | DATEDIF at Schedule!M2 | date-dependent; recomputes to the cached value as of the file's save date |
| ✔ | nested VLOOKUP at Visits!I2 | recomputes to the cached value |
| ✔ | positional mirror of another sheet at Schedule!A2:C21 | recomputes to the cached value |
| ✔ | array formula (CSE) at Dashboard!B12 | date-dependent; recomputes to the cached value as of the file's save date |
| ✔ | FREQUENCY/MATCH distinct count at Dashboard!B12 | date-dependent; recomputes to the cached value as of the file's save date |
| ✔ | SUMPRODUCT at Dashboard!C15 | recomputes to the cached value |
| ✔ | SMALL + INDEX/MATCH ranking at Dashboard!B21:C25 | recomputes to the cached value |

### Ambiguities

The key lists 9 questions a person would need to answer; SI raised 24 open questions. These are free text and are not matched automatically.

## Generated application

- Steps: typecheck=0, build=0; behaviour tests 5 passed, 0 failed.
- Migration: schedule 20, client 20, visit 39, setupPlanCode 5, setupTechId 4 records (6 flagged for a person to check).
- Verification: **passed** — verified 117, partial 80, unverified 1, difference 4, approved-change 6.

Where each category comes from (in this evaluation SI's default decisions were accepted on the customer's behalf, so
"approved-change" means *a change the default decisions make*, not one a customer approved):

| Category | Kind | Reason | Count | Examples |
|---|---|---|---|---|
| Change under the default decisions | migration | migrated as the approved assumptions say | 6 | Schedule Schedule!18: Plan PREM is not a known setup (unlinked); Clients Clients!13: Start Date "15th March 2026" at Clients!G13 is not a date that can be read without guessing; left blank for review; Start Date missing at Clients!G13; Clients Clients!18: Plan PREM is not a known setup (unlinked) |
| Difference requiring customer review | calculation | needs your review: migration converted a value from text, and the workbook computed with the text; the application applies the approved rule to the converted value | 2 | Schedule Schedule!2 lastCompleted; Visits V2637 month |
| Difference requiring customer review | report | needs your review: migration converted a value from text, and the workbook computed with the text | 2 | Dashboard: Visits completed this month; Dashboard: Revenue this month |
| Partially verified | calculation | depends on today's date: the workbook's value was true on the day it was saved; the formula is the same | 80 | Schedule Schedule!2 daysUntilDue; Schedule Schedule!2 missed90d; Schedule Schedule!2 visitsYtd |
| Unverified | behaviour | the workbook holds no users; owner/editor/viewer were approved as an assumption | 1 | Who may do what in your business (roles were assumed, not observed) |
| Verified | calculation | matches the workbook | 96 | Schedule Schedule!3 lastCompleted; Schedule Schedule!4 lastCompleted; Schedule Schedule!5 lastCompleted |
| Verified | migration | matches the workbook | 5 | Schedule: 20 of 20 workbook rows present; Clients: 20 of 20 workbook rows present; Visits: 39 of 39 workbook rows present |
| Verified | calculation | independent evaluation by Spreadsheet Intelligence's engine over the application's current records | 5 | Schedule: application computes what the approved specification computes (100 values, 20 records); Clients: application computes what the approved specification computes (0 values, 20 records); Visits: application computes what the approved specification computes (78 values, 39 records) |
| Verified | report | matches the workbook | 5 | Dashboard: As of; Dashboard: Overdue clients; Dashboard: Due in next 7 days |
| Verified | behaviour | generated behaviour test, run against the artifact | 5 | migrated records compute what the workbook computed; roles: viewers read only; editors write but do not remove or import; rules hold for new records: required, lists, references and unique identifiers |
| Verified | runtime | module sha256 0054002965091a8c…, environment production | 1 | Application answers on AppBoundry |

Differences requiring customer review (first 4):

| Subject | Expected | App |
|---|---|---|
| Schedule Schedule!2 lastCompleted (Schedule!F2) | 46370 | 46374 |
| Visits V2637 month (Visits!J38) | "18/12/2026" | "2026-12" |
| Dashboard: Visits completed this month (Dashboard!B7) | 14 | 15 |
| Dashboard: Revenue this month (Dashboard!B9) | 1170 | 1255 |

