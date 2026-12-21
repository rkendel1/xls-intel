"""Build the real-world-style workbook corpus used to evaluate spreadsheet understanding.

Five workbooks, one per business process, each written with openpyxl and then recalculated by LibreOffice
headless so that every formula cell carries a cached value, as a workbook saved by Excel would. Each workbook
has an answer key (<slug>.expected.json) written from the design of the workbook, not from any analysis tool.

Run: python3 -I corpus/build_corpus.py   (needs openpyxl and soffice)
"""
import datetime as dt
import json
import os
import random
import re
import shutil
import subprocess
import tempfile
import zipfile
import xml.etree.ElementTree as ET

from openpyxl import Workbook, load_workbook
from openpyxl.formatting.rule import CellIsRule, FormulaRule
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.formula import ArrayFormula
from openpyxl.worksheet.table import Table, TableStyleInfo

HERE = os.path.dirname(os.path.abspath(__file__))
D = dt.date
DATE = "dd/mm/yyyy"
MONEY = "#,##0.00"
MONEY0 = "#,##0"
PCT = "0.0%"
HDR_FONT = Font(bold=True, color="FFFFFF")
HDR_FILL = PatternFill("solid", fgColor="305496")
RED = PatternFill("solid", fgColor="FFC7CE")
AMBER = PatternFill("solid", fgColor="FFEB9C")
GREEN = PatternFill("solid", fgColor="C6EFCE")


def letters(headers, start=1):
    return {h: get_column_letter(start + i) for i, h in enumerate(headers)}


def quote(sheet):
    return f"'{sheet}'" if re.search(r"[^A-Za-z0-9_]", sheet) else sheet


class Book:
    def __init__(self, slug, purpose):
        self.slug = slug
        self.wb = Workbook()
        self._first = True
        self.x = {"slug": slug, "purpose": purpose, "entities": [], "relationships": [], "calculations": [],
                  "parameters": [], "workflows": [], "overrides": [], "dataIssues": [], "hidden": [],
                  "namedRanges": [], "tables": [], "advancedFeatures": [], "ambiguities": []}

    # ---- structure -------------------------------------------------------------------------------------------
    def sheet(self, title):
        if self._first:
            ws = self.wb.active
            ws.title = title
            self._first = False
        else:
            ws = self.wb.create_sheet(title)
        return ws

    def title(self, ws, rng, text, size=14):
        first = rng.split(":")[0]
        ws[first] = text
        ws[first].font = Font(bold=True, size=size)
        ws[first].alignment = Alignment(horizontal="left", vertical="center")
        ws.merge_cells(rng)

    def grid(self, ws, headers, rows, formulas=None, hrow=1, fmt=None, entity=None, idcol=None, startcol=1,
             widths=None):
        """Write a header row and data rows. A key in a row dict that names a formula column is a deviation:
        a value starting with '=' is a row-specific formula variant, anything else is a typed override."""
        formulas = formulas or {}
        fmt = fmt or {}
        L = letters(headers, startcol)
        for i, h in enumerate(headers):
            c = ws.cell(hrow, startcol + i, h)
            c.font = HDR_FONT
            c.fill = HDR_FILL
            c.alignment = Alignment(wrap_text=True, vertical="top")
        tags, example = {}, {}
        for k, d in enumerate(rows):
            r = hrow + 1 + k
            if d.get("_tag"):
                tags[d["_tag"]] = r
            for i, h in enumerate(headers):
                loc = f"{ws.title}!{L[h]}{r}"
                if h in d:
                    v = d[h]
                    if h in formulas:
                        if isinstance(v, str) and v.startswith("="):
                            self.issue("inconsistent", loc, d.get("_fnote", "formula differs from the rest of the column"))
                        else:
                            self.x["overrides"].append({"location": loc, "note": d.get("_onote", "typed value where column is otherwise a formula")})
                elif h in formulas:
                    v = formulas[h][0](r)
                    example.setdefault(h, (r, v))
                else:
                    v = None
                cell = ws.cell(r, startcol + i, v)
                if h in fmt:
                    cell.number_format = fmt[h]
            if d.get("_hide"):
                ws.row_dimensions[r].hidden = True
                self.x["hidden"].append({"kind": "row", "location": f"{ws.title}!{r}:{r}", "note": d.get("_hnote", "")})
        for h in headers:
            if h in example:
                r, v = example[h]
                self.x["calculations"].append({"sheet": ws.title, "column": h, "cell": f"{L[h]}{r}", "formula": v,
                                               "meaning": formulas[h][1]})
        if entity:
            self.x["entities"].append({"name": entity, "sheet": ws.title, "headerRow": hrow, "idColumn": idcol,
                                       "records": len(rows), "fields": list(headers)})
        for i, h in enumerate(headers):
            w = (widths or {}).get(h, max(10, min(28, len(h) + 4)))
            ws.column_dimensions[get_column_letter(startcol + i)].width = w
        ws.freeze_panes = ws.cell(hrow + 1, startcol)
        return L, tags

    def out(self, ws, cell, label, formula, meaning, fmt=None, array=False, label_cell=None):
        """A standalone output cell (dashboard / summary). The label goes in the cell to the left unless
        label_cell is given ('' = write no label)."""
        if label_cell is None:
            col = ws[cell].column
            label_cell = get_column_letter(col - 1) + str(ws[cell].row) if col > 1 else ""
        if label_cell and label is not None:
            ws[label_cell] = label
        ws[cell] = ArrayFormula(cell, "=" + formula) if array else formula
        if fmt:
            ws[cell].number_format = fmt
        self.x["calculations"].append({"sheet": ws.title, "column": label, "cell": cell,
                                       "formula": ("{=" + formula + "}") if array else formula, "meaning": meaning})
        if array:
            self.adv("array formula (CSE)", f"{ws.title}!{cell}", meaning)

    def param(self, ws, label_cell, value_cell, label, value, name=None, fmt=None, note=None):
        ws[label_cell] = label
        ws[value_cell] = value
        if fmt:
            ws[value_cell].number_format = fmt
        loc = f"{ws.title}!{value_cell}"
        p = {"name": label, "location": loc, "value": value.isoformat() if isinstance(value, dt.date) else value}
        if name:
            col = re.match("[A-Z]+", value_cell).group(0)
            row = re.search("[0-9]+", value_cell).group(0)
            self.name(name, f"{quote(ws.title)}!${col}${row}")
            p["namedRange"] = name
        if note:
            p["note"] = note
        self.x["parameters"].append(p)

    def name(self, name, ref):
        self.wb.defined_names[name] = DefinedName(name, attr_text=ref)
        self.x["namedRanges"].append(name)

    def table(self, ws, name, ref, style="TableStyleMedium2"):
        t = Table(displayName=name, ref=ref)
        t.tableStyleInfo = TableStyleInfo(name=style, showRowStripes=True)
        ws.add_table(t)
        self.x["tables"].append(name)

    def dv(self, ws, rng, items=None, formula=None, strict=False):
        f1 = formula if formula else '"' + ",".join(items) + '"'
        v = DataValidation(type="list", formula1=f1, allow_blank=True, showErrorMessage=strict)
        ws.add_data_validation(v)
        v.add(rng)

    def hide_col(self, ws, col, note):
        ws.column_dimensions[col].hidden = True
        self.x["hidden"].append({"kind": "column", "location": f"{ws.title}!{col}:{col}", "note": note})

    def hide_sheet(self, ws, note):
        ws.sheet_state = "hidden"
        self.x["hidden"].append({"kind": "sheet", "location": ws.title, "note": note})

    # ---- answer-key helpers ----------------------------------------------------------------------------------
    def issue(self, kind, loc, note):
        self.x["dataIssues"].append({"kind": kind, "location": loc, "note": note})

    def adv(self, feature, loc, note=""):
        self.x["advancedFeatures"].append({"feature": feature, "location": loc, "note": note})

    def rel(self, a, b, note=None):
        r = {"from": a, "to": b}
        if note:
            r["note"] = note
        self.x["relationships"].append(r)

    def wf(self, entity, field, states, note=None):
        w = {"entity": entity, "field": field, "states": states}
        if note:
            w["note"] = note
        self.x["workflows"].append(w)

    def amb(self, text):
        self.x["ambiguities"].append(text)

    # ---- output ----------------------------------------------------------------------------------------------
    def save(self):
        tmp = tempfile.mkdtemp()
        raw = os.path.join(tmp, f"{self.slug}.xlsx")
        self.wb.save(raw)
        outdir = os.path.join(tmp, "out")
        subprocess.run(["soffice", "--headless", "--calc", "--convert-to", "xlsx:Calc MS Excel 2007 XML",
                        "--outdir", outdir, raw], check=True, capture_output=True)
        dest = os.path.join(HERE, f"{self.slug}.xlsx")
        shutil.copy(os.path.join(outdir, f"{self.slug}.xlsx"), dest)
        shutil.rmtree(tmp, ignore_errors=True)
        with open(os.path.join(HERE, f"{self.slug}.expected.json"), "w") as f:
            json.dump(self.x, f, indent=2)
            f.write("\n")
        print("wrote", dest)
        return dest


def header_row(ws, row, labels, col=1):
    for i, h in enumerate(labels):
        c = ws.cell(row, col + i, h)
        c.font = HDR_FONT
        c.fill = HDR_FILL


