# inventory-purchasing

**What it is (answer key):** A cafe-supplies wholesaler tracks stock on hand from stock movements, raises purchase orders to suppliers, receives them, and flags items that have fallen to their reorder point.

**What SI said it is:** Tracks purchase orders from Draft to Cancelled for items and for lists, calculating description, unit cost, line total, qty received, outstanding, expected, late?, and summarises them in Stock Summary.

## Compatibility

| | |
|---|---|
| Format, size | xlsx, 32 KB |
| Sheets | 6 (hidden: Lists) |
| Formulas | 376; 181 refer to another sheet; 27 volatile |
| Recalculation coverage | 349 of 376 formula cells could be checked (92.8%); the rest: 0 not parsed, 0 use unsupported functions, 27 depend on today's date |
| Recalculation agreement | 324 of 349 checked cells recompute to the cached value (92.8%); 324 of all 376 formulas (86.2%) are proven |
| Date-dependent cells | 27 of 27 agree when computed as of the file's last save (2026-12-21); kept apart from the strict check |
| Differences | 0 different values, 0 where SI gets an error, 25 where the *saved* value is an error and SI computes one |
| Not evaluated | 0 cells |
| Named ranges, tables | 4 names, 1 tables |
| Validations, conditional formats | 7, 4 |
| Hand-typed values in formula columns | 1 |
| Macros, external links | none, 0 |

Differences (first 12):

| Cell | Saved value | SI computes | Kind |
|---|---|---|---|
| Purchase Orders!E2 | {"err":"#NAME?"} | "House Blend Beans 1kg" | cached-error |
| Purchase Orders!E3 | {"err":"#NAME?"} | "Swiss Water Decaf 1kg" | cached-error |
| Purchase Orders!E4 | {"err":"#NAME?"} | "Single Origin Ethiopia 1kg" | cached-error |
| Purchase Orders!E5 | {"err":"#NAME?"} | "Full Cream Milk 2L" | cached-error |
| Purchase Orders!E6 | {"err":"#NAME?"} | "Barista Oat Milk 1L" | cached-error |
| Purchase Orders!E7 | {"err":"#NAME?"} | "Barista Almond Milk 1L" | cached-error |
| Purchase Orders!E8 | {"err":"#NAME?"} | "House Blend Beans 1kg" | cached-error |
| Purchase Orders!E9 | {"err":"#NAME?"} | "Swiss Water Decaf 1kg" | cached-error |
| Purchase Orders!E10 | {"err":"#NAME?"} | "8oz Double Wall Cup (ctn 1000)" | cached-error |
| Purchase Orders!E11 | {"err":"#NAME?"} | "12oz Double Wall Cup (ctn 1000)" | cached-error |
| Purchase Orders!E12 | {"err":"#NAME?"} | "90mm Sip Lid (ctn 1000)" | cached-error |
| Purchase Orders!E13 | {"err":"#NAME?"} | "Full Cream Milk 2L" | cached-error |

## Reconstruction against the answer key

Rules: an entity matches when SI found a record type on the same sheet with its header within one row. A relationship
matches when that entity's field with the same header refers to the expected entity, fully when the referenced field
matches too. A calculation scores fully when its cell recomputes to the cached value *and* SI modelled it (as a rule on a
record type or a report output). A data issue is surfaced when a finding or open question cites evidence on that cell
or a narrow range overlapping it.

### Entities — 4/4 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Supplier (Suppliers, header row 1, 7 records) | found as "supplier", 7 rows |
| ✔ | Item (Items, header row 1, 18 records) | found as "item", 18 rows |
| ✔ | PurchaseOrderLine (Purchase Orders, header row 1, 25 records) | found as "purchaseOrder", 25 rows |
| ✔ | StockMovement (Movements, header row 1, 40 records) | found as "movement", 40 rows |

Record types SI found that the key does not have (false positives or summaries): list (Lists A1:C8, 7 rows).

### Relationships — 2/5 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✖ | Item.Supplier → Supplier.Supplier Name | item.supplier not recognised as a reference |
| ✔ | PurchaseOrderLine.SKU → Item.SKU | purchaseOrder.sku → item.sku |
| ✖ | PurchaseOrderLine.Supplier → Supplier.Supplier Name | purchaseOrder.supplier not recognised as a reference |
| ✔ | StockMovement.SKU → Item.SKU | movement.sku → item.sku |
| ✖ | StockMovement.Reference → PurchaseOrderLine.PO No | movement.reference not recognised as a reference |

