"""Builds fixtures/macros/job-approval.xlsm: a job list whose macros do part of the work, as small businesses record them.

  Approve button   checks the row, writes a status, stamps a date, calls LogApproval
  Archive button   copies closed jobs to another sheet and deletes them
  Send button      e-mails the list, and unprotects the sheet with a password written in the code
  Print button     prints: nothing is lost if the application leaves it out
  Worksheet_Change runs by itself and changes a cell under a condition
  CallOutFee       a function the sheet's own formulas use
  OldRate          a function nothing uses

People, jobs and the password are invented. The macros are never run by anything. The project is read back with an
independent reader (oletools' olevba), which must return the same source.
Run: python3 fixtures/build_macros.py   (needs xlsxwriter and oletools)
"""
import datetime as dt, os, tempfile
import xlsxwriter
from oletools.olevba import VBA_Parser
from vba_project import build

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "macros", "job-approval.xlsm")

APPROVALS = '''Option Explicit

Sub ApproveJob()
    ' Checks first: nothing is approved without a customer or hours
    Sheets("Approval").Select
    If Range("B3").Value = "" Then
        MsgBox "Enter the customer first"
        Exit Sub
    End If
    If Range("B5").Value > 40 Then MsgBox "Over 40 hours needs the owner": Exit Sub
    Range("B7").Value = "Approved"
    Range("B8").Value = Date
    LogApproval
End Sub

Sub LogApproval()
    Sheets("Approval").Range("B9").Value = Sheets("Approval").Range("B3").Value
End Sub

Sub ArchiveClosed()
    Dim r As Long
    For r = 60 To 2 Step -1
        If Cells(r, 5).Value = "Closed" Then
            Rows(r).Copy Sheets("Archive").Rows(2)
            Rows(r).Delete
        End If
    Next r
End Sub

Sub PrintJobs()
    Sheets("Jobs").PrintOut
End Sub

Sub SendJobs()
    Dim mail As Object
    Sheets("Jobs").Unprotect "hunter2-example"
    Set mail = CreateObject("Outlook.Application").CreateItem(0)
    mail.Send
End Sub
'''
RATES = '''Function CallOutFee(hours As Double) As Double
    If hours > 4 Then
        CallOutFee = 0
    Else
        CallOutFee = 75
    End If
End Function

Function OldRate(hours As Double) As Double
    OldRate = hours * 42
End Function
'''
SHEET = '''Private Sub Worksheet_Change(ByVal Target As Range)
    If Target.Column = 4 Then
        Range("H1").Value = "Changed since approval"
    End If
End Sub
'''
MODULES = [("ThisWorkbook", "document", ""), ("JobsSheet", "document", SHEET), ("ApprovalSheet", "document", ""), ("ArchiveSheet", "document", ""),
           ("Approvals", "procedural", APPROVALS), ("Rates", "procedural", RATES)]

tmp = os.path.join(tempfile.mkdtemp(), "vbaProject.bin")
with open(tmp, "wb") as f:
    f.write(build(MODULES))

wb = xlsxwriter.Workbook(OUT)
wb.set_properties({"created": dt.datetime(2026, 1, 5)})
wb.add_vba_project(tmp)
wb.set_vba_name("ThisWorkbook")
jobs, approval, archive = wb.add_worksheet("Jobs"), wb.add_worksheet("Approval"), wb.add_worksheet("Archive")
jobs.set_vba_name("JobsSheet"); approval.set_vba_name("ApprovalSheet"); archive.set_vba_name("ArchiveSheet")
heads = ["Job", "Customer", "Rate", "Hours", "Status", "Labour", "Call-out"]
rows = [("J-101", "Alder Cafe", 60, 3, "Open"), ("J-102", "Birch Dental", 60, 6, "Closed"), ("J-103", "Cedar Books", 55, 2, "Open"),
        ("J-104", "Dogwood Gym", 70, 8, "Closed"), ("J-105", "Elm Bakery", 55, 4, "Open"), ("J-106", "Fir Garage", 60, 5, "Open")]
for c, h in enumerate(heads):
    jobs.write(0, c, h)
    if c < 5:
        archive.write(0, c, h)
for i, row in enumerate(rows):
    for c, v in enumerate(row):
        jobs.write(i + 1, c, v)
    jobs.write_formula(i + 1, 5, f"=C{i + 2}*D{i + 2}", None, row[2] * row[3])
    jobs.write_formula(i + 1, 6, f"=CallOutFee(D{i + 2})", None, 0 if row[3] > 4 else 75)
for r, (label, value) in enumerate([("Job approval", None), (None, None), ("Customer:", "Alder Cafe"), ("Job:", "J-101"), ("Hours:", 3), (None, None), ("Status:", None), ("Approved on:", None), ("Logged customer:", None)]):
    if label: approval.write(r, 0, label)
    if value is not None: approval.write(r, 1, value)
approval.insert_button("D3", {"macro": "ApproveJob", "caption": "Approve"})
jobs.insert_button("J2", {"macro": "ArchiveClosed", "caption": "Archive closed jobs"})
jobs.insert_button("J5", {"macro": "SendJobs", "caption": "Send to office"})
jobs.insert_button("J8", {"macro": "PrintJobs", "caption": "Print"})
wb.close()

norm = lambda s: "\n".join(l.rstrip() for l in s.replace("\r\n", "\n").split("\n") if l.strip() and not l.startswith("Attribute "))
seen = {name.rsplit(".", 1)[0]: norm(code) for _, _, name, code in VBA_Parser(OUT).extract_macros()}
for name, _, src in MODULES:
    assert seen.get(name, "") == norm(src), f"olevba reads {name} differently"
print("wrote", OUT, "(olevba agrees on every module)")
