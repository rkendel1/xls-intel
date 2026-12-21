# Application lifecycle: fork, change, describe, upgrade

This page covers what happens to an application after Spreadsheet Intelligence (SI) has built it. It is copied,
changed by hand, changed by describing the change in plain words, and upgraded without losing its data.

**Everything here ran on the local AppBoundry runtime.** Hosted AppBoundry was not used; see
[APPBOUNDRY-HOSTING.md](APPBOUNDRY-HOSTING.md) for why and what it needs.

**Evidence.** `scripts/lifecycle-walk.mjs` drives the real SI UI in Chromium, with:
- nothing mocked;
- a model configured in SI's FeltKit environment with `feltkit model set` (Anthropic, key from the environment);
- every build, test, deployment, migration and verification real.

Its checks, screenshots and log are in [`docs/screenshots/lifecycle/`](screenshots/lifecycle/) (`walk.json`,
`walk.log`).

## The specification is the contract

Everything an application is lives in its **specification version**: entities, fields, relationships, rules,
calculations, lifecycles, roles, reports, migration decisions, assumptions, change requests and lineage.

- **Content-addressed.** The version is identified by the SHA-256 of its canonical JSON.
- **Never rewritten.** A change makes a new draft version, and that version needs its own explicit approval
  (`approvals:approve` takes the exact version and digest).
- **Not stored in a conversation.** An AI conversation is never where an application lives. A described change ends
  as operations recorded in the specification (`changeRequests`) and in SI's `changes` collection. Nothing depends on
  the conversation that proposed them.
- **Generation reads only the approved version.** The generated app carries its spec version and digest
  (`meta:about`), and verification compares the running app with them.

## Who does what

