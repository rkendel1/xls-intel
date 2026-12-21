"""Builds fixtures/shapes/*.xlsx: one small workbook per layout in the workbook-shape matrix (docs/evaluation/shape-matrix.md).

Every name, amount and date is invented. Each file is written by openpyxl and then recalculated and saved by LibreOffice
(headless), so formulas carry cached values computed by an independent spreadsheet engine, as a saved Excel file would.
Run: python3 fixtures/build_shapes.py   (needs openpyxl and soffice)
"""
import datetime as dt, os, shutil, subprocess, tempfile
from openpyxl import Workbook
from openpyxl.styles import Font

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "shapes")
B = Font(bold=True)
D = "d mmm yyyy"


def put(ws, row, col, values, bold=False, fmt=None):
    for i, v in enumerate(values):
        if v is None:
            continue
        c = ws.cell(row=row, column=col + i, value=v)
        if bold: c.font = B
        if fmt and isinstance(v, (dt.date, dt.datetime)): c.number_format = fmt


def flat_table():
    wb = Workbook(); ws = wb.active; ws.title = "Customers"
    put(ws, 1, 1, ["Customer ID", "Name", "City", "Credit Limit", "Active"], True)
    rows = [("C-101", "Harbour Cafe", "Portsmouth", 5000, True), ("C-102", "Northside Bakery", "Leeds", 2500, True),
            ("C-103", "Green Grocer Co", "Bristol", 8000, False), ("C-104", "Pier Kiosk", "Brighton", 1000, True),
            ("C-105", "Hilltop Deli", "Bath", 3000, True)]
    for i, r in enumerate(rows): put(ws, 2 + i, 1, list(r))
    return wb


def expense_form():
    wb = Workbook(); ws = wb.active; ws.title = "Expense Claim"
    ws["A1"] = "Expense Claim"; ws["A1"].font = Font(bold=True, size=14)
    put(ws, 3, 1, ["Employee Name:", "Jordan Sample"])
    put(ws, 4, 1, ["Department:", "Field Sales"])
    put(ws, 5, 1, ["Claim Date:", dt.date(2026, 2, 3)], fmt=D)
    put(ws, 6, 1, ["Purpose of Travel:", "Client visits, northern region"])
    put(ws, 7, 1, ["Amount Claimed:", 412.6])
    put(ws, 9, 1, ["Employee Signature:"])
    put(ws, 10, 1, ["Approved By:"])
    return wb


def timesheet_grid():
    # The form + grid case is fixtures/timesheet.xlsx; this one adds a Projects list the lines refer to (also the mixed case).
    wb = Workbook(); ws = wb.active; ws.title = "Timesheet"
    ws["A1"] = "Weekly Timesheet"; ws["A1"].font = Font(bold=True, size=14)
    put(ws, 3, 1, ["Employee:", "Robin Placeholder"])
    put(ws, 4, 1, ["Week Ending:", dt.date(2026, 3, 7)], fmt=D)
    put(ws, 6, 1, ["Date", "Project", "Hours", "Billable"], True)
    lines = [(dt.date(2026, 3, 2), "P-01", 7.5, "Yes"), (dt.date(2026, 3, 3), "P-02", 8, "Yes"), (dt.date(2026, 3, 4), "P-01", 6, "No"),
             (dt.date(2026, 3, 5), "P-03", 8, "Yes"), (dt.date(2026, 3, 6), "P-02", 4, "Yes")]
    for i, r in enumerate(lines): put(ws, 7 + i, 1, list(r), fmt=D)
    put(ws, 12, 1, ["Total Hours", None, "=SUM(C7:C11)"], True)
    put(ws, 14, 1, ["Employee Signature:"])
    put(ws, 15, 1, ["Manager Approval:"])
    p = wb.create_sheet("Projects")
    put(p, 1, 1, ["Project Code", "Project Name", "Client"], True)
    for i, r in enumerate([("P-01", "Website refresh", "Harbour Cafe"), ("P-02", "Inventory audit", "Green Grocer Co"), ("P-03", "Menu redesign", "Hilltop Deli")]):
        put(p, 2 + i, 1, list(r))
    return wb