# ======================================================================================================================
# 1. Job costing - Ridgeline Builders
# ======================================================================================================================
def build_job_costing():
    rng = random.Random(101)
    b = Book("job-costing", "A building contractor tracks each job's contract value, approved change orders, labour, "
                            "materials and overhead costs against budget to see margin and which jobs are over budget.")
    dash = b.sheet("Dashboard")
    jobs = b.sheet("Jobs")
    ts = b.sheet("Timesheets")
    mat = b.sheet("Materials")
    co = b.sheet("Change Orders")
    st = b.sheet("Settings")

    # ---- Settings ----
    b.title(st, "A1:B1", "Settings & labour rates")
    b.param(st, "A3", "B3", "Overhead allocation %", 0.12, "OverheadRate", PCT, "applied to labour + materials cost")
    b.param(st, "A4", "B4", "Target margin %", 0.18, "TargetMargin", PCT)
    b.param(st, "A5", "B5", "Overtime multiplier", 1.5, "OTMultiplier")
    b.param(st, "A6", "B6", "Materials markup %", 0.10, None, PCT,
            "not referenced by any formula: Materials!I hard-codes 1.1 instead")
    b.param(st, "A7", "B7", "Financial year start", D(2026, 7, 1), None, DATE)
    roles = [("Site Supervisor", 68, 115, "Level 6"), ("Carpenter", 52, 90, "Level 4"), ("Apprentice", 28, 55, "Yr 3"),
             ("Labourer", 38, 66, "Level 2"), ("Electrician", 61, 105, "Subcontract"), ("Plumber", 63, 108, "Subcontract"),
             ("Tiler", 49, 86, "Subcontract")]
    rate = {r[0]: r for r in roles}
    b.grid(st, ["Role", "Cost Rate", "Charge Rate", "Award Level"],
           [{"Role": r[0], "Cost Rate": r[1], "Charge Rate": r[2], "Award Level": r[3]} for r in roles],
           hrow=3, startcol=4, entity="LabourRate", idcol="Role", fmt={"Cost Rate": MONEY, "Charge Rate": MONEY},
           widths={"Role": 18})
    st.freeze_panes = None
    st.column_dimensions["A"].width = 26
    b.table(st, "tblRates", "D3:G10", "TableStyleLight9")

    # ---- Jobs master data (inputs) ----
    jobdefs = [
        ("J-1001", "Hartley St kitchen renovation", "M. Okafor", "Complete", D(2026, 2, 2), D(2026, 3, 20)),
        ("J-1002", "Bayview deck & pergola", "Lindqvist family", "Invoiced", D(2026, 3, 9), D(2026, 4, 17)),
        ("J-1003", "Greenway Medical fit-out", "Greenway Medical Group", "Active", D(2026, 8, 3), None),
        ("J-1004", "Unit 4 bathroom remodel", "Owners Corp SP 4471", "Complete", D(2026, 5, 11), D(2026, 6, 12)),
        ("J-1005", "Coastal Cafe shopfit", "Coastal Cafe Pty Ltd", "Active", D(2026, 10, 5), None),
        ("J-1006", "Elm Rd rear extension", "R & T Castellano", "Active", D(2026, 7, 13), None),
        ("J-1007", "School canteen upgrade", "Wattle Grove Primary P&C", "Bid", None, None),
        ("J-1008", "Warehouse mezzanine", "Brightline Logistics", "Active", D(2026, 9, 14), None),
        ("J-1009", "Granny flat - Kemp St", "H. Kemp", "On Hold", D(2026, 6, 1), None),
        ("J-1010", "Office partitioning L2", "Fenwick & Rhodes Lawyers", "Complete", D(2026, 4, 20), D(2026, 5, 29)),
        ("J-1011", "Pool house", "D. Abernethy", "Cancelled", None, None),
        ("J-1012", "Townhouse defects rectification", "Summit Homes", "Active", D(2026, 11, 2), None),
    ]
    crew = {"J-1001": ["Priya Nair", "Josh Bell", "Lee Chen", "Sam Ortiz"],
            "J-1002": ["Tom Kowalski", "Ana Ruiz"],
            "J-1003": ["Dan Whitfield", "Priya Nair", "Marco Ferri", "Ana Ruiz"],
            "J-1004": ["Lee Chen", "Sam Ortiz"],
            "J-1005": ["Tom Kowalski", "Marco Ferri", "Josh Bell"],
            "J-1006": ["Dan Whitfield", "Priya Nair", "Ana Ruiz", "Josh Bell"],
            "J-1008": ["Tom Kowalski", "Ana Ruiz", "Marco Ferri"],
            "J-1009": ["Priya Nair"],
            "J-1010": ["Tom Kowalski", "Marco Ferri"],
            "J-1012": ["Dan Whitfield", "Josh Bell"]}
    emp_role = {"Dan Whitfield": "Site Supervisor", "Priya Nair": "Carpenter", "Tom Kowalski": "Carpenter",
                "Josh Bell": "Apprentice", "Ana Ruiz": "Labourer", "Marco Ferri": "Electrician", "Lee Chen": "Plumber",
                "Sam Ortiz": "Tiler"}
    jd = {j[0]: j for j in jobdefs}
    cutoff = D(2026, 12, 14)
    trows, labour = [], {}
    for jid, people in crew.items():
        _, _, _, status, start, finish = jd[jid]
        end = finish or (D(2026, 7, 10) if jid == "J-1009" else cutoff)
        for p in people:
            n = 1 if jid in ("J-1009", "J-1002") else rng.choice([1, 1, 2])
            for _ in range(n):
                span = max(0, (end - start).days - 4)
                day = start + dt.timedelta(days=rng.randint(0, span))
                day -= dt.timedelta(days=day.weekday())  # timesheet keyed by week-commencing Monday
                if day < start:
                    day += dt.timedelta(days=7)
                hrs = rng.choice([16, 20, 24, 30, 32, 36, 38])
                ot = rng.choice([None, None, None, 4, 6])
                trows.append({"Date": day, "Job": jid, "Employee": p, "Role": emp_role[p], "Hours": hrs, "OT Hours": ot})
    trows.sort(key=lambda d: d["Date"])
    for d in trows:
        cr = rate[d["Role"]][1]
        labour[d["Job"]] = labour.get(d["Job"], 0) + d["Hours"] * cr + (d["OT Hours"] or 0) * cr * 1.5
    # deliberate imperfections in the timesheet log
    i_txt = next(i for i, d in enumerate(trows) if d["Job"] == "J-1003")
    trows[i_txt]["Hours"] = str(trows[i_txt]["Hours"] - 0.5)
    trows[i_txt]["_tag"] = "texthours"
    i_case = next(i for i, d in enumerate(trows) if d["Role"] == "Carpenter" and d["Job"] == "J-1006")
    trows[i_case]["Role"] = "carpenter"
    trows[i_case]["_tag"] = "lowercase"
    dup_src = next(i for i, d in enumerate(trows) if d["Job"] == "J-1008")
    dup = {k: v for k, v in trows[dup_src].items() if not k.startswith("_")}
    trows[dup_src]["_tag"] = "dupsrc"
    dup["_tag"] = "dup"
    trows.insert(dup_src + 1, dup)
    trows.append({"Date": D(2026, 12, 7), "Job": "J-1021", "Employee": "Josh Bell", "Role": "Apprentice", "Hours": 24,
                  "Notes": "defects - Summit", "_tag": "orphan"})
    trows.append({"Date": "31/04/2026", "Job": "J-1010", "Employee": "Marco Ferri", "Role": "Electrician", "Hours": 8,
                  "Notes": "late docket from April", "_tag": "baddate"})
    for d in trows:
        if d.get("Job") == "J-1009":
            d["Notes"] = "Client paused - finance approval"
    TH = ["Date", "Job", "Employee", "Role", "Hours", "OT Hours", "Cost Rate", "Charge Rate", "Labour Cost",
          "Charge Value", "Week Ending", "Notes"]
    T = letters(TH)
    TF = {
        "Cost Rate": (lambda r: f"=VLOOKUP({T['Role']}{r},tblRates,2,FALSE)", "hourly cost rate for the role, looked up in the rate table"),
        "Charge Rate": (lambda r: f"=INDEX(Settings!$F$4:$F$10,MATCH({T['Role']}{r},Settings!$D$4:$D$10,0))", "hourly charge-out rate for the role"),
        "Labour Cost": (lambda r: f"=ROUND({T['Hours']}{r}*{T['Cost Rate']}{r}+{T['OT Hours']}{r}*{T['Cost Rate']}{r}*OTMultiplier,2)", "ordinary hours at cost rate plus overtime hours at cost rate times the overtime multiplier"),
        "Charge Value": (lambda r: f"=ROUND(({T['Hours']}{r}+{T['OT Hours']}{r})*{T['Charge Rate']}{r},2)", "all hours (ordinary + overtime) at the charge-out rate"),
        "Week Ending": (lambda r: f"={T['Date']}{r}+7-WEEKDAY({T['Date']}{r},2)", "the Sunday ending the week of the entry"),
    }
    _, ttags = b.grid(ts, TH, trows, TF, entity="TimesheetEntry", idcol=None,
                      fmt={"Date": DATE, "Week Ending": DATE, "Cost Rate": MONEY, "Charge Rate": MONEY,
                           "Labour Cost": MONEY, "Charge Value": MONEY}, widths={"Notes": 30, "Employee": 16, "Role": 16})
    nts = len(trows) + 1
    b.table(ts, "tblTime", f"A1:L{nts}")
    b.dv(ts, f"D2:D{nts + 50}", [r[0] for r in roles])
    b.issue("text-number", f"Timesheets!E{ttags['texthours']}", "Hours stored as text; Labour Cost coerces it, but the Dashboard SUMIFS of hours ignores it")
    b.issue("inconsistent", f"Timesheets!D{ttags['lowercase']}", "role typed in lower case ('carpenter'); lookups are case-insensitive so it still resolves")
    b.issue("duplicate", f"Timesheets!A{ttags['dup']}:L{ttags['dup']}", f"exact duplicate of row {ttags['dupsrc']}; labour cost for J-1008 is double-counted")
    b.issue("orphan", f"Timesheets!B{ttags['orphan']}", "job J-1021 does not exist in Jobs (probably a typo for J-1012); its cost is not attributed to any job")
    b.issue("malformed-date", f"Timesheets!A{ttags['baddate']}", "'31/04/2026' is text and not a real date (April has 30 days); Week Ending shows #VALUE!")
    b.issue("blank", "Timesheets!F", "OT Hours is blank on most rows; blank is treated as zero")

    # ---- Materials ----
    suppliers = {"Timber": "Coastline Timber & Hardware", "Fixings": "Coastline Timber & Hardware",
                 "Electrical": "Sparkway Electrical Wholesale", "Plumbing": "Aquaflow Plumbing Supplies",
                 "Finishes": "Tilemart Direct", "Hire": "Hireright Equipment"}
    items = {"Timber": [("H3 treated pine 90x45 (6m)", 18.40), ("LVL beam 240x45", 96.0), ("Decking 140x32 merbau (lm)", 12.9)],
             "Fixings": [("Batten screws (box 500)", 42.0), ("Joist hangers (bag 20)", 58.0)],
             "Electrical": [("TPS cable 2.5mm (100m)", 165.0), ("LED downlight kit", 24.5), ("Double GPO", 11.2)],
             "Plumbing": [("PEX pipe 16mm (50m)", 88.0), ("Mixer tapware set", 289.0)],
             "Finishes": [("Porcelain tile 600x600 (m2)", 46.0), ("Gyprock 10mm sheet", 21.5), ("Paint 15L low sheen", 172.0)],
             "Hire": [("Scissor lift hire (week)", 520.0), ("Skip bin 6m3", 410.0)]}
    mrows, mats = [], {}
    dock = 4410
    for jid in crew:
        _, _, _, status, start, finish = jd[jid]
        end = finish or (D(2026, 7, 10) if jid == "J-1009" else cutoff)
        for _ in range(2 if jid in ("J-1009", "J-1002", "J-1004") else 3):
            cat = rng.choice(list(items))
            desc, uc = rng.choice(items[cat])
            qty = rng.choice([1, 2, 4, 6, 10, 12, 20, 30]) if uc < 100 else rng.choice([1, 2, 3])
            day = start + dt.timedelta(days=rng.randint(0, max(0, (end - start).days)))
            dock += rng.randint(3, 40)
            mrows.append({"Docket No": f"DK{dock}", "Date": day, "Job": jid, "Supplier": suppliers[cat],
                          "Description": desc, "Qty": qty, "Unit Cost": uc, "Category": cat})
    mrows.sort(key=lambda d: d["Date"])
    for d in mrows:
        mats[d["Job"]] = mats.get(d["Job"], 0) + d["Qty"] * d["Unit Cost"]
    i_ov = next(i for i, d in enumerate(mrows) if d["Job"] == "J-1005")
    mrows[i_ov]["Cost"] = round(mrows[i_ov]["Qty"] * mrows[i_ov]["Unit Cost"] + 85, 2)
    mrows[i_ov]["_onote"] = "typed total including an $85 delivery fee instead of Qty x Unit Cost"
    mrows[i_ov]["Description"] += " (incl delivery)"
    mats["J-1005"] += 85
    mrows.append({"Docket No": "CR-118", "Date": D(2026, 11, 20), "Job": "J-1006", "Supplier": "Coastline Timber & Hardware",
                  "Description": "Credit - returned LVL beam", "Qty": -1, "Unit Cost": 96.0, "Category": "Timber"})
    mats["J-1006"] -= 96
    MH = ["Docket No", "Date", "Job", "Supplier", "Description", "Qty", "Unit Cost", "Cost", "Charge Out", "Category"]
    M = letters(MH)
    MF = {"Cost": (lambda r: f"=ROUND({M['Qty']}{r}*{M['Unit Cost']}{r},2)", "quantity times unit cost"),
          "Charge Out": (lambda r: f"=ROUND({M['Cost']}{r}*1.1,2)", "cost plus 10% materials markup (hard-coded 1.1)")}
    b.grid(mat, MH, mrows, MF, entity="MaterialPurchase", idcol="Docket No",
           fmt={"Date": DATE, "Unit Cost": MONEY, "Cost": MONEY, "Charge Out": MONEY},
           widths={"Description": 32, "Supplier": 28})
    b.dv(mat, "J2:J200", list(items) + ["Other"])
    b.issue("inconsistent", f"Materials!I2:I{len(mrows) + 1}",
            "hard-coded constant: Charge Out multiplies by 1.1, duplicating Settings!B6 (Materials markup %) which no formula uses")

    # ---- Change orders ----
    corows = [
        ("CO-01", "J-1002", D(2026, 3, 30), "Add privacy screen to pergola", 2850, "Approved", "K. Lindqvist", D(2026, 4, 2)),
        ("CO-02", "J-1003", D(2026, 8, 24), "Extra consult room power & data", 4600, "Approved", "Practice Mgr", D(2026, 9, 1)),
        ("CO-03", "J-1005", D(2026, 11, 3), "Upgrade counter to stone top", 3900, "Pending", None, None),
        ("CO-04", "J-1006", D(2026, 8, 17), "Relocate stormwater pit", 2200, "Approved", "R. Castellano", D(2026, 8, 19)),
        ("CO-05", "J-1006", D(2026, 10, 12), "Skylight over family room", 3450, "Approved ", "R. Castellano", D(2026, 10, 30)),
        ("CO-06", "J-1008", D(2026, 10, 2), "Second stair to mezzanine", 7800, "Rejected", None, None),
        ("CO-07", "J-1010", D(2026, 5, 6), "Additional glazed partition", 5250, "approved", "Office Mgr", D(2026, 5, 8)),
        ("CO-08", "J-1012", D(2026, 12, 1), "Replace rotten fascia (unit 3)", 1650, "Pending", None, None),
        ("CO-09", "J-1003", D(2026, 10, 19), "Reception joinery change", -1200, "Approved", "Practice Mgr", D(2026, 10, 21)),
        ("CO-10", "J-1006", D(2026, 12, 8), "Ensuite tile upgrade", 2780, "Pending", None, None),
    ]
    CH = ["CO No", "Job", "Date Raised", "Description", "Amount", "Status", "Approved By", "Approved Date", "Days Open"]
    C = letters(CH)
    crow_dicts = [{k: v for k, v in zip(CH[:8], c) if v is not None} for c in corows]
    CF = {"Days Open": (lambda r: f'=IF({C["Status"]}{r}="Pending",TODAY()-{C["Date Raised"]}{r},IF({C["Approved Date"]}{r}="","",{C["Approved Date"]}{r}-{C["Date Raised"]}{r}))',
                        "days a pending change order has been waiting (to today), otherwise days it took to approve")}
    b.grid(co, CH, crow_dicts, CF, entity="ChangeOrder", idcol="CO No",
           fmt={"Date Raised": DATE, "Approved Date": DATE, "Amount": MONEY}, widths={"Description": 34})
    b.dv(co, "F2:F100", ["Pending", "Approved", "Rejected"])
    b.issue("inconsistent", "Change Orders!F6", "status 'Approved ' has a trailing space, so the Approved COs SUMIFS on Jobs does not count this $3,450 for J-1006")
    b.issue("inconsistent", "Change Orders!F8", "status typed in lower case ('approved'); SUMIFS is case-insensitive so it is still counted")
    b.issue("blank", "Change Orders!G4", "Approved By / Approved Date blank on pending and rejected change orders")

    # ---- Jobs ----
    JH = ["Job ID", "Job Name", "Client", "Status", "Start Date", "Finish Date", "Contract Value", "Approved COs",
          "Revised Contract", "Labour Cost", "Materials Cost", "Overhead", "Total Cost", "Budget Cost", "Cost Variance",
          "Margin $", "Margin %", "Health", "Working Days", "Notes", "Est Ref"]
    J = letters(JH)
    factors = {"J-1001": 1.12, "J-1002": 1.15, "J-1003": 1.25, "J-1004": 1.1, "J-1005": 1.6, "J-1006": 0.9,
               "J-1008": 0.93, "J-1009": 2.6, "J-1010": 1.08, "J-1012": 1.9}
    markup = {"J-1003": 1.12}
    notes = {"J-1003": "Stage 2 fit-out starts Jan", "J-1006": "Extra excavation - rock. Talk to client re variation",
             "J-1009": "On hold until client finance approved", "J-1011": "Client withdrew before start",
             "J-1007": "Tender due 15 Jan", "J-1010": "Final invoice sent 2 Jun"}
    jrows = []
    for i, (jid, name, client, status, start, finish) in enumerate(jobdefs):
        cost = (labour.get(jid, 0) + mats.get(jid, 0)) * 1.12
        if jid == "J-1007":
            budget, contract = 52000, 61500
        elif jid == "J-1011":
            budget, contract = 38000, 45900
        else:
            budget = round(cost * factors[jid] / 100) * 100
            contract = round(budget * markup.get(jid, 1.3) / 100) * 100
        d = {"Job ID": jid, "Job Name": name, "Client": client, "Status": status, "Start Date": start,
             "Finish Date": finish, "Contract Value": contract, "Budget Cost": budget, "Notes": notes.get(jid),
             "Est Ref": f"EST-26-{110 + i * 7}", "_tag": jid}
        d = {k: v for k, v in d.items() if v is not None}
        if jid == "J-1011":
            d.update(_hide=True, _hnote="cancelled job hidden rather than deleted")
        jrows.append(d)
    jrows[1]["Overhead"] = 1850
    jrows[1]["_onote"] = "overhead typed as a fixed amount (agreed with accountant) instead of the allocation formula"
    jrows[7]["Overhead"] = f"=ROUND(({J['Labour Cost']}9+{J['Materials Cost']}9)*0.12,2)"
    jrows[7]["_fnote"] = "hard-coded constant: overhead uses 0.12 typed into the formula instead of the OverheadRate named range"
    jrows[9]["Margin %"] = 0.22
    jrows[9]["_onote"] = "Margin % typed as 22% (figure from the final invoice) over the formula"
    JF = {
        "Approved COs": (lambda r: f'=SUMIFS(\'Change Orders\'!$E:$E,\'Change Orders\'!$B:$B,{J["Job ID"]}{r},\'Change Orders\'!$F:$F,"Approved")', "sum of approved change orders for the job"),
        "Revised Contract": (lambda r: f"={J['Contract Value']}{r}+{J['Approved COs']}{r}", "original contract value plus approved change orders"),
        "Labour Cost": (lambda r: f"=SUMIFS(Timesheets!$I$2:$I$200,Timesheets!$B$2:$B$200,{J['Job ID']}{r})", "labour cost booked to the job from timesheets"),
        "Materials Cost": (lambda r: f"=SUMIFS(Materials!$H:$H,Materials!$C:$C,{J['Job ID']}{r})", "materials cost booked to the job"),
        "Overhead": (lambda r: f"=ROUND(({J['Labour Cost']}{r}+{J['Materials Cost']}{r})*OverheadRate,2)", "overhead allocated as a percentage of labour + materials"),
        "Total Cost": (lambda r: f"={J['Labour Cost']}{r}+{J['Materials Cost']}{r}+{J['Overhead']}{r}", "labour + materials + overhead to date"),
        "Cost Variance": (lambda r: f"={J['Budget Cost']}{r}-{J['Total Cost']}{r}", "budget minus cost to date (negative = over budget)"),
        "Margin $": (lambda r: f"={J['Revised Contract']}{r}-{J['Total Cost']}{r}", "revised contract value minus cost to date"),
        "Margin %": (lambda r: f"=IFERROR({J['Margin $']}{r}/{J['Revised Contract']}{r},0)", "margin as a share of revised contract value"),
        "Health": (lambda r: f'=IF({J["Status"]}{r}="Bid","-",IF({J["Total Cost"]}{r}>{J["Budget Cost"]}{r},"Over budget",IF({J["Margin %"]}{r}<TargetMargin,"Below target","On track")))', "job health flag: over budget, below target margin, or on track (bids excluded)"),
        "Working Days": (lambda r: f'=IF(OR({J["Start Date"]}{r}="",{J["Finish Date"]}{r}=""),"",NETWORKDAYS({J["Start Date"]}{r},{J["Finish Date"]}{r}))', "working days between start and finish for finished jobs"),
    }
    money_cols = ["Contract Value", "Approved COs", "Revised Contract", "Labour Cost", "Materials Cost", "Overhead",
                  "Total Cost", "Budget Cost", "Cost Variance", "Margin $"]
    b.grid(jobs, JH, jrows, JF, entity="Job", idcol="Job ID",
           fmt={"Start Date": DATE, "Finish Date": DATE, **{h: MONEY for h in money_cols}, "Margin %": PCT},
           widths={"Job Name": 30, "Client": 24, "Notes": 36})
    b.dv(jobs, "D2:D100", ["Bid", "Active", "On Hold", "Complete", "Invoiced"])
    b.hide_col(jobs, "U", "estimating reference column hidden")
    jobs.conditional_formatting.add("R2:R100", FormulaRule(formula=['R2="Over budget"'], fill=RED))
    jobs.conditional_formatting.add("Q2:Q100", FormulaRule(formula=['AND(D2<>"Bid",Q2<TargetMargin)'], fill=AMBER))
    jobs.conditional_formatting.add("O2:O100", CellIsRule(operator="lessThan", formula=["0"], font=Font(color="9C0006")))
    b.issue("inconsistent", "Jobs!D12", "status 'Cancelled' is not in the Status validation list (Bid, Active, On Hold, Complete, Invoiced); row is hidden")
    b.issue("blank", "Jobs!E8:F8", "bid job has no start/finish dates; active jobs have no finish date")

    # ---- Dashboard ----
    b.title(dash, "A1:E1", "Ridgeline Builders - Job Profitability Dashboard", 16)
    b.out(dash, "B2", None, "=TODAY()", "report date", DATE)
    dash["A2"] = "As at"
    b.out(dash, "B4", "Active jobs", '=COUNTIF(Jobs!D2:D40,"Active")', "number of active jobs")
    b.out(dash, "B5", "Contract value incl. approved COs", "=SUM(Jobs!I2:I40)", "total revised contract value of all jobs (includes bids and the hidden cancelled job)", MONEY0)
    b.out(dash, "B6", "Total cost to date", "=SUM(Jobs!M2:M40)", "total cost to date across all jobs", MONEY0)
    b.out(dash, "B7", "Overall margin %", "=IFERROR((B5-B6)/B5,0)", "overall margin across the portfolio", PCT)
    b.out(dash, "B8", "Jobs over budget", '=COUNTIF(Jobs!R2:R40,"Over budget")', "count of jobs flagged over budget")
    b.out(dash, "B9", "Cost on active jobs", '=SUMPRODUCT((Jobs!D2:D40="Active")*Jobs!M2:M40)', "cost to date on active jobs only", MONEY0)
    b.adv("SUMPRODUCT", "Dashboard!B9", "boolean multiplication: (status = Active) * total cost")
    b.out(dash, "B10", "Largest overrun (active job)", 'MAX(IF(Jobs!D2:D40="Active",Jobs!M2:M40-Jobs!N2:N40))', "largest amount by which an active job's cost exceeds its budget (negative if none is over)", MONEY0, array=True)
    b.out(dash, "B11", "Best margin job", "=INDEX(Jobs!B2:B40,MATCH(MAX(Jobs!Q2:Q40),Jobs!Q2:Q40,0))", "name of the job with the highest margin %")
    b.adv("INDEX/MATCH", "Dashboard!B11", "INDEX/MATCH on MAX")
    b.out(dash, "B12", "Pending change orders", "=SUMIFS('Change Orders'!E:E,'Change Orders'!F:F,\"Pending\")", "value of change orders awaiting client approval", MONEY0)
    b.out(dash, "B13", "Labour hours this FY", '=SUMIFS(Timesheets!E:E,Timesheets!A:A,">="&Settings!B7)', "ordinary labour hours since the financial-year start (text hours are ignored)", "0.0")
    header_row(dash, 15, ["Month", "Label", "Labour hours", "Labour cost"])
    for i, m in enumerate(range(7, 13)):
        r = 16 + i
        dash[f"A{r}"] = D(2026, m, 1)
        dash[f"A{r}"].number_format = DATE
        f_lab = f'=TEXT(A{r},"mmm yyyy")'
        f_hrs = f'=SUMIFS(Timesheets!$E:$E,Timesheets!$A:$A,">="&A{r},Timesheets!$A:$A,"<="&EOMONTH(A{r},0))'
        f_cost = f'=SUMIFS(Timesheets!$I:$I,Timesheets!$A:$A,">="&A{r},Timesheets!$A:$A,"<="&EOMONTH(A{r},0))'
        if i == 0:
            b.out(dash, f"B{r}", "Month label", f_lab, "month name for the row", label_cell="")
            b.out(dash, f"C{r}", "Labour hours (month)", f_hrs, "ordinary hours on timesheets dated within the month", label_cell="")
            b.out(dash, f"D{r}", "Labour cost (month)", f_cost, "labour cost on timesheets dated within the month", MONEY0, label_cell="")
        else:
            dash[f"B{r}"], dash[f"C{r}"], dash[f"D{r}"] = f_lab, f_hrs, f_cost
            dash[f"D{r}"].number_format = MONEY0
    dash.column_dimensions["A"].width = 34
    dash.column_dimensions["B"].width = 28
    dash.column_dimensions["C"].width = 14
    dash.column_dimensions["D"].width = 14
    dash.conditional_formatting.add("B8", CellIsRule(operator="greaterThan", formula=["0"], fill=RED))

    # ---- relationships / workflows / features / ambiguities ----
    b.rel("TimesheetEntry.Job", "Job.Job ID")
    b.rel("TimesheetEntry.Role", "LabourRate.Role")
    b.rel("MaterialPurchase.Job", "Job.Job ID")
    b.rel("ChangeOrder.Job", "Job.Job ID")
    b.wf("Job", "Status", ["Bid", "Active", "On Hold", "Complete", "Invoiced"], "'Cancelled' also appears (hidden row) though not in the validation list")
    b.wf("ChangeOrder", "Status", ["Pending", "Approved", "Rejected"])
    b.adv("VLOOKUP against an Excel table name", "Timesheets!G2", "=VLOOKUP(D2,tblRates,2,FALSE)")
    b.adv("INDEX/MATCH", "Timesheets!H2")
    b.adv("WEEKDAY date arithmetic", "Timesheets!K2")
    b.adv("NETWORKDAYS", "Jobs!S2")
    b.adv("EOMONTH / TEXT date bucketing", "Dashboard!B16:D21")
    b.adv("named ranges used in formulas", "Jobs!L2, Jobs!R2, Timesheets!I2", "OverheadRate, TargetMargin, OTMultiplier")
    b.adv("conditional formatting", "Jobs!O:R, Dashboard!B8")
    b.amb("Budget Cost is a whole-of-job budget but Total Cost is cost to date; with no % complete, 'over budget' and margin for active jobs compare unlike quantities. Is there a percent-complete or forecast-to-complete figure?")
    b.amb("Should Margin % for active jobs use cost to date (as the sheet does) or forecast final cost?")
    b.amb("Should the 12% overhead apply to subcontract trades (Electrician, Plumber, Tiler) as well as employees?")
    b.amb("Is the hard-coded 10% materials markup the intended charge-out rate, and is Charge Out ever invoiced (it is not used anywhere)?")
    b.amb("Do Bid and Cancelled jobs belong in the dashboard contract-value and margin totals? (They are currently included.)")
    b.amb("Timesheet Date appears to be week-commencing; is each row a weekly total or a single day's hours?")
    b.amb("Is Charge Value / Charge Rate used for cost-plus billing on some jobs, or informational only?")
    b.amb("Should change orders with a trailing-space or lower-case status be treated as approved?")
    return b