| Step | Done by | Where |
|---|---|---|
| Interpret a described change, see its impact, ask questions, propose operations | **Model** (the environment's, through FeltKit's `ctx.model.generate`; each generation recorded by FeltKit) | `feltkit/changes.ts` `propose`, prompt in `assist/change.ts` |
| Check every proposed operation against a trial copy of the current version; refuse unknown, invalid or destructive ones | Deterministic code | `assist/change.ts` `checkChange`, `engine/spec.ts` `applyChange` |
| Say exactly what would change | Deterministic code (from the trial spec, never the model's prose) | `checkChange` → `changeSet` |
| Accept a proposal (only if it is complete, and only against the version it was made on) | The owner | `changes:accept` |
| New draft version; approval of that exact version | Deterministic code; the owner approves | `specs`, `approvals:approve` |
| Generate, build, run the generated tests, rehearse the upgrade on a copy of live data, deploy, migrate, verify; refuse promotion on any failure | Deterministic code | `feltkit/generations.ts`, `factory/` |
| Who may do what | FeltKit/AppBoundry authorization | SI roles; the generated app's roles |

**What the model sees.** The specification summary and the owner's sentence. It never sees the workbook or its
records.

**What the model cannot do.** It cannot change the live application, a specification, or an approval.

**A model that answers nothing usable.** The proposal is recorded as failed, with the reason, and nothing changes.

## What ran (last walk: 27/27 checks)

### A. The original

`fixtures/timesheet.xlsx` (a form with lines, a total and sign-off lines) was uploaded and understood. SI proposed the
process, the owner approved it, and the app was built and tested. It was started on the local AppBoundry runtime and
verified (11 values checked, 0 differences). The walk then added a second timesheet in the original app.

### B. The fork

The fork is a project of its own ("Weekly timesheets — field team"), marked "Forked from Weekly timesheets" and
recorded in both projects' history.

- **Lineage.** Lineage `forkedFrom {project, specVersion, digest}` is in the fork's specification.
- **Copied.** The workbook, the analysis, evidence, findings, answers and change requests up to the approved version.
- **Not copied.** The original's live records.
- **Data semantics.** The fork's app is migrated from the workbook, so it started with the workbook's one timesheet,
  not the original's two. This is deliberate and shown before forking ("starts from this one's understanding and
  decisions, with its own app"). Copying live records between apps is not offered: it would move one app's data into
  another without that app's owner deciding it.
- **Own runtime.** The fork has its own address, its own state directory, and its own sessions.
- **Isolation, checked.** A session issued for the original app is refused by the fork (401). Records added in the
  fork do not appear in the original. After all of C–E below, the original still runs specification version 1 with
  the same digest and has no mileage.

### C. A change through SI's change form

"Make a specific change yourself" → add field *Cost center* to Timesheet.
- The next version lists exactly that change ("What changes in version 2").
- The owner approved it, and the app was upgraded:
  1. the new version was rehearsed on a copy of the live data;
  2. it was deployed onto the same state;
  3. it was verified (0 differences).
- The fork's own added timesheet survived.

### D. A change described in plain words

The description: *"Add a mileage section to the timesheet. Employees should enter the date, destination, business
purpose, and miles driven. Include mileage in the weekly summary, but keep it separate from billable hours. Managers
must approve mileage before it appears in the final report."*

**What the owner was shown** (screenshot `D1-proposal.png`):
- **What we understood.** The model's reading, in plain words.
- **Exactly what would change.** SI wrote these from the checked operations:
  - Mileage on each timesheet: Date, Destination, Business purpose, Miles driven
  - Mileage moves through Pending → Approved
  - Timesheet: Total Miles = the sum of Miles driven over this timesheet's mileage
  - Timesheet: Approved Miles = the sum of Miles driven over this timesheet's mileage whose Approval is "Approved"
- **Please confirm.** Targeted questions, each with the assumption that holds until answered:
  - there is no "weekly summary" or "final report" in the app: what should show mileage?
  - approve each entry, or a timesheet's mileage at once?
  - who are "managers"? The app has Owner, Editor and Viewer.
  - a reimbursement amount per mile?
- **Not part of this change.** What no operation can express:
  - restricting approval to managers;
  - defining a report layout.

**What happened next.**
1. Nothing had changed before acceptance; the specification version was unchanged.
2. Accepting made the next version, which lists the mileage change.
3. The owner approved that version, and the fork was upgraded (rehearsal, deployment, verification: 0 differences).

**In the running fork:**
- mileage was entered;
- Total Miles followed it (60) while Total Hours stayed 37.5;
- Approved Miles stayed 0 until an entry was moved Pending → Approved, then showed 42;
- mileage for a timesheet that does not exist was refused;
- an app window opened earlier showed the new mileage without a reload.

### E. A second described change

The description: *"Each line of a timesheet should also say what task was worked on, in a few words."*
- SI proposed a new field Task on timesheet lines.
- The owner accepted and approved it, and the fork was upgraded (0 differences).
- The mileage entered in D survived.

### Refusals

- **A vague request** ("Make it better for the team."): the model asks what should change and proposes no
  operation. "Use this change" is disabled, so there is nothing to accept.
- **A discarded proposal:** the specification version is unchanged.
- **A stale proposal.** A proposal made on version *n* is refused once a version *n+1* exists ("The specification
  changed since this proposal … Describe the change again."). Proposals are never merged blind.
- **Destructive requests.** "Remove the total hours …" is answered with no operations, only "cannot" items. No
  removal operation exists, and SI's checks refuse unknown operations
  (`tests/engine.test.ts`, `docs/evaluation/ai-change.json`).
- **Invalid operations.** These are refused before any version is written: a field that already exists, an unknown
  entity, a sum over a text field, a filter value outside a list, a second lifecycle (`tests/engine.test.ts`).
- **Failed verification blocks promotion; the original stays recoverable.** An upgrade is rehearsed on a copy of the
  live data first. A rehearsal that fails verification is recorded as rejected, and the running version keeps
  serving, unchanged. A tampered application is refused by verification (`tests/e2e.test.ts`).

## What this does not show

- **Hosted AppBoundry.** Every app here ran on the local AppBoundry runtime. Not one ran on appboundry.com. See
  [APPBOUNDRY-HOSTING.md](APPBOUNDRY-HOSTING.md).
- **AppBoundry's own fork mechanism.** Forkable definitions, fork grants and lineage on the portal exist only on an
  unmerged AppBoundry branch. SI's fork is an SI-level fork: a new project, specification and application.
- **Roles per state** ("only managers approve mileage") cannot be expressed yet. The model says so, and SI does not
  approximate it.
- **Reports from described changes.** SI has no operation that defines a new report.
- **Removing or renaming fields** has no operation. That is deliberate until data migration for removals exists.
- **Answering a proposal's questions.** "Update it with my answers" sends the answers back to the model for a new
  proposal. The walk accepted the stated assumptions instead of answering them.