def payments_register():
    wb = Workbook(); ws = wb.active; ws.title = "Payments"
    put(ws, 1, 1, ["Date", "Reference", "Payer", "Method", "Amount"], True)
    rows = [(dt.date(2026, 1, 5), "PAY-0001", "Harbour Cafe", "Card", 120.0), (dt.date(2026, 1, 6), "PAY-0002", "Pier Kiosk", "Cash", 45.5),
            (dt.date(2026, 1, 6), "PAY-0003", "Hilltop Deli", "Transfer", 310.0), (dt.date(2026, 1, 9), "PAY-0004", "Harbour Cafe", "Card", 88.25),
            (dt.date(2026, 1, 12), "PAY-0005", "Northside Bakery", "Transfer", 640.0), (dt.date(2026, 1, 13), "PAY-0006", "Pier Kiosk", "Card", 19.99)]
    for i, r in enumerate(rows): put(ws, 2 + i, 1, list(r), fmt=D)
    return wb


def invoice():
    wb = Workbook(); ws = wb.active; ws.title = "Invoice"
    ws["A1"] = "INVOICE"; ws["A1"].font = Font(bold=True, size=16)
    put(ws, 3, 1, ["Invoice No:", "INV-2026-017"])
    put(ws, 4, 1, ["Invoice Date:", dt.date(2026, 4, 1)], fmt=D)
    put(ws, 5, 1, ["Bill To:", "Hilltop Deli"])
    put(ws, 6, 1, ["Due Date:", dt.date(2026, 5, 1)], fmt=D)
    put(ws, 8, 1, ["Item", "Quantity", "Unit Price", "Line Total"], True)
    items = [("Menu design", 1, 450), ("Printed menus", 40, 3.5), ("Table cards", 25, 1.2)]
    for i, (n, q, p) in enumerate(items): put(ws, 9 + i, 1, [n, q, p, f"=B{9+i}*C{9+i}"])
    put(ws, 12, 1, ["Subtotal", None, None, "=SUM(D9:D11)"], True)
    put(ws, 14, 3, ["Tax (20%):", "=D12*0.2"])
    put(ws, 15, 3, ["Total Due:", "=D12+D14"])
    return wb


def orders_products():
    wb = Workbook(); o = wb.active; o.title = "Orders"
    put(o, 1, 1, ["Order ID", "Product Code", "Quantity", "Unit Price", "Order Value"], True)
    orders = [("SO-1", "PR-A", 3), ("SO-2", "PR-B", 10), ("SO-3", "PR-A", 1), ("SO-4", "PR-C", 6), ("SO-5", "PR-B", 2)]
    for i, (oid, code, q) in enumerate(orders):
        r = 2 + i
        put(o, r, 1, [oid, code, q, f"=VLOOKUP(B{r},Products!A:C,3,FALSE)", f"=C{r}*D{r}"])
    p = wb.create_sheet("Products")
    put(p, 1, 1, ["Code", "Product", "Price"], True)
    for i, r in enumerate([("PR-A", "Coffee beans 1kg", 18.5), ("PR-B", "Paper cups (100)", 6.0), ("PR-C", "Oat milk 1l", 2.4)]): put(p, 2 + i, 1, list(r))
    return wb


def summary_detail():
    wb = Workbook(); d = wb.active; d.title = "Sales"
    put(d, 1, 1, ["Date", "Region", "Rep", "Amount"], True)
    rows = [(dt.date(2026, 1, 8), "North", "Avery", 1200), (dt.date(2026, 1, 15), "South", "Blake", 800), (dt.date(2026, 2, 3), "North", "Avery", 950),
            (dt.date(2026, 2, 11), "South", "Casey", 1430), (dt.date(2026, 2, 20), "North", "Blake", 610), (dt.date(2026, 1, 28), "South", "Casey", 300)]
    for i, r in enumerate(rows): put(d, 2 + i, 1, list(r), fmt=D)
    s = wb.create_sheet("Summary")
    put(s, 1, 1, ["Region", "Total Sales", "Deals"], True)
    for i, reg in enumerate(["North", "South"]):
        put(s, 2 + i, 1, [reg, f'=SUMIFS(Sales!D:D,Sales!B:B,A{2+i})', f'=COUNTIFS(Sales!B:B,A{2+i})'])
    return wb