# ======================================================================================================================
# 2. Inventory & purchasing - Harbour Lane Coffee Supply Co.
# ======================================================================================================================
def build_inventory():
    b = Book("inventory-purchasing", "A cafe-supplies wholesaler tracks stock on hand from stock movements, raises purchase "
                                     "orders to suppliers, receives them, and flags items that have fallen to their reorder point.")
    summ = b.sheet("Stock Summary")
    items = b.sheet("Items")
    po = b.sheet("Purchase Orders")
    mv = b.sheet("Movements")
    sup = b.sheet("Suppliers")
    lists = b.sheet("Lists")

    # ---- Lists (hidden) ----
    po_status = ["Draft", "Sent", "Part Received", "Received", "Closed", "Cancelled"]
    mv_types = ["Opening", "Receipt", "Issue", "Adjustment", "Return to Supplier", "Write-off"]
    cats = ["Coffee", "Milk", "Cups & Lids", "Syrups", "Cleaning", "Parts", "Tea"]
    lists["A1"], lists["B1"], lists["C1"] = "PO Status", "Movement Type", "Category"
    for i, v in enumerate(po_status):
        lists[f"A{i + 2}"] = v
    for i, v in enumerate(mv_types):
        lists[f"B{i + 2}"] = v
    for i, v in enumerate(cats):
        lists[f"C{i + 2}"] = v
    b.param(lists, "E1", "E2", "Default lead time (days)", 7, "DefaultLeadTime")
    b.param(lists, "E4", "E5", "Slow mover days", 90, None, None, "not referenced: Stock Summary!B8 hard-codes 90")
    b.param(lists, "E7", "E8", "Valuation method", "Latest cost", None, None, "descriptive only; stock is valued at the Items unit cost")
    b.name("POStatusList", "Lists!$A$2:$A$7")
    b.name("MoveTypeList", "Lists!$B$2:$B$7")
    b.name("SKUList", "OFFSET(Items!$A$2,0,0,COUNTA(Items!$A:$A)-1,1)")
    b.adv("OFFSET (dynamic named range)", "SKUList", "OFFSET(Items!$A$2,0,0,COUNTA(Items!$A:$A)-1,1), used as a validation list")
    b.hide_sheet(lists, "drop-down lists and parameters")

    # ---- Suppliers ----
    sdefs = [("S01", "Roastworks Wholesale", 3, "Net 14", 250, "Grace Pillay", "A"),
             ("S02", "Valley Fresh Dairy", 2, "Net 7", 150, "Orders desk", "A"),
             ("S03", "Pacific Paper Co", 10, "Net 30", 500, "Liam Turner", "B"),
             ("S04", "Sweet Harbour Syrups", 7, "Net 30", 200, "Mia Osei", "B"),
             ("S05", "CleanPro Supplies", 5, "Net 30", 100, "Accounts", "A"),
             ("S06", "Espresso Parts Direct", 14, "Prepay", 0, "Viktor Ilic", "C"),
             ("S07", "Leaf & Co Imports", 21, "Net 30", 300, "Hana Mori", "B")]
    SH = ["Supplier ID", "Supplier Name", "Lead Time (days)", "Payment Terms", "Min Order $", "Contact", "Phone", "Rating"]
    srows = []
    for i, s in enumerate(sdefs):
        d = dict(zip(["Supplier ID", "Supplier Name", "Lead Time (days)", "Payment Terms", "Min Order $", "Contact", "Rating"], s))
        d["Phone"] = f"(02) 5550 {1100 + 37 * i}"
        srows.append(d)
    b.grid(sup, SH, srows, entity="Supplier", idcol="Supplier ID", fmt={"Min Order $": MONEY0}, widths={"Supplier Name": 26})
    b.dv(sup, "H2:H50", ["A", "B", "C"])

    # ---- Items ----
    idefs = [
        ("BEAN-HOUSE-1KG", "House Blend Beans 1kg", "Coffee", "Roastworks Wholesale", "bag", 21.50, 40, 60, "Y"),
        ("BEAN-DECAF-1KG", "Swiss Water Decaf 1kg", "Coffee", "Roastworks Wholesale", "bag", 26.00, 10, 20, "Y"),
        ("BEAN-ETH-1KG", "Single Origin Ethiopia 1kg", "Coffee", "Roastworks Wholesale", "bag", 31.00, 8, 12, "Y"),
        ("MILK-FC-2L", "Full Cream Milk 2L", "Milk", "Valley Fresh Dairy", "btl", 3.10, 60, 120, "Y"),
        ("MILK-OAT-1L", "Barista Oat Milk 1L", "Milk", "Valley Fresh Dairy", "ctn", 3.85, 48, 96, "Y"),
        ("MILK-ALM-1L", "Barista Almond Milk 1L", "Milk", "Valley Fresh Dairy", "ctn", 3.95, 24, 48, "Y"),
        ("CUP-8OZ-DW", "8oz Double Wall Cup (ctn 1000)", "Cups & Lids", "Pacific Paper Co", "ctn", 68.00, 6, 10, "Y"),
        ("CUP-12OZ-DW", "12oz Double Wall Cup (ctn 1000)", "Cups & Lids", "Pacific Paper Co", "ctn", 79.00, 8, 12, "Y"),
        ("LID-90-SIP", "90mm Sip Lid (ctn 1000)", "Cups & Lids", "Pacific Paper Co.", "ctn", 34.00, 8, 12, "Y"),
        ("SYR-VAN-750", "Vanilla Syrup 750ml", "Syrups", "Sweet Harbour Syrups", "btl", 9.40, 12, 24, "Y"),
        ("SYR-CAR-750", "Caramel Syrup 750ml", "Syrups", "Sweet Harbour Syrups", "btl", 9.40, 12, 24, "Y"),
        ("SYR-HAZ-750", "Hazelnut Syrup 750ml", "Syrups", "Sweet Harbour Syrups", "btl", 9.40, 12, 24, "Y"),
        ("CLN-TAB-100", "Espresso Cleaning Tablets (100)", "Cleaning", "CleanPro Supplies", "tub", 18.90, 6, 12, "Y"),
        ("CLN-MILK-1L", "Milk System Cleaner 1L", "Cleaning", "CleanPro Supplies", "btl", 14.20, 6, 12, "Y"),
        ("PRT-GSKT-58", "Group Head Gasket 58mm", "Parts", None, "ea", 7.50, 10, 20, "Y"),
        ("PRT-SHWR-58", "Shower Screen 58mm", "Parts", "Espresso Parts Direct", "ea", 12.80, 6, 10, "Y"),
        ("TEA-EB-100", "English Breakfast Tea (100)", "Tea", "Leaf & Co Imports", "box", 11.60, 10, 20, "Y"),
        ("CUP-12OZ-DW", "12oz DW Cup - OLD PRICE", "Cups & Lids", "Pacific Paper Co", "ctn", 72.00, 8, 12, "N"),
    ]
    IH = ["SKU", "Description", "Category", "Supplier", "UOM", "Unit Cost", "Reorder Point", "Reorder Qty", "On Hand",
          "On Order", "Available", "Reorder Flag", "Suggested Order", "Stock Value", "Last Received", "Active", "Notes"]
    tr = lambda col: f"tblItems[[#This Row],[{col}]]"
    keys = ["SKU", "Description", "Category", "Supplier", "UOM", "Unit Cost", "Reorder Point", "Reorder Qty", "Active"]
    irows = [{k: v for k, v in zip(keys, d) if v is not None} for d in idefs]
    irows[8]["Notes"] = "Supplier invoices say Pacific Paper Co."
    irows[14]["Notes"] = "buy from whoever has stock"
    irows[17]["Notes"] = "old line - do not reorder"
    IF = {
        "On Hand": (lambda r: f"=SUMIFS(Movements!$F:$F,Movements!$C:$C,{tr('SKU')})", "net signed quantity of all stock movements for the SKU"),
        "On Order": (lambda r: f"=SUMIFS('Purchase Orders'!$J:$J,'Purchase Orders'!$D:$D,{tr('SKU')})", "outstanding quantity on purchase-order lines for the SKU"),
        "Available": (lambda r: f"={tr('On Hand')}+{tr('On Order')}", "on hand plus on order"),
        "Reorder Flag": (lambda r: f'=IF({tr("Active")}="N","",IF({tr("Available")}<={tr("Reorder Point")},"REORDER",""))', "REORDER when an active item's available quantity is at or below its reorder point"),
        "Suggested Order": (lambda r: f'=IF({tr("Reorder Flag")}="REORDER",CEILING({tr("Reorder Point")}-{tr("Available")}+1,{tr("Reorder Qty")}),0)', "quantity to order, in multiples of the reorder quantity, to lift availability above the reorder point"),
        "Stock Value": (lambda r: f"=ROUND({tr('On Hand')}*{tr('Unit Cost')},2)", "on hand valued at unit cost"),
        "Last Received": (lambda r: f'=_xlfn.MAXIFS(Movements!$A:$A,Movements!$C:$C,{tr("SKU")},Movements!$B:$B,"Receipt")', "date of the most recent receipt movement (0 if never received)"),
    }
    b.grid(items, IH, irows, IF, entity="Item", idcol="SKU",
           fmt={"Unit Cost": MONEY, "Stock Value": MONEY, "Last Received": DATE},
           widths={"SKU": 16, "Description": 32, "Supplier": 22, "Notes": 30})
    ni = len(irows) + 1
    b.table(items, "tblItems", f"A1:Q{ni}")
    b.dv(items, "C2:C200", formula="Lists!$C$2:$C$8")
    b.dv(items, "P2:P200", ["Y", "N"])
    items.conditional_formatting.add(f"L2:L{ni}", FormulaRule(formula=['L2="REORDER"'], fill=RED))
    b.adv("structured references (this-row)", f"Items!I2:O{ni}", "tblItems[[#This Row],[SKU]] style formulas inside the Excel table")
    b.adv("MAXIFS", "Items!O2")
    b.adv("CEILING", "Items!M2")
    b.issue("duplicate", "Items!A19", "SKU CUP-12OZ-DW appears twice (second row is an inactive old-price line); both rows SUMIFS the same movements so its stock value is counted twice")
    b.issue("blank", "Items!D16", "no supplier for PRT-GSKT-58")
    b.issue("inconsistent", "Items!D10", "supplier spelled 'Pacific Paper Co.' (trailing full stop) - does not match Suppliers!B4 'Pacific Paper Co'")

    # ---- Purchase orders (one row per line, PO header fields repeated) ----
    PH = ["PO No", "Order Date", "Supplier", "SKU", "Description", "Qty Ordered", "Unit Cost", "Line Total",
          "Qty Received", "Outstanding", "Status", "Expected", "Late?", "Notes"]
    P = letters(PH)
    pos = [
        ("PO-0405", D(2026, 9, 14), "Roastworks Wholesale", [("BEAN-HOUSE-1KG", 60), ("BEAN-DECAF-1KG", 10), ("BEAN-ETH-1KG", 12)], "Closed", None),
        ("PO-0409", D(2026, 9, 28), "Valley Fresh Dairy", [("MILK-FC-2L", 120), ("MILK-OAT-1L", 96), ("MILK-ALM-1L", 48)], "Closed", None),
        ("PO-0412", D(2026, 10, 5), "Roastworks Wholesale", [("BEAN-HOUSE-1KG", 60), ("BEAN-DECAF-1KG", 20)], "Received", None),
        ("PO-0418", D(2026, 10, 20), "Pacific Paper Co", [("CUP-8OZ-DW", 10), ("CUP-12OZ-DW", 12), ("LID-90-SIP", 12)], "Part Received", "lids on backorder"),
        ("PO-0421", D(2026, 11, 2), "Valley Fresh Dairy", [("MILK-FC-2L", 120), ("MILK-OAT-1L", 96)], "received", None),
        ("PO-0425", D(2026, 11, 10), "Sweet Harbour Syrups", [("SYR-VAN-750", 24), ("SYR-CAR-750", 24)], "Sent", "chased 2/12 - says shipped"),
        ("PO-0427", D(2026, 11, 12), "Espresso Parts Direct", [("PRT-SHWR-58", 10), ("PRT-GSKT-58", 20)], "Cancelled", "prepay - cancelled, ordering elsewhere"),
        ("PO-0430", D(2026, 11, 24), "CleanPro Supplies", [("CLN-TAB-100", 12), ("CLN-MILK-1L", 12)], "Received", None),
        ("PO-0433", D(2026, 12, 1), "Roastworks Wholesale", [("BEAN-HOUSE-1KG", 60), ("BEAN-ETH-1KG", 12)], "Sent", None),
        ("PO-0436", D(2026, 12, 8), "Leaf & Co Imports", [("TEA-EB-100", 20)], "Sent", None),
        ("PO-0438", D(2026, 12, 15), "Valley Fresh Dairy", [("MILK-ALM-1L", 48), ("MILK-OAT-1L", 96)], "Sent", None),
        ("PO-0440", D(2026, 12, 18), "Pacific Paper Co", [("CUP-12OZ-DW", 12)], "Draft", "waiting on price confirmation"),
    ]
    prow = []
    for no, date, supn, lines, status, note in pos:
        for j, (sku, q) in enumerate(lines):
            d = {"PO No": no, "Order Date": date, "Supplier": supn, "SKU": sku, "Qty Ordered": q, "Status": status,
                 "_tag": f"{no}/{sku}"}
            if note and j == 0:
                d["Notes"] = note
            prow.append(d)
    k = next(i for i, d in enumerate(prow) if d["_tag"] == "PO-0433/BEAN-HOUSE-1KG")
    prow[k]["Unit Cost"] = 19.80
    prow[k]["_onote"] = "unit cost typed (promotional price) instead of the Items lookup"
    PF = {
        "Description": (lambda r: f'=_xlfn.XLOOKUP({P["SKU"]}{r},tblItems[SKU],tblItems[Description],"** check SKU **")', "item description looked up from Items (XLOOKUP with not-found text)"),
        "Unit Cost": (lambda r: f"=IFERROR(INDEX(Items!$F:$F,MATCH({P['SKU']}{r},Items!$A:$A,0)),0)", "current unit cost from Items"),
        "Line Total": (lambda r: f"={P['Qty Ordered']}{r}*{P['Unit Cost']}{r}", "quantity ordered times unit cost"),
        "Qty Received": (lambda r: f'=SUMIFS(Movements!$D:$D,Movements!$E:$E,{P["PO No"]}{r},Movements!$C:$C,{P["SKU"]}{r},Movements!$B:$B,"Receipt")', "receipt movements recorded against this PO and SKU"),
        "Outstanding": (lambda r: f'=IF(OR({P["Status"]}{r}="Cancelled",{P["Status"]}{r}="Closed"),0,MAX(0,{P["Qty Ordered"]}{r}-{P["Qty Received"]}{r}))', "quantity still to arrive, zero for cancelled or closed POs"),
        "Expected": (lambda r: f"=WORKDAY({P['Order Date']}{r},IFERROR(VLOOKUP({P['Supplier']}{r},Suppliers!$B$2:$C$20,2,FALSE),DefaultLeadTime))", "order date plus the supplier's lead time in working days (default lead time if supplier not found)"),
        "Late?": (lambda r: f'=IF(AND({P["Outstanding"]}{r}>0,{P["Expected"]}{r}<TODAY()),"LATE","")', "LATE when quantity is outstanding past the expected date"),
    }
    _, pt = b.grid(po, PH, prow, PF, entity="PurchaseOrderLine", idcol=None,
                   fmt={"Order Date": DATE, "Expected": DATE, "Unit Cost": MONEY, "Line Total": MONEY},
                   widths={"Description": 30, "Supplier": 22, "SKU": 16, "Notes": 30})
    np_ = len(prow) + 1
    b.dv(po, "K2:K200", formula="POStatusList")
    b.dv(po, "D2:D200", formula="SKUList")
    po.conditional_formatting.add("M2:M200", FormulaRule(formula=['M2="LATE"'], fill=RED))
    b.adv("XLOOKUP", f"Purchase Orders!E2:E{np_}", "LibreOffice 24.2: #NAME? (XLOOKUP unsupported); cached values are #NAME?. Nothing else depends on this column")
    b.adv("WORKDAY", "Purchase Orders!L2")
    r421 = pt["PO-0421/MILK-FC-2L"]
    b.issue("inconsistent", f"Purchase Orders!K{r421}:K{r421 + 1}", "status 'received' in lower case")
    r433 = pt["PO-0433/BEAN-HOUSE-1KG"]
    b.issue("inconsistent", f"Purchase Orders!K{r433}:K{r433 + 1}", "PO-0433 still 'Sent' although both lines were received on 3 Dec (status not maintained)")
    b.issue("inconsistent", f"Purchase Orders!J{pt['PO-0430/CLN-TAB-100']}", "PO-0430 line shows 12 outstanding although received: the receipt quantity was stored as text so Qty Received SUMIFS ignores it; the item's On Order is overstated")

    # ---- Movements ----
    open_qty = {"BEAN-HOUSE-1KG": 35, "BEAN-DECAF-1KG": 12, "BEAN-ETH-1KG": 6, "MILK-FC-2L": 80, "MILK-OAT-1L": 50,
                "MILK-ALM-1L": 30, "CUP-8OZ-DW": 5, "CUP-12OZ-DW": 20, "LID-90-SIP": 7, "SYR-VAN-750": 10, "SYR-CAR-750": 8,
                "SYR-HAZ-750": 14, "CLN-TAB-100": 4, "CLN-MILK-1L": 9, "PRT-GSKT-58": 18, "TEA-EB-100": 11}
    mrows = [{"Date": D(2026, 10, 1), "Type": "Opening", "SKU": s, "Qty": q, "Reference": "Stocktake 30-Sep", "Entered By": "JM"} for s, q in open_qty.items()]
    rec = [(D(2026, 10, 8), "BEAN-HOUSE-1KG", 60, "PO-0412"), (D(2026, 10, 8), "BEAN-DECAF-1KG", 20, "PO-0412"),
           (D(2026, 10, 31), "CUP-8OZ-DW", 10, "PO-0418"), (D(2026, 10, 31), "CUP-12OZ-DW", 12, "PO-0418"),
           (D(2026, 11, 4), "MILK-FC-2L", 120, "PO-0421"), (D(2026, 11, 4), "MILK-OAT-1L", 96, "PO-0421"),
           (D(2026, 11, 27), "CLN-TAB-100", "12", "PO-0430"), (D(2026, 11, 27), "CLN-MILK-1L", 12, "PO-0430"),
           (D(2026, 12, 3), "BEAN-HOUSE-1KG", 60, "PO-0433"), (D(2026, 12, 3), "BEAN-ETH-1KG", 12, "PO-0433")]
    for d_, s, q, ref in rec:
        m = {"Date": d_, "Type": "Receipt", "SKU": s, "Qty": q, "Reference": ref, "Entered By": "JM"}
        if isinstance(q, str):
            m["_tag"] = "textqty"
        mrows.append(m)
    other = [
        (D(2026, 10, 31), "Issue", "BEAN-HOUSE-1KG", 52, "Oct sales", "KT", None),
        (D(2026, 10, 31), "Issue", "MILK-FC-2L", 70, "Oct sales", "KT", None),
        (D(2026, 11, 6), "Return to Supplier", "MILK-FC-2L", 10, "PO-0421", "JM", "damaged in transit - credit requested"),
        (D(2026, 11, 15), "Adjustment", "SYR-CAR-750", -2, "Breakage", "KT", "2 bottles broken on shelf"),
        (D(2026, 11, 30), "Issue", "BEAN-HOUSE-1KG", 61, "Nov sales", "KT", None),
        (D(2026, 11, 30), "Issue", "MILK-FC-2L", 95, "Nov sales", "KT", None),
        (D(2026, 11, 30), "Issue", "MILK-OAT-1L", 60, "Nov sales", "KT", None),
        (D(2026, 11, 30), "Issue", "MLK-OAT-1L", 12, "Nov sales - cafe 3", "KT", None),
        (D(2026, 11, 30), "Issue", "CUP-12OZ-DW", 11, "Nov sales", "KT", None),
        (D(2026, 11, 30), "Issue", "CUP-12OZ-DW", 11, "Nov sales", "KT", None),
        (D(2026, 11, 30), "Issue", "SYR-VAN-750", 6, "Nov sales", "KT", None),
        ("2026-11-31", "Issue", "SYR-HAZ-750", 4, "Nov sales", "KT", None),
        (D(2026, 12, 2), "Write-off", "MILK-ALM-1L", 6, "Expired", "JM", "use-by 1 Dec"),
        (D(2026, 12, 15), "Issue", "BEAN-DECAF-1KG", 25, "Dec sales to date", "KT", None),
    ]
    tagmap = {7: "orphan", 8: "dupsrc", 9: "dup", 11: "baddate"}
    for i, (d_, t, s, q, ref, by, note) in enumerate(other):
        m = {"Date": d_, "Type": t, "SKU": s, "Qty": q, "Reference": ref, "Entered By": by}
        if note:
            m["Notes"] = note
        if i in tagmap:
            m["_tag"] = tagmap[i]
        mrows.append(m)
    VH = ["Date", "Type", "SKU", "Qty", "Reference", "Signed Qty", "Entered By", "Notes"]
    V = letters(VH)
    VF = {"Signed Qty": (lambda r: f'=IF(OR({V["Type"]}{r}="Issue",{V["Type"]}{r}="Write-off",{V["Type"]}{r}="Return to Supplier"),-ABS({V["Qty"]}{r}),IF({V["Type"]}{r}="Adjustment",{V["Qty"]}{r},ABS({V["Qty"]}{r})))',
                         "quantity with sign: issues, write-offs and supplier returns reduce stock; adjustments keep their typed sign; everything else adds")}
    _, vt = b.grid(mv, VH, mrows, VF, entity="StockMovement", idcol=None, fmt={"Date": DATE},
                   widths={"SKU": 16, "Reference": 20, "Notes": 34, "Type": 18})
    b.dv(mv, "B2:B300", formula="MoveTypeList")
    b.dv(mv, "C2:C300", formula="SKUList")
    b.issue("text-number", f"Movements!D{vt['textqty']}", "receipt quantity stored as text '12': Signed Qty (ABS) coerces it so On Hand is right, but Purchase Orders Qty Received (SUMIFS) ignores it")
    b.issue("orphan", f"Movements!C{vt['orphan']}", "SKU 'MLK-OAT-1L' does not exist (typo for MILK-OAT-1L); the 12 units issued are not deducted from any item")
    b.issue("duplicate", f"Movements!A{vt['dup']}:H{vt['dup']}", f"duplicate of row {vt['dupsrc']} (CUP-12OZ-DW Nov sales entered twice)")
    b.issue("malformed-date", f"Movements!A{vt['baddate']}", "'2026-11-31' is text (November has 30 days); quantity still counts in On Hand because SUMIFS keys on SKU only")
    b.issue("blank", "Movements!H", "Notes mostly blank")

    # ---- Stock Summary ----
    b.title(summ, "A1:E1", "Harbour Lane Coffee Supply Co. - Stock Summary", 16)
    summ["A2"] = "Prices ex GST. Stock valued at latest unit cost."
    summ["A2"].font = Font(italic=True, color="666666")
    PO = "'Purchase Orders'"
    b.out(summ, "B4", "Total stock value", "=SUM(tblItems[Stock Value])", "total value of stock on hand", MONEY)
    b.out(summ, "B5", "Items at or below reorder point", '=COUNTIF(tblItems[Reorder Flag],"REORDER")', "number of items flagged REORDER")
    b.out(summ, "B6", "Open purchase order value",
          f'=SUMPRODUCT(({PO}!$K$2:$K$60<>"Cancelled")*({PO}!$K$2:$K$60<>"Closed")*{PO}!$J$2:$J$60*{PO}!$G$2:$G$60)',
          "value of quantities still outstanding on open purchase orders", MONEY)
    b.adv("SUMPRODUCT", "Stock Summary!B6", "boolean multiplication over status, outstanding qty and unit cost")
    b.out(summ, "B7", "Late PO lines", f'=COUNTIF({PO}!$M$2:$M$60,"LATE")', "PO lines past their expected date with quantity outstanding")
    b.out(summ, "B8", "Slow movers (no issue in 90 days)",
          '=SUMPRODUCT(--(COUNTIFS(Movements!$C$2:$C$100,tblItems[SKU],Movements!$B$2:$B$100,"Issue",Movements!$A$2:$A$100,">="&(TODAY()-90))=0))',
          "number of item rows with no Issue movement in the last 90 days")
    b.adv("SUMPRODUCT over COUNTIFS with an array criterion", "Stock Summary!B8", "COUNTIFS evaluated once per SKU in tblItems[SKU]")
    b.issue("inconsistent", "Stock Summary!B8", "hard-coded constant: 90 days typed into the formula, duplicating Lists!E5 (Slow mover days)")
    b.out(summ, "B9", "Last stock movement", "=INDEX(Movements!$A:$A,COUNTA(Movements!$A:$A))", "date on the last row of the movements log", DATE)
    b.out(summ, "B10", "Net units in last 10 movements", "=SUM(OFFSET(Movements!$F$1,COUNTA(Movements!$A:$A)-10,0,10,1))", "net signed quantity of the 10 most recently entered movements")
    b.adv("OFFSET", "Stock Summary!B10", "SUM over an OFFSET window sized from COUNTA")
    header_row(summ, 12, ["Category", "Active SKUs", "Stock Value", "Units On Order", "% of Value"])
    for i, cat in enumerate(cats):
        r = 13 + i
        summ[f"A{r}"] = cat
        fs = (f'=COUNTIFS(tblItems[Category],A{r},tblItems[Active],"Y")', f"=SUMIFS(tblItems[Stock Value],tblItems[Category],A{r})",
              f"=SUMIFS(tblItems[On Order],tblItems[Category],A{r})", f"=IFERROR(C{r}/$B$4,0)")
        if i == 0:
            b.out(summ, f"B{r}", "Active SKUs (category)", fs[0], "active item rows in the category", label_cell="")
            b.out(summ, f"C{r}", "Stock Value (category)", fs[1], "stock value in the category", MONEY, label_cell="")
            b.out(summ, f"D{r}", "Units On Order (category)", fs[2], "units on order in the category", label_cell="")
            b.out(summ, f"E{r}", "% of Value (category)", fs[3], "category share of total stock value", PCT, label_cell="")
        else:
            for c_, f_ in zip("BCDE", fs):
                summ[f"{c_}{r}"] = f_
            summ[f"C{r}"].number_format = MONEY
            summ[f"E{r}"].number_format = PCT
    summ["A20"] = "Total"
    summ["A20"].font = Font(bold=True)
    b.out(summ, "C20", "Stock Value (all categories)", "=SUM(C13:C19)", "sum of category values (reconciles to B4)", MONEY, label_cell="")
    summ.column_dimensions["A"].width = 36
    for c_ in "BCDE":
        summ.column_dimensions[c_].width = 16
    summ.conditional_formatting.add("B5", CellIsRule(operator="greaterThan", formula=["0"], fill=AMBER))
    summ.conditional_formatting.add("B7", CellIsRule(operator="greaterThan", formula=["0"], fill=RED))

    b.rel("Item.Supplier", "Supplier.Supplier Name", "by name, not ID; one spelling mismatch and one blank")
    b.rel("PurchaseOrderLine.SKU", "Item.SKU")
    b.rel("PurchaseOrderLine.Supplier", "Supplier.Supplier Name")
    b.rel("StockMovement.SKU", "Item.SKU")
    b.rel("StockMovement.Reference", "PurchaseOrderLine.PO No", "only for Receipt / Return to Supplier rows; other references are free text")
    b.wf("PurchaseOrderLine", "Status", po_status,
         "status is stored per line but is really a PO-level status repeated on every line; 'received' lower-case variant exists")
    b.wf("StockMovement", "Type", mv_types, "movement type, not a lifecycle; listed because it drives the stock sign")
    b.amb("Is status per purchase order or per line? It is repeated on each line and could diverge.")
    b.amb("Supplier lead time is labelled 'days' but Expected uses WORKDAY (working days). Calendar or working days?")
    b.amb("Should Draft purchase orders count as 'On Order'? They currently do (only Cancelled/Closed are excluded).")
    b.amb("Which row of the duplicated CUP-12OZ-DW SKU is authoritative, and should the inactive old-price line be deleted?")
    b.amb("Valuation is 'latest cost' (Items unit cost) - is FIFO or weighted average required for the accounts?")
    b.amb("Adjustments use the typed sign while other movements force a sign: is a negative Receipt or a positive Write-off ever legitimate?")
    b.amb("What should happen to the unmatched issue of 'MLK-OAT-1L' - correct it to MILK-OAT-1L?")
    b.amb("Should the supplier minimum order value block or warn on purchase orders below it? Nothing checks it.")
    return b


