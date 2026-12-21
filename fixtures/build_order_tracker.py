"""Builds fixtures/order-tracker.xlsx: a customer-style order tracking workbook.

Deliberately realistic: cross-sheet lookups, a named range on a hidden sheet, data validation, conditional
formatting, merged cells, a manual override of a calculated cell, a duplicate id, an orphan reference, a number
stored as text, a blank status, a volatile TODAY() rule with an unexplained constant, and history in dates.

openpyxl writes formulas without cached values; LibreOffice (headless) then recalculates and saves, so the
fixture carries cached values computed by an independent engine, as a workbook saved by Excel would.
Run: python3 fixtures/build_order_tracker.py   (needs openpyxl and soffice)
"""
import datetime as dt, os, shutil, subprocess, sys, tempfile
from openpyxl import Workbook
from openpyxl.formatting.rule import CellIsRule
from openpyxl.styles import Font, PatternFill
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.datavalidation import DataValidation

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "order-tracker.xlsx")
N = 200  # bounded ranges used by summary formulas

wb = Workbook()
cust = wb.active
cust.title = "Customers"
cust.append(["CustomerID", "Name", "Region", "CreditLimit", "Tier", "OpenBalance", "OverLimit"])
customers = [
    ("C001", "Northwind Clinics", "North", 5000, "Gold"),
    ("C002", "Bayside Dental", "South", 2000, "Silver"),
    ("C003", "Eastgate Labs", "East", 8000, "Gold"),
    ("C004", "Westfield Vets", "West", 1500, "Bronze"),
    ("C005", "Summit Physio", "North", 3000, "Silver"),
]
for i, c in enumerate(customers, start=2):
    cust.append(list(c) + [
        f'=SUMIFS(Orders!$K$2:$K${N},Orders!$C$2:$C${N},A{i},Orders!$L$2:$L${N},"Invoiced")',
        f'=IF(F{i}>D{i},"YES","NO")',
    ])
dv_region = DataValidation(type="list", formula1='"North,South,East,West"', allow_blank=False)
cust.add_data_validation(dv_region); dv_region.add("C2:C100")
dv_tier = DataValidation(type="list", formula1='"Gold,Silver,Bronze"', allow_blank=False)
cust.add_data_validation(dv_tier); dv_tier.add("E2:E100")
cust.conditional_formatting.add("G2:G100", CellIsRule(operator="equal", formula=['"YES"'], fill=PatternFill("solid", fgColor="FFC7CE")))
for c in ("D", "F"):
    for r in range(2, 7): cust[f"{c}{r}"].number_format = '"$"#,##0.00'

prod = wb.create_sheet("Products")
prod.append(["SKU", "Description", "UnitPrice", "Category"])
for p in [("SKU-100", "Calibration visit", 180, "Service"), ("SKU-200", "Sensor kit", 95.5, "Hardware"),
          ("SKU-300", "Annual maintenance plan", 1200, "Contract"), ("SKU-400", "Emergency callout", 350, "Service")]:
    prod.append(list(p))
for r in range(2, 6): prod[f"C{r}"].number_format = '"$"#,##0.00'