def repeated_forms():
    # Several copies of the same form, one per sheet: one document type, one document per sheet.
    wb = Workbook(); wb.remove(wb.active)
    weeks = [("Week 1", dt.date(2026, 3, 7), [8, 7.5, 8, 6, 8]), ("Week 2", dt.date(2026, 3, 14), [8, 8, 0, 8, 4]), ("Week 3", dt.date(2026, 3, 21), [7, 7, 7, 7, 7])]
    for name, end, hours in weeks:
        ws = wb.create_sheet(name)
        put(ws, 1, 1, ["Employee:", "Robin Placeholder"])
        put(ws, 2, 1, ["Week Ending:", end], fmt=D)
        put(ws, 4, 1, ["Day", "Hours"], True)
        for i, (day, h) in enumerate(zip(["Mon", "Tue", "Wed", "Thu", "Fri"], hours)): put(ws, 5 + i, 1, [day, h])
        put(ws, 10, 1, ["Total", "=SUM(B5:B9)"], True)
    return wb


def repeated_forms_one_sheet():
    # Two copies of one form stacked on one sheet.
    wb = Workbook(); ws = wb.active; ws.title = "Timesheets"
    r = 1
    for end, hours in [(dt.date(2026, 3, 7), [8, 7.5, 8]), (dt.date(2026, 3, 14), [6, 8, 8])]:
        put(ws, r, 1, ["Employee:", "Robin Placeholder"])
        put(ws, r + 1, 1, ["Week Ending:", end], fmt=D)
        put(ws, r + 3, 1, ["Day", "Hours"], True)
        for i, (day, h) in enumerate(zip(["Mon", "Tue", "Wed"], hours)): put(ws, r + 4 + i, 1, [day, h])
        put(ws, r + 7, 1, ["Total", f"=SUM(B{r+4}:B{r+6})"], True)
        r += 10
    return wb