# ======================================================================================================================
# 3. Service scheduling - BrightPath Pool & Spa Care
# ======================================================================================================================
def build_scheduling():
    b = Book("service-scheduling", "A pool and spa maintenance business schedules recurring service visits for clients on "
                                   "weekly to annual plans, logs each visit, and works out who is due or overdue.")
    dash = b.sheet("Dashboard")
    sch = b.sheet("Schedule")
    cl = b.sheet("Clients")
    vi = b.sheet("Visits")
    su = b.sheet("Setup")

    # ---- Setup ----
    b.title(su, "A1:F1", "BrightPath Pool & Spa Care - scheduling setup")
    b.param(su, "A3", "B3", "Reminder window (days)", 7, "ReminderDays")
    b.param(su, "A4", "B4", "Overdue grace (days)", 3, "GraceDays")
    b.param(su, "A5", "B5", "Standard visit minutes", 45, None, None, "not referenced by any formula")
    plans = [("WKLY", "Weekly Pool Service", 1, "W", 85, 40), ("FORT", "Fortnightly Pool Service", 2, "W", 95, 45),
             ("MNTH", "Monthly Pool & Spa Check", 1, "M", 120, 60), ("QTR", "Quarterly Spa Service", 3, "M", 160, 75),
             ("ANNL", "Annual Equipment Inspection", 12, "M", 240, 120)]
    PH = ["Plan Code", "Plan Name", "Interval", "Unit", "Price per Visit", "Visit Minutes"]
    b.grid(su, PH, [dict(zip(PH, p)) for p in plans], hrow=7, entity="ServicePlan", idcol="Plan Code",
           fmt={"Price per Visit": MONEY}, widths={"Plan Name": 28, "Plan Code": 24})
    b.name("PlanTable", "Setup!$A$8:$F$12")
    b.dv(su, "D8:D20", ["W", "M"])
    techs = [("T1", "Kira Mendes", "North", 6), ("T2", "Ollie Brandt", "South", 6), ("T3", "Faith Adeyemi", "East", 5),
             ("T4", "Ravi Shah", "Casual", 4)]
    TH = ["Tech ID", "Tech Name", "Zone", "Max Visits/Day"]
    b.grid(su, TH, [dict(zip(TH, t)) for t in techs], hrow=7, startcol=8, entity="Technician", idcol="Tech ID",
           widths={"Tech Name": 16})
    b.table(su, "tblTechs", "H7:K11", "TableStyleLight9")
    su["M7"] = "Public Holidays"
    su["M7"].font = HDR_FONT
    su["M7"].fill = HDR_FILL
    hols = [D(2026, 10, 5), D(2026, 12, 25), D(2026, 12, 28), D(2027, 1, 1), D(2027, 1, 26), D(2027, 3, 8), D(2027, 4, 2)]
    for i, h in enumerate(hols):
        su[f"M{8 + i}"] = h
        su[f"M{8 + i}"].number_format = DATE
    su.column_dimensions["M"].width = 16
    b.name("Holidays", "Setup!$M$8:$M$14")
    su.freeze_panes = None
    b.x["parameters"].append({"name": "Public holidays", "location": "Setup!M8:M14", "value": [h.isoformat() for h in hols], "namedRange": "Holidays"})

    # ---- Clients ----
    CH = ["Client ID", "Client Name", "Street Address", "Suburb", "Phone", "Plan", "Start Date", "Tech", "Status",
          "Preferred Day", "Access Notes"]
    cdefs = [
        ("C101", "Okonkwo Residence", "14 Banksia Cres", "Northbank", "WKLY", D(2025, 11, 3), "T1", "Active", "Mon", "Side gate code 4471"),
        ("C102", "Lakeside Body Corporate", "2 Lakeside Dr", "Southgate", "FORT", D(2024, 9, 16), "T2", "Active", "Wed", "Key at building office"),
        ("C103", "Marsh & Daughters Physio", "88 Kent St", "Eastwood", "WKLY", D(2025, 2, 10), "T3", "Active", "Fri", "Hydro pool - before 7am only"),
        ("C104", "J & P Harrow", "7 Wattle Ave", "Northbank", "MNTH", D(2023, 5, 22), "T1", "Active", "Thu", None),
        ("C105", "Villa Serena Apartments", "120 Marine Pde", "Southgate", "FORT", D(2024, 1, 15), "T2", "Active", "Thu", "Sign in at reception"),
        ("C106", "Greenleaf Childcare", "5 School Rd", "Eastwood", "QTR", D(2025, 3, 3), "T3", "Active", "Tue", "No visits during nap time 12-2"),
        ("C107", "Dr A Whitcombe", "31 Ridge Rd", "Hillcrest", "MNTH", D(2024, 6, 10), "T4", "Active", "Mon", "Dog in yard - call first"),
        ("C108", "Hilltop Motel", "1 Summit Hwy", "Hillcrest", "WKLY", D(2022, 10, 3), "T2", "Active", "Tue", None),
        ("C109", "Coralie Fenwick", "9 Jacaranda Pl", "Northbank", "ANNL", D(2024, 2, 12), "T1", "Active", "Wed", None),
        ("C110", "Eastwood Swim School", "40 Aquatic Way", "Eastwood", "WKLY", D(2023, 8, 7), "T3", "Active", "Wed", "Large pool + toddler pool"),
        ("C111", "Bannister Family", "16 Fig Tree Ln", "Southgate", "FORT", D(2025, 9, 1), "T4", "Active", "Thu", None),
        ("C112", "Sato Residence", "3 Camellia Ct", "Northbank", "MNTH", "15th March 2026", "T1", "Active", "Tue", "Salt chlorinator"),
        ("C113", "Pemberton Lodge", "200 Valley Rd", "Hillcrest", "QTR", D(2025, 1, 6), "T2", "Active", "Mon", "Spa only"),
        ("C114", "Ridgeway Townhomes", "55 Ridgeway", "Hillcrest", "MNTH", D(2024, 4, 1), "T3", "Paused", "Fri", "Paused for resurfacing"),
        ("C115", "Kowalczyk Residence", "27 Elm St", "Southgate", "FORT", D(2023, 11, 20), "T1", "Cancelled", "Mon", "Moved interstate"),
        ("C116", "Morrow Dental", "12 Main St", "Eastwood", "MNTH", D(2025, 7, 14), None, "Active", "Fri", "Staff spa"),
        ("C117", "Aurora Day Spa", "8 Harbour St", "Southgate", "PREM", D(2026, 8, 3), "T2", "Active", "Wed", "Premium plan - price TBC"),
        ("C118", "Fitzgerald Residence", "61 Coral Rd", "Northbank", "WKLY", D(2026, 12, 14), "T4", "Active", "Mon", "New client"),
        ("C119", "Harrow, J & P", "7 Wattle Ave", "Northbank", "MNTH", D(2026, 11, 2), "T1", "Active", "Thu", None),
        ("C120", "Quayside Gym", "77 Quay St", "Southgate", "FORT", D(2024, 3, 4), "T3", "Active", "Tue", "Closed for renovation until Jan"),
    ]
    ckeys = ["Client ID", "Client Name", "Street Address", "Suburb", "Plan", "Start Date", "Tech", "Status", "Preferred Day", "Access Notes"]
    crows = []
    for i, c in enumerate(cdefs):
        d = {k: v for k, v in zip(ckeys, c) if v is not None}
        d["Phone"] = f"0400 555 {100 + i * 13:03d}"
        crows.append(d)
    b.grid(cl, CH, crows, entity="Client", idcol="Client ID", fmt={"Start Date": DATE},
           widths={"Client Name": 26, "Street Address": 20, "Access Notes": 34})
    b.dv(cl, "I2:I100", ["Active", "Paused", "Cancelled"])
    b.dv(cl, "F2:F100", formula="Setup!$A$8:$A$12")
    b.dv(cl, "J2:J100", ["Mon", "Tue", "Wed", "Thu", "Fri"])
    b.hide_col(cl, "E", "phone numbers hidden")
    b.issue("orphan", "Clients!F18", "plan code 'PREM' is not in the plan table; Schedule shows 'No plan' for this client")
    b.issue("duplicate", "Clients!A20", "C119 'Harrow, J & P' is the same household as C104 'J & P Harrow' (same address) entered again")
    b.issue("blank", "Clients!H17", "no technician assigned to C116")
    b.issue("malformed-date", "Clients!G13", "start date typed as text '15th March 2026'; Tenure shows blank via IFERROR")

    # ---- Visits ----
    v = []

    def add(date, cid, tech, outcome, mins=None, chem=None, notes=None, **kw):
        d = {"Visit Date": date, "Client ID": cid, "Tech": tech, "Outcome": outcome}
        if mins is not None:
            d["Minutes"] = mins
        if chem is not None:
            d["Chemicals $"] = chem
        if notes:
            d["Notes"] = notes
        d.update(kw)
        v.append(d)
    add(D(2026, 12, 7), "C101", "T1", "Completed", 40, 18.5)
    add(D(2026, 12, 14), "C101", "T1", "Completed", 38, 12.0)
    add(D(2026, 11, 19), "C102", "T2", "Completed", 50, 31.0)
    add(D(2026, 12, 3), "C102", "T2", "Completed", 46, 22.0)
    add(D(2026, 12, 17), "C102", "T2", "Missed - No Access", 10, None, "Office closed, no key left")
    add(D(2026, 12, 11), "C103", "T3", "Completed", 42, 26.0)
    add(D(2026, 12, 18), "C103", "T3", "Completed", 44, 19.0)
    add(D(2026, 10, 22), "C104", "T1", "Completed", 62, 35.0)
    add(D(2026, 11, 20), "C104", "T1", "completed", 58, 28.0)
    add(D(2026, 11, 26), "C105", "T2", "Completed", 47, 24.0)
    add(D(2026, 12, 10), "C105", "T2", "Completed", 45, 21.0)
    add(D(2026, 6, 15), "C106", "T3", "Completed", 80, 44.0)
    add(D(2026, 9, 15), "C106", "T3", "Completed", 72, 39.0)
    add(D(2026, 9, 28), "C107", "T4", "Completed", 65, 30.0)
    add(D(2026, 10, 28), "C107", "T4", "Completed", 60, 27.5)
    add(D(2026, 11, 30), "C107", "T4", "No-show", 0, None, "Tech sick - not rebooked")
    add(D(2026, 12, 8), "C108", "T2", "Completed", 35, 15.0)
    add(D(2026, 12, 15), "C108", "T2", "Completed", 37, 16.0)
    add(D(2026, 2, 10), "C109", "T1", "Completed", 125, 0, "Pump seal replaced")
    add(D(2026, 12, 9), "C110", "T3", "Completed", 55, 48.0)
    add(D(2026, 12, 16), "C110", "T3", "Completed", 52, 51.0)
    add(D(2026, 11, 12), "C111", "T4", "Completed", 44, 20.0)
    add(D(2026, 11, 26), "C111", "T4", "Completed", 43, 18.0)
    add(D(2026, 12, 10), "C111", "T4", "Rescheduled", None, None, "Client away - try 17th")
    add(D(2026, 11, 3), "C112", "T1", "Completed", 61, 25.0)
    add(D(2026, 12, 1), "C112", "T1", "Completed", 59, 22.0)
    add(D(2026, 10, 5), "C113", "T2", "Completed", 70, 33.0, "Public holiday visit - client request")
    add(D(2026, 9, 18), "C114", "T3", "Completed", 60, 26.0)
    add(D(2026, 10, 21), "C115", "T1", "Cancelled by Client", None, None, "Cancelled service")
    add(D(2026, 10, 16), "C116", "T3", "Completed", 55, 14.0)
    add(D(2026, 11, 18), "C116", "T4", "Completed", 57, 16.0)
    add(D(2026, 11, 4), "C120", "T3", "Completed", 48, 23.0)
    add(D(2026, 11, 24), "C120", "T3", "Completed", 46, 21.0)
    add(D(2026, 12, 8), "C120", "T3", "Completed", 45, 20.0)
    add("18/12/2026", "C101", "T1", "Completed", 41, 13.0, "entered from paper docket", _tag="textdate")
    add(D(2026, 12, 8), "C108", "T2", "Completed", 35, 15.0, None, _tag="dup")
    add(D(2026, 12, 2), "C999", "T1", "Completed", 5, None, "TEST - ignore", _tag="test1", _hide=True, _hnote="test entries hidden")
    add(D(2026, 12, 2), "C999", "T1", "Missed - No Access", 5, None, "TEST - ignore", _hide=True, _hnote="test entries hidden")
    add(D(2026, 12, 18), "C116", "T4", "MISSED - NO ACCESS", 5, None, "Reception said come back next week")
    v.sort(key=lambda d: (d["Visit Date"] if isinstance(d["Visit Date"], dt.date) else D(2026, 12, 18), d["Client ID"]))
    for i, d in enumerate(v):
        d["Visit ID"] = f"V{2601 + i}"
    VH = ["Visit ID", "Visit Date", "Client ID", "Client Name", "Tech", "Outcome", "Minutes", "Chemicals $", "Charge", "Month", "Notes"]
    V = letters(VH)
    VF = {
        "Client Name": (lambda r: f'=IFERROR(VLOOKUP({V["Client ID"]}{r},Clients!$A$2:$B$60,2,FALSE),"??")', "client name looked up from Clients"),
        "Charge": (lambda r: f'=IF({V["Outcome"]}{r}="Completed",IFERROR(VLOOKUP(VLOOKUP({V["Client ID"]}{r},Clients!$A$2:$F$60,6,FALSE),PlanTable,5,FALSE),0),0)', "price per visit of the client's plan, only for completed visits (nested VLOOKUP)"),
        "Month": (lambda r: f'=TEXT({V["Visit Date"]}{r},"yyyy-mm")', "visit month as text yyyy-mm"),
    }
    _, vt = b.grid(vi, VH, v, VF, entity="Visit", idcol="Visit ID",
                   fmt={"Visit Date": DATE, "Chemicals $": MONEY, "Charge": MONEY}, widths={"Notes": 34, "Client Name": 26, "Outcome": 20})
    b.dv(vi, "F2:F200", ["Completed", "Missed - No Access", "Rescheduled", "Cancelled by Client"])
    b.dv(vi, "E2:E200", formula="Setup!$H$8:$H$11")
    vi.conditional_formatting.add("F2:F200", FormulaRule(formula=['LEFT(F2,6)="Missed"'], fill=AMBER))
    r_noshow = next(i for i, d in enumerate(v) if d["Outcome"] == "No-show") + 2
    r_lc = next(i for i, d in enumerate(v) if d["Outcome"] == "completed") + 2
    r_uc = next(i for i, d in enumerate(v) if d["Outcome"] == "MISSED - NO ACCESS") + 2
    dup_src = next(i for i, d in enumerate(v) if d["Client ID"] == "C108" and d["Visit Date"] == D(2026, 12, 8) and "_tag" not in d) + 2
    b.issue("inconsistent", f"Visits!F{r_noshow}", "outcome 'No-show' is not in the validation list and does not match the 'Missed*' wildcard, so it is not counted as missed")
    b.issue("inconsistent", f"Visits!F{r_lc}", "outcome typed 'completed' (lower case); comparisons are case-insensitive so it still counts")
    b.issue("inconsistent", f"Visits!F{r_uc}", "outcome typed 'MISSED - NO ACCESS' (upper case)")
    b.issue("malformed-date", f"Visits!B{vt['textdate']}", "visit date '18/12/2026' stored as text: MAXIFS ignores it, so C101's last completed visit and next due date are a week early; Month formula returns the text unchanged")
    b.issue("duplicate", f"Visits!A{vt['dup']}", f"C108 visit on 8 Dec entered twice (rows {dup_src} and {vt['dup']}, different Visit IDs); revenue double-counted")
    b.issue("orphan", f"Visits!C{vt['test1']}:C{vt['test1'] + 1}", "test entries for non-existent client C999 (rows hidden); Client Name shows '??'; they are still counted by the Dashboard visit counts, completion rate and missed-visit count")
    b.issue("blank", "Visits!H", "Chemicals $ blank on missed/rescheduled visits")

    # ---- Schedule (one row per client, mirrors Clients) ----
    SH = ["Client ID", "Client Name", "Plan", "Interval", "Unit", "Last Completed", "Next Due", "Days Until Due",
          "Due Status", "Missed (90d)", "Visits YTD", "Revenue YTD", "Tenure (months)", "Tech Name", "Scheduler Notes"]
    S = letters(SH)
    VR, VC, VO = "Visits!$B$2:$B$80", "Visits!$C$2:$C$80", "Visits!$F$2:$F$80"
    SF = {
        "Client ID": (lambda r: f"=Clients!A{r}", "client ID mirrored from Clients"),
        "Client Name": (lambda r: f"=Clients!B{r}", "client name mirrored from Clients"),
        "Plan": (lambda r: f"=Clients!F{r}", "plan code mirrored from Clients"),
        "Interval": (lambda r: f'=IFERROR(VLOOKUP({S["Plan"]}{r},PlanTable,3,FALSE),"")', "plan interval"),
        "Unit": (lambda r: f'=IFERROR(VLOOKUP({S["Plan"]}{r},PlanTable,4,FALSE),"")', "plan interval unit: W weeks or M months"),
        "Last Completed": (lambda r: f'=_xlfn.MAXIFS({VR},{VC},{S["Client ID"]}{r},{VO},"Completed")', "date of the client's most recent completed visit (0 if none)"),
        "Next Due": (lambda r: f'=IF({S["Interval"]}{r}="","",WORKDAY(IF({S["Unit"]}{r}="M",EDATE(IF({S["Last Completed"]}{r}=0,Clients!G{r},{S["Last Completed"]}{r}),{S["Interval"]}{r}),IF({S["Last Completed"]}{r}=0,Clients!G{r},{S["Last Completed"]}{r})+7*{S["Interval"]}{r})-1,1,Holidays))',
                     "last completed visit (or start date if none) plus the plan interval in months (EDATE) or weeks, moved forward to the next working day that is not a public holiday"),
        "Days Until Due": (lambda r: f'=IF({S["Next Due"]}{r}="","",{S["Next Due"]}{r}-TODAY())', "days from today to the next due date (negative = past due)"),
        "Due Status": (lambda r: f'=IF(Clients!I{r}<>"Active","Inactive",IF({S["Next Due"]}{r}="","No plan",_xlfn.IFS({S["Days Until Due"]}{r}<-GraceDays,"OVERDUE",{S["Days Until Due"]}{r}<0,"Due now",{S["Days Until Due"]}{r}<=7,"Due soon",TRUE,"Scheduled")))',
                       "Inactive / No plan / OVERDUE (past due by more than the grace days) / Due now / Due soon (within 7 days) / Scheduled"),
        "Missed (90d)": (lambda r: f'=COUNTIFS({VC},{S["Client ID"]}{r},{VO},"Missed*",{VR},">="&(TODAY()-90))', "missed visits in the last 90 days (wildcard match on 'Missed')"),
        "Visits YTD": (lambda r: f'=COUNTIFS({VC},{S["Client ID"]}{r},{VO},"Completed",{VR},">="&DATE(YEAR(TODAY()),1,1))', "completed visits this calendar year"),
        "Revenue YTD": (lambda r: f'=SUMIFS(Visits!$I$2:$I$80,{VC},{S["Client ID"]}{r},{VR},">="&DATE(YEAR(TODAY()),1,1))', "visit charges this calendar year"),
        "Tenure (months)": (lambda r: f'=IFERROR(DATEDIF(Clients!G{r},TODAY(),"m"),"")', "whole months since the client started"),
        "Tech Name": (lambda r: f'=IFERROR(INDEX(Setup!$I$8:$I$11,MATCH(Clients!H{r},Setup!$H$8:$H$11,0)),"Unassigned")', "assigned technician's name, or Unassigned"),
    }
    srows = [{} for _ in cdefs]
    srows[19].update({"Next Due": D(2027, 1, 12), "Scheduler Notes": "Gym closed - restart 12 Jan (manual date)",
                      "_onote": "next due date typed over the formula (client closed for renovation)"})
    srows[6]["Scheduler Notes"] = "Missed 30 Nov - needs rebooking"
    b.grid(sch, SH, srows, SF, fmt={"Last Completed": DATE, "Next Due": DATE, "Revenue YTD": MONEY},
           widths={"Client Name": 26, "Due Status": 12, "Scheduler Notes": 36})
    b.issue("inconsistent", "Schedule!I2:I21", "hard-coded constant: 'Due soon' window of 7 days typed into the formula, duplicating Setup!B3 (ReminderDays)")
    sch.conditional_formatting.add("I2:I60", FormulaRule(formula=['I2="OVERDUE"'], fill=RED))
    sch.conditional_formatting.add("I2:I60", FormulaRule(formula=['I2="Due now"'], fill=AMBER))
    sch.conditional_formatting.add("I2:I60", FormulaRule(formula=['I2="Due soon"'], fill=GREEN))
    b.adv("EDATE + WORKDAY with holiday list", "Schedule!G2", "nested IF/EDATE/WORKDAY(...,Holidays)")
    b.adv("IFS", "Schedule!I2")
    b.adv("MAXIFS", "Schedule!F2")
    b.adv("COUNTIFS with wildcard criterion", "Schedule!J2", '"Missed*"')
    b.adv("DATEDIF", "Schedule!M2")
    b.adv("nested VLOOKUP", "Visits!I2")
    b.adv("positional mirror of another sheet", "Schedule!A2:C21", "Schedule rows reference Clients by row number (=Clients!A2), so sorting Clients would silently misalign Schedule")

    # ---- Dashboard ----
    b.title(dash, "A1:D1", "BrightPath Pool & Spa Care - This Week", 16)
    b.out(dash, "B2", None, "=TODAY()", "report date", DATE)
    dash["A2"] = "As of"
    MS, ME = "EOMONTH(TODAY(),-1)+1", "EOMONTH(TODAY(),0)"
    b.out(dash, "B4", "Overdue clients", '=COUNTIF(Schedule!I2:I40,"OVERDUE")', "clients more than the grace period past due")
    b.out(dash, "B5", "Due in next 7 days", '=COUNTIFS(Schedule!G2:G40,">="&TODAY(),Schedule!G2:G40,"<="&TODAY()+ReminderDays)', "clients with a next-due date within the reminder window")
    b.out(dash, "B6", "Missed visits (last 30 days)", '=COUNTIFS(Visits!F2:F80,"Missed*",Visits!B2:B80,">="&TODAY()-30)', "missed visits in the last 30 days")
    b.out(dash, "B7", "Visits completed this month", f'=COUNTIFS(Visits!F2:F80,"Completed",Visits!B2:B80,">="&{MS},Visits!B2:B80,"<="&{ME})', "completed visits in the current month")
    b.out(dash, "B8", "Completion rate this month", f'=IFERROR(B7/COUNTIFS(Visits!B2:B80,">="&{MS},Visits!B2:B80,"<="&{ME}),0)', "completed visits as a share of all logged visits this month", PCT)
    b.out(dash, "B9", "Revenue this month", f'=SUMIFS(Visits!I2:I80,Visits!B2:B80,">="&{MS},Visits!B2:B80,"<="&{ME})', "visit charges this month", MONEY)
    b.out(dash, "B10", "Avg minutes per completed visit", '=ROUND(AVERAGEIFS(Visits!G2:G80,Visits!F2:F80,"Completed"),0)', "average duration of completed visits")
    b.out(dash, "B11", "Working days left this month", f"=NETWORKDAYS(TODAY(),{ME},Holidays)", "working days remaining in the month excluding public holidays")
    b.out(dash, "B12", "Distinct clients visited this month",
          f"SUM(IF(FREQUENCY(IF((Visits!B2:B80>={MS})*(Visits!B2:B80<={ME}),MATCH(Visits!C2:C80,Visits!C2:C80,0)),ROW(Visits!C2:C80)-ROW(Visits!C2)+1)>0,1))",
          "number of different clients with any logged visit this month", array=True)
    b.adv("FREQUENCY/MATCH distinct count", "Dashboard!B12")
    header_row(dash, 14, ["Technician", "Active clients", "Overdue", "Completed this month"])
    for i in range(4):
        r = 15 + i
        fs = (f"=Setup!I{8 + i}", f'=COUNTIFS(Schedule!$N$2:$N$40,A{r},Schedule!$I$2:$I$40,"<>Inactive")',
              f'=SUMPRODUCT((Schedule!$N$2:$N$40=A{r})*(Schedule!$I$2:$I$40="OVERDUE"))',
              f'=COUNTIFS(Visits!$E$2:$E$80,Setup!H{8 + i},Visits!$F$2:$F$80,"Completed",Visits!$B$2:$B$80,">="&{MS})')
        if i == 0:
            b.out(dash, f"A{r}", "Technician (row)", fs[0], "technician name from Setup", label_cell="")
            b.out(dash, f"B{r}", "Active clients (tech)", fs[1], "non-inactive clients assigned to the technician", label_cell="")
            b.out(dash, f"C{r}", "Overdue (tech)", fs[2], "overdue clients for the technician", label_cell="")
            b.out(dash, f"D{r}", "Completed this month (tech)", fs[3], "visits the technician completed this month", label_cell="")
        else:
            for c_, f_ in zip("ABCD", fs):
                dash[f"{c_}{r}"] = f_
    b.adv("SUMPRODUCT", "Dashboard!C15", "boolean multiplication over tech name and status")
    header_row(dash, 20, ["#", "Next due client", "Due date"])
    for k in range(5):
        r = 21 + k
        dash[f"A{r}"] = k + 1
        fc = f"=SMALL(Schedule!$G$2:$G$40,A{r})"
        fb = f"=INDEX(Schedule!$B$2:$B$40,MATCH(C{r},Schedule!$G$2:$G$40,0))"
        if k == 0:
            b.out(dash, f"C{r}", "Due date (k-th earliest)", fc, "k-th earliest next-due date across all clients", DATE, label_cell="")
            b.out(dash, f"B{r}", "Next due client", fb, "client whose next-due date matches", label_cell="")
        else:
            dash[f"C{r}"] = fc
            dash[f"C{r}"].number_format = DATE
            dash[f"B{r}"] = fb
    b.adv("SMALL + INDEX/MATCH ranking", "Dashboard!B21:C25", "includes inactive clients; ties on the same date return the same client twice")
    dash.column_dimensions["A"].width = 34
    dash.column_dimensions["B"].width = 26
    dash.column_dimensions["C"].width = 14
    dash.column_dimensions["D"].width = 20
    dash.conditional_formatting.add("B4", CellIsRule(operator="greaterThan", formula=["0"], fill=RED))

    b.rel("Client.Plan", "ServicePlan.Plan Code")
    b.rel("Client.Tech", "Technician.Tech ID")
    b.rel("Visit.Client ID", "Client.Client ID")
    b.rel("Visit.Tech", "Technician.Tech ID")
    b.wf("Client", "Status", ["Active", "Paused", "Cancelled"])
    b.wf("Visit", "Outcome", ["Completed", "Missed - No Access", "Rescheduled", "Cancelled by Client"], "'No-show' and case variants also occur")
    b.wf("Client (derived)", "Due Status", ["Scheduled", "Due soon", "Due now", "OVERDUE", "Inactive", "No plan"], "computed on Schedule, not entered")
    b.amb("Should the next visit be scheduled from the last completed visit (as now) or from the planned date, so a late visit does not drift the schedule?")
    b.amb("Should a visit be booked on the client's Preferred Day? The formula ignores Preferred Day.")
    b.amb("Are 'Rescheduled' visits supposed to carry a new date somewhere? There is no rescheduled-to column.")
    b.amb("Is a 'No-show' (technician did not attend) a missed visit for reporting? It is not counted as Missed.")
    b.amb("What does plan 'PREM' cost and how often is it serviced?")
    b.amb("Are missed visits (no access) charged? Charge is only applied to Completed.")
    b.amb("Are C104 and C119 the same client to be merged, or a second pool at the same address?")
    b.amb("Should the 'due soon' window always equal the reminder window in Setup (both 7 today)?")
    b.amb("Is Max Visits/Day meant to cap daily scheduling? Nothing uses it.")
    return b