### Calculations — 22/27 fully, 5 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Items!I2 On Hand | recomputes to the cached value; rule on item.onHand |
| ✔ | Items!J2 On Order | recomputes to the cached value; rule on item.onOrder |
| ✔ | Items!K2 Available | recomputes to the cached value; rule on item.available |
| ✔ | Items!L2 Reorder Flag | recomputes to the cached value; rule on item.reorderFlag |
| ✔ | Items!M2 Suggested Order | recomputes to the cached value; rule on item.suggestedOrder |
| ✔ | Items!N2 Stock Value | recomputes to the cached value; rule on item.stockValue |
| ✔ | Items!O2 Last Received | recomputes to the cached value; rule on item.lastReceived |
| ◐ | Purchase Orders!E2 Description | differs: cached {"err":"#NAME?"}, computed "House Blend Beans 1kg"; rule on purchaseOrder.description |
| ✔ | Purchase Orders!G2 Unit Cost | recomputes to the cached value; rule on purchaseOrder.unitCost |
| ✔ | Purchase Orders!H2 Line Total | recomputes to the cached value; rule on purchaseOrder.lineTotal |
| ✔ | Purchase Orders!I2 Qty Received | recomputes to the cached value; rule on purchaseOrder.qtyReceived |
| ✔ | Purchase Orders!J2 Outstanding | recomputes to the cached value; rule on purchaseOrder.outstanding |
| ✔ | Purchase Orders!L2 Expected | recomputes to the cached value; rule on purchaseOrder.expected |
| ✔ | Purchase Orders!M2 Late? | date-dependent; recomputes to the cached value as of the file's save date; rule on purchaseOrder.late |
| ✔ | Movements!F2 Signed Qty | recomputes to the cached value; rule on movement.signedQty |
| ✔ | Stock Summary!B4 Total stock value | recomputes to the cached value; report output |
| ✔ | Stock Summary!B5 Items at or below reorder point | recomputes to the cached value; report output |
| ✔ | Stock Summary!B6 Open purchase order value | recomputes to the cached value; report output |
| ✔ | Stock Summary!B7 Late PO lines | recomputes to the cached value; report output |
| ✔ | Stock Summary!B8 Slow movers (no issue in 90 days) | date-dependent; recomputes to the cached value as of the file's save date; report output |
| ◐ | Stock Summary!B9 Last stock movement | recomputes to the cached value; not modelled |
| ◐ | Stock Summary!B10 Net units in last 10 movements | date-dependent; recomputes to the cached value as of the file's save date; not modelled |
| ✔ | Stock Summary!B13 Active SKUs (category) | recomputes to the cached value; report output |
| ✔ | Stock Summary!C13 Stock Value (category) | recomputes to the cached value; report output |
| ✔ | Stock Summary!D13 Units On Order (category) | recomputes to the cached value; report output |
| ◐ | Stock Summary!E13 % of Value (category) | recomputes to the cached value; not modelled |
| ◐ | Stock Summary!C20 Stock Value (all categories) | recomputes to the cached value; not modelled |

### Parameters — 1/3 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Default lead time (days) (Lists!E2, DefaultLeadTime) | found as defaultLeadTime = 7 |
| ✖ | Slow mover days (Lists!E5) | not found |
| ✖ | Valuation method (Lists!E8) | not found |

### Workflows — 1/2 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | PurchaseOrderLine.Status: Draft / Sent / Part Received / Received / Closed / Cancelled | found: Draft / Sent / Part Received / Received / Closed / Cancelled |
| ✖ | StockMovement.Type: Opening / Receipt / Issue / Adjustment / Return to Supplier / Write-off | not found |

### Hand-typed overrides — 1/1 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | Purchase Orders!G21: unit cost typed (promotional price) instead of the Items lookup | found on purchaseOrder.unitCost |

