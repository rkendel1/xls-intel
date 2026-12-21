# sales-commission

**What it is (answer key):** An office-equipment dealer calculates quarterly sales commission for each rep from won deals, using tiered rates by quota attainment, accelerators, product bonuses, clawbacks and manual adjustments.

**What SI said it is:** Tracks commission calc for reps, calculating rep name, quarter start, quarter end, quarter quota, credited bookings, attainment, base commission, accelerator, spiffs, clawbacks, total payable, and summarises them in Summary, Summary: Team, Summary: Rep lookup.

## Compatibility

| | |
|---|---|
| Format, size | xlsx, 31 KB |
| Sheets | 6 (hidden: 2025 Plan) |
| Formulas | 603; 420 refer to another sheet; 8 volatile |
| Recalculation coverage | 595 of 603 formula cells could be checked (98.7%); the rest: 0 not parsed, 0 use unsupported functions, 8 depend on today's date |
| Recalculation agreement | 558 of 595 checked cells recompute to the cached value (93.8%); 558 of all 603 formulas (92.5%) are proven |
| Date-dependent cells | 8 of 8 agree when computed as of the file's last save (2026-12-21); kept apart from the strict check |
| Differences | 0 different values, 0 where SI gets an error, 37 where the *saved* value is an error and SI computes one |
| Not evaluated | 0 cells |
| Named ranges, tables | 4 names, 1 tables |
| Validations, conditional formats | 6, 3 |
| Hand-typed values in formula columns | 1 |
| Macros, external links | none, 0 |

Differences (first 12):

| Cell | Saved value | SI computes | Kind |
|---|---|---|---|
| Deals!D2 | {"err":"#NAME?"} | "Tomas Reyes" | cached-error |
| Deals!D3 | {"err":"#NAME?"} | "Hannah Brooks" | cached-error |
| Deals!D4 | {"err":"#NAME?"} | "Leila Haddad" | cached-error |
| Deals!D5 | {"err":"#NAME?"} | "Bianca Moretti" | cached-error |
| Deals!D6 | {"err":"#NAME?"} | "Bianca Moretti" | cached-error |
| Deals!D7 | {"err":"#NAME?"} | "Owen Gallagher" | cached-error |
| Deals!D8 | {"err":"#NAME?"} | "Bianca Moretti" | cached-error |
| Deals!D9 | {"err":"#NAME?"} | "Marcus Webb" | cached-error |
| Deals!D10 | {"err":"#NAME?"} | "Leila Haddad" | cached-error |
| Deals!D11 | {"err":"#NAME?"} | "Leila Haddad" | cached-error |
| Deals!D12 | {"err":"#NAME?"} | "Bianca Moretti" | cached-error |
| Deals!D13 | {"err":"#NAME?"} | "Owen Gallagher" | cached-error |

## Reconstruction against the answer key

Rules: an entity matches when SI found a record type on the same sheet with its header within one row. A relationship
matches when that entity's field with the same header refers to the expected entity, fully when the referenced field
matches too. A calculation scores fully when its cell recomputes to the cached value *and* SI modelled it (as a rule on a
record type or a report output). A data issue is surfaced when a finding or open question cites evidence on that cell
or a narrow range overlapping it.

### Entities — 4/4 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | CommissionTier (Plan Rates, header row 3, 5 records) | found as "planRatesAttainmentFrom", 5 rows |
| ✔ | ProductSpiff (Plan Rates, header row 11, 5 records) | found as "planRatesProductLine", 5 rows |
| ✔ | Rep (Reps, header row 1, 7 records) | found as "rep", 7 rows |
| ✔ | Deal (Deals, header row 1, 37 records) | found as "deal", 37 rows |

Record types SI found that the key does not have (false positives or summaries): commissionCalc (Commission Calc A1:Q25, 24 rows); x2025Plan (2025 Plan A3:B8, 5 rows).

### Relationships — 3/3 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Deal.Rep ID → Rep.Rep ID | deal.repId → rep.repId |
| ✔ | Deal.Product Line → ProductSpiff.Product Line | deal.productLine → planRatesProductLine.productLine |
| ✔ | Commission Calc.Rep ID → Rep.Rep ID | commissionCalc.repId → rep.repId |

