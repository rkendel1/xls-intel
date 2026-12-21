"""Builds fixtures/timesheet.xlsx: a one-week timesheet form, the shape most small businesses use.

A form, not a table: label/value rows at the top ("Resource Name: (Please Type)" beside the name, one label with its
value typed into the same cell, one left empty), a Day/Date/Project/Hours grid, a SUM total under the hours, and
signature lines. People and projects are invented. LibreOffice recalculates so the total carries a cached value.
Run: python3 fixtures/build_timesheet.py   (needs openpyxl and soffice)
"""
import datetime as dt, os, shutil, subprocess, tempfile
from openpyxl import Workbook
from openpyxl.styles import Font

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "timesheet.xlsx")

wb = Workbook()
ws = wb.active
ws.title = "Timesheet"
ws["A1"] = "Weekly Timesheet"; ws["A1"].font = Font(bold=True, size=14)
ws["A3"] = "Resource Name: (Please Type)"; ws["B3"] = "Alex Example"
ws["A4"] = "Resource ID:"
ws["A5"] = "Hiring Manager Name (Please Type): Sam Sample"
ws["A6"] = "Week Ending:"; ws["B6"] = dt.date(2026, 1, 17); ws["B6"].number_format = "d mmm yyyy"
for i, h in enumerate(["Day", "Date", "Project", "Hours", "Notes"]):
    c = ws.cell(row=8, column=i + 1, value=h); c.font = Font(bold=True)
days = [("Sunday", None, None, None), ("Monday", "Website refresh", 8, None), ("Tuesday", "Website refresh", 7.5, "Client call"),
        ("Wednesday", "Inventory audit", 8, None), ("Thursday", "Inventory audit", 6, "Left early"), ("Friday", "Website refresh", 8, None),
        ("Saturday", None, None, None)]
start = dt.date(2026, 1, 11)
for i, (day, project, hours, note) in enumerate(days):
    r = 9 + i
    ws.cell(row=r, column=1, value=day)
    d = ws.cell(row=r, column=2, value=start + dt.timedelta(days=i)); d.number_format = "d mmm yyyy"
    if project: ws.cell(row=r, column=3, value=project)
    if hours is not None: ws.cell(row=r, column=4, value=hours)
    if note: ws.cell(row=r, column=5, value=note)
ws["A16"] = "Total Hours"; ws["A16"].font = Font(bold=True); ws["D16"] = "=SUM(D9:D15)"
ws["A18"] = "Employee Signature:"
ws["A19"] = "Manager Approval:"

tmp = tempfile.mkdtemp()
raw = os.path.join(tmp, "timesheet.xlsx")
wb.save(raw)
outdir = os.path.join(tmp, "out")
subprocess.run(["soffice", "--headless", "--calc", "--convert-to", "xlsx:Calc MS Excel 2007 XML", "--outdir", outdir, raw], check=True, capture_output=True)
shutil.copy(os.path.join(outdir, "timesheet.xlsx"), OUT)
print("wrote", OUT)