# ======================================================================================================================
# 4. Sales commission - Northfield Office Systems
# ======================================================================================================================
def build_commission():
    rng = random.Random(404)
    b = Book("sales-commission", "An office-equipment dealer calculates quarterly sales commission for each rep from won "
                                 "deals, using tiered rates by quota attainment, accelerators, product bonuses, clawbacks and manual adjustments.")
    summ = b.sheet("Summary")
    deals = b.sheet("Deals")
    reps = b.sheet("Reps")
    calc = b.sheet("Commission Calc")
    pr = b.sheet("Plan Rates")
    old = b.sheet("2025 Plan")

    # ---- Plan Rates ----
    b.title(pr, "A1:D1", "FY2026 Sales Commission Plan - Northfield Office Systems")
    tiers = [(0, 0, "No commission"), (0.5, 0.04, "Tier 1"), (0.8, 0.06, "Tier 2"), (1.0, 0.08, "Tier 3"), (1.25, 0.10, "Tier 4 - President's Club")]
    TH = ["Attainment From", "Rate", "Tier"]
    b.grid(pr, TH, [dict(zip(TH, t)) for t in tiers], hrow=3, entity="CommissionTier", idcol="Attainment From",
           fmt={"Attainment From": "0%", "Rate": PCT}, widths={"Tier": 28, "Attainment From": 16})
    pr.freeze_panes = None
    b.name("Tiers", "'Plan Rates'!$A$4:$C$8")
    pr["E3"], pr["F3"] = "Parameter", "Value"
    pr["E3"].font = Font(bold=True)
    pr["F3"].font = Font(bold=True)
    b.param(pr, "E4", "F4", "Accelerator multiplier", 1.5, "AccelMult", None, "applied to bookings above quota")
    b.param(pr, "E5", "F5", "Renewal credit %", 0.5, "RenewalCredit", "0%")
    b.param(pr, "E6", "F6", "Clawback window (days)", 120, "ClawbackDays")
    b.param(pr, "E7", "F7", "Clawback rate", 0.06, None, PCT, "not referenced: Deals!N hard-codes 0.06")
    b.param(pr, "E8", "F8", "Plan year", 2026)
    b.param(pr, "E9", "F9", "Quarterly quota split", 0.25, None, "0%", "not referenced: Commission Calc!F divides annual quota by 4")
    pr.column_dimensions["E"].width = 26
    spiff = [("Managed Print", 250), ("Copiers", 150), ("IT Services", 300), ("Supplies", 0), ("Software", 200)]
    SPH = ["Product Line", "SPIFF per deal"]
    b.grid(pr, SPH, [dict(zip(SPH, s)) for s in spiff], hrow=11, entity="ProductSpiff", idcol="Product Line",
           fmt={"SPIFF per deal": MONEY0}, widths={"Product Line": 16})
    pr.freeze_panes = None

    # ---- hidden old plan ----
    b.title(old, "A1:C1", "FY2025 plan - SUPERSEDED 1 Jan 2026")
    for i, row in enumerate([("Attainment From", "Rate"), (0, 0), (0.6, 0.035), (0.9, 0.055), (1.0, 0.075), (1.2, 0.09)]):
        old.cell(3 + i, 1, row[0])
        old.cell(3 + i, 2, row[1])
    b.hide_sheet(old, "previous year's tier table, kept for reference")

    # ---- Reps ----
    RH = ["Rep ID", "Rep Name", "Team", "Role", "Annual Quota", "Base Salary", "Start Date", "Tenure (yrs)", "Manager", "Email", "Active"]
    R = letters(RH)
    rdefs = [("R01", "Hannah Brooks", "East", "Senior AE", 240000, 92000, D(2019, 3, 4), "Gail Porter", "Y"),
             ("R02", "Marcus Webb", "East", "AE", 180000, 74000, D(2022, 8, 15), "Gail Porter", "Y"),
             ("R03", "Leila Haddad", "West", "Senior AE", 240000, 90000, D(2018, 11, 12), "Gail Porter", "Y"),
             ("R04", "Tomas Reyes", "West", "AE", 180000, 72000, D(2023, 2, 1), "Gail Porter", "Y"),
             ("R05", "Bianca Moretti", "West", "AE", 180000, 71000, D(2021, 6, 7), "Gail Porter", "N"),
             ("R06", "Owen Gallagher", "Inside", "Inside Sales", 120000, 58000, D(2024, 1, 15), "Dev Kapoor", "Y"),
             ("R07", "Priya Raman", "Inside", "Inside Sales", 120000, 56000, D(2026, 7, 1), "Dev Kapoor", "Y")]
    rrows = [dict(zip(["Rep ID", "Rep Name", "Team", "Role", "Annual Quota", "Base Salary", "Start Date", "Manager", "Active"], r)) for r in rdefs]
    RF = {"Tenure (yrs)": (lambda r: f'=DATEDIF({R["Start Date"]}{r},TODAY(),"y")', "whole years of service"),
          "Email": (lambda r: f'=LOWER(LEFT({R["Rep Name"]}{r},FIND(" ",{R["Rep Name"]}{r})-1)&"."&MID({R["Rep Name"]}{r},FIND(" ",{R["Rep Name"]}{r})+1,50))&"@northfield.example"', "email address built from first and last name")}
    b.grid(reps, RH, rrows, RF, entity="Rep", idcol="Rep ID", fmt={"Annual Quota": MONEY0, "Base Salary": MONEY0, "Start Date": DATE},
           widths={"Email": 32, "Rep Name": 18})
    b.dv(reps, "C2:C50", ["East", "West", "Inside"])
    b.dv(reps, "K2:K50", ["Y", "N"])
    b.hide_col(reps, "F", "base salary hidden")
    b.adv("LEFT/MID/FIND/LOWER text building", "Reps!J2")
    b.adv("DATEDIF", "Reps!H2")

    # ---- Deals ----
    customers = ["Albright Legal", "Kestrel Logistics", "Brindle Shire Council", "Pinecrest Clinic", "Sable & Co Accountants",
                 "Tidewater Freight", "Ostara Schools Trust", "Halvorsen Architects", "Juniper Health", "Cobalt Engineering",
                 "Marigold Hotels", "Quillon Insurance Brokers", "Redgum Realty", "Lumen Print Studio"]
    vrange = {"Copiers": (8000, 45000), "Managed Print": (12000, 60000), "IT Services": (15000, 70000), "Supplies": (2000, 9000), "Software": (5000, 25000)}
    drows = []
    for i in range(36):
        close = D(2026, 1, 8) + dt.timedelta(days=int(i * 9.7) + rng.randint(0, 5))
        if close > D(2026, 12, 15):
            close = D(2026, 12, 15)
        pool = [r[0] for r in rdefs if (r[0] != "R05" or close < D(2026, 7, 1)) and (r[0] != "R07" or close >= D(2026, 7, 1))]
        rep = pool[i % len(pool)] if i % 3 else rng.choice(pool)
        prod = rng.choice(list(vrange))
        lo, hi = vrange[prod]
        val = round(rng.randint(lo, hi) / 50) * 50
        typ = rng.choices(["New", "Renewal", "Upsell"], [5, 3, 2])[0]
        status = "Pending" if close > D(2026, 11, 20) and i % 2 else "Closed Won"
        drows.append({"Deal ID": f"D-26{i + 1:03d}", "Close Date": close, "Rep ID": rep, "Customer": rng.choice(customers),
                      "Product Line": prod, "Deal Type": typ, "Deal Value": val, "Status": status})
    drows[5].update({"Status": "Cancelled", "Cancel Date": drows[5]["Close Date"] + dt.timedelta(days=64), "Notes": "customer went into administration", "_tag": "claw"})
    drows[14].update({"Status": "Cancelled", "Cancel Date": drows[14]["Close Date"] + dt.timedelta(days=150), "Notes": "cancelled after 5 months - outside window", "_tag": "noclaw"})
    drows[9]["Deal Value"] = str(drows[9]["Deal Value"])
    drows[9]["_tag"] = "textval"
    drows[11]["Status"] = "closed won"
    drows[11]["_tag"] = "lower"
    drows[20]["Status"] = "Closed-Won"
    drows[20]["_tag"] = "variant"
    drows[17]["Rep ID"] = "R08"
    drows[17]["Notes"] = "new hire? check"
    drows[17]["_tag"] = "orphan"
    del drows[26]["Deal Type"]
    drows[26]["_tag"] = "blanktype"
    drows[3]["Notes"] = "split with R02 50/50 - see adj"
    drows[1]["Rep ID"] = "R01"
    drows[12]["Rep ID"] = "R01"
    drows[24]["Notes"] = "multi-year, paid annually"
    dup = {k: v for k, v in drows[22].items() if not k.startswith("_")}
    dup["_tag"] = "dup"
    drows[22]["_tag"] = "dupsrc"
    drows.insert(23, dup)
    drows[30]["Credited Value"] = '=IF(I32="Closed Won",IF(G32="Renewal",H32*0.5,H32),0)'
    drows[30]["_fnote"] = "hard-coded constant: renewal credit 0.5 typed into this row's formula instead of the RenewalCredit named range"
    DH = ["Deal ID", "Close Date", "Rep ID", "Rep Name", "Customer", "Product Line", "Deal Type", "Deal Value", "Status",
          "Cancel Date", "Quarter", "Credited Value", "SPIFF", "Clawback", "Team", "Notes"]
    Dl = letters(DH)
    DF = {
        "Rep Name": (lambda r: f'=_xlfn.XLOOKUP({Dl["Rep ID"]}{r},Reps!$A$2:$A$20,Reps!$B$2:$B$20,"Unknown rep")', "rep name looked up with XLOOKUP"),
        "Quarter": (lambda r: f'="Q"&ROUNDUP(MONTH({Dl["Close Date"]}{r})/3,0)&"-"&YEAR({Dl["Close Date"]}{r})', "calendar quarter label of the close date, e.g. Q3-2026"),
        "Credited Value": (lambda r: f'=IF({Dl["Status"]}{r}="Closed Won",IF({Dl["Deal Type"]}{r}="Renewal",{Dl["Deal Value"]}{r}*RenewalCredit,{Dl["Deal Value"]}{r}),0)', "value credited toward quota: won deals only, renewals at the renewal credit %"),
        "SPIFF": (lambda r: f'=IF({Dl["Status"]}{r}="Closed Won",IFERROR(VLOOKUP({Dl["Product Line"]}{r},\'Plan Rates\'!$A$12:$B$16,2,FALSE),0),0)', "fixed bonus per won deal by product line"),
        "Clawback": (lambda r: f'=IF(AND({Dl["Status"]}{r}="Cancelled",{Dl["Cancel Date"]}{r}<>"",{Dl["Cancel Date"]}{r}-{Dl["Close Date"]}{r}<=ClawbackDays),-ROUND({Dl["Deal Value"]}{r}*0.06,2),0)', "negative clawback of 6% of deal value when a deal is cancelled within the clawback window"),
        "Team": (lambda r: f'=IFERROR(INDEX(Reps!$C$2:$C$20,MATCH({Dl["Rep ID"]}{r},Reps!$A$2:$A$20,0)),"?")', "rep's team"),
    }
    _, dt_ = b.grid(deals, DH, drows, DF, entity="Deal", idcol="Deal ID",
                    fmt={"Close Date": DATE, "Cancel Date": DATE, "Deal Value": MONEY0, "Credited Value": MONEY0, "SPIFF": MONEY0, "Clawback": MONEY},
                    widths={"Customer": 24, "Notes": 34, "Rep Name": 18})
    nd = len(drows) + 1
    b.table(deals, "tblDeals", f"A1:P{nd}")
    b.dv(deals, "I2:I300", ["Closed Won", "Pending", "Cancelled"])
    b.dv(deals, "G2:G300", ["New", "Renewal", "Upsell"])
    b.dv(deals, "F2:F300", formula="'Plan Rates'!$A$12:$A$16")
    deals.conditional_formatting.add(f"N2:N{nd}", CellIsRule(operator="lessThan", formula=["0"], fill=RED))
    b.adv("XLOOKUP", f"Deals!D2:D{nd}", "LibreOffice 24.2: #NAME? (XLOOKUP unsupported); cached values are #NAME?. Nothing else depends on this column")
    b.issue("text-number", f"Deals!H{dt_['textval']}", "deal value stored as text: Credited Value returns the text, so Commission Calc SUMIFS ignores it and the rep's bookings are understated")
    b.issue("inconsistent", f"Deals!I{dt_['lower']}", "status 'closed won' in lower case; = comparison is case-insensitive so it is still credited")
    b.issue("inconsistent", f"Deals!I{dt_['variant']}", "status 'Closed-Won' (hyphenated) is not equal to 'Closed Won', so this won deal earns no credit or SPIFF")
    b.issue("orphan", f"Deals!C{dt_['orphan']}", "rep R08 does not exist; Rep Name would show 'Unknown rep' in Excel (#NAME? cached by LibreOffice) and Team shows '?'; the deal is in no rep's commission")
    b.issue("duplicate", f"Deals!A{dt_['dup']}", f"deal {drows[dt_['dup'] - 2]['Deal ID']} entered twice (rows {dt_['dupsrc']} and {dt_['dup']}); credited twice")
    b.issue("blank", f"Deals!G{dt_['blanktype']}", "deal type blank; treated as non-renewal (full credit)")

    # ---- Commission Calc ----
    CH = ["Rep ID", "Rep Name", "Quarter", "Quarter Start", "Quarter End", "Quarter Quota", "Credited Bookings", "Attainment",
          "Tier Rate", "Base Commission", "Accelerator", "SPIFFs", "Clawbacks", "Manual Adj", "Adj Reason", "Total Payable", "Tier"]
    Cl = letters(CH)
    crows = []
    for rid in ["R01", "R02", "R03", "R04", "R05", "R06", "R07"]:
        qs = [1, 2] if rid == "R05" else [3, 4] if rid == "R07" else [1, 2, 3, 4]
        for q in qs:
            crows.append({"Rep ID": rid, "Quarter": f"Q{q}-2026", "_tag": f"{rid}Q{q}"})

    def ct(tag):
        return next(d for d in crows if d["_tag"] == tag)
    ct("R05Q1").update({"Manual Adj": -600, "Adj Reason": "Juniper Health deal split 50/50 with R02"})
    ct("R02Q1").update({"Manual Adj": 600, "Adj Reason": "Juniper Health deal split 50/50 with R05"})
    ct("R04Q3").update({"Tier Rate": 0.08, "Adj Reason": "Tier 3 rate approved by GP - territory change", "_onote": "tier rate typed (manager-approved) instead of the tier lookup"})
    ct("R05Q2").update({"Total Payable": 2500, "Adj Reason": "Final payout agreed on exit", "_onote": "total payable typed as an agreed exit payout instead of the formula"})
    ct("R06Q4").update({"Manual Adj": 350, "Adj Reason": "Q3 SPIFF missed"})
    CF = {
        "Rep Name": (lambda r: f"=VLOOKUP({Cl['Rep ID']}{r},Reps!$A$2:$B$20,2,FALSE)", "rep name"),
        "Quarter Start": (lambda r: f"=DATE(VALUE(RIGHT({Cl['Quarter']}{r},4)),(VALUE(MID({Cl['Quarter']}{r},2,1))-1)*3+1,1)", "first day of the quarter parsed from the quarter label"),
        "Quarter End": (lambda r: f"=EOMONTH({Cl['Quarter Start']}{r},2)", "last day of the quarter"),
        "Quarter Quota": (lambda r: f"=ROUND(VLOOKUP({Cl['Rep ID']}{r},Reps!$A$2:$E$20,5,FALSE)/4,0)", "annual quota divided by 4 (hard-coded)"),
        "Credited Bookings": (lambda r: f"=SUMIFS(Deals!$L$2:$L$100,Deals!$C$2:$C$100,{Cl['Rep ID']}{r},Deals!$K$2:$K$100,{Cl['Quarter']}{r})", "credited deal value for the rep in the quarter"),
        "Attainment": (lambda r: f"=IFERROR({Cl['Credited Bookings']}{r}/{Cl['Quarter Quota']}{r},0)", "bookings as a share of quarterly quota"),
        "Tier Rate": (lambda r: f"=VLOOKUP({Cl['Attainment']}{r},Tiers,2,TRUE)", "commission rate for the attainment bracket (approximate-match lookup)"),
        "Base Commission": (lambda r: f"=ROUND({Cl['Credited Bookings']}{r}*{Cl['Tier Rate']}{r},2)", "all credited bookings at the tier rate (whole-amount, not marginal tiers)"),
        "Accelerator": (lambda r: f"=IF({Cl['Attainment']}{r}>1,ROUND(({Cl['Credited Bookings']}{r}-{Cl['Quarter Quota']}{r})*{Cl['Tier Rate']}{r}*(AccelMult-1),2),0)", "extra commission on bookings above quota: excess x rate x (multiplier - 1)"),
        "SPIFFs": (lambda r: f"=SUMIFS(Deals!$M$2:$M$100,Deals!$C$2:$C$100,{Cl['Rep ID']}{r},Deals!$K$2:$K$100,{Cl['Quarter']}{r})", "product bonuses on the rep's won deals in the quarter"),
        "Clawbacks": (lambda r: f'=SUMIFS(Deals!$N$2:$N$100,Deals!$C$2:$C$100,{Cl["Rep ID"]}{r},Deals!$J$2:$J$100,">="&{Cl["Quarter Start"]}{r},Deals!$J$2:$J$100,"<="&{Cl["Quarter End"]}{r})', "clawbacks for deals cancelled during the quarter"),
        "Total Payable": (lambda r: f"=MAX(0,SUM({Cl['Base Commission']}{r}:{Cl['Manual Adj']}{r}))", "base + accelerator + SPIFFs + clawbacks + manual adjustment, floored at zero"),
        "Tier": (lambda r: f"=INDEX('Plan Rates'!$C$4:$C$8,MATCH({Cl['Attainment']}{r},'Plan Rates'!$A$4:$A$8,1))", "tier name (approximate MATCH)"),
    }
    b.grid(calc, CH, crows, CF, entity=None,
           fmt={"Quarter Start": DATE, "Quarter End": DATE, "Quarter Quota": MONEY0, "Credited Bookings": MONEY0, "Attainment": PCT,
                "Tier Rate": PCT, "Base Commission": MONEY, "Accelerator": MONEY, "SPIFFs": MONEY, "Clawbacks": MONEY,
                "Manual Adj": MONEY, "Total Payable": MONEY}, widths={"Adj Reason": 40, "Tier": 24, "Rep Name": 18})
    b.issue("inconsistent", f"Commission Calc!F2:F{len(crows) + 1}", "hard-coded constant: quarterly quota divides by 4, duplicating Plan Rates!F9 (Quarterly quota split 25%)")
    b.issue("inconsistent", f"Deals!N2:N{nd}", "hard-coded constant: clawback rate 0.06 typed into the formula, duplicating Plan Rates!F7")
    calc.conditional_formatting.add("H2:H100", CellIsRule(operator="greaterThanOrEqual", formula=["1"], fill=GREEN))
    calc.conditional_formatting.add("H2:H100", CellIsRule(operator="lessThan", formula=["0.5"], fill=RED))
    b.adv("VLOOKUP approximate match (tiers)", "Commission Calc!I2", "VLOOKUP(H2,Tiers,2,TRUE)")
    b.adv("MATCH type 1 (approximate)", "Commission Calc!Q2")
    b.adv("text parsing of period labels", "Commission Calc!D2", "DATE/VALUE/RIGHT/MID on 'Q3-2026'")
    b.adv("EOMONTH", "Commission Calc!E2")

    # ---- Summary ----
    b.title(summ, "A1:G1", "Northfield Office Systems - Commission Summary", 16)
    summ["A3"] = "Period"
    summ["B3"] = "Q4-2026"
    summ["B3"].fill = AMBER
    b.dv(summ, "B3", ["Q1-2026", "Q2-2026", "Q3-2026", "Q4-2026"])
    b.x["parameters"].append({"name": "Reporting period selector", "location": "Summary!B3", "value": "Q4-2026"})
    hdr = ["Rep ID", "Rep", "Quota", "Bookings", "Attainment", "Payable (period)", "Payable YTD"]
    header_row(summ, 5, hdr)
    CC = "'Commission Calc'"
    for i, rid in enumerate(["R01", "R02", "R03", "R04", "R05", "R06", "R07"]):
        r = 6 + i
        summ[f"A{r}"] = rid
        fs = [f"=VLOOKUP(A{r},Reps!$A$2:$B$20,2,FALSE)",
              f"=SUMIFS({CC}!$F:$F,{CC}!$A:$A,$A{r},{CC}!$C:$C,$B$3)",
              f"=SUMIFS({CC}!$G:$G,{CC}!$A:$A,$A{r},{CC}!$C:$C,$B$3)",
              f"=IFERROR(D{r}/C{r},0)",
              f"=SUMIFS({CC}!$P:$P,{CC}!$A:$A,$A{r},{CC}!$C:$C,$B$3)",
              f"=SUMIF({CC}!$A:$A,A{r},{CC}!$P:$P)"]
        if i == 0:
            meanings = ["rep name", "rep's quota for the selected period", "rep's credited bookings for the period",
                        "attainment for the period", "commission payable for the period", "commission payable year to date"]
            for c_, f_, m_, h_ in zip("BCDEFG", fs, meanings, hdr[1:]):
                b.out(summ, f"{c_}{r}", f"{h_} (per rep)", f_, m_, label_cell="")
        else:
            for c_, f_ in zip("BCDEFG", fs):
                summ[f"{c_}{r}"] = f_
        for c_ in "CDFG":
            summ[f"{c_}{r}"].number_format = MONEY0
        summ[f"E{r}"].number_format = PCT
    summ["A13"] = "Total"
    summ["A13"].font = Font(bold=True)
    b.out(summ, "C13", "Total quota", "=SUM(C6:C12)", "total quota for the period", MONEY0, label_cell="")
    b.out(summ, "D13", "Total bookings", "=SUM(D6:D12)", "total credited bookings for the period", MONEY0, label_cell="")
    b.out(summ, "E13", "Team attainment", "=IFERROR(D13/C13,0)", "overall attainment for the period", PCT, label_cell="")
    b.out(summ, "F13", "Total payable (period)", "=SUM(F6:F12)", "total commission payable for the period", MONEY0, label_cell="")
    b.out(summ, "G13", "Total payable YTD", "=SUM(G6:G12)", "total commission payable year to date", MONEY0, label_cell="")
    b.out(summ, "B15", "Top rep (attainment)",
          f"INDEX({CC}!B2:B30,MATCH(MAX(IF({CC}!C2:C30=B3,{CC}!H2:H30)),IF({CC}!C2:C30=B3,{CC}!H2:H30),0))",
          "name of the rep with the highest attainment in the selected period", array=True)
    b.out(summ, "B16", "Deals won in period", '=COUNTIFS(tblDeals[Quarter],B3,tblDeals[Status],"Closed Won")', "number of won deals in the period")
    b.out(summ, "B17", "Average won deal", '=IFERROR(AVERAGEIFS(tblDeals[Deal Value],tblDeals[Quarter],B3,tblDeals[Status],"Closed Won"),0)', "average value of won deals in the period", MONEY0)
    b.out(summ, "B18", "Largest won deal", '=_xlfn.MAXIFS(tblDeals[Deal Value],tblDeals[Quarter],B3,tblDeals[Status],"Closed Won")', "largest won deal in the period", MONEY0)
    b.out(summ, "B19", "Open pipeline (pending)", '=SUMIFS(tblDeals[Deal Value],tblDeals[Status],"Pending")', "value of pending deals (all periods)", MONEY0)
    b.out(summ, "B20", "Clawbacks YTD", "=SUM(tblDeals[Clawback])", "total clawbacks", MONEY0)
    header_row(summ, 22, ["Team", "Credited (period)"])
    for i, team in enumerate(["East", "West", "Inside"]):
        r = 23 + i
        summ[f"A{r}"] = team
        f_ = f"=SUMPRODUCT((tblDeals[Team]=A{r})*(tblDeals[Quarter]=$B$3)*tblDeals[Credited Value])"
        if i == 0:
            b.out(summ, f"B{r}", "Credited (team, period)", f_, "credited bookings for the team in the period", MONEY0, label_cell="")
        else:
            summ[f"B{r}"] = f_
            summ[f"B{r}"].number_format = MONEY0
    b.adv("SUMPRODUCT", "Summary!B23", "boolean multiplication over structured table columns; unlike SUMIFS it coerces a text-number value")
    summ["A27"] = "Rep lookup"
    summ["B27"] = "R03"
    summ["B27"].fill = AMBER
    b.out(summ, "B28", "Selected rep YTD payable",
          f"=SUM(INDIRECT(\"{CC}!P\"&MATCH(B27,{CC}!A:A,0)&\":P\"&(MATCH(B27,{CC}!A:A,0)+COUNTIF({CC}!A:A,B27)-1)))",
          "year-to-date payable for the rep typed in B27, by building the address of that rep's contiguous block of rows", MONEY0)
    b.x["parameters"].append({"name": "Rep lookup input", "location": "Summary!B27", "value": "R03"})
    b.adv("INDIRECT", "Summary!B28", "builds a range address as text; assumes each rep's rows are contiguous in Commission Calc")
    b.adv("MAXIFS / AVERAGEIFS / COUNTIFS on structured references", "Summary!B16:B19")
    summ.column_dimensions["A"].width = 28
    summ.column_dimensions["B"].width = 22
    for c_ in "CDEFG":
        summ.column_dimensions[c_].width = 15
    summ.conditional_formatting.add("E6:E12", CellIsRule(operator="greaterThanOrEqual", formula=["1"], fill=GREEN))

    b.rel("Deal.Rep ID", "Rep.Rep ID")
    b.rel("Deal.Product Line", "ProductSpiff.Product Line")
    b.rel("Commission Calc.Rep ID", "Rep.Rep ID", "Commission Calc is a per rep-quarter calculation grid, not an entered entity")
    b.wf("Deal", "Status", ["Pending", "Closed Won", "Cancelled"], "variants 'closed won' and 'Closed-Won' occur")
    b.amb("Tiers are applied to the whole quarter's bookings (not marginally per bracket). Is that the intended plan design?")
    b.amb("When a won deal is later cancelled it stops being credited in its original quarter AND incurs a clawback in the cancel quarter. Was the original commission already paid, and is the double effect intended?")
    b.amb("Is the clawback 6% of deal value, or should it reverse the commission actually paid on that deal?")
    b.amb("How should quota be prorated for a rep who joins mid-quarter or leaves (R07 joined 1 Jul; R05 left 30 Jun)?")
    b.amb("Are quotas and attainment measured quarterly (as calculated) or annually with quarterly advances?")
    b.amb("How are split deals meant to be handled? Currently via offsetting manual adjustments.")
    b.amb("Should Pending deals ever count, and is the close date or the payment date the commission trigger?")
    b.amb("Do Upsell deals get full credit like New business? Only Renewal is discounted today.")
    b.amb("Who is R08?")
    return b