### Calculations — 22/40 fully, 18 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Reps!H2 Tenure (yrs) | date-dependent; recomputes to the cached value as of the file's save date; rule on rep.tenureYrs |
| ✔ | Reps!J2 Email | recomputes to the cached value; rule on rep.email |
| ◐ | Deals!D2 Rep Name | differs: cached {"err":"#NAME?"}, computed "Tomas Reyes"; rule on deal.repName |
| ✔ | Deals!K2 Quarter | recomputes to the cached value; rule on deal.quarter |
| ✔ | Deals!L2 Credited Value | recomputes to the cached value; rule on deal.creditedValue |
| ✔ | Deals!M2 SPIFF | recomputes to the cached value; rule on deal.spiff |
| ✔ | Deals!N2 Clawback | recomputes to the cached value; rule on deal.clawback |
| ✔ | Deals!O2 Team | recomputes to the cached value; rule on deal.team |
| ✔ | Commission Calc!B2 Rep Name | recomputes to the cached value; rule on commissionCalc.repName |
| ✔ | Commission Calc!D2 Quarter Start | recomputes to the cached value; rule on commissionCalc.quarterStart |
| ✔ | Commission Calc!E2 Quarter End | recomputes to the cached value; rule on commissionCalc.quarterEnd |
| ✔ | Commission Calc!F2 Quarter Quota | recomputes to the cached value; rule on commissionCalc.quarterQuota |
| ✔ | Commission Calc!G2 Credited Bookings | recomputes to the cached value; rule on commissionCalc.creditedBookings |
| ✔ | Commission Calc!H2 Attainment | recomputes to the cached value; rule on commissionCalc.attainment |
| ◐ | Commission Calc!I2 Tier Rate | recomputes to the cached value; not modelled |
| ✔ | Commission Calc!J2 Base Commission | recomputes to the cached value; rule on commissionCalc.baseCommission |
| ✔ | Commission Calc!K2 Accelerator | recomputes to the cached value; rule on commissionCalc.accelerator |
| ✔ | Commission Calc!L2 SPIFFs | recomputes to the cached value; rule on commissionCalc.spiffs |
| ✔ | Commission Calc!M2 Clawbacks | recomputes to the cached value; rule on commissionCalc.clawbacks |
| ✔ | Commission Calc!P2 Total Payable | recomputes to the cached value; rule on commissionCalc.totalPayable |
| ◐ | Commission Calc!Q2 Tier | recomputes to the cached value; not modelled |
| ✔ | Summary!B6 Rep (per rep) | recomputes to the cached value; report output |
| ◐ | Summary!C6 Quota (per rep) | recomputes to the cached value; not modelled |
| ◐ | Summary!D6 Bookings (per rep) | recomputes to the cached value; not modelled |
| ◐ | Summary!E6 Attainment (per rep) | recomputes to the cached value; not modelled |
| ◐ | Summary!F6 Payable (period) (per rep) | recomputes to the cached value; not modelled |
| ✔ | Summary!G6 Payable YTD (per rep) | recomputes to the cached value; report output |
| ◐ | Summary!C13 Total quota | recomputes to the cached value; not modelled |
| ◐ | Summary!D13 Total bookings | recomputes to the cached value; not modelled |
| ◐ | Summary!E13 Team attainment | recomputes to the cached value; not modelled |
| ◐ | Summary!F13 Total payable (period) | recomputes to the cached value; not modelled |
| ◐ | Summary!G13 Total payable YTD | recomputes to the cached value; not modelled |
| ◐ | Summary!B15 Top rep (attainment) | recomputes to the cached value; not modelled |
| ◐ | Summary!B16 Deals won in period | recomputes to the cached value; not modelled |
| ◐ | Summary!B17 Average won deal | recomputes to the cached value; not modelled |
| ◐ | Summary!B18 Largest won deal | recomputes to the cached value; not modelled |
| ✔ | Summary!B19 Open pipeline (pending) | recomputes to the cached value; report output |
| ✔ | Summary!B20 Clawbacks YTD | recomputes to the cached value; report output |
| ◐ | Summary!B23 Credited (team, period) | recomputes to the cached value; not modelled |
| ◐ | Summary!B28 Selected rep YTD payable | date-dependent; recomputes to the cached value as of the file's save date; not modelled |

### Parameters — 6/8 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Accelerator multiplier (Plan Rates!F4, AccelMult) | found as accelMult = 1.5 |
| ✔ | Renewal credit % (Plan Rates!F5, RenewalCredit) | found as renewalCredit = 0.5 |
| ✔ | Clawback window (days) (Plan Rates!F6, ClawbackDays) | found as clawbackDays = 120 |
| ✔ | Clawback rate (Plan Rates!F7) | found as clawbackRate = 0.06 |
| ✔ | Plan year (Plan Rates!F8) | found as planYear = 2026 |
| ✔ | Quarterly quota split (Plan Rates!F9) | found as quarterlyQuotaSplit = 0.25 |
| ✖ | Reporting period selector (Summary!B3) | not found |
| ✖ | Rep lookup input (Summary!B27) | not found |