def horizontal_grid():
    # Days across the columns, one row per project, a total per row and per day.
    wb = Workbook(); ws = wb.active; ws.title = "Timesheet"
    put(ws, 1, 1, ["Employee:", "Robin Placeholder"])
    put(ws, 2, 1, ["Week Ending:", dt.date(2026, 3, 7)], fmt=D)
    put(ws, 4, 1, ["Project", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun", "Total"], True)
    rows = [("Website refresh", [4, 4, None, 6, 2, None, None]), ("Inventory audit", [4, 3.5, 8, 2, 6, None, None]), ("Admin", [None, None, None, None, None, 1, None])]
    for i, (p, hs) in enumerate(rows):
        r = 5 + i
        put(ws, r, 1, [p] + hs + [f"=SUM(B{r}:H{r})"])
    put(ws, 8, 1, ["Total"] + [f"=SUM({c}5:{c}7)" for c in "BCDEFGHI"], True)
    return wb


def sparse_grid():
    # Blank days and cells in the middle of the grid; the grid must keep its rows and columns.
    wb = Workbook(); ws = wb.active; ws.title = "Log"
    put(ws, 1, 1, ["Date", "Site", "Visitors", "Notes"], True)
    rows = [(dt.date(2026, 6, 1), None, None, None), (dt.date(2026, 6, 2), None, None, None), (dt.date(2026, 6, 3), "Harbour", 42, None),
            (dt.date(2026, 6, 4), "Harbour", 38, "Rain"), (dt.date(2026, 6, 5), "Pier", None, "Closed"), (dt.date(2026, 6, 6), "Pier", 51, None)]
    for i, r in enumerate(rows): put(ws, 2 + i, 1, list(r), fmt=D)
    return wb


def mixed():
    # A timesheet form with lines, a flat projects list, a rates table used by a lookup, and a summary.
    wb = timesheet_grid()
    ws = wb["Timesheet"]
    put(ws, 6, 5, ["Rate", "Amount"], True)
    for r in range(7, 12):
        ws.cell(row=r, column=5, value=f"=VLOOKUP(B{r},Rates!A:B,2,FALSE)")
        ws.cell(row=r, column=6, value=f"=C{r}*E{r}")
    ws.cell(row=12, column=6, value="=SUM(F7:F11)")
    rt = wb.create_sheet("Rates")
    put(rt, 1, 1, ["Project Code", "Hourly Rate"], True)
    for i, r in enumerate([("P-01", 65), ("P-02", 55), ("P-03", 70)]): put(rt, 2 + i, 1, list(r))
    s = wb.create_sheet("By Project")
    put(s, 1, 1, ["Project Code", "Hours", "Amount"], True)
    for i, code in enumerate(["P-01", "P-02", "P-03"]):
        put(s, 2 + i, 1, [code, f"=SUMIFS(Timesheet!C7:C11,Timesheet!B7:B11,A{2+i})", f"=SUMIFS(Timesheet!F7:F11,Timesheet!B7:B11,A{2+i})"])
    return wb


# ---- Negative and ambiguous layouts --------------------------------------------------------------------------------

def notes_only():
    wb = Workbook(); ws = wb.active; ws.title = "Notes"
    ws["A1"] = "Meeting notes, March"
    ws["A3"] = "We agreed to move the stock count to the first Monday of each month and to review supplier terms before renewal."
    ws["A5"] = "Follow up with the landlord about the lease and the parking spaces."
    return wb


def numbers_only():
    wb = Workbook(); ws = wb.active; ws.title = "Sheet1"
    for r in range(1, 8):
        for c in range(1, 6): ws.cell(row=r, column=c, value=(r * 7 + c * 3) % 23)
    return wb


def one_note_and_table():
    # One "Note:" line above a table is not a form.
    wb = Workbook(); ws = wb.active; ws.title = "Stock"
    ws["A1"] = "Note: counts are taken on Monday mornings"
    put(ws, 3, 1, ["SKU", "Item", "On Hand", "Reorder Level"], True)
    for i, r in enumerate([("SKU-1", "Flour 25kg", 12, 5), ("SKU-2", "Sugar 10kg", 3, 4), ("SKU-3", "Yeast 500g", 20, 6), ("SKU-4", "Salt 5kg", 7, 2)]): put(ws, 4 + i, 1, list(r))
    return wb


def key_value_list():
    # Two text columns of labels and values with a header: settings, or a two-field list? Ambiguous.
    wb = Workbook(); ws = wb.active; ws.title = "Info"
    put(ws, 1, 1, ["Field", "Value"], True)
    for i, r in enumerate([("Company", "Placeholder Trading Ltd"), ("Registered Office", "1 Example Street"), ("VAT Number", "GB000000000"), ("Year End", "31 March")]): put(ws, 2 + i, 1, list(r))
    return wb


BUILDERS = {
    "flat-table": flat_table, "form": expense_form, "form-grid": timesheet_grid, "register": payments_register,
    "header-detail": invoice, "cross-sheet-lookup": orders_products, "summary-detail": summary_detail,
    "repeated-forms": repeated_forms, "repeated-forms-one-sheet": repeated_forms_one_sheet, "horizontal-grid": horizontal_grid,
    "sparse-grid": sparse_grid, "mixed": mixed,
    "neg-notes-only": notes_only, "neg-numbers-only": numbers_only, "neg-one-note-and-table": one_note_and_table,
    "amb-key-value-list": key_value_list,
}

if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    tmp = tempfile.mkdtemp()
    raws = []
    for name, build in BUILDERS.items():
        p = os.path.join(tmp, f"{name}.xlsx"); build().save(p); raws.append(p)
    outdir = os.path.join(tmp, "out")
    subprocess.run(["soffice", "--headless", "--calc", "--convert-to", "xlsx:Calc MS Excel 2007 XML", "--outdir", outdir, *raws], check=True, capture_output=True)
    for name in BUILDERS: shutil.copy(os.path.join(outdir, f"{name}.xlsx"), os.path.join(OUT, f"{name}.xlsx"))
    print("wrote", len(BUILDERS), "workbooks to", OUT)