# ======================================================================================================================
# 5. Accounts receivable - Copperfield Print & Signage
# ======================================================================================================================
def build_ar():
    rng = random.Random(505)
    b = Book("ar-payments", "A print and signage business tracks customer invoices, applies payments, and ages unpaid "
                            "balances to decide who to chase and how hard.")
    summ = b.sheet("Aging Summary")
    cu = b.sheet("Customers")
    inv = b.sheet("Invoices")
    pay = b.sheet("Payments")
    st = b.sheet("Settings")

    # ---- Settings ----
    b.title(st, "A1:C1", "AR settings")
    b.param(st, "A3", "B3", "GST rate", 0.10, "GSTRate", "0%", "not referenced: Invoices!G hard-codes 0.1")
    b.param(st, "A4", "B4", "As at date", "=TODAY()", "AsAt", DATE, "formula =TODAY(); Invoices use TODAY() directly rather than AsAt")
    b.param(st, "A5", "B5", "Small balance threshold", 5, "SmallBalance", MONEY, "balances at or below this are treated as paid")
    b.param(st, "A6", "B6", "Default terms (days)", 30, None, None, "not referenced: Invoices!I hard-codes 30 as the fallback")
    terms = [("COD", 0, "Days"), ("Net 7", 7, "Days"), ("Net 14", 14, "Days"), ("Net 30", 30, "Days"), ("30 EOM", 30, "EOM")]
    TH = ["Terms", "Days", "Basis"]
    b.grid(st, TH, [dict(zip(TH, t)) for t in terms], hrow=8, entity="PaymentTerms", idcol="Terms")
    b.name("TermsTable", "Settings!$A$9:$C$13")
    dun = [(0, "Current"), (1, "Reminder email"), (15, "Phone call"), (30, "Final notice"), (60, "Stop supply"), (90, "Refer to agency")]
    DH = ["Days Overdue From", "Action"]
    b.grid(st, DH, [dict(zip(DH, t)) for t in dun], hrow=8, startcol=5, entity="DunningStage", idcol="Days Overdue From", widths={"Action": 20})
    b.name("Dunning", "Settings!$E$9:$F$14")
    st.freeze_panes = None
    st.column_dimensions["A"].width = 30

    # ---- Customers ----
    cdefs = [("C001", "Bellbird Cafe Group", "Net 14", 5000, "Rosa Lindgren"), ("C002", "Harrowgate Real Estate", "30 EOM", 15000, "Accounts Payable"),
             ("C003", "Juniper Events Co", "Net 30", 8000, "Tess Morgan"), ("C004", "Kingfisher Motors", "30 EOM", 20000, "Bill Huang"),
             ("C005", "Lantern Theatre Company", "Net 30", 4000, "Ade Bankole"), ("C006", "Riverside Dental", "Net 14", 3000, "Practice Manager"),
             ("C007", "Saltbush Brewing", "Net 30", 10000, "Nick Varga"), ("C008", "Tamarind Thai Kitchen", "COD", 1000, "Mali Somsri"),
             ("C009", "Upland Sports Club", "Net 7", 2500, "Treasurer"), ("C010", "Vantage Property Mgmt", None, 12000, "Accounts"),
             ("C011", "Wren & Finch Bakery", "Net 14", 2000, "Olive Wren"), ("C012", "Yarrow Community Health", "Net 30", 6000, "Finance Team"),
             ("C013", "Zenith Fitness", "Net 30", 5000, "Carl Dufresne"), ("C014", "Riverside Dental Group", "Net 14", 3000, "Practice Manager")]
    CH = ["Cust ID", "Customer Name", "Terms", "Credit Limit", "Contact", "Email", "Open Balance", "Oldest Invoice (days)",
          "Over Limit", "Collections Stage", "On Hold", "Notes"]
    C = letters(CH)
    crows = []
    for cid, name, terms_, lim, contact in cdefs:
        dom = re.sub(r"[^a-z]", "", name.lower())[:14]
        d = {"Cust ID": cid, "Customer Name": name, "Terms": terms_, "Credit Limit": lim, "Contact": contact,
             "Email": f"accounts@{dom}.example", "On Hold": "N"}
        crows.append({k: v for k, v in d.items() if v is not None})
    crows[13]["Email"] = crows[5]["Email"]
    crows[12]["On Hold"] = "Y"
    crows[12]["Notes"] = "On stop until Aug invoice paid - per Sue"
    crows[9]["Notes"] = "Terms never set up - check contract"
    crows[3]["Notes"] = "Always pays late but always pays"
    CF = {
        "Open Balance": (lambda r: f"=SUMIFS(Invoices!$L$2:$L$200,Invoices!$C$2:$C$200,{C['Cust ID']}{r})", "sum of invoice balances for the customer"),
        "Oldest Invoice (days)": (lambda r: f"=_xlfn.MAXIFS(Invoices!$N$2:$N$200,Invoices!$C$2:$C$200,{C['Cust ID']}{r})", "days outstanding of the customer's oldest open invoice"),
        "Over Limit": (lambda r: f'=IF({C["Open Balance"]}{r}>{C["Credit Limit"]}{r},"OVER","")', "OVER when open balance exceeds the credit limit"),
        "Collections Stage": (lambda r: f'=IF({C["Open Balance"]}{r}<=SmallBalance,"Clear",VLOOKUP(_xlfn.MAXIFS(Invoices!$O$2:$O$200,Invoices!$C$2:$C$200,{C["Cust ID"]}{r}),Dunning,2,TRUE))', "dunning action for the customer's most overdue invoice (approximate-match on days overdue)"),
    }
    b.grid(cu, CH, crows, CF, entity="Customer", idcol="Cust ID", fmt={"Credit Limit": MONEY0, "Open Balance": MONEY},
           widths={"Customer Name": 26, "Email": 30, "Notes": 36, "Collections Stage": 18})
    b.dv(cu, "C2:C100", formula="Settings!$A$9:$A$13")
    b.dv(cu, "K2:K100", ["Y", "N"])
    b.hide_col(cu, "F", "email column hidden")
    cu.conditional_formatting.add("I2:I100", FormulaRule(formula=['I2="OVER"'], fill=RED))
    cu.conditional_formatting.add("J2:J100", FormulaRule(formula=['OR(J2="Stop supply",J2="Refer to agency")'], fill=RED))
    b.issue("blank", "Customers!C11", "C010 has no payment terms; invoice due dates fall back to a hard-coded 30 days")
    b.issue("duplicate", "Customers!A15", "C014 'Riverside Dental Group' is the same customer as C006 'Riverside Dental' (same email); balances split across two IDs")
    b.adv("MAXIFS inside VLOOKUP approximate match", "Customers!J2")

    # ---- Invoices + payments (designed together) ----
    payer = {"C001": 12, "C002": 45, "C003": 28, "C004": 70, "C005": 35, "C006": 14, "C007": 25, "C008": 0, "C009": 6,
             "C010": 40, "C011": 15, "C012": 999, "C013": 999, "C014": 14}
    descs = ["A-frame signage x4", "Vehicle wrap - van", "Event banners", "Business cards 2,000", "Menu boards", "Window decals",
             "Brochure print run", "Pull-up banners x2", "Shopfront lightbox", "Letterhead & envelopes", "Wayfinding signs",
             "Corflute signs x40", "Canvas prints", "Posters A1 x50"]
    cust_cycle = ["C004", "C001", "C002", "C007", "C003", "C006", "C012", "C009", "C005", "C011", "C010", "C013", "C008", "C014"]
    asof = D(2026, 12, 18)
    irows, prows = [], []
    for i in range(36):
        idate = D(2026, 6, 5) + dt.timedelta(days=int(i * 5.4))
        cid = cust_cycle[i % len(cust_cycle)] if i % 4 else rng.choice(cust_cycle[:8])
        net = round(rng.randint(250, 6500) / 5) * 5
        total = round(net * 1.1, 2)
        no = f"INV-{2401 + i}"
        d = {"Invoice No": no, "Invoice Date": idate, "Cust ID": cid, "Description": rng.choice(descs), "Net Amount": net, "_tag": no}
        lag = payer[cid]
        status = "Open"
        if lag < 999 and idate + dt.timedelta(days=lag) <= asof:
            pdate = min(asof, max(idate, idate + dt.timedelta(days=lag + rng.randint(-2, 6))))
            if i % 11 == 7:
                prows.append({"Date": pdate, "Cust ID": cid, "Invoice No": no, "Amount": round(total / 2, 2), "Method": "EFT"})
                status = "Part Paid"
            else:
                prows.append({"Date": pdate, "Cust ID": cid, "Invoice No": no, "Amount": total,
                              "Method": rng.choice(["EFT", "EFT", "EFT", "Card", "Cheque"])})
                status = "Paid"
        d["Status"] = status
        d["_total"] = total
        irows.append(d)
    byno = {d["Invoice No"]: d for d in irows}
    paybyno = {p["Invoice No"]: p for p in prows}
    # deliberate imperfections ----------------------------------------------------------------------------------------
    paid_list = [d["Invoice No"] for d in irows if d["Status"] == "Paid"]
    t_text = paid_list[4]
    paybyno[t_text]["Amount"] = f"{byno[t_text]['_total']:,.2f}"
    paybyno[t_text]["_tag"] = "textamt"
    t_dup = paid_list[8]
    t_case1, t_case2 = paid_list[2], paid_list[10]
    byno[t_case1]["Status"] = "paid"
    byno[t_case2]["Status"] = "PAID"
    recent_open = [d["Invoice No"] for d in irows if d["Status"] == "Open" and d["Invoice Date"] > D(2026, 11, 20)]
    t_cash = recent_open[-1]
    byno[t_cash].update({"Balance": 0, "Status": "Paid", "Notes": "paid cash at counter - not banked yet",
                         "_onote": "balance typed as 0 (cash received but no payment recorded) instead of the formula"})
    open_old = [d["Invoice No"] for d in irows if d["Status"] == "Open" and d["Invoice Date"] < D(2026, 9, 30)]
    t_disp, t_wo = open_old[0], open_old[1]
    byno[t_disp].update({"Status": "Disputed", "Notes": "Customer says colours wrong - reprint offered"})
    byno[t_wo].update({"Credits": byno[t_wo]["_total"], "Status": "Written Off", "Notes": "Written off Nov - not worth chasing"})
    t_cn = paid_list[1]
    byno[t_cn].update({"Credits": 120, "Notes": "CN-031 misprint credit"})
    paybyno[t_cn]["Amount"] = round(byno[t_cn]["_total"] - 120, 2)
    t_ext = next(d["Invoice No"] for d in irows if d["Status"] == "Open" and D(2026, 10, 1) < d["Invoice Date"] < D(2026, 11, 15))
    byno[t_ext].update({"Due Date": byno[t_ext]["Invoice Date"] + dt.timedelta(days=60), "Notes": "Extended to 60 days - agreed by phone",
                        "_onote": "due date typed (extended terms agreed) instead of the terms formula"})
    t_orph = recent_open[-2]
    byno[t_orph].update({"Cust ID": "C015", "Notes": "new customer - account not set up"})
    t_dupinv = irows[30]["Invoice No"]
    reissue = {k: v for k, v in byno[t_dupinv].items() if not k.startswith("_")}
    reissue["Notes"] = "re-issued with corrected PO number"
    reissue["_tag"] = "dupinv"
    byno[t_dupinv].update({"Notes": "VOID - see re-issue below", "_hide": True, "_tag": "dupinv_orig",
                           "_hnote": "voided original of a re-issued invoice hidden instead of deleted"})
    irows.insert(31, reissue)
    for d in irows:
        if d["Status"] == "Part Paid":
            d.setdefault("Notes", "Part payment - balance promised")
    # payments extras
    dup_pay = {k: v for k, v in paybyno[t_dup].items() if not k.startswith("_")}
    dup_pay["_tag"] = "duppay"
    prows.append(dup_pay)
    prows.append({"Date": D(2026, 11, 13), "Cust ID": "C007", "Amount": 880.00, "Method": "EFT", "Notes": "no remittance - which invoice?", "_tag": "unapplied"})
    prows.append({"Date": D(2026, 10, 9), "Cust ID": "C002", "Invoice No": "INV-2399", "Amount": 1540.00, "Method": "EFT", "Notes": "old invoice from previous system", "_tag": "orphanpay"})
    c009_inv = next(d["Invoice No"] for d in irows if d["Cust ID"] == "C009" and d["Status"] == "Part Paid")
    prows.append({"Date": "15/13/2026", "Cust ID": "C009", "Invoice No": c009_inv, "Amount": 200.00, "Method": "Cash", "Notes": "cash at counter", "_tag": "baddate"})
    prows.sort(key=lambda p: p["Date"] if isinstance(p["Date"], dt.date) else D(2026, 12, 16))
    for i, p in enumerate(prows):
        p["Payment ID"] = f"PMT-{7700 + i}"
        if p["Method"] != "Cash":
            p["Bank Ref"] = f"{p['Method'][:3].upper()}{rng.randint(100000, 999999)}"
    dp = next(p for p in prows if p.get("_tag") == "duppay")
    src = next(p for p in prows if p.get("Invoice No") == dp["Invoice No"] and p is not dp)
    dp["Bank Ref"] = src["Bank Ref"]
    for d in irows:
        d.pop("_total", None)
    IH = ["Invoice No", "Invoice Date", "Cust ID", "Customer", "Description", "Net Amount", "GST", "Total", "Due Date", "Paid",
          "Credits", "Balance", "Status", "Days Outstanding", "Days Overdue", "Aging Bucket", "Month", "Notes"]
    I = letters(IH)
    terms_of = lambda r: f"INDEX(Customers!$C$2:$C$50,MATCH({I['Cust ID']}{r},Customers!$A$2:$A$50,0))"
    IF = {
        "Customer": (lambda r: f'=IFERROR(INDEX(Customers!$B$2:$B$50,MATCH({I["Cust ID"]}{r},Customers!$A$2:$A$50,0)),"UNKNOWN")', "customer name from Customers"),
        "GST": (lambda r: f"=ROUND({I['Net Amount']}{r}*0.1,2)", "GST at 10% (hard-coded)"),
        "Total": (lambda r: f"={I['Net Amount']}{r}+{I['GST']}{r}", "net plus GST"),
        "Due Date": (lambda r: f'=IFERROR(IF(VLOOKUP({terms_of(r)},TermsTable,3,FALSE)="EOM",EOMONTH({I["Invoice Date"]}{r},0)+30,{I["Invoice Date"]}{r}+VLOOKUP({terms_of(r)},TermsTable,2,FALSE)),{I["Invoice Date"]}{r}+30)',
                     "invoice date plus the customer's terms days, or end of month + 30 for EOM terms; 30 days if terms are missing"),
        "Paid": (lambda r: f"=SUMIFS(Payments!$E$2:$E$200,Payments!$D$2:$D$200,{I['Invoice No']}{r})", "payments applied to the invoice"),
        "Balance": (lambda r: f"=ROUND({I['Total']}{r}-{I['Paid']}{r}-{I['Credits']}{r},2)", "total less payments and credits"),
        "Days Outstanding": (lambda r: f"=IF({I['Balance']}{r}<=SmallBalance,0,TODAY()-{I['Invoice Date']}{r})", "days since invoice date for unpaid invoices"),
        "Days Overdue": (lambda r: f"=IF({I['Balance']}{r}<=SmallBalance,0,MAX(0,TODAY()-{I['Due Date']}{r}))", "days past due date for unpaid invoices"),
        "Aging Bucket": (lambda r: f'=IF({I["Balance"]}{r}<=SmallBalance,"Paid",IF({I["Days Outstanding"]}{r}<=30,"0-30",IF({I["Days Outstanding"]}{r}<=60,"31-60",IF({I["Days Outstanding"]}{r}<=90,"61-90","90+"))))', "aging bucket by days since invoice date"),
        "Month": (lambda r: f'=TEXT({I["Invoice Date"]}{r},"mmm yyyy")', "invoice month label"),
    }
    _, it = b.grid(inv, IH, irows, IF, entity="Invoice", idcol="Invoice No",
                   fmt={"Invoice Date": DATE, "Due Date": DATE, **{h: MONEY for h in ["Net Amount", "GST", "Total", "Paid", "Credits", "Balance"]}},
                   widths={"Customer": 24, "Description": 26, "Notes": 38})
    ni = len(irows) + 1
    b.table(inv, "tblInvoices", f"A1:R{ni}")
    b.dv(inv, "M2:M300", ["Open", "Part Paid", "Paid", "Disputed", "Written Off"])
    inv.conditional_formatting.add(f"P2:P{ni}", FormulaRule(formula=['P2="90+"'], fill=RED))
    inv.conditional_formatting.add(f"P2:P{ni}", FormulaRule(formula=['P2="61-90"'], fill=AMBER))
    b.issue("inconsistent", f"Invoices!G2:G{ni}", "hard-coded constant: GST computed with 0.1 typed into the formula, duplicating Settings!B3 (GSTRate)")
    b.issue("inconsistent", f"Invoices!I2:I{ni}", "hard-coded constant: fallback terms of 30 days (and EOM + 30) typed into the formula, duplicating Settings!B6")
    b.issue("inconsistent", f"Invoices!M{it[t_case1]}", "status 'paid' in lower case")
    b.issue("inconsistent", f"Invoices!M{it[t_case2]}", "status 'PAID' in upper case")
    b.issue("inconsistent", f"Invoices!M{it[t_text]}", "status says Paid but Balance shows the full amount outstanding because the payment amount was stored as text")
    b.issue("inconsistent", f"Invoices!L{it[t_cash]}", "balance typed 0 and status Paid, but no payment exists (cash not yet banked)")
    b.issue("orphan", f"Invoices!C{it[t_orph]}", "customer C015 does not exist; Customer shows UNKNOWN, due date falls back to 30 days, and the balance is in no customer's total")
    b.issue("duplicate", f"Invoices!A{it['dupinv']}", f"invoice number {t_dupinv} appears twice: the voided original (hidden row {it['dupinv_orig']}) still carries a balance and is counted in aging; any payment would be counted against both")
    b.issue("blank", "Invoices!K", "Credits blank on most rows (treated as zero)")
    b.adv("EOMONTH + nested INDEX/MATCH inside VLOOKUP", "Invoices!I2")
    b.adv("TODAY() in row formulas", "Invoices!N2:O2", "values change every day; Settings!B4 AsAt is not used here")

    PH = ["Payment ID", "Date", "Cust ID", "Invoice No", "Amount", "Method", "Bank Ref", "Days to Pay", "Notes"]
    P = letters(PH)
    PF = {"Days to Pay": (lambda r: f'=IFERROR({P["Date"]}{r}-INDEX(Invoices!$B$2:$B$200,MATCH({P["Invoice No"]}{r},Invoices!$A$2:$A$200,0)),"")', "days from invoice date to payment")}
    _, pt = b.grid(pay, PH, prows, PF, entity="Payment", idcol="Payment ID", fmt={"Date": DATE, "Amount": MONEY}, widths={"Notes": 34})
    b.dv(pay, "F2:F300", ["EFT", "Card", "Cheque", "Cash"])
    b.issue("text-number", f"Payments!E{pt['textamt']}", f"amount stored as text '{paybyno[t_text]['Amount']}' (with thousands separator); Invoices Paid SUMIFS ignores it so {t_text} looks unpaid")
    b.issue("duplicate", f"Payments!A{pt['duppay']}", f"payment for {t_dup} entered twice with the same bank reference; invoice shows a negative balance (overpaid)")
    b.issue("blank", f"Payments!D{pt['unapplied']}", "unapplied payment (no invoice number); counted as unapplied cash, not against any invoice")
    b.issue("orphan", f"Payments!D{pt['orphanpay']}", "payment against INV-2399, which is not in Invoices (pre-system invoice)")
    b.issue("malformed-date", f"Payments!B{pt['baddate']}", "'15/13/2026' is text and not a valid date (month 13); Days to Pay is blank")
    b.rel("Invoice.Cust ID", "Customer.Cust ID")
    b.rel("Payment.Invoice No", "Invoice.Invoice No")
    b.rel("Payment.Cust ID", "Customer.Cust ID")
    b.rel("Customer.Terms", "PaymentTerms.Terms")

    # ---- Aging summary ----
    b.title(summ, "A1:E1", "Copperfield Print & Signage - Accounts Receivable Aging", 16)
    b.out(summ, "B2", None, "=AsAt", "as-at date (today)", DATE)
    summ["A2"] = "As at"
    header_row(summ, 4, ["Bucket", "Invoices", "Amount", "% of AR"])
    for i, bk in enumerate(["0-30", "31-60", "61-90", "90+"]):
        r = 5 + i
        summ[f"A{r}"] = bk
        fs = (f"=COUNTIFS(tblInvoices[Aging Bucket],A{r})", f"=SUMIFS(tblInvoices[Balance],tblInvoices[Aging Bucket],A{r})", f"=IFERROR(C{r}/$C$9,0)")
        if i == 0:
            b.out(summ, f"B{r}", "Invoices in bucket", fs[0], "number of invoices in the aging bucket", label_cell="")
            b.out(summ, f"C{r}", "Amount in bucket", fs[1], "balance in the aging bucket", MONEY, label_cell="")
            b.out(summ, f"D{r}", "% of AR in bucket", fs[2], "bucket share of aged total", PCT, label_cell="")
        else:
            for c_, f_ in zip("BCD", fs):
                summ[f"{c_}{r}"] = f_
            summ[f"C{r}"].number_format = MONEY
            summ[f"D{r}"].number_format = PCT
    summ["A9"] = "Total"
    summ["A9"].font = Font(bold=True)
    b.out(summ, "B9", "Total invoices aged", "=SUM(B5:B8)", "invoices with an open balance", label_cell="")
    b.out(summ, "C9", "Total aged balance", "=SUM(C5:C8)", "total of the four aging buckets", MONEY, label_cell="")
    b.out(summ, "D9", "Total %", "=SUM(D5:D8)", "should be 100%", PCT, label_cell="")
    b.out(summ, "B11", "Total receivables (all balances)", "=SUM(tblInvoices[Balance])", "all invoice balances including overpayments and sub-threshold balances (may differ from C9)", MONEY)
    b.out(summ, "B12", "Overdue amount", '=SUMIFS(tblInvoices[Balance],tblInvoices[Days Overdue],">0")', "balance on invoices past their due date", MONEY)
    b.out(summ, "B13", "DSO (90-day)", '=IFERROR(ROUND(B11/SUMIFS(tblInvoices[Total],tblInvoices[Invoice Date],">="&(AsAt-90))*90,1),0)', "days sales outstanding: receivables / last 90 days' invoicing x 90", "0.0")
    b.out(summ, "B14", "Average days to pay", "=ROUND(AVERAGE(Payments!H2:H100),1)", "average days from invoice to payment across recorded payments", "0.0")
    b.out(summ, "B15", "Average age of open invoices", '=ROUND(AVERAGEIFS(tblInvoices[Days Outstanding],tblInvoices[Balance],">"&SmallBalance),1)', "mean days outstanding of open invoices", "0.0")
    b.out(summ, "B16", "Balance-weighted age (days)",
          'ROUND(SUM(IF(Invoices!L2:L60>SmallBalance,Invoices!L2:L60*Invoices!N2:N60))/SUMIF(Invoices!L2:L60,">"&SmallBalance),1)',
          "open-invoice age weighted by balance", "0.0", array=True)
    b.out(summ, "B17", "Largest debtor", "=INDEX(Customers!$B$2:$B$50,MATCH(MAX(Customers!$G$2:$G$50),Customers!$G$2:$G$50,0))", "customer with the largest open balance")
    b.out(summ, "C17", "Largest debtor balance", "=MAX(Customers!G2:G50)", "largest customer open balance", MONEY, label_cell="")
    b.out(summ, "B18", "Customers over credit limit", '=COUNTIF(Customers!I2:I50,"OVER")', "count of customers over their limit")
    b.out(summ, "B19", "Unapplied cash", '=SUMIFS(Payments!E2:E100,Payments!D2:D100,"")', "payments not applied to any invoice", MONEY)
    b.out(summ, "B20", "Collected this month", '=SUMIFS(Payments!E2:E100,Payments!B2:B100,">"&EOMONTH(AsAt,-1))', "payments received since the start of the current month", MONEY)
    b.out(summ, "B21", "Invoices in dispute", '=COUNTIF(tblInvoices[Status],"Disputed")', "count of disputed invoices")
    b.out(summ, "B22", "Marked Paid but balance open", '=SUMPRODUCT((UPPER(Invoices!M2:M60)="PAID")*(Invoices!L2:L60>SmallBalance))', "check: invoices whose status says paid but still show a balance")
    b.adv("SUMPRODUCT", "Aging Summary!B22", "boolean multiplication with UPPER() to defeat status casing")
    b.adv("INDEX/MATCH on MAX", "Aging Summary!B17")
    header_row(summ, 24, ["Collections stage", "Customers"])
    for i in range(6):
        r = 25 + i
        fa, fb = f"=Settings!F{9 + i}", f"=COUNTIF(Customers!$J$2:$J$50,A{r})"
        if i == 0:
            b.out(summ, f"A{r}", "Collections stage (row)", fa, "dunning stage name from Settings", label_cell="")
            b.out(summ, f"B{r}", "Customers at stage", fb, "customers whose collections stage is this action", label_cell="")
        else:
            summ[f"A{r}"], summ[f"B{r}"] = fa, fb
    summ.column_dimensions["A"].width = 34
    summ.column_dimensions["B"].width = 24
    summ.column_dimensions["C"].width = 16
    summ.column_dimensions["D"].width = 12
    summ.conditional_formatting.add("C8", CellIsRule(operator="greaterThan", formula=["0"], fill=RED))

    b.wf("Invoice", "Status", ["Open", "Part Paid", "Paid", "Disputed", "Written Off"],
         "typed manually and not derived from Balance; casing variants 'paid'/'PAID'")
    b.wf("Customer (derived)", "Collections Stage", [d[1] for d in dun] + ["Clear"], "computed from the most overdue invoice via the dunning ladder")
    b.amb("Aging buckets are measured from invoice date, while collections stages use days past due date. Which basis does the business want for aging?")
    b.amb("Should Disputed invoices be excluded from aging, collections stages and credit-limit checks?")
    b.amb("Is the Status column authoritative or should it be derived from the balance? They disagree on some rows.")
    b.amb("How should overpayments (negative balances) be handled - refunded, held as credit, or applied to the next invoice?")
    b.amb("Which invoice does the unapplied C007 payment belong to?")
    b.amb("Should C006 and C014 be merged into one customer account?")
    b.amb("Does '30 EOM' mean 30 days after end of month (as computed) or due at the end of the following month?")
    b.amb("Is On Hold set manually only, or should it follow the 'Stop supply' collections stage automatically?")
    b.amb("What terms apply to C010 (blank) and to the unknown customer C015?")
    return b