### Data issues — 9/12 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | [duplicate] Items!A19: SKU CUP-12OZ-DW appears twice (second row is an inactive old-price line); both rows SUMIFS the same movements so its stock value is counted twice | cited by: Duplicate SKU CUP-12OZ-DW \| 2 rows share SKU "CUP-12OZ-DW" (Items rows 9, 19). Are they different items, or one entered twice? |
| ✖ | [blank] Items!D16: no supplier for PRT-GSKT-58 | not surfaced |
| ✔ | [inconsistent] Items!D10: supplier spelled 'Pacific Paper Co.' (trailing full stop) - does not match Suppliers!B4 'Pacific Paper Co' | cited by: Supplier "Pacific Paper Co" is typed 2 ways \| Are "Pacific Paper Co", "Pacific Paper Co." in Items Supplier the same thing? |
| ✔ | [inconsistent] Purchase Orders!K13:K14: status 'received' in lower case | cited by: Status is chosen from a list \| Status "Received" is typed 2 ways |
| ✔ | [inconsistent] Purchase Orders!K21:K22: PO-0433 still 'Sent' although both lines were received on 3 Dec (status not maintained) | cited by: Status is chosen from a list \| Purchase Orders.Status matches Lists.PO Status |
| ✖ | [inconsistent] Purchase Orders!J19: PO-0430 line shows 12 outstanding although received: the receipt quantity was stored as text so Qty Received SUMIFS ignores it; the item's On Order is overstated | not surfaced |
| ✔ | [text-number] Movements!D24: receipt quantity stored as text '12': Signed Qty (ABS) coerces it so On Hand is right, but Purchase Orders Qty Received (SUMIFS) ignores it | cited by: Qty in D24 is a number stored as text \| Movements!D24 stores Qty as text ("12"). Migrate it as the number 12? |
| ✔ | [orphan] Movements!C35: SKU 'MLK-OAT-1L' does not exist (typo for MILK-OAT-1L); the 12 units issued are not deducted from any item | cited by: SKU MLK-OAT-1L is not in Items \| MLK-OAT-1L (C35) is not a known item. Is it a new item that should be added, or a mistake? |
| ✔ | [duplicate] Movements!A37:H37: duplicate of row 36 (CUP-12OZ-DW Nov sales entered twice) | cited by: Movements row 37 repeats row 36 \| Movements rows 36 and 37 are identical. Was the same thing entered twice? |
| ✔ | [malformed-date] Movements!A39: '2026-11-31' is text (November has 30 days); quantity still counts in On Hand because SUMIFS keys on SKU only | cited by: Date in A39 is a date stored as text \| Movements!A39 holds "2026-11-31" as Date. What date was meant? |
| ✔ | [blank] Movements!H: Notes mostly blank | cited by: Movements row 37 repeats row 36 \| Movements rows 36 and 37 are identical. Was the same thing entered twice? |
| ✖ | [inconsistent] Stock Summary!B8: hard-coded constant: 90 days typed into the formula, duplicating Lists!E5 (Slow mover days) | not surfaced |

### Hidden content — 1/1 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | hidden sheet Lists | state hidden |

### Named ranges — 4/4 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | DefaultLeadTime | read |
| ✔ | POStatusList | read |
| ✔ | MoveTypeList | read |
| ✔ | SKUList | read |

### Tables — 1/1 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | tblItems | read |

### Advanced formulas — 7/8 fully, 0 partly

| | Expected | Engine |
|---|---|---|
| ✔ | structured references (this-row) at Items!I2:O19 | recomputes to the cached value |
| ✔ | MAXIFS at Items!O2 | recomputes to the cached value |
| ✔ | CEILING at Items!M2 | recomputes to the cached value |
| ✖ | XLOOKUP at Purchase Orders!E2:E26 | differs: cached {"err":"#NAME?"}, computed "House Blend Beans 1kg" |
| ✔ | WORKDAY at Purchase Orders!L2 | recomputes to the cached value |
| ✔ | SUMPRODUCT at Stock Summary!B6 | recomputes to the cached value |
| ✔ | SUMPRODUCT over COUNTIFS with an array criterion at Stock Summary!B8 | date-dependent; recomputes to the cached value as of the file's save date |
| ✔ | OFFSET at Stock Summary!B10 | date-dependent; recomputes to the cached value as of the file's save date |

### Ambiguities

The key lists 8 questions a person would need to answer; SI raised 14 open questions. These are free text and are not matched automatically.

## Generated application

- Steps: typecheck=0, build=0; behaviour tests 5 passed, 0 failed.
- Migration: item 18, purchaseOrder 25, movement 40, supplier 7, list 7 records (5 flagged for a person to check).
- Verification: **passed** — verified 316, partial 25, unverified 1, difference 41, approved-change 6.

Where each category comes from (in this evaluation SI's default decisions were accepted on the customer's behalf, so
"approved-change" means *a change the default decisions make*, not one a customer approved):