orders = wb.create_sheet("Orders")
orders.append(["OrderID", "OrderDate", "CustomerID", "SKU", "Qty", "UnitPrice", "Discount", "Subtotal", "Tax", "Shipping", "Total", "Status", "ShippedDate", "PaidDate", "Overdue", "Notes"])
d = dt.date
rows = [
    ("SO-1001", d(2026, 1, 5), "C001", "SKU-100", 2, "Paid", d(2026, 1, 9), d(2026, 2, 1), ""),
    ("SO-1002", d(2026, 1, 12), "C002", "SKU-200", 10, "Paid", d(2026, 1, 15), d(2026, 2, 20), ""),
    ("SO-1003", d(2026, 2, 2), "C003", "SKU-300", 1, "Paid", d(2026, 2, 3), d(2026, 3, 1), ""),
    ("SO-1004", d(2026, 2, 18), "C004", "SKU-400", 1, "Invoiced", d(2026, 2, 19), None, "chasing"),
    ("SO-1005", d(2026, 3, 3), "C001", "SKU-200", 4, "Invoiced", d(2026, 3, 6), None, ""),
    ("SO-1006", d(2026, 3, 21), "C005", "SKU-100", 3, "Shipped", d(2026, 3, 25), None, ""),
    ("SO-1007", d(2026, 4, 2), "C002", "SKU-300", 1, "Invoiced", d(2026, 4, 4), None, ""),
    ("SO-1008", d(2026, 4, 15), "C003", "SKU-400", 2, "Ordered", None, None, ""),
    ("SO-1009", d(2026, 5, 1), "C004", "SKU-100", 1, "Quote", None, None, "awaiting PO"),
    ("SO-1010", d(2026, 5, 9), "C099", "SKU-200", 2, "Ordered", None, None, "new customer?"),       # orphan customer
    ("SO-1011", d(2026, 5, 20), "C005", "SKU-300", 1, "Paid", d(2026, 5, 22), d(2026, 6, 10), "price agreed by phone"),  # manual override below
    ("SO-1012", d(2026, 6, 2), "C001", "SKU-400", "5", "Shipped", d(2026, 6, 4), None, ""),        # qty stored as text
    ("SO-1012", d(2026, 6, 3), "C003", "SKU-100", 1, None, None, None, "duplicate id?"),             # duplicate id, blank status
    ("SO-1014", d(2026, 6, 15), "C002", "SKU-100", 2, "Invoiced", d(2026, 6, 16), None, ""),
]
for i, (oid, od, cid, sku, qty, status, shipped, paid, notes) in enumerate(rows, start=2):
    orders.append([
        oid, od, cid, sku, qty,
        f"=VLOOKUP(D{i},Products!$A$2:$C$50,3,FALSE)",
        f'=IFERROR(IF(VLOOKUP(C{i},Customers!$A$2:$E$100,5,FALSE)="Gold",0.1,IF(VLOOKUP(C{i},Customers!$A$2:$E$100,5,FALSE)="Silver",0.05,0)),0)',
        f"=ROUND(E{i}*F{i}*(1-G{i}),2)",
        f"=ROUND(H{i}*TaxRate,2)",
        f"=IF(H{i}>=1000,0,25)",
        f"=H{i}+I{i}+J{i}",
        status, shipped, paid,
        f'=IF(AND(L{i}="Invoiced",TODAY()-M{i}>45),"OVERDUE","")',
        notes,
    ])
    for c in ("B", "M", "N"): orders[f"{c}{i}"].number_format = "yyyy-mm-dd"
    for c in ("F", "H", "I", "J", "K"): orders[f"{c}{i}"].number_format = '"$"#,##0.00'
# A manual override: the total for SO-1011 was typed over its formula.
orders["K12"] = 1150
dv_status = DataValidation(type="list", formula1='"Quote,Ordered,Shipped,Invoiced,Paid"', allow_blank=True)
orders.add_data_validation(dv_status); dv_status.add("L2:L500")
dv_qty = DataValidation(type="whole", operator="greaterThan", formula1="0")
orders.add_data_validation(dv_qty); dv_qty.add("E2:E500")
orders.conditional_formatting.add("O2:O500", CellIsRule(operator="equal", formula=['"OVERDUE"'], font=Font(color="9C0006", bold=True)))

settings = wb.create_sheet("Settings")
settings.append(["Setting", "Value"])
settings.append(["Tax rate", 0.0825])
settings.append(["Free shipping threshold (see Orders!J)", 1000])
settings.sheet_state = "hidden"
wb.defined_names["TaxRate"] = DefinedName("TaxRate", attr_text="Settings!$B$2")

summary = wb.create_sheet("Summary", 0)
summary["A1"] = "Acme Field Services: order summary"
summary.merge_cells("A1:D1")
summary["A1"].font = Font(bold=True, size=14)
summary.append([])
summary.append(["Status", "Orders", "Revenue"])
for i, st in enumerate(["Quote", "Ordered", "Shipped", "Invoiced", "Paid"], start=4):
    summary.append([st, f'=COUNTIF(Orders!$L$2:$L${N},A{i})', f'=SUMIF(Orders!$L$2:$L${N},A{i},Orders!$K$2:$K${N})'])
summary["A10"] = "Collected"
summary["C10"] = "=C8"
summary["A11"] = "Outstanding (invoiced, unpaid)"
summary["C11"] = "=C7"
summary["A12"] = "Customers over limit"
summary["C12"] = '=COUNTIF(Customers!$G$2:$G$100,"YES")'
for r in range(4, 12): summary[f"C{r}"].number_format = '"$"#,##0.00'

tmp = tempfile.mkdtemp()
raw = os.path.join(tmp, "order-tracker.xlsx")
wb.save(raw)
outdir = os.path.join(tmp, "out")
subprocess.run(["soffice", "--headless", "--calc", "--convert-to", "xlsx:Calc MS Excel 2007 XML", "--outdir", outdir, raw], check=True, capture_output=True)
shutil.copy(os.path.join(outdir, "order-tracker.xlsx"), OUT)
print("wrote", OUT)