# ======================================================================================================================
# build + check
# ======================================================================================================================
NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
RID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"


def check(path):
    """Inspect the saved workbook XML: per sheet, formula cells, those with no cached value, those with an error value."""
    z = zipfile.ZipFile(path)
    wbx = ET.fromstring(z.read("xl/workbook.xml"))
    rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
    target = {r.get("Id"): r.get("Target") for r in rels}
    sheets, total, missing, errors = [], 0, [], []
    for s in wbx.find("m:sheets", NS):
        name = s.get("name")
        t = target[s.get(RID)].lstrip("/")
        part = t if t.startswith("xl/") else "xl/" + t
        root = ET.fromstring(z.read(part))
        n = 0
        for c in root.iter(f"{{{NS['m']}}}c"):
            f = c.find("m:f", NS)
            if f is None:
                continue
            n += 1
            v = c.find("m:v", NS)
            if v is None:
                missing.append(f"{name}!{c.get('r')}")
            elif c.get("t") == "e":
                errors.append((name, c.get("r"), v.text, f.text or ""))
        sheets.append((name, s.get("state") or "visible", n))
        total += n
    return sheets, total, missing, errors


def verify_answer_key(slug):
    """Every calculation cell in the answer key must hold a formula in the built workbook."""
    wbf = load_workbook(os.path.join(HERE, f"{slug}.xlsx"))
    with open(os.path.join(HERE, f"{slug}.expected.json")) as f:
        x = json.load(f)
    bad = []
    for c in x["calculations"]:
        v = wbf[c["sheet"]][c["cell"]].value
        if not ((isinstance(v, str) and v.startswith("=")) or type(v).__name__ == "ArrayFormula"):
            bad.append(f"{c['sheet']}!{c['cell']}")
    for o in x["overrides"]:
        sh, cell = o["location"].rsplit("!", 1)
        v = wbf[sh][cell].value
        if isinstance(v, str) and v.startswith("="):
            bad.append(f"override {o['location']} holds a formula")
    return bad