| Category | Kind | Reason | Count | Examples |
|---|---|---|---|---|
| Change under the default decisions | migration | migrated as the approved assumptions say | 5 | Items Items!19: Duplicate CUP-12OZ-DW at Items row 19: migrated as CUP-12OZ-DW-2; Purchase Orders Purchase Orders!21: Unit Cost override kept from Purchase Orders!G21; Movements Movements!24: Qty "12" stored as text at Movements!D24, migrated as 12 |
| Change under the default decisions | calculation | kept as a recorded override | 1 | Purchase Orders Purchase Orders!21 unitCost |
| Difference requiring customer review | calculation | needs your review: the file's saved value is an error (the program that last saved it could not compute this formula); recomputing the workbook's own formula gives a value, and so does the application | 25 | Purchase Orders Purchase Orders!2 description; Purchase Orders Purchase Orders!3 description; Purchase Orders Purchase Orders!4 description |
| Difference requiring customer review | calculation | needs your review: migration converted a value from text, and the workbook computed with the text; the application applies the approved rule to the converted value | 9 | Items CLN-TAB-100 onOrder; Items CLN-TAB-100 available; Items CUP-12OZ-DW-2 onHand |
| Difference requiring customer review | report | needs your review: migration converted a value from text, and the workbook computed with the text | 7 | Stock Summary: Cups & Lids stockValue; Stock Summary: Cups & Lids unitsOnOrder; Stock Summary: Cleaning unitsOnOrder |
| Partially verified | calculation | depends on today's date: the workbook's value was true on the day it was saved; the formula is the same | 25 | Purchase Orders Purchase Orders!2 late; Purchase Orders Purchase Orders!3 late; Purchase Orders Purchase Orders!4 late |
| Unverified | behaviour | the workbook holds no users; owner/editor/viewer were approved as an assumption | 1 | Who may do what in your business (roles were assumed, not observed) |
| Verified | calculation | matches the workbook | 281 | Items BEAN-HOUSE-1KG onHand; Items BEAN-HOUSE-1KG onOrder; Items BEAN-HOUSE-1KG available |
| Verified | report | matches the workbook | 19 | Stock Summary: Coffee activeSkus; Stock Summary: Coffee stockValue; Stock Summary: Coffee unitsOnOrder |
| Verified | migration | matches the workbook | 5 | Items: 18 of 18 workbook rows present; Purchase Orders: 25 of 25 workbook rows present; Movements: 40 of 40 workbook rows present |
| Verified | calculation | independent evaluation by Spreadsheet Intelligence's engine over the application's current records | 5 | Items: application computes what the approved specification computes (126 values, 18 records); Purchase Orders: application computes what the approved specification computes (175 values, 25 records); Movements: application computes what the approved specification computes (40 values, 40 records) |
| Verified | behaviour | generated behaviour test, run against the artifact | 5 | migrated records compute what the workbook computed; roles: viewers read only; editors write but do not remove or import; rules hold for new records: required, lists, references and unique identifiers |
| Verified | runtime | module sha256 22598338e6870254…, environment production | 1 | Application answers on AppBoundry |

Differences requiring customer review (first 12):

| Subject | Expected | App |
|---|---|---|
| Items CLN-TAB-100 onOrder (Items!J14) | 12 | 0 |
| Items CLN-TAB-100 available (Items!K14) | 28 | 16 |
| Items CUP-12OZ-DW-2 onHand (Items!I19) | 10 | 0 |
| Items CUP-12OZ-DW-2 onOrder (Items!J19) | 12 | 0 |
| Items CUP-12OZ-DW-2 available (Items!K19) | 22 | 0 |
| Items CUP-12OZ-DW-2 stockValue (Items!N19) | 720 | 0 |
| Items CUP-12OZ-DW-2 lastReceived (Items!O19) | 46326 | 0 |
| Purchase Orders Purchase Orders!2 description (Purchase Orders!E2) | {"err":"#NAME?"} | "House Blend Beans 1kg" |
| Purchase Orders Purchase Orders!3 description (Purchase Orders!E3) | {"err":"#NAME?"} | "Swiss Water Decaf 1kg" |
| Purchase Orders Purchase Orders!4 description (Purchase Orders!E4) | {"err":"#NAME?"} | "Single Origin Ethiopia 1kg" |
| Purchase Orders Purchase Orders!5 description (Purchase Orders!E5) | {"err":"#NAME?"} | "Full Cream Milk 2L" |
| Purchase Orders Purchase Orders!6 description (Purchase Orders!E6) | {"err":"#NAME?"} | "Barista Oat Milk 1L" |

