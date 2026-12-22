# Macros: read as evidence, never run

SI reads a workbook's macros as text (`engine/vba.ts`), describes what each one does (`engine/macros.ts`), and asks the
owner about whatever the application would not do (`engine/macro-evidence.ts`). It never runs, loads or translates one.

| In the workbook | What SI does |
|---|---|
| A macro that changes, moves, checks or sends something | one blocking question lists all of them |
| A function written in macros and used by formulas | one blocking question per function |
| Only messages, printing or filtering | described, not asked about |
| Unreadable: damaged, more than one project, Excel 4.0 macro sheets, too large | a blocking question that says so |

Each macro is a finding with its module, lines, what starts it, and the statements SI did not understand. A description
with any such statement is marked incomplete. Passwords in the source are hidden, and macro source is never part of
what a model is sent.

Limits: SI reads the source, not the compiled code beside it, so a file altered to make the two differ is not detected.
Macros started from the ribbon or assigned while running are listed, but not what starts them. Nothing is rebuilt.

Tested in `tests/macros.test.ts` with an invented workbook (`fixtures/macros/`), whose modules oletools reads the same
way. None of the 80 accounting workbooks has macros, so this has not met a real accounting macro.