def main():
    builders = [build_job_costing, build_inventory, build_scheduling, build_commission, build_ar]
    lines = [f"Corpus build check - generated {dt.date.today().isoformat()} (TODAY()-dependent cached values reflect this date)",
             "Recalculated by: " + subprocess.run(["soffice", "--version"], capture_output=True, text=True).stdout.strip(),
             "Formula cells are counted from the saved XML; 'no cached value' = <f> without <v>; 'error' = cached error value.", ""]
    for fn in builders:
        b = fn()
        path = b.save()
        sheets, total, missing, errors = check(path)
        bad = verify_answer_key(b.slug)
        lines.append(f"== {b.slug}.xlsx")
        lines.append(f"sheets: {len(sheets)}  " + "; ".join(f"{n}{' [' + st + ']' if st != 'visible' else ''}: {c} formulas" for n, st, c in sheets))
        lines.append(f"formula cells: {total}")
        lines.append(f"formula cells with no cached value: {len(missing)}" + (" -> " + ", ".join(missing) if missing else ""))
        lines.append(f"formula cells with an error value: {len(errors)}")
        groups = {}
        for sh, ref, val, ftext in errors:
            col = re.match("[A-Z]+", ref).group(0)
            groups.setdefault((sh, col, val), []).append((ref, ftext))
        for (sh, col, val), cells in groups.items():
            refs = cells[0][0] if len(cells) == 1 else f"{cells[0][0]}..{cells[-1][0]} ({len(cells)} cells)"
            lines.append(f"  {sh}!{refs} = {val}   e.g. ={cells[0][1][:110]}")
        lines.append(f"answer-key cells failing verification: {len(bad)}" + (" -> " + ", ".join(bad) if bad else ""))
        lines.append("")
    with open(os.path.join(HERE, "build-check.txt"), "w") as f:
        f.write("\n".join(lines))
    print("\n".join(lines))


if __name__ == "__main__":
    main()