### Workflows — 1/1 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Deal.Status: Pending / Closed Won / Cancelled | found: Closed Won / Pending / Cancelled |

### Hand-typed overrides — 1/2 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✖ | Commission Calc!I16: tier rate typed (manager-approved) instead of the tier lookup | not found |
| ✔ | Commission Calc!P19: total payable typed as an agreed exit payout instead of the formula | found on commissionCalc.totalPayable |

### Data issues — 8/9 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✖ | [inconsistent] Deals!L32: hard-coded constant: renewal credit 0.5 typed into this row's formula instead of the RenewalCredit named range | not surfaced |
| ✔ | [text-number] Deals!H11: deal value stored as text: Credited Value returns the text, so Commission Calc SUMIFS ignores it and the rep's bookings are understated | cited by: Deal Value in H11 is a number stored as text \| Deals!H11 stores Deal Value as text ("42250"). Migrate it as the number 42250? |
| ✔ | [inconsistent] Deals!I13: status 'closed won' in lower case; = comparison is case-insensitive so it is still credited | cited by: Status "Closed Won" is typed 2 ways \| Are "Closed Won", "closed won" in Deals Status the same thing? |
| ✔ | [inconsistent] Deals!I22: status 'Closed-Won' (hyphenated) is not equal to 'Closed Won', so this won deal earns no credit or SPIFF | cited by: Status has values outside its list |
| ✔ | [orphan] Deals!C19: rep R08 does not exist; Rep Name would show 'Unknown rep' in Excel (#NAME? cached by LibreOffice) and Team shows '?'; the deal is in no rep's commission | cited by: Rep ID R08 is not in Reps \| R08 (C19) is not a known rep. Is it a new rep that should be added, or a mistake? |
| ✔ | [duplicate] Deals!A25: deal D-26023 entered twice (rows 24 and 25); credited twice | cited by: Duplicate Deal ID D-26023 \| Deals row 25 repeats row 24 |
| ✔ | [blank] Deals!G29: deal type blank; treated as non-renewal (full credit) | cited by: Deal Type is blank in 1 row(s) \| Deals!G29 has no Deal Type. What should it be? |
| ✔ | [inconsistent] Commission Calc!F2:F25: hard-coded constant: quarterly quota divides by 4, duplicating Plan Rates!F9 (Quarterly quota split 25%) | cited by: Quarter Quota is calculated \| Rule: Quarter Quota |
| ✔ | [inconsistent] Deals!N2:N38: hard-coded constant: clawback rate 0.06 typed into the formula, duplicating Plan Rates!F7 | cited by: Deals row 25 repeats row 24 \| Clawback is calculated |

### Hidden content — 1/2 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | hidden sheet 2025 Plan | state hidden |
| ✖ | hidden column Reps!F:F | hidden rows and columns are not read by the inspection |

### Named ranges — 4/4 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Tiers | read |
| ✔ | AccelMult | read |
| ✔ | RenewalCredit | read |
| ✔ | ClawbackDays | read |

### Tables — 1/1 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | tblDeals | read |

### Advanced formulas — 10/11 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | LEFT/MID/FIND/LOWER text building at Reps!J2 | recomputes to the cached value |
| ✔ | DATEDIF at Reps!H2 | date-dependent; recomputes to the cached value as of the file's save date |
| ✖ | XLOOKUP at Deals!D2:D38 | differs: cached {"err":"#NAME?"}, computed "Tomas Reyes" |
| ✔ | VLOOKUP approximate match (tiers) at Commission Calc!I2 | recomputes to the cached value |
| ✔ | MATCH type 1 (approximate) at Commission Calc!Q2 | recomputes to the cached value |
| ✔ | text parsing of period labels at Commission Calc!D2 | recomputes to the cached value |
| ✔ | EOMONTH at Commission Calc!E2 | recomputes to the cached value |
| ✔ | array formula (CSE) at Summary!B15 | recomputes to the cached value |
| ✔ | SUMPRODUCT at Summary!B23 | recomputes to the cached value |
| ✔ | INDIRECT at Summary!B28 | date-dependent; recomputes to the cached value as of the file's save date |
| ✔ | MAXIFS / AVERAGEIFS / COUNTIFS on structured references at Summary!B16:B19 | recomputes to the cached value |

### Ambiguities

The key lists 9 questions a person would need to answer; SI raised 20 open questions. These are free text and are not matched automatically.

## Generated application

- Steps: typecheck=0, build=0; behaviour tests 5 passed, 0 failed.
- Migration: deal 37, rep 7, commissionCalc 24, planRatesAttainmentFrom 5, planRatesProductLine 5, x2025Plan 5 records (5 flagged for a person to check).
- Verification: **passed** — verified 486, partial 7, unverified 1, difference 40, approved-change 6.

Where each category comes from (in this evaluation SI's default decisions were accepted on the customer's behalf, so
"approved-change" means *a change the default decisions make*, not one a customer approved):

| Category | Kind | Reason | Count | Examples |
|---|---|---|---|---|
| Change under the default decisions | migration | migrated as the approved assumptions say | 5 | Deals Deals!11: Deal Value "42250" stored as text at Deals!H11, migrated as 42250; Deals Deals!19: Rep ID R08 is not a known reps (unlinked); Deals Deals!25: Duplicate D-26023 at Deals row 25: migrated as D-26023-2 |
| Change under the default decisions | calculation | kept as a recorded override | 1 | Commission Calc Commission Calc!19 totalPayable |
| Difference requiring customer review | calculation | needs your review: the file's saved value is an error (the program that last saved it could not compute this formula); recomputing the workbook's own formula gives a value, and so does the application | 37 | Deals D-26001 repName; Deals D-26002 repName; Deals D-26003 repName |
| Difference requiring customer review | calculation | needs your review: migration converted a value from text, and the workbook computed with the text; the application applies the approved rule to the converted value | 3 | Deals D-26010 creditedValue; Commission Calc Commission Calc!11 creditedBookings; Commission Calc Commission Calc!11 attainment |
| Partially verified | calculation | depends on today's date: the workbook's value was true on the day it was saved; the formula is the same | 7 | Reps R01 tenureYrs; Reps R02 tenureYrs; Reps R03 tenureYrs |
| Unverified | behaviour | the workbook holds no users; owner/editor/viewer were approved as an assumption | 1 | Who may do what in your business (roles were assumed, not observed) |
| Verified | calculation | matches the workbook | 452 | Deals D-26001 quarter; Deals D-26001 creditedValue; Deals D-26001 spiff |
| Verified | report | matches the workbook | 16 | Summary: R01 rep; Summary: R01 payableYtd; Summary: R02 rep |
| Verified | migration | matches the workbook | 6 | Deals: 37 of 37 workbook rows present; Reps: 7 of 7 workbook rows present; Commission Calc: 24 of 24 workbook rows present |
| Verified | calculation | independent evaluation by Spreadsheet Intelligence's engine over the application's current records | 6 | Deals: application computes what the approved specification computes (222 values, 37 records); Reps: application computes what the approved specification computes (14 values, 7 records); Commission Calc: application computes what the approved specification computes (264 values, 24 records) |
| Verified | behaviour | generated behaviour test, run against the artifact | 5 | migrated records compute what the workbook computed; roles: viewers read only; editors write but do not remove or import; rules hold for new records: required, lists, references and unique identifiers |
| Verified | runtime | module sha256 89bf02d46beab17a…, environment production | 1 | Application answers on AppBoundry |

Differences requiring customer review (first 12):

| Subject | Expected | App |
|---|---|---|
| Deals D-26001 repName (Deals!D2) | {"err":"#NAME?"} | "Tomas Reyes" |
| Deals D-26002 repName (Deals!D3) | {"err":"#NAME?"} | "Hannah Brooks" |
| Deals D-26003 repName (Deals!D4) | {"err":"#NAME?"} | "Leila Haddad" |
| Deals D-26004 repName (Deals!D5) | {"err":"#NAME?"} | "Bianca Moretti" |
| Deals D-26005 repName (Deals!D6) | {"err":"#NAME?"} | "Bianca Moretti" |
| Deals D-26006 repName (Deals!D7) | {"err":"#NAME?"} | "Owen Gallagher" |
| Deals D-26007 repName (Deals!D8) | {"err":"#NAME?"} | "Bianca Moretti" |
| Deals D-26008 repName (Deals!D9) | {"err":"#NAME?"} | "Marcus Webb" |
| Deals D-26009 repName (Deals!D10) | {"err":"#NAME?"} | "Leila Haddad" |
| Deals D-26010 repName (Deals!D11) | {"err":"#NAME?"} | "Leila Haddad" |
| Deals D-26010 creditedValue (Deals!L11) | "42250" | 42250 |
| Deals D-26011 repName (Deals!D12) | {"err":"#NAME?"} | "Bianca Moretti" |

